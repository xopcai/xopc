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

struct CloudSignInScreen: View {
    let appState: AppState
    let canCancel: Bool
    let isPushedInNavigationStack: Bool
    var onOpenSettings: (() -> Void)?
    let onSignedIn: () -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(PlatformAccountSession.self) private var platformAccount

    @State private var email = ""
    @State private var otpCode = ""
    @State private var codeSent = false
    @State private var resendSecondsRemaining = 0
    @State private var busyAction: BusyAction?
    @State private var errorMessage: String?
    @State private var discoveredProviders: [CloudSocialProvider]?
    @State private var resendTimerTask: Task<Void, Never>?
    @State private var appleCoordinator = AppleSignInCoordinator()
    @State private var webAuthCoordinator = WebOAuthSessionCoordinator()
    @FocusState private var focusedField: Field?

    private enum Field {
        case email
        case otp
    }

    private enum BusyAction: Equatable {
        case social(CloudSocialProvider)
        case sendOTP
        case verifyOTP
    }

    private var busy: Bool {
        busyAction != nil
    }

    private let cloudClient = CloudAuthClient()

    private var trimmedEmail: String {
        email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    private var trimmedOTP: String {
        otpCode.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private var canSendOTP: Bool {
        trimmedEmail.contains("@") && trimmedEmail.contains(".") && !busy && resendSecondsRemaining == 0
    }

    private var canVerifyOTP: Bool {
        trimmedOTP.count >= 4 && !busy
    }

    private var visibleSocialProviders: [CloudSocialProvider] {
        var result: [CloudSocialProvider] = []
        let remoteSet = discoveredProviders.map(Set.init)
        if PlatformAccountLink.supportsAppleSignIn, remoteSet?.contains(.apple) ?? true {
            result.append(.apple)
        }
        if remoteSet?.contains(.google) ?? true {
            result.append(.google)
        }
        if remoteSet?.contains(.github) ?? true {
            result.append(.github)
        }
        return result
    }

    var body: some View {
        VStack(spacing: 0) {
            headerBar
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    heroSection
                    authCard
                    Text(localized("cloud_auth_companion_footnote"))
                        .mobileTextStyle(.caption)
                        .foregroundStyle(mobileTheme.tertiary)
                        .padding(.horizontal, 4)
                }
                .padding(.horizontal, 20)
                .padding(.top, 16)
                .padding(.bottom, 36)
            }
            .scrollIndicators(.hidden)
            .scrollDismissesKeyboard(.interactively)
        }
        .background(mobileTheme.canvas.ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        .interactiveDismissDisabled(busy)
        .task {
            if let discovered = await cloudClient.fetchAuthProviders(), !discovered.socialProviders.isEmpty {
                discoveredProviders = discovered.socialProviders
            }
        }
        .onDisappear {
            resendTimerTask?.cancel()
            resendTimerTask = nil
        }
    }
}

private extension CloudSignInScreen {
    func localized(_ key: String) -> String {
        AppLocalization.string(key, locale: locale)
    }

    var headerBar: some View {
        HStack {
            if isPushedInNavigationStack {
                Button {
                    dismiss()
                } label: {
                    Image(systemName: "chevron.backward")
                        .font(.body.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                        .frame(width: 36, height: 36)
                        .background(mobileTheme.panel, in: Circle())
                }
                .buttonStyle(.plain)
                .disabled(busy)
                .accessibilityLabel(localized("返回"))
            } else if canCancel {
                Button {
                    dismiss()
                } label: {
                    MobileHeaderTextPill(title: "取消")
                }
                .buttonStyle(.plain)
                .disabled(busy)
            } else {
                Spacer().frame(width: 36, height: 36)
            }

            Spacer()

            Text("XOPC Cloud")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(mobileTheme.foreground)

            Spacer()

            if let onOpenSettings {
                MobileHeaderIconButton("设置", systemImage: "gearshape", tone: .neutral) {
                    focusedField = nil
                    onOpenSettings()
                }
                .disabled(busy)
            } else {
                Spacer().frame(width: 36, height: 36)
            }
        }
        .frame(height: 52)
        .padding(.horizontal, MobileDesignTokens.pagePaddingX)
    }

    var heroSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(localized(codeSent ? "cloud_auth_otp_title" : "cloud_auth_sheet_title"))
                .font(.largeTitle.weight(.bold))
                .foregroundStyle(mobileTheme.foreground)
                .accessibilityIdentifier("cloud-auth-signin-title")
            Text(codeSent
                ? String(format: localized("cloud_auth_otp_sent_subtitle"), trimmedEmail)
                : localized("cloud_auth_sheet_subtitle"))
                .font(.body)
                .lineSpacing(5)
                .foregroundStyle(mobileTheme.secondary)
        }
    }

    var authCard: some View {
        VStack(alignment: .leading, spacing: 16) {
            if !codeSent, !visibleSocialProviders.isEmpty {
                HStack(spacing: 8) {
                    ForEach(visibleSocialProviders) { provider in
                        socialButton(for: provider)
                    }
                }

                HStack(spacing: 12) {
                    Rectangle().fill(mobileTheme.secondary.opacity(0.18)).frame(height: 0.5)
                    Text(localized("cloud_auth_or_email"))
                        .font(.caption)
                        .foregroundStyle(mobileTheme.tertiary)
                        .fixedSize()
                    Rectangle().fill(mobileTheme.secondary.opacity(0.18)).frame(height: 0.5)
                }
            }

            VStack(alignment: .leading, spacing: 12) {
                if !codeSent {
                    TextField(localized("cloud_auth_email_placeholder"), text: $email)
                        .keyboardType(.emailAddress)
                        .textContentType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focusedField, equals: .email)
                        .disabled(busy)
                        .padding(.horizontal, 14)
                        .frame(minHeight: MobileDesignTokens.buttonHeightLg)
                        .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: mobileTheme.corner(13), style: .continuous))
                        .foregroundStyle(mobileTheme.foreground)
                        .accessibilityIdentifier("cloud-auth-email-field")
                        .onChange(of: email) { _, _ in
                            if errorMessage != nil { errorMessage = nil }
                        }

                    Button {
                        Task { await sendEmailOTP() }
                    } label: {
                        HStack(spacing: 8) {
                            if busyAction == .sendOTP { ProgressView().tint(mobileTheme.onAction) }
                            Text(localized("cloud_auth_send_code_button"))
                                .font(.body.weight(.semibold))
                        }
                        .frame(maxWidth: .infinity)
                        .frame(minHeight: MobileDesignTokens.buttonHeightLg)
                        .background(
                            canSendOTP ? mobileTheme.action : mobileTheme.action.opacity(0.42),
                            in: RoundedRectangle(cornerRadius: mobileTheme.corner(14), style: .continuous)
                        )
                        .foregroundStyle(mobileTheme.onAction)
                    }
                    .buttonStyle(.plain)
                    .disabled(!canSendOTP)
                    .accessibilityIdentifier("cloud-auth-send-code-button")
                } else {
                    TextField(localized("cloud_auth_otp_placeholder"), text: $otpCode)
                        .keyboardType(.numberPad)
                        .textContentType(.oneTimeCode)
                        .focused($focusedField, equals: .otp)
                        .disabled(busy)
                        .multilineTextAlignment(.center)
                        .font(.title3.monospaced().weight(.medium))
                        .padding(.horizontal, 14)
                        .frame(minHeight: MobileDesignTokens.buttonHeightLg)
                        .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: mobileTheme.corner(13), style: .continuous))
                        .foregroundStyle(mobileTheme.foreground)
                        .accessibilityIdentifier("cloud-auth-otp-field")
                        .onChange(of: otpCode) { _, _ in
                            if errorMessage != nil { errorMessage = nil }
                        }

                    Button {
                        Task { await verifyEmailOTP() }
                    } label: {
                        HStack(spacing: 8) {
                            if busyAction == .verifyOTP { ProgressView().tint(mobileTheme.onAction) }
                            Text(localized("cloud_auth_verify_button"))
                                .font(.body.weight(.semibold))
                        }
                        .frame(maxWidth: .infinity)
                        .frame(minHeight: MobileDesignTokens.buttonHeightLg)
                        .background(
                            canVerifyOTP ? mobileTheme.action : mobileTheme.action.opacity(0.42),
                            in: RoundedRectangle(cornerRadius: mobileTheme.corner(14), style: .continuous)
                        )
                        .foregroundStyle(mobileTheme.onAction)
                    }
                    .buttonStyle(.plain)
                    .disabled(!canVerifyOTP)
                    .accessibilityIdentifier("cloud-auth-verify-button")

                    HStack {
                        Button(localized("cloud_auth_change_email")) {
                            MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
                                codeSent = false
                                otpCode = ""
                                errorMessage = nil
                                resendSecondsRemaining = 0
                                resendTimerTask?.cancel()
                            }
                            focusedField = .email
                        }
                        .font(.footnote)
                        .foregroundStyle(mobileTheme.secondary)
                        .disabled(busy)

                        Spacer()

                        Button {
                            Task { await sendEmailOTP() }
                        } label: {
                            if resendSecondsRemaining > 0 {
                                Text("\(localized("cloud_auth_resend_in")) \(resendSecondsRemaining)s")
                            } else {
                                Text(localized("cloud_auth_resend_code"))
                            }
                        }
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(resendSecondsRemaining > 0 ? mobileTheme.secondary : mobileTheme.action)
                        .disabled(busy || resendSecondsRemaining > 0)
                    }
                    .padding(.top, 2)
                }
            }

            if let errorMessage {
                Text(errorMessage)
                    .font(.footnote)
                    .foregroundStyle(mobileTheme.danger)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("cloud-auth-error")
            }
        }
        .padding(18)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusLg), style: .continuous))
    }

    @ViewBuilder
    func socialButton(for provider: CloudSocialProvider) -> some View {
        Button {
            focusedField = nil
            switch provider {
            case .apple:
                Task { await signInWithApple() }
            case .google:
                Task { await signInWithWebOAuth(.google) }
            case .github:
                Task { await signInWithWebOAuth(.github) }
            case .oidc:
                Task { await signInWithWebOAuth(.oidc) }
            }
        } label: {
            HStack(spacing: 6) {
                if busyAction == .social(provider) {
                    ProgressView().controlSize(.small)
                } else {
                    SocialProviderIcon(provider: provider)
                }
                Text(socialLabel(for: provider))
                    .font(.subheadline.weight(.medium))
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
            }
            .foregroundStyle(mobileTheme.foreground)
            .frame(maxWidth: .infinity)
            .frame(height: MobileDesignTokens.buttonHeightLg)
            .padding(.horizontal, 6)
            .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: mobileTheme.corner(14), style: .continuous))
        }
        .buttonStyle(MobilePressStyle(radius: mobileTheme.corner(14)))
        .disabled(busy)
        .accessibilityIdentifier("cloud-auth-\(provider.rawValue)-button")
    }

    func socialLabel(for provider: CloudSocialProvider) -> String {
        switch provider {
        case .apple: "Apple"
        case .google: "Google"
        case .github: "GitHub"
        case .oidc: "SSO"
        }
    }

    func sendEmailOTP() async {
        guard canSendOTP else { return }
        focusedField = nil
        busyAction = .sendOTP
        errorMessage = nil
        defer { busyAction = nil }
        do {
            try await cloudClient.sendEmailOTP(email: trimmedEmail)
            MobileMotion.perform(MobileMotion.standardDuration, reduceMotion: reduceMotion) {
                codeSent = true
            }
            startResendCooldown()
            focusedField = .otp
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func verifyEmailOTP() async {
        guard canVerifyOTP else { return }
        focusedField = nil
        busyAction = .verifyOTP
        errorMessage = nil
        defer { busyAction = nil }
        do {
            let tokens = try await cloudClient.signInWithEmailOTP(
                email: trimmedEmail,
                otp: trimmedOTP,
                deviceName: CloudAuthClient.currentDeviceName()
            )
            try appState.activateCloudSession(tokens: tokens)
            onSignedIn()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func signInWithApple() async {
        guard !busy else { return }
        busyAction = .social(.apple)
        errorMessage = nil
        defer { busyAction = nil }
        do {
            let nonce = UUID().uuidString + UUID().uuidString
            let hashedNonce = SHA256.hash(data: Data(nonce.utf8)).map { String(format: "%02x", $0) }.joined()
            let credential = try await appleCoordinator.authorize(hashedNonce: hashedNonce)
            guard let data = credential.identityToken,
                  let token = String(data: data, encoding: .utf8)
            else {
                errorMessage = localized("platform_account_sign_in_failed")
                return
            }
            let user = credential.fullName.map {
                PlatformAuthClient.AppleUser(name: .init(firstName: $0.givenName, lastName: $0.familyName))
            }
            let tokens = try await platformAccount.signInAndExchangeForCloud(
                with: .init(token: token, nonce: nonce, user: user),
                deviceName: CloudAuthClient.currentDeviceName()
            )
            try appState.activateCloudSession(tokens: tokens)
            onSignedIn()
        } catch let authError as ASAuthorizationError where authError.code == .canceled {
            return
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func signInWithWebOAuth(_ provider: CloudSocialProvider) async {
        guard !busy else { return }
        busyAction = .social(provider)
        errorMessage = nil
        defer { busyAction = nil }
        do {
            let authURL = try await cloudClient.startSocialSignInURL(provider: provider, redirectURI: "xopc://auth/callback")
            let callbackURL = try await webAuthCoordinator.authenticate(url: authURL, callbackURLScheme: "xopc")
            let tokens = try await cloudClient.completeSocialSignIn(
                provider: provider,
                callbackURL: callbackURL,
                deviceName: CloudAuthClient.currentDeviceName()
            )
            try appState.activateCloudSession(tokens: tokens)
            onSignedIn()
        } catch let authError as ASWebAuthenticationSessionError where authError.code == .canceledLogin {
            return
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func startResendCooldown() {
        resendTimerTask?.cancel()
        resendSecondsRemaining = 60
        resendTimerTask = Task {
            while resendSecondsRemaining > 0, !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                guard !Task.isCancelled else { return }
                resendSecondsRemaining = max(0, resendSecondsRemaining - 1)
            }
        }
    }
}

private struct SocialProviderIcon: View {
    let provider: CloudSocialProvider

    var body: some View {
        switch provider {
        case .apple:
            Image(systemName: "apple.logo")
                .font(.system(size: 16, weight: .medium))
        case .google:
            GoogleBrandMark()
                .frame(width: 16, height: 16)
        case .github:
            GitHubBrandMark()
                .frame(width: 16, height: 16)
        case .oidc:
            Image(systemName: "key.fill")
                .font(.system(size: 14, weight: .medium))
        }
    }
}

private struct GoogleBrandMark: View {
    var body: some View {
        Canvas { context, size in
            let rect = CGRect(origin: .zero, size: size)
            let center = CGPoint(x: rect.midX, y: rect.midY)
            let radius = min(size.width, size.height) * 0.44
            let lineWidth = min(size.width, size.height) * 0.21

            func arc(start: Double, end: Double, color: Color) {
                var path = Path()
                path.addArc(center: center, radius: radius, startAngle: .degrees(start), endAngle: .degrees(end), clockwise: false)
                context.stroke(path, with: .color(color), style: StrokeStyle(lineWidth: lineWidth, lineCap: .butt))
            }

            arc(start: -45, end: 42, color: Color(red: 0.26, green: 0.52, blue: 0.96))
            arc(start: 42, end: 148, color: Color(red: 0.20, green: 0.66, blue: 0.33))
            arc(start: 148, end: 215, color: Color(red: 0.98, green: 0.74, blue: 0.02))
            arc(start: 215, end: 315, color: Color(red: 0.92, green: 0.26, blue: 0.21))

            var bar = Path()
            bar.move(to: CGPoint(x: center.x, y: center.y))
            bar.addLine(to: CGPoint(x: center.x + radius + lineWidth * 0.45, y: center.y))
            context.stroke(bar, with: .color(Color(red: 0.26, green: 0.52, blue: 0.96)), style: StrokeStyle(lineWidth: lineWidth, lineCap: .butt))
        }
        .accessibilityHidden(true)
    }
}

private struct GitHubBrandMark: View {
    var body: some View {
        GitHubMarkShape()
            .fill(.primary)
            .accessibilityHidden(true)
    }
}

private struct GitHubMarkShape: Shape {
    func path(in rect: CGRect) -> Path {
        let sx = rect.width / 24
        let sy = rect.height / 24
        var p = Path()
        p.move(to: CGPoint(x: 12 * sx, y: 1.5 * sy))
        p.addCurve(to: CGPoint(x: 1.5 * sx, y: 12 * sy), control1: CGPoint(x: 6.2 * sx, y: 1.5 * sy), control2: CGPoint(x: 1.5 * sx, y: 6.2 * sy))
        p.addCurve(to: CGPoint(x: 8.68 * sx, y: 21.97 * sy), control1: CGPoint(x: 1.5 * sx, y: 16.65 * sy), control2: CGPoint(x: 4.51 * sx, y: 20.58 * sy))
        p.addCurve(to: CGPoint(x: 9.38 * sx, y: 21.46 * sy), control1: CGPoint(x: 9.2 * sx, y: 22.07 * sy), control2: CGPoint(x: 9.38 * sx, y: 21.74 * sy))
        p.addLine(to: CGPoint(x: 9.38 * sx, y: 19.68 * sy))
        p.addCurve(to: CGPoint(x: 5.87 * sx, y: 18.27 * sy), control1: CGPoint(x: 6.46 * sx, y: 20.32 * sy), control2: CGPoint(x: 5.87 * sx, y: 18.27 * sy))
        p.addCurve(to: CGPoint(x: 4.69 * sx, y: 16.76 * sy), control1: CGPoint(x: 5.39 * sx, y: 17.07 * sy), control2: CGPoint(x: 4.69 * sx, y: 16.76 * sy))
        p.addCurve(to: CGPoint(x: 4.77 * sx, y: 16.12 * sy), control1: CGPoint(x: 3.74 * sx, y: 16.11 * sy), control2: CGPoint(x: 4.77 * sx, y: 16.12 * sy))
        p.addCurve(to: CGPoint(x: 6.38 * sx, y: 17.2 * sy), control1: CGPoint(x: 5.83 * sx, y: 16.2 * sy), control2: CGPoint(x: 6.38 * sx, y: 17.2 * sy))
        p.addCurve(to: CGPoint(x: 9.42 * sx, y: 18.06 * sy), control1: CGPoint(x: 7.31 * sx, y: 18.8 * sy), control2: CGPoint(x: 8.83 * sx, y: 18.34 * sy))
        p.addCurve(to: CGPoint(x: 10.08 * sx, y: 16.67 * sy), control1: CGPoint(x: 9.52 * sx, y: 17.39 * sy), control2: CGPoint(x: 9.79 * sx, y: 16.93 * sy))
        p.addCurve(to: CGPoint(x: 5.32 * sx, y: 11.5 * sy), control1: CGPoint(x: 7.75 * sx, y: 16.41 * sy), control2: CGPoint(x: 5.32 * sx, y: 15.51 * sy))
        p.addCurve(to: CGPoint(x: 6.4 * sx, y: 8.7 * sy), control1: CGPoint(x: 5.32 * sx, y: 10.36 * sy), control2: CGPoint(x: 5.73 * sx, y: 9.43 * sy))
        p.addCurve(to: CGPoint(x: 6.5 * sx, y: 5.93 * sy), control1: CGPoint(x: 6.29 * sx, y: 8.43 * sy), control2: CGPoint(x: 5.93 * sx, y: 7.36 * sy))
        p.addCurve(to: CGPoint(x: 9.39 * sx, y: 7.01 * sy), control1: CGPoint(x: 6.5 * sx, y: 5.93 * sy), control2: CGPoint(x: 7.38 * sx, y: 5.65 * sy))
        p.addCurve(to: CGPoint(x: 14.61 * sx, y: 7.01 * sy), control1: CGPoint(x: 10.23 * sx, y: 6.78 * sy), control2: CGPoint(x: 13.77 * sx, y: 6.78 * sy))
        p.addCurve(to: CGPoint(x: 17.5 * sx, y: 5.93 * sy), control1: CGPoint(x: 16.62 * sx, y: 5.65 * sy), control2: CGPoint(x: 17.5 * sx, y: 5.93 * sy))
        p.addCurve(to: CGPoint(x: 17.6 * sx, y: 8.7 * sy), control1: CGPoint(x: 18.07 * sx, y: 7.36 * sy), control2: CGPoint(x: 17.71 * sx, y: 8.43 * sy))
        p.addCurve(to: CGPoint(x: 18.68 * sx, y: 11.5 * sy), control1: CGPoint(x: 18.27 * sx, y: 9.43 * sy), control2: CGPoint(x: 18.68 * sx, y: 10.36 * sy))
        p.addCurve(to: CGPoint(x: 13.91 * sx, y: 16.66 * sy), control1: CGPoint(x: 18.68 * sx, y: 15.52 * sy), control2: CGPoint(x: 16.24 * sx, y: 16.4 * sy))
        p.addCurve(to: CGPoint(x: 14.62 * sx, y: 18.61 * sy), control1: CGPoint(x: 14.28 * sx, y: 16.98 * sy), control2: CGPoint(x: 14.62 * sx, y: 17.62 * sy))
        p.addLine(to: CGPoint(x: 14.62 * sx, y: 21.46 * sy))
        p.addCurve(to: CGPoint(x: 15.32 * sx, y: 21.97 * sy), control1: CGPoint(x: 14.62 * sx, y: 21.74 * sy), control2: CGPoint(x: 14.8 * sx, y: 22.07 * sy))
        p.addCurve(to: CGPoint(x: 22.5 * sx, y: 12 * sy), control1: CGPoint(x: 19.49 * sx, y: 20.58 * sy), control2: CGPoint(x: 22.5 * sx, y: 16.65 * sy))
        p.addCurve(to: CGPoint(x: 12 * sx, y: 1.5 * sy), control1: CGPoint(x: 22.5 * sx, y: 6.2 * sy), control2: CGPoint(x: 17.8 * sx, y: 1.5 * sy))
        p.closeSubpath()
        return p
    }
}

@MainActor
private final class AppleSignInCoordinator: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    private var continuation: CheckedContinuation<ASAuthorizationAppleIDCredential, any Error>?

    func authorize(hashedNonce: String) async throws -> ASAuthorizationAppleIDCredential {
        try await withCheckedThrowingContinuation { continuation in
            self.continuation = continuation
            let request = ASAuthorizationAppleIDProvider().createRequest()
            request.requestedScopes = [.email, .fullName]
            request.nonce = hashedNonce
            let controller = ASAuthorizationController(authorizationRequests: [request])
            controller.delegate = self
            controller.presentationContextProvider = self
            controller.performRequests()
        }
    }

    func presentationAnchor(for _: ASAuthorizationController) -> ASPresentationAnchor {
        #if canImport(UIKit)
            UIApplication.shared.connectedScenes
                .compactMap { $0 as? UIWindowScene }
                .flatMap(\.windows)
                .first(where: \.isKeyWindow) ?? UIWindow()
        #else
            ASPresentationAnchor()
        #endif
    }

    func authorizationController(controller _: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        guard let continuation else { return }
        self.continuation = nil
        if let credential = authorization.credential as? ASAuthorizationAppleIDCredential {
            continuation.resume(returning: credential)
        } else {
            continuation.resume(throwing: CloudAuthError.invalidResponse)
        }
    }

    func authorizationController(controller _: ASAuthorizationController, didCompleteWithError error: any Error) {
        guard let continuation else { return }
        self.continuation = nil
        continuation.resume(throwing: error)
    }
}

@MainActor
private final class WebOAuthSessionCoordinator: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var activeSession: ASWebAuthenticationSession?

    func authenticate(url: URL, callbackURLScheme: String) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: callbackURLScheme) { [weak self] callbackURL, error in
                Task { @MainActor in
                    self?.activeSession = nil
                    if let error {
                        continuation.resume(throwing: error)
                    } else if let callbackURL {
                        continuation.resume(returning: callbackURL)
                    } else {
                        continuation.resume(throwing: CloudAuthError.invalidResponse)
                    }
                }
            }
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = false
            activeSession = session
            if !session.start() {
                activeSession = nil
                continuation.resume(throwing: CloudAuthError.invalidResponse)
            }
        }
    }

    func presentationAnchor(for _: ASWebAuthenticationSession) -> ASPresentationAnchor {
        #if canImport(UIKit)
            UIApplication.shared.connectedScenes
                .compactMap { $0 as? UIWindowScene }
                .flatMap(\.windows)
                .first(where: \.isKeyWindow) ?? UIWindow()
        #else
            ASPresentationAnchor()
        #endif
    }
}
