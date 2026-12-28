import Foundation
#if canImport(UIKit)
    import UIKit
#endif

enum XopcClientMetadata {
    static let kindHeader = "X-Xopc-Client-Kind"
    static let versionHeader = "X-Xopc-Client-Version"
    static let buildHeader = "X-Xopc-Client-Build"
    static let platformHeader = "X-Xopc-Client-Platform"
    static let kind = "ios"
    static let platform = "ios"

    static let version: String = {
        let raw = (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return isValidSemver(raw) ? raw : "0.0.0"
    }()

    static let build: String? = {
        let raw = (Bundle.main.infoDictionary?["CFBundleVersion"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !raw.isEmpty, raw.count <= 32,
              raw.range(of: "^[0-9A-Za-z._-]+$", options: .regularExpression) != nil
        else { return nil }
        return raw
    }()

    static let userAgent: String = {
        let osVersion = ProcessInfo.processInfo.operatingSystemVersion
        let osVer = "\(osVersion.majorVersion).\(osVersion.minorVersion).\(osVersion.patchVersion)"
        var parts = [platform, osVer]
        if let build {
            parts.append("build/\(build)")
        }
        return "xopc-\(kind)/\(version) (\(parts.joined(separator: "; ")))"
    }()

    static func apply(to request: inout URLRequest) {
        request.setValue(kind, forHTTPHeaderField: kindHeader)
        request.setValue(version, forHTTPHeaderField: versionHeader)
        request.setValue(platform, forHTTPHeaderField: platformHeader)
        if let build {
            request.setValue(build, forHTTPHeaderField: buildHeader)
        }
        request.setValue(userAgent, forHTTPHeaderField: "User-Agent")
    }

    private static func isValidSemver(_ value: String) -> Bool {
        value.count >= 5 && value.count <= 64 && value.range(
            of: "^(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)(?:-[0-9A-Za-z.-]+)?(?:\\+[0-9A-Za-z.-]+)?$",
            options: .regularExpression
        ) != nil
    }
}

struct CloudAuthClient: Sendable {
    static let defaultBaseURL = URL(string: "https://app.xopc.ai")!
    static let clientKindValue = XopcClientMetadata.kind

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
}

extension CloudAuthClient {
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
            return try await exchangeOAuthCode(code, provider: provider, deviceName: deviceName)
        }
        throw CloudAuthError.invalidResponse
    }

    private func exchangeOAuthCode(_ code: String, provider: CloudSocialProvider, deviceName: String?) async throws -> CloudMobileTokenResponse {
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
}

extension CloudAuthClient {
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
        XopcClientMetadata.apply(to: &request)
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
        XopcClientMetadata.apply(to: &request)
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
