import AppKit
import SwiftUI

struct PairingCardView: View {
    let state: AppState
    var embeddedInForm: Bool = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pinInput = ""
    @State private var showPin = false
    @State private var feedback = ""
    @State private var feedbackOK = true
    @State private var copiedLink = false
    @State private var confirmRotate = false

    var body: some View {
        HStack(alignment: .top, spacing: 20) {
            VStack(spacing: 8) {
                if let qr = PairingWindowController.makeQRImage(from: state.pairingURLString, size: 150) {
                    Image(nsImage: qr)
                        .interpolation(.none)
                        .resizable()
                        .frame(width: 142, height: 142)
                        .padding(8)
                        .background(Color.white, in: RoundedRectangle(cornerRadius: 12))
                        .accessibilityLabel(L10n.t("iPhone pairing QR code", vi: "Mã QR ghép nối iPhone"))
                } else {
                    RoundedRectangle(cornerRadius: 12)
                        .fill(Color.primary.opacity(0.06))
                        .frame(width: 158, height: 158)
                        .overlay(Image(systemName: "qrcode").font(.title).foregroundStyle(.secondary))
                }

                HStack(spacing: 6) {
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
                            copiedLink ? L10n.t("Copied", vi: "Đã chép") : L10n.t("Copy Link", vi: "Chép liên kết"),
                            systemImage: copiedLink ? "checkmark" : "doc.on.doc"
                        )
                        .font(.system(size: 12))
                        .foregroundStyle(copiedLink ? Color.green : Color.primary)
                    }
                    .buttonStyle(.bordered)
                    .accessibilityLabel(L10n.t("Copy pairing link", vi: "Sao chép liên kết ghép nối"))

                    Button(role: .destructive) {
                        confirmRotate = true
                    } label: {
                        Image(systemName: "arrow.clockwise")
                            .font(.system(size: 12))
                    }
                    .buttonStyle(.bordered)
                    .help(L10n.t("Revoke & regenerate QR code", vi: "Thu hồi & tạo lại mã QR mới"))
                    .accessibilityLabel(L10n.t("Revoke and regenerate QR code", vi: "Thu hồi và tạo lại mã QR mới"))
                }
            }

            VStack(alignment: .leading, spacing: 10) {
                Text(L10n.t("Pair your iPhone", vi: "Ghép nối iPhone"))
                    .font(.system(size: 15, weight: .semibold))
                Text(L10n.t(
                    "Scan this QR code with iPhone Camera, or enter a 6-digit PIN from your Home Screen app.",
                    vi: "Quét mã QR bằng Camera iPhone hoặc nhập mã PIN 6 số ngay trên ứng dụng iPhone."
                ))
                .font(.system(size: 12.5))
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

                HStack(spacing: 6) {
                    Circle()
                        .fill(state.pinConfigured ? Color.green : Color.orange)
                        .frame(width: 8, height: 8)
                        .accessibilityHidden(true)
                    Text(state.pinConfigured
                         ? L10n.t("6-digit PIN enabled", vi: "Đã bật mã PIN 6 số")
                         : L10n.t("6-digit PIN not set", vi: "Chưa đặt mã PIN 6 số"))
                        .font(.system(size: 12, weight: .medium))
                }

                HStack(spacing: 6) {
                    Group {
                        if showPin {
                            TextField(L10n.t("6 digits", vi: "6 chữ số"), text: $pinInput)
                        } else {
                            SecureField(L10n.t("6 digits", vi: "6 chữ số"), text: $pinInput)
                        }
                    }
                    .textFieldStyle(.roundedBorder)
                    .font(.monospacedDigit(.body)())
                    .frame(width: 128)
                    .onChange(of: pinInput) { _, newValue in
                        let filtered = String(newValue.filter(\.isNumber).prefix(6))
                        if filtered != newValue {
                            pinInput = filtered
                        }
                    }
                    .onSubmit {
                        submitPin(pinInput)
                    }
                    .accessibilityLabel(L10n.t("6-digit pairing PIN", vi: "Mã PIN ghép nối 6 chữ số"))

                    Button {
                        showPin.toggle()
                    } label: {
                        Image(systemName: showPin ? "eye.slash" : "eye")
                    }
                    .buttonStyle(.bordered)
                    .accessibilityLabel(showPin
                        ? L10n.t("Hide PIN", vi: "Ẩn mã PIN")
                        : L10n.t("Show PIN", vi: "Hiện mã PIN"))

                    Button(L10n.t("Save PIN", vi: "Lưu PIN")) {
                        submitPin(pinInput)
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(pinInput.count != 6)
                }

                if state.pinConfigured {
                    Button(L10n.t("Disable PIN", vi: "Tắt mã PIN")) {
                        submitPin("")
                    }
                    .buttonStyle(.link)
                    .font(.system(size: 12))
                }

                if !feedback.isEmpty {
                    Text(feedback)
                        .font(.system(size: 11.5))
                        .foregroundStyle(feedbackOK ? .green : .red)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(embeddedInForm ? 4 : 18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            embeddedInForm ? AnyShapeStyle(.clear) : AnyShapeStyle(.quaternary.opacity(0.45)),
            in: RoundedRectangle(cornerRadius: 12)
        )
        .confirmationDialog(
            L10n.t("Revoke & regenerate QR code?", vi: "Thu hồi & tạo lại mã QR mới?"),
            isPresented: $confirmRotate,
            titleVisibility: .visible
        ) {
            Button(L10n.t("Regenerate QR", vi: "Tạo lại mã QR"), role: .destructive) {
                state.rotateToken { ok, msg in
                    feedbackOK = ok
                    feedback = msg
                }
            }
            Button(L10n.t("Cancel", vi: "Huỷ"), role: .cancel) {}
        } message: {
            Text(L10n.t(
                "All currently paired iPhones will be disconnected and need to scan the new QR code.",
                vi: "Tất cả iPhone đang ghép nối sẽ bị ngắt và cần quét lại mã QR mới."
            ))
        }
    }

    private func submitPin(_ digits: String) {
        if !digits.isEmpty && digits.count != 6 {
            feedbackOK = false
            feedback = L10n.t("Enter exactly 6 digits (0–9).", vi: "Vui lòng nhập đúng 6 chữ số (0–9).")
            return
        }
        PairingWindowController.submitPin(
            digits,
            runtimeURL: state.paths.runtimeURL,
            hostPort: (state.host, state.port)
        ) { result in
            switch result {
            case .success(let configured):
                pinInput = ""
                state.pinConfigured = configured
                feedbackOK = true
                feedback = configured
                    ? L10n.t("6-digit PIN saved.", vi: "Đã lưu mã PIN 6 số.")
                    : L10n.t("6-digit PIN disabled.", vi: "Đã tắt mã PIN 6 số.")
            case .failure(let err):
                feedbackOK = false
                feedback = err.message
            }
        }
    }
}

struct DashboardView: View {
    @Bindable var state: AppState

    var body: some View {
        Form {
            Section {
                HStack(spacing: 16) {
                    ZStack {
                        Circle()
                            .fill(heroColor.opacity(0.16))
                            .frame(width: 48, height: 48)
                        Image(systemName: heroSymbol)
                            .font(.system(size: 20, weight: .semibold))
                            .foregroundStyle(heroColor)
                    }
                    .accessibilityHidden(true)

                    VStack(alignment: .leading, spacing: 3) {
                        Text(heroTitle)
                            .font(.system(size: 18, weight: .bold))
                        Text(heroSubtitle)
                            .font(.system(size: 12.5))
                            .foregroundStyle(.secondary)
                    }
                    Spacer()
                    if state.streamingClients > 0 {
                        Button(L10n.t("Disconnect", vi: "Ngắt kết nối")) {
                            state.disconnectAllSessions()
                        }
                        .buttonStyle(.bordered)
                    }
                }
                .padding(.vertical, 6)
            }

            Section(L10n.t("iPhone Pairing", vi: "Ghép nối iPhone")) {
                PairingCardView(state: state, embeddedInForm: true)
            }

            Section(L10n.t("Setup Health", vi: "Trạng thái thiết lập")) {
                HealthRow(
                    label: L10n.t("Control Permission", vi: "Quyền điều khiển"),
                    ok: state.accessibilityGranted,
                    action: { state.onOpenOnboarding?() }
                )
                HealthRow(
                    label: L10n.t("Screen Permission", vi: "Quyền màn hình"),
                    ok: state.screenRecordingGranted,
                    action: { state.onOpenOnboarding?() }
                )
                HealthRow(
                    label: L10n.t("Remote Access", vi: "Kết nối từ xa"),
                    ok: state.tailscaleURL != nil,
                    action: { state.onOpenOnboarding?() }
                )
            }
        }
        .formStyle(.grouped)
        .navigationTitle(L10n.t("Overview", vi: "Tổng quan"))
    }

    private var heroColor: Color {
        if !state.daemonRunning || !state.healthOK { return .secondary }
        if state.streamingClients > 0 { return .accentColor }
        if state.needsSetupBanner { return .orange }
        return .green
    }

    private var heroSymbol: String {
        if !state.daemonRunning || !state.healthOK { return "pause.circle.fill" }
        if state.streamingClients > 0 { return "iphone.radiowaves.left.and.right" }
        if state.needsSetupBanner { return "exclamationmark.triangle.fill" }
        return "checkmark.circle.fill"
    }

    private var heroTitle: String {
        if !state.daemonRunning || !state.healthOK {
            return L10n.t("MacRemote is paused", vi: "MacRemote đang tạm dừng")
        }
        if state.streamingClients > 0 {
            return L10n.f("%d iPhone controlling this Mac", vi: "Đang có %d iPhone điều khiển Mac", state.streamingClients)
        }
        if state.needsSetupBanner {
            return L10n.t("Almost ready", vi: "Gần sẵn sàng")
        }
        return L10n.t("Ready to connect", vi: "Sẵn sàng kết nối")
    }

    private var heroSubtitle: String {
        if state.needsSetupBanner {
            return L10n.t("Click any item below to finish setup in seconds.", vi: "Nhấn vào mục cần hoàn tất bên dưới để thiết lập nhanh.")
        }
        return L10n.t("Keep this Mac awake or dim its screen anytime from the menu bar.", vi: "Bạn có thể giữ máy thức hoặc làm tối màn hình bất kỳ lúc nào từ thanh menu.")
    }
}

private struct HealthRow: View {
    let label: String
    let ok: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 10) {
                Image(systemName: ok ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
                    .foregroundStyle(ok ? Color.green : Color.orange)
                Text(label)
                    .font(.system(size: 13, weight: .medium))
                    .foregroundStyle(.primary)
                Spacer(minLength: 0)
                Text(ok ? L10n.t("Ready", vi: "Sẵn sàng") : L10n.t("Needs setup", vi: "Cần thiết lập"))
                    .font(.system(size: 12))
                    .foregroundStyle(ok ? Color.secondary : Color.orange)
                if !ok {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(.tertiary)
                }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(label): \(ok ? L10n.t("Ready", vi: "Sẵn sàng") : L10n.t("Needs setup", vi: "Cần thiết lập"))")
    }
}
