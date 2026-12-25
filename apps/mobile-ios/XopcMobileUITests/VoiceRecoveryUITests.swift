import XCTest

@MainActor
final class VoiceRecoveryUITests: XCTestCase {
    private var app: XCUIApplication!
    private var gatewayToken = ""
    private var baselineIDs: Set<String> = []
    private var createdNoteID: String?
    private var startedAtMs: Int64 = 0

    override func setUp() async throws {
        continueAfterFailure = false
        guard let token = ProcessInfo.processInfo.environment["XOPC_E2E_GATEWAY_TOKEN"], !token.isEmpty else {
            throw XCTSkip("A Gateway token is required for note recording verification")
        }
        gatewayToken = token
        baselineIDs = try await Set(listNotes().compactMap { $0["id"] as? String })
        startedAtMs = Int64(Date().timeIntervalSince1970 * 1000)
        app = XCUIApplication()
        app.launchArguments += ["-AppleLanguages", "(zh-Hans)", "-AppleLocale", "zh_CN"]
        app.launchEnvironment["XOPC_UI_TEST_LANGUAGE"] = "chinese"
        app.launchEnvironment["XOPC_UI_TEST_SYNTHETIC_AUDIO"] = "1"
        if let spokenAudio = ProcessInfo.processInfo.environment["XOPC_UI_TEST_SPOKEN_AUDIO_BASE64"] {
            app.launchEnvironment["XOPC_UI_TEST_SPOKEN_AUDIO_BASE64"] = spokenAudio
        }
        app.launchEnvironment["XOPC_E2E_GATEWAY_URL"] = ProcessInfo.processInfo.environment["XOPC_E2E_GATEWAY_PROXY_URL"]
            ?? uiTestGatewayURL
        app.launchEnvironment["XOPC_E2E_GATEWAY_TOKEN"] = token
        app.launch()
        XCTAssertTrue(app.buttons["chat-header-sidebar"].waitForExistence(timeout: 10))
    }

    func testMultiClipNoteRecordingPersistsAcrossRelaunch() async throws {
        app.openHomeDestination("notes")
        app.buttons["notes-create-voice"].tap()
        guard app.buttons["note-recording-toggle-pause"].waitForExistence(timeout: 15) else { return XCTFail("Missing recording toggle-pause control") }
        app.buttons["note-recording-toggle-pause"].tap()
        app.buttons["note-recording-finish"].tap()
        guard app.buttons["note-recording-play-toggle"].waitForExistence(timeout: 20) else { return XCTFail("Missing audio player") }
        XCTAssertTrue(app.buttons["note-recording-open-transcript"].exists)
        XCTAssertTrue(app.otherElements["note-recording-suggestion-strip"].exists)

        let created = try await createdNotes()
        XCTAssertEqual(created.count, 1)
        let note = try XCTUnwrap(created.first)
        let noteID = try XCTUnwrap(note["id"] as? String)
        createdNoteID = noteID

        let recordings = try await recordingsForNote(noteID)
        XCTAssertEqual(recordings.count, 1)
        XCTAssertEqual(recordings.first?["status"] as? String, "ready")
        XCTAssertEqual((recordings.first?["clipIndex"] as? NSNumber)?.intValue, 1)

        // Append a second clip on the same unified note canvas.
        app.buttons["note-detail-record-clip"].tap()
        guard app.buttons["note-recording-finish"].waitForExistence(timeout: 15) else { return XCTFail("Missing recording finish control") }
        app.buttons["note-recording-finish"].tap()
        XCTAssertTrue(app.buttons["note-recording-clip-2"].waitForExistence(timeout: 20))

        let twoClips = try await recordingsForNote(noteID)
        XCTAssertEqual(twoClips.count, 2)

        app.terminate()
        app.launch()
        app.openHomeDestination("notes")
        let savedRow = app.buttons["note-row-\(noteID)"]
        XCTAssertTrue(savedRow.waitForExistence(timeout: 12))
        app.tapVisibleRow(savedRow)
        XCTAssertTrue(app.buttons["note-recording-play-toggle"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["note-recording-clip-2"].exists)
        capture("10-multi-clip-relaunch-result")
    }

    func testSpokenClipReachesReadyTranscript() async throws {
        guard ProcessInfo.processInfo.environment["XOPC_UI_TEST_SPOKEN_AUDIO_BASE64"] != nil else {
            throw XCTSkip("A spoken PCM WAV fixture is required")
        }
        app.openHomeDestination("notes")
        app.buttons["notes-create-voice"].tap()
        guard app.buttons["note-recording-finish"].waitForExistence(timeout: 15) else { return XCTFail("Missing recording finish control") }
        app.buttons["note-recording-finish"].tap()

        guard app.buttons["note-recording-open-transcript"].waitForExistence(timeout: 30) else { return XCTFail("Missing transcript action") }
        let created = try await createdNotes()
        XCTAssertEqual(created.count, 1)
        let noteID = try XCTUnwrap(created.first?["id"] as? String)
        createdNoteID = noteID
        let recordings = try await recordingsForNote(noteID)
        let first = try XCTUnwrap(recordings.first)
        XCTAssertEqual(first["status"] as? String, "ready")
        let transcript = first["transcriptText"] as? String ?? ""
        XCTAssertFalse(transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        capture("voice-spoken-transcription-completed")
    }

    override func tearDown() async throws {
        defer { app = nil }
        guard !gatewayToken.isEmpty else { return }
        let candidates = try await createdNotes()
        if createdNoteID == nil, candidates.count == 1 {
            createdNoteID = candidates.first?["id"] as? String
        }
        guard let id = createdNoteID else { return }
        var request = URLRequest(url: URL(string: "\(uiTestGatewayURL)/api/notes/\(id)")!)
        request.httpMethod = "DELETE"
        request.setValue("Bearer \(gatewayToken)", forHTTPHeaderField: "Authorization")
        let (_, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
    }

    private func createdNotes() async throws -> [[String: Any]] {
        try await listNotes().filter {
            (($0["createdAt"] as? NSNumber)?.int64Value ?? 0) >= startedAtMs &&
                !baselineIDs.contains($0["id"] as? String ?? "")
        }
    }

    private func listNotes() async throws -> [[String: Any]] {
        var request = URLRequest(url: URL(string: "\(uiTestGatewayURL)/api/notes?limit=100")!)
        request.setValue("Bearer \(gatewayToken)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        let page = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        return page["items"] as? [[String: Any]] ?? []
    }

    private func recordingsForNote(_ noteID: String) async throws -> [[String: Any]] {
        var request = URLRequest(url: URL(string: "\(uiTestGatewayURL)/api/notes/\(noteID)/recordings")!)
        request.setValue("Bearer \(gatewayToken)", forHTTPHeaderField: "Authorization")
        let (data, response) = try await URLSession.shared.data(for: request)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        let payload = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        return payload["recordings"] as? [[String: Any]] ?? []
    }

    private func capture(_ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
