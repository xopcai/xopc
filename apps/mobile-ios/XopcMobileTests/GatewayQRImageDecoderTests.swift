import CoreGraphics
import CoreImage
import Foundation
import Testing
import UIKit
@testable import XopcMobile

struct GatewayQRImageDecoderTests {
    private func makeQRImage(
        _ payload: String,
        size: CGFloat = 320,
        foreground: UIColor = .black,
        background: UIColor = .white
    ) -> UIImage {
        let filter = CIFilter(name: "CIQRCodeGenerator")!
        filter.setValue(Data(payload.utf8), forKey: "inputMessage")
        filter.setValue("M", forKey: "inputCorrectionLevel")
        let qrCI = filter.outputImage!

        let colored: CIImage
        if let falseColor = CIFilter(name: "CIFalseColor") {
            falseColor.setValue(qrCI, forKey: kCIInputImageKey)
            falseColor.setValue(CIColor(color: foreground), forKey: "inputColor0")
            falseColor.setValue(CIColor(color: background), forKey: "inputColor1")
            colored = falseColor.outputImage ?? qrCI
        } else {
            colored = qrCI
        }

        let scale = max(1, floor(size / max(colored.extent.width, colored.extent.height)))
        let scaled = colored.transformed(by: CGAffineTransform(scaleX: scale, y: scale))
        let context = CIContext(options: nil)
        let cgImage = context.createCGImage(scaled, from: scaled.extent)!
        return UIImage(cgImage: cgImage)
    }

    @Test func decodesStandardLocalQRPngFileURL() throws {
        let payload = "https://link.xopc.ai/c#ios-local-file-qr"
        let image = makeQRImage(payload)
        let data = try #require(image.pngData())
        let tempURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("xopc-qr-\(UUID().uuidString).png")
        try data.write(to: tempURL)
        defer { try? FileManager.default.removeItem(at: tempURL) }

        #expect(GatewayQRImageDecoder.decode(fileURL: tempURL) == payload)
    }

    @Test func decodesTransparentBackgroundQRPng() throws {
        let payload = "https://link.xopc.ai/c#ios-transparent-qr"
        let image = makeQRImage(payload, foreground: .black, background: .clear)
        let data = try #require(image.pngData())

        #expect(GatewayQRImageDecoder.decode(imageData: data) == payload)
    }

    @Test func prefersMatchingPairingQRWhenScreenshotContainsMultipleQRCodes() throws {
        let decoy = "https://example.com/decoy"
        let invitation = "https://link.xopc.ai/c#ios-preferred-qr"
        let left = makeQRImage(decoy, size: 220)
        let right = makeQRImage(invitation, size: 220)

        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let combined = UIGraphicsImageRenderer(size: CGSize(width: 600, height: 320), format: format).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 600, height: 320))
            left.draw(in: CGRect(x: 32, y: 50, width: 220, height: 220))
            right.draw(in: CGRect(x: 348, y: 50, width: 220, height: 220))
        }

        let decoded = GatewayQRImageDecoder.decode(image: combined) { candidate in
            candidate.hasPrefix("https://link.xopc.ai/c#")
        }
        #expect(decoded == invitation)
    }

    @Test func returnsNilForBlankImageWithoutQRCode() throws {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let blank = UIGraphicsImageRenderer(size: CGSize(width: 240, height: 240), format: format).image { ctx in
            UIColor.white.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 240, height: 240))
        }
        let data = try #require(blank.pngData())

        #expect(GatewayQRImageDecoder.decode(imageData: data) == nil)
    }
}
