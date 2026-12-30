import Foundation
import os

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

    var isConnected: Bool {
        self == .connected
    }

    var isOffline: Bool {
        self == .offline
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

    var isRecovering: Bool {
        switch self {
        case .available, .connecting, .backoff, .blocked: true
        case .connected, .offline: false
        }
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

enum NetworkQuality: String, Equatable, Sendable {
    case good, degraded, poor, offline
}

enum RequestPriority: String, Equatable, Sendable {
    case p0Critical = "p0_critical"
    case p1Visible = "p1_visible"
    case p2Background = "p2_background"
}

struct ImageCompressionTarget: Equatable, Sendable {
    let maxDimension: Int
    let targetBytes: Int
    let quality: Int
}

struct AdaptiveNetworkPolicy: Equatable, Sendable {
    let quality: NetworkQuality
    let pingIntervalMs: Int64
    let quickProbeTimeoutMs: Int64
    let remoteSilentFloorMs: Int64
    let tolerateProbeMiss: Bool
    let maxTotalConcurrency: Int
    let maxP2Concurrency: Int
    let pauseP2Background: Bool
    let interactiveDeadlineMs: Int64
    let uploadChunkBytes: Int
    let imageTarget: ImageCompressionTarget

    static func forQuality(_ quality: NetworkQuality) -> Self {
        switch quality {
        case .good:
            Self(
                quality: quality,
                pingIntervalMs: 15000,
                quickProbeTimeoutMs: 3000,
                remoteSilentFloorMs: 2500,
                tolerateProbeMiss: false,
                maxTotalConcurrency: 8,
                maxP2Concurrency: 4,
                pauseP2Background: false,
                interactiveDeadlineMs: 12000,
                uploadChunkBytes: 512 * 1024,
                imageTarget: ImageCompressionTarget(maxDimension: 2048, targetBytes: 2 * 1024 * 1024, quality: 85)
            )
        case .degraded:
            Self(
                quality: quality,
                pingIntervalMs: 15000,
                quickProbeTimeoutMs: 5000,
                remoteSilentFloorMs: 3000,
                tolerateProbeMiss: false,
                maxTotalConcurrency: 4,
                maxP2Concurrency: 1,
                pauseP2Background: false,
                interactiveDeadlineMs: 15000,
                uploadChunkBytes: 256 * 1024,
                imageTarget: ImageCompressionTarget(maxDimension: 1600, targetBytes: 1024 * 1024, quality: 74)
            )
        case .poor:
            Self(
                quality: quality,
                pingIntervalMs: 18000,
                quickProbeTimeoutMs: 8000,
                remoteSilentFloorMs: 4000,
                tolerateProbeMiss: true,
                maxTotalConcurrency: 2,
                maxP2Concurrency: 0,
                pauseP2Background: true,
                interactiveDeadlineMs: 15000,
                uploadChunkBytes: 128 * 1024,
                imageTarget: ImageCompressionTarget(maxDimension: 1280, targetBytes: 400 * 1024, quality: 64)
            )
        case .offline:
            Self(
                quality: quality,
                pingIntervalMs: 25000,
                quickProbeTimeoutMs: 3000,
                remoteSilentFloorMs: 2500,
                tolerateProbeMiss: false,
                maxTotalConcurrency: 0,
                maxP2Concurrency: 0,
                pauseP2Background: true,
                interactiveDeadlineMs: 0,
                uploadChunkBytes: 128 * 1024,
                imageTarget: ImageCompressionTarget(maxDimension: 1280, targetBytes: 400 * 1024, quality: 64)
            )
        }
    }
}

actor XopcNetBridge {
    static let shared = XopcNetBridge(publishSnapshot: true)
    private static let sharedPolicySnapshot = OSAllocatedUnfairLock(initialState: AdaptiveNetworkPolicy.forQuality(.good))

    nonisolated static func currentPolicySnapshot() -> AdaptiveNetworkPolicy {
        sharedPolicySnapshot.withLock { $0 }
    }

    private struct Sample {
        let atMs: Int64
        let failed: Bool
    }

    private let publishSnapshot: Bool
    private let windowMs: Int64 = 30000
    private let maxSamples = 24
    private let upgradeStableMs: Int64 = 10000

    private var environment: NetworkEnvironment = .other
    private var offline = false
    private var constrained = false
    private var ewmaRttMs: Double?
    private var samples: [Sample] = []
    private var currentQuality: NetworkQuality = .good
    private var lastDowngradeAtMs: Int64 = 0

    init(publishSnapshot: Bool = false) {
        self.publishSnapshot = publishSnapshot
    }

    func quality() -> NetworkQuality {
        currentQuality
    }

    func policy() -> AdaptiveNetworkPolicy {
        AdaptiveNetworkPolicy.forQuality(currentQuality)
    }

    @discardableResult
    func updateOsState(
        environment: NetworkEnvironment,
        offline: Bool = false,
        constrained: Bool = false,
        nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
    ) -> NetworkQuality {
        let envChanged = self.environment != environment || self.offline != offline
        self.environment = environment
        self.offline = offline
        self.constrained = constrained
        if envChanged {
            samples.removeAll()
            ewmaRttMs = nil
            lastDowngradeAtMs = 0
        }
        return recompute(nowMs: nowMs, immediateUpgrade: envChanged)
    }

    @discardableResult
    func recordSample(
        rttMs: Int64? = nil,
        failed: Bool = false,
        nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)
    ) -> NetworkQuality {
        prune(nowMs: nowMs)
        if samples.count >= maxSamples {
            samples.removeFirst()
        }
        samples.append(Sample(atMs: nowMs, failed: failed))
        if !failed, let rttMs {
            ewmaRttMs = ewmaRttMs.map { $0 * 0.7 + Double(rttMs) * 0.3 } ?? Double(rttMs)
        }
        return recompute(nowMs: nowMs, immediateUpgrade: false)
    }

    private func prune(nowMs: Int64) {
        samples.removeAll { nowMs - $0.atMs > windowMs }
    }

    private func failureRate(nowMs: Int64) -> Double {
        prune(nowMs: nowMs)
        guard !samples.isEmpty else { return 0 }
        let failedCount = samples.filter(\.failed).count
        return Double(failedCount) / Double(samples.count)
    }

    private func rank(_ q: NetworkQuality) -> Int {
        switch q {
        case .good: 3
        case .degraded: 2
        case .poor: 1
        case .offline: 0
        }
    }

    private func recompute(nowMs: Int64, immediateUpgrade: Bool) -> NetworkQuality {
        let raw: NetworkQuality
        if offline {
            raw = .offline
        } else if constrained {
            raw = .poor
        } else {
            let rtt = ewmaRttMs ?? 0
            let rate = failureRate(nowMs: nowMs)
            if rtt > 800 || rate > 0.10 {
                raw = .poor
            } else if rtt >= 250 || rate >= 0.02 {
                raw = .degraded
            } else {
                raw = .good
            }
        }
        if immediateUpgrade || currentQuality == .offline || raw == .offline {
            currentQuality = raw
            if rank(raw) < rank(.good) {
                lastDowngradeAtMs = nowMs
            }
        } else if rank(raw) < rank(currentQuality) {
            currentQuality = raw
            lastDowngradeAtMs = nowMs
        } else if rank(raw) > rank(currentQuality), nowMs - lastDowngradeAtMs >= upgradeStableMs {
            currentQuality = raw
        }
        if publishSnapshot {
            let nextPolicy = AdaptiveNetworkPolicy.forQuality(currentQuality)
            Self.sharedPolicySnapshot.withLock { $0 = nextPolicy }
        }
        return currentQuality
    }
}

extension ImageUploadOptimizer {
    static func optimizeForCurrentQuality(
        data: Data,
        name: String,
        mimeType: String,
        hardMaxBytes: Int = ImageUploadOptimizer.targetBytes
    ) -> OptimizedImageUpload {
        let policy = XopcNetBridge.currentPolicySnapshot()
        let effectiveTarget = min(policy.imageTarget.targetBytes, hardMaxBytes)
        let skipBelow = policy.quality == .poor ? min(skipBelowBytes, effectiveTarget) : skipBelowBytes
        return optimize(
            data: data,
            name: name,
            mimeType: mimeType,
            targetBytes: effectiveTarget,
            maxDimension: policy.imageTarget.maxDimension,
            hardMaxBytes: hardMaxBytes,
            skipBelowBytes: skipBelow
        )
    }

    static func optimizeFileForCurrentQuality(
        at url: URL,
        name: String,
        mimeType: String,
        hardMaxBytes: Int = ImageUploadOptimizer.targetBytes
    ) throws -> OptimizedImageUpload {
        let policy = XopcNetBridge.currentPolicySnapshot()
        let effectiveTarget = min(policy.imageTarget.targetBytes, hardMaxBytes)
        let skipBelow = policy.quality == .poor ? min(skipBelowBytes, effectiveTarget) : skipBelowBytes
        return try optimizeFile(
            at: url,
            name: name,
            mimeType: mimeType,
            targetBytes: effectiveTarget,
            maxDimension: policy.imageTarget.maxDimension,
            hardMaxBytes: hardMaxBytes,
            skipBelowBytes: skipBelow
        )
    }
}
