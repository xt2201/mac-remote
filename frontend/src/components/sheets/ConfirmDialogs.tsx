import { useServices } from "../../services/ServicesContext";
import { useAppDispatch, useAppState } from "../../state/AppContext";
import { AlertDialog } from "../ui/Modal";

export function ConfirmDialogs() {
  const state = useAppState();
  const dispatch = useAppDispatch();
  const { submitPowerAction, performLogout } = useServices();

  const close = () => dispatch({ type: "CLOSE_MODAL" });

  return (
    <>
      <AlertDialog
        id="modal-confirm-sleep"
        open={state.activeModal === "confirm-sleep"}
        titleId="modal-sleep-title"
        title="Cho Mac ngủ?"
        description="Kết nối điều khiển sẽ tạm ngắt cho tới khi máy được đánh thức."
        cancelId="btn-sleep-cancel"
        confirmId="btn-sleep-confirm"
        confirmLabel="Cho ngủ"
        onCancel={close}
        onConfirm={() => {
          close();
          void submitPowerAction("sleep", "Đang cho Mac ngủ");
        }}
      />

      <AlertDialog
        id="modal-confirm-logout"
        open={state.activeModal === "confirm-logout"}
        titleId="modal-confirm-logout-title"
        title="Xoá ghép nối?"
        description="Mã xác thực sẽ bị xoá khỏi thiết bị này. Bạn có thể ghép nối lại bằng QR hoặc mã PIN 6 số."
        cancelId="btn-logout-cancel"
        confirmId="btn-logout-confirm"
        confirmLabel="Xoá kết nối"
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
