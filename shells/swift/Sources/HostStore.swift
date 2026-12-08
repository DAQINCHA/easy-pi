import Foundation

enum HostKind: String, Codable {
    case local
    case remote
}

struct HostProfile: Codable, Equatable {
    static let localId = "local"

    var id: String
    var name: String
    var kind: HostKind
    var urlString: String

    var isLocal: Bool { kind == .local }

    var remoteURL: URL? {
        guard kind == .remote else { return nil }
        return HostStore.normalizeURL(urlString)
    }

    static let localDefault = HostProfile(
        id: localId,
        name: "本机",
        kind: .local,
        urlString: ""
    )
}

enum HostValidationError: LocalizedError {
    case emptyName
    case invalidURL

    var errorDescription: String? {
        switch self {
        case .emptyName:
            return "请填写设备名称。"
        case .invalidURL:
            return "地址格式无效。请输入 http:// 或 https:// 开头的地址（例如 http://192.168.1.10:30142 或 https://ubuntu.tailnet.ts.net）。"
        }
    }
}

/// 持久化保存用户配置的设备列表与上次连接的设备。
/// 「本机」始终固定在第一位，不可删除；远程设备可自由增删改。
final class HostStore {
    static let hostsKey = "easyPiShellHostsV1"
    static let activeHostIdKey = "easyPiShellActiveHostIdV1"

    private let defaults: UserDefaults

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    func loadHosts() -> [HostProfile] {
        var remotes: [HostProfile] = []
        if let data = defaults.data(forKey: Self.hostsKey),
           let decoded = try? JSONDecoder().decode([HostProfile].self, from: data) {
            remotes = decoded.filter { $0.kind == .remote && !$0.id.isEmpty && $0.remoteURL != nil }
        }
        return [HostProfile.localDefault] + remotes
    }

    func saveRemotes(_ remotes: [HostProfile]) {
        let clean = remotes.filter { $0.kind == .remote && !$0.id.isEmpty && $0.remoteURL != nil }
        if let data = try? JSONEncoder().encode(clean) {
            defaults.set(data, forKey: Self.hostsKey)
        }
    }

    func activeHost() -> HostProfile {
        let hosts = loadHosts()
        if let savedId = defaults.string(forKey: Self.activeHostIdKey),
           let matched = hosts.first(where: { $0.id == savedId }) {
            return matched
        }
        return HostProfile.localDefault
    }

    func setActiveHostId(_ id: String) {
        defaults.set(id, forKey: Self.activeHostIdKey)
    }

    func host(withId id: String) -> HostProfile? {
        loadHosts().first(where: { $0.id == id })
    }

    func addRemote(name: String, rawURL: String) -> Result<HostProfile, HostValidationError> {
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedName.isEmpty else { return .failure(.emptyName) }
        guard let normalized = Self.normalizeURL(rawURL) else { return .failure(.invalidURL) }

        let profile = HostProfile(
            id: UUID().uuidString,
            name: trimmedName,
            kind: .remote,
            urlString: normalized.absoluteString
        )
        let existing = loadHosts().filter { !$0.isLocal }
        saveRemotes(existing + [profile])
        return .success(profile)
    }

    func updateRemote(id: String, name: String, rawURL: String) -> Result<HostProfile, HostValidationError> {
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedName.isEmpty else { return .failure(.emptyName) }
        guard let normalized = Self.normalizeURL(rawURL) else { return .failure(.invalidURL) }

        var remotes = loadHosts().filter { !$0.isLocal }
        guard let index = remotes.firstIndex(where: { $0.id == id }) else {
            return addRemote(name: trimmedName, rawURL: normalized.absoluteString)
        }
        remotes[index].name = trimmedName
        remotes[index].urlString = normalized.absoluteString
        saveRemotes(remotes)
        return .success(remotes[index])
    }

    func removeRemote(id: String) {
        let remotes = loadHosts().filter { !$0.isLocal && $0.id != id }
        saveRemotes(remotes)
        if defaults.string(forKey: Self.activeHostIdKey) == id {
            setActiveHostId(HostProfile.localId)
        }
    }

    /// 把用户输入的地址规范化为合法的 http/https URL。
    /// 未写协议时：.ts.net 域名默认补 https://，其余（局域网 IP / 主机名）默认补 http://。
    static func normalizeURL(_ raw: String) -> URL? {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }

        let candidate: String
        if trimmed.contains("://") {
            candidate = trimmed
        } else {
            let hostPart = trimmed.split(separator: "/", maxSplits: 1).first.map(String.init) ?? trimmed
            let hostOnly = hostPart.split(separator: ":", maxSplits: 1).first.map(String.init)?.lowercased() ?? ""
            let scheme = hostOnly.hasSuffix(".ts.net") ? "https://" : "http://"
            candidate = scheme + trimmed
        }

        guard var components = URLComponents(string: candidate),
              let scheme = components.scheme?.lowercased(),
              scheme == "http" || scheme == "https",
              let host = components.host,
              !host.isEmpty else {
            return nil
        }

        components.scheme = scheme
        if components.path.isEmpty {
            components.path = "/"
        }
        return components.url
    }
}
