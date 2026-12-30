import AppKit
import SwiftUI

@MainActor
private struct CompanionRootView: View {
    @Bindable var state: AppState
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let _ = state.language // Subscribe to in-app language changes without recreating NavigationSplitView
        NavigationSplitView {
            List(CompanionTab.allCases, selection: Binding<CompanionTab?>(
                get: { state.selectedTab },
                set: { tab in
                    guard let tab else { return }
                    withAnimation(reduceMotion ? nil : .smooth(duration: 0.22)) {
                        state.selectedTab = tab
                    }
                }
            )) { tab in
                Label(tab.title, systemImage: tab.sfSymbol)
                    .tag(tab)
            }
            .navigationSplitViewColumnWidth(min: 185, ideal: 205, max: 230)
        } detail: {
            Group {
                switch state.selectedTab {
                case .dashboard:
                    DashboardView(state: state)
                case .shortcuts:
                    ShortcutsStudioView(state: state)
                case .devices:
                    DevicesSecurityView(state: state)
                case .settings:
                    MacSettingsView(state: state)
                }
            }
            .background {
                // Hidden keyboard shortcuts for fast navigation (⌘1..⌘4, ⌘R)
                Group {
                    Button("") { state.selectedTab = .dashboard }.keyboardShortcut("1", modifiers: .command)
                    Button("") { state.selectedTab = .shortcuts }.keyboardShortcut("2", modifiers: .command)
                    Button("") { state.selectedTab = .devices }.keyboardShortcut("3", modifiers: .command)
                    Button("") { state.selectedTab = .settings }.keyboardShortcut("4", modifiers: .command)
                    Button("") { state.pollAll() }.keyboardShortcut("r", modifiers: .command)
                }
                .opacity(0)
                .frame(width: 0, height: 0)
                .accessibilityHidden(true)
            }
        }
    }
}

@MainActor
final class CompanionWindowController: NSWindowController, NSWindowDelegate {
    private let state: AppState
    private let onVisibilityChanged: (Bool) -> Void

    init(state: AppState, onVisibilityChanged: @escaping (Bool) -> Void) {
        self.state = state
        self.onVisibilityChanged = onVisibilityChanged

        let rootView = CompanionRootView(state: state)
        let hosting = NSHostingController(rootView: rootView)
        let win = NSWindow(contentViewController: hosting)
        win.title = "MacRemote"
        win.setContentSize(NSSize(width: 860, height: 580))
        win.minSize = NSSize(width: 760, height: 520)
        win.styleMask = [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView]
        win.titlebarAppearsTransparent = true
        win.isReleasedWhenClosed = false
        win.center()

        super.init(window: win)
        win.delegate = self
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) not implemented")
    }

    func present(tab: CompanionTab = .dashboard) {
        state.selectedTab = tab
        state.pollAll()
        showWindow(nil)
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
        onVisibilityChanged(true)
    }

    func windowWillClose(_ notification: Notification) {
        onVisibilityChanged(false)
    }
}
