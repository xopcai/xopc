package ai.xopc.mobile.ui.main

import org.json.JSONObject

import ai.xopc.mobile.theme.themedCorners
import ai.xopc.mobile.theme.themedGroupItemCorners
import ai.xopc.mobile.theme.CHAT_MESSAGE_WIDTH
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.LocalNoteSemanticColors
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.gateway.ReplaceableMobileTab
import ai.xopc.mobile.gateway.ConversationAgent
import ai.xopc.mobile.gateway.ChatAttachmentStore
import ai.xopc.mobile.gateway.ConversationHistoryScope
import ai.xopc.mobile.gateway.ChatScheduleMutationInput
import ai.xopc.mobile.gateway.ChatScheduleRepository
import ai.xopc.mobile.gateway.ChatScheduleState
import ai.xopc.mobile.gateway.ChatScheduleTriggerResult
import ai.xopc.mobile.gateway.ClarificationCommand
import ai.xopc.mobile.gateway.SecretSubmission

import ai.xopc.mobile.gateway.ComposerPaletteItem
import ai.xopc.mobile.gateway.ProgressTaskEdit

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.provider.Settings
import android.text.format.DateFormat
import android.widget.Toast
import java.net.URI
import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.CapabilityPage
import ai.xopc.mobile.gateway.ConversationSummary
import ai.xopc.mobile.gateway.ConversationTaskChild
import ai.xopc.mobile.gateway.ConversationTaskGroup
import ai.xopc.mobile.gateway.ConversationUnreadItem
import ai.xopc.mobile.gateway.ConversationMedia
import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.GeneratedMediaAccess
import ai.xopc.mobile.gateway.GeneratedMediaItem
import ai.xopc.mobile.gateway.GeneratedMediaKind
import ai.xopc.mobile.gateway.GeneratedMediaScope
import ai.xopc.mobile.playback.MusicPhase
import ai.xopc.mobile.playback.MusicPlayback
import ai.xopc.mobile.playback.MusicTrack
import ai.xopc.mobile.gateway.generatedMediaByReply
import ai.xopc.mobile.gateway.ConversationTarget
import ai.xopc.mobile.gateway.CameraCaptureStore
import ai.xopc.mobile.gateway.CameraTakePictureContract
import ai.xopc.mobile.gateway.ChatAttachment
import ai.xopc.mobile.gateway.TaskWelcomeInfo
import ai.xopc.mobile.gateway.ProjectWelcomeInfo
import ai.xopc.mobile.gateway.NoteMetadataPatch
import ai.xopc.mobile.gateway.NoteAiPreview
import ai.xopc.mobile.gateway.VoiceCallConnection
import ai.xopc.mobile.gateway.ManagedFile
import ai.xopc.mobile.gateway.ManagedFileSpace
import ai.xopc.mobile.gateway.MemoryRepository
import ai.xopc.mobile.gateway.PairingProtocol
import ai.xopc.mobile.gateway.PairingQrScanner
import ai.xopc.mobile.gateway.isBrowserTakeoverTarget
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.ui.draw.alpha
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewmodel.compose.LocalViewModelStoreOwner
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.Image
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.systemGestures
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.TextButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.produceState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.platform.ViewConfiguration
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.foundation.clickable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.zIndex
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import java.time.YearMonth
import java.util.Locale
import java.time.format.DateTimeFormatter
import kotlin.math.roundToInt
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive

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
              Text("×", color = Color.White, style = MaterialTheme.typography.titleMedium)
            }
          }
        } else {
          Row(modifier = Modifier.clip(themedCorners(12))
            .background(MaterialTheme.colorScheme.surfaceContainerHigh)
            .clickable { previewId = item.id }.padding(start = 12.dp)
            .testTag("$tagPrefix-attachment-${item.id}"),
            verticalAlignment = Alignment.CenterVertically) {
            Text(item.name, modifier = Modifier.size(width = 130.dp, height = 48.dp)
              .padding(top = 14.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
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
  onFocusChange: (Boolean) -> Unit = {}) {
  val focusManager = LocalFocusManager.current
  val keyboardController = LocalSoftwareKeyboardController.current
  var composerFocused by remember { mutableStateOf(false) }
  val showVoicePad = voiceMode || voicePhase != "idle"
  val hasPayload = composerValue.text.isNotBlank() || connection.draftRefs.isNotEmpty() ||
    connection.draftAttachments.isNotEmpty()
  val expandedComposer = (rootChat && composerFocused && WindowInsets.isImeVisible && !showVoicePad) ||
    composerValue.text.isNotEmpty() || connection.draftRefs.isNotEmpty() || connection.draftAttachments.isNotEmpty()
  val showRootVoiceToggle = showVoicePad || !hasPayload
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
    Surface(
      shape = themedCorners(XopcDesignTokens.RadiusComposer),
      color = if (actionsOpen) Color.Transparent else floatingPillSurfaceColor(composerScheme),
      modifier = Modifier.fillMaxWidth().testTag("assistant-composer-shell"),
    ) {
    Column(modifier = Modifier.fillMaxWidth()) {
      Row(modifier = Modifier.fillMaxWidth()
        .heightIn(min = ROOT_DOCK_CONTROL_HEIGHT).padding(horizontal = 4.dp),
        verticalAlignment = if (rootChat && !expandedComposer) Alignment.CenterVertically else Alignment.Bottom) {
        if (!expandedComposer) {
          if (rootChat) AssistantAddAction(connection, actionsOpen, toggleActions, voiceBusy || voiceHeld)
          else VoiceInputToggle(voiceMode, voiceToggleDisabled, onVoiceToggle)
        }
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
                  assistant != null -> stringResource(R.string.chat_ask_assistant, assistant.displayName)
                  else -> stringResource(R.string.assistant_input_hint)
                },
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
              innerTextField()
            }
          })
        if (!expandedComposer) {
          if (!rootChat) AssistantAddAction(connection, actionsOpen, toggleActions, voiceBusy || voiceHeld)
          else if (showRootVoiceToggle) VoiceInputToggle(voiceMode, voiceToggleDisabled, onVoiceToggle)
          AssistantComposerButtons(connection, onSendMessage, voiceBusy || voiceHeld)
        }
      }
      if (expandedComposer) {
        Row(modifier = Modifier.fillMaxWidth().padding(start = 4.dp, end = 4.dp),
          horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
          if (rootChat) AssistantAddAction(connection, actionsOpen, toggleActions, voiceBusy || voiceHeld)
          else VoiceInputToggle(voiceMode, voiceToggleDisabled, onVoiceToggle)
          Spacer(Modifier.weight(1f))
          if (!rootChat) AssistantAddAction(connection, actionsOpen, toggleActions, voiceBusy || voiceHeld)
          else if (showRootVoiceToggle) VoiceInputToggle(voiceMode, voiceToggleDisabled, onVoiceToggle)
          AssistantComposerButtons(connection, onSendMessage, voiceBusy || voiceHeld)
        }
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
    modifier = Modifier.size(48.dp).semantics {
      contentDescription = label
    }.testTag(tag)) {
    if (active) Text("⌨", color = MaterialTheme.colorScheme.primary,
      style = MaterialTheme.typography.titleLarge)
    else Icon(painterResource(R.drawable.action_microphone), contentDescription = null,
      tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(24.dp))
  }
}

@Composable
internal fun AssistantActionPanel(canRecord: Boolean, canReference: Boolean, onOpenReference: (String) -> Unit,
  canPick: Boolean, onPick: (String) -> Unit, onVoiceAction: () -> Unit,
  canSwitchAgent: Boolean, onOpenAgentPicker: () -> Unit,
  showsSchedule: Boolean = false, onOpenSchedule: () -> Unit = {},
  showsSideChat: Boolean = false, onOpenSideChat: () -> Unit = {},
  showsVoiceCall: Boolean = false, canStartVoiceCall: Boolean = false, onStartVoiceCall: () -> Unit = {}) {
  val actionRows = listOf(
    listOf(
      Triple(R.string.assistant_action_photos, R.drawable.action_photo, "photos"),
      Triple(R.string.assistant_action_camera, R.drawable.action_camera, "camera"),
      Triple(R.string.assistant_action_local_files, R.drawable.action_folder, "local-files"),
      Triple(R.string.assistant_action_voice, R.drawable.action_microphone, "voice"),
    ),
    listOfNotNull(
      Triple(R.string.assistant_action_reference_note, R.drawable.tab_notes, "reference-note"),
      Triple(R.string.assistant_action_reference_task, R.drawable.tab_progress, "reference-task"),
      Triple(R.string.assistant_action_reference_file, R.drawable.action_folder, "reference-file"),
      Triple(R.string.assistant_action_switch_agent, R.drawable.tab_assistant, "switch-agent").takeIf { canSwitchAgent },
    ),
    listOfNotNull(
      Triple(R.string.assistant_action_voice_natural, R.drawable.action_call, "voice-call").takeIf { showsVoiceCall },
      Triple(R.string.chat_schedule_action_label, R.drawable.action_clock, "chat-schedule").takeIf { showsSchedule },
      Triple(R.string.side_chat_title, R.drawable.chat_dock_conversations, "side-chat").takeIf { showsSideChat },
    ),
  )
  Column(Modifier.fillMaxWidth().padding(horizontal = 6.dp).padding(top = 2.dp, bottom = 10.dp)
    .testTag("assistant-action-panel"), verticalArrangement = Arrangement.spacedBy(4.dp)) {
    actionRows.filter { it.isNotEmpty() }.forEach { row ->
      Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        row.forEach { (label, icon, id) ->
          val enabled = when (id) {
            "voice" -> canRecord
            "chat-schedule" -> showsSchedule
            "side-chat" -> showsSideChat
            "switch-agent" -> canSwitchAgent
            "voice-call" -> canStartVoiceCall
            "reference-note", "reference-task" -> canReference
            else -> canPick
          }
          TextButton(onClick = {
            when {
              id == "voice" -> onVoiceAction()
              id == "chat-schedule" -> onOpenSchedule()
              id == "side-chat" -> onOpenSideChat()
              id == "switch-agent" -> onOpenAgentPicker()
              id == "voice-call" -> onStartVoiceCall()
              id.startsWith("reference-") -> onOpenReference(id.removePrefix("reference-"))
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
    modifier = Modifier.size(44.dp).testTag("assistant-actions-toggle")) {
    Icon(painterResource(if (open) R.drawable.action_close else R.drawable.action_add), label,
      Modifier.size(22.dp), tint = MaterialTheme.colorScheme.onSurface)
  }
}

internal val COMPOSER_ACTION_CIRCLE_SIZE = 32.dp
internal val COMPOSER_ACTION_TOUCH_WIDTH = 40.dp
internal val COMPOSER_ACTION_TOUCH_HEIGHT = 44.dp

@Composable
internal fun AssistantComposerButtons(connection: ConnectionUiState,
  onSendMessage: () -> Unit, voiceBusy: Boolean) {
  val hasPayload = connection.draftText.isNotBlank() || connection.draftRefs.isNotEmpty() ||
    connection.draftAttachments.isNotEmpty()
  if (hasPayload) {
    val sendLabel = stringResource(R.string.assistant_send)
    val sendEnabled = !voiceBusy && !connection.taskScopeLoading &&
      !connection.attachmentLoading &&
      (if (connection.realtimeStatus == "connected") connection.draftModelReady else connection.canQueueChat(connection.draftText)) &&
      !connection.isConversationDeleting(connection.selectedConversationId)
    val sendCircleColor = if (sendEnabled) LocalChatColors.current.action else LocalChatColors.current.action.copy(alpha = 0.38f)
    IconButton(onClick = onSendMessage,
      modifier = Modifier.size(width = COMPOSER_ACTION_TOUCH_WIDTH, height = COMPOSER_ACTION_TOUCH_HEIGHT)
        .semantics { contentDescription = sendLabel }.testTag("assistant-send"),
      enabled = sendEnabled) {
      Box(Modifier.size(COMPOSER_ACTION_CIRCLE_SIZE).background(sendCircleColor, CircleShape)
        .testTag("assistant-send-circle"), contentAlignment = Alignment.Center) {
        Icon(painterResource(R.drawable.action_arrow_up), contentDescription = null,
          modifier = Modifier.size(16.dp), tint = LocalChatColors.current.onAction)
      }
    }
  }
}

