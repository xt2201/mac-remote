#!/usr/bin/env bash
set -euo pipefail

RUNTIME_DIR="${MACREMOTE_HOME:-$HOME/Library/Application Support/MacRemote}"
ENV_FILE="$RUNTIME_DIR/daemon/.env"
if [[ ! -f "$ENV_FILE" ]]; then
  echo "ERROR: $ENV_FILE not found. Run ./scripts/deploy.sh first." >&2
  exit 1
fi

NEW_TOKEN="$(openssl rand -hex 24)"
tmp_file="$(mktemp)"
grep -v '^MAC_REMOTE_TOKEN=' "$ENV_FILE" > "$tmp_file" || true
echo "MAC_REMOTE_TOKEN=${NEW_TOKEN}" >> "$tmp_file"
mv "$tmp_file" "$ENV_FILE"
chmod 600 "$ENV_FILE"

PLIST_LABEL="com.local.macremote"
UID_NUM="$(id -u)"
if launchctl print "gui/${UID_NUM}/${PLIST_LABEL}" >/dev/null 2>&1; then
  launchctl kickstart -k "gui/${UID_NUM}/${PLIST_LABEL}"
fi

echo "==> Runtime token rotated and daemon restarted."
echo "    Remember to re-pair your iPhone and revoke lost devices in Tailscale admin."
