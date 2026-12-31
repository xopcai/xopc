import Foundation

extension AssistantState {
    func observeTaskResults(in conversation: ConversationSelection, using gateway: any GatewayServing) async {
        var delay = 1
        while !Task.isCancelled {
            var subscribed = false
            do {
                await refreshTaskResults(in: conversation, using: gateway)
                await refreshSecretRequests(for: conversation, using: gateway)
                await refreshBrowserInteractions(for: conversation, using: gateway)
                await refreshChatSchedule(for: conversation, using: gateway)
                for try await event in gateway.streamTaskResults(conversationID: conversation.id) {
                    delay = 1
                    if event.name == "realtime.subscribed" {
                        subscribed = true
                    }
                    await handleTaskResultEvent(event.name, in: conversation, using: gateway)
                }
            } catch is CancellationError { return }
            catch { /* Recover durable history on reconnect. */ }
            if subscribed {
                invalidateNextTurnSuggestion()
            }
            do { try await Task.sleep(for: .seconds(delay)) }
            catch { return }
            delay = min(delay * 2, 30)
        }
    }

    private func handleTaskResultEvent(
        _ name: String,
        in conversation: ConversationSelection,
        using gateway: any GatewayServing
    ) async {
        switch name {
        case "realtime.subscribed":
            invalidateNextTurnSuggestion()
            await refreshSecretRequests(for: conversation, using: gateway)
            await refreshBrowserInteractions(for: conversation, using: gateway)
            await refreshChatSchedule(for: conversation, using: gateway)
        case "session.next-turn-suggestion.changed":
            invalidateNextTurnSuggestion()
            if activePendingSecretRequest != nil {
                await refreshSecretRequests(for: conversation, using: gateway)
            }
            if hasActiveBrowserInteraction {
                await refreshBrowserInteractions(for: conversation, using: gateway)
            }
        case "session.schedule.updated":
            await refreshChatSchedule(for: conversation, using: gateway)
        case "run.started", "run.completed":
            // A turn submitted by another client has no local send receipt to start its subscription.
            guard isCurrentConversation(conversation.id), !isSending, runID == nil else { return }
            if name == "run.started" {
                await synchronizeAfterConnection(conversation, using: gateway)
            } else {
                await refreshUnreadHistory(conversation, using: gateway)
                await refreshBrowserInteractions(for: conversation, using: gateway)
            }
        default:
            await refreshTaskResults(in: conversation, using: gateway)
            await refreshSecretRequests(for: conversation, using: gateway)
            await refreshBrowserInteractions(for: conversation, using: gateway)
        }
    }

    func observeBrowserInteractions(in conversation: ConversationSelection, using gateway: any GatewayServing) async {
        var delay = 1
        while !Task.isCancelled {
            do {
                await refreshBrowserInteractions(for: conversation, using: gateway)
                for try await event in gateway.streamBrowserInteractions(conversationID: conversation.id) {
                    delay = 1
                    if event.name == "realtime.subscribed" {
                        await refreshBrowserInteractions(for: conversation, using: gateway)
                    } else {
                        await applyBrowserInteraction(event, for: conversation, using: gateway)
                    }
                }
            } catch is CancellationError { return }
            catch { /* Reconnect and re-hydrate persisted browser interactions. */ }
            do { try await Task.sleep(for: .seconds(delay)) }
            catch { return }
            delay = min(delay * 2, 30)
        }
    }

    func applyBrowserInteraction(_ event: RunStreamEvent, for conversation: ConversationSelection, using gateway: any GatewayServing) async {
        switch event.name {
        case "browser_input_form":
            if let form = event.browserInputForm {
                upsertBrowserInputForm(form)
                syncBrowserInteractionPolling(for: conversation, using: gateway)
            } else {
                await refreshBrowserInteractions(for: conversation, using: gateway)
            }
        case "browser_takeover":
            if let takeover = event.browserTakeover {
                upsertBrowserTakeover(takeover)
                syncBrowserInteractionPolling(for: conversation, using: gateway)
            } else {
                await refreshBrowserInteractions(for: conversation, using: gateway)
            }
        default:
            break
        }
    }
}
