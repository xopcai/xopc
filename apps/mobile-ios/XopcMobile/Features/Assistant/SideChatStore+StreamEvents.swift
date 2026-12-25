import Foundation

extension SideChatStore {
    func applyStreamEvent(
        _ event: RunStreamEvent,
        runID: String,
        sideChatID: String,
        using configuration: GatewayConfiguration
    ) {
        if !(sheetPresented && openID == sideChatID) {
            unreadIDs.insert(sideChatID)
        }
        updateProgress(for: sideChatID, runID: runID, event: event)
        if event.name != "assistant_delta" {
            flushStream(for: sideChatID)
        }
        applyRichSurfaces(from: event, runID: runID, sideChatID: sideChatID)
        dispatchStreamEvent(event, runID: runID, sideChatID: sideChatID, using: configuration)
    }

    private func updateProgress(for sideChatID: String, runID: String, event: RunStreamEvent) {
        var progress = runProgress(for: sideChatID)
        progress.begin(runID)
        progress.apply(event)
        if event.isTerminal {
            progress.status = event.name == "error" ? "error" : event.status ?? "success"
        }
        runProgressByID[sideChatID] = progress
    }

    private func dispatchStreamEvent(
        _ event: RunStreamEvent,
        runID: String,
        sideChatID: String,
        using configuration: GatewayConfiguration
    ) {
        switch event.name {
        case "user_message":
            if let userMsg = event.userMessage {
                applyStreamUserMessage(userMsg, runID: runID, sideChatID: sideChatID, sequence: event.sequence)
            }
        case "assistant_delta":
            applyAssistantDelta(event, runID: runID, sideChatID: sideChatID)
        case "assistant_message_end":
            applyMessageEnd(event, runID: runID, sideChatID: sideChatID)
        case "clarify_request":
            Task { await refreshDetail(sideChatID, using: configuration) }
        case "error":
            if let message = event.errorMessage, !message.isEmpty {
                errorByID[sideChatID] = message
            }
        case "run_end":
            mutateItem(sideChatID) {
                $0.status = "idle"
                $0.runId = nil
                $0.clarification = nil
            }
            if let buffer = streamBuffersByID[sideChatID] {
                rowsByID[sideChatID] = buffer.finish(rowsByID[sideChatID] ?? [])
            }
        default:
            break
        }
    }

    private func applyAssistantDelta(_ event: RunStreamEvent, runID: String, sideChatID: String) {
        let progress = runProgress(for: sideChatID)
        let isConversationSurface = event.textSurface == "conversation" || progress.textSurface == "conversation"
        var current = rowsByID[sideChatID] ?? []
        if isConversationSurface, let deltaID = event.messageId, !deltaID.isEmpty,
           current.last?.id != deltaID || current.last?.conversationSurface != true
        {
            let lastUserIndex = current.lastIndex(where: { $0.role == "user" }) ?? -1
            current = current.enumerated().compactMap { index, msg in
                if index > lastUserIndex,
                   msg.role == "assistant", msg.turnId == runID,
                   msg.conversationSurface, !msg.answerConfirmed, msg.id != deltaID
                {
                    return nil
                }
                return msg
            }
            rowsByID[sideChatID] = current
        }
        let buffer = streamBuffer(for: sideChatID)
        let result = buffer.append(event, runID: runID, visible: current, conversationSurface: isConversationSurface)
        if result == "first" {
            flushStream(for: sideChatID)
        } else if result == "accepted", streamCommitsByID[sideChatID] == nil {
            streamCommitsByID[sideChatID] = Task { [weak self] in
                do { try await Task.sleep(for: .milliseconds(32)) } catch { return }
                self?.flushStream(for: sideChatID)
            }
        }
    }

    private func applyMessageEnd(_ event: RunStreamEvent, runID: String, sideChatID: String) {
        let id = event.messageId ?? runID
        let buffer = streamBuffer(for: sideChatID)
        var current = rowsByID[sideChatID] ?? []
        if event.presentation == "narration" {
            if let index = current.firstIndex(where: { $0.id == id }) {
                let narration = current[index]
                if narration.conversationSurface {
                    current[index].isPending = false
                    rowsByID[sideChatID] = current
                    buffer.closeNarration(id)
                    return
                }
                var progress = runProgress(for: sideChatID)
                progress.record(id: id, text: narration.text)
                runProgressByID[sideChatID] = progress
            }
            buffer.closeNarration(id)
            current.removeAll { $0.id == id }
            rowsByID[sideChatID] = current
        } else if event.presentation == "answer", let index = current.firstIndex(where: { $0.id == id }) {
            let alreadyStreamingLive = current[index].conversationSurface && current[index].isVisibleInTimeline
            current[index].answerConfirmed = true
            current[index].revealAnswer = !alreadyStreamingLive
            current[index].executionStepCount = max(
                current[index].executionStepCount,
                runProgress(for: sideChatID).completedToolCount
            )
            if let entryID = event.transcriptEntryId {
                current[index].transcriptEntryId = entryID
            }
            rowsByID[sideChatID] = current
        }
    }

    private func applyStreamUserMessage(
        _ message: RunStreamUserMessage,
        runID: String,
        sideChatID: String,
        sequence: Int
    ) {
        var current = rowsByID[sideChatID] ?? []
        for index in current.indices where current[index].role == "assistant" && current[index].turnId == runID && !current[index].text.isEmpty {
            current[index].answerConfirmed = true
            current[index].isPending = false
        }
        let cid = message.clientMessageId
        if let cid, !cid.isEmpty,
           let idx = current.firstIndex(where: { $0.id == cid || $0.clientMessageID == cid })
        {
            if !message.attachments.isEmpty, current[idx].attachments.isEmpty {
                current[idx].attachments = message.attachments
            }
            rowsByID[sideChatID] = current
            return
        }
        let text = message.text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty || !message.attachments.isEmpty else {
            rowsByID[sideChatID] = current
            return
        }
        let rowID = cid ?? "sc-steer-\(sequence)"
        let timestampMs = max(
            message.timestampMs ?? Int64(Date().timeIntervalSince1970 * 1000),
            current.compactMap(\.timestampMs).max() ?? 0
        )
        current.append(TimelineMessage(
            id: rowID,
            role: "user",
            text: text,
            isPending: false,
            turnId: runID,
            attachments: message.attachments,
            transcriptEntryId: message.transcriptEntryId,
            clientMessageID: cid,
            timestampMs: timestampMs
        ))
        rowsByID[sideChatID] = current
    }

    private func applyRichSurfaces(from event: RunStreamEvent, runID: String, sideChatID: String) {
        guard !event.a2uiSurfaces.isEmpty || !event.chatPreviews.isEmpty || !event.mcpAppSurfaces.isEmpty else { return }
        var current = rowsByID[sideChatID] ?? []
        for surface in event.a2uiSurfaces {
            if let index = current.firstIndex(where: { $0.a2uiSurfaces.contains { $0.id == surface.id } }) {
                current[index].a2uiSurfaces = current[index].a2uiSurfaces.map {
                    $0.id == surface.id ? $0.merging(surface) : $0
                }
            } else if surface.canOpen {
                current.append(TimelineMessage(
                    id: "a2ui:\(surface.id)", role: "assistant", text: "", isPending: false,
                    turnId: runID, a2uiSurfaces: [surface]
                ))
            }
        }
        for preview in event.chatPreviews {
            if let index = current.firstIndex(where: { $0.chatPreviews.contains { $0.id == preview.id } }) {
                current[index].chatPreviews = current[index].chatPreviews.map {
                    $0.id == preview.id ? preview : $0
                }
            } else {
                current.append(TimelineMessage(
                    id: "preview:\(preview.uniqueKey)", role: "assistant", text: "", isPending: false,
                    turnId: runID, chatPreviews: [preview]
                ))
            }
        }
        for app in event.mcpAppSurfaces {
            if let index = current.firstIndex(where: { $0.mcpAppSurfaces.contains { $0.id == app.id } }) {
                current[index].mcpAppSurfaces = current[index].mcpAppSurfaces.map {
                    $0.id == app.id ? $0.merging(app) : $0
                }
            } else {
                current.append(TimelineMessage(
                    id: "mcp-app:\(app.id)", role: "assistant", text: "", isPending: false,
                    turnId: runID, mcpAppSurfaces: [app]
                ))
            }
        }
        rowsByID[sideChatID] = current
    }
}
