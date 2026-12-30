import Foundation
import UniformTypeIdentifiers

enum NoteAttachmentUpload {
    static func prepareFile(at url: URL) throws -> OptimizedImageUpload {
        let rawMime = UTType(filenameExtension: url.pathExtension)?.preferredMIMEType
            ?? "application/octet-stream"
        let canOptimize = ImageUploadOptimizer.isOptimizableRasterImage(mimeType: rawMime, fileName: url.lastPathComponent)
        if let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
           size > (canOptimize ? ImageUploadOptimizer.maxSourceBytes : AttachmentPolicy.maximumBytes)
        {
            throw NoteUploadError.tooLarge
        }
        let prepared = if canOptimize {
            try ImageUploadOptimizer.optimizeFileForCurrentQuality(
                at: url,
                name: url.lastPathComponent,
                mimeType: rawMime,
                hardMaxBytes: AttachmentPolicy.maximumBytes
            )
        } else {
            try OptimizedImageUpload(
                data: Data(contentsOf: url),
                name: url.lastPathComponent,
                mimeType: rawMime,
                optimized: false
            )
        }
        guard !prepared.data.isEmpty, prepared.data.count <= AttachmentPolicy.maximumBytes else { throw NoteUploadError.tooLarge }
        return prepared
    }
}

enum NoteUploadError: LocalizedError {
    case tooLarge
    case tooMany

    var errorDescription: String? {
        switch self {
        case .tooLarge: AppLocalization.string("单个附件不能超过 32 MiB", locale: AppLocalization.selectedLocale)
        case .tooMany:
            String(format: AppLocalization.string("最多添加 %lld 个附件", locale: AppLocalization.selectedLocale), AttachmentPolicy.maximumCount)
        }
    }
}
