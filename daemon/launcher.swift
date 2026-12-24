import AppKit
import ApplicationServices
import CoreGraphics
import Foundation

// MacRemote.app launcher — stays alive as the single stable TCC Responsible Process
// (signed with "MacRemote Dev") while supervising `.venv/bin/python -m daemon`.

let args = CommandLine.arguments
let bundleURL = Bundle.main.bundleURL
let runtimeURL = bundleURL.deletingLastPathComponent()

if args.contains("--probe-permissions") {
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

if args.contains("--request-permissions") {
    // Trigger official macOS TCC permission prompts for MacRemote.app (no bypass).
    let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
    let ax = AXIsProcessTrustedWithOptions(opts)
    let sr = CGRequestScreenCaptureAccess()
    let payload: [String: Bool] = ["accessibility": ax, "screen_recording": sr]
    if let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
       let str = String(data: data, encoding: .utf8) {
        print(str)
    }
    // Also open Privacy & Security panes so the user can toggle immediately.
    if !ax, let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
        NSWorkspace.shared.open(url)
    } else if !sr, let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") {
        NSWorkspace.shared.open(url)
    }
    exit(0)
}

let pythonURL = runtimeURL.appendingPathComponent(".venv/bin/python")
guard FileManager.default.isExecutableFile(atPath: pythonURL.path) else {
    fputs("ERROR: Python executable not found at \(pythonURL.path)\n", stderr)
    exit(1)
}

let child = Process()
child.executableURL = pythonURL
child.arguments = ["-m", "daemon"]
child.currentDirectoryURL = runtimeURL
child.standardInput = FileHandle.nullDevice
child.standardOutput = FileHandle.standardOutput
child.standardError = FileHandle.standardError

var env = ProcessInfo.processInfo.environment
if env["PATH"] == nil || env["PATH"]?.isEmpty == true {
    env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
}
child.environment = env

let forwardSignal: (Int32) -> DispatchSourceSignal = { sig in
    signal(sig, SIG_IGN)
    let src = DispatchSource.makeSignalSource(signal: sig, queue: .global())
    src.setEventHandler {
        if child.isRunning {
            kill(child.processIdentifier, sig)
        }
    }
    src.resume()
    return src
}

let sigTerm = forwardSignal(SIGTERM)
let sigInt = forwardSignal(SIGINT)

do {
    try child.run()
} catch {
    fputs("ERROR: Failed to launch daemon: \(error.localizedDescription)\n", stderr)
    exit(1)
}

child.waitUntilExit()
withExtendedLifetime((sigTerm, sigInt)) {}
exit(child.terminationStatus)
