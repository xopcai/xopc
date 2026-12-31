import Foundation

extension GatewayConfiguration {
    func realtimeWebSocketURL() throws -> URL {
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false) else {
            throw GatewayClientError.invalidURL
        }
        switch components.scheme {
        case "http": components.scheme = "ws"
        case "https": components.scheme = "wss"
        default: throw GatewayClientError.invalidURL
        }
        components.path = "/api/realtime/v1/ws"
        components.query = nil
        components.fragment = nil
        guard let url = components.url else { throw GatewayClientError.invalidURL }
        return url
    }
}

extension URLSessionWebSocketTask {
    func receiveFrameData() async throws -> Data {
        switch try await receive() {
        case let .data(data): data
        case let .string(text): Data(text.utf8)
        @unknown default: throw GatewayClientError.invalidResponse
        }
    }
}

extension GatewayClient {
    func streamRun(runID: String) -> AsyncThrowingStream<RunStreamEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                let host = await DeviceEndpointPool.shared.host(for: self)
                do {
                    try await Self.followRun(runID, on: host, into: continuation)
                    continuation.finish()
                } catch is CancellationError {
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    func streamTaskResults(conversationID: String) -> AsyncThrowingStream<RunStreamEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                let host = await DeviceEndpointPool.shared.host(for: self)
                do {
                    try await Self.followTaskResults(conversationID: conversationID, on: host, into: continuation)
                    continuation.finish()
                } catch is CancellationError {
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    func streamBrowserInteractions(conversationID: String) -> AsyncThrowingStream<RunStreamEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                let host = await DeviceEndpointPool.shared.host(for: self)
                do {
                    try await Self.followBrowserInteractions(conversationID: conversationID, on: host, into: continuation)
                    continuation.finish()
                } catch is CancellationError {
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    func streamSessionUnreadUpdates() -> AsyncThrowingStream<RunStreamEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                let host = await DeviceEndpointPool.shared.host(for: self)
                do {
                    try await Self.followSessionUpdates(on: host, into: continuation)
                    continuation.finish()
                } catch is CancellationError {
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    func gatewayUpdates() -> AsyncThrowingStream<RunStreamEvent, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                let host = await DeviceEndpointPool.shared.host(for: self)
                do {
                    try await Self.followGatewayUpdates(on: host, into: continuation)
                    continuation.finish()
                } catch is CancellationError {
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    private static func followRun(_ runID: String, on host: DeviceEndpointHost, into continuation: DeviceRunSubscriptions.Continuation) async throws {
        var sequence = 0
        var failedGeneration: Int?
        let topic = "run:\(runID)"
        while !Task.isCancelled {
            let (_, connectedGeneration) = try await host.awaitConnectedOrigin(afterGeneration: failedGeneration)
            do {
                let subscription = try await host.subscribeToRunStream(runID, after: sequence)
                for try await event in subscription.stream {
                    guard !Task.isCancelled, case .enqueued = continuation.yield(event), !Task.isCancelled else { return }
                    if await host.commitRunCursor(
                        topic: topic, id: subscription.id,
                        ownerGeneration: subscription.ownerGeneration, sequence: event.sequence
                    ) {
                        sequence = max(sequence, event.sequence)
                    }
                    if event.isTerminal {
                        return
                    }
                }
                return
            } catch where error is DeviceRunStreamError || error is URLError || (error as? GatewayClientError) == .transport {
                failedGeneration = connectedGeneration
            }
        }
    }

    private static func followTaskResults(
        conversationID: String,
        on host: DeviceEndpointHost,
        into continuation: DeviceRunSubscriptions.Continuation
    ) async throws {
        var failedGeneration: Int?
        while !Task.isCancelled {
            let (_, connectedGeneration) = try await host.awaitConnectedOrigin(afterGeneration: failedGeneration)
            do {
                for try await event in try await host.subscribeToTaskResults(conversationID: conversationID) {
                    guard !Task.isCancelled, case .enqueued = continuation.yield(event) else { return }
                }
                return
            } catch where error is DeviceRunStreamError || error is URLError || (error as? GatewayClientError) == .transport {
                failedGeneration = connectedGeneration
            }
        }
    }

    private static func followBrowserInteractions(
        conversationID: String,
        on host: DeviceEndpointHost,
        into continuation: DeviceRunSubscriptions.Continuation
    ) async throws {
        var failedGeneration: Int?
        while !Task.isCancelled {
            let (_, connectedGeneration) = try await host.awaitConnectedOrigin(afterGeneration: failedGeneration)
            do {
                for try await event in try await host.subscribeToBrowserInteractions(conversationID: conversationID) {
                    guard !Task.isCancelled, case .enqueued = continuation.yield(event) else { return }
                }
                return
            } catch where error is DeviceRunStreamError || error is URLError || (error as? GatewayClientError) == .transport {
                failedGeneration = connectedGeneration
            }
        }
    }

    private static func followSessionUpdates(
        on host: DeviceEndpointHost,
        into continuation: DeviceRunSubscriptions.Continuation
    ) async throws {
        var failedGeneration: Int?
        while !Task.isCancelled {
            let (_, connectedGeneration) = try await host.awaitConnectedOrigin(afterGeneration: failedGeneration)
            do {
                for try await event in try await host.subscribeToSessionUpdates() {
                    guard !Task.isCancelled, case .enqueued = continuation.yield(event) else { return }
                }
                return
            } catch where error is DeviceRunStreamError || error is URLError || (error as? GatewayClientError) == .transport {
                failedGeneration = connectedGeneration
            }
        }
    }

    private static func followGatewayUpdates(
        on host: DeviceEndpointHost,
        into continuation: DeviceRunSubscriptions.Continuation
    ) async throws {
        var failedGeneration: Int?
        var fromLive = false
        while !Task.isCancelled {
            let (_, connectedGeneration) = try await host.awaitConnectedOrigin(afterGeneration: failedGeneration)
            do {
                let subscribeLive = fromLive
                fromLive = false
                for try await event in try await host.subscribeToGatewayUpdates(fromLive: subscribeLive) {
                    guard !Task.isCancelled, case .enqueued = continuation.yield(event) else { return }
                }
                return
            } catch where error is DeviceRunStreamError || error is URLError || (error as? GatewayClientError) == .transport {
                failedGeneration = connectedGeneration
            } catch is GatewayClientError {
                fromLive = true
                let syntheticReload = RunStreamEvent(
                    name: "config.reload", sequence: 0, messageId: nil, delta: nil,
                    offset: nil, status: nil, errorMessage: nil, toolName: nil, stage: nil
                )
                guard !Task.isCancelled, case .enqueued = continuation.yield(syntheticReload) else { return }
                try? await Task.sleep(for: .milliseconds(250))
            }
        }
    }
}
