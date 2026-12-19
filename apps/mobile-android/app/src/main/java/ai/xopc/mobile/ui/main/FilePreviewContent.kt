package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.calculateEndPadding
import androidx.compose.foundation.layout.calculateStartPadding
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import java.io.ByteArrayInputStream
import java.io.File
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

internal enum class PreviewFileKind { MARKDOWN, HTML, SVG, PDF, TEXT, BINARY }

internal fun isBitmapPreview(name: String, mimeType: String): Boolean {
  val extension = name.substringAfterLast('.', "").lowercase()
  return mimeType.startsWith("image/") && mimeType != "image/svg+xml" ||
    extension in setOf("png", "jpg", "jpeg", "gif", "webp", "bmp", "heic", "heif")
}

internal fun previewFileKind(name: String, mimeType: String): PreviewFileKind {
  val extension = name.substringAfterLast('.', "").lowercase()
  val mime = mimeType.substringBefore(';').trim().lowercase()
  return when {
    mime == "text/markdown" || extension in setOf("md", "markdown") -> PreviewFileKind.MARKDOWN
    mime == "text/html" || extension in setOf("html", "htm") -> PreviewFileKind.HTML
    mime == "image/svg+xml" || extension == "svg" -> PreviewFileKind.SVG
    mime == "application/pdf" || extension == "pdf" -> PreviewFileKind.PDF
    mime.startsWith("text/") || mime in setOf("application/json", "application/xml", "application/javascript") ||
      extension in setOf("txt", "json", "jsonc", "json5", "csv", "tsv", "xml", "yaml", "yml", "toml",
        "ini", "conf", "properties", "env", "log", "css", "scss", "less", "js", "mjs", "cjs",
        "ts", "tsx", "jsx", "sql", "py", "rb", "java", "kt", "swift", "go", "rs", "sh",
        "bash", "zsh") -> PreviewFileKind.TEXT
    else -> PreviewFileKind.BINARY
  }
}

@Composable
internal fun FilePreviewContent(
  name: String,
  mimeType: String,
  bytes: ByteArray,
  modifier: Modifier = Modifier,
  contentPadding: PaddingValues = PaddingValues(horizontal = XopcDesignTokens.PagePaddingX, vertical = 12.dp),
) {
  val context = LocalContext.current
  var pendingExternalUrl by remember(name, mimeType) { mutableStateOf<String?>(null) }
  when (previewFileKind(name, mimeType)) {
    PreviewFileKind.MARKDOWN -> {
      val markdownText = remember(bytes) { bytes.toString(Charsets.UTF_8).take(100_000) }
      Column(modifier.verticalScroll(rememberScrollState())
        .padding(contentPadding)
        .testTag("file-preview-markdown")) {
        MarkdownContent(markdownText, onOpenLink = { url ->
          if (externalMessageLink(url)) pendingExternalUrl = url
        }, onCopyCode = { code ->
          (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager)
            .setPrimaryClip(ClipData.newPlainText("code", code))
        })
      }
    }
    PreviewFileKind.HTML -> if (bytes.size <= 4 * 1024 * 1024) {
      HtmlFilePreview(bytes, modifier, enableScripts = true, isSvg = false)
    } else Text(stringResource(R.string.notes_file_preview_unavailable), modifier = modifier.padding(contentPadding))
    PreviewFileKind.SVG -> if (bytes.size <= 4 * 1024 * 1024) {
      HtmlFilePreview(bytes, modifier, enableScripts = false, isSvg = true)
    } else Text(stringResource(R.string.notes_file_preview_unavailable), modifier = modifier.padding(contentPadding))
    PreviewFileKind.PDF -> PdfFilePreview(bytes, modifier, contentPadding)
    PreviewFileKind.TEXT -> {
      val plainText = remember(bytes) { bytes.toString(Charsets.UTF_8).take(100_000) }
      SelectionContainer {
        Text(plainText, modifier = modifier
          .verticalScroll(rememberScrollState())
          .padding(contentPadding)
          .testTag("file-preview-text"),
          fontFamily = androidx.compose.ui.text.font.FontFamily.Monospace,
          style = MaterialTheme.typography.bodySmall)
      }
    }
    PreviewFileKind.BINARY -> Text(stringResource(R.string.notes_file_preview_unavailable),
      modifier = modifier.padding(contentPadding))
  }
  pendingExternalUrl?.let { url ->
    val externalLinkFailure = stringResource(R.string.message_open_link_failed)
    XopcConfirmDialog(
      onDismiss = { pendingExternalUrl = null },
      onConfirm = {
        pendingExternalUrl = null
        runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) }.onFailure {
          xopcShowToast(context, externalLinkFailure)
        }
      },
      title = stringResource(R.string.message_open_external_title),
      message = url,
      confirmLabel = stringResource(R.string.message_open_external),
    )
  }
}

private val HTML_DOCTYPE_PREFIX = Regex("^\\s*<!doctype[^>]*>", RegexOption.IGNORE_CASE)
private val HTML_OPEN_TAG = Regex("<html(\\s[^>]*)?>", RegexOption.IGNORE_CASE)
private val HEAD_OPEN_TAG = Regex("<head(\\s[^>]*)?>", RegexOption.IGNORE_CASE)
private val VIEWPORT_META_TAG = Regex("<meta\\b[^>]*\\bname\\s*=\\s*[\"']?viewport[\"']?[^>]*>", RegexOption.IGNORE_CASE)
private const val PREVIEW_VIRTUAL_HOST_SUFFIX = ".xopc-preview.invalid"
private const val SHEET_WEBVIEW_MOUNT_DELAY_MS = 160L
private const val PREVIEW_READY_FALLBACK_MS = 1_500L
private val nextPreviewDocId = AtomicLong(1L)

internal fun previewHtmlCsp(enableScripts: Boolean): String {
  val scriptSrc = if (enableScripts) "'unsafe-inline' blob:" else "'none'"
  return "default-src 'none'; script-src $scriptSrc; connect-src 'none'; " +
    "img-src data: blob:; media-src data: blob:; font-src data:; style-src 'unsafe-inline'; " +
    "object-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'"
}

internal fun safePreviewHtml(
  html: String,
  enableScripts: Boolean = true,
  isSvg: Boolean = false,
): String {
  val policy = previewHtmlCsp(enableScripts)
  val baseStyle = if (isSvg) {
    "html,body{width:100%;height:100%;min-height:100%;margin:0;padding:0;" +
      "display:flex;align-items:center;justify-content:center}" +
      "svg{width:100%;max-width:100%;height:auto;max-height:100%;display:block}"
  } else {
    "html,body{min-height:100%;margin:0;padding:0}body{overflow-wrap:anywhere}" +
      "img,video,canvas,svg{max-width:100%;height:auto}"
  }
  val meta = "<meta charset=\"utf-8\"><meta http-equiv=\"Content-Security-Policy\" " +
    "content=\"$policy\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">" +
    "<style>$baseStyle</style>"
  val bodyWithoutDoctype = VIEWPORT_META_TAG.replace(
    HTML_DOCTYPE_PREFIX.replaceFirst(html, ""),
    "",
  )
  val headMatch = HEAD_OPEN_TAG.find(bodyWithoutDoctype)
  if (headMatch != null) {
    val beforeHead = bodyWithoutDoctype.substring(0, headMatch.range.first)
    val strippedPrefix = HTML_OPEN_TAG.replaceFirst(beforeHead, "").trim()
    if (strippedPrefix.isEmpty()) {
      return "<!doctype html>" + bodyWithoutDoctype.replaceRange(headMatch.range, headMatch.value + meta)
    }
  }
  return "<!doctype html><html><head>$meta</head><body>$bodyWithoutDoctype</body></html>"
}

internal class PreparedHtmlDocument(
  val url: String,
  val htmlBytes: ByteArray,
  val csp: String,
)

internal fun prepareHtmlPreviewDocument(
  bytes: ByteArray,
  enableScripts: Boolean,
  isSvg: Boolean = false,
): PreparedHtmlDocument {
  val html = safePreviewHtml(bytes.toString(Charsets.UTF_8), enableScripts, isSvg = isSvg)
  val docId = nextPreviewDocId.getAndIncrement()
  return PreparedHtmlDocument(
    url = "https://doc-$docId$PREVIEW_VIRTUAL_HOST_SUFFIX/index.html",
    htmlBytes = html.toByteArray(Charsets.UTF_8),
    csp = previewHtmlCsp(enableScripts),
  )
}

internal fun isPreviewInPageAnchor(target: String?, documentUrl: String): Boolean =
  target != null && (
    target.startsWith("#") ||
      target.startsWith("about:blank#") ||
      (documentUrl.isNotEmpty() && target.startsWith("$documentUrl#"))
  )

/** WebView that prevents parent scroll/pager containers from intercepting internal scroll gestures. */
internal class PreviewWebView(context: Context) : WebView(context) {
  override fun onTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN, MotionEvent.ACTION_MOVE, MotionEvent.ACTION_POINTER_DOWN ->
        parent?.requestDisallowInterceptTouchEvent(true)
      MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL ->
        parent?.requestDisallowInterceptTouchEvent(false)
    }
    return super.onTouchEvent(event)
  }
}

@Composable
private fun HtmlFilePreview(
  bytes: ByteArray,
  modifier: Modifier,
  enableScripts: Boolean = true,
  isSvg: Boolean = false,
) {
  val sheetGestureController = LocalBottomSheetGestureController.current
  DisposableEffect(sheetGestureController) {
    sheetGestureController?.acquireBlock?.invoke()
    onDispose { sheetGestureController?.releaseBlock?.invoke() }
  }

  val document by produceState<PreparedHtmlDocument?>(null, bytes, enableScripts, isSvg) {
    value = withContext(Dispatchers.Default) {
      prepareHtmlPreviewDocument(bytes, enableScripts, isSvg = isSvg)
    }
  }
  var canAttachWebView by remember(sheetGestureController) { mutableStateOf(sheetGestureController == null) }
  LaunchedEffect(sheetGestureController) {
    if (!canAttachWebView) {
      // Wait for the ModalBottomSheet slide-in animation to settle before instantiating WebView on main thread.
      delay(SHEET_WEBVIEW_MOUNT_DELAY_MS)
      canAttachWebView = true
    }
  }

  val activeDocumentRef = remember { AtomicReference<PreparedHtmlDocument?>(null) }
  var pageReady by remember(document?.url) { mutableStateOf(false) }
  var renderFailed by remember(document?.url) { mutableStateOf(false) }

  LaunchedEffect(document?.url, canAttachWebView) {
    if (document != null && canAttachWebView && !pageReady) {
      delay(PREVIEW_READY_FALLBACK_MS)
      pageReady = true
    }
  }

  Box(modifier = modifier.testTag("file-preview-html"), contentAlignment = Alignment.Center) {
    val prepared = document
    when {
      renderFailed -> Text(stringResource(R.string.notes_file_preview_unavailable))
      prepared == null || !canAttachWebView -> BrandLoadingPanel(modifier = Modifier.fillMaxSize())
      else -> {
        AndroidView(
          modifier = Modifier.fillMaxSize(),
          factory = { ctx ->
            PreviewWebView(ctx).apply {
              layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
              )
              settings.javaScriptEnabled = enableScripts
              settings.domStorageEnabled = false
              settings.allowFileAccess = false
              settings.allowContentAccess = false
              settings.javaScriptCanOpenWindowsAutomatically = false
              settings.setSupportMultipleWindows(false)
              settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
              settings.cacheMode = WebSettings.LOAD_NO_CACHE
              settings.useWideViewPort = true
              settings.loadWithOverviewMode = false
              settings.builtInZoomControls = true
              settings.displayZoomControls = false
              setBackgroundColor(Color.TRANSPARENT)
              isVerticalScrollBarEnabled = true
              isHorizontalScrollBarEnabled = true
              overScrollMode = View.OVER_SCROLL_IF_CONTENT_SCROLLS
              webViewClient = object : WebViewClient() {
                override fun shouldInterceptRequest(
                  view: WebView,
                  request: WebResourceRequest,
                ): WebResourceResponse {
                  val active = activeDocumentRef.get()
                  val requestUrl = request.url?.toString()?.substringBefore('#')
                  if (active != null && requestUrl == active.url) {
                    return WebResourceResponse(
                      "text/html",
                      "UTF-8",
                      200,
                      "OK",
                      mapOf(
                        "Content-Security-Policy" to active.csp,
                        "Cache-Control" to "no-store",
                      ),
                      ByteArrayInputStream(active.htmlBytes),
                    )
                  }
                  return WebResourceResponse(
                    "text/plain",
                    "UTF-8",
                    403,
                    "Blocked",
                    mapOf("Cache-Control" to "no-store"),
                    ByteArrayInputStream(ByteArray(0)),
                  )
                }

                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                  val docUrl = activeDocumentRef.get()?.url.orEmpty()
                  return !isPreviewInPageAnchor(request.url?.toString(), docUrl)
                }

                @Deprecated("Compatibility with API 26 WebView callbacks")
                override fun shouldOverrideUrlLoading(view: WebView, url: String): Boolean {
                  val docUrl = activeDocumentRef.get()?.url.orEmpty()
                  return !isPreviewInPageAnchor(url, docUrl)
                }

                override fun onPageCommitVisible(view: WebView, url: String) {
                  pageReady = true
                }

                override fun onPageFinished(view: WebView, url: String) {
                  pageReady = true
                }

                override fun onReceivedError(
                  view: WebView,
                  request: WebResourceRequest,
                  error: WebResourceError,
                ) {
                  if (request.isForMainFrame) pageReady = true
                }

                override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                  renderFailed = true
                  pageReady = true
                  return true
                }
              }
            }
          },
          update = { view ->
            view.settings.javaScriptEnabled = enableScripts
            if (activeDocumentRef.get()?.url != prepared.url) {
              activeDocumentRef.set(prepared)
              view.loadUrl(prepared.url)
            }
          },
          onRelease = { view ->
            activeDocumentRef.set(null)
            view.stopLoading()
            view.destroy()
          },
        )
        if (!pageReady) {
          BrandLoadingPanel(
            modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background),
          )
        }
      }
    }
  }
}

private class PdfPreviewHandle(val file: File, val descriptor: ParcelFileDescriptor,
  val renderer: PdfRenderer) {
  fun close() { renderer.close(); descriptor.close(); file.delete() }
}

@Composable
private fun PdfFilePreview(bytes: ByteArray, modifier: Modifier, contentPadding: PaddingValues) {
  val context = LocalContext.current
  val layoutDirection = LocalLayoutDirection.current
  val horizontalControlsPadding = PaddingValues(
    start = contentPadding.calculateStartPadding(layoutDirection),
    end = contentPadding.calculateEndPadding(layoutDirection),
    top = 4.dp,
  )
  val source by produceState<Result<PdfPreviewHandle>?>(null, bytes) {
    val result = withContext(Dispatchers.IO + NonCancellable) {
      runCatching {
        val file = File.createTempFile("xopc-preview-", ".pdf", context.cacheDir)
        try {
          file.writeBytes(bytes)
          val descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
          try { PdfPreviewHandle(file, descriptor, PdfRenderer(descriptor)) }
          catch (error: Exception) { descriptor.close(); throw error }
        } catch (error: Exception) { file.delete(); throw error }
      }
    }
    try {
      value = result
      awaitCancellation()
    } finally { result.getOrNull()?.close() }
  }
  val handle = source?.getOrNull()
  var pageIndex by remember(bytes) { mutableIntStateOf(0) }
  if (handle == null) {
    if (source == null) BrandLoadingPanel(modifier = modifier.padding(contentPadding).testTag("file-preview-pdf-status"))
    else Text(stringResource(R.string.notes_file_preview_unavailable),
      modifier = modifier.padding(contentPadding).testTag("file-preview-pdf-status"))
    return
  }
  val page by produceState<Bitmap?>(null, handle, pageIndex) {
    value = withContext(Dispatchers.IO) {
      runCatching {
        handle.renderer.openPage(pageIndex).use { pdfPage ->
          val scale = minOf(1f, 1600f / maxOf(pdfPage.width, pdfPage.height))
          val width = (pdfPage.width * scale).toInt().coerceAtLeast(1)
          val height = (pdfPage.height * scale).toInt().coerceAtLeast(1)
          Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).also { bitmap ->
            bitmap.eraseColor(Color.WHITE)
            pdfPage.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
          }
        }
      }.getOrNull()
    }
  }
  Column(modifier.testTag("file-preview-pdf"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
    Row(Modifier.fillMaxWidth().padding(horizontalControlsPadding), horizontalArrangement = Arrangement.SpaceBetween) {
      OutlinedButton(onClick = { pageIndex-- }, enabled = pageIndex > 0) { ActionIcon(R.drawable.action_chevron_left, size = 20.dp) }
      Text("${pageIndex + 1} / ${handle.renderer.pageCount}",
        modifier = Modifier.padding(top = 12.dp))
      OutlinedButton(onClick = { pageIndex++ }, enabled = pageIndex + 1 < handle.renderer.pageCount) {
        ActionIcon(R.drawable.action_chevron_right, size = 16.dp)
      }
    }
    if (page != null) Image(page!!.asImageBitmap(), contentDescription = nameForPdfPage(pageIndex),
      modifier = Modifier.fillMaxWidth().weight(1f), contentScale = ContentScale.Fit)
    else Text(stringResource(R.string.notes_file_preview_unavailable), modifier = Modifier.padding(contentPadding))
  }
}

private fun nameForPdfPage(index: Int) = "PDF page ${index + 1}"
