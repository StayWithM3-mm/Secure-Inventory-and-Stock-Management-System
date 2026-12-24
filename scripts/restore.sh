#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Database & Uploaded Files Restore Script (records elapsed restore time)
# Usage: ./scripts/restore.sh /path/to/backups/YYYYMMDD_HHMMSS
# ==============================================================================

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 <backup_directory>"
  exit 1
fi

BACKUP_PATH="$1"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

if [[ ! -f "$BACKUP_PATH/database.dump" || ! -f "$BACKUP_PATH/uploaded_files.tar.gz" ]]; then
  echo "[ERROR] Backup directory must contain database.dump and uploaded_files.tar.gz"
  exit 1
fi

if [[ -f "$PROJECT_DIR/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "$PROJECT_DIR/.env"
  set +a
fi

START_TIME=$(date +%s)

echo "[1/5] Verifying SHA-256 checksums..."
(cd "$BACKUP_PATH" && sha256sum -c SHA256SUMS)

echo "[2/5] Stopping application microservices during restore..."
docker compose -f "$PROJECT_DIR/docker-compose.yml" stop \
  gateway auth-service users-service inventory-service files-service audit-service

echo "[3/5] Restoring PostgreSQL database..."
docker exec -i sim_postgres pg_restore \
  -U "${POSTGRES_USER:-postgres}" \
  -d "${POSTGRES_DB:-inventory_system}" \
  --clean \
  --if-exists \
  --no-owner \
  < "$BACKUP_PATH/database.dump"

echo "[4/5] Restoring uploaded files volume..."
UPLOAD_VOL="$(docker inspect sim_files --format '{{range .Mounts}}{{if eq .Destination "/var/app-uploads"}}{{.Name}}{{end}}{{end}}')"
docker run --rm \
  -v "${UPLOAD_VOL}:/data" \
  -v "$(realpath "$BACKUP_PATH"):/backup:ro" \
  alpine:3.20 \
  sh -c "rm -rf /data/* && tar -xzf /backup/uploaded_files.tar.gz -C /data"

echo "[5/5] Restarting application services..."
docker compose -f "$PROJECT_DIR/docker-compose.yml" start \
  audit-service auth-service inventory-service users-service files-service gateway

END_TIME=$(date +%s)
ELAPSED=$((END_TIME - START_TIME))

echo "[OK] Restore completed successfully in ${ELAPSED} seconds."
