import Foundation
import Security
import Testing
@testable import XopcMobile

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
