#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ ! -f .env ]]; then
  cp .env.example .env
  echo "已创建 .env（请按需修改 DATABASE_URL）"
fi
npm run dev
