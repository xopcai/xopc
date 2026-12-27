package ai.xopc.mobile.ui.main

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.SheetValue
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ConversationModel
import ai.xopc.mobile.gateway.HIGGS_REALTIME_REF
import ai.xopc.mobile.gateway.HIGGS_REALTIME_VOICES
import ai.xopc.mobile.gateway.ModelSelection

internal typealias LoadAssistantModel = suspend (gatewayId: String, conversationId: String) -> ModelSelection
internal typealias SaveAssistantModel = suspend (gatewayId: String, conversationId: String, model: ConversationModel,
  configVersion: Long?) -> ModelSelection

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AssistantProfileSheet(state: MeUiState, onDismiss: () -> Unit,
  onLoadVoiceSettings: () -> Unit,
  onUpdateAgentProfile: (String, String, String?, String?) -> Unit,
  onUploadAvatar: suspend (ByteArray) -> Unit,
  onLoadModel: LoadAssistantModel? = null, onSaveModel: SaveAssistantModel? = null,
  modelBusy: Boolean = false, onShare: (() -> Unit)? = null) {
  var agentName by rememberSaveable(state.gatewayId) { mutableStateOf("") }
  var agentAppearance by rememberSaveable(state.gatewayId) { mutableStateOf("loopi") }
  var selectedNaturalModel by rememberSaveable(state.gatewayId) { mutableStateOf<String?>(null) }
  var selectedHiggsVoice by rememberSaveable(state.gatewayId) { mutableStateOf<String?>(null) }
  var uploading by remember(state.gatewayId) { mutableStateOf(false) }
  val gatewayId = state.gatewayId
  val conversationId = state.agent?.conversationId
  val scope = rememberCoroutineScope()
  var modelSelection by remember(state.gatewayId, conversationId) { mutableStateOf<ModelSelection?>(null) }
  var modelError by remember(state.gatewayId, conversationId) { mutableStateOf(false) }
  var modelSaving by remember(state.gatewayId, conversationId) { mutableStateOf(false) }
  var modelPickerOpen by rememberSaveable(state.gatewayId, conversationId) { mutableStateOf(false) }
  var query by rememberSaveable(state.gatewayId, conversationId) { mutableStateOf("") }
  suspend fun reloadModels() {
    val targetGateway = gatewayId ?: return
    val targetConversation = conversationId ?: return
    val load = onLoadModel ?: return
    modelSelection = null
    modelError = false
    try {
      modelSelection = load(targetGateway, targetConversation)
    } catch (cancelled: CancellationException) {
      throw cancelled
    } catch (_: Exception) {
      modelError = true
    }
  }
  fun saveModel(model: ConversationModel) {
    val targetGateway = gatewayId ?: return
    val targetConversation = conversationId ?: return
    val save = onSaveModel ?: return
    val current = modelSelection ?: return
    if (modelSaving || modelBusy || modelError) return
    modelSaving = true
    scope.launch {
      try {
        val saved = save(targetGateway, targetConversation, model, current.configVersion)
        modelSelection = saved.copy(models = current.models)
        modelPickerOpen = false
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Exception) {
        modelError = true
      } finally {
        modelSaving = false
      }
    }
  }
  LaunchedEffect(state.gatewayId, conversationId) { reloadModels() }
  val busy = uploading || state.agentProfileSaving || modelSaving
  val currentBusy by rememberUpdatedState(busy)
  val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true,
    confirmValueChange = { it != SheetValue.Hidden || !currentBusy })
  fun saveProfile(
    naturalModel: String? = selectedNaturalModel,
    higgsVoice: String? = selectedHiggsVoice,
  ) {
    val agent = state.agent ?: return
    if (state.agentLoading || state.agentProfileSaving) return
    onUpdateAgentProfile(
      agentName.trim().ifBlank { agent.displayName },
      agentAppearance,
      naturalModel,
      higgsVoice,
    )
  }
  LaunchedEffect(state.gatewayId, state.agent?.agentId, state.agent?.revision) {
    val agent = state.agent ?: return@LaunchedEffect
    selectedNaturalModel = agent.naturalModel
    selectedHiggsVoice = agent.higgsVoice
    agentName = agent.displayName
    agentAppearance = agent.appearance
  }
  LaunchedEffect(state.gatewayId) { onLoadVoiceSettings() }
  val pendingName = agentName.isNotBlank() && state.agent != null && agentName.trim() != state.agent.displayName
  LaunchedEffect(agentName, pendingName) {
    if (pendingName && !state.agentProfileError) {
      delay(700)
      saveProfile()
    }
  }
  val closeProfile = {
    if (!busy) {
      if (pendingName && !state.agentProfileError) saveProfile()
      onDismiss()
    }
  }
  val closePicker = { if (!modelSaving) modelPickerOpen = false }
  XopcBottomSheet(XopcSheetPreset.Large, onDismissRequest = closeProfile, sheetState = sheetState,
    modifier = Modifier.testTag("assistant-profile-sheet")) {
    val modelLanguage = LocalConfiguration.current.locales[0].language
    val selection = modelSelection
    val model = selection?.models?.firstOrNull { it.id == selection.selectedId }
    if (modelPickerOpen) {
      ChatOptionsPanel(stringResource(R.string.assistant_model), height = 576.dp, onClose = closePicker) {
        XopcPageSearchField(
          query = query,
          onQueryChange = { query = it },
          placeholder = stringResource(R.string.assistant_model_search),
          tag = "assistant-model-search",
          autoFocus = false,
        )
        if (modelError) {
          Text(stringResource(R.string.assistant_model_error), color = MaterialTheme.colorScheme.error)
          TextButton(onClick = { scope.launch { reloadModels() } }, enabled = !modelSaving) {
            Text(stringResource(R.string.assistant_model_retry))
          }
        } else if (selection == null) ChatOptionsSkeleton()
        val canSelect = !modelBusy && !modelSaving && !modelError
        LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
          val matches = selection?.models.orEmpty().filter { option ->
            listOf(option.localizedName(modelLanguage), option.name, option.id).any { it.contains(query.trim(), ignoreCase = true) }
          }
          if (selection != null && !modelError && matches.isEmpty()) item {
            Text(stringResource(if (selection.models.isEmpty()) R.string.assistant_models_empty else R.string.ms_no_match))
          }
          if (selection != null) items(matches, key = { it.id }) { option ->
            ContextRow("${if (option.id == selection.selectedId) "✓ " else ""}${option.localizedName(modelLanguage)}", option.id,
              "assistant-model-${option.id}", enabled = canSelect, flat = true, showChevron = false) {
              if (option.id == selection.selectedId) closePicker() else saveModel(model = option)
            }
          }
        }
      }
    } else {
      Column(Modifier.fillMaxWidth().fillMaxHeight(0.65f).imePadding()) {
        XopcSheetHeader(
          title = stringResource(R.string.assistant_profile_name),
          onClose = closeProfile,
          closeEnabled = !busy,
          trailing = {
            TextButton(onClick = closeProfile, enabled = !busy) { Text(stringResource(R.string.assistant_profile_done)) }
          },
        )
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(20.dp),
          verticalArrangement = Arrangement.spacedBy(16.dp)) {
          if (onShare != null) {
            ContextRow(stringResource(R.string.conversations_share), "", "assistant-share",
              enabled = !busy, compact = true, flat = true) {
              closeProfile()
              onShare()
            }
          }
          AssistantAvatarUpload(state, onUploadAvatar, { agentAppearance = "custom"; saveProfile() }, busy || state.agentLoading, { uploading = it })
          OutlinedTextField(agentName, { agentName = it.take(60) }, Modifier.fillMaxWidth(),
            label = { Text(stringResource(R.string.assistant_profile_name)) }, singleLine = true, enabled = !busy && !state.agentLoading)
          if (onLoadModel != null && onSaveModel != null && gatewayId != null && conversationId != null) {
            HorizontalDivider()
            Text(stringResource(R.string.assistant_profile_chat_model), style = MaterialTheme.typography.titleSmall)
            when {
              modelError -> {
                Text(stringResource(R.string.assistant_model_error), color = MaterialTheme.colorScheme.error)
                TextButton(onClick = { scope.launch { reloadModels() } }, enabled = !busy) {
                  Text(stringResource(R.string.assistant_model_retry))
                }
              }
              selection == null -> ChatOptionsSkeleton()
              selection.models.isEmpty() -> Text(stringResource(R.string.assistant_profile_no_models),
                color = MaterialTheme.colorScheme.onSurfaceVariant)
              else -> {
                ContextRow(stringResource(R.string.assistant_model), model?.localizedName(modelLanguage) ?: selection.selectedId,
                  "assistant-setting-model", enabled = !busy && !modelBusy, compact = true, flat = true) {
                  query = ""
                  modelPickerOpen = true
                }
              }
            }
          }
          HorizontalDivider()
          Text(stringResource(R.string.assistant_profile_calls), style = MaterialTheme.typography.titleSmall)
          val voiceSettings = state.bosonVoiceSettings
          when {
            voiceSettings == null && state.bosonVoiceError -> {
              Text(
                stringResource(R.string.assistant_profile_call_models_error),
                color = MaterialTheme.colorScheme.error,
                style = MaterialTheme.typography.bodySmall,
              )
              TextButton(onClick = onLoadVoiceSettings, enabled = !busy) {
                Text(stringResource(R.string.me_retry))
              }
            }
            voiceSettings == null && state.bosonVoiceLoading -> {
              ChatOptionsSkeleton()
            }
            voiceSettings != null -> {
              val defaultModel = voiceSettings.defaultModel
              val effectiveModelId = selectedNaturalModel ?: defaultModel
              val isHiggsEffective = effectiveModelId == HIGGS_REALTIME_REF
              val models = voiceSettings.resolvedModels
              val effectiveModel = models.firstOrNull { it.id == effectiveModelId }
              val missingModel = selectedNaturalModel != null &&
                selectedNaturalModel != HIGGS_REALTIME_REF &&
                models.none { it.id == selectedNaturalModel }
              val followSystemLabel = buildString {
                append(stringResource(R.string.assistant_profile_call_follow_system))
                if (defaultModel != null) {
                  append(" · ")
                  append(
                    if (defaultModel == HIGGS_REALTIME_REF) "Higgs Realtime"
                    else voiceSettings.legacyModelLabel ?: defaultModel,
                  )
                }
              }
              val conversationOnlyTag = stringResource(R.string.assistant_profile_call_model_conversation_only)
              val unavailableTag = stringResource(R.string.assistant_profile_call_model_unavailable)
              val selectedModelLabel = when (val chosen = selectedNaturalModel) {
                null -> followSystemLabel
                HIGGS_REALTIME_REF -> "Higgs Realtime"
                else -> models.firstOrNull { it.id == chosen }?.let { option ->
                  if (option.tools == false) "${option.name} · $conversationOnlyTag" else option.name
                } ?: "$chosen · $unavailableTag"
              }
              var selectingCallModel by remember { mutableStateOf(false) }
              Box {
                ContextRow(
                  stringResource(R.string.assistant_profile_call_model),
                  selectedModelLabel,
                  "assistant-setting-call-model",
                  enabled = !busy && !state.agentLoading,
                  compact = true,
                  flat = true,
                ) {
                  selectingCallModel = true
                }
                DropdownMenu(
                  expanded = selectingCallModel && !busy && !state.agentLoading,
                  onDismissRequest = { selectingCallModel = false },
                ) {
                  DropdownMenuItem(
                    text = { Text(followSystemLabel) },
                    onClick = {
                      selectedNaturalModel = null
                      selectingCallModel = false
                      saveProfile(naturalModel = null)
                    },
                    modifier = Modifier.testTag("assistant-call-model-inherit"),
                  )
                  models.forEach { option ->
                    val optionLabel = if (option.tools == false) {
                      "${option.name} · $conversationOnlyTag"
                    } else {
                      option.name
                    }
                    DropdownMenuItem(
                      text = { Text(optionLabel) },
                      onClick = {
                        selectedNaturalModel = option.id
                        selectingCallModel = false
                        saveProfile(naturalModel = option.id)
                      },
                      modifier = Modifier.testTag("assistant-call-model-${option.id}"),
                    )
                  }
                  if (voiceSettings.credentialSource != null || selectedNaturalModel == HIGGS_REALTIME_REF) {
                    DropdownMenuItem(
                      text = { Text("Higgs Realtime") },
                      onClick = {
                        selectedNaturalModel = HIGGS_REALTIME_REF
                        selectingCallModel = false
                        saveProfile(naturalModel = HIGGS_REALTIME_REF)
                      },
                      modifier = Modifier.testTag("assistant-call-model-higgs"),
                    )
                  }
                  if (missingModel) {
                    val missingId = requireNotNull(selectedNaturalModel)
                    DropdownMenuItem(
                      text = { Text("$missingId · $unavailableTag") },
                      onClick = { selectingCallModel = false },
                      modifier = Modifier.testTag("assistant-call-model-missing"),
                    )
                  }
                }
              }
              if (effectiveModel?.tools == false) {
                Text(
                  stringResource(R.string.assistant_profile_call_model_conversation_only_hint),
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
              }
              if (isHiggsEffective) {
                val modelDefaultVoiceLabel = stringResource(R.string.assistant_profile_higgs_voice_default)
                fun higgsVoiceLabel(id: String): String =
                  if (id == "default") modelDefaultVoiceLabel else id
                val followSystemVoiceLabel = stringResource(R.string.assistant_profile_higgs_voice_follow_system) +
                  " · " + higgsVoiceLabel(voiceSettings.voice)
                val selectedVoiceLabel = selectedHiggsVoice?.let(::higgsVoiceLabel) ?: followSystemVoiceLabel
                var selectingHiggsVoice by remember { mutableStateOf(false) }
                Box {
                  ContextRow(
                    stringResource(R.string.assistant_profile_higgs_voice),
                    selectedVoiceLabel,
                    "assistant-setting-higgs-voice",
                    enabled = !busy && !state.agentLoading,
                    compact = true,
                    flat = true,
                  ) {
                    selectingHiggsVoice = true
                  }
                  DropdownMenu(
                    expanded = selectingHiggsVoice && !busy && !state.agentLoading,
                    onDismissRequest = { selectingHiggsVoice = false },
                  ) {
                    DropdownMenuItem(
                      text = { Text(followSystemVoiceLabel) },
                      onClick = {
                        selectedHiggsVoice = null
                        selectingHiggsVoice = false
                        saveProfile(higgsVoice = null)
                      },
                      modifier = Modifier.testTag("assistant-higgs-voice-inherit"),
                    )
                    HIGGS_REALTIME_VOICES.forEach { voiceId ->
                      DropdownMenuItem(
                        text = { Text(higgsVoiceLabel(voiceId)) },
                        onClick = {
                          selectedHiggsVoice = voiceId
                          selectingHiggsVoice = false
                          saveProfile(higgsVoice = voiceId)
                        },
                        modifier = Modifier.testTag("assistant-higgs-voice-$voiceId"),
                      )
                    }
                  }
                }
              }
            }
          }
          if (state.agentProfileSaving) {
            Text(stringResource(R.string.assistant_profile_saving), color = MaterialTheme.colorScheme.onSurfaceVariant)
          } else if (state.agentProfileError) {
            Text(stringResource(R.string.assistant_profile_save_error), color = MaterialTheme.colorScheme.error)
            TextButton(onClick = { saveProfile() }, enabled = agentName.isNotBlank()) {
              Text(stringResource(R.string.me_retry))
            }
          }
        }
      }
    }
  }
}

@Composable
private fun AssistantAvatarUpload(state: MeUiState, onUpload: suspend (ByteArray) -> Unit, onUploaded: () -> Unit, disabled: Boolean,
  onBusyChange: (Boolean) -> Unit) {
  val context = LocalContext.current
  val scope = rememberCoroutineScope()
  var busy by remember { mutableStateOf(false) }
  var error by remember { mutableStateOf(false) }
  var preview by remember { mutableStateOf<android.graphics.Bitmap?>(null) }
  val picker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
    if (uri != null) scope.launch {
      busy = true; onBusyChange(true); error = false
      try {
        val image = withContext(Dispatchers.IO) {
          context.contentResolver.openInputStream(uri)?.use { stream ->
            val options = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
            android.graphics.BitmapFactory.decodeStream(stream, null, options)
            options.inJustDecodeBounds = false
            options.inSampleSize = maxOf(1, maxOf(options.outWidth, options.outHeight) / 1024)
            context.contentResolver.openInputStream(uri)?.use { android.graphics.BitmapFactory.decodeStream(it, null, options) }
          }
        } ?: error("INVALID_ASSISTANT_AVATAR")
        val bytes = java.io.ByteArrayOutputStream().also { image.compress(android.graphics.Bitmap.CompressFormat.JPEG, 80, it) }.toByteArray()
        require(bytes.size <= 512 * 1024)
        onUpload(bytes); preview = image; onUploaded()
      } catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled }
      catch (_: Exception) { error = true }
      finally { busy = false; onBusyChange(false) }
    }
  }
  val uploadLabel = stringResource(R.string.chat_assistant_upload_avatar)
  Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center) {
    AssistantAvatar(preview ?: state.agentAvatar, if (preview != null) "custom" else state.agent?.appearance ?: "loopi", 64.dp, true,
      modifier = Modifier.clip(CircleShape).testTag("assistant-setting-avatar").semantics { contentDescription = uploadLabel }
        .clickable(enabled = !busy && !disabled, role = Role.Button) { picker.launch("image/*") })
  }
  if (error) Text(stringResource(R.string.assistant_profile_save_error), color = MaterialTheme.colorScheme.error)
}
