import { useEffect, useRef, useState, type FormEvent } from "react";
import { Laptop } from "lucide-react";
import { translateServerError } from "../../core/protocol";
import { useI18n } from "../../i18n";
import { useServices } from "../../services/ServicesContext";
import { useAppDispatch, useAppState } from "../../state/AppContext";
import { cn } from "../ui/cn";
import { Modal } from "../ui/Modal";
import { OtpInput } from "../ui/OtpInput";

export function PairModal() {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { pairWithToken } = useServices();
  const { t } = useI18n();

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
          setError(translateServerError(data.detail || t("pairPinInvalid")));
          return;
        }
        await pairWithToken(data.token);
        dispatch({ type: "SHOW_HUD", text: t("pairSuccess") });
      } catch (err) {
        console.warn("[pair] Exchange failed:", (err as Error)?.name ?? "unknown");
        setError(t("pairConnectFailed"));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (tok) {
      await pairWithToken(tok);
      return;
    }

    setError(t("pairNeedInput"));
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
        <h2 id="modal-pair-title">{t("pairTitle")}</h2>
        <p>
          {t("pairBodyLead")}
          <strong>QR</strong>
          {t("pairBodyMid")}
          <strong>{t("pairBodyPin")}</strong>.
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
          <summary>{t("pairOtherOption")}</summary>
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
            <label htmlFor="input-token">{t("pairTokenLabel")}</label>
            <input
              id="input-token"
              className="ui-input"
              name="password"
              type="password"
              autoComplete="current-password"
              placeholder={t("pairTokenPlaceholder")}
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
            {t("close")}
          </button>
          <button
            id="btn-pair-submit"
            className="ui-btn primary"
            type="submit"
            disabled={submitting}
          >
            {t("pairConnectBtn")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
