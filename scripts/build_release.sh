#!/usr/bin/env bash
set -euo pipefail

# Build standalone self-contained MacRemote.app (embedded Python 3.13),
# MacRemote-<version>-<arch>.dmg, macremote-payload-<version>.tar.gz,
# release-manifest.json, and SHA256SUMS.txt.

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

ARCH="${ARCH:-$(uname -m)}"
OUT_DIR="${OUT_DIR:-$REPO_ROOT/dist}"
CACHE_DIR="${CACHE_DIR:-$REPO_ROOT/build/cache}"
SIGN_ID="${CODESIGN_IDENTITY:--}"
REPO_SLUG="${MACREMOTE_REPO_SLUG:-xt2201/mac-remote}"
VERSION="$(tr -d '[:space:]' < "$REPO_ROOT/VERSION")"
NATIVE_SHELL_VER="$(tr -d '[:space:]' < "$REPO_ROOT/NATIVE_SHELL_VERSION")"
SWIFT_TARGET="${ARCH}-apple-macosx14.0"

case "$ARCH" in
  arm64)
    PBS_URL="https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.13.18%2B20261215-aarch64-apple-darwin-install_only_stripped.tar.gz"
    PBS_SHA256="d48c41b0e03bb060c3a87e18b00e4b1947671fb0286fa6c9066e1637f40c82c8"
    ;;
  *)
    echo "ERROR: Unsupported architecture '$ARCH'. Currently arm64 (Apple Silicon) is supported." >&2
    exit 1
    ;;
esac

if ! command -v swiftc >/dev/null 2>&1; then
  echo "ERROR: swiftc not found. Install Xcode Command Line Tools." >&2
  exit 1
fi

mkdir -p "$OUT_DIR" "$CACHE_DIR"
rm -rf "$OUT_DIR"/*

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/macremote-release-XXXXXX")"
cleanup() {
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

echo "==> Building MacRemote v${VERSION} (shell ${NATIVE_SHELL_VER}, arch ${ARCH}, signer '${SIGN_ID}')"

# 1. Fetch & verify pinned python-build-standalone archive
PBS_TAR="$CACHE_DIR/python-3.13.18-${ARCH}.tar.gz"
if [[ -f "$PBS_TAR" ]]; then
  ACTUAL_SHA="$(shasum -a 256 "$PBS_TAR" | awk '{print $1}')"
  if [[ "$ACTUAL_SHA" != "$PBS_SHA256" ]]; then
    echo "WARN: Cached Python tarball checksum mismatch; re-downloading."
    rm -f "$PBS_TAR"
  fi
fi
if [[ ! -f "$PBS_TAR" ]]; then
  echo "==> Downloading python-build-standalone (${ARCH})"
  curl -fL --retry 3 --retry-delay 2 "$PBS_URL" -o "$PBS_TAR.tmp"
  ACTUAL_SHA="$(shasum -a 256 "$PBS_TAR.tmp" | awk '{print $1}')"
  if [[ "$ACTUAL_SHA" != "$PBS_SHA256" ]]; then
    echo "ERROR: python-build-standalone SHA-256 mismatch!" >&2
    echo "  Expected: $PBS_SHA256" >&2
    echo "  Actual:   $ACTUAL_SHA" >&2
    exit 1
  fi
  mv "$PBS_TAR.tmp" "$PBS_TAR"
fi
echo "[OK]   Verified python-build-standalone SHA-256"

# 2. Extract relocatable Python and install pinned runtime-only dependencies
SEED_DIR="$WORK_DIR/bundle_seed"
mkdir -p "$SEED_DIR/daemon" "$SEED_DIR/web"
tar -xzf "$PBS_TAR" -C "$SEED_DIR"
EMBED_PY="$SEED_DIR/python/bin/python3"
if [[ ! -x "$EMBED_PY" ]]; then
  echo "ERROR: Embedded Python missing at $EMBED_PY" >&2
  exit 1
fi

RUNTIME_LOCK="$WORK_DIR/requirements.runtime.lock"
grep -viE '^(pytest|ruff|pluggy|iniconfig|pygments|httpx|httpcore|qrcode)==' "$REPO_ROOT/requirements.lock" > "$RUNTIME_LOCK"

echo "==> Installing runtime dependencies into embedded Python"
"$EMBED_PY" -m pip install --no-cache-dir --no-compile --upgrade pip >/dev/null
"$EMBED_PY" -m pip install --no-cache-dir --no-compile -r "$RUNTIME_LOCK" >/dev/null

echo "==> Stripping caches and test directories from embedded Python"
rm -rf "$SEED_DIR/python/lib/python3.13/test" \
       "$SEED_DIR/python/lib/python3.13/ensurepip" \
       "$SEED_DIR/python/lib/python3.13/tkinter" \
       "$SEED_DIR/python/lib/python3.13/idlelib" \
       "$SEED_DIR/python/lib/python3.13/turtledemo" \
       "$SEED_DIR/python/share/man" \
       "$SEED_DIR/python/include"
find "$SEED_DIR/python" \( -name '__pycache__' -o -name '*.pyc' -o -name '*.pyo' \) -exec rm -rf {} +

echo "==> Verifying embedded Python imports in clean environment"
env -i PATH=/usr/bin:/bin HOME="$WORK_DIR/clean_home" "$EMBED_PY" -c \
  "import fastapi, uvicorn, aiortc, av, PIL, Quartz, AppKit, ApplicationServices, dotenv"
echo "[OK]   Embedded Python imports passed"

echo "==> Building React frontend -> web/"
if ! command -v npm >/dev/null 2>&1; then
  echo "ERROR: npm not found. Install Node.js 22+ to build frontend/." >&2
  exit 1
fi
(
  cd "$REPO_ROOT/frontend"
  npm ci
  npm run build
)

# 3. Copy runtime payload seed (never include .env or __pycache__)
cp -p "$REPO_ROOT/VERSION" "$SEED_DIR/VERSION"
cp -p "$REPO_ROOT/NATIVE_SHELL_VERSION" "$SEED_DIR/NATIVE_SHELL_VERSION"
rsync -a --no-links \
  --exclude '.env' \
  --exclude '__pycache__' \
  --exclude '*.pyc' \
  "$REPO_ROOT/daemon/" "$SEED_DIR/daemon/"
rsync -a --no-links "$REPO_ROOT/web/" "$SEED_DIR/web/"

# 4. Generate AppIcon.icns using embedded Python
echo "==> Generating AppIcon.icns"
"$EMBED_PY" "$REPO_ROOT/scripts/generate_icons.py" \
  --svg "$REPO_ROOT/frontend/public/icon.svg" \
  --web-dir "$REPO_ROOT/frontend/public" \
  --build-dir "$WORK_DIR/icons" \
  --icns-only

# 5. Compile Swift helper and MacRemote app
echo "==> Compiling Swift binaries (${SWIFT_TARGET})"
APP_BUNDLE="$WORK_DIR/MacRemote.app"
mkdir -p "$APP_BUNDLE/Contents/MacOS" "$APP_BUNDLE/Contents/Helpers" "$APP_BUNDLE/Contents/Resources"

swiftc -O -target "$SWIFT_TARGET" "$REPO_ROOT/daemon/capture_helper.swift" \
  -o "$APP_BUNDLE/Contents/Helpers/macremote-capture"
swiftc -O -target "$SWIFT_TARGET" "$REPO_ROOT/macos/MacRemoteApp/"*.swift \
  -o "$APP_BUNDLE/Contents/MacOS/MacRemote"

cp -p "$WORK_DIR/icons/AppIcon.icns" "$APP_BUNDLE/Contents/Resources/AppIcon.icns"
cp -p "$REPO_ROOT/NATIVE_SHELL_VERSION" "$APP_BUNDLE/Contents/Resources/NATIVE_SHELL_VERSION"
cp -R "$SEED_DIR" "$APP_BUNDLE/Contents/Resources/bundle_seed"

cat > "$APP_BUNDLE/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>com.local.macremote</string>
  <key>CFBundleName</key>
  <string>MacRemote</string>
  <key>CFBundleDisplayName</key>
  <string>MacRemote</string>
  <key>CFBundleExecutable</key>
  <string>MacRemote</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${NATIVE_SHELL_VER}</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>LSUIElement</key>
  <false/>
  <key>NSScreenCaptureUsageDescription</key>
  <string>MacRemote needs Screen Recording to stream your Mac display to your iPhone over Tailscale.</string>
  <key>NSLocalNetworkUsageDescription</key>
  <string>MacRemote listens locally on 127.0.0.1 and connects to your iPhone over Tailscale.</string>
</dict>
</plist>
PLIST

# 6. Sign helper, executable, and app bundle cleanly (avoid --deep over embedded Python wheels)
echo "==> Signing MacRemote.app with '${SIGN_ID}'"
SIGN_REF="$SIGN_ID"
if [[ "$SIGN_ID" != "-" ]]; then
  RESOLVED="$(security find-identity -p codesigning 2>/dev/null | awk -v name="\"${SIGN_ID}\"" 'index($0, name) {print $2; exit}' || true)"
  if [[ -n "$RESOLVED" ]]; then
    SIGN_REF="$RESOLVED"
  fi
fi
codesign --force --sign "$SIGN_REF" -i com.local.macremote.capture "$APP_BUNDLE/Contents/Helpers/macremote-capture"
codesign --force --sign "$SIGN_REF" "$APP_BUNDLE/Contents/MacOS/MacRemote"
codesign --force --sign "$SIGN_REF" "$APP_BUNDLE"
codesign -v "$APP_BUNDLE"
echo "[OK]   Signed MacRemote.app"

# 7. Build DMG with /Applications shortcut
DMG_NAME="MacRemote-${VERSION}-${ARCH}.dmg"
DMG_PATH="$OUT_DIR/$DMG_NAME"
DMG_STAGE="$WORK_DIR/dmg_stage"
mkdir -p "$DMG_STAGE"
ditto "$APP_BUNDLE" "$DMG_STAGE/MacRemote.app"
ln -s /Applications "$DMG_STAGE/Applications"

echo "==> Creating DMG: $DMG_PATH"
hdiutil create -volname "MacRemote ${VERSION}" -srcfolder "$DMG_STAGE" -ov -format UDZO "$DMG_PATH" >/dev/null

# 8. Build Hot Payload archive (Python daemon + web + VERSION — excludes .env & native Swift)
PAYLOAD_NAME="macremote-payload-${VERSION}.tar.gz"
PAYLOAD_PATH="$OUT_DIR/$PAYLOAD_NAME"
PAYLOAD_STAGE="$WORK_DIR/payload_stage"
mkdir -p "$PAYLOAD_STAGE/daemon" "$PAYLOAD_STAGE/web"
cp -p "$REPO_ROOT/VERSION" "$PAYLOAD_STAGE/VERSION"
cp -p "$REPO_ROOT/NATIVE_SHELL_VERSION" "$PAYLOAD_STAGE/NATIVE_SHELL_VERSION"
cp -p "$REPO_ROOT/requirements.lock" "$PAYLOAD_STAGE/requirements.lock"
rsync -a --no-links \
  --exclude '.env' \
  --exclude '__pycache__' \
  --exclude '*.pyc' \
  "$REPO_ROOT/daemon/" "$PAYLOAD_STAGE/daemon/"
rsync -a --no-links "$REPO_ROOT/web/" "$PAYLOAD_STAGE/web/"

echo "==> Creating Hot Payload archive: $PAYLOAD_PATH"
tar -czf "$PAYLOAD_PATH" -C "$PAYLOAD_STAGE" VERSION NATIVE_SHELL_VERSION requirements.lock daemon web

# 9. Generate SHA256SUMS.txt & release-manifest.json
DMG_SHA="$(shasum -a 256 "$DMG_PATH" | awk '{print $1}')"
PAYLOAD_SHA="$(shasum -a 256 "$PAYLOAD_PATH" | awk '{print $1}')"

cat > "$OUT_DIR/SHA256SUMS.txt" <<SUMS
${DMG_SHA}  ${DMG_NAME}
${PAYLOAD_SHA}  ${PAYLOAD_NAME}
SUMS

RELEASE_BASE="https://github.com/${REPO_SLUG}/releases/download/v${VERSION}"
cat > "$OUT_DIR/release-manifest.json" <<JSON
{
  "version": "${VERSION}",
  "native_shell_version": ${NATIVE_SHELL_VER},
  "min_macos": "14.0",
  "arch": "${ARCH}",
  "payload": {
    "filename": "${PAYLOAD_NAME}",
    "url": "${RELEASE_BASE}/${PAYLOAD_NAME}",
    "sha256": "${PAYLOAD_SHA}"
  },
  "dmg": {
    "filename": "${DMG_NAME}",
    "url": "${RELEASE_BASE}/${DMG_NAME}",
    "sha256": "${DMG_SHA}"
  }
}
JSON

echo "==> Release artifacts ready in $OUT_DIR:"
ls -lh "$OUT_DIR"
