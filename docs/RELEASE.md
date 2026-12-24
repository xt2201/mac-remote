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

## Deploy lần đầu
1. Cài Command Line Tools, Python 3.11+, Tailscale (bật MagicDNS + HTTPS certificates).
2. `./scripts/setup.sh`
3. Cấp quyền Accessibility và Screen Recording.
4. `tailscale serve --bg 8765`
5. `./scripts/install_launchd.sh`
6. `./scripts/doctor.sh`, rồi ghép nối iPhone và Add to Home Screen.

## `scripts/update.sh [tag]`
1. Từ chối nếu working tree có thay đổi.
2. Ghi lại commit hiện tại; `git fetch --tags`; checkout tag đích (mặc định: tag ổn định mới nhất).
3. Cài vào venv MỚI từ `requirements.lock`; build và ký helper vào thư mục tạm.
4. Chạy test dry-run. Đến đây bản cũ vẫn đang chạy.
5. Đổi sang bản mới, restart LaunchAgent (`launchctl kickstart -k`).
6. Gọi `/health` và `/api/status`, kiểm đúng version và quyền macOS.
7. Lỗi ở bất kỳ bước nào: quay về commit, venv, helper cũ và restart. In rõ lý do.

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
