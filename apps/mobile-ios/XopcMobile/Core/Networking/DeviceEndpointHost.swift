import CryptoKit
import Foundation
import UIKit

actor DeviceEndpointHost {
    private(set) var client: GatewayClient
    private(set) var socket: URLSessionWebSocketTask?
    private(set) var claim: DeviceEndpointOrigin?
    private(set) var pairedDeviceID: String?
    var connectionState: DeviceEndpointConnectionState
    var runSubscriptions = DeviceRunSubscriptions()
    private(set) var retired = false
    var invocations: [String: Task<Void, Never>] = [:]
    var reader: Task<Void, Never>?
    var heartbeat: Task<Void, Never>?
    var heartbeatWrite: Task<Void, Never>?
    var probeTask: Task<ProbeOutcome, Never>?
    var activeProbeToken: UUID?
    var environment: [String: String]?
    var environmentSequence = 0
    var acknowledgedSequence = 0
    let probeRunnerFactory: (@Sendable (DeviceEndpointHost, URLSessionWebSocketTask) -> ConnectionProbeRunner)?
    private(set) var appProviderAccepted = false
    var appProviderSequence = 0
    private(set) var lastReceivedAt = Date()
    var lastPingSentAt = Date()
    private(set) var inboundFrameCount = 0
    var pongWaiters: [UUID: CheckedContinuation<Void, Error>] = [:]
    var browserPreviewObservers: [UUID: AsyncStream<BrowserPreviewFrameMessage>.Continuation] = [:]
    var browserLiveObservers: [UUID: AsyncStream<BrowserLiveUpdatedEvent>.Continuation] = [:]
    private(set) var backgroundedAtMs: Int64?
    private var backgroundLeaseExpired = false
    var lastCloseCode: Int?
    var lastErrorCode: String?
    var lastProviderReportAt = Date.distantPast
    var lastReportedForeground: Bool?
    var foregroundTimeoutSeconds: TimeInterval = 45
    var backgroundTimeoutSeconds: TimeInterval = 45
    private var backgroundTaskID: UIBackgroundTaskIdentifier = .invalid
    var cachedBootstrap: Bootstrap?
    var liveSocketIsP2p = false
    var pendingRouteMigrationClient: GatewayClient?
    var handoffInFlightFromSocket: URLSessionWebSocketTask?
    var supersededSockets: Set<ObjectIdentifier> = []
    var standbyHandoffTask: Task<Bool, Never>?
    let instance = UUID().uuidString.lowercased()

    struct Bootstrap {
        let compatibility: DeviceCompatibility
        let multiQuestion: Bool
        let principalId: String
        let key: P256.Signing.PrivateKey
    }

    struct RunSubscriptionHandle: Sendable {
        let id: UUID
        let ownerGeneration: Int
        let stream: AsyncThrowingStream<RunStreamEvent, Error>
    }

    init(
        client: GatewayClient,
        nowMs: @escaping @Sendable () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1000) },
        random: @escaping @Sendable () -> Double = { Double.random(in: 0.0 ... 1.0) },
        probeRunnerFactory: (@Sendable (DeviceEndpointHost, URLSessionWebSocketTask) -> ConnectionProbeRunner)? = nil
    ) {
        self.client = client
        self.probeRunnerFactory = probeRunnerFactory
        connectionState = DeviceEndpointConnectionState(
            routeKind: RouteKind.classify(url: client.configuration.baseURL),
            nowMs: nowMs,
            random: random
        )
    }

    func updateClient(_ nextClient: GatewayClient) {
        let tokenChanged = client.configuration.token != nextClient.configuration.token
        let urlChanged = client.configuration.baseURL != nextClient.configuration.baseURL
        client = nextClient
        if urlChanged {
            connectionState.supervisor.setRouteKind(RouteKind.classify(url: nextClient.configuration.baseURL))
            cachedBootstrap = nil
        }
        // Never close a healthy live WebSocket on HTTP token refresh; only wake auth-blocked hosts.
        if tokenChanged {
            handleWakeup(.credentialsChanged)
        }
    }

    var isIdleForRouteMigration: Bool {
        invocations.isEmpty
            && !runSubscriptions.allTopicSnapshots().keys.contains(where: { $0.hasPrefix("run:") })
    }

    /// Migrates a live WebSocket from an HTTPS fallback route to a newly stabilized P2P route
    /// using true Make-Before-Break handoff (zero UI disconnect/connecting flicker).
    /// If an AI run or device tool invocation is currently active, queues the target client and
    /// performs the seamless handoff as soon as the host reaches a safe idle point.
    func migrateToPreferredRouteIfIdle(_ nextClient: GatewayClient) async -> Bool {
        let previousURL = client.configuration.baseURL
        guard previousURL != nextClient.configuration.baseURL,
              XopcLinkLoopback.guardToken(for: nextClient.configuration.baseURL) != nil,
              XopcLinkLoopback.guardToken(for: previousURL) == nil
        else {
            updateClient(nextClient)
            return false
        }
        guard socket != nil, claim != nil else {
            updateClient(nextClient)
            return false
        }
        guard !liveSocketIsP2p else {
            updateClient(nextClient)
            return false
        }
        guard isIdleForRouteMigration else {
            pendingRouteMigrationClient = nextClient
            return false
        }
        pendingRouteMigrationClient = nil
        return await runMakeBeforeBreakHandoff(to: nextClient)
    }

    func flushPendingRouteMigrationIfIdle() {
        guard !retired,
              standbyHandoffTask == nil,
              isIdleForRouteMigration,
              let nextClient = pendingRouteMigrationClient
        else { return }
        pendingRouteMigrationClient = nil
        guard socket != nil, claim != nil else {
            updateClient(nextClient)
            return
        }
        Task { [weak self] in
            _ = await self?.runMakeBeforeBreakHandoff(to: nextClient)
        }
    }

    private func runMakeBeforeBreakHandoff(to nextClient: GatewayClient) async -> Bool {
        if let existing = standbyHandoffTask {
            return await existing.value
        }
        let task = Task<Bool, Never> { [weak self] in
            guard let self else { return false }
            return await performMakeBeforeBreakHandoff(to: nextClient)
        }
        standbyHandoffTask = task
        let result = await task.value
        standbyHandoffTask = nil
        return result
    }

    func stop() {
        retired = true
        cachedBootstrap = nil
        pendingRouteMigrationClient = nil
        standbyHandoffTask?.cancel()
        standbyHandoffTask = nil
        handoffInFlightFromSocket = nil
        supersededSockets.removeAll()
        stopConnectionTracking()
        for observer in browserPreviewObservers.values {
            observer.finish()
        }
        browserPreviewObservers.removeAll()
        for observer in browserLiveObservers.values {
            observer.finish()
        }
        browserLiveObservers.removeAll()
        teardownSocketResources(failSubscriptions: true, error: CancellationError())
        Task { await endBackgroundLease() }
    }

    func onAppLifecycleChanged(active: Bool, background: Bool) async {
        if background {
            if backgroundedAtMs == nil {
                backgroundedAtMs = Self.now()
            }
            backgroundLeaseExpired = false
            probeTask?.cancel(); probeTask = nil; activeProbeToken = nil
            if let socket, claim != nil {
                try? await sendPing(foreground: false)
                try? await publishAppProviderState(socket, force: true, foregroundOverride: false)
                await beginBackgroundLease()
            }
            return
        }
        guard active else { return }
        await endBackgroundLease()
        let elapsed = backgroundedAtMs.map { Self.now() - $0 } ?? 0
        let reason: WakeupReason = (backgroundLeaseExpired || elapsed >= ProbePlan.longBackgroundThresholdMs)
            ? .applicationActiveLong
            : .applicationActive
        backgroundedAtMs = nil
        backgroundLeaseExpired = false

        guard let socket, claim != nil else {
            handleWakeup(reason)
            return
        }
        let alive = await probeRoute(socket, reason: reason)
        guard alive, self.socket === socket else { return }
        do {
            try await publishAppProviderState(socket, force: true, foregroundOverride: true)
        } catch {
            if self.socket === socket {
                teardownLiveSocket(error: error, failedProbe: false, closeCode: nil, errorCode: nil)
            }
        }
    }

    private func beginBackgroundLease() async {
        guard backgroundTaskID == .invalid else { return }
        let taskID = await MainActor.run {
            UIApplication.shared.beginBackgroundTask(withName: "ai.xopc.realtime-keepalive") { [weak self] in
                Task { await self?.handleBackgroundLeaseExpired() }
            }
        }
        backgroundTaskID = taskID
    }

    private func handleBackgroundLeaseExpired() async {
        backgroundLeaseExpired = true
        if socket != nil {
            teardownLiveSocket(error: nil, failedProbe: false, closeCode: nil, errorCode: nil)
        }
        await endBackgroundLease()
    }

    private func endBackgroundLease() async {
        let current = backgroundTaskID
        guard current != .invalid else { return }
        backgroundTaskID = .invalid
        await MainActor.run { UIApplication.shared.endBackgroundTask(current) }
    }

    func teardownSocketResources(failSubscriptions: Bool = true, error: Error? = nil) {
        claim = nil
        pairedDeviceID = nil
        if failSubscriptions {
            let streamError = error ?? (retired ? CancellationError() : DeviceRunStreamError.disconnected)
            runSubscriptions.finishAll(throwing: streamError)
            publishSubscriptionState()
        }
        failPongWaiters(with: error ?? DeviceRunStreamError.disconnected)
        appProviderAccepted = false
        appProviderSequence = 0
        lastReportedForeground = nil
        lastProviderReportAt = .distantPast
        for task in invocations.values {
            task.cancel()
        }
        invocations.removeAll()
        reader?.cancel(); reader = nil
        heartbeat?.cancel(); heartbeat = nil
        heartbeatWrite?.cancel(); heartbeatWrite = nil
        probeTask?.cancel(); probeTask = nil; activeProbeToken = nil
        environment = nil
        environmentSequence = 0
        acknowledgedSequence = 0
        socket?.cancel(with: .normalClosure, reason: nil)
        socket = nil
    }

    func closeSocket() {
        teardownLiveSocket(error: nil, failedProbe: false, closeCode: nil, errorCode: nil)
    }

    func teardownLiveSocket(error: Error?, failedProbe: Bool, closeCode: Int?, errorCode: String?) {
        let endedGeneration = connectionState.supervisor.generation
        let hadResources = socket != nil || claim != nil
        let wasP2p = liveSocketIsP2p
        let abnormalDrop = error != nil || failedProbe || (closeCode != nil && closeCode != 1000 && closeCode != 4001)
        liveSocketIsP2p = false
        teardownSocketResources(failSubscriptions: true, error: error)
        if hadResources, wasP2p, abnormalDrop {
            Task { await XopcNetBridge.shared.recordP2pFallback() }
        }
        if hadResources {
            notifySessionEnded(
                generation: endedGeneration,
                error: error,
                failedProbe: failedProbe,
                closeCode: closeCode,
                errorCode: errorCode
            )
        }
    }

    func setPairedDeviceID(_ deviceID: String?) {
        pairedDeviceID = deviceID
    }

    func setClaim(_ claim: DeviceEndpointOrigin?) {
        self.claim = claim
    }

    func setSocket(_ socket: URLSessionWebSocketTask?) {
        self.socket = socket
    }

    func markInboundFrameReceived(kind: String?) {
        lastReceivedAt = Date()
        inboundFrameCount += 1
        if kind != nil {
            resumePongWaiters()
        }
    }

    func setAppProviderAccepted(_ accepted: Bool) {
        appProviderAccepted = accepted
    }

    func cancelInvocation(_ id: String) {
        invocations[id]?.cancel()
    }

    func acknowledgeEnvironment(_ sequence: Int?) {
        if sequence == environmentSequence {
            acknowledgedSequence = environmentSequence
        }
    }

    func resetEnvironmentTracking() {
        environment = nil
        environmentSequence = 0
        acknowledgedSequence = 0
    }
}

extension DeviceEndpointHost {
    func sendPing(foreground: Bool) async throws {
        let active = foreground && backgroundedAtMs == nil
        var payload: [String: Any] = ["availability": active ? "foreground" : "background"]
        if active {
            let values = [
                "timezone": TimeZone.current.identifier,
                "locale": Locale.current.identifier.components(separatedBy: "@")[0].replacingOccurrences(of: "_", with: "-")
            ]
            if values != environment {
                environment = values
                environmentSequence += 1
            }
            if acknowledgedSequence != environmentSequence {
                var update: [String: Any] = values
                update["sequence"] = environmentSequence
                payload["environment"] = update
            }
        }
        try await send("realtime.ping", payload)
    }
}
