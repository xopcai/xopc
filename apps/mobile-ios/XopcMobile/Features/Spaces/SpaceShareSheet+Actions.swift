import SwiftUI
import UIKit

extension SpaceShareSheet {
    var collaboratorsSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("受邀协作者管理")
                .font(.caption.weight(.semibold))
                .foregroundStyle(mobileTheme.secondary)

            collaboratorInviteRow

            if let lastInviteURL {
                inviteLinkBanner(lastInviteURL)
            }

            if collaborators.isEmpty {
                Text("暂无受邀成员。若设为「仅受邀邮箱」，添加成员后即可通过邀请链接加入。")
                    .font(.caption)
                    .foregroundStyle(mobileTheme.tertiary)
            } else {
                collaboratorListCard
            }
        }
    }

    private var collaboratorInviteRow: some View {
        HStack(spacing: 8) {
            TextField("teammate@example.com", text: $inviteEmail)
                .keyboardType(.emailAddress)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .font(.subheadline)
                .padding(.horizontal, 12)
                .frame(height: MobileDesignTokens.buttonHeightMd)
                .background(
                    mobileTheme.input,
                    in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
                )

            Menu {
                ForEach(SpaceShareCollaboratorRole.allCases) { role in
                    Button(role.label) { inviteRole = role }
                }
            } label: {
                Text(inviteRole.label)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                    .padding(.horizontal, 12)
                    .frame(height: MobileDesignTokens.buttonHeightMd)
                    .background(
                        mobileTheme.input,
                        in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
                    )
            }

            Button("邀请") {
                Task { await inviteCollaborator() }
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(mobileTheme.onAction)
            .padding(.horizontal, 14)
            .frame(height: MobileDesignTokens.buttonHeightMd)
            .background(
                mobileTheme.action,
                in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
            )
            .buttonStyle(.plain)
            .disabled(busyAction != nil || inviteEmail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
    }

    private func inviteLinkBanner(_ url: String) -> some View {
        HStack(spacing: 8) {
            Text(url)
                .font(.caption2.monospaced())
                .foregroundStyle(mobileTheme.foreground)
                .lineLimit(1)
            Spacer()
            Button("复制邀请链") {
                UIPasteboard.general.string = url
                feedbackBanner = "已复制专属邀请链接"
            }
            .font(.caption2.weight(.semibold))
            .foregroundStyle(mobileTheme.action)
            .buttonStyle(.plain)
        }
        .padding(10)
        .background(
            mobileTheme.accentSoft,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
        )
    }

    private var collaboratorListCard: some View {
        VStack(spacing: 0) {
            ForEach(Array(collaborators.enumerated()), id: \.element.id) { idx, collab in
                HStack(spacing: 8) {
                    Text(collab.email)
                        .font(.footnote)
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                    Text(collab.role.label)
                        .font(.caption2.weight(.medium))
                        .foregroundStyle(mobileTheme.secondary)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background(mobileTheme.input, in: Capsule())
                    Spacer()
                    Button("移除") {
                        Task { await removeCollaborator(email: collab.email) }
                    }
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.danger)
                    .buttonStyle(.plain)
                    .disabled(busyAction != nil)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                if idx < collaborators.count - 1 {
                    Divider().padding(.leading, 14)
                }
            }
        }
        .background(
            mobileTheme.grouped,
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
        )
    }

    func effectivePolicy() -> SpaceShareAccessPolicy {
        if spaceMode == .snapshot {
            return .publicRO
        }
        return accessPolicy == .publicRO ? .linkEdit : accessPolicy
    }

    func loadStatus() async {
        loading = true
        defer { loading = false }
        do {
            let next = try await GatewayClient(configuration: configuration).fetchSpaceShareStatus(appID: space.id)
            status = next
            if let meta = next.binding?.spaceMeta {
                spaceMode = meta.spaceMode
                accessPolicy = meta.accessPolicy
                allowGuestSandboxPlay = meta.allowGuestSandboxPlay
                allowRemix = meta.allowRemix
                selectedCollections = Set(meta.allowedCollections)
            } else {
                selectedCollections = Set(next.collections.map(\.name))
            }
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    func publishOrUpdate() async {
        busyAction = "publish"
        errorBanner = nil
        feedbackBanner = nil
        defer { busyAction = nil }
        let cleanedSlug = customSlug.trimmingCharacters(in: .whitespacesAndNewlines)
        let req = SpaceSharePublishRequest(
            spaceMode: spaceMode,
            accessPolicy: effectivePolicy(),
            allowGuestSandboxPlay: allowGuestSandboxPlay,
            allowRemix: allowRemix,
            includeRealRecords: includeRealRecords,
            publicCollections: Array(selectedCollections).sorted(),
            appSlug: (binding == nil && !cleanedSlug.isEmpty) ? cleanedSlug : nil
        )
        do {
            let published = try await GatewayClient(configuration: configuration)
                .publishSpaceShare(appID: space.id, input: req)
            await loadStatus()
            feedbackBanner = "已发布到 \(published.shareUrl)（v\(published.snapshotRevision)）"
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    func savePolicy() async {
        busyAction = "policy"
        errorBanner = nil
        feedbackBanner = nil
        defer { busyAction = nil }
        do {
            _ = try await GatewayClient(configuration: configuration).updateSpaceSharePolicy(
                appID: space.id,
                patch: SpaceSharePolicyPatch(
                    spaceMode: spaceMode,
                    accessPolicy: effectivePolicy(),
                    allowedCollections: Array(selectedCollections).sorted()
                )
            )
            await loadStatus()
            feedbackBanner = "分享模式与权限设置已实时生效"
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    func revokeShare() async {
        busyAction = "revoke"
        errorBanner = nil
        feedbackBanner = nil
        defer { busyAction = nil }
        do {
            _ = try await GatewayClient(configuration: configuration).revokeSpaceShare(appID: space.id)
            lastInviteURL = nil
            await loadStatus()
            feedbackBanner = "已撤销分享链接，公网访问已立即下线"
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    func syncCollab(pushOwnerRecords: Bool) async {
        busyAction = pushOwnerRecords ? "push" : "sync"
        errorBanner = nil
        feedbackBanner = nil
        defer { busyAction = nil }
        do {
            let res = try await GatewayClient(configuration: configuration).syncSpaceShareCollabRecords(
                appID: space.id,
                reviewMode: "inbox",
                pushOwnerRecords: pushOwnerRecords
            )
            feedbackBanner = "同步完成：拉取 \(res.pulled) 条，新增 \(res.imported) 条待审核（收件箱 \(res.pendingInboxCount) 条）"
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    func inviteCollaborator() async {
        let email = inviteEmail.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard SpaceShareURLNormalizer.isValidCollaboratorEmail(email) else {
            errorBanner = "请输入有效的邮箱地址"
            return
        }
        busyAction = "invite"
        errorBanner = nil
        feedbackBanner = nil
        defer { busyAction = nil }
        do {
            let res = try await GatewayClient(configuration: configuration)
                .inviteSpaceShareCollaborator(appID: space.id, email: email, role: inviteRole)
            inviteEmail = ""
            lastInviteURL = res.inviteUrl
            await loadStatus()
            feedbackBanner = "已邀请 \(email)，可复制专属邀请链接发送"
        } catch {
            errorBanner = error.localizedDescription
        }
    }

    func removeCollaborator(email: String) async {
        busyAction = "rm:\(email)"
        errorBanner = nil
        defer { busyAction = nil }
        do {
            try await GatewayClient(configuration: configuration)
                .revokeSpaceShareCollaborator(appID: space.id, email: email)
            await loadStatus()
        } catch {
            errorBanner = error.localizedDescription
        }
    }
}
