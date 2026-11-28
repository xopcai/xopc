import Foundation
import Testing
@testable import XopcMobile

struct ConnectionStateMachineTests {
    // MARK: - 1. Single Retry Owner, Generation, Backoff, Stability Reset, Parking & Loopback

    @Test func backoffPolicyFirstLossAndExponentialJitterBounds() {
        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 0, established: true, random: 0.0) == 125)
        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 0, established: true, random: 0.5) == 188)
        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 0, established: true, random: 1.0) == 250)

        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 0, established: false, random: 0.0) == 1_000)
        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 0, established: false, random: 1.0) == 2_000)

        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 1, established: true, random: 0.0) == 2_000)
        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 1, established: true, random: 1.0) == 4_000)

        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 2, established: false, random: 0.0) == 4_000)
        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 2, established: false, random: 1.0) == 8_000)

        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 8, established: false, random: 0.0) == 150_000)
        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 8, established: false, random: 1.0) == 300_000)
        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 20, established: false, random: 0.0) == 150_000)
        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 20, established: false, random: 1.0) == 300_000)
    }

    @Test func supervisorMonotonicGenerationAndStaleCallbacksIgnored() {
        let now: Int64 = 1_000
        var supervisor = ConnectionSupervisor(routeKind: .remote, nowMs: { now }, random: { 0.5 })
        supervisor.setDesired(true)

        let gen1 = supervisor.beginAttempt()
        #expect(gen1 == 1)
        #expect(supervisor.phase == .connecting(stage: .preparing))

        supervisor.updateConnectingStage(.opening, generation: gen1)
        #expect(supervisor.phase == .connecting(stage: .opening))

        let gen2 = supervisor.beginAttempt()
        #expect(gen2 == 2)

        supervisor.updateConnectingStage(.synchronizing, generation: gen1)
        #expect(supervisor.phase == .connecting(stage: .preparing))
        let staleConnected = supervisor.markConnected(generation: gen1)
        #expect(!staleConnected)
        let staleDisconnect = supervisor.recordDisconnect(
            generation: gen1,
            established: true,
            failedProbe: false,
            classification: .transient("stale")
        )
        #expect(staleDisconnect == .ignoredStaleGeneration)

        let gen2Connected = supervisor.markConnected(generation: gen2)
        #expect(gen2Connected)
        #expect(supervisor.phase == .connected)

        supervisor.stop()
        #expect(supervisor.generation == 3)
        #expect(supervisor.phase == .available)
    }

    @Test func supervisorResetsBackoffOnlyAfter30SecondStabilityWindow() {
        final class ClockBox: @unchecked Sendable {
            var currentMs: Int64 = 0
        }
        let clock = ClockBox()
        var supervisor = ConnectionSupervisor(routeKind: .remote, nowMs: { clock.currentMs }, random: { 1.0 })
        supervisor.setDesired(true)

        let gen1 = supervisor.beginAttempt()
        let connected1 = supervisor.markConnected(generation: gen1)
        #expect(connected1)
        clock.currentMs += 5_000
        let stable1 = supervisor.markStableConnected(generation: gen1)
        #expect(!stable1)
        let decision1 = supervisor.recordDisconnect(
            generation: gen1, established: true, failedProbe: false, classification: .transient("drop")
        )
        #expect(decision1 == .backoff(delayMs: 250, attempt: 1))
        #expect(supervisor.failureCount == 1)

        let gen2 = supervisor.beginAttempt()
        let connected2 = supervisor.markConnected(generation: gen2)
        #expect(connected2)
        clock.currentMs += 5_000
        let decision2 = supervisor.recordDisconnect(
            generation: gen2, established: true, failedProbe: false, classification: .transient("drop again")
        )
        #expect(decision2 == .backoff(delayMs: 4_000, attempt: 2))
        #expect(supervisor.failureCount == 2)

        let gen3 = supervisor.beginAttempt()
        let connected3 = supervisor.markConnected(generation: gen3)
        #expect(connected3)
        clock.currentMs += 30_000
        let stable3 = supervisor.markStableConnected(generation: gen3)
        #expect(stable3)
        #expect(supervisor.failureCount == 0)

        let decision3 = supervisor.recordDisconnect(
            generation: gen3, established: true, failedProbe: false, classification: .transient("later drop")
        )
        #expect(decision3 == .backoff(delayMs: 250, attempt: 1))
    }

    @Test func supervisorParksOfflineAndBlockedAndWakesOnlyOnQualifyingSignals() {
        var supervisor = ConnectionSupervisor(routeKind: .remote, nowMs: { 0 }, random: { 0.0 })
        supervisor.setDesired(true)

        _ = supervisor.updateNetwork(.offline)
        #expect(supervisor.effectiveNetwork == .offline)
        let parkedOffline = supervisor.parkOfflineIfNeeded()
        #expect(parkedOffline)
        #expect(supervisor.phase == .offline)
        #expect(supervisor.phase.chatConnectionPhase == .phoneOffline)

        let fgOffline = supervisor.receiveWakeup(.applicationActive)
        #expect(fgOffline == .none)
        let retryOffline = supervisor.receiveWakeup(.retryRequested)
        #expect(retryOffline == .wakeForReconnect(resetBackoff: true, ignoreOffline: true))

        let authGen = supervisor.beginAttempt()
        let authDecision = supervisor.recordDisconnect(
            generation: authGen, established: false, failedProbe: false,
            classification: ConnectionFailureClassification.classify(error: GatewayClientError.http(statusCode: 401, message: "Unauthorized"))
        )
        #expect(authDecision == .parkedBlocked(.authentication))
        #expect(supervisor.phase == .blocked(reason: .authentication))

        let fgBlocked = supervisor.receiveWakeup(.applicationActive)
        #expect(fgBlocked == .none)
        let credBlocked = supervisor.receiveWakeup(.credentialsChanged)
        #expect(credBlocked == .wakeForReconnect(resetBackoff: true, ignoreOffline: false))

        let compatGen = supervisor.beginAttempt()
        let compatDecision = supervisor.recordDisconnect(
            generation: compatGen, established: false, failedProbe: false,
            classification: ConnectionFailureClassification.classify(error: nil, closeCode: 4409, errorCode: "CLIENT_UPDATE_REQUIRED")
        )
        #expect(compatDecision == .parkedBlocked(.unsupported))
        let credCompat = supervisor.receiveWakeup(.credentialsChanged)
        #expect(credCompat == .none)
        let retryCompat = supervisor.receiveWakeup(.retryRequested)
        #expect(retryCompat == .wakeForReconnect(resetBackoff: true, ignoreOffline: true))
    }

    @Test func loopbackCoercesOfflineToUnknownAndNeverParksOffline() throws {
        for host in ["http://127.0.0.1:18790", "http://localhost:18790", "http://[::1]:18790"] {
            let url = try #require(URL(string: host))
            #expect(RouteKind.classify(url: url) == .loopback)
        }
        #expect(RouteKind.classify(url: try #require(URL(string: "http://192.168.1.42:18790"))) == .lan)
        #expect(RouteKind.classify(url: try #require(URL(string: "https://gateway.example.com"))) == .remote)

        var supervisor = ConnectionSupervisor(routeKind: .loopback, nowMs: { 0 }, random: { 0.0 })
        supervisor.setDesired(true)
        _ = supervisor.updateNetwork(.offline)
        #expect(supervisor.effectiveNetwork == .unknown)
        let parked = supervisor.parkOfflineIfNeeded()
        #expect(!parked)
        #expect(supervisor.phase != .offline)
    }
}

struct ProbeAndIsolationTests {
    // MARK: - 2. Foreground Probe-Before-Reconnect & Silent-Socket Check

    @Test func probePlanDifferentiatesWakeupReasonsAndRouteKinds() {
        let fgPlan = ProbePlan.forWakeup(.applicationActive, routeKind: .remote)
        #expect(fgPlan?.timeoutMs == 15_000)
        #expect(fgPlan?.toleratesMiss == true)
        #expect(fgPlan?.silentCheckAfterMs == nil)

        let longPlan = ProbePlan.forWakeup(.applicationActiveLong, routeKind: .remote)
        #expect(longPlan?.timeoutMs == 1_500)
        #expect(longPlan?.toleratesMiss == false)
        #expect(longPlan?.silentCheckAfterMs == 500)
        #expect(longPlan?.remoteSilentFloorMs == nil)

        let retryRemote = ProbePlan.forWakeup(.retryRequested, routeKind: .remote)
        #expect(retryRemote?.timeoutMs == 3_000)
        #expect(retryRemote?.silentCheckAfterMs == 500)
        #expect(retryRemote?.remoteSilentFloorMs == 2_500)

        let lanProbe = ProbePlan.forWakeup(.applicationActiveProbe, routeKind: .lan)
        #expect(lanProbe?.timeoutMs == 3_000)
        #expect(lanProbe?.remoteSilentFloorMs == nil)

        let remoteNet = ProbePlan.forWakeup(.networkChanged, routeKind: .remote, networkStatus: .online)
        #expect(remoteNet?.timeoutMs == 15_000)
        let offlineNet = ProbePlan.forWakeup(.networkChanged, routeKind: .remote, networkStatus: .offline)
        #expect(offlineNet?.timeoutMs == 3_000)

        #expect(ProbePlan.forWakeup(.applicationFocused, routeKind: .remote) == nil)
        #expect(ProbePlan.forWakeup(.credentialsChanged, routeKind: .remote) == nil)
    }

    @Test func foregroundProbeToleratesOneMissAndKeepsHealthySocketAlive() async throws {
        actor ProbeFixture {
            var pingCount = 0

            func recordPing() -> Int {
                pingCount += 1
                return pingCount
            }

            func waitForPong() async throws {
                if pingCount >= 2 { return }
                try await Task.sleep(for: .seconds(5))
            }
        }

        let fixture = ProbeFixture()
        let plan = try #require(ProbePlan.forWakeup(.applicationActive, routeKind: .remote))
        let runner = ConnectionProbeRunner(
            nowMs: { 0 },
            sleepMs: { _ in try await Task.sleep(for: .milliseconds(10)) },
            sendPing: { _ = await fixture.recordPing() },
            waitForPong: { try await fixture.waitForPong() },
            inboundFrameCount: { 1 },
            checkHost: { true }
        )

        let outcome = await runner.run(plan: plan)
        #expect(outcome == .alive)
        #expect(await fixture.pingCount == 2)
    }

    @Test func silentSocketDetectedWhenHealthAnswersAndSocketDeliversNoFrames() async throws {
        let plan = try #require(ProbePlan.forWakeup(.retryRequested, routeKind: .lan))
        let runner = ConnectionProbeRunner(
            nowMs: { 1_000 },
            sleepMs: { durationMs in
                try await Task.sleep(for: .milliseconds(durationMs >= 3_000 ? 200 : 5))
            },
            sendPing: {},
            waitForPong: { try await Task.sleep(for: .seconds(5)) },
            inboundFrameCount: { 7 },
            checkHost: { true }
        )

        let outcome = await runner.run(plan: plan)
        #expect(outcome == .silent)
    }

    @Test func failedHealthCheckDoesNotTearDownLiveSocket() async throws {
        actor FrameCounter {
            var frames = 10
            var pongReady = false
            func getFrames() -> Int { frames }
            func deliverPong() {
                frames += 1
                pongReady = true
            }
            func waitPong() async throws {
                while !pongReady {
                    try await Task.sleep(for: .milliseconds(5))
                }
            }
        }
        let counter = FrameCounter()
        let plan = try #require(ProbePlan.forWakeup(.retryRequested, routeKind: .lan))
        let runner = ConnectionProbeRunner(
            nowMs: { 0 },
            sleepMs: { durationMs in
                try await Task.sleep(for: .milliseconds(durationMs >= 3_000 ? 300 : 10))
            },
            sendPing: {
                Task {
                    try? await Task.sleep(for: .milliseconds(30))
                    await counter.deliverPong()
                }
            },
            waitForPong: { try await counter.waitPong() },
            inboundFrameCount: { await counter.getFrames() },
            checkHost: { false }
        )

        let outcome = await runner.run(plan: plan)
        #expect(outcome == .alive)
    }

    // MARK: - 3. HTTP Refresh Failure Isolation & DeviceEndpointPool Keying

    @Test func deviceEndpointPoolPreservesHostOnTokenRotationAndDisplacesOnDifferentIdentity() async throws {
        let pool = DeviceEndpointPool()
        let baseURL = try #require(URL(string: "https://gateway.example.com"))
        let firstClient = GatewayClient(
            configuration: GatewayConfiguration(baseURL: baseURL, token: "token-1", localIdentity: "profile-a")
        )
        let rotatedClient = GatewayClient(
            configuration: GatewayConfiguration(baseURL: baseURL, token: "token-2", localIdentity: "profile-a")
        )
        let otherProfileClient = GatewayClient(
            configuration: GatewayConfiguration(baseURL: baseURL, token: "token-3", localIdentity: "profile-b")
        )

        let host1 = await pool.host(for: firstClient)
        let host2 = await pool.host(for: rotatedClient)

        #expect(host1 === host2)
        #expect(await host1.retired == false)
        #expect(await host1.client.configuration.token == "token-2")
        #expect(await pool.activeHostCount() == 1)

        await host1.handleWakeup(.credentialsChanged)
        #expect(await host1.retired == false)

        let host3 = await pool.host(for: otherProfileClient)
        #expect(host3 !== host1)
        #expect(await host1.retired == true)
        #expect(await host3.retired == false)
        await host3.stop()
    }

    @Test func failedHealthCheckOnHostDoesNotRetireOrParkHost() async throws {
        let unreachable = try #require(URL(string: "http://127.0.0.1:1"))
        let client = GatewayClient(configuration: GatewayConfiguration(baseURL: unreachable, token: "t"))
        let host = DeviceEndpointHost(client: client)
        let healthy = await host.checkHostHealth()
        #expect(healthy == false)
        #expect(await host.retired == false)
        #expect(await host.currentTransportPhase == .available)
        await host.stop()
    }
}

struct RemediationRegressionTests {
    // MARK: - 4. Remediation Regression Tests (M3 Iteration 2)

    @Test func nonPongInboundFramesResolveAliveAcrossProbePlansAndMarkInboundFrame() async throws {
        actor FrameCounter {
            var count = 5
            func increment() { count += 1 }
            func get() -> Int { count }
        }
        for reason in [WakeupReason.applicationActiveLong, .retryRequested, .applicationActive] {
            let counter = FrameCounter()
            let plan = try #require(ProbePlan.forWakeup(reason, routeKind: .remote))
            let runner = ConnectionProbeRunner(
                nowMs: { 0 },
                sleepMs: { durationMs in
                    if durationMs == ProbePlan.frameCheckEveryMs {
                        try await Task.sleep(for: .milliseconds(5))
                    } else {
                        try await Task.sleep(for: .milliseconds(250))
                    }
                },
                sendPing: {
                    Task {
                        try? await Task.sleep(for: .milliseconds(15))
                        await counter.increment()
                    }
                },
                waitForPong: { try await Task.sleep(for: .seconds(5)) },
                inboundFrameCount: { await counter.get() },
                checkHost: { true }
            )
            #expect(await runner.run(plan: plan) == .alive)
        }

        let client = GatewayClient(configuration: GatewayConfiguration(baseURL: try #require(URL(string: "https://gateway.example.com")), token: "t"))
        let host = DeviceEndpointHost(client: client)
        await host.markInboundFrameReceived(kind: nil)
        let pongTask = Task { try await host.waitForNextPong() }
        try await Task.sleep(for: .milliseconds(10))
        await host.markInboundFrameReceived(kind: "realtime.event")
        try await pongTask.value
        await host.stop()
    }

    @Test func probeTaskCancellationCancelsRunnerWithoutTearingDownLiveSocket() async throws {
        actor ProbeFlag {
            var count = 0
            var firstCancelled = false
            func nextIndex() -> Int { count += 1; return count }
            func markCancelled() { firstCancelled = true }
        }
        let flag = ProbeFlag()
        let url = try #require(URL(string: "https://gateway.example.com"))
        let wsURL = try #require(URL(string: "wss://gateway.example.com"))
        let client = GatewayClient(configuration: GatewayConfiguration(baseURL: url, token: "t"))
        let host = DeviceEndpointHost(client: client, probeRunnerFactory: { _, _ in
            ConnectionProbeRunner(
                nowMs: { 0 },
                sleepMs: { _ in try await Task.sleep(for: .seconds(5)) },
                sendPing: {},
                waitForPong: {
                    if await flag.nextIndex() == 1 {
                        do { try await Task.sleep(for: .seconds(5)) } catch {
                            if Task.isCancelled { await flag.markCancelled() }
                            throw error
                        }
                    }
                },
                inboundFrameCount: { 1 },
                checkHost: { false }
            )
        })
        let socket = URLSession(configuration: .ephemeral).webSocketTask(with: wsURL)
        await host.setSocket(socket)
        await host.setClaim(DeviceEndpointOrigin(endpointId: "ios:test", token: "tok"))

        let firstProbe = Task { await host.probeRoute(socket, reason: .applicationActive) }
        for _ in 0 ..< 40 where await flag.count == 0 {
            try await Task.sleep(for: .milliseconds(5))
        }
        #expect(await flag.count == 1)
        let secondAlive = await host.probeRoute(socket, reason: .retryRequested)
        #expect(secondAlive == true)
        #expect(await firstProbe.value == false)
        #expect(await flag.firstCancelled)
        #expect(await host.socket === socket)

        await host.setClaim(nil)
        await host.onAppLifecycleChanged(active: false, background: true)
        #expect(await host.probeTask == nil)
        #expect(await host.socket === socket)
        await host.stop()
    }

    @Test func routeKindClassifiesCGNATAndSubdomainLocalhost() throws {
        #expect(RouteKind.classify(url: try #require(URL(string: "http://100.64.0.1:18790"))) == .lan)
        #expect(RouteKind.classify(url: try #require(URL(string: "http://100.127.255.254:18790"))) == .lan)
        #expect(RouteKind.classify(url: try #require(URL(string: "http://100.63.255.254:18790"))) == .remote)
        #expect(RouteKind.classify(url: try #require(URL(string: "http://sub.localhost:18790"))) == .loopback)
        #expect(RouteKind.classify(url: try #require(URL(string: "http://127.0.0.2:18790"))) == .loopback)
        #expect(RouteKind.classify(url: try #require(URL(string: "http://127.example.com:18790"))) == .remote)
    }

    @Test func heartbeatDisconnectUsesNormalBackoffAndOfflineParking() {
        final class ClockBox: @unchecked Sendable { var currentMs: Int64 = 0 }
        let clock = ClockBox()
        var supervisor = ConnectionSupervisor(routeKind: .remote, nowMs: { clock.currentMs }, random: { 1.0 })
        supervisor.setDesired(true)

        let gen1 = supervisor.beginAttempt()
        let connected1 = supervisor.markConnected(generation: gen1)
        #expect(connected1)
        clock.currentMs += 5_000
        let first = supervisor.recordDisconnect(generation: gen1, established: true, failedProbe: false, classification: .transient("heartbeat"))
        #expect(first == .backoff(delayMs: 250, attempt: 1))

        let gen2 = supervisor.beginAttempt()
        let connected2 = supervisor.markConnected(generation: gen2)
        #expect(connected2)
        clock.currentMs += 5_000
        let second = supervisor.recordDisconnect(generation: gen2, established: true, failedProbe: false, classification: .transient("heartbeat"))
        #expect(second == .backoff(delayMs: 4_000, attempt: 2))

        _ = supervisor.updateNetwork(.offline)
        let gen3 = supervisor.beginAttempt()
        let connected3 = supervisor.markConnected(generation: gen3)
        #expect(connected3)
        let offline = supervisor.recordDisconnect(generation: gen3, established: true, failedProbe: false, classification: .transient("heartbeat"))
        #expect(offline == .parkedOffline)
        #expect(supervisor.phase == .offline)
        #expect(supervisor.ignoreOfflineForNextAttempt == false)
    }

    @Test func connectingWakeupAndPreReadyNetworkLossAvoidStaleSignalsAndEarlyPing() async throws {
        let url = try #require(URL(string: "https://gateway.example.com"))
        let wsURL = try #require(URL(string: "wss://gateway.example.com"))
        let host = DeviceEndpointHost(client: GatewayClient(configuration: GatewayConfiguration(baseURL: url, token: "t")))
        await host.setTestConnectingState(with: wsURL)
        await host.handleWakeup(.retryRequested)
        #expect(await host.connectionState.signalQueue.isEmpty)

        await host.setTestConnectingState(with: wsURL)
        await host.applyNetworkLossStatus()
        #expect(await host.probeTask == nil)
        #expect(await host.currentTransportPhase == .offline)
        #expect(await host.connectionState.signalQueue.isEmpty)

        await host.applyObservedNetworkStatus(.online, hadPreviousPath: false, pathChanged: true)
        #expect(await host.connectionState.signalQueue.count == 1)
        await host.stop()
    }
}

private extension DeviceEndpointHost {
    func setTestConnectingState(with url: URL) {
        connectionState.supervisor.setDesired(true)
        _ = connectionState.supervisor.beginAttempt()
        setSocket(URLSession(configuration: .ephemeral).webSocketTask(with: url))
    }
}
