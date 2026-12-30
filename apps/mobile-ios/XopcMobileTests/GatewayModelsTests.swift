import Foundation
import Security
import Testing
@testable import XopcMobile

// swiftlint:disable:next type_body_length
struct GatewayModelsTests {
    @Test @MainActor func hidesInternalContinuationContextWithoutFilteringUserAuthoredText() throws {
        let messages = try JSONDecoder().decode([WireMessage].self, from: Data(#"""
        [
          {"id":"hidden","role":"user","display":false,"content":"Internal continuation instructions"},
          {"id":"private","role":"user","metadata":{"hiddenFromClient":true},"content":"Internal setup data"},
          {"id":"context","role":"custom","display":false,"content":"Internal tools instructions"},
          {"id":"user","role":"user","content":"MCP configuration is saved. What does this mean?"},
          {"id":"answer","role":"assistant","content":"已连接，可以继续使用。"}
        ]
        """#.utf8))
        #expect(AssistantState.timeline(from: messages).map(\.id) == ["user", "answer"])
    }

    @Test func voiceAttachmentAcceptsGatewayDurationSeconds() throws {
        let attachment = try JSONDecoder().decode(HistoryAttachment.self,
                                                  from: Data(#"{"id":"voice","type":"audio","durationSeconds":3.5}"#.utf8))
        #expect(attachment.duration == 3.5)
        let preferred = try JSONDecoder().decode(HistoryAttachment.self,
                                                 from: Data(#"{"id":"voice","type":"audio","duration":2,"durationSeconds":3.5}"#.utf8))
        #expect(preferred.duration == 2)
    }

    @Test func decodesSidebarChildren() throws {
        let page = try JSONDecoder().decode(ConversationPage.self, from: Data(#"""
        {"items":[],"total":0,"hasMore":false,"childrenByConversationId":{"parent":{
          "total":1,"activeCount":1,"items":[{"taskId":"task","title":"Research","status":"running",
          "runStatus":"running","activeConversationId":"child"}]}}}
        """#.utf8))
        #expect(page.childrenByConversationId?["parent"]?.items.first?.activeConversationId == "child")
    }

    @Test @MainActor func backgroundImageOutcomeBecomesAnInlineAttachment() throws {
        let message = try JSONDecoder().decode(WireMessage.self, from: Data(#"""
        {"id":"result-row","turnId":"task-result:delivery","role":"assistant","content":"图片已生成",
         "metadata":{"turnOutcome":{"deliverables":[
           {"artifactId":"image-1","title":"Sunset.png","kind":"image","mimeType":"image/png",
            "sizeBytes":120,"availability":"available","uri":"media://outbound/sunset.png"},
           {"artifactId":"image-2","title":"Missing.png","kind":"image","availability":"missing"}]}}}
        """#.utf8))
        let row = try #require(AssistantState.timeline(from: [message]).first)
        #expect(row.turnId == "task-result:delivery")
        #expect(row.attachments.count == 1)
        #expect(row.attachments.first?.isImage == true)
        #expect(row.attachments.first?.uri == "media://outbound/sunset.png")
    }

    @Test func decodesSessionContextRelations() throws {
        let summary = try JSONDecoder().decode(ConversationContextResponse.self, from: Data(#"""
        {"summary":{"conversationId":"session-1","work":{"project":{"id":"project-1","title":"Project"},
          "delegatedTasks":[{"id":"task-1","title":"Review","status":"running","runStatus":"running"}],
          "delegatedTaskCount":1},"sources":[{"kind":"note","id":"note-1","title":"Plan",
          "origins":[{"kind":"session"},{"kind":"recent"}]}],"sourcesHasMore":false,
          "unavailableSections":[]}}
        """#.utf8)).summary

        #expect(summary.work.delegatedTaskCount == 1)
        #expect(summary.work.delegatedTasks?.first?.title == "Review")
        #expect(summary.sources.first?.kind == "note")
        #expect(summary.sources.first?.origins?.map(\.kind) == ["session", "recent"])
    }

    @Test @MainActor func storesGatewayCredentialsInSimulatorKeychain() throws {
        let account = "gateway-keychain-e2e-\(UUID().uuidString.lowercased())"
        let store = SystemGatewayTokenStore()
        defer { try? store.save("", account: account) }

        do {
            try store.save("keychain-round-trip", account: account)
        } catch GatewayConfigurationStoreError.keychain(errSecMissingEntitlement) {
            try Test.cancel("Unsigned simulator builds cannot access Keychain")
        }
        #expect(store.load(account: account) == "keychain-round-trip")
        try store.save("keychain-updated", account: account)
        #expect(store.load(account: account) == "keychain-updated")
    }

    @Test func decodesMemoryV2TreeDocumentAndRevisions() throws {
        let tree = try JSONDecoder().decode(MemoryTreeResponse.self, from: Data(#"""
        {"memoryDir":"/Users/tester/.xopc/memory",
         "profile":{"docId":"profile","relPath":"PROFILE.md","kind":"profile","title":"关于你","scopeType":"global","scopeId":"","summary":"核心画像","lineCount":16,"charCount":320,"entryCount":2,"updatedAt":1791168000000},
         "projects":[{"docId":"project-xopc","relPath":"projects/xopc.md","kind":"project","title":"xopc 项目",
           "scopeType":"project","scopeId":"xopc","summary":"架构决策","lineCount":10,"charCount":200,"entryCount":1,"updatedAt":1791168000000}],
         "topics":[],"agents":[],"journals":[],"recentRevisionCount":3,"totalEntries":3,"profileCharLimit":2500}
        """#.utf8))
        #expect(tree.profile?.title == "关于你")
        #expect(tree.projects.first?.docId == "project-xopc")

        let doc = try JSONDecoder().decode(MemoryParsedDoc.self, from: Data(#"""
        {"docId":"profile","relPath":"PROFILE.md",
         "frontmatter":{"id":"profile","title":"关于你","kind":"profile","scope":"global","scopeType":"global","scopeId":"","summary":"核心画像","updated":"2026-12-13"},
         "narrativeSummary":"你是 Alex，喜欢简洁直接的中文风格。",
         "sections":[{"title":"协作偏好与规则","bodyText":"",
           "entries":[{"entryKey":"e1","docId":"profile","sectionTitle":"协作偏好与规则","entryDate":"2026-12-10","pinned":true,
             "isHardRule":false,"checked":null,"origin":"explicit","rawText":"- 先给结论","cleanText":"先给结论"}]}],
         "rawMarkdown":"---\nid: profile\n---","lineCount":10,"charCount":120,"updatedAt":1791168000000}
        """#.utf8))
        #expect(doc.narrativeSummary?.contains("Alex") == true)
        #expect(doc.sections.first?.entries.first?.pinned == true)
    }

    @Test func readsGatewayContractPairingInvitation() throws {
        let link = "https://link.xopc.ai/c#BBEREREREUERgREREREREREHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHByIiIiIiIkIigiIiIiIiIiIJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCXDb2IABABtodHRwczovL2dhdGV3YXkuZXhhbXBsZS5jb20"
        let invitation = try GatewayPairingInvitation.parse(link)

        #expect(invitation.pairingID == "11111111-1111-4111-8111-111111111111")
        #expect(invitation.gatewayID == "22222222-2222-4222-8222-222222222222")
        #expect(invitation.origins.map(\.absoluteString) == ["https://gateway.example.com"])
        #expect(invitation.pairingToken.hasPrefix("xopc_pair_11111111-1111-4111-8111-111111111111_"))
        #expect(throws: GatewayPairingError.self) {
            try GatewayPairingInvitation.parse(link.replacingOccurrences(of: "https://link.xopc.ai/c#", with: "http://example.com/#"))
        }
    }

    @Test func localizesPairingCopyAndErrorsAcrossLocales() {
        let chinese = Locale(identifier: "zh-Hans")
        let english = Locale(identifier: "en")
        let keys = [
            "pair_title", "pair_hint", "pair_scan", "pair_scanner_hint",
            "pair_manual", "pair_manual_title", "pair_manual_hint", "pair_link_placeholder",
            "pair_connect", "pair_help", "pair_help_title", "pair_help_steps",
            "pair_ready", "pair_requirement", "pair_waiting", "pair_approve_hint",
            "pair_compare", "pair_connecting", "pair_connecting_hint",
            "pair_error_expired", "pair_error_rejected", "pair_error_identity",
            "pair_error_link", "pair_error_retry", "pair_error_missing_credentials",
            "pair_error_auth_denied", "pair_error_keychain"
        ]
        for key in keys {
            let zhValue = AppLocalization.string(key, locale: chinese)
            let enValue = AppLocalization.string(key, locale: english)
            #expect(zhValue != key, "Missing zh-Hans localization for \(key)")
            #expect(enValue != key, "Missing en localization for \(key)")
            #expect(!zhValue.isEmpty)
            #expect(!enValue.isEmpty)
        }
        #expect(AppLocalization.string("pair_title", locale: chinese) == "连接工作电脑")
        #expect(AppLocalization.string("pair_scan", locale: chinese) == "扫码连接")
        #expect(AppLocalization.string("pair_manual", locale: chinese) == "使用配对链接")
        #expect(AppLocalization.string("pair_help", locale: chinese) == "还没安装？")
        #expect(AppLocalization.string("pair_error_retry", locale: chinese) == "暂时无法连接，请确认电脑在线后重试。")
        #expect(AppLocalization.string("pair_error_retry", locale: english) == "Could not connect. Check that your computer is online and try again.")
    }

    @Test func signsTheGatewayContractCanonicalPairingBody() throws {
        let body: [String: Any] = [
            "gatewayId": "gateway", "requestId": "request", "pairingToken": "token",
            "timestamp": 123, "nonce": "nonce",
            "device": [
                "displayName": "iPhone", "platform": "ios",
                "publicKeyJwk": ["kty": "EC", "crv": "P-256", "x": "x", "y": "y"]
            ]
        ]
        let message = try GatewayPairingProof.message(action: "request", body: body)

        let expected = "xopc-device-pairing-v3\nPOST\nrequest\n"
            + "{\"device\":{\"displayName\":\"iPhone\",\"platform\":\"ios\",\"publicKeyJwk\":{\"crv\":\"P-256\",\"kty\":\"EC\",\"x\":\"x\",\"y\":\"y\"}},"
            + "\"gatewayId\":\"gateway\",\"nonce\":\"nonce\",\"pairingToken\":\"token\",\"requestId\":\"request\",\"timestamp\":123}"
        #expect(message == expected)
    }

    @Test func decodesFileSpacesForNotesLibrary() throws {
        let data = Data(#"""
        { "spaces": [{
          "id": "workspace", "title": "工作空间", "kind": "workspace",
          "writable": true, "lastActivityAt": 1791168000000
        }] }
        """#.utf8)

        let page = try JSONDecoder().decode(FileSpacesPage.self, from: data)

        #expect(page.spaces.map(\.id) == ["workspace"])
        #expect(page.spaces.first?.writable == true)
    }

    @Test func decodesAgentCatalogEnvelope() throws {
        let data = Data(#"""
        {
          "ok": true,
          "payload": {
            "defaultId": "main",
            "agents": [{ "id": "main", "name": "Xopc", "description": "Personal assistant" }]
          }
        }
        """#.utf8)

        let envelope = try JSONDecoder().decode(GatewayEnvelope<AgentCatalog>.self, from: data)

        #expect(envelope.isSuccessful)
        #expect(envelope.payload?.defaultId == "main")
        #expect(envelope.payload?.agents.first?.displayName == "Xopc")
    }

    @Test func decodesConversationPage() throws {
        let data = Data(#"""
        {
          "items": [{
            "key": "conversation-1",
            "agentId": "main",
            "status": "active",
            "updatedAt": "2026-10-04T00:00:00Z",
            "messageCount": 2
          }],
          "total": 1,
          "hasMore": false
        }
        """#.utf8)

        let page = try JSONDecoder().decode(ConversationPage.self, from: data)

        #expect(page.items.first?.displayName == AppLocalization.string("新对话", locale: AppLocalization.selectedLocale))
        #expect(page.items.first?.id == "conversation-1")
        #expect(page.hasMore == false)
    }

    @Test func separatesAnswerFromThinkingAndToolDetails() throws {
        let data = Data(#"""
        {
          "id": "assistant-1",
          "role": "assistant",
          "content": [
            { "type": "thinking", "thinking": "Inspect the repository" },
            { "type": "toolCall", "id": "tool-1", "name": "search_graph", "status": "done" },
            { "type": "text", "text": "The implementation is ready." }
          ],
          "metadata": {
            "sourceContexts": [{
              "kind": "note",
              "sourceId": "note-1",
              "version": "42",
              "title": "Release plan"
            }]
          }
        }
        """#.utf8)

        let message = try JSONDecoder().decode(WireMessage.self, from: data)

        #expect(message.content.text == "The implementation is ready.")
        #expect(message.content.details.map(\.title) == ["思考过程", "search_graph"])
        #expect(message.metadata?.sourceContexts?.first?.title == "Release plan")
    }

    @Test func liveExecutionStatusProjectsHumanReadableLinesForAdaAndAgent() throws {
        let data = Data(#"""
        {
          "kind": "realtime.event",
          "payload": {
            "topic": "run:turn-1",
            "seq": 2,
            "event": "tool_start",
            "data": {
              "type": "tool_start",
              "payload": {
                "toolCallId": "c1",
                "toolName": "web_fetch",
                "liveStatus": {
                  "seq": 2,
                  "phase": "analyzing",
                  "text": "正在分析代码仓库 xopcai/xopc",
                  "ambientText": "正在分析代码仓库",
                  "carouselHints": ["正在分析代码仓库 xopcai/xopc", "正在梳理项目结构"],
                  "ambientHints": ["正在分析代码仓库", "正在梳理核心内容"],
                  "locale": "zh"
                }
              }
            }
          }
        }
        """#.utf8)

        let frame = try JSONDecoder().decode(RealtimeServerFrame.self, from: data)
        let event = try #require(frame.runEvent)
        var progress = AssistantRunProgress(runID: "turn-1")
        progress.apply(event)

        let zhLocale = Locale(identifier: "zh-Hans")
        #expect(progress.liveDisplayLines(isAssistant: true, locale: zhLocale) == ["正在分析代码仓库", "正在梳理核心内容"])
        #expect(progress.liveDisplayLines(isAssistant: false, locale: zhLocale) == ["正在分析代码仓库 xopcai/xopc", "正在梳理项目结构"])
    }

    @MainActor @Test func timelineKeepsTurnIdentityForExecutionLookup() throws {
        let data = Data(#"""
        { "id": "message-1", "turnId": "turn-1", "role": "assistant", "content": "Answer" }
        """#.utf8)
        let wire = try JSONDecoder().decode(WireMessage.self, from: data)

        #expect(AssistantState.timeline(from: [wire]).first?.turnId == "turn-1")
    }

    @Test func markdownBlocksPreserveReadingHierarchy() {
        let source = """
        # Summary

        A **bold** finding with [source](https://example.com).

        1. First item
        2. Second item
        - Bullet
        > Quoted note

        ```swift
        let answer = 42
        ```
        """

        let blocks = MarkdownBlock.parse(source)

        #expect(blocks == [
            .heading(level: 1, text: "Summary"),
            .paragraph("A **bold** finding with [source](https://example.com)."),
            .numbered(number: "1", level: 0, text: "First item"),
            .numbered(number: "2", level: 0, text: "Second item"),
            .bullet(level: 0, text: "Bullet"),
            .quote("Quoted note"),
            .code("let answer = 42")
        ])
    }

    @Test func decodesOpenClarificationSnapshot() throws {
        let data = Data(#"""
        {
          "ok": true,
          "payload": {
            "transcriptId": "transcript-1",
            "revision": 4,
            "serverTime": 1791082800000,
            "clarification": {
              "id": "clarification-1",
              "conversationId": "conversation-1",
              "kind": "input",
              "status": "open",
              "question": "Which environment should I use?",
              "choiceDetails": [{"id":"local","label":"Local","description":"Current directory"},{"id":"worktree","label":"Worktree"}],
              "interactionMode":"compose",
              "recommendedChoiceId":"local",
              "version": 2
            }
          }
        }
        """#.utf8)

        let envelope = try JSONDecoder().decode(GatewayEnvelope<ClarificationSnapshot>.self, from: data)

        #expect(envelope.payload?.clarification?.isOpen == true)
        #expect(envelope.payload?.clarification?.choiceDetails?.map(\.label) == ["Local", "Worktree"])
        #expect(envelope.payload?.clarification?.version == 2)
    }

    @Test func encodesStructuredClarificationWithoutTextFallback() throws {
        let command = ClarificationResponseCommand(action: "answer", response: .init(choiceId: "prod", text: "After 22:00\nVerify first"),
                                                   decision: nil, expectedVersion: 3, idempotencyKey: "same-attempt")
        let value = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(command)) as? [String: Any])
        #expect(value["answer"] == nil)
        let response = try #require(value["response"] as? [String: String])
        #expect(response["choiceId"] == "prod")
        #expect(response["text"] == "After 22:00\nVerify first")
    }

    @Test func encodesExplicitApprovalDecision() throws {
        let command = ClarificationResponseCommand(action: "answer", response: nil, decision: "deny", expectedVersion: 3, idempotencyKey: "approval-attempt")
        let value = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(command)) as? [String: Any])
        #expect(value["decision"] as? String == "deny")
        #expect(value["answer"] == nil)
        #expect(value["response"] == nil)
    }

    @Test func decodesActiveRunFromInputState() throws {
        let data = Data(#"""
        {
          "ok": true,
          "payload": {
            "conversationId": "conversation-1",
            "revision": 5,
            "activeRunId": "run-1",
            "inputs": [{
              "id": "input-1",
              "content": "Follow up",
              "status": "queued",
              "version": 1,
              "position": 0,
              "requestedDelivery": "next",
              "effectiveDelivery": "next",
              "contextRefs": [{
                "kind": "note",
                "sourceId": "note-1",
                "version": "42",
                "title": "Release plan"
              }]
            }]
          }
        }
        """#.utf8)

        let envelope = try JSONDecoder().decode(GatewayEnvelope<InputState>.self, from: data)

        #expect(envelope.payload?.activeRunId == "run-1")
    }

    @Test func encodesGatewayAttachmentContract() throws {
        let command = MessageInputCommand(
            content: "",
            attachments: [MessageAttachmentCommand(
                type: "image",
                name: "sample.png",
                mimeType: "image/png",
                size: 3,
                data: "AQID"
            )],
            contextRefs: nil
        )

        let data = try JSONEncoder().encode(command)
        let object = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let attachments = try #require(object["attachments"] as? [[String: Any]])

        #expect(object["content"] as? String == "")
        #expect(attachments.first?["name"] as? String == "sample.png")
        #expect(attachments.first?["mimeType"] as? String == "image/png")
        #expect(attachments.first?["data"] as? String == "AQID")
    }

    @Test func encodesSteeringDelivery() throws {
        let command = AppendMessageCommand(
            clientMessageId: "client-1",
            expectedTranscriptId: "transcript-1",
            configVersion: 2,
            input: MessageInputCommand(content: "Adjust the answer", attachments: nil, contextRefs: nil),
            origin: DeviceEndpointOrigin(endpointId: "ios:test", token: "claim")
        )

        let data = try JSONEncoder().encode(command)
        let object = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])

        #expect(object["delivery"] as? String == "steer")
        #expect(object["interrupt"] as? Bool == false)
    }

    @Test func encodesContextReferenceContract() throws {
        let command = MessageInputCommand(
            content: "Use this context",
            attachments: nil,
            contextRefs: [ContextReferenceCommand(
                kind: "note",
                sourceId: "note-1",
                expectedVersion: "42"
            )]
        )

        let data = try JSONEncoder().encode(command)
        let object = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let references = try #require(object["contextRefs"] as? [[String: Any]])

        #expect(references.first?["kind"] as? String == "note")
        #expect(references.first?["sourceId"] as? String == "note-1")
        #expect(references.first?["expectedVersion"] as? String == "42")
    }
}
