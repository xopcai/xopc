import CoreGraphics
import Foundation
import ImageIO
import Testing
@testable import XopcMobile

struct ChatImageSourceTests {
    private let configuration = GatewayConfiguration(
        baseURL: URL(string: "http://127.0.0.1:18790")!,
        token: "secret-token"
    )

    @Test func workspaceImagesRetainConversationScopeAndRejectTraversal() {
        let source = ChatImageSource.resolve(ChatImageSource.workspaceURL("照片/橘猫 & 高清.jpg"), conversationID: "chat-1")
        #expect(source == .workspace(path: "照片/橘猫 & 高清.jpg", conversationID: "chat-1"))
        #expect(ChatImageSource.resolve("/xopc/workspace/file?path=cat.jpg", conversationID: "chat-1") == .workspace(path: "cat.jpg", conversationID: "chat-1"))
        #expect(ChatImageSource.resolve("/Users/me/kitten.jpg", conversationID: "chat-1") == .workspace(path: "/Users/me/kitten.jpg", conversationID: "chat-1"))
        #expect(ChatImageSource.resolve("/Users/me/kitten.jpg", conversationID: nil) == nil)
        #expect(ChatImageSource.resolve("xopc://workspace/file?path=cat.jpg", conversationID: nil) == nil)
        #expect(ChatImageSource.resolve("xopc://workspace/file?path=../cat.jpg", conversationID: "chat-1") == nil)
        #expect(ChatImageSource.resolve("/Users/me/../kitten.jpg", conversationID: "chat-1") == nil)
    }

    @Test func readingImagesCollapseOnlyTheMatchingGenericLink() {
        let image = MarkdownBlock.image(alt: "Cat", source: "xopc://workspace/file?path=cat.jpg")
        #expect(MarkdownBlock.redundantImageLink(.paragraph("[查看高清图片](/xopc/workspace/file?path=cat.jpg)"), followedBy: image))
        #expect(!MarkdownBlock.redundantImageLink(.paragraph("[下载图片](xopc://workspace/file?path=cat.jpg)"), followedBy: image))
        #expect(!MarkdownBlock.redundantImageLink(.paragraph("[查看大图](xopc://workspace/file?path=other.jpg)"), followedBy: image))
        #expect(!MarkdownBlock.redundantImageLink(.paragraph("说明 [查看大图](xopc://workspace/file?path=cat.jpg)"), followedBy: image))
    }

    @Test func gatewayImagesUseAuthenticatedRoutes() throws {
        let references = [
            ("xopc-file:file%2Fone", "/api/files/file%2Fone/content"),
            ("xopc-attachment://notes/note-1/attachment-2", "/api/notes/note-1/media/attachment-2")
        ]
        for (source, path) in references {
            let request = ChatImageSource.resolve(source, conversationID: nil)?.request(configuration: configuration)
            #expect(try URLComponents(url: #require(request?.url), resolvingAgainstBaseURL: false)?.percentEncodedPath == path)
            #expect(request?.value(forHTTPHeaderField: "Authorization") == "Bearer secret-token")
        }
        let media = ChatImageSource.resolve("media://messages/image.png", conversationID: "chat-1")?
            .request(configuration: configuration)
        let query = try URLComponents(url: #require(media?.url), resolvingAgainstBaseURL: false)?.queryItems
        #expect(media?.url?.path == "/api/media/read")
        #expect(query?.first(where: { $0.name == "conversationId" })?.value == "chat-1")
        #expect(query?.first(where: { $0.name == "uri" })?.value == "media://messages/image.png")
    }

    @Test func versionedAttachmentsUseTheirImmutableContentRoute() {
        let id = "11111111-1111-4111-8111-111111111111"
        let source = ChatImageSource.resolve("xopc-file-version:report/\(id)", conversationID: nil)
        #expect(source == .gateway(path: "/api/files/report/versions/\(id)/content", query: []))
        #expect(ChatImageSource.resolve("xopc-file-version:report/latest", conversationID: nil) == nil)
        #expect(ChatImageSource.resolve("xopc-file-version:folder%2Freport/\(id)", conversationID: nil) == nil)
    }

    @Test func externalImagesNeverReceiveGatewayCredentials() {
        let request = ChatImageSource.resolve("https://example.com/image.png", conversationID: "chat-1")?
            .request(configuration: configuration)
        #expect(request?.url?.host == "example.com")
        #expect(request?.value(forHTTPHeaderField: "Authorization") == nil)
        #expect(ChatImageSource.resolve("https://user@example.com/image.png", conversationID: nil) == nil)
        #expect(ChatImageSource.resolve("http://example.com/image.png", conversationID: nil) == nil)
        #expect(ChatImageSource.resolve("file:///private/image.png", conversationID: nil) == nil)
        #expect(ChatImageSource.resolve("media://messages/image.png", conversationID: nil) == nil)
    }

    @Test func embeddedImagesAreBoundedAndDoNotMakeRequests() {
        let source = ChatImageSource.resolve("data:image/png;base64,aGVsbG8=", conversationID: nil)
        guard case let .embedded(data)? = source else {
            Issue.record("Expected embedded image bytes")
            return
        }
        #expect(String(data: data, encoding: .utf8) == "hello")
        #expect(source?.request(configuration: configuration)?.url == nil)
        #expect(ChatImageSource.resolve("data:text/html;base64,aGVsbG8=", conversationID: nil) == nil)
    }

    @MainActor @Test func chatHistoryRestoresImageAndVoiceOnlyMessages() throws {
        let data = Data(#"""
        [
          {"id":"photo","role":"user","content":"","media":[{"id":"image-1","type":"image","name":"trip.png","mimeType":"image/png","size":128,"uri":"media://inbound/trip.png"}]},
          {"id":"voice","role":"user","content":"","media":[{"id":"audio-1","type":"audio","name":"voice.m4a","mimeType":"audio/mp4","size":256,"uri":"media://inbound/voice.m4a","duration":4.2}]}
        ]
        """#.utf8)
        let wire = try JSONDecoder().decode([WireMessage].self, from: data)
        let timeline = AssistantState.timeline(from: wire)

        #expect(timeline.count == 2)
        #expect(timeline[0].attachments.first?.isImage == true)
        #expect(timeline[0].attachments.first?.uri == "media://inbound/trip.png")
        #expect(timeline[1].attachments.first?.isAudio == true)
        #expect(timeline[1].attachments.first?.duration == 4.2)
    }

    @Test func textualMessageContentDoesNotDiscardHistory() throws {
        let data = Data(#"{"id":"legacy","role":"assistant","content":"Done","rawContent":"Done"}"#.utf8)
        let message = try JSONDecoder().decode(WireMessage.self, from: data)
        #expect(message.content.text == "Done")
        #expect(message.details.isEmpty)
    }

    @Test func chatHistoryKeepsDocumentResolutionAndPreviewText() throws {
        let data = Data(#"{"type":"file","name":"report.pdf","mimeType":"application/pdf","size":128,"workspaceRelativePath":"reports/report.pdf","extractedText":"Report summary"}"#.utf8)
        let attachment = try JSONDecoder().decode(HistoryAttachment.self, from: data)
        #expect(attachment.id == "reports/report.pdf")
        #expect(attachment.workspaceRelativePath == "reports/report.pdf")
        #expect(attachment.extractedText == "Report summary")
        #expect(attachment.isImage == false)
        #expect(attachment.isAudio == false)
    }

    @Test func chatHistoryResolvesFilesAddressedOnlyByFileID() throws {
        let data = Data(#"{"type":"image","fileId":"managed-image","name":"report.png"}"#.utf8)
        let attachment = try JSONDecoder().decode(HistoryAttachment.self, from: data)
        #expect(attachment.id == "managed-image")
        #expect(attachment.managedFileID == "managed-image")
        #expect(attachment.imageSource == "xopc-file:managed-image")
    }

    @Test func chatAttachmentsMatchHarmonySizeLimits() throws {
        func attachment(size: Int) -> MessageAttachment {
            MessageAttachment(type: "file", name: "file.txt", mimeType: "text/plain", size: size, data: "")
        }
        #expect(throws: AttachmentImportError.self) {
            try AttachmentPolicy.validateChat(size: 20 * 1024 * 1024 + 1, current: [])
        }
        try AttachmentPolicy.validateChat(size: 20 * 1024 * 1024, current: [])
        #expect(throws: AttachmentImportError.self) {
            try AttachmentPolicy.validateChat(size: 1, current: [attachment(size: 40 * 1024 * 1024)])
        }
        #expect(throws: AttachmentImportError.self) {
            try AttachmentPolicy.validateChat(size: 1, current: Array(repeating: attachment(size: 1), count: 10))
        }
    }

    @Test func imageUploadOptimizerDownscalesOversizedRasterImage() throws {
        let width = 3000
        let height = 2000
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let context = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            Issue.record("Could not create test bitmap context")
            return
        }
        context.setFillColor(red: 0.2, green: 0.5, blue: 0.8, alpha: 1.0)
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let cgImage = try #require(context.makeImage())
        let rawPNG = NSMutableData()
        let dest = try #require(CGImageDestinationCreateWithData(rawPNG, "public.png" as CFString, 1, nil))
        CGImageDestinationAddImage(dest, cgImage, nil)
        #expect(CGImageDestinationFinalize(dest))

        let result = ImageUploadOptimizer.optimize(
            data: rawPNG as Data,
            name: "photo.png",
            mimeType: "image/png",
            targetBytes: 2 * 1024 * 1024,
            maxDimension: 2048,
            hardMaxBytes: 20 * 1024 * 1024,
            skipBelowBytes: 0
        )
        #expect(result.optimized)
        #expect(result.mimeType == "image/jpeg")
        #expect(result.name == "photo.jpg")
        #expect(result.data.count <= 2 * 1024 * 1024)

        let source = try #require(CGImageSourceCreateWithData(result.data as CFData, nil))
        let props = try #require(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])
        let outW = try #require((props[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue)
        let outH = try #require((props[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue)
        #expect(max(outW, outH) <= 2048)
    }

    @Test func imageUploadOptimizerSkipsGIFAndSmallImages() {
        let gif = Data(repeating: 0x47, count: 3 * 1024 * 1024)
        let gifResult = ImageUploadOptimizer.optimize(data: gif, name: "anim.gif", mimeType: "image/gif")
        #expect(!gifResult.optimized)
        #expect(gifResult.data == gif)

        let small = Data(repeating: 0xFF, count: 64 * 1024)
        let smallResult = ImageUploadOptimizer.optimize(data: small, name: "tiny.jpg", mimeType: "image/jpeg")
        #expect(!smallResult.optimized)
        #expect(smallResult.data == small)
    }

    @Test func photoLayoutFillsCaptionedWidthAndPartitionsCollageWithoutEmptySlots() {
        let captioned = ChatImageLayout.singleImageSize(availableWidth: 268, naturalRatio: 9.0 / 20.0, fillWidth: true)
        #expect(captioned.width == 268)
        #expect(captioned.height == ChatImageLayout.captionedSinglePhotoMaxHeight)
        #expect(ChatImageLayout.prefersTopCrop(naturalRatio: 9.0 / 20.0))
        #expect(ChatImageLayout.prefersTopCrop(naturalRatio: 3.0 / 4.0) == false)
        #expect(ChatImageLayout.prefersTopCrop(naturalRatio: 16.0 / 9.0) == false)
        #expect(ChatImageLayout.prefersTopCrop(naturalRatio: nil) == false)

        let standalone = ChatImageLayout.singleImageSize(availableWidth: 310, naturalRatio: 9.0 / 20.0, fillWidth: false)
        #expect(standalone.width >= 168 && standalone.width <= 182)
        #expect(standalone.height == ChatImageLayout.singlePhotoMaxHeight)

        let three = ChatImageLayout.collagePlan(imageCount: 3, availableWidth: 274)
        if case let .asymmetricThree(totalHeight, leftWidth, rightWidth, rightTileHeight) = three {
            #expect(leftWidth > rightWidth)
            #expect(abs((leftWidth + rightWidth) - (274 - ChatImageLayout.collageGap)) < 0.01)
            #expect(abs((rightTileHeight * 2 + ChatImageLayout.collageGap) - totalHeight) < 0.01)
        } else {
            Issue.record("Expected asymmetric 3-photo collage plan")
        }

        let expected: [Int: [Int]] = [
            2: [2], 4: [2, 2], 5: [2, 3], 6: [3, 3],
            7: [2, 3, 2], 8: [2, 3, 3], 9: [3, 3, 3], 12: [3, 3, 3]
        ]
        for (count, shape) in expected {
            if case let .rows(rows) = ChatImageLayout.collagePlan(imageCount: count, availableWidth: 274) {
                #expect(rows.map(\.count) == shape)
            } else {
                Issue.record("Expected row collage plan for \(count) images")
            }
        }
        #expect(ChatImageLayout.overflowCount(for: 9) == 0)
        #expect(ChatImageLayout.overflowCount(for: 12) == 3)
        #expect(ChatImageLayout.userPhotoBubbleWidth(maxBubbleWidth: 320, textWidth: 90, imageCount: 1, imageOnly: false) == 216)
        #expect(ChatImageLayout.userPhotoBubbleWidth(maxBubbleWidth: 320, textWidth: 360, imageCount: 1, imageOnly: false) == 268)
        #expect(ChatImageLayout.userPhotoBubbleWidth(maxBubbleWidth: 320, textWidth: 90, imageCount: 3, imageOnly: false) == 264)
    }

    @Test func imageStackWrapsCircularlyAndCapsVisibleLayersAtThree() {
        #expect(ChatImageStackLayout.wrappedIndex(-1, count: 4) == 3)
        #expect(ChatImageStackLayout.wrappedIndex(4, count: 4) == 0)
        #expect(ChatImageStackLayout.visibleIndices(activeIndex: 0, count: 2) == [0, 1])
        #expect(ChatImageStackLayout.visibleIndices(activeIndex: 3, count: 4) == [3, 0, 1])
        #expect(ChatImageStackLayout.visibleIndices(activeIndex: 0, count: 10).count == 3)

        let top = ChatImageStackLayout.layer(at: 0, compact: false)
        let second = ChatImageStackLayout.layer(at: 1, compact: false)
        let third = ChatImageStackLayout.layer(at: 2, compact: false)
        #expect(top.rotationDegrees == 0 && top.scale == 1.0 && top.zIndex > second.zIndex)
        #expect(second.rotationDegrees > 0 && third.rotationDegrees > second.rotationDegrees)

        let standard = ChatImageStackLayout.cardSize(availableWidth: 320, compact: false)
        let compact = ChatImageStackLayout.cardSize(availableWidth: 264, compact: true)
        #expect(standard.width > compact.width)
        #expect(abs(standard.width / standard.height - ChatImageStackLayout.cardAspectRatio) < 0.02)
    }
}

@MainActor
extension ChatImageSourceTests {
    @Test func thumbnailCacheExposesSynchronousImageAndAspectRatio() async throws {
        MarkdownImageView.clearThumbnailCache()
        defer { MarkdownImageView.clearThumbnailCache() }

        let width = 40
        let height = 20
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let context = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            Issue.record("Could not create test bitmap context")
            return
        }
        context.setFillColor(red: 0.1, green: 0.6, blue: 0.4, alpha: 1.0)
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        let cgImage = try #require(context.makeImage())
        let rawPNG = NSMutableData()
        let dest = try #require(CGImageDestinationCreateWithData(rawPNG, "public.png" as CFString, 1, nil))
        CGImageDestinationAddImage(dest, cgImage, nil)
        #expect(CGImageDestinationFinalize(dest))

        let source = "data:image/png;base64,\((rawPNG as Data).base64EncodedString())"
        #expect(MarkdownImageView.cachedThumbnail(source: source, configuration: configuration, conversationID: "chat-1", maxPixel: 320) == nil)
        #expect(MarkdownImageView.cachedAspectRatio(source: source, configuration: configuration, conversationID: "chat-1") == nil)

        let loaded = await MarkdownImageView.loadThumbnail(
            source: source,
            configuration: configuration,
            conversationID: "chat-1",
            maxPixel: 320
        )
        #expect(loaded != nil)
        #expect(MarkdownImageView.cachedThumbnail(source: source, configuration: configuration, conversationID: "chat-1", maxPixel: 320) != nil)
        let ratio = try #require(MarkdownImageView.cachedAspectRatio(source: source, configuration: configuration, conversationID: "chat-1"))
        #expect(abs(ratio - 2.0) < 0.05)

        MarkdownImageView.clearThumbnailCache()
        #expect(MarkdownImageView.cachedThumbnail(source: source, configuration: configuration, conversationID: "chat-1", maxPixel: 320) == nil)
        #expect(MarkdownImageView.cachedAspectRatio(source: source, configuration: configuration, conversationID: "chat-1") == nil)
    }

    @Test func svgImagesRasterizeToTargetPixelsWithVisibleContent() throws {
        let archiveSVG = Data(#"""
        <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">
          <path fill="#000000" d="M3.92 4.89 A3.20 3.20 0 0 1 6.88 2.90 L17.12 2.90 A3.20 3.20 0 0 1 20.08 4.89
            L21.79 9.10 A2.80 2.80 0 0 1 22.00 10.15 L22.00 17.60 A3.50 3.50 0 0 1 18.50 21.10 L5.50 21.10
            A3.50 3.50 0 0 1 2.00 17.60 L2.00 10.15 A2.80 2.80 0 0 1 2.21 9.10 Z
            M4.63 8.46 A0.25 0.25 0 0 0 4.86 8.80 L19.14 8.80 A0.25 0.25 0 0 0 19.37 8.46 L18.23 5.65
            A1.20 1.20 0 0 0 17.12 4.90 L6.88 4.90 A1.20 1.20 0 0 0 5.77 5.65 Z
            M4.00 17.60 A1.50 1.50 0 0 0 5.50 19.10 L18.50 19.10 A1.50 1.50 0 0 0 20.00 17.60 L20.00 11.15
            A0.35 0.35 0 0 0 19.65 10.80 L4.35 10.80 A0.35 0.35 0 0 0 4.00 11.15 Z
            M9.50 13.90 L14.50 13.90 A1.00 1.00 0 0 1 14.50 15.90 L9.50 15.90 A1.00 1.00 0 0 1 9.50 13.90 Z"/>
        </svg>
        """#.utf8)

        let thumb = try #require(ChatImageDecoder.decodeThumbnail(archiveSVG, maxPixel: 600))
        #expect(thumb.width == 600)
        #expect(thumb.height == 600)

        let full = try #require(ChatImageDecoder.decodeFullImage(archiveSVG))
        #expect(full.width == 2048)
        #expect(full.height == 2048)

        var pixelBuffer = [UInt8](repeating: 0, count: thumb.width * thumb.height * 4)
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let drew = pixelBuffer.withUnsafeMutableBytes { raw -> Bool in
            guard let context = CGContext(
                data: raw.baseAddress,
                width: thumb.width,
                height: thumb.height,
                bitsPerComponent: 8,
                bytesPerRow: thumb.width * 4,
                space: colorSpace,
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
            ) else { return false }
            context.draw(thumb, in: CGRect(x: 0, y: 0, width: thumb.width, height: thumb.height))
            return true
        }
        #expect(drew)
        let opaquePixels = stride(from: 3, to: pixelBuffer.count, by: 4).reduce(0) { count, idx in
            count + (pixelBuffer[idx] > 0 ? 1 : 0)
        }
        #expect(opaquePixels > 10000)
    }

    @Test func svgImagesPreserveAspectRatioAndRejectEntities() async throws {
        MarkdownImageView.clearThumbnailCache()
        defer { MarkdownImageView.clearThumbnailCache() }

        let wideSVG = Data(##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 60"><rect width="120" height="60" fill="#2563eb"/></svg>"##.utf8)
        let wideThumb = try #require(ChatImageDecoder.decodeThumbnail(wideSVG, maxPixel: 320))
        #expect(wideThumb.width == 320)
        #expect(wideThumb.height == 160)

        let source = "data:image/svg+xml;base64,\(wideSVG.base64EncodedString())"
        let loaded = await MarkdownImageView.loadThumbnail(
            source: source,
            configuration: configuration,
            conversationID: "chat-1",
            maxPixel: 320
        )
        #expect(loaded != nil)
        let ratio = try #require(MarkdownImageView.cachedAspectRatio(source: source, configuration: configuration, conversationID: "chat-1"))
        #expect(abs(ratio - 2.0) < 0.05)

        let unsafeSVG = Data(#"<!DOCTYPE svg [<!ENTITY x "y">]><svg viewBox="0 0 24 24"><rect width="24" height="24"/></svg>"#.utf8)
        #expect(ChatImageDecoder.decodeThumbnail(unsafeSVG, maxPixel: 320) == nil)
    }
}
