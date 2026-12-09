#!/usr/bin/env bash
# Staging only: runs auto-deploy.sh every five minutes through a systemd
# timer. Run once as root, after the first manual start works:
#
#   sudo bash /opt/hv/infra/scripts/install-auto-deploy.sh
#
# Log: journalctl -u hv-auto-deploy. Switch off:
#   sudo systemctl disable --now hv-auto-deploy.timer
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root (sudo)." >&2
  exit 1
fi

repo=${HV_REPO:-/opt/hv}

cat > /etc/systemd/system/hv-auto-deploy.service <<EOF
[Unit]
Description=Deploy the newest green images of main (staging)
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
Environment=HV_REPO=$repo
ExecStart=/usr/bin/bash $repo/infra/scripts/auto-deploy.sh
EOF

cat > /etc/systemd/system/hv-auto-deploy.timer <<'EOF'
[Unit]
Description=Check for new images of main every five minutes

[Timer]
OnBootSec=2min
OnUnitActiveSec=5min

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now hv-auto-deploy.timer
echo "Timer active. First run within two minutes; log: journalctl -u hv-auto-deploy"
