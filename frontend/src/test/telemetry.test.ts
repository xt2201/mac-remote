import { describe, expect, it } from "vitest";
import {
  buildSparklinePath,
  computeBatteryNeedlePct,
  computeLatencyNeedlePct,
} from "../core/telemetry";

describe("core/telemetry", () => {
  it("maps battery percentage into [4, 96] and handles empty", () => {
    expect(computeBatteryNeedlePct(null)).toBeNull();
    expect(computeBatteryNeedlePct(0)).toBe(4);
    expect(computeBatteryNeedlePct(50)).toBe(50);
    expect(computeBatteryNeedlePct(100)).toBe(96);
  });

  it("maps latency logarithmically into [10, 92]", () => {
    expect(computeLatencyNeedlePct(0)).toBeNull();
    expect(computeLatencyNeedlePct(null)).toBeNull();
    const low = computeLatencyNeedlePct(12)!;
    const high = computeLatencyNeedlePct(220)!;
    expect(low).toBeGreaterThanOrEqual(10);
    expect(high).toBeLessThanOrEqual(92);
    expect(high).toBeGreaterThan(low);
  });

  it("builds valid SVG sparkline paths for 0, 1, and many samples", () => {
    expect(buildSparklinePath([], 320, 42).points).toHaveLength(0);
    expect(buildSparklinePath([24], 320, 42).highlights).toHaveLength(1);
    const multi = buildSparklinePath([40, 22, 35, 18, 28, 19, 25, 21, 30]);
    expect(multi.linePath).toContain("Q");
    expect(multi.areaPath).toContain("Z");
    expect(multi.highlights.length).toBeGreaterThanOrEqual(2);
  });
});
