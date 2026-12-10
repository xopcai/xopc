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

    @Test func decodesSidebarChildrenAndScheduledHomeItems() throws {
        let page = try JSONDecoder().decode(ConversationPage.self, from: Data(#"""
        {"items":[],"total":0,"hasMore":false,"childrenByConversationId":{"parent":{
          "total":1,"activeCount":1,"items":[{"taskId":"task","title":"Research","phase":"active",
          "runStatus":"running","activeConversationId":"child"}]}}}
        """#.utf8))
        #expect(page.childrenByConversationId?["parent"]?.items.first?.activeConversationId == "child")
        let home = try JSONDecoder().decode(HomeSnapshot.self, from: Data(#"""
        {"needsUser":[],"backgroundCount":2,"background":[
          {"id":"scheduled","kind":"scheduled","title":"Later","summary":"Tomorrow"},
          {"id":"running","kind":"task","title":"Running","summary":"Working"}]}
        """#.utf8))
        #expect(home.background.filter { $0.kind != "scheduled" }.count == 1)
        #expect(home.background.filter { $0.kind == "scheduled" }.first?.id == "scheduled")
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
          "delegatedTasks":[{"id":"task-1","title":"Review","phase":"active","runStatus":"running"}],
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

    @Test func decodesUserUnderstandingDashboardAndDetails() throws {
        let summary = try JSONDecoder().decode(MobileUserSummary.self, from: Data(#"""
        {"profile":{"callName":"小林","role":"设计师","pronouns":"","timezone":"Asia/Shanghai","locale":"zh"},
         "suggestedCallName":"小林","settings":{"memoryEnabled":true,"showMemoryReferences":true,"sensitiveWritePolicy":"confirm"},
         "counts":{"total":2,"explicit":1,"learned":1,"review":1,"workMemory":3},
         "primaryFocus":{"title":"完成原型","desiredOutcome":"可测试"},
         "goals":[{"id":"goal-1","title":"完成原型","desiredOutcome":"可测试","status":"active","targetAt":1791168000000,"isPrimary":true}],
         "recent":[{"id":"assertion-1","statement":"喜欢简洁界面","kind":"preference","status":"active","authority":"user_explicit","confidence":1}],
         "rules":[{"id":"rule-1","statement":"先展示草稿"}]}
        """#.utf8))
        #expect(summary.primaryFocus?.title == "完成原型")
        #expect(summary.goals.first?.targetAt == 1_791_168_000_000)
        #expect(summary.rules?.first?.statement == "先展示草稿")

        let page = try JSONDecoder().decode(MobileUserAssertionPage.self, from: Data(#"""
        {"items":[{"id":"assertion-1","statement":"喜欢简洁界面","kind":"preference","status":"active",
          "authority":"user_explicit","confidence":0.9,"scope":{"type":"global"},"sources":[{"label":"对话"}]}],
         "nextCursor":"next"}
        """#.utf8))
        #expect(page.items.first?.sources?.first?.label == "对话")
        #expect(page.nextCursor == "next")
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

    @Test func executionDetailGroupsPublicStepsWithoutReasoning() throws {
        let data = Data(#"""
        {
          "detail": {
            "turnId": "turn-1",
            "steps": [
              { "id": "thought", "kind": "thinking" },
              { "id": "search-1", "kind": "tool", "category": "search",
                "preview": "first query", "status": "done" },
              { "id": "search-2", "kind": "tool", "category": "search",
                "preview": "second query", "status": "done" },
              { "id": "open-1", "kind": "tool", "category": "fetch",
                "preview": "https://example.com/article", "status": "done" },
              { "id": "failed", "kind": "tool", "category": "fetch",
                "failure": "Unavailable", "status": "error" }
            ]
          }
        }
        """#.utf8)

        let detail = try JSONDecoder().decode(ExecutionDetailEnvelope.self, from: data).detail
        let groups = detail.groups(live: false)

        #expect(detail.turnId == "turn-1")
        #expect(groups.map(\.category) == ["search", "fetch", "fetch"])
        #expect(groups.map(\.steps.count) == [2, 1, 1])
        #expect(groups[0].hasDetails)
        #expect(groups[0].firstPreview == "first query")
        #expect(groups[1].steps[0].previewURL?.host == "example.com")
        #expect(groups[2].status == "error")
    }

    @Test func executionDetailMarksUnfinishedToolStoppedAfterTurn() throws {
        let data = Data(#"""
        { "turnId": "turn-2", "steps": [
          { "id": "tool-1", "kind": "tool", "category": "read", "status": "running" }
        ] }
        """#.utf8)
        let detail = try JSONDecoder().decode(ExecutionDetail.self, from: data)

        #expect(detail.groups(live: false)[0].status == "stopped")
        #expect(detail.groups(live: true)[0].status == "running")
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

@MainActor
extension GatewayModelsTests {
    @Test func recentConversationSnapshotSurvivesRestartAndRespectsAccountAndRemoval() async {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let snapshot = RecentConversationsStore(baseDirectory: directory)
        let row = ConversationSummary(key: "cached", agentId: "main", name: "Cached", status: "active",
                                      updatedAt: "2026-11-01T12:00:00Z", messageCount: 2, projectId: nil, transcriptId: nil)
        let started = Date.now
        await snapshot.write([row], scope: "account-a", requestedAt: started)
        let reopened = RecentConversationsStore(baseDirectory: directory)
        #expect(await reopened.read(scope: "account-a") == [row])
        #expect(await reopened.read(scope: "account-b") == nil)
        await reopened.remove(scope: "account-a")
        await reopened.write([row], scope: "account-a", requestedAt: started)
        #expect(await reopened.read(scope: "account-a") == nil)
    }

    @Test func conversationsSearchAndPaginateOnServer() async {
        let state = ConversationsState()
        await state.load(using: GatewayStub())
        #expect(state.visibleConversations.map(\.id) == ["conversation-1"])
        #expect(state.hasMore)
        await state.loadMore(using: GatewayStub())
        #expect(state.visibleConversations.map(\.id) == ["conversation-1", "conversation-2"])

        state.searchText = "design"
        await state.load(using: GatewayStub())

        #expect(state.visibleConversations.map(\.id) == ["conversation-2"])
        #expect(!state.hasMore)
    }

    @Test func conversationHistoryCachePersistsAndMergesUnchangedAndDeltaPayloads() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = ConversationHistoryCacheStore(baseDirectory: directory)
        let id = "11111111-2222-3333-4444-555555555555"
        let initial = Data("""
        {"session":{"key":"\(id)","transcriptId":"t1","name":"Initial",
         "messages":[{"id":"row-10","role":"user","content":"first question"}]},
         "pagination":{"hasMore":true,"nextBeforeCursor":"10","revision":10,"syncMode":"snapshot","syncToken":"v1:t1:10:10:400:0-0"}}
        """.utf8)
        await store.writeData(initial, scope: "account-a", conversationID: id)

        let reopened = ConversationHistoryCacheStore(baseDirectory: directory)
        let cached = try #require(await reopened.readData(scope: "account-a", conversationID: id))
        #expect(ConversationHistoryCacheStore.extractSyncToken(from: cached) == "v1:t1:10:10:400:0-0")
        #expect(await reopened.readData(scope: "account-b", conversationID: id) == nil)

        let unchanged = Data("""
        {"session":{"key":"\(id)","transcriptId":"t1","name":"Renamed","messages":[]},
         "pagination":{"hasMore":false,"revision":10,"syncMode":"unchanged","syncToken":"v1:t1:10:10:400:0-0"}}
        """.utf8)
        let afterUnchanged = ConversationHistoryCacheStore.mergeIncrementalWire(cached: cached, incoming: unchanged)
        let decodedUnchanged = try JSONDecoder().decode(ConversationHistory.self, from: afterUnchanged)
        #expect(decodedUnchanged.session.messages.map(\.content.text) == ["first question"])
        #expect(decodedUnchanged.pagination.hasMore == true)
        #expect(decodedUnchanged.pagination.nextBeforeCursor == "10")
        #expect(decodedUnchanged.pagination.syncToken == "v1:t1:10:10:400:0-0")

        let delta = Data("""
        {"session":{"key":"\(id)","transcriptId":"t1","name":"Renamed",
         "messages":[{"id":"row-11","role":"assistant","content":"new reply"}]},
         "pagination":{"hasMore":false,"revision":11,"syncMode":"delta","syncToken":"v1:t1:11:11:510:0-0"}}
        """.utf8)
        let afterDelta = ConversationHistoryCacheStore.mergeIncrementalWire(cached: afterUnchanged, incoming: delta)
        let decodedDelta = try JSONDecoder().decode(ConversationHistory.self, from: afterDelta)
        #expect(decodedDelta.session.messages.map(\.content.text) == ["first question", "new reply"])
        #expect(decodedDelta.pagination.nextBeforeCursor == "10")
        #expect(decodedDelta.pagination.revision == 11)
        #expect(decodedDelta.pagination.syncToken == "v1:t1:11:11:510:0-0")

        await reopened.remove(scope: "account-a")
        #expect(await reopened.readData(scope: "account-a", conversationID: id) == nil)
    }
}
