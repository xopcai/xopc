import SwiftUI

struct SpaceQuickSettingsSheet: View {
    @Environment(\.mobileTheme) private var mobileTheme

    let space: SpaceSummary
    let configuration: GatewayConfiguration
    let isPinnedToBottomBar: Bool
    let onToggleBottomPin: (() -> Void)?
    let onEditBottomTabs: (() -> Void)?
    let onRefine: () -> Void
    let onOpenHub: () -> Void
    let onAppearanceApplied: (SpaceSummary) -> Void
    let onRolledBack: (SpaceSummary) -> Void
    let onSeedCleared: () -> Void
    let onClose: () -> Void

    @State private var editedName = ""
    @State private var selectedIcon = "✨"
    @State private var selectedAccent: MobileAppAccentPreset = .default
    @State private var releases: [SpaceReleaseSummary] = []
    @State private var permissions: [String] = []
    @State private var loadingDetail = false
    @State private var saving = false
    @State private var statusBanner: String?
    @State private var errorMessage: String?
    @State private var selectionFeedback = 0
    @State private var showShareSheet = false

    private let iconChoices = ["✨", "☕️", "💧", "💳", "🔥", "📚", "✈️", "☀️", "🥗", "🌙", "🧠", "🐾"]

    var body: some View {
        VStack(spacing: 0) {
            MobileSheetHeader(
                title: "应用设置",
                subtitle: space.activeVersion.map { "版本 v\($0) · 本地离线可用" } ?? "本地离线可用",
                closeID: "space-quick-settings-close",
                onClose: onClose
            ) {}

            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if let errorMessage {
                        MobileInlineBanner(message: errorMessage, tone: .danger)
                    } else if let statusBanner {
                        MobileInlineBanner(message: statusBanner, tone: .success)
                    }

                    // Identity & Instant Rename / Icon
                    VStack(alignment: .leading, spacing: 10) {
                        Text("名称与图标（即时生效）")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.secondary)

                        HStack(spacing: 12) {
                            Menu {
                                ForEach(iconChoices, id: \.self) { emoji in
                                    Button(emoji) {
                                        selectedIcon = emoji
                                        Task { await saveAppearance(icon: emoji) }
                                    }
                                }
                            } label: {
                                Text(selectedIcon)
                                    .font(.title2)
                                    .frame(width: 48, height: 48)
                                    .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                            }

                            TextField("应用名称", text: $editedName)
                                .font(.subheadline.weight(.medium))
                                .padding(.horizontal, 12)
                                .frame(height: MobileDesignTokens.buttonHeightMd)
                                .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous))

                            Button("保存") {
                                Task { await saveAppearance(name: editedName) }
                            }
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(mobileTheme.onAction)
                            .padding(.horizontal, 14)
                            .frame(height: MobileDesignTokens.buttonHeightMd)
                            .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous))
                            .buttonStyle(.plain)
                            .disabled(saving || editedName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        }
                    }

                    // Instant Accent Theme Preset
                    VStack(alignment: .leading, spacing: 10) {
                        Text("外观强调色（0 延迟切换）")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.secondary)

                        HStack(spacing: 8) {
                            ForEach(MobileAppAccentPreset.allCases) { preset in
                                let active = selectedAccent == preset
                                Button {
                                    selectionFeedback &+= 1
                                    selectedAccent = preset
                                    Task { await saveAppearance(accent: preset) }
                                } label: {
                                    Text(preset.label)
                                        .font(.caption.weight(active ? .semibold : .regular))
                                        .foregroundStyle(active ? mobileTheme.action : mobileTheme.foreground)
                                        .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightSm)
                                        .background(active ? mobileTheme.accentSoft : mobileTheme.input, in: Capsule())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }

                    // Navigation & Data Actions
                    VStack(spacing: 0) {
                        actionRow(icon: "globe", title: "云端分享 (*.xopc.space)", value: "发布与协作") {
                            showShareSheet = true
                        }
                        Divider().padding(.leading, 44)

                        actionRow(icon: "sparkles", title: "微调这个应用", value: nil) {
                            onClose()
                            onRefine()
                        }
                        Divider().padding(.leading, 44)

                        if let onToggleBottomPin {
                            actionRow(
                                icon: isPinnedToBottomBar ? "pin.slash" : "pin",
                                title: isPinnedToBottomBar ? "取消底栏固定" : "固定到底部导航栏",
                                value: isPinnedToBottomBar ? "已固定" : "未固定"
                            ) {
                                onClose()
                                onToggleBottomPin()
                            }
                            Divider().padding(.leading, 44)
                        }

                        if let onEditBottomTabs {
                            actionRow(icon: "rectangle.grid.1x2", title: "编辑底部导航", value: nil) {
                                onClose()
                                onEditBottomTabs()
                            }
                            Divider().padding(.leading, 44)
                        }

                        if (space.seedRecordCount ?? 0) > 0 {
                            actionRow(
                                icon: "sparkles",
                                title: "一键清空示例数据",
                                value: "\(space.seedRecordCount ?? 0) 条示例"
                            ) {
                                Task { await clearSeedData() }
                            }
                            Divider().padding(.leading, 44)
                        }

                        actionRow(icon: "square.stack", title: "管理全部应用", value: nil) {
                            onClose()
                            onOpenHub()
                        }
                    }
                    .background(mobileTheme.grouped, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))

                    // Version History & 1-Tap Rollback
                    VStack(alignment: .leading, spacing: 8) {
                        Text("历史版本与回滚")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.secondary)

                        if loadingDetail {
                            MobileListSkeleton(rows: 2)
                        } else if releases.isEmpty {
                            Text("当前为首个已发布版本")
                                .font(.caption)
                                .foregroundStyle(mobileTheme.tertiary)
                        } else {
                            VStack(spacing: 0) {
                                ForEach(Array(releases.prefix(5).enumerated()), id: \.element.id) { idx, rel in
                                    HStack {
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text("版本 v\(rel.version)")
                                                .font(.subheadline.weight(.medium))
                                                .foregroundStyle(mobileTheme.foreground)
                                            Text(rel.isActive ? "当前运行中" : "可一键回滚")
                                                .font(.caption2)
                                                .foregroundStyle(rel.isActive ? mobileTheme.success : mobileTheme.secondary)
                                        }
                                        Spacer()
                                        if !rel.isActive, rel.healthStatus == "healthy" {
                                            Button("切回此版") {
                                                Task { await rollback(to: rel.id) }
                                            }
                                            .font(.caption.weight(.semibold))
                                            .foregroundStyle(mobileTheme.action)
                                            .padding(.horizontal, 12)
                                            .frame(minHeight: MobileDesignTokens.buttonHeightSm)
                                            .background(mobileTheme.accentSoft, in: Capsule())
                                            .buttonStyle(.plain)
                                            .disabled(saving)
                                        }
                                    }
                                    .padding(.horizontal, 14)
                                    .padding(.vertical, 10)

                                    if idx < min(releases.count, 5) - 1 {
                                        Divider().padding(.leading, 14)
                                    }
                                }
                            }
                            .background(mobileTheme.grouped, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
                        }
                    }

                    if !permissions.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("已声明权限")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(mobileTheme.secondary)
                            Text(permissions.joined(separator: " · "))
                                .font(.caption)
                                .foregroundStyle(mobileTheme.tertiary)
                        }
                    }
                }
                .padding(.horizontal, MobileDesignTokens.sheetPaddingX)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
        }
        .background(mobileTheme.panel)
        .mobileSheetPreset(.large)
        .sensoryFeedback(.selection, trigger: selectionFeedback)
        .onAppear {
            editedName = space.name
            selectedIcon = space.icon ?? "✨"
            selectedAccent = MobileAppAccentPreset(rawValue: space.accentPreset ?? "") ?? .default
        }
        .task { await loadDetail() }
        .sheet(isPresented: $showShareSheet) {
            SpaceShareSheet(
                space: space,
                configuration: configuration,
                onClose: { showShareSheet = false }
            )
        }
    }
}

private extension SpaceQuickSettingsSheet {
    func actionRow(icon: String, title: String, value: String?, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: icon)
                    .font(.body)
                    .foregroundStyle(mobileTheme.action)
                    .frame(width: 24)
                Text(title)
                    .font(.subheadline)
                    .foregroundStyle(mobileTheme.foreground)
                Spacer()
                if let value {
                    Text(value)
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                }
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.tertiary)
            }
            .padding(.horizontal, 14)
            .frame(minHeight: MobileDesignTokens.buttonHeightLg)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    func loadDetail() async {
        loadingDetail = true
        defer { loadingDetail = false }
        if let detail = try? await GatewayClient(configuration: configuration).fetchSpaceDetailWithReleases(appID: space.id) {
            releases = detail.releases ?? []
            permissions = detail.permissions ?? []
        }
    }

    func saveAppearance(name: String? = nil, icon: String? = nil, accent: MobileAppAccentPreset? = nil) async {
        saving = true
        errorMessage = nil
        defer { saving = false }
        do {
            let updated = try await GatewayClient(configuration: configuration).updateSpaceQuickSettings(
                appID: space.id,
                patch: SpaceQuickSettingsPatch(name: name, icon: icon, accentPreset: accent)
            )
            statusBanner = "已即时生效"
            onAppearanceApplied(updated)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func clearSeedData() async {
        saving = true
        errorMessage = nil
        defer { saving = false }
        do {
            let res = try await GatewayClient(configuration: configuration).clearSpaceSeedRecords(appID: space.id)
            statusBanner = "已清空 \(res.clearedCount) 条示例数据"
            onSeedCleared()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func rollback(to releaseID: String) async {
        saving = true
        errorMessage = nil
        defer { saving = false }
        do {
            let updated = try await GatewayClient(configuration: configuration).rollbackSpace(appID: space.id, releaseID: releaseID)
            onRolledBack(updated)
            onClose()
        } catch {
            errorMessage = error.localizedDescription
        }
    }
}
