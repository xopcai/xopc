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
}

struct XopcLinkPathSnapshot: Codable, Sendable {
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

        init(relayURLs: [String], discoveryURL: String) {
            let normalizedRelays = Array(Set(
                relayURLs
                    .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                    .filter { !$0.isEmpty }
            )).sorted()
            self.relayURLs = normalizedRelays
            self.discoveryURL = discoveryURL.trimmingCharacters(in: .whitespacesAndNewlines)
        }

        init(for peer: P2pLinkInvitation) {
            self.init(
                relayURLs: [peer.relayUrl.absoluteString],
                discoveryURL: peer.discoveryUrl?.absoluteString ?? XopcLinkTransport.defaultDiscoveryURL
            )
        }
    }

    static func peerProxyPayload(for peer: P2pLinkInvitation) -> [String: String] {
        [
            "endpointId": peer.endpointId,
            "relayUrl": peer.relayUrl.absoluteString
        ]
    }

    private struct PeerProxyKey: Hashable, Sendable {
        let runtimeKey: RuntimeKey
        let endpointId: String
    }

    fileprivate final class FFIHandleBox: @unchecked Sendable {
        private var pointer: OpaquePointer?

        init(_ pointer: OpaquePointer) {
            self.pointer = pointer
        }

        func withPointer<T>(_ body: (OpaquePointer) throws -> T) throws -> T {
            guard let pointer else {
                throw XopcLinkTransportError.runtimeFailed("XopcLinkTransport handle closed")
            }
            return try body(pointer)
        }

        func withPointerIfOpen<T>(_ body: (OpaquePointer) -> T) -> T? {
            guard let pointer else { return nil }
            return body(pointer)
        }

        func closeIfOpen(_ closer: (OpaquePointer) -> Void) {
            guard let pointer else { return }
            self.pointer = nil
            closer(pointer)
        }
    }

    fileprivate struct RuntimeEntry: Sendable {
        let handle: FFIHandleBox
        let clientEndpointId: String
        let localGuardToken: String
        var proxies: [String: XopcLinkPeerProxy] = [:]
    }

    private static let keychainService = "ai.xopc.mobile.p2p-link"
    private static let keychainAccount = "iroh-client-secret-key"

    private var runtimes: [RuntimeKey: RuntimeEntry] = [:]
    private var startingRuntimes: [RuntimeKey: Task<RuntimeEntry, Error>] = [:]
    private var pendingProxies: [PeerProxyKey: Task<XopcLinkPeerProxy, Error>] = [:]
    private var generation: UInt64 = 0
    private var pathMonitor: NWPathMonitor?
    private let monitorQueue = DispatchQueue(label: "ai.xopc.mobile.xopc-link.netmonitor")
    private let ffiQueue = DispatchQueue(label: "ai.xopc.mobile.xopc-link.ffi", qos: .userInitiated)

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

    func ensurePeerProxy(for peer: P2pLinkInvitation) async throws -> XopcLinkPeerProxy {
        let key = RuntimeKey(for: peer)
        let entry = try await startRuntime(for: key)
        if let proxy = runtimes[key]?.proxies[peer.endpointId] {
            return proxy
        }
        let proxyKey = PeerProxyKey(runtimeKey: key, endpointId: peer.endpointId)
        if let inflight = pendingProxies[proxyKey] {
            return try await inflight.value
        }
        #if canImport(XopcLinkFFI)
            let startGeneration = generation
            let data = try JSONSerialization.data(withJSONObject: Self.peerProxyPayload(for: peer))
            let jsonStr = String(bytes: data, encoding: .utf8) ?? "{}"
            let task = Self.makePeerProxyTask(queue: ffiQueue, handleBox: entry.handle, jsonStr: jsonStr, guardToken: entry.localGuardToken)
            pendingProxies[proxyKey] = task
            defer { pendingProxies[proxyKey] = nil }
            let proxy = try await task.value
            guard generation == startGeneration, runtimes[key] != nil else { throw CancellationError() }
            try XopcLinkLoopback.register(proxy.localBaseURL, token: entry.localGuardToken)
            runtimes[key]?.proxies[peer.endpointId] = proxy
            return proxy
        #else
            throw XopcLinkTransportError.runtimeFailed("XopcLinkFFI is unavailable in this build")
        #endif
    }

    func notifyNetworkChanged() async {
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

    func peerPathSnapshot(endpointId: String) async -> XopcLinkPathSnapshot? {
        #if canImport(XopcLinkFFI)
            let candidateBoxes: [FFIHandleBox] = if let matched = runtimes.values.first(where: { $0.proxies[endpointId] != nil }) {
                [matched.handle]
            } else {
                runtimes.values.map(\.handle)
            }
            guard !candidateBoxes.isEmpty else { return nil }
            return await Self.runOnQueue(ffiQueue) {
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

    func stop() async {
        generation &+= 1
        pathMonitor?.cancel()
        pathMonitor = nil
        startingRuntimes.values.forEach { $0.cancel() }
        startingRuntimes.removeAll()
        pendingProxies.values.forEach { $0.cancel() }
        pendingProxies.removeAll()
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
            Task { await self.notifyNetworkChanged() }
        }
        monitor.start(queue: monitorQueue)
        pathMonitor = monitor
    }

    private struct PathEnvelope: Decodable { let ok: Bool; let path: XopcLinkPathSnapshot? }
    private struct StartEnvelope: Decodable { let ok: Bool; let clientEndpointId: String?; let localGuardToken: String? }
    private struct ProxyEnvelope: Decodable { let ok: Bool; let localBaseUrl: String?; let localWsUrl: String? }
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
