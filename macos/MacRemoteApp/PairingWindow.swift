import AppKit
import CoreImage
import Foundation

struct PinSubmitError: Error {
    let message: String
}

final class PairingWindowController: NSWindowController {
    private let runtimeURL: URL
    private let getHostPort: () -> (host: String, port: Int)
    private let getTailscaleURL: () -> URL?

    private let pinStatusLabel = NSTextField(labelWithString: "")
    private let pinSecureField = NSSecureTextField()
    private let pinPlainField = NSTextField()
    private let pinToggleButton = NSButton()
    private var pinVisible = false
    private let qrView = NSImageView()
    private let urlLabel = NSTextField(labelWithString: "")
    private let statusLabel = NSTextField(labelWithString: "")

    init(
        runtimeURL: URL,
        getHostPort: @escaping () -> (host: String, port: Int),
        getTailscaleURL: @escaping () -> URL?
    ) {
        self.runtimeURL = runtimeURL
        self.getHostPort = getHostPort
        self.getTailscaleURL = getTailscaleURL

        let win = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 420, height: 530),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        win.title = L10n.t("6-Digit PIN & Pairing — MacRemote", vi: "Cài mã PIN 6 số — MacRemote")
        win.isReleasedWhenClosed = false
        win.backgroundColor = .windowBackgroundColor
        win.center()
        super.init(window: win)
        setupUI()
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) not implemented")
    }

    private func setupUI() {
        guard let contentView = window?.contentView else { return }
        let stack = NSStackView()
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 11
        stack.translatesAutoresizingMaskIntoConstraints = false
        contentView.addSubview(stack)

        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 20),
            stack.leadingAnchor.constraint(equalTo: contentView.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -24),
        ])

        let title = NSTextField(labelWithString: L10n.t(
            "Set a 6-digit PIN for iPhone sign-in",
            vi: "Cài sẵn mã PIN 6 số để mở trên iPhone"
        ))
        title.font = .systemFont(ofSize: 15, weight: .semibold)
        title.textColor = .labelColor

        let sub = NSTextField(wrappingLabelWithString: L10n.t(
            "Choose a 6-digit PIN. When opening MacRemote on your iPhone, enter it to pair right away (stored securely as a salted hash on this Mac).",
            vi: "Đặt mã 6 chữ số cố định của bạn. Khi mở MacRemote trên iPhone, chỉ cần nhập đúng 6 số này (được băm an toàn trên máy Mac)."
        ))
        sub.font = .systemFont(ofSize: 12)
        sub.textColor = .secondaryLabelColor
        sub.alignment = .center

        pinStatusLabel.font = .systemFont(ofSize: 12.5, weight: .medium)
        pinStatusLabel.textColor = .labelColor
        pinStatusLabel.stringValue = L10n.t("PIN status: checking…", vi: "Trạng thái PIN: đang kiểm tra…")

        let pinRow = NSStackView()
        pinRow.orientation = .horizontal
        pinRow.alignment = .centerY
        pinRow.spacing = 6

        for field in [pinSecureField, pinPlainField] {
            field.placeholderString = L10n.t("6 digits (e.g. 246810)", vi: "Nhập 6 chữ số (vd: 246810)")
            field.font = .monospacedDigitSystemFont(ofSize: 22, weight: .bold)
            field.alignment = .center
            field.translatesAutoresizingMaskIntoConstraints = false
            NSLayoutConstraint.activate([
                field.widthAnchor.constraint(equalToConstant: 210),
                field.heightAnchor.constraint(equalToConstant: 36),
            ])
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

        pinRow.addArrangedSubview(pinSecureField)
        pinRow.addArrangedSubview(pinPlainField)
        pinRow.addArrangedSubview(pinToggleButton)

        let pinBtnRow = NSStackView()
        pinBtnRow.orientation = .horizontal
        pinBtnRow.spacing = 8
        let btnSavePin = NSButton(
            title: L10n.t("Save 6-Digit PIN", vi: "Lưu mã PIN 6 số"),
            target: self,
            action: #selector(savePin)
        )
        btnSavePin.bezelStyle = .rounded
        btnSavePin.keyEquivalent = "\r"
        let btnClearPin = NSButton(
            title: L10n.t("Disable PIN", vi: "Tắt mã PIN"),
            target: self,
            action: #selector(clearPin)
        )
        btnClearPin.bezelStyle = .rounded
        pinBtnRow.addArrangedSubview(btnSavePin)
        pinBtnRow.addArrangedSubview(btnClearPin)

        let divider = NSBox()
        divider.boxType = .separator
        divider.translatesAutoresizingMaskIntoConstraints = false
        divider.widthAnchor.constraint(equalToConstant: 350).isActive = true

        let qrHint = NSTextField(labelWithString: L10n.t(
            "Or scan QR with iPhone Camera:",
            vi: "Hoặc quét QR bằng Camera iPhone:"
        ))
        qrHint.font = .systemFont(ofSize: 12)
        qrHint.textColor = .secondaryLabelColor

        qrView.imageScaling = .scaleProportionallyUpOrDown
        qrView.wantsLayer = true
        qrView.layer?.backgroundColor = NSColor.white.cgColor
        qrView.layer?.cornerRadius = 12
        qrView.translatesAutoresizingMaskIntoConstraints = false
        NSLayoutConstraint.activate([
            qrView.widthAnchor.constraint(equalToConstant: 164),
            qrView.heightAnchor.constraint(equalToConstant: 164),
        ])

        urlLabel.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        urlLabel.textColor = .secondaryLabelColor
        urlLabel.lineBreakMode = .byTruncatingMiddle
        urlLabel.alignment = .center

        let btnRow = NSStackView()
        btnRow.orientation = .horizontal
        btnRow.spacing = 8
        let btnCopyLink = NSButton(
            title: L10n.t("Copy Link", vi: "Chép link ghép nối"),
            target: self,
            action: #selector(copyPairingLink)
        )
        btnCopyLink.bezelStyle = .rounded
        let btnCopyTok = NSButton(
            title: L10n.t("Copy Token", vi: "Chép Token"),
            target: self,
            action: #selector(copyToken)
        )
        btnCopyTok.bezelStyle = .rounded
        let btnOpenMac = NSButton(
            title: L10n.t("Open on Mac", vi: "Mở trên Mac"),
            target: self,
            action: #selector(openPairedOnMac)
        )
        btnOpenMac.bezelStyle = .rounded
        btnRow.addArrangedSubview(btnCopyLink)
        btnRow.addArrangedSubview(btnCopyTok)
        btnRow.addArrangedSubview(btnOpenMac)

        statusLabel.font = .systemFont(ofSize: 11.5)
        statusLabel.textColor = .systemGreen
        statusLabel.stringValue = ""

        stack.addArrangedSubview(title)
        stack.addArrangedSubview(sub)
        stack.addArrangedSubview(pinStatusLabel)
        stack.addArrangedSubview(pinRow)
        stack.addArrangedSubview(pinBtnRow)
        stack.addArrangedSubview(divider)
        stack.addArrangedSubview(qrHint)
        stack.addArrangedSubview(qrView)
        stack.addArrangedSubview(urlLabel)
        stack.addArrangedSubview(btnRow)
        stack.addArrangedSubview(statusLabel)
    }

    func present() {
        showWindow(nil)
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
        refreshPairing()
        window?.makeFirstResponder(pinVisible ? pinPlainField : pinSecureField)
    }

    static func makeQRImage(from text: String, size: CGFloat = 164) -> NSImage? {
        guard let data = text.data(using: .utf8),
              let filter = CIFilter(name: "CIQRCodeGenerator") else { return nil }
        filter.setValue(data, forKey: "inputMessage")
        filter.setValue("M", forKey: "inputCorrectionLevel")
        guard let output = filter.outputImage else { return nil }
        let padded = output.transformed(by: CGAffineTransform(scaleX: 8, y: 8))
        let rep = NSCIImageRep(ciImage: padded)
        let img = NSImage(size: NSSize(width: size, height: size))
        img.addRepresentation(rep)
        return img
    }

    static func submitPin(
        _ pinValue: String,
        runtimeURL: URL,
        hostPort: (host: String, port: Int),
        completion: @escaping (Result<Bool, PinSubmitError>) -> Void
    ) {
        let envFile = runtimeURL.appendingPathComponent("daemon/.env")
        guard let tok = RuntimeBootstrap.readEnvValue(key: "MAC_REMOTE_TOKEN", envFile: envFile), !tok.isEmpty else {
            completion(.failure(PinSubmitError(message: L10n.t(
                "MAC_REMOTE_TOKEN not found in daemon/.env",
                vi: "Không tìm thấy MAC_REMOTE_TOKEN trong daemon/.env"
            ))))
            return
        }
        guard let url = URL(string: "http://\(hostPort.host):\(hostPort.port)/api/pair/pin") else { return }
        var req = URLRequest(url: url, timeoutInterval: 4.0)
        req.httpMethod = "POST"
        req.setValue("Bearer \(tok)", forHTTPHeaderField: "Authorization")
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = try? JSONSerialization.data(withJSONObject: ["pin": pinValue])

        URLSession.shared.dataTask(with: req) { data, resp, err in
            DispatchQueue.main.async {
                guard err == nil,
                      let http = resp as? HTTPURLResponse,
                      let data = data,
                      let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
                else {
                    completion(.failure(PinSubmitError(message: L10n.t(
                        "Daemon is not running — check MacRemote status.",
                        vi: "Daemon chưa chạy — hãy kiểm tra trạng thái MacRemote."
                    ))))
                    return
                }
                if http.statusCode != 200 {
                    completion(.failure(PinSubmitError(message: (obj["detail"] as? String) ?? L10n.t("Failed to save PIN", vi: "Lỗi lưu mã PIN"))))
                    return
                }
                let configured = (obj["pin_configured"] as? Bool) ?? false
                completion(.success(configured))
            }
        }.resume()
    }

    private func readToken() -> String? {
        let envFile = runtimeURL.appendingPathComponent("daemon/.env")
        return RuntimeBootstrap.readEnvValue(key: "MAC_REMOTE_TOKEN", envFile: envFile)
    }

    private func hasPinConfigured() -> Bool {
        let envFile = runtimeURL.appendingPathComponent("daemon/.env")
        guard let h = RuntimeBootstrap.readEnvValue(key: "MAC_REMOTE_PIN_HASH", envFile: envFile) else { return false }
        return h.hasPrefix("scrypt$")
    }

    private func makePairingURL() -> String? {
        guard let tok = readToken(), !tok.isEmpty else { return nil }
        if let ts = getTailscaleURL() {
            let base = ts.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
            return "\(base)/#token=\(tok)"
        }
        let hp = getHostPort()
        return "http://\(hp.host):\(hp.port)/#token=\(tok)"
    }

    @objc func refreshPairing() {
        statusLabel.stringValue = ""
        updatePinStatusLabel(configured: hasPinConfigured())
        if let ts = getTailscaleURL() {
            urlLabel.stringValue = ts.absoluteString
        } else {
            let hp = getHostPort()
            urlLabel.stringValue = "http://\(hp.host):\(hp.port)"
        }
        if let pairURL = makePairingURL() {
            qrView.image = Self.makeQRImage(from: pairURL)
        }
    }

    private func updatePinStatusLabel(configured: Bool) {
        if configured {
            pinStatusLabel.stringValue = L10n.t(
                "● 6-digit PIN enabled (enter it on iPhone to connect)",
                vi: "● Đã cài mã PIN 6 số (nhập 6 số trên iPhone để vào ngay)"
            )
            pinStatusLabel.textColor = .systemGreen
        } else {
            pinStatusLabel.stringValue = L10n.t(
                "○ 6-digit PIN not configured",
                vi: "○ Chưa cài mã PIN 6 số"
            )
            pinStatusLabel.textColor = .systemOrange
        }
    }

    private func currentPinInput() -> String {
        return pinVisible ? pinPlainField.stringValue : pinSecureField.stringValue
    }

    private func clearPinInputs() {
        pinSecureField.stringValue = ""
        pinPlainField.stringValue = ""
    }

    @objc private func togglePinVisibility() {
        let value = currentPinInput()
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

    private func handlePinUpdate(_ pinValue: String) {
        Self.submitPin(pinValue, runtimeURL: runtimeURL, hostPort: getHostPort()) { [weak self] result in
            guard let self = self else { return }
            switch result {
            case .success(let configured):
                self.updatePinStatusLabel(configured: configured)
                self.clearPinInputs()
                self.statusLabel.textColor = .systemGreen
                self.statusLabel.stringValue = configured
                    ? L10n.t("6-digit PIN saved! You can now enter it on your iPhone.", vi: "Đã lưu mã PIN 6 số! Giờ bạn có thể nhập trực tiếp trên iPhone.")
                    : L10n.t("6-digit PIN disabled.", vi: "Đã tắt mã PIN 6 số.")
            case .failure(let err):
                self.statusLabel.textColor = .systemRed
                self.statusLabel.stringValue = err.message
            }
        }
    }

    @objc private func savePin() {
        let digits = currentPinInput().filter(\.isNumber)
        if digits.count != 6 {
            statusLabel.textColor = .systemRed
            statusLabel.stringValue = L10n.t(
                "Please enter exactly 6 digits (0–9).",
                vi: "Vui lòng nhập đúng 6 chữ số (0–9)."
            )
            return
        }
        handlePinUpdate(digits)
    }

    @objc private func clearPin() {
        handlePinUpdate("")
    }

    @objc private func copyPairingLink() {
        guard let pairURL = makePairingURL() else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(pairURL, forType: .string)
        statusLabel.textColor = .systemGreen
        statusLabel.stringValue = L10n.t(
            "Copied pairing link (open in iPhone Safari).",
            vi: "Đã chép link ghép nối (dán vào Safari iPhone)."
        )
    }

    @objc private func copyToken() {
        guard let tok = readToken(), !tok.isEmpty else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(tok, forType: .string)
        statusLabel.textColor = .systemGreen
        statusLabel.stringValue = L10n.t(
            "Copied token (for Apple Shortcuts).",
            vi: "Đã chép Token (dùng cho Apple Shortcuts)."
        )
    }

    @objc private func openPairedOnMac() {
        guard let tok = readToken(), !tok.isEmpty else { return }
        let hp = getHostPort()
        if let url = URL(string: "http://\(hp.host):\(hp.port)/#token=\(tok)") {
            NSWorkspace.shared.open(url)
        }
    }
}
