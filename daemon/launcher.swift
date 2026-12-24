import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

// MacRemote.app launcher & monochrome menu bar controller.
// Stays alive as the single stable TCC Responsible Process (signed with "MacRemote Dev")
// while supervising `.venv/bin/python -m daemon`.

func resolveRuntimeURL(bundleURL: URL) -> URL {
    let env = ProcessInfo.processInfo.environment
    if let override = env["MACREMOTE_HOME"], !override.isEmpty {
        return URL(fileURLWithPath: override)
    }
    let sibling = bundleURL.deletingLastPathComponent()
    if FileManager.default.isExecutableFile(atPath: sibling.appendingPathComponent(".venv/bin/python").path) {
        return sibling
    }
    return FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Library/Application Support/MacRemote")
}

func readEnvValue(key: String, envFile: URL) -> String? {
    guard let content = try? String(contentsOf: envFile, encoding: .utf8) else { return nil }
    for rawLine in content.components(separatedBy: .newlines) {
        let line = rawLine.trimmingCharacters(in: .whitespaces)
        if line.isEmpty || line.hasPrefix("#") { continue }
        guard let eq = line.firstIndex(of: "=") else { continue }
        let k = String(line[..<eq]).trimmingCharacters(in: .whitespaces)
        if k == key {
            return String(line[line.index(after: eq)...]).trimmingCharacters(in: .whitespaces)
        }
    }
    return nil
}

func resolveHostAndPort(runtimeURL: URL) -> (host: String, port: Int) {
    let envFile = runtimeURL.appendingPathComponent("daemon/.env")
    let host = readEnvValue(key: "HOST", envFile: envFile) ?? "127.0.0.1"
    let portStr = readEnvValue(key: "PORT", envFile: envFile) ?? "8766"
    let port = Int(portStr) ?? 8766
    return (host.isEmpty ? "127.0.0.1" : host, port)
}

func resolveVersion(runtimeURL: URL) -> String {
    let verFile = runtimeURL.appendingPathComponent("VERSION")
    if let v = try? String(contentsOf: verFile, encoding: .utf8) {
        let trimmed = v.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { return trimmed }
    }
    if let v = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String, !v.isEmpty {
        return v
    }
    return "0.9.0"
}

func requestMacPermissions() -> (ax: Bool, sr: Bool) {
    let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
    let ax = AXIsProcessTrustedWithOptions(opts)
    let sr = CGRequestScreenCaptureAccess()
    if !ax, let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
        NSWorkspace.shared.open(url)
    } else if !sr, let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") {
        NSWorkspace.shared.open(url)
    }
    return (ax, sr)
}

// Handle CLI flags before creating UI or single-instance checks.
let cliArgs = CommandLine.arguments
if cliArgs.contains("--probe-permissions") {
    let payload: [String: Bool] = [
        "accessibility": AXIsProcessTrusted(),
        "screen_recording": CGPreflightScreenCaptureAccess(),
    ]
    if let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
       let str = String(data: data, encoding: .utf8) {
        print(str)
    }
    exit(0)
}

if cliArgs.contains("--request-permissions") {
    let perms = requestMacPermissions()
    let payload: [String: Bool] = ["accessibility": perms.ax, "screen_recording": perms.sr]
    if let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
       let str = String(data: data, encoding: .utf8) {
        print(str)
    }
    exit(0)
}

let bundleURL = Bundle.main.bundleURL
let runtimeURL = resolveRuntimeURL(bundleURL: bundleURL)
let hostPort = resolveHostAndPort(runtimeURL: runtimeURL)
let localControlURL = URL(string: "http://\(hostPort.host):\(hostPort.port)/")!

// Single-instance guard: if launched from Finder while launchd instance is already active,
// open the control page in browser and exit cleanly without conflicting on the port.
if let bid = Bundle.main.bundleIdentifier {
    let currentPID = ProcessInfo.processInfo.processIdentifier
    let others = NSRunningApplication.runningApplications(withBundleIdentifier: bid)
        .filter { $0.processIdentifier != currentPID }
    if !others.isEmpty {
        NSWorkspace.shared.open(localControlURL)
        exit(0)
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private let runtimeURL: URL
    private let logDirURL: URL
    private var host: String
    private var port: Int
    private var version: String

    private var statusItem: NSStatusItem!
    private let menu = NSMenu()
    private let headerItem = NSMenuItem(title: "MacRemote", action: nil, keyEquivalent: "")
    private let stateItem = NSMenuItem(title: "Trạng thái: Đang khởi động…", action: nil, keyEquivalent: "")
    private let permItem = NSMenuItem(title: "Quyền macOS: đang kiểm tra…", action: nil, keyEquivalent: "")
    private let tailscaleInfoItem = NSMenuItem(title: "", action: nil, keyEquivalent: "")
    private let openLocalItem = NSMenuItem(title: "Mở trang điều khiển", action: #selector(openLocalControlPage), keyEquivalent: "o")
    private let openTailscaleItem = NSMenuItem(title: "Mở qua Tailscale HTTPS", action: #selector(openTailscaleControlPage), keyEquivalent: "")
    private let restartItem = NSMenuItem(title: "Khởi động lại daemon", action: #selector(restartDaemon), keyEquivalent: "r")
    private let permActionItem = NSMenuItem(title: "Kiểm tra / Cấp quyền macOS…", action: #selector(checkPermissions), keyEquivalent: "")
    private let logsItem = NSMenuItem(title: "Mở thư mục Log", action: #selector(openLogsFolder), keyEquivalent: "")
    private let quitItem = NSMenuItem(title: "Thoát MacRemote", action: #selector(quitApp), keyEquivalent: "q")

    private var child: Process?
    private var isShuttingDown = false
    private var isRestarting = false
    private var lastExitCode: Int32?
    private var healthOK = false
    private var tailscaleURL: URL?
    private var restartDelaySec: TimeInterval = 1.0
    private var healthTimer: Timer?
    private var sigTermSource: DispatchSourceSignal?
    private var sigIntSource: DispatchSourceSignal?

    init(runtimeURL: URL, host: String, port: Int, version: String) {
        self.runtimeURL = runtimeURL
        self.host = host
        self.port = port
        self.version = version
        self.logDirURL = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Logs/MacRemote")
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        setupMainMenu()
        setupMenuBar()
        installSignalHandlers()
        startDaemon()
        probeHealth()
        probeTailscaleURL()
        healthTimer = Timer.scheduledTimer(withTimeInterval: 5.0, repeats: true) { [weak self] _ in
            self?.probeHealth()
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

        let openItem = NSMenuItem(title: "Mở trang điều khiển", action: #selector(openLocalControlPage), keyEquivalent: "")
        openItem.target = self
        dockMenu.addItem(openItem)

        if let tsURL = tailscaleURL {
            let tsItem = NSMenuItem(title: "Mở qua Tailscale (\(tsURL.host ?? "HTTPS"))", action: #selector(openTailscaleControlPage), keyEquivalent: "")
            tsItem.target = self
            dockMenu.addItem(tsItem)
        }

        let restartDockItem = NSMenuItem(title: "Khởi động lại daemon", action: #selector(restartDaemon), keyEquivalent: "")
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

        let openItem = NSMenuItem(title: "Mở trang điều khiển", action: #selector(openLocalControlPage), keyEquivalent: "o")
        openItem.target = self
        let restartAppItem = NSMenuItem(title: "Khởi động lại daemon", action: #selector(restartDaemon), keyEquivalent: "r")
        restartAppItem.target = self
        let quitAppItem = NSMenuItem(title: "Thoát MacRemote", action: #selector(quitApp), keyEquivalent: "q")
        quitAppItem.target = self

        appMenu.addItem(openItem)
        appMenu.addItem(restartAppItem)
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

            // Monochrome Pulse Cursor (Option A) centered on 18x18 canvas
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
        restartItem.target = self
        permActionItem.target = self
        logsItem.target = self
        quitItem.target = self

        menu.addItem(headerItem)
        menu.addItem(stateItem)
        menu.addItem(permItem)
        menu.addItem(tailscaleInfoItem)
        menu.addItem(.separator())
        menu.addItem(openLocalItem)
        menu.addItem(openTailscaleItem)
        menu.addItem(restartItem)
        menu.addItem(.separator())
        menu.addItem(permActionItem)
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
        let hp = resolveHostAndPort(runtimeURL: runtimeURL)
        host = hp.host
        port = hp.port
        version = resolveVersion(runtimeURL: runtimeURL)

        headerItem.title = "MacRemote v\(version)"
        let running = child?.isRunning == true
        if running && healthOK {
            stateItem.title = "Trạng thái: ● Đang chạy (\(host):\(port))"
        } else if running {
            stateItem.title = "Trạng thái: ◐ Đang khởi động (\(host):\(port))…"
        } else if let code = lastExitCode {
            stateItem.title = "Trạng thái: ○ Tạm dừng (mã \(code))"
        } else {
            stateItem.title = "Trạng thái: ○ Không chạy"
        }

        let ax = AXIsProcessTrusted()
        let sr = CGPreflightScreenCaptureAccess()
        permItem.title = "Quyền: Accessibility \(ax ? "✓" : "✕") · Screen \(sr ? "✓" : "✕")"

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

    private func startDaemon() {
        if isShuttingDown { return }
        if let existing = child, existing.isRunning { return }

        let pythonURL = runtimeURL.appendingPathComponent(".venv/bin/python")
        guard FileManager.default.isExecutableFile(atPath: pythonURL.path) else {
            fputs("ERROR: Python executable not found at \(pythonURL.path)\n", stderr)
            lastExitCode = 127
            healthOK = false
            refreshMenuUI()
            return
        }

        let proc = Process()
        proc.executableURL = pythonURL
        proc.arguments = ["-m", "daemon"]
        proc.currentDirectoryURL = runtimeURL
        proc.standardInput = FileHandle.nullDevice
        proc.standardOutput = FileHandle.standardOutput
        proc.standardError = FileHandle.standardError

        var env = ProcessInfo.processInfo.environment
        if env["PATH"] == nil || env["PATH"]?.isEmpty == true {
            env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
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

    private func stopDaemonSync() {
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

    private func probeHealth() {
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

    private func probeTailscaleURL() {
        DispatchQueue.global(qos: .utility).async { [weak self] in
            let candidates = ["/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"]
            guard let tsPath = candidates.first(where: { FileManager.default.isExecutableFile(atPath: $0) }) else {
                return
            }
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: tsPath)
            proc.arguments = ["serve", "status"]
            let pipe = Pipe()
            proc.standardOutput = pipe
            proc.standardError = FileHandle.nullDevice
            do {
                try proc.run()
                proc.waitUntilExit()
                guard proc.terminationStatus == 0 else { return }
                let data = pipe.fileHandleForReading.readDataToEndOfFile()
                let text = String(data: data, encoding: .utf8) ?? ""
                var found: URL?
                for line in text.components(separatedBy: .newlines) {
                    let trimmed = line.trimmingCharacters(in: .whitespaces)
                    if trimmed.hasPrefix("https://") {
                        let firstToken = trimmed.components(separatedBy: .whitespaces).first ?? ""
                        if let u = URL(string: firstToken) {
                            found = u
                            break
                        }
                    }
                }
                DispatchQueue.main.async {
                    self?.tailscaleURL = found
                    self?.refreshMenuUI()
                }
            } catch {
                return
            }
        }
    }

    @objc private func openLocalControlPage() {
        let hp = resolveHostAndPort(runtimeURL: runtimeURL)
        if let url = URL(string: "http://\(hp.host):\(hp.port)/") {
            NSWorkspace.shared.open(url)
        }
    }

    @objc private func openTailscaleControlPage() {
        if let url = tailscaleURL {
            NSWorkspace.shared.open(url)
        }
    }

    @objc private func restartDaemon() {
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
        _ = requestMacPermissions()
        refreshMenuUI()
    }

    @objc private func openLogsFolder() {
        try? FileManager.default.createDirectory(at: logDirURL, withIntermediateDirectories: true)
        NSWorkspace.shared.open(logDirURL)
    }

    @objc private func quitApp() {
        isShuttingDown = true
        stopDaemonSync()
        NSApp.terminate(nil)
    }
}

let app = NSApplication.shared
let delegate = AppDelegate(
    runtimeURL: runtimeURL,
    host: hostPort.host,
    port: hostPort.port,
    version: resolveVersion(runtimeURL: runtimeURL)
)
app.delegate = delegate
app.run()
