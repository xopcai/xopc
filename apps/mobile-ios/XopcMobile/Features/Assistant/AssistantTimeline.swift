import Foundation

/// SwiftUI needs stable IDs and a random-access index, not a second array of message payloads.
struct VisibleTimeline: RandomAccessCollection {
    struct Row: Identifiable {
        let id: String
        let offset: Int
    }

    private let messages: [TimelineMessage]
    private let prefixCount: Int
    private let visibleSuffix: [Int]
    init(_ messages: [TimelineMessage]) {
        self.messages = messages
        // A pending, silent fragment is usually at the tail. Index only the
        // portion whose visible offsets differ from the stored positions.
        if let hidden = messages.firstIndex(where: { !$0.isVisibleInTimeline }) {
            prefixCount = hidden
            visibleSuffix = ((hidden + 1) ..< messages.count).filter { messages[$0].isVisibleInTimeline }
        } else {
            prefixCount = messages.count
            visibleSuffix = []
        }
    }

    var startIndex: Int {
        0
    }

    var endIndex: Int {
        prefixCount + visibleSuffix.count
    }

    func message(at index: Int) -> TimelineMessage {
        messages[index < prefixCount ? index : visibleSuffix[index - prefixCount]]
    }

    subscript(index: Int) -> Row {
        Row(id: message(at: index).scrollID, offset: index)
    }
}

extension AssistantState {
    func projectHistory(_ history: ConversationHistory) async -> [TimelineMessage] {
        let previous = messages
        return await Task.detached(priority: .userInitiated) {
            Self.timeline(from: history.session.messages, previous: previous)
        }.value
    }

    var selectedAgent: AgentSummary? {
        agents.first { $0.id == selectedAgentID }
    }

    var isRunActive: Bool {
        isSending || runID != nil
    }

    nonisolated static func browserActivityMessageID(in messages: [TimelineMessage], runID: String?) -> String? {
        guard let runID, !runID.isEmpty else { return nil }
        let anchor = messages.last { $0.role == "assistant" && $0.turnId == runID && $0.isVisibleInTimeline }
            ?? messages.last { $0.role == "user" && $0.turnId == runID }
        return anchor?.scrollID
    }

    // swiftlint:disable:next function_body_length
    nonisolated static func timeline(from messages: [WireMessage], previous: [TimelineMessage] = []) -> [TimelineMessage] {
        let retained = Dictionary(previous.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
        var toolCountsByTurnID: [String: Int] = [:]
        for message in messages where message.role == "assistant" {
            let count = toolCallCount(in: message)
            if count > 0, let turnId = message.turnId, !turnId.isEmpty {
                toolCountsByTurnID[turnId, default: 0] += count
            }
        }
        let projected = messages.enumerated().compactMap { index, message -> TimelineMessage? in
            guard message.display != false, message.metadata?.hiddenFromClient != true else { return nil }
            let text = (message.role == "assistant" ? message.answerText : message.content.text)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            var seenMedia = Set<String>()
            let attachments = ((message.media ?? []) + (message.attachments ?? [])
                + (message.metadata?.turnOutcome?.deliverables.compactMap(\.attachment) ?? []))
                .filter { seenMedia.insert($0.id).inserted }
            let references = message.metadata?.sourceContexts?.compactMap { source -> ContextReference? in
                guard let kind = ContextReferenceKind(rawValue: source.kind) else { return nil }
                let title = source.title?.trimmingCharacters(in: .whitespacesAndNewlines)
                return ContextReference(
                    kind: kind,
                    sourceId: source.sourceId,
                    expectedVersion: source.version,
                    title: (title?.isEmpty == false ? title : nil) ?? source.sourceId
                )
            } ?? []
            let details = message.details
            let resultLinks = message.metadata?.turnOutcome?.deliverables.compactMap(\.link) ?? []
            let unavailableOutputs = message.metadata?.turnOutcome?.deliverables
                .filter { $0.availability != "available" }.map(\.title) ?? []
            let receipts = taskReceipts(from: message.deliveries)
            var resultKeys = Set<String>()
            let productResults = (message.deliveries ?? []).flatMap { delivery -> [HistoryProductReference] in
                guard let table = delivery.presentation, table.kind == "table", table.query?.isEmpty == false else { return [] }
                return table.items ?? []
            }.filter { product in
                ["session", "project", "task", "note"].contains(product.kind)
                    && product.capabilities?.contains("open") == true && resultKeys.insert(product.resultKey).inserted
            }
            let scheduleProposals = (message.deliveries ?? []).compactMap { delivery -> ChatScheduleProposalPresentation? in
                guard let presentation = delivery.presentation,
                      presentation.kind == "chat_schedule_proposal"
                else { return nil }
                return presentation.chatScheduleProposal
            }
            let surfaces = mergedA2uiSurfaces(from: message.deliveries)
            let chatPreviews = latestChatPreviews(from: message.deliveries)
            let mcpApps = mergedMcpAppSurfaces(from: message.deliveries)
            let voiceCallSummary = message.metadata?.voiceCallSummary
            guard !text.isEmpty || !attachments.isEmpty || !references.isEmpty || !receipts.isEmpty || !productResults.isEmpty
                || !scheduleProposals.isEmpty || !surfaces.isEmpty || !chatPreviews.isEmpty || !mcpApps.isEmpty
                || !resultLinks.isEmpty || !unavailableOutputs.isEmpty || voiceCallSummary != nil
                || message.generatedMediaIds?.isEmpty == false,
                message.role == "user" || message.role == "assistant"
            else {
                return nil
            }
            let id = message.id ?? message.messageId ?? "\(message.role)-\(index)"
            let old = retained[id]
            let parts = old?.text == text && old?.markdownParts.isEmpty == false ? old?.markdownParts ?? [] :
                MarkdownPart.project(MarkdownBlock.parse(text), previous: old?.markdownParts ?? [])
            let stepCount: Int = if message.role == "assistant" {
                max(
                    message.turnId.flatMap { toolCountsByTurnID[$0] } ?? toolCallCount(in: message),
                    old?.executionStepCount ?? 0
                )
            } else {
                0
            }
            return TimelineMessage(
                id: id,
                role: message.role,
                text: text,
                isPending: false,
                executionStepCount: stepCount,
                turnId: message.turnId,
                markdownParts: parts,
                details: details,
                attachments: attachments,
                references: references,
                resultLinks: resultLinks,
                unavailableOutputs: unavailableOutputs,
                memoryReceipts: message.role == "assistant" ? message.memoryReceipts : [],
                taskReceipts: receipts,
                productResults: productResults,
                scheduleProposals: scheduleProposals,
                a2uiSurfaces: surfaces,
                chatPreviews: chatPreviews,
                mcpAppSurfaces: mcpApps,
                generatedMediaIds: message.generatedMediaIds ?? [],
                agentReaction: message.role == "user" ? message.agentReaction : nil,
                transcriptEntryId: message.transcriptEntryId,
                replyTo: message.metadata?.replyTo,
                voiceCallSummary: voiceCallSummary,
                clientMessageID: message.role == "user" ? message.metadata?.clientMessageId : nil,
                timestampMs: message.timestamp?.milliseconds ?? old?.timestampMs
            )
        }
        var deduped: [TimelineMessage] = []
        deduped.reserveCapacity(projected.count)
        var indexByID: [String: Int] = [:]
        var indexByScrollID: [String: Int] = [:]
        for item in projected {
            if let existing = indexByID[item.id] ?? indexByScrollID[item.scrollID] {
                deduped[existing] = item
                indexByID[item.id] = existing
                indexByScrollID[item.scrollID] = existing
            } else {
                let position = deduped.count
                deduped.append(item)
                indexByID[item.id] = position
                indexByScrollID[item.scrollID] = position
            }
        }
        return deduped
    }

    private nonisolated static func toolCallCount(in message: WireMessage) -> Int {
        let direct = message.toolCalls?.count ?? 0
        if direct > 0 {
            return direct
        }
        let body: MessageContent = if case let .blocks(blocks)? = message.rawContent, !blocks.isEmpty {
            .blocks(blocks)
        } else {
            message.content
        }
        guard case let .blocks(blocks) = body else { return 0 }
        return blocks.filter { ["toolCall", "tool_use", "tool_call"].contains($0.type) }.count
    }

    private nonisolated static func taskReceipts(from deliveries: [HistoryProductDelivery]?) -> [HistoryTaskReceipt] {
        (deliveries ?? []).compactMap { delivery -> HistoryTaskReceipt? in
            guard let product = delivery.primary, product.kind == "task" else { return nil }
            return HistoryTaskReceipt(id: product.id, title: product.title, operation: delivery.operation,
                                      canOpen: product.capabilities?.contains("open") == true)
        }
    }

    private nonisolated static func mergedA2uiSurfaces(from deliveries: [HistoryProductDelivery]?) -> [ChatA2uiSurface] {
        var ordered: [ChatA2uiSurface] = []
        var indexByID: [String: Int] = [:]
        for surface in (deliveries ?? []).compactMap({ $0.presentation?.a2uiSurface }) {
            if let existing = indexByID[surface.id] {
                ordered[existing] = ordered[existing].merging(surface)
            } else {
                indexByID[surface.id] = ordered.count
                ordered.append(surface)
            }
        }
        return ordered
    }

    private nonisolated static func latestChatPreviews(from deliveries: [HistoryProductDelivery]?) -> [ChatPreviewSurface] {
        var ordered: [ChatPreviewSurface] = []
        var indexByID: [String: Int] = [:]
        for preview in (deliveries ?? []).compactMap({ $0.presentation?.chatPreview }) {
            if let existing = indexByID[preview.id] {
                ordered[existing] = preview
            } else {
                indexByID[preview.id] = ordered.count
                ordered.append(preview)
            }
        }
        return ordered
    }

    private nonisolated static func mergedMcpAppSurfaces(from deliveries: [HistoryProductDelivery]?) -> [ChatMcpAppSurface] {
        var ordered: [ChatMcpAppSurface] = []
        var indexByID: [String: Int] = [:]
        for app in (deliveries ?? []).compactMap({ $0.presentation?.mcpAppSurface }) {
            if let existing = indexByID[app.id] {
                ordered[existing] = ordered[existing].merging(app)
            } else {
                indexByID[app.id] = ordered.count
                ordered.append(app)
            }
        }
        return ordered
    }

    static func payloadSummary(attachments: [MessageAttachment], references: [ContextReference]) -> String {
        var parts: [String] = []
        if !attachments.isEmpty {
            parts.append(AppLocalization.resolve("\(attachments.count) 个附件"))
        }
        if !references.isEmpty {
            parts.append(AppLocalization.resolve("\(references.count) 个引用"))
        }
        return AppLocalization.resolve("已发送 ") + parts.joined(separator: AppLocalization.resolve("、"))
    }
}
