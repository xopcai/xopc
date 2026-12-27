import Foundation

enum ChatConnectionPhase: Equatable, Sendable {
    case reconnecting, phoneOffline, connected
}

enum NetworkStatus: String, Equatable, Sendable {
    case unknown, offline, online
}

enum ConnectingStage: String, Equatable, Sendable {
    case preparing, opening, synchronizing
}

enum ConnectionBlockedReason: String, Equatable, Sendable {
    case authentication, configuration, permission, unsupported
}

enum TransportPhase: Equatable, Sendable {
    case available
    case offline
    case connecting(stage: ConnectingStage)
    case backoff(attempt: Int, retryAtMs: Int64?, reason: String?)
    case connected
    case blocked(reason: ConnectionBlockedReason)

    var chatConnectionPhase: ChatConnectionPhase {
        switch self {
        case .connected: .connected
        case .offline: .phoneOffline
        case .available, .connecting, .backoff, .blocked: .reconnecting
        }
    }

    var isConnecting: Bool {
        if case .connecting = self {
            return true
        }
        return false
    }

    var isBackoff: Bool {
        if case .backoff = self {
            return true
        }
        return false
    }

    var isBlocked: Bool {
        if case .blocked = self {
            return true
        }
        return false
    }
}

enum SubscriptionSyncState: String, Equatable, Sendable {
    case empty, cached, synchronizing, live
}

enum WakeupReason: String, Equatable, Sendable {
    case applicationActive
    case applicationActiveProbe
    case applicationActiveLong
    case credentialsChanged
    case networkChanged
    case retryRequested
    case applicationFocused

    var resetsRetryBackoff: Bool {
        switch self {
        case .applicationActive, .applicationActiveProbe, .applicationActiveLong, .networkChanged, .retryRequested:
            true
        case .credentialsChanged, .applicationFocused:
            false
        }
    }
}

enum RouteKind: String, Equatable, Sendable {
    case loopback, lan, remote

    var answersQuickly: Bool {
        self == .loopback || self == .lan
    }

    static func isLoopbackHost(_ rawHost: String?) -> Bool {
        guard let rawHost else { return false }
        let host = rawHost
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
            .trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        if host == "localhost" || host.hasSuffix(".localhost") || host == "127.0.0.1" || host == "::1" || host == "0:0:0:0:0:0:0:1" {
            return true
        }
        if let octets = parseIPv4Octets(host) {
            return octets[0] == 127
        }
        return false
    }

    static func isP2pLink(url: URL) -> Bool {
        url.scheme?.lowercased() == "xopc-p2p" || XopcLinkLoopback.guardToken(for: url) != nil
    }

    static func classify(url: URL) -> RouteKind {
        if isP2pLink(url: url) {
            return .remote
        }
        guard let host = url.host?.lowercased() else { return .remote }
        if isLoopbackHost(host) {
            return .loopback
        }
        if host.hasSuffix(".local") || !host.contains(".") {
            return .lan
        }
        if isPrivateLANIPv4(host) || isLinkLocalOrULAIPv6(host) {
            return .lan
        }
        return .remote
    }

    static func resolveNetworkStatus(_ osStatus: NetworkStatus, routeKind: RouteKind) -> NetworkStatus {
        // Loopback connections live on the device itself; OS offline reports must probe instead of parking.
        if osStatus == .offline, routeKind == .loopback {
            return .unknown
        }
        return osStatus
    }

    private static func isPrivateLANIPv4(_ host: String) -> Bool {
        guard let octets = parseIPv4Octets(host) else { return false }
        let (firstOctet, secondOctet) = (octets[0], octets[1])
        if firstOctet == 10 {
            return true
        }
        if firstOctet == 100, (64 ... 127).contains(secondOctet) {
            return true
        }
        if firstOctet == 172, (16 ... 31).contains(secondOctet) {
            return true
        }
        if firstOctet == 192, secondOctet == 168 {
            return true
        }
        return firstOctet == 169 && secondOctet == 254
    }

    private static func parseIPv4Octets(_ host: String) -> [Int]? {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4 else { return nil }
        var octets: [Int] = []
        octets.reserveCapacity(4)
        for part in parts {
            guard !part.isEmpty, part.allSatisfy({ $0.isASCII && $0.isNumber }),
                  let value = Int(part), (0 ... 255).contains(value)
            else {
                return nil
            }
            octets.append(value)
        }
        return octets
    }

    private static func isLinkLocalOrULAIPv6(_ host: String) -> Bool {
        let bare = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]")).lowercased()
        return bare.hasPrefix("fe80:") || bare.hasPrefix("fc") || bare.hasPrefix("fd")
    }
}

struct ConnectionBackoffPolicy: Sendable {
    static let baseDelayMs: Int64 = 1000
    static let maxDelayMs: Int64 = 300_000
    static let foregroundMaxDelayMs: Int64 = 15000
    static let sessionLossDelayMs: Int64 = 250
    static let stabilityResetAfterMs: Int64 = 30000

    static func delayMs(failureCount: Int, established: Bool, random: Double, foreground: Bool = false) -> Int64 {
        let clamped = min(max(random, 0.0), 1.0)
        if established, failureCount == 0 {
            return Int64((Double(sessionLossDelayMs) * (0.5 + clamped * 0.5)).rounded())
        }
        let exponent = min(max(failureCount, 0) + 1, 20)
        let ceiling = min(foreground ? foregroundMaxDelayMs : maxDelayMs, baseDelayMs * Int64(1 << exponent))
        return Int64((Double(ceiling) / 2.0 + (Double(ceiling) / 2.0) * clamped).rounded())
    }
}

struct ProbePlan: Equatable, Sendable {
    static let foregroundTimeoutMs: Int64 = 15000
    static let quickTimeoutMs: Int64 = 3000
    static let longResumeTimeoutMs: Int64 = 1500
    static let silentCheckAfterMs: Int64 = 500
    static let silentRecheckEveryMs: Int64 = 1000
    static let frameCheckEveryMs: Int64 = 100
    static let remoteSilentFloorMs: Int64 = 2500
    static let longBackgroundThresholdMs: Int64 = 30000

    let timeoutMs: Int64
    let toleratesMiss: Bool
    let silentCheckAfterMs: Int64?
    let silentRecheckEveryMs: Int64
    let remoteSilentFloorMs: Int64?
    let isLongResume: Bool

    static func shouldVerifyHeartbeat(
        foreground: Bool, now: Date, lastReceived: Date, lastPing: Date
    ) -> Bool {
        foreground && lastPing > lastReceived && now.timeIntervalSince(lastReceived) >= 20
            && now.timeIntervalSince(lastPing) >= 5
    }

    static func forWakeup(
        _ reason: WakeupReason,
        routeKind: RouteKind,
        networkStatus: NetworkStatus = .unknown,
        isP2pLink: Bool = false
    ) -> ProbePlan? {
        let silentFloor: Int64? = routeKind.answersQuickly ? nil : remoteSilentFloorMs
        switch reason {
        case .applicationActive:
            return ProbePlan(
                timeoutMs: foregroundTimeoutMs, toleratesMiss: true,
                silentCheckAfterMs: nil, silentRecheckEveryMs: silentRecheckEveryMs,
                remoteSilentFloorMs: nil, isLongResume: false
            )
        case .applicationActiveLong:
            return ProbePlan(
                timeoutMs: routeKind.answersQuickly ? longResumeTimeoutMs : quickTimeoutMs, toleratesMiss: false,
                silentCheckAfterMs: silentCheckAfterMs, silentRecheckEveryMs: silentRecheckEveryMs,
                remoteSilentFloorMs: silentFloor, isLongResume: true
            )
        case .applicationActiveProbe, .retryRequested:
            let timeout = (reason == .retryRequested || routeKind.answersQuickly || isP2pLink) ? quickTimeoutMs : foregroundTimeoutMs
            return ProbePlan(
                timeoutMs: timeout, toleratesMiss: false,
                silentCheckAfterMs: silentCheckAfterMs, silentRecheckEveryMs: silentRecheckEveryMs,
                remoteSilentFloorMs: silentFloor, isLongResume: false
            )
        case .networkChanged:
            let timeout = (networkStatus == .offline || routeKind.answersQuickly || isP2pLink) ? quickTimeoutMs : foregroundTimeoutMs
            return ProbePlan(
                timeoutMs: timeout, toleratesMiss: false,
                silentCheckAfterMs: silentCheckAfterMs, silentRecheckEveryMs: silentRecheckEveryMs,
                remoteSilentFloorMs: silentFloor, isLongResume: false
            )
        case .credentialsChanged, .applicationFocused:
            return nil
        }
    }
}

enum ProbeOutcome: Equatable, Sendable {
    case alive, silent, timedOut, failed
}

enum ConnectionFailureClassification: Equatable, Sendable {
    case transient(String)
    case blocked(reason: ConnectionBlockedReason, detail: String)

    var blockedReason: ConnectionBlockedReason? {
        if case let .blocked(reason, _) = self {
            return reason
        }
        return nil
    }

    var detail: String {
        switch self {
        case let .transient(detail), let .blocked(_, detail): detail
        }
    }

    static func classify(error: Error?, closeCode: Int? = nil, errorCode: String? = nil) -> ConnectionFailureClassification {
        if let closeBlocked = classifyCloseCode(closeCode) {
            return closeBlocked
        }
        if let codeBlocked = classifyErrorCode(errorCode) {
            return codeBlocked
        }
        if let clientBlocked = classifyClientError(error as? GatewayClientError) {
            return clientBlocked
        }
        if let pairingBlocked = classifyPairingError(error as? GatewayPairingError) {
            return pairingBlocked
        }
        if let blocked = error as? ConnectionBlockedError {
            return .blocked(reason: blocked.reason, detail: blocked.detail)
        }
        return .transient(error?.localizedDescription ?? "Transport disconnected")
    }

    private static func classifyCloseCode(_ closeCode: Int?) -> ConnectionFailureClassification? {
        switch closeCode {
        case 4401, 4403: .blocked(reason: .authentication, detail: "Realtime authentication denied (\(closeCode ?? 0))")
        case 4409: .blocked(reason: .unsupported, detail: "Client or gateway update required (4409)")
        case 1009: .blocked(reason: .configuration, detail: "Realtime frame or configuration rejected (\(closeCode ?? 0))")
        case 4400: .blocked(reason: .configuration, detail: "Invalid realtime protocol frame (4400)")
        default: nil
        }
    }

    private static func classifyErrorCode(_ errorCode: String?) -> ConnectionFailureClassification? {
        guard let normalized = errorCode?.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() else { return nil }
        switch normalized {
        case "DEVICE_AUTH_DENIED", "INVALID_REALTIME_TICKET", "UNAUTHORIZED", "FORBIDDEN":
            return .blocked(reason: .authentication, detail: normalized)
        case "CLIENT_UPDATE_REQUIRED", "GATEWAY_UPDATE_REQUIRED":
            return .blocked(reason: .unsupported, detail: normalized)
        default:
            return nil
        }
    }

    private static func classifyClientError(_ clientError: GatewayClientError?) -> ConnectionFailureClassification? {
        guard let clientError else { return nil }
        switch clientError {
        case let .http(statusCode, message):
            if statusCode == 401 || statusCode == 403 {
                return .blocked(reason: .authentication, detail: message ?? "HTTP \(statusCode)")
            }
            if statusCode == 426 {
                return .blocked(reason: .unsupported, detail: message ?? "HTTP 426")
            }
            return .transient(message ?? "HTTP \(statusCode)")
        case let .server(message):
            let upper = message.uppercased()
            if upper.contains("DEVICE_AUTH_DENIED") || upper.contains("INVALID_REALTIME_TICKET") {
                return .blocked(reason: .authentication, detail: message)
            }
            if upper.contains("CLIENT_UPDATE_REQUIRED") || upper.contains("GATEWAY_UPDATE_REQUIRED")
                || message.contains("协议版本不兼容")
            {
                return .blocked(reason: .unsupported, detail: message)
            }
            return .transient(message)
        case let .insufficientCredits(message):
            return .blocked(reason: .authentication, detail: message ?? "INSUFFICIENT_CREDITS")
        case .invalidURL, .invalidResponse, .invalidPayload, .voiceSessionConflict, .voiceError, .transport:
            return .transient(clientError.localizedDescription)
        }
    }

    private static func classifyPairingError(_ pairingError: GatewayPairingError?) -> ConnectionFailureClassification? {
        guard let pairingError else { return nil }
        switch pairingError {
        case .authenticationDenied, .missingCredentials, .identityMismatch:
            return .blocked(reason: .authentication, detail: pairingError.localizedDescription)
        default:
            return .transient(pairingError.localizedDescription)
        }
    }
}

struct ConnectionBlockedError: Error, Equatable, Sendable {
    let reason: ConnectionBlockedReason
    let detail: String
}
