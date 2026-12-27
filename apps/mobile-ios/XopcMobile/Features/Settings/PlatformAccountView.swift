import AuthenticationServices
import CryptoKit
import OSLog
import SwiftUI

struct PlatformAccountLink: View {
    @Environment(\.locale) private var locale

    static var isAvailable: Bool {
        true
    }

    static var supportsAppleSignIn: Bool {
        Bundle.main.bundleIdentifier == "ai.xopc.xopc"
    }

    var body: some View {
        NavigationLink {
            PlatformAccountView()
        } label: {
            Label(AppLocalization.string("platform_account_title", locale: locale), systemImage: "person.crop.circle")
        }
        .accessibilityIdentifier("settings-platform-account")
    }
}

private struct PlatformAccountView: View {
    @Environment(\.locale) private var locale
    @Environment(\.colorScheme) private var colorScheme
    @Environment(PlatformAccountSession.self) private var session
    @Environment(AppState.self) private var appState
    @State private var nonce: String?
    @State private var showingCloudSignIn = false
    @State private var confirmingDeleteAccount = false
    @State private var deleteBusy = false
    @State private var refreshCreditsBusy = false
    @State private var companionDevices: [CloudCompanionDeviceSummary] = []
    @State private var companionBusy = false
    @State private var togglingCompanionID: String?
    @State private var actionError: String?

    private var cloudStatus: CloudRuntimeStatus {
        CloudRuntimeStatus.shared
    }

    private var hasCloudProfile: Bool {
        appState.cloudProfile != nil
    }

    private var displayName: String? {
        if let name = cloudStatus.bootstrap?.user.name, !name.isEmpty {
            return name
        }
        if let name = session.account?.name, !name.isEmpty {
            return name
        }
        return nil
    }

    private var displayEmail: String? {
        if let email = cloudStatus.bootstrap?.user.email, !email.isEmpty {
            return email
        }
        if let email = session.account?.email, !email.isEmpty {
            return email
        }
        return nil
    }

    var body: some View {
        List {
            Section {
                if hasCloudProfile || session.account != nil {
                    LabeledContent(localized("platform_account_signed_in")) {
                        Text(verbatim: displayName ?? displayEmail ?? "XOPC Cloud")
                    }
                    if displayName != nil, let displayEmail {
                        Text(verbatim: displayEmail).foregroundStyle(.secondary)
                    }
                    if let cell = cloudStatus.bootstrap?.cell {
                        LabeledContent(localized("cloud_account_instance_status")) {
                            Text(localized(cell.lifecycle == "online" ? "cloud_instance_online" : "cloud_instance_standby"))
                                .foregroundStyle(cell.lifecycle == "online" ? .green : .secondary)
                        }
                    }
                    Button(localized("platform_account_sign_out"), role: .destructive) {
                        Task { await signOutAll() }
                    }
                    .disabled(session.busy || deleteBusy)
                } else if session.busy {
                    ProgressView()
                } else {
                    if PlatformAccountLink.supportsAppleSignIn {
                        SignInWithAppleButton(.signIn, onRequest: configure, onCompletion: complete)
                            .signInWithAppleButtonStyle(colorScheme == .dark ? .white : .black)
                            .frame(height: 46)
                            .disabled(nonce != nil)
                            .accessibilityIdentifier("platform-account-apple-sign-in")
                    }
                    Button {
                        showingCloudSignIn = true
                    } label: {
                        Label(localized("cloud_auth_sign_in_with_email"), systemImage: "envelope")
                    }
                    .accessibilityIdentifier("platform-account-email-sign-in")
                }
            } footer: {
                Text(verbatim: localized("platform_account_description"))
            }

            if hasCloudProfile {
                Section {
                    if let credits = cloudStatus.bootstrap?.credits {
                        LabeledContent(localized("cloud_credits_available")) {
                            Text(verbatim: "\(credits.availableFormatted) Credits")
                                .monospacedDigit()
                                .fontWeight(.semibold)
                        }
                        LabeledContent(localized("cloud_credits_monthly_granted")) {
                            Text(verbatim: "\(credits.grantedFormatted) Credits")
                                .monospacedDigit()
                                .foregroundStyle(.secondary)
                        }
                        LabeledContent(localized("cloud_credits_purchased")) {
                            Text(verbatim: "\(credits.purchasedFormatted) Credits")
                                .monospacedDigit()
                                .foregroundStyle(.secondary)
                        }
                    } else if refreshCreditsBusy {
                        ProgressView()
                    }
                    Button {
                        Task { await refreshCredits() }
                    } label: {
                        Label(localized("cloud_credits_refresh"), systemImage: "arrow.clockwise")
                    }
                    .disabled(refreshCreditsBusy)
                } header: {
                    Text(localized("cloud_credits_section_title"))
                } footer: {
                    Text(verbatim: localized("cloud_credits_section_footer"))
                }

                Section {
                    if companionBusy && companionDevices.isEmpty {
                        ProgressView()
                    } else if companionDevices.isEmpty {
                        Text(verbatim: isZhLocale
                            ? "暂无在线桌面伴侣。在电脑端登录 XOPC Cloud 后可自动桥接本地代码仓库与 Claude Code。"
                            : "No desktop companion online. Sign in on XOPC Desktop to bridge local repos & Claude Code.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(companionDevices) { device in
                            VStack(alignment: .leading, spacing: 6) {
                                HStack(spacing: 8) {
                                    Image(systemName: device.kind == "browser_extension" ? "globe" : "laptopcomputer")
                                        .foregroundStyle(.secondary)
                                    Text(verbatim: device.displayName)
                                        .font(.subheadline.weight(.medium))
                                    Spacer()
                                    Text(verbatim: companionStatusLabel(for: device))
                                        .font(.caption)
                                        .foregroundStyle(device.paused ? .orange : (device.screenLocked == true && device.unattendedMode != "locked_projects_only" ? .secondary : .green))
                                }
                                if let projects = device.projects, !projects.isEmpty {
                                    Text(verbatim: projects.map { p in
                                        if let branch = p.gitBranch, !branch.isEmpty {
                                            return "\(p.label) (\(branch))"
                                        }
                                        return p.label
                                    }.joined(separator: " · "))
                                        .font(.caption)
                                        .foregroundStyle(.secondary)
                                        .lineLimit(2)
                                }
                                if let agents = device.codingAgents, !agents.isEmpty {
                                    Text(verbatim: (isZhLocale ? "本地编码代理：" : "Local agents: ") + agents.joined(separator: ", "))
                                        .font(.caption2)
                                        .foregroundStyle(.secondary)
                                }
                                if device.kind == "desktop" {
                                    Button {
                                        Task { await toggleCompanionPause(device) }
                                    } label: {
                                        Label(
                                            device.paused
                                                ? (isZhLocale ? "远程恢复桥接" : "Resume bridge")
                                                : (isZhLocale ? "远程暂停（Kill Switch）" : "Pause bridge (Kill Switch)"),
                                            systemImage: device.paused ? "play.circle" : "pause.circle"
                                        )
                                        .font(.caption.weight(.medium))
                                    }
                                    .disabled(togglingCompanionID == device.deviceId)
                                }
                            }
                            .padding(.vertical, 2)
                        }
                    }
                    Button {
                        Task { await refreshCompanions() }
                    } label: {
                        Label(isZhLocale ? "刷新本机伴侣状态" : "Refresh local companions", systemImage: "arrow.clockwise")
                    }
                    .disabled(companionBusy)
                } header: {
                    Text(verbatim: isZhLocale ? "本机伴侣（Hybrid Bridge）" : "Local Companion (Hybrid Bridge)")
                }

                Section {
                    Button(role: .destructive) {
                        confirmingDeleteAccount = true
                    } label: {
                        HStack {
                            Label(localized("cloud_account_delete_button"), systemImage: "trash")
                            if deleteBusy {
                                Spacer()
                                ProgressView().controlSize(.small)
                            }
                        }
                    }
                    .disabled(deleteBusy || session.busy)
                    .accessibilityIdentifier("platform-account-delete-button")
                } footer: {
                    Text(verbatim: localized("cloud_account_delete_footer"))
                }
            }

            if let errorMessage = actionError ?? session.errorKey.map(localized) {
                Section {
                    Text(verbatim: errorMessage)
                        .foregroundStyle(Color.red)
                        .accessibilityIdentifier("platform-account-error")
                }
            }
        }
        .mobilePageTitle(Text(verbatim: localized("platform_account_title")))
        .task {
            if PlatformAccountLink.supportsAppleSignIn {
                await session.restore()
            }
            if hasCloudProfile {
                await refreshCredits()
                await refreshCompanions()
            }
        }
        .sheet(isPresented: $showingCloudSignIn) {
            CloudAuthEntryView(appState: appState, canCancel: true, showSelfHostedOption: false)
                .mobileSheetPreset(.large)
        }
        .confirmationDialog(
            localized("cloud_account_delete_confirm_title"),
            isPresented: $confirmingDeleteAccount,
            titleVisibility: .visible
        ) {
            Button(localized("cloud_account_delete_confirm_action"), role: .destructive) {
                Task { await performDeleteAccount() }
            }
            Button(localized("取消"), role: .cancel) {}
        } message: {
            Text(localized("cloud_account_delete_confirm_message"))
        }
        .interactiveDismissDisabled(session.busy || deleteBusy || nonce != nil)
    }

    private var isZhLocale: Bool {
        locale.identifier.lowercased().hasPrefix("zh")
    }

    private func companionStatusLabel(for device: CloudCompanionDeviceSummary) -> String {
        if device.paused {
            return isZhLocale ? "已暂停" : "Paused"
        }
        if device.screenLocked == true, device.unattendedMode != "locked_projects_only" {
            return isZhLocale ? "锁屏拦截" : "Locked"
        }
        if let active = device.activeToolLabel, !active.isEmpty {
            return isZhLocale ? "执行中" : "Running"
        }
        return isZhLocale ? "在线" : "Online"
    }

    private func refreshCompanions() async {
        guard !companionBusy, let profile = appState.cloudProfile else { return }
        companionBusy = true
        defer { companionBusy = false }
        do {
            let config = try await appState.refreshCloudProfile(id: profile.id, force: false)
            companionDevices = try await CloudAuthClient(baseURL: config.baseURL).fetchCompanionDevices(accessToken: config.token)
        } catch {
            // Non-fatal: keep previous snapshot
        }
    }

    private func toggleCompanionPause(_ device: CloudCompanionDeviceSummary) async {
        guard togglingCompanionID == nil, let profile = appState.cloudProfile else { return }
        togglingCompanionID = device.deviceId
        defer { togglingCompanionID = nil }
        do {
            let config = try await appState.refreshCloudProfile(id: profile.id, force: false)
            try await CloudAuthClient(baseURL: config.baseURL).setCompanionPaused(
                accessToken: config.token,
                deviceId: device.deviceId,
                paused: !device.paused
            )
            await refreshCompanions()
        } catch {
            actionError = error.localizedDescription
        }
    }

    private func refreshCredits() async {
        guard !refreshCreditsBusy else { return }
        refreshCreditsBusy = true
        defer { refreshCreditsBusy = false }
        _ = await appState.refreshCloudBootstrap()
    }

    private func signOutAll() async {
        actionError = nil
        await appState.signOutCloudProfile()
        if session.account != nil {
            await session.signOut()
        }
    }

    private func performDeleteAccount() async {
        guard !deleteBusy else { return }
        deleteBusy = true
        actionError = nil
        defer { deleteBusy = false }
        do {
            try await appState.deleteCloudAccount()
            await session.clearLocalSession()
        } catch {
            actionError = error.localizedDescription
        }
    }

    private func localized(_ key: String) -> String {
        AppLocalization.string(key, locale: locale)
    }

    private func configure(_ request: ASAuthorizationAppleIDRequest) {
        let nonce = UUID().uuidString + UUID().uuidString
        self.nonce = nonce
        session.errorKey = nil
        actionError = nil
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
            Task {
                do {
                    let tokens = try await session.signInAndExchangeForCloud(
                        with: .init(token: token, nonce: pendingNonce, user: user),
                        deviceName: CloudAuthClient.currentDeviceName()
                    )
                    try appState.activateCloudSession(tokens: tokens)
                } catch {
                    actionError = error.localizedDescription
                }
            }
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
    private let cloudClient = CloudAuthClient()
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

    func signInAndExchangeForCloud(
        with identity: PlatformAuthClient.AppleIdentity,
        deviceName: String?
    ) async throws -> CloudMobileTokenResponse {
        guard !busy else { throw CloudAuthError.invalidResponse }
        busy = true
        errorKey = nil
        defer { busy = false }
        do {
            let cookie = try await client.signIn(with: identity)
            let verifiedSession = try await client.session(cookie: cookie)
            let effectiveCookie = verifiedSession?.cookie ?? cookie
            try tokenStore.save(effectiveCookie, account: cookieAccount)
            account = verifiedSession?.account
            let tokens = try await cloudClient.exchangeSessionCookie(effectiveCookie, deviceName: deviceName)
            logger.notice("Apple sign-in exchanged for XOPC Cloud mobile tokens")
            return tokens
        } catch PlatformAuthClient.Failure.rateLimited {
            errorKey = "platform_account_rate_limited"
            throw CloudAuthError.rateLimited
        } catch let cloudError as CloudAuthError {
            throw cloudError
        } catch {
            errorKey = "platform_account_sign_in_failed"
            throw CloudAuthError.server(AppLocalization.resolve("platform_account_sign_in_failed"))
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

    func clearLocalSession() async {
        try? tokenStore.save("", account: cookieAccount)
        account = nil
        errorKey = nil
    }
}
