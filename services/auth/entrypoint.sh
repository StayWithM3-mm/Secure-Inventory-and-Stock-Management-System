#!/bin/sh
set -e

echo "[auth-service] Syncing Prisma schema to PostgreSQL (schema=auth)..."
for i in 1 2 3 4 5; do
  if npx prisma db push --skip-generate; then
    break
  fi
  echo "[auth-service] Waiting for database... attempt $i"
  sleep 3
done

exec node src/index.js
