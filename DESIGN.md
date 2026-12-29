# DESIGN.md — MacRemote Design System

> **Diện mạo:** Obsidian & Luminous Glass (chuẩn shadcn/ui token, giữ nguyên file xuất trong `frontend/src/styles/theme/theme.css`).
> **Hành vi:** Apple Human Interface Guidelines & Craft (thao tác trực tiếp bám tay, signifier trung thực, optical sizing, safe area, vùng chạm `≥ 44×44px`, Dynamic Type `rem`, Reduce Motion).
> **Stack:** React 19 + TypeScript (`strict: true`) + Vite + Tailwind CSS v4 trong `frontend/` (build ra `web/` không cần Node.js cho end-user), 0 CDN ngoài.

## 1. Kiến trúc CSS & Token

| Lớp | File | Vai trò |
| --- | --- | --- |
| 1. Theme | `frontend/src/styles/theme/theme.css` | CSS biến màu (`:root` sáng, `.dark` tối). **Không sửa tay.** |
| 2. Token app | `frontend/src/styles/theme/tokens.css` | Derived radii, spacing 4pt, typography Dynamic Type (`rem`), motion (`--motion-press`, `--motion-state`, `--motion-sheet`), safe-area, semantic app tokens (`--stage`, `--glass`, `--success`, `--warning`, `--primary-text`, `--surface-rim`). |
| 3. Tailwind & Base | `frontend/src/styles/app.css` | `@theme inline` mapping sang Tailwind v4 utilities, `@layer base`, và rule `prefers-reduced-motion: reduce`. |
| 4. Craft & Geometry | `frontend/src/styles/glass.css` | Các hình học phức tạp (concave-notch SVG mask cho Sheet, micro-dot trackpad mask, spring keyframes, media queries portrait/landscape/wide-landscape). |

## 2. Quy tắc bảo mật theme & tương phản
- Chạy `scripts/check_theme.py` trong `./scripts/check.sh` và CI để đảm bảo:
  - Chữ trên nền: **≥ 4.5:1** ở cả Light và Dark.
  - Viền control / icon: **≥ 3.0:1** ở cả Light và Dark.
- `applyDocumentTheme()` gắn class `.dark` và thuộc tính `data-theme`, đồng thời đọc `--background` để cập nhật `<meta name="theme-color">`.
- Cấm màu viết cứng (`#hex`, `rgb()`, `rgba()`, `hsl()`, `oklch()`) ngoài `frontend/src/styles/theme/` (CI chặn cứng ở bước 6 của `scripts/check.sh`).

## 3. Optical Sizing & Vật lý tương tác
- **Hit-target vs Optical size:** Mọi nút tương tác giữ vùng chạm `≥ 44×44px` nhưng cho phép kích thước thị giác gọn hơn (ví dụ `.hud-pill-btn` vùng chạm `≥ 44×44px` bọc `.hud-pill-face` cao đồng nhất `32px` cho `#stream-badge`, `#btn-hud-touch-mode`, `#btn-zoom-reset`; `.kb-input-action` tròn `36×36px` bên trong pill `44px` với `::after { inset: -4px; }`).
- **Khoá outer page zoom:** Giữ `maximum-scale=1.0, user-scalable=no` trong `frontend/index.html` vì MacRemote là ứng dụng remote desktop có pinch-zoom riêng trên vùng ảnh Mac; ngăn iOS Safari/PWA tự phóng nhẹ khung điều khiển ngoài gây cắt mép phải.
- **Sheet physics (`Sheet.tsx`):** Dùng `PointerEvents` trên cả `.ui-sheet-cap` và `.ui-sheet-header`, hỗ trợ kéo 1:1 (`.is-dragging { transition: none !important; }`), kháng lực rubber-band khi kéo quá `full`, và tự reset `detent` về `initialDetent` khi mở lại.
- **Signifier trung thực:** Giữ `.ui-row-trail` với `ChevronRight` cho các hàng mở trang con; các hàng thực thi hành động tức thì dùng nhãn/icon hành động trực tiếp (`Chạy ngay`, `Xác nhận`, `ArrowUpRight`).
- **Wide-landscape responsive:** Điều kiện landscape phone dùng `@media (orientation: landscape) and (max-width: 899px), (orientation: landscape) and (max-height: 519px)` để iPad/desktop (`≥ 900×520`) giữ nguyên `TopBar` và không bị dư `padding-right`.

## 4. Thang giá trị

| Hạng mục | Giá trị |
| --- | --- |
| Chữ (`rem`, Dynamic Type) | Display `1.75rem` · Title `1.25rem` · Body `1.0625rem` · Callout `0.9375rem` · Footnote `0.8125rem` · Caption `0.6875rem` |
| Khoảng cách (lưới 4pt) | `4 · 8 · 12 · 16 · 24 · 32px` |
| Bo góc | `--radius-sm`, `--radius-md`, `--radius-lg`, `--radius-sheet: 28px`, `--radius-full: 9999px` |
| Chuyển động | `150ms` nhấn · `220ms` đổi trạng thái · `300ms` sheet · `180ms` subpage transition (tắt khi `prefers-reduced-motion: reduce`) |
| Vùng chạm tối thiểu | `44×44px` (thực tế hoặc mở rộng bằng hit-area vô hình) |

## 5. Iconography
- Toàn bộ icon sử dụng **Lucide React** với `strokeWidth={1.55}` (chevron / UI nhỏ `1.7–1.8`), đảm bảo đồng nhất quang học trên nền Obsidian & Light.

## 6. v1.0.0 Native macOS & Song ngữ EN/VI
- **Native macOS (`macos/MacRemoteApp/`):** SwiftUI thuần (`@Observable`, `NavigationSplitView`, `.ultraThinMaterial`, SF Symbols) biên dịch 1 lệnh `swiftc -O -target arm64-apple-macosx14.0`; `MenuBarPopoverView` rộng `320pt` (3 tầng) + `CompanionWindowController` 2 cột (`DashboardView`, `ShortcutsStudioView`, `DevicesSecurityView`, `MacSettingsView`).
- **Song ngữ EN/VI:** Cả Mac app (`L10n.swift`) và iPhone PWA (`frontend/src/i18n/{vi,en,index}.ts`) hỗ trợ `Hệ thống / Tiếng Việt / English` đổi tức thì không cần reload.
