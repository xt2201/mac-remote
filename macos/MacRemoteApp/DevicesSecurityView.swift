import SwiftUI

struct DevicesSecurityView: View {
    @Bindable var state: AppState
    @State private var confirmRotate = false
    @State private var statusMessage = ""
    @State private var statusOK = true

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                // Active sessions
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Text(L10n.t("Connected Devices", vi: "Thiết bị đang kết nối"))
                            .font(.system(size: 15, weight: .semibold))
                        Spacer()
                        Button(L10n.t("Disconnect All", vi: "Ngắt tất cả")) {
                            state.disconnectAllSessions()
                        }
                        .buttonStyle(.bordered)
                        .disabled(state.sessions.isEmpty)
                    }

                    if state.sessions.isEmpty {
                        Text(L10n.t("No devices are currently controlling this Mac.", vi: "Hiện không có thiết bị nào đang điều khiển Mac."))
                            .font(.system(size: 12.5))
                            .foregroundStyle(.secondary)
                            .padding(.vertical, 8)
                    } else {
                        ForEach(state.sessions) { sess in
                            HStack(spacing: 12) {
                                Image(systemName: sess.device == "iPhone" ? "iphone" : "display")
                                    .font(.system(size: 16))
                                    .frame(width: 28)
                                VStack(alignment: .leading, spacing: 1) {
                                    Text(sess.device)
                                        .font(.system(size: 13.5, weight: .medium))
                                    Text(sess.kind == "screen"
                                         ? L10n.t("Viewing screen", vi: "Đang xem màn hình")
                                         : L10n.t("Control connected", vi: "Đang kết nối điều khiển"))
                                        .font(.system(size: 11.5))
                                        .foregroundStyle(.secondary)
                                }
                                Spacer()
                                if sess.rttMs > 0 {
                                    Text("\(sess.rttMs) ms")
                                        .font(.monospacedDigit(.caption)())
                                        .foregroundStyle(.secondary)
                                }
                            }
                            .padding(.vertical, 6)
                        }
                    }
                }
                .padding(16)
                .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 14))
                .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color(nsColor: .separatorColor), lineWidth: 1))

                // Automatic privacy rules
                VStack(alignment: .leading, spacing: 10) {
                    Text(L10n.t("Privacy Automation", vi: "Tự động bảo vệ riêng tư"))
                        .font(.system(size: 15, weight: .semibold))
                    Toggle(
                        L10n.t("Dim Mac screen automatically when viewing", vi: "Tự động làm tối màn hình Mac khi có người kết nối"),
                        isOn: $state.autoPrivacyOnConnect
                    )
                    Toggle(
                        L10n.t("Mute Mac speakers automatically when viewing", vi: "Tự động tắt tiếng Mac khi có người kết nối"),
                        isOn: $state.autoMuteOnConnect
                    )
                }
                .padding(16)
                .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 14))
                .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color(nsColor: .separatorColor), lineWidth: 1))

                // Revoke all devices
                VStack(alignment: .leading, spacing: 10) {
                    Text(L10n.t("Paired Access", vi: "Quyền truy cập đã ghép nối"))
                        .font(.system(size: 15, weight: .semibold))
                    Text(L10n.t(
                        "If you lost your phone or want a fresh start, revoke all paired devices. You will need to scan the new QR code on your iPhone.",
                        vi: "Nếu bạn nghi ngờ lộ thiết bị, hãy thu hồi toàn bộ quyền ghép nối. Các iPhone cũ sẽ cần quét lại mã QR mới."
                    ))
                    .font(.system(size: 12.5))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)

                    Button(role: .destructive) {
                        confirmRotate = true
                    } label: {
                        Label(L10n.t("Revoke All Paired Devices", vi: "Thu hồi toàn bộ thiết bị đã ghép nối"), systemImage: "key.slash")
                    }
                    .buttonStyle(.bordered)

                    if !statusMessage.isEmpty {
                        Text(statusMessage)
                            .font(.system(size: 12))
                            .foregroundStyle(statusOK ? .green : .red)
                    }
                }
                .padding(16)
                .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 14))
                .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color(nsColor: .separatorColor), lineWidth: 1))
            }
            .padding(24)
        }
        .navigationTitle(L10n.t("Devices & Security", vi: "Thiết bị & Bảo mật"))
        .confirmationDialog(
            L10n.t("Revoke all paired devices?", vi: "Thu hồi toàn bộ thiết bị đã ghép nối?"),
            isPresented: $confirmRotate,
            titleVisibility: .visible
        ) {
            Button(L10n.t("Revoke All", vi: "Thu hồi tất cả"), role: .destructive) {
                state.rotateToken { ok, msg in
                    statusOK = ok
                    statusMessage = msg
                }
            }
            Button(L10n.t("Cancel", vi: "Huỷ"), role: .cancel) {}
        }
    }
}
