import Foundation

extension DeviceEndpointHost {
    func ensureSupervisorRunning() {
        guard !retired, connectionState.supervisorTask == nil else { return }
        connectionState.supervisorTask = Task { [weak self] in
            await self?.runSupervisorLoop()
        }
    }

    func enqueueSignal(_ signal: HostSupervisorSignal) {
        if let waiter = connectionState.signalWaiter {
            connectionState.signalWaiter = nil
            waiter.resume(returning: signal)
        } else {
            connectionState.signalQueue.append(signal)
        }
    }

    private func waitForSupervisorSignal() async -> HostSupervisorSignal {
        if !connectionState.signalQueue.isEmpty {
            return connectionState.signalQueue.removeFirst()
        }
        return await withCheckedContinuation { continuation in
            if !connectionState.signalQueue.isEmpty {
                continuation.resume(returning: connectionState.signalQueue.removeFirst())
            } else {
                connectionState.signalWaiter = continuation
            }
        }
    }

    private func runSupervisorLoop() async {
        defer { connectionState.supervisorTask = nil }
        while !retired, !Task.isCancelled {
            if !shouldMaintainConnection {
                if connectionState.supervisor.phase != .available {
                    connectionState.supervisor.setDesired(false)
                    publishConnectionState()
                }
                if case let .networkChanged(status) = await waitForSupervisorSignal() {
                    _ = connectionState.supervisor.updateNetwork(status)
                }
                continue
            }
            connectionState.supervisor.setDesired(true)
            if connectionState.supervisor.parkOfflineIfNeeded() {
                publishConnectionState()
                resumeAttemptWaiters(with: .failure(GatewayClientError.transport))
                await waitWhileParked()
                continue
            }
            if case .blocked = connectionState.supervisor.phase {
                await waitWhileParked()
                continue
            }
            await runSingleConnectionCycle()
        }
    }

    private func runSingleConnectionCycle() async {
        let attemptGen = connectionState.supervisor.beginAttempt()
        publishConnectionState()

        let attemptTask = Task<DeviceEndpointOrigin, Error> { [weak self] in
            guard let self else { throw CancellationError() }
            return try await connect(generation: attemptGen)
        }
        connectionState.activeAttemptGeneration = attemptGen
        connectionState.activeAttemptTask = attemptTask

        let outcome: Result<DeviceEndpointOrigin, Error>
        do {
            outcome = try await .success(attemptTask.value)
        } catch {
            outcome = .failure(error)
        }
        if connectionState.activeAttemptGeneration == attemptGen {
            connectionState.handoffDeadline?.cancel()
            connectionState.handoffDeadline = nil
            connectionState.activeAttemptTask = nil
            connectionState.activeAttemptGeneration = nil
        }

        switch outcome {
        case let .success(origin):
            await handleConnectSuccess(origin: origin, generation: attemptGen)
        case let .failure(error):
            await handleConnectFailure(error: error, generation: attemptGen)
        }
    }

    private func handleConnectSuccess(origin: DeviceEndpointOrigin, generation: Int) async {
        guard !retired, !Task.isCancelled, connectionState.supervisor.markConnected(generation: generation) else {
            teardownSocketResources(failSubscriptions: true, error: CancellationError())
            resumeAttemptWaiters(with: .failure(CancellationError()))
            return
        }
        publishConnectionState()
        resumeAttemptWaiters(with: .success(origin))
        resumeConnectedWaiters(origin: origin, generation: generation)
        scheduleStabilityReset(for: generation)

        let sessionEnd = await waitForSessionEnd(generation: generation)
        cancelStabilityReset()

        guard !retired, !Task.isCancelled else { return }
        if sessionEnd.isDisconnectRequest {
            connectionState.supervisor.setDesired(false)
            publishConnectionState()
            return
        }
        let classification = ConnectionFailureClassification.classify(
            error: sessionEnd.error, closeCode: sessionEnd.closeCode, errorCode: sessionEnd.errorCode
        )
        let decision = connectionState.supervisor.recordDisconnect(
            generation: generation, established: true, failedProbe: sessionEnd.failedProbe, classification: classification,
            foreground: backgroundedAtMs == nil
        )
        publishConnectionState()
        if sessionEnd.failedProbe, classification.blockedReason == nil,
           let profileID = client.configuration.localIdentity
        {
            let env = NetworkEnvironment.from(connectionState.networkPath)
            Task { await DeviceEndpointPool.shared.notifyRouteFailure(profileID: profileID, environment: env) }
        }
        await handleDisconnectDecision(decision)
    }

    private func handleConnectFailure(error: Error, generation: Int) async {
        guard !retired, !Task.isCancelled else {
            resumeAttemptWaiters(with: .failure(CancellationError()))
            return
        }
        if connectionState.resetRetryRequested {
            connectionState.resetRetryRequested = false
            lastCloseCode = nil
            lastErrorCode = nil
            connectionState.supervisor.resetBackoffState()
            return
        }
        resumeAttemptWaiters(with: .failure(error))
        let classification = ConnectionFailureClassification.classify(
            error: error, closeCode: lastCloseCode, errorCode: lastErrorCode
        )
        lastCloseCode = nil
        lastErrorCode = nil
        let decision = connectionState.supervisor.recordDisconnect(
            generation: generation, established: false, failedProbe: false, classification: classification,
            foreground: backgroundedAtMs == nil
        )
        publishConnectionState()
        if classification.blockedReason == nil,
           connectionState.supervisor.effectiveNetwork != .offline,
           let profileID = client.configuration.localIdentity
        {
            let env = NetworkEnvironment.from(connectionState.networkPath)
            Task { await DeviceEndpointPool.shared.notifyRouteFailure(profileID: profileID, environment: env) }
        }
        await handleDisconnectDecision(decision)
    }

    private func waitWhileParked() async {
        while !retired, !Task.isCancelled {
            let signal = await waitForSupervisorSignal()
            if handleParkedSignal(signal) {
                return
            }
        }
    }

    private func handleParkedSignal(_ signal: HostSupervisorSignal) -> Bool {
        switch signal {
        case .disconnectRequested:
            connectionState.supervisor.setDesired(false)
            publishConnectionState()
            return true
        case .connectRequested:
            return connectionState.supervisor.phase == .offline && connectionState.supervisor.effectiveNetwork != .offline
        case let .networkChanged(status):
            if case .wakeForReconnect = connectionState.supervisor.updateNetwork(status) {
                return true
            }
            return connectionState.supervisor.effectiveNetwork != .offline && connectionState.supervisor.phase == .offline
        case let .wakeup(reason):
            if case .wakeForReconnect = connectionState.supervisor.receiveWakeup(reason) {
                return true
            }
            return connectionState.supervisor.ignoreOfflineForNextAttempt
        case .backoffElapsed:
            return false
        }
    }

    private func handleDisconnectDecision(_ decision: DisconnectDecision) async {
        switch decision {
        case .ignoredStaleGeneration, .reconnectImmediately, .parkedOffline:
            return
        case let .parkedBlocked(reason):
            failConnectedWaiters(with: ConnectionBlockedError(
                reason: reason, detail: connectionState.supervisor.lastFailure ?? reason.rawValue
            ))
        case let .backoff(delayMs, _):
            await waitDuringBackoff(delayMs: delayMs)
        }
    }

    private func waitDuringBackoff(delayMs: Int64) async {
        connectionState.backoffTimerTask?.cancel()
        connectionState.backoffTimerTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(max(0, delayMs)))
            guard !Task.isCancelled else { return }
            await self?.enqueueSignal(.backoffElapsed)
        }
        defer {
            connectionState.backoffTimerTask?.cancel()
            connectionState.backoffTimerTask = nil
        }
        while !retired, !Task.isCancelled {
            let signal = await waitForSupervisorSignal()
            if handleBackoffSignal(signal) {
                return
            }
        }
    }

    private func handleBackoffSignal(_ signal: HostSupervisorSignal) -> Bool {
        switch signal {
        case .backoffElapsed:
            return true
        case .disconnectRequested:
            connectionState.supervisor.setDesired(false)
            publishConnectionState()
            return true
        case let .wakeup(reason):
            if case .wakeForReconnect = connectionState.supervisor.receiveWakeup(reason) {
                return true
            }
            return false
        case let .networkChanged(status):
            let action = connectionState.supervisor.updateNetwork(status)
            if case .wakeForReconnect = action {
                return true
            }
            if case .parkOffline = action {
                return true
            }
            return connectionState.supervisor.phase == .offline
        case .connectRequested:
            return false
        }
    }

    private func waitForSessionEnd(generation: Int) async -> HostSessionEnd {
        if let pending = connectionState.pendingSessionEnd, pending.generation == generation {
            connectionState.pendingSessionEnd = nil
            return pending
        }
        return await withCheckedContinuation { continuation in
            if let pending = connectionState.pendingSessionEnd, pending.generation == generation {
                connectionState.pendingSessionEnd = nil
                continuation.resume(returning: pending)
            } else {
                connectionState.sessionEndGeneration = generation
                connectionState.sessionEndWaiter = continuation
            }
        }
    }

    func notifySessionEnded(
        generation: Int,
        error: Error?,
        failedProbe: Bool,
        closeCode: Int?,
        errorCode: String?,
        isDisconnectRequest: Bool = false
    ) {
        let event = HostSessionEnd(
            generation: generation, error: error, failedProbe: failedProbe,
            closeCode: closeCode, errorCode: errorCode, isDisconnectRequest: isDisconnectRequest
        )
        if let waiter = connectionState.sessionEndWaiter, connectionState.sessionEndGeneration == generation {
            connectionState.sessionEndWaiter = nil
            connectionState.sessionEndGeneration = nil
            waiter.resume(returning: event)
        } else {
            connectionState.pendingSessionEnd = event
        }
    }

    private func scheduleStabilityReset(for generation: Int) {
        connectionState.stabilityTask?.cancel()
        connectionState.stabilityTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(ConnectionBackoffPolicy.stabilityResetAfterMs))
            guard !Task.isCancelled else { return }
            await self?.markStableIfCurrent(generation: generation)
        }
    }

    private func markStableIfCurrent(generation: Int) {
        _ = connectionState.supervisor.markStableConnected(generation: generation)
    }

    private func cancelStabilityReset() {
        connectionState.stabilityTask?.cancel()
        connectionState.stabilityTask = nil
    }

    private func resumeAttemptWaiters(with result: Result<DeviceEndpointOrigin, Error>) {
        let waiters = connectionState.attemptWaiters
        connectionState.attemptWaiters.removeAll()
        for waiter in waiters {
            waiter.resume(with: result)
        }
    }

    private func resumeConnectedWaiters(origin: DeviceEndpointOrigin, generation: Int) {
        let matching = connectionState.connectedWaiters.filter { generation > $0.value.afterGeneration }
        for (id, entry) in matching {
            connectionState.connectedWaiters.removeValue(forKey: id)
            entry.continuation.resume(returning: (origin, generation))
        }
    }

    private func failConnectedWaiters(with error: Error) {
        let waiters = connectionState.connectedWaiters
        connectionState.connectedWaiters.removeAll()
        for entry in waiters.values {
            entry.continuation.resume(throwing: error)
        }
    }

    func probeRoute(_ socket: URLSessionWebSocketTask) async {
        _ = await probeRoute(socket, reason: .applicationActiveProbe)
    }

    @discardableResult
    func probeRoute(_ socket: URLSessionWebSocketTask, reason: WakeupReason) async -> Bool {
        guard self.socket === socket else { return false }
        guard let plan = ProbePlan.forWakeup(
            reason,
            routeKind: connectionState.supervisor.routeKind,
            networkStatus: connectionState.supervisor.effectiveNetwork,
            isP2pLink: RouteKind.isP2pLink(url: client.configuration.baseURL)
        ) else {
            return true
        }
        lastPingSentAt = Date()
        probeTask?.cancel()
        let token = UUID()
        activeProbeToken = token

        let currentTask = Task<ProbeOutcome, Never> { [weak self] in
            guard let self else { return .failed }
            let runner = probeRunnerFactory?(self, socket) ?? ConnectionProbeRunner(
                sendPing: { try await self.sendProbePing(for: socket) },
                waitForPong: { try await self.waitForNextPong() },
                inboundFrameCount: { await self.inboundFrameCount },
                checkHost: { await self.checkHostHealth() }
            )
            return await runner.run(plan: plan)
        }
        probeTask = currentTask

        let outcome = await currentTask.value
        let stillActive = !currentTask.isCancelled && activeProbeToken == token
        if activeProbeToken == token {
            probeTask = nil
            activeProbeToken = nil
        }
        guard stillActive, self.socket === socket else { return false }
        switch outcome {
        case .alive:
            return true
        case .silent, .timedOut, .failed:
            teardownLiveSocket(error: GatewayClientError.transport, failedProbe: true, closeCode: nil, errorCode: nil)
            return false
        }
    }

    private func sendProbePing(for socket: URLSessionWebSocketTask) async throws {
        guard self.socket === socket else { throw DeviceRunStreamError.disconnected }
        lastPingSentAt = Date()
        try await send("realtime.ping", ["availability": "foreground"])
    }

    func stopConnectionTracking() {
        for observer in connectionState.connectionObservers.values {
            observer.finish()
        }
        connectionState.connectionObservers.removeAll()
        for observer in connectionState.transportObservers.values {
            observer.finish()
        }
        connectionState.transportObservers.removeAll()
        for observer in connectionState.subscriptionObservers.values {
            observer.finish()
        }
        connectionState.subscriptionObservers.removeAll()

        connectionState.supervisor.stop()
        cancelStabilityReset()
        connectionState.backoffTimerTask?.cancel(); connectionState.backoffTimerTask = nil
        connectionState.handoffDeadline?.cancel(); connectionState.handoffDeadline = nil
        connectionState.activeAttemptTask?.cancel(); connectionState.activeAttemptTask = nil
        connectionState.supervisorTask?.cancel(); connectionState.supervisorTask = nil
        stopNetworkMonitor()

        resumeAttemptWaiters(with: .failure(CancellationError()))
        failConnectedWaiters(with: CancellationError())
        if let waiter = connectionState.signalWaiter {
            connectionState.signalWaiter = nil
            waiter.resume(returning: .disconnectRequested)
        }
        if let endWaiter = connectionState.sessionEndWaiter {
            connectionState.sessionEndWaiter = nil
            endWaiter.resume(returning: HostSessionEnd(
                generation: connectionState.supervisor.generation, error: CancellationError(),
                failedProbe: false, closeCode: nil, errorCode: nil, isDisconnectRequest: true
            ))
        }
    }
}
