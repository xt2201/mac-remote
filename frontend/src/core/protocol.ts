/** Protocol v1 constants, DTOs, WebSocket message contracts, and error translation. */

export const PROTOCOL_VERSION = 1;

export type ModKey = "cmd" | "ctrl" | "opt" | "shift";
export const VALID_MODS: readonly ModKey[] = ["cmd", "ctrl", "opt", "shift"];

export type MouseButton = "left" | "right";
export type ViewMode = "screen" | "trackpad" | "type";
export type SplitMode = "balanced" | "screen" | "full";
export type ScreenTouchMode = "direct" | "trackpad";
export type KeyboardMode = "compose" | "live";
export type GestureFingerPref = "auto" | "3" | "4";
export type TransportPref = "auto" | "webrtc" | "jpeg";
export type QualityPreset = "auto" | "sharp" | "smooth" | "low";
export type ThemePref = "dark" | "light" | "system";
export type CmdFilter = "all" | "apps" | "media" | "gestures" | "combos" | "fkeys";

export type ConnState =
  | "disconnected"
  | "connecting"
  | "online"
  | "reconnecting"
  | "auth_required"
  | "protocol_mismatch";

export type StreamState = "idle" | "connecting" | "webrtc" | "jpeg" | "reconnecting" | "error";

export interface BatteryInfo {
  percent: number | null;
  charging: boolean;
  ac_power?: boolean;
}

export interface DisplayInfo {
  id: number;
  name: string;
  width: number;
  height: number;
  primary?: boolean;
  can_dim?: boolean;
}

export interface ShortcutItem {
  id: string;
  label: string;
  icon?: string;
  group?: string;
}

export interface TrackpadProfile {
  natural_scroll?: boolean;
  tap_to_click?: boolean;
  right_click?: boolean;
  two_finger_right_click?: boolean;
  momentum_scroll?: boolean;
  three_finger_drag?: boolean;
  gesture_finger_count?: number;
  macos_major_version?: number;
  launchpad_label?: string;
  gesture_map?: Record<string, string>;
}

export interface FeatureFlags {
  unlock?: boolean;
  privacy_dim?: boolean;
  keep_quiet?: boolean;
  audio?: boolean;
  watch?: boolean;
}

export interface StatusResponse {
  ok: boolean;
  version?: string;
  protocol?: number;
  hostname?: string;
  keep_awake?: boolean;
  accessibility_granted?: boolean;
  screen_recording_granted?: boolean;
  screen_locked?: boolean;
  privacy_dim_active?: boolean;
  mute_mac_active?: boolean;
  battery?: BatteryInfo | null;
  mac_address?: string | null;
  streaming_clients?: number;
  features?: FeatureFlags;
}

export type ControlMessage =
  | { t: "auth"; token: string; protocol: number; display_id?: number; quality?: string; show_cursor?: boolean; frame_hdr?: boolean }
  | { t: "move"; dx: number; dy: number; c?: number; seq?: number; display_id?: number; _reliable?: boolean }
  | { t: "move_abs"; nx: number; ny: number; display_id?: number; c?: number; seq?: number }
  | { t: "click"; btn: MouseButton; count: number; mods?: ModKey[] }
  | { t: "down"; btn: MouseButton; mods?: ModKey[] }
  | { t: "up"; btn: MouseButton; mods?: ModKey[] }
  | { t: "scroll"; dx: number; dy: number; c?: number; seq?: number; display_id?: number; _reliable?: boolean }
  | { t: "gesture"; name: string }
  | { t: "key"; key: string; mods?: ModKey[] }
  | { t: "keyframe" }
  | { t: "text"; value: string; enter: boolean; backspaces?: number; direct?: boolean }
  | { t: "ack"; seq: number }
  | { t: "ping"; c?: number };

export interface ServerMessage {
  t: string;
  protocol?: number;
  code?: string;
  message?: string;
  nx?: number;
  ny?: number;
  w?: number;
  h?: number;
  cg_ms?: number;
  seq?: number;
  src?: string;
  id?: string;
  png_b64?: string;
  hot_x?: number;
  hot_y?: number;
  ibeam?: boolean;
  is_ibeam?: boolean;
  shape?: string;
  focused?: boolean;
  is_text?: boolean;
  secure?: boolean;
  locked?: boolean;
  initial?: boolean;
  c?: number;
  tailscale_path?: string;
  jpeg_dropped?: number;
  helper?: {
    cap_fps?: number;
    jpeg_enc_ms?: number;
    jpeg_width?: number;
    jpeg_height?: number;
    h264_enc_ms?: number;
  };
  [key: string]: unknown;
}

export const CONN_LABELS: Record<ConnState, string> = {
  disconnected: "Chưa kết nối",
  connecting: "Đang kết nối…",
  online: "Đã kết nối",
  reconnecting: "Đang kết nối lại…",
  auth_required: "Cần ghép nối",
  protocol_mismatch: "Cần tải lại ứng dụng",
};

export const STREAM_LABELS: Record<StreamState, string> = {
  idle: "Đang chờ",
  connecting: "Đang mở luồng…",
  webrtc: "WebRTC H.264",
  jpeg: "Chế độ tương thích",
  reconnecting: "Đang nối lại…",
  error: "Lỗi luồng",
};

export const OFFLINE_REASONS: Record<Exclude<ConnState, "online">, string> = {
  disconnected: "Chưa kết nối tới Mac",
  connecting: "Đang thiết lập kết nối tới Mac…",
  reconnecting: "Đang mất kết nối — đang thử lại…",
  auth_required: "Cần mã ghép nối hoặc token",
  protocol_mismatch: "Phiên bản ứng dụng không khớp — hãy tải lại",
};

export const GESTURE_LABELS: Record<string, string> = {
  mission_control: "Mission Control",
  app_expose: "App Exposé",
  space_left: "Space ←",
  space_right: "Space →",
  show_desktop: "Màn hình nền",
  launchpad: "Ứng dụng",
  lookup: "Tra cứu",
  nav_back: "Quay lại",
  nav_forward: "Đi tới",
  zoom_in: "Phóng to",
  zoom_out: "Thu nhỏ",
  drag_start: "Kéo thả",
  drag_end: "Thả",
  right_click: "Chuột phải",
};

const ERROR_TRANSLATIONS: ReadonlyArray<[RegExp, string]> = [
  [/screen is not verified locked/i, "Màn hình Mac chưa được xác nhận đang khóa"],
  [/invalid token|unauthorized/i, "Mã ghép nối không hợp lệ"],
  [/rate limited|too many failed auth attempts/i, "Quá nhiều lần thử, vui lòng đợi một lát"],
  [/too many unlock attempts/i, "Quá nhiều lần thử mở khóa, vui lòng đợi một lát"],
  [/unlock (is disabled|feature disabled)/i, "Tính năng mở khóa đang tắt trên Mac"],
  [/display not found/i, "Không tìm thấy màn hình"],
  [/shortcut not in whitelist/i, "Phím tắt không nằm trong danh sách cho phép"],
  [/unsupported power action/i, "Thao tác nguồn không được hỗ trợ"],
  [/webrtc unavailable/i, "WebRTC hiện không khả dụng trên Mac"],
  [/no screen recording permission/i, "Mac chưa cấp quyền Ghi màn hình (Screen Recording)"],
  [/invalid gesture/i, "Cử chỉ không hợp lệ"],
  [/auth timeout/i, "Hết thời gian xác thực — đang thử lại"],
  [/protocol mismatch/i, "Phiên bản ứng dụng không khớp — hãy tải lại trang"],
];

export function translateServerError(msg: unknown): string {
  const raw = String(msg ?? "").trim();
  if (!raw) return "Đã xảy ra lỗi không xác định";
  for (const [pattern, vi] of ERROR_TRANSLATIONS) {
    if (pattern.test(raw)) return vi;
  }
  return raw;
}
