package ai.xopc.mobile.gateway

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import java.net.URLEncoder
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.runInterruptible
import org.json.JSONObject

internal data class NormalizedRect(
  val x: Double,
  val y: Double,
  val width: Double,
  val height: Double,
)

internal data class RemoteFocusInfo(
  val editable: Boolean,
  val inputType: String? = null,
  val autocomplete: String? = null,
  val rect: NormalizedRect? = null,
)

internal data class BrowserTabSummary(
  val id: String,
  val title: String,
  val url: String,
  val active: Boolean,
) {
  val displayLabel: String
    get() {
      val host = runCatching { java.net.URI(url).host }.getOrNull().orEmpty().removePrefix("www.")
      if (host.isNotBlank()) return host
      return title.trim().ifBlank { "Browser" }
    }
}

internal data class BrowserLoginFormHints(
  val hasPasswordInput: Boolean = false,
  val hasOtpInput: Boolean = false,
  val hasQrLoginCue: Boolean = false,
)

internal data class BrowserPreviewStatus(
  val available: Boolean,
  val mode: String = "extension",
  val interactive: Boolean = false,
  val webrtcAvailable: Boolean = false,
  val status: String = "running",
  val outcome: String? = null,
  val runId: String? = null,
  val browserSessionId: String? = null,
  val assistanceId: String? = null,
  val assistanceCategory: String? = null,
  val assistanceStatus: String? = null,
  val assistanceFormHints: BrowserLoginFormHints? = null,
  val approvalPending: Boolean = false,
  val takeoverPending: Boolean = false,
  val sourceDevice: String? = null,
  val stopped: Boolean = false,
  val handoffBrowser: String? = null,
  val reason: String? = null,
  val actionLabel: String? = null,
  val url: String = "",
  val title: String = "",
  val viewportWidth: Int = 1280,
  val viewportHeight: Int = 720,
  val viewportPreset: String = "desktop",
  val viewportDpr: Int = 1,
  val ownControl: Boolean = false,
  val controlOwner: String? = null,
  val controlEpoch: Int = 0,
  val vaultOrigin: String? = null,
  val privacyPaused: Boolean = false,
  val looksResolved: Boolean = false,
  val focus: RemoteFocusInfo? = null,
  val tabs: List<BrowserTabSummary> = emptyList(),
)

internal fun parseRemoteFocusInfo(json: JSONObject?): RemoteFocusInfo? {
  if (json == null) return null
  val rect = json.optJSONObject("rect")?.let { r ->
    val x = r.optDouble("x", Double.NaN)
    val y = r.optDouble("y", Double.NaN)
    val w = r.optDouble("width", Double.NaN)
    val h = r.optDouble("height", Double.NaN)
    if (x.isFinite() && y.isFinite() && w.isFinite() && h.isFinite()) {
      NormalizedRect(x, y, w, h)
    } else null
  }
  return RemoteFocusInfo(
    editable = json.optBoolean("editable", false),
    inputType = json.optString("inputType").takeIf { it.isNotBlank() && it != "null" },
    autocomplete = json.optString("autocomplete").takeIf { it.isNotBlank() && it != "null" },
    rect = rect,
  )
}

internal fun parseBrowserPreviewStatus(json: JSONObject): BrowserPreviewStatus {
  val viewport = json.optJSONObject("viewport")
  val width = viewport?.optInt("width", 1280)?.takeIf { it > 0 } ?: 1280
  val height = viewport?.optInt("height", 720)?.takeIf { it > 0 } ?: 720
  val rawPreset = viewport?.optString("preset")?.takeIf { it.isNotBlank() && it != "null" }
    ?: json.optString("viewportPreset").takeIf { it.isNotBlank() && it != "null" }
  val preset = when (rawPreset) {
    "mobile", "desktop" -> rawPreset
    else -> if (height > width) "mobile" else "desktop"
  }
  val dpr = viewport?.optInt("dpr", 0)?.takeIf { it > 0 }
    ?: json.optInt("viewportDpr", 1).coerceAtLeast(1)
  return BrowserPreviewStatus(
    available = json.optBoolean("available"),
    mode = json.optString("mode", "extension").ifBlank { "extension" },
    interactive = json.optBoolean("interactive"),
    webrtcAvailable = json.optBoolean("webrtcAvailable", false),
    status = json.optString("status", "running").ifBlank { "running" },
    outcome = json.optString("outcome").takeIf { it == "completed" || it == "stopped" || it == "incomplete" },
    runId = json.optString("runId").takeIf { it.isNotBlank() && it != "null" },
    browserSessionId = json.optString("browserSessionId").takeIf { it.isNotBlank() && it != "null" },
    assistanceId = json.optString("assistanceId").takeIf { it.isNotBlank() && it != "null" },
    assistanceCategory = json.optString("assistanceCategory").takeIf { it.isNotBlank() && it != "null" },
    assistanceStatus = json.optString("assistanceStatus").takeIf { it.isNotBlank() && it != "null" },
    assistanceFormHints = json.optJSONObject("assistanceFormHints")?.let { hints ->
      BrowserLoginFormHints(
        hasPasswordInput = hints.optBoolean("hasPasswordInput", false),
        hasOtpInput = hints.optBoolean("hasOtpInput", false),
        hasQrLoginCue = hints.optBoolean("hasQrLoginCue", false),
      )
    },
    approvalPending = json.optBoolean("approvalPending", false),
    takeoverPending = json.optBoolean("takeoverPending", false),
    sourceDevice = json.optString("sourceDevice").takeIf { it.isNotBlank() && it != "null" },
    stopped = json.optBoolean("stopped", false),
    handoffBrowser = json.optString("handoffBrowser").takeIf { it == "embedded" },
    reason = json.optString("reason").takeIf { it.isNotBlank() && it != "null" },
    actionLabel = json.optString("actionLabel").takeIf { it.isNotBlank() && it != "null" },
    url = json.optString("url"),
    title = json.optString("title"),
    viewportWidth = width,
    viewportHeight = height,
    viewportPreset = preset,
    viewportDpr = dpr,
    ownControl = json.optBoolean("ownControl"),
    controlOwner = json.optString("controlOwner").takeIf { it.isNotBlank() && it != "null" },
    controlEpoch = json.optInt("controlEpoch", 0),
    vaultOrigin = json.optString("vaultOrigin").takeIf { it.isNotBlank() && it != "null" },
    privacyPaused = json.optBoolean("privacyPaused"),
    looksResolved = json.optBoolean("looksResolved", false),
    focus = parseRemoteFocusInfo(json.optJSONObject("focus")),
    tabs = parseBrowserTabs(json.optJSONArray("tabs")),
  )
}

private fun parseBrowserTabs(array: org.json.JSONArray?): List<BrowserTabSummary> {
  if (array == null) return emptyList()
  return buildList {
    for (i in 0 until array.length()) {
      val row = array.optJSONObject(i) ?: continue
      val id = row.optString("id").takeIf { it.isNotBlank() } ?: continue
      add(
        BrowserTabSummary(
          id = id,
          title = row.optString("title"),
          url = row.optString("url"),
          active = row.optBoolean("active"),
        ),
      )
    }
  }
}

internal object BrowserManagedInputEvents {
  fun pointer(
    phase: String,
    x: Double,
    y: Double,
    inputMode: String? = null,
    button: String? = null,
  ): JSONObject = JSONObject()
    .put("kind", "pointer")
    .put("phase", phase)
    .put("x", x.coerceIn(0.0, 1.0))
    .put("y", y.coerceIn(0.0, 1.0))
    .apply {
      if (button != null) put("button", button)
      if (inputMode == "touch" || inputMode == "mouse") put("inputMode", inputMode)
    }

  fun wheel(x: Double, y: Double, deltaX: Double, deltaY: Double): JSONObject = JSONObject()
    .put("kind", "wheel")
    .put("x", x.coerceIn(0.0, 1.0))
    .put("y", y.coerceIn(0.0, 1.0))
    .put("deltaX", deltaX.coerceIn(-2000.0, 2000.0))
    .put("deltaY", deltaY.coerceIn(-2000.0, 2000.0))

  fun text(value: String): JSONObject? {
    val clipped = value.take(1024)
    if (clipped.isEmpty()) return null
    return JSONObject().put("kind", "text").put("text", clipped)
  }

  fun key(key: String): JSONObject = JSONObject().put("kind", "key").put("key", key)

  fun navigate(action: String): JSONObject = JSONObject().put("kind", "navigate").put("action", action)

  fun navigateGoto(url: String): JSONObject =
    JSONObject().put("kind", "navigate").put("action", "goto").put("url", url.take(2048))

  fun tab(action: String, tabId: String): JSONObject =
    JSONObject().put("kind", "tab").put("action", action).put("tabId", tabId)
}

internal sealed interface ManagedBrowserFrameResult {
  data class Frame(val seq: Long, val bitmap: Bitmap) : ManagedBrowserFrameResult
  data object Empty : ManagedBrowserFrameResult
  data object PrivacyPaused : ManagedBrowserFrameResult
  data object Unavailable : ManagedBrowserFrameResult
}

internal class BrowserPreviewAccess(private val gateway: GatewaySession, private val realtime: RealtimeClient) {
  val messages = realtime.browserPreviewMessages.asSharedFlow()
  val liveUpdates = realtime.browserLiveUpdates.asSharedFlow()

  fun send(message: JSONObject): Boolean = realtime.sendBrowserPreview(message)

  fun isRealtimeSignalingSupported(): Boolean = realtime.isBrowserPreviewSupported()

  private fun parseStatus(json: JSONObject): BrowserPreviewStatus = parseBrowserPreviewStatus(json)

  suspend fun status(gatewayId: String, conversationId: String, clientId: String? = null): BrowserPreviewStatus =
    runInterruptible(Dispatchers.IO) {
      val query = clientId?.let { "?clientId=${URLEncoder.encode(it, "UTF-8")}" } ?: ""
      val raw = gateway.request("/api/browser/preview/$conversationId$query", expectedGatewayId = gatewayId)
      parseStatus(JSONObject(raw))
    }

  suspend fun available(gatewayId: String, conversationId: String): Boolean = status(gatewayId, conversationId).available

  suspend fun vaultLogins(gatewayId: String, lease: BrowserVaultLease): List<BrowserVaultLogin> =
    runInterruptible(Dispatchers.IO) {
      val query = "origin=${URLEncoder.encode(lease.origin, "UTF-8")}&epoch=${lease.epoch}" +
        "&conversationId=${URLEncoder.encode(lease.conversationId, "UTF-8")}&clientId=${URLEncoder.encode(lease.clientId, "UTF-8")}"
      val raw = gateway.request("/api/browser/vault?$query", expectedGatewayId = gatewayId)
      val entries = JSONObject(raw).getJSONObject("payload").getJSONArray("entries")
      buildList {
        for (index in 0 until entries.length()) {
          val row = entries.getJSONObject(index)
          if (row.getString("origin") != lease.origin) continue
          add(parseBrowserVaultLogin(row, fallbackOrigin = lease.origin))
        }
      }
    }

  suspend fun vaultFill(gatewayId: String, lease: BrowserVaultLease, id: String, otp: Boolean): BrowserVaultResult =
    runInterruptible(Dispatchers.IO) {
      val action = if (otp) "vault-totp" else "vault-fill"
      val body = JSONObject().put("clientId", lease.clientId).put("epoch", lease.epoch).put("credentialId", id)
      val raw = gateway.request("/api/browser/managed/${lease.conversationId}/$action",
        method = "POST", body = body.toString(), expectedGatewayId = gatewayId)
      val result = JSONObject(raw).getJSONObject("payload")
      BrowserVaultResult(result.optBoolean("filledUsername"), result.optBoolean("filledPassword"),
        result.optBoolean("filled"), result.optInt("remainingSeconds"))
    }

  suspend fun vaultSaveDuringTakeover(
    gatewayId: String,
    lease: BrowserVaultLease,
    label: String?,
    username: String,
    password: String,
    totpSecret: String?,
    policy: String,
  ): BrowserVaultLogin =
    runInterruptible(Dispatchers.IO) {
      val body = JSONObject()
        .put("clientId", lease.clientId)
        .put("epoch", lease.epoch)
        .put("username", username)
        .put("password", password)
        .put("policy", policy)
        .apply {
          if (!label.isNullOrBlank()) put("label", label.trim())
          if (!totpSecret.isNullOrBlank()) put("totpSecret", totpSecret.trim())
        }
      val raw = gateway.request(
        "/api/browser/managed/${lease.conversationId}/vault-save",
        method = "POST",
        body = body.toString(),
        expectedGatewayId = gatewayId,
      )
      val row = JSONObject(raw).getJSONObject("payload").getJSONObject("entry")
      parseBrowserVaultLogin(row, fallbackOrigin = lease.origin, fallbackPolicy = policy)
    }

  suspend fun vaultListAll(gatewayId: String): BrowserVaultListPayload =
    runInterruptible(Dispatchers.IO) {
      val raw = gateway.request("/api/browser/vault", expectedGatewayId = gatewayId)
      val payload = JSONObject(raw).getJSONObject("payload")
      val entriesArray = payload.getJSONArray("entries")
      val entries = buildList {
        for (i in 0 until entriesArray.length()) {
          add(parseBrowserVaultLogin(entriesArray.getJSONObject(i)))
        }
      }
      val kp = payload.optJSONObject("keyProtection")?.let {
        BrowserVaultKeyProtection(it.optString("backend", "file"), it.optString("detail"))
      }
      BrowserVaultListPayload(
        entries = entries,
        canManage = payload.optBoolean("canManage", false),
        keyProtection = kp,
      )
    }

  suspend fun vaultCreate(
    gatewayId: String,
    origin: String,
    label: String?,
    username: String,
    password: String,
    totpSecret: String?,
    policy: String,
  ): BrowserVaultLogin =
    runInterruptible(Dispatchers.IO) {
      val body = JSONObject()
        .put("origin", origin)
        .put("username", username)
        .put("password", password)
        .put("policy", policy)
        .apply {
          if (!label.isNullOrBlank()) put("label", label.trim())
          if (!totpSecret.isNullOrBlank()) put("totpSecret", totpSecret.trim())
        }
      val raw = gateway.request("/api/browser/vault", method = "POST", body = body.toString(), expectedGatewayId = gatewayId)
      val row = JSONObject(raw).getJSONObject("payload").getJSONObject("entry")
      parseBrowserVaultLogin(row, fallbackOrigin = origin, fallbackPolicy = policy)
    }

  suspend fun vaultUpdate(gatewayId: String, id: String, policy: String): BrowserVaultLogin =
    runInterruptible(Dispatchers.IO) {
      val body = JSONObject().put("policy", policy)
      val raw = gateway.request(
        "/api/browser/vault/${URLEncoder.encode(id, "UTF-8")}",
        method = "PATCH",
        body = body.toString(),
        expectedGatewayId = gatewayId,
      )
      val row = JSONObject(raw).getJSONObject("payload").getJSONObject("entry")
      parseBrowserVaultLogin(row, fallbackPolicy = policy)
    }

  suspend fun vaultDelete(gatewayId: String, id: String) {
    runInterruptible(Dispatchers.IO) {
      gateway.request("/api/browser/vault/$id", method = "DELETE", expectedGatewayId = gatewayId)
    }
  }

  suspend fun vaultListItems(gatewayId: String): BrowserVaultItemsPayload =
    runInterruptible(Dispatchers.IO) {
      val raw = gateway.request("/api/browser/vault/items", expectedGatewayId = gatewayId)
      parseBrowserVaultItemsPayload(JSONObject(raw).getJSONObject("payload"))
    }

  suspend fun vaultCreateGenericCredential(
    gatewayId: String,
    title: String,
    owner: String? = null,
    account: String? = null,
    password: String? = null,
    totpSecret: String? = null,
    website: String? = null,
    notes: String? = null,
  ): BrowserVaultGenericCredential =
    runInterruptible(Dispatchers.IO) {
      val body = JSONObject()
        .put("kind", "credential")
        .put("title", title.trim())
        .apply {
          if (!owner.isNullOrBlank()) put("owner", owner.trim())
          if (!account.isNullOrEmpty()) put("account", account)
          if (!password.isNullOrEmpty()) put("password", password)
          if (!totpSecret.isNullOrBlank()) put("totpSecret", totpSecret.trim())
          if (!website.isNullOrBlank()) put("website", website.trim())
          if (!notes.isNullOrBlank()) put("notes", notes.trim())
        }
      val raw = gateway.request(
        "/api/browser/vault/items",
        method = "POST",
        body = body.toString(),
        expectedGatewayId = gatewayId,
      )
      val row = JSONObject(raw).getJSONObject("payload").getJSONObject("item")
      parseBrowserVaultGenericCredential(row)
    }

  suspend fun vaultUpdateGenericCredential(
    gatewayId: String,
    id: String,
    revision: Int? = null,
    title: String? = null,
    owner: String? = null,
    account: String? = null,
    password: String? = null,
    totpSecret: String? = null,
    website: String? = null,
    notes: String? = null,
  ): BrowserVaultGenericCredential =
    runInterruptible(Dispatchers.IO) {
      val body = JSONObject().apply {
        if (revision != null && revision > 0) put("revision", revision)
        if (!title.isNullOrBlank()) put("title", title.trim())
        if (!owner.isNullOrBlank()) put("owner", owner.trim())
        if (account != null) put("account", account.ifEmpty { JSONObject.NULL })
        if (password != null && password.isNotEmpty()) put("password", password)
        if (totpSecret != null && totpSecret.isNotBlank()) put("totpSecret", totpSecret.trim())
        if (website != null) put("website", website.trim().ifEmpty { JSONObject.NULL })
        if (notes != null) put("notes", notes.trim().ifEmpty { JSONObject.NULL })
      }
      val raw = gateway.request(
        "/api/browser/vault/items/credential/${URLEncoder.encode(id, "UTF-8")}",
        method = "PUT",
        body = body.toString(),
        expectedGatewayId = gatewayId,
      )
      val row = JSONObject(raw).getJSONObject("payload").getJSONObject("item")
      parseBrowserVaultGenericCredential(row)
    }

  suspend fun vaultCreatePersonalInfo(
    gatewayId: String,
    detailKind: String,
    value: String,
    owner: String? = null,
    fieldLabel: String? = null,
  ): BrowserVaultPersonalInfo =
    runInterruptible(Dispatchers.IO) {
      val body = JSONObject()
        .put("kind", "personal_info")
        .put("detailKind", detailKind.trim())
        .put("value", value)
        .apply {
          if (!owner.isNullOrBlank()) put("owner", owner.trim())
          if (!fieldLabel.isNullOrBlank()) put("fieldLabel", fieldLabel.trim())
        }
      val raw = gateway.request(
        "/api/browser/vault/items",
        method = "POST",
        body = body.toString(),
        expectedGatewayId = gatewayId,
      )
      val row = JSONObject(raw).getJSONObject("payload").getJSONObject("item")
      parseBrowserVaultPersonalInfo(row)
    }

  suspend fun vaultUpdatePersonalInfo(
    gatewayId: String,
    id: String,
    revision: Int? = null,
    value: String? = null,
    owner: String? = null,
    fieldLabel: String? = null,
  ): BrowserVaultPersonalInfo =
    runInterruptible(Dispatchers.IO) {
      val body = JSONObject().apply {
        if (revision != null && revision > 0) put("revision", revision)
        if (!value.isNullOrEmpty()) put("value", value)
        if (owner != null) put("owner", owner.trim().ifEmpty { JSONObject.NULL })
        if (fieldLabel != null) put("fieldLabel", fieldLabel.trim().ifEmpty { JSONObject.NULL })
      }
      val raw = gateway.request(
        "/api/browser/vault/items/personal_info/${URLEncoder.encode(id, "UTF-8")}",
        method = "PUT",
        body = body.toString(),
        expectedGatewayId = gatewayId,
      )
      val row = JSONObject(raw).getJSONObject("payload").getJSONObject("item")
      parseBrowserVaultPersonalInfo(row)
    }

  suspend fun vaultDeleteItem(gatewayId: String, kind: String, id: String, revision: Int? = null) {
    runInterruptible(Dispatchers.IO) {
      val query = if (revision != null && revision > 0) "?revision=$revision" else ""
      gateway.request(
        "/api/browser/vault/items/${URLEncoder.encode(kind, "UTF-8")}/${URLEncoder.encode(id, "UTF-8")}$query",
        method = "DELETE",
        expectedGatewayId = gatewayId,
      )
    }
  }

  suspend fun vaultAudit(gatewayId: String, limit: Int = 50): List<BrowserVaultAuditEntry> =
    runInterruptible(Dispatchers.IO) {
      val raw = gateway.request("/api/browser/vault/audit?limit=$limit", expectedGatewayId = gatewayId)
      val entries = JSONObject(raw).getJSONObject("payload").getJSONArray("entries")
      buildList {
        for (i in 0 until entries.length()) {
          val row = entries.getJSONObject(i)
          add(
            BrowserVaultAuditEntry(
              id = row.getString("id"),
              timestamp = row.optLong("timestamp", 0L),
              action = row.optString("action"),
              origin = row.optString("origin").takeIf { it.isNotBlank() && it != "null" },
              actorLabel = row.optString("actorLabel").takeIf { it.isNotBlank() && it != "null" },
              outcome = row.optString("outcome", "ok"),
            ),
          )
        }
      }
    }

  suspend fun managedTakeover(
    gatewayId: String, conversationId: String, clientId: String, target: BrowserPreviewStatus?,
  ): BrowserPreviewStatus =
    runInterruptible(Dispatchers.IO) {
      val raw = gateway.request(
        "/api/browser/managed/$conversationId/takeover",
        method = "POST",
        body = managedTargetBody(clientId, target).toString(),
        expectedGatewayId = gatewayId,
      )
      parseStatus(JSONObject(raw).getJSONObject("payload"))
    }

  suspend fun managedHeartbeat(gatewayId: String, conversationId: String, clientId: String, epoch: Int): BrowserPreviewStatus =
    runInterruptible(Dispatchers.IO) {
      val raw = gateway.request(
        "/api/browser/managed/$conversationId/heartbeat",
        method = "POST",
        body = JSONObject().put("clientId", clientId).put("epoch", epoch).toString(),
        expectedGatewayId = gatewayId,
      )
      parseStatus(JSONObject(raw).getJSONObject("payload"))
    }

  suspend fun managedPauseGrace(
    gatewayId: String,
    conversationId: String,
    clientId: String,
    epoch: Int,
    graceMs: Int = 60_000,
  ): BrowserPreviewStatus =
    runInterruptible(Dispatchers.IO) {
      val raw = gateway.request(
        "/api/browser/managed/$conversationId/pause-grace",
        method = "POST",
        body = JSONObject().put("clientId", clientId).put("epoch", epoch).put("graceMs", graceMs).toString(),
        expectedGatewayId = gatewayId,
      )
      parseStatus(JSONObject(raw).getJSONObject("payload"))
    }

  suspend fun managedRecoverAssistance(
    gatewayId: String,
    conversationId: String,
    clientId: String,
    waitId: String? = null,
  ): BrowserPreviewStatus =
    runInterruptible(Dispatchers.IO) {
      val body = JSONObject().put("clientId", clientId).apply {
        if (!waitId.isNullOrBlank()) put("waitId", waitId)
      }
      val raw = gateway.request(
        "/api/browser/managed/$conversationId/recover-assistance",
        method = "POST",
        body = body.toString(),
        expectedGatewayId = gatewayId,
      )
      parseStatus(JSONObject(raw).getJSONObject("payload"))
    }

  suspend fun managedRelease(gatewayId: String, conversationId: String, clientId: String, epoch: Int?) {
    runInterruptible(Dispatchers.IO) {
      val body = JSONObject().put("clientId", clientId)
      if (epoch != null && epoch > 0) body.put("epoch", epoch)
      gateway.request(
        "/api/browser/managed/$conversationId/release",
        method = "POST",
        body = body.toString(),
        expectedGatewayId = gatewayId,
      )
    }
  }

  suspend fun managedHandback(
    gatewayId: String, conversationId: String, clientId: String, epoch: Int?, target: BrowserPreviewStatus?,
  ): BrowserPreviewStatus? =
    runInterruptible(Dispatchers.IO) {
      val body = managedTargetBody(clientId, target)
      if (epoch != null && epoch > 0) body.put("epoch", epoch)
      val raw = gateway.request(
        "/api/browser/managed/$conversationId/handback",
        method = "POST",
        body = body.toString(),
        expectedGatewayId = gatewayId,
      )
      JSONObject(raw).optJSONObject("payload")?.let(::parseStatus)
    }

  suspend fun handbackExtension(gatewayId: String, conversationId: String) {
    runInterruptible(Dispatchers.IO) {
      gateway.request(
        "/api/browser/extension/${URLEncoder.encode(conversationId, "UTF-8")}/resume",
        method = "POST",
        body = "{}",
        expectedGatewayId = gatewayId,
      )
    }
  }

  private fun managedTargetBody(clientId: String, target: BrowserPreviewStatus?): JSONObject =
    JSONObject().put("clientId", clientId).apply {
      target?.browserSessionId?.let { put("browserSessionId", it) }
      target?.assistanceId?.let { put("assistanceId", it) }
    }

  suspend fun managedViewport(
    gatewayId: String,
    conversationId: String,
    clientId: String,
    preset: String,
    epoch: Int? = null,
  ): BrowserPreviewStatus =
    runInterruptible(Dispatchers.IO) {
      val body = JSONObject().put("clientId", clientId).put("preset", preset)
      if (epoch != null && epoch > 0) body.put("epoch", epoch)
      val raw = gateway.request(
        "/api/browser/managed/$conversationId/viewport",
        method = "POST",
        body = body.toString(),
        expectedGatewayId = gatewayId,
      )
      parseStatus(JSONObject(raw).getJSONObject("payload"))
    }

  suspend fun managedStopTask(gatewayId: String, conversationId: String, clientId: String, target: BrowserPreviewStatus) {
    runInterruptible(Dispatchers.IO) {
      gateway.request(
        "/api/browser/managed/$conversationId/stop",
        method = "POST",
        body = managedTargetBody(clientId, target).put("runId", target.runId).toString(),
        expectedGatewayId = gatewayId,
      )
    }
  }

  suspend fun managedInput(gatewayId: String, conversationId: String, clientId: String, epoch: Int, seq: Int, event: JSONObject) {
    runInterruptible(Dispatchers.IO) {
      gateway.request(
        "/api/browser/managed/$conversationId/input",
        method = "POST",
        body = JSONObject().put("clientId", clientId).put("epoch", epoch).put("seq", seq).put("event", event).toString(),
        expectedGatewayId = gatewayId,
      )
    }
  }

  suspend fun managedFrame(
    gatewayId: String,
    conversationId: String,
    clientId: String,
    after: Long,
    thumbnail: Boolean = false,
  ): ManagedBrowserFrameResult =
    runInterruptible(Dispatchers.IO) {
      val auth = gateway.withActiveGateway(gatewayId) { gateway.voiceAuth() }
      val encodedClient = URLEncoder.encode(clientId, "UTF-8")
      val thumbParam = if (thumbnail) "&thumbnail=1" else ""
      val connection = openGatewayConnection(auth.origin, "/api/browser/managed/$conversationId/frame?after=$after&clientId=$encodedClient$thumbParam")
      try {
        connection.instanceFollowRedirects = false
        connection.useCaches = false
        connection.connectTimeout = 2000
        connection.readTimeout = 3500
        connection.setRequestProperty("Authorization", "Bearer ${auth.bearer}")
        DeviceRequestProof.apply(connection, auth.bearer)
        when (val status = connection.responseCode) {
          204 -> ManagedBrowserFrameResult.Empty
          423 -> ManagedBrowserFrameResult.PrivacyPaused
          403, 404 -> ManagedBrowserFrameResult.Unavailable
          200 -> {
            val bytes = connection.inputStream.use { input ->
              val output = java.io.ByteArrayOutputStream()
              val chunk = ByteArray(8192)
              while (true) {
                val count = input.read(chunk)
                if (count < 0) break
                require(output.size() + count <= 1024 * 1024)
                output.write(chunk, 0, count)
              }
              output.toByteArray()
            }
            val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return@runInterruptible ManagedBrowserFrameResult.Empty
            val seq = connection.getHeaderField("X-Xopc-Preview-Frame")?.toLongOrNull() ?: after
            ManagedBrowserFrameResult.Frame(seq, bitmap)
          }
          else -> throw GatewayHttpException(status)
        }
      } finally {
        connection.disconnect()
      }
    }

  suspend fun snapshot(gatewayId: String, requestId: String, token: String, after: Long): Pair<Long, Bitmap>? =
    runInterruptible(Dispatchers.IO) {
      val auth = gateway.withActiveGateway(gatewayId) { gateway.voiceAuth() }
      val connection = openGatewayConnection(auth.origin, "/api/browser/preview/$requestId/snapshot?after=$after")
      try {
        connection.instanceFollowRedirects = false
        connection.useCaches = false
        connection.connectTimeout = 1500
        connection.readTimeout = 1500
        connection.setRequestProperty("Authorization", "Bearer ${auth.bearer}")
        connection.setRequestProperty("X-Xopc-Preview", token)
        DeviceRequestProof.apply(connection, auth.bearer)
        when (val status = connection.responseCode) {
          204 -> null
          200 -> {
            val bytes = connection.inputStream.use { input ->
              val output = java.io.ByteArrayOutputStream()
              val chunk = ByteArray(4096)
              while (true) {
                val count = input.read(chunk)
                if (count < 0) break
                require(output.size() + count <= 80 * 1024)
                output.write(chunk, 0, count)
              }
              output.toByteArray()
            }
            val bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return@runInterruptible null
            (connection.getHeaderField("X-Xopc-Preview-Frame")?.toLongOrNull() ?: after) to bitmap
          }
          else -> throw GatewayHttpException(status)
        }
      } finally {
        connection.disconnect()
      }
    }
}

internal data class BrowserVaultLease(val origin: String, val conversationId: String, val clientId: String, val epoch: Int)

internal data class BrowserVaultLogin(
  val id: String,
  val label: String,
  val hint: String,
  val hasTotp: Boolean,
  val origin: String = "",
  val policy: String = "ask",
  val sensitiveOrigin: Boolean = false,
)

private val SENSITIVE_FINANCIAL_DOMAINS = setOf(
  "alipay.com",
  "paypal.com",
  "stripe.com",
  "icbc.com.cn",
  "cmbchina.com",
  "ccb.com",
  "boc.cn",
  "bankofchina.com",
  "abchina.com",
  "bankcomm.com",
  "psbc.com",
  "cgbchina.com.cn",
  "spdb.com.cn",
  "cebbank.com",
  "citicbank.com",
  "pingan.com",
  "unionpay.com",
  "95516.com",
  "chase.com",
  "bankofamerica.com",
  "wellsfargo.com",
  "citi.com",
  "citibank.com",
  "capitalone.com",
  "americanexpress.com",
  "hsbc.com",
  "barclays.co.uk",
  "schwab.com",
  "fidelity.com",
  "vanguard.com",
  "interactivebrokers.com",
  "futunn.com",
  "moomoo.com",
  "eastmoney.com",
  "coinbase.com",
  "binance.com",
  "okx.com",
  "kraken.com",
  "wise.com",
  "revolut.com",
)

private val SENSITIVE_FINANCIAL_HOST_LABEL = Regex(
  "(?:^|\\.)(?:bank|ebank|mybank|netbank|onlinebank|pay|payment|cashier|wallet|checkout|billing|broker|trading|crypto)(?:\\.|$)",
  RegexOption.IGNORE_CASE,
)

internal fun isSensitiveFinancialOrigin(originOrUrl: String): Boolean {
  val raw = originOrUrl.trim()
  if (raw.isEmpty()) return false
  val candidate = if (raw.contains("://")) raw else "https://$raw"
  val host = runCatching { java.net.URI(candidate).host }.getOrNull()
    ?.lowercase()
    ?.trimEnd('.')
    ?.takeIf(String::isNotBlank)
    ?: return false
  if (SENSITIVE_FINANCIAL_DOMAINS.any { domain -> host == domain || host.endsWith(".$domain") }) {
    return true
  }
  return SENSITIVE_FINANCIAL_HOST_LABEL.containsMatchIn(host)
}

internal fun parseBrowserVaultLogin(
  row: JSONObject,
  fallbackOrigin: String = "",
  fallbackPolicy: String = "ask",
): BrowserVaultLogin {
  val origin = row.optString("origin").takeIf { it.isNotBlank() && it != "null" } ?: fallbackOrigin
  val sensitive = if (row.has("sensitiveOrigin")) {
    row.optBoolean("sensitiveOrigin", false)
  } else {
    isSensitiveFinancialOrigin(origin)
  }
  val rawPolicy = row.optString("policy").takeIf { it.isNotBlank() && it != "null" } ?: fallbackPolicy
  val policy = if (sensitive && rawPolicy == "auto") "manual_only" else rawPolicy
  return BrowserVaultLogin(
    id = row.getString("id"),
    label = row.getString("label"),
    hint = row.optString("usernameHint").ifBlank { row.optString("username") },
    hasTotp = row.optBoolean("hasTotp", false),
    origin = origin,
    policy = policy,
    sensitiveOrigin = sensitive,
  )
}
internal data class BrowserVaultKeyProtection(val backend: String, val detail: String)
internal data class BrowserVaultListPayload(
  val entries: List<BrowserVaultLogin>,
  val canManage: Boolean,
  val keyProtection: BrowserVaultKeyProtection?,
)
internal data class BrowserVaultGenericCredential(
  val id: String,
  val revision: Int = 1,
  val title: String,
  val owner: String = "本人",
  val accountHint: String? = null,
  val website: String? = null,
  val boundOrigin: String? = null,
  val hasPassword: Boolean = false,
  val hasTotp: Boolean = false,
  val notes: String? = null,
  val createdAt: Long = 0L,
  val updatedAt: Long = 0L,
  val lastUsedAt: Long? = null,
)
internal data class BrowserVaultPersonalInfo(
  val id: String,
  val revision: Int = 1,
  val detailKind: String,
  val fieldLabel: String? = null,
  val owner: String? = null,
  val valueHint: String,
  val createdAt: Long = 0L,
  val updatedAt: Long = 0L,
  val lastUsedAt: Long? = null,
)
internal data class BrowserVaultItemsPayload(
  val logins: List<BrowserVaultLogin>,
  val credentials: List<BrowserVaultGenericCredential>,
  val personalInfo: List<BrowserVaultPersonalInfo>,
  val canManage: Boolean,
  val keyProtection: BrowserVaultKeyProtection?,
)

private fun JSONObject.optNonBlankString(key: String): String? =
  if (has(key) && !isNull(key)) optString(key).takeIf { it.isNotBlank() && it != "null" } else null

internal fun parseBrowserVaultGenericCredential(row: JSONObject): BrowserVaultGenericCredential =
  BrowserVaultGenericCredential(
    id = row.getString("id"),
    revision = row.optInt("revision", 1).coerceAtLeast(1),
    title = row.getString("title"),
    owner = row.optNonBlankString("owner") ?: "本人",
    accountHint = row.optNonBlankString("accountHint"),
    website = row.optNonBlankString("website"),
    boundOrigin = row.optNonBlankString("boundOrigin"),
    hasPassword = row.optBoolean("hasPassword", false),
    hasTotp = row.optBoolean("hasTotp", false),
    notes = row.optNonBlankString("notes"),
    createdAt = row.optLong("createdAt", 0L).coerceAtLeast(0L),
    updatedAt = row.optLong("updatedAt", 0L).coerceAtLeast(0L),
    lastUsedAt = if (row.has("lastUsedAt") && !row.isNull("lastUsedAt")) row.optLong("lastUsedAt").takeIf { it > 0L } else null,
  )

internal fun parseBrowserVaultPersonalInfo(row: JSONObject): BrowserVaultPersonalInfo =
  BrowserVaultPersonalInfo(
    id = row.getString("id"),
    revision = row.optInt("revision", 1).coerceAtLeast(1),
    detailKind = row.optNonBlankString("detailKind") ?: "custom",
    fieldLabel = row.optNonBlankString("fieldLabel"),
    owner = row.optNonBlankString("owner"),
    valueHint = row.optString("valueHint"),
    createdAt = row.optLong("createdAt", 0L).coerceAtLeast(0L),
    updatedAt = row.optLong("updatedAt", 0L).coerceAtLeast(0L),
    lastUsedAt = if (row.has("lastUsedAt") && !row.isNull("lastUsedAt")) row.optLong("lastUsedAt").takeIf { it > 0L } else null,
  )

internal fun parseBrowserVaultItemsPayload(payload: JSONObject): BrowserVaultItemsPayload {
  val loginsArray = payload.optJSONArray("logins")
  val logins = buildList {
    if (loginsArray != null) {
      for (i in 0 until loginsArray.length()) {
        loginsArray.optJSONObject(i)?.let { add(parseBrowserVaultLogin(it)) }
      }
    }
  }
  val credsArray = payload.optJSONArray("credentials")
  val credentials = buildList {
    if (credsArray != null) {
      for (i in 0 until credsArray.length()) {
        credsArray.optJSONObject(i)?.let { add(parseBrowserVaultGenericCredential(it)) }
      }
    }
  }
  val infoArray = payload.optJSONArray("personalInfo")
  val personalInfo = buildList {
    if (infoArray != null) {
      for (i in 0 until infoArray.length()) {
        infoArray.optJSONObject(i)?.let { add(parseBrowserVaultPersonalInfo(it)) }
      }
    }
  }
  val kp = payload.optJSONObject("keyProtection")?.let {
    BrowserVaultKeyProtection(it.optString("backend", "file"), it.optString("detail"))
  }
  return BrowserVaultItemsPayload(
    logins = logins,
    credentials = credentials,
    personalInfo = personalInfo,
    canManage = payload.optBoolean("canManage", false),
    keyProtection = kp,
  )
}
internal data class BrowserVaultAuditEntry(
  val id: String,
  val timestamp: Long,
  val action: String,
  val origin: String?,
  val actorLabel: String?,
  val outcome: String,
)
internal data class BrowserVaultResult(val user: Boolean, val password: Boolean, val code: Boolean, val seconds: Int)

internal fun BrowserPreviewStatus.vaultLease(conversationId: String, clientId: String): BrowserVaultLease? {
  if (!available || mode != "managed" || !ownControl || privacyPaused || controlEpoch <= 0) return null
  return BrowserVaultLease(vaultOrigin ?: return null, conversationId, clientId, controlEpoch)
}
