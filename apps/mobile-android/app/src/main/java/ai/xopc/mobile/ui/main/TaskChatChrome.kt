package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ProgressTask
import ai.xopc.mobile.gateway.ProgressTaskEdit
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalChatColors
import androidx.compose.foundation.LocalIndication
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay

@Stable
internal class ChatReadingPosition {
  val listState = androidx.compose.foundation.lazy.LazyListState()
  val positionedAtLatest = mutableStateOf(false)
  val followBottom = mutableStateOf(true)
  val transcriptId = mutableStateOf<String?>(null)
}

@Composable
internal fun rememberChatReadingPosition(gatewayId: String?, deviceId: String?, conversationId: String?): ChatReadingPosition {
  val positions = remember(gatewayId, deviceId) { linkedMapOf<String, ChatReadingPosition>() }
  return remember(gatewayId, deviceId, conversationId) {
    val key = conversationId.orEmpty()
    val position = positions.remove(key) ?: ChatReadingPosition()
    positions[key] = position
    if (positions.size > 50) positions.remove(positions.keys.first())
    position
  }
}

internal fun isTaskChat(connection: ConnectionUiState): Boolean = connection.taskConversationTaskId != null

@Stable
internal class TaskChatNavigation {
  private data class Source(val tab: HomeTab, val conversationId: String?)

  private var sources by mutableStateOf(listOf<Source>())
  private var pendingSource by mutableStateOf<Source?>(null)
  val canReturn: Boolean get() = sources.isNotEmpty()
  val returnTab: HomeTab get() = sources.lastOrNull()?.tab ?: HomeTab.Conversations

  fun open(taskId: String, connection: ConnectionUiState,
    sourceTab: HomeTab = HomeTab.Assistant, waitsForResult: Boolean = true, onOpen: (String) -> Unit) {
    if (connection.progress.taskChatBusy || pendingSource != null ||
      taskId == connection.taskConversationTaskId && sourceTab == HomeTab.Assistant) return
    val source = Source(sourceTab, connection.selectedConversationId)
    sources = sources + source
    if (waitsForResult) pendingSource = source
    onOpen(taskId)
  }

  fun close(onConversation: (String) -> Unit, onTab: (HomeTab) -> Unit) {
    val source = sources.lastOrNull()
    sources = sources.dropLast(1)
    pendingSource = null
    source?.conversationId?.let(onConversation)
    val tab = source?.tab ?: HomeTab.Conversations
    if (tab != HomeTab.Assistant || source?.conversationId == null) onTab(tab)
  }

  fun settle(connection: ConnectionUiState): Boolean {
    val source = pendingSource ?: return false
    if (connection.progress.taskChatError) {
      if (sources.lastOrNull() == source) sources = sources.dropLast(1)
      pendingSource = null
      return true
    }
    if (connection.selectedConversationId != source.conversationId ||
      connection.chatNavigationId != null) pendingSource = null
    return false
  }
}

@Composable
internal fun rememberTaskChatNavigation(connection: ConnectionUiState): TaskChatNavigation {
  val navigation = remember(connection.profile?.gatewayId) { TaskChatNavigation() }
  val context = androidx.compose.ui.platform.LocalContext.current
  LaunchedEffect(connection.progress.taskChatError, connection.selectedConversationId, connection.chatNavigationId) {
    if (navigation.settle(connection)) xopcShowToast(context, R.string.progress_task_chat_error)
  }
  return navigation
}

@Composable
internal fun TaskConversationChrome(connection: ConnectionUiState, navigation: TaskChatNavigation,
  onConversation: (String) -> Unit, onTab: (HomeTab) -> Unit,
  onReload: (String) -> Unit, onCommand: (String) -> Unit, onStart: (String) -> Unit,
  onSave: (String, Int, ProgressTaskEdit) -> Unit, onProjects: () -> Unit,
  onSearch: () -> Unit, onOptions: () -> Unit, detailsOpen: Boolean, onDismissDetails: () -> Unit) {
  val taskId = connection.taskConversationTaskId ?: return
  val title = connection.context?.task?.title ?: connection.taskWelcome?.taskTitle.orEmpty()
  TaskChatChrome(taskId, title, connection.progress, { navigation.close(onConversation, onTab) },
    { onReload(taskId) }, onCommand, onStart, onSave, onProjects, onSearch, onOptions, detailsOpen, onDismissDetails,
    returnTab = navigation.returnTab)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun TaskChatChrome(taskId: String, title: String, state: ProgressUiState,
  onClose: () -> Unit, onReload: () -> Unit, onCommand: (String) -> Unit,
  onStart: (String) -> Unit, onSave: (String, Int, ProgressTaskEdit) -> Unit,
  onLoadProjects: () -> Unit, onSearch: () -> Unit, onOptions: () -> Unit,
  detailsOpen: Boolean, onDismissDetails: () -> Unit, modifier: Modifier = Modifier,
  returnTab: HomeTab = HomeTab.Conversations,
  externalActions: @Composable () -> Unit = {},
  readAloudAction: @Composable () -> Unit = {}) {
  var menuOpen by remember(taskId) { mutableStateOf(false) }
  var editOpen by rememberSaveable(taskId) { mutableStateOf(false) }
  var statusOpen by rememberSaveable(taskId) { mutableStateOf(false) }
  val overviewScroll = key(taskId, detailsOpen) { rememberScrollState() }
  val task = state.detailTask?.takeIf { it.id == taskId }
  val moreLabel = stringResource(R.string.assistant_message_more)
  val busy = state.commandBusy || state.editBusy
  val latestCanRefresh by rememberUpdatedState(!editOpen && !statusOpen && !busy && !state.detailLoading)
  LaunchedEffect(taskId) {
    onReload()
    while (true) { delay(8_000); if (latestCanRefresh) onReload() }
  }
  val isZh = androidx.compose.ui.platform.LocalConfiguration.current.locales[0]?.language == "zh"
  val phaseLower = task?.phase?.trim()?.lowercase().orEmpty()
  val taskNeedsAttention = phaseLower in setOf("review", "failed", "blocked", "needsuser", "needs_user", "waiting_for_user")
  val taskIsActive = phaseLower in setOf("running", "active", "in_progress", "verifying", "queued", "allocating")
  val phaseLabel = localizedTaskPhase(task?.phase, isZh)
  val attentionColors = LocalAttentionColors.current
  Box(modifier.fillMaxSize()) {
    Surface(
      color = MaterialTheme.colorScheme.background,
      modifier = Modifier.align(Alignment.TopCenter).fillMaxWidth(),
    ) {
      Column(Modifier.fillMaxWidth().windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top))) {
        Row(
          Modifier.fillMaxWidth().heightIn(min = 56.dp)
            .padding(horizontal = 12.dp, vertical = 4.dp).testTag("task-chat-header"),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          IconButton(onClick = onClose, modifier = Modifier.size(44.dp).testTag("task-chat-close")) {
            Icon(painterResource(R.drawable.action_close), stringResource(when (returnTab) {
              HomeTab.Assistant -> R.string.task_chat_return_conversation
              HomeTab.Tasks, HomeTab.Projects, HomeTab.Automations, HomeTab.Notes, HomeTab.Library -> R.string.task_chat_return_task
              else -> R.string.task_chat_return_history
            }))
          }
          Column(
            modifier = Modifier.weight(1f).padding(horizontal = 4.dp),
            verticalArrangement = Arrangement.spacedBy(1.dp),
          ) {
            Text(
              text = task?.title ?: title.ifBlank { stringResource(R.string.progress_task_detail) },
              style = MaterialTheme.typography.titleSmall,
              fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold,
              color = MaterialTheme.colorScheme.onSurface,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
            if (!phaseLabel.isNullOrBlank()) {
              Text(
                text = phaseLabel,
                style = MaterialTheme.typography.labelSmall,
                fontWeight = androidx.compose.ui.text.font.FontWeight.Medium,
                color = when {
                  taskNeedsAttention -> attentionColors.foreground
                  taskIsActive -> LocalChatColors.current.action
                  else -> MaterialTheme.colorScheme.onSurfaceVariant
                },
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
          }
          readAloudAction()
          Box {
            IconButton(onClick = { menuOpen = true }, modifier = Modifier.size(44.dp)
              .semantics { contentDescription = moreLabel }.testTag("task-chat-menu")) {
              Icon(painterResource(R.drawable.action_more_horizontal), contentDescription = null, modifier = Modifier.size(22.dp))
            }
            DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
              DropdownMenuItem(text = { Text(stringResource(R.string.chat_assistant_search)) }, onClick = { menuOpen = false; onSearch() })
              DropdownMenuItem(text = { Text(stringResource(R.string.assistant_options)) }, onClick = { menuOpen = false; onOptions() })
            }
          }
        }
        HorizontalDivider(thickness = 0.5.dp, color = MaterialTheme.colorScheme.outlineVariant)
      }
    }
  }
  if (detailsOpen && !statusOpen && !editOpen) XopcBottomSheet(
    preset = XopcSheetPreset.Large,
    onDismissRequest = onDismissDetails,
  ) {
    Column(Modifier.fillMaxWidth().fillMaxHeight(0.8f)) {
      XopcSheetHeader(
        title = task?.title ?: title.ifBlank { stringResource(R.string.progress_task_detail) },
        onClose = onDismissDetails,
        closeTag = "task-chat-details-close",
      )
      Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(overviewScroll)
        .padding(20.dp).testTag("task-chat-overview"),
        verticalArrangement = Arrangement.spacedBy(16.dp)) {
        if (state.detailError || state.commandError) {
          Text(stringResource(if (state.commandError) R.string.progress_command_error else R.string.progress_tasks_error),
            color = MaterialTheme.colorScheme.error)
          TextButton(onClick = onReload, enabled = !state.detailLoading) {
            Text(stringResource(R.string.progress_refresh))
          }
        } else if (task == null) {
          BrandLoadingPanel()
        }
        if (task != null) TaskOverviewBody(task = task, busy = busy, onCommand = onCommand, projects = state.projects,
          onOpenStatus = { statusOpen = true }, externalActions = externalActions)
      }
      if (task != null) {
        TaskActionDock(
          task = task,
          busy = busy,
          onCommand = onCommand,
          onOpenStatus = { statusOpen = true },
          onEdit = { editOpen = true; onLoadProjects() },
          statusTag = "task-chat-status",
          editTag = "task-chat-edit",
          floating = false,
        )
      }
    }
  }
  if (task != null && statusOpen) ProgressTaskDetail(task, busy || state.detailLoading, state.commandError,
    false, false, onCommand, onStart, {}, state.agents, state.agentsLoading, state.agentsError,
    onRefresh = onReload, statusOnly = true, onStatusDismiss = { statusOpen = false; onReload() }, onEdit = {})
  if (task != null && editOpen) TaskChatEditor(task, state, onLoadProjects, onSave) { editOpen = false }
}

@Composable
internal fun TaskDetailsTip(
  onOpen: () -> Unit,
  phase: String? = null,
  modifier: Modifier = Modifier,
) {
  val isZh = androidx.compose.ui.platform.LocalConfiguration.current.locales[0]?.language == "zh"
  val phaseLower = phase?.trim()?.lowercase().orEmpty()
  val needsAttention = phaseLower in setOf("review", "failed", "blocked", "needsuser", "needs_user", "waiting_for_user")
  val isActive = phaseLower in setOf("running", "active", "in_progress", "verifying", "queued", "allocating")
  val phaseLabel = localizedTaskPhase(phase, isZh)
  val attentionColors = LocalAttentionColors.current
  val chipColor = when {
    needsAttention -> attentionColors.fill
    isActive -> MaterialTheme.colorScheme.primaryContainer
    else -> MaterialTheme.colorScheme.surface
  }
  val labelColor = when {
    needsAttention -> attentionColors.foreground
    isActive -> LocalChatColors.current.action
    else -> MaterialTheme.colorScheme.onSurface
  }
  val baseTitle = stringResource(R.string.progress_task_detail)
  val text = if (!phaseLabel.isNullOrBlank()) "$baseTitle · $phaseLabel" else baseTitle
  Surface(
    onClick = onOpen,
    shape = CircleShape,
    color = chipColor,
    modifier = modifier.heightIn(min = 32.dp).testTag("task-chat-details-tip"),
  ) {
    Row(
      modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
      horizontalArrangement = Arrangement.spacedBy(6.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      if (needsAttention || isActive) {
        Box(
          modifier = Modifier.size(6.dp).background(
            if (needsAttention) attentionColors.foreground else MaterialTheme.colorScheme.primary,
            CircleShape,
          ),
        )
      } else {
        Text("ⓘ", color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.clearAndSetSemantics { })
      }
      Text(
        text = text,
        style = MaterialTheme.typography.labelMedium,
        fontWeight = androidx.compose.ui.text.font.FontWeight.Medium,
        color = labelColor,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
      Icon(
        painter = painterResource(R.drawable.action_chevron_right),
        contentDescription = null,
        tint = if (needsAttention || isActive) labelColor else MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.size(12.dp),
      )
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun TaskChatEditor(task: ProgressTask, state: ProgressUiState, onLoadProjects: () -> Unit,
  onSave: (String, Int, ProgressTaskEdit) -> Unit, onClose: () -> Unit) {
  var title by rememberSaveable(task.id) { mutableStateOf(task.title) }
  var body by rememberSaveable(task.id) { mutableStateOf(task.body) }
  var project by rememberSaveable(task.id) { mutableStateOf(task.projectId.orEmpty()) }
  var priority by rememberSaveable(task.id) { mutableStateOf(task.priority ?: "normal") }
  var due by rememberSaveable(task.id) { mutableStateOf(task.dueAt) }
  val version = remember(task.id) { task.version }
  val initialRevision = remember { state.editSavedRevision }
  var discard by remember { mutableStateOf(false) }
  val dirty = title != task.title || body != task.body || project != task.projectId.orEmpty() || priority != (task.priority ?: "normal") || due != task.dueAt
  LaunchedEffect(state.editSavedRevision) { if (state.editSavedRevision > initialRevision) onClose() }
  XopcBottomSheet(XopcSheetPreset.Large,
    onDismissRequest = { if (!state.editBusy) { if (dirty) discard = true else onClose() } }) {
    Box(Modifier.fillMaxWidth().fillMaxHeight(0.9f).padding(20.dp)) {
      ProgressTaskEditor(title, { title = it }, body, { body = it }, project, { project = it },
        priority, { priority = it }, due, { due = it }, state.projects, state.projectsLoading,
        state.projectsError, onLoadProjects, dirty, state.editBusy, state.editError,
      ) { onSave(task.id, version, ProgressTaskEdit(title, body, project, priority, due)) }
    }
  }
  if (discard) XopcConfirmDialog(
    onDismiss = { discard = false },
    onConfirm = onClose,
    title = stringResource(R.string.progress_discard_title),
    message = stringResource(R.string.progress_discard_message),
    confirmLabel = stringResource(R.string.progress_discard),
    cancelLabel = stringResource(R.string.progress_edit_task),
    destructive = true,
  )
}
