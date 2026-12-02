import Foundation

extension GatewayServing {
    func fetchChatScheduleState(conversationID: String, limit _: Int) async throws -> ChatScheduleStatePayload {
        ChatScheduleStatePayload(conversationId: conversationID, schedule: nil, draft: nil, runs: [])
    }

    func createChatSchedule(conversationID _: String, input _: CreateChatScheduleInput) async throws -> ChatScheduleMutationPayload {
        throw GatewayClientError.invalidResponse
    }

    func updateChatSchedule(conversationID _: String, scheduleID _: String, patch _: UpdateChatScheduleInput) async throws -> ChatScheduleMutationPayload {
        throw GatewayClientError.invalidResponse
    }

    func deleteChatSchedule(conversationID _: String, scheduleID _: String) async throws -> ChatScheduleDeletePayload {
        throw GatewayClientError.invalidResponse
    }

    func activateChatScheduleDraft(conversationID _: String, scheduleID _: String) async throws -> ChatScheduleMutationPayload {
        throw GatewayClientError.invalidResponse
    }

    func cancelChatScheduleDraft(conversationID _: String, scheduleID _: String) async throws -> ChatScheduleMutationPayload {
        throw GatewayClientError.invalidResponse
    }

    func triggerChatScheduleNow(conversationID _: String, scheduleID _: String) async throws -> ChatScheduleTriggerResult {
        throw GatewayClientError.invalidResponse
    }
}

extension GatewayClient {
    func fetchChatScheduleState(conversationID: String, limit: Int = 25) async throws -> ChatScheduleStatePayload {
        let segment = try pathSegment(conversationID)
        let envelope: GatewayEnvelope<ChatScheduleStatePayload> = try await request(
            path: "/api/sessions/\(segment)/schedules",
            queryItems: [URLQueryItem(name: "limit", value: String(limit))]
        )
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? AppLocalization.resolve("chat_schedule_error_load"))
        }
        return payload
    }

    func createChatSchedule(conversationID: String, input: CreateChatScheduleInput) async throws -> ChatScheduleMutationPayload {
        let segment = try pathSegment(conversationID)
        let body = try encoder.encode(input)
        let envelope: GatewayEnvelope<ChatScheduleMutationPayload> = try await request(
            path: "/api/sessions/\(segment)/schedules",
            method: "POST",
            body: body
        )
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? AppLocalization.resolve("chat_schedule_error_save"))
        }
        return payload
    }

    func updateChatSchedule(
        conversationID: String,
        scheduleID: String,
        patch: UpdateChatScheduleInput
    ) async throws -> ChatScheduleMutationPayload {
        let conversationSegment = try pathSegment(conversationID)
        let scheduleSegment = try pathSegment(scheduleID)
        let body = try encoder.encode(patch)
        let envelope: GatewayEnvelope<ChatScheduleMutationPayload> = try await request(
            path: "/api/sessions/\(conversationSegment)/schedules/\(scheduleSegment)",
            method: "PATCH",
            body: body
        )
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? AppLocalization.resolve("chat_schedule_error_save"))
        }
        return payload
    }

    func deleteChatSchedule(conversationID: String, scheduleID: String) async throws -> ChatScheduleDeletePayload {
        let conversationSegment = try pathSegment(conversationID)
        let scheduleSegment = try pathSegment(scheduleID)
        let envelope: GatewayEnvelope<ChatScheduleDeletePayload> = try await request(
            path: "/api/sessions/\(conversationSegment)/schedules/\(scheduleSegment)",
            method: "DELETE"
        )
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? AppLocalization.resolve("chat_schedule_error_delete"))
        }
        return payload
    }

    func activateChatScheduleDraft(conversationID: String, scheduleID: String) async throws -> ChatScheduleMutationPayload {
        let conversationSegment = try pathSegment(conversationID)
        let scheduleSegment = try pathSegment(scheduleID)
        let envelope: GatewayEnvelope<ChatScheduleMutationPayload> = try await request(
            path: "/api/sessions/\(conversationSegment)/schedules/\(scheduleSegment)/activate",
            method: "POST"
        )
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? AppLocalization.resolve("chat_schedule_error_enable"))
        }
        return payload
    }

    func cancelChatScheduleDraft(conversationID: String, scheduleID: String) async throws -> ChatScheduleMutationPayload {
        let conversationSegment = try pathSegment(conversationID)
        let scheduleSegment = try pathSegment(scheduleID)
        let envelope: GatewayEnvelope<ChatScheduleMutationPayload> = try await request(
            path: "/api/sessions/\(conversationSegment)/schedules/\(scheduleSegment)/cancel-draft",
            method: "POST"
        )
        guard envelope.isSuccessful, let payload = envelope.payload else {
            throw GatewayClientError.server(envelope.error?.message ?? AppLocalization.resolve("chat_schedule_error_cancel"))
        }
        return payload
    }

    func triggerChatScheduleNow(conversationID: String, scheduleID: String) async throws -> ChatScheduleTriggerResult {
        let conversationSegment = try pathSegment(conversationID)
        let scheduleSegment = try pathSegment(scheduleID)
        let url = try makeURL(
            path: "/api/sessions/\(conversationSegment)/schedules/\(scheduleSegment)/trigger",
            queryItems: []
        )
        var urlRequest = URLRequest(url: url)
        urlRequest.httpMethod = "POST"
        urlRequest.setValue("application/json", forHTTPHeaderField: "Accept")
        urlRequest.setValue(Locale.preferredLanguages.first, forHTTPHeaderField: "Accept-Language")
        if !configuration.token.isEmpty {
            urlRequest.setValue("Bearer \(configuration.token)", forHTTPHeaderField: "Authorization")
        }

        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: GatewayPairingService.shared.signedRequest(urlRequest))
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw GatewayClientError.transport
        }
        guard let httpResponse = response as? HTTPURLResponse else {
            throw GatewayClientError.invalidResponse
        }
        return try decodeTriggerResponse(data: data, statusCode: httpResponse.statusCode)
    }

    private func decodeTriggerResponse(data: Data, statusCode: Int) throws -> ChatScheduleTriggerResult {
        if (200 ..< 300).contains(statusCode) || statusCode == 409 {
            let envelope: GatewayEnvelope<ChatScheduleTriggerPayload>
            do {
                envelope = try decoder.decode(GatewayEnvelope<ChatScheduleTriggerPayload>.self, from: data)
            } catch {
                if statusCode == 409 {
                    let errorBody = (try? decoder.decode(GatewayEnvelope<IgnoredResponse>.self, from: data))?.error
                        ?? (try? decoder.decode(GatewayErrorPayload.self, from: data))
                    throw GatewayClientError.http(statusCode: 409, message: errorBody?.message)
                }
                throw GatewayClientError.invalidPayload(error.localizedDescription)
            }
            if let payload = envelope.payload {
                return ChatScheduleTriggerResult(
                    triggered: payload.triggered,
                    run: payload.run,
                    skipReason: payload.skipReason,
                    state: payload.state,
                    errorMessage: envelope.error?.message
                )
            }
            throw GatewayClientError.http(statusCode: statusCode, message: envelope.error?.message)
        }

        let errorBody = (try? decoder.decode(GatewayEnvelope<IgnoredResponse>.self, from: data))?.error
            ?? (try? decoder.decode(GatewayErrorPayload.self, from: data))
        throw GatewayClientError.http(statusCode: statusCode, message: errorBody?.message)
    }
}
