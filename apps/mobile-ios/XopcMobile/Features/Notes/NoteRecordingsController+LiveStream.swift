import Foundation

extension NoteRecordingCaptureController {
    func handleLivePCMFrame(_ pcm: Data, audioOffsetMs: Double, generation currentGen: Int) {
        guard currentGen == generation, isRecording, !isPaused, !liveDisabledByServer else { return }
        // Enqueue into a bounded FIFO ring buffer and drain serially on a single Task to guarantee
        // strict chronological frame order and bounded memory under slow networks.
        liveBufferedFrames.append((audioOffsetMs: audioOffsetMs, pcm: pcm))
        liveBufferedBytes += pcm.count
        while liveBufferedBytes > Self.maxBufferedLiveBytes, liveBufferedFrames.count > 1 {
            let dropped = liveBufferedFrames.removeFirst()
            liveBufferedBytes -= dropped.pcm.count
        }
        drainLiveSendQueue(generation: currentGen)
    }

    func drainLiveSendQueue(generation currentGen: Int) {
        guard liveSendTask == nil,
              liveStreamingActive,
              let socket = liveSocket,
              !liveBufferedFrames.isEmpty
        else { return }
        liveSendTask = Task { [weak self] in
            defer { self?.liveSendTask = nil }
            while !Task.isCancelled {
                guard let self,
                      currentGen == generation,
                      liveStreamingActive,
                      liveSocket === socket,
                      !liveBufferedFrames.isEmpty
                else { return }
                let item = liveBufferedFrames.removeFirst()
                liveBufferedBytes = max(0, liveBufferedBytes - item.pcm.count)
                let frame = NoteRecordingLiveFrameCodec.encodePCM16Frame(
                    audioOffsetMs: item.audioOffsetMs,
                    pcm16: item.pcm
                )
                do {
                    try await socket.send(.data(frame))
                } catch {
                    liveBufferedFrames.insert(item, at: 0)
                    liveBufferedBytes += item.pcm.count
                    handleLiveSocketFailure(socket: socket, generation: currentGen)
                    return
                }
            }
        }
    }

    func startLiveStreaming(
        configuration: GatewayConfiguration,
        noteID: String,
        recordingID: String,
        language: String?,
        generation currentGen: Int
    ) {
        teardownSocketOnly()
        liveReceiveTask = Task { [weak self] in
            guard let self else { return }
            do {
                let client = GatewayClient(configuration: configuration)
                let ticket = try await client.issueNoteRecordingStreamTicket(
                    noteID: noteID,
                    recordingID: recordingID,
                    language: language
                )
                guard !Task.isCancelled, currentGen == generation, activeRecording?.id == recordingID else { return }
                guard ticket.capabilities.streaming else {
                    liveDisabledByServer = true
                    liveStreamingActive = false
                    liveReconnecting = false
                    return
                }
                let request = try await client.makeNoteRecordingLiveWebSocketRequest(ticket: ticket)
                let socket = client.session.webSocketTask(with: request)
                liveSocket = socket
                socket.resume()

                let nextSequence = (liveSegments.map(\.sequence).max() ?? -1) + 1
                var startPayload: [String: Any] = [
                    "type": "session.start",
                    "tracks": ["mix"],
                    "nextSequence": nextSequence,
                    "resumeFromAudioMs": Int64(max(0, lastConfirmedAudioMs))
                ]
                if let language, !language.isEmpty {
                    startPayload["language"] = language
                }
                let startData = try JSONSerialization.data(withJSONObject: startPayload)
                if let startText = String(data: startData, encoding: .utf8) {
                    try await socket.send(.string(startText))
                }

                startLiveHeartbeat(socket: socket, generation: currentGen)

                while !Task.isCancelled, liveSocket === socket, currentGen == generation {
                    let message = try await socket.receive()
                    if case let .string(text) = message {
                        handleLiveServerMessage(text, socket: socket, generation: currentGen)
                    }
                }
            } catch {
                handleLiveSocketFailure(socket: liveSocket, generation: currentGen)
            }
            resumeCommitWaiterIfNeeded()
        }
    }

    private func startLiveHeartbeat(socket: URLSessionWebSocketTask, generation currentGen: Int) {
        liveHeartbeatTask?.cancel()
        liveHeartbeatTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(5))
                guard let self, currentGen == generation, liveSocket === socket else { return }
                let timestampMs = Int64(Date().timeIntervalSince1970 * 1000)
                do {
                    try await socket.send(.string("{\"type\":\"ping\",\"ts\":\(timestampMs)}"))
                } catch {
                    handleLiveSocketFailure(socket: socket, generation: currentGen)
                    return
                }
            }
        }
    }

    private func handleLiveServerMessage(_ text: String, socket: URLSessionWebSocketTask, generation currentGen: Int) {
        guard let data = text.data(using: .utf8),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = json["type"] as? String
        else { return }
        switch type {
        case "ready":
            handleLiveReadyEvent(generation: currentGen)
        case "pong":
            if let confirmed = json["confirmedAudioMs"] as? Double, confirmed.isFinite {
                lastConfirmedAudioMs = max(lastConfirmedAudioMs, confirmed)
            }
        case "transcript.interim":
            if let interim = json["text"] as? String {
                liveInterimText = interim
            }
        case "transcript.final":
            liveInterimText = ""
            applyFinalTranscriptSegment(json["segment"])
        case "session.committed":
            resumeCommitWaiterIfNeeded()
        case "degraded":
            liveInterrupted = true
            handleLiveSocketFailure(socket: socket, generation: currentGen)
        default:
            break
        }
    }

    private func handleLiveReadyEvent(generation currentGen: Int) {
        liveStreamingActive = true
        liveReconnecting = false
        liveReconnectAttempt = 0
        if isPaused {
            sendControlPayload("{\"type\":\"stream.pause\"}")
        } else {
            drainLiveSendQueue(generation: currentGen)
        }
    }

    private func applyFinalTranscriptSegment(_ rawSegment: Any?) {
        guard let segObj = rawSegment,
              let segData = try? JSONSerialization.data(withJSONObject: segObj),
              let segment = try? JSONDecoder().decode(NoteRecordingSegment.self, from: segData)
        else { return }
        lastConfirmedAudioMs = max(lastConfirmedAudioMs, Double(segment.endedAtMs))
        if let idx = liveSegments.firstIndex(where: { $0.sequence == segment.sequence }) {
            liveSegments[idx] = segment
        } else {
            liveSegments.append(segment)
            liveSegments.sort { $0.sequence < $1.sequence }
        }
    }

    func handleLiveSocketFailure(socket: URLSessionWebSocketTask?, generation currentGen: Int) {
        guard currentGen == generation else { return }
        if let socket, let current = liveSocket, current !== socket {
            return
        }
        teardownSocketOnly()
        liveStreamingActive = false
        guard isRecording, !isFinishing, !liveDisabledByServer else {
            liveReconnecting = false
            return
        }
        liveInterrupted = true
        scheduleLiveReconnect(generation: currentGen)
    }

    private func scheduleLiveReconnect(generation currentGen: Int) {
        guard liveReconnectTask == nil,
              let config = activeConfiguration,
              let noteID = activeNoteID,
              let recordingID = activeRecording?.id
        else { return }
        let language = activeLanguage
        liveReconnectAttempt += 1
        let delaySeconds = min(15.0, pow(2.0, Double(min(liveReconnectAttempt - 1, 4))))
        liveReconnecting = true
        liveReconnectTask = Task { [weak self] in
            defer { self?.liveReconnectTask = nil }
            try? await Task.sleep(for: .seconds(delaySeconds))
            guard !Task.isCancelled, let self,
                  currentGen == generation,
                  isRecording, !isFinishing, !liveDisabledByServer
            else { return }
            startLiveStreaming(
                configuration: config,
                noteID: noteID,
                recordingID: recordingID,
                language: language,
                generation: currentGen
            )
        }
    }

    func sendControlPayload(_ payload: String) {
        guard let socket = liveSocket, liveStreamingActive else { return }
        Task {
            try? await socket.send(.string(payload))
        }
    }

    func commitAndCloseLiveStream() async {
        liveReconnectTask?.cancel()
        liveReconnectTask = nil
        liveReconnecting = false
        guard let socket = liveSocket, liveStreamingActive else {
            teardownLiveStream()
            return
        }
        try? await socket.send(.string("{\"type\":\"session.commit\"}"))
        await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
            liveCommittedContinuation = continuation
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .milliseconds(1500))
                self?.resumeCommitWaiterIfNeeded()
            }
        }
        teardownLiveStream()
    }

    func resumeCommitWaiterIfNeeded() {
        liveCommittedContinuation?.resume()
        liveCommittedContinuation = nil
    }

    func teardownSocketOnly() {
        liveSendTask?.cancel()
        liveSendTask = nil
        liveHeartbeatTask?.cancel()
        liveHeartbeatTask = nil
        liveReceiveTask?.cancel()
        liveReceiveTask = nil
        liveSocket?.cancel(with: .normalClosure, reason: nil)
        liveSocket = nil
    }

    func teardownLiveStream() {
        resumeCommitWaiterIfNeeded()
        liveReconnectTask?.cancel()
        liveReconnectTask = nil
        teardownSocketOnly()
        liveStreamingActive = false
        liveReconnecting = false
        liveBufferedFrames.removeAll()
        liveBufferedBytes = 0
    }
}
