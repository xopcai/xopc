import Foundation
import Testing
@testable import XopcMobile

struct TaskConversationCommandTests {
    @Test func resolveWaitRequiresWaitIDAndDecodesSixStateTaskModels() throws {
        let command = try TaskCommandMutation.Command.make(type: "resolve_wait", waitID: "wait-1")
        let body = try JSONEncoder().encode(command)
        let json = try #require(JSONSerialization.jsonObject(with: body) as? [String: String])
        #expect(json == ["type": "resolve_wait", "waitId": "wait-1"])
        #expect(throws: GatewayClientError.self) {
            try TaskCommandMutation.Command.make(type: "resolve_wait")
        }

        let detailJSON = #"""
        {"ok":true,"task":{"id":"t1","version":3,"title":"Task","status":"waiting_user","createdAt":1,"updatedAt":2},
        "status":"waiting_user","allowedCommands":["resume","complete","cancel"],
        "presentation":{"status":"waiting_user","reason":"Paused by user","primaryAction":{"type":"resume","waitId":"w1"}},
        "attention":[{"kind":"input_required","summary":"Need approval","sourceId":"w1"}],
        "runs":[],"waits":[{"id":"w1","kind":"paused","status":"active","reason":"Paused by user"}]}
        """#
        let detail = try JSONDecoder().decode(TaskDetailEnvelope.self, from: Data(detailJSON.utf8))
        #expect(detail.displayStatus == "waiting_user")
        #expect(!detail.isClosed)
        #expect(detail.pausedWaitID == "w1")

        let listJSON = #"""
        {"ok":true,"items":[{"task":{"id":"t2","version":1,"title":"Done","status":"completed","createdAt":1,"updatedAt":2},
        "status":"completed","attention":[],"presentation":{"status":"completed"}}],"total":1}
        """#
        let page = try JSONDecoder().decode(TaskPage.self, from: Data(listJSON.utf8))
        let item = try #require(page.items.first)
        #expect(item.displayStatus == "completed")
        #expect(item.isClosed)
        #expect(!item.needsUserAttention)
    }

    @Test func rejectsCommandsThatBreakTaskConversationContinuity() {
        for command in ["/new", "/reset now", "/RESTART@main", "/clear", "/archive reason"] {
            #expect(GatewayClient.isTaskDestructiveCommand(command))
        }
        for text in ["/news", "/skill:new", "Discuss /reset later", "normal message"] {
            #expect(!GatewayClient.isTaskDestructiveCommand(text))
        }
    }

    @Test func localEndpointCapabilitiesAreNotSentAsPartOfTheClaim() throws {
        let claim = DeviceEndpointOrigin(endpointId: "phone", token: "test-token",
                                         supportsMultiQuestion: true)
        let body = try JSONEncoder().encode(claim)
        let json = try #require(JSONSerialization.jsonObject(with: body) as? [String: String])
        #expect(json == ["type": "endpoint", "endpointId": "phone", "token": "test-token"])
    }

    @Test func agentConfigDecodesWithAndWithoutTranscriptIdentity() throws {
        let older = Data(#"{"model":"test/model","configVersion":17}"#.utf8)
        let current = Data(#"{"model":"test/model","configVersion":17,"transcriptId":"current"}"#.utf8)
        let decoder = JSONDecoder()
        let legacy = try decoder.decode(SessionAgentConfiguration.self, from: older)
        let snapshot = try decoder.decode(SessionAgentConfiguration.self, from: current)
        #expect(legacy.transcriptId == nil)
        #expect(snapshot.transcriptId == "current")
        #expect(snapshot.configVersion == legacy.configVersion)
    }
}
