# Release, Deploy, Update

"Deploy" ở dự án này là cài lên chính chiếc Mac của bạn. Không có server cloud.

## Phiên bản
- SemVer. File `VERSION` là nguồn duy nhất; `/api/status` trả `version` và `protocol`.
- `CHANGELOG.md` theo dạng Keep a Changelog.
- `requirements.txt` khai báo khoảng phiên bản; `requirements.lock` ghim chính xác (kèm hash). Cài bằng lock.

## CI (GitHub Actions, runner macOS)
Mỗi PR: ruff, pytest với `MACREMOTE_DRY_RUN=1`, `node --check`, kiểm JSON, build `capture_helper.swift`, quét secret.
CI không có quyền Accessibility/Screen Recording nên không thay được nghiệm thu trên máy thật.

## Release
1. `main` xanh; ACCEPTANCE.md đã chạy cho các phần thay đổi.
2. Tăng `VERSION`, chuyển mục Unreleased trong CHANGELOG sang phiên bản mới.
3. Sau khi người dùng đồng ý: tag `vX.Y.Z`, push, tạo GitHub Release.

## Tách nơi phát triển và nơi chạy (macOS TCC)
- **Repo phát triển:** giữ ở nơi tuỳ ý (ví dụ `~/Documents/spark3_temp/mac-remote`).
- **Bản chạy (runtime):** `~/Library/Application Support/MacRemote` gồm code, `web/`, `.venv` riêng, `build/macremote-capture` ký bằng chứng chỉ `"MacRemote Dev"`, `daemon/.env` (mode `600`, giữ nguyên token & `PORT=8766` khi re-deploy). Tuyệt đối không tạo symlink ngược về `~/Documents`.
- **Log:** `~/Library/Logs/MacRemote/`.
- **Deploy:** `./scripts/deploy.sh` chép bản chạy, build & ký helper, kiểm tra không có symlink về `~/Documents`, nạp LaunchAgent chỉ trỏ vào bản chạy, kiểm `/health` và chạy `doctor.sh`.

## Deploy lần đầu
1. Cài Command Line Tools, Python 3.11+, Tailscale (bật MagicDNS + HTTPS certificates).
2. Có chứng chỉ Code Signing `"MacRemote Dev"` trong login keychain.
3. `./scripts/setup.sh` (tạo môi trường dev) và `./scripts/deploy.sh` (cài bản chạy + LaunchAgent).
4. Cấp quyền Accessibility và Screen Recording cho tiến trình chạy qua `launchd`.
5. `tailscale serve --bg 8766` (cùng `PORT` trong `daemon/.env`).
6. `./scripts/doctor.sh`, rồi ghép nối iPhone và Add to Home Screen.

## `scripts/update.sh [tag]`
1. Từ chối nếu working tree có thay đổi.
2. Ghi lại commit hiện tại; `git fetch --tags`; checkout tag đích (mặc định: tag ổn định mới nhất).
3. Chạy test dry-run trong repo dev.
4. Gọi `./scripts/deploy.sh` để cập nhật bản chạy ở `~/Library/Application Support/MacRemote`, build & ký helper mới, restart LaunchAgent, kiểm `/health` và `doctor.sh`.
5. Lỗi ở bất kỳ bước nào: checkout về commit cũ và deploy lại bản cũ.

Không tự động update ngầm: daemon này điều khiển được cả máy.

## Rollback
`./scripts/update.sh vX.Y.Z` với tag cũ.

## PWA
- Service worker cache app shell theo `VERSION`; có bản mới thì hiện nút "Tải lại".
- Khi Mac ngủ hoặc mất mạng, PWA vẫn mở được và báo "Mac offline".
- Không cache phản hồi `/api/*`.

## Vận hành
- `doctor.sh`: phiên bản, LaunchAgent, port, quyền macOS, Tailscale serve, helper đã ký. Không in token.
- Log ở `~/Library/Logs/MacRemote/`, có xoay vòng và giới hạn dung lượng.
- `scripts/rotate_token.sh`: đổi token khi mất điện thoại (đồng thời gỡ thiết bị khỏi Tailscale admin).
- `scripts/uninstall.sh`: gỡ LaunchAgent, `tailscale serve`, khôi phục `pmset`; hỏi trước khi xóa `.env`.
- Sau khi nâng cấp macOS hoặc Python: chạy lại `doctor.sh` vì quyền có thể bị hỏi lại.
