#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

VERSION="$(tr -d '[:space:]' < VERSION 2>/dev/null || echo unknown)"
PORT="8765"
HOST="127.0.0.1"
if [[ -f "daemon/.env" ]]; then
  ENV_PORT="$(grep -E '^PORT=' daemon/.env | cut -d= -f2 | tr -d '[:space:]' || true)"
  ENV_HOST="$(grep -E '^HOST=' daemon/.env | cut -d= -f2 | tr -d '[:space:]' || true)"
  [[ -n "$ENV_PORT" ]] && PORT="$ENV_PORT"
  [[ -n "$ENV_HOST" ]] && HOST="$ENV_HOST"
fi

echo "=== MacRemote Doctor (v${VERSION}) ==="
echo "Repo:       $REPO_ROOT"
echo "Host/Port:  ${HOST}:${PORT}"

# 1. Helper binary & signature
if [[ -x "build/macremote-capture" ]]; then
  echo "[OK]   Helper binary exists: build/macremote-capture"
  if codesign -v build/macremote-capture >/dev/null 2>&1; then
    SIGN_INFO="$(codesign -dv build/macremote-capture 2>&1 | grep -E 'Signature=|Identifier=' | tr '\n' ' ' || true)"
    echo "[OK]   Helper signature valid (${SIGN_INFO})"
  else
    echo "[WARN] Helper signature invalid"
  fi
  PERM_JSON="$(./build/macremote-capture --probe-permissions 2>/dev/null || echo '{}')"
  echo "       Helper permissions probe: ${PERM_JSON}"
else
  echo "[MISS] Helper binary missing (run ./scripts/setup.sh)"
fi

# 2. daemon/.env permissions (never print token!)
if [[ -f "daemon/.env" ]]; then
  PERM="$(stat -f '%Lp' daemon/.env 2>/dev/null || stat -c '%a' daemon/.env 2>/dev/null || echo '?')"
  echo "[OK]   daemon/.env exists (mode ${PERM})"
else
  echo "[MISS] daemon/.env missing"
fi

# 3. LaunchAgent
PLIST_LABEL="com.local.macremote"
UID_NUM="$(id -u)"
if launchctl print "gui/${UID_NUM}/${PLIST_LABEL}" >/dev/null 2>&1; then
  STATE="$(launchctl print "gui/${UID_NUM}/${PLIST_LABEL}" 2>/dev/null | awk '/state =/{print $3; exit}' || echo unknown)"
  echo "[OK]   LaunchAgent loaded (state=${STATE})"
else
  echo "[WARN] LaunchAgent not loaded (run ./scripts/install_launchd.sh)"
fi

# 4. Port & /health
if curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
  echo "[OK]   Health check passed: http://127.0.0.1:${PORT}/health"
else
  echo "[WARN] Health check failed on http://127.0.0.1:${PORT}/health"
fi

# 5. Live /api/status (without printing token)
if [[ -f "daemon/.env" && -x ".venv/bin/python" ]]; then
  STATUS_OUT="$(".venv/bin/python" - "$PORT" <<'PY' 2>/dev/null || true
import json, sys, urllib.request
from pathlib import Path
from dotenv import dotenv_values

port = sys.argv[1]
tok = dotenv_values(Path("daemon/.env")).get("MAC_REMOTE_TOKEN", "")
if not tok:
    sys.exit(1)
req = urllib.request.Request(
    f"http://127.0.0.1:{port}/api/status",
    headers={"Authorization": f"Bearer {tok}"},
)
with urllib.request.urlopen(req, timeout=3) as r:
    d = json.load(r)
print(f"version={d.get('version')} protocol={d.get('protocol')} ax={d.get('accessibility_granted')} screen={d.get('screen_recording_granted')} keep_awake={d.get('keep_awake')}")
PY
)"
  if [[ -n "$STATUS_OUT" ]]; then
    echo "[OK]   Daemon /api/status: ${STATUS_OUT}"
  else
    echo "[WARN] Could not query /api/status"
  fi
fi

# 6. Tailscale serve
if command -v tailscale >/dev/null 2>&1; then
  TS_SERVE="$(tailscale serve status 2>&1 || true)"
  echo "       Tailscale serve: $(echo "$TS_SERVE" | tr '\n' ' ' | sed 's/  */ /g')"
  if echo "$TS_SERVE" | grep -qi "funnel"; then
    echo "[WARN] Funnel detected! MacRemote forbids tailscale funnel."
  fi
else
  echo "[WARN] tailscale CLI not found"
fi
