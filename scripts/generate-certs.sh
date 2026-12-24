#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Generates a self-signed TLS certificate (with SAN) for HTTPS on Nginx Gateway
# Usage: ./scripts/generate-certs.sh [hostname_or_ip]
# Example: ./scripts/generate-certs.sh 192.168.56.10
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"
CERT_DIR="$PROJECT_DIR/gateway/certs"
HOST_ARG="${1:-localhost}"

mkdir -p "$CERT_DIR"

# Build Subject Alternative Name (SAN) supporting both DNS and IPv4
SAN_ENTRIES="DNS:localhost,IP:127.0.0.1"
if [[ "$HOST_ARG" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  SAN_ENTRIES="${SAN_ENTRIES},IP:${HOST_ARG}"
elif [[ "$HOST_ARG" != "localhost" ]]; then
  SAN_ENTRIES="${SAN_ENTRIES},DNS:${HOST_ARG}"
fi

openssl req -x509 -nodes -days 365 \
  -newkey rsa:2048 \
  -keyout "$CERT_DIR/server.key" \
  -out "$CERT_DIR/server.crt" \
  -subj "/C=MY/ST=Kuala Lumpur/L=Kuala Lumpur/O=SecureInv/CN=${HOST_ARG}" \
  -addext "subjectAltName=${SAN_ENTRIES}"

chmod 600 "$CERT_DIR/server.key"
chmod 644 "$CERT_DIR/server.crt"

echo "[OK] TLS certificate created in $CERT_DIR"
echo "     SAN: $SAN_ENTRIES"
echo "     Files: server.crt (644), server.key (600)"
