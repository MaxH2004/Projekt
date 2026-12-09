#!/usr/bin/env bash
# Prepares a fresh Ubuntu server (24.04 or 26.04, e.g. a Scaleway instance) for
# compose.deploy.yaml: Docker with Compose, a firewall that lets in only SSH,
# HTTP and HTTPS, and automatic security updates. The server keeps no data:
# the database and the files are managed services, so it needs no backup.
# Run once as root:
#
#   sudo bash infra/scripts/setup-server.sh
#
# It changes nothing in the application; docs/OPERATIONS.md, "Staging and production",
# lists the steps before and after it. Running it again is safe.
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root (sudo)." >&2
  exit 1
fi

echo "== Packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q docker.io docker-compose-v2 ufw unattended-upgrades
systemctl enable --now docker

echo "== Automatic security updates"
dpkg-reconfigure -f noninteractive unattended-upgrades

echo "== Firewall: SSH, HTTP, HTTPS (also HTTP/3)"
ufw default deny incoming
ufw default allow outgoing
ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw allow 443/udp
ufw --force enable

echo
echo "Done. Next: fill in infra/docker/.env and start the stack (docs/OPERATIONS.md, \"Staging and production\")."
