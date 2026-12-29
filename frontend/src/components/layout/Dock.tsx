import {
  Keyboard,
  Laptop,
  Minimize2,
  MousePointerClick,
  Pointer,
  SlidersHorizontal,
  Zap,
} from "lucide-react";
import { useAppDispatch, useAppState } from "../../state/AppContext";
import { cn } from "../ui/cn";

export interface DockProps {
  onToggleKeyboard: () => void;
  onExitFullscreen: () => void;
  onRevealDock: () => void;
  onToggleTouchMode: () => void;
}

export function Dock({ onToggleKeyboard, onExitFullscreen, onRevealDock, onToggleTouchMode }: DockProps) {
  const state = useAppState();
  const dispatch = useAppDispatch();

  const modsActive = state.activeMods.length > 0 || state.lockedMods.length > 0 || state.dragging;
  const keysActive = state.modBarOpen || modsActive;
  const cmdActive = state.activeSheet === "commands";
  const dispActive = state.activeSheet === "display";
  const macActive = state.activeSheet === "mac";
  const isDirect = state.screenTouchMode !== "trackpad";

  return (
    <>
      <nav id="control-dock" className="ui-dock control-dock z-25 shrink-0" aria-label="Thanh điều khiển chính">
        <div className={cn("ui-dock-item", keysActive && "active")} id="dock-item-keys">
          <button
            id="dock-btn-keys"
            className={cn("ui-circle-btn", keysActive && "selected")}
            type="button"
            aria-label="Thao tác chuột và phím bổ trợ"
            aria-expanded={state.modBarOpen}
            data-icon="mouse-left"
            onClick={() => {
              const nextOpen = !state.modBarOpen;
              dispatch({ type: "PATCH", patch: { modBarOpen: nextOpen } });
              if (!nextOpen) dispatch({ type: "RESET_MODS" });
            }}
          >
            <MousePointerClick size={22} strokeWidth={1.55} aria-hidden="true" />
          </button>
          <span className="ui-dock-label">Chuột</span>
        </div>

        <div className={cn("ui-dock-item", cmdActive && "active")} id="dock-item-commands">
          <button
            id="dock-btn-commands"
            className={cn("ui-circle-btn", cmdActive && "selected")}
            type="button"
            aria-label="Lệnh"
            aria-controls="sheet-commands"
            data-icon="zap"
            onClick={() => dispatch({ type: "OPEN_SHEET", sheet: "commands" })}
          >
            <Zap size={22} strokeWidth={1.55} aria-hidden="true" />
          </button>
          <span className="ui-dock-label">Lệnh</span>
        </div>

        <div className={cn("ui-dock-item", state.keyboardOpen && "active")} id="dock-item-type">
          <button
            id="dock-btn-type"
            className={cn("ui-circle-btn lg", state.keyboardOpen && "selected")}
            type="button"
            aria-label="Gõ"
            data-icon="keyboard"
            onClick={onToggleKeyboard}
          >
            <Keyboard size={24} strokeWidth={1.55} aria-hidden="true" />
          </button>
          <span className="ui-dock-label">Gõ</span>
        </div>

        <div className={cn("ui-dock-item", dispActive && "active")} id="dock-item-display">
          <button
            id="dock-btn-display"
            className={cn("ui-circle-btn", dispActive && "selected")}
            type="button"
            aria-label="Hiển thị"
            aria-controls="sheet-display"
            data-icon="sliders"
            onClick={() => dispatch({ type: "OPEN_SHEET", sheet: "display" })}
          >
            <SlidersHorizontal size={22} strokeWidth={1.55} aria-hidden="true" />
          </button>
          <span className="ui-dock-label">Hiển thị</span>
        </div>

        <div className={cn("ui-dock-item", macActive && "active")} id="dock-item-mac">
          <button
            id="dock-btn-mac"
            className={cn("ui-circle-btn", macActive && "selected")}
            type="button"
            aria-label="Mac"
            aria-controls="sheet-mac"
            data-icon="laptop"
            onClick={() => dispatch({ type: "OPEN_SHEET", sheet: "mac" })}
          >
            <Laptop size={22} strokeWidth={1.55} aria-hidden="true" />
          </button>
          <span className="ui-dock-label">Mac</span>
        </div>

        <div className="ui-dock-item dock-touch-item">
          <button
            id="dock-btn-touch-mode"
            className="ui-circle-btn sm"
            type="button"
            aria-label={isDirect ? "Chạm thẳng" : "Di chuột"}
            aria-pressed={isDirect}
            onClick={onToggleTouchMode}
          >
            <Pointer size={20} strokeWidth={1.55} aria-hidden="true" />
          </button>
          <span className="ui-dock-label">Chạm</span>
        </div>

        <div className="ui-dock-item dock-exit-item">
          <button
            id="dock-btn-exit-fs"
            className="ui-circle-btn sm"
            type="button"
            aria-label="Thoát toàn màn hình"
            onClick={onExitFullscreen}
          >
            <Minimize2 size={20} strokeWidth={1.55} aria-hidden="true" />
          </button>
          <span className="ui-dock-label">Thoát</span>
        </div>
      </nav>

      <button
        id="dock-reveal-edge"
        className="dock-reveal-edge fixed top-0 right-0 bottom-0 z-[39] w-7 border-0 bg-transparent p-0"
        type="button"
        aria-label="Hiện thanh điều khiển"
        onClick={onRevealDock}
      />
    </>
  );
}
