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

fun GatewayViewModel.loadShares() {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  if (mutableState.value.shares.busyId != null) return
  sharesJob?.cancel()
  val revision = ++sharesRevision
  mutableState.update { state ->
    val previous = state.shares.takeIf { it.gatewayId == gatewayId }
      ?: ShareCenterUiState(gatewayId = gatewayId)
    state.copy(shares = previous.copy(loading = true, error = false))
  }
  sharesJob = viewModelScope.launch {
    try {
      val items = runInterruptible(Dispatchers.IO) { shareRepository.list() }
      if (sharesRevision == revision && mutableState.value.profile?.gatewayId == gatewayId)
        mutableState.update { it.copy(shares = it.shares.copy(items = items, loading = false)) }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (sharesRevision == revision && mutableState.value.profile?.gatewayId == gatewayId)
        mutableState.update { it.copy(shares = it.shares.copy(loading = false, error = true)) }
    }
  }
}

fun GatewayViewModel.closeShareCenter() {
  if (mutableState.value.shares.busyId != null) return
  sharesRevision++
  sharesJob?.cancel()
  mutableState.update { it.copy(shares = it.shares.copy(loading = false)) }
}

fun GatewayViewModel.revokeShare(id: String) = mutateShare(id) { item ->
  shareRepository.revoke(item.id)
  item.copy(revoked = true)
}

fun GatewayViewModel.extendShare(id: String, days: Int) = mutateShare(id) { item ->
  val result = shareRepository.extend(item, days)
  item.copy(expiresAt = result.expiresAt, url = result.url, expired = false)
}

internal fun GatewayViewModel.mutateShare(id: String, mutation: (ShareItem) -> ShareItem) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  val shares = mutableState.value.shares
  val item = shares.items.firstOrNull { it.id == id } ?: return
  if (shares.gatewayId != gatewayId || shares.busyId != null || !item.active) return
  sharesJob?.cancel()
  val revision = ++sharesRevision
  mutableState.update { it.copy(shares = it.shares.copy(busyId = id, loading = false, error = false)) }
  viewModelScope.launch {
    var confirmed: ShareItem? = null
    try {
      val updated = runInterruptible(Dispatchers.IO) { mutation(item) }
      confirmed = updated
      if (revision == sharesRevision && mutableState.value.profile?.gatewayId == gatewayId)
        mutableState.update { state -> state.copy(shares = state.shares.copy(
          items = state.shares.items.map { if (it.id == id) updated else it })) }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) { /* Re-read before reporting an uncertain write as failed. */ }
    try {
      val latest = runInterruptible(Dispatchers.IO) { shareRepository.list() }
      if (revision == sharesRevision && mutableState.value.profile?.gatewayId == gatewayId)
        mutableState.update { state -> state.copy(shares = state.shares.copy(
          items = latest, error = confirmed == null)) }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (revision == sharesRevision && mutableState.value.profile?.gatewayId == gatewayId)
        mutableState.update { it.copy(shares = it.shares.copy(error = true)) }
    } finally {
      if (revision == sharesRevision && mutableState.value.profile?.gatewayId == gatewayId)
        mutableState.update { it.copy(shares = it.shares.copy(busyId = null)) }
    }
  }
}

fun GatewayViewModel.loadAutomations() {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  automationJob?.cancel()
  val revision = ++automationRevision
  mutableState.update { state ->
    state.copy(progress = state.progress.copy(automations = state.progress.automations.copy(
      listLoading = true, listError = false)))
  }
  automationJob = viewModelScope.launch {
    try {
      val items = runInterruptible(Dispatchers.IO) { automationRepository.list() }
      if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(items = items, listLoaded = true)))
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(listError = true)))
      }
    } finally {
      if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(listLoading = false)))
      }
    }
  }
}

fun GatewayViewModel.openAutomation(id: String) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  automationJob?.cancel()
  val revision = ++automationRevision
  mutableState.update { state ->
    val previous = state.progress.automations
    state.copy(progress = state.progress.copy(automations = previous.copy(
      selectedId = id, detail = null, detailLoading = true, detailError = false,
      runs = emptyList(), runsError = false, selectedRunId = null, run = null, events = emptyList(),
      actionError = if (previous.selectedId == id) previous.actionError else false,
      editError = if (previous.selectedId == id) previous.editError else false,
      deleteError = if (previous.selectedId == id) previous.deleteError else false)))
  }
  automationJob = viewModelScope.launch {
    try {
      val detail = runInterruptible(Dispatchers.IO) { automationRepository.detail(id) }
      if (revision != automationRevision || mutableState.value.profile?.gatewayId != gatewayId) return@launch
      mutableState.update { it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(
        detail = detail, detailLoading = false))) }
      try {
        val runs = runInterruptible(Dispatchers.IO) { automationRepository.runs(id) }
        if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(runs = runs)))
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(runsError = true)))
        }
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(detailError = true)))
      }
    } finally {
      if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(detailLoading = false)))
      }
    }
  }
}

fun GatewayViewModel.openAutomationRun(id: String) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  automationJob?.cancel()
  val revision = ++automationRevision
  mutableState.update { state ->
    val previous = state.progress.automations
    val sameRun = previous.selectedRunId == id
    state.copy(progress = state.progress.copy(automations = state.progress.automations.copy(
      selectedRunId = id, run = if (sameRun) previous.run else null,
      runLoading = true, runError = false,
      events = if (sameRun) previous.events else emptyList(), eventsError = false,
      runActionError = if (sameRun) previous.runActionError else false,
      rerunNavigationId = null)))
  }
  automationJob = viewModelScope.launch {
    try {
      val run = runInterruptible(Dispatchers.IO) { automationRepository.run(id) }
      if (revision != automationRevision || mutableState.value.profile?.gatewayId != gatewayId) return@launch
      mutableState.update { it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(
        run = run, runLoading = false))) }
      try {
        val events = runInterruptible(Dispatchers.IO) { automationRepository.events(id) }
        if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(events = events)))
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(eventsError = true)))
        }
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(runError = true)))
      }
    } finally {
      if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(runLoading = false)))
      }
    }
  }
}

fun GatewayViewModel.actOnAutomationRun(id: String, action: String) {
  val current = mutableState.value
  val gatewayId = current.profile?.gatewayId ?: return
  val run = current.progress.automations.run?.takeIf {
    it.id == id && current.progress.automations.selectedRunId == id
  } ?: return
  if (current.progress.automations.runActionBusy) return
  mutableState.update { it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(
    runActionBusy = true, runActionError = false))) }
  viewModelScope.launch {
    var failed = false
    var rerunId: String? = null
    try {
      runInterruptible(Dispatchers.IO) {
        when (action) {
          "cancel" -> automationRepository.cancelRun(run)
          "rerun" -> automationRepository.rerun(run).also { rerunId = it.id }
          else -> throw IllegalArgumentException("INVALID_AUTOMATION_RUN_ACTION")
        }
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) { failed = true }
    finally {
      if (mutableState.value.profile?.gatewayId == gatewayId &&
        mutableState.value.progress.automations.selectedRunId == id) {
        mutableState.update { it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(
          runActionBusy = false, runActionError = failed, rerunNavigationId = rerunId))) }
        if (rerunId == null) openAutomationRun(id)
      }
    }
  }
}

fun GatewayViewModel.actOnAutomation(id: String, action: String) {
  val current = mutableState.value
  val gatewayId = current.profile?.gatewayId ?: return
  val automations = current.progress.automations
  val item = (automations.detail?.takeIf { it.id == id && automations.selectedId == id }
    ?: automations.items.firstOrNull { it.id == id }) ?: return
  if (automations.actionBusy || automations.deleteBusy) return
  mutableState.update { it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(
    actionBusy = true, actionError = false))) }
  viewModelScope.launch {
    var failed = false
    try {
      runInterruptible(Dispatchers.IO) {
        when (action) {
          "run" -> automationRepository.runNow(item)
          "pause" -> automationRepository.setEnabled(item, false)
          "resume" -> automationRepository.setEnabled(item, true)
          else -> throw IllegalArgumentException("INVALID_AUTOMATION_ACTION")
        }
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) { failed = true }
    finally {
      if (mutableState.value.profile?.gatewayId == gatewayId) {
        mutableState.update { it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(
          actionBusy = false, actionError = failed))) }
        if (mutableState.value.progress.automations.selectedId == id) openAutomation(id)
        loadAutomations()
      }
    }
  }
}

suspend fun GatewayViewModel.requestAutomationConfiguration(projectId: String?, assistantLocale: String?): String {
  val gatewayId = mutableState.value.profile?.gatewayId ?: error("NO_GATEWAY")
  return runInterruptible(Dispatchers.IO) {
    session.withActiveGateway(gatewayId) { automationRepository.openConfiguration(projectId, assistantLocale) }
  }
}

fun GatewayViewModel.showAutomationConfiguration(id: String, prompt: String) =
  selectConversationScoped(id, null, remember = false, fallbackToAssistant = false,
    automationConfiguration = true, initialDraft = prompt)

fun GatewayViewModel.updateAutomation(id: String, name: String, instruction: String, cron: String, key: String) {
  val current = mutableState.value
  val gatewayId = current.profile?.gatewayId ?: return
  val item = current.progress.automations.detail?.takeIf {
    it.id == id && current.progress.automations.selectedId == id
  } ?: return
  if (current.progress.automations.editBusy) return
  mutableState.update { it.copy(progress = it.progress.copy(automations =
    it.progress.automations.copy(editBusy = true, editError = false))) }
  viewModelScope.launch {
    try {
      val updated = runInterruptible(Dispatchers.IO) {
        automationRepository.update(item, name, instruction, cron, key)
      }
      if (mutableState.value.profile?.gatewayId == gatewayId &&
        mutableState.value.progress.automations.selectedId == id) {
        mutableState.update { it.copy(progress = it.progress.copy(automations =
          it.progress.automations.copy(editBusy = false, detail = updated,
            editedRevision = it.progress.automations.editedRevision + 1))) }
        loadAutomations()
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId &&
        mutableState.value.progress.automations.selectedId == id) mutableState.update {
        it.copy(progress = it.progress.copy(automations =
          it.progress.automations.copy(editBusy = false, editError = true)))
      }
    }
  }
}

fun GatewayViewModel.deleteAutomation(id: String, key: String) {
  val current = mutableState.value
  val gatewayId = current.profile?.gatewayId ?: return
  val automations = current.progress.automations
  val item = (automations.detail?.takeIf { it.id == id && automations.selectedId == id }
    ?: automations.items.firstOrNull { it.id == id }) ?: return
  if (automations.deleteBusy || automations.actionBusy) return
  mutableState.update { it.copy(progress = it.progress.copy(automations =
    it.progress.automations.copy(deleteBusy = true, deleteError = false, deletedId = null))) }
  viewModelScope.launch {
    try {
      runInterruptible(Dispatchers.IO) { automationRepository.delete(item, key) }
      if (mutableState.value.profile?.gatewayId == gatewayId) {
        mutableState.update { it.copy(progress = it.progress.copy(automations =
          it.progress.automations.copy(deleteBusy = false, deletedId = id,
            items = it.progress.automations.items.filterNot { entry -> entry.id == id }))) }
        loadAutomations()
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(automations =
          it.progress.automations.copy(deleteBusy = false, deleteError = true)))
      }
    }
  }
}

