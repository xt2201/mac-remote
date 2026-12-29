/** Theme resolution and DOM sync helpers. */

import type { ThemePref } from "./protocol";

export function resolveEffectiveTheme(pref: ThemePref): "dark" | "light" {
  if (pref === "light" || pref === "dark") return pref;
  if (typeof window !== "undefined" && typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
  }
  return "dark";
}

function cssColorToHex(raw: string): string {
  const val = raw.trim();
  if (/^#[0-9a-f]{6}$/i.test(val)) return val.toLowerCase();
  if (typeof document === "undefined") return "";
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d");
    if (!ctx) return "";
    ctx.fillStyle = val;
    ctx.fillRect(0, 0, 1, 1);
    const data = ctx.getImageData(0, 0, 1, 1).data;
    const r = data[0] ?? 0;
    const g = data[1] ?? 0;
    const b = data[2] ?? 0;
    return `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
  } catch (err) {
    console.warn("[theme] Color conversion failed:", (err as Error)?.name ?? "unknown");
    return "";
  }
}

export function applyDocumentTheme(pref: ThemePref): "dark" | "light" {
  const resolved = resolveEffectiveTheme(pref);
  if (typeof document !== "undefined") {
    const root = document.documentElement;
    root.classList.toggle("dark", resolved === "dark");
    root.setAttribute("data-theme", resolved);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta && typeof getComputedStyle === "function") {
      const bg = getComputedStyle(root).getPropertyValue("--background").trim();
      const hex = cssColorToHex(bg);
      if (hex) meta.setAttribute("content", hex);
    }
  }
  return resolved;
}
