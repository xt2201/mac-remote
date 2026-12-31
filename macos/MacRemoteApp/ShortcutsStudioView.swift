import AppKit
import SwiftUI

struct ShortcutsStudioView: View {
    @Bindable var state: AppState
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showingAddSheet = false
    @State private var editingShortcut: ShortcutModel?
    @State private var pendingDelete: ShortcutModel?
    @State private var hoveredID: String?
    @State private var errorMessage = ""

    private var pinnedCount: Int {
        state.shortcuts.filter(\.pinned).count
    }

    var body: some View {
        VStack(spacing: 0) {
            // Header bar
            HStack {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 8) {
                        Text(L10n.t("Shortcuts Studio", vi: "Quản lý phím tắt"))
                            .font(.system(size: 16, weight: .semibold))
                        Text("\(pinnedCount)/6")
                            .font(.monospacedDigit(.caption)())
                            .fontWeight(.semibold)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(
                                (pinnedCount >= 6 ? Color.orange : Color.accentColor).opacity(0.16),
                                in: Capsule()
                            )
                            .foregroundStyle(pinnedCount >= 6 ? Color.orange : Color.accentColor)
                    }
                    Text(L10n.f("Drag rows to reorder. Pin up to 6 items (%d/6 pinned).", vi: "Kéo thả để sắp xếp. Ghim tối đa 6 mục (%d/6 đã ghim).", pinnedCount))
                        .font(.system(size: 12))
                        .foregroundStyle(.secondary)
                }
                Spacer()
                Button {
                    showingAddSheet = true
                } label: {
                    Label(L10n.t("Add Shortcut", vi: "Thêm phím tắt"), systemImage: "plus")
                }
                .buttonStyle(.borderedProminent)
                .keyboardShortcut("n", modifiers: .command)
                .accessibilityLabel(L10n.t("Add new shortcut", vi: "Thêm phím tắt mới"))
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 14)

            if !errorMessage.isEmpty {
                Text(errorMessage)
                    .font(.system(size: 12))
                    .foregroundStyle(.red)
                    .padding(.bottom, 6)
            }

            Divider()

            if state.shortcuts.isEmpty {
                ContentUnavailableView {
                    Label(L10n.t("No Shortcuts Yet", vi: "Chưa có phím tắt"), systemImage: "square.grid.2x2")
                } description: {
                    Text(L10n.t(
                        "Add your favorite apps, Apple Shortcuts, or hotkeys for one-tap access from your iPhone and menu bar.",
                        vi: "Thêm ứng dụng yêu thích, Apple Shortcuts hoặc tổ hợp phím để chạy 1 chạm từ iPhone và thanh menu."
                    ))
                } actions: {
                    Button {
                        showingAddSheet = true
                    } label: {
                        Label(L10n.t("Add Shortcut", vi: "Thêm phím tắt"), systemImage: "plus")
                    }
                    .buttonStyle(.borderedProminent)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                List {
                    ForEach(Array(state.shortcuts.enumerated()), id: \.element.id) { idx, sc in
                        HStack(spacing: 10) {
                            Image(systemName: "line.3.horizontal")
                                .font(.system(size: 11.5, weight: .medium))
                                .foregroundStyle(hoveredID == sc.id ? Color.secondary : Color.secondary.opacity(0.35))
                                .frame(width: 14)
                                .help(L10n.t("Drag to reorder", vi: "Kéo để đổi thứ tự"))
                                .accessibilityHidden(true)

                            ZStack {
                                RoundedRectangle(cornerRadius: 8)
                                    .fill(Color.primary.opacity(0.08))
                                    .frame(width: 32, height: 32)
                                Image(systemName: sc.sfSymbol)
                                    .font(.system(size: 14, weight: .semibold))
                            }
                            .accessibilityHidden(true)

                            HStack(spacing: 8) {
                                Text(sc.label)
                                    .font(.system(size: 13.5, weight: .medium))
                                Text(sc.group)
                                    .font(.system(size: 10.5, weight: .medium))
                                    .foregroundStyle(.secondary)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 1.5)
                                    .background(Color.primary.opacity(0.06), in: Capsule())
                            }

                            Spacer()

                            // Compact 3-action trailing bar (no icon soup)
                            HStack(spacing: 8) {
                                let pinBlocked = !sc.pinned && pinnedCount >= 6
                                Button {
                                    if pinBlocked {
                                        errorMessage = L10n.t("Maximum 6 pinned shortcuts in Menu Bar.", vi: "Chỉ ghim tối đa 6 phím tắt lên thanh menu.")
                                        return
                                    }
                                    errorMessage = ""
                                    state.updateShortcut(id: sc.id, patch: ["pinned": !sc.pinned])
                                } label: {
                                    Image(systemName: sc.pinned ? "pin.fill" : "pin")
                                        .font(.system(size: 13, weight: .medium))
                                        .foregroundStyle(sc.pinned ? Color.accentColor : Color.secondary)
                                        .frame(width: 26, height: 26)
                                }
                                .buttonStyle(.borderless)
                                .disabled(pinBlocked)
                                .help(sc.pinned
                                      ? L10n.t("Unpin from Menu Bar", vi: "Bỏ ghim khỏi thanh menu")
                                      : L10n.t("Pin to Menu Bar", vi: "Ghim lên thanh menu"))
                                .accessibilityLabel(sc.pinned
                                      ? L10n.f("Unpin %@", vi: "Bỏ ghim %@", sc.label)
                                      : L10n.f("Pin %@", vi: "Ghim %@", sc.label))

                                Button {
                                    state.runShortcut(id: sc.id)
                                } label: {
                                    Image(systemName: state.lastExecutedShortcutID == sc.id ? "checkmark.circle.fill" : "play.circle")
                                        .font(.system(size: 14.5))
                                        .foregroundStyle(state.lastExecutedShortcutID == sc.id ? Color.green : Color.primary)
                                        .frame(width: 26, height: 26)
                                }
                                .buttonStyle(.borderless)
                                .help(L10n.t("Run now", vi: "Chạy thử"))
                                .accessibilityLabel(L10n.f("Run %@", vi: "Chạy thử %@", sc.label))

                                Menu {
                                    Button {
                                        editingShortcut = sc
                                    } label: {
                                        Label(L10n.t("Edit…", vi: "Chỉnh sửa…"), systemImage: "pencil")
                                    }

                                    Divider()

                                    Button {
                                        move(from: idx, delta: -1)
                                    } label: {
                                        Label(L10n.t("Move Up", vi: "Di chuyển lên"), systemImage: "chevron.up")
                                    }
                                    .disabled(idx == 0)

                                    Button {
                                        move(from: idx, delta: 1)
                                    } label: {
                                        Label(L10n.t("Move Down", vi: "Di chuyển xuống"), systemImage: "chevron.down")
                                    }
                                    .disabled(idx == state.shortcuts.count - 1)

                                    if sc.type != "command" {
                                        Divider()
                                        Button(role: .destructive) {
                                            pendingDelete = sc
                                        } label: {
                                            Label(L10n.t("Delete…", vi: "Xoá…"), systemImage: "trash")
                                        }
                                    }
                                } label: {
                                    Image(systemName: "ellipsis")
                                        .font(.system(size: 13.5, weight: .semibold))
                                        .foregroundStyle(.secondary)
                                        .frame(width: 26, height: 26)
                                }
                                .menuStyle(.borderlessButton)
                                .menuIndicator(.hidden)
                                .fixedSize()
                                .help(L10n.t("More actions", vi: "Thao tác khác"))
                                .accessibilityLabel(L10n.f("More actions for %@", vi: "Thao tác khác cho %@", sc.label))
                            }
                        }
                        .padding(.vertical, 3)
                        .contentShape(Rectangle())
                        .onHover { isHovering in
                            hoveredID = isHovering ? sc.id : (hoveredID == sc.id ? nil : hoveredID)
                        }
                    }
                    .onMove(perform: moveShortcuts)
                }
                .listStyle(.inset)
            }
        }
        .navigationTitle(L10n.t("Shortcuts", vi: "Phím tắt"))
        .sheet(isPresented: $showingAddSheet) {
            ShortcutEditorSheet(state: state, editing: nil, isPresented: $showingAddSheet)
        }
        .sheet(item: $editingShortcut) { sc in
            ShortcutEditorSheet(
                state: state,
                editing: sc,
                isPresented: Binding(
                    get: { editingShortcut != nil },
                    set: { if !$0 { editingShortcut = nil } }
                )
            )
        }
        .confirmationDialog(
            L10n.t("Delete shortcut?", vi: "Xoá phím tắt?"),
            isPresented: Binding(
                get: { pendingDelete != nil },
                set: { if !$0 { pendingDelete = nil } }
            ),
            titleVisibility: .visible
        ) {
            Button(L10n.t("Delete", vi: "Xoá"), role: .destructive) {
                if let sc = pendingDelete {
                    state.deleteShortcut(id: sc.id)
                    pendingDelete = nil
                }
            }
            Button(L10n.t("Cancel", vi: "Huỷ"), role: .cancel) {
                pendingDelete = nil
            }
        } message: {
            if let sc = pendingDelete {
                Text(L10n.f("“%@” will be removed from your shortcuts list.", vi: "“%@” sẽ bị xoá khỏi danh sách phím tắt.", sc.label))
            }
        }
    }

    private func moveShortcuts(from source: IndexSet, to destination: Int) {
        var reordered = state.shortcuts
        reordered.move(fromOffsets: source, toOffset: destination)
        withAnimation(reduceMotion ? nil : .smooth(duration: 0.28)) {
            state.shortcuts = reordered
        }
        state.reorderShortcuts(ids: reordered.map(\.id))
    }

    private func move(from idx: Int, delta: Int) {
        let targetIdx = idx + delta
        guard targetIdx >= 0 && targetIdx < state.shortcuts.count else { return }
        var reordered = state.shortcuts
        reordered.swapAt(idx, targetIdx)
        withAnimation(reduceMotion ? nil : .smooth(duration: 0.28)) {
            state.shortcuts = reordered
        }
        state.reorderShortcuts(ids: reordered.map(\.id))
    }
}

private struct ShortcutEditorSheet: View {
    let state: AppState
    let editing: ShortcutModel?
    @Binding var isPresented: Bool

    @State private var label: String
    @State private var group: String
    @State private var icon: String
    @State private var type: String
    @State private var target: String
    @State private var key: String
    @State private var mods: String
    @State private var pinned: Bool
    @State private var error = ""

    init(state: AppState, editing: ShortcutModel?, isPresented: Binding<Bool>) {
        self.state = state
        self.editing = editing
        self._isPresented = isPresented
        self._label = State(initialValue: editing?.label ?? "")
        self._group = State(initialValue: editing?.group ?? "Ứng dụng")
        self._icon = State(initialValue: editing?.icon ?? "bolt")
        self._type = State(initialValue: editing?.type ?? "app")
        self._target = State(initialValue: editing?.target ?? "")
        self._key = State(initialValue: editing?.key ?? "")
        self._mods = State(initialValue: editing?.mods.joined(separator: ",") ?? "cmd")
        self._pinned = State(initialValue: editing?.pinned ?? false)
    }

    private var isSystemCommand: Bool {
        editing?.type == "command"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(editing == nil
                 ? L10n.t("New Shortcut", vi: "Thêm phím tắt mới")
                 : L10n.t("Edit Shortcut", vi: "Chỉnh sửa phím tắt"))
                .font(.system(size: 16, weight: .semibold))

            Form {
                TextField(L10n.t("Name", vi: "Tên hiển thị"), text: $label)

                if !isSystemCommand {
                    Picker(L10n.t("Type", vi: "Loại"), selection: $type) {
                        Text(L10n.t("Open App", vi: "Mở ứng dụng")).tag("app")
                        Text(L10n.t("Apple Shortcut", vi: "Phím tắt Apple")).tag("shortcut")
                        Text(L10n.t("Keyboard Combo", vi: "Tổ hợp phím")).tag("hotkey")
                        Text(L10n.t("Media Key", vi: "Phím phương tiện")).tag("media_key")
                    }

                    if type == "app" {
                        HStack {
                            TextField(L10n.t("App name (e.g. Music)", vi: "Tên app (vd: Music)"), text: $target)
                            Button(L10n.t("Choose…", vi: "Chọn…")) {
                                pickApplication()
                            }
                        }
                    } else if type == "shortcut" {
                        TextField(L10n.t("Shortcuts app name", vi: "Tên trong ứng dụng Shortcuts"), text: $target)
                    } else if type == "hotkey" {
                        TextField(L10n.t("Key (e.g. space, 4, k)", vi: "Phím (vd: space, 4, k)"), text: $key)
                        TextField(L10n.t("Modifiers (comma-separated: cmd,shift)", vi: "Phím bổ trợ (vd: cmd,shift)"), text: $mods)
                    } else {
                        Picker(L10n.t("Action", vi: "Hành động"), selection: $key) {
                            Text(L10n.t("Play / Pause", vi: "Phát / Tạm dừng")).tag("play_pause")
                            Text(L10n.t("Next Track", vi: "Bài tiếp")).tag("next")
                            Text(L10n.t("Previous Track", vi: "Bài trước")).tag("prev")
                        }
                    }
                } else {
                    LabeledContent(L10n.t("Type", vi: "Loại")) {
                        Text(L10n.t("Built-in Command", vi: "Lệnh hệ thống"))
                            .foregroundStyle(.secondary)
                    }
                }

                Picker(L10n.t("Group", vi: "Nhóm"), selection: $group) {
                    Text(L10n.t("Apps", vi: "Ứng dụng")).tag("Ứng dụng")
                    Text(L10n.t("System", vi: "Hệ thống")).tag("Hệ thống")
                    Text(L10n.t("Media", vi: "Phương tiện")).tag("Phương tiện")
                }

                Picker(L10n.t("Icon", vi: "Biểu tượng"), selection: $icon) {
                    ForEach(ShortcutModel.selectableIcons, id: \.id) { item in
                        Label(item.label, systemImage: item.symbol).tag(item.id)
                    }
                }

                Toggle(L10n.t("Pin to Menu Bar", vi: "Ghim lên thanh menu"), isOn: $pinned)
            }
            .formStyle(.grouped)

            if !error.isEmpty {
                Text(error)
                    .font(.system(size: 12))
                    .foregroundStyle(.red)
            }

            HStack {
                Button(L10n.t("Cancel", vi: "Huỷ")) {
                    isPresented = false
                }
                .keyboardShortcut(.cancelAction)
                Spacer()
                Button(L10n.t("Save", vi: "Lưu")) {
                    save()
                }
                .buttonStyle(.borderedProminent)
                .keyboardShortcut(.defaultAction)
            }
        }
        .padding(18)
        .frame(width: 440)
    }

    private func pickApplication() {
        let panel = NSOpenPanel()
        panel.directoryURL = URL(fileURLWithPath: "/Applications")
        panel.allowedContentTypes = [.application]
        panel.allowsMultipleSelection = false
        panel.canChooseDirectories = false
        if panel.runModal() == .OK, let url = panel.url {
            let name = url.deletingPathExtension().lastPathComponent
            target = name
            if label.isEmpty { label = name }
        }
    }

    private func save() {
        let cleanLabel = label.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanLabel.isEmpty else {
            error = L10n.t("Please enter a name.", vi: "Vui lòng nhập tên phím tắt.")
            return
        }

        if let existing = editing {
            var patch: [String: Any] = [
                "label": cleanLabel,
                "group": group,
                "icon": icon,
                "pinned": pinned,
            ]
            if !isSystemCommand {
                patch["type"] = type
                if type == "app" || type == "shortcut" {
                    patch["target"] = target.trimmingCharacters(in: .whitespacesAndNewlines)
                } else if type == "hotkey" {
                    patch["key"] = key.trimmingCharacters(in: .whitespacesAndNewlines)
                    patch["mods"] = mods.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
                } else {
                    patch["key"] = key.isEmpty ? "play_pause" : key
                }
            }
            state.updateShortcut(id: existing.id, patch: patch) { ok in
                if ok {
                    isPresented = false
                } else {
                    error = L10n.t("Could not update shortcut.", vi: "Không thể cập nhật phím tắt.")
                }
            }
            return
        }

        let folded = cleanLabel
            .folding(options: .diacriticInsensitive, locale: .current)
            .lowercased()
            .replacingOccurrences(of: "đ", with: "d")
            .replacingOccurrences(of: " ", with: "_")
        let slug = folded.filter { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }
        let id = (slug.isEmpty ? "custom" : String(slug.prefix(24))) + "_\(Int(Date().timeIntervalSince1970) % 10000)"

        var payload: [String: Any] = [
            "id": id,
            "label": cleanLabel,
            "group": group,
            "icon": icon,
            "type": type,
            "pinned": pinned,
        ]
        if type == "app" || type == "shortcut" {
            payload["target"] = target.trimmingCharacters(in: .whitespacesAndNewlines)
        } else if type == "hotkey" {
            payload["key"] = key.trimmingCharacters(in: .whitespacesAndNewlines)
            payload["mods"] = mods.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        } else {
            payload["key"] = key.isEmpty ? "play_pause" : key
        }

        state.createShortcut(payload) { ok, msg in
            if ok {
                isPresented = false
            } else {
                error = msg ?? L10n.t("Could not save shortcut.", vi: "Không thể lưu phím tắt.")
            }
        }
    }
}
