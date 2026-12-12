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
            offset: body?.offset, status: body?.status ?? payload.data?.status, errorMessage: body?.message,
            toolName: body?.toolName, stage: body?.stage, presentation: body?.presentation,
            conversationId: payload.data?.conversationId, sessionUnread: sessionUnread,
            toolCallId: body?.toolCallId, toolActivity: body?.activity, liveStatus: body?.liveStatus, textSurface: body?.textSurface,
            a2uiSurfaces: body?.a2uiSurfaces ?? []
        )
    }
}

struct RealtimeServerPayload: Decodable {
    let topic: String?
    let seq: Int?
    let event: String?
    let message: String?
    let data: RealtimeRunEnvelope?
}

struct RealtimeRunEnvelope: Decodable {
    let type: String?
    let payload: RealtimeRunPayload?
    let conversationId: String?
    let domain: String?
    let transcriptId: String?
    let lastSeq: Int?
    let unreadCount: Int?
    let totalDomainUnread: Int?
    let unreadConversationCount: Int?
    let preview: ConversationUnreadPreview?
    let reason: String?
    let status: String?
}

struct RealtimeRunPayload: Decodable {
    let messageId: String?
    let delta: String?
    let offset: Int?
    let status: String?
    let message: String?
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
    let revision: Int?
    let operation: String?
    let messagesV1: [JSONValue]?
    let messagesV09: [JSONValue]?

    var a2uiSurfaces: [ChatA2uiSurface] {
        if kind == "a2ui_surface", let surfaceId, let revision, revision > 0 {
            let surface = ChatA2uiSurface(
                surfaceId: surfaceId, messagesV1: operation == "open" ? messagesV1 : nil,
                messagesV09: operation == "open" ? messagesV09 : nil,
                revision: revision, status: operation == "close" ? "closed" : status
            )
            return surface.hasValidID ? [surface] : []
        }
        return (deliveries ?? []).compactMap { $0.presentation?.a2uiSurface }
    }
}
