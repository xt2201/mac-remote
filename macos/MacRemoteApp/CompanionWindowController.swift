import AppKit
import SwiftUI

@MainActor
private struct CompanionRootView: View {
    @Bindable var state: AppState

    var body: some View {
        NavigationSplitView {
            List(CompanionTab.allCases, selection: Binding<CompanionTab?>(
                get: { state.selectedTab },
                set: { if let tab = $0 { state.selectedTab = tab } }
            )) { tab in
                Label(tab.title, systemImage: tab.sfSymbol)
                    .tag(tab)
            }
            .navigationSplitViewColumnWidth(min: 185, ideal: 205, max: 230)
        } detail: {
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
        .id(state.language)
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
