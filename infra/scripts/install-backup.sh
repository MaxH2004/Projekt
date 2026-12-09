#!/usr/bin/env bash
# Runs backup-to-bucket.sh every night and restore-check-from-bucket.sh every
# Sunday through systemd timers. Run once as root, after a first run of both
# by hand worked:
#
#   sudo bash /opt/hv/infra/scripts/install-backup.sh
#
# Logs: journalctl -u hv-backup, journalctl -u hv-restore-check. Switch off:
#   sudo systemctl disable --now hv-backup.timer hv-restore-check.timer
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run as root (sudo)." >&2
  exit 1
fi

repo=${HV_REPO:-/opt/hv}

cat > /etc/systemd/system/hv-backup.service <<EOF
[Unit]
Description=Dump the database and upload it to the backup bucket
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
Environment=HV_REPO=$repo
ExecStart=/usr/bin/bash $repo/infra/scripts/backup-to-bucket.sh
EOF

cat > /etc/systemd/system/hv-backup.timer <<'EOF'
[Unit]
Description=Database backup every night

[Timer]
OnCalendar=*-*-* 02:30:00
RandomizedDelaySec=30min
Persistent=true

[Install]
WantedBy=timers.target
EOF

cat > /etc/systemd/system/hv-restore-check.service <<EOF
[Unit]
Description=Restore the newest dump of the backup bucket into a throwaway database
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
Environment=HV_REPO=$repo
ExecStart=/usr/bin/bash $repo/infra/scripts/restore-check-from-bucket.sh
EOF

cat > /etc/systemd/system/hv-restore-check.timer <<'EOF'
[Unit]
Description=Restore check every Sunday

[Timer]
OnCalendar=Sun *-*-* 04:30:00
RandomizedDelaySec=30min
Persistent=true

[Install]
WantedBy=timers.target
EOF

systemctl daemon-reload
systemctl enable --now hv-backup.timer hv-restore-check.timer
systemctl list-timers hv-backup.timer hv-restore-check.timer --no-pager
