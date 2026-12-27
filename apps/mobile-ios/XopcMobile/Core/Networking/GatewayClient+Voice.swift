import Foundation

private struct VoiceTranscription: Decodable {
    let text: String
}

private struct RealtimeVoiceCancellation: Encodable {
    let sessionId: String
    let ticket: String
}

private struct RealtimeVoiceAcknowledgement: Decodable {
    let ok: Bool
}

extension GatewayClient {
    func materializeVoiceConversation(_ conversation: ConversationSelection, commandID: String) async throws -> ConversationSelection {
        guard conversation.isDraft else { return conversation }
        let catalog = try await fetchModels(agentID: conversation.agentId)
        guard let model = conversation.model ?? catalog.defaultId ?? catalog.models.first?.id else {
            throw GatewayClientError.server("当前助手没有可用模型")
        }
        let thinking = conversation.thinkingLevel
            ?? catalog.models.first(where: { $0.id == model })?.thinking?.initialValue
            ?? "off"
        let command = MaterializeVoiceCommand(
            commandId: commandID,
            creation: .init(
                agentId: conversation.agentId,
                projectId: conversation.projectId,
                execution: conversation.executionMode.map { ExecutionCommand(mode: $0, baseRef: nil) },
                temporary: false, model: model, thinkingLevel: thinking, agentSetupLanguage: conversation.agentSetupLanguage
            )
        )
        let envelope: GatewayEnvelope<SessionCommandResult> = try await request(
            path: "/api/sessions/\(conversation.id)/materialize",
            method: "POST", body: encoder.encode(command)
        )
        guard envelope.isSuccessful, let result = envelope.payload,
              result.receipt.conversationId == conversation.id,
              result.receipt.lifecycle == "ready"
        else {
            throw GatewayClientError.server(envelope.error?.message ?? "语音会话尚未准备好，请重试")
        }
        return conversation.materialized(transcriptId: result.receipt.transcriptId)
    }

    func transcribeVoice(_ audio: RecordedAudio, language: String?) async throws -> String {
        let boundary = "xopc-\(UUID().uuidString)"
        var body = Data()
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"audio\"; filename=\"recording.wav\"\r\nContent-Type: \(audio.mimeType)\r\n\r\n".utf8))
        body.append(audio.data)
        body.append(Data("\r\n".utf8))
        if let language, !language.isEmpty {
            body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"language\"\r\n\r\n\(language)\r\n".utf8))
        }
        body.append(Data("--\(boundary)--\r\n".utf8))

        var request = try URLRequest(url: makeURL(path: "/api/voice/transcriptions", queryItems: []))
        request.httpMethod = "POST"
        request.httpBody = body
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if !configuration.token.isEmpty {
            request.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: GatewayPairingService.shared.signedRequest(request))
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw GatewayClientError.transport
        }
        guard let httpResponse = response as? HTTPURLResponse else {
            throw GatewayClientError.invalidResponse
        }
        let envelope = try decoder.decode(GatewayEnvelope<VoiceTranscription>.self, from: data)
        guard (200 ..< 300).contains(httpResponse.statusCode) else {
            throw GatewayClientError.http(statusCode: httpResponse.statusCode, message: envelope.error?.message)
        }
        guard envelope.isSuccessful, let text = envelope.payload?.text.trimmingCharacters(in: .whitespacesAndNewlines),
              !text.isEmpty
        else {
            throw GatewayClientError.server(envelope.error?.message ?? "没有识别出文字，请重试或发送语音")
        }
        return text
    }

    func createRealtimeVoiceSession(
        conversationID: String,
        hardwareAec: Bool = true,
        preferQuicOpus: Bool = false
    ) async throws -> RealtimeVoiceSession {
        let language = Locale.current.language.languageCode?.identifier == "zh" ? "zh" : "en"
        let v4Request = RealtimeVoiceSessionRequest.v4(
            conversationId: conversationID,
            language: language,
            hardwareAec: hardwareAec,
            preferQuicOpus: preferQuicOpus
        )
        return try await postRealtimeVoiceSession(v4Request)
    }

    private func postRealtimeVoiceSession(_ sessionRequest: RealtimeVoiceSessionRequest) async throws -> RealtimeVoiceSession {
        let body = try encoder.encode(sessionRequest)
        let result: VoicePayload<RealtimeVoiceSession> = try await request(
            path: "/api/voice/realtime/sessions",
            queryItems: [URLQueryItem(name: "include", value: "timingMetrics")],
            method: "POST", body: body,
            mapHTTPError: { status, error in
                guard let code = error?.code else { return nil }
                if status == 409, code == "SESSION_CONFLICT" {
                    return .voiceSessionConflict(message: error?.message)
                }
                if ["VOICE_DISABLED", "PROVIDER_UNAVAILABLE", "SESSION_PREPARING", "SESSION_CONFLICT"].contains(code) {
                    return .voiceError(code: code, message: error?.message)
                }
                return nil
            }
        )
        guard result.payload.supportsVoiceMedia else { throw GatewayClientError.invalidResponse }
        return result.payload
    }

    func cancelRealtimeVoiceSession(_ session: RealtimeVoiceSession) async throws {
        let body = try encoder.encode(RealtimeVoiceCancellation(sessionId: session.sessionId, ticket: session.ticket))
        let result: RealtimeVoiceAcknowledgement = try await request(
            path: "/api/voice/realtime/sessions/cancel", method: "POST", body: body, timeout: 3
        )
        guard result.ok else { throw GatewayClientError.invalidResponse }
    }

    func respondToRealtimeVoiceClarification(id: String, command: ClarificationResponseCommand) async throws {
        let body = try encoder.encode(command)
        let result: RealtimeVoiceAcknowledgement = try await request(
            path: "/api/clarifications/\(id)/responses", method: "POST", body: body
        )
        guard result.ok else { throw GatewayClientError.invalidResponse }
    }
}
