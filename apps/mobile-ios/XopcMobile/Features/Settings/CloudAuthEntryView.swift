import AuthenticationServices
import CryptoKit
import SwiftUI
#if canImport(UIKit)
    import UIKit
#endif

struct CloudAuthEntryView: View {
    let appState: AppState
    var canCancel = false
    var showSelfHostedOption = true
    var onOpenSettings: (() -> Void)?

    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(PlatformAccountSession.self) private var platformAccount

    @State private var showingCloudSignIn = false
    @State private var showingSelfHostedPairing = false
    @State private var initialPairingLink: String?

    private var startsWithWelcomeSplit: Bool {
        !canCancel && showSelfHostedOption
    }

    var body: some View {
        Group {
            if startsWithWelcomeSplit {
                NavigationStack {
                    welcomeScreen
                        .navigationDestination(isPresented: $showingCloudSignIn) {
                            CloudSignInScreen(
                                appState: appState,
                                canCancel: false,
                                isPushedInNavigationStack: true,
                                onSignedIn: {}
                            )
                        }
                }
            } else {
                CloudSignInScreen(
                    appState: appState,
                    canCancel: canCancel,
                    isPushedInNavigationStack: false,
                    onOpenSettings: onOpenSettings,
                    onSignedIn: {
                        if canCancel {
                            dismiss()
                        }
                    }
                )
            }
        }
        .background(mobileTheme.canvas.ignoresSafeArea())
        .task {
            if !canCancel, let external = appState.pendingExternalPairingLink, !external.isEmpty {
                appState.pendingExternalPairingLink = nil
                initialPairingLink = external
                showingSelfHostedPairing = true
            } else if !canCancel, GatewayPairingService.shared.pendingLink() != nil {
                showingSelfHostedPairing = true
            }
        }
        .onChange(of: appState.pendingExternalPairingLink) { _, link in
            guard !canCancel, let link, !link.isEmpty else { return }
            appState.pendingExternalPairingLink = nil
            initialPairingLink = link
            showingSelfHostedPairing = true
        }
        .fullScreenCover(isPresented: $showingSelfHostedPairing, onDismiss: {
            initialPairingLink = nil
        }) {
            GatewayProfileEditor(
                onPair: { link, onCode in
                    try await appState.pairGateway(link: link, onCode: onCode)
                    showingSelfHostedPairing = false
                    if canCancel {
                        dismiss()
                    }
                },
                canCancel: true,
                hasCloudAccount: appState.cloudProfile != nil,
                initialLink: initialPairingLink,
                autoResumePendingLink: !canCancel
            )
        }
    }
}

private extension CloudAuthEntryView {
    func localized(_ key: String) -> String {
        AppLocalization.string(key, locale: locale)
    }

    var welcomeScreen: some View {
        ZStack(alignment: .top) {
            GeometryReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        welcomeHero
                        welcomeCloudCard
                        welcomeSelfHostedCard
                            .padding(.top, 12)
                        Spacer(minLength: 32)
                        Text(localized("onboarding_legal_footer"))
                            .mobileTextStyle(.caption)
                            .foregroundStyle(mobileTheme.tertiary)
                            .multilineTextAlignment(.center)
                            .frame(maxWidth: .infinity)
                            .padding(.bottom, 20)
                    }
                    .padding(.horizontal, 20)
                    .padding(.top, 60)
                    .frame(maxWidth: .infinity, minHeight: proxy.size.height, alignment: .top)
                }
                .scrollIndicators(.hidden)
            }
            welcomeHeader
        }
        .background(mobileTheme.canvas.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
    }

    var welcomeHeader: some View {
        HStack(spacing: 10) {
            HStack(spacing: 8) {
                Image("LaunchLogo")
                    .resizable()
                    .scaledToFit()
                    .frame(width: 24, height: 24)
                    .accessibilityHidden(true)
                Text("xopc")
                    .font(.headline)
                    .foregroundStyle(mobileTheme.foreground)
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 44)
            .background(mobileTheme.panel, in: Capsule())

            Spacer(minLength: 0)

            if let onOpenSettings {
                MobileHeaderIconButton("设置", systemImage: "gearshape", tone: .neutral, size: 44) {
                    onOpenSettings()
                }
                .accessibilityIdentifier("welcome-settings-button")
            }
        }
        .padding(.horizontal, MobileDesignTokens.pagePaddingX)
        .padding(.vertical, 8)
    }

    var welcomeHero: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(localized("onboarding_welcome_title"))
                .font(.largeTitle.weight(.bold))
                .foregroundStyle(mobileTheme.foreground)
                .accessibilityIdentifier("cloud-auth-title")
            Text(localized("onboarding_welcome_subtitle"))
                .font(.body)
                .lineSpacing(5)
                .foregroundStyle(mobileTheme.secondary)
        }
        .padding(.top, 28)
        .padding(.bottom, 28)
    }

    var welcomeCloudCard: some View {
        VStack(alignment: .leading, spacing: 18) {
            HStack(alignment: .top, spacing: 13) {
                Image(systemName: "icloud.fill")
                    .font(.title3)
                    .foregroundStyle(mobileTheme.action)
                    .frame(width: 40, height: 40)
                    .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: mobileTheme.corner(12), style: .continuous))
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 7) {
                        Text(localized("cloud_auth_card_title"))
                            .font(.headline)
                            .foregroundStyle(mobileTheme.foreground)
                        Text(localized("onboarding_recommended_badge"))
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(mobileTheme.action)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 2)
                            .background(mobileTheme.accentSoft, in: Capsule())
                    }
                    Text(localized("onboarding_cloud_card_desc"))
                        .font(.subheadline)
                        .lineSpacing(3)
                        .foregroundStyle(mobileTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }

            Button {
                showingCloudSignIn = true
            } label: {
                Text(localized("onboarding_cloud_cta"))
                    .font(.body.weight(.semibold))
                    .frame(maxWidth: .infinity)
                    .frame(height: MobileDesignTokens.buttonHeightLg)
                    .background(mobileTheme.action, in: RoundedRectangle(cornerRadius: mobileTheme.corner(14), style: .continuous))
                    .foregroundStyle(mobileTheme.onAction)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("welcome-start-cloud-button")
        }
        .padding(18)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusLg), style: .continuous))
    }

    var welcomeSelfHostedCard: some View {
        Button {
            showingSelfHostedPairing = true
        } label: {
            HStack(spacing: 13) {
                Image(systemName: "laptopcomputer")
                    .font(.title3)
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(width: 40, height: 40)
                    .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: mobileTheme.corner(12), style: .continuous))
                VStack(alignment: .leading, spacing: 3) {
                    Text(localized("onboarding_self_hosted_title"))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                    Text(localized("onboarding_self_hosted_subtitle"))
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                        .multilineTextAlignment(.leading)
                }
                Spacer(minLength: 4)
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.tertiary)
            }
            .padding(18)
            .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusLg), style: .continuous))
        }
        .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(MobileDesignTokens.radiusLg)))
        .accessibilityIdentifier("cloud-auth-self-hosted-button")
    }
}

struct CloudInviteGateView: View {
    let status: CloudRuntimeStatus
    var onRedeemInvite: ((String) async throws -> Void)?
    var onJoinWaitlist: (() async throws -> Void)?
    var onRefreshAccess: (() async -> Void)?
    var onOpenConnections: (() -> Void)?
    var onSignOut: (() -> Void)?

    @Environment(\.locale) private var locale
    @Environment(\.mobileTheme) private var mobileTheme
    @State private var inviteCode = ""
    @State private var busy = false
    @State private var inviteError: String?

    private var isZh: Bool {
        locale.identifier.lowercased().hasPrefix("zh")
    }

    var body: some View {
        VStack(spacing: 0) {
            gateHeader
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    gateHero
                    if let email = status.bootstrap?.user.email, !email.isEmpty {
                        emailBadge(email)
                    }
                    if !status.accessRevoked {
                        inviteFormCard
                    }
                }
                .padding(.horizontal, 20)
                .padding(.bottom, 32)
            }
            .scrollIndicators(.hidden)
        }
        .background(mobileTheme.canvas.ignoresSafeArea())
        .accessibilityIdentifier("cloud-invite-gate")
    }

    private var gateHeader: some View {
        HStack(spacing: 10) {
            Image("LaunchLogo")
                .resizable()
                .scaledToFit()
                .frame(width: 28, height: 28)
                .accessibilityHidden(true)
            Text("XOPC Cloud")
                .font(.title3.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)
            Spacer(minLength: 0)
            HStack(spacing: 8) {
                if let onOpenConnections {
                    Button(action: onOpenConnections) {
                        Text(AppLocalization.string("cloud_invite_switch_connection", locale: locale))
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(mobileTheme.action)
                            .padding(.horizontal, 12)
                            .frame(height: 34)
                            .background(mobileTheme.accentSoft, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(busy)
                    .accessibilityIdentifier("cloud-invite-switch-connection")
                }
                if let onSignOut {
                    Button {
                        onSignOut()
                    } label: {
                        Text(isZh ? "退出" : "Sign out")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(mobileTheme.secondary)
                            .padding(.horizontal, 12)
                            .frame(height: 34)
                            .background(mobileTheme.panel, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .disabled(busy)
                    .accessibilityIdentifier("cloud-invite-sign-out")
                }
            }
        }
        .frame(height: 52)
        .padding(.horizontal, 20)
        .padding(.top, 4)
    }

    private var gateHero: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(status.accessRevoked
                ? (isZh ? "云端访问已暂停" : "Cloud access suspended")
                : (isZh ? "XOPC Cloud 邀请制内测" : "XOPC Cloud Early Access"))
                .font(.largeTitle.weight(.bold))
                .foregroundStyle(mobileTheme.foreground)
            Text(status.accessRevoked
                ? (status.accessReason ?? (isZh ? "当前账号的云端访问已被暂停。" : "Cloud access has been suspended for this account."))
                : (isZh ? "请输入内测邀请码立即激活云端工作空间，或申请加入候补队列。" : "Enter an invite code to unlock your cloud workspace immediately, or join the waitlist."))
                .font(.body)
                .lineSpacing(5)
                .foregroundStyle(mobileTheme.secondary)
        }
        .padding(.top, 20)
    }

    private func emailBadge(_ email: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "person.crop.circle.fill")
                .foregroundStyle(mobileTheme.action)
            Text(verbatim: email)
                .font(.footnote.weight(.medium))
                .foregroundStyle(mobileTheme.foreground)
                .lineLimit(1)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: mobileTheme.corner(12), style: .continuous))
    }

    private var inviteFormCard: some View {
        VStack(alignment: .leading, spacing: 14) {
            TextField("XOPC-XXXX-XXXX", text: $inviteCode)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
                .font(.body.monospaced())
                .padding(.horizontal, 14)
                .frame(minHeight: MobileDesignTokens.buttonHeightLg)
                .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: mobileTheme.corner(13), style: .continuous))
                .foregroundStyle(mobileTheme.foreground)
                .accessibilityIdentifier("cloud-invite-code-field")
                .onChange(of: inviteCode) { _, _ in inviteError = nil }

            Button {
                Task { await submitInvite() }
            } label: {
                HStack(spacing: 8) {
                    if busy {
                        ProgressView().tint(mobileTheme.onAction)
                    }
                    Text(isZh ? "激活并进入工作空间" : "Redeem & unlock workspace")
                        .font(.body.weight(.semibold))
                }
                .frame(maxWidth: .infinity)
                .frame(minHeight: MobileDesignTokens.buttonHeightLg)
                .background(
                    !inviteCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !busy
                        ? mobileTheme.action
                        : mobileTheme.action.opacity(0.42),
                    in: RoundedRectangle(cornerRadius: mobileTheme.corner(14), style: .continuous)
                )
                .foregroundStyle(mobileTheme.onAction)
            }
            .buttonStyle(.plain)
            .disabled(busy || inviteCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            .accessibilityIdentifier("cloud-invite-redeem-button")

            Divider().overlay(mobileTheme.border.opacity(0.4))

            if status.waitlistStatus == "pending" {
                VStack(alignment: .leading, spacing: 10) {
                    Text(isZh ? "已加入内测候补，等待审核通过" : "You are on the early-access waitlist")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                    Button {
                        Task { await refreshAccess() }
                    } label: {
                        Text(isZh ? "检查是否已通过审核" : "Check approval status")
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(mobileTheme.action)
                    }
                    .disabled(busy)
                }
            } else {
                Button {
                    Task { await submitWaitlist() }
                } label: {
                    Text(isZh ? "没有邀请码？申请加入内测候补" : "Need an invite? Join waitlist")
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(mobileTheme.action)
                }
                .disabled(busy)
            }

            if let inviteError {
                Text(inviteError)
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.danger)
            }
        }
        .padding(18)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusLg), style: .continuous))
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
}
