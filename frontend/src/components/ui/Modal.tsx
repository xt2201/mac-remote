import { useRef, type ReactNode, type RefObject } from "react";
import { useI18n } from "../../i18n";
import { cn } from "./cn";
import { useFocusTrap } from "./useFocusTrap";

export interface ModalProps {
  id: string;
  open: boolean;
  titleId: string;
  onClose: () => void;
  initialFocusRef?: RefObject<HTMLElement | null>;
  children: ReactNode;
}

export function Modal({ id, open, titleId, onClose, initialFocusRef, children }: ModalProps) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(open, ref, onClose, initialFocusRef);

  return (
    <div
      id={id}
      ref={ref}
      className={cn("modal-backdrop", !open && "hidden")}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      {children}
    </div>
  );
}

export interface AlertDialogProps {
  id: string;
  open: boolean;
  titleId: string;
  title: string;
  description: string;
  cancelId: string;
  confirmId: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
  confirmDataAttr?: Record<string, string>;
}

export function AlertDialog({
  id,
  open,
  titleId,
  title,
  description,
  cancelId,
  confirmId,
  confirmLabel,
  onCancel,
  onConfirm,
  confirmDataAttr,
}: AlertDialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  const { t } = useI18n();
  useFocusTrap(open, ref, onCancel);

  return (
    <div
      id={id}
      ref={ref}
      className={cn("ui-alert-backdrop", !open && "hidden")}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onClick={(e) => {
        if (e.target === ref.current) onCancel();
      }}
    >
      <div className="ui-alert-dialog">
        <h2 id={titleId} className="m-0 text-base font-bold text-foreground">
          {title}
        </h2>
        <p className="m-0 text-[0.8125rem] leading-snug text-muted-foreground">{description}</p>
        <div className="mt-1 grid grid-cols-2 gap-2">
          <button id={cancelId} className="ui-btn secondary" type="button" onClick={onCancel}>
            {t("cancel")}
          </button>
          <button
            id={confirmId}
            className="ui-btn destructive"
            type="button"
            onClick={onConfirm}
            {...confirmDataAttr}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
