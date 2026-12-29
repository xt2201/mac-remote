/** Typed localStorage persistence and CacheStorage token backup (never logs secret values). */

export const TOKEN_CACHE_NAME = "macremote-auth-v1";
const TOKEN_CACHE_URL = "./.auth-token-store";

export type PersistedFieldSpec =
  | { key: string; type: "bool" }
  | { key: string; type: "number"; min?: number; max?: number }
  | { key: string; type: "string"; allowed?: readonly string[] }
  | { key: string; type: "string_array" };

export const PERSISTED_SPECS = {
  mode: { key: "mr_mode", type: "string", allowed: ["screen", "trackpad", "type"] },
  splitMode: { key: "mr_split", type: "string", allowed: ["balanced", "screen", "full"] },
  screenTouchMode: { key: "mr_screen_touch_mode", type: "string", allowed: ["direct", "trackpad"] },
  kbMode: { key: "mr_kb_mode", type: "string", allowed: ["compose", "live"] },
  naturalScroll: { key: "mr_natural_scroll", type: "bool" },
  autoKeyboard: { key: "mr_auto_keyboard", type: "bool" },
  sensitivity: { key: "mr_sensitivity", type: "number", min: 0.4, max: 4.0 },
  gestureFingers: { key: "mr_gesture_fingers", type: "string", allowed: ["auto", "3", "4"] },
  autoStream: { key: "mr_auto_stream", type: "bool" },
  pinnedShortcuts: { key: "mr_pinned_shortcuts", type: "string_array" },
  onboardingDone: { key: "mr_onboarding_done", type: "bool" },
  quality: { key: "mr_quality", type: "string" },
  transport: { key: "mr_transport", type: "string", allowed: ["auto", "webrtc", "jpeg"] },
  showMouseButtons: { key: "mr_show_mouse_buttons", type: "bool" },
  trackpadHintSeen: { key: "mr_trackpad_hint_seen", type: "bool" },
  theme: { key: "mr_theme", type: "string", allowed: ["dark", "light", "system"] },
  locale: { key: "mr_locale", type: "string", allowed: ["auto", "vi", "en"] },
  onboardedV1: { key: "mr_onboarded_v1", type: "bool" },
  token: { key: "macremote_token", type: "string" },
} as const satisfies Record<string, PersistedFieldSpec>;

export type PersistedKey = keyof typeof PERSISTED_SPECS;

function getStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch (err) {
    console.warn("[storage] localStorage unavailable:", (err as Error)?.name ?? "unknown");
    return null;
  }
}

export function readPersistedValue(spec: PersistedFieldSpec): unknown {
  const storage = getStorage();
  if (!storage) return undefined;
  try {
    const raw = storage.getItem(spec.key);
    if (raw === null || raw === undefined) return undefined;
    if (spec.type === "bool") {
      return raw === "1" || raw === "true";
    }
    if (spec.type === "number") {
      const n = Number(raw);
      if (!Number.isFinite(n)) return undefined;
      if (spec.min !== undefined && n < spec.min) return spec.min;
      if (spec.max !== undefined && n > spec.max) return spec.max;
      return n;
    }
    if (spec.type === "string_array") {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return undefined;
      return parsed.filter((item): item is string => typeof item === "string");
    }
    if (spec.allowed && !spec.allowed.includes(raw)) return undefined;
    return raw;
  } catch (err) {
    console.warn(`[storage] Failed reading ${spec.key}:`, (err as Error)?.name ?? "unknown");
    return undefined;
  }
}

export function writePersistedValue(spec: PersistedFieldSpec, value: unknown): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (value === null || value === undefined || (spec.key === "macremote_token" && value === "")) {
      storage.removeItem(spec.key);
      return;
    }
    if (spec.type === "bool") {
      storage.setItem(spec.key, value ? "1" : "0");
    } else if (spec.type === "number") {
      storage.setItem(spec.key, String(value));
    } else if (spec.type === "string_array") {
      storage.setItem(spec.key, JSON.stringify(Array.isArray(value) ? value : []));
    } else {
      storage.setItem(spec.key, String(value));
    }
  } catch (err) {
    console.warn(`[storage] Failed writing ${spec.key}:`, (err as Error)?.name ?? "unknown");
  }
}

export async function backupTokenToCache(token: string): Promise<void> {
  if (typeof caches === "undefined" || !caches) return;
  try {
    if (token) {
      const cache = await caches.open(TOKEN_CACHE_NAME);
      await cache.put(TOKEN_CACHE_URL, new Response(token, { headers: { "Content-Type": "text/plain" } }));
    } else {
      await caches.delete(TOKEN_CACHE_NAME);
    }
  } catch (err) {
    console.warn("[auth-cache] Backup failed:", (err as Error)?.name ?? "unknown");
  }
}

export async function restoreTokenFromCache(): Promise<string> {
  if (typeof caches === "undefined" || !caches) return "";
  try {
    const cache = await caches.open(TOKEN_CACHE_NAME);
    const hit = await cache.match(TOKEN_CACHE_URL);
    return hit ? (await hit.text()).trim() : "";
  } catch (err) {
    console.warn("[auth-cache] Restore failed:", (err as Error)?.name ?? "unknown");
    return "";
  }
}

export function clearTokenFromStorage(): void {
  writePersistedValue(PERSISTED_SPECS.token, "");
  void backupTokenToCache("");
}
