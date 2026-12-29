import Foundation
import Testing
@testable import XopcMobile

@Suite(.serialized)
struct CloudAuthTests {
    @Test func legacyGatewayProfileDecodesAsSelfHostedAndCloudRoundTrips() throws {
        let legacyJSON = Data("""
        {"id":"legacy-1","name":"Mac Studio","baseURL":"https://mac.example.invalid"}
        """.utf8)
        let decodedLegacy = try JSONDecoder().decode(GatewayProfile.self, from: legacyJSON)
        #expect(decodedLegacy.id == "legacy-1")
        #expect(decodedLegacy.kind == .selfHosted)
        #expect(!decodedLegacy.isCloud)

        let cloudProfile = GatewayProfile(
            id: "cloud-1",
            name: "XOPC Cloud",
            baseURL: CloudAuthClient.defaultBaseURL,
            kind: .cloud
        )
        let encodedCloud = try JSONEncoder().encode(cloudProfile)
        let decodedCloud = try JSONDecoder().decode(GatewayProfile.self, from: encodedCloud)
        #expect(decodedCloud == cloudProfile)
        #expect(decodedCloud.kind == .cloud)
        #expect(decodedCloud.isCloud)
    }

    @MainActor
    @Test func configurationStorePersistsDualProfilesAndCleansCloudRefreshToken() throws {
        let suiteName = "ai.xopc.tests.cloud-store.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let store = GatewayConfigurationStore(defaults: defaults, tokenStore: CloudTestTokenStore())
        let selfHosted = try store.saveProfile(
            name: "Office Mac",
            configuration: GatewayConfiguration(
                baseURL: #require(URL(string: "https://office.example.invalid")),
                token: "xopc_at_selfhosted"
            )
        )
        let cloud = try store.saveCloudProfile(
            name: "XOPC Cloud",
            baseURL: CloudAuthClient.defaultBaseURL,
            accessToken: "cloud-access-1",
            refreshToken: "cloud-refresh-1"
        )

        #expect(store.loadProfiles().count == 2)
        #expect(store.configuration(profileID: selfHosted.id)?.isCloud == false)
        #expect(store.configuration(profileID: cloud.id)?.isCloud == true)
        #expect(store.cloudRefreshToken(profileID: cloud.id) == "cloud-refresh-1")

        #expect(try store.activateProfile(id: cloud.id).isCloud)
        try store.removeProfile(id: cloud.id)
        #expect(store.cloudRefreshToken(profileID: cloud.id) == nil)
        #expect(store.loadProfiles().map(\.id) == [selfHosted.id])
    }

    @Test func cloudAuthClientSendsAndVerifiesEmailOTP() async throws {
        let client = try CloudAuthClient(baseURL: #require(URL(string: "https://cloud.test.invalid")), session: makeMockSession())
        var seenPaths: [String] = []
        CloudMockURLProtocol.handler = { request in
            let path = request.url?.path ?? ""
            seenPaths.append(path)
            #expect(request.value(forHTTPHeaderField: "X-Xopc-Client-Kind") == "ios")
            #expect(request.value(forHTTPHeaderField: "X-Xopc-Client-Platform") == "ios")
            #expect(request.value(forHTTPHeaderField: "X-Xopc-Client-Version")?.isEmpty == false)
            if path == "/api/auth/email-otp/send-verification-otp" {
                let body = try #require(requestBodyData(request))
                let json = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
                #expect(json["email"] as? String == "user@example.com")
                #expect(json["type"] as? String == "sign-in")
                return (httpResponse(request.url!, status: 200), Data("{\"success\":true}".utf8))
            }
            return (httpResponse(request.url!, status: 200), Data(Self.sampleTokenJSON.utf8))
        }
        defer { CloudMockURLProtocol.handler = nil }

        try await client.sendEmailOTP(email: "User@Example.com ")
        let tokens = try await client.signInWithEmailOTP(email: "user@example.com", otp: "123456", deviceName: "Test iPhone")
        #expect(tokens.accessToken == "cm_access_123")
        #expect(tokens.refreshToken == "cm_refresh_456")
        #expect(seenPaths == ["/api/auth/email-otp/send-verification-otp", "/api/cloud/mobile/auth/email-otp"])
    }

    @Test func cloudAuthClientFetchesBootstrapAndDeletesAccount() async throws {
        let client = try CloudAuthClient(baseURL: #require(URL(string: "https://cloud.test.invalid")), session: makeMockSession())
        var seenPaths: [String] = []
        CloudMockURLProtocol.handler = { request in
            let path = request.url?.path ?? ""
            seenPaths.append(path)
            #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer cm_access_123")
            if path == "/api/cloud/bootstrap" {
                return (httpResponse(request.url!, status: 200), Data(Self.sampleBootstrapJSON.utf8))
            }
            let body = try #require(requestBodyData(request))
            let json = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
            #expect(json["confirm"] as? String == "DELETE")
            return (httpResponse(request.url!, status: 200), Data("{\"ok\":true,\"deleted\":true}".utf8))
        }
        defer { CloudMockURLProtocol.handler = nil }

        let bootstrap = try await client.bootstrap(accessToken: "cm_access_123")
        #expect(bootstrap.credits.availableFormatted == "250.00")
        #expect(bootstrap.credits.grantedFormatted == "200.00")
        #expect(bootstrap.credits.purchasedFormatted == "50.00")
        #expect(CloudCreditsSummary.formatCredits(microString: "7010000") == "701.00")
        #expect(CloudCreditsSummary.formatCredits(microString: " 84320 ") == "8.43")
        #expect(CloudCreditsSummary.formatCredits(microString: "5000") == "0.50")
        #expect(CloudCreditsSummary.formatCredits(microString: "0") == "0.00")
        #expect(CloudCreditsSummary.formatCredits(microString: "-100") == "0.00")
        #expect(CloudCreditsSummary.formatCredits(microString: nil) == "0.00")
        #expect(!bootstrap.credits.isDepleted)
        #expect(bootstrap.cell.wakeRequired)

        try await client.deleteAccount(accessToken: "cm_access_123")
        #expect(seenPaths == ["/api/cloud/bootstrap", "/api/cloud/account/delete"])
    }

    @Test func gatewayClientRefreshesOn401AndRetriesCloudWaking503() async throws {
        let client = makeCloudGatewayClient()
        GatewayClient.cloudWakeRetryDelayOverride = 0.005
        defer {
            GatewayClient.cloudWakeRetryDelayOverride = nil
            CloudMockURLProtocol.handler = nil
        }
        await MainActor.run {
            CloudRuntimeStatus.shared.reset()
            CloudRuntimeStatus.shared.registerTokenRefreshHandler { $0 == "cloud-profile-1" ? "fresh-token" : nil }
        }

        var attempt = 0
        CloudMockURLProtocol.handler = { request in
            attempt += 1
            #expect(request.value(forHTTPHeaderField: "X-Xopc-Client-Kind") == "ios")
            #expect(request.value(forHTTPHeaderField: "X-Xopc-Client-Platform") == "ios")
            #expect(request.value(forHTTPHeaderField: "X-Xopc-Client-Version")?.isEmpty == false)
            #expect(request.value(forHTTPHeaderField: "X-Xopc-Proof") == nil)
            if attempt == 1 {
                #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer expired-token")
                return (httpResponse(request.url!, status: 401), Data("{\"ok\":false,\"error\":{\"code\":\"unauthorized\"}}".utf8))
            }
            if attempt == 2 {
                #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer fresh-token")
                return (
                    httpResponse(request.url!, status: 503, headers: ["Retry-After": "1"]),
                    Data("{\"ok\":false,\"error\":{\"code\":\"instance_waking\",\"message\":\"Waking\"}}".utf8)
                )
            }
            return (httpResponse(request.url!, status: 200), Data("{\"ok\":true,\"payload\":{\"defaultId\":\"main\",\"agents\":[]}}".utf8))
        }

        let catalog = try await client.fetchAgents()
        #expect(catalog.defaultId == "main")
        #expect(attempt == 3)
        let isWaking = await MainActor.run { CloudRuntimeStatus.shared.isWaking }
        #expect(!isWaking)
    }

    @Test func gatewayClientSurfacesCloud402WithoutRetrying() async throws {
        let client = makeCloudGatewayClient()
        defer { CloudMockURLProtocol.handler = nil }
        await MainActor.run { CloudRuntimeStatus.shared.reset() }

        var attempts = 0
        CloudMockURLProtocol.handler = { request in
            attempts += 1
            return (
                httpResponse(request.url!, status: 402),
                Data("{\"ok\":false,\"error\":{\"code\":\"insufficient_credits\",\"message\":\"Credits depleted\"}}".utf8)
            )
        }

        do {
            _ = try await client.fetchAgents()
            Issue.record("Expected insufficientCredits error")
        } catch let error as GatewayClientError {
            #expect(error == .insufficientCredits(message: "Credits depleted"))
            #expect(!error.isConnectionInterruption)
        }
        #expect(attempts == 1)
        let creditsFlag = await MainActor.run { CloudRuntimeStatus.shared.insufficientCredits }
        #expect(creditsFlag)
        await MainActor.run { CloudRuntimeStatus.shared.reset() }
    }

    @Test func cloudAuthClientBuildsBrowserSocialStartURLWithPKCEAndExchangesCode() async throws {
        let client = try CloudAuthClient(baseURL: #require(URL(string: "https://cloud.test.invalid")), session: makeMockSession())
        CloudMockURLProtocol.handler = { request in
            let path = request.url?.path ?? ""
            if path == "/api/cloud/auth/providers" {
                let json = #"{"ok":true,"emailOtp":true,"passkey":false,"providers":["apple","google","github"],"accessMode":"invite_only"}"#
                return (httpResponse(request.url!, status: 200), Data(json.utf8))
            }
            if path == "/api/cloud/mobile/auth/oauth-exchange" {
                let body = try #require(requestBodyData(request))
                let parsed = try #require(JSONSerialization.jsonObject(with: body) as? [String: Any])
                #expect(parsed["provider"] as? String == "github")
                #expect(parsed["code"] as? String == "oauth_code_1")
                #expect(parsed["codeVerifier"] as? String == "verifier_123")
                #expect(parsed["redirectUri"] as? String == "xopc://auth/callback")
                #expect(parsed["clientKind"] as? String == "ios")
                return (httpResponse(request.url!, status: 200), Data(Self.sampleTokenJSON.utf8))
            }
            return (httpResponse(request.url!, status: 404), Data())
        }
        defer { CloudMockURLProtocol.handler = nil }

        let discovery = try #require(await client.fetchAuthProviders())
        #expect(discovery.socialProviders == [.apple, .google, .github])
        #expect(discovery.accessMode == "invite_only")

        let authRequest = try client.makeSocialSignInRequest(
            provider: .github,
            redirectURI: "xopc://auth/callback",
            state: "state_xyz",
            codeVerifier: "verifier_123"
        )
        let startComponents = try #require(URLComponents(url: authRequest.authorizeURL, resolvingAgainstBaseURL: false))
        let startQuery = Dictionary(uniqueKeysWithValues: (startComponents.queryItems ?? []).compactMap { item in
            item.value.map { (item.name, $0) }
        })
        #expect(startComponents.path == "/api/cloud/mobile/auth/social/start")
        #expect(startQuery["provider"] == "github")
        #expect(startQuery["codeChallenge"] == CloudAuthClient.pkceChallenge(for: "verifier_123"))
        #expect(startQuery["codeChallengeMethod"] == "S256")

        let callbackWithCode = try #require(URL(string: "xopc://auth/callback?code=oauth_code_1&state=state_xyz"))
        let exchanged = try await client.completeSocialSignIn(
            provider: .github,
            callbackURL: callbackWithCode,
            expectedState: authRequest.state,
            codeVerifier: authRequest.codeVerifier,
            redirectURI: authRequest.redirectURI,
            deviceName: "Test iPhone"
        )
        #expect(exchanged.accessToken == "cm_access_123")
    }

    @Test func cloudAuthClientRejectsMismatchedStateNormalizesCookieAndResolvesConnectorLink() async throws {
        let client = try CloudAuthClient(baseURL: #require(URL(string: "https://cloud.test.invalid")), session: makeMockSession())
        var seenCookieHeader: String?
        CloudMockURLProtocol.handler = { request in
            seenCookieHeader = request.value(forHTTPHeaderField: "Cookie")
            return (httpResponse(request.url!, status: 200), Data(Self.sampleTokenJSON.utf8))
        }
        defer { CloudMockURLProtocol.handler = nil }

        let mismatched = try #require(URL(string: "xopc://auth/callback?code=oauth_code_1&state=wrong_state"))
        do {
            _ = try await client.completeSocialSignIn(provider: .github, callbackURL: mismatched, expectedState: "expected_state")
            Issue.record("Expected state mismatch rejection")
        } catch is CloudAuthError {}

        let appleTokens = try await client.exchangeSessionCookie("raw_session_token_value", deviceName: "Test iPhone")
        #expect(appleTokens.accessToken == "cm_access_123")
        #expect(seenCookieHeader == "__Secure-xopc.session_token=raw_session_token_value")
        #expect(
            ChatMessageLink.resolve("xopc://open?kind=settings&id=capabilities/connectors:composio-gmail")
                == .route(page: "capabilities", itemID: "connections")
        )
    }
}

extension CloudAuthTests {
    @Test func cloudDownloadURLDetectionAndPairingErrorClassification() {
        #expect(GatewayPairingInvitation.isPairingLink("https://link.xopc.ai/c#abc123"))
        #expect(!GatewayPairingInvitation.isPairingLink("https://xopc.ai/zh#download"))
        #expect(GatewayPairingInvitation.isCloudDownloadURL("https://xopc.ai/zh#download"))
        #expect(GatewayPairingInvitation.isCloudDownloadURL("https://xopc.ai/en#download"))
        #expect(GatewayPairingInvitation.isCloudDownloadURL("https://www.xopc.ai/zh#download"))
        #expect(!GatewayPairingInvitation.isCloudDownloadURL("https://link.xopc.ai/c#abc123"))
        #expect(!GatewayPairingInvitation.isCloudDownloadURL("https://example.com"))

        do {
            _ = try GatewayPairingInvitation.parse("https://xopc.ai/zh#download")
            Issue.record("Expected cloudDownloadQR error")
        } catch let error as GatewayPairingError {
            guard case .cloudDownloadQR = error else {
                Issue.record("Expected .cloudDownloadQR, got \(error)")
                return
            }
            let message = error.localizedDescription
            #expect(!message.isEmpty)
            #expect(message != "pair_error_cloud_download_qr")
        } catch {
            Issue.record("Unexpected error: \(error)")
        }
    }

    @MainActor
    @Test func activatingLocalProfileClearsTransientCloudSessionStateWhileKeepingCloudProfile() throws {
        let suiteName = "ai.xopc.tests.cloud-local-switch.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suiteName))
        defer {
            defaults.removePersistentDomain(forName: suiteName)
            CloudRuntimeStatus.shared.reset()
        }

        let store = GatewayConfigurationStore(defaults: defaults, tokenStore: CloudTestTokenStore())
        let local = try store.saveProfile(
            name: "Mac Studio",
            configuration: GatewayConfiguration(
                baseURL: #require(URL(string: "https://mac.example.invalid")),
                token: "xopc_at_local"
            )
        )
        let cloud = try store.saveCloudProfile(
            name: "XOPC Cloud",
            baseURL: CloudAuthClient.defaultBaseURL,
            accessToken: "cloud-access-1",
            refreshToken: "cloud-refresh-1"
        )
        _ = try store.activateProfile(id: cloud.id)

        let appState = AppState(configurationStore: store, launchEnvironment: [:])
        #expect(appState.isUsingCloudGateway)

        CloudRuntimeStatus.shared.reset()
        CloudRuntimeStatus.shared.beginWake()
        CloudRuntimeStatus.shared.markInsufficientCredits(message: "Low balance")
        CloudRuntimeStatus.shared.markInviteRequired(revoked: false, reason: "beta")
        #expect(CloudRuntimeStatus.shared.insufficientCredits)
        #expect(CloudRuntimeStatus.shared.inviteRequired)

        #expect(appState.activateGatewayProfile(id: local.id))
        #expect(!appState.isUsingCloudGateway)
        #expect(appState.activeGatewayProfileID == local.id)
        #expect(appState.cloudProfile?.id == cloud.id)
        #expect(!CloudRuntimeStatus.shared.isWaking)
        #expect(!CloudRuntimeStatus.shared.insufficientCredits)
        // Stored cloud account invite status stays intact for the Account screen when switching back
        #expect(CloudRuntimeStatus.shared.inviteRequired)
    }
}

private extension CloudAuthTests {
    static let sampleTokenJSON = """
    {
      "ok": true,
      "accessToken": "cm_access_123",
      "refreshToken": "cm_refresh_456",
      "tokenType": "Bearer",
      "expiresIn": 3600,
      "refreshExpiresAt": 1900000000000,
      "grantId": "grant-1",
      "baseUrl": "https://cloud.test.invalid",
      "user": { "id": "u1", "email": "user@example.com", "name": "Alice" },
      "tenant": { "organizationId": "org1", "workspaceId": "ws1", "principalId": "p1" }
    }
    """

    static let sampleBootstrapJSON = """
    {
      "ok": true,
      "user": { "id": "u1", "email": "user@example.com", "name": "Alice" },
      "tenant": { "organizationId": "org1", "workspaceId": "ws1", "principalId": "p1", "roles": ["owner"] },
      "credits": {
        "availableCreditMicro": "2500000",
        "reservedCreditMicro": "0",
        "grantedCreditMicro": "2000000",
        "purchasedCreditMicro": "500000",
        "minWakeCreditMicro": "10000",
        "monthlyFreeCreditMicro": "2000000",
        "expiring": [],
        "isPaid": true
      },
      "cell": {
        "endpointId": "cell-ws1",
        "lifecycle": "wakeable",
        "activeGeneration": 2,
        "wakeRequired": true
      },
      "consoleUrl": "https://console.xopc.ai"
    }
    """

    func makeCloudGatewayClient() -> GatewayClient {
        GatewayClient(
            configuration: GatewayConfiguration(
                baseURL: URL(string: "https://cloud.test.invalid")!,
                token: "expired-token",
                localIdentity: "cloud-profile-1",
                kind: .cloud
            ),
            session: makeMockSession()
        )
    }

    func makeMockSession() -> URLSession {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [CloudMockURLProtocol.self]
        return URLSession(configuration: config)
    }

    func httpResponse(_ url: URL, status: Int, headers: [String: String] = [:]) -> HTTPURLResponse {
        HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
    }

    func requestBodyData(_ request: URLRequest) -> Data? {
        if let body = request.httpBody {
            return body
        }
        guard let stream = request.httpBodyStream else { return nil }
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 1024)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count > 0 {
                data.append(buffer, count: count)
            } else {
                break
            }
        }
        return data
    }
}

private final class CloudMockURLProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var handler: ((URLRequest) throws -> (HTTPURLResponse, Data))?

    override static func canInit(with _: URLRequest) -> Bool {
        true
    }

    override static func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        guard let handler = Self.handler else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }
        do {
            let (response, data) = try handler(request)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}

@MainActor
private final class CloudTestTokenStore: GatewayTokenStoring {
    private var tokens: [String: String] = [:]

    func load(account: String) -> String? {
        tokens[account]
    }

    func save(_ token: String, account: String) throws {
        if token.isEmpty {
            tokens.removeValue(forKey: account)
        } else {
            tokens[account] = token
        }
    }
}
