#!/usr/bin/env bash
set -euo pipefail

RUNTIME_DIR="${MACREMOTE_HOME:-$HOME/Library/Application Support/MacRemote}"
APP_BUNDLE="${MACREMOTE_APP_PATH:-/Applications/MacRemote.app}"
PLIST_LABEL="com.local.macremote"
PLIST_PATH="$HOME/Library/LaunchAgents/${PLIST_LABEL}.plist"
LOG_DIR="$HOME/Library/Logs/MacRemote"
mkdir -p "$HOME/Library/LaunchAgents" "$LOG_DIR"

if [[ "${ALLOW_DEV_LAUNCHD:-0}" != "1" && ( "$RUNTIME_DIR" == *"/Documents/"* || "$APP_BUNDLE" == *"/Documents/"* ) ]]; then
  echo "ERROR: Refusing to point LaunchAgent into ~/Documents ($RUNTIME_DIR / $APP_BUNDLE)." >&2
  echo "       Run ./scripts/deploy.sh to install into ~/Applications and ~/Library/Application Support/MacRemote." >&2
  exit 1
fi

if [[ ! -x "$APP_BUNDLE/Contents/MacOS/MacRemote" ]]; then
  echo "ERROR: MacRemote.app missing at $APP_BUNDLE. Run ./scripts/deploy.sh first." >&2
  exit 1
fi

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${PLIST_LABEL}</string>
  <key>WorkingDirectory</key>
  <string>${RUNTIME_DIR}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${APP_BUNDLE}/Contents/MacOS/MacRemote</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>MACREMOTE_HOME</key>
    <string>${RUNTIME_DIR}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>30</integer>
  <key>StandardOutPath</key>
  <string>${LOG_DIR}/stdout.log</string>
  <key>StandardErrorPath</key>
  <string>${LOG_DIR}/stderr.log</string>
  <key>ProcessType</key>
  <string>Interactive</string>
</dict>
</plist>
EOF

UID_NUM="$(id -u)"
SERVICE_TARGET="gui/${UID_NUM}/${PLIST_LABEL}"
if launchctl print "$SERVICE_TARGET" >/dev/null 2>&1; then
  launchctl bootout "$SERVICE_TARGET" >/dev/null 2>&1 || true
  for _ in $(seq 1 20); do
    if ! launchctl print "$SERVICE_TARGET" >/dev/null 2>&1; then
      break
    fi
    sleep 0.25
  done
fi
# Stop any stray manually-launched MacRemote.app instance so launchd owns the single live daemon.
if pgrep -f "$APP_BUNDLE/Contents/MacOS/MacRemote" >/dev/null 2>&1; then
  pkill -TERM -f "$APP_BUNDLE/Contents/MacOS/MacRemote" >/dev/null 2>&1 || true
  for _ in $(seq 1 12); do
    if ! pgrep -f "$APP_BUNDLE/Contents/MacOS/MacRemote" >/dev/null 2>&1; then
      break
    fi
    sleep 0.25
  done
fi
if ! launchctl bootstrap "gui/${UID_NUM}" "$PLIST_PATH"; then
  if launchctl print "$SERVICE_TARGET" >/dev/null 2>&1; then
    launchctl kickstart -k "$SERVICE_TARGET"
  else
    exit 1
  fi
else
  launchctl kickstart -k "$SERVICE_TARGET"
fi

echo "==> Installed and started ${PLIST_LABEL}"
echo "    App:     ${APP_BUNDLE}"
echo "    Runtime: ${RUNTIME_DIR}"
echo "    Plist:   ${PLIST_PATH}"
echo "    Logs:    ${LOG_DIR}"
