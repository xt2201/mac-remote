import { useEffect, useRef, useState, type FormEvent } from "react";
import { Laptop } from "lucide-react";
import { translateServerError } from "../../core/protocol";
import { useServices } from "../../services/ServicesContext";
import { useAppDispatch, useAppState } from "../../state/AppContext";
import { cn } from "../ui/cn";
import { Modal } from "../ui/Modal";
import { OtpInput } from "../ui/OtpInput";

export function PairModal() {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { pairWithToken } = useServices();

  const open = state.activeModal === "pair";
  const otpInputRef = useRef<HTMLInputElement>(null);
  const [pin, setPin] = useState("");
  const [tokenInput, setTokenInput] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setPin("");
      setTokenInput(state.token);
      setError("");
    }
  }, [open, state.token]);

  const submitPairing = async (overridePin?: string) => {
    const code = (overridePin ?? pin).replace(/\D/g, "");
    const tok = tokenInput.trim();
    setError("");

    if (code.length === 6) {
      setSubmitting(true);
      try {
        const resp = await fetch("/api/pair/exchange", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code }),
        });
        const data = (await resp.json().catch(() => ({}))) as {
          token?: string;
          detail?: string;
        };
        if (!resp.ok || !data.token) {
          setError(
            translateServerError(data.detail || "Mã PIN 6 số không đúng hoặc chưa cài trên Mac"),
          );
          return;
        }
        await pairWithToken(data.token);
        dispatch({ type: "SHOW_HUD", text: "Đã ghép nối thành công" });
      } catch (err) {
        console.warn("[pair] Exchange failed:", (err as Error)?.name ?? "unknown");
        setError("Không kết nối được tới Mac");
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (tok) {
      await pairWithToken(tok);
      return;
    }

    setError("Nhập đủ 6 số PIN hoặc dán mã xác thực.");
  };

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void submitPairing();
  };

  return (
    <Modal
      id="modal-pair"
      open={open}
      titleId="modal-pair-title"
      initialFocusRef={otpInputRef}
      onClose={() => dispatch({ type: "CLOSE_MODAL" })}
    >
      <form id="form-pair" className="modal" autoComplete="on" onSubmit={handleSubmit}>
        <div className="modal-hero-icon">
          <Laptop size={24} strokeWidth={1.55} aria-hidden="true" />
        </div>
        <h2 id="modal-pair-title">Ghép nối MacRemote</h2>
        <p>
          Quét mã <strong>QR</strong> từ app MacRemote trên Mac, hoặc nhập{" "}
          <strong>mã PIN 6 số</strong>.
        </p>
        <OtpInput
          id="input-pair-code"
          value={pin}
          inputRef={otpInputRef}
          onChange={(digits) => {
            setPin(digits);
            if (digits.length === 6) void submitPairing(digits);
          }}
        />
        <div id="pair-error" className={cn("pair-error", !error && "hidden")} role="alert">
          {error}
        </div>
        <details id="pair-token-details" className="pair-details">
          <summary>Cách khác</summary>
          <div className="form-row">
            <input
              type="text"
              name="username"
              value="MacRemote"
              readOnly
              autoComplete="username"
              className="hidden"
              aria-hidden="true"
              tabIndex={-1}
            />
            <label htmlFor="input-token">Mã xác thực (Face ID / iCloud Keychain)</label>
            <input
              id="input-token"
              className="ui-input"
              name="password"
              type="password"
              autoComplete="current-password"
              placeholder="Dán mã xác thực"
              value={tokenInput}
              onChange={(e) => setTokenInput(e.target.value)}
            />
          </div>
        </details>
        <div className="modal-actions">
          <button
            id="btn-pair-cancel"
            className="ui-btn secondary"
            type="button"
            onClick={() => dispatch({ type: "CLOSE_MODAL" })}
          >
            Đóng
          </button>
          <button
            id="btn-pair-submit"
            className="ui-btn primary"
            type="submit"
            disabled={submitting}
          >
            Kết nối
          </button>
        </div>
      </form>
    </Modal>
  );
}
