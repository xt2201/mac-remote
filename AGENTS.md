# AGENTS.md — MacRemote

PWA điều khiển Mac từ iPhone qua Tailscale. Daemon Python (FastAPI) + Swift capture helper + React 19 / TypeScript / Vite / Tailwind CSS v4 (`frontend/` build ra `web/`, `web/` nằm trong `.gitignore`).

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
| Kiểm tra toàn diện (gate) | `./scripts/check.sh` |
| Test (không đụng máy thật) | `MACREMOTE_DRY_RUN=1 .venv/bin/pytest -q` |
| Lint | `.venv/bin/ruff check . && .venv/bin/ruff format --check .` |
| Frontend check & build | `cd frontend && npm run typecheck && npm run lint && npm test && npm run build` |
| Build helper | `swiftc -O daemon/capture_helper.swift -o build/macremote-capture` |
| Deploy lại lên Mac | `./scripts/deploy.sh` |
| Chẩn đoán | `./scripts/doctor.sh` |
| Test E2E trực quan | `MACREMOTE_DRY_RUN=1 .venv/bin/pytest tests/e2e/test_ux_matrix.py -v` |
| Chụp ảnh trực quan UI | `.venv/bin/python scripts/ui_snapshots.py` (xuất `build/snapshots/*.png`) |

## Cách làm việc
- Làm theo lát cắt dọc trong PLAN.md; mỗi lát chạy được từ iPhone tới Mac.
- Việc lớn: viết kế hoạch ngắn (file sẽ sửa, rủi ro, cách kiểm) rồi mới code.
- Tra tài liệu chính thức hoặc đọc source đã cài trước khi dùng API của aiortc, pyobjc, ScreenCaptureKit, Tailscale. Không đoán tên hàm, flag, tên package.
- Sửa bug: viết test tái hiện lỗi (TDD/regression test) trước, rồi mới sửa.
- Mỗi lát/tác vụ một nhánh riêng (`feat/...`, `fix/...`, `chore/...`, `docs/...`) tách từ `main` mới nhất; commit nhỏ, rõ ràng theo Conventional Commits.

## Quy trình Git & Merge Gate (chuẩn Senior Dev)
1. **1 tác vụ = 1 nhánh (chống phình nhánh):** Luôn `git checkout main && git pull --ff-only origin main` rồi tạo nhánh `feat/...`, `fix/...`, `chore/...`, hoặc `docs/...`. **Cấm** commit trực tiếp lên `main`, **cấm** dùng `--no-verify` để bỏ qua `.githooks/`. Không cộng dồn tác vụ khác chủ đề vào cùng một nhánh; nếu cần làm việc mới, **phải khép kín nhánh hiện tại trước** (push → CI → merge → dọn nhánh).
2. **Kiểm tra trước khi push/merge (Pre-merge Gate):**
   - Chạy `./scripts/check.sh` (ruff lint + format, pytest dry-run, `node --check`, `bash -n`, JSON validate, `swiftc`, secret scan) — bắt buộc pass 100%.
   - Self-review toàn bộ diff (`git diff main...HEAD`): kiểm tra rò rỉ secret, edge cases, dead code, phạm vi thay đổi.
   - Nếu sửa code chạy thật (`daemon/`, `frontend/`, `web/`, `macos/`, `scripts/`): **bắt buộc** chạy `./scripts/deploy.sh` và `./scripts/doctor.sh` (đảm bảo `/health` 200).
   - **Bắt buộc** chạy test trực tiếp (E2E Playwright `MACREMOTE_DRY_RUN=1 .venv/bin/pytest tests/e2e/test_ux_matrix.py -v` và/hoặc kiểm chứng runtime trực tiếp). Nếu máy local thiếu dependency (vd: chưa cài `playwright`), ghi rõ và báo cáo/cài nếu được phép — không âm thầm bỏ qua.
   - Nếu sửa UI/UX (`frontend/`, `macos/`): **bắt buộc** chụp ảnh trực quan (`.venv/bin/python scripts/ui_snapshots.py` → `build/snapshots/*.png`, cả Light & Dark) và kiểm tra trực tiếp hình ảnh trước khi báo cáo "xong".
3. **Push & CI (bắt buộc trước khi merge hoặc kết thúc tác vụ):**
   - `git push -u origin <branch>`.
   - Đợi GitHub CI xanh cho đúng commit vừa push (nếu có `gh` CLI: tìm run theo `--commit "$(git rev-parse HEAD)"`, chờ xuất hiện rồi chạy `gh run watch "$RUN_ID" --exit-status`). Nếu CI đỏ, sửa trên nhánh rồi push lại.
4. **Rebase, Merge & Dọn nhánh:**
   - Đồng bộ `main` mới nhất và rebase nhánh: `git fetch origin main && git rebase origin/main` (chỉ dùng `--force-with-lease` lên nhánh feature nếu đã push trước khi rebase; **cấm tuyệt đối** force-push lên `main`). Chạy lại `./scripts/check.sh` sau rebase nếu có thay đổi.
   - Merge vào `main` giữ ranh giới feature rõ ràng: `git checkout main && git merge --no-ff <branch> -m "merge: <branch>"` rồi `git push origin main`.
   - Dọn nhánh sau khi merge: `git branch -d <branch>` và `git push origin --delete <branch>`.
   - Kiểm tra cuối cùng trước khi báo cáo "xong": `git status -sb && git branch -a` chỉ còn `main` sạch và đồng bộ với `origin/main` (trừ khi người dùng yêu cầu giữ nhánh hoặc đang bị chặn bởi lỗi CI/xác nhận).

## Definition of Done
- [ ] `./scripts/check.sh` và self-review diff đều pass; dán kết quả thật vào báo cáo.
- [ ] GitHub CI xanh trên nhánh trước khi merge vào `main` (nếu có `gh` CLI và repo có remote).
- [ ] Đã merge `--no-ff` vào `main`, push `origin/main`, xóa nhánh local & remote; không để nhánh rác hoặc nhánh phình nhiều chủ đề.
- [ ] **Deploy & test trực tiếp bắt buộc:** Nếu sửa `daemon/`, `frontend/`, `web/`, `macos/`, `scripts/` đã chạy `./scripts/deploy.sh` + `./scripts/doctor.sh` (`/health` 200), chạy test E2E trực tiếp, và chụp ảnh trực quan (`scripts/ui_snapshots.py`) cho mọi thay đổi UI/UX. Chưa chạy được thì ghi rõ `CHƯA KIỂM CHỨNG` kèm lý do, không ghi "xong".
- [ ] README (nếu đổi hành vi/CLI), CHANGELOG (mục Unreleased), PLAN.md đã cập nhật.
- [ ] Không có secret, `.env`, binary build trong git.

## Quy tắc bảo mật (không được vi phạm)
- Daemon chỉ bind `127.0.0.1`. Chỉ expose bằng `tailscale serve`; cấm `tailscale funnel`, cấm `0.0.0.0`.
- Token không bao giờ nằm trong URL path/query. WebSocket xác thực bằng message đầu tiên. QR dùng fragment `#token=`.
- Không log `text`, `password`, token, SDP. Test phải bắt log và khẳng định điều này.
- Kiểm tra `Origin` cho WebSocket; giới hạn tần suất khi sai token và khi unlock.
- Whitelist shortcut, `shell=False`, client chỉ gửi `id`.

## An toàn khi agent chạy trên Mac thật
- Test tự động luôn dùng `MACREMOTE_DRY_RUN=1`: không lock, sleep, gõ phím, di chuột, đổi âm lượng/độ sáng.
- **Được tự thực hiện** (khi đã đạt Pre-merge Gate): chạy `./scripts/deploy.sh`, `./scripts/doctor.sh`, Playwright E2E, `scripts/ui_snapshots.py`, tạo nhánh, commit, `git push` nhánh, `gh run watch`, `git rebase`, `git merge --no-ff` vào `main`, `git push origin main`, và xóa nhánh đã merge.
- **Hỏi người dùng trước khi:** chạy `sudo`, đổi `pmset`, cài/gỡ LaunchAgent, bật `tailscale serve`, `tccutil reset`, xóa file ngoài repo, force-push (cấm tuyệt đối trên `main`), tạo tag/release công khai.
- Không đọc, in, hay commit nội dung `daemon/.env`.

## Quy ước code
- Python 3.11+, type hints. Mọi lời gọi macOS native nằm sau một adapter để mock được.
- Hằng số (port, timeout, chất lượng) ở một module config.
- Giao thức WS/REST có version (`protocol: 1`); PWA cũ gặp daemon mới phải báo "cần tải lại".
- Web: React 19 + TypeScript (`strict: true`) + Vite + Tailwind CSS v4 trong `frontend/` (build ra `web/` không yêu cầu Node.js cho end-user), không CDN ngoài, không `innerHTML`, không hardcode màu ngoài `frontend/src/styles/theme/`.

## Báo cáo cuối phiên
Đã làm gì · đã kiểm bằng gì · cái gì chưa kiểm chứng · rủi ro · bước kế tiếp.
