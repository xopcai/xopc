package ai.xopc.mobile.gateway

import android.util.LruCache
import java.io.File
import java.net.URLEncoder

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runInterruptible
import org.json.JSONObject

internal enum class GeneratedMediaKind(val path: String, val extension: String) {
  Music("music", ".mp3"),
  Video("video", ".mp4"),
  Image("image", ".png"),
}

internal data class GeneratedImageArtifact(
  val index: Int,
  val mediaUri: String,
  val mimeType: String,
  val width: Int? = null,
  val height: Int? = null,
)

internal data class GeneratedMediaItem(
  val id: String,
  val kind: GeneratedMediaKind,
  val order: Long,
  val title: String?,
  val prompt: String?,
  val lyrics: String?,
  val state: String?,
  val error: String?,
  val duration: Int?,
  val resolution: String?,
  val ratio: String?,
  val version: Int?,
  val draftRevision: Int?,
  val canConfirm: Boolean,
  val costFen: Int?,
  val creditMicro: Long?,
  val aspectRatio: String? = null,
  val count: Int? = null,
  val images: List<GeneratedImageArtifact> = emptyList(),
  val errorCode: String? = null,
) {
  val isDraft get() = draftRevision != null
  val active get() = state in listOf("queued", "submitted", "submitting", "running", "saving")
}

internal data class GeneratedMediaScope(
  val gatewayId: String,
  val deviceId: String,
  val conversationId: String,
  val transcriptId: String,
)

class GeneratedMediaAccess internal constructor(private val gateway: GatewaySession) {
  private data class Snapshot(val updatedAt: Long, val items: List<GeneratedMediaItem>)
  private val snapshots = LruCache<GeneratedMediaScope, Snapshot>(8)

  internal fun snapshot(scope: GeneratedMediaScope): List<GeneratedMediaItem> =
    snapshots.get(scope)?.takeIf { android.os.SystemClock.elapsedRealtime() - it.updatedAt < 30 * 60 * 1000 }
      ?.items.orEmpty().map { if (it.canConfirm) it.copy(canConfirm = false) else it }

  internal fun cache(scope: GeneratedMediaScope, items: List<GeneratedMediaItem>) {
    snapshots.put(scope, Snapshot(android.os.SystemClock.elapsedRealtime(), items))
  }

  fun clearCache() {
    snapshots.evictAll()
  }

  fun hasCachedEntries(): Boolean = snapshots.size() > 0

  internal suspend fun list(scope: GeneratedMediaScope, kind: GeneratedMediaKind): List<GeneratedMediaItem> =
    runInterruptible(Dispatchers.IO) {
      val response = JSONObject(request(scope, path(kind, scope.conversationId)))
      check(response.string("transcriptId")?.let { it == scope.transcriptId } != false)
      parseGeneratedMedia(response, kind)
    }

  internal suspend fun confirm(scope: GeneratedMediaScope, item: GeneratedMediaItem): GeneratedMediaItem =
    runInterruptible(Dispatchers.IO) {
      val body = JSONObject().put("id", item.id).put("revision", requireNotNull(item.draftRevision))
      val response = JSONObject(request(scope, path(item.kind, scope.conversationId) + "/confirm-draft", "POST", body.toString()))
      check(response.string("transcriptId")?.let { it == scope.transcriptId } != false)
      parseItem(response, item.kind)
    }

  private fun request(scope: GeneratedMediaScope, path: String, method: String = "GET", body: String = ""): String {
    val profile = gateway.currentProfile()
    check(profile?.gatewayId == scope.gatewayId && profile.deviceId == scope.deviceId) { "GATEWAY_CHANGED" }
    val response = gateway.request(path, method, body, expectedGatewayId = scope.gatewayId)
    val after = gateway.currentProfile()
    check(after?.gatewayId == scope.gatewayId && after.deviceId == scope.deviceId) { "GATEWAY_CHANGED" }
    return response
  }

  internal suspend fun playbackUrl(kind: GeneratedMediaKind, conversationId: String, id: String,
    gatewayId: String? = null): String = runInterruptible(Dispatchers.IO) {
    val artifact = if (kind == GeneratedMediaKind.Music) "audio" else "video"
    gateway.mediaPlaybackUrl(path(kind, conversationId) + "/" + encode(id) + "/" + artifact, gatewayId)
  }

  internal suspend fun download(conversationId: String, item: GeneratedMediaItem, destination: File) {
    runInterruptible(Dispatchers.IO) {
      val artifact = if (item.kind == GeneratedMediaKind.Music) "audio" else "video"
      gateway.downloadGeneratedMedia(path(item.kind, conversationId) + "/" + encode(item.id) + "/" + artifact, destination)
    }
  }

  internal suspend fun downloadMusic(gatewayId: String, conversationId: String, id: String, destination: File) {
    runInterruptible(Dispatchers.IO) {
      gateway.downloadGeneratedMedia(path(GeneratedMediaKind.Music, conversationId) + "/" + encode(id) + "/audio",
        destination, expectedGatewayId = gatewayId)
    }
  }

  private fun path(kind: GeneratedMediaKind, id: String) =
    "/api/${kind.path}-generation/sessions/${encode(id)}/jobs"

  private fun encode(segment: String) = URLEncoder.encode(segment, Charsets.UTF_8.name()).replace("+", "%20")
}

internal fun parseGeneratedMedia(response: JSONObject, kind: GeneratedMediaKind): List<GeneratedMediaItem> {
  val jobs = response.getJSONArray("jobs")
  val transcript = response.string("transcriptId")
  val result = (0 until jobs.length()).mapNotNull { index ->
    val job = jobs.optJSONObject(index) ?: return@mapNotNull null
    if (kind == GeneratedMediaKind.Video && (transcript == null || job.string("transcriptId") != transcript)) {
      return@mapNotNull null
    }
    parseItem(job, kind)
  }
  val draft = response.optJSONObject("draft") ?: return result
  if (kind != GeneratedMediaKind.Video || result.any { it.id == draft.string("id") }) return result
  val model = response.string("modelRef")
  return result + parseItem(draft, kind, response.optBoolean("configured") && model != null && draft.string("modelRef") == model)
}

private fun parseItem(item: JSONObject, kind: GeneratedMediaKind, canConfirm: Boolean = false): GeneratedMediaItem {
  val rawImages = item.optJSONArray("images")
  val images = buildList {
    for (i in 0 until (rawImages?.length() ?: 0)) {
      val entry = rawImages?.optJSONObject(i) ?: continue
      val mediaUri = entry.string("mediaUri") ?: continue
      val mimeType = entry.string("mimeType") ?: "image/png"
      add(
        GeneratedImageArtifact(
          index = entry.int("index") ?: i,
          mediaUri = mediaUri,
          mimeType = mimeType,
          width = entry.int("width"),
          height = entry.int("height"),
        ),
      )
    }
  }
  return GeneratedMediaItem(
    id = item.getString("id"), kind = kind, order = item.optLong("draftCreatedAt", item.optLong("createdAt")),
    title = item.string("title") ?: item.string("summary"), prompt = item.string("prompt"), lyrics = item.string("lyrics"),
    state = item.string("state"), error = item.string("error"),
    duration = if (kind == GeneratedMediaKind.Music) item.int("durationMs")?.div(1000) else item.int("duration"),
    resolution = item.string("resolution"), ratio = item.string("ratio"), version = item.int("versionNumber"),
    draftRevision = item.int("revision"), canConfirm = canConfirm, costFen = item.int("estimatedCostFen"),
    creditMicro = item.optLong("estimatedCreditMicro", -1).takeIf { it >= 0 },
    aspectRatio = item.string("aspectRatio"), count = item.int("count"), images = images,
    errorCode = item.string("errorCode"),
  )
}

private fun JSONObject.string(key: String) = (opt(key) as? String)?.takeIf(String::isNotBlank)
private fun JSONObject.int(key: String) = (opt(key) as? Number)?.toInt()

internal fun generatedMediaByReply(items: List<GeneratedMediaItem>, rows: List<ConversationMessage>): Map<String, List<GeneratedMediaItem>> {
  val replies = rows.filter { it.role == "assistant" }
  val anchors = buildMap {
    replies.forEach { reply -> reply.generatedMediaIds.forEach { id -> putIfAbsent(id, reply.renderId) } }
  }
  // Older generated media belongs with its reply, which may be on another page of history.
  return items.filter { it.active || anchors.containsKey(it.id) }
    .groupBy { anchors[it.id].orEmpty() }
}
