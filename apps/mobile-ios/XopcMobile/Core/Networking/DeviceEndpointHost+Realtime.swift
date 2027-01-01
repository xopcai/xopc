import Foundation

extension DeviceEndpointHost {
    func send(_ kind: String, _ payload: [String: Any]) async throws {
        guard let socket else { throw GatewayClientError.transport }
        try await send(kind, payload, on: socket)
    }

    func send(_ kind: String, _ payload: [String: Any], on targetSocket: URLSessionWebSocketTask) async throws {
        if kind.hasPrefix("tool.") || kind.hasPrefix("provider.") {
            try await send(
                "endpoint.message",
                ["protocolVersion": 3, "messageId": UUID().uuidString, "type": kind, "sentAt": Self.now(), "payload": payload],
                on: targetSocket
            )
            return
        }
        let data = try Self.json(["protocolVersion": 2, "messageId": UUID().uuidString.lowercased(), "sentAt": Self.now(), "kind": kind, "payload": payload])
        guard let text = String(data: data, encoding: .utf8) else { throw GatewayClientError.invalidResponse }
        try await targetSocket.send(.string(text))
    }

    func receive(_ socket: URLSessionWebSocketTask) async throws -> (frame: [String: Any], data: Data) {
        let data = try await socket.receiveFrameData()
        guard let frame = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              frame["protocolVersion"] as? Int == 2,
              data.count <= 256 * 1024 || frame["kind"] as? String == "realtime.event"
        else {
            throw GatewayClientError.invalidResponse
        }
        return (frame, data)
    }

    func subscribeToRun(_ runID: String, after sequence: Int) async throws -> AsyncThrowingStream<RunStreamEvent, Error> {
        _ = try await origin()
        try Task.checkCancellation()
        guard let socket else { throw DeviceRunStreamError.disconnected }
        let topic = "run:\(runID)"
        let (stream, continuation) = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        let id = UUID()
        continuation.onTermination = { [weak self] _ in
            Task { await self?.removeRunSubscription(topic, id: id) }
        }
        let cursor = runSubscriptions.add(topic, id: id, after: sequence, continuation: continuation)
        publishSubscriptionState()
        do {
            try await send("realtime.subscribe", ["subscriptions": [["topic": topic, "afterSeq": cursor, "view": "compact"]]])
            return stream
        } catch {
            _ = runSubscriptions.remove(topic, id: id)
            publishSubscriptionState()
            if Task.isCancelled || retired {
                continuation.finish()
                throw CancellationError()
            }
            if self.socket === socket {
                teardownLiveSocket(error: error, failedProbe: false, closeCode: nil, errorCode: nil)
            }
            throw DeviceRunStreamError.disconnected
        }
    }

    func subscribeToRunStream(_ runID: String, after sequence: Int) async throws -> RunSubscriptionHandle {
        _ = try await origin()
        try Task.checkCancellation()
        guard let socket else { throw DeviceRunStreamError.disconnected }
        let topic = "run:\(runID)"
        let (stream, continuation) = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        let id = UUID()
        continuation.onTermination = { [weak self] _ in
            Task { await self?.removeRunSubscription(topic, id: id) }
        }
        let registration = runSubscriptions.addObserver(
            topic, id: id, after: sequence, manualCommit: true, hasCachedData: sequence > 0, continuation: continuation
        )
        publishSubscriptionState()
        do {
            try await send("realtime.subscribe", ["subscriptions": [["topic": topic, "afterSeq": registration.afterSeq, "view": "compact"]]])
            return RunSubscriptionHandle(id: id, ownerGeneration: registration.ownerGeneration, stream: stream)
        } catch {
            _ = runSubscriptions.remove(topic, id: id)
            publishSubscriptionState()
            if Task.isCancelled || retired {
                continuation.finish()
                throw CancellationError()
            }
            if self.socket === socket {
                teardownLiveSocket(error: error, failedProbe: false, closeCode: nil, errorCode: nil)
            }
            throw DeviceRunStreamError.disconnected
        }
    }

    @discardableResult
    func commitRunCursor(topic: String, id: UUID, ownerGeneration: Int, sequence: Int) -> Bool {
        let committed = runSubscriptions.commitCursor(topic, id: id, ownerGeneration: ownerGeneration, sequence: sequence)
        if committed {
            publishSubscriptionState()
        }
        return committed
    }

    func subscribeToTaskResults(conversationID: String) async throws -> AsyncThrowingStream<RunStreamEvent, Error> {
        try await subscribeToSharedTopic("sessions", conversationID: conversationID)
    }

    func subscribeToBrowserInteractions(conversationID: String) async throws -> AsyncThrowingStream<RunStreamEvent, Error> {
        try await subscribeToSharedTopic("session:\(conversationID)", conversationID: nil, fromLive: true)
    }

    func subscribeToSessionUpdates() async throws -> AsyncThrowingStream<RunStreamEvent, Error> {
        try await subscribeToSharedTopic("sessions", conversationID: nil)
    }

    func subscribeToGatewayUpdates(fromLive: Bool = false) async throws -> AsyncThrowingStream<RunStreamEvent, Error> {
        try await subscribeToSharedTopic("gateway", conversationID: nil, fromLive: fromLive)
    }

    private func subscribeToSharedTopic(
        _ topic: String,
        conversationID: String?,
        fromLive: Bool = false
    ) async throws -> AsyncThrowingStream<RunStreamEvent, Error> {
        _ = try await origin()
        try Task.checkCancellation()
        guard let socket else { throw DeviceRunStreamError.disconnected }
        let (stream, continuation) = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        let id = UUID()
        continuation.onTermination = { [weak self] _ in
            Task { await self?.removeRunSubscription(topic, id: id) }
        }
        let cursor = fromLive ? 0 : runSubscriptions.topicCursor(for: topic)
        _ = runSubscriptions.add(topic, id: id, after: cursor, conversationID: conversationID, continuation: continuation)
        publishSubscriptionState()
        var subscription: [String: Any] = ["topic": topic, "view": "compact"]
        if !fromLive {
            subscription["afterSeq"] = cursor
        }
        do {
            try await send("realtime.subscribe", ["subscriptions": [subscription]])
            return stream
        } catch {
            _ = runSubscriptions.remove(topic, id: id)
            publishSubscriptionState()
            if Task.isCancelled || retired {
                continuation.finish()
                throw CancellationError()
            }
            if self.socket === socket {
                teardownLiveSocket(error: error, failedProbe: false, closeCode: nil, errorCode: nil)
            }
            throw DeviceRunStreamError.disconnected
        }
    }

    private func removeRunSubscription(_ topic: String, id: UUID) async {
        let removedLast = runSubscriptions.remove(topic, id: id)
        publishSubscriptionState()
        defer { flushPendingRouteMigrationIfIdle() }
        guard removedLast, let socket else { return }
        do { try await send("realtime.unsubscribe", ["topics": [topic]]) } catch {
            if self.socket === socket {
                teardownLiveSocket(error: error, failedProbe: false, closeCode: nil, errorCode: nil)
            }
        }
    }

    func handleFrame(_ frame: [String: Any], socket: URLSessionWebSocketTask) async throws -> (keepRunning: Bool, errorCode: String?) {
        if frame["kind"] as? String == "realtime.error" {
            let code = (frame["payload"] as? [String: Any])?["code"] as? String
            if ConnectionFailureClassification.classify(error: nil, closeCode: nil, errorCode: code).blockedReason != nil {
                return (false, code)
            }
            // Topic-scoped realtime errors (FORBIDDEN_TOPIC, TOO_MANY_SUBSCRIPTIONS) stay isolated to the topic.
            return (true, nil)
        }
        guard frame["kind"] as? String == "endpoint.message",
              let inner = frame["payload"] as? [String: Any],
              let request = inner["payload"] as? [String: Any]
        else { return (true, nil) }
        guard inner["protocolVersion"] as? Int == 3 else { return (false, nil) }
        let messageType = inner["type"] as? String
        if messageType == "provider.catalog.ack" {
            return try await (acceptProviderCatalog(request, socket: socket), nil)
        }
        try await handleEndpointInvocation(type: messageType, request: request)
        return (true, nil)
    }

    private func handleEndpointInvocation(type: String?, request: [String: Any]) async throws {
        guard let id = request["invocationId"] as? String else { return }
        if type == "tool.invoke" {
            guard invocations[id] == nil else { return }
            let requestData = try Self.json(request)
            invocations[id] = Task { [weak self] in
                guard let self else { return }
                do { try await invoke(requestData) } catch {}
                await completedInvocation(id)
            }
        } else if type == "tool.cancel" {
            invocations.removeValue(forKey: id)?.cancel()
        }
    }

    private func acceptProviderCatalog(_ request: [String: Any], socket: URLSessionWebSocketTask) async throws -> Bool {
        guard self.socket === socket else { return false }
        setAppProviderAccepted(request["revision"] as? Int == 1 && request["accepted"] as? Bool == true)
        try await publishAppProviderState(socket)
        return true
    }

    private func completedInvocation(_ id: String) {
        invocations.removeValue(forKey: id)
        flushPendingRouteMigrationIfIdle()
    }

    func waitForNextPong() async throws {
        try Task.checkCancellation()
        let id = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                pongWaiters[id] = continuation
            }
        } onCancel: {
            Task { await self.cancelPongWaiter(id) }
        }
    }

    private func cancelPongWaiter(_ id: UUID) {
        pongWaiters.removeValue(forKey: id)?.resume(throwing: CancellationError())
    }

    func resumePongWaiters() {
        let waiters = pongWaiters
        pongWaiters.removeAll()
        for waiter in waiters.values {
            waiter.resume(returning: ())
        }
    }

    func failPongWaiters(with error: Error) {
        let waiters = pongWaiters
        pongWaiters.removeAll()
        for waiter in waiters.values {
            waiter.resume(throwing: error)
        }
    }

    func checkHostHealth() async -> Bool {
        // HTTP /api/health failures belong to the health check and must never tear down a live WebSocket.
        struct HealthStatus: Decodable { let ok: Bool? }
        do {
            let _: HealthStatus = try await client.request(path: "/api/health", timeout: 4)
            return true
        } catch {
            return false
        }
    }

    func browserPreviewFrames() -> AsyncStream<BrowserPreviewFrameMessage> {
        let (stream, continuation) = AsyncStream<BrowserPreviewFrameMessage>.makeStream(bufferingPolicy: .bufferingNewest(64))
        guard !retired else { continuation.finish(); return stream }
        let id = UUID()
        browserPreviewObservers[id] = continuation
        continuation.onTermination = { [weak self] _ in
            Task { await self?.removeBrowserPreviewObserver(id) }
        }
        return stream
    }

    func browserLiveUpdates() -> AsyncStream<BrowserLiveUpdatedEvent> {
        let (stream, continuation) = AsyncStream<BrowserLiveUpdatedEvent>.makeStream(bufferingPolicy: .bufferingNewest(32))
        guard !retired else { continuation.finish(); return stream }
        let id = UUID()
        browserLiveObservers[id] = continuation
        continuation.onTermination = { [weak self] _ in
            Task { await self?.removeBrowserLiveObserver(id) }
        }
        return stream
    }

    private func removeBrowserPreviewObserver(_ id: UUID) {
        browserPreviewObservers.removeValue(forKey: id)
    }

    private func removeBrowserLiveObserver(_ id: UUID) {
        browserLiveObservers.removeValue(forKey: id)
    }

    func dispatchBrowserLiveFrame(_ frame: [String: Any], data: Data) {
        let kind = frame["kind"] as? String
        if kind == "browser.preview", let preview = BrowserPreviewFrameMessage.decode(fromFrameData: data) {
            for observer in browserPreviewObservers.values {
                observer.yield(preview)
            }
            return
        }
        if kind == "realtime.event", let liveEvent = BrowserLiveUpdatedEvent.decode(fromFrameData: data) {
            for observer in browserLiveObservers.values {
                observer.yield(liveEvent)
            }
        }
    }

    nonisolated func sendBrowserPreview(_ payload: [String: Any]) async throws {
        let payloadData = try JSONSerialization.data(withJSONObject: payload, options: [])
        try await sendBrowserPreviewPayloadData(payloadData)
    }

    func sendBrowserPreviewPayloadData(_ payloadData: Data) async throws {
        guard let payload = try JSONSerialization.jsonObject(with: payloadData) as? [String: Any] else {
            throw GatewayClientError.invalidResponse
        }
        try await send("browser.preview", payload)
    }
}
