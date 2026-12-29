import Foundation
import Observation
import SwiftUI

@MainActor
@Observable
final class CloudRuntimeStatus {
    static let shared = CloudRuntimeStatus()

    private(set) var isWaking = false
    private(set) var wakeStartedAt: Date?
    private(set) var insufficientCredits = false
    private(set) var insufficientCreditsMessage: String?
    private(set) var inviteRequired = false
    private(set) var accessRevoked = false
    private(set) var waitlistStatus = "none"
    private(set) var accessReason: String?
    private(set) var bootstrap: CloudBootstrapPayload?

    private var activeWakeCount = 0
    private var tokenRefreshHandler: (@Sendable (String) async -> String?)?
    private var inFlightRefreshTask: Task<String?, Never>?

    func registerTokenRefreshHandler(_ handler: @escaping @Sendable (String) async -> String?) {
        tokenRefreshHandler = handler
    }

    func beginWake() {
        activeWakeCount += 1
        if !isWaking {
            isWaking = true
            wakeStartedAt = Date()
        }
    }

    func endWake(succeeded: Bool) {
        activeWakeCount = max(0, activeWakeCount - 1)
        if succeeded || activeWakeCount == 0 {
            activeWakeCount = 0
            isWaking = false
            wakeStartedAt = nil
        }
        if succeeded {
            insufficientCredits = false
            insufficientCreditsMessage = nil
        }
    }

    func markInsufficientCredits(message: String?) {
        activeWakeCount = 0
        isWaking = false
        wakeStartedAt = nil
        insufficientCredits = true
        insufficientCreditsMessage = message
    }

    func dismissInsufficientCredits() {
        insufficientCredits = false
        insufficientCreditsMessage = nil
    }

    /// Clear transient waking / credit-banner flags when leaving a Cloud workspace for a local computer,
    /// while preserving stored Cloud account bootstrap metadata for the Account screen.
    func clearTransientSessionState() {
        activeWakeCount = 0
        isWaking = false
        wakeStartedAt = nil
        insufficientCredits = false
        insufficientCreditsMessage = nil
    }

    func markInviteRequired(revoked: Bool = false, reason: String? = nil) {
        activeWakeCount = 0
        isWaking = false
        wakeStartedAt = nil
        inviteRequired = true
        accessRevoked = revoked
        accessReason = reason
    }

    func clearInviteRequired() {
        inviteRequired = false
        accessRevoked = false
        accessReason = nil
    }

    func updateBootstrap(_ payload: CloudBootstrapPayload?) {
        bootstrap = payload
        if let access = payload?.access {
            inviteRequired = !access.allowed
            accessRevoked = access.status == "revoked"
            waitlistStatus = access.waitlistStatus ?? "none"
            accessReason = access.reason
        } else {
            inviteRequired = false
            accessRevoked = false
            accessReason = nil
        }
        if let payload {
            insufficientCredits = payload.credits.isDepleted
            if !payload.credits.isDepleted {
                insufficientCreditsMessage = nil
            }
        }
    }

    func reset() {
        activeWakeCount = 0
        isWaking = false
        wakeStartedAt = nil
        insufficientCredits = false
        insufficientCreditsMessage = nil
        inviteRequired = false
        accessRevoked = false
        waitlistStatus = "none"
        accessReason = nil
        bootstrap = nil
    }

    /// Singleflight refresh when a Cloud HTTP request hits 401.
    func refreshAccessToken(forProfileID profileID: String) async -> String? {
        if let existing = inFlightRefreshTask {
            return await existing.value
        }
        guard let handler = tokenRefreshHandler else { return nil }
        let task = Task<String?, Never> {
            await handler(profileID)
        }
        inFlightRefreshTask = task
        let result = await task.value
        inFlightRefreshTask = nil
        return result
    }
}

struct CloudStatusBanner: View {
    let status: CloudRuntimeStatus
    var onRedeemInvite: ((String) async throws -> Void)?
    var onJoinWaitlist: (() async throws -> Void)?
    var onRefreshAccess: (() async -> Void)?

    @Environment(\.locale) private var locale
    @Environment(\.mobileTheme) private var mobileTheme
    @State private var inviteCode = ""
    @State private var busy = false
    @State private var inviteError: String?

    private var isZh: Bool {
        locale.identifier.lowercased().hasPrefix("zh")
    }

    var body: some View {
        Group {
            if status.inviteRequired {
                inviteGateCard
                    .transition(.move(edge: .top).combined(with: .opacity))
            } else if status.isWaking {
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    let elapsed = max(0, Int(context.date.timeIntervalSince(status.wakeStartedAt ?? context.date)))
                    HStack(spacing: 8) {
                        ProgressView()
                            .controlSize(.mini)
                            .tint(mobileTheme.action)
                        Text(elapsed >= 2
                            ? "\(localized("cloud_banner_waking")) · \(elapsed)s"
                            : localized("cloud_banner_waking"))
                            .font(.caption.weight(.medium))
                            .foregroundStyle(mobileTheme.foreground)
                            .lineLimit(1)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 7)
                    .background(mobileTheme.panel.opacity(0.96), in: Capsule())
                    .overlay(Capsule().strokeBorder(mobileTheme.border.opacity(0.75), lineWidth: 0.5))
                    .shadow(color: Color.black.opacity(0.08), radius: 6, y: 2)
                    .frame(maxWidth: .infinity, alignment: .center)
                    .padding(.horizontal, MobileDesignTokens.pagePaddingX)
                    .padding(.top, 52)
                    .accessibilityIdentifier("cloud-waking-banner")
                }
                .transition(.move(edge: .top).combined(with: .opacity))
            } else if status.insufficientCredits {
                HStack(spacing: 10) {
                    Image(systemName: "exclamationmark.circle.fill")
                        .font(.subheadline)
                        .foregroundStyle(mobileTheme.danger)
                    Text(status.insufficientCreditsMessage ?? localized("cloud_credits_insufficient_message"))
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(2)
                    Spacer(minLength: 4)
                    Button {
                        status.dismissInsufficientCredits()
                    } label: {
                        Image(systemName: "xmark")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(mobileTheme.secondary)
                            .frame(width: 28, height: 28)
                    }
                    .buttonStyle(.plain)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .background(
                    mobileTheme.panel.opacity(0.96),
                    in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
                        .strokeBorder(mobileTheme.danger.opacity(0.35), lineWidth: 0.5)
                )
                .shadow(color: Color.black.opacity(0.08), radius: 6, y: 2)
                .padding(.horizontal, MobileDesignTokens.pagePaddingX)
                .padding(.top, 52)
                .accessibilityIdentifier("cloud-credits-banner")
                .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(.snappy(duration: 0.24), value: status.isWaking)
        .animation(.snappy(duration: 0.24), value: status.insufficientCredits)
        .animation(.snappy(duration: 0.24), value: status.inviteRequired)
    }

    private var inviteGateCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: status.accessRevoked ? "hand.raised.fill" : "key.fill")
                    .font(.subheadline)
                    .foregroundStyle(status.accessRevoked ? mobileTheme.warningForeground : mobileTheme.action)
                Text(status.accessRevoked
                    ? (isZh ? "云端访问已暂停" : "Cloud access suspended")
                    : (isZh ? "XOPC Cloud 邀请制内测" : "XOPC Cloud Invite Only"))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(mobileTheme.foreground)
                Spacer(minLength: 0)
            }

            Text(status.accessRevoked
                ? (status.accessReason ?? (isZh ? "当前账号已被暂停云端访问。" : "Cloud access has been suspended."))
                : (isZh ? "请输入内测邀请码立即激活云端工作空间，或申请加入候补队列。" : "Enter an invite code to unlock your cloud workspace, or join the waitlist."))
                .font(.caption)
                .foregroundStyle(mobileTheme.secondary)

            if !status.accessRevoked {
                HStack(spacing: 8) {
                    TextField("XOPC-XXXX-XXXX", text: $inviteCode)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .font(.caption.monospaced())
                        .padding(.horizontal, 10)
                        .frame(height: 36)
                        .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                        .accessibilityIdentifier("cloud-invite-code-field")
                    Button {
                        Task { await submitInvite() }
                    } label: {
                        Text(isZh ? "激活" : "Redeem")
                            .font(.caption.weight(.semibold))
                            .padding(.horizontal, 14)
                            .frame(height: 36)
                            .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .foregroundStyle(mobileTheme.onAction)
                    }
                    .buttonStyle(.plain)
                    .disabled(busy || inviteCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .accessibilityIdentifier("cloud-invite-redeem-button")
                }

                HStack(spacing: 12) {
                    if status.waitlistStatus == "pending" {
                        Text(isZh ? "已加入内测候补，等待审核" : "Waitlist request pending")
                            .font(.caption2)
                            .foregroundStyle(mobileTheme.secondary)
                        Spacer(minLength: 0)
                        Button(isZh ? "刷新状态" : "Refresh") {
                            Task { await refreshAccess() }
                        }
                        .font(.caption.weight(.medium))
                        .disabled(busy)
                    } else {
                        Button(isZh ? "没有邀请码？申请加入内测" : "Need an invite? Join waitlist") {
                            Task { await submitWaitlist() }
                        }
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.action)
                        .disabled(busy)
                    }
                }
            }

            if let inviteError {
                Text(inviteError)
                    .font(.caption2)
                    .foregroundStyle(mobileTheme.warningForeground)
            }
        }
        .padding(14)
        .background(
            mobileTheme.panel.opacity(0.98),
            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
        )
        .overlay(
            RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous)
                .strokeBorder(mobileTheme.border.opacity(0.75), lineWidth: 0.5)
        )
        .shadow(color: Color.black.opacity(0.1), radius: 8, y: 3)
        .padding(.horizontal, MobileDesignTokens.pagePaddingX)
        .padding(.top, 52)
        .accessibilityIdentifier("cloud-invite-banner")
    }

    private func submitInvite() async {
        guard let onRedeemInvite else { return }
        busy = true
        inviteError = nil
        defer { busy = false }
        do {
            try await onRedeemInvite(inviteCode)
            inviteCode = ""
        } catch {
            inviteError = error.localizedDescription
        }
    }

    private func submitWaitlist() async {
        guard let onJoinWaitlist else { return }
        busy = true
        inviteError = nil
        defer { busy = false }
        do {
            try await onJoinWaitlist()
        } catch {
            inviteError = error.localizedDescription
        }
    }

    private func refreshAccess() async {
        guard let onRefreshAccess else { return }
        busy = true
        defer { busy = false }
        await onRefreshAccess()
    }

    private func localized(_ key: String) -> String {
        AppLocalization.string(key, locale: locale)
    }
}
