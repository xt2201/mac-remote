# DESIGN.md — MacRemote Apple HIG Design System

> Nguồn chuẩn: [Apple Human Interface Guidelines (iOS 18)](https://developer.apple.com/design/human-interface-guidelines/).
> Stack: Vanilla ES Modules + CSS thuần, 0 build step, 0 CDN ngoài.

## 1. Triết lý
1. **Deference (Nhường sân khấu cho Mac):** Ở chế độ Màn hình, nền sân khấu luôn là đen OLED `#000000` để phần khung Mac hòa liền với viền iPhone. Chrome điều khiển mảnh, đặt thành Floating Glass Pill thay vì thanh hộp đặc chắn ngang video.
2. **Clarity (Tinh gọn & số liệu rõ ràng):** Chỉ 1 cụm pin, 1 nút mở nhanh bàn phím mỗi chế độ, tên máy bỏ hậu tố `.local` thô trên header. Dùng `font-variant-numeric: tabular-nums` cho pin, độ nhạy và thông số luồng.
3. **Depth (Phân lớp vật liệu, không "box soup"):** Phân tách tầng bằng độ sáng bề mặt (`#000000 → #1C1C1E → #2C2C2E` ở Dark, `#F2F2F7 → #FFFFFF` ở Light), hairline `0.5px`, và kính mờ `saturate(180%) blur(20px)`. Tránh đóng viền `1px` dày quanh mọi phần tử con.

## 2. Semantic Color Tokens (`web/style.css`)

| Token | OLED Dark (mặc định) | Light | Vai trò |
| --- | --- | --- | --- |
| `--bg-canvas` | `#000000` | `#f2f2f7` | Nền gốc app shell |
| `--bg-stage` | `#000000` | `#000000` | Sân khấu video Mac (luôn cinema-black) |
| `--surface-primary` | `#1c1c1e` | `#ffffff` | Grouped list / sheet / card |
| `--surface-secondary` | `#2c2c2e` | `#e5e5ea` | Control nổi cấp 2 / input |
| `--surface-tertiary` | `#3a3a3c` | `#d1d1d6` | Trạng thái nhấn cấp 3 |
| `--material-bar` | `rgba(22, 22, 24, 0.78)` | `rgba(249, 249, 251, 0.84)` | Topbar / Tabbar mờ kính |
| `--material-hud` | `rgba(28, 28, 30, 0.76)` | `rgba(28, 28, 30, 0.76)` | Floating HUD trên video |
| `--separator` | `rgba(84, 84, 88, 0.48)` | `rgba(60, 60, 67, 0.22)` | Đường chia hairline `0.5px` |
| `--label-primary` | `#ffffff` | `#000000` | Văn bản chính |
| `--label-secondary` | `#aeaeb2` | `#545458` | Nhãn phụ (WCAG AA `≥ 5.3:1`) |
| `--label-tertiary` | `#98989f` | `#636366` | Gợi ý / placeholder (WCAG AA `≥ 4.6:1`) |
| `--tint` | `#0a84ff` | `#007aff` | Màu nhấn tương tác duy nhất |
| `--system-green` | `#30d158` | `#248a3d` | Online / Switch Bật |
| `--system-orange` | `#ff9f0a` | `#c93400` | Cảnh báo / Đang nối lại |
| `--system-red` | `#ff453a` | `#d70015` | Lỗi / Hành động nguy hiểm |

## 3. Typography & Spacing
- Font: `-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", system-ui, sans-serif`.
- Scale cố định iOS: `11px` Caption 2 · `12px` Caption 1 · `13px` Footnote · `15px` Subheadline · `17px` Body/Headline · `20px` Title 3.
- Vùng chạm tối thiểu: **`44×44px`** trên mọi nút, select, switch, chip.
- Bán kính góc bo lồng nhau: outer sheet `20px`, grouped card `12px`, control `10px`, chip/HUD `999px`.

## 4. Iconography
- Tất cả icon SVG inline (`web/modules/icons.js`): `viewBox="0 0 24 24"`, `stroke-width="1.75"`, `stroke-linecap="round"`, `stroke-linejoin="round"`. Không pha trộn emoji làm icon điều hướng.

## 5. Motion & Accessibility
- Chuyển trạng thái nhanh `150–220ms cubic-bezier(0.2, 0.8, 0.2, 1)`.
- Phản hồi nhấn vật lý `:active { transform: scale(0.97); }`.
- Tôn trọng `@media (prefers-reduced-motion: reduce)`.
- Không áp `backdrop-filter` đè liên tục lên toàn khung `<video>` để bảo toàn FPS trên iPhone.
