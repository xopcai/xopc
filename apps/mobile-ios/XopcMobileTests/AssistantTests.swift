import Foundation
import SwiftUI
import Testing
import UIKit
@testable import XopcMobile

@MainActor
struct AssistantTests {
    @Test func decodesEmptyAndReadyAssistantResponses() throws {
        let decoder = JSONDecoder()
        let empty = try decoder.decode(
            GatewayEnvelope<AssistantRecord>.self,
            from: Data(#"{"ok":true,"payload":null}"#.utf8)
        )
        #expect(empty.isSuccessful)
        #expect(empty.payload == nil)

        let ready = try decoder.decode(
            GatewayEnvelope<AssistantRecord>.self,
            from: Data(#"{"ok":true,"payload":{"agentId":"assistant-000000000001","conversationId":"fixed","state":"ready","displayName":"Ada","appearance":"loopi","errorMessage":null}}"#.utf8)
        )
        #expect(ready.payload?.isReady == true)
        #expect(ready.payload?.conversationId == "fixed")

        let configured = try decoder.decode(
            GatewayEnvelope<AssistantRecord>.self,
            from: Data(#"""
            {"ok":true,"payload":{"agentId":"assistant-000000000001","conversationId":"fixed","state":"ready",
            "displayName":"Ada","appearance":"loopi-care","revision":4,
            "voiceCallPreferences":{"naturalModel":"boson/higgs-realtime","higgsVoice":"chloe"},
            "errorMessage":null}}
            """#.utf8)
        )
        #expect(configured.payload?.voiceCallPreferences?.naturalModel == "boson/higgs-realtime")
        #expect(configured.payload?.voiceCallPreferences?.higgsVoice == "chloe")
        #expect(ready.payload?.voiceCallPreferences == nil)
        #expect(configured.payload?.revision == 4)

        let failure = try decoder.decode(
            GatewayEnvelope<AssistantRecord>.self,
            from: Data(#"{"ok":false,"error":"No compatible model"}"#.utf8)
        )
        #expect(failure.error?.message == "No compatible model")
    }

    @Test func decodesModernVoiceCallPreferencesAndEncodesStrictProfilePatch() throws {
        let decoder = JSONDecoder()
        func decodePayload(preferencesJSON: String) throws -> GatewayEnvelope<AssistantRecord> {
            let json = """
            {"ok":true,"payload":{"agentId":"assistant-000000000001","conversationId":"fixed","state":"ready",\
            "displayName":"Ada","appearance":"loopi","voiceCallPreferences":\(preferencesJSON)}}
            """
            return try decoder.decode(GatewayEnvelope<AssistantRecord>.self, from: Data(json.utf8))
        }

        let emptyPreferences = try decodePayload(preferencesJSON: "{}")
        #expect(emptyPreferences.isSuccessful)
        #expect(emptyPreferences.payload?.isReady == true)
        #expect(emptyPreferences.payload?.voiceCallPreferences?.naturalModel == nil)
        #expect(emptyPreferences.payload?.voiceCallPreferences?.higgsVoice == nil)

        let modernPreferences = try decodePayload(
            preferencesJSON: #"{"naturalModel":"boson/higgs-realtime","higgsVoice":"oliver"}"#
        )
        #expect(modernPreferences.isSuccessful)
        #expect(modernPreferences.payload?.voiceCallPreferences?.naturalModel == "boson/higgs-realtime")
        #expect(modernPreferences.payload?.voiceCallPreferences?.higgsVoice == "oliver")

        let setPatch = AssistantProfileUpdate(
            revision: 5,
            displayName: "Ada",
            appearance: "loopi",
            voiceCallPreferences: AssistantVoiceCallPatch(
                naturalModel: .set("boson/higgs-realtime"),
                higgsVoice: .set("chloe")
            )
        )
        let setJSON = try #require(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(setPatch)) as? [String: Any]
        )
        #expect(setJSON["voicePreference"] == nil)
        let setPrefs = try #require(setJSON["voiceCallPreferences"] as? [String: Any])
        #expect(setPrefs["naturalModel"] as? String == "boson/higgs-realtime")
        #expect(setPrefs["higgsVoice"] as? String == "chloe")
        #expect(setPrefs["openingGreetingEnabled"] == nil)
        #expect(setPrefs["enginePreference"] == nil)

        let clearPatch = AssistantProfileUpdate(
            revision: 6,
            displayName: "Ada",
            appearance: "loopi",
            voiceCallPreferences: AssistantVoiceCallPatch(naturalModel: .clear, higgsVoice: .clear)
        )
        let clearJSON = try #require(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(clearPatch)) as? [String: Any]
        )
        let clearPrefs = try #require(clearJSON["voiceCallPreferences"] as? [String: Any])
        #expect(clearPrefs["naturalModel"] is NSNull)
        #expect(clearPrefs["higgsVoice"] is NSNull)

        let unchangedPatch = AssistantProfileUpdate(
            revision: 7,
            displayName: "Ada",
            appearance: "loopi",
            voiceCallPreferences: AssistantVoiceCallPatch()
        )
        let unchangedJSON = try #require(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(unchangedPatch)) as? [String: Any]
        )
        #expect(unchangedJSON["voiceCallPreferences"] == nil)
        #expect(unchangedJSON["voicePreference"] == nil)
    }

    @Test func decodesBosonVoiceSettingsPayload() throws {
        let envelope = try JSONDecoder().decode(
            GatewayEnvelope<BosonVoiceSettings>.self,
            from: Data(#"""
            {
              "ok": true,
              "payload": {
                "credentialSource": "env",
                "defaultForNatural": true,
                "voice": "chloe",
                "legacyModel": "openai/gpt-realtime",
                "legacyModelLabel": "GPT Realtime",
                "naturalModels": [
                  { "id": "openai/gpt-realtime", "name": "GPT Realtime", "tools": true },
                  { "id": "qwen/qwen-omni", "name": "Qwen Omni", "tools": false }
                ]
              }
            }
            """#.utf8)
        )
        let settings = try #require(envelope.payload)
        #expect(settings.credentialSource == "env")
        #expect(settings.defaultForNatural == true)
        #expect(settings.voice == "chloe")
        #expect(settings.defaultModelID == AssistantVoiceCallPreferences.higgsRealtimeRef)
        #expect(settings.resolvedNaturalModels.count == 2)
        #expect(settings.resolvedNaturalModels[1].tools == false)

        let legacyFallback = try JSONDecoder().decode(
            BosonVoiceSettings.self,
            from: Data(#"""
            {
              "credentialSource": null,
              "defaultForNatural": false,
              "voice": "default",
              "legacyModel": "alibaba/qwen-omni",
              "legacyModelLabel": "Qwen Omni"
            }
            """#.utf8)
        )
        #expect(legacyFallback.defaultModelID == "alibaba/qwen-omni")
        #expect(legacyFallback.resolvedNaturalModels.map(\.id) == ["alibaba/qwen-omni"])
        #expect(legacyFallback.resolvedNaturalModels.first?.name == "Qwen Omni")
    }

    @Test func proactiveSettingsRetainVersionAndDailyLimitsWhenEditingQuietHours() throws {
        let decoded = try JSONDecoder().decode(
            ProactivitySettings.self,
            from: Data(#"{"revision":9,"mode":"balanced","timezone":"Asia/Shanghai","quietStart":22,"quietEnd":8,"dailyMessages":4,"dailyModelCalls":20}"#.utf8)
        )
        var edited = decoded
        edited.quietStart = 0
        edited.timezone = "UTC"
        let body = try JSONSerialization.jsonObject(with: JSONEncoder().encode(edited)) as? [String: Any]
        #expect(body?["revision"] as? Int == 9)
        #expect(body?["dailyMessages"] as? Int == 4)
        #expect(body?["dailyModelCalls"] as? Int == 20)
        #expect(body?["quietStart"] as? Int == 0)
        #expect(body?["timezone"] as? String == "UTC")
    }

    @Test func decodesUnreadSummary() throws {
        let summaryData = Data(#"""
        {
          "ok": true,
          "payload": {
            "assistant": { "conversationId": "ada-1", "transcriptId": "tr-ada", "lastSeq": 10, "unreadCount": 2, "hasActiveRun": false },
            "conversations": {
              "totalUnreadCount": 3,
              "unreadConversationCount": 2,
              "activeRunCount": 1,
              "byConversation": [
                { "conversationId": "c-1", "transcriptId": "tr-1", "lastSeq": 8, "unreadCount": 2, "hasActiveRun": false },
                { "conversationId": "c-2", "transcriptId": "tr-2", "lastSeq": 4, "unreadCount": 1, "hasActiveRun": true }
              ]
            }
          }
        }
        """#.utf8)
        let envelope = try JSONDecoder().decode(GatewayEnvelope<ConversationUnreadSummary>.self, from: summaryData)
        #expect(envelope.isSuccessful)
        #expect(envelope.payload?.assistant?.unreadCount == 2)
        #expect(envelope.payload?.conversations.totalUnreadCount == 3)
        #expect(envelope.payload?.conversations.activeRunCount == 1)
    }

    @Test func appliesRealtimeUnreadEvents() throws {
        let frameData = Data(#"""
        {
          "kind": "realtime.event",
          "payload": {
            "topic": "sessions",
            "seq": 5,
            "event": "session.unread.updated",
            "data": {
              "conversationId": "c-9",
              "domain": "conversations",
              "transcriptId": "tr-9",
              "lastSeq": 14,
              "unreadCount": 1,
              "totalDomainUnread": 4,
              "unreadConversationCount": 3,
              "preview": { "title": "Launch", "text": "Build succeeded" },
              "reason": "assistant_reply"
            }
          }
        }
        """#.utf8)
        let frame = try JSONDecoder().decode(RealtimeServerFrame.self, from: frameData)
        let event = try #require(frame.runEvent)
        #expect(event.sessionUnread?.domain == "conversations")
        #expect(event.sessionUnread?.totalDomainUnread == 4)

        let state = ConversationUnreadState()
        let config = GatewayConfiguration.local
        state.applyRealtimeEvent(
            event,
            using: config,
            assistantConversationID: "ada-1"
        )
        #expect(state.conversationsTotal(using: config) == 4)
        #expect(state.itemsByConversation(using: config)["c-9"]?.unreadCount == 1)
    }

    @Test func clearsRowUnreadImmediatelyAfterBulkMarkAllReadEvent() throws {
        let state = ConversationUnreadState()
        let config = GatewayConfiguration.local
        #expect(state.hasSummary(using: config) == false)
        #expect(ConversationRowPresentation.resolvedUnreadCount(live: nil, fallback: 5, hasUnreadSummary: false) == 5)
        #expect(ConversationRowPresentation.resolvedHasActiveRun(live: nil, fallback: true, hasUnreadSummary: false) == true)

        let incomingEvent = try #require(try JSONDecoder().decode(RealtimeServerFrame.self, from: Self.incomingData).runEvent)
        state.applyRealtimeEvent(incomingEvent, using: config, assistantConversationID: nil)
        #expect(state.conversationsTotal(using: config) == 3)

        let bulkReadEvent = try #require(try JSONDecoder().decode(RealtimeServerFrame.self, from: Self.bulkReadData).runEvent)
        state.applyRealtimeEvent(bulkReadEvent, using: config, assistantConversationID: nil)

        #expect(state.conversationsTotal(using: config) == 0)
        #expect(state.hasSummary(using: config) == true)
        #expect(state.itemsByConversation(using: config)["c-10"] == nil)
        #expect(ConversationRowPresentation.resolvedUnreadCount(
            live: state.itemsByConversation(using: config)["c-10"],
            fallback: 3,
            hasUnreadSummary: state.hasSummary(using: config)
        ) == 0)
        #expect(ConversationRowPresentation.resolvedHasActiveRun(
            live: state.itemsByConversation(using: config)["c-10"],
            fallback: true,
            hasUnreadSummary: state.hasSummary(using: config)
        ) == false)

        // Single-conversation cross-device marked_read clears the row immediately without bumping listRevision.
        let revisionBeforeRead = state.listRevision
        let singleReadEvent = try #require(try JSONDecoder().decode(RealtimeServerFrame.self, from: Self.singleReadData).runEvent)
        state.applyRealtimeEvent(singleReadEvent, using: config, assistantConversationID: nil)
        #expect(state.listRevision == revisionBeforeRead)
    }

    @Test func filtersWorkingTasksAndAdvancesCarouselSlides() throws {
        let items = try JSONDecoder().decode([AssistantOverviewWork].self, from: Data(#"""
        [
          {"id":"t-run","title":"Compare Android foldables","phase":"active","operationalState":"running","updatedAt":1,"presentation":{"status":"running"}},
          {"id":"t-queue","title":"Draft summary","phase":"active","operationalState":"queued","updatedAt":2,"presentation":{"status":"queued"}},
          {"id":"t-attn","title":"Approve plan","phase":"active","operationalState":"running","updatedAt":3,"attention":{"kind":"approval"},"presentation":{"status":"needsUser"}},
          {"id":"t-done","title":"Done task","phase":"closed","operationalState":"completed","updatedAt":4,"presentation":{"status":"completed"}}
        ]
        """#.utf8))

        let working = AssistantChatActivityPresentation.workingItems(from: items)
        #expect(working.map(\.id) == ["t-run", "t-queue"])
        #expect(AssistantChatActivityPresentation.attentionCount(from: items) == 1)
        #expect(AssistantChatActivityPresentation.resolvedSlideID(currentID: "", items: working) == "t-run")
        #expect(AssistantChatActivityPresentation.resolvedSlideID(currentID: "t-queue", items: working) == "t-queue")
        #expect(AssistantChatActivityPresentation.nextSlideID(after: "t-run", items: working) == "t-queue")
        #expect(AssistantChatActivityPresentation.nextSlideID(after: "t-queue", items: working) == "t-run")
    }
}

extension AssistantTests {
    @Test func assistantNamePillAdaptsToShortNamesAndCapsAtMaxWidth() throws {
        let config = try GatewayConfiguration(baseURL: #require(URL(string: "http://127.0.0.1:18791")), token: "")
        func measuredWidth(for name: String) -> CGFloat {
            let view = AssistantChatActivityBar(
                configuration: config, conversationID: "", displayName: name,
                isActive: false, refreshToken: 0, onOpenAttention: {}, onOpenTask: { _ in }
            )
            let host = UIHostingController(rootView: view)
            return host.sizeThatFits(in: CGSize(width: 393, height: 120)).width
        }

        let shortWidth = measuredWidth(for: "Ada")
        let longWidth = measuredWidth(for: "A Very Long Assistant Display Name That Exceeds Maximum Pill Width")
        #expect(shortWidth > 30 && shortWidth < 120)
        #expect(longWidth <= AssistantChatActivityPresentation.namePillMaxWidth + 0.5)
        #expect(longWidth > shortWidth)
    }

    @Test func composerReplyPreviewBarStaysCompactVertically() throws {
        let config = try GatewayConfiguration(baseURL: #require(URL(string: "http://127.0.0.1:18791")), token: "")
        func measuredHeight(replyTo: ComposerReplyDraft?) -> CGFloat {
            let view = AssistantComposer(
                configuration: config,
                rootChat: true,
                draft: .constant(""),
                attachments: .constant([]),
                references: .constant([]),
                replyTo: .constant(replyTo),
                showingPhotoPicker: .constant(false),
                showingFilePicker: .constant(false),
                showingCameraPicker: .constant(false),
                voiceMode: .constant(false),
                showingReferencePicker: .constant(false),
                referenceKind: .constant(.note),
                isActionPanelExpanded: .constant(false),
                attachmentError: .constant(nil),
                onSwitchAgent: nil,
                onInputFocusChanged: { _ in },
                onSend: {},
                onStop: {},
                onVoiceStart: {},
                onVoiceAttachment: { _ in },
                isComposerFocused: FocusState<Bool>().projectedValue
            )
            let host = UIHostingController(rootView: view)
            return host.sizeThatFits(in: CGSize(width: 393, height: 500)).height
        }

        let baseHeight = measuredHeight(replyTo: nil)
        let replyHeight = measuredHeight(replyTo: ComposerReplyDraft(
            messageId: "m-1", role: "assistant", authorName: "Ada",
            preview: "你是想问 xopc 能不能免费用，还是想给某件事找个免费方案？", mediaSummary: nil
        ))
        let delta = replyHeight - baseHeight
        #expect(delta > 36 && delta < 76)
    }

    @Test func noteRichCanvasStartsNearTopWithoutExcessGap() throws {
        let config = try GatewayConfiguration(baseURL: #require(URL(string: "http://127.0.0.1:18791")), token: "")
        let view = NavigationStack {
            NoteDetailView(
                configuration: config,
                noteID: nil,
                onOpenConversation: { _, _, _ in },
                startsEditing: true
            )
        }
        let host = UIHostingController(rootView: view)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
        window.rootViewController = host
        window.makeKeyAndVisible()
        host.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.05))

        func findFirstTextInput(in root: UIView) -> UIView? {
            if root is UITextView || root is UITextField {
                return root
            }
            for subview in root.subviews {
                if let match = findFirstTextInput(in: subview) {
                    return match
                }
            }
            return nil
        }

        let input = findFirstTextInput(in: host.view)
        #expect(input != nil)
        if let input {
            let minY = input.convert(input.bounds, to: window).minY
            #expect(minY < 160, "Title input should sit cleanly near the top below the nav bar, got minY=\(minY)")
        }
        window.isHidden = true
    }

    @MainActor
    @Test func verticalRevealLayoutUnfoldsInPlaceFromTopWithoutSlidingAboveTrigger() {
        let rows = [
            LiveStepRow(id: "ms:1", kind: "milestone", title: "梳理移动端动画方案", target: nil, count: 1, meta: nil, status: "done"),
            LiveStepRow(id: "t1", kind: "tool", title: "检索代码库实现", target: "AssistantActivityView.swift", count: 2, meta: "0.4s", status: "running")
        ]

        func measureHeight(progress: CGFloat) -> CGFloat {
            let view = MobileVerticalRevealLayout(progress: progress) {
                LiveExecutionDetailDrawer(rows: rows)
                    .padding(.top, 4)
            }
            .clipped()
            .frame(width: 340, alignment: .topLeading)
            let host = UIHostingController(rootView: view)
            return host.sizeThatFits(in: CGSize(width: 340, height: CGFloat.greatestFiniteMagnitude)).height
        }

        let collapsed = measureHeight(progress: 0)
        let halfway = measureHeight(progress: 0.5)
        let expanded = measureHeight(progress: 1)

        #expect(collapsed == 0)
        #expect(expanded > 40)
        #expect(abs(halfway - expanded * 0.5) < 1.0)
    }

    @MainActor
    @Test func composerShellLayoutPreservesGeometryAcrossCollapsedAndExpandedStates() {
        func measure(expanded: Bool) -> CGSize {
            let shell = ChatComposerShell(
                expanded: expanded,
                leading: { Color.clear.frame(width: 44, height: 44) },
                input: { Text("Ask Ada").frame(maxWidth: .infinity, minHeight: 40, alignment: .leading) },
                trailing: { Color.clear.frame(width: 44, height: 44) }
            )
            .frame(width: 350)
            let host = UIHostingController(rootView: shell)
            return host.sizeThatFits(in: CGSize(width: 350, height: CGFloat.greatestFiniteMagnitude))
        }

        let collapsed = measure(expanded: false)
        let expanded = measure(expanded: true)

        #expect(collapsed.height >= MobileDockLayout.controlHeight)
        #expect(collapsed.height < 64)
        #expect(expanded.height > collapsed.height + 32)
        #expect(expanded.height < 120)
    }
}

extension AssistantTests {
    private struct ProfileSaveAttempt {
        let revision: Int?
        let draft: AssistantProfileDraft
        let patch: AssistantVoiceCallPatch?
    }

    private static func makeProfileRecord(
        displayName: String = "Ada",
        appearance: String = "loopi",
        revision: Int,
        preferences: AssistantVoiceCallPreferences? = nil
    ) -> AssistantRecord {
        AssistantRecord(
            agentId: "assistant-1", conversationId: "conv-1", state: "ready",
            displayName: displayName, appearance: appearance, revision: revision,
            userCallName: nil, voiceCallPreferences: preferences, errorMessage: nil
        )
    }

    @Test func pickerNaturalModelsDeduplicatesHiggsRealtime() {
        let higgs = AssistantVoiceCallPreferences.higgsRealtimeRef
        let gpt = BosonNaturalModelOption(id: "openai/gpt-realtime", name: "GPT Realtime", tools: true)
        let withHiggs = BosonVoiceSettings(
            credentialSource: "env", defaultForNatural: true, voice: "chloe",
            legacyModel: gpt.id, legacyModelLabel: gpt.name,
            naturalModels: [gpt, BosonNaturalModelOption(id: higgs, name: "Higgs Realtime", tools: true)]
        )
        let deduped = withHiggs.pickerNaturalModels(selectedModelID: higgs)
        #expect(deduped.map(\.id) == [gpt.id, higgs])
        #expect(deduped.last?.tools == true)

        let withoutHiggs = BosonVoiceSettings(
            credentialSource: "env", defaultForNatural: true, voice: "default",
            legacyModel: gpt.id, legacyModelLabel: gpt.name, naturalModels: [gpt]
        )
        #expect(withoutHiggs.pickerNaturalModels(selectedModelID: nil).map(\.id) == [gpt.id, higgs])

        let noCreds = BosonVoiceSettings(
            credentialSource: nil, defaultForNatural: false, voice: "default",
            legacyModel: gpt.id, legacyModelLabel: gpt.name, naturalModels: [gpt]
        )
        #expect(noCreds.pickerNaturalModels(selectedModelID: nil).map(\.id) == [gpt.id])
        #expect(noCreds.pickerNaturalModels(selectedModelID: higgs).map(\.id) == [gpt.id, higgs])
    }

    @Test func assistantProfileSaverRecoversFrom409ByReloadingAndRebasing() async throws {
        let base = Self.makeProfileRecord(revision: 1, preferences: AssistantVoiceCallPreferences())
        let latest = Self.makeProfileRecord(
            displayName: "Ada Pro", appearance: "custom", revision: 2,
            preferences: AssistantVoiceCallPreferences(naturalModel: "openai/gpt-realtime")
        )
        let saved = Self.makeProfileRecord(
            displayName: "Ada Pro", appearance: "custom", revision: 3,
            preferences: AssistantVoiceCallPreferences(naturalModel: "openai/gpt-realtime", higgsVoice: "chloe")
        )
        let localDraft = AssistantProfileDraft(displayName: "Ada", appearance: "loopi", naturalModel: nil, higgsVoice: "chloe")
        var attempts: [ProfileSaveAttempt] = []
        var rebasedRevisions: [Int?] = []

        let result = try await AssistantProfileSaver.save(
            base: base, draft: localDraft, fetchLatest: { latest },
            onRebased: { record, _ in rebasedRevisions.append(record.revision) },
            update: { target, draft, patch in
                attempts.append(ProfileSaveAttempt(revision: target.revision, draft: draft, patch: patch))
                if attempts.count == 1 {
                    throw GatewayClientError.http(statusCode: 409, message: "Revision conflict")
                }
                return saved
            }
        )

        #expect(attempts.map(\.revision) == [1, 2])
        #expect(attempts[1].draft == AssistantProfileDraft(
            displayName: "Ada Pro", appearance: "custom", naturalModel: "openai/gpt-realtime", higgsVoice: "chloe"
        ))
        #expect(attempts[1].patch == AssistantVoiceCallPatch(naturalModel: nil, higgsVoice: .set("chloe")))
        #expect(rebasedRevisions == [2])
        #expect(result.record == saved)
    }

    @Test func assistantProfileSaverUpdatesRebasedRecordEvenWhenRetryFails() async {
        let base = Self.makeProfileRecord(revision: 1)
        let latest = Self.makeProfileRecord(appearance: "custom", revision: 4)
        let localDraft = AssistantProfileDraft(displayName: "Ada Local", appearance: "loopi", naturalModel: nil, higgsVoice: nil)
        var rebasedRecord: AssistantRecord?
        var rebasedDraft: AssistantProfileDraft?
        var attemptCount = 0

        await #expect(throws: GatewayClientError.transport) {
            _ = try await AssistantProfileSaver.save(
                base: base, draft: localDraft, fetchLatest: { latest },
                onRebased: { record, draft in rebasedRecord = record; rebasedDraft = draft },
                update: { _, _, _ in
                    attemptCount += 1
                    throw attemptCount == 1
                        ? GatewayClientError.http(statusCode: 409, message: "conflict")
                        : GatewayClientError.transport
                }
            )
        }
        #expect(rebasedRecord?.revision == 4)
        #expect(rebasedDraft?.displayName == "Ada Local")
        #expect(rebasedDraft?.appearance == "custom")
    }
}

private extension AssistantTests {
    static let incomingData = Data(#"""
    {
      "kind": "realtime.event",
      "payload": {
        "topic": "sessions",
        "seq": 6,
        "event": "session.unread.updated",
        "data": {
          "conversationId": "c-10",
          "domain": "conversations",
          "transcriptId": "tr-10",
          "lastSeq": 7,
          "unreadCount": 3,
          "totalDomainUnread": 3,
          "unreadConversationCount": 1,
          "reason": "assistant_reply"
        }
      }
    }
    """#.utf8)

    static let bulkReadData = Data(#"""
    {
      "kind": "realtime.event",
      "payload": {
        "topic": "sessions",
        "seq": 7,
        "event": "session.unread.updated",
        "data": {
          "conversationId": "",
          "domain": "conversations",
          "transcriptId": "",
          "lastSeq": 0,
          "unreadCount": 0,
          "totalDomainUnread": 0,
          "unreadConversationCount": 0,
          "reason": "marked_read"
        }
      }
    }
    """#.utf8)

    static let singleReadData = Data(#"""
    {
      "kind": "realtime.event",
      "payload": {
        "topic": "sessions",
        "seq": 8,
        "event": "session.unread.updated",
        "data": {
          "conversationId": "c-10",
          "domain": "conversations",
          "transcriptId": "tr-10",
          "lastSeq": 7,
          "unreadCount": 0,
          "totalDomainUnread": 0,
          "unreadConversationCount": 0,
          "reason": "marked_read"
        }
      }
    }
    """#.utf8)
}
