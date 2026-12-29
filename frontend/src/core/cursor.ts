/** Pure cursor prediction reconciliation and adaptive stream timeout selection. */

import { clamp01 } from "./math";

export interface PendingMove {
  seq: number;
  dnx: number;
  dny: number;
}

export interface CursorReconciliationState {
  cursorNx: number;
  cursorNy: number;
  lastAckedSeq: number;
  pendingMoves: PendingMove[];
}

export interface CursorSyncMessage {
  nx?: number;
  ny?: number;
  seq?: number;
  src?: string;
}

export interface StreamTimeouts {
  isHighLatency: boolean;
  connectTimeoutMs: number;
  disconnectGraceMs: number;
  stallKfInputMs: number;
  stallKfIdleMs: number;
  stallFallbackMs: number;
}

export function computeStreamTimeouts(path = "", moveRttMs = 0): StreamTimeouts {
  const isRelay = typeof path === "string" && path.toLowerCase().includes("relay");
  const isHighLatency = isRelay || Number(moveRttMs) >= 120;
  if (isHighLatency) {
    return {
      isHighLatency: true,
      connectTimeoutMs: 15_000,
      disconnectGraceMs: 6_000,
      stallKfInputMs: 3_500,
      stallKfIdleMs: 5_000,
      stallFallbackMs: 6_000,
    };
  }
  return {
    isHighLatency: false,
    connectTimeoutMs: 8_000,
    disconnectGraceMs: 2_500,
    stallKfInputMs: 1_500,
    stallKfIdleMs: 3_000,
    stallFallbackMs: 3_000,
  };
}

export function reconcileCursor(state: CursorReconciliationState, msg: CursorSyncMessage): boolean {
  if (typeof msg.nx !== "number" || typeof msg.ny !== "number") {
    return false;
  }

  if (msg.src === "mac") {
    if (state.pendingMoves.length === 0) {
      state.cursorNx = clamp01(msg.nx);
      state.cursorNy = clamp01(msg.ny);
      return true;
    }
    return false;
  }

  if (typeof msg.seq === "number") {
    if (msg.seq < state.lastAckedSeq) {
      return false;
    }
    state.lastAckedSeq = msg.seq;
    state.pendingMoves = state.pendingMoves.filter((p) => p.seq > msg.seq!);
    let nx = msg.nx;
    let ny = msg.ny;
    for (const pending of state.pendingMoves) {
      nx += pending.dnx;
      ny += pending.dny;
    }
    state.cursorNx = clamp01(nx);
    state.cursorNy = clamp01(ny);
    return true;
  }

  if (state.pendingMoves.length === 0) {
    state.cursorNx = clamp01(msg.nx);
    state.cursorNy = clamp01(msg.ny);
    return true;
  }
  return false;
}
