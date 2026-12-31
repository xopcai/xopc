package ai.xopc.mobile.ui.main

import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import ai.xopc.mobile.gateway.ProgressTaskEdit

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.AutomationSummary
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.material3.ExperimentalMaterial3Api
import ai.xopc.mobile.gateway.ProjectMutation
import ai.xopc.mobile.gateway.ProgressTask
import ai.xopc.mobile.gateway.ProgressProject
import ai.xopc.mobile.gateway.ProgressProjectSession
import ai.xopc.mobile.gateway.TaskDeliverableItem
import ai.xopc.mobile.gateway.TaskEvidenceItem
import ai.xopc.mobile.gateway.TaskExternalActionsAccess
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerDefaults
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.IconButton
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.painterResource
import androidx.compose.foundation.layout.size
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import java.text.DateFormat
import java.util.Date
import java.util.UUID

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ProgressScreen(state: ProgressUiState, insets: PaddingValues,
  onRefreshTasks: () -> Unit, onLoadMore: () -> Unit,
  onOpenTask: (String) -> Unit, onSearchChange: (String) -> Unit, onSubmitSearch: () -> Unit,
  onTaskCommand: (String) -> Unit,
  onStartTask: (String) -> Unit,
  onCreateTaskWithChat: () -> Unit,
  onLoadProjects: () -> Unit,
  onOpenProject: (String) -> Unit,
  onCreateTask: (ProgressTaskEdit) -> Unit,
  onOpenTaskChat: (String) -> Unit,
  onSaveTask: (String, Int, ProgressTaskEdit) -> Unit,
  onOpenChat: (String) -> Unit,
  onOpenProjectChat: (ProgressProjectSession) -> Unit = { onOpenChat(it.id) },
  onOpenNote: (String) -> Unit = {},
  onCreateProjectChat: (String) -> Unit = {},
  onLoadAutomations: () -> Unit = {},
  onOpenAutomation: (String) -> Unit = {},
  onOpenAutomationRun: (String) -> Unit = {},
  onAutomationAction: (String, String) -> Unit = { _, _ -> },
  onArrangeAutomation: (String?, String) -> Unit = { _, _ -> },
  onWriteProject: suspend (ProjectMutation) -> ProgressProject = { error("UNAVAILABLE") },
  onCreateProjectNote: (String) -> Unit = {},
  onUpdateAutomation: (String, String, String, String, String) -> Unit = { _, _, _, _, _ -> },
  onDeleteAutomation: (String, String) -> Unit = { _, _ -> },
  onAutomationRunAction: (String, String) -> Unit = { _, _ -> },
  initialPage: String = "tasks",
  initialItemId: String? = null,
  startEditingAutomation: Boolean = false,
  onExit: (() -> Unit)? = null,
  chatBusy: Boolean = false,
  initialDeliveryKind: String? = null,
  initialDeliveryId: String? = null,
  onCloseDelivery: () -> Unit = {},
  bottomChromeInset: Dp = 0.dp,
  externalActions: TaskExternalActionsAccess? = null,
  onResumeTask: ((String) -> Unit)? = null,
  ) {
  val navigation = rememberNavigationPreferences()
  var page by rememberSaveable(state.gatewayId, initialPage) {
    mutableStateOf(when (initialDeliveryKind) {
      "task" -> "detail"
      "automation" -> "automation-run"
      else -> initialPage
    })
  }
  var selectedTaskId by rememberSaveable(state.gatewayId) {
    mutableStateOf(initialDeliveryId.takeIf { initialDeliveryKind == "task" } ?: initialItemId.takeIf { initialPage == "detail" })
  }
  var detailReturnPage by rememberSaveable(state.gatewayId) {
    mutableStateOf(if (initialDeliveryKind == "task") "delivery" else "tasks")
  }
  var taskSearchOpen by rememberSaveable(state.gatewayId) { mutableStateOf(false) }
  var projectSearchOpen by rememberSaveable(state.gatewayId) { mutableStateOf(false) }
  var projectSearchActive by rememberSaveable(state.gatewayId) { mutableStateOf(false) }
  var projectSearchResetRevision by rememberSaveable(state.gatewayId) { mutableStateOf(0) }
  var automationSearchOpen by rememberSaveable(state.gatewayId) { mutableStateOf(false) }
  var automationSearchActive by rememberSaveable(state.gatewayId) { mutableStateOf(false) }
  var automationSearchResetRevision by rememberSaveable(state.gatewayId) { mutableStateOf(0) }
  var automationFilter by rememberSaveable(state.gatewayId) {
    mutableStateOf(navigation.selection("automation-filter", listOf("all", "enabled", "paused", "attention"), "all"))
  }
  var pendingAutomationEditId by rememberSaveable(state.gatewayId, initialItemId, startEditingAutomation) {
    mutableStateOf<String?>(initialItemId.takeIf { initialPage == "automation" && startEditingAutomation })
  }
  val focusManager = LocalFocusManager.current
  val keyboardController = LocalSoftwareKeyboardController.current
  fun collapseTaskSearch() {
    taskSearchOpen = false
    focusManager.clearFocus(force = true)
    keyboardController?.hide()
  }
  fun closeTaskSearch() {
    if (state.taskSearchText.isNotEmpty()) { onSearchChange(""); onSubmitSearch() }
    taskSearchOpen = false
    focusManager.clearFocus(force = true)
    keyboardController?.hide()
  }
  fun closeProjectSearch() {
    projectSearchOpen = false
    if (projectSearchActive) projectSearchResetRevision++
    focusManager.clearFocus(force = true)
    keyboardController?.hide()
  }
  fun closeAutomationSearch() {
    automationSearchOpen = false
    if (automationSearchActive) automationSearchResetRevision++
    focusManager.clearFocus(force = true)
    keyboardController?.hide()
  }
  LaunchedEffect(page, state.taskSearchText, state.taskSearch) {
    if (page == "tasks" && state.taskSearchText.trim() != state.taskSearch) {
      kotlinx.coroutines.delay(250)
      onSubmitSearch()
    }
  }
  var taskFilter by rememberSaveable(state.gatewayId) { mutableStateOf("all") }
  var projectFilter by rememberSaveable(state.gatewayId) { mutableStateOf("active") }
  var editTitle by rememberSaveable(state.gatewayId, selectedTaskId) { mutableStateOf("") }
  var editBody by rememberSaveable(state.gatewayId, selectedTaskId) { mutableStateOf("") }
  var editProject by rememberSaveable(state.gatewayId, selectedTaskId) { mutableStateOf("") }
  var editPriority by rememberSaveable(state.gatewayId, selectedTaskId) { mutableStateOf("normal") }
  var editDueAt by rememberSaveable(state.gatewayId, selectedTaskId) { mutableStateOf<Long?>(null) }
  var editOriginalPriority by rememberSaveable(state.gatewayId, selectedTaskId) { mutableStateOf("normal") }
  var editOriginalDueAt by rememberSaveable(state.gatewayId, selectedTaskId) { mutableStateOf<Long?>(null) }
  var editVersion by rememberSaveable(state.gatewayId, selectedTaskId) { mutableStateOf(0) }
  var editOriginalTitle by rememberSaveable(state.gatewayId, selectedTaskId) { mutableStateOf("") }
  var editOriginalBody by rememberSaveable(state.gatewayId, selectedTaskId) { mutableStateOf("") }
  var editOriginalProject by rememberSaveable(state.gatewayId, selectedTaskId) { mutableStateOf("") }
  var editStartedRevision by rememberSaveable(state.gatewayId, selectedTaskId) { mutableStateOf(0) }
  var discardEditOpen by rememberSaveable(state.gatewayId, selectedTaskId) { mutableStateOf(false) }
  var selectedProjectId by rememberSaveable(state.gatewayId) { mutableStateOf(initialItemId.takeIf { initialPage == "project" }) }
  var projectMenuOpen by rememberSaveable(state.gatewayId, selectedProjectId) { mutableStateOf(false) }
  val projectKey = selectedProjectId?.let { "project.$it" }
  val projectSections = listOf(
    SegmentOption("overview", stringResource(R.string.progress_project_overview), "progress-project-tab-overview"),
    SegmentOption("sessions", stringResource(R.string.tab_conversations), "progress-project-tab-sessions"),
    SegmentOption("tasks", stringResource(R.string.progress_tasks), "progress-project-tab-tasks"),
    SegmentOption("notes", stringResource(R.string.tab_notes), "progress-project-tab-notes"),
    SegmentOption("automations", stringResource(R.string.progress_automations), "progress-project-tab-automations"),
  )
  var projectSection by rememberSaveable(state.gatewayId, selectedProjectId) {
    mutableStateOf(projectKey?.let { navigation.selection(it, projectSections.map { option -> option.value },
      "overview") } ?: "overview")
  }
  val projectPager = androidx.compose.runtime.key(state.gatewayId, selectedProjectId) {
    rememberPagerState(initialPage = projectSections.indexOfFirst { it.value == projectSection }.coerceAtLeast(0)) {
      projectSections.size
    }
  }
  val projectPagerScope = rememberCoroutineScope()
  LaunchedEffect(projectPager, projectKey) {
    snapshotFlow { projectPager.settledPage }.collect { index ->
      projectSection = projectSections[index].value
      if (projectKey != null) navigation.rememberSelection(projectKey, projectSection)
    }
  }
  var projectEditorMode by rememberSaveable(state.gatewayId) { mutableStateOf<String?>(null) }
  var projectWriteBusy by remember(state.gatewayId) { mutableStateOf(false) }
  var projectWriteError by remember(state.gatewayId) { mutableStateOf(false) }
  val projectWriteScope = rememberCoroutineScope()
  var selectedAutomationId by rememberSaveable(state.gatewayId) { mutableStateOf(initialItemId.takeIf { initialPage == "automation" }) }
  var automationReturnPage by rememberSaveable(state.gatewayId) { mutableStateOf("automations") }
  var selectedRunId by rememberSaveable(state.gatewayId) {
    mutableStateOf(initialDeliveryId.takeIf { initialDeliveryKind == "automation" }
      ?: initialItemId.takeIf { initialPage == "automation-run" })
  }
  var automationEditName by rememberSaveable(state.gatewayId, selectedAutomationId) { mutableStateOf("") }
  var automationEditInstruction by rememberSaveable(state.gatewayId, selectedAutomationId) { mutableStateOf("") }
  var automationEditCron by rememberSaveable(state.gatewayId, selectedAutomationId) { mutableStateOf("") }
  var automationOriginalName by rememberSaveable(state.gatewayId, selectedAutomationId) { mutableStateOf("") }
  var automationOriginalInstruction by rememberSaveable(state.gatewayId, selectedAutomationId) { mutableStateOf("") }
  var automationOriginalCron by rememberSaveable(state.gatewayId, selectedAutomationId) { mutableStateOf("") }
  var automationEditKey by rememberSaveable(state.gatewayId, selectedAutomationId) {
    mutableStateOf(UUID.randomUUID().toString())
  }
  var automationEditStartedRevision by rememberSaveable(state.gatewayId, selectedAutomationId) { mutableStateOf(0) }
  var discardAutomationEditOpen by rememberSaveable(state.gatewayId, selectedAutomationId) { mutableStateOf(false) }
  var createTitle by rememberSaveable(state.gatewayId) { mutableStateOf("") }
  var createBody by rememberSaveable(state.gatewayId) { mutableStateOf("") }
  var createProjectId by rememberSaveable(state.gatewayId) { mutableStateOf("") }
  var createPriority by rememberSaveable(state.gatewayId) { mutableStateOf("normal") }
  var createDueAt by rememberSaveable(state.gatewayId) { mutableStateOf<Long?>(null) }
  var createSourceProjectId by rememberSaveable(state.gatewayId) { mutableStateOf<String?>(null) }
  var createStartedRevision by rememberSaveable(state.gatewayId) { mutableStateOf(0) }
  var discardCreateOpen by rememberSaveable(state.gatewayId) { mutableStateOf(false) }
  var requestedTaskId by remember(state.gatewayId) { mutableStateOf<String?>(null) }
  val editDirty = editTitle != editOriginalTitle || editBody != editOriginalBody ||
    editProject != editOriginalProject || editPriority != editOriginalPriority || editDueAt != editOriginalDueAt
  val automationEditDirty = automationEditName != automationOriginalName ||
    automationEditInstruction != automationOriginalInstruction || automationEditCron != automationOriginalCron
  var runReturnPage by rememberSaveable(state.gatewayId) {
    mutableStateOf(if (initialDeliveryKind == "automation") "delivery" else "automation")
  }
  LaunchedEffect(page, state.gatewayId) {
    if (page == "tasks") {
      onRefreshTasks()
      if (state.projects.isEmpty()) onLoadProjects()
    }
    if (page == "projects") onLoadProjects()
  }
  fun goBack() {
    when {
      page == "tasks" && (taskSearchOpen || state.taskSearchText.isNotBlank()) -> { closeTaskSearch(); return }
      page == "projects" && (projectSearchOpen || projectSearchActive) -> { closeProjectSearch(); return }
      page == "automations" && (automationSearchOpen || automationSearchActive) -> { closeAutomationSearch(); return }
    }
    if (projectWriteBusy || state.commandBusy || state.editBusy || state.createBusy ||
      state.automations.editBusy || state.automations.deleteBusy) return
    when (page) {
      "edit" -> if (editDirty) discardEditOpen = true else page = "detail"
      "create" -> if (createTitle.isNotBlank() || createBody.isNotBlank() ||
        createProjectId != createSourceProjectId.orEmpty() || createPriority != "normal" || createDueAt != null) discardCreateOpen = true
        else if (initialPage == "create" && createSourceProjectId == null) onExit?.invoke()
        else page = if (createSourceProjectId == null) "tasks" else "project"
      "detail" -> when {
        detailReturnPage == "delivery" -> onCloseDelivery()
        initialPage == "detail" && selectedTaskId == initialItemId -> onExit?.invoke()
        else -> page = detailReturnPage
      }
      "project" -> if (initialPage == "project" && selectedProjectId == initialItemId) onExit?.invoke() else page = "projects"
      "automations", "tasks", "projects" -> onExit?.invoke()
      "automation-run" -> when {
        runReturnPage == "delivery" -> onCloseDelivery()
        initialPage == "automation-run" && runReturnPage == "automation" -> onExit?.invoke()
        else -> page = runReturnPage
      }
      "automation" -> if (initialPage == "automation" && selectedAutomationId == initialItemId &&
        automationReturnPage == "automations") onExit?.invoke() else page = automationReturnPage
      "automation-edit" -> if (automationEditDirty) discardAutomationEditOpen = true else page = "automation"
      else -> onExit?.invoke()
    }
  }
  BackHandler(enabled = onExit != null || page != initialPage) {
    goBack()
  }
  BackHandler(enabled = page == "tasks" && (taskSearchOpen || state.taskSearchText.isNotBlank())) { closeTaskSearch() }
  BackHandler(enabled = page == "projects" && (projectSearchOpen || projectSearchActive)) { closeProjectSearch() }
  BackHandler(enabled = page == "automations" && (automationSearchOpen || automationSearchActive)) { closeAutomationSearch() }
  LaunchedEffect(page, selectedTaskId, state.detailTaskId) {
    val id = selectedTaskId
    if ((page == "detail" || page == "edit") && id != null &&
      state.detailTaskId != id && requestedTaskId != id) {
      requestedTaskId = id
      onOpenTask(id)
    }
  }
  LaunchedEffect(page, selectedProjectId, state.projectId) {
    val id = selectedProjectId
    if (page == "project" && id != null && state.projectId != id) onOpenProject(id)
  }
  LaunchedEffect(page, selectedAutomationId, selectedRunId,
    state.automations.selectedId, state.automations.selectedRunId) {
    if ((page == "automation" || page == "automation-edit") && selectedAutomationId != null &&
      state.automations.selectedId != selectedAutomationId) onOpenAutomation(selectedAutomationId!!)
    if (page == "automation-run" && selectedRunId != null &&
      state.automations.selectedRunId != selectedRunId) onOpenAutomationRun(selectedRunId!!)
  }
  LaunchedEffect(page, selectedRunId, state.automations.selectedRunId,
    state.automations.run?.status, state.automations.runLoading, state.automations.runActionBusy) {
    val run = state.automations.run
    if (page == "automation-run" && selectedRunId == state.automations.selectedRunId &&
      run?.id == selectedRunId && run?.status in setOf("queued", "running", "cancelling") &&
      !state.automations.runLoading && !state.automations.runActionBusy) {
      kotlinx.coroutines.delay(4000)
      selectedRunId?.let(onOpenAutomationRun)
    }
  }
  LaunchedEffect(state.editSavedRevision) {
    if (page == "edit" && state.editSavedRevision > editStartedRevision) page = "detail"
  }
  LaunchedEffect(state.createSavedRevision) {
    if (page == "create" && state.createSavedRevision > createStartedRevision) {
      if (createSourceProjectId != null) {
        selectedProjectId = createProjectId.trim()
        page = "project"
      } else {
        val createdId = state.createdTaskId
        if (createdId == null) page = "tasks"
        else {
          selectedTaskId = createdId
          detailReturnPage = "tasks"
          page = "detail"
          onOpenTask(createdId)
        }
      }
    }
  }
  LaunchedEffect(page, state.automations.editedRevision) {
    if (page == "automation-edit" &&
      state.automations.editedRevision > automationEditStartedRevision) {
      page = "automation"
      selectedAutomationId?.let(onOpenAutomation)
    }
  }
  LaunchedEffect(page, state.automations.deletedId) {
    if (page == "automation" && state.automations.deletedId == selectedAutomationId) {
      if (initialPage == "automation" && selectedAutomationId == initialItemId) onExit?.invoke()
      else page = "automations"
    }
  }
  val selectedTask = state.detailTask.takeIf { state.detailTaskId == selectedTaskId }
  fun openProject(id: String) {
    selectedProjectId = id
    page = "project"
    onOpenProject(id)
  }
  fun createTask(projectId: String?) {
    focusManager.clearFocus(force = true)
    keyboardController?.hide()
    createTitle = ""
    createBody = ""
    createSourceProjectId = projectId
    createProjectId = projectId.orEmpty()
    createPriority = "normal"
    createDueAt = null
    if (state.projects.isEmpty() && !state.projectsLoading) onLoadProjects()
    createStartedRevision = state.createSavedRevision
    page = "create"
  }
  fun openProjectEditor(mode: String) {
    projectWriteError = false
    projectEditorMode = mode
  }
  fun writeProject(mutation: ProjectMutation) {
    if (projectWriteBusy) return
    projectWriteBusy = true
    projectWriteError = false
    projectWriteScope.launch {
      try {
        val updated = onWriteProject(mutation)
        projectEditorMode = null
        openProject(updated.id)
      } catch (e: CancellationException) { throw e }
      catch (_: Exception) { projectWriteError = true }
      finally { projectWriteBusy = false }
    }
  }
  fun openAutomation(id: String) {
    pendingAutomationEditId = null
    automationReturnPage = page
    selectedAutomationId = id
    page = "automation"
    onOpenAutomation(id)
  }
  fun editAutomation(item: AutomationSummary) {
    if (item.id != selectedAutomationId || !item.canEditSchedule) return
    automationEditName = item.name
    automationEditInstruction = item.instruction
    automationEditCron = item.schedule
    automationOriginalName = item.name
    automationOriginalInstruction = item.instruction
    automationOriginalCron = item.schedule
    automationEditKey = UUID.randomUUID().toString()
    automationEditStartedRevision = state.automations.editedRevision
    page = "automation-edit"
  }
  LaunchedEffect(page, state.automations.detail, pendingAutomationEditId) {
    val item = state.automations.detail
    if (page == "automation" && item != null && pendingAutomationEditId == item.id) {
      pendingAutomationEditId = null
      editAutomation(item)
    }
  }
  fun openRun(id: String) {
    if (page != "automation-run") runReturnPage = page
    selectedRunId = id
    page = "automation-run"
    onOpenAutomationRun(id)
  }
  LaunchedEffect(page, state.automations.rerunNavigationId) {
    if (page == "automation-run") state.automations.rerunNavigationId?.let(::openRun)
  }
  val listBottomPadding = bottomChromeInset + 20.dp
  val motionAllowed = rememberMotionAllowed()
  val taskCounts = remember(state.tasks) { taskFilterCounts(state.tasks) }
  val taskFilterOptions = listOf(
    SegmentOption("attention", stringResource(R.string.progress_filter_attention), "progress-filter-attention", count = taskCounts["attention"] ?: 0),
    SegmentOption("in_progress", stringResource(R.string.progress_filter_in_progress), "progress-filter-in-progress", count = taskCounts["in_progress"] ?: 0),
    SegmentOption("completed", stringResource(R.string.progress_filter_completed), "progress-filter-completed", count = taskCounts["completed"] ?: 0),
    SegmentOption("all", stringResource(R.string.progress_filter_all), "progress-filter-all", count = taskCounts["all"] ?: 0),
  )
  val projectFilterOptions = listOf(
    SegmentOption("active", stringResource(R.string.progress_project_filter_active), "progress-project-filter-active", count = state.projects.count { it.status != "archived" }),
    SegmentOption("archived", stringResource(R.string.progress_project_filter_archived), "progress-project-filter-archived", count = state.projects.count { it.status == "archived" }),
    SegmentOption("all", stringResource(R.string.progress_filter_all), "progress-project-filter-all", count = state.projects.size),
  )
  XopcFloatingHeaderScaffold(
    modifier = Modifier.fillMaxSize().padding(insets),
    header = {
      val automationName = state.automations.detail?.takeIf { page == "automation" && it.id == selectedAutomationId }?.name
      XopcPageHeader(
        backTag = "progress-back",
        onBack = ::goBack,
        backEnabled = !state.commandBusy && !state.editBusy,
        showBack = onExit != null || page != initialPage,
        leadingContent = null,
        title = when {
          page == "automations" || page == "automation" -> automationName ?: stringResource(R.string.progress_automations)
          else -> null
        },
        plainTitle = page == "automations",
        titleContent = when {
          page == "projects" -> ({
            PageTitleMenu(projectFilterOptions, projectFilter, "progress-project-filter-menu", Modifier.fillMaxWidth()) { next ->
              projectFilter = next
            }
          })
          page == "tasks" -> ({
            PageTitleMenu(
              taskFilterOptions,
              taskFilter,
              "progress-task-filter-menu",
              Modifier.fillMaxWidth(),
              attentionDot = (taskCounts["attention"] ?: 0) > 0 && taskFilter != "attention",
            ) { next ->
              taskFilter = next
            }
          })
          page == "project" && selectedProjectId != null -> ({
            PageTitleMenu(projectSections, projectSection, "progress-project-tabs", Modifier.fillMaxWidth()) { target ->
              val index = projectSections.indexOfFirst { it.value == target }
              projectPagerScope.launch {
                val distance = index - projectPager.currentPage
                if (xopcPagerAnimated(motionAllowed, distance)) projectPager.animateScrollToPage(index)
                else projectPager.scrollToPage(index)
              }
            }
          })
          else -> null
        },
        modifier = Modifier.testTag("progress-header"),
      ) {
        if (page == "automations") {
          AutomationFilterMenuButton(
            items = state.automations.items,
            filter = automationFilter,
            onFilter = { next ->
              automationFilter = next
              navigation.rememberSelection("automation-filter", next)
            },
          )
        } else if (page == "project") {
          XopcHeaderIconButton(onClick = { projectMenuOpen = true },
            enabled = state.project?.id == selectedProjectId && selectedProjectId != null,
            accent = true,
            modifier = Modifier.testTag("project-open-actions")) {
            Icon(painterResource(R.drawable.action_add), stringResource(R.string.project_add_item))
          }
          XopcHeaderIconButton(onClick = { openProjectEditor("edit") },
            enabled = state.project?.id == selectedProjectId && selectedProjectId != null,
            modifier = Modifier.testTag("project-open-settings")) {
            ActionIcon(R.drawable.action_more_horizontal, contentDescription = stringResource(R.string.project_manage),
              color = MaterialTheme.colorScheme.onSurface, size = XopcDesignTokens.IconHeader)
          }
        }
      }
    },
  ) { headerTopPadding ->
    val fullBleedList = page in setOf("automations", "projects", "tasks")
    Column(modifier = Modifier.fillMaxSize()
      .padding(horizontal = if (fullBleedList) 0.dp else XopcDesignTokens.PagePaddingX)) {
    if (state.createTaskChatError && page == "tasks") Text(
      stringResource(R.string.progress_create_chat_error), color = MaterialTheme.colorScheme.error,
      modifier = Modifier
        .padding(start = XopcDesignTokens.PagePaddingX, end = XopcDesignTokens.PagePaddingX, top = headerTopPadding)
        .testTag("progress-create-task-error"))
    when (page) {
      "create" -> ProgressTaskEditor(createTitle, { createTitle = it }, createBody, { createBody = it },
        createProjectId, { createProjectId = it }, createPriority, { createPriority = it }, createDueAt, { createDueAt = it },
        state.projects, state.projectsLoading, state.projectsError, onLoadProjects, true, state.createBusy, state.createError,
        creating = true, requiresProject = createSourceProjectId != null) {
        onCreateTask(ProgressTaskEdit(createTitle, createBody, createProjectId, createPriority, createDueAt))
      }
      "projects" -> ProgressProjects(
        state = state,
        filter = projectFilter,
        onFilterChange = { projectFilter = it },
        onRefresh = onLoadProjects,
        onOpenProject = ::openProject,
        searchOpen = projectSearchOpen,
        onSearchOpenChange = { projectSearchOpen = it },
        searchResetRevision = projectSearchResetRevision,
        onSearchActiveChange = { projectSearchActive = it },
        active = true,
        bottomContentPadding = listBottomPadding,
        dockSearchQuery = null,
        onCreate = { openProjectEditor("create") },
      )
      "tasks" -> ProgressTaskList(
        state = state,
        filter = taskFilter,
        onFilterChange = { taskFilter = it },
        onRefresh = onRefreshTasks,
        onLoadMore = onLoadMore,
        onSearchChange = onSearchChange,
        onSubmitSearch = onSubmitSearch,
        searchOpen = taskSearchOpen,
        onOpenSearch = { taskSearchOpen = true },
        onCollapseSearch = ::collapseTaskSearch,
        active = true,
        onCreateTaskWithChat = onCreateTaskWithChat,
        bottomContentPadding = listBottomPadding,
        onClearSearch = ::closeTaskSearch,
        onCreate = { createTask(null) },
        onResumeTask = onResumeTask ?: onOpenTaskChat,
      ) { task -> onOpenTaskChat(task.id) }
      "project" -> when {
        state.projectId != selectedProjectId || state.projectLoading -> BrandLoadingPanel(
          modifier = Modifier.testTag("progress-project-loading"))
        state.projectError -> OutlinedButton(onClick = { selectedProjectId?.let(onOpenProject) },
          modifier = Modifier.testTag("progress-project-retry")) {
          Text(stringResource(R.string.progress_load_failed))
        }
        state.project != null -> HorizontalPager(projectPager,
          modifier = Modifier.fillMaxSize().testTag("progress-project-pager"),
          key = { projectSections[it].value }, userScrollEnabled = !projectMenuOpen,
          flingBehavior = PagerDefaults.flingBehavior(projectPager, snapPositionalThreshold = 0.33f),
        ) { index ->
          val accessibility = if (index == projectPager.settledPage) Modifier
            else Modifier.clearAndSetSemantics { hideFromAccessibility() }
          Box(accessibility.fillMaxSize()) {
            ProgressProjectDetail(state.project, projectSections[index].value, state.projectTasks,
              state.projectTasksLoading, state.projectTasksError, state.projectSessions, state.projectSessionsLoading, state.projectSessionsError,
              state.projectNotes, state.projectNotesLoading, state.projectNotesError,
              state.projectAutomations, state.projectAutomationsLoading, state.projectAutomationsError,
              onCreate = { createTask(state.project.id) }, onOpenTask = onOpenTaskChat, onOpenChat = onOpenProjectChat,
              onOpenNote = onOpenNote, onOpenAutomation = ::openAutomation,
              onSchedule = { prompt -> onArrangeAutomation(state.project.id, prompt) },
              onCreateChat = { onCreateProjectChat(state.project.id) }, chatBusy = chatBusy,
              onRetryProject = { selectedProjectId?.let(onOpenProject) })
          }
        }
      }
      "edit" -> ProgressTaskEditor(editTitle, { editTitle = it }, editBody, { editBody = it },
        editProject, { editProject = it }, editPriority, { editPriority = it }, editDueAt, { editDueAt = it },
        state.projects, state.projectsLoading, state.projectsError, onLoadProjects,
        editDirty, state.editBusy, state.editError) {
        selectedTaskId?.let { id -> onSaveTask(id, editVersion,
          ProgressTaskEdit(editTitle, editBody, editProject, editPriority, editDueAt)) }
      }
      "detail" -> when {
        state.detailTaskId != selectedTaskId || state.detailLoading && selectedTask == null -> BrandLoadingPanel(
          modifier = Modifier.testTag("progress-detail-loading"))
        state.detailError && selectedTask == null -> OutlinedButton(onClick = { selectedTaskId?.let(onOpenTask) },
          modifier = Modifier.testTag("progress-detail-retry")) {
          Text(stringResource(R.string.progress_task_missing))
        }
        selectedTask != null -> ProgressTaskDetail(selectedTask, state.commandBusy || state.detailLoading,
          state.commandError || state.detailError, state.taskChatBusy, state.taskChatError,
          onTaskCommand, onStartTask, onOpenTaskChat, state.agents, state.agentsLoading, state.agentsError,
          { selectedTaskId?.let(onOpenTask) }, projects = state.projects,
          externalActions = { state.gatewayId?.let { id -> externalActions?.let { TaskExternalActions(it, id, selectedTask.id) } } }) {
          editTitle = selectedTask.title
          editBody = selectedTask.body
          editProject = selectedTask.projectId ?: ""
          editPriority = selectedTask.priority ?: "normal"
          editDueAt = selectedTask.dueAt
          editOriginalPriority = editPriority
          editOriginalDueAt = editDueAt
          onLoadProjects()
          editVersion = selectedTask.version
          editOriginalTitle = selectedTask.title
          editOriginalBody = selectedTask.body
          editOriginalProject = selectedTask.projectId ?: ""
          editStartedRevision = state.editSavedRevision
          page = "edit"
        }
      }
      "automations" -> AutomationListContent(state.automations, state.gatewayId, onLoadAutomations,
        ::openAutomation, automationSearchOpen, filter = automationFilter,
        onFilter = { filter ->
          automationFilter = filter
          navigation.rememberSelection("automation-filter", filter)
        },
        onEdit = { id -> openAutomation(id); pendingAutomationEditId = id },
        onToggle = onAutomationAction, onDelete = onDeleteAutomation,
        onSearchOpenChange = { automationSearchOpen = it },
        searchResetRevision = automationSearchResetRevision,
        onSearchActiveChange = { automationSearchActive = it }) { prompt -> onArrangeAutomation(null, prompt) }
      "automation" -> AutomationDetailContent(state.automations.takeIf { it.selectedId == selectedAutomationId }
        ?: AutomationUiState(detailLoading = true),
        { selectedAutomationId?.let(onOpenAutomation) }, ::openRun,
        { action -> selectedAutomationId?.let { onAutomationAction(it, action) } },
        onEdit = {
          state.automations.detail?.let(::editAutomation)
        }, onDelete = { key -> selectedAutomationId?.let { onDeleteAutomation(it, key) } })
      "automation-edit" -> state.automations.detail?.takeIf {
        it.id == selectedAutomationId && it.canEditSchedule
      }?.let { item ->
        AutomationEditContent(item, automationEditName,
          { automationEditName = it; automationEditKey = UUID.randomUUID().toString() },
          automationEditInstruction,
          { automationEditInstruction = it; automationEditKey = UUID.randomUUID().toString() },
          automationEditCron,
          { automationEditCron = it; automationEditKey = UUID.randomUUID().toString() },
          state.automations.editBusy, state.automations.editError) {
          onUpdateAutomation(item.id, automationEditName, automationEditInstruction,
            automationEditCron, automationEditKey)
        }
      }
      "automation-run" -> AutomationRunContent(state.automations,
        { selectedRunId?.let(onOpenAutomationRun) }, onOpenChat, ::openAutomation,
        { action -> selectedRunId?.let { onAutomationRunAction(it, action) } })

    }
    }
  }
  val activeProject = state.project?.takeIf { it.id == selectedProjectId }
  if (projectMenuOpen && activeProject != null) XopcBottomSheet(XopcSheetPreset.Compact, onDismissRequest = { projectMenuOpen = false }) {
    ProjectActions(activeProject.name, onChat = {
      projectMenuOpen = false
      onCreateProjectChat(activeProject.id)
    }, onTask = {
      projectMenuOpen = false
      createTask(activeProject.id)
    }, onNote = {
      projectMenuOpen = false
      onCreateProjectNote(activeProject.id)
    }, onAutomation = {
      projectMenuOpen = false
      onArrangeAutomation(activeProject.id, "")
    })
  }
  if (projectEditorMode == "create" || projectEditorMode == "edit" && activeProject != null)
    XopcBottomSheet(XopcSheetPreset.Large, onDismissRequest = { if (!projectWriteBusy) projectEditorMode = null }) {
      ProjectEditor(activeProject.takeIf { projectEditorMode == "edit" }, projectWriteBusy,
        projectWriteError, ::writeProject)
    }
  if (discardAutomationEditOpen) XopcConfirmDialog(
    onDismiss = { discardAutomationEditOpen = false },
    onConfirm = {
      discardAutomationEditOpen = false
      page = "automation"
      selectedAutomationId?.let(onOpenAutomation)
    },
    title = stringResource(R.string.progress_discard_title),
    message = stringResource(R.string.automation_discard_edit_message),
    confirmLabel = stringResource(R.string.progress_discard),
    destructive = true,
    confirmTag = "automation-edit-discard-confirm",
  )
  if (discardEditOpen) XopcConfirmDialog(
    onDismiss = { discardEditOpen = false },
    onConfirm = {
      discardEditOpen = false
      page = "detail"
      selectedTaskId?.let(onOpenTask)
    },
    title = stringResource(R.string.progress_discard_title),
    message = stringResource(R.string.progress_discard_message),
    confirmLabel = stringResource(R.string.progress_discard),
    destructive = true,
    confirmTag = "progress-discard-confirm",
  )
  if (discardCreateOpen) XopcConfirmDialog(
    onDismiss = { discardCreateOpen = false },
    onConfirm = {
      discardCreateOpen = false
      if (initialPage == "create" && createSourceProjectId == null) onExit?.invoke()
      else page = if (createSourceProjectId == null) "tasks" else "project"
    },
    title = stringResource(R.string.progress_discard_title),
    message = stringResource(R.string.progress_discard_message),
    confirmLabel = stringResource(R.string.progress_discard),
    destructive = true,
    confirmTag = "progress-create-discard-confirm",
  )
}

@Composable
private fun ProgressProjects(state: ProgressUiState, filter: String, onFilterChange: (String) -> Unit,
  onRefresh: () -> Unit,
  onOpenProject: (String) -> Unit, searchOpen: Boolean, active: Boolean,
  onSearchOpenChange: (Boolean) -> Unit = {},
  searchResetRevision: Int = 0,
  onSearchActiveChange: (Boolean) -> Unit = {},
  bottomContentPadding: Dp = 20.dp, dockSearchQuery: String? = null, onCreate: () -> Unit) {
  var search by rememberSaveable(state.gatewayId) { mutableStateOf("") }
  LaunchedEffect(searchResetRevision) {
    if (searchResetRevision > 0) search = ""
  }
  LaunchedEffect(search) {
    onSearchActiveChange(search.isNotBlank())
  }
  val query = (dockSearchQuery ?: search).trim()
  val matching = remember(state.projects, query) {
    state.projects.sortedWith(
      compareByDescending<ProgressProject> { it.pinnedAt != null }
        .thenByDescending { it.pinnedAt ?: Long.MIN_VALUE }
    ).filter { project ->
      project.name.contains(query, ignoreCase = true) || project.resolvedDescription.contains(query, ignoreCase = true)
    }
  }
  val shown = remember(matching, filter) {
    matching.filter { project ->
      when (filter) {
        "active" -> project.status != "archived"
        "archived" -> project.status == "archived"
        else -> true
      }
    }
  }
  val focusManager = LocalFocusManager.current
  val headerTopPadding = LocalFloatingHeaderTopPadding.current
  val effectiveBottomPadding = if (dockSearchQuery == null) maxOf(bottomContentPadding, 84.dp) else bottomContentPadding
  Box(modifier = Modifier.fillMaxSize()) {
    LazyColumn(
      modifier = Modifier.fillMaxSize()
        .padding(horizontal = XopcDesignTokens.PagePaddingX),
      verticalArrangement = Arrangement.spacedBy(10.dp),
      contentPadding = PaddingValues(top = headerTopPadding, bottom = effectiveBottomPadding),
    ) {
      if (!searchOpen && query.isNotEmpty() && dockSearchQuery == null) item("projects-active-search") {
        ActiveSearchChip(
          query = query,
          onEdit = { onSearchOpenChange(true) },
          onClear = { search = "" },
          chipTag = "progress-projects-active-search-chip",
          clearTag = "progress-projects-active-search-clear",
        )
      }
      if (state.projectsLoading && state.projects.isEmpty()) item {
        XopcListSkeleton(modifier = Modifier.testTag("progress-projects-loading"), rows = 4)
      }
      if (state.projectsError) item {
        XopcErrorState(
          message = stringResource(R.string.progress_load_failed),
          retryLabel = stringResource(R.string.progress_refresh),
          onRetry = onRefresh,
          retryEnabled = !state.projectsLoading,
          retryTag = "progress-project-retry",
        )
      }
      if (!state.projectsLoading && !state.projectsError && shown.isEmpty()) item {
        val filtered = query.isNotEmpty() || filter != "active"
        val canClear = dockSearchQuery == null || filter != "all"
        XopcEmptyState(
          message = stringResource(if (filtered) R.string.progress_no_matches else R.string.progress_no_projects),
          actionLabel = when {
            !filtered -> stringResource(R.string.project_new)
            canClear -> stringResource(R.string.clear_filters)
            else -> null
          },
          onAction = if (!filtered) onCreate else ({ onFilterChange("all"); search = "" }),
        )
      }
      items(shown, key = { it.id }) { project ->
        val metaParts = buildList {
          if (project.pinnedAt != null) add("★")
          if (project.sessionCount > 0) add("${project.sessionCount} 对话")
          if (project.activeTaskCount > 0) add("${project.activeTaskCount} 待办")
          else if (project.taskCount > 0) add("${project.taskCount} 任务")
          if (project.status == "archived") add(projectStatusLabel(project.status))
        }
        WorkspaceListCard(
          project.name,
          metaParts.joinToString(" · "),
          project.resolvedDescription,
          R.drawable.action_folder,
          tag = "progress-project-${project.id}",
          statusTag = "progress-project-status-${project.id}",
          active = project.pinnedAt != null && project.status != "archived",
          onOpen = { onOpenProject(project.id) },
        )
      }
    }
    if (dockSearchQuery == null) {
      BottomActionSearchBar(
        label = stringResource(R.string.progress_search_projects),
        expanded = searchOpen && active,
        query = search,
        onOpen = { onSearchOpenChange(true) },
        onChange = { search = it },
        onSubmit = {
          focusManager.clearFocus(force = true)
          if (search.isBlank()) search = ""
          onSearchOpenChange(false)
        },
        onCollapse = {
          focusManager.clearFocus(force = true)
          if (search.isBlank()) search = ""
          onSearchOpenChange(false)
        },
        onClose = {
          focusManager.clearFocus(force = true)
          search = ""
          onSearchOpenChange(false)
        },
        searchButtonTag = "projects-open-search",
        inputTag = "progress-project-search",
        clearTag = "progress-project-search-clear",
        closeButtonTag = "projects-open-search-close",
        modifier = Modifier.align(Alignment.BottomCenter),
      ) {
        Surface(
          modifier = Modifier.height(ROOT_DOCK_CONTROL_HEIGHT),
          shape = CircleShape,
          color = floatingPillSurfaceColor(MaterialTheme.colorScheme),
        ) {
          Box(Modifier.padding(4.dp), contentAlignment = Alignment.Center) {
            DockCreateButton(
              label = stringResource(R.string.automation_new_short),
              tag = "project-create",
            ) {
              focusManager.clearFocus(force = true)
              if (searchOpen) onSearchOpenChange(false)
              onCreate()
            }
          }
        }
      }
    }
  }
}

@Composable
private fun ProgressProjectDetail(project: ProgressProject, section: String, tasks: List<ProgressTask>,
  tasksLoading: Boolean, tasksError: Boolean, sessions: List<ProgressProjectSession>,
  sessionsLoading: Boolean, sessionsError: Boolean,
  notes: List<ai.xopc.mobile.gateway.NoteSummary>, notesLoading: Boolean, notesError: Boolean,
  automations: List<ai.xopc.mobile.gateway.AutomationSummary>,
  automationsLoading: Boolean, automationsError: Boolean,
  onCreate: () -> Unit, onOpenTask: (String) -> Unit, onOpenChat: (ProgressProjectSession) -> Unit,
  onOpenNote: (String) -> Unit, onOpenAutomation: (String) -> Unit,
  onSchedule: (String) -> Unit, onCreateChat: () -> Unit, chatBusy: Boolean,
  onRetryProject: () -> Unit) {
  val overviewTasks = remember(tasks) { tasks.filter { !it.isClosed } }
  val headerTopPadding = LocalFloatingHeaderTopPadding.current
  LazyColumn(modifier = Modifier.fillMaxSize().testTag("progress-project-detail"),
    contentPadding = PaddingValues(top = headerTopPadding, bottom = 20.dp),
    verticalArrangement = Arrangement.spacedBy(12.dp)) {
    item {
      Card {
        Column(modifier = Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Text(project.name, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
          Text(projectStatusLabel(project.status), modifier = Modifier.testTag("progress-project-detail-status"),
            color = MaterialTheme.colorScheme.onSurfaceVariant)
          Text(project.resolvedDescription.ifBlank {
            stringResource(R.string.progress_project_no_description)
          })
        }
      }
    }
    if (section == "overview" || section == "sessions") {
      item {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
          ProgressSectionTitle(R.string.tab_conversations)
          TextButton(onClick = onCreateChat, enabled = !chatBusy,
            modifier = Modifier.testTag("progress-project-new-chat")) {
            Text(stringResource(R.string.assistant_new_conversation))
          }
        }
      }
      if (sessionsLoading) item { BrandLoadingPanel(modifier = Modifier.testTag("progress-project-sessions-loading")) }
      else if (sessionsError) item {
        OutlinedButton(onClick = onRetryProject, modifier = Modifier.testTag("progress-project-sessions-retry")) {
          Text(stringResource(R.string.progress_project_sessions_error))
        }
      }
      else if (sessions.isEmpty()) item { Text(stringResource(R.string.progress_project_no_sessions)) }
      items(if (section == "overview") sessions.take(3) else sessions, key = { "session-${it.id}" }) { session ->
        Card(onClick = { onOpenChat(session) },
          modifier = Modifier.fillMaxWidth().testTag("progress-project-session-${session.id}")) {
          Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(if (session.isLocalDraft) stringResource(R.string.assistant_new_conversation) else session.title,
              style = MaterialTheme.typography.titleMedium,
              maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text(stringResource(R.string.progress_project_session_messages, session.messageCount),
              color = MaterialTheme.colorScheme.onSurfaceVariant)
          }
        }
      }
    }
    if (section == "overview" || section == "tasks") {
    item {
      Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        ProgressSectionTitle(R.string.progress_tasks)
        TextButton(onClick = onCreate, modifier = Modifier.testTag("progress-project-add-task")) {
          Text(stringResource(R.string.progress_new_task))
        }
      }
    }
    if (tasksLoading) item { BrandLoadingPanel(modifier = Modifier.testTag("progress-project-tasks-loading")) }
    else if (tasksError) item {
      OutlinedButton(onClick = onRetryProject, modifier = Modifier.testTag("progress-project-tasks-retry")) {
        Text(stringResource(R.string.progress_load_failed))
      }
    }
    else if ((if (section == "overview") overviewTasks else tasks).isEmpty()) item {
      Text(stringResource(R.string.progress_project_no_tasks))
    }
    items(if (section == "overview") overviewTasks.take(3) else tasks, key = { "task-${it.id}" }) { task ->
      Card(onClick = { onOpenTask(task.id) },
        modifier = Modifier.fillMaxWidth().testTag("progress-project-task-${task.id}")) {
        Column(modifier = Modifier.padding(16.dp)) {
          Text(task.title, style = MaterialTheme.typography.titleMedium)
          Text(taskPresentationLabel(task.displayStatus), color = MaterialTheme.colorScheme.onSurfaceVariant)
          task.presentationReason?.let { Text(it, style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis) }
        }
      }
    }
    }
    if (section == "overview" || section == "notes") {
      item { ProgressSectionTitle(R.string.tab_notes) }
      if (notesLoading) item { BrandLoadingPanel(modifier = Modifier.testTag("progress-project-notes-loading")) }
      else if (notesError) item {
        OutlinedButton(onClick = onRetryProject, modifier = Modifier.testTag("progress-project-notes-retry")) {
          Text(stringResource(R.string.progress_project_notes_error))
        }
      }
      else if (notes.isEmpty()) item { Text(stringResource(R.string.progress_project_no_notes)) }
      items(if (section == "overview") notes.take(3) else notes, key = { "note-${it.id}" }) { note ->
        Card(onClick = { onOpenNote(note.id) },
          modifier = Modifier.fillMaxWidth().testTag("progress-project-note-${note.id}")) {
          Column(modifier = Modifier.padding(16.dp)) {
            Text(note.title, style = MaterialTheme.typography.titleMedium)
            if (note.snippet.isNotBlank()) Text(note.snippet, maxLines = 2,
              overflow = TextOverflow.Ellipsis, color = MaterialTheme.colorScheme.onSurfaceVariant)
          }
        }
      }
    }
    if (section == "overview" || section == "automations") {
      item { ProgressSectionTitle(R.string.progress_automations) }
      if (automationsLoading) item {
        BrandLoadingPanel(modifier = Modifier.testTag("progress-project-automations-loading"))
      }
      else if (automationsError) item {
        OutlinedButton(onClick = onRetryProject,
          modifier = Modifier.testTag("progress-project-automations-retry")) {
          Text(stringResource(R.string.progress_project_automations_error))
        }
      }
      else if (section == "automations" && automations.isEmpty()) item { AutomationIdeas(projectScoped = true, onSelect = onSchedule) }
      items(if (section == "overview") automations.take(3) else automations,
        key = { "automation-${it.id}" }) { automation ->
        Card(onClick = { onOpenAutomation(automation.id) },
          modifier = Modifier.fillMaxWidth().testTag("progress-project-automation-${automation.id}")) {
          Column(modifier = Modifier.padding(16.dp)) {
            Text(automation.name, style = MaterialTheme.typography.titleMedium)
            Text(if (automation.enabled) stringResource(R.string.automation_enabled)
              else stringResource(R.string.automation_paused),
              color = MaterialTheme.colorScheme.onSurfaceVariant)
          }
        }
      }
    }
  }
}

@Composable
private fun WorkspaceListCard(title: String, status: String, summary: String, icon: Int, tag: String,
  statusTag: String = "", active: Boolean = false, priority: String? = null, onOpen: () -> Unit) {
  Card(onClick = onOpen, shape = themedCorners(18), modifier = Modifier.fillMaxWidth().testTag(tag),
    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)) {
    Column(Modifier.padding(horizontal = 14.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        XopcListGlyph(icon)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
          Text(title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Medium,
            maxLines = 2, overflow = TextOverflow.Ellipsis)
          Text(status, style = MaterialTheme.typography.labelMedium,
            color = if (active) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = if (statusTag.isEmpty()) Modifier else Modifier.testTag(statusTag))
        }
        ActionIcon(R.drawable.action_chevron_right, color = MaterialTheme.colorScheme.onSurfaceVariant, size = 14.dp)
      }
      if (summary.isNotBlank()) MarkdownContent(summary, maxLines = 2)
      if (priority == "critical" || priority == "high") {
        Text(taskPriorityLabel(priority), style = MaterialTheme.typography.labelMedium,
          color = MaterialTheme.colorScheme.error)
      }
    }
  }
}

internal fun matchesTaskFilterGroup(task: ProgressTask, filter: String): Boolean {
  val status = task.displayStatus.trim().lowercase()
  return when (filter) {
    "attention" -> status == "waiting_user" || status == "failed"
    "in_progress", "open" -> status == "running" || status == "queued"
    "completed", "closed" -> status == "completed" || status == "cancelled"
    else -> true
  }
}

internal fun taskFilterCounts(tasks: List<ProgressTask>): Map<String, Int> {
  var attention = 0
  var inProgress = 0
  var completed = 0
  for (task in tasks) {
    when (task.displayStatus.trim().lowercase()) {
      "waiting_user", "failed" -> attention++
      "running", "queued" -> inProgress++
      "completed", "cancelled" -> completed++
    }
  }
  return mapOf(
    "attention" to attention,
    "in_progress" to inProgress,
    "completed" to completed,
    "all" to tasks.size,
  )
}

@Composable
private fun TaskListCard(
  task: ProgressTask,
  projectName: String? = null,
  resuming: Boolean,
  onOpen: () -> Unit,
  onResume: () -> Unit,
) {
  val statusLower = task.displayStatus.trim().lowercase()
  val attentionColors = LocalAttentionColors.current
  val statusColors = LocalStatusColors.current
  val statusColor = when (statusLower) {
    "failed" -> MaterialTheme.colorScheme.error
    "waiting_user" -> attentionColors.foreground
    "running", "queued" -> MaterialTheme.colorScheme.primary
    "completed" -> statusColors.success
    else -> MaterialTheme.colorScheme.onSurfaceVariant
  }
  val summary = task.attention.firstOrNull()?.takeIf { it.isNotBlank() }
    ?: task.presentationReason?.takeIf { it.isNotBlank() }
    ?: task.body

  Card(
    onClick = onOpen,
    shape = themedCorners(18),
    modifier = Modifier.fillMaxWidth().testTag("progress-task-${task.id}"),
    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
  ) {
    Column(Modifier.padding(horizontal = 14.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        XopcListGlyph(R.drawable.action_check_circle)
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
          Text(
            task.title,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Medium,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
          )
          Text(
            taskPresentationLabel(task.displayStatus),
            style = MaterialTheme.typography.labelMedium,
            color = statusColor,
          )
        }
        when (statusLower) {
          "failed" -> {
            Surface(
              onClick = onResume,
              enabled = !resuming,
              shape = CircleShape,
              color = MaterialTheme.colorScheme.errorContainer,
              modifier = Modifier.heightIn(min = 30.dp).testTag("progress-task-quick-action-${task.id}"),
            ) {
              Box(Modifier.padding(horizontal = 10.dp, vertical = 5.dp), contentAlignment = Alignment.Center) {
                Text(
                  text = stringResource(R.string.task_action_resume_checkpoint),
                  style = MaterialTheme.typography.labelSmall,
                  fontWeight = FontWeight.SemiBold,
                  color = if (!resuming) MaterialTheme.colorScheme.onErrorContainer
                    else MaterialTheme.colorScheme.onErrorContainer.copy(alpha = 0.45f),
                  maxLines = 1,
                )
              }
            }
          }
          "waiting_user" -> {
            Surface(
              onClick = onOpen,
              shape = CircleShape,
              color = attentionColors.fill,
              modifier = Modifier.heightIn(min = 30.dp).testTag("progress-task-quick-action-${task.id}"),
            ) {
              Box(Modifier.padding(horizontal = 10.dp, vertical = 5.dp), contentAlignment = Alignment.Center) {
                Text(
                  text = stringResource(R.string.task_action_handle_now),
                  style = MaterialTheme.typography.labelSmall,
                  fontWeight = FontWeight.SemiBold,
                  color = attentionColors.foreground,
                  maxLines = 1,
                )
              }
            }
          }
          else -> {
            ActionIcon(R.drawable.action_chevron_right, color = MaterialTheme.colorScheme.onSurfaceVariant, size = 14.dp)
          }
        }
      }
      if (summary.isNotBlank()) MarkdownContent(summary, maxLines = 2)
      val metaParts = buildList {
        projectName?.takeIf { it.isNotBlank() }?.let { add(it) }
        task.dueAt?.let { add(DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(it))) }
      }
      if (metaParts.isNotEmpty() || task.priority == "critical" || task.priority == "high") {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          if (metaParts.isNotEmpty()) {
            Text(
              metaParts.joinToString(" · "),
              style = MaterialTheme.typography.labelMedium,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.weight(1f, fill = false),
            )
          }
          if (task.priority == "critical" || task.priority == "high") {
            Text(
              taskPriorityLabel(task.priority),
              style = MaterialTheme.typography.labelMedium,
              color = MaterialTheme.colorScheme.error,
            )
          }
        }
      }
    }
  }
}

@Composable
private fun ProgressTaskList(state: ProgressUiState, filter: String, onFilterChange: (String) -> Unit,
  onRefresh: () -> Unit,
  onLoadMore: () -> Unit, onSearchChange: (String) -> Unit, onSubmitSearch: () -> Unit,
  searchOpen: Boolean, active: Boolean, onCreateTaskWithChat: () -> Unit,
  onOpenSearch: () -> Unit = {}, onCollapseSearch: () -> Unit = {},
  bottomContentPadding: Dp = 20.dp, onClearSearch: (() -> Unit)?, onCreate: () -> Unit,
  onResumeTask: (String) -> Unit = {},
  onOpenTask: (ProgressTask) -> Unit) {
  val projectNames = remember(state.projects) { state.projects.associate { it.id to it.name } }
  val shown = remember(state.tasks, filter) {
    state.tasks.filter { task -> matchesTaskFilterGroup(task, filter) }
  }
  val attentionItems = remember(shown, filter) {
    if (filter == "all") shown.filter { matchesTaskFilterGroup(it, "attention") } else emptyList()
  }
  val remainingItems = remember(shown, attentionItems) {
    if (attentionItems.isEmpty()) shown else shown.filterNot { matchesTaskFilterGroup(it, "attention") }
  }
  val focusManager = LocalFocusManager.current
  val headerTopPadding = LocalFloatingHeaderTopPadding.current
  val effectiveBottomPadding = maxOf(bottomContentPadding, 84.dp)
  Box(modifier = Modifier.fillMaxSize()) {
    LazyColumn(
      modifier = Modifier.fillMaxSize()
        .padding(horizontal = XopcDesignTokens.PagePaddingX),
      verticalArrangement = Arrangement.spacedBy(8.dp),
      contentPadding = PaddingValues(top = headerTopPadding, bottom = effectiveBottomPadding),
    ) {
      if (!searchOpen && state.taskSearchText.trim().isNotEmpty()) item("tasks-active-search") {
        ActiveSearchChip(
          query = state.taskSearchText,
          onEdit = onOpenSearch,
          onClear = { onClearSearch?.invoke() },
          chipTag = "progress-tasks-active-search-chip",
          clearTag = "progress-tasks-active-search-clear",
        )
      }
      if (state.tasksError) item {
        XopcErrorState(
          message = stringResource(R.string.progress_load_failed),
          retryLabel = stringResource(R.string.progress_refresh),
          onRetry = onRefresh,
        )
      }
      if (state.loading && state.tasks.isEmpty()) item { XopcListSkeleton(rows = 4) }
      if (!state.loading && !state.tasksError && shown.isEmpty()) item {
        val filtered = state.taskSearch.isNotEmpty() || filter != "all"
        XopcEmptyState(
          message = stringResource(if (filtered) R.string.progress_no_matches else R.string.progress_no_tasks),
          actionLabel = when {
            !filtered -> stringResource(R.string.progress_new_task)
            onClearSearch != null || filter != "all" -> stringResource(R.string.clear_filters)
            else -> null
          },
          onAction = if (!filtered) onCreate else ({ onFilterChange("all"); onClearSearch?.invoke(); Unit }),
        )
      }
      if (attentionItems.isNotEmpty()) {
        item {
          Text(
            text = "${stringResource(R.string.progress_filter_attention)} · ${attentionItems.size}",
            style = MaterialTheme.typography.labelLarge,
            color = LocalAttentionColors.current.foreground,
            modifier = Modifier.padding(horizontal = 4.dp, vertical = 4.dp),
          )
        }
        items(attentionItems, key = { it.id }) { task ->
          TaskListCard(
            task = task,
            projectName = task.projectId?.let { projectNames[it] },
            resuming = task.id in state.resumingTaskIds,
            onOpen = { onOpenTask(task) },
            onResume = { onResumeTask(task.id) },
          )
        }
        if (remainingItems.isNotEmpty()) {
          item {
            Text(
              text = "${stringResource(R.string.progress_filter_in_progress)} · ${remainingItems.size}",
              style = MaterialTheme.typography.labelLarge,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.padding(horizontal = 4.dp, vertical = 4.dp),
            )
          }
        }
      }
      items(remainingItems, key = { it.id }) { task ->
        TaskListCard(
          task = task,
          resuming = task.id in state.resumingTaskIds,
          onOpen = { onOpenTask(task) },
          onResume = { onResumeTask(task.id) },
        )
      }
      if (state.tasks.size < state.taskTotal) item {
        OutlinedButton(onClick = onLoadMore, enabled = !state.loadingMore,
          modifier = Modifier.fillMaxWidth().testTag("progress-load-more")) {
          if (state.loadingMore) BrandLoadingIndicator(extent = 20.dp)
          Text(stringResource(if (state.loadingMore) R.string.progress_loading_more else R.string.progress_load_more))
        }
        if (state.moreError) Text(stringResource(R.string.progress_more_error), color = MaterialTheme.colorScheme.error)
      }
      item {
        TextButton(onClick = onCreateTaskWithChat, enabled = !state.creatingTaskChat,
          modifier = Modifier.testTag("progress-create-task-chat")) {
          Text(stringResource(R.string.progress_create_task_in_chat))
        }
      }
    }
    BottomActionSearchBar(
      label = stringResource(R.string.progress_search),
      expanded = searchOpen && active,
      query = state.taskSearchText,
      onOpen = onOpenSearch,
      onChange = onSearchChange,
      onCollapse = onCollapseSearch,
      onClose = { onClearSearch?.invoke() },
      onSubmit = onSubmitSearch,
      searchButtonTag = "progress-open-search",
      inputTag = "progress-task-search",
      clearTag = "progress-task-search-clear",
      closeButtonTag = "progress-open-search-close",
      modifier = Modifier.align(Alignment.BottomCenter),
    ) {
      Surface(
        modifier = Modifier.height(ROOT_DOCK_CONTROL_HEIGHT),
        shape = CircleShape,
        color = floatingPillSurfaceColor(MaterialTheme.colorScheme),
      ) {
        Box(Modifier.padding(4.dp), contentAlignment = Alignment.Center) {
          DockCreateButton(
            label = stringResource(R.string.automation_new_short),
            tag = "progress-create-task",
          ) {
            focusManager.clearFocus(force = true)
            if (searchOpen) onCollapseSearch()
            onCreate()
          }
        }
      }
    }
  }
}

@Composable
internal fun TaskOverviewBody(
  task: ProgressTask,
  busy: Boolean,
  onCommand: (String) -> Unit,
  projects: List<ProgressProject> = emptyList(),
  onOpenStatus: (() -> Unit)? = null,
  externalActions: @Composable () -> Unit = {},
) {
  val hasResult = task.latestResult.isNotBlank() || task.remainingWork.isNotEmpty() ||
    task.deliverables.isNotEmpty() || task.evidence.isNotEmpty()
  val hasAttention = task.attention.isNotEmpty()
  val primaryText = task.objective.ifBlank { task.body }.trim()
  val extraBody = task.body.trim().takeIf { it.isNotEmpty() && it != primaryText }
  val goalDominates = !hasResult && !hasAttention
  var goalExpanded by rememberSaveable(task.id) { mutableStateOf(goalDominates) }
  var detailsExpanded by rememberSaveable(task.id) { mutableStateOf(false) }
  var showAllEvidence by rememberSaveable(task.id) { mutableStateOf(false) }
  val uriHandler = LocalUriHandler.current
  val projectName = task.projectId?.let { id -> projects.firstOrNull { it.id == id }?.name }
  val reasonText = task.presentationReason?.trim()?.takeIf { reason ->
    reason.isNotEmpty() && task.attention.none { it.trim() == reason }
  }
  val statusTint = when (task.displayStatus) {
    "failed" -> MaterialTheme.colorScheme.error
    "waiting_user" -> MaterialTheme.colorScheme.tertiary
    "running", "queued", "completed" -> MaterialTheme.colorScheme.primary
    else -> MaterialTheme.colorScheme.onSurfaceVariant
  }

  Card(
    shape = RoundedCornerShape(20.dp),
    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
  ) {
    Column(modifier = Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      Surface(
        shape = CircleShape,
        color = statusTint.copy(alpha = 0.14f),
        onClick = { onOpenStatus?.invoke() },
        enabled = !busy && onOpenStatus != null,
      ) {
        Text(
          taskPresentationLabel(task.displayStatus),
          style = MaterialTheme.typography.labelMedium,
          color = statusTint,
          modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
        )
      }
      Text(task.title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
      reasonText?.let { Text(it, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant) }
      val metaParts = buildList {
        projectName?.let { add(it) }
        if (task.priority == "high" || task.priority == "critical") {
          add(taskPriorityLabel(task.priority))
        }
        task.dueAt?.let {
          add(DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(it)))
        }
      }
      if (metaParts.isNotEmpty()) {
        Text(
          metaParts.joinToString(" · "),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
    }
  }

  if (hasAttention) {
    Card(
      shape = RoundedCornerShape(18.dp),
      colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.42f)),
    ) {
      Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(
          stringResource(R.string.task_chat_attention),
          style = MaterialTheme.typography.labelLarge,
          color = MaterialTheme.colorScheme.onErrorContainer,
        )
        task.attention.forEach { item ->
          MarkdownContent(item, modifier = Modifier.fillMaxWidth())
        }
      }
    }
  }

  externalActions()
  if (hasResult) {
    Card(
      shape = RoundedCornerShape(18.dp),
      colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
    ) {
      Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(stringResource(R.string.progress_latest_result), style = MaterialTheme.typography.labelLarge)
        if (task.latestResult.isNotBlank()) {
          MarkdownContent(task.latestResult, modifier = Modifier.fillMaxWidth())
        }
        if (task.deliverables.isNotEmpty()) {
          Text(
            stringResource(R.string.progress_deliverables),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            task.deliverables.forEach { deliverable ->
              TaskDeliverableRow(deliverable) { url -> runCatching { uriHandler.openUri(url) } }
            }
          }
        }
        if (task.evidence.isNotEmpty()) {
          val visibleEvidence = if (showAllEvidence) task.evidence else task.evidence.take(3)
          Row(
            Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(
              stringResource(R.string.progress_evidence),
              style = MaterialTheme.typography.labelMedium,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Surface(shape = CircleShape, color = MaterialTheme.colorScheme.surfaceContainerHighest) {
              Text(
                task.evidence.size.toString(),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
              )
            }
          }
          Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            visibleEvidence.forEach { item ->
              TaskEvidenceCard(item) { url -> runCatching { uriHandler.openUri(url) } }
            }
          }
          if (task.evidence.size > 3) {
            TextButton(
              onClick = { showAllEvidence = !showAllEvidence },
              contentPadding = PaddingValues(horizontal = 4.dp, vertical = 2.dp),
            ) {
              Text(
                if (showAllEvidence) stringResource(R.string.progress_evidence_less)
                else stringResource(R.string.progress_evidence_more, task.evidence.size - 3),
                style = MaterialTheme.typography.labelMedium,
              )
            }
          }
        }
        if (task.remainingWork.isNotEmpty()) {
          Text(
            stringResource(R.string.progress_remaining_work),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          MarkdownContent(
            task.remainingWork.joinToString("\n") { "- $it" },
            modifier = Modifier.fillMaxWidth(),
          )
        }
      }
    }
  }

  if (primaryText.isNotEmpty() || task.expectedOutputs.isNotEmpty()) {
    Card(
      shape = RoundedCornerShape(18.dp),
      colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
    ) {
      Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (goalDominates) {
          Text(stringResource(R.string.progress_description), style = MaterialTheme.typography.labelLarge)
        } else {
          TextButton(
            onClick = { goalExpanded = !goalExpanded },
            contentPadding = PaddingValues(0.dp),
            modifier = Modifier.fillMaxWidth(),
          ) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
              Text(stringResource(R.string.progress_description), style = MaterialTheme.typography.labelLarge)
              Text(if (goalExpanded) "−" else "+", color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
          }
        }
        if (goalDominates || goalExpanded) {
          if (primaryText.isNotEmpty()) {
            MarkdownContent(primaryText, modifier = Modifier.fillMaxWidth().testTag("progress-task-body"))
          }
          if (task.expectedOutputs.isNotEmpty()) {
            Text(stringResource(R.string.task_chat_outputs), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            MarkdownContent(
              task.expectedOutputs.joinToString("\n") { "- $it" },
              modifier = Modifier.fillMaxWidth(),
            )
          }
        }
      }
    }
  }

  Card(
    shape = RoundedCornerShape(18.dp),
    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
  ) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      TextButton(
        onClick = { detailsExpanded = !detailsExpanded },
        contentPadding = PaddingValues(0.dp),
        modifier = Modifier.fillMaxWidth(),
      ) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
          Text(stringResource(R.string.progress_details), style = MaterialTheme.typography.labelLarge)
          Text(if (detailsExpanded) "−" else "+", color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
      }
      if (detailsExpanded) {
        extraBody?.let { MarkdownContent(it, modifier = Modifier.fillMaxWidth()) }
        projectName?.let { Text(stringResource(R.string.progress_task_project, it), style = MaterialTheme.typography.bodySmall) }
        task.priority?.let { Text(stringResource(R.string.progress_task_priority, taskPriorityLabel(it)), style = MaterialTheme.typography.bodySmall) }
        task.dueAt?.let {
          Text(
            stringResource(R.string.progress_due_date_value, DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(it))),
            style = MaterialTheme.typography.bodySmall,
          )
        }
        Text(
          stringResource(R.string.progress_task_updated, DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(task.updatedAt))),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
    }
  }
}

@Composable
private fun TaskDeliverableRow(item: TaskDeliverableItem, onOpenUrl: (String) -> Unit) {
  val externalUri = item.uri?.takeIf {
    it.startsWith("http://", ignoreCase = true) || it.startsWith("https://", ignoreCase = true)
  }
  val isExternal = externalUri != null
  Surface(
    shape = RoundedCornerShape(14.dp),
    color = MaterialTheme.colorScheme.surfaceContainerHigh,
    onClick = { externalUri?.let(onOpenUrl) },
    enabled = isExternal,
  ) {
    Row(
      Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
      horizontalArrangement = Arrangement.spacedBy(10.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Surface(
        shape = RoundedCornerShape(10.dp),
        color = MaterialTheme.colorScheme.primaryContainer,
        modifier = Modifier.size(32.dp),
      ) {
        Box(contentAlignment = Alignment.Center) {
          Icon(
            painterResource(if (isExternal) R.drawable.action_link else R.drawable.material_description),
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onPrimaryContainer,
            modifier = Modifier.size(16.dp),
          )
        }
      }
      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
          item.title,
          style = MaterialTheme.typography.bodyMedium,
          fontWeight = FontWeight.Medium,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
        if (!item.uri.isNullOrBlank() && item.uri != item.title) {
          Text(
            item.uri,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
      if (isExternal) {
        Icon(
          painterResource(R.drawable.action_chevron_right),
          contentDescription = null,
          tint = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.size(16.dp),
        )
      }
    }
  }
}

@Composable
private fun TaskEvidenceCard(item: TaskEvidenceItem, onOpenUrl: (String) -> Unit) {
  val verified = item.strength == "verified"
  val externalUri = item.uri?.takeIf {
    it.startsWith("http://", ignoreCase = true) || it.startsWith("https://", ignoreCase = true)
  }
  val isExternal = externalUri != null
  val iconRes = when (item.kind) {
    "artifact" -> R.drawable.material_description
    "test" -> R.drawable.action_check_circle
    "source" -> R.drawable.action_link
    else -> R.drawable.action_lightbulb
  }
  Surface(
    shape = RoundedCornerShape(14.dp),
    color = MaterialTheme.colorScheme.surfaceContainerHigh,
  ) {
    Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
      Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Icon(
          painterResource(iconRes),
          contentDescription = null,
          tint = if (verified) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.size(16.dp),
        )
        val titleText = item.title.ifBlank { item.uri.orEmpty() }
        if (externalUri != null) {
          TextButton(
            onClick = { onOpenUrl(externalUri) },
            contentPadding = PaddingValues(0.dp),
            modifier = Modifier.weight(1f),
          ) {
            Text(
              titleText,
              style = MaterialTheme.typography.bodyMedium,
              fontWeight = FontWeight.Medium,
              maxLines = 2,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.fillMaxWidth(),
            )
          }
        } else {
          Text(
            titleText,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.Medium,
            modifier = Modifier.weight(1f),
          )
        }
        Surface(
          shape = CircleShape,
          color = if (verified) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainer,
        ) {
          Text(
            stringResource(if (verified) R.string.progress_evidence_verified else R.string.progress_evidence_observed),
            style = MaterialTheme.typography.labelSmall,
            color = if (verified) MaterialTheme.colorScheme.onPrimaryContainer else MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
          )
        }
      }
      if (item.summary.isNotBlank()) {
        MarkdownContent(item.summary, modifier = Modifier.fillMaxWidth())
      }
      if (!isExternal && !item.uri.isNullOrBlank() && item.uri != item.title) {
        Text(
          item.uri,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
  }
}

@Composable
internal fun TaskActionDock(
  task: ProgressTask,
  busy: Boolean,
  chatBusy: Boolean = false,
  onCommand: (String) -> Unit,
  onOpenStatus: (() -> Unit)?,
  onEdit: () -> Unit,
  onOpenTaskChat: ((String) -> Unit)? = null,
  statusTag: String,
  editTag: String,
  chatTag: String? = null,
  floating: Boolean = false,
  onConfirmAction: ((String) -> Unit)? = null,
) {
  val canResume = task.canResume
  val canReopen = "reopen" in task.allowedCommands
  val canComplete = "complete" in task.allowedCommands
  val canCancel = "cancel" in task.allowedCommands
  val hasStatusSheet = onOpenStatus != null

  val primaryKind = when {
    canResume -> "resume"
    onOpenTaskChat != null -> "chat"
    hasStatusSheet -> "status"
    canReopen -> "reopen"
    canComplete -> "complete"
    else -> "edit"
  }

  val primaryLabel = when (primaryKind) {
    "resume" -> stringResource(R.string.task_resume)
    "chat" -> stringResource(R.string.progress_task_chat_short)
    "status" -> stringResource(R.string.progress_adjust_status)
    "reopen" -> stringResource(R.string.task_reopen)
    "complete" -> stringResource(R.string.progress_command_close)
    else -> stringResource(R.string.progress_edit_task)
  }
  val primaryIcon = when (primaryKind) {
    "resume" -> R.drawable.action_bolt
    "chat" -> R.drawable.tab_conversations
    "status" -> R.drawable.settings_sliders
    "reopen" -> R.drawable.action_refresh
    "complete" -> R.drawable.action_check_circle
    else -> R.drawable.action_new_chat
  }
  val primaryTag = when (primaryKind) {
    "resume" -> "progress-task-resume"
    "chat" -> chatTag ?: "progress-task-chat"
    "status" -> statusTag
    "reopen" -> "task-chat-reopen"
    "complete" -> "task-chat-complete"
    else -> editTag
  }
  val primaryEnabled = when (primaryKind) {
    "chat" -> !busy && !chatBusy
    "edit" -> !busy && task.version > 0
    else -> !busy
  }
  val primaryOnClick: () -> Unit = when (primaryKind) {
    "resume" -> { { onCommand("resume_task") } }
    "chat" -> { { onOpenTaskChat?.invoke(task.id) } }
    "status" -> { { onOpenStatus?.invoke() } }
    "reopen" -> { { onCommand("reopen") } }
    "complete" -> { { onConfirmAction?.invoke("complete") ?: onCommand("complete") } }
    else -> onEdit
  }

  val dockRow: @Composable () -> Unit = {
    Row(
      Modifier.fillMaxWidth().padding(horizontal = if (floating) 10.dp else 16.dp, vertical = if (floating) 10.dp else 12.dp),
      horizontalArrangement = Arrangement.spacedBy(10.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Button(
        onClick = primaryOnClick,
        enabled = primaryEnabled,
        shape = CircleShape,
        contentPadding = PaddingValues(horizontal = 18.dp, vertical = 0.dp),
        modifier = Modifier.weight(1f).height(48.dp).testTag(primaryTag),
      ) {
        Icon(
          painterResource(primaryIcon),
          contentDescription = null,
          modifier = Modifier.size(18.dp),
        )
        Spacer(Modifier.width(8.dp))
        Text(
          primaryLabel,
          style = MaterialTheme.typography.labelLarge,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }

      if (onOpenTaskChat != null && primaryKind != "chat" && chatTag != null) {
        TaskDockIconButton(
          iconRes = R.drawable.tab_conversations,
          label = stringResource(R.string.progress_task_chat_short),
          enabled = !busy && !chatBusy,
          emphasized = true,
          tag = chatTag,
          onClick = { onOpenTaskChat(task.id) },
        )
      }

      if (primaryKind != "edit") {
        TaskDockIconButton(
          iconRes = R.drawable.action_new_chat,
          label = stringResource(R.string.progress_edit_task),
          enabled = !busy && task.version > 0,
          emphasized = false,
          tag = editTag,
          onClick = onEdit,
        )
      }

      if (onOpenStatus != null && primaryKind != "status") {
        TaskDockIconButton(
          iconRes = R.drawable.settings_sliders,
          label = stringResource(R.string.progress_adjust_status),
          enabled = !busy,
          emphasized = false,
          tag = statusTag,
          onClick = onOpenStatus,
        )
      }

      if (!hasStatusSheet && canReopen && primaryKind != "reopen") {
        TaskDockIconButton(
          iconRes = R.drawable.action_refresh,
          label = stringResource(R.string.task_reopen),
          enabled = !busy,
          emphasized = false,
          tag = "task-chat-reopen",
          onClick = { onCommand("reopen") },
        )
      }

      if (!hasStatusSheet && canCancel) {
        TaskDockIconButton(
          iconRes = R.drawable.action_close,
          label = stringResource(R.string.progress_cancel_task),
          enabled = !busy,
          emphasized = false,
          destructive = true,
          tag = "task-chat-cancel",
          onClick = { onConfirmAction?.invoke("cancel_task") ?: onCommand("cancel_task") },
        )
      }
    }
  }

  if (floating) {
    Surface(
      shape = RoundedCornerShape(32.dp),
      color = MaterialTheme.colorScheme.surfaceContainer,
      modifier = Modifier.fillMaxWidth().padding(top = 10.dp, bottom = 10.dp),
    ) {
      dockRow()
    }
  } else {
    Surface(
      color = MaterialTheme.colorScheme.surfaceContainerLow,
      modifier = Modifier.fillMaxWidth(),
    ) {
      Column(Modifier.fillMaxWidth()) {
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.45f))
        dockRow()
      }
    }
  }
}

@Composable
private fun TaskDockIconButton(
  iconRes: Int,
  label: String,
  enabled: Boolean,
  emphasized: Boolean,
  tag: String,
  destructive: Boolean = false,
  onClick: () -> Unit,
) {
  val container = when {
    destructive -> MaterialTheme.colorScheme.errorContainer
    emphasized -> MaterialTheme.colorScheme.primaryContainer
    else -> MaterialTheme.colorScheme.surfaceContainerHigh
  }
  val contentTint = when {
    destructive -> MaterialTheme.colorScheme.onErrorContainer
    emphasized -> MaterialTheme.colorScheme.onPrimaryContainer
    else -> MaterialTheme.colorScheme.onSurface
  }
  Surface(
    onClick = onClick,
    enabled = enabled,
    shape = CircleShape,
    color = container,
    modifier = Modifier.size(48.dp).semantics { contentDescription = label }.testTag(tag),
  ) {
    Box(contentAlignment = Alignment.Center) {
      Icon(
        painterResource(iconRes),
        contentDescription = null,
        tint = if (enabled) contentTint else contentTint.copy(alpha = 0.38f),
        modifier = Modifier.size(20.dp),
      )
    }
  }
}

@OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
@Composable
internal fun ProgressTaskDetail(task: ProgressTask, busy: Boolean, commandError: Boolean,
  taskChatBusy: Boolean, taskChatError: Boolean,
  onCommand: (String) -> Unit, onStart: (String) -> Unit,
  onOpenTaskChat: (String) -> Unit, agents: List<ai.xopc.mobile.gateway.ConversationAgent>,
  agentsLoading: Boolean, agentsError: Boolean,
  onRefresh: () -> Unit, statusOnly: Boolean = false,
  onStatusDismiss: () -> Unit = {}, projects: List<ProgressProject> = emptyList(),
  externalActions: @Composable () -> Unit = {},
  onEdit: () -> Unit) {
  var confirmAction by rememberSaveable(task.id) { mutableStateOf<String?>(null) }
  var statusOpen by rememberSaveable(task.id) { mutableStateOf(statusOnly) }
  var agentId by rememberSaveable(task.id) { mutableStateOf("") }
  var confirmStart by rememberSaveable(task.id) { mutableStateOf(false) }
  if (!statusOnly) Column(Modifier.fillMaxSize().testTag("progress-task-detail")) {
  if (commandError || taskChatError) {
    Text(stringResource(if (commandError) R.string.progress_command_error else R.string.progress_task_chat_error),
      color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag(if (commandError) "progress-command-error" else "progress-task-chat-error"))
    OutlinedButton(onClick = onRefresh, enabled = !busy) { Text(stringResource(R.string.progress_refresh)) }
  }
  Column(modifier = Modifier.weight(1f).verticalScroll(rememberScrollState()),
    verticalArrangement = Arrangement.spacedBy(12.dp)) {
    TaskOverviewBody(task = task, busy = busy, onCommand = onCommand, projects = projects, onOpenStatus = { statusOpen = true },
      externalActions = externalActions)
    Spacer(Modifier.height(4.dp))
  }
  TaskActionDock(
    task = task,
    busy = busy,
    chatBusy = taskChatBusy,
    onCommand = onCommand,
    onOpenStatus = { statusOpen = true },
    onEdit = onEdit,
    onOpenTaskChat = onOpenTaskChat,
    statusTag = "progress-task-status",
    editTag = "progress-task-edit",
    chatTag = "progress-task-chat",
    floating = true,
  )
  }
  if (statusOpen) XopcBottomSheet(XopcSheetPreset.Medium,
    onDismissRequest = { if (!busy) { statusOpen = false; onStatusDismiss() } }) {
    Column(Modifier.fillMaxWidth().heightIn(max = 560.dp).verticalScroll(rememberScrollState()).padding(20.dp),
      verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Text(stringResource(R.string.progress_adjust_status), style = MaterialTheme.typography.titleLarge)
      Text(taskPresentationLabel(task.displayStatus), color = MaterialTheme.colorScheme.onSurfaceVariant)
      if (statusOnly) {
        task.presentationReason?.let { Text(it, color = MaterialTheme.colorScheme.onSurfaceVariant) }
      }
      if (commandError) {
        Text(stringResource(R.string.progress_command_error), color = MaterialTheme.colorScheme.error)
        OutlinedButton(onClick = onRefresh, enabled = !busy) { Text(stringResource(R.string.progress_refresh)) }
      }
      if ("start" in task.allowedCommands) {
        if (agentsLoading) BrandLoadingIndicator()
        if (agentsError || !agentsLoading && agents.isEmpty()) {
          Text(stringResource(R.string.progress_agents_unavailable), color = MaterialTheme.colorScheme.onSurfaceVariant)
          OutlinedButton(onClick = onRefresh, enabled = !busy && !agentsLoading) { Text(stringResource(R.string.progress_refresh)) }
        }
        TaskChoiceField(stringResource(R.string.progress_agent_id),
          agents.firstOrNull { it.id == agentId }?.name ?: stringResource(R.string.progress_choose_agent),
          agents.map { it.id to it.name }, !busy && !agentsLoading, "progress-start-agent") { agentId = it }
        Button(onClick = { confirmStart = true }, enabled = !busy && agents.any { it.id == agentId },
          modifier = Modifier.fillMaxWidth().testTag("progress-command-start")) {
          Text(stringResource(R.string.progress_command_start))
        }
      }
      if (task.canResume) {
        Button(onClick = { onCommand("resume_task") }, enabled = !busy,
          modifier = Modifier.fillMaxWidth().testTag("progress-command-resume")) {
          Text(stringResource(R.string.task_resume))
        }
      } else if (!task.isClosed && "add_wait" in task.allowedCommands) {
        OutlinedButton(onClick = { onCommand("pause_task") }, enabled = !busy,
          modifier = Modifier.fillMaxWidth().testTag("progress-command-pause")) {
          Text(stringResource(R.string.task_pause))
        }
      }
      if (task.activeRunId != null && task.activeRunVersion > 0) {
        OutlinedButton(onClick = { confirmAction = "stop_run" }, enabled = !busy,
          modifier = Modifier.fillMaxWidth().testTag("progress-command-stop-run")) {
          Text(stringResource(R.string.task_stop_run), color = MaterialTheme.colorScheme.error)
        }
      }
      if ("complete" in task.allowedCommands) {
        OutlinedButton(onClick = { confirmAction = "complete" }, enabled = !busy,
          modifier = Modifier.fillMaxWidth().testTag("progress-command-complete")) {
          Text(stringResource(R.string.progress_command_close))
        }
      }
      if ("reopen" in task.allowedCommands) {
        OutlinedButton(onClick = { onCommand("reopen") }, enabled = !busy,
          modifier = Modifier.fillMaxWidth().testTag("progress-command-reopen")) {
          Text(stringResource(R.string.task_reopen))
        }
      }
      if ("cancel" in task.allowedCommands) {
        TextButton(onClick = { confirmAction = "cancel_task" }, enabled = !busy,
          modifier = Modifier.fillMaxWidth().testTag("progress-command-cancel")) {
          Text(stringResource(R.string.progress_cancel_task), color = MaterialTheme.colorScheme.error)
        }
      }
    }
  }
  confirmAction?.let { action ->
    XopcConfirmDialog(
      onDismiss = { confirmAction = null },
      onConfirm = { confirmAction = null; onCommand(action) },
      title = stringResource(when (action) {
        "cancel_task" -> R.string.progress_cancel_task
        "stop_run" -> R.string.task_stop_run
        else -> R.string.progress_command_close
      }),
      message = stringResource(when (action) {
        "cancel_task" -> R.string.progress_cancel_task_help
        "stop_run" -> R.string.task_stop_run_help
        else -> R.string.progress_command_confirm
      }),
      confirmLabel = stringResource(R.string.progress_confirm),
      destructive = action == "cancel_task" || action == "stop_run",
      confirmTag = "progress-command-confirm",
    )
  }
  if (confirmStart && "start" in task.allowedCommands && !busy) XopcConfirmDialog(
    onDismiss = { confirmStart = false },
    onConfirm = {
      confirmStart = false
      val selected = agentId.trim()
      if (selected.isNotEmpty() && selected.length <= 128) onStart(selected)
    },
    title = stringResource(R.string.progress_command_start),
    message = stringResource(R.string.progress_start_confirm, agentId.trim()),
    confirmLabel = stringResource(R.string.progress_confirm),
    confirmTag = "progress-start-confirm",
  )
}

@Composable
internal fun ProgressTaskEditor(title: String, onTitleChange: (String) -> Unit,
  body: String, onBodyChange: (String) -> Unit,
  projectId: String, onProjectChange: (String) -> Unit,
  priority: String, onPriorityChange: (String) -> Unit, dueAt: Long?, onDueAtChange: (Long?) -> Unit,
  projects: List<ProgressProject>, projectsLoading: Boolean, projectsError: Boolean, onLoadProjects: () -> Unit,
  dirty: Boolean, busy: Boolean, error: Boolean, creating: Boolean = false, requiresProject: Boolean = false,
  onSave: () -> Unit) {
  val prefix = if (creating) "progress-create" else "progress-edit"
  val valid = title.trim().isNotEmpty() && title.trim().length <= 500 && body.length <= 50_000 &&
    projectId.trim().length <= 512 && (!requiresProject || projectId.isNotBlank())
  val headerTopPadding = LocalFloatingHeaderTopPadding.current
  Column(modifier = Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(top = headerTopPadding, bottom = 16.dp).testTag(if (creating) "progress-task-create" else "progress-task-editor"),
    verticalArrangement = Arrangement.spacedBy(12.dp)) {
    OutlinedTextField(value = title, onValueChange = onTitleChange,
      modifier = Modifier.fillMaxWidth().testTag("$prefix-title"),
      label = { Text(stringResource(R.string.progress_task_name)) }, singleLine = true,
      enabled = !busy)
    OutlinedTextField(value = body, onValueChange = onBodyChange,
      modifier = Modifier.fillMaxWidth().testTag("$prefix-body"),
      label = { Text(stringResource(R.string.progress_description)) }, minLines = 6,
      enabled = !busy)
    TaskChoiceField(stringResource(R.string.progress_task_project_label),
      projects.firstOrNull { it.id == projectId }?.name ?: projectId.ifBlank { stringResource(R.string.progress_no_project) },
      (if (requiresProject) emptyList() else listOf("" to stringResource(R.string.progress_no_project))) +
        projects.map { it.id to it.name },
      !busy, "$prefix-project", onProjectChange)
    if (projectsLoading) BrandLoadingIndicator()
    if (projectsError) OutlinedButton(onClick = onLoadProjects, enabled = !busy) { Text(stringResource(R.string.progress_refresh)) }
    TaskChoiceField(stringResource(R.string.progress_priority_label), taskPriorityLabel(priority),
      listOf("low", "normal", "high", "critical").map { it to taskPriorityLabel(it) }, !busy,
      "$prefix-priority", onPriorityChange)
    val context = androidx.compose.ui.platform.LocalContext.current
    OutlinedButton(onClick = {
      val date = java.util.Calendar.getInstance().apply { timeInMillis = dueAt ?: System.currentTimeMillis() }
      android.app.DatePickerDialog(context, { _, year, month, day ->
        val chosen = java.util.Calendar.getInstance().apply {
          set(year, month, day, 23, 59, 59); set(java.util.Calendar.MILLISECOND, 999)
        }
        onDueAtChange(chosen.timeInMillis)
      }, date.get(java.util.Calendar.YEAR), date.get(java.util.Calendar.MONTH), date.get(java.util.Calendar.DAY_OF_MONTH)).show()
    }, enabled = !busy, modifier = Modifier.fillMaxWidth().testTag("$prefix-due-date")) {
      Text(dueAt?.let { DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(it)) }
        ?: stringResource(R.string.progress_no_due_date))
    }
    if (dueAt != null) TextButton(onClick = { onDueAtChange(null) }, enabled = !busy) {
      Text(stringResource(R.string.progress_clear_due_date))
    }
    if (error) Text(stringResource(if (creating) R.string.progress_create_error else R.string.progress_edit_error), color = MaterialTheme.colorScheme.error,
      modifier = Modifier.testTag("$prefix-error"))
    Button(onClick = onSave, enabled = valid && dirty && !busy,
      modifier = Modifier.fillMaxWidth().testTag("$prefix-save")) {
      Text(stringResource(R.string.progress_save))
    }
    if (busy) BrandLoadingIndicator(modifier = Modifier.fillMaxWidth().testTag("$prefix-busy"))
  }
}

@Composable
private fun projectStatusLabel(status: String): String {
  val label = when (status) {
    "active" -> R.string.progress_project_status_active
    "planned" -> R.string.progress_project_status_planned
    "paused" -> R.string.progress_project_status_paused
    "completed" -> R.string.progress_project_status_completed
    "cancelled" -> R.string.progress_project_status_cancelled
    "archived" -> R.string.progress_project_status_archived
    else -> return status
  }
  return stringResource(label)
}

@Composable
private fun ProgressSectionTitle(label: Int) {
  Text(stringResource(label), style = MaterialTheme.typography.titleSmall,
    fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = 8.dp))
}


@Composable
private fun TaskChoiceField(label: String, selected: String, options: List<Pair<String, String>>,
  enabled: Boolean, tag: String, onChoose: (String) -> Unit) {
  var expanded by remember { mutableStateOf(false) }
  Column {
    Text(label, style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
    Box {
      OutlinedButton(onClick = { expanded = true }, enabled = enabled,
        modifier = Modifier.fillMaxWidth().testTag(tag)) { Text(selected) }
      XopcDropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
        options.forEach { (id, name) ->
          androidx.compose.material3.DropdownMenuItem(text = { Text(name) },
            onClick = { expanded = false; onChoose(id) })
        }
      }
    }
  }
}
