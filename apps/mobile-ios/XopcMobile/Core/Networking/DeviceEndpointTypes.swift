import CryptoKit
import Foundation
import Security

struct DeviceEndpointHostKey: Hashable, Sendable {
    let baseURL: URL
    let localIdentity: String?

    init(configuration: GatewayConfiguration) {
        baseURL = configuration.baseURL
        localIdentity = configuration.localIdentity
    }
}

actor DeviceEndpointPool {
    static let shared = DeviceEndpointPool()
    private var hosts: [DeviceEndpointHostKey: DeviceEndpointHost] = [:]
    private var networkEnvironmentHandler: (@Sendable (String, NetworkEnvironment) async -> Void)?
    private var routeFailureHandler: (@Sendable (String, NetworkEnvironment) async -> Void)?

    init() {}

    func setRouteHandlers(
        onNetworkEnvironmentChanged: (@Sendable (String, NetworkEnvironment) async -> Void)?,
        onRouteFailure: (@Sendable (String, NetworkEnvironment) async -> Void)?
    ) {
        networkEnvironmentHandler = onNetworkEnvironmentChanged
        routeFailureHandler = onRouteFailure
    }

    func notifyNetworkEnvironmentChanged(profileID: String, environment: NetworkEnvironment) {
        guard let handler = networkEnvironmentHandler else { return }
        Task { await handler(profileID, environment) }
    }

    func notifyRouteFailure(profileID: String, environment: NetworkEnvironment) {
        guard let handler = routeFailureHandler else { return }
        Task { await handler(profileID, environment) }
    }

    func host(for client: GatewayClient) async -> DeviceEndpointHost {
        let configuration = client.configuration
        let key = DeviceEndpointHostKey(configuration: configuration)
        if let existing = hosts[key], await !existing.retired {
            await existing.updateClient(client)
            return existing
        }
        var removed = hosts.keys.filter { existingKey in
            existingKey.baseURL == configuration.baseURL
                || (configuration.localIdentity != nil && existingKey.localIdentity == configuration.localIdentity)
        }.compactMap { hosts.removeValue(forKey: $0) }
        if hosts.count >= 8, let evictedKey = hosts.keys.first, let evicted = hosts.removeValue(forKey: evictedKey) {
            removed.append(evicted)
        }
        let host = DeviceEndpointHost(client: client)
        hosts[key] = host
        for displaced in removed {
            await displaced.stop()
        }
        return host
    }

    func activeHostCount() -> Int {
        hosts.count
    }

    func origin(for client: GatewayClient) async throws -> DeviceEndpointOrigin {
        let host = await host(for: client)
        return try await host.origin()
    }

    func notifyAppLifecycle(active: Bool, background: Bool) async {
        for host in hosts.values {
            await host.onAppLifecycleChanged(active: active, background: background)
        }
    }

    func isProfileIdleForRouteMigration(profileID: String) async -> Bool {
        let matching = hosts.filter { $0.key.localIdentity == profileID }.map(\.value)
        for host in matching where await !host.isIdleForRouteMigration {
            return false
        }
        return true
    }

    func isProfileRealtimeOnP2p(profileID: String) async -> Bool {
        guard let host = hosts.first(where: { $0.key.localIdentity == profileID })?.value,
              await !host.retired,
              await host.socket != nil
        else { return true }
        return await host.liveSocketIsP2p
    }

    func migrateProfileToPreferredClientIfIdle(profileID: String, nextClient: GatewayClient) async -> Bool {
        guard let existingKey = hosts.keys.first(where: { $0.localIdentity == profileID }),
              let host = hosts[existingKey],
              await !host.retired
        else { return false }
        let nextKey = DeviceEndpointHostKey(configuration: nextClient.configuration)
        let migrated = await host.migrateToPreferredRouteIfIdle(nextClient)
        if existingKey != nextKey {
            hosts.removeValue(forKey: existingKey)
            hosts[nextKey] = host
        }
        return migrated
    }
}

struct DeviceEndpointOrigin: Encodable, Sendable {
    let type = "endpoint"
    let endpointId: String
    let token: String
    var supportsMultiQuestion = false

    private enum CodingKeys: String, CodingKey {
        case type, endpointId, token
    }
}

struct DeviceCompatibility: Decodable {
    let deviceId: String?
    let clarificationVersions: [Int]?
    let deviceLocationTasksV1: Bool?
    let mobileDeviceDataToolsV1: Bool?
    let mobileExtendedDeviceDataToolsV1: Bool?
    let deviceStateToolsV1: Bool?

    var catalogJson: String {
        if deviceStateToolsV1 != true {
            return "[]"
        }
        if mobileDeviceDataToolsV1 == true {
            return mobileExtendedDeviceDataToolsV1 == true ? DeviceToolCatalog.deviceDataJson : DeviceToolCatalog.baseDeviceDataJson
        }
        if deviceLocationTasksV1 == true, mobileExtendedDeviceDataToolsV1 == true {
            return DeviceToolCatalog.json
        }
        return DeviceToolCatalog.stateJson
    }
}

extension Data {
    func base64URL() -> String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
}

extension DeviceEndpointHost {
    static func signingKey() throws -> P256.Signing.PrivateKey {
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "ai.xopc.device-tools",
                                    kSecAttrAccount as String: "endpoint-p256", kSecReturnData as String: true]
        var result: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &result)
        if status == errSecSuccess, let data = result as? Data {
            return try P256.Signing.PrivateKey(rawRepresentation: data)
        }
        guard status == errSecItemNotFound else { throw GatewayClientError.server("无法读取设备身份") }
        let key = P256.Signing.PrivateKey()
        var item = query; item.removeValue(forKey: kSecReturnData as String)
        item[kSecValueData as String] = key.rawRepresentation
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        guard SecItemAdd(item as CFDictionary, nil) == errSecSuccess else { throw GatewayClientError.server("无法保存设备身份") }
        return key
    }
}
