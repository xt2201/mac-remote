#!/usr/bin/env bash
set -euo pipefail

SCRIPT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUNTIME_DIR="${MACREMOTE_HOME:-$HOME/Library/Application Support/MacRemote}"
APP_BUNDLE="${MACREMOTE_APP_PATH:-/Applications/MacRemote.app}"
if [[ -d "$RUNTIME_DIR" ]]; then
  TARGET_DIR="$RUNTIME_DIR"
else
  TARGET_DIR="$SCRIPT_ROOT"
fi

VERSION="$(tr -d '[:space:]' < "$TARGET_DIR/VERSION" 2>/dev/null || echo unknown)"
PORT="8766"
HOST="127.0.0.1"
if [[ -f "$TARGET_DIR/daemon/.env" ]]; then
  ENV_PORT="$(grep -E '^PORT=' "$TARGET_DIR/daemon/.env" | cut -d= -f2 | tr -d '[:space:]' || true)"
  ENV_HOST="$(grep -E '^HOST=' "$TARGET_DIR/daemon/.env" | cut -d= -f2 | tr -d '[:space:]' || true)"
  [[ -n "$ENV_PORT" ]] && PORT="$ENV_PORT"
  [[ -n "$ENV_HOST" ]] && HOST="$ENV_HOST"
fi

echo "=== MacRemote Doctor (v${VERSION}) ==="
echo "Target:     $TARGET_DIR"
echo "App:        $APP_BUNDLE"
echo "Host/Port:  ${HOST}:${PORT}"
echo "Logs:       $HOME/Library/Logs/MacRemote"
if [[ -f "$TARGET_DIR/DEPLOYED_INFO" ]]; then
  echo "Deployed:   $(tr '\n' ' ' < "$TARGET_DIR/DEPLOYED_INFO")"
fi

ERRORS=0

# 0. Check no symlinks pointing into ~/Documents
if [[ "$TARGET_DIR" == "$RUNTIME_DIR" ]]; then
  DOC_LINKS="$(find "$TARGET_DIR" -type l -exec sh -c 'target="$(readlink "$1")"; case "$target" in *"/Documents/"*) echo "$1 -> $target";; esac' _ {} \;)"
  if [[ -n "$DOC_LINKS" ]]; then
    echo "[ERR]  Runtime contains symlinks into ~/Documents: $DOC_LINKS"
    ERRORS=$((ERRORS + 1))
  else
    echo "[OK]   No symlinks pointing into ~/Documents"
  fi
fi

# 1. MacRemote.app bundle, icon, bundle ID & signature + helper binary signature
if [[ -x "$APP_BUNDLE/Contents/MacOS/MacRemote" ]]; then
  if codesign -v "$APP_BUNDLE" >/dev/null 2>&1; then
    APP_SIGN="$(codesign -dv --verbose=2 "$APP_BUNDLE" 2>&1 | grep -E '^(Identifier|Authority)=' | tr '\n' ' ' || true)"
    echo "[OK]   MacRemote.app valid (${APP_SIGN})"
  else
    echo "[ERR]  MacRemote.app signature invalid"
    ERRORS=$((ERRORS + 1))
  fi
  if [[ -f "$APP_BUNDLE/Contents/Resources/AppIcon.icns" ]]; then
    echo "[OK]   MacRemote.app icon exists (AppIcon.icns)"
  else
    echo "[ERR]  MacRemote.app icon missing ($APP_BUNDLE/Contents/Resources/AppIcon.icns)"
    ERRORS=$((ERRORS + 1))
  fi
  BUNDLE_ID="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$APP_BUNDLE/Contents/Info.plist" 2>/dev/null || echo '')"
  if [[ "$BUNDLE_ID" == "com.local.macremote" ]]; then
    echo "[OK]   MacRemote.app bundle ID fixed (${BUNDLE_ID})"
  else
    echo "[ERR]  MacRemote.app unexpected bundle ID: ${BUNDLE_ID}"
    ERRORS=$((ERRORS + 1))
  fi
else
  echo "[ERR]  MacRemote.app missing at $APP_BUNDLE (run ./scripts/deploy.sh)"
  ERRORS=$((ERRORS + 1))
fi

if [[ "$TARGET_DIR/MacRemote.app" != "$APP_BUNDLE" && -e "$TARGET_DIR/MacRemote.app" ]]; then
  echo "[WARN] Legacy duplicate bundle exists at $TARGET_DIR/MacRemote.app (remove or re-run deploy.sh)"
fi

HELPER="$TARGET_DIR/build/macremote-capture"
if [[ -x "$HELPER" ]]; then
  echo "[OK]   Helper binary exists: $HELPER"
  if codesign -v "$HELPER" >/dev/null 2>&1; then
    SIGN_INFO="$(codesign -dv --verbose=2 "$HELPER" 2>&1 | grep -E '^(Identifier|Authority|Signature|TeamIdentifier)=' | tr '\n' ' ' || true)"
    echo "[OK]   Helper signature valid (${SIGN_INFO})"
  else
    echo "[ERR]  Helper signature invalid"
    ERRORS=$((ERRORS + 1))
  fi
  PERM_JSON="$("$HELPER" --probe-permissions 2>/dev/null || echo '{}')"
  echo "       Helper permissions probe (CLI context): ${PERM_JSON}"
else
  echo "[ERR]  Helper binary missing (run ./scripts/deploy.sh)"
  ERRORS=$((ERRORS + 1))
fi

# 2. daemon/.env permissions (never print token!)
if [[ -f "$TARGET_DIR/daemon/.env" ]]; then
  PERM="$(stat -f '%Lp' "$TARGET_DIR/daemon/.env" 2>/dev/null || stat -c '%a' "$TARGET_DIR/daemon/.env" 2>/dev/null || echo '?')"
  if [[ "$PERM" == "600" ]]; then
    echo "[OK]   daemon/.env exists (mode ${PERM})"
  else
    echo "[WARN] daemon/.env mode is ${PERM} (expected 600)"
  fi
  UNLOCK_VAL="$(grep -E '^ENABLE_UNLOCK=' "$TARGET_DIR/daemon/.env" | cut -d= -f2 | tr -d '[:space:]' || echo 0)"
  echo "       ENABLE_UNLOCK=${UNLOCK_VAL}"
else
  echo "[ERR]  daemon/.env missing"
  ERRORS=$((ERRORS + 1))
fi

# 3. LaunchAgent plist & state
PLIST_LABEL="com.local.macremote"
PLIST_PATH="$HOME/Library/LaunchAgents/${PLIST_LABEL}.plist"
UID_NUM="$(id -u)"
if [[ -f "$PLIST_PATH" ]]; then
  if grep -q "/Documents/" "$PLIST_PATH"; then
    echo "[ERR]  LaunchAgent plist points into ~/Documents!"
    ERRORS=$((ERRORS + 1))
  elif ! grep -q "$APP_BUNDLE/Contents/MacOS/MacRemote" "$PLIST_PATH"; then
    echo "[WARN] LaunchAgent plist does not point to $APP_BUNDLE (re-run ./scripts/deploy.sh)"
  else
    echo "[OK]   LaunchAgent plist points to $APP_BUNDLE"
  fi
else
  echo "[ERR]  LaunchAgent plist missing"
  ERRORS=$((ERRORS + 1))
fi

if launchctl print "gui/${UID_NUM}/${PLIST_LABEL}" >/dev/null 2>&1; then
  STATE="$(launchctl print "gui/${UID_NUM}/${PLIST_LABEL}" 2>/dev/null | sed -n 's/^[[:space:]]*state = //p' | head -n 1 || echo unknown)"
  if [[ "$STATE" == "running" ]]; then
    echo "[OK]   LaunchAgent loaded (state=${STATE})"
  else
    echo "[ERR]  LaunchAgent loaded but state=${STATE:-unknown}"
    ERRORS=$((ERRORS + 1))
  fi
else
  echo "[ERR]  LaunchAgent not loaded (run ./scripts/deploy.sh)"
  ERRORS=$((ERRORS + 1))
fi

# 4. Port & /health
if curl -fsS --max-time 3 "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
  echo "[OK]   Health check passed: http://127.0.0.1:${PORT}/health"
else
  echo "[ERR]  Health check failed on http://127.0.0.1:${PORT}/health"
  ERRORS=$((ERRORS + 1))
fi

# 5. Live /api/status (without printing token)
if [[ -f "$TARGET_DIR/daemon/.env" && -x "$TARGET_DIR/.venv/bin/python" ]]; then
  STATUS_OUT="$("$TARGET_DIR/.venv/bin/python" - "$TARGET_DIR/daemon/.env" "$PORT" <<'PY' 2>/dev/null || true
import json, sys, urllib.request
from pathlib import Path
from dotenv import dotenv_values

env_path, port = Path(sys.argv[1]), sys.argv[2]
tok = dotenv_values(env_path).get("MAC_REMOTE_TOKEN", "")
if not tok:
    sys.exit(1)
req = urllib.request.Request(
    f"http://127.0.0.1:{port}/api/status",
    headers={"Authorization": f"Bearer {tok}"},
)
with urllib.request.urlopen(req, timeout=3) as r:
    d = json.load(r)
print(
    f"version={d.get('version')} protocol={d.get('protocol')} "
    f"ax={d.get('accessibility_granted')} screen={d.get('screen_recording_granted')} "
    f"helper_perms={d.get('helper_permissions')} "
    f"screen_locked={d.get('screen_locked')} keep_awake={d.get('keep_awake')} "
    f"unlock_enabled={d.get('features', {}).get('unlock')}"
)
PY
)"
  if [[ -n "$STATUS_OUT" ]]; then
    echo "[OK]   Daemon /api/status (launchd context): ${STATUS_OUT}"
    if echo "$STATUS_OUT" | grep -qE "ax=False|screen=False"; then
      echo "[WARN] Missing macOS TCC permissions under launchd! Run:"
      echo "       open -a \"$APP_BUNDLE\" --args --request-permissions"
    fi
  else
    echo "[ERR]  Could not query /api/status"
    ERRORS=$((ERRORS + 1))
  fi
fi

# 6. Tailscale serve
if command -v tailscale >/dev/null 2>&1; then
  TS_SERVE="$(tailscale serve status 2>&1 || true)"
  echo "       Tailscale serve: $(echo "$TS_SERVE" | tr '\n' ' ' | sed 's/  */ /g')"
  if echo "$TS_SERVE" | grep -qi "funnel"; then
    echo "[ERR]  Funnel detected! MacRemote forbids tailscale funnel."
    ERRORS=$((ERRORS + 1))
  fi
else
  echo "[WARN] tailscale CLI not found"
fi

if [[ "$ERRORS" -gt 0 ]]; then
  echo "=== Doctor finished with ${ERRORS} error(s) ==="
  exit 1
fi
echo "=== Doctor OK ==="
