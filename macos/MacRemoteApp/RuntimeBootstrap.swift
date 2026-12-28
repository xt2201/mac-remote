import Darwin
import Foundation
import Security

func compareSemVer(_ lhs: String, _ rhs: String) -> ComparisonResult {
    func parse(_ raw: String) -> [Int] {
        let cleaned = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "^v", with: "", options: .regularExpression)
            .split(separator: "-", maxSplits: 1, omittingEmptySubsequences: true)
            .first.map(String.init) ?? "0"
        return cleaned.split(separator: ".").map { Int($0) ?? 0 }
    }
    let a = parse(lhs)
    let b = parse(rhs)
    let count = max(a.count, b.count, 3)
    for i in 0..<count {
        let va = i < a.count ? a[i] : 0
        let vb = i < b.count ? b[i] : 0
        if va < vb { return .orderedAscending }
        if va > vb { return .orderedDescending }
    }
    return .orderedSame
}

struct RuntimePaths {
    let bundleURL: URL
    let runtimeURL: URL
    let logDirURL: URL
    let bundleSeedURL: URL?

    static func resolve(bundleURL: URL = Bundle.main.bundleURL) -> RuntimePaths {
        let fm = FileManager.default
        let env = ProcessInfo.processInfo.environment
        let runtimeURL: URL
        if let override = env["MACREMOTE_HOME"], !override.isEmpty {
            runtimeURL = URL(fileURLWithPath: override)
        } else {
            let sibling = bundleURL.deletingLastPathComponent()
            if fm.isExecutableFile(atPath: sibling.appendingPathComponent(".venv/bin/python").path) {
                runtimeURL = sibling
            } else {
                runtimeURL = fm.homeDirectoryForCurrentUser
                    .appendingPathComponent("Library/Application Support/MacRemote")
            }
        }
        let logDirURL = fm.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Logs/MacRemote")
        let candidateSeed = Bundle.main.resourceURL?.appendingPathComponent("bundle_seed")
        let seedURL = (candidateSeed.map { fm.fileExists(atPath: $0.path) } == true) ? candidateSeed : nil
        return RuntimePaths(
            bundleURL: bundleURL,
            runtimeURL: runtimeURL,
            logDirURL: logDirURL,
            bundleSeedURL: seedURL
        )
    }
}

enum RuntimeBootstrap {
    static func readEnvValue(key: String, envFile: URL) -> String? {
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

    static func resolveHostAndPort(runtimeURL: URL) -> (host: String, port: Int) {
        let envFile = runtimeURL.appendingPathComponent("daemon/.env")
        let host = readEnvValue(key: "HOST", envFile: envFile) ?? "127.0.0.1"
        let portStr = readEnvValue(key: "PORT", envFile: envFile) ?? "8765"
        let port = Int(portStr) ?? 8765
        return (host.isEmpty ? "127.0.0.1" : host, port)
    }

    static func resolveVersion(runtimeURL: URL) -> String {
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

    static func resolveNativeShellVersion() -> Int {
        if let resURL = Bundle.main.resourceURL?.appendingPathComponent("NATIVE_SHELL_VERSION"),
           let raw = try? String(contentsOf: resURL, encoding: .utf8),
           let v = Int(raw.trimmingCharacters(in: .whitespacesAndNewlines)), v >= 1 {
            return v
        }
        if let raw = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String,
           let v = Int(raw.trimmingCharacters(in: .whitespacesAndNewlines)), v >= 1 {
            return v
        }
        return 1
    }

    static func resolvePythonExecutable(paths: RuntimePaths) -> URL? {
        let fm = FileManager.default
        var candidates: [URL] = [
            paths.runtimeURL.appendingPathComponent("python/bin/python3"),
            paths.runtimeURL.appendingPathComponent(".venv/bin/python"),
        ]
        if let seed = paths.bundleSeedURL {
            candidates.append(seed.appendingPathComponent("python/bin/python3"))
        }
        return candidates.first { fm.isExecutableFile(atPath: $0.path) }
    }

    static func generateHexToken(byteCount: Int = 24) -> String {
        var bytes = [UInt8](repeating: 0, count: byteCount)
        let status = SecRandomCopyBytes(kSecRandomDefault, byteCount, &bytes)
        if status != errSecSuccess {
            for i in 0..<byteCount {
                bytes[i] = UInt8.random(in: 0...255)
            }
        }
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    static func isLoopbackPortFree(_ port: Int) -> Bool {
        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return false }
        defer { Darwin.close(fd) }

        var yes: Int32 = 1
        Darwin.setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))

        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = UInt16(port).bigEndian
        addr.sin_addr.s_addr = inet_addr("127.0.0.1")

        let res = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        return res == 0
    }

    static func pickFreeLoopbackPort(startingAt: Int = 8765, maxPort: Int = 8799) -> Int {
        for p in startingAt...maxPort {
            if isLoopbackPortFree(p) {
                return p
            }
        }
        return startingAt
    }

    @discardableResult
    static func bootstrapIfNeeded(paths: RuntimePaths) throws -> Bool {
        let fm = FileManager.default
        let daemonDir = paths.runtimeURL.appendingPathComponent("daemon")
        try fm.createDirectory(at: daemonDir, withIntermediateDirectories: true)
        try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: daemonDir.path)
        try fm.createDirectory(at: paths.logDirURL, withIntermediateDirectories: true)

        var seeded = false
        if let seed = paths.bundleSeedURL {
            let seedVerFile = seed.appendingPathComponent("VERSION")
            let seedVer = (try? String(contentsOf: seedVerFile, encoding: .utf8))?
                .trimmingCharacters(in: .whitespacesAndNewlines) ?? "0.0.0"

            let installedVerFile = paths.runtimeURL.appendingPathComponent("VERSION")
            let installedVer = (try? String(contentsOf: installedVerFile, encoding: .utf8))?
                .trimmingCharacters(in: .whitespacesAndNewlines)

            let embeddedPyDst = paths.runtimeURL.appendingPathComponent("python/bin/python3")
            let embeddedPySrc = seed.appendingPathComponent("python")
            let needPythonCopy = fm.fileExists(atPath: embeddedPySrc.path) && !fm.isExecutableFile(atPath: embeddedPyDst.path)

            let seedIsNewer: Bool
            if let cur = installedVer, !cur.isEmpty {
                seedIsNewer = compareSemVer(seedVer, cur) == .orderedDescending
            } else {
                seedIsNewer = true
            }

            if needPythonCopy {
                let dst = paths.runtimeURL.appendingPathComponent("python")
                if fm.fileExists(atPath: dst.path) {
                    try fm.removeItem(at: dst)
                }
                try fm.copyItem(at: embeddedPySrc, to: dst)
                seeded = true
            }

            if seedIsNewer || !fm.fileExists(atPath: daemonDir.appendingPathComponent("server.py").path) {
                try copyDirectoryPreservingUserFiles(
                    from: seed.appendingPathComponent("daemon"),
                    to: daemonDir,
                    preserveNames: [".env", "shortcuts.json"]
                )
                let webSrc = seed.appendingPathComponent("web")
                let webDst = paths.runtimeURL.appendingPathComponent("web")
                if fm.fileExists(atPath: webSrc.path) {
                    if fm.fileExists(atPath: webDst.path) {
                        try fm.removeItem(at: webDst)
                    }
                    try fm.copyItem(at: webSrc, to: webDst)
                }
                if fm.fileExists(atPath: seedVerFile.path) {
                    let data = try Data(contentsOf: seedVerFile)
                    try data.write(to: installedVerFile, options: .atomic)
                }
                try seedVer.data(using: .utf8)?.write(
                    to: paths.runtimeURL.appendingPathComponent(".seed_version"),
                    options: .atomic
                )
                seeded = true
            }
        }

        let envFile = daemonDir.appendingPathComponent(".env")
        if !fm.fileExists(atPath: envFile.path) {
            let port = pickFreeLoopbackPort(startingAt: 8765, maxPort: 8799)
            let token = generateHexToken(byteCount: 24)
            let content = """
            HOST=127.0.0.1
            PORT=\(port)
            MAC_REMOTE_TOKEN=\(token)
            ALLOWED_ORIGINS=
            ENABLE_UNLOCK=0
            ENABLE_PRIVACY_DIM=1
            ENABLE_KEEP_QUIET=1
            ENABLE_AUDIO=1
            ENABLE_WATCH=0
            MACREMOTE_DRY_RUN=0
            """
            try (content + "\n").write(to: envFile, atomically: true, encoding: .utf8)
            try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: envFile.path)
            seeded = true
        }
        return seeded
    }

    static func copyDirectoryPreservingUserFiles(from src: URL, to dst: URL, preserveNames: Set<String>) throws {
        let fm = FileManager.default
        guard fm.fileExists(atPath: src.path) else { return }
        try fm.createDirectory(at: dst, withIntermediateDirectories: true)
        let items = try fm.contentsOfDirectory(at: src, includingPropertiesForKeys: nil)
        for item in items {
            let name = item.lastPathComponent
            if name == "__pycache__" || name.hasSuffix(".pyc") { continue }
            let target = dst.appendingPathComponent(name)
            if preserveNames.contains(name) && fm.fileExists(atPath: target.path) {
                continue
            }
            if fm.fileExists(atPath: target.path) {
                try fm.removeItem(at: target)
            }
            try fm.copyItem(at: item, to: target)
        }
    }
}
