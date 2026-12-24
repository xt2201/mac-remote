#!/usr/bin/env bash
set -euo pipefail

RUNTIME_DIR="${MACREMOTE_HOME:-$HOME/Library/Application Support/MacRemote}"
PLIST_LABEL="com.local.macremote"
PLIST_PATH="$HOME/Library/LaunchAgents/${PLIST_LABEL}.plist"
UID_NUM="$(id -u)"

echo "==> Stopping and removing LaunchAgent"
launchctl bootout "gui/${UID_NUM}/${PLIST_LABEL}" >/dev/null 2>&1 || true
rm -f "$PLIST_PATH"

if command -v tailscale >/dev/null 2>&1; then
  echo "==> Resetting tailscale serve config"
  tailscale serve reset >/dev/null 2>&1 || true
fi

if [[ -f "$RUNTIME_DIR/daemon/.env" ]]; then
  if [[ "${1:-}" == "--yes" ]]; then
    echo "Keeping $RUNTIME_DIR/daemon/.env (pass --remove-env to delete it)."
  elif [[ "${1:-}" == "--remove-env" ]]; then
    rm -f "$RUNTIME_DIR/daemon/.env"
    echo "==> Removed $RUNTIME_DIR/daemon/.env"
  else
    read -r -p "Remove $RUNTIME_DIR/daemon/.env (contains token)? [y/N] " ans || ans="n"
    if [[ "$ans" =~ ^[Yy]$ ]]; then
      rm -f "$RUNTIME_DIR/daemon/.env"
      echo "==> Removed $RUNTIME_DIR/daemon/.env"
    else
      echo "==> Kept $RUNTIME_DIR/daemon/.env"
    fi
  fi
fi

if [[ "${1:-}" == "--purge-runtime" ]]; then
  rm -rf "$RUNTIME_DIR"
  echo "==> Removed $RUNTIME_DIR"
fi

echo "==> MacRemote uninstalled (dev repo and pmset were not modified)."
