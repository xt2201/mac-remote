import { describe, expect, it } from "vitest";
import {
  ZOOM_MAX,
  ZOOM_MIN,
  accelerate,
  clamp01,
  computeContainedBox,
  computeFitScale,
  mapScreenCoords,
  rubberBandScale,
} from "../core/math";

describe("core/math", () => {
  it("clamps values into [0, 1]", () => {
    expect(clamp01(-0.5)).toBe(0);
    expect(clamp01(0.42)).toBe(0.42);
    expect(clamp01(1.9)).toBe(1);
  });

  it("accelerates pointer movement monotonically and zeroes tiny jitter", () => {
    expect(accelerate({ dx: 0.001, dy: 0 }, 1.5)).toEqual({ dx: 0, dy: 0 });
    const slow = accelerate({ dx: 2, dy: 0 }, 1.0);
    const fast = accelerate({ dx: 20, dy: 0 }, 1.0);
    expect(fast.dx / 20).toBeGreaterThan(slow.dx / 2);
  });

  it("computes letterboxed contained box accurately", () => {
    const landscapeInSquare = computeContainedBox(400, 400, 1600, 800);
    expect(landscapeInSquare).toEqual({ drawW: 400, drawH: 200, offX: 0, offY: 100 });
    const portraitInWide = computeContainedBox(800, 400, 400, 800);
    expect(portraitInWide).toEqual({ drawW: 200, drawH: 400, offX: 300, offY: 0 });
    expect(computeContainedBox(0, 400, 800, 600)).toBeNull();
  });

  it("maps screen coordinates relative to letterboxed image rect", () => {
    const box = { drawW: 400, drawH: 200, offX: 0, offY: 100, left: 0, top: 0 };
    expect(mapScreenCoords(200, 200, box)).toEqual({ nx: 0.5, ny: 0.5 });
    expect(mapScreenCoords(-10, 50, box)).toEqual({ nx: 0, ny: 0 });
    expect(mapScreenCoords(500, 400, box)).toEqual({ nx: 1, ny: 1 });
  });

  it("computes fit scale and rubber-band bounds", () => {
    expect(computeFitScale(390, 520, 390, 260, "balanced")).toBe(ZOOM_MIN);
    expect(computeFitScale(390, 520, 390, 260, "screen")).toBeCloseTo(2);
    expect(computeFitScale(800, 400, 600, 400, "screen")).toBe(ZOOM_MIN);
    expect(rubberBandScale(0.5)).toBeGreaterThan(0.8);
    expect(rubberBandScale(0.5)).toBeLessThan(ZOOM_MIN);
    expect(rubberBandScale(9)).toBeGreaterThan(ZOOM_MAX);
    expect(rubberBandScale(9)).toBeLessThan(7);
  });
});
