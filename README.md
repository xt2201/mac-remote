# MacRemote

Self-hosted iPhone Safari PWA + Apple Shortcuts remote control for macOS over **Tailscale** (`\$0`, no Apple Developer account, no cloud relay).

## Features
- **Live Screen Streaming:** Native Swift helper (`ScreenCaptureKit` + `VideoToolbox` H.264) with automatic fallback to binary JPEG over WebSocket (`/ws/screen`), multi-display switcher, quality presets (`Auto`, `Sharp Text`, `Smooth`, `Low BW`), pinch-to-zoom/pan, tap-to-click, and full-screen **Screen as Trackpad** mode.
- **Mac-native Trackpad (1–4 fingers):** Automatically reads macOS Trackpad/Dock/SymbolicHotkeys preferences (Natural Scrolling, Tap to Click, Right Click, Momentum, Three-Finger Drag shifting Spaces/Mission Control/App Exposé to 4 fingers). Includes a collapsible quick-gesture bar.
- **Keyboard, Vietnamese Input & Dictation:** Floating keyboard with sticky modifiers (`Cmd`, `Ctrl`, `Opt`, `Shift`), arrows, F1–F12, quick combos, and clipboard-preserving Unicode/Telex/VNI/Dictation paste (restores previous clipboard after ~150 ms).
- **Audio & Privacy:** Optional system audio stream, **Keep Mac Quiet** temporary speaker mute with auto-restore, and **Privacy Dim** via `DisplayServices` (auto-restored on disconnect, auto-hidden on unsupported displays).
- **Whitelist Shortcuts, Power & Unlock:** `shortcuts.json` executed with `shell=False` by ID only; Lock, Display Sleep, Sleep (confirmed), `caffeinate` Keep Awake, battery & WoL MAC info; transient Lock Screen Unlock via iOS Passwords / Face ID (no password logged or saved).
- **Security:** Strictly binds `127.0.0.1` and exposes via `tailscale serve` (never `tailscale funnel` or `0.0.0.0`). Bearer token auth for REST, first-message auth + Origin validation + rate limiting for WebSockets, fragment-only QR pairing (`#token=`), and log redaction filter.

## Quick Start

### 1. Prerequisites
- macOS with Xcode Command Line Tools (`xcode-select --install`)
- Python 3.11+ (Python 3.13 recommended)
- [Tailscale](https://tailscale.com) signed in, with **MagicDNS** and **HTTPS Certificates** enabled in the Tailscale Admin Console.

### 2. Install & Build
```bash
./scripts/setup.sh
```
This creates `.venv`, installs dependencies, builds & signs `build/macremote-capture`, creates `daemon/.env` (`chmod 600`) with a random token, and prints a pairing QR code (`https://<host>.ts.net/#token=...`).

> **Note:** If port `8765` is already occupied on your Mac, set `PORT=8766` (or another free port) in `daemon/.env` and pass the same port to `tailscale serve --bg <PORT>`.

### 3. Grant macOS Permissions
Open **System Settings → Privacy & Security**:
1. **Accessibility** — enable for the terminal/Python launcher running `macremote`.
2. **Screen & System Audio Recording** — enable for `build/macremote-capture` (and the daemon runner if prompted).

### 4. Expose via Tailscale HTTPS (`tailscale serve`)
```bash
tailscale serve --bg 8765
```
Verify with `tailscale serve status`. **Never** use `tailscale funnel`.

### 5. Deploy runtime & run at Login via `launchd`
Keep your dev repo separate from the runtime install (avoids macOS TCC blocking `launchd` from `~/Documents`):
```bash
./scripts/deploy.sh
```
This copies code, `web/`, an isolated `.venv`, builds & signs `build/macremote-capture` and `/Applications/MacRemote.app` (with `AppIcon.icns`, Dock icon, and monochrome menu bar icon) using `"MacRemote Dev"`, preserves `daemon/.env` (`mode 600`) at `~/Library/Application Support/MacRemote`, installs `com.local.macremote` pointing strictly to `/Applications/MacRemote.app` (`KeepAlive.SuccessfulExit=false` so quitting from Dock/Menu bar keeps it stopped until you reopen it), verifies `/health`, and runs `doctor.sh`. Logs live in `~/Library/Logs/MacRemote/`.

### 6. Pair iPhone & Add to Home Screen
1. Scan the QR code printed by `./scripts/setup.sh` in Safari on your iPhone (with Tailscale connected).
2. Tap **Share → Add to Home Screen**.
3. Open **MacRemote** from your Home Screen. Because iOS gives Home Screen PWAs separate storage from Safari, paste your `MAC_REMOTE_TOKEN` once into the **Token** modal.

## Apple Shortcuts (Home Screen Widget, Lock Screen, Siri)
In the **Shortcuts** app on iPhone, add **Get Contents of URL**:
- **Lock Mac:** `POST https://<your-mac>.ts.net/api/action/power` · Header `Authorization: Bearer <TOKEN>` · JSON Body `{"action": "lock"}`
- **Keep Awake On:** `POST https://<your-mac>.ts.net/api/action/power` · Header `Authorization: Bearer <TOKEN>` · JSON Body `{"action": "keep_awake_on"}`
- **Mac Status / Battery:** `GET https://<your-mac>.ts.net/api/status` · Header `Authorization: Bearer <TOKEN>`

In the MacRemote PWA under **Power & Cài đặt**, one-tap copy buttons fill in your host and token automatically.

## Wake on Network Access (Optional)
Mac sleeping cannot serve the PWA directly. To wake from LAN:
1. Enable **Wake for network access** in System Settings → Battery / Energy.
2. Optionally run `sudo pmset -a womp 1` yourself.
3. Use the MAC address shown under **Power & Cài đặt** in a Wake-on-LAN app (same Wi-Fi) or an always-on LAN device (router, NAS, Raspberry Pi).

## Operations & Maintenance
| Task | Command |
| --- | --- |
| Diagnostics | `./scripts/doctor.sh` |
| Run in foreground | `./scripts/run.sh` |
| Update (with health check & auto-rollback) | `./scripts/update.sh [tag]` |
| Rotate token | `./scripts/rotate_token.sh` |
| Uninstall | `./scripts/uninstall.sh` |
| Automated tests (dry-run) | `MACREMOTE_DRY_RUN=1 .venv/bin/pytest -q` |
| Lint & format | `.venv/bin/ruff check . && .venv/bin/ruff format --check .` |
| JS syntax check | `for f in web/*.js; do node --check "$f"; done` |
| Rebuild helper | `swiftc -O daemon/capture_helper.swift -o build/macremote-capture` |

Logs are stored with rotation at `~/Library/Logs/MacRemote/`.
