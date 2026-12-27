package ai.xopc.mobile.gateway

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AssistantProfileContractTest {
  @Test fun parsesVoiceCallPreferencesAndBosonSettings() {
    val id = "11111111-2222-3333-4444-555555555555"
    val parsed = AssistantRepository.parse(
      """{"ok":true,"payload":{
        "agentId":"assistant","conversationId":"$id","state":"ready",
        "displayName":"Ada","appearance":"loopi","errorMessage":null,"revision":5,
        "voiceCallPreferences":{"naturalModel":"boson/higgs-realtime","higgsVoice":"oliver"}
      }}""",
    )
    assertEquals(HIGGS_REALTIME_REF, parsed?.naturalModel)
    assertEquals("oliver", parsed?.higgsVoice)

    val boson = AssistantRepository.parseBosonVoiceSettings(
      """{"ok":true,"payload":{
        "credentialSource":"credential",
        "defaultForNatural":true,
        "voice":"chloe",
        "legacyModel":"xopc-cloud/omni-v1",
        "legacyModelLabel":"Omni V1",
        "naturalModels":[
          {"id":"xopc-cloud/omni-v1","name":"Omni V1","tools":true},
          {"id":"xopc-cloud/chat-only","name":"Chat Only","tools":false}
        ]
      }}""",
    )
    assertEquals("credential", boson.credentialSource)
    assertTrue(boson.defaultForNatural)
    assertEquals("chloe", boson.voice)
    assertEquals(HIGGS_REALTIME_REF, boson.defaultModel)
    assertEquals(2, boson.resolvedModels.size)
    assertEquals(false, boson.resolvedModels[1].tools)

    val bosonWithNulls = AssistantRepository.parseBosonVoiceSettings(
      """{"ok":true,"payload":{
        "credentialSource":null,
        "defaultForNatural":false,
        "voice":"default",
        "legacyModel":null,
        "legacyModelLabel":null,
        "naturalModels":[
          {"id":null,"name":"Should Skip","tools":true},
          {"id":"xopc-cloud/omni-v1","name":null,"tools":null}
        ]
      }}""",
    )
    assertEquals(1, bosonWithNulls.naturalModels.size)
    assertEquals("xopc-cloud/omni-v1", bosonWithNulls.naturalModels[0].id)
    assertEquals("xopc-cloud/omni-v1", bosonWithNulls.naturalModels[0].name)
    assertNull(bosonWithNulls.naturalModels[0].tools)
  }

  @Test fun profilePatchBodyOmitsAllLegacyFieldsAndUsesStrictKeysOnly() {
    val id = "11111111-2222-3333-4444-555555555555"
    val agent = AssistantRecord(
      agentId = "assistant",
      conversationId = id,
      state = "ready",
      displayName = "Ada",
      appearance = "loopi",
      errorMessage = null,
      revision = 3,
      naturalModel = null,
      higgsVoice = null,
    )

    val renameBody = AssistantRepository.buildProfilePatchBody(agent, "  Nova  ", "loopi")
    assertEquals(setOf("revision", "displayName", "appearance"), renameBody.keys().asSequence().toSet())
    assertEquals("Nova", renameBody.getString("displayName"))
    assertFalse(renameBody.has("voicePreference"))
    assertFalse(renameBody.has("openingGreetingEnabled"))
    assertFalse(renameBody.has("enginePreference"))

    val modelBody = AssistantRepository.buildProfilePatchBody(
      agent,
      "Ada",
      "loopi",
      naturalModel = HIGGS_REALTIME_REF,
      higgsVoice = "chloe",
    )
    assertEquals(setOf("revision", "displayName", "appearance", "voiceCallPreferences"), modelBody.keys().asSequence().toSet())
    val prefs = modelBody.getJSONObject("voiceCallPreferences")
    assertEquals(setOf("naturalModel", "higgsVoice"), prefs.keys().asSequence().toSet())
    assertEquals(HIGGS_REALTIME_REF, prefs.getString("naturalModel"))
    assertEquals("chloe", prefs.getString("higgsVoice"))

    val cleared = AssistantRepository.buildProfilePatchBody(
      agent.copy(naturalModel = HIGGS_REALTIME_REF, higgsVoice = "chloe"),
      "Ada",
      "loopi",
      naturalModel = null,
      higgsVoice = null,
    )
    val clearedPrefs = cleared.getJSONObject("voiceCallPreferences")
    assertEquals(JSONObject.NULL, clearedPrefs.get("naturalModel"))
    assertEquals(JSONObject.NULL, clearedPrefs.get("higgsVoice"))

    assertThrows(IllegalArgumentException::class.java) {
      AssistantRepository.buildProfilePatchBody(agent, "Ada", "loopi", naturalModel = null, higgsVoice = "unknown")
    }
    assertNull(
      AssistantRepository.parse(
        """{"ok":true,"payload":{
          "agentId":"assistant","conversationId":"$id","state":"ready",
          "displayName":"Ada","appearance":"loopi","errorMessage":null,"revision":5,
          "voiceCallPreferences":{"naturalModel":null,"higgsVoice":"invalid"}
        }}""",
      )?.higgsVoice,
    )
  }
}
