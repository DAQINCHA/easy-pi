import AppKit
import Foundation

/// 找到 easy-pi 项目目录（含 server.js 与 package.json）。
enum ServerLocator {
    static let defaultsKey = "easyPiWebUIServerDirectory"

    static func locate() -> URL? {
        if let raw = ProcessInfo.processInfo.environment["PI_WEBUI_DIR"] {
            let url = URL(fileURLWithPath: (raw as NSString).expandingTildeInPath)
            if isValid(url) { return url }
        }
        if let saved = UserDefaults.standard.string(forKey: defaultsKey) {
            let url = URL(fileURLWithPath: saved)
            if isValid(url) { return url }
        }
        var directory = Bundle.main.bundleURL
        for _ in 0..<10 {
            directory = directory.deletingLastPathComponent()
            if isValid(directory) { return directory }
            for rel in ["node-server/easy-pi", "easy-pi"] {
                let candidate = directory.appendingPathComponent(rel)
                if isValid(candidate) { return candidate }
            }
        }
        return nil
    }

    static func isValid(_ directory: URL) -> Bool {
        let fm = FileManager.default
        return fm.fileExists(atPath: directory.appendingPathComponent("server.js").path)
            && fm.fileExists(atPath: directory.appendingPathComponent("package.json").path)
    }

    static func save(_ directory: URL) {
        UserDefaults.standard.set(directory.path, forKey: defaultsKey)
    }

    static func askUser() -> URL? {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        panel.canCreateDirectories = false
        panel.prompt = "使用这个目录"
        panel.message = "选择 easy-pi 项目目录（里面要有 server.js）"
        guard panel.runModal() == .OK, let url = panel.url else { return nil }
        guard isValid(url) else {
            let alert = NSAlert()
            alert.messageText = "这个目录里没有 server.js"
            alert.informativeText = "请选 node-server/easy-pi 那个目录。"
            alert.addButton(withTitle: "好")
            alert.runModal()
            return nil
        }
        return url
    }
}

/// 图形界面启动拿不到终端 PATH，查常见位置或 PI_NODE 环境变量。
enum NodeLocator {
    static func locate() -> String? {
        let fm = FileManager.default
        if let raw = ProcessInfo.processInfo.environment["PI_NODE"] {
            let path = (raw as NSString).expandingTildeInPath
            if fm.isExecutableFile(atPath: path) { return path }
        }
        for path in ["/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node", "/opt/local/bin/node"]
        where fm.isExecutableFile(atPath: path) {
            return path
        }
        let home = URL(fileURLWithPath: NSHomeDirectory())
        for rel in [".volta/bin/node", ".asdf/shims/node"] {
            let full = home.appendingPathComponent(rel).path
            if fm.isExecutableFile(atPath: full) { return full }
        }
        let versionRoots: [(String, String)] = [
            (".nvm/versions/node", "bin/node"),
            ("Library/Application Support/fnm/node-versions", "installation/bin/node"),
            (".local/share/fnm/node-versions", "installation/bin/node"),
            (".fnm/node-versions", "installation/bin/node"),
            (".local/share/mise/installs/node", "bin/node"),
        ]
        for (rel, suffix) in versionRoots {
            if let path = newestVersionNode(root: home.appendingPathComponent(rel), suffix: suffix) { return path }
        }
        return nil
    }

    private static func newestVersionNode(root: URL, suffix: String) -> String? {
        let fm = FileManager.default
        guard let versions = try? fm.contentsOfDirectory(atPath: root.path) else { return nil }
        for version in versions.sorted(by: { $0.compare($1, options: .numeric) == .orderedDescending }) {
            let path = root.appendingPathComponent(version).appendingPathComponent(suffix).path
            if fm.isExecutableFile(atPath: path) { return path }
        }
        return nil
    }
}
