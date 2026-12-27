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
            if !canCancel, GatewayPairingService.shared.pendingLink() != nil {
                showingSelfHostedPairing = true
            }
        }
        .fullScreenCover(isPresented: $showingSelfHostedPairing) {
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
        VStack(spacing: 0) {
            welcomeHeader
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
                    .frame(maxWidth: .infinity, minHeight: proxy.size.height, alignment: .top)
                }
                .scrollIndicators(.hidden)
            }
        }
        .background(mobileTheme.canvas.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
    }

    var welcomeHeader: some View {
        HStack(spacing: 10) {
            Image("LaunchLogo")
                .resizable()
                .scaledToFit()
                .frame(width: 28, height: 28)
                .accessibilityHidden(true)
            Text("xopc")
                .font(.title3.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)
            Spacer(minLength: 0)
            if let onOpenSettings {
                MobileHeaderIconButton("设置", systemImage: "gearshape", tone: .neutral) {
                    onOpenSettings()
                }
                .accessibilityIdentifier("welcome-settings-button")
            }
        }
        .frame(height: 52)
        .padding(.horizontal, 20)
        .padding(.top, 4)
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
