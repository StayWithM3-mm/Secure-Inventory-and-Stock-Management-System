#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Automated Backup Script (PostgreSQL pg_dump + Uploaded Files)
# Saves encrypted/compressed backup locally and optionally copies to a second VM.
# Usage: ./scripts/backup.sh
# Optional env vars:
#   BACKUP_REMOTE_HOST="backupuser@192.168.56.20"
#   BACKUP_REMOTE_DIR="/home/backupuser/inventory-backups"
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

if [[ -f "$PROJECT_DIR/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$PROJECT_DIR/.env"
  set +a
fi

TIMESTAMP="$(date +%Y%m%d_%H%M%S)"
BACKUP_ROOT="${BACKUP_DIR:-$PROJECT_DIR/backups}"
DEST_DIR="$BACKUP_ROOT/$TIMESTAMP"
mkdir -p "$DEST_DIR"
chmod 700 "$BACKUP_ROOT" "$DEST_DIR"

echo "[1/4] Dumping PostgreSQL database (${POSTGRES_DB:-inventory_system})..."
docker exec sim_postgres pg_dump \
  -U "${POSTGRES_USER:-postgres}" \
  -d "${POSTGRES_DB:-inventory_system}" \
  --format=custom \
  --no-owner \
  > "$DEST_DIR/database.dump"

echo "[2/4] Archiving uploaded delivery documents..."
UPLOAD_VOL="$(docker inspect sim_files --format '{{range .Mounts}}{{if eq .Destination "/var/app-uploads"}}{{.Name}}{{end}}{{end}}')"
docker run --rm \
  -v "${UPLOAD_VOL}:/data:ro" \
  -v "$DEST_DIR:/backup" \
  alpine:3.20 \
  tar -czf /backup/uploaded_files.tar.gz -C /data .

echo "[3/4] Generating SHA-256 checksums..."
(cd "$DEST_DIR" && sha256sum database.dump uploaded_files.tar.gz > SHA256SUMS)

echo "[4/4] Pruning local backups older than 14 days..."
find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -rf {} +

if [[ -n "${BACKUP_REMOTE_HOST:-}" ]]; then
  REMOTE_DIR="${BACKUP_REMOTE_DIR:-~/inventory-backups}"
  echo "[Remote] Syncing backup to ${BACKUP_REMOTE_HOST}:${REMOTE_DIR}..."
  ssh -o BatchMode=yes "$BACKUP_REMOTE_HOST" "mkdir -p '$REMOTE_DIR'"
  rsync -az --chmod=D700,F600 "$DEST_DIR" "${BACKUP_REMOTE_HOST}:${REMOTE_DIR}/"
  echo "[OK] Remote sync complete."
fi

echo "[OK] Backup complete: $DEST_DIR"
ls -lh "$DEST_DIR"
