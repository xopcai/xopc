package ai.xopc.mobile.ui.main

import android.content.Context
import android.net.Uri
import ai.xopc.mobile.gateway.ChatAttachmentStore
import ai.xopc.mobile.gateway.ClarificationCommand
import ai.xopc.mobile.gateway.ConversationMedia
import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.GatewaySession
import ai.xopc.mobile.gateway.RealtimeClient
import ai.xopc.mobile.gateway.RunStreamEvent
import ai.xopc.mobile.gateway.SideChatDraftAttachment
import ai.xopc.mobile.gateway.SideChatEndedReason
import ai.xopc.mobile.gateway.SideChatPresentation
import ai.xopc.mobile.gateway.SideChatRealtimeEvent
import ai.xopc.mobile.gateway.SideChatRepository
import ai.xopc.mobile.gateway.SideChatSelection
import ai.xopc.mobile.gateway.SideChatView
import ai.xopc.mobile.gateway.mergeChatA2uiSurfaces
import ai.xopc.mobile.gateway.mergeChatMcpAppSurfaces
import ai.xopc.mobile.gateway.mergeChatPreviewSurfaces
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
  val rowsById: Map<String, List<ConversationMessage>> = emptyMap(),
  val liveMessagesById: Map<String, List<ConversationMessage>> = emptyMap(),
  val runProgressById: Map<String, AssistantRunProgress> = emptyMap(),
  val draftsById: Map<String, String> = emptyMap(),
  val draftAttachmentsById: Map<String, List<SideChatDraftAttachment>> = emptyMap(),
  val endedById: Map<String, SideChatEndedReason> = emptyMap(),
  val promotedById: Map<String, String> = emptyMap(),
  val unreadIds: Set<String> = emptySet(),
  val sendingIds: Set<String> = emptySet(),
  val promotingIds: Set<String> = emptySet(),
  val stoppingIds: Set<String> = emptySet(),
  val clarifySubmittingIds: Set<String> = emptySet(),
  val clarifyErrorById: Map<String, String> = emptyMap(),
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

  fun rowsFor(id: String): List<ConversationMessage> =
    ChatPresentationHistory(rowsById[id].orEmpty()).withLive(liveMessagesById[id].orEmpty())

  fun liveMessageIdsFor(id: String): Set<String> =
    liveMessagesById[id].orEmpty().mapTo(hashSetOf()) { it.id }

  fun historyMessageIdsFor(id: String): Set<String> =
    rowsById[id].orEmpty().mapTo(hashSetOf()) { it.id }

  fun runProgressFor(id: String): AssistantRunProgress =
    runProgressById[id] ?: AssistantRunProgress()

  fun draftAttachmentsFor(id: String): List<SideChatDraftAttachment> =
    draftAttachmentsById[id].orEmpty()

  fun hasMessagesFor(id: String): Boolean =
    rowsFor(id).isNotEmpty() || (items.firstOrNull { it.id == id }?.messageCount ?: 0) > 0

  fun hasSavedMessagesFor(id: String): Boolean =
    rowsById[id].orEmpty().isNotEmpty() || (items.firstOrNull { it.id == id }?.messageCount ?: 0) > 0

  fun isBusyForPromote(id: String): Boolean {
    val item = items.firstOrNull { it.id == id } ?: return false
    return item.isRunning || item.needsAttention || item.status != "idle" || id in sendingIds
  }

  fun hasDraftFor(id: String): Boolean =
    draftsById[id].orEmpty().isNotBlank() || draftAttachmentsById[id].orEmpty().isNotEmpty()

  fun canPromote(id: String): Boolean {
    if (items.none { it.id == id }) return false
    return id !in endedById && id !in promotingIds && !isBusyForPromote(id) && hasMessagesFor(id)
  }

  fun isEmpty(id: String): Boolean {
    val item = items.firstOrNull { it.id == id }
    return rowsFor(id).isEmpty() && draftsById[id].orEmpty().isBlank() &&
      draftAttachmentsById[id].orEmpty().isEmpty() &&
      (item?.messageCount ?: 0) == 0 && item?.isRunning != true
  }
}

internal class SideChatController(
  context: Context,
  private val session: GatewaySession,
  private val realtime: RealtimeClient,
  private val scope: CoroutineScope,
) {
  private val appContext = context.applicationContext
  private val repo = SideChatRepository(appContext, session)
  private val mutableState = MutableStateFlow(SideChatUiState())
  val state = mutableState.asStateFlow()

  private var gatewayScope = ""
  private var pendingCreateAfterQuota: Pair<String, List<SideChatSelection>>? = null
  private val subscribedTopics = mutableSetOf<String>()
  private var heartbeatJob: Job? = null
  private val closedNarrationsById = mutableMapOf<String, MutableSet<String>>()
  private val streamBufferById = mutableMapOf<String, ChatStreamBuffer>()
  private val streamCommitJobs = mutableMapOf<String, Job>()

  init {
    scope.launch {
      realtime.sideChatEvents.collect { event -> handleRealtimeEvent(event) }
    }
  }

  fun reset() {
    heartbeatJob?.cancel()
    heartbeatJob = null
    streamCommitJobs.values.forEach { it.cancel() }
    streamCommitJobs.clear()
    streamBufferById.clear()
    closedNarrationsById.clear()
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

  fun addDraftAttachments(id: String, uris: List<Uri>) {
    if (uris.isEmpty() || id in mutableState.value.endedById) return
    scope.launch {
      val current = mutableState.value.draftAttachmentsById[id].orEmpty()
      val added = mutableListOf<SideChatDraftAttachment>()
      var totalSize = current.sumOf { it.size }
      var count = current.size
      var failure: String? = null
      withContext(Dispatchers.IO) {
        for (uri in uris) {
          if (count >= ChatAttachmentStore.MAX_ATTACHMENTS) {
            failure = "ATTACHMENT_LIMIT_10"
            break
          }
          runCatching { SideChatRepository.importAttachment(appContext, uri) }
            .onSuccess { item ->
              if (totalSize + item.size > ChatAttachmentStore.MAX_TOTAL_BYTES) {
                failure = "ATTACHMENT_TOTAL_LIMIT_40_MB"
              } else {
                added += item
                totalSize += item.size
                count++
              }
            }
            .onFailure { err ->
              failure = err.message ?: "ATTACHMENT_UNAVAILABLE"
            }
        }
      }
      mutableState.update { prev ->
        val nextList = if (added.isNotEmpty()) prev.draftAttachmentsById[id].orEmpty() + added
        else prev.draftAttachmentsById[id].orEmpty()
        prev.copy(
          draftAttachmentsById = prev.draftAttachmentsById + (id to nextList),
          errorById = failure?.let { prev.errorById + (id to it) } ?: (prev.errorById - id),
        )
      }
    }
  }

  fun removeDraftAttachment(id: String, attachmentId: String) {
    mutableState.update { prev ->
      val next = prev.draftAttachmentsById[id].orEmpty().filterNot { it.id == attachmentId }
      prev.copy(draftAttachmentsById = prev.draftAttachmentsById + (id to next))
    }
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
            liveMessagesById = it.liveMessagesById - created.id,
            runProgressById = it.runProgressById - created.id,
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
        flushStream(id)
        mutableState.update { prev ->
          val retainedLive = retainUnsavedLiveMessages(
            liveMessages = prev.liveMessagesById[id].orEmpty(),
            savedMessages = msgs,
            activeRunId = detail.runId,
          )
          val nextProgress = if (detail.isRunning) {
            val base = detail.runId?.let { prev.runProgressFor(id).forRun(it) } ?: prev.runProgressFor(id)
            base.restore(msgs)
          } else {
            val cur = prev.runProgressFor(id)
            if (cur.terminalStatus != null && cur.runId != null) cur else AssistantRunProgress()
          }
          prev.copy(
            rowsById = prev.rowsById + (id to msgs),
            liveMessagesById = if (retainedLive.isEmpty()) prev.liveMessagesById - id else prev.liveMessagesById + (id to retainedLive),
            runProgressById = prev.runProgressById + (id to nextProgress),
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

  private fun flushStream(id: String) {
    streamCommitJobs.remove(id)?.cancel()
    val buffer = streamBufferById[id] ?: return
    mutableState.update { prev ->
      val currentLive = prev.liveMessagesById[id].orEmpty()
      val nextLive = buffer.drain(currentLive)
      if (nextLive === currentLive) prev else prev.copy(liveMessagesById = prev.liveMessagesById + (id to nextLive))
    }
  }

  fun sendMessage(id: String) {
    val snap = mutableState.value
    val item = snap.items.firstOrNull { it.id == id } ?: return
    if (id in snap.endedById || id in snap.promotingIds) return
    val rawDraft = snap.draftsById[id].orEmpty()
    val content = rawDraft.trim()
    val draftAttachments = snap.draftAttachmentsById[id].orEmpty()
    if (content.isEmpty() && draftAttachments.isEmpty()) return

    val clientMessageId = "sc-and-${UUID.randomUUID()}"
    val previewMedia = draftAttachments.map { att ->
      ConversationMedia(
        id = att.id,
        name = att.name,
        type = att.type,
        mimeType = att.mimeType,
        size = att.size.toLong(),
        uri = "",
      )
    }
    val optimistic = ConversationMessage(
      id = clientMessageId,
      role = "user",
      text = content,
      hasNonTextContent = previewMedia.isNotEmpty(),
      media = previewMedia,
      renderId = clientMessageId,
      timestampMs = System.currentTimeMillis(),
      clientMessageId = clientMessageId,
    )
    sendInFlightById[id] = (sendInFlightById[id] ?: 0) + 1
    flushStream(id)
    mutableState.update { prev ->
      val sealedLive = prev.liveMessagesById[id].orEmpty().map { row ->
        if (row.role == "assistant" && row.text.isNotBlank()) row.copy(answerConfirmed = true) else row
      }
      prev.copy(
        draftsById = prev.draftsById + (id to ""),
        draftAttachmentsById = prev.draftAttachmentsById - id,
        sendingIds = prev.sendingIds + id,
        errorById = prev.errorById - id,
        liveMessagesById = prev.liveMessagesById + (id to (sealedLive + optimistic)),
        items = prev.items.map {
          if (it.id == id && it.preview.isNullOrBlank()) {
            it.copy(preview = (content.ifEmpty { draftAttachments.firstOrNull()?.name.orEmpty() }).take(80))
          } else it
        },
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
            repo.sendInput(id, content, if (isSteer) "steer" else "next", clientMessageId, draftAttachments)
          }
          closedNarrationsById.remove(id)
          mutableState.update { prev ->
            prev.copy(
              items = prev.items.map {
                if (it.id == id) it.copy(status = "running", runId = result.runId, clarification = null, expiresAt = null)
                else it
              },
              runProgressById = prev.runProgressById + (id to prev.runProgressFor(id).forRun(result.runId)),
            )
          }
          syncSubscriptions()
        } catch (error: Throwable) {
          mutableState.update { prev ->
            val cur = prev.draftsById[id].orEmpty()
            val restoredText = if (cur.isEmpty()) rawDraft else "$rawDraft\n$cur"
            val curAtts = prev.draftAttachmentsById[id].orEmpty()
            prev.copy(
              draftsById = prev.draftsById + (id to restoredText),
              draftAttachmentsById = if (draftAttachments.isNotEmpty() || curAtts.isNotEmpty()) {
                prev.draftAttachmentsById + (id to (draftAttachments + curAtts))
              } else prev.draftAttachmentsById,
              liveMessagesById = prev.liveMessagesById + (id to prev.liveMessagesById[id].orEmpty().filterNot { it.id == clientMessageId }),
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
        mutableState.update { prev ->
          prev.copy(
            items = prev.items.map { if (it.id == id) it.copy(clarification = null) else it },
          )
        }
      } catch (error: Throwable) {
        handleMutationError(id, error)
      } finally {
        mutableState.update { it.copy(stoppingIds = it.stoppingIds - id) }
      }
    }
  }

  fun answerClarification(id: String, requestId: String, command: ClarificationCommand) {
    if (id in mutableState.value.endedById || id in mutableState.value.clarifySubmittingIds) return
    mutableState.update {
      it.copy(
        clarifySubmittingIds = it.clarifySubmittingIds + id,
        clarifyErrorById = it.clarifyErrorById - id,
      )
    }
    scope.launch {
      try {
        withContext(Dispatchers.IO) { repo.answerClarification(id, requestId, command) }
        mutableState.update { prev ->
          prev.copy(
            items = prev.items.map {
              if (it.id == id) it.copy(clarification = null, status = "running") else it
            },
            clarifySubmittingIds = prev.clarifySubmittingIds - id,
          )
        }
        refreshDetail(id)
      } catch (error: Throwable) {
        val info = SideChatPresentation.parseHttpError(error)
        mutableState.update { prev ->
          prev.copy(
            clarifySubmittingIds = prev.clarifySubmittingIds - id,
            clarifyErrorById = prev.clarifyErrorById + (id to info.message),
          )
        }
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

  fun promote(id: String, onPromoted: (String) -> Unit = {}) {
    val snap = mutableState.value
    val existing = snap.promotedById[id]
    if (existing != null) {
      onPromoted(existing)
      return
    }
    if (!snap.canPromote(id)) return
    mutableState.update { it.copy(promotingIds = it.promotingIds + id, errorById = it.errorById - id) }
    scope.launch {
      try {
        val result = withContext(Dispatchers.IO) { repo.promote(id) }
        streamCommitJobs.remove(id)?.cancel()
        streamBufferById.remove(id)
        closedNarrationsById.remove(id)
        mutableState.update { prev ->
          prev.copy(
            promotedById = prev.promotedById + (id to result.conversationId),
            endedById = prev.endedById + (id to SideChatEndedReason.PROMOTED),
            liveMessagesById = prev.liveMessagesById - id,
            runProgressById = prev.runProgressById - id,
            promotingIds = prev.promotingIds - id,
            items = prev.items.map { if (it.id == id) it.copy(status = "idle", runId = null, clarification = null) else it },
          )
        }
        syncSubscriptions()
        syncHeartbeat()
        onPromoted(result.conversationId)
      } catch (error: Throwable) {
        mutableState.update { it.copy(promotingIds = it.promotingIds - id) }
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
    val oldAttachments = mutableState.value.draftAttachmentsById[oldId].orEmpty()
    removeCompletely(oldId)
    scope.launch {
      try {
        val created = withContext(Dispatchers.IO) { repo.create(old.parentConversationId) }
        upsertItem(created)
        mutableState.update {
          it.copy(
            rowsById = it.rowsById + (created.id to emptyList()),
            draftsById = if (oldDraft.isNotEmpty()) it.draftsById + (created.id to oldDraft) else it.draftsById,
            draftAttachmentsById = if (oldAttachments.isNotEmpty()) {
              it.draftAttachmentsById + (created.id to oldAttachments)
            } else it.draftAttachmentsById,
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
    val dataObj = event.data ?: return

    if (!(snap.sheetOpen && snap.openId == id)) {
      mutableState.update { it.copy(unreadIds = it.unreadIds + id) }
    }

    val parsed = RunStreamEvent.parse(event.topic, event.event, dataObj)
    if (parsed == null) {
      if (event.event == "clarify_request") refreshDetail(id)
      return
    }

    if (parsed.type != "assistant_delta") flushStream(id)

    mutableState.update { prev ->
      val nextProgress = prev.runProgressFor(id).forRun(parsed.runId).apply(parsed)
      prev.copy(runProgressById = prev.runProgressById + (id to nextProgress))
    }

    applyRichSurfaces(id, parsed)

    when (parsed.type) {
      "run_start", "tool_start", "tool_end", "progress", "ui_surface" -> Unit
      "user_message" -> {
        val userMsg = parsed.userMessage
        if (userMsg != null) {
          mutableState.update { prev ->
            val savedRows = prev.rowsById[id].orEmpty()
            val sealedLive = prev.liveMessagesById[id].orEmpty().map { row ->
              if (row.role == "assistant" && row.turnId == parsed.runId && row.text.isNotBlank()) {
                row.copy(answerConfirmed = true)
              } else row
            }
            val cid = userMsg.clientMessageId
            val alreadyExists = !cid.isNullOrBlank() && (
              savedRows.any { it.id == cid || it.renderId == cid || cid in it.sourceIds } ||
                sealedLive.any { it.id == cid || it.renderId == cid || cid in it.sourceIds }
              )
            val text = userMsg.text.trim()
            val media = userMsg.media
            val nextLive = if (alreadyExists) {
              if (!cid.isNullOrBlank() && (media.isNotEmpty() || !userMsg.transcriptEntryId.isNullOrBlank())) {
                sealedLive.map { row ->
                  if (row.role == "user" && (row.id == cid || row.renderId == cid || cid in row.sourceIds)) {
                    val nextText = if (media.isNotEmpty() && row.media.isEmpty() && text.isEmpty()) "" else row.text
                    row.copy(
                      text = nextText,
                      media = if (media.isNotEmpty()) media else row.media,
                      hasNonTextContent = row.hasNonTextContent || media.isNotEmpty(),
                      transcriptEntryId = userMsg.transcriptEntryId ?: row.transcriptEntryId,
                      clientMessageId = row.clientMessageId ?: cid,
                    )
                  } else row
                }
              } else sealedLive
            } else if (text.isEmpty() && media.isEmpty()) {
              sealedLive
            } else {
              val rowId = cid ?: "steer:${parsed.runId}:${System.nanoTime()}"
              val ts = maxOf(
                userMsg.timestampMs ?: System.currentTimeMillis(),
                (savedRows + sealedLive).mapNotNull { it.timestampMs }.maxOrNull() ?: 0L,
              )
              sealedLive + ConversationMessage(
                id = rowId,
                role = "user",
                text = text,
                turnId = parsed.runId,
                hasNonTextContent = media.isNotEmpty(),
                media = media,
                renderId = rowId,
                timestampMs = ts,
                transcriptEntryId = userMsg.transcriptEntryId,
                clientMessageId = cid,
              )
            }
            prev.copy(liveMessagesById = prev.liveMessagesById + (id to nextLive))
          }
        } else {
          refreshDetail(id)
        }
      }
      "assistant_delta" -> {
        val delta = parsed.delta ?: return
        val messageId = parsed.messageId ?: "live:${parsed.runId}"
        val closed = closedNarrationsById[id].orEmpty()
        val refreshed = mutableState.value
        if (messageId in closed || refreshed.rowsById[id].orEmpty().any { messageId in it.sourceIds }) return
        val isConversationSurface = parsed.textSurface == "conversation" ||
          refreshed.runProgressFor(id).textSurface == "conversation"
        if (isConversationSurface) {
          mutableState.update { prev ->
            val currentLive = prev.liveMessagesById[id].orEmpty()
            val lastUserIndex = currentLive.indexOfLast { it.role == "user" }
            val filtered = currentLive.filterIndexed { index, row ->
              !(index > lastUserIndex && row.role == "assistant" && row.turnId == parsed.runId &&
                row.conversationSurface && !row.answerConfirmed && row.id != messageId)
            }
            prev.copy(liveMessagesById = prev.liveMessagesById + (id to filtered))
          }
        }
        val liveNow = mutableState.value.liveMessagesById[id].orEmpty()
        val buffer = streamBufferById.getOrPut(id) { ChatStreamBuffer() }
        if (!buffer.append(messageId, parsed.runId, liveNow, delta, parsed.offset, conversationSurface = isConversationSurface)) {
          flushStream(id)
          refreshDetail(id)
          return
        }
        if (liveNow.isEmpty() || liveNow.none { it.id == messageId }) {
          flushStream(id)
        } else if (streamCommitJobs[id] == null) {
          streamCommitJobs[id] = scope.launch {
            delay(32)
            streamCommitJobs.remove(id)
            flushStream(id)
          }
        }
      }
      "assistant_message_end" -> {
        val messageId = parsed.messageId ?: "live:${parsed.runId}"
        if (parsed.presentation == "narration") {
          closedNarrationsById.getOrPut(id) { hashSetOf() }.add(messageId)
          mutableState.update { prev ->
            val currentLive = prev.liveMessagesById[id].orEmpty()
            val existing = currentLive.firstOrNull { it.id == messageId }
            if (existing?.conversationSurface == true) {
              prev
            } else {
              prev.copy(
                runProgressById = prev.runProgressById + (id to prev.runProgressFor(id).record(messageId, existing?.text.orEmpty())),
                liveMessagesById = prev.liveMessagesById + (id to currentLive.filterNot { it.id == messageId }),
              )
            }
          }
        } else if (parsed.presentation == "answer") {
          mutableState.update { prev ->
            val steps = prev.runProgressFor(id).completedToolCount
            val updatedLive = prev.liveMessagesById[id].orEmpty().map { msg ->
              if (msg.id == messageId) msg.copy(
                answerConfirmed = true,
                executionStepCount = maxOf(msg.executionStepCount, steps),
                transcriptEntryId = parsed.transcriptEntryId ?: msg.transcriptEntryId,
              ) else msg
            }
            prev.copy(liveMessagesById = prev.liveMessagesById + (id to updatedLive))
          }
        }
      }
      "clarify_request" -> refreshDetail(id)
      "error" -> {
        val msg = dataObj.optJSONObject("payload")?.optString("message").orEmpty()
        mutableState.update { prev ->
          prev.copy(
            errorById = if (msg.isNotEmpty()) prev.errorById + (id to msg) else prev.errorById,
            runProgressById = prev.runProgressById + (id to prev.runProgressFor(id).copy(status = "error")),
          )
        }
      }
      "run_end" -> {
        val endStatus = parsed.status ?: "success"
        streamBufferById.remove(id)
        closedNarrationsById.remove(id)
        mutableState.update { prev ->
          prev.copy(
            items = prev.items.map { if (it.id == id) it.copy(status = "idle", runId = null, clarification = null) else it },
            runProgressById = prev.runProgressById + (id to prev.runProgressFor(id).copy(status = endStatus)),
          )
        }
        syncSubscriptions()
        refreshDetail(id)
      }
    }
  }

  private fun applyRichSurfaces(id: String, event: RunStreamEvent) {
    if (event.a2uiSurfaces.isNotEmpty()) mutableState.update { prev ->
      fun apply(rows: List<ConversationMessage>) = rows.map { row ->
        val matches = event.a2uiSurfaces.filter { surface -> row.a2uiSurfaces.any { it.id == surface.id } }
        if (matches.isEmpty()) row else row.copy(a2uiSurfaces = mergeChatA2uiSurfaces(row.a2uiSurfaces, matches))
      }
      val saved = apply(prev.rowsById[id].orEmpty())
      val live = apply(prev.liveMessagesById[id].orEmpty())
      val existingIds = (saved + live).flatMap { it.a2uiSurfaces }.mapTo(hashSetOf()) { it.id }
      val added = event.a2uiSurfaces
        .filter { it.id !in existingIds && (it.messages.isNotEmpty() || it.fallback.isNotEmpty()) }
        .map {
          ConversationMessage("a2ui:${it.id}", "assistant", "", turnId = event.runId,
            hasNonTextContent = true, a2uiSurfaces = listOf(it))
        }
      prev.copy(rowsById = prev.rowsById + (id to saved), liveMessagesById = prev.liveMessagesById + (id to (live + added)))
    }
    if (event.chatPreviews.isNotEmpty()) mutableState.update { prev ->
      fun apply(rows: List<ConversationMessage>) = rows.map { row ->
        val matches = event.chatPreviews.filter { preview -> row.chatPreviews.any { it.id == preview.id } }
        if (matches.isEmpty()) row else row.copy(chatPreviews = mergeChatPreviewSurfaces(row.chatPreviews, matches))
      }
      val saved = apply(prev.rowsById[id].orEmpty())
      val live = apply(prev.liveMessagesById[id].orEmpty())
      val existingIds = (saved + live).flatMap { it.chatPreviews }.mapTo(hashSetOf()) { it.id }
      val added = event.chatPreviews.filter { it.id !in existingIds }
        .map {
          ConversationMessage("preview:${it.id}", "assistant", "", turnId = event.runId,
            hasNonTextContent = true, chatPreviews = listOf(it))
        }
      prev.copy(rowsById = prev.rowsById + (id to saved), liveMessagesById = prev.liveMessagesById + (id to (live + added)))
    }
    if (event.mcpAppSurfaces.isNotEmpty()) mutableState.update { prev ->
      fun apply(rows: List<ConversationMessage>) = rows.map { row ->
        val matches = event.mcpAppSurfaces.filter { surface -> row.mcpAppSurfaces.any { it.surfaceId == surface.surfaceId } }
        if (matches.isEmpty()) row else row.copy(mcpAppSurfaces = mergeChatMcpAppSurfaces(row.mcpAppSurfaces, matches))
      }
      val saved = apply(prev.rowsById[id].orEmpty())
      val live = apply(prev.liveMessagesById[id].orEmpty())
      val existingIds = (saved + live).flatMap { it.mcpAppSurfaces }.mapTo(hashSetOf()) { it.surfaceId }
      val added = event.mcpAppSurfaces
        .filter { it.surfaceId !in existingIds && (it.resourceUri.isNotBlank() || it.fallbackMarkdown.isNotBlank()) }
        .map {
          ConversationMessage("mcpapp:${it.surfaceId}", "assistant", "", turnId = event.runId,
            hasNonTextContent = true, mcpAppSurfaces = listOf(it))
        }
      prev.copy(rowsById = prev.rowsById + (id to saved), liveMessagesById = prev.liveMessagesById + (id to (live + added)))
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
    streamCommitJobs.remove(id)?.cancel()
    streamBufferById.remove(id)
    closedNarrationsById.remove(id)
    mutableState.update { prev ->
      val trimmedRows = prev.rowsById[id]?.takeLast(SideChatPresentation.MAX_READING_MESSAGES)
      prev.copy(
        endedById = prev.endedById + (id to reason),
        liveMessagesById = prev.liveMessagesById - id,
        runProgressById = prev.runProgressById - id,
        rowsById = if (trimmedRows != null) prev.rowsById + (id to trimmedRows) else prev.rowsById,
        items = prev.items.map { if (it.id == id) it.copy(status = "idle", runId = null, clarification = null) else it },
      )
    }
    syncSubscriptions()
    syncHeartbeat()
  }

  private fun removeCompletely(id: String) {
    streamCommitJobs.remove(id)?.cancel()
    streamBufferById.remove(id)
    closedNarrationsById.remove(id)
    mutableState.update { prev ->
      prev.copy(
        items = prev.items.filterNot { it.id == id },
        rowsById = prev.rowsById - id,
        liveMessagesById = prev.liveMessagesById - id,
        runProgressById = prev.runProgressById - id,
        draftsById = prev.draftsById - id,
        draftAttachmentsById = prev.draftAttachmentsById - id,
        endedById = prev.endedById - id,
        promotedById = prev.promotedById - id,
        unreadIds = prev.unreadIds - id,
        sendingIds = prev.sendingIds - id,
        promotingIds = prev.promotingIds - id,
        stoppingIds = prev.stoppingIds - id,
        clarifySubmittingIds = prev.clarifySubmittingIds - id,
        clarifyErrorById = prev.clarifyErrorById - id,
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
