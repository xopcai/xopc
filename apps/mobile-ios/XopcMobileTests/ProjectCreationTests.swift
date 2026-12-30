import Foundation
import Testing
@testable import XopcMobile

struct ProjectCreationTests {
    @Test func projectCreationPayloadsKeepTheirProjectAssociation() throws {
        let note = try JSONSerialization.jsonObject(with: JSONEncoder().encode(NoteMutation(
            title: "计划", markdown: "正文", kind: "thought", platform: "ios", projectId: "project-1"
        ))) as? [String: Any]
        #expect(note?["projectId"] as? String == "project-1")

        let task = ProjectTaskMutation(
            idempotencyKey: "request-1", title: "完成迁移", projectId: "project-1",
            contract: .init(objective: "完成迁移"), activation: .init(mode: "capture")
        )
        let body = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(task)) as? [String: Any])
        #expect(body["projectId"] as? String == "project-1")
        #expect(body["idempotencyKey"] as? String == "request-1")
        let contract = try #require(body["contract"] as? [String: Any])
        #expect(contract["objective"] as? String == "完成迁移")
        #expect(contract["acceptanceCriteria"] == nil)
        #expect(contract["acceptancePolicy"] == nil)
        let activation = try #require(body["activation"] as? [String: Any])
        #expect(activation["mode"] as? String == "capture")
        #expect(activation["phase"] == nil)
    }

    @Test func taskUpdateCarriesRevisionAndEditableFields() throws {
        let data = try JSONEncoder().encode(TaskUpdateMutation(
            expectedVersion: 7, title: "新标题", body: "新说明", priority: "high"
        ))
        let body = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(body["expectedVersion"] as? Int == 7)
        #expect(body["title"] as? String == "新标题")
        #expect(body["body"] as? String == "新说明")
        #expect(body["priority"] as? String == "high")
    }

    @Test func taskEditsExplicitlyClearProjectAndDateAndRetainScheduledMetadata() throws {
        let cleared = TaskUpdateMutation(expectedVersion: 7, title: "Title", body: "Body", priority: "critical",
                                         projectId: nil, dueAt: nil)
        let body = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(cleared)) as? [String: Any])
        #expect(body["projectId"] is NSNull)
        #expect(body["dueAt"] is NSNull)
        let kept = TaskUpdateMutation(expectedVersion: 8, title: "Title", body: "Body", priority: "low",
                                      projectId: "project", dueAt: 12345)
        let scheduled = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(kept)) as? [String: Any])
        #expect(scheduled["dueAt"] as? Int64 == 12345)
        #expect(scheduled["projectId"] as? String == "project")
    }

    @Test func lifecycleCommandsSupportMinimalSixStateTransitions() throws {
        let start = try TaskCommandMutation.Command.make(type: "start", agentID: " research ")
        #expect(start.executor?.agentId == "research")
        let startBody = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(start)) as? [String: Any])
        #expect(startBody["type"] as? String == "start")

        let resume = try TaskCommandMutation.Command.make(type: "resume", reason: "Retry from checkpoint")
        #expect(resume.reason == "Retry from checkpoint")

        let complete = try TaskCommandMutation.Command.make(type: "complete")
        let completeBody = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(complete)) as? [String: Any])
        #expect(completeBody["type"] as? String == "complete")

        let cancel = try TaskCommandMutation.Command.make(type: "cancel", reason: "No longer needed")
        #expect(cancel.reason == "No longer needed")

        let reopen = try TaskCommandMutation.Command.make(type: "reopen")
        let reopenBody = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(reopen)) as? [String: Any])
        #expect(reopenBody["type"] as? String == "reopen")
        #expect(reopenBody["phase"] == nil)

        #expect(throws: GatewayClientError.self) {
            try TaskCommandMutation.Command.make(type: "start", agentID: " ")
        }
        for legacy in ["move", "mark_ready", "request_review", "close", "signoff"] {
            #expect(throws: GatewayClientError.self) {
                try TaskCommandMutation.Command.make(type: legacy)
            }
        }
    }
}
