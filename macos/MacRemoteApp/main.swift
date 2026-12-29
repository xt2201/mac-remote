import AppKit
import Foundation

let cliArgs = CommandLine.arguments
let paths = RuntimePaths.resolve()

if cliArgs.contains("--version") {
    let ver = RuntimeBootstrap.resolveVersion(runtimeURL: paths.runtimeURL)
    let shell = RuntimeBootstrap.resolveNativeShellVersion()
    print("MacRemote \(ver) (shell \(shell), lang \(L10n.current.rawValue))")
    exit(0)
}

if cliArgs.contains("--probe-permissions") {
    let payload: [String: Bool] = [
        "accessibility": SystemIntegration.isAccessibilityGranted(),
        "screen_recording": SystemIntegration.isScreenRecordingGranted(),
    ]
    if let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
       let str = String(data: data, encoding: .utf8) {
        print(str)
    }
    exit(0)
}

if cliArgs.contains("--request-permissions") {
    let perms = SystemIntegration.requestMacPermissions()
    let payload: [String: Bool] = ["accessibility": perms.ax, "screen_recording": perms.sr]
    if let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
       let str = String(data: data, encoding: .utf8) {
        print(str)
    }
    exit(0)
}

if cliArgs.contains("--self-test-bootstrap") {
    do {
        let seeded = try RuntimeBootstrap.bootstrapIfNeeded(paths: paths)
        let hp = RuntimeBootstrap.resolveHostAndPort(runtimeURL: paths.runtimeURL)
        let py = RuntimeBootstrap.resolvePythonExecutable(paths: paths)?.path ?? ""
        let payload: [String: Any] = [
            "ok": true,
            "seeded": seeded,
            "host": hp.host,
            "port": hp.port,
            "python_exists": !py.isEmpty,
            "version": RuntimeBootstrap.resolveVersion(runtimeURL: paths.runtimeURL),
            "native_shell_version": RuntimeBootstrap.resolveNativeShellVersion(),
        ]
        if let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
           let str = String(data: data, encoding: .utf8) {
            print(str)
        }
        exit(0)
    } catch {
        fputs("ERROR: bootstrap failed: \(error.localizedDescription)\n", stderr)
        exit(1)
    }
}

if let idx = cliArgs.firstIndex(of: "--self-test-update"), idx + 1 < cliArgs.count {
    guard let overrideHome = ProcessInfo.processInfo.environment["MACREMOTE_HOME"],
          !overrideHome.isEmpty,
          !overrideHome.contains("/Library/Application Support/MacRemote") else {
        fputs("ERROR: --self-test-update requires an isolated MACREMOTE_HOME temp directory.\n", stderr)
        exit(2)
    }
    guard let manifestURL = URL(string: cliArgs[idx + 1]) else {
        fputs("ERROR: Invalid manifest URL.\n", stderr)
        exit(2)
    }
    let mgr = UpdateManager(
        paths: paths,
        getHostPort: { RuntimeBootstrap.resolveHostAndPort(runtimeURL: paths.runtimeURL) },
        onRestartRequested: {},
        onUpdateAvailable: { _ in }
    )
    let sem = DispatchSemaphore(value: 0)
    var exitCode: Int32 = 1
    mgr.fetchManifest(manifestURL: manifestURL) { fetchRes in
        switch fetchRes {
        case .failure(let err):
            fputs("ERROR: \(err.message)\n", stderr)
            sem.signal()
        case .success(let manifest):
            mgr.applyHotPayload(manifest: manifest, verifyHealth: false) { applyRes in
                switch applyRes {
                case .success:
                    print("{\"ok\":true,\"version\":\"\(manifest.version)\"}")
                    exitCode = 0
                case .failure(let err):
                    fputs("ERROR: \(err.message)\n", stderr)
                    exitCode = 1
                }
                sem.signal()
            }
        }
    }
    _ = sem.wait(timeout: .now() + 20.0)
    exit(exitCode)
}

// First-run bootstrap (for standalone .app bundle or fresh runtime dir)
do {
    try RuntimeBootstrap.bootstrapIfNeeded(paths: paths)
} catch {
    fputs("WARN: runtime bootstrap error: \(error.localizedDescription)\n", stderr)
}

let hostPort = RuntimeBootstrap.resolveHostAndPort(runtimeURL: paths.runtimeURL)
let localControlURL = URL(string: "http://\(hostPort.host):\(hostPort.port)/")!

// Single-instance guard: if launched manually from Finder while launchd instance is already active,
// open the control page in browser and exit cleanly without conflicting on the port.
// When launched by launchd itself (XPC_SERVICE_NAME=com.local.macremote), never abort for a stray Finder instance.
let isLaunchdManaged = ProcessInfo.processInfo.environment["XPC_SERVICE_NAME"] == SystemIntegration.launchAgentLabel
if !isLaunchdManaged, let bid = Bundle.main.bundleIdentifier {
    let currentPID = ProcessInfo.processInfo.processIdentifier
    let others = NSRunningApplication.runningApplications(withBundleIdentifier: bid)
        .filter { $0.processIdentifier != currentPID }
    if !others.isEmpty {
        NSWorkspace.shared.open(localControlURL)
        exit(0)
    }
}

let forceOpenOnboarding = cliArgs.contains("--open-onboarding")
MainActor.assumeIsolated {
    let app = NSApplication.shared
    let delegate = AppDelegate(
        paths: paths,
        host: hostPort.host,
        port: hostPort.port,
        version: RuntimeBootstrap.resolveVersion(runtimeURL: paths.runtimeURL),
        forceOpenOnboarding: forceOpenOnboarding
    )
    app.delegate = delegate
    app.run()
}
