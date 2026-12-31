// swiftlint:disable file_length
import Foundation
import Network
import os
import Security
#if canImport(XopcLinkFFI)
    import XopcLinkFFI
#endif

enum XopcLinkPathKind: String, Codable, Sendable {
    case directLan = "direct_lan"
    case directIpv6 = "direct_ipv6"
    case directIpv4 = "direct_ipv4"
    case relay
    case unknown

    var isDirect: Bool {
        switch self {
        case .directLan, .directIpv6, .directIpv4: true
        case .relay, .unknown: false
        }
    }
}

struct XopcLinkPathSnapshot: Codable, Equatable, Sendable {
    let remoteEndpointId: String
    let selectedKind: XopcLinkPathKind
    let selectedRemoteAddr: String?
    let rttMs: UInt64?

    enum CodingKeys: String, CodingKey {
        case remoteEndpointId = "remote_endpoint_id"
        case selectedKind = "selected_kind"
        case selectedRemoteAddr = "selected_remote_addr"
        case rttMs = "rtt_ms"
    }
}

struct XopcLinkPeerProxy: Sendable {
    let localBaseURL: URL
    let localWsURL: URL
    let localGuardToken: String
}

enum XopcLinkLoopback {
    private static let guards = OSAllocatedUnfairLock(initialState: [String: String]())
    static let session: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        // Never traverse a system HTTP/PAC proxy for local loopback proxy requests.
        config.connectionProxyDictionary = [:]
        config.timeoutIntervalForRequest = 30
        return URLSession(configuration: config, delegate: NoRedirects(), delegateQueue: nil)
    }()

    static func isValidHex64(_ value: String) -> Bool {
        guard value.count == 64 else { return false }
        return value.unicodeScalars.allSatisfy { scalar in
            ("0" ... "9").contains(scalar)
                || ("a" ... "f").contains(scalar)
                || ("A" ... "F").contains(scalar)
        }
    }

    static func origin(of url: URL) -> String? {
        guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.user == nil, components.password == nil else { return nil }
        if components.scheme == "ws" {
            components.scheme = "http"
        }
        if components.scheme == "wss" {
            components.scheme = "https"
        }
        components.path = ""
        components.query = nil
        components.fragment = nil
        return components.url?.absoluteString
    }

    static func register(_ url: URL, token: String) throws {
        guard url.scheme == "http", url.host == "127.0.0.1",
              let port = url.port, (1 ... 65535).contains(port),
              origin(of: url) == url.absoluteString,
              isValidHex64(token)
        else {
            throw XopcLinkTransportError.runtimeFailed("Invalid loopback proxy")
        }
        guards.withLock { $0[url.absoluteString] = token }
    }

    static func unregister(token: String) {
        guards.withLock { $0 = $0.filter { $0.value != token } }
    }

    static func unregister(_ url: URL) {
        guard let origin = origin(of: url) else { return }
        guards.withLock { _ = $0.removeValue(forKey: origin) }
    }

    static func isLoopbackConnectionError(_ error: Error, for url: URL) -> Bool {
        guard url.scheme == "http", url.host == "127.0.0.1", url.port != nil,
              let urlError = error as? URLError
        else { return false }
        return urlError.code == .cannotConnectToHost || urlError.code == .networkConnectionLost
    }

    static func guardToken(for url: URL) -> String? {
        guard let origin = origin(of: url) else { return nil }
        return guards.withLock { $0[origin] }
    }

    static func apply(to request: inout URLRequest) {
        if let url = request.url, let token = guardToken(for: url) {
            request.setValue(token, forHTTPHeaderField: XopcLinkTransport.localGuardHeader)
        }
    }

    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(
            _: URLSession, task _: URLSessionTask, willPerformHTTPRedirection _: HTTPURLResponse,
            newRequest _: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void
        ) {
            completionHandler(nil)
        }
    }
}

enum XopcLinkTransportError: LocalizedError {
    case runtimeFailed(String)

    var errorDescription: String? {
        switch self {
        case let .runtimeFailed(message):
            "XOPC Link runtime error: \(message)"
        }
    }
}

/// Manages embedded userspace Iroh QUIC transports on iOS (no NEPacketTunnelProvider / VPN permission).
/// Keeps local loopback proxy requests authenticated via per-runtime `X-Xopc-Link-Guard`.
actor XopcLinkTransport {
    static let localGuardHeader = "X-Xopc-Link-Guard"
    static let defaultRelayURLs = ["https://relay.xopc.ai/"]
    static let defaultDiscoveryURL = "https://discovery.xopc.ai/pkarr"
    static let defaultNetworkChangeDebounce: Duration = .milliseconds(350)
    static let defaultNetworkChangeFollowUpDelay: Duration = .milliseconds(1500)
    static let foregroundWakeThreshold: TimeInterval = 5
    static let backgroundSuppressThreshold: TimeInterval = 60

    static var isNativeAvailable: Bool {
        #if canImport(XopcLinkFFI)
            true
        #else
            false
        #endif
    }

    struct RuntimeKey: Hashable, Sendable {
        let relayURLs: [String]
        let discoveryURL: String

        /// Equivalent URLs (trailing slash, whitespace) must map to one runtime, otherwise two clients
        /// sharing a single EndpointId would be started and could evict each other on the relay.
        static func normalize(_ url: String) -> String {
            var text = url.trimmingCharacters(in: .whitespacesAndNewlines)
            while text.hasSuffix("/") {
                text.removeLast()
            }
            return text
        }

        init(relayURLs: [String], discoveryURL: String) {
            self.relayURLs = Array(Set(relayURLs.map(Self.normalize).filter { !$0.isEmpty })).sorted()
            self.discoveryURL = Self.normalize(discoveryURL)
        }

        init(for peer: P2pLinkInvitation) {
            self.init(
                relayURLs: [peer.relayUrl.absoluteString],
                discoveryURL: peer.discoveryUrl?.absoluteString ?? XopcLinkTransport.defaultDiscoveryURL
            )
        }
    }

    static func peerProxyPayload(for peer: P2pLinkInvitation) -> [String: Any] {
        var payload: [String: Any] = [
            "endpointId": peer.endpointId,
            "relayUrl": peer.relayUrl.absoluteString
        ]
        if !peer.directAddrs.isEmpty {
            payload["directAddrs"] = peer.directAddrs
        }
        return payload
    }

    private struct PeerProxyKey: Hashable, Sendable {
        let runtimeKey: RuntimeKey
        let endpointId: String
    }

    fileprivate final class FFIHandleBox: @unchecked Sendable {
        private let lock = NSLock()
        private var pointer: OpaquePointer?

        init(_ pointer: OpaquePointer) {
            self.pointer = pointer
        }

        /// The lock only guards the pointer slot. FFI calls run outside it so peers can dial concurrently;
        /// the Rust handle table makes a call racing `close` fail safely instead of touching freed memory.
        private func current() -> OpaquePointer? {
            lock.lock()
            defer { lock.unlock() }
            return pointer
        }

        func withPointer<T>(_ body: (OpaquePointer) throws -> T) throws -> T {
            guard let pointer = current() else {
                throw XopcLinkTransportError.runtimeFailed("XopcLinkTransport handle closed")
            }
            return try body(pointer)
        }

        func withPointerIfOpen<T>(_ body: (OpaquePointer) -> T) -> T? {
            guard let pointer = current() else { return nil }
            return body(pointer)
        }

        func closeIfOpen(_ closer: (OpaquePointer) -> Void) {
            lock.lock()
            let taken = pointer
            pointer = nil
            lock.unlock()
            if let taken {
                closer(taken)
            }
        }
    }

    fileprivate struct RuntimeEntry: Sendable {
        let handle: FFIHandleBox
        let clientEndpointId: String
        let localGuardToken: String
    }

    private static let keychainService = "ai.xopc.mobile.p2p-link"
    private static let keychainAccount = "iroh-client-secret-key"

    private let networkChangeDebounce: Duration
    private let networkChangeFollowUpDelay: Duration
    private let nowProvider: @Sendable () -> Date
    private let onNetworkChangedHook: (@Sendable () async -> Void)?

    private var runtimes: [RuntimeKey: RuntimeEntry] = [:]
    private var startingRuntimes: [RuntimeKey: Task<RuntimeEntry, Error>] = [:]
    private var cachedProxies: [PeerProxyKey: XopcLinkPeerProxy] = [:]
    private var cachedPeerDirectAddrs: [PeerProxyKey: [String]] = [:]
    private var pendingProxies: [PeerProxyKey: Task<XopcLinkPeerProxy, Error>] = [:]
    private var generation: UInt64 = 0
    private var pathMonitor: NWPathMonitor?
    private var networkChangeDebounceTask: Task<Void, Never>?
    private var networkChangeFollowUpTask: Task<Void, Never>?
    private var backgroundedAt: Date?
    private let monitorQueue = DispatchQueue(label: "ai.xopc.mobile.xopc-link.netmonitor")
    private let ffiQueue = DispatchQueue(label: "ai.xopc.mobile.xopc-link.ffi", qos: .userInitiated)
    /// Peer dialing blocks for up to 10s per call; it must not queue behind other peers (or runtime start/close).
    /// The Rust handle table is thread-safe, so these calls may run concurrently.
    private let peerQueue = DispatchQueue(
        label: "ai.xopc.mobile.xopc-link.peer", qos: .userInitiated, attributes: .concurrent
    )

    init(
        networkChangeDebounce: Duration = XopcLinkTransport.defaultNetworkChangeDebounce,
        networkChangeFollowUpDelay: Duration = XopcLinkTransport.defaultNetworkChangeFollowUpDelay,
        nowProvider: @escaping @Sendable () -> Date = Date.init,
        onNetworkChangedHook: (@Sendable () async -> Void)? = nil
    ) {
        self.networkChangeDebounce = networkChangeDebounce
        self.networkChangeFollowUpDelay = networkChangeFollowUpDelay
        self.nowProvider = nowProvider
        self.onNetworkChangedHook = onNetworkChangedHook
    }

    func start(
        relayURLs: [String] = XopcLinkTransport.defaultRelayURLs,
        discoveryURL: String = XopcLinkTransport.defaultDiscoveryURL
    ) async throws -> (clientEndpointId: String, localGuardToken: String) {
        let entry = try await startRuntime(for: RuntimeKey(relayURLs: relayURLs, discoveryURL: discoveryURL))
        return (entry.clientEndpointId, entry.localGuardToken)
    }

    func start(for peer: P2pLinkInvitation) async throws -> String {
        try await startRuntime(for: RuntimeKey(for: peer)).clientEndpointId
    }

    /// Warms the Iroh runtime and peer loopback proxy in the background so QUIC connection
    /// establishment and hole-punching begin before the first foreground request.
    func prewarm(for peer: P2pLinkInvitation) async {
        guard Self.isNativeAvailable else { return }
        _ = try? await ensurePeerProxy(for: peer)
    }

    func isPeerWarm(for peer: P2pLinkInvitation) async -> Bool {
        let key = RuntimeKey(for: peer)
        let proxyKey = PeerProxyKey(runtimeKey: key, endpointId: peer.endpointId)
        guard cachedProxies[proxyKey] != nil else { return false }
        return await peerPathSnapshot(for: peer) != nil
    }

    func ensurePeerProxy(for peer: P2pLinkInvitation) async throws -> XopcLinkPeerProxy {
        let key = RuntimeKey(for: peer)
        let entry = try await startRuntime(for: key)
        let proxyKey = PeerProxyKey(runtimeKey: key, endpointId: peer.endpointId)
        if let proxy = cachedProxies[proxyKey], cachedPeerDirectAddrs[proxyKey] == peer.directAddrs {
            return proxy
        }
        if let inflight = pendingProxies[proxyKey] {
            return try await inflight.value
        }
        #if canImport(XopcLinkFFI)
            let startGeneration = generation
            let data = try JSONSerialization.data(withJSONObject: Self.peerProxyPayload(for: peer))
            let jsonStr = String(bytes: data, encoding: .utf8) ?? "{}"
            let task = Self.makePeerProxyTask(queue: peerQueue, handleBox: entry.handle, jsonStr: jsonStr, guardToken: entry.localGuardToken)
            pendingProxies[proxyKey] = task
            defer { pendingProxies[proxyKey] = nil }
            let proxy = try await task.value
            guard generation == startGeneration, runtimes[key] != nil else { throw CancellationError() }
            try XopcLinkLoopback.register(proxy.localBaseURL, token: entry.localGuardToken)
            cachedProxies[proxyKey] = proxy
            cachedPeerDirectAddrs[proxyKey] = peer.directAddrs
            return proxy
        #else
            throw XopcLinkTransportError.runtimeFailed("XopcLinkFFI is unavailable in this build")
        #endif
    }

    func stop() async {
        generation &+= 1
        pathMonitor?.cancel()
        pathMonitor = nil
        cancelPendingNetworkChangeTasks()
        backgroundedAt = nil
        startingRuntimes.values.forEach { $0.cancel() }
        startingRuntimes.removeAll()
        pendingProxies.values.forEach { $0.cancel() }
        pendingProxies.removeAll()
        let proxies = Array(cachedProxies.values)
        cachedProxies.removeAll()
        cachedPeerDirectAddrs.removeAll()
        for proxy in proxies {
            XopcLinkLoopback.unregister(proxy.localBaseURL)
        }
        let entries = Array(runtimes.values)
        runtimes.removeAll()
        for entry in entries {
            XopcLinkLoopback.unregister(token: entry.localGuardToken)
        }
        #if canImport(XopcLinkFFI)
            let handles = entries.map(\.handle)
            guard !handles.isEmpty else { return }
            await Self.runOnQueue(ffiQueue) {
                for box in handles {
                    box.closeIfOpen(xopc_link_client_close)
                }
            }
        #endif
    }

    private func startRuntime(for key: RuntimeKey) async throws -> RuntimeEntry {
        if let existing = runtimes[key] {
            return existing
        }
        if let inflight = startingRuntimes[key] {
            return try await inflight.value
        }
        #if canImport(XopcLinkFFI)
            let startGeneration = generation
            let configObject: [String: Any] = try [
                "secretKeyHex": Self.loadOrCreateSecretKeyHex(),
                "relayUrls": key.relayURLs,
                "discoveryUrl": key.discoveryURL,
                "disableRelays": false
            ]
            let configJSON = try String(bytes: JSONSerialization.data(withJSONObject: configObject), encoding: .utf8) ?? "{}"
            let task = Self.makeStartTask(queue: ffiQueue, configJSON: configJSON)
            startingRuntimes[key] = task
            defer { startingRuntimes[key] = nil }
            let entry = try await task.value
            guard generation == startGeneration else {
                await Self.runOnQueue(ffiQueue) { entry.handle.closeIfOpen(xopc_link_client_close) }
                throw CancellationError()
            }
            runtimes[key] = entry
            ensureNetworkMonitorStarted()
            return entry
        #else
            throw XopcLinkTransportError.runtimeFailed("XopcLinkFFI is unavailable in this build")
        #endif
    }

    private func ensureNetworkMonitorStarted() {
        guard pathMonitor == nil else { return }
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] _ in
            guard let self else { return }
            Task { await self.scheduleNetworkChangeNotification() }
        }
        monitor.start(queue: monitorQueue)
        pathMonitor = monitor
    }

    private struct PathEnvelope: Decodable { let ok: Bool; let path: XopcLinkPathSnapshot? }
    private struct StartEnvelope: Decodable { let ok: Bool; let clientEndpointId: String?; let localGuardToken: String? }
    private struct ProxyEnvelope: Decodable { let ok: Bool; let localBaseUrl: String?; let localWsUrl: String? }
}

extension XopcLinkTransport {
    /// Opens a Voice Protocol v4 QUIC-Opus media session against the active `XopcLinkHandle` for `peer`,
    /// keeping the raw link handle confined to the synchronous FFI closure inside `XopcLinkTransport`.
    func openVoiceMediaBridge(
        for peer: P2pLinkInvitation,
        config: XopcVoiceMediaConfig
    ) async throws -> XopcVoiceMediaBridge {
        let key = RuntimeKey(for: peer)
        let entry = try await startRuntime(for: key)
        #if canImport(XopcLinkFFI)
            let startGeneration = generation
            let bridge = try await Self.runOnQueue(peerQueue) {
                try entry.handle.withPointer { linkPointer in
                    try XopcVoiceMediaBridge.open(linkHandle: linkPointer, config: config)
                }
            }
            guard generation == startGeneration, runtimes[key] != nil else {
                bridge.close()
                throw CancellationError()
            }
            return bridge
        #else
            throw XopcVoiceMediaBridgeError.ffiUnavailable
        #endif
    }

    /// Clears a cached loopback proxy entry and its guard so the next resolve recreates it cleanly.
    func invalidatePeerProxy(endpointId: String) {
        let matchingPending = pendingProxies.keys.filter { $0.endpointId == endpointId }
        for key in matchingPending {
            pendingProxies.removeValue(forKey: key)?.cancel()
        }
        let matchingCached = cachedProxies.keys.filter { $0.endpointId == endpointId }
        for key in matchingCached {
            cachedPeerDirectAddrs.removeValue(forKey: key)
            if let removed = cachedProxies.removeValue(forKey: key) {
                XopcLinkLoopback.unregister(removed.localBaseURL)
            }
        }
    }

    /// Clears any cached loopback proxy matching a local proxy URL after a loopback connection error.
    func invalidatePeerProxy(for url: URL) {
        guard let targetOrigin = XopcLinkLoopback.origin(of: url) else { return }
        let matchingKeys = cachedProxies.compactMap { key, proxy -> PeerProxyKey? in
            XopcLinkLoopback.origin(of: proxy.localBaseURL) == targetOrigin ? key : nil
        }
        for key in matchingKeys {
            pendingProxies.removeValue(forKey: key)?.cancel()
            cachedPeerDirectAddrs.removeValue(forKey: key)
            if let removed = cachedProxies.removeValue(forKey: key) {
                XopcLinkLoopback.unregister(removed.localBaseURL)
            }
        }
    }

    func cachedPeerProxy(for peer: P2pLinkInvitation) -> XopcLinkPeerProxy? {
        cachedProxies[PeerProxyKey(runtimeKey: RuntimeKey(for: peer), endpointId: peer.endpointId)]
    }

    func seedPeerProxyForTesting(_ proxy: XopcLinkPeerProxy, for peer: P2pLinkInvitation) throws {
        try XopcLinkLoopback.register(proxy.localBaseURL, token: proxy.localGuardToken)
        let key = PeerProxyKey(runtimeKey: RuntimeKey(for: peer), endpointId: peer.endpointId)
        cachedProxies[key] = proxy
        cachedPeerDirectAddrs[key] = peer.directAddrs
    }

    func handleSceneDidEnterBackground() {
        if backgroundedAt == nil {
            backgroundedAt = nowProvider()
        }
    }

    func handleSceneWillEnterForeground() {
        let departedAt = backgroundedAt
        backgroundedAt = nil
        guard let departedAt,
              nowProvider().timeIntervalSince(departedAt) > Self.foregroundWakeThreshold
        else { return }
        scheduleNetworkChangeNotification()
    }

    /// Coalesces rapid interface transitions with a 350ms debounce and schedules a 1.5s follow-up probe
    /// so cellular IPv6 / route-table stabilization completes and QUIC migrates cleanly.
    func scheduleNetworkChangeNotification() {
        if isBackgroundProbeSuppressed() {
            cancelPendingNetworkChangeTasks()
            return
        }
        cancelPendingNetworkChangeTasks()
        let scheduledGeneration = generation
        let debounce = networkChangeDebounce
        networkChangeDebounceTask = Task { [weak self] in
            do {
                try await Task.sleep(for: debounce)
            } catch {
                return
            }
            guard !Task.isCancelled, let self else { return }
            await executeDebouncedNetworkChange(expectedGeneration: scheduledGeneration)
        }
    }

    func notifyNetworkChanged() async {
        await onNetworkChangedHook?()
        #if canImport(XopcLinkFFI)
            let handles = runtimes.values.map(\.handle)
            guard !handles.isEmpty else { return }
            await Self.runOnQueue(ffiQueue) {
                for box in handles {
                    box.withPointerIfOpen { pointer in
                        if let ptr = xopc_link_client_network_changed(pointer) {
                            xopc_link_string_free(ptr)
                        }
                    }
                }
            }
        #endif
    }

    func peerPathSnapshot(for peer: P2pLinkInvitation) async -> XopcLinkPathSnapshot? {
        await peerPathSnapshot(endpointId: peer.endpointId)
    }

    func peerPathSnapshot(endpointId: String) async -> XopcLinkPathSnapshot? {
        #if canImport(XopcLinkFFI)
            let matchedRuntimeKeys = Set(cachedProxies.keys.filter { $0.endpointId == endpointId }.map(\.runtimeKey))
            let candidateBoxes: [FFIHandleBox] = if !matchedRuntimeKeys.isEmpty {
                matchedRuntimeKeys.compactMap { runtimes[$0]?.handle }
            } else {
                runtimes.values.map(\.handle)
            }
            guard !candidateBoxes.isEmpty else { return nil }
            return await Self.runOnQueue(peerQueue) {
                for box in candidateBoxes {
                    if let snapshot = Self.queryPeerPath(box: box, endpointId: endpointId) {
                        return snapshot
                    }
                }
                return nil
            }
        #else
            return nil
        #endif
    }

    private func isBackgroundProbeSuppressed() -> Bool {
        guard let backgroundedAt else { return false }
        return nowProvider().timeIntervalSince(backgroundedAt) > Self.backgroundSuppressThreshold
    }

    func cancelPendingNetworkChangeTasks() {
        networkChangeDebounceTask?.cancel()
        networkChangeDebounceTask = nil
        networkChangeFollowUpTask?.cancel()
        networkChangeFollowUpTask = nil
    }

    private func executeDebouncedNetworkChange(expectedGeneration: UInt64) async {
        networkChangeDebounceTask = nil
        guard generation == expectedGeneration, !isBackgroundProbeSuppressed() else { return }
        await notifyNetworkChanged()
        guard generation == expectedGeneration, !isBackgroundProbeSuppressed() else { return }
        let followUpDelay = networkChangeFollowUpDelay
        networkChangeFollowUpTask?.cancel()
        networkChangeFollowUpTask = Task { [weak self] in
            do {
                try await Task.sleep(for: followUpDelay)
            } catch {
                return
            }
            guard !Task.isCancelled, let self else { return }
            await executeFollowUpNetworkChange(expectedGeneration: expectedGeneration)
        }
    }

    private func executeFollowUpNetworkChange(expectedGeneration: UInt64) async {
        networkChangeFollowUpTask = nil
        guard generation == expectedGeneration, !isBackgroundProbeSuppressed() else { return }
        await notifyNetworkChanged()
    }
}

private extension XopcLinkTransport {
    #if canImport(XopcLinkFFI)
        static func consumeFFIString(_ ptr: UnsafeMutablePointer<CChar>?) -> String {
            guard let ptr else { return "{}" }
            defer { xopc_link_string_free(ptr) }
            return String(cString: ptr)
        }

        static func makeStartTask(queue: DispatchQueue, configJSON: String) -> Task<RuntimeEntry, Error> {
            Task<RuntimeEntry, Error> {
                try await runOnQueue(queue) {
                    var outPtr: UnsafeMutablePointer<CChar>?
                    let rawHandle = configJSON.withCString { xopc_link_client_start($0, &outPtr) }
                    let responseText = consumeFFIString(outPtr)
                    guard let rawHandle,
                          let envelope = try? JSONDecoder().decode(StartEnvelope.self, from: Data(responseText.utf8)),
                          envelope.ok,
                          let endpointId = envelope.clientEndpointId,
                          let guardToken = envelope.localGuardToken
                    else {
                        if let rawHandle {
                            xopc_link_client_close(rawHandle)
                        }
                        throw XopcLinkTransportError.runtimeFailed(responseText)
                    }
                    return RuntimeEntry(
                        handle: FFIHandleBox(rawHandle),
                        clientEndpointId: endpointId,
                        localGuardToken: guardToken
                    )
                }
            }
        }

        static func makePeerProxyTask(
            queue: DispatchQueue, handleBox: FFIHandleBox, jsonStr: String, guardToken: String
        ) -> Task<XopcLinkPeerProxy, Error> {
            Task<XopcLinkPeerProxy, Error> {
                try await runOnQueue(queue) {
                    try handleBox.withPointer { pointer in
                        let text = consumeFFIString(jsonStr.withCString { xopc_link_client_ensure_peer_proxy(pointer, $0) })
                        guard let envelope = try? JSONDecoder().decode(ProxyEnvelope.self, from: Data(text.utf8)),
                              envelope.ok,
                              let baseURL = envelope.localBaseUrl.flatMap(URL.init(string:)),
                              let wsURL = envelope.localWsUrl.flatMap(URL.init(string:))
                        else { throw XopcLinkTransportError.runtimeFailed(text) }
                        return XopcLinkPeerProxy(localBaseURL: baseURL, localWsURL: wsURL, localGuardToken: guardToken)
                    }
                }
            }
        }

        static func queryPeerPath(box: FFIHandleBox, endpointId: String) -> XopcLinkPathSnapshot? {
            box.withPointerIfOpen { pointer in
                let text = consumeFFIString(endpointId.withCString { xopc_link_client_peer_path(pointer, $0) })
                guard let envelope = try? JSONDecoder().decode(PathEnvelope.self, from: Data(text.utf8)),
                      envelope.ok
                else { return nil }
                return envelope.path
            } ?? nil
        }
    #endif

    static func runOnQueue<T: Sendable>(
        _ queue: DispatchQueue,
        _ work: @escaping @Sendable () throws -> T
    ) async throws -> T {
        try await withCheckedThrowingContinuation { continuation in
            queue.async {
                do { try continuation.resume(returning: work()) }
                catch { continuation.resume(throwing: error) }
            }
        }
    }

    static func runOnQueue<T: Sendable>(
        _ queue: DispatchQueue,
        _ work: @escaping @Sendable () -> T
    ) async -> T {
        await withCheckedContinuation { continuation in
            queue.async { continuation.resume(returning: work()) }
        }
    }

    static func loadOrCreateSecretKeyHex() throws -> String {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: keychainAccount,
            kSecReturnData as String: true
        ]
        var result: AnyObject?
        let readStatus = SecItemCopyMatching(query as CFDictionary, &result)
        if readStatus == errSecSuccess,
           let data = result as? Data,
           let existing = String(data: data, encoding: .utf8),
           XopcLinkLoopback.isValidHex64(existing)
        {
            return existing
        }
        guard readStatus == errSecItemNotFound || readStatus == errSecSuccess else {
            throw XopcLinkTransportError.runtimeFailed("Could not read transport identity: \(readStatus)")
        }
        return try createAndStoreSecretKeyHex()
    }

    static func createAndStoreSecretKeyHex() throws -> String {
        var bytes = [UInt8](repeating: 0, count: 32)
        let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        guard status == errSecSuccess else {
            throw XopcLinkTransportError.runtimeFailed("SecRandomCopyBytes failed: \(status)")
        }
        let hex = bytes.map { String(format: "%02x", $0) }.joined()
        let identityQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: keychainAccount
        ]
        let attributes: [String: Any] = [
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: Data(hex.utf8)
        ]
        let addQuery = identityQuery.merging(attributes) { _, new in new }
        var writeStatus = SecItemAdd(addQuery as CFDictionary, nil)
        if writeStatus == errSecDuplicateItem {
            writeStatus = SecItemUpdate(identityQuery as CFDictionary, attributes as CFDictionary)
            if writeStatus != errSecSuccess {
                SecItemDelete(identityQuery as CFDictionary)
                writeStatus = SecItemAdd(addQuery as CFDictionary, nil)
            }
        }
        guard writeStatus == errSecSuccess else {
            throw XopcLinkTransportError.runtimeFailed("Could not save transport identity: \(writeStatus)")
        }
        return hex
    }
}
