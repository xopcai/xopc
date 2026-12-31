// swiftlint:disable file_length
import Foundation
import Testing
@testable import XopcMobile

struct BrowserInteractionModelsTests {
    private static var interactionsJSON: String {
        """
        {
          "inputForms": [
            {
              "formId": "form-login-1",
              "conversationId": "conv-1",
              "runId": "run-1",
              "toolCallId": "tc-1",
              "revision": 2,
              "title": "登录 12306",
              "message": "请选择已保存账号或直接填写",
              "siteOrigin": "https://kyfw.12306.cn",
              "siteHost": "kyfw.12306.cn",
              "category": "credential",
              "mode": "selection",
              "status": "init",
              "saveOffered": true,
              "pickedSummary": [
                { "label": "账号", "hint": "138****1234", "detail": "kyfw.12306.cn" }
              ],
              "expiresAt": 1767200900000,
              "createdAt": 1767200000000,
              "updatedAt": 1767200100000
            }
          ],
          "takeovers": [
            {
              "assistanceId": "tk-pay-1",
              "conversationId": "conv-1",
              "runId": "run-1",
              "toolCallId": "tc-2",
              "revision": 1,
              "kind": "payment",
              "title": "确认支付订单",
              "message": "请核对金额后亲自完成支付",
              "amountText": "¥553.00",
              "phase": "pending",
              "site": "kyfw.12306.cn",
              "url": "https://kyfw.12306.cn/otn/pay",
              "driver": "playwright",
              "browserSessionId": "sess-1",
              "expiresAt": 1767200900000,
              "createdAt": 1767200050000,
              "updatedAt": 1767200050000
            }
          ]
        }
        """
    }

    @Test func decodesConversationInteractionsPayloadAndStartData() throws {
        let json = Self.interactionsJSON

        let payload = try JSONDecoder().decode(ConversationBrowserInteractionsPayload.self, from: Data(json.utf8))
        #expect(payload.inputForms.count == 1)
        let form = try #require(payload.inputForms.first)
        #expect(form.formId == "form-login-1")
        #expect(form.category == .credential)
        #expect(form.mode == .selection)
        #expect(form.status == .initial)
        #expect(form.isInit)
        #expect(form.pickedSummary?.first?.hint == "138****1234")

        #expect(payload.takeovers.count == 1)
        let takeover = try #require(payload.takeovers.first)
        #expect(takeover.assistanceId == "tk-pay-1")
        #expect(takeover.kind == .payment)
        #expect(takeover.phase == .pending)
        #expect(takeover.amountText == "¥553.00")
        #expect(takeover.isOpen)
        #expect(takeover.previewStatus.mode == .managed)
        #expect(takeover.previewStatus.assistanceCategory == .payment)
    }

    @Test func encodesAllSubmitPayloadModesCorrectly() throws {
        let directData = try JSONEncoder().encode(
            BrowserInputSubmitPayload.direct(values: ["u": "alice", "p": " s3cr3t "], saveToVault: true)
        )
        let directObj = try #require(try JSONSerialization.jsonObject(with: directData) as? [String: Any])
        #expect(directObj["mode"] as? String == "direct")
        #expect((directObj["values"] as? [String: String])?["p"] == " s3cr3t ")
        #expect(directObj["saveToVault"] as? Bool == true)

        let savedData = try JSONEncoder().encode(
            BrowserInputSubmitPayload.saved(itemId: "cred-1", expectedRevision: 3, isTotp: true)
        )
        let savedObj = try #require(try JSONSerialization.jsonObject(with: savedData) as? [String: Any])
        #expect(savedObj["mode"] as? String == "saved")
        #expect(savedObj["itemId"] as? String == "cred-1")
        #expect(savedObj["expectedRevision"] as? Int == 3)
        #expect(savedObj["isTotp"] as? Bool == true)

        let bindData = try JSONEncoder().encode(
            BrowserInputSubmitPayload.bindCredential(credentialId: "gen-7", expectedRevision: 2)
        )
        let bindObj = try #require(try JSONSerialization.jsonObject(with: bindData) as? [String: Any])
        #expect(bindObj["mode"] as? String == "bind_credential")
        #expect(bindObj["credentialId"] as? String == "gen-7")
        #expect(bindObj["expectedRevision"] as? Int == 2)

        let selData = try JSONEncoder().encode(
            BrowserInputSubmitPayload.selections([
                BrowserInputSelectionChoice(pageId: "phone", optionId: "vault:p1:r1")
            ])
        )
        let selObj = try #require(try JSONSerialization.jsonObject(with: selData) as? [String: Any])
        #expect(selObj["mode"] as? String == "selections")
        let list = try #require(selObj["selections"] as? [[String: String]])
        #expect(list.first?["pageId"] == "phone")
        #expect(list.first?["optionId"] == "vault:p1:r1")
    }

    @Test func validatesFieldsMatchingGatewayContract() {
        let passwordField = BrowserInputFieldDefinition(
            key: "pw", purpose: .password, control: .secret, label: "Password", required: true, maxLength: 10
        )
        // Whitespace is preserved for passwords, so a single space is non-empty and valid.
        #expect(BrowserInputFieldValidator.validate(field: passwordField, value: " ").ok)
        #expect(BrowserInputFieldValidator.validate(field: passwordField, value: "").code == .required)
        #expect(BrowserInputFieldValidator.validate(field: passwordField, value: "01234567890").code == .valueTooLong)
        #expect(BrowserInputFieldValidator.validate(field: passwordField, value: "abc\0def").code == .invalidChars)

        let nameField = BrowserInputFieldDefinition(
            key: "name", purpose: .name, control: .text, label: "Name", required: true
        )
        // Non-credential fields trim whitespace before checking required.
        #expect(BrowserInputFieldValidator.validate(field: nameField, value: "   ").code == .required)
        #expect(BrowserInputFieldValidator.validate(field: nameField, value: "Alice").ok)

        let emailField = BrowserInputFieldDefinition(
            key: "email", purpose: .email, control: .text, label: "Email", required: true
        )
        #expect(BrowserInputFieldValidator.validate(field: emailField, value: "user@example.com").ok)
        #expect(BrowserInputFieldValidator.validate(field: emailField, value: " user@example.com").code == .invalidEmail)
        #expect(BrowserInputFieldValidator.validate(field: emailField, value: "user@bad..com").code == .invalidEmail)

        let dateField = BrowserInputFieldDefinition(
            key: "dob", purpose: .date, control: .date, label: "Date", required: true
        )
        #expect(BrowserInputFieldValidator.validate(field: dateField, value: "2026-04-15").ok)
        #expect(BrowserInputFieldValidator.validate(field: dateField, value: "2026/04/15").code == .invalidDate)

        let choiceField = BrowserInputFieldDefinition(
            key: "seat", purpose: .choice, control: .choice, label: "Seat", required: true, options: ["Window", "Aisle"]
        )
        #expect(BrowserInputFieldValidator.validate(field: choiceField, value: "Window").ok)
        #expect(BrowserInputFieldValidator.validate(field: choiceField, value: "Middle").code == .invalidChoice)
    }
}

extension BrowserInteractionModelsTests {
    private static var formFrameJSON: String {
        """
        {
          "protocolVersion": 2,
          "kind": "realtime.event",
          "payload": {
            "topic": "session:conv-9",
            "seq": 4,
            "event": "browser_input_form",
            "data": {
              "formId": "form-rt-1",
              "conversationId": "conv-9",
              "runId": "run-9",
              "toolCallId": "tc-9",
              "revision": 1,
              "title": "输入验证码",
              "siteOrigin": "https://example.com",
              "siteHost": "example.com",
              "category": "credential",
              "mode": "form",
              "status": "init",
              "saveOffered": false,
              "expiresAt": 1767200900000,
              "createdAt": 1767200000000,
              "updatedAt": 1767200000000
            }
          }
        }
        """
    }

    @Test func decodesRealtimeBrowserInteractionFramesOnSessionTopic() throws {
        let formFrameJSON = Self.formFrameJSON
        let formFrame = try JSONDecoder().decode(RealtimeServerFrame.self, from: Data(formFrameJSON.utf8))
        let formEvent = try #require(formFrame.runEvent)
        #expect(formEvent.name == "browser_input_form")
        #expect(formEvent.browserInputForm?.formId == "form-rt-1")

        let takeoverFrameJSON = """
        {
          "protocolVersion": 2,
          "kind": "realtime.event",
          "payload": {
            "topic": "session:conv-9",
            "seq": 5,
            "event": "browser_takeover",
            "data": {
              "assistanceId": "tk-rt-1",
              "conversationId": "conv-9",
              "runId": "run-9",
              "toolCallId": "tc-10",
              "revision": 2,
              "kind": "login",
              "title": "扫码登录",
              "message": "请使用手机扫码登录",
              "phase": "controlling",
              "site": "example.com",
              "browserSessionId": "sess-9",
              "expiresAt": 1767200900000,
              "createdAt": 1767200000000,
              "updatedAt": 1767200100000
            }
          }
        }
        """
        let tkFrame = try JSONDecoder().decode(RealtimeServerFrame.self, from: Data(takeoverFrameJSON.utf8))
        let tkEvent = try #require(tkFrame.runEvent)
        #expect(tkEvent.name == "browser_takeover")
        #expect(tkEvent.browserTakeover?.assistanceId == "tk-rt-1")
        #expect(tkEvent.browserTakeover?.phase == .controlling)
    }

    private static var vaultJSON: String {
        """
        {
          "logins": [
            {
              "id": "login-1",
              "label": "GitHub",
              "usernameHint": "dev***@example.com",
              "origin": "https://github.com",
              "policy": "ask",
              "sensitiveOrigin": false,
              "hasTotp": true
            }
          ],
          "credentials": [
            {
              "id": "cred-1",
              "revision": 2,
              "title": "公司邮箱",
              "owner": "本人",
              "accountHint": "li***@corp.test",
              "website": "mail.corp.test",
              "hasPassword": true,
              "hasTotp": false,
              "createdAt": 1767200000000,
              "updatedAt": 1767200100000
            }
          ],
          "personalInfo": [
            {
              "id": "pi-1",
              "revision": 1,
              "detailKind": "phone",
              "owner": "本人",
              "valueHint": "138****5678",
              "createdAt": 1767200000000,
              "updatedAt": 1767200000000
            },
            {
              "id": "pi-2",
              "revision": 1,
              "detailKind": "custom",
              "fieldLabel": "工号",
              "valueHint": "E10***",
              "createdAt": 1767200000000,
              "updatedAt": 1767200000000
            }
          ],
          "canManage": true,
          "keyProtection": {
            "backend": "os_keychain",
            "detail": "Protected by Keychain"
          }
        }
        """
    }

    @Test func decodesUnifiedThreeTypeVaultItemsPayload() throws {
        let json = Self.vaultJSON

        let payload = try JSONDecoder().decode(BrowserVaultItemsPayload.self, from: Data(json.utf8))
        #expect(payload.logins.count == 1)
        #expect(payload.credentials.count == 1)
        #expect(payload.credentials.first?.title == "公司邮箱")
        #expect(payload.personalInfo.count == 2)
        #expect(payload.personalInfo[0].detailKind == .phone)
        #expect(payload.personalInfo[1].detailKind == .custom)
        #expect(payload.personalInfo[1].resolvedTitle == "工号")
        #expect(payload.personalInfo[1].resolvedOwner == String(localized: "本人"))
    }
}

struct BrowserInteractionStateAndVaultTests {
    private static func makeForm(
        formID: String,
        conversationID: String = "c-1",
        revision: Int,
        status: BrowserInputFormStatus,
        createdAt: Int64
    ) -> BrowserInputFormView {
        BrowserInputFormView(
            formId: formID,
            conversationId: conversationID,
            runId: "r-1",
            toolCallId: "t-\(formID)",
            revision: revision,
            title: "Sign in",
            message: nil,
            siteOrigin: "https://example.com",
            siteHost: "example.com",
            category: .credential,
            mode: .form,
            status: status,
            outcome: status == .filled ? .submitted : nil,
            saveOffered: status == .initial,
            pickedSummary: status == .filled
                ? [BrowserInputPickedSummaryItem(label: "Account", hint: "a***@example.com")]
                : nil,
            expiresAt: 1000,
            createdAt: createdAt,
            updatedAt: createdAt + 50
        )
    }

    private static func makeTakeover(
        assistanceID: String,
        conversationID: String = "c-1",
        revision: Int,
        phase: BrowserTakeoverPhase,
        createdAt: Int64 = 120
    ) -> BrowserTakeoverView {
        BrowserTakeoverView(
            assistanceId: assistanceID,
            conversationId: conversationID,
            runId: "r-1",
            toolCallId: "t-\(assistanceID)",
            revision: revision,
            kind: .captcha,
            title: "Slide to verify",
            message: "Complete CAPTCHA",
            amountText: nil,
            phase: phase,
            site: "example.com",
            url: "https://example.com/verify",
            driver: "playwright",
            browserSessionId: "s-1",
            expiresAt: 1000,
            createdAt: createdAt,
            updatedAt: createdAt + 100
        )
    }

    @Test @MainActor func assistantStateUpsertsBrowserInteractionsWithRevisionGuard() {
        let state = AssistantState()
        let formV2 = Self.makeForm(formID: "f-1", revision: 2, status: .filled, createdAt: 100)
        let formV1Stale = Self.makeForm(formID: "f-1", revision: 1, status: .initial, createdAt: 100)

        state.upsertBrowserInputForm(formV2)
        state.upsertBrowserInputForm(formV1Stale)
        #expect(state.browserInputForms.count == 1)
        #expect(state.browserInputForms.first?.revision == 2)
        #expect(state.browserInputForms.first?.status == .filled)

        let tkV3 = Self.makeTakeover(assistanceID: "tk-1", revision: 3, phase: .completed)
        let tkV2Stale = Self.makeTakeover(assistanceID: "tk-1", revision: 2, phase: .controlling)

        state.upsertBrowserTakeover(tkV3)
        state.upsertBrowserTakeover(tkV2Stale)
        #expect(state.browserTakeovers.count == 1)
        #expect(state.browserTakeovers.first?.revision == 3)
        #expect(state.browserTakeovers.first?.phase == .completed)
        #expect(!state.hasActiveBrowserInteraction)
    }

    @Test @MainActor func upsertBrowserTakeoverDoesNotRegressFromCompleted() {
        let state = AssistantState()
        let completed = Self.makeTakeover(assistanceID: "tk-1", revision: 3, phase: .completed)
        let regressedControlling = Self.makeTakeover(assistanceID: "tk-1", revision: 4, phase: .controlling)
        let regressedPending = Self.makeTakeover(assistanceID: "tk-1", revision: 5, phase: .pending)
        let regressedInProgress = Self.makeTakeover(assistanceID: "tk-1", revision: 6, phase: .inProgress)

        state.upsertBrowserTakeover(completed)
        state.upsertBrowserTakeover(regressedControlling)
        state.upsertBrowserTakeover(regressedPending)
        state.upsertBrowserTakeover(regressedInProgress)

        #expect(state.browserTakeovers.count == 1)
        #expect(state.browserTakeovers.first?.phase == .completed)
        #expect(state.browserTakeovers.first?.revision == 3)
        #expect(!state.hasActiveBrowserInteraction)
    }

    @Test @MainActor func refreshBrowserInteractionsReconcilesSupersededTakeoversAndSortsForms() async {
        let conversation = ConversationSelection(summary: ConversationSummary(
            key: "c-1",
            agentId: "main",
            name: "Browser",
            status: "active",
            updatedAt: "2026-10-04T00:00:00Z",
            messageCount: 1,
            projectId: nil,
            transcriptId: "transcript-1"
        ))
        let state = AssistantState()
        var initialGateway = GatewayStub()
        initialGateway.browserInteractionsPayload = ConversationBrowserInteractionsPayload(
            inputForms: [],
            takeovers: [
                Self.makeTakeover(assistanceID: "tk-open", revision: 2, phase: .pending, createdAt: 100),
                Self.makeTakeover(assistanceID: "tk-done", revision: 4, phase: .completed, createdAt: 110)
            ]
        )
        await state.loadConversation(conversation, using: initialGateway)
        #expect(state.browserTakeovers.count == 2)

        var refreshedGateway = GatewayStub()
        refreshedGateway.browserInteractionsPayload = ConversationBrowserInteractionsPayload(
            inputForms: [
                Self.makeForm(formID: "f-late", revision: 1, status: .initial, createdAt: 300),
                Self.makeForm(formID: "f-early", revision: 1, status: .filled, createdAt: 100)
            ],
            takeovers: [
                Self.makeTakeover(assistanceID: "tk-new", revision: 1, phase: .pending, createdAt: 200)
            ]
        )
        await state.refreshBrowserInteractions(for: conversation, using: refreshedGateway)

        #expect(state.browserInputForms.map(\.formId) == ["f-early", "f-late"])

        let superseded = state.browserTakeovers.first { $0.assistanceId == "tk-open" }
        #expect(superseded?.phase == .expired)
        #expect(superseded?.revision == 3)

        let completed = state.browserTakeovers.first { $0.assistanceId == "tk-done" }
        #expect(completed?.phase == .completed)
        #expect(completed?.revision == 4)

        let active = state.browserTakeovers.first { $0.assistanceId == "tk-new" }
        #expect(active?.phase == .pending)
        #expect(active?.revision == 1)
    }

    @Test func vaultUpdatePayloadsPreserveEmptyStringsToClearNullableFields() throws {
        let clearCredentialBody = GatewayClient.normalizedUpdateGenericCredentialBody(
            BrowserVaultGenericCredentialDraft(
                revision: 2,
                title: "VPN",
                owner: "我",
                website: "   ",
                notes: ""
            )
        )
        let clearCredentialData = try JSONEncoder().encode(clearCredentialBody)
        let clearCredentialJSON = try #require(
            try JSONSerialization.jsonObject(with: clearCredentialData) as? [String: Any]
        )
        #expect(clearCredentialJSON["website"] as? String == "")
        #expect(clearCredentialJSON["notes"] as? String == "")

        let omitCredentialBody = GatewayClient.normalizedUpdateGenericCredentialBody(
            BrowserVaultGenericCredentialDraft(revision: 2, title: "VPN", website: nil, notes: nil)
        )
        let omitCredentialData = try JSONEncoder().encode(omitCredentialBody)
        let omitCredentialJSON = try #require(
            try JSONSerialization.jsonObject(with: omitCredentialData) as? [String: Any]
        )
        #expect(omitCredentialJSON["website"] == nil)
        #expect(omitCredentialJSON["notes"] == nil)

        let clearPersonalBody = GatewayClient.normalizedUpdatePersonalInfoBody(
            BrowserVaultPersonalInfoDraft(revision: 3, owner: "  ", fieldLabel: "")
        )
        let clearPersonalData = try JSONEncoder().encode(clearPersonalBody)
        let clearPersonalJSON = try #require(
            try JSONSerialization.jsonObject(with: clearPersonalData) as? [String: Any]
        )
        #expect(clearPersonalJSON["owner"] as? String == "")
        #expect(clearPersonalJSON["fieldLabel"] as? String == "")

        let omitPersonalBody = GatewayClient.normalizedUpdatePersonalInfoBody(
            BrowserVaultPersonalInfoDraft(revision: 3, owner: nil, fieldLabel: nil)
        )
        let omitPersonalData = try JSONEncoder().encode(omitPersonalBody)
        let omitPersonalJSON = try #require(
            try JSONSerialization.jsonObject(with: omitPersonalData) as? [String: Any]
        )
        #expect(omitPersonalJSON["owner"] == nil)
        #expect(omitPersonalJSON["fieldLabel"] == nil)
    }

    @Test func personalInfoSelfOwnerAndErrorFormattingCoverUpdatedCases() {
        #expect(BrowserVaultPersonalInfo.isSelfOwner(nil))
        #expect(BrowserVaultPersonalInfo.isSelfOwner(""))
        #expect(BrowserVaultPersonalInfo.isSelfOwner("我"))
        #expect(BrowserVaultPersonalInfo.isSelfOwner("本人"))
        #expect(BrowserVaultPersonalInfo.isSelfOwner("me"))
        #expect(BrowserVaultPersonalInfo.isSelfOwner("SELF"))
        #expect(!BrowserVaultPersonalInfo.isSelfOwner("配偶"))

        let staleFormError = BrowserInteractionClientError.api(
            statusCode: 409,
            code: "FORM_STALE",
            fieldKey: nil,
            message: "stale"
        )
        let takeoverClosedError = BrowserInteractionClientError.api(
            statusCode: 410,
            code: "TAKEOVER_CLOSED",
            fieldKey: nil,
            message: "closed"
        )
        let savedDetailError = BrowserInteractionClientError.api(
            statusCode: 409,
            code: "SAVED_DETAIL_UNAVAILABLE",
            fieldKey: nil,
            message: "changed"
        )
        let enLocale = Locale(identifier: "en")
        #expect(BrowserInteractionClientError.formattedMessage(for: staleFormError, locale: enLocale)
            == BrowserInteractionClientError.formattedMessage(for: takeoverClosedError, locale: enLocale))
        #expect(savedDetailError.isStaleVaultOption)
    }
}
