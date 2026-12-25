import Foundation
import SwiftUI
import Testing
import UIKit
@testable import XopcMobile

struct ChatRenderingTests {
    @Test func slashPaletteOnlyReplacesTheTokenAtTheCaret() {
        var draft = "📝 先写 /meet 然后补充"
        let caret = "📝 先写 /meet".utf16.count
        let token = ComposerPaletteToken.atCaret(in: draft, utf16Offset: caret)
        #expect(token?.query == "meet")
        if let token {
            draft.replaceSubrange(token.range, with: "/skill:meeting ")
        }
        #expect(draft == "📝 先写 /skill:meeting  然后补充")
        #expect(ComposerPaletteToken.atCaret(in: "https://file", utf16Offset: nil) == nil)
        #expect(ComposerPaletteToken.atCaret(in: "/skill:meeting", utf16Offset: nil) == nil)
        #expect(ComposerPaletteToken.atCaret(in: "/", utf16Offset: nil)?.query == "")
        let exact = ComposerPaletteItem(id: "command:help", title: "help", detail: "Show help", token: "/help", aliases: [])
        let substring = ComposerPaletteItem(id: "skill:helper-bot", title: "My helper", detail: "Assists", token: "/skill:helper-bot ", aliases: [])
        let skillPrefix = ComposerPaletteItem(id: "skill:meeting", title: "纪要", detail: "Meeting notes", token: "/skill:meeting ", aliases: ["meeting"])
        #expect((exact.rank(for: "help") ?? 999) < (substring.rank(for: "help") ?? 999))
        #expect(skillPrefix.rank(for: "skill") == nil)
        #expect(skillPrefix.rank(for: "notes") == 100)
    }

    @Test func composerPaletteCachePolicyExpiresAfterTTLAndInvalidatesOnConfigReload() throws {
        let base = Date(timeIntervalSince1970: 1_700_000_000)
        #expect(ComposerPaletteCachePolicy.isFresh(loadedAt: nil, now: base) == false)
        #expect(ComposerPaletteCachePolicy.isFresh(loadedAt: base, now: base.addingTimeInterval(59)) == true)
        #expect(ComposerPaletteCachePolicy.isFresh(loadedAt: base, now: base.addingTimeInterval(60)) == false)
        #expect(ComposerPaletteCachePolicy.isFresh(loadedAt: base, now: base.addingTimeInterval(-1)) == false)

        let skillsFrame = try JSONDecoder().decode(RealtimeServerFrame.self, from: Data(#"""
        {"kind":"realtime.event","payload":{"topic":"gateway","seq":7,"event":"config.reload","data":{"section":"skills","source":"skills-filesystem"}}}
        """#.utf8))
        let skillsEvent = try #require(skillsFrame.runEvent)
        #expect(skillsEvent.section == "skills")
        #expect(ComposerPaletteCachePolicy.shouldInvalidate(for: skillsEvent) == true)

        let extensionsFrame = try JSONDecoder().decode(RealtimeServerFrame.self, from: Data(#"""
        {"kind":"realtime.event","payload":{"topic":"gateway","seq":8,"event":"config.reload","data":{"section":"extensions","source":"marketplace-install"}}}
        """#.utf8))
        #expect(try ComposerPaletteCachePolicy.shouldInvalidate(for: #require(extensionsFrame.runEvent)) == true)

        let modelsFrame = try JSONDecoder().decode(RealtimeServerFrame.self, from: Data(#"""
        {"kind":"realtime.event","payload":{"topic":"gateway","seq":9,"event":"config.reload","data":{"section":"models"}}}
        """#.utf8))
        #expect(try ComposerPaletteCachePolicy.shouldInvalidate(for: #require(modelsFrame.runEvent)) == false)

        let bareFrame = try JSONDecoder().decode(RealtimeServerFrame.self, from: Data(#"""
        {"kind":"realtime.event","payload":{"topic":"gateway","seq":10,"event":"config.reload"}}
        """#.utf8))
        #expect(try ComposerPaletteCachePolicy.shouldInvalidate(for: #require(bareFrame.runEvent)) == true)
    }

    @Test func gatewayTopicDeliversConfigReloadWithoutTerminatingSubscription() async throws {
        var subscriptions = DeviceRunSubscriptions()
        let (stream, continuation) = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        let observerID = UUID()
        _ = subscriptions.add("gateway", id: observerID, after: 0, continuation: continuation)

        let data = Data(#"""
        {"kind":"realtime.event","payload":{"topic":"gateway","seq":1,"event":"config.reload","data":{"section":"skills"}}}
        """#.utf8)
        let raw = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let unsubscribedTopic = try subscriptions.receive(raw, data: data)
        #expect(unsubscribedTopic == nil)

        var iterator = stream.makeAsyncIterator()
        let received = try await iterator.next()
        #expect(received?.name == "config.reload")
        #expect(received?.section == "skills")
        #expect(subscriptions.remove("gateway", id: observerID) == true)
    }

    @Test func historyUsesAnswerBlocksRatherThanFlattenedTextOrReasoning() throws {
        let messages = try JSONDecoder().decode([WireMessage].self, from: Data(#"""
        [{"id":"intermediate","role":"assistant","content":"working","rawContent":[
            {"type":"text","text":"working","presentation":"narration"}]},
         {"id":"reply","role":"assistant","content":"stale flattened text","rawContent":[
            {"type":"thinking","thinking":"private reasoning"},
            {"type":"text","text":"private draft","presentation":"thinking"},
            {"type":"text","text":"Final answer","presentation":"answer"}]}]
        """#.utf8))

        #expect(AssistantState.timeline(from: messages).map(\.text) == ["Final answer"])
    }

    @Test func generatedMediaKeepsRepliesWithoutText() throws {
        let messages = try JSONDecoder().decode([WireMessage].self, from: Data(#"""
        [{"id":"media","role":"assistant","content":"","generatedMediaIds":["song","video"]},
         {"id":"empty","role":"assistant","content":""}]
        """#.utf8))
        let rows = AssistantState.timeline(from: messages)
        #expect(rows.map(\.id) == ["media"])
        #expect(rows.first?.generatedMediaIds == ["song", "video"])
    }

    @Test func userHistoryProjectsMarkdownWithoutChangingCopyableSource() throws {
        let messages = try JSONDecoder().decode([WireMessage].self, from: Data(#"""
        [{"id":"user","role":"user","content":"## Summary\n\n- **Keep formatting**"}]
        """#.utf8))
        let row = try #require(AssistantState.timeline(from: messages).first)
        #expect(row.text == "## Summary\n\n- **Keep formatting**")
        #expect(row.markdownParts.map(\.block) == [
            .heading(level: 2, text: "Summary"),
            .bullet(level: 0, text: "**Keep formatting**")
        ])
    }

    @MainActor @Test func historicalGeneratedMediaReappearsOnlyWithItsOriginalReply() throws {
        let jobs = try JSONDecoder().decode([GeneratedMediaPayload].self, from: Data(#"""
        [{"id":"old-song","state":"completed","createdAt":1},
         {"id":"failed-song","state":"failed","createdAt":2},
         {"id":"new-song","state":"queued","createdAt":3},
         {"id":"completed-video","state":"completed","createdAt":4},
         {"id":"failed-video","state":"failed","createdAt":5},
         {"id":"draft-video","revision":1,"createdAt":6},
         {"id":"active-video","state":"running","createdAt":7}]
        """#.utf8))
        let cards = jobs.map { GeneratedMediaCard(kind: $0.id.contains("video") ? .video : .music, item: $0) }
        let messages = try JSONDecoder().decode([WireMessage].self, from: Data(#"""
        [{"id":"original","role":"assistant","content":"","generatedMediaIds":["old-song","completed-video"]},
         {"id":"latest","role":"assistant","content":"A newer reply"}]
        """#.utf8))

        let latestPage = GeneratedMediaState.cardsByReply(cards, messages: AssistantState.timeline(from: Array(messages.suffix(1))))
        #expect(latestPage.mapValues { $0.map(\.id) } == ["": ["new-song", "active-video"]])

        let expandedHistory = GeneratedMediaState.cardsByReply(cards, messages: AssistantState.timeline(from: messages))
        #expect(expandedHistory.mapValues { $0.map(\.id) } == [
            "": ["new-song", "active-video"],
            "original": ["old-song", "completed-video"]
        ])
    }

    @MainActor @Test func generatedImageJobsDecodeArtifactsAndAnchorToReply() throws {
        let jobId = String(repeating: "b", count: 64)
        let payload = try JSONDecoder().decode(GeneratedMediaPayload.self, from: Data(#"""
        {"id":"\#(jobId)","title":"Sunset Cat","versionNumber":1,"state":"completed","count":2,"aspectRatio":"1:1",
         "images":[{"index":0,"mediaUri":"media://outbound/image-\#(jobId)-0.png","mimeType":"image/png"},
                   {"index":1,"mediaUri":"media://outbound/image-\#(jobId)-1.png","mimeType":"image/png"}],
         "createdAt":10}
        """#.utf8))
        let card = GeneratedMediaCard(kind: .image, item: payload)
        #expect(card.completed)
        #expect(card.item.images?.count == 2)
        #expect(card.imagePath("chat-1", index: 1) == "/api/image-generation/sessions/chat-1/jobs/\(jobId)/images/1")
        let messages = try JSONDecoder().decode([WireMessage].self, from: Data(#"""
        [{"id":"img-reply","role":"assistant","content":"Done","generatedMediaIds":["\#(jobId)"]}]
        """#.utf8))
        let grouped = GeneratedMediaState.cardsByReply([card], messages: AssistantState.timeline(from: messages))
        #expect(grouped["img-reply"]?.map(\.id) == [jobId])
    }

    @Test func publicStagesRemainOrderedUntilTheAnswerStarts() {
        var progress = AssistantRunProgress(runID: "run")
        for index in 1 ... 4 {
            progress.record(id: "stage-\(index)", text: "阶段 \(index)")
        }
        progress.record(id: "stage-4", text: "重放")
        #expect(progress.visibleStages(answerStarted: false).map(\.title) == ["阶段 1", "阶段 2", "阶段 3", "阶段 4"])
        #expect(progress.visibleStages(answerStarted: false).suffix(3).map(\.id) == ["stage-2", "stage-3", "stage-4"])
        #expect(progress.visibleStages(answerStarted: true).isEmpty)
        progress.status = "success"
        #expect(progress.visibleStages(answerStarted: false).isEmpty)
        #expect(progress.stages.count == 4)
    }

    @Test(arguments: ["error", "cancelled", "suspended"])
    func interruptedStagesRemainAvailableUntilANewRun(status: String) {
        var progress = AssistantRunProgress(runID: "run")
        progress.record(id: "stage", text: "正在安装")
        progress.status = status
        #expect(progress.terminalStatus == status)
        #expect(progress.visibleStages(answerStarted: true).map(\.title) == ["正在安装"])
        progress.begin("run")
        #expect(progress.terminalStatus == status)
        progress.begin("next")
        #expect(progress.stages.isEmpty)
        #expect(progress.terminalStatus == nil)
    }

    @Test func historyRecoveryRestoresOnlyPublicStagesOfTheCurrentTurn() throws {
        let history = try JSONDecoder().decode([WireMessage].self, from: Data(#"""
        [{"id":"stage-1","turnId":"run","role":"assistant","content":[
          {"type":"thinking","thinking":"private"},
          {"type":"text","text":"确认连接","presentation":"narration"},
          {"type":"text","text":"Draft","presentation":"pending"}]},
         {"id":"stage-2","turnId":"run","role":"assistant","content":[
          {"type":"text","text":"安装中","presentation":"narration"}]},
         {"id":"old-stage","turnId":"old","role":"assistant","content":[
          {"type":"text","text":"Other turn","presentation":"narration"}]}]
        """#.utf8))
        var progress = AssistantRunProgress(runID: "run")
        progress.record(id: "stage-2", text: "安装中")
        progress.restore(history)
        progress.restore(history)
        #expect(progress.stages.map(\.title) == ["确认连接", "安装中"])
    }

    @MainActor @Test func streamStagesPersistDuringPendingOutputAndOnCancellation() {
        let state = AssistantState()
        state.apply(delta("确认手机连接", offset: 0), runID: "r")
        state.apply(.init(name: "assistant_message_end", sequence: 2, messageId: "answer", delta: nil, offset: nil,
                          status: nil, errorMessage: nil, toolName: nil, stage: nil, presentation: "narration"), runID: "r")
        state.apply(.init(name: "assistant_delta", sequence: 3, messageId: "draft", delta: "Unclassified", offset: 0,
                          status: nil, errorMessage: nil, toolName: nil, stage: nil), runID: "r")
        #expect(state.runProgress.visibleStages(answerStarted: false).map(\.title) == ["确认手机连接"])
        state.apply(.init(name: "run_end", sequence: 4, messageId: nil, delta: nil, offset: nil,
                          status: "cancelled", errorMessage: nil, toolName: nil, stage: nil), runID: "r")
        #expect(state.runProgress.terminalStatus == "cancelled")
        #expect(state.runProgress.stages.count == 1)
        #expect(state.messages.first?.answerConfirmed == false)
    }

    @MainActor @Test func draftsBecomeVisibleOnlyWhenConfirmedAsAnswers() {
        let state = AssistantState()
        state.apply(delta("Checking sources", offset: 0), runID: "r")
        #expect(state.messages.first?.answerConfirmed == false)
        state.apply(.init(name: "assistant_message_end", sequence: 2, messageId: "answer", delta: nil, offset: nil,
                          status: nil, errorMessage: nil, toolName: nil, stage: nil, presentation: "answer"), runID: "r")
        #expect(state.messages.first?.answerConfirmed == true)
        #expect(state.messages.first?.revealAnswer == true)
    }

    @Test func historySeparatesPublicNarrationFromAnswersAndPreservesTaskReceipts() throws {
        let source = #"""
        {"id":"a","role":"assistant","content":[
          {"type":"text","text":"Checking","presentation":"narration"},
          {"type":"text","text":"Draft","presentation":"pending"},
          {"type":"text","text":"Result","presentation":"answer"}
        ],"deliveries":[{"operation":"started","primary":{
          "kind":"task","id":"t","title":"Research","capabilities":["open"]
        }}]}
        """#
        let wire = try JSONDecoder().decode(WireMessage.self, from: Data(source.utf8))
        #expect(wire.content.text == "Result")
        #expect(wire.deliveries?.first?.primary?.id == "t")
    }

    @MainActor @Test func continuousPacketsCommitBeforeTheStreamBecomesQuiet() async throws {
        let state = AssistantState()
        state.apply(delta("字", offset: 0), runID: "r")
        for offset in 1 ..< 10 {
            state.apply(delta("字", offset: offset), runID: "r")
            try await Task.sleep(for: .milliseconds(8))
        }
        #expect((state.messages.first?.text.count ?? 0) > 1)
        state.flushStream()
        #expect(state.messages.first?.text.count == 10)
    }

    @MainActor @Test func publicNarrationMovesIntoActivityAndReplayDoesNotResurrectIt() {
        let state = AssistantState()
        state.apply(delta("Reading files", offset: 0), runID: "r")
        state.apply(.init(name: "assistant_message_end", sequence: 2, messageId: "answer", delta: nil, offset: nil,
                          status: nil, errorMessage: nil, toolName: nil, stage: nil, presentation: "narration"), runID: "r")
        state.apply(delta("Reading files", offset: 0), runID: "r")
        #expect(state.messages.isEmpty)
        #expect(state.runProgress.stages.last?.title == "Reading files")
    }

    @MainActor @Test func buffersReceivedOffsetsAndFlushesAtTermination() {
        let state = AssistantState()
        state.apply(delta("你😀", offset: 0), runID: "r")
        state.apply(delta("你😀好", offset: 0), runID: "r")
        state.apply(delta("dup", offset: 99), runID: "r")
        #expect(state.messages.first?.text == "你😀")
        state.apply(.init(name: "run_end", sequence: 5, messageId: nil, delta: nil, offset: nil,
                          status: "completed", errorMessage: nil, toolName: nil, stage: nil), runID: "r")
        #expect(state.messages.first?.text == "你😀好")
        #expect(state.messages.first?.id == "answer")
        #expect(state.messages.first?.isPending == false)
    }
}

extension ChatRenderingTests {
    @Test func markdownRetainsPrefixTailAndTableCellIdentity() {
        let initial = MarkdownPart.project(MarkdownBlock.parse("# Title\n\nPartial"), previous: [])
        let next = MarkdownPart.project(MarkdownBlock.parse("# Title\n\nPartial **bold**"), previous: initial)
        #expect(next[0] == initial[0])
        #expect(next[1].id == initial[1].id)
        let table = MarkdownPart.project(MarkdownBlock.parse("| a | b |\n| --- | --- |\n| 1 | 2 |"), previous: [])
        let changed = MarkdownPart.project(MarkdownBlock.parse("| a | b |\n| --- | --- |\n| 1 | 23 |"), previous: table)
        guard case let .table(before, _) = table[0].block, case let .table(after, _) = changed[0].block else {
            Issue.record("Missing table"); return
        }
        #expect(before[1].id == after[1].id)
        #expect(before[1].cells[1].id == after[1].cells[1].id)
        #expect(after[1].cells[1].text == "23")
    }

    @Test func internalRoutesTakePrecedenceOverFilenameSuffixes() {
        #expect(ChatMessageLink.resolve("/notes/report.md") == .route(page: "notes", itemID: "report.md"))
        #expect(ChatMessageLink.resolve("xopc://open?kind=task&id=t") == .route(page: "tasks", itemID: "t"))
        #expect(ChatMessageLink.resolve("#/projects/p") == .route(page: "projects", itemID: "p"))
        #expect(ChatMessageLink.resolve("/workflows/runs/r") == nil)
        #expect(ChatMessageLink.resolve("/automations?automation=a") == .route(page: "automations", itemID: "a"))
        #expect(ChatMessageLink.resolve("#/automations?run=r") == .route(page: "automation-run", itemID: "r"))
        #expect(ChatMessageLink.resolve("xopc://settings/language") == .route(page: "settings", itemID: "language"))
        #expect(ChatMessageLink.resolve("#/settings/appearance") == .route(page: "settings", itemID: "appearance"))
        #expect(ChatMessageLink.resolve("xopc://open?kind=settings&id=notifications") == .route(page: "settings", itemID: "notifications"))
        #expect(ChatMessageLink.resolve("xopc://capabilities/mcp?id=example&url=https%3A%2F%2Fexample.com%2Fmcp")
            == .mcpSetup(name: "example", serverURL: "https://example.com/mcp"))
        #expect(ChatMessageLink.resolve("xopc://capabilities/mcp?id=example&url=http%3A%2F%2Fexample.com") == nil)
        #expect(ChatMessageLink.resolve("xopc://capabilities/mcp?id=example&url=https%3A%2F%2Fuser%40example.com") == nil)
        #expect(ChatMessageLink.resolve("/settings") == .route(page: "settings", itemID: ""))
        #expect(ChatMessageLink.resolve("xopc://settings/%2E%2E") == nil)
        #expect(ChatMessageLink.resolve("https://example.com/settings/language") == nil)
        #expect(ChatMessageLink.resolve("#/automations?automation=a") == .route(page: "automations", itemID: "a"))
        #expect(ChatMessageLink.resolve("xopc://workspace/file?path=docs%2F%E4%B8%AD%E6%96%87.md") == .workspaceFile(path: "docs/中文.md"))
        #expect(ChatMessageLink.resolve("xopc://workspace/file?path=../secrets") == nil)
        #expect(ChatMessageLink.resolve("xopc://workspace/file?path=/etc/passwd") == nil)
        #expect(ChatMessageLink.resolve("xopc://workspace/file?path=docs/./a.md") == nil)
        #expect(ChatMessageLink.resolve("/notes/.") == nil)
        #expect(ChatMessageLink.resolve("xopc-file:.") == nil)
        #expect(ChatMessageLink.resolve("xopc-file:abc?query=1") == nil)
        #expect(ChatMessageLink.resolve("xopc://user@open?kind=note&id=n") == nil)
        #expect(ChatMessageLink.resolve("xopc://open?kind=settings") == .route(page: "settings", itemID: ""))
        #expect(ChatImageSource.resolve("xopc-file:..", conversationID: nil) == nil)
        #expect(ChatImageSource.resolve("xopc-file:.", conversationID: nil) == nil)
        #expect(ChatImageSource.resolve("xopc-attachment://notes/n/..", conversationID: nil) == nil)
        #expect(ChatMessageLink.resolve("//example.com/notes/n") == nil)
        #expect(ChatMessageLink.resolve("https://example.com/notes/n") == nil)
        #expect(ChatMessageLink.resolve("https://example.com/workflows/runs/r") == nil)
        #expect(ChatMessageLink.resolve("https://example.com/xopc/workspace/file?path=docs/a.md") == nil)
    }

    @Test func localFileURLsResolveToWorkspaceFilesAndRejectUnsafeTargets() throws {
        let reportURL = "file:///Users/joyce/develop/today/today-cloud/docs/research/2026-12-10-browser-engine-comparison-codeact.html"
        #expect(ChatMessageLink.resolve(reportURL) == .workspaceFile(
            path: "/Users/joyce/develop/today/today-cloud/docs/research/2026-12-10-browser-engine-comparison-codeact.html"
        ))
        #expect(ChatMessageLink.resolve("file://localhost/Users/me/My%20Report.xlsx") == .workspaceFile(path: "/Users/me/My Report.xlsx"))
        #expect(ChatMessageLink.resolve("file:///C:/Users/me/My%20Report.xlsx") == .workspaceFile(path: "C:/Users/me/My Report.xlsx"))
        #expect(ChatMessageLink.resolve("file:///Users/me/app.ts#L42") == .workspaceFile(path: "/Users/me/app.ts"))
        #expect(ChatMessageLink.resolve("file:///Users/me/app.ts:42") == .workspaceFile(path: "/Users/me/app.ts"))
        #expect(ChatMessageLink.resolve("<file:///Users/me/My Report.html>") == .workspaceFile(path: "/Users/me/My Report.html"))
        #expect(try ChatMessageLink.externalURL(#require(URL(string: reportURL))) == false)
        #expect(ChatMessageLink.resolve("file:///etc/passwd") == nil)
        #expect(ChatMessageLink.resolve("file:///private") == nil)
        #expect(ChatMessageLink.resolve("file:///Users/me/../secret.html") == nil)
        #expect(ChatMessageLink.resolve("file:///Users/me/./a.html") == nil)
        #expect(ChatMessageLink.resolve("file:///Users/me//a.html") == nil)
        #expect(ChatMessageLink.resolve("file:///api/files/a.html") == nil)
        #expect(ChatMessageLink.resolve("file:///xopc/workspace/a.html") == nil)
        #expect(ChatMessageLink.resolve("file://evil.test/Users/me/a.html") == nil)
        #expect(ChatMessageLink.resolve("file://user@localhost/Users/me/a.html") == nil)
        #expect(ChatMessageLink.resolve("file://localhost:8080/Users/me/a.html") == nil)
        #expect(ChatMessageLink.resolve("file:///Users/me/a.html?token=1") == nil)
        #expect(ChatMessageLink.resolve("file:///Users/me/a.html#section") == nil)
        #expect(ChatMessageLink.resolve("file:///Users/me/%ZZ.html") == nil)
        #expect(ChatMessageLink.resolve("file:///Users/me/a.html/") == nil)
    }

    @MainActor @Test func conversationSurfaceStreamsImmediatelyAndHidesSilentReplyPrefix() {
        let state = AssistantState()
        state.apply(.init(name: "run_start", sequence: 1, messageId: nil, delta: nil, offset: nil,
                          status: nil, errorMessage: nil, toolName: nil, stage: nil,
                          textSurface: "conversation"), runID: "r")
        state.apply(.init(name: "assistant_delta", sequence: 2, messageId: "m1", delta: "NO_", offset: 0,
                          status: nil, errorMessage: nil, toolName: nil, stage: nil,
                          textSurface: "conversation"), runID: "r")
        #expect(state.messages.first?.isVisibleInTimeline == false)
        state.apply(.init(name: "assistant_delta", sequence: 3, messageId: "m2", delta: "先给你看结论。", offset: 0,
                          status: nil, errorMessage: nil, toolName: nil, stage: nil,
                          textSurface: "conversation"), runID: "r")
        #expect(state.messages.map(\.id) == ["m2"])
        #expect(state.messages.first?.isVisibleInTimeline == true)
        #expect(state.messages.first?.answerConfirmed == false)
        state.apply(.init(name: "assistant_message_end", sequence: 4, messageId: "m2", delta: nil, offset: nil,
                          status: nil, errorMessage: nil, toolName: nil, stage: nil,
                          presentation: "answer"), runID: "r")
        #expect(state.messages.first?.answerConfirmed == true)
        #expect(state.messages.first?.revealAnswer == false)
    }

    @Test func liveActivityBuildsUnifiedTimelineWithMilestonesAndGroupedToolSteps() {
        var progress = AssistantRunProgress(runID: "r")
        #expect(progress.runningTool == nil)

        // Opener status is not recorded as a drawer milestone
        progress.apply(.init(name: "run_start", sequence: 1, messageId: nil, delta: nil, offset: nil,
                             status: nil, errorMessage: nil, toolName: nil, stage: nil,
                             liveStatus: .init(seq: 1, phase: "analyzing", source: "opener", text: "正在分析代码与架构", ambientText: "正在分析代码架构")))
        // Thinking heading becomes a milestone
        progress.apply(.init(name: "progress", sequence: 2, messageId: nil, delta: nil, offset: nil,
                             status: nil, errorMessage: nil, toolName: nil, stage: "thinking",
                             liveStatus: .init(seq: 2, phase: "thinking", source: "thinking", text: "正在梳理移动端现状", ambientText: "正在梳理思路")))
        // Internal discovery tool is hidden
        progress.apply(.init(name: "tool_start", sequence: 3, messageId: nil, delta: nil, offset: nil,
                             status: nil, errorMessage: nil, toolName: "tool_search", stage: nil,
                             toolCallId: "d1", toolActivity: .init(isInternal: true)))
        progress.apply(.init(name: "tool_end", sequence: 4, messageId: nil, delta: nil, offset: nil,
                             status: "success", errorMessage: nil, toolName: "tool_search", stage: nil,
                             toolCallId: "d1", toolActivity: .init(isInternal: true)))
        progress.apply(.init(name: "tool_start", sequence: 5, messageId: nil, delta: nil, offset: nil,
                             status: nil, errorMessage: nil, toolName: "exec_command", stage: nil,
                             toolCallId: "c1", toolActivity: .init(label: "检索代码库实现", ambientLabel: "查找相关内容")))
        progress.apply(.init(name: "tool_end", sequence: 6, messageId: nil, delta: nil, offset: nil,
                             status: "error", errorMessage: nil, toolName: "exec_command", stage: nil,
                             toolCallId: "c1", toolActivity: .init(detail: "退出码 1", durationMs: 300)))
        progress.apply(.init(name: "tool_start", sequence: 7, messageId: nil, delta: nil, offset: nil,
                             status: nil, errorMessage: nil, toolName: "exec_command", stage: nil,
                             toolCallId: "c2", toolActivity: .init(label: "检索代码库实现", ambientLabel: "查找相关内容")))
        progress.apply(.init(name: "tool_end", sequence: 8, messageId: nil, delta: nil, offset: nil,
                             status: "success", errorMessage: nil, toolName: "exec_command", stage: nil,
                             toolCallId: "c2", toolActivity: .init(durationMs: 900)))
        progress.apply(.init(name: "tool_start", sequence: 9, messageId: nil, delta: nil, offset: nil,
                             status: nil, errorMessage: nil, toolName: "exec_command", stage: nil,
                             toolCallId: "c3", toolActivity: .init(label: "运行自动化测试")))
        progress.apply(.init(name: "progress", sequence: 10, messageId: nil, delta: nil, offset: nil,
                             status: nil, errorMessage: nil, toolName: "exec_command", stage: "tool_update",
                             toolCallId: "c3", toolActivity: .init(label: "运行自动化测试", target: "pnpm test")))
        progress.apply(.init(name: "tool_end", sequence: 11, messageId: nil, delta: nil, offset: nil,
                             status: "error", errorMessage: nil, toolName: "exec_command", stage: nil,
                             toolCallId: "c3", toolActivity: .init(detail: "已超时", durationMs: 1500)))
        // Narrator milestone remains active at the tail
        progress.apply(.init(name: "progress", sequence: 12, messageId: nil, delta: nil, offset: nil,
                             status: nil, errorMessage: nil, toolName: nil, stage: "narrator",
                             liveStatus: .init(seq: 3, phase: "verifying", source: "narrator", text: "正在核对关键细节", ambientText: "正在核对细节")))

        #expect(progress.completedToolCount == 4)
        let workRows = progress.executionDrawerRows(isAssistant: false)
        #expect(workRows == [
            LiveStepRow(id: "ms:2", kind: "milestone", title: "梳理移动端现状", target: nil, count: 1, meta: nil, status: "done"),
            LiveStepRow(id: "c1", kind: "tool", title: "检索代码库实现", target: nil, count: 2, meta: "1.2s", status: "done"),
            LiveStepRow(id: "c3", kind: "tool", title: "运行自动化测试", target: "pnpm test", count: 1, meta: "已超时 · 1.5s", status: "error"),
            LiveStepRow(id: "ms:3", kind: "milestone", title: "正在核对关键细节", target: nil, count: 1, meta: nil, status: "running")
        ])
        let adaRows = progress.executionDrawerRows(isAssistant: true)
        #expect(adaRows == [
            LiveStepRow(id: "ms:2", kind: "milestone", title: "梳理思路", target: nil, count: 1, meta: nil, status: "done"),
            LiveStepRow(id: "c1", kind: "tool", title: "查找相关内容", target: nil, count: 2, meta: nil, status: "done"),
            LiveStepRow(id: "c3", kind: "tool", title: "运行自动化测试", target: nil, count: 1, meta: nil, status: "error"),
            LiveStepRow(id: "ms:3", kind: "milestone", title: "正在核对细节", target: nil, count: 1, meta: nil, status: "running")
        ])
    }

    @Test func historyAggregatesCompletedToolStepCountsPerTurn() throws {
        let messages = try JSONDecoder().decode([WireMessage].self, from: Data(#"""
        [{"id":"step","turnId":"turn-1","role":"assistant","content":"","rawContent":[
            {"type":"tool_use","id":"t1","name":"web_search","status":"done"},
            {"type":"tool_use","id":"t2","name":"read_file","status":"done"}]},
         {"id":"final","turnId":"turn-1","role":"assistant","content":"完成","rawContent":[
            {"type":"text","text":"完成","presentation":"answer"}]}]
        """#.utf8))
        let rows = AssistantState.timeline(from: messages)
        #expect(rows.count == 1)
        #expect(rows.first?.executionStepCount == 2)
    }

    @Test func longMessageCollapseDefaultsOffAndRespectsPreference() {
        #expect(ChatAppearance.defaultCollapseLongMessages == false)
        #expect(!ChatAppearance.isPreviewEligible(messageID: "old", latestMessageID: "latest", collapseLongMessages: false))
        #expect(!ChatAppearance.isPreviewEligible(messageID: "latest", latestMessageID: "latest", collapseLongMessages: false))
        #expect(ChatAppearance.isPreviewEligible(messageID: "old", latestMessageID: "latest", collapseLongMessages: true))
        #expect(!ChatAppearance.isPreviewEligible(messageID: "latest", latestMessageID: "latest", collapseLongMessages: true))
    }

    @Test func adaptiveStreamPacerSmoothsSingleCharFollowedByBurst() {
        var pacer = AdaptiveStreamPacer(initialCount: 1)
        var displayed = 1
        let burstTotal = 120
        pacer.observe(targetCount: burstTotal, nowMs: 250)

        var steps: [Int] = []
        var now = 274.0
        while displayed < burstTotal, steps.count < 40 {
            let next = pacer.nextCount(displayedCount: displayed, targetCount: burstTotal, nowMs: now, streamEnded: false)
            #expect(next > displayed)
            steps.append(next - displayed)
            displayed = next
            now += 24.0
        }

        #expect(displayed == burstTotal)
        #expect(steps.count >= 8)
        // First step after a 1-char start + 250ms burst must ease in gently instead of popping.
        #expect((steps.first ?? 999) <= 4)

        var tailPacer = AdaptiveStreamPacer(initialCount: 1)
        tailPacer.observe(targetCount: 80, nowMs: 100)
        let firstEndStep = tailPacer.nextCount(displayedCount: 1, targetCount: 80, nowMs: 124, streamEnded: true)
        #expect(firstEndStep > 1 && firstEndStep < 20)

        #expect(AdaptiveStreamPacer.initialDisplayCount(for: 1, isPending: true, conversationSurface: true, revealAnswer: false) == 1)
        #expect(AdaptiveStreamPacer.initialDisplayCount(for: 120, isPending: true, conversationSurface: true, revealAnswer: false) == 4)
        #expect(AdaptiveStreamPacer.initialDisplayCount(for: 300, isPending: true, conversationSurface: true, revealAnswer: false) == 300)
        #expect(AdaptiveStreamPacer.initialDisplayCount(for: 120, isPending: false, conversationSurface: true, revealAnswer: false) == 120)
        #expect(AdaptiveStreamPacer.commitIntervalMs(for: "普通文本") == 24)
        #expect(AdaptiveStreamPacer.commitIntervalMs(for: "```swift\nlet x = 1") == 40)
        #expect(AdaptiveStreamPacer.commitIntervalMs(for: "| a | b |\n| --- | --- |\n| 1 | 2 |") == 56)
    }

    private func delta(_ text: String, offset: Int) -> RunStreamEvent {
        .init(name: "assistant_delta", sequence: 1, messageId: "answer", delta: text, offset: offset,
              status: nil, errorMessage: nil, toolName: nil, stage: nil)
    }

    @Test func timelineDeduplicatesCollidingIDsAndScrollIDs() throws {
        let json = """
        [
          {"id":"m1","role":"user","content":"first","metadata":{"clientMessageId":"c1"}},
          {"id":"m2","role":"user","content":"updated","metadata":{"clientMessageId":"c1"}},
          {"id":"a1","role":"assistant","content":"draft"},
          {"id":"a1","role":"assistant","content":"final"}
        ]
        """
        let wire = try JSONDecoder().decode([WireMessage].self, from: Data(json.utf8))
        let timeline = AssistantState.timeline(from: wire)
        #expect(timeline.count == 2)
        #expect(timeline.map(\.scrollID) == ["c1", "a1"])
        #expect(timeline.map(\.text) == ["updated", "final"])
    }

    @Test func canonicalWavSilenceClampsNonFiniteAndNegativeDurations() {
        #expect(CanonicalWav.silence(duration: .nan).count == CanonicalWav.headerSize)
        #expect(CanonicalWav.silence(duration: -5).count == CanonicalWav.headerSize)
        #expect(CanonicalWav.silence(duration: .infinity).count == CanonicalWav.headerSize)
        #expect(CanonicalWav.silence(duration: 0.1).count > CanonicalWav.headerSize)
    }
}
