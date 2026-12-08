// swiftlint:disable file_length
import CryptoKit
import Foundation
import Security

struct P2pLinkInvitation: Codable, Equatable, Sendable {
    let endpointId: String
    let relayUrl: URL
    let discoveryUrl: URL?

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

    static func parse(_ link: String, allowExpired: Bool = false) throws -> Self {
        let prefix = "https://link.xopc.ai/c#"
        let text = link.trimmingCharacters(in: .whitespacesAndNewlines)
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
    case invalidInvitation, identityMismatch, noVerifiedRoute, rejected, expired, invalidResponse, missingCredentials
    case authenticationDenied
    case keychain(OSStatus)

    var errorDescription: String? {
        switch self {
        case .invalidInvitation: "二维码或连接链接无效，或已过期。"
        case .identityMismatch: "Gateway 身份验证失败，请重新扫码。"
        case .noVerifiedRoute: "无法连接并验证 Gateway，请检查电脑网络。"
        case .rejected: "电脑端拒绝了连接请求。"
        case .expired: "连接请求已过期，请在电脑上重新生成二维码。"
        case .invalidResponse: "Gateway 返回了无效的配对响应。"
        case .missingCredentials: "设备凭据已丢失，请重新扫码连接。"
        case .authenticationDenied: "设备连接已被 Gateway 拒绝，请重新扫码连接。"
        case let .keychain(status): "无法保存设备凭据（钥匙串错误 \(status)）。"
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

    // The signed wire format has independent fields in a fixed order.
    // swiftlint:disable:next function_parameter_count
    static func message(gatewayID: String, credential: String, method: String, target: String,
                        bodyHash: String, headers: [String], timestamp: Int, nonce: String) -> String
    {
        (["xopc-request-v1", gatewayID, digest(Data(credential.utf8)), method, target, bodyHash]
            + headers + [String(timestamp), nonce]).joined(separator: "\n")
    }
}

@MainActor
// swiftlint:disable:next type_body_length
final class GatewayPairingService {
    static let shared = GatewayPairingService()

    private let keychainService = "ai.xopc.xopc.device-pairing"
    private let linkTransport = XopcLinkTransport()
    private var proofOffsets: [String: Int] = [:]
    private var proofTokens: [String: String] = [:]
    private var proofOrigins: [String: String] = [:]
    private var key: P256.Signing.PrivateKey?
    private var refreshTasks: [String: (id: UUID, task: Task<GatewayPairedConnection?, Error>)] = [:]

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

    func save(_ connection: GatewayPairedConnection, profileID: String) throws {
        let stored = StoredPairing(
            gatewayID: connection.gatewayID, name: connection.name,
            origin: connection.storedOrigin, publicKey: connection.gatewayPublicKey,
            refreshToken: connection.refreshToken, routes: connection.routes, routeKinds: connection.routeKinds,
            p2pLink: connection.p2pLink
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

    func refresh(profileID: String, requiredOrigin: URL? = nil) async throws -> GatewayPairedConnection? {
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
        let task = Task { try await refreshStoredProfile(profileID: profileID, requiredOrigin: requiredOrigin) }
        refreshTasks[profileID] = (id, task)
        defer {
            if refreshTasks[profileID]?.id == id {
                refreshTasks[profileID] = nil
            }
        }
        return try await task.value
    }

    private func storedPairing(profileID: String) -> StoredPairing? {
        guard let text = readSecret("profile:\(profileID)"),
              let data = Data(base64Encoded: text) else { return nil }
        return try? JSONDecoder().decode(StoredPairing.self, from: data)
    }

    private func refreshStoredProfile(profileID: String, requiredOrigin: URL?) async throws -> GatewayPairedConnection? {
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
        let connection = try await refresh(
            gatewayID: stored.gatewayID, name: stored.name,
            routes: [stored.origin] + stored.routes.filter { $0 != stored.origin },
            publicKey: stored.publicKey, refreshToken: stored.refreshToken,
            nextToken: attempt.nextRefreshToken, requestID: attempt.requestID,
            routeKinds: stored.routeKinds, requiredOrigin: requiredOrigin, peer: stored.p2pLink
        )
        try Task.checkCancellation()
        try save(connection, profileID: profileID)
        deleteSecret(attemptKey)
        return connection
    }

    func signedRequest(_ original: URLRequest) throws -> URLRequest {
        var request = original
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

    func signedSocketRequest(_ original: URLRequest, ticket: String) throws -> URLRequest {
        guard let url = original.url, let origin = XopcLinkLoopback.origin(of: url),
              let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
        else { throw GatewayPairingError.invalidResponse }
        var request = original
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
        let timestamp = Int(Date().timeIntervalSince1970 * 1000) + (proofOffsets[gatewayID] ?? 0)
        let nonce = random(24)
        let bodyHash = GatewayRequestProof.digest(body)
        let message = GatewayRequestProof.message(gatewayID: gatewayID, credential: credential, method: method,
                                                  target: target, bodyHash: bodyHash, headers: headers, timestamp: timestamp, nonce: nonce)
        let signature = try deviceKey().signature(for: Data(message.utf8)).rawRepresentation.base64URLEncodedString()
        return "\(timestamp).\(nonce).\(bodyHash).\(signature)"
    }

    private func resolveOrigin(_ route: URL, peer: P2pLinkInvitation?) async throws -> URL {
        if let peer, route == peer.routeURL {
            return try await linkTransport.ensurePeerProxy(for: peer).localBaseURL
        }
        guard route.scheme == "https" else { throw GatewayPairingError.noVerifiedRoute }
        return route
    }

    private func probe(_ invitation: GatewayPairingInvitation, useP2p: Bool) async throws -> URL {
        let peer = useP2p ? invitation.p2pLink : nil
        for route in [peer?.routeURL].compactMap(\.self) + invitation.origins {
            do {
                let origin = try await resolveOrigin(route, peer: peer)
                let envelope = try await post(
                    ["pairingId": invitation.pairingID], to: origin,
                    path: "/api/device-pairing/probe"
                )
                let proof: ProbeProof = try verify(envelope, publicKey: invitation.gatewayPublicKey)
                guard proof.gatewayId == invitation.gatewayID,
                      proof.pairingId == invitation.pairingID,
                      abs(Date().timeIntervalSince1970 * 1000 - Double(proof.issuedAt)) < 300_000
                else { throw GatewayPairingError.identityMismatch }
                return route
            } catch GatewayPairingError.identityMismatch {
                throw GatewayPairingError.identityMismatch
            } catch is CancellationError {
                throw CancellationError()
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
        let resolved = try await resolveOrigin(origin, peer: invitation.p2pLink)
        let envelope = try await post(body, to: resolved, path: path)
        let result: PairingResponse = try verify(envelope, publicKey: invitation.gatewayPublicKey)
        guard result.nonce == nonce, result.gateway.id == invitation.gatewayID,
              result.request.requestId == requestID
        else { throw GatewayPairingError.identityMismatch }
        return result
    }

    // Keep the signed refresh challenge and response validation together.
    // swiftlint:disable:next function_body_length
    private func refresh(
        gatewayID: String, name: String, routes: [URL], publicKey: String, refreshToken: String,
        nextToken: String? = nil, requestID: String? = nil, routeKinds: [String: String] = [:], requiredOrigin: URL? = nil,
        peer: P2pLinkInvitation? = nil
    ) async throws -> GatewayPairedConnection {
        let parts = refreshToken.dropFirst("xopc_rt_".count).split(separator: "_")
        guard let credentialID = parts.first else { throw GatewayPairingError.missingCredentials }
        let nextToken = nextToken ?? "xopc_rt_\(UUID().uuidString.lowercased())_\(random(32))"
        let requestID = requestID ?? UUID().uuidString.lowercased()
        let refreshNonce = random(24)
        let timestamp = Int(Date().timeIntervalSince1970 * 1000)
        let proof = "xopc-device-refresh-v2\n\(credentialID)\n\(timestamp)\n\(refreshNonce)\n\(requestID)\n\(nextToken)\nrequest-proof:1"
        var body: [String: Any] = try [
            "refreshToken": refreshToken, "nextRefreshToken": nextToken,
            "requestId": requestID, "timestamp": timestamp, "nonce": refreshNonce, "requestProofVersion": 1,
            "signature": deviceKey().signature(for: Data(proof.utf8)).rawRepresentation.base64URLEncodedString()
        ]
        var lastError: Error = GatewayPairingError.noVerifiedRoute
        for logicalOrigin in requiredOrigin.map({ [$0] }) ?? routes {
            try Task.checkCancellation()
            do {
                let origin = try await resolveOrigin(logicalOrigin, peer: peer)
                let nonce = random(24)
                let challenge = try await post(["nonce": nonce], to: origin, path: "/api/gateway-identity/challenge")
                let route: RouteProof = try verify(challenge, publicKey: publicKey)
                guard route.purpose == "gateway-route-v1", route.gatewayId == gatewayID,
                      route.nonce == nonce, route.expiresAt > (route.serverTime ?? Int64(Date().timeIntervalSince1970 * 1000)),
                      route.expiresAt <= (route.serverTime ?? Int64(Date().timeIntervalSince1970 * 1000)) + 60000
                else { throw GatewayPairingError.identityMismatch }
                let serverTime = route.serverTime ?? Int64(Date().timeIntervalSince1970 * 1000)
                proofOffsets[gatewayID] = Int(serverTime) - Int(Date().timeIntervalSince1970 * 1000)
                let adjustedTimestamp = Int(Date().timeIntervalSince1970 * 1000) + (proofOffsets[gatewayID] ?? 0)
                body["timestamp"] = adjustedTimestamp
                let adjustedProof = "xopc-device-refresh-v2\n\(credentialID)\n\(adjustedTimestamp)\n\(refreshNonce)\n\(requestID)\n\(nextToken)\nrequest-proof:1"
                body["signature"] = try deviceKey().signature(for: Data(adjustedProof.utf8)).rawRepresentation.base64URLEncodedString()
                let envelope = try await post(body, to: origin, path: "/api/device-auth/refresh")
                let result: RefreshProof = try verify(envelope, publicKey: publicKey)
                guard result.purpose == "device-refresh-v3", result.gatewayId == gatewayID,
                      result.nonce == refreshNonce, result.requestId == requestID,
                      result.tokens.refreshToken == nextToken,
                      result.tokens.accessTokenExpiresAt > adjustedTimestamp, result.requestProofVersion == 1
                else { throw GatewayPairingError.identityMismatch }
                registerProofContext(token: result.tokens.accessToken, gatewayID: gatewayID, routes: routes, origin: origin)
                return GatewayPairedConnection(
                    name: name, gatewayID: gatewayID, baseURL: origin,
                    accessToken: result.tokens.accessToken,
                    accessTokenExpiresAt: Date(timeIntervalSince1970: Double(result.tokens.accessTokenExpiresAt - Int64(proofOffsets[gatewayID] ?? 0)) / 1000),
                    refreshToken: nextToken, gatewayPublicKey: publicKey, routes: routes, routeKinds: routeKinds,
                    logicalOrigin: logicalOrigin, p2pLink: peer
                )
            } catch GatewayPairingError.identityMismatch {
                throw GatewayPairingError.identityMismatch
            } catch GatewayPairingError.authenticationDenied {
                throw GatewayPairingError.authenticationDenied
            } catch is CancellationError {
                throw CancellationError()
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
        XopcLinkLoopback.apply(to: &request)
        let session = XopcLinkLoopback.guardToken(for: origin) == nil ? URLSession.shared : XopcLinkLoopback.session
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else {
            throw GatewayPairingError.noVerifiedRoute
        }
        if let failure = try? JSONDecoder().decode(PairingFailure.self, from: data) {
            switch failure.error.code {
            case "PAIRING_EXPIRED": throw GatewayPairingError.expired
            case "PAIRING_DENIED", "PAIRING_IDENTITY_MISMATCH": throw GatewayPairingError.identityMismatch
            case "PAIRING_REJECTED", "PAIRING_CANCELLED": throw GatewayPairingError.rejected
            case "REFRESH_DENIED": throw GatewayPairingError.authenticationDenied
            default: break
            }
        }
        if [401, 403].contains(http.statusCode) {
            throw GatewayPairingError.authenticationDenied
        }
        guard (200 ..< 300).contains(http.statusCode) else { throw GatewayPairingError.noVerifiedRoute }
        return try JSONDecoder().decode(SignedEnvelope.self, from: data)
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
        var data = Data(count: count)
        _ = data.withUnsafeMutableBytes { SecRandomCopyBytes(kSecRandomDefault, count, $0.baseAddress!) }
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

private struct StoredPairing: Codable {
    let gatewayID: String
    let name: String
    let origin: URL
    let publicKey: String
    let refreshToken: String
    let routes: [URL]
    let routeKinds: [String: String]
    let p2pLink: P2pLinkInvitation?

    init(gatewayID: String, name: String, origin: URL, publicKey: String, refreshToken: String,
         routes: [URL], routeKinds: [String: String], p2pLink: P2pLinkInvitation?)
    {
        self.gatewayID = gatewayID
        self.name = name
        self.origin = origin
        self.publicKey = publicKey
        self.refreshToken = refreshToken
        self.routes = routes
        self.routeKinds = routeKinds
        self.p2pLink = p2pLink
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
