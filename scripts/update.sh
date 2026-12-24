#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

RUNTIME_DIR="${MACREMOTE_HOME:-$HOME/Library/Application Support/MacRemote}"
APP_BUNDLE="${MACREMOTE_APP_PATH:-$HOME/Applications/MacRemote.app}"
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

echo "==> Updating dev repo to: $TARGET_REF"

rollback() {
  local reason="$1"
  echo "ERROR: Update failed ($reason). Rolling back to $PREV_COMMIT..." >&2
  git checkout -f "$PREV_COMMIT" >/dev/null 2>&1 || true
  MACREMOTE_HOME="$RUNTIME_DIR" MACREMOTE_APP_PATH="$APP_BUNDLE" "$REPO_ROOT/scripts/deploy.sh" || true
  echo "==> Rollback completed." >&2
  exit 1
}

trap 'rollback "unexpected error at line $LINENO"' ERR

git checkout "$TARGET_REF"

echo "==> Running dry-run test suite in dev repo"
MACREMOTE_DRY_RUN=1 "$REPO_ROOT/.venv/bin/pytest" -q

echo "==> Deploying new version to $RUNTIME_DIR and $APP_BUNDLE"
MACREMOTE_HOME="$RUNTIME_DIR" MACREMOTE_APP_PATH="$APP_BUNDLE" "$REPO_ROOT/scripts/deploy.sh"

trap - ERR
echo "==> Update succeeded: v$(tr -d '[:space:]' < VERSION) (${TARGET_REF})"
