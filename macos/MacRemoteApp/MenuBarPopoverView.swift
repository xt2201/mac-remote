import SwiftUI

struct MenuBarPopoverView: View {
    @Bindable var state: AppState
    let onDismiss: () -> Void

    private var statusColor: Color {
        if !state.daemonRunning || !state.healthOK {
            return .secondary
        }
        if state.streamingClients > 0 {
            return .accentColor
        }
        if state.needsSetupBanner {
            return .orange
        }
        return .green
    }

    private var statusTitle: String {
        if !state.daemonRunning || !state.healthOK {
            return L10n.t("Paused", vi: "Tạm dừng")
        }
        if state.streamingClients > 0 {
            return L10n.f("Connected · %d device", vi: "Đang kết nối · %d thiết bị", state.streamingClients)
        }
        if state.needsSetupBanner {
            return L10n.t("Setup needed", vi: "Cần hoàn tất thiết lập")
        }
        return L10n.t("Ready to connect", vi: "Sẵn sàng kết nối")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            // Tier 1: Live status header
            HStack(spacing: 10) {
                Circle()
                    .fill(statusColor)
                    .frame(width: 10, height: 10)

                VStack(alignment: .leading, spacing: 1) {
                    Text("MacRemote")
                        .font(.system(size: 13.5, weight: .semibold))
                    Text(statusTitle)
                        .font(.system(size: 11.5))
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                }

                Spacer()

                Button {
                    onDismiss()
                    state.onOpenCompanion?(.dashboard)
                } label: {
                    Image(systemName: "qrcode")
                        .font(.system(size: 14, weight: .medium))
                        .frame(width: 28, height: 28)
                }
                .buttonStyle(.bordered)
                .help(L10n.t("Pair iPhone", vi: "Ghép nối iPhone"))

                Button {
                    onDismiss()
                    state.onOpenCompanion?(.dashboard)
                } label: {
                    Image(systemName: "arrow.up.forward.app")
                        .font(.system(size: 14, weight: .medium))
                        .frame(width: 28, height: 28)
                }
                .buttonStyle(.bordered)
                .help(L10n.t("Open MacRemote", vi: "Mở ứng dụng"))
            }
            .frame(height: 44)

            if state.needsSetupBanner {
                Button {
                    onDismiss()
                    state.onOpenOnboarding?()
                } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .foregroundStyle(.orange)
                        Text(L10n.t("Finish permissions or remote setup", vi: "Hoàn tất cấp quyền hoặc kết nối từ xa"))
                            .font(.system(size: 11.5, weight: .medium))
                            .foregroundStyle(.primary)
                        Spacer()
                        Image(systemName: "chevron.right")
                            .font(.system(size: 10, weight: .semibold))
                            .foregroundStyle(.secondary)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 7)
                    .background(Color.orange.opacity(0.14), in: RoundedRectangle(cornerRadius: 10))
                }
                .buttonStyle(.plain)
            }

            // Tier 2: 2x2 Bento quick toggles
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                BentoToggleTile(
                    title: L10n.t("Privacy Dim", vi: "Riêng tư"),
                    symbol: "eye.slash.fill",
                    active: state.privacyDimActive,
                    action: { state.setPrivacyDim(!state.privacyDimActive) }
                )
                BentoToggleTile(
                    title: L10n.t("Keep Awake", vi: "Giữ máy thức"),
                    symbol: "cup.and.saucer.fill",
                    active: state.keepAwake,
                    action: { state.setKeepAwake(!state.keepAwake) }
                )
                BentoToggleTile(
                    title: L10n.t("Mute Mac", vi: "Tắt tiếng Mac"),
                    symbol: "speaker.slash.fill",
                    active: state.muteMacActive,
                    action: { state.setMuteMac(!state.muteMacActive) }
                )
                BentoToggleTile(
                    title: L10n.t("Lock Mac", vi: "Khóa Mac"),
                    symbol: "lock.fill",
                    active: false,
                    isMomentary: true,
                    action: {
                        state.lockMac()
                        onDismiss()
                    }
                )
            }

            // Tier 3: Pinned shortcuts (max 6)
            let quickShortcuts = state.pinnedOrDefaultShortcuts
            if !quickShortcuts.isEmpty {
                Divider()
                LazyVGrid(columns: [GridItem(.flexible(), spacing: 6), GridItem(.flexible(), spacing: 6)], spacing: 6) {
                    ForEach(quickShortcuts) { sc in
                        let ran = state.lastExecutedShortcutID == sc.id
                        Button {
                            state.runShortcut(id: sc.id)
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: ran ? "checkmark.circle.fill" : sc.sfSymbol)
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(ran ? Color.green : Color.primary)
                                Text(sc.label)
                                    .font(.system(size: 11.5, weight: .medium))
                                    .lineLimit(1)
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 9)
                            .padding(.vertical, 7)
                            .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 9))
                        }
                        .buttonStyle(.plain)
                    }
                }
            }

            Divider()

            HStack {
                Button {
                    onDismiss()
                    state.onOpenCompanion?(.shortcuts)
                } label: {
                    Text(L10n.t("Customize Shortcuts…", vi: "Tuỳ chỉnh phím tắt…"))
                        .font(.system(size: 11.5, weight: .medium))
                        .foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)

                Spacer()

                if let newVer = state.availableUpdateVersion {
                    Button {
                        onDismiss()
                        state.onCheckUpdates?()
                    } label: {
                        Text(L10n.f("Update v%@", vi: "Bản mới v%@", newVer))
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(Color.accentColor)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(14)
        .frame(width: 320)
        .background(.ultraThinMaterial)
    }
}

private struct BentoToggleTile: View {
    let title: String
    let symbol: String
    let active: Bool
    var isMomentary: Bool = false
    let action: () -> Void

    @State private var flash = false

    var body: some View {
        Button {
            action()
            if isMomentary {
                flash = true
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { flash = false }
            }
        } label: {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    ZStack {
                        Circle()
                            .fill((active || flash) ? Color.white.opacity(0.22) : Color.primary.opacity(0.1))
                            .frame(width: 28, height: 28)
                        Image(systemName: symbol)
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle((active || flash) ? .white : .primary)
                    }
                    Spacer()
                }
                Text(title)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle((active || flash) ? .white : .primary)
                    .lineLimit(1)
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                (active || flash) ? Color.accentColor : Color.primary.opacity(0.06),
                in: RoundedRectangle(cornerRadius: 12)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 12)
                    .stroke(Color.primary.opacity((active || flash) ? 0.0 : 0.08), lineWidth: 1)
            )
        }
        .buttonStyle(.plain)
    }
}
