#!/usr/bin/env bash
# Nightly dump of the database, compressed, kept for 14 days. Runs as root
# (cron), which MariaDB lets in over the local socket without a password.
#
# A backup that stays on the same machine does not survive losing the machine,
# so the dump is ALSO uploaded to an Oracle Object Storage bucket when
# /etc/prezenty/backup.env sets BACKUP_BUCKET (see backup.env.example and
# deploy/oracle/README.md for the one-time setup). The upload uses the VM's own
# identity (instance principal): no key or password is stored on the machine.
# Nothing is uploaded, and nothing changes, while BACKUP_BUCKET is unset.
#
# Results go to the journal under the tag "prezenty-backup":
#   journalctl -t prezenty-backup -n 20
# A failed upload makes this script exit 1 (the local dump is still kept).
set -euo pipefail
DIR="${BACKUP_DIR:-/var/backups/prezenty}"
CONF="${BACKUP_CONF:-/etc/prezenty/backup.env}"
mkdir -p "$DIR"
chmod 700 "$DIR"
STAMP="$(date +%F_%H%M)"
OUT="$DIR/prezenty_$STAMP.sql.gz"
mariadb-dump --single-transaction --routines --default-character-set=utf8mb4 prezenty | gzip > "$OUT.tmp"
mv "$OUT.tmp" "$OUT"
find "$DIR" -name 'prezenty_*.sql.gz' -mtime +14 -delete
# Pictures sent in the named group chats are files on disk, not rows in the dump,
# so they get their own archive (skipped while nobody has sent a picture yet).
IMAGES="${IMAGES_DIR:-/opt/prezenty/app/data/chat-images}"
FILES=("$OUT")
if [ -d "$IMAGES" ] && [ -n "$(ls -A "$IMAGES" 2>/dev/null)" ]; then
  IMG_OUT="$DIR/prezenty_images_$STAMP.tar.gz"
  tar -czf "$IMG_OUT.tmp" -C "$IMAGES" . && mv "$IMG_OUT.tmp" "$IMG_OUT"
  FILES+=("$IMG_OUT")
fi
find "$DIR" -name 'prezenty_images_*.tar.gz' -mtime +14 -delete

# ---- optional off-machine copy ----
# shellcheck disable=SC1090
[ -f "$CONF" ] && . "$CONF"
if [ -n "${BACKUP_BUCKET:-}" ]; then
  if ! command -v oci >/dev/null 2>&1; then
    logger -t prezenty-backup "BACKUP_BUCKET is set but the oci command is not installed"
    exit 1
  fi
  ERR="$DIR/offsite.err"
  NS="${BACKUP_NAMESPACE:-$(oci os ns get --auth instance_principal --query data --raw-output 2>"$ERR" || true)}"
  if [ -z "$NS" ]; then
    logger -t prezenty-backup "UPLOAD FAILED: could not read the Object Storage namespace: $(head -c 300 "$ERR" 2>/dev/null)"
    exit 1
  fi
  for FILE in "${FILES[@]}"; do
    if oci os object put --auth instance_principal --namespace-name "$NS" --bucket-name "$BACKUP_BUCKET" \
        --file "$FILE" --name "prezenty/$(basename "$FILE")" --force >/dev/null 2>"$ERR"; then
      rm -f "$ERR"
      logger -t prezenty-backup "uploaded $(basename "$FILE") to bucket $BACKUP_BUCKET"
    else
      logger -t prezenty-backup "UPLOAD FAILED: $(head -c 300 "$ERR")"
      exit 1
    fi
  done
fi
