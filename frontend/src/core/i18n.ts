/** Minimal zero-dependency localization helper aligned with macOS L10n.swift. */

export type AppLocale = "vi" | "en";

const LOCALE_STORAGE_KEY = "mr_locale";

export function detectLocale(): AppLocale {
  try {
    const saved = typeof localStorage !== "undefined" ? localStorage.getItem(LOCALE_STORAGE_KEY) : null;
    if (saved === "vi" || saved === "en") return saved;
  } catch {
    // ignore storage errors
  }
  if (typeof navigator !== "undefined") {
    const lang = (navigator.language || "").toLowerCase();
    if (lang.startsWith("en")) return "en";
  }
  return "vi";
}

export function saveLocale(locale: AppLocale): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    }
  } catch {
    // ignore storage errors
  }
}

export function t(vi: string, en: string, locale: AppLocale = detectLocale()): string {
  return locale === "en" ? en : vi;
}
