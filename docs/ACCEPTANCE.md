# Nghiệm thu

Ghi kèm: phiên bản, đời Mac + macOS, đời iPhone + iOS, ngày.

## Tự động (dry-run)
- [ ] `GET /health` → 200; `/api/*` thiếu token → 401.
- [ ] `/ws`, `/ws/screen`: không gửi auth trong 3 giây hoặc sai token → đóng 1008; sai `Origin` → từ chối.
- [ ] Shortcut ngoài whitelist → 400/404.
- [ ] `ping` → `pong`; gesture không hợp lệ bị từ chối.
- [ ] Log sau toàn bộ test không chứa token, password, text, SDP.
- [ ] Schema đúng cho `/api/status`, `/api/trackpad-profile`, `/api/displays`.
- [ ] `node --check`, JSON hợp lệ, `swiftc` build được.

## Trên thiết bị thật
- [ ] Ghép nối được trong PWA đã cài lên Home Screen (không chỉ trong Safari).
- [ ] 1 ngón: di chuyển, tap, double-tap, giữ-kéo.
- [ ] 2 ngón: chuột phải, cuộn đúng chiều theo Mac, quán tính, zoom, back/forward.
- [ ] 3/4 ngón: Spaces, Mission Control, App Exposé, Look Up, Three-Finger Drag.
- [ ] Gõ tiếng Việt Telex và dictation; clipboard cũ còn nguyên (kể cả khi clipboard là ảnh).
- [ ] Màn hình: đổi display, zoom/pan, chạm đúng toạ độ trên Retina và màn ngoài.
- [ ] 4G: tự giảm chất lượng, không treo hình; chặn WebRTC thì chuyển JPEG.
- [ ] Tắt Wi-Fi giữa chừng rồi bật lại: tự kết nối lại, không kẹt phím hay chuột đang giữ.
- [ ] Không còn client: capture dừng; idle CPU < 1%, RAM < 120 MB (đo bằng Activity Monitor).
- [ ] Reboot Mac: daemon tự chạy, quyền còn nguyên.
- [ ] Lock rồi Unlock từ iPhone (nếu S5 đạt).
- [ ] Widget, Siri, Apple Watch (nếu S7 đạt).
- [ ] Update lên bản mới, cố tình làm lỗi để thấy tự rollback.
