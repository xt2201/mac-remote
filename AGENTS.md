# AGENTS.md — MacRemote

PWA điều khiển Mac từ iPhone qua Tailscale. Daemon Python (FastAPI) + Swift capture helper + PWA vanilla JS.

## Đọc trước khi làm
1. `docs/BRD.md` — yêu cầu (làm CÁI GÌ).
2. `docs/PLAN.md` — thứ tự, gate, tiến độ, quyết định (làm ĐẾN ĐÂU). Cập nhật file này sau mỗi mốc.
3. `docs/ACCEPTANCE.md` khi nghiệm thu; `docs/RELEASE.md` khi release/deploy/update.

Nếu BRD mâu thuẫn với thực tế (API không tồn tại, macOS chặn): dừng phần đó, ghi vào "Quyết định" trong PLAN.md, đề xuất phương án và hỏi người dùng. Không tự cắt scope, không làm stub giả vờ chạy được.

## Lệnh chuẩn
Tạo các lệnh này ở lát cắt đầu tiên; nếu đổi thì sửa mục này.

| Việc | Lệnh |
| --- | --- |
| Cài đặt | `./scripts/setup.sh` |
| Chạy dev | `./scripts/run.sh` |
| Test (không đụng máy thật) | `MACREMOTE_DRY_RUN=1 .venv/bin/pytest -q` |
| Lint | `.venv/bin/ruff check . && .venv/bin/ruff format --check .` |
| Check JS | `for f in web/*.js; do node --check "$f"; done` |
| Build helper | `swiftc -O daemon/capture_helper.swift -o build/macremote-capture` |
| Chẩn đoán | `./scripts/doctor.sh` |

## Cách làm việc
- Làm theo lát cắt dọc trong PLAN.md; mỗi lát chạy được từ iPhone tới Mac.
- Việc lớn: viết kế hoạch ngắn (file sẽ sửa, rủi ro, cách kiểm) rồi mới code.
- Tra tài liệu chính thức hoặc đọc source đã cài trước khi dùng API của aiortc, pyobjc, ScreenCaptureKit, Tailscale. Không đoán tên hàm, flag, tên package.
- Sửa bug: viết test tái hiện trước, rồi sửa.
- Mỗi lát một nhánh `feat/...` hoặc `fix/...`, commit nhỏ theo Conventional Commits.

## Definition of Done
- [ ] Test, lint, check JS đều pass; dán kết quả thật vào báo cáo.
- [ ] Hành vi phụ thuộc phần cứng đã thử trên máy thật. Chưa thử thì ghi `CHƯA KIỂM CHỨNG`, không ghi "xong".
- [ ] README, CHANGELOG (mục Unreleased), PLAN.md đã cập nhật.
- [ ] Không có secret, `.env`, binary build trong git.

## Quy tắc bảo mật (không được vi phạm)
- Daemon chỉ bind `127.0.0.1`. Chỉ expose bằng `tailscale serve`; cấm `tailscale funnel`, cấm `0.0.0.0`.
- Token không bao giờ nằm trong URL path/query. WebSocket xác thực bằng message đầu tiên. QR dùng fragment `#token=`.
- Không log `text`, `password`, token, SDP. Test phải bắt log và khẳng định điều này.
- Kiểm tra `Origin` cho WebSocket; giới hạn tần suất khi sai token và khi unlock.
- Whitelist shortcut, `shell=False`, client chỉ gửi `id`.

## An toàn khi agent chạy trên Mac thật
- Test tự động luôn dùng `MACREMOTE_DRY_RUN=1`: không lock, sleep, gõ phím, di chuột, đổi âm lượng/độ sáng.
- Hỏi người dùng trước khi: chạy `sudo`, đổi `pmset`, cài/gỡ LaunchAgent, bật `tailscale serve`, `tccutil reset`, xóa file ngoài repo, `git push`, tạo tag/release.
- Không đọc, in, hay commit nội dung `daemon/.env`.

## Quy ước code
- Python 3.11+, type hints. Mọi lời gọi macOS native nằm sau một adapter để mock được.
- Hằng số (port, timeout, chất lượng) ở một module config.
- Giao thức WS/REST có version (`protocol: 1`); PWA cũ gặp daemon mới phải báo "cần tải lại".
- Web: vanilla ES modules, không build step, không CDN ngoài.

## Báo cáo cuối phiên
Đã làm gì · đã kiểm bằng gì · cái gì chưa kiểm chứng · rủi ro · bước kế tiếp.
