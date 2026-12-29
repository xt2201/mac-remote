import { useI18n } from "../../i18n";
import { useServices } from "../../services/ServicesContext";
import { useAppDispatch, useAppState } from "../../state/AppContext";
import { AlertDialog } from "../ui/Modal";

export function ConfirmDialogs() {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { submitPowerAction, performLogout } = useServices();
  const { t } = useI18n();

  const close = () => dispatch({ type: "CLOSE_MODAL" });

  return (
    <>
      <AlertDialog
        id="modal-confirm-sleep"
        open={state.activeModal === "confirm-sleep"}
        titleId="modal-sleep-title"
        title={t("confirmSleepTitle")}
        description={t("confirmSleepBody")}
        cancelId="btn-sleep-cancel"
        confirmId="btn-sleep-confirm"
        confirmLabel={t("confirmSleepBtn")}
        onCancel={close}
        onConfirm={() => {
          close();
          void submitPowerAction("sleep", t("confirmSleepHud"));
        }}
      />

      <AlertDialog
        id="modal-confirm-logout"
        open={state.activeModal === "confirm-logout"}
        titleId="modal-confirm-logout-title"
        title={t("confirmLogoutTitle")}
        description={t("confirmLogoutBody")}
        cancelId="btn-logout-cancel"
        confirmId="btn-logout-confirm"
        confirmLabel={t("confirmLogoutBtn")}
        confirmDataAttr={{ "data-confirm-logout": "true" }}
        onCancel={close}
        onConfirm={() => {
          close();
          void performLogout();
        }}
      />
    </>
  );
}
