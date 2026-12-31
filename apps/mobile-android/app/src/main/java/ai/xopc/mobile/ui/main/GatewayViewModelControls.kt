package ai.xopc.mobile.ui.main

import org.json.JSONObject


import ai.xopc.mobile.gateway.BrowserInputFormStartData
import ai.xopc.mobile.gateway.BrowserInputFormView
import ai.xopc.mobile.gateway.BrowserInputStageResponse
import ai.xopc.mobile.gateway.BrowserInputSubmitPayload
import ai.xopc.mobile.gateway.BrowserInputSubmitResponse
import ai.xopc.mobile.gateway.BrowserTakeoverView
import ai.xopc.mobile.gateway.ChatScheduleMutationInput
import ai.xopc.mobile.gateway.upsertBrowserInputForm
import ai.xopc.mobile.gateway.upsertBrowserTakeover
import ai.xopc.mobile.gateway.ChatScheduleState
import ai.xopc.mobile.gateway.ChatScheduleTriggerResult
import ai.xopc.mobile.gateway.ClarificationCommand
import ai.xopc.mobile.gateway.SecretRequestSubmitException
import ai.xopc.mobile.gateway.SecretSubmission
import ai.xopc.mobile.gateway.ConnectionWaitSnapshot
import ai.xopc.mobile.gateway.ManagedFile
import android.graphics.BitmapFactory
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.isActive
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import java.util.UUID

fun GatewayViewModel.loadContext() {
  val id = mutableState.value.selectedConversationId ?: return
  contextJob?.cancel()
  val revision = ++contextRevision
  mutableState.update { it.copy(contextLoading = true, contextError = false,
    taskWelcome = null, projectWelcome = null) }
  contextJob = viewModelScope.launch {
    try {
      val result = runInterruptible(Dispatchers.IO) {
        val loaded = conversations.context(id)
        val snapshot = mutableState.value
        if (loaded.task == null &&
          !snapshot.automationConfigurationChat &&
          snapshot.taskConversationTaskId == null &&
          id != snapshot.me.agent?.conversationId
        ) {
          conversations.rememberLastChatScope(loaded.project?.id)
          val effectiveAgent = snapshot.selectedAgentId.ifBlank { snapshot.conversationSummary(id)?.agentId.orEmpty() }
          if (effectiveAgent.isNotBlank()) conversations.rememberSelectedAgent(effectiveAgent)
        }
        loaded
      }
      if (revision == contextRevision && mutableState.value.selectedConversationId == id) {
        contextLoadConnectionError = false
        mutableState.update {
          val expectedTask = it.taskConversationTaskId
          if (expectedTask != null && result.task?.id != expectedTask) it.copy(
            contextLoading = false, contextError = true, taskScopeLoading = true)
          else it.copy(context = result, contextLoading = false, taskScopeLoading = false,
            taskConversationTaskId = result.task?.id)
        }
      }
      val taskWelcome = result.task?.let { task ->
        try { runInterruptible(Dispatchers.IO) { conversations.taskWelcome(task) } }
        catch (error: CancellationException) { throw error }
        catch (_: Exception) { null }
      }
      val projectWelcome = if (result.task == null) result.project?.let { project ->
        try { runInterruptible(Dispatchers.IO) { conversations.projectWelcome(project) } }
        catch (error: CancellationException) { throw error }
        catch (_: Exception) { null }
      } else null
      if (revision == contextRevision && mutableState.value.selectedConversationId == id) mutableState.update {
        it.copy(taskWelcome = taskWelcome, projectWelcome = projectWelcome)
      }
    } catch (error: CancellationException) {
      throw error
    } catch (error: Exception) {
      android.util.Log.w("GatewayViewModel", "Failed to load conversation context (${error.javaClass.simpleName}: ${error.message})")
      if (revision == contextRevision && mutableState.value.selectedConversationId == id) {
        contextLoadConnectionError = error.isChatConnectionError()
        mutableState.update {
          it.copy(contextLoading = false, contextError = true, taskScopeLoading = true)
        }
      }
    }
  }
}

fun GatewayViewModel.loadContextPanel(mode: String, path: String = "", query: String = "") {
  val current = mutableState.value
  val gatewayId = current.profile?.gatewayId ?: return
  val conversationId = current.selectedConversationId ?: return
  if (mode !in setOf("project", "environment", "directory", "files") ||
    path.length > 4096 || query.length > 4096) return
  contextPanelJob?.cancel()
  val revision = ++contextPanelRevision
  mutableState.update { it.copy(contextPanel = ContextPanelUiState(gatewayId, conversationId,
    mode = mode, loading = true, filePath = path, fileQuery = query)) }
  contextPanelJob = viewModelScope.launch {
    try {
      val loaded = runInterruptible(Dispatchers.IO) {
        when (mode) {
          "project" -> ContextPanelUiState(gatewayId, conversationId, mode,
            projects = progressRepository.projects().filter { it.status != "archived" })
          "environment" -> ContextPanelUiState(gatewayId, conversationId, mode,
            environment = conversations.contextEnvironmentOptions(
              requireNotNull(current.context?.project?.id)))
          "directory" -> ContextPanelUiState(gatewayId, conversationId, mode,
            directories = conversations.contextDirectories(path))
          else -> {
            conversations.materialize(conversationId, "session_resources")
            val root = org.json.JSONObject(session.request(
              "/api/files/contexts/session/${java.net.URLEncoder.encode(conversationId, "UTF-8")}"))
            val spaceId = root.getJSONObject("space").getString("id")
            ContextPanelUiState(gatewayId, conversationId, mode,
              files = fileRepository.list(spaceId, path, query), filePath = path, fileQuery = query)
          }
        }
      }
      if (revision == contextPanelRevision && mutableState.value.profile?.gatewayId == gatewayId &&
        mutableState.value.selectedConversationId == conversationId) mutableState.update {
        it.copy(contextPanel = loaded)
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (revision == contextPanelRevision && mutableState.value.profile?.gatewayId == gatewayId &&
        mutableState.value.selectedConversationId == conversationId) mutableState.update {
        it.copy(contextPanel = it.contextPanel.copy(loading = false, error = true))
      }
    }
  }
}

fun GatewayViewModel.setContextDirectory() {
  val current = mutableState.value
  val gatewayId = current.profile?.gatewayId ?: return
  val id = current.selectedConversationId ?: return
  val path = current.contextPanel.directories?.currentPath ?: return
  if (current.context?.workingDirectoryLocked == true || current.contextPanel.saving ||
    current.contextPanel.loading || path.isBlank()) return
  contextPanelJob?.cancel()
  val revision = ++contextPanelRevision
  mutableState.update { it.copy(contextPanel = it.contextPanel.copy(saving = true, error = false)) }
  contextPanelJob = viewModelScope.launch {
    try {
      runInterruptible(Dispatchers.IO) { conversations.setContextDirectory(id, path) }
      if (revision == contextPanelRevision && mutableState.value.profile?.gatewayId == gatewayId &&
        mutableState.value.selectedConversationId == id) {
        mutableState.update { it.copy(contextPanel = ContextPanelUiState()) }
        loadContext()
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (revision == contextPanelRevision && mutableState.value.selectedConversationId == id) mutableState.update {
        it.copy(contextPanel = it.contextPanel.copy(saving = false, error = true))
      }
    }
  }
}

fun GatewayViewModel.addContextFile(file: ManagedFile) {
  val current = mutableState.value
  val gatewayId = current.profile?.gatewayId ?: return
  val id = current.selectedConversationId ?: return
  if (file.kind != "file" || current.contextPanel.saving || current.contextPanel.loading || current.sending ||
    current.attachmentLoading || current.draftAttachments.size >= 10 ||
    current.contextPanel.gatewayId != gatewayId || current.contextPanel.conversationId != id ||
    current.contextPanel.files.none { it == file } || current.pendingInput != null || current.draftAttachments.any {
      it.workspaceRelativePath == file.relativePath
    }) return
  if (file.size !in 1..ai.xopc.mobile.gateway.ChatAttachmentStore.MAX_BYTES.toLong() ||
    current.draftAttachments.sumOf { it.size.toLong() } + file.size > ai.xopc.mobile.gateway.ChatAttachmentStore.MAX_TOTAL_BYTES.toLong()) {
    mutableState.update { it.copy(contextPanel = it.contextPanel.copy(error = true)) }
    return
  }
  contextPanelJob?.cancel()
  val revision = ++contextPanelRevision
  mutableState.update { it.copy(contextPanel = it.contextPanel.copy(saving = true, error = false)) }
  contextPanelJob = viewModelScope.launch {
    try {
      val attachment = runInterruptible(Dispatchers.IO) {
        conversations.addComposerFile(gatewayId, id, file)
      }
      if (revision == contextPanelRevision && mutableState.value.profile?.gatewayId == gatewayId &&
        mutableState.value.selectedConversationId == id) mutableState.update {
        it.copy(draftAttachments = it.draftAttachments + attachment,
          contextPanel = it.contextPanel.copy(saving = false))
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (revision == contextPanelRevision && mutableState.value.selectedConversationId == id) mutableState.update {
        it.copy(contextPanel = it.contextPanel.copy(saving = false, error = true))
      }
    }
  }
}

fun GatewayViewModel.createContextConversation(projectId: String?, mode: String?) {
  val current = mutableState.value
  if (current.sending || current.historyLoading || current.pendingInput != null) return
  if (projectId == current.context?.project?.id &&
    (mode == null || mode == current.context?.environment?.kind)) return
  createConversationFor(current.selectedAgentId.ifBlank { current.defaultAgentId }, false,
    projectId = projectId, executionMode = mode, projectChatOriginId = current.projectChatOriginId)
}

fun GatewayViewModel.refreshClarification() {
  val current = mutableState.value
  val id = current.selectedConversationId ?: return
  val gatewayId = current.profile?.gatewayId ?: return
  if (current.historyLoading || current.clarificationBusy || clarificationJob?.isActive == true) return
  clarificationJob = viewModelScope.launch {
    try {
      val prompt = runInterruptible(Dispatchers.IO) { if (conversations.draft(id) != null) null else clarificationRepository.snapshot(id) }
      if (mutableState.value.selectedConversationId == id && mutableState.value.profile?.gatewayId == gatewayId)
        mutableState.update { it.copy(clarification = prompt) }
    } catch (failure: CancellationException) { throw failure }
    catch (failure: Exception) {
      if (mutableState.value.selectedConversationId == id && mutableState.value.profile?.gatewayId == gatewayId)
        mutableState.update { it.copy(clarificationError = failure.message) }
    }
  }
}

fun GatewayViewModel.respondToClarification(command: ClarificationCommand) {
  val current = mutableState.value
  val prompt = current.clarification ?: return
  if (current.clarificationBusy || prompt.expired()) return
  val gatewayId = current.profile?.gatewayId
  val previous = clarificationAttempt
  val key = if (previous?.first == prompt.id && previous.second == command) previous.third else UUID.randomUUID().toString()
  clarificationAttempt = Triple(prompt.id, command, key)
  mutableState.update { it.copy(clarificationBusy = true, clarificationError = null) }
  viewModelScope.launch {
    try {
      runInterruptible(Dispatchers.IO) { clarificationRepository.respond(prompt, command, key) }
      if (mutableState.value.profile?.gatewayId == gatewayId && mutableState.value.clarification?.id == prompt.id) {
        mutableState.update { it.copy(clarification = null, clarificationBusy = false) }
        clarificationAttempt = null
        refreshRunState(prompt.conversationId); refreshSelectedHistory(prompt.conversationId)
      }
    } catch (failure: CancellationException) { throw failure }
    catch (failure: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId && mutableState.value.clarification?.id == prompt.id)
        mutableState.update { it.copy(clarificationBusy = false, clarificationError = failure.message) }
      refreshClarification()
    }
  }
}

fun GatewayViewModel.clearSecretRequestError() {
  if (mutableState.value.secretRequestError != null) {
    mutableState.update { it.copy(secretRequestError = null) }
  }
}

fun GatewayViewModel.refreshSecretRequests() {
  val current = mutableState.value
  val id = current.selectedConversationId ?: return
  val gatewayId = current.profile?.gatewayId ?: return
  if (current.historyLoading || current.secretRequestBusy) return
  secretRequestJob?.cancel()
  val revision = ++secretRequestRevision
  secretRequestJob = viewModelScope.launch {
    try {
      val requests = runInterruptible(Dispatchers.IO) {
        conversations.listSecretRequests(id)
      }
      if (revision == secretRequestRevision &&
        mutableState.value.selectedConversationId == id &&
        mutableState.value.profile?.gatewayId == gatewayId
      ) {
        mutableState.update { state ->
          val pendingStillPresent = requests.any { it.status == "pending" }
          state.copy(
            secretRequests = requests,
            secretRequestError = if (pendingStillPresent) state.secretRequestError else null,
          )
        }
        syncSecretRequestPolling()
      }
    } catch (failure: CancellationException) {
      throw failure
    } catch (_: Exception) {
      // Keep current secret request list on transient sync failures.
    }
  }
}

fun GatewayViewModel.refreshChatSchedule(conversationId: String? = mutableState.value.selectedConversationId) {
  val current = mutableState.value
  val id = conversationId?.takeIf(String::isNotBlank) ?: return
  val gatewayId = current.profile?.gatewayId ?: return
  if (current.conversationSummary(id)?.isLocalDraft == true) {
    if (current.selectedConversationId == id) {
      mutableState.update { it.copy(chatScheduleState = null) }
    }
    return
  }
  chatScheduleJob?.cancel()
  val revision = ++chatScheduleRevision
  chatScheduleJob = viewModelScope.launch {
    try {
      val state = runInterruptible(Dispatchers.IO) {
        chatScheduleRepository.getState(id)
      }
      if (revision == chatScheduleRevision &&
        mutableState.value.selectedConversationId == id &&
        mutableState.value.profile?.gatewayId == gatewayId
      ) {
        mutableState.update { it.copy(chatScheduleState = state) }
      }
    } catch (failure: CancellationException) {
      throw failure
    } catch (_: Exception) {
      // Keep last known schedule state on transient network errors.
    }
  }
}

suspend fun GatewayViewModel.createChatSchedule(conversationId: String, input: ChatScheduleMutationInput): ChatScheduleState {
  mutableState.update { it.copy(chatScheduleBusy = true) }
  return try {
    val updated = runInterruptible(Dispatchers.IO) {
      chatScheduleRepository.create(conversationId, input)
    }
    mutableState.update { state ->
      if (state.selectedConversationId == conversationId) {
        state.copy(chatScheduleState = updated, chatScheduleBusy = false)
      } else {
        state.copy(chatScheduleBusy = false)
      }
    }
    updated
  } catch (error: CancellationException) {
    mutableState.update { it.copy(chatScheduleBusy = false) }
    throw error
  } catch (error: Exception) {
    mutableState.update { it.copy(chatScheduleBusy = false) }
    throw error
  }
}

suspend fun GatewayViewModel.updateChatSchedule(
  conversationId: String,
  scheduleId: String,
  input: ChatScheduleMutationInput,
): ChatScheduleState {
  mutableState.update { it.copy(chatScheduleBusy = true) }
  return try {
    val updated = runInterruptible(Dispatchers.IO) {
      chatScheduleRepository.update(conversationId, scheduleId, input)
    }
    mutableState.update { state ->
      if (state.selectedConversationId == conversationId) {
        state.copy(chatScheduleState = updated, chatScheduleBusy = false)
      } else {
        state.copy(chatScheduleBusy = false)
      }
    }
    updated
  } catch (error: CancellationException) {
    mutableState.update { it.copy(chatScheduleBusy = false) }
    throw error
  } catch (error: Exception) {
    mutableState.update { it.copy(chatScheduleBusy = false) }
    throw error
  }
}

suspend fun GatewayViewModel.deleteChatSchedule(conversationId: String, scheduleId: String): ChatScheduleState {
  mutableState.update { it.copy(chatScheduleBusy = true) }
  return try {
    val updated = runInterruptible(Dispatchers.IO) {
      chatScheduleRepository.delete(conversationId, scheduleId)
    }
    mutableState.update { state ->
      if (state.selectedConversationId == conversationId) {
        state.copy(chatScheduleState = updated, chatScheduleBusy = false)
      } else {
        state.copy(chatScheduleBusy = false)
      }
    }
    updated
  } catch (error: CancellationException) {
    mutableState.update { it.copy(chatScheduleBusy = false) }
    throw error
  } catch (error: Exception) {
    mutableState.update { it.copy(chatScheduleBusy = false) }
    throw error
  }
}

suspend fun GatewayViewModel.activateChatScheduleDraft(conversationId: String, scheduleId: String): ChatScheduleState {
  mutableState.update { it.copy(chatScheduleBusy = true) }
  return try {
    val updated = runInterruptible(Dispatchers.IO) {
      chatScheduleRepository.activateDraft(conversationId, scheduleId)
    }
    mutableState.update { state ->
      if (state.selectedConversationId == conversationId) {
        state.copy(chatScheduleState = updated, chatScheduleBusy = false)
      } else {
        state.copy(chatScheduleBusy = false)
      }
    }
    updated
  } catch (error: CancellationException) {
    mutableState.update { it.copy(chatScheduleBusy = false) }
    throw error
  } catch (error: Exception) {
    mutableState.update { it.copy(chatScheduleBusy = false) }
    throw error
  }
}

suspend fun GatewayViewModel.cancelChatScheduleDraft(conversationId: String, scheduleId: String): ChatScheduleState {
  mutableState.update { it.copy(chatScheduleBusy = true) }
  return try {
    val updated = runInterruptible(Dispatchers.IO) {
      chatScheduleRepository.cancelDraft(conversationId, scheduleId)
    }
    mutableState.update { state ->
      if (state.selectedConversationId == conversationId) {
        state.copy(chatScheduleState = updated, chatScheduleBusy = false)
      } else {
        state.copy(chatScheduleBusy = false)
      }
    }
    updated
  } catch (error: CancellationException) {
    mutableState.update { it.copy(chatScheduleBusy = false) }
    throw error
  } catch (error: Exception) {
    mutableState.update { it.copy(chatScheduleBusy = false) }
    throw error
  }
}

suspend fun GatewayViewModel.triggerChatScheduleNow(conversationId: String, scheduleId: String): ChatScheduleTriggerResult {
  mutableState.update { it.copy(chatScheduleBusy = true) }
  return try {
    val result = runInterruptible(Dispatchers.IO) {
      chatScheduleRepository.triggerNow(conversationId, scheduleId)
    }
    mutableState.update { state ->
      val nextState = result.state?.takeIf { state.selectedConversationId == conversationId }
        ?: state.chatScheduleState
      state.copy(chatScheduleState = nextState, chatScheduleBusy = false)
    }
    if (result.state == null) refreshChatSchedule(conversationId)
    result
  } catch (error: CancellationException) {
    mutableState.update { it.copy(chatScheduleBusy = false) }
    throw error
  } catch (error: Exception) {
    mutableState.update { it.copy(chatScheduleBusy = false) }
    throw error
  }
}

internal fun GatewayViewModel.syncSecretRequestPolling() {
  val current = mutableState.value
  val id = current.selectedConversationId
  val gatewayId = current.profile?.gatewayId
  val shouldPoll = id != null &&
    gatewayId != null &&
    current.realtimeStatus != "offline" &&
    (current.activeSecretRequest != null || current.activeRunId != null)
  if (!shouldPoll) {
    secretRequestPollJob?.cancel()
    secretRequestPollJob = null
    return
  }
  if (secretRequestPollJob?.isActive == true) return
  secretRequestPollJob = viewModelScope.launch {
    while (true) {
      delay(3_500)
      val latest = mutableState.value
      val activeId = latest.selectedConversationId
      val activeGatewayId = latest.profile?.gatewayId
      if (activeId == null ||
        activeGatewayId == null ||
        (latest.activeSecretRequest == null && latest.activeRunId == null)
      ) {
        break
      }
      if (!latest.historyLoading && !latest.secretRequestBusy) {
        val revision = secretRequestRevision
        try {
          val requests = runInterruptible(Dispatchers.IO) {
            conversations.listSecretRequests(activeId)
          }
          if (revision == secretRequestRevision &&
            mutableState.value.selectedConversationId == activeId &&
            mutableState.value.profile?.gatewayId == activeGatewayId
          ) {
            mutableState.update { state ->
              val pendingStillPresent = requests.any { it.status == "pending" }
              state.copy(
                secretRequests = requests,
                secretRequestError = if (pendingStillPresent) state.secretRequestError else null,
              )
            }
          }
        } catch (failure: CancellationException) {
          throw failure
        } catch (_: Exception) {
          // Continue polling while pending/running.
        }
      }
    }
    secretRequestPollJob = null
  }
}

suspend fun GatewayViewModel.respondToSecretRequest(requestId: String, submission: SecretSubmission): Boolean {
  val current = mutableState.value
  val target = current.secretRequests.firstOrNull { it.requestId == requestId && it.status == "pending" }
    ?: return false
  val gatewayId = current.profile?.gatewayId ?: return false
  if (current.secretRequestBusy) return false
  mutableState.update { it.copy(secretRequestBusy = true, secretRequestError = null) }
  return try {
    val updated = runInterruptible(Dispatchers.IO) {
      conversations.respondToSecretRequest(requestId, submission)
    }
    cachedChatSnapshots[target.conversationId]?.let { snap ->
      val updatedSnapList = if (snap.secretRequests.any { it.requestId == updated.requestId }) {
        snap.secretRequests.map { if (it.requestId == updated.requestId) updated else it }
      } else {
        snap.secretRequests + updated
      }
      cachedChatSnapshots[target.conversationId] = snap.copy(secretRequests = updatedSnapList)
    }
    if (mutableState.value.profile?.gatewayId == gatewayId &&
      mutableState.value.selectedConversationId == target.conversationId
    ) {
      mutableState.update { state ->
        val replaced = if (state.secretRequests.any { it.requestId == updated.requestId }) {
          state.secretRequests.map { if (it.requestId == updated.requestId) updated else it }
        } else {
          state.secretRequests + updated
        }
        state.copy(
          secretRequests = replaced,
          secretRequestBusy = false,
          secretRequestError = null,
        )
      }
      syncSecretRequestPolling()
      refreshRunState(target.conversationId)
      refreshSelectedHistory(target.conversationId)
    }
    true
  } catch (failure: CancellationException) {
    if (mutableState.value.profile?.gatewayId == gatewayId &&
      mutableState.value.selectedConversationId == target.conversationId
    ) {
      mutableState.update { it.copy(secretRequestBusy = false) }
    }
    throw failure
  } catch (failure: Exception) {
    val submitError = failure as? SecretRequestSubmitException
    val errorText = submitError?.message?.takeIf(String::isNotBlank)
      ?: "Could not save secret. Try again."
    if (mutableState.value.profile?.gatewayId == gatewayId &&
      mutableState.value.selectedConversationId == target.conversationId
    ) {
      mutableState.update { it.copy(secretRequestBusy = false, secretRequestError = errorText) }
      if (submitError?.status == 409) {
        refreshSecretRequests()
      }
    }
    false
  }
}

internal fun GatewayViewModel.applyBrowserInputFormUpdate(view: BrowserInputFormView) {
  cachedChatSnapshots[view.conversationId]?.let { snap ->
    cachedChatSnapshots[view.conversationId] = snap.copy(
      browserInputForms = upsertBrowserInputForm(snap.browserInputForms, view),
    )
  }
  if (mutableState.value.selectedConversationId == view.conversationId) {
    mutableState.update { state ->
      state.copy(browserInputForms = upsertBrowserInputForm(state.browserInputForms, view))
    }
    syncBrowserInteractionPolling()
  }
}

internal fun GatewayViewModel.applyBrowserTakeoverUpdate(view: BrowserTakeoverView) {
  cachedChatSnapshots[view.conversationId]?.let { snap ->
    cachedChatSnapshots[view.conversationId] = snap.copy(
      browserTakeovers = upsertBrowserTakeover(snap.browserTakeovers, view),
    )
  }
  if (mutableState.value.selectedConversationId == view.conversationId) {
    mutableState.update { state ->
      state.copy(browserTakeovers = upsertBrowserTakeover(state.browserTakeovers, view))
    }
    syncBrowserInteractionPolling()
  }
}

private fun mergeBrowserInputForms(
  current: List<BrowserInputFormView>,
  incoming: List<BrowserInputFormView>,
): List<BrowserInputFormView> {
  if (incoming.isEmpty()) return emptyList()
  val incomingIds = incoming.mapTo(HashSet()) { it.formId }
  val retained = current.filter { it.formId in incomingIds }
  return incoming.fold(retained) { acc, item -> upsertBrowserInputForm(acc, item) }
}

private fun mergeBrowserTakeovers(
  current: List<BrowserTakeoverView>,
  incoming: List<BrowserTakeoverView>,
): List<BrowserTakeoverView> {
  if (incoming.isEmpty()) {
    // Keep already-terminal takeovers in the conversation so completed/expired pills remain visible.
    return current.filter { it.isTerminal }
  }
  val incomingIds = incoming.mapTo(HashSet()) { it.assistanceId }
  val retained = current.filter { it.assistanceId in incomingIds || it.isTerminal }
  return incoming.fold(retained) { acc, item -> upsertBrowserTakeover(acc, item) }
}

fun GatewayViewModel.refreshBrowserInteractions() {
  val current = mutableState.value
  val id = current.selectedConversationId ?: return
  val gatewayId = current.profile?.gatewayId ?: return
  if (current.historyLoading || current.localChatDraft) return
  browserInteractionJob?.cancel()
  val revision = ++browserInteractionRevision
  browserInteractionJob = viewModelScope.launch {
    try {
      val payload = runInterruptible(Dispatchers.IO) {
        conversations.listBrowserInteractions(id)
      }
      if (revision == browserInteractionRevision &&
        mutableState.value.selectedConversationId == id &&
        mutableState.value.profile?.gatewayId == gatewayId
      ) {
        mutableState.update { state ->
          state.copy(
            browserInputForms = mergeBrowserInputForms(state.browserInputForms, payload.inputForms),
            browserTakeovers = mergeBrowserTakeovers(state.browserTakeovers, payload.takeovers),
          )
        }
        syncBrowserInteractionPolling()
      }
    } catch (failure: CancellationException) {
      throw failure
    } catch (_: Exception) {
      // Keep existing browser interaction cards on transient sync errors.
    }
  }
}

internal fun GatewayViewModel.syncBrowserInteractionPolling() {
  val current = mutableState.value
  val id = current.selectedConversationId
  val gatewayId = current.profile?.gatewayId
  val shouldPoll = id != null &&
    gatewayId != null &&
    !current.localChatDraft &&
    current.realtimeStatus != "offline" &&
    (current.hasActiveBrowserInteractions || current.activeRunId != null)
  if (!shouldPoll) {
    browserInteractionPollJob?.cancel()
    browserInteractionPollJob = null
    return
  }
  if (browserInteractionPollJob?.isActive == true) return
  browserInteractionPollJob = viewModelScope.launch {
    while (true) {
      delay(4_000)
      val latest = mutableState.value
      val activeId = latest.selectedConversationId
      val activeGatewayId = latest.profile?.gatewayId
      if (activeId == null ||
        activeGatewayId == null ||
        latest.localChatDraft ||
        (!latest.hasActiveBrowserInteractions && latest.activeRunId == null)
      ) {
        break
      }
      if (!latest.historyLoading) {
        val revision = browserInteractionRevision
        try {
          val payload = runInterruptible(Dispatchers.IO) {
            conversations.listBrowserInteractions(activeId)
          }
          if (revision == browserInteractionRevision &&
            mutableState.value.selectedConversationId == activeId &&
            mutableState.value.profile?.gatewayId == activeGatewayId
          ) {
            mutableState.update { state ->
              state.copy(
                browserInputForms = mergeBrowserInputForms(state.browserInputForms, payload.inputForms),
                browserTakeovers = mergeBrowserTakeovers(state.browserTakeovers, payload.takeovers),
              )
            }
          }
        } catch (failure: CancellationException) {
          throw failure
        } catch (_: Exception) {
          // Continue polling while active interactions or run are present.
        }
      }
    }
    browserInteractionPollJob = null
  }
}

suspend fun GatewayViewModel.peekBrowserInputForm(formId: String): BrowserInputFormStartData =
  runInterruptible(Dispatchers.IO) {
    conversations.peekBrowserInputForm(formId)
  }

suspend fun GatewayViewModel.startBrowserInputForm(formId: String): BrowserInputFormStartData =
  runInterruptible(Dispatchers.IO) {
    conversations.startBrowserInputForm(formId)
  }

suspend fun GatewayViewModel.stageBrowserInputFormPage(
  formId: String,
  pageId: String,
  values: Map<String, String>,
  saveToVault: Boolean,
): BrowserInputStageResponse =
  runInterruptible(Dispatchers.IO) {
    conversations.stageBrowserInputFormPage(formId, pageId, values, saveToVault)
  }

suspend fun GatewayViewModel.submitBrowserInputForm(
  formId: String,
  payload: BrowserInputSubmitPayload,
  idempotencyKey: String = UUID.randomUUID().toString(),
): BrowserInputSubmitResponse {
  val result = runInterruptible(Dispatchers.IO) {
    conversations.submitBrowserInputForm(formId, payload, idempotencyKey)
  }
  applyBrowserInputFormUpdate(result.view)
  if (mutableState.value.selectedConversationId == result.view.conversationId) {
    refreshRunState(result.view.conversationId)
    refreshSelectedHistory(result.view.conversationId)
  }
  return result
}

suspend fun GatewayViewModel.openBrowserTakeover(
  assistanceId: String,
  conversationId: String,
  clientId: String? = null,
  autoAcquireControl: Boolean = false,
): BrowserTakeoverView {
  val updated = runInterruptible(Dispatchers.IO) {
    conversations.openBrowserTakeover(assistanceId, conversationId, clientId, autoAcquireControl)
  }
  applyBrowserTakeoverUpdate(updated)
  return updated
}

suspend fun GatewayViewModel.dismissBrowserTakeover(
  assistanceId: String,
  conversationId: String,
  clientId: String? = null,
): BrowserTakeoverView? {
  val updated = runInterruptible(Dispatchers.IO) {
    conversations.dismissBrowserTakeover(assistanceId, conversationId, clientId)
  }
  if (updated != null) applyBrowserTakeoverUpdate(updated)
  return updated
}

suspend fun GatewayViewModel.completeBrowserTakeover(
  assistanceId: String,
  conversationId: String,
  clientId: String? = null,
): BrowserTakeoverView {
  val updated = runInterruptible(Dispatchers.IO) {
    conversations.completeBrowserTakeover(assistanceId, conversationId, clientId)
  }
  applyBrowserTakeoverUpdate(updated)
  if (mutableState.value.selectedConversationId == conversationId) {
    refreshRunState(conversationId)
    refreshSelectedHistory(conversationId)
  }
  return updated
}

fun GatewayViewModel.refreshConnectionWait() {
  val current = mutableState.value
  val gatewayId = current.profile?.gatewayId ?: return
  val id = current.selectedConversationId ?: return
  if (current.historyLoading || current.connectionWait.loading) return
  connectionWaitJob?.cancel()
  val revision = ++connectionWaitRevision
  mutableState.update { it.copy(connectionWait = it.connectionWait.copy(gatewayId = gatewayId,
    conversationId = id, loading = it.connectionWait.snapshot == null, error = false)) }
  connectionWaitJob = viewModelScope.launch {
    try {
      val snapshot = runInterruptible(Dispatchers.IO) {
        if (conversations.draft(id) != null) null else connectionWaitRepository.snapshot(id)
      }
      if (revision == connectionWaitRevision && mutableState.value.profile?.gatewayId == gatewayId &&
        mutableState.value.selectedConversationId == id) mutableState.update {
        val previous = it.connectionWait.snapshot
        val accepted = if (snapshot != null && previous != null &&
          previous.transcriptId == snapshot.transcriptId && previous.revision > snapshot.revision) previous
        else snapshot
        it.copy(connectionWait = ConnectionWaitUiState(gatewayId, id, accepted))
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (revision == connectionWaitRevision && mutableState.value.profile?.gatewayId == gatewayId &&
        mutableState.value.selectedConversationId == id) mutableState.update {
        it.copy(connectionWait = it.connectionWait.copy(loading = false, error = true))
      }
    }
  }
}

suspend fun GatewayViewModel.actOnConnectionWait(snapshot: ConnectionWaitSnapshot, action: String, needKey: String?, accountId: String?): String? {
  val start = mutableState.value
  val profile = checkNotNull(start.profile)
  val id = checkNotNull(start.selectedConversationId)
  check(start.connectionWait.snapshot == snapshot) { "CONNECTION_STATE_CHANGED" }
  val result = runInterruptible(Dispatchers.IO) {
    session.withActiveGateway(profile.gatewayId) {
      check(session.currentProfile()?.deviceId == profile.deviceId) { "GATEWAY_CHANGED" }
      connectionWaitRepository.act(id, snapshot, action, needKey, accountId)
    }
  }
  val current = mutableState.value
  if (current.profile?.gatewayId != profile.gatewayId || current.profile.deviceId != profile.deviceId ||
    current.selectedConversationId != id) return null
  mutableState.update { it.copy(connectionWait = ConnectionWaitUiState(profile.gatewayId, id, result.snapshot)) }
  return result.authorizationUrl
}

fun GatewayViewModel.loadAgents() = loadAgents(mutableState.value.selectedConversationId)

internal fun GatewayViewModel.loadAgents(id: String?) {
  if (mutableState.value.selectedConversationId != id) return
  val profile = mutableState.value.profile ?: return
  fun isCurrent(): Boolean {
    val state = mutableState.value
    return state.selectedConversationId == id && state.profile?.gatewayId == profile.gatewayId &&
      state.profile.deviceId == profile.deviceId
  }
  agentJob?.cancel()
  agentLoadConnectionError = false
  mutableState.update { it.copy(agentsLoading = true, agentError = false) }
  agentJob = viewModelScope.launch {
    try {
      val catalog = runInterruptible(Dispatchers.IO) { conversations.agents() }
      if (!isCurrent()) return@launch
      agentLoadConnectionError = false
      mutableState.update { state ->
        val previousAvatarRefById = state.agents.associate { it.id to it.avatar }
        val preservedAvatars = catalog.agents.mapNotNull { agent ->
          val existing = state.agentAvatars[agent.id] ?: return@mapNotNull null
          if (previousAvatarRefById[agent.id] == agent.avatar) agent.id to existing else null
        }.toMap()
        state.copy(
          agents = catalog.agents,
          defaultAgentId = catalog.defaultId,
          agentsLoading = false,
          agentError = false,
          agentAvatars = preservedAvatars,
          selectedAgentId = if (id == null) state.selectedAgentId else state.selectedAgentId.ifBlank { catalog.defaultId },
        )
      }
      val ordered = catalog.agents.sortedBy { it.id != mutableState.value.selectedAgentId }
      for (agent in ordered) {
        if (!isCurrent()) break
        if (runtimeAvatar(agent.avatar) != null || (agent.avatar.isBlank() && starterMotionAtlas(agent.id) != null)) continue
        val bitmap = try {
          runInterruptible(Dispatchers.IO) {
            conversations.agentAvatar(agent)?.let { bytes -> android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size) }
          }
        } catch (error: CancellationException) { throw error } catch (_: Exception) { null }
        if (bitmap != null && isCurrent())
          mutableState.update { it.copy(agentAvatars = it.agentAvatars + (agent.id to bitmap)) }
      }
    } catch (error: CancellationException) {
      throw error
    } catch (error: Exception) {
      android.util.Log.w("GatewayViewModel", "Failed to load agents (${error.javaClass.simpleName}: ${error.message})")
      if (isCurrent()) {
        val networkError = error.isChatConnectionError()
        agentLoadConnectionError = networkError
        mutableState.update { state ->
          val keepLoaded = networkError && state.agents.isNotEmpty()
          state.copy(agentsLoading = false, agentError = !keepLoaded)
        }
      }
    }
  }
}

fun GatewayViewModel.loadModels() {
  val id = mutableState.value.selectedConversationId ?: return
  loadModels(id)
}

fun GatewayViewModel.loadInteractionPolicy() {
  val id = mutableState.value.selectedConversationId ?: return
  loadInteractionPolicy(id)
}

internal fun GatewayViewModel.loadInteractionPolicy(id: String) {
  if (mutableState.value.selectedConversationId != id) return
  interactionPolicyJob?.cancel()
  interactionPolicyJob = viewModelScope.launch {
    try {
      val policy = runInterruptible(Dispatchers.IO) { conversations.interactionPolicy(id) }
      if (mutableState.value.selectedConversationId == id) {
        mutableState.update {
          it.copy(
            approvalTier = policy.approvalTier,
            interactionMode = policy.mode,
            approvalGrants = policy.grants,
            approvalError = null,
          )
        }
      }
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      // Keep last known approval policy when Gateway is older or temporarily unreachable.
    }
  }
}

internal fun GatewayViewModel.loadModels(id: String) {
  if (mutableState.value.selectedConversationId != id) return
  modelJob?.cancel()
  modelLoadConnectionError = false
  loadInteractionPolicy(id)
  mutableState.update { it.copy(modelsLoading = true, modelError = false) }
  modelJob = viewModelScope.launch {
    try {
      val stateSnapshot = mutableState.value
      val agentId = stateSnapshot.conversationSummary(id)?.agentId?.takeIf(String::isNotBlank)
        ?: stateSnapshot.selectedAgentId.takeIf(String::isNotBlank)
      val selection = runInterruptible(Dispatchers.IO) { conversations.modelSelection(id, agentId) }
      if (mutableState.value.selectedConversationId == id) {
        modelLoadConnectionError = false
        mutableState.update { it.copy(
          models = selection.models, selectedModelId = selection.selectedId,
          modelConfigVersion = selection.configVersion, thinkingLevel = selection.thinkingLevel,
          serviceTier = selection.serviceTier,
          modelsLoading = false, modelError = false) }
      }
    } catch (error: CancellationException) {
      throw error
    } catch (error: Exception) {
      android.util.Log.w("GatewayViewModel", "Failed to load models (${error.javaClass.simpleName}: ${error.message})")
      if (mutableState.value.selectedConversationId == id) {
        val networkError = error.isChatConnectionError()
        modelLoadConnectionError = networkError
        mutableState.update { state ->
          val keepCached = networkError && state.models.isNotEmpty() && state.selectedModelId.isNotBlank()
          state.copy(modelsLoading = false, modelError = !keepCached)
        }
      }
    }
  }
}

fun GatewayViewModel.selectModel(modelId: String) {
  val current = mutableState.value
  val id = current.selectedConversationId ?: return
  val model = current.models.firstOrNull { it.id == modelId } ?: return
  if (current.modelSaving || current.modelsLoading || current.sending || current.activeRunId != null ||
    current.pendingInput != null || modelId == current.selectedModelId) return
  mutableState.update { it.copy(modelSaving = true, modelError = false) }
  viewModelScope.launch {
    try {
      val effectiveAgentId = current.selectedAgentId.ifBlank { current.defaultAgentId }
      val result = runInterruptible(Dispatchers.IO) {
        conversations.setModel(id, model, current.modelConfigVersion, current.thinkingLevel, effectiveAgentId)
      }
      if (mutableState.value.selectedConversationId == id) mutableState.update { it.copy(
        selectedModelId = result.selectedId, modelConfigVersion = result.configVersion,
        thinkingLevel = result.thinkingLevel,
        modelSaving = false, modelError = false) }
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      if (mutableState.value.selectedConversationId == id) {
        mutableState.update { it.copy(modelSaving = false, modelError = true) }
      }
    }
  }
}

fun GatewayViewModel.selectThinking(level: String) {
  val current = mutableState.value
  val id = current.selectedConversationId ?: return
  val model = current.models.firstOrNull { it.id == current.selectedModelId } ?: return
  if (model.thinkingMode !in setOf("levels", "toggle") || level !in model.thinkingOptions ||
    current.modelSaving || current.modelsLoading || current.sending || current.activeRunId != null ||
    current.pendingInput != null || level == current.thinkingLevel) return
  mutableState.update { it.copy(modelSaving = true, modelError = false) }
  viewModelScope.launch {
    try {
      val effectiveAgentId = current.selectedAgentId.ifBlank { current.defaultAgentId }
      val result = runInterruptible(Dispatchers.IO) {
        conversations.setThinking(id, level, current.modelConfigVersion, effectiveAgentId)
      }
      if (mutableState.value.selectedConversationId == id) mutableState.update { it.copy(
        thinkingLevel = result.thinkingLevel, modelConfigVersion = result.configVersion,
        serviceTier = result.serviceTier,
        modelSaving = false, modelError = false) }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.selectedConversationId == id) mutableState.update {
        it.copy(modelSaving = false, modelError = true)
      }
    }
  }
}

fun GatewayViewModel.selectServiceTier(tier: String) {
  val current = mutableState.value
  val id = current.selectedConversationId ?: return
  if (current.modelSaving || current.modelsLoading || current.sending || current.activeRunId != null ||
    current.pendingInput != null || tier == current.serviceTier) return
  val previous = current.serviceTier
  mutableState.update { it.copy(serviceTier = tier, modelSaving = true, modelError = false) }
  viewModelScope.launch {
    try {
      val result = runInterruptible(Dispatchers.IO) {
        conversations.setServiceTier(id, tier)
      }
      if (mutableState.value.selectedConversationId == id) mutableState.update { it.copy(
        serviceTier = result.serviceTier, modelConfigVersion = result.configVersion,
        modelSaving = false, modelError = false) }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.selectedConversationId == id) mutableState.update {
        it.copy(serviceTier = previous, modelSaving = false, modelError = true)
      }
    }
  }
}

fun GatewayViewModel.selectApprovalTier(tier: String) {
  val current = mutableState.value
  val id = current.selectedConversationId ?: return
  if (current.approvalSaving || current.sending || current.activeRunId != null || tier == current.approvalTier) return
  val previous = current.approvalTier
  mutableState.update { it.copy(approvalTier = tier, approvalSaving = true, approvalError = null) }
  viewModelScope.launch {
    try {
      val updated = runInterruptible(Dispatchers.IO) {
        conversations.updateInteractionPolicy(id, approvalTier = tier)
      }
      if (mutableState.value.selectedConversationId == id) {
        mutableState.update {
          it.copy(
            approvalTier = updated.approvalTier,
            interactionMode = updated.mode,
            approvalGrants = updated.grants,
            approvalSaving = false,
            approvalError = null,
          )
        }
      }
    } catch (error: CancellationException) {
      throw error
    } catch (error: Exception) {
      if (mutableState.value.selectedConversationId == id) {
        mutableState.update {
          it.copy(
            approvalTier = previous,
            approvalSaving = false,
            approvalError = error.message ?: "UPDATE_FAILED",
          )
        }
      }
    }
  }
}

fun GatewayViewModel.setPlanMode(enabled: Boolean) {
  val current = mutableState.value
  val id = current.selectedConversationId ?: return
  val nextMode = if (enabled) "plan" else "default"
  if (current.approvalSaving || current.sending || current.activeRunId != null || nextMode == current.interactionMode) return
  val previous = current.interactionMode
  mutableState.update { it.copy(interactionMode = nextMode, approvalSaving = true, approvalError = null) }
  viewModelScope.launch {
    try {
      val updated = runInterruptible(Dispatchers.IO) {
        conversations.updateInteractionPolicy(id, mode = nextMode)
      }
      if (mutableState.value.selectedConversationId == id) {
        mutableState.update {
          it.copy(
            approvalTier = updated.approvalTier,
            interactionMode = updated.mode,
            approvalGrants = updated.grants,
            approvalSaving = false,
            approvalError = null,
          )
        }
      }
    } catch (error: CancellationException) {
      throw error
    } catch (error: Exception) {
      if (mutableState.value.selectedConversationId == id) {
        mutableState.update {
          it.copy(
            interactionMode = previous,
            approvalSaving = false,
            approvalError = error.message ?: "UPDATE_FAILED",
          )
        }
      }
    }
  }
}

fun GatewayViewModel.revokeApprovalGrant(grantId: String) {
  val current = mutableState.value
  val id = current.selectedConversationId ?: return
  if (current.approvalSaving) return
  mutableState.update { it.copy(approvalSaving = true, approvalError = null) }
  viewModelScope.launch {
    try {
      val remaining = runInterruptible(Dispatchers.IO) {
        conversations.revokeApprovalGrant(id, grantId)
      }
      if (mutableState.value.selectedConversationId == id) {
        mutableState.update {
          it.copy(
            approvalGrants = remaining,
            approvalSaving = false,
            approvalError = null,
          )
        }
      }
    } catch (error: CancellationException) {
      throw error
    } catch (error: Exception) {
      if (mutableState.value.selectedConversationId == id) {
        mutableState.update {
          it.copy(
            approvalSaving = false,
            approvalError = error.message ?: "REVOKE_FAILED",
          )
        }
      }
    }
  }
}

