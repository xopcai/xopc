import Foundation

struct ProjectTaskMutation: Encodable {
    let idempotencyKey: String
    let title: String
    var body: String?
    let projectId: String?
    var priority: String?
    var dueAt: Int64?
    let contract: Contract
    let activation: Activation

    struct Contract: Encodable {
        let objective: String
        let expectedOutputs: [String] = []
        let constraints: [String] = []
        let outputDestinations: [String] = []
    }

    struct Activation: Encodable {
        let mode: String
    }
}

struct ProjectTaskCreationEnvelope: Decodable {
    let ok: Bool
    let task: TaskRecord?
}
