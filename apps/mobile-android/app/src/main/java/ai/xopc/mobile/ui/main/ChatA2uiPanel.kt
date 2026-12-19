package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ChatA2uiSubmissionReceipt
import ai.xopc.mobile.gateway.ChatA2uiSurface
import ai.xopc.mobile.gateway.GatewayHttpException
import ai.xopc.mobile.theme.GeneratedDesignTokens
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import androidx.a2ui.compose.runtime.A2uiMessageParser
import androidx.a2ui.compose.ui.A2uiMessageProcessor
import androidx.a2ui.compose.ui.catalog.A2uiBasicCatalogV1
import androidx.a2ui.model.catalog.functions.A2uiLocaleProvider
import androidx.a2ui.model.processor.processInput
import androidx.a2ui.model.protocol.A2uiClientErrorMessage
import androidx.a2ui.model.protocol.A2uiClientEventMessage
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.a2ui.A2uiSurface
import androidx.compose.material3.a2ui.catalog.MaterialA2uiBasicCatalogV1Defaults
import androidx.compose.material3.a2ui.catalog.materialA2uiBasicCatalogV1
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.disabled
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.net.URLEncoder
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONObject

internal val LocalChatA2uiRequest = staticCompositionLocalOf<suspend (String, String, String) -> String> {
  { _, _, _ -> error("UNAVAILABLE") }
}

internal fun encodeRichUiPathSegment(value: String): String =
  URLEncoder.encode(value, "UTF-8").replace("+", "%20")

internal fun colorToCssHex(color: Color): String {
  val r = (color.red * 255f).roundToInt().coerceIn(0, 255)
  val g = (color.green * 255f).roundToInt().coerceIn(0, 255)
  val b = (color.blue * 255f).roundToInt().coerceIn(0, 255)
  return String.format(Locale.US, "#%02X%02X%02X", r, g, b)
}

internal fun formatReceiptClock(submittedAtMs: Long, zoneId: ZoneId = ZoneId.systemDefault()): String {
  if (submittedAtMs <= 0L) return ""
  return Instant.ofEpochMilli(submittedAtMs)
    .atZone(zoneId)
    .format(DateTimeFormatter.ofPattern("HH:mm", Locale.US))
}

@Composable
internal fun ChatA2uiCard(tag: String, content: @Composable () -> Unit) {
  val chat = LocalChatColors.current
  val colors = MaterialTheme.colorScheme
  Surface(
    modifier = Modifier.fillMaxWidth().testTag(tag),
    shape = themedCorners(GeneratedDesignTokens.RadiusLg),
    color = chat.card,
    contentColor = colors.onSurface,
  ) {
    MaterialTheme(colorScheme = colors.copy(primary = chat.action, onPrimary = chat.onAction)) {
      Column(
        modifier = Modifier.padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
        content = { content() },
      )
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ChatA2uiPanel(surface: ChatA2uiSurface) {
  val request by rememberUpdatedState(LocalChatA2uiRequest.current)
  val latestSurface by rememberUpdatedState(surface)
  val path = remember(surface.id) { "/api/ui-surfaces/${encodeRichUiPathSegment(surface.id)}" }
  var snapshot by remember(surface.id) { mutableStateOf<ChatA2uiSurface?>(null) }
  var refreshToken by remember(surface.id) { mutableIntStateOf(0) }
  var actionSubmitting by remember(surface.id) { mutableStateOf(false) }
  var actionFailed by remember(surface.id) { mutableStateOf(false) }
  var sheetOpen by remember(surface.id) { mutableStateOf(false) }

  LaunchedEffect(path, surface.revision, refreshToken) {
    try {
      val saved = JSONObject(request("$path?version=v0.9", "GET", "")).getJSONObject("surface")
      check(saved.getString("surfaceId") == surface.id && saved.has("messagesV09"))
      val parsed = ChatA2uiSurface.fromSnapshot(saved) ?: return@LaunchedEffect
      val floorRevision = maxOf(latestSurface.revision, snapshot?.revision ?: 0)
      if (parsed.revision >= floorRevision) {
        snapshot = snapshot?.merge(parsed) ?: parsed
      }
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      // The inline delivery is also usable when the snapshot request fails.
    }
  }

  val effective = remember(surface, snapshot) {
    snapshot?.let { surface.merge(it) } ?: surface
  }
  val status = effective.status
  val packets = effective.messages
  val active = status == null || status == "active"

  val context = LocalContext.current.applicationContext
  val processor = remember(surface.id, packets, context) {
    A2uiMessageProcessor(catalogs = listOf(materialA2uiBasicCatalogV1(
      image = MaterialA2uiBasicCatalogV1Defaults.image { _, _, _, _, _ -> },
      video = MaterialA2uiBasicCatalogV1Defaults.video { _, _, _ -> },
      audioPlayer = MaterialA2uiBasicCatalogV1Defaults.audioPlayer { _, _, _, _ -> },
      functions = A2uiBasicCatalogV1.Functions(context, A2uiLocaleProvider.Default),
    )))
  }
  var renderFailed by remember(processor) { mutableStateOf(false) }
  val rendered by processor.activeSurfaces.collectAsState()

  LaunchedEffect(processor) {
    val parser = A2uiMessageParser()
    launch(Dispatchers.Default) {
      try {
        processor.collectMessages()
      } catch (error: CancellationException) {
        throw error
      } catch (_: Throwable) {
        renderFailed = true
      }
    }
    launch(start = CoroutineStart.UNDISPATCHED) {
      processor.outboundEvents.collect { event ->
        when (event) {
          is A2uiClientErrorMessage -> renderFailed = true
          is A2uiClientEventMessage -> {
            val currentStatus = snapshot?.status ?: latestSurface.status
            val currentlyActive = currentStatus == null || currentStatus == "active"
            if (!currentlyActive || actionSubmitting || event.surfaceId != surface.id) return@collect
            actionSubmitting = true
            actionFailed = false
            launch {
              try {
                val body = JSONObject()
                  .put("version", "v0.9")
                  .put("clientActionId", UUID.randomUUID().toString())
                  .put(
                    "action",
                    JSONObject()
                      .put("name", event.type)
                      .put("surfaceId", event.surfaceId)
                      .put("sourceComponentId", event.componentId)
                      .put("timestamp", Instant.now().toString())
                      .put("context", JSONObject(event.context)),
                  )
                val response = JSONObject(request("$path/actions", "POST", body.toString()))
                check(response.getString("surfaceId") == surface.id)
                ChatA2uiSurface.fromSnapshot(response)?.let { parsed ->
                  snapshot = snapshot?.merge(parsed) ?: parsed
                }
                refreshToken += 1
              } catch (error: CancellationException) {
                throw error
              } catch (error: GatewayHttpException) {
                if (error.status == 409) {
                  actionFailed = false
                  val locked = error.body?.let { raw ->
                    runCatching { ChatA2uiSurface.fromSnapshot(JSONObject(raw)) }.getOrNull()
                  }
                  if (locked != null) {
                    snapshot = snapshot?.merge(locked) ?: locked
                  }
                  refreshToken += 1
                } else {
                  actionFailed = true
                }
              } catch (_: Exception) {
                actionFailed = true
              } finally {
                actionSubmitting = false
              }
            }
          }
        }
      }
    }
    try {
      packets.forEach { processor.processInput(parser, it) }
    } catch (error: CancellationException) {
      throw error
    } catch (_: Throwable) {
      renderFailed = true
    }
  }

  val model = rendered.firstOrNull { it.id == surface.id }?.takeIf { !renderFailed }
  val fallback = effective.fallback
  if (model == null && fallback.isBlank() && !actionFailed) return

  val isSheetPreferred = effective.preferredDisplayMode == "sidepane" || effective.preferredDisplayMode == "modal"
  val headerTitle = effective.title?.takeIf(String::isNotBlank)
    ?: stringResource(R.string.chat_a2ui_default_title)
  val showCompactSummary = isSheetPreferred && active && model != null

  ChatA2uiCard("chat-a2ui-${surface.id}") {
    ChatA2uiHeader(
      title = headerTitle,
      status = status,
      closeReason = effective.closeReason,
      showExpand = !showCompactSummary && (model != null || fallback.isNotBlank()),
      onExpand = { sheetOpen = true },
    )

    if (showCompactSummary) {
      Text(
        text = stringResource(R.string.chat_a2ui_sheet_hint),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      Button(
        onClick = { sheetOpen = true },
        shape = themedCorners(GeneratedDesignTokens.RadiusMd),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
        modifier = Modifier.fillMaxWidth().testTag("chat-a2ui-open-${surface.id}"),
      ) {
        Text(stringResource(R.string.chat_a2ui_open_card))
      }
    } else {
      ChatA2uiSurfaceBody(
        active = active,
        submitting = actionSubmitting,
        fallback = fallback,
        surfaceContent = model?.let { m -> { A2uiSurface(surfaceModel = m) } },
      )
    }

    if (!active) {
      ChatA2uiReceiptBar(
        status = status,
        closeReason = effective.closeReason,
        receipt = effective.lastSubmission,
      )
    }

    if (actionFailed && active) {
      Text(
        text = stringResource(R.string.chat_a2ui_action_failed),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.error,
      )
    }
  }

  if (sheetOpen) {
    XopcBottomSheet(
      preset = XopcSheetPreset.Large,
      onDismissRequest = { sheetOpen = false },
    ) {
      XopcSheetHeader(
        title = headerTitle,
        onClose = { sheetOpen = false },
        closeTag = "chat-a2ui-sheet-close-${surface.id}",
        trailing = {
          if (!active) {
            ChatA2uiStatusPill(status = status, closeReason = effective.closeReason)
          }
        },
      )
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .weight(1f)
          .verticalScroll(rememberScrollState())
          .padding(horizontal = XopcDesignTokens.SheetPaddingX, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        val chat = LocalChatColors.current
        val colors = MaterialTheme.colorScheme
        MaterialTheme(colorScheme = colors.copy(primary = chat.action, onPrimary = chat.onAction)) {
          ChatA2uiSurfaceBody(
            active = active,
            submitting = actionSubmitting,
            fallback = fallback,
            surfaceContent = model?.let { m -> { A2uiSurface(surfaceModel = m) } },
          )
        }
        if (!active) {
          ChatA2uiReceiptBar(
            status = status,
            closeReason = effective.closeReason,
            receipt = effective.lastSubmission,
          )
        }
        if (actionFailed && active) {
          Text(
            text = stringResource(R.string.chat_a2ui_action_failed),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.error,
          )
        }
      }
    }
  }
}

@Composable
private fun ChatA2uiHeader(
  title: String,
  status: String?,
  closeReason: String?,
  showExpand: Boolean,
  onExpand: () -> Unit,
) {
  Row(
    modifier = Modifier.fillMaxWidth(),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Text(
      text = title,
      style = MaterialTheme.typography.titleSmall,
      fontWeight = FontWeight.SemiBold,
      color = MaterialTheme.colorScheme.onSurface,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier.weight(1f),
    )
    if (status != null && status != "active") {
      ChatA2uiStatusPill(status = status, closeReason = closeReason)
    }
    if (showExpand) {
      TextButton(
        onClick = onExpand,
        contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
      ) {
        Text(
          text = stringResource(R.string.chat_a2ui_expand),
          style = MaterialTheme.typography.labelMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
    }
  }
}

@Composable
private fun ChatA2uiStatusPill(status: String?, closeReason: String?) {
  val statusColors = LocalStatusColors.current
  val colors = MaterialTheme.colorScheme
  val (label, bg, fg) = when {
    status == "submitted" -> Triple(
      stringResource(R.string.chat_a2ui_status_submitted),
      statusColors.successSoft,
      statusColors.success,
    )
    status == "closed" && closeReason == "superseded" -> Triple(
      stringResource(R.string.chat_a2ui_status_superseded),
      colors.surfaceContainerHigh,
      colors.onSurfaceVariant,
    )
    else -> Triple(
      stringResource(R.string.chat_a2ui_status_closed),
      colors.surfaceContainerHigh,
      colors.onSurfaceVariant,
    )
  }
  Box(
    modifier = Modifier
      .clip(CircleShape)
      .background(bg)
      .padding(horizontal = 8.dp, vertical = 3.dp),
  ) {
    Text(
      text = label,
      style = MaterialTheme.typography.labelSmall,
      fontWeight = FontWeight.Medium,
      color = fg,
      maxLines = 1,
    )
  }
}

@Composable
private fun ChatA2uiSurfaceBody(
  active: Boolean,
  submitting: Boolean,
  fallback: String,
  surfaceContent: (@Composable () -> Unit)?,
) {
  val interactive = active && !submitting
  Box(modifier = Modifier.fillMaxWidth()) {
    Box(
      modifier = Modifier
        .fillMaxWidth()
        .alpha(
          when {
            !active -> 0.72f
            submitting -> 0.85f
            else -> 1f
          },
        )
        .focusProperties { canFocus = interactive },
    ) {
      if (surfaceContent != null) {
        surfaceContent()
      } else if (fallback.isNotBlank()) {
        MarkdownContent(fallback, selectable = false)
      }
    }
    if (!interactive) {
      // Intercepts taps and focus on locked/in-flight controls without blocking vertical timeline scroll.
      Box(
        modifier = Modifier
          .matchParentSize()
          .semantics { disabled() }
          .clickable(
            interactionSource = remember { MutableInteractionSource() },
            indication = null,
            onClick = {},
          ),
      )
    }
  }
}

@Composable
private fun ChatA2uiReceiptBar(
  status: String?,
  closeReason: String?,
  receipt: ChatA2uiSubmissionReceipt?,
) {
  val statusColors = LocalStatusColors.current
  val colors = MaterialTheme.colorScheme
  val isSubmitted = receipt != null || status == "submitted"
  val containerColor = if (isSubmitted) statusColors.successSoft else colors.surfaceContainerLow
  val textColor = if (isSubmitted) statusColors.success else colors.onSurfaceVariant
  val receiptSummary = receipt?.summaryText?.takeIf(String::isNotBlank)
  val summary = when {
    receiptSummary != null -> receiptSummary
    isSubmitted -> stringResource(R.string.chat_a2ui_status_submitted)
    closeReason == "superseded" -> stringResource(R.string.chat_a2ui_superseded_receipt)
    else -> stringResource(R.string.chat_a2ui_closed_receipt)
  }
  val clock = receipt?.submittedAtMs?.let { formatReceiptClock(it) }.orEmpty()

  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clip(themedCorners(GeneratedDesignTokens.RadiusSm))
      .background(containerColor)
      .padding(horizontal = 10.dp, vertical = 8.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    if (isSubmitted) {
      ActionIcon(
        R.drawable.action_check_circle,
        color = statusColors.success,
        size = 16.dp,
      )
    }
    Text(
      text = summary,
      style = MaterialTheme.typography.bodySmall,
      fontWeight = FontWeight.Medium,
      color = textColor,
      maxLines = 2,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier.weight(1f),
    )
    if (clock.isNotEmpty()) {
      Text(
        text = clock,
        style = MaterialTheme.typography.labelSmall,
        color = textColor.copy(alpha = 0.85f),
        maxLines = 1,
      )
    }
  }
}
