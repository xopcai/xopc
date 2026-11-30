import XCTest

@MainActor
final class NoteEditorDiscardUITests: XCTestCase {
    func testNoteEditorAutoSavesWithoutDiscardConfirmation() throws {
        guard let token = ProcessInfo.processInfo.environment["XOPC_E2E_GATEWAY_TOKEN"], !token.isEmpty else {
            throw XCTSkip("A Gateway token is required for the connected UI test")
        }
        let app = XCUIApplication()
        app.launchArguments += ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        app.launchEnvironment["XOPC_UI_TEST_LANGUAGE"] = "chinese"
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = "http://127.0.0.1:18790"
        app.launchEnvironment["XOPC_E2E_GATEWAY_TOKEN"] = token
        app.launch()
        XCTAssertTrue(app.buttons["chat-header-sidebar"].waitForExistence(timeout: 10))
        app.openHomeDestination("progress")
        app.buttons["项目"].tap()
        let project = app.cells.element(boundBy: 1)
        XCTAssertTrue(project.waitForExistence(timeout: 10))
        project.tap()
        app.selectPageOption("project-tab-notes", from: "project-tabs")
        app.buttons["新建项目笔记"].tap()
        XCTAssertTrue(app.navigationBars["新建笔记"].waitForExistence(timeout: 5))
        let titleField = app.textFields["note-canvas-title"]
        XCTAssertTrue(titleField.waitForExistence(timeout: 5))
        titleField.tap()
        titleField.typeText("Auto-saved note draft")
        // Closing should flush auto-save cleanly with zero discard confirmation alert
        app.buttons["note-close"].tap()
        XCTAssertFalse(app.buttons["放弃并关闭"].exists)
        XCTAssertTrue(app.navigationBars["新建笔记"].waitForNonExistence(timeout: 5))
    }
}
