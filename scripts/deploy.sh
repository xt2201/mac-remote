#!/usr/bin/env bash
set -euo pipefail

FORCE_REBUILD_APP="${FORCE_REBUILD_APP:-0}"
for arg in "$@"; do
  case "$arg" in
    --force-rebuild-app)
      FORCE_REBUILD_APP=1
      ;;
    *)
      echo "ERROR: Unknown argument: $arg" >&2
      echo "Usage: $0 [--force-rebuild-app]" >&2
      exit 1
      ;;
  esac
done

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUNTIME_DIR="${MACREMOTE_HOME:-$HOME/Library/Application Support/MacRemote}"
APP_DST="${MACREMOTE_APP_PATH:-/Applications/MacRemote.app}"
LOG_DIR="$HOME/Library/Logs/MacRemote"
SIGN_ID="${CODESIGN_IDENTITY:-MacRemote Dev}"
PY_BIN="${PYTHON_BIN:-/opt/homebrew/bin/python3.13}"
SWIFT_TARGET="${SWIFT_TARGET:-$(uname -m)-apple-macosx14.0}"

if [[ ! -x "$PY_BIN" ]]; then
  PY_BIN="$(command -v python3)"
fi

echo "==> Deploying MacRemote"
echo "    Source:  $REPO_ROOT"
echo "    Runtime: $RUNTIME_DIR"
echo "    App:     $APP_DST"
echo "    Logs:    $LOG_DIR"
echo "    Signer:  $SIGN_ID"

mkdir -p "$RUNTIME_DIR/daemon" "$RUNTIME_DIR/web" "$RUNTIME_DIR/build" "$RUNTIME_DIR/scripts" "$LOG_DIR" "$(dirname "$APP_DST")"
chmod 700 "$RUNTIME_DIR/daemon"

# 0. Build React PWA frontend into web/ (users never need Node.js; built assets live in web/)
if [[ -f "$REPO_ROOT/frontend/package.json" ]]; then
  if ! command -v npm >/dev/null 2>&1; then
    echo "ERROR: npm not found. Install Node.js 22+ to build frontend/." >&2
    exit 1
  fi
  echo "==> Building frontend/ -> web/"
  (
    cd "$REPO_ROOT/frontend"
    if [[ ! -d node_modules ]]; then
      npm ci
    fi
    npm run build
  )
fi

# 1. Copy runtime files (never symlink into ~/Documents, never overwrite runtime daemon/.env)
cp -p "$REPO_ROOT/VERSION" "$RUNTIME_DIR/VERSION"
cp -p "$REPO_ROOT/NATIVE_SHELL_VERSION" "$RUNTIME_DIR/NATIVE_SHELL_VERSION"
cp -p "$REPO_ROOT/requirements.txt" "$RUNTIME_DIR/requirements.txt"
if [[ -f "$REPO_ROOT/requirements.lock" ]]; then
  cp -p "$REPO_ROOT/requirements.lock" "$RUNTIME_DIR/requirements.lock"
fi

rsync -a --delete --no-links \
  --exclude '.env' \
  --exclude '__pycache__' \
  --exclude '*.pyc' \
  "$REPO_ROOT/daemon/" "$RUNTIME_DIR/daemon/"

rsync -a --delete --no-links "$REPO_ROOT/web/" "$RUNTIME_DIR/web/"
mkdir -p "$RUNTIME_DIR/macos/MacRemoteApp"
rsync -a --delete --no-links "$REPO_ROOT/macos/MacRemoteApp/" "$RUNTIME_DIR/macos/MacRemoteApp/"

for s in run.sh install_launchd.sh doctor.sh rotate_token.sh uninstall.sh fix_codesign_keychain.sh generate_icons.py svg_render.swift; do
  cp -p "$REPO_ROOT/scripts/$s" "$RUNTIME_DIR/scripts/$s"
  if [[ "$s" == *.sh || "$s" == *.py ]]; then
    chmod +x "$RUNTIME_DIR/scripts/$s"
  fi
done

# 2. Ensure runtime daemon/.env exists (preserve existing token & settings on re-deploy)
if [[ ! -f "$RUNTIME_DIR/daemon/.env" ]]; then
  if [[ -f "$REPO_ROOT/daemon/.env" ]]; then
    echo "==> Copying daemon/.env to runtime (preserving token & PORT)"
    cp "$REPO_ROOT/daemon/.env" "$RUNTIME_DIR/daemon/.env"
  else
    echo "==> Creating fresh runtime daemon/.env"
    TOKEN="$(openssl rand -hex 24)"
    cat > "$RUNTIME_DIR/daemon/.env" <<EOF
HOST=127.0.0.1
PORT=8766
MAC_REMOTE_TOKEN=${TOKEN}
ALLOWED_ORIGINS=
ENABLE_UNLOCK=1
ENABLE_PRIVACY_DIM=1
ENABLE_KEEP_QUIET=1
ENABLE_AUDIO=1
ENABLE_WATCH=0
MACREMOTE_DRY_RUN=0
EOF
  fi
fi
chmod 600 "$RUNTIME_DIR/daemon/.env"

# 3. Ensure isolated runtime .venv (zero references to ~/Documents)
LOCK_HASH=""
if [[ -f "$RUNTIME_DIR/requirements.lock" ]]; then
  LOCK_HASH="$(shasum -a 256 "$RUNTIME_DIR/requirements.lock" | awk '{print $1}')"
fi
PREV_HASH="$(cat "$RUNTIME_DIR/.venv/.lock_sha256" 2>/dev/null || true)"

if [[ ! -x "$RUNTIME_DIR/.venv/bin/python" || "$LOCK_HASH" != "$PREV_HASH" ]]; then
  echo "==> Preparing isolated runtime .venv ($PY_BIN)"
  if [[ ! -x "$RUNTIME_DIR/.venv/bin/python" ]]; then
    "$PY_BIN" -m venv "$RUNTIME_DIR/.venv"
  fi
  DEV_SP="$(find "$REPO_ROOT/.venv/lib" -maxdepth 2 -name site-packages -type d 2>/dev/null | head -n 1 || true)"
  RT_SP="$(find "$RUNTIME_DIR/.venv/lib" -maxdepth 2 -name site-packages -type d | head -n 1)"
  if [[ -n "$DEV_SP" && -d "$DEV_SP" && "${FORCE_PIP_INSTALL:-0}" != "1" ]]; then
    echo "==> Copying pre-installed packages from dev .venv into isolated runtime .venv"
    rsync -a --delete --no-links "$DEV_SP/" "$RT_SP/"
  else
    echo "==> Installing dependencies from requirements.lock into runtime .venv"
    "$RUNTIME_DIR/.venv/bin/pip" install --upgrade pip >/dev/null
    "$RUNTIME_DIR/.venv/bin/pip" install -r "$RUNTIME_DIR/requirements.lock"
  fi
  if [[ -n "$LOCK_HASH" ]]; then
    echo "$LOCK_HASH" > "$RUNTIME_DIR/.venv/.lock_sha256"
  fi
fi

# Verify runtime python can import daemon dependencies cleanly
"$RUNTIME_DIR/.venv/bin/python" -c "import fastapi, uvicorn, aiortc, av, PIL, Quartz, AppKit, ApplicationServices"

# 4. Smart incremental native build: skip swiftc + codesign + .app replacement when Swift/icon/plist inputs are unchanged.
# Intentionally excludes VERSION so Python/Web releases never force a native rebuild or TCC/Keychain prompt.
NATIVE_HASH_FILE="$RUNTIME_DIR/.native_sha256"
HELPER_DST="$RUNTIME_DIR/build/macremote-capture"
NATIVE_SHELL_VER="$(tr -d '[:space:]' < "$RUNTIME_DIR/NATIVE_SHELL_VERSION")"
APP_VERSION="$(tr -d '[:space:]' < "$RUNTIME_DIR/VERSION")"

compute_native_hash() {
  {
    printf 'native_shell_version=%s\n' "$NATIVE_SHELL_VER"
    printf 'bundle_id=com.local.macremote\n'
    printf 'min_macos=14.0\n'
    printf 'swift_target=%s\n' "$SWIFT_TARGET"
    printf 'sign_id=%s\n' "$SIGN_ID"
    for f in "$RUNTIME_DIR/daemon/capture_helper.swift" "$RUNTIME_DIR/macos/MacRemoteApp/"*.swift "$REPO_ROOT/frontend/public/icon.svg" "$RUNTIME_DIR/scripts/generate_icons.py" "$RUNTIME_DIR/scripts/svg_render.swift"; do
      if [[ -f "$f" ]]; then
        printf '%s:%s\n' "$(basename "$f")" "$(shasum -a 256 "$f" | awk '{print $1}')"
      fi
    done
  } | shasum -a 256 | awk '{print $1}'
}

NATIVE_HASH="$(compute_native_hash)"
PREV_NATIVE_HASH="$(cat "$NATIVE_HASH_FILE" 2>/dev/null || true)"

NEED_NATIVE_BUILD=1
if [[ "$FORCE_REBUILD_APP" != "1" \
   && -n "$PREV_NATIVE_HASH" \
   && "$NATIVE_HASH" == "$PREV_NATIVE_HASH" \
   && -x "$APP_DST/Contents/MacOS/MacRemote" \
   && -x "$APP_DST/Contents/Helpers/macremote-capture" \
   && -x "$HELPER_DST" ]] \
   && codesign -v "$APP_DST" >/dev/null 2>&1; then
  NEED_NATIVE_BUILD=0
fi

if [[ "$NEED_NATIVE_BUILD" == "0" ]]; then
  echo "[SKIP] Native Swift binaries unchanged (hash ${NATIVE_HASH:0:12}) — skipping swiftc, codesign, and .app replacement"
else
  echo "==> Generating AppIcon.icns and building/signing helper & MacRemote.app with '$SIGN_ID'"
  "$RUNTIME_DIR/.venv/bin/python" "$RUNTIME_DIR/scripts/generate_icons.py" \
    --svg "$RUNTIME_DIR/web/icon.svg" \
    --web-dir "$RUNTIME_DIR/web" \
    --build-dir "$RUNTIME_DIR/build" \
    --icns-only

  HELPER_TMP="$RUNTIME_DIR/build/macremote-capture.new"
  LEGACY_USER_APP="$HOME/Applications/MacRemote.app"
  LEGACY_RT_APP="$RUNTIME_DIR/MacRemote.app"
  APP_STAGE="$RUNTIME_DIR/build/app_stage"
  APP_TMP="$APP_STAGE/MacRemote.app"

  MATCH_HASHES="$(security find-identity -p codesigning 2>/dev/null | awk -v name="\"${SIGN_ID}\"" 'index($0, name) {print $2}' || true)"
  if [[ -z "$MATCH_HASHES" ]]; then
    echo "ERROR: Code signing identity '${SIGN_ID}' not found in login keychain." >&2
    exit 1
  fi

  # Resolve exact SHA-1 hash to avoid ambiguity when multiple certs share the same CN.
  SIGN_REF=""
  for existing in "$APP_DST" "$LEGACY_USER_APP" "$LEGACY_RT_APP" "$HELPER_DST"; do
    if [[ -e "$existing" ]]; then
      PREV_HASH="$(codesign -d -r - "$existing" 2>&1 | sed -n 's/.*certificate root = H"\([0-9a-fA-F]*\)".*/\1/p' | tr '[:lower:]' '[:upper:]' | head -n 1 || true)"
      if [[ -n "$PREV_HASH" ]] && echo "$MATCH_HASHES" | grep -qx "$PREV_HASH"; then
        SIGN_REF="$PREV_HASH"
        break
      fi
    fi
  done
  if [[ -z "$SIGN_REF" ]]; then
    SIGN_REF="$(echo "$MATCH_HASHES" | head -n 1)"
  fi
  echo "    Using identity hash: $SIGN_REF"

  cleanup_build_tmp() {
    rm -rf "$HELPER_TMP" "$APP_STAGE"
  }
  trap cleanup_build_tmp EXIT

  swiftc -O -target "$SWIFT_TARGET" "$RUNTIME_DIR/daemon/capture_helper.swift" -o "$HELPER_TMP"
  codesign --force --sign "$SIGN_REF" "$HELPER_TMP"
  codesign -v "$HELPER_TMP"
  mv "$HELPER_TMP" "$HELPER_DST"

  rm -rf "$APP_STAGE"
  mkdir -p "$APP_TMP/Contents/MacOS" "$APP_TMP/Contents/Helpers" "$APP_TMP/Contents/Resources"
  cp -p "$HELPER_DST" "$APP_TMP/Contents/Helpers/macremote-capture"
  codesign --force --sign "$SIGN_REF" -i com.local.macremote.capture "$APP_TMP/Contents/Helpers/macremote-capture"
  cp -p "$RUNTIME_DIR/build/AppIcon.icns" "$APP_TMP/Contents/Resources/AppIcon.icns"
  cp -p "$RUNTIME_DIR/NATIVE_SHELL_VERSION" "$APP_TMP/Contents/Resources/NATIVE_SHELL_VERSION"
  cat > "$APP_TMP/Contents/Info.plist" <<PLIST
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
  <string>${APP_VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${NATIVE_SHELL_VER}</string>
  <key>LSMinimumSystemVersion</key>
  <string>14.0</string>
  <key>LSUIElement</key>
  <false/>
  <key>NSScreenCaptureUsageDescription</key>
  <string>MacRemote needs Screen Recording to stream your Mac display to your iPhone over Tailscale.</string>
</dict>
</plist>
PLIST
  swiftc -O -target "$SWIFT_TARGET" "$RUNTIME_DIR/macos/MacRemoteApp/"*.swift -o "$APP_TMP/Contents/MacOS/MacRemote"
  codesign --force --sign "$SIGN_REF" "$APP_TMP"
  codesign -v "$APP_TMP"
  rm -rf "$APP_DST"
  ditto "$APP_TMP" "$APP_DST"
  codesign -v "$APP_DST"
  rm -rf "$APP_STAGE"
  trap - EXIT

  echo "$NATIVE_HASH" > "$NATIVE_HASH_FILE"

  LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
  # Remove legacy bundle paths so LaunchServices / Spotlight / System Settings resolve strictly to /Applications/MacRemote.app
  for legacy in "$LEGACY_USER_APP" "$LEGACY_RT_APP"; do
    if [[ "$legacy" != "$APP_DST" && -e "$legacy" ]]; then
      if [[ -x "$LSREGISTER" ]]; then
        "$LSREGISTER" -u "$legacy" >/dev/null 2>&1 || true
      fi
      rm -rf "$legacy"
    fi
  done

  if [[ -x "$LSREGISTER" ]]; then
    "$LSREGISTER" -f "$APP_DST" >/dev/null 2>&1 || true
  fi
  killall iconservicesagent >/dev/null 2>&1 || true
fi

# Record deploy metadata (no secrets)
COMMIT="$(git -C "$REPO_ROOT" rev-parse --short HEAD 2>/dev/null || echo unknown)"
cat > "$RUNTIME_DIR/DEPLOYED_INFO" <<EOF
version=${APP_VERSION}
commit=${COMMIT}
deployed_at=$(date -u '+%Y-%m-%dT%H:%M:%SZ')
EOF

# 5. Assert zero symlinks point into ~/Documents
DOC_LINKS="$(find "$RUNTIME_DIR" "$APP_DST" -type l -exec sh -c 'target="$(readlink "$1")"; case "$target" in *"/Documents/"*) echo "$1 -> $target";; esac' _ {} \;)"
if [[ -n "$DOC_LINKS" ]]; then
  echo "ERROR: Found symlinks pointing into ~/Documents:" >&2
  echo "$DOC_LINKS" >&2
  exit 1
fi
echo "[OK]   No symlinks pointing into ~/Documents"

# 6. Install/restart LaunchAgent pointing strictly at ~/Applications/MacRemote.app + runtime dir
echo "==> Installing/restarting LaunchAgent"
MACREMOTE_HOME="$RUNTIME_DIR" MACREMOTE_APP_PATH="$APP_DST" "$RUNTIME_DIR/scripts/install_launchd.sh"

# 7. Health check
PORT="$(grep -E '^PORT=' "$RUNTIME_DIR/daemon/.env" | cut -d= -f2 | tr -d '[:space:]' || echo 8766)"
echo "==> Checking http://127.0.0.1:${PORT}/health"
HEALTH_OK=0
for _ in $(seq 1 20); do
  if curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
    HEALTH_OK=1
    break
  fi
  sleep 1
done

if [[ "$HEALTH_OK" != "1" ]]; then
  echo "ERROR: Health check failed on http://127.0.0.1:${PORT}/health" >&2
  echo "--- stderr.log ---" >&2
  tail -n 20 "$LOG_DIR/stderr.log" >&2 || true
  exit 1
fi
echo "[OK]   Health check passed: http://127.0.0.1:${PORT}/health"

# 8. Diagnostics
MACREMOTE_HOME="$RUNTIME_DIR" MACREMOTE_APP_PATH="$APP_DST" "$RUNTIME_DIR/scripts/doctor.sh"
