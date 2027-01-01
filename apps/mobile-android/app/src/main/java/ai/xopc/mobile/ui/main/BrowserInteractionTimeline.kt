package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.BrowserInputFormView
import ai.xopc.mobile.gateway.BrowserTakeoverView
import ai.xopc.mobile.gateway.ConversationMessage

internal fun placeBrowserInteractions(
  timeline: List<AutomationTimelineEntry>,
  conversationId: String?,
  forms: List<BrowserInputFormView>,
  takeovers: List<BrowserTakeoverView>,
  hasOlderHistory: Boolean,
  loadedHistory: List<ConversationMessage>,
): List<AutomationTimelineEntry> {
  if (conversationId == null || (forms.isEmpty() && takeovers.isEmpty())) return timeline
  val cards = buildList<AutomationTimelineEntry.BrowserEntry> {
    forms.filter { it.conversationId == conversationId }.forEach { add(AutomationTimelineEntry.BrowserEntry.Input(it)) }
    takeovers.filter { it.conversationId == conversationId }.forEach { add(AutomationTimelineEntry.BrowserEntry.Takeover(it)) }
  }.sortedWith(compareBy<AutomationTimelineEntry.BrowserEntry> { it.sortTimeMs }.thenBy { it.key })
  if (cards.isEmpty()) return timeline

  val assistantAnchors = mutableMapOf<String, Int>()
  val userAnchors = mutableMapOf<String, Int>()
  val times = timeline.mapIndexed { index, entry ->
    when (entry) {
      is AutomationTimelineEntry.ChatEntry -> {
        entry.message.turnId?.let { turnId ->
          when (entry.message.role) {
            "assistant" -> assistantAnchors[turnId] = index
            "user" -> userAnchors[turnId] = index
          }
        }
        entry.message.timestampMs?.takeIf { it > 0 }
      }
      else -> entry.sortTimeMs.takeIf { it > 0 }
    }
  }
  val loadedTurnIds = hashSetOf<String>()
  val loadedTurnTimes = mutableMapOf<String, Long>()
  var oldestLoadedMessageTime: Long? = null
  for (message in loadedHistory) {
    val turnId = message.turnId?.takeIf { it.isNotBlank() }
    if (turnId != null) loadedTurnIds.add(turnId)
    val timestamp = message.timestampMs?.takeIf { it > 0 } ?: continue
    if (turnId != null) loadedTurnTimes[turnId] = timestamp
    oldestLoadedMessageTime = oldestLoadedMessageTime?.let { minOf(it, timestamp) } ?: timestamp
  }
  val lastDatedRow = times.indexOfLast { it != null }
  val cardsBySlot = mutableMapOf<Int, MutableList<AutomationTimelineEntry.BrowserEntry>>()
  for (card in cards) {
    val anchor = assistantAnchors[card.runId] ?: userAnchors[card.runId]
    val placementTime = card.sortTimeMs.takeIf { it > 0 } ?: loadedTurnTimes[card.runId]
    val slot = when {
      anchor != null -> anchor + 1
      placementTime == null -> if (card.isTerminal) continue else timeline.size
      hasOlderHistory && card.isTerminal && card.runId !in loadedTurnIds &&
        oldestLoadedMessageTime != null && placementTime < oldestLoadedMessageTime -> continue
      // Tool-only rounds have no visible message. Use creation time, not the latest reply or status update.
      else -> times.indexOfFirst { it != null && it > placementTime }.takeIf { it >= 0 }
        ?: if (lastDatedRow >= 0) lastDatedRow + 1 else timeline.size
    }
    cardsBySlot.getOrPut(slot, ::mutableListOf).add(card)
  }
  if (cardsBySlot.isEmpty()) return timeline
  return buildList {
    timeline.forEachIndexed { index, entry ->
      cardsBySlot[index]?.let(::addAll)
      add(entry)
    }
    cardsBySlot[timeline.size]?.let(::addAll)
  }
}
