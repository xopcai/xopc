import Foundation
import Testing
@testable import XopcMobile

@Suite(.serialized)
struct XopcLinkTests {
    @Test func readsV5DualRouteAndP2pOnlyPairingInvitations() throws {
        let dual = try GatewayPairingInvitation.parse(buildV5Link(includeOrigin: true, includeDiscovery: true))
        #expect(dual.version == 5)
        #expect(dual.origins.map(\.absoluteString) == ["https://gateway.example.com"])
        #expect(dual.p2pLink?.endpointId == String(repeating: "ab", count: 32))
        #expect(dual.p2pLink?.relayUrl.absoluteString == "https://relay.xopc.ai/")
        #expect(dual.p2pLink?.discoveryUrl?.absoluteString == "https://discovery.xopc.ai/pkarr")

        let p2pOnly = try GatewayPairingInvitation.parse(buildV5Link(includeOrigin: false, includeDiscovery: false))
        #expect(p2pOnly.version == 5)
        #expect(p2pOnly.origins.isEmpty)
        #expect(p2pOnly.p2pLink?.discoveryUrl == nil)
    }

    @Test func guardOnlyTargetsRegisteredProxyOrigin() throws {
        let proxy = try #require(URL(string: "http://127.0.0.1:38977"))
        let token = String(repeating: "a", count: 64)
        try XopcLinkLoopback.register(proxy, token: token)
        defer { XopcLinkLoopback.unregister(token: token) }

        var request = URLRequest(url: proxy.appending(path: "/api/sessions"))
        XopcLinkLoopback.apply(to: &request)
        #expect(request.value(forHTTPHeaderField: XopcLinkTransport.localGuardHeader) == token)

        for address in ["http://127.0.0.1:38978/api/sessions", "https://gateway.example.com/api/sessions"] {
            var other = try URLRequest(url: #require(URL(string: address)))
            XopcLinkLoopback.apply(to: &other)
            #expect(other.value(forHTTPHeaderField: XopcLinkTransport.localGuardHeader) == nil)
        }
    }

    @Test func loopbackSessionDisablesSystemProxyAndValidatesStrict64Hex() throws {
        let proxyDict = XopcLinkLoopback.session.configuration.connectionProxyDictionary
        #expect(proxyDict != nil)
        #expect(proxyDict?.isEmpty == true)

        let validLower = String(repeating: "0123456789abcdef", count: 4)
        let validUpper = String(repeating: "0123456789ABCDEF", count: 4)
        let nonHex64 = String(repeating: "g", count: 64)
        let shortHex = String(repeating: "a", count: 63)
        let longHex = String(repeating: "a", count: 65)

        #expect(XopcLinkLoopback.isValidHex64(validLower))
        #expect(XopcLinkLoopback.isValidHex64(validUpper))
        #expect(!XopcLinkLoopback.isValidHex64(nonHex64))
        #expect(!XopcLinkLoopback.isValidHex64(shortHex))
        #expect(!XopcLinkLoopback.isValidHex64(longHex))

        let proxy = try #require(URL(string: "http://127.0.0.1:38979"))
        #expect(throws: XopcLinkTransportError.self) {
            try XopcLinkLoopback.register(proxy, token: nonHex64)
        }
        #expect(throws: XopcLinkTransportError.self) {
            try XopcLinkLoopback.register(proxy, token: shortHex)
        }
        try XopcLinkLoopback.register(proxy, token: validUpper)
        defer { XopcLinkLoopback.unregister(token: validUpper) }
        #expect(XopcLinkLoopback.guardToken(for: proxy) == validUpper)
    }

    @Test func routeKindClassifiesP2pAndRegisteredLoopbackAsRemote() throws {
        let proxy = try #require(URL(string: "http://127.0.0.1:38980"))
        let wsProxy = try #require(URL(string: "ws://127.0.0.1:38980/api/realtime/v1/ws"))
        let plainLoopback = try #require(URL(string: "http://127.0.0.1:38981"))
        let p2pURL = try #require(URL(string: "xopc-p2p://\(String(repeating: "ab", count: 32))"))
        let token = String(repeating: "b", count: 64)

        try XopcLinkLoopback.register(proxy, token: token)
        defer { XopcLinkLoopback.unregister(token: token) }

        #expect(RouteKind.classify(url: proxy) == .remote)
        #expect(RouteKind.classify(url: wsProxy) == .remote)
        #expect(RouteKind.classify(url: p2pURL) == .remote)
        #expect(RouteKind.classify(url: plainLoopback) == .loopback)
        #expect(RouteKind.resolveNetworkStatus(.offline, routeKind: RouteKind.classify(url: proxy)) == .offline)
        #expect(ProbePlan.forWakeup(.applicationActiveProbe, routeKind: RouteKind.classify(url: proxy))?.timeoutMs == ProbePlan.foregroundTimeoutMs)
    }

    @Test func peerProxyPayloadIncludesRelayURLAndRuntimeKeyIsolatesConfigs() throws {
        let peerA = try P2pLinkInvitation(
            endpointId: String(repeating: "cd", count: 32),
            relayUrl: #require(URL(string: "https://relay-a.example.com/")),
            discoveryUrl: #require(URL(string: "https://discovery-a.example.com/pkarr"))
        )
        let peerB = try P2pLinkInvitation(
            endpointId: String(repeating: "ef", count: 32),
            relayUrl: #require(URL(string: "https://relay-b.example.com/")),
            discoveryUrl: nil
        )

        let payload = XopcLinkTransport.peerProxyPayload(for: peerA)
        #expect(payload["endpointId"] == peerA.endpointId)
        #expect(payload["relayUrl"] == "https://relay-a.example.com/")

        let encoded = try JSONSerialization.data(withJSONObject: payload)
        let decoded = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: String])
        #expect(decoded["endpointId"] == peerA.endpointId)
        #expect(decoded["relayUrl"] == "https://relay-a.example.com/")

        let keyA = XopcLinkTransport.RuntimeKey(for: peerA)
        let keyB = XopcLinkTransport.RuntimeKey(for: peerB)
        #expect(keyA != keyB)

        let normalized1 = XopcLinkTransport.RuntimeKey(
            relayURLs: [" https://b.example/ ", "https://a.example/", "https://b.example/"],
            discoveryURL: " https://disc.example/pkarr "
        )
        let normalized2 = XopcLinkTransport.RuntimeKey(
            relayURLs: ["https://a.example/", "https://b.example/"],
            discoveryURL: "https://disc.example/pkarr"
        )
        #expect(normalized1 == normalized2)
    }

    @Test func artifactURLRejectsUntrustedCleartextAndAllowsRegisteredLoopback() throws {
        let proxy = try #require(URL(string: "http://127.0.0.1:38982"))
        let token = String(repeating: "c", count: 64)
        try XopcLinkLoopback.register(proxy, token: token)
        defer { XopcLinkLoopback.unregister(token: token) }

        #expect(DeviceDataTools.artifactHTTPURL("https://storage.example.com/blob") != nil)
        #expect(DeviceDataTools.artifactHTTPURL("http://127.0.0.1:38982/api/artifacts/blob") != nil)
        #expect(DeviceDataTools.artifactHTTPURL("http://127.0.0.1:38983/api/artifacts/blob") == nil)
        #expect(DeviceDataTools.artifactHTTPURL("http://192.168.1.42:8080/blob") == nil)
    }

    @Test func deviceEndpointPoolEvictsStaleHostsMatchingLocalIdentity() async throws {
        let pool = DeviceEndpointPool()
        let p2pURL = try #require(URL(string: "xopc-p2p://\(String(repeating: "ab", count: 32))"))
        let loopback1 = try #require(URL(string: "http://127.0.0.1:41001"))
        let loopback2 = try #require(URL(string: "http://127.0.0.1:41002"))

        let unresolvedConfig = GatewayConfiguration(baseURL: p2pURL, token: "t1", localIdentity: "profile-p2p")
        #expect(unresolvedConfig.hasUnresolvedP2pURL)
        #expect(!unresolvedConfig.isUsableForNetwork)

        let resolvedConfig1 = GatewayConfiguration(baseURL: loopback1, token: "t1", localIdentity: "profile-p2p")
        let resolvedConfig2 = GatewayConfiguration(baseURL: loopback2, token: "t2", localIdentity: "profile-p2p")
        #expect(resolvedConfig1.isUsableForNetwork)

        let host1 = await pool.host(for: GatewayClient(configuration: resolvedConfig1))
        let host2 = await pool.host(for: GatewayClient(configuration: resolvedConfig2))

        #expect(host1 !== host2)
        #expect(await host1.retired == true)
        #expect(await host2.retired == false)
        #expect(await pool.activeHostCount() == 1)
        await host2.stop()
    }

    @Test func pendingVoiceNoteStoreUsesStableAccountScopeAndMigratesLegacyDrafts() async throws {
        let root = FileManager.default.temporaryDirectory.appending(path: "xopc-voice-scope-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }

        let audio = RecordedAudio(
            data: CanonicalWav.silence(duration: 1.0),
            fileName: "语音消息.wav",
            mimeType: "audio/wav",
            duration: 1.0
        )

        // Draft saved on one ephemeral loopback port must survive relaunch on another port.
        let p2pConfig1 = try GatewayConfiguration(
            baseURL: #require(URL(string: "http://127.0.0.1:42001")),
            token: "token-1",
            localIdentity: "profile-p2p"
        )
        let p2pConfig2 = try GatewayConfiguration(
            baseURL: #require(URL(string: "http://127.0.0.1:53002")),
            token: "token-2",
            localIdentity: "profile-p2p"
        )
        let store1 = PendingVoiceNoteStore(configuration: p2pConfig1, rootDirectory: root)
        let saved = try await store1.save(audio)

        let store2 = PendingVoiceNoteStore(configuration: p2pConfig2, rootDirectory: root)
        #expect(try await store2.load() == saved)
        #expect(try await store2.audio(for: saved).data == audio.data)
        try await store2.clear()
        #expect(try await store2.load() == nil)

        // Legacy HTTPS draft stored by gateway URL must remain accessible via stable configuration store.
        let legacyURL = try #require(URL(string: "https://gateway.example.com"))
        let legacyStore = PendingVoiceNoteStore(gatewayURL: legacyURL, rootDirectory: root)
        let legacyDraft = try await legacyStore.save(audio)

        let migratedStore = PendingVoiceNoteStore(
            configuration: GatewayConfiguration(baseURL: legacyURL, token: "token-https", localIdentity: "profile-https"),
            rootDirectory: root
        )
        #expect(try await migratedStore.load() == legacyDraft)
        #expect(try await migratedStore.audio(for: legacyDraft).data == audio.data)
        try await migratedStore.clear()
        #expect(try await migratedStore.load() == nil)
    }

    @Test func cleanupTemporaryPlaybackURLRemovesOnlyGenerationTempDirectory() throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "xopc-generation-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let file = dir.appending(path: "media.mp4")
        try Data("video".utf8).write(to: file)

        GatewayClient.cleanupTemporaryPlaybackURL(file)
        #expect(!FileManager.default.fileExists(atPath: dir.path))
    }

    @MainActor
    @Test func pairsThroughDiscoveryAndRelay() async throws {
        let environment = ProcessInfo.processInfo.environment
        guard let link = environment["XOPC_P2P_INTEGRATION_LINK"],
              let marker = environment["XOPC_P2P_INTEGRATION_MARKER"] else { return }
        let invitation = try GatewayPairingInvitation.parse(link)
        let peer = try #require(invitation.p2pLink)
        #expect(invitation.origins.isEmpty)

        let transport = XopcLinkTransport()
        let original = try await transport.start(for: peer)
        await transport.stop()
        let restarted = try await transport.start(for: peer)
        #expect(restarted == original)
        let proxy = try await transport.ensurePeerProxy(for: peer)
        var request = URLRequest(url: proxy.localBaseURL.appending(path: "/api/sessions"))
        XopcLinkLoopback.apply(to: &request)
        let (rejection, response) = try await XopcLinkLoopback.session.data(for: request)
        #expect((response as? HTTPURLResponse)?.statusCode == 403)
        #expect(rejection.isEmpty)
        await transport.stop()

        let service = GatewayPairingService.shared
        let profileID = UUID().uuidString
        defer {
            service.clearJournal()
            service.remove(profileID: profileID)
        }
        let connection = try await service.pair(link: link) { _ in }
        try service.save(connection, profileID: profileID)
        #expect(service.routes(profileID: profileID).map(\.url) == [peer.routeURL])
        let refreshed = try await service.refresh(profileID: profileID)
        let restored = try #require(refreshed)
        let gateway = GatewayClient(configuration: GatewayConfiguration(baseURL: restored.baseURL, token: restored.accessToken))
        _ = try await gateway.fetchConversations()
        let markerURL = FileManager.default.temporaryDirectory.appending(path: marker)
        try Data("authenticated".utf8).write(to: markerURL, options: .atomic)
        for _ in 0 ..< 20 {
            try await Task.sleep(for: .milliseconds(500))
            do { _ = try await gateway.fetchConversations() }
            catch { return }
        }
        Issue.record("Revoked device could still access the sessions route")
    }

    private func buildV5Link(includeOrigin: Bool, includeDiscovery: Bool) -> String {
        var bytes: [UInt8] = [5]
        bytes.append(contentsOf: [0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x41, 0x11, 0x81, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11, 0x11])
        bytes.append(contentsOf: [UInt8](repeating: 0x07, count: 32))
        bytes.append(contentsOf: [0x22, 0x22, 0x22, 0x22, 0x22, 0x22, 0x42, 0x22, 0x82, 0x22, 0x22, 0x22, 0x22, 0x22, 0x22, 0x22])
        bytes.append(contentsOf: [UInt8](repeating: 0x09, count: 32))
        let expiry: UInt32 = 1_893_456_000
        bytes.append(contentsOf: [
            UInt8((expiry >> 24) & 0xFF),
            UInt8((expiry >> 16) & 0xFF),
            UInt8((expiry >> 8) & 0xFF),
            UInt8(expiry & 0xFF)
        ])
        bytes.append(includeDiscovery ? 0b0000_0011 : 0b0000_0001)
        bytes.append(contentsOf: [UInt8](repeating: 0xAB, count: 32))
        appendAscii(to: &bytes, "https://relay.xopc.ai/")
        if includeDiscovery {
            appendAscii(to: &bytes, "https://discovery.xopc.ai/pkarr")
        }
        if includeOrigin {
            bytes.append(1)
            appendAscii(to: &bytes, "https://gateway.example.com")
        } else {
            bytes.append(0)
        }
        let encoded = Data(bytes).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
        return "https://link.xopc.ai/c#\(encoded)"
    }

    private func appendAscii(to bytes: inout [UInt8], _ value: String) {
        let utf8 = Array(value.utf8)
        bytes.append(contentsOf: [UInt8((utf8.count >> 8) & 0xFF), UInt8(utf8.count & 0xFF)])
        bytes.append(contentsOf: utf8)
    }
}
