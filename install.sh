#!/usr/bin/env bash
set -euo pipefail

# MacRemote 1-line installer for macOS 14+ (Apple Silicon / arm64).
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/xt2201/mac-remote/main/install.sh | bash
# Optional env vars:
#   MACREMOTE_VERSION=0.9.0    Install a specific release tag (default: latest)
#   MACREMOTE_NO_OPEN=1        Do not launch MacRemote after installing

REPO_SLUG="${MACREMOTE_REPO_SLUG:-xt2201/mac-remote}"
APP_DST="/Applications/MacRemote.app"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "ERROR: MacRemote requires macOS." >&2
  exit 1
fi

ARCH="$(uname -m)"
if [[ "$ARCH" != "arm64" ]]; then
  echo "ERROR: Prebuilt MacRemote currently supports Apple Silicon (arm64) only (detected: $ARCH)." >&2
  echo "       You can still build from source on Intel Macs: https://github.com/${REPO_SLUG}#for-developers" >&2
  exit 1
fi

MACOS_VER="$(sw_vers -productVersion)"
MACOS_MAJOR="${MACOS_VER%%.*}"
if [[ "$MACOS_MAJOR" -lt 14 ]]; then
  echo "ERROR: MacRemote requires macOS 14 (Sonoma) or newer (detected: $MACOS_VER)." >&2
  exit 1
fi

if [[ -n "${MACREMOTE_VERSION:-}" ]]; then
  VER_TAG="${MACREMOTE_VERSION#v}"
  MANIFEST_URL="https://github.com/${REPO_SLUG}/releases/download/v${VER_TAG}/release-manifest.json"
else
  MANIFEST_URL="https://github.com/${REPO_SLUG}/releases/latest/download/release-manifest.json"
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/macremote-install-XXXXXX")"
MOUNT_DIR=""
cleanup() {
  if [[ -n "$MOUNT_DIR" && -d "$MOUNT_DIR" ]]; then
    hdiutil detach "$MOUNT_DIR" -quiet >/dev/null 2>&1 || true
  fi
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

echo "==> Fetching MacRemote release metadata..."
MANIFEST_FILE="$TMP_DIR/release-manifest.json"
curl -fsSL "$MANIFEST_URL" -o "$MANIFEST_FILE"

PARSED="$(/usr/bin/python3 - "$MANIFEST_FILE" <<'PY'
import json, sys
with open(sys.argv[1], "r", encoding="utf-8") as f:
    d = json.load(f)
dmg = d["dmg"]
print(d["version"])
print(dmg["filename"])
print(dmg["url"])
print(dmg["sha256"].strip().lower())
PY
)"
VERSION="$(echo "$PARSED" | sed -n '1p')"
DMG_NAME="$(echo "$PARSED" | sed -n '2p')"
DMG_URL="$(echo "$PARSED" | sed -n '3p')"
DMG_SHA256="$(echo "$PARSED" | sed -n '4p')"

if [[ -z "$DMG_URL" || ! "$DMG_SHA256" =~ ^[0-9a-f]{64}$ ]]; then
  echo "ERROR: Invalid release manifest." >&2
  exit 1
fi

DMG_FILE="$TMP_DIR/$DMG_NAME"
echo "==> Downloading MacRemote v${VERSION} (${DMG_NAME})..."
curl -fL --progress-bar "$DMG_URL" -o "$DMG_FILE"

echo "==> Verifying SHA-256 checksum..."
ACTUAL_SHA="$(shasum -a 256 "$DMG_FILE" | awk '{print $1}' | tr '[:upper:]' '[:lower:]')"
if [[ "$ACTUAL_SHA" != "$DMG_SHA256" ]]; then
  echo "ERROR: SHA-256 mismatch! Aborting install." >&2
  echo "  Expected: $DMG_SHA256" >&2
  echo "  Actual:   $ACTUAL_SHA" >&2
  exit 1
fi
echo "[OK]   Checksum verified."

# Stop existing MacRemote instance cleanly if upgrading
if pgrep -f "/Applications/MacRemote.app/Contents/MacOS/MacRemote" >/dev/null 2>&1; then
  echo "==> Stopping running MacRemote instance..."
  osascript -e 'tell application "MacRemote" to quit' >/dev/null 2>&1 || true
  for _ in $(seq 1 10); do
    if ! pgrep -f "/Applications/MacRemote.app/Contents/MacOS/MacRemote" >/dev/null 2>&1; then
      break
    fi
    sleep 0.3
  done
  pkill -TERM -f "/Applications/MacRemote.app/Contents/MacOS/MacRemote" >/dev/null 2>&1 || true
fi

MOUNT_DIR="$TMP_DIR/mnt"
mkdir -p "$MOUNT_DIR"
echo "==> Mounting installer image..."
hdiutil attach "$DMG_FILE" -mountpoint "$MOUNT_DIR" -nobrowse -quiet

if [[ ! -d "$MOUNT_DIR/MacRemote.app" ]]; then
  echo "ERROR: MacRemote.app not found in downloaded DMG." >&2
  exit 1
fi

echo "==> Installing to $APP_DST..."
if [[ -e "$APP_DST" ]]; then
  rm -rf "$APP_DST"
fi
ditto "$MOUNT_DIR/MacRemote.app" "$APP_DST"

hdiutil detach "$MOUNT_DIR" -quiet
MOUNT_DIR=""

echo "==> Removing macOS Gatekeeper quarantine attribute..."
xattr -dr com.apple.quarantine "$APP_DST" >/dev/null 2>&1 || true

echo ""
echo "[OK]   MacRemote v${VERSION} installed to $APP_DST"
if [[ "${MACREMOTE_NO_OPEN:-0}" != "1" ]]; then
  echo "==> Launching MacRemote Setup Wizard..."
  open "$APP_DST"
fi
