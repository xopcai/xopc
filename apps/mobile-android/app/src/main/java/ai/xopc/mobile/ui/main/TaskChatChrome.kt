package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ProgressTask
import ai.xopc.mobile.gateway.ProgressTaskEdit
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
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

@Stable
internal class ChatReadingPositionStore {
  private val positions = linkedMapOf<String, ChatReadingPosition>()

  fun positionFor(conversationId: String?): ChatReadingPosition {
    val key = conversationId.orEmpty()
    val position = positions.remove(key) ?: ChatReadingPosition()
    positions[key] = position
    if (positions.size > 50) positions.remove(positions.keys.first())
    return position
  }
}

@Composable
internal fun rememberChatReadingPositionStore(gatewayId: String?, deviceId: String?): ChatReadingPositionStore =
  remember(gatewayId, deviceId) { ChatReadingPositionStore() }

@Composable
internal fun rememberChatReadingPosition(gatewayId: String?, deviceId: String?, conversationId: String?): ChatReadingPosition {
  val store = rememberChatReadingPositionStore(gatewayId, deviceId)
  return remember(store, conversationId) { store.positionFor(conversationId) }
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

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun TaskChatChrome(taskId: String, title: String, state: ProgressUiState,
  onClose: () -> Unit, onReload: () -> Unit, onCommand: (String) -> Unit,
  onStart: (String) -> Unit, onSave: (String, Int, ProgressTaskEdit) -> Unit,
  onLoadProjects: () -> Unit, onSearch: () -> Unit, onOptions: () -> Unit,
  detailsOpen: Boolean, onDismissDetails: () -> Unit, modifier: Modifier = Modifier,
  returnTab: HomeTab = HomeTab.Conversations,
  externalActions: @Composable () -> Unit = {},
  readAloudAction: @Composable () -> Unit = {},
  onOpenDetails: () -> Unit = {},
  projectName: String? = null) {
  var menuOpen by remember(taskId) { mutableStateOf(false) }
  var editOpen by rememberSaveable(taskId) { mutableStateOf(false) }
  var confirmAction by rememberSaveable(taskId) { mutableStateOf<String?>(null) }
  val overviewScroll = key(taskId, detailsOpen) { rememberScrollState() }
  val task = state.detailTask?.takeIf { it.id == taskId }
  val moreLabel = stringResource(R.string.assistant_message_more)
  val detailsLabel = stringResource(R.string.progress_task_detail)
  val busy = state.commandBusy || state.editBusy
  val latestCanRefresh by rememberUpdatedState(!editOpen && !busy && !state.detailLoading)
  LaunchedEffect(taskId) {
    onReload()
    while (true) { delay(8_000); if (latestCanRefresh) onReload() }
  }
  val isZh = androidx.compose.ui.platform.LocalConfiguration.current.locales[0]?.language == "zh"
  val statusLower = task?.displayStatus?.trim()?.lowercase().orEmpty()
  val taskIsFailed = statusLower == "failed"
  val taskNeedsAttention = task?.needsUserAttention == true || statusLower in setOf("waiting_user", "failed")
  val taskIsActive = statusLower in setOf("running", "queued")
  val taskIsCompleted = statusLower == "completed"
  val statusLabel = localizedTaskStatus(task?.displayStatus, isZh)
  val resolvedProjectName = projectName?.takeIf(String::isNotBlank)
    ?: task?.projectId?.let { pid -> state.projects.firstOrNull { it.id == pid }?.name?.takeIf(String::isNotBlank) }
  val attentionColors = LocalAttentionColors.current
  val statusColors = LocalStatusColors.current
  val statusColor = when {
    taskIsFailed -> MaterialTheme.colorScheme.error
    taskNeedsAttention -> attentionColors.foreground
    taskIsActive -> LocalChatColors.current.action
    taskIsCompleted -> statusColors.success
    else -> MaterialTheme.colorScheme.onSurfaceVariant
  }
  val pillColor = floatingPillSurfaceColor(MaterialTheme.colorScheme)
  Box(modifier.fillMaxSize()) {
    Column(
      Modifier
        .align(Alignment.TopCenter)
        .fillMaxWidth()
        .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top)),
    ) {
      ChatHeaderBar(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 12.dp, vertical = 8.dp)
          .testTag("task-chat-header"),
        leading = {
          XopcHeaderIconButton(onClick = onClose, modifier = Modifier.testTag("task-chat-close")) {
            Icon(painterResource(R.drawable.action_close), stringResource(when (returnTab) {
              HomeTab.Assistant -> R.string.task_chat_return_conversation
              HomeTab.Tasks, HomeTab.Projects, HomeTab.Automations, HomeTab.Notes, HomeTab.Library -> R.string.task_chat_return_task
              else -> R.string.task_chat_return_history
            }))
          }
        },
        center = {
          Surface(
            onClick = onOpenDetails,
            shape = CircleShape,
            color = pillColor,
            modifier = Modifier
              .heightIn(min = 44.dp)
              .testTag("task-chat-title-pill"),
          ) {
            Column(
              modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp),
              horizontalAlignment = Alignment.CenterHorizontally,
              verticalArrangement = Arrangement.spacedBy(1.dp, Alignment.CenterVertically),
            ) {
              Text(
                text = task?.title ?: title.ifBlank { stringResource(R.string.progress_task_detail) },
                style = MaterialTheme.typography.titleSmall,
                fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
              if (!statusLabel.isNullOrBlank() || !resolvedProjectName.isNullOrBlank()) {
                Row(
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(5.dp),
                  modifier = Modifier.testTag("task-chat-header-subtitle"),
                ) {
                  if (!statusLabel.isNullOrBlank()) {
                    if (taskNeedsAttention || taskIsActive) {
                      Box(
                        modifier = Modifier.size(6.dp).background(statusColor, CircleShape),
                      )
                    }
                    Text(
                      text = statusLabel,
                      style = MaterialTheme.typography.labelSmall,
                      fontWeight = androidx.compose.ui.text.font.FontWeight.Medium,
                      color = statusColor,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                    )
                  }
                  if (!resolvedProjectName.isNullOrBlank()) {
                    if (!statusLabel.isNullOrBlank()) {
                      Text(
                        text = "·",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                      )
                    }
                    Text(
                      text = resolvedProjectName,
                      style = MaterialTheme.typography.labelSmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                    )
                  }
                }
              }
            }
          }
        },
        trailing = {
          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            readAloudAction()
            XopcHeaderIconButton(
              onClick = onOpenDetails,
              modifier = Modifier
                .semantics { contentDescription = detailsLabel }
                .testTag("task-chat-info"),
            ) {
              Icon(
                painterResource(R.drawable.ic_info_circle),
                contentDescription = null,
                modifier = Modifier.size(20.dp),
                tint = MaterialTheme.colorScheme.onSurface,
              )
            }
            Box {
              XopcHeaderIconButton(
                onClick = { menuOpen = true },
                modifier = Modifier
                  .semantics { contentDescription = moreLabel }
                  .testTag("task-chat-menu"),
              ) {
                Icon(painterResource(R.drawable.action_more_horizontal), contentDescription = null, modifier = Modifier.size(22.dp))
              }
              XopcDropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                DropdownMenuItem(text = { Text(stringResource(R.string.chat_assistant_search)) }, onClick = { menuOpen = false; onSearch() })
                DropdownMenuItem(text = { Text(stringResource(R.string.assistant_options)) }, onClick = { menuOpen = false; onOptions() })
                if (task != null) {
                  if ("complete" in task.allowedCommands) {
                    DropdownMenuItem(
                      text = { Text(stringResource(R.string.progress_command_close)) },
                      enabled = !busy,
                      onClick = { menuOpen = false; confirmAction = "complete" },
                    )
                  }
                  if ("reopen" in task.allowedCommands) {
                    DropdownMenuItem(
                      text = { Text(stringResource(R.string.task_reopen)) },
                      enabled = !busy,
                      onClick = { menuOpen = false; onCommand("reopen") },
                    )
                  }
                  if ("cancel" in task.allowedCommands) {
                    DropdownMenuItem(
                      text = { Text(stringResource(R.string.progress_cancel_task), color = MaterialTheme.colorScheme.error) },
                      enabled = !busy,
                      onClick = { menuOpen = false; confirmAction = "cancel_task" },
                    )
                  }
                }
              }
            }
          }
        },
      )
    }
  }
  if (detailsOpen && !editOpen) XopcBottomSheet(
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
          onOpenStatus = null, externalActions = externalActions)
      }
      if (task != null) {
        TaskActionDock(
          task = task,
          busy = busy,
          onCommand = onCommand,
          onOpenStatus = null,
          onEdit = { editOpen = true; onLoadProjects() },
          statusTag = "task-chat-status",
          editTag = "task-chat-edit",
          floating = false,
          onConfirmAction = { confirmAction = it },
        )
      }
    }
  }
  if (task != null && editOpen) TaskChatEditor(task, state, onLoadProjects, onSave) { editOpen = false }
  val pendingConfirm = confirmAction
  if (pendingConfirm != null) {
    val isCancel = pendingConfirm == "cancel_task"
    XopcConfirmDialog(
      onDismiss = { confirmAction = null },
      onConfirm = {
        confirmAction = null
        onCommand(pendingConfirm)
      },
      title = stringResource(if (isCancel) R.string.progress_cancel_task else R.string.progress_command_close),
      message = stringResource(if (isCancel) R.string.progress_cancel_task_help else R.string.progress_command_confirm),
      confirmLabel = stringResource(if (isCancel) R.string.progress_cancel_task else R.string.progress_command_close),
      destructive = isCancel,
      confirmTag = "task-chat-confirm-action",
    )
  }
}

@Composable
internal fun TaskChatActionTray(
  task: ProgressTask?,
  fallbackStatus: String?,
  busy: Boolean,
  onCommand: (String) -> Unit,
  onOpenDetails: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val isZh = androidx.compose.ui.platform.LocalConfiguration.current.locales[0]?.language == "zh"
  val statusLower = (task?.displayStatus ?: fallbackStatus)?.trim()?.lowercase().orEmpty()
  val statusLabel = localizedTaskStatus(statusLower, isZh) ?: stringResource(R.string.progress_task_detail)
  val attentionColors = LocalAttentionColors.current
  val statusColors = LocalStatusColors.current
  val canCancel = task != null && ("cancel" in task.allowedCommands || (task.activeRunId != null && task.activeRunVersion > 0))
  val stopCommand = if (task != null && "cancel" in task.allowedCommands) "cancel_task" else "stop_run"
  val canResume = task?.canResume == true
  val canReopen = task != null && "reopen" in task.allowedCommands

  val reasonSummary = when (statusLower) {
    "waiting_user", "failed" -> task?.attention?.firstOrNull()?.trim()?.takeIf(String::isNotEmpty)
      ?: task?.presentationReason?.trim()?.takeIf(String::isNotEmpty)
      ?: statusLabel
    "running", "queued" -> task?.presentationReason?.trim()?.takeIf(String::isNotEmpty) ?: statusLabel
    else -> statusLabel
  }

  val containerColor = when (statusLower) {
    "failed" -> MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.72f)
    "waiting_user" -> attentionColors.fill
    "running", "queued" -> MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.72f)
    "completed" -> statusColors.successSoft
    else -> MaterialTheme.colorScheme.surfaceContainerHigh
  }
  val contentColor = when (statusLower) {
    "failed" -> MaterialTheme.colorScheme.onErrorContainer
    "waiting_user" -> attentionColors.foreground
    "running", "queued" -> LocalChatColors.current.action
    "completed" -> statusColors.success
    else -> MaterialTheme.colorScheme.onSurfaceVariant
  }
  val dotColor = when (statusLower) {
    "failed" -> MaterialTheme.colorScheme.error
    "waiting_user" -> attentionColors.foreground
    "running", "queued" -> MaterialTheme.colorScheme.primary
    "completed" -> statusColors.success
    else -> MaterialTheme.colorScheme.onSurfaceVariant
  }

  val actionLabel: String
  val actionBg: androidx.compose.ui.graphics.Color
  val actionFg: androidx.compose.ui.graphics.Color
  val actionEnabled: Boolean
  val onActionClick: () -> Unit

  when (statusLower) {
    "running", "queued" -> {
      if (canCancel) {
        actionLabel = stringResource(R.string.task_tray_stop)
        actionBg = MaterialTheme.colorScheme.surface
        actionFg = MaterialTheme.colorScheme.error
        actionEnabled = !busy
        onActionClick = { onCommand(stopCommand) }
      } else {
        actionLabel = stringResource(R.string.task_tray_view_details)
        actionBg = MaterialTheme.colorScheme.surface
        actionFg = contentColor
        actionEnabled = true
        onActionClick = onOpenDetails
      }
    }
    "waiting_user" -> {
      actionLabel = stringResource(if (canResume) R.string.task_tray_continue else R.string.task_tray_review)
      actionBg = attentionColors.foreground
      actionFg = MaterialTheme.colorScheme.surface
      actionEnabled = !busy || !canResume
      onActionClick = if (canResume) ({ onCommand("resume_task") }) else onOpenDetails
    }
    "failed" -> {
      actionLabel = stringResource(if (canResume) R.string.task_tray_resume_checkpoint else R.string.task_tray_view_details)
      actionBg = MaterialTheme.colorScheme.error
      actionFg = MaterialTheme.colorScheme.onError
      actionEnabled = !busy || !canResume
      onActionClick = if (canResume) ({ onCommand("resume_task") }) else onOpenDetails
    }
    "completed" -> {
      actionLabel = stringResource(R.string.task_tray_view_details)
      actionBg = MaterialTheme.colorScheme.surface
      actionFg = statusColors.success
      actionEnabled = true
      onActionClick = onOpenDetails
    }
    "cancelled" -> {
      if (canReopen) {
        actionLabel = stringResource(R.string.task_reopen_short)
        actionBg = MaterialTheme.colorScheme.surface
        actionFg = MaterialTheme.colorScheme.onSurface
        actionEnabled = !busy
        onActionClick = { onCommand("reopen") }
      } else {
        actionLabel = stringResource(R.string.task_tray_view_details)
        actionBg = MaterialTheme.colorScheme.surface
        actionFg = MaterialTheme.colorScheme.onSurfaceVariant
        actionEnabled = true
        onActionClick = onOpenDetails
      }
    }
    else -> {
      actionLabel = stringResource(R.string.task_tray_view_details)
      actionBg = MaterialTheme.colorScheme.surface
      actionFg = MaterialTheme.colorScheme.onSurface
      actionEnabled = true
      onActionClick = onOpenDetails
    }
  }

  Surface(
    onClick = onOpenDetails,
    shape = themedCorners(14),
    color = containerColor,
    modifier = modifier
      .fillMaxWidth()
      .heightIn(min = 40.dp)
      .testTag("task-chat-action-tray"),
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(start = 12.dp, end = 6.dp, top = 5.dp, bottom = 5.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      if (statusLower == "completed") {
        Icon(
          painter = painterResource(R.drawable.action_check_circle),
          contentDescription = null,
          tint = dotColor,
          modifier = Modifier.size(15.dp),
        )
      } else {
        Box(modifier = Modifier.size(7.dp).background(dotColor, CircleShape))
      }
      Text(
        text = reasonSummary,
        style = MaterialTheme.typography.labelMedium,
        fontWeight = androidx.compose.ui.text.font.FontWeight.Medium,
        color = contentColor,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.weight(1f),
      )
      Surface(
        onClick = onActionClick,
        enabled = actionEnabled,
        shape = CircleShape,
        color = actionBg,
        modifier = Modifier
          .heightIn(min = 30.dp)
          .testTag("task-chat-tray-action"),
      ) {
        Box(
          modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
          contentAlignment = Alignment.Center,
        ) {
          Text(
            text = actionLabel,
            style = MaterialTheme.typography.labelMedium,
            fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold,
            color = if (actionEnabled) actionFg else actionFg.copy(alpha = 0.45f),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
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
