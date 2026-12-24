#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

PLIST_LABEL="com.local.macremote"
UID_NUM="$(id -u)"
TARGET_REF="${1:-}"

if ! git rev-parse --git-dir >/dev/null 2>&1; then
  echo "ERROR: Not a git repository." >&2
  exit 1
fi

if [[ -n "$(git status --porcelain)" ]]; then
  echo "ERROR: Working tree has uncommitted changes. Commit or stash before updating." >&2
  exit 1
fi

PREV_COMMIT="$(git rev-parse HEAD)"
echo "==> Current commit: $PREV_COMMIT"

echo "==> Fetching tags"
git fetch --tags

if [[ -z "$TARGET_REF" ]]; then
  TARGET_REF="$(git tag --sort=-v:refname | head -n 1 || true)"
  if [[ -z "$TARGET_REF" ]]; then
    echo "ERROR: No git tags found. Specify a tag or commit: ./scripts/update.sh <ref>" >&2
    exit 1
  fi
fi

echo "==> Updating to target: $TARGET_REF"

BACKUP_VENV=""
BACKUP_HELPER=""
STAGING_VENV="$REPO_ROOT/.venv_new"
STAGING_HELPER="$REPO_ROOT/build/macremote-capture.new"

cleanup_staging() {
  rm -rf "$STAGING_VENV" "$STAGING_HELPER"
}

rollback() {
  local reason="$1"
  echo "ERROR: Update failed ($reason). Rolling back to $PREV_COMMIT..." >&2
  git checkout -f "$PREV_COMMIT" >/dev/null 2>&1 || true
  if [[ -n "$BACKUP_VENV" && -d "$BACKUP_VENV" ]]; then
    rm -rf "$REPO_ROOT/.venv"
    mv "$BACKUP_VENV" "$REPO_ROOT/.venv"
  fi
  if [[ -n "$BACKUP_HELPER" && -f "$BACKUP_HELPER" ]]; then
    mv "$BACKUP_HELPER" "$REPO_ROOT/build/macremote-capture"
  fi
  cleanup_staging
  launchctl kickstart -k "gui/${UID_NUM}/${PLIST_LABEL}" >/dev/null 2>&1 || true
  echo "==> Rollback completed." >&2
  exit 1
}

trap 'rollback "unexpected error at line $LINENO"' ERR

git checkout "$TARGET_REF"

PY_BIN="/opt/homebrew/bin/python3.13"
[[ -x "$PY_BIN" ]] || PY_BIN="$(command -v python3)"

echo "==> Building staging venv"
rm -rf "$STAGING_VENV"
"$PY_BIN" -m venv "$STAGING_VENV"
if [[ -f "requirements.lock" ]]; then
  "$STAGING_VENV/bin/pip" install -r requirements.lock
else
  "$STAGING_VENV/bin/pip" install -r requirements.txt
fi

echo "==> Building staging capture helper"
mkdir -p build
swiftc -O daemon/capture_helper.swift -o "$STAGING_HELPER"
codesign --force --sign - "$STAGING_HELPER"

echo "==> Running dry-run test suite on staging venv"
MACREMOTE_DRY_RUN=1 "$STAGING_VENV/bin/pytest" -q

echo "==> Swapping venv & helper"
BACKUP_VENV="$REPO_ROOT/.venv_prev"
BACKUP_HELPER="$REPO_ROOT/build/macremote-capture.prev"
rm -rf "$BACKUP_VENV" "$BACKUP_HELPER"

if [[ -d "$REPO_ROOT/.venv" ]]; then
  mv "$REPO_ROOT/.venv" "$BACKUP_VENV"
fi
mv "$STAGING_VENV" "$REPO_ROOT/.venv"

if [[ -f "$REPO_ROOT/build/macremote-capture" ]]; then
  mv "$REPO_ROOT/build/macremote-capture" "$BACKUP_HELPER"
fi
mv "$STAGING_HELPER" "$REPO_ROOT/build/macremote-capture"

echo "==> Restarting LaunchAgent"
launchctl kickstart -k "gui/${UID_NUM}/${PLIST_LABEL}"

PORT="8765"
if [[ -f "daemon/.env" ]]; then
  PORT="$(grep -E '^PORT=' daemon/.env | cut -d= -f2 | tr -d '[:space:]' || echo 8765)"
fi

echo "==> Health checking http://127.0.0.1:${PORT}/health"
HEALTH_OK=0
for _ in $(seq 1 15); do
  if curl -fsS "http://127.0.0.1:${PORT}/health" >/dev/null 2>&1; then
    HEALTH_OK=1
    break
  fi
  sleep 1
done

if [[ "$HEALTH_OK" != "1" ]]; then
  rollback "health check failed on port ${PORT}"
fi

EXPECTED_VERSION="$(tr -d '[:space:]' < VERSION)"
TOKEN="$(grep -E '^MAC_REMOTE_TOKEN=' daemon/.env | cut -d= -f2 | tr -d '[:space:]' || true)"
if [[ -n "$TOKEN" ]]; then
  ACTUAL_VERSION="$(curl -fsS -H "Authorization: Bearer ${TOKEN}" "http://127.0.0.1:${PORT}/api/status" | "$REPO_ROOT/.venv/bin/python" -c 'import sys,json; print(json.load(sys.stdin).get("version",""))')"
  if [[ "$ACTUAL_VERSION" != "$EXPECTED_VERSION" ]]; then
    rollback "version mismatch (expected $EXPECTED_VERSION, got $ACTUAL_VERSION)"
  fi
fi

trap - ERR
rm -rf "$BACKUP_VENV" "$BACKUP_HELPER"
cleanup_staging
echo "==> Update succeeded: v${EXPECTED_VERSION} (${TARGET_REF})"
