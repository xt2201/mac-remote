import AppKit
import SwiftUI

@MainActor
struct OnboardingView: View {
    @Bindable var state: AppState
    @Binding var currentStep: Int
    let onTailscaleURLUpdated: (URL?) -> Void
    let onRelaunchRequested: () -> Void
    let onComplete: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var hasAutoAdvancedStep0 = false
    @State private var hasAutoAdvancedStep1 = false
    @State private var tailscaleBusy = false
    @State private var lastTailscaleStatus: TailscaleStatus?
    @State private var tailscaleErrorText: String?
    @State private var tailscaleEnableURL: URL?

    private var stepTitles: [String] {
        [
            L10n.t("Control", vi: "Điều khiển"),
            L10n.t("Screen", vi: "Màn hình"),
            L10n.t("Remote", vi: "Từ xa"),
            L10n.t("Pair", vi: "Ghép nối"),
        ]
    }

    private func isStepCompleted(_ idx: Int) -> Bool {
        switch idx {
        case 0: return state.accessibilityGranted
        case 1: return state.screenRecordingGranted
        case 2: return state.tailscaleURL != nil || lastTailscaleStatus?.serveURL != nil
        default: return false
        }
    }

    private var canAdvance: Bool {
        switch currentStep {
        case 0: return state.accessibilityGranted
        case 1: return state.screenRecordingGranted
        case 2: return state.tailscaleURL != nil || lastTailscaleStatus?.serveURL != nil
        default: return true
        }
    }

    var body: some View {
        VStack(spacing: 18) {
            // Header
            HStack(spacing: 12) {
                Image(nsImage: NSApp.applicationIconImage)
                    .resizable()
                    .frame(width: 44, height: 44)
                    .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 2) {
                    Text(L10n.t("Welcome to MacRemote", vi: "Chào mừng đến MacRemote"))
                        .font(.system(size: 18, weight: .bold))
                    Text(L10n.t(
                        "One-time setup to control your Mac securely from your iPhone.",
                        vi: "Thiết lập một lần để điều khiển Mac an toàn từ iPhone."
                    ))
                    .font(.system(size: 12))
                    .foregroundStyle(.secondary)
                }
                Spacer()
            }

            // Centered Apple-style stepper indicator
            stepperIndicator

            // Scrollable step body (never clips QR on any resolution)
            ScrollView {
                VStack(spacing: 14) {
                    switch currentStep {
                    case 0:
                        stepAccessibility
                    case 1:
                        stepScreenRecording
                    case 2:
                        stepTailscale
                    default:
                        stepPairAndFinish
                    }
                }
                .frame(maxWidth: .infinity)
                .padding(20)
                .background(.quaternary.opacity(0.45), in: RoundedRectangle(cornerRadius: 14))
                .animation(reduceMotion ? nil : .smooth(duration: 0.24), value: currentStep)
            }

            // Footer
            HStack(spacing: 10) {
                if currentStep > 0 {
                    Button(L10n.t("Back", vi: "Quay lại")) {
                        withAnimation(reduceMotion ? nil : .smooth(duration: 0.24)) {
                            currentStep -= 1
                        }
                        if currentStep == 2 { refreshTailscale() }
                    }
                    .buttonStyle(.bordered)
                }

                Spacer()

                if currentStep < 3 {
                    Button(L10n.t("Skip for now", vi: "Bỏ qua tạm thời")) {
                        advanceStep()
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(.secondary)
                    .font(.system(size: 12.5))
                }

                Button(currentStep == 3
                       ? L10n.t("Done", vi: "Hoàn tất")
                       : L10n.t("Continue", vi: "Tiếp tục")) {
                    if currentStep == 3 {
                        onComplete()
                    } else {
                        advanceStep()
                    }
                }
                .buttonStyle(.borderedProminent)
                .keyboardShortcut(.defaultAction)
                .disabled(!canAdvance)
            }
        }
        .padding(24)
        .frame(minWidth: 540, minHeight: 580)
        .onAppear {
            hasAutoAdvancedStep0 = currentStep > 0
            hasAutoAdvancedStep1 = currentStep > 1
            state.refreshPermissionsLocal()
            if currentStep == 2 { refreshTailscale() }
        }
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(600))
                guard !Task.isCancelled else { break }
                pollPermissions()
            }
        }
    }

    private var stepperIndicator: some View {
        VStack(spacing: 5) {
            // Row 1: circles and connecting bars (vertically centered with zero magic offset)
            HStack(spacing: 0) {
                ForEach(0..<4, id: \.self) { idx in
                    let done = isStepCompleted(idx)
                    let active = idx == currentStep

                    Button {
                        withAnimation(reduceMotion ? nil : .smooth(duration: 0.22)) {
                            currentStep = idx
                        }
                        if idx == 2 { refreshTailscale() }
                    } label: {
                        ZStack {
                            Circle()
                                .fill(done ? Color.green : (active ? Color.accentColor.opacity(0.16) : Color.primary.opacity(0.06)))
                                .frame(width: 28, height: 28)
                                .overlay(
                                    Circle()
                                        .stroke(
                                            done ? Color.green : (active ? Color.accentColor : Color.secondary.opacity(0.3)),
                                            lineWidth: active ? 2 : 1
                                        )
                                )

                            if done {
                                Image(systemName: "checkmark")
                                    .font(.system(size: 12, weight: .bold))
                                    .foregroundStyle(.white)
                            } else {
                                Text("\(idx + 1)")
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(active ? Color.accentColor : Color.secondary)
                            }
                        }
                        .frame(width: 74, height: 28)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(L10n.f("Step %d: %@", vi: "Bước %d: %@", idx + 1, stepTitles[idx]))

                    if idx < 3 {
                        Rectangle()
                            .fill(isStepCompleted(idx) ? Color.green.opacity(0.7) : Color.secondary.opacity(0.22))
                            .frame(height: 1.5)
                    }
                }
            }

            // Row 2: labels cleanly aligned under each circle
            HStack(spacing: 0) {
                ForEach(0..<4, id: \.self) { idx in
                    let active = idx == currentStep
                    Text(stepTitles[idx])
                        .font(.system(size: 11, weight: active ? .semibold : .medium))
                        .foregroundStyle(active ? .primary : .secondary)
                        .lineLimit(1)
                        .frame(width: 74)
                    if idx < 3 {
                        Spacer(minLength: 0)
                    }
                }
            }
        }
        .padding(.vertical, 2)
    }

    private func statusBadge(granted: Bool, yes: String, no: String) -> some View {
        Label(granted ? yes : no, systemImage: granted ? "checkmark.circle.fill" : "circle.dashed")
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(granted ? Color.green : Color.orange)
    }

    private var stepAccessibility: some View {
        VStack(spacing: 12) {
            Text(L10n.t("Allow MacRemote to control your Mac", vi: "Cho phép MacRemote điều khiển Mac"))
                .font(.system(size: 16, weight: .semibold))
            Text(L10n.t(
                "Accessibility permission lets MacRemote move the cursor, scroll, run trackpad gestures, and send keyboard input from your iPhone. Toggle MacRemote ON in System Settings — this screen updates automatically.",
                vi: "Quyền Accessibility giúp MacRemote di chuyển chuột, cuộn, chạy cử chỉ trackpad và gõ phím từ iPhone. Bật công tắc MacRemote trong System Settings — màn hình này sẽ tự nhận ngay."
            ))
            .font(.system(size: 12.5))
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)

            statusBadge(
                granted: state.accessibilityGranted,
                yes: L10n.t("Accessibility Granted", vi: "Đã cấp quyền Accessibility"),
                no: L10n.t("Not granted yet", vi: "Chưa được cấp quyền")
            )

            Button(L10n.t("Grant Accessibility Permission", vi: "Cấp quyền Accessibility")) {
                _ = SystemIntegration.requestAccessibility(openSettings: true)
                pollPermissions()
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)
        }
    }

    private var stepScreenRecording: some View {
        VStack(spacing: 12) {
            Text(L10n.t("Allow Screen & System Audio Recording", vi: "Cho phép Ghi màn hình & Âm thanh"))
                .font(.system(size: 16, weight: .semibold))
            Text(L10n.t(
                "Needed to stream your live Mac display and optional audio to your iPhone over Tailscale. macOS may ask to restart MacRemote after enabling the toggle.",
                vi: "Cần thiết để truyền hình ảnh màn hình và âm thanh Mac sang iPhone qua Tailscale. macOS có thể yêu cầu mở lại MacRemote sau khi bạn gạt công tắc."
            ))
            .font(.system(size: 12.5))
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)

            statusBadge(
                granted: state.screenRecordingGranted,
                yes: L10n.t("Screen Recording Granted", vi: "Đã cấp quyền Ghi màn hình"),
                no: L10n.t("Not granted yet", vi: "Chưa được cấp quyền")
            )

            HStack(spacing: 10) {
                Button(L10n.t("Grant Screen Recording", vi: "Cấp quyền Ghi màn hình")) {
                    _ = SystemIntegration.requestScreenRecording(openSettings: true)
                    pollPermissions()
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)

                if !state.screenRecordingGranted {
                    Button(L10n.t("Relaunch & Continue", vi: "Khởi động lại & Tiếp tục")) {
                        relaunchAndResume()
                    }
                    .buttonStyle(.bordered)
                }
            }
        }
    }

    private var stepTailscale: some View {
        VStack(spacing: 12) {
            Text(L10n.t("Enable Secure HTTPS via Tailscale", vi: "Bật HTTPS an toàn qua Tailscale"))
                .font(.system(size: 16, weight: .semibold))
            Text(L10n.t(
                "MacRemote only listens on localhost (127.0.0.1) and uses Tailscale Serve so only your own devices can reach it — never exposed to the public internet.",
                vi: "MacRemote chỉ chạy ở nội bộ (127.0.0.1) và dùng Tailscale Serve để chỉ thiết bị trong mạng riêng của bạn truy cập được — tuyệt đối không mở ra Internet công cộng."
            ))
            .font(.system(size: 12.5))
            .foregroundStyle(.secondary)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)

            if tailscaleBusy {
                ProgressView()
                    .controlSize(.small)
                Text(L10n.t("Checking Tailscale…", vi: "Đang kiểm tra Tailscale…"))
                    .font(.system(size: 12.5))
                    .foregroundStyle(.secondary)
            } else if let st = lastTailscaleStatus, !st.installed {
                statusBadge(
                    granted: false,
                    yes: "",
                    no: L10n.t("Tailscale is not installed", vi: "Chưa cài đặt Tailscale")
                )
                HStack(spacing: 10) {
                    Button(L10n.t("Download Tailscale", vi: "Tải Tailscale")) {
                        SystemIntegration.openTailscaleDownload()
                    }
                    .buttonStyle(.borderedProminent)
                    Button(L10n.t("Re-check", vi: "Kiểm tra lại")) { refreshTailscale() }
                        .buttonStyle(.bordered)
                }
            } else if let st = lastTailscaleStatus, !st.running {
                statusBadge(
                    granted: false,
                    yes: "",
                    no: L10n.t("Tailscale is not signed in or running", vi: "Tailscale chưa bật hoặc chưa đăng nhập")
                )
                HStack(spacing: 10) {
                    Button(L10n.t("Open Tailscale & Sign In", vi: "Mở Tailscale để đăng nhập")) {
                        SystemIntegration.openTailscaleApp()
                    }
                    .buttonStyle(.borderedProminent)
                    Button(L10n.t("Re-check", vi: "Kiểm tra lại")) { refreshTailscale() }
                        .buttonStyle(.bordered)
                }
            } else if let url = lastTailscaleStatus?.serveURL ?? state.tailscaleURL {
                statusBadge(
                    granted: true,
                    yes: L10n.t("Secure HTTPS Active", vi: "HTTPS an toàn đã bật"),
                    no: ""
                )
                Text(url.absoluteString)
                    .font(.system(.caption, design: .monospaced))
                    .textSelection(.enabled)
                Button(L10n.t("Re-check", vi: "Kiểm tra lại")) { refreshTailscale() }
                    .buttonStyle(.bordered)
            } else {
                statusBadge(
                    granted: false,
                    yes: "",
                    no: L10n.t("Tailscale ready — HTTPS not enabled yet", vi: "Tailscale sẵn sàng — chưa bật HTTPS")
                )
                HStack(spacing: 10) {
                    Button(L10n.t("Enable Secure HTTPS", vi: "Bật HTTPS an toàn")) {
                        enableServe()
                    }
                    .buttonStyle(.borderedProminent)
                    Button(L10n.t("Re-check", vi: "Kiểm tra lại")) { refreshTailscale() }
                        .buttonStyle(.bordered)
                }
                if let err = tailscaleErrorText, !err.isEmpty {
                    Text(err)
                        .font(.system(size: 11.5))
                        .foregroundStyle(.orange)
                        .multilineTextAlignment(.center)
                }
                if let link = tailscaleEnableURL {
                    Button(L10n.t("Enable HTTPS in Tailscale Admin", vi: "Bật HTTPS trên Tailscale Admin")) {
                        NSWorkspace.shared.open(link)
                    }
                    .buttonStyle(.link)
                }
            }
        }
    }

    private var stepPairAndFinish: some View {
        VStack(alignment: .leading, spacing: 14) {
            Toggle(
                L10n.t("Start MacRemote automatically at login", vi: "Tự mở MacRemote khi đăng nhập macOS"),
                isOn: Binding(
                    get: { state.launchAtLogin },
                    set: { _ in state.toggleLaunchAtLogin() }
                )
            )
            .toggleStyle(.switch)

            PairingCardView(state: state)
        }
    }

    private func advanceStep() {
        withAnimation(reduceMotion ? nil : .smooth(duration: 0.24)) {
            currentStep = min(3, currentStep + 1)
        }
        state.pollAll()
        if currentStep == 2 {
            refreshTailscale()
        }
    }

    private func pollPermissions() {
        let prevAx = state.accessibilityGranted
        let prevSr = state.screenRecordingGranted
        state.refreshPermissionsLocal()

        if (state.accessibilityGranted && !prevAx) || (state.screenRecordingGranted && !prevSr) {
            state.pollAll()
        }

        if currentStep == 0 && state.accessibilityGranted && !hasAutoAdvancedStep0 {
            hasAutoAdvancedStep0 = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.55) {
                if currentStep == 0 && state.accessibilityGranted {
                    advanceStep()
                }
            }
        } else if currentStep == 1 && state.screenRecordingGranted && !hasAutoAdvancedStep1 {
            hasAutoAdvancedStep1 = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.55) {
                if currentStep == 1 && state.screenRecordingGranted {
                    advanceStep()
                }
            }
        }
    }

    private func relaunchAndResume() {
        UserDefaults.standard.set(2, forKey: OnboardingWindowController.resumeStepKey)
        let bundlePath = Bundle.main.bundleURL.path
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/bin/sh")
        proc.arguments = ["-c", "sleep 0.4 && /usr/bin/open -n \"$1\"", "_", bundlePath]
        try? proc.run()
        onRelaunchRequested()
    }

    private func refreshTailscale() {
        tailscaleBusy = true
        tailscaleErrorText = nil
        tailscaleEnableURL = nil
        DispatchQueue.global(qos: .userInitiated).async {
            let status = SystemIntegration.probeTailscaleStatus()
            Task { @MainActor in
                tailscaleBusy = false
                lastTailscaleStatus = status
                onTailscaleURLUpdated(status.serveURL)
                state.pollAll()
            }
        }
    }

    private func enableServe() {
        let port = state.port
        tailscaleBusy = true
        tailscaleErrorText = nil
        tailscaleEnableURL = nil
        DispatchQueue.global(qos: .userInitiated).async {
            let result = SystemIntegration.enableServe(port: port)
            let updatedStatus = SystemIntegration.probeTailscaleStatus()
            Task { @MainActor in
                tailscaleBusy = false
                lastTailscaleStatus = updatedStatus
                switch result {
                case .success(let url):
                    onTailscaleURLUpdated(url)
                    state.pollAll()
                case .failure(let err):
                    if case .httpsDisabled(let link, let msg) = err {
                        tailscaleEnableURL = link
                        tailscaleErrorText = msg
                    } else {
                        tailscaleErrorText = err.displayMessage
                    }
                }
            }
        }
    }
}
