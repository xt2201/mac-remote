# Release, Deploy, Update

"Deploy" ở dự án này có 2 mô hình:
- **Người dùng Internet:** tải `MacRemote-<ver>-arm64.dmg` (qua `install.sh`, Homebrew Cask, hoặc GitHub Releases) — app độc lập nhúng sẵn Python 3.13.18, không cần Xcode/Homebrew/Python.
- **Dev cục bộ:** chạy `./scripts/deploy.sh` để tách repo phát triển khỏi bản chạy ở `~/Library/Application Support/MacRemote` + `/Applications/MacRemote.app`.

## Phiên bản
- `VERSION`: SemVer của ứng dụng & payload (nguồn duy nhất; `/api/status` trả `version` và `protocol`).
- `NATIVE_SHELL_VERSION`: số nguyên ABI của vỏ Swift (`macos/MacRemoteApp/`, `daemon/capture_helper.swift`, `Info.plist`, icon). **Chỉ tăng khi sửa code Swift / Info.plist** để các bản cập nhật Python/Web luôn chạy **Hot Payload Update** giữ nguyên 100% quyền TCC.
- `CHANGELOG.md` theo dạng Keep a Changelog.
- `requirements.txt` khai báo khoảng phiên bản; `requirements.lock` ghim chính xác.

## CI & Release (GitHub Actions)
- `.github/workflows/ci.yml`: mỗi push/PR chạy ruff, pytest dry-run, `node --check`, `bash -n` (gồm `install.sh`), `ruby -c Casks/macremote.rb`, JSON/YAML check, biên dịch `capture_helper.swift` + `macos/MacRemoteApp/*.swift`, kiểm theme contrast, quét secret, và Playwright E2E.
- `.github/workflows/release.yml`: chạy khi push tag `v*` (hoặc `workflow_dispatch` dry-run). Trên runner `macos-14` (`arm64`): chạy `./scripts/check.sh` → `./scripts/build_release.sh` → `./scripts/smoke_test_bundle.sh dist/MacRemote-*-arm64.dmg` → phát hành GitHub Release kèm:
  - `MacRemote-<ver>-arm64.dmg` (standalone `.app` nhúng `python-build-standalone` 3.13.18 + shortcut `/Applications`)
  - `macremote-payload-<ver>.tar.gz` (Hot Payload Update: `daemon/`, `web/`, `VERSION`, `NATIVE_SHELL_VERSION`, `requirements.lock`, loại trừ `.env`)
  - `release-manifest.json` (version, `native_shell_version`, URL + SHA-256)
  - `SHA256SUMS.txt`

## Quy trình cắt bản Release mới
1. Đảm bảo `main` xanh và đã nghiệm thu các thay đổi trong `ACCEPTANCE.md`.
2. Cập nhật `VERSION` (và tăng `NATIVE_SHELL_VERSION` **chỉ khi** thay đổi Swift/`Info.plist`), cập nhật `CHANGELOG.md`.
3. Chạy `./scripts/build_release.sh` và `./scripts/smoke_test_bundle.sh dist/MacRemote-<ver>-arm64.dmg` nếu muốn kiểm thử cục bộ.
4. Sau khi người dùng đồng ý: `git tag vX.Y.Z && git push origin vX.Y.Z`.
5. Sau khi Release hoàn tất, cập nhật `Casks/macremote.rb` bằng `./scripts/update_cask.py --manifest dist/release-manifest.json` và commit/push.

## Dev Deploy tăng dần (không hỏi mật khẩu Keychain)
- `./scripts/deploy.sh` băm SHA-256 các input native (`macos/MacRemoteApp/*.swift`, `daemon/capture_helper.swift`, `web/icon.svg`, `NATIVE_SHELL_VERSION`, `SWIFT_TARGET`, `CODESIGN_IDENTITY` — **không băm `VERSION`**).
- Khi hash khớp với `~/Library/Application Support/MacRemote/.native_sha256` và `codesign -v /Applications/MacRemote.app` hợp lệ, script **bỏ qua hoàn toàn `swiftc`, `codesign`, và xoá/chép `.app`** (~2 giây, không popup Keychain, giữ nguyên quyền TCC).
- Dùng `./scripts/deploy.sh --force-rebuild-app` khi cần ép build lại native.
- Chạy `./scripts/fix_codesign_keychain.sh` một lần duy nhất (tương tác) để cấp ACL `Always Allow` cho `/usr/bin/codesign` dùng cert `"MacRemote Dev"`.

## Cập nhật trong App (`UpdateManager.swift`)
- **Tuyệt đối không tự động cập nhật ngầm.** Kiểm tra thụ động 1 lần/ngày chỉ đổi nhãn menu thành `"Update Available (vX.Y.Z)…"`.
- Khi người dùng bấm **Check for Updates…**:
  - Nếu `remote.native_shell_version <= local`: **Hot Payload Update** (tải `payload.tar.gz` → kiểm SHA-256 → từ chối nếu chứa `.env` → backup `.backup_prev/` → đổi nguyên tử giữ nguyên `daemon/.env` & `shortcuts.json` → restart daemon & kiểm `/health` 200 → lỗi tự **rollback**).
  - Nếu `remote.native_shell_version > local`: báo người dùng mở trang Releases hoặc chép lệnh nâng cấp 1 dòng `install.sh`.

## Vận hành
- `doctor.sh`: phiên bản, LaunchAgent, port, quyền macOS, Tailscale serve, helper đã ký. Không in token.
- Log ở `~/Library/Logs/MacRemote/`, có xoay vòng.
- `scripts/rotate_token.sh`: đổi token khi mất điện thoại.
- `scripts/uninstall.sh`: gỡ LaunchAgent, `.app`, `tailscale serve`; hỏi trước khi xóa `.env`.
