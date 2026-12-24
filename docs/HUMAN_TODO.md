# Human TODO (Cần bạn thao tác / kiểm chứng trên máy thật)

Các mục dưới đây bị chặn vì cần quyền hệ thống, xác nhận tài khoản Tailscale, hoặc thiết bị iPhone/Watch thật. Agent đã làm tiếp toàn bộ phần không phụ thuộc.

## 1. Port `8765` đang bận bởi `browsentic`
- **Hiện trạng:** PID `53271` (`/Users/xuanthanhnguyen/.browsentic/cli/dist/daemon-main.js`) đang lắng nghe `127.0.0.1:8765`. Agent **không** tắt tiến trình này.
- **Việc đã làm:** Cấu hình `PORT=8766` trong `daemon/.env` trên máy này và chạy `tailscale serve --bg 8766` (HTTPS cổng `443` ngoài tailnet không đổi).
- **Nếu muốn dùng đúng `8765`:** Tắt `browsentic`, sửa `PORT=8765` trong `daemon/.env`, chạy `./scripts/install_launchd.sh` và `tailscale serve --bg 8765`.

## 2. Kiểm tra `tailscale serve` HTTPS trên iPhone
- **Hiện trạng:** `tailscale serve --bg 8766` đã **hoạt động** và đang proxy:
  `https://xuanthanh-macbook-pro-m5-pro.tail505468.ts.net (tailnet only) -> http://127.0.0.1:8766`
- **Cần kiểm tra:** Mở URL trên từ Safari iPhone (khi bật Tailscale) để xác nhận chứng chỉ HTTPS hoạt động bình thường. Nếu có cảnh báo chứng chỉ, bật **HTTPS Certificates** tại https://login.tailscale.com/admin/dns.

## 3. Cấp quyền Accessibility & Screen Recording cho tiến trình chạy qua `launchd` (Spike S1)
- **Đã xử lý lỗi `~/Documents`:** Đã tách bản chạy sang `~/Library/Application Support/MacRemote` (không symlink về `~/Documents`). LaunchAgent chạy ổn định, `GET /health` trả `200 {"ok":true}`.
- **Hiện trạng quyền trong ngữ cảnh `launchd` (từ `./scripts/doctor.sh`):**
  - `CLI context`: `accessibility=true`, `screen_recording=true` (kế thừa từ Terminal/IDE).
  - **`launchd context`**: **`ax=False`, `screen=False`** (cần cấp riêng cho tiến trình chạy nền).
- **Cách cấp quyền:**
  1. Mở **System Settings → Privacy & Security → Accessibility**:
     - Thêm `/opt/homebrew/Cellar/python@3.13/3.13.12_1/Frameworks/Python.framework/Versions/3.13/Resources/Python.app`
     - Thêm `/Users/xuanthanhnguyen/Library/Application Support/MacRemote/build/macremote-capture`
  2. Mở **System Settings → Privacy & Security → Screen & System Audio Recording**:
     - Thêm `/Users/xuanthanhnguyen/Library/Application Support/MacRemote/build/macremote-capture`
  3. Khởi động lại daemon và kiểm tra:
     ```bash
     launchctl kickstart -k gui/$(id -u)/com.local.macremote && ./scripts/doctor.sh
     ```
  4. **Kết quả mong đợi:** Dòng `Daemon /api/status (launchd context)` hiển thị `ax=True screen=True`. Sau khi re-deploy bằng `./scripts/deploy.sh`, quyền phải **còn nguyên** vì helper được ký cố định bằng hash `83E0C4E638E6AE9175ECF9E42C2C7EB7D23AAE7C` (`"MacRemote Dev"`).
- **Ghi chú chứng chỉ Keychain:** Trong `login.keychain-db` đang có 2 identity trùng tên `"MacRemote Dev"` (`83E0C4E6...` đang được `deploy.sh` ghim tự động, và `CF5DF2F1...`) cùng 1 identity `"MacRemote Local"`. `deploy.sh` tự đọc `certificate root` của binary hiện tại để không bị lỗi `ambiguous` và giữ nguyên designated requirement khi re-deploy. (Cả 2 đều có `CSSMERR_TP_NOT_TRUSTED` nên bạn có thể chọn **Always Trust** cho `MacRemote Dev` `83E0C4E6...` trong Keychain Access nếu muốn.)

## 4. Nghiệm thu trên iPhone thật (S2, S3, S4, S6, ACCEPTANCE.md)
> Hiện tại `iphone16prm` đang offline trên Tailscale (`last seen 2d ago`).
- Bật Tailscale trên iPhone, mở `https://xuanthanh-macbook-pro-m5-pro.tail505468.ts.net/#token=<TOKEN>` (lấy token trong `daemon/.env` — **không** chia sẻ ra ngoài).
- Chọn **Share → Add to Home Screen**, mở app MacRemote từ Home Screen và dán token khi được hỏi (lưu ý Home Screen PWA có storage riêng với Safari).
- Kiểm tra:
  - [ ] Trackpad 1 ngón: di chuyển, tap, double-tap, giữ-kéo.
  - [ ] Trackpad 2 ngón: chuột phải, cuộn đúng chiều MacBook, quán tính, zoom, back/forward.
  - [ ] Trackpad 3–4 ngón (S4): `TrackpadThreeFingerDrag` trên máy này đang là `1` nên vuốt 4 ngón chuyển Space / Mission Control / App Exposé; nếu iOS nuốt cử chỉ, dùng thanh **Quick Gestures** ngay trên trackpad.
  - [ ] Gõ tiếng Việt Telex/VNI + nút Mic dictation; kiểm tra clipboard cũ (kể cả ảnh) còn nguyên sau ~150 ms.
  - [ ] Live Screen (S2): thử `WebRTC` và nếu không lên sau 4 giây sẽ tự chuyển `JPEG Live`; kiểm tra zoom/pan, tap-to-click đúng toạ độ.
  - [ ] Audio + Keep Mac Quiet (S3): bật `Audio`, sau đó bật `Quiet Mac`, kiểm tra loa Mac tắt tiếng nhưng iPhone vẫn nghe được hay không; ngắt kết nối kiểm tra loa Mac tự bật lại.
  - [ ] Privacy Dim (S8): bật/tắt `Privacy Dim`, kiểm tra màn hình Mac tối về 0 rồi sáng lại đúng mức cũ khi tắt hoặc ngắt kết nối.

## 5. Kiểm tra màn hình khóa / Unlock (Spike S5)
- **Hiện trạng:** Đã đặt `ENABLE_UNLOCK=0` (mặc định tắt & ẩn trên UI). Endpoint `/api/action/unlock` đã có chốt an toàn fail-closed: **chỉ gõ mật khẩu khi `CGSessionCopyCurrentDictionary()["CGSSessionScreenIsLocked"]` xác nhận màn hình đang khóa**, nếu không trả `409`.
- **Cách thử khi bạn sẵn sàng:**
  1. Đổi `ENABLE_UNLOCK=1` trong `~/Library/Application Support/MacRemote/daemon/.env` rồi `launchctl kickstart -k gui/$(id -u)/com.local.macremote`.
  2. Khóa Mac bằng nút **Lock Screen** trong PWA, sau đó mở **Unlock Mac (Face ID Keychain)** và gửi mật khẩu.
  3. Nếu macOS chặn gõ phím trên màn hình khóa, đặt lại `ENABLE_UNLOCK=0` để ẩn tính năng.

## 6. Apple Shortcuts & Apple Watch (Spike S7)
- Tạo 3 shortcut mẫu (Lock Mac, Keep Awake, Status) theo mục **Power & Cài đặt** trong PWA hoặc `README.md`.
- Nếu có Apple Watch: tắt VPN trên iPhone để đối chứng xem Watch có tới được tailnet không. Nếu không được, đặt `ENABLE_WATCH=0` (đã tắt sẵn) và bỏ qua Watch.

## 7. Kiểm tra Wake-on-LAN (tùy chọn)
- Nếu muốn Wake từ LAN: chạy `sudo pmset -a womp 1` (agent không được chạy `sudo`/`pmset`) và bật **Wake for network access** trong System Settings.
