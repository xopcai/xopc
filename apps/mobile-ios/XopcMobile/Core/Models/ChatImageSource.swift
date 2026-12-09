import Foundation

enum ChatImageSource: Equatable, Sendable {
    static let byteLimit = 16 * 1024 * 1024

    case workspace(path: String, conversationID: String)
    case embedded(Data)
    case gateway(path: String, query: [URLQueryItem])
    case external(URL)

    static func workspaceURL(_ path: String) -> String {
        var components = URLComponents()
        components.scheme = "xopc"; components.host = "workspace"; components.path = "/file"
        components.queryItems = [URLQueryItem(name: "path", value: path)]
        return components.string ?? ""
    }

    // swiftlint:disable:next cyclomatic_complexity
    static func resolve(_ raw: String, conversationID: String?) -> ChatImageSource? {
        if case let .workspaceFile(path)? = ChatMessageLink.resolve(raw) {
            guard let conversationID, !conversationID.isEmpty else { return nil }
            return .workspace(path: path, conversationID: conversationID)
        }
        if raw.hasPrefix("data:image/") {
            return embeddedImage(raw)
        }
        if raw.hasPrefix("xopc-file-version:") {
            let components = raw.dropFirst("xopc-file-version:".count).split(separator: "/", omittingEmptySubsequences: false)
            guard components.count == 2, let file = encodedSegment(String(components[0])),
                  case .managedFile? = ChatMessageLink.resolve("xopc-file:" + file),
                  UUID(uuidString: String(components[1])) != nil else { return nil }
            return .gateway(path: "/api/files/\(file)/versions/\(components[1])/content", query: [])
        }
        if raw.hasPrefix("xopc-file:") {
            guard let id = encodedSegment(String(raw.dropFirst("xopc-file:".count))) else { return nil }
            return .gateway(path: "/api/files/\(id)/content", query: [])
        }
        if raw.hasPrefix("xopc-space:") {
            let ids = raw.dropFirst("xopc-space:".count).split(separator: "/", omittingEmptySubsequences: false)
            guard ids.count == 2, ids.allSatisfy({ UUID(uuidString: String($0)) != nil }) else { return nil }
            return .gateway(path: "/api/spaces/items/\(ids[0])/versions/\(ids[1])/content", query: [])
        }
        if raw.hasPrefix("xopc-attachment://notes/") {
            let suffix = String(raw.dropFirst("xopc-attachment://notes/".count))
            let components = suffix.split(separator: "/", omittingEmptySubsequences: false)
            guard components.count == 2,
                  let noteID = encodedSegment(String(components[0])),
                  let attachmentID = encodedSegment(String(components[1]))
            else { return nil }
            return .gateway(path: "/api/notes/\(noteID)/media/\(attachmentID)", query: [])
        }
        if raw.hasPrefix("media://") {
            guard let conversationID, !conversationID.isEmpty else { return nil }
            return .gateway(path: "/api/media/read", query: [
                URLQueryItem(name: "uri", value: raw),
                URLQueryItem(name: "conversationId", value: conversationID)
            ])
        }
        if raw.hasPrefix("/api/image-generation/sessions/") {
            return generatedImage(raw)
        }
        guard raw.hasPrefix("https://"), !raw.unicodeScalars.contains(where: { CharacterSet.whitespacesAndNewlines.contains($0) || CharacterSet.controlCharacters.contains($0) || $0 == "\\" }),
              let components = URLComponents(string: raw), components.scheme == "https",
              let host = components.host, !host.isEmpty, components.user == nil, components.password == nil,
              let url = components.url
        else { return nil }
        return .external(url)
    }

    private static func generatedImage(_ raw: String) -> ChatImageSource? {
        let parts = raw.dropFirst("/api/image-generation/sessions/".count).split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 5,
              let sessionSegment = encodedSegment(String(parts[0])),
              parts[1] == "jobs",
              String(parts[2]).range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
              parts[3] == "images",
              let index = Int(parts[4]), index >= 0
        else { return nil }
        return .gateway(path: "/api/image-generation/sessions/\(sessionSegment)/jobs/\(parts[2])/images/\(index)", query: [])
    }

    private static func embeddedImage(_ raw: String) -> ChatImageSource? {
        guard let separator = raw.range(of: ";base64,"),
              raw[..<separator.lowerBound].range(of: #"^data:image/[A-Za-z0-9.+-]+$"#, options: .regularExpression) != nil,
              raw.distance(from: separator.upperBound, to: raw.endIndex) <= byteLimit * 4 / 3 + 4,
              let bytes = Data(base64Encoded: String(raw[separator.upperBound...])), bytes.count <= byteLimit
        else { return nil }
        return .embedded(bytes)
    }

    func request(configuration: GatewayConfiguration) -> URLRequest? {
        switch self {
        case .embedded, .workspace:
            return nil
        case let .gateway(path, query):
            guard var components = URLComponents(url: configuration.baseURL, resolvingAgainstBaseURL: false) else { return nil }
            components.percentEncodedPath = components.percentEncodedPath.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + path
            if !components.percentEncodedPath.hasPrefix("/") {
                components.percentEncodedPath = "/" + components.percentEncodedPath
            }
            components.queryItems = query.isEmpty ? nil : query
            guard let url = components.url else { return nil }
            var request = URLRequest(url: url)
            if !configuration.token.isEmpty {
                request.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
            }
            return request
        case let .external(url):
            return URLRequest(url: url)
        }
    }

    private static func encodedSegment(_ raw: String) -> String? {
        guard let decoded = raw.removingPercentEncoding, !decoded.isEmpty,
              decoded != ".", decoded != "..", !decoded.contains("\\"),
              !decoded.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains)
        else { return nil }
        return decoded.addingPercentEncoding(withAllowedCharacters: CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~"))
    }
}
