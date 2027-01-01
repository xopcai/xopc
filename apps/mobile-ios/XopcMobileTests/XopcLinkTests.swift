// swiftlint:disable file_length
import Foundation
import os
import Testing
@testable import XopcMobile

@Suite(.serialized)
struct XopcLinkTests {
    @Test @MainActor func durableQueueRestoresOrderAndReusesAmbiguousIdentity() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = ComposerDraftStore(baseDirectory: directory)
        let first = ChatOutbox(store: store)
        let chat = ConversationSelection.existing(id: "chat", title: "test", agentId: "main").materialized(transcriptId: "t1")
        for id in ["a", "b"] {
            try first.enqueue(.init(id: id, conversation: chat, draft: .init(text: "same")), account: "one")
        }
        do {
            _ = try await first.deliverNext("one") { _ in throw GatewayClientError.transport }
            Issue.record("Transport loss should preserve the input")
        } catch GatewayClientError.transport {}
        let restored = ChatOutbox(store: store)
        try restored.load("one")
        try restored.load("two")
        #expect(restored.next("two") == nil)
        #expect(restored.next("one")?.attempted == true)
        var ids: [String] = []
        _ = try await restored.deliverNext("one") { item in ids.append(item.id); return "t1" }
        _ = try await restored.deliverNext("one") { item in
            ids.append(item.id)
            throw GatewayClientError.http(statusCode: 409, message: nil)
        }
        #expect(ids == ["a", "b"])
        #expect(restored.next("one") == nil)
        #expect(try store.queuedInputs("one").first?.failed == true)
    }

    @Test @MainActor func firstQueuedReceiptPromotesFollowupsAndPreservesTaskBinding() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = ComposerDraftStore(baseDirectory: directory)
        let queue = ChatOutbox(store: store)
        let draft = ConversationSelection.draft(agentId: "main")
        try store.saveSelection(draft, configurationScope: "account")
        for id in ["start", "follow"] {
            try queue.enqueue(.init(id: id, conversation: draft, draft: .init(text: id)), account: "account")
        }
        let task = ConversationSelection.existing(id: "task-chat", title: "", agentId: "main", taskID: "task")
            .materialized(transcriptId: "task-t")
        try queue.enqueue(.init(id: "task", conversation: task, draft: .init(text: "task")), account: "account")
        _ = try await queue.deliverNext("account") { item in
            #expect(item.conversation.isDraft)
            return "t1"
        }
        let rows = try store.queuedInputs("account")
        #expect(rows.map(\.conversation) == [draft.materialized(transcriptId: "t1"), task])
        #expect(try store.readSelection(configurationScope: "account") == rows.first?.conversation)
    }

    @Test func fileTransferResumesAfterLostChunkResponse() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [UploadProtocol.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let url = try #require(URL(string: "https://gateway.example.com"))
        let gateway = GatewayClient(configuration: .init(baseURL: url, token: ""), session: session)
        UploadProtocol.parts.withLock { $0 = [] }
        let file = try await gateway.uploadFile(spaceID: "space", directory: "", name: "data.bin",
                                                mimeType: "application/octet-stream", data: Data(count: 262_145))
        #expect(file.size == 262_145)
        let requests = UploadProtocol.parts.withLock { $0 }
        #expect(requests.map(\.offset) == [0, 262_144, 262_144])
        #expect(Set(requests.map(\.id)).count == 1)
    }

    @Test func lostSendResponseReadsOriginalReceiptWithoutResending() async throws {
        let proxy = try #require(URL(string: "http://127.0.0.1:38983"))
        let token = String(repeating: "c", count: 64)
        try XopcLinkLoopback.register(proxy, token: token)
        defer { XopcLinkLoopback.unregister(token: token) }
        let draft = ConversationSelection.draft(agentId: "main")
        let messageID = UUID().uuidString.lowercased()
        let response = try JSONSerialization.data(withJSONObject: ["ok": true, "payload": [
            "receipt": ["conversationId": draft.id, "clientMessageId": messageID, "transcriptId": "t1"],
            "session": ["key": draft.id, "transcriptId": "t1"], "inputState": ["activeRunId": "r1"]
        ]])
        LinkSendReceiptProtocol.state.withLock { $0 = ([], response) }
        let sessionConfig = URLSessionConfiguration.ephemeral
        sessionConfig.protocolClasses = [LinkSendReceiptProtocol.self]
        let session = URLSession(configuration: sessionConfig)
        defer { session.invalidateAndCancel() }
        let client = GatewayClient(configuration: .init(baseURL: proxy, token: ""), session: session)

        let result = try await client.submitMessageBody(Data("{}".utf8), conversation: draft, clientMessageID: messageID)

        #expect(result.inputState.activeRunId == "r1")
        #expect(LinkSendReceiptProtocol.state.withLock { $0.requests } == [
            "POST /api/sessions/\(draft.id)/inputs", "GET /api/sessions/\(draft.id)/input-receipts/\(messageID)"
        ])

        LinkSendReceiptProtocol.state.withLock { $0.requests = [] }
        _ = try await client.deliverQueuedInput(.init(id: messageID, conversation: draft.materialized(transcriptId: "t1"),
                                                      draft: .init(text: "hello"), attempted: true))
        #expect(LinkSendReceiptProtocol.state.withLock { $0.requests } == [
            "GET /api/sessions/\(draft.id)/input-receipts/\(messageID)"
        ])
    }
}

extension XopcLinkTests {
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
        let handoff = ProbePlan.forWakeup(
            .networkChanged, routeKind: RouteKind.classify(url: proxy), networkStatus: .online,
            isP2pLink: RouteKind.isP2pLink(url: proxy)
        )
        #expect(handoff?.timeoutMs == 3000)
        #expect(handoff?.remoteSilentFloorMs == 2500)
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
        #expect(payload["endpointId"] as? String == peerA.endpointId)
        #expect(payload["relayUrl"] as? String == "https://relay-a.example.com/")
        #expect(payload["directAddrs"] == nil)

        let peerWithDirect = try P2pLinkInvitation(
            endpointId: peerA.endpointId,
            relayUrl: peerA.relayUrl,
            discoveryUrl: peerA.discoveryUrl,
            directAddrs: ["192.168.1.46:50411"]
        )
        let directPayload = XopcLinkTransport.peerProxyPayload(for: peerWithDirect)
        #expect(directPayload["directAddrs"] as? [String] == ["192.168.1.46:50411"])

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

        let slash = XopcLinkTransport.RuntimeKey(
            relayURLs: ["https://relay.xopc.ai/"], discoveryURL: "https://discovery.xopc.ai/pkarr/"
        )
        let noSlash = XopcLinkTransport.RuntimeKey(
            relayURLs: ["https://relay.xopc.ai"], discoveryURL: "https://discovery.xopc.ai/pkarr"
        )
        #expect(slash == noSlash)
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

    @Test func netBridgeTracksP2pCircuitDynamicStaggerPromotionAndTelemetry() async {
        let bridge = XopcNetBridge(publishSnapshot: false)
        _ = await bridge.updateOsState(environment: .cellular, offline: false, constrained: false, nowMs: 1000)
        #expect(await bridge.realtimeStaggerDelay(p2pRouteID: "p2p", p2pWarm: false, recovering: false, nowMs: 1000) == .milliseconds(900))
        #expect(await bridge.realtimeStaggerDelay(p2pRouteID: "p2p", p2pWarm: true, recovering: false, nowMs: 1000) == .milliseconds(1200))
        #expect(await bridge.p2pObservationWindow(for: .cellular) == .milliseconds(2000))
        #expect(await bridge.p2pObservationWindow(for: .wifi) == .zero)

        await bridge.recordRouteOutcome(routeID: "p2p", failed: true, nowMs: 1100)
        #expect(await !bridge.isRouteCircuitOpen("p2p", nowMs: 1150))
        await bridge.recordRouteOutcome(routeID: "p2p", failed: true, nowMs: 1200)
        #expect(await bridge.isRouteCircuitOpen("p2p", nowMs: 1250))
        #expect(await bridge.realtimeStaggerDelay(p2pRouteID: "p2p", p2pWarm: false, recovering: true, nowMs: 1250) == .zero)

        _ = await bridge.updateOsState(environment: .wifi, offline: false, constrained: false, nowMs: 1300)
        #expect(await !bridge.isRouteCircuitOpen("p2p", nowMs: 1300))
        #expect(await bridge.realtimeStaggerDelay(p2pRouteID: "p2p", p2pWarm: false, recovering: false, nowMs: 1300) == .milliseconds(1200))

        #expect(await bridge.nextP2pPromotionDelay(attempt: 0) == .milliseconds(30000))
        #expect(await bridge.nextP2pPromotionDelay(attempt: 1) == .milliseconds(60000))
        #expect(await bridge.nextP2pPromotionDelay(attempt: 2) == .milliseconds(180_000))
        #expect(await bridge.nextP2pPromotionDelay(attempt: 6) == .milliseconds(300_000))
        #expect(await bridge.shouldAttemptP2pPromotion(foreground: true, busy: false))
        #expect(await !bridge.shouldAttemptP2pPromotion(foreground: false, busy: false))
        #expect(await !bridge.shouldAttemptP2pPromotion(foreground: true, busy: true))

        await bridge.recordTraffic(routeKind: "p2p", p2pPath: .directLan, bytes: 4096)
        await bridge.recordTraffic(routeKind: "xopc-secure-link", p2pPath: nil, bytes: 1024)
        let snap = await bridge.telemetrySnapshot()
        #expect(snap.totalRequests == 2)
        #expect(snap.totalBytes == 5120)
        #expect(snap.p2pDirectRequestRatio == 0.5)
        #expect(snap.publicRelayRequestRatio == 0.5)
    }

    // swiftlint:disable:next function_body_length
    @Test func netBridgeUpgradeGateEnforcesStabilityQualityAndAntiFlapping() async {
        let bridge = XopcNetBridge(publishSnapshot: false)
        _ = await bridge.updateOsState(environment: .cellular, offline: false, constrained: false, nowMs: 1000)
        await bridge.recordRouteOutcome(routeID: "https://gw.frp.xopc.ai", rttMs: 80, failed: false, nowMs: 1100)

        // Single probe is rejected
        let single = await bridge.evaluateP2pUpgradeGate(
            environment: .cellular,
            p2pRouteID: "xopc-p2p://abcd",
            p2pPath: .directIpv6,
            probeRttsMs: [45],
            activeHttpsRouteID: "https://gw.frp.xopc.ai",
            nowMs: 1200
        )
        #expect(!single.allowed)
        #expect(single.reason == "insufficient_probes")

        // Cold-to-warm improvement [340, 28] is accepted
        let warm = await bridge.evaluateP2pUpgradeGate(
            environment: .cellular,
            p2pRouteID: "xopc-p2p://abcd",
            p2pPath: .directIpv6,
            probeRttsMs: [340, 28],
            activeHttpsRouteID: "https://gw.frp.xopc.ai",
            nowMs: 1300
        )
        #expect(warm.allowed)
        #expect(warm.steadyP2pRttMs == 28)

        // Sharp regression spike [40, 320] is rejected
        let jitter = await bridge.evaluateP2pUpgradeGate(
            environment: .cellular,
            p2pRouteID: "xopc-p2p://abcd",
            p2pPath: .directIpv6,
            probeRttsMs: [40, 320],
            activeHttpsRouteID: "https://gw.frp.xopc.ai",
            nowMs: 1400
        )
        #expect(!jitter.allowed)
        #expect(jitter.reason == "unstable_jitter")

        // Slower than healthy 80ms HTTPS (cap 120ms) is rejected
        let slow = await bridge.evaluateP2pUpgradeGate(
            environment: .cellular,
            p2pRouteID: "xopc-p2p://abcd",
            p2pPath: .directIpv6,
            probeRttsMs: [190, 185],
            activeHttpsRouteID: "https://gw.frp.xopc.ai",
            nowMs: 1500
        )
        #expect(!slow.allowed)
        #expect(slow.reason == "slower_than_https")

        // Anti-flapping: premature fallback within 60s enforces 120s cooldown
        await bridge.recordP2pPromoted(nowMs: 10000)
        await bridge.recordP2pFallback(nowMs: 30000)
        #expect(await bridge.p2pFlapCooldownRemainingMs(nowMs: 40000) == 110_000)
        let cooled = await bridge.evaluateP2pUpgradeGate(
            environment: .cellular,
            p2pRouteID: "xopc-p2p://abcd",
            p2pPath: .directIpv6,
            probeRttsMs: [25, 22],
            activeHttpsRouteID: "https://gw.frp.xopc.ai",
            nowMs: 40000
        )
        #expect(!cooled.allowed)
        #expect(cooled.reason == "anti_flap_cooldown")
        #expect(await !bridge.shouldAttemptP2pPromotion(foreground: true, busy: false, nowMs: 40000))
        #expect(await bridge.nextP2pPromotionDelay(attempt: 0, nowMs: 40000) == .milliseconds(110_000))

        // OS network switch to Wi-Fi clears anti-flapping immediately
        _ = await bridge.updateOsState(environment: .wifi, offline: false, constrained: false, nowMs: 45000)
        let afterWifi = await bridge.evaluateP2pUpgradeGate(
            environment: .wifi,
            p2pRouteID: "xopc-p2p://abcd",
            p2pPath: .directLan,
            probeRttsMs: [20, 18],
            activeHttpsRouteID: "https://gw.frp.xopc.ai",
            nowMs: 45100
        )
        #expect(afterWifi.allowed)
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
}

/// The shared stub state is accessed only under the lock. Requests are handled by URLSession.
private final class UploadProtocol: URLProtocol, @unchecked Sendable {
    static let parts = OSAllocatedUnfairLock(initialState: [(id: String, offset: Int)]())

    override static func canInit(with _: URLRequest) -> Bool {
        true
    }

    override static func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func stopLoading() {}

    override func startLoading() {
        guard let url = request.url else { return }
        var data = request.httpBody ?? Data()
        if let stream = request.httpBodyStream {
            stream.open()
            defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 8192)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: 8192)
                guard count > 0 else { break }
                data.append(contentsOf: buffer.prefix(count))
            }
        }
        guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let id = json["uploadId"] as? String, let offset = json["offset"] as? Int,
              let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)
        else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }
        let attempt = Self.parts.withLock { parts in
            parts.append((id, offset))
            return parts.count
        }
        if attempt == 2 {
            client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
            return
        }
        let final = """
        {"offset":262145,"resource":{"id":"f","spaceId":"space","name":"data.bin","relativePath":"data.bin",
        "parentPath":"","kind":"file","mimeType":"application/octet-stream","size":262145,"modifiedAt":1,"revision":"r","capabilities":[]}}
        """
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data((attempt == 1 ? #"{"offset":262144}"# : final).utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
}

private final class LinkSendReceiptProtocol: URLProtocol, @unchecked Sendable {
    static let state = OSAllocatedUnfairLock(initialState: (requests: [String](), receipt: Data()))

    override static func canInit(with _: URLRequest) -> Bool {
        true
    }

    override static func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func stopLoading() {}

    override func startLoading() {
        guard let url = request.url, let method = request.httpMethod else { return }
        let receipt = Self.state.withLock { state in
            state.requests.append("\(method) \(url.path)")
            return state.receipt
        }
        if method == "POST" {
            client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost))
            return
        }
        guard let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil) else { return }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: receipt)
        client?.urlProtocolDidFinishLoading(self)
    }
}

private extension XopcLinkTests {
    func buildV5Link(includeOrigin: Bool, includeDiscovery: Bool) -> String {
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

    func appendAscii(to bytes: inout [UInt8], _ value: String) {
        let utf8 = Array(value.utf8)
        bytes.append(contentsOf: [UInt8((utf8.count >> 8) & 0xFF), UInt8(utf8.count & 0xFF)])
        bytes.append(contentsOf: utf8)
    }
}

extension XopcLinkTests {
    @Test func staggeredHappyEyeballsPrefersFastP2pWithoutRunningFallback() async throws {
        let fallbackStarted = OSAllocatedUnfairLock(initialState: false)
        let started = ContinuousClock.now
        let winner = try await StaggeredRouteRace.race(
            fallbackDelay: .milliseconds(1800),
            primary: {
                try await Task.sleep(for: .milliseconds(40))
                return "p2p"
            },
            fallback: {
                fallbackStarted.withLock { $0 = true }
                return "https"
            }
        )
        let elapsed = started.duration(to: .now)
        #expect(winner == "p2p")
        #expect(fallbackStarted.withLock { $0 } == false)
        #expect(elapsed < .milliseconds(500))
    }

    @Test func staggeredHappyEyeballsFallsBackToHttpsUnderTwoAndHalfSecondsWhenP2pStalls() async throws {
        let primaryCancelled = OSAllocatedUnfairLock(initialState: false)
        let started = ContinuousClock.now
        let winner = try await StaggeredRouteRace.race(
            fallbackDelay: StaggeredRouteRace.defaultFallbackDelay,
            primary: {
                do {
                    try await Task.sleep(for: .seconds(10))
                    return "p2p"
                } catch is CancellationError {
                    primaryCancelled.withLock { $0 = true }
                    throw CancellationError()
                }
            },
            fallback: {
                try await Task.sleep(for: .milliseconds(50))
                return "https"
            }
        )
        let elapsed = started.duration(to: .now)
        #expect(winner == "https")
        #expect(elapsed >= .milliseconds(1700))
        #expect(elapsed < .milliseconds(2500))
        #expect(primaryCancelled.withLock { $0 } == true)
    }

    @Test func staggeredHappyEyeballsStartsFallbackImmediatelyOnFastPrimaryFailure() async throws {
        let started = ContinuousClock.now
        let winner: String = try await StaggeredRouteRace.race(
            fallbackDelay: StaggeredRouteRace.defaultFallbackDelay,
            primary: {
                try await Task.sleep(for: .milliseconds(20))
                throw GatewayPairingError.noVerifiedRoute
            },
            fallback: {
                try await Task.sleep(for: .milliseconds(30))
                return "https"
            }
        )
        let elapsed = started.duration(to: .now)
        #expect(winner == "https")
        #expect(elapsed < .milliseconds(500))
    }

    @Test func staggeredHappyEyeballsPropagatesFatalErrorImmediately() async {
        let fallbackStarted = OSAllocatedUnfairLock(initialState: false)
        await #expect(throws: GatewayPairingError.self) {
            let _: String = try await StaggeredRouteRace.race(
                fallbackDelay: .milliseconds(100),
                isFatal: { error in
                    if case GatewayPairingError.identityMismatch = error {
                        return true
                    }
                    return false
                },
                primary: {
                    throw GatewayPairingError.identityMismatch
                },
                fallback: {
                    fallbackStarted.withLock { $0 = true }
                    return "https"
                }
            )
        }
        #expect(fallbackStarted.withLock { $0 } == false)
    }

    @MainActor
    @Test func happyEyeballsCandidatePairSelectsP2pAndFirstHttpsFallback() throws {
        let peer = try P2pLinkInvitation(
            endpointId: String(repeating: "ab", count: 32),
            relayUrl: #require(URL(string: "https://relay.xopc.ai/")),
            discoveryUrl: nil
        )
        let httpsFrp = try #require(URL(string: "https://gw.example.com"))
        let httpsTailscale = try #require(URL(string: "https://gw.ts.net"))
        let routeKinds = [
            peer.routeURL.absoluteString: "p2p",
            httpsFrp.absoluteString: "xopc-secure-link",
            httpsTailscale.absoluteString: "tailscale"
        ]

        let pair = GatewayPairingService.happyEyeballsCandidatePair(
            routes: [peer.routeURL, httpsFrp, httpsTailscale],
            routeKinds: routeKinds,
            peer: peer,
            requiredOrigin: nil
        )
        #expect(pair?.p2p == peer.routeURL)
        #expect(pair?.httpsFallback == httpsFrp)

        // Explicit route selection disables racing.
        #expect(GatewayPairingService.happyEyeballsCandidatePair(
            routes: [peer.routeURL, httpsFrp],
            routeKinds: routeKinds,
            peer: peer,
            requiredOrigin: peer.routeURL
        ) == nil)

        // HTTPS-first ordering does not race P2P.
        #expect(GatewayPairingService.happyEyeballsCandidatePair(
            routes: [httpsFrp, peer.routeURL],
            routeKinds: routeKinds,
            peer: peer,
            requiredOrigin: nil
        ) == nil)

        // P2P-only route has no fallback to race.
        #expect(GatewayPairingService.happyEyeballsCandidatePair(
            routes: [peer.routeURL],
            routeKinds: routeKinds,
            peer: peer,
            requiredOrigin: nil
        ) == nil)
    }

    @MainActor
    @Test func orderedCandidateRoutesBreaksStickyHttpsFallbackInAutoModeAndAdaptsStagger() throws {
        let peer = try P2pLinkInvitation(
            endpointId: String(repeating: "ab", count: 32),
            relayUrl: #require(URL(string: "https://relay.xopc.ai/")),
            discoveryUrl: nil
        )
        let httpsFrp = try #require(URL(string: "https://gw.example.com"))
        let httpsTailscale = try #require(URL(string: "https://gw.ts.net"))

        // Auto mode (not pinned): even when currentOrigin fell back to HTTPS, P2P is placed first so Happy Eyeballs can upgrade back.
        let autoOrdered = GatewayPairingService.orderedCandidateRoutes(
            routes: [httpsFrp, peer.routeURL, httpsTailscale],
            currentOrigin: httpsFrp,
            peer: peer,
            pinned: false
        )
        #expect(autoOrdered == [peer.routeURL, httpsFrp, httpsTailscale])

        // Manually pinned HTTPS route stays first and respects user's pin.
        let pinnedOrdered = GatewayPairingService.orderedCandidateRoutes(
            routes: [peer.routeURL, httpsFrp, httpsTailscale],
            currentOrigin: httpsFrp,
            peer: peer,
            pinned: true
        )
        #expect(pinnedOrdered == [httpsFrp, peer.routeURL, httpsTailscale])

        // Cellular uses a shorter Happy Eyeballs stagger than Wi-Fi for faster failover under CGNAT.
        #expect(NetworkEnvironment.cellular.happyEyeballsDelay < NetworkEnvironment.wifi.happyEyeballsDelay)
        #expect(NetworkEnvironment.wifi.routeProbeDelay(recovering: false) == .milliseconds(1500))
        #expect(NetworkEnvironment.wifi.routeProbeDelay(recovering: true) == .milliseconds(350))
        #expect(NetworkEnvironment.cellular.routeProbeDelay(recovering: true) == .milliseconds(350))
        #expect(NetworkEnvironment.cellular.happyEyeballsDelay == .milliseconds(700))
    }

    @Test func networkChangeDebounceCoalescesBurstsAndHonorsLifecycleThresholds() async throws {
        let clock = OSAllocatedUnfairLock(initialState: Date(timeIntervalSince1970: 1_000_000))
        let probeCount = OSAllocatedUnfairLock(initialState: 0)
        let transport = XopcLinkTransport(
            networkChangeDebounce: .milliseconds(60),
            networkChangeFollowUpDelay: .milliseconds(120),
            nowProvider: { clock.withLock { $0 } },
            onNetworkChangedHook: { probeCount.withLock { $0 += 1 } }
        )

        func expectProbeCount(_ count: Int) async throws {
            let deadline = ContinuousClock.now + .seconds(2)
            while probeCount.withLock({ $0 }) < count, ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(10))
            }
            #expect(probeCount.withLock { $0 } == count)
        }

        // Five rapid network changes coalesce into 1 debounced probe + 1 follow-up probe.
        for _ in 0 ..< 5 {
            await transport.scheduleNetworkChangeNotification()
            try await Task.sleep(for: .milliseconds(10))
        }
        try await expectProbeCount(1)
        try await expectProbeCount(2)

        // Backgrounded > 60s suppresses redundant network probes.
        await transport.handleSceneDidEnterBackground()
        clock.withLock { $0 = $0.addingTimeInterval(65) }
        await transport.scheduleNetworkChangeNotification()
        try await Task.sleep(for: .milliseconds(120))
        #expect(probeCount.withLock { $0 } == 2)

        // Returning to foreground after > 5s triggers a clean debounced probe (+ follow-up).
        await transport.handleSceneWillEnterForeground()
        try await expectProbeCount(3)
        try await expectProbeCount(4)

        // Short background (<= 5s) does not trigger a redundant foreground probe.
        await transport.handleSceneDidEnterBackground()
        clock.withLock { $0 = $0.addingTimeInterval(3) }
        await transport.handleSceneWillEnterForeground()
        try await Task.sleep(for: .milliseconds(100))
        #expect(probeCount.withLock { $0 } == 4)

        await transport.stop()
    }

    @Test func invalidatePeerProxyClearsCachedProxyAndLoopbackGuard() async throws {
        let transport = XopcLinkTransport()
        let peerA = try P2pLinkInvitation(
            endpointId: String(repeating: "aa", count: 32),
            relayUrl: #require(URL(string: "https://relay.xopc.ai/")),
            discoveryUrl: nil
        )
        let peerB = try P2pLinkInvitation(
            endpointId: String(repeating: "bb", count: 32),
            relayUrl: #require(URL(string: "https://relay.xopc.ai/")),
            discoveryUrl: nil
        )
        let proxyURLA = try #require(URL(string: "http://127.0.0.1:44101"))
        let wsURLA = try #require(URL(string: "ws://127.0.0.1:44101"))
        let proxyURLB = try #require(URL(string: "http://127.0.0.1:44102"))
        let wsURLB = try #require(URL(string: "ws://127.0.0.1:44102"))
        let token = String(repeating: "d", count: 64)

        let proxyA = XopcLinkPeerProxy(localBaseURL: proxyURLA, localWsURL: wsURLA, localGuardToken: token)
        let proxyB = XopcLinkPeerProxy(localBaseURL: proxyURLB, localWsURL: wsURLB, localGuardToken: token)
        try await transport.seedPeerProxyForTesting(proxyA, for: peerA)
        try await transport.seedPeerProxyForTesting(proxyB, for: peerB)
        defer { XopcLinkLoopback.unregister(token: token) }

        #expect(await transport.cachedPeerProxy(for: peerA)?.localBaseURL == proxyURLA)
        #expect(XopcLinkLoopback.guardToken(for: proxyURLA) == token)
        #expect(XopcLinkLoopback.guardToken(for: proxyURLB) == token)

        // Verify loopback error classification.
        #expect(XopcLinkLoopback.isLoopbackConnectionError(URLError(.cannotConnectToHost), for: proxyURLA))
        #expect(XopcLinkLoopback.isLoopbackConnectionError(URLError(.networkConnectionLost), for: proxyURLA))
        #expect(!XopcLinkLoopback.isLoopbackConnectionError(URLError(.timedOut), for: proxyURLA))
        let remoteHTTPS = try #require(URL(string: "https://gateway.example.com"))
        #expect(!XopcLinkLoopback.isLoopbackConnectionError(URLError(.cannotConnectToHost), for: remoteHTTPS))

        // Invalidating peer A clears peer A's cached proxy and guard while preserving peer B.
        await transport.invalidatePeerProxy(endpointId: peerA.endpointId)
        #expect(await transport.cachedPeerProxy(for: peerA) == nil)
        #expect(XopcLinkLoopback.guardToken(for: proxyURLA) == nil)
        #expect(await transport.cachedPeerProxy(for: peerB)?.localBaseURL == proxyURLB)
        #expect(XopcLinkLoopback.guardToken(for: proxyURLB) == token)

        // Invalidating by local URL clears peer B as well.
        await transport.invalidatePeerProxy(for: proxyURLB.appending(path: "/api/status"))
        #expect(await transport.cachedPeerProxy(for: peerB) == nil)
        #expect(XopcLinkLoopback.guardToken(for: proxyURLB) == nil)

        await transport.stop()
    }
}
