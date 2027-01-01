// swiftlint:disable file_length
import CryptoKit
import Foundation
import Network
import Security

enum NetworkEnvironment: String, Equatable, Sendable {
    case wifi
    case cellular
    case other

    static func from(_ path: NWPath?) -> NetworkEnvironment {
        guard let path else { return .other }
        if path.usesInterfaceType(.wifi) || path.usesInterfaceType(.wiredEthernet) {
            return .wifi
        }
        if path.usesInterfaceType(.cellular) {
            return .cellular
        }
        return .other
    }

    func routeProbeDelay(recovering: Bool) -> Duration {
        recovering ? .milliseconds(350) : happyEyeballsDelay
    }

    var happyEyeballsDelay: Duration {
        switch self {
        case .wifi: .milliseconds(1500)
        case .cellular: .milliseconds(700)
        case .other: .milliseconds(1500)
        }
    }
}

struct P2pLinkInvitation: Codable, Equatable, Sendable {
    let endpointId: String
    let relayUrl: URL
    let discoveryUrl: URL?
    let directAddrs: [String]

    init(
        endpointId: String,
        relayUrl: URL,
        discoveryUrl: URL? = nil,
        directAddrs: [String] = []
    ) {
        self.endpointId = endpointId
        self.relayUrl = relayUrl
        self.discoveryUrl = discoveryUrl
        self.directAddrs = directAddrs
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        endpointId = try container.decode(String.self, forKey: .endpointId)
        relayUrl = try container.decode(URL.self, forKey: .relayUrl)
        discoveryUrl = try container.decodeIfPresent(URL.self, forKey: .discoveryUrl)
        directAddrs = try container.decodeIfPresent([String].self, forKey: .directAddrs) ?? []
    }

    var routeURL: URL {
        URL(string: "xopc-p2p://\(endpointId)")!
    }
}

struct GatewayPairingInvitation: Codable, Sendable {
    let version: Int
    let pairingID: String
    let pairingToken: String
    let gatewayID: String
    let gatewayPublicKey: String
    let origins: [URL]
    let p2pLink: P2pLinkInvitation?
    let expiresAt: Date

    init(
        version: Int = 4,
        pairingID: String,
        pairingToken: String,
        gatewayID: String,
        gatewayPublicKey: String,
        origins: [URL],
        p2pLink: P2pLinkInvitation? = nil,
        expiresAt: Date
    ) {
        self.version = version
        self.pairingID = pairingID
        self.pairingToken = pairingToken
        self.gatewayID = gatewayID
        self.gatewayPublicKey = gatewayPublicKey
        self.origins = origins
        self.p2pLink = p2pLink
        self.expiresAt = expiresAt
    }

    static let linkPrefix = "https://link.xopc.ai/c#"

    static func isPairingLink(_ link: String) -> Bool {
        link.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix(linkPrefix)
    }

    static func isCloudDownloadURL(_ link: String) -> Bool {
        let trimmed = link.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.hasPrefix(linkPrefix),
              let url = URL(string: trimmed),
              let host = url.host?.lowercased()
        else {
            return false
        }
        return host == "xopc.ai" || host == "www.xopc.ai"
    }

    static func parse(_ link: String, allowExpired: Bool = false) throws -> Self {
        let prefix = linkPrefix
        let text = link.trimmingCharacters(in: .whitespacesAndNewlines)
        if Self.isCloudDownloadURL(text) {
            throw GatewayPairingError.cloudDownloadQR
        }
        guard text.hasPrefix(prefix), text.count <= 16384,
              let data = Data(base64URL: String(text.dropFirst(prefix.count))), data.count >= 102
        else { throw GatewayPairingError.invalidInvitation }
        var reader = BinaryInvitationReader(bytes: [UInt8](data))
        let version = try Int(reader.take(1)[0])
        guard version == 4 || version == 5 else { throw GatewayPairingError.invalidInvitation }
        let pairingID = try uuid(reader.take(16))
        let secret = try Data(reader.take(32)).base64URLEncodedString()
        let gatewayID = try uuid(reader.take(16))
        let publicKey = try Data(reader.take(32)).base64URLEncodedString()
        let expiry = try reader.take(4).reduce(UInt64(0)) { ($0 << 8) | UInt64($1) }
        guard allowExpired || expiry > UInt64(Date().timeIntervalSince1970) else {
            throw GatewayPairingError.invalidInvitation
        }
        let p2pLink = version == 5 ? try parseP2pLinkSection(&reader) : nil
        let origins = try parseOriginsSection(&reader, version: version, hasP2p: p2pLink != nil)
        guard reader.isAtEnd else { throw GatewayPairingError.invalidInvitation }
        return Self(
            version: version,
            pairingID: pairingID,
            pairingToken: "xopc_pair_\(pairingID)_\(secret)",
            gatewayID: gatewayID,
            gatewayPublicKey: publicKey,
            origins: origins,
            p2pLink: p2pLink,
            expiresAt: Date(timeIntervalSince1970: TimeInterval(expiry))
        )
    }

    private static func parseP2pLinkSection(_ reader: inout BinaryInvitationReader) throws -> P2pLinkInvitation? {
        let flags = try reader.take(1)[0]
        guard (flags & ~UInt8(0b0000_0011)) == 0 else { throw GatewayPairingError.invalidInvitation }
        let hasP2p = (flags & 0b0000_0001) != 0
        let hasDiscovery = (flags & 0b0000_0010) != 0
        guard hasP2p else {
            if hasDiscovery {
                throw GatewayPairingError.invalidInvitation
            }
            return nil
        }
        let endpointHex = try reader.take(32).map { String(format: "%02x", $0) }.joined()
        let relayUrl = try parseHttpsURL(reader.takeAsciiString(), requireCanonicalOrigin: false)
        let discoveryUrl = hasDiscovery
            ? try parseHttpsURL(reader.takeAsciiString(), requireCanonicalOrigin: false)
            : nil
        return P2pLinkInvitation(endpointId: endpointHex, relayUrl: relayUrl, discoveryUrl: discoveryUrl)
    }

    private static func parseOriginsSection(
        _ reader: inout BinaryInvitationReader,
        version: Int,
        hasP2p: Bool
    ) throws -> [URL] {
        let count = try Int(reader.take(1)[0])
        let validCount = version == 4
            ? (1 ... 8).contains(count)
            : (0 ... 8).contains(count) && (count > 0 || hasP2p)
        guard validCount else { throw GatewayPairingError.invalidInvitation }
        var origins: [URL] = []
        for _ in 0 ..< count {
            let url = try parseHttpsURL(reader.takeAsciiString(), requireCanonicalOrigin: true)
            guard !origins.contains(url) else { throw GatewayPairingError.invalidInvitation }
            origins.append(url)
        }
        return origins
    }

    private static func parseHttpsURL(_ string: String, requireCanonicalOrigin: Bool) throws -> URL {
        guard let url = URL(string: string),
              url.scheme == "https", url.host != nil,
              url.user == nil, url.password == nil,
              url.port.map({ (1 ... 65535).contains($0) }) ?? true
        else { throw GatewayPairingError.invalidInvitation }
        if requireCanonicalOrigin {
            guard url.query == nil, url.fragment == nil,
                  url.path.isEmpty || url.path == "/",
                  url.absoluteString == string
            else { throw GatewayPairingError.invalidInvitation }
        }
        return url
    }

    private struct BinaryInvitationReader {
        let bytes: [UInt8]
        var offset = 0
        var isAtEnd: Bool {
            offset == bytes.count
        }

        mutating func take(_ count: Int) throws -> [UInt8] {
            guard count >= 0, offset + count <= bytes.count else { throw GatewayPairingError.invalidInvitation }
            defer { offset += count }
            return Array(bytes[offset ..< offset + count])
        }

        mutating func takeAsciiString() throws -> String {
            let length = try take(2).reduce(0) { ($0 << 8) | Int($1) }
            guard length > 0 else { throw GatewayPairingError.invalidInvitation }
            let raw = try take(length)
            guard raw.allSatisfy({ $0 >= 0x21 && $0 <= 0x7E }),
                  let string = String(bytes: raw, encoding: .ascii)
            else { throw GatewayPairingError.invalidInvitation }
            return string
        }
    }

    private static func uuid(_ bytes: [UInt8]) throws -> String {
        guard bytes.count == 16 else { throw GatewayPairingError.invalidInvitation }
        let hex = bytes.map { String(format: "%02x", $0) }.joined()
        return "\(hex.prefix(8))-\(hex.dropFirst(8).prefix(4))-\(hex.dropFirst(12).prefix(4))-\(hex.dropFirst(16).prefix(4))-\(hex.dropFirst(20))"
    }
}

struct GatewayPairedConnection: Sendable {
    let name: String
    let gatewayID: String
    let baseURL: URL
    let accessToken: String
    let accessTokenExpiresAt: Date
    let refreshToken: String
    let gatewayPublicKey: String
    let routes: [URL]
    var routeKinds: [String: String] = [:]
    var logicalOrigin: URL?
    var p2pLink: P2pLinkInvitation?

    var storedOrigin: URL {
        logicalOrigin ?? baseURL
    }

    func configuration(profileID: String) -> GatewayConfiguration {
        GatewayConfiguration(baseURL: baseURL, token: accessToken, localIdentity: profileID)
    }
}

struct GatewayConnectionRoute: Identifiable, Sendable {
    var id: URL {
        url
    }

    let url: URL
    let kind: String?
}

enum GatewayPairingError: LocalizedError {
    case invalidInvitation, cloudDownloadQR, identityMismatch, noVerifiedRoute, rejected, expired, invalidResponse, missingCredentials
    case authenticationDenied
    case keychain(OSStatus)

    var errorDescription: String? {
        let locale = AppLocalization.selectedLocale
        switch self {
        case .invalidInvitation:
            return AppLocalization.string("pair_error_link", locale: locale)
        case .cloudDownloadQR:
            return AppLocalization.string("pair_error_cloud_download_qr", locale: locale)
        case .identityMismatch:
            return AppLocalization.string("pair_error_identity", locale: locale)
        case .noVerifiedRoute, .invalidResponse:
            return AppLocalization.string("pair_error_retry", locale: locale)
        case .rejected:
            return AppLocalization.string("pair_error_rejected", locale: locale)
        case .expired:
            return AppLocalization.string("pair_error_expired", locale: locale)
        case .missingCredentials:
            return AppLocalization.string("pair_error_missing_credentials", locale: locale)
        case .authenticationDenied:
            return AppLocalization.string("pair_error_auth_denied", locale: locale)
        case let .keychain(status):
            return String(
                format: AppLocalization.string("pair_error_keychain", locale: locale),
                locale: locale,
                Int64(status)
            )
        }
    }
}

private extension Data {
    init?(base64URL: String) {
        guard base64URL.range(of: "[^A-Za-z0-9_-]", options: .regularExpression) == nil,
              base64URL.count % 4 != 1
        else { return nil }
        let padded = base64URL.replacingOccurrences(of: "-", with: "+")
            .replacingOccurrences(of: "_", with: "/")
            .padding(toLength: ((base64URL.count + 3) / 4) * 4, withPad: "=", startingAt: 0)
        self.init(base64Encoded: padded)
        guard base64URLEncodedString() == base64URL else { return nil }
    }

    func base64URLEncodedString() -> String {
        base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "=", with: "")
    }
}

enum GatewayPairingProof {
    static func message(action: String, body: [String: Any]) throws -> String {
        let data = try JSONSerialization.data(
            withJSONObject: body,
            options: [.sortedKeys, .fragmentsAllowed, .withoutEscapingSlashes]
        )
        guard let canonical = String(data: data, encoding: .utf8) else {
            throw GatewayPairingError.invalidResponse
        }
        return "xopc-device-pairing-v3\nPOST\n\(action)\n\(canonical)"
    }
}

enum GatewayRequestProof {
    static func digest(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    static func digest(fileURL: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: fileURL)
        defer { try? handle.close() }
        var hasher = SHA256()
        while true {
            let chunk = try autoreleasepool { try handle.read(upToCount: 64 * 1024) }
            guard let chunk, !chunk.isEmpty else { break }
            hasher.update(data: chunk)
        }
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    // The signed wire format has independent fields in a fixed order.
    // swiftlint:disable:next function_parameter_count
    static func message(gatewayID: String, credential: String, method: String, target: String,
                        bodyHash: String, headers: [String], timestamp: Int, nonce: String) -> String
    {
        (["xopc-request-v1", gatewayID, digest(Data(credential.utf8)), method, target, bodyHash]
            + headers + [String(timestamp), nonce]).joined(separator: "\n")
    }
}

enum StaggeredRouteRace {
    static let defaultFallbackDelay: Duration = .milliseconds(1800)

    private enum BranchOutcome<Value: Sendable>: Sendable {
        case primarySuccess(Value)
        case primaryFailure(Error)
        case fallbackTimerFired
        case timerCancelled
        case fallbackSuccess(Value)
        case fallbackFailure(Error)
    }

    // Starts `primary` immediately. If `primary` does not finish within `fallbackDelay`,
    // starts `fallback` in parallel and returns whichever succeeds first, cancelling the slower branch.
    // If `primary` fails with a non-fatal error before `fallbackDelay`, starts `fallback` immediately.
    // swiftlint:disable:next cyclomatic_complexity function_body_length
    static func race<Value: Sendable>(
        fallbackDelay: Duration = defaultFallbackDelay,
        isFatal: @escaping @Sendable (Error) -> Bool = { _ in false },
        primary: @escaping @Sendable () async throws -> Value,
        fallback: @escaping @Sendable () async throws -> Value
    ) async throws -> Value {
        try await withThrowingTaskGroup(of: BranchOutcome<Value>.self) { group in
            group.addTask {
                do {
                    return try await .primarySuccess(primary())
                } catch {
                    return .primaryFailure(error)
                }
            }
            group.addTask {
                do {
                    try await Task.sleep(for: fallbackDelay)
                    return .fallbackTimerFired
                } catch {
                    return .timerCancelled
                }
            }

            var primaryFailed = false
            var fallbackStarted = false
            var fallbackFailed = false
            var lastError: Error?

            while let outcome = try await group.next() {
                switch outcome {
                case let .primarySuccess(value), let .fallbackSuccess(value):
                    group.cancelAll()
                    return value
                case let .primaryFailure(error):
                    if error is CancellationError || isFatal(error) {
                        group.cancelAll()
                        throw error
                    }
                    primaryFailed = true
                    lastError = error
                    if fallbackFailed {
                        group.cancelAll()
                        throw error
                    }
                    if !fallbackStarted {
                        fallbackStarted = true
                        group.addTask {
                            do {
                                return try await .fallbackSuccess(fallback())
                            } catch {
                                return .fallbackFailure(error)
                            }
                        }
                    }
                case .fallbackTimerFired:
                    guard !Task.isCancelled else {
                        group.cancelAll()
                        throw CancellationError()
                    }
                    if !fallbackStarted, !primaryFailed {
                        fallbackStarted = true
                        group.addTask {
                            do {
                                return try await .fallbackSuccess(fallback())
                            } catch {
                                return .fallbackFailure(error)
                            }
                        }
                    }
                case .timerCancelled:
                    if Task.isCancelled {
                        group.cancelAll()
                        throw CancellationError()
                    }
                case let .fallbackFailure(error):
                    if error is CancellationError || isFatal(error) {
                        group.cancelAll()
                        throw error
                    }
                    fallbackFailed = true
                    lastError = error
                    if primaryFailed {
                        group.cancelAll()
                        throw error
                    }
                }
            }
            throw lastError ?? CancellationError()
        }
    }
}

@MainActor
// swiftlint:disable:next type_body_length
final class GatewayPairingService {
    static let shared = GatewayPairingService()

    private let keychainService = "\(Bundle.main.bundleIdentifier ?? "ai.xopc.xopc").device-pairing"
    private let linkTransport = XopcLinkTransport()
    private var proofOffsets: [String: Int] = [:]
    private var proofTokens: [String: String] = [:]
    private var proofOrigins: [String: String] = [:]
    private var key: P256.Signing.PrivateKey?
    private var refreshTasks: [String: (id: UUID, task: Task<GatewayPairedConnection?, Error>)] = [:]
    private var lastProactiveEvaluationAt: [String: Date] = [:]
    private var evaluatingProfiles: Set<String> = []
    private var lastP2pBootstrapAttemptAt: [String: Date] = [:]
    private var lastP2pBootstrapUnavailableAt: [String: Date] = [:]
    private static let proactiveSwitchCooldown: TimeInterval = 10
    private static let p2pBootstrapUnavailableCooldown: TimeInterval = 6 * 3600
    private static let p2pBootstrapTransientCooldown: TimeInterval = 15 * 60

    // swiftlint:disable:next function_body_length
    func pair(link: String, onCode: @escaping @MainActor (String) -> Void) async throws -> GatewayPairedConnection {
        let normalizedLink = link.trimmingCharacters(in: .whitespacesAndNewlines)
        if let pending = loadJournal(), pending.link != normalizedLink {
            try? await cancelPending()
        }
        let saved = loadJournal()
        let invitation = try GatewayPairingInvitation.parse(normalizedLink, allowExpired: saved?.link == normalizedLink)
        if let pin = readSecret("identity:\(invitation.gatewayID)"),
           pin != invitation.gatewayPublicKey
        {
            throw GatewayPairingError.identityMismatch
        }
        let journal = if let saved, saved.link == normalizedLink {
            saved
        } else {
            try await createJournal(link: normalizedLink, invitation: invitation)
        }
        let origin = journal.origin
        let requestID = journal.requestID
        let device = try pairingDevice(p2pEndpointID: journal.p2pEndpointID)
        var response = try await pairingRequest(
            action: "request", invitation: invitation, origin: origin, requestID: requestID,
            extra: ["device": device]
        )
        while response.request.status == "pending" {
            onCode(response.request.confirmationCode ?? "")
            try await Task.sleep(for: .milliseconds(1500))
            try Task.checkCancellation()
            guard Date().timeIntervalSince1970 * 1000 < Double(response.request.expiresAt) else {
                throw GatewayPairingError.expired
            }
            response = try await pairingRequest(
                action: "status", invitation: invitation, origin: origin, requestID: requestID, extra: [:]
            )
        }
        guard ["approved", "completed"].contains(response.request.status) else {
            clearJournal()
            throw response.request.status == "expired" ? GatewayPairingError.expired : GatewayPairingError.rejected
        }
        response = try await pairingRequest(
            action: "complete", invitation: invitation, origin: origin, requestID: requestID,
            extra: ["idempotencyKey": journal.idempotencyKey, "initialRefreshToken": journal.refreshToken]
        )
        guard response.request.status == "completed", response.request.deviceId != nil,
              response.gateway.id == invitation.gatewayID,
              let routeRecords = response.routes, routeRecords.count <= 8
        else { throw GatewayPairingError.invalidResponse }
        let routes = try routeRecords.map { route -> URL in
            guard ["xopc-secure-link", "tailscale", "custom-https"].contains(route.kind),
                  !route.id.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  route.id.count <= 80,
                  let url = URL(string: route.url), url.scheme == "https", url.host != nil,
                  url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
                  url.path.isEmpty || url.path == "/",
                  url.absoluteString == route.url
            else { throw GatewayPairingError.invalidResponse }
            return url
        }
        let peer = journal.p2pEndpointID == nil ? nil : invitation.p2pLink
        let availableRoutes = [peer?.routeURL].compactMap(\.self) + routes
        guard Set(routeRecords.map(\.id)).count == routeRecords.count,
              Set(routes).count == routes.count, availableRoutes.contains(origin)
        else { throw GatewayPairingError.invalidResponse }
        var routeKinds = Dictionary(uniqueKeysWithValues: routeRecords.map { ($0.url, $0.kind) })
        if let peer {
            routeKinds[peer.routeURL.absoluteString] = "p2p"
        }
        try saveSecret(invitation.gatewayPublicKey, for: "identity:\(invitation.gatewayID)")
        return try await refresh(
            gatewayID: invitation.gatewayID, name: response.gateway.name,
            routes: [origin] + availableRoutes.filter { $0 != origin },
            publicKey: invitation.gatewayPublicKey, refreshToken: journal.refreshToken,
            nextToken: journal.nextRefreshToken, requestID: journal.refreshRequestID,
            routeKinds: routeKinds, peer: peer
        )
    }

    private func createJournal(link: String, invitation: GatewayPairingInvitation) async throws -> PairingJournal {
        var p2pEndpointID: String?
        if let peer = invitation.p2pLink {
            p2pEndpointID = try? await linkTransport.start(for: peer)
        }
        let origin = try await probe(invitation, useP2p: p2pEndpointID != nil)
        let journal = PairingJournal(
            link: link, origin: origin,
            requestID: UUID().uuidString.lowercased(),
            idempotencyKey: UUID().uuidString.lowercased(),
            refreshToken: "xopc_rt_\(UUID().uuidString.lowercased())_\(random(32))",
            nextRefreshToken: "xopc_rt_\(UUID().uuidString.lowercased())_\(random(32))",
            refreshRequestID: UUID().uuidString.lowercased(), p2pEndpointID: p2pEndpointID
        )
        try saveJournal(journal)
        return journal
    }

    private func pairingDevice(p2pEndpointID: String?) throws -> [String: Any] {
        let privateKey = try deviceKey()
        let publicBytes = [UInt8](privateKey.publicKey.x963Representation.dropFirst())
        var device: [String: Any] = [
            "displayName": "iPhone", "platform": "ios",
            "publicKeyJwk": [
                "kty": "EC", "crv": "P-256",
                "x": Data(publicBytes[0 ..< 32]).base64URLEncodedString(),
                "y": Data(publicBytes[32 ..< 64]).base64URLEncodedString()
            ]
        ]
        if let endpoint = p2pEndpointID {
            device["p2pEndpointId"] = endpoint
        }
        return device
    }

    func cancelPending() async throws {
        guard let journal = loadJournal() else { return }
        defer { clearJournal() }
        let invitation = try GatewayPairingInvitation.parse(journal.link, allowExpired: true)
        _ = try await pairingRequest(
            action: "cancel", invitation: invitation, origin: journal.origin,
            requestID: journal.requestID, extra: [:]
        )
    }

    func clearJournal() {
        deleteSecret("pairing-journal")
    }

    func pendingLink() -> String? {
        loadJournal()?.link
    }

    func gatewayID(profileID: String) -> String? {
        guard let text = readSecret("profile:\(profileID)"),
              let data = Data(base64Encoded: text),
              let stored = try? JSONDecoder().decode(StoredPairing.self, from: data)
        else { return nil }
        return stored.gatewayID
    }

    private func loadJournal() -> PairingJournal? {
        guard let text = readSecret("pairing-journal"),
              let data = Data(base64Encoded: text)
        else { return nil }
        return try? JSONDecoder().decode(PairingJournal.self, from: data)
    }

    private func saveJournal(_ journal: PairingJournal) throws {
        try saveSecret(JSONEncoder().encode(journal).base64EncodedString(), for: "pairing-journal")
    }

    func save(_ connection: GatewayPairedConnection, profileID: String, pinnedRoute: Bool? = nil) throws {
        let existingPinned = storedPairing(profileID: profileID)?.pinnedRoute ?? false
        let resolvedPinned = pinnedRoute ?? existingPinned
        let stored = StoredPairing(
            gatewayID: connection.gatewayID, name: connection.name,
            origin: connection.storedOrigin, publicKey: connection.gatewayPublicKey,
            refreshToken: connection.refreshToken, routes: connection.routes, routeKinds: connection.routeKinds,
            p2pLink: connection.p2pLink, pinnedRoute: resolvedPinned
        )
        let data = try JSONEncoder().encode(stored)
        try saveSecret(data.base64EncodedString(), for: "profile:\(profileID)")
    }

    func remove(profileID: String) {
        refreshTasks[profileID]?.task.cancel()
        refreshTasks[profileID] = nil
        deleteSecret("profile:\(profileID)")
        deleteSecret("refresh-attempt:\(profileID)")
    }

    func routes(profileID: String) -> [GatewayConnectionRoute] {
        guard let stored = storedPairing(profileID: profileID) else { return [] }
        return stored.routes.map { GatewayConnectionRoute(url: $0, kind: stored.routeKinds[$0.absoluteString]) }
    }

    func p2pLink(profileID: String) -> P2pLinkInvitation? {
        storedPairing(profileID: profileID)?.p2pLink
    }

    func isOnP2pRoute(profileID: String) -> Bool {
        guard let stored = storedPairing(profileID: profileID), let peer = stored.p2pLink else { return false }
        return stored.origin == peer.routeURL
    }

    func isRoutePinned(profileID: String) -> Bool {
        storedPairing(profileID: profileID)?.pinnedRoute ?? false
    }

    func routeKind(for url: URL, profileID: String) -> String {
        if XopcLinkLoopback.guardToken(for: url) != nil || url.scheme == "xopc-p2p" {
            return "p2p"
        }
        guard let stored = storedPairing(profileID: profileID) else { return "other" }
        if let origin = XopcLinkLoopback.origin(of: url), let kind = stored.routeKinds[origin] {
            return kind
        }
        return stored.routeKinds[url.absoluteString] ?? "custom-https"
    }

    func logicalRouteID(for url: URL, profileID: String) -> String {
        if XopcLinkLoopback.guardToken(for: url) != nil || url.scheme == "xopc-p2p",
           let peer = storedPairing(profileID: profileID)?.p2pLink
        {
            return peer.routeURL.absoluteString
        }
        return XopcLinkLoopback.origin(of: url) ?? url.absoluteString
    }

    func prewarmP2pIfAvailable(profileID: String) async {
        guard let peer = storedPairing(profileID: profileID)?.p2pLink else { return }
        await linkTransport.prewarm(for: peer)
    }

    /// Silent P2P upgrade & LAN directAddrs sync for already-paired self-hosted gateways.
    /// Calls `POST /api/p2p-link/peers/register`, verifies the signed `p2p-link-bootstrap-v1`
    /// descriptor against the pinned gateway Ed25519 key, and stores the upgraded P2P route.
    func bootstrapP2pIfNeeded(
        profileID: String,
        accessToken: String,
        activeBaseURL: URL,
        force: Bool = false
    ) async -> Bool {
        guard XopcLinkTransport.isNativeAvailable,
              !accessToken.isEmpty,
              let stored = storedPairing(profileID: profileID)
        else { return false }
        let now = Date()
        if !force {
            if let unavailableAt = lastP2pBootstrapUnavailableAt[stored.gatewayID],
               now.timeIntervalSince(unavailableAt) < Self.p2pBootstrapUnavailableCooldown
            {
                return false
            }
            if let lastAttempt = lastP2pBootstrapAttemptAt[stored.gatewayID],
               now.timeIntervalSince(lastAttempt) < Self.p2pBootstrapTransientCooldown
            {
                return false
            }
        }
        lastP2pBootstrapAttemptAt[stored.gatewayID] = now

        guard let reply = await requestP2pBootstrap(stored: stored, accessToken: accessToken, baseURL: activeBaseURL) else {
            return false
        }
        guard reply.available == true,
              let signedPayload = reply.signedPayload,
              let signature = reply.signature
        else {
            lastP2pBootstrapUnavailableAt[stored.gatewayID] = Date()
            return false
        }

        let envelope = SignedEnvelope(signedPayload: signedPayload, signature: signature)
        guard let nextPeer = bootstrapPeer(envelope: envelope, stored: stored) else { return false }
        return await saveBootstrappedPeer(nextPeer, replacing: stored, profileID: profileID)
    }

    private func requestP2pBootstrap(
        stored: StoredPairing,
        accessToken: String,
        baseURL: URL
    ) async -> P2pBootstrapReply? {
        let clientEndpointID: String
        do {
            if let existingPeer = stored.p2pLink {
                clientEndpointID = try await linkTransport.start(for: existingPeer)
            } else {
                clientEndpointID = try await linkTransport.start().clientEndpointId
            }
        } catch {
            return nil
        }

        let body: [String: Any] = ["endpointId": clientEndpointID]
        guard let encodedBody = try? JSONSerialization.data(withJSONObject: body) else { return nil }
        var request = URLRequest(url: baseURL.appending(path: "/api/p2p-link/peers/register"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        request.httpBody = encodedBody
        request.timeoutInterval = 10
        guard let signed = try? signedRequest(request) else { return nil }
        let session = XopcLinkLoopback.guardToken(for: baseURL) == nil ? URLSession.shared : XopcLinkLoopback.session
        guard let (data, response) = try? await session.data(for: signed),
              let http = response as? HTTPURLResponse,
              (200 ..< 300).contains(http.statusCode),
              let reply = try? JSONDecoder().decode(P2pBootstrapReply.self, from: data),
              reply.ok
        else { return nil }
        return reply
    }

    private func bootstrapPeer(envelope: SignedEnvelope, stored: StoredPairing) -> P2pLinkInvitation? {
        let adjustedNowMs = Date().timeIntervalSince1970 * 1000 + Double(proofOffsets[stored.gatewayID] ?? 0)
        guard let payload: P2pBootstrapPayload = try? verify(envelope, publicKey: stored.publicKey),
              payload.purpose == "p2p-link-bootstrap-v1",
              payload.gatewayId == stored.gatewayID,
              XopcLinkLoopback.isValidHex64(payload.gatewayEndpointId),
              abs(adjustedNowMs - Double(payload.issuedAt)) < 300_000,
              let relayStr = payload.relayUrls.first,
              let relayURL = URL(string: relayStr),
              relayURL.scheme == "https",
              relayURL.host != nil
        else { return nil }

        let discoveryURL = payload.discoveryUrl.flatMap(URL.init(string:)).flatMap {
            ($0.scheme == "https" && $0.host != nil) ? $0 : nil
        }
        let directAddrs = (payload.directAddrs ?? [])
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        return P2pLinkInvitation(
            endpointId: payload.gatewayEndpointId.lowercased(),
            relayUrl: relayURL,
            discoveryUrl: discoveryURL,
            directAddrs: directAddrs
        )
    }

    private func saveBootstrappedPeer(_ nextPeer: P2pLinkInvitation, replacing stored: StoredPairing, profileID: String) async -> Bool {
        if let oldPeer = stored.p2pLink, oldPeer.endpointId != nextPeer.endpointId {
            await linkTransport.invalidatePeerProxy(endpointId: oldPeer.endpointId)
        }
        var nextRoutes = stored.routes.filter { $0.scheme != "xopc-p2p" }
        nextRoutes.insert(nextPeer.routeURL, at: 0)
        var nextKinds = stored.routeKinds.filter { $0.value != "p2p" }
        nextKinds[nextPeer.routeURL.absoluteString] = "p2p"
        let nextOrigin = stored.origin.scheme == "xopc-p2p" ? nextPeer.routeURL : stored.origin
        let nextStored = StoredPairing(
            gatewayID: stored.gatewayID,
            name: stored.name,
            origin: nextOrigin,
            publicKey: stored.publicKey,
            refreshToken: stored.refreshToken,
            routes: nextRoutes,
            routeKinds: nextKinds,
            p2pLink: nextPeer,
            pinnedRoute: stored.pinnedRoute
        )
        guard let encoded = try? JSONEncoder().encode(nextStored).base64EncodedString(),
              (try? saveSecret(encoded, for: "profile:\(profileID)")) != nil
        else { return false }
        lastP2pBootstrapUnavailableAt.removeValue(forKey: stored.gatewayID)
        await linkTransport.prewarm(for: nextPeer)
        return true
    }

    func peerPathSnapshot(for profileID: String) async -> XopcLinkPathSnapshot? {
        guard let peer = storedPairing(profileID: profileID)?.p2pLink else { return nil }
        return await linkTransport.peerPathSnapshot(for: peer)
    }

    func activeLogicalRouteID(profileID: String) -> String? {
        storedPairing(profileID: profileID)?.origin.absoluteString
    }

    func openVoiceMediaBridge(
        profileID: String,
        sessionId: String,
        mediaToken: String,
        connectionEpoch: UInt16,
        opus: XopcVoiceOpusConfig?
    ) async throws -> XopcVoiceMediaBridge? {
        guard let peer = storedPairing(profileID: profileID)?.p2pLink else { return nil }
        let config = XopcVoiceMediaConfig(
            peerEndpointId: peer.endpointId,
            relayUrl: peer.relayUrl.absoluteString,
            directAddrs: [],
            sessionId: sessionId,
            mediaToken: mediaToken,
            connectionEpoch: connectionEpoch,
            sampleRateIn: 16000,
            sampleRateOut: 24000,
            codec: "opus",
            opus: opus ?? XopcVoiceOpusConfig()
        )
        return try await linkTransport.openVoiceMediaBridge(for: peer, config: config)
    }

    func notifyNetworkChanged() async {
        await linkTransport.notifyNetworkChanged()
    }

    func handleSceneDidEnterBackground() async {
        await linkTransport.handleSceneDidEnterBackground()
    }

    func handleSceneWillEnterForeground() async {
        await linkTransport.handleSceneWillEnterForeground()
    }

    func invalidatePeerProxy(endpointId: String) async {
        await linkTransport.invalidatePeerProxy(endpointId: endpointId)
    }

    func invalidatePeerProxy(for url: URL) async {
        await linkTransport.invalidatePeerProxy(for: url)
    }

    static func orderedCandidateRoutes(
        routes: [URL],
        currentOrigin: URL,
        peer: P2pLinkInvitation?,
        pinned: Bool
    ) -> [URL] {
        var unique: [URL] = []
        for route in routes where !unique.contains(route) {
            unique.append(route)
        }
        if !unique.contains(currentOrigin) {
            unique.insert(currentOrigin, at: 0)
        }
        if !pinned, let p2pURL = peer?.routeURL, unique.contains(p2pURL) {
            return [p2pURL] + unique.filter { $0 != p2pURL }
        }
        return [currentOrigin] + unique.filter { $0 != currentOrigin }
    }

    static func happyEyeballsCandidatePair(
        routes: [URL],
        routeKinds: [String: String],
        peer: P2pLinkInvitation?,
        requiredOrigin: URL?
    ) -> (p2p: URL, httpsFallback: URL)? {
        guard requiredOrigin == nil,
              let peer,
              let first = routes.first,
              first == peer.routeURL
        else { return nil }
        let allowedFallbackKinds: Set = ["xopc-secure-link", "tailscale", "custom-https"]
        guard let httpsFallback = routes.dropFirst().first(where: { route in
            guard route.scheme == "https" else { return false }
            if let kind = routeKinds[route.absoluteString] {
                return allowedFallbackKinds.contains(kind)
            }
            return true
        }) else { return nil }
        return (p2p: first, httpsFallback: httpsFallback)
    }

    func refresh(
        profileID: String,
        requiredOrigin: URL? = nil,
        networkEnvironment: NetworkEnvironment = .other,
        recovering: Bool = false,
        pinManualSelection: Bool = false
    ) async throws -> GatewayPairedConnection? {
        while let previous = refreshTasks[profileID] {
            if requiredOrigin == nil {
                return try await previous.task.value
            }
            _ = try? await previous.task.value
            try Task.checkCancellation()
            if refreshTasks[profileID]?.id == previous.id {
                refreshTasks[profileID] = nil
            }
        }
        let id = UUID()
        let task = Task {
            try await refreshStoredProfile(
                profileID: profileID,
                requiredOrigin: requiredOrigin,
                fallbackDelay: networkEnvironment.routeProbeDelay(recovering: recovering),
                pinManualSelection: pinManualSelection
            )
        }
        refreshTasks[profileID] = (id, task)
        defer {
            if refreshTasks[profileID]?.id == id {
                refreshTasks[profileID] = nil
            }
        }
        return try await task.value
    }

    static let realtimeHappyEyeballsDelay: Duration = .milliseconds(300)

    /// Races `xopc-link` (P2P) against an HTTPS fallback (`xopc-secure-link` / `tailscale` / `custom-https`)
    /// with a P2P-first dynamic stagger (from `XopcNetBridge`, 0ms when P2P circuit is open, 900-1200ms
    /// when healthy/warm) so realtime reconnects prefer P2P without stalling behind a dead P2P route.
    func resolveFastestRealtimeOrigin(
        profileID: String,
        currentToken: String,
        currentBaseURL: URL,
        staggerDelay: Duration? = nil
    ) async -> URL? {
        guard let stored = storedPairing(profileID: profileID),
              !stored.pinnedRoute,
              stored.routes.count >= 2
        else { return nil }
        let ordered = Self.orderedCandidateRoutes(
            routes: stored.routes,
            currentOrigin: stored.origin,
            peer: stored.p2pLink,
            pinned: false
        )
        guard let pair = Self.happyEyeballsCandidatePair(
            routes: ordered,
            routeKinds: stored.routeKinds,
            peer: stored.p2pLink,
            requiredOrigin: nil
        ), let peer = stored.p2pLink else { return nil }

        // If the P2P circuit is open, let background promotion restore it after HTTPS reconnects.
        let winner: VerifiedRefreshRoute? = if staggerDelay == nil, await XopcNetBridge.shared.isRouteCircuitOpen(pair.p2p.absoluteString) {
            try? await verifyRefreshRoute(
                logicalOrigin: pair.httpsFallback,
                gatewayID: stored.gatewayID,
                publicKey: stored.publicKey,
                peer: nil
            )
        } else {
            await raceRealtimeRoutes(pair, stored: stored, peer: peer, staggerDelay: staggerDelay)
        }
        guard let winner else { return nil }
        proofOffsets[stored.gatewayID] = winner.proofOffset
        registerProofContext(
            token: currentToken,
            gatewayID: stored.gatewayID,
            routes: stored.routes,
            origin: winner.resolvedOrigin
        )
        return winner.resolvedOrigin == currentBaseURL ? currentBaseURL : winner.resolvedOrigin
    }

    private func raceRealtimeRoutes(
        _ pair: (p2p: URL, httpsFallback: URL),
        stored: StoredPairing,
        peer: P2pLinkInvitation,
        staggerDelay: Duration?
    ) async -> VerifiedRefreshRoute? {
        let gatewayID = stored.gatewayID
        let publicKey = stored.publicKey
        let p2pRouteID = pair.p2p.absoluteString
        let effectiveDelay: Duration
        if let explicitDelay = staggerDelay {
            effectiveDelay = explicitDelay
        } else {
            let p2pWarm = await linkTransport.isPeerWarm(for: peer)
            effectiveDelay = await XopcNetBridge.shared.realtimeStaggerDelay(
                p2pRouteID: p2pRouteID,
                p2pWarm: p2pWarm,
                recovering: false
            )
        }

        let startedAt = Date()
        guard let winner = try? await StaggeredRouteRace.race(
            fallbackDelay: effectiveDelay,
            isFatal: Self.isFatalProbeError,
            primary: {
                do {
                    return try await self.verifyRefreshRoute(
                        logicalOrigin: pair.p2p,
                        gatewayID: gatewayID,
                        publicKey: publicKey,
                        peer: peer
                    )
                } catch {
                    await XopcNetBridge.shared.recordRouteOutcome(routeID: p2pRouteID, failed: true)
                    throw error
                }
            },
            fallback: {
                try await self.verifyRefreshRoute(
                    logicalOrigin: pair.httpsFallback,
                    gatewayID: gatewayID,
                    publicKey: publicKey,
                    peer: nil
                )
            }
        ) else { return nil }

        let elapsedMs = max(1, Int64(Date().timeIntervalSince(startedAt) * 1000))
        await XopcNetBridge.shared.recordRouteOutcome(
            routeID: winner.logicalOrigin.absoluteString,
            rttMs: elapsedMs,
            failed: false
        )
        return winner
    }

    func evaluateBestRoute(
        profileID: String,
        networkEnvironment: NetworkEnvironment,
        forceFailover: Bool
    ) async -> GatewayPairedConnection? {
        guard let stored = storedPairing(profileID: profileID),
              stored.routes.count >= 2,
              !evaluatingProfiles.contains(profileID)
        else { return nil }
        if !forceFailover {
            if stored.pinnedRoute {
                return nil
            }
            if let last = lastProactiveEvaluationAt[profileID],
               Date().timeIntervalSince(last) < Self.proactiveSwitchCooldown
            {
                return nil
            }
        }
        evaluatingProfiles.insert(profileID)
        defer { evaluatingProfiles.remove(profileID) }

        if forceFailover {
            return try? await refresh(
                profileID: profileID,
                requiredOrigin: nil,
                networkEnvironment: networkEnvironment,
                recovering: true,
                pinManualSelection: false
            )
        }

        lastProactiveEvaluationAt[profileID] = Date()
        guard let peer = stored.p2pLink else { return nil }
        if stored.origin != peer.routeURL {
            await linkTransport.notifyNetworkChanged()
        }

        return await evaluatePeerRoute(
            profileID: profileID,
            stored: stored,
            peer: peer,
            networkEnvironment: networkEnvironment
        )
    }

    // swiftlint:disable:next function_body_length
    private func evaluatePeerRoute(
        profileID: String,
        stored: StoredPairing,
        peer: P2pLinkInvitation,
        networkEnvironment: NetworkEnvironment
    ) async -> GatewayPairedConnection? {
        if stored.origin == peer.routeURL {
            // Currently on P2P: verify P2P stays healthy first without shaking a working tunnel.
            do {
                _ = try await verifyRefreshRoute(
                    logicalOrigin: peer.routeURL,
                    gatewayID: stored.gatewayID,
                    publicKey: stored.publicKey,
                    peer: peer
                )
                return nil
            } catch {
                await XopcNetBridge.shared.recordP2pFallback()
                await linkTransport.notifyNetworkChanged()
                return try? await refresh(
                    profileID: profileID,
                    requiredOrigin: nil,
                    networkEnvironment: networkEnvironment,
                    recovering: true,
                    pinManualSelection: false
                )
            }
        }

        // Currently on HTTPS fallback: respect anti-flapping cooldown before probing P2P.
        if await XopcNetBridge.shared.p2pFlapCooldownRemainingMs() > 0 {
            return nil
        }

        // Stability-gated make-before-break evaluation: require 2 consecutive clean P2P probes
        // separated by the stability interval (overlapping with cellular hole-punch observation)
        // and verify P2P RTT is competitive with the active HTTPS route before promoting.
        do {
            let p2pRouteID = peer.routeURL.absoluteString
            let probe1Start = Date()
            _ = try await verifyRefreshRoute(
                logicalOrigin: peer.routeURL,
                gatewayID: stored.gatewayID,
                publicKey: stored.publicKey,
                peer: peer
            )
            let rtt1 = max(1, Int64(Date().timeIntervalSince(probe1Start) * 1000))
            await XopcNetBridge.shared.recordRouteOutcome(routeID: p2pRouteID, rttMs: rtt1, failed: false)

            let pathAfterProbe1 = await observePeerPathForPromotion(peer, on: networkEnvironment)
            guard !Task.isCancelled else { return nil }
            if networkEnvironment != .wifi, pathAfterProbe1?.isDirect != true {
                return nil
            }

            let probe2Start = Date()
            _ = try await verifyRefreshRoute(
                logicalOrigin: peer.routeURL,
                gatewayID: stored.gatewayID,
                publicKey: stored.publicKey,
                peer: peer
            )
            let rtt2 = max(1, Int64(Date().timeIntervalSince(probe2Start) * 1000))
            await XopcNetBridge.shared.recordRouteOutcome(routeID: p2pRouteID, rttMs: rtt2, failed: false)

            let finalPath = await linkTransport.peerPathSnapshot(for: peer)?.selectedKind ?? pathAfterProbe1
            let decision = await XopcNetBridge.shared.evaluateP2pUpgradeGate(
                environment: networkEnvironment,
                p2pRouteID: p2pRouteID,
                p2pPath: finalPath,
                probeRttsMs: [rtt1, rtt2],
                activeHttpsRouteID: stored.origin.absoluteString
            )
            guard decision.allowed else { return nil }

            return try await refresh(
                profileID: profileID,
                requiredOrigin: peer.routeURL,
                networkEnvironment: networkEnvironment,
                pinManualSelection: false
            )
        } catch {
            await XopcNetBridge.shared.recordRouteOutcome(
                routeID: peer.routeURL.absoluteString,
                failed: true
            )
            return nil
        }
    }

    private func observePeerPathForPromotion(
        _ peer: P2pLinkInvitation,
        on networkEnvironment: NetworkEnvironment
    ) async -> XopcLinkPathKind? {
        let startedAt = Date()
        var currentKind = await linkTransport.peerPathSnapshot(for: peer)?.selectedKind
        if networkEnvironment != .wifi, currentKind?.isDirect != true {
            let window = await XopcNetBridge.shared.p2pObservationWindow(for: networkEnvironment)
            let windowSeconds = Double(window.components.seconds) + Double(window.components.attoseconds) / 1e18
            let deadline = startedAt.addingTimeInterval(windowSeconds)
            while currentKind?.isDirect != true, Date() < deadline {
                try? await Task.sleep(for: .milliseconds(400))
                guard !Task.isCancelled else { return nil }
                currentKind = await linkTransport.peerPathSnapshot(for: peer)?.selectedKind
            }
        }
        // Ensure at least p2pStabilityProbeIntervalMs elapsed before the 2nd probe for real stability verification.
        let elapsedMs = Int64(Date().timeIntervalSince(startedAt) * 1000)
        let remainingMs = XopcNetBridge.p2pStabilityProbeIntervalMs - elapsedMs
        if remainingMs > 0 {
            try? await Task.sleep(for: .milliseconds(remainingMs))
            guard !Task.isCancelled else { return nil }
            currentKind = await linkTransport.peerPathSnapshot(for: peer)?.selectedKind ?? currentKind
        }
        return currentKind
    }

    private func storedPairing(profileID: String) -> StoredPairing? {
        guard let text = readSecret("profile:\(profileID)"),
              let data = Data(base64Encoded: text) else { return nil }
        return try? JSONDecoder().decode(StoredPairing.self, from: data)
    }

    private func refreshStoredProfile(
        profileID: String,
        requiredOrigin: URL?,
        fallbackDelay: Duration,
        pinManualSelection: Bool
    ) async throws -> GatewayPairedConnection? {
        guard let stored = storedPairing(profileID: profileID) else { return nil }
        if let requiredOrigin, !stored.routes.contains(requiredOrigin) {
            throw GatewayPairingError.noVerifiedRoute
        }
        let attemptKey = "refresh-attempt:\(profileID)"
        let attempt: RefreshAttempt
        if let value = readSecret(attemptKey), let data = Data(base64Encoded: value),
           let saved = try? JSONDecoder().decode(RefreshAttempt.self, from: data),
           saved.refreshToken == stored.refreshToken
        {
            attempt = saved
        } else {
            attempt = RefreshAttempt(
                refreshToken: stored.refreshToken,
                nextRefreshToken: "xopc_rt_\(UUID().uuidString.lowercased())_\(random(32))",
                requestID: UUID().uuidString.lowercased()
            )
            try saveSecret(JSONEncoder().encode(attempt).base64EncodedString(), for: attemptKey)
        }
        let orderedRoutes = Self.orderedCandidateRoutes(
            routes: stored.routes,
            currentOrigin: stored.origin,
            peer: stored.p2pLink,
            pinned: stored.pinnedRoute
        )
        let connection = try await refresh(
            gatewayID: stored.gatewayID, name: stored.name,
            routes: orderedRoutes,
            publicKey: stored.publicKey, refreshToken: stored.refreshToken,
            nextToken: attempt.nextRefreshToken, requestID: attempt.requestID,
            routeKinds: stored.routeKinds, requiredOrigin: requiredOrigin, peer: stored.p2pLink,
            fallbackDelay: fallbackDelay
        )
        try Task.checkCancellation()
        let nextPinned: Bool? = if pinManualSelection, let requiredOrigin {
            requiredOrigin != stored.p2pLink?.routeURL
        } else {
            nil
        }
        try save(connection, profileID: profileID, pinnedRoute: nextPinned)
        deleteSecret(attemptKey)
        return connection
    }

    func signedRequest(_ original: URLRequest) throws -> URLRequest {
        var request = original
        XopcClientMetadata.apply(to: &request)
        XopcLinkLoopback.apply(to: &request)
        guard let authorization = request.value(forHTTPHeaderField: "Authorization"),
              authorization.hasPrefix("Bearer xopc_at_") else { return request }
        let token = String(authorization.dropFirst(7))
        guard let gatewayID = proofTokens[token], let url = request.url,
              url.scheme == "https" || XopcLinkLoopback.guardToken(for: url) != nil,
              let origin = XopcLinkLoopback.origin(of: url),
              let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        else { throw GatewayPairingError.missingCredentials }
        guard proofOrigins[origin] == gatewayID else { throw GatewayPairingError.identityMismatch }
        let target = components.percentEncodedPath + (components.percentEncodedQuery.map { "?" + $0 } ?? "")
        let headers = ["Content-Type", "Idempotency-Key", "X-Xopc-Expected-Session-Key", "x-endpoint-id", "x-endpoint-upload-token"]
            .map { original.value(forHTTPHeaderField: $0) ?? "" }
        try request.setValue(requestProof(gatewayID: gatewayID, credential: token, method: original.httpMethod ?? "GET",
                                          target: target, body: original.httpBody ?? Data(), headers: headers), forHTTPHeaderField: "X-Xopc-Proof")
        return request
    }

    func signedRequest(_ original: URLRequest, bodyFileURL: URL) throws -> URLRequest {
        let bodyHash = try GatewayRequestProof.digest(fileURL: bodyFileURL)
        return try signedRequest(original, bodyHash: bodyHash)
    }

    func signedRequest(_ original: URLRequest, bodyHash: String) throws -> URLRequest {
        var request = original
        XopcClientMetadata.apply(to: &request)
        XopcLinkLoopback.apply(to: &request)
        guard let authorization = request.value(forHTTPHeaderField: "Authorization"),
              authorization.hasPrefix("Bearer xopc_at_") else { return request }
        let token = String(authorization.dropFirst(7))
        guard let gatewayID = proofTokens[token], let url = request.url,
              url.scheme == "https" || XopcLinkLoopback.guardToken(for: url) != nil,
              let origin = XopcLinkLoopback.origin(of: url),
              let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        else { throw GatewayPairingError.missingCredentials }
        guard proofOrigins[origin] == gatewayID else { throw GatewayPairingError.identityMismatch }
        let target = components.percentEncodedPath + (components.percentEncodedQuery.map { "?" + $0 } ?? "")
        let headers = ["Content-Type", "Idempotency-Key", "X-Xopc-Expected-Session-Key", "x-endpoint-id", "x-endpoint-upload-token"]
            .map { original.value(forHTTPHeaderField: $0) ?? "" }
        try request.setValue(requestProof(gatewayID: gatewayID, credential: token, method: original.httpMethod ?? "GET",
                                          target: target, bodyHash: bodyHash, headers: headers), forHTTPHeaderField: "X-Xopc-Proof")
        return request
    }

    func signedSocketRequest(_ original: URLRequest, ticket: String) throws -> URLRequest {
        guard let url = original.url, let origin = XopcLinkLoopback.origin(of: url),
              let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        else { throw GatewayPairingError.invalidResponse }
        var request = original
        XopcClientMetadata.apply(to: &request)
        XopcLinkLoopback.apply(to: &request)
        if let gatewayID = proofOrigins[origin] {
            guard url.scheme == "wss" || XopcLinkLoopback.guardToken(for: url) != nil else {
                throw GatewayPairingError.identityMismatch
            }
            let path = components.percentEncodedPath + (components.percentEncodedQuery.map { "?" + $0 } ?? "")
            let proof = try requestProof(gatewayID: gatewayID, credential: ticket, method: "CONNECT", target: path,
                                         body: Data(), headers: Array(repeating: "", count: 5))
            request.setValue(proof, forHTTPHeaderField: "X-Xopc-Proof")
        }
        return request
    }

    // Keep request signing fields explicit at the authentication boundary.
    // swiftlint:disable:next function_parameter_count
    private func requestProof(gatewayID: String, credential: String, method: String, target: String,
                              body: Data, headers: [String]) throws -> String
    {
        try requestProof(gatewayID: gatewayID, credential: credential, method: method, target: target,
                         bodyHash: GatewayRequestProof.digest(body), headers: headers)
    }

    // swiftlint:disable:next function_parameter_count
    private func requestProof(gatewayID: String, credential: String, method: String, target: String,
                              bodyHash: String, headers: [String]) throws -> String
    {
        let timestamp = Int(Date().timeIntervalSince1970 * 1000) + (proofOffsets[gatewayID] ?? 0)
        let nonce = random(24)
        let message = GatewayRequestProof.message(gatewayID: gatewayID, credential: credential, method: method,
                                                  target: target, bodyHash: bodyHash, headers: headers, timestamp: timestamp, nonce: nonce)
        let signature = try deviceKey().signature(for: Data(message.utf8)).rawRepresentation.base64URLEncodedString()
        return "\(timestamp).\(nonce).\(bodyHash).\(signature)"
    }

    private nonisolated static func isFatalProbeError(_ error: Error) -> Bool {
        if case GatewayPairingError.identityMismatch = error {
            return true
        }
        return false
    }

    private nonisolated static func isFatalRefreshError(_ error: Error) -> Bool {
        switch error {
        case GatewayPairingError.identityMismatch, GatewayPairingError.authenticationDenied:
            true
        default:
            false
        }
    }

    private func resolveOrigin(_ route: URL, peer: P2pLinkInvitation?) async throws -> URL {
        if let peer, route == peer.routeURL {
            return try await linkTransport.ensurePeerProxy(for: peer).localBaseURL
        }
        guard route.scheme == "https" else { throw GatewayPairingError.noVerifiedRoute }
        return route
    }

    private func postToRoute(
        _ body: [String: Any],
        logicalOrigin: URL,
        peer: P2pLinkInvitation?,
        path: String
    ) async throws -> (resolvedOrigin: URL, envelope: SignedEnvelope) {
        let origin = try await resolveOrigin(logicalOrigin, peer: peer)
        do {
            return try await (origin, post(body, to: origin, path: path))
        } catch {
            guard let peer,
                  logicalOrigin == peer.routeURL,
                  XopcLinkLoopback.isLoopbackConnectionError(error, for: origin)
            else { throw error }
            await linkTransport.invalidatePeerProxy(endpointId: peer.endpointId)
            let recreated = try await resolveOrigin(logicalOrigin, peer: peer)
            return try await (recreated, post(body, to: recreated, path: path))
        }
    }

    private func probeRoute(_ route: URL, invitation: GatewayPairingInvitation, peer: P2pLinkInvitation?) async throws -> URL {
        let (_, envelope) = try await postToRoute(
            ["pairingId": invitation.pairingID],
            logicalOrigin: route,
            peer: peer,
            path: "/api/device-pairing/probe"
        )
        let proof: ProbeProof = try verify(envelope, publicKey: invitation.gatewayPublicKey)
        guard proof.gatewayId == invitation.gatewayID,
              proof.pairingId == invitation.pairingID,
              abs(Date().timeIntervalSince1970 * 1000 - Double(proof.issuedAt)) < 300_000
        else { throw GatewayPairingError.identityMismatch }
        return route
    }

    private func probe(_ invitation: GatewayPairingInvitation, useP2p: Bool) async throws -> URL {
        let peer = useP2p ? invitation.p2pLink : nil
        let orderedRoutes = [peer?.routeURL].compactMap(\.self) + invitation.origins
        var remainingRoutes = orderedRoutes
        if let pair = Self.happyEyeballsCandidatePair(routes: orderedRoutes, routeKinds: [:], peer: peer, requiredOrigin: nil) {
            do {
                return try await StaggeredRouteRace.race(
                    isFatal: Self.isFatalProbeError,
                    primary: { try await self.probeRoute(pair.p2p, invitation: invitation, peer: peer) },
                    fallback: { try await self.probeRoute(pair.httpsFallback, invitation: invitation, peer: nil) }
                )
            } catch let error where Self.isFatalProbeError(error) || error is CancellationError {
                throw error
            } catch {
                remainingRoutes = orderedRoutes.filter { $0 != pair.p2p && $0 != pair.httpsFallback }
            }
        }
        for route in remainingRoutes {
            do {
                return try await probeRoute(route, invitation: invitation, peer: peer)
            } catch let error where Self.isFatalProbeError(error) || error is CancellationError {
                throw error
            } catch { continue }
        }
        throw GatewayPairingError.noVerifiedRoute
    }

    private func pairingRequest(
        action: String, invitation: GatewayPairingInvitation, origin: URL,
        requestID: String, extra: [String: Any]
    ) async throws -> PairingResponse {
        let nonce = random(24)
        let timestamp = Int(Date().timeIntervalSince1970 * 1000)
        var body: [String: Any] = [
            "gatewayId": invitation.gatewayID, "requestId": requestID,
            "pairingToken": invitation.pairingToken, "timestamp": timestamp, "nonce": nonce
        ]
        body.merge(extra) { _, new in new }
        let proof = try GatewayPairingProof.message(action: action, body: body)
        body["signature"] = try deviceKey().signature(for: Data(proof.utf8)).rawRepresentation.base64URLEncodedString()
        let path = action == "request" ? "/api/device-pairing/requests" : "/api/device-pairing/requests/\(requestID)/\(action)"
        let (_, envelope) = try await postToRoute(body, logicalOrigin: origin, peer: invitation.p2pLink, path: path)
        let result: PairingResponse = try verify(envelope, publicKey: invitation.gatewayPublicKey)
        guard result.nonce == nonce, result.gateway.id == invitation.gatewayID,
              result.request.requestId == requestID
        else { throw GatewayPairingError.identityMismatch }
        return result
    }

    private func verifyRefreshRoute(
        logicalOrigin: URL,
        gatewayID: String,
        publicKey: String,
        peer: P2pLinkInvitation?
    ) async throws -> VerifiedRefreshRoute {
        try Task.checkCancellation()
        let nonce = random(24)
        let (origin, challenge) = try await postToRoute(
            ["nonce": nonce],
            logicalOrigin: logicalOrigin,
            peer: peer,
            path: "/api/gateway-identity/challenge"
        )
        let route: RouteProof = try verify(challenge, publicKey: publicKey)
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000)
        let serverTime = route.serverTime ?? nowMs
        guard route.purpose == "gateway-route-v1", route.gatewayId == gatewayID,
              route.nonce == nonce, route.expiresAt > serverTime,
              route.expiresAt <= serverTime + 60000
        else { throw GatewayPairingError.identityMismatch }
        let offset = Int(serverTime) - Int(Date().timeIntervalSince1970 * 1000)
        return VerifiedRefreshRoute(logicalOrigin: logicalOrigin, resolvedOrigin: origin, proofOffset: offset)
    }

    private func completeRefresh(
        verified: VerifiedRefreshRoute,
        context: RefreshContext
    ) async throws -> GatewayPairedConnection {
        proofOffsets[context.gatewayID] = verified.proofOffset
        let adjustedTimestamp = Int(Date().timeIntervalSince1970 * 1000) + verified.proofOffset
        let adjustedProof = "xopc-device-refresh-v2\n\(context.credentialID)\n\(adjustedTimestamp)\n\(context.refreshNonce)\n\(context.requestID)\n\(context.nextToken)\nrequest-proof:1"
        let body: [String: Any] = try [
            "refreshToken": context.refreshToken,
            "nextRefreshToken": context.nextToken,
            "requestId": context.requestID,
            "timestamp": adjustedTimestamp,
            "nonce": context.refreshNonce,
            "requestProofVersion": 1,
            "signature": deviceKey().signature(for: Data(adjustedProof.utf8)).rawRepresentation.base64URLEncodedString()
        ]
        let envelope = try await post(body, to: verified.resolvedOrigin, path: "/api/device-auth/refresh")
        let result: RefreshProof = try verify(envelope, publicKey: context.publicKey)
        guard result.purpose == "device-refresh-v3", result.gatewayId == context.gatewayID,
              result.nonce == context.refreshNonce, result.requestId == context.requestID,
              result.tokens.refreshToken == context.nextToken,
              result.tokens.accessTokenExpiresAt > adjustedTimestamp, result.requestProofVersion == 1
        else { throw GatewayPairingError.identityMismatch }
        registerProofContext(
            token: result.tokens.accessToken,
            gatewayID: context.gatewayID,
            routes: context.routes,
            origin: verified.resolvedOrigin
        )
        return GatewayPairedConnection(
            name: context.name,
            gatewayID: context.gatewayID,
            baseURL: verified.resolvedOrigin,
            accessToken: result.tokens.accessToken,
            accessTokenExpiresAt: Date(timeIntervalSince1970: Double(result.tokens.accessTokenExpiresAt - Int64(verified.proofOffset)) / 1000),
            refreshToken: context.nextToken,
            gatewayPublicKey: context.publicKey,
            routes: context.routes,
            routeKinds: context.routeKinds,
            logicalOrigin: verified.logicalOrigin,
            p2pLink: context.peer
        )
    }

    private enum RefreshRaceOutcome {
        case connected(GatewayPairedConnection)
        case fallback(remainingRoutes: [URL], lastError: Error)
    }

    private func raceRefreshPair(
        pair: (p2p: URL, httpsFallback: URL),
        candidateRoutes: [URL],
        context: RefreshContext,
        fallbackDelay: Duration
    ) async throws -> RefreshRaceOutcome {
        do {
            let winner = try await StaggeredRouteRace.race(
                fallbackDelay: fallbackDelay,
                isFatal: Self.isFatalRefreshError,
                primary: { try await self.verifyRefreshRoute(logicalOrigin: pair.p2p, gatewayID: context.gatewayID, publicKey: context.publicKey, peer: context.peer) },
                fallback: { try await self.verifyRefreshRoute(logicalOrigin: pair.httpsFallback, gatewayID: context.gatewayID, publicKey: context.publicKey, peer: nil) }
            )
            do {
                return try await .connected(completeRefresh(verified: winner, context: context))
            } catch let error where Self.isFatalRefreshError(error) || error is CancellationError {
                throw error
            } catch {
                return .fallback(remainingRoutes: candidateRoutes.filter { $0 != winner.logicalOrigin }, lastError: error)
            }
        } catch let error where Self.isFatalRefreshError(error) || error is CancellationError {
            throw error
        } catch {
            return .fallback(remainingRoutes: candidateRoutes.filter { $0 != pair.p2p && $0 != pair.httpsFallback }, lastError: error)
        }
    }

    private func refresh(
        gatewayID: String, name: String, routes: [URL], publicKey: String, refreshToken: String,
        nextToken: String? = nil, requestID: String? = nil, routeKinds: [String: String] = [:], requiredOrigin: URL? = nil,
        peer: P2pLinkInvitation? = nil, fallbackDelay: Duration = StaggeredRouteRace.defaultFallbackDelay
    ) async throws -> GatewayPairedConnection {
        let parts = refreshToken.dropFirst("xopc_rt_".count).split(separator: "_")
        guard let credentialID = parts.first else { throw GatewayPairingError.missingCredentials }
        let context = RefreshContext(
            gatewayID: gatewayID, name: name, routes: routes, routeKinds: routeKinds,
            publicKey: publicKey, credentialID: String(credentialID), refreshToken: refreshToken,
            nextToken: nextToken ?? "xopc_rt_\(UUID().uuidString.lowercased())_\(random(32))",
            requestID: requestID ?? UUID().uuidString.lowercased(), refreshNonce: random(24), peer: peer
        )
        let candidateRoutes = requiredOrigin.map { [$0] } ?? routes
        var remainingRoutes = candidateRoutes
        var lastError: Error = GatewayPairingError.noVerifiedRoute
        if let pair = Self.happyEyeballsCandidatePair(
            routes: candidateRoutes, routeKinds: routeKinds, peer: peer, requiredOrigin: requiredOrigin
        ) {
            switch try await raceRefreshPair(
                pair: pair, candidateRoutes: candidateRoutes, context: context, fallbackDelay: fallbackDelay
            ) {
            case let .connected(connection):
                return connection
            case let .fallback(remaining, error):
                remainingRoutes = remaining
                lastError = error
            }
        }
        for logicalOrigin in remainingRoutes {
            try Task.checkCancellation()
            do {
                let verified = try await verifyRefreshRoute(
                    logicalOrigin: logicalOrigin, gatewayID: gatewayID, publicKey: publicKey, peer: peer
                )
                return try await completeRefresh(verified: verified, context: context)
            } catch let error where Self.isFatalRefreshError(error) || error is CancellationError {
                throw error
            } catch {
                lastError = error
            }
        }
        throw lastError
    }

    private func registerProofContext(token: String, gatewayID: String, routes: [URL], origin: URL) {
        proofTokens[token] = gatewayID
        let origins = (routes.filter { $0.scheme == "https" } + [origin]).compactMap(XopcLinkLoopback.origin(of:))
        for origin in origins {
            proofOrigins[origin] = gatewayID
        }
        if proofTokens.count > 128 {
            proofTokens = [token: gatewayID]
        }
    }

    private func post(_ body: [String: Any], to origin: URL, path: String) async throws -> SignedEnvelope {
        var request = URLRequest(url: origin.appending(path: path))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
        request.timeoutInterval = 12
        XopcClientMetadata.apply(to: &request)
        XopcLinkLoopback.apply(to: &request)
        let session = XopcLinkLoopback.guardToken(for: origin) == nil ? URLSession.shared : XopcLinkLoopback.session
        let (data, response): (Data, URLResponse)
        do {
            (data, response) = try await session.data(for: request)
        } catch {
            if XopcLinkLoopback.isLoopbackConnectionError(error, for: origin) {
                await linkTransport.invalidatePeerProxy(for: origin)
            }
            throw error
        }
        guard let http = response as? HTTPURLResponse else {
            throw GatewayPairingError.noVerifiedRoute
        }
        if let failure = try? JSONDecoder().decode(PairingFailure.self, from: data),
           let mappedError = Self.mapPairingFailureCode(failure.error.code)
        {
            throw mappedError
        }
        if [401, 403].contains(http.statusCode) {
            throw GatewayPairingError.authenticationDenied
        }
        guard (200 ..< 300).contains(http.statusCode) else { throw GatewayPairingError.noVerifiedRoute }
        return try JSONDecoder().decode(SignedEnvelope.self, from: data)
    }

    private static func mapPairingFailureCode(_ code: String) -> GatewayPairingError? {
        switch code {
        case "PAIRING_EXPIRED": .expired
        case "PAIRING_DENIED", "PAIRING_IDENTITY_MISMATCH": .identityMismatch
        case "PAIRING_REJECTED", "PAIRING_CANCELLED": .rejected
        case "REFRESH_DENIED": .authenticationDenied
        default: nil
        }
    }

    private func verify<T: Decodable>(_ envelope: SignedEnvelope, publicKey: String) throws -> T {
        guard let keyData = Data(base64URL: publicKey), keyData.count == 32,
              let payload = Data(base64URL: envelope.signedPayload),
              let signature = Data(base64URL: envelope.signature),
              let key = try? Curve25519.Signing.PublicKey(rawRepresentation: keyData),
              key.isValidSignature(signature, for: Data(envelope.signedPayload.utf8))
        else { throw GatewayPairingError.identityMismatch }
        return try JSONDecoder().decode(T.self, from: payload)
    }

    private func random(_ count: Int) -> String {
        guard count > 0 else { return "" }
        var data = Data(count: count)
        _ = data.withUnsafeMutableBytes { buffer in
            if let base = buffer.baseAddress {
                _ = SecRandomCopyBytes(kSecRandomDefault, count, base)
            }
        }
        return data.base64URLEncodedString()
    }

    private func deviceKey() throws -> P256.Signing.PrivateKey {
        if let key {
            return key
        }
        let privateKey: P256.Signing.PrivateKey
        if let stored = readSecret("device-key"), let data = Data(base64Encoded: stored) {
            privateKey = try P256.Signing.PrivateKey(rawRepresentation: data)
        } else {
            privateKey = P256.Signing.PrivateKey()
            try saveSecret(privateKey.rawRepresentation.base64EncodedString(), for: "device-key")
        }
        key = privateKey
        return privateKey
    }

    private func readSecret(_ account: String) -> String? {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var value: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &value) == errSecSuccess,
              let data = value as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private func saveSecret(_ value: String, for account: String) throws {
        let identity: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: account
        ]
        let attributes: [String: Any] = [
            kSecValueData as String: Data(value.utf8),
            kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        ]
        let status = SecItemUpdate(identity as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var item = identity
            attributes.forEach { item[$0.key] = $0.value }
            let addStatus = SecItemAdd(item as CFDictionary, nil)
            guard addStatus == errSecSuccess else { throw GatewayPairingError.keychain(addStatus) }
        } else if status != errSecSuccess {
            throw GatewayPairingError.keychain(status)
        }
    }

    private func deleteSecret(_ account: String) {
        let query: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: keychainService,
            kSecAttrAccount as String: account
        ]
        SecItemDelete(query as CFDictionary)
    }
}

private struct RefreshContext: Sendable {
    let gatewayID: String
    let name: String
    let routes: [URL]
    let routeKinds: [String: String]
    let publicKey: String
    let credentialID: String
    let refreshToken: String
    let nextToken: String
    let requestID: String
    let refreshNonce: String
    let peer: P2pLinkInvitation?
}

private struct VerifiedRefreshRoute: Sendable {
    let logicalOrigin: URL
    let resolvedOrigin: URL
    let proofOffset: Int
}

private struct StoredPairing: Codable {
    let gatewayID: String
    let name: String
    let origin: URL
    let publicKey: String
    let refreshToken: String
    let routes: [URL]
    let routeKinds: [String: String]
    let p2pLink: P2pLinkInvitation?
    let pinnedRoute: Bool

    init(gatewayID: String, name: String, origin: URL, publicKey: String, refreshToken: String,
         routes: [URL], routeKinds: [String: String], p2pLink: P2pLinkInvitation?, pinnedRoute: Bool = false)
    {
        self.gatewayID = gatewayID
        self.name = name
        self.origin = origin
        self.publicKey = publicKey
        self.refreshToken = refreshToken
        self.routes = routes
        self.routeKinds = routeKinds
        self.p2pLink = p2pLink
        self.pinnedRoute = pinnedRoute
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        gatewayID = try container.decode(String.self, forKey: .gatewayID)
        name = try container.decode(String.self, forKey: .name)
        origin = try container.decode(URL.self, forKey: .origin)
        publicKey = try container.decode(String.self, forKey: .publicKey)
        refreshToken = try container.decode(String.self, forKey: .refreshToken)
        routes = try container.decodeIfPresent([URL].self, forKey: .routes) ?? [origin]
        routeKinds = try container.decodeIfPresent([String: String].self, forKey: .routeKinds) ?? [:]
        p2pLink = try container.decodeIfPresent(P2pLinkInvitation.self, forKey: .p2pLink)
        pinnedRoute = try container.decodeIfPresent(Bool.self, forKey: .pinnedRoute) ?? false
    }
}

private struct RefreshAttempt: Codable {
    let refreshToken: String
    let nextRefreshToken: String
    let requestID: String
}

private struct PairingJournal: Codable {
    let link: String
    let origin: URL
    let requestID: String
    let idempotencyKey: String
    let refreshToken: String
    let nextRefreshToken: String
    let refreshRequestID: String
    let p2pEndpointID: String?
}

private struct SignedEnvelope: Decodable {
    let signedPayload: String
    let signature: String
}

private struct PairingFailure: Decodable {
    let error: Detail

    struct Detail: Decodable {
        let code: String
    }
}

private struct ProbeProof: Decodable {
    let gatewayId: String
    let pairingId: String
    let issuedAt: Int64
}

private struct RouteProof: Decodable {
    let purpose: String
    let gatewayId: String
    let nonce: String
    let serverTime: Int64?
    let expiresAt: Int64
}

private struct PairingResponse: Decodable {
    let request: PairingRequest
    let gateway: PairingGateway
    let nonce: String
    let routes: [PairingRoute]?
}

private struct PairingRequest: Decodable {
    let requestId: String
    let status: String
    let confirmationCode: String?
    let expiresAt: Int64
    let deviceId: String?
}

private struct PairingGateway: Decodable {
    let id: String
    let name: String
}

private struct PairingRoute: Decodable {
    let id: String
    let kind: String
    let url: String
}

private struct RefreshProof: Decodable {
    let purpose: String
    let gatewayId: String
    let nonce: String
    let requestId: String
    let requestProofVersion: Int?
    let tokens: RefreshTokens
}

private struct RefreshTokens: Decodable {
    let accessToken: String
    let accessTokenExpiresAt: Int64
    let refreshToken: String
    let refreshTokenExpiresAt: Int64
}

private struct P2pBootstrapReply: Decodable {
    let ok: Bool
    let available: Bool?
    let signedPayload: String?
    let signature: String?
}

private struct P2pBootstrapPayload: Decodable {
    let purpose: String
    let gatewayId: String
    let deviceId: String
    let gatewayEndpointId: String
    let relayUrls: [String]
    let discoveryUrl: String?
    let directAddrs: [String]?
    let issuedAt: Int64
}
