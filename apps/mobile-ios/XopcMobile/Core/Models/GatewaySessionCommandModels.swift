import Foundation

struct SessionCommandResult: Decodable, Sendable {
    let receipt: InputReceipt
    let session: CommandSession
    let inputState: InputState
}

struct InputReceipt: Decodable, Sendable {
    let conversationId: String
    let clientMessageId: String
    let transcriptId: String
    let lifecycle: String?

    init(conversationId: String, clientMessageId: String, transcriptId: String, lifecycle: String? = nil) {
        self.conversationId = conversationId
        self.clientMessageId = clientMessageId
        self.transcriptId = transcriptId
        self.lifecycle = lifecycle
    }
}

struct CommandSession: Decodable, Sendable {
    let key: String
    let transcriptId: String?
}
