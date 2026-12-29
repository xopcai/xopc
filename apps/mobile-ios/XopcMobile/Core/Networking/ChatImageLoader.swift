import CoreGraphics
import Foundation
import ImageIO
import SwiftDraw
import UIKit

struct ChatImageLoader: Sendable {
    let configuration: GatewayConfiguration
    let session: URLSession

    init(configuration: GatewayConfiguration, session: URLSession = .shared) {
        self.configuration = configuration
        self.session = session
    }

    func load(_ source: ChatImageSource) async throws -> Data {
        if case let .workspace(path, conversationID) = source {
            let attachment = HistoryAttachment(mediaID: nil, type: "image", name: path, mimeType: nil,
                                               size: nil, uri: nil, duration: nil, workspaceRelativePath: path, extractedText: nil)
            let file = try await ChatAttachmentLoader(configuration: configuration, session: session)
                .resolveManagedFile(attachment, conversationID: conversationID)
            guard let resolved = ChatImageSource.resolve("xopc-file:\(file.id)", conversationID: conversationID) else {
                throw ChatImageError.invalidSource
            }
            return try await load(resolved)
        }
        if case let .embedded(data) = source {
            return data
        }
        guard let request = source.request(configuration: configuration) else { throw ChatImageError.invalidSource }
        let (bytes, response) = try await session.bytes(for: GatewayPairingService.shared.signedRequest(request), delegate: ChatImageRedirectBlocker())
        guard let response = response as? HTTPURLResponse, response.statusCode == 200,
              response.value(forHTTPHeaderField: "Content-Type")?.lowercased().hasPrefix("image/") == true
        else { throw ChatImageError.invalidResponse }
        guard response.expectedContentLength <= ChatImageSource.byteLimit else { throw ChatImageError.tooLarge }
        var data = Data()
        if response.expectedContentLength > 0 {
            data.reserveCapacity(Int(response.expectedContentLength))
        }
        for try await byte in bytes {
            guard data.count < ChatImageSource.byteLimit else { throw ChatImageError.tooLarge }
            data.append(byte)
        }
        guard !data.isEmpty else { throw ChatImageError.invalidResponse }
        return data
    }
}

enum ChatImageDecoder {
    private static let maxSVGRasterPixels = 2048
    private static let maxSVGBytes = 2 * 1024 * 1024

    nonisolated static func decodeThumbnail(_ data: Data, maxPixel: Int, cacheImmediately: Bool = false) -> CGImage? {
        if let svg = decodeSVG(data, maxPixel: maxPixel) {
            return svg
        }
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else {
            return nil
        }
        var options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: max(1, maxPixel)
        ]
        if cacheImmediately {
            options[kCGImageSourceShouldCacheImmediately] = true
        }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }

    nonisolated static func decodeFullImage(_ data: Data) -> CGImage? {
        if let svg = decodeSVG(data, maxPixel: maxSVGRasterPixels) {
            return svg
        }
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              let info = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = info[kCGImagePropertyPixelWidth] as? Int,
              let height = info[kCGImagePropertyPixelHeight] as? Int,
              width > 0, height > 0 else { return nil }
        let scale = min(1, 4096 / CGFloat(max(width, height)), sqrt(4_000_000 / (CGFloat(width) * CGFloat(height))))
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: max(1, Int(CGFloat(max(width, height)) * scale))
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }

    nonisolated static func decodeSVG(_ data: Data, maxPixel: Int) -> CGImage? {
        guard !data.isEmpty, data.count <= maxSVGBytes else { return nil }
        // Fast reject binary raster formats before UTF-8 decoding.
        guard let firstByte = data.first,
              firstByte == 0x3C || firstByte == 0xEF || firstByte == 0x20 || firstByte == 0x09 || firstByte == 0x0A || firstByte == 0x0D,
              let text = String(data: data, encoding: .utf8),
              text.range(of: #"<svg[\s>]"#, options: [.regularExpression, .caseInsensitive]) != nil,
              text.range(of: #"<!\s*(DOCTYPE|ENTITY)\b"#, options: [.regularExpression, .caseInsensitive]) == nil
        else {
            return nil
        }
        // SVG defaults a gradient stop's offset to zero. SwiftDraw requires an explicit value.
        let normalized = text.replacingOccurrences(
            of: #"(<stop\b)(?![^>]*\boffset\s*=)"#,
            with: #"$1 offset="0""#,
            options: [.regularExpression, .caseInsensitive]
        )
        guard let svg = SwiftDraw.Image(data: Data(normalized.utf8)),
              svg.size.width.isFinite, svg.size.height.isFinite,
              svg.size.width > 0, svg.size.height > 0
        else { return nil }
        let targetMax = CGFloat(max(1, min(maxPixel, maxSVGRasterPixels)))
        let scale = targetMax / max(svg.size.width, svg.size.height)
        let targetSize = CGSize(
            width: max(1, (svg.size.width * scale).rounded()),
            height: max(1, (svg.size.height * scale).rounded())
        )
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = false
        let renderer = UIGraphicsImageRenderer(size: targetSize, format: format)
        let rendered = renderer.image { context in
            context.cgContext.draw(svg, in: CGRect(origin: .zero, size: targetSize))
        }
        return rendered.cgImage
    }
}

enum ChatImageError: Error {
    case invalidSource
    case invalidResponse
    case tooLarge
}

private final class ChatImageRedirectBlocker: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(
        _: URLSession,
        task _: URLSessionTask,
        willPerformHTTPRedirection _: HTTPURLResponse,
        newRequest _: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}
