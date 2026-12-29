import Foundation

enum AppLang: String, CaseIterable, Identifiable {
    case auto
    case vi
    case en

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .auto: return L10n.t("System", vi: "Hệ thống")
        case .vi: return "Tiếng Việt"
        case .en: return "English"
        }
    }
}

enum L10n {
    static let languageKey = "appLanguage"

    static var preferred: AppLang {
        get {
            let raw = UserDefaults.standard.string(forKey: languageKey) ?? AppLang.auto.rawValue
            return AppLang(rawValue: raw) ?? .auto
        }
        set {
            UserDefaults.standard.set(newValue.rawValue, forKey: languageKey)
        }
    }

    static var current: AppLang {
        let pref = preferred
        if pref == .vi || pref == .en { return pref }

        let env = ProcessInfo.processInfo.environment
        if let override = env["MACREMOTE_LANG"]?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
            if override.hasPrefix("vi") { return .vi }
            if override.hasPrefix("en") { return .en }
        }
        if let first = Locale.preferredLanguages.first?.lowercased(), first.hasPrefix("vi") {
            return .vi
        }
        return .en
    }

    static func t(_ en: String, vi: String) -> String {
        return current == .vi ? vi : en
    }

    static func f(_ en: String, vi: String, _ args: CVarArg...) -> String {
        let template = current == .vi ? vi : en
        return String(format: template, arguments: args)
    }
}
