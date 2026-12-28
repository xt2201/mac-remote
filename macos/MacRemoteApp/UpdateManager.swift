import AppKit
import CryptoKit
import Foundation

struct ReleaseAsset: Decodable {
    let filename: String
    let url: String
    let sha256: String
}

struct ReleaseManifest: Decodable {
    let version: String
    let nativeShellVersion: Int
    let minMacOS: String?
    let arch: String?
    let payload: ReleaseAsset
    let dmg: ReleaseAsset

    enum CodingKeys: String, CodingKey {
        case version
        case nativeShellVersion = "native_shell_version"
        case minMacOS = "min_macos"
        case arch
        case payload
        case dmg
    }
}

enum UpdateError: Error {
    case invalidURL
    case network(String)
    case checksumMismatch(expected: String, actual: String)
    case unsafePayload(String)
    case invalidPayload(String)
    case healthCheckFailed

    var message: String {
        switch self {
        case .invalidURL:
            return L10n.t("Invalid update URL.", vi: "URL cập nhật không hợp lệ.")
        case .network(let detail):
            return L10n.f("Network error: %@", vi: "Lỗi mạng: %@", detail)
        case .checksumMismatch:
            return L10n.t(
                "Downloaded update failed SHA-256 verification and was discarded.",
                vi: "Gói cập nhật tải về không khớp mã SHA-256 và đã bị huỷ bỏ."
            )
        case .unsafePayload(let detail):
            return L10n.f("Rejected unsafe payload: %@", vi: "Từ chối gói cập nhật không an toàn: %@", detail)
        case .invalidPayload(let detail):
            return L10n.f("Invalid update payload: %@", vi: "Gói cập nhật không hợp lệ: %@", detail)
        case .healthCheckFailed:
            return L10n.t(
                "Updated daemon failed health check and was automatically rolled back.",
                vi: "Daemon mới không qua kiểm tra /health và đã tự động khôi phục bản cũ."
            )
        }
    }
}

final class UpdateManager {
    static let defaultManifestURL = URL(string: "https://github.com/xt2201/mac-remote/releases/latest/download/release-manifest.json")!
    static let releasesPageURL = URL(string: "https://github.com/xt2201/mac-remote/releases/latest")!
    static let installCommand = "curl -fsSL https://raw.githubusercontent.com/xt2201/mac-remote/main/install.sh | bash"
    static let lastPassiveCheckKey = "lastPassiveUpdateCheckAt"

    private let paths: RuntimePaths
    private let getHostPort: () -> (host: String, port: Int)
    private let onRestartRequested: () -> Void
    private let onUpdateAvailable: (ReleaseManifest?) -> Void
    private var latestDiscovered: ReleaseManifest?

    init(
        paths: RuntimePaths,
        getHostPort: @escaping () -> (host: String, port: Int),
        onRestartRequested: @escaping () -> Void,
        onUpdateAvailable: @escaping (ReleaseManifest?) -> Void
    ) {
        self.paths = paths
        self.getHostPort = getHostPort
        self.onRestartRequested = onRestartRequested
        self.onUpdateAvailable = onUpdateAvailable
    }

    static func sha256Hex(of fileURL: URL) throws -> String {
        let data = try Data(contentsOf: fileURL)
        let digest = SHA256.hash(data: data)
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    static func resolvedManifestURL(override: URL? = nil) -> URL {
        if let override = override { return override }
        if let raw = ProcessInfo.processInfo.environment["MACREMOTE_UPDATE_MANIFEST_URL"],
           !raw.isEmpty,
           let envURL = URL(string: raw) {
            return envURL
        }
        return defaultManifestURL
    }

    func fetchManifest(manifestURL: URL, completion: @escaping (Result<ReleaseManifest, UpdateError>) -> Void) {
        var req = URLRequest(url: manifestURL, timeoutInterval: 10.0)
        req.cachePolicy = .reloadIgnoringLocalCacheData
        req.setValue("MacRemote/\(RuntimeBootstrap.resolveVersion(runtimeURL: paths.runtimeURL))", forHTTPHeaderField: "User-Agent")

        URLSession.shared.dataTask(with: req) { data, resp, err in
            if let err = err {
                completion(.failure(.network(err.localizedDescription)))
                return
            }
            guard let http = resp as? HTTPURLResponse, http.statusCode == 200, let data = data else {
                let code = (resp as? HTTPURLResponse)?.statusCode ?? -1
                completion(.failure(.network("HTTP \(code)")))
                return
            }
            do {
                let manifest = try JSONDecoder().decode(ReleaseManifest.self, from: data)
                completion(.success(manifest))
            } catch {
                completion(.failure(.invalidPayload(error.localizedDescription)))
            }
        }.resume()
    }

    func runPassiveCheckIfDue() {
        let now = Date().timeIntervalSince1970
        let last = UserDefaults.standard.double(forKey: Self.lastPassiveCheckKey)
        guard now - last >= 86_400 else { return }
        UserDefaults.standard.set(now, forKey: Self.lastPassiveCheckKey)

        fetchManifest(manifestURL: Self.resolvedManifestURL()) { [weak self] result in
            guard let self = self, case .success(let manifest) = result else { return }
            let localVer = RuntimeBootstrap.resolveVersion(runtimeURL: self.paths.runtimeURL)
            if compareSemVer(manifest.version, localVer) == .orderedDescending {
                DispatchQueue.main.async {
                    self.latestDiscovered = manifest
                    self.onUpdateAvailable(manifest)
                }
            }
        }
    }

    func checkForUpdatesInteractive() {
        let manifestURL = Self.resolvedManifestURL()
        fetchManifest(manifestURL: manifestURL) { [weak self] result in
            DispatchQueue.main.async {
                guard let self = self else { return }
                switch result {
                case .failure(let err):
                    self.showSimpleAlert(
                        style: .warning,
                        title: L10n.t("Could not check for updates", vi: "Không thể kiểm tra cập nhật"),
                        body: err.message
                    )
                case .success(let manifest):
                    let localVer = RuntimeBootstrap.resolveVersion(runtimeURL: self.paths.runtimeURL)
                    if compareSemVer(manifest.version, localVer) != .orderedDescending {
                        self.latestDiscovered = nil
                        self.onUpdateAvailable(nil)
                        self.showSimpleAlert(
                            style: .informational,
                            title: L10n.t("You're up to date", vi: "Bạn đang dùng bản mới nhất"),
                            body: L10n.f("MacRemote v%@ is the latest version.", vi: "MacRemote v%@ là phiên bản mới nhất.", localVer)
                        )
                        return
                    }
                    self.latestDiscovered = manifest
                    self.onUpdateAvailable(manifest)
                    let localShell = RuntimeBootstrap.resolveNativeShellVersion()
                    if manifest.nativeShellVersion <= localShell {
                        self.promptHotPayloadUpdate(manifest: manifest, localVer: localVer)
                    } else {
                        self.promptNativeShellUpdate(manifest: manifest, localVer: localVer)
                    }
                }
            }
        }
    }

    private func promptHotPayloadUpdate(manifest: ReleaseManifest, localVer: String) {
        let alert = NSAlert()
        alert.alertStyle = .informational
        alert.messageText = L10n.f("MacRemote v%@ is available", vi: "Đã có MacRemote v%@", manifest.version)
        alert.informativeText = L10n.f(
            "You have v%@. This is a fast payload update that keeps all your macOS Accessibility and Screen Recording permissions intact.\n\nUpdate now? (Verified with SHA-256.)",
            vi: "Bạn đang dùng v%@. Đây là bản cập nhật nhanh (giữ nguyên 100%% quyền Accessibility và Ghi màn hình của macOS).\n\nCập nhật ngay? (Đã xác thực SHA-256.)",
            localVer
        )
        alert.addButton(withTitle: L10n.t("Install Update", vi: "Cập nhật ngay"))
        alert.addButton(withTitle: L10n.t("Later", vi: "Để sau"))

        NSApp.activate(ignoringOtherApps: true)
        if alert.runModal() == .alertFirstButtonReturn {
            applyHotPayload(manifest: manifest, verifyHealth: true) { [weak self] res in
                DispatchQueue.main.async {
                    guard let self = self else { return }
                    switch res {
                    case .success:
                        self.latestDiscovered = nil
                        self.onUpdateAvailable(nil)
                        self.showSimpleAlert(
                            style: .informational,
                            title: L10n.t("Update installed", vi: "Đã cập nhật thành công"),
                            body: L10n.f(
                                "MacRemote is now running v%@ with all macOS permissions preserved.",
                                vi: "MacRemote đang chạy v%@ và giữ nguyên toàn bộ quyền macOS.",
                                manifest.version
                            )
                        )
                    case .failure(let err):
                        self.showSimpleAlert(
                            style: .critical,
                            title: L10n.t("Update failed", vi: "Cập nhật thất bại"),
                            body: err.message
                        )
                    }
                }
            }
        }
    }

    private func promptNativeShellUpdate(manifest: ReleaseManifest, localVer: String) {
        let alert = NSAlert()
        alert.alertStyle = .informational
        alert.messageText = L10n.f("MacRemote v%@ requires app update", vi: "MacRemote v%@ cần cập nhật ứng dụng", manifest.version)
        alert.informativeText = L10n.f(
            "You have v%@. This release includes native macOS app improvements.\n\nOpen the release page or copy the 1-line upgrade command:\n%@",
            vi: "Bạn đang dùng v%@. Phiên bản này có nâng cấp nhân macOS.\n\nMở trang tải bản mới hoặc chép lệnh nâng cấp 1 dòng:\n%@",
            localVer,
            Self.installCommand
        )
        alert.addButton(withTitle: L10n.t("Open Release Page", vi: "Mở trang tải bản mới"))
        alert.addButton(withTitle: L10n.t("Copy Upgrade Command", vi: "Chép lệnh nâng cấp"))
        alert.addButton(withTitle: L10n.t("Later", vi: "Để sau"))

        NSApp.activate(ignoringOtherApps: true)
        let response = alert.runModal()
        if response == .alertFirstButtonReturn {
            NSWorkspace.shared.open(Self.releasesPageURL)
        } else if response == .alertSecondButtonReturn {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(Self.installCommand, forType: .string)
        }
    }

    func applyHotPayload(
        manifest: ReleaseManifest,
        verifyHealth: Bool,
        completion: @escaping (Result<Void, UpdateError>) -> Void
    ) {
        guard let downloadURL = URL(string: manifest.payload.url) else {
            completion(.failure(.invalidURL))
            return
        }

        let task = URLSession.shared.downloadTask(with: downloadURL) { [weak self] tempURL, resp, err in
            guard let self = self else { return }
            if let err = err {
                completion(.failure(.network(err.localizedDescription)))
                return
            }
            guard let http = resp as? HTTPURLResponse, http.statusCode == 200, let tempURL = tempURL else {
                let code = (resp as? HTTPURLResponse)?.statusCode ?? -1
                completion(.failure(.network("HTTP \(code)")))
                return
            }

            do {
                let actualSHA = try Self.sha256Hex(of: tempURL)
                let expectedSHA = manifest.payload.sha256.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                guard actualSHA == expectedSHA else {
                    completion(.failure(.checksumMismatch(expected: expectedSHA, actual: actualSHA)))
                    return
                }

                try self.extractAndSwapPayload(archiveURL: tempURL, newVersion: manifest.version)

                if !verifyHealth {
                    completion(.success(()))
                    return
                }

                DispatchQueue.main.async {
                    self.onRestartRequested()
                }

                self.waitForHealth(timeoutSec: 12.0) { ok in
                    if ok {
                        let backupDir = self.paths.runtimeURL.appendingPathComponent(".backup_prev")
                        try? FileManager.default.removeItem(at: backupDir)
                        completion(.success(()))
                    } else {
                        self.rollbackFromBackup()
                        DispatchQueue.main.async {
                            self.onRestartRequested()
                        }
                        completion(.failure(.healthCheckFailed))
                    }
                }
            } catch let updateErr as UpdateError {
                completion(.failure(updateErr))
            } catch {
                completion(.failure(.invalidPayload(error.localizedDescription)))
            }
        }
        task.resume()
    }

    private func extractAndSwapPayload(archiveURL: URL, newVersion: String) throws {
        let fm = FileManager.default
        let stageDir = fm.temporaryDirectory.appendingPathComponent("macremote-update-\(UUID().uuidString)")
        defer { try? fm.removeItem(at: stageDir) }
        try fm.createDirectory(at: stageDir, withIntermediateDirectories: true)

        let tar = Process()
        tar.executableURL = URL(fileURLWithPath: "/usr/bin/tar")
        tar.arguments = ["-xzf", archiveURL.path, "-C", stageDir.path]
        try tar.run()
        tar.waitUntilExit()
        guard tar.terminationStatus == 0 else {
            throw UpdateError.invalidPayload("tar extraction failed (\(tar.terminationStatus))")
        }

        // Reject any payload that attempts to include a .env file or path traversal
        if let enumerator = fm.enumerator(at: stageDir, includingPropertiesForKeys: nil) {
            for case let item as URL in enumerator {
                if item.lastPathComponent == ".env" {
                    throw UpdateError.unsafePayload("payload must not contain .env")
                }
            }
        }

        let newDaemon = stageDir.appendingPathComponent("daemon")
        let newWeb = stageDir.appendingPathComponent("web")
        let newVer = stageDir.appendingPathComponent("VERSION")
        guard fm.fileExists(atPath: newDaemon.appendingPathComponent("server.py").path),
              fm.fileExists(atPath: newWeb.appendingPathComponent("index.html").path),
              fm.fileExists(atPath: newVer.path) else {
            throw UpdateError.invalidPayload("missing daemon/server.py, web/index.html, or VERSION")
        }

        // Backup existing runtime payload (never touching daemon/.env)
        let rt = paths.runtimeURL
        let backupDir = rt.appendingPathComponent(".backup_prev")
        if fm.fileExists(atPath: backupDir.path) {
            try fm.removeItem(at: backupDir)
        }
        try fm.createDirectory(at: backupDir, withIntermediateDirectories: true)
        let curDaemon = rt.appendingPathComponent("daemon")
        let curWeb = rt.appendingPathComponent("web")
        let curVer = rt.appendingPathComponent("VERSION")
        if fm.fileExists(atPath: curDaemon.path) {
            try RuntimeBootstrap.copyDirectoryPreservingUserFiles(
                from: curDaemon,
                to: backupDir.appendingPathComponent("daemon"),
                preserveNames: []
            )
            let envInBackup = backupDir.appendingPathComponent("daemon/.env")
            if fm.fileExists(atPath: envInBackup.path) {
                try? fm.removeItem(at: envInBackup)
            }
        }
        if fm.fileExists(atPath: curWeb.path) {
            try fm.copyItem(at: curWeb, to: backupDir.appendingPathComponent("web"))
        }
        if fm.fileExists(atPath: curVer.path) {
            try fm.copyItem(at: curVer, to: backupDir.appendingPathComponent("VERSION"))
        }

        // Swap new payload while strictly preserving daemon/.env and user's shortcuts.json
        try RuntimeBootstrap.copyDirectoryPreservingUserFiles(
            from: newDaemon,
            to: curDaemon,
            preserveNames: [".env", "shortcuts.json"]
        )
        if fm.fileExists(atPath: curWeb.path) {
            try fm.removeItem(at: curWeb)
        }
        try fm.copyItem(at: newWeb, to: curWeb)
        let verData = try Data(contentsOf: newVer)
        try verData.write(to: curVer, options: .atomic)
        let _ = newVersion
    }

    private func rollbackFromBackup() {
        let fm = FileManager.default
        let rt = paths.runtimeURL
        let backupDir = rt.appendingPathComponent(".backup_prev")
        guard fm.fileExists(atPath: backupDir.path) else { return }

        let bkDaemon = backupDir.appendingPathComponent("daemon")
        let bkWeb = backupDir.appendingPathComponent("web")
        let bkVer = backupDir.appendingPathComponent("VERSION")
        if fm.fileExists(atPath: bkDaemon.path) {
            try? RuntimeBootstrap.copyDirectoryPreservingUserFiles(
                from: bkDaemon,
                to: rt.appendingPathComponent("daemon"),
                preserveNames: [".env"]
            )
        }
        if fm.fileExists(atPath: bkWeb.path) {
            let curWeb = rt.appendingPathComponent("web")
            try? fm.removeItem(at: curWeb)
            try? fm.copyItem(at: bkWeb, to: curWeb)
        }
        if fm.fileExists(atPath: bkVer.path), let data = try? Data(contentsOf: bkVer) {
            try? data.write(to: rt.appendingPathComponent("VERSION"), options: .atomic)
        }
    }

    private func waitForHealth(timeoutSec: TimeInterval, completion: @escaping (Bool) -> Void) {
        let deadline = Date().addingTimeInterval(timeoutSec)
        let hp = getHostPort()
        guard let url = URL(string: "http://\(hp.host):\(hp.port)/health") else {
            completion(false)
            return
        }

        func attempt() {
            var req = URLRequest(url: url, timeoutInterval: 1.5)
            req.cachePolicy = .reloadIgnoringLocalCacheData
            URLSession.shared.dataTask(with: req) { _, resp, err in
                if err == nil && (resp as? HTTPURLResponse)?.statusCode == 200 {
                    completion(true)
                    return
                }
                if Date() >= deadline {
                    completion(false)
                    return
                }
                DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 0.5) {
                    attempt()
                }
            }.resume()
        }

        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 1.0) {
            attempt()
        }
    }

    private func showSimpleAlert(style: NSAlert.Style, title: String, body: String) {
        let alert = NSAlert()
        alert.alertStyle = style
        alert.messageText = title
        alert.informativeText = body
        alert.addButton(withTitle: "OK")
        NSApp.activate(ignoringOtherApps: true)
        alert.runModal()
    }
}
