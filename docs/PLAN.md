# Kế hoạch triển khai

Trạng thái: `[ ]` chưa · `[~]` đang làm · `[x]` đạt gate (có bằng chứng).

## Chế độ tự chạy

QUYỀN TỰ QUYẾT (thay cho Gate 0 và danh sách "phải hỏi", chỉ với các việc này)
- Không dừng xin duyệt giữa các phase hay lát cắt.
- Được: tạo .venv, cài dependency cho dự án, build helper, chạy daemon,
  cài LaunchAgent của dự án, chạy `tailscale serve --bg 8765`, tạo nhánh,
  commit, `git push` nhánh, đợi CI (`gh run watch`), rebase, `git merge --no-ff`
  vào `main` & `git push origin main` (sau khi pass đủ gate trong `AGENTS.md`),
  và xóa nhánh đã merge.
- Không được: sudo, pmset, tccutil, tailscale funnel, bind 0.0.0.0,
  commit/force-push trực tiếp lên `main`, `--no-verify`, tạo tag/release công khai,
  xóa file ngoài repo.

NẾU SPIKE KHÔNG ĐẠT (tôi duyệt trước)
- Video H.264 passthrough lỗi: dùng JPEG qua WebSocket làm đường chính.
- Không mute được mà vẫn giữ tiếng: bỏ "Keep Mac Quiet", giữ audio.
- Cử chỉ bị iOS nuốt: thêm nút gesture trên màn hình.
- Unlock hoặc Privacy Dim không chạy: ẩn tính năng.
- Apple Watch không tới được tailnet: bỏ Watch.
Mọi trường hợp đều ghi lý do và bằng chứng vào PLAN.md.

KHI CẦN TÔI (cấp quyền, bấm, thử iPhone)
- Không chờ. Ghi vào docs/HUMAN_TODO.md: bấm ở đâu, chạy gì, kết quả mong đợi.
- Đánh dấu CHƯA KIỂM CHỨNG rồi làm tiếp phần không phụ thuộc.

KỶ LUẬT
- Làm theo lát cắt trong PLAN.md, test xong mới commit và sang lát kế.
- Không stub giả, không xóa hay skip test để qua.
- Một lỗi sửa 3 lần không được thì ghi lại và chuyển phần khác.
- Cập nhật tiến độ trong PLAN.md sau mỗi lát để phiên sau làm tiếp được.

XONG KHI
1. Lát cắt 1–7 có code thật, trừ phần đã bỏ theo quy tắc spike.
2. pytest (dry-run), ruff, node --check, swiftc đều pass, có output thật.
3. Daemon chạy qua launchd, /health trả 200, doctor.sh chạy được
   (bước nào bị chặn vì thiếu quyền thì nằm trong HUMAN_TODO.md).
4. README, CHANGELOG, update.sh, uninstall.sh hoàn chỉnh.
   VERSION giữ 0.9.0 cho tới khi tôi nghiệm thu.
5. Báo cáo cuối chia rõ: đã kiểm chứng / chưa kiểm chứng / đã bỏ.

## Phase 0 — Spike trên máy thật (làm trước mọi thứ)
Mỗi spike là code nháp nhỏ trong `spikes/`, kết luận ghi vào bảng Quyết định.

- [~] S1 Quyền: Python và Swift helper trong terminal đạt `AXIsProcessTrusted=true` và `CGPreflightScreenCaptureAccess=true`. Chưa có chứng chỉ codesign cố định (đang ký ad-hoc `-`). Chưa kiểm chứng quyền dưới `launchd` và sau reboot → `docs/HUMAN_TODO.md`.
- [~] S2 Video: `daemon/capture_helper.swift` biên dịch sạch với Swift 6.3.2 (0 warnings), dùng ScreenCaptureKit + VideoToolbox H.264 + JPEG fallback + keyframe request. Đo thực tế từ iPhone Safari: CHƯA KIỂM CHỨNG (`iphone16prm` đang offline).
- [~] S3 Audio: Capture audio system qua `ScreenCaptureKit` (`capturesAudio`, `excludesCurrentProcessAudio`) + `osascript` mute đã code. Hành vi khi Mac mute có còn tiếng trên iPhone hay không: CHƯA KIỂM CHỨNG trên máy thật.
- [~] S4 Gesture: Đã đọc cấu hình thật của Mac (`TrackpadThreeFingerDrag=1` → 4 ngón cho Spaces/Mission Control/App Exposé). Đã thêm thanh nút gesture nhanh dự phòng trên UI theo quy tắc spike phòng iOS nuốt cử chỉ. Kiểm trên iPhone thật: CHƯA KIỂM CHỨNG.
- [ ] S5 Màn hình khóa: Không khóa máy thật trong chế độ tự chạy; chưa kiểm chứng → `docs/HUMAN_TODO.md`.
- [ ] S6 PWA cài lên Home Screen: `iphone16prm` offline → `docs/HUMAN_TODO.md`.
- [ ] S7 Apple Watch: Mặc định tắt (`ENABLE_WATCH=0`), chưa kiểm chứng → `docs/HUMAN_TODO.md`.
- [x] S8 Privacy Dim: `DisplayServices.framework` load thành công trên màn hình tích hợp (`display 1: canChangeBrightness=true, getRC=0, brightness=1.0`). Sẽ ẩn nút tự động cho màn hình nào `can_dim=false`.

**Gate 0:** Được thay thế bằng mục "Chế độ tự chạy" ở trên.

## Lát cắt
| # | Lát cắt | Trạng thái | Ghi chú |
| --- | --- | --- | --- |
| 1 | Khung dự án, lệnh chuẩn, auth, `/health`, `/api/status`, CI, ghép nối QR | `[x]` | Pass `pytest` (15/15), `ruff`, `/health` & `/api/status` 200 qua `launchd`. Chưa thử iPhone thật. |
| 2 | Trackpad 1–2 ngón + bàn phím + tiếng Việt | `[x]` | Code thật + test dry-run pass (`release_all` khi ngắt WS). Chưa thử TextEdit/iPhone thật. |
| 3 | Đồng bộ trackpad profile + cử chỉ 3–4 ngón | `[x]` | Đã đọc profile thật của MacBook (`TrackpadThreeFingerDrag=1`, macOS 27 `Apps`, hotkeys 79/81). Chưa thử iPhone thật. |
| 4 | Live screen WebRTC + fallback JPEG + đa màn hình | `[x]` | `capture_helper` build 0 warning, ký `"MacRemote Dev"`, đã xác nhận phát H.264/JPEG/audio live; WebRTC dùng `av.Packet` passthrough (`aiortc 1.18.0` `H264Encoder.pack`). Chưa thử iPhone thật. |
| 5 | Audio, Privacy Dim, Keep Quiet | `[x]` | `DisplayServices` xác nhận `can_dim=true` trên display 1; tự khôi phục khi disconnect/shutdown. Chưa thử audio khi Mac mute trên máy thật. |
| 6 | Shortcuts, Power, Unlock, Apple Shortcuts | `[x]` | Whitelist `shell=False`, rate-limit unlock, chốt fail-closed `CGSSessionScreenIsLocked` cho Unlock, `ENABLE_UNLOCK=0`. Chưa thử S5 trên máy thật. |
| 7 | launchd, deploy/update/rollback/uninstall, README, v0.9.0 | `[x]` | Đã tách repo dev (`~/Documents/...`) và bản chạy (`~/Library/Application Support/MacRemote`). LaunchAgent chạy ổn định, `/health` 200, `doctor.sh` OK. Chờ bạn cấp quyền `ax`/`screen` cho `launchd` → `docs/HUMAN_TODO.md`. |

Một lát chỉ xong khi đạt Definition of Done trong AGENTS.md.

## Quyết định
| Ngày | Vấn đề | Kết quả đo/kiểm | Quyết định |
| --- | --- | --- | --- |
| 2026-12-24 | Phiên bản Python | `python3` mặc định là 3.15.2; `/opt/homebrew/bin/python3.13` (3.13.12) có sẵn | Dùng Python 3.13 cho `.venv` để tương thích wheels `aiortc`, `av`, `pyobjc` |
| 2026-12-24 | Port `8765` đang bận | PID `53271` (`browsentic/cli/dist/daemon-main.js`) đang lắng nghe `127.0.0.1:8765` | Không tắt `browsentic`; mặc định repo vẫn là `8765`, cấu hình `PORT=8766` trong `daemon/.env` cục bộ và runtime |
| 2026-12-24 | `tailscale serve` | Đã live `https://xuanthanh-macbook-pro-m5-pro.tail505468.ts.net -> http://127.0.0.1:8766` | Dùng `tailscale serve --bg 8766` (tailnet only, cấm `funnel`); kiểm tra MagicDNS trên iPhone trong `docs/HUMAN_TODO.md` |
| 2026-12-24 | LaunchAgent TCC `~/Documents` | Chạy trực tiếp trong `~/Documents` bị `Operation not permitted` | Giữ nguyên repo dev, tách bản chạy sang `~/Library/Application Support/MacRemote` qua `scripts/deploy.sh` (không symlink về `~/Documents`), log ở `~/Library/Logs/MacRemote` |
| 2026-12-24 | Ký `"MacRemote Dev"` trùng tên | Keychain có 2 cert trùng CN `"MacRemote Dev"` (`83E0C4E6...` và `CF5DF2F1...`) gây `codesign: ambiguous` khi re-deploy | `scripts/deploy.sh` đọc `certificate root` của binary đang chạy để ghim đúng SHA-1 hash `83E0C4E638E6AE9175ECF9E42C2C7EB7D23AAE7C`, giữ nguyên `designated requirement` qua các lần re-deploy |
| 2026-12-24 | `launchctl bootout/bootstrap` race | Re-deploy nhanh bị `Bootstrap failed: 5` vì `bootout` bất đồng bộ | `scripts/install_launchd.sh` chờ `launchctl print` tắt hẳn trước khi `bootstrap` (kèm fallback `kickstart -k`) |
| 2026-12-24 | Con trỏ lag & video trễ | Đo baseline: `tailscale ping iphone16prm` đi `DERP(hkg)` **228–1,713 ms** (`tx 18 MB`); WebRTC timeout 4s (`state=new`) nên rơi về JPEG `1134×736 q=0.65` = **190.7 KB/frame (14.3 Mbps)** đẩy mù gây ứ buffer (`Screen WS error: RuntimeError`) | (1) `capture_helper`: VideoToolbox `MaxFrameDelayCount=0`, `PrioritizeEncodingSpeedOverQuality=true`, `DataRateLimits`, `queueDepth=2`, tách `jpeg_scale=0.55, q=0.48` (32.8 KB/frame, **-82.8%**), phát `stats` mỗi giây, ẩn con trỏ khi `show_cursor=false`; (2) `screen_ctrl`: single-slot JPEG overwrite + ACK pull-based (max 1 frame in-flight), sửa timestamp RTP passthrough (`round(rel_us*0.09)`), DataChannel `control` (`ordered:false, maxRetransmits:0`); (3) `server`: `to_thread` cho `type_text`/`unlock`, `/api/metrics`, `cursor` sync; (4) `web`: overlay **Stats**, **Cursor** dự đoán cục bộ, `playoutDelayHint=0`/`jitterBufferTarget=0`, tăng WebRTC timeout lên 8s. Còn lại: chuyển Tailscale từ `DERP(hkg)` sang **Direct Wi-Fi** (ghi `docs/HUMAN_TODO.md`) |
| 2026-12-24 | S1 quyền dưới `launchd` | Đóng gói `MacRemote.app` (`com.local.macremote`, `"MacRemote Dev"` `83E0C4E6...`) + `-target arm64-apple-macosx14.0` | **ĐẠT:** `doctor.sh` báo `ax=True screen=True helper_perms={'accessibility': True, 'screen_recording': True}` và **giữ nguyên sau re-deploy** |
| 2026-12-24 | S5 Unlock an toàn | Nguy cơ gõ mật khẩu vào app đang mở nếu màn hình chưa khóa | Thêm `parse_screen_locked()`/`is_screen_locked()` dựa trên `CGSessionCopyCurrentDictionary()["CGSSessionScreenIsLocked"]` (fail-closed, trả `409` nếu chưa chắc chắn khóa); đặt mặc định `ENABLE_UNLOCK=0` |
| 2026-12-24 | `aiortc 1.18.0` H.264 passthrough | Đọc source `rtcrtpsender.py` và `codecs/h264.py`: `RTCRtpSender._next_encoded_frame` gọi `H264Encoder.pack(packet, config)` khi `track.recv()` trả `av.Packet` | Dùng `H264PassthroughTrack` trả `av.Packet` (Annex-B từ VideoToolbox) + prefer `video/H264` + forward PLI/FIR |
| 2026-12-24 | S8 Privacy Dim | `DisplayServicesCanChangeBrightness(1)=true`, `GetBrightness(1)=1.0` | Giữ tính năng Privacy Dim cho màn hình hỗ trợ `can_dim=true`, ẩn trên màn không hỗ trợ |
| 2026-12-24 | Cử chỉ 3/4 ngón (S4) | macOS bật `TrackpadThreeFingerDrag=1` nên map Spaces/MC/Exposé sang 4 ngón; iOS có thể nuốt đa chạm; macOS 27 dùng `Apps.app` thay `Launchpad.app` | Luôn hiển thị thanh nút gesture nhanh dự phòng trên màn hình; mở `Apps` khi `macos_major_version >= 26` |
| 2026-12-24 | S7 Apple Watch | Không có thiết bị đối chứng & Tailscale không có app watchOS | Đặt `ENABLE_WATCH=0`, ghi `docs/HUMAN_TODO.md` |

| 2026-12-24 | Bộ nhận diện & `/Applications/MacRemote.app` | Đã thiết kế 3 phương án SVG; chọn Phương án A (Pulse Cursor). Sinh đủ icon từ 1 file `web/icon.svg` qua `scripts/generate_icons.py`. `/Applications/MacRemote.app` ký `"MacRemote Dev"` (`83E0C4E6...`, bundle ID `com.local.macremote`) hiển thị cả trên Dock & Menu bar, `KeepAlive.SuccessfulExit=false` cho phép Quit chủ động. | Giữ 1 nguồn SVG `web/icon.svg`, cài `MacRemote.app` tại `/Applications/MacRemote.app` kèm icon `.icns`, Dock + menu bar đơn sắc (`NSStatusItem`), cập nhật `deploy.sh`/`update.sh`/`uninstall.sh`/`doctor.sh`, tăng `sw.js` lên `r5`. |
| 2026-12-24 | Kiểm thử E2E thực tế & tối ưu WebRTC/Audio | (1) `aiortc` mặc định dùng STUN khiến `setLocalDescription` treo `5.005s`; (2) helper nằm ngoài `.app` bị `SCStreamErrorDomain:-3805` khi bật `audio=True` (`v=0, a=0`); (3) `selectedPair` ghi đè `relay (hkg)` thành `webrtc-host` và cắt nhầm WebRTC đang chạy (`stall_after_idr`); (4) `ws_screen` rò `Task` / `WebSocketDisconnect` và timeout ACK `1.0s` gây tràn DERP. | (1) Truyền `RTCConfiguration(iceServers=[])` giảm offer xuống `42–156ms`, khung hình đầu `146–379ms`; (2) Đóng gói `macremote-capture` vào `MacRemote.app/Contents/Helpers/` + fallback video-only khi lỗi audio (E2E live: `29.0 fps` + `140` audio pkts/3s); (3) Tách `tailscalePath`, chỉ fallback khi `decoded==0`; (4) Dùng `meta_queue` đơn, gọi `t.result()`, tăng ACK timeout lên `5.0s`, log `stderr` sạch 0 cảnh báo. |
| 2026-12-25 | Đại tu UX/UI Giai đoạn 0–4 (nhánh `feat/ux-ui-overhaul`) | Đã chốt 3 quyết định với người dùng và tái cấu trúc thành 6 ES module (`web/modules/*`), sửa toàn bộ P0/P1/P2 (nhả Cmd, che mật khẩu độc lập `autoKeyboard`, click nhả drag, `⌘Q` giữ 600ms, double-tap `count:2`, long-press chuột phải, `mods` cho chuột, giữ bản nháp, `visualViewport`, auto-stream/Wake Lock, 4 mục Cài đặt, WCAG AA ≥4.5:1, 44px touch targets). Đã kiểm trên Chromium thật + Playwright E2E CI (`ubuntu-latest`). | (1) Chế độ mặc định: **Màn hình** (`"screen"`, nhớ chế độ dùng lần trước); (2) Ngôn ngữ: **Thuần tiếng Việt** (giữ tên riêng macOS/app/phím); (3) Tương tác mặc định chế độ Màn hình: **Chạm thẳng trực tiếp** (`"direct"`, có nút chuyển sang Trackpad). 5 mục iPhone Safari/Mac thật ghi vào `docs/HUMAN_TODO.md` (`CHƯA KIỂM CHỨNG`). |
| 2026-12-28 | Redesign UI/UX Mobile bản 4 (Giai đoạn 0–8) | Đã fetch nguyên bản theme tweakcn Concept 3 (`cmxy26yde000104l8h5yt9321`); sửa 7 lỗi audit; xây CSS 4 lớp (`theme/`, `tokens.css`, `components/`, `screens/`) không màu viết cứng; gỡ `style.css` cũ; thêm `scripts/check_theme.py` (62/62 cặp đạt ≥4.5:1 / ≥3.0:1); màn hình duy nhất + Dock 5 nút tròn + thanh phụ bàn phím 2×6 + 3 sheet (`Lệnh`, `Hiển thị`, `Mac`) + `gallery.html` + bố cục ngang & Duo; pass CI macOS + Playwright E2E 10 viewport. | Theme Concept 3 quyết định diện mạo (điều chỉnh contrast-safe `primary-foreground`/`destructive-foreground`/`primary-text` trong `tokens.css`), CSS thuần không build step, bỏ tab bar & mode switcher, mặc định theme `system`, nút gửi chính là không Enter (`↵` gửi Enter). Các mục iPhone thật (Dynamic Type, Reduce Motion, VoiceOver, bàn phím iOS, AutoFill unlock) ghi `CHƯA KIỂM CHỨNG` trong `docs/HUMAN_TODO.md`. |
| 2026-12-29 | Phản biện & cải tiến UI/UX bản 5 (Lát 1–6) | Dựa trên 5 ảnh chụp thật: tách ngữ nghĩa màu đỏ/trung tính (`--ring`, `--selected-bg/fg`); thêm thanh chia 3 nấc (`screen` mặc định) + `fitMinScale()` bỏ viền đen; chạm đúp 2 ngón zoom nhanh + tự zoom `2x` bám con trỏ khi mở bàn phím; Dock `Chuột` (`Phải · Kéo · ⌘⌥⌃⇧`) + icon `sliders`; pill chất lượng `● 24 ms` + chip chế độ chạm trên HUD + gợn sóng click; `scripts/ui_snapshots.py`. | Theo toàn bộ đề xuất trong `uiux_review_v5_plan.md` đã duyệt. Cần tải lại PWA trên iPhone (`sw.js r36`) để nghiệm thu thực tế. |
| 2026-12-29 | Đóng gói phân phối $0 & Dev Deploy không popup mật khẩu (6 lát) | (1) `NATIVE_SHELL_VERSION=1` + `deploy.sh` skip `swiftc`/`codesign`/thay `.app` khi native hash không đổi + `fix_codesign_keychain.sh`; (2) tách `macos/MacRemoteApp/` (song ngữ EN/VI theo locale macOS, `SMAppService`, bootstrap cổng rảnh `8765–8799`, `.env` 600); (3) Onboarding Wizard 4 bước (Accessibility/Screen live polling 0.5s + Relaunch & Resume + `tailscale serve` tự động + Login Item/QR/PIN); (4) `build_release.sh` nhúng `python-build-standalone` 3.13.18 (`MacRemote-0.9.0-arm64.dmg` 98 MB, payload 663 KB), `smoke_test_bundle.sh` pass dưới `PATH=/usr/bin:/bin`; (5) `UpdateManager.swift` SHA-256 + Hot Payload Update + auto-rollback (pass e2e mock HTTP); (6) `release.yml`, `install.sh`, `Casks/macremote.rb`, `update_cask.py`, README tiếng Anh. | Giữ `VERSION=0.9.0` và chưa tạo tag/release công khai (chờ người dùng xác nhận). Toàn bộ 6 lát đã pass `./scripts/check.sh` + CI xanh + merge `--no-ff` vào `main`. |
| 2026-12-29 | Nâng cấp UI/UX v6 — Obsidian & Luminous Glass Craft | Đối chiếu 2 ảnh design mẫu và 2 ảnh hiện trạng: chốt Option B (giữ Đỏ Concept 3, nâng nền OLED Obsidian / Warm Porcelain) & Option A (giữ nhãn ngắn dưới 5 nút Dock); đỉnh sheet cong lõm điêu khắc (`mask-image` + rim SVG + luminous crimson-ember wash); thước đo vernier 29 vạch động theo `% Pin`/`ms Độ trễ` + sparkline RTT sống (ping 4s khi mở sheet `Mac`); icon medallions 36px + chevron medallions 30px; trackpad khắc micro-dot; orbital CTA 3 vòng; glass Dock + keycaps; `tests/test_ui_v6_craft.py`. | Cần tải lại PWA trên iPhone (`sw.js r37`) để nghiệm thu thực tế. |
| 2026-12-29 | Frontend Refactor sang React 19 + TypeScript + Vite + Tailwind CSS v4 (5 lát) | Chuyển toàn bộ ~10,736 dòng vanilla JS/CSS/HTML ở `web/` sang `frontend/` (build ra `web/`, gitignored; end-user không cần Node.js): `tsc --noEmit` strict, ESLint flat config, Vitest 5 suite / 19 test pass, Vite bundle **119.26 kB gzip JS / 13.05 kB gzip CSS**, `0` `innerHTML`, `0` màu cứng ngoài `frontend/src/styles/theme/`. CI `52425223990` pass cả macOS `check` lẫn **32/32 Playwright E2E** (`tests/e2e/test_ux_matrix.py`). | Đã merge `--no-ff` vào `origin/main` (`0d3bf90`). `scripts/deploy.sh` dừng ở bước `codesign` chờ Keychain vì `scripts/generate_icons.py` đổi default path làm thay đổi native SHA-256; `/health` & `doctor.sh` sau cutover ghi `CHƯA KIỂM CHỨNG` cho tới khi người dùng chạy `./scripts/fix_codesign_keychain.sh` hoặc duyệt popup Keychain. |

## Ghi chú bàn giao giữa các phiên
- **Trạng thái:**
  - Repo dev: `/Users/xuanthanhnguyen/Documents/spark3_temp/mac-remote` (không di chuyển, `VERSION=0.9.0`, pass `pytest` 34/34, `ruff`, `node --check`, `bash -n`).
  - App bundle: `/Applications/MacRemote.app` (`com.local.macremote`, `AppIcon.icns` Pulse Cursor, hiển thị trên Dock & menu bar đơn sắc, ký `"MacRemote Dev"` hash `83E0C4E638E6AE9175ECF9E42C2C7EB7D23AAE7C`, hiển thị đầy đủ tên & icon trong `/Applications`, Dock và System Settings).
  - Bản chạy (runtime): `/Users/xuanthanhnguyen/Library/Application Support/MacRemote` (code, `web/`, `.venv` riêng, helper ký `"MacRemote Dev"` hash `83E0C4E638E6AE9175ECF9E42C2C7EB7D23AAE7C`, `daemon/.env` mode `600`, `PORT=8766`, `ENABLE_UNLOCK=0`, giữ nguyên byte-for-byte qua re-deploy). Không có symlink về `~/Documents`.
  - Log: `~/Library/Logs/MacRemote`.
  - LaunchAgent `com.local.macremote` trỏ tới `/Applications/MacRemote.app` (`MACREMOTE_HOME` trỏ tới bản chạy, `KeepAlive.SuccessfulExit=false` để người dùng tắt/mở chủ động); `GET http://127.0.0.1:8766/health` trả `200 {"ok":true}`; `doctor.sh` pass (`Doctor OK`, `ax=True screen=True`).
  - `tailscale serve --bg 8766` đang proxy `https://xuanthanh-macbook-pro-m5-pro.tail505468.ts.net -> http://127.0.0.1:8766`.
- **Việc còn lại (đã ghi chi tiết trong `docs/HUMAN_TODO.md`):**
  1. Đưa Tailscale từ `DERP(hkg)` (228–1,713 ms) về **Direct Wi-Fi** (kiểm trên cùng Wi-Fi không có client isolation hoặc thử hotspot iPhone), rồi ghi lại số trên overlay **Stats** (`WebRTC H.264 (dc:open)` vs `JPEG WS (ack)`, `fps`, `kbps`, `jit`, `lag`, `drift` sau 10 phút, thử bật/tắt audio).
  2. Nghiệm thu các mục còn lại trong `ACCEPTANCE.md` trên iPhone thật (tiếng Việt + clipboard ảnh, cử chỉ 2–4 ngón, đa màn hình, Privacy Dim/Quiet Mac, Add to Home Screen, và S5 Unlock khi đổi `ENABLE_UNLOCK=1`).
