package ai.xopc.mobile.gateway

import java.net.URI
import java.time.Instant
import org.json.JSONObject

data class ShareItem(val id: String, val kind: String, val title: String, val url: String,
  val lanUrl: String?, val reachability: String, val hint: String, val expiresAt: String,
  val revoked: Boolean, val expired: Boolean, val hosted: Boolean = true) {
  val active: Boolean get() = !revoked && !expired
}

data class ShareListResult(val items: List<ShareItem>, val hostedConnected: Boolean = true)

data class ShareExtension(val expiresAt: String, val url: String)

/** Authenticated Gateway share management. No server mutation is inferred from a failed request. */
class ShareRepository internal constructor(
  private val request: (path: String, method: String, body: String) -> String,
  private val isCloud: () -> Boolean,
) {
  constructor(gateway: GatewaySession) : this(
    request = { path, method, body -> gateway.request(path, method, body) },
    isCloud = { gateway.currentProfile()?.isCloud == true },
  )

  fun list(): List<ShareItem> = listWithStatus().items

  fun listWithStatus(): ShareListResult {
    var hostedConnected = true
    val hostedItems = try {
      parseList(request("/api/hosted-publications", "GET", ""), defaultHosted = true)
    } catch (error: GatewayHttpException) {
      if (!isHostedShareAuthError(error)) throw error
      hostedConnected = false
      emptyList()
    }
    val localItems = if (isCloud()) {
      emptyList()
    } else {
      try {
        parseList(request("/api/shares", "GET", ""), defaultHosted = false)
      } catch (error: GatewayHttpException) {
        if (error.status in setOf(403, 404, 501)) emptyList() else throw error
      }
    }
    val seen = HashSet<String>(hostedItems.size + localItems.size)
    val merged = buildList(hostedItems.size + localItems.size) {
      for (item in hostedItems) if (seen.add(item.id)) add(item)
      for (item in localItems) if (seen.add(item.id)) add(item)
    }
    return ShareListResult(merged, hostedConnected)
  }

  fun revoke(id: String) = revoke(id, hosted = true)

  fun revoke(item: ShareItem) = revoke(item.id, hosted = item.hosted)

  private fun revoke(id: String, hosted: Boolean) {
    requireValidId(id)
    val path = if (hosted) "/api/hosted-publications/$id" else "/api/shares/$id"
    require(JSONObject(request(path, "DELETE", "")).optBoolean("ok")) {
      "SHARE_REVOKE_UNCONFIRMED"
    }
  }

  fun extend(item: ShareItem, days: Int): ShareExtension {
    requireValidId(item.id)
    require(item.active && days in setOf(1, 3, 7)) { "INVALID_SHARE_EXTENSION" }
    val ttlMs = days * 86_400_000L
    val envelope = if (item.hosted) {
      val body = JSONObject().put("ttlMs", ttlMs).toString()
      JSONObject(request("/api/hosted-publications/${item.id}/renew", "POST", body))
    } else {
      val body = JSONObject().put("extendTtlMs", ttlMs).toString()
      JSONObject(request("/api/shares/${item.id}", "PATCH", body))
    }
    require(envelope.optBoolean("ok")) { "SHARE_EXTENSION_UNCONFIRMED" }
    val payload = envelope.getJSONObject("payload")
    val expiresAt = payload.getString("expiresAt")
    val nextUrl = optNonNullString(payload, "shareUrl").ifBlank { item.url }
    require(payload.getString("id") == item.id &&
      (nextUrl.isEmpty() || validUrl(nextUrl)) &&
      Instant.parse(expiresAt).isAfter(Instant.now())) {
      "SHARE_EXTENSION_UNCONFIRMED"
    }
    return ShareExtension(expiresAt, nextUrl)
  }

  companion object {
    private val idPattern = Regex("[A-Za-z0-9_-]{1,128}")
    private val kinds = setOf("file", "directory", "site", "zip", "note", "session", "file_artifact", "living_space")
    private val reachabilities = setOf("public", "tailnet", "lan", "local-only")
    private val hostedAuthErrorCodes = setOf("hosted_share_auth_required", "SHARE_AUTH_REQUIRED")

    internal fun isHostedShareAuthError(error: GatewayHttpException): Boolean =
      error.status == 401 && error.code in hostedAuthErrorCodes

    private fun requireValidId(id: String) = require(id.matches(idPattern)) { "INVALID_SHARE_ID" }

    private fun optNonNullString(obj: JSONObject, key: String): String =
      if (obj.isNull(key)) "" else obj.optString(key)

    private fun validUrl(value: String): Boolean = try {
      val uri = URI(value)
      value.length <= 4096 && uri.scheme in setOf("http", "https") &&
        !uri.host.isNullOrBlank() && uri.userInfo == null
    } catch (_: Exception) { false }

    private fun mapHostedKind(raw: String): String = when (raw) {
      "note_document" -> "note"
      "session_document" -> "session"
      "static_site" -> "site"
      "file_artifact" -> "file_artifact"
      "living_space" -> "living_space"
      else -> raw
    }

    fun parseList(raw: String, defaultHosted: Boolean = true): List<ShareItem> {
      val envelope = JSONObject(raw)
      require(envelope.optBoolean("ok")) { "INVALID_SHARE_LIST" }
      val payload = envelope.getJSONObject("payload")
      val publications = payload.optJSONArray("publications")
      val rows = publications ?: payload.getJSONArray("shares")
      val hosted = if (publications != null) true else defaultHosted
      require(rows.length() <= 5000) { "SHARE_LIST_TOO_LARGE" }
      val now = Instant.now()
      return (0 until rows.length()).map { index ->
        val row = rows.getJSONObject(index)
        val id = row.getString("id")
        val kind = mapHostedKind(row.getString("kind"))
        val title = optNonNullString(row, "title").ifBlank { optNonNullString(row, "fileName") }.ifBlank { id }
        val rawUrl = optNonNullString(row, "shareUrl")
        val status = optNonNullString(row, "status")
        val reachability = optNonNullString(row, "reachability").ifBlank { "public" }
        val expiresAt = row.getString("expiresAt")
        val lanUrl = optNonNullString(row, "lanUrl").ifBlank { null }
        requireValidId(id)
        require(kind in kinds && title.length in 1..1000 &&
          (rawUrl.isEmpty() || validUrl(rawUrl)) &&
          reachability in reachabilities && (lanUrl == null || validUrl(lanUrl))) {
          "INVALID_SHARE_ITEM"
        }
        val expiresInstant = Instant.parse(expiresAt)
        val revoked = if (status.isNotEmpty()) status == "revoked" || status == "suspended" else row.optBoolean("revoked")
        val expired = if (row.has("expired") && !row.isNull("expired")) row.getBoolean("expired") else !expiresInstant.isAfter(now)
        ShareItem(id, kind, title, rawUrl, lanUrl, reachability,
          optNonNullString(row, "reachabilityHint").take(500), expiresAt,
          revoked, expired, hosted = hosted)
      }
    }
  }
}
