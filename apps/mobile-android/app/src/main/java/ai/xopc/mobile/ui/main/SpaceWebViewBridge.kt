package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.SpaceApprovalKind
import ai.xopc.mobile.gateway.SpaceBundleCache
import ai.xopc.mobile.gateway.SpaceOfflineRecordsStore
import ai.xopc.mobile.gateway.SpacePendingApproval
import ai.xopc.mobile.gateway.SpacePickedImage
import ai.xopc.mobile.gateway.SpaceRecordDTO
import ai.xopc.mobile.gateway.SpaceSummary
import ai.xopc.mobile.gateway.SpaceToastNotification
import ai.xopc.mobile.gateway.SpaceUiGrant
import ai.xopc.mobile.gateway.SpacesAccess
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.view.HapticFeedbackConstants
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import java.io.ByteArrayInputStream
import java.util.Locale
import java.util.UUID
import kotlin.coroutines.resume
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import org.json.JSONArray
import org.json.JSONObject

internal const val SPACE_VIRTUAL_HOST_SUFFIX = ".space.xopc.invalid"

private val HEAD_OPEN_TAG_REGEX = Regex("<head\\b[^>]*>", RegexOption.IGNORE_CASE)

internal fun injectSpaceBootstrapIntoHtml(html: String, script: String): String {
  val tag = "<script>$script</script>"
  val match = HEAD_OPEN_TAG_REGEX.find(html)
  if (match != null) {
    val insertPos = match.range.last + 1
    return html.substring(0, insertPos) + tag + html.substring(insertPos)
  }
  return tag + html
}

internal fun buildAndroidSpaceEntryUrl(extensionId: String, releaseId: String, entrypoint: String): String {
  val cleanEntry = entrypoint.trimStart('/')
  return "https://$extensionId$SPACE_VIRTUAL_HOST_SUFFIX/$releaseId/$cleanEntry"
}

private val EXTENSION_NAV_SCHEME_REGEX = Regex("^[a-z][a-z0-9+.-]*:", RegexOption.IGNORE_CASE)
private val EXTENSION_NAV_UNSAFE_REGEX = Regex("[\\u0000-\\u001F\\u007F\\\\]")
private val EXTENSION_NAV_ENCODED_TRAVERSAL_REGEX = Regex("%2e|%2f|%5c", RegexOption.IGNORE_CASE)

internal fun validateExtensionNavigationPath(extensionId: String, rawPath: String): String? {
  val trimmed = rawPath.trim()
  if (trimmed.isEmpty()) return ""
  if (EXTENSION_NAV_SCHEME_REGEX.containsMatchIn(trimmed) ||
    EXTENSION_NAV_UNSAFE_REGEX.containsMatchIn(trimmed) ||
    trimmed.startsWith("//") ||
    trimmed.contains("..")
  ) {
    return null
  }
  val normalized = if (trimmed.startsWith("/")) trimmed else "/$trimmed"
  val pathname = normalized.substringBefore('?').substringBefore('#')
  if (EXTENSION_NAV_ENCODED_TRAVERSAL_REGEX.containsMatchIn(pathname)) return null
  val encoded = java.net.URLEncoder.encode(extensionId, "UTF-8").replace("+", "%20")
  val allowedPrefixes = listOf(
    "/chat",
    "/notes",
    "/tasks",
    "/projects",
    "/extensions/$extensionId",
    "/extensions/$encoded",
    "/apps/$extensionId",
    "/apps/$encoded",
  )
  val allowed = allowedPrefixes.any { prefix -> pathname == prefix || pathname.startsWith("$prefix/") }
  return if (allowed) normalized else null
}

internal object SpaceBusinessArrivalStore {
  private data class Entry(val accountScope: String, val extensionId: String, val recordId: String, val expiresAtMs: Long)
  private var current: Entry? = null

  @Synchronized
  fun record(accountScope: String, extensionId: String, recordId: String, nowMs: Long = System.currentTimeMillis()) {
    current = Entry(accountScope, extensionId, recordId, nowMs + 60_000L)
  }

  @Synchronized
  fun consume(accountScope: String, extensionId: String, nowMs: Long = System.currentTimeMillis()): String? {
    val entry = current ?: return null
    if (entry.expiresAtMs < nowMs) {
      current = null
      return null
    }
    if (entry.accountScope != accountScope || entry.extensionId != extensionId) return null
    current = null
    return entry.recordId
  }

  @Synchronized
  fun clear() {
    current = null
  }
}

internal class SpaceNativeBridge(
  private val context: Context,
  private val scope: CoroutineScope,
  private val space: SpaceSummary,
  private val profile: GatewayProfile,
  private val accountScope: String,
  private val spacesAccess: SpacesAccess,
  private val recordsStore: SpaceOfflineRecordsStore,
  private val surface: String,
  var tabBarInsetPx: Int,
  var isDarkMode: Boolean,
  var isOffline: Boolean = false,
  private val onConnectivityChanged: (Boolean, Int) -> Unit,
  private val onRequestApproval: (SpacePendingApproval, (Boolean) -> Unit) -> Unit,
  private val onShareText: (String) -> Unit,
  private val onShowNotification: (SpaceToastNotification) -> Unit = {},
  private val onPickImage: (String, (SpacePickedImage?) -> Unit) -> Unit = { _, cb -> cb(null) },
  private val onOpenSpace: (String) -> Unit = {},
  private val onNavigatePath: (String) -> Unit = {},
) {
  companion object {
    const val JS_INTERFACE_NAME = "XopcAndroidSpaceBridge"

    val INJECTION_SCRIPT: String = """
      (() => {
        if (window.__XOPC_NATIVE_BRIDGE__) return;
        window.__XOPC_NATIVE_BRIDGE__ = {
          postMessage(payload) {
            try {
              window.$JS_INTERFACE_NAME.postMessage(typeof payload === 'string' ? payload : JSON.stringify(payload));
            } catch (err) {
              console.error('XopcAndroidSpaceBridge postMessage failed', err);
            }
          }
        };
        window.__XOPC_DISPATCH_HOST_MESSAGE__ = (msg) => {
          window.dispatchEvent(new CustomEvent('xopc-native-host-message', { detail: msg }));
        };
      })();
    """.trimIndent()
  }

  private val mainHandler = Handler(Looper.getMainLooper())
  private val prefs = context.applicationContext.getSharedPreferences("xopc_space_storage", Context.MODE_PRIVATE)
  @Volatile var webView: WebView? = null
  @Volatile var accentPreset: String? = space.accentPreset
  @Volatile private var cachedGrant: SpaceUiGrant? = loadPersistedGrant()

  private fun grantCacheKey(): String = "grant.$accountScope.${space.extensionId}"

  private fun loadPersistedGrant(): SpaceUiGrant? {
    val raw = prefs.getString(grantCacheKey(), null) ?: return null
    return runCatching {
      val obj = JSONObject(raw)
      val permsArr = obj.optJSONArray("permissions")
      val perms = buildList {
        if (permsArr != null) {
          for (i in 0 until permsArr.length()) {
            val v = permsArr.optString(i)
            if (v.isNotEmpty()) add(v)
          }
        }
      }
      SpaceUiGrant(
        granted = obj.optBoolean("granted", false),
        extensionId = obj.optString("extensionId", space.extensionId),
        manifestDigest = obj.optString("manifestDigest").takeIf { it.isNotEmpty() },
        grantRevision = obj.optString("grantRevision").takeIf { it.isNotEmpty() },
        permissions = perms,
      )
    }.getOrNull()
  }

  private fun persistGrant(grant: SpaceUiGrant) {
    val obj = JSONObject()
      .put("granted", grant.granted)
      .put("extensionId", grant.extensionId)
      .put("manifestDigest", grant.manifestDigest ?: "")
      .put("grantRevision", grant.grantRevision ?: "")
      .put("permissions", JSONArray().apply { grant.permissions.forEach { put(it) } })
    prefs.edit().putString(grantCacheKey(), obj.toString()).apply()
  }

  @JavascriptInterface
  fun postMessage(rawPayload: String) {
    val payload = runCatching { JSONObject(rawPayload) }.getOrNull() ?: return
    if (payload.optString("source") != "xopc-extension") return
    val type = payload.optString("type")
    if (type == "event") {
      if (payload.optString("event") == "ui.connect") {
        val initialPerms = effectivePermissionsList()
        sendInit()
        scope.launch(Dispatchers.IO) {
          refreshUiGrant()
          val refreshedPerms = effectivePermissionsList()
          if (refreshedPerms != initialPerms) {
            pushPermissionsUpdate(refreshedPerms)
          }
        }
      }
      return
    }
    if (type != "request") return
    val requestId = payload.optString("requestId").takeIf { it.isNotEmpty() } ?: return
    val method = payload.optString("method").takeIf { it.isNotEmpty() } ?: return
    val params = payload.optJSONObject("params") ?: JSONObject()
    scope.launch(Dispatchers.IO) {
      handleRequest(requestId, method, params)
    }
  }

  private fun effectivePermissionsList(): List<String> {
    val perms = linkedSetOf("theme", "storage")
    val grant = cachedGrant
    if (grant != null && grant.granted) {
      perms.addAll(grant.permissions)
    }
    return perms.toList()
  }

  private fun effectivePermissions(): JSONArray =
    JSONArray().apply { effectivePermissionsList().forEach { put(it) } }

  private suspend fun refreshUiGrant(): SpaceUiGrant? = runCatching {
    spacesAccess.fetchUiGrant(profile, space.extensionId).also {
      cachedGrant = it
      persistGrant(it)
    }
  }.getOrElse { cachedGrant }

  private fun pushPermissionsUpdate(permissions: List<String>) {
    dispatchHostMessage(
      JSONObject()
        .put("source", "xopc-host")
        .put("type", "event")
        .put("event", "permissions.changed")
        .put("data", JSONObject().put("permissions", JSONArray().apply { permissions.forEach { put(it) } })),
    )
  }

  fun sendInit() {
    val initMsg = JSONObject()
      .put("source", "xopc-host")
      .put("type", "init")
      .put("extensionId", space.extensionId)
      .put("permissions", effectivePermissions())
      .put("locale", if (Locale.getDefault().language == "zh") "zh" else "en")
      .put("theme", themeJson())
      .put("environment", environmentJson())
    dispatchHostMessage(initMsg)
  }

  fun pushEnvironmentUpdate() {
    dispatchHostMessage(
      JSONObject()
        .put("source", "xopc-host")
        .put("type", "event")
        .put("event", "theme.changed")
        .put("data", themeJson()),
    )
    dispatchHostMessage(
      JSONObject()
        .put("source", "xopc-host")
        .put("type", "event")
        .put("event", "environment.changed")
        .put("data", environmentJson()),
    )
  }

  suspend fun flushPendingMutations(): Boolean {
    val pending = recordsStore.pendingMutations(accountScope, space.extensionId)
    if (pending.isEmpty()) {
      mainHandler.post { onConnectivityChanged(isOffline, 0) }
      return true
    }
    return try {
      val response = spacesAccess.syncMutations(profile, space.extensionId, pending)
      recordsStore.applySyncResponse(accountScope, space.extensionId, response)
      markConnectivity(offline = false)
      val remaining = recordsStore.pendingMutationCount(accountScope, space.extensionId)
      mainHandler.post { onConnectivityChanged(false, remaining) }
      true
    } catch (_: Throwable) {
      markConnectivity(offline = true)
      mainHandler.post { onConnectivityChanged(true, pending.size) }
      false
    }
  }

  private suspend fun handleRequest(requestId: String, method: String, params: JSONObject) {
    try {
      when (method) {
        "theme.get" -> sendSuccess(requestId, themeJson())
        "connectivity.getState" -> {
          val pending = recordsStore.pendingMutationCount(accountScope, space.extensionId)
          sendSuccess(
            requestId,
            JSONObject().put("state", if (isOffline) "offline" else "online").put("pendingMutations", pending),
          )
        }
        "device.haptics" -> {
          val style = params.optString("style", "light")
          mainHandler.post {
            val constant = when (style) {
              "selection" -> HapticFeedbackConstants.CLOCK_TICK
              "medium" -> HapticFeedbackConstants.LONG_PRESS
              else -> HapticFeedbackConstants.VIRTUAL_KEY
            }
            webView?.performHapticFeedback(constant)
          }
          sendSuccess(requestId, JSONObject.NULL)
        }
        "ui.share" -> {
          val combined = listOf(params.optString("title"), params.optString("text"), params.optString("url"))
            .filter { it.isNotBlank() }
            .joinToString("\n")
          if (combined.isNotEmpty()) mainHandler.post { onShareText(combined) }
          sendSuccess(requestId, JSONObject.NULL)
        }
        "records.list" -> {
          val collection = params.optString("collection")
          if (collection.isEmpty()) {
            sendError(requestId, 4002, "collection is required")
            return
          }
          val reviewState = params.optString("reviewState").takeIf { it.isNotEmpty() }
          val limit = if (params.has("limit") && !params.isNull("limit")) params.optInt("limit") else null
          val offset = if (params.has("offset") && !params.isNull("offset")) params.optInt("offset") else null
          handleRecordsList(requestId, collection, reviewState, limit, offset)
        }
        "records.review" -> {
          val collection = params.optString("collection")
          val recordId = params.optString("recordId")
          val decision = params.optString("decision")
          if (collection.isEmpty() || recordId.isEmpty() || decision.isEmpty()) {
            sendError(requestId, 4002, "collection, recordId, and decision are required")
            return
          }
          val body = JSONObject().put("decision", decision)
          params.optJSONObject("patchData")?.let { body.put("patchData", it) }
          if (params.has("expectedVersion") && !params.isNull("expectedVersion")) {
            body.put("expectedVersion", params.optInt("expectedVersion"))
          }
          params.optString("clientMutationId").takeIf { it.isNotEmpty() }?.let { body.put("clientMutationId", it) }
          val result = spacesAccess.reviewRecord(profile, space.extensionId, collection, recordId, body)
          markConnectivity(offline = false)
          sendSuccess(requestId, result)
        }
        "context.getMemorySlice" -> {
          val slicesArr = params.optJSONArray("slices")
          val slices = buildList {
            if (slicesArr != null) {
              for (i in 0 until slicesArr.length()) {
                val item = slicesArr.optString(i).trim()
                if (item.isNotEmpty()) add(item)
              }
            }
          }
          val result = spacesAccess.fetchMemorySlices(profile, space.extensionId, slices)
          sendSuccess(requestId, result)
        }
        "business.arrival" -> {
          val recordId = SpaceBusinessArrivalStore.consume(accountScope, space.extensionId)
          sendSuccess(
            requestId,
            if (recordId != null) JSONObject().put("recordId", recordId) else JSONObject.NULL,
          )
        }
        "business.handoff" -> {
          handleBusinessHandoff(requestId, params)
        }
        "ui.navigate" -> {
          val rawPath = params.optString("path")
          val validated = validateExtensionNavigationPath(space.extensionId, rawPath)
          if (validated == null) {
            sendError(requestId, 4002, "Navigation target is not allowed for extension")
            return
          }
          if (validated.isNotEmpty()) {
            mainHandler.post { onNavigatePath(validated) }
          }
          sendSuccess(requestId, JSONObject.NULL)
        }
        "records.upsert" -> {
          val collection = params.optString("collection")
          if (collection.isEmpty()) {
            sendError(requestId, 4002, "collection is required")
            return
          }
          val recordId = params.optString("recordId").takeIf { it.isNotEmpty() }
          val dataJson = params.optJSONObject("data")?.toString() ?: "{}"
          val optimistic = recordsStore.enqueueUpsert(accountScope, space.extensionId, collection, recordId, dataJson)
          val synced = flushPendingMutations()
          sendSuccess(
            requestId,
            JSONObject()
              .put("record", recordToJson(optimistic))
              .put("deduplicated", false)
              .put("queuedOffline", !synced),
          )
        }
        "records.delete" -> {
          val collection = params.optString("collection")
          val recordId = params.optString("recordId")
          if (collection.isEmpty() || recordId.isEmpty()) {
            sendError(requestId, 4002, "collection and recordId are required")
            return
          }
          val deleted = recordsStore.enqueueDelete(accountScope, space.extensionId, collection, recordId)
          val synced = flushPendingMutations()
          sendSuccess(
            requestId,
            JSONObject()
              .put("record", deleted?.let { recordToJson(it) } ?: JSONObject.NULL)
              .put("deduplicated", false)
              .put("queuedOffline", !synced),
          )
        }
        "storage.get" -> {
          val key = params.optString("key")
          val raw = prefs.getString(storageKey(key), null)
          val parsed = raw?.let { runCatching { JSONObject(it).opt("v") }.getOrNull() } ?: JSONObject.NULL
          sendSuccess(requestId, parsed)
        }
        "storage.set" -> {
          val key = params.optString("key")
          val wrapped = JSONObject().put("v", params.opt("value") ?: JSONObject.NULL).toString()
          prefs.edit().putString(storageKey(key), wrapped).apply()
          sendSuccess(requestId, JSONObject.NULL)
        }
        "storage.remove" -> {
          prefs.edit().remove(storageKey(params.optString("key"))).apply()
          sendSuccess(requestId, JSONObject.NULL)
        }
        "storage.keys" -> {
          val prefix = storagePrefix()
          val arr = JSONArray()
          prefs.all.keys.filter { it.startsWith(prefix) }.forEach { arr.put(it.removePrefix(prefix)) }
          sendSuccess(requestId, arr)
        }
        "ui.reviewPermissions" -> {
          val approved = requestApproval(
            SpaceApprovalKind.Permission,
            "应用权限确认",
            "「${space.name}」请求复核数据与设备访问权限。",
            listOf("应用标识：${space.extensionId}", "本地数据：仅读写当前应用记录与配置"),
          )
          sendSuccess(requestId, JSONObject().put("approved", approved))
        }
        "automation.reviewProposal" -> {
          val proposalId = params.optString("proposalId")
          val approved = requestApproval(
            SpaceApprovalKind.AutomationProposal,
            "审批应用自动化提案",
            "「${space.name}」提议创建或更新一条定时自动化任务。",
            listOf("提案编号：$proposalId", "仅在你批准后启用，并受主机费用上限保护。"),
          )
          sendSuccess(requestId, JSONObject().put("approved", approved))
        }
        "apps.reviewRequest" -> {
          val reqId = params.optString("requestId")
          val approved = requestApproval(
            SpaceApprovalKind.ResourceRequest,
            "审批外部资源调用",
            "「${space.name}」请求调用已授权的外部连接器或文件导出。",
            listOf("请求编号：$reqId", "批准后交由主机安全执行。"),
          )
          sendSuccess(requestId, JSONObject().put("approved", approved))
        }
        "capability.describe" -> {
          val capabilityId = params.optString("id").trim()
          if (capabilityId.isEmpty()) {
            sendError(requestId, 4002, "capability id is required")
            return
          }
          val grant = refreshUiGrant()
          if (grant == null || !grant.granted || grant.manifestDigest.isNullOrEmpty() || grant.grantRevision.isNullOrEmpty()) {
            sendError(requestId, 4001, "Local app capability access has not been granted")
            return
          }
          val capabilities = spacesAccess.fetchCapabilities(profile, space.extensionId, grant.manifestDigest, grant.grantRevision)
          var matched: JSONObject? = null
          for (i in 0 until capabilities.length()) {
            val item = capabilities.optJSONObject(i)
            if (item?.optString("id") == capabilityId) {
              matched = item
              break
            }
          }
          if (matched == null) {
            sendError(requestId, 4001, "Capability is unavailable for this release")
            return
          }
          sendSuccess(requestId, matched)
        }
        "capability.call" -> {
          val capabilityId = params.optString("id").trim()
          val callObj = params.optJSONObject("call")
          if (capabilityId.isEmpty() || callObj == null) {
            sendError(requestId, 4002, "capability id and call are required")
            return
          }
          val grant = refreshUiGrant()
          if (grant == null || !grant.granted || grant.manifestDigest.isNullOrEmpty() || grant.grantRevision.isNullOrEmpty()) {
            sendError(requestId, 4001, "Local app capability access has not been granted")
            return
          }
          val result = spacesAccess.invokeCapability(
            profile = profile,
            extensionId = space.extensionId,
            capabilityId = capabilityId,
            manifestDigest = grant.manifestDigest,
            grantRevision = grant.grantRevision,
            call = callObj,
          )
          sendSuccess(requestId, result)
        }
        "ui.notification" -> {
          val title = params.optString("title").trim()
          if (title.isNotEmpty()) {
            val type = params.optString("type", "info")
            val message = params.optString("message").trim().takeIf { it.isNotEmpty() }
            mainHandler.post {
              onShowNotification(SpaceToastNotification(type = type, title = title, message = message))
            }
          }
          sendSuccess(requestId, JSONObject.NULL)
        }
        "media.pickImage" -> {
          val source = params.optString("source", "library")
          val picked = suspendCancellableCoroutine<SpacePickedImage?> { cont ->
            mainHandler.post {
              onPickImage(source) { image ->
                if (cont.isActive) cont.resume(image)
              }
            }
          }
          if (picked != null) {
            sendSuccess(
              requestId,
              JSONObject()
                .put("name", picked.name)
                .put("mimeType", picked.mimeType)
                .put("size", picked.size)
                .put("encoding", "base64")
                .put("content", picked.contentBase64),
            )
          } else {
            sendSuccess(requestId, JSONObject.NULL)
          }
        }
        else -> sendError(requestId, 4003, "Unsupported method '$method' on Android bridge")
      }
    } catch (error: Throwable) {
      sendError(requestId, 4004, error.message ?: "Bridge error")
    }
  }

  private suspend fun handleRecordsList(
    requestId: String,
    collection: String,
    reviewState: String? = null,
    limit: Int? = null,
    offset: Int? = null,
  ) {
    if (!reviewState.isNullOrBlank() && reviewState != "accepted") {
      try {
        val raw = spacesAccess.fetchRecordsRaw(
          profile = profile,
          appOrExtensionId = space.extensionId,
          collection = collection,
          reviewState = reviewState,
          limit = limit,
          offset = offset,
        )
        markConnectivity(offline = false)
        sendSuccess(requestId, raw)
      } catch (error: Throwable) {
        sendError(requestId, 4004, error.message ?: "Bridge error")
      }
      return
    }
    try {
      val raw = spacesAccess.fetchRecordsRaw(
        profile = profile,
        appOrExtensionId = space.extensionId,
        collection = collection,
        reviewState = reviewState,
        limit = limit,
        offset = offset,
      )
      val arr = raw.optJSONArray("records") ?: JSONArray()
      val remoteRecords = List(arr.length()) { index ->
        val item = arr.getJSONObject(index)
        SpaceRecordDTO(
          extensionId = item.optString("extensionId", space.extensionId),
          collection = item.optString("collection", collection),
          recordId = item.getString("recordId"),
          dataJson = item.optJSONObject("data")?.toString() ?: "{}",
          version = item.optInt("version", 1),
          updatedAtMs = item.optLong("updatedAtMs", System.currentTimeMillis()),
          updatedBy = item.optString("updatedBy", "user"),
          deletedAtMs = if (item.has("deletedAtMs") && !item.isNull("deletedAtMs")) item.optLong("deletedAtMs") else null,
        )
      }
      recordsStore.saveServerRecords(accountScope, remoteRecords)
      markConnectivity(offline = false)
      val hasMore = raw.optBoolean("hasMore", false)
      val nextOffset = if (raw.has("nextOffset") && !raw.isNull("nextOffset")) raw.optInt("nextOffset") else null
      val cursorMs = raw.optLong("cursorMs", System.currentTimeMillis())
      if ((offset ?: 0) > 0) {
        val pageResponse = JSONObject(raw.toString()).put("offline", false)
        sendSuccess(requestId, pageResponse)
        return
      }
      val merged = recordsStore.listRecords(accountScope, space.extensionId, collection)
      val result = JSONObject()
        .put("collection", collection)
        .put("records", JSONArray().apply { merged.forEach { put(recordToJson(it)) } })
        .put("cursorMs", cursorMs)
        .put("offline", false)
      if (hasMore && nextOffset != null) {
        result.put("hasMore", true).put("nextOffset", nextOffset)
      }
      sendSuccess(requestId, result)
    } catch (_: Throwable) {
      markConnectivity(offline = true)
      val cached = recordsStore.listRecords(accountScope, space.extensionId, collection)
      sendSuccess(
        requestId,
        JSONObject()
          .put("collection", collection)
          .put("records", JSONArray().apply { cached.forEach { put(recordToJson(it)) } })
          .put("cursorMs", System.currentTimeMillis())
          .put("offline", true),
      )
    }
  }

  private fun strictPositiveInt(raw: Any?): Int? = when (raw) {
    is Int -> raw.takeIf { it > 0 }
    is Long -> raw.takeIf { it > 0L && it <= Int.MAX_VALUE }?.toInt()
    is Double -> if (raw.isFinite() && raw > 0.0 && raw <= Int.MAX_VALUE && raw % 1.0 == 0.0) raw.toInt() else null
    else -> null
  }

  private suspend fun handleBusinessHandoff(requestId: String, params: JSONObject) {
    val recordId = params.optString("recordId").trim()
    val version = strictPositiveInt(params.opt("version"))
    val target = params.optString("target").trim()
    if (recordId.isEmpty() || version == null || target !in setOf("time_entries", "deliverables", "payments")) {
      sendError(requestId, 4002, "交接参数无效")
      return
    }
    val grant = refreshUiGrant()
    if (grant == null || !grant.granted || grant.manifestDigest.isNullOrEmpty() || grant.grantRevision.isNullOrEmpty()) {
      sendError(requestId, 4001, "应用授权不可用，请重新打开")
      return
    }
    val payload = JSONObject()
      .put("recordId", recordId)
      .put("version", version)
      .put("target", target)
    params.optJSONObject("work")?.let { payload.put("work", it) }

    val preview = spacesAccess.businessHandoff(
      profile = profile,
      extensionId = space.extensionId,
      manifestDigest = grant.manifestDigest,
      grantRevision = grant.grantRevision,
      body = payload,
    )
    val label = preview.optString("label").trim()
    val summary = preview.optString("summary").trim()
    val existing = preview.optBoolean("existing", false)
    val confirmation = preview.optString("confirmation").trim()
    if (label.isEmpty() || confirmation.isEmpty()) {
      sendError(requestId, 4004, "交接预览响应无效，请重试")
      return
    }
    val approved = requestApproval(
      kind = SpaceApprovalKind.ResourceRequest,
      title = if (existing) "打开「$label」" else "确认交接到「$label」",
      summary = if (existing) "已生成对应记录，打开「$label」查看？" else "确认在「$label」创建以下记录？",
      details = listOfNotNull(summary.takeIf { it.isNotBlank() }),
    )
    if (!approved) {
      sendSuccess(requestId, JSONObject().put("cancelled", true))
      return
    }
    val refreshed = refreshUiGrant()
    if (refreshed == null || !refreshed.granted ||
      refreshed.manifestDigest != grant.manifestDigest ||
      refreshed.grantRevision != grant.grantRevision
    ) {
      sendError(requestId, 4001, "授权已变化，请重新打开")
      return
    }
    val confirmBody = JSONObject(payload.toString()).put("confirmation", confirmation)
    val result = spacesAccess.businessHandoff(
      profile = profile,
      extensionId = space.extensionId,
      manifestDigest = grant.manifestDigest,
      grantRevision = grant.grantRevision,
      body = confirmBody,
    )
    val targetExtId = result.optString("extensionId")
    val targetRecordId = result.optString("recordId")
    if (targetExtId.isNotEmpty() && targetRecordId.isNotEmpty()) {
      SpaceBusinessArrivalStore.record(accountScope, targetExtId, targetRecordId)
      mainHandler.post { onOpenSpace(targetExtId) }
    }
    sendSuccess(requestId, JSONObject().put("opened", true))
  }

  private suspend fun requestApproval(
    kind: SpaceApprovalKind,
    title: String,
    summary: String,
    details: List<String>,
  ): Boolean = suspendCancellableCoroutine { cont ->
    val approval = SpacePendingApproval(
      id = UUID.randomUUID().toString(),
      kind = kind,
      title = title,
      summary = summary,
      details = details,
      extensionId = space.extensionId,
    )
    mainHandler.post {
      onRequestApproval(approval) { decision ->
        if (cont.isActive) cont.resume(decision)
      }
    }
  }

  private fun markConnectivity(offline: Boolean) {
    if (isOffline == offline) return
    isOffline = offline
    val pending = recordsStore.pendingMutationCount(accountScope, space.extensionId)
    mainHandler.post { onConnectivityChanged(offline, pending) }
    dispatchHostMessage(
      JSONObject()
        .put("source", "xopc-host")
        .put("type", "event")
        .put("event", "connectivity.changed")
        .put("data", JSONObject().put("state", if (offline) "offline" else "online").put("pendingMutations", pending)),
    )
  }

  private fun storagePrefix() = "$accountScope|${space.extensionId}|"
  private fun storageKey(key: String) = storagePrefix() + key

  private fun resolvedAccentHex(): String = when (accentPreset ?: space.accentPreset) {
    "emerald" -> if (isDarkMode) "#52C98A" else "#1D8053"
    "clay" -> if (isDarkMode) "#E59A6E" else "#C46332"
    "slate" -> if (isDarkMode) "#94A3B8" else "#475569"
    else -> if (isDarkMode) "#6F91FF" else "#2F5EF6"
  }

  private fun themeJson(): JSONObject = JSONObject()
    .put("mode", if (isDarkMode) "dark" else "light")
    .put(
      "tokens",
      JSONObject()
        .put("canvas", if (isDarkMode) "#111214" else "#F7F7F5")
        .put("panel", if (isDarkMode) "#1A1C20" else "#FFFFFF")
        .put("text", if (isDarkMode) "#F4F4F5" else "#18181B")
        .put("muted", if (isDarkMode) "#A1A1AA" else "#71717A")
        .put("accent", resolvedAccentHex())
        .put("onAccent", "#FFFFFF"),
    )

  private fun environmentJson(): JSONObject = JSONObject()
    .put("platform", "android")
    .put("surface", surface)
    .put("safeArea", JSONObject().put("top", 0).put("bottom", 0))
    .put("tabBarInset", tabBarInsetPx)
    .put("connectivity", if (isOffline) "offline" else "online")

  private fun recordToJson(r: SpaceRecordDTO): JSONObject = JSONObject()
    .put("extensionId", r.extensionId)
    .put("collection", r.collection)
    .put("recordId", r.recordId)
    .put("data", runCatching { JSONObject(r.dataJson) }.getOrElse { JSONObject() })
    .put("version", r.version)
    .put("updatedAtMs", r.updatedAtMs)
    .put("updatedBy", r.updatedBy)
    .apply { r.deletedAtMs?.let { put("deletedAtMs", it) } }

  private fun sendSuccess(requestId: String, result: Any) {
    dispatchHostMessage(
      JSONObject()
        .put("source", "xopc-host")
        .put("type", "response")
        .put("requestId", requestId)
        .put("result", result),
    )
  }

  private fun sendError(requestId: String, code: Int, message: String) {
    dispatchHostMessage(
      JSONObject()
        .put("source", "xopc-host")
        .put("type", "response")
        .put("requestId", requestId)
        .put("error", JSONObject().put("code", code).put("message", message)),
    )
  }

  private fun dispatchHostMessage(payload: JSONObject) {
    val json = payload.toString()
    mainHandler.post {
      webView?.evaluateJavascript(
        "window.__XOPC_DISPATCH_HOST_MESSAGE__ && window.__XOPC_DISPATCH_HOST_MESSAGE__($json);",
        null,
      )
    }
  }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
internal fun SpaceWebView(
  entryUrl: String,
  accountScope: String,
  bundleCache: SpaceBundleCache,
  bridge: SpaceNativeBridge,
  tabBarInsetPx: Int,
  isDarkMode: Boolean,
  reloadToken: Int,
  modifier: Modifier = Modifier,
  findInPage: String = "",
) {
  val query = findInPage.trim()
  val currentQuery by rememberUpdatedState(query)
  val currentEntryUrl by rememberUpdatedState(entryUrl)
  val lastLoaded = remember { arrayOf("", "0") }
  DisposableEffect(bridge) {
    onDispose {
      bridge.webView?.removeJavascriptInterface(SpaceNativeBridge.JS_INTERFACE_NAME)
      bridge.webView = null
    }
  }

  AndroidView(
    modifier = modifier,
    factory = { ctx ->
      WebView(ctx).apply {
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = false
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.cacheMode = WebSettings.LOAD_NO_CACHE
        setBackgroundColor(android.graphics.Color.TRANSPARENT)
        addJavascriptInterface(bridge, SpaceNativeBridge.JS_INTERFACE_NAME)
        webViewClient = object : WebViewClient() {
          private fun activeSpaceScope(): Pair<String, String>? {
            val active = runCatching { Uri.parse(currentEntryUrl) }.getOrNull() ?: return null
            val activeHost = active.host?.takeIf { it.endsWith(SPACE_VIRTUAL_HOST_SUFFIX) } ?: return null
            val activeRelease = active.pathSegments.firstOrNull()?.takeIf(String::isNotBlank) ?: return null
            return activeHost to activeRelease
          }

          override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
            view?.evaluateJavascript(SpaceNativeBridge.INJECTION_SCRIPT, null)
          }

          override fun onPageFinished(view: WebView?, url: String?) {
            view?.evaluateJavascript(SpaceNativeBridge.INJECTION_SCRIPT, null)
            bridge.sendInit()
            if (currentQuery.isNotEmpty()) view?.findAllAsync(currentQuery)
          }

          override fun shouldInterceptRequest(
            view: WebView?,
            request: WebResourceRequest?,
          ): WebResourceResponse? {
            val uri = request?.url ?: return null
            val host = uri.host ?: return null
            val expected = activeSpaceScope()
            if (
              uri.scheme != "https"
              || !host.endsWith(SPACE_VIRTUAL_HOST_SUFFIX)
              || expected == null
              || host != expected.first
            ) {
              return WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0)))
            }
            val extensionId = host.removeSuffix(SPACE_VIRTUAL_HOST_SUFFIX)
            val segments = uri.pathSegments
            if (segments.size < 2) {
              return WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0)))
            }
            val releaseId = segments[0]
            if (releaseId != expected.second) {
              return WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0)))
            }
            val relPath = segments.drop(1).joinToString("/")
            val asset = bundleCache.readAsset(accountScope, extensionId, releaseId, relPath)
              ?: return WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), ByteArrayInputStream(ByteArray(0)))
            val baseMime = asset.mimeType.substringBefore(';').trim()
            val encoding = if (baseMime.startsWith("text/") || baseMime.contains("javascript") || baseMime.contains("json")) "utf-8" else null
            val bodyBytes = if (baseMime == "text/html") {
              injectSpaceBootstrapIntoHtml(
                String(asset.bytes, Charsets.UTF_8),
                SpaceNativeBridge.INJECTION_SCRIPT,
              ).toByteArray(Charsets.UTF_8)
            } else {
              asset.bytes
            }
            return WebResourceResponse(baseMime, encoding, ByteArrayInputStream(bodyBytes))
          }

          override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
            val uri = request?.url ?: return true
            val host = uri.host.orEmpty()
            val expected = activeSpaceScope()
            if (
              uri.scheme == "https"
              && expected != null
              && host == expected.first
              && uri.pathSegments.firstOrNull() == expected.second
            ) {
              return false
            }
            if (host.endsWith(SPACE_VIRTUAL_HOST_SUFFIX)) return true
            if (uri.scheme == "https" || uri.scheme == "http") {
              runCatching {
                ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(uri.toString())).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
              }
            }
            return true
          }

          override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
            if (bridge.webView === view) bridge.webView = null
            runCatching {
              (view?.parent as? android.view.ViewGroup)?.removeView(view)
              view?.destroy()
            }
            return true
          }
        }
        bridge.webView = this
        lastLoaded[0] = entryUrl
        lastLoaded[1] = reloadToken.toString()
        loadUrl(entryUrl)
      }
    },
    update = { view ->
      bridge.webView = view
      if (view.tag != query) {
        view.tag = query
        if (query.isEmpty()) view.clearMatches() else view.findAllAsync(query)
      }
      val changed = bridge.tabBarInsetPx != tabBarInsetPx || bridge.isDarkMode != isDarkMode
      bridge.tabBarInsetPx = tabBarInsetPx
      bridge.isDarkMode = isDarkMode
      if (changed) bridge.pushEnvironmentUpdate()
      if (lastLoaded[0] != entryUrl || lastLoaded[1] != reloadToken.toString()) {
        lastLoaded[0] = entryUrl
        lastLoaded[1] = reloadToken.toString()
        view.loadUrl(entryUrl)
      }
    },
  )
}
