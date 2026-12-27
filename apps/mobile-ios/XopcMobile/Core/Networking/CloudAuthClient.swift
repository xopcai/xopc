import Foundation
#if canImport(UIKit)
    import UIKit
#endif

enum CloudSocialProvider: String, Codable, Equatable, Hashable, CaseIterable, Sendable, Identifiable {
    case apple
    case google
    case github
    case oidc

    var id: String { rawValue }
}

struct CloudAuthProvidersResponse: Decodable, Equatable, Sendable {
    let ok: Bool?
    let emailOtp: Bool?
    let passkey: Bool?
    let providers: [String]
    let accessMode: String?

    var socialProviders: [CloudSocialProvider] {
        providers.compactMap { CloudSocialProvider(rawValue: $0.lowercased()) }
    }
}

struct CloudUserSummary: Codable, Equatable, Sendable {
    let id: String
    let email: String?
    let name: String?
}

struct CloudTenantSummary: Codable, Equatable, Sendable {
    let organizationId: String
    let workspaceId: String
    let principalId: String
    let roles: [String]?
}

struct CloudMobileTokenResponse: Decodable, Equatable, Sendable {
    let ok: Bool
    let accessToken: String
    let refreshToken: String
    let tokenType: String
    let expiresIn: Int
    let refreshExpiresAt: Int64
    let grantId: String
    let baseUrl: String
    let user: CloudUserSummary?
    let tenant: CloudTenantSummary?

    var resolvedBaseURL: URL {
        URL(string: baseUrl) ?? CloudAuthClient.defaultBaseURL
    }

    var accessTokenExpiresAt: Date {
        Date().addingTimeInterval(TimeInterval(max(60, expiresIn)))
    }
}

struct CloudExpiringCreditLot: Codable, Equatable, Sendable {
    let creditMicro: String
    let expiresAt: Int64
}

struct CloudCreditsSummary: Codable, Equatable, Sendable {
    let availableCreditMicro: String
    let reservedCreditMicro: String
    let grantedCreditMicro: String?
    let purchasedCreditMicro: String?
    let minWakeCreditMicro: String?
    let monthlyFreeCreditMicro: String?
    let expiring: [CloudExpiringCreditLot]?
    let isPaid: Bool?

    static let microPerCredit: Double = 10_000.0
    private static let posixLocale = Locale(identifier: "en_US_POSIX")

    static func formatCredits(microString: String?) -> String {
        guard let microString,
              let micro = Int64(microString.trimmingCharacters(in: .whitespacesAndNewlines))
        else { return "0.00" }
        let credits = Double(micro) / Self.microPerCredit
        return String(format: "%.2f", locale: Self.posixLocale, max(0, credits))
    }

    var availableFormatted: String {
        Self.formatCredits(microString: availableCreditMicro)
    }

    var grantedFormatted: String {
        Self.formatCredits(microString: grantedCreditMicro)
    }

    var purchasedFormatted: String {
        Self.formatCredits(microString: purchasedCreditMicro)
    }

    var monthlyFreeFormatted: String {
        Self.formatCredits(microString: monthlyFreeCreditMicro)
    }

    var isDepleted: Bool {
        let available = Int64(availableCreditMicro) ?? 0
        let minWake = Int64(minWakeCreditMicro ?? "0") ?? 0
        return available < max(1, minWake)
    }
}

struct CloudCellSummary: Codable, Equatable, Sendable {
    let endpointId: String
    let lifecycle: String
    let activeGeneration: Int
    let onlineSince: Int64?
    let hibernatedAt: Int64?
    let nextWakeAtMs: Int64?
    let wakeRequired: Bool
}

struct CloudAccessSummary: Codable, Equatable, Sendable {
    let allowed: Bool
    let mode: String?
    let status: String
    let source: String?
    let waitlistStatus: String?
    let reason: String?
}

struct CloudCompanionProjectSummary: Decodable, Equatable, Sendable, Identifiable {
    let id: String
    let label: String
    let tier: String
    let gitBranch: String?
    let allowCodingAgent: Bool?
}

struct CloudCompanionDeviceSummary: Decodable, Equatable, Sendable, Identifiable {
    let deviceId: String
    let kind: String
    let displayName: String
    let platform: String
    let paused: Bool
    let screenLocked: Bool?
    let unattendedMode: String?
    let activeToolLabel: String?
    let chromeConnected: Bool?
    let projects: [CloudCompanionProjectSummary]?
    let codingAgents: [String]?

    var id: String { deviceId }
}

struct CloudCompanionDevicesResponse: Decodable, Equatable, Sendable {
    let ok: Bool
    let online: [CloudCompanionDeviceSummary]
}

struct CloudBootstrapPayload: Decodable, Equatable, Sendable {
    let ok: Bool
    let user: CloudUserSummary
    let tenant: CloudTenantSummary
    let access: CloudAccessSummary?
    let credits: CloudCreditsSummary
    let cell: CloudCellSummary
    let consoleUrl: String?
}

enum CloudAuthError: LocalizedError, Equatable, Sendable {
    case invalidResponse
    case rateLimited
    case invalidOTP(String?)
    case unauthorized(String?)
    case server(String)
    case transport
    case socialUnsupported(String)

    var errorDescription: String? {
        switch self {
        case .invalidResponse:
            AppLocalization.resolve("cloud_auth_error_unexpected")
        case .rateLimited:
            AppLocalization.resolve("platform_account_rate_limited")
        case let .invalidOTP(message):
            message ?? AppLocalization.resolve("cloud_auth_error_invalid_otp")
        case let .unauthorized(message):
            message ?? AppLocalization.resolve("cloud_auth_error_session_expired")
        case let .server(message):
            message
        case .transport:
            AppLocalization.resolve("cloud_auth_error_network")
        case let .socialUnsupported(message):
            message
        }
    }
}

struct CloudAuthClient: Sendable {
    static let defaultBaseURL = URL(string: "https://app.xopc.ai")!
    static let clientKindHeader = "x-xopc-client-kind"
    static let clientKindValue = "ios"

    let baseURL: URL
    let session: URLSession

    init(baseURL: URL = defaultBaseURL, session: URLSession = .shared) {
        self.baseURL = baseURL
        self.session = session
    }

    @MainActor
    static func currentDeviceName() -> String {
        #if canImport(UIKit)
            let name = UIDevice.current.name.trimmingCharacters(in: .whitespacesAndNewlines)
            return name.isEmpty ? "iPhone" : String(name.prefix(120))
        #else
            return "iOS"
        #endif
    }

    func fetchAuthProviders() async -> CloudAuthProvidersResponse? {
        var request = makeJSONRequest(path: "/api/cloud/auth/providers", method: "GET", body: nil)
        request.timeoutInterval = 8
        guard let (data, response) = try? await perform(request),
              (200 ..< 300).contains(response.statusCode)
        else {
            return nil
        }
        return try? JSONDecoder().decode(CloudAuthProvidersResponse.self, from: data)
    }

    func startSocialSignInURL(
        provider: CloudSocialProvider,
        redirectURI: String = "xopc://auth/callback"
    ) async throws -> URL {
        struct SocialStartRequest: Encodable {
            let provider: String
            let callbackURL: String
        }
        struct SocialStartResponse: Decodable {
            let url: String?
        }

        var callbackComponents = URLComponents(
            url: baseURL.appending(path: "/api/cloud/mobile/auth/social-callback"),
            resolvingAgainstBaseURL: false
        )
        callbackComponents?.queryItems = [
            URLQueryItem(name: "clientKind", value: Self.clientKindValue),
            URLQueryItem(name: "redirectUri", value: redirectURI)
        ]
        let callbackURL = callbackComponents?.url?.absoluteString ?? redirectURI
        let body = try JSONEncoder().encode(SocialStartRequest(provider: provider.rawValue, callbackURL: callbackURL))
        var request = makeJSONRequest(path: "/api/auth/sign-in/social", method: "POST", body: body)
        request.setValue(baseURL.absoluteString, forHTTPHeaderField: "Origin")
        let (data, response) = try await perform(request)
        guard (200 ..< 300).contains(response.statusCode) else {
            if response.statusCode == 404 || response.statusCode == 400 {
                throw CloudAuthError.socialUnsupported(AppLocalization.resolve("cloud_auth_social_unavailable"))
            }
            throw mapError(statusCode: response.statusCode, data: data)
        }
        let parsed = try decode(SocialStartResponse.self, from: data)
        guard let rawURL = parsed.url, let targetURL = URL(string: rawURL) else {
            throw CloudAuthError.socialUnsupported(AppLocalization.resolve("cloud_auth_social_unavailable"))
        }
        return targetURL
    }

    func completeSocialSignIn(
        provider: CloudSocialProvider,
        callbackURL: URL,
        deviceName: String? = nil
    ) async throws -> CloudMobileTokenResponse {
        let items = URLComponents(url: callbackURL, resolvingAgainstBaseURL: false)?.queryItems ?? []
        let query = Dictionary(items.compactMap { item in
            item.value.map { (item.name, $0) }
        }, uniquingKeysWith: { _, latest in latest })

        if let errorText = query["error_description"] ?? query["error"], !errorText.isEmpty {
            throw CloudAuthError.server(errorText)
        }
        if let accessToken = query["accessToken"] ?? query["access_token"],
           let refreshToken = query["refreshToken"] ?? query["refresh_token"],
           !accessToken.isEmpty,
           !refreshToken.isEmpty
        {
            let expiresIn = Int(query["expiresIn"] ?? query["expires_in"] ?? "") ?? 3600
            let refreshExpiresAt = Int64(query["refreshExpiresAt"] ?? query["refresh_expires_at"] ?? "")
                ?? Int64(Date().addingTimeInterval(30 * 86400).timeIntervalSince1970 * 1000)
            let resolvedBase = query["baseUrl"] ?? query["base_url"] ?? baseURL.absoluteString
            return CloudMobileTokenResponse(
                ok: true,
                accessToken: accessToken,
                refreshToken: refreshToken,
                tokenType: "Bearer",
                expiresIn: expiresIn,
                refreshExpiresAt: refreshExpiresAt,
                grantId: query["grantId"] ?? UUID().uuidString,
                baseUrl: resolvedBase,
                user: nil,
                tenant: nil
            )
        }
        if let sessionToken = query["sessionToken"] ?? query["session_token"] ?? query["cookie"],
           !sessionToken.isEmpty
        {
            let cookieHeader = sessionToken.contains("=")
                ? sessionToken
                : "__Secure-xopc.session_token=\(sessionToken)"
            return try await exchangeSessionCookie(cookieHeader, deviceName: deviceName)
        }
        if let code = query["code"], !code.isEmpty {
            struct ExchangePayload: Encodable {
                let provider: String
                let code: String
                let clientKind: String
                let deviceName: String?
            }
            let body = try JSONEncoder().encode(ExchangePayload(
                provider: provider.rawValue,
                code: code,
                clientKind: Self.clientKindValue,
                deviceName: deviceName
            ))
            let request = makeJSONRequest(path: "/api/cloud/mobile/auth/oauth-exchange", method: "POST", body: body)
            let (data, response) = try await perform(request)
            guard (200 ..< 300).contains(response.statusCode) else {
                throw mapError(statusCode: response.statusCode, data: data)
            }
            return try decode(CloudMobileTokenResponse.self, from: data)
        }
        throw CloudAuthError.invalidResponse
    }

    func sendEmailOTP(email: String) async throws {
        struct Payload: Encodable {
            let email: String
            let type: String
        }
        let body = try JSONEncoder().encode(Payload(email: email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), type: "sign-in"))
        let request = makeJSONRequest(path: "/api/auth/email-otp/send-verification-otp", method: "POST", body: body)
        let (data, response) = try await perform(request)
        guard (200 ..< 300).contains(response.statusCode) else {
            throw mapError(statusCode: response.statusCode, data: data)
        }
    }

    func signInWithEmailOTP(email: String, otp: String, deviceName: String? = nil) async throws -> CloudMobileTokenResponse {
        struct Payload: Encodable {
            let email: String
            let otp: String
            let clientKind: String
            let deviceName: String?
        }
        let body = try JSONEncoder().encode(Payload(
            email: email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
            otp: otp.trimmingCharacters(in: .whitespacesAndNewlines),
            clientKind: Self.clientKindValue,
            deviceName: deviceName
        ))
        let request = makeJSONRequest(path: "/api/cloud/mobile/auth/email-otp", method: "POST", body: body)
        let (data, response) = try await perform(request)
        guard (200 ..< 300).contains(response.statusCode) else {
            throw mapError(statusCode: response.statusCode, data: data, isOTPVerify: true)
        }
        return try decode(CloudMobileTokenResponse.self, from: data)
    }

    func exchangeSessionCookie(_ cookie: String, deviceName: String? = nil) async throws -> CloudMobileTokenResponse {
        struct Payload: Encodable {
            let clientKind: String
            let deviceName: String?
        }
        let body = try JSONEncoder().encode(Payload(clientKind: Self.clientKindValue, deviceName: deviceName))
        var request = makeJSONRequest(path: "/api/cloud/mobile/auth/session-token", method: "POST", body: body)
        request.setValue(cookie, forHTTPHeaderField: "Cookie")
        let (data, response) = try await perform(request)
        guard (200 ..< 300).contains(response.statusCode) else {
            throw mapError(statusCode: response.statusCode, data: data)
        }
        return try decode(CloudMobileTokenResponse.self, from: data)
    }

    func refresh(refreshToken: String) async throws -> CloudMobileTokenResponse {
        struct Payload: Encodable {
            let refreshToken: String
        }
        let body = try JSONEncoder().encode(Payload(refreshToken: refreshToken))
        let request = makeJSONRequest(path: "/api/cloud/mobile/auth/refresh", method: "POST", body: body)
        let (data, response) = try await perform(request)
        guard (200 ..< 300).contains(response.statusCode) else {
            throw mapError(statusCode: response.statusCode, data: data)
        }
        return try decode(CloudMobileTokenResponse.self, from: data)
    }

    func logout(accessToken: String?, refreshToken: String?) async throws {
        struct Payload: Encodable {
            let refreshToken: String?
        }
        let body = try JSONEncoder().encode(Payload(refreshToken: refreshToken))
        var request = makeJSONRequest(path: "/api/cloud/mobile/auth/logout", method: "POST", body: body)
        if let accessToken, !accessToken.isEmpty {
            request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        }
        let (data, response) = try await perform(request)
        guard (200 ..< 300).contains(response.statusCode) else {
            throw mapError(statusCode: response.statusCode, data: data)
        }
    }

    func bootstrap(accessToken: String) async throws -> CloudBootstrapPayload {
        var request = makeJSONRequest(path: "/api/cloud/bootstrap", method: "GET", body: nil)
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await perform(request)
        guard (200 ..< 300).contains(response.statusCode) else {
            throw mapError(statusCode: response.statusCode, data: data)
        }
        return try decode(CloudBootstrapPayload.self, from: data)
    }

    func prewarm(accessToken: String, wait: Bool = false) async throws {
        var components = URLComponents(url: baseURL.appending(path: "/api/cloud/prewarm"), resolvingAgainstBaseURL: false)
        components?.queryItems = [URLQueryItem(name: "wait", value: wait ? "true" : "false")]
        guard let url = components?.url else { throw CloudAuthError.invalidResponse }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = wait ? 40 : 10
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(Self.clientKindValue, forHTTPHeaderField: Self.clientKindHeader)
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await perform(request)
        guard (200 ..< 300).contains(response.statusCode) || response.statusCode == 202 else {
            throw mapError(statusCode: response.statusCode, data: data)
        }
    }

    func fetchCompanionDevices(accessToken: String) async throws -> [CloudCompanionDeviceSummary] {
        var request = makeJSONRequest(path: "/api/cloud/companion/devices", method: "GET", body: nil)
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await perform(request)
        guard (200 ..< 300).contains(response.statusCode) else {
            throw mapError(statusCode: response.statusCode, data: data)
        }
        return try decode(CloudCompanionDevicesResponse.self, from: data).online
    }

    func setCompanionPaused(accessToken: String, deviceId: String, paused: Bool) async throws {
        struct Payload: Encodable {
            let paused: Bool
        }
        let encodedId = deviceId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? deviceId
        let body = try JSONEncoder().encode(Payload(paused: paused))
        var request = makeJSONRequest(path: "/api/cloud/companion/devices/\(encodedId)/pause", method: "POST", body: body)
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await perform(request)
        guard (200 ..< 300).contains(response.statusCode) else {
            throw mapError(statusCode: response.statusCode, data: data)
        }
    }

    func deleteAccount(accessToken: String) async throws {
        struct Payload: Encodable {
            let confirm: String
        }
        let body = try JSONEncoder().encode(Payload(confirm: "DELETE"))
        var request = makeJSONRequest(path: "/api/cloud/account/delete", method: "POST", body: body)
        request.timeoutInterval = 30
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await perform(request)
        guard (200 ..< 300).contains(response.statusCode) else {
            throw mapError(statusCode: response.statusCode, data: data)
        }
    }

    func redeemInviteCode(accessToken: String, code: String) async throws {
        struct Payload: Encodable {
            let code: String
        }
        let trimmed = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            throw CloudAuthError.server("Invite code is required")
        }
        let body = try JSONEncoder().encode(Payload(code: trimmed))
        var request = makeJSONRequest(path: "/api/cloud/access/redeem", method: "POST", body: body)
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await perform(request)
        guard (200 ..< 300).contains(response.statusCode) else {
            throw mapError(statusCode: response.statusCode, data: data)
        }
    }

    func joinWaitlist(accessToken: String, note: String? = nil) async throws {
        struct Payload: Encodable {
            let note: String?
        }
        let cleanNote = note?.trimmingCharacters(in: .whitespacesAndNewlines)
        let body = try JSONEncoder().encode(Payload(note: cleanNote?.isEmpty == false ? cleanNote : nil))
        var request = makeJSONRequest(path: "/api/cloud/access/waitlist", method: "POST", body: body)
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await perform(request)
        guard (200 ..< 300).contains(response.statusCode) else {
            throw mapError(statusCode: response.statusCode, data: data)
        }
    }

    private func makeJSONRequest(path: String, method: String, body: Data?) -> URLRequest {
        var request = URLRequest(url: baseURL.appending(path: path))
        request.httpMethod = method
        request.httpBody = body
        request.timeoutInterval = 20
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(Self.clientKindValue, forHTTPHeaderField: Self.clientKindHeader)
        request.setValue(Locale.preferredLanguages.first, forHTTPHeaderField: "Accept-Language")
        if body != nil {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return request
    }

    private func perform(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: request)
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw CloudAuthError.transport
        }
        guard let http = response as? HTTPURLResponse else {
            throw CloudAuthError.invalidResponse
        }
        return (data, http)
    }

    private func decode<T: Decodable>(_ type: T.Type, from data: Data) throws -> T {
        do {
            return try JSONDecoder().decode(type, from: data)
        } catch {
            throw CloudAuthError.invalidResponse
        }
    }

    private func mapError(statusCode: Int, data: Data, isOTPVerify: Bool = false) -> CloudAuthError {
        if statusCode == 429 {
            return .rateLimited
        }
        let parsed = (try? JSONDecoder().decode(GatewayEnvelope<IgnoredCloudResponse>.self, from: data))?.error
            ?? (try? JSONDecoder().decode(GatewayErrorPayload.self, from: data))
        let message = parsed?.message?.trimmingCharacters(in: .whitespacesAndNewlines)
        let nonEmptyMessage = message?.isEmpty == false ? message : nil
        if isOTPVerify, statusCode == 400 || statusCode == 401 {
            return .invalidOTP(nonEmptyMessage)
        }
        if statusCode == 401 {
            return .unauthorized(nonEmptyMessage)
        }
        if let nonEmptyMessage {
            return .server(nonEmptyMessage)
        }
        return .invalidResponse
    }
}

private struct IgnoredCloudResponse: Decodable {}
