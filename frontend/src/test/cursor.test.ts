import { describe, expect, it } from "vitest";
import { computeStreamTimeouts, reconcileCursor } from "../core/cursor";

describe("core/cursor", () => {
  it("selects conservative timeouts for relay or high-RTT paths", () => {
    expect(computeStreamTimeouts("direct", 20).isHighLatency).toBe(false);
    expect(computeStreamTimeouts("relay (hkg)", 30).connectTimeoutMs).toBe(15_000);
    expect(computeStreamTimeouts("direct", 160).isHighLatency).toBe(true);
  });

  it("reconciles acked cursor coordinates while replaying unacked pending moves", () => {
    const state = {
      cursorNx: 0.5,
      cursorNy: 0.5,
      lastAckedSeq: 0,
      pendingMoves: [
        { seq: 1, dnx: 0.1, dny: 0 },
        { seq: 2, dnx: 0.05, dny: 0.02 },
      ],
    };
    expect(reconcileCursor(state, { seq: 1, nx: 0.6, ny: 0.5 })).toBe(true);
    expect(state.pendingMoves).toHaveLength(1);
    expect(state.cursorNx).toBeCloseTo(0.65);
    expect(state.cursorNy).toBeCloseTo(0.52);

    // Older seq is ignored
    expect(reconcileCursor(state, { seq: 0, nx: 0.1, ny: 0.1 })).toBe(false);
  });

  it("ignores external mac cursor updates while local moves are in flight", () => {
    const state = {
      cursorNx: 0.5,
      cursorNy: 0.5,
      lastAckedSeq: 0,
      pendingMoves: [{ seq: 1, dnx: 0.1, dny: 0 }],
    };
    expect(reconcileCursor(state, { src: "mac", nx: 0.1, ny: 0.1 })).toBe(false);
    state.pendingMoves = [];
    expect(reconcileCursor(state, { src: "mac", nx: 0.2, ny: 0.3 })).toBe(true);
    expect(state.cursorNx).toBe(0.2);
    expect(state.cursorNy).toBe(0.3);
  });
});
