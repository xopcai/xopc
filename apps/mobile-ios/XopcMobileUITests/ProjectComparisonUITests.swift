import XCTest

@MainActor
final class ProjectComparisonUITests: XCTestCase {
    func testGenericA2uiCardReopensFromExistingConversation() throws {
        let environment = ProcessInfo.processInfo.environment
        guard let base = environment["XOPC_A2UI_GATEWAY"],
              let token = environment["XOPC_A2UI_TOKEN"],
              let conversationID = environment["XOPC_A2UI_CONVERSATION"],
              let surfaceID = environment["XOPC_A2UI_SURFACE"]
        else { throw XCTSkip("Requires an existing A2UI fixture on the Gateway") }
        let app = XCUIApplication()
        if environment["XOPC_A2UI_PAIRED"] != "1" {
            app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = base
            app.launchEnvironment["XOPC_E2E_GATEWAY_TOKEN"] = token
        }
        app.launch()
        try openComparison(app, conversationId: conversationID)
        let marker = app.staticTexts["Mobile A2UI verification \(surfaceID.suffix(8))"].firstMatch
        if !marker.waitForExistence(timeout: 8) {
            let timeline = app.scrollViews["chat-message-timeline"].firstMatch
            for _ in 0 ..< 5 where !marker.exists {
                timeline.swipeDown()
            }
        }
        XCTAssertTrue(marker.waitForExistence(timeout: 10))
        capture(app, name: "iOS A2UI reopened from history")
    }

    func testThemedA2uiExamplesThroughGateway() throws {
        continueAfterFailure = false
        let environment = ProcessInfo.processInfo.environment
        guard let conversationID = environment["XOPC_A2UI_CONVERSATION"],
              environment["XOPC_A2UI_EXAMPLE_PREFIX"] != nil
        else { throw XCTSkip("Requires the three themed A2UI examples on a Gateway") }
        let app = XCUIApplication()
        if let base = environment["XOPC_A2UI_GATEWAY"], let token = environment["XOPC_A2UI_TOKEN"] {
            app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = base
            app.launchEnvironment["XOPC_E2E_GATEWAY_TOKEN"] = token
        }
        app.launch()
        try openComparison(app, conversationId: conversationID)
        let timeline = app.scrollViews["chat-message-timeline"].firstMatch
        let preview = app.buttons["预览配置"].firstMatch
        for _ in 0 ..< 5 where !(preview.exists && preview.isHittable) {
            timeline.swipeUp()
        }
        let olderStart = timeline.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.38))
        let olderEnd = timeline.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.65))
        for (suffix, label) in [("form", "预览配置"), ("progress", "已完成 2 / 3 项"), ("compare", "方案 A · 分阶段验证")] {
            let control = suffix == "form" ? preview : app.staticTexts[label].firstMatch
            for _ in 0 ..< 12 where !(control.exists && control.isHittable) {
                olderStart.press(forDuration: 0.05, thenDragTo: olderEnd, withVelocity: .slow,
                                 thenHoldForDuration: 0.1)
            }
            capture(app, name: "Themed A2UI \(suffix)")
            XCTAssertTrue(control.exists && control.isHittable, "Missing \(label) in \(suffix) card")
        }
    }

    func testGenericA2uiCardAppearsLiveAndAfterRelaunch() async throws {
        continueAfterFailure = false
        let environment = ProcessInfo.processInfo.environment
        guard let base = environment["XOPC_A2UI_GATEWAY"],
              let token = environment["XOPC_A2UI_TOKEN"],
              let conversationID = environment["XOPC_A2UI_CONVERSATION"],
              let surfaceID = environment["XOPC_A2UI_SURFACE"],
              let fixture = environment["XOPC_A2UI_FIXTURE"],
              let fixtureURL = URL(string: fixture)
        else { throw XCTSkip("Requires a Gateway and a coordinated A2UI fixture") }

        let app = XCUIApplication()
        if environment["XOPC_A2UI_PAIRED"] != "1" {
            app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = base
            app.launchEnvironment["XOPC_E2E_GATEWAY_TOKEN"] = token
        }
        app.launchEnvironment["XOPC_UI_TEST_LANGUAGE"] = "english"
        app.launch()
        try openComparison(app, conversationId: conversationID)
        let marker = app.staticTexts["Mobile A2UI verification \(surfaceID.suffix(8))"].firstMatch
        XCTAssertFalse(marker.exists)
        var request = URLRequest(url: fixtureURL)
        request.httpMethod = "POST"
        let (_, readyResponse) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((readyResponse as? HTTPURLResponse)?.statusCode, 200)
        XCTAssertTrue(marker.waitForExistence(timeout: 120))
        var runRequest = try URLRequest(url: XCTUnwrap(URL(string: base + "/api/sessions/\(conversationID)/run")))
        runRequest.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        let (runData, _) = try await URLSession.shared.data(for: runRequest)
        XCTAssertTrue(try JSONDecoder().decode(AcceptanceRunEnvelope.self, from: runData).payload.active)
        capture(app, name: "iOS A2UI live")
        var finished = false
        for _ in 0 ..< 120 {
            let (data, _) = try await URLSession.shared.data(for: runRequest)
            if try !JSONDecoder().decode(AcceptanceRunEnvelope.self, from: data).payload.active {
                finished = true
                break
            }
            try await Task.sleep(for: .seconds(1))
        }
        XCTAssertTrue(finished)

        app.terminate()
        app.launch()
        try openComparison(app, conversationId: conversationID)
        if !marker.waitForExistence(timeout: 8) {
            let timeline = app.scrollViews["chat-message-timeline"].firstMatch
            for _ in 0 ..< 3 where !marker.exists {
                timeline.swipeDown()
            }
        }
        XCTAssertTrue(marker.waitForExistence(timeout: 10))
        capture(app, name: "iOS A2UI reopened")
    }

    func testProjectComparisonThroughGateway() throws {
        continueAfterFailure = false
        let environment = ProcessInfo.processInfo.environment
        guard let base = environment["XOPC_COMPARISON_GATEWAY"],
              let token = environment["XOPC_COMPARISON_TOKEN"],
              let conversationId = environment["XOPC_COMPARISON_CONVERSATION"],
              let legacyConversationId = environment["XOPC_COMPARISON_LEGACY_CONVERSATION"]
        else { throw XCTSkip("Requires scripts/verify-project-comparison-chat.mts --keep-gateway") }
        let app = XCUIApplication()
        app.launchArguments = ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        app.launchEnvironment["XOPC_UI_TEST_LANGUAGE"] = "chinese"
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = base
        app.launchEnvironment["XOPC_E2E_GATEWAY_TOKEN"] = token
        app.launch()
        try openComparison(app, conversationId: conversationId)
        let atlas = app.buttons["Inspect Atlas"].firstMatch
        XCTAssertTrue(atlas.waitForExistence(timeout: 20))
        XCTAssertTrue(app.staticTexts["active · at risk"].exists)
        capture(app, name: "iOS comparison initial")
        atlas.tap()
        let selected = app.staticTexts["Selected Atlas · active · on track · Infrastructure migration"].firstMatch
        XCTAssertTrue(selected.waitForExistence(timeout: 15))
        capture(app, name: "iOS comparison action")
        app.buttons["chat-header-sidebar"].tap()
        app.buttons["chat-sidebar-personal"].tap()
        XCTAssertTrue(selected.waitForNonExistence(timeout: 10))
        try openComparison(app, conversationId: conversationId)
        XCTAssertTrue(selected.waitForExistence(timeout: 10))
        let orbit = app.buttons["Inspect Orbit"].firstMatch
        XCTAssertTrue(orbit.waitForExistence(timeout: 5))
        orbit.tap()
        XCTAssertTrue(app.staticTexts["Selected Orbit · active · on track · Design rollout"].firstMatch.waitForExistence(timeout: 10))
        capture(app, name: "iOS comparison restored")

        try openComparison(app, conversationId: legacyConversationId)
        let legacyAtlas = app.buttons["Inspect Atlas"].firstMatch
        XCTAssertTrue(legacyAtlas.waitForExistence(timeout: 15))
        XCTAssertTrue(app.staticTexts["active · at risk"].exists)
        legacyAtlas.tap()
        XCTAssertTrue(selected.waitForExistence(timeout: 15))
        capture(app, name: "iOS legacy comparison action")
    }

    private func openComparison(_ app: XCUIApplication, conversationId: String) throws {
        let sidebar = app.buttons["chat-header-sidebar"]
        guard sidebar.waitForExistence(timeout: 10) else { throw NavigationError.missingControl }
        sidebar.tap()
        let row = app.buttons["chat-sidebar-conversation-\(conversationId)"]
        guard row.waitForExistence(timeout: 15) else { throw NavigationError.missingConversation }
        row.tap()
    }

    private enum NavigationError: Error { case missingControl, missingConversation }

    private func capture(_ app: XCUIApplication, name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}

private struct AcceptanceRunEnvelope: Decodable {
    struct Run: Decodable { let active: Bool }
    let payload: Run
}
