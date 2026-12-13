#!/usr/bin/env bash
# Staging only: deploys the newest images of main once CI has pushed them.
# CI pushes the tag `main` only after verify and e2e are green, so whatever
# `main` points to has passed. The script reads the commit from the image
# label, checks out the same commit of this repository (so compose file and
# Caddyfile match the images) and starts that `sha-` tag. TAG in .env is
# ignored. Does nothing when that commit is already running.
#
# After starting it checks the services. If they do not come up, it starts
# the previous commit again and does not retry the failed one until main
# moves on. With NOTIFY_URL in .env (e.g. an ntfy.sh topic) it posts a short
# message on a failed deployment, when pulling from the registry fails, and
# once a day from 30 days before the registry token expires. Messages name
# only commits and services, never data.
#
# Run by the systemd timer from install-auto-deploy.sh; by hand:
#
#   sudo bash /opt/hv/infra/scripts/auto-deploy.sh
#
# Production keeps a fixed TAG in .env and is updated by hand.
set -euo pipefail

# The checkout below may replace this very file: the braces make bash read
# the whole script before it runs any of it.
{
repo=${HV_REPO:-/opt/hv}
env_file="$repo/infra/docker/.env"
state_dir=${HV_STATE_DIR:-/var/lib/hv}
docker_config=${HV_DOCKER_CONFIG:-/root/.docker/config.json}
mkdir -p "$state_dir"

env_value() { sed -n "s/^$1=//p" "$env_file" | tail -n 1 | sed -e "s/^'\(.*\)'$/\1/" -e 's/^"\(.*\)"$/\1/'; }
registry=$(env_value IMAGE_REGISTRY)
notify_url=$(env_value NOTIFY_URL)
if [ -z "$registry" ]; then
  echo "IMAGE_REGISTRY missing in $env_file" >&2
  exit 1
fi

notify() {
  echo "$1" >&2
  if [ -n "$notify_url" ]; then
    curl -fsS -m 15 -H "Title: hv staging" -d "$1" "$notify_url" >/dev/null || echo "Notification failed" >&2
  fi
}

# At most one message per key and day.
notify_daily() {
  local stamp="$state_dir/notified-$1" today
  today=$(date -u +%F)
  [ "$(cat "$stamp" 2>/dev/null || true)" = "$today" ] && return 0
  notify "$2"
  echo "$today" > "$stamp"
}

check_registry_token() {
  local stamp="$state_dir/token-checked" today auth token headers expiry days
  today=$(date -u +%F)
  [ "$(cat "$stamp" 2>/dev/null || true)" = "$today" ] && return 0
  echo "$today" > "$stamp"
  auth=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["auths"]["ghcr.io"]["auth"])' "$docker_config" 2>/dev/null || true)
  [ -n "$auth" ] || return 0
  token=$(printf '%s' "$auth" | base64 -d 2>/dev/null | cut -d: -f2-)
  [ -n "$token" ] || return 0
  headers=$(printf 'header = "Authorization: token %s"\n' "$token" | curl -sS -m 15 -o /dev/null -D - --config - https://api.github.com/ 2>/dev/null || true)
  if printf '%s' "$headers" | head -n 1 | grep -q ' 401'; then
    notify_daily token "The registry token on the staging server is no longer valid. Create a new one (read:packages) and run docker login ghcr.io again."
    return 0
  fi
  expiry=$(printf '%s' "$headers" | tr -d '\r' | sed -n 's/^github-authentication-token-expiration: //Ip' | head -n 1)
  [ -n "$expiry" ] || return 0
  days=$(( ( $(date -u -d "$expiry" +%s) - $(date -u +%s) ) / 86400 ))
  if [ "$days" -le 30 ]; then
    notify_daily token "The registry token on the staging server expires in $days days ($expiry). Create a new one (read:packages) and run docker login ghcr.io again."
  fi
}

compose=(docker compose -f "$repo/infra/docker/compose.deploy.yaml" --env-file "$env_file")

start() {
  git -C "$repo" fetch -q origin main
  git -C "$repo" checkout -q --detach "$1"
  # A variable from the environment wins over the same name in --env-file.
  export TAG="sha-${1:0:7}"
  "${compose[@]}" pull -q && "${compose[@]}" up -d --remove-orphans
}

# migrate exited 0, api healthy, worker, web and caddy running, for up to
# three minutes. Prints what is wrong when it gives up.
healthy() {
  local status bad i
  for i in $(seq 1 "${HV_HEALTH_TRIES:-36}"); do
    status=$("${compose[@]}" ps -a --format '{{.Service}} {{.State}} {{.Health}} {{.ExitCode}}')
    bad=$(printf '%s\n' "$status" | awk '
      $1 == "migrate" { if ($2 != "exited" || $NF != 0) print $1; next }
      $1 == "api"     { if ($2 != "running" || $3 != "healthy") print $1; next }
                      { if ($2 != "running") print $1 }')
    for s in migrate api worker web caddy; do
      printf '%s\n' "$status" | grep -q "^$s " || bad="$bad $s"
    done
    [ -z "$(echo $bad)" ] && return 0
    sleep "${HV_HEALTH_PAUSE:-5}"
  done
  echo $bad
  return 1
}

check_registry_token

if ! docker pull -q "$registry/web:main" >/dev/null 2>&1; then
  notify_daily pull "Staging cannot pull from the registry ($registry). Is the registry token still valid?"
  exit 1
fi
# web is pushed last in CI: once web:main is there, every sha- tag of that
# commit is there too.
commit=$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$registry/web:main")
if ! [[ "$commit" =~ ^[0-9a-f]{40}$ ]]; then
  echo "web:main carries no commit label; images from before the label was added" >&2
  exit 1
fi

deployed=$(cat "$state_dir/deployed-commit" 2>/dev/null || true)
[ "$commit" = "$deployed" ] && exit 0
if [ "$commit" = "$(cat "$state_dir/failed-commit" 2>/dev/null || true)" ]; then
  exit 0
fi

echo "Deploying $commit"
if start "$commit" && problems=$(healthy); then
  echo "$commit" > "$state_dir/deployed-commit"
  rm -f "$state_dir/failed-commit"
  docker image prune -f >/dev/null
  echo "Running $TAG"
  exit 0
fi
problems=${problems:-start failed}

echo "$commit" > "$state_dir/failed-commit"
if [ -n "$deployed" ] && start "$deployed" && healthy >/dev/null; then
  notify "Deployment of sha-${commit:0:7} failed ($problems). Staging runs sha-${deployed:0:7} again. Log: journalctl -u hv-auto-deploy"
else
  notify "Deployment of sha-${commit:0:7} failed ($problems) and no earlier version could be started. Staging may be down. Log: journalctl -u hv-auto-deploy"
fi
exit 1
}
