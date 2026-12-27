package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.AssistantRecord
import ai.xopc.mobile.gateway.BosonVoiceSettings
import ai.xopc.mobile.gateway.ConversationModel
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.HIGGS_REALTIME_REF
import ai.xopc.mobile.gateway.ModelSelection
import ai.xopc.mobile.gateway.NaturalVoiceModelOption
import ai.xopc.mobile.gateway.ProactivitySettings
import ai.xopc.mobile.theme.XopcTheme
import androidx.activity.ComponentActivity
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class AssistantSettingsTest {
  @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()

  @Test fun chatSettingsSaveCallModelAndKeepSettingsOpen() {
    val id = "11111111-2222-3333-4444-555555555555"
    val profile = GatewayProfile("gateway", "Test", "key", "device", emptyList(), "")
    val agent = AssistantRecord("assistant", id, "ready", "Ada", "loopi", null,
      revision = 7, userCallName = "Joyce")
    val boson = BosonVoiceSettings(
      credentialSource = "credential",
      defaultForNatural = false,
      voice = "default",
      legacyModel = "xopc-cloud/omni-v1",
      legacyModelLabel = "Omni V1",
      naturalModels = listOf(NaturalVoiceModelOption("xopc-cloud/omni-v1", "Omni V1", tools = true)),
    )
    val state = mutableStateOf(ConnectionUiState(profile = profile, selectedConversationId = id,
      me = MeUiState(gatewayId = "gateway", agent = agent, bosonVoiceSettings = boson)))
    var savedName = ""
    var savedModel: String? = null
    val outreach = ProactivitySettings(3, "balanced", "Asia/Shanghai", 22, 8, 4, 20)
    compose.setContent {
      XopcTheme {
        MainContent(selectedTab = HomeTab.Assistant, onSelectTab = {}, connection = state.value,
          onLoadProactivity = { outreach }, onSaveProactivity = { it },
          onUpdateAssistantProfile = { name, _, naturalModel, higgsVoice ->
            savedModel = naturalModel
            savedName = name
            state.value = state.value.copy(me = state.value.me.copy(
              agent = agent.copy(revision = 8, naturalModel = naturalModel, higgsVoice = higgsVoice)))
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
    compose.onNodeWithTag("assistant-setting-call-model").performScrollTo().performClick()
    compose.onNodeWithTag("assistant-call-model-higgs").performClick()
    compose.onNodeWithTag("assistant-setting-higgs-voice").performScrollTo().assertIsDisplayed()
    compose.onNodeWithTag("assistant-profile-save").assertDoesNotExist()
    compose.waitForIdle()
    compose.runOnIdle {
      assertEquals("Ada", savedName)
      assertEquals(HIGGS_REALTIME_REF, savedModel)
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
          { _, _, _, _ -> }, {},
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

  @Test fun profileSettingsShowCustomNameAndSaveHiggsVoice() {
    val agent = AssistantRecord("assistant", "11111111-2222-3333-4444-555555555555",
      "ready", "My ADA", "loopi", null, revision = 7, naturalModel = HIGGS_REALTIME_REF)
    val state = mutableStateOf(MeUiState(gatewayId = "gateway", agent = agent,
      bosonVoiceSettings = BosonVoiceSettings(
        credentialSource = "credential",
        defaultForNatural = true,
        voice = "default",
      )))
    var dismissed = false
    var savedVoice: String? = null
    compose.setContent {
      XopcTheme {
        AssistantProfileSheet(state.value, { dismissed = true }, {}, { _, _, model, voice ->
          savedVoice = voice
          state.value = state.value.copy(agent = agent.copy(revision = 8, naturalModel = model, higgsVoice = voice))
        }, {})
      }
    }
    compose.onNodeWithText("My ADA").assertIsDisplayed()
    compose.onNodeWithTag("assistant-outreach-options").assertDoesNotExist()
    compose.onNodeWithTag("assistant-setting-higgs-voice").performScrollTo().performClick()
    compose.onNodeWithTag("assistant-higgs-voice-chloe").performClick()
    compose.onNodeWithTag("assistant-profile-save").assertDoesNotExist()
    compose.waitForIdle()
    compose.runOnIdle {
      assertEquals("chloe", savedVoice)
      assertEquals(false, dismissed)
    }
  }
}
