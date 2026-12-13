import CoreGraphics
import CoreImage
import Foundation
import UIKit
import Vision

/// Decodes a QR code locally from an image file or photo library asset.
/// Pairing invitations must never be logged or persisted here.
enum GatewayQRImageDecoder {
    static func isValidPairingInvitation(_ candidate: String) -> Bool {
        (try? GatewayPairingInvitation.parse(candidate)) != nil
    }

    static func decode(
        fileURL: URL,
        prefer: @Sendable (String) -> Bool = { _ in true }
    ) -> String? {
        let accessed = fileURL.startAccessingSecurityScopedResource()
        defer {
            if accessed {
                fileURL.stopAccessingSecurityScopedResource()
            }
        }
        guard let data = try? Data(contentsOf: fileURL) else { return nil }
        return decode(imageData: data, prefer: prefer)
    }

    static func decode(
        imageData: Data,
        prefer: @Sendable (String) -> Bool = { _ in true }
    ) -> String? {
        guard !imageData.isEmpty, let image = UIImage(data: imageData) else { return nil }
        return decode(image: image, prefer: prefer)
    }

    static func decode(
        image: UIImage,
        prefer: @Sendable (String) -> Bool = { _ in true }
    ) -> String? {
        guard let baseCGImage = normalizedCGImage(from: image) else { return nil }

        var candidates: [CGImage] = []
        if hasAlphaChannel(baseCGImage) {
            if let onWhite = composited(baseCGImage, background: UIColor.white.cgColor) {
                candidates.append(onWhite)
            }
            if let onBlack = composited(baseCGImage, background: UIColor.black.cgColor) {
                candidates.append(onBlack)
            }
        }
        candidates.append(baseCGImage)

        var fallback: String?
        for cgImage in candidates {
            if let value = detectQRCode(in: cgImage, prefer: prefer) {
                if prefer(value) {
                    return value
                }
                if fallback == nil {
                    fallback = value
                }
            }
        }
        return fallback
    }

    private static func detectQRCode(
        in cgImage: CGImage,
        prefer: @Sendable (String) -> Bool
    ) -> String? {
        var fallback: String?
        func consider(_ payloads: [String]) -> String? {
            for raw in payloads {
                let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !trimmed.isEmpty else { continue }
                if prefer(trimmed) {
                    return trimmed
                }
                if fallback == nil {
                    fallback = trimmed
                }
            }
            return nil
        }

        if let matched = consider(detectWithVision(cgImage)) {
            return matched
        }
        let ciImage = CIImage(cgImage: cgImage)
        if let matched = consider(detectWithCoreImage(ciImage)) {
            return matched
        }
        if let inverted = invert(ciImage) {
            if let matched = consider(detectWithCoreImage(inverted)) {
                return matched
            }
            let context = CIContext(options: nil)
            if let invertedCG = context.createCGImage(inverted, from: inverted.extent),
               let matched = consider(detectWithVision(invertedCG))
            {
                return matched
            }
        }
        return fallback
    }

    private static func detectWithVision(_ cgImage: CGImage) -> [String] {
        let request = VNDetectBarcodesRequest()
        request.symbologies = [.qr]
        let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
        guard (try? handler.perform([request])) != nil,
              let observations = request.results
        else { return [] }
        return observations.compactMap(\.payloadStringValue)
    }

    private static func detectWithCoreImage(_ ciImage: CIImage) -> [String] {
        guard let detector = CIDetector(
            ofType: CIDetectorTypeQRCode,
            context: nil,
            options: [CIDetectorAccuracy: CIDetectorAccuracyHigh]
        ) else { return [] }
        return detector.features(in: ciImage).compactMap { ($0 as? CIQRCodeFeature)?.messageString }
    }

    private static func invert(_ ciImage: CIImage) -> CIImage? {
        guard let filter = CIFilter(name: "CIColorInvert") else { return nil }
        filter.setValue(ciImage, forKey: kCIInputImageKey)
        return filter.outputImage
    }

    private static func normalizedCGImage(from image: UIImage) -> CGImage? {
        if image.imageOrientation == .up, let cgImage = image.cgImage {
            return cgImage
        }
        let size = image.size
        guard size.width > 0, size.height > 0 else { return image.cgImage }
        let format = UIGraphicsImageRendererFormat()
        format.scale = image.scale
        format.opaque = false
        let renderer = UIGraphicsImageRenderer(size: size, format: format)
        let rendered = renderer.image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        return rendered.cgImage
    }

    private static func hasAlphaChannel(_ cgImage: CGImage) -> Bool {
        switch cgImage.alphaInfo {
        case .first, .last, .premultipliedFirst, .premultipliedLast:
            true
        default:
            false
        }
    }

    private static func composited(_ cgImage: CGImage, background: CGColor) -> CGImage? {
        let width = cgImage.width
        let height = cgImage.height
        guard width > 0, height > 0 else { return nil }
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let context = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return nil }
        let rect = CGRect(x: 0, y: 0, width: width, height: height)
        context.setFillColor(background)
        context.fill(rect)
        context.draw(cgImage, in: rect)
        return context.makeImage()
    }
}
