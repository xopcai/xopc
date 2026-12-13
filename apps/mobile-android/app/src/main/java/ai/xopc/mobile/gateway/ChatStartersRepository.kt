package ai.xopc.mobile.gateway

import android.content.Context
import android.content.SharedPreferences
import java.net.URLEncoder
import java.time.Instant
import java.time.ZoneId
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import org.json.JSONArray
import org.json.JSONObject

data class ChatStarterGreeting(
  val callName: String? = null,
  val timezone: String? = null,
)

data class ChatStarterScope(
  val kind: String = "global",
  val projectId: String? = null,
  val projectName: String? = null,
)

data class ChatStarterCitation(
  val anchorText: String,
  val sourceType: String,
  val sourceLabel: String,
  val excerpt: String,
  val observedAt: Long? = null,
  val href: String? = null,
)

data class ChatStarterContextBinding(
  val projectId: String? = null,
  val projectName: String? = null,
  val evidenceCount: Int = 0,
)

data class ChatStarterBackgroundAction(
  val kind: String,
  val targetId: String,
  val expectedRevision: Int? = null,
  val label: String,
)

data class ChatStarterFeedbackTarget(
  val kind: String,
  val targetId: String,
  val expectedRevision: Int? = null,
)

data class ChatStarterClarificationOption(
  val id: String,
  val label: String,
)

data class ChatStarterClarification(
  val id: String,
  val revision: Int,
  val question: String,
  val options: List<ChatStarterClarificationOption> = emptyList(),
  val evidenceIds: List<String> = emptyList(),
)

data class ChatStarterCard(
  val id: String,
  val source: String,
  val iconKind: String,
  val title: String,
  val teaser: String,
  val summary: String,
  val citations: List<ChatStarterCitation> = emptyList(),
  val ctaLabel: String,
  val prefillPrompt: String,
  val contextBinding: ChatStarterContextBinding? = null,
  val backgroundAction: ChatStarterBackgroundAction? = null,
  val feedbackTarget: ChatStarterFeedbackTarget? = null,
  val expiresAt: Long? = null,
)

data class ChatStartersResponse(
  val greeting: ChatStarterGreeting = ChatStarterGreeting(),
  val scope: ChatStarterScope = ChatStarterScope(),
  val cards: List<ChatStarterCard> = emptyList(),
  val clarification: ChatStarterClarification? = null,
  val isColdStart: Boolean = false,
  val generatedAt: Long = 0L,
)

enum class StarterFeedbackAction {
  ALREADY_DONE,
  SNOOZED,
  LESS_LIKE_THIS,
  DISCUSSED,
}

data class StarterHttpRequest(
  val path: String,
  val method: String,
  val body: String,
)

data class StarterCitationAnchorSpan(
  val start: Int,
  val end: Int,
  val citationIndex: Int,
  val citation: ChatStarterCitation,
)

private val STARTER_PROJECT_ID = Regex("[A-Za-z0-9_.:-]{1,128}")
private const val DEFAULT_SNOOZE_MS = 4L * 60L * 60L * 1000L
private const val PROACTIVE_DONE_SNOOZE_MS = 24L * 60L * 60L * 1000L
internal const val MAX_STARTER_CARDS = 5

internal fun normalizeStarterLocale(locale: String): String =
  if (locale.trim().lowercase().startsWith("zh")) "zh" else "en"

internal fun buildStartersRequestPath(
  locale: String,
  projectId: String? = null,
  limit: Int = MAX_STARTER_CARDS,
): String {
  val normalizedLocale = normalizeStarterLocale(locale)
  val boundedLimit = limit.coerceIn(1, MAX_STARTER_CARDS)
  val cleanProjectId = projectId?.trim()?.takeIf { it.isNotEmpty() && it.matches(STARTER_PROJECT_ID) }
  val builder = StringBuilder("/api/home/starters?locale=")
    .append(URLEncoder.encode(normalizedLocale, "UTF-8"))
  if (cleanProjectId != null) {
    builder.append("&projectId=").append(URLEncoder.encode(cleanProjectId, "UTF-8"))
  }
  builder.append("&limit=").append(boundedLimit)
  return builder.toString()
}

internal fun parseChatStartersResponse(rawJson: String): ChatStartersResponse {
  val root = JSONObject(rawJson)
  val payload = if (root.has("payload") && !root.isNull("payload")) {
    require(root.optBoolean("ok", true)) { "STARTERS_NOT_OK" }
    root.getJSONObject("payload")
  } else {
    root
  }

  val greetingObj = payload.optJSONObject("greeting")
  val greeting = ChatStarterGreeting(
    callName = greetingObj?.optCleanString("callName"),
    timezone = greetingObj?.optCleanString("timezone"),
  )

  val scopeObj = payload.optJSONObject("scope")
  val scope = ChatStarterScope(
    kind = scopeObj?.optCleanString("kind") ?: "global",
    projectId = scopeObj?.optCleanString("projectId"),
    projectName = scopeObj?.optCleanString("projectName"),
  )

  val cardsArray = payload.optJSONArray("cards") ?: JSONArray()
  val cards = buildList {
    for (i in 0 until cardsArray.length()) {
      val item = cardsArray.optJSONObject(i) ?: continue
      val id = item.optCleanString("id") ?: continue
      val title = item.optCleanString("title") ?: continue
      val ctaLabel = item.optCleanString("ctaLabel") ?: continue
      val prefillPrompt = item.optCleanString("prefillPrompt") ?: continue
      val citationsArray = item.optJSONArray("citations") ?: JSONArray()
      val citations = buildList {
        for (c in 0 until citationsArray.length()) {
          val citObj = citationsArray.optJSONObject(c) ?: continue
          val sourceLabel = citObj.optCleanString("sourceLabel") ?: continue
          add(
            ChatStarterCitation(
              anchorText = citObj.optCleanString("anchorText") ?: sourceLabel,
              sourceType = citObj.optCleanString("sourceType") ?: "project",
              sourceLabel = sourceLabel,
              excerpt = citObj.optCleanString("excerpt").orEmpty(),
              observedAt = citObj.optNullableLong("observedAt"),
              href = citObj.optCleanString("href"),
            ),
          )
        }
      }
      val contextObj = item.optJSONObject("contextBinding")
      val contextBinding = contextObj?.let { ctx ->
        val projectId = ctx.optCleanString("projectId")
        val projectName = ctx.optCleanString("projectName")
        val evidenceCount = ctx.optInt("evidenceCount", 0).coerceAtLeast(0)
        if (projectId != null || projectName != null || evidenceCount > 0) {
          ChatStarterContextBinding(projectId, projectName, evidenceCount)
        } else null
      }
      val bgObj = item.optJSONObject("backgroundAction")
      val backgroundAction = bgObj?.let { bg ->
        val kind = bg.optCleanString("kind")
        val targetId = bg.optCleanString("targetId")
        val label = bg.optCleanString("label")
        if (kind != null && targetId != null && label != null) {
          ChatStarterBackgroundAction(
            kind = kind,
            targetId = targetId,
            expectedRevision = bg.optNullableInt("expectedRevision"),
            label = label,
          )
        } else null
      }
      val fbObj = item.optJSONObject("feedbackTarget")
      val feedbackTarget = fbObj?.let { fb ->
        val kind = fb.optCleanString("kind")
        val targetId = fb.optCleanString("targetId")
        if (kind != null && targetId != null) {
          ChatStarterFeedbackTarget(
            kind = kind,
            targetId = targetId,
            expectedRevision = fb.optNullableInt("expectedRevision"),
          )
        } else null
      }
      add(
        ChatStarterCard(
          id = id,
          source = item.optCleanString("source") ?: "home_opportunity",
          iconKind = item.optCleanString("iconKind") ?: "research",
          title = title,
          teaser = item.optCleanString("teaser").orEmpty(),
          summary = item.optCleanString("summary").orEmpty(),
          citations = citations,
          ctaLabel = ctaLabel,
          prefillPrompt = prefillPrompt,
          contextBinding = contextBinding,
          backgroundAction = backgroundAction,
          feedbackTarget = feedbackTarget,
          expiresAt = item.optNullableLong("expiresAt"),
        ),
      )
    }
  }

  val clarObj = payload.optJSONObject("clarification")
  val clarification = clarObj?.let { clar ->
    val id = clar.optCleanString("id")
    val question = clar.optCleanString("question")
    if (id != null && question != null) {
      val optsArr = clar.optJSONArray("options") ?: JSONArray()
      val options = buildList {
        for (i in 0 until optsArr.length()) {
          val o = optsArr.optJSONObject(i) ?: continue
          val oid = o.optCleanString("id") ?: continue
          val label = o.optCleanString("label") ?: continue
          add(ChatStarterClarificationOption(oid, label))
        }
      }
      val evArr = clar.optJSONArray("evidenceIds") ?: JSONArray()
      val evidenceIds = buildList {
        for (i in 0 until evArr.length()) {
          val eid = evArr.optString(i).trim()
          if (eid.isNotEmpty()) add(eid)
        }
      }
      ChatStarterClarification(
        id = id,
        revision = clar.optInt("revision", 0),
        question = question,
        options = options,
        evidenceIds = evidenceIds,
      )
    } else null
  }

  return ChatStartersResponse(
    greeting = greeting,
    scope = scope,
    cards = cards,
    clarification = clarification,
    isColdStart = payload.optBoolean("isColdStart", false),
    generatedAt = payload.optLong("generatedAt", 0L),
  )
}

internal fun filterActiveStarterCards(
  cards: List<ChatStarterCard>,
  dismissedIds: Set<String>,
  nowMs: Long = System.currentTimeMillis(),
  maxCount: Int = MAX_STARTER_CARDS,
): List<ChatStarterCard> {
  if (cards.isEmpty() || maxCount <= 0) return emptyList()
  return cards.asSequence()
    .filter { card ->
      val expired = card.expiresAt != null && card.expiresAt <= nowMs
      val dismissedByCardId = card.id in dismissedIds
      val dismissedByReadinessTarget = card.feedbackTarget?.kind == "readiness_idea" &&
        card.feedbackTarget.targetId in dismissedIds
      !expired && !dismissedByCardId && !dismissedByReadinessTarget
    }
    .take(maxCount)
    .toList()
}

internal fun formatStarterGreeting(
  callName: String?,
  timezone: String?,
  isZh: Boolean,
  nowEpochMs: Long = System.currentTimeMillis(),
): Pair<String, String> {
  val zone = timezone?.trim()?.takeIf(String::isNotEmpty)?.let { tz ->
    runCatching { ZoneId.of(tz) }.getOrNull()
  } ?: ZoneId.systemDefault()
  val hour = Instant.ofEpochMilli(nowEpochMs).atZone(zone).hour
  val cleanName = callName?.trim()?.takeIf(String::isNotEmpty)

  return if (isZh) {
    val period = when (hour) {
      in 5..11 -> "早上好"
      in 12..17 -> "下午好"
      else -> "晚上好"
    }
    val headline = if (cleanName != null) "$cleanName，$period" else period
    val subtitle = when (hour) {
      in 5..11 -> "今天想先推进什么？"
      in 12..17 -> "下午想推进什么？"
      else -> "今晚想推进什么？"
    }
    headline to subtitle
  } else {
    val period = when (hour) {
      in 5..11 -> "Good morning"
      in 12..17 -> "Good afternoon"
      else -> "Good evening"
    }
    val headline = if (cleanName != null) "$period, $cleanName" else period
    headline to "What would you like to move forward?"
  }
}

private fun encodePathSegment(raw: String): String =
  URLEncoder.encode(raw, "UTF-8").replace("+", "%20")

internal fun buildStarterFeedbackRequest(
  target: ChatStarterFeedbackTarget,
  action: StarterFeedbackAction,
  idempotencyKey: String = UUID.randomUUID().toString(),
  nowMs: Long = System.currentTimeMillis(),
): StarterHttpRequest? {
  val encodedId = encodePathSegment(target.targetId)
  return when (target.kind) {
    "home_opportunity" -> {
      if (action == StarterFeedbackAction.DISCUSSED) {
        val body = JSONObject()
          .put("mode", "discuss")
          .put("idempotencyKey", idempotencyKey)
        if (target.expectedRevision != null) {
          body.put("expectedRevision", target.expectedRevision)
        }
        return StarterHttpRequest(
          path = "/api/home/opportunities/$encodedId/action",
          method = "POST",
          body = body.toString(),
        )
      }
      val kindValue = when (action) {
        StarterFeedbackAction.ALREADY_DONE -> "already_done"
        StarterFeedbackAction.SNOOZED -> "snoozed"
        StarterFeedbackAction.LESS_LIKE_THIS -> "less_like_this"
        StarterFeedbackAction.DISCUSSED -> error("unreachable")
      }
      val body = JSONObject()
        .put("idempotencyKey", idempotencyKey)
        .put("kind", kindValue)
      if (target.expectedRevision != null) {
        body.put("expectedRevision", target.expectedRevision)
      }
      if (action == StarterFeedbackAction.SNOOZED) {
        body.put("snoozedUntil", nowMs + DEFAULT_SNOOZE_MS)
      }
      StarterHttpRequest(
        path = "/api/home/opportunities/$encodedId/feedback",
        method = "POST",
        body = body.toString(),
      )
    }
    "proactive_item" -> {
      val body = JSONObject().put("idempotencyKey", idempotencyKey)
      when (action) {
        StarterFeedbackAction.SNOOZED -> {
          body.put("action", "snooze").put("untilMs", nowMs + DEFAULT_SNOOZE_MS)
        }
        StarterFeedbackAction.LESS_LIKE_THIS -> {
          body.put("action", "mute_rule").put("mode", "digest_only")
        }
        StarterFeedbackAction.ALREADY_DONE, StarterFeedbackAction.DISCUSSED -> {
          body.put("action", "snooze").put("untilMs", nowMs + PROACTIVE_DONE_SNOOZE_MS)
        }
      }
      StarterHttpRequest(
        path = "/api/proactive/inbox/$encodedId/act",
        method = "POST",
        body = body.toString(),
      )
    }
    "follow_up_matter" -> {
      val status = when (action) {
        StarterFeedbackAction.ALREADY_DONE -> "resolved"
        StarterFeedbackAction.SNOOZED, StarterFeedbackAction.LESS_LIKE_THIS -> "paused"
        StarterFeedbackAction.DISCUSSED -> return null
      }
      val body = JSONObject().put("status", status)
      if (target.expectedRevision != null) {
        body.put("expectedRevision", target.expectedRevision)
      }
      StarterHttpRequest(
        path = "/api/proactivity/matters/$encodedId",
        method = "PATCH",
        body = body.toString(),
      )
    }
    "readiness_idea" -> null
    else -> null
  }
}

internal fun buildStarterBackgroundActionRequest(
  action: ChatStarterBackgroundAction,
  idempotencyKey: String = UUID.randomUUID().toString(),
): StarterHttpRequest? {
  val encodedId = encodePathSegment(action.targetId)
  return when (action.kind) {
    "start_opportunity" -> {
      val body = JSONObject()
        .put("mode", "start")
        .put("idempotencyKey", idempotencyKey)
      if (action.expectedRevision != null) {
        body.put("expectedRevision", action.expectedRevision)
      }
      StarterHttpRequest(
        path = "/api/home/opportunities/$encodedId/action",
        method = "POST",
        body = body.toString(),
      )
    }
    "approve_proactive_item" -> {
      val body = JSONObject()
        .put("action", "approve")
        .put("idempotencyKey", idempotencyKey)
      StarterHttpRequest(
        path = "/api/proactive/inbox/$encodedId/act",
        method = "POST",
        body = body.toString(),
      )
    }
    else -> null
  }
}

/** Finds non-overlapping character spans in [summary] that match citation anchor texts. */
internal fun findCitationAnchorRanges(
  summary: String,
  citations: List<ChatStarterCitation>,
): List<StarterCitationAnchorSpan> {
  if (summary.isBlank() || citations.isEmpty()) return emptyList()
  val matched = mutableListOf<StarterCitationAnchorSpan>()
  citations.forEachIndexed { index, citation ->
    val anchor = citation.anchorText.trim()
    if (anchor.isEmpty()) return@forEachIndexed
    var searchStart = 0
    while (searchStart < summary.length) {
      val pos = summary.indexOf(anchor, startIndex = searchStart, ignoreCase = true)
      if (pos < 0) break
      val end = pos + anchor.length
      val overlaps = matched.any { pos < it.end && end > it.start }
      if (!overlaps) {
        matched += StarterCitationAnchorSpan(pos, end, index, citation)
        break
      }
      searchStart = pos + 1
    }
  }
  return matched.sortedBy { it.start }
}

interface ChatStartersCacheStore {
  fun readSnapshot(gatewayId: String, projectId: String?): String?
  fun writeSnapshot(gatewayId: String, projectId: String?, rawJson: String)
  fun readDismissedReadinessIds(gatewayId: String): Set<String>
  fun addDismissedReadinessId(gatewayId: String, id: String)
  fun clearGateway(gatewayId: String)
  fun clearAllSnapshots() {}
  fun hasSnapshotEntries(): Boolean = false
}

internal class SharedPreferencesChatStartersCacheStore(context: Context) : ChatStartersCacheStore {
  private val prefs: SharedPreferences =
    context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
  private val snapshotMemory = ConcurrentHashMap<String, String>()
  private val dismissedMemory = ConcurrentHashMap<String, Set<String>>()

  override fun readSnapshot(gatewayId: String, projectId: String?): String? {
    if (gatewayId.isBlank()) return null
    val key = snapshotKey(gatewayId, projectId)
    snapshotMemory[key]?.let { return it }
    val persisted = prefs.getString(key, null) ?: return null
    snapshotMemory[key] = persisted
    return persisted
  }

  override fun writeSnapshot(gatewayId: String, projectId: String?, rawJson: String) {
    if (gatewayId.isBlank() || rawJson.isBlank()) return
    val key = snapshotKey(gatewayId, projectId)
    snapshotMemory[key] = rawJson
    prefs.edit().putString(key, rawJson).apply()
  }

  override fun readDismissedReadinessIds(gatewayId: String): Set<String> {
    if (gatewayId.isBlank()) return emptySet()
    val key = dismissedKey(gatewayId)
    dismissedMemory[key]?.let { return it }
    val persisted = prefs.getStringSet(key, null)?.toSet().orEmpty()
    dismissedMemory[key] = persisted
    return persisted
  }

  override fun addDismissedReadinessId(gatewayId: String, id: String) {
    if (gatewayId.isBlank() || id.isBlank()) return
    val key = dismissedKey(gatewayId)
    val next = readDismissedReadinessIds(gatewayId) + id
    dismissedMemory[key] = next
    prefs.edit().putStringSet(key, next).apply()
  }

  override fun clearGateway(gatewayId: String) {
    if (gatewayId.isBlank()) return
    val snapPrefix = "snap:$gatewayId:"
    val dismissKey = dismissedKey(gatewayId)
    snapshotMemory.keys.filter { it.startsWith(snapPrefix) }.forEach { snapshotMemory.remove(it) }
    dismissedMemory.remove(dismissKey)
    val editor = prefs.edit()
    prefs.all.keys.forEach { key ->
      if (key.startsWith(snapPrefix) || key == dismissKey) editor.remove(key)
    }
    editor.apply()
  }

  override fun clearAllSnapshots() {
    snapshotMemory.clear()
    val keysToRemove = prefs.all.keys.filter { it.startsWith(SNAPSHOT_PREFIX) }
    if (keysToRemove.isEmpty()) return
    val editor = prefs.edit()
    keysToRemove.forEach { editor.remove(it) }
    editor.commit()
  }

  override fun hasSnapshotEntries(): Boolean =
    snapshotMemory.isNotEmpty() || prefs.all.keys.any { it.startsWith(SNAPSHOT_PREFIX) }

  private fun snapshotKey(gatewayId: String, projectId: String?): String =
    "$SNAPSHOT_PREFIX$gatewayId:${projectId?.trim().orEmpty().ifEmpty { "__global__" }}"

  private fun dismissedKey(gatewayId: String): String = "dismissed_readiness:$gatewayId"

  companion object {
    internal const val PREFS_NAME = "xopc_chat_starters_v1"
    internal const val SNAPSHOT_PREFIX = "snap:"
  }
}

class ChatStartersRepository internal constructor(
  private val gateway: GatewaySession,
  private val cache: ChatStartersCacheStore,
) {
  constructor(context: Context, gateway: GatewaySession) : this(
    gateway = gateway,
    cache = SharedPreferencesChatStartersCacheStore(context),
  )

  fun readCached(
    gatewayId: String,
    projectId: String? = null,
    sessionDismissedIds: Set<String> = emptySet(),
    nowMs: Long = System.currentTimeMillis(),
  ): ChatStartersResponse? {
    val raw = cache.readSnapshot(gatewayId, projectId) ?: return null
    val parsed = runCatching { parseChatStartersResponse(raw) }.getOrNull() ?: return null
    val dismissed = cache.readDismissedReadinessIds(gatewayId) + sessionDismissedIds
    return parsed.copy(cards = filterActiveStarterCards(parsed.cards, dismissed, nowMs))
  }

  fun fetch(
    gatewayId: String,
    locale: String,
    projectId: String? = null,
    limit: Int = MAX_STARTER_CARDS,
    sessionDismissedIds: Set<String> = emptySet(),
    nowMs: Long = System.currentTimeMillis(),
  ): ChatStartersResponse {
    val path = buildStartersRequestPath(locale = locale, projectId = projectId, limit = limit)
    val raw = gateway.request(path = path, method = "GET", expectedGatewayId = gatewayId)
    val parsed = parseChatStartersResponse(raw)
    cache.writeSnapshot(gatewayId, projectId, raw)
    val dismissed = cache.readDismissedReadinessIds(gatewayId) + sessionDismissedIds
    return parsed.copy(cards = filterActiveStarterCards(parsed.cards, dismissed, nowMs))
  }

  fun dismissedReadinessIds(gatewayId: String): Set<String> =
    cache.readDismissedReadinessIds(gatewayId)

  fun recordFeedback(
    gatewayId: String,
    card: ChatStarterCard,
    action: StarterFeedbackAction,
    nowMs: Long = System.currentTimeMillis(),
  ) {
    val target = card.feedbackTarget
    if (target?.kind == "readiness_idea") {
      cache.addDismissedReadinessId(gatewayId, target.targetId)
      cache.addDismissedReadinessId(gatewayId, card.id)
    } else if (target != null) {
      val req = buildStarterFeedbackRequest(target, action, nowMs = nowMs)
      if (req != null) {
        gateway.request(
          path = req.path,
          method = req.method,
          body = req.body,
          expectedGatewayId = gatewayId,
        )
      }
    }
    val syncAction = when (action) {
      StarterFeedbackAction.DISCUSSED -> "consumed"
      StarterFeedbackAction.ALREADY_DONE -> "done"
      StarterFeedbackAction.SNOOZED -> "snoozed"
      StarterFeedbackAction.LESS_LIKE_THIS -> "muted"
    }
    val syncBody = JSONObject()
      .put("itemKey", card.id)
      .put("surface", "mobile_starter")
      .put("action", syncAction)
      .apply {
        if (action == StarterFeedbackAction.SNOOZED) put("untilMs", nowMs + DEFAULT_SNOOZE_MS)
      }
      .toString()
    runCatching {
      gateway.request(
        path = "/api/proactivity/attention-sync/consume",
        method = "POST",
        body = syncBody,
        expectedGatewayId = gatewayId,
      )
    }
  }

  fun executeBackgroundAction(
    gatewayId: String,
    action: ChatStarterBackgroundAction,
  ) {
    val req = buildStarterBackgroundActionRequest(action)
      ?: throw IllegalArgumentException("UNSUPPORTED_BACKGROUND_ACTION")
    val raw = gateway.request(
      path = req.path,
      method = req.method,
      body = req.body,
      expectedGatewayId = gatewayId,
    )
    if (raw.isNotBlank()) {
      val obj = runCatching { JSONObject(raw) }.getOrNull()
      if (obj != null && obj.has("ok") && !obj.optBoolean("ok", true)) {
        throw IllegalStateException(obj.optCleanString("error") ?: "STARTER_ACTION_FAILED")
      }
    }
  }

  fun clearGateway(gatewayId: String) {
    cache.clearGateway(gatewayId)
  }

  fun clearAllSnapshots() {
    cache.clearAllSnapshots()
  }

  fun hasCachedSnapshots(): Boolean = cache.hasSnapshotEntries()
}

private fun JSONObject.optCleanString(key: String): String? =
  if (isNull(key)) null else optString(key).trim().takeIf(String::isNotEmpty)

private fun JSONObject.optNullableLong(key: String): Long? =
  if (!has(key) || isNull(key)) null else runCatching { getLong(key) }.getOrNull()

private fun JSONObject.optNullableInt(key: String): Int? =
  if (!has(key) || isNull(key)) null else runCatching { getInt(key) }.getOrNull()
