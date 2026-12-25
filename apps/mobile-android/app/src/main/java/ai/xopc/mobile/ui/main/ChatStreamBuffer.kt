package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.ConversationNarration
import ai.xopc.mobile.gateway.LiveExecutionStatus
import ai.xopc.mobile.gateway.RunStreamEvent
import ai.xopc.mobile.gateway.mergeChatA2uiSurfaces
import ai.xopc.mobile.gateway.mergeChatMcpAppSurfaces
import ai.xopc.mobile.gateway.mergeChatPreviewSurfaces
import java.util.Locale

data class LiveTimelineEntry(
  val id: String,
  val kind: String, // "milestone" | "tool"
  val label: String? = null,
  val ambientLabel: String? = null,
  val target: String? = null,
  val detail: String? = null,
  val durationMs: Long? = null,
  val internal: Boolean = false,
  val status: String = "running",
)

data class LiveStepRow(
  val id: String,
  val kind: String, // "milestone" | "tool"
  val title: String,
  val target: String? = null,
  val count: Int = 1,
  val meta: String? = null,
  val status: String = "done",
)

private val MILESTONE_LIVE_STATUS_SOURCES = setOf("thinking", "plan", "narrator", "retry")

private fun formatMilestoneDisplayTitle(raw: String, isRunning: Boolean): String {
  val trimmed = raw.trim()
  if (isRunning) return trimmed
  return trimmed.removePrefix("正在").trim().ifEmpty { trimmed }
}

internal fun formatStepDurationMs(durationMs: Long?): String? {
  if (durationMs == null || durationMs < 100L) return null
  return if (durationMs < 1000L) "${durationMs}ms"
  else String.format(Locale.US, "%.1fs", durationMs / 1000.0)
}

data class AssistantRunProgress(
  val runId: String? = null,
  val stages: List<ConversationNarration> = emptyList(),
  val status: String? = null,
  val timeline: List<LiveTimelineEntry> = emptyList(),
  val liveStatus: LiveExecutionStatus? = null,
  val textSurface: String? = null,
) {
  fun forRun(id: String): AssistantRunProgress = if (id == runId) this else AssistantRunProgress(id)

  val runningTool: LiveTimelineEntry?
    get() = timeline.lastOrNull { it.kind == "tool" && it.status == "running" }

  val completedToolCount: Int
    get() = timeline.count { it.kind == "tool" && it.status != "running" }

  fun liveDisplayLines(isAssistant: Boolean, placeholderText: String): List<String> {
    val candidates = mutableListOf<String>()
    liveStatus?.let { status ->
      val primary = if (isAssistant) {
        status.ambientText?.takeIf(String::isNotBlank) ?: status.text
      } else {
        status.text
      }.trim()
      if (primary.isNotEmpty()) candidates += primary
      val hints = if (isAssistant) status.ambientHints else status.carouselHints
      hints.map(String::trim).filter(String::isNotEmpty).forEach { candidates += it }
    }
    if (candidates.isEmpty()) {
      val cleaned = placeholderText.trim().trimEnd('…', '.')
      if (cleaned.isNotEmpty()) candidates += cleaned
    }
    val seen = LinkedHashSet<String>()
    return candidates.filter { seen.add(it.lowercase()) }
  }

  /** Builds a unified chronological timeline combining thinking/plan/narrator milestones and tool steps. */
  fun executionDrawerRows(isAssistant: Boolean, maxRows: Int = 8): List<LiveStepRow> {
    data class MutableGroup(
      val id: String,
      val kind: String,
      val rawTitle: String,
      val target: String?,
      var count: Int,
      var hasRunning: Boolean,
      var lastStatus: String,
      var lastDetail: String?,
      var totalDurationMs: Long,
      var hasDuration: Boolean,
    )
    val groups = mutableListOf<MutableGroup>()
    for (entry in timeline) {
      if (entry.internal) continue
      val rawTitle = if (isAssistant) {
        (entry.ambientLabel?.takeIf(String::isNotBlank) ?: entry.label)?.trim().orEmpty()
      } else {
        entry.label?.trim().orEmpty()
      }
      if (rawTitle.isEmpty()) continue
      val target = if (isAssistant || entry.kind != "tool") null else entry.target?.takeIf(String::isNotBlank)
      val normalizedTitle = if (entry.kind == "milestone") rawTitle.removePrefix("正在").trim().ifEmpty { rawTitle } else rawTitle
      val previous = groups.lastOrNull()
      val prevNormalized = previous?.let {
        if (it.kind == "milestone") it.rawTitle.removePrefix("正在").trim().ifEmpty { it.rawTitle } else it.rawTitle
      }
      if (previous != null && previous.kind == entry.kind && prevNormalized == normalizedTitle && previous.target == target) {
        if (entry.kind == "tool") previous.count += 1
        if (entry.status == "running") previous.hasRunning = true
        previous.lastStatus = entry.status
        previous.lastDetail = entry.detail ?: previous.lastDetail
        if (entry.durationMs != null) {
          previous.totalDurationMs += entry.durationMs
          previous.hasDuration = true
        }
      } else {
        groups += MutableGroup(
          id = entry.id,
          kind = entry.kind,
          rawTitle = rawTitle,
          target = target,
          count = 1,
          hasRunning = entry.status == "running",
          lastStatus = entry.status,
          lastDetail = entry.detail,
          totalDurationMs = entry.durationMs ?: 0L,
          hasDuration = entry.durationMs != null,
        )
      }
    }
    return groups.takeLast(maxRows).map { group ->
      val status = when {
        group.hasRunning -> "running"
        group.lastStatus == "error" -> "error"
        else -> "done"
      }
      val title = if (group.kind == "milestone") {
        formatMilestoneDisplayTitle(group.rawTitle, status == "running")
      } else {
        group.rawTitle
      }
      val meta = if (isAssistant || group.kind != "tool" || status == "running") {
        null
      } else {
        val parts = buildList {
          if (status == "error" && !group.lastDetail.isNullOrBlank()) add(group.lastDetail!!)
          formatStepDurationMs(if (group.hasDuration) group.totalDurationMs else null)?.let { add(it) }
        }
        parts.joinToString(" · ").takeIf(String::isNotEmpty)
      }
      LiveStepRow(
        id = group.id,
        kind = group.kind,
        title = title,
        target = group.target,
        count = group.count,
        meta = meta,
        status = status,
      )
    }
  }

  fun apply(event: RunStreamEvent): AssistantRunProgress {
    val nextSurface = event.textSurface ?: textSurface
    val incomingLiveStatus = event.liveStatus
    val acceptedLiveStatus = incomingLiveStatus != null && (liveStatus == null || incomingLiveStatus.seq >= liveStatus.seq)
    val nextLiveStatus = if (acceptedLiveStatus) incomingLiveStatus else liveStatus

    var nextTimeline = timeline
    if (acceptedLiveStatus && incomingLiveStatus.source in MILESTONE_LIVE_STATUS_SOURCES) {
      val label = incomingLiveStatus.text.trim()
      val ambient = incomingLiveStatus.ambientText?.trim()?.takeIf(String::isNotEmpty)
      if (label.isNotEmpty()) {
        val closed = nextTimeline.map {
          if (it.kind == "milestone" && it.status == "running") it.copy(status = "done") else it
        }
        val last = closed.lastOrNull()
        if (last != null && last.kind == "milestone" && last.label == label && last.ambientLabel == ambient) {
          nextTimeline = closed.dropLast(1) + last.copy(status = "running")
        } else {
          nextTimeline = (closed + LiveTimelineEntry(
            id = "ms:${incomingLiveStatus.seq}",
            kind = "milestone",
            label = label,
            ambientLabel = ambient,
            status = "running",
          )).takeLast(120)
        }
      }
    }

    return when (event.type) {
      "tool_start" -> {
        val callId = event.toolCallId ?: return copy(timeline = nextTimeline, textSurface = nextSurface, liveStatus = nextLiveStatus)
        val closed = nextTimeline.map {
          if (it.kind == "milestone" && it.status == "running") it.copy(status = "done") else it
        }
        val updated = if (closed.any { it.kind == "tool" && it.id == callId }) {
          closed.map {
            if (it.kind == "tool" && it.id == callId) {
              it.copy(
                label = event.toolLabel ?: it.label,
                ambientLabel = event.toolAmbientLabel ?: it.ambientLabel,
                target = event.toolTarget ?: it.target,
                internal = it.internal || event.toolInternal,
                status = "running",
              )
            } else it
          }
        } else {
          (closed + LiveTimelineEntry(
            id = callId,
            kind = "tool",
            label = event.toolLabel,
            ambientLabel = event.toolAmbientLabel,
            target = event.toolTarget,
            internal = event.toolInternal,
            status = "running",
          )).takeLast(120)
        }
        copy(timeline = updated, textSurface = nextSurface, liveStatus = nextLiveStatus)
      }
      "progress" -> {
        val callId = event.toolCallId
        val updated = if (event.stage == "tool_update" && callId != null && nextTimeline.any { it.kind == "tool" && it.id == callId }) {
          nextTimeline.map {
            if (it.kind == "tool" && it.id == callId) {
              it.copy(
                label = event.toolLabel ?: it.label,
                ambientLabel = event.toolAmbientLabel ?: it.ambientLabel,
                target = event.toolTarget ?: it.target,
                internal = it.internal || event.toolInternal,
              )
            } else it
          }
        } else nextTimeline
        copy(timeline = updated, textSurface = nextSurface, liveStatus = nextLiveStatus)
      }
      "tool_end" -> {
        val nextStatus = if (event.status == "error") "error" else "done"
        fun applyEnd(item: LiveTimelineEntry): LiveTimelineEntry = item.copy(
          label = event.toolLabel ?: item.label,
          ambientLabel = event.toolAmbientLabel ?: item.ambientLabel,
          target = event.toolTarget ?: item.target,
          detail = event.toolDetail ?: item.detail,
          durationMs = event.toolDurationMs ?: item.durationMs,
          internal = item.internal || event.toolInternal,
          status = nextStatus,
        )
        val updated = when {
          event.toolCallId != null && nextTimeline.any { it.kind == "tool" && it.id == event.toolCallId } ->
            nextTimeline.map { if (it.kind == "tool" && it.id == event.toolCallId) applyEnd(it) else it }
          else -> {
            val runningIndex = nextTimeline.indexOfLast { it.kind == "tool" && it.status == "running" }
            if (runningIndex >= 0) nextTimeline.mapIndexed { idx, item -> if (idx == runningIndex) applyEnd(item) else item }
            else nextTimeline
          }
        }
        copy(timeline = updated, textSurface = nextSurface, liveStatus = nextLiveStatus)
      }
      "run_end", "error" -> copy(
        timeline = nextTimeline.map {
          if (it.status == "running") it.copy(status = if (event.type == "error") "error" else "done") else it
        },
        textSurface = nextSurface,
        liveStatus = nextLiveStatus,
      )
      else -> copy(timeline = nextTimeline, textSurface = nextSurface, liveStatus = nextLiveStatus)
    }
  }

  fun record(id: String, text: String): AssistantRunProgress {
    val publicText = text.replace(Regex("\\s+"), " ").trim().take(160)
    if (publicText.isBlank() || stages.any { it.id == id }) return this
    val narrationEntryId = "narration:$id"
    val nextTimeline = if (timeline.any { it.id == narrationEntryId }) {
      timeline
    } else {
      (timeline.map { if (it.kind == "milestone" && it.status == "running") it.copy(status = "done") else it } +
        LiveTimelineEntry(id = narrationEntryId, kind = "milestone", label = publicText, status = "done")).takeLast(120)
    }
    return copy(stages = stages + ConversationNarration(id, publicText), timeline = nextTimeline)
  }

  fun restore(messages: List<ConversationMessage>): AssistantRunProgress {
    if (runId == null) return this
    val saved = messages.filter { it.turnId == runId }.flatMap { it.narrations }
    val mergedStages = (saved + stages).distinctBy { it.id }
    val existingIds = timeline.mapTo(hashSetOf()) { it.id }
    val restoredMilestones = saved.mapNotNull { narration ->
      val entryId = "narration:${narration.id}"
      if (entryId in existingIds || narration.text.isBlank()) null
      else LiveTimelineEntry(id = entryId, kind = "milestone", label = narration.text, status = "done")
    }
    return copy(stages = mergedStages, timeline = (restoredMilestones + timeline).takeLast(120))
  }

  val terminalStatus: String? get() = status?.takeIf { it in setOf("error", "cancelled", "suspended") }

  fun visibleStages(answerStarted: Boolean): List<ConversationNarration> =
    if (status in setOf("success", "completed") || (answerStarted && terminalStatus == null)) emptyList() else stages
}

/** Received offsets remain authoritative while UI publications are coalesced. */
internal class ChatStreamBuffer {
  private class Pending(var base: ConversationMessage) {
    val suffix = StringBuilder()
    val length get() = base.text.length + suffix.length
    operator fun get(index: Int) = if (index < base.text.length) base.text[index] else suffix[index - base.text.length]
  }
  private val pending = linkedMapOf<String, Pending>()

  fun append(id: String, runId: String, visible: List<ConversationMessage>, delta: String,
    offset: Int?, conversationSurface: Boolean = false): Boolean {
    val previous = pending[id] ?: Pending(visible.lastOrNull { it.id == id }
      ?: ConversationMessage(id, "assistant", "", runId, answerConfirmed = false,
        timestampMs = maxOf(System.currentTimeMillis(), visible.maxOfOrNull { it.timestampMs ?: 0L } ?: 0L),
        conversationSurface = conversationSurface))
    val received = offset ?: previous.length
    if (received < 0 || received > previous.length) return false
    val overlap = minOf(previous.length - received, delta.length)
    for (i in 0 until overlap) if (previous[received + i] != delta[i]) return false
    val promote = conversationSurface && !previous.base.conversationSurface
    if (promote) previous.base = previous.base.copy(conversationSurface = true)
    if (overlap < delta.length || promote) {
      previous.suffix.append(delta, overlap, delta.length)
      pending[id] = previous
    }
    return true
  }

  fun drain(visible: List<ConversationMessage>): List<ConversationMessage> {
    if (pending.isEmpty()) return visible
    val rows = visible.toMutableList()
    for ((id, entry) in pending) {
      val next = entry.base.copy(text = entry.base.text + entry.suffix)
      val index = rows.indexOfLast { it.id == id }
      if (index < 0) rows.add(next) else rows[index] = next
    }
    pending.clear()
    return rows
  }

  fun clear() { pending.clear() }
}

/** Smooths uneven LLM/network delta bursts into a steady, grapheme-safe reveal cadence. */
internal class AdaptiveStreamPacer(initialLength: Int = 0) {
  var targetLength: Int = initialLength.coerceAtLeast(0)
    private set
  private var lastArrivalMs: Long? = null
  private var lastDrainMs: Long? = null
  private var arrivalRate: Double = 36.0
  private var outputRate: Double = 36.0
  private var carry: Double = 0.0

  fun reset(length: Int) {
    targetLength = length.coerceAtLeast(0)
    lastArrivalMs = null
    lastDrainMs = null
    arrivalRate = 36.0
    outputRate = 36.0
    carry = 0.0
  }

  fun observe(nextLength: Int, nowMs: Long) {
    val clamped = nextLength.coerceAtLeast(0)
    if (clamped < targetLength) {
      reset(clamped)
      return
    }
    val added = clamped - targetLength
    if (added <= 0) return
    val previousArrival = lastArrivalMs
    if (previousArrival != null) {
      val elapsedMs = (nowMs - previousArrival).coerceAtLeast(16L).toDouble()
      val sample = minOf(360.0, added * 1000.0 / elapsedMs)
      arrivalRate = maxOf(20.0, arrivalRate * 0.85 + sample * 0.15)
    }
    targetLength = clamped
    lastArrivalMs = nowMs
    if (lastDrainMs == null) lastDrainMs = nowMs
  }

  fun nextLength(displayedLength: Int, text: String, nowMs: Long, streamEnded: Boolean): Int {
    val target = text.length
    val displayed = displayedLength.coerceIn(0, target)
    val backlog = target - displayed
    if (backlog <= 0) {
      lastDrainMs = null
      carry = 0.0
      return target
    }

    val rawElapsed = lastDrainMs?.let { (nowMs - it).toDouble() } ?: 24.0
    val elapsedMs = if (rawElapsed > 80.0) 24.0 else rawElapsed.coerceIn(12.0, 48.0)
    lastDrainMs = nowMs

    val targetRate = if (streamEnded) {
      maxOf(56.0, arrivalRate * 1.25, backlog / 0.22)
    } else {
      maxOf(32.0, arrivalRate, backlog / 0.36)
    }
    val tauMs = if (streamEnded) 70.0 else 120.0
    outputRate += (targetRate - outputRate) * (1.0 - kotlin.math.exp(-elapsedMs / tauMs))

    val credit = carry + outputRate * (elapsedMs / 1000.0)
    var step = kotlin.math.floor(credit).toInt()
    if (step < 1 && elapsedMs >= 24.0) step = 1
    val candidate = (displayed + step).coerceAtMost(target)
    val next = graphemeBoundary(text, candidate, displayed)
    carry = (credit - (next - displayed)).coerceAtLeast(0.0)
    if (next >= target) {
      lastDrainMs = null
      carry = 0.0
    }
    return next
  }

  companion object {
    const val SNAPSHOT_BYPASS_THRESHOLD = 240
    const val OPENING_REVEAL_CHARS = 4

    fun initialDisplayLength(text: String, isLiveConversation: Boolean, revealAnswer: Boolean): Int {
      if (text.isEmpty()) return 0
      val shouldOpenGradually = if (isLiveConversation) {
        text.length <= SNAPSHOT_BYPASS_THRESHOLD
      } else {
        revealAnswer
      }
      if (!shouldOpenGradually) return text.length
      return graphemeBoundary(text, minOf(text.length, OPENING_REVEAL_CHARS), 0)
    }

    fun graphemeBoundary(text: String, desired: Int, floorIndex: Int = 0): Int {
      if (desired <= 0) return 0
      if (desired >= text.length) return text.length
      val iterator = java.text.BreakIterator.getCharacterInstance()
      iterator.setText(text)
      if (iterator.isBoundary(desired)) return desired
      val following = iterator.following(desired)
      if (following != java.text.BreakIterator.DONE && following > floorIndex) return following
      val preceding = iterator.preceding(desired)
      return if (preceding != java.text.BreakIterator.DONE && preceding > floorIndex) preceding else text.length
    }

    fun commitIntervalMs(text: String): Long {
      val tail = if (text.length > 4096) text.takeLast(4096) else text
      var fenceCount = 0
      var hasTableSeparator = false
      for (line in tail.lineSequence()) {
        val trimmed = line.trim()
        if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
          fenceCount++
        } else if (!hasTableSeparator && '|' in trimmed && "---" in trimmed &&
          trimmed.all { it == '|' || it == '-' || it == ':' || it == ' ' || it == '\t' }) {
          hasTableSeparator = true
        }
      }
      if (hasTableSeparator) return 56L
      if (fenceCount % 2 == 1 || text.length >= 4096) return 40L
      return 24L
    }
  }
}

internal fun matchesSavedHistoryReply(live: ConversationMessage, saved: ConversationMessage): Boolean =
  live.id in saved.sourceIds ||
    (live.role == "assistant" && saved.role == "assistant" &&
      !live.turnId.isNullOrBlank() && live.turnId == saved.turnId &&
      live.text.isNotBlank() && saved.text.trim() == live.text.trim() &&
      live.a2uiSurfaces.isEmpty() && live.chatPreviews.isEmpty() && live.mcpAppSurfaces.isEmpty())

internal fun retainUnsavedLiveMessages(
  liveMessages: List<ConversationMessage>,
  savedMessages: List<ConversationMessage>,
  activeRunId: String?,
  confirmedIds: Set<String> = emptySet(),
): List<ConversationMessage> {
  if (liveMessages.isEmpty()) return emptyList()
  val savedSurfaceIds = savedMessages.flatMap { it.a2uiSurfaces }.mapTo(hashSetOf()) { it.id }
  val savedPreviewKeys = savedMessages.flatMap { it.chatPreviews }.mapTo(hashSetOf()) { it.id to it.sourceHash }
  val savedMcpAppIds = savedMessages.flatMap { it.mcpAppSurfaces }.mapTo(hashSetOf()) { it.surfaceId }
  val combinedTextByTurn = liveMessages
    .asSequence()
    .filter { it.role == "assistant" && !it.turnId.isNullOrBlank() && it.text.isNotBlank() }
    .groupBy { it.turnId!! }
    .mapValues { (_, parts) -> parts.joinToString("\n") { it.text }.trim() }
  return liveMessages.filterNot { live ->
    val turnFinished = activeRunId == null || live.turnId != activeRunId
    val hasRichSurface = live.a2uiSurfaces.isNotEmpty() || live.chatPreviews.isNotEmpty() || live.mcpAppSurfaces.isNotEmpty()
    val allRichSurfacesSaved = hasRichSurface &&
      live.a2uiSurfaces.all { it.id in savedSurfaceIds } &&
      live.chatPreviews.all { (it.id to it.sourceHash) in savedPreviewKeys } &&
      live.mcpAppSurfaces.all { it.surfaceId in savedMcpAppIds }
    live.id in confirmedIds ||
      savedMessages.any { live.id in it.sourceIds || live.id == it.renderId } ||
      (live.role == "user" && live.id.startsWith("steer:") && !live.turnId.isNullOrBlank() &&
        (live.text.isNotBlank() || live.media.isNotEmpty()) &&
        savedMessages.any { saved ->
          saved.role == "user" && saved.turnId == live.turnId && saved.text.trim() == live.text.trim() &&
            (live.media.isEmpty() ||
              saved.media.map { it.uri.ifBlank { it.name } } == live.media.map { it.uri.ifBlank { it.name } })
        }) ||
      allRichSurfacesSaved ||
      ((live.answerConfirmed || turnFinished) &&
        live.role == "assistant" && !live.turnId.isNullOrBlank() && live.text.isNotBlank() && !hasRichSurface &&
        savedMessages.any { saved ->
          saved.role == "assistant" && saved.turnId == live.turnId &&
            (saved.text.trim() == live.text.trim() || saved.text.trim() == combinedTextByTurn[live.turnId])
        })
  }
}

internal fun chatPresentationMessages(history: List<ConversationMessage>, live: List<ConversationMessage>): List<ConversationMessage> =
  ChatPresentationHistory(history).withLive(live)

/** Build the persisted projection only when history changes, independently of streaming deltas. */
internal class ChatPresentationHistory(history: List<ConversationMessage>) {
  private val saved = history.flatMapTo(hashSetOf()) { it.sourceIds + it.renderId }
  private val prefix: List<ConversationMessage>
  private val last: ConversationMessage?
  init {
    val visible = history.filterTo(ArrayList()) { it.role != "assistant" || it.text.isNotBlank() || it.media.isNotEmpty() ||
      it.references.isNotEmpty() || it.targets.isNotEmpty() || it.generatedMediaIds.isNotEmpty() || it.outcome != null ||
      it.scheduleProposals.isNotEmpty() || it.a2uiSurfaces.isNotEmpty() || it.chatPreviews.isNotEmpty() ||
      it.mcpAppSurfaces.isNotEmpty() }
    last = visible.removeLastOrNull()
    prefix = ensureUniqueRenderIds(visible)
  }

  private val prefixKeys = prefix.mapTo(hashSetOf()) { it.renderId }
  private val savedPrefixSurfaceIds = prefix.flatMap { it.a2uiSurfaces }.mapTo(hashSetOf()) { it.id }
  private val savedPrefixPreviewKeys = prefix.flatMap { it.chatPreviews }.mapTo(hashSetOf()) { it.id to it.sourceHash }
  private val savedPrefixMcpAppIds = prefix.flatMap { it.mcpAppSurfaces }.mapTo(hashSetOf()) { it.surfaceId }
  private val savedPrefixTurnTexts = prefix.asSequence()
    .filter { it.role == "assistant" && !it.turnId.isNullOrBlank() && it.text.isNotBlank() }
    .map { it.turnId!! to it.text.trim() }
    .toHashSet()
  private val persisted = joinTail(listOfNotNull(last))

  private fun isSavedInPrefix(part: ConversationMessage): Boolean {
    val hasRichSurface = part.a2uiSurfaces.isNotEmpty() || part.chatPreviews.isNotEmpty() || part.mcpAppSurfaces.isNotEmpty()
    val allRichSurfacesSaved = hasRichSurface &&
      part.a2uiSurfaces.all { it.id in savedPrefixSurfaceIds } &&
      part.chatPreviews.all { (it.id to it.sourceHash) in savedPrefixPreviewKeys } &&
      part.mcpAppSurfaces.all { it.surfaceId in savedPrefixMcpAppIds }
    return (allRichSurfacesSaved && part.text.isBlank()) ||
      (part.answerConfirmed && part.role == "assistant" && !part.turnId.isNullOrBlank() &&
        part.text.isNotBlank() && !hasRichSurface &&
        (part.turnId to part.text.trim()) in savedPrefixTurnTexts)
  }

  private fun joinTail(tail: List<ConversationMessage>): List<ConversationMessage> {
    val unique = ensureUniqueRenderIds(tail, prefixKeys, prefix.size)
    return if (prefix.isEmpty()) unique else ProjectedRows(prefix, unique)
  }

  fun withLive(
    live: List<ConversationMessage>,
    trailingOptimistic: ConversationMessage? = null,
  ): List<ConversationMessage> {
    if (live.isEmpty() && trailingOptimistic == null) return persisted
    val rows = ArrayList<ConversationMessage>(live.size + 2)
    last?.let { rows.add(it) }
    live.filter { it.isVisibleInTimeline() }.filterNot { it.id in saved || isSavedInPrefix(it) }.forEach { part ->
      val previous = rows.lastOrNull()
      if (previous?.role == "assistant" && part.role == "assistant" && part.turnId != null && part.turnId == previous.turnId) {
        // Gateway history uses transcript row IDs while realtime uses generated message IDs.
        if (part.answerConfirmed && part.text.isNotBlank() && previous.text.trim() == part.text.trim() &&
          previous.sourceIds.all { it in saved }) {
          rows[rows.lastIndex] = previous.copy(sourceIds = previous.sourceIds + part.sourceIds,
            executionStepCount = maxOf(previous.executionStepCount, part.executionStepCount),
            transcriptEntryId = previous.transcriptEntryId ?: part.transcriptEntryId,
            replyTo = previous.replyTo ?: part.replyTo)
          return@forEach
        }
        rows[rows.lastIndex] = previous.copy(id = part.id, renderId = previous.renderId,
          text = listOf(previous.text, part.text).filter(String::isNotBlank).joinToString("\n"),
          sourceIds = previous.sourceIds + part.sourceIds,
          generatedMediaIds = (previous.generatedMediaIds + part.generatedMediaIds).distinct(),
          a2uiSurfaces = mergeChatA2uiSurfaces(previous.a2uiSurfaces, part.a2uiSurfaces),
          chatPreviews = mergeChatPreviewSurfaces(previous.chatPreviews, part.chatPreviews),
          mcpAppSurfaces = mergeChatMcpAppSurfaces(previous.mcpAppSurfaces, part.mcpAppSurfaces),
          timestampMs = previous.timestampMs ?: part.timestampMs,
          conversationSurface = previous.conversationSurface || part.conversationSurface,
          answerConfirmed = previous.answerConfirmed && part.answerConfirmed,
          executionStepCount = maxOf(previous.executionStepCount, part.executionStepCount),
          transcriptEntryId = part.transcriptEntryId ?: previous.transcriptEntryId,
          replyTo = previous.replyTo ?: part.replyTo)
      } else rows += part
    }
    trailingOptimistic?.let { rows += it }
    return joinTail(rows)
  }
}

private class ProjectedRows(
  private val prefix: List<ConversationMessage>,
  private val tail: List<ConversationMessage>,
) : AbstractList<ConversationMessage>(), RandomAccess {
  override val size = prefix.size + tail.size
  override fun get(index: Int) = if (index < prefix.size) prefix[index] else tail[index - prefix.size]
  override fun equals(other: Any?): Boolean =
    if (other is ProjectedRows && other.prefix === prefix) tail == other.tail else super.equals(other)
  override fun hashCode(): Int = super.hashCode()
}

/** Guarantees every LazyColumn item receives a distinct renderId even across split/overlap merges. */
internal fun ensureUniqueRenderIds(
  messages: List<ConversationMessage>,
  reserved: Set<String> = emptySet(),
  offset: Int = 0,
): List<ConversationMessage> {
  if (messages.isEmpty() || (offset == 0 && messages.size == 1 && messages[0].renderId.isNotBlank())) return messages
  val used = HashSet<String>(messages.size)
  fun claim(key: String) = key !in reserved && used.add(key)
  var changed = false
  val result = ArrayList<ConversationMessage>(messages.size)
  messages.forEachIndexed { index, message ->
    val base = message.renderId.ifBlank { message.id.ifBlank { "msg-${offset + index}" } }
    if (claim(base)) {
      if (base == message.renderId) result.add(message)
      else {
        changed = true
        result.add(message.copy(renderId = base))
      }
    } else {
      changed = true
      val unique = message.id.takeIf { it.isNotBlank() && claim(it) } ?: run {
        var suffix = 1
        var candidate = "$base#$suffix"
        while (!claim(candidate)) {
          suffix++
          candidate = "$base#$suffix"
        }
        candidate
      }
      result.add(message.copy(renderId = unique))
    }
  }
  return if (changed) result else messages
}
