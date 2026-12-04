package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ConversationModel
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.ModelSelection
import ai.xopc.mobile.gateway.AssistantVoiceOption
import ai.xopc.mobile.gateway.AssistantVoiceChoices
import ai.xopc.mobile.gateway.AssistantRecord
import ai.xopc.mobile.gateway.ProactivitySettings
import ai.xopc.mobile.theme.XopcTheme
import androidx.activity.ComponentActivity
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performClick
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test

class AssistantSettingsTest {
  @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

  @Test fun chatSettingsSaveCallModeAndKeepSettingsOpen() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val agent = AssistantRecord("assistant", id, "ready", "Ada", "loopi", null,
      revision = 7, userCallName = "Joyce")
    val state = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = id,
      me = MeUiState(gatewayId = "gateway", agent = agent)))
    var savedName = ""
    var savedMode = ""
    val outreach = ProactivitySettings(3, "balanced", "Asia/Shanghai", 22, 8, 4, 20)
    compose.setContent {
      XopcTheme {
        MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = state.value,
          onLoadProactivity = { outreach }, onSaveProactivity = { it },
          onUpdateAssistantProfile = { name, _, _, _, mode ->
            savedMode = mode
            savedName = name
            state.value = state.value.copy(me = state.value.me.copy(
              agent = agent.copy(revision = 8, callEngine = mode)))
          })
      }
    }
    compose.onNodeWithTag("chat-header-voice-call").assertIsDisplayed()
    compose.onNodeWithTag("assistant-options").assertDoesNotExist()
    compose.onNodeWithTag("chat-assistant-overview").performClick()
    compose.onNodeWithTag("assistant-overview-avatar").performClick()
    compose.onNodeWithTag("assistant-profile-sheet").assertIsDisplayed()
    compose.onNodeWithText(compose.activity.getString(R.string.assistant_profile_address)).assertDoesNotExist()
    compose.onNodeWithText(compose.activity.getString(R.string.assistant_profile_humor)).assertDoesNotExist()
    compose.onNodeWithText(compose.activity.getString(R.string.assistant_profile_detail)).assertDoesNotExist()
    compose.onNodeWithText(compose.activity.getString(R.string.chat_assistant_timezone)).assertDoesNotExist()
    compose.onNodeWithText(compose.activity.getString(R.string.assistant_profile_voice_unavailable)).assertDoesNotExist()
    compose.onNodeWithTag("assistant-setting-call-mode").performScrollTo().performClick()
    compose.onNodeWithTag("assistant-call-mode-natural").performClick()
    compose.onNodeWithTag("assistant-setting-voice-details").assertDoesNotExist()
    compose.onNodeWithTag("assistant-profile-save").assertDoesNotExist()
    compose.waitForIdle()
    compose.runOnIdle {
      assertEquals("Ada", savedName)
      assertEquals("natural", savedMode)
    }
    compose.onNodeWithTag("assistant-profile-sheet").assertIsDisplayed()
  }

  @Test fun settingsSaveModelForTheAssistantConversation() {
    val id = "11111111-2222-3333-4444-555555555555"
    val agent = AssistantRecord("assistant", id, "ready", "Ada", "loopi", null, revision = 7)
    val models = listOf(ConversationModel("test/one", "Model A", "off"),
      ConversationModel("test/two", "Model B", "low", "levels", listOf("low", "high")))
    val savedVersions = mutableListOf<Long?>()
    compose.setContent {
      XopcTheme {
        AssistantProfileSheet(MeUiState(gatewayId = "gateway", agent = agent), {}, {},
          { _, _, _, _, _ -> }, {},
          onLoadModel = { gateway, conversation ->
            assertEquals("gateway", gateway)
            assertEquals(id, conversation)
            ModelSelection(models, "test/one", 7)
          },
          onSaveModel = { _, conversation, model, version ->
            assertEquals(id, conversation)
            savedVersions.add(version)
            ModelSelection(emptyList(), "test/two", requireNotNull(version) + 1, model.initialThinkingLevel)
          })
      }
    }
    compose.onNodeWithTag("assistant-setting-model").performScrollTo().performClick()
    compose.onNodeWithTag("assistant-model-test/two").performClick()
    compose.onNodeWithTag("assistant-setting-thinking").assertDoesNotExist()
    compose.onNodeWithTag("assistant-setting-model").performScrollTo().assertIsDisplayed()
    compose.runOnIdle { assertEquals(listOf(7L), savedVersions) }
  }

  @Test fun profileSettingsShowCustomNameAndSaveVoice() {
    val agent = AssistantRecord("assistant", "11111111-2222-3333-4444-555555555555",
      "ready", "My ADA", "loopi", null, revision = 7)
    val state = mutableStateOf(MeUiState(gatewayId = "gateway", agent = agent,
      agentVoiceChoices = AssistantVoiceChoices("xopc-cloud", "tts", listOf(
        AssistantVoiceOption("default", "Default voice"), AssistantVoiceOption("voice-warm", "Warm voice")))))
    var dismissed = false
    var savedVoice: String? = null
    compose.setContent {
      XopcTheme {
        AssistantProfileSheet(state.value, { dismissed = true }, {}, { _, _, voice, _, _ ->
          savedVoice = voice
          state.value = state.value.copy(agent = agent.copy(revision = 8))
        }, {})
      }
    }
    compose.onNodeWithText("My ADA").assertIsDisplayed()
    compose.onNodeWithTag("assistant-outreach-options").assertDoesNotExist()
    compose.onNodeWithTag("assistant-setting-voice-details").performScrollTo().performClick()
    compose.onNodeWithText(compose.activity.getString(R.string.assistant_profile_voice) + " · " +
      compose.activity.getString(R.string.assistant_profile_default_voice)).performScrollTo().performClick()
    compose.onNodeWithText("Warm voice").performClick()
    compose.onNodeWithTag("assistant-profile-save").assertDoesNotExist()
    compose.waitForIdle()
    compose.runOnIdle {
      assertEquals("voice-warm", savedVoice)
      assertEquals(false, dismissed)
    }
  }
}
