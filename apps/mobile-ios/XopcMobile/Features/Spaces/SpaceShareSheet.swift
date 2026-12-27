import SwiftUI
import UIKit

struct SpaceShareSheet: View {
    @Environment(\.mobileTheme) var mobileTheme
    @Environment(\.openURL) var openURL

    let space: SpaceSummary
    let configuration: GatewayConfiguration
    let onClose: () -> Void

    @State var loading = true
    @State var status: SpaceShareStatus?
    @State var spaceMode: SpaceShareMode = .snapshot
    @State var accessPolicy: SpaceShareAccessPolicy = .publicRO
    @State var allowGuestSandboxPlay = true
    @State var allowRemix = true
    @State var includeRealRecords = true
    @State var selectedCollections: Set<String> = []
    @State var customSlug = ""

    @State var inviteEmail = ""
    @State var inviteRole: SpaceShareCollaboratorRole = .editor
    @State var lastInviteURL: String?

    @State var busyAction: String?
    @State var feedbackBanner: String?
    @State var errorBanner: String?
    @State var showRevokeConfirm = false

    var binding: SpaceShareBinding? {
        status?.binding
    }

    var collections: [SpaceShareCollectionInfo] {
        status?.collections ?? []
    }

    var collaborators: [SpaceShareCollaborator] {
        status?.collaborators ?? []
    }

    var hostedConnected: Bool {
        status?.hostedShareConnected ?? true
    }

    var body: some View {
        VStack(spacing: 0) {
            MobileSheetHeader(
                title: "云端分享 (*.xopc.space)",
                subtitle: space.name,
                closeID: "space-share-sheet-close",
                onClose: onClose
            ) {}

            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if let errorBanner {
                        MobileInlineBanner(message: errorBanner, tone: .danger)
                    } else if let feedbackBanner {
                        MobileInlineBanner(message: feedbackBanner, tone: .success)
                    }

                    if loading {
                        MobileListSkeleton(rows: 3)
                    } else {
                        if !hostedConnected {
                            hostedAccountNotice
                        }
                        if let binding {
                            publishedLinkCard(binding)
                        }
                        configurationSection
                        actionButtonsSection
                        if binding?.spaceMeta?.spaceMode == .collaborative {
                            collaborativeSyncSection
                            collaboratorsSection
                        }
                    }
                }
                .padding(.horizontal, MobileDesignTokens.sheetPaddingX)
                .padding(.top, 8)
                .padding(.bottom, 28)
            }
        }
        .background(mobileTheme.panel)
        .mobileSheetPreset(.large)
        .task { await loadStatus() }
        .alert("撤销云端分享？", isPresented: $showRevokeConfirm) {
            Button("取消", role: .cancel) {}
            Button("撤销下线", role: .destructive) {
                Task { await revokeShare() }
            }
        } message: {
            Text("撤销后 *.xopc.space 公网链接将立即失效，不影响本地 Space 数据。")
        }
    }
}

private extension SpaceShareSheet {
    var hostedAccountNotice: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("尚未连接 XOPC 托管分享账号")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(mobileTheme.warningForeground)
            Text("请先切换至 XOPC Cloud 模式，或在桌面/Web 端「设置 → 分享」连接 XOPC 账号后再发布到 *.xopc.space。")
                .font(.caption)
                .foregroundStyle(mobileTheme.secondary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .background(
            mobileTheme.warningFill,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
        )
    }

    func publishedLinkCard(_ binding: SpaceShareBinding) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "globe")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.action)
                Text(binding.shareUrl)
                    .font(.footnote.monospaced().weight(.medium))
                    .foregroundStyle(mobileTheme.action)
                    .lineLimit(2)
                    .textSelection(.enabled)
            }

            HStack(spacing: 12) {
                Text("v\(binding.snapshotRevision)")
                Text(binding.spaceMeta?.spaceMode == .collaborative ? "多人实时协作" : "只读快照")
                Text("访问 \(binding.viewCount)")
            }
            .font(.caption)
            .foregroundStyle(mobileTheme.secondary)

            publishedLinkActions(binding.shareUrl)
        }
        .padding(14)
        .background(
            mobileTheme.grouped,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
        )
    }

    func publishedLinkActions(_ shareUrl: String) -> some View {
        HStack(spacing: 8) {
            Button {
                UIPasteboard.general.string = shareUrl
                errorBanner = nil
                feedbackBanner = "已复制分享链接"
            } label: {
                Label("复制链接", systemImage: "doc.on.doc")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightSm)
                    .background(mobileTheme.input, in: Capsule())
            }
            .buttonStyle(.plain)

            if let url = URL(string: shareUrl) {
                ShareLink(item: url) {
                    Label("分享", systemImage: "square.and.arrow.up")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightSm)
                        .background(mobileTheme.input, in: Capsule())
                }
                .buttonStyle(.plain)

                Button {
                    openURL(url)
                } label: {
                    Label("打开", systemImage: "safari")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.action)
                        .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightSm)
                        .background(mobileTheme.accentSoft, in: Capsule())
                }
                .buttonStyle(.plain)
            }
        }
    }

    var configurationSection: some View {
        VStack(alignment: .leading, spacing: 14) {
            modeSelectorSection
            if spaceMode == .collaborative {
                policySelectorSection
            }
            if binding == nil {
                slugInputSection
            }
            togglesSection
            if !collections.isEmpty {
                collectionsSelectorSection
            }
        }
    }

    var modeSelectorSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("分享模式")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)
            HStack(spacing: 8) {
                ForEach(SpaceShareMode.allCases) { mode in
                    let active = spaceMode == mode
                    Button {
                        spaceMode = mode
                        accessPolicy = mode == .collaborative ? .linkEdit : .publicRO
                    } label: {
                        Text(mode.label)
                            .font(.caption.weight(active ? .semibold : .regular))
                            .foregroundStyle(active ? mobileTheme.action : mobileTheme.foreground)
                            .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightSm)
                            .background(active ? mobileTheme.accentSoft : mobileTheme.input, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    var policySelectorSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("协作访问权限")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)
            HStack(spacing: 8) {
                ForEach([SpaceShareAccessPolicy.linkEdit, .inviteOnly]) { policy in
                    let current = accessPolicy == .publicRO ? .linkEdit : accessPolicy
                    let active = current == policy
                    Button {
                        accessPolicy = policy
                    } label: {
                        Text(policy.label)
                            .font(.caption.weight(active ? .semibold : .regular))
                            .foregroundStyle(active ? mobileTheme.action : mobileTheme.foreground)
                            .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightSm)
                            .background(active ? mobileTheme.accentSoft : mobileTheme.input, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    var slugInputSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("子域前缀（可选）")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)
            TextField("例如 tokyo-trip", text: $customSlug)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .onChange(of: customSlug) { _, next in
                    if next.count > 32 {
                        customSlug = String(next.prefix(32))
                    }
                }
                .font(.subheadline)
                .padding(.horizontal, 12)
                .frame(height: MobileDesignTokens.buttonHeightMd)
                .background(
                    mobileTheme.input,
                    in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
                )
        }
    }

    var togglesSection: some View {
        VStack(spacing: 0) {
            if spaceMode == .snapshot {
                Toggle("允许访客本地试玩（刷新重置）", isOn: $allowGuestSandboxPlay)
                    .font(.subheadline)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                Divider().padding(.leading, 14)
            }
            Toggle("允许一键 Remix 脱敏蓝图", isOn: $allowRemix)
                .font(.subheadline)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
            Divider().padding(.leading, 14)
            Toggle("附带已选集合初始数据", isOn: $includeRealRecords)
                .font(.subheadline)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
        }
        .tint(mobileTheme.action)
        .background(
            mobileTheme.grouped,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
        )
    }

    var collectionsSelectorSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("开放共享的数据集合（白名单）")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(collections) { col in
                        let active = selectedCollections.contains(col.name)
                        Button {
                            if active {
                                selectedCollections.remove(col.name)
                            } else {
                                selectedCollections.insert(col.name)
                            }
                        } label: {
                            Text(col.displayTitle)
                                .font(.caption.weight(active ? .semibold : .regular))
                                .foregroundStyle(active ? mobileTheme.action : mobileTheme.secondary)
                                .padding(.horizontal, 12)
                                .frame(minHeight: 32)
                                .background(active ? mobileTheme.accentSoft : mobileTheme.input, in: Capsule())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
        }
    }

    var actionButtonsSection: some View {
        VStack(spacing: 10) {
            Button {
                Task { await publishOrUpdate() }
            } label: {
                HStack(spacing: 8) {
                    if busyAction == "publish" {
                        ProgressView().controlSize(.small).tint(mobileTheme.onAction)
                    } else {
                        Image(systemName: "globe")
                    }
                    Text(binding == nil ? "发布到 *.xopc.space" : "推送更新版本")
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
            .disabled(busyAction != nil || !hostedConnected)

            if binding != nil {
                HStack(spacing: 10) {
                    Button {
                        Task { await savePolicy() }
                    } label: {
                        Text(busyAction == "policy" ? "保存中…" : "保存权限设置")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(mobileTheme.foreground)
                            .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightSm)
                            .background(
                                mobileTheme.input,
                                in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
                            )
                    }
                    .buttonStyle(.plain)
                    .disabled(busyAction != nil)

                    Button {
                        showRevokeConfirm = true
                    } label: {
                        Text(busyAction == "revoke" ? "撤销中…" : "撤销下线")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(mobileTheme.danger)
                            .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightSm)
                            .background(
                                mobileTheme.dangerSoft,
                                in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
                            )
                    }
                    .buttonStyle(.plain)
                    .disabled(busyAction != nil)
                }
            }
        }
    }

    var collaborativeSyncSection: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("多人协作数据同步")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)
            HStack(spacing: 10) {
                Button {
                    Task { await syncCollab(pushOwnerRecords: false) }
                } label: {
                    Text(busyAction == "sync" ? "同步中…" : "拉取至审核收件箱")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.action)
                        .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightSm)
                        .background(mobileTheme.accentSoft, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(busyAction != nil)

                Button {
                    Task { await syncCollab(pushOwnerRecords: true) }
                } label: {
                    Text(busyAction == "push" ? "同步中…" : "双向同步")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .frame(maxWidth: .infinity, minHeight: MobileDesignTokens.buttonHeightSm)
                        .background(mobileTheme.input, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(busyAction != nil)
            }
        }
    }
}
