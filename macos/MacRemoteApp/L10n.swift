import Foundation

enum AppLang: String {
    case en
    case vi
}

enum L10n {
    static let current: AppLang = {
        let env = ProcessInfo.processInfo.environment
        if let override = env["MACREMOTE_LANG"]?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
            if override.hasPrefix("vi") { return .vi }
            if override.hasPrefix("en") { return .en }
        }
        if let first = Locale.preferredLanguages.first?.lowercased(), first.hasPrefix("vi") {
            return .vi
        }
        return .en
    }()

    static func t(_ en: String, vi: String) -> String {
        return current == .vi ? vi : en
    }

    static func f(_ en: String, vi: String, _ args: CVarArg...) -> String {
        let template = current == .vi ? vi : en
        return String(format: template, arguments: args)
    }
}
