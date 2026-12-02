import Foundation

struct ChatScheduleSaveRequest: Sendable {
    let existingSchedule: ChatSchedule?
    let draftID: String?
    let mode: ChatScheduleMode
    let prompt: String
    let watchPrompt: String?
    let watcherAgentID: String?
    let watcherModel: String?
    let rule: ChatScheduleRule
    let stopCondition: String?
    let maxRuns: Int?
    let maxConsecutiveFailures: Int
    let expiresInHours: Double?
}

extension AssistantState {
    func clearChatScheduleFeedback() {
        chatScheduleNotice = nil
        chatScheduleError = nil
    }

    func refreshChatSchedule(
        for conversation: ConversationSelection,
        using gateway: any GatewayServing
    ) async {
        guard !conversation.isDraft, isCurrentConversation(conversation.id) else {
            chatScheduleState = nil
            return
        }
        let generation = chatScheduleGeneration
        do {
            let state = try await gateway.fetchChatScheduleState(conversationID: conversation.id, limit: 25)
            guard isCurrentConversation(conversation.id),
                  generation == chatScheduleGeneration,
                  !Task.isCancelled
            else { return }
            chatScheduleState = state
        } catch is CancellationError {
            return
        } catch {
            // Keep existing schedule snapshot on transient refresh failure.
        }
    }

    @discardableResult
    func activateChatScheduleDraft(
        scheduleID: String,
        in conversationID: String,
        using gateway: any GatewayServing,
        locale: Locale
    ) async -> Bool {
        guard !chatScheduleBusy else { return false }
        let generation = chatScheduleGeneration
        chatScheduleBusy = true
        chatScheduleError = nil
        defer {
            if generation == chatScheduleGeneration {
                chatScheduleBusy = false
            }
        }
        do {
            let result = try await gateway.activateChatScheduleDraft(conversationID: conversationID, scheduleID: scheduleID)
            guard generation == chatScheduleGeneration, isCurrentConversation(conversationID) else { return true }
            chatScheduleState = result.state
            chatScheduleNotice = AppLocalization.string("chat_schedule_notice_enabled", locale: locale)
            return true
        } catch is CancellationError {
            return false
        } catch {
            guard generation == chatScheduleGeneration, isCurrentConversation(conversationID) else { return false }
            chatScheduleError = error.localizedDescription
            return false
        }
    }

    @discardableResult
    func cancelChatScheduleDraft(
        scheduleID: String,
        in conversationID: String,
        using gateway: any GatewayServing
    ) async -> Bool {
        guard !chatScheduleBusy else { return false }
        let generation = chatScheduleGeneration
        chatScheduleBusy = true
        chatScheduleError = nil
        defer {
            if generation == chatScheduleGeneration {
                chatScheduleBusy = false
            }
        }
        do {
            let result = try await gateway.cancelChatScheduleDraft(conversationID: conversationID, scheduleID: scheduleID)
            guard generation == chatScheduleGeneration, isCurrentConversation(conversationID) else { return true }
            chatScheduleState = result.state
            chatScheduleNotice = nil
            return true
        } catch is CancellationError {
            return false
        } catch {
            guard generation == chatScheduleGeneration, isCurrentConversation(conversationID) else { return false }
            chatScheduleError = error.localizedDescription
            return false
        }
    }

    @discardableResult
    func triggerChatScheduleNow(
        scheduleID: String,
        in conversationID: String,
        using gateway: any GatewayServing,
        locale: Locale
    ) async -> ChatScheduleTriggerResult? {
        guard !chatScheduleBusy else { return nil }
        let generation = chatScheduleGeneration
        chatScheduleBusy = true
        chatScheduleError = nil
        defer {
            if generation == chatScheduleGeneration {
                chatScheduleBusy = false
            }
        }
        do {
            let result = try await gateway.triggerChatScheduleNow(conversationID: conversationID, scheduleID: scheduleID)
            guard generation == chatScheduleGeneration, isCurrentConversation(conversationID) else { return result }
            chatScheduleState = result.state
            if !result.triggered {
                let reason = ChatScheduleFormatting.skipReason(result.skipReason, locale: locale)
                chatScheduleNotice = String(
                    format: AppLocalization.string("chat_schedule_notice_skipped", locale: locale),
                    locale: locale,
                    reason
                )
            } else if result.run.decision == .noop {
                if let summary = result.run.watcherSummary?.trimmingCharacters(in: .whitespacesAndNewlines), !summary.isEmpty {
                    chatScheduleNotice = String(
                        format: AppLocalization.string("chat_schedule_notice_noop_detail", locale: locale),
                        locale: locale,
                        summary
                    )
                } else {
                    chatScheduleNotice = AppLocalization.string("chat_schedule_notice_noop", locale: locale)
                }
            } else {
                chatScheduleNotice = AppLocalization.string("chat_schedule_notice_triggered", locale: locale)
            }
            return result
        } catch is CancellationError {
            return nil
        } catch {
            guard generation == chatScheduleGeneration, isCurrentConversation(conversationID) else { return nil }
            chatScheduleError = error.localizedDescription
            return nil
        }
    }

    @discardableResult
    func toggleChatSchedulePause(
        schedule: ChatSchedule,
        in conversationID: String,
        using gateway: any GatewayServing
    ) async -> Bool {
        guard !chatScheduleBusy else { return false }
        let generation = chatScheduleGeneration
        chatScheduleBusy = true
        chatScheduleError = nil
        defer {
            if generation == chatScheduleGeneration {
                chatScheduleBusy = false
            }
        }
        let nextStatus: ChatScheduleStatus = schedule.status == .active ? .paused : .active
        let patch = UpdateChatScheduleInput(status: nextStatus)
        do {
            let result = try await gateway.updateChatSchedule(
                conversationID: conversationID,
                scheduleID: schedule.id,
                patch: patch
            )
            guard generation == chatScheduleGeneration, isCurrentConversation(conversationID) else { return true }
            chatScheduleState = result.state
            chatScheduleNotice = nil
            return true
        } catch is CancellationError {
            return false
        } catch {
            guard generation == chatScheduleGeneration, isCurrentConversation(conversationID) else { return false }
            chatScheduleError = error.localizedDescription
            return false
        }
    }

    @discardableResult
    func saveChatSchedule(
        _ request: ChatScheduleSaveRequest,
        in conversationID: String,
        using gateway: any GatewayServing,
        locale: Locale
    ) async -> Bool {
        guard !chatScheduleBusy else { return false }
        let generation = chatScheduleGeneration
        chatScheduleBusy = true
        chatScheduleError = nil
        defer {
            if generation == chatScheduleGeneration {
                chatScheduleBusy = false
            }
        }
        do {
            let updatedState: ChatScheduleStatePayload
            if let draftID = request.draftID {
                let patch = makeUpdatePatch(from: request, status: nil)
                _ = try await gateway.updateChatSchedule(conversationID: conversationID, scheduleID: draftID, patch: patch)
                let activated = try await gateway.activateChatScheduleDraft(conversationID: conversationID, scheduleID: draftID)
                updatedState = activated.state
            } else if let existing = request.existingSchedule {
                let reactivateStatus: ChatScheduleStatus? = existing.status.isTerminal ? .active : nil
                let patch = makeUpdatePatch(from: request, status: reactivateStatus)
                let saved = try await gateway.updateChatSchedule(conversationID: conversationID, scheduleID: existing.id, patch: patch)
                updatedState = saved.state
            } else {
                let input = CreateChatScheduleInput(
                    mode: request.mode,
                    prompt: request.prompt.trimmingCharacters(in: .whitespacesAndNewlines),
                    watchPrompt: request.mode == .watch ? nonEmpty(request.watchPrompt) : nil,
                    watcherAgentId: request.mode == .watch ? nonEmpty(request.watcherAgentID) : nil,
                    watcherModel: request.mode == .watch ? nonEmpty(request.watcherModel) : nil,
                    schedule: request.rule,
                    stopCondition: nonEmpty(request.stopCondition),
                    maxRuns: request.maxRuns,
                    maxConsecutiveFailures: request.maxConsecutiveFailures,
                    expiresInHours: request.expiresInHours
                )
                let created = try await gateway.createChatSchedule(conversationID: conversationID, input: input)
                updatedState = created.state
            }
            guard generation == chatScheduleGeneration, isCurrentConversation(conversationID) else { return true }
            chatScheduleState = updatedState
            chatScheduleNotice = AppLocalization.string("chat_schedule_notice_saved", locale: locale)
            return true
        } catch is CancellationError {
            return false
        } catch {
            guard generation == chatScheduleGeneration, isCurrentConversation(conversationID) else { return false }
            chatScheduleError = error.localizedDescription
            return false
        }
    }

    @discardableResult
    func deleteChatSchedule(
        scheduleID: String,
        in conversationID: String,
        using gateway: any GatewayServing
    ) async -> Bool {
        guard !chatScheduleBusy else { return false }
        let generation = chatScheduleGeneration
        chatScheduleBusy = true
        chatScheduleError = nil
        defer {
            if generation == chatScheduleGeneration {
                chatScheduleBusy = false
            }
        }
        do {
            let result = try await gateway.deleteChatSchedule(conversationID: conversationID, scheduleID: scheduleID)
            guard generation == chatScheduleGeneration, isCurrentConversation(conversationID) else { return true }
            chatScheduleState = result.state
            chatScheduleNotice = nil
            return true
        } catch is CancellationError {
            return false
        } catch {
            guard generation == chatScheduleGeneration, isCurrentConversation(conversationID) else { return false }
            chatScheduleError = error.localizedDescription
            return false
        }
    }

    private func nonEmpty(_ value: String?) -> String? {
        let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed?.isEmpty == false ? trimmed : nil
    }

    private func makeUpdatePatch(
        from request: ChatScheduleSaveRequest,
        status: ChatScheduleStatus?
    ) -> UpdateChatScheduleInput {
        let effectiveWatch = request.mode == .watch ? nonEmpty(request.watchPrompt) : nil
        let effectiveAgent = request.mode == .watch ? nonEmpty(request.watcherAgentID) : nil
        let effectiveModel = request.mode == .watch ? nonEmpty(request.watcherModel) : nil
        let effectiveStop = nonEmpty(request.stopCondition)
        return UpdateChatScheduleInput(
            mode: request.mode,
            prompt: request.prompt.trimmingCharacters(in: .whitespacesAndNewlines),
            watchPrompt: effectiveWatch.map(ChatScheduleNullablePatch.value) ?? .clear,
            watcherAgentId: effectiveAgent.map(ChatScheduleNullablePatch.value) ?? .clear,
            watcherModel: effectiveModel.map(ChatScheduleNullablePatch.value) ?? .clear,
            schedule: request.rule,
            stopCondition: effectiveStop.map(ChatScheduleNullablePatch.value) ?? .clear,
            status: status,
            maxRuns: request.maxRuns.map(ChatScheduleNullablePatch.value) ?? .clear,
            maxConsecutiveFailures: request.maxConsecutiveFailures,
            expiresInHours: request.expiresInHours.map(ChatScheduleNullablePatch.value) ?? .unchanged
        )
    }
}
