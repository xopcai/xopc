import AuthenticationServices
import CryptoKit
import SwiftUI
#if canImport(UIKit)
    import UIKit
#endif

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
    @State private var discoveredAccessMode: String?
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
            if let discovered = await cloudClient.fetchAuthProviders() {
                if !discovered.socialProviders.isEmpty {
                    discoveredProviders = discovered.socialProviders
                }
                discoveredAccessMode = discovered.accessMode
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
                : (discoveredAccessMode == "invite_only"
                    ? (locale.identifier.lowercased().hasPrefix("zh")
                        ? "当前处于受邀内测阶段，登录后输入邀请码或白名单邮箱即可开启云端工作空间。"
                        : "Currently in invite-only beta. Sign in with a whitelisted email or redeem an invite code after sign-in.")
                    : localized("cloud_auth_sheet_subtitle")))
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
                            if errorMessage != nil {
                                errorMessage = nil
                            }
                        }

                    Button {
                        Task { await sendEmailOTP() }
                    } label: {
                        HStack(spacing: 8) {
                            if busyAction == .sendOTP {
                                ProgressView().tint(mobileTheme.onAction)
                            }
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
                            if errorMessage != nil {
                                errorMessage = nil
                            }
                        }

                    Button {
                        Task { await verifyEmailOTP() }
                    } label: {
                        HStack(spacing: 8) {
                            if busyAction == .verifyOTP {
                                ProgressView().tint(mobileTheme.onAction)
                            }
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
            let authRequest = try cloudClient.makeSocialSignInRequest(provider: provider)
            let callbackURL = try await webAuthCoordinator.authenticate(
                url: authRequest.authorizeURL,
                callbackURLScheme: CloudAuthClient.callbackURLScheme
            )
            let tokens = try await cloudClient.completeSocialSignIn(
                provider: provider,
                callbackURL: callbackURL,
                expectedState: authRequest.state,
                codeVerifier: authRequest.codeVerifier,
                redirectURI: authRequest.redirectURI,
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
