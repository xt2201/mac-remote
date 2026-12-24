# Changelog

All notable changes to MacRemote will be documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and SemVer.

## [Unreleased]
### Added
- Unified local quality gate script (`scripts/check.sh`) and repository git hooks (`.githooks/pre-commit`, `.githooks/pre-push`) blocking direct commits/force-push on `main`, `.env`/`build/` commits, and secret leaks, plus auto-configuration in `scripts/setup.sh`.
- Senior-dev Git & CI workflow in `AGENTS.md` and `docs/PLAN.md` (branch from `main`, pre-merge gate, `gh run watch`, rebase + `merge --no-ff`, push `main`, and branch cleanup).
- Custom **Pulse Cursor** brand identity across Mac, browser, and iPhone PWA from a single master SVG (`web/icon.svg`) with `scripts/generate_icons.py` + `scripts/svg_render.swift` generating `web/favicon.ico` (16/32/48px), `web/apple-touch-icon.png` (180px solid background, no pre-rounded corners), `web/icon-192.png`, `web/icon-512.png`, `web/icon-192-maskable.png`, `web/icon-512-maskable.png`, and `build/AppIcon.icns`.
- Installed `MacRemote.app` into `/Applications/MacRemote.app` (signed with `"MacRemote Dev"`, fixed bundle ID `com.local.macremote`, `AppIcon.icns` registered for Finder, Dock, Spotlight, and System Settings Privacy & Security).
- Monochrome menu bar status item (`NSStatusItem` template icon) and Dock/App menu (`LSUIElement=false`, `KeepAlive.SuccessfulExit=false`) in `daemon/launcher.swift` showing daemon/permission/Tailscale status, **Mở trang điều khiển**, **Khởi động lại daemon**, macOS permission check, logs folder shortcut, Dock click reopen, and clean Quit so users can start/stop MacRemote from `/Applications` or the Dock.
- Automated branding & asset tests in `tests/test_branding.py`.
- Separated dev repo from runtime install (`~/Library/Application Support/MacRemote`) via `scripts/deploy.sh` with zero symlinks into `~/Documents`, isolated `.venv`, deterministic `"MacRemote Dev"` SHA-1 code signing, and LaunchAgent targeting runtime only.
- Fail-closed lock-screen guard (`parse_screen_locked` / `is_screen_locked` via `CGSessionCopyCurrentDictionary()["CGSSessionScreenIsLocked"]`) refusing `POST /api/action/unlock` with `409` when screen is not verified locked; added unit/integration tests and set default `ENABLE_UNLOCK=0`.

### Changed
- Updated `web/index.html` (`<title>MacRemote</title>`, `apple-mobile-web-app-title`, favicon SVG + ICO, `apple-touch-icon`), `web/manifest.json` (`192`/`512` `any` + `maskable` icons, name `"MacRemote"`), `web/style.css`, and bumped `web/sw.js` cache to `macremote-shell-0.9.0-r5`. Removed legacy `web/icon.png`.
- Updated `scripts/deploy.sh`, `scripts/install_launchd.sh`, `scripts/doctor.sh`, `scripts/setup.sh`, `scripts/update.sh`, and `scripts/uninstall.sh` to build, register, verify, update, and clean up `/Applications/MacRemote.app`.

## [0.9.0] - 2026-12-24
### Added
- Initial MacRemote implementation (Slices 1–7) per `docs/BRD.md`:
  - FastAPI daemon bound strictly to `127.0.0.1`, Bearer token auth for REST, first-message auth + Origin validation + rate limiting for WebSockets (`/ws`, `/ws/screen`).
  - Redacting logger (`SensitiveDataFilter`) ensuring tokens, passwords, text input, and SDP are never logged.
  - Trackpad profile reader (`NSGlobalDomain`, `AppleMultitouchTrackpad`, `AppleBluetoothMultitouch`, `com.apple.dock`, `com.apple.symbolichotkeys`) including macOS Three-Finger Drag mapping.
  - CoreGraphics input adapter (`input_ctrl.py`) for relative/absolute pointer, smooth scroll, 1–4 finger gestures, keyboard with modifiers, clipboard-preserving Vietnamese/dictation paste, and transient unlock typing.
  - Native Swift helper (`daemon/capture_helper.swift`) using ScreenCaptureKit + VideoToolbox H.264, JPEG fallback frames, system audio capture, multi-display listing/switching, and `DisplayServices` brightness control.
  - `screen_ctrl.py` managing capture helper lifecycle, idle shutdown, WebRTC signaling (`aiortc`), WS binary JPEG fallback, Privacy Dim with automatic restore, and Keep Mac Quiet mute/restore.
  - `power_ctrl.py` (lock, display sleep, sleep, `caffeinate` keep-awake, battery status, WoL MAC discovery) and `shortcuts_ctrl.py` (whitelist-only, `shell=False`).
  - Vanilla ES module PWA (`web/`) with standalone manifest, service worker, QR fragment pairing + manual token entry, Live Screen + Screen-as-Trackpad + pinch-zoom/pan, 1–4 finger gesture engine with inertia & acceleration, quick gesture fallback bar, floating keyboard + sticky modifiers + dictation, shortcuts grid with favorites, power/unlock controls, and Apple Shortcuts generator.
  - Ops scripts: `setup.sh`, `run.sh`, `install_launchd.sh`, `update.sh` (with health check & rollback), `doctor.sh`, `rotate_token.sh`, `uninstall.sh`.
  - GitHub Actions macOS CI workflow (`.github/workflows/ci.yml`).
