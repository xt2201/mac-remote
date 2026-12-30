import AppKit
import Foundation
import SwiftUI

@MainActor
private struct OnboardingHostView: View {
    @Bindable var state: AppState
    @Binding var currentStep: Int
    let onTailscaleURLUpdated: (URL?) -> Void
    let onRelaunchRequested: () -> Void
    let onComplete: () -> Void

    var body: some View {
        OnboardingView(
            state: state,
            currentStep: $currentStep,
            onTailscaleURLUpdated: onTailscaleURLUpdated,
            onRelaunchRequested: onRelaunchRequested,
            onComplete: onComplete
        )
    }
}

@MainActor
private final class OnboardingStepBox: ObservableObject {
    @Published var step: Int = 0
}

@MainActor
private struct OnboardingStepWrapper: View {
    @Bindable var state: AppState
    @ObservedObject var stepBox: OnboardingStepBox
    let onTailscaleURLUpdated: (URL?) -> Void
    let onRelaunchRequested: () -> Void
    let onComplete: () -> Void

    var body: some View {
        OnboardingHostView(
            state: state,
            currentStep: $stepBox.step,
            onTailscaleURLUpdated: onTailscaleURLUpdated,
            onRelaunchRequested: onRelaunchRequested,
            onComplete: onComplete
        )
    }
}

@MainActor
final class OnboardingWindowController: NSWindowController, NSWindowDelegate {
    static let completedKey = "onboardingCompleted"
    static let resumeStepKey = "onboardingResumeStep"

    private let state: AppState
    private let stepBox = OnboardingStepBox()

    init(
        state: AppState,
        onTailscaleURLUpdated: @escaping (URL?) -> Void,
        onRelaunchRequested: @escaping () -> Void
    ) {
        self.state = state

        let win = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 620, height: 610),
            styleMask: [.titled, .closable, .resizable],
            backing: .buffered,
            defer: false
        )
        win.title = L10n.t("MacRemote Setup Wizard", vi: "Hướng dẫn thiết lập MacRemote")
        win.minSize = NSSize(width: 560, height: 540)
        win.isReleasedWhenClosed = false
        win.center()

        super.init(window: win)
        win.delegate = self

        let root = OnboardingStepWrapper(
            state: state,
            stepBox: stepBox,
            onTailscaleURLUpdated: onTailscaleURLUpdated,
            onRelaunchRequested: onRelaunchRequested,
            onComplete: { [weak self] in
                UserDefaults.standard.set(true, forKey: Self.completedKey)
                self?.state.pollAll()
                self?.window?.close()
            }
        )
        win.contentViewController = NSHostingController(rootView: root)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) not implemented")
    }

    func present(startingAt step: Int? = nil) {
        stepBox.step = max(0, min(3, step ?? initialRecommendedStep()))
        showWindow(nil)
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
        state.pollAll()
    }

    private func initialRecommendedStep() -> Int {
        if !SystemIntegration.isAccessibilityGranted() { return 0 }
        if !SystemIntegration.isScreenRecordingGranted() { return 1 }
        if state.tailscaleURL == nil { return 2 }
        return 3
    }
}
