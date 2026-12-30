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

    @Test func fourGroupTaskFilterCoversSixStateLifecycle() throws {
        func makeItem(id: String, status: String) throws -> TaskListItem {
            let json = """
            {"task":{"id":"\(id)","version":1,"title":"\(id)","status":"\(status)","createdAt":1,"updatedAt":2},
            "status":"\(status)","attention":[],"presentation":{"status":"\(status)"}}
            """
            return try JSONDecoder().decode(TaskListItem.self, from: Data(json.utf8))
        }

        let queued = try makeItem(id: "t-queued", status: "queued")
        let running = try makeItem(id: "t-running", status: "running")
        let waitingUser = try makeItem(id: "t-waiting", status: "waiting_user")
        let completed = try makeItem(id: "t-completed", status: "completed")
        let failed = try makeItem(id: "t-failed", status: "failed")
        let cancelled = try makeItem(id: "t-cancelled", status: "cancelled")
        let allItems = [queued, running, waitingUser, completed, failed, cancelled]

        #expect(TaskListFilterGroup.allCases == [.attention, .active, .completed, .all])
        #expect(TaskListFilterGroup.allCases.map(\.accessibilityID) == [
            "tasks-filter-attention",
            "tasks-filter-active",
            "tasks-filter-completed",
            "tasks-filter-all"
        ])

        #expect(allItems.filter(TaskListFilterGroup.attention.matches).map(\.id) == ["t-waiting", "t-failed"])
        #expect(allItems.filter(TaskListFilterGroup.active.matches).map(\.id) == ["t-queued", "t-running"])
        #expect(allItems.filter(TaskListFilterGroup.completed.matches).map(\.id) == ["t-completed", "t-cancelled"])
        #expect(allItems.filter(TaskListFilterGroup.all.matches).map(\.id) == allItems.map(\.id))
    }

    @Test func decodesStructuredVoiceCallSummaryMetadataAndProjectsTimeline() throws {
        let fullJSON = #"""
        {
          "id": "msg-voice-1",
          "role": "assistant",
          "content": "**语音通话** · 1分35秒\n\n- 整理今日新闻（后台处理中）",
          "metadata": {
            "voiceCallSummary": {
              "callId": "call-meta-1",
              "durationMs": 95000,
              "language": "zh",
              "tasks": [
                { "taskId": "task-abc", "title": "整理今日新闻", "status": "running", "tools": ["web_search"] },
                { "taskId": "task-uuid", "title": "550e8400-e29b-41d4-a716-446655440000", "status": "completed" },
                { "taskId": "task-blank", "status": "suspended" }
              ],
              "approvals": [
                { "requestId": "req-1", "title": "发送邮件给团队", "decision": "approved", "riskLevel": "high" }
              ],
              "artifacts": [
                { "artifactId": "art-1", "kind": "code", "title": "report.py" }
              ],
              "attachmentsCount": 2
            }
          }
        }
        """#
        let wire = try JSONDecoder().decode(WireMessage.self, from: Data(fullJSON.utf8))
        let summary = try #require(wire.metadata?.voiceCallSummary)
        #expect(summary.callId == "call-meta-1")
        #expect(summary.durationMs == 95_000)
        #expect(summary.formattedDuration(isChinese: true) == "1分35秒")
        #expect(summary.formattedDuration(isChinese: false) == "1m 35s")
        #expect(summary.tasks.count == 3)
        #expect(summary.displayTaskTitle(at: 0, isChinese: true) == "整理今日新闻")
        // UUID or missing title falls back to natural localized labels, never raw UUIDs
        #expect(summary.displayTaskTitle(at: 1, isChinese: true) == "后台任务 1")
        #expect(summary.displayTaskTitle(at: 2, isChinese: true) == "后台任务 2")
        #expect(summary.displayTaskTitle(at: 1, isChinese: false) == "Background task 1")
        #expect(summary.tasks[0].openURL?.absoluteString == "xopc://open?kind=task&id=task-abc")
        #expect(summary.tasks[0].localizedStatus(isChinese: true) == "后台处理中")
        #expect(summary.tasks[2].localizedStatus(isChinese: false) == "Needs attention")
        #expect(summary.approvals.first?.localizedDecision(isChinese: true) == "已同意")
        #expect(summary.artifacts.first?.localizedKind(isChinese: true) == "代码")
        #expect(summary.attachmentsCount == 2)

        let timeline = AssistantState.timeline(from: [wire])
        #expect(timeline.count == 1)
        #expect(timeline.first?.voiceCallSummary == summary)

        // Legacy/plain message without voiceCallSummary decodes cleanly with nil summary
        let plainJSON = #"{"id":"msg-plain","role":"assistant","content":"Hello world","metadata":{}}"#
        let plainWire = try JSONDecoder().decode(WireMessage.self, from: Data(plainJSON.utf8))
        #expect(plainWire.metadata?.voiceCallSummary == nil)
        let plainTimeline = AssistantState.timeline(from: [plainWire])
        #expect(plainTimeline.first?.voiceCallSummary == nil)
        #expect(plainTimeline.first?.text == "Hello world")
    }
}
