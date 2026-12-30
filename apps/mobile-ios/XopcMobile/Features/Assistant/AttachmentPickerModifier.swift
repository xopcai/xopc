import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

enum AttachmentPolicy {
    static let maximumCount = 10
    static let maximumBytes = 32 * 1024 * 1024
    static let maximumChatBytes = 20 * 1024 * 1024
    static let maximumChatTotalBytes = 40 * 1024 * 1024
    static let maximumImageSourceBytes = ImageUploadOptimizer.maxSourceBytes

    static func validateChat(size: Int, current: [MessageAttachment]) throws {
        guard current.count < maximumCount else { throw AttachmentImportError.tooMany }
        guard size > 0 else { throw AttachmentImportError.unreadable }
        guard size <= maximumChatBytes else { throw AttachmentImportError.tooLarge }
        guard current.reduce(0, { $0 + $1.size }) + size <= maximumChatTotalBytes else {
            throw AttachmentImportError.totalTooLarge
        }
    }
}

struct AttachmentPickerModifier: ViewModifier {
    var scopeID = ""
    var singleSelection = false
    @Binding var attachments: [MessageAttachment]
    @Binding var errorMessage: String?
    @Binding var showingPhotoPicker: Bool
    @Binding var showingFilePicker: Bool
    @Binding var showingCameraPicker: Bool
    var importingPhotos: Binding<Bool> = .constant(false)

    @State private var photoItems: [PhotosPickerItem] = []
    @State private var photoImportTask: Task<Void, Never>?
    @State private var photoImportGeneration = 0

    func body(content: Content) -> some View {
        content
            .photosPicker(
                isPresented: $showingPhotoPicker,
                selection: $photoItems,
                maxSelectionCount: singleSelection ? 1 : max(AttachmentPolicy.maximumCount - attachments.count, 1),
                selectionBehavior: singleSelection ? .default : .ordered,
                matching: .images
            )
            .fileImporter(
                isPresented: $showingFilePicker,
                allowedContentTypes: [.item],
                allowsMultipleSelection: !singleSelection,
                onCompletion: importFiles
            )
            .fullScreenCover(isPresented: $showingCameraPicker) {
                CameraPickerView { image in
                    showingCameraPicker = false
                    importCameraImage(image)
                } onCancel: {
                    showingCameraPicker = false
                }
                .ignoresSafeArea()
            }
            .onChange(of: photoItems) {
                photoImportTask?.cancel()
                photoImportGeneration += 1
                importingPhotos.wrappedValue = !photoItems.isEmpty
                guard !photoItems.isEmpty else { return }
                let items = photoItems
                let generation = photoImportGeneration
                photoImportTask = Task { await importPhotos(items, generation: generation) }
            }
            .onChange(of: scopeID) {
                photoImportGeneration += 1
                photoImportTask?.cancel(); photoItems = []; errorMessage = nil
                importingPhotos.wrappedValue = false
            }
            .onDisappear {
                photoImportGeneration += 1
                photoImportTask?.cancel()
                photoItems = []
                importingPhotos.wrappedValue = false
            }
    }

    @MainActor
    private func importCameraImage(_ image: UIImage) {
        errorMessage = nil
        guard let data = image.jpegData(compressionQuality: 0.86) else {
            errorMessage = "无法读取拍摄的照片"
            return
        }
        do {
            try append(data: data, name: "相机-\(Int(Date().timeIntervalSince1970)).jpg", contentType: .jpeg)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    @MainActor
    private func importPhotos(_ items: [PhotosPickerItem], generation: Int) async {
        guard !Task.isCancelled, generation == photoImportGeneration else { return }
        errorMessage = nil
        let firstPhotoNumber = attachments.count + 1
        defer {
            if generation == photoImportGeneration {
                importingPhotos.wrappedValue = false
                photoItems = []
            }
        }
        for (index, item) in items.enumerated() {
            guard !Task.isCancelled, generation == photoImportGeneration else { return }
            guard attachments.count < AttachmentPolicy.maximumCount else {
                errorMessage = "最多添加 \(AttachmentPolicy.maximumCount) 个附件"
                return
            }
            do {
                guard let data = try await item.loadTransferable(type: Data.self) else {
                    throw AttachmentImportError.unreadable
                }
                guard !Task.isCancelled, generation == photoImportGeneration else { return }
                let contentType = item.supportedContentTypes.first ?? .jpeg
                try append(
                    data: data,
                    name: "照片-\(firstPhotoNumber + index).\(contentType.preferredFilenameExtension ?? "jpg")",
                    contentType: contentType
                )
            } catch {
                guard !Task.isCancelled, generation == photoImportGeneration else { return }
                errorMessage = error.localizedDescription
            }
        }
    }

    @MainActor
    private func importFiles(_ result: Result<[URL], Error>) {
        errorMessage = nil
        do {
            for url in try result.get() {
                guard attachments.count < AttachmentPolicy.maximumCount else {
                    throw AttachmentImportError.tooMany
                }
                let grantedAccess = url.startAccessingSecurityScopedResource()
                defer {
                    if grantedAccess {
                        url.stopAccessingSecurityScopedResource()
                    }
                }
                let contentType = UTType(filenameExtension: url.pathExtension) ?? .data
                let mimeType = contentType.preferredMIMEType ?? "application/octet-stream"
                let canOptimize = ImageUploadOptimizer.isOptimizableRasterImage(mimeType: mimeType, fileName: url.lastPathComponent)
                if let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize {
                    if canOptimize {
                        guard size > 0, size <= AttachmentPolicy.maximumImageSourceBytes else {
                            throw AttachmentImportError.tooLarge
                        }
                    } else {
                        try AttachmentPolicy.validateChat(size: size, current: attachments)
                    }
                }
                if canOptimize {
                    let optimized = try ImageUploadOptimizer.optimizeFileForCurrentQuality(
                        at: url,
                        name: url.lastPathComponent,
                        mimeType: mimeType,
                        hardMaxBytes: AttachmentPolicy.maximumChatBytes
                    )
                    let finalType = UTType(mimeType: optimized.mimeType) ?? contentType
                    try append(data: optimized.data, name: optimized.name, contentType: finalType, alreadyOptimized: true)
                } else {
                    let data = try Data(contentsOf: url)
                    try append(data: data, name: url.lastPathComponent, contentType: contentType, alreadyOptimized: true)
                }
            }
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    @MainActor
    private func append(data: Data, name: String, contentType: UTType, alreadyOptimized: Bool = false) throws {
        let initialMime = contentType.preferredMIMEType ?? "application/octet-stream"
        let prepared: OptimizedImageUpload = if !alreadyOptimized, ImageUploadOptimizer.isOptimizableRasterImage(mimeType: initialMime, fileName: name) {
            ImageUploadOptimizer.optimizeForCurrentQuality(
                data: data,
                name: name,
                mimeType: initialMime,
                hardMaxBytes: AttachmentPolicy.maximumChatBytes
            )
        } else {
            OptimizedImageUpload(data: data, name: name, mimeType: initialMime, optimized: false)
        }
        try AttachmentPolicy.validateChat(size: prepared.data.count, current: attachments)
        let resolvedType = UTType(mimeType: prepared.mimeType) ?? contentType
        attachments.append(MessageAttachment(
            type: resolvedType.conforms(to: .image) ? "image" : "file",
            name: prepared.name,
            mimeType: prepared.mimeType,
            size: prepared.data.count,
            data: prepared.data.base64EncodedString()
        ))
    }
}

private struct CameraPickerView: UIViewControllerRepresentable {
    let onImage: (UIImage) -> Void
    let onCancel: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(onImage: onImage, onCancel: onCancel)
    }

    func makeUIViewController(context: Context) -> UIViewController {
        guard UIImagePickerController.isSourceTypeAvailable(.camera) else {
            return UIHostingController(rootView: CameraUnavailableView(onClose: onCancel))
        }
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_: UIViewController, context _: Context) {}

    @MainActor
    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let onImage: (UIImage) -> Void
        let onCancel: () -> Void

        init(onImage: @escaping (UIImage) -> Void, onCancel: @escaping () -> Void) {
            self.onImage = onImage
            self.onCancel = onCancel
        }

        func imagePickerController(
            _: UIImagePickerController,
            didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
        ) {
            guard let image = info[.originalImage] as? UIImage else {
                onCancel()
                return
            }
            onImage(image)
        }

        func imagePickerControllerDidCancel(_: UIImagePickerController) {
            onCancel()
        }
    }
}

private struct CameraUnavailableView: View {
    let onClose: () -> Void

    var body: some View {
        NavigationStack {
            ContentUnavailableView(
                "相机不可用",
                systemImage: "camera.fill",
                description: Text("当前设备或模拟器不支持相机。")
            )
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭", action: onClose)
                }
            }
        }
    }
}

enum AttachmentImportError: LocalizedError {
    case unreadable
    case tooLarge
    case totalTooLarge
    case tooMany

    var errorDescription: String? {
        switch self {
        case .unreadable:
            "无法读取所选附件"
        case .tooLarge:
            AppLocalization.resolve("聊天附件单个不能超过 20 MiB")
        case .totalTooLarge:
            AppLocalization.resolve("聊天附件合计不能超过 40 MiB")
        case .tooMany:
            "最多添加 10 个附件"
        }
    }
}
