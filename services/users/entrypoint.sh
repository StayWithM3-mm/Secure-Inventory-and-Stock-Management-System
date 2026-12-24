#!/bin/sh
set -e

echo "[users-service] Syncing Prisma schema to PostgreSQL (schema=users)..."
for i in 1 2 3 4 5; do
  if npx prisma db push --skip-generate; then
    break
  fi
  echo "[users-service] Waiting for database... attempt $i"
  sleep 3
done

exec node src/index.js
