import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

struct OptimizedImageUpload: Sendable {
    let data: Data
    let name: String
    let mimeType: String
    let optimized: Bool
}

enum ImageUploadOptimizer {
    static let targetBytes = 2 * 1024 * 1024
    static let skipBelowBytes = 512 * 1024
    static let maxDimension = 2048
    static let maxSourceBytes = 64 * 1024 * 1024

    private static let webSafeMIMEs: Set<String> = ["image/jpeg", "image/png", "image/webp"]
    private static let skipMIMEs: Set<String> = ["image/gif", "image/svg+xml"]

    static func normalizedMIME(_ mimeType: String?, fileName: String) -> String {
        let cleaned = (mimeType ?? "")
            .split(separator: ";", maxSplits: 1)
            .first?
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased() ?? ""
        if cleaned.hasPrefix("image/") { return cleaned }
        let ext = (fileName as NSString).pathExtension.lowercased()
        switch ext {
        case "jpg", "jpeg": return "image/jpeg"
        case "png": return "image/png"
        case "webp": return "image/webp"
        case "gif": return "image/gif"
        case "svg", "svgz": return "image/svg+xml"
        case "heic": return "image/heic"
        case "heif": return "image/heif"
        case "bmp": return "image/bmp"
        case "tif", "tiff": return "image/tiff"
        case "avif": return "image/avif"
        default: return cleaned
        }
    }

    static func isOptimizableRasterImage(mimeType: String?, fileName: String) -> Bool {
        let mime = normalizedMIME(mimeType, fileName: fileName)
        guard !skipMIMEs.contains(mime) else { return false }
        return mime.hasPrefix("image/")
    }

    static func replaceExtension(_ fileName: String, with ext: String) -> String {
        let trimmed = fileName.trimmingCharacters(in: .whitespacesAndNewlines)
        let base = trimmed.isEmpty ? "image" : trimmed
        let ns = base as NSString
        let withoutExt = ns.deletingPathExtension
        if withoutExt.isEmpty { return "\(base).\(ext)" }
        return "\(withoutExt).\(ext)"
    }

    static func optimize(
        data: Data,
        name: String,
        mimeType: String,
        targetBytes: Int = ImageUploadOptimizer.targetBytes,
        maxDimension: Int = ImageUploadOptimizer.maxDimension,
        hardMaxBytes: Int = ImageUploadOptimizer.targetBytes,
        skipBelowBytes: Int = ImageUploadOptimizer.skipBelowBytes
    ) -> OptimizedImageUpload {
        let normalized = normalizedMIME(mimeType, fileName: name)
        guard !data.isEmpty,
              data.count <= maxSourceBytes,
              isOptimizableRasterImage(mimeType: normalized, fileName: name)
        else {
            return OptimizedImageUpload(data: data, name: name, mimeType: mimeType, optimized: false)
        }

        let webSafe = webSafeMIMEs.contains(normalized)
        if webSafe, skipBelowBytes > 0, data.count <= skipBelowBytes, data.count <= targetBytes {
            return OptimizedImageUpload(data: data, name: name, mimeType: normalized, optimized: false)
        }

        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else {
            return OptimizedImageUpload(data: data, name: name, mimeType: mimeType, optimized: false)
        }

        return optimizeSource(
            source,
            originalData: data,
            originalCount: data.count,
            name: name,
            normalizedMIME: normalized,
            webSafe: webSafe,
            targetBytes: targetBytes,
            maxDimension: maxDimension,
            hardMaxBytes: hardMaxBytes
        )
    }

    /// Downsample directly from a file URL when possible to avoid peak memory spikes on large photos.
    static func optimizeFile(
        at url: URL,
        name: String,
        mimeType: String,
        targetBytes: Int = ImageUploadOptimizer.targetBytes,
        maxDimension: Int = ImageUploadOptimizer.maxDimension,
        hardMaxBytes: Int = ImageUploadOptimizer.targetBytes,
        skipBelowBytes: Int = ImageUploadOptimizer.skipBelowBytes
    ) throws -> OptimizedImageUpload {
        let normalized = normalizedMIME(mimeType, fileName: name)
        let values = try url.resourceValues(forKeys: [.fileSizeKey])
        let fileSize = values.fileSize ?? 0
        guard fileSize > 0, fileSize <= maxSourceBytes else {
            throw CocoaError(.fileReadTooLarge)
        }

        guard isOptimizableRasterImage(mimeType: normalized, fileName: name) else {
            let data = try Data(contentsOf: url)
            return OptimizedImageUpload(data: data, name: name, mimeType: mimeType, optimized: false)
        }

        let webSafe = webSafeMIMEs.contains(normalized)
        if webSafe, skipBelowBytes > 0, fileSize <= skipBelowBytes, fileSize <= targetBytes {
            let data = try Data(contentsOf: url)
            return OptimizedImageUpload(data: data, name: name, mimeType: normalized, optimized: false)
        }

        if let source = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary) {
            let dims = pixelDimensions(of: source)
            let longest = max(dims.width, dims.height)
            if webSafe, fileSize <= targetBytes, longest > 0, longest <= maxDimension {
                let data = try Data(contentsOf: url)
                return OptimizedImageUpload(data: data, name: name, mimeType: normalized, optimized: false)
            }
            if let encoded = encodeBestJPEG(from: source, targetBytes: targetBytes, maxDimension: maxDimension) {
                let mustConvert = !webSafe || fileSize > hardMaxBytes
                if mustConvert || encoded.count < fileSize {
                    return OptimizedImageUpload(
                        data: encoded,
                        name: replaceExtension(name, with: "jpg"),
                        mimeType: "image/jpeg",
                        optimized: true
                    )
                }
            }
        }

        let fallbackData = try Data(contentsOf: url)
        return OptimizedImageUpload(data: fallbackData, name: name, mimeType: mimeType, optimized: false)
    }

    private static func optimizeSource(
        _ source: CGImageSource,
        originalData: Data,
        originalCount: Int,
        name: String,
        normalizedMIME: String,
        webSafe: Bool,
        targetBytes: Int,
        maxDimension: Int,
        hardMaxBytes: Int
    ) -> OptimizedImageUpload {
        let dims = pixelDimensions(of: source)
        let longest = max(dims.width, dims.height)
        if webSafe, originalCount <= targetBytes, longest > 0, longest <= maxDimension {
            return OptimizedImageUpload(data: originalData, name: name, mimeType: normalizedMIME, optimized: false)
        }

        guard let encoded = encodeBestJPEG(from: source, targetBytes: targetBytes, maxDimension: maxDimension) else {
            return OptimizedImageUpload(data: originalData, name: name, mimeType: normalizedMIME, optimized: false)
        }

        let mustConvert = !webSafe || originalCount > hardMaxBytes
        if !mustConvert, encoded.count >= originalCount {
            return OptimizedImageUpload(data: originalData, name: name, mimeType: normalizedMIME, optimized: false)
        }

        return OptimizedImageUpload(
            data: encoded,
            name: replaceExtension(name, with: "jpg"),
            mimeType: "image/jpeg",
            optimized: true
        )
    }

    private static func pixelDimensions(of source: CGImageSource) -> (width: Int, height: Int) {
        guard let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] else {
            return (0, 0)
        }
        let width = (props[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue ?? 0
        let height = (props[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue ?? 0
        return (width, height)
    }

    private static func encodeBestJPEG(from source: CGImageSource, targetBytes: Int, maxDimension: Int) -> Data? {
        let attempts: [(dimension: Int, quality: CGFloat)] = [
            (maxDimension, 0.85),
            (maxDimension, 0.74),
            (max(512, Int(Double(maxDimension) * 0.75)), 0.68),
            (max(512, Int(Double(maxDimension) * 0.60)), 0.60),
            (max(384, Int(Double(maxDimension) * 0.50)), 0.50),
            (max(256, Int(Double(maxDimension) * 0.35)), 0.42),
        ]

        var smallest: Data?
        var cachedDimension = 0
        var cachedImage: CGImage?

        for attempt in attempts {
            let cgImage: CGImage
            if attempt.dimension == cachedDimension, let existing = cachedImage {
                cgImage = existing
            } else {
                let options: [CFString: Any] = [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceShouldCacheImmediately: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: attempt.dimension,
                ]
                guard let decoded = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
                    continue
                }
                cachedDimension = attempt.dimension
                cachedImage = decoded
                cgImage = decoded
            }

            guard let candidate = encodeJPEG(cgImage, quality: attempt.quality) else { continue }
            if smallest == nil || candidate.count < smallest!.count {
                smallest = candidate
            }
            if candidate.count <= targetBytes {
                return candidate
            }
        }
        return smallest
    }

    private static func encodeJPEG(_ image: CGImage, quality: CGFloat) -> Data? {
        let mutableData = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(
            mutableData,
            UTType.jpeg.identifier as CFString,
            1,
            nil
        ) else {
            return nil
        }
        let properties: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: quality,
        ]
        CGImageDestinationAddImage(destination, image, properties as CFDictionary)
        guard CGImageDestinationFinalize(destination), mutableData.length > 0 else {
            return nil
        }
        return mutableData as Data
    }
}
