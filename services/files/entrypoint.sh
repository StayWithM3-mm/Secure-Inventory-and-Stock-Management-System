#!/bin/sh
set -e

echo "[files-service] Syncing Prisma schema to PostgreSQL (schema=files)..."
for i in 1 2 3 4 5; do
  if npx prisma db push --skip-generate; then
    break
  fi
  echo "[files-service] Waiting for database... attempt $i"
  sleep 3
done

exec node src/index.js
