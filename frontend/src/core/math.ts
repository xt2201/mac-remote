/** Pure geometry, pointer acceleration, and zoom physics helpers. Zero DOM dependencies. */

import type { SplitMode } from "./protocol";

export const ZOOM_MIN = 1;
export const ZOOM_MAX = 6;

export interface Point2D {
  x: number;
  y: number;
}

export interface Delta2D {
  dx: number;
  dy: number;
}

export interface ContainedBox {
  drawW: number;
  drawH: number;
  offX: number;
  offY: number;
}

export interface ScreenBoxInput {
  drawW?: number;
  drawH?: number;
  width?: number;
  height?: number;
  imgLeft?: number;
  imgTop?: number;
  left?: number;
  top?: number;
  offX?: number;
  offY?: number;
}

export function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

export function clampRange(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function accelerate(delta: Delta2D, sensitivity: number): Delta2D {
  const mag = Math.hypot(delta.dx, delta.dy);
  if (mag < 0.01) return { dx: 0, dy: 0 };
  const gain = sensitivity * (0.85 + Math.min(2.4, Math.pow(mag, 0.55) * 0.28));
  return { dx: delta.dx * gain, dy: delta.dy * gain };
}

export function avgPoint(points: ReadonlyArray<{ clientX: number; clientY: number }>): Point2D {
  if (points.length === 0) return { x: 0, y: 0 };
  let x = 0;
  let y = 0;
  for (const pt of points) {
    x += pt.clientX;
    y += pt.clientY;
  }
  return { x: x / points.length, y: y / points.length };
}

export function avgSpread(
  points: ReadonlyArray<{ clientX: number; clientY: number }>,
  center: Point2D,
): number {
  if (points.length === 0) return 0;
  let sum = 0;
  for (const pt of points) {
    sum += Math.hypot(pt.clientX - center.x, pt.clientY - center.y);
  }
  return sum / points.length;
}

export function mapScreenCoords(
  clientX: number,
  clientY: number,
  box: ScreenBoxInput | null,
): { nx: number; ny: number } | null {
  if (!box) return null;
  const drawW = box.drawW ?? box.width ?? 0;
  const drawH = box.drawH ?? box.height ?? 0;
  const left = box.imgLeft ?? (box.left ?? 0) + (box.offX ?? 0);
  const top = box.imgTop ?? (box.top ?? 0) + (box.offY ?? 0);
  if (drawW <= 0 || drawH <= 0) return null;
  return {
    nx: clamp01((clientX - left) / drawW),
    ny: clamp01((clientY - top) / drawH),
  };
}

export function computeContainedBox(
  boxW: number,
  boxH: number,
  natW: number,
  natH: number,
): ContainedBox | null {
  if (boxW <= 0 || boxH <= 0 || natW <= 0 || natH <= 0) return null;
  const imgAspect = natW / natH;
  const boxAspect = boxW / Math.max(1, boxH);
  if (imgAspect > boxAspect) {
    const drawW = boxW;
    const drawH = boxW / imgAspect;
    return { drawW, drawH, offX: 0, offY: (boxH - drawH) / 2 };
  }
  const drawH = boxH;
  const drawW = boxH * imgAspect;
  return { drawW, drawH, offX: (boxW - drawW) / 2, offY: 0 };
}

export function computeFitScale(
  stageW: number,
  stageH: number,
  drawW: number,
  drawH: number,
  splitMode: SplitMode = "screen",
): number {
  if (splitMode === "balanced" || stageW <= 0 || stageH <= 0 || drawW <= 0 || drawH <= 0) {
    return ZOOM_MIN;
  }
  if (stageW > stageH) return ZOOM_MIN;
  const fillH = stageH / Math.max(1, drawH);
  if (fillH <= 1.04) return ZOOM_MIN;
  return clampRange(fillH, ZOOM_MIN, ZOOM_MAX);
}

export function rubberBandScale(
  rawScale: number,
  min: number = ZOOM_MIN,
  max: number = ZOOM_MAX,
): number {
  if (rawScale < min) {
    const overshoot = min - rawScale;
    return min - Math.min(0.18, overshoot * 0.35);
  }
  if (rawScale > max) {
    const overshoot = rawScale - max;
    return max + Math.min(0.8, overshoot * 0.25);
  }
  return rawScale;
}
