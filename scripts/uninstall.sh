#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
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

if [[ -f "$REPO_ROOT/daemon/.env" ]]; then
  if [[ "${1:-}" == "--yes" ]]; then
    echo "Keeping daemon/.env (pass --remove-env to delete it)."
  elif [[ "${1:-}" == "--remove-env" ]]; then
    rm -f "$REPO_ROOT/daemon/.env"
    echo "==> Removed daemon/.env"
  else
    read -r -p "Remove daemon/.env (contains token)? [y/N] " ans || ans="n"
    if [[ "$ans" =~ ^[Yy]$ ]]; then
      rm -f "$REPO_ROOT/daemon/.env"
      echo "==> Removed daemon/.env"
    else
      echo "==> Kept daemon/.env"
    fi
  fi
fi

echo "==> MacRemote uninstalled (pmset was not modified by automated setup)."
