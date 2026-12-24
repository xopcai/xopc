package ai.xopc.mobile.ui.main

import android.content.Context
import ai.xopc.mobile.gateway.GatewaySession
import ai.xopc.mobile.gateway.RealtimeClient
import ai.xopc.mobile.gateway.RunStreamEvent
import ai.xopc.mobile.gateway.SideChatEndedReason
import ai.xopc.mobile.gateway.SideChatMessageRow
import ai.xopc.mobile.gateway.SideChatPresentation
import ai.xopc.mobile.gateway.SideChatRealtimeEvent
import ai.xopc.mobile.gateway.SideChatRepository
import ai.xopc.mobile.gateway.SideChatSelection
import ai.xopc.mobile.gateway.SideChatView
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

data class SideChatUiState(
  val items: List<SideChatView> = emptyList(),
  val limit: Int = 100,
  val openId: String? = null,
  val sheetOpen: Boolean = false,
  val quotaSheetOpen: Boolean = false,
  val quotaError: String? = null,
  val creating: Boolean = false,
  val clockOffsetMs: Long = 0L,
  val rowsById: Map<String, List<SideChatMessageRow>> = emptyMap(),
  val liveTextById: Map<String, String> = emptyMap(),
  val draftsById: Map<String, String> = emptyMap(),
  val endedById: Map<String, SideChatEndedReason> = emptyMap(),
  val promotedById: Map<String, String> = emptyMap(),
  val unreadIds: Set<String> = emptySet(),
  val sendingIds: Set<String> = emptySet(),
  val stoppingIds: Set<String> = emptySet(),
  val errorById: Map<String, String> = emptyMap(),
) {
  val activeItems: List<SideChatView>
    get() = items.filter { it.id !in endedById }

  fun itemsForParent(parentId: String?): List<SideChatView> {
    if (parentId.isNullOrBlank()) return emptyList()
    return SideChatPresentation.sortForCollar(items.filter { it.parentConversationId == parentId }, unreadIds)
  }

  fun hasAttentionForParent(parentId: String?): Boolean {
    if (parentId.isNullOrBlank()) return false
    return items.any { it.parentConversationId == parentId && it.id !in endedById && it.needsAttention }
  }

  fun rowsFor(id: String): List<SideChatMessageRow> {
    val base = rowsById[id].orEmpty()
    val live = liveTextById[id].orEmpty()
    return if (live.isNotEmpty()) {
      base + SideChatMessageRow(id = "live:$id", role = "assistant", text = live, isStreaming = true)
    } else base
  }

  fun isEmpty(id: String): Boolean {
    val item = items.firstOrNull { it.id == id }
    return rowsFor(id).isEmpty() && draftsById[id].orEmpty().isBlank() &&
      (item?.messageCount ?: 0) == 0 && item?.isRunning != true
  }
}

internal class SideChatController(
  context: Context,
  private val session: GatewaySession,
  private val realtime: RealtimeClient,
  private val scope: CoroutineScope,
) {
  private val repo = SideChatRepository(context, session)
  private val mutableState = MutableStateFlow(SideChatUiState())
  val state = mutableState.asStateFlow()

  private var gatewayScope = ""
  private var pendingCreateAfterQuota: Pair<String, List<SideChatSelection>>? = null
  private val subscribedTopics = mutableSetOf<String>()
  private var heartbeatJob: Job? = null

  init {
    scope.launch {
      realtime.sideChatEvents.collect { event -> handleRealtimeEvent(event) }
    }
  }

  fun reset() {
    heartbeatJob?.cancel()
    heartbeatJob = null
    subscribedTopics.toList().forEach { realtime.unsubscribeExtraTopic(it) }
    subscribedTopics.clear()
    pendingCreateAfterQuota = null
    mutableState.value = SideChatUiState()
  }

  private fun checkGatewayScope() {
    val current = session.currentProfile()?.gatewayId.orEmpty()
    if (current.isNotEmpty() && gatewayScope.isNotEmpty() && current != gatewayScope) {
      reset()
    }
    if (current.isNotEmpty()) gatewayScope = current
  }

  fun setDraft(id: String, text: String) {
    mutableState.update { it.copy(draftsById = it.draftsById + (id to text)) }
  }

  fun openSheet(id: String) {
    mutableState.update {
      it.copy(openId = id, sheetOpen = true, unreadIds = it.unreadIds - id)
    }
    syncSubscriptions()
    if (id !in mutableState.value.endedById) {
      refreshDetail(id)
    }
  }

  fun collapseSheet() {
    if (!mutableState.value.sheetOpen) return
    mutableState.update { it.copy(sheetOpen = false) }
    syncSubscriptions()
  }

  fun closeQuotaSheet() {
    if (!mutableState.value.quotaSheetOpen && mutableState.value.quotaError == null && pendingCreateAfterQuota == null) return
    pendingCreateAfterQuota = null
    mutableState.update { it.copy(quotaSheetOpen = false, quotaError = null) }
  }

  fun syncAll() {
    checkGatewayScope()
    if (session.currentProfile() == null) return
    scope.launch {
      val result = runCatching { withContext(Dispatchers.IO) { repo.list() } }.getOrNull() ?: return@launch
      val offset = SideChatPresentation.parseIsoMs(result.serverNow)?.let { it - System.currentTimeMillis() }
      mutableState.update { prev ->
        val incomingIds = result.sideChats.map { it.id }.toSet()
        val merged = result.sideChats.toMutableList()
        val ended = prev.endedById.toMutableMap()
        for (old in prev.items) {
          if (old.id in incomingIds) continue
          if (old.id in ended || (prev.sheetOpen && prev.openId == old.id)) {
            if (old.id !in ended) ended[old.id] = SideChatEndedReason.UNAVAILABLE
            merged.add(old)
          }
        }
        prev.copy(
          items = merged,
          limit = result.limit.coerceAtLeast(1),
          clockOffsetMs = offset ?: prev.clockOffsetMs,
          endedById = ended,
        )
      }
      syncSubscriptions()
      syncHeartbeat()
    }
  }

  fun createAndOpen(parentConversationId: String, selections: List<SideChatSelection> = emptyList()) {
    checkGatewayScope()
    if (parentConversationId.isBlank() || mutableState.value.creating) return
    mutableState.update { it.copy(creating = true) }
    scope.launch {
      try {
        val created = withContext(Dispatchers.IO) { repo.create(parentConversationId, selections) }
        upsertItem(created)
        mutableState.update {
          it.copy(
            creating = false,
            rowsById = it.rowsById + (created.id to emptyList()),
            openId = created.id,
            sheetOpen = true,
            unreadIds = it.unreadIds - created.id,
          )
        }
        syncSubscriptions()
        syncHeartbeat()
      } catch (error: Throwable) {
        val info = SideChatPresentation.parseHttpError(error)
        if (info.code == "LIMIT_REACHED") {
          pendingCreateAfterQuota = parentConversationId to selections
          mutableState.update { it.copy(creating = false, quotaSheetOpen = true, quotaError = null) }
          syncAll()
        } else {
          mutableState.update { it.copy(creating = false) }
        }
      }
    }
  }

  fun refreshDetail(id: String) {
    if (id in mutableState.value.endedById) return
    scope.launch {
      try {
        val (detail, msgs) = withContext(Dispatchers.IO) {
          repo.get(id) to repo.getMessages(id)
        }
        if (id in mutableState.value.endedById) return@launch
        upsertItem(detail)
        mutableState.update { prev ->
          prev.copy(
            rowsById = prev.rowsById + (id to msgs),
            liveTextById = if (!detail.isRunning) prev.liveTextById - id else prev.liveTextById,
            errorById = prev.errorById - id,
          )
        }
        syncSubscriptions()
      } catch (error: Throwable) {
        handleMutationError(id, error)
      }
    }
  }

  private val sendMutexById = mutableMapOf<String, Mutex>()
  private val sendInFlightById = mutableMapOf<String, Int>()

  private fun freezeLiveText(prev: SideChatUiState, id: String): SideChatUiState {
    val live = prev.liveTextById[id].orEmpty()
    if (live.isBlank()) return prev.copy(liveTextById = prev.liveTextById - id)
    val frozen = SideChatMessageRow(id = "live-frozen-${UUID.randomUUID()}", role = "assistant", text = live)
    return prev.copy(
      liveTextById = prev.liveTextById - id,
      rowsById = prev.rowsById + (id to (prev.rowsById[id].orEmpty() + frozen)),
    )
  }

  fun sendMessage(id: String) {
    val snap = mutableState.value
    val item = snap.items.firstOrNull { it.id == id } ?: return
    if (id in snap.endedById) return
    val rawDraft = snap.draftsById[id].orEmpty()
    val content = rawDraft.trim()
    if (content.isEmpty()) return

    val clientMessageId = "sc-and-${UUID.randomUUID()}"
    val optimistic = SideChatMessageRow(id = clientMessageId, role = "user", text = content)
    sendInFlightById[id] = (sendInFlightById[id] ?: 0) + 1
    mutableState.update { prev ->
      val frozen = freezeLiveText(prev, id)
      frozen.copy(
        draftsById = frozen.draftsById + (id to ""),
        sendingIds = frozen.sendingIds + id,
        errorById = frozen.errorById - id,
        rowsById = frozen.rowsById + (id to (frozen.rowsById[id].orEmpty() + optimistic)),
        items = frozen.items.map { if (it.id == id && it.preview.isNullOrBlank()) it.copy(preview = content.take(80)) else it },
      )
    }

    val mutex = sendMutexById.getOrPut(id) { Mutex() }
    scope.launch {
      mutex.withLock {
        try {
          val latest = mutableState.value.items.firstOrNull { it.id == id }
          if (latest == null || id in mutableState.value.endedById) return@withLock
          val isSteer = latest.isRunning
          val result = withContext(Dispatchers.IO) {
            repo.sendInput(id, content, if (isSteer) "steer" else "next", clientMessageId)
          }
          mutableState.update { prev ->
            prev.copy(
              items = prev.items.map {
                if (it.id == id) it.copy(status = "running", runId = result.runId, clarification = null, expiresAt = null)
                else it
              },
            )
          }
          syncSubscriptions()
        } catch (error: Throwable) {
          mutableState.update { prev ->
            val cur = prev.draftsById[id].orEmpty()
            val restored = if (cur.isEmpty()) rawDraft else "$rawDraft\n$cur"
            prev.copy(
              draftsById = prev.draftsById + (id to restored),
              rowsById = prev.rowsById + (id to prev.rowsById[id].orEmpty().filterNot { it.id == clientMessageId }),
            )
          }
          handleMutationError(id, error)
        } finally {
          val remaining = ((sendInFlightById[id] ?: 1) - 1).coerceAtLeast(0)
          sendInFlightById[id] = remaining
          if (remaining == 0) {
            mutableState.update { it.copy(sendingIds = it.sendingIds - id) }
          }
        }
      }
    }
  }

  fun abort(id: String) {
    val item = mutableState.value.items.firstOrNull { it.id == id } ?: return
    if (id in mutableState.value.stoppingIds) return
    mutableState.update { it.copy(stoppingIds = it.stoppingIds + id) }
    scope.launch {
      try {
        withContext(Dispatchers.IO) { repo.abort(id, item.runId) }
      } catch (error: Throwable) {
        handleMutationError(id, error)
      } finally {
        mutableState.update { it.copy(stoppingIds = it.stoppingIds - id) }
      }
    }
  }

  fun updateConfig(id: String, agentId: String? = null, modelRef: String? = null, thinkingLevel: String? = null) {
    if (id in mutableState.value.endedById) return
    scope.launch {
      try {
        val updated = withContext(Dispatchers.IO) { repo.patchConfig(id, agentId, modelRef, thinkingLevel) }
        upsertItem(updated)
      } catch (error: Throwable) {
        handleMutationError(id, error)
      }
    }
  }

  fun extend(id: String, onResult: (Boolean) -> Unit = {}) {
    if (id in mutableState.value.endedById) return
    scope.launch {
      try {
        val updated = withContext(Dispatchers.IO) { repo.extend(id) }
        upsertItem(updated)
        onResult(true)
      } catch (error: Throwable) {
        handleMutationError(id, error)
        onResult(false)
      }
    }
  }

  fun promote(id: String, onPromoted: (String) -> Unit) {
    val existing = mutableState.value.promotedById[id]
    if (existing != null) {
      onPromoted(existing)
      return
    }
    scope.launch {
      try {
        val result = withContext(Dispatchers.IO) { repo.promote(id) }
        mutableState.update { prev ->
          prev.copy(
            promotedById = prev.promotedById + (id to result.conversationId),
            endedById = prev.endedById + (id to SideChatEndedReason.PROMOTED),
            liveTextById = prev.liveTextById - id,
          )
        }
        syncSubscriptions()
        syncHeartbeat()
        onPromoted(result.conversationId)
      } catch (error: Throwable) {
        handleMutationError(id, error)
      }
    }
  }

  fun dispose(id: String, retryPendingIfUnderLimit: Boolean = false) {
    val alreadyEnded = id in mutableState.value.endedById
    scope.launch {
      try {
        if (!alreadyEnded) {
          withContext(Dispatchers.IO) { repo.dispose(id) }
        }
        removeCompletely(id)
        if (retryPendingIfUnderLimit && mutableState.value.activeItems.size < mutableState.value.limit) {
          retryPendingCreate()
        }
      } catch (error: Throwable) {
        val info = SideChatPresentation.parseHttpError(error)
        if (info.status == 404 || info.status == 410) {
          removeCompletely(id)
          if (retryPendingIfUnderLimit && mutableState.value.activeItems.size < mutableState.value.limit) {
            retryPendingCreate()
          }
        } else {
          mutableState.update { it.copy(errorById = it.errorById + (id to info.message)) }
        }
      }
    }
  }

  fun clearAllIdle(retryPendingIfUnderLimit: Boolean = false) {
    val idleIds = mutableState.value.activeItems.filter { !it.isRunning && !it.needsAttention }.map { it.id }
    scope.launch {
      for (id in idleIds) {
        runCatching { withContext(Dispatchers.IO) { repo.dispose(id) } }
        removeCompletely(id)
      }
      if (retryPendingIfUnderLimit && mutableState.value.activeItems.size < mutableState.value.limit) {
        retryPendingCreate()
      }
    }
  }

  fun recreateFromEnded(oldId: String) {
    val old = mutableState.value.items.firstOrNull { it.id == oldId } ?: return
    val oldDraft = mutableState.value.draftsById[oldId].orEmpty()
    removeCompletely(oldId)
    scope.launch {
      try {
        val created = withContext(Dispatchers.IO) { repo.create(old.parentConversationId) }
        upsertItem(created)
        mutableState.update {
          it.copy(
            rowsById = it.rowsById + (created.id to emptyList()),
            draftsById = if (oldDraft.isNotEmpty()) it.draftsById + (created.id to oldDraft) else it.draftsById,
            openId = created.id,
            sheetOpen = true,
          )
        }
        syncSubscriptions()
        syncHeartbeat()
      } catch (error: Throwable) {
        handleMutationError(oldId, error)
      }
    }
  }

  private fun retryPendingCreate() {
    val pending = pendingCreateAfterQuota ?: return
    pendingCreateAfterQuota = null
    mutableState.update { it.copy(quotaSheetOpen = false, quotaError = null) }
    createAndOpen(pending.first, pending.second)
  }

  private fun handleRealtimeEvent(event: SideChatRealtimeEvent) {
    if (event.topic.startsWith("side-chat:")) {
      val sideChatId = event.topic.substringAfterLast(':')
      if (event.event == "expired" && sideChatId.isNotEmpty()) {
        val reason = if (event.data?.optString("reason") == "waiting") SideChatEndedReason.WAITING else SideChatEndedReason.IDLE
        markEnded(sideChatId, reason)
      }
      return
    }
    if (!event.topic.startsWith("run:")) return
    val runId = event.topic.removePrefix("run:")
    val snap = mutableState.value
    val owner = snap.items.firstOrNull { it.runId == runId && it.id !in snap.endedById } ?: return
    val id = owner.id
    val payload = event.data?.optJSONObject("payload")

    if (!(snap.sheetOpen && snap.openId == id)) {
      mutableState.update { it.copy(unreadIds = it.unreadIds + id) }
    }
    when (event.event) {
      "assistant_delta" -> {
        val delta = payload?.optString("delta").orEmpty()
        if (delta.isNotEmpty()) {
          mutableState.update { prev ->
            prev.copy(liveTextById = prev.liveTextById + (id to (prev.liveTextById[id].orEmpty() + delta)))
          }
        }
      }
      "user_message" -> {
        val userMsg = RunStreamEvent.parseUserMessage(payload?.optJSONObject("message"))
        if (userMsg != null) {
          mutableState.update { prev ->
            val frozen = freezeLiveText(prev, id)
            val cid = userMsg.clientMessageId
            if (!cid.isNullOrBlank() && frozen.rowsById[id].orEmpty().any { it.id == cid }) {
              frozen
            } else {
              val trimmed = userMsg.text.trim().ifEmpty {
                userMsg.media.mapNotNull { it.name.trim().takeIf(String::isNotEmpty) }.joinToString("\n")
              }
              if (trimmed.isEmpty()) frozen
              else {
                val rowId = cid ?: "sc-steer-${UUID.randomUUID()}"
                frozen.copy(
                  rowsById = frozen.rowsById + (id to (frozen.rowsById[id].orEmpty() + SideChatMessageRow(rowId, "user", trimmed))),
                )
              }
            }
          }
        } else {
          refreshDetail(id)
        }
      }
      "clarify_request" -> refreshDetail(id)
      "error" -> {
        val msg = payload?.optString("message").orEmpty()
        if (msg.isNotEmpty()) {
          mutableState.update { it.copy(errorById = it.errorById + (id to msg)) }
        }
      }
      "run_end" -> {
        mutableState.update { prev ->
          prev.copy(
            items = prev.items.map { if (it.id == id) it.copy(status = "idle", runId = null, clarification = null) else it },
            liveTextById = prev.liveTextById - id,
          )
        }
        syncSubscriptions()
        refreshDetail(id)
      }
    }
  }

  private fun syncSubscriptions() {
    val snap = mutableState.value
    val clientId = repo.clientInstanceId()
    val desired = mutableSetOf<String>()
    for (item in snap.items) {
      if (item.id in snap.endedById) continue
      if (item.isRunning || (snap.sheetOpen && snap.openId == item.id)) {
        desired.add("side-chat:$clientId:${item.id}")
      }
      item.runId?.takeIf(String::isNotBlank)?.let { desired.add("run:$it") }
    }
    subscribedTopics.filter { it !in desired }.forEach {
      realtime.unsubscribeExtraTopic(it)
      subscribedTopics.remove(it)
    }
    desired.filter { it !in subscribedTopics }.forEach {
      realtime.subscribeExtraTopic(it)
      subscribedTopics.add(it)
    }
  }

  private fun syncHeartbeat() {
    if (mutableState.value.activeItems.isEmpty()) {
      heartbeatJob?.cancel()
      heartbeatJob = null
      return
    }
    if (heartbeatJob?.isActive == true) return
    heartbeatJob = scope.launch {
      while (isActive) {
        delay(60_000L)
        val snap = mutableState.value
        if (snap.activeItems.isEmpty()) break
        val targetId = snap.openId?.takeIf { snap.sheetOpen && it !in snap.endedById }
        if (targetId != null) {
          runCatching { withContext(Dispatchers.IO) { repo.heartbeat(targetId) } }
            .onSuccess { upsertItem(it) }
            .onFailure { handleMutationError(targetId, it) }
        } else {
          syncAll()
        }
      }
    }
  }

  private fun upsertItem(view: SideChatView) {
    val offset = SideChatPresentation.parseIsoMs(view.serverNow)?.let { it - System.currentTimeMillis() }
    mutableState.update { prev ->
      val exists = prev.items.any { it.id == view.id }
      val next = if (exists) prev.items.map { if (it.id == view.id) view else it } else listOf(view) + prev.items
      prev.copy(items = next, clockOffsetMs = offset ?: prev.clockOffsetMs)
    }
  }

  private fun markEnded(id: String, reason: SideChatEndedReason) {
    mutableState.update { prev ->
      val trimmedRows = prev.rowsById[id]?.takeLast(SideChatPresentation.MAX_READING_MESSAGES)
      prev.copy(
        endedById = prev.endedById + (id to reason),
        liveTextById = prev.liveTextById - id,
        rowsById = if (trimmedRows != null) prev.rowsById + (id to trimmedRows) else prev.rowsById,
        items = prev.items.map { if (it.id == id) it.copy(status = "idle", runId = null, clarification = null) else it },
      )
    }
    syncSubscriptions()
    syncHeartbeat()
  }

  private fun removeCompletely(id: String) {
    mutableState.update { prev ->
      prev.copy(
        items = prev.items.filterNot { it.id == id },
        rowsById = prev.rowsById - id,
        liveTextById = prev.liveTextById - id,
        draftsById = prev.draftsById - id,
        endedById = prev.endedById - id,
        promotedById = prev.promotedById - id,
        unreadIds = prev.unreadIds - id,
        sendingIds = prev.sendingIds - id,
        stoppingIds = prev.stoppingIds - id,
        errorById = prev.errorById - id,
        openId = if (prev.openId == id) null else prev.openId,
        sheetOpen = if (prev.openId == id) false else prev.sheetOpen,
      )
    }
    syncSubscriptions()
    syncHeartbeat()
  }

  private fun handleMutationError(id: String, error: Throwable) {
    val info = SideChatPresentation.parseHttpError(error)
    when {
      info.status == 410 || info.code == "EXPIRED" ->
        markEnded(id, if (info.reason == "waiting") SideChatEndedReason.WAITING else SideChatEndedReason.IDLE)
      info.status == 404 || info.code == "NOT_FOUND" ->
        markEnded(id, SideChatEndedReason.UNAVAILABLE)
      else ->
        mutableState.update { it.copy(errorById = it.errorById + (id to info.message)) }
    }
  }
}
