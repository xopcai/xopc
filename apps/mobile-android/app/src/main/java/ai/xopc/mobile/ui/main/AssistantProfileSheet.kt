package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.BosonVoiceSettings
import ai.xopc.mobile.gateway.ConversationModel
import ai.xopc.mobile.gateway.HIGGS_REALTIME_REF
import ai.xopc.mobile.gateway.HIGGS_REALTIME_VOICES
import ai.xopc.mobile.gateway.ModelSelection
import ai.xopc.mobile.gateway.ProactivitySettings
import ai.xopc.mobile.gateway.SessionInteractionPolicy
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import android.graphics.Bitmap
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal typealias LoadAssistantModel = suspend (gatewayId: String, conversationId: String) -> ModelSelection
internal typealias SaveAssistantModel = suspend (gatewayId: String, conversationId: String, model: ConversationModel,
  configVersion: Long?) -> ModelSelection
internal typealias LoadAssistantApprovalPolicy = suspend (conversationId: String) -> SessionInteractionPolicy
internal typealias SaveAssistantApprovalPolicy = suspend (conversationId: String, approvalTier: String?,
  mode: String?) -> SessionInteractionPolicy

private enum class AssistantProfileSubPage { None, Model, CallModel, Voice, Proactivity, Approval }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AssistantProfileSheet(
  state: MeUiState,
  onDismiss: () -> Unit,
  onLoadVoiceSettings: () -> Unit,
  onUpdateAgentProfile: (String, String, String?, String?) -> Unit,
  onUploadAvatar: suspend (ByteArray) -> Unit,
  onLoadModel: LoadAssistantModel? = null,
  onSaveModel: SaveAssistantModel? = null,
  modelBusy: Boolean = false,
  onShare: (() -> Unit)? = null,
  onUpdateMessageReactions: ((Boolean) -> Unit)? = null,
  onLoadProactivity: (suspend () -> ProactivitySettings)? = null,
  onSaveProactivity: (suspend (ProactivitySettings) -> ProactivitySettings)? = null,
  onOpenMemory: (() -> Unit)? = null,
  onLoadApprovalPolicy: LoadAssistantApprovalPolicy? = null,
  onSaveApprovalPolicy: SaveAssistantApprovalPolicy? = null,
  onResetConversation: (suspend () -> Boolean)? = null,
) {
  @Suppress("UNUSED_VARIABLE")
  val legacyShare = onShare
  val context = LocalContext.current
  val focusManager = LocalFocusManager.current
  val motionAllowed = rememberMotionAllowed()
  var agentName by rememberSaveable(state.gatewayId) { mutableStateOf("") }
  var agentAppearance by rememberSaveable(state.gatewayId) { mutableStateOf("loopi") }
  var selectedNaturalModel by rememberSaveable(state.gatewayId) { mutableStateOf<String?>(null) }
  var selectedHiggsVoice by rememberSaveable(state.gatewayId) { mutableStateOf<String?>(null) }
  var messageReactionsEnabled by rememberSaveable(state.gatewayId) { mutableStateOf(false) }
  var uploading by remember(state.gatewayId) { mutableStateOf(false) }
  var avatarPreview by remember(state.gatewayId) { mutableStateOf<Bitmap?>(null) }
  var avatarError by remember(state.gatewayId) { mutableStateOf(false) }
  var appearanceExpanded by rememberSaveable(state.gatewayId) { mutableStateOf(false) }
  var subPage by rememberSaveable(state.gatewayId) { mutableStateOf(AssistantProfileSubPage.None) }
  var query by rememberSaveable(state.gatewayId, state.agent?.conversationId) { mutableStateOf("") }
  var showResetDialog by rememberSaveable(state.gatewayId) { mutableStateOf(false) }
  var resetting by remember(state.gatewayId) { mutableStateOf(false) }
  var savedWhisper by remember(state.gatewayId) { mutableStateOf(false) }

  val gatewayId = state.gatewayId
  val conversationId = state.agent?.conversationId
  val scope = rememberCoroutineScope()
  var modelSelection by remember(state.gatewayId, conversationId) { mutableStateOf<ModelSelection?>(null) }
  var modelError by remember(state.gatewayId, conversationId) { mutableStateOf(false) }
  var modelSaving by remember(state.gatewayId, conversationId) { mutableStateOf(false) }

  var proactivity by remember(state.gatewayId) { mutableStateOf<ProactivitySettings?>(null) }
  var proactivityLoading by remember(state.gatewayId) { mutableStateOf(false) }
  var proactivityError by remember(state.gatewayId) { mutableStateOf(false) }
  var proactivitySaving by remember(state.gatewayId) { mutableStateOf(false) }

  var approvalPolicy by remember(state.gatewayId, conversationId) { mutableStateOf<SessionInteractionPolicy?>(null) }
  var approvalLoading by remember(state.gatewayId, conversationId) { mutableStateOf(false) }
  var approvalError by remember(state.gatewayId, conversationId) { mutableStateOf(false) }
  var approvalSaving by remember(state.gatewayId, conversationId) { mutableStateOf(false) }

  fun flashSaved() {
    scope.launch {
      savedWhisper = true
      delay(1500)
      savedWhisper = false
    }
  }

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

  suspend fun reloadProactivity() {
    val load = onLoadProactivity ?: return
    proactivityLoading = true
    proactivityError = false
    try {
      proactivity = load()
    } catch (cancelled: CancellationException) {
      throw cancelled
    } catch (_: Exception) {
      proactivityError = true
    } finally {
      proactivityLoading = false
    }
  }

  suspend fun reloadApprovalPolicy() {
    val targetConversation = conversationId ?: return
    val load = onLoadApprovalPolicy ?: return
    approvalLoading = true
    approvalError = false
    try {
      approvalPolicy = load(targetConversation)
    } catch (cancelled: CancellationException) {
      throw cancelled
    } catch (_: Exception) {
      approvalError = true
    } finally {
      approvalLoading = false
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
        subPage = AssistantProfileSubPage.None
        flashSaved()
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Exception) {
        modelError = true
      } finally {
        modelSaving = false
      }
    }
  }

  fun saveProactivityMode(mode: String) {
    val current = proactivity ?: return
    val save = onSaveProactivity ?: return
    if (proactivitySaving || current.mode == mode) {
      subPage = AssistantProfileSubPage.None
      return
    }
    proactivitySaving = true
    proactivityError = false
    scope.launch {
      try {
        proactivity = save(current.copy(mode = mode))
        subPage = AssistantProfileSubPage.None
        flashSaved()
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Exception) {
        proactivityError = true
      } finally {
        proactivitySaving = false
      }
    }
  }

  fun updateApproval(tier: String? = null, mode: String? = null, closeAfter: Boolean = false) {
    val targetConversation = conversationId ?: return
    val save = onSaveApprovalPolicy ?: return
    if (approvalSaving) return
    approvalSaving = true
    approvalError = false
    scope.launch {
      try {
        approvalPolicy = save(targetConversation, tier, mode)
        if (closeAfter) subPage = AssistantProfileSubPage.None
        flashSaved()
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Exception) {
        approvalError = true
      } finally {
        approvalSaving = false
      }
    }
  }

  LaunchedEffect(state.gatewayId, conversationId) { reloadModels() }
  LaunchedEffect(state.gatewayId, onLoadProactivity != null) { reloadProactivity() }
  LaunchedEffect(state.gatewayId, conversationId, onLoadApprovalPolicy != null) { reloadApprovalPolicy() }

  val busy = uploading || state.agentProfileSaving || modelSaving || proactivitySaving || approvalSaving || resetting
  val currentBusy by rememberUpdatedState(busy)
  val sheetState = rememberModalBottomSheetState(
    skipPartiallyExpanded = true,
    confirmValueChange = { it != SheetValue.Hidden || !currentBusy },
  )

  fun saveProfile(
    appearance: String = agentAppearance,
    naturalModel: String? = selectedNaturalModel,
    higgsVoice: String? = selectedHiggsVoice,
  ) {
    val agent = state.agent ?: return
    if (state.agentLoading || state.agentProfileSaving) return
    onUpdateAgentProfile(
      agentName.trim().ifBlank { agent.displayName },
      appearance,
      naturalModel,
      higgsVoice,
    )
    flashSaved()
  }

  val photoPicker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri ->
    if (uri != null) {
      scope.launch {
        uploading = true
        avatarError = false
        try {
          val image = withContext(Dispatchers.IO) {
            context.contentResolver.openInputStream(uri)?.use { stream ->
              val options = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
              android.graphics.BitmapFactory.decodeStream(stream, null, options)
              options.inJustDecodeBounds = false
              options.inSampleSize = maxOf(1, maxOf(options.outWidth, options.outHeight) / 1024)
              context.contentResolver.openInputStream(uri)?.use {
                android.graphics.BitmapFactory.decodeStream(it, null, options)
              }
            }
          } ?: error("INVALID_ASSISTANT_AVATAR")
          val bytes = java.io.ByteArrayOutputStream().also {
            image.compress(Bitmap.CompressFormat.JPEG, 80, it)
          }.toByteArray()
          require(bytes.size <= 512 * 1024)
          onUploadAvatar(bytes)
          avatarPreview = image
          agentAppearance = "custom"
          appearanceExpanded = false
          saveProfile(appearance = "custom")
        } catch (cancelled: CancellationException) {
          throw cancelled
        } catch (_: Exception) {
          avatarError = true
        } finally {
          uploading = false
        }
      }
    }
  }

  LaunchedEffect(state.gatewayId, state.agent?.agentId, state.agent?.revision) {
    val agent = state.agent ?: return@LaunchedEffect
    selectedNaturalModel = agent.naturalModel
    selectedHiggsVoice = agent.higgsVoice
    agentName = agent.displayName
    agentAppearance = agent.appearance
    messageReactionsEnabled = agent.messageReactionsEnabled == true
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
  val closeSubPage = { if (!modelSaving && !proactivitySaving && !approvalSaving) subPage = AssistantProfileSubPage.None }

  if (showResetDialog && onResetConversation != null) {
    XopcConfirmDialog(
      onDismiss = { if (!resetting) showResetDialog = false },
      onConfirm = {
        if (resetting) return@XopcConfirmDialog
        resetting = true
        scope.launch {
          try {
            val ok = onResetConversation()
            showResetDialog = false
            if (ok) {
              xopcShowToast(context, R.string.assistant_profile_reset_done)
              onDismiss()
            } else {
              xopcShowToast(context, R.string.assistant_profile_reset_error)
            }
          } catch (cancelled: CancellationException) {
            throw cancelled
          } catch (_: Exception) {
            showResetDialog = false
            xopcShowToast(context, R.string.assistant_profile_reset_error)
          } finally {
            resetting = false
          }
        }
      },
      title = stringResource(R.string.assistant_profile_reset_title),
      message = stringResource(R.string.assistant_profile_reset_message),
      confirmLabel = stringResource(R.string.assistant_profile_reset_confirm),
      destructive = true,
      confirmEnabled = !resetting,
      confirmTag = "assistant-reset-confirm",
      cancelTag = "assistant-reset-cancel",
    )
  }

  XopcBottomSheet(
    XopcSheetPreset.Large,
    onDismissRequest = closeProfile,
    sheetState = sheetState,
    containerColor = MaterialTheme.colorScheme.background,
    modifier = Modifier.testTag("assistant-profile-sheet"),
  ) {
    val modelLanguage = LocalConfiguration.current.locales[0].language
    val selection = modelSelection
    val model = selection?.models?.firstOrNull { it.id == selection.selectedId }
    val voiceSettings = state.bosonVoiceSettings
    val defaultModel = voiceSettings?.defaultModel
    val effectiveModelId = selectedNaturalModel ?: defaultModel
    val isHiggsEffective = effectiveModelId == HIGGS_REALTIME_REF
    val voiceModels = voiceSettings?.resolvedModels.orEmpty()
    val effectiveModel = voiceModels.firstOrNull { it.id == effectiveModelId }
    val conversationOnlyTag = stringResource(R.string.assistant_profile_call_model_conversation_only)
    val unavailableTag = stringResource(R.string.assistant_profile_call_model_unavailable)
    val followSystemLabel = buildString {
      append(stringResource(R.string.assistant_profile_call_follow_system))
      if (defaultModel != null) {
        append(" · ")
        append(if (defaultModel == HIGGS_REALTIME_REF) "Higgs Realtime" else voiceSettings.legacyModelLabel ?: defaultModel)
      }
    }
    val selectedModelLabel = when (val chosen = selectedNaturalModel) {
      null -> followSystemLabel
      HIGGS_REALTIME_REF -> "Higgs Realtime"
      else -> voiceModels.firstOrNull { it.id == chosen }?.let { option ->
        if (option.tools == false) "${option.name} · $conversationOnlyTag" else option.name
      } ?: "$chosen · $unavailableTag"
    }
    val modelDefaultVoiceLabel = stringResource(R.string.assistant_profile_higgs_voice_default)
    val selectedVoiceLabel = when (val chosen = selectedHiggsVoice) {
      null -> {
        val sysVoice = voiceSettings?.voice?.let { if (it == "default") modelDefaultVoiceLabel else it }
        val base = stringResource(R.string.assistant_profile_higgs_voice_follow_system)
        if (sysVoice != null) "$base · $sysVoice" else base
      }
      "default" -> modelDefaultVoiceLabel
      else -> chosen
    }

    when (subPage) {
      AssistantProfileSubPage.Model -> AssistantProfileModelSubPage(
        query = query,
        onQueryChange = { query = it },
        selection = selection,
        modelLanguage = modelLanguage,
        modelError = modelError,
        modelSaving = modelSaving,
        modelBusy = modelBusy,
        onRetry = { scope.launch { reloadModels() } },
        onSelect = { option ->
          if (option.id == selection?.selectedId) closeSubPage() else saveModel(option)
        },
        onBack = closeSubPage,
        onClose = closeProfile,
      )

      AssistantProfileSubPage.CallModel -> AssistantProfileCallModelSubPage(
        voiceSettings = voiceSettings,
        selectedNaturalModel = selectedNaturalModel,
        enabled = !busy && !state.agentLoading,
        onSelect = { chosen ->
          selectedNaturalModel = chosen
          subPage = AssistantProfileSubPage.None
          saveProfile(naturalModel = chosen)
        },
        onBack = closeSubPage,
        onClose = closeProfile,
      )

      AssistantProfileSubPage.Voice -> AssistantProfileVoiceSubPage(
        voiceSettings = voiceSettings,
        selectedHiggsVoice = selectedHiggsVoice,
        enabled = !busy && !state.agentLoading,
        onSelect = { chosen ->
          selectedHiggsVoice = chosen
          subPage = AssistantProfileSubPage.None
          saveProfile(higgsVoice = chosen)
        },
        onBack = closeSubPage,
        onClose = closeProfile,
      )

      AssistantProfileSubPage.Proactivity -> AssistantProfileProactivitySubPage(
        proactivity = proactivity,
        loading = proactivityLoading,
        error = proactivityError,
        saving = proactivitySaving,
        onRetry = { scope.launch { reloadProactivity() } },
        onSelectMode = ::saveProactivityMode,
        onBack = closeSubPage,
        onClose = closeProfile,
      )

      AssistantProfileSubPage.Approval -> AssistantProfileApprovalSubPage(
        policy = approvalPolicy,
        loading = approvalLoading,
        error = approvalError,
        saving = approvalSaving,
        modelBusy = modelBusy,
        onRetry = { scope.launch { reloadApprovalPolicy() } },
        onSelectTier = { tier -> updateApproval(tier = tier, closeAfter = true) },
        onTogglePlan = { enabled -> updateApproval(mode = if (enabled) "plan" else "default", closeAfter = false) },
        onBack = closeSubPage,
        onClose = closeProfile,
      )

      AssistantProfileSubPage.None -> {
        val statusWhisper = when {
          state.agentProfileSaving || uploading -> stringResource(R.string.assistant_profile_saving)
          savedWhisper -> stringResource(R.string.assistant_profile_saved)
          else -> ""
        }
        Column(Modifier.fillMaxWidth().fillMaxHeight(0.90f).imePadding()) {
          XopcSheetHeader(
            title = stringResource(R.string.assistant_profile_title),
            centered = true,
            leadingText = statusWhisper,
            onClose = closeProfile,
            closeEnabled = !busy,
          )
          Column(
            Modifier
              .weight(1f)
              .verticalScroll(rememberScrollState())
              .padding(horizontal = XopcDesignTokens.PagePaddingX)
              .padding(bottom = 28.dp),
          ) {
            AssistantProfileHero(
              agentName = agentName.ifBlank { state.agent?.displayName ?: "Ada" },
              avatar = avatarPreview ?: state.agentAvatar,
              appearance = if (avatarPreview != null) "custom" else agentAppearance,
              avatarLoading = avatarPreview == null && state.agentAvatarLoading,
              appearanceExpanded = appearanceExpanded,
              avatarError = avatarError,
              enabled = !busy && !state.agentLoading,
              motionAllowed = motionAllowed,
              onToggleExpand = { appearanceExpanded = !appearanceExpanded },
              onSelectPreset = { presetId ->
                agentAppearance = presetId
                avatarPreview = null
                appearanceExpanded = false
                saveProfile(appearance = presetId)
              },
              onPickPhoto = { photoPicker.launch("image/*") },
            )

            // Group 1: Basic & Chat
            ProfileInsetGroup {
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .heightIn(min = 50.dp)
                  .padding(horizontal = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
              ) {
                ProfileIconBadge(
                  iconRes = R.drawable.action_settings,
                  containerColor = MaterialTheme.colorScheme.surfaceContainer,
                  contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Text(
                  text = stringResource(R.string.assistant_profile_name_short),
                  style = MaterialTheme.typography.bodyLarge,
                  color = MaterialTheme.colorScheme.onSurface,
                )
                Box(
                  modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 44.dp),
                  contentAlignment = Alignment.CenterEnd,
                ) {
                  BasicTextField(
                    value = agentName,
                    onValueChange = { agentName = it.take(60) },
                    enabled = !busy && !state.agentLoading,
                    singleLine = true,
                    textStyle = MaterialTheme.typography.bodyLarge.copy(
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                      textAlign = TextAlign.End,
                    ),
                    cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = {
                      focusManager.clearFocus()
                      if (pendingName) saveProfile()
                    }),
                    modifier = Modifier
                      .fillMaxWidth()
                      .testTag("assistant-setting-name"),
                  )
                }
              }

              if (onLoadModel != null && onSaveModel != null && gatewayId != null && conversationId != null) {
                ProfileRowDivider()
                when {
                  modelError -> ProfileInlineErrorRow(
                    message = stringResource(R.string.assistant_model_error),
                    retryLabel = stringResource(R.string.assistant_model_retry),
                    enabled = !busy,
                    onRetry = { scope.launch { reloadModels() } },
                  )
                  selection == null -> Box(Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
                    ChatOptionsSkeleton()
                  }
                  selection.models.isEmpty() -> ProfileSingleLineRow(
                    iconRes = R.drawable.action_bolt,
                    iconContainer = MaterialTheme.colorScheme.primaryContainer,
                    iconTint = MaterialTheme.colorScheme.primary,
                    label = stringResource(R.string.assistant_profile_chat_model),
                    value = stringResource(R.string.assistant_profile_no_models),
                    enabled = false,
                    showChevron = false,
                    onClick = {},
                  )
                  else -> ProfileSingleLineRow(
                    iconRes = R.drawable.action_bolt,
                    iconContainer = MaterialTheme.colorScheme.primaryContainer,
                    iconTint = MaterialTheme.colorScheme.primary,
                    label = stringResource(R.string.assistant_profile_chat_model),
                    value = model?.localizedName(modelLanguage) ?: selection.selectedId,
                    enabled = !busy && !modelBusy,
                    tag = "assistant-setting-model",
                    onClick = {
                      query = ""
                      subPage = AssistantProfileSubPage.Model
                    },
                  )
                }
              }

              if (state.agent?.messageReactionsAvailable == true && onUpdateMessageReactions != null) {
                ProfileRowDivider()
                Row(
                  modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 50.dp)
                    .padding(horizontal = 14.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                  ProfileIconBadge(
                    iconRes = R.drawable.action_lightbulb,
                    containerColor = MaterialTheme.colorScheme.surfaceContainer,
                    contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
                  )
                  Text(
                    text = stringResource(R.string.assistant_profile_reactions),
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.weight(1f),
                  )
                  XopcSwitch(
                    checked = messageReactionsEnabled,
                    onCheckedChange = { enabled ->
                      messageReactionsEnabled = enabled
                      onUpdateMessageReactions(enabled)
                      flashSaved()
                    },
                    enabled = !busy && !state.agentLoading,
                    modifier = Modifier.testTag("assistant-setting-message-reactions"),
                  )
                }
              }
            }

            // Group 2: Voice calls
            ProfileSectionHeader(stringResource(R.string.assistant_profile_calls))
            ProfileInsetGroup {
              when {
                voiceSettings == null && state.bosonVoiceError -> ProfileInlineErrorRow(
                  message = stringResource(R.string.assistant_profile_call_models_error),
                  retryLabel = stringResource(R.string.me_retry),
                  enabled = !busy,
                  onRetry = onLoadVoiceSettings,
                )
                voiceSettings == null && state.bosonVoiceLoading -> Box(Modifier.padding(horizontal = 14.dp, vertical = 10.dp)) {
                  ChatOptionsSkeleton()
                }
                voiceSettings != null -> {
                  ProfileSingleLineRow(
                    iconRes = R.drawable.action_waveform,
                    iconContainer = LocalStatusColors.current.successSoft,
                    iconTint = LocalStatusColors.current.success,
                    label = stringResource(R.string.assistant_profile_call_model),
                    value = selectedModelLabel,
                    enabled = !busy && !state.agentLoading,
                    tag = "assistant-setting-call-model",
                    onClick = { subPage = AssistantProfileSubPage.CallModel },
                  )
                  if (isHiggsEffective) {
                    ProfileRowDivider()
                    ProfileSingleLineRow(
                      iconRes = R.drawable.action_speaker,
                      iconContainer = MaterialTheme.colorScheme.surfaceContainer,
                      iconTint = MaterialTheme.colorScheme.onSurfaceVariant,
                      label = stringResource(R.string.assistant_profile_higgs_voice),
                      value = selectedVoiceLabel,
                      enabled = !busy && !state.agentLoading,
                      tag = "assistant-setting-higgs-voice",
                      onClick = { subPage = AssistantProfileSubPage.Voice },
                    )
                  }
                }
              }
            }
            if (effectiveModel?.tools == false) {
              Text(
                text = stringResource(R.string.assistant_profile_call_model_conversation_only_hint),
                style = MaterialTheme.typography.bodySmall,
                color = LocalAttentionColors.current.foreground,
                modifier = Modifier.padding(start = 14.dp, end = 14.dp, top = 6.dp),
              )
            }

            // Group 3: Preferences & memory
            val hasProactivity = onLoadProactivity != null && onSaveProactivity != null
            val hasMemory = onOpenMemory != null
            val hasApproval = onLoadApprovalPolicy != null && onSaveApprovalPolicy != null && conversationId != null
            if (hasProactivity || hasMemory || hasApproval) {
              ProfileSectionHeader(stringResource(R.string.assistant_profile_preferences_section))
              ProfileInsetGroup {
                var needsDivider = false
                if (hasProactivity) {
                  val proactivityValue = when (proactivity?.mode) {
                    "off" -> stringResource(R.string.assistant_profile_proactivity_off)
                    "follow_up" -> stringResource(R.string.assistant_profile_proactivity_follow_up)
                    "balanced" -> stringResource(R.string.assistant_profile_proactivity_balanced)
                    else -> ""
                  }
                  ProfileSingleLineRow(
                    iconRes = R.drawable.action_clock,
                    iconContainer = MaterialTheme.colorScheme.primaryContainer,
                    iconTint = MaterialTheme.colorScheme.primary,
                    label = stringResource(R.string.assistant_profile_proactivity),
                    value = proactivityValue,
                    enabled = !busy,
                    tag = "assistant-setting-proactivity",
                    onClick = {
                      if (proactivity == null && !proactivityLoading) scope.launch { reloadProactivity() }
                      subPage = AssistantProfileSubPage.Proactivity
                    },
                  )
                  needsDivider = true
                }
                if (hasMemory) {
                  if (needsDivider) ProfileRowDivider()
                  ProfileSingleLineRow(
                    iconRes = R.drawable.action_eye,
                    iconContainer = MaterialTheme.colorScheme.secondaryContainer,
                    iconTint = MaterialTheme.colorScheme.onSecondaryContainer,
                    label = stringResource(R.string.assistant_profile_memory),
                    value = "",
                    enabled = !busy,
                    tag = "assistant-setting-memory",
                    onClick = {
                      closeProfile()
                      onOpenMemory.invoke()
                    },
                  )
                  needsDivider = true
                }
                if (hasApproval) {
                  if (needsDivider) ProfileRowDivider()
                  val approvalValue = when (approvalPolicy?.approvalTier) {
                    "ask" -> stringResource(R.string.assistant_profile_approval_ask)
                    "full" -> stringResource(R.string.assistant_profile_approval_full)
                    "auto" -> stringResource(R.string.assistant_profile_approval_auto)
                    else -> ""
                  }
                  ProfileSingleLineRow(
                    iconRes = R.drawable.action_check_circle,
                    iconContainer = LocalAttentionColors.current.fill,
                    iconTint = LocalAttentionColors.current.foreground,
                    label = stringResource(R.string.assistant_profile_approval),
                    value = approvalValue,
                    enabled = !busy,
                    tag = "assistant-setting-approval",
                    onClick = {
                      if (approvalPolicy == null && !approvalLoading) scope.launch { reloadApprovalPolicy() }
                      subPage = AssistantProfileSubPage.Approval
                    },
                  )
                }
              }
            }

            if (state.agentProfileError) {
              Spacer(Modifier.height(14.dp))
              ProfileInsetGroup {
                ProfileInlineErrorRow(
                  message = stringResource(R.string.assistant_profile_save_error),
                  retryLabel = stringResource(R.string.me_retry),
                  enabled = agentName.isNotBlank() && !busy,
                  onRetry = { saveProfile() },
                )
              }
            }

            if (onResetConversation != null && state.agent?.state == "ready") {
              Spacer(Modifier.height(18.dp))
              ProfileInsetGroup {
                Box(
                  modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .clickable(enabled = !busy, role = Role.Button) { showResetDialog = true }
                    .testTag("assistant-setting-reset"),
                  contentAlignment = Alignment.Center,
                ) {
                  Text(
                    text = stringResource(R.string.assistant_profile_reset_conversation),
                    style = MaterialTheme.typography.bodyLarge,
                    fontWeight = FontWeight.Medium,
                    color = MaterialTheme.colorScheme.error,
                  )
                }
              }
            }
          }
        }
      }
    }
  }
}

@Composable
private fun AssistantProfileHero(
  agentName: String,
  avatar: Bitmap?,
  appearance: String,
  avatarLoading: Boolean,
  appearanceExpanded: Boolean,
  avatarError: Boolean,
  enabled: Boolean,
  motionAllowed: Boolean,
  onToggleExpand: () -> Unit,
  onSelectPreset: (String) -> Unit,
  onPickPhoto: () -> Unit,
) {
  val uploadLabel = stringResource(R.string.chat_assistant_upload_avatar)
  Column(
    modifier = Modifier
      .fillMaxWidth()
      .padding(top = 6.dp, bottom = 20.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    AssistantAvatar(
      avatar = avatar,
      appearance = appearance,
      extent = 84.dp,
      active = true,
      loading = avatarLoading,
      modifier = Modifier
        .clip(CircleShape)
        .testTag("assistant-setting-avatar")
        .semantics { contentDescription = uploadLabel }
        .clickable(enabled = enabled, role = Role.Button, onClick = onToggleExpand),
    )
    Spacer(Modifier.height(10.dp))
    Text(
      text = agentName,
      style = MaterialTheme.typography.headlineSmall,
      fontWeight = FontWeight.SemiBold,
      color = MaterialTheme.colorScheme.onSurface,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier.clearAndSetSemantics {},
    )
    Spacer(Modifier.height(8.dp))
    Surface(
      onClick = onToggleExpand,
      enabled = enabled,
      shape = CircleShape,
      color = MaterialTheme.colorScheme.surface,
      modifier = Modifier.testTag("assistant-edit-appearance"),
    ) {
      Text(
        text = stringResource(if (appearanceExpanded) R.string.assistant_profile_done else R.string.assistant_profile_edit_appearance),
        style = MaterialTheme.typography.labelMedium,
        fontWeight = FontWeight.Medium,
        color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.padding(horizontal = 14.dp, vertical = 6.dp),
      )
    }
    AnimatedVisibility(
      visible = appearanceExpanded,
      enter = xopcExpandPanelEnter(motionAllowed, expandFrom = Alignment.Top),
      exit = xopcExpandPanelExit(motionAllowed, shrinkTowards = Alignment.Top),
    ) {
      Surface(
        shape = themedCorners(XopcDesignTokens.RadiusMd),
        color = MaterialTheme.colorScheme.surface,
        modifier = Modifier
          .fillMaxWidth()
          .padding(top = 14.dp),
      ) {
        val presets = listOf(
          "loopi" to R.string.assistant_profile_appearance_loopi,
          "loopi-curious" to R.string.assistant_profile_appearance_curious,
          "loopi-care" to R.string.assistant_profile_appearance_care,
        )
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 8.dp, vertical = 10.dp),
          horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          presets.forEach { (presetId, labelRes) ->
            val selected = appearance == presetId
            Column(
              modifier = Modifier
                .weight(1f)
                .clip(themedCorners(XopcDesignTokens.RadiusSm))
                .background(if (selected) MaterialTheme.colorScheme.primaryContainer else Color.Transparent)
                .clickable(enabled = enabled, role = Role.RadioButton) { onSelectPreset(presetId) }
                .padding(vertical = 8.dp, horizontal = 4.dp)
                .testTag("assistant-appearance-$presetId"),
              horizontalAlignment = Alignment.CenterHorizontally,
              verticalArrangement = Arrangement.spacedBy(5.dp),
            ) {
              AssistantAvatar(null, presetId, 34.dp, active = false)
              Text(
                text = stringResource(labelRes),
                style = MaterialTheme.typography.labelSmall,
                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
          }
          val customSelected = appearance == "custom"
          Column(
            modifier = Modifier
              .weight(1f)
              .clip(themedCorners(XopcDesignTokens.RadiusSm))
              .background(if (customSelected) MaterialTheme.colorScheme.primaryContainer else Color.Transparent)
              .clickable(enabled = enabled, role = Role.Button, onClick = onPickPhoto)
              .padding(vertical = 8.dp, horizontal = 4.dp)
              .testTag("assistant-appearance-custom"),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(5.dp),
          ) {
            Box(
              modifier = Modifier
                .size(34.dp)
                .clip(CircleShape)
                .background(MaterialTheme.colorScheme.surfaceContainer),
              contentAlignment = Alignment.Center,
            ) {
              ActionIcon(
                R.drawable.action_photo,
                size = 16.dp,
                color = if (customSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
            Text(
              text = stringResource(R.string.assistant_profile_appearance_photo),
              style = MaterialTheme.typography.labelSmall,
              fontWeight = if (customSelected) FontWeight.SemiBold else FontWeight.Normal,
              color = if (customSelected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }
      }
    }
    if (avatarError) {
      Spacer(Modifier.height(8.dp))
      Text(
        text = stringResource(R.string.assistant_profile_save_error),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.error,
      )
    }
  }
}

@Composable
private fun AssistantProfileModelSubPage(
  query: String,
  onQueryChange: (String) -> Unit,
  selection: ModelSelection?,
  modelLanguage: String,
  modelError: Boolean,
  modelSaving: Boolean,
  modelBusy: Boolean,
  onRetry: () -> Unit,
  onSelect: (ConversationModel) -> Unit,
  onBack: () -> Unit,
  onClose: () -> Unit,
) {
  Column(Modifier.fillMaxWidth().fillMaxHeight(0.90f).imePadding()) {
    XopcSheetHeader(
      title = stringResource(R.string.assistant_profile_chat_model),
      centered = true,
      onBack = onBack,
      onClose = onClose,
      closeEnabled = !modelSaving,
    )
    Column(
      Modifier
        .weight(1f)
        .padding(horizontal = XopcDesignTokens.PagePaddingX),
      verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      XopcPageSearchField(
        query = query,
        onQueryChange = onQueryChange,
        placeholder = stringResource(R.string.assistant_model_search),
        tag = "assistant-model-search",
        autoFocus = false,
      )
      if (modelError) {
        ProfileInsetGroup {
          ProfileInlineErrorRow(
            message = stringResource(R.string.assistant_model_error),
            retryLabel = stringResource(R.string.assistant_model_retry),
            enabled = !modelSaving,
            onRetry = onRetry,
          )
        }
      } else if (selection == null) {
        XopcListSkeleton(rows = 4)
      } else {
        val canSelect = !modelBusy && !modelSaving
        val matches = selection.models.filter { option ->
          listOf(option.localizedName(modelLanguage), option.name, option.id).any {
            it.contains(query.trim(), ignoreCase = true)
          }
        }
        LazyColumn(Modifier.weight(1f)) {
          if (matches.isEmpty()) {
            item {
              ProfileInsetGroup {
                Text(
                  text = stringResource(if (selection.models.isEmpty()) R.string.assistant_models_empty else R.string.ms_no_match),
                  style = MaterialTheme.typography.bodyMedium,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  modifier = Modifier.padding(16.dp),
                )
              }
            }
          } else {
            item {
              ProfileInsetGroup {
                matches.forEachIndexed { index, option ->
                  if (index > 0) ProfileRowDivider(startPadding = 16.dp)
                  ProfileOptionRow(
                    title = option.localizedName(modelLanguage),
                    subtitle = option.id,
                    selected = option.id == selection.selectedId,
                    enabled = canSelect,
                    tag = "assistant-model-${option.id}",
                    onClick = { onSelect(option) },
                  )
                }
              }
            }
          }
          item {
            Text(
              text = stringResource(R.string.assistant_profile_model_footer),
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.padding(start = 14.dp, end = 14.dp, top = 8.dp, bottom = 24.dp),
            )
          }
        }
      }
    }
  }
}

@Composable
private fun AssistantProfileCallModelSubPage(
  voiceSettings: BosonVoiceSettings?,
  selectedNaturalModel: String?,
  enabled: Boolean,
  onSelect: (String?) -> Unit,
  onBack: () -> Unit,
  onClose: () -> Unit,
) {
  Column(Modifier.fillMaxWidth().fillMaxHeight(0.90f)) {
    XopcSheetHeader(
      title = stringResource(R.string.assistant_profile_call_model),
      centered = true,
      onBack = onBack,
      onClose = onClose,
      closeEnabled = enabled,
    )
    Column(
      Modifier
        .weight(1f)
        .verticalScroll(rememberScrollState())
        .padding(horizontal = XopcDesignTokens.PagePaddingX, vertical = 8.dp),
    ) {
      if (voiceSettings != null) {
        val defaultModel = voiceSettings.defaultModel
        val voiceModels = voiceSettings.resolvedModels
        val conversationOnlyTag = stringResource(R.string.assistant_profile_call_model_conversation_only)
        val unavailableTag = stringResource(R.string.assistant_profile_call_model_unavailable)
        val missingModel = selectedNaturalModel != null &&
          selectedNaturalModel != HIGGS_REALTIME_REF &&
          voiceModels.none { it.id == selectedNaturalModel }
        ProfileInsetGroup {
          ProfileOptionRow(
            title = stringResource(R.string.assistant_profile_call_follow_system),
            subtitle = defaultModel?.let {
              if (it == HIGGS_REALTIME_REF) "Higgs Realtime" else voiceSettings.legacyModelLabel ?: it
            }.orEmpty(),
            selected = selectedNaturalModel == null,
            enabled = enabled,
            tag = "assistant-call-model-inherit",
            onClick = { onSelect(null) },
          )
          voiceModels.forEach { option ->
            ProfileRowDivider(startPadding = 16.dp)
            ProfileOptionRow(
              title = option.name,
              subtitle = if (option.tools == false) conversationOnlyTag else "",
              selected = selectedNaturalModel == option.id,
              enabled = enabled,
              tag = "assistant-call-model-${option.id}",
              onClick = { onSelect(option.id) },
            )
          }
          if (voiceSettings.credentialSource != null || selectedNaturalModel == HIGGS_REALTIME_REF) {
            ProfileRowDivider(startPadding = 16.dp)
            ProfileOptionRow(
              title = "Higgs Realtime",
              subtitle = "",
              selected = selectedNaturalModel == HIGGS_REALTIME_REF,
              enabled = enabled,
              tag = "assistant-call-model-higgs",
              onClick = { onSelect(HIGGS_REALTIME_REF) },
            )
          }
          if (missingModel) {
            val missingId = requireNotNull(selectedNaturalModel)
            ProfileRowDivider(startPadding = 16.dp)
            ProfileOptionRow(
              title = missingId,
              subtitle = unavailableTag,
              selected = true,
              enabled = false,
              tag = "assistant-call-model-missing",
              onClick = onBack,
            )
          }
        }
        Text(
          text = stringResource(R.string.assistant_profile_call_model_conversation_only_hint),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.padding(start = 14.dp, end = 14.dp, top = 8.dp),
        )
      }
    }
  }
}

@Composable
private fun AssistantProfileVoiceSubPage(
  voiceSettings: BosonVoiceSettings?,
  selectedHiggsVoice: String?,
  enabled: Boolean,
  onSelect: (String?) -> Unit,
  onBack: () -> Unit,
  onClose: () -> Unit,
) {
  val modelDefaultVoiceLabel = stringResource(R.string.assistant_profile_higgs_voice_default)
  fun voiceLabel(id: String): String = if (id == "default") modelDefaultVoiceLabel else id
  Column(Modifier.fillMaxWidth().fillMaxHeight(0.90f)) {
    XopcSheetHeader(
      title = stringResource(R.string.assistant_profile_higgs_voice),
      centered = true,
      onBack = onBack,
      onClose = onClose,
      closeEnabled = enabled,
    )
    Column(
      Modifier
        .weight(1f)
        .verticalScroll(rememberScrollState())
        .padding(horizontal = XopcDesignTokens.PagePaddingX, vertical = 8.dp),
    ) {
      if (voiceSettings != null) {
        ProfileInsetGroup {
          ProfileOptionRow(
            title = stringResource(R.string.assistant_profile_higgs_voice_follow_system),
            subtitle = voiceLabel(voiceSettings.voice),
            selected = selectedHiggsVoice == null,
            enabled = enabled,
            tag = "assistant-higgs-voice-inherit",
            onClick = { onSelect(null) },
          )
          HIGGS_REALTIME_VOICES.forEach { voiceId ->
            ProfileRowDivider(startPadding = 16.dp)
            ProfileOptionRow(
              title = voiceLabel(voiceId),
              subtitle = "",
              selected = selectedHiggsVoice == voiceId,
              enabled = enabled,
              tag = "assistant-higgs-voice-$voiceId",
              onClick = { onSelect(voiceId) },
            )
          }
        }
      }
    }
  }
}

@Composable
private fun AssistantProfileProactivitySubPage(
  proactivity: ProactivitySettings?,
  loading: Boolean,
  error: Boolean,
  saving: Boolean,
  onRetry: () -> Unit,
  onSelectMode: (String) -> Unit,
  onBack: () -> Unit,
  onClose: () -> Unit,
) {
  Column(Modifier.fillMaxWidth().fillMaxHeight(0.90f)) {
    XopcSheetHeader(
      title = stringResource(R.string.assistant_profile_proactivity),
      centered = true,
      onBack = onBack,
      onClose = onClose,
      closeEnabled = !saving,
    )
    Column(
      Modifier
        .weight(1f)
        .verticalScroll(rememberScrollState())
        .padding(horizontal = XopcDesignTokens.PagePaddingX, vertical = 8.dp),
    ) {
      when {
        loading && proactivity == null -> XopcListSkeleton(rows = 3)
        error && proactivity == null -> ProfileInsetGroup {
          ProfileInlineErrorRow(
            message = stringResource(R.string.assistant_profile_proactivity_error),
            retryLabel = stringResource(R.string.me_retry),
            enabled = !loading,
            onRetry = onRetry,
          )
        }
        proactivity != null -> {
          val options = listOf(
            Triple("off", R.string.assistant_profile_proactivity_off, R.string.assistant_profile_proactivity_off_desc),
            Triple("follow_up", R.string.assistant_profile_proactivity_follow_up, R.string.assistant_profile_proactivity_follow_up_desc),
            Triple("balanced", R.string.assistant_profile_proactivity_balanced, R.string.assistant_profile_proactivity_balanced_desc),
          )
          ProfileInsetGroup {
            options.forEachIndexed { index, (mode, titleRes, descRes) ->
              if (index > 0) ProfileRowDivider(startPadding = 16.dp)
              ProfileOptionRow(
                title = stringResource(titleRes),
                subtitle = stringResource(descRes),
                selected = proactivity.mode == mode,
                enabled = !saving,
                tag = "assistant-proactivity-mode-$mode",
                onClick = { onSelectMode(mode) },
              )
            }
          }
        }
      }
    }
  }
}

@Composable
private fun AssistantProfileApprovalSubPage(
  policy: SessionInteractionPolicy?,
  loading: Boolean,
  error: Boolean,
  saving: Boolean,
  modelBusy: Boolean,
  onRetry: () -> Unit,
  onSelectTier: (String) -> Unit,
  onTogglePlan: (Boolean) -> Unit,
  onBack: () -> Unit,
  onClose: () -> Unit,
) {
  Column(Modifier.fillMaxWidth().fillMaxHeight(0.90f)) {
    XopcSheetHeader(
      title = stringResource(R.string.assistant_profile_approval),
      centered = true,
      onBack = onBack,
      onClose = onClose,
      closeEnabled = !saving,
    )
    Column(
      Modifier
        .weight(1f)
        .verticalScroll(rememberScrollState())
        .padding(horizontal = XopcDesignTokens.PagePaddingX, vertical = 8.dp),
      verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      when {
        loading && policy == null -> XopcListSkeleton(rows = 3)
        error && policy == null -> ProfileInsetGroup {
          ProfileInlineErrorRow(
            message = stringResource(R.string.assistant_profile_approval_error),
            retryLabel = stringResource(R.string.me_retry),
            enabled = !loading,
            onRetry = onRetry,
          )
        }
        policy != null -> {
          val options = listOf(
            Triple("ask", R.string.assistant_profile_approval_ask, R.string.assistant_profile_approval_ask_desc),
            Triple("auto", R.string.assistant_profile_approval_auto, R.string.assistant_profile_approval_auto_desc),
            Triple("full", R.string.assistant_profile_approval_full, R.string.assistant_profile_approval_full_desc),
          )
          ProfileInsetGroup {
            options.forEachIndexed { index, (tier, titleRes, descRes) ->
              if (index > 0) ProfileRowDivider(startPadding = 16.dp)
              ProfileOptionRow(
                title = stringResource(titleRes),
                subtitle = stringResource(descRes),
                selected = policy.approvalTier == tier,
                enabled = !saving && !modelBusy,
                tag = "assistant-approval-tier-$tier",
                onClick = { onSelectTier(tier) },
              )
            }
          }
          Text(
            text = stringResource(R.string.assistant_profile_approval_footer),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 14.dp),
          )
          ProfileInsetGroup {
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 50.dp)
                .padding(horizontal = 16.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
              Text(
                text = stringResource(R.string.assistant_profile_approval_plan),
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.weight(1f),
              )
              XopcSwitch(
                checked = policy.mode == "plan",
                onCheckedChange = onTogglePlan,
                enabled = !saving && !modelBusy,
                modifier = Modifier.testTag("assistant-approval-plan-toggle"),
              )
            }
          }
        }
      }
    }
  }
}

@Composable
private fun ProfileSectionHeader(title: String) {
  Text(
    text = title,
    style = MaterialTheme.typography.labelMedium,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
    modifier = Modifier.padding(start = 14.dp, top = 18.dp, bottom = 6.dp),
  )
}

@Composable
private fun ProfileInsetGroup(content: @Composable ColumnScope.() -> Unit) {
  Surface(
    shape = themedCorners(XopcDesignTokens.RadiusMd),
    color = MaterialTheme.colorScheme.surface,
    modifier = Modifier.fillMaxWidth(),
  ) {
    Column(Modifier.fillMaxWidth(), content = content)
  }
}

@Composable
private fun ProfileRowDivider(startPadding: Dp = 52.dp) {
  HorizontalDivider(
    modifier = Modifier.padding(start = startPadding),
    thickness = 0.5.dp,
    color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.55f),
  )
}

@Composable
private fun ProfileIconBadge(
  @DrawableRes iconRes: Int,
  containerColor: Color,
  contentColor: Color,
) {
  Box(
    modifier = Modifier
      .size(28.dp)
      .clip(themedCorners(XopcDesignTokens.RadiusXs))
      .background(containerColor),
    contentAlignment = Alignment.Center,
  ) {
    ActionIcon(iconRes, size = 15.dp, color = contentColor)
  }
}

@Composable
private fun ProfileSingleLineRow(
  @DrawableRes iconRes: Int,
  iconContainer: Color,
  iconTint: Color,
  label: String,
  value: String,
  enabled: Boolean,
  onClick: () -> Unit,
  tag: String? = null,
  showChevron: Boolean = true,
) {
  val baseModifier = Modifier
    .fillMaxWidth()
    .heightIn(min = 50.dp)
    .clickable(enabled = enabled, role = Role.Button, onClick = onClick)
    .padding(horizontal = 14.dp)
  Row(
    modifier = if (tag != null) baseModifier.testTag(tag) else baseModifier,
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    ProfileIconBadge(iconRes = iconRes, containerColor = iconContainer, contentColor = iconTint)
    Text(
      text = label,
      style = MaterialTheme.typography.bodyLarge,
      color = MaterialTheme.colorScheme.onSurface,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier.weight(1f),
    )
    if (value.isNotEmpty()) {
      Text(
        text = value,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.widthIn(max = 160.dp),
      )
    }
    if (showChevron) {
      ActionIcon(
        R.drawable.action_chevron_right,
        size = XopcDesignTokens.IconChevron,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
  }
}

@Composable
private fun ProfileOptionRow(
  title: String,
  subtitle: String,
  selected: Boolean,
  enabled: Boolean,
  tag: String,
  onClick: () -> Unit,
) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .heightIn(min = 50.dp)
      .clickable(enabled = enabled, role = Role.RadioButton, onClick = onClick)
      .padding(horizontal = 16.dp, vertical = 11.dp)
      .testTag(tag),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
      Text(
        text = title,
        style = MaterialTheme.typography.bodyLarge,
        color = MaterialTheme.colorScheme.onSurface,
      )
      if (subtitle.isNotEmpty()) {
        Text(
          text = subtitle,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
    }
    if (selected) {
      ActionIcon(
        R.drawable.action_check,
        size = 18.dp,
        color = MaterialTheme.colorScheme.primary,
      )
    }
  }
}

@Composable
private fun ProfileInlineErrorRow(
  message: String,
  retryLabel: String,
  enabled: Boolean,
  onRetry: () -> Unit,
) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .heightIn(min = 52.dp)
      .padding(horizontal = 14.dp, vertical = 8.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(10.dp),
  ) {
    Box(
      modifier = Modifier
        .size(28.dp)
        .clip(themedCorners(XopcDesignTokens.RadiusXs))
        .background(LocalStatusColors.current.dangerSoft),
      contentAlignment = Alignment.Center,
    ) {
      ActionIcon(R.drawable.action_close, size = 14.dp, color = MaterialTheme.colorScheme.error)
    }
    Text(
      text = message,
      style = MaterialTheme.typography.bodyMedium,
      color = MaterialTheme.colorScheme.onSurface,
      modifier = Modifier.weight(1f),
    )
    Surface(
      onClick = onRetry,
      enabled = enabled,
      shape = CircleShape,
      color = MaterialTheme.colorScheme.primaryContainer,
    ) {
      Text(
        text = retryLabel,
        style = MaterialTheme.typography.labelMedium,
        fontWeight = FontWeight.Medium,
        color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
      )
    }
  }
}
