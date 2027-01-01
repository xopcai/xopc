import XCTest

/// Launch, verification and cleanup must target the same Gateway.
let uiTestGatewayURL = ProcessInfo.processInfo.environment["XOPC_E2E_GATEWAY_URL"] ?? "http://127.0.0.1:18790"

// swiftlint:disable file_length

@MainActor
// swiftlint:disable:next type_body_length
final class ParityAcceptanceUITests: XCTestCase {
    private var app: XCUIApplication!
    private var isolatedAutomationID: String?
    private var isolatedGatewayURL: URL?
    private var isolatedGatewayToken: String?
    private var createdNoteID: String?

    override func setUp() async throws {
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments += ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        if let token = ProcessInfo.processInfo.environment["XOPC_E2E_GATEWAY_TOKEN"] {
            app.launchEnvironment["XOPC_E2E_GATEWAY_TOKEN"] = token
        }
        app.launchEnvironment["XOPC_UI_TEST_LANGUAGE"] = "chinese"
        app.launchEnvironment["XOPC_UI_TEST_RESET_NAVIGATION"] = "1"
        app.launchEnvironment["XOPC_UI_TEST_SYNTHETIC_AUDIO"] = "1"
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = uiTestGatewayURL
        app.launch()
        XCTAssertTrue(app.buttons["chat-header-sidebar"].waitForExistence(timeout: 10))
    }

    override func tearDown() async throws {
        defer { app = nil }
        if let createdNoteID,
           let token = ProcessInfo.processInfo.environment["XOPC_E2E_GATEWAY_TOKEN"]
        {
            try await deleteNote(id: createdNoteID, token: token)
        }
        if let isolatedAutomationID, let isolatedGatewayURL, let isolatedGatewayToken {
            var request = URLRequest(url: isolatedGatewayURL.appending(path: "api/automations/\(isolatedAutomationID)"))
            request.httpMethod = "DELETE"
            request.setValue("Bearer \(isolatedGatewayToken)", forHTTPHeaderField: "Authorization")
            let (_, response) = try await URLSession.shared.data(for: request)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        }
    }

    func testP0ConversationAndAssistantShareComposerAndSidebarNavigation() {
        launchLayoutFixture()
        let conversations = app.buttons["bottom-tab-conversations"]
        XCTAssertTrue(conversations.waitForExistence(timeout: 8))
        if !conversations.isSelected {
            conversations.tap()
        }
        let field = app.textFields["assistant-chat-composer"]
        XCTAssertTrue(field.waitForExistence(timeout: 8))
        verifyDefaultBottomTabs()
        let sidebar = app.buttons["chat-header-sidebar"]
        let add = app.buttons["assistant-actions-toggle"]
        let voice = app.buttons["assistant-voice-toggle"]
        XCTAssertTrue(add.isHittable && voice.isHittable)
        XCTAssertLessThan(add.frame.midX, field.frame.midX)
        XCTAssertGreaterThan(voice.frame.midX, field.frame.midX)
        let tabs = app.descendants(matching: .any)["mobile-floating-tab-bar"].firstMatch
        let chatGap = tabs.frame.minY - add.frame.maxY
        let composerHeight = add.frame.height + 4
        let composerBottom = add.frame.maxY + 2
        let composerLeft = add.frame.minX - 8
        let composerRight = voice.frame.maxX + 8
        let composerFrame = CGRect(x: composerLeft, y: composerBottom - composerHeight,
                                   width: composerRight - composerLeft, height: composerHeight)
        XCTAssertEqual(composerHeight, 48, accuracy: 1)
        XCTAssertEqual(composerLeft - app.frame.minX, 12, accuracy: 1)
        XCTAssertEqual(chatGap, 8, accuracy: 1)
        capture("p0-conversation-compact")
        verifyConversationModelPicker()
        app.buttons["bottom-tab-ada"].tap()
        XCTAssertTrue(app.buttons["chat-header-assistant"].waitForExistence(timeout: 8))
        XCTAssertTrue(field.isHittable)
        XCTAssertLessThan(add.frame.midX, field.frame.midX)
        XCTAssertGreaterThan(voice.frame.midX, field.frame.midX)
        XCTAssertEqual(tabs.frame.minY - add.frame.maxY, chatGap, accuracy: 2)
        XCTAssertEqual(add.frame.maxY + 2, composerBottom, accuracy: 1)
        XCTAssertEqual(add.frame.minX - 8, composerLeft, accuracy: 1)
        XCTAssertEqual(voice.frame.maxX + 8, composerRight, accuracy: 1)
        capture("p0-assistant-compact")
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        XCTAssertGreaterThan(add.frame.midY, field.frame.midY)
        XCTAssertFalse(app.buttons["assistant-setting-model"].exists)
        capture("p0-assistant-keyboard")
        sidebar.tap()
        XCTAssertTrue(app.buttons["chat-sidebar-new"].waitForExistence(timeout: 5))
        app.dismissHomeSidebar()
        verifyDockSearch(composerFrame)
        verifySidebarSearchAndDraft(field: field, sidebar: sidebar)
    }

    private func verifyDockSearch(_ composerFrame: CGRect) {
        let notesTab = app.buttons["bottom-tab-notes"]
        notesTab.tap()
        XCTAssertTrue(notesTab.isSelected)
        capture("p0-notes-tab")
        app.buttons["bottom-tab-more"].tap()
        XCTAssertTrue(app.buttons["more-spaces"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["bottom-tab-more"].isSelected)
        assertDockSearchAligned(with: composerFrame)
        capture("p0-more-tab")
    }

    private func launchLayoutFixture() {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = ProcessInfo.processInfo.environment["XOPC_PARITY_FIXTURE_URL"] ?? "http://127.0.0.1:18791"
        app.launchEnvironment["XOPC_E2E_GATEWAY_TOKEN"] = "synthetic-layout-fixture"
        app.launch()
    }

    private func verifyDefaultBottomTabs() {
        for (id, title) in [("conversations", "对话"), ("ada", "Ada"), ("notes", "笔记"), ("more", "更多")] {
            let tab = app.buttons["bottom-tab-\(id)"]
            XCTAssertTrue(tab.exists)
            XCTAssertTrue(tab.isHittable)
            XCTAssertEqual(tab.label, title)
            XCTAssertGreaterThanOrEqual(tab.frame.height, 44)
        }
        assertFullWidthBottomTabs(["conversations", "ada", "notes", "more"])
    }

    private func verifyConversationModelPicker() {
        XCTAssertFalse(app.buttons["assistant-setting-model"].exists)
        app.buttons.matching(identifier: "chat-header-identity").firstMatch.tap()
        let model = app.buttons["assistant-option-model"]
        XCTAssertTrue(model.waitForExistence(timeout: 5))
        model.tap()
        XCTAssertTrue(app.navigationBars["模型"].waitForExistence(timeout: 5))
        let alternate = app.buttons["Second Fixture Model"]
        XCTAssertTrue(alternate.waitForExistence(timeout: 5))
        alternate.tap()
        let modelUpdated = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "exists == true AND value == %@", "Second Fixture Model"),
            object: model
        )
        XCTAssertEqual(XCTWaiter.wait(for: [modelUpdated], timeout: 5), .completed)
        app.buttons["sheet-close"].tap()
    }

    private func assertDockSearchAligned(with frame: CGRect) {
        let search = app.buttons["dock-search-open"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        XCTAssertEqual(search.frame.height, frame.height, accuracy: 1)
        XCTAssertEqual(search.frame.maxY, frame.maxY, accuracy: 1)
        XCTAssertEqual(search.frame.minX, frame.minX, accuracy: 1)
        XCTAssertEqual(search.frame.maxX, frame.maxX, accuracy: 1)
    }

    private func verifySidebarSearchAndDraft(field: XCUIElement, sidebar: XCUIElement) {
        app.buttons["bottom-tab-conversations"].tap()
        sidebar.tap()
        let search = app.buttons["chat-sidebar-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        let query = app.textFields["conversations-search-field"]
        XCTAssertTrue(query.waitForExistence(timeout: 5))
        query.tap()
        query.typeText("P0 query")
        XCTAssertEqual(query.value as? String, "P0 query")
        app.buttons["conversations-open-search-close"].tap()
        app.navigationBars.buttons["BackButton"].firstMatch.tap()
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        sidebar.tap()
        let connectApps = app.buttons["chat-sidebar-connect-apps"]
        XCTAssertTrue(connectApps.waitForExistence(timeout: 5))
        connectApps.tap()
        let closeConnectApps = app.buttons["connect-apps-close"]
        XCTAssertTrue(closeConnectApps.waitForExistence(timeout: 5))
        closeConnectApps.tap()
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        sidebar.tap()
        let recent = app.buttons["chat-sidebar-conversation-11111111-1111-4111-8111-111111111111"]
        XCTAssertTrue(recent.waitForExistence(timeout: 8))
        recent.tap()
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        sidebar.tap()
        app.buttons["chat-sidebar-new"].tap()
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        let tappable = XCTNSPredicateExpectation(predicate: NSPredicate(format: "hittable == true"), object: field)
        XCTAssertEqual(XCTWaiter.wait(for: [tappable], timeout: 8), .completed)
        field.tap()
        field.typeText("P0 draft")
        XCTAssertEqual(field.value as? String, "P0 draft")
        XCTAssertTrue(app.buttons["assistant-chat-send"].exists)
        capture("p0-conversation-draft")
    }

    func testCustomBottomTabsUseFullWidthWithTwoAndThreeItems() {
        let base = ProcessInfo.processInfo.environment["XOPC_PARITY_FIXTURE_URL"] ?? "http://127.0.0.1:18791"
        for count in [2, 3] {
            app.terminate()
            app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = base + "/bottom-tabs-\(count)"
            app.launch()
            let expected = Array(["ada", "conversations", "notes"].prefix(count))
            let navigation = app.descendants(matching: .any)["mobile-floating-tab-bar"].firstMatch
            let loaded = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                navigation.exists && navigation.buttons.count == count
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [loaded], timeout: 10), .completed)
            assertFullWidthBottomTabs(expected)
            capture("p0-bottom-tabs-\(count)")
        }
    }

    func testChatGalleryMultiSelect() throws {
        guard ProcessInfo.processInfo.environment["XOPC_E2E_PHOTO_FIXTURES"] == "1" else {
            throw XCTSkip("Seed the simulator photo library with two test images.")
        }
        app.buttons["assistant-actions-toggle"].tap()
        let gallery = app.buttons["照片"]
        XCTAssertTrue(gallery.waitForExistence(timeout: 5))
        gallery.tap()
        let photoLabel = NSPredicate(
            format: "label BEGINSWITH[c] %@ OR label BEGINSWITH %@ OR label BEGINSWITH %@",
            "Photo,", "照片，", "照片,"
        )
        let photos = app.images.matching(photoLabel)
        XCTAssertTrue(photos.element(boundBy: 1).waitForExistence(timeout: 8))
        let origin = app.coordinate(withNormalizedOffset: .zero)
        for index in 0 ..< 2 {
            let photo = photos.element(boundBy: index).frame
            origin.withOffset(CGVector(dx: photo.midX - app.frame.minX, dy: photo.midY - app.frame.minY)).tap()
        }
        let confirm = app.buttons.matching(
            NSPredicate(
                format: "(label BEGINSWITH %@ AND NOT label BEGINSWITH %@) OR label BEGINSWITH %@ OR label IN %@",
                "添加", "添加附件", "Add", ["完成", "Done"]
            )
        ).firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5))
        XCTAssertTrue(confirm.isEnabled)
        capture("chat-multi-photo-picker")
        let confirmFrame = confirm.frame
        origin.withOffset(CGVector(dx: confirmFrame.midX - app.frame.minX, dy: confirmFrame.midY - app.frame.minY)).tap()

        let removeButtons = app.buttons.matching(identifier: "assistant-attachment-remove")
        XCTAssertTrue(removeButtons.element(boundBy: 1).waitForExistence(timeout: 10))
        capture("chat-multi-photo-draft")
        removeButtons.firstMatch.tap()
        XCTAssertEqual(removeButtons.count, 1)
        removeButtons.firstMatch.tap()
        XCTAssertEqual(removeButtons.count, 0)
    }

    private func assertFullWidthBottomTabs(_ orderedIDs: [String], file: StaticString = #filePath, line: UInt = #line) {
        let frames = orderedIDs.map { app.buttons["bottom-tab-\($0)"].frame }
        XCTAssertEqual(frames.first?.minX ?? 0, app.frame.minX + 15, accuracy: 1, file: file, line: line)
        XCTAssertEqual(frames.last?.maxX ?? 0, app.frame.maxX - 15, accuracy: 1, file: file, line: line)
        for frame in frames {
            XCTAssertEqual(frame.width, frames[0].width, accuracy: 1, file: file, line: line)
        }
        let navigation = app.descendants(matching: .any)["mobile-floating-tab-bar"].firstMatch
        XCTAssertEqual(navigation.buttons.count, orderedIDs.count, file: file, line: line)
    }

    func testAssistantConversationAndComposerJourneys() {
        capture("01-assistant-home")
        openTab("对话")
        capture("02-conversations")
        openConversationWithMessages()
        capture("03-chat-detail")

        let moreButtons = app.buttons.matching(identifier: "更多")
        let more = moreButtons.firstMatch
        if more.waitForExistence(timeout: 5), more.isHittable {
            more.tap()
            capture("11-message-actions")
            app.buttons.matching(NSPredicate(format: "label == %@", "消息详情")).firstMatch.tap()
            XCTAssertTrue(app.descendants(matching: .any)["message-detail-content"].waitForExistence(timeout: 5))
            capture("12-message-detail")
            dismissSheet()
            more.tap()
            let execution = app.buttons["执行过程"]
            XCTAssertTrue(execution.waitForExistence(timeout: 5))
            execution.tap()
            XCTAssertTrue(app.navigationBars["执行过程"].waitForExistence(timeout: 5))
            capture("13-execution-process")
            let groupedSearch = app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "搜索网页")).firstMatch
            if groupedSearch.waitForExistence(timeout: 3) {
                groupedSearch.tap()
                capture("14-step-detail")
            }
            dismissSheet()
        }

        let add = app.buttons["assistant-actions-toggle"]
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        add.tap()
        capture("30-composer-actions")
        tapIfExists("关闭添加面板")
    }

    func testSlashCommandAndSkillPalette() {
        openNewConversation()
        let composer = app.textFields["assistant-chat-composer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 8))
        composer.tap()
        composer.typeText("/")
        let suggestion = app.buttons.matching(
            NSPredicate(format: "identifier BEGINSWITH %@", "composer-palette-")
        ).firstMatch
        XCTAssertTrue(suggestion.waitForExistence(timeout: 8))
        suggestion.tap()
        XCTAssertTrue((composer.value as? String)?.hasPrefix("/") == true)
    }

    private func openAssistantMessageActions() {
        let message = app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier BEGINSWITH %@", "chat-message-assistant-")
        ).firstMatch
        XCTAssertTrue(message.waitForExistence(timeout: 8))
        message.press(forDuration: 0.6)
    }

    func testAssistantMessageReadAloudControls() {
        openTab("对话")
        openConversationWithMessages()
        openAssistantMessageActions()
        let readButton = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "chat-read-aloud-")).firstMatch
        XCTAssertTrue(readButton.waitForExistence(timeout: 8))
        readButton.tap()
        let playbackButton = app.buttons["chat-header-read-aloud-playback"]
        XCTAssertTrue(playbackButton.waitForExistence(timeout: 8))
        capture("assistant-read-aloud-playback")
        playbackButton.tap()
        let stop = app.buttons["chat-read-aloud-stop"]
        XCTAssertTrue(stop.waitForExistence(timeout: 4))
        stop.tap()
        XCTAssertTrue(app.buttons["chat-header-continuous-read"].waitForExistence(timeout: 4))
    }

    func testExistingChatImageMediaPreview() async throws {
        guard let token = ProcessInfo.processInfo.environment["XOPC_E2E_GATEWAY_TOKEN"],
              let conversationID = ProcessInfo.processInfo.environment["XOPC_E2E_MEDIA_CONVERSATION_ID"]
        else { throw XCTSkip("An existing image conversation and Gateway token are required") }
        var request = try URLRequest(url: XCTUnwrap(URL(
            string: "\(uiTestGatewayURL)/api/sessions?limit=50&offset=0&channel=webchat&sortBy=updatedAt&sortOrder=desc"
        )))
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        let page = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let rows = page["items"] as? [[String: Any]] ?? []
        guard let title = rows.first(where: { $0["key"] as? String == conversationID })?["name"] as? String else {
            throw XCTSkip("The image conversation is outside the currently loaded 50 conversations")
        }

        app.openHomeDestination("search")
        let search = app.textFields["conversations-search-field"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText(title)
        let row = app.buttons["conversation-row-\(conversationID)"]
        XCTAssertTrue(row.waitForExistence(timeout: 15))
        app.tapVisibleRow(row)
        let image = app.buttons["markdown-image-preview"].firstMatch
        let timeline = app.scrollViews["chat-message-timeline"]
        XCTAssertTrue(timeline.waitForExistence(timeout: 10))
        for _ in 0 ..< 12 where !image.exists {
            timeline.swipeDown()
        }
        XCTAssertTrue(image.waitForExistence(timeout: 20), "Persisted chat image should render as a thumbnail")
        image.tap()
        XCTAssertTrue(app.buttons["关闭"].waitForExistence(timeout: 5))
        capture("chat-history-image-preview")
        app.buttons["关闭"].tap()
    }

    func testExistingChatDocumentMediaPreview() async throws {
        guard let token = ProcessInfo.processInfo.environment["XOPC_E2E_GATEWAY_TOKEN"],
              let conversationID = ProcessInfo.processInfo.environment["XOPC_E2E_MEDIA_CONVERSATION_ID"]
        else { throw XCTSkip("An isolated media conversation and Gateway token are required") }
        var request = try URLRequest(url: XCTUnwrap(URL(
            string: "\(uiTestGatewayURL)/api/sessions/\(conversationID)/history?limit=50"
        )))
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        let envelope = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let session = try XCTUnwrap(envelope["session"] as? [String: Any])
        let title = try XCTUnwrap(session["name"] as? String)
        app.openHomeDestination("search")
        let search = app.textFields["conversations-search-field"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText(title)
        let row = app.buttons["conversation-row-\(conversationID)"]
        XCTAssertTrue(row.waitForExistence(timeout: 15))
        app.tapVisibleRow(row)
        let document = app.buttons["chat-attachment-preview-fixture-document"]
        let timeline = app.scrollViews["chat-message-timeline"]
        XCTAssertTrue(timeline.waitForExistence(timeout: 10))
        for _ in 0 ..< 12 where !document.exists {
            timeline.swipeDown()
        }
        XCTAssertTrue(document.waitForExistence(timeout: 12))
        document.tap()
        let close = app.buttons["preview-close"]
        XCTAssertTrue(close.waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["fixture.txt"].exists)
        XCTAssertTrue(app.buttons["preview-actions"].exists)
        capture("chat-history-document-preview")
        close.tap()
    }

    func testIsolatedAssistantReadAloudControls() async throws {
        guard let token = ProcessInfo.processInfo.environment["XOPC_E2E_GATEWAY_TOKEN"],
              let conversationID = ProcessInfo.processInfo.environment["XOPC_E2E_MEDIA_CONVERSATION_ID"]
        else { throw XCTSkip("An isolated media conversation and Gateway token are required") }
        var request = try URLRequest(url: XCTUnwrap(URL(
            string: "\(uiTestGatewayURL)/api/sessions/\(conversationID)/history?limit=50"
        )))
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        let envelope = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let session = try XCTUnwrap(envelope["session"] as? [String: Any])
        let title = try XCTUnwrap(session["name"] as? String)
        app.openHomeDestination("search")
        let search = app.textFields["conversations-search-field"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText(title)
        let row = app.buttons["conversation-row-\(conversationID)"]
        XCTAssertTrue(row.waitForExistence(timeout: 15))
        app.tapVisibleRow(row)
        let message = app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier BEGINSWITH %@", "chat-message-assistant-")
        ).firstMatch
        guard message.staticTexts.firstMatch.waitForExistence(timeout: 10) else {
            return XCTFail("Expected an assistant reply with text")
        }
        message.staticTexts.firstMatch.press(forDuration: 0.6)
        let read = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "chat-read-aloud-")).firstMatch
        XCTAssertTrue(read.waitForExistence(timeout: 8))
        read.tap()
        let playbackButton = app.buttons["chat-header-read-aloud-playback"]
        XCTAssertTrue(playbackButton.waitForExistence(timeout: 8))
        playbackButton.tap()
        let stop = app.buttons["chat-read-aloud-stop"]
        XCTAssertTrue(stop.waitForExistence(timeout: 4))
        stop.tap()
        XCTAssertTrue(app.buttons["chat-header-continuous-read"].waitForExistence(timeout: 4))
    }

    func testExistingChatVoiceMediaRestored() async throws {
        guard let token = ProcessInfo.processInfo.environment["XOPC_E2E_GATEWAY_TOKEN"],
              let conversationID = ProcessInfo.processInfo.environment["XOPC_E2E_VOICE_CONVERSATION_ID"]
        else { throw XCTSkip("An existing voice conversation and Gateway token are required") }
        var request = try URLRequest(url: XCTUnwrap(URL(
            string: "\(uiTestGatewayURL)/api/sessions/\(conversationID)/history?limit=50"
        )))
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        let envelope = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let session = try XCTUnwrap(envelope["session"] as? [String: Any])
        let title = try XCTUnwrap(session["name"] as? String)
        let messages = session["messages"] as? [[String: Any]] ?? []
        let voiceID = try XCTUnwrap(messages.flatMap { $0["media"] as? [[String: Any]] ?? [] }
            .first(where: { $0["type"] as? String == "voice" })?["id"] as? String)

        app.openHomeDestination("search")
        let search = app.textFields["conversations-search-field"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText(title)
        let row = app.buttons["conversation-row-\(conversationID)"]
        XCTAssertTrue(row.waitForExistence(timeout: 10), "Server search should find older conversations")
        app.tapVisibleRow(row)
        let voice = app.buttons["chat-audio-\(voiceID)"].firstMatch
        let timeline = app.scrollViews["chat-message-timeline"]
        XCTAssertTrue(timeline.waitForExistence(timeout: 10))
        for _ in 0 ..< 30 where !voice.exists {
            timeline.swipeDown()
        }
        XCTAssertTrue(voice.waitForExistence(timeout: 10), "Historical voice message should be restored")
    }

    func testAssistantMessageSaveToNotesAndCleanup() async throws {
        guard let token = ProcessInfo.processInfo.environment["XOPC_E2E_GATEWAY_TOKEN"] else {
            throw XCTSkip("A Gateway token is required for note cleanup")
        }
        let before = try await noteIDs(token: token)
        openTab("对话")
        openConversationWithMessages()
        openAssistantMessageActions()
        let save = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "chat-save-note-")).firstMatch
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        save.tap()
        let saved = app.alerts["已保存到笔记"].waitForExistence(timeout: 12)
        capture("assistant-save-note-result")

        let created = try await noteIDs(token: token).subtracting(before)
        if created.count == 1, let noteID = created.first {
            try await deleteNote(id: noteID, token: token)
        }
        XCTAssertTrue(saved)
        XCTAssertEqual(created.count, 1, "Only the note created by this test may be deleted")
        let remaining = try await noteIDs(token: token)
        XCTAssertEqual(remaining, before)
    }

    func testAssistantAddPanelActionsAndPlacement() {
        openNewConversation()
        let add = app.buttons["assistant-actions-toggle"]
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        add.tap()
        XCTAssertTrue(app.buttons["照片"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["拍照"].exists)
        XCTAssertTrue(app.buttons["文件"].exists)
        XCTAssertTrue(app.buttons["引用"].exists)
        XCTAssertFalse(app.buttons["assistant-action-voice"].exists)
        XCTAssertFalse(app.buttons["assistant-action-noteReference"].exists)
        XCTAssertFalse(app.buttons["assistant-action-taskReference"].exists)
        XCTAssertFalse(app.buttons["assistant-action-fileReference"].exists)
        XCTAssertFalse(app.buttons["assistant-action-newConversation"].exists)
        XCTAssertGreaterThan(app.buttons["照片"].frame.minY, app.descendants(matching: .any)["assistant-chat-composer"].frame.maxY)
        app.buttons["引用"].tap()
        XCTAssertTrue(app.navigationBars["添加引用"].waitForExistence(timeout: 5))
        app.buttons["取消"].tap()
        add.tap()
        app.buttons["关闭添加面板"].tap()
        XCTAssertTrue(app.buttons["chat-header-sidebar"].waitForExistence(timeout: 5))
    }

    func testAssistantVoiceModeReplacesTheComposerWithHoldToSpeak() {
        openNewConversation()
        app.buttons["语音输入"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["chat-hold-to-speak"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.navigationBars["语音"].exists)
        app.buttons["assistant-voice-toggle"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["assistant-chat-composer"].firstMatch.waitForExistence(timeout: 5))
    }

    func testAssistantKeyboardAndAddPanelAreMutuallyExclusive() {
        openNewConversation()
        let composer = app.descendants(matching: .any)["assistant-chat-composer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 5))
        composer.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        XCTAssertLessThan(app.keyboards.firstMatch.frame.minY, app.frame.maxY)
        capture("assistant-keyboard-tab-visibility")

        app.buttons["assistant-actions-toggle"].tap()
        let panel = app.descendants(matching: .any)["assistant-action-panel"].firstMatch
        XCTAssertTrue(panel.waitForExistence(timeout: 5))
        XCTAssertFalse(app.keyboards.firstMatch.exists)
        capture("assistant-add-panel-after-keyboard")

        composer.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(panel.exists)
        capture("assistant-keyboard-after-add-panel")

        app.buttons["assistant-actions-toggle"].tap()
        XCTAssertTrue(panel.waitForExistence(timeout: 5))
        app.descendants(matching: .any)["chat-message-timeline"].firstMatch.tap()
        XCTAssertFalse(panel.waitForExistence(timeout: 2))

        app.buttons["assistant-actions-toggle"].tap()
        XCTAssertTrue(panel.waitForExistence(timeout: 5))
        app.buttons["关闭添加面板"].tap()
        XCTAssertTrue(app.buttons["chat-header-sidebar"].waitForExistence(timeout: 5))
    }

    func testSessionContextLivesInToolbarMenu() {
        openTab("对话")
        openConversationWithMessages()
        XCTAssertFalse(app.buttons["chat-sidebar-new"].isHittable)
        let actions = app.buttons.matching(identifier: "chat-header-identity").firstMatch
        XCTAssertTrue(actions.waitForExistence(timeout: 5))
        actions.tap()
        XCTAssertTrue(app.buttons["assistant-option-model"].waitForExistence(timeout: 5))
        app.buttons["assistant-option-context"].tap()
        XCTAssertTrue(app.navigationBars["当前上下文"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["新对话尚无上下文"].exists)
        app.swipeUp()
        let addReference = app.buttons["添加单次引用"]
        XCTAssertTrue(addReference.waitForExistence(timeout: 5))
        addReference.tap()
        XCTAssertTrue(app.navigationBars["添加引用"].waitForExistence(timeout: 5))
        app.buttons["取消"].tap()
        navigateBack()
        app.selectConversationOption("assistant-option-environment")
        XCTAssertTrue(app.navigationBars["执行环境与范围"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["不关联项目"].exists)
        app.buttons["不关联项目"].tap()
        XCTAssertTrue(app.navigationBars["执行环境与范围"].waitForNonExistence(timeout: 5))
        XCTAssertTrue(actions.waitForExistence(timeout: 5))
    }

    func testAssistantActionPanelAccessibilityAudit() throws {
        openNewConversation()
        let add = app.buttons["assistant-actions-toggle"]
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        add.tap()
        XCTAssertTrue(app.descendants(matching: .any)["assistant-action-panel"].firstMatch.waitForExistence(timeout: 5))

        try app.performAccessibilityAudit(for: [
            .elementDetection,
            .hitRegion,
            .sufficientElementDescription,
            .textClipped,
            .trait
        ], logAccessibilityIssue)
        capture("assistant-action-panel-accessibility-audit")
    }

    func testHomeDestinationsAccessibilityAudit() throws {
        for page in ["对话", "任务", "资料", "设置"] {
            openTab(page)
            let header = ["对话": "sessions-mode-menu", "资料": "space-scope-menu"][page]
            let title = header.map { app.buttons[$0] } ?? app.navigationBars[page]
            XCTAssertTrue(title.waitForExistence(timeout: 8), "Missing page: \(page)")
            try app.performAccessibilityAudit(for: [
                .elementDetection,
                .hitRegion,
                .sufficientElementDescription,
                .textClipped,
                .trait
            ])
        }
        capture("home-destinations-accessibility-audit")
    }

    func testTasksAndProjectsAccessibilityAudit() throws {
        for (page, destination) in [("tasks", "任务"), ("projects", "项目")] {
            app.openHomeDestination(page)
            XCTAssertTrue(app.navigationBars[destination].waitForExistence(timeout: 8))
            try app.performAccessibilityAudit(for: [
                .elementDetection,
                .hitRegion,
                .sufficientElementDescription,
                .textClipped,
                .trait
            ])
        }
        capture("tasks-projects-accessibility-audit")
    }

    func testConversationDetailAccessibilityAudit() throws {
        openTab("对话")
        openConversationWithMessages()
        XCTAssertTrue(app.descendants(matching: .any)["assistant-chat-composer"].waitForExistence(timeout: 8))
        try app.performAccessibilityAudit(for: [
            .elementDetection,
            .hitRegion,
            .sufficientElementDescription,
            .textClipped,
            .trait
        ], logAccessibilityIssue)
        capture("conversation-detail-accessibility-audit")
    }

    func testAutomationDetailsAccessibilityAudit() throws {
        app.openHomeDestination("automations")
        let automation = app.buttons["automation-\(ProcessInfo.processInfo.environment["XOPC_E2E_AUTOMATION_ID"] ?? "system-memory-temporal-sweep")"]
        XCTAssertTrue(automation.waitForExistence(timeout: 10))
        automation.tap()
        let settings = app.buttons["automation-conversation-settings"]
        XCTAssertTrue(settings.waitForExistence(timeout: 10))
        try app.performAccessibilityAudit(for: [
            .elementDetection,
            .hitRegion,
            .sufficientElementDescription,
            .textClipped,
            .trait
        ], logAccessibilityIssue)

        settings.tap()
        XCTAssertTrue(app.staticTexts["最近运行与诊断"].waitForExistence(timeout: 10))
        try app.performAccessibilityAudit(for: [
            .elementDetection,
            .hitRegion,
            .sufficientElementDescription,
            .textClipped,
            .trait
        ], logAccessibilityIssue)
        capture("automation-details-accessibility-audit")
    }

    func testTaskDetailAccessibilityAudit() throws {
        app.openHomeDestination("tasks")
        let task = app.buttons.matching(NSPredicate(format: "identifier MATCHES %@", "task-[0-9a-fA-F-]{36}")).firstMatch
        XCTAssertTrue(task.waitForExistence(timeout: 10))
        app.tapVisibleRow(task)
        XCTAssertTrue(app.buttons["task-chat-details-tip"].waitForExistence(timeout: 10))
        app.buttons["task-chat-details-tip"].tap()
        try app.performAccessibilityAudit(for: [
            .elementDetection,
            .hitRegion,
            .sufficientElementDescription,
            .textClipped,
            .trait
        ], logAccessibilityIssue)
        capture("task-detail-accessibility-audit")
    }

    func testProjectDetailAccessibilityAudit() throws {
        app.openHomeDestination("projects")
        let project = app.firstProject
        XCTAssertTrue(project.waitForExistence(timeout: 10))
        app.tapVisibleRow(project)
        XCTAssertTrue(app.buttons["新建项目对话"].waitForExistence(timeout: 10))
        try app.performAccessibilityAudit(for: [
            .elementDetection,
            .hitRegion,
            .sufficientElementDescription,
            .textClipped,
            .trait
        ], logAccessibilityIssue)
        capture("project-detail-accessibility-audit")
    }

    func testNoteDetailAccessibilityAudit() throws {
        openTab("笔记")
        let note = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "note-row-")).firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 10))
        app.tapVisibleRow(note)
        XCTAssertTrue(app.buttons["note-detail-more"].waitForExistence(timeout: 10))
        try app.performAccessibilityAudit(for: [
            .elementDetection,
            .hitRegion,
            .sufficientElementDescription,
            .textClipped,
            .trait
        ], logAccessibilityIssue)
        capture("note-detail-accessibility-audit")
    }

    func testCreationEditorsAccessibilityAudit() throws {
        openTab("笔记")
        app.buttons["notes-create-text"].tap()
        XCTAssertTrue(app.buttons["note-toolbar-done"].waitForExistence(timeout: 8))
        try performCoreAccessibilityAudit()
        navigateBack()

        app.buttons["notes-create-voice"].tap()
        XCTAssertTrue(app.otherElements["note-recording-live-banner"].waitForExistence(timeout: 8))
        try performCoreAccessibilityAudit()
        let cancelRecording = app.buttons["note-recording-cancel"]
        if cancelRecording.waitForExistence(timeout: 3) {
            cancelRecording.tap()
        }
        navigateBack()

        app.openHomeDestination("automations")
        XCTAssertTrue(app.buttons["automation-create-in-chat"].waitForExistence(timeout: 8))
        app.buttons["automation-create-in-chat"].tap()
        XCTAssertTrue(app.navigationBars["用对话创建定时任务"].waitForExistence(timeout: 8))
        try performCoreAccessibilityAudit()
        capture("creation-editors-accessibility-audit")
    }

    func testAssistantMessageAndExecutionAccessibilityAudit() throws {
        openTab("对话")
        openConversationWithMessages()
        openAssistantMessageActions()
        let details = app.buttons.matching(NSPredicate(format: "label == %@", "消息详情")).firstMatch
        XCTAssertTrue(details.waitForExistence(timeout: 5))
        details.tap()
        XCTAssertTrue(app.descendants(matching: .any)["message-detail-content"].firstMatch.waitForExistence(timeout: 8))
        try performCoreAccessibilityAudit()

        let execution = app.buttons["执行过程"]
        XCTAssertTrue(execution.waitForExistence(timeout: 8))
        execution.tap()
        XCTAssertTrue(app.navigationBars["执行过程"].waitForExistence(timeout: 8))
        try performCoreAccessibilityAudit()
        capture("assistant-message-execution-accessibility-audit")
    }

    func testVoiceNoteLifecycleAccessibilityAudit() throws {
        openTab("笔记")
        app.buttons["notes-create-voice"].tap()
        XCTAssertTrue(app.buttons["note-recording-toggle-pause"].waitForExistence(timeout: 8))
        try performCoreAccessibilityAudit()
        app.buttons["note-recording-toggle-pause"].tap()
        try performCoreAccessibilityAudit()

        app.buttons["note-recording-finish"].tap()
        XCTAssertTrue(app.buttons["note-recording-play-toggle"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["note-recording-open-transcript"].exists)
        try performContentAccessibilityAudit()
        assertVoiceDetailHitTargets()
        capture("voice-note-lifecycle-accessibility-audit")

        let more = app.buttons["note-detail-more"]
        if more.waitForExistence(timeout: 3) {
            more.tap()
            let delete = app.buttons["删除"].firstMatch
            if delete.waitForExistence(timeout: 3) {
                delete.tap()
                let confirm = app.buttons["删除"].firstMatch
                if confirm.waitForExistence(timeout: 3) {
                    confirm.tap()
                }
            }
        }
    }

    func testExistingAutomationRunShowsTimeline() {
        app.openHomeDestination("automations")
        let filterButton = app.buttons["automation-filter-button"]
        XCTAssertTrue(filterButton.waitForExistence(timeout: 10))
        filterButton.tap()
        app.buttons["automation-filter-enabled"].tap()
        let automation = app.buttons["automation-\(ProcessInfo.processInfo.environment["XOPC_E2E_AUTOMATION_ID"] ?? "system-memory-temporal-sweep")"]
        XCTAssertTrue(automation.waitForExistence(timeout: 10))
        automation.tap()
        XCTAssertTrue(app.staticTexts["记忆维护已完成"].waitForExistence(timeout: 10))
        let diag = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "automation-run-diag-")).firstMatch
        XCTAssertTrue(diag.waitForExistence(timeout: 10))
        diag.tap()
        XCTAssertTrue(app.staticTexts["最近运行与诊断"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["自动化运行已开始"].waitForExistence(timeout: 8))
        capture("automation-run-timeline")
        app.buttons["automation-control-close"].tap()
        XCTAssertTrue(app.buttons["automation-conversation-settings"].waitForExistence(timeout: 5))
    }

    func testAutomationListSearchAndFilters() {
        app.openHomeDestination("automations")
        let filterButton = app.buttons["automation-filter-button"]
        XCTAssertTrue(filterButton.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["automation-create-in-chat"].exists)
        app.buttons["automation-open-search"].tap()
        let search = app.textFields["automation-search"]
        XCTAssertTrue(search.exists)
        search.tap()
        search.typeText("xopc-ios-no-matching-automation")
        XCTAssertTrue(app.staticTexts["没有匹配的定时任务"].waitForExistence(timeout: 5))
        app.buttons["automation-search-clear"].tap()
        XCTAssertFalse(app.staticTexts["没有匹配的定时任务"].exists)
        filterButton.tap()
        XCTAssertTrue(app.buttons["automation-filter-paused"].waitForExistence(timeout: 5))
        app.buttons["automation-filter-paused"].tap()
        filterButton.tap()
        XCTAssertTrue(app.buttons["automation-filter-enabled"].waitForExistence(timeout: 5))
        app.buttons["automation-filter-all"].tap()
        capture("22-automations-search-filters")
    }

    // swiftlint:disable:next function_body_length
    func testIsolatedAutomationRunAndRerun() async throws {
        let environment = ProcessInfo.processInfo.environment
        guard let rawURL = environment["XOPC_ISOLATED_GATEWAY_URL"], let url = URL(string: rawURL),
              let token = environment["XOPC_ISOLATED_GATEWAY_TOKEN"]
        else {
            throw XCTSkip("An isolated Gateway is required for automation write tests")
        }
        isolatedGatewayURL = url
        isolatedGatewayToken = token
        let id = "ios-isolated-run-\(UUID().uuidString.lowercased())"
        let name = "iOS isolated automation run"
        var create = URLRequest(url: url.appending(path: "api/automations"))
        create.httpMethod = "POST"
        create.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        create.setValue("application/json", forHTTPHeaderField: "Content-Type")
        create.httpBody = try JSONSerialization.data(withJSONObject: [
            "id": id,
            "name": name,
            "enabled": false,
            "trigger": ["kind": "manual"],
            "action": [
                "kind": "task_command",
                "taskId": "missing-ios-isolated-task",
                "command": ["type": "start"]
            ]
        ])
        let (_, createdResponse) = try await URLSession.shared.data(for: create)
        XCTAssertEqual((createdResponse as? HTTPURLResponse)?.statusCode, 201)
        isolatedAutomationID = id

        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = rawURL
        app.launchEnvironment["XOPC_E2E_GATEWAY_TOKEN"] = token
        app.launch()
        app.openHomeDestination("automations")
        app.buttons["automation-open-search"].tap()
        let search = app.textFields["automation-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 10))
        search.tap()
        search.typeText(name)
        let automation = app.buttons["automation-\(id)"]
        XCTAssertTrue(automation.waitForExistence(timeout: 10))
        automation.tap()
        app.buttons["automation-conversation-run"].tap()
        XCTAssertTrue(app.buttons["重新运行"].waitForExistence(timeout: 25))
        XCTAssertTrue(app.staticTexts["自动化目标不存在或已被移除。"].exists)
        XCTAssertFalse(app.staticTexts["not_found"].exists)
        capture("23-isolated-automation-failed-run")
        app.buttons["重新运行"].tap()
        let diagButtons = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "automation-run-diag-"))
        let rerunComplete = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            diagButtons.count >= 2
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [rerunComplete], timeout: 15), .completed)
        let runs = try await isolatedAutomationRuns(id: id, url: url, token: token)
        XCTAssertEqual(runs.count, 2)
        capture("23-isolated-automation-rerun")
    }

    func testIsolatedQueuedAutomationCancellation() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let rawURL = environment["XOPC_ISOLATED_GATEWAY_URL"], let url = URL(string: rawURL),
              let token = environment["XOPC_ISOLATED_GATEWAY_TOKEN"],
              let automationID = environment["XOPC_ISOLATED_AUTOMATION_ID"],
              let runID = environment["XOPC_ISOLATED_RUN_ID"],
              let name = environment["XOPC_ISOLATED_AUTOMATION_NAME"]
        else {
            throw XCTSkip("An isolated Gateway with a queued run is required for cancellation tests")
        }
        isolatedGatewayURL = url
        isolatedGatewayToken = token
        isolatedAutomationID = automationID

        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = rawURL
        app.launchEnvironment["XOPC_E2E_GATEWAY_TOKEN"] = token
        app.launch()
        app.openHomeDestination("automations")
        app.buttons["automation-open-search"].tap()
        let search = app.textFields["automation-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 10))
        search.tap()
        search.typeText(name)
        let automation = app.buttons["automation-\(automationID)"]
        XCTAssertTrue(automation.waitForExistence(timeout: 10))
        automation.tap()
        let cancelRun = app.buttons["automation-run-cancel-\(runID)"]
        XCTAssertTrue(cancelRun.waitForExistence(timeout: 10))
        cancelRun.tap()
        XCTAssertTrue(app.buttons["确认取消运行"].waitForExistence(timeout: 5))
        app.buttons["确认取消运行"].tap()
        XCTAssertTrue(app.buttons["automation-run-rerun-\(runID)"].waitForExistence(timeout: 10))
        app.buttons["automation-run-diag-\(runID)"].tap()
        XCTAssertTrue(app.staticTexts["已确认取消运行"].waitForExistence(timeout: 5))
        capture("24-isolated-automation-cancelled")
    }

    func testIsolatedAutomationOpensAssociatedConversation() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let rawURL = environment["XOPC_ISOLATED_GATEWAY_URL"], let url = URL(string: rawURL),
              let token = environment["XOPC_ISOLATED_GATEWAY_TOKEN"],
              let automationID = environment["XOPC_ISOLATED_AUTOMATION_ID"],
              let runID = environment["XOPC_ISOLATED_RUN_ID"],
              let name = environment["XOPC_ISOLATED_AUTOMATION_NAME"],
              let marker = environment["XOPC_ISOLATED_CONVERSATION_MARKER"]
        else {
            throw XCTSkip("An isolated Gateway with an associated conversation is required")
        }
        isolatedGatewayURL = url
        isolatedGatewayToken = token
        isolatedAutomationID = automationID

        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = rawURL
        app.launchEnvironment["XOPC_E2E_GATEWAY_TOKEN"] = token
        app.launch()
        app.openHomeDestination("automations")
        app.buttons["automation-open-search"].tap()
        let search = app.textFields["automation-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 10))
        search.tap()
        search.typeText(name)
        let automation = app.buttons["automation-\(automationID)"]
        XCTAssertTrue(automation.waitForExistence(timeout: 10))
        automation.tap()
        let completedRun = app.descendants(matching: .any)["automation-run-\(runID)"].firstMatch
        XCTAssertTrue(completedRun.waitForExistence(timeout: 10))
        XCTAssertTrue(app.textFields["assistant-chat-composer"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts[marker].waitForExistence(timeout: 10))
        capture("25-isolated-automation-associated-conversation")
    }

    private func isolatedAutomationRuns(id: String, url: URL, token: String) async throws -> [[String: Any]] {
        var components = URLComponents(url: url.appending(path: "api/automation-runs"), resolvingAgainstBaseURL: false)!
        components.queryItems = [URLQueryItem(name: "automationId", value: id)]
        var request = URLRequest(url: components.url!)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        let page = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        return page["runs"] as? [[String: Any]] ?? []
    }

    func testRealtimeVoiceAssistantSessionAndControls() {
        app.openHomeDestination("assistant")
        let voice = app.buttons["chat-header-voice-call"]
        XCTAssertTrue(voice.waitForExistence(timeout: 5))
        XCTAssertTrue(voice.isEnabled)
        voice.tap()
        XCTAssertTrue(app.buttons["voice-call-minimize"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["正在聆听"].waitForExistence(timeout: 20))
        capture("voice-assistant-connected")
        app.buttons["voice-call-minimize"].tap()
        XCTAssertTrue(app.buttons["返回语音通话"].waitForExistence(timeout: 5))
        capture("voice-assistant-mini")
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(app.buttons["返回语音通话"].waitForExistence(timeout: 8))
        app.buttons["返回语音通话"].tap()
        XCTAssertTrue(app.buttons["voice-call-minimize"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["正在聆听"].waitForExistence(timeout: 8))
        app.buttons["voice-call-end"].tap()
        XCTAssertFalse(app.buttons["voice-call-minimize"].waitForExistence(timeout: 3))
    }

    func testRealtimeVoiceNaturalReportsFailureOrConnects() {
        app.openHomeDestination("assistant")
        let voice = app.buttons["chat-header-voice-call"]
        XCTAssertTrue(voice.waitForExistence(timeout: 5))
        voice.tap()
        XCTAssertTrue(app.buttons["voice-call-minimize"].waitForExistence(timeout: 8))
        let paused = app.staticTexts["通话已暂停"]
        let connected = app.staticTexts["正在聆听"]
        let deadline = Date().addingTimeInterval(20)
        while !paused.exists, !connected.exists, Date() < deadline {
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        XCTAssertTrue(paused.exists || connected.exists, "Voice must not remain connecting indefinitely")
        capture("voice-natural-result")
        if paused.exists {
            XCTAssertTrue(app.buttons["重试"].exists)
            let error = app.staticTexts["voice-call-error"]
            XCTAssertTrue(error.exists)
            XCTAssertFalse(error.label.contains("OMNI_"))
        }
        app.buttons["voice-call-end"].tap()
        XCTAssertFalse(app.buttons["voice-call-minimize"].waitForExistence(timeout: 3))
    }

    func testEnglishAssistantReferencesAndVoiceControls() {
        relaunchInEnglish()
        app.openHomeDestination("conversations")
        openConversationWithMessages()

        app.buttons["Add Attachments or References"].tap()
        XCTAssertTrue(app.buttons["Reference Note"].waitForExistence(timeout: 5))
        app.buttons["Reference Note"].tap()
        XCTAssertTrue(app.navigationBars["Add Reference"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.searchFields["Search Notes"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["reference-tab-note"].exists)
        app.buttons["reference-tab-task"].tap()
        XCTAssertTrue(app.searchFields["Search Tasks"].waitForExistence(timeout: 5))
        app.buttons["reference-tab-file"].tap()
        XCTAssertTrue(app.searchFields["Search Files"].waitForExistence(timeout: 5))
        capture("english-reference-picker")
        app.buttons["Cancel"].tap()
        relaunchInEnglish()
        app.openHomeDestination("assistant")
        let voice = app.buttons["chat-header-voice-call"]
        XCTAssertTrue(voice.waitForExistence(timeout: 5))
        voice.tap()
        XCTAssertTrue(app.buttons["voice-call-minimize"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["Voice Assistant"].exists)
        XCTAssertTrue(app.staticTexts["Listening"].waitForExistence(timeout: 20))
        XCTAssertTrue(app.buttons["Mute"].exists)
        XCTAssertTrue(app.buttons["Speaker"].exists)
        XCTAssertTrue(app.buttons["End"].exists)
        capture("english-voice-assistant")
        app.buttons["voice-call-minimize"].tap()
        XCTAssertTrue(app.buttons["Return to Voice Call"].waitForExistence(timeout: 5))
        app.buttons["Return to Voice Call"].tap()
        app.buttons["voice-call-end"].tap()
        XCTAssertFalse(app.buttons["voice-call-minimize"].waitForExistence(timeout: 3))
    }

    func testEnglishNotesAndAutomationEditors() {
        relaunchInEnglish()
        app.openHomeDestination("notes")
        let newNote = app.buttons["notes-create-text"]
        XCTAssertTrue(newNote.waitForExistence(timeout: 8))
        newNote.tap()
        XCTAssertTrue(app.navigationBars["New Note"].waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons["note-toolbar-done"].label, "Done")
        XCTAssertEqual(app.buttons["note-toolbar-undo"].label, "Undo")
        capture("english-note-editor")
        app.navigationBars.buttons["BackButton"].firstMatch.tap()

        app.buttons["notes-create-voice"].tap()
        XCTAssertTrue(app.buttons["note-recording-toggle-pause"].waitForExistence(timeout: 8))
        XCTAssertEqual(app.buttons["note-recording-toggle-pause"].label, "Pause")
        capture("english-voice-note")
        app.buttons["note-recording-cancel"].tap()
        navigateBack()

        app.openHomeDestination("automations")
        let newAutomation = app.buttons["automation-create-in-chat"]
        XCTAssertTrue(newAutomation.waitForExistence(timeout: 8))
        newAutomation.tap()
        XCTAssertTrue(app.navigationBars["Create a scheduled task in chat"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any)["assistant-chat-composer"].firstMatch.exists)
        XCTAssertFalse(app.textFields["Cron Expression"].exists)
        capture("english-automation-chat")
        app.buttons["automation-setup-close"].tap()
    }

    func testConversationListStartsNewChat() {
        openTab("对话")
        let newChat = app.buttons["conversations-new"]
        XCTAssertTrue(newChat.waitForExistence(timeout: 5))
        newChat.tap()
        XCTAssertTrue(app.descendants(matching: .any)["assistant-chat-composer"].waitForExistence(timeout: 5))
    }

    func testNotesCanBeReopenedAfterRelaunch() {
        for _ in 0 ..< 3 {
            relaunch()
            openTab("笔记")
            XCTAssertTrue(app.navigationBars["笔记"].waitForExistence(timeout: 5))
            XCTAssertTrue(app.buttons["notes-open-search"].waitForExistence(timeout: 5))
            XCTAssertFalse(app.textFields["notes-search-field"].exists)
        }
        let record = app.buttons["notes-create-voice"]
        let create = app.buttons["notes-create-text"]
        XCTAssertTrue(record.isHittable)
        XCTAssertTrue(create.isHittable)
        let controls = record.frame.union(create.frame).union(app.buttons["notes-open-search"].frame)
        XCTAssertEqual(controls.midX, app.frame.midX, accuracy: 3)
        XCTAssertGreaterThan(controls.midY, app.frame.maxY - 120)
        create.tap()
        XCTAssertTrue(app.navigationBars["新建笔记"].waitForExistence(timeout: 5))
    }

    func testLanguageSwitchUpdatesSidebar() {
        openTab("设置")
        app.buttons["语言"].tap()
        tapPickerOption("English")

        XCTAssertTrue(app.navigationBars["Language"].waitForExistence(timeout: 5))
        navigateBack()
        navigateBack()
        XCTAssertTrue(app.openHomeSidebar())
        XCTAssertEqual(app.buttons["chat-sidebar-search"].label, "Search Chats")

        app.openHomeDestination("conversations")
        XCTAssertTrue(app.navigationBars["Chats"].waitForExistence(timeout: 5))
        capture("46-english-conversations")
        openTab("设置")

        app.buttons["Language"].tap()
        tapPickerOption("Simplified Chinese")
        XCTAssertTrue(app.navigationBars["语言"].waitForExistence(timeout: 5))
    }

    func testEnglishProjectCreationLabels() {
        openTab("设置")
        app.buttons["语言"].tap()
        tapPickerOption("English")
        navigateBack()
        navigateBack()

        app.openHomeDestination("projects")
        XCTAssertTrue(app.firstProject.waitForExistence(timeout: 10))
        app.firstProject.tap()
        app.selectPageOption("project-tab-tasks", from: "project-tabs")
        app.buttons["New Project Task"].tap()
        XCTAssertTrue(app.navigationBars["New Project Task"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.textFields["Describe what needs to be done"].exists)
        XCTAssertTrue(app.textFields["Task Description"].exists)
    }

    func testTasksAndProjectsJourneys() {
        app.openHomeDestination("tasks")
        XCTAssertTrue(app.buttons["tasks-filter-menu"].waitForExistence(timeout: 8))
        capture("16-tasks-list")
        checkTaskFilters()
        let taskRow = app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier BEGINSWITH %@", "task-")).firstMatch
        if taskRow.waitForExistence(timeout: 2) {
            app.tapVisibleRow(taskRow)
            capture("17-task-detail")
            XCTAssertTrue(app.buttons["task-chat-details-tip"].waitForExistence(timeout: 8))
            checkTaskEditor()
            capture("18-task-conversation")
            navigateBack()
        }

        checkProgressProjects()

        app.openHomeDestination("automations")
        capture("22-automations-list")
        XCTAssertTrue(app.buttons["automation-filter-button"].exists)
        checkAutomationCreation()
        let automationID = ProcessInfo.processInfo.environment["XOPC_E2E_AUTOMATION_ID"] ?? "system-memory-temporal-sweep"
        let automationRow = app.buttons["automation-\(automationID)"]
        if automationRow.waitForExistence(timeout: 8) {
            automationRow.tap()
            capture("23-automation-detail")
            XCTAssertTrue(app.buttons["automation-conversation-settings"].waitForExistence(timeout: 8))
        }
    }

    private func checkProgressProjects() {
        relaunch()
        app.openHomeDestination("projects")
        capture("19-projects-list")
        XCTAssertTrue(app.buttons["projects-filter-menu"].exists)
        let projectRow = app.firstProject
        if projectRow.waitForExistence(timeout: 2) {
            app.tapVisibleRow(projectRow)
            capture("20-project-detail")
            XCTAssertTrue(app.buttons["新建项目对话"].waitForExistence(timeout: 5))
            let sections = ["overview", "conversations", "tasks", "notes", "automations"]
            for section in sections.dropFirst() {
                app.selectPageOption("project-tab-\(section)", from: "project-tabs")
                capture("21-project-\(section)")
            }
            checkProjectCreationForms()
            app.selectPageOption("project-tab-conversations", from: "project-tabs")
            app.buttons["新建项目对话"].tap()
            XCTAssertTrue(app.buttons["assistant-actions-toggle"].waitForExistence(timeout: 8))
            capture("21-project-new-conversation")
            relaunch()
        }
    }

    private func checkProjectCreationForms() {
        for (section, action, formTitle) in [
            ("tasks", "新建项目任务", "新建项目任务"),
            ("notes", "新建项目笔记", "新建笔记"),
            ("automations", "新建项目自动化", "用对话创建定时任务")
        ] {
            app.selectPageOption("project-tab-\(section)", from: "project-tabs")
            let create = app.buttons[action]
            XCTAssertTrue(create.waitForExistence(timeout: 5), "Missing project action: \(action)")
            create.tap()
            if section == "notes" {
                XCTAssertTrue(app.descendants(matching: .any)["note-canvas-title"].firstMatch.waitForExistence(timeout: 8))
                XCTAssertTrue(app.buttons["note-toolbar-done"].exists)
            } else {
                XCTAssertTrue(app.navigationBars[formTitle].waitForExistence(timeout: 5))
            }
            capture("21-project-create-\(section)")
            if section == "notes", !app.buttons["note-close"].isHittable {
                app.navigationBars.buttons["BackButton"].firstMatch.tap()
            } else {
                let close = ["automations": "automation-setup-close", "notes": "note-close"][section] ?? "取消"
                app.buttons[close].tap()
            }
        }
    }

    private func checkTaskEditor() {
        app.buttons["task-chat-details-tip"].tap()
        app.buttons["task-chat-edit"].tap()
        XCTAssertTrue(app.navigationBars["编辑任务"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["优先级"].exists)
        capture("17-task-edit")
        app.buttons["取消"].tap()
        XCTAssertTrue(app.buttons["task-chat-edit"].waitForExistence(timeout: 5))
        app.buttons["task-chat-details-close"].tap()
    }

    func testNotesJourneys() {
        openTab("笔记")
        capture("04-notes-list")
        if openCell(at: 1) {
            capture("05-voice-note-detail")
            let more = app.buttons["更多"]
            if more.waitForExistence(timeout: 3) {
                more.tap()
                capture("06-note-actions")
            }
            relaunch()
            openTab("笔记")
        }

        captureTextNoteJourneys()
        relaunch()
        openTab("笔记")

        let create = app.buttons["notes-create-text"]
        XCTAssertTrue(create.waitForExistence(timeout: 8))
        create.tap()
        capture("07-note-create")
        let body = app.descendants(matching: .any)["note-block-editor-0"].firstMatch
        XCTAssertTrue(body.waitForExistence(timeout: 5))
        body.tap()
        app.buttons["note-accessory-format"].press(forDuration: 0.8)
        app.buttons["粗体"].tap()
        XCTAssertTrue((body.value as? String)?.contains("**粗体**") == true)
        app.buttons["note-toolbar-undo"].tap()
        XCTAssertFalse((body.value as? String)?.contains("**粗体**") == true)
        app.buttons["note-toolbar-redo"].tap()
        let preview = app.staticTexts["note-block-preview-0"]
        if preview.waitForExistence(timeout: 2) {
            XCTAssertEqual(preview.label, "粗体")
            preview.tap()
        }
        XCTAssertTrue(body.waitForExistence(timeout: 5))
        XCTAssertTrue((body.value as? String)?.contains("**粗体**") == true)
        navigateBack()
        captureVoiceNoteJourneys()
    }

    private func captureVoiceNoteJourneys() {
        app.buttons["notes-create-voice"].tap()
        if app.buttons["note-recording-toggle-pause"].waitForExistence(timeout: 5) {
            capture("08-voice-recording")
            app.buttons["note-recording-toggle-pause"].tap()
            capture("09-voice-paused")
            app.buttons["note-recording-finish"].tap()
            XCTAssertTrue(app.buttons["note-recording-play-toggle"].waitForExistence(timeout: 20))
            capture("10-voice-result")
            let more = app.buttons["note-detail-more"]
            if more.waitForExistence(timeout: 3) {
                more.tap()
                let delete = app.buttons["删除"].firstMatch
                if delete.waitForExistence(timeout: 3) {
                    delete.tap()
                    let confirm = app.buttons["删除"].firstMatch
                    if confirm.waitForExistence(timeout: 3) {
                        confirm.tap()
                    }
                }
            }
        } else {
            navigateBack()
        }
    }

    // swiftlint:disable:next function_body_length
    func testSettingsGatewayAndFilesJourneys() {
        openTab("设置")
        capture("25-settings")
        app.buttons["语言"].tap()
        capture("28-language")
        tapPickerOption("English")
        XCTAssertTrue(app.buttons["Simplified Chinese"].waitForExistence(timeout: 5))
        tapPickerOption("Simplified Chinese")
        XCTAssertTrue(app.buttons["English"].waitForExistence(timeout: 5))
        navigateBack()
        app.buttons["外观"].tap()
        capture("29-theme")
        navigateBack()
        app.buttons["文件"].tap()
        capture("31-files")
        if openCell(at: 0) {
            capture("32-folder")
            navigateBack()
        }
        app.swipeDown()
        let searchField = app.searchFields.firstMatch
        if searchField.waitForExistence(timeout: 5) {
            searchField.tap()
            searchField.typeText("README")
            searchField.typeText("\n")
            let readme = app.cells.containing(.staticText, identifier: "README.md").firstMatch
            if readme.waitForExistence(timeout: 5) {
                readme.tap()
                capture("33-text-note-detail")
                capture("35-file-preview")
                let edit = app.buttons["编辑"]
                if edit.waitForExistence(timeout: 8) {
                    edit.tap()
                    capture("34-editor")
                    tapIfExists("取消")
                }
            }
        }
        relaunch()
        openTab("设置")
        app.buttons["Gateway 管理"].tap()
        capture("26-gateway-management")
        app.buttons["添加"].tap()
        XCTAssertTrue(app.buttons["gateway-pairing-scan"].waitForExistence(timeout: 5))
        app.buttons["gateway-pairing-manual"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["gateway-pairing-link"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.textFields["访问令牌"].exists)
        app.buttons["gateway-pairing-back"].tap()
        XCTAssertTrue(app.buttons["gateway-pairing-scan"].waitForExistence(timeout: 5))
        app.buttons["gateway-pairing-back"].tap()
        let gatewayProfile = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "gateway-profile-")).firstMatch
        if gatewayProfile.waitForExistence(timeout: 5) {
            gatewayProfile.tap()
        }
        let details = app.buttons["详情"].firstMatch
        if details.waitForExistence(timeout: 5) {
            details.tap()
            capture("27-gateway-detail")
        }
    }

    func testFileTransferControlsWithoutWritingUserFiles() {
        openTab("设置")
        app.buttons["文件"].tap()
        openFileSpaceForUpload()
        XCTAssertFalse(app.buttons["刷新"].exists)
        app.buttons["上传"].tap()
        XCTAssertTrue(app.buttons["取消"].waitForExistence(timeout: 8))
        capture("32-file-upload-picker")
        app.buttons["取消"].tap()
        navigateBack()

        app.swipeDown()
        let searchField = app.searchFields.firstMatch
        XCTAssertTrue(searchField.waitForExistence(timeout: 5))
        searchField.tap()
        searchField.typeText("README.md\n")
        let readme = app.cells.containing(.staticText, identifier: "README.md").firstMatch
        XCTAssertTrue(readme.waitForExistence(timeout: 8))
        readme.tap()
        XCTAssertTrue(app.buttons["下载"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["刷新"].exists)
        capture("35-file-transfer-controls")
        app.buttons["下载"].tap()
        let close = app.buttons.matching(NSPredicate(format: "label IN %@", ["关闭", "Close"])).firstMatch
        XCTAssertTrue(close.waitForExistence(timeout: 10))
        capture("35-file-share-sheet")
        close.tap()
    }

    private func openFileSpaceForUpload(_ id: String? = nil) {
        let spaces = app.descendants(matching: .any)
        let row: XCUIElement = if let id {
            spaces["file-space-\(id)"].firstMatch
        } else {
            spaces.matching(NSPredicate(format: "identifier BEGINSWITH %@", "file-space-")).firstMatch
        }
        XCTAssertTrue(row.waitForExistence(timeout: 8))
        row.tap()
        XCTAssertTrue(app.buttons["上传"].waitForExistence(timeout: 8))
    }

    private func localDocument(_ name: String) -> XCUIElement {
        let fixture = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", name)).firstMatch
        if fixture.waitForExistence(timeout: 2) {
            return fixture
        }
        let browse = app.buttons.matching(NSPredicate(format: "label IN %@", ["Browse", "浏览"])).firstMatch
        if browse.isHittable {
            browse.tap()
        }
        let local = app.staticTexts.matching(NSPredicate(format: "label IN %@", ["On My iPhone", "我的 iPhone"])).firstMatch
        if local.waitForExistence(timeout: 2), local.isHittable {
            local.tap()
        }
        return fixture
    }

    func testFilePickerUploadRoundTrip() async throws {
        guard let token = ProcessInfo.processInfo.environment["XOPC_E2E_GATEWAY_TOKEN"] else {
            throw XCTSkip("Gateway token is required for upload cleanup")
        }
        let fileName = "xopc-ios-picker-e2e-20261005.txt"
        let spaceID = try await defaultFileSpaceID(token: token)
        let before = try await fileResources(spaceID: spaceID, token: token)
        XCTAssertFalse(before.contains { $0.name == fileName })
        addTeardownBlock {
            try await Self.removeFileNamed(fileName, spaceID: spaceID, token: token)
        }
        openTab("设置")
        app.buttons["文件"].tap()
        openFileSpaceForUpload(spaceID)
        app.buttons["上传"].tap()
        let fixture = localDocument("xopc-ios-picker-e2e-20261005")
        guard fixture.waitForExistence(timeout: 8) else {
            throw XCTSkip("The simulator's local Files provider does not contain the upload fixture")
        }
        capture("32-file-picker-fixture")
        fixture.tap()

        var uploaded: FileIDItem?
        for _ in 0 ..< 10 {
            uploaded = try await fileResources(spaceID: spaceID, token: token).first { $0.name == fileName }
            if uploaded != nil {
                break
            }
            try await Task.sleep(for: .seconds(1))
        }
        XCTAssertNotNil(uploaded)
        if let uploaded {
            let content = try await fileContents(id: uploaded.id, token: token)
            XCTAssertEqual(content, "iOS file picker upload acceptance fixture.\n")
            navigateBack()
            app.swipeDown()
            let searchField = app.searchFields.firstMatch
            XCTAssertTrue(searchField.waitForExistence(timeout: 5))
            searchField.tap()
            searchField.typeText("\(fileName)\n")
            XCTAssertTrue(app.cells.containing(.staticText, identifier: fileName).firstMatch.waitForExistence(timeout: 8))
            capture("32-file-upload-result")
            try await deleteFile(id: uploaded.id, token: token)
        }
        let after = try await fileResources(spaceID: spaceID, token: token)
        XCTAssertFalse(after.contains { $0.name == fileName })
    }

    func testFilePickerConflictRenamesWithoutOverwriting() async throws {
        guard let token = ProcessInfo.processInfo.environment["XOPC_E2E_GATEWAY_TOKEN"] else {
            throw XCTSkip("Gateway token is required for upload cleanup")
        }
        let fileName = "xopc-ios-picker-e2e-20261005.txt"
        let renamedName = "xopc-ios-picker-e2e-20261005 (1).txt"
        let spaceID = try await defaultFileSpaceID(token: token)
        let before = try await fileResources(spaceID: spaceID, token: token)
        XCTAssertFalse(before.contains { $0.name == fileName || $0.name == renamedName })
        addTeardownBlock {
            try await Self.removeFileNamed(fileName, spaceID: spaceID, token: token)
            try await Self.removeFileNamed(renamedName, spaceID: spaceID, token: token)
        }

        openTab("设置")
        app.buttons["文件"].tap()
        openFileSpaceForUpload(spaceID)
        app.buttons["上传"].tap()
        let fixture = localDocument("xopc-ios-picker-e2e-20261005")
        guard fixture.waitForExistence(timeout: 8) else {
            throw XCTSkip("The simulator's local Files provider does not contain the upload fixture")
        }
        try await createTestFile(name: fileName, content: "Original file stays unchanged.\n", spaceID: spaceID, token: token)
        fixture.tap()

        let conflict = app.alerts["同名文件已存在"]
        XCTAssertTrue(conflict.waitForExistence(timeout: 10))
        XCTAssertEqual(app.textFields["文件名"].value as? String, renamedName)
        capture("32-file-upload-conflict")
        app.buttons["改名上传"].tap()

        var renamed: FileIDItem?
        for _ in 0 ..< 10 {
            renamed = try await fileResources(spaceID: spaceID, token: token).first { $0.name == renamedName }
            if renamed != nil {
                break
            }
            try await Task.sleep(for: .seconds(1))
        }
        XCTAssertNotNil(renamed)
        let resources = try await fileResources(spaceID: spaceID, token: token)
        let original = try XCTUnwrap(resources.first { $0.name == fileName })
        let originalContent = try await fileContents(id: original.id, token: token)
        XCTAssertEqual(originalContent, "Original file stays unchanged.\n")
        if let renamed {
            let renamedContent = try await fileContents(id: renamed.id, token: token)
            XCTAssertEqual(renamedContent, "iOS file picker upload acceptance fixture.\n")
        }
    }

    func testFilePickerRejectsOversizedFileBeforeUpload() async throws {
        guard let token = ProcessInfo.processInfo.environment["XOPC_E2E_GATEWAY_TOKEN"] else {
            throw XCTSkip("Gateway token is required to verify upload was rejected")
        }
        let fileName = "xopc-ios-over-limit-e2e-20261005.txt"
        let spaceID = try await defaultFileSpaceID(token: token)
        let before = try await fileResources(spaceID: spaceID, token: token)
        XCTAssertFalse(before.contains { $0.name == fileName })
        addTeardownBlock {
            try await Self.removeFileNamed(fileName, spaceID: spaceID, token: token)
        }

        openTab("设置")
        app.buttons["文件"].tap()
        openFileSpaceForUpload(spaceID)
        app.buttons["上传"].tap()
        let fixture = localDocument("xopc-ios-over-limit-e2e-20261005")
        guard fixture.waitForExistence(timeout: 8) else {
            throw XCTSkip("The simulator's local Files provider does not contain the oversized fixture")
        }
        fixture.tap()
        XCTAssertTrue(app.alerts["上传失败"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["上传文件不能超过 32 MiB"].exists)
        XCTAssertFalse(app.buttons["重试"].exists)
        capture("32-file-upload-too-large")
        app.buttons["取消"].tap()

        let after = try await fileResources(spaceID: spaceID, token: token)
        XCTAssertFalse(after.contains { $0.name == fileName })
    }

    func testFilePickerRetriesTransientUploadFailure() async throws {
        guard let token = ProcessInfo.processInfo.environment["XOPC_E2E_GATEWAY_TOKEN"],
              let proxyURL = ProcessInfo.processInfo.environment["XOPC_E2E_GATEWAY_PROXY_URL"]
        else {
            throw XCTSkip("Gateway token and isolated fault proxy are required")
        }
        let fileName = "xopc-ios-retry-e2e-20261005.txt"
        let spaceID = try await defaultFileSpaceID(token: token)
        let before = try await fileResources(spaceID: spaceID, token: token)
        XCTAssertFalse(before.contains { $0.name == fileName })
        addTeardownBlock {
            try await Self.removeFileNamed(fileName, spaceID: spaceID, token: token)
        }

        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = proxyURL
        app.launch()
        XCTAssertTrue(app.buttons["chat-header-sidebar"].waitForExistence(timeout: 10))
        openTab("设置")
        app.buttons["文件"].tap()
        openFileSpaceForUpload(spaceID)
        app.buttons["上传"].tap()
        let fixture = localDocument("xopc-ios-retry-e2e-20261005")
        guard fixture.waitForExistence(timeout: 8) else {
            throw XCTSkip("The simulator's local Files provider does not contain the retry fixture")
        }
        fixture.tap()

        // The chunk uploader retries transient failures with capped exponential backoff.
        guard app.alerts["上传失败"].waitForExistence(timeout: 75) else {
            return XCTFail("Expected a retry prompt after automatic retries were exhausted")
        }
        XCTAssertTrue(app.staticTexts["上传暂时失败，请检查网络后重试。"].exists)
        XCTAssertTrue(app.buttons["重试"].exists)
        capture("32-file-upload-retry")
        app.buttons["重试"].tap()

        var uploaded: FileIDItem?
        for _ in 0 ..< 10 {
            uploaded = try await fileResources(spaceID: spaceID, token: token).first { $0.name == fileName }
            if uploaded != nil {
                break
            }
            try await Task.sleep(for: .seconds(1))
        }
        let uploadedFile = try XCTUnwrap(uploaded)
        let content = try await fileContents(id: uploadedFile.id, token: token)
        XCTAssertEqual(content, "iOS upload retry acceptance fixture.\n")
        try await deleteFile(id: uploadedFile.id, token: token)
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = uiTestGatewayURL
        app.launch()
    }

    func testNoteEditorRetriesTransientAttachmentUploadFailure() async throws {
        guard let token = ProcessInfo.processInfo.environment["XOPC_E2E_GATEWAY_TOKEN"],
              let proxyURL = ProcessInfo.processInfo.environment["XOPC_E2E_GATEWAY_PROXY_URL"]
        else {
            throw XCTSkip("Gateway token and a one-shot note attachment fault proxy are required")
        }
        let before = try await noteIDs(token: token)
        let title = "iOS attachment retry \(Int(Date().timeIntervalSince1970))"

        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = proxyURL
        app.launch()
        XCTAssertTrue(app.buttons["chat-header-sidebar"].waitForExistence(timeout: 10))
        openTab("笔记")
        app.buttons["notes-create-text"].tap()
        let titleField = app.descendants(matching: .any)["note-canvas-title"].firstMatch
        XCTAssertTrue(titleField.waitForExistence(timeout: 5))
        titleField.tap()
        titleField.typeText(title)
        app.descendants(matching: .any)["note-block-editor-0"].firstMatch.tap()
        app.buttons["note-accessory-insert"].tap()
        app.buttons["本地文件"].tap()
        let fixture = localDocument("xopc-ios-retry-e2e-20261005")
        guard fixture.waitForExistence(timeout: 8) else {
            throw XCTSkip("The simulator's local Files provider does not contain the retry fixture")
        }
        fixture.tap()
        let alert = app.alerts["笔记已保存，附件待上传"]
        guard alert.waitForExistence(timeout: 12) else {
            return XCTFail("Expected an attachment retry prompt after the first upload")
        }
        XCTAssertTrue(alert.staticTexts["上传暂时失败，请检查网络后重试。"].exists)
        let created = try await noteIDs(token: token).subtracting(before)
        XCTAssertEqual(created.count, 1)
        let noteID = try XCTUnwrap(created.first)
        createdNoteID = noteID
        let beforeRetry = try await noteAttachmentNames(id: noteID, token: token)
        XCTAssertTrue(beforeRetry.isEmpty)
        capture("note-attachment-upload-retry")
        alert.buttons["重试"].tap()
        try await verifyAttachmentRetry(noteID: noteID, token: token, before: before, title: title)
    }

    private func verifyAttachmentRetry(noteID: String, token: String, before: Set<String>, title: String) async throws {
        var attachmentNames: [String] = []
        for _ in 0 ..< 20 {
            attachmentNames = try await noteAttachmentNames(id: noteID, token: token)
            if !attachmentNames.isEmpty {
                break
            }
            try await Task.sleep(for: .milliseconds(500))
        }
        XCTAssertEqual(attachmentNames, ["xopc-ios-retry-e2e-20261005.txt"])
        let afterRetry = try await noteIDs(token: token).subtracting(before)
        XCTAssertEqual(afterRetry, [noteID])
        app.buttons["note-toolbar-done"].tap()
        XCTAssertTrue(app.staticTexts[title].waitForExistence(timeout: 10))
        capture("note-attachment-upload-recovered")
    }

    private func openTab(_ label: String) {
        let destination = ["助手": "assistant", "对话": "conversations", "任务": "tasks", "笔记": "notes", "资料": "library",
                           "设置": "profile"][label] ?? label
        app.openHomeDestination(destination)
    }

    private func openNewConversation() {
        app.startNewChat()
        XCTAssertTrue(app.buttons["chat-header-sidebar"].waitForExistence(timeout: 5))
    }

    private func relaunchInEnglish() {
        app.terminate()
        app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        if let token = ProcessInfo.processInfo.environment["XOPC_E2E_GATEWAY_TOKEN"] {
            app.launchEnvironment["XOPC_E2E_GATEWAY_TOKEN"] = token
        }
        app.launchEnvironment["XOPC_UI_TEST_LANGUAGE"] = "english"
        app.launchEnvironment["XOPC_UI_TEST_RESET_NAVIGATION"] = "1"
        app.launchEnvironment["XOPC_UI_TEST_SYNTHETIC_AUDIO"] = "1"
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = uiTestGatewayURL
        app.launch()
        XCTAssertTrue(app.buttons["chat-header-sidebar"].waitForExistence(timeout: 10))
    }

    private func checkAutomationCreation() {
        app.buttons["automation-create-in-chat"].tap()
        XCTAssertTrue(app.navigationBars["用对话创建定时任务"].waitForExistence(timeout: 5))
        app.buttons["automation-setup-close"].tap()
    }

    private func checkTaskFilters() {
        app.selectPageOption("tasks-filter-completed", from: "tasks-filter-menu")
        app.selectPageOption("tasks-filter-active", from: "tasks-filter-menu")
    }

    private func captureTextNoteJourneys() {
        XCTAssertTrue(app.navigationBars["笔记"].waitForExistence(timeout: 5))
        app.swipeDown()
        let noteSearch = app.searchFields.firstMatch
        guard noteSearch.waitForExistence(timeout: 5) else { return }
        noteSearch.tap()
        noteSearch.typeText("Recurring work spec")
        noteSearch.typeText("\n")
        guard openCell(at: 1) else { return }
        XCTAssertTrue(app.navigationBars["笔记"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["添加附件"].exists)
        capture("33-text-note-detail")
        app.buttons["编辑"].tap()
        XCTAssertTrue(app.navigationBars["编辑笔记"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["粗体"].exists)
        XCTAssertTrue(app.buttons["一级标题"].exists)
        capture("34-editor")
        app.buttons["取消"].tap()
    }

    private func relaunch() {
        app.terminate()
        app.launch()
        XCTAssertTrue(app.buttons["chat-header-sidebar"].waitForExistence(timeout: 10))
    }

    private func tapIfExists(_ label: String) {
        let button = app.buttons[label]
        if button.waitForExistence(timeout: 3), button.isHittable {
            button.tap()
        }
    }

    private func tapPickerOption(_ label: String) {
        let button = app.buttons[label]
        if button.waitForExistence(timeout: 2), button.isHittable {
            button.tap()
            return
        }
        let text = app.staticTexts[label]
        XCTAssertTrue(text.waitForExistence(timeout: 3), "Missing picker option: \(label)")
        text.tap()
    }

    private func openConversationWithMessages() {
        let id = ProcessInfo.processInfo.environment["XOPC_E2E_CONVERSATION_ID"]
        let row = id.map { app.buttons["conversation-row-\($0)"] } ??
            app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "conversation-row-")).firstMatch
        app.tapVisibleRow(row)
        XCTAssertTrue(app.descendants(matching: .any)["assistant-chat-composer"].firstMatch.waitForExistence(timeout: 10))
    }

    private func openCell(at index: Int) -> Bool {
        let cell = app.cells.element(boundBy: index)
        let expectation = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "exists == true AND hittable == true"),
            object: cell
        )
        guard XCTWaiter.wait(for: [expectation], timeout: 8) == .completed else { return false }
        cell.tap()
        return true
    }

    private func navigateBack() {
        let back = app.buttons["BackButton"]
        if back.waitForExistence(timeout: 3), back.isHittable {
            back.tap()
        }
    }

    private func dismissSheet() {
        if app.buttons["完成"].exists {
            app.buttons["完成"].tap()
        } else if app.buttons["取消"].exists {
            app.buttons["取消"].tap()
        } else {
            app.swipeDown()
        }
    }

    private struct NoteIDPage: Decodable {
        let items: [NoteIDItem]
    }

    private struct NoteIDItem: Decodable { let id: String }

    private struct FileIDPage: Decodable, Sendable { let items: [FileIDItem] }
    private struct FileIDItem: Decodable, Sendable { let id: String; let name: String }
    private struct FileSpaceIDEnvelope: Decodable { let space: FileSpaceID }
    private struct FileSpaceID: Decodable { let id: String }

    private static func removeFileNamed(_ name: String, spaceID: String, token: String) async throws {
        guard let listURL = URL(string: "\(uiTestGatewayURL)/api/files/spaces/\(spaceID)/children") else { return }
        var listRequest = URLRequest(url: listURL)
        listRequest.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (data, _) = try await URLSession.shared.data(for: listRequest)
        if let created = try JSONDecoder().decode(FileIDPage.self, from: data).items.first(where: { $0.name == name }),
           let deleteURL = URL(string: "\(uiTestGatewayURL)/api/files/\(created.id)")
        {
            var deleteRequest = URLRequest(url: deleteURL)
            deleteRequest.httpMethod = "DELETE"
            deleteRequest.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            _ = try await URLSession.shared.data(for: deleteRequest)
        }
    }

    private func createTestFile(name: String, content: String, spaceID: String, token: String) async throws {
        let boundary = "xopc-ios-ui-test-\(UUID().uuidString)"
        var body = Data()
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"directory\"\r\n\r\n\r\n".utf8))
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(name)\"\r\nContent-Type: text/plain\r\n\r\n".utf8))
        body.append(Data(content.utf8))
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        var request = try URLRequest(url: XCTUnwrap(URL(string: "\(uiTestGatewayURL)/api/files/spaces/\(spaceID)/upload")))
        request.httpMethod = "POST"
        request.httpBody = body
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (_, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 201)
    }

    private func defaultFileSpaceID(token: String) async throws -> String {
        var request = try URLRequest(url: XCTUnwrap(URL(string: "\(uiTestGatewayURL)/api/files/default-space")))
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        return try JSONDecoder().decode(FileSpaceIDEnvelope.self, from: data).space.id
    }

    private func fileResources(spaceID: String, token: String) async throws -> [FileIDItem] {
        var request = try URLRequest(url: XCTUnwrap(URL(string: "\(uiTestGatewayURL)/api/files/spaces/\(spaceID)/children")))
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        return try JSONDecoder().decode(FileIDPage.self, from: data).items
    }

    private func deleteFile(id: String, token: String) async throws {
        var request = try URLRequest(url: XCTUnwrap(URL(string: "\(uiTestGatewayURL)/api/files/\(id)")))
        request.httpMethod = "DELETE"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (_, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
    }

    private func fileContents(id: String, token: String) async throws -> String {
        var request = try URLRequest(url: XCTUnwrap(URL(string: "\(uiTestGatewayURL)/api/files/\(id)/content")))
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        return try XCTUnwrap(String(data: data, encoding: .utf8))
    }

    private func noteIDs(token: String) async throws -> Set<String> {
        var request = try URLRequest(url: XCTUnwrap(URL(string: "\(uiTestGatewayURL)/api/notes?limit=100")))
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        return try Set(JSONDecoder().decode(NoteIDPage.self, from: data).items.map(\.id))
    }

    private func deleteNote(id: String, token: String) async throws {
        var request = try URLRequest(url: XCTUnwrap(URL(string: "\(uiTestGatewayURL)/api/notes/\(id)")))
        request.httpMethod = "DELETE"
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (_, response) = try await URLSession.shared.data(for: request)
        XCTAssertTrue((200 ..< 300).contains((response as? HTTPURLResponse)?.statusCode ?? 0))
    }

    private func noteAttachmentNames(id: String, token: String) async throws -> [String] {
        var request = try URLRequest(url: XCTUnwrap(URL(string: "\(uiTestGatewayURL)/api/notes/\(id)")))
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let note = try XCTUnwrap(payload["note"] as? [String: Any])
        let attachments = note["attachments"] as? [[String: Any]] ?? []
        return attachments.compactMap { $0["fileName"] as? String }
    }

    private func logAccessibilityIssue(_ issue: XCUIAccessibilityAuditIssue) -> Bool {
        print("Accessibility audit: \(issue.compactDescription) — \(issue.detailedDescription)")
        if let element = issue.element {
            print(element.debugDescription)
        }
        return false
    }

    private func performCoreAccessibilityAudit() throws {
        try app.performAccessibilityAudit(for: [
            .elementDetection,
            .hitRegion,
            .sufficientElementDescription,
            .textClipped,
            .trait
        ], logAccessibilityIssue)
    }

    private func performContentAccessibilityAudit() throws {
        try app.performAccessibilityAudit(for: [
            .elementDetection,
            .sufficientElementDescription,
            .textClipped,
            .trait
        ], logAccessibilityIssue)
    }

    private func assertVoiceDetailHitTargets() {
        for identifier in ["note-recording-play-toggle", "note-recording-open-transcript"] {
            let button = app.buttons[identifier]
            guard button.exists else { continue }
            XCTAssertGreaterThanOrEqual(button.frame.height, 32, "Voice detail button is too short: \(identifier)")
        }
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}

@MainActor
final class GatewayPairingE2EUITests: XCTestCase {
    // swiftlint:disable:next function_body_length
    func testPairsWithLocalGateway() async throws {
        guard let token = ProcessInfo.processInfo.environment["XOPC_E2E_GATEWAY_TOKEN"], !token.isEmpty else {
            throw XCTSkip("A local Gateway token is required")
        }
        let baseURL = try XCTUnwrap(URL(string: uiTestGatewayURL))
        let created = try await request(baseURL: baseURL, token: token, path: "/api/device-pairing/setups",
                                        method: "POST", body: ["targetKind": "mobile"])
        let setup = try XCTUnwrap(created["setup"] as? [String: Any])
        let setupID = try XCTUnwrap(setup["id"] as? String)
        let link = try XCTUnwrap((setup["universalLinkV5"] ?? setup["universalLink"]) as? String)
        let app = XCUIApplication()
        app.launchArguments += ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        app.launchEnvironment["XOPC_UI_TEST_LANGUAGE"] = "chinese"
        app.launch()
        XCTAssertFalse(app.buttons["chat-header-sidebar"].exists)
        let field = app.descendants(matching: .any)["gateway-pairing-link"]
        if !field.exists {
            let manual = app.descendants(matching: .any)["gateway-pairing-manual"]
            XCTAssertTrue(manual.waitForExistence(timeout: 10))
            manual.tap()
        }
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.tap()
        if let existing = field.value as? String, !existing.isEmpty {
            field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: existing.count))
        }
        field.typeText(link)
        app.descendants(matching: .any)["gateway-pairing-submit"].tap()

        var pending: [String: Any]?
        for _ in 0 ..< 30 {
            let status = try await request(baseURL: baseURL, token: token,
                                           path: "/api/device-pairing/setups/\(setupID)")
            pending = status["request"] as? [String: Any]
            if pending != nil {
                break
            }
            let pairingError = app.descendants(matching: .any)["gateway-pairing-error"]
            if pairingError.exists {
                XCTFail(pairingError.label)
                return
            }
            try await Task.sleep(for: .seconds(1))
        }
        XCTAssertNotNil(pending, "The app did not submit a pairing request to the local Gateway")
        let requestID = try XCTUnwrap(pending?["requestId"] as? String)
        let revision = try XCTUnwrap(pending?["revision"] as? Int)
        _ = try await request(baseURL: baseURL, token: token,
                              path: "/api/device-pairing/requests/\(requestID)/decision",
                              method: "POST", body: ["decision": "approve", "expectedRevision": revision])

        var result: [String: Any]?
        for _ in 0 ..< 25 {
            let status = try await request(baseURL: baseURL, token: token,
                                           path: "/api/device-pairing/setups/\(setupID)")
            result = status["request"] as? [String: Any]
            if result?["status"] as? String == "completed" {
                break
            }
            try await Task.sleep(for: .seconds(1))
        }
        XCTAssertEqual(result?["status"] as? String, "completed")
        XCTAssertTrue(app.buttons["chat-header-sidebar"].waitForExistence(timeout: 10))
        let testDeviceID = try XCTUnwrap(result?["deviceId"] as? String)
        _ = try await request(baseURL: baseURL, token: token,
                              path: "/api/endpoint-tools/devices/revoke", method: "POST",
                              body: ["ids": [testDeviceID]])
    }

    private func request(baseURL: URL, token: String, path: String, method: String = "GET",
                         body: [String: Any]? = nil) async throws -> [String: Any]
    {
        var request = URLRequest(url: baseURL.appending(path: path))
        request.httpMethod = method
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        XCTAssertTrue((200 ..< 300).contains((response as? HTTPURLResponse)?.statusCode ?? 0))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }
}

@MainActor
final class MobileTaskActionsUITests: XCTestCase {
    func testTaskExternalActionsAndAdaPendingJourney() async throws {
        continueAfterFailure = false
        let fixtureBase = ProcessInfo.processInfo.environment["XOPC_PARITY_FIXTURE_URL"] ?? "http://127.0.0.1:18791"
        let journey = fixtureBase + "/approval-journey/" + UUID().uuidString
        let app = XCUIApplication()
        app.launchArguments += ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        app.launchEnvironment["XOPC_UI_TEST_LANGUAGE"] = "chinese"
        app.launchEnvironment["XOPC_E2E_GATEWAY_TOKEN"] = "synthetic-layout-fixture"
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = journey
        app.launchEnvironment["XOPC_UI_TEST_RESET_NAVIGATION"] = "1"
        app.launch()

        confirmTaskExternalActions(in: app)
        app.terminate()
        app.launch()
        resolveAdaPendingItems(in: app)
        try await verifyApprovalJourney(journey)
    }

    private func confirmTaskExternalActions(in app: XCUIApplication) {
        app.openHomeDestination("tasks")
        app.tapVisibleRow(app.buttons["task-task-header"])
        let details = app.buttons["task-chat-details-tip"]
        XCTAssertTrue(details.waitForExistence(timeout: 10))
        details.tap()
        let approve = app.buttons["external-action-approve-approve-sample"]
        XCTAssertTrue(approve.waitForExistence(timeout: 8))
        capture(app, name: "task-external-actions-pending")
        approve.tap()
        let cancel = app.alerts.buttons["取消"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 5))
        cancel.tap()
        let executed = app.staticTexts["external-action-status-approve-sample"]
        XCTAssertEqual(executed.label, "待审批")
        approve.tap()
        let confirmApprove = app.alerts.buttons["批准并执行"]
        XCTAssertTrue(confirmApprove.waitForExistence(timeout: 5))
        confirmApprove.tap()
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", "已执行"), object: executed)], timeout: 8), .completed)

        let discard = app.buttons["external-action-discard-discard-sample"]
        XCTAssertTrue(discard.waitForExistence(timeout: 5))
        discard.tap()
        let confirmDiscard = app.alerts.buttons["丢弃"]
        XCTAssertTrue(confirmDiscard.waitForExistence(timeout: 5))
        confirmDiscard.tap()
        let discarded = app.staticTexts["external-action-status-discard-sample"]
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", "已丢弃"), object: discarded)], timeout: 8), .completed)
        capture(app, name: "task-external-actions-resolved")
    }

    private func resolveAdaPendingItems(in app: XCUIApplication) {
        app.openHomeDestination("assistant")
        app.buttons["chat-header-assistant"].tap()
        let pendingApproval = app.buttons["assistant-pending-approve-pending-review"]
        XCTAssertTrue(pendingApproval.waitForExistence(timeout: 8))
        capture(app, name: "ada-pending-items")
        pendingApproval.tap()
        let confirmPending = app.alerts.buttons["采纳"]
        XCTAssertTrue(confirmPending.waitForExistence(timeout: 5))
        XCTAssertTrue(app.alerts.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "验收用的主动草稿")).firstMatch.exists)
        confirmPending.tap()
        XCTAssertTrue(pendingApproval.waitForNonExistence(timeout: 8))
        let handled = app.buttons["assistant-pending-approve-pending-handled"]
        XCTAssertTrue(handled.waitForExistence(timeout: 5))
        handled.tap()
        XCTAssertTrue(handled.waitForNonExistence(timeout: 8))
        let digest = app.buttons["assistant-pending-digest-pending-digest"]
        XCTAssertTrue(digest.waitForExistence(timeout: 5))
        digest.tap()
        XCTAssertTrue(digest.waitForNonExistence(timeout: 8))
        capture(app, name: "ada-pending-items-resolved")
    }

    private func verifyApprovalJourney(_ journey: String) async throws {
        let url = try XCTUnwrap(URL(string: journey + "/fixture/approval-state"))
        let (data, _) = try await URLSession.shared.data(from: url)
        let state = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(state["decisions"] as? [[String: String]], [
            ["id": "approve-sample", "decision": "approve"], ["id": "discard-sample", "decision": "discard"]
        ])
        XCTAssertEqual(state["executed"] as? [String], ["approve-sample"])
        XCTAssertEqual(state["resolved"] as? [String: String], [
            "pending-review": "approve", "pending-handled": "approve", "pending-digest": "move_to_digest"
        ])
    }

    private func capture(_ app: XCUIApplication, name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}

@MainActor
// swiftlint:disable:next type_body_length
final class MobileLayoutParityUITests: XCTestCase {
    private var app: XCUIApplication!

    private var fixtureBase: String {
        ProcessInfo.processInfo.environment["XOPC_PARITY_FIXTURE_URL"] ?? "http://127.0.0.1:18791"
    }

    override func setUp() async throws {
        continueAfterFailure = false
        app = XCUIApplication()
        app.launchArguments += ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        app.launchEnvironment["XOPC_UI_TEST_LANGUAGE"] = "chinese"
        app.launchEnvironment["XOPC_E2E_GATEWAY_TOKEN"] = "synthetic-layout-fixture"
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = fixtureBase
        app.launchEnvironment["XOPC_UI_TEST_RESET_NAVIGATION"] = "1"
        app.launch()
        XCTAssertTrue(app.buttons["chat-header-sidebar"].waitForExistence(timeout: 10))
    }

    func testGlobalTasksSearchAndCreate() {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = fixtureBase + "/workspace-parity"
        app.launch()
        tab("tasks")
        XCTAssertTrue(app.buttons["task-task-header"].waitForExistence(timeout: 8))
        let search = app.textFields["tasks-search"]
        XCTAssertFalse(search.exists)
        let openSearch = app.buttons["tasks-open-search"]
        XCTAssertTrue(openSearch.waitForExistence(timeout: 5))
        openSearch.tap()
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("80")
        XCTAssertTrue(app.buttons["task-task-history-80"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["task-task-header"].exists)
        app.buttons["tasks-open-search-close"].tap()
        let create = app.buttons["tasks-create"]
        XCTAssertTrue(create.waitForExistence(timeout: 5))
        create.tap()
        XCTAssertTrue(app.navigationBars["新建任务"].waitForExistence(timeout: 5))
        let title = app.textFields["任务标题"]
        title.tap()
        title.typeText("模拟器新增任务")
        app.navigationBars["新建任务"].buttons["保存"].tap()
        XCTAssertTrue(app.staticTexts["模拟器新增任务"].firstMatch.waitForExistence(timeout: 10))
        capture("task-created-from-tasks")
    }

    func testProjectRemainsUsableWhenNotesFail() {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = fixtureBase + "/project-partial"
        app.launch()
        tab("projects")
        let project = app.descendants(matching: .any)["project-fixture-project"].firstMatch
        XCTAssertTrue(project.waitForExistence(timeout: 8))
        project.tap()
        XCTAssertTrue(app.navigationBars["项目详情"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["资料测试项目"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["project-add"].isHittable)
        XCTAssertTrue(app.buttons["重试"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.alerts.firstMatch.exists)
        capture("project-partial-retry")
    }

    func testFilesShowsRecentAndSpaceAndReturnsToRoot() {
        tab("profile")
        app.buttons["文件"].tap()
        XCTAssertTrue(app.staticTexts["最近文件"].firstMatch.waitForExistence(timeout: 5))
        let space = app.buttons["测试文件空间"].firstMatch
        XCTAssertTrue(space.waitForExistence(timeout: 5))
        space.tap()
        XCTAssertTrue(app.buttons["上传"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["版本验收.txt"].firstMatch.waitForExistence(timeout: 5))
        app.navigationBars.buttons["BackButton"].firstMatch.tap()
        XCTAssertTrue(space.waitForExistence(timeout: 5))
        capture("files-root-spaces-and-recent")
    }

    func testChatSettingsLinkOpensLanguageAndReturns() {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = fixtureBase + "/settings-link"
        app.launch()
        app.openHomeDestination("assistant")
        let link = app.links["打开语言设置"].firstMatch
        XCTAssertTrue(link.waitForExistence(timeout: 8))
        link.tap()
        let settings = app.navigationBars["语言"]
        XCTAssertTrue(settings.waitForExistence(timeout: 5))
        settings.buttons.firstMatch.tap()
        XCTAssertTrue(link.waitForExistence(timeout: 8))
        capture("settings-link-return")
    }

    func testChatMcpLinkPrefillsConnectionAndWaitsForConfirmation() {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = fixtureBase + "/settings-link"
        app.launch()
        app.openHomeDestination("assistant")
        let link = app.links["打开连接设置"].firstMatch
        XCTAssertTrue(link.waitForExistence(timeout: 8))
        link.tap()
        let address = app.textFields["capability-field-url"]
        XCTAssertTrue(address.waitForExistence(timeout: 5))
        XCTAssertEqual(address.value as? String, "https://example.com/mcp")
        XCTAssertTrue(app.buttons["capability-panel-create"].exists)
        XCTAssertFalse(app.buttons["capability-panel-save"].exists)
        app.buttons["capability-panel-close"].tap()
        XCTAssertTrue(link.waitForExistence(timeout: 5))
    }

    func testInlineSkillKeepsTextBeforeSlash() {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_TOKEN"] = "inline-skill-\(UUID().uuidString)"
        app.launch()
        openChat()
        let composer = app.textFields["assistant-chat-composer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 5))
        composer.tap()
        composer.typeText("Please /meet")
        let skill = app.buttons["composer-palette-skill:meeting"]
        XCTAssertTrue(skill.waitForExistence(timeout: 8))
        skill.tap()
        XCTAssertEqual(composer.value as? String, "Please /skill:meeting ")
        capture("inline-skill-in-draft")
    }

    func testNotesSearchUpdatesResultsAndRestoresList() {
        openSecondaryPage("notes")
        let note = app.descendants(matching: .any)["note-row-note-1"].firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 6))
        app.buttons["notes-open-search"].tap()
        let search = app.descendants(matching: .any)["notes-search-field"].firstMatch
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText("no matching note")
        XCTAssertTrue(app.staticTexts["没有匹配的笔记"].waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons.matching(identifier: "note-row-note-1").allElementsBoundByIndex.contains(where: \.isHittable))
        app.buttons["notes-open-search-close"].tap()
        XCTAssertTrue(note.waitForExistence(timeout: 6))
        capture("notes-search-restored")
    }

    func testGlobalNotesOpenRichDetailAndEditor() {
        tab("notes")
        XCTAssertTrue(app.navigationBars["笔记"].waitForExistence(timeout: 5))
        let note = app.buttons.matching(identifier: "note-row-note-1").firstMatch
        app.tapVisibleRow(note)
        XCTAssertTrue(app.staticTexts["格式示例"].waitForExistence(timeout: 5))
        app.buttons["note-detail-more"].tap()
        app.buttons["编辑正文"].tap()
        let done = app.buttons["note-toolbar-done"]
        XCTAssertTrue(done.waitForExistence(timeout: 5))
        XCTAssertTrue(app.descendants(matching: .any)["note-canvas-title"].firstMatch.exists)
        done.tap()
        XCTAssertTrue(app.staticTexts["格式示例"].waitForExistence(timeout: 5))
        app.navigationBars.buttons["BackButton"].firstMatch.tap()
        XCTAssertTrue(note.waitForExistence(timeout: 5))
    }

    func testNoteOutlineAndDraftSurviveRelaunch() {
        tab("notes")
        let note = app.buttons.matching(identifier: "note-row-note-1").firstMatch
        app.tapVisibleRow(note)
        let readingTools = app.buttons["note-reading-tools"]
        XCTAssertTrue(readingTools.waitForExistence(timeout: 5))
        readingTools.tap()
        XCTAssertTrue(app.navigationBars["目录"].waitForExistence(timeout: 5))
        app.buttons["格式示例"].tap()
        XCTAssertTrue(app.navigationBars["目录"].waitForNonExistence(timeout: 5))
        app.navigationBars.buttons["BackButton"].firstMatch.tap()

        let draftText = "Recovered offline note"
        app.buttons["notes-create-text"].tap()
        let title = app.descendants(matching: .any)["note-canvas-title"].firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        title.tap()
        title.typeText(draftText)
        XCTAssertEqual(title.value as? String, draftText)
        app.terminate()
        app.launch()
        tab("notes")
        app.buttons["notes-create-text"].tap()
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        XCTAssertEqual(title.value as? String, draftText)
        app.navigationBars.buttons["BackButton"].firstMatch.tap()
        XCTAssertTrue(title.waitForNonExistence(timeout: 5))
    }

    func testCapabilityNavigationOpensSpecificCategoryDirectly() {
        app.selectCapability("capability-category-skills")
        XCTAssertTrue(app.buttons["capability-row-meeting-skill"].waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["capability-page-menu"].exists)

        app.terminate()
        app.launchEnvironment.removeValue(forKey: "XOPC_UI_TEST_RESET_NAVIGATION")
        app.launch()
        app.selectCapability("capability-category-skills")
        XCTAssertTrue(app.buttons["capability-row-meeting-skill"].waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["capability-page-menu"].exists)
    }

    func testGatewayManagementDismissesToSettings() {
        tab("profile")
        let gateway = app.buttons["网关管理"]
        XCTAssertTrue(gateway.waitForExistence(timeout: 5))
        gateway.tap()
        XCTAssertTrue(app.navigationBars["网关管理"].waitForExistence(timeout: 5))
        app.buttons["添加"].tap()
        XCTAssertTrue(app.buttons["gateway-pairing-scan"].waitForExistence(timeout: 5))
        app.buttons["gateway-pairing-back"].tap()
        XCTAssertTrue(app.navigationBars["网关管理"].waitForExistence(timeout: 5))
        app.buttons["完成"].tap()
        XCTAssertTrue(gateway.waitForExistence(timeout: 5))
        XCTAssertTrue(gateway.isHittable)
    }

    func testModelSettingsShowsTaskAndMediaPickersInline() {
        tab("profile")
        let entry = app.buttons["settings-models"]
        XCTAssertTrue(entry.waitForExistence(timeout: 6))
        if !entry.isHittable {
            app.swipeUp()
        }
        entry.tap()

        let taskModel = app.buttons["model-task-coding"]
        XCTAssertTrue(taskModel.waitForExistence(timeout: 6))
        taskModel.tap()
        XCTAssertTrue(app.buttons["model-choice-inherit"].waitForExistence(timeout: 6))
        app.buttons["关闭"].tap()

        let speechModel = app.buttons["model-setting-speech"]
        if !speechModel.isHittable {
            app.swipeUp()
        }
        XCTAssertTrue(speechModel.waitForExistence(timeout: 6))
        speechModel.tap()
        XCTAssertTrue(app.buttons["model-choice-fixture/tts"].waitForExistence(timeout: 6))
    }

    func testCloudMusicAndVideoModelsCanBeSelected() {
        tab("profile")
        let entry = app.buttons["settings-models"]
        XCTAssertTrue(entry.waitForExistence(timeout: 6))
        if !entry.isHittable {
            app.swipeUp()
        }
        entry.tap()

        for kind in ["music", "video"] {
            let setting = app.buttons["model-setting-\(kind)"]
            for _ in 0 ..< 3 where !setting.isHittable {
                app.swipeUp()
            }
            XCTAssertTrue(setting.isHittable, "The \(kind) setting should be reachable")
            setting.tap()

            let cloud = app.buttons["model-choice-xopc-cloud/\(kind)"]
            XCTAssertTrue(cloud.waitForExistence(timeout: 6))
            cloud.tap()
            let confirm = app.buttons["model-settings-confirm"]
            XCTAssertTrue(confirm.isEnabled)
            confirm.tap()
            XCTAssertTrue(confirm.waitForNonExistence(timeout: 6))
            let selected = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label CONTAINS %@", "XOPC Cloud"), object: setting)
            XCTAssertEqual(XCTWaiter.wait(for: [selected], timeout: 6), .completed, "The \(kind) choice should be saved")
        }
    }

    func testAutomationAndLibraryFiltersRestoreIndependently() {
        openSecondaryPage("automations")
        let filterButton = app.buttons["automation-filter-button"]
        XCTAssertTrue(filterButton.waitForExistence(timeout: 6))
        filterButton.tap()
        XCTAssertTrue(app.buttons["automation-filter-paused"].waitForExistence(timeout: 5))
        app.buttons["automation-filter-paused"].tap()

        openSecondaryPage("library")
        app.selectPageOption("library-scope-favorites", from: "space-scope-menu")
        openSecondaryPage("automations")
        XCTAssertTrue(filterButton.waitForExistence(timeout: 6))
        filterButton.tap()
        let paused = app.buttons["automation-filter-paused"]
        XCTAssertTrue(paused.waitForExistence(timeout: 6))
        XCTAssertTrue(paused.isSelected)
        app.buttons["automation-filter-all"].tap()

        openSecondaryPage("library")
        let favoritesMenu = app.buttons.matching(identifier: "space-scope-menu")
            .matching(NSPredicate(format: "label CONTAINS %@", "收藏")).firstMatch
        XCTAssertTrue(favoritesMenu.waitForExistence(timeout: 6))
        app.selectPageOption("library-scope-all", from: "space-scope-menu")
    }

    func testSecondaryLibrarySearchKeepsQueryAcrossScopes() {
        openSecondaryPage("library")
        let row = app.buttons["space-item-55555555-5555-4555-8555-555555555555"]
        app.selectPageOption("library-scope-all", from: "space-scope-menu")
        XCTAssertTrue(row.waitForExistence(timeout: 6))
        app.buttons["space-open-search"].tap()
        let field = app.textFields["space-search"]
        XCTAssertTrue(field.waitForExistence(timeout: 4))
        field.tap()
        field.typeText("unlikely-file-2049")
        XCTAssertEqual(field.value as? String, "unlikely-file-2049")
        XCTAssertTrue(app.staticTexts["没有匹配的资料"].waitForExistence(timeout: 5))
        XCTAssertFalse(row.isHittable)
        app.selectPageOption("library-scope-trash", from: "space-scope-menu")
        XCTAssertEqual(field.value as? String, "unlikely-file-2049")
        app.buttons["secondary-search-back"].tap()
        XCTAssertFalse(field.exists)
        let trashMenu = app.buttons.matching(identifier: "space-scope-menu")
            .matching(NSPredicate(format: "label CONTAINS %@", "回收站")).firstMatch
        XCTAssertTrue(trashMenu.waitForExistence(timeout: 5))
        app.selectPageOption("library-scope-all", from: "space-scope-menu")
        XCTAssertTrue(row.waitForExistence(timeout: 6))
        capture("library-secondary-scopes")
    }

    private func openSecondaryPage(_ id: String) {
        app.openMore()
        XCTAssertTrue(app.tapMoreEntry("more-\(id)"))
        let searchID = ["projects": "projects-open-search", "automations": "automation-open-search",
                        "notes": "notes-open-search", "library": "space-open-search"][id]
        if let searchID {
            let search = app.buttons[searchID]
            XCTAssertTrue(search.waitForExistence(timeout: 5))
            XCTAssertTrue(search.isHittable)
        }
    }

    func testNextTurnSuggestionRendersBelowReplyAndSendsDirectly() async throws {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = fixtureBase + "/next-turn"
        let token = "next-turn-fixture-\(UUID().uuidString)"
        app.launchEnvironment["XOPC_E2E_GATEWAY_TOKEN"] = token
        app.launch()
        tab("assistant")

        let suggestion = app.buttons["assistant-next-turn-suggestion"]
        XCTAssertTrue(suggestion.waitForExistence(timeout: 15))
        let composer = app.descendants(matching: .any)["assistant-chat-composer"].firstMatch
        XCTAssertFalse(composer.frame.contains(CGPoint(x: suggestion.frame.midX, y: suggestion.frame.midY)))
        XCTAssertLessThanOrEqual(suggestion.frame.maxY, composer.frame.minY)
        XCTAssertFalse(app.buttons["assistant-chat-send"].exists)
        XCTAssertTrue(suggestion.isEnabled)
        XCTAssertTrue(suggestion.label.contains("把刚才的结果拆成三个步骤"))
        suggestion.tap()

        XCTAssertTrue(suggestion.waitForNonExistence(timeout: 5))
        var request = try URLRequest(url: XCTUnwrap(URL(string: fixtureBase + "/next-turn/fixture/submissions")))
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        var count = 0
        for _ in 0 ..< 20 {
            let (data, _) = try await URLSession.shared.data(for: request)
            count = try JSONDecoder().decode([String: Int].self, from: data)["count"] ?? 0
            if count > 0 {
                break
            }
            try await Task.sleep(for: .milliseconds(100))
        }
        XCTAssertEqual(count, 1)
        XCTAssertEqual((composer.value as? String) ?? "", "")
        XCTAssertFalse(app.keyboards.firstMatch.exists)
    }

    func testComposerPlacesAddOnTheLeftAndVoiceOnTheRight() {
        let composer = app.descendants(matching: .any)["assistant-chat-composer"].firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 5))
        let add = app.buttons["assistant-actions-toggle"]
        let voice = app.buttons["assistant-voice-toggle"]
        XCTAssertLessThan(add.frame.midX, composer.frame.minX)
        XCTAssertGreaterThan(voice.frame.midX, composer.frame.maxX)
        add.tap()
        let panel = app.descendants(matching: .any)["assistant-action-panel"].firstMatch
        XCTAssertTrue(panel.waitForExistence(timeout: 5))
        app.buttons["关闭添加面板"].tap()
        voice.tap()
        XCTAssertTrue(app.descendants(matching: .any)["chat-hold-to-speak"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["assistant-voice-toggle"].tap()
        XCTAssertTrue(composer.waitForExistence(timeout: 5))
    }

    func testLibraryUsesWorkspaceResultsWithVersionsFavoritesAndTrash() async throws {
        var reset = try URLRequest(url: XCTUnwrap(URL(string: fixtureBase + "/fixture/space-reset")))
        reset.httpMethod = "POST"
        let (_, response) = try await URLSession.shared.data(for: reset)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)

        app.openHomeDestination("library")
        let item = app.buttons["space-item-55555555-5555-4555-8555-555555555555"]
        XCTAssertTrue(item.waitForExistence(timeout: 6))
        XCTAssertFalse(app.staticTexts["最近交付"].exists)
        XCTAssertFalse(app.staticTexts["布局检查笔记"].exists)
        item.tap()
        XCTAssertTrue(app.staticTexts["Library version two"].waitForExistence(timeout: 5))
        app.buttons["preview-actions"].tap()
        app.buttons["preview-version-1"].tap()
        XCTAssertTrue(app.staticTexts["Library version one"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["查看来源"].exists)
        XCTAssertTrue(app.buttons["在对话中使用"].exists)
        app.buttons["preview-actions"].tap()
        app.buttons["preview-favorite"].tap()
        app.buttons["preview-actions"].tap()
        app.buttons["移到回收站"].tap()
        XCTAssertTrue(app.buttons["撤销"].waitForExistence(timeout: 5))
        XCTAssertTrue(item.waitForNonExistence(timeout: 5))
        app.buttons["撤销"].tap()
        XCTAssertTrue(item.waitForExistence(timeout: 5))
        app.selectPageOption("library-scope-favorites", from: "space-scope-menu")
        XCTAssertTrue(item.waitForExistence(timeout: 5))
        app.selectPageOption("library-scope-trash", from: "space-scope-menu")
        XCTAssertTrue(app.staticTexts["回收站为空"].waitForExistence(timeout: 5))
        app.selectPageOption("library-scope-all", from: "space-scope-menu")
        XCTAssertTrue(item.waitForExistence(timeout: 5))
        item.tap()
        app.buttons["在对话中使用"].tap()
        XCTAssertTrue(app.buttons["chat-header-sidebar"].waitForExistence(timeout: 5))
        let attachment = app.buttons["assistant-file-preview"]
        XCTAssertTrue(attachment.waitForExistence(timeout: 5))
        XCTAssertEqual(attachment.label, "验收.txt")
    }

    func testChatHeaderControlsStayInPlaceWhileHistoryScrolls() {
        app.openHomeDestination("assistant")
        let avatar = app.buttons["chat-header-assistant"]
        XCTAssertTrue(avatar.waitForExistence(timeout: 6))
        let timeline = app.scrollViews.firstMatch
        let olderMessage = app.descendants(matching: .any)["chat-message-user-history-1"].firstMatch
        let avatarFrame = avatar.frame
        let voiceCall = app.buttons["chat-header-voice-call"]
        let voiceFrame = voiceCall.frame
        for _ in 0 ..< 6 where !olderMessage.isHittable {
            timeline.swipeDown(velocity: .slow)
        }
        XCTAssertTrue(olderMessage.isHittable)
        XCTAssertEqual(avatar.frame, avatarFrame)
        XCTAssertEqual(voiceCall.frame, voiceFrame)
        capture("ios-scroll-under-assistant-header")
        avatar.tap()
        XCTAssertTrue(app.scrollViews["assistant-overview-scroll"].waitForExistence(timeout: 6))
        app.buttons["assistant-overview-close"].tap()
        XCTAssertTrue(avatar.waitForExistence(timeout: 6))
    }

    func testTappingChatDismissesKeyboardWithoutDiscardingDraft() {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_TOKEN"] = "keyboard-dismiss-\(UUID().uuidString)"
        app.launch()
        openChat()
        let composer = app.textFields["assistant-chat-composer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 5))
        composer.tap()
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        composer.typeText("Keep this draft")

        let conversationArea = app.scrollViews["chat-message-timeline"]
        conversationArea.coordinate(withNormalizedOffset: CGVector(dx: 0.88, dy: 0.55)).tap()
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 5))
        XCTAssertEqual(composer.value as? String, "Keep this draft")
        capture("chat-tap-dismissed-keyboard")
    }

    func testLongTimelineScrollsAndReturnsToLatest() {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = fixtureBase + "/long-history"
        app.launch()
        app.openHomeDestination("assistant")
        openChat()
        let timeline = app.scrollViews["chat-message-timeline"]
        let latest = app.staticTexts["长对话的最新消息"]
        XCTAssertTrue(latest.waitForExistence(timeout: 10))
        XCTAssertTrue(latest.isHittable)
        let jump = app.buttons["chat-jump-bottom"]
        let dragStart = timeline.coordinate(withNormalizedOffset: CGVector(dx: 0.83, dy: 0.32))
        let dragEnd = timeline.coordinate(withNormalizedOffset: CGVector(dx: 0.83, dy: 0.76))
        for _ in 0 ..< 4 where latest.isHittable {
            dragStart.press(forDuration: 0.05, thenDragTo: dragEnd, withVelocity: .slow, thenHoldForDuration: 0)
        }
        XCTAssertFalse(latest.isHittable)
        XCTAssertFalse(jump.exists)
        let downwardStart = timeline.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.58))
        let downwardEnd = timeline.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.47))
        downwardStart.press(forDuration: 0.05, thenDragTo: downwardEnd, withVelocity: .slow, thenHoldForDuration: 0.1)
        capture("long-timeline-after-drag")
        XCTAssertTrue(jump.waitForExistence(timeout: 5))
        XCTAssertTrue(jump.isHittable)
        XCTAssertFalse(app.buttons["chat-sidebar-new"].isHittable)
        XCTAssertFalse(latest.isHittable)
        jump.tap()
        XCTAssertTrue(jump.waitForNonExistence(timeout: 6))
        XCTAssertTrue(latest.isHittable)
        capture("long-timeline-latest")
    }

    func testHistoricalAssistantPreviewOpensFullMessageWithoutViewMore() {
        openChat()
        let timeline = app.scrollViews["chat-message-timeline"]
        let preview = app.buttons["chat-message-preview-long-ai"]
        XCTAssertTrue(timeline.waitForExistence(timeout: 8))
        XCTAssertFalse(preview.exists)

        tab("profile")
        let toggle = app.switches["settings-collapse-long-messages"]
        if !toggle.waitForExistence(timeout: 5) || !toggle.isHittable {
            app.swipeUp()
        }
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        if toggle.value as? String != "1" {
            (toggle.switches.firstMatch.exists ? toggle.switches.firstMatch : toggle).tap()
        }
        let enabled = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", "1"), object: toggle)
        XCTAssertEqual(XCTWaiter.wait(for: [enabled], timeout: 5), .completed)
        openChat()
        XCTAssertTrue(timeline.waitForExistence(timeout: 8))
        for _ in 0 ..< 4 where !preview.isHittable {
            timeline.swipeDown(velocity: .slow)
        }
        XCTAssertTrue(preview.isHittable)
        XCTAssertFalse(app.buttons["查看更多"].exists)
        XCTAssertFalse(app.buttons["View more"].exists)
        capture("historical-assistant-preview")
        preview.tap()
        XCTAssertTrue(app.descendants(matching: .any)["message-detail-content"].firstMatch.waitForExistence(timeout: 6))
        app.buttons["message-detail-close"].tap()
        tab("profile")
        if !toggle.isHittable {
            app.swipeUp()
        }
        (toggle.switches.firstMatch.exists ? toggle.switches.firstMatch : toggle).tap()
        XCTAssertEqual(toggle.value as? String, "0")
    }

    func testReferencePickerSwipesBetweenNotesAndTasks() {
        app.openHomeDestination("assistant")
        app.buttons["assistant-actions-toggle"].tap()
        app.buttons["引用"].tap()

        let note = app.buttons["reference-item-note-note-1"]
        let task = app.buttons["reference-item-task-task-header"]
        XCTAssertTrue(note.waitForExistence(timeout: 6))
        note.swipeLeft()
        XCTAssertTrue(task.waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["reference-tab-task"].isSelected)
        XCTAssertFalse(note.exists)

        task.swipeRight()
        XCTAssertTrue(note.waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["reference-tab-note"].isSelected)
        XCTAssertFalse(task.exists)
    }

    func testAssistantOverviewKeepsAvatarCenteredAndTappableWhenScrolling() {
        app.openHomeDestination("assistant")
        app.buttons["chat-header-assistant"].tap()
        let scroll = app.scrollViews["assistant-overview-scroll"]
        XCTAssertTrue(scroll.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["assistant-overview-task-task-header"].waitForExistence(timeout: 6))
        let avatar = app.buttons["assistant-overview-avatar"]
        let name = app.staticTexts["Ada"].firstMatch
        XCTAssertTrue(avatar.exists)
        XCTAssertTrue(name.exists)

        func assertAvatar(width: CGFloat) {
            XCTAssertEqual(avatar.frame.width, width, accuracy: 1)
            XCTAssertEqual(avatar.frame.midX, name.frame.midX, accuracy: 1)
            XCTAssertLessThanOrEqual(avatar.frame.maxY, name.frame.minY)
        }

        assertAvatar(width: 112)
        capture("ios-assistant-overview-avatar-expanded")
        scroll.swipeUp()
        assertAvatar(width: 64)
        capture("ios-assistant-overview-avatar-collapsed")
        scroll.swipeDown()
        assertAvatar(width: 112)
        scroll.swipeUp()
        assertAvatar(width: 64)
        avatar.tap()
        XCTAssertTrue(app.buttons["assistant-setting-close"].waitForExistence(timeout: 5))
    }

    func testAssistantOverviewScrollTasksAndScheduleDraft() {
        app.openHomeDestination("assistant")
        app.buttons["chat-header-assistant"].tap()
        let scroll = app.scrollViews["assistant-overview-scroll"]
        XCTAssertTrue(scroll.waitForExistence(timeout: 5))
        let task = app.buttons["assistant-overview-task-task-header"]
        XCTAssertTrue(task.waitForExistence(timeout: 6))
        let initialTop = scroll.frame.minY
        scroll.swipeUp(velocity: .slow)
        XCTAssertLessThan(scroll.frame.minY, initialTop)
        app.buttons["assistant-overview-following-tab"].tap()
        let schedule = app.buttons["assistant-overview-add-schedule"]
        XCTAssertTrue(schedule.waitForExistence(timeout: 5))
        schedule.tap()
        let draft = app.descendants(matching: .any)["assistant-chat-composer"].firstMatch
        XCTAssertTrue(draft.waitForExistence(timeout: 5))
        XCTAssertTrue((draft.value as? String)?.contains("帮我设一个自动化：每") == true)
        XCTAssertTrue(app.buttons["assistant-chat-send"].exists)
        XCTAssertFalse(app.textFields["Cron 表达式"].exists)
        app.buttons["chat-header-assistant"].tap()
        XCTAssertTrue(scroll.waitForExistence(timeout: 6))
        app.buttons["assistant-overview-following-tab"].tap()
        let library = app.buttons["assistant-overview-library-tab"]
        XCTAssertTrue(library.waitForExistence(timeout: 5))
        let tasksTab = app.buttons["assistant-overview-tasks-tab"]
        XCTAssertGreaterThan(library.frame.maxX - tasksTab.frame.minX, app.frame.width * 0.8)
        scroll.swipeLeft()
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "selected == true"), object: library
        )], timeout: 5), .completed)
        scroll.swipeRight()
        XCTAssertTrue(app.buttons["assistant-overview-following-tab"].isSelected)
        scroll.swipeRight()
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "selected == true"), object: tasksTab
        )], timeout: 5), .completed)
        library.tap()
        XCTAssertTrue(library.isSelected)
        XCTAssertFalse(tasksTab.isSelected)
        let attachment = app.buttons["chat-attachment-preview-fixture-file"]
        XCTAssertTrue(attachment.waitForExistence(timeout: 6))
        capture("ios-assistant-overview-library")
        attachment.tap()
        XCTAssertTrue(app.staticTexts["File version fixture"].waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["file-save-version"].exists)
        app.buttons["preview-close"].tap()
        app.buttons["assistant-overview-close"].tap()
        XCTAssertTrue(app.buttons["chat-header-assistant"].waitForExistence(timeout: 5))
    }

    func testProjectChatBackPreservesTheProjectAndMainConversation() {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = fixtureBase + "/project-chat"
        app.launch()
        app.openHomeDestination("assistant")
        XCTAssertTrue(app.buttons["chat-header-assistant"].waitForExistence(timeout: 8))
        tab("projects")
        let project = app.descendants(matching: .any)["project-fixture-project"].firstMatch
        XCTAssertTrue(project.waitForExistence(timeout: 5))
        project.tap()
        app.selectPageOption("project-tab-conversations", from: "project-tabs")

        let existing = app.buttons.containing(.staticText, identifier: "已有项目对话").firstMatch
        XCTAssertTrue(existing.waitForExistence(timeout: 6))
        existing.tap()
        let back = app.buttons["project-chat-close"]
        XCTAssertTrue(back.waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["chat-header-identity"].exists)
        XCTAssertFalse(app.buttons["assistant-options"].exists)
        XCTAssertTrue(app.buttons["chat-header-voice-call"].exists)
        XCTAssertTrue(app.openHomeSidebar())
        app.dismissHomeSidebar()
        XCTAssertTrue(back.waitForExistence(timeout: 5))
        back.tap()
        XCTAssertTrue(existing.waitForExistence(timeout: 5))

        let create = app.buttons["新建项目对话"]
        XCTAssertTrue(create.waitForExistence(timeout: 6))
        create.tap()
        XCTAssertTrue(back.waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["chat-header-sidebar"].exists)
        XCTAssertTrue(app.buttons["chat-header-voice-call"].exists)
        let draft = app.descendants(matching: .any)["assistant-chat-composer"].firstMatch
        XCTAssertTrue(draft.waitForExistence(timeout: 5))
        back.tap()
        let detail = app.navigationBars["项目详情"]
        XCTAssertTrue(detail.waitForExistence(timeout: 6))
        XCTAssertTrue(create.exists)
        XCTAssertTrue(app.buttons["对话草稿"].exists)
        detail.buttons.firstMatch.tap()
        XCTAssertTrue(project.waitForExistence(timeout: 6))
        app.navigationBars["项目"].buttons.firstMatch.tap()
        if app.buttons["chat-sidebar-new"].waitForExistence(timeout: 3) {
            app.dismissHomeSidebar()
        }
        XCTAssertTrue(app.buttons["chat-header-assistant"].waitForExistence(timeout: 6))
    }

    func testAgentPickerShowsLocalizedBuiltInNames() {
        XCTAssertTrue(app.openHomeSidebar())
        app.buttons["chat-sidebar-new"].tap()
        let add = app.buttons["assistant-actions-toggle"]
        XCTAssertTrue(add.waitForExistence(timeout: 6))
        XCTAssertLessThan(app.buttons["chat-header-sidebar"].frame.maxX, app.frame.midX)
        XCTAssertFalse(app.buttons["chat-header-agent"].exists)
        XCTAssertTrue(app.buttons["chat-header-voice-call"].exists)
        XCTAssertFalse(app.buttons["chat-header-new"].exists)
        XCTAssertFalse(app.buttons["assistant-options"].exists)
        add.tap()
        let switchAgent = app.buttons["assistant-action-switch-agent"]
        XCTAssertTrue(switchAgent.waitForExistence(timeout: 6))
        switchAgent.tap()
        let coder = app.buttons["agent-picker-coder"]
        XCTAssertTrue(coder.waitForExistence(timeout: 6))
        XCTAssertTrue(coder.label.contains("编程") || coder.label.contains("代码"))
        coder.tap()
        XCTAssertTrue(add.waitForExistence(timeout: 6))
    }

    func testAssistantBubbleFitsShortTextAndKeepsCodeReadable() throws {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = fixtureBase + "/bubble-width"
        app.launch()
        app.openHomeDestination("assistant")
        XCTAssertTrue(app.buttons["chat-header-assistant"].waitForExistence(timeout: 8))

        let short = app.descendants(matching: .any)["chat-message-assistant-bubble-short"].firstMatch
        let code = app.descendants(matching: .any)["chat-message-assistant-bubble-code"].firstMatch
        XCTAssertTrue(short.waitForExistence(timeout: 8))
        XCTAssertTrue(code.waitForExistence(timeout: 8))
        XCTAssertTrue(short.staticTexts["OK"].exists)
        let image = try XCTUnwrap(app.screenshot().image.cgImage)
        let shortWidth = try assistantBubbleFillWidth(in: short.frame, image: image)
        let codeWidth = try assistantBubbleFillWidth(in: code.frame, image: image)
        XCTAssertGreaterThan(codeWidth, 200)
        XCTAssertLessThanOrEqual(codeWidth, (app.frame.width - 32) * 0.84 + 2)
        XCTAssertLessThan(shortWidth, codeWidth / 2)
        capture("message-bubble-widths")
    }

    private func assistantBubbleFillWidth(in row: CGRect, image: CGImage) throws -> CGFloat {
        // The accessibility element spans the full aligned row. Sample the painted bubble above the text.
        let scale = CGFloat(image.width) / app.frame.width
        let strip = try XCTUnwrap(image.cropping(to: CGRect(x: row.minX * scale, y: (row.minY + 8) * scale,
                                                            width: row.width * scale, height: 1).integral))
        var pixels = [UInt8](repeating: 0, count: strip.width * 4)
        return try pixels.withUnsafeMutableBytes { buffer in
            let context = try XCTUnwrap(CGContext(data: buffer.baseAddress, width: strip.width, height: 1,
                                                  bitsPerComponent: 8, bytesPerRow: strip.width * 4,
                                                  space: CGColorSpaceCreateDeviceRGB(),
                                                  bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
            context.draw(strip, in: CGRect(x: 0, y: 0, width: strip.width, height: 1))
            let start = Int(24 * scale)
            let bytes = buffer.bindMemory(to: UInt8.self)
            let end = (start ..< strip.width).first { column in
                (0 ..< 3).contains { channel in abs(Int(bytes[4 * column + channel]) - Int(bytes[4 * start + channel])) > 4 }
            } ?? strip.width
            return CGFloat(end) / scale
        }
    }

    func testMusicCardAppearsAndUpdatesWithoutReopeningTheConversation() async throws {
        let base = fixtureBase + "/music-live"
        let stateURL = try XCTUnwrap(URL(string: base + "/fixture/music-state"))
        func setMusicState(_ state: String) async throws {
            var request = URLRequest(url: stateURL)
            request.httpMethod = "POST"
            request.httpBody = try JSONEncoder().encode(["state": state])
            let (_, response) = try await URLSession.shared.data(for: request)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        }
        try await setMusicState("")
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = base
        app.launch()
        app.openHomeDestination("assistant")
        XCTAssertTrue(app.buttons["chat-header-assistant"].waitForExistence(timeout: 5))
        let title = app.staticTexts["模拟器背景音乐"]
        XCTAssertFalse(title.exists)

        try await setMusicState("running")
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        XCTAssertTrue(title.isHittable)
        XCTAssertFalse(app.buttons["generated-music-open-fixture-older-song"].exists)
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label BEGINSWITH %@", "生成中")).firstMatch.exists)

        try await setMusicState("completed")
        let player = app.buttons["generated-music-open-fixture-song"]
        XCTAssertTrue(player.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["generated-music-open-fixture-older-song"].exists)
        XCTAssertLessThan(player.frame.minX - app.frame.minX, 38)
        XCTAssertTrue(app.buttons["chat-header-assistant"].exists)
    }

    // swiftlint:disable:next function_body_length
    func testGeneratedMusicContinuesAcrossConversationAndBackground() async throws {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = fixtureBase + "/music"
        app.launch()
        app.openHomeDestination("assistant")
        let musicCard = app.buttons["generated-music-open-fixture-song"]
        XCTAssertTrue(musicCard.waitForExistence(timeout: 10))
        XCTAssertLessThan(musicCard.frame.minX - app.frame.minX, 38)
        musicCard.tap()
        XCTAssertTrue(app.staticTexts["music-elapsed"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["music-play-toggle"].waitForExistence(timeout: 6))
        let progress = app.sliders["music-progress"]
        XCTAssertFalse(progress.isEnabled)
        app.buttons["music-play-toggle"].tap()
        let seekReady = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: progress)
        await fulfillment(of: [seekReady], timeout: 6)
        progress.adjust(toNormalizedSliderPosition: 0)
        app.buttons["music-player-close"].tap()
        XCTAssertTrue(musicCard.waitForExistence(timeout: 6))
        app.swipeDown()
        let sticky = app.descendants(matching: .any)["music-sticky-player"].firstMatch
        XCTAssertTrue(sticky.waitForExistence(timeout: 6))
        XCTAssertTrue(app.openHomeSidebar())
        let recent = app.buttons["chat-sidebar-conversation-11111111-1111-4111-8111-111111111111"]
        XCTAssertTrue(recent.waitForExistence(timeout: 5))
        recent.tap()
        let open = app.buttons["music-open-player"]
        XCTAssertTrue(open.waitForExistence(timeout: 6))
        open.tap()
        let elapsed = app.staticTexts["music-elapsed"]
        XCTAssertTrue(elapsed.waitForExistence(timeout: 6))
        let before = elapsed.label
        XCUIDevice.shared.press(.home)
        try await Task.sleep(for: .seconds(3))
        app.activate()
        XCTAssertTrue(elapsed.waitForExistence(timeout: 5))
        XCTAssertNotEqual(elapsed.label, before)
        XCTAssertEqual(app.buttons["music-play-toggle"].label, "暂停")
        app.buttons["music-play-toggle"].tap()
        XCTAssertEqual(app.buttons["music-play-toggle"].label, "播放")
        progress.adjust(toNormalizedSliderPosition: 0)
        XCTAssertEqual(elapsed.label, "0:00")
        app.buttons["music-skip-forward"].tap()
        XCTAssertEqual(elapsed.label, "0:15")
        app.buttons["music-skip-back"].tap()
        XCTAssertEqual(elapsed.label, "0:00")
        let lyrics = app.staticTexts["music-lyrics-text"]
        XCTAssertFalse(lyrics.exists)
        app.buttons["music-lyrics"].tap()
        XCTAssertTrue(lyrics.waitForExistence(timeout: 5))
        let controlY = app.buttons["music-play-toggle"].frame.midY
        app.buttons["music-lyrics"].tap()
        XCTAssertFalse(lyrics.exists)
        XCTAssertEqual(app.buttons["music-play-toggle"].frame.midY, controlY, accuracy: 1)
        app.buttons["music-lyrics"].tap()
        XCTAssertTrue(lyrics.waitForExistence(timeout: 5))
        capture("ios-global-music-player")
        app.buttons["preview-actions"].tap()
        app.buttons["music-return-source"].tap()
        XCTAssertTrue(app.buttons["chat-header-assistant"].waitForExistence(timeout: 6))
        XCTAssertTrue(musicCard.waitForExistence(timeout: 6))
    }

    func testMusicUsesTheSameLyricsAndPlaybackPositionInChatAndLibrary() {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = fixtureBase + "/music"
        app.launch()
        app.openHomeDestination("assistant")
        let card = app.buttons["generated-music-open-fixture-song"]
        XCTAssertTrue(card.waitForExistence(timeout: 8))
        card.tap()
        let play = app.buttons["music-play-toggle"]
        XCTAssertTrue(play.waitForExistence(timeout: 5))
        app.buttons["music-lyrics"].tap()
        let lyrics = app.staticTexts["music-lyrics-text"]
        XCTAssertTrue(lyrics.waitForExistence(timeout: 3))
        let originalLyrics = lyrics.label
        play.tap()
        let progress = app.sliders["music-progress"]
        let seekReady = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: progress)
        XCTAssertEqual(XCTWaiter.wait(for: [seekReady], timeout: 5), .completed)
        play.tap()
        app.buttons["music-skip-forward"].tap()
        let elapsed = app.staticTexts["music-elapsed"].label
        XCTAssertNotEqual(elapsed, "0:00")
        app.buttons["music-player-close"].tap()

        app.openHomeDestination("library")
        let libraryMusic = app.buttons["space-item-88888888-8888-4888-8888-888888888888"]
        XCTAssertTrue(libraryMusic.waitForExistence(timeout: 5))
        libraryMusic.tap()
        XCTAssertTrue(play.waitForExistence(timeout: 5))
        XCTAssertTrue(progress.isEnabled)
        XCTAssertEqual(app.staticTexts["music-elapsed"].label, elapsed)
        XCTAssertFalse(lyrics.exists)
        app.buttons["music-lyrics"].tap()
        XCTAssertTrue(lyrics.waitForExistence(timeout: 3))
        XCTAssertEqual(lyrics.label, originalLyrics)
        capture("ios-library-music-preview")
    }

    func testSidebarSwipeAndSecondaryDestinations() {
        let sidebar = app.buttons["chat-header-sidebar"]
        XCTAssertTrue(sidebar.waitForExistence(timeout: 10))
        app.openHomeDestination("assistant")
        let header = app.buttons["chat-header-assistant"]
        XCTAssertTrue(header.waitForExistence(timeout: 5))
        XCTAssertEqual(header.frame.midX, app.frame.midX, accuracy: 3)
        capture("ios-assistant-chat")
        let inside = app.coordinate(withNormalizedOffset: CGVector(dx: 0.28, dy: 0.55))
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.025, dy: 0.55))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.88, dy: 0.55))
        edge.press(forDuration: 0.05, thenDragTo: end)
        XCTAssertFalse(app.buttons["chat-sidebar-new"].isHittable)
        inside.press(forDuration: 0.05, thenDragTo: end)
        XCTAssertTrue(app.scrollViews["chat-sidebar-list"].waitForExistence(timeout: 5))
        let create = app.buttons["chat-sidebar-new"]
        XCTAssertTrue(create.exists)
        XCTAssertLessThan(create.frame.minX, 30)
        capture("ios-chat-sidebar")
        app.dismissHomeSidebar()
        for name in ["progress", "projects", "automations", "notes", "profile"] {
            tab(name)
            XCTAssertTrue(app.navigationBars.firstMatch.waitForExistence(timeout: 5))
            XCTAssertFalse(app.textFields["assistant-chat-composer"].isHittable)
        }
    }

    func testSidebarDragThresholdAndDismissal() {
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.55))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.78, dy: 0.55))
        let newChat = app.buttons["chat-sidebar-new"]
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 42, dy: 0)),
                    withVelocity: .slow, thenHoldForDuration: 0.2)
        XCTAssertFalse(newChat.isHittable)
        start.press(forDuration: 0.05, thenDragTo: end)
        XCTAssertTrue(newChat.wait(for: \.isHittable, toEqual: true, timeout: 5))
        let inside = app.coordinate(withNormalizedOffset: CGVector(dx: 0.66, dy: 0.55))
        inside.press(forDuration: 0.05, thenDragTo: start)
        let header = app.buttons["chat-header-sidebar"]
        XCTAssertTrue(header.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertFalse(newChat.isHittable)
        header.tap()
        XCTAssertTrue(newChat.wait(for: \.isHittable, toEqual: true, timeout: 5))
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.96, dy: 0.55)).tap()
        XCTAssertTrue(header.wait(for: \.isHittable, toEqual: true, timeout: 5))
        start.press(forDuration: 0.05, thenDragTo: end)
        XCTAssertTrue(newChat.wait(for: \.isHittable, toEqual: true, timeout: 5))
        inside.press(forDuration: 0.05, thenDragTo: start)
        XCTAssertTrue(header.wait(for: \.isHittable, toEqual: true, timeout: 5))
    }

    func testMoreCardSwipeOpensSidebarWithoutOpeningTheCard() {
        app.buttons["bottom-tab-more"].tap()
        let workshop = app.buttons["more-spaces"]
        XCTAssertTrue(workshop.waitForExistence(timeout: 5))
        let start = workshop.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let end = start.withOffset(CGVector(dx: app.frame.width * 0.48, dy: 0))
        start.press(forDuration: 0.05, thenDragTo: end)

        XCTAssertTrue(app.buttons["chat-sidebar-new"].waitForExistence(timeout: 5))
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.96, dy: 0.62)).tap()
        XCTAssertTrue(workshop.waitForExistence(timeout: 5))
        XCTAssertTrue(workshop.isHittable)
        workshop.tap()
        XCTAssertTrue(app.navigationBars["我的应用"].waitForExistence(timeout: 5))
    }

    func testSidebarSwipeFromMarkdownTableAtItsLeadingEdge() {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = fixtureBase + "/sidebar-table"
        app.launch()
        app.openHomeDestination("assistant")

        let table = app.scrollViews["chat-message-assistant-sidebar-wide-table"]
        XCTAssertTrue(table.waitForExistence(timeout: 8))
        let start = table.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.5))
        let end = table.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.5))
        let sidebarSettings = app.buttons["chat-sidebar-settings"]
        let header = table.staticTexts["markdown-table-row-0"]
        let leftEdge = header.frame.minX

        end.press(forDuration: 0.05, thenDragTo: start)
        XCTAssertFalse(sidebarSettings.isHittable)
        let scrolledEdge = header.frame.minX
        XCTAssertLessThan(scrolledEdge, leftEdge - 20)
        start.press(forDuration: 0.05, thenDragTo: end)
        XCTAssertFalse(sidebarSettings.isHittable)
        XCTAssertGreaterThan(header.frame.minX, scrolledEdge + 20)

        // Reload to start the next gesture from the first column.
        app.terminate()
        app.launch()
        app.openHomeDestination("assistant")
        XCTAssertTrue(table.waitForExistence(timeout: 8))
        start.press(forDuration: 0.05, thenDragTo: end)
        XCTAssertTrue(sidebarSettings.waitForExistence(timeout: 5))
    }

    func testAssistantTabBadgeClearsAfterOpeningTheConversation() async throws {
        app.terminate()
        let base = fixtureBase + "/assistant-unread"
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = base
        app.launch()
        XCTAssertTrue(app.openHomeSidebar())
        let ordinary = app.buttons["chat-sidebar-conversation-11111111-1111-4111-8111-111111111111"]
        XCTAssertTrue(ordinary.waitForExistence(timeout: 8))
        ordinary.tap()
        XCTAssertTrue(app.textFields["assistant-chat-composer"].waitForExistence(timeout: 5))

        var seed = try URLRequest(url: XCTUnwrap(URL(string: base + "/fixture/new-replies")))
        seed.httpMethod = "POST"
        let (_, response) = try await URLSession.shared.data(for: seed)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)

        let withUnread = app.buttons.matching(NSPredicate(
            format: "identifier == %@ AND value CONTAINS %@", "bottom-tab-ada", "105"
        )).firstMatch
        app.terminate()
        app.launch()
        XCTAssertTrue(withUnread.waitForExistence(timeout: 8))
        capture("assistant-unread-tab")
        withUnread.tap()
        XCTAssertTrue(app.buttons["chat-header-assistant"].waitForExistence(timeout: 8))

        let unreadURL = try XCTUnwrap(URL(string: base + "/api/assistant/unread"))
        var unreadCount = 105
        for _ in 0 ..< 20 where unreadCount != 0 {
            let (data, _) = try await URLSession.shared.data(from: unreadURL)
            let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
            unreadCount = try XCTUnwrap((json["payload"] as? [String: Any])?["unreadCount"] as? Int)
            if unreadCount != 0 {
                try await Task.sleep(for: .milliseconds(250))
            }
        }
        XCTAssertEqual(unreadCount, 0)
        XCTAssertTrue(app.buttons["bottom-tab-ada"].exists)
        XCTAssertFalse(withUnread.exists)
    }

    func testSidebarUnreadIndicatorClearsOnMarkRead() async throws {
        app.terminate()
        let base = fixtureBase + "/sidebar-unread"
        var reset = try URLRequest(url: XCTUnwrap(URL(string: base + "/fixture/reset")))
        reset.httpMethod = "POST"
        let (_, response) = try await URLSession.shared.data(for: reset)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = base
        app.launch()

        let tab = app.buttons["bottom-tab-conversations"]
        let showsUnread = NSPredicate(format: "value CONTAINS %@", "2 条未读消息")
        await fulfillment(of: [XCTNSPredicateExpectation(predicate: showsUnread, object: tab)], timeout: 8)
        XCTAssertTrue(app.openHomeSidebar())
        let unread = app.buttons["chat-sidebar-conversation-11111111-1111-4111-8111-111111111111"]
        let read = app.buttons["chat-sidebar-conversation-22222222-2222-4222-8222-222222222222"]
        XCTAssertTrue(unread.waitForExistence(timeout: 5))
        XCTAssertTrue(read.exists)
        XCTAssertTrue(showsUnread.evaluate(with: unread))
        XCTAssertFalse(showsUnread.evaluate(with: read))

        unread.press(forDuration: 0.6)
        let markRead = app.buttons["chat-sidebar-action-mark-read"]
        XCTAssertTrue(markRead.waitForExistence(timeout: 5))
        markRead.tap()
        let unreadCleared = NSCompoundPredicate(notPredicateWithSubpredicate: showsUnread)
        await fulfillment(of: [XCTNSPredicateExpectation(predicate: unreadCleared, object: unread)], timeout: 5)
        app.dismissHomeSidebar()
        XCTAssertTrue(unreadCleared.evaluate(with: tab))
    }

    func testSidebarConversationMenuAnchorsToRowAndConfirmsSingleDeletion() async throws {
        app.terminate()
        let base = fixtureBase + "/sidebar-actions"
        var reset = try URLRequest(url: XCTUnwrap(URL(string: base + "/fixture/reset")))
        reset.httpMethod = "POST"
        let (_, response) = try await URLSession.shared.data(for: reset)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = base
        app.launch()
        XCTAssertTrue(app.openHomeSidebar())
        let first = app.buttons["chat-sidebar-conversation-11111111-2026-4000-9000-000000000001"]
        let second = app.buttons["chat-sidebar-conversation-11111111-2026-4000-9000-000000000002"]
        XCTAssertTrue(second.waitForExistence(timeout: 6))
        let rowFrame = second.frame
        second.press(forDuration: 0.6)
        let rename = app.buttons["chat-sidebar-action-rename"]
        XCTAssertTrue(rename.waitForExistence(timeout: 5))
        let pin = app.buttons["chat-sidebar-action-pin"]
        XCTAssertLessThanOrEqual(abs(pin.frame.minY - rowFrame.maxY), 24)
        capture("ios-sidebar-session-menu")
        rename.tap()
        let alert = app.alerts.firstMatch
        XCTAssertTrue(alert.waitForExistence(timeout: 5))
        let field = alert.textFields.firstMatch
        XCTAssertEqual(field.value as? String, "Sidebar 2")
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 9) + "Renamed")
        alert.buttons["保存"].tap()
        // VoiceOver includes the relative timestamp after the conversation title.
        let renamed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label MATCHES %@", "Renamed([,，、].*)?"), object: second)
        await fulfillment(of: [renamed], timeout: 6)
        second.press(forDuration: 0.6)
        pin.tap()
        let pinnedFirst = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            second.isHittable && second.frame.minY < first.frame.minY
        }, object: second)
        await fulfillment(of: [pinnedFirst], timeout: 6)
        XCTAssertTrue(pin.waitForNonExistence(timeout: 5))
        second.press(forDuration: 0.6)
        guard app.buttons["chat-sidebar-action-unpin"].waitForExistence(timeout: 5) else {
            return XCTFail("Pinned conversation menu did not offer Unpin")
        }
        await verifySidebarDeletion(first: first, second: second, alert: alert)
    }

    private func verifySidebarDeletion(first: XCUIElement, second: XCUIElement, alert: XCUIElement) async {
        let delete = app.buttons["chat-sidebar-action-delete"]
        delete.tap()
        XCTAssertTrue(alert.waitForExistence(timeout: 5))
        XCTAssertTrue(alert.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "Renamed")).firstMatch.exists)
        alert.buttons["取消"].tap()
        XCTAssertTrue(first.exists && second.exists)
        second.press(forDuration: 0.6)
        delete.tap()
        let confirm = alert.buttons["删除"]
        XCTAssertTrue(alert.waitForExistence(timeout: 5))
        await fulfillment(of: [XCTNSPredicateExpectation(predicate: NSPredicate(format: "hittable == true"),
                                                         object: confirm)], timeout: 5)
        confirm.tap()
        XCTAssertTrue(second.waitForNonExistence(timeout: 6))
        XCTAssertTrue(first.exists)
        first.tap()
        let sidebarClosed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "hittable == false"),
                                                      object: app.buttons["chat-sidebar-new"])
        await fulfillment(of: [sidebarClosed], timeout: 5)
        XCTAssertTrue(app.textFields["assistant-chat-composer"].isHittable)
    }

    func testSidebarSearchSwipesAcrossHistoryModes() {
        XCTAssertTrue(app.openHomeSidebar())
        app.buttons["chat-sidebar-search"].tap()
        let search = app.textFields["conversations-search-field"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        let title = app.buttons["sessions-mode-menu"]
        XCTAssertTrue(title.label.contains("最近"))
        let pager = app.descendants(matching: .any)["sessions-mode-pager"].firstMatch
        XCTAssertTrue(pager.waitForExistence(timeout: 5))
        pager.swipeLeft()
        XCTAssertTrue(title.label.contains("项目"))
        XCTAssertTrue(search.exists)
        pager.swipeRight()
        XCTAssertTrue(title.label.contains("最近"))
        XCTAssertTrue(search.exists)
    }

    func testBottomSearchFiltersMoreInPlaceAndMovesAboveKeyboard() {
        let more = app.buttons["bottom-tab-more"]
        more.tap()
        let open = app.buttons["dock-search-open"]
        XCTAssertTrue(open.waitForExistence(timeout: 5))
        let idle = open.frame
        XCTAssertLessThan(idle.maxY, more.frame.minY)
        capture("dock-search-idle")
        open.tap()
        let field = app.textFields["dock-search-input"]
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        XCTAssertEqual(app.buttons["dock-search-close"].frame.height, idle.height, accuracy: 1)
        XCTAssertLessThanOrEqual(field.frame.maxY, keyboard.frame.minY)
        XCTAssertLessThan(field.frame.maxY, idle.maxY)
        XCTAssertFalse(more.exists)
        field.typeText("unmatchedfeature")
        XCTAssertTrue(app.staticTexts["没有匹配的结果"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["more-spaces"].exists)
        let pinHint = app.staticTexts["more-pin-hint"]
        XCTAssertFalse(pinHint.exists)
        capture("dock-search-keyboard")
        app.buttons["dock-search-close"].tap()
        XCTAssertTrue(open.waitForExistence(timeout: 5))
        XCTAssertTrue(more.isSelected)
        XCTAssertTrue(app.buttons["more-spaces"].exists)
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.34, dy: 0.72))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.34, dy: 0.26))
        for _ in 0 ..< 5 where !pinHint.exists || pinHint.frame.maxY > open.frame.minY {
            start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .fast, thenHoldForDuration: 0)
        }
        capture("more-pin-hint")
        XCTAssertTrue(pinHint.exists)
        XCTAssertGreaterThan(pinHint.frame.minY, app.frame.minY + 70)
        XCTAssertLessThanOrEqual(pinHint.frame.maxY, open.frame.minY)
    }

    func testBottomSearchOnPinnedNotesAndLibrary() {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = fixtureBase + "/dock-search-tabs"
        app.launch()
        let notes = app.buttons["bottom-tab-notes"]
        XCTAssertTrue(notes.waitForExistence(timeout: 8))
        notes.tap()
        let notesOpen = app.buttons["notes-open-search"]
        let notesInput = app.descendants(matching: .any)["notes-search-field"].firstMatch
        let notesClose = app.buttons["notes-open-search-close"]
        XCTAssertTrue(app.descendants(matching: .any)["note-row-note-1"].firstMatch.waitForExistence(timeout: 8))
        XCTAssertTrue(notesOpen.waitForExistence(timeout: 5))
        XCTAssertEqual(notesOpen.label, "搜索笔记")
        notesOpen.tap()
        XCTAssertTrue(notesInput.waitForExistence(timeout: 5))
        notesInput.typeText("none")
        XCTAssertTrue(app.staticTexts["没有匹配的笔记"].waitForExistence(timeout: 8))
        notesClose.tap()
        XCTAssertTrue(app.descendants(matching: .any)["note-row-note-1"].firstMatch.waitForExistence(timeout: 8))

        let open = app.buttons["space-open-search"]
        let input = app.textFields["space-search"]
        let close = app.buttons["space-open-search-close"]
        app.buttons["bottom-tab-library"].tap()
        XCTAssertTrue(open.waitForExistence(timeout: 5))
        XCTAssertEqual(open.label, "搜索资料")
        open.tap()
        XCTAssertTrue(input.waitForExistence(timeout: 5))
        input.typeText("none")
        XCTAssertTrue(app.staticTexts["没有匹配的资料"].waitForExistence(timeout: 8))
        close.tap()
        XCTAssertTrue(open.exists)
    }

    func testMoreCardsDragAndSaveTheNewOrder() {
        let more = app.buttons["bottom-tab-more"]
        more.tap()
        let workshop = app.descendants(matching: .any)["more-spaces"].firstMatch
        let projects = app.descendants(matching: .any)["more-projects"].firstMatch
        XCTAssertTrue(workshop.waitForExistence(timeout: 5))
        let initiallyFirst = workshop.frame.midX < projects.frame.midX
        let cardCenter = CGPoint(x: workshop.frame.midX, y: workshop.frame.midY)
        workshop.press(forDuration: 0.36)
        let menu = app.buttons["more-reorder-menu"]
        XCTAssertTrue(menu.waitForExistence(timeout: 5))
        app.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: cardCenter.x - app.frame.minX, dy: cardCenter.y - app.frame.minY)).tap()
        XCTAssertTrue(menu.waitForNonExistence(timeout: 5))

        func dragWorkshopToProjects() {
            let cardFrame = workshop.frame
            workshop.press(forDuration: 0.36)
            let reorder = app.buttons["more-reorder-menu"]
            XCTAssertTrue(reorder.waitForExistence(timeout: 5))
            let menuRow = reorder.frame
            let gap = max(menuRow.minY - cardFrame.maxY, cardFrame.minY - menuRow.maxY)
            XCTAssertGreaterThanOrEqual(gap, 0)
            XCTAssertLessThanOrEqual(gap, 18)
            XCTAssertTrue((menuRow.minX ... menuRow.maxX).contains(cardFrame.midX))
            reorder.tap()
            XCTAssertTrue(app.buttons["more-reorder-done"].waitForExistence(timeout: 5))
            workshop.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
                .press(forDuration: 0.1, thenDragTo: projects.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)))
        }

        dragWorkshopToProjects()
        XCTAssertNotEqual(workshop.frame.midX < projects.frame.midX, initiallyFirst)
        app.buttons["more-reorder-cancel"].tap()
        XCTAssertEqual(workshop.frame.midX < projects.frame.midX, initiallyFirst)
        dragWorkshopToProjects()
        app.buttons["more-reorder-done"].tap()

        app.terminate()
        app.launch()
        XCTAssertTrue(more.waitForExistence(timeout: 8))
        more.tap()
        XCTAssertTrue(workshop.waitForExistence(timeout: 5))
        XCTAssertNotEqual(workshop.frame.midX < projects.frame.midX, initiallyFirst)
        dragWorkshopToProjects()
        app.buttons["more-reorder-done"].tap()
        XCTAssertEqual(workshop.frame.midX < projects.frame.midX, initiallyFirst)
    }

    func testMorePinsLibraryInPlaceAndPersistsAcrossRelaunch() {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = fixtureBase + "/more-shortcuts/" + UUID().uuidString
        app.launch()
        let more = app.buttons["bottom-tab-more"]
        XCTAssertTrue(more.waitForExistence(timeout: 8))
        more.tap()
        let library = app.buttons["more-library"]
        XCTAssertTrue(library.waitForExistence(timeout: 5))
        library.press(forDuration: 0.36)
        let replace = app.buttons["more-pin-replace-notes"]
        XCTAssertTrue(replace.waitForExistence(timeout: 5))
        replace.tap()
        let pinnedLibrary = app.buttons["bottom-tab-library"]
        XCTAssertTrue(pinnedLibrary.waitForExistence(timeout: 5))
        XCTAssertTrue(more.isSelected)
        XCTAssertFalse(app.buttons["bottom-tab-notes"].exists)
        XCTAssertTrue(app.buttons["bottom-tab-conversations"].exists && app.buttons["bottom-tab-ada"].exists)

        app.terminate()
        app.launch()
        XCTAssertTrue(pinnedLibrary.waitForExistence(timeout: 8))
        more.tap()
        let about = app.buttons["more-about-you"]
        for _ in 0 ..< 4 where !about.isHittable {
            app.swipeUp()
        }
        let share = app.buttons["more-share-center"]
        XCTAssertTrue(about.isHittable && share.isHittable)
        XCTAssertEqual(about.frame.minY, share.frame.minY, accuracy: 1)
        XCTAssertEqual(about.frame.width, share.frame.width, accuracy: 1)
        XCTAssertLessThan(about.frame.maxX, share.frame.minX)
        XCTAssertFalse(app.buttons["more-edit-tabs"].exists)
        XCTAssertFalse(app.buttons["more-goals"].exists)
    }

    func testSidebarKeepsSearchVisibleAndAutomaticallyAppendsOlderConversations() {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = fixtureBase + "/sidebar-pagination"
        app.launch()
        XCTAssertTrue(app.openHomeSidebar())

        let list = app.scrollViews["chat-sidebar-list"]
        let search = app.buttons["chat-sidebar-search"]
        let first = app.buttons["chat-sidebar-conversation-11111111-2026-4000-8000-000000000001"]
        let older = app.buttons["chat-sidebar-conversation-11111111-2026-4000-8000-000000000024"]
        XCTAssertTrue(first.waitForExistence(timeout: 8))
        XCTAssertTrue(search.isHittable)
        XCTAssertFalse(older.isHittable)
        for _ in 0 ..< 8 where !older.isHittable {
            list.swipeUp()
        }
        XCTAssertTrue(older.isHittable)
        XCTAssertTrue(search.isHittable)
        let newChat = app.buttons["chat-sidebar-new"]
        let connectApps = app.buttons["chat-sidebar-connect-apps"]
        let sidebarSettings = app.buttons["chat-sidebar-settings"]
        let displayOptions = app.buttons["chat-sidebar-display-options"]
        XCTAssertTrue(newChat.isHittable)
        XCTAssertTrue(connectApps.isHittable)
        XCTAssertTrue(sidebarSettings.isHittable)
        XCTAssertTrue(displayOptions.isHittable)
        // Top bar: settings (leading) + search & display options (trailing), above the list.
        XCTAssertEqual(sidebarSettings.frame.midY, search.frame.midY, accuracy: 2)
        XCTAssertEqual(search.frame.midY, displayOptions.frame.midY, accuracy: 2)
        XCTAssertLessThanOrEqual(sidebarSettings.frame.maxX, search.frame.minX)
        XCTAssertLessThanOrEqual(search.frame.maxX, displayOptions.frame.minX)
        XCTAssertLessThanOrEqual(sidebarSettings.frame.maxY, list.frame.minY + 4)
        // Bottom bar: new chat (leading) + connect apps capsule (trailing), below the list.
        XCTAssertEqual(newChat.frame.midY, connectApps.frame.midY, accuracy: 2)
        XCTAssertLessThan(newChat.frame.maxX, connectApps.frame.minX)
        XCTAssertGreaterThanOrEqual(newChat.frame.minY, list.frame.maxY - 4)
        XCTAssertLessThan(sidebarSettings.frame.maxY, newChat.frame.minY)
        XCTAssertFalse(app.buttons["chat-sidebar-close"].exists)
        XCTAssertFalse(app.buttons["chat-sidebar-history"].exists)
        XCTAssertFalse(app.buttons["chat-sidebar-more"].exists)
        capture("sidebar-toolbar")

        verifySidebarSettingsAndMoreDestinations()
    }

    private func verifySidebarSettingsAndMoreDestinations() {
        app.buttons["chat-sidebar-settings"].tap()
        XCTAssertTrue(app.buttons["settings-models"].waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        app.buttons["bottom-tab-more"].tap()
        let workshop = app.buttons["more-spaces"]
        let projects = app.buttons["more-projects"]
        XCTAssertTrue(workshop.waitForExistence(timeout: 5))
        XCTAssertTrue(projects.exists)
        XCTAssertEqual(workshop.frame.minY, projects.frame.minY, accuracy: 1)
        XCTAssertEqual(workshop.frame.width, projects.frame.width, accuracy: 1)
        XCTAssertLessThan(workshop.frame.maxX, projects.frame.minX)
        let settings = app.buttons["more-settings"]
        XCTAssertTrue(settings.isHittable)
        XCTAssertLessThanOrEqual(settings.frame.maxY, workshop.frame.minY)
        capture("more-apps-and-work")
        settings.tap()
        XCTAssertTrue(app.buttons["settings-models"].waitForExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(workshop.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["more-capabilities"].exists)
        XCTAssertTrue(app.tapMoreEntry("more-capability-skills"))
        XCTAssertTrue(app.buttons["capability-add-skills"].waitForExistence(timeout: 5))
        capture("more-skills-destination")
    }

    func testSidebarAndCapabilitySwipesDoNotOpenRows() {
        XCTAssertTrue(app.openHomeSidebar())
        let search = app.buttons["chat-sidebar-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        let start = search.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5))
        start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: -app.frame.width * 0.6, dy: 0)))
        XCTAssertEqual(XCTWaiter.wait(for: [XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "isHittable == false"), object: search
        )], timeout: 5), .completed)
        XCTAssertTrue(app.buttons["chat-header-sidebar"].isHittable)

        tab("capabilities")
        XCTAssertFalse(app.buttons["capability-page-menu"].exists)
        XCTAssertTrue(app.navigationBars["技能"].waitForExistence(timeout: 5))
        let skill = app.buttons["capability-row-meeting-skill"]
        XCTAssertTrue(skill.waitForExistence(timeout: 5))
        skill.swipeLeft()
        XCTAssertTrue(skill.exists)
        XCTAssertFalse(app.buttons["capability-row-drive-connection"].exists)
        XCTAssertFalse(app.buttons["capability-panel-close"].exists)
        skill.tap()
        XCTAssertTrue(app.buttons["capability-panel-close"].waitForExistence(timeout: 5))
    }

    func testCapabilityPagerKeepsSearchDuringSlowLoadAndAllowsEdgeBack() {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = fixtureBase + "/slow-capabilities"
        app.launch()
        tab("capabilities")
        let skill = app.buttons["capability-row-meeting-skill"]
        XCTAssertTrue(skill.waitForExistence(timeout: 5))
        app.buttons["capability-open-search"].tap()
        let search = app.textFields["capability-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 3))
        search.typeText("Meeting")
        app.scrollViews["capability-catalog-skills"].swipeUp()
        XCTAssertFalse(skill.isHittable, "The long filtered list should scroll past its first row")
        app.selectCapability("capability-category-channels")
        XCTAssertTrue(app.descendants(matching: .any)["capability-loading"].firstMatch.waitForExistence(timeout: 3))
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0, dy: 0.45)).withOffset(CGVector(dx: 2, dy: 0))
        let finish = app.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.45))
        start.press(forDuration: 0.04, thenDragTo: finish)
        XCTAssertTrue(app.buttons["more-capability-channels"].waitForExistence(timeout: 5),
                      "The system edge gesture should return to More")
    }

    func testCapabilitySetupPrefersAuthorizationAndSavesScanOnlyQr() {
        tab("capabilities")
        app.selectCapability("capability-category-channels")
        let direct = app.buttons["capability-row-mail-channel"]
        XCTAssertTrue(direct.waitForExistence(timeout: 8))
        direct.tap()
        let pair = app.buttons["capability-panel-pair"]
        XCTAssertTrue(pair.waitForExistence(timeout: 5))
        pair.tap()
        XCTAssertTrue(app.buttons["capability-panel-open-authorization"].waitForExistence(timeout: 5))
        let close = app.buttons["capability-panel-close"]
        let compactTop = close.frame.minY
        capture("capability-drawer-authorization")
        let qrImage = app.images["capability-panel-qr"]
        XCTAssertFalse(qrImage.exists)
        let otherMethods = app.buttons["capability-panel-other-methods"]
        otherMethods.tap()
        XCTAssertTrue(qrImage.exists)
        XCTAssertEqual(close.frame.minY, compactTop, accuracy: 2)
        XCTAssertTrue(qrImage.isHittable)
        capture("capability-drawer-authorization-expanded")
        otherMethods.tap()
        XCTAssertTrue(qrImage.waitForNonExistence(timeout: 5))
        XCTAssertEqual(close.frame.minY, compactTop, accuracy: 2)
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 5))

        app.buttons["capability-row-scan-channel"].tap()
        XCTAssertTrue(pair.waitForExistence(timeout: 5))
        pair.tap()
        let save = app.buttons["capability-panel-save-qr"]
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["capability-panel-open-authorization"].exists)
        capture("capability-drawer-qr")
        save.tap()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let allow = springboard.alerts.buttons.matching(NSPredicate(format: "label IN %@", ["Allow", "允许"])).firstMatch
        if allow.waitForExistence(timeout: 3) {
            allow.tap()
        }
        XCTAssertTrue(app.staticTexts["已保存到相册。"].waitForExistence(timeout: 8))
    }

    func testCapabilityLongFormExpandsAndKeepsSaveVisible() {
        tab("capabilities")
        app.selectCapability("capability-category-channels")
        let form = app.buttons["capability-row-form-channel"]
        XCTAssertTrue(form.waitForExistence(timeout: 5))
        form.tap()
        let save = app.buttons["capability-panel-save"]
        XCTAssertTrue(save.waitForExistence(timeout: 5))
        let close = app.buttons["capability-panel-close"]
        let expanded = XCTNSPredicateExpectation(predicate: NSPredicate { [app] _, _ in
            guard let app else { return false }
            return close.frame.minY < app.frame.height * 0.34
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [expanded], timeout: 5), .completed)
        let lastField = app.textFields["capability-field-option-10"]
        let top = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0))
        let scrollStart = top.withOffset(CGVector(dx: 0, dy: save.frame.minY - app.frame.minY - 30))
        let scrollEnd = top.withOffset(CGVector(dx: 0, dy: close.frame.maxY - app.frame.minY + 30))
        for _ in 0 ..< 4 where !lastField.isHittable {
            scrollStart.press(forDuration: 0.05, thenDragTo: scrollEnd)
        }
        XCTAssertTrue(lastField.isHittable)
        XCTAssertTrue(save.isHittable)
        capture("capability-drawer-long-form")
    }

    func testDeviceConnectionsAuthorizeAndRevokeReportedCapability() {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = fixtureBase + "/device-capability-access"
        app.launch()
        tab("capabilities")
        app.selectCapability("capability-category-devices")
        let toggle = app.switches["device-grant-mobile.file.pick"]
        XCTAssertTrue(toggle.waitForExistence(timeout: 6))
        XCTAssertEqual(toggle.value as? String, "0")
        toggle.tap()
        XCTAssertTrue(app.staticTexts["已授权"].waitForExistence(timeout: 6))
        XCTAssertEqual(toggle.value as? String, "1")
        capture("device-capability-authorization")
        toggle.tap()
        XCTAssertTrue(app.staticTexts["未授权"].waitForExistence(timeout: 6))
        XCTAssertEqual(toggle.value as? String, "0")
    }

    func testDeviceConnectionsShowFolderPermissionsAndOpenTheSelectedComputerChat() {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = fixtureBase + "/device-connections"
        app.launch()
        tab("capabilities")
        app.selectCapability("capability-category-connections")
        let connection = app.buttons["capability-row-drive-connection"]
        XCTAssertTrue(connection.waitForExistence(timeout: 6))
        let connectionFrame = connection.frame
        app.selectCapability("capability-category-devices")

        let files = app.buttons["device-tool-mobile.file.pick"]
        XCTAssertTrue(files.waitForExistence(timeout: 6))
        XCTAssertEqual(files.frame.minX, connectionFrame.minX, accuracy: 1)
        XCTAssertEqual(files.frame.width, connectionFrame.width, accuracy: 1)
        XCTAssertEqual(files.frame.height, connectionFrame.height, accuracy: 1)
        capture("device-connection-cards")
        let offline = app.buttons["connected-device-test-offline-pc"]
        if !offline.isHittable {
            app.swipeUp()
        }
        offline.tap()
        XCTAssertTrue(app.staticTexts["在这台电脑上打开 xopc 并检查网络连接。"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["device-use-in-chat"].exists)
        app.buttons["返回设备连接"].tap()
        let computer = app.buttons["connected-device-test-mac"]
        if !computer.isHittable {
            app.swipeUp()
        }
        computer.tap()
        XCTAssertTrue(app.staticTexts["下载"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["已授权 · 只读"].exists)
        let use = app.buttons["device-use-in-chat"]
        if !use.isHittable {
            app.swipeUp()
        }
        use.tap()
        let target = app.descendants(matching: .any).matching(identifier: "chat-execution-device").firstMatch
        XCTAssertTrue(target.waitForExistence(timeout: 8))
        XCTAssertTrue(target.label.contains("工作 MacBook"))
        capture("device-connection-chat")
    }

    // swiftlint:disable:next function_body_length
    func testCapabilityCatalogDefaultsToSkillsAndSearchStaysInItsCategory() {
        tab("capabilities")
        let header = app.navigationBars.firstMatch
        let skillRow = app.buttons["capability-row-meeting-skill"]
        let close = app.buttons["capability-panel-close"]
        XCTAssertTrue(skillRow.waitForExistence(timeout: 5))
        XCTAssertTrue(header.exists)
        XCTAssertEqual(app.buttons.matching(identifier: "capability-refresh").count, 0)
        XCTAssertTrue(app.buttons["capability-open-search"].exists)
        capture("capability-skills")
        skillRow.tap()
        XCTAssertTrue(app.buttons["capability-panel-save"].waitForExistence(timeout: 5))
        close.tap()
        app.buttons["capability-open-search"].tap()
        let search = app.textFields["capability-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 3))
        search.typeText("Meeting")
        XCTAssertTrue(skillRow.exists)
        XCTAssertFalse(app.buttons["capability-row-drive-connection"].exists)
        XCTAssertFalse(app.buttons["capability-row-document-skill"].exists)
        for (category, id) in [
            ("skills", "meeting-skill"), ("connections", "drive-connection"), ("agents", "coder"), ("channels", "mail-channel")
        ] {
            app.selectCapability("capability-category-\(category)")
            XCTAssertTrue(header.exists)
            let row = app.buttons["capability-row-\(id)"]
            XCTAssertTrue(row.waitForExistence(timeout: 5))
            if category != "skills" {
                XCTAssertFalse(skillRow.exists)
            }
            XCTAssertNotEqual(search.value as? String, "Meeting")
            let add = app.buttons["capability-add-\(category)"]
            if category == "skills" {
                XCTAssertTrue(add.exists)
                XCTAssertGreaterThan(add.frame.minY, header.frame.maxY)
                add.tap()
                XCTAssertTrue(app.buttons["capability-row-sample"].waitForExistence(timeout: 5))
                app.buttons["secondary-search-back"].tap()
                XCTAssertTrue(app.switches["skill-toggle-meeting-skill"].waitForExistence(timeout: 5))
            }
            XCTAssertEqual(app.buttons["capability-chat-setup-\(category)"].exists, category == "skills" || category == "agents")
            XCTAssertEqual(app.buttons["capability-add-mcp"].exists, category == "connections")
            if category == "connections" {
                let deadline = Date().addingTimeInterval(5)
                var brandRendered = hasRedCapabilityLogo(in: row.frame)
                while !brandRendered, Date() < deadline {
                    Thread.sleep(forTimeInterval: 0.2)
                    brandRendered = hasRedCapabilityLogo(in: row.frame)
                }
                XCTAssertTrue(brandRendered, "The gateway-provided Gmail SVG should render rather than its initials.")
            }
            capture("capability-\(category)")
            if category == "agents" {
                app.buttons["capability-settings-\(id)"].tap()
            } else {
                row.tap()
            }
            XCTAssertTrue(close.waitForExistence(timeout: 5))
            if category == "connections" {
                XCTAssertTrue(app.buttons["capability-use-in-chat"].waitForExistence(timeout: 5))
            }
            if category == "agents" {
                XCTAssertTrue(app.buttons["capability-panel-save"].waitForExistence(timeout: 5))
            }
            if category == "channels" {
                XCTAssertTrue(app.buttons["capability-panel-pair"].waitForExistence(timeout: 5))
            }
            XCTAssertFalse(app.buttons["capability-open-chat"].exists)
            close.tap()
        }
        app.selectCapability("capability-category-skills")
        app.buttons["capability-row-meeting-skill"].tap()
        let skill = app.switches["启用技能"]
        XCTAssertTrue(skill.waitForExistence(timeout: 5))
        let initial = skill.value as? String
        skill.tap()
        app.buttons["capability-panel-save"].tap()
        close.tap()
        app.buttons["capability-row-meeting-skill"].tap()
        XCTAssertTrue(skill.waitForExistence(timeout: 5))
        XCTAssertNotEqual(skill.value as? String, initial)
        close.tap()
        XCTAssertFalse(app.buttons["capability-discover"].exists)
    }

    func testCapabilityAgentRowAndSettingsHaveSeparateActions() {
        tab("capabilities")
        app.selectCapability("capability-category-agents")
        let expert = app.buttons["capability-row-coder"]
        let settings = app.buttons["capability-settings-coder"]
        XCTAssertTrue(expert.waitForExistence(timeout: 5))
        XCTAssertTrue(settings.isHittable)
        XCTAssertLessThan(expert.frame.midX, settings.frame.midX)
        capture("capability-agent-actions")
        settings.tap()
        XCTAssertTrue(app.buttons["capability-panel-save"].waitForExistence(timeout: 5))
        app.buttons["capability-panel-close"].tap()
        expert.tap()
        XCTAssertTrue(app.descendants(matching: .any)["assistant-chat-composer"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["capability-panel-close"].exists)
    }

    func testCapabilityCreationOpensAnUnsentConversationDraft() {
        for (category, expected) in [("agents", "创建一个助手或专家"), ("skills", "创建一个技能")] {
            tab("capabilities")
            app.selectCapability("capability-category-\(category)")
            app.buttons["capability-chat-setup-\(category)"].tap()
            let composer = app.descendants(matching: .any)["assistant-chat-composer"].firstMatch
            XCTAssertTrue(composer.waitForExistence(timeout: 5))
            XCTAssertTrue((composer.value as? String)?.contains(expected) == true)
        }
    }

    func testCustomMcpConnectionOpensFormAndShowsSuccess() {
        tab("capabilities")
        app.selectCapability("capability-category-connections")
        app.buttons["capability-add-mcp"].tap()
        let address = app.textFields["capability-field-url"]
        XCTAssertTrue(address.waitForExistence(timeout: 5))
        address.tap()
        address.typeText("https://example.com/mcp")
        app.buttons["capability-panel-create"].tap()
        let addConnection = app.buttons["capability-panel-save"]
        XCTAssertTrue(addConnection.waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["连接已添加"].exists)
        capture("custom-mcp-confirm-link")
        addConnection.tap()
        XCTAssertTrue(app.staticTexts["连接已添加"].waitForExistence(timeout: 5))
        app.buttons["capability-panel-done"].tap()
        XCTAssertFalse(app.buttons["capability-panel-close"].exists)
    }

    func testCustomMcpJsonPreviewsAndRetainsConfigurationOnBack() {
        tab("capabilities")
        app.selectCapability("capability-category-connections")
        app.buttons["capability-add-mcp"].tap()
        let pasteTab = app.buttons["粘贴 JSON"]
        XCTAssertTrue(pasteTab.waitForExistence(timeout: 5))
        pasteTab.tap()
        let preview = app.buttons["capability-panel-preview"]
        XCTAssertTrue(preview.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["capability-panel-create"].exists)
        let json = app.textViews["capability-field-mcp-json"]
        XCTAssertTrue(json.waitForExistence(timeout: 5))
        capture("custom-mcp-json-entry")
        json.tap()
        json.typeText("{\"url\":\"https://example.com/mcp\"}")
        preview.tap()
        let check = app.buttons["capability-panel-select"]
        XCTAssertTrue(check.waitForExistence(timeout: 5))
        capture("custom-mcp-json-preview")
        app.buttons["capability-panel-edit"].tap()
        XCTAssertTrue(json.waitForExistence(timeout: 5))
        XCTAssertTrue((json.value as? String)?.contains("https://example.com/mcp") == true)
        preview.tap()
        XCTAssertTrue(check.waitForExistence(timeout: 5))
        check.tap()
        let addConnection = app.buttons["capability-panel-save"]
        XCTAssertTrue(addConnection.waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["连接已添加"].exists)
        addConnection.tap()
        XCTAssertTrue(app.staticTexts["连接已添加"].waitForExistence(timeout: 5))
    }

    func testCustomMcpCommandReviewsBeforeCheckAndAdd() {
        tab("capabilities")
        app.selectCapability("capability-category-connections")
        app.buttons["capability-add-mcp"].tap()
        let commandMode = app.buttons["命令启动"]
        XCTAssertTrue(commandMode.waitForExistence(timeout: 5))
        commandMode.tap()
        let command = app.textFields["capability-field-command"]
        XCTAssertTrue(command.waitForExistence(timeout: 5))
        command.tap()
        command.typeText("node")
        app.buttons["capability-panel-review-command"].tap()
        XCTAssertTrue(app.staticTexts["capability-panel-review-text"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["capability-panel-save"].exists)
        capture("custom-mcp-command-review")
        app.buttons["capability-panel-confirm-check"].tap()
        let add = app.buttons["capability-panel-save"]
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["连接已添加"].exists)
        add.tap()
        XCTAssertTrue(app.staticTexts["连接已添加"].waitForExistence(timeout: 5))
    }

    private func hasRedCapabilityLogo(in row: CGRect) -> Bool {
        guard let screen = app.screenshot().image.cgImage else { return false }
        let scale = CGFloat(screen.width) / app.frame.width
        let area = CGRect(x: row.minX + 20, y: row.midY - 16, width: 32, height: 32)
        guard let logo = screen.cropping(to: area.applying(.init(scaleX: scale, y: scale)).integral) else { return false }
        let side = 24
        var pixels = [UInt8](repeating: 0, count: side * side * 4)
        return pixels.withUnsafeMutableBytes { buffer in
            guard let context = CGContext(data: buffer.baseAddress, width: side, height: side,
                                          bitsPerComponent: 8, bytesPerRow: side * 4,
                                          space: CGColorSpaceCreateDeviceRGB(),
                                          bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return false }
            context.draw(logo, in: CGRect(x: 0, y: 0, width: side, height: side))
            let bytes = buffer.bindMemory(to: UInt8.self)
            return stride(from: 0, to: bytes.count, by: 4).filter { index in
                bytes[index] > 180 && bytes[index + 1] < 140 && bytes[index + 2] < 140
            }.count >= 10
        }
    }

    func testCapabilityMarketplaceShowsOnlyTheNextStep() {
        tab("capabilities")
        app.buttons["capability-add-skills"].tap()
        XCTAssertTrue(app.buttons["会议"].waitForExistence(timeout: 5))
        app.buttons["会议"].tap()
        let row = app.buttons["capability-row-sample"]
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        row.tap()
        app.buttons["capability-panel-install"].tap()
        app.alerts.buttons["确认"].tap()
        XCTAssertTrue(app.staticTexts["技能已安装"].waitForExistence(timeout: 5))
        capture("capability-skill-installed")
        app.buttons["capability-use-in-chat"].tap()
        let composer = app.descendants(matching: .any)["assistant-chat-composer"].firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 5))
        XCTAssertEqual((composer.value as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), "/skill:meeting-summary")
    }

    func testSecondarySearchOpensFromHeaderAndSidebarShortcut() {
        for (destination, buttonID, fieldID, inHeader) in [
            ("conversations", "conversations-open-search", "conversations-search-field", false),
            ("automations", "automation-open-search", "automation-search", true),
            ("notes", "notes-open-search", "notes-search-field", false)
        ] {
            tab(destination)
            let scope: XCUIElement = inHeader ? app.navigationBars.containing(.button, identifier: buttonID).firstMatch : app
            let searchButton = scope.buttons[buttonID]
            XCTAssertTrue(searchButton.waitForExistence(timeout: 5))
            let field = app.textFields[fieldID]
            XCTAssertFalse(field.exists)
            searchButton.tap()
            XCTAssertTrue(field.waitForExistence(timeout: 5))
            field.typeText("layout-query")
            XCTAssertEqual(field.value as? String, "layout-query")
            app.buttons[buttonID + "-close"].tap()
            XCTAssertFalse(field.exists)
            searchButton.tap()
            XCTAssertTrue(field.waitForExistence(timeout: 5))
            XCTAssertNotEqual(field.value as? String, "layout-query")
            app.buttons[buttonID + "-close"].tap()
        }

        tab("projects")
        let inDock = app.buttons["dock-search-open"].waitForExistence(timeout: 2)
        let dockSearch = app.buttons[inDock ? "dock-search-open" : "projects-open-search"]
        XCTAssertTrue(dockSearch.waitForExistence(timeout: 5))
        XCTAssertEqual(dockSearch.label, "搜索项目")
        dockSearch.tap()
        let projectQuery = app.textFields[inDock ? "dock-search-input" : "projects-search"]
        XCTAssertTrue(projectQuery.waitForExistence(timeout: 5))
        projectQuery.typeText("layout-query")
        XCTAssertEqual(projectQuery.value as? String, "layout-query")
        app.buttons[inDock ? "dock-search-close" : "projects-open-search"].tap()
        XCTAssertFalse(projectQuery.exists)

        tab("search")
        XCTAssertTrue(app.textFields["conversations-search-field"].waitForExistence(timeout: 5))
    }

    func testStartupRestoresTheLastSelectedConversationAndItsDraft() {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_TOKEN"] = "sidebar-restore-\(UUID().uuidString)"
        app.launch()
        app.openHomeDestination("assistant")
        XCTAssertTrue(app.buttons["chat-header-assistant"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.openHomeSidebar())
        let ordinary = app.buttons["chat-sidebar-conversation-11111111-1111-4111-8111-111111111111"]
        XCTAssertTrue(ordinary.waitForExistence(timeout: 5))
        ordinary.tap()
        let field = app.textFields["assistant-chat-composer"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        let usable = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: field)
        XCTAssertEqual(XCTWaiter.wait(for: [usable], timeout: 8), .completed)
        field.tap()
        let draft = "keep this draft"
        field.typeText(draft)
        app.scrollViews["chat-message-timeline"].coordinate(withNormalizedOffset: CGVector(dx: 0.88, dy: 0.55)).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        if !app.buttons["bottom-tab-ada"].isHittable, app.buttons["session-chat-back"].isHittable {
            app.buttons["session-chat-back"].tap()
        }
        app.openHomeDestination("assistant")
        XCTAssertTrue(app.buttons["chat-header-assistant"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.openHomeSidebar())
        ordinary.tap()
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertEqual(field.value as? String, draft)
        app.terminate()
        app.launchEnvironment.removeValue(forKey: "XOPC_UI_TEST_RESET_NAVIGATION")
        app.launch()
        XCTAssertTrue(field.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["chat-header-assistant"].exists)
        XCTAssertEqual(field.value as? String, draft)
    }

    func testManagedFilePreviewUsesTallDrawer() {
        app.openHomeDestination("assistant")
        let assistant = app.buttons["chat-header-assistant"]
        XCTAssertTrue(assistant.waitForExistence(timeout: 5))
        assistant.tap()
        let library = app.buttons["assistant-overview-library-tab"]
        XCTAssertTrue(library.waitForExistence(timeout: 5))
        library.tap()
        let file = app.buttons["chat-attachment-preview-fixture-file"]
        XCTAssertTrue(file.waitForExistence(timeout: 5))
        file.tap()

        let close = app.buttons["preview-close"]
        XCTAssertTrue(close.waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["File version fixture"].exists)
        XCTAssertLessThan(close.frame.minY, app.frame.height * 0.20)
        XCTAssertFalse(app.buttons["file-save-version"].exists)
        close.tap()
        XCTAssertTrue(library.waitForExistence(timeout: 5))
    }

    func testAutomationDetailsAndRunReturnToSidebarDestination() {
        tab("automations")
        let automation = app.descendants(matching: .any)["automation-fixture-automation"].firstMatch
        XCTAssertTrue(automation.waitForExistence(timeout: 5))
        XCTAssertFalse(app.navigationBars["定时任务"].buttons["刷新"].exists)
        automation.tap()
        let run = app.descendants(matching: .any)["automation-run-fixture-automation-run"].firstMatch
        XCTAssertTrue(run.waitForExistence(timeout: 8))
        let diag = app.buttons["automation-run-diag-fixture-automation-run"]
        XCTAssertTrue(diag.waitForExistence(timeout: 5))
        diag.tap()
        XCTAssertTrue(app.staticTexts["最近运行与诊断"].waitForExistence(timeout: 5))
        app.buttons["automation-control-close"].tap()
        XCTAssertTrue(run.waitForExistence(timeout: 5))
        app.buttons["automation-conversation-back"].tap()
        XCTAssertTrue(automation.waitForExistence(timeout: 5))
    }

    func testProjectDetailReturnsToProjectList() throws {
        openSecondaryPage("projects")
        let projects = app.buttons.matching(identifier: "project-fixture-project")
        let project = projects.firstMatch
        XCTAssertTrue(project.waitForExistence(timeout: 5))
        XCTAssertTrue(projects.allElementsBoundByIndex.contains(where: \.isHittable))
        XCTAssertFalse(app.navigationBars["项目"].buttons["刷新"].exists)
        app.selectPageOption("projects-filter-archived", from: "projects-filter-menu")
        let empty = app.staticTexts["没有匹配的项目"]
        XCTAssertTrue(empty.waitForExistence(timeout: 5))
        XCTAssertFalse(projects.allElementsBoundByIndex.contains(where: \.isHittable))
        app.selectPageOption("projects-filter-all", from: "projects-filter-menu")
        XCTAssertTrue(project.waitForExistence(timeout: 5))
        XCTAssertTrue(projects.allElementsBoundByIndex.contains(where: \.isHittable))
        app.buttons["projects-open-search"].tap()
        let query = app.textFields["projects-search"]
        XCTAssertTrue(query.waitForExistence(timeout: 5))
        query.tap()
        query.typeText("unlikely-project-2049")
        XCTAssertEqual(query.value as? String, "unlikely-project-2049")
        XCTAssertTrue(empty.waitForExistence(timeout: 5))
        XCTAssertFalse(projects.allElementsBoundByIndex.contains(where: \.isHittable))
        app.buttons["projects-open-search-close"].tap()
        XCTAssertTrue(project.waitForExistence(timeout: 5))
        XCTAssertTrue(projects.allElementsBoundByIndex.contains(where: \.isHittable))
        try XCTUnwrap(projects.allElementsBoundByIndex.first(where: \.isHittable)).tap()
        let detail = app.navigationBars["项目详情"]
        XCTAssertTrue(detail.waitForExistence(timeout: 5))
        XCTAssertFalse(detail.buttons["刷新"].exists)
        XCTAssertTrue(app.staticTexts["资料测试项目"].firstMatch.waitForExistence(timeout: 5))
        detail.buttons.firstMatch.tap()
        XCTAssertTrue(project.waitForExistence(timeout: 5))
        XCTAssertTrue(projects.allElementsBoundByIndex.contains(where: \.isHittable))
    }

    func testLibraryResultMatchesProgressAndProjectAndReturnsToResults() {
        app.terminate()
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = fixtureBase + "/task-delivery"
        app.launch()
        tab("library")
        let file = app.buttons["space-item-55555555-5555-4555-8555-555555555555"]
        XCTAssertTrue(file.waitForExistence(timeout: 10))
        file.tap()
        let source = app.buttons["查看来源"]
        XCTAssertTrue(source.waitForExistence(timeout: 10))
        source.tap()
        XCTAssertTrue(app.staticTexts["任务顶部栏检查"].waitForExistence(timeout: 10))
        app.navigationBars.buttons["BackButton"].firstMatch.tap()
        XCTAssertTrue(file.waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["布局检查笔记"].exists)
    }

    func testTaskReviewAllowsManualCompletionWithUnverifiedCriteria() {
        tab("tasks")
        let task = app.buttons["task-task-header"]
        XCTAssertTrue(task.waitForExistence(timeout: 10))
        app.tapVisibleRow(task)
        XCTAssertTrue(app.buttons["task-chat-details-tip"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["确认"].exists)
        app.buttons["task-chat-details-tip"].tap()
        let lifecycleMenu = app.buttons["task-detail-lifecycle-menu"]
        if lifecycleMenu.waitForExistence(timeout: 5) {
            lifecycleMenu.tap()
        }
        let complete = app.buttons["task-complete"]
        XCTAssertTrue(complete.waitForExistence(timeout: 5))
        XCTAssertTrue(complete.isEnabled)
        let cancel = app.buttons["task-cancel"]
        XCTAssertTrue(cancel.exists)
    }

    func testTaskConversationKeepsHeaderSettingsAccessible() {
        tab("tasks")
        let tasks = app.buttons["task-task-header"]
        XCTAssertTrue(tasks.waitForExistence(timeout: 10))
        app.tapVisibleRow(tasks)
        let toggle = app.buttons["task-chat-details-tip"]
        XCTAssertTrue(toggle.waitForExistence(timeout: 10))
        let composer = app.textFields["assistant-chat-composer"]
        XCTAssertTrue(composer.waitForExistence(timeout: 10))
        XCTAssertFalse(app.scrollViews["task-chat-overview"].exists)
        toggle.tap()
        let overview = app.scrollViews["task-chat-overview"]
        XCTAssertTrue(overview.waitForExistence(timeout: 5))
        XCTAssertGreaterThan(overview.frame.minY, 0)
        let edit = app.buttons["task-chat-edit"]
        XCTAssertTrue(edit.isHittable)
        edit.tap()
        let editor = app.navigationBars["编辑任务"]
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        editor.buttons["取消"].tap()
        XCTAssertTrue(edit.waitForExistence(timeout: 5))
        capture("task-chat-overview-expanded")
        overview.swipeUp()
        app.buttons["task-chat-details-close"].tap()
        XCTAssertTrue(overview.waitForNonExistence(timeout: 5))
        XCTAssertTrue(composer.isHittable)
        app.buttons["task-chat-menu"].tap()
        XCTAssertFalse(app.buttons["编辑"].exists)
        XCTAssertFalse(app.buttons["编辑任务"].exists)
        XCTAssertFalse(app.buttons["调整状态"].exists)
        XCTAssertFalse(app.buttons["取消任务"].exists)
        app.buttons["对话选项"].tap()
        XCTAssertTrue(app.buttons["assistant-option-model"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["assistant-option-new-conversation"].exists)
        app.buttons["sheet-close"].tap()
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        capture("task-chat-overview-collapsed")
        app.navigationBars.buttons["BackButton"].firstMatch.tap()
        XCTAssertTrue(tasks.waitForExistence(timeout: 5))
    }

    func testTaskReceiptOpensChatAndReturnsToTheSourceMessage() {
        app.openHomeDestination("assistant")
        XCTAssertTrue(app.buttons["chat-header-voice-call"].waitForExistence(timeout: 10))
        let predicate = NSPredicate(format: "label CONTAINS %@", "任务顶部栏检查")
        let button = app.buttons.matching(predicate).firstMatch
        let receipt = button.waitForExistence(timeout: 3) ? button : app.links.matching(predicate).firstMatch
        XCTAssertTrue(receipt.waitForExistence(timeout: 5))
        receipt.tap()
        XCTAssertTrue(app.buttons["task-chat-details-tip"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.textFields["assistant-chat-composer"].exists)
        let close = app.buttons["task-chat-close"]
        if close.isHittable {
            close.tap()
        } else {
            app.navigationBars.buttons["BackButton"].firstMatch.tap()
        }
        XCTAssertTrue(app.buttons["chat-header-voice-call"].waitForExistence(timeout: 5))
        XCTAssertTrue(receipt.isHittable)
    }

    private func openChatMessageSearch() {
        app.buttons.matching(identifier: "chat-header-identity").firstMatch.tap()
        let search = app.buttons["assistant-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
    }

    func testMessageSearchBottomControlsAndClose() {
        XCTAssertTrue(app.openHomeSidebar())
        let ordinary = app.buttons["chat-sidebar-conversation-11111111-1111-4111-8111-111111111111"]
        XCTAssertTrue(ordinary.waitForExistence(timeout: 10))
        ordinary.tap()
        openChatMessageSearch()
        let input = app.textFields["chat-message-search-input"]
        XCTAssertTrue(input.waitForExistence(timeout: 5))
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        let tabs = ["messages", "files", "links", "images"].map { app.buttons["chat-search-category-\($0)"] }
        tabs.forEach { XCTAssertTrue($0.exists) }
        XCTAssertLessThanOrEqual(tabs[0].frame.maxY, input.frame.minY)
        XCTAssertLessThanOrEqual(input.frame.maxY, app.keyboards.firstMatch.frame.minY + 4)
        input.typeText("检查结果")
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "所有改动均已记录")).firstMatch.waitForExistence(timeout: 5))
        capture("message-search-bottom-controls")
        app.buttons["chat-search-close"].tap()
        XCTAssertTrue(app.buttons["chat-header-voice-call"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.textFields["chat-message-search-input"].exists)
    }

    private func openAssistantEditor() {
        let avatar = app.buttons["chat-header-assistant"]
        XCTAssertTrue(avatar.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["assistant-options"].exists)
        avatar.tap()
        let edit = app.buttons["assistant-overview-avatar"]
        XCTAssertTrue(edit.waitForExistence(timeout: 5))
        edit.tap()
    }

    func testAssistantSettingsSaveModel() {
        app.openHomeDestination("assistant")
        openAssistantEditor()
        let model = app.buttons["assistant-setting-model"]
        XCTAssertTrue(model.waitForExistence(timeout: 5))
        model.tap()
        let alternate = app.buttons["Second Fixture Model"]
        XCTAssertTrue(alternate.waitForExistence(timeout: 5))
        alternate.tap()
        XCTAssertTrue(model.waitForExistence(timeout: 5))
        XCTAssertTrue(model.label.contains("Second Fixture Model"))
        XCTAssertFalse(app.buttons["assistant-setting-thinking"].exists)
        app.buttons["assistant-setting-close"].tap()
        let edit = app.buttons["assistant-overview-avatar"]
        XCTAssertTrue(edit.waitForExistence(timeout: 5))
        edit.tap()
        XCTAssertTrue(model.waitForExistence(timeout: 5))
        XCTAssertTrue(model.label.contains("Second Fixture Model"))
    }

    func testAssistantCallModeSavesAndHidesVoiceDetailsForDirectConversation() {
        app.openHomeDestination("assistant")
        openAssistantEditor()
        let mode = app.buttons["assistant-setting-call-mode"]
        let form = app.collectionViews.firstMatch
        XCTAssertTrue(form.waitForExistence(timeout: 5))
        XCTAssertTrue(mode.waitForExistence(timeout: 5))
        if !mode.isHittable || mode.frame.maxY > form.frame.maxY - 20 {
            form.swipeUp(velocity: .fast)
        }
        mode.tap()
        let direct = app.buttons["直接对话"]
        XCTAssertTrue(direct.waitForExistence(timeout: 5))
        direct.tap()
        XCTAssertTrue(direct.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.buttons["声音与问候"].waitForNonExistence(timeout: 5))
        XCTAssertFalse(app.buttons["保存"].exists)
        let close = app.buttons["assistant-setting-close"]
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate(format: "enabled == true"), object: close)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 5), .completed)
        close.tap()
        XCTAssertTrue(mode.waitForNonExistence(timeout: 5))
        app.buttons["assistant-overview-avatar"].tap()
        XCTAssertTrue(form.waitForExistence(timeout: 5))
        XCTAssertTrue(mode.waitForExistence(timeout: 5))
        if !mode.isHittable || mode.frame.maxY > form.frame.maxY - 20 {
            form.swipeUp(velocity: .fast)
        }
        XCTAssertTrue(mode.label.contains("直接对话") || (mode.value as? String) == "直接对话")
        mode.tap()
        let voiceAssistantMode = app.buttons["语音助手"]
        XCTAssertTrue(voiceAssistantMode.waitForExistence(timeout: 5))
        voiceAssistantMode.tap()
        XCTAssertTrue(voiceAssistantMode.waitForNonExistence(timeout: 5))
        XCTAssertTrue(app.buttons["声音与问候"].waitForExistence(timeout: 5))
    }

    func testAssistantChatHeaderVoiceAndSettings() {
        app.openHomeDestination("assistant")
        let voice = app.buttons["chat-header-voice-call"]
        XCTAssertTrue(voice.waitForExistence(timeout: 10))
        XCTAssertGreaterThanOrEqual(voice.frame.height, 44)
        capture("assistant-chat-capsule-header")
        openAssistantEditor()
        XCTAssertFalse(app.buttons["assistant-search"].exists)
        XCTAssertTrue(app.textFields["名称"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["上传头像"].exists)
        capture("assistant-profile-settings")
        app.swipeUp()
        app.swipeUp()
        let details = app.buttons["声音与问候"]
        if !details.isHittable {
            app.swipeUp()
        }
        XCTAssertTrue(details.waitForExistence(timeout: 5))
        details.tap()
        XCTAssertTrue(app.buttons["assistant-voice-choice"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.staticTexts["Gateway 请求失败（404）"].exists)
        XCTAssertFalse(app.staticTexts["更多设置请前往 PC 或 Web 端。"].exists)
        capture("assistant-mobile-settings")
        app.buttons["assistant-setting-close"].tap()
    }

    func testConversationDraftFilteringAndChildren() {
        tab("conversations")
        let expand = app.buttons["conversation-expand-11111111-1111-4111-8111-111111111111"]
        XCTAssertTrue(expand.waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["丢弃草稿"].exists)
        XCTAssertFalse(app.staticTexts["新对话"].exists)
        expand.tap()
        let child = app.buttons["conversation-child-task-child"]
        XCTAssertTrue(child.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(child.frame.height, 52)
        XCTAssertLessThanOrEqual(child.frame.height, 60.5)
        XCTAssertTrue(app.buttons["conversation-row-11111111-1111-4111-8111-111111111111"].frame.contains(CGPoint(x: expand.frame.midX, y: expand.frame.midY)))
        capture("conversations-children")
        child.tap()
        XCTAssertTrue(app.buttons["task-chat-details-tip"].waitForExistence(timeout: 10))
        app.navigationBars.buttons["BackButton"].firstMatch.tap()
        XCTAssertTrue(child.waitForExistence(timeout: 5))
    }

    func testWorkingLogoAndCompactVoicePlayback() async throws {
        tab("conversations")
        let expand = app.buttons["conversation-expand-11111111-1111-4111-8111-111111111111"]
        XCTAssertTrue(expand.waitForExistence(timeout: 10))
        app.tapVisibleRow(expand)
        app.tapVisibleRow(app.buttons["conversation-child-task-child"])
        let jump = app.buttons["chat-jump-bottom"]
        XCTAssertTrue(app.buttons["chat-audio-voice"].waitForExistence(timeout: 10))
        revealJumpToLatest(jump)
        XCTAssertTrue(jump.waitForExistence(timeout: 10))
        XCTAssertEqual(jump.value as? String, "正在回答")
        XCTAssertEqual(jump.frame.midX, app.frame.midX, accuracy: 3)
        let first = jump.screenshot().pngRepresentation
        try await Task.sleep(for: .milliseconds(900))
        let second = jump.screenshot().pngRepresentation
        XCTAssertNotEqual(first, second)
        capture("working-logo-animation")
        jump.tap()
        let voice = app.buttons["chat-audio-voice"]
        XCTAssertTrue(voice.waitForExistence(timeout: 5))
        XCTAssertEqual(voice.frame.height, 48, accuracy: 2)
        XCTAssertLessThan(voice.frame.width, 133)
        voice.tap()
        let playing = XCTNSPredicateExpectation(predicate: NSPredicate(format: "label == %@", "暂停播放"), object: voice)
        await fulfillment(of: [playing], timeout: 5)
        capture("voice-inline-playing")
        voice.tap()
        XCTAssertEqual(voice.label, "播放音频")
    }

    func testAssistantSelectTextOpensInline() {
        openChat()
        let answer = app.descendants(matching: .any)["chat-message-assistant-ai-1"].firstMatch
        XCTAssertTrue(answer.waitForExistence(timeout: 5))
        answer.press(forDuration: 1)
        let selection = app.descendants(matching: .any)["chat-inline-text-selection"].firstMatch
        XCTAssertTrue(selection.waitForExistence(timeout: 5))
        XCTAssertFalse(app.descendants(matching: .any)["message-detail-content"].exists)
        XCTAssertFalse(app.descendants(matching: .any)["chat-text-selection-sheet"].exists)
        capture("message-inline-text-selection")
        let copy = app.menuItems["复制"].firstMatch
        XCTAssertTrue(copy.waitForExistence(timeout: 5))
        XCTAssertTrue(app.menuItems["分享"].exists)
        app.menuItems["全选"].tap()
        XCTAssertTrue(copy.waitForExistence(timeout: 5))
        copy.tap()
        XCTAssertFalse(selection.exists)
    }

    func testMessageLongPressDetailOptionsAndJump() {
        openChat()
        let user = app.staticTexts["请整理移动端布局"].firstMatch
        XCTAssertTrue(user.waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["chat-user-copy-user-1"].exists)
        XCTAssertFalse(app.buttons["chat-user-reuse-user-1"].exists)
        user.press(forDuration: 1)
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label == %@", "再次编辑")).firstMatch.waitForExistence(timeout: 5))
        capture("message-long-press")
        app.buttons.matching(NSPredicate(format: "label == %@", "再次编辑")).firstMatch.tap()
        XCTAssertEqual(app.textFields["assistant-chat-composer"].value as? String, "请整理移动端布局")
        let more = app.buttons["chat-more-ai-1"].firstMatch
        XCTAssertTrue(more.waitForExistence(timeout: 5))
        more.tap()
        app.buttons.matching(NSPredicate(format: "label == %@", "消息详情")).firstMatch.tap()
        XCTAssertTrue(app.descendants(matching: .any)["message-detail-content"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.navigationBars["消息详情"].exists)
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label == %@", "执行过程")).firstMatch.isHittable)
        capture("message-content-detail")
        let detail = app.descendants(matching: .any)["message-detail-content"].firstMatch
        app.buttons["message-detail-close"].tap()
        XCTAssertTrue(detail.waitForNonExistence(timeout: 5))
        let options = app.buttons["chat-header-identity"]
        let visible = XCTNSPredicateExpectation(predicate: NSPredicate(format: "isHittable == true"), object: options)
        XCTAssertEqual(XCTWaiter.wait(for: [visible], timeout: 5), .completed)
        options.tap()
        XCTAssertTrue(app.buttons["assistant-option-model"].waitForExistence(timeout: 5))
        capture("conversation-options")
        app.buttons["assistant-option-thinking"].tap()
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label == %@", "高")).firstMatch.waitForExistence(timeout: 5))
        app.buttons.matching(NSPredicate(format: "label == %@", "高")).firstMatch.tap()
        XCTAssertTrue(app.buttons["assistant-option-model"].waitForExistence(timeout: 5))
        app.buttons.matching(NSPredicate(format: "label == %@", "关闭")).firstMatch.tap()
        let jump = app.buttons["chat-jump-bottom"]
        revealJumpToLatest(jump)
        XCTAssertTrue(jump.waitForExistence(timeout: 5))
        XCTAssertEqual(jump.frame.midX, app.frame.midX, accuracy: 3)
        capture("message-jump-centered")
        jump.tap()
        XCTAssertFalse(jump.exists)
        app.buttons.matching(identifier: "chat-header-identity").firstMatch.tap()
        app.selectConversationOption("assistant-option-new-conversation")
        dismissNewConversationConfirmation()
        XCTAssertEqual(app.textFields["assistant-chat-composer"].value as? String, "请整理移动端布局")
    }

    private func dismissNewConversationConfirmation() {
        let confirmation = app.buttons.matching(NSPredicate(format: "label == %@", "开始新对话")).firstMatch
        XCTAssertTrue(confirmation.waitForExistence(timeout: 5))
        let cancel = app.buttons.matching(NSPredicate(format: "label == %@", "取消")).firstMatch
        if cancel.exists {
            cancel.tap()
        } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }
    }

    private func revealJumpToLatest(_ jump: XCUIElement) {
        let timeline = app.scrollViews["chat-message-timeline"]
        timeline.swipeDown()
        timeline.swipeDown()
        XCTAssertFalse(jump.exists)
        let start = timeline.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.58))
        let end = timeline.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.47))
        start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.1)
    }

    func testGlobalModelSettingsSearchAndPersist() {
        XCTAssertTrue(app.openHomeSidebar())
        app.buttons["chat-sidebar-settings"].tap()
        let entry = app.buttons["settings-models"]
        XCTAssertTrue(entry.waitForExistence(timeout: 5))
        if !entry.isHittable {
            app.swipeUp()
        }
        entry.tap()
        let active = app.buttons["model-setting-chat"]
        XCTAssertTrue(active.waitForExistence(timeout: 5))
        let changeToSecond = !active.label.contains("Second Fixture Model")
        let target = changeToSecond ? "Second Fixture Model" : "Fixture Model"
        active.tap()
        let search = app.textFields["model-settings-search"]
        XCTAssertTrue(search.waitForExistence(timeout: 5))
        search.tap()
        search.typeText(changeToSecond ? "Second" : "Fixture")
        app.buttons[changeToSecond ? "model-choice-test/model-two" : "model-choice-test/model"].tap()
        app.buttons["model-settings-confirm"].tap()
        XCTAssertTrue(active.waitForExistence(timeout: 5))
        XCTAssertTrue(active.label.contains(target))
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(entry.waitForExistence(timeout: 5))
        entry.tap()
        XCTAssertTrue(active.waitForExistence(timeout: 5))
        XCTAssertTrue(active.label.contains(target))
    }

    func testHistoryAndLibraryKeepScopeWhileProjectTitlesFollowHorizontalSwipes() {
        func assertTitle(_ id: String, contains title: String) {
            let menu = app.buttons.matching(identifier: id)
                .matching(NSPredicate(format: "label CONTAINS %@", title)).firstMatch
            XCTAssertTrue(menu.waitForExistence(timeout: 6), "Expected \(title) in \(id)")
        }

        tab("conversations")
        app.selectPageOption("sessions-mode-recent", from: "sessions-mode-menu")
        assertTitle("sessions-mode-menu", contains: "最近")
        let history = app.descendants(matching: .any)["sessions-mode-pager"].firstMatch
        XCTAssertTrue(history.exists)
        let conversation = app.buttons["conversation-row-11111111-1111-4111-8111-111111111111"]
        XCTAssertTrue(conversation.waitForExistence(timeout: 6))
        conversation.swipeLeft()
        assertTitle("sessions-mode-menu", contains: "最近")
        app.selectPageOption("sessions-mode-projects", from: "sessions-mode-menu")
        assertTitle("sessions-mode-menu", contains: "项目")
        let group = app.staticTexts["未分配"].firstMatch
        XCTAssertTrue(group.waitForExistence(timeout: 6))
        app.selectPageOption("sessions-mode-recent", from: "sessions-mode-menu")
        assertTitle("sessions-mode-menu", contains: "最近")

        openSecondaryPage("library")
        app.selectPageOption("library-scope-all", from: "space-scope-menu")
        assertTitle("space-scope-menu", contains: "全部资料")
        let item = app.buttons["space-item-55555555-5555-4555-8555-555555555555"]
        XCTAssertTrue(item.waitForExistence(timeout: 6))
        item.swipeLeft()
        assertTitle("space-scope-menu", contains: "全部资料")
        XCTAssertFalse(app.buttons["preview-actions"].exists)
        app.selectPageOption("library-scope-favorites", from: "space-scope-menu")
        assertTitle("space-scope-menu", contains: "收藏")
        app.selectPageOption("library-scope-all", from: "space-scope-menu")
        assertTitle("space-scope-menu", contains: "全部资料")

        tab("projects")
        let project = app.descendants(matching: .any)["project-fixture-project"].firstMatch
        XCTAssertTrue(project.waitForExistence(timeout: 6))
        project.tap()
        let projectPager = app.descendants(matching: .any)["project-pager"].firstMatch
        XCTAssertTrue(projectPager.waitForExistence(timeout: 6))
        projectPager.swipeLeft()
        assertTitle("project-tabs", contains: "对话")
    }

    func testGoalsShortcutOpensMemoryAndShowsCurrentGoals() {
        tab("userGoals")
        app.selectPageOption("about-you-tab-overview", from: "about-you-menu")
        XCTAssertTrue(app.staticTexts["跟进移动端验收"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.staticTexts["整理发布记录"].exists)
        XCTAssertTrue(app.buttons["about-you-menu"].label.contains("关于你"))
    }

    func testPrivacyMemorySwipesAndTitleMenuStayInSync() {
        tab("profile")
        app.buttons["settings-privacy-memory"].tap()
        let menu = app.buttons["about-you-menu"]
        app.selectPageOption("about-you-tab-overview", from: "about-you-menu")
        let overview = app.staticTexts["跟进移动端验收"]
        XCTAssertTrue(overview.waitForExistence(timeout: 6))
        overview.swipeLeft()
        let revision = app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "移动端项目决定")).firstMatch
        XCTAssertTrue(revision.waitForExistence(timeout: 6))
        XCTAssertTrue(menu.label.contains("动态"))
        revision.swipeLeft()
        let memory = app.switches["启用长期记忆"]
        XCTAssertTrue(memory.waitForExistence(timeout: 6))
        XCTAssertTrue(menu.label.contains("设置"))
        memory.swipeRight()
        XCTAssertTrue(revision.waitForExistence(timeout: 6))
        app.selectPageOption("about-you-tab-overview", from: "about-you-menu")
        XCTAssertTrue(overview.waitForExistence(timeout: 6))
        XCTAssertTrue(menu.label.contains("关于你"))
    }

    func testPrivacyWorkMemoryAndInactiveShareHistory() {
        tab("profile")
        app.buttons["settings-privacy-memory"].tap()
        app.selectPageOption("about-you-tab-timeline", from: "about-you-menu")
        let decision = app.buttons.containing(NSPredicate(format: "label CONTAINS %@", "移动端项目决定")).firstMatch
        XCTAssertTrue(decision.waitForExistence(timeout: 6))
        XCTAssertLessThan(decision.frame.minY, app.frame.midY)
        decision.tap()
        XCTAssertTrue(app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "先使用独立数据")).firstMatch.waitForExistence(timeout: 6))
        capture("work-memory")

        app.navigationBars.buttons["BackButton"].firstMatch.tap()
        XCTAssertFalse(app.buttons["settings-share-history"].exists)
        tab("shareCenter")
        XCTAssertTrue(app.staticTexts["已过期的对话链接"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.staticTexts["已撤销的笔记链接"].exists)
        capture("share-history")
        app.buttons["share-filter-active"].tap()
        XCTAssertTrue(app.staticTexts["没有有效的分享链接"].exists)
        XCTAssertFalse(app.staticTexts["已过期的对话链接"].exists)
        app.buttons["share-filter-all"].tap()
        XCTAssertTrue(app.staticTexts["已撤销的笔记链接"].exists)
    }

    func testLibraryAndSettingsLayout() {
        tab("library")
        XCTAssertTrue(app.buttons["space-file-type"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["space-item-55555555-5555-4555-8555-555555555555"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.staticTexts["布局检查笔记"].exists)
        capture("library-layout")
        tab("profile")
        XCTAssertTrue(app.buttons["profile-assistant-configure"].waitForExistence(timeout: 10))
        app.buttons["settings-privacy-memory"].tap()
        XCTAssertTrue(app.buttons["about-you-menu"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["about-you-search-toggle"].exists)
        app.selectPageOption("about-you-tab-timeline", from: "about-you-menu")
        app.buttons["about-you-search-toggle"].tap()
        XCTAssertTrue(app.textFields["about-you-search"].waitForExistence(timeout: 5))
        app.buttons["about-you-search-toggle-close"].tap()
        XCTAssertTrue(app.textFields["about-you-search"].waitForNonExistence(timeout: 5))
        app.navigationBars.buttons.firstMatch.tap()
        let about = app.buttons["settings-about"]
        if !about.isHittable {
            app.swipeUp()
        }
        about.tap()
        XCTAssertTrue(app.staticTexts["settings-about-version"].waitForExistence(timeout: 5))
        for link in ["website", "support", "privacy", "terms"] {
            XCTAssertTrue(app.descendants(matching: .any)["settings-about-\(link)"].exists)
        }
        capture("settings-about-app")
    }

    func testAutomationFilterAndMenusStayOnTheirPages() {
        openSecondaryPage("automations")
        let filterButton = app.buttons["automation-filter-button"]
        XCTAssertTrue(filterButton.waitForExistence(timeout: 5))
        filterButton.tap()
        XCTAssertTrue(app.buttons["automation-filter-all"].waitForExistence(timeout: 5))
        app.buttons["automation-filter-all"].tap()
        let card = app.descendants(matching: .any)["automation-fixture-automation"].firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 8))
        XCTAssertTrue(app.staticTexts["每周一 · 09:00"].exists || card.label.contains("09:00"))
        XCTAssertFalse(app.staticTexts["0 9 * * 1"].exists)
        filterButton.tap()
        XCTAssertTrue(app.buttons["automation-filter-all"].isSelected)
        app.buttons["automation-filter-paused"].tap()
        XCTAssertTrue(card.waitForNonExistence(timeout: 5))
        filterButton.tap()
        app.buttons["automation-filter-all"].tap()

        let more = app.buttons["automation-card-menu-fixture-automation"]
        XCTAssertTrue(more.waitForExistence(timeout: 5))
        more.tap()
        XCTAssertTrue(app.buttons["automation-menu-toggle"].exists)
        app.buttons["automation-menu-edit"].tap()
        let editRules = app.buttons["automation-control-edit"]
        XCTAssertTrue(editRules.waitForExistence(timeout: 8))
        editRules.tap()
        XCTAssertTrue(app.navigationBars["编辑自动化"].waitForExistence(timeout: 5))
        app.buttons["取消"].tap()
        XCTAssertTrue(app.buttons["automation-control-delete"].waitForExistence(timeout: 5))
    }
}

private extension MobileLayoutParityUITests {
    private func openChat() {
        tab("conversations")
        let title = app.buttons["conversation-row-11111111-1111-4111-8111-111111111111"]
        app.tapVisibleRow(title)
    }

    private func tab(_ name: String) {
        app.openHomeDestination(name)
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}

@MainActor
extension XCUIApplication {
    /// SwiftUI context menus can give a visible list row an invalid XCTest hit point.
    func tapVisibleRow(_ row: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        guard row.waitForExistence(timeout: 10) else {
            return XCTFail("Missing list row", file: file, line: line)
        }
        let bounds = row.frame
        let center = CGPoint(x: bounds.midX, y: bounds.midY)
        guard !bounds.isEmpty, frame.contains(center) else {
            return XCTFail("Row is outside the screen: \(bounds)", file: file, line: line)
        }
        coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: center.x - frame.minX, dy: center.y - frame.minY)).tap()
    }

    func selectConversationOption(_ identifier: String) {
        let option = buttons[identifier]
        for _ in 0 ..< 3 where !option.isHittable {
            swipeUp()
        }
        XCTAssertTrue(option.waitForExistence(timeout: 5))
        option.tap()
    }

    func selectCapability(_ identifier: String) {
        let category = identifier.replacingOccurrences(of: "capability-category-", with: "")
        let entry = "more-capability-\(category)"
        let back = navigationBars.buttons["BackButton"].firstMatch
        openMore()
        if back.exists, back.isHittable {
            back.tap()
        }
        XCTAssertTrue(tapMoreEntry(entry))
    }

    @discardableResult
    func tapMoreEntry(_ identifier: String) -> Bool {
        let matches = buttons.matching(identifier: identifier)
        for _ in 0 ..< 5 {
            let candidates = matches.allElementsBoundByIndex
            if let entry = candidates.first(where: \.isHittable) {
                entry.tap()
                return true
            }
            let start = coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.77))
            let end = coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.31))
            if let candidate = candidates.first, candidate.frame.midY < frame.midY {
                end.press(forDuration: 0.06, thenDragTo: start)
            } else {
                start.press(forDuration: 0.06, thenDragTo: end)
            }
        }
        return false
    }

    func selectPageOption(_ identifier: String, from menu: String) {
        let switcher = buttons[menu]
        XCTAssertTrue(switcher.waitForExistence(timeout: 5))
        switcher.tap()
        let option = buttons[identifier]
        XCTAssertTrue(option.waitForExistence(timeout: 5))
        option.tap()
    }

    @discardableResult
    func openHomeSidebar() -> Bool {
        let header = buttons["chat-header-sidebar"]
        let newChat = buttons["chat-sidebar-new"]
        let list = scrollViews["chat-sidebar-list"]
        _ = header.waitForExistence(timeout: 3)
        for _ in 0 ..< 6 {
            if newChat.isHittable || list.isHittable {
                return true
            }
            if header.exists, frame.contains(CGPoint(x: header.frame.midX, y: header.frame.midY)) {
                tapVisibleRow(header)
                return newChat.waitForExistence(timeout: 5) || list.waitForExistence(timeout: 2)
            }
            let chatTab = buttons["bottom-tab-conversations"]
            if chatTab.isHittable, !chatTab.isSelected {
                chatTab.tap()
                continue
            }
            let sessionBack = buttons["session-chat-back"]
            let back = sessionBack.exists ? sessionBack : navigationBars.buttons["BackButton"].firstMatch
            guard back.exists, back.isHittable else {
                if header.waitForExistence(timeout: 1) {
                    continue
                }
                break
            }
            back.tap()
            _ = back.waitForNonExistence(timeout: 1)
        }
        return newChat.isHittable || list.isHittable
    }

    func dismissHomeSidebar() {
        let newChat = buttons["chat-sidebar-new"]
        guard newChat.exists, newChat.isHittable else { return }
        coordinate(withNormalizedOffset: CGVector(dx: 0.96, dy: 0.55)).tap()
        let dismissed = XCTNSPredicateExpectation(
            predicate: NSPredicate(format: "hittable == false"),
            object: newChat
        )
        if XCTWaiter.wait(for: [dismissed], timeout: 3) != .completed, newChat.isHittable {
            let start = coordinate(withNormalizedOffset: CGVector(dx: 0.66, dy: 0.55))
            let end = coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.55))
            start.press(forDuration: 0.05, thenDragTo: end)
            _ = XCTWaiter.wait(for: [dismissed], timeout: 3)
        }
    }

    var firstProject: XCUIElement {
        buttons.matching(NSPredicate(format: "identifier MATCHES %@", "project-[0-9a-fA-F-]{36}")).firstMatch
    }

    func openMore() {
        dismissHomeSidebar()
        let tab = buttons["bottom-tab-more"]
        let back = navigationBars.buttons["BackButton"].firstMatch
        if !tab.isHittable, back.isHittable {
            back.tap()
            _ = tab.waitForExistence(timeout: 2)
        }
        if tab.waitForExistence(timeout: 2), tab.isHittable, !tab.isSelected || !buttons["more-spaces"].exists {
            tab.tap()
        }
    }

    func startNewChat() {
        XCTAssertTrue(openHomeSidebar())
        buttons["chat-sidebar-new"].tap()
        XCTAssertTrue(buttons["assistant-actions-toggle"].waitForExistence(timeout: 8))
    }

    func openHomeDestination(_ destination: String) {
        if destination == "assistant" {
            openAssistantHomeTab()
            return
        }
        let tabMap = [
            "notes": "bottom-tab-notes",
            "library": "bottom-tab-library"
        ]
        if let tabID = tabMap[destination], tapBottomTabAfterBackIfNeeded(tabID) {
            return
        }
        if destination == "capabilities" {
            selectCapability("capability-category-skills")
            return
        }
        if destination == "conversations" {
            XCTAssertTrue(openHomeSidebar(), "Could not open navigation")
            buttons["chat-sidebar-search"].tap()
            let closeSearch = buttons["conversations-open-search-close"]
            if closeSearch.waitForExistence(timeout: 3), closeSearch.isHittable {
                closeSearch.tap()
            }
            return
        }
        let sidebar = ["profile": "settings", "search": "search"]
        if let action = sidebar[destination] {
            XCTAssertTrue(openHomeSidebar(), "Could not open navigation")
            buttons["chat-sidebar-\(action)"].tap()
            return
        }
        openMore()
        let entry = [
            "shareCenter": "share-center",
            "aboutYou": "about-you",
            "userGoals": "about-you"
        ][destination] ?? destination
        XCTAssertTrue(tapMoreEntry("more-\(entry)"))
    }

    private func openAssistantHomeTab() {
        let tab = buttons["bottom-tab-ada"]
        if tab.waitForExistence(timeout: 3), tab.isHittable {
            tab.tap()
            return
        }
        XCTAssertTrue(openHomeSidebar(), "Could not open navigation")
        dismissHomeSidebar()
    }

    private func tapBottomTabAfterBackIfNeeded(_ tabID: String) -> Bool {
        let back = navigationBars.buttons["BackButton"].firstMatch
        if !buttons["bottom-tab-more"].isHittable, back.exists, back.isHittable {
            back.tap()
        }
        let tab = buttons[tabID]
        guard tab.waitForExistence(timeout: 5), tab.isHittable else { return false }
        tab.tap()
        return true
    }
}
