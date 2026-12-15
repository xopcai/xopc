import Foundation

enum SupervisorAction: Equatable, Sendable {
    case none
    case probeLiveSocket(reason: WakeupReason, plan: ProbePlan)
    case wakeForReconnect(resetBackoff: Bool, ignoreOffline: Bool)
    case parkOffline
}

enum DisconnectDecision: Equatable, Sendable {
    case ignoredStaleGeneration
    case parkedOffline
    case parkedBlocked(ConnectionBlockedReason)
    case reconnectImmediately
    case backoff(delayMs: Int64, attempt: Int)
}

struct ConnectionSupervisor: Sendable {
    private(set) var routeKind: RouteKind
    private(set) var desired: Bool = false
    private(set) var rawNetwork: NetworkStatus = .unknown
    private(set) var phase: TransportPhase = .available
    private(set) var generation: Int = 0
    private(set) var failureCount: Int = 0
    private(set) var attempt: Int = 0
    private(set) var connectedAtMs: Int64?
    private(set) var isStableConnected: Bool = false
    private(set) var lastFailure: String?
    private(set) var ignoreOfflineForNextAttempt: Bool = false

    private let nowMs: @Sendable () -> Int64
    private let random: @Sendable () -> Double

    init(
        routeKind: RouteKind,
        nowMs: @escaping @Sendable () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) },
        random: @escaping @Sendable () -> Double = { Double.random(in: 0.0 ... 1.0) }
    ) {
        self.routeKind = routeKind
        self.nowMs = nowMs
        self.random = random
    }

    var effectiveNetwork: NetworkStatus {
        RouteKind.resolveNetworkStatus(rawNetwork, routeKind: routeKind)
    }

    mutating func setDesired(_ desired: Bool) {
        self.desired = desired
        if !desired {
            generation += 1
            failureCount = 0
            attempt = 0
            connectedAtMs = nil
            isStableConnected = false
            ignoreOfflineForNextAttempt = false
            phase = .available
        }
    }

    mutating func setRouteKind(_ routeKind: RouteKind) {
        self.routeKind = routeKind
    }

    mutating func updateNetwork(_ status: NetworkStatus) -> SupervisorAction {
        let previousEffective = effectiveNetwork
        rawNetwork = status
        let nextEffective = effectiveNetwork

        switch phase {
        case .connected:
            guard let plan = ProbePlan.forWakeup(.networkChanged, routeKind: routeKind, networkStatus: nextEffective) else {
                return .none
            }
            return .probeLiveSocket(reason: .networkChanged, plan: plan)
        case .offline:
            guard nextEffective != .offline else { return .none }
            resetBackoffState()
            return .wakeForReconnect(resetBackoff: true, ignoreOffline: false)
        case .backoff:
            if nextEffective == .offline {
                phase = .offline
                return .parkOffline
            }
            if previousEffective != nextEffective || nextEffective == .online {
                resetBackoffState()
                return .wakeForReconnect(resetBackoff: true, ignoreOffline: false)
            }
            return .none
        case .blocked:
            return .none
        case .available, .connecting:
            return (nextEffective == .offline && !ignoreOfflineForNextAttempt) ? .parkOffline : .none
        }
    }

    mutating func receiveWakeup(_ reason: WakeupReason) -> SupervisorAction {
        guard reason != .applicationFocused else { return .none }
        switch phase {
        case .connected:
            guard let plan = ProbePlan.forWakeup(reason, routeKind: routeKind, networkStatus: effectiveNetwork) else {
                return .none
            }
            return .probeLiveSocket(reason: reason, plan: plan)
        case let .blocked(blockedReason):
            return receiveWakeupWhileBlocked(reason, blockedReason: blockedReason)
        case .offline, .backoff:
            return receiveWakeupWhileIdle(reason, isOffline: phase == .offline)
        case .available, .connecting:
            if reason == .retryRequested {
                return wakeNow(ignoreOffline: true)
            }
            if reason == .applicationActiveLong, case .connecting = phase {
                resetBackoffState()
                return .wakeForReconnect(resetBackoff: true, ignoreOffline: false)
            }
            return .none
        }
    }

    private mutating func receiveWakeupWhileBlocked(
        _ reason: WakeupReason,
        blockedReason: ConnectionBlockedReason
    ) -> SupervisorAction {
        guard reason == .retryRequested || (reason == .credentialsChanged && blockedReason == .authentication) else {
            return .none
        }
        phase = .available
        lastFailure = nil
        return wakeNow(ignoreOffline: reason == .retryRequested)
    }

    private mutating func receiveWakeupWhileIdle(_ reason: WakeupReason, isOffline: Bool) -> SupervisorAction {
        if reason == .retryRequested {
            return wakeNow(ignoreOffline: true)
        }
        guard reason.resetsRetryBackoff else { return .none }
        if isOffline, effectiveNetwork == .offline {
            return .none
        }
        return wakeNow(ignoreOffline: false)
    }

    private mutating func wakeNow(ignoreOffline: Bool) -> SupervisorAction {
        resetBackoffState()
        ignoreOfflineForNextAttempt = ignoreOffline
        return .wakeForReconnect(resetBackoff: true, ignoreOffline: ignoreOffline)
    }

    mutating func beginAttempt() -> Int {
        generation += 1
        attempt = failureCount + 1
        connectedAtMs = nil
        isStableConnected = false
        ignoreOfflineForNextAttempt = false
        phase = .connecting(stage: .preparing)
        return generation
    }

    mutating func updateConnectingStage(_ stage: ConnectingStage, generation: Int) {
        guard generation == self.generation, case .connecting = phase else { return }
        phase = .connecting(stage: stage)
    }

    @discardableResult
    mutating func markConnected(generation: Int) -> Bool {
        guard generation == self.generation else { return false }
        connectedAtMs = nowMs()
        isStableConnected = false
        lastFailure = nil
        phase = .connected
        return true
    }

    @discardableResult
    mutating func markStableConnected(generation: Int) -> Bool {
        guard generation == self.generation, phase == .connected, let connectedAtMs, nowMs() - connectedAtMs >= ConnectionBackoffPolicy.stabilityResetAfterMs else { return false }
        isStableConnected = true
        failureCount = 0
        return true
    }

    mutating func parkOfflineIfNeeded() -> Bool {
        guard desired, !phase.isBlocked, effectiveNetwork == .offline, !ignoreOfflineForNextAttempt else { return false }
        connectedAtMs = nil
        isStableConnected = false
        phase = .offline
        return true
    }

    mutating func recordDisconnect(
        generation: Int,
        established: Bool,
        failedProbe: Bool,
        classification: ConnectionFailureClassification,
        foreground: Bool = false
    ) -> DisconnectDecision {
        guard generation == self.generation else { return .ignoredStaleGeneration }

        let now = nowMs()
        let stable = established && connectedAtMs.map { now - $0 >= ConnectionBackoffPolicy.stabilityResetAfterMs } == true
        connectedAtMs = nil
        isStableConnected = false

        if established {
            lastFailure = nil
            if stable {
                failureCount = 0
            }
        } else {
            lastFailure = classification.detail
        }

        if case let .blocked(reason, detail) = classification {
            lastFailure = detail
            phase = .blocked(reason: reason)
            return .parkedBlocked(reason)
        }
        if failedProbe {
            resetBackoffState()
            if effectiveNetwork == .offline {
                ignoreOfflineForNextAttempt = true
            }
            phase = .connecting(stage: .preparing)
            return .reconnectImmediately
        }
        if effectiveNetwork == .offline, !ignoreOfflineForNextAttempt {
            phase = .offline
            return .parkedOffline
        }

        let delayMs = ConnectionBackoffPolicy.delayMs(failureCount: failureCount, established: established, random: random(), foreground: foreground)
        failureCount += 1
        attempt = failureCount
        phase = .backoff(attempt: attempt, retryAtMs: now + delayMs, reason: lastFailure)
        return .backoff(delayMs: delayMs, attempt: attempt)
    }

    mutating func resetBackoffState() {
        failureCount = 0
        attempt = 0
    }

    mutating func stop() {
        generation += 1
        desired = false
        failureCount = 0
        attempt = 0
        connectedAtMs = nil
        isStableConnected = false
        ignoreOfflineForNextAttempt = false
        phase = .available
    }
}
