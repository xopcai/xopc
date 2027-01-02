package ai.xopc.mobile.ui.main

import android.graphics.Bitmap
import ai.xopc.mobile.ui.compliance.ChatComplianceNotice
import android.graphics.BitmapFactory
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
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
import ai.xopc.mobile.gateway.ChatAttachment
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

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class, ExperimentalLayoutApi::class)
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
  var promoteDraftConfirmOpen by remember(sideChatId) { mutableStateOf(false) }
  var switcherOpen by remember { mutableStateOf(false) }
  var selectionExpanded by remember { mutableStateOf(false) }
  var followBottom by remember(sideChatId) { mutableStateOf(true) }
  var userScrolledTowardLatest by remember(sideChatId) { mutableStateOf(false) }
  var nowMs by remember { mutableLongStateOf(System.currentTimeMillis()) }
  val listDraggedState = listState.interactionSource.collectIsDraggedAsState()

  val photoPicker = rememberLauncherForActivityResult(
    ActivityResultContracts.PickMultipleVisualMedia(ChatAttachmentStore.MAX_ATTACHMENTS),
  ) { uris ->
    if (uris.isNotEmpty()) onAddAttachments(uris)
  }
  val documentPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
    if (uri != null) onAddAttachments(listOf(uri))
  }

  val density = LocalDensity.current
  val imeInsets = WindowInsets.ime
  val latestImeVisible by rememberUpdatedState(WindowInsets.isImeVisible)
  val imeOccupying by remember(density, imeInsets) {
    derivedStateOf { shouldTreatImeAsOccupying(latestImeVisible, imeInsets.getBottom(density)) }
  }
  val dismissThresholdPx = with(density) { 8.dp.toPx() }
  val scrollKeyboardDismissGuard = remember(sideChatId, dismissThresholdPx) {
    ChatScrollKeyboardDismissGuard(dismissThresholdPx)
  }
  val scrollDirectionDeadzonePx = with(density) { 12.dp.toPx() }
  val scrollDirectionTracker = remember(sideChatId, scrollDirectionDeadzonePx) {
    ChatScrollDirectionTracker(scrollDirectionDeadzonePx)
  }
  val latestImeOccupying by rememberUpdatedState(imeOccupying)
  val latestFollowBottom by rememberUpdatedState(followBottom)
  val latestIsRunning by rememberUpdatedState(isRunning)
  val latestHasLiveMessages by rememberUpdatedState(liveMessageIds.isNotEmpty())
  val latestDismissKeyboard by rememberUpdatedState {
    focusManager.clearFocus(force = true)
    keyboardController?.hide()
    Unit
  }

  val scrollDirection = remember(listState, scrollKeyboardDismissGuard, scrollDirectionTracker) {
    object : NestedScrollConnection {
      override fun onPreScroll(available: androidx.compose.ui.geometry.Offset, source: NestedScrollSource): androidx.compose.ui.geometry.Offset {
        if (source == NestedScrollSource.UserInput && available.y != 0f) {
          if (scrollKeyboardDismissGuard.onVerticalUserDrag(available.y, latestImeOccupying)) {
            latestDismissKeyboard()
          }
          val atTopOfShortList = available.y > 0f && !listState.canScrollBackward && !listState.canScrollForward
          val atBottomEdge = available.y < 0f && !listState.canScrollForward
          if (atTopOfShortList || atBottomEdge) {
            if (atBottomEdge && !latestFollowBottom && scrollDirectionTracker.onVerticalUserDrag(available.y)) {
              userScrolledTowardLatest = true
            }
            return androidx.compose.ui.geometry.Offset.Zero
          }
          followBottom = false
          userScrolledTowardLatest = scrollDirectionTracker.onVerticalUserDrag(available.y)
        }
        return androidx.compose.ui.geometry.Offset.Zero
      }

      override suspend fun onPostFling(
        consumed: androidx.compose.ui.unit.Velocity,
        available: androidx.compose.ui.unit.Velocity,
      ): androidx.compose.ui.unit.Velocity {
        scrollKeyboardDismissGuard.resetGesture()
        scrollDirectionTracker.reset()
        return androidx.compose.ui.unit.Velocity.Zero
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
  LaunchedEffect(rows.size, tailSignature, showLiveStatus, followBottom, listState.isScrollInProgress, listDraggedState.value) {
    if (!followBottom || listState.isScrollInProgress || listDraggedState.value) return@LaunchedEffect
    val totalItems = rows.size + (if (showLiveStatus) 1 else 0)
    if (totalItems > 0) {
      listState.scrollToItem(totalItems - 1)
    }
  }
  LaunchedEffect(listState.isScrollInProgress, listDraggedState.value) {
    if (!listState.isScrollInProgress && !listDraggedState.value) {
      scrollKeyboardDismissGuard.resetGesture()
      scrollDirectionTracker.reset()
      if (userScrolledTowardLatest && !listState.canScrollForward) {
        followBottom = true
        userScrolledTowardLatest = false
      }
    }
  }

  val activeAgentId = item?.config?.agentId.orEmpty().ifBlank { "main" }
  val activeAgent = agents.firstOrNull { it.id == activeAgentId }
  val activeAgentName = activeAgent?.let { agentDisplayName(it) } ?: activeAgentId
  val clarificationRequest = remember(item?.clarification, sideChatId, state.clockOffsetMs) {
    item?.clarification?.toClarificationRequest(sideChatId, state.clockOffsetMs)
  }
  val hasMessages = state.hasMessagesFor(sideChatId)
  val hasDisplayMessages = state.hasSavedMessagesFor(sideChatId) || (hasMessages && sideChatId !in state.sendingIds)
  val hasDraft = state.hasDraftFor(sideChatId)
  val isPromoting = sideChatId in state.promotingIds
  val isPromoteBusy = state.isBusyForPromote(sideChatId)
  val showSavePill = item != null && endedReason == null && hasDisplayMessages
  val canSaveNow = showSavePill && !isPromoteBusy && !isPromoting && connected
  val requestSaveAsChat: () -> Unit = {
    when {
      isPromoting -> Unit
      isPromoteBusy -> xopcShowToast(context, R.string.side_chat_save_busy)
      !hasMessages -> xopcShowToast(context, R.string.side_chat_save_empty)
      !connected -> Unit
      hasDraft -> promoteDraftConfirmOpen = true
      else -> onPromote()
    }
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
          XopcDropdownMenu(expanded = switcherOpen, onDismissRequest = { switcherOpen = false }) {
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
      var sideChatViewportBounds by remember { mutableStateOf<Rect?>(null) }
      Box(
        modifier = Modifier
          .weight(1f)
          .fillMaxWidth()
          .onGloballyPositioned { if (it.isAttached) sideChatViewportBounds = it.boundsInRoot() },
      ) {
      LazyColumn(
        state = listState,
        modifier = Modifier
          .fillMaxWidth()
          .fillMaxHeight()
          .pointerInput(listState, scrollDirectionTracker) {
            awaitEachGesture {
              awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
              if (latestFollowBottom && shouldPauseAutoFollowOnTouchDown(
                  activeRunId = if (latestIsRunning) sideChatId else null,
                  sending = false,
                  hasLiveMessages = latestHasLiveMessages,
                )) {
                followBottom = false
                userScrolledTowardLatest = false
                scrollDirectionTracker.reset()
              }
            }
          }
          .nestedScroll(scrollDirection)
          .testTag("side-chat-message-list"),
        contentPadding = PaddingValues(
          start = XopcDesignTokens.PagePaddingX,
          end = XopcDesignTokens.PagePaddingX,
          top = if (showSavePill) 48.dp else 12.dp,
          bottom = 12.dp,
        ),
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
            val canOpenMessageActions = row.text.isNotBlank() || (isRunning && !stopping && row.role == "assistant")
            if (messageActionsId == row.renderId && !canOpenMessageActions) {
              LaunchedEffect(row.renderId) { messageActionsId = null }
            }
            CompositionLocalProvider(LocalChatMessageViewportBounds provides sideChatViewportBounds) {
            ChatMessageCard(
              message = row,
              onReading = {
                if (shouldPauseAutoFollowOnTouchDown(
                    activeRunId = if (isRunning) sideChatId else null,
                    sending = false,
                    hasLiveMessages = liveMessageIds.isNotEmpty(),
                  )) {
                  followBottom = false
                  userScrolledTowardLatest = false
                }
              },
              streaming = isStreamingRow,
              revealAnswer = row.answerConfirmed && !row.conversationSurface && isLive,
              actionsEnabled = canOpenMessageActions,
              onMore = { messageActionsId = row.renderId },
              onDismissMenu = { messageActionsId = null },
              menuContent = if (canOpenMessageActions) {
                messageActionsId?.takeIf { it == row.renderId }?.let {
                {
                  val quickActions = buildList {
                    if (row.text.isNotBlank()) {
                      add(
                        ChatMessageQuickAction(
                          id = "copy",
                          label = R.string.assistant_copy,
                          icon = R.drawable.message_copy,
                        ) {
                          messageActionsId = null
                          copyText(row.text)
                        },
                      )
                      if (row.role == "assistant") {
                        add(
                          ChatMessageQuickAction(
                            id = "quote",
                            label = R.string.side_chat_quote_to_main,
                            icon = R.drawable.message_reply,
                          ) {
                            messageActionsId = null
                            onQuoteToMainChat(row.text)
                            onCollapse()
                          },
                        )
                      }
                    }
                  }
                  ChatMessagePopoverQuickRow(quickActions)
                  if (quickActions.isNotEmpty() && row.text.isNotBlank()) {
                    ChatMessagePopoverDivider()
                  }
                  if (row.text.isNotBlank()) {
                    ChatMessagePopoverListItem(
                      label = R.string.assistant_select_text,
                      icon = R.drawable.message_select_text,
                      id = "select-text",
                    ) {
                      messageActionsId = null
                      selectingTextSnapshot = row.text
                    }
                    if (row.role == "assistant") {
                      ChatMessagePopoverListItem(
                        label = R.string.conversations_share,
                        icon = R.drawable.message_share,
                        id = "share",
                      ) {
                        messageActionsId = null
                        shareMessageText(context, row.text)
                      }
                      if (codeText.isNotEmpty()) {
                        ChatMessagePopoverListItem(
                          label = R.string.assistant_copy_code,
                          icon = R.drawable.message_copy,
                          id = "copy-code",
                        ) {
                          messageActionsId = null
                          copyText(codeText)
                        }
                      }
                    }
                  }
                  if (isRunning && !stopping && row.role == "assistant") {
                    if (row.text.isNotBlank()) {
                      XopcMenuDangerSeparator()
                    }
                    ChatMessagePopoverListItem(
                      label = R.string.assistant_stop,
                      icon = R.drawable.action_close,
                      id = "stop-run",
                      destructive = true,
                    ) {
                      messageActionsId = null
                      onAbort()
                    }
                  }
                }
              }
              } else null,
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
                modifier = Modifier.testTag("side-chat-live-status"),
              )
            }
          }
        }
      }
      if (showSavePill) {
        val pillTint = if (canSaveNow) scheme.onSurface else scheme.onSurfaceVariant.copy(alpha = 0.55f)
        Surface(
          shape = CircleShape,
          color = floatingPillSurfaceColor(scheme).copy(alpha = 0.94f),
          modifier = Modifier
            .align(Alignment.TopEnd)
            .padding(top = 8.dp, end = 12.dp)
            .clip(CircleShape)
            .clickable(enabled = !isPromoting && (canSaveNow || isPromoteBusy)) { requestSaveAsChat() }
            .testTag("side-chat-save-pill"),
        ) {
          Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            if (isPromoting) {
              CircularProgressIndicator(
                modifier = Modifier.size(13.dp),
                strokeWidth = 1.8.dp,
                color = pillTint,
              )
            } else {
              Icon(
                painterResource(R.drawable.side_chat_promote),
                contentDescription = null,
                tint = pillTint,
                modifier = Modifier.size(14.dp),
              )
            }
            Text(
              text = stringResource(if (isPromoting) R.string.side_chat_saving_chat else R.string.side_chat_save_short),
              style = MaterialTheme.typography.labelMedium,
              fontWeight = FontWeight.Medium,
              color = pillTint,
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
            sideChatId = sideChatId,
            draft = draft,
            draftAttachments = draftAttachments,
            sending = sideChatId in state.sendingIds || isPromoting,
            isRunning = isRunning && clarificationRequest == null && !isPromoting,
            stopping = stopping,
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
            onStop = onAbort,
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
      connected = connected,
      onDismiss = { settingsOpen = false },
      onOpenSideChat = { nextId ->
        settingsOpen = false
        onOpenSideChat(nextId)
      },
      onExtend = onExtend,
      onUpdateThinking = onUpdateThinking,
      onPromote = {
        settingsOpen = false
        requestSaveAsChat()
      },
      onDelete = { targetId ->
        onDelete(targetId)
        if (targetId == sideChatId) settingsOpen = false
      },
      onClearAllIdle = onClearAllIdle,
    )
  }

  if (promoteDraftConfirmOpen) {
    AlertDialog(
      onDismissRequest = { promoteDraftConfirmOpen = false },
      title = { Text(stringResource(R.string.side_chat_save_draft_title)) },
      text = { Text(stringResource(R.string.side_chat_save_draft_desc)) },
      confirmButton = {
        TextButton(onClick = {
          promoteDraftConfirmOpen = false
          onPromote()
        }) {
          Text(stringResource(R.string.side_chat_save_draft_action))
        }
      },
      dismissButton = {
        TextButton(onClick = { promoteDraftConfirmOpen = false }) {
          Text(stringResource(R.string.conversations_cancel))
        }
      },
    )
  }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SideChatComposerBar(
  sideChatId: String,
  draft: String,
  draftAttachments: List<SideChatDraftAttachment>,
  sending: Boolean,
  isRunning: Boolean,
  stopping: Boolean,
  onDraftChange: (String) -> Unit,
  onPickPhotos: () -> Unit,
  onPickFiles: () -> Unit,
  onRemoveAttachment: (String) -> Unit,
  onSend: () -> Unit,
  onStop: () -> Unit,
) {
  val focusManager = LocalFocusManager.current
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
  var attachMenuOpen by remember { mutableStateOf(false) }
  val hasPayload = draft.isNotBlank() || draftAttachments.isNotEmpty()
  val expanded = (composerFocused && imeOccupying) || draft.isNotEmpty() || draftAttachments.isNotEmpty()
  val canAttach = draftAttachments.size < ChatAttachmentStore.MAX_ATTACHMENTS && !sending
  val composerScheme = MaterialTheme.colorScheme
  val attachmentModels = remember(draftAttachments) {
    draftAttachments.map { ChatAttachment(it.id, it.type, it.name, it.mimeType, it.size) }
  }
  val attachmentBytes = remember(draftAttachments) {
    draftAttachments.associate { it.id to it.bytes }
  }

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
    DraftAttachmentStrip(
      items = attachmentModels,
      scopeKey = "side-chat:$sideChatId",
      tagPrefix = "side-chat",
      canRemove = !sending,
      onRemove = onRemoveAttachment,
      onPreviewImage = { item ->
        attachmentBytes[item.id]?.let { bytes ->
          decodeChatThumbnail(bytes, 1024)
        }
      },
      onPreviewFile = { item -> attachmentBytes[item.id] },
    )
    ChatComposerShell(
      expanded = expanded,
      surfaceColor = floatingPillSurfaceColor(composerScheme),
      shellTag = "side-chat-composer-shell",
      leadingAction = {
        SideChatAttachAction(
          enabled = canAttach,
          menuOpen = attachMenuOpen,
          onMenuOpenChange = { attachMenuOpen = it },
          onPickPhotos = onPickPhotos,
          onPickFiles = onPickFiles,
        )
      },
      inputSlot = {
        BasicTextField(
          value = draft,
          onValueChange = onDraftChange,
          modifier = Modifier
            .weight(1f)
            .heightIn(min = 48.dp)
            .onFocusChanged { composerFocused = it.isFocused }
            .padding(horizontal = 12.dp, vertical = 10.dp)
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
      },
      trailingActions = {
        val showStop = !hasPayload && isRunning
        val motionAllowed = rememberMotionAllowed()
        AnimatedContent(
          targetState = showStop,
          transitionSpec = {
            val ms = xopcMotionDuration(XopcMotionTokens.MicroMs, motionAllowed)
            (scaleIn(tween(ms), initialScale = 0.78f) + fadeIn(tween(ms))) togetherWith
              (scaleOut(tween(ms), targetScale = 0.78f) + fadeOut(tween(ms)))
          },
          label = "side-chat-trailing-cta",
        ) { stopVisible ->
          if (stopVisible) {
            ComposerStopButton(
              stopping = stopping,
              onClick = onStop,
              buttonTag = "side-chat-stop",
            )
          } else {
            ComposerSendButton(
              enabled = hasPayload && !sending,
              onClick = onSend,
              contentDescription = stringResource(R.string.assistant_send),
              buttonTag = "side-chat-send",
              circleTag = "side-chat-send-circle",
            )
          }
        }
      },
    )
    ChatComplianceNotice()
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
    XopcDropdownMenu(expanded = menuOpen, onDismissRequest = { onMenuOpenChange(false) }) {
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

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SideChatSettingsModalSheet(
  state: SideChatUiState,
  sideChatId: String,
  parentConversationId: String,
  quotaMode: Boolean,
  isZh: Boolean,
  connected: Boolean = true,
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
  val settingsContext = LocalContext.current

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
                XopcDropdownMenu(expanded = thinkingMenuOpen, onDismissRequest = { thinkingMenuOpen = false }) {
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
              val hasMessages = state.hasMessagesFor(sideChatId)
              val isPromoting = sideChatId in state.promotingIds
              val isPromoteBusy = state.isBusyForPromote(sideChatId)
              val canSave = !isPromoteBusy && !isPromoting && hasMessages && connected
              val statusHint = when {
                isPromoting -> stringResource(R.string.side_chat_saving_chat)
                isPromoteBusy -> stringResource(R.string.side_chat_save_busy)
                !hasMessages -> stringResource(R.string.side_chat_save_empty)
                else -> null
              }
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .clickable(enabled = !isPromoting && (canSave || isPromoteBusy || !hasMessages)) {
                    when {
                      isPromoteBusy -> xopcShowToast(settingsContext, R.string.side_chat_save_busy)
                      !hasMessages -> xopcShowToast(settingsContext, R.string.side_chat_save_empty)
                      !connected -> Unit
                      else -> onPromote()
                    }
                  }
                  .padding(horizontal = 14.dp, vertical = 13.dp)
                  .testTag("side-chat-settings-save"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                  Text(
                    stringResource(R.string.side_chat_save_as_chat),
                    color = if (canSave) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f),
                  )
                  if (statusHint != null) {
                    Text(
                      statusHint,
                      style = MaterialTheme.typography.bodySmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                  }
                }
                if (isPromoting) {
                  CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
                }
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
    XopcDropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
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
  onOpenConversation: (String, String?, String?) -> Unit,
) {
  if (sideChats == null || parentConversationId.isNullOrBlank()) return
  val collarContext = LocalContext.current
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
        sideChats.promote(entry.id) { cid ->
          xopcShowToast(collarContext, R.string.side_chat_saved_title)
          onOpenConversation(cid, entry.config.agentId, entry.preview)
        }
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
  onOpenConversation: (String, String?, String?) -> Unit,
) {
  if (sideChats == null) return
  LaunchedEffect(gatewayId, parentConversationId) {
    if (gatewayId != null) sideChats.syncAll()
  }
  val overlayContext = LocalContext.current
  val isZhLocale = remember { java.util.Locale.getDefault().language.startsWith("zh") }
  val activeSideChatId = sideChatState.openId
  if (sideChatState.sheetOpen && activeSideChatId != null) {
    val activeItem = sideChatState.items.firstOrNull { it.id == activeSideChatId }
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
        sideChats.promote(activeSideChatId) {
          xopcShowToast(overlayContext, R.string.side_chat_saved_title)
        }
      },
      onDelete = { targetId -> sideChats.dispose(targetId) },
      onClearAllIdle = { sideChats.clearAllIdle() },
      onRecreate = { sideChats.recreateFromEnded(activeSideChatId) },
      onQuoteToMainChat = onQuoteToMainChat,
      onOpenPromotedChat = { cid ->
        onOpenConversation(cid, activeItem?.config?.agentId, activeItem?.preview)
      },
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
