# BRD & Technical Specification: MacRemote Full-Featured PWA (Self-Hosted, \$0 DIY)

> **Tài liệu yêu cầu cho Coding Agent:** đọc `AGENTS.md` trước, rồi file này và `docs/PLAN.md`. Mục tiêu là xây dựng **đầy đủ tính năng** một giải pháp điều khiển Mac từ xa bằng **iPhone Safari PWA** + **Apple Shortcuts (Widget / Siri)** qua **Tailscale**, chi phí **\$0** (không cần Apple Developer, không cloud relay). Các mục ghi *"cần spike"* chỉ được coi là khả thi sau khi kiểm chứng trên máy thật (PLAN.md, Phase 0).

---

## 1. Business Requirements Document (BRD)

### 1.1. Bối cảnh & Mục tiêu

* **Bài toán:** Các app điều khiển Mac từ xa cao cấp trên iOS (như Nimvo) thu phí (\$24.99/năm hoặc \$49.99 trọn đời), còn tự code app iOS native mà không mua Apple Developer (\$99/năm) sẽ bị hết hạn mỗi 7 ngày.
* **Mục tiêu:** Xây dựng hệ thống tự host **\$0 trọn đời** đạt trải nghiệm tương đương dùng MacBook thật: xem màn hình trực tiếp độ trễ thấp, trackpad cảm ứng chuẩn 1–4 ngón đồng bộ đúng cài đặt macOS, bàn phím/gõ tiếng Việt/dictation, âm thanh 2 chiều, điều khiển nguồn + Wake/Unlock an toàn, và tích hợp iOS Widgets / Siri / Apple Watch thông qua Apple Shortcuts.
* **Nguyên tắc quyền riêng tư:** Dữ liệu chỉ đi trực tiếp giữa iPhone và Mac qua **Tailscale WireGuard + HTTPS/WSS (`tailscale serve`)**. Tuyệt đối **không lưu log nội dung nhập liệu/mật khẩu**, không lưu plaintext password trong code hoặc file cấu hình.

### 1.2. Phạm vi đầy đủ (Full Scope — Không tách v2)

Toàn bộ các nhóm tính năng sau đều **nằm trong phạm vi triển khai ngay**:

1. **Live Screen Streaming (Xem & tương tác trực tiếp màn hình Mac):**

   * Stream màn hình Mac lên iPhone Safari bằng **WebRTC H.264**: Swift helper mã hoá phần cứng (ScreenCaptureKit + VideoToolbox), `aiortc` chỉ đóng gói packet đã mã hoá, **không để `aiortc` tự mã hoá video màn hình** (đường đó dùng `libx264` phần mềm, giới hạn 30 fps / 3 Mbps). Mục tiêu 30 fps; 60 fps là mục tiêu mở rộng, *cần spike*. Có **fallback tự động sang WebSocket binary JPEG** nếu WebRTC không đàm phán được.
   * **Chọn màn hình (Multi-Display Switcher):** Liệt kê và chuyển nhanh giữa màn hình tích hợp và màn hình ngoài.
   * **Chế độ chất lượng:** `Auto` / `Sharp Text` (nét chữ khi zoom qua Tailscale) / `Smooth` (LAN, ưu tiên fps) / `Low Bandwidth` (4G/5G).
   * **Tương tác trực tiếp trên màn hình:** Pinch-to-zoom & pan khung hình, chạm trực tiếp để click/double-tap/kéo thả, và chế độ **Full-Screen "Screen as Trackpad"** (màn hình tràn viền + toàn bộ màn hình đóng vai trò trackpad + thanh công cụ nổi trong suốt có thể thu gọn).
   * **Chế độ giữ riêng tư (Privacy Dim):** Tùy chọn làm tối màn hình Mac khi điều khiển từ xa, khôi phục khi ngắt kết nối. macOS không có API công khai cho việc này (*cần spike*); nếu không làm được trên màn hình nào thì ẩn nút cho màn hình đó.

2. **Trackpad cảm ứng "Mac-native" (1, 2, 3, 4 ngón + tự đồng bộ cài đặt MacBook):**

   * **Tự động đọc cấu hình Trackpad thật của MacBook** (`NSGlobalDomain`, `com.apple.AppleMultitouchTrackpad`, `com.apple.driver.AppleBluetoothMultitouch.trackpad`, `com.apple.dock`, `com.apple.symbolichotkeys`) khi khởi chạy và qua nút **Đồng bộ lại từ Mac**:
     * **Natural Scrolling** (chiều cuộn tự nhiên/ngược).
     * **Tap to Click** (1 ngón) & **Two-finger Right Click** (chạm 2 ngón = chuột phải).
     * **Inertia / Momentum Scroll** (vuốt 2 ngón có quán tính trượt mượt như trackpad Apple).
     * **Gia tốc con trỏ (Pointer Acceleration Curve)** kiểu macOS + thanh chỉnh độ nhạy.
     * **Three-Finger Drag** (nếu MacBook đang bật kéo thả 3 ngón → vuốt 3 ngón kéo thả mượt có grace period nhả \~250 ms; đồng thời tự động chuyển Spaces/Mission Control/App Exposé sang 4 ngón đúng như macOS).
     * **Đầy đủ cử chỉ 3 ngón & 4 ngón:**
       * Vuốt ngang 3/4 ngón → **Chuyển Space / Full-screen App** (trái/phải).
       * Vuốt lên 3/4 ngón → **Mission Control**.
       * Vuốt xuống 3/4 ngón → **App Exposé**.
       * Chạm 3 ngón → **Look Up / Tra từ** (`Cmd+Ctrl+D`).
       * Chụm / Xòe 4 ngón → **Launchpad / Show Desktop**.
       * Chụm / Xòe 2 ngón → **Zoom in / Zoom out**.
       * Vuốt ngang 2 ngón → **Back / Forward** trong trình duyệt/app.
     * Từ macOS 26, Launchpad đã được thay bằng **Apps**: cử chỉ `launchpad` mở Apps trên các bản đó.
   * **HUD phản hồi cử chỉ + Thanh gesture nhanh dự phòng** (thu gọn được) cho tình huống dùng 1 tay hoặc khi iOS can thiệp đa chạm.

3. **Bàn phím, Tiếng Việt & Âm thanh 2 chiều:**

   * **Gõ tiếng Việt & Dictation:** Ô nhập dùng bàn phím gốc iOS (Telex/VNI + nút micro Dictation sẵn trên iPhone) → daemon copy vào `NSPasteboard` + bắn `Cmd+V` + tự khôi phục clipboard cũ sau \~150 ms.
   * **Bàn phím đầy đủ & Sticky Modifiers:** `Cmd`, `Opt`, `Ctrl`, `Shift` (toggle tự nhả), `Esc`, `Tab`, `Return`, `Backspace`, `Space`, `←↑↓→`, dãy phím F1–F12, và tổ hợp nhanh (`Cmd+C/V/X/Z/Tab/W/Space`). Hỗ trợ chế độ bàn phím nổi (floating) đè lên màn hình Mac mà không thu nhỏ khung hình.
   * **Âm thanh Mac → iPhone ("Keep Mac Quiet"):** Stream âm thanh hệ thống từ `ScreenCaptureKit` qua WebRTC audio track sang iPhone; có nút bật/tắt mute loa Mac tạm thời khi đang nghe trên iPhone.
   * **iPhone Mic → Mac (Voice Input):** Đường chính là **nút dictation trên bàn phím iOS** (nút micro trên thanh công cụ mở ô nhập và focus). Web Speech API không ổn định trong PWA cài trên Home Screen, chỉ dùng khi đã kiểm chứng trên máy thật; stream audio vào STT local là tùy chọn nếu người dùng cấu hình.

4. **Lưới nút Shortcuts (Whitelist an toàn):**

   * Đọc từ `daemon/shortcuts.json`, hỗ trợ 4 loại: `app`, `shortcut` (Apple Shortcuts), `hotkey`, `command`.
   * Client **chỉ gửi `id`**, server kiểm tra whitelist và thực thi với `shell=False`. Cho phép người dùng sắp xếp/ghim các shortcut yêu thích trên UI (lưu `localStorage`).

5. **Điều khiển nguồn, Wake & Unlock an toàn:**

   * **Power Controls:** `Lock Screen`, `Display Sleep`, `Mac Sleep` (có bước xác nhận), `Keep Awake Toggle` (`caffeinate -d -i -m`), và đọc trạng thái pin/sạc của MacBook (`pmset -g batt`).
   * **Wake Mac (Wake-on-LAN & Network Wake):**
     * **Giới hạn:** Mac đang ngủ thì không phục vụ được PWA và Safari không gửi được Magic Packet. Muốn đánh thức từ xa phải có thiết bị luôn bật cùng LAN (router, NAS, Raspberry Pi); cùng Wi-Fi thì có thể dùng app WoL trên iPhone. MacBook thường chỉ wake ổn định khi cắm sạc.
     * Script setup tự cấu hình `pmset` (`womp 1`) khi người dùng đồng ý và lưu địa chỉ MAC của interface mạng vào profile để tạo gói **Wake-on-LAN (Magic Packet)** (kèm lệnh/Shortcut WoL khi dùng trên cùng LAN hoặc qua subnet router / máy trung gian).
   * **Unlock an toàn (Face ID trên iPhone, KHÔNG lưu plaintext password trên server):**
     * Trên PWA, cung cấp form **Mở khóa Mac** dùng chuẩn `<input type="password" autocomplete="current-password">` để **iOS Passwords / iCloud Keychain tự điền bằng Face ID** ngay trên iPhone, gửi 1 lần duy nhất qua kết nối Tailscale WSS đã mã hóa để daemon gõ vào màn hình khóa rồi **xóa ngay khỏi bộ nhớ, tuyệt đối không ghi log hay lưu disk**.
     * Giới hạn: chỉ thử sau Lock/Sleep (không đăng nhập được sau reboot khi FileVault chưa mở). Việc capture và gõ phím trên màn hình khóa *cần spike*; không đạt thì ẩn tính năng. Python không bảo đảm xoá sạch chuỗi khỏi RAM, nên cam kết là: không log, không lưu disk, giữ tham chiếu ngắn nhất có thể.

6. **Tích hợp iOS Home Screen Widgets, Lock Screen, Siri & Apple Watch (miễn phí \$0 qua Apple Shortcuts):**

   * Cung cấp endpoint REST gọn gàng (`/api/action/power`, `/api/action/shortcut`, `/api/status`) và **trình hướng dẫn / công cụ tự sinh cấu hình Apple Shortcuts** trong trang Cài đặt PWA + `README.md` (copy 1 chạm URL Tailscale + Bearer token + JSON body) để người dùng tạo các nút:
     * **Lock Mac**, **Sleep Mac**, **Keep Awake**, **Mở MacRemote**, **Kiểm tra trạng thái/pin Mac**.
   * Các Apple Shortcuts này chạy native trên **iPhone Home Screen Widget**, **Lock Screen Widget**, **Siri** (*"Hey Siri, khóa máy Mac"*), với chi phí **\$0**, không cần Apple Developer.
   * **Apple Watch (*cần spike*):** Tailscale không có app watchOS, nên Shortcut trên đồng hồ có thể không tới được Mac. Nếu spike không đạt, người dùng quyết định bỏ hay tìm đường khác; không mở endpoint ra Internet công cộng.

7. **Vận hành, PWA & Bảo mật:**

   * Cài vào màn hình chính iPhone (`manifest.json`, `display: standalone`, dark mode, `safe-area-inset`).
   * Bind daemon chỉ vào `127.0.0.1:8765`, expose qua `tailscale serve --bg 8765` (HTTPS/WSS tự động).
   * Xác thực bằng Bearer token ngẫu nhiên (`chmod 600 daemon/.env`), ghép nối bằng **QR Code** in trên Terminal.
   * Tự khởi chạy nền khi đăng nhập macOS qua `launchd`.

### 1.3. Chỉ số thành công (NFRs)

* **Độ trễ Trackpad & Phím:** Gửi theo `requestAnimationFrame` (`60–120Hz`), xử lý backend < 5 ms.
* **Live Screen:** ổn định 30 fps trên LAN (60 fps nếu spike đạt), đọc được chữ code/terminal qua Tailscale; tự giảm bitrate/fps khi mạng yếu thay vì treo khung hình.
* **Tài nguyên khi idle (không stream):** CPU < 1%, RAM < 120 MB; tự dừng capture màn hình & audio ngay khi không còn client nào kết nối.
* **Bảo mật & Riêng tư:** Không log nội dung `text`, không log `password`/`token`, không arbitrary shell execution, chỉ lắng nghe `127.0.0.1`.

---

## 2. Kiến trúc hệ thống & Tech Stack

```text
[iPhone Safari PWA (Standalone)]  +  [iOS Widgets / Siri / Apple Watch (via Apple Shortcuts)]
         │  HTTPS / WSS / WebRTC (Video H.264 + System Audio)
         ▼
[Tailscale WireGuard + `tailscale serve` (HTTPS/WSS miễn phí)]
         │  Forward nội bộ
         ▼
[Mac Companion Daemon @ 127.0.0.1:8765 (Python FastAPI + Uvicorn)]
   ├── Static PWA Server (/web)
   ├── REST API (auth, status/battery, trackpad-profile, shortcuts, power, webrtc-signaling)
   ├── WebSocket Server (/ws: trackpad, 1-4 finger gestures, keyboard, text, fallback frames)
   └── macOS Native Layer
         ├── Swift Helper (`macremote-capture`, biên dịch bằng `swiftc` không cần mở Xcode, ký cố định)
         │     └── ScreenCaptureKit (Video 30–60fps + System Audio + Multi-Display) + VideoToolbox H.264
         ├── TrackpadPrefsReader (`defaults` / `CFPreferences` / `com.apple.symbolichotkeys`)
         ├── CoreGraphics / CGEvent (chuột, smooth scroll, 1-4 finger gestures, phím, unlock input)
         ├── AppKit / NSPasteboard (dán tiếng Việt & khôi phục clipboard)
         └── Power & System (`pmset`, `caffeinate`, `osascript`, `shortcuts`, brightness/mute)
```

### Tech Stack chốt

* **Core Server (Mac):** **Python 3.11+** + **FastAPI** + **Uvicorn** + **aiortc** (WebRTC signaling & media) + **pyobjc-framework-Quartz** + **pyobjc-framework-Cocoa** (cung cấp AppKit) + **pyobjc-framework-ApplicationServices** (`AXIsProcessTrusted`) + **qrcode**.
* **Native Capture Helper (Mac):** **Swift CLI (`daemon/capture_helper.swift`, biên dịch qua `swiftc`)** dùng **`ScreenCaptureKit`** + **`VideoToolbox`**, ký bằng chứng chỉ self-signed cố định để giữ quyền TCC qua các lần build. **Command Line Tools là yêu cầu bắt buộc**. Fallback JPEG lấy khung hình từ chính helper; không dùng `CGWindowListCreateImage` (đã bị loại khỏi macOS 15 SDK).
* **Frontend (iPhone PWA):** **Vanilla HTML5 + CSS3 + JavaScript (ES Modules)** — không cần Node.js build step; dùng `Touch Events` (1–4 ngón), `RTCPeerConnection` (WebRTC video + audio), Canvas/Video zoom-pan.
* **Network & Auto-start:** **Tailscale** (`tailscale serve --bg 8765`) + **launchd** (`~/Library/LaunchAgents/com.local.macremote.plist`).

---

## 3. Chi tiết kỹ thuật các phân hệ cốt lõi

### 3.1. Đồng bộ & Thực thi Trackpad 1–4 ngón chuẩn macOS (`daemon/trackpad_prefs.py`)

Đọc trực tiếp từ macOS (có fallback an toàn về mặc định macOS):

* `NSGlobalDomain`: `com.apple.swipescrolldirection` (Natural Scrolling).
* `com.apple.AppleMultitouchTrackpad` & `com.apple.driver.AppleBluetoothMultitouch.trackpad`:
  * `Clicking` (Tap to Click), `TrackpadRightClick` (2-finger right click).
  * `TrackpadThreeFingerDrag` (kéo thả 3 ngón).
  * `TrackpadThreeFingerHorizSwipeGesture`, `TrackpadFourFingerHorizSwipeGesture` (Spaces / Back-Forward).
  * `TrackpadThreeFingerVertSwipeGesture`, `TrackpadFourFingerVertSwipeGesture` (Mission Control / App Exposé).
  * `TrackpadThreeFingerTapGesture` (Look Up).
  * `TrackpadFourFingerPinchGesture`, `TrackpadFiveFingerPinchGesture` (Launchpad / Show Desktop).
* `com.apple.dock`: `showMissionControlGestureEnabled`, `showAppExposeGestureEnabled`, `showDesktopGestureEnabled`, `showLaunchpadGestureEnabled`.
* `com.apple.symbolichotkeys`: IDs `32` (Mission Control), `33` (App Exposé), `36` (Show Desktop), `79` (Move left a space), `81` (Move right a space).

> **Quy tắc macOS khi `TrackpadThreeFingerDrag = 1`:** 3 ngón chuyên cho kéo thả (`down` → `move` → `up` sau grace period \~250 ms), còn **4 ngón** tự động đảm nhận Mission Control / App Exposé / Switch Spaces.

### 3.2. Bộ nhận diện Multi-Touch trên iPhone Safari (`web/gestures.js`)

* Sử dụng `TouchEvent` với `{ passive: false }` trên `<div id="trackpad">` (`touch-action: none; -webkit-user-select: none; user-select: none; overscroll-behavior: none;`).
* **1 ngón:** Gia tốc con trỏ kiểu macOS + Tap (Left Click) + Double-tap + Hold-and-drag.
* **2 ngón:** Tap (Right Click), Smooth Scroll + quán tính (`requestAnimationFrame` inertia) theo `natural_scroll`, Pinch/Spread (Zoom), Horizontal swipe dứt khoát (Back/Forward `Cmd+[` / `Cmd+]`).
* **3 ngón:** Three-Finger Drag (nếu bật) hoặc cử chỉ 3 ngón theo profile Mac + Tap 3 ngón (Look Up `Cmd+Ctrl+D`).
* **4 ngón:** Vuốt lên/xuống/trái/phải + Chụm/Xòe 4 ngón theo profile Mac.
* **HUD phản hồi cử chỉ:** Hiển thị badge mờ 0.6s tên cử chỉ vừa kích hoạt (`Mission Control`, `Space →`, `3-Finger Drag`, ...).

### 3.3. Live Screen + System Audio Streaming (`daemon/screen_ctrl.py` + `capture_helper.swift`)

* **Kiểm tra quyền:** Kiểm tra quyền **Screen Recording** (`CGPreflightScreenCaptureAccess()`) và báo rõ trên `/api/status` + UI nếu chưa bật.
* **WebRTC Signaling:**
  * `POST /api/webrtc/offer` (nhận SDP offer từ Safari iPhone + `display_id`, `quality`, `audio: bool` → trả SDP answer).
  * Tự động dừng capture pipeline ngay khi `RTCPeerConnection` đóng hoặc không còn client nào xem để tiết kiệm pin/CPU Mac.
* **Adaptive Fallback:** Nếu trình duyệt/mạng không mở được WebRTC trong 4 giây, tự động chuyển sang WS binary JPEG frame (`/ws/screen`) với FPS/quality tùy chỉnh để **luôn xem được màn hình trong mọi điều kiện mạng**.
* **Privacy Dim & Keep Mac Quiet:**
  * Khi bật **Privacy Dim**: lưu độ sáng hiện tại của màn hình Mac rồi giảm về `0` (khôi phục khi tắt hoặc disconnect).
  * Khi bật **Keep Mac Quiet**: lưu trạng thái mute hiện tại, mute loa ngoài Mac trong lúc stream audio sang iPhone, tự khôi phục khi dừng stream.

### 3.4. Đặc tả API & WebSocket Contract

#### Xác thực

* Token ngẫu nhiên lưu trong `daemon/.env` (`MAC_REMOTE_TOKEN=<openssl rand -hex 24>`), `chmod 600`.
* **REST `/api/*`:** Header `Authorization: Bearer <TOKEN>`. Static PWA shell & `/health` trả trực tiếp.
* **WebSocket `/ws` & `/ws/screen`:** **không đặt token trên URL** (Uvicorn ghi cả query string của WebSocket vào log). Message đầu tiên là `{ "t": "auth", "token": "...", "protocol": 1 }`; sai hoặc quá 3 giây thì đóng `1008`. Server kiểm tra `Origin`.
* **Ghép nối:** QR chứa `https://<host>.ts.net/#token=...` (fragment không gửi lên server), client xoá fragment sau khi đọc. PWA cài trên Home Screen có storage tách khỏi Safari, nên phải có ô dán/nhập token ngay trong PWA.

#### REST Endpoints

* `GET /health` → `200 { "ok": true }`
* `GET /api/status` → `{ "ok": true, "hostname": "...", "keep_awake": false, "accessibility_granted": true, "screen_recording_granted": true, "battery": { "percent": 84, "charging": true }, "mac_address": "aa:bb:cc:dd:ee:ff", "streaming_clients": 0 }`
* `GET /api/displays` → danh sách màn hình `{ "displays": [{ "id": 1, "name": "Built-in Display", "width": 3024, "height": 1964, "primary": true }] }`
* `GET /api/trackpad-profile` & `POST /api/trackpad-profile/refresh` → JSON profile cử chỉ 1–4 ngón đọc từ macOS.
* `POST /api/webrtc/offer` → `{ "sdp": "...", "type": "offer", "display_id": 1, "quality": "auto", "audio": false }` → `{ "sdp": "...", "type": "answer" }`
* `POST /api/stream/options` → `{ "display_id": 1, "quality": "sharp", "privacy_dim": false, "mute_mac": false }`
* `GET /api/shortcuts` → danh sách shortcut (chỉ `id`, `label`, `icon`, `group`).
* `POST /api/action/shortcut` → `{ "id": "..." }`
* `POST /api/action/power` → `{ "action": "lock" | "sleep" | "display_sleep" | "keep_awake_on" | "keep_awake_off" }`
* `POST /api/action/unlock` → `{ "password": "..." }` (chỉ xử lý trong RAM, bắn phím vào màn hình khóa rồi xóa biến ngay, **tuyệt đối không log**).

#### WebSocket Control Messages (`/ws`)

```json
{ "t": "move", "dx": 4.5, "dy": -2.0 }
{ "t": "move_abs", "nx": 0.42, "ny": 0.65, "display_id": 1 }
{ "t": "click", "btn": "left", "count": 1 }
{ "t": "click", "btn": "right", "count": 1 }
{ "t": "down", "btn": "left" }
{ "t": "up", "btn": "left" }
{ "t": "scroll", "dx": 0, "dy": -18 }
{ "t": "gesture", "name": "mission_control | app_expose | space_left | space_right | show_desktop | launchpad | lookup | nav_back | nav_forward | zoom_in | zoom_out" }
{ "t": "key", "key": "c", "mods": ["cmd"] }
{ "t": "text", "value": "Xin chào từ iPhone", "enter": false }
{ "t": "ping" }
```

---

## 4. Bảo mật & Ràng buộc macOS

0. **Phòng thủ thêm:** giới hạn tần suất khi sai token và khi unlock; có lệnh đổi token; không dùng `tailscale funnel`.
1. **Bind localhost:** Uvicorn chỉ chạy `--host 127.0.0.1 --port 8765`, expose ra iPhone thông qua `tailscale serve`.
2. **Quyền file:** `chmod 700 daemon/` và `chmod 600 daemon/.env`.
3. **Không arbitrary shell:** `POST /api/action/shortcut` chỉ thực thi mục có trong `shortcuts.json` với `shell=False`.
4. **Zero Sensitive Logging:** Không bao giờ log `text`, `password`, hay `MAC_REMOTE_TOKEN`.
5. **Quyền macOS bắt buộc:** Kiểm tra chủ động cả **Accessibility** (`AXIsProcessTrusted()`) và **Screen Recording** (`CGPreflightScreenCaptureAccess()`), hiển thị banner hướng dẫn bật trực tiếp nếu thiếu.
6. **Không lưu mật khẩu Mac:** Tính năng Unlock chỉ nhận mật khẩu tạm thời từ iPhone (điền bằng Face ID / iCloud Keychain) qua kênh Tailscale mã hóa.

---

## 5. Cấu trúc thư mục dự án

```text
mac-remote/
├── README.md                       # Hướng dẫn setup, cấp quyền Accessibility & Screen Recording, Tailscale, Apple Shortcuts (Widget/Watch/Siri)
├── AGENTS.md / CLAUDE.md           # Luật làm việc cho coding agent
├── VERSION / CHANGELOG.md
├── docs/                           # BRD, PLAN, RELEASE, ACCEPTANCE
├── requirements.lock               # Ghim phiên bản chính xác
├── requirements.txt                # fastapi, uvicorn[standard], aiortc, av, pillow, python-dotenv, pyobjc-framework-Quartz, pyobjc-framework-Cocoa, pyobjc-framework-ApplicationServices, qrcode, pytest, ruff
├── daemon/
│   ├── __init__.py
│   ├── server.py                   # FastAPI app, auth, static PWA, REST + WS + WebRTC signaling
│   ├── trackpad_prefs.py           # Đọc cấu hình Trackpad/Dock/SymbolicHotkeys thật từ macOS
│   ├── input_ctrl.py               # CGEvent chuột (tương đối & tuyệt đối), smooth scroll, gestures, phím, paste tiếng Việt, unlock typing
│   ├── screen_ctrl.py              # Quản lý ScreenCaptureKit helper, WebRTC video/audio track, WS JPEG fallback, Privacy Dim, Mute Mac
│   ├── capture_helper.swift        # Swift CLI nhỏ dùng ScreenCaptureKit + VideoToolbox (biên dịch bởi setup.sh)
│   ├── power_ctrl.py               # lock, sleep, display_sleep, caffeinate, battery info, WoL MAC info
│   ├── shortcuts_ctrl.py           # Load & execute whitelist từ shortcuts.json
│   ├── shortcuts.json              # File mẫu các shortcut phổ biến trên macOS
│   └── .env.example                # Mẫu cấu hình PORT, HOST, MAC_REMOTE_TOKEN
├── web/
│   ├── index.html                  # Mobile-first PWA (Live Screen + Trackpad, Shortcuts, Nguồn/Cài đặt/Apple Shortcuts)
│   ├── style.css                   # Dark theme, full-screen floating toolbar, touch-action: none, safe-area-inset, HUD cử chỉ
│   ├── screen.js                   # WebRTC video/audio client + JPEG fallback + pinch-zoom/pan + tap-to-click + Screen-as-Trackpad
│   ├── gestures.js                 # Bộ nhận diện 1/2/3/4 ngón + Inertia scroll + Mac acceleration
│   ├── app.js                      # WS client, sticky modifiers, floating keyboard, dictation, unlock modal, sync trackpad profile
│   ├── manifest.json               # PWA manifest (display: standalone)
│   └── icon.svg / icon.png         # Icon cho Add to Home Screen
├── scripts/
│   ├── setup.sh                    # Tạo .venv, cài deps, biên dịch và ký capture_helper.swift, sinh .env token, in QR URL
│   ├── run.sh                      # Chạy server với .venv
│   ├── install_launchd.sh          # Tạo & load LaunchAgent tự chạy nền
│   ├── update.sh                   # Cập nhật có health check + rollback
│   ├── doctor.sh                   # Chẩn đoán
│   ├── rotate_token.sh
│   └── uninstall.sh
└── tests/
    └── test_server.py              # Pytest kiểm tra toàn bộ REST, Auth, Whitelist, Trackpad Profile, WS & Signaling
```

---

## 6. Lộ trình và nghiệm thu

* Thứ tự triển khai và gate: `docs/PLAN.md` (bắt đầu bằng spike trên máy thật).
* Tiêu chí nghiệm thu: `docs/ACCEPTANCE.md`.
* Release, deploy, update: `docs/RELEASE.md`.
* `README.md` phải có: cài đặt, `tailscale serve --bg 8765`, cấp quyền Accessibility và Screen Recording, Wake on Network Access, Add to Home Screen, và 3 Apple Shortcuts mẫu.
* Kết thúc dự án, báo cho người dùng: cấu hình Trackpad đọc được từ MacBook, trạng thái quyền macOS và helper, URL Tailscale + cách ghép nối.
