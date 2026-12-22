package ai.xopc.mobile.gateway

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class NewSessionPreferencesTest {
  @Test fun resolutionRulesMatchWebContract() {
    assertEquals(
      ChatProjectScope.Project("proj-a"),
      NewSessionPreferences.resolveProjectScope(
        intent = NewSessionProjectIntent.Project(" proj-a "),
        currentProjectId = "curr",
        lastChatScope = ChatProjectScope.Project("last"),
      ),
    )
    assertEquals(
      ChatProjectScope.None,
      NewSessionPreferences.resolveProjectScope(
        intent = NewSessionProjectIntent.None,
        currentProjectId = "curr",
        lastChatScope = ChatProjectScope.Project("last"),
      ),
    )
    assertEquals(
      ChatProjectScope.Project("curr"),
      NewSessionPreferences.resolveProjectScope(
        intent = NewSessionProjectIntent.InheritCurrent,
        currentProjectId = "curr",
        lastChatScope = ChatProjectScope.Project("last"),
      ),
    )
    assertEquals(
      ChatProjectScope.Project("last"),
      NewSessionPreferences.resolveProjectScope(
        intent = NewSessionProjectIntent.RememberLast,
        currentProjectId = "curr",
        lastChatScope = ChatProjectScope.Project("last"),
      ),
    )

    assertEquals(
      "research",
      NewSessionPreferences.resolveAgentId(
        intentProject = NewSessionProjectIntent.InheritCurrent,
        currentAgentId = "Research",
        projectDefaultAgentId = "project-agent",
        selectedAgentId = "selected",
        defaultAgentId = "main",
      ),
    )
    assertEquals(
      "project-agent",
      NewSessionPreferences.resolveAgentId(
        intentProject = NewSessionProjectIntent.RememberLast,
        projectDefaultAgentId = "project-agent",
        selectedAgentId = "selected",
        defaultAgentId = "main",
      ),
    )
    assertEquals(
      "coder",
      NewSessionPreferences.resolveAgentId(
        intentProject = NewSessionProjectIntent.RememberLast,
        explicitAgentId = " Coder ",
        projectDefaultAgentId = "project-agent",
        selectedAgentId = "selected",
        defaultAgentId = "main",
      ),
    )
  }

  @Test fun storePersistsPerGatewayAndTracksThinkingByModel() {
    val backing = HashMap<String, String>()
    val first = NewSessionPreferencesStore(
      readRaw = { key -> backing[key] },
      writeRaw = { key, value -> backing[key] = value },
      removeRaw = { key -> backing.remove(key) },
    )
    first.rememberSelectedAgent("gw-a", " Coder ")
    first.rememberLastChatScope("gw-a", " proj-1 ")
    first.rememberAgentModel("gw-a", "Coder", "openai/gpt-5", "high")
    first.rememberAgentModel("gw-a", "coder", "anthropic/claude", "low")
    first.rememberSelectedAgent("gw-b", "writer")

    val restarted = NewSessionPreferencesStore(
      readRaw = { key -> backing[key] },
      writeRaw = { key, value -> backing[key] = value },
      removeRaw = { key -> backing.remove(key) },
    )
    val prefsA = restarted.read("gw-a")
    assertEquals("coder", prefsA.selectedAgentId)
    assertEquals(ChatProjectScope.Project("proj-1"), prefsA.lastChatScope)
    val coderPref = prefsA.modelPreferenceForAgent("CODER")!!
    assertEquals("anthropic/claude", coderPref.modelRef)
    assertEquals("low", coderPref.thinkingLevel)
    assertEquals("high", coderPref.thinkingLevelFor("openai/gpt-5"))
    assertEquals("low", coderPref.thinkingLevelFor("anthropic/claude"))

    val prefsB = restarted.read("gw-b")
    assertEquals("writer", prefsB.selectedAgentId)
    assertEquals(ChatProjectScope.None, prefsB.lastChatScope)
    assertNull(prefsB.modelPreferenceForAgent("coder"))
  }

  @Test fun chooseModelThinkingPrefersRememberedThenCurrentThenInitial() {
    val options = listOf("off", "low", "medium", "high")
    assertEquals("high", NewSessionPreferences.chooseModelThinking(options, "medium", current = "low", remembered = "high"))
    assertEquals("low", NewSessionPreferences.chooseModelThinking(options, "medium", current = "low", remembered = "xhigh"))
    assertEquals("medium", NewSessionPreferences.chooseModelThinking(options, "medium", current = "ultra", remembered = null))
    assertEquals("off", NewSessionPreferences.chooseModelThinking(listOf("off"), "off", current = "high", remembered = "high"))
  }

  @Test fun parseHandlesMalformedOrOldVersionSafely() {
    assertEquals(NewSessionPreferences(), NewSessionPreferences.parse("{bad json"))
    assertEquals(NewSessionPreferences(), NewSessionPreferences.parse("""{"version":0,"selectedAgentId":"coder"}"""))
  }

  @Test fun storePersistsLastConversationAndLastChatTabPerGateway() {
    val backing = HashMap<String, String>()
    val first = NewSessionPreferencesStore(
      readRaw = { key -> backing[key] },
      writeRaw = { key, value -> backing[key] = value },
      removeRaw = { key -> backing.remove(key) },
    )
    first.rememberLastConversation(
      "gw-a",
      LastConversationReference(
        id = " conv-99 ",
        title = " Daily Sync ",
        agentId = " Coder ",
        projectId = " proj-7 ",
      ),
    )
    first.rememberLastChatTab("gw-a", LastChatTab.Ada)
    first.updateLastConversationTitle("gw-a", "conv-99", "Daily Sync v2")
    first.clearLastConversation("gw-a", "other-conv")

    val restarted = NewSessionPreferencesStore(
      readRaw = { key -> backing[key] },
      writeRaw = { key, value -> backing[key] = value },
      removeRaw = { key -> backing.remove(key) },
    )
    val prefsA = restarted.read("gw-a")
    assertEquals(
      LastConversationReference(id = "conv-99", title = "Daily Sync v2", agentId = "coder", projectId = "proj-7"),
      prefsA.lastConversation,
    )
    assertEquals(LastChatTab.Ada, prefsA.lastChatTab)
    assertNull(restarted.read("gw-b").lastConversation)
    assertNull(restarted.read("gw-b").lastChatTab)

    restarted.clearLastConversation("gw-a", "conv-99")
    assertNull(restarted.read("gw-a").lastConversation)
    assertEquals(LastChatTab.Ada, restarted.read("gw-a").lastChatTab)
  }
}
