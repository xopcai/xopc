package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.BrowserVaultLogin
import ai.xopc.mobile.gateway.vaultLease
import android.app.Activity
import android.content.ClipData
import android.content.Context
import android.content.ContextWrapper
import android.graphics.Bitmap
import android.net.Uri
import android.os.SystemClock
import android.view.WindowManager
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.movableContentOf
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.colorResource
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.webkit.WebViewAssetLoader
import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.BrowserManagedInputEvents
import ai.xopc.mobile.gateway.BrowserPreviewAccess
import ai.xopc.mobile.gateway.BrowserPreviewStatus
import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.GatewayHttpException
import ai.xopc.mobile.gateway.ManagedBrowserFrameResult
import ai.xopc.mobile.gateway.RemoteFocusInfo
import ai.xopc.mobile.gateway.parseBrowserPreviewStatus
import ai.xopc.mobile.gateway.parseRemoteFocusInfo
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import java.io.ByteArrayInputStream
import java.net.URI
import java.util.Locale
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.abs
import kotlin.math.hypot
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import org.json.JSONObject

internal val LocalBrowserPreviewOpen = staticCompositionLocalOf<(() -> Unit)?> { null }
internal val LocalBrowserPreviewStatus = staticCompositionLocalOf<BrowserPreviewStatus?> { null }
internal val LocalBrowserPreviewTakeover = staticCompositionLocalOf<(() -> Unit)?> { null }
internal val LocalBrowserPreviewStopTask = staticCompositionLocalOf<(() -> Unit)?> { null }
internal val LocalBrowserPreviewRefresh = staticCompositionLocalOf<(String) -> Unit> { {} }
internal val LocalBrowserInlineThumbnail = staticCompositionLocalOf<Bitmap?> { null }

private data class PreviewSelection(
  val conversationId: String,
  val title: String,
  val mode: String = "extension",
  val takeoverTarget: BrowserPreviewStatus? = null,
  val startExpanded: Boolean = true,
  val instanceId: String = UUID.randomUUID().toString(),
)

private val TERMINAL_STATES = setOf("ended", "expired", "busy", "unavailable")
private const val IME_SENTINEL = "\u200B"
private const val MIN_VIEWPORT_ZOOM = 1f
private const val MAX_VIEWPORT_ZOOM = 4f
private const val PORTRAIT_ASPECT_RATIO = 9f / 19.5f
private const val DESKTOP_ASPECT_RATIO = 16f / 9f

private tailrec fun Context.findHostActivity(): Activity? = when (this) {
  is Activity -> this
  is ContextWrapper -> baseContext.findHostActivity()
  else -> null
}

internal fun extractTrustedHost(rawUrl: String): String {
  val trimmed = rawUrl.trim()
  if (trimmed.isEmpty()) return ""
  return runCatching {
    val uri = URI(trimmed)
    val host = uri.host?.takeIf(String::isNotBlank)
    when {
      host != null && uri.port > 0 -> "$host:${uri.port}"
      host != null -> host
      else -> trimmed
    }
  }.getOrDefault(trimmed)
}

internal fun responsivePreviewAspectRatio(
  viewportWidth: Int,
  viewportHeight: Int,
  viewportPreset: String = "desktop",
): Float {
  if (viewportWidth > 0 && viewportHeight > 0) {
    return (viewportWidth.toFloat() / viewportHeight.toFloat()).coerceIn(0.42f, 2.2f)
  }
  return if (viewportPreset == "mobile") PORTRAIT_ASPECT_RATIO else DESKTOP_ASPECT_RATIO
}

internal fun clampViewportPan(
  boxSize: IntSize,
  scale: Float,
  panX: Float,
  panY: Float,
): Pair<Float, Float> {
  if (boxSize.width <= 0 || boxSize.height <= 0 || scale <= 1f) return 0f to 0f
  val maxX = ((boxSize.width * (scale - 1f)) / 2f).coerceAtLeast(0f)
  val maxY = ((boxSize.height * (scale - 1f)) / 2f).coerceAtLeast(0f)
  return panX.coerceIn(-maxX, maxX) to panY.coerceIn(-maxY, maxY)
}

internal fun normalizedImagePoint(
  boxSize: IntSize,
  contentWidth: Int,
  contentHeight: Int,
  x: Float,
  y: Float,
  scale: Float = 1f,
  panX: Float = 0f,
  panY: Float = 0f,
  clampToBounds: Boolean = false,
): Pair<Double, Double>? {
  if (boxSize.width <= 0 || boxSize.height <= 0 || contentWidth <= 0 || contentHeight <= 0) return null
  val safeScale = scale.coerceAtLeast(0.01f)
  val halfW = boxSize.width / 2f
  val halfH = boxSize.height / 2f
  val unzoomedX = (x - halfW - panX) / safeScale + halfW
  val unzoomedY = (y - halfH - panY) / safeScale + halfH

  val boxRatio = boxSize.width.toFloat() / boxSize.height.toFloat()
  val contentRatio = contentWidth.toFloat() / contentHeight.toFloat()
  var drawW = boxSize.width.toFloat()
  var drawH = boxSize.height.toFloat()
  var offsetX = 0f
  var offsetY = 0f
  if (contentRatio > boxRatio) {
    drawH = boxSize.width.toFloat() / contentRatio
    offsetY = (boxSize.height - drawH) / 2f
  } else {
    drawW = boxSize.height.toFloat() * contentRatio
    offsetX = (boxSize.width - drawW) / 2f
  }
  val relX = (unzoomedX - offsetX) / drawW
  val relY = (unzoomedY - offsetY) / drawH
  if (!clampToBounds && (relX < 0f || relX > 1f || relY < 0f || relY > 1f)) return null
  return relX.coerceIn(0f, 1f).toDouble() to relY.coerceIn(0f, 1f).toDouble()
}

@Composable
internal fun BrowserPreviewHost(
  access: BrowserPreviewAccess?,
  connection: ConnectionUiState,
  content: @Composable () -> Unit,
) {
  val context = LocalContext.current
  val scope = rememberCoroutineScope()
  val hostClientId = remember { UUID.randomUUID().toString() }
  val gatewayId = connection.profile?.gatewayId
  val conversationId = connection.selectedConversationId
  val connected = connection.realtimeStatus == "connected"
  var selection by remember(gatewayId, access) { mutableStateOf<PreviewSelection?>(null) }
  var previewStatus by remember(gatewayId, conversationId, connected) { mutableStateOf<BrowserPreviewStatus?>(null) }
  var inlineThumbnail by remember(gatewayId, conversationId) { mutableStateOf<Bitmap?>(null) }
  var statusRefresh by remember(gatewayId) { mutableStateOf<Pair<String, UUID>?>(null) }
  var dismissedAutoOpenKeys by remember(gatewayId) { mutableStateOf<Set<String>>(emptySet()) }

  // Immediate realtime updates from `browser.live.updated`.
  LaunchedEffect(access, conversationId, connected) {
    if (access == null || conversationId == null || !connected) return@LaunchedEffect
    access.liveUpdates.collect { payload ->
      if (payload.optString("conversationId") != conversationId) return@collect
      val next = parseBrowserPreviewStatus(payload)
      previewStatus = next
    }
  }

  // Initial fetch + low-frequency reconciliation fallback poll.
  LaunchedEffect(access, gatewayId, conversationId, connection.activeRunId, connected,
    statusRefresh?.takeIf { it.first == conversationId }?.second) {
    if (access == null || gatewayId == null || conversationId == null || !connected) {
      previewStatus = null
      return@LaunchedEffect
    }
    while (isActive) {
      previewStatus = try { access.status(gatewayId, conversationId) }
      catch (cancelled: CancellationException) { throw cancelled }
      catch (_: Exception) { previewStatus }
      delay(if (connection.activeRunId != null || previewStatus?.status == "needs_user") 3500 else 6000)
    }
  }

  LaunchedEffect(connected) { if (!connected) selection = null }
  LifecycleEventEffect(Lifecycle.Event.ON_STOP) {
    if (selection?.mode != "managed") selection = null
  }

  val fallbackTitle = stringResource(R.string.browser_preview_open)
  val available = previewStatus?.available == true
  val detectedMode = previewStatus?.mode ?: "extension"
  val chromeNeedsUser = detectedMode == "extension" && previewStatus?.status == "needs_user"
  val conversationTitle = connection.conversations.find { it.id == conversationId }?.title ?: fallbackTitle
  val sessionAutoKey = conversationId?.let { id ->
    "$id:${previewStatus?.browserSessionId?.takeIf { it.isNotBlank() } ?: detectedMode}"
  }

  LaunchedEffect(available, previewStatus?.status, sessionAutoKey, selection, chromeNeedsUser) {
    if (conversationId == null) return@LaunchedEffect
    if (!available || previewStatus?.status == "ended") {
      val prefix = "$conversationId:"
      if (dismissedAutoOpenKeys.any { it.startsWith(prefix) }) {
        dismissedAutoOpenKeys = dismissedAutoOpenKeys.filterNot { it.startsWith(prefix) }.toSet()
      }
      return@LaunchedEffect
    }
    // Chrome-extension handoffs happen on the source computer; there is no remote stream to show.
    if (chromeNeedsUser) {
      if (selection?.conversationId == conversationId && selection?.mode == "extension") selection = null
      return@LaunchedEffect
    }
    // Muse-aligned UX: keep the live mini-browser inline inside the chat card rather than covering messages with an auto-popup PiP.
  }

  // Feed the inline chat mini-browser thumbnail while no expanded/PiP viewer is open.
  val wantsInlineThumbnail = access != null && gatewayId != null && conversationId != null && connected &&
    selection == null && available && detectedMode == "managed" &&
    (previewStatus?.status == "running" || previewStatus?.status == "needs_user") &&
    previewStatus?.privacyPaused != true
  LaunchedEffect(wantsInlineThumbnail, gatewayId, conversationId, previewStatus?.browserSessionId) {
    if (!wantsInlineThumbnail || access == null || gatewayId == null || conversationId == null) {
      inlineThumbnail = null
      return@LaunchedEffect
    }
    var after = 0L
    while (isActive) {
      val result = try { access.managedFrame(gatewayId, conversationId, hostClientId, after, thumbnail = true) }
      catch (cancelled: CancellationException) { throw cancelled }
      catch (_: Exception) { delay(500); ManagedBrowserFrameResult.Empty }
      when (result) {
        is ManagedBrowserFrameResult.Frame -> {
          after = result.seq
          inlineThumbnail = result.bitmap
          delay(if (previewStatus?.status == "needs_user") 1800 else 500)
        }
        ManagedBrowserFrameResult.PrivacyPaused -> {
          inlineThumbnail = null
          delay(800)
        }
        ManagedBrowserFrameResult.Unavailable -> {
          inlineThumbnail = null
          break
        }
        ManagedBrowserFrameResult.Empty -> delay(if (previewStatus?.status == "needs_user") 1200 else 400)
      }
    }
  }

  val open: (() -> Unit)? = if (available && !chromeNeedsUser && conversationId != null) {
    {
      val prefix = "$conversationId:"
      dismissedAutoOpenKeys = dismissedAutoOpenKeys.filterNot { it.startsWith(prefix) }.toSet()
      selection = PreviewSelection(
        conversationId = conversationId,
        title = conversationTitle,
        mode = detectedMode,
        startExpanded = true,
      )
    }
  } else null

  val takeoverTarget = previewStatus?.takeIf {
    it.available && it.mode == "managed" && !it.browserSessionId.isNullOrBlank()
  }
  val openTakeover: (() -> Unit)? = if (takeoverTarget != null && conversationId != null) {
    {
      val prefix = "$conversationId:"
      dismissedAutoOpenKeys = dismissedAutoOpenKeys.filterNot { it.startsWith(prefix) }.toSet()
      selection = PreviewSelection(
        conversationId = conversationId,
        title = conversationTitle,
        mode = "managed",
        takeoverTarget = takeoverTarget,
        startExpanded = true,
      )
    }
  } else null

  val stopTask: (() -> Unit)? = if (takeoverTarget != null && conversationId != null && access != null && gatewayId != null) {
    {
      scope.launch {
        try {
          access.managedStopTask(gatewayId, conversationId, hostClientId, takeoverTarget)
        } catch (cancelled: CancellationException) {
          throw cancelled
        } catch (_: Exception) {
          xopcShowToast(context, R.string.browser_preview_stop_failed)
        }
      }
    }
  } else null

  CompositionLocalProvider(
    LocalBrowserPreviewOpen provides open,
    LocalBrowserPreviewStatus provides previewStatus,
    LocalBrowserPreviewTakeover provides openTakeover,
    LocalBrowserPreviewStopTask provides stopTask,
    LocalBrowserPreviewRefresh provides { id -> statusRefresh = id to UUID.randomUUID() },
    LocalBrowserInlineThumbnail provides inlineThumbnail,
  ) {
    Box(Modifier.fillMaxSize()) {
      content()
      val current = selection
      if (access != null && gatewayId != null && current != null) key(current.instanceId) {
        val dismissCurrent: () -> Unit = {
          if (current.conversationId == conversationId && sessionAutoKey != null && available) {
            dismissedAutoOpenKeys = dismissedAutoOpenKeys + sessionAutoKey
          }
          selection = null
        }
        if (current.mode == "managed") {
          AndroidManagedBrowserPreview(
            access = access,
            gatewayId = gatewayId,
            selection = current,
            initialStatus = previewStatus?.takeIf { current.conversationId == conversationId },
            onClose = dismissCurrent,
          )
        } else {
          AndroidBrowserPreview(
            access = access,
            gatewayId = gatewayId,
            selection = current,
            onRetry = { selection = current.copy(instanceId = UUID.randomUUID().toString()) },
            onClose = dismissCurrent,
          )
        }
      }
    }
  }
}

@Composable
internal fun BrowserPreviewHeaderButton(
  onClick: () -> Unit,
  needsUser: Boolean,
  pillColor: Color,
  modifier: Modifier = Modifier,
) {
  val attention = LocalAttentionColors.current
  val pulseAlpha = if (needsUser) {
    val transition = rememberInfiniteTransition(label = "browser-preview-attention")
    val animated by transition.animateFloat(
      initialValue = 0.45f,
      targetValue = 1f,
      animationSpec = infiniteRepeatable(
        animation = tween(durationMillis = 850),
        repeatMode = RepeatMode.Reverse,
      ),
      label = "browser-preview-dot-alpha",
    )
    animated
  } else 0f

  IconButton(
    onClick = onClick,
    modifier = modifier
      .background(if (needsUser) attention.fill else pillColor, CircleShape)
      .testTag("chat-header-browser-preview"),
  ) {
    Box(Modifier.size(26.dp), contentAlignment = Alignment.Center) {
      Icon(
        painter = painterResource(R.drawable.action_browser_preview),
        contentDescription = stringResource(R.string.browser_preview_open),
        modifier = Modifier.size(22.dp),
        tint = if (needsUser) attention.foreground else MaterialTheme.colorScheme.onSurface,
      )
      if (needsUser) {
        Box(
          Modifier
            .align(Alignment.TopEnd)
            .size(8.dp)
            .alpha(pulseAlpha)
            .background(attention.foreground, CircleShape)
            .testTag("chat-header-browser-needs-user-badge"),
        )
      }
    }
  }
}

internal fun shouldShowBrowserTakeoverBanner(
  status: BrowserPreviewStatus?,
  hasManagedActions: Boolean,
): Boolean = status?.available == true && status.status == "needs_user" &&
  (status.mode == "extension" || hasManagedActions)

internal fun browserActivityMessageId(messages: List<ConversationMessage>, runId: String?): String? {
  if (runId.isNullOrBlank()) return null
  return (messages.lastOrNull { it.role == "assistant" && it.turnId == runId }
    ?: messages.lastOrNull { it.role == "user" && it.turnId == runId })?.renderId
}

@Composable
private fun rememberBrowserActivitySubtitle(status: BrowserPreviewStatus, waiting: Boolean): String {
  val domain = remember(status.url) { extractTrustedHost(status.url) }
  val managedSubtitle = remember(domain, status.reason) {
    listOfNotNull(
      domain.takeIf(String::isNotBlank),
      status.reason?.takeIf(String::isNotBlank),
    ).joinToString(" · ")
  }
  val needsSourceDevice = status.mode == "extension" && waiting
  return when {
    status.handoffBrowser == "embedded" -> stringResource(R.string.browser_preview_embedded_handoff_hint)
    needsSourceDevice -> stringResource(R.string.browser_preview_chrome_handoff_hint)
    else -> managedSubtitle
  }
}

@Composable
private fun browserActivityTitleText(status: BrowserPreviewStatus, waiting: Boolean): String = when {
  status.outcome == "stopped" -> stringResource(R.string.browser_preview_stopped)
  status.outcome == "completed" -> stringResource(R.string.browser_preview_completed)
  status.outcome == "incomplete" -> stringResource(R.string.browser_preview_incomplete)
  waiting -> stringResource(R.string.browser_preview_banner_title)
  status.status == "human" -> stringResource(R.string.browser_preview_manual)
  status.assistanceId != null -> stringResource(R.string.browser_preview_resuming)
  !status.actionLabel.isNullOrBlank() -> status.actionLabel
  else -> stringResource(R.string.browser_preview_running)
}

@Composable
internal fun BrowserActivityCard(
  status: BrowserPreviewStatus,
  onOpen: (() -> Unit)?,
  onTakeover: (() -> Unit)?,
  onStopTask: (() -> Unit)?,
  modifier: Modifier = Modifier,
  onBoundsChanged: ((Rect?) -> Unit)? = null,
) {
  DisposableEffect(onBoundsChanged) {
    onDispose { onBoundsChanged?.invoke(null) }
  }
  val attention = LocalAttentionColors.current
  val statusColors = LocalStatusColors.current
  val inlineThumbnail = LocalBrowserInlineThumbnail.current
  val waiting = status.status == "needs_user"
  val needsSourceDevice = status.mode == "extension" && waiting
  val subtitle = rememberBrowserActivitySubtitle(status, waiting)
  val statusBadgeText = when {
    status.outcome == "stopped" -> "已停止"
    status.outcome == "completed" -> "已完成"
    status.outcome == "incomplete" -> "未完成"
    waiting -> "需要操作"
    status.status == "human" -> "已接管"
    else -> "运行中"
  }
  val openAction = if (waiting) onTakeover else onOpen
  val hasThumbnail = status.available && status.mode == "managed" && !status.privacyPaused && inlineThumbnail != null
  val canOpen = status.available && !needsSourceDevice && !status.privacyPaused && openAction != null
  val canStop = status.available && status.mode == "managed" && status.status != "ended" && onStopTask != null
  val dotColor = when {
    waiting -> attention.foreground
    status.status == "human" -> MaterialTheme.colorScheme.primary
    else -> statusColors.success
  }

  Surface(
    shape = themedCorners(16),
    color = if (waiting) attention.fill else MaterialTheme.colorScheme.surfaceContainerHigh,
    modifier = modifier
      .fillMaxWidth()
      .then(
        if (onBoundsChanged != null) {
          Modifier.onGloballyPositioned { coords -> onBoundsChanged(coords.boundsInRoot()) }
        } else {
          Modifier
        },
      )
      .testTag(if (waiting) "browser-takeover-banner" else "browser-activity-card"),
  ) {
    Column(
      Modifier.fillMaxWidth().padding(12.dp),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Row(
          modifier = Modifier.weight(1f),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          Box(
            Modifier
              .size(32.dp)
              .background(if (waiting) attention.fill else MaterialTheme.colorScheme.primary.copy(alpha = 0.14f), CircleShape),
            contentAlignment = Alignment.Center,
          ) {
            Icon(
              painter = painterResource(R.drawable.action_browser_preview),
              contentDescription = null,
              tint = if (waiting) attention.foreground else MaterialTheme.colorScheme.primary,
              modifier = Modifier.size(17.dp),
            )
          }
          Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Row(
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              Text(
                text = "浏览器",
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
              )
              if (status.available && status.status != "ended") {
                Box(Modifier.size(6.dp).background(dotColor, CircleShape))
              }
              Text(
                text = statusBadgeText,
                style = MaterialTheme.typography.labelMedium,
                color = if (waiting) attention.foreground else MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
            if (subtitle.isNotBlank()) {
              Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
          }
        }
        if (canStop) {
          Surface(
            onClick = { onStopTask?.invoke() },
            shape = CircleShape,
            color = MaterialTheme.colorScheme.error.copy(alpha = 0.12f),
            modifier = Modifier.testTag("browser-takeover-banner-stop"),
          ) {
            Text(
              text = "◉ 停止",
              style = MaterialTheme.typography.labelMedium,
              fontWeight = FontWeight.SemiBold,
              color = MaterialTheme.colorScheme.error,
              modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
              maxLines = 1,
            )
          }
        }
      }
      if (hasThumbnail) {
        val thumbnailBitmap = inlineThumbnail
        Box(
          modifier = Modifier
            .fillMaxWidth()
            .height(if (status.viewportPreset == "mobile") 210.dp else 172.dp)
            .clip(themedCorners(10))
            .background(colorResource(R.color.browser_preview_background))
            .clickable(enabled = openAction != null) { openAction?.invoke() },
        ) {
          Image(
            bitmap = thumbnailBitmap.asImageBitmap(),
            contentDescription = stringResource(R.string.browser_preview_open),
            modifier = Modifier.fillMaxSize(),
            contentScale = ContentScale.Crop,
            alignment = Alignment.TopCenter,
          )
        }
      }
      if (canOpen) {
        if (waiting) {
          Button(
            onClick = { openAction?.invoke() },
            modifier = Modifier.fillMaxWidth().height(38.dp).testTag("browser-takeover-banner-action"),
            shape = themedCorners(10),
          ) {
            Text(stringResource(R.string.browser_preview_takeover), maxLines = 1)
          }
        } else {
          Surface(
            onClick = { openAction?.invoke() },
            shape = themedCorners(10),
            color = MaterialTheme.colorScheme.surfaceContainerHighest,
            modifier = Modifier.fillMaxWidth().height(38.dp).testTag("browser-activity-open-tab"),
          ) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
              Text(
                text = "打开标签页",
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
              )
            }
          }
        }
      }
    }
  }
}

@Composable
internal fun FloatingBrowserActivityBar(
  status: BrowserPreviewStatus,
  onOpen: (() -> Unit)?,
  onTakeover: (() -> Unit)?,
  onStopTask: (() -> Unit)?,
  modifier: Modifier = Modifier,
) {
  val attention = LocalAttentionColors.current
  val statusColors = LocalStatusColors.current
  val waiting = status.status == "needs_user"
  val needsSourceDevice = status.mode == "extension" && waiting
  val subtitle = rememberBrowserActivitySubtitle(status, waiting)
  val titleText = if (waiting) "需要操作" else if (status.status == "human") "已接管" else "浏览器运行中"
  val openAction = if (waiting) onTakeover else onOpen
  val canOpen = status.available && !needsSourceDevice && !status.privacyPaused && openAction != null
  val canStop = status.available && status.mode == "managed" && status.status != "ended" && onStopTask != null
  val dotColor = when {
    waiting -> attention.foreground
    status.status == "human" -> MaterialTheme.colorScheme.primary
    else -> statusColors.success
  }

  Surface(
    shape = themedCorners(16),
    color = if (waiting) attention.fill else MaterialTheme.colorScheme.surfaceContainerHigh,
    modifier = modifier.fillMaxWidth().testTag("chat-floating-browser-bar"),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Row(
        modifier = Modifier
          .weight(1f)
          .clip(themedCorners(10))
          .clickable(enabled = canOpen) { openAction?.invoke() },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        Box(
          Modifier
            .size(28.dp)
            .background(if (waiting) attention.fill else MaterialTheme.colorScheme.primary.copy(alpha = 0.14f), CircleShape),
          contentAlignment = Alignment.Center,
        ) {
          Icon(
            painter = painterResource(R.drawable.action_browser_preview),
            contentDescription = null,
            tint = if (waiting) attention.foreground else MaterialTheme.colorScheme.primary,
            modifier = Modifier.size(16.dp),
          )
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            Box(Modifier.size(6.dp).background(dotColor, CircleShape))
            Text(
              text = titleText,
              style = MaterialTheme.typography.labelLarge,
              fontWeight = FontWeight.SemiBold,
              color = MaterialTheme.colorScheme.onSurface,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
          if (subtitle.isNotBlank()) {
            Text(
              text = subtitle,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }
      }
      if (canOpen) {
        Button(
          onClick = { openAction?.invoke() },
          modifier = Modifier.height(32.dp),
          contentPadding = PaddingValues(horizontal = 10.dp, vertical = 0.dp),
        ) {
          Text(if (waiting) "接管" else "打开", style = MaterialTheme.typography.labelMedium, maxLines = 1)
        }
      }
      if (canStop) {
        Surface(
          onClick = { onStopTask?.invoke() },
          shape = CircleShape,
          color = MaterialTheme.colorScheme.error.copy(alpha = 0.12f),
        ) {
          Text(
            text = "◉ 停止",
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.SemiBold,
            color = MaterialTheme.colorScheme.error,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
            maxLines = 1,
          )
        }
      }
    }
  }
}

private class PreviewPlayback {
  var port: WebMessagePort? = null
  var started = false
  var disposed = false
  fun dispatch(message: JSONObject) {
    if (!disposed) port?.postMessage(WebMessage(message.toString()))
  }
}

@Composable
private fun AndroidManagedBrowserPreview(
  access: BrowserPreviewAccess,
  gatewayId: String,
  selection: PreviewSelection,
  initialStatus: BrowserPreviewStatus?,
  onClose: () -> Unit,
) {
  val context = LocalContext.current
  val density = LocalDensity.current
  val clipboard = LocalClipboard.current
  val focusManager = LocalFocusManager.current
  val keyboardController = LocalSoftwareKeyboardController.current
  val scope = rememberCoroutineScope()

  val clientId = remember { UUID.randomUUID().toString() }
  val requestId = remember { UUID.randomUUID().toString() }
  val playback = remember { PreviewPlayback() }
  val seq = remember { AtomicInteger(0) }

  var expanded by remember { mutableStateOf(selection.startExpanded) }
  var corner by remember { mutableStateOf(Alignment.BottomEnd) }
  var status by remember { mutableStateOf(initialStatus) }
  var remoteFocus by remember { mutableStateOf(initialStatus?.focus) }
  var frame by remember { mutableStateOf<Bitmap?>(null) }
  var privacyPaused by remember { mutableStateOf(initialStatus?.privacyPaused == true) }
  var ended by remember { mutableStateOf(false) }
  var busy by remember { mutableStateOf(false) }

  // WebRTC + RTCDataChannel state
  var pendingTakeover by remember { mutableStateOf(selection.takeoverTarget) }
  var controlInterrupted by remember { mutableStateOf(false) }
  var foreground by remember { mutableStateOf(true) }
  var rtcAccepted by remember { mutableStateOf(false) }
  var rtcPlaying by remember { mutableStateOf(false) }
  var rtcQuality by remember { mutableStateOf("normal") }
  var rtcFallbackSnapshot by remember { mutableStateOf(initialStatus?.webrtcAvailable == false || !access.isRealtimeSignalingSupported()) }
  var dcOpen by remember { mutableStateOf(false) }
  var videoWidth by remember { mutableIntStateOf(0) }
  var videoHeight by remember { mutableIntStateOf(0) }

  // Takeover workbench interactive state
  var viewportBox by remember { mutableStateOf(IntSize.Zero) }
  var zoom by remember { mutableFloatStateOf(1f) }
  var panX by remember { mutableFloatStateOf(0f) }
  var panY by remember { mutableFloatStateOf(0f) }
  var dragMode by remember { mutableStateOf(false) }
  var reticlePos by remember { mutableStateOf<Offset?>(null) }
  var fingerPos by remember { mutableStateOf<Offset?>(null) }

  // Seamless hidden IME state
  val imeFocusRequester = remember { FocusRequester() }
  var imeVisible by remember { mutableStateOf(false) }
  var manualKeyboardOpen by remember { mutableStateOf(false) }
  var lastRemoteEditable by remember { mutableStateOf(false) }
  var imeValue by remember { mutableStateOf(TextFieldValue(IME_SENTINEL, TextRange(IME_SENTINEL.length))) }

  val ownControl = !controlInterrupted && status?.ownControl == true
  val controlEpoch = status?.controlEpoch ?: 0
  val isMobilePreset = status?.viewportPreset == "mobile"
  val currentInputMode = if (isMobilePreset) "touch" else "mouse"
  fun hasVisibleMedia(): Boolean = foreground && !privacyPaused && !ended && !playback.disposed &&
    (if (rtcFallbackSnapshot) frame != null else rtcPlaying && videoWidth > 0 && videoHeight > 0)
  val showRtcVideo = rtcPlaying && !rtcFallbackSnapshot && !privacyPaused && !ended && foreground
  val vaultLease = status?.takeIf { ownControl && hasVisibleMedia() }?.vaultLease(selection.conversationId, clientId)
  var vaultOpen by remember(vaultLease) { mutableStateOf(false) }
  var vaultNotice by remember(vaultLease) { mutableStateOf<Int?>(null) }
  var expiry by remember(vaultLease) { mutableStateOf<Long?>(null) }
  var seconds by remember(vaultLease) { mutableIntStateOf(0) }
  LaunchedEffect(expiry) {
    val end = expiry ?: return@LaunchedEffect
    do {
      seconds = ((end - SystemClock.elapsedRealtime() + 999) / 1000).coerceAtLeast(0).toInt()
      if (seconds > 0) delay(500)
    } while (seconds > 0)
  }
  val canTakeover = hasVisibleMedia() && !busy && !ownControl

  val effectiveWidth = videoWidth.takeIf { it > 0 && showRtcVideo }
    ?: frame?.width?.takeIf { it > 0 }
    ?: status?.viewportWidth?.takeIf { it > 0 }
    ?: if (isMobilePreset) 390 else 1280
  val effectiveHeight = videoHeight.takeIf { it > 0 && showRtcVideo }
    ?: frame?.height?.takeIf { it > 0 }
    ?: status?.viewportHeight?.takeIf { it > 0 }
    ?: if (isMobilePreset) 844 else 720
  val previewAspectRatio = responsivePreviewAspectRatio(
    effectiveWidth,
    effectiveHeight,
    status?.viewportPreset ?: "desktop",
  )

  fun sendPreviewSignal(type: String, payload: JSONObject = JSONObject()): Boolean =
    access.send(payload.put("requestId", requestId).put("type", type))

  fun sendDc(payload: JSONObject): Boolean {
    if (!dcOpen || playback.port == null || playback.disposed) return false
    playback.dispatch(JSONObject().put("type", "dc_send").put("payload", payload))
    return true
  }

  fun sendManagedEvent(event: JSONObject) {
    val currentEpoch = status?.controlEpoch ?: 0
    if (controlInterrupted || status?.ownControl != true || currentEpoch <= 0 || busy || !hasVisibleMedia()) return
    val nextSeq = seq.incrementAndGet()
    if (!rtcFallbackSnapshot && sendDc(
        JSONObject()
          .put("type", "input")
          .put("epoch", currentEpoch)
          .put("seq", nextSeq)
          .put("event", event),
      )) {
      return
    }
    scope.launch {
      try {
        access.managedInput(gatewayId, selection.conversationId, clientId, currentEpoch, nextSeq, event)
      } catch (_: Exception) {
        /* Status/heartbeat reconciles lost control leases. */
      }
    }
  }

  fun sendCommittedText(raw: String) {
    val cleaned = raw.replace(IME_SENTINEL, "")
    if (cleaned.isEmpty()) return
    val parts = cleaned.split('\n')
    parts.forEachIndexed { index, part ->
      if (part.isNotEmpty()) {
        BrowserManagedInputEvents.text(part)?.let(::sendManagedEvent)
      }
      if (index < parts.lastIndex) {
        sendManagedEvent(BrowserManagedInputEvents.key("Enter"))
      }
    }
  }

  fun showKeyboard(manual: Boolean) {
    imeVisible = true
    if (manual) manualKeyboardOpen = true
    runCatching { imeFocusRequester.requestFocus() }
    keyboardController?.show()
  }

  fun hideKeyboard() {
    imeVisible = false
    manualKeyboardOpen = false
    focusManager.clearFocus()
    keyboardController?.hide()
  }

  fun releaseControl(preferRest: Boolean = false) {
    controlInterrupted = true
    val currentEpoch = status?.controlEpoch
    if (status?.ownControl != true) return
    hideKeyboard()
    dragMode = false
    reticlePos = null
    fingerPos = null
    status = status?.copy(ownControl = false, status = if (status?.assistanceId != null) "needs_user" else "running")
    if (!preferRest && sendDc(JSONObject().put("type", "release").apply {
        if (currentEpoch != null && currentEpoch > 0) put("epoch", currentEpoch)
      })) {
      return
    }
    scope.launch {
      runCatching { access.managedRelease(gatewayId, selection.conversationId, clientId, currentEpoch) }
    }
  }

  fun startTakeover(target: BrowserPreviewStatus? = status) {
    if (busy || !hasVisibleMedia() || status?.ownControl == true) return
    if (target?.browserSessionId.isNullOrBlank() || target.browserSessionId != status?.browserSessionId) return
    controlInterrupted = false
    busy = true
    seq.set(0)
    if (sendDc(JSONObject().put("type", "takeover").apply {
        target.browserSessionId?.let { put("browserSessionId", it) }
        target.assistanceId?.let { put("assistanceId", it) }
      })) {
      scope.launch {
        delay(2500)
        if (busy && !controlInterrupted && hasVisibleMedia() && status?.ownControl != true) {
          try {
            val next = access.managedTakeover(gatewayId, selection.conversationId, clientId, target)
            status = next
            remoteFocus = next.focus
            privacyPaused = next.privacyPaused
            if (!hasVisibleMedia()) releaseControl(preferRest = true)
          } catch (_: Exception) {
            xopcShowToast(context, R.string.browser_vault_control_error)
          } finally {
            busy = false
          }
        }
      }
      return
    }
    scope.launch {
      try {
        val next = access.managedTakeover(gatewayId, selection.conversationId, clientId, target)
        status = next
        remoteFocus = next.focus
        privacyPaused = next.privacyPaused
        if (!hasVisibleMedia()) releaseControl(preferRest = true)
      } catch (_: Exception) {
        xopcShowToast(context, R.string.browser_vault_control_error)
      } finally {
        busy = false
      }
    }
  }

  fun completeHandback() {
    if (busy) return
    busy = true
    hideKeyboard()
    dragMode = false
    reticlePos = null
    fingerPos = null
    val target = status
    val epoch = target?.takeIf { it.ownControl }?.controlEpoch
    if (sendDc(JSONObject().put("type", "handback").apply {
        if (epoch != null && epoch > 0) put("epoch", epoch)
        target?.browserSessionId?.let { put("browserSessionId", it) }
        target?.assistanceId?.let { put("assistanceId", it) }
      })) {
      scope.launch {
        delay(2500)
        if (busy) {
          try {
            val next = access.managedHandback(gatewayId, selection.conversationId, clientId, epoch, target)
            if (next != null) status = next
          } catch (_: Exception) {
            xopcShowToast(context, R.string.browser_vault_control_error)
          } finally {
            busy = false
          }
        }
      }
      return
    }
    scope.launch {
      try {
        val next = access.managedHandback(gatewayId, selection.conversationId, clientId, epoch, target)
        status = next
      } catch (_: Exception) {
        xopcShowToast(context, R.string.browser_vault_control_error)
      } finally {
        busy = false
      }
    }
  }

  fun toggleViewportPreset() {
    if (busy) return
    val targetPreset = if (status?.viewportPreset == "mobile") "desktop" else "mobile"
    busy = true
    zoom = 1f
    panX = 0f
    panY = 0f
    val epoch = status?.controlEpoch
    if (sendDc(JSONObject().put("type", "viewport").put("preset", targetPreset))) {
      scope.launch {
        delay(2500)
        if (busy) {
          try {
            status = access.managedViewport(gatewayId, selection.conversationId, clientId, targetPreset, epoch)
          } catch (_: Exception) {
            /* Ignore transient viewport switch failures. */
          } finally {
            busy = false
          }
        }
      }
      return
    }
    scope.launch {
      try {
        status = access.managedViewport(gatewayId, selection.conversationId, clientId, targetPreset, epoch)
      } catch (_: Exception) {
        /* Ignore transient viewport switch failures. */
      } finally {
        busy = false
      }
    }
  }

  fun performStopTask() {
    if (busy) return
    val target = status?.takeIf { !it.browserSessionId.isNullOrBlank() } ?: return
    busy = true
    hideKeyboard()
    scope.launch {
      try {
        access.managedStopTask(gatewayId, selection.conversationId, clientId, target)
        ended = true
        onClose()
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Exception) {
        xopcShowToast(context, R.string.browser_preview_stop_failed)
      } finally {
        busy = false
      }
    }
  }

  // Enable FLAG_SECURE while in takeover mode; restore cleanly on exit/dispose.
  DisposableEffect(ownControl, context) {
    val window = context.findHostActivity()?.window
    if (!ownControl || window == null) return@DisposableEffect onDispose {}
    val hadSecure = (window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0
    if (!hadSecure) {
      window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
    onDispose {
      if (!hadSecure) {
        window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
      }
    }
  }

  // Reset zoom/pan when viewport preset changes or takeover exits.
  LaunchedEffect(status?.viewportPreset, ownControl) {
    zoom = 1f
    panX = 0f
    panY = 0f
    if (!ownControl) {
      dragMode = false
      reticlePos = null
      fingerPos = null
      imeVisible = false
      manualKeyboardOpen = false
      lastRemoteEditable = false
    }
  }

  // A banner tap is an intent, not a lease. Only transfer once the player
  // has a presented frame or the fallback has a decoded snapshot.
  LaunchedEffect(canTakeover, pendingTakeover) {
    val target = pendingTakeover ?: return@LaunchedEffect
    if (canTakeover) {
      pendingTakeover = null
      startTakeover(target)
    }
  }

  fun interruptMedia() {
    rtcPlaying = false
    frame = null
    pendingTakeover = null
    if (status?.ownControl != true) busy = false
    releaseControl(preferRest = true)
  }

  // An in-flight lease grant may arrive after the viewer was interrupted.
  LaunchedEffect(status?.ownControl, controlEpoch, controlInterrupted) {
    if (controlInterrupted && status?.ownControl == true) releaseControl(preferRest = true)
  }

  LaunchedEffect(privacyPaused, foreground, rtcAccepted) {
    if (privacyPaused || !foreground) interruptMedia()
    if (rtcAccepted) playback.dispatch(JSONObject().put("type", "privacy").put("active", privacyPaused || !foreground))
  }

  // Auto-open/close native IME when remote focus transitions into/out of editable fields.
  LaunchedEffect(ownControl, remoteFocus?.editable, remoteFocus?.inputType) {
    if (!ownControl || vaultOpen) return@LaunchedEffect
    val editable = remoteFocus?.editable == true
    if (editable && !lastRemoteEditable) {
      showKeyboard(manual = false)
    } else if (!editable && lastRemoteEditable && !manualKeyboardOpen) {
      hideKeyboard()
    }
    lastRemoteEditable = editable
  }

  LifecycleEventEffect(Lifecycle.Event.ON_START) { foreground = true }
  LifecycleEventEffect(Lifecycle.Event.ON_STOP) {
    foreground = false
    interruptMedia()
  }

  DisposableEffect(access, gatewayId, selection.conversationId, clientId, requestId) {
    onDispose {
      playback.disposed = true
      if (playback.started) sendPreviewSignal("close")
      playback.port?.close()
      playback.port = null
      val currentEpoch = status?.controlEpoch
      if (status?.ownControl == true) {
        scope.launch {
          runCatching { access.managedRelease(gatewayId, selection.conversationId, clientId, currentEpoch) }
        }
      }
    }
  }

  // Signaling messages for managed WebRTC session.
  LaunchedEffect(access, requestId) {
    access.messages.collect { message ->
      if (message.optString("requestId") != requestId) return@collect
      when (message.optString("type")) {
        "accepted" -> {
          rtcAccepted = true
          playback.dispatch(message)
        }
        "signal" -> playback.dispatch(message)
        "quality" -> {
          val next = message.optString("quality")
          if (next in setOf("normal", "low", "snapshot")) {
            rtcQuality = next
            if (next == "snapshot") rtcFallbackSnapshot = true
          }
        }
        "closed" -> {
          val reason = message.optString("reason", "ended")
          if (rtcPlaying || dcOpen) interruptMedia()
          rtcAccepted = false
          rtcPlaying = false
          dcOpen = false
          playback.dispatch(JSONObject().put("type", "stop"))
          if (reason == "ended" && status?.available == false) {
            ended = true
          } else {
            rtcFallbackSnapshot = true
          }
        }
      }
    }
  }

  // Renew WebRTC viewer lease every 3 seconds while accepted.
  LaunchedEffect(rtcAccepted, requestId) {
    if (!rtcAccepted) return@LaunchedEffect
    while (isActive) {
      delay(3000)
      sendPreviewSignal("renew")
    }
  }

  // React immediately to `browser.live.updated` realtime events when DataChannel isn't delivering status.
  LaunchedEffect(access, gatewayId, selection.conversationId, clientId) {
    access.liveUpdates.collect { payload ->
      if (payload.optString("conversationId") != selection.conversationId) return@collect
      val neutral = parseBrowserPreviewStatus(payload)
      if (!neutral.available || neutral.status == "ended") {
        status = neutral
        ended = true
        return@collect
      }
      if (!dcOpen) {
        val fresh = runCatching { access.status(gatewayId, selection.conversationId, clientId) }.getOrNull()
        if (fresh != null) {
          status = fresh
          remoteFocus = fresh.focus ?: remoteFocus
          privacyPaused = fresh.privacyPaused
          if (!fresh.webrtcAvailable) rtcFallbackSnapshot = true
          if (!fresh.available) ended = true
        }
      }
    }
  }

  // Fallback status reconciliation poll (slower when DataChannel is open).
  LaunchedEffect(access, gatewayId, selection.conversationId, clientId, dcOpen) {
    while (isActive && !ended) {
      val latest = try { access.status(gatewayId, selection.conversationId, clientId) }
      catch (cancelled: CancellationException) { throw cancelled }
      catch (_: Exception) { null }
      if (latest != null) {
        status = latest
        if (latest.focus != null) remoteFocus = latest.focus
        privacyPaused = latest.privacyPaused
        if (!latest.webrtcAvailable) rtcFallbackSnapshot = true
        if (!latest.available) ended = true
      }
      delay(if (dcOpen) 5000 else 2200)
    }
  }

  // Control lease heartbeat every 3s (over RTCDataChannel when open, else REST).
  LaunchedEffect(ownControl, controlEpoch, dcOpen) {
    if (!ownControl || controlEpoch <= 0) return@LaunchedEffect
    while (isActive) {
      delay(3000)
      if (sendDc(JSONObject().put("type", "heartbeat").put("epoch", controlEpoch))) {
        continue
      }
      try {
        val next = access.managedHeartbeat(gatewayId, selection.conversationId, clientId, controlEpoch)
        if (status?.ownControl != true || status?.controlEpoch != controlEpoch) break
        status = next
        remoteFocus = next.focus
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Exception) {
        status = status?.copy(ownControl = false)
        break
      }
    }
  }

  // Transparent JPEG /frame fallback ONLY when WebRTC is unavailable or degraded to snapshot.
  val needsFrameFallback = foreground && !ended && (rtcFallbackSnapshot || !rtcPlaying)
  LaunchedEffect(access, gatewayId, selection.conversationId, clientId, needsFrameFallback, rtcAccepted) {
    if (!needsFrameFallback) return@LaunchedEffect
    // Give WebRTC a brief startup grace window before polling JPEG frames if signaling is active.
    if (!rtcFallbackSnapshot && rtcAccepted) {
      delay(1200)
    }
    var after = 0L
    while (isActive && !ended && (rtcFallbackSnapshot || !rtcPlaying)) {
      val result = try { access.managedFrame(gatewayId, selection.conversationId, clientId, after) }
      catch (cancelled: CancellationException) { throw cancelled }
      catch (_: Exception) { delay(500); ManagedBrowserFrameResult.Empty }
      when (result) {
        is ManagedBrowserFrameResult.Frame -> {
          after = result.seq
          if (!isActive || !foreground || status?.privacyPaused == true) continue
          frame = result.bitmap
          privacyPaused = false
        }
        ManagedBrowserFrameResult.PrivacyPaused -> {
          frame = null
          privacyPaused = true
          delay(800)
        }
        ManagedBrowserFrameResult.Unavailable -> {
          frame = null
          ended = true
        }
        ManagedBrowserFrameResult.Empty -> Unit
      }
    }
  }

  // Movable media renderer keeps the single WebView + WebRTC peer + DataChannel alive across PiP <-> Takeover!
  val visibleVideo by rememberUpdatedState(showRtcVideo)
  val mediaRenderer = remember(selection.instanceId) {
    movableContentOf<Modifier> { rendererModifier ->
      Box(rendererModifier) {
        AndroidView(
          modifier = Modifier.fillMaxSize(),
          factory = { viewContext ->
            val base = "https://appassets.androidplatform.net"
            val page = "$base/assets/managed-browser-rtc.html"
            val script = "$base/assets/managed-browser-rtc.js"
            val assets = WebViewAssetLoader.Builder()
              .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(viewContext))
              .build()
            WebView(viewContext).apply {
              isClickable = false
              isFocusable = false
              isFocusableInTouchMode = false
              setOnTouchListener { _, _ -> false }
              settings.javaScriptEnabled = true
              settings.allowFileAccess = false
              settings.allowContentAccess = false
              settings.mediaPlaybackRequiresUserGesture = false
              webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = true
                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                  if (request.url.toString() in setOf(page, script)) assets.shouldInterceptRequest(request.url)
                  else WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(byteArrayOf()))

                override fun onPageFinished(view: WebView, url: String) {
                  if (url != page || playback.port != null || playback.disposed) return
                  val ports = view.createWebMessageChannel()
                  playback.port = ports[0]
                  ports[0].setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
                    override fun onMessage(port: WebMessagePort, message: WebMessage) {
                      if (playback.disposed) return
                      val data = message.data?.takeIf { it.length <= 65_536 } ?: return
                      val event = runCatching { JSONObject(data) }.getOrNull() ?: return
                      when (event.optString("type")) {
                        "ready" -> if (!playback.started) {
                          val started = sendPreviewSignal(
                            "view",
                            JSONObject()
                              .put("mode", "managed")
                              .put("conversationId", selection.conversationId)
                              .put("clientId", clientId),
                          )
                          playback.started = started
                          if (!started) rtcFallbackSnapshot = true
                        }
                        "signal" -> event.optJSONObject("signal")?.let {
                          sendPreviewSignal("signal", JSONObject().put("signal", it))
                        }
                        "media_state" -> when (event.optString("state")) {
                          "waiting", "snapshot" -> rtcPlaying = false
                          "stalled", "disconnected", "privacy" -> interruptMedia()
                        }
                        "playing" -> {
                          if (!foreground || privacyPaused || !rtcAccepted || videoWidth <= 0 || videoHeight <= 0) return
                          frame = null
                          rtcPlaying = true
                          if (rtcQuality != "snapshot") rtcFallbackSnapshot = false
                        }
                        "video_size" -> {
                          val w = event.optInt("width", 0)
                          val h = event.optInt("height", 0)
                          if (w > 0 && h > 0) {
                            videoWidth = w
                            videoHeight = h
                          }
                        }
                        "quality" -> {
                          val next = event.optString("quality").takeIf { it in setOf("normal", "low", "snapshot") } ?: return
                          rtcQuality = next
                          sendPreviewSignal("quality", JSONObject().put("quality", next))
                          if (next == "snapshot") {
                            rtcFallbackSnapshot = true
                          } else if (rtcPlaying) {
                            rtcFallbackSnapshot = false
                          }
                        }
                        "dc_open" -> dcOpen = true
                        "dc_close" -> {
                          dcOpen = false
                          pendingTakeover = null
                          if (status?.ownControl != true) busy = false
                          releaseControl(preferRest = true)
                        }
                        "dc_message" -> {
                          val dcPayload = event.optJSONObject("payload") ?: return
                          when (dcPayload.optString("type")) {
                            "status" -> {
                              dcPayload.optJSONObject("snapshot")?.let { snap ->
                                val parsed = parseBrowserPreviewStatus(snap)
                                status = parsed
                                privacyPaused = parsed.privacyPaused
                                if (parsed.focus != null) remoteFocus = parsed.focus
                                if (!parsed.available || parsed.status == "ended") ended = true
                              }
                              busy = false
                            }
                            "focus" -> {
                              remoteFocus = parseRemoteFocusInfo(dcPayload.optJSONObject("focus"))
                            }
                            "privacy_pause" -> {
                              val active = dcPayload.optBoolean("active")
                              privacyPaused = active
                              status = status?.copy(privacyPaused = active)
                            }
                            "ack" -> {
                              busy = false
                            }
                            "error" -> {
                              if (busy) xopcShowToast(context, R.string.browser_vault_control_error)
                              if (dcPayload.optString("code") == "BROWSER_CONTROL_LOST") {
                                status = status?.copy(ownControl = false)
                              }
                              busy = false
                            }
                          }
                        }
                      }
                    }
                  })
                  view.postWebMessage(WebMessage("xopc-browser-preview", arrayOf(ports[1])), Uri.parse(base))
                }
              }
              loadUrl(page)
            }
          },
          onRelease = { view ->
            view.stopLoading()
            view.destroy()
          },
        )
        if (!visibleVideo) {
          Box(Modifier.fillMaxSize().background(Color.Black))
          val currentFrame = frame
          if (currentFrame != null && !privacyPaused && !ended && foreground) {
            Image(currentFrame.asImageBitmap(), null, Modifier.fillMaxSize(), contentScale = ContentScale.Fit)
          } else if (!ended && !privacyPaused) {
            CircularProgressIndicator(Modifier.align(Alignment.Center))
          }
        }
      }
    }
  }

  val latestZoom by rememberUpdatedState(zoom)
  val latestPanX by rememberUpdatedState(panX)
  val latestPanY by rememberUpdatedState(panY)
  val latestDragMode by rememberUpdatedState(dragMode)
  val latestInputMode by rememberUpdatedState(currentInputMode)
  val latestEffectiveWidth by rememberUpdatedState(effectiveWidth)
  val latestEffectiveHeight by rememberUpdatedState(effectiveHeight)
  val latestViewportBox by rememberUpdatedState(viewportBox)
  val latestDcOpen by rememberUpdatedState(dcOpen)
  val reticleOffsetPx = with(density) { 48.dp.toPx() }

  if (ownControl) {
    var preloadedVaultLogins by remember(vaultLease) { mutableStateOf<List<BrowserVaultLogin>>(emptyList()) }
    var editingAddress by remember { mutableStateOf(false) }
    var addressDraft by remember { mutableStateOf("") }
    val addressFocusRequester = remember { FocusRequester() }
    var overflowMenuOpen by remember { mutableStateOf(false) }
    var copiedUrl by remember { mutableStateOf(false) }

    LaunchedEffect(editingAddress) {
      if (editingAddress) {
        runCatching { addressFocusRequester.requestFocus() }
        keyboardController?.show()
      }
    }

    LaunchedEffect(vaultLease) {
      val lease = vaultLease
      preloadedVaultLogins = if (lease != null) {
        runCatching { access.vaultLogins(gatewayId, lease) }.getOrDefault(emptyList())
      } else {
        emptyList()
      }
    }

    if (vaultOpen && vaultLease != null) {
      key(vaultLease) {
        BrowserVaultSheet(
          origin = vaultLease.origin,
          load = { access.vaultLogins(gatewayId, vaultLease) },
          fill = { id, otp -> access.vaultFill(gatewayId, vaultLease, id, otp) },
          save = { label, username, password, totpSecret, policy ->
            val saved = access.vaultSaveDuringTakeover(gatewayId, vaultLease, label, username, password, totpSecret, policy)
            preloadedVaultLogins = listOf(saved) + preloadedVaultLogins
            saved
          },
          onSuccess = { notice, end ->
            expiry = end
            seconds = end?.let { ((it - SystemClock.elapsedRealtime() + 999) / 1000).toInt() } ?: 0
            vaultNotice = notice
            vaultOpen = false
          },
          onClose = { vaultOpen = false },
        )
      }
    }
    val trustedUrl = remember(status?.url, selection.title) {
      extractTrustedHost(status?.url.orEmpty()).ifBlank { selection.title }
    }
    val tabs = status?.tabs.orEmpty()
    val imeKeyboardType = when (remoteFocus?.inputType) {
      "password" -> KeyboardType.Password
      "email" -> KeyboardType.Email
      "tel" -> KeyboardType.Phone
      "number" -> KeyboardType.Number
      "url" -> KeyboardType.Uri
      else -> KeyboardType.Text
    }
    val quickFillLabel = remember(vaultLease, preloadedVaultLogins, remoteFocus) {
      if (vaultLease == null || preloadedVaultLogins.isEmpty()) return@remember null
      val f = remoteFocus ?: return@remember null
      if (!f.editable) return@remember null
      if (f.autocomplete == "one-time-code") {
        return@remember if (preloadedVaultLogins.any { it.hasTotp }) "🔑 填入 2FA" else null
      }
      val isCred = f.inputType == "password" || f.inputType == "email" ||
        f.autocomplete in setOf("username", "current-password", "new-password", "email")
      if (!isCred) return@remember null
      if (preloadedVaultLogins.size == 1) "🔑 ${preloadedVaultLogins.first().hint}" else "🔑 凭据库 (${preloadedVaultLogins.size})"
    }

    fun triggerQuickVaultFill() {
      val lease = vaultLease ?: return
      val isOtp = remoteFocus?.autocomplete == "one-time-code"
      val candidates = if (isOtp) preloadedVaultLogins.filter { it.hasTotp } else preloadedVaultLogins
      if (candidates.size != 1) {
        hideKeyboard()
        vaultOpen = true
        return
      }
      val single = candidates.first()
      scope.launch {
        val auth = authenticateBrowserVaultBiometric(
          context = context,
          title = if (isOtp) "验证身份以填入 2FA 验证码" else "验证身份以填充账号密码",
          subtitle = "${single.label} · ${lease.origin}",
        )
        if (auth != BiometricGateResult.Authenticated) return@launch
        val start = SystemClock.elapsedRealtime()
        runCatching { access.vaultFill(gatewayId, lease, single.id, isOtp) }.onSuccess { result ->
          if (isOtp && result.code) {
            expiry = start + result.seconds * 1000L
            seconds = result.seconds
            vaultNotice = R.string.browser_vault_code
          } else if (result.password || result.user) {
            expiry = null
            vaultNotice = if (result.password) R.string.browser_vault_filled else R.string.browser_vault_user
          }
        }
      }
    }

    Surface(
      modifier = Modifier
        .fillMaxSize()
        .windowInsetsPadding(WindowInsets.safeDrawing)
        .imePadding()
        .testTag("managed-browser-takeover-workbench"),
      color = MaterialTheme.colorScheme.background,
    ) {
      Column(Modifier.fillMaxSize()) {
        // Hidden seamless native IME host (no blocking modal dialog).
        Box(Modifier.size(1.dp).alpha(0f)) {
          BasicTextField(
            value = imeValue,
            onValueChange = { updated ->
              if (updated.composition != null) {
                imeValue = updated
                return@BasicTextField
              }
              val text = updated.text
              if (text.length < IME_SENTINEL.length) {
                sendManagedEvent(BrowserManagedInputEvents.key("Backspace"))
                imeValue = TextFieldValue(IME_SENTINEL, TextRange(IME_SENTINEL.length))
              } else if (text != IME_SENTINEL) {
                sendCommittedText(text)
                imeValue = TextFieldValue(IME_SENTINEL, TextRange(IME_SENTINEL.length))
              } else {
                imeValue = TextFieldValue(IME_SENTINEL, TextRange(IME_SENTINEL.length))
              }
            },
            keyboardOptions = KeyboardOptions(
              keyboardType = imeKeyboardType,
              imeAction = ImeAction.Send,
              autoCorrectEnabled = remoteFocus?.inputType !in setOf("password", "email", "url", "number", "tel"),
            ),
            keyboardActions = KeyboardActions(
              onSend = { sendManagedEvent(BrowserManagedInputEvents.key("Enter")) },
              onDone = { sendManagedEvent(BrowserManagedInputEvents.key("Enter")) },
              onGo = { sendManagedEvent(BrowserManagedInputEvents.key("Enter")) },
            ),
            modifier = Modifier
              .fillMaxSize()
              .focusRequester(imeFocusRequester)
              .onPreviewKeyEvent { event ->
                if (event.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                when (event.key) {
                  Key.Backspace -> {
                    sendManagedEvent(BrowserManagedInputEvents.key("Backspace"))
                    true
                  }
                  Key.Enter, Key.NumPadEnter -> {
                    sendManagedEvent(BrowserManagedInputEvents.key("Enter"))
                    true
                  }
                  Key.Tab -> {
                    sendManagedEvent(BrowserManagedInputEvents.key("Tab"))
                    true
                  }
                  Key.Escape -> {
                    sendManagedEvent(BrowserManagedInputEvents.key("Escape"))
                    true
                  }
                  else -> false
                }
              }
              .testTag("managed-browser-ime-input"),
          )
        }

        // Muse Top Action Header: 2-line status + copy URL | direct red Stop | blue Hand back | Close ×
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface)
            .padding(horizontal = 10.dp, vertical = 6.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Column(
            modifier = Modifier
              .weight(1f)
              .clip(themedCorners(8))
              .clickable {
                val url = status?.url.orEmpty()
                if (url.isNotBlank()) {
                  scope.launch {
                    runCatching { clipboard.setClipEntry(androidx.compose.ui.platform.ClipEntry(ClipData.newPlainText("url", url))) }
                    copiedUrl = true
                    delay(1500)
                    copiedUrl = false
                  }
                }
              },
            verticalArrangement = Arrangement.spacedBy(1.dp),
          ) {
            Text(
              text = "已接管浏览器",
              style = MaterialTheme.typography.titleSmall,
              fontWeight = FontWeight.SemiBold,
              color = MaterialTheme.colorScheme.onSurface,
              maxLines = 1,
            )
            Text(
              text = if (copiedUrl) "已复制链接" else "你正在控制 · $trustedUrl",
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
          Surface(
            onClick = { if (!busy) performStopTask() },
            shape = CircleShape,
            color = MaterialTheme.colorScheme.error.copy(alpha = 0.12f),
          ) {
            Text(
              text = "◉ 停止",
              style = MaterialTheme.typography.labelMedium,
              fontWeight = FontWeight.SemiBold,
              color = MaterialTheme.colorScheme.error,
              modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
            )
          }
          Button(
            onClick = { completeHandback() },
            enabled = !busy,
            modifier = Modifier.height(34.dp).testTag("managed-browser-handback"),
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
          ) {
            Text("交还控制权", style = MaterialTheme.typography.labelMedium, maxLines = 1)
          }
          IconButton(
            onClick = { releaseControl() },
            modifier = Modifier.size(32.dp),
          ) {
            Text("✕", style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
          }
        }

        // Compact Multi-Tab Strip
        if (tabs.isNotEmpty()) {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .background(MaterialTheme.colorScheme.surfaceContainerLow)
              .horizontalScroll(rememberScrollState())
              .padding(horizontal = 8.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            tabs.forEach { tab ->
              Surface(
                onClick = { sendManagedEvent(BrowserManagedInputEvents.tab("activate", tab.id)) },
                shape = CircleShape,
                color = if (tab.active) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainer,
              ) {
                Row(
                  modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                  Text(
                    text = tab.displayLabel,
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = if (tab.active) FontWeight.SemiBold else FontWeight.Normal,
                    color = if (tab.active) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                  )
                  if (tabs.size > 1) {
                    Text(
                      text = "×",
                      style = MaterialTheme.typography.labelSmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                      modifier = Modifier.clickable {
                        sendManagedEvent(BrowserManagedInputEvents.tab("close", tab.id))
                      },
                    )
                  }
                }
              }
            }
          }
        }

        // Address Bar Row: Back, Reload, Editable URL, Vault Badge, Overflow ⋯ Menu
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface)
            .padding(horizontal = 6.dp, vertical = 4.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          IconButton(
            onClick = { sendManagedEvent(BrowserManagedInputEvents.navigate("back")) },
            modifier = Modifier.size(34.dp),
          ) {
            Icon(
              painter = painterResource(R.drawable.action_back),
              contentDescription = stringResource(R.string.browser_preview_back),
              modifier = Modifier.size(18.dp),
            )
          }
          IconButton(
            onClick = { sendManagedEvent(BrowserManagedInputEvents.navigate("reload")) },
            modifier = Modifier.size(34.dp),
          ) {
            Icon(
              painter = painterResource(R.drawable.action_refresh),
              contentDescription = stringResource(R.string.browser_preview_reload),
              modifier = Modifier.size(18.dp),
            )
          }
          Surface(
            shape = CircleShape,
            color = MaterialTheme.colorScheme.surfaceContainer,
            modifier = Modifier
              .weight(1f)
              .clickable {
                if (!editingAddress) {
                  addressDraft = status?.url.orEmpty()
                  editingAddress = true
                }
              },
          ) {
            if (editingAddress) {
              Row(
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
              ) {
                BasicTextField(
                  value = addressDraft,
                  onValueChange = { addressDraft = it },
                  singleLine = true,
                  textStyle = MaterialTheme.typography.labelMedium.copy(color = MaterialTheme.colorScheme.onSurface),
                  keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go),
                  keyboardActions = KeyboardActions(
                    onGo = {
                      val trimmed = addressDraft.trim()
                      if (trimmed.isNotEmpty()) {
                        val url = if (trimmed.contains("://")) trimmed else "https://$trimmed"
                        sendManagedEvent(BrowserManagedInputEvents.navigateGoto(url))
                      }
                      editingAddress = false
                    },
                  ),
                  modifier = Modifier.weight(1f).focusRequester(addressFocusRequester),
                )
                Text(
                  text = "✕",
                  style = MaterialTheme.typography.labelMedium,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  modifier = Modifier.clickable { editingAddress = false },
                )
              }
            } else {
              Row(
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
              ) {
                Text(
                  text = trustedUrl,
                  modifier = Modifier.weight(1f),
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                  style = MaterialTheme.typography.labelMedium,
                  color = MaterialTheme.colorScheme.onSurface,
                )
                if (zoom > 1.02f) {
                  Surface(
                    shape = CircleShape,
                    color = MaterialTheme.colorScheme.primaryContainer,
                    modifier = Modifier.clickable {
                      zoom = 1f
                      panX = 0f
                      panY = 0f
                    },
                  ) {
                    Text(
                      text = String.format(Locale.US, "%.1fx", zoom),
                      style = MaterialTheme.typography.labelSmall,
                      color = MaterialTheme.colorScheme.primary,
                      modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                    )
                  }
                }
              }
            }
          }
          if (vaultLease != null) {
            Surface(
              onClick = { hideKeyboard(); vaultOpen = true },
              shape = CircleShape,
              color = if (preloadedVaultLogins.isNotEmpty()) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceContainerHigh,
              modifier = Modifier.testTag("browser-vault"),
            ) {
              Text(
                text = if (preloadedVaultLogins.isNotEmpty()) "🔑 ${preloadedVaultLogins.size}" else "🔑",
                style = MaterialTheme.typography.labelMedium,
                color = if (preloadedVaultLogins.isNotEmpty()) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
              )
            }
          }
          Box {
            IconButton(
              onClick = { overflowMenuOpen = true },
              modifier = Modifier.size(34.dp),
            ) {
              Text("⋯", style = MaterialTheme.typography.titleMedium)
            }
            DropdownMenu(expanded = overflowMenuOpen, onDismissRequest = { overflowMenuOpen = false }) {
              DropdownMenuItem(
                text = {
                  Text(if (isMobilePreset) "切换为桌面视图" else "切换为移动视图")
                },
                onClick = {
                  overflowMenuOpen = false
                  toggleViewportPreset()
                },
              )
              DropdownMenuItem(
                text = { Text(if (imeVisible) "收起键盘" else "呼出键盘") },
                onClick = {
                  overflowMenuOpen = false
                  if (imeVisible) hideKeyboard() else showKeyboard(manual = true)
                },
              )
              DropdownMenuItem(
                text = { Text(if (dragMode) "关闭滑块拖拽模式" else "开启滑块拖拽模式") },
                onClick = {
                  overflowMenuOpen = false
                  dragMode = !dragMode
                  if (!dragMode) {
                    reticlePos = null
                    fingerPos = null
                  }
                },
              )
              if (zoom > 1.02f) {
                DropdownMenuItem(
                  text = { Text("重置缩放") },
                  onClick = {
                    overflowMenuOpen = false
                    zoom = 1f
                    panX = 0f
                    panY = 0f
                  },
                )
              }
            }
          }
        }

        // Drag slider mode hint strip.
        if (dragMode) {
          Surface(
            color = MaterialTheme.colorScheme.primaryContainer,
            modifier = Modifier.fillMaxWidth(),
          ) {
            Text(
              text = stringResource(R.string.browser_preview_drag_mode_hint),
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.primary,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
            )
          }
        }

        // Interactive Viewport Layer with Pinch-to-Zoom (1x-4x), Pan, Click/Wheel, and Drag/Slider Reticle.
        Box(
          modifier = Modifier
            .weight(1f)
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surfaceContainerLowest)
            .clipToBounds()
            .onSizeChanged { viewportBox = it }
            .pointerInput(controlEpoch) {
              val touchSlop = viewConfiguration.touchSlop
              awaitEachGesture {
                val firstDown = awaitFirstDown(requireUnconsumed = false)
                val downPos = firstDown.position
                var lastSinglePos = downPos
                var movedPastSlop = false
                var isPinching = false
                var remoteDragActive = false
                var lastMoveSentAt = 0L

                fun mapPoint(screenPos: Offset, clamp: Boolean = false): Pair<Double, Double>? =
                  normalizedImagePoint(
                    boxSize = latestViewportBox,
                    contentWidth = latestEffectiveWidth,
                    contentHeight = latestEffectiveHeight,
                    x = screenPos.x,
                    y = screenPos.y,
                    scale = latestZoom,
                    panX = latestPanX,
                    panY = latestPanY,
                    clampToBounds = clamp,
                  )

                fun reticleTarget(finger: Offset): Offset =
                  Offset(finger.x, (finger.y - reticleOffsetPx).coerceAtLeast(0f))

                try {
                  while (true) {
                    val event = awaitPointerEvent()
                    val pressed = event.changes.filter { it.pressed }
                    if (pressed.isEmpty()) break

                    if (pressed.size >= 2) {
                      isPinching = true
                      if (remoteDragActive) {
                        val cancelTarget = reticleTarget(lastSinglePos)
                        mapPoint(cancelTarget, clamp = true)?.let { pt ->
                          sendManagedEvent(
                            BrowserManagedInputEvents.pointer("cancel", pt.first, pt.second, inputMode = latestInputMode),
                          )
                        }
                        remoteDragActive = false
                        reticlePos = null
                        fingerPos = null
                      }
                      val zoomChange = event.calculateZoom()
                      val panChange = event.calculatePan()
                      val centroid = event.calculateCentroid(useCurrent = true)
                      val prevZoom = latestZoom
                      val nextZoom = (prevZoom * zoomChange).coerceIn(MIN_VIEWPORT_ZOOM, MAX_VIEWPORT_ZOOM)
                      val scaleRatio = if (prevZoom > 0f) nextZoom / prevZoom else 1f
                      val centerX = latestViewportBox.width / 2f
                      val centerY = latestViewportBox.height / 2f
                      val rawPanX = (latestPanX - (centroid.x - centerX)) * scaleRatio + (centroid.x - centerX) + panChange.x
                      val rawPanY = (latestPanY - (centroid.y - centerY)) * scaleRatio + (centroid.y - centerY) + panChange.y
                      val (clampedX, clampedY) = clampViewportPan(latestViewportBox, nextZoom, rawPanX, rawPanY)
                      zoom = nextZoom
                      panX = clampedX
                      panY = clampedY
                      event.changes.forEach { it.consume() }
                    } else if (!isPinching) {
                      val change = pressed.first()
                      val delta = change.positionChange()
                      lastSinglePos = change.position
                      val dist = hypot(change.position.x - downPos.x, change.position.y - downPos.y)
                      if (latestDragMode) {
                        if (!remoteDragActive && dist >= touchSlop * 0.35f) {
                          remoteDragActive = true
                          movedPastSlop = true
                          val startTarget = reticleTarget(downPos)
                          reticlePos = startTarget
                          fingerPos = downPos
                          mapPoint(startTarget, clamp = true)?.let { pt ->
                            sendManagedEvent(
                              BrowserManagedInputEvents.pointer("down", pt.first, pt.second, inputMode = latestInputMode),
                            )
                          }
                        }
                        if (remoteDragActive && (delta.x != 0f || delta.y != 0f)) {
                          val moveTarget = reticleTarget(change.position)
                          reticlePos = moveTarget
                          fingerPos = change.position
                          val now = SystemClock.elapsedRealtime()
                          val minInterval = if (latestDcOpen) 16L else 28L
                          if (now - lastMoveSentAt >= minInterval) {
                            lastMoveSentAt = now
                            mapPoint(moveTarget, clamp = true)?.let { pt ->
                              sendManagedEvent(
                                BrowserManagedInputEvents.pointer("move", pt.first, pt.second, inputMode = latestInputMode),
                              )
                            }
                          }
                          change.consume()
                        }
                      } else {
                        if (!movedPastSlop && dist >= touchSlop) {
                          movedPastSlop = true
                        }
                        if (movedPastSlop && (delta.x != 0f || delta.y != 0f)) {
                          if (latestZoom > 1.02f) {
                            val (clampedX, clampedY) = clampViewportPan(
                              latestViewportBox,
                              latestZoom,
                              latestPanX + delta.x,
                              latestPanY + delta.y,
                            )
                            val residualX = (latestPanX + delta.x) - clampedX
                            val residualY = (latestPanY + delta.y) - clampedY
                            panX = clampedX
                            panY = clampedY
                            if (abs(residualX) > 0.5f || abs(residualY) > 0.5f) {
                              mapPoint(change.position, clamp = true)?.let { pt ->
                                sendManagedEvent(
                                  BrowserManagedInputEvents.wheel(pt.first, pt.second, -residualX * 2.0, -residualY * 2.0),
                                )
                              }
                            }
                          } else {
                            mapPoint(change.position, clamp = true)?.let { pt ->
                              sendManagedEvent(
                                BrowserManagedInputEvents.wheel(pt.first, pt.second, -delta.x * 2.0, -delta.y * 2.0),
                              )
                            }
                          }
                          change.consume()
                        }
                      }
                    }
                  }

                  if (remoteDragActive) {
                    val endTarget = reticleTarget(lastSinglePos)
                    mapPoint(endTarget, clamp = true)?.let { pt ->
                      sendManagedEvent(
                        BrowserManagedInputEvents.pointer("up", pt.first, pt.second, inputMode = latestInputMode),
                      )
                    }
                    reticlePos = null
                    fingerPos = null
                  } else if (!isPinching && !movedPastSlop) {
                    val tapTarget = if (latestDragMode) reticleTarget(downPos) else downPos
                    mapPoint(tapTarget, clamp = false)?.let { pt ->
                      sendManagedEvent(
                        BrowserManagedInputEvents.pointer("click", pt.first, pt.second, inputMode = latestInputMode),
                      )
                    }
                  }
                } catch (cancelled: CancellationException) {
                  if (remoteDragActive) {
                    val cancelTarget = reticleTarget(lastSinglePos)
                    mapPoint(cancelTarget, clamp = true)?.let { pt ->
                      sendManagedEvent(
                        BrowserManagedInputEvents.pointer("cancel", pt.first, pt.second, inputMode = latestInputMode),
                      )
                    }
                    reticlePos = null
                    fingerPos = null
                  }
                  throw cancelled
                }
              }
            },
        ) {
          mediaRenderer(
            Modifier
              .fillMaxSize()
              .graphicsLayer {
                scaleX = zoom
                scaleY = zoom
                translationX = panX
                translationY = panY
              },
          )

          // Visual offset reticle cursor for slider CAPTCHA dragging.
          val activeReticle = reticlePos
          val activeFinger = fingerPos
          if (dragMode && activeReticle != null) {
            val primaryColor = MaterialTheme.colorScheme.primary
            val onPrimaryColor = MaterialTheme.colorScheme.onPrimary
            Canvas(Modifier.fillMaxSize()) {
              if (activeFinger != null) {
                drawLine(
                  color = primaryColor.copy(alpha = 0.45f),
                  start = activeFinger,
                  end = activeReticle,
                  strokeWidth = 2.dp.toPx(),
                )
              }
              val outerR = 16.dp.toPx()
              val innerR = 4.dp.toPx()
              drawCircle(
                color = primaryColor.copy(alpha = 0.18f),
                radius = outerR,
                center = activeReticle,
              )
              drawCircle(
                color = primaryColor,
                radius = outerR,
                center = activeReticle,
                style = Stroke(width = 2.dp.toPx()),
              )
              val cross = 9.dp.toPx()
              drawLine(
                color = primaryColor,
                start = Offset(activeReticle.x - cross, activeReticle.y),
                end = Offset(activeReticle.x + cross, activeReticle.y),
                strokeWidth = 1.5.dp.toPx(),
              )
              drawLine(
                color = primaryColor,
                start = Offset(activeReticle.x, activeReticle.y - cross),
                end = Offset(activeReticle.x, activeReticle.y + cross),
                strokeWidth = 1.5.dp.toPx(),
              )
              drawCircle(
                color = onPrimaryColor,
                radius = innerR,
                center = activeReticle,
              )
            }
          }
        }

        // Compact IME Accessory Bar with 1-Tap Vault Quick-Fill pill
        if (imeVisible || remoteFocus?.editable == true) {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .background(MaterialTheme.colorScheme.surfaceContainer)
              .horizontalScroll(rememberScrollState())
              .padding(horizontal = 8.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            quickFillLabel?.let { label ->
              Surface(
                onClick = { triggerQuickVaultFill() },
                shape = CircleShape,
                color = MaterialTheme.colorScheme.primary,
              ) {
                Text(
                  text = label,
                  style = MaterialTheme.typography.labelMedium,
                  fontWeight = FontWeight.SemiBold,
                  color = MaterialTheme.colorScheme.onPrimary,
                  modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                )
              }
            }
            AccessoryKeyChip(stringResource(R.string.browser_preview_key_tab)) {
              sendManagedEvent(BrowserManagedInputEvents.key("Tab"))
            }
            AccessoryKeyChip(stringResource(R.string.browser_preview_key_backspace)) {
              sendManagedEvent(BrowserManagedInputEvents.key("Backspace"))
            }
            AccessoryKeyChip(stringResource(R.string.browser_preview_enter_key)) {
              sendManagedEvent(BrowserManagedInputEvents.key("Enter"))
            }
            AccessoryKeyChip(stringResource(R.string.browser_preview_key_paste)) {
              scope.launch {
                val clipData = runCatching { clipboard.getClipEntry()?.clipData }.getOrNull()
                val clip = if (clipData != null && clipData.itemCount > 0) {
                  clipData.getItemAt(0).coerceToText(context)?.toString().orEmpty()
                } else ""
                if (clip.isNotEmpty()) sendCommittedText(clip)
              }
            }
            Spacer(Modifier.width(4.dp))
            AccessoryKeyChip(stringResource(R.string.browser_preview_key_hide)) {
              hideKeyboard()
            }
          }
        }

        // Compact Vault status notice (no bloated 2-row bottom toolbar)
        vaultNotice?.let { message ->
          Surface(color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = Modifier.fillMaxWidth()) {
            Text(
              when {
                expiry == null -> stringResource(message)
                seconds > 0 -> stringResource(message, seconds)
                else -> stringResource(R.string.browser_vault_expired)
              },
              style = MaterialTheme.typography.bodySmall,
              modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
            )
          }
        }
      }
    }
    return
  }

  val windowState = when {
    ended -> "ended"
    privacyPaused -> "privacy_paused"
    status?.status == "needs_user" -> "needs_user"
    showRtcVideo -> "playing"
    frame != null -> if (rtcFallbackSnapshot) "snapshot" else "playing"
    else -> "connecting"
  }
  BrowserPreviewWindow(
    title = selection.title,
    source = status?.reason ?: extractTrustedHost(status?.url.orEmpty()),
    state = windowState,
    quality = rtcQuality,
    expanded = expanded,
    corner = corner,
    onToggle = { expanded = !expanded },
    onMove = { corner = it },
    onClose = onClose,
    primaryActionLabel = if (!ended && !privacyPaused) stringResource(R.string.browser_preview_takeover) else null,
    onPrimaryAction = if (canTakeover) ({ startTakeover() }) else null,
    aspectRatio = previewAspectRatio,
  ) {
    mediaRenderer(Modifier.fillMaxSize())
  }
}

@Composable
private fun AccessoryKeyChip(label: String, onClick: () -> Unit) {
  Surface(
    onClick = onClick,
    shape = themedCorners(8),
    color = MaterialTheme.colorScheme.surfaceContainerHigh,
  ) {
    Text(
      text = label,
      style = MaterialTheme.typography.labelMedium,
      color = MaterialTheme.colorScheme.onSurface,
      modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
    )
  }
}

@Composable
private fun AndroidBrowserPreview(
  access: BrowserPreviewAccess,
  gatewayId: String,
  selection: PreviewSelection,
  onRetry: () -> Unit,
  onClose: () -> Unit,
) {
  val requestId = remember { UUID.randomUUID().toString() }
  val playback = remember { PreviewPlayback() }
  var expanded by remember { mutableStateOf(selection.startExpanded) }
  var corner by remember { mutableStateOf(Alignment.BottomEnd) }
  var accepted by remember { mutableStateOf(false) }
  var state by remember { mutableStateOf("connecting") }
  var quality by remember { mutableStateOf("normal") }
  var source by remember { mutableStateOf("") }
  var snapshotToken by remember { mutableStateOf<String?>(null) }
  var snapshot by remember { mutableStateOf<Bitmap?>(null) }
  var deadline by remember { mutableStateOf(SystemClock.elapsedRealtime() + 12_000) }

  fun send(type: String, payload: JSONObject = JSONObject()): Boolean =
    access.send(payload.put("requestId", requestId).put("type", type))

  fun clear(reason: String = "ended") {
    accepted = false
    state = if (reason in TERMINAL_STATES) reason else "ended"
    snapshotToken = null
    snapshot = null
    playback.dispatch(JSONObject().put("type", "stop"))
  }

  DisposableEffect(access, requestId) {
    onDispose {
      playback.disposed = true
      if (playback.started) send("close")
      playback.port?.close()
      playback.port = null
    }
  }
  LaunchedEffect(access, requestId) {
    access.messages.collect { message ->
      if (message.optString("requestId") != requestId || state in TERMINAL_STATES) return@collect
      when (message.optString("type")) {
        "waiting" -> {
          source = message.optString("origin")
          deadline = SystemClock.elapsedRealtime() + 60_000
          state = "waiting"
        }
        "accepted" -> {
          accepted = true
          state = "connecting"
          deadline = SystemClock.elapsedRealtime() + 10_000
          playback.dispatch(message)
        }
        "lease" -> deadline = SystemClock.elapsedRealtime() + 10_000
        "signal" -> playback.dispatch(message)
        "quality" -> if (quality == "snapshot" && message.optString("quality") == "snapshot") {
          snapshotToken = message.optString("snapshotToken").takeIf(String::isNotBlank)
        }
        "closed" -> clear(message.optString("reason", "ended"))
      }
    }
  }
  LaunchedEffect(deadline) {
    delay((deadline - SystemClock.elapsedRealtime()).coerceAtLeast(0))
    if (state !in TERMINAL_STATES) { send("close"); clear("expired") }
  }
  LaunchedEffect(accepted) {
    if (!accepted) return@LaunchedEffect
    while (isActive) { delay(3000); send("renew") }
  }
  LaunchedEffect(snapshotToken) {
    val token = snapshotToken ?: return@LaunchedEffect
    var after = 0L
    var lastFrame = if (snapshot != null) SystemClock.elapsedRealtime() else 0L
    while (isActive) {
      val result = try { access.snapshot(gatewayId, requestId, token, after) }
      catch (cancelled: CancellationException) { throw cancelled }
      catch (error: GatewayHttpException) {
        if (error.status == 403 || error.status == 404) { clear("ended"); return@LaunchedEffect }
        null
      } catch (_: Exception) { null }
      if (result != null) {
        after = result.first
        snapshot = result.second
        lastFrame = SystemClock.elapsedRealtime()
      } else if (lastFrame > 0L && SystemClock.elapsedRealtime() - lastFrame > 2000) snapshot = null
      delay(600)
    }
  }

  BrowserPreviewWindow(selection.title, source, state, quality, expanded, corner, onToggle = { expanded = !expanded },
    onMove = { corner = it }, onRetry = if (state in TERMINAL_STATES) onRetry else null, onClose = onClose) {
    AndroidView(
      modifier = Modifier.fillMaxSize().alpha(if (state == "playing") 1f else 0f),
      factory = { context ->
        val base = "https://appassets.androidplatform.net"
        val page = "$base/assets/browser-preview.html"
        val script = "$base/assets/browser-preview.js"
        val assets = WebViewAssetLoader.Builder().addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(context)).build()
        WebView(context).apply {
          settings.javaScriptEnabled = true
          settings.allowFileAccess = false
          settings.allowContentAccess = false
          settings.mediaPlaybackRequiresUserGesture = false
          webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = true
            override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
              if (request.url.toString() in setOf(page, script)) assets.shouldInterceptRequest(request.url)
              else WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", emptyMap(), ByteArrayInputStream(byteArrayOf()))

            override fun onPageFinished(view: WebView, url: String) {
              if (url != page || playback.port != null) return
              val ports = view.createWebMessageChannel()
              playback.port = ports[0]
              ports[0].setWebMessageCallback(object : WebMessagePort.WebMessageCallback() {
                override fun onMessage(port: WebMessagePort, message: WebMessage) {
                  val data = message.data?.takeIf { it.length <= 65_536 } ?: return
                  val event = runCatching { JSONObject(data) }.getOrNull() ?: return
                  if (state in TERMINAL_STATES) return
                  when (event.optString("type")) {
                    "ready" -> if (!playback.started) {
                      playback.started = send("view", JSONObject().put("conversationId", selection.conversationId))
                      if (!playback.started) clear("unavailable")
                    }
                    "signal" -> event.optJSONObject("signal")?.let { send("signal", JSONObject().put("signal", it)) }
                    "playing" -> {
                      snapshotToken = null
                      snapshot = null
                      state = "playing"
                    }
                    "quality" -> {
                      val next = event.optString("quality").takeIf { it in setOf("normal", "low", "snapshot") } ?: return
                      if (!send("quality", JSONObject().put("quality", next))) { clear("unavailable"); return }
                      quality = next
                      if (next == "snapshot") state = "snapshot"
                      else snapshotToken = null
                    }
                  }
                }
              })
              view.postWebMessage(WebMessage("xopc-browser-preview", arrayOf(ports[1])), Uri.parse(base))
            }
          }
          loadUrl(page)
        }
      },
      onRelease = { view -> view.stopLoading(); view.destroy() },
    )
    if (state == "snapshot") snapshot?.let { Image(it.asImageBitmap(), null, Modifier.fillMaxSize()) }
    if (state == "connecting" || (state == "snapshot" && snapshot == null)) {
      CircularProgressIndicator(Modifier.align(Alignment.Center))
    }
  }
}

@Composable
internal fun BrowserPreviewWindow(
  title: String,
  source: String,
  state: String,
  quality: String,
  expanded: Boolean,
  corner: Alignment,
  onToggle: () -> Unit,
  onMove: (Alignment) -> Unit,
  onClose: () -> Unit,
  onRetry: (() -> Unit)? = null,
  primaryActionLabel: String? = null,
  onPrimaryAction: (() -> Unit)? = null,
  aspectRatio: Float = DESKTOP_ASPECT_RATIO,
  content: @Composable BoxScope.() -> Unit,
) {
  val safeRatio = aspectRatio.coerceIn(0.42f, 2.2f)
  val isPortrait = safeRatio < 1f
  var dragX by remember(expanded, corner) { mutableFloatStateOf(0f) }
  var dragY by remember(expanded, corner) { mutableFloatStateOf(0f) }

  Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing).imePadding().padding(12.dp)) {
    Card(
      Modifier
        .align(if (expanded) Alignment.Center else corner)
        .then(
          when {
            expanded && isPortrait -> Modifier.widthIn(max = 360.dp).fillMaxWidth(0.86f)
            expanded -> Modifier.widthIn(max = 560.dp).fillMaxWidth()
            isPortrait -> Modifier.widthIn(max = 156.dp).fillMaxWidth(0.38f)
            else -> Modifier.fillMaxWidth(0.49f)
          },
        )
        .graphicsLayer {
          translationX = if (expanded) 0f else dragX
          translationY = if (expanded) 0f else dragY
        }
        .pointerInput(expanded, corner) {
          if (!expanded) {
            detectDragGestures(
              onDragStart = { dragX = 0f; dragY = 0f },
              onDragCancel = { dragX = 0f; dragY = 0f },
              onDragEnd = {
                val threshold = 24.dp.toPx()
                val atEnd = if (abs(dragX) > threshold) dragX > 0 else corner in setOf(Alignment.TopEnd, Alignment.BottomEnd)
                val atBottom = if (abs(dragY) > threshold) dragY > 0 else corner in setOf(Alignment.BottomStart, Alignment.BottomEnd)
                dragX = 0f
                dragY = 0f
                onMove(
                  if (atBottom) if (atEnd) Alignment.BottomEnd else Alignment.BottomStart
                  else if (atEnd) Alignment.TopEnd else Alignment.TopStart,
                )
              },
            ) { change, delta -> change.consume(); dragX += delta.x; dragY += delta.y }
          }
        },
    ) {
      Column {
        Text(
          title,
          Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp),
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          style = MaterialTheme.typography.labelLarge,
        )
        Box(
          modifier = Modifier
            .fillMaxWidth()
            .then(
              if (isPortrait) {
                Modifier.heightIn(max = if (expanded) 440.dp else 240.dp)
              } else {
                Modifier
              },
            )
            .background(MaterialTheme.colorScheme.surfaceContainerLowest),
          contentAlignment = Alignment.Center,
        ) {
          Box(
            modifier = if (isPortrait) {
              Modifier
                .heightIn(max = if (expanded) 440.dp else 240.dp)
                .aspectRatio(safeRatio, matchHeightConstraintsFirst = true)
            } else {
              Modifier.fillMaxWidth().aspectRatio(safeRatio)
            },
            content = content,
          )
        }
        val text = when (state) {
          "waiting" -> R.string.browser_preview_waiting
          "snapshot" -> R.string.browser_preview_snapshot
          "needs_user" -> R.string.browser_preview_needs_user
          "privacy_paused" -> R.string.browser_preview_privacy_paused
          "ended" -> R.string.browser_preview_ended
          "expired" -> R.string.browser_preview_expired
          "busy" -> R.string.browser_preview_busy
          "unavailable" -> R.string.browser_preview_unavailable
          "playing" -> if (quality == "low") R.string.browser_preview_low else R.string.browser_preview_live
          else -> R.string.browser_preview_connecting
        }
        Text(stringResource(text), Modifier.padding(horizontal = 10.dp, vertical = 5.dp), style = MaterialTheme.typography.bodySmall)
        if (expanded && source.isNotBlank()) {
          Text(
            source,
            Modifier.padding(horizontal = 10.dp),
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.labelSmall,
          )
        }
        Row(
          Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
          horizontalArrangement = Arrangement.End,
        ) {
          if (primaryActionLabel != null && onPrimaryAction != null) {
            TextButton(onClick = onPrimaryAction) { Text(primaryActionLabel) }
          }
          if (onRetry != null) {
            TextButton(onClick = onRetry) { Text(stringResource(R.string.browser_preview_retry)) }
          }
          TextButton(onClick = onToggle) {
            Text(stringResource(if (expanded) R.string.browser_preview_shrink else R.string.browser_preview_expand))
          }
          TextButton(onClick = onClose) { Text(stringResource(R.string.browser_preview_close)) }
        }
      }
    }
  }
}
