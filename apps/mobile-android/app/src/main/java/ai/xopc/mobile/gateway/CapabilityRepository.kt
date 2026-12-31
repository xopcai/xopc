package ai.xopc.mobile.gateway

import ai.xopc.mobile.BuildConfig
import java.net.URLEncoder
import org.json.JSONObject

data class CapabilityItem(
  val id: String,
  val name: String,
  val description: String = "",
  val group: String,
  val avatar: String? = null,
  val isAssistant: Boolean = false,
  val targetId: String? = null,
  val version: String? = null,
  val issue: String? = null,
  val iconUrl: String? = null,
  val status: String? = null,
  val storeCategory: String? = null,
  val storeCategoryLabel: String? = null,
)

data class CapabilityPage(val items: List<CapabilityItem>, val incomplete: Boolean = false, val origin: String? = null)

internal class CapabilityRepository(private val gateway: GatewaySession) {
  fun panel(category: String, id: String, locale: String, command: JSONObject?): JSONObject {
    require(category in setOf("skills", "connections", "agents", "channels"))
    val key = URLEncoder.encode(id, "UTF-8")
    val language = URLEncoder.encode(locale, "UTF-8")
    val callbackTarget = if (category == "connections" && BuildConfig.BUILD_TYPE == "beta") "&callbackTarget=android-beta" else ""
    val path = "/api/capabilities/mobile-actions/panel/$category?id=$key&locale=$language$callbackTarget"
    val response = JSONObject(gateway.request(path, if (command == null) "GET" else "POST", command?.toString().orEmpty()))
    check(response.optBoolean("ok")) { "CAPABILITY_SETUP_FAILED" }
    return response.getJSONObject("payload")
  }

  fun load(category: String, locale: String): CapabilityPage {
    require(category in setOf("skills", "connections", "agents", "channels"))
    val language = URLEncoder.encode(locale, "UTF-8")
    val response = JSONObject(gateway.request("/api/capabilities/mobile-catalog?category=$category&locale=$language"))
    require(response.getBoolean("ok")) { "CAPABILITIES_NOT_AVAILABLE" }
    val payload = response.getJSONObject("payload")
    val rows = payload.getJSONArray("items")
    val origin = runCatching { gateway.activeVerifiedOrigin() }.getOrElse {
      gateway.currentProfile()?.let { profile ->
        profile.routes.firstOrNull { it.id == profile.activeRouteId }?.url
      }
    }
    return CapabilityPage((0 until rows.length()).map { index ->
      val row = rows.getJSONObject(index)
      CapabilityItem(row.getString("id"), row.getString("name"), row.optString("description"),
        row.getString("group"), row.optString("avatar").takeIf(String::isNotBlank),
        targetId = row.optString("targetId").takeIf(String::isNotBlank),
        version = row.optString("version").takeIf(String::isNotBlank),
        issue = row.optString("issue").takeIf(String::isNotBlank),
        iconUrl = (row.opt("iconUrl") as? String)?.takeIf(String::isNotBlank),
        storeCategory = (row.opt("storeCategory") as? String)?.takeIf(String::isNotBlank),
        storeCategoryLabel = (row.opt("storeCategoryLabel") as? String)?.takeIf(String::isNotBlank),
        status = row.optString("status").takeIf(String::isNotBlank))
    }.distinctBy { it.id }, payload.optBoolean("incomplete"), origin)
  }
}
