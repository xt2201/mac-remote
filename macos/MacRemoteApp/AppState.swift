import AppKit
import Foundation
import Observation

enum CompanionTab: String, CaseIterable, Identifiable {
    case dashboard
    case shortcuts
    case devices
    case settings

    var id: String { rawValue }

    var sfSymbol: String {
        switch self {
        case .dashboard: return "gauge.with.dots.needle.67percent"
        case .shortcuts: return "square.grid.2x2"
        case .devices: return "iphone.and.arrow.forward"
        case .settings: return "gearshape"
        }
    }

    var title: String {
        switch self {
        case .dashboard: return L10n.t("Overview", vi: "Tổng quan")
        case .shortcuts: return L10n.t("Shortcuts", vi: "Phím tắt")
        case .devices: return L10n.t("Devices & Security", vi: "Thiết bị & Bảo mật")
        case .settings: return L10n.t("Settings", vi: "Cài đặt")
        }
    }
}

struct ShortcutModel: Identifiable, Equatable {
    let id: String
    var label: String
    var icon: String
    var group: String
    var type: String
    var target: String
    var key: String
    var mods: [String]
    var pinned: Bool
    var order: Int

    var sfSymbol: String {
        switch icon {
        case "folder": return "folder.fill"
        case "compass": return "safari.fill"
        case "terminal": return "terminal.fill"
        case "note": return "note.text"
        case "search": return "magnifyingglass"
        case "camera": return "camera.fill"
        case "play": return "play.fill"
        case "mute": return "speaker.slash.fill"
        case "voldown": return "speaker.wave.1.fill"
        case "volup": return "speaker.wave.3.fill"
        case "bolt": return "bolt.fill"
        case "sparkles": return "sparkles"
        case "globe": return "globe"
        case "music": return "music.note"
        case "video": return "video.fill"
        case "lock": return "lock.fill"
        default: return "bolt.fill"
        }
    }

    static let selectableIcons: [(id: String, symbol: String, label: String)] = [
        ("bolt", "bolt.fill", "Bolt"),
        ("folder", "folder.fill", "Folder"),
        ("compass", "safari.fill", "Browser"),
        ("terminal", "terminal.fill", "Terminal"),
        ("note", "note.text", "Note"),
        ("search", "magnifyingglass", "Search"),
        ("camera", "camera.fill", "Camera"),
        ("play", "play.fill", "Play"),
        ("music", "music.note", "Music"),
        ("globe", "globe", "Web"),
        ("sparkles", "sparkles", "Sparkles"),
    ]
}

struct ActiveSessionModel: Identifiable, Equatable {
    let id: String
    let kind: String
    let device: String
    let channels: [String]
    let connectedAt: Int
    let streamMode: String
    let rttMs: Int
    let isLocal: Bool
}

@MainActor
@Observable
final class AppState {
    static let menuBarOnlyKey = "menuBarOnlyMode"
    static let autoPrivacyKey = "autoPrivacyOnConnect"
    static let autoMuteKey = "autoMuteOnConnect"

    let paths: RuntimePaths
    var host: String
    var port: Int
    var version: String

    // Daemon & permissions
    var daemonRunning = false
    var healthOK = false
    var lastExitCode: Int32?
    var accessibilityGranted = false
    var screenRecordingGranted = false
    var tailscaleURL: URL?
    var availableUpdateVersion: String?

    // Live /api/status state
    var streamingClients = 0
    var privacyDimActive = false
    var muteMacActive = false
    var keepAwake = false
    var pinConfigured = false
    var currentToken = ""

    // Data collections
    var shortcuts: [ShortcutModel] = []
    var sessions: [ActiveSessionModel] = []
    var lastExecutedShortcutID: String?
    var statusFeedback: String?
    var lastError: String?

    // UI state & Preferences
    var selectedTab: CompanionTab = .dashboard
    var language: AppLang = L10n.preferred {
        didSet {
            L10n.preferred = language
        }
    }
    var menuBarOnly: Bool = UserDefaults.standard.bool(forKey: menuBarOnlyKey) {
        didSet {
            UserDefaults.standard.set(menuBarOnly, forKey: Self.menuBarOnlyKey)
            onActivationPolicyChanged?()
        }
    }
    var autoPrivacyOnConnect: Bool = false
    var autoMuteOnConnect: Bool = false
    var launchAtLogin: Bool = SystemIntegration.isLaunchAtLoginEnabled()

    // Callbacks into AppDelegate
    var onOpenCompanion: ((CompanionTab) -> Void)?
    var onOpenOnboarding: (() -> Void)?
    var onRestartDaemon: (() -> Void)?
    var onCheckUpdates: (() -> Void)?
    var onOpenLogs: (() -> Void)?
    var onOpenWebControl: (() -> Void)?
    var onQuitApp: (() -> Void)?
    var onActivationPolicyChanged: (() -> Void)?
    var onMenuIconStateChanged: (() -> Void)?

    init(paths: RuntimePaths, host: String, port: Int, version: String) {
        self.paths = paths
        self.host = host
        self.port = port
        self.version = version
        let envFile = paths.runtimeURL.appendingPathComponent("daemon/.env")
        self.currentToken = RuntimeBootstrap.readEnvValue(key: "MAC_REMOTE_TOKEN", envFile: envFile) ?? ""
        refreshPermissionsLocal()
    }

    var token: String { currentToken }

    func reloadTokenFromEnv() {
        let envFile = paths.runtimeURL.appendingPathComponent("daemon/.env")
        let disk = RuntimeBootstrap.readEnvValue(key: "MAC_REMOTE_TOKEN", envFile: envFile) ?? ""
        if !disk.isEmpty && disk != currentToken {
            currentToken = disk
        }
    }

    var baseURLString: String {
        if let ts = tailscaleURL {
            return ts.absoluteString.trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        }
        return "http://\(host):\(port)"
    }

    var pairingURLString: String {
        let tok = token
        return tok.isEmpty ? baseURLString : "\(baseURLString)/#token=\(tok)"
    }

    var pinnedOrDefaultShortcuts: [ShortcutModel] {
        let pinned = shortcuts.filter(\.pinned).prefix(6)
        if !pinned.isEmpty { return Array(pinned) }
        return Array(shortcuts.prefix(4))
    }

    var needsSetupBanner: Bool {
        !accessibilityGranted || !screenRecordingGranted || tailscaleURL == nil
    }

    func refreshPermissionsLocal() {
        accessibilityGranted = SystemIntegration.isAccessibilityGranted()
        screenRecordingGranted = SystemIntegration.isScreenRecordingGranted()
        launchAtLogin = SystemIntegration.isLaunchAtLoginEnabled()
    }

    // MARK: - Networking helpers

    private func makeRequest(path: String, method: String = "GET", body: [String: Any]? = nil) -> URLRequest? {
        guard let url = URL(string: "http://\(host):\(port)\(path)") else { return nil }
        var req = URLRequest(url: url, timeoutInterval: 4.0)
        req.httpMethod = method
        req.cachePolicy = .reloadIgnoringLocalCacheData
        let tok = token
        if !tok.isEmpty {
            req.setValue("Bearer \(tok)", forHTTPHeaderField: "Authorization")
        }
        if let body = body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        }
        return req
    }

    func pollAll() {
        refreshPermissionsLocal()
        let hp = RuntimeBootstrap.resolveHostAndPort(runtimeURL: paths.runtimeURL)
        host = hp.host
        port = hp.port
        version = RuntimeBootstrap.resolveVersion(runtimeURL: paths.runtimeURL)
        reloadTokenFromEnv()

        guard daemonRunning, !currentToken.isEmpty else { return }
        fetchStatus()
        fetchShortcuts()
        fetchSessions()
    }

    func fetchStatus() {
        guard let req = makeRequest(path: "/api/status") else { return }
        URLSession.shared.dataTask(with: req) { [weak self] data, resp, err in
            guard err == nil,
                  let http = resp as? HTTPURLResponse, http.statusCode == 200,
                  let data = data,
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
            else { return }
            Task { @MainActor [weak self] in
                guard let self = self else { return }
                let newClients = (obj["streaming_clients"] as? Int) ?? 0
                let changedClients = self.streamingClients != newClients
                self.streamingClients = newClients
                self.privacyDimActive = (obj["privacy_dim_active"] as? Bool) ?? false
                self.muteMacActive = (obj["mute_mac_active"] as? Bool) ?? false
                self.keepAwake = (obj["keep_awake"] as? Bool) ?? false
                self.pinConfigured = (obj["pin_configured"] as? Bool) ?? false
                if let ap = obj["auto_privacy"] as? Bool { self.autoPrivacyOnConnect = ap }
                if let am = obj["auto_mute"] as? Bool { self.autoMuteOnConnect = am }
                if let ax = obj["accessibility_granted"] as? Bool { self.accessibilityGranted = ax }
                if let sr = obj["screen_recording_granted"] as? Bool { self.screenRecordingGranted = sr }

                if changedClients {
                    self.onMenuIconStateChanged?()
                }
            }
        }.resume()
    }

    func fetchShortcuts() {
        guard let req = makeRequest(path: "/api/shortcuts") else { return }
        URLSession.shared.dataTask(with: req) { [weak self] data, resp, err in
            guard err == nil,
                  let http = resp as? HTTPURLResponse, http.statusCode == 200,
                  let data = data,
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let arr = obj["shortcuts"] as? [[String: Any]]
            else { return }
            let parsed: [ShortcutModel] = arr.enumerated().compactMap { idx, item in
                guard let id = item["id"] as? String else { return nil }
                return ShortcutModel(
                    id: id,
                    label: (item["label"] as? String) ?? id,
                    icon: (item["icon"] as? String) ?? "bolt",
                    group: (item["group"] as? String) ?? "Ứng dụng",
                    type: (item["type"] as? String) ?? "app",
                    target: (item["target"] as? String) ?? "",
                    key: (item["key"] as? String) ?? "",
                    mods: (item["mods"] as? [String]) ?? [],
                    pinned: (item["pinned"] as? Bool) ?? false,
                    order: (item["order"] as? Int) ?? idx
                )
            }
            Task { @MainActor [weak self] in
                self?.shortcuts = parsed
            }
        }.resume()
    }

    func fetchSessions() {
        guard let req = makeRequest(path: "/api/sessions") else { return }
        URLSession.shared.dataTask(with: req) { [weak self] data, resp, err in
            guard err == nil,
                  let http = resp as? HTTPURLResponse, http.statusCode == 200,
                  let data = data,
                  let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let arr = obj["sessions"] as? [[String: Any]]
            else { return }
            let parsed: [ActiveSessionModel] = arr.compactMap { item in
                guard let id = item["id"] as? String else { return nil }
                return ActiveSessionModel(
                    id: id,
                    kind: (item["kind"] as? String) ?? "control",
                    device: (item["device"] as? String) ?? "iPhone",
                    channels: (item["channels"] as? [String]) ?? [],
                    connectedAt: (item["connected_at"] as? Int) ?? 0,
                    streamMode: (item["stream_mode"] as? String) ?? "idle",
                    rttMs: (item["rtt_ms"] as? Int) ?? 0,
                    isLocal: (item["is_local"] as? Bool) ?? false
                )
            }
            Task { @MainActor [weak self] in
                self?.sessions = parsed
            }
        }.resume()
    }

    // MARK: - Actions (optimistic UI + rollback)

    func setPrivacyDim(_ enabled: Bool) {
        let prev = privacyDimActive
        privacyDimActive = enabled
        guard let req = makeRequest(path: "/api/stream/options", method: "POST", body: ["privacy_dim": enabled]) else {
            privacyDimActive = prev
            return
        }
        URLSession.shared.dataTask(with: req) { [weak self] _, resp, err in
            let ok = err == nil && (resp as? HTTPURLResponse)?.statusCode == 200
            Task { @MainActor [weak self] in
                if !ok { self?.privacyDimActive = prev }
            }
        }.resume()
    }

    func setMuteMac(_ enabled: Bool) {
        let prev = muteMacActive
        muteMacActive = enabled
        guard let req = makeRequest(path: "/api/stream/options", method: "POST", body: ["mute_mac": enabled]) else {
            muteMacActive = prev
            return
        }
        URLSession.shared.dataTask(with: req) { [weak self] _, resp, err in
            let ok = err == nil && (resp as? HTTPURLResponse)?.statusCode == 200
            Task { @MainActor [weak self] in
                if !ok { self?.muteMacActive = prev }
            }
        }.resume()
    }

    func setKeepAwake(_ enabled: Bool) {
        let prev = keepAwake
        keepAwake = enabled
        let action = enabled ? "keep_awake_on" : "keep_awake_off"
        guard let req = makeRequest(path: "/api/action/power", method: "POST", body: ["action": action]) else {
            keepAwake = prev
            return
        }
        URLSession.shared.dataTask(with: req) { [weak self] _, resp, err in
            let ok = err == nil && (resp as? HTTPURLResponse)?.statusCode == 200
            Task { @MainActor [weak self] in
                if !ok { self?.keepAwake = prev }
            }
        }.resume()
    }

    func lockMac() {
        guard let req = makeRequest(path: "/api/action/power", method: "POST", body: ["action": "lock"]) else { return }
        URLSession.shared.dataTask(with: req) { _, _, _ in }.resume()
    }

    func runShortcut(id: String) {
        guard let req = makeRequest(path: "/api/action/shortcut", method: "POST", body: ["id": id]) else { return }
        URLSession.shared.dataTask(with: req) { [weak self] _, resp, err in
            guard err == nil, (resp as? HTTPURLResponse)?.statusCode == 200 else { return }
            Task { @MainActor [weak self] in
                self?.lastExecutedShortcutID = id
                try? await Task.sleep(for: .milliseconds(850))
                if self?.lastExecutedShortcutID == id {
                    self?.lastExecutedShortcutID = nil
                }
            }
        }.resume()
    }

    func setAutoPrivacy(_ enabled: Bool) {
        let prev = autoPrivacyOnConnect
        autoPrivacyOnConnect = enabled
        guard let req = makeRequest(path: "/api/privacy/auto", method: "POST", body: ["auto_privacy": enabled]) else {
            autoPrivacyOnConnect = prev
            return
        }
        URLSession.shared.dataTask(with: req) { [weak self] _, resp, err in
            let ok = err == nil && (resp as? HTTPURLResponse)?.statusCode == 200
            Task { @MainActor [weak self] in
                if !ok { self?.autoPrivacyOnConnect = prev }
            }
        }.resume()
    }

    func setAutoMute(_ enabled: Bool) {
        let prev = autoMuteOnConnect
        autoMuteOnConnect = enabled
        guard let req = makeRequest(path: "/api/privacy/auto", method: "POST", body: ["auto_mute": enabled]) else {
            autoMuteOnConnect = prev
            return
        }
        URLSession.shared.dataTask(with: req) { [weak self] _, resp, err in
            let ok = err == nil && (resp as? HTTPURLResponse)?.statusCode == 200
            Task { @MainActor [weak self] in
                if !ok { self?.autoMuteOnConnect = prev }
            }
        }.resume()
    }

    func disconnectSession(id: String) {
        let prev = sessions
        sessions.removeAll { $0.id == id }
        guard let req = makeRequest(path: "/api/sessions/\(id)", method: "DELETE") else {
            sessions = prev
            return
        }
        URLSession.shared.dataTask(with: req) { [weak self] _, resp, err in
            let ok = err == nil && (resp as? HTTPURLResponse)?.statusCode == 200
            Task { @MainActor [weak self] in
                if !ok { self?.sessions = prev }
                self?.onMenuIconStateChanged?()
                self?.fetchStatus()
                self?.fetchSessions()
            }
        }.resume()
    }

    func disconnectAllSessions() {
        guard let req = makeRequest(path: "/api/sessions/disconnect-all", method: "POST") else { return }
        URLSession.shared.dataTask(with: req) { [weak self] _, _, _ in
            Task { @MainActor [weak self] in
                self?.sessions = []
                self?.streamingClients = 0
                self?.onMenuIconStateChanged?()
                self?.fetchStatus()
            }
        }.resume()
    }

    func rotateToken(completion: @escaping (Bool, String) -> Void) {
        guard let req = makeRequest(path: "/api/pair/rotate-token", method: "POST") else {
            completion(false, L10n.t("Unable to reach local service.", vi: "Không kết nối được dịch vụ cục bộ."))
            return
        }
        URLSession.shared.dataTask(with: req) { [weak self] data, resp, err in
            let ok = err == nil && (resp as? HTTPURLResponse)?.statusCode == 200
            let newToken = data.flatMap { (try? JSONSerialization.jsonObject(with: $0) as? [String: Any])?["token"] as? String }
            Task { @MainActor [weak self] in
                if ok {
                    if let newToken = newToken, !newToken.isEmpty {
                        self?.currentToken = newToken
                    } else {
                        self?.reloadTokenFromEnv()
                    }
                    self?.sessions = []
                    self?.streamingClients = 0
                    self?.onMenuIconStateChanged?()
                    completion(true, L10n.t("All paired devices revoked. Scan the new QR code.", vi: "Đã thu hồi toàn bộ thiết bị. Hãy quét lại mã QR mới."))
                } else {
                    completion(false, L10n.t("Failed to rotate pairing token.", vi: "Không thể thu hồi mã ghép nối."))
                }
            }
        }.resume()
    }

    func reorderShortcuts(ids: [String]) {
        guard let req = makeRequest(path: "/api/shortcuts/reorder", method: "POST", body: ["ids": ids]) else { return }
        URLSession.shared.dataTask(with: req) { [weak self] _, resp, err in
            let ok = err == nil && (resp as? HTTPURLResponse)?.statusCode == 200
            Task { @MainActor [weak self] in
                if ok {
                    self?.fetchShortcuts()
                } else {
                    self?.fetchShortcuts()
                }
            }
        }.resume()
    }

    func createShortcut(_ payload: [String: Any], completion: @escaping (Bool, String?) -> Void) {
        guard let req = makeRequest(path: "/api/shortcuts", method: "POST", body: payload) else {
            completion(false, "Request error")
            return
        }
        URLSession.shared.dataTask(with: req) { [weak self] data, resp, err in
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            let detail = data.flatMap { (try? JSONSerialization.jsonObject(with: $0) as? [String: Any])?["detail"] as? String }
            Task { @MainActor [weak self] in
                if err == nil && code == 200 {
                    self?.fetchShortcuts()
                    completion(true, nil)
                } else {
                    completion(false, detail ?? L10n.t("Failed to save shortcut.", vi: "Không lưu được phím tắt."))
                }
            }
        }.resume()
    }

    func updateShortcut(id: String, patch: [String: Any], completion: ((Bool) -> Void)? = nil) {
        guard let req = makeRequest(path: "/api/shortcuts/\(id)", method: "PUT", body: patch) else {
            completion?(false)
            return
        }
        URLSession.shared.dataTask(with: req) { [weak self] _, resp, err in
            let ok = err == nil && (resp as? HTTPURLResponse)?.statusCode == 200
            Task { @MainActor [weak self] in
                if ok { self?.fetchShortcuts() }
                completion?(ok)
            }
        }.resume()
    }

    func deleteShortcut(id: String) {
        guard let req = makeRequest(path: "/api/shortcuts/\(id)", method: "DELETE") else { return }
        URLSession.shared.dataTask(with: req) { [weak self] _, resp, err in
            if err == nil && (resp as? HTTPURLResponse)?.statusCode == 200 {
                Task { @MainActor [weak self] in
                    self?.fetchShortcuts()
                }
            }
        }.resume()
    }

    func toggleLaunchAtLogin() {
        let next = !launchAtLogin
        do {
            try SystemIntegration.setLaunchAtLogin(enabled: next)
            launchAtLogin = next
        } catch {
            lastError = error.localizedDescription
        }
    }
}
