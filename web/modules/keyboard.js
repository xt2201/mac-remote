/**
 * Keyboard & Vietnamese IME controller:
 * - Preserves NFC code-point live diff (Telex/emoji safe)
 * - Compose vs Live mode
 * - Sticky/locked modifiers with safe release on lifecycle transitions
 * - Cmd/Ctrl/Opt + key shortcut interception without mutating existing draft
 * - Secure input masking independent of autoKeyboard preference
 * - visualViewport anchoring for iOS software keyboard
 * - Hold-to-confirm helper for destructive combos like Cmd+Q
 */

const LIVE_SYNC_DEBOUNCE_MS = 40;
const MOD_DOUBLE_TAP_MS = 350;
const NON_SHIFT_MODS = ["cmd", "ctrl", "opt"];

export function computeLiveDiff(prevRaw, curRaw) {
  const prev = String(prevRaw ?? "").normalize("NFC");
  const cur = String(curRaw ?? "").normalize("NFC");
  if (prev === cur) {
    return { prev, cur, backspaces: 0, added: "", changed: false };
  }
  const prevChars = Array.from(prev);
  const curChars = Array.from(cur);
  let k = 0;
  const minLen = Math.min(prevChars.length, curChars.length);
  while (k < minLen && prevChars[k] === curChars[k]) {
    k += 1;
  }
  const backspaces = prevChars.length - k;
  const added = curChars.slice(k).join("");
  return { prev, cur, backspaces, added, changed: backspaces > 0 || added.length > 0 };
}

/**
 * Bind a hold-to-confirm interaction on a button (e.g. Cmd+Q).
 * Displays progress via CSS custom property `--hold-progress` (0..1) and `.holding`.
 */
export function bindHoldComboButton(btn, onTrigger, holdMs = 600) {
  if (!btn || typeof btn.addEventListener !== "function") return () => {};

  let rafId = null;
  let startedAt = 0;
  let triggered = false;
  let active = false;

  const setProgress = (p) => {
    try {
      btn.style?.setProperty?.("--hold-progress", String(Math.max(0, Math.min(1, p))));
    } catch {
      // ignore style errors in mocks
    }
  };

  const cancel = () => {
    active = false;
    triggered = false;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    btn.classList?.remove("holding");
    setProgress(0);
  };

  const tick = () => {
    if (!active || triggered) return;
    const elapsed = performance.now() - startedAt;
    const progress = Math.min(1, elapsed / holdMs);
    setProgress(progress);
    if (progress >= 1) {
      triggered = true;
      active = false;
      rafId = null;
      btn.classList?.remove("holding");
      setProgress(0);
      try {
        if (typeof navigator !== "undefined") navigator.vibrate?.(15);
      } catch {
        // ignore vibrate errors
      }
      onTrigger?.(btn);
      return;
    }
    rafId = requestAnimationFrame(tick);
  };

  const onDown = (e) => {
    if (e.button != null && e.button !== 0) return;
    e.preventDefault();
    cancel();
    active = true;
    startedAt = performance.now();
    btn.classList?.add("holding");
    rafId = requestAnimationFrame(tick);
  };

  const onPreventClick = (e) => {
    e.preventDefault();
    e.stopPropagation();
  };

  btn.addEventListener("pointerdown", onDown);
  btn.addEventListener("pointerup", cancel);
  btn.addEventListener("pointerleave", cancel);
  btn.addEventListener("pointercancel", cancel);
  btn.addEventListener("click", onPreventClick);

  return () => {
    cancel();
    btn.removeEventListener?.("pointerdown", onDown);
    btn.removeEventListener?.("pointerup", cancel);
    btn.removeEventListener?.("pointerleave", cancel);
    btn.removeEventListener?.("pointercancel", cancel);
    btn.removeEventListener?.("click", onPreventClick);
  };
}

export class KeyboardController {
  constructor({ store, send, onHud, getElements } = {}) {
    this.store = store;
    this.send = send || (() => false);
    this.onHud = onHud || (() => {});
    this.getElements = getElements || (() => ({}));

    this.lastSyncedValue = "";
    this.isComposing = false;
    this.liveSyncTimer = null;
    this._lastModTap = { mod: "", at: 0 };
    this._cleanups = [];
    this._bound = false;

    this._onVisibilityChange = () => {
      if (typeof document !== "undefined" && document.hidden) {
        this.releaseAllMods();
      }
    };
    this._onViewportChange = () => this._updateViewportOffset();

    this._attachGlobalListeners();
    this._subscribeStore();
    this._updateViewportOffset();
  }

  _els() {
    return this.getElements() || {};
  }

  _hasNonShiftMod() {
    const mods = this.store ? this.store.getMods() : [];
    return mods.some((m) => NON_SHIFT_MODS.includes(m));
  }

  _attachGlobalListeners() {
    if (typeof document !== "undefined" && document.addEventListener) {
      document.addEventListener("visibilitychange", this._onVisibilityChange);
    }
    if (typeof window !== "undefined" && window.visualViewport) {
      const vv = window.visualViewport;
      vv.addEventListener("resize", this._onViewportChange);
      vv.addEventListener("scroll", this._onViewportChange);
    }
  }

  _subscribeStore() {
    if (!this.store?.subscribe) return;
    const unsub = this.store.subscribe((next, prev, changed) => {
      if (changed.includes("activeTab") || changed.includes("mode")) {
        if (next.activeTab !== prev.activeTab || next.mode !== prev.mode) {
          this.releaseAllMods();
        }
      }
      if (changed.includes("connState") && next.connState !== "online") {
        this.releaseAllMods();
      }
      if (changed.includes("activeMods") || changed.includes("lockedMods")) {
        this.syncModUI();
        this.updatePlaceholder();
      }
      if (changed.includes("kbMode")) {
        this.syncModeUI();
        this.updatePlaceholder();
      }
      if (changed.includes("secureInput")) {
        this._syncInputType();
        this.updatePlaceholder();
      }
    });
    this._cleanups.push(unsub);
  }

  _updateViewportOffset() {
    if (typeof window === "undefined" || typeof document === "undefined") return;
    const vv = window.visualViewport;
    const offset = vv ? Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop))) : 0;
    try {
      document.documentElement?.style?.setProperty("--kb-bottom-offset", `${offset}px`);
    } catch {
      // ignore
    }
    const { drawer } = this._els();
    if (drawer?.style) {
      drawer.style.bottom = `${offset}px`;
    }
  }

  _syncInputType() {
    const { input } = this._els();
    if (!input) return;
    const secure = Boolean(this.store?.getState().secureInput);
    input.type = secure ? "password" : "text";
    if (secure) {
      input.setAttribute?.("autocorrect", "off");
      input.setAttribute?.("autocapitalize", "off");
      input.setAttribute?.("spellcheck", "false");
    }
  }

  bind() {
    if (this._bound) return;
    this._bound = true;
    const { drawer, input, sendBtn, sendTextBtn, modeToggle, liveToggle, closeBtn } = this._els();
    const toggleBtn = modeToggle || liveToggle;

    const preventBlur = (el) => {
      if (!el?.addEventListener) return;
      const fn = (e) => e.preventDefault();
      el.addEventListener("pointerdown", fn);
      el.addEventListener("mousedown", fn);
    };
    preventBlur(sendBtn);
    preventBlur(sendTextBtn);
    preventBlur(toggleBtn);

    if (sendBtn?.addEventListener) {
      sendBtn.addEventListener("click", () => this.sendInputText(true));
    }
    if (sendTextBtn?.addEventListener) {
      sendTextBtn.addEventListener("click", () => this.sendInputText(false));
    }
    if (toggleBtn?.addEventListener) {
      toggleBtn.addEventListener("click", () => this.toggleMode());
    }
    if (closeBtn?.addEventListener) {
      closeBtn.addEventListener("click", () => this.close());
    }

    if (input?.addEventListener) {
      // Restore non-secure draft if present
      const st = this.store?.getState();
      if (st && !st.secureInput && st.keyboardDraft && !input.value) {
        input.value = st.keyboardDraft;
      }

      input.addEventListener("compositionstart", () => {
        this.isComposing = true;
        this._cancelLiveSyncTimer();
      });
      input.addEventListener("compositionend", () => {
        this.isComposing = false;
        if (this.store?.getState().kbMode === "live" && (this.store.getMods().length === 0)) {
          this.syncLiveDiff({ force: true });
        }
      });

      // P1 fix: intercept Cmd/Ctrl/Opt + single key BEFORE inserting into existing draft
      input.addEventListener("keydown", (e) => {
        const mods = this.store ? this.store.getMods() : [];
        if (this._hasNonShiftMod() && typeof e.key === "string" && Array.from(e.key).length === 1) {
          e.preventDefault();
          const key = e.key.toLowerCase();
          if (this.send({ t: "key", key, mods })) {
            this.store?.consumeOneShotMods();
            this.onHud(`Đã gửi ${mods.join("+").toUpperCase()}+${key.toUpperCase()}`);
          } else {
            this.onHud("Chưa kết nối tới Mac", { isError: true });
          }
          return;
        }
        if (e.key === "Enter") {
          e.preventDefault();
          this.sendInputText(true);
        } else if (e.key === "Backspace" && input.value === "") {
          e.preventDefault();
          if (!this.send({ t: "key", key: "backspace", mods })) {
            this.onHud("Chưa kết nối tới Mac", { isError: true });
          } else if (mods.length > 0) {
            this.store?.consumeOneShotMods();
          }
        }
      });

      // Fallback for iOS virtual keyboards that omit keydown key value
      input.addEventListener("beforeinput", (e) => {
        if (!this._hasNonShiftMod()) return;
        if (e.inputType === "insertText" && typeof e.data === "string") {
          const chars = Array.from(e.data.normalize("NFC"));
          if (chars.length === 1) {
            e.preventDefault();
            const mods = this.store ? this.store.getMods() : [];
            const key = chars[0].toLowerCase();
            if (this.send({ t: "key", key, mods })) {
              this.store?.consumeOneShotMods();
              this.onHud(`Đã gửi ${mods.join("+").toUpperCase()}+${key.toUpperCase()}`);
            } else {
              this.onHud("Chưa kết nối tới Mac", { isError: true });
            }
          }
        }
      });

      input.addEventListener("input", (e) => {
        const val = input.value;
        const st = this.store?.getState();
        if (st && !st.secureInput) {
          this.store.setState({ keyboardDraft: val });
        }
        if (st?.kbMode !== "live") return;
        if (this._hasNonShiftMod()) return;
        if (e.isComposing || this.isComposing) {
          if (!/[\s\n.,!?]$/.test(val)) return;
          this.syncLiveDiff({ force: true });
          return;
        }
        if (/[\s\n.,!?]$/.test(val)) {
          this.syncLiveDiff({ force: true });
          return;
        }
        this._scheduleLiveSync();
      });
    }

    if (drawer?.addEventListener) {
      drawer.addEventListener("click", (e) => {
        const modBtn = e.target?.closest?.("[data-mod]");
        if (modBtn) {
          this.handleModTap(modBtn.dataset.mod);
          return;
        }
        const keyBtn = e.target?.closest?.("[data-key]");
        if (keyBtn) {
          const mods = this.store ? this.store.getMods() : [];
          if (!this.send({ t: "key", key: keyBtn.dataset.key, mods })) {
            this.onHud("Chưa kết nối tới Mac", { isError: true });
            return;
          }
          if (mods.length > 0) this.store?.consumeOneShotMods();
          return;
        }
        const comboBtn = e.target?.closest?.("[data-combo]");
        if (comboBtn && comboBtn.dataset.hold !== "true") {
          const [key, modStr = ""] = comboBtn.dataset.combo.split(":");
          const baseMods = this.store ? this.store.getMods() : [];
          const mergedMods = [...new Set([...baseMods, ...modStr.split(",").filter(Boolean)])];
          if (!this.send({ t: "key", key, mods: mergedMods })) {
            this.onHud("Chưa kết nối tới Mac", { isError: true });
            return;
          }
          this.store?.consumeOneShotMods();
        }
      });

      const holdButtons = drawer.querySelectorAll?.('[data-combo][data-hold="true"]') || [];
      for (const btn of holdButtons) {
        const cleanup = bindHoldComboButton(btn, () => {
          const [key, modStr = ""] = btn.dataset.combo.split(":");
          const baseMods = this.store ? this.store.getMods() : [];
          const mergedMods = [...new Set([...baseMods, ...modStr.split(",").filter(Boolean)])];
          if (this.send({ t: "key", key, mods: mergedMods })) {
            this.onHud(btn.textContent?.trim() || `${mergedMods.join("+")}+${key}`);
            this.store?.consumeOneShotMods();
          } else {
            this.onHud("Chưa kết nối tới Mac", { isError: true });
          }
        });
        this._cleanups.push(cleanup);
      }
    }

    this.syncModUI();
    this.syncModeUI();
    this._syncInputType();
    this.updatePlaceholder();
  }

  handleModTap(mod) {
    if (!this.store || !mod) return;
    const now = performance.now();
    const isDouble = this._lastModTap.mod === mod && now - this._lastModTap.at <= MOD_DOUBLE_TAP_MS;
    const locked = this.store.isModLocked(mod);
    const active = this.store.isModActive(mod);

    if (locked) {
      this.store.setModLocked(mod, false);
      this._lastModTap = { mod: "", at: 0 };
    } else if (isDouble) {
      this.store.setModLocked(mod, true);
      this._lastModTap = { mod: "", at: 0 };
    } else {
      this.store.toggleMod(mod, { force: !active });
      this._lastModTap = { mod, at: now };
    }
    this.syncModUI();
    this.updatePlaceholder();
  }

  releaseAllMods() {
    this._lastModTap = { mod: "", at: 0 };
    this.store?.resetMods();
    this.syncModUI();
    this.updatePlaceholder();
  }

  syncModUI() {
    const els = this._els();
    let buttons = els.modButtons;
    if (!buttons && typeof document !== "undefined" && document.querySelectorAll) {
      buttons = document.querySelectorAll("[data-mod]");
    }
    if (!buttons) return;
    for (const btn of buttons) {
      const m = btn.dataset?.mod;
      if (!m) continue;
      const isActive = this.store ? this.store.isModActive(m) : false;
      const isLocked = this.store ? this.store.isModLocked(m) : false;
      btn.classList?.toggle("active", isActive);
      btn.classList?.toggle("locked", isLocked);
      btn.setAttribute?.("aria-pressed", String(isActive));
    }
  }

  syncModeUI() {
    const { modeToggle, liveToggle, sendBtn, sendTextBtn } = this._els();
    const toggle = modeToggle || liveToggle;
    const isLive = this.store?.getState().kbMode === "live";
    if (toggle) {
      toggle.classList?.toggle("active", isLive);
      toggle.textContent = isLive ? "Trực tiếp" : "Soạn";
      toggle.setAttribute?.("aria-pressed", String(isLive));
      toggle.setAttribute?.(
        "title",
        isLive ? "Gõ thẳng sang Mac" : "Soạn rồi gửi"
      );
      toggle.setAttribute?.(
        "aria-label",
        isLive ? "Trực tiếp — gõ thẳng sang Mac" : "Soạn — soạn rồi gửi"
      );
    }
    if (sendBtn) {
      sendBtn.setAttribute?.(
        "aria-label",
        isLive ? "Đồng bộ và gửi Enter" : "Gửi kèm Enter hoặc phím Return"
      );
    }
    if (sendTextBtn) {
      sendTextBtn.setAttribute?.("aria-label", "Gửi không Enter");
    }
  }

  updatePlaceholder() {
    const { input } = this._els();
    if (!input) return;
    const st = this.store?.getState() || {};
    const mods = this.store ? this.store.getMods() : [];
    if (mods.length > 0) {
      input.placeholder = `Đang giữ ${mods.join("+").toUpperCase()} — gõ 1 phím (vd: a, c, v, q)…`;
    } else if (st.secureInput) {
      input.placeholder = "Nhập mật khẩu (ẩn ký tự, gửi trực tiếp)…";
    } else if (st.kbMode === "live") {
      input.placeholder = "Gõ trực tiếp (Telex)…";
    } else {
      input.placeholder = "Nhập văn bản…";
    }
  }

  toggleMode() {
    if (!this.store) return;
    const wasLive = this.store.getState().kbMode === "live";
    if (wasLive) {
      this.syncLiveDiff({ force: true });
    }
    const nextMode = wasLive ? "compose" : "live";
    this.store.setState({ kbMode: nextMode });
    this._resetLiveBuffer({ clearDraft: wasLive });
    this.syncModeUI();
    this.updatePlaceholder();
    this._els().input?.focus?.();
  }

  open({ focus = true } = {}) {
    const { drawer, input } = this._els();
    drawer?.classList?.remove("hidden");
    if (typeof document !== "undefined") document.body?.classList?.add("kb-open");
    const st = this.store?.getState();
    if (input && st && !st.secureInput && st.keyboardDraft && !input.value) {
      input.value = st.keyboardDraft;
    }
    this._syncInputType();
    this.updatePlaceholder();
    this._updateViewportOffset();
    if (focus) {
      input?.focus?.();
    }
  }

  close() {
    const { drawer, input } = this._els();
    const st = this.store?.getState();
    if (st?.kbMode === "live") {
      this._flushPendingLiveSync();
    }
    drawer?.classList?.add("hidden");
    if (typeof document !== "undefined") document.body?.classList?.remove("kb-open");
    this.releaseAllMods();

    if (st?.secureInput) {
      // Never retain password text when closing drawer
      this._resetLiveBuffer({ clearDraft: true });
      this.store.setState({ secureInput: false });
      this._syncInputType();
    } else if (input) {
      // P1 fix: preserve non-secure draft across drawer close
      this.store?.setState({ keyboardDraft: input.value });
    }
  }

  /**
   * Apply daemon focus_hint message.
   * P0 fix: ALWAYS masks input type when secure=true, independent of autoKeyboard.
   * Never auto-opens drawer on initial focus_hint or when autoKeyboard is disabled.
   */
  applyFocusHint(msg) {
    if (!msg || typeof msg !== "object") return;
    const st = this.store?.getState() || {};
    const locked = Boolean(msg.locked);
    this.store?.setState({ focusHintLocked: locked });

    if (msg.secure) {
      this.store?.setState({ secureInput: true });
      this._syncInputType();
    } else if (!msg.is_text && st.secureInput) {
      const inputVal = this._els().input?.value || "";
      if (inputVal === "") {
        this.store?.setState({ secureInput: false });
        this._syncInputType();
      }
    } else if (msg.is_text && !msg.secure && st.secureInput) {
      this.store?.setState({ secureInput: false });
      this._syncInputType();
    }

    if (msg.initial === true || !st.autoKeyboard) {
      return;
    }

    if (msg.is_text) {
      this.open({ focus: true });
      if (msg.secure) {
        this.onHud(locked ? "Mac đang khóa — nhập mật khẩu" : "Ô mật khẩu — đã ẩn ký tự");
      }
    }
  }

  _cancelLiveSyncTimer() {
    if (this.liveSyncTimer) {
      clearTimeout(this.liveSyncTimer);
      this.liveSyncTimer = null;
    }
  }

  _resetLiveBuffer({ clearDraft = true } = {}) {
    this._cancelLiveSyncTimer();
    const { input } = this._els();
    if (input) input.value = "";
    this.lastSyncedValue = "";
    this.isComposing = false;
    if (clearDraft) {
      this.store?.setState({ keyboardDraft: "" });
    }
  }

  syncLiveDiff({ force = false } = {}) {
    if (force) this._cancelLiveSyncTimer();
    const { input } = this._els();
    if (!input) return { ok: true, sent: false };
    const diff = computeLiveDiff(this.lastSyncedValue, input.value);
    if (!diff.changed) {
      this.lastSyncedValue = diff.cur;
      return { ok: true, sent: false };
    }
    const isAsciiOnly = /^[\x20-\x7e\n]*$/.test(diff.added);
    if (
      !this.send({
        t: "text",
        value: diff.added,
        backspaces: diff.backspaces,
        enter: false,
        direct: isAsciiOnly,
      })
    ) {
      this.onHud("Chưa kết nối tới Mac", { isError: true });
      return { ok: false, sent: false };
    }
    this.lastSyncedValue = diff.cur;
    if (!this.isComposing && diff.cur.length > 160 && /\s$/.test(diff.cur)) {
      this._resetLiveBuffer({ clearDraft: true });
    }
    return { ok: true, sent: true };
  }

  _scheduleLiveSync() {
    this._cancelLiveSyncTimer();
    this.liveSyncTimer = setTimeout(() => {
      this.liveSyncTimer = null;
      if (this.store?.getState().kbMode === "live" && !this._hasNonShiftMod()) {
        this.syncLiveDiff();
      }
    }, LIVE_SYNC_DEBOUNCE_MS);
  }

  _flushPendingLiveSync() {
    if (this.liveSyncTimer && this.store?.getState().kbMode === "live" && !this._hasNonShiftMod()) {
      this.syncLiveDiff({ force: true });
    }
  }

  sendInputText(enter) {
    const { input } = this._els();
    if (!input) return false;
    const rawVal = input.value;
    const val = rawVal.normalize("NFC");
    const chars = Array.from(val);
    const st = this.store?.getState() || {};
    const mods = this.store ? this.store.getMods() : [];

    if (mods.length > 0 && chars.length === 1 && !enter) {
      if (!this.send({ t: "key", key: chars[0], mods })) {
        this.onHud("Chưa kết nối tới Mac", { isError: true });
        return false;
      }
      this._resetLiveBuffer({ clearDraft: true });
      this.store?.consumeOneShotMods();
      this.onHud("Đã gửi phím tắt");
      return true;
    }

    if (st.kbMode === "live") {
      const res = this.syncLiveDiff({ force: true });
      if (!res.ok) return false;
      if (enter) {
        if (!this.send({ t: "key", key: "return", mods: [] })) {
          this.onHud("Chưa kết nối tới Mac", { isError: true });
          return false;
        }
        this._resetLiveBuffer({ clearDraft: true });
        this.onHud(res.sent ? "Đã gửi + Enter" : "Đã gửi Enter");
        return true;
      }
      if (!rawVal) {
        this.onHud("Ô nhập đang trống");
        return false;
      }
      this._resetLiveBuffer({ clearDraft: true });
      this.onHud(res.sent ? "Đã gửi" : "Đã đồng bộ sang Mac");
      return true;
    }

    // Compose mode
    if (!rawVal && !enter) {
      this.onHud("Ô nhập đang trống");
      return false;
    }
    if (!rawVal && enter) {
      if (!this.send({ t: "key", key: "return", mods: [] })) {
        this.onHud("Chưa kết nối tới Mac", { isError: true });
        return false;
      }
      this.onHud("Đã gửi Enter");
      return true;
    }
    if (!this.send({ t: "text", value: val, enter: Boolean(enter), direct: Boolean(st.secureInput) })) {
      this.onHud("Chưa kết nối tới Mac", { isError: true });
      return false;
    }
    this._resetLiveBuffer({ clearDraft: true });
    if (st.secureInput) {
      this.store?.setState({ secureInput: false });
      this._syncInputType();
    }
    this.onHud(enter ? "Đã gửi + Enter" : "Đã gửi");
    return true;
  }

  destroy() {
    this._cancelLiveSyncTimer();
    for (const fn of this._cleanups) {
      try {
        fn();
      } catch {
        // ignore
      }
    }
    this._cleanups = [];
    if (typeof document !== "undefined" && document.removeEventListener) {
      document.removeEventListener("visibilitychange", this._onVisibilityChange);
    }
    if (typeof window !== "undefined" && window.visualViewport) {
      const vv = window.visualViewport;
      vv.removeEventListener("resize", this._onViewportChange);
      vv.removeEventListener("scroll", this._onViewportChange);
    }
  }
}
