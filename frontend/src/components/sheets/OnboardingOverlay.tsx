import { useRef, useState } from "react";
import { EyeOff, Hand, Keyboard } from "lucide-react";
import { useI18n } from "../../i18n";
import { useAppDispatch, useAppState } from "../../state/AppContext";
import { cn } from "../ui/cn";
import { useFocusTrap } from "../ui/useFocusTrap";

export function OnboardingOverlay() {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { t } = useI18n();
  const backdropRef = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState(0);

  // Show only once after pairing & initial connection, never during automated onboardingDone sessions.
  const shouldShow =
    state.connState === "online" &&
    !state.onboardedV1 &&
    !state.onboardingDone &&
    state.activeModal === "none";

  const complete = () => {
    dispatch({ type: "PATCH", patch: { onboardedV1: true, onboardingDone: true } });
  };

  useFocusTrap(shouldShow, backdropRef, complete);

  if (!shouldShow) return null;

  const steps = [
    {
      Icon: Hand,
      title: t("onboardStep1Title"),
      body: t("onboardStep1Body"),
    },
    {
      Icon: Keyboard,
      title: t("onboardStep2Title"),
      body: t("onboardStep2Body"),
    },
    {
      Icon: EyeOff,
      title: t("onboardStep3Title"),
      body: t("onboardStep3Body"),
    },
  ];

  const current = steps[step] ?? steps[0]!;
  const Icon = current.Icon;
  const isLast = step === steps.length - 1;

  return (
    <div
      id="onboarding-overlay"
      ref={backdropRef}
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-title"
    >
      <div className="modal">
        <div className="modal-hero-icon">
          <Icon size={24} strokeWidth={1.55} aria-hidden="true" />
        </div>
        <h2 id="onboarding-title" className="onboard-title">
          {current.title}
        </h2>
        <p className="onboard-body">{current.body}</p>

        <div className="onboard-dots" aria-hidden="true">
          {steps.map((_, idx) => (
            <span key={idx} className={cn("onboard-dot", idx === step && "active")} />
          ))}
        </div>

        <div className="modal-actions">
          <button id="btn-onboard-skip" className="ui-btn secondary" type="button" onClick={complete}>
            {t("skip")}
          </button>
          <button
            id="btn-onboard-next"
            className="ui-btn primary"
            type="button"
            onClick={() => {
              if (isLast) complete();
              else setStep((s) => s + 1);
            }}
          >
            {isLast ? t("onboardStart") : t("next")}
          </button>
        </div>
      </div>
    </div>
  );
}
