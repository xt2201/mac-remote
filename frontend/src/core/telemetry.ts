/** Pure vernier ruler math and SVG sparkline geometry for Mac telemetry tiles. */

export interface SparklinePoint {
  x: number;
  y: number;
  value: number;
}

export interface SparklineResult {
  linePath: string;
  areaPath: string;
  points: SparklinePoint[];
  highlights: SparklinePoint[];
}

export function computeBatteryNeedlePct(percent: unknown): number | null {
  if (percent === null || percent === undefined || percent === "") return null;
  const n = Number(percent);
  if (!Number.isFinite(n)) return null;
  return Math.max(4, Math.min(96, Math.round(n * 10) / 10));
}

export function computeLatencyNeedlePct(rttMs: unknown): number | null {
  if (rttMs === null || rttMs === undefined || rttMs === "") return null;
  const n = Number(rttMs);
  if (!Number.isFinite(n) || n <= 0) return null;
  const ratio = Math.min(1, Math.log1p(n / 18) / Math.log1p(220 / 18));
  return Math.min(92, Math.max(10, Math.round(10 + 82 * ratio)));
}

export function buildSparklinePath(
  samples: ReadonlyArray<number> = [],
  width = 320,
  height = 42,
): SparklineResult {
  const clean = samples.map((v) => Number(v)).filter((v) => Number.isFinite(v) && v >= 0);
  const w = Math.max(1, Number(width) || 320);
  const h = Math.max(1, Number(height) || 42);
  const padTop = 7;
  const padBot = 7;
  const usableH = Math.max(1, h - padTop - padBot);

  if (clean.length === 0) {
    const midY = Math.round((h / 2) * 10) / 10;
    return {
      linePath: `M0 ${midY} L${w} ${midY}`,
      areaPath: `M0 ${midY} L${w} ${midY} L${w} ${h} L0 ${h} Z`,
      points: [],
      highlights: [],
    };
  }

  if (clean.length === 1) {
    const first = clean[0] ?? 0;
    const y = Math.round((h / 2) * 10) / 10;
    const pt: SparklinePoint = { x: Math.round((w / 2) * 10) / 10, y, value: first };
    return {
      linePath: `M0 ${y} L${w} ${y}`,
      areaPath: `M0 ${y} L${w} ${y} L${w} ${h} L0 ${h} Z`,
      points: [pt],
      highlights: [pt],
    };
  }

  const minVal = Math.min(...clean);
  const maxVal = Math.max(...clean);
  const span = Math.max(10, maxVal - minVal);
  const points: SparklinePoint[] = clean.map((value, idx) => {
    const x = Math.round((idx / (clean.length - 1)) * w * 10) / 10;
    const norm = (value - minVal) / span;
    const y = Math.round((padTop + norm * usableH) * 10) / 10;
    return { x, y, value };
  });

  const firstPt = points[0]!;
  let linePath = `M${firstPt.x} ${firstPt.y}`;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]!;
    const curr = points[i]!;
    const midX = Math.round(((prev.x + curr.x) / 2) * 10) / 10;
    const midY = Math.round(((prev.y + curr.y) / 2) * 10) / 10;
    linePath += ` Q${prev.x} ${prev.y} ${midX} ${midY}`;
  }
  const last = points[points.length - 1]!;
  linePath += ` T${last.x} ${last.y}`;
  const areaPath = `${linePath} L${w} ${h} L0 ${h} Z`;

  const highlights: SparklinePoint[] = [last];
  if (points.length >= 4) {
    let bestIdx = 0;
    for (let i = 1; i < points.length - 1; i++) {
      if (points[i]!.value < points[bestIdx]!.value) bestIdx = i;
    }
    highlights.unshift(points[bestIdx]!);
  }
  if (points.length >= 8) {
    const midIdx = Math.floor(points.length / 2);
    const midPt = points[midIdx]!;
    if (!highlights.includes(midPt)) highlights.splice(1, 0, midPt);
  }

  return { linePath, areaPath, points, highlights };
}
