#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

if [[ ! -x ".venv/bin/pytest" || ! -x ".venv/bin/ruff" ]]; then
  echo "ERROR: .venv is missing ruff/pytest. Run ./scripts/setup.sh first." >&2
  exit 1
fi

echo "==> [1/6] Ruff lint & format"
.venv/bin/ruff check .
.venv/bin/ruff format --check .

echo "==> [2/6] Pytest (MACREMOTE_DRY_RUN=1)"
MACREMOTE_DRY_RUN=1 .venv/bin/pytest -q

echo "==> [3/6] JavaScript syntax"
for f in web/*.js web/modules/*.js; do
  node --check "$f"
done

echo "==> [4/6] Shell syntax"
for f in scripts/*.sh .githooks/*; do
  [[ -f "$f" ]] || continue
  bash -n "$f"
done

echo "==> [5/6] JSON & Swift build"
.venv/bin/python -m json.tool daemon/shortcuts.json >/dev/null
.venv/bin/python -m json.tool web/manifest.json >/dev/null
mkdir -p build
swiftc -O daemon/capture_helper.swift -o build/macremote-capture

echo "==> [6/7] Theme contrast & hardcoded color check"
.venv/bin/python scripts/check_theme.py
HARDCODED_COLORS="$(
  grep -rnE '#[0-9a-fA-F]{3,8}\b|rgba?\(|hsla?\(|oklch\(' web/ \
    --exclude-dir=theme \
    --exclude='icon.svg' \
    --exclude='manifest.json' \
    --exclude='*.png' \
    --exclude='*.ico' \
    --exclude='*.woff2' || true
)"
if [[ -n "$HARDCODED_COLORS" ]]; then
  echo "ERROR: Hardcoded color found outside web/theme/:" >&2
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
if git grep -nE 'MAC_REMOTE_TOKEN=[0-9a-f]{16,}' -- ':!*.example' >/dev/null 2>&1; then
  echo "ERROR: Potential hardcoded token found in tracked files!" >&2
  git grep -nE 'MAC_REMOTE_TOKEN=[0-9a-f]{16,}' -- ':!*.example' >&2
  exit 1
fi

echo "ALL CHECKS PASSED."
