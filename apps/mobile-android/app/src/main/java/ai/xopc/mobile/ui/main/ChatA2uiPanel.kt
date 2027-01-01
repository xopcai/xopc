package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ChatA2uiSubmissionReceipt
import ai.xopc.mobile.gateway.ChatA2uiSurface
import ai.xopc.mobile.gateway.GatewayHttpException
import ai.xopc.mobile.theme.GeneratedDesignTokens
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import androidx.a2ui.compose.runtime.A2uiComponentReference
import androidx.a2ui.compose.runtime.A2uiComponentScope
import androidx.a2ui.compose.runtime.A2uiComponentState
import androidx.a2ui.compose.runtime.A2uiMessageParser
import androidx.a2ui.compose.runtime.observeA2uiComponentState
import androidx.a2ui.compose.ui.A2uiCatalog
import androidx.a2ui.compose.ui.A2uiComponent
import androidx.a2ui.compose.ui.A2uiMessageProcessor
import androidx.a2ui.compose.ui.catalog.A2uiBasicCatalogV1
import androidx.a2ui.model.catalog.functions.A2uiLocaleProvider
import androidx.a2ui.model.processor.processInput
import androidx.a2ui.model.protocol.A2uiClientErrorMessage
import androidx.a2ui.model.protocol.A2uiClientEventMessage
import android.content.Context
import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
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
import androidx.compose.runtime.key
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
import androidx.compose.ui.semantics.contentDescription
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

internal fun sanitizeA2uiLayoutWeight(rawWeight: Number?): Float? =
  rawWeight?.toFloat()?.takeIf { it.isFinite() && it > 0f }

private val A2uiLayoutItemSpacing = 8.dp
private val A2uiColumnLoadingModifier = Modifier.fillMaxWidth().height(40.dp)
private val A2uiRowLoadingModifier = Modifier.size(64.dp)
private val A2uiRowWeightedLoadingModifier = Modifier.fillMaxWidth().height(64.dp)
private val A2uiListVerticalLoadingModifier = Modifier.fillMaxWidth().height(56.dp)
private val A2uiListHorizontalLoadingModifier = Modifier.fillMaxHeight().width(56.dp)

internal fun createChatA2uiCatalog(context: Context): A2uiCatalog =
  materialA2uiBasicCatalogV1(
    image = MaterialA2uiBasicCatalogV1Defaults.image { _, _, _, _, _ -> },
    video = MaterialA2uiBasicCatalogV1Defaults.video { _, _, _ -> },
    audioPlayer = MaterialA2uiBasicCatalogV1Defaults.audioPlayer { _, _, _, _ -> },
    functions = A2uiBasicCatalogV1.Functions(context.applicationContext, A2uiLocaleProvider.Default),
    row = ChatA2uiRow,
    column = ChatA2uiColumn,
    list = ChatA2uiList,
  )

private fun Modifier.chatA2uiAccessibility(
  attributes: A2uiBasicCatalogV1.AccessibilityAttributes?,
): Modifier {
  val description = listOfNotNull(
    attributes?.label?.takeIf(String::isNotBlank),
    attributes?.description?.takeIf(String::isNotBlank),
  ).joinToString(". ")
  if (description.isEmpty()) return this
  return semantics { contentDescription = description }
}

/**
 * Scroll-container-safe A2UI List renderer.
 *
 * The default `MaterialA2uiBasicCatalogV1List` renders vertical lists as an unbounded `LazyColumn`,
 * which throws `IllegalStateException` whenever an A2UI surface is hosted inside a chat timeline
 * `LazyColumn` or a `verticalScroll` sheet. Vertical lists render as a non-scrollable `Column`,
 * while horizontal lists use `LazyRow` only when width is bounded (and fall back to `Row` when
 * nested in an unbounded horizontal container) with index-disambiguated keys.
 */
private object ChatA2uiList : A2uiBasicCatalogV1.List {
  @Composable
  override fun A2uiComponentScope.TypedContent(
    children: List<A2uiComponentReference>,
    direction: A2uiBasicCatalogV1.List.Direction,
    align: A2uiBasicCatalogV1.List.Align,
    accessibility: A2uiBasicCatalogV1.AccessibilityAttributes?,
    modifier: Modifier,
  ) {
    val itemModifier = when {
      align != A2uiBasicCatalogV1.List.Align.Stretch -> Modifier
      direction == A2uiBasicCatalogV1.List.Direction.Vertical -> Modifier.fillMaxWidth()
      else -> Modifier.fillMaxHeight()
    }
    val listModifier = modifier.chatA2uiAccessibility(accessibility)
    when (direction) {
      A2uiBasicCatalogV1.List.Direction.Vertical -> {
        val horizontalAlignment = when (align) {
          A2uiBasicCatalogV1.List.Align.Start, A2uiBasicCatalogV1.List.Align.Stretch -> Alignment.Start
          A2uiBasicCatalogV1.List.Align.Center -> Alignment.CenterHorizontally
          A2uiBasicCatalogV1.List.Align.End -> Alignment.End
        }
        Column(
          modifier = listModifier,
          verticalArrangement = Arrangement.spacedBy(A2uiLayoutItemSpacing),
          horizontalAlignment = horizontalAlignment,
        ) {
          children.forEachIndexed { index, childRef ->
            key(childRef.id, childRef.baseDataPath, index) {
              ChatA2uiChildItem(
                childState = observeA2uiComponentState(childRef),
                reference = childRef,
                containerModifier = itemModifier,
                contentModifier = itemModifier,
                loadingModifier = A2uiListVerticalLoadingModifier,
                label = "ChatA2uiListItemTransition",
              )
            }
          }
        }
      }
      A2uiBasicCatalogV1.List.Direction.Horizontal -> {
        val verticalAlignment = when (align) {
          A2uiBasicCatalogV1.List.Align.Start, A2uiBasicCatalogV1.List.Align.Stretch -> Alignment.Top
          A2uiBasicCatalogV1.List.Align.Center -> Alignment.CenterVertically
          A2uiBasicCatalogV1.List.Align.End -> Alignment.Bottom
        }
        BoxWithConstraints {
          if (constraints.hasBoundedWidth) {
            LazyRow(
              modifier = listModifier,
              horizontalArrangement = Arrangement.spacedBy(A2uiLayoutItemSpacing),
              verticalAlignment = verticalAlignment,
            ) {
              itemsIndexed(
                items = children,
                key = { index, childRef -> Triple(childRef.id, childRef.baseDataPath, index) },
              ) { _, childRef ->
                ChatA2uiChildItem(
                  childState = observeA2uiComponentState(childRef),
                  reference = childRef,
                  containerModifier = itemModifier,
                  contentModifier = itemModifier,
                  loadingModifier = A2uiListHorizontalLoadingModifier,
                  label = "ChatA2uiListItemTransition",
                )
              }
            }
          } else {
            Row(
              modifier = listModifier,
              horizontalArrangement = Arrangement.spacedBy(A2uiLayoutItemSpacing),
              verticalAlignment = verticalAlignment,
            ) {
              children.forEachIndexed { index, childRef ->
                key(childRef.id, childRef.baseDataPath, index) {
                  ChatA2uiChildItem(
                    childState = observeA2uiComponentState(childRef),
                    reference = childRef,
                    containerModifier = itemModifier,
                    contentModifier = itemModifier,
                    loadingModifier = A2uiListHorizontalLoadingModifier,
                    label = "ChatA2uiListItemTransition",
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

/**
 * Vertically-unbounded-safe A2UI Column renderer.
 *
 * Avoids `ColumnScope.weight(...)` in chat scroll hosts where vertical constraints are infinite
 * (which otherwise collapses weighted / `justify="stretch"` children to 0px and throws on `weight <= 0`).
 */
private object ChatA2uiColumn : A2uiBasicCatalogV1.Column {
  @Composable
  override fun A2uiComponentScope.TypedContent(
    children: List<A2uiComponentReference>,
    justify: A2uiBasicCatalogV1.Column.Justify,
    align: A2uiBasicCatalogV1.Column.Align,
    accessibility: A2uiBasicCatalogV1.AccessibilityAttributes?,
    modifier: Modifier,
  ) {
    val verticalArrangement = when (justify) {
      A2uiBasicCatalogV1.Column.Justify.Start,
      A2uiBasicCatalogV1.Column.Justify.Stretch,
      -> Arrangement.spacedBy(A2uiLayoutItemSpacing, Alignment.Top)
      A2uiBasicCatalogV1.Column.Justify.Center -> Arrangement.spacedBy(A2uiLayoutItemSpacing, Alignment.CenterVertically)
      A2uiBasicCatalogV1.Column.Justify.End -> Arrangement.spacedBy(A2uiLayoutItemSpacing, Alignment.Bottom)
      A2uiBasicCatalogV1.Column.Justify.SpaceBetween -> Arrangement.SpaceBetween
      A2uiBasicCatalogV1.Column.Justify.SpaceAround -> Arrangement.SpaceAround
      A2uiBasicCatalogV1.Column.Justify.SpaceEvenly -> Arrangement.SpaceEvenly
    }
    val horizontalAlignment = when (align) {
      A2uiBasicCatalogV1.Column.Align.Start, A2uiBasicCatalogV1.Column.Align.Stretch -> Alignment.Start
      A2uiBasicCatalogV1.Column.Align.Center -> Alignment.CenterHorizontally
      A2uiBasicCatalogV1.Column.Align.End -> Alignment.End
    }
    val isStretchAlign = align == A2uiBasicCatalogV1.Column.Align.Stretch
    val columnModifier = (if (isStretchAlign) modifier.fillMaxWidth() else modifier)
      .chatA2uiAccessibility(accessibility)
    val childModifier = if (isStretchAlign) Modifier.fillMaxWidth() else Modifier

    Column(
      modifier = columnModifier,
      verticalArrangement = verticalArrangement,
      horizontalAlignment = horizontalAlignment,
    ) {
      children.forEachIndexed { index, childRef ->
        key(childRef.id, childRef.baseDataPath, index) {
          ChatA2uiChildItem(
            childState = observeA2uiComponentState(childRef),
            reference = childRef,
            containerModifier = childModifier,
            contentModifier = Modifier,
            loadingModifier = A2uiColumnLoadingModifier,
            label = "ChatA2uiColumnChildTransition",
          )
        }
      }
    }
  }
}

/**
 * A2UI Row renderer that guards `RowScope.weight(...)` against non-positive or non-finite values.
 */
private object ChatA2uiRow : A2uiBasicCatalogV1.Row {
  @Composable
  override fun A2uiComponentScope.TypedContent(
    children: List<A2uiComponentReference>,
    justify: A2uiBasicCatalogV1.Row.Justify,
    align: A2uiBasicCatalogV1.Row.Align,
    accessibility: A2uiBasicCatalogV1.AccessibilityAttributes?,
    modifier: Modifier,
  ) {
    val horizontalArrangement = when (justify) {
      A2uiBasicCatalogV1.Row.Justify.Start,
      A2uiBasicCatalogV1.Row.Justify.Stretch,
      -> Arrangement.spacedBy(A2uiLayoutItemSpacing, Alignment.Start)
      A2uiBasicCatalogV1.Row.Justify.Center -> Arrangement.spacedBy(A2uiLayoutItemSpacing, Alignment.CenterHorizontally)
      A2uiBasicCatalogV1.Row.Justify.End -> Arrangement.spacedBy(A2uiLayoutItemSpacing, Alignment.End)
      A2uiBasicCatalogV1.Row.Justify.SpaceBetween -> Arrangement.SpaceBetween
      A2uiBasicCatalogV1.Row.Justify.SpaceAround -> Arrangement.SpaceAround
      A2uiBasicCatalogV1.Row.Justify.SpaceEvenly -> Arrangement.SpaceEvenly
    }
    val verticalAlignment = when (align) {
      A2uiBasicCatalogV1.Row.Align.Start, A2uiBasicCatalogV1.Row.Align.Stretch -> Alignment.Top
      A2uiBasicCatalogV1.Row.Align.Center -> Alignment.CenterVertically
      A2uiBasicCatalogV1.Row.Align.End -> Alignment.Bottom
    }
    val isStretchAlign = align == A2uiBasicCatalogV1.Row.Align.Stretch
    val isStretchJustify = justify == A2uiBasicCatalogV1.Row.Justify.Stretch
    val rowModifier = (if (isStretchAlign) modifier.fillMaxHeight() else modifier)
      .chatA2uiAccessibility(accessibility)
    val childBaseModifier = if (isStretchAlign) Modifier.fillMaxHeight() else Modifier

    Row(
      modifier = rowModifier,
      horizontalArrangement = horizontalArrangement,
      verticalAlignment = verticalAlignment,
    ) {
      children.forEachIndexed { index, childRef ->
        key(childRef.id, childRef.baseDataPath, index) {
          val childState = observeA2uiComponentState(childRef)
          val explicitWeight = sanitizeA2uiLayoutWeight(
            (childState as? A2uiComponentState.Success)
              ?.component?.properties?.get(A2uiBasicCatalogV1.WeightProperty),
          )
          val weight = explicitWeight ?: if (isStretchJustify) 1f else null
          val childModifier = if (weight != null) childBaseModifier.weight(weight) else childBaseModifier
          ChatA2uiChildItem(
            childState = childState,
            reference = childRef,
            containerModifier = childModifier,
            contentModifier = Modifier,
            loadingModifier = if (weight != null) A2uiRowWeightedLoadingModifier else A2uiRowLoadingModifier,
            label = "ChatA2uiRowChildTransition",
          )
        }
      }
    }
  }
}

@Composable
private fun ChatA2uiChildItem(
  childState: A2uiComponentState,
  reference: A2uiComponentReference,
  containerModifier: Modifier,
  contentModifier: Modifier,
  loadingModifier: Modifier,
  label: String,
) {
  AnimatedContent(
    targetState = childState,
    modifier = containerModifier,
    label = label,
    contentKey = { state ->
      when (state) {
        is A2uiComponentState.Loading -> "loading"
        is A2uiComponentState.Error -> "error"
        is A2uiComponentState.Success -> reference.id to state.component.type
      }
    },
  ) { state ->
    when (state) {
      is A2uiComponentState.Error -> Text(
        text = state.exception.message?.takeIf(String::isNotBlank) ?: "",
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.error,
        modifier = contentModifier,
      )
      is A2uiComponentState.Loading -> Box(
        modifier = loadingModifier
          .clip(themedCorners(GeneratedDesignTokens.RadiusSm))
          .background(MaterialTheme.colorScheme.surfaceContainerHighest.copy(alpha = 0.55f)),
      )
      is A2uiComponentState.Success -> A2uiComponent(
        component = state.component,
        modifier = contentModifier,
      )
    }
  }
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
    A2uiMessageProcessor(catalogs = listOf(createChatA2uiCatalog(context)))
  }
  var renderFailed by remember(processor) { mutableStateOf(false) }
  // A snapshot replaces the processor. Never compose a previous surface with detached bindings.
  val rendered by key(processor) { processor.activeSurfaces.collectAsState() }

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
        surfaceContent = model?.let { m -> { key(processor) { A2uiSurface(surfaceModel = m) } } },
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
            surfaceContent = model?.let { m -> { key(processor) { A2uiSurface(surfaceModel = m) } } },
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
