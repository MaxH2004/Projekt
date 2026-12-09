#!/usr/bin/env bash
# Staging only: deploys the newest images of main once CI has pushed them.
# CI pushes the tag `main` only after verify and e2e are green, so whatever
# `main` points to has passed. The script reads the commit from the image
# label, checks out the same commit of this repository (so compose file and
# Caddyfile match the images) and starts that `sha-` tag. TAG in .env is
# ignored. Does nothing when that commit is already running.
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
state_dir=/var/lib/hv
state="$state_dir/deployed-commit"

registry=$(sed -n 's/^IMAGE_REGISTRY=//p' "$env_file" | tail -n 1)
if [ -z "$registry" ]; then
  echo "IMAGE_REGISTRY missing in $env_file" >&2
  exit 1
fi

# web is pushed last in CI: once web:main is there, every sha- tag of that
# commit is there too.
docker pull -q "$registry/web:main" >/dev/null
commit=$(docker image inspect --format '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$registry/web:main")
if ! [[ "$commit" =~ ^[0-9a-f]{40}$ ]]; then
  echo "web:main carries no commit label; images from before the label was added" >&2
  exit 1
fi

if [ "$(cat "$state" 2>/dev/null || true)" = "$commit" ]; then
  exit 0
fi

echo "Deploying $commit"
git -C "$repo" fetch -q origin main
git -C "$repo" checkout -q --detach "$commit"

# A variable from the environment wins over the same name in --env-file.
export TAG="sha-${commit:0:7}"
compose=(docker compose -f "$repo/infra/docker/compose.deploy.yaml" --env-file "$env_file")
"${compose[@]}" pull -q
"${compose[@]}" up -d --remove-orphans

mkdir -p "$state_dir"
echo "$commit" > "$state"
docker image prune -f >/dev/null
echo "Running $TAG"
exit 0
}
