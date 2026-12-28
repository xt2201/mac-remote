import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import ServiceManagement

struct TailscaleStatus {
    let installed: Bool
    let running: Bool
    let loggedIn: Bool
    let dnsName: String?
    let serveURL: URL?
    let rawError: String?
}

enum TailscaleServeError: Error {
    case notInstalled
    case httpsDisabled(enableURL: URL?, message: String)
    case commandFailed(String)

    var displayMessage: String {
        switch self {
        case .notInstalled:
            return L10n.t("Tailscale is not installed.", vi: "Chưa cài đặt Tailscale.")
        case .httpsDisabled(_, let msg):
            return msg
        case .commandFailed(let msg):
            return msg
        }
    }
}

enum SystemIntegration {
    static let launchAgentLabel = "com.local.macremote"

    static var legacyLaunchAgentPlistURL: URL {
        FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/LaunchAgents/\(launchAgentLabel).plist")
    }

    // MARK: - macOS TCC Permissions

    static func isAccessibilityGranted() -> Bool {
        return AXIsProcessTrusted()
    }

    static func isScreenRecordingGranted() -> Bool {
        return CGPreflightScreenCaptureAccess()
    }

    @discardableResult
    static func requestAccessibility(openSettings: Bool = true) -> Bool {
        let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        let ax = AXIsProcessTrustedWithOptions(opts)
        if !ax && openSettings {
            openAccessibilitySettings()
        }
        return ax
    }

    @discardableResult
    static func requestScreenRecording(openSettings: Bool = true) -> Bool {
        let sr = CGRequestScreenCaptureAccess()
        if !sr && openSettings {
            openScreenRecordingSettings()
        }
        return sr
    }

    static func openAccessibilitySettings() {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
            NSWorkspace.shared.open(url)
        }
    }

    static func openScreenRecordingSettings() {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") {
            NSWorkspace.shared.open(url)
        }
    }

    static func requestMacPermissions() -> (ax: Bool, sr: Bool) {
        let ax = requestAccessibility(openSettings: false)
        let sr = requestScreenRecording(openSettings: false)
        if !ax {
            openAccessibilitySettings()
        } else if !sr {
            openScreenRecordingSettings()
        }
        return (ax, sr)
    }

    // MARK: - Launch at Login (SMAppService + Legacy LaunchAgent compatibility)

    static func isLaunchAtLoginEnabled() -> Bool {
        if SMAppService.mainApp.status == .enabled {
            return true
        }
        return FileManager.default.fileExists(atPath: legacyLaunchAgentPlistURL.path)
    }

    static func setLaunchAtLogin(enabled: Bool) throws {
        let fm = FileManager.default
        if enabled {
            // Avoid double-launch when migrating from legacy LaunchAgent plist
            if fm.fileExists(atPath: legacyLaunchAgentPlistURL.path) {
                try? fm.removeItem(at: legacyLaunchAgentPlistURL)
            }
            if SMAppService.mainApp.status != .enabled {
                try SMAppService.mainApp.register()
            }
        } else {
            if SMAppService.mainApp.status == .enabled {
                try SMAppService.mainApp.unregister()
            }
            if fm.fileExists(atPath: legacyLaunchAgentPlistURL.path) {
                try? fm.removeItem(at: legacyLaunchAgentPlistURL)
            }
        }
    }

    // MARK: - Tailscale Discovery & `tailscale serve` (strictly tailnet-only, NEVER funnel)

    static func findTailscaleBinary() -> String? {
        let fm = FileManager.default
        let candidates = [
            "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
            "/opt/homebrew/bin/tailscale",
            "/usr/local/bin/tailscale",
            "/usr/bin/tailscale",
        ]
        return candidates.first { fm.isExecutableFile(atPath: $0) }
    }

    private static func runTailscale(binary: String, arguments: [String], timeoutSec: TimeInterval = 12.0) -> (status: Int32, stdout: String, stderr: String) {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: binary)
        proc.arguments = arguments
        var env = ProcessInfo.processInfo.environment
        env["TERM"] = "dumb"
        proc.environment = env

        let outPipe = Pipe()
        let errPipe = Pipe()
        proc.standardInput = FileHandle.nullDevice
        proc.standardOutput = outPipe
        proc.standardError = errPipe

        do {
            try proc.run()
        } catch {
            return (-1, "", error.localizedDescription)
        }

        let sem = DispatchSemaphore(value: 0)
        proc.terminationHandler = { _ in sem.signal() }
        if sem.wait(timeout: .now() + timeoutSec) == .timedOut {
            proc.terminate()
            return (-2, "", "Tailscale command timed out.")
        }

        let outData = outPipe.fileHandleForReading.readDataToEndOfFile()
        let errData = errPipe.fileHandleForReading.readDataToEndOfFile()
        return (
            proc.terminationStatus,
            String(data: outData, encoding: .utf8) ?? "",
            String(data: errData, encoding: .utf8) ?? ""
        )
    }

    static func parseServeURL(from text: String) -> URL? {
        for line in text.components(separatedBy: .newlines) {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if trimmed.hasPrefix("https://") {
                let firstToken = trimmed.components(separatedBy: .whitespaces).first ?? ""
                if let u = URL(string: firstToken) {
                    return u
                }
            }
        }
        return nil
    }

    static func extractFirstHTTPSURL(from text: String) -> URL? {
        let pattern = #"https://[^\s"'<>)]+"#
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return nil }
        let range = NSRange(text.startIndex..<text.endIndex, in: text)
        for match in regex.matches(in: text, range: range) {
            if let r = Range(match.range, in: text) {
                let candidate = String(text[r]).trimmingCharacters(in: CharacterSet(charactersIn: ".,;:"))
                if let u = URL(string: candidate) {
                    return u
                }
            }
        }
        return nil
    }

    static func probeTailscaleStatus() -> TailscaleStatus {
        guard let tsPath = findTailscaleBinary() else {
            return TailscaleStatus(installed: false, running: false, loggedIn: false, dnsName: nil, serveURL: nil, rawError: nil)
        }

        let st = runTailscale(binary: tsPath, arguments: ["status", "--json"], timeoutSec: 6.0)
        var running = false
        var loggedIn = false
        var dnsName: String?
        var rawError: String?

        if st.status == 0,
           let data = st.stdout.data(using: .utf8),
           let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            let backendState = (obj["BackendState"] as? String) ?? ""
            running = backendState == "Running"
            loggedIn = backendState == "Running" || backendState == "Stopped"
            if let selfNode = obj["Self"] as? [String: Any],
               let rawDNS = selfNode["DNSName"] as? String {
                let cleaned = rawDNS.trimmingCharacters(in: CharacterSet(charactersIn: "."))
                if !cleaned.isEmpty {
                    dnsName = cleaned
                }
            }
        } else {
            rawError = st.stderr.trimmingCharacters(in: .whitespacesAndNewlines)
        }

        var serveURL: URL?
        if running {
            let sv = runTailscale(binary: tsPath, arguments: ["serve", "status"], timeoutSec: 6.0)
            if sv.status == 0 {
                serveURL = parseServeURL(from: sv.stdout)
            }
        }

        return TailscaleStatus(
            installed: true,
            running: running,
            loggedIn: loggedIn,
            dnsName: dnsName,
            serveURL: serveURL,
            rawError: rawError
        )
    }

    static func enableServe(port: Int) -> Result<URL, TailscaleServeError> {
        guard let tsPath = findTailscaleBinary() else {
            return .failure(.notInstalled)
        }
        let res = runTailscale(binary: tsPath, arguments: ["serve", "--bg", "\(port)"], timeoutSec: 15.0)
        let combined = [res.stdout, res.stderr].filter { !$0.isEmpty }.joined(separator: "\n")

        if res.status == 0 {
            let sv = runTailscale(binary: tsPath, arguments: ["serve", "status"], timeoutSec: 6.0)
            if let url = parseServeURL(from: sv.stdout) ?? parseServeURL(from: combined) {
                return .success(url)
            }
            let status = probeTailscaleStatus()
            if let dns = status.dnsName, let fallback = URL(string: "https://\(dns)") {
                return .success(fallback)
            }
            return .failure(.commandFailed(L10n.t(
                "tailscale serve finished, but no HTTPS URL was reported.",
                vi: "tailscale serve đã chạy xong nhưng chưa thấy địa chỉ HTTPS."
            )))
        }

        let lower = combined.lowercased()
        if lower.contains("enable https") || lower.contains("https certs") || lower.contains("login.tailscale.com") {
            let link = extractFirstHTTPSURL(from: combined)
            return .failure(.httpsDisabled(
                enableURL: link,
                message: L10n.t(
                    "Enable HTTPS Certificates in Tailscale Admin first, then try again.",
                    vi: "Hãy bật HTTPS Certificates trên Tailscale Admin trước, sau đó thử lại."
                )
            ))
        }

        let msg = combined.trimmingCharacters(in: .whitespacesAndNewlines)
        return .failure(.commandFailed(msg.isEmpty ? "tailscale serve failed (exit \(res.status))" : msg))
    }

    static func openTailscaleApp() {
        let appURL = URL(fileURLWithPath: "/Applications/Tailscale.app")
        if FileManager.default.fileExists(atPath: appURL.path) {
            NSWorkspace.shared.open(appURL)
        } else {
            openTailscaleDownload()
        }
    }

    static func openTailscaleDownload() {
        if let url = URL(string: "https://tailscale.com/download/mac") {
            NSWorkspace.shared.open(url)
        }
    }
}
