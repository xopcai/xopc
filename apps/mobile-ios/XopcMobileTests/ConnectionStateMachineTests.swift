import Foundation
import Testing
@testable import XopcMobile

struct ConnectionStateMachineTests {
    // MARK: - 1. Single Retry Owner, Generation, Backoff, Stability Reset, Parking & Loopback

    @Test func backoffPolicyFirstLossAndExponentialJitterBounds() {
        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 0, established: true, random: 0.0) == 125)
        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 0, established: true, random: 0.5) == 188)
        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 0, established: true, random: 1.0) == 250)

        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 0, established: false, random: 0.0) == 1000)
        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 0, established: false, random: 1.0) == 2000)

        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 1, established: true, random: 0.0) == 2000)
        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 1, established: true, random: 1.0) == 4000)

        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 2, established: false, random: 0.0) == 4000)
        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 2, established: false, random: 1.0) == 8000)

        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 8, established: false, random: 0.0) == 150_000)
        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 8, established: false, random: 1.0) == 300_000)
        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 20, established: false, random: 0.0) == 150_000)
        #expect(ConnectionBackoffPolicy.delayMs(failureCount: 20, established: false, random: 1.0) == 300_000)
    }

    @Test func congestionRetriesWithBoundedForegroundBackoff() {
        var supervisor = ConnectionSupervisor(routeKind: .remote, nowMs: { 0 }, random: { 1 })
        supervisor.setDesired(true)
        for attempt in 1 ... 10 {
            let generation = supervisor.beginAttempt()
            let decision = supervisor.recordDisconnect(
                generation: generation, established: false, failedProbe: false,
                classification: .classify(error: nil, closeCode: 4413), foreground: true
            )
            #expect(decision == .backoff(delayMs: min(15000, 1000 << attempt), attempt: attempt))
        }
        #expect(ConnectionFailureClassification.classify(error: nil, closeCode: 1009).blockedReason == .configuration)
    }

    @Test func supervisorMonotonicGenerationAndStaleCallbacksIgnored() {
        let now: Int64 = 1000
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

    @Test func defaultRequestTimeoutsAvoidDefaultSixtySecondStalls() {
        #expect(GatewayClient.defaultTimeout(forPath: "/api/health") == 10)
        #expect(GatewayClient.defaultTimeout(forPath: "/api/realtime/tickets") == 10)
        #expect(GatewayClient.defaultTimeout(forPath: "/api/sessions") == 20)
        #expect(GatewayClient.defaultTimeout(forPath: "/api/memory/consolidate") == 90)
    }

    @Test func helloSubscriptionsIncludeActiveTopicsAndCursors() {
        var subs = DeviceRunSubscriptions()
        let (_, cont1) = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        let (_, cont2) = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        _ = subs.add("sessions", id: UUID(), after: 7, continuation: cont1)
        _ = subs.add("run:r1", id: UUID(), after: 0, continuation: cont2)

        let payload = subs.helloSubscriptions()
        #expect(payload.count == 2)
        #expect(payload[0]["topic"] as? String == "run:r1")
        #expect(payload[0]["afterSeq"] == nil)
        #expect(payload[1]["topic"] as? String == "sessions")
        #expect(payload[1]["afterSeq"] as? Int == 7)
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
        clock.currentMs += 5000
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
        clock.currentMs += 5000
        let decision2 = supervisor.recordDisconnect(
            generation: gen2, established: true, failedProbe: false, classification: .transient("drop again")
        )
        #expect(decision2 == .backoff(delayMs: 4000, attempt: 2))
        #expect(supervisor.failureCount == 2)

        let gen3 = supervisor.beginAttempt()
        let connected3 = supervisor.markConnected(generation: gen3)
        #expect(connected3)
        clock.currentMs += 30000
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
        #expect(supervisor.phase.isOffline)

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
        #expect(supervisor.phase == .available)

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
        #expect(supervisor.phase == .available)
    }

    @Test func loopbackCoercesOfflineToUnknownAndNeverParksOffline() throws {
        for host in ["http://127.0.0.1:18790", "http://localhost:18790", "http://[::1]:18790"] {
            let url = try #require(URL(string: host))
            #expect(RouteKind.classify(url: url) == .loopback)
        }
        #expect(try RouteKind.classify(url: #require(URL(string: "http://192.168.1.42:18790"))) == .lan)
        #expect(try RouteKind.classify(url: #require(URL(string: "https://gateway.example.com"))) == .remote)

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
        #expect(fgPlan?.timeoutMs == 15000)
        #expect(fgPlan?.toleratesMiss == true)
        #expect(fgPlan?.silentCheckAfterMs == nil)

        let longPlan = ProbePlan.forWakeup(.applicationActiveLong, routeKind: .remote)
        #expect(longPlan?.timeoutMs == 3000)
        #expect(longPlan?.toleratesMiss == false)
        #expect(longPlan?.silentCheckAfterMs == 500)
        #expect(longPlan?.remoteSilentFloorMs == 2500)
        #expect(ProbePlan.forWakeup(.applicationActiveLong, routeKind: .lan)?.timeoutMs == 1500)

        let retryRemote = ProbePlan.forWakeup(.retryRequested, routeKind: .remote)
        #expect(retryRemote?.timeoutMs == 3000)
        #expect(retryRemote?.silentCheckAfterMs == 500)
        #expect(retryRemote?.remoteSilentFloorMs == 2500)

        let lanProbe = ProbePlan.forWakeup(.applicationActiveProbe, routeKind: .lan)
        #expect(lanProbe?.timeoutMs == 3000)
        #expect(lanProbe?.remoteSilentFloorMs == nil)

        let remoteNet = ProbePlan.forWakeup(.networkChanged, routeKind: .remote, networkStatus: .online)
        #expect(remoteNet?.timeoutMs == 15000)
        let offlineNet = ProbePlan.forWakeup(.networkChanged, routeKind: .remote, networkStatus: .offline)
        #expect(offlineNet?.timeoutMs == 3000)

        #expect(ProbePlan.forWakeup(.applicationFocused, routeKind: .remote) == nil)
        #expect(ProbePlan.forWakeup(.credentialsChanged, routeKind: .remote) == nil)
    }

    @Test func foregroundChecksOnlyUnansweredHeartbeatsAfterGracePeriod() {
        let received = Date(timeIntervalSince1970: 1000)
        let ping = received.addingTimeInterval(15)
        func shouldProbe(_ elapsed: TimeInterval, foreground: Bool = true, lastFrame: Date? = nil) -> Bool {
            ProbePlan.shouldVerifyHeartbeat(
                foreground: foreground, now: received.addingTimeInterval(elapsed),
                lastReceived: lastFrame ?? received, lastPing: ping
            )
        }
        #expect(!shouldProbe(19.9))
        #expect(shouldProbe(20))
        #expect(!shouldProbe(40, foreground: false))
        #expect(!shouldProbe(40, lastFrame: ping.addingTimeInterval(1)))
    }

    @Test func probeTimeoutIncludesStalledPingWrite() async throws {
        let plan = try #require(ProbePlan.forWakeup(.retryRequested, routeKind: .remote))
        let runner = ConnectionProbeRunner(
            sleepMs: { _ in try await Task.sleep(for: .milliseconds(10)) },
            sendPing: {
                try await Task.sleep(for: .milliseconds(500))
                throw GatewayClientError.transport
            },
            waitForPong: { throw GatewayClientError.transport },
            inboundFrameCount: { 0 },
            checkHost: { false }
        )
        #expect(await runner.run(plan: plan) == .timedOut)
    }

    @Test func responseDuringPingSendKeepsSocketAlive() async throws {
        actor Frames {
            var count = 0
            func receive() {
                count += 1
            }
        }
        let frames = Frames()
        let plan = try #require(ProbePlan.forWakeup(.applicationActiveLong, routeKind: .remote))
        let runner = ConnectionProbeRunner(
            sendPing: { await frames.receive() },
            waitForPong: { throw CancellationError() },
            inboundFrameCount: { await frames.count },
            checkHost: { true }
        )
        #expect(await runner.run(plan: plan) == .alive)
    }

    @Test func foregroundProbeToleratesOneMissAndKeepsHealthySocketAlive() async throws {
        actor ProbeFixture {
            var pingCount = 0

            func recordPing() -> Int {
                pingCount += 1
                return pingCount
            }

            func waitForPong() async throws {
                if pingCount >= 2 {
                    return
                }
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
            nowMs: { 1000 },
            sleepMs: { durationMs in
                try await Task.sleep(for: .milliseconds(durationMs >= 3000 ? 200 : 5))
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
            func getFrames() -> Int {
                frames
            }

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
                try await Task.sleep(for: .milliseconds(durationMs >= 3000 ? 300 : 10))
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

    @Test func xopcNetBridgeDowngradesImmediatelyAndRespectsUpgradeHysteresis() async {
        let bridge = XopcNetBridge()
        #expect(await bridge.quality() == .good)

        let poor = await bridge.recordSample(rttMs: 950, failed: false, nowMs: 1000)
        #expect(poor == .poor)
        let poorPolicy = await bridge.policy()
        #expect(poorPolicy.pauseP2Background == true)
        #expect(poorPolicy.imageTarget.maxDimension == 1280)

        // Rapid good samples before 10s hysteresis must stay poor.
        for index in 0 ..< 6 {
            let quality = await bridge.recordSample(rttMs: 40, failed: false, nowMs: Int64(2000 + index * 500))
            #expect(quality == .poor)
        }
        // After 10s stability window, quality upgrades cleanly.
        let recovered = await bridge.recordSample(rttMs: 40, failed: false, nowMs: 13000)
        #expect(recovered == .good)

        // Constrained OS path (Low Data Mode) immediately forces poor; offline forces offline.
        let constrained = await bridge.updateOsState(environment: .cellular, offline: false, constrained: true, nowMs: 14000)
        #expect(constrained == .poor)
        let offline = await bridge.updateOsState(environment: .other, offline: true, constrained: false, nowMs: 15000)
        #expect(offline == .offline)
    }

    @Test func rebindRequestPreservesReverseProxySubpathAcrossRouteSwitches() throws {
        let proxyBase = try #require(URL(string: "https://proxy.example.com/xopc"))
        let p2pBase = try #require(URL(string: "http://127.0.0.1:49152"))
        var request = try URLRequest(url: #require(URL(string: "https://proxy.example.com/xopc/api/sessions?limit=50")))
        request.setValue("old-proof", forHTTPHeaderField: "X-Xopc-Proof")

        let toP2p = GatewayPairedConnection(
            name: "Mac", gatewayID: "gw-1", baseURL: p2pBase,
            accessToken: "token-2", accessTokenExpiresAt: .distantFuture,
            refreshToken: "ref-2", gatewayPublicKey: "pk", routes: [p2pBase, proxyBase]
        )
        let reboundToP2p = GatewayClient.rebindRequest(request, from: proxyBase, to: toP2p)
        #expect(reboundToP2p.url?.absoluteString == "http://127.0.0.1:49152/api/sessions?limit=50")
        #expect(reboundToP2p.value(forHTTPHeaderField: "Authorization") == "Bearer token-2")
        #expect(reboundToP2p.value(forHTTPHeaderField: "X-Xopc-Proof") == nil)

        let backToProxy = GatewayPairedConnection(
            name: "Mac", gatewayID: "gw-1", baseURL: proxyBase,
            accessToken: "token-3", accessTokenExpiresAt: .distantFuture,
            refreshToken: "ref-3", gatewayPublicKey: "pk", routes: [p2pBase, proxyBase]
        )
        let reboundToProxy = GatewayClient.rebindRequest(reboundToP2p, from: p2pBase, to: backToProxy)
        #expect(reboundToProxy.url?.absoluteString == "https://proxy.example.com/xopc/api/sessions?limit=50")
    }
}
