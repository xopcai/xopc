package ai.xopc.mobile.gateway

import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

data class MemoryDocMeta(
  val docId: String,
  val relPath: String,
  val kind: String,
  val title: String,
  val scopeType: String,
  val scopeId: String,
  val summary: String,
  val lineCount: Int,
  val charCount: Int,
  val entryCount: Int,
  val updatedAt: Long,
)

data class MemoryTreeResponse(
  val memoryDir: String,
  val profile: MemoryDocMeta?,
  val projects: List<MemoryDocMeta>,
  val topics: List<MemoryDocMeta>,
  val agents: List<MemoryDocMeta>,
  val journals: List<MemoryDocMeta>,
  val recentRevisionCount: Int,
  val totalEntries: Int,
  val profileCharLimit: Int,
  val lastDreamingSummary: String? = null,
)

data class MemoryDocFrontmatter(
  val id: String,
  val title: String,
  val kind: String,
  val scope: String,
  val scopeType: String,
  val scopeId: String,
  val summary: String,
  val updated: String,
)

data class MemoryParsedEntry(
  val entryKey: String,
  val docId: String,
  val sectionTitle: String,
  val entryDate: String?,
  val pinned: Boolean,
  val isHardRule: Boolean,
  val checked: Boolean?,
  val origin: String,
  val sourceRef: String?,
  val rawText: String,
  val cleanText: String,
)

data class MemoryParsedSection(
  val title: String,
  val bodyText: String,
  val entries: List<MemoryParsedEntry>,
)

data class MemoryParsedDoc(
  val docId: String,
  val relPath: String,
  val frontmatter: MemoryDocFrontmatter,
  val narrativeSummary: String?,
  val sections: List<MemoryParsedSection>,
  val rawMarkdown: String,
  val lineCount: Int,
  val charCount: Int,
  val updatedAt: Long,
)

data class MemoryReceipt(
  val status: String,
  val revisionId: String?,
  val docId: String,
  val docTitle: String,
  val summary: String,
  val newContent: String? = null,
)

data class TurnMemoryReference(
  val id: String,
  val objectType: String,
  val objectId: String,
  val content: String,
  val origin: String,
  val sourceLabel: String,
  val docId: String? = null,
  val docTitle: String? = null,
  val sectionTitle: String? = null,
  val entryKey: String? = null,
  val entryDate: String? = null,
  val sourceRef: String? = null,
)

data class MemoryRevision(
  val revisionId: String,
  val batchId: String,
  val docId: String,
  val relPath: String,
  val docTitle: String,
  val actor: String,
  val action: String,
  val summary: String,
  val diffUnified: String,
  val createdAt: Long,
  val revertedAt: Long?,
)

data class MemorySearchHit(
  val entryKey: String,
  val docId: String,
  val docTitle: String,
  val docKind: String,
  val sectionTitle: String,
  val entryDate: String?,
  val cleanText: String,
  val finalScore: Double,
)

data class MemoryQuickCorrectResult(
  val batchId: String,
  val receipts: List<MemoryReceipt>,
  val doc: MemoryParsedDoc,
)

data class MemoryConsolidationResult(
  val batchId: String,
  val summary: String,
)

data class MemoryPrivacySettings(
  val memoryEnabled: Boolean = true,
  val showMemoryReferences: Boolean = true,
  val sensitiveWritePolicy: String = "confirm",
)

data class MemoryPatchRequest(
  val action: String,
  val section: String? = null,
  val content: String? = null,
  val entryKey: String? = null,
  val pinned: Boolean? = null,
  val isHardRule: Boolean? = null,
  val checked: Boolean? = null,
  val recordHistory: Boolean? = null,
)

class MemoryRepository(private val gateway: GatewaySession) {
  private fun encodeQuery(value: String): String = URLEncoder.encode(value, StandardCharsets.UTF_8.name())
  private fun encodePath(value: String): String = URLEncoder.encode(value, StandardCharsets.UTF_8.name()).replace("+", "%20")

  fun fetchTree(): MemoryTreeResponse = parseTree(gateway.request("/api/memory/tree"))

  fun fetchDoc(docId: String): MemoryParsedDoc {
    val root = JSONObject(gateway.request("/api/memory/docs/${encodePath(docId)}"))
    return parseDoc(root.getJSONObject("doc"))
  }

  fun createDoc(kind: String, title: String, summary: String? = null): MemoryParsedDoc {
    val body = JSONObject().put("kind", kind).put("title", title)
    if (!summary.isNullOrBlank()) body.put("summary", summary)
    val root = JSONObject(gateway.request("/api/memory/docs", "POST", body.toString()))
    return parseDoc(root.getJSONObject("doc"))
  }

  fun patchDoc(docId: String, patch: MemoryPatchRequest): Pair<MemoryReceipt, MemoryParsedDoc> {
    val body = JSONObject().put("action", patch.action)
    patch.section?.let { body.put("section", it) }
    patch.content?.let { body.put("content", it) }
    patch.entryKey?.let { body.put("entryKey", it) }
    patch.pinned?.let { body.put("pinned", it) }
    patch.isHardRule?.let { body.put("isHardRule", it) }
    patch.checked?.let { body.put("checked", it) }
    patch.recordHistory?.let { body.put("recordHistory", it) }
    val root = JSONObject(gateway.request("/api/memory/docs/${encodePath(docId)}/patch", "POST", body.toString()))
    return parseReceipt(root.getJSONObject("receipt")) to parseDoc(root.getJSONObject("doc"))
  }

  fun saveDocRaw(docId: String, rawMarkdown: String): MemoryParsedDoc {
    val body = JSONObject().put("rawMarkdown", rawMarkdown)
    val root = JSONObject(gateway.request("/api/memory/docs/${encodePath(docId)}/raw", "PUT", body.toString()))
    return parseDoc(root.getJSONObject("doc"))
  }

  fun deleteDoc(docId: String) {
    gateway.request("/api/memory/docs/${encodePath(docId)}", "DELETE")
  }

  fun quickCorrect(instruction: String): MemoryQuickCorrectResult {
    val body = JSONObject().put("instruction", instruction)
    val root = JSONObject(gateway.request("/api/memory/quick-correct", "POST", body.toString()))
    val arr = root.optJSONArray("receipts") ?: JSONArray()
    val receipts = (0 until arr.length()).map { parseReceipt(arr.getJSONObject(it)) }
    return MemoryQuickCorrectResult(root.optString("batchId"), receipts, parseDoc(root.getJSONObject("doc")))
  }

  fun search(query: String): List<MemorySearchHit> {
    val root = JSONObject(gateway.request("/api/memory/search?q=${encodeQuery(query)}"))
    val arr = root.optJSONArray("hits") ?: JSONArray()
    return (0 until arr.length()).map { idx ->
      val o = arr.getJSONObject(idx)
      MemorySearchHit(
        entryKey = o.getString("entryKey"),
        docId = o.getString("docId"),
        docTitle = o.optString("docTitle"),
        docKind = o.optString("docKind"),
        sectionTitle = o.optString("sectionTitle"),
        entryDate = o.optString("entryDate").takeIf { !o.isNull("entryDate") && it.isNotBlank() },
        cleanText = o.optString("cleanText"),
        finalScore = o.optDouble("finalScore", 0.0),
      )
    }
  }

  fun fetchRevisions(limit: Int = 40): List<MemoryRevision> {
    val root = JSONObject(gateway.request("/api/memory/revisions?limit=$limit"))
    val arr = root.optJSONArray("revisions") ?: JSONArray()
    return (0 until arr.length()).map { parseRevision(arr.getJSONObject(it)) }
  }

  fun revertRevision(revisionId: String) {
    gateway.request("/api/memory/revisions/${encodePath(revisionId)}/revert", "POST")
  }

  fun consolidate(): MemoryConsolidationResult {
    val root = JSONObject(gateway.request("/api/memory/consolidate", "POST"))
    return MemoryConsolidationResult(root.optString("batchId"), root.optString("summary"))
  }

  fun fetchSettings(): MemoryPrivacySettings {
    val root = JSONObject(gateway.request("/api/memory/settings"))
    val settings = root.optJSONObject("settings") ?: return MemoryPrivacySettings()
    return MemoryPrivacySettings(
      memoryEnabled = settings.optBoolean("memoryEnabled", true),
      showMemoryReferences = settings.optBoolean("showMemoryReferences", true),
      sensitiveWritePolicy = settings.optString("sensitiveWritePolicy", "confirm"),
    )
  }

  fun updateSettings(
    memoryEnabled: Boolean? = null,
    showMemoryReferences: Boolean? = null,
    sensitiveWritePolicy: String? = null,
  ) {
    val body = JSONObject()
    memoryEnabled?.let { body.put("memoryEnabled", it) }
    showMemoryReferences?.let { body.put("showMemoryReferences", it) }
    sensitiveWritePolicy?.let { body.put("sensitiveWritePolicy", it) }
    gateway.request("/api/memory/settings", "PATCH", body.toString())
  }

  fun fetchTurnMemoryReferences(turnId: String): List<TurnMemoryReference> {
    val root = JSONObject(gateway.request("/api/turns/${encodePath(turnId)}/execution-context"))
    val arr = root.optJSONArray("resolvedItems") ?: JSONArray()
    return (0 until arr.length()).mapNotNull { idx ->
      val o = arr.optJSONObject(idx) ?: return@mapNotNull null
      if (!o.optBoolean("included", true)) return@mapNotNull null
      val objectType = o.optString("objectType")
      val objectId = o.optString("objectId")
      val content = o.optString("content").trim()
      if (content.isEmpty()) return@mapNotNull null
      TurnMemoryReference(
        id = "$objectType:$objectId",
        objectType = objectType,
        objectId = objectId,
        content = content,
        origin = o.optString("origin", "observed"),
        sourceLabel = o.optString("sourceLabel", objectType),
        docId = o.optString("docId").takeIf { !o.isNull("docId") && it.isNotBlank() },
        docTitle = o.optString("docTitle").takeIf { !o.isNull("docTitle") && it.isNotBlank() },
        sectionTitle = o.optString("sectionTitle").takeIf { !o.isNull("sectionTitle") && it.isNotBlank() },
        entryKey = o.optString("entryKey").takeIf { !o.isNull("entryKey") && it.isNotBlank() },
        entryDate = o.optString("entryDate").takeIf { !o.isNull("entryDate") && it.isNotBlank() },
        sourceRef = o.optString("sourceRef").takeIf { !o.isNull("sourceRef") && it.isNotBlank() },
      )
    }
  }

  fun submitMemoryFeedback(entryKey: String, docId: String, rating: String) {
    val body = JSONObject()
      .put("entryKey", entryKey)
      .put("docId", docId)
      .put("rating", rating)
    gateway.request("/api/memory/feedback", "POST", body.toString())
  }

  companion object {
    fun parseTree(raw: String): MemoryTreeResponse {
      val json = JSONObject(raw)
      fun parseList(key: String): List<MemoryDocMeta> {
        val arr = json.optJSONArray(key) ?: return emptyList()
        return (0 until arr.length()).map { parseDocMeta(arr.getJSONObject(it)) }
      }
      return MemoryTreeResponse(
        memoryDir = json.optString("memoryDir"),
        profile = json.optJSONObject("profile")?.let(::parseDocMeta),
        projects = parseList("projects"),
        topics = parseList("topics"),
        agents = parseList("agents"),
        journals = parseList("journals"),
        recentRevisionCount = json.optInt("recentRevisionCount", 0),
        totalEntries = json.optInt("totalEntries", 0),
        profileCharLimit = json.optInt("profileCharLimit", 2500),
        lastDreamingSummary = json.optString("lastDreamingSummary").takeIf { !json.isNull("lastDreamingSummary") && it.isNotBlank() },
      )
    }

    private fun parseDocMeta(o: JSONObject): MemoryDocMeta = MemoryDocMeta(
      docId = o.getString("docId"),
      relPath = o.optString("relPath"),
      kind = o.optString("kind"),
      title = o.optString("title"),
      scopeType = o.optString("scopeType", "global"),
      scopeId = o.optString("scopeId", ""),
      summary = o.optString("summary", ""),
      lineCount = o.optInt("lineCount", 0),
      charCount = o.optInt("charCount", 0),
      entryCount = o.optInt("entryCount", 0),
      updatedAt = o.optLong("updatedAt", 0L),
    )

    fun parseDoc(o: JSONObject): MemoryParsedDoc {
      val fm = o.getJSONObject("frontmatter")
      val sectionsArr = o.optJSONArray("sections") ?: JSONArray()
      val sections = (0 until sectionsArr.length()).map { sIdx ->
        val s = sectionsArr.getJSONObject(sIdx)
        val entriesArr = s.optJSONArray("entries") ?: JSONArray()
        val entries = (0 until entriesArr.length()).map { eIdx ->
          val e = entriesArr.getJSONObject(eIdx)
          MemoryParsedEntry(
            entryKey = e.getString("entryKey"),
            docId = e.optString("docId", o.getString("docId")),
            sectionTitle = e.optString("sectionTitle", s.optString("title")),
            entryDate = e.optString("entryDate").takeIf { !e.isNull("entryDate") && it.isNotBlank() },
            pinned = e.optBoolean("pinned", false),
            isHardRule = e.optBoolean("isHardRule", false),
            checked = if (e.isNull("checked")) null else e.optBoolean("checked"),
            origin = e.optString("origin", "explicit"),
            sourceRef = e.optString("sourceRef").takeIf { !e.isNull("sourceRef") && it.isNotBlank() },
            rawText = e.optString("rawText", ""),
            cleanText = e.optString("cleanText", ""),
          )
        }
        MemoryParsedSection(
          title = s.optString("title"),
          bodyText = s.optString("bodyText", ""),
          entries = entries,
        )
      }
      return MemoryParsedDoc(
        docId = o.getString("docId"),
        relPath = o.optString("relPath"),
        frontmatter = MemoryDocFrontmatter(
          id = fm.optString("id"),
          title = fm.optString("title"),
          kind = fm.optString("kind"),
          scope = fm.optString("scope"),
          scopeType = fm.optString("scopeType"),
          scopeId = fm.optString("scopeId"),
          summary = fm.optString("summary", ""),
          updated = fm.optString("updated", ""),
        ),
        narrativeSummary = o.optString("narrativeSummary").takeIf { !o.isNull("narrativeSummary") && it.isNotBlank() },
        sections = sections,
        rawMarkdown = o.optString("rawMarkdown", ""),
        lineCount = o.optInt("lineCount", 0),
        charCount = o.optInt("charCount", 0),
        updatedAt = o.optLong("updatedAt", 0L),
      )
    }

    fun parseReceipt(o: JSONObject): MemoryReceipt = MemoryReceipt(
      status = o.optString("status"),
      revisionId = o.optString("revisionId").takeIf { !o.isNull("revisionId") && it.isNotBlank() },
      docId = o.optString("docId"),
      docTitle = o.optString("docTitle"),
      summary = o.optString("summary"),
      newContent = o.optString("newContent").takeIf { !o.isNull("newContent") && it.isNotBlank() },
    )

    fun extractReceiptsFromWireMessage(item: JSONObject, textContent: JSONArray?): List<MemoryReceipt> {
      val validStatuses = setOf("saved", "updated", "removed")
      val receipts = mutableListOf<MemoryReceipt>()
      fun tryCollect(name: String?, details: JSONObject?, result: String?) {
        val normalized = name?.trim()?.lowercase()?.replace('-', '_') ?: return
        if (normalized != "memory_write") return
        val candidate = details?.optJSONObject("memoryReceipt")
          ?: details?.optJSONObject("receipt")
          ?: result?.trim()?.takeIf { it.startsWith("{") }?.let { raw ->
            runCatching { JSONObject(raw) }.getOrNull()
          }
          ?: return
        val receipt = parseReceipt(candidate)
        if (receipt.status in validStatuses && receipt.docId.isNotBlank()) {
          receipts += receipt
        }
      }
      val directCalls = item.optJSONArray("toolCalls")
      if (directCalls != null) {
        for (i in 0 until directCalls.length()) {
          val call = directCalls.optJSONObject(i) ?: continue
          tryCollect(call.optString("name"), call.optJSONObject("details"), call.optString("result"))
        }
      }
      if (textContent != null) {
        for (i in 0 until textContent.length()) {
          val block = textContent.optJSONObject(i) ?: continue
          if (block.optString("type") !in setOf("tool_use", "toolCall", "tool_call")) continue
          tryCollect(block.optString("name"), block.optJSONObject("details"), block.optString("result"))
        }
      }
      return receipts.distinctBy { it.revisionId ?: "${it.docId}:${it.summary}" }
    }

    private fun parseRevision(o: JSONObject): MemoryRevision = MemoryRevision(
      revisionId = o.getString("revisionId"),
      batchId = o.optString("batchId"),
      docId = o.optString("docId"),
      relPath = o.optString("relPath"),
      docTitle = o.optString("docTitle"),
      actor = o.optString("actor"),
      action = o.optString("action"),
      summary = o.optString("summary"),
      diffUnified = o.optString("diffUnified"),
      createdAt = o.optLong("createdAt", 0L),
      revertedAt = if (o.isNull("revertedAt")) null else o.optLong("revertedAt"),
    )
  }
}
