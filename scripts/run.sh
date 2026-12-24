#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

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

exec "$REPO_ROOT/.venv/bin/uvicorn" daemon.server:app \
  --host "$HOST" \
  --port "$PORT" \
  --no-server-header \
  --ws-max-size 65536
