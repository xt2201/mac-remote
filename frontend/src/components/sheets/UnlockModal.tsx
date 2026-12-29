import { useEffect, useRef, useState, type FormEvent } from "react";
import { LockOpen } from "lucide-react";
import { useServices } from "../../services/ServicesContext";
import { useAppDispatch, useAppState } from "../../state/AppContext";
import { Modal } from "../ui/Modal";

export function UnlockModal() {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { conn } = useServices();

  const open = state.activeModal === "unlock";
  const inputRef = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) {
      setPassword("");
      setSubmitting(false);
      setError("");
    }
  }, [open]);

  const handleClose = () => {
    if (submitting) return;
    setPassword("");
    setError("");
    dispatch({ type: "CLOSE_MODAL" });
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;
    const pw = password;
    if (!pw) return;
    setSubmitting(true);
    setError("");
    try {
      const res = await conn.apiFetch<{ unlocked?: boolean }>("/api/action/unlock", {
        method: "POST",
        body: JSON.stringify({ password: pw }),
      });
      if (res.unlocked === false) {
        setPassword("");
        setError("Đã gửi mật khẩu nhưng Mac chưa mở khoá. Vui lòng thử lại.");
        requestAnimationFrame(() => inputRef.current?.focus());
      } else {
        setPassword("");
        setError("");
        dispatch({ type: "CLOSE_MODAL" });
        dispatch({ type: "SHOW_HUD", text: "Đã mở khoá Mac" });
      }
    } catch (err) {
      setPassword("");
      setError((err as Error)?.message || "Mở khoá thất bại. Vui lòng thử lại.");
      requestAnimationFrame(() => inputRef.current?.focus());
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      id="modal-unlock"
      open={open}
      titleId="modal-unlock-title"
      initialFocusRef={inputRef}
      onClose={handleClose}
    >
      <form id="form-unlock" className="modal" autoComplete="on" onSubmit={(e) => void handleSubmit(e)}>
        <div className="modal-hero-icon">
          <LockOpen size={24} strokeWidth={1.55} aria-hidden="true" />
        </div>
        <h2 id="modal-unlock-title">Mở khoá Mac</h2>
        <p>
          iOS Passwords / Face ID tự điền mật khẩu. Chỉ gửi một lần qua Tailscale bảo mật, không
          lưu trên máy chủ.
        </p>
        <div className="form-row">
          <label htmlFor="input-unlock-pw">Mật khẩu Mac</label>
          <input
            id="input-unlock-pw"
            ref={inputRef}
            className="ui-input"
            name="password"
            type="password"
            autoComplete="current-password"
            disabled={submitting}
            required
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
              if (error) setError("");
            }}
          />
        </div>
        {error && (
          <div id="unlock-error" className="pair-error" role="alert">
            {error}
          </div>
        )}
        <div className="modal-actions">
          <button
            id="btn-unlock-cancel"
            className="ui-btn secondary"
            type="button"
            disabled={submitting}
            onClick={handleClose}
          >
            Huỷ
          </button>
          <button
            id="btn-unlock-submit"
            className="ui-btn primary"
            type="submit"
            disabled={submitting}
          >
            {submitting && <span className="ui-spinner" aria-hidden="true" />}
            <span>{submitting ? "Đang mở…" : "Mở khoá"}</span>
          </button>
        </div>
      </form>
    </Modal>
  );
}
