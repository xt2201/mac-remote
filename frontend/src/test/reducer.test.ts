import { describe, expect, it } from "vitest";
import {
  appReducer,
  deriveAvailability,
  getActiveMods,
  getDefaultState,
} from "../state/reducer";

describe("state/reducer", () => {
  it("toggles, locks, consumes one-shot, and resets modifiers", () => {
    let s = getDefaultState();
    s = appReducer(s, { type: "TOGGLE_MOD", mod: "shift" });
    s = appReducer(s, { type: "SET_MOD_LOCKED", mod: "cmd", locked: true });
    expect(getActiveMods(s)).toEqual(["cmd", "shift"]);

    s = appReducer(s, { type: "CONSUME_ONESHOT_MODS" });
    expect(getActiveMods(s)).toEqual(["cmd"]);

    s = appReducer(s, { type: "RESET_MODS" });
    expect(getActiveMods(s)).toEqual([]);
  });

  it("pins and reorders shortcuts safely", () => {
    let s = getDefaultState();
    s = appReducer(s, { type: "TOGGLE_PIN_SHORTCUT", id: "a" });
    s = appReducer(s, { type: "TOGGLE_PIN_SHORTCUT", id: "b" });
    s = appReducer(s, { type: "REORDER_PINNED", id: "b", delta: -1 });
    expect(s.pinnedShortcuts).toEqual(["b", "a"]);
    // Out-of-bounds move is a no-op
    expect(appReducer(s, { type: "REORDER_PINNED", id: "b", delta: -1 }).pinnedShortcuts).toEqual([
      "b",
      "a",
    ]);
  });

  it("caps RTT history to 16 samples", () => {
    let s = getDefaultState();
    for (let i = 1; i <= 20; i++) {
      s = appReducer(s, { type: "RECORD_RTT", rttMs: i });
    }
    expect(s.rttMs).toBe(20);
    expect(s.rttHistory).toHaveLength(16);
    expect(s.rttHistory[0]).toBe(5);
  });

  it("derives control availability strictly from connection and feature state", () => {
    const offline = deriveAvailability(getDefaultState());
    expect(offline.canControl).toBe(false);
    expect(offline.canUnlock).toBe(false);

    const onlineLocked = deriveAvailability({
      ...getDefaultState(),
      connState: "online",
      streamState: "webrtc",
      unlockEnabled: true,
      screenLocked: true,
      statusData: { ok: true, features: { privacy_dim: false, keep_quiet: true } },
    });
    expect(onlineLocked.canControl).toBe(true);
    expect(onlineLocked.canAudio).toBe(true);
    expect(onlineLocked.canUnlock).toBe(true);
    expect(onlineLocked.canToggleDim).toBe(false);
    expect(onlineLocked.canToggleMute).toBe(true);
  });

  it("clears sensitive session state on LOGOUT", () => {
    let s = appReducer(getDefaultState(), {
      type: "PATCH",
      patch: { token: "tok", connState: "online", dragging: true, activeMods: ["cmd"] },
    });
    s = appReducer(s, { type: "LOGOUT" });
    expect(s.token).toBe("");
    expect(s.loggedOut).toBe(true);
    expect(s.dragging).toBe(false);
    expect(s.activeMods).toEqual([]);
    expect(s.activeModal).toBe("pair");
  });
});
