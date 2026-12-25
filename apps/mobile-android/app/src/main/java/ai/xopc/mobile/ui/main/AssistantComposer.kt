package ai.xopc.mobile.ui.main


import ai.xopc.mobile.theme.themedCorners
import ai.xopc.mobile.theme.LocalChatColors

import ai.xopc.mobile.gateway.ComposerPaletteItem

import android.graphics.Bitmap
import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ChatAttachment
import ai.xopc.mobile.gateway.MessageReplyTo
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.ui.draw.alpha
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
  var composerFocused by remember { mutableStateOf(false) }
  val showVoicePad = voiceMode || voicePhase != "idle"
  val hasPayload = composerValue.text.isNotBlank() || connection.draftRefs.isNotEmpty() ||
    connection.draftAttachments.isNotEmpty()
  val expandedComposer = (composerFocused && WindowInsets.isImeVisible && !showVoicePad) ||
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
    val assistant = connection.me.agent?.takeIf { it.conversationId == connection.selectedConversationId }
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
            Box {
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
        AssistantComposerButtons(connection, onSendMessage, voiceBusy || voiceHeld)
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
  Surface(
    shape = themedCorners(XopcDesignTokens.RadiusComposer),
    color = surfaceColor,
    modifier = Modifier.fillMaxWidth().testTag(shellTag),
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
  val currentVoiceStart by rememberUpdatedState(onVoiceStart)
  val currentVoiceMove by rememberUpdatedState(onVoiceMove)
  val currentVoiceFinish by rememberUpdatedState(onVoiceFinish)
  val currentVoiceCancel by rememberUpdatedState(onVoiceCancel)
  Column(modifier) {
    if (voiceHeld) Row(modifier = Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 16.dp),
      horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
      Text("✕", color = if (voiceDestination == "cancel") MaterialTheme.colorScheme.error
        else MaterialTheme.colorScheme.onSurfaceVariant)
      Text("◖))  %02d:%02d".format(voiceSeconds / 60, voiceSeconds % 60),
        color = MaterialTheme.colorScheme.primary)
      Text("☷", color = if (voiceDestination == "text") MaterialTheme.colorScheme.primary
        else MaterialTheme.colorScheme.onSurfaceVariant)
    }
    if (voicePhase == "ready" && !voiceBusy) Row(modifier = Modifier.fillMaxWidth().height(48.dp),
      verticalAlignment = Alignment.CenterVertically) {
      TextButton(onClick = onVoiceCancel, modifier = Modifier.weight(1f)
        .testTag("assistant-voice-cancel")) { Text(stringResource(R.string.progress_cancel)) }
      TextButton(onClick = onVoiceRetry, modifier = Modifier.weight(1f)
        .testTag("assistant-voice-retry")) { Text(stringResource(R.string.voice_input_retry)) }
    } else Box(modifier = Modifier.fillMaxWidth().height(48.dp)
      .pointerInput(voiceBusy) {
        awaitEachGesture {
          val down = awaitFirstDown(requireUnconsumed = false)
          if (!currentVoiceStart()) return@awaitEachGesture
          var destination = "send"
          var released = false
          do {
            val event = awaitPointerEvent()
            val change = event.changes.firstOrNull { it.id == down.id }
            if (change == null) break
            val dx = (change.position.x - down.position.x) / density.density
            val dy = (change.position.y - down.position.y) / density.density
            destination = voiceRecordingDestination(dx, dy, destination)
            currentVoiceMove(dx, dy)
            released = !change.pressed
          } while (!released)
          if (released) currentVoiceFinish(destination) else currentVoiceCancel()
        }
      }.semantics { contentDescription = holdLabel }
      .testTag("assistant-voice-record"), contentAlignment = Alignment.Center) {
      Text(when {
        voiceBusy -> stringResource(R.string.voice_input_working)
        voiceDestination == "cancel" -> stringResource(R.string.voice_input_release_cancel)
        voiceDestination == "text" -> stringResource(R.string.voice_input_release_text)
        voiceHeld -> stringResource(R.string.voice_input_release_send)
        else -> stringResource(R.string.voice_input_hold)
      }, color = if (voiceDestination == "cancel") MaterialTheme.colorScheme.error
        else MaterialTheme.colorScheme.onSurface)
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
    if (active) Text("⌨", color = MaterialTheme.colorScheme.primary,
      style = MaterialTheme.typography.titleLarge)
    else Icon(painterResource(R.drawable.action_microphone), contentDescription = null,
      tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(24.dp))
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
  IconButton(onClick, enabled = !voiceBusy && !connection.sending && !connection.attachmentLoading &&
    !connection.isConversationDeleting(connection.selectedConversationId),
    modifier = Modifier.size(COMPOSER_ACTION_TOUCH_HEIGHT).testTag("assistant-actions-toggle")) {
    Icon(painterResource(if (open) R.drawable.action_close else R.drawable.action_add), label,
      Modifier.size(22.dp), tint = MaterialTheme.colorScheme.onSurface)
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
internal fun AssistantComposerButtons(connection: ConnectionUiState,
  onSendMessage: () -> Unit, voiceBusy: Boolean) {
  val hasPayload = connection.draftText.isNotBlank() || connection.draftRefs.isNotEmpty() ||
    connection.draftAttachments.isNotEmpty()
  if (hasPayload) {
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

