import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  Grid2x2,
  Layers,
  Monitor,
  Pin,
  Redo2,
  Search,
  Sparkles,
  Undo2,
  type LucideIcon,
} from "lucide-react";
import type { CmdFilter, ModKey, ShortcutItem } from "../../core/protocol";
import { useServices } from "../../services/ServicesContext";
import { useAppDispatch, useAppState } from "../../state/AppContext";
import { getActiveMods } from "../../state/reducer";
import { cn } from "../ui/cn";
import { Sheet } from "../ui/Sheet";
import { ShortcutIcon } from "../ui/ShortcutIcon";
import { useHoldConfirm } from "../ui/useHoldConfirm";

const FILTERS: ReadonlyArray<{ id: CmdFilter; label: string }> = [
  { id: "all", label: "Tất cả" },
  { id: "combos", label: "Tổ hợp phím" },
  { id: "gestures", label: "Cử chỉ" },
  { id: "apps", label: "Ứng dụng" },
  { id: "media", label: "Phương tiện" },
  { id: "fkeys", label: "F1–F12" },
];

const GESTURES: ReadonlyArray<{
  name: string;
  label: string;
  Icon: LucideIcon;
  center?: boolean;
  isLaunchpad?: boolean;
}> = [
  { name: "nav_back", label: "Quay lại", Icon: Undo2 },
  { name: "app_expose", label: "Cửa sổ ứng dụng", Icon: Layers },
  { name: "nav_forward", label: "Đi tới", Icon: Redo2 },
  { name: "space_left", label: "Space trái", Icon: ArrowLeft },
  { name: "mission_control", label: "Tổng quan", Icon: Grid2x2, center: true },
  { name: "space_right", label: "Space phải", Icon: ArrowRight },
  { name: "lookup", label: "Tra cứu", Icon: Search },
  { name: "show_desktop", label: "Màn hình nền", Icon: Monitor },
  { name: "launchpad", label: "Launchpad", Icon: Sparkles, isLaunchpad: true },
];

const COMBOS: ReadonlyArray<{ key: string; mods: ModKey[]; label: string; hold?: boolean }> = [
  { key: "tab", mods: ["cmd"], label: "⌘Tab" },
  { key: "`", mods: ["cmd"], label: "⌘`" },
  { key: "space", mods: ["cmd"], label: "⌘Space" },
  { key: "w", mods: ["cmd"], label: "⌘W" },
  { key: "t", mods: ["cmd"], label: "⌘T" },
  { key: "q", mods: ["cmd"], label: "⌘Q (giữ)", hold: true },
  { key: "c", mods: ["cmd"], label: "⌘C" },
  { key: "v", mods: ["cmd"], label: "⌘V" },
  { key: "z", mods: ["cmd"], label: "⌘Z" },
  { key: "a", mods: ["cmd"], label: "⌘A" },
  { key: "s", mods: ["cmd"], label: "⌘S" },
  { key: "f", mods: ["cmd"], label: "⌘F" },
];

const FKEYS = Array.from({ length: 12 }, (_, i) => `f${i + 1}`);

function HoldComboChip({ label, onTrigger }: { label: string; onTrigger: () => void }) {
  const { holding, style, handlers } = useHoldConfirm(onTrigger, 600);
  return (
    <button
      className={cn("ui-chip destructive-outline", holding && "holding")}
      type="button"
      data-combo="q:cmd"
      data-hold="true"
      aria-label="⌘Q — nhấn giữ để đóng ứng dụng"
      style={style}
      {...handlers}
    >
      {label}
    </button>
  );
}

export function CommandsSheet() {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { conn, sendControl, refreshAll } = useServices();

  const launchpadLabel = state.trackpadProfile?.launchpad_label || "Launchpad";
  const filter = state.cmdFilter;
  const byId = new Map(state.shortcuts.map((s) => [s.id, s]));
  const orderedPinned = state.pinnedShortcuts
    .map((id) => byId.get(id))
    .filter((s): s is ShortcutItem => Boolean(s));

  const showPinned =
    (filter === "all" || filter === "apps") &&
    orderedPinned.length > 0 &&
    state.shortcuts.length > 0;
  const showGestures = filter === "all" || filter === "gestures";
  const showCombos = filter === "all" || filter === "combos";
  const showFkeys = filter === "fkeys";
  const showShortcuts = filter === "all" || filter === "apps" || filter === "media";

  const filteredShortcuts = state.shortcuts.filter((sc) => {
    if (filter === "apps") return /ứng dụng|app/i.test(sc.group ?? "");
    if (filter === "media") return /phương tiện|media/i.test(sc.group ?? "");
    return true;
  });

  const sendCombo = (key: string, extraMods: ModKey[], label: string) => {
    const merged = Array.from(new Set([...getActiveMods(state), ...extraMods]));
    if (sendControl({ t: "key", key, mods: merged })) {
      dispatch({ type: "SHOW_HUD", text: label });
      dispatch({ type: "CONSUME_ONESHOT_MODS" });
    } else {
      dispatch({ type: "SHOW_HUD", text: "Chưa kết nối tới Mac", isError: true });
    }
  };

  const sendKey = (key: string, label: string) => {
    const mods = getActiveMods(state);
    if (sendControl({ t: "key", key, mods })) {
      dispatch({ type: "SHOW_HUD", text: label });
      dispatch({ type: "CONSUME_ONESHOT_MODS" });
    } else {
      dispatch({ type: "SHOW_HUD", text: "Chưa kết nối tới Mac", isError: true });
    }
  };

  const sendGesture = (name: string, label: string) => {
    if (sendControl({ t: "gesture", name })) {
      dispatch({ type: "SHOW_HUD", text: label });
    } else {
      dispatch({ type: "SHOW_HUD", text: "Chưa kết nối tới Mac", isError: true });
    }
  };

  const runShortcut = async (sc: ShortcutItem) => {
    try {
      await conn.apiFetch("/api/action/shortcut", {
        method: "POST",
        body: JSON.stringify({ id: sc.id }),
      });
      dispatch({ type: "SHOW_HUD", text: sc.label });
    } catch (err) {
      dispatch({
        type: "SHOW_HUD",
        text: (err as Error)?.message || "Không chạy được phím tắt",
        isError: true,
      });
    }
  };

  return (
    <Sheet
      id="sheet-commands"
      open={state.activeSheet === "commands"}
      title="Lệnh"
      titleId="sheet-commands-title"
      initialDetent="half"
      onClose={() => dispatch({ type: "CLOSE_SHEETS" })}
    >
      <div className="ui-drawer-body">
        <div id="cmd-filter-strip" className="cmd-chip-strip" role="tablist" aria-label="Lọc lệnh">
          {FILTERS.map((f) => {
            const active = filter === f.id;
            return (
              <button
                key={f.id}
                className={cn("ui-chip", active && "active")}
                type="button"
                role="tab"
                data-cmd-filter={f.id}
                aria-selected={active}
                onClick={() => dispatch({ type: "PATCH", patch: { cmdFilter: f.id } })}
              >
                {f.label}
              </button>
            );
          })}
        </div>

        <section id="cmd-sec-pinned" className={cn("sheet-section", !showPinned && "hidden")}>
          <div className="sheet-section-head">
            <h3 className="sheet-section-title">Đã ghim</h3>
            <button
              id="btn-cmd-edit"
              className="ui-btn ghost"
              type="button"
              onClick={() => dispatch({ type: "PATCH", patch: { cmdEditMode: !state.cmdEditMode } })}
            >
              {state.cmdEditMode ? "Xong" : "Sửa"}
            </button>
          </div>
          <div id="pinned-shortcuts-grid" className="cmd-pinned-grid">
            {orderedPinned.map((sc, index) => (
              <div key={sc.id} className="cmd-pinned-tile">
                <button
                  type="button"
                  className="cmd-pinned-btn"
                  onClick={() => void runShortcut(sc)}
                >
                  <ShortcutIcon name={sc.icon} size={20} />
                  <span className="cmd-pinned-label">{sc.label}</span>
                </button>
                {state.cmdEditMode && (
                  <div className="cmd-edit-controls">
                    <button
                      type="button"
                      className="ui-icon-btn ghost shortcut-reorder"
                      disabled={index === 0}
                      aria-label={`Di chuyển ${sc.label} sang trước`}
                      onClick={() => dispatch({ type: "REORDER_PINNED", id: sc.id, delta: -1 })}
                    >
                      <ChevronLeft size={16} strokeWidth={1.55} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="ui-icon-btn ghost shortcut-reorder"
                      disabled={index === orderedPinned.length - 1}
                      aria-label={`Di chuyển ${sc.label} sang sau`}
                      onClick={() => dispatch({ type: "REORDER_PINNED", id: sc.id, delta: 1 })}
                    >
                      <ChevronRight size={16} strokeWidth={1.55} aria-hidden="true" />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>

        <section id="cmd-sec-gestures" className={cn("sheet-section", !showGestures && "hidden")}>
          <h3 className="sheet-section-title">Cử chỉ và điều hướng</h3>
          <div className="ui-gesture-grid">
            {GESTURES.map(({ name, label, Icon, center, isLaunchpad }) => {
              const effectiveLabel = isLaunchpad ? launchpadLabel : label;
              return (
                <div key={name} className="ui-gesture-item">
                  <button
                    id={isLaunchpad ? "btn-launchpad-chip" : undefined}
                    className={cn("ui-gesture-btn", center && "center")}
                    type="button"
                    data-gesture={name}
                    aria-label={effectiveLabel}
                    onClick={() => sendGesture(name, effectiveLabel)}
                  >
                    <Icon size={20} strokeWidth={1.55} aria-hidden="true" />
                  </button>
                  <span
                    id={isLaunchpad ? "lbl-launchpad-chip" : undefined}
                    className="ui-gesture-label"
                  >
                    {effectiveLabel}
                  </span>
                </div>
              );
            })}
          </div>
        </section>

        <section id="cmd-sec-combos" className={cn("sheet-section", !showCombos && "hidden")}>
          <h3 className="sheet-section-title">Tổ hợp phím Mac</h3>
          <div className="cmd-combo-grid">
            {COMBOS.map((combo) =>
              combo.hold ? (
                <HoldComboChip
                  key={`${combo.key}:${combo.mods.join(",")}`}
                  label={combo.label}
                  onTrigger={() => sendCombo(combo.key, combo.mods, combo.label)}
                />
              ) : (
                <button
                  key={`${combo.key}:${combo.mods.join(",")}`}
                  className="ui-chip"
                  type="button"
                  data-combo={`${combo.key}:${combo.mods.join(",")}`}
                  onClick={() => sendCombo(combo.key, combo.mods, combo.label)}
                >
                  {combo.label}
                </button>
              ),
            )}
          </div>
        </section>

        <section id="cmd-sec-fkeys" className={cn("sheet-section", !showFkeys && "hidden")}>
          <h3 className="sheet-section-title">Phím chức năng F1–F12</h3>
          <div className="cmd-combo-grid">
            {FKEYS.map((key) => (
              <button
                key={key}
                className="ui-chip"
                type="button"
                data-key={key}
                onClick={() => sendKey(key, key.toUpperCase())}
              >
                {key.toUpperCase()}
              </button>
            ))}
          </div>
        </section>

        <section id="cmd-sec-shortcuts" className={cn("sheet-section", !showShortcuts && "hidden")}>
          <div className="sheet-section-head">
            <h3 className="sheet-section-title">Phím tắt Mac</h3>
            <button
              id="btn-refresh-shortcuts"
              className="ui-btn ghost"
              type="button"
              onClick={() => {
                if (!state.token) {
                  dispatch({ type: "SHOW_HUD", text: "Chưa ghép nối tới Mac", isError: true });
                  return;
                }
                void refreshAll();
              }}
            >
              Làm mới
            </button>
          </div>

          <div id="shortcuts-grid" className="cmd-shortcut-list">
            {state.shortcutsLoadState === "loading" && (
              <div className="cmd-state-box">
                <span className="ui-spinner" aria-hidden="true" />
                <span>Đang tải danh sách phím tắt…</span>
              </div>
            )}

            {state.shortcutsLoadState === "error" && (
              <div className="cmd-state-box">
                <span>{state.shortcutsError || "Không tải được danh sách phím tắt."}</span>
                <button
                  id="btn-retry-shortcuts"
                  className="ui-btn secondary"
                  type="button"
                  onClick={() => void refreshAll()}
                >
                  Thử lại
                </button>
              </div>
            )}

            {state.shortcutsLoadState !== "loading" &&
              state.shortcutsLoadState !== "error" &&
              state.shortcuts.length === 0 && (
                <div className="cmd-state-box">
                  <span>
                    {state.token ? "Chưa có phím tắt nào." : "Hãy ghép nối Mac để tải phím tắt."}
                  </span>
                </div>
              )}

            {state.shortcutsLoadState !== "loading" &&
              state.shortcutsLoadState !== "error" &&
              state.shortcuts.length > 0 &&
              filteredShortcuts.length === 0 && (
                <div className="cmd-state-box">
                  <span>Không có phím tắt thuộc nhóm này.</span>
                </div>
              )}

            {state.shortcutsLoadState !== "loading" &&
              state.shortcutsLoadState !== "error" &&
              filteredShortcuts.map((sc) => {
                const isPinned = state.pinnedShortcuts.includes(sc.id);
                return (
                  <div key={sc.id} className="shortcut-item" data-shortcut-id={sc.id}>
                    <button
                      type="button"
                      className="shortcut-run"
                      onClick={() => void runShortcut(sc)}
                    >
                      <span className="shortcut-icon">
                        <ShortcutIcon name={sc.icon} />
                      </span>
                      <span className="shortcut-text">
                        <span className="shortcut-group">{sc.group ?? ""}</span>
                        <span className="shortcut-label">{sc.label}</span>
                      </span>
                    </button>
                    <div className="shortcut-actions">
                      <button
                        type="button"
                        className={cn("shortcut-pin", isPinned && "pinned")}
                        aria-pressed={isPinned}
                        aria-label={`${isPinned ? "Bỏ ghim" : "Ghim"} ${sc.label}`}
                        onClick={() => dispatch({ type: "TOGGLE_PIN_SHORTCUT", id: sc.id })}
                      >
                        <Pin
                          size={18}
                          strokeWidth={1.55}
                          fill={isPinned ? "currentColor" : "none"}
                          aria-hidden="true"
                        />
                      </button>
                    </div>
                  </div>
                );
              })}
          </div>
        </section>
      </div>
    </Sheet>
  );
}
