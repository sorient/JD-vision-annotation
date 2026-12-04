#!/bin/sh
set -eu

echo "[entrypoint] waiting for database..."
i=0
until node -e "
const net = require('net');
const host = process.env.DB_HOST || 'db';
const port = Number(process.env.DB_PORT || 3306);
const s = net.connect(port, host, () => { s.end(); process.exit(0); });
s.on('error', () => process.exit(1));
" 2>/dev/null; do
  i=$((i + 1))
  if [ "$i" -gt 60 ]; then
    echo "[entrypoint] database not ready after 120s" >&2
    exit 1
  fi
  sleep 2
done

echo "[entrypoint] prisma generate (sync client with schema)..."
if ! npx prisma generate --schema server/prisma/schema.prisma; then
  echo "[entrypoint] WARNING: prisma generate failed; will try db push with existing client" >&2
fi

echo "[entrypoint] migrate label groups (if needed)..."
node server/scripts/migrate-label-groups.js

echo "[entrypoint] prisma db push..."
npx prisma db push --schema server/prisma/schema.prisma --skip-generate

echo "[entrypoint] seed users (idempotent)..."
node server/scripts/seed.js

echo "[entrypoint] starting API..."
exec node server/index.js
