# Changelog

All notable changes to MacRemote will be documented in this file.
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and SemVer.

## [Unreleased]
### Added
- Separated dev repo from runtime install (`~/Library/Application Support/MacRemote`) via `scripts/deploy.sh` with zero symlinks into `~/Documents`, isolated `.venv`, deterministic `"MacRemote Dev"` SHA-1 code signing, and LaunchAgent targeting runtime only.
- Fail-closed lock-screen guard (`parse_screen_locked` / `is_screen_locked` via `CGSessionCopyCurrentDictionary()["CGSSessionScreenIsLocked"]`) refusing `POST /api/action/unlock` with `409` when screen is not verified locked; added unit/integration tests and set default `ENABLE_UNLOCK=0`.

### Changed
- Updated `scripts/run.sh`, `scripts/install_launchd.sh` (waits for async `launchctl bootout` to finish before `bootstrap`), `scripts/doctor.sh`, `scripts/rotate_token.sh`, `scripts/uninstall.sh`, `scripts/update.sh`, `docs/RELEASE.md`, and `README.md` for the split dev/runtime layout.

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
