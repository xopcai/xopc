import Foundation
import OrderedJSON

struct RealtimeServerFrame: Decodable {
    let kind: String
    let payload: RealtimeServerPayload

    var runEvent: RunStreamEvent? {
        guard kind == "realtime.event", let name = payload.event, let sequence = payload.seq else { return nil }
        let body = payload.data?.payload
        let sessionUnread: SessionUnreadEvent? = if name == "session.unread.updated", let eventData = payload.data,
                                                    let domain = eventData.domain, let reason = eventData.reason
        {
            SessionUnreadEvent(
                conversationId: eventData.conversationId ?? "",
                domain: domain,
                transcriptId: eventData.transcriptId ?? "",
                lastSeq: eventData.lastSeq ?? 0,
                unreadCount: eventData.unreadCount ?? 0,
                totalDomainUnread: eventData.totalDomainUnread ?? 0,
                unreadConversationCount: eventData.unreadConversationCount ?? 0,
                preview: eventData.preview,
                reason: reason
            )
        } else {
            nil
        }
        return RunStreamEvent(
            name: name, sequence: sequence, messageId: body?.messageId, delta: body?.delta,
            offset: body?.offset, status: body?.status ?? payload.data?.status, errorMessage: body?.errorMessageText,
            toolName: body?.toolName, stage: body?.stage, presentation: body?.presentation,
            conversationId: payload.data?.conversationId ?? payload.data?.key, sessionUnread: sessionUnread,
            toolCallId: body?.toolCallId, toolActivity: body?.activity, liveStatus: body?.liveStatus, textSurface: body?.textSurface,
            a2uiSurfaces: body?.a2uiSurfaces ?? [],
            chatPreviews: body?.chatPreviews ?? [],
            mcpAppSurfaces: body?.mcpAppSurfaces ?? [],
            userMessage: body?.userMessage,
            transcriptEntryId: body?.transcriptEntryId?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty,
            section: payload.data?.section,
            sessionName: payload.data?.name,
            browserInputForm: payload.browserInputForm,
            browserTakeover: payload.browserTakeover
        )
    }
}

struct RealtimeServerPayload: Decodable {
    let topic: String?
    let seq: Int?
    let event: String?
    let message: String?
    let data: RealtimeRunEnvelope?
    let browserInputForm: BrowserInputFormView?
    let browserTakeover: BrowserTakeoverView?

    private enum CodingKeys: String, CodingKey {
        case topic
        case seq
        case event
        case message
        case data
    }

    private struct NestedPayload<T: Decodable>: Decodable {
        let payload: T?
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        topic = try container.decodeIfPresent(String.self, forKey: .topic)
        seq = try container.decodeIfPresent(Int.self, forKey: .seq)
        event = try container.decodeIfPresent(String.self, forKey: .event)
        message = try container.decodeIfPresent(String.self, forKey: .message)
        if event == "browser_input_form" {
            browserInputForm = (try? container.decodeIfPresent(BrowserInputFormView.self, forKey: .data))
                ?? (try? container.decodeIfPresent(NestedPayload<BrowserInputFormView>.self, forKey: .data))?.payload
            browserTakeover = nil
            data = try? container.decodeIfPresent(RealtimeRunEnvelope.self, forKey: .data)
        } else if event == "browser_takeover" {
            browserInputForm = nil
            browserTakeover = (try? container.decodeIfPresent(BrowserTakeoverView.self, forKey: .data))
                ?? (try? container.decodeIfPresent(NestedPayload<BrowserTakeoverView>.self, forKey: .data))?.payload
            data = try? container.decodeIfPresent(RealtimeRunEnvelope.self, forKey: .data)
        } else {
            browserInputForm = nil
            browserTakeover = nil
            data = try container.decodeIfPresent(RealtimeRunEnvelope.self, forKey: .data)
        }
    }
}

struct RealtimeRunEnvelope: Decodable {
    let type: String?
    let payload: RealtimeRunPayload?
    let conversationId: String?
    let key: String?
    let name: String?
    let domain: String?
    let transcriptId: String?
    let lastSeq: Int?
    let unreadCount: Int?
    let totalDomainUnread: Int?
    let unreadConversationCount: Int?
    let preview: ConversationUnreadPreview?
    let reason: String?
    let status: String?
    let section: String?
}

enum RealtimeRunMessageField: Decodable {
    case text(String)
    case user(RealtimeUserMessagePayload)
    case unknown

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if let raw = try? container.decode(String.self) {
            self = .text(raw)
        } else if let payload = try? container.decode(RealtimeUserMessagePayload.self) {
            self = .user(payload)
        } else {
            self = .unknown
        }
    }
}

struct RealtimeUserMessagePayload: Decodable {
    struct Metadata: Decodable {
        let steered: Bool?
        let clientMessageId: String?
        let replyTo: MessageReplyTo?
    }

    struct ContentBlock: Decodable {
        let type: String?
        let text: String?
    }

    enum Content: Decodable {
        case text(String)
        case blocks([ContentBlock])
        case empty

        init(from decoder: Decoder) throws {
            let container = try decoder.singleValueContainer()
            if let raw = try? container.decode(String.self) {
                self = .text(raw)
            } else if let blocks = try? container.decode([ContentBlock].self) {
                self = .blocks(blocks)
            } else {
                self = .empty
            }
        }
    }

    let role: String?
    let content: Content?
    let attachments: [HistoryAttachment]?
    let media: [HistoryAttachment]?
    let transcriptEntryId: String?
    let metadata: Metadata?
    let timestamp: Double?

    var asRunStreamUserMessage: RunStreamUserMessage {
        let text: String = switch content {
        case let .text(raw):
            raw
        case let .blocks(blocks):
            blocks.compactMap { $0.type == "text" ? $0.text : nil }.joined(separator: "\n")
        case .empty, nil:
            ""
        }
        var seenMedia = Set<String>()
        let mergedAttachments = ((media ?? []) + (attachments ?? []))
            .filter { attachment in
                let hasSource = attachment.uri?.isEmpty == false
                    || attachment.fileId?.isEmpty == false
                    || attachment.workspaceRelativePath?.isEmpty == false
                return hasSource && seenMedia.insert(attachment.id).inserted
            }
        return RunStreamUserMessage(
            clientMessageId: metadata?.clientMessageId,
            text: text,
            timestampMs: timestamp.map { Int64($0) },
            steered: metadata?.steered == true,
            attachments: mergedAttachments,
            transcriptEntryId: transcriptEntryId?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty,
            replyTo: metadata?.replyTo
        )
    }
}

struct RealtimeRunPayload: Decodable {
    let messageId: String?
    let transcriptEntryId: String?
    let delta: String?
    let offset: Int?
    let status: String?
    let message: RealtimeRunMessageField?
    let toolName: String?
    let stage: String?
    let presentation: String?
    let toolCallId: String?
    let activity: RunToolActivity?
    let liveStatus: RunLiveExecutionStatus?
    let textSurface: String?
    let deliveries: [HistoryProductDelivery]?
    let kind: String?
    let surfaceId: String?
    let title: String?
    let preferredDisplayMode: String?
    let fallbackMarkdown: String?
    let revision: Int?
    let operation: String?
    let closeReason: String?
    let lastSubmission: ChatA2uiSubmissionReceipt?
    let messagesV1: [JSONValue]?
    let messagesV09: [JSONValue]?

    var errorMessageText: String? {
        if case let .text(text) = message {
            return text
        }
        return nil
    }

    var userMessage: RunStreamUserMessage? {
        if case let .user(payload) = message {
            return payload.asRunStreamUserMessage
        }
        return nil
    }

    var a2uiSurfaces: [ChatA2uiSurface] {
        if kind == "a2ui_surface", let surfaceId, let revision, revision > 0 {
            let surface = ChatA2uiSurface(
                surfaceId: surfaceId,
                title: title,
                preferredDisplayMode: preferredDisplayMode,
                fallbackMarkdown: fallbackMarkdown,
                messagesV1: operation == "close" ? nil : messagesV1,
                messagesV09: operation == "close" ? nil : messagesV09,
                revision: revision,
                status: operation == "close" ? "closed" : status,
                closeReason: closeReason,
                lastSubmission: lastSubmission
            )
            return surface.hasValidID ? [surface] : []
        }
        return (deliveries ?? []).compactMap { $0.presentation?.a2uiSurface }
    }

    var chatPreviews: [ChatPreviewSurface] {
        (deliveries ?? []).compactMap { $0.presentation?.chatPreview }
    }

    var mcpAppSurfaces: [ChatMcpAppSurface] {
        (deliveries ?? []).compactMap { $0.presentation?.mcpAppSurface }
    }
}

private extension String {
    var nilIfEmpty: String? {
        isEmpty ? nil : self
    }
}
