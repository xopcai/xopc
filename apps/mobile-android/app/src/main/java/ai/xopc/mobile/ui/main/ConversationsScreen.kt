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
internal fun ConversationsScreen(
  connection: ConnectionUiState,
  insets: PaddingValues,
  onSearchChange: (String) -> Unit,
  onRefresh: () -> Unit,
  onLoadMore: () -> Unit,
  onCreateConversation: () -> Unit,
  onStartWithAgent: ((String) -> Unit)? = null,
  onReloadAgents: () -> Unit = {},
  onSelectConversation: (String) -> Unit,
  onSelectTaskChild: (String, String) -> Unit,
  onBeginRename: (String) -> Unit,
  onTogglePin: (String) -> Unit,
  onToggleArchive: (String) -> Unit,
  onMarkRead: (String, String?, Long?) -> Unit = { _, _, _ -> },
  onMarkAllRead: () -> Unit = {},
  onBatchConversations: (List<String>, String) -> Unit,
  onBeginShare: (String) -> Unit,
  onScheduleDelete: (String) -> Unit,
  onUndoDelete: () -> Unit,
  onExit: (() -> Unit)? = null,
  startSearching: Boolean = false,
  onScope: (ConversationHistoryScope?) -> Unit,
  onLoadProjects: () -> Unit,
  onOpenSidebar: (() -> Unit)? = null,
  bottomChromeInset: Dp = 0.dp,
  scrollToTopRevision: Int = 0,
  sidebarGesture: Modifier = Modifier,
) {
  val isConversationsRoot = onOpenSidebar != null && onExit == null
  val navigation = rememberNavigationPreferences()
  var mode by rememberSaveable(connection.profile?.gatewayId, startSearching) {
    mutableStateOf(if (startSearching) "recent"
      else navigation.selection("conversation-history", listOf("recent", "projects"), "recent"))
  }
  var groupId by rememberSaveable(connection.profile?.gatewayId, startSearching) { mutableStateOf("") }
  var groupName by rememberSaveable(connection.profile?.gatewayId, startSearching) { mutableStateOf("") }
  var groupQuery by rememberSaveable(connection.profile?.gatewayId, startSearching) { mutableStateOf("") }
  val browsingGroups = mode != "recent" && groupId.isEmpty()
  val scope = when {
    mode == "projects" && groupId == "unassigned" -> ConversationHistoryScope.Unassigned
    mode == "projects" && groupId.isNotEmpty() -> ConversationHistoryScope.Project(groupId)
    else -> ConversationHistoryScope.Recent
  }
  val currentScopeSetter by rememberUpdatedState(onScope)
  DisposableEffect(connection.profile?.gatewayId) {
    onDispose { currentScopeSetter(null) }
  }
  LaunchedEffect(connection.profile?.gatewayId, browsingGroups, scope) {
    if (!browsingGroups) onScope(scope)
  }
  LaunchedEffect(mode, connection.profile?.gatewayId) {
    if (mode == "projects") onLoadProjects()
  }
  var menuConversationId by rememberSaveable { mutableStateOf<String?>(null) }
  var searchOpen by remember(startSearching) { mutableStateOf(startSearching) }
  var expandedTaskParents by rememberSaveable { mutableStateOf(emptyList<String>()) }
  var collapsedTaskParents by rememberSaveable { mutableStateOf(emptyList<String>()) }
  var selecting by rememberSaveable(connection.profile?.gatewayId) { mutableStateOf(false) }
  var selectedIds by rememberSaveable(connection.profile?.gatewayId) { mutableStateOf(emptyList<String>()) }
  var confirmBatchDelete by rememberSaveable(connection.profile?.gatewayId) { mutableStateOf(false) }
  var expertPickerOpen by rememberSaveable(connection.profile?.gatewayId) { mutableStateOf(false) }
  var expertPickerQuery by rememberSaveable(connection.profile?.gatewayId) { mutableStateOf("") }
  val agentsById = remember(connection.agents) {
    connection.agents.associateBy { it.id }
  }
  LaunchedEffect(connection.batchConversationRevision) {
    if (connection.batchConversationRevision > 0) {
      selectedIds = connection.batchConversationFailedIds
      selecting = selectedIds.isNotEmpty()
    }
  }
  val listState = rememberLazyListState()
  val currentLoadMore by rememberUpdatedState(onLoadMore)
  var lastAppliedScopeKey by rememberSaveable(connection.profile?.gatewayId) { mutableStateOf("") }
  val currentScopeKey = "${connection.profile?.gatewayId}:$scope:${connection.conversationSearch}"
  LaunchedEffect(currentScopeKey) {
    if (lastAppliedScopeKey.isNotEmpty() && lastAppliedScopeKey != currentScopeKey) {
      listState.scrollToItem(0)
      expandedTaskParents = emptyList()
      collapsedTaskParents = emptyList()
    }
    lastAppliedScopeKey = currentScopeKey
  }
  LaunchedEffect(connection.profile?.gatewayId, connection.conversationSearch,
    connection.conversationsHasMore, connection.conversationsLoading,
    connection.conversationsLoadingMore, connection.conversationsMoreError, browsingGroups) {
    if (browsingGroups || !connection.conversationsHasMore || connection.conversationsLoading ||
      connection.conversationsLoadingMore || connection.conversationsMoreError) return@LaunchedEffect
    if (ConversationGroups.visibleHistory(connection.conversations).isEmpty()) {
      currentLoadMore()
      return@LaunchedEffect
    }
    snapshotFlow {
      val layout = listState.layoutInfo
      layout.totalItemsCount > 0 &&
        (layout.visibleItemsInfo.lastOrNull()?.index ?: -1) >= layout.totalItemsCount - 2
    }.collect { nearEnd -> if (nearEnd) currentLoadMore() }
  }
  val focusManager = LocalFocusManager.current
  val keyboardController = LocalSoftwareKeyboardController.current
  val menuConversation = connection.conversations.firstOrNull { it.id == menuConversationId && !it.isLocalDraft }
  if (menuConversation != null) XopcBottomSheet(XopcSheetPreset.Compact, onDismissRequest = { menuConversationId = null }) {
    val managementEnabled = !connection.renamingConversation && connection.pinningConversationId == null &&
      connection.archivingConversationId == null && !connection.conversationShareBusy
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
      verticalArrangement = Arrangement.spacedBy(4.dp)) {
      Text(menuConversation.title, style = MaterialTheme.typography.titleMedium, maxLines = 2,
        overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp))
      val menuUnread = resolveConversationRowUnreadCount(
        connection.conversationUnreadById[menuConversation.id],
        menuConversation.unreadCount,
        connection.conversationUnreadSummaryLoaded,
      )
      if (menuUnread > 0) {
        val unreadItem = connection.conversationUnreadById[menuConversation.id]
        TextButton(onClick = {
          menuConversationId = null
          onMarkRead(menuConversation.id, unreadItem?.transcriptId ?: menuConversation.transcriptId,
            unreadItem?.lastSeq ?: menuConversation.lastSeq)
        },
          enabled = managementEnabled,
          modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("mark-read-conversation-${menuConversation.id}")) {
          Text(stringResource(R.string.conversations_mark_read), modifier = Modifier.fillMaxWidth())
        }
      }
      TextButton(onClick = { menuConversationId = null; onBeginShare(menuConversation.id) },
        enabled = managementEnabled,
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("share-conversation-${menuConversation.id}")) {
        Text(stringResource(R.string.conversations_share), modifier = Modifier.fillMaxWidth())
      }
      TextButton(onClick = { menuConversationId = null; onBeginRename(menuConversation.id) },
        enabled = managementEnabled,
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("rename-conversation-${menuConversation.id}")) {
        Text(stringResource(R.string.conversations_rename), modifier = Modifier.fillMaxWidth())
      }
      TextButton(onClick = { menuConversationId = null; onTogglePin(menuConversation.id) },
        enabled = managementEnabled,
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("pin-conversation-${menuConversation.id}")) {
        Text(stringResource(if (menuConversation.status == "pinned") R.string.conversations_unpin
          else R.string.conversations_pin), modifier = Modifier.fillMaxWidth())
      }
      TextButton(onClick = { menuConversationId = null; onToggleArchive(menuConversation.id) },
        enabled = managementEnabled,
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("archive-conversation-${menuConversation.id}")) {
        Text(stringResource(if (menuConversation.status == "archived") R.string.conversations_unarchive
          else R.string.conversations_archive), modifier = Modifier.fillMaxWidth())
      }
      TextButton(onClick = {
        menuConversationId = null
        selectedIds = listOf(menuConversation.id)
        selecting = true
      }, enabled = managementEnabled,
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("select-conversation-${menuConversation.id}")) {
        Text(stringResource(R.string.conversations_select), modifier = Modifier.fillMaxWidth())
      }
      HorizontalDivider()
      TextButton(onClick = { menuConversationId = null; onScheduleDelete(menuConversation.id) },
        enabled = managementEnabled && connection.pendingDeleteId == null && !connection.sending &&
          (menuConversation.id != connection.selectedConversationId ||
            (connection.activeRunId == null && connection.pendingInput == null)),
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("delete-conversation-${menuConversation.id}")) {
        Text(stringResource(R.string.conversations_delete), color = MaterialTheme.colorScheme.error,
          modifier = Modifier.fillMaxWidth())
      }
      TextButton(onClick = { menuConversationId = null }, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
        Text(stringResource(R.string.conversations_cancel))
      }
    }
  }
  if (expertPickerOpen) XopcBottomSheet(XopcSheetPreset.Medium, onDismissRequest = { expertPickerOpen = false }) {
    LaunchedEffect(Unit) {
      if (connection.agents.isEmpty() && !connection.agentsLoading) onReloadAgents()
    }
    ChatOptionsPanel(stringResource(R.string.assistant_agent), 560.dp, { expertPickerOpen = false }) {
      OutlinedTextField(expertPickerQuery, { expertPickerQuery = it }, modifier = Modifier.fillMaxWidth(),
        label = { Text(stringResource(R.string.assistant_agent_search)) }, singleLine = true)
      if (connection.agentsLoading && connection.agents.isEmpty()) ChatOptionsSkeleton()
      if (connection.agentError) Text(stringResource(R.string.assistant_agent_error),
        color = MaterialTheme.colorScheme.error)
      if (connection.agentError) TextButton(onClick = onReloadAgents) {
        Text(stringResource(R.string.assistant_agent_retry))
      }
      val pickerAgents = connection.agents.map {
        Triple(it, agentDisplayName(it), agentDisplayDescription(it))
      }.filter { (agent, name, description) ->
        listOf(name, description, agent.id, agent.name).any { it.contains(expertPickerQuery.trim(), ignoreCase = true) }
      }
      LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        items(pickerAgents, key = { it.first.id }) { (agent, name, description) ->
          Surface(
            onClick = {
              expertPickerOpen = false
              expertPickerQuery = ""
              if (onStartWithAgent != null) onStartWithAgent(agent.id) else onCreateConversation()
            },
            enabled = !connection.creatingConversation,
            modifier = Modifier.fillMaxWidth().testTag("conversations-agent-picker-${agent.id}"),
            shape = themedCorners(14),
            color = LocalChatColors.current.card,
          ) {
            Row(Modifier.heightIn(min = 60.dp).padding(10.dp), verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(12.dp)) {
              AgentAvatar(
                avatar = connection.agentAvatars[agent.id],
                reference = agent.avatar.orEmpty(),
                agentId = agent.id,
                extent = 40.dp,
                active = false,
                fallbackName = name,
              )
              Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                  Text(name, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                  agent.externalRuntimeBadge?.let { badge ->
                    Surface(shape = themedCorners(999), color = MaterialTheme.colorScheme.surfaceVariant) {
                      Text(badge, fontSize = 10.sp, fontWeight = FontWeight.Medium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp))
                    }
                  }
                }
                if (description.isNotBlank()) {
                  Text(description, style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
              }
            }
          }
        }
      }
    }
  }
  if (confirmBatchDelete) XopcConfirmDialog(
    onDismiss = { confirmBatchDelete = false },
    onConfirm = {
      confirmBatchDelete = false
      onBatchConversations(selectedIds, "delete")
    },
    title = stringResource(R.string.conversations_delete),
    message = stringResource(R.string.conversations_batch_delete_confirm, selectedIds.size),
    confirmLabel = stringResource(R.string.conversations_delete),
    cancelLabel = stringResource(R.string.conversations_cancel),
    destructive = true,
    confirmTag = "conversations-batch-delete-confirm",
  )
  val activeSearchQuery = if (browsingGroups) groupQuery else connection.conversationSearch
  fun collapseSearchKeepingFilter() {
    focusManager.clearFocus(force = true)
    keyboardController?.hide()
    if (browsingGroups) {
      if (groupQuery.isBlank()) groupQuery = ""
    } else if (connection.conversationSearch.isBlank() && connection.conversationSearch.isNotEmpty()) {
      onSearchChange("")
    }
    searchOpen = false
  }
  fun clearSearchFilter() {
    if (browsingGroups) groupQuery = ""
    else if (connection.conversationSearch.isNotEmpty()) onSearchChange("")
  }
  fun closeSearch() {
    onSearchChange("")
    groupQuery = ""
    searchOpen = false
    focusManager.clearFocus(force = true)
    keyboardController?.hide()
  }
  fun clearGroup() {
    closeSearch()
    groupId = ""
    groupName = ""
  }
  BackHandler(enabled = selecting) {
    selecting = false
    selectedIds = emptyList()
  }
  BackHandler(enabled = !selecting && (searchOpen || activeSearchQuery.isNotBlank() || groupId.isNotEmpty())) {
    when {
      searchOpen -> closeSearch()
      activeSearchQuery.isNotBlank() -> clearSearchFilter()
      else -> clearGroup()
    }
  }
  val historyModes = listOf(
    SegmentOption("recent", stringResource(R.string.conversations_recent), "sessions-mode-recent"),
    SegmentOption("projects", stringResource(R.string.progress_projects), "sessions-mode-projects"),
  )
  val sessionsMotionAllowed = rememberMotionAllowed()
  val modePager = androidx.compose.foundation.pager.rememberPagerState(
    initialPage = historyModes.indexOfFirst { it.value == mode }.coerceAtLeast(0),
    pageCount = { historyModes.size },
  )
  var searchingBeforeMenu by remember { mutableStateOf(false) }
  fun selectMode(value: String) {
    if (mode == value) return
    clearSearchFilter()
    groupId = ""
    groupName = ""
    mode = value
    navigation.rememberSelection("conversation-history", value)
  }
  LaunchedEffect(scrollToTopRevision) {
    if (scrollToTopRevision > 0) {
      if (selecting) {
        selecting = false
        selectedIds = emptyList()
      }
      if (groupId.isNotEmpty()) clearGroup()
      if (searchOpen) closeSearch()
      if (mode != "recent") selectMode("recent")
      listState.animateScrollToItem(0)
    }
  }
  LaunchedEffect(modePager) {
    snapshotFlow { modePager.settledPage }.collect { index ->
      val target = historyModes.getOrNull(index)?.value ?: return@collect
      if (target != mode) selectMode(target)
    }
  }
  LaunchedEffect(mode) {
    val targetIndex = historyModes.indexOfFirst { it.value == mode }
    if (targetIndex >= 0 && modePager.currentPage != targetIndex) {
      val distance = targetIndex - modePager.currentPage
      if (xopcPagerAnimated(sessionsMotionAllowed, distance)) modePager.animateScrollToPage(targetIndex)
      else modePager.scrollToPage(targetIndex)
    }
  }
  val clearLabel = stringResource(R.string.conversations_clear)
  val newConversationLabel = stringResource(R.string.assistant_new_action)
  val searchLabel = stringResource(if (browsingGroups) {
    R.string.conversations_search_projects
  } else {
    R.string.conversations_search
  })
  val sidebarAction = onOpenSidebar.takeIf { isConversationsRoot && groupId.isEmpty() && !selecting }
  XopcFloatingHeaderScaffold(
    modifier = Modifier
      .fillMaxSize()
      .then(if (isConversationsRoot && groupId.isEmpty() && !selecting) sidebarGesture else Modifier)
      .padding(insets),
    header = {
      Column(modifier = Modifier.fillMaxWidth()) {
        XopcPageHeader(
          backTag = "conversations-back",
          onBack = { if (groupId.isNotEmpty()) clearGroup() else onExit?.invoke() },
          showBack = !selecting && sidebarAction == null && (groupId.isNotEmpty() || onExit != null),
          leadingContent = sidebarAction?.let { action -> ({ PageSidebarButton("conversations-sidebar", action) }) },
          title = if (selecting) stringResource(R.string.conversations_selected, selectedIds.size) else null,
          titleContent = if (!selecting) ({ PageTitleMenu(historyModes, mode, "sessions-mode-menu", Modifier.fillMaxWidth(),
            onOpen = { searchingBeforeMenu = searchOpen }) {
            selectMode(it)
            if (searchingBeforeMenu) searchOpen = true
          } }) else null,
        ) {
          if (selecting) {
            XopcHeaderPillButton(
              label = stringResource(R.string.conversations_cancel),
              onClick = { selecting = false; selectedIds = emptyList() },
              enabled = !connection.batchConversationBusy,
              modifier = Modifier.testTag("conversations-selection-cancel"),
            )
          }
          if (!selecting && !searchOpen && connection.conversationUnreadTotal > 0) {
            val markAllReadLabel = stringResource(R.string.conversations_mark_all_read)
            XopcHeaderIconButton(
              onClick = onMarkAllRead,
              modifier = Modifier
                .semantics { contentDescription = markAllReadLabel }
                .testTag("conversations-mark-all-read"),
            ) {
              Icon(
                painterResource(R.drawable.action_check_circle),
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.size(XopcDesignTokens.IconHeader),
              )
            }
          }
        }
        val showActiveSearchChip = !selecting && !searchOpen && activeSearchQuery.isNotBlank()
        if (groupId.isNotEmpty() || showActiveSearchChip) {
          Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = XopcDesignTokens.PagePaddingX, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            if (groupId.isNotEmpty()) {
              XopcHeaderPillButton(
                label = "$groupName ×",
                onClick = ::clearGroup,
                modifier = Modifier.testTag("sessions-clear-group"),
              )
            }
            if (showActiveSearchChip) {
              ActiveSearchChip(
                query = activeSearchQuery,
                onEdit = { searchOpen = true },
                onClear = ::clearSearchFilter,
                chipTag = "conversations-active-search-chip",
                clearTag = "conversations-active-search-clear",
              )
            }
          }
        }
      }
    },
  ) { headerTopPadding ->
    Box(modifier = Modifier.fillMaxSize()) {
    Column(modifier = Modifier.fillMaxSize().padding(horizontal = XopcDesignTokens.PagePaddingX),
      verticalArrangement = Arrangement.spacedBy(12.dp)) {
    androidx.compose.foundation.pager.HorizontalPager(
      state = modePager,
      modifier = Modifier.fillMaxWidth().weight(1f).testTag("sessions-mode-pager"),
      key = { historyModes[it].value },
      userScrollEnabled = false,
      flingBehavior = androidx.compose.foundation.pager.PagerDefaults.flingBehavior(modePager, snapPositionalThreshold = 0.33f),
    ) { pageIndex ->
      val pageMode = historyModes[pageIndex].value
      if (pageMode != mode) {
        Box(Modifier.fillMaxSize().padding(top = headerTopPadding)) { XopcListSkeleton(rows = 4) }
      } else Column(Modifier.fillMaxSize()) page@{
      if (browsingGroups) {
        val loading = connection.progress.projectsLoading
        val failed = connection.progress.projectsError
        val groups = listOf("unassigned" to stringResource(R.string.conversations_unassigned)) +
          connection.progress.projects.filter { it.status != "archived" }.map { it.id to it.name }
        val matches = groups.filter { (_, name) -> name.contains(groupQuery.trim(), ignoreCase = true) }
        when {
          loading -> Box(Modifier.padding(top = headerTopPadding)) { XopcListSkeleton(rows = 4) }
          failed -> Box(Modifier.padding(top = headerTopPadding)) {
            XopcErrorState(
              message = stringResource(R.string.chat_load_error),
              retryLabel = stringResource(R.string.progress_refresh),
              onRetry = onLoadProjects,
            )
          }
          matches.isEmpty() -> Box(Modifier.padding(top = headerTopPadding)) {
            XopcEmptyState(message = stringResource(R.string.progress_no_matches))
          }
          else -> LazyColumn(
            verticalArrangement = Arrangement.spacedBy(8.dp),
            contentPadding = PaddingValues(top = headerTopPadding, bottom = bottomChromeInset + 80.dp),
          ) {
            items(matches, key = { it.first }) { (id, name) ->
              Card(onClick = { closeSearch(); groupId = id; groupName = name },
                modifier = Modifier.fillMaxWidth().testTag("sessions-group-$id"), shape = themedCorners(16)) {
                Row(
                  Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                  Text(name, modifier = Modifier.weight(1f))
                  ActionIcon(R.drawable.action_chevron_right, size = 16.dp)
                }
              }
            }
          }
        }
        return@page
      }
      val hasTopNotice = (connection.conversationsLoading && connection.conversations.isEmpty()) ||
        connection.conversationsError || connection.pinActionError || connection.archiveActionError ||
        connection.deleteActionError || connection.batchConversationFailedIds.isNotEmpty() ||
        connection.discardDraftError || connection.pendingDeleteId != null || selecting
      if (hasTopNotice) Spacer(Modifier.height(headerTopPadding))
      if (connection.conversationsLoading && connection.conversations.isEmpty()) XopcListSkeleton(rows = 5)
      if (connection.conversationsError) XopcInlineBanner(
        message = stringResource(R.string.chat_load_error),
        tone = XopcBannerTone.Danger,
        actionLabel = stringResource(R.string.progress_refresh),
        onAction = onRefresh,
        actionEnabled = !connection.conversationsLoading,
        actionTag = "conversations-retry",
      )
      if (connection.pinActionError) XopcInlineBanner(stringResource(R.string.conversations_pin_error), tone = XopcBannerTone.Danger)
      if (connection.archiveActionError) XopcInlineBanner(stringResource(R.string.conversations_archive_error), tone = XopcBannerTone.Danger)
      if (connection.deleteActionError) XopcInlineBanner(stringResource(R.string.conversations_delete_error), tone = XopcBannerTone.Danger)
      if (connection.batchConversationFailedIds.isNotEmpty()) XopcInlineBanner(
        stringResource(R.string.conversations_batch_failed, connection.batchConversationFailedIds.size),
        tone = XopcBannerTone.Danger,
        modifier = Modifier.testTag("conversations-batch-error"),
      )
      if (connection.discardDraftError) XopcInlineBanner(stringResource(R.string.conversations_discard_error), tone = XopcBannerTone.Danger)
      if (connection.pendingDeleteId != null) XopcUndoBar(
        message = stringResource(R.string.conversations_pending_delete),
        undoLabel = stringResource(R.string.conversations_undo),
        onUndo = onUndoDelete,
        enabled = !connection.deleteCommitting,
        undoTag = "conversations-undo-delete",
      )
      if (selecting) XopcBatchActionBar(
        actions = listOf(
          XopcBatchAction(
            label = stringResource(R.string.conversations_archive),
            onClick = { onBatchConversations(selectedIds, "archive") },
            enabled = selectedIds.isNotEmpty() && !connection.batchConversationBusy,
            tag = "conversations-batch-archive",
          ),
          XopcBatchAction(
            label = stringResource(R.string.conversations_pin),
            onClick = { onBatchConversations(selectedIds, "pin") },
            enabled = selectedIds.isNotEmpty() && !connection.batchConversationBusy,
            tag = "conversations-batch-pin",
          ),
          XopcBatchAction(
            label = stringResource(R.string.conversations_rename),
            onClick = { selectedIds.singleOrNull()?.let(onBeginRename) },
            enabled = selectedIds.size == 1 && !connection.batchConversationBusy,
            tag = "conversations-batch-rename",
          ),
          XopcBatchAction(
            label = stringResource(R.string.conversations_delete),
            onClick = { confirmBatchDelete = true },
            enabled = selectedIds.isNotEmpty() && !connection.batchConversationBusy,
            destructive = true,
            tag = "conversations-batch-delete",
          ),
        ),
        modifier = Modifier.testTag("conversations-batch-bar"),
      )
      XopcPullToRefreshBox(
        isRefreshing = connection.conversationsLoading && connection.conversations.isNotEmpty(),
        onRefresh = { if (!connection.conversationsLoading && !connection.conversationsLoadingMore) onRefresh() },
        modifier = Modifier.fillMaxSize().testTag("conversations-refresh-gesture"),
      ) {
      LazyColumn(state = listState, modifier = Modifier.fillMaxSize().testTag("conversations-list"),
        contentPadding = PaddingValues(top = if (hasTopNotice) 0.dp else headerTopPadding, bottom = bottomChromeInset + 80.dp)) {
        val visibleGroups = ConversationGroups.group(ConversationGroups.visibleHistory(connection.conversations)
          .filterNot { connection.isConversationDeleting(it.id) || it.id == connection.me.agent?.conversationId })
        visibleGroups.forEachIndexed { groupIndex, group ->
          item(key = "section-${group.id}") {
            Text(conversationGroupLabel(group.id),
              style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
              fontSize = 12.sp,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.padding(
                top = if (groupIndex == 0) 6.dp else 18.dp,
                bottom = 8.dp,
                start = 4.dp,
              ))
          }
          group.items.forEachIndexed { itemIndex, conversation ->
            val taskGroup = connection.conversationTaskGroups[conversation.id]
              ?.takeIf { it.total > 0 && connection.conversationSearch.isBlank() }
            val taskExpanded = taskGroup != null && conversation.id !in collapsedTaskParents &&
              (conversation.id in expandedTaskParents || taskGroup.items.any {
                it.activeConversationId == connection.selectedConversationId
              })
            val showExpandedTasks = taskGroup != null && taskExpanded && !selecting &&
              connection.conversationSearch.isBlank() && taskGroup.items.isNotEmpty()
            val isFirstInGroup = itemIndex == 0
            val isLastSessionInGroup = itemIndex == group.items.lastIndex
            val rowAgentId = conversation.agentId?.takeIf { it.isNotBlank() } ?: connection.defaultAgentId
            val rowAgent = agentsById[rowAgentId]
            item(key = conversation.id) {
              val rowAgentName = rowAgent?.let { agentDisplayName(it) } ?: rowAgentId
              val secondaryAgentName = ConversationGroups.secondaryAgentName(
                agentId = rowAgentId,
                defaultAgentId = connection.defaultAgentId,
                displayName = rowAgentName,
              )
              val unreadItem = connection.conversationUnreadById[conversation.id]
              val rowUnreadCount = resolveConversationRowUnreadCount(
                unreadItem,
                conversation.unreadCount,
                connection.conversationUnreadSummaryLoaded,
              )
              val rowActiveRun = resolveConversationRowActiveRun(
                unreadItem,
                conversation.hasActiveRun,
                connection.conversationUnreadSummaryLoaded,
              )
              ConversationCard(conversation, showTime = true,
                groupId = group.id,
                isFirst = isFirstInGroup,
                isLast = isLastSessionInGroup && !showExpandedTasks,
                agentAvatar = connection.agentAvatars[rowAgentId],
                agentAvatarRef = rowAgent?.avatar.orEmpty(),
                agentId = rowAgentId,
                agentFallbackName = rowAgentName,
                secondaryAgentName = secondaryAgentName,
                unreadCount = rowUnreadCount,
                hasActiveRun = rowActiveRun,
                taskGroup = taskGroup, taskExpanded = taskExpanded,
                onToggleTasks = if (taskGroup == null) null else ({
                  if (taskExpanded) {
                    expandedTaskParents = expandedTaskParents - conversation.id
                    collapsedTaskParents = collapsedTaskParents + conversation.id
                  } else {
                    collapsedTaskParents = collapsedTaskParents - conversation.id
                    expandedTaskParents = expandedTaskParents + conversation.id
                  }
                }),
                onMenu = if (selecting) null else ({ menuConversationId = conversation.id }),
                selected = conversation.id == connection.selectedConversationId,
                selectionMode = selecting,
                selectionSelected = conversation.id in selectedIds,
                discardEnabled = connection.discardingDraftId == null && !connection.creatingConversation && !connection.sending,
                onClick = {
                  if (selecting) selectedIds = if (conversation.id in selectedIds)
                    selectedIds - conversation.id else selectedIds + conversation.id
                  else onSelectConversation(conversation.id)
                })
            }
            if (showExpandedTasks) {
              taskGroup.items.forEachIndexed { taskIndex, child ->
                val isLastTask = isLastSessionInGroup && taskIndex == taskGroup.items.lastIndex
                item(key = "task-${conversation.id}-${child.taskId}") {
                  ConversationTaskRow(child, isLast = isLastTask, onOpen = { id -> onSelectTaskChild(child.taskId, id) })
                }
              }
            }
          }
        }
        if (connection.conversationsHasMore) item {
          OutlinedButton(onClick = onLoadMore,
            enabled = !connection.conversationsLoading && !connection.conversationsLoadingMore,
            modifier = Modifier.fillMaxWidth().padding(top = 12.dp).testTag("conversations-load-more")) {
            if (connection.conversationsLoadingMore) BrandLoadingIndicator(extent = 20.dp)
            Text(stringResource(if (connection.conversationsLoadingMore) R.string.conversations_loading_more
              else R.string.conversations_load_more))
          }
        }
        if (connection.conversationsMoreError) item {
          Text(stringResource(R.string.conversations_more_error), color = MaterialTheme.colorScheme.error,
            modifier = Modifier.padding(top = 8.dp))
        }
      }
      }
      }
    }
    }
    if (!selecting && connection.pendingDeleteId == null) {
      BottomActionSearchBar(
        label = searchLabel,
        expanded = searchOpen,
        query = activeSearchQuery,
        onOpen = { searchOpen = true },
        onChange = { if (browsingGroups) groupQuery = it else onSearchChange(it) },
        onCollapse = ::collapseSearchKeepingFilter,
        onClose = ::closeSearch,
        bottomInset = bottomChromeInset,
        hasTabBarBelow = isConversationsRoot,
        searchButtonTag = "conversations-open-search",
        inputTag = "conversations-search",
        closeButtonTag = "conversations-clear",
        modifier = Modifier.align(Alignment.BottomCenter),
      ) {
        Surface(
          modifier = Modifier
            .height(ROOT_DOCK_CONTROL_HEIGHT)
            .testTag("conversations-capture-actions"),
          shape = CircleShape,
          color = floatingPillSurfaceColor(MaterialTheme.colorScheme),
        ) {
          Row(
            Modifier.padding(4.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            TextButton(
              onClick = {
                focusManager.clearFocus(force = true)
                expertPickerQuery = ""
                expertPickerOpen = true
              },
              modifier = Modifier.height(ROOT_DOCK_CONTROL_HEIGHT - 8.dp).testTag("conversations-choose-expert"),
              contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
              colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onSurface),
            ) {
              Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                ActionIcon(R.drawable.material_contacts, size = 17.dp)
                Text(stringResource(R.string.conversations_choose_expert), maxLines = 1, overflow = TextOverflow.Ellipsis)
              }
            }
            Button(
              onClick = {
                focusManager.clearFocus(force = true)
                onCreateConversation()
              },
              modifier = Modifier.height(ROOT_DOCK_CONTROL_HEIGHT - 8.dp).testTag("chats-new"),
              contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
              enabled = !connection.creatingConversation,
              shape = CircleShape,
              colors = ButtonDefaults.buttonColors(
                containerColor = MaterialTheme.colorScheme.primaryContainer,
                contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
              ),
            ) {
              Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                ActionIcon(R.drawable.action_new_chat, size = 17.dp)
                Text(newConversationLabel, maxLines = 1, overflow = TextOverflow.Ellipsis)
              }
            }
          }
        }
      }
    }
    }
  }
}

internal fun resolveConversationRowUnreadCount(
  live: ConversationUnreadItem?,
  fallback: Int,
  summaryLoaded: Boolean,
): Int = (live?.unreadCount ?: if (summaryLoaded) 0 else fallback).coerceAtLeast(0)

internal fun resolveConversationRowActiveRun(
  live: ConversationUnreadItem?,
  fallback: Boolean,
  summaryLoaded: Boolean,
): Boolean = live?.hasActiveRun ?: if (summaryLoaded) false else fallback

@Composable
internal fun ConversationCard(conversation: ConversationSummary, showTime: Boolean = false,
  groupId: String = "", isFirst: Boolean = true, isLast: Boolean = true,
  agentAvatar: Bitmap? = null, agentAvatarRef: String = "", agentId: String = "main",
  agentFallbackName: String = agentId, secondaryAgentName: String? = null,
  unreadCount: Int = 0, hasActiveRun: Boolean = false,
  onDiscard: (() -> Unit)? = null, onMenu: (() -> Unit)? = null, selected: Boolean = false,
  selectionMode: Boolean = false, selectionSelected: Boolean = false,
  taskGroup: ConversationTaskGroup? = null, taskExpanded: Boolean = false,
  onToggleTasks: (() -> Unit)? = null,
  discardEnabled: Boolean = true, onClick: () -> Unit, modifier: Modifier = Modifier) {
  val haptics = LocalHapticFeedback.current
  val locale = LocalConfiguration.current.locales[0]
  val contextMenuLabel = stringResource(R.string.conversations_more_actions)
  val taskExpandLabel = stringResource(R.string.conversations_expand_tasks)
  val taskCollapseLabel = stringResource(R.string.conversations_collapse_tasks)
  val shape = themedGroupItemCorners(16, isFirst, isLast)
  val displayTitle = if (conversation.isLocalDraft) stringResource(R.string.assistant_new_conversation) else conversation.title
  val trimmedTitle = displayTitle.trim()
  val isUntitledPlaceholder = trimmedTitle.isEmpty() || trimmedTitle == "新对话" ||
    trimmedTitle.equals("New chat", ignoreCase = true)
  val preview = conversation.lastMessagePreview?.trim().orEmpty()
  val showTaskPill = taskGroup != null && onToggleTasks != null && !selectionMode
  val hasSecondLine = hasActiveRun || preview.isNotEmpty() || secondaryAgentName != null ||
    conversation.status == "archived" || showTaskPill || unreadCount > 0
  val isZh = locale.language.equals("zh", ignoreCase = true)

  Surface(modifier = modifier.fillMaxWidth().clip(shape).testTag("conversation-row-${conversation.id}")
    .semantics {
      if (selectionMode) this.selected = selectionSelected
      if (onMenu != null) customActions = listOf(CustomAccessibilityAction(contextMenuLabel) {
        onMenu(); true
      })
    }.combinedClickable(onClick = onClick,
    onLongClick = onMenu?.let { action -> { haptics.performHapticFeedback(HapticFeedbackType.LongPress); action() } },
    onLongClickLabel = if (onMenu != null) stringResource(R.string.conversations_more_actions) else null),
    shape = shape,
    color = if (selected) MaterialTheme.colorScheme.primaryContainer
      else MaterialTheme.colorScheme.surfaceContainer) {
    Column(modifier = Modifier.fillMaxWidth()) {
      Column(modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
          if (selectionMode) Text(if (selectionSelected) "☑" else "□",
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.primary)
          if (secondaryAgentName != null) {
            AgentAvatar(
              avatar = agentAvatar,
              reference = agentAvatarRef,
              agentId = agentId,
              extent = 28.dp,
              active = false,
              fallbackName = agentFallbackName,
            )
          }
          Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
              Row(modifier = Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(5.dp),
                verticalAlignment = Alignment.CenterVertically) {
                if (conversation.status == "pinned") {
                  ActionIcon(R.drawable.action_pin, size = 13.dp, color = MaterialTheme.colorScheme.primary)
                }
                Text(displayTitle,
                  style = MaterialTheme.typography.titleMedium.copy(
                    fontSize = 15.5.sp,
                    fontWeight = if (unreadCount > 0) FontWeight.SemiBold else FontWeight.Medium,
                  ),
                  color = if (conversation.status == "archived" || isUntitledPlaceholder)
                    MaterialTheme.colorScheme.onSurfaceVariant
                  else MaterialTheme.colorScheme.onSurface,
                  maxLines = 1, overflow = TextOverflow.Ellipsis,
                  modifier = Modifier.weight(1f))
              }
              if (showTime) Text(conversationAgeLabel(conversation.updatedAt, groupId),
                style = MaterialTheme.typography.bodySmall.copy(fontSize = 12.sp, fontFeatureSettings = "tnum"),
                color = if (unreadCount > 0) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1)
            }
            if (hasSecondLine) {
              Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                if (hasActiveRun) {
                  Row(modifier = Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(5.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(6.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primary))
                    Text(stringResource(R.string.conversations_replying),
                      style = MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp),
                      color = MaterialTheme.colorScheme.primary, maxLines = 1)
                  }
                } else {
                  Row(modifier = Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(5.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    if (secondaryAgentName != null) {
                      Text(secondaryAgentName,
                        style = MaterialTheme.typography.labelSmall.copy(fontSize = 12.sp, fontWeight = FontWeight.Medium),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    if (secondaryAgentName != null && (preview.isNotEmpty() || conversation.status == "archived")) {
                      Text("·", style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    if (preview.isNotEmpty()) {
                      Text(preview,
                        style = MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false))
                    } else if (conversation.status == "archived") {
                      Text(stringResource(R.string.conversations_archived),
                        style = MaterialTheme.typography.labelSmall.copy(fontSize = 12.sp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
                    }
                  }
                }
                if (showTaskPill) {
                  Surface(
                    onClick = onToggleTasks,
                    shape = CircleShape,
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    modifier = Modifier.testTag("conversation-tasks-${conversation.id}").semantics {
                      contentDescription = if (taskExpanded) taskCollapseLabel else taskExpandLabel
                    },
                  ) {
                    Row(
                      modifier = Modifier.padding(start = 8.dp, end = 6.dp, top = 3.dp, bottom = 3.dp),
                      horizontalArrangement = Arrangement.spacedBy(3.dp),
                      verticalAlignment = Alignment.CenterVertically,
                    ) {
                      Text(
                        if (isZh) "${taskGroup.total} 任务" else "${taskGroup.total} tasks",
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Medium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                      )
                      Icon(painterResource(if (taskExpanded) R.drawable.action_chevron_down else R.drawable.action_chevron_right),
                        contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(12.dp).testTag("conversation-task-chevron-${conversation.id}"))
                    }
                  }
                }
                if (unreadCount > 0) {
                  Text(
                    text = if (unreadCount > 99) "99+" else unreadCount.toString(),
                    color = MaterialTheme.colorScheme.onPrimary,
                    fontSize = 10.sp,
                    lineHeight = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    modifier = Modifier
                      .background(MaterialTheme.colorScheme.primary, CircleShape)
                      .padding(horizontal = 6.dp, vertical = 2.dp)
                      .testTag("conversation-unread-${conversation.id}"),
                  )
                }
              }
            }
          }
        }
        if (!showTime) Text(stringResource(R.string.conversations_message_count, conversation.messageCount),
          style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (onDiscard != null) TextButton(onClick = onDiscard, enabled = discardEnabled,
          modifier = Modifier.testTag("discard-draft-${conversation.id}")) {
          Text(stringResource(R.string.conversations_discard))
        }
      }
      if (!isLast) {
        HorizontalDivider(
          modifier = Modifier.padding(horizontal = 16.dp),
          thickness = 0.5.dp,
          color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.55f),
        )
      }
    }
  }
}

@Composable
internal fun ConversationTaskRow(child: ConversationTaskChild, isLast: Boolean = true, onOpen: (String) -> Unit) {
  val status = child.runStatus ?: child.phase
  val label = when (status) {
    "running", "active", "verifying" -> stringResource(R.string.conversations_task_running)
    "completed", "succeeded", "closed" -> stringResource(R.string.conversations_task_completed)
    "failed" -> stringResource(R.string.conversations_task_failed)
    "backlog", "ready", "queued", "waiting" -> stringResource(R.string.conversations_task_waiting)
    else -> status
  }
  val shape = themedGroupItemCorners(16, isFirst = false, isLast = isLast)
  Surface(modifier = Modifier.fillMaxWidth().clip(shape), shape = shape, color = MaterialTheme.colorScheme.surfaceContainerLow) {
    Column(modifier = Modifier.fillMaxWidth()) {
      Row(modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp)
        .clickable(enabled = child.activeConversationId != null) {
          child.activeConversationId?.let(onOpen)
        }.testTag("conversation-task-${child.taskId}")
        .padding(start = 28.dp, end = 16.dp, top = 8.dp, bottom = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(modifier = Modifier.size(6.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primary))
        Text(child.title, modifier = Modifier.weight(1f).testTag("conversation-task-title-${child.taskId}"), maxLines = 1, overflow = TextOverflow.Ellipsis,
          style = MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp), color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(label, maxLines = 1, style = MaterialTheme.typography.bodySmall.copy(fontSize = 12.sp),
          color = MaterialTheme.colorScheme.onSurfaceVariant)
      }
      if (!isLast) {
        HorizontalDivider(
          modifier = Modifier.padding(start = 28.dp, end = 16.dp),
          thickness = 0.5.dp,
          color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.55f),
        )
      }
    }
  }
}

@Composable
internal fun conversationGroupLabel(id: String): String {
  val locale = LocalConfiguration.current.locales[0]
  return when (id) {
  "pinned" -> stringResource(R.string.conversations_pinned)
  "today" -> stringResource(R.string.conversations_today)
  "yesterday" -> stringResource(R.string.conversations_yesterday)
  "this_week" -> stringResource(R.string.conversations_this_week)
  "last_week" -> stringResource(R.string.conversations_last_week)
  "this_month" -> stringResource(R.string.conversations_this_month)
  "earlier" -> stringResource(R.string.conversations_earlier)
  else -> runCatching {
    YearMonth.parse(id).format(DateTimeFormatter.ofPattern("LLLL yyyy", locale))
  }.getOrDefault(id)
  }
}

@Composable
internal fun conversationAgeLabel(updatedAt: String, groupId: String = ""): String {
  val locale = LocalConfiguration.current.locales[0]
  return ConversationGroups.formatTimestamp(updatedAt, locale, groupId)
}

