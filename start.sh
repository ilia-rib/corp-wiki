#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Не найден Node.js. Установите Node.js 24 LTS или новее: https://nodejs.org/" >&2
  exit 1
fi
exec node server/index.mjs
