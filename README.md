# MacRemote

Self-hosted iPhone Safari PWA + Apple Shortcuts remote control for macOS over **Tailscale** (`\$0`, no Apple Developer account, no cloud relay, no Xcode or Python required).

## Quick Install (30 seconds · macOS 14+ Apple Silicon)

### Option 1: One-Line Installer (Recommended — no Gatekeeper warning)
```bash
curl -fsSL https://raw.githubusercontent.com/xt2201/mac-remote/main/install.sh | bash
```
Downloads the latest `.dmg` from GitHub Releases, verifies its **SHA-256** checksum, installs `MacRemote.app` into `/Applications`, clears quarantine, and launches the Setup Wizard automatically.

### Option 2: Homebrew Cask
```bash
brew tap xt2201/mac-remote https://github.com/xt2201/mac-remote
brew install --cask xt2201/mac-remote/macremote --no-quarantine
```

### Option 3: Direct `.dmg` Download
Download `MacRemote-<version>-arm64.dmg` from [GitHub Releases](https://github.com/xt2201/mac-remote/releases/latest) and drag **MacRemote** into **Applications**.

> **First launch note (macOS 15+):** Because MacRemote is \$0 open-source software without a paid Apple Developer ID, opening a browser-downloaded `.dmg` shows a Gatekeeper warning once. Open **System Settings → Privacy & Security → Open Anyway**, or run:
> ```bash
> xattr -dr com.apple.quarantine /Applications/MacRemote.app
> ```

## First-Run Setup Wizard
When you open **MacRemote.app** for the first time, the built-in bilingual wizard (English by default, Vietnamese when macOS is set to Vietnamese) guides you through 4 one-click steps:
1. **Accessibility** — click to open the exact System Settings pane; the wizard polls live and ticks green automatically.
2. **Screen & System Audio Recording** — click to grant and (if macOS asks) hit **Relaunch & Continue** to resume right where you left off.
3. **Secure HTTPS via Tailscale** — detects Tailscale, runs `tailscale serve --bg <port>` automatically (tailnet-only, never `funnel`), and links directly to Tailscale Admin if HTTPS Certificates need toggling.
4. **Launch at Login & Pair iPhone** — toggle **Start at Login** (`SMAppService`), scan the QR code (`#token=` fragment), or set a **6-digit PIN** for your iPhone Home Screen PWA.

On iPhone Safari, tap **Share → Add to Home Screen**.

## Features
- **Live Screen Streaming:** Native Swift helper (`ScreenCaptureKit` + `VideoToolbox` H.264) with automatic fallback to binary JPEG over WebSocket (`/ws/screen`), multi-display switcher, quality presets (`Auto`, `Sharp Text`, `Smooth`, `Low BW`), pinch-to-zoom/pan, tap-to-click, and split-screen / full-screen Trackpad.
- **Mac-native Trackpad (1–4 fingers):** Reads macOS Trackpad/Dock/SymbolicHotkeys preferences (Natural Scrolling, Tap to Click, Right Click, Momentum, Three-Finger Drag shifting Spaces/Mission Control/App Exposé to 4 fingers).
- **Keyboard, Vietnamese Input & Dictation:** Sticky modifiers (`Cmd`, `Ctrl`, `Opt`, `Shift`), arrows, F1–F12, quick combos, and clipboard-preserving Unicode/Telex/VNI/Dictation paste (restores previous clipboard after ~150 ms).
- **Audio & Privacy:** Optional system audio stream, **Keep Mac Quiet** temporary speaker mute with auto-restore, and **Privacy Dim** via `DisplayServices` (auto-restored on disconnect).
- **Whitelist Shortcuts, Power & Unlock:** `shortcuts.json` executed with `shell=False` by ID only; Lock, Display Sleep, Sleep (confirmed), `caffeinate` Keep Awake, battery & WoL MAC info; transient Lock Screen Unlock via iOS Passwords / Face ID (no password logged or saved).
- **Updates That Keep macOS Permissions:** Click **Check for Updates…** in the menu bar. Updates are never installed silently. Python/Web-only releases use **Hot Payload Update** (SHA-256 verified, atomic swap with automatic health-check rollback) so your macOS Accessibility and Screen Recording permissions stay intact.

## Security
- Strictly binds `127.0.0.1` (auto-picks a free loopback port starting at `8765`) and exposes via `tailscale serve` — **never** `tailscale funnel` or `0.0.0.0`.
- Bearer token auth for REST, first-message auth + Origin validation + rate limiting for WebSockets, fragment-only QR pairing (`#token=`), `daemon/.env` at mode `600`, and log redaction.
- In-app updater strictly verifies SHA-256 against `release-manifest.json` and rejects any payload containing `.env`.

## Apple Shortcuts (Home Screen Widget, Lock Screen, Siri)
In the **Shortcuts** app on iPhone, add **Get Contents of URL**:
- **Lock Mac:** `POST https://<your-mac>.ts.net/api/action/power` · Header `Authorization: Bearer <TOKEN>` · JSON Body `{"action": "lock"}`
- **Keep Awake On:** `POST https://<your-mac>.ts.net/api/action/power` · Header `Authorization: Bearer <TOKEN>` · JSON Body `{"action": "keep_awake_on"}`
- **Mac Status / Battery:** `GET https://<your-mac>.ts.net/api/status` · Header `Authorization: Bearer <TOKEN>`

One-tap copy buttons inside the PWA fill in your host and token automatically.

## For Developers

### Prerequisites
- macOS 14+ with Xcode Command Line Tools (`xcode-select --install`)
- Python 3.11+ (3.13 recommended) and Tailscale

### Setup & Testing
```bash
git clone https://github.com/xt2201/mac-remote.git
cd mac-remote
./scripts/setup.sh
./scripts/check.sh        # lint, format, pytest (dry-run), JS/shell/YAML/Ruby, Swift builds, theme contrast
```

### Fast Incremental Deploy (Zero Keychain Prompts)
```bash
./scripts/deploy.sh       # skips swiftc/codesign/.app replacement when native inputs are unchanged
./scripts/deploy.sh --force-rebuild-app   # force native rebuild
```
To authorize `/usr/bin/codesign` permanently for your local `"MacRemote Dev"` certificate (so even Swift rebuilds never ask for your keychain password):
```bash
./scripts/fix_codesign_keychain.sh
```

### Building Standalone Release Artifacts
```bash
./scripts/build_release.sh                                  # builds dist/MacRemote-<ver>-arm64.dmg + payload + manifest + SHA256SUMS
./scripts/smoke_test_bundle.sh dist/MacRemote-*-arm64.dmg   # verifies boot & /health under PATH=/usr/bin:/bin
```
See [docs/RELEASE.md](docs/RELEASE.md) for the tag-driven GitHub Actions release workflow and `NATIVE_SHELL_VERSION` rules.

### Maintenance Commands
| Task | Command |
| --- | --- |
| Diagnostics | `./scripts/doctor.sh` |
| Run in foreground | `./scripts/run.sh` |
| Rotate token | `./scripts/rotate_token.sh` |
| Uninstall | `./scripts/uninstall.sh` |
