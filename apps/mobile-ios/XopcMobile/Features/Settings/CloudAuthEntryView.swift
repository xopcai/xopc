import AuthenticationServices
import CryptoKit
import SwiftUI

struct CloudAuthEntryView: View {
    let appState: AppState
    var canCancel = false
    var showSelfHostedOption = true
    var onOpenSettings: (() -> Void)?

    @Environment(\.dismiss) private var dismiss
    @Environment(\.locale) private var locale
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.mobileTheme) private var mobileTheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(PlatformAccountSession.self) private var platformAccount

    @State private var email = ""
    @State private var otpCode = ""
    @State private var codeSent = false
    @State private var resendSecondsRemaining = 0
    @State private var busy = false
    @State private var errorMessage: String?
    @State private var appleNonce: String?
    @State private var showingSelfHostedPairing = false
    @State private var resendTimerTask: Task<Void, Never>?
    @FocusState private var focusedField: Field?

    private enum Field {
        case email
        case otp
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

    var body: some View {
        VStack(spacing: 0) {
            headerBar
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    heroSection
                    cloudCard
                    if showSelfHostedOption {
                        selfHostedCard
                    }
                }
                .padding(.horizontal, 24)
                .padding(.top, 20)
                .padding(.bottom, 36)
            }
            .scrollIndicators(.hidden)
            .scrollDismissesKeyboard(.interactively)
        }
        .background(mobileTheme.canvas.ignoresSafeArea())
        .interactiveDismissDisabled(busy || appleNonce != nil)
        .onDisappear {
            resendTimerTask?.cancel()
            resendTimerTask = nil
        }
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
                canCancel: true
            )
        }
    }
}

private extension CloudAuthEntryView {
    var headerBar: some View {
        HStack {
            if canCancel {
                Button {
                    dismiss()
                } label: {
                    MobileHeaderTextPill(title: "取消")
                }
                .buttonStyle(.plain)
                .disabled(busy || appleNonce != nil)
            }
            Spacer()
            if let onOpenSettings {
                MobileHeaderIconButton("设置", systemImage: "gearshape", tone: .neutral) {
                    focusedField = nil
                    onOpenSettings()
                }
                .disabled(busy || appleNonce != nil)
            }
        }
        .padding(.horizontal, MobileDesignTokens.pagePaddingX)
        .padding(.top, 12)
        .padding(.bottom, 4)
    }

    var heroSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(localized(canCancel ? "cloud_auth_sheet_title" : "cloud_auth_welcome_title"))
                .font(.largeTitle.bold())
                .foregroundStyle(mobileTheme.foreground)
                .accessibilityIdentifier("cloud-auth-title")
            Text(localized(canCancel ? "cloud_auth_sheet_subtitle" : "cloud_auth_welcome_subtitle"))
                .font(.body)
                .lineSpacing(5)
                .foregroundStyle(mobileTheme.secondary)
        }
    }

    var cloudCard: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 10) {
                Image(systemName: "icloud.fill")
                    .font(.title3)
                    .foregroundStyle(mobileTheme.action)
                    .frame(width: 38, height: 38)
                    .background(mobileTheme.accentSoft, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                VStack(alignment: .leading, spacing: 2) {
                    Text(localized("cloud_auth_card_title"))
                        .font(.headline)
                        .foregroundStyle(mobileTheme.foreground)
                    Text(localized("cloud_auth_card_subtitle"))
                        .font(.footnote)
                        .foregroundStyle(mobileTheme.secondary)
                }
                Spacer(minLength: 0)
            }

            if PlatformAccountLink.supportsAppleSignIn {
                SignInWithAppleButton(.continue, onRequest: configureAppleRequest, onCompletion: handleAppleCompletion)
                    .signInWithAppleButtonStyle(colorScheme == .dark ? .white : .black)
                    .frame(height: MobileDesignTokens.buttonHeightLg)
                    .clipShape(RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous))
                    .disabled(busy || appleNonce != nil)
                    .accessibilityIdentifier("cloud-auth-apple-button")

                HStack(spacing: 12) {
                    Rectangle().fill(mobileTheme.secondary.opacity(0.18)).frame(height: 1)
                    Text(localized("cloud_auth_or_email"))
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                    Rectangle().fill(mobileTheme.secondary.opacity(0.18)).frame(height: 1)
                }
            }

            VStack(alignment: .leading, spacing: 12) {
                TextField(localized("cloud_auth_email_placeholder"), text: $email)
                    .keyboardType(.emailAddress)
                    .textContentType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .focused($focusedField, equals: .email)
                    .disabled(busy || codeSent)
                    .padding(.horizontal, 14)
                    .frame(minHeight: MobileDesignTokens.buttonHeightLg)
                    .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous))
                    .foregroundStyle(mobileTheme.foreground)
                    .accessibilityIdentifier("cloud-auth-email-field")
                    .onChange(of: email) { _, _ in
                        if errorMessage != nil { errorMessage = nil }
                    }

                if codeSent {
                    TextField(localized("cloud_auth_otp_placeholder"), text: $otpCode)
                        .keyboardType(.numberPad)
                        .textContentType(.oneTimeCode)
                        .focused($focusedField, equals: .otp)
                        .disabled(busy)
                        .padding(.horizontal, 14)
                        .frame(minHeight: MobileDesignTokens.buttonHeightLg)
                        .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous))
                        .foregroundStyle(mobileTheme.foreground)
                        .accessibilityIdentifier("cloud-auth-otp-field")
                        .onChange(of: otpCode) { _, _ in
                            if errorMessage != nil { errorMessage = nil }
                        }

                    Button {
                        Task { await verifyEmailOTP() }
                    } label: {
                        HStack(spacing: 8) {
                            if busy {
                                ProgressView().tint(mobileTheme.onAction)
                            }
                            Text(localized("cloud_auth_verify_button"))
                                .font(.body.weight(.semibold))
                        }
                        .frame(maxWidth: .infinity)
                        .frame(minHeight: MobileDesignTokens.buttonHeightLg)
                        .background(
                            canVerifyOTP ? mobileTheme.action : mobileTheme.action.opacity(0.4),
                            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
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
                } else {
                    Button {
                        Task { await sendEmailOTP() }
                    } label: {
                        HStack(spacing: 8) {
                            if busy {
                                ProgressView().tint(mobileTheme.onAction)
                            }
                            Text(localized("cloud_auth_send_code_button"))
                                .font(.body.weight(.semibold))
                        }
                        .frame(maxWidth: .infinity)
                        .frame(minHeight: MobileDesignTokens.buttonHeightLg)
                        .background(
                            canSendOTP ? mobileTheme.action : mobileTheme.action.opacity(0.4),
                            in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusSm), style: .continuous)
                        )
                        .foregroundStyle(mobileTheme.onAction)
                    }
                    .buttonStyle(.plain)
                    .disabled(!canSendOTP)
                    .accessibilityIdentifier("cloud-auth-send-code-button")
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
        .padding(20)
        .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusLg), style: .continuous))
    }

    var selfHostedCard: some View {
        Button {
            focusedField = nil
            showingSelfHostedPairing = true
        } label: {
            HStack(spacing: 14) {
                Image(systemName: "qrcode.viewfinder")
                    .font(.title3)
                    .foregroundStyle(mobileTheme.foreground)
                    .frame(width: 40, height: 40)
                    .background(mobileTheme.input, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                VStack(alignment: .leading, spacing: 3) {
                    Text(localized("cloud_auth_self_hosted_title"))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(mobileTheme.foreground)
                    Text(localized("cloud_auth_self_hosted_subtitle"))
                        .font(.caption)
                        .foregroundStyle(mobileTheme.secondary)
                        .multilineTextAlignment(.leading)
                }
                Spacer(minLength: 4)
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(mobileTheme.secondary)
            }
            .padding(16)
            .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
        }
        .buttonStyle(.plain)
        .disabled(busy || appleNonce != nil)
        .accessibilityIdentifier("cloud-auth-self-hosted-button")
    }

    func sendEmailOTP() async {
        guard canSendOTP else { return }
        focusedField = nil
        busy = true
        errorMessage = nil
        defer { busy = false }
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
        busy = true
        errorMessage = nil
        defer { busy = false }
        do {
            let tokens = try await cloudClient.signInWithEmailOTP(
                email: trimmedEmail,
                otp: trimmedOTP,
                deviceName: CloudAuthClient.currentDeviceName()
            )
            try appState.activateCloudSession(tokens: tokens)
            if canCancel {
                dismiss()
            }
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

    func configureAppleRequest(_ request: ASAuthorizationAppleIDRequest) {
        let nonce = UUID().uuidString + UUID().uuidString
        appleNonce = nonce
        errorMessage = nil
        request.nonce = SHA256.hash(data: Data(nonce.utf8)).map { String(format: "%02x", $0) }.joined()
        request.requestedScopes = [.email, .fullName]
    }

    func handleAppleCompletion(_ result: Result<ASAuthorization, any Error>) {
        let pendingNonce = appleNonce
        appleNonce = nil
        switch result {
        case let .success(authorization):
            guard let pendingNonce,
                  let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
                  let data = credential.identityToken,
                  let token = String(data: data, encoding: .utf8)
            else {
                errorMessage = localized("platform_account_sign_in_failed")
                return
            }
            let user = credential.fullName.map {
                PlatformAuthClient.AppleUser(name: .init(firstName: $0.givenName, lastName: $0.familyName))
            }
            Task {
                busy = true
                errorMessage = nil
                defer { busy = false }
                do {
                    let tokens = try await platformAccount.signInAndExchangeForCloud(
                        with: .init(token: token, nonce: pendingNonce, user: user),
                        deviceName: CloudAuthClient.currentDeviceName()
                    )
                    try appState.activateCloudSession(tokens: tokens)
                    if canCancel {
                        dismiss()
                    }
                } catch {
                    errorMessage = error.localizedDescription
                }
            }
        case let .failure(error):
            if (error as? ASAuthorizationError)?.code != .canceled {
                errorMessage = localized("platform_account_sign_in_failed")
            }
        }
    }

    func localized(_ key: String) -> String {
        AppLocalization.string(key, locale: locale)
    }
}

struct CloudStatusBanner: View {
    let status: CloudRuntimeStatus
    @Environment(\.locale) private var locale
    @Environment(\.mobileTheme) private var mobileTheme

    var body: some View {
        if status.isWaking {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                let elapsed = max(0, Int(context.date.timeIntervalSince(status.wakeStartedAt ?? context.date)))
                HStack(spacing: 10) {
                    ProgressView()
                        .controlSize(.small)
                    Text(elapsed > 0
                        ? "\(localized("cloud_banner_waking")) (\(elapsed)s)"
                        : localized("cloud_banner_waking"))
                        .font(.caption.weight(.medium))
                        .foregroundStyle(mobileTheme.foreground)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(mobileTheme.panel, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
                .padding(.horizontal, MobileDesignTokens.pagePaddingX)
                .padding(.top, 8)
                .accessibilityIdentifier("cloud-waking-banner")
            }
        } else if status.insufficientCredits {
            HStack(spacing: 10) {
                Image(systemName: "exclamationmark.circle.fill")
                    .font(.subheadline)
                    .foregroundStyle(mobileTheme.warningForeground)
                Text(status.insufficientCreditsMessage ?? localized("cloud_credits_insufficient_message"))
                    .font(.caption.weight(.medium))
                    .foregroundStyle(mobileTheme.warningForeground)
                    .lineLimit(2)
                Spacer(minLength: 4)
                Button {
                    status.dismissInsufficientCredits()
                } label: {
                    Image(systemName: "xmark")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(mobileTheme.warningForeground)
                        .frame(width: 28, height: 28)
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(mobileTheme.warningFill, in: RoundedRectangle(cornerRadius: mobileTheme.corner(MobileDesignTokens.radiusMd), style: .continuous))
            .padding(.horizontal, MobileDesignTokens.pagePaddingX)
            .padding(.top, 8)
            .accessibilityIdentifier("cloud-credits-banner")
        }
    }

    private func localized(_ key: String) -> String {
        AppLocalization.string(key, locale: locale)
    }
}
