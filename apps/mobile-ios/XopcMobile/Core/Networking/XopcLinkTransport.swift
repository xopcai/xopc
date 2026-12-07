import Foundation
import Network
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

enum XopcLinkTransportError: LocalizedError {
    case nativeLibraryUnavailable
    case runtimeFailed(String)

    var errorDescription: String? {
        switch self {
        case .nativeLibraryUnavailable:
            "XopcLinkFFI.xcframework is not linked in this build."
        case let .runtimeFailed(message):
            "XOPC Link runtime error: \(message)"
        }
    }
}

/// Manages the embedded userspace Iroh QUIC transport on iOS (no NEPacketTunnelProvider / VPN permission).
/// Keeps local loopback proxy requests authenticated via per-launch `X-Xopc-Link-Guard`.
actor XopcLinkTransport {
    static let localGuardHeader = "X-Xopc-Link-Guard"
    static let defaultRelayURLs = ["https://relay.xopc.ai/"]
    static let defaultDiscoveryURL = "https://discovery.xopc.ai/pkarr"

    private static let keychainService = "ai.xopc.mobile.p2p-link"
    private static let keychainAccount = "iroh-client-secret-key"

    #if canImport(XopcLinkFFI)
        private var handle: OpaquePointer?
    #endif
    private var clientEndpointId: String?
    private var localGuardToken: String?
    private var pathMonitor: NWPathMonitor?
    private let monitorQueue = DispatchQueue(label: "ai.xopc.mobile.xopc-link.netmonitor")

    var isNativeAvailable: Bool {
        #if canImport(XopcLinkFFI)
            return true
        #else
            return false
        #endif
    }

    func start(
        relayURLs: [String] = XopcLinkTransport.defaultRelayURLs,
        discoveryURL: String = XopcLinkTransport.defaultDiscoveryURL
    ) throws -> (clientEndpointId: String, localGuardToken: String) {
        if let id = clientEndpointId, let token = localGuardToken {
            return (id, token)
        }
        #if canImport(XopcLinkFFI)
            let secretKeyHex = try loadOrCreateSecretKeyHex()
            let configObject: [String: Any] = [
                "secretKeyHex": secretKeyHex,
                "relayUrls": relayURLs,
                "discoveryUrl": discoveryURL,
                "disableRelays": false
            ]
            let configData = try JSONSerialization.data(withJSONObject: configObject)
            let configJSON = String(bytes: configData, encoding: .utf8) ?? "{}"
            var outPtr: UnsafeMutablePointer<CChar>?
            let rawHandle = configJSON.withCString { cStr in
                xopc_link_client_start(cStr, &outPtr)
            }
            defer {
                if let outPtr {
                    xopc_link_string_free(outPtr)
                }
            }
            let responseText = outPtr.map { String(cString: $0) } ?? "{}"
            guard let rawHandle,
                  let respData = responseText.data(using: .utf8),
                  let json = try? JSONSerialization.jsonObject(with: respData) as? [String: Any],
                  json["ok"] as? Bool == true,
                  let endpointId = json["clientEndpointId"] as? String,
                  let guardToken = json["localGuardToken"] as? String
            else {
                throw XopcLinkTransportError.runtimeFailed(responseText)
            }
            handle = rawHandle
            clientEndpointId = endpointId
            localGuardToken = guardToken
            startNetworkMonitor()
            return (endpointId, guardToken)
        #else
            throw XopcLinkTransportError.nativeLibraryUnavailable
        #endif
    }

    func ensurePeerProxy(for peer: P2pLinkInvitation) throws -> XopcLinkPeerProxy {
        #if canImport(XopcLinkFFI)
            guard let handle, let guardToken = localGuardToken else {
                throw XopcLinkTransportError.runtimeFailed("XopcLinkTransport not started")
            }
            let payload: [String: Any] = [
                "endpointId": peer.endpointId,
                "relayUrl": peer.relayUrl.absoluteString
            ]
            let data = try JSONSerialization.data(withJSONObject: payload)
            let jsonStr = String(bytes: data, encoding: .utf8) ?? "{}"
            let resultPtr = jsonStr.withCString { xopc_link_client_ensure_peer_proxy(handle, $0) }
            defer {
                if let resultPtr {
                    xopc_link_string_free(resultPtr)
                }
            }
            let text = resultPtr.map { String(cString: $0) } ?? "{}"
            guard let respData = text.data(using: .utf8),
                  let parsed = try? JSONSerialization.jsonObject(with: respData) as? [String: Any],
                  parsed["ok"] as? Bool == true,
                  let baseStr = parsed["localBaseUrl"] as? String,
                  let wsStr = parsed["localWsUrl"] as? String,
                  let baseURL = URL(string: baseStr),
                  let wsURL = URL(string: wsStr)
            else {
                throw XopcLinkTransportError.runtimeFailed(text)
            }
            return XopcLinkPeerProxy(localBaseURL: baseURL, localWsURL: wsURL, localGuardToken: guardToken)
        #else
            throw XopcLinkTransportError.nativeLibraryUnavailable
        #endif
    }

    func notifyNetworkChanged() {
        #if canImport(XopcLinkFFI)
            guard let handle else { return }
            if let ptr = xopc_link_client_network_changed(handle) {
                xopc_link_string_free(ptr)
            }
        #endif
    }

    func peerPathSnapshot(endpointId: String) -> XopcLinkPathSnapshot? {
        #if canImport(XopcLinkFFI)
            guard let handle else { return nil }
            let ptr = endpointId.withCString { xopc_link_client_peer_path(handle, $0) }
            defer {
                if let ptr {
                    xopc_link_string_free(ptr)
                }
            }
            guard let ptr,
                  let data = String(cString: ptr).data(using: .utf8),
                  let envelope = try? JSONDecoder().decode(PathEnvelope.self, from: data),
                  envelope.ok
            else { return nil }
            return envelope.path
        #else
            return nil
        #endif
    }

    /// Injects `X-Xopc-Link-Guard` strictly for local loopback proxy requests.
    func applyLocalGuard(to request: inout URLRequest) {
        guard let token = localGuardToken,
              let host = request.url?.host,
              host == "127.0.0.1"
        else { return }
        request.setValue(token, forHTTPHeaderField: Self.localGuardHeader)
    }

    func stop() {
        pathMonitor?.cancel()
        pathMonitor = nil
        #if canImport(XopcLinkFFI)
            if let handle {
                xopc_link_client_close(handle)
                self.handle = nil
            }
        #endif
        localGuardToken = nil
    }

    private func startNetworkMonitor() {
        pathMonitor?.cancel()
        let monitor = NWPathMonitor()
        monitor.pathUpdateHandler = { [weak self] _ in
            guard let self else { return }
            Task { await self.notifyNetworkChanged() }
        }
        monitor.start(queue: monitorQueue)
        pathMonitor = monitor
    }

    private func loadOrCreateSecretKeyHex() throws -> String {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.keychainService,
            kSecAttrAccount as String: Self.keychainAccount,
            kSecReturnData as String: true
        ]
        var result: AnyObject?
        if SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
           let data = result as? Data,
           let existing = String(data: data, encoding: .utf8),
           existing.count == 64
        {
            return existing
        }

        var bytes = [UInt8](repeating: 0, count: 32)
        let status = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        guard status == errSecSuccess else {
            throw XopcLinkTransportError.runtimeFailed("SecRandomCopyBytes failed: \(status)")
        }
        let hex = bytes.map { String(format: "%02x", $0) }.joined()
        let addQuery: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.keychainService,
            kSecAttrAccount as String: Self.keychainAccount,
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
            kSecValueData as String: Data(hex.utf8)
        ]
        SecItemDelete(query as CFDictionary)
        SecItemAdd(addQuery as CFDictionary, nil)
        return hex
    }

    private struct PathEnvelope: Decodable {
        let ok: Bool
        let path: XopcLinkPathSnapshot?
    }
}
