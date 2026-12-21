package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.DesktopChatTarget
import ai.xopc.mobile.gateway.loadDesktopChatTarget
import ai.xopc.mobile.gateway.loadDeviceConnections
import ai.xopc.mobile.gateway.setDeviceCapability
import org.json.JSONObject

import ai.xopc.mobile.gateway.ComposerPaletteItem
import ai.xopc.mobile.gateway.composerPaletteAsync
import ai.xopc.mobile.gateway.ProgressTaskEdit

import ai.xopc.mobile.theme.LanguagePreference
import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.GatewayProbe
import ai.xopc.mobile.gateway.GatewaySession
import ai.xopc.mobile.gateway.GeneratedMediaAccess
import ai.xopc.mobile.gateway.MobileCacheManager
import ai.xopc.mobile.gateway.SpaceBundleCache
import ai.xopc.mobile.gateway.GatewayHttpException
import ai.xopc.mobile.gateway.VoiceCallConnection
import ai.xopc.mobile.gateway.voiceConversationRequest
import ai.xopc.mobile.gateway.ChatScheduleMutationInput
import ai.xopc.mobile.gateway.ChatScheduleRepository
import ai.xopc.mobile.gateway.ChatScheduleState
import ai.xopc.mobile.gateway.ChatScheduleTriggerResult
import ai.xopc.mobile.gateway.ClarificationRepository
import ai.xopc.mobile.gateway.ClarificationRequest
import ai.xopc.mobile.gateway.ClarificationCommand
import ai.xopc.mobile.gateway.SecretRequestSubmitException
import ai.xopc.mobile.gateway.SecretRequestView
import ai.xopc.mobile.gateway.SecretSubmission
import ai.xopc.mobile.gateway.SessionApprovalGrant
import ai.xopc.mobile.gateway.ConversationRepository
import ai.xopc.mobile.gateway.NextTurnSuggestion
import ai.xopc.mobile.gateway.ConversationSummary
import ai.xopc.mobile.gateway.ConversationUnreadItem
import ai.xopc.mobile.gateway.ConversationUnreadSummary
import ai.xopc.mobile.gateway.ConversationTaskGroup
import ai.xopc.mobile.gateway.ConversationSharePreview
import ai.xopc.mobile.gateway.ConversationShare
import ai.xopc.mobile.gateway.ConversationContextRef
import ai.xopc.mobile.gateway.ChatAttachment
import ai.xopc.mobile.gateway.CameraCaptureStore
import ai.xopc.mobile.gateway.LocalConversationDraft
import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.ChatA2uiSurface
import ai.xopc.mobile.gateway.ChatMcpAppSurface
import ai.xopc.mobile.gateway.mergeChatA2uiSurfaces
import ai.xopc.mobile.gateway.mergeChatMcpAppSurfaces
import ai.xopc.mobile.gateway.mergeChatPreviewSurfaces
import ai.xopc.mobile.gateway.ConversationMedia
import ai.xopc.mobile.gateway.ChatOutbox
import ai.xopc.mobile.gateway.QueuedChatInput
import ai.xopc.mobile.gateway.PendingInput
import ai.xopc.mobile.gateway.ConversationModel
import ai.xopc.mobile.gateway.ModelSelection
import ai.xopc.mobile.gateway.NewSessionPreferences
import ai.xopc.mobile.gateway.NewSessionProjectIntent
import ai.xopc.mobile.gateway.ChatProjectScope
import ai.xopc.mobile.gateway.ConversationAgent
import ai.xopc.mobile.gateway.ConversationContext
import ai.xopc.mobile.gateway.SessionHandoffFromMeta
import ai.xopc.mobile.gateway.SessionHandoffLinkMeta
import ai.xopc.mobile.gateway.ContextEnvironmentOptions
import ai.xopc.mobile.gateway.ContextDirectoryPage
import ai.xopc.mobile.gateway.ConnectionWaitRepository
import ai.xopc.mobile.gateway.ConnectionWaitSnapshot
import ai.xopc.mobile.gateway.TaskWelcomeInfo
import ai.xopc.mobile.gateway.ProjectWelcomeInfo
import ai.xopc.mobile.gateway.ProgressRepository
import ai.xopc.mobile.gateway.ProgressTask
import ai.xopc.mobile.gateway.ConversationHistoryScope
import ai.xopc.mobile.gateway.ProgressProject
import ai.xopc.mobile.gateway.ProgressProjectSession
import ai.xopc.mobile.gateway.AutomationRepository
import ai.xopc.mobile.gateway.AutomationSummary
import ai.xopc.mobile.gateway.AutomationRunSummary
import ai.xopc.mobile.gateway.AutomationRunEvent
import ai.xopc.mobile.gateway.NoteRepository
import ai.xopc.mobile.gateway.FileRepository
import ai.xopc.mobile.gateway.ManagedFile
import ai.xopc.mobile.gateway.ManagedFileSpace
import ai.xopc.mobile.gateway.NoteSummary
import ai.xopc.mobile.gateway.NoteDetail
import ai.xopc.mobile.gateway.NoteSyncResult
import ai.xopc.mobile.gateway.NoteMetadataPatch
import ai.xopc.mobile.gateway.NoteHistoryEntry
import ai.xopc.mobile.gateway.NoteSnapshot
import ai.xopc.mobile.gateway.NoteShare
import ai.xopc.mobile.gateway.NoteAiPreview
import ai.xopc.mobile.gateway.NoteDraft
import ai.xopc.mobile.gateway.NoteDraftStore
import ai.xopc.mobile.gateway.ShareRepository
import ai.xopc.mobile.gateway.ShareItem
import ai.xopc.mobile.gateway.MemoryRepository
import ai.xopc.mobile.gateway.AssistantRepository
import ai.xopc.mobile.gateway.AssistantRecord
import ai.xopc.mobile.gateway.AssistantVoiceChoices
import ai.xopc.mobile.gateway.AssistantVoicePreference
import ai.xopc.mobile.gateway.BackoffPolicy
import ai.xopc.mobile.gateway.BlockedReason
import ai.xopc.mobile.gateway.NetworkStatus
import ai.xopc.mobile.gateway.RealtimeClient
import ai.xopc.mobile.gateway.SubscriptionSyncState
import ai.xopc.mobile.gateway.TopicSubscriptionState
import ai.xopc.mobile.gateway.TransportPhase
import ai.xopc.mobile.gateway.WakeupReason
import ai.xopc.mobile.gateway.NetworkEnvironment
import ai.xopc.mobile.gateway.classifyNetworkEnvironment
import ai.xopc.mobile.gateway.defaultNetworkChanges
import ai.xopc.mobile.gateway.RealtimeKeepAliveController
import ai.xopc.mobile.gateway.RunStreamEvent
import android.app.Application
import android.net.ConnectivityManager
import android.net.Uri
import android.provider.OpenableColumns
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Log
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import java.util.UUID
import java.io.IOException

fun GatewayViewModel.changeProgressTaskSearch(text: String) {
  mutableState.update { it.copy(progress = it.progress.copy(taskSearchText = text.take(4096))) }
}

fun GatewayViewModel.submitProgressTaskSearch() {
  val query = mutableState.value.progress.taskSearchText.trim()
  mutableState.update { state ->
    val progress = state.progress
    state.copy(progress = progress.copy(taskSearch = query,
      tasks = if (query == progress.taskSearch) progress.tasks else emptyList(),
      taskTotal = if (query == progress.taskSearch) progress.taskTotal else 0))
  }
  refreshProgressTasks()
}

fun GatewayViewModel.refreshProgressTasks() {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  progressJob?.cancel()
  progressMoreJob?.cancel()
  val revision = ++progressRevision
  val query = mutableState.value.progress.taskSearch
  mutableState.update { state ->
    val previous = state.progress.takeIf { it.gatewayId == gatewayId } ?: ProgressUiState(gatewayId = gatewayId)
    state.copy(progress = previous.copy(loading = true, loadingMore = false,
      tasksError = false, moreError = false))
  }
  progressJob = viewModelScope.launch {
    try {
      val page = runInterruptible(Dispatchers.IO) { progressRepository.tasks(search = query) }
      if (revision == progressRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(tasks = page.items, taskTotal = page.total))
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (revision == progressRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(tasksError = true))
      }
    }
    if (revision == progressRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
      it.copy(progress = it.progress.copy(loading = false))
    }
  }
}

fun GatewayViewModel.loadMoreProgressTasks() {
  val current = mutableState.value
  val gatewayId = current.profile?.gatewayId ?: return
  val progress = current.progress
  if (progress.gatewayId != gatewayId || progress.loading || progress.loadingMore || progress.tasksError ||
    progress.tasks.size >= progress.taskTotal) return
  val revision = progressRevision
  val offset = progress.tasks.size
  mutableState.update { it.copy(progress = it.progress.copy(loadingMore = true, moreError = false)) }
  progressMoreJob = viewModelScope.launch {
    try {
      val page = runInterruptible(Dispatchers.IO) { progressRepository.tasks(offset = offset, search = progress.taskSearch) }
      if (revision == progressRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update { state ->
        val seen = state.progress.tasks.mapTo(mutableSetOf()) { it.id }
        val newTasks = page.items.filter { seen.add(it.id) }
        state.copy(progress = state.progress.copy(tasks = state.progress.tasks + newTasks,
          taskTotal = if (newTasks.isEmpty()) state.progress.tasks.size else page.total, loadingMore = false))
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (revision == progressRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(loadingMore = false, moreError = true))
      }
    }
  }
}

fun GatewayViewModel.openProgressTask(id: String) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  if (!id.matches(Regex("[A-Za-z0-9_-]{1,128}"))) return
  progressDetailJob?.cancel()
  val revision = ++progressDetailRevision
  mutableState.update { state ->
    val current = state.progress.takeIf { it.gatewayId == gatewayId } ?: ProgressUiState(gatewayId = gatewayId)
    state.copy(progress = current.copy(detailTaskId = id, detailTask = current.detailTask.takeIf { current.detailTaskId == id },
      detailLoading = true, detailError = false, commandError = false, editError = false))
  }
  progressDetailJob = viewModelScope.launch {
    try {
      val task = runInterruptible(Dispatchers.IO) { progressRepository.task(id) }
      if (revision == progressDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) {
        mutableState.update { it.copy(progress = it.progress.copy(detailTask = task, detailLoading = false)) }
        if ("start" in task.allowedCommands) loadProgressAgents()
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (revision == progressDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(detailLoading = false, detailError = true))
      }
    }
  }
}

internal fun GatewayViewModel.loadProgressAgents() {
  val current = mutableState.value
  val gatewayId = current.profile?.gatewayId ?: return
  if (current.progress.gatewayId != gatewayId || current.progress.agentsLoading) return
  mutableState.update { it.copy(progress = it.progress.copy(agentsLoading = true, agentsError = false)) }
  viewModelScope.launch {
    try {
      val catalog = runInterruptible(Dispatchers.IO) { conversations.agents() }
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(agents = catalog.agents, agentsLoading = false))
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(agentsLoading = false, agentsError = true))
      }
    }
  }
}

suspend fun GatewayViewModel.resolveTaskConversation(taskId: String): String {
  val profile = checkNotNull(mutableState.value.profile)
  val id = runInterruptible(Dispatchers.IO) { conversations.ensureTaskConversation(taskId) }
  val active = mutableState.value.profile
  check(active?.gatewayId == profile.gatewayId && active.deviceId == profile.deviceId) { "GATEWAY_CHANGED" }
  loadConversations()
  return id
}

fun GatewayViewModel.commandProgressTask(action: String) = runProgressTaskCommand(action, "")

fun GatewayViewModel.startProgressTask(agentId: String) = runProgressTaskCommand("start", agentId)

fun GatewayViewModel.loadProgressProjects() {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  projectsJob?.cancel()
  val revision = ++projectsRevision
  mutableState.update { it.copy(progress = it.progress.copy(projectsLoading = true, projectsError = false)) }
  projectsJob = viewModelScope.launch {
    try {
      val items = runInterruptible(Dispatchers.IO) { progressRepository.projects() }
      if (revision == projectsRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(projects = items, projectsLoading = false))
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (revision == projectsRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(projectsLoading = false, projectsError = true))
      }
    }
  }
}

fun GatewayViewModel.openProgressProject(id: String) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  if (!id.matches(Regex("[A-Za-z0-9_-]{1,128}"))) return
  projectDetailJob?.cancel()
  val revision = ++projectDetailRevision
  mutableState.update { state ->
    val progress = state.progress
    val sameProject = progress.project?.id == id
    state.copy(progress = progress.copy(projectId = id, project = progress.project.takeIf { sameProject },
      projectTasks = if (sameProject) progress.projectTasks else emptyList(),
      projectSessions = if (sameProject) progress.projectSessions else emptyList(),
      projectNotes = if (sameProject) progress.projectNotes else emptyList(),
      projectAutomations = if (sameProject) progress.projectAutomations else emptyList(),
      projectTasksLoading = true, projectTasksError = false, projectSessionsLoading = true,
      projectSessionsError = false, projectNotesLoading = true, projectNotesError = false,
      projectAutomationsLoading = true, projectAutomationsError = false, projectLoading = !sameProject,
      projectError = false))
  }
  projectDetailJob = viewModelScope.launch {
    try {
      val project = runInterruptible(Dispatchers.IO) { progressRepository.project(id) }
      if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(project = project, projectLoading = false))
      }
      val local = runInterruptible(Dispatchers.IO) {
        conversations.projectDrafts(id).map { draft ->
          ProgressProjectSession(draft.conversationId, "", 0, isLocalDraft = true)
        }
      }
      if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(projectSessions = local))
      }
      kotlinx.coroutines.supervisorScope {
        launch {
          try {
            val tasks = runInterruptible(Dispatchers.IO) { progressRepository.projectTasks(id) }
            if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
              it.copy(progress = it.progress.copy(projectTasks = tasks.items, projectTasksLoading = false))
            }
          } catch (error: CancellationException) { throw error }
          catch (_: Exception) {
            if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
              it.copy(progress = it.progress.copy(projectTasksLoading = false, projectTasksError = true))
            }
          }
        }
        launch {
          try {
            val sessions = runInterruptible(Dispatchers.IO) {
              local + progressRepository.projectSessions(id).filterNot { row -> local.any { it.id == row.id } }
            }
            if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
              it.copy(progress = it.progress.copy(projectSessions = sessions, projectSessionsLoading = false))
            }
          } catch (error: CancellationException) { throw error }
          catch (_: Exception) {
            if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
              it.copy(progress = it.progress.copy(projectSessionsLoading = false, projectSessionsError = true))
            }
          }
        }
        launch {
          try {
            val notes = runInterruptible(Dispatchers.IO) { noteRepository.listProject(id).items }
            if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
              it.copy(progress = it.progress.copy(projectNotes = notes, projectNotesLoading = false))
            }
          } catch (error: CancellationException) { throw error }
          catch (_: Exception) {
            if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
              it.copy(progress = it.progress.copy(projectNotesLoading = false, projectNotesError = true))
            }
          }
        }
        launch {
          try {
            val automations = runInterruptible(Dispatchers.IO) { automationRepository.listProject(id) }
            if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
              it.copy(progress = it.progress.copy(projectAutomations = automations,
                projectAutomationsLoading = false))
            }
          } catch (error: CancellationException) { throw error }
          catch (_: Exception) {
            if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
              it.copy(progress = it.progress.copy(projectAutomationsLoading = false,
                projectAutomationsError = true))
            }
          }
        }
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(projectLoading = false, projectTasksLoading = false, projectSessionsLoading = false,
          projectNotesLoading = false, projectAutomationsLoading = false, projectError = true))
      }
    }
  }
}

suspend fun GatewayViewModel.writeProgressProject(mutation: ai.xopc.mobile.gateway.ProjectMutation): ProgressProject {
  val gatewayId = mutableState.value.profile?.gatewayId ?: error("NO_GATEWAY")
  val project = runInterruptible(Dispatchers.IO) {
    session.withActiveGateway(gatewayId) { progressRepository.writeProject(mutation) }
  }
  check(mutableState.value.profile?.gatewayId == gatewayId)
  loadProgressProjects()
  return project
}

fun GatewayViewModel.createProgressTask(draft: ProgressTaskEdit) {
  val (title, body, projectId, priority, dueAt) = draft
  val current = mutableState.value
  val gatewayId = current.profile?.gatewayId ?: return
  if (current.progress.createBusy || title.trim().isEmpty()) return
  val cleanProject = projectId.trim()
  val signature = listOf(gatewayId, title.trim(), body, cleanProject, priority, dueAt?.toString().orEmpty()).joinToString("\u0000")
  if (signature != createTaskSignature) {
    createTaskSignature = signature
    createTaskKey = UUID.randomUUID().toString()
  }
  val key = createTaskKey
  mutableState.update { it.copy(progress = it.progress.copy(createBusy = true, createError = false)) }
  viewModelScope.launch {
    try {
      val created = runInterruptible(Dispatchers.IO) {
        session.withActiveGateway(gatewayId) { progressRepository.createTask(title, body, cleanProject, key, priority, dueAt) }
      }
      if (mutableState.value.profile?.gatewayId == gatewayId) {
        require(created.projectId.orEmpty() == cleanProject) { "MISMATCHED_PROGRESS_TASK_CREATE" }
        createTaskSignature = ""
        createTaskKey = ""
        mutableState.update { it.copy(progress = it.progress.copy(createBusy = false,
          createSavedRevision = it.progress.createSavedRevision + 1, createdTaskId = created.id)) }
        if (current.progress.projectId == cleanProject && cleanProject.isNotEmpty()) openProgressProject(cleanProject)
        refreshProgressTasks()
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(createBusy = false, createError = true))
      }
    }
  }
}

fun GatewayViewModel.createTaskWithChat() {
  val current = mutableState.value
  val gatewayId = current.profile?.gatewayId ?: return
  if (current.creatingConversation || current.progress.creatingTaskChat) return
  val prompt = getApplication<Application>().getString(R.string.progress_create_task_prompt)
  mutableState.update { it.copy(creatingConversation = true,
    progress = it.progress.copy(creatingTaskChat = true, createTaskChatError = false)) }
  viewModelScope.launch {
    try {
      draftWriteJob?.join()
      val draft = runInterruptible(Dispatchers.IO) {
        conversations.createDraft(current.defaultAgentId).also {
          conversations.saveComposerDraft(it.conversationId, prompt)
        }
      }
      if (mutableState.value.profile?.gatewayId == gatewayId) {
        mutableState.update { it.copy(creatingConversation = false,
          progress = it.progress.copy(creatingTaskChat = false)) }
        selectConversation(draft.conversationId)
        mutableState.update { it.copy(chatNavigationId = draft.conversationId) }
        loadConversations()
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(creatingConversation = false,
          progress = it.progress.copy(creatingTaskChat = false, createTaskChatError = true))
      }
    }
  }
}

internal fun GatewayViewModel.runProgressTaskCommand(action: String, agentId: String) {
  val current = mutableState.value
  val gatewayId = current.profile?.gatewayId ?: return
  val task = current.progress.detailTask ?: return
  if (current.progress.gatewayId != gatewayId || current.progress.detailTaskId != task.id ||
    current.progress.commandBusy ||
    (action.substringBefore(':') !in setOf("review", "signoff") &&
      (if (action == "cancel_task") "close" else action.substringBefore(':')) !in task.allowedCommands) ||
    (action == "start" && agentId.trim().isEmpty())) return
  val revision = ++progressCommandRevision
  val key = UUID.randomUUID().toString()
  mutableState.update { it.copy(progress = it.progress.copy(commandBusy = true, commandError = false)) }
  progressCommandJob = viewModelScope.launch {
    try {
      val updated = runInterruptible(Dispatchers.IO) { progressRepository.command(task, action, key, agentId) }
      if (revision == progressCommandRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update { state ->
        val progress = state.progress
        val selected = if (progress.detailTaskId == task.id) updated else progress.detailTask
        state.copy(progress = progress.copy(detailTask = selected, commandBusy = false,
          tasks = progress.tasks.map { if (it.id == updated.id) updated else it }))
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (revision == progressCommandRevision && mutableState.value.profile?.gatewayId == gatewayId) {
        if (mutableState.value.progress.detailTaskId == task.id) openProgressTask(task.id)
        mutableState.update { it.copy(progress = it.progress.copy(commandBusy = false, commandError = true)) }
      }
    }
  }
}

fun GatewayViewModel.saveProgressTask(id: String, expectedVersion: Int, edit: ProgressTaskEdit) {
  val current = mutableState.value
  val gatewayId = current.profile?.gatewayId ?: return
  val task = current.progress.detailTask
  if (current.progress.gatewayId != gatewayId || current.progress.detailTaskId != id ||
    task?.id != id || task.version != expectedVersion || current.progress.editBusy ||
    current.progress.commandBusy) {
    mutableState.update { it.copy(progress = it.progress.copy(editError = true)) }
    return
  }
  mutableState.update { it.copy(progress = it.progress.copy(editBusy = true, editError = false)) }
  progressEditJob = viewModelScope.launch {
    try {
      val updated = runInterruptible(Dispatchers.IO) { progressRepository.updateTask(task, edit.title, edit.body, edit.projectId, edit.priority, edit.dueAt) }
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update { state ->
        val progress = state.progress
        state.copy(progress = progress.copy(editBusy = false, editSavedRevision = progress.editSavedRevision + 1,
          tasks = progress.tasks.map { if (it.id == updated.id) updated else it }))
      }
      if (mutableState.value.profile?.gatewayId == gatewayId &&
        mutableState.value.progress.detailTaskId == id) openProgressTask(id)
      if (mutableState.value.profile?.gatewayId == gatewayId) refreshProgressTasks()
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(editBusy = false, editError = true))
      }
    }
  }
}

