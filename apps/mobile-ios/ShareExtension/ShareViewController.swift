import SwiftUI
import UIKit
import UniformTypeIdentifiers

@MainActor
final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        let host = UIHostingController(rootView: ShareIntakeView(context: extensionContext))
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
    }
}

private struct ShareIntakeView: View {
    @Environment(\.colorScheme) private var colorScheme
    let context: NSExtensionContext?
    @State private var batch = ExternalIntakeStore().newBatch()
    @State private var receiving = true
    @State private var errorMessage: String?

    private var palette: GeneratedMobileColorHexPalette {
        GeneratedDesignTokens.palette(schemeId: "default", dark: colorScheme == .dark)
    }

    private func color(_ rgb: UInt32) -> Color {
        Color(red: Double((rgb >> 16) & 255) / 255, green: Double((rgb >> 8) & 255) / 255, blue: Double(rgb & 255) / 255)
    }

    var body: some View {
        NavigationStack {
            List {
                Section("添加到 xopc") {
                    ForEach(batch.files) { file in
                        Label(file.name, systemImage: file.mimeType.hasPrefix("image/") ? "photo" : "doc")
                            .foregroundStyle(color(palette.foreground))
                    }
                    ForEach(batch.errors.indices, id: \.self) { index in
                        Text(batch.errors[index]).foregroundStyle(color(palette.danger))
                    }
                    if receiving {
                        RoundedRectangle(cornerRadius: GeneratedDesignTokens.radiusXs, style: .continuous)
                            .fill(color(palette.input))
                            .frame(height: 48)
                            .redacted(reason: .placeholder)
                    }
                }
                .listRowBackground(color(palette.panel))
                Section {
                    Text("保存后，打开 xopc 选择新对话或已有对话。文件会加入输入框，由你确认发送。")
                        .foregroundStyle(color(palette.secondary))
                }
                .listRowBackground(color(palette.panel))
                if let errorMessage {
                    Text(errorMessage).foregroundStyle(color(palette.danger))
                        .listRowBackground(color(palette.panel))
                }
            }
            .scrollContentBackground(.hidden)
            .background(color(palette.canvas))
            .tint(color(palette.action))
            .navigationTitle("分享到 xopc")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") {
                        try? ExternalIntakeStore().remove(batch.id)
                        context?.cancelRequest(withError: CocoaError(.userCancelled))
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("保存草稿") {
                        do {
                            try ExternalIntakeStore().save(batch)
                            context?.completeRequest(returningItems: nil)
                        } catch { errorMessage = error.localizedDescription }
                    }.disabled(receiving || batch.files.isEmpty)
                }
            }
            .task { await receive() }
        }
    }

    @MainActor private func receive() async {
        guard receiving else { return }
        let store = ExternalIntakeStore()
        for item in context?.inputItems as? [NSExtensionItem] ?? [] {
            for provider in item.attachments ?? [] {
                guard let type = provider.registeredTypeIdentifiers.first(where: {
                    UTType($0)?.conforms(to: .data) == true
                }) else { continue }
                do {
                    let batchID = batch.id
                    let file = try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<ExternalIntakeFile, Error>) in
                        provider.loadFileRepresentation(forTypeIdentifier: type) { url, error in
                            do {
                                if let error { throw error }
                                guard let url else { throw CocoaError(.fileReadUnknown) }
                                continuation.resume(returning: try store.capture(url, into: batchID))
                            } catch { continuation.resume(throwing: error) }
                        }
                    }
                    guard !Task.isCancelled else { try? store.remove(batch.id); return }
                    batch.files.append(file)
                } catch { batch.errors.append(error.localizedDescription) }
            }
        }
        receiving = false
    }
}
