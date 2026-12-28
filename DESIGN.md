# DESIGN.md — MacRemote Design System

> **Diện mạo:** [tweakcn Concept 3](https://tweakcn.com/r/themes/cmxy26yde000104l8h5yt9321) (chuẩn shadcn/ui token, giữ nguyên file xuất trong `web/theme/theme.css`).
> **Hành vi:** Apple Human Interface Guidelines (bố cục một tay, cử chỉ, safe area, vùng chạm `≥ 44×44pt`, Dynamic Type `rem`, Reduce Motion).
> **Stack:** Vanilla ES Modules + CSS thuần 4 lớp, 0 build step, 0 CDN ngoài.

## 1. Kiến trúc CSS 4 lớp

| Lớp | File | Vai trò |
| --- | --- | --- |
| 1. Theme | `web/theme/theme.css` | CSS biến màu xuất nguyên bản từ tweakcn Concept 3 (`:root` sáng, `.dark` tối). **Không sửa tay.** |
| 2. Token app | `web/theme/tokens.css` | Derived radii (`--radius-sm/md/lg/sheet/full`), spacing 4pt, typography Dynamic Type (`rem`), motion, safe-area, semantic app tokens (`--stage`, `--glass`, `--success`, `--warning`, `--primary-text`), và điều chỉnh tương phản WCAG AA. |
| 3. Component | `web/components/*.css` | Mỗi component một định nghĩa duy nhất (Button, IconButton, Key, Switch, ToggleGroup, FilterChip, QualityPicker, ListRow, Drawer, AlertDialog, Input, InputOTP, Toast, Badge, Dock, CircleButton, StatTile, TickRuler, SheetHeader, GestureGrid). |
| 4. Màn hình | `web/screens/*.css` | Chỉ bố cục, **không đặt màu viết cứng** (kiểm tự động bởi `scripts/check.sh`). |

## 2. Quy tắc đồng bộ theme & tương phản
- Chạy `scripts/check_theme.py` trong `./scripts/check.sh` và CI để đảm bảo:
  - Chữ trên nền: **≥ 4.5:1** ở cả Light và Dark.
  - Viền control / icon: **≥ 3.0:1** ở cả Light và Dark.
- `applyTheme()` gắn cả class `.dark` (cho `theme.css`) và thuộc tính `data-theme`, đồng thời đọc giá trị thực tế `--background` để cập nhật `<meta name="theme-color">`.
- Mặc định theme là `system` (theo `prefers-color-scheme`).
- Cấm màu viết cứng (`#hex`, `rgb()`, `rgba()`, `hsl()`, `oklch()`) trong `web/` ngoài `web/theme/`.

## 3. Thang giá trị

| Hạng mục | Giá trị |
| --- | --- |
| Chữ (`rem`, Dynamic Type) | Display `1.75rem` · Title `1.25rem` · Body `1.0625rem` · Callout `0.9375rem` · Footnote `0.8125rem` · Caption `0.6875rem` |
| Khoảng cách (lưới 4pt) | `4 · 8 · 12 · 16 · 24 · 32px` |
| Bo góc | `--radius-sm`, `--radius-md`, `--radius-lg`, `--radius-sheet: 24px`, `--radius-full: 9999px` |
| Chuyển động | `150ms` nhấn · `220ms` đổi trạng thái · `300ms` sheet (tắt khi bật `prefers-reduced-motion: reduce`) |
| Vùng chạm tối thiểu | `44×44px` trên mọi control tương tác |

## 4. Iconography
- Toàn bộ icon SVG inline tập trung trong `web/modules/icons.js`: `viewBox="0 0 24 24"`, `stroke-width="1.75"`, `stroke-linecap="round"`, `stroke-linejoin="round"`.
