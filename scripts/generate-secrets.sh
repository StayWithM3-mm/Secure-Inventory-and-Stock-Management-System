#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Generates strong random secrets into .env from .env.example
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
ENV_FILE="$PROJECT_DIR/.env"
EXAMPLE_FILE="$PROJECT_DIR/.env.example"

if [[ -f "$ENV_FILE" ]]; then
  echo "[!] $ENV_FILE already exists. Remove or back it up first if you want to regenerate secrets."
  exit 1
fi

gen_pw() {
  openssl rand -hex 24
}

gen_key() {
  openssl rand -hex 32
}

cp "$EXAMPLE_FILE" "$ENV_FILE"
chmod 600 "$ENV_FILE"

sed -i "s|CHANGE_ME_STRONG_POSTGRES_SUPERUSER_PASSWORD|$(gen_pw)|g" "$ENV_FILE"
sed -i "s|CHANGE_ME_AUTH_DB_PASSWORD|$(gen_pw)|g" "$ENV_FILE"
sed -i "s|CHANGE_ME_USERS_DB_PASSWORD|$(gen_pw)|g" "$ENV_FILE"
sed -i "s|CHANGE_ME_INVENTORY_DB_PASSWORD|$(gen_pw)|g" "$ENV_FILE"
sed -i "s|CHANGE_ME_FILES_DB_PASSWORD|$(gen_pw)|g" "$ENV_FILE"
sed -i "s|CHANGE_ME_AUDIT_DB_PASSWORD|$(gen_pw)|g" "$ENV_FILE"
sed -i "s|CHANGE_ME_INTERNAL_SERVICE_API_KEY_64_HEX_CHARS|$(gen_key)|g" "$ENV_FILE"
sed -i "s|CHANGE_ME_GATEWAY_SHARED_SECRET_64_HEX_CHARS|$(gen_key)|g" "$ENV_FILE"

echo "[OK] Generated $ENV_FILE with cryptographically random secrets (mode 600)."
echo "     Review APP_HOST and initial seed passwords in .env before running docker compose up."
