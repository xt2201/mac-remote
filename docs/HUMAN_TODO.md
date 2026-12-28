# Human TODO (Chỉ giữ lại việc cần bạn kiểm trên thiết bị thật)

Các mục trước đây đã xong và đã xoá:
- ~~Cấp quyền Accessibility & Screen Recording cho `MacRemote.app`~~ → Đã xác nhận `ax=True screen=True` dưới `launchd` (kể cả sau khi đóng gói lại vào `/Applications/MacRemote.app` với `AppIcon.icns`, Dock & menu bar, chữ ký `"MacRemote Dev"` `83E0C4E6...` giữ nguyên quyền)!
- ~~Tách repo dev / runtime & ký `"MacRemote Dev"`~~ → Đang chạy ổn định tại `~/Library/Application Support/MacRemote` + `/Applications/MacRemote.app`!
- ~~Bật `tailscale serve`~~ → Đang chạy `https://xuanthanh-macbook-pro-m5-pro.tail505468.ts.net -> http://127.0.0.1:8766`!

## 0. Cài mã PIN 6 số trên Mac & kiểm tra trên iPhone
- **Trên Mac (1 lần duy nhất):** Bấm icon **MacRemote** trên Dock hoặc Menu bar → **Cài mã PIN 6 số / Ghép nối… (`⌘P`)** → nhập mã PIN 6 số bạn muốn dùng và bấm **Lưu mã PIN 6 số**. Từ đó về sau trên iPhone (kể cả Home Screen PWA hay tab mới), chỉ cần nhập đúng 6 số đó là vào ngay.
- **Trên Mac (Applications, Dock & menu bar):** Mở **Applications** (`/Applications`) để thấy `MacRemote.app`, hoặc bấm icon trên **Dock** / **menu bar** để xem trạng thái, mở trang điều khiển, khởi động lại daemon, hoặc **Quit (`⌘Q`)** khi muốn tắt chủ động (khi Quit, app tắt hẳn cho tới khi bạn mở lại).
- **Trên iPhone (Add to Home Screen):** Mở `https://xuanthanh-macbook-pro-m5-pro.tail505468.ts.net` trên Safari → tải lại để nhận `sw.js r5` → **Share → Add to Home Screen** để kiểm tra icon nền đặc 180px và tên `"MacRemote"` trên Home Screen.

## 1. Quan trọng nhất: Đưa Tailscale về kết nối **Direct** (hiện đang đi `DERP(hkg)`)
- **Đo thực tế:** `tailscale ping iphone16prm` hiện trả `via DERP(hkg)` **228ms–1,713ms** (`direct connection not established`). Dù tối ưu code thế nào, đi vòng qua Hong Kong vẫn không thể đạt `< 30 ms` chạm → CGEvent hay `< 150 ms` trễ màn hình.
- **Cách kiểm tra & xử lý:**
  1. Đảm bảo cả Mac và iPhone ở cùng **một mạng Wi-Fi** (tắt 4G/Private Wi-Fi/AP client isolation nếu có). Lưu ý mạng Mac hiện là `172.29.7.24/19` (mạng lớn dễ có client isolation chặn P2P UDP giữa hai máy).
  2. Thử hotspot cá nhân từ iPhone → kết nối Mac vào hotspot đó để đối chứng: chạy `tailscale ping -c 5 iphone16prm`, kỳ vọng thấy **`direct`** `< 15 ms` thay vì `DERP(hkg)`.
  3. Kiểm tra lại trong overlay **Stats** trên iPhone (dòng 1 hiển thị `direct (...)` hay `relay (hkg)`).

## 2. Nghiệm thu độ trễ & overlay **Stats** trên iPhone thật
- Tải lại trang MacRemote trên iPhone (để nhận `sw.js r3` có overlay **Stats**, con trỏ cục bộ **Cursor**, WebRTC DataChannel và JPEG ACK flow control).
- Bấm **Start Stream**, bật **Stats** và **Cursor**, ghi lại giúp mình:
  - Dòng 1: đang chạy **`WebRTC H.264 (dc:open)`** hay **`JPEG WS (ack)`**; path **`direct`** hay **`relay`**.
  - Dòng 2–4: `fps`, `kbps`, `enc`, `jit`, `lag`, `drift`, `move RTT`, `CG`.
  - Thử bật/tắt **Audio** để so sánh `jit` (jitter buffer) trên Safari.
  - Để yên 10 phút xem **`drift`** có tăng dần không.
- Nếu còn ở `JPEG WS (ack)`: trên mạng **direct Wi-Fi**, thử kiểm tra xem Safari iOS có chặn UDP WebRTC hay không; chụp lại màn hình overlay **Stats** gửi mình.

## 3. Nghiệm thu các mục còn lại trong `ACCEPTANCE.md`
- [ ] Gõ tiếng Việt Telex/VNI + Mic dictation; clipboard cũ (kể cả ảnh) còn nguyên sau ~150 ms.
- [ ] Cử chỉ 2–4 ngón (`TrackpadThreeFingerDrag=1` → 4 ngón Spaces/Mission Control/App Exposé) hoặc thanh nút **Quick Gestures**.
- [ ] Đa màn hình / Audio + **Quiet Mac** / **Privacy Dim** (tự khôi phục khi ngắt kết nối đột ngột).
- [ ] Add to Home Screen & mở lại từ icon Home Screen.
- [ ] **Unlock (S5):** đang giữ `ENABLE_UNLOCK=0` (đã có chốt fail-closed `CGSSessionScreenIsLocked`). Chỉ đổi `ENABLE_UNLOCK=1` trong `~/Library/Application Support/MacRemote/daemon/.env` khi bạn muốn thử.
- [ ] *(Tùy chọn)* Port `8765` đang do `browsentic` giữ nên MacRemote dùng `PORT=8766` (HTTPS ngoài tailnet vẫn cổng `443`).

## 4. 5 mục kiểm trên iPhone Safari & Mac thật sau đợt UX/UI Overhaul (CHƯA KIỂM CHỨNG)
Giả lập Chromium không thể trả lời chắc chắn 5 hành vi riêng của iOS Safari và macOS thật dưới đây:
- [ ] **CHƯA KIỂM CHỨNG:** Bàn phím iOS che gì khi chạy PWA từ Home Screen (kiểm tra `--kb-bottom-offset` qua `visualViewport`).
- [ ] **CHƯA KIỂM CHỨNG:** Ngăn phím tự bật khi chạm ô nhập chữ có kéo được bàn phím phần mềm iOS lên không.
- [ ] **CHƯA KIỂM CHỨNG:** Chạm đúp trên khung hình ở chế độ Màn hình (`count: 2` tuần tự `clickState=1, 2`) có mở được thư mục trong Finder thật không.
- [ ] **CHƯA KIỂM CHỨNG:** Đổi giao thức (WebRTC ↔ JPEG) khi đang bật **Che màn hình** (Privacy Dim) thì màn hình Mac thật có giữ tối không.
- [ ] **CHƯA KIỂM CHỨNG:** Cử chỉ 3–4 ngón có bị iOS chiếm mất trên PWA thật không.

## 5. Kiểm chứng trên iPhone thật / Simulator sau Redesign bản 4 (`sw.js r31`)
- [ ] **CHƯA KIỂM CHỨNG:** Dynamic Type cỡ lớn (`rem` scale) trên iPhone thật không bị vỡ chữ hay cắt nút.
- [ ] **CHƯA KIỂM CHỨNG:** Reduce Motion tắt đúng xung nhịp vòng đồng tâm nút `Xem màn hình` và chuyển động sheet.
- [ ] **CHƯA KIỂM CHỨNG:** VoiceOver đọc đúng nhãn `aria-label` cho Dock 5 nút tròn, thước vạch `TickRuler`, bộ nút `QualityPicker`, `InputOTP`, và 2 hàng phím 2×6.
- [ ] **CHƯA KIỂM CHỨNG:** Bàn phím iOS thật nằm khớp dưới thanh phụ 2×6 (`--kb-bottom-offset`), nút Micro ↔ Gửi (không Enter) và `↵` hoạt động mượt với bộ gõ Telex/VNI.
- [ ] **CHƯA KIỂM CHỨNG:** AutoFill mật khẩu Face ID khi mở modal **Mở khoá Mac**.
- [ ] **CHƯA KIỂM CHỨNG:** Kích thước thực tế iPhone Duo trên Simulator (hiện đo theo thông số WebKit Safari 27.1).
