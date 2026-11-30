#!/usr/bin/env bash
# Prepares a fresh Ubuntu 24.04 server (e.g. a STACKIT server) for the stack:
# Docker with Compose, a firewall that lets in only SSH, HTTP and HTTPS,
# automatic security updates and a nightly backup. Run once as root:
#
#   sudo bash infra/scripts/setup-server.sh
#
# It changes nothing in the application; docs/OPERATIONS.md, "Test server",
# lists the steps before and after it. Running it again is safe.
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root (sudo)." >&2
  exit 1
fi
repo="$(cd "$(dirname "$0")/../.." && pwd)"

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

echo "== Nightly backup at 02:30 (keeps 14 days)"
install -d -m 700 /var/backups/hv
cat > /etc/cron.d/hv-backup <<CRON
30 2 * * * root bash $repo/infra/scripts/backup-server.sh /var/backups/hv >> /var/log/hv-backup.log 2>&1
CRON

echo
echo "Done. Next: fill in infra/docker/.env and start the stack (docs/OPERATIONS.md, \"Test server\")."
