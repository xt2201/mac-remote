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
- Automated branding & asset tests in `tests/test_branding.py` and reproducing bug/UX regression tests in `tests/test_bugfixes.py`.
- Native HID media key injection (`NSEventTypeSystemDefined` / `NX_KEYTYPE_PLAY`) in `daemon/input_ctrl.py` and `shortcuts_ctrl.py` for `play_pause` instead of key code 16 (`y`).
- Fullscreen 2-finger scroll, 2-finger tap right-click, and fullscreen **Phải** / **Kéo** toolbar controls plus `⌘A`, `⌘S`, `⌘F`, `⌘Q` keyboard combos and modifier merging.
- Persistent 6-digit PIN authentication (`POST /api/pair/pin`, `POST /api/pair/exchange`, salted `scrypt` hash stored in `daemon/.env` `MAC_REMOTE_PIN_HASH`, strict 5 attempts / 5 min rate limit, log redaction) configurable in `MacRemote.app` (**Cài mã PIN 6 số / Ghép nối…**), plus numeric 6-digit PIN modal + `CacheStorage` token backup + iOS Keychain AutoFill in the PWA and auto-paired `#token=` fragment when opening from the Mac menu bar/Dock.

### Changed
- Fixed critical WebRTC, system audio, and WebSocket reliability issues discovered during live E2E testing:
  - Disabled external STUN (`RTCConfiguration(iceServers=[])`) in `daemon/screen_ctrl.py`, eliminating a consistent `5.005s` `setLocalDescription` timeout on Tailscale interfaces (offer latency dropped from `>5s` to `42–156ms`; first WebRTC frame in `146–379ms`).
  - Bundled and signed `macremote-capture` inside `/Applications/MacRemote.app/Contents/Helpers/` (`scripts/deploy.sh`, `daemon/launcher.swift`) and added automatic video-only fallback (`audio_unavailable`) in `daemon/capture_helper.swift`, fixing `SCStreamErrorDomain:-3805` on system audio capture (live E2E verified `29.0 fps` video + `140` audio packets / 3s).
  - Prevented spurious WebRTC -> JPEG `stall_after_idr` fallback on already-connected streams and preserved `tailscalePath` separately from `webrtc-host` in `web/screen.js`; bumped `web/sw.js` cache to `macremote-shell-0.9.0-r11`.
  - Replaced `asyncio.wait(create_task(...))` in `ws_screen` `_meta_loop` with a unified `meta_queue`, retrieved finished task results cleanly (`for t in done: t.result()`), and increased `use_hdr` JPEG ACK timeout from `1.0s` to `5.0s` in `daemon/server.py` to prevent DERP bufferbloat and eliminate `Task was destroyed` / `Task exception was never retrieved` errors.
- Fixed critical backend/frontend bugs: prevented WebSocket reconnect loop on stale sockets (`state.ws !== ws`), distinguished `1008` close reasons (`invalid_token`, `auth_timeout`, `rate_limited`, `protocol_mismatch`), preserved unsent text when offline, fixed double-tap posting 3 clicks (`clickState = count`), subtracted `object-fit: contain` letterboxing in `_normalizedCoord`, stopped 2-finger horizontal scroll from firing `⌘[`/`⌘]`, removed accidental 380ms stationary drag-click, separated `touchcancel`, routed drag moves reliably over WS, added keyframe request on full H.264 queue, fixed `jpeg_dropped` counting unconsumed frames only, added WebRTC `disconnected` grace & JPEG auto-reconnect, restored Privacy Dim brightness on helper exit/SIGTERM and refused Dim when initial brightness is unreadable, restored Dim/Quiet on control WS disconnect and synced UI toggles, passed `display_id` for cursor sync, and offloaded blocking `subprocess`/IOKit calls with `asyncio.to_thread`.
- Improved mobile UX/UI: fixed `#kb-close-btn` clipping at `375px`/`390px`, wrapped `.screen-controls-row` so Audio/Quiet/Dim stay visible, added 2-column landscape layout (`844×390`), set Stats overlay off by default and moved it out of fullscreen toolbar overlap, added safe-area insets on fullscreen top controls, fixed focal-point pinch-zoom clamping, raised touch targets to `44px`, unified Vietnamese UI copy, and bumped `web/sw.js` cache to `macremote-shell-0.9.0-r6`.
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
