import SwiftUI
import UIKit

struct SpaceRemixImportSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme

    let configuration: GatewayConfiguration
    var initialURL = ""
    let onImported: (SpaceBlueprintImportResponse) -> Void
    let onClose: () -> Void

    @State private var urlInput = ""
    @State private var fetching = false
    @State private var importing = false
    @State private var preview: SpaceRemoteBlueprintPreview?
    @State private var customName = ""
    @State private var seedSampleRecords = true
    @State private var errorMessage: String?

    var body: some View {
        VStack(spacing: 0) {
            MobileSheetHeader(
                title: "链接一键 Remix",
                subtitle: "粘贴 *.xopc.space 分享链接克隆到我的 Space",
                closeID: "space-remix-import-close",
                onClose: onClose
            ) {}

            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if let errorMessage {
                        MobileInlineBanner(message: errorMessage, tone: .danger)
                    }

                    urlInputSection

                    if fetching {
                        MobileListSkeleton(rows: 2)
                    } else if let preview {
                        previewCard(preview)
                        importFormSection(preview)
                    }
                }
                .padding(.horizontal, MobileDesignTokens.sheetPaddingX)
                .padding(.top, 8)
                .padding(.bottom, 28)
            }
        }
        .background(mobileTheme.panel)
        .mobileSheetPreset(.large)
        .task {
            let preset = initialURL.trimmingCharacters(in: .whitespacesAndNewlines)
            if !preset.isEmpty, urlInput.isEmpty {
                urlInput = preset
                await loadRemoteBlueprint()
            }
        }
    }
}

private extension SpaceRemixImportSheet {
    var urlInputSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Space 分享链接")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)

            HStack(spacing: 8) {
                TextField("https://example.xopc.space", text: $urlInput)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .font(.subheadline)
                    .padding(.horizontal, 12)
                    .frame(height: MobileDesignTokens.buttonHeightMd)
                    .background(
                        mobileTheme.input,
                        in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
                    )

                Button("粘贴") {
                    if let pasted = UIPasteboard.general.string?.trimmingCharacters(in: .whitespacesAndNewlines),
                       !pasted.isEmpty
                    {
                        urlInput = pasted
                        Task { await loadRemoteBlueprint() }
                    }
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)
                .padding(.horizontal, 12)
                .frame(height: MobileDesignTokens.buttonHeightMd)
                .background(
                    mobileTheme.input,
                    in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
                )
                .buttonStyle(.plain)
            }

            Button {
                Task { await loadRemoteBlueprint() }
            } label: {
                HStack(spacing: 8) {
                    if fetching {
                        ProgressView().controlSize(.small).tint(mobileTheme.onAction)
                    } else {
                        Image(systemName: "magnifyingglass")
                    }
                    Text(fetching ? "正在读取脱敏蓝图…" : "解析 Space 蓝图")
                        .font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(mobileTheme.onAction)
                .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightMd)
                .background(
                    mobileTheme.action,
                    in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
                )
            }
            .buttonStyle(.plain)
            .disabled(fetching || importing || urlInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
    }

    func previewCard(_ preview: SpaceRemoteBlueprintPreview) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                Text(preview.icon ?? "✨")
                    .font(.title2)
                    .frame(width: 44, height: 44)
                    .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                VStack(alignment: .leading, spacing: 2) {
                    Text(preview.name)
                        .font(.headline)
                        .foregroundStyle(mobileTheme.foreground)
                    Text(preview.slug)
                        .font(.caption.monospaced())
                        .foregroundStyle(mobileTheme.secondary)
                }
            }

            if !preview.description.isEmpty {
                Text(preview.description)
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.secondary)
            }

            HStack(spacing: 12) {
                Text("UI 文件：\(preview.uiFileCount) 个")
                Text("数据集合：\(preview.collectionCount) 个")
                Label("已脱敏", systemImage: "checkmark.seal.fill")
                    .foregroundStyle(mobileTheme.success)
            }
            .font(.caption)
            .foregroundStyle(mobileTheme.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(
            mobileTheme.grouped,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
        )
    }

    func importFormSection(_ preview: SpaceRemoteBlueprintPreview) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            VStack(alignment: .leading, spacing: 6) {
                Text("克隆后的 Space 名称")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.secondary)
                TextField(preview.name, text: $customName)
                    .font(.subheadline)
                    .onChange(of: customName) { _, next in
                        if next.count > 60 {
                            customName = String(next.prefix(60))
                        }
                    }
                    .padding(.horizontal, 12)
                    .frame(height: MobileDesignTokens.buttonHeightMd)
                    .background(
                        mobileTheme.input,
                        in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
                    )
            }

            Toggle("预填充示例数据以便立即体验", isOn: $seedSampleRecords)
                .font(.subheadline)
                .tint(mobileTheme.action)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(
                    mobileTheme.grouped,
                    in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
                )

            Button {
                Task { await performImport(preview) }
            } label: {
                HStack(spacing: 8) {
                    if importing {
                        ProgressView().controlSize(.small).tint(mobileTheme.onAction)
                    } else {
                        Image(systemName: "sparkles")
                    }
                    Text(importing ? "正在克隆…" : "克隆并打开 Space")
                        .font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(mobileTheme.onAction)
                .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightLg)
                .background(
                    mobileTheme.action,
                    in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
                )
            }
            .buttonStyle(.plain)
            .disabled(importing)
        }
    }

    func loadRemoteBlueprint() async {
        errorMessage = nil
        preview = nil
        let normalized: String
        do {
            normalized = try SpaceShareURLNormalizer.normalizeBlueprintURL(urlInput)
        } catch {
            errorMessage = error.localizedDescription
            return
        }

        fetching = true
        defer { fetching = false }
        do {
            let loaded = try await GatewayClient(configuration: configuration)
                .fetchRemoteSpaceBlueprint(url: normalized)
            preview = loaded
            customName = loaded.name
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func performImport(_ preview: SpaceRemoteBlueprintPreview) async {
        importing = true
        errorMessage = nil
        defer { importing = false }
        let cleaned = customName.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            let imported = try await GatewayClient(configuration: configuration).importSpaceBlueprint(
                rawBlueprint: preview.rawBlueprint,
                name: cleaned.isEmpty ? preview.name : cleaned,
                seedSampleRecords: seedSampleRecords
            )
            onImported(imported)
            onClose()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
