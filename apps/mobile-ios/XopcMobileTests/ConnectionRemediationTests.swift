import Foundation
import Testing
@testable import XopcMobile

private actor ProbeFlag {
    var count = 0
    var firstCancelled = false
    func nextIndex() -> Int {
        count += 1; return count
    }

    func markCancelled() {
        firstCancelled = true
    }
}

struct RemediationRegressionTests {
    // MARK: - 4. Remediation Regression Tests (M3 Iteration 2)

    @Test func nonPongInboundFramesResolveAliveAcrossProbePlansAndMarkInboundFrame() async throws {
        actor FrameCounter {
            var count = 5
            func increment() {
                count += 1
            }

            func get() -> Int {
                count
            }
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

        let client = try GatewayClient(configuration: GatewayConfiguration(baseURL: #require(URL(string: "https://gateway.example.com")), token: "t"))
        let host = DeviceEndpointHost(client: client)
        await host.markInboundFrameReceived(kind: nil)
        let pongTask = Task { try await host.waitForNextPong() }
        try await Task.sleep(for: .milliseconds(10))
        await host.markInboundFrameReceived(kind: "realtime.event")
        try await pongTask.value
        await host.stop()
    }

    @Test func probeTaskCancellationCancelsRunnerWithoutTearingDownLiveSocket() async throws {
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
                            if Task.isCancelled {
                                await flag.markCancelled()
                            }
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
        #expect(try RouteKind.classify(url: #require(URL(string: "http://100.64.0.1:18790"))) == .lan)
        #expect(try RouteKind.classify(url: #require(URL(string: "http://100.127.255.254:18790"))) == .lan)
        #expect(try RouteKind.classify(url: #require(URL(string: "http://100.63.255.254:18790"))) == .remote)
        #expect(try RouteKind.classify(url: #require(URL(string: "http://sub.localhost:18790"))) == .loopback)
        #expect(try RouteKind.classify(url: #require(URL(string: "http://127.0.0.2:18790"))) == .loopback)
        #expect(try RouteKind.classify(url: #require(URL(string: "http://127.example.com:18790"))) == .remote)
    }

    @Test func heartbeatDisconnectUsesNormalBackoffAndOfflineParking() {
        final class ClockBox: @unchecked Sendable { var currentMs: Int64 = 0 }
        let clock = ClockBox()
        var supervisor = ConnectionSupervisor(routeKind: .remote, nowMs: { clock.currentMs }, random: { 1.0 })
        supervisor.setDesired(true)

        let gen1 = supervisor.beginAttempt()
        let connected1 = supervisor.markConnected(generation: gen1)
        #expect(connected1)
        clock.currentMs += 5000
        let first = supervisor.recordDisconnect(generation: gen1, established: true, failedProbe: false, classification: .transient("heartbeat"))
        #expect(first == .backoff(delayMs: 250, attempt: 1))

        let gen2 = supervisor.beginAttempt()
        let connected2 = supervisor.markConnected(generation: gen2)
        #expect(connected2)
        clock.currentMs += 5000
        let second = supervisor.recordDisconnect(generation: gen2, established: true, failedProbe: false, classification: .transient("heartbeat"))
        #expect(second == .backoff(delayMs: 4000, attempt: 2))

        _ = supervisor.updateNetwork(.offline)
        let gen3 = supervisor.beginAttempt()
        let connected3 = supervisor.markConnected(generation: gen3)
        #expect(connected3)
        let offline = supervisor.recordDisconnect(generation: gen3, established: true, failedProbe: false, classification: .transient("heartbeat"))
        #expect(offline == .parkedOffline)
        #expect(supervisor.phase == .offline)
        #expect(supervisor.ignoreOfflineForNextAttempt == false)
    }

    @Test func handoffDeadlinePreservesAnAttemptThatHasAlreadyReceivedReady() async throws {
        let url = try #require(URL(string: "https://gateway.example.com"))
        let host = DeviceEndpointHost(client: GatewayClient(configuration: GatewayConfiguration(baseURL: url, token: "t")))
        await host.setTestConnectingState(with: try #require(URL(string: "wss://gateway.example.com")))
        let attempt = await host.holdTestAttempt()
        await host.applyObservedNetworkStatus(.online, hadPreviousPath: true, pathChanged: true)
        let deadline = try #require(await host.connectionState.handoffDeadline)
        await host.setClaim(DeviceEndpointOrigin(endpointId: "ios:test", token: "tok"))
        await deadline.value
        #expect(!attempt.isCancelled)
        #expect(await host.socket != nil)
        #expect(await !host.connectionState.resetRetryRequested)
        await host.stop()
    }

    @Test func pathChangeGivesPendingHandshakeTimeToMigrateThenCancelsIt() async throws {
        let url = try #require(URL(string: "https://gateway.example.com"))
        let host = DeviceEndpointHost(client: GatewayClient(configuration: GatewayConfiguration(baseURL: url, token: "t")))
        await host.setTestConnectingState(with: try #require(URL(string: "wss://gateway.example.com")))
        let attempt = await host.holdTestAttempt()
        await host.applyObservedNetworkStatus(.online, hadPreviousPath: true, pathChanged: false)
        #expect(await host.connectionState.handoffDeadline == nil)
        await host.applyObservedNetworkStatus(.online, hadPreviousPath: true, pathChanged: true)
        #expect(!attempt.isCancelled)
        let deadline = try #require(await host.connectionState.handoffDeadline)
        await deadline.value
        #expect(attempt.isCancelled)
        #expect(await host.socket == nil)
        #expect(await host.connectionState.resetRetryRequested)
        #expect(await host.connectionState.signalQueue.isEmpty)
        await host.stop()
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
    func holdTestAttempt() -> Task<DeviceEndpointOrigin, Error> {
        let attempt = Task<DeviceEndpointOrigin, Error> {
            try await Task.sleep(for: .seconds(10))
            throw CancellationError()
        }
        connectionState.activeAttemptGeneration = connectionState.supervisor.generation
        connectionState.activeAttemptTask = attempt
        return attempt
    }

    func setTestConnectingState(with url: URL) {
        connectionState.supervisor.setDesired(true)
        _ = connectionState.supervisor.beginAttempt()
        setSocket(URLSession(configuration: .ephemeral).webSocketTask(with: url))
    }
}
