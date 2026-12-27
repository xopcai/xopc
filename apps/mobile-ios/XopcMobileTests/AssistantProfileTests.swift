import Foundation
import SwiftUI
import Testing
import UIKit
@testable import XopcMobile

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

extension AssistantTests {
    @Test func decodesModernVoiceCallPreferences() throws {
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
    }

    @Test func encodesStrictProfileVoicePatch() throws {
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
}
