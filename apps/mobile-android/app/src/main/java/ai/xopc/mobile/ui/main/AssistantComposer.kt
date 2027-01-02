package ai.xopc.mobile.ui.main


import ai.xopc.mobile.theme.themedCorners
import ai.xopc.mobile.theme.LocalChatColors

import ai.xopc.mobile.gateway.ComposerPaletteItem

import android.graphics.Bitmap
import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ChatAttachment
import ai.xopc.mobile.gateway.MessageReplyTo
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.scale
import androidx.compose.ui.platform.LocalView
import androidx.compose.foundation.shape.RoundedCornerShape
import kotlin.math.PI
import kotlin.math.sin
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.Image
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.TextButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.lazy.items
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.produceState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.selected
import androidx.compose.foundation.clickable
import androidx.compose.foundation.lazy.grid.items
import kotlinx.coroutines.flow.first

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun DraftAttachmentStrip(items: List<ChatAttachment>, scopeKey: String?, tagPrefix: String,
  canRemove: Boolean, onRemove: (String) -> Unit,
  onPreviewImage: suspend (ChatAttachment) -> Bitmap?,
  onPreviewFile: suspend (ChatAttachment) -> ByteArray?) {
  var previewId by remember(scopeKey) { mutableStateOf<String?>(null) }
  val previewItem = items.firstOrNull { it.id == previewId && it.type == "image" }
  val previewFile = items.firstOrNull { it.id == previewId && it.type == "document" }
  val previewLabel = stringResource(R.string.assistant_attachment_preview)
  val removeLabel = stringResource(R.string.assistant_attachment_remove)
  if (items.isNotEmpty()) {
    val attachmentScroll = rememberScrollState()
    Row(modifier = Modifier.fillMaxWidth().claimSidebarRightSwipe(attachmentScroll.value > 0).horizontalScroll(attachmentScroll)
      .padding(bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp),
      verticalAlignment = Alignment.CenterVertically) {
      items.forEach { item ->
        if (item.type == "image") {
          val loaded by produceState<Pair<Boolean, Bitmap?>>(false to null,
            scopeKey, item.id, item.size) {
            value = true to runCatching { onPreviewImage(item) }.getOrNull()
          }
          Box(modifier = Modifier.size(96.dp).clip(themedCorners(12))
            .background(MaterialTheme.colorScheme.surfaceContainerHigh)
            .clickable { previewId = item.id }
            .semantics { contentDescription = "$previewLabel: ${item.name}" }
            .testTag("$tagPrefix-attachment-${item.id}")) {
            if (loaded.second != null) Image(loaded.second!!.asImageBitmap(),
              contentDescription = null, modifier = Modifier.fillMaxSize()
                .testTag("$tagPrefix-attachment-thumbnail-${item.id}"),
              contentScale = ContentScale.Crop)
            else Box(Modifier.fillMaxSize().padding(8.dp), contentAlignment = Alignment.Center) {
              if (!loaded.first) BrandLoadingIndicator(Modifier.size(24.dp))
              else Text(item.name, style = MaterialTheme.typography.labelSmall, maxLines = 3,
                overflow = TextOverflow.Ellipsis)
            }
            TextButton(onClick = { onRemove(item.id) }, enabled = canRemove,
              modifier = Modifier.align(Alignment.TopEnd).size(34.dp)
                .background(Color.Black.copy(alpha = 0.7f), CircleShape)
                .semantics { contentDescription = "$removeLabel: ${item.name}" }
                .testTag("$tagPrefix-attachment-remove-${item.id}"),
              contentPadding = PaddingValues(0.dp)) {
              ActionIcon(R.drawable.action_close, size = 14.dp, color = Color.White)
            }
          }
        } else {
          Row(modifier = Modifier.heightIn(min = 48.dp).clip(themedCorners(12))
            .background(MaterialTheme.colorScheme.surfaceContainerHigh)
            .clickable { previewId = item.id }.padding(start = 12.dp)
            .testTag("$tagPrefix-attachment-${item.id}"),
            verticalAlignment = Alignment.CenterVertically) {
            Text(item.name, modifier = Modifier.widthIn(max = 148.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
            TextButton(onClick = { onRemove(item.id) }, enabled = canRemove,
              modifier = Modifier.testTag("$tagPrefix-attachment-remove-${item.id}")) {
              Text(stringResource(R.string.assistant_attachment_remove))
            }
          }
        }
      }
    }
  }
  if (previewItem != null) {
    MobilePreviewSheet(onClose = { previewId = null },
      modifier = Modifier.testTag("$tagPrefix-attachment-preview")) {
      val loaded by produceState<Pair<Boolean, Bitmap?>>(false to null,
        scopeKey, previewItem.id, previewItem.size) {
        value = true to runCatching { onPreviewImage(previewItem) }.getOrNull()
      }
      PreviewHeader(previewItem.name, onClose = { previewId = null })
      Box(modifier = Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
        if (loaded.second != null) Image(loaded.second!!.asImageBitmap(),
          contentDescription = previewItem.name, modifier = Modifier.fillMaxSize()
            .testTag("$tagPrefix-attachment-preview-image"), contentScale = ContentScale.Fit)
        else if (!loaded.first) BrandLoadingIndicator(modifier = Modifier.fillMaxWidth())
        else Text(stringResource(R.string.assistant_attachment_preview_unavailable),
          modifier = Modifier.padding(horizontal = XopcDesignTokens.PagePaddingX),
          color = MaterialTheme.colorScheme.onSurfaceVariant)
      }
    }
  }
  if (previewFile != null) {
    MobilePreviewSheet(onClose = { previewId = null },
      modifier = Modifier.testTag("$tagPrefix-file-preview")) {
      val loaded by produceState<Pair<Boolean, ByteArray?>>(false to null, scopeKey, previewFile.id) {
        value = true to runCatching { onPreviewFile(previewFile) }.getOrNull()
      }
      PreviewHeader(previewFile.name, onClose = { previewId = null })
      Box(Modifier.weight(1f).fillMaxWidth(),
        contentAlignment = Alignment.Center) {
        if (!loaded.first) BrandLoadingIndicator()
        else if (loaded.second != null) FilePreviewContent(previewFile.name, previewFile.mimeType, loaded.second!!,
          modifier = Modifier.fillMaxSize())
        else Text(stringResource(R.string.message_preview_unavailable),
          modifier = Modifier.padding(horizontal = XopcDesignTokens.PagePaddingX))
      }
    }
  }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun AssistantComposer(connection: ConnectionUiState, composerValue: TextFieldValue,
  onComposerValueChange: (TextFieldValue) -> Unit, composerFocus: FocusRequester,
  actionsOpen: Boolean, onActionsOpenChange: (Boolean) -> Unit,
  onRemoveDraftRef: (String, String) -> Unit, onRemoveDraftAttachment: (String) -> Unit,
  onPreviewImage: suspend (String, ChatAttachment) -> Bitmap?,
  onPreviewFile: suspend (String, ChatAttachment) -> ByteArray?,
  onSendMessage: () -> Unit, onStopRun: () -> Unit,
  voiceMode: Boolean, voiceHeld: Boolean, voiceBusy: Boolean, voicePhase: String,
  voiceError: String, voiceDestination: String, voiceSeconds: Int,
  onVoiceToggle: () -> Unit, onVoiceStart: () -> Boolean,
  onVoiceMove: (Float, Float) -> Unit, onVoiceFinish: (String) -> Unit,
  onVoiceCancel: () -> Unit, onVoiceRetry: () -> Unit,
  onDismissVoiceError: () -> Unit, onDismissError: () -> Unit,
  onObserveSuggestion: (String?) -> Unit,
  onLoadComposerPalette: suspend (String) -> List<ComposerPaletteItem>, rootChat: Boolean,
  onFocusChange: (Boolean) -> Unit = {},
  onClearDraftReplyTo: () -> Unit = {}) {
  val focusManager = LocalFocusManager.current
  val keyboardController = LocalSoftwareKeyboardController.current
  val density = LocalDensity.current
  val imeInsets = WindowInsets.ime
  val latestImeVisible by rememberUpdatedState(WindowInsets.isImeVisible)
  val imeOccupying by remember(density, imeInsets) {
    derivedStateOf { shouldTreatImeAsOccupying(latestImeVisible, imeInsets.getBottom(density)) }
  }
  var composerFocused by remember { mutableStateOf(false) }
  var sawImeWhileFocused by remember { mutableStateOf(false) }
  LaunchedEffect(composerFocused, imeOccupying) {
    if (!composerFocused) {
      sawImeWhileFocused = false
    } else if (imeOccupying) {
      sawImeWhileFocused = true
    } else if (sawImeWhileFocused) {
      sawImeWhileFocused = false
      focusManager.clearFocus(force = false)
    }
  }
  val showVoicePad = voiceMode || voicePhase != "idle"
  val hasPayload = composerValue.text.isNotBlank() || connection.draftRefs.isNotEmpty() ||
    connection.draftAttachments.isNotEmpty()
  val expandedComposer = (composerFocused && imeOccupying && !showVoicePad) ||
    (composerFocused && connection.draftReplyTo != null && !showVoicePad) ||
    composerValue.text.isNotEmpty() || connection.draftRefs.isNotEmpty() || connection.draftAttachments.isNotEmpty()
  val showRootVoiceToggle = showVoicePad || !hasPayload || expandedComposer
  val voiceToggleDisabled = voiceBusy || voicePhase != "idle"
  val lifecycleOwner = LocalLifecycleOwner.current
  var foreground by remember(lifecycleOwner) {
    mutableStateOf(lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED))
  }
  DisposableEffect(lifecycleOwner) {
    val observer = LifecycleEventObserver { _, _ ->
      foreground = lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
    }
    lifecycleOwner.lifecycle.addObserver(observer)
    onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
  }
  val locale = if (LocalConfiguration.current.locales[0]?.language == "zh") "zh" else "en"
  val canSuggest = foreground && connection.canSuggestNextTurn() && !showVoicePad && !actionsOpen &&
    composerValue.text.isEmpty() && composerValue.composition == null
  DisposableEffect(canSuggest, connection.profile?.gatewayId, connection.selectedConversationId,
    connection.historyTranscriptId, connection.selectedModelId, connection.selectedAgentId, locale) {
    if (canSuggest) onObserveSuggestion(locale)
    onDispose { if (canSuggest) onObserveSuggestion(null) }
  }
  val toggleActions: () -> Unit = {
    if (!actionsOpen) {
      focusManager.clearFocus(force = true)
      keyboardController?.hide()
    }
    onActionsOpenChange(!actionsOpen)
  }
  Column(modifier = Modifier.fillMaxWidth()) {
    val feedback = when {
      connection.sendError -> when {
        connection.sendErrorDetail != null -> stringResource(R.string.assistant_send_rejected_detail, connection.sendErrorDetail)
        connection.sendRejected -> stringResource(R.string.assistant_send_rejected)
        else -> stringResource(R.string.assistant_send_error)
      }
      connection.attachmentError -> stringResource(R.string.assistant_attachment_error)
      else -> ""
    }
    ComposerFeedback(feedback, onDismissError, Modifier.testTag("assistant-attachment-error"),
      scopeKey = connection.profile?.gatewayId to connection.selectedConversationId)
    if (connection.attachmentLoading) BrandLoadingIndicator(modifier = Modifier.fillMaxWidth()
      .testTag("assistant-attachment-loading"))
    ComposerFeedback(voiceError, onDismissVoiceError, Modifier.testTag("assistant-voice-error"), autoDismiss = false)
    if (connection.pendingDeleteId == connection.selectedConversationId) {
      Text(stringResource(R.string.conversations_pending_delete), color = MaterialTheme.colorScheme.error)
    }
    Column(modifier = Modifier.fillMaxWidth().heightIn(max = 152.dp)
      .verticalScroll(rememberScrollState())) {
    connection.draftRefs.forEach { ref ->
      Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        val kindLabel = when (ref.kind) {
          "note" -> stringResource(R.string.assistant_action_reference_note)
          "task" -> stringResource(R.string.assistant_action_reference_task)
          else -> stringResource(R.string.assistant_assertion_ref)
        }
        Text(kindLabel + " · " + ref.title.ifBlank { ref.sourceId },
          modifier = Modifier.weight(1f).testTag("assistant-ref-${ref.kind}-${ref.sourceId}"),
          style = MaterialTheme.typography.bodySmall, maxLines = 1,
          overflow = TextOverflow.Ellipsis, color = MaterialTheme.colorScheme.onSurfaceVariant)
        TextButton(onClick = { onRemoveDraftRef(ref.kind, ref.sourceId) },
          enabled = !connection.sending,
          modifier = Modifier.testTag("assistant-remove-ref-${ref.kind}-${ref.sourceId}")) {
          Text(stringResource(R.string.assistant_remove_ref))
        }
      }
    }
    DraftAttachmentStrip(connection.draftAttachments,
      "${connection.profile?.gatewayId}:${connection.selectedConversationId}", "assistant",
      !connection.attachmentLoading && !connection.sending,
      onRemoveDraftAttachment,
      { item -> connection.selectedConversationId?.let { onPreviewImage(it, item) } },
      { item -> connection.selectedConversationId?.let { onPreviewFile(it, item) } })
    }
    ComposerPaletteSuggestions(composerValue, composerFocused && !showVoicePad && !actionsOpen,
      connection.profile?.gatewayId, locale, onLoadComposerPalette, onComposerValueChange,
      skillsRevision = connection.skillsSyncRevision)
    val assistant = connection.me.agent?.takeIf {
      it.state == "ready" && it.conversationId == connection.selectedConversationId
    }
    val composerScheme = MaterialTheme.colorScheme
    ChatComposerShell(
      expanded = expandedComposer,
      surfaceColor = if (actionsOpen) Color.Transparent else floatingPillSurfaceColor(composerScheme),
      shellTag = "assistant-composer-shell",
      header = {
        val activeReply = connection.draftReplyTo
        var lastReply by remember(connection.selectedConversationId) { mutableStateOf<MessageReplyTo?>(null) }
        if (activeReply != null) lastReply = activeReply
        val replyMotionAllowed = rememberMotionAllowed()
        val activeAgentId = connection.selectedAgentId.ifBlank { connection.defaultAgentId }
        val fallbackReplyAssistantName = assistant?.displayName
          ?: connection.agents.firstOrNull { it.id == activeAgentId }?.let { agentDisplayName(it) }
        AnimatedVisibility(
          visible = activeReply != null,
          enter = xopcExpandPanelEnter(replyMotionAllowed, Alignment.Bottom),
          exit = xopcExpandPanelExit(replyMotionAllowed, Alignment.Bottom),
          label = "composer-reply-bar",
        ) {
          val shownReply = activeReply ?: lastReply
          if (shownReply != null) {
            ComposerReplyPreviewBar(
              replyTo = shownReply,
              fallbackAssistantName = fallbackReplyAssistantName,
              enabled = !connection.sending,
              onClear = onClearDraftReplyTo,
            )
          }
        }
      },
      leadingAction = {
        if (rootChat) AssistantAddAction(connection, actionsOpen, toggleActions, voiceBusy || voiceHeld)
        else VoiceInputToggle(voiceMode, voiceToggleDisabled, onVoiceToggle)
      },
      inputSlot = {
        if (showVoicePad) {
          VoiceInputPad(Modifier.weight(1f), voiceHeld, voiceBusy, voicePhase,
            voiceDestination, voiceSeconds, onVoiceStart, onVoiceMove, onVoiceFinish,
            onVoiceCancel, onVoiceRetry)
        } else BasicTextField(value = composerValue, onValueChange = onComposerValueChange,
          modifier = Modifier.weight(1f).heightIn(min = 48.dp).focusRequester(composerFocus)
            .onFocusChanged {
              composerFocused = it.isFocused
              onFocusChange(it.isFocused)
              if (it.isFocused) onActionsOpenChange(false)
            }
            .padding(horizontal = 12.dp, vertical = 10.dp).testTag("assistant-input"),
          textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface),
          maxLines = 5, enabled = !connection.historyLoading &&
            !connection.isConversationDeleting(connection.selectedConversationId),
          decorationBox = { innerTextField ->
            Box(contentAlignment = Alignment.CenterStart) {
              if (composerValue.text.isEmpty()) Text(
                when {
                  connection.draftReplyTo != null -> stringResource(R.string.chat_reply_input_hint)
                  assistant != null -> stringResource(R.string.chat_ask_assistant, assistant.displayName)
                  else -> stringResource(R.string.assistant_input_hint)
                },
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis)
              innerTextField()
            }
          })
      },
      trailingActions = {
        if (!rootChat) AssistantAddAction(connection, actionsOpen, toggleActions, voiceBusy || voiceHeld)
        else if (showRootVoiceToggle) VoiceInputToggle(voiceMode, voiceToggleDisabled, onVoiceToggle)
        AssistantComposerButtons(connection, onSendMessage, onStopRun, voiceBusy || voiceHeld, showVoicePad,
          allowStop = assistant == null)
      },
    )
  }
}

/** Shared composer pill shell used by both main chat and side chat so sizing, corners, and expansion stay identical. */
@Composable
internal fun ChatComposerShell(
  expanded: Boolean,
  surfaceColor: Color = floatingPillSurfaceColor(MaterialTheme.colorScheme),
  shellTag: String,
  header: @Composable () -> Unit = {},
  leadingAction: @Composable () -> Unit,
  inputSlot: @Composable RowScope.() -> Unit,
  trailingActions: @Composable () -> Unit,
) {
  val composerMotionAllowed = rememberMotionAllowed()
  Surface(
    shape = themedCorners(XopcDesignTokens.RadiusComposer),
    color = surfaceColor,
    modifier = Modifier
      .fillMaxWidth()
      .animateContentSize(
        animationSpec = if (composerMotionAllowed) XopcMotionTokens.composerIntSizeSpring() else snap(),
      )
      .testTag(shellTag),
  ) {
    Column(modifier = Modifier.fillMaxWidth()) {
      header()
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .heightIn(min = ROOT_DOCK_CONTROL_HEIGHT)
          .padding(horizontal = 4.dp),
        verticalAlignment = if (!expanded) Alignment.CenterVertically else Alignment.Bottom,
      ) {
        if (!expanded) {
          leadingAction()
        }
        inputSlot()
        if (!expanded) {
          trailingActions()
        }
      }
      if (expanded) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = COMPOSER_ACTION_TOUCH_HEIGHT)
            .padding(start = 4.dp, end = 4.dp),
          horizontalArrangement = Arrangement.End,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          leadingAction()
          Spacer(Modifier.weight(1f))
          trailingActions()
        }
      }
    }
  }
}

@Composable
internal fun VoiceInputPad(modifier: Modifier, voiceHeld: Boolean, voiceBusy: Boolean,
  voicePhase: String, voiceDestination: String, voiceSeconds: Int,
  onVoiceStart: () -> Boolean, onVoiceMove: (Float, Float) -> Unit,
  onVoiceFinish: (String) -> Unit, onVoiceCancel: () -> Unit, onVoiceRetry: () -> Unit) {
  val holdLabel = stringResource(R.string.voice_input_hold)
  val density = LocalDensity.current
  val view = LocalView.current
  val motionAllowed = rememberMotionAllowed()
  val scheme = MaterialTheme.colorScheme
  val currentVoiceStart by rememberUpdatedState(onVoiceStart)
  val currentVoiceMove by rememberUpdatedState(onVoiceMove)
  val currentVoiceFinish by rememberUpdatedState(onVoiceFinish)
  val currentVoiceCancel by rememberUpdatedState(onVoiceCancel)
  val isCancel = voiceHeld && voiceDestination == "cancel"
  val isText = voiceHeld && voiceDestination == "text"
  val ribbonColor by animateColorAsState(
    targetValue = if (isCancel) scheme.errorContainer else scheme.surfaceContainerHigh,
    animationSpec = tween(xopcMotionDuration(XopcMotionTokens.MicroMs, motionAllowed)),
    label = "voice-ribbon-bg",
  )
  val touchBg by animateColorAsState(
    targetValue = when {
      !voiceHeld -> scheme.surfaceContainerLow
      isCancel -> scheme.errorContainer
      else -> scheme.primaryContainer.copy(alpha = 0.72f)
    },
    animationSpec = tween(xopcMotionDuration(XopcMotionTokens.MicroMs, motionAllowed)),
    label = "voice-pad-bg",
  )
  val cancelScale by animateFloatAsState(
    targetValue = if (isCancel) 1.12f else 1f,
    animationSpec = if (motionAllowed) XopcMotionTokens.composerSpring() else snap(),
    label = "voice-cancel-scale",
  )
  val textScale by animateFloatAsState(
    targetValue = if (isText) 1.12f else 1f,
    animationSpec = if (motionAllowed) XopcMotionTokens.composerSpring() else snap(),
    label = "voice-text-scale",
  )
  Column(modifier, verticalArrangement = Arrangement.spacedBy(6.dp)) {
    AnimatedVisibility(
      visible = voiceHeld,
      enter = fadeIn(tween(xopcMotionDuration(XopcMotionTokens.MicroMs, motionAllowed), easing = XopcMotionTokens.StandardEasing)),
      exit = fadeOut(tween(xopcMotionDuration(XopcMotionTokens.MicroMs, motionAllowed), easing = XopcMotionTokens.StandardEasing)),
      label = "voice-recording-ribbon",
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(top = 4.dp)
          .clip(themedCorners(14))
          .background(ribbonColor)
          .padding(horizontal = 12.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.SpaceBetween,
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Box(
          modifier = Modifier
            .size(34.dp)
            .scale(cancelScale)
            .clip(CircleShape)
            .background(if (isCancel) scheme.error.copy(alpha = 0.16f) else scheme.surface)
            .alpha(if (isText) 0.4f else 1f),
          contentAlignment = Alignment.Center,
        ) {
          Icon(
            painterResource(R.drawable.action_close),
            contentDescription = stringResource(R.string.voice_input_release_cancel),
            modifier = Modifier.size(16.dp),
            tint = if (isCancel) scheme.error else scheme.onSurfaceVariant,
          )
        }
        Column(
          modifier = Modifier.weight(1f).padding(horizontal = 8.dp),
          horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          VoiceWaveformBars(
            active = voiceHeld && motionAllowed,
            tint = if (isCancel) scheme.error else scheme.primary,
          )
          Text(
            text = "%02d:%02d".format(voiceSeconds / 60, voiceSeconds % 60),
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.SemiBold,
            color = if (isCancel) scheme.error else scheme.primary,
          )
        }
        Box(
          modifier = Modifier
            .size(34.dp)
            .scale(textScale)
            .clip(CircleShape)
            .background(if (isText) scheme.primary.copy(alpha = 0.16f) else scheme.surface)
            .alpha(if (isCancel) 0.4f else 1f),
          contentAlignment = Alignment.Center,
        ) {
          Icon(
            painterResource(R.drawable.material_description),
            contentDescription = stringResource(R.string.voice_input_release_text),
            modifier = Modifier.size(16.dp),
            tint = if (isText) scheme.primary else scheme.onSurfaceVariant,
          )
        }
      }
    }
    if (voicePhase == "ready" && !voiceBusy) Row(modifier = Modifier.fillMaxWidth().height(48.dp),
      verticalAlignment = Alignment.CenterVertically) {
      TextButton(onClick = { onVoiceCancel() }, modifier = Modifier.weight(1f)
        .testTag("assistant-voice-cancel")) { Text(stringResource(R.string.progress_cancel)) }
      TextButton(onClick = { onVoiceRetry() }, modifier = Modifier.weight(1f)
        .testTag("assistant-voice-retry")) { Text(stringResource(R.string.voice_input_retry)) }
    } else Box(modifier = Modifier.fillMaxWidth().height(48.dp)
      .pointerInput(voiceBusy) {
        awaitEachGesture {
          val down = awaitFirstDown(requireUnconsumed = false)
          if (!currentVoiceStart()) return@awaitEachGesture
          XopcHaptics.selection(view)
          var destination = "send"
          var released = false
          do {
            val event = awaitPointerEvent()
            val change = event.changes.firstOrNull { it.id == down.id }
            if (change == null) break
            val dx = (change.position.x - down.position.x) / density.density
            val dy = (change.position.y - down.position.y) / density.density
            val next = voiceRecordingDestination(dx, dy, destination)
            if (next != destination) {
              destination = next
            }
            currentVoiceMove(dx, dy)
            released = !change.pressed
          } while (!released)
          if (released) {
            currentVoiceFinish(destination)
          } else {
            currentVoiceCancel()
          }
        }
      }
      .scale(if (voiceHeld) 0.985f else 1f)
      .clip(themedCorners(14))
      .background(touchBg)
      .semantics { contentDescription = holdLabel }
      .testTag("assistant-voice-record"), contentAlignment = Alignment.Center) {
      Row(
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Icon(
          painterResource(if (voiceHeld) R.drawable.action_waveform else R.drawable.action_microphone),
          contentDescription = null,
          modifier = Modifier.size(18.dp),
          tint = when {
            isCancel -> scheme.error
            voiceHeld -> scheme.primary
            else -> scheme.onSurfaceVariant
          },
        )
        Text(when {
          voiceBusy -> stringResource(R.string.voice_input_working)
          voiceDestination == "cancel" -> stringResource(R.string.voice_input_release_cancel)
          voiceDestination == "text" -> stringResource(R.string.voice_input_release_text)
          voiceHeld -> stringResource(R.string.voice_input_release_send)
          else -> stringResource(R.string.voice_input_hold)
        }, style = MaterialTheme.typography.titleSmall,
          fontWeight = FontWeight.SemiBold,
          color = if (isCancel) scheme.error else scheme.onSurface)
      }
    }
  }
}

@Composable
private fun VoiceWaveformBars(active: Boolean, tint: Color, barCount: Int = 18) {
  val phase = if (active) {
    val transition = rememberInfiniteTransition(label = "voice-waveform")
    val animated by transition.animateFloat(
      initialValue = 0f,
      targetValue = (2.0 * PI).toFloat(),
      animationSpec = infiniteRepeatable(
        animation = tween(durationMillis = 920, easing = LinearEasing),
        repeatMode = RepeatMode.Restart,
      ),
      label = "voice-waveform-phase",
    )
    animated
  } else 0f
  Row(
    modifier = Modifier.height(22.dp),
    horizontalArrangement = Arrangement.spacedBy(3.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    for (index in 0 until barCount) {
      val centerWeight = 1f - kotlin.math.abs((index - (barCount - 1) / 2f) / (barCount / 2f)) * 0.45f
      val wave = if (active) {
        ((sin(phase + index * 0.62f) * 0.5 + 0.5) * 0.65 + (sin(phase * 2f - index * 0.35f) * 0.5 + 0.5) * 0.35).toFloat()
      } else {
        0.28f
      }
      val barHeight = (5f + wave * centerWeight * 16f).coerceIn(5f, 21f)
      Box(
        modifier = Modifier
          .width(2.5.dp)
          .height(barHeight.dp)
          .clip(CircleShape)
          .background(tint),
      )
    }
  }
}

internal fun voiceRecordingDestination(dx: Float, dy: Float, current: String): String {
  if (current == "cancel" && dy < -52 && dx < -24) return "cancel"
  if (current == "text" && dy < -52 && dx > 24) return "text"
  return when {
    dy < -72 && dx < -40 -> "cancel"
    dy < -72 && dx > 40 -> "text"
    else -> "send"
  }
}

@Composable
internal fun VoiceCallToggle(label: Int, icon: Int, active: Boolean, enabled: Boolean, tag: String, onClick: () -> Unit) {
  val colors = MaterialTheme.colorScheme
  TextButton(onClick = onClick, enabled = enabled, contentPadding = PaddingValues(4.dp),
    modifier = Modifier.testTag(tag).semantics { selected = active }) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
      Box(Modifier.size(44.dp).background(
        if (active) colors.primary else colors.surfaceContainerHigh, CircleShape),
        contentAlignment = Alignment.Center) {
        Icon(painterResource(icon), contentDescription = null, modifier = Modifier.size(22.dp),
          tint = if (active) colors.onPrimary else colors.onSurface)
      }
      Text(stringResource(label), fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal)
    }
  }
}

@Composable
internal fun VoiceInputToggle(active: Boolean, disabled: Boolean, onClick: () -> Unit,
  tag: String = "assistant-voice-toggle") {
  val label = stringResource(if (active) R.string.voice_input_keyboard else R.string.assistant_action_voice)
  IconButton(onClick = onClick, enabled = !disabled,
    modifier = Modifier.size(COMPOSER_ACTION_TOUCH_HEIGHT).semantics {
      contentDescription = label
    }.testTag(tag)) {
    Icon(
      painterResource(if (active) R.drawable.sidebar_compose else R.drawable.action_microphone),
      contentDescription = null,
      tint = MaterialTheme.colorScheme.primary,
      modifier = Modifier.size(22.dp),
    )
  }
}

@Composable
internal fun AssistantActionPanel(canReference: Boolean, onOpenReference: (String) -> Unit,
  canPick: Boolean, onPick: (String) -> Unit,
  canSwitchAgent: Boolean, onOpenAgentPicker: () -> Unit,
  showsSchedule: Boolean = false, onOpenSchedule: () -> Unit = {},
  showsSideChat: Boolean = false, onOpenSideChat: () -> Unit = {},
  showsVoiceCall: Boolean = false, canStartVoiceCall: Boolean = false, onStartVoiceCall: () -> Unit = {}) {
  val actionRows = listOfNotNull(
    Triple(R.string.assistant_action_photos, R.drawable.action_photo, "photos"),
    Triple(R.string.assistant_action_camera, R.drawable.action_camera, "camera"),
    Triple(R.string.assistant_action_local_files, R.drawable.action_folder, "local-files"),
    Triple(R.string.assistant_action_reference, R.drawable.action_link, "reference"),
    Triple(R.string.assistant_action_switch_agent, R.drawable.tab_assistant, "switch-agent").takeIf { canSwitchAgent },
    Triple(R.string.assistant_action_voice_natural, R.drawable.action_call, "voice-call").takeIf { showsVoiceCall },
    Triple(R.string.chat_schedule_action_label, R.drawable.action_clock, "chat-schedule").takeIf { showsSchedule },
    Triple(R.string.side_chat_title, R.drawable.chat_dock_conversations, "side-chat").takeIf { showsSideChat },
  ).chunked(4)
  Column(Modifier.fillMaxWidth().padding(horizontal = 6.dp).padding(top = 2.dp, bottom = 10.dp)
    .testTag("assistant-action-panel"), verticalArrangement = Arrangement.spacedBy(4.dp)) {
    actionRows.forEach { row ->
      Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        row.forEach { (label, icon, id) ->
          val enabled = when (id) {
            "chat-schedule" -> showsSchedule
            "side-chat" -> showsSideChat
            "switch-agent" -> canSwitchAgent
            "voice-call" -> canStartVoiceCall
            "reference" -> canReference
            else -> canPick
          }
          TextButton(onClick = {
            when (id) {
              "chat-schedule" -> onOpenSchedule()
              "side-chat" -> onOpenSideChat()
              "switch-agent" -> onOpenAgentPicker()
              "voice-call" -> onStartVoiceCall()
              "reference" -> onOpenReference("note")
              else -> onPick(id)
            }
          }, enabled = enabled, modifier = Modifier.weight(1f).height(84.dp).testTag("assistant-action-$id"),
            shape = themedCorners(14), contentPadding = PaddingValues(0.dp)) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
              Box(Modifier.size(48.dp).background(MaterialTheme.colorScheme.surfaceContainerHighest, themedCorners(14)),
                contentAlignment = Alignment.Center) {
                Icon(painterResource(icon), null, Modifier.size(24.dp),
                  tint = MaterialTheme.colorScheme.onSurface.copy(alpha = if (enabled) 1f else .5f))
              }
              Text(stringResource(label), style = MaterialTheme.typography.labelMedium, textAlign = TextAlign.Center,
                color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
          }
        }
        repeat(4 - row.size) { Spacer(Modifier.weight(1f)) }
      }
    }
  }
}

@Composable
internal fun AssistantAddAction(connection: ConnectionUiState, open: Boolean, onClick: () -> Unit, voiceBusy: Boolean) {
  val label = stringResource(if (open) R.string.composer_close_actions else R.string.composer_add_actions)
  val view = LocalView.current
  val motionAllowed = rememberMotionAllowed()
  val rotation by animateFloatAsState(
    targetValue = if (open) 45f else 0f,
    animationSpec = if (motionAllowed) XopcMotionTokens.composerSpring() else snap(),
    label = "composer-add-rotation",
  )
  IconButton(onClick = onClick,
    enabled = !voiceBusy && !connection.sending && !connection.attachmentLoading &&
      !connection.isConversationDeleting(connection.selectedConversationId),
    modifier = Modifier.size(COMPOSER_ACTION_TOUCH_HEIGHT).testTag("assistant-actions-toggle")) {
    Icon(painterResource(R.drawable.action_add), label,
      Modifier.size(22.dp).rotate(rotation), tint = MaterialTheme.colorScheme.onSurface)
  }
}

internal val COMPOSER_ACTION_CIRCLE_SIZE = 32.dp
internal val COMPOSER_ACTION_TOUCH_WIDTH = 40.dp
internal val COMPOSER_ACTION_TOUCH_HEIGHT = 44.dp

@Composable
internal fun ComposerSendButton(
  enabled: Boolean,
  onClick: () -> Unit,
  contentDescription: String = stringResource(R.string.assistant_send),
  buttonTag: String = "assistant-send",
  circleTag: String? = "assistant-send-circle",
) {
  val sendCircleColor = if (enabled) LocalChatColors.current.action else LocalChatColors.current.action.copy(alpha = 0.38f)
  IconButton(
    onClick = onClick,
    modifier = Modifier
      .size(width = COMPOSER_ACTION_TOUCH_WIDTH, height = COMPOSER_ACTION_TOUCH_HEIGHT)
      .semantics { this.contentDescription = contentDescription }
      .testTag(buttonTag),
    enabled = enabled,
  ) {
    Box(
      Modifier
        .size(COMPOSER_ACTION_CIRCLE_SIZE)
        .background(sendCircleColor, CircleShape)
        .then(if (circleTag != null) Modifier.testTag(circleTag) else Modifier),
      contentAlignment = Alignment.Center,
    ) {
      Icon(
        painterResource(R.drawable.action_arrow_up),
        contentDescription = null,
        modifier = Modifier.size(16.dp),
        tint = LocalChatColors.current.onAction,
      )
    }
  }
}

@Composable
internal fun ComposerStopButton(
  stopping: Boolean,
  onClick: () -> Unit,
  contentDescription: String = stringResource(if (stopping) R.string.assistant_stopping else R.string.assistant_stop),
  buttonTag: String = "assistant-composer-stop",
) {
  val circleColor = if (stopping) LocalChatColors.current.action.copy(alpha = 0.42f) else LocalChatColors.current.action
  IconButton(
    onClick = onClick,
    modifier = Modifier
      .size(width = COMPOSER_ACTION_TOUCH_WIDTH, height = COMPOSER_ACTION_TOUCH_HEIGHT)
      .semantics { this.contentDescription = contentDescription }
      .testTag(buttonTag),
    enabled = !stopping,
  ) {
    Box(
      Modifier.size(COMPOSER_ACTION_CIRCLE_SIZE).background(circleColor, CircleShape),
      contentAlignment = Alignment.Center,
    ) {
      Box(Modifier.size(11.dp).clip(RoundedCornerShape(3.dp)).background(LocalChatColors.current.onAction))
    }
  }
}

@Composable
internal fun AssistantComposerButtons(connection: ConnectionUiState,
  onSendMessage: () -> Unit, onStopRun: () -> Unit = {}, voiceBusy: Boolean, voiceMode: Boolean = false,
  allowStop: Boolean = true) {
  val hasPayload = connection.draftText.isNotBlank() || connection.draftRefs.isNotEmpty() ||
    connection.draftAttachments.isNotEmpty()
  val showStop = allowStop && !hasPayload && connection.activeRunId != null &&
    connection.clarification == null && connection.activeSecretRequest == null && !voiceMode && !voiceBusy
  val mode = when {
    hasPayload -> "send"
    showStop -> "stop"
    else -> "none"
  }
  val motionAllowed = rememberMotionAllowed()
  AnimatedContent(
    targetState = mode,
    transitionSpec = {
      val ms = xopcMotionDuration(XopcMotionTokens.MicroMs, motionAllowed)
      (scaleIn(tween(ms), initialScale = 0.78f) + fadeIn(tween(ms))) togetherWith
        (scaleOut(tween(ms), targetScale = 0.78f) + fadeOut(tween(ms)))
    },
    label = "composer-trailing-cta",
  ) { currentMode ->
    when (currentMode) {
      "send" -> {
        val sendEnabled = !voiceBusy && !connection.taskScopeLoading &&
          !connection.attachmentLoading &&
          (if (connection.realtimeStatus == "connected") connection.draftModelReady else connection.canQueueChat(connection.draftText)) &&
          !connection.isConversationDeleting(connection.selectedConversationId)
        ComposerSendButton(
          enabled = sendEnabled,
          onClick = onSendMessage,
          contentDescription = stringResource(R.string.assistant_send),
          buttonTag = "assistant-send",
          circleTag = "assistant-send-circle",
        )
      }
      "stop" -> {
        ComposerStopButton(
          stopping = connection.stoppingRun,
          onClick = onStopRun,
        )
      }
      else -> Spacer(Modifier.width(0.dp))
    }
  }
}

@Composable
internal fun replyAuthorDisplayName(
  replyTo: MessageReplyTo,
  fallbackAssistantName: String? = null,
): String {
  val explicit = replyTo.authorName?.trim()?.takeIf(String::isNotEmpty)
  if (explicit != null) return explicit
  return if (replyTo.role == "user") {
    stringResource(R.string.chat_reply_author_you)
  } else {
    fallbackAssistantName?.trim()?.takeIf(String::isNotEmpty)
      ?: stringResource(R.string.chat_reply_author_assistant)
  }
}

@Composable
private fun ComposerReplyPreviewBar(
  replyTo: MessageReplyTo,
  fallbackAssistantName: String?,
  enabled: Boolean,
  onClear: () -> Unit,
) {
  val chatColors = LocalChatColors.current
  val scheme = MaterialTheme.colorScheme
  val author = replyAuthorDisplayName(replyTo, fallbackAssistantName)
  val preview = when {
    replyTo.unavailable -> stringResource(R.string.chat_reply_unavailable)
    replyTo.preview.isNotBlank() -> replyTo.preview
    !replyTo.mediaSummary.isNullOrBlank() -> replyTo.mediaSummary
    else -> ""
  }
  val dismissLabel = stringResource(R.string.chat_reply_dismiss)

  Row(
    modifier = Modifier
      .fillMaxWidth()
      .padding(start = 10.dp, end = 6.dp, top = 8.dp, bottom = 2.dp)
      .clip(themedCorners(14))
      .background(scheme.surfaceContainerLow)
      .padding(start = 10.dp, end = 4.dp, top = 7.dp, bottom = 7.dp)
      .testTag("composer-reply-bar"),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Box(
      modifier = Modifier
        .width(3.dp)
        .height(30.dp)
        .clip(CircleShape)
        .background(chatColors.action),
    )
    Spacer(Modifier.width(9.dp))
    Column(
      modifier = Modifier.weight(1f),
      verticalArrangement = Arrangement.spacedBy(1.dp),
    ) {
      Text(
        text = stringResource(R.string.chat_reply_to_author, author),
        style = MaterialTheme.typography.labelMedium,
        fontWeight = FontWeight.SemiBold,
        color = chatColors.action,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
      if (preview.isNotEmpty()) {
        Text(
          text = preview,
          style = MaterialTheme.typography.bodySmall,
          color = scheme.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
    IconButton(
      onClick = onClear,
      enabled = enabled,
      modifier = Modifier
        .size(32.dp)
        .semantics { contentDescription = dismissLabel }
        .testTag("composer-reply-dismiss"),
    ) {
      Box(
        modifier = Modifier
          .size(22.dp)
          .background(scheme.surfaceContainerHigh, CircleShape),
        contentAlignment = Alignment.Center,
      ) {
        Icon(
          painter = painterResource(R.drawable.action_close),
          contentDescription = null,
          tint = scheme.onSurfaceVariant,
          modifier = Modifier.size(12.dp),
        )
      }
    }
  }
}

