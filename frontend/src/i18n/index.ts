/** Zero-dependency, type-safe EN/VI localization helper for MacRemote PWA. */

import { useCallback } from "react";
import { useAppState } from "../state/AppContext";
import { en } from "./en";
import { vi, type I18nKey } from "./vi";

export type LocalePref = "auto" | "vi" | "en";
export type ResolvedLocale = "vi" | "en";

const DICTS: Record<ResolvedLocale, Record<I18nKey, string>> = { vi, en };

export function resolveLocale(pref: LocalePref): ResolvedLocale {
  if (pref === "vi" || pref === "en") return pref;
  if (typeof navigator !== "undefined") {
    const lang = (navigator.language || "").toLowerCase();
    if (lang.startsWith("en")) return "en";
    if (lang.startsWith("vi")) return "vi";
  }
  // Keep Vietnamese default in headless/CI environments matching existing UX microcopy tests.
  return "vi";
}

export function translate(
  locale: ResolvedLocale,
  key: I18nKey,
  params?: Record<string, string | number>,
): string {
  const dict = DICTS[locale];
  let out = dict[key] ?? vi[key];
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      out = out.replace(`{${k}}`, String(v));
    }
  }
  return out;
}

export function useI18n() {
  const { locale: pref } = useAppState();
  const locale = resolveLocale(pref);
  const t = useCallback(
    (key: I18nKey, params?: Record<string, string | number>) => translate(locale, key, params),
    [locale],
  );
  return { locale, pref, t };
}

export type { I18nKey };
