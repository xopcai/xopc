package ai.xopc.mobile.ui.main

import org.json.JSONObject


import ai.xopc.mobile.gateway.VoiceCallConnection
import ai.xopc.mobile.gateway.VoiceClientCapabilities
import ai.xopc.mobile.gateway.parseVoiceSessionResponseV4
import ai.xopc.mobile.gateway.voiceConversationRequest
import ai.xopc.mobile.gateway.ChatScheduleRepository
import ai.xopc.mobile.gateway.ConversationUnreadItem
import ai.xopc.mobile.gateway.ConversationUnreadSummary
import ai.xopc.mobile.gateway.ConversationModel
import ai.xopc.mobile.gateway.ModelSelection
import ai.xopc.mobile.gateway.AssistantRecord
import android.app.Application
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.lifecycle.viewModelScope
import java.io.File
import java.security.MessageDigest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.isActive
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.update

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
      val cachedAvatar = if (agent?.appearance == "custom") {
        resolveCachedAssistantAvatar(gatewayId, agent.agentId)
      } else null
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update { state ->
        val kept = if (agent?.appearance == "custom") {
          cachedAvatar ?: state.me.agentAvatar.takeIf { state.me.agent?.agentId == agent.agentId }
        } else null
        state.copy(me = state.me.copy(
          agent = agent,
          agentAvatar = kept,
          agentAvatarLoading = agent?.appearance == "custom" && kept == null,
          agentLoading = false,
        ))
      }
      if (agent?.appearance == "custom") {
        val avatarGen = assistantAvatarGeneration
        val avatar = runInterruptible(Dispatchers.IO) { loadAndCacheAssistantAvatar(gatewayId, agent, avatarGen) }
        if (avatarGen == assistantAvatarGeneration &&
          mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.me.agent?.agentId == agent.agentId) mutableState.update { state ->
          state.copy(me = state.me.copy(
            agentAvatar = avatar ?: state.me.agentAvatar,
            agentAvatarLoading = false,
          ))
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
  if (eventName == "session.updated" || eventName == "session.created" || eventName == "session.deleted" || eventName == "project.updated") {
    if (eventName == "session.updated") {
      val cid = data.optString("key").ifBlank { data.optString("conversationId") }
      val name = data.optString("name").trim()
      if (cid.isNotBlank() && name.isNotBlank()) {
        applySidebarTitlePatch(cid, name)
      }
    }
    scheduleSidebarRefresh()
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
        refreshBrowserInteractions()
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
      scheduleSidebarRefresh()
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
    if (reason in setOf("assistant_reply", "proactive", "task_result", "deleted", "archived", "reset")) {
      scheduleSidebarRefresh()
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

internal fun GatewayViewModel.openAssistant(remember: Boolean, initialDraft: String? = null) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  if (mutableState.value.me.agentCreating) return
  assistantJob?.cancel()
  val revision = historyRevision
  val draftSeed = initialDraft?.takeIf(String::isNotBlank)
  mutableState.update { it.copy(restoringHomeChat = !remember, me = it.me.copy(agentCreating = true,
    agentLoading = false, agentError = false)) }
  assistantJob = viewModelScope.launch {
    try {
      val agent = runInterruptible(Dispatchers.IO) {
        val opened = assistantRepository.openOrCreate()
        if (draftSeed != null) {
          conversations.saveComposerDraft(opened.conversationId, draftSeed)
        }
        opened
      }
      if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
      assistantOpenConnectionError = false
      val cachedAvatar = if (agent.appearance == "custom") {
        resolveCachedAssistantAvatar(gatewayId, agent.agentId)
      } else null
      mutableState.update { state ->
        val kept = if (agent.appearance == "custom") {
          cachedAvatar ?: state.me.agentAvatar.takeIf { state.me.agent?.agentId == agent.agentId }
        } else null
        state.copy(
          restoringHomeChat = false,
          me = state.me.copy(
            agent = agent,
            agentAvatar = kept,
            agentAvatarLoading = agent.appearance == "custom" && kept == null,
            agentCreating = false,
            agentError = false,
          ),
        )
      }
      if (revision == historyRevision) {
        selectConversationScoped(
          agent.conversationId,
          null,
          remember = remember,
          fallbackToAssistant = false,
          initialDraft = draftSeed.orEmpty(),
        )
        if (remember) {
          rememberChatTab(MobileTab.Ada)
          mutableState.update { it.copy(chatNavigationId = agent.conversationId) }
        }
      }
      loadConversations()
      if (agent.appearance == "custom") {
        val avatarGen = assistantAvatarGeneration
        val avatar = runInterruptible(Dispatchers.IO) { loadAndCacheAssistantAvatar(gatewayId, agent, avatarGen) }
        if (avatarGen == assistantAvatarGeneration &&
          mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.me.agent?.agentId == agent.agentId) mutableState.update { state ->
          state.copy(me = state.me.copy(
            agentAvatar = avatar ?: state.me.agentAvatar,
            agentAvatarLoading = false,
          ))
        }
      }
    } catch (error: CancellationException) { throw error }
    catch (error: Exception) {
      android.util.Log.w("GatewayViewModel", "Failed to open assistant (${error.javaClass.simpleName}: ${error.message})")
      if (mutableState.value.profile?.gatewayId == gatewayId) {
        assistantOpenConnectionError = error.isChatConnectionError()
        mutableState.update {
          it.copy(restoringHomeChat = false, me = it.me.copy(agentCreating = false, agentError = true))
        }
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
  val agent = requireNotNull(mutableState.value.me.agent)
  val uploaded = runInterruptible(Dispatchers.IO) {
    assistantRepository.uploadAvatar(bytes)
    assistantAvatarGeneration++
    decodeAssistantAvatarBitmap(bytes)?.also { bitmap ->
      if (!gatewayId.isNullOrBlank()) {
        storeAssistantAvatar(gatewayId, agent.agentId, bitmap)
        writeDiskAssistantAvatar(gatewayId, agent.agentId, bytes)
      }
    }
  }
  check(mutableState.value.profile?.gatewayId == gatewayId) { "GATEWAY_CHANGED" }
  if (uploaded != null) {
    mutableState.update { state ->
      if (state.profile?.gatewayId == gatewayId && state.me.agent?.agentId == agent.agentId) {
        state.copy(me = state.me.copy(agentAvatar = uploaded, agentAvatarLoading = false))
      } else {
        state
      }
    }
  }
}

fun GatewayViewModel.loadAssistantVoiceSettings() {
  loadAssistant()
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  mutableState.update {
    it.copy(me = it.me.copy(bosonVoiceLoading = true, bosonVoiceError = false))
  }
  viewModelScope.launch {
    try {
      val settings = runInterruptible(Dispatchers.IO) {
        assistantRepository.bosonVoiceSettings()
      }
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(me = it.me.copy(
          bosonVoiceSettings = settings,
          bosonVoiceLoading = false,
          bosonVoiceError = false,
        ))
      }
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(me = it.me.copy(bosonVoiceLoading = false, bosonVoiceError = true))
      }
    }
  }
}

fun GatewayViewModel.updateAssistantProfile(
  name: String,
  appearance: String,
  naturalModel: String?,
  higgsVoice: String?,
) {
  updateAssistantProfileInternal(name, appearance, naturalModel, higgsVoice, messageReactionsEnabled = null)
}

fun GatewayViewModel.updateAssistantMessageReactions(enabled: Boolean) {
  val agent = mutableState.value.me.agent?.takeIf { it.state == "ready" } ?: return
  updateAssistantProfileInternal(
    name = agent.displayName,
    appearance = agent.appearance,
    naturalModel = agent.naturalModel,
    higgsVoice = agent.higgsVoice,
    messageReactionsEnabled = enabled,
  )
}

private fun GatewayViewModel.updateAssistantProfileInternal(
  name: String,
  appearance: String,
  naturalModel: String?,
  higgsVoice: String?,
  messageReactionsEnabled: Boolean?,
) {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return
  val agent = mutableState.value.me.agent?.takeIf { it.state == "ready" } ?: return
  if (mutableState.value.me.agentProfileSaving) return
  mutableState.update { it.copy(me = it.me.copy(agentProfileSaving = true,
    agentProfileError = false)) }
  viewModelScope.launch {
    try {
      val updated = runInterruptible(Dispatchers.IO) {
        assistantRepository.updateProfile(agent, name, appearance, naturalModel, higgsVoice, messageReactionsEnabled)
      }
      if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
      val cachedAvatar = if (updated.appearance == "custom") {
        resolveCachedAssistantAvatar(gatewayId, updated.agentId)
      } else null
      mutableState.update { state ->
        val kept = if (updated.appearance == "custom") {
          cachedAvatar ?: state.me.agentAvatar.takeIf { state.me.agent?.agentId == updated.agentId }
        } else null
        state.copy(me = state.me.copy(
          agent = updated,
          agentAvatar = kept,
          agentAvatarLoading = updated.appearance == "custom" && kept == null,
          agentProfileSaving = false,
          agentProfileError = false,
        ))
      }
      if (updated.appearance == "custom") {
        val avatarGen = assistantAvatarGeneration
        val avatar = runInterruptible(Dispatchers.IO) { loadAndCacheAssistantAvatar(gatewayId, updated, avatarGen) }
        if (avatarGen == assistantAvatarGeneration &&
          mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.me.agent?.agentId == updated.agentId) mutableState.update { state ->
          state.copy(me = state.me.copy(
            agentAvatar = avatar ?: state.me.agentAvatar,
            agentAvatarLoading = false,
          ))
        }
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) {
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(me = it.me.copy(agentProfileSaving = false, agentProfileError = true))
      }
    }
  }
}

suspend fun GatewayViewModel.resetAssistantConversation(): Boolean {
  val gatewayId = mutableState.value.profile?.gatewayId ?: return false
  val agent = mutableState.value.me.agent?.takeIf { it.state == "ready" } ?: return false
  val updated = runInterruptible(Dispatchers.IO) {
    assistantRepository.resetConversation(agent.transcriptId)
  }
  if (mutableState.value.profile?.gatewayId != gatewayId) return false
  if (updated != null) {
    mutableState.update { it.copy(me = it.me.copy(agent = updated)) }
  }
  cachedChatSnapshots.remove(agent.conversationId)
  if (mutableState.value.selectedConversationId == agent.conversationId) {
    mutableState.update { it.copy(messages = emptyList()) }
  }
  return true
}

suspend fun GatewayViewModel.loadAssistantApprovalPolicy(conversationId: String): ai.xopc.mobile.gateway.SessionInteractionPolicy {
  val gatewayId = mutableState.value.profile?.gatewayId
  val result = runInterruptible(Dispatchers.IO) { conversations.interactionPolicy(conversationId) }
  check(mutableState.value.profile?.gatewayId == gatewayId) { "GATEWAY_CHANGED" }
  return result
}

suspend fun GatewayViewModel.saveAssistantApprovalPolicy(
  conversationId: String,
  approvalTier: String?,
  mode: String?,
): ai.xopc.mobile.gateway.SessionInteractionPolicy {
  val gatewayId = mutableState.value.profile?.gatewayId
  val result = runInterruptible(Dispatchers.IO) {
    conversations.updateInteractionPolicy(conversationId, approvalTier = approvalTier, mode = mode)
  }
  check(mutableState.value.profile?.gatewayId == gatewayId) { "GATEWAY_CHANGED" }
  return result
}

internal fun decodeAssistantAvatarBitmap(bytes: ByteArray): Bitmap? = runCatching {
  if (bytes.isEmpty() || bytes.size > 512 * 1024) return null
  val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
  BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
  require(bounds.outWidth in 1..1024 && bounds.outHeight in 1..1024) { "INVALID_ASSISTANT_AVATAR" }
  BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
}.getOrNull()

internal fun GatewayViewModel.loadAssistantAvatar(agent: AssistantRecord): Bitmap? = runCatching {
  val bytes = assistantRepository.avatar(agent) ?: return null
  decodeAssistantAvatarBitmap(bytes)
}.getOrNull()

private fun GatewayViewModel.assistantAvatarCacheDir(): File =
  File(getApplication<Application>().cacheDir, "agent-avatars")

private fun GatewayViewModel.assistantAvatarCacheFile(gatewayId: String, agentId: String): File {
  val digest = MessageDigest.getInstance("SHA-256")
    .digest("$gatewayId:$agentId".toByteArray(Charsets.UTF_8))
    .joinToString("") { "%02x".format(it) }
  return File(assistantAvatarCacheDir(), "$digest.img")
}

internal fun GatewayViewModel.readDiskAssistantAvatar(gatewayId: String, agentId: String): Bitmap? {
  if (gatewayId.isBlank() || agentId.isBlank()) return null
  return try {
    val file = assistantAvatarCacheFile(gatewayId, agentId)
    if (!file.isFile) return null
    val bytes = file.readBytes()
    decodeAssistantAvatarBitmap(bytes)?.also { storeAssistantAvatar(gatewayId, agentId, it) }
  } catch (error: InterruptedException) {
    throw error
  } catch (error: CancellationException) {
    throw error
  } catch (_: Exception) {
    null
  }
}

internal fun GatewayViewModel.writeDiskAssistantAvatar(gatewayId: String, agentId: String, bytes: ByteArray) {
  try {
    if (gatewayId.isBlank() || agentId.isBlank() || bytes.isEmpty() || bytes.size > 512 * 1024) return
    val dir = assistantAvatarCacheDir()
    if (!dir.exists()) dir.mkdirs()
    val target = assistantAvatarCacheFile(gatewayId, agentId)
    val tmp = File(dir, "${target.name}.tmp")
    tmp.writeBytes(bytes)
    if (!tmp.renameTo(target)) {
      target.writeBytes(bytes)
      tmp.delete()
    }
  } catch (error: InterruptedException) {
    throw error
  } catch (error: CancellationException) {
    throw error
  } catch (_: Exception) {
    // Best-effort disk cache.
  }
}

internal fun GatewayViewModel.clearDiskAssistantAvatars() {
  assistantAvatarGeneration++
  runCatching { assistantAvatarCacheDir().deleteRecursively() }
}

private suspend fun GatewayViewModel.resolveCachedAssistantAvatar(gatewayId: String, agentId: String): Bitmap? {
  cachedAssistantAvatar(gatewayId, agentId)?.let { return it }
  return runInterruptible(Dispatchers.IO) { readDiskAssistantAvatar(gatewayId, agentId) }
}

private fun GatewayViewModel.loadAndCacheAssistantAvatar(
  gatewayId: String,
  agent: AssistantRecord,
  expectedGeneration: Int,
): Bitmap? = try {
  val bytes = assistantRepository.avatar(agent)
  if (bytes == null) {
    null
  } else {
    val bitmap = decodeAssistantAvatarBitmap(bytes)
    if (bitmap != null && expectedGeneration == assistantAvatarGeneration) {
      storeAssistantAvatar(gatewayId, agent.agentId, bitmap)
      writeDiskAssistantAvatar(gatewayId, agent.agentId, bytes)
    }
    bitmap
  }
} catch (error: InterruptedException) {
  throw error
} catch (error: CancellationException) {
  throw error
} catch (_: Exception) {
  null
}


suspend fun GatewayViewModel.createVoiceCall(conversationId: String): VoiceCallConnection =
  runInterruptible(Dispatchers.IO) {
    conversations.materializeForVoice(conversationId)
    val hardwareAec = RealtimeVoiceController.detectHardwareAecAvailable()
    val capabilities = VoiceClientCapabilities(hardwareAec = hardwareAec)
    val preferQuicOpus = session.supportsP2pQuicVoice()
    val body = voiceConversationRequest(
      conversationId = conversationId,
      language = if (java.util.Locale.getDefault().language == "zh") "zh" else "en",
      hardwareAec = hardwareAec,
      preferQuicOpus = preferQuicOpus,
    ).toString()
    val result = org.json.JSONObject(session.request("/api/voice/realtime/sessions?include=timingMetrics", "POST", body))
      .getJSONObject("payload")
    val auth = session.voiceAuth()
    parseVoiceSessionResponseV4(
      payload = result,
      origin = auth.origin,
      bearer = auth.bearer,
      clientCapabilities = capabilities,
    )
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

