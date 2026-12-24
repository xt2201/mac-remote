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

## 3. LaunchAgent bị macOS chặn truy cập thư mục `~/Documents` (TCC) + Kiểm tra quyền Accessibility/Screen Recording (Spike S1)
- **Bằng chứng lỗi thật trong `~/Library/Logs/MacRemote/stderr.log`:**
  ```text
  shell-init: error retrieving current directory: getcwd: cannot access parent directories: Operation not permitted
  /bin/bash: /Users/xuanthanhnguyen/Documents/spark3_temp/mac-remote/scripts/run.sh: Operation not permitted
  ```
- **Nguyên nhân:** Repo đang nằm trong `~/Documents/spark3_temp/mac-remote`, và macOS chặn tiến trình `launchd` (`/bin/bash`) truy cập `~/Documents` khi chưa được cấp quyền Files & Folders / Full Disk Access. (Chạy trực tiếp `./scripts/run.sh` trong Terminal thì `/health` và `/api/status` đều trả `200` bình thường với `accessibility_granted=true`, `screen_recording_granted=true`.)
- **Cách khắc phục (chọn 1 trong 2):**
  1. **(Khuyến nghị)** Di chuyển repo ra ngoài `~/Documents` (ví dụ `~/Projects/mac-remote` hoặc `~/mac-remote`), sau đó chạy `./scripts/install_launchd.sh` và `./scripts/doctor.sh`.
  2. Hoặc mở **System Settings → Privacy & Security → Full Disk Access** (hoặc **Files & Folders → Documents**) và thêm `/bin/bash`, rồi chạy:
     `launchctl kickstart -k gui/$(id -u)/com.local.macremote && ./scripts/doctor.sh`
- **Kiểm tra Accessibility & Screen Recording dưới `launchd`:** Sau khi daemon chạy được qua `launchd`, xem dòng `Daemon /api/status: ... ax=... screen=...` trong `./scripts/doctor.sh`. Nếu thiếu quyền nào, bật trong **System Settings → Privacy & Security**.
- **Tạo chứng chỉ ký cố định (tùy chọn nhưng khuyến nghị):** Mở **Keychain Access → Certificate Assistant → Create a Certificate**, đặt tên `MacRemote Local`, loại **Code Signing**, rồi chạy lại `./scripts/setup.sh` để giữ quyền TCC sau mỗi lần rebuild.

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
- **Không** chạy tự động vì agent không được khóa máy thật.
- **Cách thử:** Khóa Mac bằng nút **Lock Screen** trong PWA, sau đó mở **Unlock Mac (Face ID Keychain)** và thử gửi mật khẩu.
- **Kết quả mong đợi:** Màn hình mở khóa được. Nếu macOS chặn gõ phím trên màn hình khóa, đặt `ENABLE_UNLOCK=0` trong `daemon/.env` để ẩn tính năng.

## 6. Apple Shortcuts & Apple Watch (Spike S7)
- Tạo 3 shortcut mẫu (Lock Mac, Keep Awake, Status) theo mục **Power & Cài đặt** trong PWA hoặc `README.md`.
- Nếu có Apple Watch: tắt VPN trên iPhone để đối chứng xem Watch có tới được tailnet không. Nếu không được, đặt `ENABLE_WATCH=0` (đã tắt sẵn) và bỏ qua Watch.

## 7. Kiểm tra Wake-on-LAN (tùy chọn)
- Nếu muốn Wake từ LAN: chạy `sudo pmset -a womp 1` (agent không được chạy `sudo`/`pmset`) và bật **Wake for network access** trong System Settings.
