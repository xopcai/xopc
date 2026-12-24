import Foundation
import Testing
@testable import XopcMobile

@MainActor
struct FeatureStateTests {
    @Test func uploadConflictSuggestsNonDestructiveName() {
        #expect(FileUploadName.suggestedAlternative(to: "report.txt") == "report (1).txt")
        #expect(FileUploadName.suggestedAlternative(to: ".env") == ".env (1)")
        #expect(FileUploadName.isValid("report (1).txt"))
        #expect(!FileUploadName.isValid(" report.txt"))
        #expect(!FileUploadName.isValid("folder/report.txt"))
        #expect(!FileUploadName.isValid(".."))
    }

    @Test func transientUploadErrorsUseLocalizedActionableMessage() {
        let message = FileUploadFailureMessage.resolve(GatewayClientError.http(statusCode: 503, message: "Temporary upload failure"))
        #expect(message == AppLocalization.string("上传暂时失败，请检查网络后重试。", locale: AppLocalization.selectedLocale))
        #expect(FileUploadFailureMessage.resolve(URLError(.notConnectedToInternet)) == message)
    }

    @Test func assistantSelectsGatewayDefault() async {
        let state = AssistantState()

        await state.load(using: GatewayStub())

        #expect(state.selectedAgentID == "main")
        #expect(state.selectedAgent?.displayName == "Main")
    }

    @Test func conversationsGroupByCalendarDay() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(secondsFromGMT: 0))
        let now = try #require(ISO8601DateFormatter().date(from: "2026-10-04T12:00:00Z"))
        func conversation(_ id: String, _ updatedAt: String) -> ConversationSummary {
            ConversationSummary(
                key: id,
                agentId: "main",
                name: id,
                status: "active",
                updatedAt: updatedAt,
                messageCount: 1,
                projectId: nil,
                transcriptId: nil
            )
        }

        let sections = ConversationDateSection.group([
            conversation("today", "2026-10-04T08:00:00.000Z"),
            conversation("yesterday", "2026-10-03T23:00:00Z"),
            conversation("older", "2026-09-28T08:00:00Z")
        ], now: now, calendar: calendar)

        #expect(sections.map { $0.conversations.map(\.id) } == [["today"], ["yesterday"], ["older"]])
        #expect(sections[0].title == String(localized: "今天"))
        #expect(sections[1].title == String(localized: "昨天"))

        let english = ConversationDateSection.group([
            conversation("today", "2026-10-04T08:00:00.000Z"),
            conversation("yesterday", "2026-10-03T23:00:00Z")
        ], now: now, calendar: calendar, locale: Locale(identifier: "en"), bundle: Bundle(for: AppState.self))
        #expect(english.map(\.title) == ["Today", "Yesterday"])
        let appBundle = Bundle(for: AppState.self)
        let englishPath = try #require(appBundle.path(forResource: "en", ofType: "lproj"))
        let englishBundle = try #require(Bundle(path: englishPath))
        #expect(String(localized: "今天", bundle: englishBundle) == "Today")
        #expect(String(localized: "已转写 \(3) 段，处理中 \(1) 段", bundle: englishBundle) == "3 transcribed, 1 processing")
        #expect(AppLocalization.resolve("已转写 \(3) 段，处理中 \(1) 段", locale: Locale(identifier: "en"), bundle: appBundle)
            == "3 transcribed, 1 processing")
    }

    @Test func conversationsGroupPinnedAheadOfCalendarSections() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(secondsFromGMT: 0))
        let now = try #require(ISO8601DateFormatter().date(from: "2026-10-04T12:00:00Z"))
        func conversation(_ id: String, _ updatedAt: String, status: String = "active") -> ConversationSummary {
            ConversationSummary(
                key: id,
                agentId: "main",
                name: id,
                status: status,
                updatedAt: updatedAt,
                messageCount: 1,
                projectId: nil,
                transcriptId: nil
            )
        }

        let rows = [
            conversation("today", "2026-10-04T08:00:00Z"),
            conversation("old-pinned", "2026-09-20T08:00:00Z", status: "pinned"),
            conversation("yesterday", "2026-10-03T23:00:00Z")
        ]
        let sections = ConversationDateSection.group(rows, now: now, calendar: calendar, locale: Locale(identifier: "en"),
                                                     bundle: Bundle(for: AppState.self))

        #expect(sections.map(\.id).first == "pinned")
        #expect(sections.map(\.title) == ["Pinned", "Today", "Yesterday"])
        #expect(sections.map { $0.conversations.map(\.id) } == [["old-pinned"], ["today"], ["yesterday"]])
    }

    @Test func sidebarRecentsPullOlderPagesAfterFiltering() async throws {
        func row(_ id: String, messageCount: Int = 1, status: String = "active") -> ConversationSummary {
            ConversationSummary(key: id, agentId: "main", name: id, status: status,
                                updatedAt: "2026-11-17T00:00:00Z", messageCount: messageCount,
                                projectId: nil, transcriptId: nil)
        }
        let assistant = row("assistant")
        let first = row("one")
        let firstPage = [assistant, row("empty", messageCount: 0), first, row("archived", status: "archived")]
        let older = ["two", "three", "four", "five", "six"].map { row($0) }
        let last = row("last")
        var gateway = GatewayStub()
        gateway.conversationPages = [
            ConversationPage(items: firstPage, total: 12, hasMore: true),
            ConversationPage(items: [first] + older, total: 12, hasMore: true),
            ConversationPage(items: [row("older-empty", messageCount: 0), last], total: 12, hasMore: false)
        ]

        let recent = try await gateway.fetchRecentConversations()

        #expect(recent.items == [assistant, first] + older)
        let offset = try #require(recent.nextOffset)
        #expect(offset == 10)
        let next = try await gateway.fetchRecentConversations(startOffset: offset)
        #expect(next.items == [last])
        #expect(next.nextOffset == nil)
    }

    @Test func conversationDeletionHidesImmediatelyAndRestoresIfRejected() async throws {
        let state = ConversationsState()
        let (started, startedContinuation) = AsyncStream<Void>.makeStream()
        let (response, responseContinuation) = AsyncStream<Void>.makeStream()
        var gateway = GatewayStub()
        gateway.onDeleteConversation = {
            startedContinuation.yield(())
            for await _ in response {
                break
            }
            throw GatewayClientError.server("Delete rejected")
        }
        await state.load(using: gateway)
        let row = try #require(state.visibleConversations.first)
        let deletion = Task { await state.delete(row, using: gateway) }
        for await _ in started {
            break
        }
        startedContinuation.finish()

        #expect(!state.visibleConversations.contains(row))
        await state.load(using: gateway)
        #expect(!state.visibleConversations.contains(row))

        responseContinuation.finish()
        #expect(await deletion.value == false)
        #expect(state.visibleConversations.contains(row))
        #expect(state.errorMessage != nil)
    }

    @Test func assistantSendsAndRecoversPersistedHistory() async {
        let state = AssistantState()
        let conversation = ConversationSelection.draft(agentId: "main")

        let updated = await state.send("Hello", to: conversation, using: StreamingGatewayStub())

        #expect(updated?.isDraft == false)
        #expect(state.isSending == false)
        #expect(state.runID == nil)
        #expect(state.messages.map(\.text) == ["Hello", "Done"])
        #expect(updated?.transcriptId == "transcript")
    }

    @Test func streamEventsRecognizeTerminalFrames() {
        let delta = RunStreamEvent(
            name: "assistant_delta",
            sequence: 1,
            messageId: "answer",
            delta: "Done",
            offset: 0,
            status: nil,
            errorMessage: nil,
            toolName: nil,
            stage: nil
        )
        let end = RunStreamEvent(
            name: "run_end",
            sequence: 2,
            messageId: nil,
            delta: nil,
            offset: nil,
            status: "success",
            errorMessage: nil,
            toolName: nil,
            stage: nil
        )

        #expect(delta.isTerminal == false)
        #expect(end.isTerminal)
    }

    @Test func liveAssistantMessageRetainsRunIDForExecutionDetail() {
        let state = AssistantState()
        state.apply(.init(
            name: "assistant_delta",
            sequence: 1,
            messageId: "answer",
            delta: "Working",
            offset: 0,
            status: nil,
            errorMessage: nil,
            toolName: nil,
            stage: nil
        ), runID: "run-123")

        #expect(state.messages.first?.turnId == "run-123")
        #expect(state.messages.first?.isPending == true)
    }

    @Test func assistantLoadsOpenClarificationWithConversation() async {
        let state = AssistantState()
        let conversation = ConversationSelection(summary: ConversationSummary(
            key: "conversation-1",
            agentId: "main",
            name: "Question",
            status: "active",
            updatedAt: "2026-10-04T00:00:00Z",
            messageCount: 0,
            projectId: nil,
            transcriptId: "transcript"
        ))
        let clarification = ClarificationRequest(
            id: "clarification-1",
            conversationId: conversation.id,
            kind: "input",
            status: "open",
            question: "Which option?",
            choiceDetails: [.init(id: "a", label: "A", description: nil), .init(id: "b", label: "B", description: nil)],
            interactionMode: "compose", recommendedChoiceId: "a", approval: nil,
            version: 1,
            expiresAt: nil
        )

        await state.loadConversation(
            conversation,
            using: GatewayStub(clarification: clarification)
        )

        #expect(state.clarification == clarification)
    }

    @Test func projectDraftCarriesProjectExecutionContext() {
        let project = ProjectRecord(
            id: "project-1",
            name: "Mobile",
            status: "active",
            health: "on_track",
            description: nil,
            brief: nil,
            defaultAgentId: "ios-agent",
            workspaceRoot: "/tmp/mobile",
            executionMode: "managed_worktree",
            updatedAt: 1,
            sessionCount: 0,
            taskCount: 0,
            activeTaskCount: 0
        )

        let conversation = ConversationSelection.projectDraft(project: project)

        #expect(conversation.isDraft)
        #expect(conversation.projectId == project.id)
        #expect(conversation.agentId == "ios-agent")
        #expect(conversation.executionMode == "local_checkout")
        #expect(ConversationSelection.projectDraft(project: project, executionMode: "managed_worktree").executionMode == "managed_worktree")
    }
}

extension FeatureStateTests {
    @Test func conversationsLoadPinnedAndRecentTogetherAndContinueWithTheCursor() async {
        func row(_ id: String, status: String = "active") -> ConversationSummary {
            ConversationSummary(key: id, agentId: "main", name: id, status: status,
                                updatedAt: "2026-11-17T00:00:00Z", messageCount: 1, projectId: nil, transcriptId: nil)
        }
        var gateway = GatewayStub()
        gateway.mobileConversationPages = [
            "": ConversationPage(items: [row("pinned", status: "pinned"), row("first")], total: 2,
                                 hasMore: true, nextCursor: "page-two"),
            "page-two": ConversationPage(items: [row("second")], total: 1, hasMore: false)
        ]
        let state = ConversationsState()
        await state.load(using: gateway)
        #expect(state.visibleConversations.map(\.id) == ["pinned", "first"])
        #expect(state.hasMore)
        await state.loadMore(using: gateway)
        #expect(state.visibleConversations.map(\.id) == ["pinned", "first", "second"])
        #expect(!state.hasMore)
    }
}

private struct StreamingGatewayStub: GatewayServing {
    func fetchAgents() async throws -> AgentCatalog {
        AgentCatalog(defaultId: "main", agents: [])
    }

    func fetchConversations(search _: String, offset _: Int) async throws -> ConversationPage {
        ConversationPage(items: [], total: 0, hasMore: false)
    }

    func fetchHistory(conversationID: String) async throws -> ConversationHistory {
        ConversationHistory(
            session: ConversationDetail(
                key: conversationID,
                transcriptId: "transcript",
                agentId: "main",
                messages: [
                    WireMessage(
                        id: "user",
                        messageId: nil,
                        turnId: nil,
                        role: "user",
                        content: .text("Hello"),
                        deliveries: nil,
                        rawContent: nil,
                        toolCalls: nil,
                        attachments: nil,
                        media: nil,
                        metadata: nil
                    ),
                    WireMessage(
                        id: "answer",
                        messageId: nil,
                        turnId: nil,
                        role: "assistant",
                        content: .text("Done"),
                        deliveries: nil,
                        rawContent: nil,
                        toolCalls: nil,
                        attachments: nil,
                        media: nil,
                        metadata: nil
                    )
                ]
            ),
            pagination: HistoryPagination(hasMore: false, nextBeforeCursor: nil)
        )
    }

    func fetchContext(conversationID: String) async throws -> ConversationContextSummary {
        emptyContext(conversationID: conversationID)
    }

    func fetchModels(agentID _: String) async throws -> ChatModelCatalog {
        modelCatalog()
    }

    func fetchAgentConfiguration(conversationID _: String) async throws -> SessionAgentConfiguration {
        SessionAgentConfiguration(model: "model", thinkingLevel: "off", configVersion: 1)
    }

    func updateAgentConfiguration(conversationID _: String, model: String, thinkingLevel: String,
                                  configVersion: Int?) async throws -> SessionAgentConfiguration
    {
        SessionAgentConfiguration(model: model, thinkingLevel: thinkingLevel, configVersion: (configVersion ?? 0) + 1)
    }

    func fetchClarification(conversationID _: String) async throws -> ClarificationRequest? {
        nil
    }

    func respondToClarification(_: ClarificationRequest, command _: ClarificationResponseCommand) async throws {}
    // swiftlint:disable:next function_parameter_count
    func sendMessage(
        _: String,
        attachments _: [MessageAttachment],
        references _: [ContextReference],
        replyTo _: MessageReplyToCommand?,
        to conversation: ConversationSelection,
        clientMessageID: String
    ) async throws -> SessionCommandResult {
        SessionCommandResult(
            receipt: InputReceipt(
                conversationId: conversation.id,
                clientMessageId: clientMessageID,
                transcriptId: "transcript"
            ),
            session: CommandSession(key: conversation.id, transcriptId: "transcript"),
            inputState: InputState(activeRunId: "run")
        )
    }

    func fetchActiveRun(conversationID _: String) async throws -> ActiveRun {
        ActiveRun(active: false, runId: nil)
    }

    @discardableResult
    func abort(runID _: String) async throws -> AbortResult {
        AbortResult(aborted: true, idle: true)
    }

    func streamRun(runID _: String) -> AsyncThrowingStream<RunStreamEvent, Error> {
        AsyncThrowingStream { continuation in
            continuation.yield(.init(
                name: "assistant_delta",
                sequence: 1,
                messageId: "answer",
                delta: "Done",
                offset: 0,
                status: nil,
                errorMessage: nil,
                toolName: nil,
                stage: nil
            ))
            continuation.yield(.init(
                name: "run_end",
                sequence: 2,
                messageId: nil,
                delta: nil,
                offset: nil,
                status: "success",
                errorMessage: nil,
                toolName: nil,
                stage: nil
            ))
            continuation.finish()
        }
    }

    func renameConversation(id _: String, name _: String) async throws {}
    func mutateConversation(id _: String, action _: ConversationMutation) async throws {}
    func deleteConversation(id _: String) async throws {}
}

actor PendingReceiptGate {
    private var continuation: CheckedContinuation<Void, Never>?
    private(set) var sendCount = 0
    private(set) var abortCount = 0

    func wait() async {
        sendCount += 1
        await withCheckedContinuation { continuation = $0 }
    }

    func release() {
        continuation?.resume()
        continuation = nil
    }

    func recordAbort() {
        abortCount += 1
    }
}
