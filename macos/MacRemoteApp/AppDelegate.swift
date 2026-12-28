import AppKit
import Foundation

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    let paths: RuntimePaths
    private var host: String
    private var port: Int
    private var version: String

    private var statusItem: NSStatusItem!
    private let menu = NSMenu()
    private let headerItem = NSMenuItem(title: "MacRemote", action: nil, keyEquivalent: "")
    private let stateItem = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let permItem = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let tailscaleInfoItem = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let openLocalItem = NSMenuItem(
        title: L10n.t("Open Control Page", vi: "Mở trang điều khiển"),
        action: #selector(openLocalControlPage),
        keyEquivalent: "o"
    )
    private let openTailscaleItem = NSMenuItem(
        title: L10n.t("Open via Tailscale HTTPS", vi: "Mở qua Tailscale HTTPS"),
        action: #selector(openTailscaleControlPage),
        keyEquivalent: ""
    )
    private let pairPhoneItem = NSMenuItem(
        title: L10n.t("6-Digit PIN & Pairing…", vi: "Cài mã PIN 6 số / Ghép nối…"),
        action: #selector(openPairingWindow),
        keyEquivalent: "p"
    )
    private let setupWizardItem = NSMenuItem(
        title: L10n.t("Setup Wizard…", vi: "Hướng dẫn thiết lập…"),
        action: #selector(openOnboardingWizard),
        keyEquivalent: ""
    )
    private let restartItem = NSMenuItem(
        title: L10n.t("Restart Daemon", vi: "Khởi động lại daemon"),
        action: #selector(restartDaemon),
        keyEquivalent: "r"
    )
    private let loginItemToggle = NSMenuItem(
        title: L10n.t("Launch at Login", vi: "Mở cùng macOS"),
        action: #selector(toggleLaunchAtLogin),
        keyEquivalent: ""
    )
    private let permActionItem = NSMenuItem(
        title: L10n.t("Check / Grant macOS Permissions…", vi: "Kiểm tra / Cấp quyền macOS…"),
        action: #selector(checkPermissions),
        keyEquivalent: ""
    )
    private let logsItem = NSMenuItem(
        title: L10n.t("Open Logs Folder", vi: "Mở thư mục Log"),
        action: #selector(openLogsFolder),
        keyEquivalent: ""
    )
    private let checkUpdatesItem = NSMenuItem(
        title: L10n.t("Check for Updates…", vi: "Kiểm tra cập nhật…"),
        action: #selector(checkForUpdates),
        keyEquivalent: ""
    )
    private let quitItem = NSMenuItem(
        title: L10n.t("Quit MacRemote", vi: "Thoát MacRemote"),
        action: #selector(quitApp),
        keyEquivalent: "q"
    )

    private var child: Process?
    private var isShuttingDown = false
    private var isRestarting = false
    private var lastExitCode: Int32?
    private var healthOK = false
    private var tailscaleURL: URL?
    private var restartDelaySec: TimeInterval = 1.0
    private var healthTimer: Timer?
    private var pairingWindow: PairingWindowController?
    private var onboardingWindow: OnboardingWindowController?
    private var updateManager: UpdateManager?
    private var availableUpdateVersion: String?
    private let forceOpenOnboarding: Bool
    private var sigTermSource: DispatchSourceSignal?
    private var sigIntSource: DispatchSourceSignal?

    init(paths: RuntimePaths, host: String, port: Int, version: String, forceOpenOnboarding: Bool = false) {
        self.paths = paths
        self.host = host
        self.port = port
        self.version = version
        self.forceOpenOnboarding = forceOpenOnboarding
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        setupMainMenu()
        setupMenuBar()
        installSignalHandlers()
        startDaemon()
        probeHealth()
        setupUpdateManager()
        evaluateFirstRunOnboarding()
        healthTimer = Timer.scheduledTimer(withTimeInterval: 5.0, repeats: true) { [weak self] _ in
            self?.probeHealth()
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 15.0) { [weak self] in
            self?.updateManager?.runPassiveCheckIfDue()
        }
    }

    private func setupUpdateManager() {
        updateManager = UpdateManager(
            paths: paths,
            getHostPort: { [weak self] in
                guard let self = self else { return ("127.0.0.1", 8765) }
                return RuntimeBootstrap.resolveHostAndPort(runtimeURL: self.paths.runtimeURL)
            },
            onRestartRequested: { [weak self] in
                self?.restartDaemon()
            },
            onUpdateAvailable: { [weak self] manifest in
                self?.availableUpdateVersion = manifest?.version
                self?.refreshMenuUI()
            }
        )
    }

    private func evaluateFirstRunOnboarding() {
        let defaults = UserDefaults.standard
        if forceOpenOnboarding {
            showOnboarding(startingAt: nil)
            probeTailscaleURL()
            return
        }
        if defaults.object(forKey: OnboardingWindowController.resumeStepKey) != nil {
            let resume = defaults.integer(forKey: OnboardingWindowController.resumeStepKey)
            defaults.removeObject(forKey: OnboardingWindowController.resumeStepKey)
            showOnboarding(startingAt: resume)
            probeTailscaleURL()
            return
        }
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let status = SystemIntegration.probeTailscaleStatus()
            DispatchQueue.main.async {
                guard let self = self else { return }
                self.tailscaleURL = status.serveURL
                self.refreshMenuUI()
                let ax = SystemIntegration.isAccessibilityGranted()
                let sr = SystemIntegration.isScreenRecordingGranted()
                let completed = defaults.bool(forKey: OnboardingWindowController.completedKey)
                if ax && sr && status.serveURL != nil {
                    defaults.set(true, forKey: OnboardingWindowController.completedKey)
                } else if !completed {
                    self.showOnboarding(startingAt: nil)
                }
            }
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openLocalControlPage()
        return false
    }

    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        refreshMenuUI()
        let dockMenu = NSMenu()
        let dockState = NSMenuItem(title: stateItem.title, action: nil, keyEquivalent: "")
        dockState.isEnabled = false
        let dockPerms = NSMenuItem(title: permItem.title, action: nil, keyEquivalent: "")
        dockPerms.isEnabled = false
        dockMenu.addItem(dockState)
        dockMenu.addItem(dockPerms)
        dockMenu.addItem(.separator())

        let openItem = NSMenuItem(
            title: L10n.t("Open Control Page", vi: "Mở trang điều khiển"),
            action: #selector(openLocalControlPage),
            keyEquivalent: ""
        )
        openItem.target = self
        dockMenu.addItem(openItem)

        if let tsURL = tailscaleURL {
            let tsItem = NSMenuItem(
                title: L10n.f("Open via Tailscale (%@)", vi: "Mở qua Tailscale (%@)", tsURL.host ?? "HTTPS"),
                action: #selector(openTailscaleControlPage),
                keyEquivalent: ""
            )
            tsItem.target = self
            dockMenu.addItem(tsItem)
        }

        let pairDockItem = NSMenuItem(
            title: L10n.t("6-Digit PIN & Pairing…", vi: "Cài mã PIN 6 số / Ghép nối…"),
            action: #selector(openPairingWindow),
            keyEquivalent: ""
        )
        pairDockItem.target = self
        dockMenu.addItem(pairDockItem)

        let wizardDockItem = NSMenuItem(
            title: L10n.t("Setup Wizard…", vi: "Hướng dẫn thiết lập…"),
            action: #selector(openOnboardingWizard),
            keyEquivalent: ""
        )
        wizardDockItem.target = self
        dockMenu.addItem(wizardDockItem)

        let restartDockItem = NSMenuItem(
            title: L10n.t("Restart Daemon", vi: "Khởi động lại daemon"),
            action: #selector(restartDaemon),
            keyEquivalent: ""
        )
        restartDockItem.target = self
        dockMenu.addItem(restartDockItem)
        return dockMenu
    }

    private func setupMainMenu() {
        let mainMenu = NSMenu()
        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu(title: "MacRemote")
        appMenuItem.submenu = appMenu

        let openItem = NSMenuItem(
            title: L10n.t("Open Control Page", vi: "Mở trang điều khiển"),
            action: #selector(openLocalControlPage),
            keyEquivalent: "o"
        )
        openItem.target = self
        let pairAppItem = NSMenuItem(
            title: L10n.t("6-Digit PIN & Pairing…", vi: "Cài mã PIN 6 số / Ghép nối…"),
            action: #selector(openPairingWindow),
            keyEquivalent: "p"
        )
        pairAppItem.target = self
        let restartAppItem = NSMenuItem(
            title: L10n.t("Restart Daemon", vi: "Khởi động lại daemon"),
            action: #selector(restartDaemon),
            keyEquivalent: "r"
        )
        restartAppItem.target = self
        let updateAppItem = NSMenuItem(
            title: L10n.t("Check for Updates…", vi: "Kiểm tra cập nhật…"),
            action: #selector(checkForUpdates),
            keyEquivalent: ""
        )
        updateAppItem.target = self
        let quitAppItem = NSMenuItem(
            title: L10n.t("Quit MacRemote", vi: "Thoát MacRemote"),
            action: #selector(quitApp),
            keyEquivalent: "q"
        )
        quitAppItem.target = self

        appMenu.addItem(openItem)
        appMenu.addItem(pairAppItem)
        appMenu.addItem(restartAppItem)
        appMenu.addItem(updateAppItem)
        appMenu.addItem(.separator())
        appMenu.addItem(quitAppItem)
        NSApp.mainMenu = mainMenu
    }

    func applicationWillTerminate(_ notification: Notification) {
        isShuttingDown = true
        healthTimer?.invalidate()
        stopDaemonSync()
    }

    private func makeMonochromeMenuIcon(active: Bool) -> NSImage {
        let size = NSSize(width: 18, height: 18)
        let image = NSImage(size: size, flipped: true) { _ in
            let color: NSColor = active ? .labelColor : .tertiaryLabelColor
            color.setStroke()
            color.setFill()

            let tip = NSPoint(x: 7.4, y: 7.4)

            let innerArc = NSBezierPath()
            innerArc.lineWidth = 1.3
            innerArc.lineCapStyle = .round
            innerArc.appendArc(withCenter: tip, radius: 2.9, startAngle: 148, endAngle: 326, clockwise: false)
            innerArc.stroke()

            let outerArc = NSBezierPath()
            outerArc.lineWidth = 1.3
            outerArc.lineCapStyle = .round
            outerArc.appendArc(withCenter: tip, radius: 5.1, startAngle: 146, endAngle: 328, clockwise: false)
            outerArc.stroke()

            let cursor = NSBezierPath()
            cursor.lineWidth = 0.7
            cursor.lineJoinStyle = .round
            cursor.move(to: tip)
            cursor.line(to: NSPoint(x: 7.4, y: 14.3))
            cursor.line(to: NSPoint(x: 9.5, y: 12.2))
            cursor.line(to: NSPoint(x: 11.1, y: 15.0))
            cursor.line(to: NSPoint(x: 12.6, y: 14.2))
            cursor.line(to: NSPoint(x: 11.0, y: 11.4))
            cursor.line(to: NSPoint(x: 13.8, y: 10.9))
            cursor.close()
            cursor.fill()
            cursor.stroke()

            return true
        }
        image.isTemplate = true
        image.accessibilityDescription = "MacRemote"
        return image
    }

    private func setupMenuBar() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let btn = statusItem.button {
            btn.image = makeMonochromeMenuIcon(active: true)
            btn.toolTip = "MacRemote"
        }

        menu.delegate = self
        headerItem.isEnabled = false
        stateItem.isEnabled = false
        permItem.isEnabled = false
        tailscaleInfoItem.isEnabled = false
        tailscaleInfoItem.isHidden = true

        openLocalItem.target = self
        openTailscaleItem.target = self
        openTailscaleItem.isHidden = true
        pairPhoneItem.target = self
        setupWizardItem.target = self
        restartItem.target = self
        loginItemToggle.target = self
        permActionItem.target = self
        checkUpdatesItem.target = self
        logsItem.target = self
        quitItem.target = self

        menu.addItem(headerItem)
        menu.addItem(stateItem)
        menu.addItem(permItem)
        menu.addItem(tailscaleInfoItem)
        menu.addItem(.separator())
        menu.addItem(openLocalItem)
        menu.addItem(openTailscaleItem)
        menu.addItem(pairPhoneItem)
        menu.addItem(setupWizardItem)
        menu.addItem(restartItem)
        menu.addItem(.separator())
        menu.addItem(loginItemToggle)
        menu.addItem(permActionItem)
        menu.addItem(checkUpdatesItem)
        menu.addItem(logsItem)
        menu.addItem(.separator())
        menu.addItem(quitItem)

        statusItem.menu = menu
        refreshMenuUI()
    }

    func menuWillOpen(_ menu: NSMenu) {
        refreshMenuUI()
        probeHealth()
        probeTailscaleURL()
    }

    private func refreshMenuUI() {
        let hp = RuntimeBootstrap.resolveHostAndPort(runtimeURL: paths.runtimeURL)
        host = hp.host
        port = hp.port
        version = RuntimeBootstrap.resolveVersion(runtimeURL: paths.runtimeURL)

        headerItem.title = "MacRemote v\(version)"
        let running = child?.isRunning == true
        if running && healthOK {
            stateItem.title = L10n.f("Status: ● Running (%@:%d)", vi: "Trạng thái: ● Đang chạy (%@:%d)", host, port)
        } else if running {
            stateItem.title = L10n.f("Status: ◐ Starting (%@:%d)…", vi: "Trạng thái: ◐ Đang khởi động (%@:%d)…", host, port)
        } else if let code = lastExitCode {
            stateItem.title = L10n.f("Status: ○ Stopped (exit %d)", vi: "Trạng thái: ○ Tạm dừng (mã %d)", code)
        } else {
            stateItem.title = L10n.t("Status: ○ Not running", vi: "Trạng thái: ○ Không chạy")
        }

        let ax = SystemIntegration.isAccessibilityGranted()
        let sr = SystemIntegration.isScreenRecordingGranted()
        permItem.title = L10n.f(
            "Permissions: Accessibility %@ · Screen %@",
            vi: "Quyền: Accessibility %@ · Screen %@",
            ax ? "✓" : "✕",
            sr ? "✓" : "✕"
        )

        loginItemToggle.state = SystemIntegration.isLaunchAtLoginEnabled() ? .on : .off

        if let newVer = availableUpdateVersion {
            checkUpdatesItem.title = L10n.f("Update Available (v%@)…", vi: "Có bản mới (v%@)…", newVer)
        } else {
            checkUpdatesItem.title = L10n.t("Check for Updates…", vi: "Kiểm tra cập nhật…")
        }

        if let tsURL = tailscaleURL {
            tailscaleInfoItem.title = "Tailscale: \(tsURL.absoluteString)"
            tailscaleInfoItem.isHidden = false
            openTailscaleItem.isHidden = false
        } else {
            tailscaleInfoItem.isHidden = true
            openTailscaleItem.isHidden = true
        }

        if let btn = statusItem.button {
            btn.appearsDisabled = !(running && healthOK)
        }
    }

    private func installSignalHandlers() {
        let makeHandler: (Int32) -> DispatchSourceSignal = { [weak self] sig in
            signal(sig, SIG_IGN)
            let src = DispatchSource.makeSignalSource(signal: sig, queue: .main)
            src.setEventHandler {
                guard let self = self else { return }
                self.isShuttingDown = true
                self.stopDaemonSync()
                NSApp.terminate(nil)
            }
            src.resume()
            return src
        }
        sigTermSource = makeHandler(SIGTERM)
        sigIntSource = makeHandler(SIGINT)
    }

    func startDaemon() {
        if isShuttingDown { return }
        if let existing = child, existing.isRunning { return }

        guard let pythonURL = RuntimeBootstrap.resolvePythonExecutable(paths: paths) else {
            fputs("ERROR: Python executable not found in \(paths.runtimeURL.path)\n", stderr)
            lastExitCode = 127
            healthOK = false
            refreshMenuUI()
            return
        }

        let proc = Process()
        proc.executableURL = pythonURL
        proc.arguments = ["-m", "daemon"]
        proc.currentDirectoryURL = paths.runtimeURL
        proc.standardInput = FileHandle.nullDevice
        proc.standardOutput = FileHandle.standardOutput
        proc.standardError = FileHandle.standardError

        var env = ProcessInfo.processInfo.environment
        if env["PATH"] == nil || env["PATH"]?.isEmpty == true {
            env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        }
        let bundledHelper = paths.bundleURL
            .appendingPathComponent("Contents/Helpers/macremote-capture").path
        if (env["MACREMOTE_HELPER_PATH"] ?? "").isEmpty,
           FileManager.default.isExecutableFile(atPath: bundledHelper) {
            env["MACREMOTE_HELPER_PATH"] = bundledHelper
        }
        proc.environment = env

        proc.terminationHandler = { [weak self] finished in
            DispatchQueue.main.async {
                guard let self = self else { return }
                if self.child === finished {
                    self.child = nil
                }
                self.lastExitCode = finished.terminationStatus
                self.healthOK = false
                self.refreshMenuUI()

                if self.isShuttingDown {
                    return
                }
                if self.isRestarting {
                    self.isRestarting = false
                    self.restartDelaySec = 1.0
                    self.startDaemon()
                    self.probeHealth()
                    return
                }
                let delay = self.restartDelaySec
                self.restartDelaySec = min(self.restartDelaySec * 2.0, 10.0)
                DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                    self?.startDaemon()
                    self?.probeHealth()
                }
            }
        }

        do {
            try proc.run()
            child = proc
            lastExitCode = nil
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in
                self?.probeHealth()
            }
        } catch {
            fputs("ERROR: Failed to launch daemon: \(error.localizedDescription)\n", stderr)
            healthOK = false
        }
        refreshMenuUI()
    }

    func stopDaemonSync() {
        guard let proc = child, proc.isRunning else {
            child = nil
            return
        }
        proc.terminate()
        let deadline = Date().addingTimeInterval(2.5)
        while proc.isRunning && Date() < deadline {
            RunLoop.current.run(mode: .default, before: Date().addingTimeInterval(0.05))
        }
        if proc.isRunning {
            kill(proc.processIdentifier, SIGKILL)
        }
        child = nil
        healthOK = false
    }

    func probeHealth() {
        guard child?.isRunning == true else {
            healthOK = false
            refreshMenuUI()
            return
        }
        guard let url = URL(string: "http://\(host):\(port)/health") else { return }
        var req = URLRequest(url: url, timeoutInterval: 1.5)
        req.cachePolicy = .reloadIgnoringLocalCacheData
        URLSession.shared.dataTask(with: req) { [weak self] _, resp, err in
            let ok = err == nil && (resp as? HTTPURLResponse)?.statusCode == 200
            DispatchQueue.main.async {
                guard let self = self else { return }
                let changed = self.healthOK != ok
                self.healthOK = ok
                if ok { self.restartDelaySec = 1.0 }
                if changed { self.refreshMenuUI() }
            }
        }.resume()
    }

    func probeTailscaleURL() {
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let status = SystemIntegration.probeTailscaleStatus()
            DispatchQueue.main.async {
                self?.tailscaleURL = status.serveURL
                self?.refreshMenuUI()
            }
        }
    }

    @objc private func openLocalControlPage() {
        let hp = RuntimeBootstrap.resolveHostAndPort(runtimeURL: paths.runtimeURL)
        let envFile = paths.runtimeURL.appendingPathComponent("daemon/.env")
        if let tok = RuntimeBootstrap.readEnvValue(key: "MAC_REMOTE_TOKEN", envFile: envFile), !tok.isEmpty,
           let url = URL(string: "http://\(hp.host):\(hp.port)/#token=\(tok)") {
            NSWorkspace.shared.open(url)
            return
        }
        if let url = URL(string: "http://\(hp.host):\(hp.port)/") {
            NSWorkspace.shared.open(url)
        }
    }

    @objc private func openPairingWindow() {
        if pairingWindow == nil {
            pairingWindow = PairingWindowController(
                runtimeURL: paths.runtimeURL,
                getHostPort: { [weak self] in
                    guard let self = self else { return ("127.0.0.1", 8765) }
                    return RuntimeBootstrap.resolveHostAndPort(runtimeURL: self.paths.runtimeURL)
                },
                getTailscaleURL: { [weak self] in self?.tailscaleURL }
            )
        }
        pairingWindow?.present()
    }

    @objc private func openOnboardingWizard() {
        showOnboarding(startingAt: nil)
    }

    private func showOnboarding(startingAt step: Int?) {
        if onboardingWindow == nil {
            onboardingWindow = OnboardingWindowController(
                runtimeURL: paths.runtimeURL,
                getHostPort: { [weak self] in
                    guard let self = self else { return ("127.0.0.1", 8765) }
                    return RuntimeBootstrap.resolveHostAndPort(runtimeURL: self.paths.runtimeURL)
                },
                getTailscaleURL: { [weak self] in self?.tailscaleURL },
                onTailscaleURLUpdated: { [weak self] url in
                    self?.tailscaleURL = url
                    self?.refreshMenuUI()
                },
                onRelaunchRequested: { [weak self] in
                    self?.quitApp()
                }
            )
        }
        onboardingWindow?.present(startingAt: step)
    }

    @objc private func openTailscaleControlPage() {
        if let url = tailscaleURL {
            NSWorkspace.shared.open(url)
        }
    }

    @objc private func toggleLaunchAtLogin() {
        let wantEnable = !SystemIntegration.isLaunchAtLoginEnabled()
        do {
            try SystemIntegration.setLaunchAtLogin(enabled: wantEnable)
        } catch {
            let alert = NSAlert()
            alert.alertStyle = .warning
            alert.messageText = L10n.t("Could not update Launch at Login", vi: "Không thể đổi tuỳ chọn mở cùng macOS")
            alert.informativeText = error.localizedDescription
            alert.runModal()
        }
        refreshMenuUI()
    }

    @objc func restartDaemon() {
        if let proc = child, proc.isRunning {
            isRestarting = true
            healthOK = false
            refreshMenuUI()
            let pid = proc.processIdentifier
            proc.terminate()
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) {
                if proc.isRunning {
                    kill(pid, SIGKILL)
                }
            }
        } else {
            restartDelaySec = 1.0
            startDaemon()
        }
    }

    @objc private func checkPermissions() {
        _ = SystemIntegration.requestMacPermissions()
        refreshMenuUI()
    }

    @objc private func checkForUpdates() {
        updateManager?.checkForUpdatesInteractive()
    }

    @objc private func openLogsFolder() {
        try? FileManager.default.createDirectory(at: paths.logDirURL, withIntermediateDirectories: true)
        NSWorkspace.shared.open(paths.logDirURL)
    }

    @objc private func quitApp() {
        isShuttingDown = true
        stopDaemonSync()
        NSApp.terminate(nil)
    }
}
