package ai.xopc.mobile.ui.main

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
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
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalClipboardManager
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
import ai.xopc.mobile.gateway.SideChatEndedReason
import ai.xopc.mobile.gateway.SideChatMessageRow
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
  onCollapse: () -> Unit,
  onOpenSideChat: (String) -> Unit,
  onDraftChange: (String) -> Unit,
  onSend: () -> Unit,
  onAbort: () -> Unit,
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
  val rows = state.rowsFor(sideChatId)
  val draft = state.draftsById[sideChatId].orEmpty()
  var selectingTextSnapshot by remember { mutableStateOf<String?>(null) }
  val endedReason = state.endedById[sideChatId]
  val listState = rememberLazyListState()
  val clipboard = LocalClipboardManager.current

  var settingsOpen by remember { mutableStateOf(false) }
  var switcherOpen by remember { mutableStateOf(false) }
  var selectionExpanded by remember { mutableStateOf(false) }
  var nowMs by remember { mutableLongStateOf(System.currentTimeMillis()) }

  LaunchedEffect(Unit) {
    while (true) {
      delay(30_000L)
      nowMs = System.currentTimeMillis()
    }
  }
  LaunchedEffect(rows.size) {
    if (rows.isNotEmpty()) listState.animateScrollToItem(rows.lastIndex)
  }

  XopcBottomSheet(
    preset = XopcSheetPreset.Immersive,
    onDismissRequest = onCollapse,
    sheetState = sheetState,
    containerColor = MaterialTheme.colorScheme.background,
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
          modifier = Modifier.size(40.dp).background(MaterialTheme.colorScheme.surface, CircleShape)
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
            Surface(shape = CircleShape, color = MaterialTheme.colorScheme.surface) {
              Text(
                text = stringResource(R.string.side_chat_temp_badge),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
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
          modifier = Modifier.size(40.dp).background(MaterialTheme.colorScheme.surface, CircleShape)
            .testTag("side-chat-settings-button"),
        ) {
          Icon(painterResource(R.drawable.action_settings), contentDescription = stringResource(R.string.side_chat_settings_title))
        }
      }

      HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))

      val selection = item?.selections?.firstOrNull()?.summaryText.orEmpty()
      if (selection.isNotEmpty()) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface)
            .clickable { selectionExpanded = !selectionExpanded }
            .padding(horizontal = 14.dp, vertical = 8.dp),
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Text(
            text = selection,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = if (selectionExpanded) 8 else 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))
      }

      // Messages
      LazyColumn(
        state = listState,
        modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = 14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        if (rows.isEmpty() && endedReason == null) {
          item {
            Column(
              modifier = Modifier.fillMaxWidth().padding(top = 64.dp, start = 24.dp, end = 24.dp),
              horizontalAlignment = Alignment.CenterHorizontally,
              verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              Icon(
                painterResource(R.drawable.chat_dock_conversations),
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f),
                modifier = Modifier.size(32.dp),
              )
              Text(stringResource(R.string.side_chat_title), style = MaterialTheme.typography.titleMedium)
              Text(
                stringResource(R.string.side_chat_empty_desc),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
              )
              Text(
                stringResource(R.string.side_chat_temp_desc),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.8f),
                textAlign = TextAlign.Center,
              )
            }
          }
        } else {
          item { Spacer(Modifier.height(4.dp)) }
          items(rows, key = { it.id }) { row ->
            SideChatRowBubble(
              row = row,
              isRunning = item?.isRunning == true,
              stopping = sideChatId in state.stoppingIds,
              isZh = isZh,
              onCopy = { clipboard.setText(AnnotatedString(row.text)) },
              onSelectText = {
                if (row.text.isNotBlank()) selectingTextSnapshot = row.text
              },
              onQuote = {
                onQuoteToMainChat(row.text)
                onCollapse()
              },
              onAbort = onAbort,
            )
          }
          item { Spacer(Modifier.height(8.dp)) }
        }
      }

      // Expiring soon warning (final 5 minutes)
      if (item != null && endedReason == null && SideChatPresentation.isExpiringSoon(item, nowMs, state.clockOffsetMs)) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface)
            .padding(horizontal = 14.dp, vertical = 8.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Text(
            text = SideChatPresentation.formatRemaining(
              SideChatPresentation.remainingMs(item, nowMs, state.clockOffsetMs),
              isZh,
            ),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.weight(1f),
          )
          TextButton(onClick = onExtend) {
            Text(stringResource(R.string.side_chat_keep_alive))
          }
        }
      }

      val err = state.errorById[sideChatId]
      if (!err.isNullOrBlank()) {
        Text(
          text = err,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.error,
          modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 6.dp),
        )
      }

      if (item?.isRunning == true && endedReason == null) {
        val stopping = sideChatId in state.stoppingIds
        val stopLabel = if (stopping) {
          if (isZh) "正在停止" else "Stopping"
        } else {
          if (isZh) "停止" else "Stop"
        }
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 6.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          BrandLoadingIndicator(extent = 14.dp)
          Text(
            text = if (isZh) "正在回复…" else "Replying…",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.weight(1f),
          )
          Surface(
            onClick = onAbort,
            enabled = !stopping,
            shape = CircleShape,
            color = MaterialTheme.colorScheme.surfaceContainerHigh,
            modifier = Modifier
              .semantics { contentDescription = stopLabel }
              .testTag("side-chat-stop"),
          ) {
            Text(
              text = stopLabel,
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
            )
          }
        }
      }

      // Bottom bar: Promoted / Ended / Composer
      when {
        endedReason == SideChatEndedReason.PROMOTED && state.promotedById[sideChatId] != null -> {
          Column(
            modifier = Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Text(stringResource(R.string.side_chat_saved_title), style = MaterialTheme.typography.titleSmall)
            Text(
              stringResource(R.string.side_chat_saved_desc),
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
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
            modifier = Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surface).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Text(
              stringResource(if (endedReason == SideChatEndedReason.UNAVAILABLE) R.string.side_chat_unavailable_title else R.string.side_chat_expired_title),
              style = MaterialTheme.typography.titleSmall,
            )
            Text(
              stringResource(R.string.side_chat_expired_desc),
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Button(onClick = onRecreate, modifier = Modifier.fillMaxWidth()) {
              Text(stringResource(if (draft.isNotBlank()) R.string.side_chat_new_with_draft else R.string.side_chat_new))
            }
          }
        }
        else -> {
          SideChatComposerBar(
            draft = draft,
            isZh = isZh,
            onDraftChange = onDraftChange,
            onSend = onSend,
          )
        }
      }
    }
  }

  selectingTextSnapshot?.let { snapshot ->
    ChatTextSelectionSheet(
      sourceText = snapshot,
      onCopy = { selected -> clipboard.setText(AnnotatedString(selected)) },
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
  isZh: Boolean,
  onDraftChange: (String) -> Unit,
  onSend: () -> Unit,
) {
  var composerFocused by remember { mutableStateOf(false) }
  val hasText = draft.isNotBlank()
  val expanded = (composerFocused && WindowInsets.isImeVisible) || draft.isNotEmpty()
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
              Box {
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
            SideChatComposerButtons(
              hasText = hasText,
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
private fun SideChatComposerButtons(
  hasText: Boolean,
  isZh: Boolean,
  onSend: () -> Unit,
) {
  if (hasText) {
    val sendLabel = if (isZh) "发送" else "Send"
    IconButton(
      onClick = onSend,
      modifier = Modifier
        .size(width = COMPOSER_ACTION_TOUCH_WIDTH, height = COMPOSER_ACTION_TOUCH_HEIGHT)
        .semantics { contentDescription = sendLabel }
        .testTag("side-chat-send"),
    ) {
      Box(
        Modifier
          .size(COMPOSER_ACTION_CIRCLE_SIZE)
          .background(LocalChatColors.current.action, CircleShape),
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
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun SideChatRowBubble(
  row: SideChatMessageRow,
  isRunning: Boolean,
  stopping: Boolean,
  isZh: Boolean,
  onCopy: () -> Unit,
  onSelectText: () -> Unit,
  onQuote: () -> Unit,
  onAbort: () -> Unit,
) {
  if (row.role == "user") {
    var menuOpen by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
      Box {
        Surface(
          shape = themedCorners(16),
          color = MaterialTheme.colorScheme.surfaceContainerHighest,
          modifier = Modifier
            .widthIn(max = 300.dp)
            .combinedClickable(onClick = {}, onLongClick = { if (row.text.isNotBlank()) menuOpen = true }),
        ) {
          Text(
            text = row.text,
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurface,
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
          )
        }
        DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
          DropdownMenuItem(
            text = { Text(stringResource(R.string.assistant_copy)) },
            onClick = {
              menuOpen = false
              onCopy()
            },
          )
          DropdownMenuItem(
            text = { Text(stringResource(R.string.assistant_select_text)) },
            onClick = {
              menuOpen = false
              onSelectText()
            },
          )
        }
      }
    }
  } else {
    var menuOpen by remember { mutableStateOf(false) }
    Box(Modifier.fillMaxWidth()) {
      Surface(
        shape = themedCorners(16),
        color = MaterialTheme.colorScheme.surface,
        modifier = Modifier
          .fillMaxWidth()
          .combinedClickable(onClick = {}, onLongClick = { menuOpen = true }),
      ) {
        Text(
          text = row.text,
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurface,
          modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
        )
      }
      DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
        DropdownMenuItem(
          text = { Text(stringResource(R.string.assistant_copy)) },
          onClick = {
            menuOpen = false
            onCopy()
          },
        )
        if (row.text.isNotBlank()) {
          DropdownMenuItem(
            text = { Text(stringResource(R.string.assistant_select_text)) },
            onClick = {
              menuOpen = false
              onSelectText()
            },
          )
        }
        DropdownMenuItem(
          text = { Text(stringResource(R.string.side_chat_quote_to_main)) },
          onClick = {
            menuOpen = false
            onQuote()
          },
        )
        if (isRunning) {
          DropdownMenuItem(
            text = {
              Text(
                if (stopping) (if (isZh) "正在停止" else "Stopping")
                else (if (isZh) "停止回答" else "Stop"),
                color = MaterialTheme.colorScheme.error,
              )
            },
            enabled = !stopping,
            onClick = {
              menuOpen = false
              onAbort()
            },
          )
        }
      }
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
      onCollapse = { sideChats.collapseSheet() },
      onOpenSideChat = { id -> sideChats.openSheet(id) },
      onDraftChange = { text -> sideChats.setDraft(activeSideChatId, text) },
      onSend = { sideChats.sendMessage(activeSideChatId) },
      onAbort = { sideChats.abort(activeSideChatId) },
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
