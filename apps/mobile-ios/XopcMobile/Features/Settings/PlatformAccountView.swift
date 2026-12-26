import AuthenticationServices
import CryptoKit
import OSLog
import SwiftUI

struct PlatformAccountLink: View {
    @Environment(\.locale) private var locale

    static var isAvailable: Bool {
        Bundle.main.bundleIdentifier == "ai.xopc.xopc"
    }

    var body: some View {
        if Self.isAvailable {
            NavigationLink {
                PlatformAccountView()
            } label: {
                Label(AppLocalization.string("platform_account_title", locale: locale), systemImage: "person.crop.circle")
            }
            .accessibilityIdentifier("settings-platform-account")
        }
    }
}

private struct PlatformAccountView: View {
    @Environment(\.locale) private var locale
    @Environment(\.colorScheme) private var colorScheme
    @Environment(PlatformAccountSession.self) private var session
    @State private var nonce: String?

    var body: some View {
        List {
            Section {
                if let account = session.account {
                    LabeledContent(localized("platform_account_signed_in")) {
                        Text(verbatim: account.name.isEmpty ? account.email : account.name)
                    }
                    if !account.name.isEmpty {
                        Text(verbatim: account.email).foregroundStyle(.secondary)
                    }
                    Button(localized("platform_account_sign_out"), role: .destructive) {
                        Task { await session.signOut() }
                    }
                    .disabled(session.busy)
                } else if session.busy {
                    ProgressView()
                } else {
                    SignInWithAppleButton(.signIn, onRequest: configure, onCompletion: complete)
                        .signInWithAppleButtonStyle(colorScheme == .dark ? .white : .black)
                        .frame(height: 46)
                        .disabled(nonce != nil)
                        .accessibilityIdentifier("platform-account-apple-sign-in")
                }
            } footer: {
                Text(verbatim: localized("platform_account_description"))
            }
            if let errorKey = session.errorKey {
                Text(verbatim: localized(errorKey))
                    .foregroundStyle(Color.red)
                    .accessibilityIdentifier("platform-account-error")
            }
        }
        .mobilePageTitle(Text(verbatim: localized("platform_account_title")))
        .task { await session.restore() }
        .interactiveDismissDisabled(session.busy || nonce != nil)
    }

    private func localized(_ key: String) -> String {
        AppLocalization.string(key, locale: locale)
    }

    private func configure(_ request: ASAuthorizationAppleIDRequest) {
        let nonce = UUID().uuidString + UUID().uuidString
        self.nonce = nonce
        session.errorKey = nil
        request.nonce = SHA256.hash(data: Data(nonce.utf8)).map { String(format: "%02x", $0) }.joined()
        request.requestedScopes = [.email, .fullName]
    }

    private func complete(_ result: Result<ASAuthorization, any Error>) {
        let pendingNonce = nonce
        nonce = nil
        switch result {
        case let .success(authorization):
            guard let pendingNonce,
                  let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
                  let data = credential.identityToken,
                  let token = String(data: data, encoding: .utf8)
            else {
                session.errorKey = "platform_account_sign_in_failed"
                return
            }
            let user = credential.fullName.map {
                PlatformAuthClient.AppleUser(name: .init(firstName: $0.givenName, lastName: $0.familyName))
            }
            Task { await session.signIn(with: .init(token: token, nonce: pendingNonce, user: user)) }
        case let .failure(error):
            if (error as? ASAuthorizationError)?.code != .canceled {
                session.errorKey = "platform_account_sign_in_failed"
            }
        }
    }
}

@MainActor
@Observable
final class PlatformAccountSession {
    private(set) var account: PlatformAccount?
    private(set) var busy = false
    var errorKey: String?

    private let client = PlatformAuthClient()
    private let tokenStore = SystemGatewayTokenStore(service: "platform")
    private let cookieAccount = "console-session"
    private let logger = Logger(subsystem: "ai.xopc.xopc", category: "PlatformAccount")

    func signIn(with identity: PlatformAuthClient.AppleIdentity) async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let cookie = try await client.signIn(with: identity)
            guard let session = try await client.session(cookie: cookie) else {
                throw PlatformAuthClient.Failure.unexpectedResponse
            }
            try tokenStore.save(session.cookie, account: cookieAccount)
            account = session.account
            logger.notice("Apple sign-in established a platform session")
        } catch PlatformAuthClient.Failure.rateLimited {
            errorKey = "platform_account_rate_limited"
        } catch {
            errorKey = "platform_account_sign_in_failed"
        }
    }

    func restore() async {
        guard !busy, let cookie = tokenStore.load(account: cookieAccount) else { return }
        busy = true
        errorKey = nil
        defer { busy = false }
        do {
            let session = try await client.session(cookie: cookie)
            try tokenStore.save(session?.cookie ?? "", account: cookieAccount)
            account = session?.account
            if session != nil {
                logger.notice("Verified restored platform session with Console")
            }
        } catch is CancellationError {
            return
        } catch {
            errorKey = "platform_account_session_failed"
        }
    }

    func signOut() async {
        guard !busy else { return }
        busy = true
        errorKey = nil
        defer { busy = false }
        do {
            if let cookie = tokenStore.load(account: cookieAccount) {
                try await client.signOut(cookie: cookie)
            }
            try tokenStore.save("", account: cookieAccount)
            account = nil
            logger.notice("Platform session signed out")
        } catch {
            errorKey = "platform_account_sign_out_failed"
        }
    }
}
