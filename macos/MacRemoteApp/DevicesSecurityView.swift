import SwiftUI

struct DevicesSecurityView: View {
    @Bindable var state: AppState
    @State private var confirmRotate = false
    @State private var statusMessage = ""
    @State private var statusOK = true

    private func relativeTime(from unixSeconds: Int) -> String {
        guard unixSeconds > 0 else { return "" }
        let date = Date(timeIntervalSince1970: TimeInterval(unixSeconds))
        let formatter = RelativeDateTimeFormatter()
        formatter.unitsStyle = .full
        formatter.locale = Locale(identifier: L10n.current == .vi ? "vi_VN" : "en_US")
        return formatter.localizedString(for: date, relativeTo: Date())
    }

    var body: some View {
        Form {
            Section {
                if state.sessions.isEmpty {
                    Text(L10n.t("No devices are currently controlling this Mac.", vi: "Hiện không có thiết bị nào đang điều khiển Mac."))
                        .font(.system(size: 13))
                        .foregroundStyle(.secondary)
                        .padding(.vertical, 4)
                } else {
                    ForEach(state.sessions) { sess in
                        HStack(spacing: 12) {
                            Image(systemName: sess.device == "iPhone" ? "iphone" : (sess.device == "iPad" ? "ipad" : "display"))
                                .font(.system(size: 16))
                                .frame(width: 26)

                            VStack(alignment: .leading, spacing: 2) {
                                HStack(spacing: 6) {
                                    Text(sess.device)
                                        .font(.system(size: 13.5, weight: .medium))
                                    if sess.isLocal {
                                        Text(L10n.t("Local", vi: "Cục bộ"))
                                            .font(.system(size: 10.5, weight: .semibold))
                                            .padding(.horizontal, 6)
                                            .padding(.vertical, 1)
                                            .background(Color.secondary.opacity(0.16), in: Capsule())
                                            .foregroundStyle(.secondary)
                                    }
                                }

                                let statusText = sess.kind == "screen"
                                    ? L10n.t("Viewing screen", vi: "Đang xem màn hình")
                                    : L10n.t("Control connected", vi: "Đang kết nối điều khiển")
                                let rel = relativeTime(from: sess.connectedAt)
                                Text(rel.isEmpty ? statusText : "\(statusText) · \(rel)")
                                    .font(.system(size: 11.5))
                                    .foregroundStyle(.secondary)
                            }

                            Spacer()

                            if sess.rttMs > 0 {
                                Text("\(sess.rttMs) ms")
                                    .font(.monospacedDigit(.caption)())
                                    .foregroundStyle(.secondary)
                            }

                            Button(L10n.t("Disconnect", vi: "Ngắt")) {
                                state.disconnectSession(id: sess.id)
                            }
                            .buttonStyle(.bordered)
                            .controlSize(.small)
                        }
                        .padding(.vertical, 2)
                    }
                }
            } header: {
                HStack {
                    Text(L10n.t("Connected Devices", vi: "Thiết bị đang kết nối"))
                    Spacer()
                    if !state.sessions.isEmpty {
                        Button(L10n.t("Disconnect All", vi: "Ngắt tất cả")) {
                            state.disconnectAllSessions()
                        }
                        .buttonStyle(.borderless)
                        .font(.system(size: 12, weight: .medium))
                    }
                }
            }

            Section(L10n.t("Privacy Automation", vi: "Tự động bảo vệ riêng tư")) {
                Toggle(
                    L10n.t("Dim Mac screen automatically when viewing", vi: "Tự động làm tối màn hình Mac khi có người kết nối"),
                    isOn: Binding(
                        get: { state.autoPrivacyOnConnect },
                        set: { state.setAutoPrivacy($0) }
                    )
                )
                .toggleStyle(.switch)

                Toggle(
                    L10n.t("Mute Mac speakers automatically when viewing", vi: "Tự động tắt tiếng Mac khi có người kết nối"),
                    isOn: Binding(
                        get: { state.autoMuteOnConnect },
                        set: { state.setAutoMute($0) }
                    )
                )
                .toggleStyle(.switch)
            }

            Section(L10n.t("Paired Access", vi: "Quyền truy cập đã ghép nối")) {
                Text(L10n.t(
                    "If you lost your phone or want a fresh start, revoke all paired devices. You will need to scan the new QR code on your iPhone.",
                    vi: "Nếu bạn nghi ngờ lộ thiết bị, hãy thu hồi toàn bộ quyền ghép nối. Các iPhone cũ sẽ cần quét lại mã QR mới."
                ))
                .font(.system(size: 12.5))
                .foregroundStyle(.secondary)

                Button(role: .destructive) {
                    confirmRotate = true
                } label: {
                    Label(L10n.t("Revoke All Paired Devices", vi: "Thu hồi toàn bộ thiết bị đã ghép nối"), systemImage: "key.slash")
                }

                if !statusMessage.isEmpty {
                    Text(statusMessage)
                        .font(.system(size: 12))
                        .foregroundStyle(statusOK ? .green : .red)
                }
            }
        }
        .formStyle(.grouped)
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
