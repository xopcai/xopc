package ai.xopc.mobile.ui.main

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ConversationAgent
import ai.xopc.mobile.gateway.ChatAttachmentStore
import ai.xopc.mobile.gateway.ClarificationCommand
import ai.xopc.mobile.gateway.ConversationMedia
import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.ConversationTarget
import ai.xopc.mobile.gateway.SideChatDraftAttachment
import ai.xopc.mobile.gateway.SideChatEndedReason
import ai.xopc.mobile.gateway.SideChatPresentation
import ai.xopc.mobile.gateway.SideChatView
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.themedCorners
import kotlinx.coroutines.delay

internal fun sideChatAskSelection(
  sideChats: SideChatController?,
  conversationId: String?,
  isLocalDraft: Boolean,
  closeKeyboard: () -> Unit,
): ((String, String) -> Unit)? {
  if (sideChats == null || conversationId.isNullOrBlank() || isLocalDraft) return null
  return { snippet, msgId ->
    closeKeyboard()
    sideChats.createAndOpen(
      conversationId,
      listOf(
        ai.xopc.mobile.gateway.SideChatSelection(
          id = "sel-${java.util.UUID.randomUUID()}",
          type = "text",
          text = snippet,
          sourceMessageId = msgId,
        ),
      ),
    )
  }
}

internal val LocalSideChatController = staticCompositionLocalOf<SideChatController?> { null }

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
internal fun SideChatModalSheet(
  state: SideChatUiState,
  sideChatId: String,
  parentConversationId: String,
  isZh: Boolean,
  agents: List<ConversationAgent> = emptyList(),
  agentAvatars: Map<String, Bitmap> = emptyMap(),
  connected: Boolean = true,
  onLoadMedia: suspend (String, ConversationMedia) -> ByteArray = { _, _ -> byteArrayOf() },
  onCopyText: ((String) -> Unit)? = null,
  onCollapse: () -> Unit,
  onOpenSideChat: (String) -> Unit,
  onDraftChange: (String) -> Unit,
  onAddAttachments: (List<Uri>) -> Unit = {},
  onRemoveAttachment: (String) -> Unit = {},
  onSend: () -> Unit,
  onAbort: () -> Unit,
  onAnswerClarification: (String, ClarificationCommand) -> Unit = { _, _ -> },
  onExtend: () -> Unit,
  onUpdateThinking: (String) -> Unit,
  onPromote: () -> Unit,
  onDelete: (String) -> Unit,
  onClearAllIdle: () -> Unit,
  onRecreate: () -> Unit,
  onQuoteToMainChat: (String) -> Unit,
  onOpenPromotedChat: (String) -> Unit,
) {
  val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
  val item = state.items.firstOrNull { it.id == sideChatId }
  val siblings = state.itemsForParent(parentConversationId)
  val rows = remember(state.rowsById[sideChatId], state.liveMessagesById[sideChatId]) {
    state.rowsFor(sideChatId)
  }
  val liveMessageIds = remember(state.liveMessagesById[sideChatId]) {
    state.liveMessageIdsFor(sideChatId)
  }
  val runProgress = state.runProgressFor(sideChatId)
  val draft = state.draftsById[sideChatId].orEmpty()
  val draftAttachments = state.draftAttachmentsFor(sideChatId)
  val endedReason = state.endedById[sideChatId]
  val isRunning = item?.isRunning == true
  val stopping = sideChatId in state.stoppingIds
  val listState = rememberLazyListState()
  val clipboard = LocalClipboardManager.current
  val context = LocalContext.current
  val uriHandler = LocalUriHandler.current
  val focusManager = LocalFocusManager.current
  val keyboardController = LocalSoftwareKeyboardController.current
  val copyText: (String) -> Unit = onCopyText ?: { text -> clipboard.setText(AnnotatedString(text)) }

  var selectingTextSnapshot by remember { mutableStateOf<String?>(null) }
  var messageActionsId by remember(sideChatId) { mutableStateOf<String?>(null) }
  var previewRequest by remember(sideChatId) { mutableStateOf<MessagePreviewRequest?>(null) }
  var settingsOpen by remember { mutableStateOf(false) }
  var switcherOpen by remember { mutableStateOf(false) }
  var selectionExpanded by remember { mutableStateOf(false) }
  var followBottom by remember(sideChatId) { mutableStateOf(true) }
  var nowMs by remember { mutableLongStateOf(System.currentTimeMillis()) }

  val photoPicker = rememberLauncherForActivityResult(
    ActivityResultContracts.PickMultipleVisualMedia(ChatAttachmentStore.MAX_ATTACHMENTS),
  ) { uris ->
    if (uris.isNotEmpty()) onAddAttachments(uris)
  }
  val documentPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
    if (uri != null) onAddAttachments(listOf(uri))
  }

  val scrollDirection = remember {
    object : NestedScrollConnection {
      override fun onPreScroll(available: androidx.compose.ui.geometry.Offset, source: NestedScrollSource): androidx.compose.ui.geometry.Offset {
        if (source == NestedScrollSource.UserInput) {
          if (available.y > 0f) {
            followBottom = false
          }
          focusManager.clearFocus()
          keyboardController?.hide()
        }
        return androidx.compose.ui.geometry.Offset.Zero
      }
    }
  }

  LaunchedEffect(Unit) {
    while (true) {
      delay(30_000L)
      nowMs = System.currentTimeMillis()
    }
  }
  val showLiveStatus = endedReason == null && (isRunning || runProgress.terminalStatus != null)
  val tailSignature = rows.lastOrNull()?.let { "${it.renderId}:${it.text.length}" }.orEmpty()
  LaunchedEffect(rows.size, tailSignature, showLiveStatus, followBottom) {
    if (!followBottom) return@LaunchedEffect
    val totalItems = rows.size + (if (showLiveStatus) 1 else 0)
    if (totalItems > 0) {
      listState.scrollToItem(totalItems - 1)
    }
  }
  LaunchedEffect(listState.isScrollInProgress) {
    if (!listState.isScrollInProgress && !listState.canScrollForward) {
      followBottom = true
    }
  }

  val activeAgentId = item?.config?.agentId.orEmpty().ifBlank { "main" }
  val activeAgent = agents.firstOrNull { it.id == activeAgentId }
  val activeAgentName = activeAgent?.let { agentDisplayName(it) } ?: activeAgentId
  val clarificationRequest = remember(item?.clarification, sideChatId, state.clockOffsetMs) {
    item?.clarification?.toClarificationRequest(sideChatId, state.clockOffsetMs)
  }
  val scheme = MaterialTheme.colorScheme

  XopcBottomSheet(
    preset = XopcSheetPreset.Immersive,
    onDismissRequest = onCollapse,
    sheetState = sheetState,
    containerColor = scheme.background,
    modifier = Modifier.testTag("side-chat-sheet"),
    dragHandle = { BottomSheetDefaults.DragHandle() },
  ) {
    Column(
      Modifier
        .fillMaxWidth()
        .fillMaxHeight()
        .imePadding()
        .navigationBarsPadding(),
    ) {
      // Header: Left collapse | Center title (+ temp badge & optional sibling switcher) | Right Settings button
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 12.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        IconButton(
          onClick = onCollapse,
          modifier = Modifier.size(40.dp).background(floatingPillSurfaceColor(scheme), CircleShape)
            .testTag("side-chat-collapse"),
        ) {
          Icon(painterResource(R.drawable.action_chevron_down), contentDescription = stringResource(R.string.side_chat_collapse))
        }

        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
          Row(
            modifier = Modifier
              .clip(CircleShape)
              .clickable(enabled = siblings.size > 1) { switcherOpen = true }
              .padding(horizontal = 10.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            Text(
              text = item?.let { SideChatPresentation.pillTitle(it, isZh, maxChars = 14) }
                ?: stringResource(R.string.side_chat_title),
              style = MaterialTheme.typography.titleSmall,
              fontWeight = FontWeight.SemiBold,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
            Surface(shape = CircleShape, color = floatingPillSurfaceColor(scheme)) {
              Text(
                text = stringResource(R.string.side_chat_temp_badge),
                style = MaterialTheme.typography.labelSmall,
                color = scheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
              )
            }
            if (siblings.size > 1) {
              Icon(
                painterResource(R.drawable.action_chevron_down),
                contentDescription = null,
                tint = scheme.onSurfaceVariant,
                modifier = Modifier.size(12.dp),
              )
            }
          }
          DropdownMenu(expanded = switcherOpen, onDismissRequest = { switcherOpen = false }) {
            siblings.forEachIndexed { idx, entry ->
              DropdownMenuItem(
                text = { Text(SideChatPresentation.pillTitle(entry, isZh, idx + 1, 20)) },
                onClick = {
                  switcherOpen = false
                  onOpenSideChat(entry.id)
                },
              )
            }
          }
        }

        IconButton(
          onClick = { settingsOpen = true },
          modifier = Modifier.size(40.dp).background(floatingPillSurfaceColor(scheme), CircleShape)
            .testTag("side-chat-settings-button"),
        ) {
          Icon(painterResource(R.drawable.action_settings), contentDescription = stringResource(R.string.side_chat_settings_title))
        }
      }

      HorizontalDivider(color = scheme.outlineVariant.copy(alpha = 0.5f))

      val selection = item?.selections?.firstOrNull()?.summaryText.orEmpty()
      if (selection.isNotEmpty()) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .background(floatingPillSurfaceColor(scheme))
            .clickable { selectionExpanded = !selectionExpanded }
            .padding(horizontal = 16.dp, vertical = 8.dp),
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Text(
            text = selection,
            style = MaterialTheme.typography.bodySmall,
            color = scheme.onSurfaceVariant,
            maxLines = if (selectionExpanded) 8 else 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
        HorizontalDivider(color = scheme.outlineVariant.copy(alpha = 0.5f))
      }

      // Message timeline aligned with main chat (ChatMessageCard + LiveExecutionStatusBar)
      LazyColumn(
        state = listState,
        modifier = Modifier
          .weight(1f)
          .fillMaxWidth()
          .nestedScroll(scrollDirection)
          .testTag("side-chat-message-list"),
        contentPadding = PaddingValues(horizontal = XopcDesignTokens.PagePaddingX, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
      ) {
        if (rows.isEmpty() && !showLiveStatus && endedReason == null) {
          item(key = "side-chat-empty") {
            Column(
              modifier = Modifier.fillMaxWidth().padding(top = 64.dp, start = 24.dp, end = 24.dp),
              horizontalAlignment = Alignment.CenterHorizontally,
              verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              Icon(
                painterResource(R.drawable.chat_dock_conversations),
                contentDescription = null,
                tint = scheme.onSurfaceVariant.copy(alpha = 0.6f),
                modifier = Modifier.size(32.dp),
              )
              Text(stringResource(R.string.side_chat_title), style = MaterialTheme.typography.titleMedium)
              Text(
                stringResource(R.string.side_chat_empty_desc),
                style = MaterialTheme.typography.bodyMedium,
                color = scheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
              )
              Text(
                stringResource(R.string.side_chat_temp_desc),
                style = MaterialTheme.typography.bodySmall,
                color = scheme.onSurfaceVariant.copy(alpha = 0.8f),
                textAlign = TextAlign.Center,
              )
            }
          }
        } else {
          items(rows, key = { it.renderId }, contentType = { it.role }) { row ->
            val isLive = row.sourceIds.any(liveMessageIds::contains)
            val isStreamingRow = isRunning && isLive && row.role == "assistant"
            val codeText = remember(row.text) {
              if (row.role == "assistant") extractMarkdownCodeBlocks(row.text) else ""
            }
            ChatMessageCard(
              message = row,
              onReading = {
                if (isRunning) followBottom = false
              },
              streaming = followBottom && isStreamingRow,
              revealAnswer = row.answerConfirmed && !row.conversationSurface && isLive,
              actionsEnabled = row.text.isNotBlank() || (isRunning && row.role == "assistant"),
              onMore = { messageActionsId = row.renderId },
              onDismissMenu = { messageActionsId = null },
              menuContent = messageActionsId?.takeIf { it == row.renderId }?.let {
                {
                  if (isRunning && row.role == "assistant") {
                    MessageMenuItem(
                      if (stopping) R.string.assistant_stopping else R.string.assistant_stop,
                      R.drawable.action_close,
                      "stop-run",
                      enabled = !stopping,
                    ) {
                      messageActionsId = null
                      onAbort()
                    }
                  }
                  if (row.text.isNotBlank()) {
                    MessageMenuItem(R.string.assistant_copy, R.drawable.message_copy, "copy") {
                      messageActionsId = null
                      copyText(row.text)
                    }
                    MessageMenuItem(R.string.assistant_select_text, R.drawable.message_select_text, "select-text") {
                      messageActionsId = null
                      selectingTextSnapshot = row.text
                    }
                    if (row.role == "assistant") {
                      MessageMenuItem(R.string.side_chat_quote_to_main, R.drawable.message_reply, "quote") {
                        messageActionsId = null
                        onQuoteToMainChat(row.text)
                        onCollapse()
                      }
                      MessageMenuItem(R.string.conversations_share, R.drawable.message_share, "share") {
                        messageActionsId = null
                        shareMessageText(context, row.text)
                      }
                      if (codeText.isNotEmpty()) {
                        MessageMenuItem(R.string.assistant_copy_code, R.drawable.message_copy, "copy-code") {
                          messageActionsId = null
                          copyText(codeText)
                        }
                      }
                    }
                  }
                }
              },
              onOpenTarget = { target ->
                if (target.kind == "session") {
                  onCollapse()
                  onOpenPromotedChat(target.id)
                }
              },
              onOpenPreview = { media, gallery ->
                previewRequest = MessagePreviewRequest(sideChatId, media, gallery)
              },
              onOpenLink = { url -> runCatching { uriHandler.openUri(url) } },
              onCopy = copyText,
              loadMedia = { media -> onLoadMedia(sideChatId, media) },
            )
          }
          if (showLiveStatus) {
            item(key = "side-chat-live-status") {
              LiveExecutionStatusBar(
                isAssistantChat = false,
                progress = runProgress,
                connected = connected,
                paused = clarificationRequest != null,
                assistantAvatar = null,
                assistantAppearance = "loopi",
                agentAvatar = agentAvatars[activeAgentId],
                agentAvatarReference = activeAgent?.avatar.orEmpty(),
                agentId = activeAgentId,
                agentDisplayName = activeAgentName,
                stoppingRun = stopping,
                onStopRun = if (isRunning) onAbort else null,
                modifier = Modifier.testTag("side-chat-stop-bar"),
              )
            }
          }
        }
      }

      // Expiring soon warning (final 5 minutes)
      if (item != null && endedReason == null && SideChatPresentation.isExpiringSoon(item, nowMs, state.clockOffsetMs)) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .background(floatingPillSurfaceColor(scheme))
            .padding(horizontal = 16.dp, vertical = 8.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Text(
            text = SideChatPresentation.formatRemaining(
              SideChatPresentation.remainingMs(item, nowMs, state.clockOffsetMs),
              isZh,
            ),
            style = MaterialTheme.typography.bodySmall,
            color = scheme.onSurfaceVariant,
            modifier = Modifier.weight(1f),
          )
          TextButton(onClick = onExtend) {
            Text(stringResource(R.string.side_chat_keep_alive))
          }
        }
      }

      // Inline Clarification / Approval card aligned with main chat
      if (clarificationRequest != null && endedReason == null) {
        Box(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 6.dp),
        ) {
          ClarificationCard(
            request = clarificationRequest,
            submitting = sideChatId in state.clarifySubmittingIds,
            error = state.clarifyErrorById[sideChatId],
            onCommand = { cmd -> onAnswerClarification(clarificationRequest.id, cmd) },
          )
        }
      }

      val err = state.errorById[sideChatId]
      if (!err.isNullOrBlank()) {
        Text(
          text = err,
          style = MaterialTheme.typography.bodySmall,
          color = scheme.error,
          modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
        )
      }

      // Bottom bar: Promoted / Ended / Composer
      when {
        endedReason == SideChatEndedReason.PROMOTED && state.promotedById[sideChatId] != null -> {
          Column(
            modifier = Modifier.fillMaxWidth().background(scheme.surface).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Text(stringResource(R.string.side_chat_saved_title), style = MaterialTheme.typography.titleSmall)
            Text(
              stringResource(R.string.side_chat_saved_desc),
              style = MaterialTheme.typography.bodySmall,
              color = scheme.onSurfaceVariant,
            )
            Button(
              onClick = {
                val cid = state.promotedById[sideChatId] ?: return@Button
                onCollapse()
                onOpenPromotedChat(cid)
              },
              modifier = Modifier.fillMaxWidth(),
            ) {
              Text(stringResource(R.string.side_chat_open_saved))
            }
          }
        }
        endedReason != null -> {
          Column(
            modifier = Modifier.fillMaxWidth().background(scheme.surface).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Text(
              stringResource(if (endedReason == SideChatEndedReason.UNAVAILABLE) R.string.side_chat_unavailable_title else R.string.side_chat_expired_title),
              style = MaterialTheme.typography.titleSmall,
            )
            Text(
              stringResource(R.string.side_chat_expired_desc),
              style = MaterialTheme.typography.bodySmall,
              color = scheme.onSurfaceVariant,
            )
            Button(onClick = onRecreate, modifier = Modifier.fillMaxWidth()) {
              Text(stringResource(if (draft.isNotBlank() || draftAttachments.isNotEmpty()) R.string.side_chat_new_with_draft else R.string.side_chat_new))
            }
          }
        }
        else -> {
          SideChatComposerBar(
            draft = draft,
            draftAttachments = draftAttachments,
            sending = sideChatId in state.sendingIds,
            isZh = isZh,
            onDraftChange = onDraftChange,
            onPickPhotos = {
              focusManager.clearFocus()
              keyboardController?.hide()
              photoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
            },
            onPickFiles = {
              focusManager.clearFocus()
              keyboardController?.hide()
              documentPicker.launch(arrayOf("*/*"))
            },
            onRemoveAttachment = onRemoveAttachment,
            onSend = {
              followBottom = true
              onSend()
            },
          )
        }
      }
    }
  }

  previewRequest?.let { req ->
    MobilePreviewSheet(onClose = { previewRequest = null }, heightFraction = 0.95f) {
      MessageMediaPreview(req, onLoadMedia, null) { previewRequest = null }
    }
  }

  selectingTextSnapshot?.let { snapshot ->
    ChatTextSelectionSheet(
      sourceText = snapshot,
      onCopy = copyText,
      onDismiss = { selectingTextSnapshot = null },
    )
  }

  if (settingsOpen) {
    SideChatSettingsModalSheet(
      state = state,
      sideChatId = sideChatId,
      parentConversationId = parentConversationId,
      quotaMode = false,
      isZh = isZh,
      onDismiss = { settingsOpen = false },
      onOpenSideChat = { nextId ->
        settingsOpen = false
        onOpenSideChat(nextId)
      },
      onExtend = onExtend,
      onUpdateThinking = onUpdateThinking,
      onPromote = {
        settingsOpen = false
        onPromote()
      },
      onDelete = { targetId ->
        onDelete(targetId)
        if (targetId == sideChatId) settingsOpen = false
      },
      onClearAllIdle = onClearAllIdle,
    )
  }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SideChatComposerBar(
  draft: String,
  draftAttachments: List<SideChatDraftAttachment>,
  sending: Boolean,
  isZh: Boolean,
  onDraftChange: (String) -> Unit,
  onPickPhotos: () -> Unit,
  onPickFiles: () -> Unit,
  onRemoveAttachment: (String) -> Unit,
  onSend: () -> Unit,
) {
  var composerFocused by remember { mutableStateOf(false) }
  var attachMenuOpen by remember { mutableStateOf(false) }
  val hasPayload = draft.isNotBlank() || draftAttachments.isNotEmpty()
  val expanded = (composerFocused && WindowInsets.isImeVisible) || draft.isNotEmpty() || draftAttachments.isNotEmpty()
  val canAttach = draftAttachments.size < ChatAttachmentStore.MAX_ATTACHMENTS && !sending
  val composerScheme = MaterialTheme.colorScheme

  Column(
    modifier = Modifier
      .fillMaxWidth()
      .padding(
        start = ROOT_DOCK_HORIZONTAL_PADDING,
        end = ROOT_DOCK_HORIZONTAL_PADDING,
        top = ROOT_DOCK_TOP_PADDING,
        bottom = ROOT_DOCK_KEYBOARD_SPACING,
      ),
  ) {
    if (draftAttachments.isNotEmpty()) {
      SideChatDraftAttachmentStrip(
        items = draftAttachments,
        canRemove = !sending,
        onRemove = onRemoveAttachment,
      )
    }
    Surface(
      shape = themedCorners(XopcDesignTokens.RadiusComposer),
      color = floatingPillSurfaceColor(composerScheme),
      modifier = Modifier.fillMaxWidth().testTag("side-chat-composer-shell"),
    ) {
      Column(modifier = Modifier.fillMaxWidth()) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = ROOT_DOCK_CONTROL_HEIGHT)
            .padding(horizontal = 4.dp),
          verticalAlignment = if (!expanded) Alignment.CenterVertically else Alignment.Bottom,
        ) {
          if (!expanded) {
            SideChatAttachAction(
              enabled = canAttach,
              menuOpen = attachMenuOpen,
              onMenuOpenChange = { attachMenuOpen = it },
              onPickPhotos = onPickPhotos,
              onPickFiles = onPickFiles,
            )
          }
          BasicTextField(
            value = draft,
            onValueChange = onDraftChange,
            modifier = Modifier
              .weight(1f)
              .heightIn(min = 48.dp)
              .onFocusChanged { composerFocused = it.isFocused }
              .padding(
                start = if (expanded) 12.dp else 4.dp,
                end = if (expanded) 12.dp else 4.dp,
                top = 10.dp,
                bottom = 10.dp,
              )
              .testTag("side-chat-composer-input"),
            textStyle = MaterialTheme.typography.bodyLarge.copy(color = composerScheme.onSurface),
            cursorBrush = SolidColor(composerScheme.primary),
            maxLines = 5,
            decorationBox = { innerTextField ->
              Box(contentAlignment = Alignment.CenterStart) {
                if (draft.isEmpty()) {
                  Text(
                    text = stringResource(R.string.side_chat_input_placeholder),
                    style = MaterialTheme.typography.bodyLarge,
                    color = composerScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                  )
                }
                innerTextField()
              }
            },
          )
          if (!expanded) {
            SideChatComposerButtons(
              hasPayload = hasPayload,
              isZh = isZh,
              onSend = onSend,
            )
          }
        }
        if (expanded) {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .heightIn(min = COMPOSER_ACTION_TOUCH_HEIGHT)
              .padding(horizontal = 4.dp),
            horizontalArrangement = Arrangement.End,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            SideChatAttachAction(
              enabled = canAttach,
              menuOpen = attachMenuOpen,
              onMenuOpenChange = { attachMenuOpen = it },
              onPickPhotos = onPickPhotos,
              onPickFiles = onPickFiles,
            )
            Spacer(Modifier.weight(1f))
            SideChatComposerButtons(
              hasPayload = hasPayload,
              isZh = isZh,
              onSend = onSend,
            )
          }
        }
      }
    }
  }
}

@Composable
private fun SideChatDraftAttachmentStrip(
  items: List<SideChatDraftAttachment>,
  canRemove: Boolean,
  onRemove: (String) -> Unit,
) {
  val removeLabel = stringResource(R.string.assistant_attachment_remove)
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .horizontalScroll(rememberScrollState())
      .padding(bottom = 8.dp),
    horizontalArrangement = Arrangement.spacedBy(8.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    items.forEach { item ->
      if (item.type == "image") {
        val bitmap = remember(item.id) {
          runCatching { BitmapFactory.decodeByteArray(item.bytes, 0, item.bytes.size) }.getOrNull()
        }
        Box(
          modifier = Modifier
            .size(72.dp)
            .clip(themedCorners(12))
            .background(MaterialTheme.colorScheme.surfaceContainerHigh),
        ) {
          if (bitmap != null) {
            Image(
              bitmap = bitmap.asImageBitmap(),
              contentDescription = item.name,
              modifier = Modifier.fillMaxSize(),
              contentScale = ContentScale.Crop,
            )
          } else {
            Box(Modifier.fillMaxSize().padding(6.dp), contentAlignment = Alignment.Center) {
              Text(item.name, style = MaterialTheme.typography.labelSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
          }
          TextButton(
            onClick = { onRemove(item.id) },
            enabled = canRemove,
            modifier = Modifier
              .align(Alignment.TopEnd)
              .size(28.dp)
              .background(Color.Black.copy(alpha = 0.7f), CircleShape)
              .semantics { contentDescription = "$removeLabel: ${item.name}" },
            contentPadding = PaddingValues(0.dp),
          ) {
            ActionIcon(R.drawable.action_close, size = 12.dp, color = Color.White)
          }
        }
      } else {
        Row(
          modifier = Modifier
            .heightIn(min = 38.dp)
            .clip(themedCorners(12))
            .background(MaterialTheme.colorScheme.surfaceContainerHigh)
            .padding(start = 10.dp, end = 4.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Text(
            item.name,
            style = MaterialTheme.typography.labelMedium,
            modifier = Modifier.widthIn(max = 148.dp),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
          IconButton(
            onClick = { onRemove(item.id) },
            enabled = canRemove,
            modifier = Modifier
              .size(32.dp)
              .semantics { contentDescription = "$removeLabel: ${item.name}" },
          ) {
            ActionIcon(R.drawable.action_close, size = 14.dp, color = MaterialTheme.colorScheme.onSurfaceVariant)
          }
        }
      }
    }
  }
}

@Composable
private fun SideChatAttachAction(
  enabled: Boolean,
  menuOpen: Boolean,
  onMenuOpenChange: (Boolean) -> Unit,
  onPickPhotos: () -> Unit,
  onPickFiles: () -> Unit,
) {
  val label = stringResource(R.string.composer_add_actions)
  Box {
    IconButton(
      onClick = { onMenuOpenChange(true) },
      enabled = enabled,
      modifier = Modifier
        .size(COMPOSER_ACTION_TOUCH_HEIGHT)
        .semantics { contentDescription = label }
        .testTag("side-chat-attach"),
    ) {
      Icon(
        painterResource(R.drawable.action_add),
        contentDescription = null,
        modifier = Modifier.size(22.dp),
        tint = MaterialTheme.colorScheme.onSurface.copy(alpha = if (enabled) 1f else 0.38f),
      )
    }
    DropdownMenu(expanded = menuOpen, onDismissRequest = { onMenuOpenChange(false) }) {
      DropdownMenuItem(
        text = { Text(stringResource(R.string.assistant_action_photos)) },
        leadingIcon = { Icon(painterResource(R.drawable.action_photo), contentDescription = null, modifier = Modifier.size(20.dp)) },
        onClick = {
          onMenuOpenChange(false)
          onPickPhotos()
        },
      )
      DropdownMenuItem(
        text = { Text(stringResource(R.string.assistant_action_local_files)) },
        leadingIcon = { Icon(painterResource(R.drawable.action_folder), contentDescription = null, modifier = Modifier.size(20.dp)) },
        onClick = {
          onMenuOpenChange(false)
          onPickFiles()
        },
      )
    }
  }
}

@Composable
private fun SideChatComposerButtons(
  hasPayload: Boolean,
  isZh: Boolean,
  onSend: () -> Unit,
) {
  val sendLabel = if (isZh) "发送" else "Send"
  val circleColor = if (hasPayload) LocalChatColors.current.action else LocalChatColors.current.action.copy(alpha = 0.32f)
  IconButton(
    onClick = onSend,
    enabled = hasPayload,
    modifier = Modifier
      .size(width = COMPOSER_ACTION_TOUCH_WIDTH, height = COMPOSER_ACTION_TOUCH_HEIGHT)
      .semantics { contentDescription = sendLabel }
      .testTag("side-chat-send"),
  ) {
    Box(
      Modifier
        .size(COMPOSER_ACTION_CIRCLE_SIZE)
        .background(circleColor, CircleShape),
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

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SideChatSettingsModalSheet(
  state: SideChatUiState,
  sideChatId: String,
  parentConversationId: String,
  quotaMode: Boolean,
  isZh: Boolean,
  onDismiss: () -> Unit,
  onOpenSideChat: (String) -> Unit,
  onExtend: () -> Unit = {},
  onUpdateThinking: (String) -> Unit = {},
  onPromote: () -> Unit = {},
  onDelete: (String) -> Unit,
  onClearAllIdle: () -> Unit,
) {
  val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
  val item = state.items.firstOrNull { it.id == sideChatId }
  val activeList = state.activeItems
  val currentItems = activeList.filter { it.parentConversationId == parentConversationId }
  val otherItems = activeList.filter { it.parentConversationId != parentConversationId }
  val idleCount = activeList.count { !it.isRunning && !it.needsAttention }
  var showAllManager by remember { mutableStateOf(quotaMode) }
  var pendingDeleteId by remember { mutableStateOf<String?>(null) }
  var thinkingMenuOpen by remember { mutableStateOf(false) }
  val nowMs = System.currentTimeMillis()
  val attentionColors = LocalAttentionColors.current

  XopcBottomSheet(
    preset = XopcSheetPreset.Large,
    onDismissRequest = onDismiss,
    sheetState = sheetState,
    containerColor = MaterialTheme.colorScheme.surface,
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .navigationBarsPadding()
        .padding(horizontal = 16.dp)
        .padding(bottom = 24.dp),
      verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        if (showAllManager && !quotaMode) {
          IconButton(onClick = { showAllManager = false }) {
            Icon(painterResource(R.drawable.action_back), contentDescription = null)
          }
        }
        Text(
          text = if (showAllManager) {
            "${stringResource(R.string.side_chat_manage_all)} (${activeList.size}/${state.limit})"
          } else {
            stringResource(R.string.side_chat_settings_title)
          },
          style = MaterialTheme.typography.titleMedium,
          modifier = Modifier.weight(1f),
        )
        IconButton(onClick = onDismiss) {
          Icon(painterResource(R.drawable.action_close), contentDescription = null)
        }
      }

      if (showAllManager) {
        if (quotaMode) {
          Text(
            stringResource(R.string.side_chat_quota_reached_hint),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
        if (currentItems.isNotEmpty()) {
          Text(stringResource(R.string.side_chat_group_current), style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
          currentItems.forEach { entry ->
            ManagedSideChatRow(
              entry = entry,
              isZh = isZh,
              isCurrentParent = true,
              nowMs = nowMs,
              clockOffsetMs = state.clockOffsetMs,
              onOpen = { if (!quotaMode) onOpenSideChat(entry.id) },
              onDelete = {
                if (state.isEmpty(entry.id)) onDelete(entry.id) else pendingDeleteId = entry.id
              },
            )
          }
        }
        if (otherItems.isNotEmpty()) {
          Text(stringResource(R.string.side_chat_group_other), style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
          otherItems.forEach { entry ->
            ManagedSideChatRow(
              entry = entry,
              isZh = isZh,
              isCurrentParent = false,
              nowMs = nowMs,
              clockOffsetMs = state.clockOffsetMs,
              onOpen = {},
              onDelete = {
                if (state.isEmpty(entry.id)) onDelete(entry.id) else pendingDeleteId = entry.id
              },
            )
          }
        }
        if (idleCount > 0) {
          TextButton(onClick = onClearAllIdle, modifier = Modifier.fillMaxWidth()) {
            Text(stringResource(R.string.side_chat_clear_idle))
          }
        }
      } else {
        if (item != null && sideChatId !in state.endedById) {
          Surface(shape = themedCorners(14), color = MaterialTheme.colorScheme.surfaceContainerHighest) {
            Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
              Text(
                SideChatPresentation.formatRemaining(
                  SideChatPresentation.remainingMs(item, nowMs, state.clockOffsetMs),
                  isZh,
                ),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
              if (!item.isRunning) {
                TextButton(onClick = onExtend) {
                  Text(stringResource(R.string.side_chat_keep_alive_6h))
                }
              }
            }
          }

          Surface(shape = themedCorners(14), color = MaterialTheme.colorScheme.surfaceContainerHighest) {
            Column(Modifier.fillMaxWidth()) {
              Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Text(stringResource(R.string.side_chat_setting_model), Modifier.weight(1f))
                Text(
                  item.config.modelRef.substringAfterLast('/').ifBlank { if (isZh) "默认" else "Default" },
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  maxLines = 1,
                )
              }
              HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
              Box {
                Row(
                  modifier = Modifier
                    .fillMaxWidth()
                    .clickable { thinkingMenuOpen = true }
                    .padding(horizontal = 14.dp, vertical = 12.dp),
                  verticalAlignment = Alignment.CenterVertically,
                ) {
                  Text(stringResource(R.string.side_chat_setting_thinking), Modifier.weight(1f))
                  Text(item.config.thinkingLevel, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                DropdownMenu(expanded = thinkingMenuOpen, onDismissRequest = { thinkingMenuOpen = false }) {
                  listOf("off", "minimal", "low", "medium", "high", "xhigh", "max").forEach { level ->
                    DropdownMenuItem(
                      text = { Text(level) },
                      onClick = {
                        thinkingMenuOpen = false
                        onUpdateThinking(level)
                      },
                    )
                  }
                }
              }
            }
          }
        }

        Surface(shape = themedCorners(14), color = MaterialTheme.colorScheme.surfaceContainerHighest) {
          Column(Modifier.fillMaxWidth()) {
            if (item != null && sideChatId !in state.endedById) {
              val canSave = !item.isRunning && state.rowsFor(sideChatId).isNotEmpty()
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .clickable(enabled = canSave, onClick = onPromote)
                  .padding(horizontal = 14.dp, vertical = 13.dp),
              ) {
                Text(
                  stringResource(R.string.side_chat_save_as_chat),
                  color = if (canSave) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.5f),
                )
              }
              HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
            }
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .clickable { showAllManager = true }
                .padding(horizontal = 14.dp, vertical = 13.dp),
            ) {
              Text(stringResource(R.string.side_chat_manage_all), Modifier.weight(1f))
              Text("${activeList.size}/${state.limit}", color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
          }
        }

        Button(
          onClick = {
            if (state.isEmpty(sideChatId)) onDelete(sideChatId) else pendingDeleteId = sideChatId
          },
          colors = ButtonDefaults.buttonColors(
            containerColor = MaterialTheme.colorScheme.errorContainer,
            contentColor = MaterialTheme.colorScheme.error,
          ),
          shape = themedCorners(14),
          modifier = Modifier.fillMaxWidth().height(46.dp).testTag("side-chat-settings-delete"),
        ) {
          Text(
            stringResource(if (item?.isRunning == true) R.string.side_chat_stop_delete_action else R.string.side_chat_delete_action),
          )
        }
      }
    }
  }

  pendingDeleteId?.let { targetId ->
    val running = state.items.firstOrNull { it.id == targetId }?.isRunning == true
    AlertDialog(
      onDismissRequest = { pendingDeleteId = null },
      title = {
        Text(stringResource(if (running) R.string.side_chat_stop_delete_title else R.string.side_chat_delete_confirm_title))
      },
      text = {
        Text(stringResource(if (running) R.string.side_chat_stop_delete_desc else R.string.side_chat_delete_confirm_desc))
      },
      confirmButton = {
        TextButton(onClick = {
          pendingDeleteId = null
          onDelete(targetId)
        }) {
          Text(
            stringResource(if (running) R.string.side_chat_stop_delete_action else R.string.side_chat_delete_action),
            color = MaterialTheme.colorScheme.error,
          )
        }
      },
      dismissButton = {
        TextButton(onClick = { pendingDeleteId = null }) {
          Text(stringResource(R.string.conversations_cancel))
        }
      },
    )
  }
}

@Composable
private fun ManagedSideChatRow(
  entry: SideChatView,
  isZh: Boolean,
  isCurrentParent: Boolean,
  nowMs: Long,
  clockOffsetMs: Long,
  onOpen: () -> Unit,
  onDelete: () -> Unit,
) {
  val attentionColors = LocalAttentionColors.current
  Surface(shape = themedCorners(12), color = MaterialTheme.colorScheme.surfaceContainerHighest) {
    Row(
      modifier = Modifier.fillMaxWidth().clickable(onClick = onOpen).padding(horizontal = 12.dp, vertical = 10.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Box(
        Modifier
          .size(8.dp)
          .clip(CircleShape)
          .background(
            when {
              entry.needsAttention -> attentionColors.foreground
              entry.isRunning -> LocalChatColors.current.action
              else -> MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.45f)
            },
          ),
      )
      Column(Modifier.weight(1f)) {
        Text(
          SideChatPresentation.pillTitle(entry, isZh, maxChars = 24),
          style = MaterialTheme.typography.bodyMedium,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        val prefix = if (!isCurrentParent && !entry.parentTitle.isNullOrBlank()) "${entry.parentTitle} · " else ""
        Text(
          prefix + SideChatPresentation.formatRemaining(
            SideChatPresentation.remainingMs(entry, nowMs, clockOffsetMs),
            isZh,
          ),
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
      IconButton(onClick = onDelete, modifier = Modifier.size(34.dp)) {
        Icon(
          painterResource(R.drawable.action_delete),
          contentDescription = stringResource(R.string.side_chat_delete_action),
          tint = MaterialTheme.colorScheme.error,
          modifier = Modifier.size(18.dp),
        )
      }
    }
  }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun SideChatCollarChip(
  entry: SideChatView,
  index: Int,
  isUnread: Boolean,
  isEnded: Boolean,
  isZh: Boolean,
  onOpen: () -> Unit,
  onPromote: () -> Unit,
  onDelete: () -> Unit,
) {
  val attentionColors = LocalAttentionColors.current
  val chatColors = LocalChatColors.current
  var menuOpen by remember { mutableStateOf(false) }

  Box {
    Surface(
      shape = CircleShape,
      color = when {
        entry.needsAttention -> attentionColors.fill
        entry.isRunning -> MaterialTheme.colorScheme.primaryContainer
        else -> MaterialTheme.colorScheme.surface
      },
      modifier = Modifier
        .heightIn(min = 32.dp)
        .clip(CircleShape)
        .combinedClickable(onClick = onOpen, onLongClick = { menuOpen = true })
        .testTag("chat-side-chat-chip-${entry.id}"),
    ) {
      Row(
        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        when {
          entry.needsAttention -> Box(Modifier.size(6.dp).clip(CircleShape).background(attentionColors.foreground))
          entry.isRunning || isUnread -> Box(Modifier.size(6.dp).clip(CircleShape).background(chatColors.action))
          else -> Icon(
            painterResource(R.drawable.chat_dock_conversations),
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(13.dp),
          )
        }
        Text(
          text = SideChatPresentation.pillTitle(entry, isZh, index + 1, 10),
          style = MaterialTheme.typography.labelMedium,
          fontWeight = FontWeight.Medium,
          color = when {
            entry.needsAttention -> attentionColors.foreground
            entry.isRunning -> chatColors.action
            isEnded -> MaterialTheme.colorScheme.onSurfaceVariant
            else -> MaterialTheme.colorScheme.onSurface
          },
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
    DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
      DropdownMenuItem(
        text = { Text(stringResource(R.string.side_chat_title)) },
        onClick = { menuOpen = false; onOpen() },
      )
      if (!entry.isRunning && !isEnded && entry.messageCount > 0) {
        DropdownMenuItem(
          text = { Text(stringResource(R.string.side_chat_save_as_chat)) },
          onClick = { menuOpen = false; onPromote() },
        )
      }
      DropdownMenuItem(
        text = { Text(stringResource(R.string.side_chat_delete_action), color = MaterialTheme.colorScheme.error) },
        onClick = { menuOpen = false; onDelete() },
      )
    }
  }
}

@Composable
internal fun SideChatCollarChipsRow(
  sideChats: SideChatController?,
  sideChatState: SideChatUiState,
  parentConversationId: String?,
  isZh: Boolean,
  onBeforeOpen: () -> Unit,
  onOpenConversation: (String) -> Unit,
) {
  if (sideChats == null || parentConversationId.isNullOrBlank()) return
  val items = sideChatState.itemsForParent(parentConversationId)
  items.forEachIndexed { idx, entry ->
    SideChatCollarChip(
      entry = entry,
      index = idx,
      isUnread = entry.id in sideChatState.unreadIds,
      isEnded = entry.id in sideChatState.endedById,
      isZh = isZh,
      onOpen = {
        onBeforeOpen()
        sideChats.openSheet(entry.id)
      },
      onPromote = {
        sideChats.promote(entry.id) { cid -> onOpenConversation(cid) }
      },
      onDelete = {
        sideChats.dispose(entry.id)
      },
    )
  }
}

@Composable
internal fun SideChatOverlays(
  sideChats: SideChatController?,
  sideChatState: SideChatUiState,
  gatewayId: String?,
  parentConversationId: String?,
  agents: List<ConversationAgent> = emptyList(),
  agentAvatars: Map<String, Bitmap> = emptyMap(),
  connected: Boolean = true,
  onLoadMedia: suspend (String, ConversationMedia) -> ByteArray = { _, _ -> byteArrayOf() },
  onCopyText: ((String) -> Unit)? = null,
  onQuoteToMainChat: (String) -> Unit,
  onOpenConversation: (String) -> Unit,
) {
  if (sideChats == null) return
  LaunchedEffect(gatewayId, parentConversationId) {
    if (gatewayId != null) sideChats.syncAll()
  }
  val isZhLocale = remember { java.util.Locale.getDefault().language.startsWith("zh") }
  val activeSideChatId = sideChatState.openId
  if (sideChatState.sheetOpen && activeSideChatId != null) {
    SideChatModalSheet(
      state = sideChatState,
      sideChatId = activeSideChatId,
      parentConversationId = parentConversationId.orEmpty(),
      isZh = isZhLocale,
      agents = agents,
      agentAvatars = agentAvatars,
      connected = connected,
      onLoadMedia = onLoadMedia,
      onCopyText = onCopyText,
      onCollapse = { sideChats.collapseSheet() },
      onOpenSideChat = { id -> sideChats.openSheet(id) },
      onDraftChange = { text -> sideChats.setDraft(activeSideChatId, text) },
      onAddAttachments = { uris -> sideChats.addDraftAttachments(activeSideChatId, uris) },
      onRemoveAttachment = { attId -> sideChats.removeDraftAttachment(activeSideChatId, attId) },
      onSend = { sideChats.sendMessage(activeSideChatId) },
      onAbort = { sideChats.abort(activeSideChatId) },
      onAnswerClarification = { reqId, cmd -> sideChats.answerClarification(activeSideChatId, reqId, cmd) },
      onExtend = { sideChats.extend(activeSideChatId) },
      onUpdateThinking = { level -> sideChats.updateConfig(activeSideChatId, thinkingLevel = level) },
      onPromote = {
        sideChats.promote(activeSideChatId) { cid ->
          sideChats.collapseSheet()
          onOpenConversation(cid)
        }
      },
      onDelete = { targetId -> sideChats.dispose(targetId) },
      onClearAllIdle = { sideChats.clearAllIdle() },
      onRecreate = { sideChats.recreateFromEnded(activeSideChatId) },
      onQuoteToMainChat = onQuoteToMainChat,
      onOpenPromotedChat = onOpenConversation,
    )
  }
  if (sideChatState.quotaSheetOpen) {
    SideChatSettingsModalSheet(
      state = sideChatState,
      sideChatId = "",
      parentConversationId = parentConversationId.orEmpty(),
      quotaMode = true,
      isZh = isZhLocale,
      onDismiss = { sideChats.closeQuotaSheet() },
      onOpenSideChat = { id ->
        sideChats.closeQuotaSheet()
        sideChats.openSheet(id)
      },
      onDelete = { targetId -> sideChats.dispose(targetId, retryPendingIfUnderLimit = true) },
      onClearAllIdle = { sideChats.clearAllIdle(retryPendingIfUnderLimit = true) },
    )
  }
}
