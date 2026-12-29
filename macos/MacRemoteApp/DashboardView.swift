import AppKit
import SwiftUI

struct PairingCardView: View {
    let state: AppState
    @State private var pinInput = ""
    @State private var showPin = false
    @State private var feedback = ""
    @State private var feedbackOK = true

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
                } else {
                    RoundedRectangle(cornerRadius: 12)
                        .fill(Color.primary.opacity(0.06))
                        .frame(width: 158, height: 158)
                        .overlay(Image(systemName: "qrcode").font(.title).foregroundStyle(.secondary))
                }

                Button {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(state.pairingURLString, forType: .string)
                    feedbackOK = true
                    feedback = L10n.t("Pairing link copied.", vi: "Đã sao chép đường dẫn ghép nối.")
                } label: {
                    Label(L10n.t("Copy Link", vi: "Chép liên kết"), systemImage: "doc.on.doc")
                        .font(.system(size: 12))
                }
                .buttonStyle(.bordered)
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

                    Button {
                        showPin.toggle()
                    } label: {
                        Image(systemName: showPin ? "eye.slash" : "eye")
                    }
                    .buttonStyle(.bordered)

                    Button(L10n.t("Save PIN", vi: "Lưu PIN")) {
                        submitPin(pinInput.filter(\.isNumber))
                    }
                    .buttonStyle(.borderedProminent)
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
        .padding(18)
        .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color(nsColor: .separatorColor), lineWidth: 1))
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
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                // Big hero status card
                HStack(spacing: 16) {
                    ZStack {
                        Circle()
                            .fill(heroColor.opacity(0.16))
                            .frame(width: 52, height: 52)
                        Image(systemName: heroSymbol)
                            .font(.system(size: 22, weight: .semibold))
                            .foregroundStyle(heroColor)
                    }
                    VStack(alignment: .leading, spacing: 3) {
                        Text(heroTitle)
                            .font(.system(size: 20, weight: .bold))
                        Text(heroSubtitle)
                            .font(.system(size: 13))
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
                .padding(18)
                .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 14))
                .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color(nsColor: .separatorColor), lineWidth: 1))

                // Embedded QR + PIN card
                PairingCardView(state: state)

                // Health check strip
                HStack(spacing: 12) {
                    HealthPill(
                        label: L10n.t("Control Permission", vi: "Quyền điều khiển"),
                        ok: state.accessibilityGranted,
                        action: { state.onOpenOnboarding?() }
                    )
                    HealthPill(
                        label: L10n.t("Screen Permission", vi: "Quyền màn hình"),
                        ok: state.screenRecordingGranted,
                        action: { state.onOpenOnboarding?() }
                    )
                    HealthPill(
                        label: L10n.t("Remote Access", vi: "Kết nối từ xa"),
                        ok: state.tailscaleURL != nil,
                        action: { state.onOpenOnboarding?() }
                    )
                }
            }
            .padding(24)
        }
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

private struct HealthPill: View {
    let label: String
    let ok: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                Image(systemName: ok ? "checkmark.circle.fill" : "exclamationmark.circle.fill")
                    .foregroundStyle(ok ? Color.green : Color.orange)
                Text(label)
                    .font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(.primary)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(Color(nsColor: .controlBackgroundColor), in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(Color(nsColor: .separatorColor), lineWidth: 1))
        }
        .buttonStyle(.plain)
    }
}
