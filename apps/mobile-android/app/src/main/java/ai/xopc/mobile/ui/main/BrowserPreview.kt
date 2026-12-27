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
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebMessage
import android.webkit.WebMessagePort
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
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
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.material3.OutlinedTextField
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
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.window.DialogWindowProvider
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
internal val LocalBrowserPreviewHandback = staticCompositionLocalOf<(() -> Unit)?> { null }
internal val LocalBrowserPreviewStopTask = staticCompositionLocalOf<(() -> Unit)?> { null }
internal val LocalBrowserPreviewRefresh = staticCompositionLocalOf<(String) -> Unit> { {} }
internal val LocalBrowserPreviewPushTakeover = staticCompositionLocalOf<(String, JSONObject?) -> Unit> { { _, _ -> } }
internal val LocalBrowserInlineThumbnail = staticCompositionLocalOf<Bitmap?> { null }
internal val LocalBrowserAssistanceVaultOpen = staticCompositionLocalOf<(() -> Unit)?> { null }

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
private const val WHEEL_THROTTLE_MS = 24L
private const val TAP_FEEDBACK_DURATION_MS = 260

private tailrec fun Context.findHostActivity(): Activity? = when (this) {
  is Activity -> this
  is ContextWrapper -> baseContext.findHostActivity()
  else -> null
}

@Composable
internal fun SecureWindowEffect(active: Boolean) {
  val context = LocalContext.current
  val view = LocalView.current
  DisposableEffect(active, context, view) {
    if (!active) return@DisposableEffect onDispose {}
    val windows = buildList {
      (view.parent as? DialogWindowProvider)?.window?.let(::add)
      context.findHostActivity()?.window?.let { hostWindow ->
        if (none { it === hostWindow }) add(hostWindow)
      }
    }
    val addedTo = windows.filter { window ->
      val hadSecure = (window.attributes.flags and WindowManager.LayoutParams.FLAG_SECURE) != 0
      if (!hadSecure) {
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
      }
      !hadSecure
    }
    onDispose {
      addedTo.forEach { window ->
        window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
      }
    }
  }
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

/** Computes clamped panY so a focused editable rect stays comfortably visible inside a zoomed viewport. */
internal fun computeFocusedViewportPanY(
  boxSize: IntSize,
  contentWidth: Int,
  contentHeight: Int,
  scale: Float,
  currentPanY: Float,
  focus: RemoteFocusInfo?,
): Float {
  if (boxSize.width <= 0 || boxSize.height <= 0 || contentWidth <= 0 || contentHeight <= 0 || scale <= 1.02f) {
    return currentPanY
  }
  val rect = focus?.takeIf { it.editable }?.rect ?: return currentPanY
  val boxRatio = boxSize.width.toFloat() / boxSize.height.toFloat()
  val contentRatio = contentWidth.toFloat() / contentHeight.toFloat()
  val drawH = if (contentRatio > boxRatio) boxSize.width.toFloat() / contentRatio else boxSize.height.toFloat()
  val offsetY = (boxSize.height - drawH) / 2f
  val focusCenterUnzoomedY = offsetY + (rect.y + rect.height / 2.0).toFloat() * drawH
  val halfH = boxSize.height / 2f
  val focusScreenY = (focusCenterUnzoomedY - halfH) * scale + halfH + currentPanY
  val margin = (boxSize.height * 0.2f).coerceAtLeast(36f)
  val targetPanY = when {
    focusScreenY > boxSize.height - margin -> currentPanY - (focusScreenY - (boxSize.height - margin))
    focusScreenY < margin -> currentPanY + (margin - focusScreenY)
    else -> currentPanY
  }
  return clampViewportPan(boxSize, scale, 0f, targetPanY).second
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

  LaunchedEffect(connected) {
    if (!connected && selection?.mode != "managed") selection = null
  }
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

  LaunchedEffect(available, previewStatus?.status, sessionAutoKey, selection) {
    if (conversationId == null) return@LaunchedEffect
    if (!available || previewStatus?.status == "ended") {
      val prefix = "$conversationId:"
      if (dismissedAutoOpenKeys.any { it.startsWith(prefix) }) {
        dismissedAutoOpenKeys = dismissedAutoOpenKeys.filterNot { it.startsWith(prefix) }.toSet()
      }
      return@LaunchedEffect
    }
    // Keep the live mini-browser inline inside the chat card rather than covering messages with an auto-popup PiP.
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

  val open: (() -> Unit)? = if (available && conversationId != null) {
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

  val handbackTask: (() -> Unit)? = when {
    chromeNeedsUser && conversationId != null && access != null && gatewayId != null -> {
      {
        scope.launch {
          try {
            access.handbackExtension(gatewayId, conversationId)
            statusRefresh = conversationId to UUID.randomUUID()
          } catch (cancelled: CancellationException) {
            throw cancelled
          } catch (_: Exception) {
            xopcShowToast(context, R.string.browser_vault_control_error)
          }
        }
      }
    }
    takeoverTarget != null &&
      (takeoverTarget.status == "needs_user" || takeoverTarget.status == "human") &&
      conversationId != null && access != null && gatewayId != null -> {
      {
        scope.launch {
          try {
            val epoch = takeoverTarget.takeIf { it.ownControl }?.controlEpoch
            val next = access.managedHandback(gatewayId, conversationId, hostClientId, epoch, takeoverTarget)
            if (next != null) previewStatus = next
            statusRefresh = conversationId to UUID.randomUUID()
          } catch (cancelled: CancellationException) {
            throw cancelled
          } catch (_: Exception) {
            xopcShowToast(context, R.string.browser_vault_control_error)
          }
        }
      }
    }
    else -> null
  }

  var pendingStopTarget by remember(gatewayId, conversationId) { mutableStateOf<BrowserPreviewStatus?>(null) }

  val stopTask: (() -> Unit)? = if (takeoverTarget != null && conversationId != null && access != null && gatewayId != null) {
    { pendingStopTarget = takeoverTarget }
  } else null

  val assistanceVaultStatus = previewStatus?.takeIf {
    it.available &&
      it.status == "needs_user" &&
      !it.stopped &&
      !it.approvalPending &&
      !it.takeoverPending &&
      it.assistanceStatus != "queued" &&
      it.assistanceStatus != "resuming" &&
      it.assistanceVaultAvailable &&
      !it.assistanceId.isNullOrBlank() &&
      (it.assistanceCategory == "login" || it.assistanceCategory == "mfa")
  }
  var showingAssistanceVault by remember(gatewayId, conversationId, assistanceVaultStatus?.assistanceId) {
    mutableStateOf(false)
  }
  val openAssistanceVault: (() -> Unit)? = if (
    assistanceVaultStatus != null && conversationId != null && access != null && gatewayId != null
  ) {
    { showingAssistanceVault = true }
  } else null

  if (showingAssistanceVault && assistanceVaultStatus != null && conversationId != null && access != null && gatewayId != null) {
    val activeAssistanceId = assistanceVaultStatus.assistanceId!!
    val activeCategory = assistanceVaultStatus.assistanceCategory ?: "login"
    BrowserAssistanceVaultSheet(
      assistanceId = activeAssistanceId,
      category = activeCategory,
      siteFallback = extractTrustedHost(assistanceVaultStatus.url),
      mode = assistanceVaultStatus.mode,
      loadContext = { access.assistanceVault(gatewayId, conversationId, activeAssistanceId) },
      submitSavedLogin = { credentialId ->
        access.assistanceVaultLoginSaved(gatewayId, conversationId, activeAssistanceId, credentialId)
      },
      submitDirectLogin = { user, pass, save, policy ->
        access.assistanceVaultLoginDirect(gatewayId, conversationId, activeAssistanceId, user, pass, save, policy)
      },
      submitSavedTotp = { credentialId ->
        access.assistanceVaultOtpTotp(gatewayId, conversationId, activeAssistanceId, credentialId)
      },
      submitDirectOtp = { code ->
        access.assistanceVaultOtpCode(gatewayId, conversationId, activeAssistanceId, code)
      },
      onResumed = { notice ->
        showingAssistanceVault = false
        xopcShowToast(context, notice)
        statusRefresh = conversationId to UUID.randomUUID()
      },
      onFallbackBrowser = openTakeover ?: open,
      onClose = { showingAssistanceVault = false },
    )
  }

  if (pendingStopTarget != null && conversationId != null && access != null && gatewayId != null) {
    val targetToStop = pendingStopTarget!!
    XopcConfirmDialog(
      onDismiss = { pendingStopTarget = null },
      onConfirm = {
        pendingStopTarget = null
        scope.launch {
          try {
            access.managedStopTask(gatewayId, conversationId, hostClientId, targetToStop)
          } catch (cancelled: CancellationException) {
            throw cancelled
          } catch (_: Exception) {
            xopcShowToast(context, R.string.browser_preview_stop_failed)
          }
        }
      },
      title = stringResource(R.string.browser_preview_stop_confirm_title),
      message = stringResource(R.string.browser_preview_stop_confirm_body),
      confirmLabel = stringResource(R.string.browser_preview_stop_confirm_action),
      cancelLabel = stringResource(R.string.browser_preview_cancel),
      destructive = true,
      confirmTag = "browser-stop-confirm",
      cancelTag = "browser-stop-cancel",
    )
  }

  val openPushBrowserTakeover: (String, JSONObject?) -> Unit = { targetConversationId, ackInfo ->
    statusRefresh = targetConversationId to UUID.randomUUID()
    val currentAccess = access
    val currentGatewayId = gatewayId
    if (currentAccess != null && currentGatewayId != null) {
      val state = ackInfo?.optString("state")
      if (state != "settled") {
        scope.launch {
          val resolvedStatus = try {
            if (state == "recoverable") {
              val waitId = ackInfo?.optString("waitId")?.takeIf { it.isNotBlank() && it != "null" }
              runCatching {
                currentAccess.managedRecoverAssistance(currentGatewayId, targetConversationId, hostClientId, waitId)
              }.getOrNull() ?: currentAccess.status(currentGatewayId, targetConversationId, hostClientId)
            } else {
              currentAccess.status(currentGatewayId, targetConversationId, hostClientId)
            }
          } catch (cancelled: CancellationException) {
            throw cancelled
          } catch (_: Exception) {
            null
          }
          if (resolvedStatus != null) {
            if (targetConversationId == conversationId) {
              previewStatus = resolvedStatus
            }
            if (resolvedStatus.available && resolvedStatus.mode == "managed" && !resolvedStatus.browserSessionId.isNullOrBlank()) {
              val prefix = "$targetConversationId:"
              dismissedAutoOpenKeys = dismissedAutoOpenKeys.filterNot { it.startsWith(prefix) }.toSet()
              val title = connection.conversations.find { it.id == targetConversationId }?.title ?: fallbackTitle
              selection = PreviewSelection(
                conversationId = targetConversationId,
                title = title,
                mode = "managed",
                takeoverTarget = resolvedStatus,
                startExpanded = true,
              )
            }
          }
        }
      }
    }
  }

  CompositionLocalProvider(
    LocalBrowserPreviewOpen provides open,
    LocalBrowserPreviewStatus provides previewStatus,
    LocalBrowserPreviewTakeover provides openTakeover,
    LocalBrowserPreviewHandback provides handbackTask,
    LocalBrowserPreviewStopTask provides stopTask,
    LocalBrowserPreviewRefresh provides { id -> statusRefresh = id to UUID.randomUUID() },
    LocalBrowserPreviewPushTakeover provides openPushBrowserTakeover,
    LocalBrowserInlineThumbnail provides inlineThumbnail,
    LocalBrowserAssistanceVaultOpen provides openAssistanceVault,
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

internal fun localizeBrowserActionLabel(raw: String?): String? {
  val label = raw?.trim().orEmpty()
  if (label.isEmpty()) return null
  if (label.startsWith("Opening ")) return "正在打开 ${label.removePrefix("Opening ")}"
  if (label.startsWith("Searching ")) return "正在搜索 ${label.removePrefix("Searching ")}"
  if (label.startsWith("Running ")) return "正在调用 ${label.removePrefix("Running ")}"
  if (label.startsWith("Pressing ")) return "正在按键 ${label.removePrefix("Pressing ")}"
  return when (label) {
    "Opening page" -> "正在打开网页"
    "Inspecting page" -> "正在查看页面"
    "Reading page" -> "正在读取页面内容"
    "Reading page data" -> "正在提取页面数据"
    "Inspecting network" -> "正在查看网络响应"
    "Working on page" -> "正在操作网页"
    "Clicking element" -> "正在点击元素"
    "Hovering element" -> "正在悬停查看"
    "Filling saved login" -> "正在填入已保存的账号"
    "Filling field" -> "正在填写表单"
    "Choosing option" -> "正在选择选项"
    "Unchecking option" -> "正在取消勾选"
    "Checking option" -> "正在勾选选项"
    "Scrolling up" -> "正在向上滚动"
    "Scrolling down" -> "正在向下滚动"
    "Waiting for page" -> "正在等待页面加载"
    "Going back" -> "正在返回上一页"
    "Going forward" -> "正在前往下一页"
    "Reloading page" -> "正在刷新页面"
    "Uploading file" -> "正在上传文件"
    "Opening new tab" -> "正在打开新标签页"
    "Switching tab" -> "正在切换标签页"
    "Managing tabs" -> "正在管理标签页"
    else -> label
  }
}

internal fun resolveBrowserCardHeading(status: BrowserPreviewStatus, site: String): String {
  val siteSuffix = if (site.isNotBlank()) " $site" else ""
  val resuming = status.assistanceStatus == "queued" || status.assistanceStatus == "resuming"
  if (status.privacyPaused && status.mode == "managed") return "画面已自动隐藏"
  if (status.outcome == "stopped" || status.stopped) return "已停止任务"
  if (status.outcome == "completed") return "已完成"
  if (status.outcome == "incomplete") return "任务未完成"
  if (status.approvalPending) return "确认后继续"
  if (status.takeoverPending) return "正在切换控制…"
  if (status.status == "human") return "你正在操作${if (site.isNotBlank()) " $site" else "网页"}"
  if (status.status == "needs_user" && !resuming) {
    val canUseVaultInline = status.assistanceVaultAvailable &&
      (status.assistanceCategory == "login" || status.assistanceCategory == "mfa")
    if (status.mode == "extension" && !canUseVaultInline) {
      return if (status.assistanceCategory == "form") {
        "请在电脑 Chrome 中填写$siteSuffix"
      } else {
        "请在电脑 Chrome 中登录$siteSuffix"
      }
    }
    return when (status.assistanceCategory) {
      "login" -> "需要你登录$siteSuffix"
      "form" -> "需要你补充填写$siteSuffix"
      "payment" -> "到达支付页，请你亲自核对"
      "captcha" -> "需要完成安全验证$siteSuffix"
      "mfa" -> "需要完成身份验证$siteSuffix"
      else -> {
        val reason = status.reason.orEmpty()
        if (reason.contains("登录") || reason.contains("login", ignoreCase = true) || reason.contains("sign in", ignoreCase = true)) {
          "需要你登录$siteSuffix"
        } else if (reason.contains("填") || reason.contains("form", ignoreCase = true)) {
          "需要你补充填写$siteSuffix"
        } else {
          "需要你操作$siteSuffix"
        }
      }
    }
  }
  if (resuming || (status.assistanceId != null && status.status == "running")) return "已交还，正在继续处理"
  return localizeBrowserActionLabel(status.actionLabel) ?: "正在处理${if (site.isNotBlank()) " $site" else "网页"}"
}

internal fun resolveBrowserTakeoverPrimaryLabel(status: BrowserPreviewStatus): String = when (status.assistanceCategory) {
  "login" -> "去登录"
  "form" -> "去填写"
  "payment" -> "去核对支付"
  else -> {
    val reason = status.reason.orEmpty()
    when {
      reason.contains("登录") || reason.contains("login", ignoreCase = true) || reason.contains("sign in", ignoreCase = true) -> "去登录"
      reason.contains("填") || reason.contains("form", ignoreCase = true) -> "去填写"
      else -> "我来操作"
    }
  }
}

internal fun resolveBrowserCardSubtitle(
  status: BrowserPreviewStatus,
  site: String,
  embeddedHandoffHint: String,
): String {
  val siteSuffix = if (site.isNotBlank()) " $site" else ""
  val resuming = status.assistanceStatus == "queued" || status.assistanceStatus == "resuming"
  return when {
    status.privacyPaused && status.mode == "managed" ->
      "${status.controlOwner?.takeIf(String::isNotBlank) ?: "另一台设备"}正在操作$siteSuffix"
    status.outcome == "stopped" || status.stopped ->
      site.ifBlank { "已结束本次网页操作" }
    status.outcome == "completed" ->
      site.ifBlank { "已完成本次网页任务" }
    status.approvalPending ->
      site.ifBlank { "等待你的确认" }
    status.status == "human" ->
      "助手已暂停，完成后可交回"
    status.handoffBrowser == "embedded" ->
      embeddedHandoffHint
    status.status == "needs_user" && !resuming && status.assistanceVaultAvailable &&
      (status.assistanceCategory == "login" || status.assistanceCategory == "mfa") ->
      status.reason?.takeIf(String::isNotBlank)
        ?: if (status.assistanceCategory == "mfa") {
          "可直接在手机安全填入验证码，助手不可见内容"
        } else {
          "可直接在手机通过密码本安全登录，无需切到浏览器"
        }
    status.status == "needs_user" && !resuming && status.mode == "extension" ->
      "任务运行在你电脑的 Chrome 中，在电脑登录后这里会自动同步"
    status.status == "needs_user" && !resuming ->
      status.reason?.takeIf(String::isNotBlank)
        ?: if (status.assistanceCategory == "form") "提交后会自动继续任务" else "登录完成后会自动继续任务"
    status.mode == "extension" && site.isNotBlank() ->
      "电脑上的 Chrome · $site"
    else -> site
  }
}

@Composable
private fun BrowserNeutralStopPill(
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
) {
  Surface(
    onClick = onClick,
    shape = CircleShape,
    color = MaterialTheme.colorScheme.surfaceContainerHighest,
    modifier = modifier,
  ) {
    Text(
      text = "■ 停止",
      style = MaterialTheme.typography.labelMedium,
      fontWeight = FontWeight.Medium,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
      maxLines = 1,
    )
  }
}

@Composable
internal fun BrowserActivityCard(
  status: BrowserPreviewStatus,
  onOpen: (() -> Unit)?,
  onTakeover: (() -> Unit)?,
  onStopTask: (() -> Unit)?,
  modifier: Modifier = Modifier,
  onHandback: (() -> Unit)? = null,
  onBoundsChanged: ((Rect?) -> Unit)? = null,
) {
  DisposableEffect(onBoundsChanged) {
    onDispose { onBoundsChanged?.invoke(null) }
  }
  val attention = LocalAttentionColors.current
  val statusColors = LocalStatusColors.current
  val inlineThumbnail = LocalBrowserInlineThumbnail.current
  val embeddedHint = stringResource(R.string.browser_preview_embedded_handoff_hint)
  val site = remember(status.url) { extractTrustedHost(status.url) }
  val waiting = status.status == "needs_user"
  val human = status.status == "human"
  val resuming = status.assistanceStatus == "queued" || status.assistanceStatus == "resuming"
  val stopped = status.outcome == "stopped" || status.stopped
  val isChrome = status.mode == "extension"
  val privacyPaused = status.privacyPaused && status.mode == "managed"
  val heading = remember(status, site) { resolveBrowserCardHeading(status, site) }
  val subtitle = remember(status, site, embeddedHint) { resolveBrowserCardSubtitle(status, site, embeddedHint) }

  val cardBoundsModifier = if (onBoundsChanged != null) {
    Modifier.onGloballyPositioned { coords ->
      if (coords.isAttached) onBoundsChanged(coords.boundsInWindow())
    }
  } else {
    Modifier
  }

  // Dedicated neutral privacy-paused card when another device holds control (Scenario 06).
  if (privacyPaused) {
    Surface(
      shape = themedCorners(16),
      color = MaterialTheme.colorScheme.surfaceContainerHigh,
      modifier = modifier
        .fillMaxWidth()
        .then(cardBoundsModifier)
        .testTag("browser-activity-privacy-card"),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth().padding(12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        Box(
          Modifier
            .size(32.dp)
            .background(MaterialTheme.colorScheme.surfaceContainerHighest, CircleShape),
          contentAlignment = Alignment.Center,
        ) {
          Icon(
            painter = painterResource(R.drawable.action_browser_preview),
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(17.dp),
          )
        }
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
          Text(
            text = heading,
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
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
    return
  }

  val highlightWarning = (waiting && !resuming || status.approvalPending) && !stopped
  val openAction = if (waiting && !isChrome) onTakeover else onOpen
  val hasThumbnail = status.available && status.mode == "managed" && !stopped && inlineThumbnail != null
  val canStop = status.available && status.mode == "managed" && status.status != "ended" && !stopped &&
    !human && !status.approvalPending && onStopTask != null
  val canHandbackHuman = human && !stopped && status.mode == "managed" && onHandback != null
  val showCompactViewLink = status.available && !stopped && !waiting && !human && !status.approvalPending &&
    !hasThumbnail && onOpen != null
  val showLiveDot = status.available && !stopped && status.status != "ended" &&
    !human && !waiting && !status.approvalPending
  val dotColor = when {
    highlightWarning -> attention.foreground
    human -> MaterialTheme.colorScheme.primary
    else -> statusColors.success
  }

  Surface(
    shape = themedCorners(16),
    color = if (highlightWarning) attention.fill else MaterialTheme.colorScheme.surfaceContainerHigh,
    modifier = modifier
      .fillMaxWidth()
      .animateContentSize()
      .then(cardBoundsModifier)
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
              .background(
                when {
                  stopped -> MaterialTheme.colorScheme.surfaceContainerHighest
                  highlightWarning -> attention.fill
                  status.outcome == "completed" -> statusColors.success.copy(alpha = 0.14f)
                  else -> MaterialTheme.colorScheme.primary.copy(alpha = 0.14f)
                },
                CircleShape,
              ),
            contentAlignment = Alignment.Center,
          ) {
            Icon(
              painter = painterResource(R.drawable.action_browser_preview),
              contentDescription = null,
              tint = when {
                stopped -> MaterialTheme.colorScheme.onSurfaceVariant
                highlightWarning -> attention.foreground
                status.outcome == "completed" -> statusColors.success
                else -> MaterialTheme.colorScheme.primary
              },
              modifier = Modifier.size(17.dp),
            )
            if (showLiveDot) {
              Box(
                Modifier
                  .align(Alignment.BottomEnd)
                  .size(7.dp)
                  .background(dotColor, CircleShape),
              )
            }
          }
          Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
              text = heading,
              style = MaterialTheme.typography.titleSmall,
              fontWeight = FontWeight.SemiBold,
              color = MaterialTheme.colorScheme.onSurface,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
            if (subtitle.isNotBlank()) {
              Text(
                text = subtitle,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
              )
            }
          }
        }
        if (canHandbackHuman) {
          Button(
            onClick = { onHandback?.invoke() },
            modifier = Modifier.height(32.dp).testTag("browser-activity-handback"),
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
          ) {
            Text(stringResource(R.string.browser_takeover_handback), style = MaterialTheme.typography.labelMedium, maxLines = 1)
          }
        }
        if (showCompactViewLink) {
          Surface(
            onClick = { onOpen?.invoke() },
            shape = CircleShape,
            color = MaterialTheme.colorScheme.surfaceContainerHighest,
            modifier = Modifier.testTag("browser-activity-open-tab"),
          ) {
            Text(
              text = "查看",
              style = MaterialTheme.typography.labelMedium,
              fontWeight = FontWeight.Medium,
              color = MaterialTheme.colorScheme.onSurface,
              modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
              maxLines = 1,
            )
          }
        }
        if (canStop) {
          BrowserNeutralStopPill(
            onClick = { onStopTask?.invoke() },
            modifier = Modifier.testTag("browser-takeover-banner-stop"),
          )
        }
      }

      if (hasThumbnail) {
        val thumbnailBitmap = inlineThumbnail
        Column(
          modifier = Modifier
            .fillMaxWidth()
            .heightIn(max = 168.dp)
            .aspectRatio(16f / 10f)
            .clip(themedCorners(10))
            .background(colorResource(R.color.browser_preview_background))
            .clickable(enabled = openAction != null) { openAction?.invoke() },
        ) {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .background(MaterialTheme.colorScheme.surfaceContainerHighest)
              .padding(horizontal = 8.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
          ) {
            Row(horizontalArrangement = Arrangement.spacedBy(3.dp)) {
              repeat(3) {
                Box(
                  Modifier
                    .size(5.dp)
                    .background(MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.35f), CircleShape),
                )
              }
            }
            Text(
              text = site.ifBlank { status.url.ifBlank { "网页画面" } },
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.weight(1f),
            )
          }
          Box(Modifier.weight(1f).fillMaxWidth()) {
            Image(
              bitmap = thumbnailBitmap.asImageBitmap(),
              contentDescription = stringResource(R.string.browser_preview_open),
              modifier = Modifier.fillMaxSize(),
              contentScale = ContentScale.Crop,
              alignment = Alignment.TopCenter,
            )
            if (status.status == "running" || resuming) {
              Surface(
                shape = CircleShape,
                color = MaterialTheme.colorScheme.surface.copy(alpha = 0.88f),
                modifier = Modifier.align(Alignment.BottomStart).padding(8.dp),
              ) {
                Row(
                  modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                  Box(Modifier.size(6.dp).background(statusColors.success, CircleShape))
                  Text(
                    text = "实时画面",
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.Medium,
                    color = MaterialTheme.colorScheme.onSurface,
                  )
                }
              }
            }
          }
        }
      }

      // Unified horizontal Primary-left / Secondary-right action row.
      val openAssistanceVault = LocalBrowserAssistanceVaultOpen.current
      val useVaultPrimary = waiting &&
        !resuming &&
        !status.approvalPending &&
        !status.takeoverPending &&
        !stopped &&
        status.assistanceVaultAvailable &&
        (status.assistanceCategory == "login" || status.assistanceCategory == "mfa") &&
        openAssistanceVault != null
      if (waiting && !resuming && !status.approvalPending && !status.takeoverPending && !stopped) {
        if (useVaultPrimary) {
          val vaultCtaLabel = if (status.assistanceCategory == "mfa") "安全填入验证码" else "密码本安全登录"
          val secondaryAction: (() -> Unit)? = if (isChrome) onHandback ?: onOpen else onTakeover ?: onHandback
          val secondaryLabel = if (isChrome) {
            if (onHandback != null) "已在电脑完成，继续" else "查看画面"
          } else if (onTakeover != null) {
            "去浏览器操作"
          } else if (status.assistanceCategory == "login") {
            "已扫码，继续"
          } else {
            "已完成，继续"
          }
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Button(
              onClick = { openAssistanceVault.invoke() },
              modifier = Modifier.weight(1f).height(38.dp).testTag("browser-takeover-vault-action"),
              shape = themedCorners(10),
              contentPadding = PaddingValues(horizontal = 10.dp, vertical = 0.dp),
            ) {
              Text(vaultCtaLabel, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (secondaryAction != null) {
              Surface(
                onClick = { secondaryAction.invoke() },
                shape = themedCorners(10),
                color = MaterialTheme.colorScheme.surfaceContainerHighest,
                modifier = Modifier.height(38.dp).testTag("browser-takeover-fallback-action"),
              ) {
                Box(Modifier.padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
                  Text(
                    text = secondaryLabel,
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.Medium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                  )
                }
              }
            }
          }
        } else if (isChrome) {
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Button(
              onClick = { onHandback?.invoke() },
              enabled = onHandback != null,
              modifier = Modifier.weight(1f).height(38.dp).testTag("browser-takeover-banner-action"),
              shape = themedCorners(10),
              contentPadding = PaddingValues(horizontal = 10.dp, vertical = 0.dp),
            ) {
              Text("已在电脑完成，继续", maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (onOpen != null) {
              Surface(
                onClick = { onOpen.invoke() },
                shape = themedCorners(10),
                color = MaterialTheme.colorScheme.surfaceContainerHighest,
                modifier = Modifier.height(38.dp).testTag("browser-activity-watch-chrome"),
              ) {
                Box(Modifier.padding(horizontal = 14.dp), contentAlignment = Alignment.Center) {
                  Text(
                    text = "查看画面",
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.Medium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                  )
                }
              }
            }
          }
        } else if (onTakeover != null) {
          val primaryLabel = resolveBrowserTakeoverPrimaryLabel(status)
          val secondaryLabel = if (status.assistanceCategory == "login") "已扫码，继续" else "已完成，继续"
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Button(
              onClick = { onTakeover.invoke() },
              modifier = Modifier.weight(1f).height(38.dp).testTag("browser-takeover-banner-action"),
              shape = themedCorners(10),
              contentPadding = PaddingValues(horizontal = 10.dp, vertical = 0.dp),
            ) {
              Text(primaryLabel, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            if (onHandback != null) {
              Surface(
                onClick = { onHandback.invoke() },
                shape = themedCorners(10),
                color = MaterialTheme.colorScheme.surfaceContainerHighest,
                modifier = Modifier.weight(1f).height(38.dp).testTag("browser-activity-direct-handback"),
              ) {
                Box(Modifier.fillMaxSize().padding(horizontal = 8.dp), contentAlignment = Alignment.Center) {
                  Text(
                    text = secondaryLabel,
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.Medium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                  )
                }
              }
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
  onHandback: (() -> Unit)? = null,
) {
  val attention = LocalAttentionColors.current
  val statusColors = LocalStatusColors.current
  val embeddedHint = stringResource(R.string.browser_preview_embedded_handoff_hint)
  val site = remember(status.url) { extractTrustedHost(status.url) }
  val waiting = status.status == "needs_user"
  val human = status.status == "human"
  val resuming = status.assistanceStatus == "queued" || status.assistanceStatus == "resuming"
  val stopped = status.outcome == "stopped" || status.stopped
  val isChrome = status.mode == "extension"
  val titleText = remember(status, site) { resolveBrowserCardHeading(status, site) }
  val subtitle = remember(status, site, embeddedHint) { resolveBrowserCardSubtitle(status, site, embeddedHint) }
  val highlightWarning = (waiting && !resuming || status.approvalPending) && !stopped
  val primaryClick: (() -> Unit)? = when {
    human && status.mode == "managed" -> onHandback
    waiting && isChrome -> onHandback ?: onOpen
    waiting -> onTakeover
    else -> onOpen
  }
  val primaryText = when {
    human -> "交给助手"
    waiting && isChrome -> "已完成"
    waiting -> resolveBrowserTakeoverPrimaryLabel(status)
    else -> "查看"
  }
  val canAct = status.available && !status.privacyPaused && !stopped && primaryClick != null
  val canStop = status.available && status.mode == "managed" && status.status != "ended" && !stopped &&
    !human && !status.approvalPending && onStopTask != null
  val dotColor = when {
    highlightWarning -> attention.foreground
    human -> MaterialTheme.colorScheme.primary
    else -> statusColors.success
  }

  Surface(
    shape = themedCorners(16),
    color = if (highlightWarning) attention.fill else MaterialTheme.colorScheme.surfaceContainerHigh,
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
          .clickable(enabled = canAct) { primaryClick?.invoke() },
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        Box(
          Modifier
            .size(28.dp)
            .background(if (highlightWarning) attention.fill else MaterialTheme.colorScheme.primary.copy(alpha = 0.14f), CircleShape),
          contentAlignment = Alignment.Center,
        ) {
          Icon(
            painter = painterResource(R.drawable.action_browser_preview),
            contentDescription = null,
            tint = if (highlightWarning) attention.foreground else MaterialTheme.colorScheme.primary,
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
      if (canAct) {
        Button(
          onClick = { primaryClick?.invoke() },
          modifier = Modifier.height(32.dp),
          contentPadding = PaddingValues(horizontal = 10.dp, vertical = 0.dp),
        ) {
          Text(primaryText, style = MaterialTheme.typography.labelMedium, maxLines = 1)
        }
      }
      if (canStop) {
        BrowserNeutralStopPill(onClick = { onStopTask?.invoke() })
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
  var backgroundShieldActive by remember { mutableStateOf(false) }
  var releasedOnBackground by remember { mutableStateOf(false) }
  var handbackClosing by remember { mutableStateOf(false) }
  var autoMobileRequestedSession by remember { mutableStateOf<String?>(null) }
  var rtcAccepted by remember { mutableStateOf(false) }
  var rtcPlaying by remember { mutableStateOf(false) }
  var rtcQuality by remember { mutableStateOf("normal") }
  var rtcFallbackSnapshot by remember { mutableStateOf(initialStatus?.webrtcAvailable == false || !access.isRealtimeSignalingSupported()) }
  var dcOpen by remember { mutableStateOf(false) }
  var videoWidth by remember { mutableIntStateOf(0) }
  var videoHeight by remember { mutableIntStateOf(0) }
  val isPhone = LocalConfiguration.current.smallestScreenWidthDp < 600
  val latestOnClose by rememberUpdatedState(onClose)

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
  var editingAddress by remember { mutableStateOf(false) }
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
    handbackClosing = true
    releasedOnBackground = false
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
        if (busy && handbackClosing) {
          try {
            val next = access.managedHandback(gatewayId, selection.conversationId, clientId, epoch, target)
            if (next != null) status = next
            handbackClosing = false
            busy = false
            latestOnClose()
          } catch (_: Exception) {
            handbackClosing = false
            busy = false
            xopcShowToast(context, R.string.browser_vault_control_error)
          }
        }
      }
      return
    }
    scope.launch {
      try {
        val next = access.managedHandback(gatewayId, selection.conversationId, clientId, epoch, target)
        if (next != null) status = next
        handbackClosing = false
        busy = false
        latestOnClose()
      } catch (_: Exception) {
        handbackClosing = false
        busy = false
        xopcShowToast(context, R.string.browser_vault_control_error)
      }
    }
  }

  fun requestViewportPreset(targetPreset: String, showToast: Boolean = true) {
    if (busy) return
    busy = true
    zoom = 1f
    panX = 0f
    panY = 0f
    val epoch = status?.controlEpoch
    val feedbackText = if (targetPreset == "desktop") {
      "已无刷新切换为桌面视图，状态已保留"
    } else {
      "已切换为手机触屏视图"
    }
    if (sendDc(JSONObject().put("type", "viewport").put("preset", targetPreset))) {
      if (showToast) xopcShowToast(context, feedbackText)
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
        if (showToast) xopcShowToast(context, feedbackText)
      } catch (_: Exception) {
        /* Ignore transient viewport switch failures. */
      } finally {
        busy = false
      }
    }
  }

  fun toggleViewportPreset() {
    val targetPreset = if (status?.viewportPreset == "mobile") "desktop" else "mobile"
    requestViewportPreset(targetPreset, showToast = true)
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

  // Keep FLAG_SECURE active continuously across takeover, vault, ON_PAUSE/ON_STOP, and background recovery.
  val keepSecureFlag = ownControl || vaultOpen || backgroundShieldActive || releasedOnBackground || pendingTakeover != null
  SecureWindowEffect(active = keepSecureFlag)

  // Auto-request mobile viewport preset when opening takeover on a phone if status defaults to desktop.
  LaunchedEffect(ownControl, isPhone, status?.browserSessionId, status?.viewportPreset) {
    val sessionId = status?.browserSessionId?.takeIf(String::isNotBlank) ?: return@LaunchedEffect
    if (ownControl && isPhone && status?.viewportPreset == "desktop" &&
      autoMobileRequestedSession != sessionId && !busy
    ) {
      autoMobileRequestedSession = sessionId
      requestViewportPreset("mobile", showToast = false)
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
    if (!ownControl || vaultOpen || editingAddress) return@LaunchedEffect
    val editable = remoteFocus?.editable == true
    if (editable && !lastRemoteEditable) {
      showKeyboard(manual = false)
    } else if (!editable && lastRemoteEditable && !manualKeyboardOpen) {
      hideKeyboard()
    }
    lastRemoteEditable = editable
  }

  var looksResolved by remember(selection.instanceId) { mutableStateOf(initialStatus?.looksResolved == true) }
  var otpDraft by remember(selection.instanceId) { mutableStateOf("") }

  LifecycleEventEffect(Lifecycle.Event.ON_START) { foreground = true }
  LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { backgroundShieldActive = false }
  LifecycleEventEffect(Lifecycle.Event.ON_PAUSE) {
    if (ownControl || vaultOpen) {
      backgroundShieldActive = true
    }
  }
  LifecycleEventEffect(Lifecycle.Event.ON_STOP) {
    val activeEpoch = status?.controlEpoch ?: 0
    val authCategory = status?.assistanceCategory in setOf("login", "mfa", "captcha", "payment")
    if (ownControl && authCategory && activeEpoch > 0) {
      backgroundShieldActive = true
      scope.launch {
        runCatching {
          access.managedPauseGrace(gatewayId, selection.conversationId, clientId, activeEpoch, 60_000)
        }.onFailure {
          releasedOnBackground = true
        }
      }
    } else if (ownControl || vaultOpen) {
      releasedOnBackground = true
      backgroundShieldActive = true
    }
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
  // Suspended while backgrounded so 60s auth grace isn't clobbered by OS network Doze.
  LaunchedEffect(ownControl, controlEpoch, dcOpen, foreground) {
    if (!ownControl || controlEpoch <= 0 || !foreground) return@LaunchedEffect
    while (isActive) {
      delay(3000)
      if (sendDc(JSONObject().put("type", "heartbeat").put("epoch", controlEpoch))) {
        continue
      }
      try {
        val next = access.managedHeartbeat(gatewayId, selection.conversationId, clientId, controlEpoch)
        if (status?.ownControl != true || status?.controlEpoch != controlEpoch) break
        status = next
        if (next.looksResolved) looksResolved = true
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
                            "takeover_hint" -> {
                              if (dcPayload.optBoolean("looksResolved", false)) {
                                looksResolved = true
                              }
                            }
                            "status" -> {
                              var closedFromHandback = false
                              dcPayload.optJSONObject("snapshot")?.let { snap ->
                                val parsed = parseBrowserPreviewStatus(snap)
                                status = parsed
                                if (parsed.looksResolved) looksResolved = true
                                privacyPaused = parsed.privacyPaused
                                if (parsed.focus != null) remoteFocus = parsed.focus
                                if (!parsed.available || parsed.status == "ended") ended = true
                                if (handbackClosing && !parsed.ownControl) {
                                  handbackClosing = false
                                  closedFromHandback = true
                                }
                              }
                              busy = false
                              if (closedFromHandback) latestOnClose()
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
                              if (handbackClosing) {
                                handbackClosing = false
                                latestOnClose()
                              }
                            }
                            "error" -> {
                              handbackClosing = false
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

                override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                  rtcPlaying = false
                  dcOpen = false
                  rtcFallbackSnapshot = true
                  playback.port = null
                  runCatching {
                    (view.parent as? android.view.ViewGroup)?.removeView(view)
                    view.destroy()
                  }
                  return true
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
  val latestOwnControl by rememberUpdatedState(ownControl)
  val latestImeVisible by rememberUpdatedState(imeVisible)
  val latestRemoteFocus by rememberUpdatedState(remoteFocus)
  val latestEditingAddress by rememberUpdatedState(editingAddress)
  val reticleOffsetPx = with(density) { 48.dp.toPx() }

  var preloadedVaultLogins by remember(vaultLease) { mutableStateOf<List<BrowserVaultLogin>>(emptyList()) }
  var lastOtpLogin by remember(vaultLease) { mutableStateOf<BrowserVaultLogin?>(null) }
  var addressDraft by remember { mutableStateOf("") }
  val addressFocusRequester = remember { FocusRequester() }
  var overflowMenuOpen by remember { mutableStateOf(false) }
  var copiedUrl by remember { mutableStateOf(false) }
  var confirmStopOpen by remember { mutableStateOf(false) }
  var tapIndicatorPos by remember { mutableStateOf<Offset?>(null) }
  var tapIndicatorSeq by remember { mutableIntStateOf(0) }
  val tapIndicatorProgress = remember { Animatable(1f) }

  LaunchedEffect(tapIndicatorSeq) {
    if (tapIndicatorSeq == 0) return@LaunchedEffect
    tapIndicatorProgress.snapTo(0f)
    tapIndicatorProgress.animateTo(1f, animationSpec = tween(durationMillis = TAP_FEEDBACK_DURATION_MS))
    tapIndicatorPos = null
  }

  // Keep manual keyboard flag aligned when the user dismisses the Android soft keyboard directly.
  val systemImeOpen = WindowInsets.ime.getBottom(density) > 0
  var sawSystemImeOpen by remember { mutableStateOf(false) }
  LaunchedEffect(systemImeOpen) {
    if (systemImeOpen) {
      sawSystemImeOpen = true
    } else if (sawSystemImeOpen) {
      sawSystemImeOpen = false
      if (!editingAddress) {
        imeVisible = false
        manualKeyboardOpen = false
      }
    }
  }

  // Auto-dismiss non-OTP vault fill banners so they never permanently consume viewport height.
  LaunchedEffect(vaultNotice, expiry) {
    if (vaultNotice != null && expiry == null) {
      delay(4000)
      vaultNotice = null
    }
  }

  // Keep focused remote inputs visible when the user is zoomed in.
  LaunchedEffect(ownControl, remoteFocus?.editable, remoteFocus?.rect, viewportBox, zoom) {
    if (!ownControl || zoom <= 1.02f) return@LaunchedEffect
    val nextPanY = computeFocusedViewportPanY(
      boxSize = viewportBox,
      contentWidth = effectiveWidth,
      contentHeight = effectiveHeight,
      scale = zoom,
      currentPanY = panY,
      focus = remoteFocus,
    )
    if (abs(nextPanY - panY) > 1f) panY = nextPanY
  }

  LaunchedEffect(editingAddress) {
    if (editingAddress) {
      imeVisible = false
      manualKeyboardOpen = false
      runCatching { addressFocusRequester.requestFocus() }
      keyboardController?.show()
    }
  }

  LaunchedEffect(ownControl) {
    if (!ownControl) {
      editingAddress = false
      overflowMenuOpen = false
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

  BackHandler(enabled = expanded || ownControl || releasedOnBackground || confirmStopOpen || vaultOpen) {
    when {
      confirmStopOpen -> confirmStopOpen = false
      vaultOpen -> vaultOpen = false
      editingAddress -> {
        editingAddress = false
        focusManager.clearFocus()
        keyboardController?.hide()
      }
      dragMode -> {
        dragMode = false
        reticlePos = null
        fingerPos = null
      }
      imeVisible -> hideKeyboard()
      releasedOnBackground -> {
        releasedOnBackground = false
        onClose()
      }
      ownControl -> {
        releaseControl()
        onClose()
      }
      else -> onClose()
    }
  }

  if (confirmStopOpen) {
    XopcConfirmDialog(
      onDismiss = { confirmStopOpen = false },
      onConfirm = {
        confirmStopOpen = false
        performStopTask()
      },
      title = stringResource(R.string.browser_preview_stop_confirm_title),
      message = stringResource(R.string.browser_preview_stop_confirm_body),
      confirmLabel = stringResource(R.string.browser_preview_stop_confirm_action),
      cancelLabel = stringResource(R.string.browser_preview_cancel),
      destructive = true,
      confirmTag = "browser-stop-confirm",
      cancelTag = "browser-stop-cancel",
    )
  }

  // Background-release recovery screen (Scenario 18): one-tap re-takeover on return to foreground.
  if (releasedOnBackground && !ended) {
    Surface(
      modifier = Modifier
        .fillMaxSize()
        .windowInsetsPadding(WindowInsets.safeDrawing)
        .testTag("managed-browser-background-recovery"),
      color = MaterialTheme.colorScheme.background,
    ) {
      Box(Modifier.fillMaxSize()) {
        // Keep WebView renderer warm behind the privacy recovery overlay for instant re-takeover.
        mediaRenderer(Modifier.size(1.dp).alpha(0f))
        Column(Modifier.fillMaxSize()) {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .background(MaterialTheme.colorScheme.surface)
              .padding(horizontal = 8.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            IconButton(
              onClick = {
                releasedOnBackground = false
                onClose()
              },
              modifier = Modifier.size(44.dp),
            ) {
              ActionIcon(
                R.drawable.action_close,
                size = XopcDesignTokens.IconRow,
                contentDescription = stringResource(R.string.browser_preview_close),
              )
            }
            Text(
              text = "已进入后台隐私保护",
              style = MaterialTheme.typography.titleSmall,
              fontWeight = FontWeight.SemiBold,
              color = MaterialTheme.colorScheme.onSurface,
              modifier = Modifier.weight(1f),
            )
          }
          Box(
            modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = 28.dp),
            contentAlignment = Alignment.Center,
          ) {
            Column(
              horizontalAlignment = Alignment.CenterHorizontally,
              verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
              Box(
                modifier = Modifier
                  .size(56.dp)
                  .background(MaterialTheme.colorScheme.surfaceContainerHighest, CircleShape),
                contentAlignment = Alignment.Center,
              ) {
                Icon(
                  painter = painterResource(R.drawable.action_browser_preview),
                  contentDescription = null,
                  tint = MaterialTheme.colorScheme.onSurfaceVariant,
                  modifier = Modifier.size(26.dp),
                )
              }
              Text(
                text = stringResource(R.string.browser_takeover_backgrounded),
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurface,
              )
              Text(
                text = "系统已自动模糊画面、开启防截屏保护并暂停输入控制，防止切换应用时泄露密码。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
              Row(
                horizontalArrangement = Arrangement.spacedBy(10.dp),
                modifier = Modifier.padding(top = 4.dp),
              ) {
                Button(
                  onClick = {
                    releasedOnBackground = false
                    backgroundShieldActive = false
                    controlInterrupted = false
                    val currentStatus = status
                    if (canTakeover && currentStatus != null) {
                      startTakeover(currentStatus)
                    } else {
                      pendingTakeover = currentStatus
                    }
                  },
                  modifier = Modifier.testTag("managed-browser-resume-foreground"),
                ) {
                  Text("回到前台继续操作")
                }
                TextButton(
                  onClick = {
                    releasedOnBackground = false
                    onClose()
                  },
                ) {
                  Text("返回对话")
                }
              }
            }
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

  // Minimized corner PiP when watching without holding control.
  if (!expanded && !ownControl) {
    BrowserPreviewWindow(
      title = selection.title,
      source = status?.reason ?: extractTrustedHost(status?.url.orEmpty()),
      state = windowState,
      quality = rtcQuality,
      expanded = false,
      corner = corner,
      onToggle = { expanded = true },
      onMove = { corner = it },
      onClose = onClose,
      primaryActionLabel = if (!ended && !privacyPaused) stringResource(R.string.browser_preview_takeover) else null,
      onPrimaryAction = if (canTakeover) ({ expanded = true; startTakeover() }) else null,
      aspectRatio = previewAspectRatio,
    ) {
      mediaRenderer(Modifier.fillMaxSize())
    }
    return
  }

  val isOtpFocus = remoteFocus?.autocomplete == "one-time-code"
  val hasTotpLogin = preloadedVaultLogins.any { it.hasTotp }

  if (ownControl && vaultOpen && vaultLease != null) {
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
        loadAudit = { access.vaultAudit(gatewayId, 20) },
        preferOtp = isOtpFocus,
        onOtpFilled = { lastOtpLogin = it },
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
  val primaryQuickFillLogin = remember(preloadedVaultLogins, isOtpFocus) {
    if (isOtpFocus) preloadedVaultLogins.firstOrNull { it.hasTotp } else preloadedVaultLogins.firstOrNull()
  }
  val quickFillOtpLabel = stringResource(R.string.browser_takeover_quick_fill_otp)
  val quickFillHintLabel = primaryQuickFillLogin?.let { stringResource(R.string.browser_takeover_quick_fill_hint, it.hint) }
  val quickFillLabel = remember(vaultLease, primaryQuickFillLogin, isOtpFocus, quickFillOtpLabel, quickFillHintLabel) {
    if (vaultLease == null || primaryQuickFillLogin == null) return@remember null
    if (isOtpFocus) quickFillOtpLabel else quickFillHintLabel
  }

  fun fillLoginWithBiometric(targetLogin: BrowserVaultLogin, otp: Boolean) {
    val lease = vaultLease ?: return
    scope.launch {
      val auth = authenticateBrowserVaultBiometric(
        context = context,
        title = if (otp) "验证身份以填入 2FA 动态码" else "验证身份以填入账号密码",
        subtitle = "${targetLogin.label} · ${extractTrustedHost(lease.origin).ifBlank { lease.origin }}",
      )
      if (auth != BiometricGateResult.Authenticated) return@launch
      val start = SystemClock.elapsedRealtime()
      runCatching { access.vaultFill(gatewayId, lease, targetLogin.id, otp) }.onSuccess { result ->
        if (otp && result.code) {
          lastOtpLogin = targetLogin
          expiry = start + result.seconds * 1000L
          seconds = result.seconds
          vaultNotice = R.string.browser_vault_code
        } else if (otp) {
          xopcShowToast(context, R.string.browser_vault_missing_code)
        } else if (result.password || result.user) {
          expiry = null
          vaultNotice = if (result.password) R.string.browser_vault_filled else R.string.browser_vault_user
        } else {
          xopcShowToast(context, R.string.browser_vault_missing)
        }
      }.onFailure {
        xopcShowToast(context, R.string.browser_vault_error)
      }
    }
  }

  fun triggerQuickVaultFill(forceOtp: Boolean = false) {
    val otpMode = forceOtp || isOtpFocus
    val candidate = if (otpMode) {
      lastOtpLogin?.takeIf { it.hasTotp } ?: preloadedVaultLogins.firstOrNull { it.hasTotp }
    } else {
      preloadedVaultLogins.firstOrNull()
    }
    if (candidate == null) {
      hideKeyboard()
      vaultOpen = true
      return
    }
    fillLoginWithBiometric(candidate, otpMode)
  }

  val attention = LocalAttentionColors.current
  val statusColors = LocalStatusColors.current
  val view = LocalView.current
  val handingBack = handbackClosing
  val headerTitle = when {
    handingBack -> stringResource(R.string.browser_takeover_handing_back)
    ownControl -> stringResource(R.string.browser_takeover_in_control)
    pendingTakeover != null || (busy && !handbackClosing) -> stringResource(R.string.browser_takeover_switching)
    ended -> stringResource(R.string.browser_takeover_ended)
    privacyPaused -> stringResource(R.string.browser_takeover_privacy_hidden)
    status?.status == "needs_user" -> stringResource(R.string.browser_takeover_needs_user)
    else -> stringResource(R.string.browser_takeover_watching)
  }
  val watchStateHint = stringResource(
    when (windowState) {
      "snapshot" -> R.string.browser_preview_snapshot
      "needs_user" -> R.string.browser_preview_needs_user
      "privacy_paused" -> R.string.browser_preview_privacy_paused
      "ended" -> R.string.browser_preview_ended
      "playing" -> if (rtcQuality == "low") R.string.browser_preview_low else R.string.browser_preview_live
      else -> R.string.browser_preview_connecting
    },
  )
  val headerSubtitle = when {
    copiedUrl -> stringResource(R.string.browser_takeover_url_copied)
    ownControl -> stringResource(R.string.browser_takeover_screen_shield)
    else -> listOf(trustedUrl, watchStateHint).filter(String::isNotBlank).joinToString(" · ")
  }
  val headerDotColor = when {
    ownControl -> MaterialTheme.colorScheme.primary
    ended || privacyPaused -> MaterialTheme.colorScheme.onSurfaceVariant
    status?.status == "needs_user" -> attention.foreground
    else -> statusColors.success
  }
  val takeoverCtaLabel = status?.takeIf { it.status == "needs_user" }?.let(::resolveBrowserTakeoverPrimaryLabel)
    ?: stringResource(R.string.browser_preview_takeover)

  Surface(
    modifier = Modifier
      .fillMaxSize()
      .windowInsetsPadding(WindowInsets.safeDrawing)
      .imePadding()
      .testTag("managed-browser-takeover-workbench"),
    color = MaterialTheme.colorScheme.background,
  ) {
    Box(Modifier.fillMaxSize()) {
      Column(Modifier.fillMaxSize()) {
        // Hidden seamless native IME host (no blocking modal dialog).
        if (ownControl) {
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
        }

        // Unified Workbench Header: Close × | Status + Shield/Host | Primary CTA (交给助手 / 我来操作) | Overflow ⋯
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface)
            .padding(horizontal = 6.dp, vertical = 4.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          IconButton(
            onClick = {
              XopcHaptics.selection(view)
              if (ownControl) releaseControl()
              onClose()
            },
            enabled = !handingBack,
            modifier = Modifier.size(44.dp).alpha(if (handingBack) 0.4f else 1f).testTag("managed-browser-close"),
          ) {
            ActionIcon(
              R.drawable.action_close,
              size = XopcDesignTokens.IconRow,
              contentDescription = stringResource(R.string.browser_preview_close),
            )
          }
          Column(
            modifier = Modifier
              .weight(1f)
              .clip(themedCorners(8))
              .clickable {
                val url = status?.url.orEmpty()
                if (url.isNotBlank()) {
                  XopcHaptics.click(view)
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
            Row(
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              Box(Modifier.size(7.dp).background(headerDotColor, CircleShape))
              Text(
                text = headerTitle,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
            Text(
              text = headerSubtitle,
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
          if (ownControl) {
            val resolvedReady = looksResolved || status?.looksResolved == true
            Button(
              onClick = { XopcHaptics.heavy(view); completeHandback() },
              enabled = !busy,
              colors = if (resolvedReady) {
                ButtonDefaults.buttonColors(containerColor = statusColors.successSoft, contentColor = statusColors.success)
              } else {
                ButtonDefaults.buttonColors()
              },
              modifier = Modifier.height(36.dp).testTag("managed-browser-handback"),
              contentPadding = PaddingValues(horizontal = 14.dp, vertical = 0.dp),
            ) {
              Text(
                if (handingBack) {
                  stringResource(R.string.browser_takeover_handing_back)
                } else if (resolvedReady) {
                  "已完成，交还助手"
                } else {
                  stringResource(R.string.browser_takeover_handback)
                },
                style = MaterialTheme.typography.labelMedium,
                maxLines = 1,
              )
            }
          } else if (!ended && !privacyPaused) {
            Button(
              onClick = { XopcHaptics.heavy(view); startTakeover() },
              enabled = canTakeover,
              modifier = Modifier.height(36.dp).testTag("managed-browser-takeover"),
              contentPadding = PaddingValues(horizontal = 14.dp, vertical = 0.dp),
            ) {
              Text(takeoverCtaLabel, style = MaterialTheme.typography.labelMedium, maxLines = 1)
            }
          }
          Box {
            IconButton(
              onClick = { overflowMenuOpen = true },
              modifier = Modifier.size(44.dp).testTag("browser-overflow-menu"),
            ) {
              ActionIcon(
                R.drawable.action_more_horizontal,
                size = XopcDesignTokens.IconRow,
                contentDescription = stringResource(R.string.assistant_message_more),
              )
            }
            DropdownMenu(
              expanded = overflowMenuOpen,
              onDismissRequest = { overflowMenuOpen = false },
              shape = RoundedCornerShape(18.dp),
              containerColor = MaterialTheme.colorScheme.surfaceContainerHigh,
            ) {
              if (!status?.url.isNullOrBlank()) {
                DropdownMenuItem(
                  text = { Text("复制链接") },
                  onClick = {
                    overflowMenuOpen = false
                    val url = status?.url.orEmpty()
                    if (url.isNotBlank()) {
                      scope.launch {
                        runCatching {
                          clipboard.setClipEntry(androidx.compose.ui.platform.ClipEntry(ClipData.newPlainText("url", url)))
                        }
                        copiedUrl = true
                        delay(1500)
                        copiedUrl = false
                      }
                    }
                  },
                )
              }
              if (ownControl) {
                DropdownMenuItem(
                  text = { Text("暂离控制（仅观看）") },
                  onClick = {
                    overflowMenuOpen = false
                    releaseControl()
                  },
                )
              } else if (!ended) {
                DropdownMenuItem(
                  text = { Text("缩小为浮窗") },
                  onClick = {
                    overflowMenuOpen = false
                    expanded = false
                  },
                )
              }
              if (!ended && !status?.browserSessionId.isNullOrBlank()) {
                DropdownMenuItem(
                  text = {
                    Text(
                      stringResource(R.string.browser_preview_stop_task_full),
                      color = MaterialTheme.colorScheme.error,
                    )
                  },
                  onClick = {
                    overflowMenuOpen = false
                    confirmStopOpen = true
                  },
                )
              }
            }
          }
        }

        // Compact Multi-Tab Strip (only rendered when 2+ tabs exist so a single tab does not waste vertical height).
        if (ownControl && tabs.size > 1) {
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
                  modifier = Modifier.padding(start = 12.dp, end = 4.dp, top = 2.dp, bottom = 2.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                  Text(
                    text = tab.displayLabel,
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = if (tab.active) FontWeight.SemiBold else FontWeight.Normal,
                    color = if (tab.active) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.widthIn(max = 140.dp),
                  )
                  Box(
                    modifier = Modifier
                      .size(28.dp)
                      .clip(CircleShape)
                      .clickable {
                        sendManagedEvent(BrowserManagedInputEvents.tab("close", tab.id))
                      },
                    contentAlignment = Alignment.Center,
                  ) {
                    ActionIcon(
                      R.drawable.action_close,
                      size = 12.dp,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                  }
                }
              }
            }
          }
        }

        // Quick OTP input bar for MFA / verification code takeover
        val showOtpQuickBar = ownControl && (
          status?.assistanceCategory == "mfa"
            || status?.assistanceFormHints?.hasOtpInput == true
            || remoteFocus?.autocomplete == "one-time-code"
        )
        if (showOtpQuickBar) {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .background(MaterialTheme.colorScheme.surfaceContainerLow)
              .padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            OutlinedTextField(
              value = otpDraft,
              onValueChange = { otpDraft = it.take(32) },
              placeholder = { Text("输入短信 / 动态验证码", style = MaterialTheme.typography.bodySmall) },
              singleLine = true,
              keyboardOptions = KeyboardOptions(
                keyboardType = KeyboardType.Number,
                imeAction = ImeAction.Send,
              ),
              keyboardActions = KeyboardActions(
                onSend = {
                  val code = otpDraft.trim()
                  if (code.isNotEmpty()) {
                    BrowserManagedInputEvents.text(code)?.let(::sendManagedEvent)
                    otpDraft = ""
                  }
                },
              ),
              modifier = Modifier.weight(1f),
            )
            Button(
              onClick = {
                val code = otpDraft.trim()
                if (code.isNotEmpty()) {
                  BrowserManagedInputEvents.text(code)?.let(::sendManagedEvent)
                  otpDraft = ""
                }
              },
              enabled = otpDraft.isNotBlank(),
              contentPadding = PaddingValues(horizontal = 14.dp, vertical = 0.dp),
              modifier = Modifier.height(36.dp),
            ) {
              Text("填入", style = MaterialTheme.typography.labelMedium)
            }
          }
        }

        // Clean Address Bar Row (Control mode only): Back, Reload, Wide Editable URL Pill, Vault Chip.
        if (ownControl) {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .background(MaterialTheme.colorScheme.surface)
              .padding(start = 6.dp, end = 10.dp, top = 2.dp, bottom = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
          ) {
            IconButton(
              onClick = { sendManagedEvent(BrowserManagedInputEvents.navigate("back")) },
              modifier = Modifier.size(40.dp),
            ) {
              Icon(
                painter = painterResource(R.drawable.action_back),
                contentDescription = stringResource(R.string.browser_preview_back),
                modifier = Modifier.size(18.dp),
              )
            }
            IconButton(
              onClick = { sendManagedEvent(BrowserManagedInputEvents.navigate("reload")) },
              modifier = Modifier.size(40.dp),
            ) {
              Icon(
                painter = painterResource(R.drawable.action_refresh),
                contentDescription = stringResource(R.string.browser_preview_reload),
                modifier = Modifier.size(18.dp),
              )
            }
            Surface(
              onClick = {
                if (!editingAddress) {
                  addressDraft = status?.url.orEmpty()
                  editingAddress = true
                }
              },
              shape = CircleShape,
              color = MaterialTheme.colorScheme.surfaceContainer,
              modifier = Modifier
                .weight(1f)
                .heightIn(min = 36.dp),
            ) {
              if (editingAddress) {
                Row(
                  modifier = Modifier.padding(start = 12.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                  BasicTextField(
                    value = addressDraft,
                    onValueChange = { addressDraft = it },
                    singleLine = true,
                    textStyle = MaterialTheme.typography.bodySmall.copy(color = MaterialTheme.colorScheme.onSurface),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go),
                    keyboardActions = KeyboardActions(
                      onGo = {
                        val trimmed = addressDraft.trim()
                        if (trimmed.isNotEmpty()) {
                          val url = if (trimmed.contains("://")) trimmed else "https://$trimmed"
                          sendManagedEvent(BrowserManagedInputEvents.navigateGoto(url))
                        }
                        editingAddress = false
                        focusManager.clearFocus()
                        keyboardController?.hide()
                      },
                    ),
                    modifier = Modifier.weight(1f).focusRequester(addressFocusRequester),
                  )
                  Box(
                    modifier = Modifier
                      .size(28.dp)
                      .clip(CircleShape)
                      .clickable {
                        editingAddress = false
                        focusManager.clearFocus()
                        keyboardController?.hide()
                      },
                    contentAlignment = Alignment.Center,
                  ) {
                    ActionIcon(
                      R.drawable.action_close,
                      size = 14.dp,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                  }
                }
              } else {
                Row(
                  modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                  verticalAlignment = Alignment.CenterVertically,
                ) {
                  Text(
                    text = trustedUrl,
                    modifier = Modifier.weight(1f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurface,
                  )
                }
              }
            }
            if (!editingAddress && vaultLease != null) {
              val otpActionActive = isOtpFocus && hasTotpLogin
              Surface(
                onClick = {
                  if (otpActionActive && preloadedVaultLogins.count { it.hasTotp } == 1) {
                    triggerQuickVaultFill(forceOtp = true)
                  } else {
                    hideKeyboard()
                    vaultOpen = true
                  }
                },
                shape = CircleShape,
                color = when {
                  otpActionActive -> MaterialTheme.colorScheme.primary
                  preloadedVaultLogins.isNotEmpty() -> MaterialTheme.colorScheme.primaryContainer
                  else -> MaterialTheme.colorScheme.surfaceContainerHigh
                },
                modifier = Modifier.height(36.dp).testTag("browser-vault"),
              ) {
                Box(
                  modifier = Modifier.padding(horizontal = 12.dp),
                  contentAlignment = Alignment.Center,
                ) {
                  Text(
                    text = when {
                      otpActionActive -> stringResource(R.string.browser_takeover_vault_otp)
                      preloadedVaultLogins.isNotEmpty() -> stringResource(R.string.browser_takeover_vault_count, preloadedVaultLogins.size)
                      else -> stringResource(R.string.browser_takeover_vault)
                    },
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = when {
                      otpActionActive -> MaterialTheme.colorScheme.onPrimary
                      preloadedVaultLogins.isNotEmpty() -> MaterialTheme.colorScheme.primary
                      else -> MaterialTheme.colorScheme.onSurface
                    },
                    maxLines = 1,
                  )
                }
              }
            }
          }
        }

        // Drag slider mode hint strip with visible exit pill.
        if (ownControl && dragMode) {
          Surface(
            color = MaterialTheme.colorScheme.primaryContainer,
            modifier = Modifier.fillMaxWidth(),
          ) {
            Row(
              modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              Text(
                text = stringResource(R.string.browser_preview_drag_mode_hint),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.primary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
              )
              Surface(
                onClick = {
                  dragMode = false
                  reticlePos = null
                  fingerPos = null
                  xopcShowToast(context, "已退出滑块拖拽模式")
                },
                shape = CircleShape,
                color = MaterialTheme.colorScheme.primary,
                modifier = Modifier.testTag("browser-drag-exit"),
              ) {
                Text(
                  text = "退出滑块",
                  style = MaterialTheme.typography.labelSmall,
                  fontWeight = FontWeight.SemiBold,
                  color = MaterialTheme.colorScheme.onPrimary,
                  modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                )
              }
            }
          }
        }

        // Interactive Viewport Layer with Pinch-to-Zoom (1x-4x), Pan, Throttled Scroll, Tap Ripple, and Slider Reticle.
        Box(
          modifier = Modifier
            .weight(1f)
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surfaceContainerLowest)
            .clipToBounds()
            .onSizeChanged { viewportBox = it }
            .pointerInput(controlEpoch, ownControl) {
              val touchSlop = viewConfiguration.touchSlop
              awaitEachGesture {
                val firstDown = awaitFirstDown(requireUnconsumed = false)
                val downPos = firstDown.position
                var lastSinglePos = downPos
                var movedPastSlop = false
                var isPinching = false
                var remoteDragActive = false
                var lastMoveSentAt = 0L
                var lastWheelSentAt = 0L
                var pendingWheelDx = 0f
                var pendingWheelDy = 0f
                var lastWheelPos = downPos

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

                fun flushWheel(force: Boolean) {
                  if (!latestOwnControl) {
                    pendingWheelDx = 0f
                    pendingWheelDy = 0f
                    return
                  }
                  if (abs(pendingWheelDx) < 0.5f && abs(pendingWheelDy) < 0.5f) return
                  val now = SystemClock.elapsedRealtime()
                  if (!force && now - lastWheelSentAt < WHEEL_THROTTLE_MS) return
                  lastWheelSentAt = now
                  val dx = pendingWheelDx
                  val dy = pendingWheelDy
                  pendingWheelDx = 0f
                  pendingWheelDy = 0f
                  mapPoint(lastWheelPos, clamp = true)?.let { pt ->
                    sendManagedEvent(
                      BrowserManagedInputEvents.wheel(pt.first, pt.second, -dx * 2.0, -dy * 2.0),
                    )
                  }
                }

                try {
                  while (true) {
                    val event = awaitPointerEvent()
                    val pressed = event.changes.filter { it.pressed }
                    if (pressed.isEmpty()) break

                    if (pressed.size >= 2) {
                      isPinching = true
                      flushWheel(force = true)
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
                      if (latestOwnControl && latestDragMode) {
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
                            if (latestOwnControl && (abs(residualX) > 0.5f || abs(residualY) > 0.5f)) {
                              pendingWheelDx += residualX
                              pendingWheelDy += residualY
                              lastWheelPos = change.position
                              flushWheel(force = false)
                            }
                          } else if (latestOwnControl) {
                            pendingWheelDx += delta.x
                            pendingWheelDy += delta.y
                            lastWheelPos = change.position
                            flushWheel(force = false)
                          }
                          change.consume()
                        }
                      }
                    }
                  }

                  flushWheel(force = true)

                  if (remoteDragActive) {
                    val endTarget = reticleTarget(lastSinglePos)
                    mapPoint(endTarget, clamp = true)?.let { pt ->
                      sendManagedEvent(
                        BrowserManagedInputEvents.pointer("up", pt.first, pt.second, inputMode = latestInputMode),
                      )
                    }
                    reticlePos = null
                    fingerPos = null
                  } else if (latestOwnControl && !isPinching && !movedPastSlop) {
                    if (latestEditingAddress) {
                      editingAddress = false
                      focusManager.clearFocus()
                      keyboardController?.hide()
                    } else {
                      mapPoint(downPos, clamp = false)?.let { pt ->
                        tapIndicatorPos = downPos
                        tapIndicatorSeq += 1
                        sendManagedEvent(
                          BrowserManagedInputEvents.pointer("click", pt.first, pt.second, inputMode = latestInputMode),
                        )
                        val focusRect = latestRemoteFocus?.takeIf { it.editable }?.rect
                        if (focusRect != null && !latestImeVisible &&
                          pt.first in focusRect.x..(focusRect.x + focusRect.width) &&
                          pt.second in focusRect.y..(focusRect.y + focusRect.height)
                        ) {
                          showKeyboard(manual = false)
                        }
                      }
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

          // Visual tap feedback ring and slider reticle cursor.
          val activeReticle = reticlePos
          val activeFinger = fingerPos
          val activeTap = tapIndicatorPos
          if ((ownControl && dragMode && activeReticle != null) || (ownControl && activeTap != null)) {
            val primaryColor = MaterialTheme.colorScheme.primary
            val onPrimaryColor = MaterialTheme.colorScheme.onPrimary
            val tapProgress = tapIndicatorProgress.value
            Canvas(Modifier.fillMaxSize()) {
              if (activeTap != null && tapProgress < 1f) {
                val radius = (10.dp + 14.dp * tapProgress).toPx()
                val ringAlpha = (1f - tapProgress).coerceIn(0f, 1f)
                drawCircle(
                  color = primaryColor.copy(alpha = 0.22f * ringAlpha),
                  radius = radius,
                  center = activeTap,
                )
                drawCircle(
                  color = primaryColor.copy(alpha = 0.85f * ringAlpha),
                  radius = radius,
                  center = activeTap,
                  style = Stroke(width = 2.dp.toPx()),
                )
              }
              if (dragMode && activeReticle != null) {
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

          if (ended || privacyPaused) {
            Box(
              modifier = Modifier
                .fillMaxSize()
                .background(MaterialTheme.colorScheme.background),
              contentAlignment = Alignment.Center,
            ) {
              Column(
                modifier = Modifier.padding(horizontal = 28.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp),
              ) {
                Box(
                  modifier = Modifier
                    .size(52.dp)
                    .background(MaterialTheme.colorScheme.surfaceContainerHighest, CircleShape),
                  contentAlignment = Alignment.Center,
                ) {
                  Icon(
                    painter = painterResource(R.drawable.action_browser_preview),
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(24.dp),
                  )
                }
                Text(
                  text = headerTitle,
                  style = MaterialTheme.typography.titleMedium,
                  fontWeight = FontWeight.SemiBold,
                  color = MaterialTheme.colorScheme.onSurface,
                )
                Text(
                  text = watchStateHint,
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                if (ended) {
                  Button(onClick = onClose, modifier = Modifier.padding(top = 4.dp)) {
                    Text("返回对话")
                  }
                }
              }
            }
          }
        }

        // Bottom Bar (Control mode only, hidden while editing address bar to avoid conflicting inputs):
        // Swaps cleanly between the IME Accessory Bar (when keyboard is open) and the 4-tool Bottom Control Dock.
        if (ownControl && !editingAddress) {
          if (imeVisible) {
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.surfaceContainer)
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 8.dp, vertical = 6.dp),
              horizontalArrangement = Arrangement.spacedBy(6.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              quickFillLabel?.let { label ->
                Surface(
                  onClick = { triggerQuickVaultFill() },
                  shape = CircleShape,
                  color = MaterialTheme.colorScheme.primary,
                  modifier = Modifier.testTag("browser-kbd-quick-fill"),
                ) {
                  Text(
                    text = label,
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.onPrimary,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                  )
                }
                Surface(
                  onClick = {
                    hideKeyboard()
                    vaultOpen = true
                  },
                  shape = CircleShape,
                  color = MaterialTheme.colorScheme.surfaceContainerHigh,
                  modifier = Modifier.testTag("browser-kbd-more-accounts"),
                ) {
                  Text(
                    text = "更多账号",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.Medium,
                    color = MaterialTheme.colorScheme.onSurface,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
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
          } else {
            val zoomed = zoom > 1.02f
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .background(MaterialTheme.colorScheme.surface)
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 12.dp, vertical = 8.dp),
              horizontalArrangement = Arrangement.spacedBy(8.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              // Displays current viewport state consistently with Zoom & Slider pills.
              Surface(
                onClick = { if (!busy) toggleViewportPreset() },
                shape = CircleShape,
                color = if (!isMobilePreset) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
                modifier = Modifier.height(34.dp).testTag("browser-viewport-toggle"),
              ) {
                Box(Modifier.padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
                  Text(
                    text = if (isMobilePreset) "手机视图" else "桌面视图",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.Medium,
                    color = if (!isMobilePreset) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                  )
                }
              }
              Surface(
                onClick = {
                  if (zoomed) {
                    zoom = 1f
                    panX = 0f
                    panY = 0f
                    xopcShowToast(context, "已恢复 1× 原始比例")
                  } else {
                    zoom = 1.5f
                    panX = 0f
                    panY = 0f
                    xopcShowToast(context, "已放大至 1.5×，方便精确点按")
                  }
                },
                shape = CircleShape,
                color = if (zoomed) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
                modifier = Modifier.height(34.dp).testTag("browser-zoom-toggle"),
              ) {
                Box(Modifier.padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
                  Text(
                    text = if (zoomed) String.format(Locale.US, "%.1f×", zoom) else "1×",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.Medium,
                    color = if (zoomed) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                  )
                }
              }
              Surface(
                onClick = {
                  dragMode = !dragMode
                  if (!dragMode) {
                    reticlePos = null
                    fingerPos = null
                    xopcShowToast(context, "已退出滑块拖拽模式")
                  } else {
                    xopcShowToast(context, "已开启滑块拖拽模式，用上方准星对准滑块")
                  }
                },
                shape = CircleShape,
                color = if (dragMode) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainerHigh,
                modifier = Modifier.height(34.dp).testTag("browser-drag-toggle"),
              ) {
                Box(Modifier.padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
                  Text(
                    text = "滑块",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.Medium,
                    color = if (dragMode) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                  )
                }
              }
              Surface(
                onClick = { showKeyboard(manual = true) },
                shape = CircleShape,
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
                modifier = Modifier.height(34.dp).testTag("browser-keyboard-toggle"),
              ) {
                Box(Modifier.padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
                  Text(
                    text = stringResource(R.string.browser_preview_keyboard),
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.Medium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                  )
                }
              }
            }
          }
        }

        // Compact Dismissible Vault status notice with one-tap 重新填入 when 2FA expires.
        if (ownControl) {
          vaultNotice?.let { message ->
            val otpExpired = expiry != null && seconds == 0
            Surface(color = MaterialTheme.colorScheme.surfaceContainerHigh, modifier = Modifier.fillMaxWidth()) {
              Row(
                modifier = Modifier.fillMaxWidth().padding(start = 12.dp, end = 6.dp, top = 4.dp, bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                Text(
                  text = when {
                    expiry == null -> stringResource(message)
                    seconds > 0 -> stringResource(message, seconds)
                    else -> stringResource(R.string.browser_vault_expired)
                  },
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurface,
                  modifier = Modifier.weight(1f),
                )
                if (otpExpired && vaultLease != null) {
                  Surface(
                    onClick = { triggerQuickVaultFill(forceOtp = true) },
                    shape = CircleShape,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.testTag("browser-vault-refill-otp"),
                  ) {
                    Text(
                      text = "重新填入",
                      style = MaterialTheme.typography.labelSmall,
                      fontWeight = FontWeight.SemiBold,
                      color = MaterialTheme.colorScheme.onPrimary,
                      modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                    )
                  }
                }
                IconButton(
                  onClick = {
                    vaultNotice = null
                    expiry = null
                  },
                  modifier = Modifier.size(32.dp).testTag("browser-vault-notice-dismiss"),
                ) {
                  ActionIcon(
                    R.drawable.action_close,
                    size = 14.dp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    contentDescription = stringResource(R.string.browser_preview_close),
                  )
                }
              }
            }
          }
        }
      }

      // Immediate ON_PAUSE privacy shield overlay to prevent Recent Apps screenshot leaks.
      if (backgroundShieldActive) {
        Box(
          modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .testTag("managed-browser-privacy-shield"),
          contentAlignment = Alignment.Center,
        ) {
          Column(
            modifier = Modifier.padding(horizontal = 28.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Text(
              text = "已开启防截屏保护",
              style = MaterialTheme.typography.titleMedium,
              fontWeight = FontWeight.SemiBold,
              color = MaterialTheme.colorScheme.onSurface,
            )
            Text(
              text = "切到后台时自动隐藏网页画面并暂停输入控制",
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }
      }
    }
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

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
              playback.port = null
              if (state !in TERMINAL_STATES) state = "snapshot"
              runCatching {
                (view.parent as? android.view.ViewGroup)?.removeView(view)
                view.destroy()
              }
              return true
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
  var dragX by remember(expanded) { mutableFloatStateOf(0f) }
  var dragY by remember(expanded) { mutableFloatStateOf(0f) }
  var snapJob by remember { mutableStateOf<kotlinx.coroutines.Job?>(null) }
  var pulseJob by remember { mutableStateOf<kotlinx.coroutines.Job?>(null) }
  var takeoverPulse by remember { mutableStateOf(false) }
  var containerWidthPx by remember { mutableFloatStateOf(0f) }
  var containerHeightPx by remember { mutableFloatStateOf(0f) }
  var cardWidthPx by remember { mutableFloatStateOf(0f) }
  var cardHeightPx by remember { mutableFloatStateOf(0f) }
  val scope = rememberCoroutineScope()
  val view = androidx.compose.ui.platform.LocalView.current
  val motionAllowed = rememberMotionAllowed()
  DisposableEffect(expanded) {
    snapJob?.cancel()
    snapJob = null
    onDispose {
      snapJob?.cancel()
      snapJob = null
      pulseJob?.cancel()
      pulseJob = null
    }
  }
  val pulseScale by animateFloatAsState(
    targetValue = if (takeoverPulse && motionAllowed) 1.08f else 1f,
    animationSpec = if (motionAllowed) XopcMotionTokens.composerSpring() else snap(),
    label = "browser-preview-takeover-pulse",
  )

  BackHandler(enabled = expanded, onBack = onClose)

  val scrimModifier = if (expanded) {
    Modifier
      .background(LocalStatusColors.current.scrim)
      .clickable(
        interactionSource = remember { MutableInteractionSource() },
        indication = null,
        onClick = onClose,
      )
  } else {
    Modifier
  }

  Box(
    Modifier
      .fillMaxSize()
      .then(scrimModifier)
      .windowInsetsPadding(WindowInsets.safeDrawing)
      .imePadding()
      .padding(
        if (expanded) PaddingValues(12.dp)
        else PaddingValues(start = 12.dp, top = 68.dp, end = 12.dp, bottom = 104.dp),
      )
      .onSizeChanged {
        containerWidthPx = it.width.toFloat()
        containerHeightPx = it.height.toFloat()
      },
  ) {
    Card(
      Modifier
        .align(if (expanded) Alignment.Center else corner)
        .onSizeChanged {
          cardWidthPx = it.width.toFloat()
          cardHeightPx = it.height.toFloat()
        }
        .then(
          if (expanded) {
            Modifier.clickable(
              interactionSource = remember { MutableInteractionSource() },
              indication = null,
              onClick = {},
            )
          } else {
            Modifier
          },
        )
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
        .pointerInput(expanded, corner, motionAllowed) {
          if (!expanded) {
            detectDragGestures(
              onDragStart = {
                snapJob?.cancel()
                snapJob = null
              },
              onDragCancel = {
                val startX = dragX
                val startY = dragY
                if (!motionAllowed) {
                  dragX = 0f; dragY = 0f
                } else {
                  snapJob?.cancel()
                  snapJob = scope.launch {
                    val progress = Animatable(0f)
                    progress.animateTo(1f, XopcMotionTokens.composerSpring()) {
                      dragX = startX * (1f - value)
                      dragY = startY * (1f - value)
                    }
                  }
                }
              },
              onDragEnd = {
                val threshold = 24.dp.toPx()
                val oldEnd = corner in setOf(Alignment.TopEnd, Alignment.BottomEnd)
                val oldBottom = corner in setOf(Alignment.BottomStart, Alignment.BottomEnd)
                val atEnd = if (abs(dragX) > threshold) dragX > 0 else oldEnd
                val atBottom = if (abs(dragY) > threshold) dragY > 0 else oldBottom
                val nextCorner = if (atBottom) {
                  if (atEnd) Alignment.BottomEnd else Alignment.BottomStart
                } else {
                  if (atEnd) Alignment.TopEnd else Alignment.TopStart
                }
                val travelX = (containerWidthPx - cardWidthPx).coerceAtLeast(0f)
                val travelY = (containerHeightPx - cardHeightPx).coerceAtLeast(0f)
                val shiftX = when {
                  oldEnd && !atEnd -> travelX
                  !oldEnd && atEnd -> -travelX
                  else -> 0f
                }
                val shiftY = when {
                  oldBottom && !atBottom -> travelY
                  !oldBottom && atBottom -> -travelY
                  else -> 0f
                }
                val startX = dragX + shiftX
                val startY = dragY + shiftY
                if (nextCorner != corner) {
                  XopcHaptics.selection(view)
                }
                onMove(nextCorner)
                if (!motionAllowed) {
                  dragX = 0f; dragY = 0f
                } else {
                  dragX = startX
                  dragY = startY
                  snapJob?.cancel()
                  snapJob = scope.launch {
                    val progress = Animatable(0f)
                    progress.animateTo(1f, XopcMotionTokens.composerSpring()) {
                      dragX = startX * (1f - value)
                      dragY = startY * (1f - value)
                    }
                  }
                }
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
            .background(MaterialTheme.colorScheme.surfaceContainerLowest)
            .pointerInput(expanded, primaryActionLabel, onPrimaryAction) {
              if (expanded && primaryActionLabel != null && onPrimaryAction != null) {
                detectTapGestures(
                  onDoubleTap = {
                    XopcHaptics.click(view)
                    pulseJob?.cancel()
                    takeoverPulse = true
                    pulseJob = scope.launch {
                      kotlinx.coroutines.delay(280L)
                      takeoverPulse = false
                    }
                  },
                )
              }
            },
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
            TextButton(
              onClick = onPrimaryAction,
              modifier = Modifier.graphicsLayer { scaleX = pulseScale; scaleY = pulseScale },
            ) { Text(primaryActionLabel) }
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
