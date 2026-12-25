import Foundation
import Testing
@testable import XopcMobile

private final class ChatScheduleMockURLProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var handler: ((URLRequest) throws -> (HTTPURLResponse, Data))?

    override static func canInit(with _: URLRequest) -> Bool {
        true
    }

    override static func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        guard let handler = Self.handler else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }
        do {
            let (response, data) = try handler(request)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}

private enum ChatScheduleFixtures {
    static let statePayloadJSON = Data(#"""
    {
      "conversationId": "conv-123",
      "schedule": {
        "id": "sched-1",
        "conversationId": "conv-123",
        "transcriptId": "tr-1",
        "mode": "watch",
        "status": "active",
        "prompt": "Summarize new PR comments",
        "watchPrompt": "/skill:github Check PR #42 comments",
        "watcherState": "{\"lastCommentId\": 99, \"status\": \"open\"}",
        "watcherAgentId": "main",
        "watcherModel": "openai/gpt-5.4-mini",
        "schedule": { "kind": "interval", "everyMs": 900000, "anchorMs": 1732800000000 },
        "stopCondition": "PR is merged or closed",
        "busyPolicy": "skip",
        "maxRuns": 50,
        "runCount": 4,
        "skipCount": 1,
        "consecutiveFailures": 0,
        "maxConsecutiveFailures": 3,
        "expiresAtMs": 1732886400000,
        "nextRunAtMs": 1732800900000,
        "lastRunAtMs": 1732800000000,
        "lastRunStatus": "noop",
        "createdAtMs": 1732790000000,
        "updatedAtMs": 1732800000000
      },
      "draft": null,
      "runs": [
        {
          "id": "run-1",
          "scheduleId": "sched-1",
          "conversationId": "conv-123",
          "roundNumber": 4,
          "status": "noop",
          "decision": "noop",
          "stoppedSchedule": false,
          "watcherSummary": "No new comments since #99",
          "triggeredAtMs": 1732800000000,
          "finishedAtMs": 1732800004000
        },
        {
          "id": "run-0",
          "scheduleId": "sched-1",
          "conversationId": "conv-123",
          "roundNumber": 3,
          "status": "skipped",
          "skipReason": "active_run",
          "stoppedSchedule": false,
          "triggeredAtMs": 1732799100000
        }
      ]
    }
    """#.utf8)

    static let proposalMessageJSON = Data(#"""
    {
      "id": "msg-proposal-1",
      "role": "assistant",
      "content": "",
      "deliveries": [
        {
          "operation": "created",
          "presentation": {
            "kind": "chat_schedule_proposal",
            "scheduleId": "draft-1",
            "conversationId": "conv-42",
            "mode": "watch",
            "prompt": "Report any failed CI checks",
            "watchPrompt": "/skill:github Check workflow runs on PR #9",
            "watcherAgentId": "main",
            "schedule": { "kind": "cron", "expr": "*/15 * * * *", "tz": "Asia/Shanghai" },
            "stopCondition": "All CI checks pass",
            "maxRuns": 20,
            "expiresInHours": 12,
            "missingDetails": ["Confirm target repository branch"],
            "hasBaseline": true
          }
        }
      ]
    }
    """#.utf8)

    static let busyTrigger409JSON = Data(#"""
    {
      "ok": false,
      "error": {
        "code": "SESSION_BUSY",
        "message": "Skipped because session is busy (active_run)"
      },
      "payload": {
        "triggered": false,
        "skipReason": "active_run",
        "run": {
          "id": "run-busy-1",
          "scheduleId": "sched-1",
          "conversationId": "conv-1",
          "roundNumber": 5,
          "status": "skipped",
          "skipReason": "active_run",
          "stoppedSchedule": false,
          "triggeredAtMs": 1732801000000
        },
        "state": {
          "conversationId": "conv-1",
          "schedule": null,
          "draft": null,
          "runs": []
        }
      }
    }
    """#.utf8)
}

@Suite(.serialized)
struct ChatScheduleTests {
    @Test func decodesChatScheduleStatePayload() throws {
        let payload = try JSONDecoder().decode(ChatScheduleStatePayload.self, from: ChatScheduleFixtures.statePayloadJSON)
        #expect(payload.conversationId == "conv-123")
        #expect(payload.schedule?.id == "sched-1")
        #expect(payload.schedule?.mode == .watch)
        #expect(payload.schedule?.status == .active)
        #expect(payload.schedule?.schedule == .interval(everyMs: 900_000, anchorMs: 1_732_800_000_000))
        #expect(payload.schedule?.watcherModel == "openai/gpt-5.4-mini")
        #expect(payload.draft == nil)
        #expect(payload.runs.count == 2)
        #expect(payload.runs[0].decision == .noop)
        #expect(payload.runs[0].watcherSummary == "No new comments since #99")
        #expect(payload.runs[1].status == .skipped)
        #expect(payload.runs[1].skipReason == .activeRun)
    }

    @Test func decodesProposalPresentationInWireMessageAndTimeline() throws {
        let wire = try JSONDecoder().decode(WireMessage.self, from: ChatScheduleFixtures.proposalMessageJSON)
        let proposal = wire.deliveries?.first?.presentation?.chatScheduleProposal
        #expect(proposal?.scheduleId == "draft-1")
        #expect(proposal?.mode == .watch)
        #expect(proposal?.schedule == .cron(expr: "*/15 * * * *", timeZone: "Asia/Shanghai"))
        #expect(proposal?.hasBaseline == true)
        #expect(proposal?.missingDetails == ["Confirm target repository branch"])

        let timeline = AssistantState.timeline(from: [wire])
        #expect(timeline.count == 1)
        #expect(timeline[0].scheduleProposals.count == 1)
        #expect(timeline[0].scheduleProposals[0].scheduleId == "draft-1")
    }

    @Test func triggerNowHandlesHTTP409SessionBusyGracefully() async throws {
        ChatScheduleMockURLProtocol.handler = { request in
            let url = try #require(request.url)
            #expect(request.httpMethod == "POST")
            #expect(url.path == "/api/sessions/conv-1/schedules/sched-1/trigger")
            let response = try #require(HTTPURLResponse(
                url: url,
                statusCode: 409,
                httpVersion: "HTTP/1.1",
                headerFields: ["Content-Type": "application/json"]
            ))
            return (response, ChatScheduleFixtures.busyTrigger409JSON)
        }
        defer { ChatScheduleMockURLProtocol.handler = nil }

        let sessionConfig = URLSessionConfiguration.ephemeral
        sessionConfig.protocolClasses = [ChatScheduleMockURLProtocol.self]
        let session = URLSession(configuration: sessionConfig)
        let client = GatewayClient(configuration: .local, session: session)

        let result = try await client.triggerChatScheduleNow(conversationID: "conv-1", scheduleID: "sched-1")
        #expect(!result.triggered)
        #expect(result.skipReason == .activeRun)
        #expect(result.run.status == .skipped)
        #expect(result.errorMessage == "Skipped because session is busy (active_run)")
    }

    @Test func encodesNullablePatchFieldsExplicitly() throws {
        let patch = UpdateChatScheduleInput(
            watchPrompt: .clear,
            watcherAgentId: .unchanged,
            stopCondition: .value("CI passes"),
            maxRuns: .clear
        )
        let encoded = try JSONEncoder().encode(patch)
        let object = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        #expect(object["watchPrompt"] is NSNull)
        #expect(object["watcherAgentId"] == nil)
        #expect(object["stopCondition"] as? String == "CI passes")
        #expect(object["maxRuns"] is NSNull)
    }

    @Test func formatsCadenceAndSkipReasonInEnglishAndChinese() {
        let english = Locale(identifier: "en")
        let chinese = Locale(identifier: "zh-Hans")

        #expect(ChatScheduleFormatting.cadence(.interval(everyMs: 900_000), locale: english) == "Every 15m")
        #expect(ChatScheduleFormatting.cadence(.interval(everyMs: 3_600_000), locale: english) == "Every 1h")
        #expect(ChatScheduleFormatting.cadence(.interval(everyMs: 900_000), locale: chinese) == "每 15 分钟")
        #expect(ChatScheduleFormatting.cadence(.interval(everyMs: 7_200_000), locale: chinese) == "每 2 小时")
        #expect(ChatScheduleFormatting.cadence(.cron(expr: "0 9 * * 1-5"), locale: english) == "Cron (0 9 * * 1-5)")

        #expect(ChatScheduleFormatting.skipReason(.activeRun, locale: english) == "Chat is currently running")
        #expect(ChatScheduleFormatting.skipReason(.awaitingSecret, locale: chinese) == "等待用户输入密钥")
    }

    @Test func formatsWatcherStateJSONSummaryAndStripsSkillTokens() {
        let jsonState = #"{"status":"open","checks":["lint","test"],"nested":{"ignored":true},"count":3,"empty":""}"#
        let summary = ChatScheduleFormatting.watcherStateSummary(jsonState)
        #expect(summary == "checks: 2 · count: 3 · status: open")

        #expect(ChatScheduleFormatting.watcherStateSummary("plain cursor v1") == "plain cursor v1")

        let extracted = ChatScheduleFormatting.extractSkills(from: "/skill:github /skill:ci-monitor Check PR #42 status")
        #expect(extracted.skills == ["github", "ci-monitor"])
        #expect(extracted.body == "Check PR #42 status")

        let friendly = ChatScheduleFormatting.friendlyPromptText(
            "/skill:github Check PR #42",
            skillDisplayNames: ["github": "GitHub"]
        )
        #expect(friendly == "[GitHub] Check PR #42")
    }
}
