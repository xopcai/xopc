package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ChatMcpAppSurface
import ai.xopc.mobile.gateway.GatewayHttpException
import ai.xopc.mobile.gateway.optNonNullString
import ai.xopc.mobile.theme.GeneratedDesignTokens
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.themedCorners
import android.annotation.SuppressLint
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

private const val MCP_APP_JS_BRIDGE = "__XOPC_MCP_BRIDGE__"
private const val MCP_APP_PROTOCOL_VERSION = "2026-01-26"
private const val MCP_APP_ERR_APPROVAL_REQUIRED = -32001
private const val MCP_APP_ERR_INVALID_PARAMS = -32602
private const val MCP_APP_ERR_METHOD_NOT_FOUND = -32601
private const val MCP_APP_ERR_INTERNAL = -32603

private data class HydratedMcpAppMeta(
  val toolInput: JSONObject? = null,
  val toolResult: JSONObject? = null,
)

private data class PendingMcpAppApproval(
  val rpcId: Any?,
  val toolName: String,
  val serverName: String,
  val arguments: JSONObject,
  val destructive: Boolean,
  val reason: String,
)

internal fun injectMcpAppBridgeIntoHtml(
  rawHtml: String,
  darkTheme: Boolean,
  themeVariables: Map<String, String>,
): String {
  val mode = if (darkTheme) "dark" else "light"
  val safeVars = themeVariables.entries.mapNotNull { (k, v) ->
    if (!k.startsWith("--")) return@mapNotNull null
    val cleaned = v.replace(Regex("[{}<>\"\\\\;]"), "").trim()
    if (cleaned.isEmpty()) null else "$k:$cleaned"
  }.joinToString(";")
  val styleTag = "<style>:root{color-scheme:$mode;$safeVars}</style>"
  val shimScript = """
    <script>
    (() => {
      if (window.__XOPC_MCP_SHIM_INSTALLED__) return;
      window.__XOPC_MCP_SHIM_INSTALLED__ = true;
      const nativePost = window.postMessage.bind(window);
      window.postMessage = function(message, targetOrigin, transfer) {
        if (message && typeof message === 'object' && message.jsonrpc === '2.0' && typeof message.method === 'string') {
          try {
            if (window.$MCP_APP_JS_BRIDGE && typeof window.$MCP_APP_JS_BRIDGE.postMessage === 'function') {
              window.$MCP_APP_JS_BRIDGE.postMessage(JSON.stringify(message));
              return;
            }
          } catch (_) {}
        }
        return nativePost(message, targetOrigin, transfer);
      };
      window.__XOPC_MCP_RECEIVE__ = function(payload) {
        try {
          window.dispatchEvent(new MessageEvent('message', { data: payload, origin: 'null' }));
        } catch (_) {}
      };
    })();
    </script>
  """.trimIndent()
  val injection = "$styleTag\n$shimScript"
  val headOpen = Regex("<head(?:\\s[^>]*)?>", RegexOption.IGNORE_CASE).find(rawHtml)
  if (headOpen != null) {
    val idx = headOpen.range.last + 1
    return rawHtml.substring(0, idx) + "\n" + injection + "\n" + rawHtml.substring(idx)
  }
  val htmlOpen = Regex("<html(?:\\s[^>]*)?>", RegexOption.IGNORE_CASE).find(rawHtml)
  if (htmlOpen != null) {
    val idx = htmlOpen.range.last + 1
    return rawHtml.substring(0, idx) + "\n<head>$injection</head>\n" + rawHtml.substring(idx)
  }
  return "<!doctype html><html><head>$injection</head><body>$rawHtml</body></html>"
}

private fun extractHydratedMcpMeta(uiMeta: JSONObject?): HydratedMcpAppMeta {
  if (uiMeta == null) return HydratedMcpAppMeta()
  val toolInput = uiMeta.optJSONObject("toolInput") ?: uiMeta.optJSONObject("initialToolInput")
  val widgetState = uiMeta.optJSONObject("widgetState")
  val toolResult = uiMeta.optJSONObject("toolResult") ?: run {
    val hasStructured = uiMeta.has("structuredContent") && !uiMeta.isNull("structuredContent")
    if (!hasStructured && widgetState == null) {
      null
    } else {
      JSONObject().apply {
        if (hasStructured) put("structuredContent", uiMeta.opt("structuredContent"))
        if (widgetState != null) put("_meta", JSONObject().put("widgetState", widgetState))
      }
    }
  }
  return HydratedMcpAppMeta(toolInput = toolInput, toolResult = toolResult)
}

private fun extractTextFromMcpContent(raw: Any?): String? = when (raw) {
  is String -> raw.trim().takeIf(String::isNotEmpty)
  is JSONObject -> if (raw.optString("type") == "text") raw.optNonNullString("text") else null
  is JSONArray -> buildList {
    for (i in 0 until raw.length()) {
      val item = raw.optJSONObject(i) ?: continue
      if (item.optString("type") == "text") {
        item.optNonNullString("text")?.let(::add)
      }
    }
  }.joinToString("\n").takeIf(String::isNotBlank)
  else -> null
}

private class McpAppNativeBridge(
  private val surfaceId: String,
  private val serverName: String,
  private val scope: CoroutineScope,
  private val request: suspend (String, String, String) -> String,
  private val getHostContext: () -> JSONObject,
  private val getHydratedMeta: () -> HydratedMcpAppMeta,
  private val onResize: (Int) -> Unit,
  private val onDisplayModeRequest: (String) -> Unit,
  private val onOpenHttpsUrl: (String) -> Unit,
  private val onApprovalRequired: (PendingMcpAppApproval) -> Unit,
) {
  private val mainHandler = Handler(Looper.getMainLooper())
  @Volatile var webView: WebView? = null
  @Volatile var disposed = false

  fun sendToolResult(result: JSONObject) {
    sendNotification("ui/notifications/tool-result", result)
  }

  fun sendHostContextChanged(delta: JSONObject) {
    sendNotification("ui/notifications/host-context-changed", delta)
  }

  fun sendError(id: Any?, code: Int, message: String, data: JSONObject? = null) {
    if (id == null) return
    val err = JSONObject().put("code", code).put("message", message)
    if (data != null) err.put("data", data)
    postToPage(JSONObject().put("jsonrpc", "2.0").put("id", id).put("error", err))
  }

  fun executeToolCall(
    rpcId: Any?,
    toolName: String,
    args: JSONObject,
    promptOnApproval: Boolean,
  ) {
    scope.launch {
      try {
        val path = "/api/mcp-apps/${encodeRichUiPathSegment(surfaceId)}/tools/call"
        val body = JSONObject().put("name", toolName).put("arguments", args).toString()
        val raw = request(path, "POST", body)
        if (disposed) return@launch
        val json = JSONObject(raw)
        if (json.optBoolean("ok", false)) {
          val result = json.optJSONObject("result") ?: JSONObject().put("content", JSONArray())
          sendResult(rpcId, result)
        } else {
          sendError(
            rpcId,
            MCP_APP_ERR_INTERNAL,
            json.optNonNullString("error") ?: "Tool call failed",
          )
        }
      } catch (error: CancellationException) {
        throw error
      } catch (error: GatewayHttpException) {
        if (disposed) return@launch
        val bodyJson = error.body?.let { runCatching { JSONObject(it) }.getOrNull() }
        val code = bodyJson?.optNonNullString("code") ?: error.code
        val errMessage = bodyJson?.optNonNullString("error") ?: error.detail ?: "Tool call failed"
        if (error.status == 403 && code == "APPROVAL_REQUIRED") {
          if (promptOnApproval) {
            val pending = PendingMcpAppApproval(
              rpcId = rpcId,
              toolName = bodyJson?.optNonNullString("toolName") ?: toolName,
              serverName = bodyJson?.optNonNullString("serverName") ?: serverName,
              arguments = args,
              destructive = bodyJson?.optBoolean("destructiveHint", false) == true,
              reason = errMessage,
            )
            mainHandler.post { if (!disposed) onApprovalRequired(pending) }
          } else {
            sendError(
              rpcId,
              MCP_APP_ERR_APPROVAL_REQUIRED,
              "Approval required",
              JSONObject().put("code", "APPROVAL_REQUIRED").put("reason", errMessage),
            )
          }
        } else {
          val data = code?.let { JSONObject().put("code", it) }
          sendError(rpcId, MCP_APP_ERR_INTERNAL, errMessage, data)
        }
      } catch (error: Exception) {
        if (disposed) return@launch
        sendError(rpcId, MCP_APP_ERR_INTERNAL, error.message ?: "Tool call failed")
      }
    }
  }

  @JavascriptInterface
  fun postMessage(rawJson: String) {
    if (disposed) return
    val msg = runCatching { JSONObject(rawJson) }.getOrNull() ?: return
    if (msg.optString("jsonrpc") != "2.0") return
    val method = msg.optNonNullString("method") ?: return
    val id: Any? = if (msg.has("id") && !msg.isNull("id")) msg.opt("id") else null
    val params = msg.optJSONObject("params")

    when (method) {
      "ui/initialize" -> {
        val result = JSONObject()
          .put("protocolVersion", MCP_APP_PROTOCOL_VERSION)
          .put("hostInfo", JSONObject().put("name", "xopc").put("version", "1.0.0"))
          .put(
            "hostCapabilities",
            JSONObject()
              .put("serverTools", JSONObject())
              .put("openLinks", JSONObject())
              .put("updateModelContext", JSONObject().put("text", JSONObject()))
              .put("message", JSONObject().put("text", JSONObject())),
          )
          .put("hostContext", getHostContext())
        sendResult(id, result)
        val meta = getHydratedMeta()
        meta.toolInput?.let { sendNotification("ui/notifications/tool-input", JSONObject().put("arguments", it)) }
        meta.toolResult?.let { sendToolResult(it) }
      }

      "ui/notifications/initialized" -> Unit

      "ui/size-changed", "ui/notifications/size-changed" -> {
        val rawHeight = (params?.opt("height") as? Number)?.toInt()
        if (rawHeight == null) {
          sendError(id, MCP_APP_ERR_INVALID_PARAMS, "Invalid height")
          return
        }
        val clamped = rawHeight.coerceIn(ChatMcpAppSurface.MIN_HEIGHT, ChatMcpAppSurface.MAX_HEIGHT)
        mainHandler.post { if (!disposed) onResize(clamped) }
        sendResult(id, JSONObject().put("height", clamped))
      }

      "ui/request-display-mode" -> {
        val normalized = when (params?.optNonNullString("mode")) {
          "inline" -> "inline"
          "sidepane", "pip" -> "sidepane"
          "modal", "fullscreen" -> "modal"
          else -> null
        }
        if (normalized == null) {
          sendError(id, MCP_APP_ERR_INVALID_PARAMS, "Unsupported display mode")
          return
        }
        mainHandler.post { if (!disposed) onDisplayModeRequest(normalized) }
        sendResult(id, JSONObject().put("mode", normalized))
      }

      "tools/call" -> {
        val toolName = params?.optNonNullString("name")
        if (toolName == null) {
          sendError(id, MCP_APP_ERR_INVALID_PARAMS, "Missing tool name")
          return
        }
        val args = params.optJSONObject("arguments") ?: JSONObject()
        executeToolCall(id, toolName, args, promptOnApproval = true)
      }

      "ui/update-model-context" -> {
        val widgetState = params?.optJSONObject("widgetState") ?: params?.optJSONObject("structuredContent")
        val summaryText = params?.optNonNullString("summaryText")
          ?: params?.optNonNullString("text")
          ?: extractTextFromMcpContent(params?.opt("content"))
          ?: widgetState?.toString()?.take(4_000)
        if (summaryText.isNullOrBlank()) {
          sendError(id, MCP_APP_ERR_INVALID_PARAMS, "Invalid model context payload")
          return
        }
        scope.launch {
          try {
            val path = "/api/mcp-apps/${encodeRichUiPathSegment(surfaceId)}/context"
            val body = JSONObject()
              .put("kind", "update_model_context")
              .put("summaryText", summaryText)
            if (widgetState != null) body.put("widgetState", widgetState)
            request(path, "POST", body.toString())
            if (!disposed) sendResult(id, JSONObject())
          } catch (error: CancellationException) {
            throw error
          } catch (error: Exception) {
            if (!disposed) sendError(id, MCP_APP_ERR_INTERNAL, error.message ?: "Context sync failed")
          }
        }
      }

      "ui/message" -> {
        val text = params?.optNonNullString("text") ?: extractTextFromMcpContent(params?.opt("content"))
        if (text.isNullOrBlank()) {
          sendError(id, MCP_APP_ERR_INVALID_PARAMS, "Invalid message payload")
          return
        }
        val widgetState = params?.optJSONObject("widgetState")
        scope.launch {
          try {
            val path = "/api/mcp-apps/${encodeRichUiPathSegment(surfaceId)}/context"
            val body = JSONObject()
              .put("kind", "follow_up_message")
              .put("text", text)
            if (widgetState != null) body.put("widgetState", widgetState)
            request(path, "POST", body.toString())
            if (!disposed) sendResult(id, JSONObject())
          } catch (error: CancellationException) {
            throw error
          } catch (error: Exception) {
            if (!disposed) sendError(id, MCP_APP_ERR_INTERNAL, error.message ?: "Message failed")
          }
        }
      }

      "ui/open-link" -> {
        val url = params?.optNonNullString("url")
        val parsed = url?.let { runCatching { Uri.parse(it) }.getOrNull() }
        if (parsed == null || parsed.scheme?.lowercase() != "https") {
          sendError(id, MCP_APP_ERR_INVALID_PARAMS, "Only https: URLs are permitted")
          return
        }
        mainHandler.post { if (!disposed) onOpenHttpsUrl(parsed.toString()) }
        sendResult(id, JSONObject())
      }

      else -> sendError(id, MCP_APP_ERR_METHOD_NOT_FOUND, "Unsupported method: $method")
    }
  }

  private fun sendResult(id: Any?, result: JSONObject) {
    if (id == null) return
    postToPage(JSONObject().put("jsonrpc", "2.0").put("id", id).put("result", result))
  }

  private fun sendNotification(method: String, params: JSONObject) {
    postToPage(JSONObject().put("jsonrpc", "2.0").put("method", method).put("params", params))
  }

  private fun postToPage(payload: JSONObject) {
    if (disposed) return
    val json = payload.toString()
    mainHandler.post {
      if (!disposed) {
        webView?.evaluateJavascript(
          "window.__XOPC_MCP_RECEIVE__ && window.__XOPC_MCP_RECEIVE__($json);",
          null,
        )
      }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ChatMcpAppPanel(surface: ChatMcpAppSurface) {
  val request by rememberUpdatedState(LocalChatA2uiRequest.current)
  val context = LocalContext.current
  val scope = rememberCoroutineScope()
  val colors = MaterialTheme.colorScheme
  val chatColors = LocalChatColors.current
  val darkTheme = colors.background.luminance() < 0.5f
  val locale = LocalConfiguration.current.locales[0].language.ifBlank { "en" }

  val themeVars = remember(colors, chatColors) {
    mapOf(
      "--color-background-primary" to colorToCssHex(chatColors.card),
      "--color-background-secondary" to colorToCssHex(colors.background),
      "--color-text-primary" to colorToCssHex(colors.onSurface),
      "--color-text-secondary" to colorToCssHex(colors.onSurfaceVariant),
      "--color-border-primary" to colorToCssHex(colors.outlineVariant),
      "--color-accent-primary" to colorToCssHex(chatColors.action),
    )
  }

  var rawHtml by remember(surface.surfaceId) { mutableStateOf<String?>(null) }
  var hydratedMeta by remember(surface.surfaceId) { mutableStateOf(HydratedMcpAppMeta()) }
  var loading by remember(surface.surfaceId) { mutableStateOf(true) }
  var loadFailed by remember(surface.surfaceId) { mutableStateOf(false) }
  var retryToken by remember(surface.surfaceId) { mutableIntStateOf(0) }
  var frameHeightDp by remember(surface.surfaceId) {
    mutableIntStateOf(surface.preferredHeight.coerceIn(ChatMcpAppSurface.MIN_HEIGHT, 520))
  }
  var sheetOpen by remember(surface.surfaceId) { mutableStateOf(false) }
  var pendingApproval by remember(surface.surfaceId) { mutableStateOf<PendingMcpAppApproval?>(null) }

  LaunchedEffect(surface.surfaceId, retryToken) {
    loading = true
    loadFailed = false
    val encodedId = encodeRichUiPathSegment(surface.surfaceId)
    val metaJob = launch {
      try {
        val raw = request("/api/ui-surfaces/$encodedId", "GET", "")
        val uiMeta = JSONObject(raw).optJSONObject("surface")?.optJSONObject("uiMeta")
        hydratedMeta = extractHydratedMcpMeta(uiMeta)
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        // Hydration is best-effort; HTML still renders cleanly.
      }
    }
    try {
      val fetched = request("/api/mcp-apps/$encodedId/resource", "GET", "")
      if (fetched.isBlank()) {
        loadFailed = true
        rawHtml = null
      } else {
        metaJob.join()
        rawHtml = fetched
      }
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      loadFailed = true
      rawHtml = null
    } finally {
      loading = false
    }
  }

  val preparedHtml = remember(rawHtml, darkTheme, themeVars) {
    rawHtml?.let { injectMcpAppBridgeIntoHtml(it, darkTheme, themeVars) }
  }

  val latestHostContext by rememberUpdatedState(
    JSONObject()
      .put("theme", if (darkTheme) "dark" else "light")
      .put("locale", locale)
      .put("displayMode", if (sheetOpen) "modal" else "inline")
      .put("availableDisplayModes", JSONArray(listOf("inline", "modal")))
      .put("styles", JSONObject().put("variables", JSONObject(themeVars))),
  )
  val latestHydratedMeta by rememberUpdatedState(hydratedMeta)

  val bridge = remember(surface.surfaceId) {
    McpAppNativeBridge(
      surfaceId = surface.surfaceId,
      serverName = surface.serverName,
      scope = scope,
      request = { path, method, body -> request(path, method, body) },
      getHostContext = { latestHostContext },
      getHydratedMeta = { latestHydratedMeta },
      onResize = { reported -> frameHeightDp = reported.coerceIn(ChatMcpAppSurface.MIN_HEIGHT, 560) },
      onDisplayModeRequest = { mode -> sheetOpen = mode != "inline" },
      onOpenHttpsUrl = { url ->
        runCatching {
          context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
      },
      onApprovalRequired = { approval -> pendingApproval = approval },
    )
  }

  DisposableEffect(bridge) {
    onDispose {
      bridge.disposed = true
      bridge.webView = null
    }
  }

  LaunchedEffect(bridge, darkTheme, locale, sheetOpen) {
    bridge.sendHostContextChanged(latestHostContext)
  }

  LaunchedEffect(bridge, surface.mcpAppStateJson) {
    val stateRaw = surface.mcpAppStateJson ?: return@LaunchedEffect
    runCatching { JSONObject(stateRaw) }.getOrNull()?.let { parsed ->
      bridge.sendToolResult(JSONObject().put("structuredContent", parsed))
    }
  }

  val title = surface.title.ifBlank {
    surface.toolName.ifBlank { stringResource(R.string.chat_mcp_app_default_title) }
  }

  ChatA2uiCard("chat-mcp-app-${surface.surfaceId}") {
    Row(
      modifier = Modifier.fillMaxWidth(),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
          text = title,
          style = MaterialTheme.typography.titleSmall,
          fontWeight = FontWeight.SemiBold,
          color = colors.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        if (surface.serverName.isNotBlank()) {
          Box(
            modifier = Modifier
              .clip(CircleShape)
              .background(colors.surfaceContainerHigh)
              .padding(horizontal = 7.dp, vertical = 2.dp),
          ) {
            Text(
              text = "MCP · ${surface.serverName}",
              style = MaterialTheme.typography.labelSmall,
              color = colors.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }
      }
      if (preparedHtml != null && !loadFailed) {
        TextButton(
          onClick = { sheetOpen = true },
          contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
          modifier = Modifier.testTag("chat-mcp-app-expand-${surface.surfaceId}"),
        ) {
          Text(
            text = stringResource(R.string.chat_mcp_app_expand),
            style = MaterialTheme.typography.labelMedium,
            color = colors.onSurfaceVariant,
          )
        }
      }
    }

    when {
      loading -> {
        XopcListSkeleton(rows = 3)
      }
      loadFailed || preparedHtml == null -> {
        Column(
          modifier = Modifier.fillMaxWidth(),
          verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          if (surface.fallbackMarkdown.isNotBlank()) {
            MarkdownContent(surface.fallbackMarkdown, selectable = false)
          } else {
            Text(
              text = stringResource(R.string.chat_mcp_app_load_failed),
              style = MaterialTheme.typography.bodySmall,
              color = colors.onSurfaceVariant,
            )
          }
          TextButton(
            onClick = { retryToken += 1 },
            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
          ) {
            Text(stringResource(R.string.chat_mcp_app_retry))
          }
        }
      }
      !sheetOpen -> {
        Box(
          modifier = Modifier
            .fillMaxWidth()
            .height(frameHeightDp.dp)
            .clip(themedCorners(GeneratedDesignTokens.RadiusMd))
            .background(colors.surfaceContainerLow),
        ) {
          SandboxedMcpAppWebView(
            html = preparedHtml,
            bridge = bridge,
            onRenderCrash = { loadFailed = true },
            modifier = Modifier.fillMaxSize(),
          )
        }
      }
    }
  }

  if (sheetOpen && preparedHtml != null && !loadFailed) {
    XopcBottomSheet(
      preset = XopcSheetPreset.Large,
      onDismissRequest = { sheetOpen = false },
    ) {
      XopcSheetHeader(
        title = title,
        subtitle = surface.serverName.takeIf(String::isNotBlank)?.let { "MCP · $it" }.orEmpty(),
        onClose = { sheetOpen = false },
        closeTag = "chat-mcp-app-sheet-close-${surface.surfaceId}",
      )
      Box(
        modifier = Modifier
          .fillMaxWidth()
          .weight(1f)
          .padding(horizontal = XopcDesignTokens.PagePaddingX, vertical = 8.dp)
          .clip(themedCorners(GeneratedDesignTokens.RadiusMd))
          .background(colors.surfaceContainerLow),
      ) {
        SandboxedMcpAppWebView(
          html = preparedHtml,
          bridge = bridge,
          onRenderCrash = {
            sheetOpen = false
            loadFailed = true
          },
          modifier = Modifier.fillMaxSize(),
        )
      }
    }
  }

  pendingApproval?.let { approval ->
    val message = if (approval.destructive) {
      stringResource(R.string.chat_mcp_app_approval_destructive_message, approval.toolName)
    } else {
      stringResource(R.string.chat_mcp_app_approval_message, approval.toolName)
    }
    XopcConfirmDialog(
      onDismiss = {
        pendingApproval = null
        bridge.sendError(
          approval.rpcId,
          MCP_APP_ERR_APPROVAL_REQUIRED,
          "Approval required",
          JSONObject().put("code", "APPROVAL_REQUIRED").put("reason", approval.reason),
        )
      },
      onConfirm = {
        pendingApproval = null
        bridge.executeToolCall(
          rpcId = approval.rpcId,
          toolName = approval.toolName,
          args = approval.arguments,
          promptOnApproval = false,
        )
      },
      confirmLabel = stringResource(R.string.chat_mcp_app_approval_retry),
      title = stringResource(R.string.chat_mcp_app_approval_title),
      message = message,
      destructive = approval.destructive,
      confirmTag = "chat-mcp-app-approval-confirm",
      cancelTag = "chat-mcp-app-approval-cancel",
    )
  }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun SandboxedMcpAppWebView(
  html: String,
  bridge: McpAppNativeBridge,
  onRenderCrash: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val latestOnCrash by rememberUpdatedState(onRenderCrash)
  val webViewRef = remember { arrayOfNulls<WebView>(1) }
  val lastHtmlRef = remember { arrayOf<String?>(null) }

  DisposableEffect(bridge) {
    onDispose {
      webViewRef[0]?.let { view ->
        if (bridge.webView === view) bridge.webView = null
        view.removeJavascriptInterface(MCP_APP_JS_BRIDGE)
        view.stopLoading()
        view.destroy()
      }
      webViewRef[0] = null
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
        settings.javaScriptCanOpenWindowsAutomatically = false
        settings.setSupportMultipleWindows(false)
        setBackgroundColor(android.graphics.Color.TRANSPARENT)
        addJavascriptInterface(bridge, MCP_APP_JS_BRIDGE)
        webViewClient = object : WebViewClient() {
          override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean = true

          override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
            latestOnCrash()
            return true
          }
        }
        webViewRef[0] = this
        bridge.webView = this
        lastHtmlRef[0] = html
        loadDataWithBaseURL("about:blank", html, "text/html", "utf-8", null)
      }
    },
    update = { view ->
      bridge.webView = view
      if (lastHtmlRef[0] != html) {
        lastHtmlRef[0] = html
        view.loadDataWithBaseURL("about:blank", html, "text/html", "utf-8", null)
      }
    },
  )
}
