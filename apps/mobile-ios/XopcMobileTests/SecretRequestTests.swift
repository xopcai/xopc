import Foundation
import Testing
@testable import XopcMobile

// swiftlint:disable file_length

@MainActor
struct SecretRequestModelTests {
    @Test func suggestionWaitsForSlowPredictionWithBoundedBackoff() {
        #expect(SuggestionPolling.delay(after: 0) == 600)
        #expect(SuggestionPolling.delay(after: 8) == 1200)
        #expect(SuggestionPolling.delay(after: 23) == nil)
        #expect((0 ... 23).compactMap { SuggestionPolling.delay(after: $0) }.reduce(0, +) == 24600)
    }

    @Test func decodesSecretRequestList() throws {
        let listJSON = Data(#"""
        {"requests":[
          {"requestId":"req-1","conversationId":"conv-1","runId":"run-1","toolCallId":"tool-1",
           "label":"OpenAI API Key","reason":"Needed to call OpenAI.","url":"https://platform.openai.com/api-keys",
           "placeholder":"sk-...","delivery":"tool","status":"pending","supportsReference":true,
           "createdAt":1732800000000,"updatedAt":1732800000000},
          {"requestId":"req-2","conversationId":"conv-1","runId":"run-0","toolCallId":"tool-0",
           "label":"Database Credentials","reason":"Connect to staging DB.","delivery":"file",
           "fields":[
             {"id":"username","label":"Username","required":true,"secret":false},
             {"id":"password","label":"Password","placeholder":"••••","required":true,"secret":true},
             {"id":"note","label":"Optional Note","required":false,"secret":false}
           ],
           "status":"saved","supportsReference":true,"createdAt":1732799900000,"updatedAt":1732799950000,"expiresAt":1732886350000}
        ]}
        """#.utf8)

        let list = try JSONDecoder().decode(SecretRequestsListResponse.self, from: listJSON)
        #expect(list.requests.count == 2)
        #expect(list.requests[0].isPending)
        #expect(list.requests[0].canUseReference)
        #expect(list.requests[0].delivery == .tool)
        #expect(list.requests[0].validatedPageURL?.host == "platform.openai.com")

        #expect(!list.requests[1].isPending)
        #expect(list.requests[1].hasMultipleFields)
        #expect(!list.requests[1].canUseReference)
        #expect(list.requests[1].delivery == .file)
        #expect(list.requests[1].fields?.count == 3)
        #expect(list.requests[1].fields?[0].isSecret == false)
        #expect(list.requests[1].fields?[1].isSecret == true)
        #expect(list.requests[1].fields?[2].isRequired == false)
    }

    @Test func decodesSecretRequestResponseAndError() throws {
        let resultJSON = Data(#"""
        {
          "ok": true,
          "request": {
            "requestId": "req-1",
            "conversationId": "conv-1",
            "runId": "run-1",
            "toolCallId": "tool-1",
            "label": "OpenAI API Key",
            "reason": "Needed to call OpenAI.",
            "delivery": "tool",
            "status": "saved",
            "supportsReference": false,
            "createdAt": 1732800000000,
            "updatedAt": 1732800005000
          }
        }
        """#.utf8)
        let response = try JSONDecoder().decode(SecretRequestResponseResult.self, from: resultJSON)
        #expect(response.ok)
        #expect(response.request.status == .saved)

        let errJSON = Data(#"{"code":"reference_unreadable","message":"Could not read from provider."}"#.utf8)
        let err = try JSONDecoder().decode(GatewayErrorPayload.self, from: errJSON)
        #expect(err.code == "reference_unreadable")
    }

    @Test func validatesPageURLAndExtractsSingleReasonLink() {
        #expect(SecretRequestView.validatePageURL("https://example.com/tokens")?.host == "example.com")
        #expect(SecretRequestView.validatePageURL("http://localhost:8080/auth")?.port == 8080)
        #expect(SecretRequestView.validatePageURL("javascript:alert(1)") == nil)
        #expect(SecretRequestView.validatePageURL("data:text/html,hi") == nil)
        #expect(SecretRequestView.validatePageURL("file:///etc/passwd") == nil)
        #expect(SecretRequestView.validatePageURL("https:///no-host") == nil)

        let withReasonLink = makeSecretRequest(
            url: nil,
            reason: "Generate a token at [Settings](https://github.com/settings/tokens) first."
        )
        #expect(withReasonLink.pageLink?.url.absoluteString == "https://github.com/settings/tokens")
        #expect(withReasonLink.pageLink?.host == "github.com")

        let withTwoLinks = makeSecretRequest(
            url: nil,
            reason: "See https://a.example.com and https://b.example.com for keys."
        )
        #expect(withTwoLinks.pageLink == nil)

        let withUnsafeURL = makeSecretRequest(
            url: "javascript:alert(1)",
            reason: "Check https://safe.example.com"
        )
        #expect(withUnsafeURL.validatedPageURL == nil)
        #expect(withUnsafeURL.pageLink == nil)
    }

    @Test func rejectsURLUserinfoAndIgnoresUserinfoInReason() {
        #expect(SecretRequestView.validatePageURL("https://user:pass@example.com/login") == nil)
        #expect(SecretRequestView.validatePageURL("https://user@example.com/login") == nil)
        #expect(SecretRequestView.validatePageURL("https://@example.com/login") == nil)
        #expect(SecretRequestView.validatePageURL("https://example.com/@alice/tokens")?.host == "example.com")

        let withUserinfoURL = makeSecretRequest(
            url: "https://user:pass@example.com/login",
            reason: "Open the login page."
        )
        #expect(withUserinfoURL.validatedPageURL == nil)
        #expect(withUserinfoURL.pageLink == nil)

        let withUserinfoReason = makeSecretRequest(
            url: nil,
            reason: "Sign in at https://user:pass@example.com/login first."
        )
        #expect(SecretRequestView.extractSingleReasonURL(from: withUserinfoReason.reason) == nil)
        #expect(withUserinfoReason.pageLink == nil)
    }

    @Test func validatesOnePasswordReferencesAndSubmissionPayloads() {
        #expect(SecretReference.isValidOnePasswordReference("op://Vault/Item/field"))
        #expect(SecretReference.isValidOnePasswordReference("op://Vault/Item/Section/field?attribute=otp"))
        #expect(!SecretReference.isValidOnePasswordReference("https://1password.com"))
        #expect(!SecretReference.isValidOnePasswordReference("op://Vault/Item"))
        #expect(!SecretReference.isValidOnePasswordReference("op://Vault/Item/field\nextra"))

        let single = makeSecretRequest(supportsReference: true)
        let refResult = SecretRequestInputValidator.buildSavePayload(
            for: single, singleValue: "", fieldValues: [:],
            referenceText: "  op://Private/API/token  ", useReference: true
        )
        #expect(refResult == .success(.save(reference: SecretReference(
            provider: "one_password", reference: "op://Private/API/token"
        ))))

        let unprivileged = makeSecretRequest(supportsReference: false)
        let disallowed = SecretRequestInputValidator.buildSavePayload(
            for: unprivileged, singleValue: "", fieldValues: [:],
            referenceText: "op://Private/API/token", useReference: true
        )
        #expect(disallowed == .failure(.referenceNotAllowed))

        let multi = makeSecretRequest(
            fields: [
                SecretRequestField(id: "user", label: "User", placeholder: nil, required: true, secret: false),
                SecretRequestField(id: "opt", label: "Optional", placeholder: nil, required: false, secret: true)
            ],
            supportsReference: true
        )
        #expect(!multi.canUseReference)
        let multiPayload = SecretRequestInputValidator.buildSavePayload(
            for: multi, singleValue: "", fieldValues: ["user": "alice", "opt": "   "],
            referenceText: "", useReference: false
        )
        #expect(multiPayload == .success(.save(values: ["user": "alice"])))
    }

    @Test func failureMessageIsolatesUnknownErrorsFromSecretInputs() {
        let unreadable = SecretRequestClientError.api(
            statusCode: 422,
            code: "reference_unreadable",
            message: "Unlock 1Password and try again."
        )
        #expect(SecretRequestClientError.safeFailureMessage(for: unreadable) == "Unlock 1Password and try again.")

        let transport = GatewayClientError.invalidPayload("super-secret-value-leaked-in-decode")
        let safe = SecretRequestClientError.safeFailureMessage(for: transport)
        #expect(!safe.contains("super-secret-value-leaked-in-decode"))
    }

    @Test func localizationKeysExistForBothEnglishAndChinese() {
        let tokenKeys = [
            "secret_input_mode_value", "secret_input_mode_one_password", "secret_input_mode_label",
            "secret_privacy_tool", "secret_privacy_file_single", "secret_privacy_file_multi"
        ]
        let chineseKeys = [
            "安全保存", "显示凭据", "隐藏凭据", "已安全保存并保持私密", "请求已结束", "无法提交凭据，请重试"
        ]
        for language in ["zh-Hans", "en"] {
            let locale = Locale(identifier: language)
            for key in tokenKeys {
                #expect(AppLocalization.string(key, locale: locale) != key, "Missing \(language) localization for \(key)")
            }
        }
        let english = Locale(identifier: "en")
        let chinese = Locale(identifier: "zh-Hans")
        for key in chineseKeys {
            #expect(AppLocalization.string(key, locale: english) != key, "Missing en localization for \(key)")
            #expect(!AppLocalization.string(key, locale: chinese).isEmpty)
        }
    }
}

@MainActor
struct SecretRequestLifecycleTests {
    @Test func assistantStateLoadsAndClearsOnDraftSwitch() async {
        let state = AssistantState()
        let conversation = makeSecretConversation()
        let stub = SecretRequestGatewayStub(
            fetchedRequests: [
                makeSecretRequest(requestId: "req-1", status: .pending, supportsReference: false),
                makeSecretRequest(requestId: "req-0", status: .saved, supportsReference: false)
            ]
        )

        await state.loadConversation(conversation, using: stub)
        #expect(state.secretRequests.count == 2)
        #expect(state.pendingSecretRequests.map(\.requestId) == ["req-1"])
        #expect(state.answeredSecretRequests.map(\.requestId) == ["req-0"])
        #expect(state.activePendingSecretRequest?.supportsReference == false)

        await state.loadConversation(.draft(agentId: "main"), using: stub)
        #expect(state.secretRequests.isEmpty)
        #expect(state.secretRequestErrors.isEmpty)
    }

    @Test func streamSecretRequestTriggersAuthoritativeGET() async {
        let state = AssistantState()
        let conversation = makeSecretConversation()
        let stub = SecretRequestGatewayStub(
            fetchedRequests: [],
            activeRun: ActiveRun(active: true, runId: "run-1"),
            streamEvents: [
                RunStreamEvent(
                    name: "secret_request", sequence: 1, messageId: nil, delta: nil,
                    offset: nil, status: nil, errorMessage: nil, toolName: "request_secret", stage: nil
                ),
                RunStreamEvent(
                    name: "run_end", sequence: 2, messageId: nil, delta: nil,
                    offset: nil, status: "suspended", errorMessage: nil, toolName: nil, stage: nil
                )
            ]
        )
        await stub.setFetchedOnSubsequentCalls([
            makeSecretRequest(requestId: "req-masked", status: .pending, supportsReference: false)
        ])

        await state.loadConversation(conversation, using: stub)
        try? await Task.sleep(for: .milliseconds(50))

        #expect(state.activePendingSecretRequest?.requestId == "req-masked")
        #expect(state.activePendingSecretRequest?.supportsReference == false)
        #expect(state.activePendingSecretRequest?.canUseReference == false)
    }

    @Test func referenceUnreadable422KeepsRequestPendingAndSetsError() async {
        let state = AssistantState()
        let conversation = makeSecretConversation()
        let pending = makeSecretRequest(requestId: "req-422", status: .pending, supportsReference: true)
        let stub = SecretRequestGatewayStub(
            fetchedRequests: [pending],
            respondError: SecretRequestClientError.api(
                statusCode: 422,
                code: "reference_unreadable",
                message: "Could not read the secret from 1Password."
            )
        )

        await state.loadConversation(conversation, using: stub)
        let accepted = await state.respondToSecretRequest(
            pending,
            submission: .save(reference: SecretReference(provider: "one_password", reference: "op://V/I/f")),
            in: conversation,
            using: stub
        )

        #expect(!accepted)
        #expect(state.activePendingSecretRequest?.requestId == "req-422")
        #expect(state.activePendingSecretRequest?.status == .pending)
        #expect(state.secretRequestErrors["req-422"] == "Could not read the secret from 1Password.")
    }

    @Test func agentStopped409RefreshesCancelledStatusAndKeepsInputsCleared() async {
        let state = AssistantState()
        let conversation = makeSecretConversation()
        let pending = makeSecretRequest(requestId: "req-409", status: .pending, supportsReference: false)
        let cancelled = makeSecretRequest(requestId: "req-409", status: .cancelled, supportsReference: false)
        let stub = SecretRequestGatewayStub(
            fetchedRequests: [pending],
            respondError: SecretRequestClientError.api(
                statusCode: 409,
                code: "agent_stopped",
                message: "Request was cancelled"
            )
        )
        await stub.setFetchedOnSubsequentCalls([cancelled])

        await state.loadConversation(conversation, using: stub)
        let accepted = await state.respondToSecretRequest(
            pending,
            submission: .save(value: "secret-123"),
            in: conversation,
            using: stub
        )

        #expect(accepted)
        #expect(state.activePendingSecretRequest == nil)
        #expect(state.answeredSecretRequests.first?.status == .cancelled)
        #expect(state.secretRequestErrors["req-409"] == nil)
    }

    @Test func saveUpdatesStateAndRecordsSubmission() async {
        let state = AssistantState()
        let conversation = makeSecretConversation()
        let pending = makeSecretRequest(requestId: "req-save", status: .pending, supportsReference: false)
        let saved = makeSecretRequest(requestId: "req-save", status: .saved, supportsReference: false)
        let stub = SecretRequestGatewayStub(fetchedRequests: [pending], respondResult: saved)

        await state.loadConversation(conversation, using: stub)
        let accepted = await state.respondToSecretRequest(
            pending,
            submission: .save(value: "tok-abc"),
            in: conversation,
            using: stub
        )

        #expect(accepted)
        #expect(state.activePendingSecretRequest == nil)
        #expect(state.answeredSecretRequests.map(\.status) == [.saved])
        #expect(await stub.recordedSubmissions() == [.save(value: "tok-abc")])
    }

    @Test func respondToSecretRequestDoesNotLeakAcrossConversationSwitch() async {
        let state = AssistantState()
        let convA = makeSecretConversation(id: "conv-a", transcriptId: "transcript-a")
        let convB = makeSecretConversation(id: "conv-b", transcriptId: "transcript-b")
        let pendingA = makeSecretRequest(requestId: "req-a", conversationId: "conv-a", status: .pending)
        let savedA = makeSecretRequest(requestId: "req-a", conversationId: "conv-a", status: .saved)
        let gate = SecretRespondGate()
        let stubA = SecretRequestGatewayStub(fetchedRequests: [pendingA], respondResult: savedA, respondGate: gate)
        let stubB = SecretRequestGatewayStub(fetchedRequests: [])

        await state.loadConversation(convA, using: stubA)
        let submitTask = Task {
            await state.respondToSecretRequest(pendingA, submission: .save(value: "secret-a"), in: convA, using: stubA)
        }
        await gate.waitUntilEntered()
        await state.loadConversation(convB, using: stubB)
        await gate.release()

        let accepted = await submitTask.value
        #expect(!accepted)
        #expect(state.secretRequests.isEmpty)
        #expect(state.answeredSecretRequests.isEmpty)
        #expect(state.activePendingSecretRequest == nil)
        #expect(state.secretRequestErrors.isEmpty)
    }

    @Test func respondToSecretRequestErrorDoesNotLeakAcrossConversationSwitch() async {
        let state = AssistantState()
        let convA = makeSecretConversation(id: "conv-a", transcriptId: "transcript-a")
        let convB = makeSecretConversation(id: "conv-b", transcriptId: "transcript-b")
        let pendingA = makeSecretRequest(requestId: "req-a", conversationId: "conv-a", status: .pending)
        let gate = SecretRespondGate()
        let stubA = SecretRequestGatewayStub(
            fetchedRequests: [pendingA],
            respondError: SecretRequestClientError.api(statusCode: 422, code: "reference_unreadable", message: "Unlock 1Password"),
            respondGate: gate
        )
        let stubB = SecretRequestGatewayStub(fetchedRequests: [])

        await state.loadConversation(convA, using: stubA)
        let submitTask = Task {
            await state.respondToSecretRequest(pendingA, submission: .save(value: "secret-a"), in: convA, using: stubA)
        }
        await gate.waitUntilEntered()
        await state.loadConversation(convB, using: stubB)
        await gate.release()

        let accepted = await submitTask.value
        #expect(!accepted)
        #expect(state.secretRequests.isEmpty)
        #expect(state.secretRequestErrors.isEmpty)
    }

    @Test func activePollClearsPendingAndReconcilesResumedRunWhenSavedCrossClient() async throws {
        let state = AssistantState()
        state.secretRequestPollInterval = .milliseconds(25)
        let conversation = makeSecretConversation()
        let pending = makeSecretRequest(requestId: "req-poll", status: .pending)
        let saved = makeSecretRequest(requestId: "req-poll", status: .saved)
        let stub = SecretRequestGatewayStub(
            fetchedRequests: [pending],
            streamEvents: [
                RunStreamEvent(name: "assistant_delta", sequence: 1, messageId: "msg-resumed",
                               delta: "Resumed reply", offset: 0, status: nil, errorMessage: nil, toolName: nil, stage: nil),
                RunStreamEvent(name: "run_end", sequence: 2, messageId: nil,
                               delta: nil, offset: nil, status: "success", errorMessage: nil, toolName: nil, stage: nil)
            ]
        )

        await state.loadConversation(conversation, using: stub)
        defer { state.pauseConversation() }
        #expect(state.runID == nil)
        #expect(state.activePendingSecretRequest?.requestId == "req-poll")

        await stub.setHistoryMessages([
            WireMessage(id: "msg-resumed", messageId: nil, turnId: "run-2", role: "assistant",
                        content: .text("Resumed reply"), deliveries: nil, rawContent: nil,
                        toolCalls: nil, attachments: nil, media: nil, metadata: nil)
        ])
        await stub.setActiveRun(ActiveRun(active: true, runId: "run-2"))
        await stub.setFetchedOnSubsequentCalls([saved])

        for _ in 0 ..< 80 {
            if state.activePendingSecretRequest == nil, state.messages.last?.text == "Resumed reply" {
                break
            }
            try await Task.sleep(for: .milliseconds(20))
        }

        #expect(state.activePendingSecretRequest == nil)
        #expect(state.answeredSecretRequests.map(\.status) == [.saved])
        #expect(state.messages.last?.text == "Resumed reply")
    }

    @Test func suggestionChangedRefreshesPendingSecretRequestAndReconcilesCancellation() async throws {
        let state = AssistantState()
        let conversation = makeSecretConversation()
        let pending = makeSecretRequest(requestId: "req-cancel", status: .pending)
        let cancelled = makeSecretRequest(requestId: "req-cancel", status: .cancelled)
        let taskResultStream = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        let stub = SecretRequestGatewayStub(
            fetchedRequests: [pending],
            taskResultStream: taskResultStream.stream
        )

        await state.loadConversation(conversation, using: stub)
        #expect(state.runID == nil)
        #expect(state.activePendingSecretRequest?.requestId == "req-cancel")

        let observer = Task {
            await state.observeTaskResults(in: conversation, using: stub)
        }
        defer {
            observer.cancel()
            taskResultStream.continuation.finish()
            state.pauseConversation()
        }

        try await Task.sleep(for: .milliseconds(30))
        await stub.setHistoryMessages([
            WireMessage(id: "msg-cancel", messageId: nil, turnId: "turn-2", role: "assistant",
                        content: .text("Cancelled by user"), deliveries: nil, rawContent: nil,
                        toolCalls: nil, attachments: nil, media: nil, metadata: nil)
        ])
        await stub.setFetchedOnSubsequentCalls([cancelled])
        taskResultStream.continuation.yield(RunStreamEvent(
            name: "session.next-turn-suggestion.changed",
            sequence: 1, messageId: nil, delta: nil, offset: nil,
            status: nil, errorMessage: nil, toolName: nil, stage: nil
        ))

        for _ in 0 ..< 150 {
            if state.activePendingSecretRequest == nil, state.messages.last?.text == "Cancelled by user" {
                break
            }
            try await Task.sleep(for: .milliseconds(25))
        }

        #expect(state.activePendingSecretRequest == nil)
        #expect(state.answeredSecretRequests.map(\.status) == [.cancelled])
        #expect(state.messages.last?.text == "Cancelled by user")
    }
}

private func secretResumeEvents(messageId: String, text: String) -> [RunStreamEvent] {
    [
        RunStreamEvent(name: "assistant_delta", sequence: 1, messageId: messageId, delta: text,
                       offset: 0, status: nil, errorMessage: nil, toolName: nil, stage: nil),
        RunStreamEvent(name: "run_end", sequence: 2, messageId: nil, delta: nil, offset: nil,
                       status: "success", errorMessage: nil, toolName: nil, stage: nil)
    ]
}

@MainActor
struct SecretRequestConcurrencyTests {
    @Test func activePollReconcilesResumedRunAcrossConcurrentRealtimeSubscribedRefresh() async throws {
        let state = AssistantState()
        state.secretRequestPollInterval = .milliseconds(25)
        let conversation = makeSecretConversation()
        let pending = makeSecretRequest(requestId: "req-poll-race", status: .pending)
        let saved = makeSecretRequest(requestId: "req-poll-race", status: .saved)
        let taskResultStream = AsyncThrowingStream<RunStreamEvent, Error>.makeStream()
        let activeRunGate = SecretRespondGate()
        let stub = SecretRequestGatewayStub(
            fetchedRequests: [pending],
            streamEvents: secretResumeEvents(messageId: "msg-resumed", text: "Resumed reply"),
            taskResultStream: taskResultStream.stream
        )

        await state.loadConversation(conversation, using: stub)
        let observer = Task { await state.observeTaskResults(in: conversation, using: stub) }
        defer {
            observer.cancel()
            taskResultStream.continuation.finish()
            state.pauseConversation()
        }

        while await stub.secretRequestFetchCount() < 2 {
            try await Task.sleep(for: .milliseconds(5))
        }
        await stub.setHistoryMessages([
            WireMessage(id: "msg-resumed", messageId: nil, turnId: "run-2", role: "assistant", content: .text("Resumed reply"),
                        deliveries: nil, rawContent: nil, toolCalls: nil, attachments: nil, media: nil, metadata: nil)
        ])
        await stub.setActiveRun(ActiveRun(active: true, runId: "run-2"))
        await stub.setActiveRunGate(activeRunGate)
        await stub.setFetchedOnSubsequentCalls([saved])

        await activeRunGate.waitUntilEntered()
        #expect(state.activePendingSecretRequest == nil)
        let fetchesAtSuspension = await stub.secretRequestFetchCount()
        taskResultStream.continuation.yield(RunStreamEvent(
            name: "realtime.subscribed", sequence: 1, messageId: nil, delta: nil,
            offset: nil, status: nil, errorMessage: nil, toolName: nil, stage: nil
        ))
        while await stub.secretRequestFetchCount() == fetchesAtSuspension {
            try await Task.sleep(for: .milliseconds(5))
        }
        await state.refreshSecretRequests(for: conversation, using: stub)
        await stub.setActiveRunGate(nil)
        await activeRunGate.release()

        for _ in 0 ..< 80 where state.messages.last?.text != "Resumed reply" {
            try await Task.sleep(for: .milliseconds(20))
        }
        #expect(state.activePendingSecretRequest == nil)
        #expect(state.answeredSecretRequests.map(\.status) == [.saved])
        #expect(state.messages.last?.text == "Resumed reply")
    }

    @Test func stale409RefreshOnConversationADoesNotCancelActivePollOnConversationB() async throws {
        let state = AssistantState()
        state.secretRequestPollInterval = .seconds(60)
        let convA = makeSecretConversation(id: "conv-a", transcriptId: "transcript-a")
        let convB = makeSecretConversation(id: "conv-b", transcriptId: "transcript-b")
        let pendingA = makeSecretRequest(requestId: "req-a", conversationId: "conv-a", status: .pending)
        let pendingB = makeSecretRequest(requestId: "req-b", conversationId: "conv-b", status: .pending)
        let savedB = makeSecretRequest(requestId: "req-b", conversationId: "conv-b", status: .saved)
        let fetchGateA = SecretRespondGate()
        let stubA = SecretRequestGatewayStub(
            fetchedRequests: [pendingA],
            respondError: SecretRequestClientError.api(statusCode: 409, code: "already_answered", message: "Already answered")
        )
        let stubB = SecretRequestGatewayStub(
            fetchedRequests: [pendingB],
            streamEvents: secretResumeEvents(messageId: "msg-b-resumed", text: "Conv B resumed")
        )

        await state.loadConversation(convA, using: stubA)
        await stubA.setSecretRequestFetchGate(fetchGateA)
        let submitTask = Task {
            await state.respondToSecretRequest(pendingA, submission: .save(value: "secret-a"), in: convA, using: stubA)
        }
        await fetchGateA.waitUntilEntered()

        state.secretRequestPollInterval = .milliseconds(25)
        await state.loadConversation(convB, using: stubB)
        defer { state.pauseConversation() }
        #expect(state.activePendingSecretRequest?.requestId == "req-b")
        while await stubB.secretRequestFetchCount() < 2 {
            try await Task.sleep(for: .milliseconds(5))
        }

        await stubA.setSecretRequestFetchGate(nil)
        await fetchGateA.release()
        let accepted = await submitTask.value
        #expect(!accepted)
        #expect(state.activePendingSecretRequest?.requestId == "req-b")

        let fetchesBeforeTransition = await stubB.secretRequestFetchCount()
        await stubB.setHistoryMessages([
            WireMessage(id: "msg-b-resumed", messageId: nil, turnId: "run-b2", role: "assistant", content: .text("Conv B resumed"),
                        deliveries: nil, rawContent: nil, toolCalls: nil, attachments: nil, media: nil, metadata: nil)
        ])
        await stubB.setActiveRun(ActiveRun(active: true, runId: "run-b2"))
        await stubB.setFetchedOnSubsequentCalls([savedB])

        for _ in 0 ..< 80 where state.messages.last?.text != "Conv B resumed" {
            try await Task.sleep(for: .milliseconds(20))
        }
        #expect(await stubB.secretRequestFetchCount() > fetchesBeforeTransition)
        #expect(state.activePendingSecretRequest == nil)
        #expect(state.answeredSecretRequests.map(\.requestId) == ["req-b"])
        #expect(state.answeredSecretRequests.map(\.status) == [.saved])
        #expect(state.messages.last?.text == "Conv B resumed")
    }

    @Test func cancelledRefreshDoesNotCancelActivePollOnSameConversation() async throws {
        let state = AssistantState()
        state.secretRequestPollInterval = .milliseconds(150)
        let conversation = makeSecretConversation()
        let pending = makeSecretRequest(requestId: "req-same", status: .pending)
        let saved = makeSecretRequest(requestId: "req-same", status: .saved)
        let fetchGate = SecretRespondGate()
        let stub = SecretRequestGatewayStub(
            fetchedRequests: [pending],
            streamEvents: [
                RunStreamEvent(name: "assistant_delta", sequence: 1, messageId: "msg-same-resumed", delta: "Same conv resumed",
                               offset: 0, status: nil, errorMessage: nil, toolName: nil, stage: nil),
                RunStreamEvent(name: "run_end", sequence: 2, messageId: nil, delta: nil, offset: nil,
                               status: "success", errorMessage: nil, toolName: nil, stage: nil)
            ]
        )

        await state.loadConversation(conversation, using: stub)
        defer { state.pauseConversation() }
        await stub.setSecretRequestFetchGate(fetchGate)
        let observerTask = Task {
            await state.refreshSecretRequests(for: conversation, using: stub)
        }
        await fetchGate.waitUntilEntered()
        observerTask.cancel()
        await stub.setSecretRequestFetchGate(nil)
        await fetchGate.release()
        await observerTask.value

        let fetchesAfterCancel = await stub.secretRequestFetchCount()
        await stub.setHistoryMessages([
            WireMessage(id: "msg-same-resumed", messageId: nil, turnId: "run-2", role: "assistant", content: .text("Same conv resumed"),
                        deliveries: nil, rawContent: nil, toolCalls: nil, attachments: nil, media: nil, metadata: nil)
        ])
        await stub.setActiveRun(ActiveRun(active: true, runId: "run-2"))
        await stub.setFetchedOnSubsequentCalls([saved])

        for _ in 0 ..< 80 where state.messages.last?.text != "Same conv resumed" {
            try await Task.sleep(for: .milliseconds(25))
        }
        #expect(await stub.secretRequestFetchCount() > fetchesAfterCancel)
        #expect(state.activePendingSecretRequest == nil)
        #expect(state.answeredSecretRequests.map(\.status) == [.saved])
        #expect(state.messages.last?.text == "Same conv resumed")
    }

    @Test func switchingConversationsDuringResumeClearsIsSendingAndAllowsSendingOnNewConversation() async {
        let state = AssistantState()
        let convA = makeSecretConversation(id: "conv-a", transcriptId: "transcript-a")
        let convB = makeSecretConversation(id: "conv-b", transcriptId: "transcript-b")
        let pendingA = makeSecretRequest(requestId: "req-a", conversationId: "conv-a", status: .pending)
        let savedA = makeSecretRequest(requestId: "req-a", conversationId: "conv-a", status: .saved)
        let activeRunGateA = SecretRespondGate()
        let stubA = SecretRequestGatewayStub(fetchedRequests: [pendingA], respondResult: savedA)
        let stubB = SecretRequestGatewayStub(fetchedRequests: [])

        await state.loadConversation(convA, using: stubA)
        await stubA.setActiveRunGate(activeRunGateA)
        let submitTask = Task {
            await state.respondToSecretRequest(pendingA, submission: .save(value: "secret-a"), in: convA, using: stubA)
        }
        await activeRunGateA.waitUntilEntered()
        #expect(state.isSending)

        await state.loadConversation(convB, using: stubB)
        #expect(!state.isSending)

        await stubA.setActiveRunGate(nil)
        await activeRunGateA.release()
        let accepted = await submitTask.value
        #expect(accepted)
        #expect(!state.isSending)

        let sent = await state.send("hi", to: convB, using: stubB)
        #expect(sent != nil)
        #expect(sent?.id == convB.id)
        #expect(!state.isSending)
    }
}
