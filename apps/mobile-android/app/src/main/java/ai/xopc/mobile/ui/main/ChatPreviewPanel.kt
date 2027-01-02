package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ChatPreviewRevision
import ai.xopc.mobile.gateway.ChatPreviewSurface
import ai.xopc.mobile.theme.GeneratedDesignTokens
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import android.annotation.SuppressLint
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import java.io.ByteArrayInputStream
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONObject

private const val CHAT_PREVIEW_HEIGHT_BRIDGE = "__xopcPreviewHeightBridge"
private val CLOSING_STYLE_TAG = Regex("</style", RegexOption.IGNORE_CASE)
private val CLOSING_SCRIPT_TAG = Regex("</script", RegexOption.IGNORE_CASE)
private val CSS_VAR_NAME = Regex("^--[a-zA-Z0-9-]+$")
private val CSS_UNSAFE_CHARS = Regex("[{}<>\"\\\\;]")

internal fun isAllowedSandboxedWebViewUrl(rawUrl: String?): Boolean {
  val trimmed = rawUrl?.trim()?.lowercase() ?: return false
  return trimmed == "about:blank" ||
    trimmed == "about:srcdoc" ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("blob:")
}

internal fun createBlockedWebResourceResponse(): WebResourceResponse =
  WebResourceResponse(
    "text/plain",
    "utf-8",
    403,
    "Blocked",
    emptyMap(),
    ByteArrayInputStream(ByteArray(0)),
  )

internal fun createSandboxedWebChromeClient(): WebChromeClient = object : WebChromeClient() {
  override fun onCreateWindow(
    view: WebView?,
    isDialog: Boolean,
    isUserGesture: Boolean,
    resultMsg: Message?,
  ): Boolean = false

  override fun onPermissionRequest(request: PermissionRequest?) {
    request?.deny()
  }

  override fun onGeolocationPermissionsShowPrompt(
    origin: String?,
    callback: GeolocationPermissions.Callback?,
  ) {
    callback?.invoke(origin, false, false)
  }

  override fun onJsAlert(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean {
    result?.cancel()
    return true
  }

  override fun onJsConfirm(view: WebView?, url: String?, message: String?, result: JsResult?): Boolean {
    result?.cancel()
    return true
  }

  override fun onJsPrompt(
    view: WebView?,
    url: String?,
    message: String?,
    defaultValue: String?,
    result: JsPromptResult?,
  ): Boolean {
    result?.cancel()
    return true
  }
}

internal fun buildChatPreviewHtml(
  revision: ChatPreviewRevision,
  darkTheme: Boolean,
  themeVariables: Map<String, String>,
): String {
  val mode = if (darkTheme) "dark" else "light"
  val safeVars = themeVariables.entries.mapNotNull { (key, rawValue) ->
    if (!CSS_VAR_NAME.matches(key)) return@mapNotNull null
    val cleaned = rawValue.replace(CSS_UNSAFE_CHARS, "").trim()
    if (cleaned.isEmpty()) null else key to cleaned
  }
  val safeVarMap = safeVars.toMap()
  val fallbackBg = safeVarMap["--color-surface-panel"] ?: if (darkTheme) "#1B1F26" else "#FFFFFF"
  val fallbackFg = safeVarMap["--color-fg"] ?: if (darkTheme) "#F4F6F8" else "#111827"
  val rootVars = if (safeVars.isNotEmpty()) {
    ":root{color-scheme:$mode;${safeVars.joinToString(";") { (k, v) -> "$k:$v" }}}"
  } else {
    ":root{color-scheme:$mode}"
  }
  val baseCss =
    "${rootVars}html{max-width:100%;overflow-x:auto}" +
      "html,body{margin:0;min-height:100%;background:var(--color-surface-panel,$fallbackBg);" +
      "color:var(--color-fg,$fallbackFg);font-family:var(--font-sans,ui-sans-serif,system-ui,-apple-system,'Roboto',sans-serif)}" +
      "*{box-sizing:border-box}"
  val safeStyles = revision.styles.replace(CLOSING_STYLE_TAG, Regex.escapeReplacement("<\\/style"))
  val safeScript = revision.script.replace(CLOSING_SCRIPT_TAG, Regex.escapeReplacement("<\\/script"))
  val resizeRuntime = """
    (() => {
      const report = () => {
        try {
          const bridge = window.$CHAT_PREVIEW_HEIGHT_BRIDGE;
          if (!bridge || typeof bridge.onHeight !== 'function') return;
          const h = Math.ceil(document.documentElement.getBoundingClientRect().height || document.body.scrollHeight || 0);
          if (h > 0) bridge.onHeight(Math.max(160, Math.min(2000, h)));
        } catch (_) {}
      };
      addEventListener('DOMContentLoaded', () => {
        report();
        if (typeof ResizeObserver !== 'undefined') {
          new ResizeObserver(report).observe(document.documentElement);
        }
        setTimeout(report, 120);
      });
    })();
  """.trimIndent()
  return buildString {
    append("<!doctype html>\n")
    append("<html data-theme=\"").append(mode).append("\"><head>")
    append("<meta charset=\"utf-8\">")
    append("<meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">")
    append(
      "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; " +
        "script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; " +
        "connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'\">",
    )
    append("<style>").append(baseCss).append(safeStyles).append("</style>")
    append("</head><body>")
    append(revision.markup)
    append("<script>").append(resizeRuntime).append("</script>")
    if (safeScript.isNotBlank()) {
      append("<script>").append(safeScript).append("</script>")
    }
    append("</body></html>")
  }
}

private class PreviewHeightBridge(
  private val onHeightChanged: (Int) -> Unit,
) {
  private val mainHandler = Handler(Looper.getMainLooper())

  @JavascriptInterface
  fun onHeight(heightCssPx: Int) {
    val clamped = heightCssPx.coerceIn(200, 560)
    mainHandler.post { onHeightChanged(clamped) }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ChatPreviewPanel(preview: ChatPreviewSurface) {
  val request by rememberUpdatedState(LocalChatA2uiRequest.current)
  val scope = rememberCoroutineScope()
  val colors = MaterialTheme.colorScheme
  val chatColors = LocalChatColors.current
  val statusColors = LocalStatusColors.current
  val darkTheme = colors.background.luminance() < 0.5f

  val latestPreview by rememberUpdatedState(preview)
  val themeVars = remember(
    chatColors.card,
    colors.background,
    colors.surfaceContainer,
    colors.onSurface,
    colors.onSurfaceVariant,
    colors.outlineVariant,
    chatColors.action,
    chatColors.onAction,
  ) {
    mapOf(
      "--color-surface-panel" to colorToCssHex(chatColors.card),
      "--color-surface-base" to colorToCssHex(colors.background),
      "--color-surface-elevated" to colorToCssHex(colors.surfaceContainer),
      "--color-fg" to colorToCssHex(colors.onSurface),
      "--color-fg-muted" to colorToCssHex(colors.onSurfaceVariant),
      "--color-edge" to colorToCssHex(colors.outlineVariant),
      "--color-accent" to colorToCssHex(chatColors.action),
      "--color-on-accent" to colorToCssHex(chatColors.onAction),
    )
  }

  var revision by remember(preview.id, preview.sourceHash) { mutableStateOf<ChatPreviewRevision?>(null) }
  var loading by remember(preview.id, preview.sourceHash) { mutableStateOf(true) }
  var loadError by remember(preview.id, preview.sourceHash) { mutableStateOf(false) }
  var retryToken by remember(preview.id, preview.sourceHash) { mutableIntStateOf(0) }
  var contentHeightDp by remember(preview.id, preview.sourceHash) {
    mutableIntStateOf(preview.preferredHeight.coerceIn(240, 480))
  }
  var sheetOpen by remember(preview.id) { mutableStateOf(false) }
  var promoting by remember(preview.id, preview.sourceHash) { mutableStateOf(false) }
  var promoted by remember(preview.id, preview.sourceHash) { mutableStateOf(false) }
  var promoteFailed by remember(preview.id, preview.sourceHash) { mutableStateOf(false) }
  var submitting by remember(preview.id, preview.sourceHash) { mutableStateOf(false) }
  var completed by remember(preview.id, preview.sourceHash) { mutableStateOf(false) }

  LaunchedEffect(preview.id, preview.sourceHash, retryToken) {
    loading = true
    loadError = false
    try {
      val path = "/api/chat-previews/${encodeRichUiPathSegment(preview.id)}" +
        "/revisions/${encodeRichUiPathSegment(preview.sourceHash)}"
      val raw = request(path, "GET", "")
      revision = ChatPreviewRevision.parseResponse(raw)
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      loadError = true
    } finally {
      loading = false
    }
  }

  val html = remember(revision, darkTheme, themeVars) {
    revision?.let { buildChatPreviewHtml(it, darkTheme, themeVars) }
  }
  val title = preview.title.ifBlank { stringResource(R.string.chat_preview_default_title) }

  val onPromote: () -> Unit = {
    if (!promoting && !promoted) {
      val expectedId = preview.id
      val expectedHash = preview.sourceHash
      promoting = true
      promoteFailed = false
      scope.launch {
        try {
          val path = "/api/chat-previews/${encodeRichUiPathSegment(expectedId)}/promote"
          val body = JSONObject().put("sourceHash", expectedHash).toString()
          val raw = request(path, "POST", body)
          check(JSONObject(raw).optJSONObject("app") != null)
          if (latestPreview.id == expectedId && latestPreview.sourceHash == expectedHash) {
            promoted = true
          }
        } catch (error: CancellationException) {
          throw error
        } catch (_: Exception) {
          if (latestPreview.id == expectedId && latestPreview.sourceHash == expectedHash) {
            promoteFailed = true
          }
        } finally {
          if (latestPreview.id == expectedId && latestPreview.sourceHash == expectedHash) {
            promoting = false
          }
        }
      }
    }
  }

  val onComplete: () -> Unit = {
    if (!submitting && !completed) {
      val expectedId = preview.id
      val expectedTitle = title
      submitting = true
      scope.launch {
        try {
          val path = "/api/chat-previews/${encodeRichUiPathSegment(expectedId)}/submit"
          val body = JSONObject().put("summary", "Completed \"$expectedTitle\".").toString()
          request(path, "POST", body)
          if (latestPreview.id == expectedId) {
            completed = true
            sheetOpen = false
          }
        } catch (error: CancellationException) {
          throw error
        } catch (_: Exception) {
          // Keep preview open if completion fails transiently.
        } finally {
          if (latestPreview.id == expectedId) {
            submitting = false
          }
        }
      }
    }
  }

  val reloadLabel = stringResource(R.string.chat_preview_reload)
  Surface(
    modifier = Modifier.fillMaxWidth().testTag("chat-preview-${preview.id}"),
    shape = themedCorners(GeneratedDesignTokens.RadiusLg),
    color = chatColors.card,
    contentColor = colors.onSurface,
  ) {
    MaterialTheme(colorScheme = colors.copy(primary = chatColors.action, onPrimary = chatColors.onAction)) {
      Column(modifier = Modifier.fillMaxWidth()) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 8.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Text(
            text = title,
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
            color = colors.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
          )
          if (html != null && !completed) {
            Box(
              modifier = Modifier
                .size(40.dp)
                .clip(CircleShape)
                .clickable(role = Role.Button, onClick = { retryToken += 1 })
                .semantics { contentDescription = reloadLabel }
                .testTag("chat-preview-reload-${preview.id}"),
              contentAlignment = Alignment.Center,
            ) {
              Box(
                modifier = Modifier
                  .size(32.dp)
                  .clip(CircleShape)
                  .background(colors.surfaceContainer),
                contentAlignment = Alignment.Center,
              ) {
                Icon(
                  painter = painterResource(R.drawable.action_refresh),
                  contentDescription = null,
                  tint = colors.onSurfaceVariant,
                  modifier = Modifier.size(16.dp),
                )
              }
            }
            TextButton(
              onClick = { sheetOpen = true },
              contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
              modifier = Modifier.testTag("chat-preview-expand-${preview.id}"),
            ) {
              Text(
                text = stringResource(R.string.chat_preview_expand),
                style = MaterialTheme.typography.labelMedium,
                color = chatColors.action,
              )
            }
          }
        }

        HorizontalDivider(color = colors.outlineVariant.copy(alpha = 0.5f))

        when {
          loading -> {
            Box(modifier = Modifier.fillMaxWidth().padding(12.dp)) {
              XopcListSkeleton(rows = 3)
            }
          }
          loadError || html == null -> {
            Column(
              modifier = Modifier
                .fillMaxWidth()
                .background(colors.surfaceContainerLow)
                .padding(14.dp),
              verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              Text(
                text = stringResource(R.string.chat_preview_load_failed),
                style = MaterialTheme.typography.bodySmall,
                color = colors.onSurfaceVariant,
              )
              TextButton(
                onClick = { retryToken += 1 },
                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
              ) {
                Text(stringResource(R.string.chat_preview_retry))
              }
            }
          }
          sheetOpen -> {
            Box(
              modifier = Modifier
                .fillMaxWidth()
                .background(colors.surfaceContainerLow)
                .padding(14.dp),
            ) {
              Text(
                text = stringResource(R.string.chat_preview_expand),
                style = MaterialTheme.typography.bodySmall,
                color = colors.onSurfaceVariant,
              )
            }
          }
          else -> {
            Box(
              modifier = Modifier
                .fillMaxWidth()
                .height(contentHeightDp.dp)
                .background(colors.surfaceContainerLow),
            ) {
              SandboxedChatPreviewWebView(
                html = html,
                onHeightChanged = { reported -> contentHeightDp = reported.coerceIn(200, 520) },
                onRenderCrash = { loadError = true },
                modifier = Modifier.fillMaxSize(),
              )
            }
          }
        }

        HorizontalDivider(color = colors.outlineVariant.copy(alpha = 0.5f))

        Column(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 12.dp, vertical = 10.dp),
          verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            if (completed) {
              Row(
                modifier = Modifier
                  .clip(CircleShape)
                  .background(statusColors.successSoft)
                  .padding(horizontal = 10.dp, vertical = 6.dp)
                  .testTag("chat-preview-completed-${preview.id}"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
              ) {
                ActionIcon(
                  R.drawable.action_check_circle,
                  color = statusColors.success,
                  size = 15.dp,
                )
                Text(
                  text = stringResource(R.string.chat_preview_completed),
                  style = MaterialTheme.typography.labelMedium,
                  fontWeight = FontWeight.Medium,
                  color = statusColors.success,
                )
              }
            } else {
              Button(
                onClick = onComplete,
                enabled = !submitting && !loading && html != null,
                shape = themedCorners(GeneratedDesignTokens.RadiusMd),
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
                modifier = Modifier.testTag("chat-preview-complete-${preview.id}"),
              ) {
                Text(
                  text = stringResource(R.string.chat_preview_complete),
                  style = MaterialTheme.typography.labelMedium,
                )
              }
            }
            if (promoted) {
              Row(
                modifier = Modifier
                  .clip(CircleShape)
                  .background(statusColors.successSoft)
                  .padding(horizontal = 10.dp, vertical = 6.dp)
                  .testTag("chat-preview-saved-${preview.id}"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
              ) {
                ActionIcon(
                  R.drawable.action_check_circle,
                  color = statusColors.success,
                  size = 15.dp,
                )
                Text(
                  text = stringResource(R.string.chat_preview_saved_as_app),
                  style = MaterialTheme.typography.labelMedium,
                  fontWeight = FontWeight.Medium,
                  color = statusColors.success,
                )
              }
            } else {
              FilledTonalButton(
                onClick = onPromote,
                enabled = !promoting && !loading && html != null,
                shape = themedCorners(GeneratedDesignTokens.RadiusMd),
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp),
                modifier = Modifier.testTag("chat-preview-save-${preview.id}"),
              ) {
                if (promoting) {
                  CircularProgressIndicator(
                    modifier = Modifier.size(14.dp),
                    strokeWidth = 2.dp,
                  )
                  Box(Modifier.size(6.dp))
                  Text(
                    text = stringResource(R.string.chat_preview_saving_app),
                    style = MaterialTheme.typography.labelMedium,
                  )
                } else {
                  Text(
                    text = stringResource(R.string.chat_preview_save_as_app),
                    style = MaterialTheme.typography.labelMedium,
                  )
                }
              }
            }
          }

          if (promoteFailed) {
            Text(
              text = stringResource(R.string.chat_preview_save_failed),
              style = MaterialTheme.typography.bodySmall,
              color = colors.error,
            )
          }
        }
      }
    }
  }

  if (sheetOpen && html != null) {
    Dialog(
      onDismissRequest = { sheetOpen = false },
      properties = DialogProperties(
        usePlatformDefaultWidth = false,
        decorFitsSystemWindows = false,
      ),
    ) {
      Surface(
        modifier = Modifier
          .fillMaxSize()
          .systemBarsPadding(),
        color = colors.surface,
      ) {
        Column(modifier = Modifier.fillMaxSize()) {
          XopcSheetHeader(
            title = title,
            onClose = { sheetOpen = false },
            closeTag = "chat-preview-sheet-close-${preview.id}",
            trailing = {
              TextButton(
                onClick = { retryToken += 1 },
                modifier = Modifier.testTag("chat-preview-sheet-reload-${preview.id}"),
              ) {
                Text(
                  text = stringResource(R.string.chat_preview_reload),
                  style = MaterialTheme.typography.labelMedium,
                )
              }
            },
          )
          Box(
            modifier = Modifier
              .fillMaxWidth()
              .weight(1f)
              .background(colors.surfaceContainerLow),
          ) {
            SandboxedChatPreviewWebView(
              html = html,
              onHeightChanged = null,
              onRenderCrash = {
                sheetOpen = false
                loadError = true
              },
              modifier = Modifier.fillMaxSize(),
            )
          }
          HorizontalDivider(color = colors.outlineVariant)
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .padding(horizontal = 16.dp, vertical = 12.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            if (promoted) {
              Row(
                modifier = Modifier
                  .weight(1f)
                  .clip(themedCorners(GeneratedDesignTokens.RadiusMd))
                  .background(statusColors.successSoft)
                  .padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.Center,
              ) {
                ActionIcon(R.drawable.action_check_circle, color = statusColors.success, size = 15.dp)
                Box(Modifier.size(6.dp))
                Text(
                  text = stringResource(R.string.chat_preview_saved_as_app),
                  style = MaterialTheme.typography.labelMedium,
                  color = statusColors.success,
                )
              }
            } else {
              FilledTonalButton(
                onClick = onPromote,
                enabled = !promoting,
                shape = themedCorners(GeneratedDesignTokens.RadiusMd),
                modifier = Modifier.weight(1f),
              ) {
                Text(
                  text = if (promoting) {
                    stringResource(R.string.chat_preview_saving_app)
                  } else {
                    stringResource(R.string.chat_preview_save_as_app)
                  },
                  style = MaterialTheme.typography.labelMedium,
                )
              }
            }
            Button(
              onClick = onComplete,
              enabled = !submitting && !completed,
              shape = themedCorners(GeneratedDesignTokens.RadiusMd),
              modifier = Modifier.weight(1f),
            ) {
              Text(
                text = if (completed) {
                  stringResource(R.string.chat_preview_completed)
                } else {
                  stringResource(R.string.chat_preview_complete)
                },
                style = MaterialTheme.typography.labelMedium,
              )
            }
          }
        }
      }
    }
  }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun SandboxedChatPreviewWebView(
  html: String,
  onHeightChanged: ((Int) -> Unit)?,
  onRenderCrash: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val latestOnHeight by rememberUpdatedState(onHeightChanged)
  val latestOnCrash by rememberUpdatedState(onRenderCrash)
  val bridge = remember { PreviewHeightBridge { height -> latestOnHeight?.invoke(height) } }
  val webViewRef = remember { arrayOfNulls<WebView>(1) }
  val lastHtmlRef = remember { arrayOf<String?>(null) }

  DisposableEffect(bridge) {
    onDispose {
      webViewRef[0]?.let { view ->
        view.removeJavascriptInterface(CHAT_PREVIEW_HEIGHT_BRIDGE)
        view.webChromeClient = null
        view.webViewClient = WebViewClient()
        view.stopLoading()
        view.loadUrl("about:blank")
        view.clearHistory()
        view.destroy()
      }
      webViewRef[0] = null
    }
  }

  AndroidView(
    modifier = modifier,
    factory = { ctx ->
      ChatNestedScrollWebView(ctx, allowInternalVerticalScroll = true).apply {
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = false
        settings.allowFileAccess = false
        settings.allowContentAccess = false
        settings.cacheMode = WebSettings.LOAD_NO_CACHE
        settings.javaScriptCanOpenWindowsAutomatically = false
        settings.setSupportMultipleWindows(false)
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        setBackgroundColor(android.graphics.Color.TRANSPARENT)
        addJavascriptInterface(bridge, CHAT_PREVIEW_HEIGHT_BRIDGE)
        webChromeClient = createSandboxedWebChromeClient()
        webViewClient = object : WebViewClient() {
          override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean = true

          override fun shouldInterceptRequest(
            view: WebView?,
            request: WebResourceRequest?,
          ): WebResourceResponse? =
            if (isAllowedSandboxedWebViewUrl(request?.url?.toString())) null else createBlockedWebResourceResponse()

          override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
            latestOnCrash()
            return true
          }
        }
        webViewRef[0] = this
        lastHtmlRef[0] = html
        loadDataWithBaseURL("about:blank", html, "text/html", "utf-8", null)
      }
    },
    update = { view ->
      if (lastHtmlRef[0] != html) {
        lastHtmlRef[0] = html
        view.loadDataWithBaseURL("about:blank", html, "text/html", "utf-8", null)
      }
    },
  )
}
