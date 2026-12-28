import Foundation

enum MobileSettingsSection: String, Hashable {
    case language, appearance, notifications, storage, about
}

enum ChatMessageLink: Equatable, Identifiable {
    case route(page: String, itemID: String)
    case workspaceFile(path: String)
    case managedFile(id: String)
    case mcpSetup(name: String, serverURL: String)

    var id: String {
        switch self {
        case let .route(page, itemID): "route:\(page):\(itemID)"
        case let .workspaceFile(path): "workspace:\(path)"
        case let .managedFile(id): "file:\(id)"
        case let .mcpSetup(name, serverURL): "mcp:\(name):\(serverURL)"
        }
    }

    static func resolve(_ raw: String) -> ChatMessageLink? {
        let trimmed = unwrapTarget(raw)
        guard !trimmed.isEmpty, trimmed.utf8.count <= 4096,
              !trimmed.contains("\\"), trimmed.rangeOfCharacter(from: .controlCharacters) == nil else { return nil }
        let source = trimmed.replacingOccurrences(of: "&amp;", with: "&")
        if source.lowercased().hasPrefix("file://") {
            return localFileLink(source)
        }
        if source.hasPrefix("xopc-file:") {
            return managedFileLink(source)
        }
        if let route = uriRoute(source) {
            return route
        }
        return bareLocalFileLink(source)
    }

    private static func uriRoute(_ source: String) -> ChatMessageLink? {
        let addressed = source.hasPrefix("#/") ? String(source.dropFirst()) : source
        guard let components = URLComponents(string: addressed),
              components.user == nil, components.password == nil, components.port == nil else { return nil }
        let query = Dictionary((components.queryItems ?? []).map { ($0.name, $0.value ?? "") },
                               uniquingKeysWith: { _, latest in latest })
        if isWorkspaceFileRoute(source: source, components: components) {
            guard let path = query["path"], !path.isEmpty, validPath(path) else { return nil }
            return .workspaceFile(path: path)
        }
        if components.scheme == "xopc" {
            return xopcRoute(components: components, query: query)
        }
        guard components.scheme == nil else { return nil }
        return relativeRoute(source, components: components, query: query)
    }

    private static func unwrapTarget(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("<"), trimmed.hasSuffix(">") else { return trimmed }
        return String(trimmed.dropFirst().dropLast()).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func managedFileLink(_ source: String) -> ChatMessageLink? {
        let encoded = String(source.dropFirst(10))
        guard !encoded.contains("?"), !encoded.contains("#"),
              let id = encoded.removingPercentEncoding, validResourceID(id) else { return nil }
        return .managedFile(id: id)
    }

    private static func isWorkspaceFileRoute(source: String, components: URLComponents) -> Bool {
        (components.scheme == "xopc" && components.host == "workspace" && components.path == "/file") ||
            (components.scheme == nil && source.hasPrefix("/") && !source.hasPrefix("//") && components.path == "/xopc/workspace/file")
    }

    private static func xopcRoute(components: URLComponents, query: [String: String]) -> ChatMessageLink? {
        if components.host == "open", components.path.isEmpty || components.path == "/" {
            return openRoute(query)
        }
        if components.host == "settings" {
            return settingsRoute(components.path)
        }
        if components.host == "capabilities", components.path == "/mcp" {
            return mcpSetupRoute(query)
        }
        return nil
    }

    private static func openRoute(_ query: [String: String]) -> ChatMessageLink? {
        if query["kind"] == "settings" {
            let id = query["id"] ?? ""
            if id.isEmpty {
                return .route(page: "settings", itemID: "")
            }
            if id == "capabilities" || id.hasPrefix("capabilities/") {
                let sub = String(id.dropFirst("capabilities".count))
                let section = sub.split(separator: ":").first.map(String.init) ?? sub
                if let resolved = capabilitiesRoute(section) {
                    return resolved
                }
            }
            guard let section = MobileSettingsSection(rawValue: id) else { return nil }
            return .route(page: "settings", itemID: section.rawValue)
        }
        let pages = ["note": "notes", "task": "tasks", "project": "projects", "session": "chat",
                     "automation": "automations", "file": "files"]
        guard let page = pages[query["kind"] ?? ""], let id = query["id"] ?? query["key"], validResourceID(id) else { return nil }
        return .route(page: page == "tasks" && query["view"] == "detail" ? "task-detail" : page, itemID: id)
    }

    private static func mcpSetupRoute(_ query: [String: String]) -> ChatMessageLink? {
        guard let name = query["id"], name.wholeMatch(of: /[a-zA-Z0-9_-]{1,64}/) != nil,
              let serverURL = query["url"], serverURL.count <= 2048,
              !serverURL.contains(where: { $0.isWhitespace || $0.isNewline || $0 == "\\" }),
              serverURL.rangeOfCharacter(from: .controlCharacters) == nil,
              let url = URLComponents(string: serverURL), url.scheme == "https", url.host?.isEmpty == false,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil else { return nil }
        return .mcpSetup(name: name, serverURL: serverURL)
    }

    private static func relativeRoute(_ source: String, components: URLComponents, query: [String: String]) -> ChatMessageLink? {
        guard (source.hasPrefix("/") && !source.hasPrefix("//")) || source.hasPrefix("#/") else { return nil }
        let path = components.path
        if path == "/settings" || path.hasPrefix("/settings/") {
            return settingsRoute(String(path.dropFirst("/settings".count)))
        }
        if path == "/capabilities" || path.hasPrefix("/capabilities/") {
            return capabilitiesRoute(String(path.dropFirst("/capabilities".count)))
        }
        if path == "/tasks", let id = query["task"], validResourceID(id) {
            return .route(page: "tasks", itemID: id)
        }
        if path == "/automations", let id = query["run"], validResourceID(id) {
            return .route(page: "automation-run", itemID: id)
        }
        if path == "/automations", let id = query["automation"], validResourceID(id) {
            return .route(page: "automations", itemID: id)
        }
        let pieces = path.split(separator: "/", omittingEmptySubsequences: false)
        guard pieces.count >= 3, ["notes", "tasks", "projects", "chat", "sessions", "automations", "files"].contains(String(pieces[1])),
              let id = pieces.dropFirst(2).joined(separator: "/").removingPercentEncoding, validResourceID(id) else { return nil }
        return .route(page: pieces[1] == "sessions" ? "chat" : String(pieces[1]), itemID: id)
    }

    private static func capabilitiesRoute(_ path: String) -> ChatMessageLink? {
        if path.isEmpty || path == "/" {
            return .route(page: "capabilities", itemID: "")
        }
        guard path.hasPrefix("/") else { return nil }
        let raw = String(path.dropFirst())
        let normalized = raw == "connectors" ? "connections" : raw
        guard ["plugins", "skills", "connections", "devices", "agents", "channels"].contains(normalized) else { return nil }
        return .route(page: "capabilities", itemID: normalized)
    }

    private static func settingsRoute(_ path: String) -> ChatMessageLink? {
        if path.isEmpty || path == "/" {
            return .route(page: "settings", itemID: "")
        }
        guard path.hasPrefix("/"), let section = MobileSettingsSection(rawValue: String(path.dropFirst())) else { return nil }
        return .route(page: "settings", itemID: section.rawValue)
    }

    static func externalURL(_ url: URL) -> Bool {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              ["http", "https"].contains(components.scheme?.lowercased() ?? ""),
              components.host?.isEmpty == false, components.user == nil, components.password == nil,
              !url.absoluteString.contains("\\"), url.absoluteString.rangeOfCharacter(from: .controlCharacters) == nil else { return false }
        return true
    }

    static func validResourceID(_ id: String) -> Bool {
        !id.isEmpty && id != "." && id != ".." && !id.contains("/") && !id.contains("\\")
            && id.rangeOfCharacter(from: .controlCharacters) == nil
    }

    private static let localFileExtensions: Set<String> = [
        "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico", "avif", "svg", "heic", "heif", "pdf",
        "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv", "tsv", "txt", "md", "markdown",
        "json", "jsonc", "json5", "htm", "html", "css", "scss", "less",
        "mj", "mjs", "cjs", "jsx", "js", "tsx", "ts", "yaml", "yml", "toml", "xml", "zip",
        "mp3", "wav", "ogg", "opus", "m4a", "aac", "flac", "mp4", "mov", "webm", "mkv",
        "log", "py", "go", "rs", "java", "kt", "swift", "ets", "sh", "sql"
    ]

    private static func localFileLink(_ source: String) -> ChatMessageLink? {
        guard !source.contains("?") else { return nil }
        let afterScheme = String(source.dropFirst("file://".count))
        guard let slashIndex = afterScheme.firstIndex(of: "/") else { return nil }
        let host = String(afterScheme[..<slashIndex]).lowercased()
        guard host.isEmpty || host == "localhost",
              let rawPath = stripLineFragment(String(afterScheme[slashIndex...])),
              let normalized = normalizedLocalFilePath(rawPath, allowWindowsLeadingSlash: true) else { return nil }
        return .workspaceFile(path: normalized)
    }

    private static func bareLocalFileLink(_ source: String) -> ChatMessageLink? {
        guard !source.hasPrefix("#"), !source.hasPrefix("//"), !source.contains("?"),
              source.hasPrefix("/") || source.hasPrefix("~/") || source.prefixMatch(of: /^[A-Za-z]:\//) != nil,
              let rawPath = stripLineFragment(source),
              let normalized = normalizedLocalFilePath(rawPath, allowWindowsLeadingSlash: false) else { return nil }
        return .workspaceFile(path: normalized)
    }

    private static func stripLineFragment(_ pathAndFragment: String) -> String? {
        guard let hashIndex = pathAndFragment.firstIndex(of: "#") else { return pathAndFragment }
        let fragment = String(pathAndFragment[pathAndFragment.index(after: hashIndex)...])
        guard fragment.wholeMatch(of: /[lL][1-9][0-9]*/) != nil else { return nil }
        return String(pathAndFragment[..<hashIndex])
    }

    private static func normalizedLocalFilePath(_ rawPath: String, allowWindowsLeadingSlash: Bool) -> String? {
        guard let decoded = rawPath.removingPercentEncoding, !decoded.isEmpty,
              !decoded.contains("\\"), decoded.rangeOfCharacter(from: .controlCharacters) == nil else { return nil }
        var normalized = allowWindowsLeadingSlash && decoded.prefixMatch(of: /^\/[A-Za-z]:\//) != nil
            ? String(decoded.dropFirst())
            : decoded
        if let lineSuffix = normalized.firstMatch(of: /:[1-9][0-9]*$/) {
            normalized = String(normalized[..<lineSuffix.range.lowerBound])
        }
        guard !normalized.hasPrefix("/api/"), !normalized.hasPrefix("/xopc/"), !normalized.hasSuffix("/") else { return nil }
        let body = localFileBody(normalized)
        guard let body, validPath(body), hasKnownLocalFileExtension(body) else { return nil }
        return normalized
    }

    private static func localFileBody(_ normalized: String) -> String? {
        if normalized.prefixMatch(of: /^[A-Za-z]:\//) != nil {
            return String(normalized.dropFirst(3))
        }
        if normalized.hasPrefix("~/") {
            return String(normalized.dropFirst(2))
        }
        return normalized.hasPrefix("/") ? String(normalized.dropFirst()) : nil
    }

    private static func hasKnownLocalFileExtension(_ body: String) -> Bool {
        let fileName = String(body.split(separator: "/").last ?? "")
        guard let dot = fileName.lastIndex(of: ".") else { return false }
        let ext = String(fileName[fileName.index(after: dot)...]).lowercased()
        return localFileExtensions.contains(ext)
    }

    private static func validPath(_ path: String) -> Bool {
        !path.isEmpty && !path.hasPrefix("/") && !path.hasSuffix("/") && !path.contains("\\")
            && path.rangeOfCharacter(from: .controlCharacters) == nil
            && !path.split(separator: "/", omittingEmptySubsequences: false).contains { $0.isEmpty || $0 == "." || $0 == ".." }
    }
}
