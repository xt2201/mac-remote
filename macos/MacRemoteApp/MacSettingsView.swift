import SwiftUI

struct MacSettingsView: View {
    @Bindable var state: AppState
    @State private var showAdvanced = false

    var body: some View {
        Form {
            Section(L10n.t("General", vi: "Cài đặt chung")) {
                Toggle(
                    L10n.t("Launch at login", vi: "Mở cùng macOS"),
                    isOn: Binding(
                        get: { state.launchAtLogin },
                        set: { _ in state.toggleLaunchAtLogin() }
                    )
                )

                Toggle(
                    L10n.t("Run quietly in Menu Bar (hide Dock icon when closed)", vi: "Chạy gọn trên thanh menu (ẩn icon Dock khi đóng cửa sổ)"),
                    isOn: $state.menuBarOnly
                )

                Picker(L10n.t("Language", vi: "Ngôn ngữ"), selection: $state.language) {
                    ForEach(AppLang.allCases) { lang in
                        Text(lang.displayName).tag(lang)
                    }
                }

                HStack {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(L10n.t("Updates", vi: "Cập nhật"))
                        Text("v\(state.version)")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    Button(
                        state.availableUpdateVersion != nil
                            ? L10n.f("Install v%@…", vi: "Cập nhật v%@…", state.availableUpdateVersion!)
                            : L10n.t("Check for Updates…", vi: "Kiểm tra cập nhật…")
                    ) {
                        state.onCheckUpdates?()
                    }
                }
            }

            Section {
                DisclosureGroup(
                    L10n.t("Advanced (For Experts)", vi: "Nâng cao (Dành cho chuyên gia)"),
                    isExpanded: $showAdvanced
                ) {
                    LabeledContent(L10n.t("Local Address", vi: "Địa chỉ cục bộ")) {
                        Text("\(state.host):\(state.port)")
                            .font(.monospaced(.caption)())
                    }
                    LabeledContent(L10n.t("Tailscale HTTPS", vi: "Tailscale HTTPS")) {
                        Text(state.tailscaleURL?.absoluteString ?? L10n.t("Not configured", vi: "Chưa bật"))
                            .font(.monospaced(.caption)())
                            .lineLimit(1)
                            .truncationMode(.middle)
                    }
                    HStack(spacing: 8) {
                        Button(L10n.t("Restart Service", vi: "Khởi động lại dịch vụ")) {
                            state.onRestartDaemon?()
                        }
                        Button(L10n.t("Open Logs", vi: "Mở thư mục Log")) {
                            state.onOpenLogs?()
                        }
                        Button(L10n.t("Open Web Test Page", vi: "Mở trang web kiểm thử")) {
                            state.onOpenWebControl?()
                        }
                    }
                    .padding(.top, 4)
                }
            }
        }
        .formStyle(.grouped)
        .navigationTitle(L10n.t("Settings", vi: "Cài đặt"))
    }
}
