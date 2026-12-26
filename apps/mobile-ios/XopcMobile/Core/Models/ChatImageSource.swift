import CoreGraphics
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

enum ChatImageLayout {
    static let maxVisible = 9
    static let collageGap: CGFloat = 2
    static let userMediaInset: CGFloat = 0
    static let userMultiPhotoVerticalPadding: CGFloat = 8
    static let userSinglePhotoMinWidth: CGFloat = 216
    static let userMultiPhotoMinWidth: CGFloat = 264
    static let userPhotoMaxWidth: CGFloat = 268
    static let captionedSinglePhotoMaxHeight: CGFloat = 220
    static let singlePhotoMaxHeight: CGFloat = 280
    static let singlePhotoMinHeight: CGFloat = 112
    static let standalonePhotoMinWidth: CGFloat = 156
    static let standalonePhotoMaxWidth: CGFloat = 256
    static let defaultAspectRatio: CGFloat = 4.0 / 3.0
    static let tallPortraitAspectThreshold: CGFloat = 0.65

    struct CollageRow: Equatable {
        let startIndex: Int
        let count: Int
        let tileWidth: CGFloat
        let tileHeight: CGFloat
    }

    enum CollagePlan: Equatable {
        case asymmetricThree(totalHeight: CGFloat, leftWidth: CGFloat, rightWidth: CGFloat, rightTileHeight: CGFloat)
        case rows([CollageRow])
    }

    static func overflowCount(for imageCount: Int) -> Int {
        max(0, imageCount - maxVisible)
    }

    static func userPhotoBubbleWidth(maxBubbleWidth: CGFloat, textWidth: CGFloat, imageCount: Int, imageOnly: Bool) -> CGFloat {
        let safeMax = max(44, maxBubbleWidth)
        if imageOnly, imageCount <= 1 {
            return min(safeMax, standalonePhotoMaxWidth)
        }
        let cappedMax = min(safeMax, userPhotoMaxWidth)
        if imageOnly {
            return cappedMax
        }
        let preferredMin = imageCount > 1 ? userMultiPhotoMinWidth : userSinglePhotoMinWidth
        let minWidth = min(cappedMax, preferredMin)
        return min(cappedMax, max(minWidth, textWidth))
    }

    static func prefersTopCrop(naturalRatio: CGFloat?) -> Bool {
        guard let ratio = naturalRatio, ratio.isFinite, ratio > 0 else { return false }
        return ratio < tallPortraitAspectThreshold
    }

    static func singleImageSize(availableWidth: CGFloat, naturalRatio: CGFloat?, fillWidth: Bool) -> CGSize {
        let safeAvailable = max(1, availableWidth)
        let validRatio = naturalRatio.flatMap { ($0.isFinite && $0 > 0) ? $0 : nil }
        if fillWidth {
            let clamped = min(1.95, max(0.75, validRatio ?? defaultAspectRatio))
            let height = min(captionedSinglePhotoMaxHeight, max(singlePhotoMinHeight, safeAvailable / clamped))
            return CGSize(width: safeAvailable, height: height)
        }
        let maxWidth = min(safeAvailable, standalonePhotoMaxWidth)
        let minWidth = min(maxWidth, standalonePhotoMinWidth)
        guard let validRatio else {
            let width = min(maxWidth, 232)
            let height = min(singlePhotoMaxHeight, max(singlePhotoMinHeight, width / defaultAspectRatio))
            return CGSize(width: width, height: height)
        }
        let clamped = min(1.85, max(0.62, validRatio))
        if clamped < 0.9 {
            let targetHeight = min(singlePhotoMaxHeight, maxWidth / clamped)
            let width = min(maxWidth, max(minWidth, targetHeight * clamped))
            let height = min(singlePhotoMaxHeight, max(singlePhotoMinHeight, width / clamped))
            return CGSize(width: width, height: height)
        }
        if clamped <= 1.15 {
            let width = min(maxWidth, 228)
            let height = min(singlePhotoMaxHeight, max(singlePhotoMinHeight, width / clamped))
            return CGSize(width: width, height: height)
        }
        let height = min(singlePhotoMaxHeight, max(singlePhotoMinHeight, maxWidth / clamped))
        return CGSize(width: maxWidth, height: height)
    }

    static func collagePlan(imageCount: Int, availableWidth: CGFloat, gap: CGFloat = collageGap) -> CollagePlan {
        let safeWidth = max(2, availableWidth)
        let visible = min(max(0, imageCount), maxVisible)
        if visible == 3 {
            let totalHeight = min(240, max(140, safeWidth * 0.72))
            let usableWidth = max(2, safeWidth - gap)
            let leftWidth = usableWidth * 0.58
            let rightWidth = max(1, usableWidth - leftWidth)
            let rightTileHeight = max(1, (totalHeight - gap) / 2)
            return .asymmetricThree(
                totalHeight: totalHeight,
                leftWidth: leftWidth,
                rightWidth: rightWidth,
                rightTileHeight: rightTileHeight
            )
        }
        let counts = collageRowCounts(for: visible)
        var rows: [CollageRow] = []
        var offset = 0
        for count in counts {
            let tileWidth = max(1, (safeWidth - gap * CGFloat(count - 1)) / CGFloat(count))
            let tileHeight = collageTileHeight(visible: visible, rowCount: count, safeWidth: safeWidth, gap: gap, tileWidth: tileWidth)
            rows.append(CollageRow(startIndex: offset, count: count, tileWidth: tileWidth, tileHeight: tileHeight))
            offset += count
        }
        return .rows(rows)
    }

    private static func collageRowCounts(for visible: Int) -> [Int] {
        switch visible {
        case 0: []
        case 1: [1]
        case 2: [2]
        case 4: [2, 2]
        case 5: [2, 3]
        case 6: [3, 3]
        case 7: [2, 3, 2]
        case 8: [2, 3, 3]
        default: [3, 3, 3]
        }
    }

    private static func collageTileHeight(
        visible: Int,
        rowCount: Int,
        safeWidth: CGFloat,
        gap: CGFloat,
        tileWidth: CGFloat
    ) -> CGFloat {
        if visible == 2 {
            return max(100, (safeWidth - gap) * 0.56)
        }
        if visible == 4 {
            return min(144, max(96, tileWidth))
        }
        if rowCount == 2 {
            let factor: CGFloat = visible == 5 ? 0.46 : 0.42
            let minimum: CGFloat = visible == 5 ? 92 : 88
            return max(minimum, (safeWidth - gap) * factor)
        }
        return max(64, tileWidth)
    }
}

enum ChatImageStackLayout {
    static let maxVisibleLayers = 3
    static let cardAspectRatio: CGFloat = 4.0 / 5.0

    struct LayerTransform: Equatable {
        let offsetX: CGFloat
        let offsetY: CGFloat
        let rotationDegrees: Double
        let scale: CGFloat
        let opacity: Double
        let zIndex: Double
    }

    static func wrappedIndex(_ index: Int, count: Int) -> Int {
        guard count > 0 else { return 0 }
        return ((index % count) + count) % count
    }

    static func visibleIndices(activeIndex: Int, count: Int) -> [Int] {
        guard count > 0 else { return [] }
        let visibleCount = min(count, maxVisibleLayers)
        let active = wrappedIndex(activeIndex, count: count)
        return (0 ..< visibleCount).map { offset in
            wrappedIndex(active + offset, count: count)
        }
    }

    static func layer(at offset: Int, compact: Bool) -> LayerTransform {
        switch offset {
        case 0:
            LayerTransform(offsetX: 0, offsetY: 0, rotationDegrees: 0, scale: 1.0, opacity: 1.0, zIndex: 30)
        case 1:
            LayerTransform(
                offsetX: compact ? 10 : 13,
                offsetY: compact ? 5 : 6,
                rotationDegrees: compact ? 3.0 : 3.2,
                scale: 0.96,
                opacity: 0.96,
                zIndex: 20
            )
        default:
            LayerTransform(
                offsetX: compact ? 18 : 22,
                offsetY: compact ? 9 : 11,
                rotationDegrees: compact ? 5.2 : 5.6,
                scale: 0.92,
                opacity: 0.84,
                zIndex: 10
            )
        }
    }

    static func cardSize(availableWidth: CGFloat, compact: Bool) -> CGSize {
        let horizontalReserve: CGFloat = compact ? 44 : 52
        let maxCardWidth: CGFloat = compact ? 196 : 236
        let minCardWidth: CGFloat = compact ? 132 : 156
        let safeWidth = max(minCardWidth, min(maxCardWidth, availableWidth - horizontalReserve))
        return CGSize(width: safeWidth, height: (safeWidth / cardAspectRatio).rounded())
    }
}
