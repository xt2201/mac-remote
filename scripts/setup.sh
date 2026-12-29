#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

PY_BIN="${PYTHON_BIN:-}"
if [[ -z "$PY_BIN" ]]; then
  for cand in /opt/homebrew/bin/python3.13 /opt/homebrew/bin/python3.12 /opt/homebrew/bin/python3.11 /opt/homebrew/bin/python3 python3; do
    if command -v "$cand" >/dev/null 2>&1; then
      PY_BIN="$(command -v "$cand")"
      break
    fi
  done
fi

if [[ -z "$PY_BIN" ]]; then
  echo "ERROR: Python 3.11+ not found." >&2
  exit 1
fi

echo "==> Using Python: $PY_BIN ($("$PY_BIN" --version))"

if ! command -v swiftc >/dev/null 2>&1; then
  echo "ERROR: swiftc not found. Install Xcode Command Line Tools: xcode-select --install" >&2
  exit 1
fi

if [[ ! -d ".venv" ]]; then
  echo "==> Creating .venv"
  "$PY_BIN" -m venv .venv
fi

echo "==> Installing Python dependencies"
if [[ -f "requirements.lock" && "${USE_LOCK:-1}" == "1" ]]; then
  .venv/bin/pip install --upgrade pip >/dev/null
  .venv/bin/pip install -r requirements.lock
else
  .venv/bin/pip install --upgrade pip >/dev/null
  .venv/bin/pip install -r requirements.txt
fi

echo "==> Building Swift capture helper"
mkdir -p build
swiftc -O daemon/capture_helper.swift -o build/macremote-capture

SIGN_ID="${CODESIGN_IDENTITY:-MacRemote Dev}"
SIGN_REF="$(security find-identity -p codesigning 2>/dev/null | awk -v name="\"${SIGN_ID}\"" 'index($0, name) {print $2; exit}' || true)"
if [[ -n "$SIGN_REF" ]]; then
  echo "==> Signing helper with identity: $SIGN_ID ($SIGN_REF)"
  codesign --force --sign "$SIGN_REF" build/macremote-capture
else
  echo "==> Signing helper ad-hoc (-); create 'MacRemote Dev' in Keychain for stable TCC."
  codesign --force --sign - build/macremote-capture
fi

echo "==> Generating PWA & macOS icons from frontend/public/icon.svg"
.venv/bin/python scripts/generate_icons.py

if command -v npm >/dev/null 2>&1 && [[ -f "frontend/package.json" ]]; then
  echo "==> Installing frontend dependencies and building web/"
  (cd frontend && npm ci && npm run build)
fi

mkdir -p daemon
chmod 700 daemon

if [[ ! -f "daemon/.env" ]]; then
  echo "==> Creating daemon/.env with fresh token"
  TOKEN="$(openssl rand -hex 24)"
  cat > daemon/.env <<EOF
HOST=127.0.0.1
PORT=${MACREMOTE_PORT:-8765}
MAC_REMOTE_TOKEN=${TOKEN}
ALLOWED_ORIGINS=
ENABLE_UNLOCK=1
ENABLE_PRIVACY_DIM=1
ENABLE_KEEP_QUIET=1
ENABLE_AUDIO=1
ENABLE_WATCH=0
MACREMOTE_DRY_RUN=0
EOF
  chmod 600 daemon/.env
fi

echo "==> Setup complete."
if git rev-parse --git-dir >/dev/null 2>&1 && [[ -d ".githooks" ]]; then
  git config core.hooksPath .githooks
  chmod +x .githooks/* 2>/dev/null || true
  echo "==> Configured git hooks (.githooks)"
fi
echo "Run ./scripts/doctor.sh to check permissions & Tailscale."

# Print QR pairing URL (uses fragment #token= so token is never sent in HTTP requests)
if [[ -t 1 ]] && command -v tailscale >/dev/null 2>&1; then
  TS_HOST="$(tailscale status --json 2>/dev/null | .venv/bin/python -c 'import sys,json; d=json.load(sys.stdin); print((d.get("Self",{}).get("DNSName") or "").rstrip("."))' 2>/dev/null || true)"
  if [[ -n "$TS_HOST" ]]; then
    .venv/bin/python - "$TS_HOST" <<'PY'
import sys
from pathlib import Path
from dotenv import dotenv_values
import qrcode

host = sys.argv[1]
env = dotenv_values(Path("daemon/.env"))
tok = env.get("MAC_REMOTE_TOKEN", "")
if not tok:
    sys.exit(0)
url = f"https://{host}/#token={tok}"
print(f"\nPairing URL (fragment kept local, never logged by server):\n  https://{host}/#token=<REDACTED>")
qr = qrcode.QRCode(border=1)
qr.add_data(url)
qr.make(fit=True)
qr.print_ascii(invert=True)
PY
  fi
fi
