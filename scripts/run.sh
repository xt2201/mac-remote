#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR"

if [[ -f "daemon/.env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "daemon/.env"
  set +a
fi

HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-8765}"

if [[ "$HOST" != "127.0.0.1" && "$HOST" != "localhost" && "$HOST" != "::1" ]]; then
  echo "ERROR: Refusing to bind non-loopback HOST='$HOST'. Use 127.0.0.1 and tailscale serve." >&2
  exit 1
fi

exec "$APP_DIR/.venv/bin/python" -m uvicorn daemon.server:app \
  --host "$HOST" \
  --port "$PORT" \
  --no-server-header \
  --ws-max-size 65536
