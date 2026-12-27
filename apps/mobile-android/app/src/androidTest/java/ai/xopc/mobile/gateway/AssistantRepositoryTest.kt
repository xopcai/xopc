package ai.xopc.mobile.gateway

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AssistantRepositoryTest {
  @Test fun parsesExistingFixedConversationAndRejectsInvalidIdentity() {
    val id = "11111111-2222-3333-4444-555555555555"
    val agent = AssistantRepository.parse("""{"ok":true,"payload":{
      "agentId":"assistant","conversationId":"$id","state":"ready",
      "displayName":"Ada","appearance":"loopi","errorMessage":null,
      "voiceCallPreferences":{"naturalModel":"boson/higgs-realtime","higgsVoice":"chloe"}}}""")
    assertEquals(id, agent?.conversationId)
    assertEquals("Ada", agent?.displayName)
    assertEquals(HIGGS_REALTIME_REF, agent?.naturalModel)
    assertEquals("chloe", agent?.higgsVoice)
    assertNull(agent?.errorMessage)
    assertNull(AssistantRepository.parse("""{"ok":true,"payload":null}"""))
    assertThrows(IllegalArgumentException::class.java) {
      AssistantRepository.parse("""{"ok":true,"payload":{
        "agentId":"assistant","conversationId":"not-a-uuid","state":"ready"}}""")
    }
  }

  @Test fun profilePatchFollowsStrictBackendSchema() {
    val id = "11111111-2222-3333-4444-555555555555"
    val agent = AssistantRecord("assistant", id, "ready", "Ada", "loopi", null, revision = 4,
      naturalModel = HIGGS_REALTIME_REF, higgsVoice = "chloe")
    val renamedOnly = AssistantRepository.buildProfilePatchBody(agent, "Nova", "loopi")
    assertEquals(4, renamedOnly.getInt("revision"))
    assertEquals("Nova", renamedOnly.getString("displayName"))
    assertEquals("loopi", renamedOnly.getString("appearance"))
    assertFalse(renamedOnly.has("voiceCallPreferences"))
    assertFalse(renamedOnly.has("voicePreference"))
    assertFalse(renamedOnly.has("openingGreetingEnabled"))
    assertFalse(renamedOnly.has("enginePreference"))

    val resetCall = AssistantRepository.buildProfilePatchBody(agent, "Ada", "loopi", naturalModel = null, higgsVoice = null)
    val prefs = resetCall.getJSONObject("voiceCallPreferences")
    assertTrue(prefs.isNull("naturalModel"))
    assertTrue(prefs.isNull("higgsVoice"))
    assertEquals(JSONObject.NULL, prefs.get("naturalModel"))
  }

  @Test fun proactiveSettingsRetainRevisionAndUnexposedDailyLimits() {
    val settings = AssistantRepository.parseProactivity("""{"ok":true,"payload":{
      "revision":9,"mode":"balanced","timezone":"Asia/Shanghai","quietStart":22,"quietEnd":8,
      "dailyMessages":4,"dailyModelCalls":20}}""")
    val patch = settings.copy(mode = "off", timezone = "UTC", quietStart = 0).json()
    assertEquals(9, patch.getInt("revision"))
    assertEquals(4, patch.getInt("dailyMessages"))
    assertEquals(20, patch.getInt("dailyModelCalls"))
    assertEquals(0, patch.getInt("quietStart"))
    assertThrows(IllegalArgumentException::class.java) {
      AssistantRepository.parseProactivity("""{"ok":false,"error":"Settings changed; reload before saving"}""")
    }
  }
}
