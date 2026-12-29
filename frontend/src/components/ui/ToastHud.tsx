import { useEffect, useState } from "react";
import { useAppDispatch, useAppState } from "../../state/AppContext";
import { cn } from "./cn";

export function ToastHud() {
  const { hud } = useAppState();
  const dispatch = useAppDispatch();
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!hud) {
      setVisible(false);
      return;
    }
    setVisible(true);
    const delay = hud.isError ? 2600 : 1200;
    const timer = setTimeout(() => {
      setVisible(false);
      dispatch({ type: "CLEAR_HUD" });
    }, delay);
    return () => clearTimeout(timer);
  }, [hud, dispatch]);

  return (
    <div
      id="gesture-hud"
      className={cn("ui-toast gesture-hud", visible && "show", hud?.isError && "error")}
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      {hud?.text ?? ""}
    </div>
  );
}
