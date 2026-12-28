#!/usr/bin/env bash
set -euo pipefail

# One-time helper for developers: authorize /usr/bin/codesign to use the
# "MacRemote Dev" signing identity in login.keychain-db without prompting
# for the macOS password on every native Swift rebuild.
#
# Usage:
#   ./scripts/fix_codesign_keychain.sh          # interactive one-time ACL update
#   ./scripts/fix_codesign_keychain.sh --check  # inspect only (no keychain change)

SIGN_ID="${CODESIGN_IDENTITY:-MacRemote Dev}"
KEYCHAIN_PATH="${HOME}/Library/Keychains/login.keychain-db"
CHECK_ONLY=0

if [[ "${1:-}" == "--check" ]]; then
  CHECK_ONLY=1
elif [[ -n "${1:-}" ]]; then
  echo "Usage: $0 [--check]" >&2
  exit 1
fi

if [[ ! -f "$KEYCHAIN_PATH" ]]; then
  echo "ERROR: Login keychain not found at $KEYCHAIN_PATH" >&2
  exit 1
fi

MATCH_LINES="$(security find-identity -p codesigning "$KEYCHAIN_PATH" 2>/dev/null | grep -F "\"${SIGN_ID}\"" || true)"
if [[ -z "$MATCH_LINES" ]]; then
  echo "WARNING: Code signing identity '${SIGN_ID}' not found in $KEYCHAIN_PATH."
  echo "         Create a self-signed Code Signing certificate named '${SIGN_ID}' in Keychain Access first."
  exit 1
fi

echo "==> Found signing identity '${SIGN_ID}' in $KEYCHAIN_PATH:"
echo "$MATCH_LINES"

if [[ "$CHECK_ONLY" == "1" ]]; then
  echo "[OK]   --check mode: keychain was not modified."
  exit 0
fi

if [[ ! -t 0 ]]; then
  echo "ERROR: This script must be run interactively in Terminal so macOS can verify your keychain password." >&2
  exit 1
fi

echo ""
echo "This will run:"
echo "  security set-key-partition-list -S apple-tool:,apple:,codesign: -s \"$KEYCHAIN_PATH\""
echo "You will be asked for your login keychain password once; after that, codesign"
echo "will no longer prompt on rebuilds of '${SIGN_ID}'."
echo ""
read -r -p "Proceed? [y/N] " ans
if [[ ! "$ans" =~ ^[Yy]$ ]]; then
  echo "Cancelled."
  exit 0
fi

security set-key-partition-list -S apple-tool:,apple:,codesign: -s "$KEYCHAIN_PATH"
echo "[OK]   Keychain partition list updated for codesign."
