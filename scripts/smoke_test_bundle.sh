#!/usr/bin/env bash
set -euo pipefail

# Smoke-test a standalone MacRemote.app or .dmg in a completely clean environment
# (PATH=/usr/bin:/bin, zero Homebrew, zero system Python 3.13, isolated MACREMOTE_HOME).

TARGET="${1:-}"
if [[ -z "$TARGET" || ! -e "$TARGET" ]]; then
  echo "Usage: $0 <path/to/MacRemote.app | path/to/MacRemote.dmg>" >&2
  exit 1
fi

TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/macremote-smoke-XXXXXX")"
MOUNT_DIR=""
DAEMON_PID=""

cleanup() {
  if [[ -n "$DAEMON_PID" ]] && kill -0 "$DAEMON_PID" >/dev/null 2>&1; then
    kill "$DAEMON_PID" >/dev/null 2>&1 || true
    wait "$DAEMON_PID" >/dev/null 2>&1 || true
  fi
  if [[ -n "$MOUNT_DIR" && -d "$MOUNT_DIR" ]]; then
    hdiutil detach "$MOUNT_DIR" -quiet >/dev/null 2>&1 || true
  fi
  rm -rf "$TMP_ROOT"
}
trap cleanup EXIT

APP_PATH="$TARGET"
if [[ "$TARGET" == *.dmg ]]; then
  MOUNT_DIR="$TMP_ROOT/mnt"
  mkdir -p "$MOUNT_DIR"
  echo "==> Mounting $TARGET"
  hdiutil attach "$TARGET" -mountpoint "$MOUNT_DIR" -nobrowse -quiet
  APP_PATH="$MOUNT_DIR/MacRemote.app"
fi

if [[ ! -x "$APP_PATH/Contents/MacOS/MacRemote" ]]; then
  echo "ERROR: MacRemote executable missing inside $APP_PATH" >&2
  exit 1
fi

if [[ ! -x "$APP_PATH/Contents/Helpers/macremote-capture" ]]; then
  echo "ERROR: macremote-capture helper missing inside $APP_PATH" >&2
  exit 1
fi

codesign -v "$APP_PATH"
echo "[OK]   codesign verification passed"

RT_DIR="$TMP_ROOT/runtime"
CLEAN_HOME="$TMP_ROOT/home"
mkdir -p "$CLEAN_HOME"

echo "==> Running --self-test-bootstrap with PATH=/usr/bin:/bin"
BOOT_JSON="$(env -i PATH=/usr/bin:/bin HOME="$CLEAN_HOME" MACREMOTE_HOME="$RT_DIR" \
  "$APP_PATH/Contents/MacOS/MacRemote" --self-test-bootstrap)"
echo "       bootstrap: $BOOT_JSON"

if [[ ! -x "$RT_DIR/python/bin/python3" ]]; then
  echo "ERROR: Bootstrapped embedded Python missing at $RT_DIR/python/bin/python3" >&2
  exit 1
fi
if [[ ! -f "$RT_DIR/daemon/.env" ]]; then
  echo "ERROR: Bootstrapped daemon/.env missing" >&2
  exit 1
fi
ENV_PERM="$(stat -f '%Lp' "$RT_DIR/daemon/.env")"
if [[ "$ENV_PERM" != "600" ]]; then
  echo "ERROR: Expected daemon/.env mode 600, got $ENV_PERM" >&2
  exit 1
fi
echo "[OK]   Bootstrapped runtime and daemon/.env (mode 600)"

PORT="$(grep -E '^PORT=' "$RT_DIR/daemon/.env" | cut -d= -f2 | tr -d '[:space:]')"
echo "==> Starting dry-run daemon via embedded Python on 127.0.0.1:${PORT} (PATH=/usr/bin:/bin)"
(
  cd "$RT_DIR"
  exec env -i PATH=/usr/bin:/bin HOME="$CLEAN_HOME" MACREMOTE_DRY_RUN=1 \
    "$RT_DIR/python/bin/python3" -m daemon
) >"$TMP_ROOT/stdout.log" 2>"$TMP_ROOT/stderr.log" &
DAEMON_PID="$!"

OK=0
for _ in $(seq 1 20); do
  if /usr/bin/curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
    OK=1
    break
  fi
  sleep 0.5
done

if [[ "$OK" != "1" ]]; then
  echo "ERROR: Standalone daemon failed /health check" >&2
  cat "$TMP_ROOT/stderr.log" >&2 || true
  exit 1
fi

HEALTH_BODY="$(/usr/bin/curl -fsS "http://127.0.0.1:${PORT}/health")"
echo "[OK]   Standalone /health returned: $HEALTH_BODY"
