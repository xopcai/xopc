import Foundation
import Network

enum HostSupervisorSignal: Sendable {
    case connectRequested
    case disconnectRequested
    case wakeup(WakeupReason)
    case networkChanged(NetworkStatus)
    case backoffElapsed
}

struct HostSessionEnd: Sendable {
    let generation: Int
    let error: Error?
    let failedProbe: Bool
    let closeCode: Int?
    let errorCode: String?
    let isDisconnectRequest: Bool
}

struct DeviceEndpointConnectionState {
    var supervisor: ConnectionSupervisor
    var supervisorTask: Task<Void, Never>?
    var stabilityTask: Task<Void, Never>?
    var backoffTimerTask: Task<Void, Never>?
    var signalQueue: [HostSupervisorSignal] = []
    var signalWaiter: CheckedContinuation<HostSupervisorSignal, Never>?
    var activeAttemptGeneration: Int?
    var activeAttemptTask: Task<DeviceEndpointOrigin, Error>?
    var resetRetryRequested = false
    var attemptWaiters: [CheckedContinuation<DeviceEndpointOrigin, Error>] = []
    var connectedWaiters: [UUID: (afterGeneration: Int, continuation: CheckedContinuation<(origin: DeviceEndpointOrigin, generation: Int), Error>)] = [:]
    var sessionEndGeneration: Int?
    var sessionEndWaiter: CheckedContinuation<HostSessionEnd, Never>?
    var pendingSessionEnd: HostSessionEnd?
    var connectionPhase: ChatConnectionPhase = .reconnecting
    var connectionObservers: [UUID: AsyncStream<ChatConnectionPhase>.Continuation] = [:]
    var transportObservers: [UUID: AsyncStream<TransportPhase>.Continuation] = [:]
    var subscriptionObservers: [UUID: AsyncStream<[String: TopicCursorEntry]>.Continuation] = [:]
    var networkMonitor: NWPathMonitor?
    var networkMonitorID: UUID?
    var networkPathObservation: Task<Void, Never>?
    var networkPath: NWPath?
    var networkLoss: Task<Void, Never>?
    var handoffDeadline: Task<Void, Never>?

    init(
        routeKind: RouteKind = .remote,
        nowMs: @escaping @Sendable () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) },
        random: @escaping @Sendable () -> Double = { Double.random(in: 0.0 ... 1.0) }
    ) {
        supervisor = ConnectionSupervisor(routeKind: routeKind, nowMs: nowMs, random: random)
    }
}

extension DeviceEndpointHost {
    var currentTransportPhase: TransportPhase {
        connectionState.supervisor.phase
    }

    var currentGeneration: Int {
        connectionState.supervisor.generation
    }

    var shouldMaintainConnection: Bool {
        !retired && (
            !connectionState.connectionObservers.isEmpty
                || !connectionState.attemptWaiters.isEmpty
                || !connectionState.connectedWaiters.isEmpty
        )
    }

    func subscriptionSyncState(for topic: String) -> SubscriptionSyncState {
        runSubscriptions.syncState(for: topic)
    }

    func subscriptionSnapshot(for topic: String) -> TopicCursorEntry {
        runSubscriptions.topicSnapshot(for: topic)
    }

    func origin() async throws -> DeviceEndpointOrigin {
        guard !retired else { throw CancellationError() }
        if let claim {
            return claim
        }
        if connectionState.supervisor.effectiveNetwork == .offline, !connectionState.supervisor.ignoreOfflineForNextAttempt {
            throw GatewayClientError.transport
        }
        if case let .blocked(reason) = connectionState.supervisor.phase {
            throw ConnectionBlockedError(
                reason: reason,
                detail: connectionState.supervisor.lastFailure ?? reason.rawValue
            )
        }
        ensureSupervisorRunning()
        enqueueSignal(.connectRequested)
        return try await withCheckedThrowingContinuation { continuation in
            connectionState.attemptWaiters.append(continuation)
        }
    }

    func awaitConnectedOrigin(afterGeneration: Int? = nil) async throws -> (origin: DeviceEndpointOrigin, generation: Int) {
        guard !retired else { throw CancellationError() }
        let floor = afterGeneration ?? 0
        if let claim, connectionState.supervisor.generation > floor {
            return (claim, connectionState.supervisor.generation)
        }
        if case let .blocked(reason) = connectionState.supervisor.phase {
            throw ConnectionBlockedError(
                reason: reason,
                detail: connectionState.supervisor.lastFailure ?? reason.rawValue
            )
        }
        let waiterID = UUID()
        ensureSupervisorRunning()
        enqueueSignal(.connectRequested)
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                registerConnectedWaiter(id: waiterID, floor: floor, continuation: continuation)
            }
        } onCancel: {
            Task { await self.cancelConnectedWaiter(waiterID) }
        }
    }

    private func registerConnectedWaiter(
        id: UUID,
        floor: Int,
        continuation: CheckedContinuation<(origin: DeviceEndpointOrigin, generation: Int), Error>
    ) {
        if retired {
            continuation.resume(throwing: CancellationError())
            return
        }
        if let claim, connectionState.supervisor.generation > floor {
            continuation.resume(returning: (claim, connectionState.supervisor.generation))
            return
        }
        if case let .blocked(reason) = connectionState.supervisor.phase {
            continuation.resume(throwing: ConnectionBlockedError(
                reason: reason,
                detail: connectionState.supervisor.lastFailure ?? reason.rawValue
            ))
            return
        }
        connectionState.connectedWaiters[id] = (floor, continuation)
    }

    private func cancelConnectedWaiter(_ id: UUID) {
        connectionState.connectedWaiters.removeValue(forKey: id)?.continuation.resume(throwing: CancellationError())
    }

    func connectionChanges() -> AsyncStream<ChatConnectionPhase> {
        let (stream, continuation) = AsyncStream<ChatConnectionPhase>.makeStream(bufferingPolicy: .bufferingNewest(1))
        guard !retired else { continuation.finish(); return stream }
        let id = UUID()
        connectionState.connectionObservers[id] = continuation
        continuation.onTermination = { [weak self] _ in Task { await self?.removeConnectionObserver(id) } }
        if connectionState.connectionPhase == .phoneOffline, connectionState.networkPath == nil {
            setConnectionPhase(.reconnecting)
        }
        continuation.yield(connectionState.connectionPhase)
        startNetworkMonitor()
        ensureSupervisorRunning()
        enqueueSignal(.connectRequested)
        return stream
    }

    func transportStateChanges() -> AsyncStream<TransportPhase> {
        let (stream, continuation) = AsyncStream<TransportPhase>.makeStream(bufferingPolicy: .bufferingNewest(1))
        guard !retired else { continuation.finish(); return stream }
        let id = UUID()
        connectionState.transportObservers[id] = continuation
        continuation.onTermination = { [weak self] _ in Task { await self?.removeTransportObserver(id) } }
        continuation.yield(connectionState.supervisor.phase)
        return stream
    }

    func subscriptionStateChanges() -> AsyncStream<[String: TopicCursorEntry]> {
        let (stream, continuation) = AsyncStream<[String: TopicCursorEntry]>.makeStream(bufferingPolicy: .bufferingNewest(1))
        guard !retired else { continuation.finish(); return stream }
        let id = UUID()
        connectionState.subscriptionObservers[id] = continuation
        continuation.onTermination = { [weak self] _ in Task { await self?.removeSubscriptionObserver(id) } }
        continuation.yield(runSubscriptions.allTopicSnapshots())
        return stream
    }

    func retryConnection() {
        guard !retired else { return }
        if let socket, claim != nil {
            Task { await self.probeRoute(socket, reason: .retryRequested) }
            return
        }
        handleWakeup(.retryRequested)
    }

    func handleWakeup(_ reason: WakeupReason) {
        guard !retired else { return }
        let previousPhase = connectionState.supervisor.phase
        // Let the parked loop consume the wakeup exactly once and leave the blocked phase.
        if previousPhase.isBlocked {
            ensureSupervisorRunning()
            enqueueSignal(.wakeup(reason))
            return
        }
        switch connectionState.supervisor.receiveWakeup(reason) {
        case .none:
            break
        case let .probeLiveSocket(probeReason, _):
            if let socket, claim != nil {
                Task { await self.probeRoute(socket, reason: probeReason) }
            }
        case let .wakeForReconnect(resetBackoff, _):
            wakeForReconnect(reason, from: previousPhase, resetBackoff: resetBackoff)
        case .parkOffline:
            if connectionState.supervisor.parkOfflineIfNeeded() {
                publishConnectionState()
            }
        }
    }

    private func wakeForReconnect(_ reason: WakeupReason, from phase: TransportPhase, resetBackoff: Bool) {
        if case .connecting = phase {
            if resetBackoff {
                connectionState.resetRetryRequested = true
            }
            connectionState.activeAttemptTask?.cancel()
            teardownSocketResources(failSubscriptions: false, error: CancellationError())
            return
        }
        ensureSupervisorRunning()
        if phase == .offline || phase.isBackoff {
            enqueueSignal(.wakeup(reason))
        }
    }

    func setConnectionPhase(_ phase: ChatConnectionPhase) {
        guard connectionState.connectionPhase != phase else { return }
        connectionState.connectionPhase = phase
        for observer in connectionState.connectionObservers.values {
            observer.yield(phase)
        }
    }

    func publishConnectionState() {
        let phase = connectionState.supervisor.phase
        setConnectionPhase(phase.chatConnectionPhase)
        for observer in connectionState.transportObservers.values {
            observer.yield(phase)
        }
    }

    func publishSubscriptionState() {
        let snapshots = runSubscriptions.allTopicSnapshots()
        for observer in connectionState.subscriptionObservers.values {
            observer.yield(snapshots)
        }
    }

    private func startNetworkMonitor() {
        guard connectionState.networkMonitor == nil else { return }
        let monitor = NWPathMonitor()
        let id = UUID()
        connectionState.networkMonitor = monitor
        connectionState.networkMonitorID = id
        // Deliver path callbacks in order even when the main actor is busy with history.
        let (paths, changes) = AsyncStream<NWPath>.makeStream(bufferingPolicy: .bufferingNewest(1))
        monitor.pathUpdateHandler = { path in changes.yield(path) }
        changes.onTermination = { _ in monitor.cancel() }
        connectionState.networkPathObservation = Task { [weak self] in
            for await path in paths {
                await self?.networkPathChanged(path, monitorID: id)
            }
        }
        monitor.start(queue: DispatchQueue(label: "ai.xopc.chat-network"))
    }

    private func networkPathChanged(_ path: NWPath, monitorID: UUID) {
        guard connectionState.networkMonitorID == monitorID else { return }
        let recoveredDuringDebounce = connectionState.networkLoss != nil
        connectionState.networkLoss?.cancel()
        connectionState.networkLoss = nil
        if path.status == .unsatisfied {
            connectionState.networkLoss = Task { [weak self] in
                do { try await Task.sleep(for: .milliseconds(400)) } catch { return }
                await self?.applyNetworkLoss(path, monitorID: monitorID)
            }
            return
        }
        let previous = connectionState.networkPath
        connectionState.networkPath = path
        let status: NetworkStatus = path.status == .satisfied ? .online : .unknown
        let pathChanged = recoveredDuringDebounce || previous != path
        applyObservedNetworkStatus(status, hadPreviousPath: previous != nil, pathChanged: pathChanged)
        if previous != nil, pathChanged, path.status == .satisfied, let profileID = client.configuration.localIdentity {
            let env = NetworkEnvironment.from(path)
            Task { await DeviceEndpointPool.shared.notifyNetworkEnvironmentChanged(profileID: profileID, environment: env) }
        }
    }

    func applyObservedNetworkStatus(_ status: NetworkStatus, hadPreviousPath: Bool, pathChanged: Bool) {
        let previousPhase = connectionState.supervisor.phase
        let action = connectionState.supervisor.updateNetwork(status)
        guard hadPreviousPath else {
            if case .wakeForReconnect = action {
                applyNetworkAction(action, status: status, previousPhase: previousPhase)
            } else if case .parkOffline = action {
                applyNetworkAction(action, status: status, previousPhase: previousPhase)
            }
            return
        }
        guard pathChanged else { return }
        if status == .online, case .connecting = previousPhase, claim == nil,
           let generation = connectionState.activeAttemptGeneration, connectionState.handoffDeadline == nil
        {
            // Keep a migrating handshake if it can finish promptly on the replacement path.
            connectionState.handoffDeadline = Task { [weak self] in
                do { try await Task.sleep(for: .milliseconds(1500)) } catch { return }
                await self?.expireHandoffAttempt(generation: generation)
            }
            return
        }
        if let socket, claim != nil {
            Task { await self.probeRoute(socket, reason: .networkChanged) }
            return
        }
        applyNetworkAction(action, status: status, previousPhase: previousPhase)
    }

    private func expireHandoffAttempt(generation: Int) {
        guard !Task.isCancelled, connectionState.activeAttemptGeneration == generation,
              claim == nil, let attempt = connectionState.activeAttemptTask else { return }
        connectionState.resetRetryRequested = true
        attempt.cancel()
        teardownSocketResources(failSubscriptions: false, error: CancellationError())
    }

    private func applyNetworkLoss(_ path: NWPath, monitorID: UUID) {
        guard !Task.isCancelled, connectionState.networkMonitorID == monitorID else { return }
        connectionState.networkPath = path
        connectionState.networkLoss = nil
        applyNetworkLossStatus()
    }

    func applyNetworkLossStatus() {
        let previousPhase = connectionState.supervisor.phase
        let action = connectionState.supervisor.updateNetwork(.offline)
        // Probe-before-reconnect: probe any live established socket instead of blindly tearing it down.
        if let socket, claim != nil {
            Task { await self.probeRoute(socket, reason: .networkChanged) }
            return
        }
        applyNetworkAction(action, status: .offline, previousPhase: previousPhase)
    }

    private func applyNetworkAction(_ action: SupervisorAction, status: NetworkStatus, previousPhase: TransportPhase) {
        switch action {
        case .wakeForReconnect:
            if case .connecting = previousPhase {
                break
            }
            if previousPhase == .offline || previousPhase.isBackoff || previousPhase.isBlocked {
                ensureSupervisorRunning()
                enqueueSignal(.networkChanged(status))
            } else {
                ensureSupervisorRunning()
            }
        case .probeLiveSocket:
            if let socket, claim != nil {
                Task { await self.probeRoute(socket, reason: .networkChanged) }
            }
        case .parkOffline:
            if connectionState.supervisor.parkOfflineIfNeeded() {
                if case .connecting = previousPhase, let generation = connectionState.activeAttemptGeneration {
                    expireHandoffAttempt(generation: generation)
                }
                publishConnectionState()
            }
            if case .backoff = previousPhase {
                enqueueSignal(.networkChanged(status))
            }
        case .none:
            break
        }
    }

    private func removeConnectionObserver(_ id: UUID) {
        connectionState.connectionObservers.removeValue(forKey: id)
        if connectionState.connectionObservers.isEmpty {
            stopNetworkMonitor()
            if !shouldMaintainConnection {
                enqueueSignal(.disconnectRequested)
            }
        }
    }

    private func removeTransportObserver(_ id: UUID) {
        connectionState.transportObservers.removeValue(forKey: id)
    }

    private func removeSubscriptionObserver(_ id: UUID) {
        connectionState.subscriptionObservers.removeValue(forKey: id)
    }

    func stopNetworkMonitor() {
        connectionState.networkMonitorID = nil
        connectionState.networkPathObservation?.cancel(); connectionState.networkPathObservation = nil
        connectionState.networkMonitor?.cancel()
        connectionState.networkMonitor = nil
        connectionState.networkLoss?.cancel()
        connectionState.networkLoss = nil
        connectionState.networkPath = nil
    }
}
