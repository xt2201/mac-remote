#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

if [[ ! -x ".venv/bin/pytest" || ! -x ".venv/bin/ruff" ]]; then
  echo "ERROR: .venv is missing ruff/pytest. Run ./scripts/setup.sh first." >&2
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "ERROR: npm is required to verify and build frontend/. Install Node.js 22+." >&2
  exit 1
fi

echo "==> [1/7] Ruff lint & format"
.venv/bin/ruff check .
.venv/bin/ruff format --check .

echo "==> [2/7] Frontend typecheck, lint, test & build"
(
  cd frontend
  if [[ ! -d node_modules ]]; then
    npm ci
  fi
  npm run typecheck
  npm run lint
  npm test
  npm run build
)

echo "==> [3/7] Pytest (MACREMOTE_DRY_RUN=1)"
MACREMOTE_DRY_RUN=1 .venv/bin/pytest -q --ignore=tests/e2e
if .venv/bin/python -c "import playwright" 2>/dev/null; then
  MACREMOTE_DRY_RUN=1 .venv/bin/pytest tests/e2e -q
fi

echo "==> [4/7] Shell syntax"
for f in install.sh scripts/*.sh .githooks/*; do
  [[ -f "$f" ]] || continue
  bash -n "$f"
done

if command -v ruby >/dev/null 2>&1 && [[ -f "Casks/macremote.rb" ]]; then
  ruby -c Casks/macremote.rb >/dev/null
fi

echo "==> [5/7] JSON, YAML & Swift build"
.venv/bin/python -m json.tool daemon/shortcuts.json >/dev/null
.venv/bin/python -m json.tool frontend/public/manifest.json >/dev/null
.venv/bin/python -c "import yaml; yaml.safe_load(open('.github/workflows/ci.yml')); yaml.safe_load(open('.github/workflows/release.yml'))"
mkdir -p build
SWIFT_TARGET="${SWIFT_TARGET:-$(uname -m)-apple-macosx14.0}"
swiftc -O -target "$SWIFT_TARGET" daemon/capture_helper.swift -o build/macremote-capture
swiftc -O -target "$SWIFT_TARGET" macos/MacRemoteApp/*.swift -o build/MacRemote-check

echo "==> [6/7] Theme contrast & hardcoded color check"
.venv/bin/python scripts/check_theme.py
HARDCODED_COLORS="$(
  grep -rnE '#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|oklch\(' frontend/src/ \
    --exclude-dir=theme || true
)"
if [[ -n "$HARDCODED_COLORS" ]]; then
  echo "ERROR: Hardcoded color found outside frontend/src/styles/theme/:" >&2
  echo "$HARDCODED_COLORS" >&2
  exit 1
fi

echo "==> [7/7] Secret & artifact scan"
if git ls-files --error-unmatch daemon/.env .env >/dev/null 2>&1; then
  echo "ERROR: .env file is tracked by git!" >&2
  exit 1
fi
if git ls-files build/ | grep -q .; then
  echo "ERROR: build/ artifacts are tracked by git!" >&2
  exit 1
fi
if git ls-files web/ | grep -q .; then
  echo "ERROR: Built web/ artifacts must not be tracked by git!" >&2
  exit 1
fi
if git grep -nE 'MAC_REMOTE_TOKEN=[0-9a-f]{16,}' -- ':!*.example' >/dev/null 2>&1; then
  echo "ERROR: Potential hardcoded token found in tracked files!" >&2
  git grep -nE 'MAC_REMOTE_TOKEN=[0-9a-f]{16,}' -- ':!*.example' >&2
  exit 1
fi

echo "ALL CHECKS PASSED."
