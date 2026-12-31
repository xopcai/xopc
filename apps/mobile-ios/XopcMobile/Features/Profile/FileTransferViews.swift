import SwiftUI
import UniformTypeIdentifiers

struct FileShareItem: Identifiable {
    let id = UUID()
    let url: URL
}

struct FileShareSheet: UIViewControllerRepresentable {
    let url: URL

    func makeUIViewController(context _: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [url], applicationActivities: nil)
    }

    func updateUIViewController(_: UIActivityViewController, context _: Context) {}
}

@MainActor
@Observable
final class FileUploadController {
    var isImporting = false
    var isUploading = false
    var error: String?
    var renameDraft = ""
    var isRenamingConflict = false
    private var selectedFile: SelectedFile?

    var hasSelectedFile: Bool {
        selectedFile != nil
    }

    func beginImport() {
        guard !isUploading else { return }
        isImporting = true
    }

    func prepareUpload(
        _ result: Result<URL, Error>,
        configuration: GatewayConfiguration,
        spaceID: String,
        directory: String,
        onUploaded: @escaping @MainActor () async -> Void
    ) async {
        do {
            let url = try result.get()
            let granted = url.startAccessingSecurityScopedResource()
            defer {
                if granted {
                    url.stopAccessingSecurityScopedResource()
                }
            }
            if let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize,
               size > FileTransferLimit.uploadBytes
            {
                throw FileTransferError.tooLargeForUpload
            }
            let data = try Data(contentsOf: url)
            guard data.count <= FileTransferLimit.uploadBytes else { throw FileTransferError.tooLargeForUpload }
            selectedFile = SelectedFile(
                name: url.lastPathComponent,
                mimeType: UTType(filenameExtension: url.pathExtension)?.preferredMIMEType ?? "application/octet-stream",
                data: data
            )
            await uploadSelected(
                configuration: configuration,
                spaceID: spaceID,
                directory: directory,
                onUploaded: onUploaded
            )
        } catch {
            self.error = error.localizedDescription
        }
    }

    func renameAndUpload(
        configuration: GatewayConfiguration,
        spaceID: String,
        directory: String,
        onUploaded: @escaping @MainActor () async -> Void
    ) async {
        guard FileUploadName.isValid(renameDraft), let selectedFile else { return }
        self.selectedFile = SelectedFile(name: renameDraft, mimeType: selectedFile.mimeType, data: selectedFile.data)
        await uploadSelected(
            configuration: configuration,
            spaceID: spaceID,
            directory: directory,
            onUploaded: onUploaded
        )
    }

    func uploadSelected(
        configuration: GatewayConfiguration,
        spaceID: String,
        directory: String,
        onUploaded: @escaping @MainActor () async -> Void
    ) async {
        guard let selectedFile else { return }
        isUploading = true
        defer { isUploading = false }
        do {
            _ = try await GatewayClient(configuration: configuration).uploadFile(
                spaceID: spaceID,
                directory: directory,
                name: selectedFile.name,
                mimeType: selectedFile.mimeType,
                data: selectedFile.data
            )
            self.selectedFile = nil
            error = nil
            await onUploaded()
        } catch {
            if case GatewayClientError.http(statusCode: 409, message: _) = error {
                renameDraft = FileUploadName.suggestedAlternative(to: selectedFile.name)
                isRenamingConflict = true
            } else {
                self.error = FileUploadFailureMessage.resolve(error)
            }
        }
    }
}

private struct FileUploadHostModifier: ViewModifier {
    @Bindable var controller: FileUploadController
    let configuration: GatewayConfiguration
    let spaceID: String
    let directory: String
    let onUploaded: @MainActor () async -> Void

    private var errorPresented: Binding<Bool> {
        Binding(get: { controller.error != nil }, set: {
            if !$0 {
                controller.error = nil
            }
        })
    }

    func body(content: Content) -> some View {
        content
            .fileImporter(isPresented: $controller.isImporting, allowedContentTypes: [.item]) { result in
                handleImport(result)
            }
            .alert("上传失败", isPresented: errorPresented) {
                if controller.hasSelectedFile {
                    Button("重试", action: retryUpload)
                }
                Button("取消", role: .cancel) {}
            } message: {
                Text(controller.error ?? "未知错误")
            }
            .alert("同名文件已存在", isPresented: $controller.isRenamingConflict) {
                TextField("文件名", text: $controller.renameDraft)
                Button("改名上传", action: renameAndUpload)
                    .disabled(!FileUploadName.isValid(controller.renameDraft))
                Button("取消", role: .cancel) {}
            } message: {
                Text("输入新的文件名，原文件不会被覆盖。")
            }
    }

    private func handleImport(_ result: Result<URL, Error>) {
        if case let .failure(importError) = result {
            let nsError = importError as NSError
            if nsError.domain == NSCocoaErrorDomain, nsError.code == NSUserCancelledError {
                return
            }
        }
        Task {
            await controller.prepareUpload(
                result,
                configuration: configuration,
                spaceID: spaceID,
                directory: directory,
                onUploaded: onUploaded
            )
        }
    }

    private func retryUpload() {
        Task {
            await controller.uploadSelected(
                configuration: configuration,
                spaceID: spaceID,
                directory: directory,
                onUploaded: onUploaded
            )
        }
    }

    private func renameAndUpload() {
        Task {
            await controller.renameAndUpload(
                configuration: configuration,
                spaceID: spaceID,
                directory: directory,
                onUploaded: onUploaded
            )
        }
    }
}

extension View {
    func fileUploadHost(
        controller: FileUploadController,
        configuration: GatewayConfiguration,
        spaceID: String,
        directory: String,
        onUploaded: @escaping @MainActor () async -> Void
    ) -> some View {
        modifier(
            FileUploadHostModifier(
                controller: controller,
                configuration: configuration,
                spaceID: spaceID,
                directory: directory,
                onUploaded: onUploaded
            )
        )
    }
}

struct FileUploadButton: View {
    let isUploading: Bool
    let onTap: () -> Void

    @Environment(\.mobileTheme) private var theme

    var body: some View {
        Group {
            if isUploading {
                HStack(spacing: 6) {
                    ProgressView()
                        .controlSize(.small)
                        .tint(theme.action)
                    Text("上传")
                        .lineLimit(1)
                }
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(theme.action)
                .padding(.horizontal, 12)
                .frame(height: MobileDockLayout.controlHeight - 8)
                .background(theme.action.opacity(0.12), in: .capsule)
                .accessibilityLabel("正在上传文件…")
            } else {
                DockCreateButton(title: "上传", action: onTap)
                    .accessibilityLabel("上传")
            }
        }
        .padding(4)
        .accessibilityIdentifier("files-upload")
        .disabled(isUploading)
    }
}

private struct SelectedFile {
    let name: String
    let mimeType: String
    let data: Data
}
