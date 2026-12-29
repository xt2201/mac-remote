import AppKit
import Foundation

private final class AppearanceObserverView: NSView {
    var onAppearanceChanged: (() -> Void)?

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        onAppearanceChanged?()
    }
}

final class OnboardingWindowController: NSWindowController, NSWindowDelegate {
    static let completedKey = "onboardingCompleted"
    static let resumeStepKey = "onboardingResumeStep"

    private let runtimeURL: URL
    private let getHostPort: () -> (host: String, port: Int)
    private let getTailscaleURL: () -> URL?
    private let onTailscaleURLUpdated: (URL?) -> Void
    private let onRelaunchRequested: () -> Void

    private var currentStep = 0
    private var pollTimer: Timer?
    private var hasAutoAdvancedStep0 = false
    private var hasAutoAdvancedStep1 = false
    private var lastTailscaleStatus: TailscaleStatus?
    private var tailscaleBusy = false
    private var tailscaleErrorText: String?
    private var tailscaleEnableURL: URL?

    // Layout views
    private let stepPillViews: [NSView] = (0..<4).map { _ in NSView() }
    private let stepPills: [NSTextField] = (0..<4).map { _ in NSTextField(labelWithString: "") }
    private let cardTitle = NSTextField(labelWithString: "")
    private let cardBody = NSTextField(wrappingLabelWithString: "")
    private let statusBadge = NSTextField(labelWithString: "")
    private let dynamicContainer = NSStackView()
    private let backButton = NSButton(title: "", target: nil, action: nil)
    private let skipButton = NSButton(title: "", target: nil, action: nil)
    private let nextButton = NSButton(title: "", target: nil, action: nil)

    // Step 4 controls (kept alive across refreshes while on step 4)
    private let pinSecureField = NSSecureTextField()
    private let pinPlainField = NSTextField()
    private let pinToggleButton = NSButton()
    private var pinVisible = false
    private let pinFeedbackLabel = NSTextField(labelWithString: "")
    private let qrImageView = NSImageView()
    private let urlCaptionLabel = NSTextField(labelWithString: "")

    init(
        runtimeURL: URL,
        getHostPort: @escaping () -> (host: String, port: Int),
        getTailscaleURL: @escaping () -> URL?,
        onTailscaleURLUpdated: @escaping (URL?) -> Void,
        onRelaunchRequested: @escaping () -> Void
    ) {
        self.runtimeURL = runtimeURL
        self.getHostPort = getHostPort
        self.getTailscaleURL = getTailscaleURL
        self.onTailscaleURLUpdated = onTailscaleURLUpdated
        self.onRelaunchRequested = onRelaunchRequested

        let win = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 540, height: 660),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        win.title = L10n.t("MacRemote Setup Wizard", vi: "Hướng dẫn thiết lập MacRemote")
        win.isReleasedWhenClosed = false
        win.backgroundColor = .windowBackgroundColor
        let observerView = AppearanceObserverView(frame: win.contentRect(forFrameRect: win.frame))
        win.contentView = observerView
        win.center()
        super.init(window: win)
        observerView.onAppearanceChanged = { [weak self] in
            self?.updateStepPills()
        }
        win.delegate = self
        setupUI()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) not implemented")
    }

    private func setupUI() {
        guard let contentView = window?.contentView else { return }

        let root = NSStackView()
        root.orientation = .vertical
        root.alignment = .centerX
        root.spacing = 14
        root.translatesAutoresizingMaskIntoConstraints = false
        contentView.addSubview(root)

        NSLayoutConstraint.activate([
            root.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 22),
            root.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -20),
            root.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 26),
            root.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -26),
        ])

        // Header
        let headerRow = NSStackView()
        headerRow.orientation = .horizontal
        headerRow.alignment = .centerY
        headerRow.spacing = 12

        let iconView = NSImageView()
        iconView.image = NSApp.applicationIconImage
        iconView.imageScaling = .scaleProportionallyUpOrDown
        iconView.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            iconView.widthAnchor.constraint(equalToConstant: 44),
            iconView.heightAnchor.constraint(equalToConstant: 44),
        ])

        let titleStack = NSStackView()
        titleStack.orientation = .vertical
        titleStack.alignment = .leading
        titleStack.spacing = 2
        let mainTitle = NSTextField(labelWithString: L10n.t("Welcome to MacRemote", vi: "Chào mừng đến MacRemote"))
        mainTitle.font = .systemFont(ofSize: 18, weight: .bold)
        mainTitle.textColor = .labelColor
        let mainSub = NSTextField(labelWithString: L10n.t(
            "One-time setup to control your Mac securely from your iPhone.",
            vi: "Thiết lập một lần để điều khiển Mac an toàn từ iPhone."
        ))
        mainSub.font = .systemFont(ofSize: 12)
        mainSub.textColor = .secondaryLabelColor
        titleStack.addArrangedSubview(mainTitle)
        titleStack.addArrangedSubview(mainSub)

        headerRow.addArrangedSubview(iconView)
        headerRow.addArrangedSubview(titleStack)
        root.addArrangedSubview(headerRow)

        // Step progress pills
        let stepTitles = [
            L10n.t("1. Control", vi: "1. Điều khiển"),
            L10n.t("2. Screen", vi: "2. Màn hình"),
            L10n.t("3. Tailscale", vi: "3. Tailscale"),
            L10n.t("4. Pair iPhone", vi: "4. Ghép nối"),
        ]
        let pillRow = NSStackView()
        pillRow.orientation = .horizontal
        pillRow.distribution = .fillEqually
        pillRow.spacing = 8
        pillRow.translatesAutoresizingMaskIntoConstraints = false
        pillRow.widthAnchor.constraint(equalToConstant: 488).isActive = true

        for (idx, pill) in stepPills.enumerated() {
            let container = stepPillViews[idx]
            container.wantsLayer = true
            container.layer?.cornerRadius = 8
            container.translatesAutoresizingMaskIntoConstraints = false
            container.heightAnchor.constraint(equalToConstant: 28).isActive = true

            pill.stringValue = stepTitles[idx]
            pill.alignment = .center
            pill.font = .systemFont(ofSize: 11.5, weight: .semibold)
            pill.lineBreakMode = .byTruncatingTail
            pill.translatesAutoresizingMaskIntoConstraints = false
            container.addSubview(pill)
            NSLayoutConstraint.activate([
                pill.centerYAnchor.constraint(equalTo: container.centerYAnchor),
                pill.centerXAnchor.constraint(equalTo: container.centerXAnchor),
                pill.leadingAnchor.constraint(greaterThanOrEqualTo: container.leadingAnchor, constant: 4),
                pill.trailingAnchor.constraint(lessThanOrEqualTo: container.trailingAnchor, constant: -4),
            ])
            pillRow.addArrangedSubview(container)
        }
        root.addArrangedSubview(pillRow)

        // Card container (AppKit semantic colors adapt automatically to Light & Dark mode)
        let card = NSBox()
        card.boxType = .custom
        card.fillColor = .controlBackgroundColor
        card.borderColor = .separatorColor
        card.borderWidth = 1
        card.cornerRadius = 14
        card.translatesAutoresizingMaskIntoConstraints = false
        root.addArrangedSubview(card)
        NSLayoutConstraint.activate([
            card.widthAnchor.constraint(equalToConstant: 488),
        ])

        let cardStack = NSStackView()
        cardStack.orientation = .vertical
        cardStack.alignment = .centerX
        cardStack.spacing = 12
        cardStack.translatesAutoresizingMaskIntoConstraints = false
        card.contentView?.addSubview(cardStack)
        if let cardContent = card.contentView {
            NSLayoutConstraint.activate([
                cardStack.topAnchor.constraint(equalTo: cardContent.topAnchor, constant: 22),
                cardStack.bottomAnchor.constraint(equalTo: cardContent.bottomAnchor, constant: -22),
                cardStack.leadingAnchor.constraint(equalTo: cardContent.leadingAnchor, constant: 24),
                cardStack.trailingAnchor.constraint(equalTo: cardContent.trailingAnchor, constant: -24),
            ])
        }

        cardTitle.font = .systemFont(ofSize: 16, weight: .semibold)
        cardTitle.textColor = .labelColor
        cardTitle.alignment = .center

        cardBody.font = .systemFont(ofSize: 12.5)
        cardBody.textColor = .secondaryLabelColor
        cardBody.alignment = .center
        cardBody.maximumNumberOfLines = 4
        cardBody.translatesAutoresizingMaskIntoConstraints = false
        cardBody.widthAnchor.constraint(equalToConstant: 432).isActive = true

        statusBadge.font = .systemFont(ofSize: 13, weight: .semibold)
        statusBadge.alignment = .center

        dynamicContainer.orientation = .vertical
        dynamicContainer.alignment = .centerX
        dynamicContainer.spacing = 10
        dynamicContainer.translatesAutoresizingMaskIntoConstraints = false
        dynamicContainer.widthAnchor.constraint(equalToConstant: 436).isActive = true

        cardStack.addArrangedSubview(cardTitle)
        cardStack.addArrangedSubview(cardBody)
        cardStack.addArrangedSubview(statusBadge)
        cardStack.addArrangedSubview(dynamicContainer)

        // Spacer to push footer to bottom
        let spacer = NSView()
        spacer.setContentHuggingPriority(.defaultLow, for: .vertical)
        root.addArrangedSubview(spacer)

        // Footer buttons
        let footer = NSStackView()
        footer.orientation = .horizontal
        footer.alignment = .centerY
        footer.spacing = 10
        footer.translatesAutoresizingMaskIntoConstraints = false
        footer.widthAnchor.constraint(equalToConstant: 488).isActive = true

        backButton.title = L10n.t("Back", vi: "Quay lại")
        backButton.bezelStyle = .rounded
        backButton.target = self
        backButton.action = #selector(goBack)

        skipButton.title = L10n.t("Skip for now", vi: "Bỏ qua tạm thời")
        skipButton.bezelStyle = .inline
        skipButton.isBordered = false
        skipButton.contentTintColor = .secondaryLabelColor
        skipButton.target = self
        skipButton.action = #selector(goNext)

        let footerSpacer = NSView()
        footerSpacer.setContentHuggingPriority(.defaultLow, for: .horizontal)

        nextButton.title = L10n.t("Continue", vi: "Tiếp tục")
        nextButton.bezelStyle = .rounded
        nextButton.keyEquivalent = "\r"
        nextButton.target = self
        nextButton.action = #selector(goNext)

        footer.addArrangedSubview(backButton)
        footer.addArrangedSubview(footerSpacer)
        footer.addArrangedSubview(skipButton)
        footer.addArrangedSubview(nextButton)
        root.addArrangedSubview(footer)

        // Configure reusable step 4 views
        for field in [pinSecureField, pinPlainField] {
            field.placeholderString = L10n.t("6 digits (e.g. 246810)", vi: "6 chữ số (vd: 246810)")
            field.font = .monospacedDigitSystemFont(ofSize: 18, weight: .bold)
            field.alignment = .center
            field.translatesAutoresizingMaskIntoConstraints = false
            field.widthAnchor.constraint(equalToConstant: 165).isActive = true
            field.heightAnchor.constraint(equalToConstant: 32).isActive = true
        }
        pinPlainField.isHidden = true

        pinToggleButton.bezelStyle = .rounded
        pinToggleButton.setButtonType(.momentaryPushIn)
        if let eyeImg = NSImage(systemSymbolName: "eye", accessibilityDescription: L10n.t("Show or hide PIN", vi: "Hiện hoặc ẩn mã PIN")) {
            pinToggleButton.image = eyeImg
            pinToggleButton.title = ""
        } else {
            pinToggleButton.title = L10n.t("Show", vi: "Hiện")
        }
        pinToggleButton.target = self
        pinToggleButton.action = #selector(togglePinVisibility)

        pinFeedbackLabel.font = .systemFont(ofSize: 11.5)
        pinFeedbackLabel.alignment = .center

        qrImageView.imageScaling = .scaleProportionallyUpOrDown
        qrImageView.wantsLayer = true
        qrImageView.layer?.backgroundColor = NSColor.white.cgColor
        qrImageView.layer?.cornerRadius = 10
        qrImageView.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            qrImageView.widthAnchor.constraint(equalToConstant: 148),
            qrImageView.heightAnchor.constraint(equalToConstant: 148),
        ])

        urlCaptionLabel.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        urlCaptionLabel.textColor = .secondaryLabelColor
        urlCaptionLabel.lineBreakMode = .byTruncatingMiddle
        urlCaptionLabel.alignment = .center
        urlCaptionLabel.translatesAutoresizingMaskIntoConstraints = false
        urlCaptionLabel.widthAnchor.constraint(equalToConstant: 420).isActive = true
    }

    func present(startingAt step: Int? = nil) {
        if let step = step {
            currentStep = max(0, min(3, step))
        } else {
            currentStep = initialRecommendedStep()
        }
        hasAutoAdvancedStep0 = currentStep > 0
        hasAutoAdvancedStep1 = currentStep > 1
        showWindow(nil)
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
        renderCurrentStep()
        startPolling()
        if currentStep == 2 {
            refreshTailscale()
        }
    }

    func windowWillClose(_ notification: Notification) {
        stopPolling()
    }

    private func initialRecommendedStep() -> Int {
        if !SystemIntegration.isAccessibilityGranted() { return 0 }
        if !SystemIntegration.isScreenRecordingGranted() { return 1 }
        if getTailscaleURL() == nil { return 2 }
        return 3
    }

    private func startPolling() {
        stopPolling()
        pollTimer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
            self?.pollLiveState()
        }
    }

    private func stopPolling() {
        pollTimer?.invalidate()
        pollTimer = nil
    }

    private func pollLiveState() {
        guard window?.isVisible == true else { return }
        if currentStep == 0 {
            let ax = SystemIntegration.isAccessibilityGranted()
            updateBadge(granted: ax, yesText: L10n.t("✓ Accessibility Granted", vi: "✓ Đã cấp quyền Accessibility"), noText: L10n.t("○ Not granted yet", vi: "○ Chưa được cấp quyền"))
            nextButton.isEnabled = ax
            if ax && !hasAutoAdvancedStep0 {
                hasAutoAdvancedStep0 = true
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
                    guard let self = self, self.currentStep == 0, SystemIntegration.isAccessibilityGranted() else { return }
                    self.currentStep = 1
                    self.renderCurrentStep()
                }
            }
        } else if currentStep == 1 {
            let sr = SystemIntegration.isScreenRecordingGranted()
            updateBadge(granted: sr, yesText: L10n.t("✓ Screen Recording Granted", vi: "✓ Đã cấp quyền Ghi màn hình"), noText: L10n.t("○ Not granted yet", vi: "○ Chưa được cấp quyền"))
            nextButton.isEnabled = sr
            if sr && !hasAutoAdvancedStep1 {
                hasAutoAdvancedStep1 = true
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { [weak self] in
                    guard let self = self, self.currentStep == 1, SystemIntegration.isScreenRecordingGranted() else { return }
                    self.currentStep = 2
                    self.renderCurrentStep()
                    self.refreshTailscale()
                }
            }
        }
    }

    private func updateBadge(granted: Bool, yesText: String, noText: String) {
        statusBadge.stringValue = granted ? yesText : noText
        statusBadge.textColor = granted ? .systemGreen : .systemOrange
    }

    private func clearDynamicContainer() {
        for v in dynamicContainer.arrangedSubviews {
            dynamicContainer.removeArrangedSubview(v)
            v.removeFromSuperview()
        }
    }

    private func makePrimaryButton(title: String, action: Selector) -> NSButton {
        let btn = NSButton(title: title, target: self, action: action)
        btn.bezelStyle = .rounded
        btn.controlSize = .large
        btn.contentTintColor = .controlAccentColor
        return btn
    }

    private func makeSecondaryButton(title: String, action: Selector) -> NSButton {
        let btn = NSButton(title: title, target: self, action: action)
        btn.bezelStyle = .rounded
        return btn
    }

    private func updateStepPills() {
        let ax = SystemIntegration.isAccessibilityGranted()
        let sr = SystemIntegration.isScreenRecordingGranted()
        let ts = getTailscaleURL() != nil || lastTailscaleStatus?.serveURL != nil
        let doneFlags = [ax, sr, ts, false]

        for (idx, pill) in stepPills.enumerated() {
            let container = stepPillViews[idx]
            if idx == currentStep {
                container.layer?.backgroundColor = NSColor.controlAccentColor.cgColor
                pill.textColor = .white
            } else if doneFlags[idx] {
                container.layer?.backgroundColor = NSColor.systemGreen.withAlphaComponent(0.18).cgColor
                pill.textColor = .systemGreen
            } else {
                container.layer?.backgroundColor = NSColor.quaternaryLabelColor.cgColor
                pill.textColor = .secondaryLabelColor
            }
        }
    }

    private func renderCurrentStep() {
        updateStepPills()
        clearDynamicContainer()

        backButton.isHidden = currentStep == 0
        skipButton.isHidden = currentStep == 3

        switch currentStep {
        case 0:
            renderStepAccessibility()
        case 1:
            renderStepScreenRecording()
        case 2:
            renderStepTailscale()
        default:
            renderStepPairAndFinish()
        }
    }

    private func renderStepAccessibility() {
        cardTitle.stringValue = L10n.t("Allow MacRemote to control your Mac", vi: "Cho phép MacRemote điều khiển Mac")
        cardBody.stringValue = L10n.t(
            "Accessibility permission lets MacRemote move the cursor, scroll, run trackpad gestures, and send keyboard input from your iPhone. Toggle MacRemote ON in System Settings — this screen updates automatically.",
            vi: "Quyền Accessibility giúp MacRemote di chuyển chuột, cuộn, chạy cử chỉ trackpad và gõ phím từ iPhone. Bật công tắc MacRemote trong System Settings — màn hình này sẽ tự nhận ngay."
        )
        let ax = SystemIntegration.isAccessibilityGranted()
        updateBadge(
            granted: ax,
            yesText: L10n.t("✓ Accessibility Granted", vi: "✓ Đã cấp quyền Accessibility"),
            noText: L10n.t("○ Not granted yet", vi: "○ Chưa được cấp quyền")
        )
        let btn = makePrimaryButton(
            title: L10n.t("Grant Accessibility Permission", vi: "Cấp quyền Accessibility"),
            action: #selector(handleGrantAccessibility)
        )
        dynamicContainer.addArrangedSubview(btn)

        nextButton.title = L10n.t("Continue", vi: "Tiếp tục")
        nextButton.isEnabled = ax
    }

    private func renderStepScreenRecording() {
        cardTitle.stringValue = L10n.t("Allow Screen & System Audio Recording", vi: "Cho phép Ghi màn hình & Âm thanh")
        cardBody.stringValue = L10n.t(
            "Needed to stream your live Mac display and optional audio to your iPhone over Tailscale. macOS may ask to restart MacRemote after enabling the toggle.",
            vi: "Cần thiết để truyền hình ảnh màn hình và âm thanh Mac sang iPhone qua Tailscale. macOS có thể yêu cầu mở lại MacRemote sau khi bạn gạt công tắc."
        )
        let sr = SystemIntegration.isScreenRecordingGranted()
        updateBadge(
            granted: sr,
            yesText: L10n.t("✓ Screen Recording Granted", vi: "✓ Đã cấp quyền Ghi màn hình"),
            noText: L10n.t("○ Not granted yet", vi: "○ Chưa được cấp quyền")
        )
        let btnRow = NSStackView()
        btnRow.orientation = .horizontal
        btnRow.spacing = 10
        btnRow.addArrangedSubview(makePrimaryButton(
            title: L10n.t("Grant Screen Recording", vi: "Cấp quyền Ghi màn hình"),
            action: #selector(handleGrantScreenRecording)
        ))
        if !sr {
            btnRow.addArrangedSubview(makeSecondaryButton(
                title: L10n.t("Relaunch & Continue", vi: "Khởi động lại & Tiếp tục"),
                action: #selector(handleRelaunchAndResume)
            ))
        }
        dynamicContainer.addArrangedSubview(btnRow)

        nextButton.title = L10n.t("Continue", vi: "Tiếp tục")
        nextButton.isEnabled = sr
    }

    private func renderStepTailscale() {
        cardTitle.stringValue = L10n.t("Enable Secure HTTPS via Tailscale", vi: "Bật HTTPS an toàn qua Tailscale")
        cardBody.stringValue = L10n.t(
            "MacRemote only listens on localhost (127.0.0.1) and uses Tailscale Serve so only your own devices can reach it — never exposed to the public internet.",
            vi: "MacRemote chỉ chạy ở nội bộ (127.0.0.1) và dùng Tailscale Serve để chỉ thiết bị trong mạng riêng của bạn truy cập được — tuyệt đối không mở ra Internet công cộng."
        )

        if tailscaleBusy {
            statusBadge.stringValue = L10n.t("◐ Checking Tailscale…", vi: "◐ Đang kiểm tra Tailscale…")
            statusBadge.textColor = .secondaryLabelColor
            nextButton.isEnabled = false
            return
        }

        let st = lastTailscaleStatus
        if let st = st, !st.installed {
            updateBadge(
                granted: false,
                yesText: "",
                noText: L10n.t("○ Tailscale is not installed", vi: "○ Chưa cài đặt Tailscale")
            )
            let row = NSStackView()
            row.orientation = .horizontal
            row.spacing = 10
            row.addArrangedSubview(makePrimaryButton(
                title: L10n.t("Download Tailscale", vi: "Tải Tailscale"),
                action: #selector(handleDownloadTailscale)
            ))
            row.addArrangedSubview(makeSecondaryButton(
                title: L10n.t("Re-check", vi: "Kiểm tra lại"),
                action: #selector(handleRecheckTailscale)
            ))
            dynamicContainer.addArrangedSubview(row)
            nextButton.isEnabled = false
        } else if let st = st, !st.running {
            updateBadge(
                granted: false,
                yesText: "",
                noText: L10n.t("○ Tailscale is not signed in or running", vi: "○ Tailscale chưa bật hoặc chưa đăng nhập")
            )
            let row = NSStackView()
            row.orientation = .horizontal
            row.spacing = 10
            row.addArrangedSubview(makePrimaryButton(
                title: L10n.t("Open Tailscale & Sign In", vi: "Mở Tailscale để đăng nhập"),
                action: #selector(handleOpenTailscale)
            ))
            row.addArrangedSubview(makeSecondaryButton(
                title: L10n.t("Re-check", vi: "Kiểm tra lại"),
                action: #selector(handleRecheckTailscale)
            ))
            dynamicContainer.addArrangedSubview(row)
            nextButton.isEnabled = false
        } else if let url = st?.serveURL ?? getTailscaleURL() {
            updateBadge(
                granted: true,
                yesText: L10n.t("✓ Secure HTTPS Active", vi: "✓ HTTPS an toàn đã bật"),
                noText: ""
            )
            let label = NSTextField(labelWithString: url.absoluteString)
            label.font = .monospacedSystemFont(ofSize: 12, weight: .medium)
            label.textColor = .labelColor
            label.alignment = .center
            dynamicContainer.addArrangedSubview(label)
            dynamicContainer.addArrangedSubview(makeSecondaryButton(
                title: L10n.t("Re-check", vi: "Kiểm tra lại"),
                action: #selector(handleRecheckTailscale)
            ))
            nextButton.title = L10n.t("Continue", vi: "Tiếp tục")
            nextButton.isEnabled = true
        } else {
            updateBadge(
                granted: false,
                yesText: "",
                noText: L10n.t("○ Tailscale ready — HTTPS not enabled yet", vi: "○ Tailscale sẵn sàng — chưa bật HTTPS")
            )
            let row = NSStackView()
            row.orientation = .horizontal
            row.spacing = 10
            row.addArrangedSubview(makePrimaryButton(
                title: L10n.t("Enable Secure HTTPS", vi: "Bật HTTPS an toàn"),
                action: #selector(handleEnableServe)
            ))
            row.addArrangedSubview(makeSecondaryButton(
                title: L10n.t("Re-check", vi: "Kiểm tra lại"),
                action: #selector(handleRecheckTailscale)
            ))
            dynamicContainer.addArrangedSubview(row)

            if let errText = tailscaleErrorText, !errText.isEmpty {
                let errLabel = NSTextField(wrappingLabelWithString: errText)
                errLabel.font = .systemFont(ofSize: 11.5)
                errLabel.textColor = .systemOrange
                errLabel.alignment = .center
                errLabel.translatesAutoresizingMaskIntoConstraints = false
                errLabel.widthAnchor.constraint(equalToConstant: 420).isActive = true
                dynamicContainer.addArrangedSubview(errLabel)
            }
            if tailscaleEnableURL != nil {
                dynamicContainer.addArrangedSubview(makeSecondaryButton(
                    title: L10n.t("Enable HTTPS in Tailscale Admin", vi: "Bật HTTPS trên Tailscale Admin"),
                    action: #selector(handleOpenTailscaleHTTPSAdmin)
                ))
            }
            nextButton.isEnabled = false
        }
        nextButton.title = L10n.t("Continue", vi: "Tiếp tục")
    }

    private func renderStepPairAndFinish() {
        cardTitle.stringValue = L10n.t("Launch at Login & Pair iPhone", vi: "Tự chạy khi đăng nhập & Ghép nối iPhone")
        cardBody.stringValue = L10n.t(
            "Scan the QR code with iPhone Camera (with Tailscale connected), or set a 6-digit PIN for quick Home Screen PWA sign-in.",
            vi: "Quét mã QR bằng Camera iPhone (khi đang bật Tailscale), hoặc đặt mã PIN 6 số để mở nhanh từ màn hình chính."
        )
        statusBadge.stringValue = ""

        // Login item toggle
        let loginCheck = NSButton(
            checkboxWithTitle: L10n.t("Start MacRemote automatically at login", vi: "Tự mở MacRemote khi đăng nhập macOS"),
            target: self,
            action: #selector(handleToggleLoginItem(_:))
        )
        loginCheck.state = SystemIntegration.isLaunchAtLoginEnabled() ? .on : .off
        dynamicContainer.addArrangedSubview(loginCheck)

        // Pairing URL + QR
        let envFile = runtimeURL.appendingPathComponent("daemon/.env")
        let tok = RuntimeBootstrap.readEnvValue(key: "MAC_REMOTE_TOKEN", envFile: envFile) ?? ""
        let hp = getHostPort()
        let baseURL = (getTailscaleURL()?.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/")))
            ?? "http://\(hp.host):\(hp.port)"
        urlCaptionLabel.stringValue = baseURL
        if !tok.isEmpty {
            qrImageView.image = PairingWindowController.makeQRImage(from: "\(baseURL)/#token=\(tok)", size: 148)
        }
        dynamicContainer.addArrangedSubview(qrImageView)
        dynamicContainer.addArrangedSubview(urlCaptionLabel)

        // PIN row
        let pinRow = NSStackView()
        pinRow.orientation = .horizontal
        pinRow.spacing = 6
        pinRow.alignment = .centerY
        pinRow.addArrangedSubview(pinSecureField)
        pinRow.addArrangedSubview(pinPlainField)
        pinRow.addArrangedSubview(pinToggleButton)
        pinRow.addArrangedSubview(makeSecondaryButton(
            title: L10n.t("Save PIN", vi: "Lưu PIN"),
            action: #selector(handleSavePin)
        ))
        dynamicContainer.addArrangedSubview(pinRow)
        dynamicContainer.addArrangedSubview(pinFeedbackLabel)

        nextButton.title = L10n.t("Done", vi: "Hoàn tất")
        nextButton.isEnabled = true
    }

    // MARK: - Actions

    @objc private func handleGrantAccessibility() {
        _ = SystemIntegration.requestAccessibility(openSettings: true)
        pollLiveState()
    }

    @objc private func handleGrantScreenRecording() {
        _ = SystemIntegration.requestScreenRecording(openSettings: true)
        pollLiveState()
    }

    @objc private func handleRelaunchAndResume() {
        UserDefaults.standard.set(2, forKey: Self.resumeStepKey)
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
        if currentStep == 2 { renderCurrentStep() }
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let status = SystemIntegration.probeTailscaleStatus()
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.tailscaleBusy = false
                self.lastTailscaleStatus = status
                self.onTailscaleURLUpdated(status.serveURL)
                if self.currentStep == 2 {
                    self.renderCurrentStep()
                }
            }
        }
    }

    @objc private func handleDownloadTailscale() {
        SystemIntegration.openTailscaleDownload()
    }

    @objc private func handleOpenTailscale() {
        SystemIntegration.openTailscaleApp()
    }

    @objc private func handleRecheckTailscale() {
        refreshTailscale()
    }

    @objc private func handleEnableServe() {
        let port = getHostPort().port
        tailscaleBusy = true
        tailscaleErrorText = nil
        tailscaleEnableURL = nil
        renderCurrentStep()
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let result = SystemIntegration.enableServe(port: port)
            let updatedStatus = SystemIntegration.probeTailscaleStatus()
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.tailscaleBusy = false
                self.lastTailscaleStatus = updatedStatus
                switch result {
                case .success(let url):
                    self.onTailscaleURLUpdated(url)
                case .failure(let err):
                    if case .httpsDisabled(let link, let msg) = err {
                        self.tailscaleEnableURL = link
                        self.tailscaleErrorText = msg
                    } else {
                        self.tailscaleErrorText = err.displayMessage
                    }
                }
                if self.currentStep == 2 {
                    self.renderCurrentStep()
                }
            }
        }
    }

    @objc private func handleOpenTailscaleHTTPSAdmin() {
        if let url = tailscaleEnableURL {
            NSWorkspace.shared.open(url)
        }
    }

    @objc private func handleToggleLoginItem(_ sender: NSButton) {
        let wantEnable = sender.state == .on
        do {
            try SystemIntegration.setLaunchAtLogin(enabled: wantEnable)
        } catch {
            sender.state = SystemIntegration.isLaunchAtLoginEnabled() ? .on : .off
            pinFeedbackLabel.textColor = .systemRed
            pinFeedbackLabel.stringValue = error.localizedDescription
        }
    }

    @objc private func togglePinVisibility() {
        let value = pinVisible ? pinPlainField.stringValue : pinSecureField.stringValue
        pinVisible.toggle()
        if pinVisible {
            pinPlainField.stringValue = value
            pinSecureField.isHidden = true
            pinPlainField.isHidden = false
            pinToggleButton.image = NSImage(systemSymbolName: "eye.slash", accessibilityDescription: L10n.t("Hide PIN", vi: "Ẩn mã PIN"))
            window?.makeFirstResponder(pinPlainField)
        } else {
            pinSecureField.stringValue = value
            pinPlainField.isHidden = true
            pinSecureField.isHidden = false
            pinToggleButton.image = NSImage(systemSymbolName: "eye", accessibilityDescription: L10n.t("Show PIN", vi: "Hiện mã PIN"))
            window?.makeFirstResponder(pinSecureField)
        }
    }

    @objc private func handleSavePin() {
        let raw = pinVisible ? pinPlainField.stringValue : pinSecureField.stringValue
        let digits = raw.filter(\.isNumber)
        if digits.count != 6 {
            pinFeedbackLabel.textColor = .systemRed
            pinFeedbackLabel.stringValue = L10n.t("Enter exactly 6 digits (0–9).", vi: "Nhập đúng 6 chữ số (0–9).")
            return
        }
        PairingWindowController.submitPin(digits, runtimeURL: runtimeURL, hostPort: getHostPort()) { [weak self] res in
            guard let self = self else { return }
            switch res {
            case .success:
                self.pinSecureField.stringValue = ""
                self.pinPlainField.stringValue = ""
                self.pinFeedbackLabel.textColor = .systemGreen
                self.pinFeedbackLabel.stringValue = L10n.t("6-digit PIN saved!", vi: "Đã lưu mã PIN 6 số!")
            case .failure(let err):
                self.pinFeedbackLabel.textColor = .systemRed
                self.pinFeedbackLabel.stringValue = err.message
            }
        }
    }

    @objc private func goBack() {
        if currentStep > 0 {
            currentStep -= 1
            renderCurrentStep()
            if currentStep == 2 { refreshTailscale() }
        }
    }

    @objc private func goNext() {
        if currentStep < 3 {
            currentStep += 1
            renderCurrentStep()
            if currentStep == 2 { refreshTailscale() }
        } else {
            UserDefaults.standard.set(true, forKey: Self.completedKey)
            UserDefaults.standard.removeObject(forKey: Self.resumeStepKey)
            stopPolling()
            window?.close()
        }
    }
}
