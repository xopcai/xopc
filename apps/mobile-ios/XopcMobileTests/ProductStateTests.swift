// swiftlint:disable file_length
import Foundation
import Testing
@testable import XopcMobile

@MainActor
struct ProductStateTests {
    @Test func canonicalWavRemovesRecorderMetadataChunks() {
        let samples = Data(repeating: 0, count: 32000)
        var recorderWav = Data("RIFF".utf8)
        recorderWav.appendUInt32LEForTest(UInt32(48 + samples.count))
        recorderWav.append(Data("WAVEJUNK".utf8))
        recorderWav.appendUInt32LEForTest(4)
        recorderWav.append(Data(repeating: 0, count: 4))
        recorderWav.append(Data("fmt ".utf8))
        recorderWav.appendUInt32LEForTest(16)
        recorderWav.appendUInt16LEForTest(1)
        recorderWav.appendUInt16LEForTest(1)
        recorderWav.appendUInt32LEForTest(16000)
        recorderWav.appendUInt32LEForTest(32000)
        recorderWav.appendUInt16LEForTest(2)
        recorderWav.appendUInt16LEForTest(16)
        recorderWav.append(Data("data".utf8))
        recorderWav.appendUInt32LEForTest(UInt32(samples.count))
        recorderWav.append(samples)

        let normalized = CanonicalWav.normalizedPCM16Mono(recorderWav)

        #expect(normalized?.count == 44 + samples.count)
        #expect(normalized?.subdata(in: 0 ..< 4) == Data("RIFF".utf8))
        #expect(normalized?.subdata(in: 36 ..< 40) == Data("data".utf8))
    }

    @Test func gatewayProbeDistinguishesHighLatencyWithoutBlockingReachableConnection() {
        let checkedAt = Date(timeIntervalSince1970: 1_791_100_800)
        let fast = GatewayProbeState.reachable(milliseconds: 142, checkedAt: checkedAt)
        let slow = GatewayProbeState.reachable(milliseconds: 2314, checkedAt: checkedAt)

        #expect(fast == .online(milliseconds: 142, checkedAt: checkedAt))
        #expect(slow == .warning(milliseconds: 2314, checkedAt: checkedAt))
        #expect(slow.isOnline)
        #expect(slow.checkedAt == checkedAt)
    }

    @Test func automationRunDetailDecodesLiveStateAndTimeline() throws {
        let payload = Data("""
        {"run":{"id":"run-1","automationId":"automation-1","automationName":"Sweep","status":"running",
          "createdAtMs":1000,"conversationId":"conversation-1"}}
        """.utf8)
        let detail = try JSONDecoder().decode(AutomationRunDetailEnvelope.self, from: payload)
        #expect(detail.run.isActive)
        #expect(!detail.run.canRerun)
        #expect(detail.run.conversationId == "conversation-1")

        let events = try JSONDecoder().decode(AutomationRunEventsEnvelope.self, from: Data("""
        {"events":[{"id":"event-1","runId":"run-1","automationId":"automation-1",
          "type":"run.started","message":"Automation run started","createdAtMs":1001}]}
        """.utf8))
        #expect(events.events.map(\.message) == ["Automation run started"])

        let failed = try JSONDecoder().decode(AutomationRunDetailEnvelope.self, from: Data("""
        {"run":{"id":"run-2","automationId":"automation-1","automationName":"Sweep",
          "status":"failed","createdAtMs":1000}}
        """.utf8))
        #expect(!failed.run.isActive)
        #expect(failed.run.canRerun)
    }

    @Test func memoryMaintenanceSummaryTurnsCompactJSONIntoMetrics() throws {
        let summary = try #require(MemoryMaintenanceSummary("""
        Memory maintenance completed: {"scanned":2,"stale":0,"needsReview":1,"archived":3}
        """))
        #expect(summary.metrics.map(\.key) == ["scanned", "stale", "needsReview", "archived"])
        #expect(summary.metrics.map(\.count) == [2, 0, 1, 3])
        #expect(MemoryMaintenanceSummary("Memory maintenance completed: {bad json}") == nil)
        #expect(MemoryMaintenanceSummary("A regular assistant response") == nil)
    }

    @Test func automationEventCopyLocalizesKnownMessagesAndPreservesUnknownDetails() {
        #expect(AutomationRunEventCopy.display("Running system action", locale: Locale(identifier: "zh-Hans")) == "正在执行系统操作")
        #expect(AutomationRunEventCopy.display("Running system action", locale: Locale(identifier: "en")) == "Running system action")
        #expect(AutomationRunEventCopy.display("Event automation.schedule.due queued automation", locale: Locale(identifier: "zh-Hans")) == "事件触发，已加入队列")
        #expect(AutomationRunEventCopy.display("Unknown server detail", locale: Locale(identifier: "zh-Hans")) == "Unknown server detail")
    }

    @Test func automationErrorCopyLocalizesKnownCodesAndPreservesUnknownDetails() {
        #expect(AutomationRunErrorCopy.display("not_found", locale: Locale(identifier: "zh-Hans")) == "自动化目标不存在或已被移除。")
        #expect(AutomationRunErrorCopy.display("NOT_FOUND", locale: Locale(identifier: "en")) == "The automation target does not exist or has been removed.")
        #expect(AutomationRunErrorCopy.display("Backend diagnostic", locale: Locale(identifier: "zh-Hans")) == "Backend diagnostic")
    }

    @Test func automationPreviewSanitizerStripsInternalContextAndMarkdownChrome() throws {
        let withXmlBlock = """
        <page_automation_context>{"pageId":"p-1","mode":"auto"}</page_automation_context>

        # 每日新闻简报
        自动搜集过去 24 小时 AI Agent 重要更新。
        """
        #expect(AutomationPreviewSanitizer.sanitize(withXmlBlock) == "每日新闻简报 自动搜集过去 24 小时 AI Agent 重要更新。")

        let withUnclosedTag = "<page_automation_context>   ```markdown\n## Weekly Review\nCheck PRs\n```"
        #expect(AutomationPreviewSanitizer.sanitize(withUnclosedTag) == "Weekly Review Check PRs")
        #expect(!AutomationPreviewSanitizer.sanitize(withUnclosedTag).contains("_context"))

        let payload = Data("""
        {"automation":{
          "id":"auto-1","name":"Daily News","description":"<page_automation_context>hidden</page_automation_context>",
          "enabled":true,"trigger":{"kind":"schedule","schedule":{"kind":"cron","expr":"0 9 * * 1"}},
          "action":{"kind":"agent","instruction":"## 汇总本周进展\\n整理 PR 与风险。"},
          "projectId":"proj-1","delivery":{"notificationPolicy":"attention"},
          "state":{"nextRunAtMs":1700000000000,"runningRunId":"run-live","lastError":"timeout"},
          "createdAtMs":1000,"updatedAtMs":2000
        }}
        """.utf8)
        let decoded = try JSONDecoder().decode(AutomationDetailEnvelope.self, from: payload).automation
        #expect(decoded.projectId == "proj-1")
        #expect(decoded.delivery?.notificationPolicy == "attention")
        #expect(decoded.state?.runningRunId == "run-live")
        #expect(decoded.state?.lastError == "timeout")
        #expect(AutomationPreviewSanitizer.preview(for: decoded) == "汇总本周进展 整理 PR 与风险。")
    }

    @Test func automationFrequencyCategoryAndFooterScheduleFormatConciseLabels() throws {
        func makeAutomation(scheduleJSON: String, enabled: Bool = true, nextRunAtMs: Int64? = nil) throws -> AutomationRecord {
            let nextField = nextRunAtMs.map { "\"nextRunAtMs\":\($0)" } ?? ""
            let payload = Data("""
            {"automation":{
              "id":"a-1","name":"Task","enabled":\(enabled),
              "trigger":{"kind":"schedule","schedule":\(scheduleJSON)},
              "action":{"kind":"agent","instruction":"Do work"},
              "state":{\(nextField)},
              "createdAtMs":1000,"updatedAtMs":2000
            }}
            """.utf8)
            return try JSONDecoder().decode(AutomationDetailEnvelope.self, from: payload).automation
        }

        let zhLocale = Locale(identifier: "zh-Hans")
        let enLocale = Locale(identifier: "en")

        let daily = try makeAutomation(scheduleJSON: #"{"kind":"cron","expr":"30 8 * * *"}"#)
        #expect(automationFrequencyCategory(daily, locale: zhLocale) == "每天")
        #expect(automationFrequencyCategory(daily, locale: enLocale) == "Daily")
        #expect(automationFooterSchedule(daily, locale: zhLocale) == "每天 · 08:30")

        let weekly = try makeAutomation(scheduleJSON: #"{"kind":"cron","expr":"0 9 * * 1"}"#)
        #expect(automationFrequencyCategory(weekly, locale: zhLocale) == "每星期")
        #expect(automationFrequencyCategory(weekly, locale: enLocale) == "Weekly")
        #expect(automationFooterSchedule(weekly, locale: zhLocale).contains("09:00"))

        let weekdays = try makeAutomation(scheduleJSON: #"{"kind":"cron","expr":"0 9 * * 1-5"}"#)
        #expect(automationFrequencyCategory(weekdays, locale: zhLocale) == "工作日")
        #expect(automationFrequencyCategory(weekdays, locale: enLocale) == "Weekdays")

        let monthly = try makeAutomation(scheduleJSON: #"{"kind":"cron","expr":"0 10 15 * *"}"#)
        #expect(automationFrequencyCategory(monthly, locale: zhLocale) == "每月")
        #expect(automationFrequencyCategory(monthly, locale: enLocale) == "Monthly")

        let once = try makeAutomation(scheduleJSON: #"{"kind":"once","at":"2027-01-02T09:00:00Z"}"#)
        #expect(automationFrequencyCategory(once, locale: zhLocale) == "仅一次")
        #expect(automationFrequencyCategory(once, locale: enLocale) == "Once")

        let hourly = try makeAutomation(scheduleJSON: #"{"kind":"every","everyMs":3600000}"#, nextRunAtMs: 1_704_092_580_000)
        #expect(automationFrequencyCategory(hourly, locale: zhLocale) == "自定义")
        #expect(automationFooterSchedule(hourly, locale: zhLocale).hasPrefix("每 60 分钟 · "))
    }

    @Test func automationRunDecodesOptionalExecutionFieldsAndConfigurationEnvelope() throws {
        let runPayload = Data("""
        {"run":{"id":"run-9","automationId":"auto-1","automationName":"Daily","status":"running",
          "createdAtMs":1000,"manual":true,"currentPhase":"executing","attemptNumber":2}}
        """.utf8)
        let run = try JSONDecoder().decode(AutomationRunDetailEnvelope.self, from: runPayload).run
        #expect(run.manual == true)
        #expect(run.currentPhase == "executing")
        #expect(run.attemptNumber == 2)

        let configPayload = Data("""
        {"automation":null,"deleted":true}
        """.utf8)
        let config = try JSONDecoder().decode(AutomationConfigurationEnvelope.self, from: configPayload)
        #expect(config.automation == nil)
        #expect(config.deleted)
    }

    @Test func renamingGatewayKeepsItsIdentityAndAddress() throws {
        let suite = "xopc-gateway-rename-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let profile = try GatewayProfile(
            id: "gateway-1",
            name: "Old Name",
            baseURL: #require(URL(string: "https://gateway.example.test"))
        )
        try defaults.set(JSONEncoder().encode([profile]), forKey: "gateway.profiles")
        let store = GatewayConfigurationStore(defaults: defaults)

        try store.renameProfile(id: profile.id, name: "New Name")

        let renamed = try #require(store.loadProfiles().first)
        #expect(renamed.id == profile.id)
        #expect(renamed.name == "New Name")
        #expect(renamed.baseURL == profile.baseURL)
    }

    @Test func removingLastGatewayDoesNotRecreateLegacyProfile() throws {
        let suite = "xopc-gateway-remove-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let url = try #require(URL(string: "https://gateway.example.test"))
        let profile = GatewayProfile(id: "gateway-remove-test", name: "Gateway", baseURL: url)
        try defaults.set(JSONEncoder().encode([profile]), forKey: "gateway.profiles")
        defaults.set(profile.id, forKey: "gateway.activeProfile")
        defaults.set(url.absoluteString, forKey: "gateway.baseURL")
        let store = GatewayConfigurationStore(defaults: defaults, tokenStore: MemoryGatewayTokenStore())

        try store.removeProfile(id: profile.id)

        #expect(store.loadProfiles().isEmpty)
        #expect(store.activeProfileID() == nil)
        #expect(store.load().baseURL.absoluteString == "http://127.0.0.1:18790")
    }

    @Test func changingPairedRouteKeepsGatewayProfileIdentity() throws {
        let suite = "xopc-gateway-route-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = GatewayConfigurationStore(defaults: defaults, tokenStore: MemoryGatewayTokenStore())
        let original = try store.saveProfile(
            name: "Work Gateway",
            configuration: GatewayConfiguration(baseURL: #require(URL(string: "https://first.example.test")), token: "first")
        )
        _ = try store.activateProfile(id: original.id)

        let updated = try store.updateProfile(
            id: original.id, name: original.name,
            configuration: GatewayConfiguration(baseURL: #require(URL(string: "https://second.example.test")), token: "second")
        )

        #expect(store.loadProfiles().count == 1)
        #expect(updated.id == original.id)
        #expect(store.load().baseURL == updated.baseURL)
        #expect(store.load().token == "second")
    }
}

extension ProductStateTests {
    @Test func automationConversationScopeOmitsNilAndBlankFields() throws {
        let emptyData = try JSONEncoder().encode(AutomationConversationScopePayload())
        #expect(String(bytes: emptyData, encoding: .utf8) == "{}")

        let blankData = try JSONEncoder().encode(
            AutomationConversationScopePayload(automationId: "  ", runId: "", projectId: nil)
        )
        #expect(String(bytes: blankData, encoding: .utf8) == "{}")

        let withTaskData = try JSONEncoder().encode(
            AutomationConversationScopePayload(automationId: "auto-1", runId: nil, projectId: nil)
        )
        let withTaskObj = try #require(JSONSerialization.jsonObject(with: withTaskData) as? [String: Any])
        #expect(Set(withTaskObj.keys) == ["automationId"])
        #expect(withTaskObj["automationId"] as? String == "auto-1")

        let withRunData = try JSONEncoder().encode(
            AutomationConversationScopePayload(automationId: "auto-1", runId: "run-9", projectId: nil)
        )
        let withRunObj = try #require(JSONSerialization.jsonObject(with: withRunData) as? [String: Any])
        #expect(Set(withRunObj.keys) == ["automationId", "runId"])
        #expect(withRunObj["runId"] as? String == "run-9")
    }

    // swiftlint:disable:next function_body_length
    @Test func automationSupportsConfigurationChatMatchesBackendPolicy() throws {
        func decodeAutomation(_ json: String) throws -> AutomationRecord {
            try JSONDecoder().decode(AutomationDetailEnvelope.self, from: Data(json.utf8)).automation
        }

        let userTask = try decodeAutomation("""
        {"automation":{"id":"u-1","name":"User","enabled":true,
          "trigger":{"kind":"schedule","schedule":{"kind":"cron","expr":"0 9 * * *"}},
          "action":{"kind":"agent","instruction":"Summarize"},
          "createdAtMs":1000,"updatedAtMs":2000}}
        """)
        #expect(userTask.supportsConfigurationChat)
        #expect(!userTask.isSystemManaged)

        let observationTask = try decodeAutomation("""
        {"automation":{"id":"o-1","name":"Observe","enabled":true,
          "trigger":{"kind":"schedule","schedule":{"kind":"every","everyMs":3600000}},
          "action":{"kind":"agent","instruction":"Check"},
          "management":{"owner":"observation","editable":["enabled"],"runnable":true,"deletable":true},
          "createdAtMs":1000,"updatedAtMs":2000}}
        """)
        #expect(!observationTask.supportsConfigurationChat)
        #expect(!observationTask.isSystemManaged)

        let systemTask = try decodeAutomation("""
        {"automation":{"id":"s-1","name":"Sweep","enabled":true,
          "trigger":{"kind":"schedule","schedule":{"kind":"cron","expr":"0 3 * * *"}},
          "action":{"kind":"system"},
          "management":{"owner":"system","editable":["enabled"],"runnable":true,"deletable":false},
          "createdAtMs":1000,"updatedAtMs":2000}}
        """)
        #expect(!systemTask.supportsConfigurationChat)
        #expect(systemTask.isSystemManaged)

        let proactivityTask = try decodeAutomation("""
        {"automation":{"id":"system-proactive-pulse","name":"Proactive pulse digest flush","enabled":true,
          "trigger":{"kind":"schedule","schedule":{"kind":"interval","everyMs":14400000}},
          "action":{"kind":"system","capability":"proactive.pulse.flush"},
          "management":{"owner":"proactivity","editable":["enabled","trigger"],"runnable":true,"deletable":false},
          "createdAtMs":1000,"updatedAtMs":2000}}
        """)
        #expect(proactivityTask.isSystemManaged)
        #expect([userTask, observationTask, systemTask, proactivityTask].visibleUserAutomations.map(\.id) == ["u-1", "o-1"])

        let zhLocale = Locale(identifier: "zh-Hans")
        let enLocale = Locale(identifier: "en")
        #expect(automationStatusLabel(userTask, locale: zhLocale) == "已启用")
        #expect(automationStatusLabel(userTask, locale: enLocale) == "Enabled")

        let completedOnce = try decodeAutomation("""
        {"automation":{"id":"once-1","name":"One-shot","enabled":false,
          "trigger":{"kind":"schedule","schedule":{"kind":"once","at":"2026-12-23T02:38:00Z"}},
          "action":{"kind":"agent","instruction":"Ship"},
          "state":{"lastRunStatus":"succeeded","lastRunAtMs":1797993540000},
          "createdAtMs":1000,"updatedAtMs":2000}}
        """)
        #expect(completedOnce.isCompletedOneTimeTask)
        #expect(automationStatusLabel(completedOnce, locale: zhLocale) == "已完成")
        #expect(automationStatusLabel(completedOnce, locale: enLocale) == "Completed")

        let pausedOnce = try decodeAutomation("""
        {"automation":{"id":"once-2","name":"Paused one-shot","enabled":false,
          "trigger":{"kind":"schedule","schedule":{"kind":"once","at":"2026-12-23T02:38:00Z"}},
          "action":{"kind":"agent","instruction":"Ship"},
          "state":{},
          "createdAtMs":1000,"updatedAtMs":2000}}
        """)
        #expect(!pausedOnce.isCompletedOneTimeTask)
        #expect(automationStatusLabel(pausedOnce, locale: zhLocale) == "已暂停")
        #expect(automationStatusLabel(pausedOnce, locale: enLocale) == "Paused")

        let rerunningAfterFailure = try decodeAutomation("""
        {"automation":{"id":"rerun-1","name":"Retry brief","enabled":true,
          "trigger":{"kind":"schedule","schedule":{"kind":"cron","expr":"0 9 * * *"}},
          "action":{"kind":"agent","instruction":"Summarize"},
          "state":{"lastRunStatus":"failed","runningRunId":"run-live"},
          "createdAtMs":1000,"updatedAtMs":2000}}
        """)
        #expect(automationStatusLabel(rerunningAfterFailure, locale: zhLocale) == "执行中")
        #expect(automationStatusLabel(rerunningAfterFailure, locale: enLocale) == "Running")
    }

    @Test func automationTimelineEntryMergesChronologicallyWithStableTieBreaking() throws {
        func makeMessage(id: String, role: String = "user", text: String = "hi", timestampMs: Int64?) -> TimelineMessage {
            TimelineMessage(id: id, role: role, text: text, isPending: false, timestampMs: timestampMs)
        }

        func makeRun(id: String, createdAtMs: Int64, startedAtMs: Int64? = nil) throws -> AutomationRunRecord {
            let started = startedAtMs.map { ",\"startedAtMs\":\($0)" } ?? ""
            let payload = Data("""
            {"run":{"id":"\(id)","automationId":"auto-1","automationName":"Daily","status":"succeeded",
              "createdAtMs":\(createdAtMs)\(started)}}
            """.utf8)
            return try JSONDecoder().decode(AutomationRunDetailEnvelope.self, from: payload).run
        }

        // Backend returns runs newest-first.
        let runNewest = try makeRun(id: "run-3", createdAtMs: 5000, startedAtMs: 5000)
        let runTieLater = try makeRun(id: "run-2b", createdAtMs: 3005, startedAtMs: 3000)
        let runTieEarlier = try makeRun(id: "run-2a", createdAtMs: 3000, startedAtMs: 3000)
        let runOldest = try makeRun(id: "run-1", createdAtMs: 1000, startedAtMs: 1000)

        let messages = VisibleTimeline([
            makeMessage(id: "m1", text: "created", timestampMs: 500),
            makeMessage(id: "m2", text: "mid-untimestamped", timestampMs: nil),
            makeMessage(id: "m3", text: "same-ts-as-run-2", timestampMs: 3000),
            makeMessage(id: "m4", text: "after-run-2", timestampMs: 4000),
            makeMessage(id: "m5", text: "optimistic-send", timestampMs: nil),
            makeMessage(id: "m6", role: "assistant", text: "streaming-reply", timestampMs: nil)
        ])

        let merged = AutomationTimelineEntry.merge(
            visibleMessages: messages,
            runs: [runNewest, runTieLater, runTieEarlier, runOldest]
        )

        #expect(merged.map(\.id) == [
            "msg-m1",
            "msg-m2",
            "run-run-1",
            "run-run-2a",
            "run-run-2b",
            "msg-m3",
            "msg-m4",
            "run-run-3",
            "msg-m5",
            "msg-m6"
        ])
    }

    @Test func nonGatewayAuth401CodesAreRecognizedWithoutInvalidatingSession() throws {
        let client = try GatewayClient(configuration: GatewayConfiguration(
            baseURL: #require(URL(string: "https://gateway.example.com")),
            token: "tok"
        ))
        #expect(client.isNonGatewayAuth401(data: Data(#"{"ok":false,"error":{"code":"hosted_share_auth_required","message":"Connect"}}"#.utf8)))
        #expect(client.isNonGatewayAuth401(data: Data(#"{"ok":false,"error":{"code":"SHARE_AUTH_REQUIRED"}}"#.utf8)))
        #expect(client.isNonGatewayAuth401(data: Data(#"{"ok":false,"error":{"code":"INVALID_ENDPOINT"}}"#.utf8)))
        #expect(!client.isNonGatewayAuth401(data: Data(#"{"ok":false,"error":{"code":"token_expired"}}"#.utf8)))
        #expect(!client.isNonGatewayAuth401(data: Data(#"{"error":"Unauthorized"}"#.utf8)))
    }

    // swiftlint:disable:next function_body_length
    @Test func shareListTreatsHostedAuthRequiredAsDisconnectedAndRoutesLocalMutations() async throws {
        let sessionConfig = URLSessionConfiguration.ephemeral
        sessionConfig.protocolClasses = [ShareCenterMockURLProtocol.self]
        let session = URLSession(configuration: sessionConfig)
        let client = try GatewayClient(
            configuration: GatewayConfiguration(
                baseURL: #require(URL(string: "https://gateway.example.com")),
                token: "test-token"
            ),
            session: session
        )

        var requests: [String] = []
        ShareCenterMockURLProtocol.handler = { req in
            let entry = "\(req.httpMethod ?? "GET") \(req.url?.path ?? "")"
            requests.append(entry)
            switch entry {
            case "GET /api/hosted-publications":
                let res = HTTPURLResponse(url: req.url!, statusCode: 401, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
                return (res, Data(#"{"ok":false,"error":{"code":"hosted_share_auth_required","message":"Connect XOPC Hosted Share before publishing"}}"#.utf8))
            case "GET /api/shares":
                let res = HTTPURLResponse(url: req.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
                return (res, Data(#"""
                {
                  "ok": true,
                  "payload": {
                    "shares": [
                      {
                        "id": "local-1",
                        "kind": "file",
                        "fileName": "report.pdf",
                        "shareUrl": "http://192.168.1.5:18790/s/1",
                        "createdAt": "2026-09-22T00:00:00Z",
                        "expiresAt": "2099-01-01T00:00:00Z",
                        "revoked": false,
                        "expired": false
                      }
                    ]
                  }
                }
                """#.utf8))
            case "PATCH /api/shares/local-1", "DELETE /api/shares/local-1",
                 "POST /api/hosted-publications/pub-1/renew", "DELETE /api/hosted-publications/pub-1":
                let res = HTTPURLResponse(url: req.url!, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
                return (res, Data(#"{"ok":true}"#.utf8))
            default:
                let res = HTTPURLResponse(url: req.url!, statusCode: 404, httpVersion: nil, headerFields: nil)!
                return (res, Data())
            }
        }
        defer { ShareCenterMockURLProtocol.handler = nil }

        let result = try await client.fetchShareList()
        #expect(!result.hostedConnected)
        #expect(result.shares.count == 1)
        #expect(result.shares[0].id == "local-1")
        #expect(!result.shares[0].isHosted)

        let hosted = MobileShare(
            id: "pub-1",
            fileName: "Note",
            shareUrl: "https://share.xopc.ai/s/1",
            kind: "note",
            createdAt: nil,
            expiresAt: "2099-01-01T00:00:00Z",
            revoked: false,
            expired: false,
            isHosted: true
        )
        try await client.extendShare(result.shares[0], days: 3)
        try await client.revokeShare(result.shares[0])
        try await client.extendShare(hosted, days: 1)
        try await client.revokeShare(hosted)

        #expect(requests == [
            "GET /api/hosted-publications",
            "GET /api/shares",
            "PATCH /api/shares/local-1",
            "DELETE /api/shares/local-1",
            "POST /api/hosted-publications/pub-1/renew",
            "DELETE /api/hosted-publications/pub-1"
        ])

        requests.removeAll()
        let cloudClient = try GatewayClient(
            configuration: GatewayConfiguration(
                baseURL: #require(URL(string: "https://cloud.xopc.ai")),
                token: "cloud-token",
                kind: .cloud
            ),
            session: session
        )
        let cloudResult = try await cloudClient.fetchShareList()
        #expect(!cloudResult.hostedConnected)
        #expect(cloudResult.shares.isEmpty)
        #expect(requests == ["GET /api/hosted-publications"])
    }
}

private final class ShareCenterMockURLProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var handler: ((URLRequest) throws -> (HTTPURLResponse, Data))?

    override static func canInit(with _: URLRequest) -> Bool {
        true
    }

    override static func canonicalRequest(for request: URLRequest) -> URLRequest {
        request
    }

    override func startLoading() {
        guard let handler = Self.handler else {
            client?.urlProtocol(self, didFailWithError: URLError(.badServerResponse))
            return
        }
        do {
            let (response, data) = try handler(request)
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch {
            client?.urlProtocol(self, didFailWithError: error)
        }
    }

    override func stopLoading() {}
}

private extension Data {
    mutating func appendUInt16LEForTest(_ value: UInt16) {
        append(UInt8(value & 0xFF))
        append(UInt8(value >> 8))
    }

    mutating func appendUInt32LEForTest(_ value: UInt32) {
        append(UInt8(value & 0xFF))
        append(UInt8(value >> 8 & 0xFF))
        append(UInt8(value >> 16 & 0xFF))
        append(UInt8(value >> 24))
    }
}

@MainActor
private final class MemoryGatewayTokenStore: GatewayTokenStoring {
    private var values: [String: String] = [:]

    func load(account: String) -> String? {
        values[account]
    }

    func save(_ token: String, account: String) {
        if token.isEmpty {
            values.removeValue(forKey: account)
        } else {
            values[account] = token
        }
    }
}
