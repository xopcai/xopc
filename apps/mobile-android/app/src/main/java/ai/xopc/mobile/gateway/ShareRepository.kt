package ai.xopc.mobile.gateway

import java.net.URI
import java.time.Instant
import org.json.JSONObject

data class ShareItem(val id: String, val kind: String, val title: String, val url: String,
  val lanUrl: String?, val reachability: String, val hint: String, val expiresAt: String,
  val revoked: Boolean, val expired: Boolean) {
  val active: Boolean get() = !revoked && !expired
}

data class ShareExtension(val expiresAt: String, val url: String)

/** Authenticated Gateway hosted share management. No server mutation is inferred from a failed request. */
class ShareRepository(private val gateway: GatewaySession) {
  fun list(): List<ShareItem> = parseList(gateway.request("/api/hosted-publications"))

  fun revoke(id: String) {
    requireValidId(id)
    require(JSONObject(gateway.request("/api/hosted-publications/$id", "DELETE")).optBoolean("ok")) {
      "SHARE_REVOKE_UNCONFIRMED"
    }
  }

  fun extend(item: ShareItem, days: Int): ShareExtension {
    requireValidId(item.id)
    require(item.active && days in setOf(1, 3, 7)) { "INVALID_SHARE_EXTENSION" }
    val ttlMs = days * 86_400_000L
    val body = JSONObject().put("ttlMs", ttlMs).toString()
    val envelope = JSONObject(gateway.request("/api/hosted-publications/${item.id}/renew", "POST", body))
    require(envelope.optBoolean("ok")) { "SHARE_EXTENSION_UNCONFIRMED" }
    val payload = envelope.getJSONObject("payload")
    val expiresAt = payload.getString("expiresAt")
    require(payload.getString("id") == item.id &&
      Instant.parse(expiresAt).isAfter(Instant.now())) {
      "SHARE_EXTENSION_UNCONFIRMED"
    }
    return ShareExtension(expiresAt, item.url)
  }

  companion object {
    private val idPattern = Regex("[A-Za-z0-9_-]{1,128}")
    private val kinds = setOf("file", "directory", "site", "zip", "note", "session", "file_artifact", "living_space")
    private val reachabilities = setOf("public", "tailnet", "lan", "local-only")

    private fun requireValidId(id: String) = require(id.matches(idPattern)) { "INVALID_SHARE_ID" }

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

    fun parseList(raw: String): List<ShareItem> {
      val envelope = JSONObject(raw)
      require(envelope.optBoolean("ok")) { "INVALID_SHARE_LIST" }
      val payload = envelope.getJSONObject("payload")
      val rows = payload.optJSONArray("publications") ?: payload.getJSONArray("shares")
      require(rows.length() <= 5000) { "SHARE_LIST_TOO_LARGE" }
      val now = Instant.now()
      return (0 until rows.length()).map { index ->
        val row = rows.getJSONObject(index)
        val id = row.getString("id")
        val kind = mapHostedKind(row.getString("kind"))
        val title = row.optString("title").ifBlank { row.optString("fileName") }.ifBlank { id }
        val rawUrl = if (row.isNull("shareUrl")) "" else row.optString("shareUrl")
        val status = row.optString("status")
        val reachability = row.optString("reachability").ifBlank { "public" }
        val expiresAt = row.getString("expiresAt")
        val lanUrl = if (row.isNull("lanUrl")) null else row.optString("lanUrl").ifBlank { null }
        requireValidId(id)
        require(kind in kinds && title.length in 1..1000 &&
          (rawUrl.isEmpty() || validUrl(rawUrl)) &&
          reachability in reachabilities && (lanUrl == null || validUrl(lanUrl))) {
          "INVALID_SHARE_ITEM"
        }
        val expiresInstant = Instant.parse(expiresAt)
        val revoked = if (status.isNotEmpty()) status == "revoked" || status == "suspended" else row.optBoolean("revoked")
        val expired = if (row.has("expired")) row.getBoolean("expired") else !expiresInstant.isAfter(now)
        ShareItem(id, kind, title, rawUrl, lanUrl, reachability,
          if (row.isNull("reachabilityHint")) "" else row.optString("reachabilityHint").take(500), expiresAt,
          revoked, expired)
      }
    }
  }
}
