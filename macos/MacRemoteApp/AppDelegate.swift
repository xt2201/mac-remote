import AppKit
import Foundation
import SwiftUI

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSPopoverDelegate {
    let paths: RuntimePaths
    private var host: String
    private var port: Int
    private var version: String

    private var statusItem: NSStatusItem!
    private let popover = NSPopover()
    private let rightClickMenu = NSMenu()
    private var eventMonitor: Any?

    private var appState: AppState!
    private var companionWindow: CompanionWindowController?
    private var pairingWindow: PairingWindowController?
    private var onboardingWindow: OnboardingWindowController?
    private var updateManager: UpdateManager?

    private var child: Process?
    private var isShuttingDown = false
    private var isRestarting = false
    private var restartDelaySec: TimeInterval = 1.0
    private var pollTimer: Timer?
    private var isCompanionVisible = false
    private var isPopoverVisible = false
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
        appState = AppState(paths: paths, host: host, port: port, version: version)
        appState.onOpenCompanion = { [weak self] tab in
            self?.openCompanion(tab: tab)
        }
        appState.onOpenOnboarding = { [weak self] in
            self?.showOnboarding(startingAt: nil)
        }
        appState.onRestartDaemon = { [weak self] in
            self?.restartDaemon()
        }
        appState.onCheckUpdates = { [weak self] in
            self?.checkForUpdates()
        }
        appState.onOpenLogs = { [weak self] in
            self?.openLogsFolder()
        }
        appState.onOpenWebControl = { [weak self] in
            self?.openLocalControlPage()
        }
        appState.onQuitApp = { [weak self] in
            self?.quitApp()
        }
        appState.onActivationPolicyChanged = { [weak self] in
            self?.updateActivationPolicy()
        }
        appState.onMenuIconStateChanged = { [weak self] in
            self?.updateMenuIcon()
        }

        setupMainMenu()
        setupMenuBarPopover()
        installSignalHandlers()
        NotificationCenter.default.addObserver(
            forName: NSWindow.willCloseNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .milliseconds(50))
                self?.updateActivationPolicy()
            }
        }
        updateActivationPolicy()
        startDaemon()
        probeHealth()
        setupUpdateManager()
        evaluateFirstRunOnboarding()
        reschedulePollTimer()

        DispatchQueue.main.asyncAfter(deadline: .now() + 15.0) { [weak self] in
            self?.updateManager?.runPassiveCheckIfDue()
        }
    }

    private func updateActivationPolicy() {
        let hasVisibleWindow =
            isCompanionVisible ||
            (onboardingWindow?.window?.isVisible == true) ||
            (pairingWindow?.window?.isVisible == true)
        if !appState.menuBarOnly || hasVisibleWindow {
            if NSApp.activationPolicy() != .regular {
                NSApp.setActivationPolicy(.regular)
            }
        } else if NSApp.activationPolicy() != .accessory {
            NSApp.setActivationPolicy(.accessory)
        }
    }

    private func reschedulePollTimer() {
        pollTimer?.invalidate()
        let interval: TimeInterval = (isPopoverVisible || isCompanionVisible) ? 3.0 : 15.0
        pollTimer = Timer.scheduledTimer(withTimeInterval: interval, repeats: true) { [weak self] _ in
            Task { @MainActor [weak self] in
                guard let self = self else { return }
                self.probeHealth()
                self.appState.pollAll()
            }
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
                Task { @MainActor [weak self] in
                    self?.appState.availableUpdateVersion = manifest?.version
                }
            }
        )
    }

    private func evaluateFirstRunOnboarding() {
        if forceOpenOnboarding {
            showOnboarding(startingAt: nil)
            probeTailscaleURL()
            return
        }
        if UserDefaults.standard.object(forKey: OnboardingWindowController.resumeStepKey) != nil {
            let resume = UserDefaults.standard.integer(forKey: OnboardingWindowController.resumeStepKey)
            UserDefaults.standard.removeObject(forKey: OnboardingWindowController.resumeStepKey)
            showOnboarding(startingAt: resume)
            probeTailscaleURL()
            return
        }
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let status = SystemIntegration.probeTailscaleStatus()
            Task { @MainActor [weak self] in
                guard let self = self else { return }
                self.appState.tailscaleURL = status.serveURL
                let ax = SystemIntegration.isAccessibilityGranted()
                let sr = SystemIntegration.isScreenRecordingGranted()
                let store = UserDefaults.standard
                let completed = store.bool(forKey: OnboardingWindowController.completedKey)
                if ax && sr && status.serveURL != nil {
                    store.set(true, forKey: OnboardingWindowController.completedKey)
                } else if !completed {
                    self.showOnboarding(startingAt: nil)
                }
            }
        }
    }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openCompanion(tab: appState.selectedTab)
        return false
    }

    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        let dockMenu = NSMenu()
        let openItem = NSMenuItem(
            title: L10n.t("Open MacRemote", vi: "Mở MacRemote"),
            action: #selector(openCompanionDefault),
            keyEquivalent: ""
        )
        openItem.target = self
        let shortcutsItem = NSMenuItem(
            title: L10n.t("Shortcuts Studio", vi: "Quản lý phím tắt"),
            action: #selector(openCompanionShortcuts),
            keyEquivalent: ""
        )
        shortcutsItem.target = self
        let updatesItem = NSMenuItem(
            title: L10n.t("Check for Updates…", vi: "Kiểm tra cập nhật…"),
            action: #selector(checkForUpdates),
            keyEquivalent: ""
        )
        updatesItem.target = self
        dockMenu.addItem(openItem)
        dockMenu.addItem(shortcutsItem)
        dockMenu.addItem(.separator())
        dockMenu.addItem(updatesItem)
        return dockMenu
    }

    private func setupMainMenu() {
        let mainMenu = NSMenu()
        let appMenuItem = NSMenuItem()
        mainMenu.addItem(appMenuItem)
        let appMenu = NSMenu(title: "MacRemote")
        appMenuItem.submenu = appMenu

        let openItem = NSMenuItem(
            title: L10n.t("Open MacRemote", vi: "Mở MacRemote"),
            action: #selector(openCompanionDefault),
            keyEquivalent: "o"
        )
        openItem.target = self
        let settingsItem = NSMenuItem(
            title: L10n.t("Settings…", vi: "Cài đặt…"),
            action: #selector(openCompanionSettings),
            keyEquivalent: ","
        )
        settingsItem.target = self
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
        appMenu.addItem(settingsItem)
        appMenu.addItem(updateAppItem)
        appMenu.addItem(.separator())
        appMenu.addItem(quitAppItem)
        NSApp.mainMenu = mainMenu
    }

    func applicationWillTerminate(_ notification: Notification) {
        isShuttingDown = true
        pollTimer?.invalidate()
        stopEventMonitor()
        stopDaemonSync()
    }

    // MARK: - Menu Bar Icon & Popover

    private func makeMenuIcon(hasActiveClient: Bool) -> NSImage {
        let size = NSSize(width: 18, height: 18)
        let image = NSImage(size: size, flipped: true) { _ in
            NSColor.labelColor.setStroke()
            NSColor.labelColor.setFill()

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

            if hasActiveClient {
                NSColor.controlAccentColor.setFill()
                let dot = NSBezierPath(ovalIn: NSRect(x: 12.5, y: 1.5, width: 4.5, height: 4.5))
                dot.fill()
            }
            return true
        }
        // Use non-template mode when showing colored active badge dot
        image.isTemplate = !hasActiveClient
        image.accessibilityDescription = "MacRemote"
        return image
    }

    private func updateMenuIcon() {
        guard let btn = statusItem?.button else { return }
        btn.image = makeMenuIcon(hasActiveClient: appState.streamingClients > 0)
        btn.appearsDisabled = !(appState.daemonRunning && appState.healthOK)
    }

    private func setupMenuBarPopover() {
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        if let btn = statusItem.button {
            btn.image = makeMenuIcon(hasActiveClient: false)
            btn.toolTip = "MacRemote"
            btn.target = self
            btn.action = #selector(handleStatusBarClick(_:))
            btn.sendAction(on: [.leftMouseUp, .rightMouseUp])
        }

        popover.behavior = .transient
        popover.delegate = self
        popover.contentSize = NSSize(width: 320, height: 340)
        let popoverView = MenuBarPopoverView(state: appState) { [weak self] in
            self?.closePopover()
        }
        popover.contentViewController = NSHostingController(rootView: popoverView)

        // Minimal right-click menu
        let openItem = NSMenuItem(
            title: L10n.t("Open MacRemote", vi: "Mở MacRemote"),
            action: #selector(openCompanionDefault),
            keyEquivalent: ""
        )
        openItem.target = self
        let updateItem = NSMenuItem(
            title: L10n.t("Check for Updates…", vi: "Kiểm tra cập nhật…"),
            action: #selector(checkForUpdates),
            keyEquivalent: ""
        )
        updateItem.target = self
        let quitItem = NSMenuItem(
            title: L10n.t("Quit MacRemote", vi: "Thoát MacRemote"),
            action: #selector(quitApp),
            keyEquivalent: "q"
        )
        quitItem.target = self
        rightClickMenu.addItem(openItem)
        rightClickMenu.addItem(updateItem)
        rightClickMenu.addItem(.separator())
        rightClickMenu.addItem(quitItem)
    }

    @objc private func handleStatusBarClick(_ sender: NSStatusBarButton) {
        let event = NSApp.currentEvent
        if event?.type == .rightMouseUp {
            closePopover()
            statusItem.menu = rightClickMenu
            statusItem.button?.performClick(nil)
            statusItem.menu = nil
            return
        }
        if popover.isShown {
            closePopover()
        } else {
            showPopover(relativeTo: sender)
        }
    }

    private func showPopover(relativeTo button: NSStatusBarButton) {
        appState.pollAll()
        probeTailscaleURL()
        NSApp.activate(ignoringOtherApps: true)
        popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        isPopoverVisible = true
        reschedulePollTimer()
        startEventMonitor()
    }

    private func closePopover() {
        popover.performClose(nil)
        isPopoverVisible = false
        stopEventMonitor()
        reschedulePollTimer()
    }

    func popoverDidClose(_ notification: Notification) {
        isPopoverVisible = false
        stopEventMonitor()
        reschedulePollTimer()
    }

    private func startEventMonitor() {
        stopEventMonitor()
        eventMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            if self?.popover.isShown == true {
                self?.closePopover()
            }
        }
    }

    private func stopEventMonitor() {
        if let monitor = eventMonitor {
            NSEvent.removeMonitor(monitor)
            eventMonitor = nil
        }
    }

    // MARK: - Daemon lifecycle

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
            appState.lastExitCode = 127
            appState.daemonRunning = false
            appState.healthOK = false
            updateMenuIcon()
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
                self.appState.lastExitCode = finished.terminationStatus
                self.appState.daemonRunning = false
                self.appState.healthOK = false
                self.updateMenuIcon()

                if self.isShuttingDown { return }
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
            appState.lastExitCode = nil
            appState.daemonRunning = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak self] in
                self?.probeHealth()
                self?.appState.pollAll()
            }
        } catch {
            fputs("ERROR: Failed to launch daemon: \(error.localizedDescription)\n", stderr)
            appState.daemonRunning = false
            appState.healthOK = false
        }
        updateMenuIcon()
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
        appState.daemonRunning = false
        appState.healthOK = false
    }

    func probeHealth() {
        guard child?.isRunning == true else {
            appState.daemonRunning = false
            appState.healthOK = false
            updateMenuIcon()
            return
        }
        guard let url = URL(string: "http://\(host):\(port)/health") else { return }
        var req = URLRequest(url: url, timeoutInterval: 1.5)
        req.cachePolicy = .reloadIgnoringLocalCacheData
        URLSession.shared.dataTask(with: req) { [weak self] _, resp, err in
            let ok = err == nil && (resp as? HTTPURLResponse)?.statusCode == 200
            Task { @MainActor [weak self] in
                guard let self = self else { return }
                let changed = self.appState.healthOK != ok
                self.appState.daemonRunning = true
                self.appState.healthOK = ok
                if ok { self.restartDelaySec = 1.0 }
                if changed { self.updateMenuIcon() }
            }
        }.resume()
    }

    func probeTailscaleURL() {
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let status = SystemIntegration.probeTailscaleStatus()
            Task { @MainActor [weak self] in
                self?.appState.tailscaleURL = status.serveURL
            }
        }
    }

    // MARK: - Window Actions

    private func openCompanion(tab: CompanionTab) {
        if companionWindow == nil {
            companionWindow = CompanionWindowController(state: appState) { [weak self] visible in
                guard let self = self else { return }
                self.isCompanionVisible = visible
                self.reschedulePollTimer()
                self.updateActivationPolicy()
            }
        }
        companionWindow?.present(tab: tab)
    }

    @objc private func openCompanionDefault() {
        openCompanion(tab: .dashboard)
    }

    @objc private func openCompanionShortcuts() {
        openCompanion(tab: .shortcuts)
    }

    @objc private func openCompanionSettings() {
        openCompanion(tab: .settings)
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

    private func showOnboarding(startingAt step: Int?) {
        if onboardingWindow == nil {
            onboardingWindow = OnboardingWindowController(
                runtimeURL: paths.runtimeURL,
                getHostPort: { [weak self] in
                    guard let self = self else { return ("127.0.0.1", 8765) }
                    return RuntimeBootstrap.resolveHostAndPort(runtimeURL: self.paths.runtimeURL)
                },
                getTailscaleURL: { [weak self] in self?.appState.tailscaleURL },
                onTailscaleURLUpdated: { [weak self] url in
                    self?.appState.tailscaleURL = url
                },
                onRelaunchRequested: { [weak self] in
                    self?.quitApp()
                }
            )
        }
        onboardingWindow?.present(startingAt: step)
        updateActivationPolicy()
    }

    @objc func restartDaemon() {
        if let proc = child, proc.isRunning {
            isRestarting = true
            appState.healthOK = false
            updateMenuIcon()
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
