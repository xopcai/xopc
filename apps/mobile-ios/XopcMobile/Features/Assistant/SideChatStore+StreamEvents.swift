import Foundation

extension SideChatStore {
    func applyStreamEvent(_ event: RunStreamEvent, sideChatID: String, using configuration: GatewayConfiguration) {
        if !(sheetPresented && openID == sideChatID) {
            unreadIDs.insert(sideChatID)
        }
        switch event.name {
        case "user_message":
            if let userMsg = event.userMessage {
                applyStreamUserMessage(userMsg, sideChatID: sideChatID, sequence: event.sequence)
            }
        case "assistant_delta":
            if let delta = event.delta {
                liveTextByID[sideChatID, default: ""] += delta
            }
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
            liveTextByID.removeValue(forKey: sideChatID)
        default:
            break
        }
    }

    private func applyStreamUserMessage(_ message: RunStreamUserMessage, sideChatID: String, sequence: Int) {
        freezeLiveAssistantText(for: sideChatID)
        let cid = message.clientMessageId
        if let cid, !cid.isEmpty,
           rowsByID[sideChatID]?.contains(where: { $0.id == cid }) == true
        {
            return
        }
        let text = message.text.trimmingCharacters(in: .whitespacesAndNewlines)
        let fallbackText = text.isEmpty
            ? message.attachments.compactMap { $0.name?.trimmingCharacters(in: .whitespacesAndNewlines) }
                .filter { !$0.isEmpty }
                .joined(separator: "\n")
            : text
        guard !fallbackText.isEmpty else { return }
        let rowID = cid ?? "sc-steer-\(sequence)"
        rowsByID[sideChatID, default: []].append(
            SideChatMessageRow(id: rowID, role: "user", text: fallbackText, timestamp: .now)
        )
    }
}
