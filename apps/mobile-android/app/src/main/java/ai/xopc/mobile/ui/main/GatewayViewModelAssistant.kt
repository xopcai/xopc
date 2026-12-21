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

fun GatewayViewModel.loadAssistant() {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  if (mutableState.value.me.agentCreating) return
  assistantJob?.cancel()
  mutableState.update { state ->
    val previous = state.me.takeIf { it.gatewayId == gatewayId } ?: MeUiState(gatewayId)
    state.copy(me = previous.copy(agentLoading = true, agentError = false))
  }
  assistantJob = viewModelScope.launch {
    try {
      val agent = runInterruptible(Dispatchers.IO) { assistantRepository.get() }
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(me = it.me.copy(agent = agent, agentAvatar = null,
          agentLoading = false))
      }
      if (agent?.appearance == "custom") {
        val avatar = runInterruptible(Dispatchers.IO) { loadAssistantAvatar(agent) }
        if (mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.me.agent?.agentId == agent.agentId) mutableState.update {
          it.copy(me = it.me.copy(agentAvatar = avatar))
        }
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(me = it.me.copy(agentLoading = false, agentError = true))
      }
    }
  }
}

fun GatewayViewModel.openAssistant() = openAssistant(remember = true)

fun GatewayViewModel.updateUnreadViewingContext(
  adaConversationId: String?,
  adaTranscriptId: String?,
  sessionConversationId: String?,
  sessionTranscriptId: String?,
) {
  viewedAdaConversationId = adaConversationId
  viewedAdaTranscriptId = adaTranscriptId
  viewedSessionConversationId = sessionConversationId
  viewedSessionTranscriptId = sessionTranscriptId
}

fun GatewayViewModel.markConversationRead(conversationId: String, transcriptId: String?, lastSeq: Long?) {
  val profile = mutableState.value.profile ?: return
  val gatewayId = profile.gatewayId
  val existing = mutableState.value.conversationUnreadById[conversationId]
  val resolvedTranscript = transcriptId?.takeIf { it.isNotBlank() } ?: existing?.transcriptId ?: return
  val resolvedSeq = lastSeq ?: existing?.lastSeq ?: 0L
  val prevMap = mutableState.value.conversationUnreadById
  val prevTotal = mutableState.value.conversationUnreadTotal
  val prevLoaded = mutableState.value.conversationUnreadSummaryLoaded
  if (existing != null && existing.unreadCount > 0 && resolvedSeq >= existing.lastSeq) {
    val nextMap = prevMap.toMutableMap().apply {
      if (existing.hasActiveRun || !prevLoaded) put(conversationId, existing.copy(unreadCount = 0))
      else remove(conversationId)
    }
    mutableState.update {
      it.copy(
        conversationUnreadById = nextMap,
        conversationUnreadTotal = nextMap.values.sumOf { item -> item.unreadCount },
      )
    }
  }
  viewModelScope.launch {
    try {
      val result = runInterruptible(Dispatchers.IO) {
        assistantRepository.markConversationRead(gatewayId, conversationId, resolvedTranscript, resolvedSeq)
      }
      if (mutableState.value.profile != profile) return@launch
      if (result != null) {
        mutableState.update { state ->
          val currentItem = state.conversationUnreadById[conversationId]
          val activeRun = currentItem?.hasActiveRun == true
          val nextMap = state.conversationUnreadById.toMutableMap()
          if (result.unreadCount > 0 || activeRun || !state.conversationUnreadSummaryLoaded) {
            nextMap[conversationId] = ConversationUnreadItem(
              conversationId = result.conversationId,
              transcriptId = result.transcriptId,
              lastSeq = result.lastSeq,
              unreadCount = result.unreadCount,
              hasActiveRun = activeRun,
            )
          } else {
            nextMap.remove(conversationId)
          }
          state.copy(
            conversationUnreadById = nextMap,
            conversationUnreadTotal = nextMap.values.sumOf { item -> item.unreadCount },
            conversationsActiveRunCount = nextMap.values.count { item -> item.hasActiveRun },
          )
        }
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile == profile) {
        mutableState.update { it.copy(conversationUnreadById = prevMap, conversationUnreadTotal = prevTotal) }
      }
    }
  }
}

fun GatewayViewModel.markAllOrdinaryConversationsRead(onResult: ((Boolean) -> Unit)? = null) {
  val profile = mutableState.value.profile ?: run {
    onResult?.invoke(false)
    return
  }
  val gatewayId = profile.gatewayId
  val requestSeq = ++markAllOrdinaryReadSeq
  val prevMap = mutableState.value.conversationUnreadById
  val prevTotal = mutableState.value.conversationUnreadTotal
  val prevLoaded = mutableState.value.conversationUnreadSummaryLoaded
  val optimisticMap = prevMap.mapNotNull { (k, v) -> if (v.hasActiveRun) k to v.copy(unreadCount = 0) else null }.toMap()
  mutableState.update {
    it.copy(
      conversationUnreadById = optimisticMap,
      conversationUnreadTotal = 0,
      conversationUnreadSummaryLoaded = true,
    )
  }
  viewModelScope.launch {
    try {
      val summary = runInterruptible(Dispatchers.IO) {
        assistantRepository.markAllOrdinaryConversationsRead(gatewayId)
      }
      if (mutableState.value.profile == profile && requestSeq == markAllOrdinaryReadSeq) {
        applyUnreadSummary(summary)
        onResult?.invoke(true)
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile == profile && requestSeq == markAllOrdinaryReadSeq) {
        mutableState.update {
          it.copy(
            conversationUnreadById = prevMap,
            conversationUnreadTotal = prevTotal,
            conversationUnreadSummaryLoaded = prevLoaded,
          )
        }
        onResult?.invoke(false)
      }
    }
  }
}

fun GatewayViewModel.markAssistantAllRead(onResult: ((Boolean) -> Unit)? = null) {
  val profile = mutableState.value.profile ?: run {
    onResult?.invoke(false)
    return
  }
  val gatewayId = profile.gatewayId
  val requestSeq = ++markAssistantReadSeq
  val prevUnreadCount = mutableState.value.me.unreadCount
  val prevSnapshot = mutableState.value.assistantUnreadSnapshot
  mutableState.update { state ->
    state.copy(
      me = state.me.copy(unreadCount = 0),
      assistantUnreadSnapshot = state.assistantUnreadSnapshot?.copy(unreadCount = 0),
    )
  }
  viewModelScope.launch {
    try {
      val cachedTranscriptId = prevSnapshot?.transcriptId?.takeIf { it.isNotBlank() }
      val cachedLastSeq = prevSnapshot?.lastSeq ?: 0L
      val target = if (cachedTranscriptId != null && cachedLastSeq > 0L) {
        cachedTranscriptId to cachedLastSeq
      } else {
        val fetched = runInterruptible(Dispatchers.IO) {
          assistantRepository.unread(gatewayId)
        }
        if (fetched != null && fetched.transcriptId.isNotBlank() && fetched.lastSeq > 0L) {
          fetched.transcriptId to fetched.lastSeq
        } else {
          null
        }
      }
      if (target == null) {
        if (mutableState.value.profile == profile && requestSeq == markAssistantReadSeq) {
          onResult?.invoke(true)
        }
        return@launch
      }
      val (transcriptId, lastSeq) = target
      val result = runInterruptible(Dispatchers.IO) {
        assistantRepository.markRead(gatewayId, transcriptId, lastSeq)
      }
      if (mutableState.value.profile == profile && requestSeq == markAssistantReadSeq) {
        mutableState.update { state ->
          val nextSnap = result?.let {
            ConversationUnreadItem(
              conversationId = it.conversationId,
              transcriptId = it.transcriptId,
              lastSeq = it.lastSeq,
              unreadCount = it.unreadCount,
              hasActiveRun = state.adaActiveRun,
            )
          } ?: state.assistantUnreadSnapshot?.copy(
            transcriptId = transcriptId,
            lastSeq = lastSeq,
            unreadCount = 0,
          )
          state.copy(
            me = state.me.copy(unreadCount = result?.unreadCount ?: 0),
            assistantUnreadSnapshot = nextSnap,
          )
        }
        onResult?.invoke(true)
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile == profile && requestSeq == markAssistantReadSeq) {
        mutableState.update { state ->
          state.copy(
            me = state.me.copy(unreadCount = prevUnreadCount),
            assistantUnreadSnapshot = prevSnapshot,
          )
        }
        onResult?.invoke(false)
      }
    }
  }
}

internal fun GatewayViewModel.applyUnreadSummary(summary: ConversationUnreadSummary) {
  mutableState.update { state ->
    state.copy(
      me = state.me.copy(unreadCount = summary.assistant?.unreadCount ?: 0),
      adaActiveRun = summary.assistant?.hasActiveRun ?: false,
      assistantUnreadSnapshot = summary.assistant,
      conversationUnreadTotal = summary.totalUnreadCount,
      conversationUnreadById = summary.byConversation,
      conversationUnreadSummaryLoaded = true,
      conversationsActiveRunCount = summary.activeRunCount,
    )
  }
}

internal fun GatewayViewModel.handleSessionsTopicEvent(eventName: String, data: JSONObject?) {
  if (data == null) return
  val profile = mutableState.value.profile ?: return
  val gatewayId = profile.gatewayId
  if (eventName == "session.schedule.updated") {
    val cid = data.optString("conversationId")
    if (cid.isBlank()) return
    if (cid == mutableState.value.selectedConversationId) {
      val merged = runCatching {
        ChatScheduleRepository.parseRealtimeUpdate(data, mutableState.value.chatScheduleState)
      }.getOrNull()
      if (merged != null) {
        mutableState.update { state ->
          if (state.selectedConversationId == cid) state.copy(chatScheduleState = merged) else state
        }
      }
      refreshChatSchedule(cid)
    } else {
      cachedChatSnapshots[cid]?.let { snap ->
        val merged = runCatching {
          ChatScheduleRepository.parseRealtimeUpdate(data, snap.chatScheduleState)
        }.getOrNull()
        if (merged != null) {
          cachedChatSnapshots[cid] = snap.copy(chatScheduleState = merged)
        }
      }
    }
    return
  }
  if (eventName == "run.started" || eventName == "run.completed") {
    val cid = data.optString("conversationId")
    if (cid.isBlank()) return
    val active = eventName == "run.started"
    val completedRunId = data.optString("runId")
    val current = mutableState.value
    if (cid == current.selectedConversationId) {
      if (!active && current.activeRunId != null && (completedRunId.isBlank() || completedRunId == current.activeRunId)) {
        val settledStatus = data.optString("status").ifBlank { if (current.stoppingRun) "cancelled" else "success" }
        realtime.watchRun(null)
        mutableState.update {
          it.copy(
            activeRunId = null,
            stoppingRun = false,
            stopError = false,
            runProgress = it.runProgress.copy(status = settledStatus),
          )
        }
        refreshSelectedHistory(cid)
        refreshSecretRequests()
      } else if (current.activeRunId == null && !current.sending) {
        if (active) refreshRunState(cid) else refreshSelectedHistory(cid)
      }
    }
    val adaCid = mutableState.value.me.agent?.conversationId
    if (cid == adaCid) {
      mutableState.update { it.copy(adaActiveRun = active) }
    } else {
      mutableState.update { state ->
        val nextMap = state.conversationUnreadById.toMutableMap()
        val existing = nextMap[cid] ?: ConversationUnreadItem(cid, "", 0L, 0, active)
        val updated = existing.copy(hasActiveRun = active)
        if (updated.unreadCount > 0 || updated.hasActiveRun || !state.conversationUnreadSummaryLoaded) nextMap[cid] = updated else nextMap.remove(cid)
        state.copy(
          conversationUnreadById = nextMap,
          conversationsActiveRunCount = nextMap.values.count { it.hasActiveRun },
        )
      }
    }
    return
  }
  if (eventName != "session.unread.updated") return
  val domain = data.optString("domain")
  val cid = data.optString("conversationId")
  val transcriptId = data.optString("transcriptId")
  val lastSeq = data.optLong("lastSeq", 0L)
  val unreadCount = data.optInt("unreadCount", 0).coerceAtLeast(0)
  val totalDomainUnread = data.optInt("totalDomainUnread", 0).coerceAtLeast(0)
  val reason = data.optString("reason")
  val isIncoming = reason in setOf("assistant_reply", "proactive", "task_result") && unreadCount > 0

  if (domain == "assistant") {
    mutableState.update { state ->
      val prevSnap = state.assistantUnreadSnapshot
      val resolvedCid = cid.ifBlank { prevSnap?.conversationId ?: state.me.agent?.conversationId.orEmpty() }
      val resolvedTranscriptId = transcriptId.ifBlank { prevSnap?.transcriptId.orEmpty() }
      val resolvedLastSeq = if (lastSeq > 0L) lastSeq else (prevSnap?.lastSeq ?: 0L)
      val nextSnap = if (resolvedCid.isNotBlank() || resolvedTranscriptId.isNotBlank()) {
        ConversationUnreadItem(
          conversationId = resolvedCid,
          transcriptId = resolvedTranscriptId,
          lastSeq = resolvedLastSeq,
          unreadCount = unreadCount,
          hasActiveRun = state.adaActiveRun,
        )
      } else prevSnap
      state.copy(
        me = state.me.copy(unreadCount = unreadCount),
        assistantUnreadSnapshot = nextSnap,
      )
    }
    val viewingAda = cid.isNotBlank() && cid == viewedAdaConversationId
    if (viewingAda && unreadCount > 0) {
      viewModelScope.launch {
        refreshAssistantUnread(gatewayId, viewedAdaConversationId, viewedAdaTranscriptId)
      }
    }
  } else if (domain == "conversations") {
    if (cid.isBlank() && reason == "marked_read") {
      mutableState.update { state ->
        val nextMap = state.conversationUnreadById.mapNotNull { (k, v) ->
          if (v.hasActiveRun) k to v.copy(unreadCount = 0) else null
        }.toMap()
        state.copy(
          conversationUnreadById = nextMap,
          conversationUnreadTotal = 0,
          conversationUnreadSummaryLoaded = true,
          conversationsActiveRunCount = nextMap.values.count { it.hasActiveRun },
        )
      }
      return
    }
    mutableState.update { state ->
      val nextMap = state.conversationUnreadById.toMutableMap()
      val activeRun = nextMap[cid]?.hasActiveRun == true
      if (reason == "deleted" || reason == "archived") {
        nextMap.remove(cid)
      } else if (unreadCount > 0 || activeRun || !state.conversationUnreadSummaryLoaded) {
        nextMap[cid] = ConversationUnreadItem(cid, transcriptId, lastSeq, unreadCount, activeRun)
      } else {
        nextMap.remove(cid)
      }
      state.copy(
        conversationUnreadById = nextMap,
        conversationUnreadTotal = totalDomainUnread,
        conversationsActiveRunCount = nextMap.values.count { it.hasActiveRun },
      )
    }
    if (isIncoming && searchJob?.isActive != true) {
      loadConversations()
    }
    val viewingSession = cid.isNotBlank() && cid == viewedSessionConversationId
    if (viewingSession && unreadCount > 0) {
      val current = mutableState.value
      if (transcriptId != current.historyTranscriptId || lastSeq > (current.historyLastSeq ?: 0L)) {
        if (historyJob?.isActive != true) refreshSelectedHistory(cid)
      } else {
        markConversationRead(cid, transcriptId, minOf(lastSeq, current.historyLastSeq ?: lastSeq))
      }
    }
  }
}

suspend fun GatewayViewModel.refreshAssistantUnread(gatewayId: String, viewedConversationId: String?, viewedTranscriptId: String?) {
  val profile = mutableState.value.profile ?: return
  if (profile.gatewayId != gatewayId) return
  try {
    val summary = runInterruptible(Dispatchers.IO) { assistantRepository.unreadSummary(gatewayId) }
    if (mutableState.value.profile != profile) return
    applyUnreadSummary(summary)
    val assistantSnap = summary.assistant
    val current = mutableState.value
    if (assistantSnap != null && assistantSnap.unreadCount > 0 && assistantSnap.conversationId == viewedConversationId &&
      assistantSnap.conversationId == current.selectedConversationId && !current.historyLoading && !current.chatError) {
      if (assistantSnap.transcriptId != current.historyTranscriptId || assistantSnap.lastSeq > (current.historyLastSeq ?: 0)) {
        if (historyJob?.isActive != true) refreshSelectedHistory(assistantSnap.conversationId)
      } else if (assistantSnap.transcriptId == viewedTranscriptId && assistantSnap.transcriptId == current.historyTranscriptId) {
        val lastSeq = minOf(assistantSnap.lastSeq, current.historyLastSeq ?: 0L)
        if (lastSeq > 0) {
          val result = runInterruptible(Dispatchers.IO) {
            assistantRepository.markRead(gatewayId, assistantSnap.transcriptId, lastSeq)
          }
          if (mutableState.value.profile == profile) mutableState.update { state ->
            val nextSnap = result?.let {
              ConversationUnreadItem(
                conversationId = it.conversationId,
                transcriptId = it.transcriptId,
                lastSeq = it.lastSeq,
                unreadCount = it.unreadCount,
                hasActiveRun = state.adaActiveRun,
              )
            } ?: state.assistantUnreadSnapshot?.copy(unreadCount = 0)
            state.copy(
              me = state.me.copy(unreadCount = result?.unreadCount ?: 0),
              assistantUnreadSnapshot = nextSnap,
            )
          }
        }
      }
    }
    val sessionCid = viewedSessionConversationId
    val sessionSnap = sessionCid?.let { summary.byConversation[it] }
    if (sessionSnap != null && sessionSnap.unreadCount > 0 &&
      sessionSnap.conversationId == current.selectedConversationId && !current.historyLoading && !current.chatError) {
      if (sessionSnap.transcriptId != current.historyTranscriptId || sessionSnap.lastSeq > (current.historyLastSeq ?: 0)) {
        if (historyJob?.isActive != true) refreshSelectedHistory(sessionSnap.conversationId)
      } else if (sessionSnap.transcriptId == viewedSessionTranscriptId && sessionSnap.transcriptId == current.historyTranscriptId) {
        val lastSeq = minOf(sessionSnap.lastSeq, current.historyLastSeq ?: 0L)
        if (lastSeq > 0) {
          markConversationRead(sessionSnap.conversationId, sessionSnap.transcriptId, lastSeq)
        }
      }
    }
  } catch (error: CancellationException) { throw error }
  catch (_: Exception) { /* Keep the last server-confirmed count until the next refresh. */ }
}

internal fun GatewayViewModel.openAssistant(remember: Boolean) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  if (mutableState.value.me.agentCreating) return
  assistantJob?.cancel()
  val revision = historyRevision
  mutableState.update { it.copy(restoringHomeChat = !remember, me = it.me.copy(agentCreating = true,
    agentLoading = false, agentError = false)) }
  assistantJob = viewModelScope.launch {
    try {
      val agent = runInterruptible(Dispatchers.IO) { assistantRepository.openOrCreate() }
      if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
      mutableState.update { it.copy(restoringHomeChat = false, me = it.me.copy(agent = agent, agentAvatar = null,
        agentCreating = false, agentError = false)) }
      if (revision == historyRevision) {
        selectConversationScoped(agent.conversationId, null, remember = remember, fallbackToAssistant = false)
        if (remember) mutableState.update { it.copy(chatNavigationId = agent.conversationId) }
      }
      loadConversations()
      if (agent.appearance == "custom") {
        val avatar = runInterruptible(Dispatchers.IO) { loadAssistantAvatar(agent) }
        if (mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.me.agent?.agentId == agent.agentId) mutableState.update {
          it.copy(me = it.me.copy(agentAvatar = avatar))
        }
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(restoringHomeChat = false, me = it.me.copy(agentCreating = false, agentError = true))
      }
    }
  }
}

suspend fun GatewayViewModel.loadAssistantModel(gatewayId: String, conversationId: String): ModelSelection =
  runInterruptible(Dispatchers.IO) {
    val agent = assistantModelTarget(gatewayId, conversationId)
    conversations.modelSelection(conversationId, agent.agentId)
  }

suspend fun GatewayViewModel.saveAssistantModel(gatewayId: String, conversationId: String, model: ConversationModel,
  configVersion: Long?): ModelSelection {
  val selection = runInterruptible(Dispatchers.IO) {
    assistantModelTarget(gatewayId, conversationId)
    val state = mutableState.value
    check(state.selectedConversationId != conversationId ||
      (!state.modelSaving && !state.sending && state.activeRunId == null && state.pendingInput == null))
    conversations.setModel(conversationId, model, configVersion)
  }
  if (mutableState.value.profile?.gatewayId == gatewayId &&
    mutableState.value.selectedConversationId == conversationId) loadModels()
  return selection
}

internal fun GatewayViewModel.assistantModelTarget(gatewayId: String, conversationId: String): AssistantRecord {
  val state = mutableState.value
  check(state.profile?.gatewayId == gatewayId && session.currentProfile()?.gatewayId == gatewayId)
  return requireNotNull(state.me.agent?.takeIf {
    it.state == "ready" && it.conversationId == conversationId
  })
}

suspend fun GatewayViewModel.loadProactivity(): ai.xopc.mobile.gateway.ProactivitySettings {
  val gatewayId = mutableState.value.profile?.gatewayId
  val result = runInterruptible(Dispatchers.IO) { assistantRepository.proactivity() }
  check(mutableState.value.profile?.gatewayId == gatewayId) { "GATEWAY_CHANGED" }
  return result
}

suspend fun GatewayViewModel.saveProactivity(settings: ai.xopc.mobile.gateway.ProactivitySettings): ai.xopc.mobile.gateway.ProactivitySettings {
  val gatewayId = mutableState.value.profile?.gatewayId
  val result = runInterruptible(Dispatchers.IO) { assistantRepository.updateProactivity(settings) }
  check(mutableState.value.profile?.gatewayId == gatewayId) { "GATEWAY_CHANGED" }
  return result
}

suspend fun GatewayViewModel.uploadAssistantAvatar(bytes: ByteArray) {
  val gatewayId = mutableState.value.profile?.gatewayId
  requireNotNull(mutableState.value.me.agent)
  runInterruptible(Dispatchers.IO) { assistantRepository.uploadAvatar(bytes) }
  check(mutableState.value.profile?.gatewayId == gatewayId) { "GATEWAY_CHANGED" }
}

fun GatewayViewModel.loadAssistantVoiceChoices() {
  loadAssistant()
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  viewModelScope.launch {
    val choices = runCatching { runInterruptible(Dispatchers.IO) {
      assistantRepository.voiceChoices()
    } }.getOrNull()
    if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
      it.copy(me = it.me.copy(agentVoiceChoices = choices))
    }
  }
}

fun GatewayViewModel.updateAssistantProfile(name: String, appearance: String,
  voiceId: String?, openingGreetingEnabled: Boolean, callEngine: String) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  val agent = mutableState.value.me.agent?.takeIf { it.state == "ready" } ?: return
  if (mutableState.value.me.agentProfileSaving) return
  mutableState.update { it.copy(me = it.me.copy(agentProfileSaving = true,
    agentProfileError = false)) }
  viewModelScope.launch {
    try {
      val route = mutableState.value.me.agentVoiceChoices
      val voice = if (route == null || voiceId == null || voiceId == agent.voicePreference?.voice ||
          (voiceId.isEmpty() && agent.voicePreference?.voice == "default")) agent.voicePreference
        else if (voiceId.isEmpty()) null
        else AssistantVoicePreference(route.provider, route.model, voiceId)
      val updated = runInterruptible(Dispatchers.IO) {
        assistantRepository.updateProfile(agent, name, appearance, voice, openingGreetingEnabled, callEngine)
      }
      if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
      mutableState.update { it.copy(me = it.me.copy(agent = updated,
        agentProfileSaving = false, agentProfileError = false)) }
      if (updated.appearance == "custom") {
        val avatar = runInterruptible(Dispatchers.IO) { loadAssistantAvatar(updated) }
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(me = it.me.copy(agentAvatar = avatar))
        }
      } else mutableState.update { it.copy(me = it.me.copy(agentAvatar = null)) }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(me = it.me.copy(agentProfileSaving = false, agentProfileError = true))
      }
    }
  }
}

internal fun GatewayViewModel.loadAssistantAvatar(agent: AssistantRecord): Bitmap? = runCatching {
  val bytes = assistantRepository.avatar(agent) ?: return null
  val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
  BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
  require(bounds.outWidth in 1..1024 && bounds.outHeight in 1..1024) { "INVALID_ASSISTANT_AVATAR" }
  BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
}.getOrNull()


suspend fun GatewayViewModel.createVoiceCall(conversationId: String, mode: String, logicalCallId: String, recovery: Boolean): VoiceCallConnection =
  runInterruptible(Dispatchers.IO) {
    require(mode == "auto" || mode == "natural" || mode == "assistant") { "INVALID_VOICE_MODE" }
    conversations.materializeForVoice(conversationId)
    val body = voiceConversationRequest(conversationId, mode,
      if (java.util.Locale.getDefault().language == "zh") "zh" else "en", logicalCallId, recovery).toString()
    val result = org.json.JSONObject(session.request("/api/voice/realtime/sessions?include=timingMetrics", "POST", body))
      .getJSONObject("payload")
    val timing = result.optJSONArray("timingMetrics")
    val timingMetrics = (0 until (timing?.length() ?: 0)).map { timing!!.getString(it) }
    require(result.getInt("protocolVersion") == 3 &&
      result.getJSONObject("inputFormat").getInt("sampleRate") == 16_000 &&
      result.getString("websocketPath") == "/api/voice/realtime/v3/ws") { "UNSUPPORTED_VOICE_SESSION" }
    val auth = session.voiceAuth()
    VoiceCallConnection(result.getString("sessionId"), result.getString("ticket"),
      result.getString("websocketPath"), result.getInt("connectionEpoch"), auth.origin,
      auth.bearer, result.getJSONObject("limits").getLong("maxSessionMs"),
      result.getJSONObject("route").getString("engine"), result.optBoolean("bargeIn", true), timingMetrics,
      result.optJSONObject("openingGreeting")?.takeIf { it.optBoolean("accepted") }?.optString("greetingResponseId")?.takeIf { it.isNotBlank() })
  }

suspend fun GatewayViewModel.cancelVoiceCall(call: VoiceCallConnection) = runInterruptible(Dispatchers.IO) {
  val body = org.json.JSONObject().put("sessionId", call.sessionId).put("ticket", call.ticket)
  session.cancelVoiceCall(call, body.toString())
  Unit
}

suspend fun GatewayViewModel.respondToVoiceClarification(requestId: String, version: Int,
  action: String, submissionJson: String) = runInterruptible(Dispatchers.IO) {
  require(requestId.matches(Regex("[A-Za-z0-9_-]{1,160}")) && version > 0)
  val body = org.json.JSONObject(submissionJson)
  require(body.getString("action") == action && body.getInt("expectedVersion") == version)
  session.request("/api/clarifications/$requestId/responses", "POST", body.toString())
  Unit
}

suspend fun GatewayViewModel.pendingVoiceApproval(conversationId: String): VoiceApproval? =
  runInterruptible(Dispatchers.IO) {
    require(conversationId.matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_CONVERSATION_ID" }
    val rows = org.json.JSONObject(session.request(
      "/api/connectors/approvals?status=pending&conversationId=$conversationId"))
      .getJSONObject("payload").getJSONArray("approvals")
    (0 until rows.length()).asSequence().map(rows::getJSONObject).firstOrNull { row ->
      row.optString("conversationId") == conversationId && row.optString("status") == "pending" &&
        runCatching { java.time.Instant.parse(row.getString("expiresAt"))
          .isAfter(java.time.Instant.now()) }.getOrDefault(false)
    }?.let { VoiceApproval(it.getString("id"), it.optString("actionId"), conversationId) }
  }

suspend fun GatewayViewModel.respondToVoiceApproval(approval: VoiceApproval, allow: Boolean) =
  runInterruptible(Dispatchers.IO) {
    val body = org.json.JSONObject().put("id", approval.id)
      .put("decision", if (allow) "approved" else "denied")
      .put("conversationId", approval.conversationId)
    session.request("/api/connectors/approvals/respond", "POST", body.toString())
    Unit
  }

