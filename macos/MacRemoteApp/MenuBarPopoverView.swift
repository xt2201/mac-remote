import AppKit
import SwiftUI

struct MenuBarPopoverView: View {
    @Bindable var state: AppState
    let onDismiss: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showQuickQR = false
    @State private var pulsePhase = false
    @State private var copiedLink = false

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
            // Tier 1: Live status header (click to flip Quick-Pair QR)
            HStack(spacing: 10) {
                Button {
                    withAnimation(reduceMotion ? nil : .snappy(duration: 0.22, extraBounce: 0.04)) {
                        showQuickQR.toggle()
                    }
                } label: {
                    HStack(spacing: 10) {
                        Circle()
                            .fill(statusColor)
                            .frame(width: 10, height: 10)
                            .opacity(state.streamingClients > 0 && !reduceMotion ? (pulsePhase ? 0.55 : 1.0) : 1.0)
                            .animation(
                                state.streamingClients > 0 && !reduceMotion
                                    ? .easeInOut(duration: 1.15).repeatForever(autoreverses: true)
                                    : .default,
                                value: pulsePhase
                            )

                        VStack(alignment: .leading, spacing: 1) {
                            Text("MacRemote")
                                .font(.system(size: 13.5, weight: .semibold))
                                .foregroundStyle(.primary)
                            Text(showQuickQR
                                 ? L10n.t("Tap to return to controls", vi: "Chạm để quay lại điều khiển")
                                 : statusTitle)
                                .font(.system(size: 11.5))
                                .foregroundStyle(.secondary)
                                .lineLimit(1)
                        }
                    }
                }
                .buttonStyle(.plain)
                .help(L10n.t("Toggle quick pairing QR code", vi: "Chuyển nhanh mã QR ghép nối"))
                .accessibilityLabel(showQuickQR
                    ? L10n.t("Show controls", vi: "Hiện bảng điều khiển")
                    : L10n.t("Show quick pairing QR code", vi: "Hiện nhanh mã QR ghép nối"))

                Spacer()

                Button {
                    withAnimation(reduceMotion ? nil : .snappy(duration: 0.22, extraBounce: 0.04)) {
                        showQuickQR.toggle()
                    }
                } label: {
                    Image(systemName: "qrcode")
                        .font(.system(size: 14, weight: .medium))
                        .foregroundStyle(showQuickQR ? Color.accentColor : Color.primary)
                        .frame(width: 28, height: 28)
                }
                .buttonStyle(.bordered)
                .tint(showQuickQR ? .accentColor : nil)
                .help(L10n.t("Toggle quick pairing QR code", vi: "Chuyển nhanh mã QR ghép nối"))
                .accessibilityLabel(showQuickQR
                    ? L10n.t("Show controls", vi: "Hiện bảng điều khiển")
                    : L10n.t("Show quick pairing QR code", vi: "Hiện nhanh mã QR ghép nối"))

                Button {
                    onDismiss()
                    state.onOpenCompanion?(.settings)
                } label: {
                    Image(systemName: "gearshape")
                        .font(.system(size: 14, weight: .medium))
                        .frame(width: 28, height: 28)
                }
                .buttonStyle(.bordered)
                .help(L10n.t("Settings", vi: "Cài đặt"))
                .accessibilityLabel(L10n.t("Open Settings", vi: "Mở Cài đặt"))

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
                .accessibilityLabel(L10n.t("Open MacRemote Companion", vi: "Mở ứng dụng MacRemote"))
            }
            .frame(height: 44)

            if showQuickQR {
                quickQRPanel
                    .frame(minHeight: 280, alignment: .top)
                    .transition(.opacity.combined(with: .scale(scale: 0.96)))
            } else {
                controlsPanel
                    .frame(minHeight: 280, alignment: .top)
                    .transition(.opacity.combined(with: .scale(scale: 0.96)))
            }
        }
        .padding(14)
        .frame(width: 320)
        .background(.ultraThinMaterial)
        .onAppear {
            if state.streamingClients > 0 && !reduceMotion {
                pulsePhase = true
            }
        }
        .onChange(of: state.streamingClients) { _, newCount in
            pulsePhase = newCount > 0 && !reduceMotion
        }
    }

    private var quickQRPanel: some View {
        VStack(spacing: 12) {
            if let qr = PairingWindowController.makeQRImage(from: state.pairingURLString, size: 170) {
                Image(nsImage: qr)
                    .interpolation(.none)
                    .resizable()
                    .frame(width: 162, height: 162)
                    .padding(10)
                    .background(Color.white, in: RoundedRectangle(cornerRadius: 14))
                    .accessibilityLabel(L10n.t("iPhone pairing QR code", vi: "Mã QR ghép nối iPhone"))
            } else {
                RoundedRectangle(cornerRadius: 14)
                    .fill(Color.primary.opacity(0.06))
                    .frame(width: 182, height: 182)
                    .overlay(Image(systemName: "qrcode").font(.largeTitle).foregroundStyle(.secondary))
            }

            Text(L10n.t(
                "Scan with iPhone Camera while Tailscale is connected.",
                vi: "Quét bằng Camera iPhone khi đang bật Tailscale."
            ))
            .font(.system(size: 11.5))
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)

            HStack(spacing: 8) {
                Button {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(state.pairingURLString, forType: .string)
                    withAnimation(reduceMotion ? nil : .snappy(duration: 0.18)) {
                        copiedLink = true
                    }
                    Task { @MainActor in
                        try? await Task.sleep(for: .milliseconds(1500))
                        withAnimation(reduceMotion ? nil : .snappy(duration: 0.18)) {
                            copiedLink = false
                        }
                    }
                } label: {
                    Label(
                        copiedLink ? L10n.t("Copied", vi: "Đã chép") : L10n.t("Copy Link", vi: "Chép link"),
                        systemImage: copiedLink ? "checkmark" : "doc.on.doc"
                    )
                    .foregroundStyle(copiedLink ? Color.green : Color.primary)
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.bordered)
                .accessibilityLabel(L10n.t("Copy pairing link", vi: "Sao chép liên kết ghép nối"))

                Button {
                    withAnimation(reduceMotion ? nil : .snappy(duration: 0.22, extraBounce: 0.04)) {
                        showQuickQR = false
                    }
                } label: {
                    Text(L10n.t("Done", vi: "Xong"))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
            }
        }
        .padding(.vertical, 6)
    }

    private var controlsPanel: some View {
        VStack(alignment: .leading, spacing: 12) {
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
                .accessibilityLabel(L10n.t("Open setup wizard to finish permissions or remote access", vi: "Mở hướng dẫn hoàn tất cấp quyền hoặc kết nối từ xa"))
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
                        QuickShortcutTile(
                            shortcut: sc,
                            ran: state.lastExecutedShortcutID == sc.id,
                            action: { state.runShortcut(id: sc.id) }
                        )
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
    }
}

private struct PopoverScaleButtonStyle: ButtonStyle {
    let reduceMotion: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.97 : 1.0)
            .animation(reduceMotion ? nil : .snappy(duration: 0.16, extraBounce: 0.05), value: configuration.isPressed)
    }
}

private struct QuickShortcutTile: View {
    let shortcut: ShortcutModel
    let ran: Bool
    let action: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isHovered = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: ran ? "checkmark.circle.fill" : shortcut.sfSymbol)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(ran ? Color.green : Color.primary)
                Text(shortcut.label)
                    .font(.system(size: 11.5, weight: .medium))
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 9)
            .padding(.vertical, 7)
            .background(
                Color.primary.opacity(isHovered ? 0.11 : 0.06),
                in: RoundedRectangle(cornerRadius: 9)
            )
            .animation(reduceMotion ? nil : .snappy(duration: 0.18, extraBounce: 0.04), value: isHovered)
            .animation(reduceMotion ? nil : .snappy(duration: 0.18), value: ran)
        }
        .buttonStyle(PopoverScaleButtonStyle(reduceMotion: reduceMotion))
        .onHover { isHovered = $0 }
        .accessibilityLabel(L10n.f("Run shortcut %@", vi: "Chạy phím tắt %@", shortcut.label))
    }
}

private struct BentoToggleTile: View {
    let title: String
    let symbol: String
    let active: Bool
    var isMomentary: Bool = false
    let action: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var flash = false
    @State private var isHovered = false

    private var lit: Bool { active || flash }

    var body: some View {
        Button {
            action()
            if isMomentary {
                withAnimation(reduceMotion ? nil : .snappy(duration: 0.18)) { flash = true }
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) {
                    withAnimation(reduceMotion ? nil : .snappy(duration: 0.2)) { flash = false }
                }
            }
        } label: {
            VStack(alignment: .leading, spacing: 8) {
                HStack {
                    ZStack {
                        Circle()
                            .fill(lit ? Color.white.opacity(0.22) : Color.primary.opacity(isHovered ? 0.14 : 0.1))
                            .frame(width: 28, height: 28)
                        Image(systemName: symbol)
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(lit ? .white : .primary)
                    }
                    Spacer()
                }
                Text(title)
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(lit ? .white : .primary)
                    .lineLimit(1)
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                lit ? Color.accentColor : Color.primary.opacity(isHovered ? 0.11 : 0.06),
                in: RoundedRectangle(cornerRadius: 12)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 12)
                    .stroke(Color.primary.opacity(lit ? 0.0 : 0.08), lineWidth: 1)
            )
            .animation(reduceMotion ? nil : .snappy(duration: 0.2, extraBounce: 0.05), value: lit)
            .animation(reduceMotion ? nil : .snappy(duration: 0.16), value: isHovered)
        }
        .buttonStyle(PopoverScaleButtonStyle(reduceMotion: reduceMotion))
        .onHover { isHovered = $0 }
        .accessibilityLabel(title)
        .accessibilityValue(isMomentary ? "" : (active ? L10n.t("On", vi: "Bật") : L10n.t("Off", vi: "Tắt")))
        .accessibilityAddTraits(active ? .isSelected : [])
    }
}
