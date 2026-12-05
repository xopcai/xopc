package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ConversationSummary
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAbsoluteAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.util.VelocityTracker
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import kotlin.math.abs

internal enum class HorizontalSwipeMoveDecision {
  StartDrag,
  Yield,
  SuppressTapAndContinue,
  Continue,
}

internal fun classifyHorizontalSwipeMove(
  offsetX: Float,
  offsetY: Float,
  touchSlop: Float,
  allowLeft: Boolean,
  allowRight: Boolean,
): HorizontalSwipeMoveDecision {
  val absX = abs(offsetX)
  val absY = abs(offsetY)
  if (absY > touchSlop && absY >= absX) return HorizontalSwipeMoveDecision.Yield
  if (absX >= touchSlop && absX >= absY * 1.25f) {
    if (offsetX < 0f && !allowLeft || offsetX > 0f && !allowRight) {
      return HorizontalSwipeMoveDecision.Yield
    }
    return HorizontalSwipeMoveDecision.StartDrag
  }
  val inAllowedDirection = (offsetX > 0f && allowRight) || (offsetX < 0f && allowLeft)
  if (absX > touchSlop && absX > absY && inAllowedDirection) {
    return HorizontalSwipeMoveDecision.SuppressTapAndContinue
  }
  return HorizontalSwipeMoveDecision.Continue
}

internal class HorizontalSwipeExclusionRegistry {
  private val regions = LinkedHashMap<Any, Rect>()

  fun update(token: Any, rect: Rect) {
    regions[token] = rect
  }

  fun remove(token: Any) {
    regions.remove(token)
  }

  fun contains(rootPoint: Offset): Boolean = regions.values.any { it.contains(rootPoint) }
}

internal val LocalHorizontalSwipeExclusions = staticCompositionLocalOf<HorizontalSwipeExclusionRegistry?> { null }

internal fun Modifier.claimSidebarRightSwipe(active: Boolean): Modifier = composed {
  val registry = LocalHorizontalSwipeExclusions.current ?: return@composed this
  val token = remember { Any() }
  val latestActive by rememberUpdatedState(active)
  var lastBounds by remember { mutableStateOf<Rect?>(null) }
  DisposableEffect(registry, token) {
    onDispose { registry.remove(token) }
  }
  LaunchedEffect(registry, token, active, lastBounds) {
    val bounds = lastBounds
    if (active && bounds != null) registry.update(token, bounds)
    else registry.remove(token)
  }
  onGloballyPositioned { coords ->
    val bounds = if (coords.isAttached) coords.boundsInRoot() else null
    lastBounds = bounds
    if (latestActive && bounds != null) registry.update(token, bounds)
    else registry.remove(token)
  }
}

internal fun Modifier.horizontalSwipe(
  enabled: Boolean = true, leftGestureEdge: Int = 0, rightGestureEdge: Int = 0,
  allowLeft: Boolean = true, allowRight: Boolean = true,
  respectExclusions: Boolean = false,
  onDrag: (Float) -> Unit = {}, onRelease: (Float, Float) -> Unit, onCancel: () -> Unit = {},
): Modifier = if (!enabled) this else composed {
  val currentDrag by rememberUpdatedState(onDrag)
  val currentRelease by rememberUpdatedState(onRelease)
  val currentCancel by rememberUpdatedState(onCancel)
  val exclusions = if (respectExclusions) LocalHorizontalSwipeExclusions.current else null
  var hostRootOffset by remember { mutableStateOf(Offset.Zero) }
  onGloballyPositioned { coords ->
    if (coords.isAttached) hostRootOffset = coords.positionInRoot()
  }.pointerInput(leftGestureEdge, rightGestureEdge, allowLeft, allowRight, exclusions) {
    awaitEachGesture {
      val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
      if (down.position.x < leftGestureEdge || down.position.x > size.width - rightGestureEdge) return@awaitEachGesture
      if (exclusions != null && exclusions.contains(hostRootOffset + down.position)) return@awaitEachGesture
      val tracker = VelocityTracker()
      tracker.addPosition(down.uptimeMillis, down.position)
      var dragging = false
      var suppressedTap = false
      try {
        while (true) {
          val event = awaitPointerEvent(PointerEventPass.Initial)
          val change = event.changes.firstOrNull { it.id == down.id } ?: break
          if (change.isConsumed || event.changes.count { it.pressed } > 1) break
          tracker.addPosition(change.uptimeMillis, change.position)
          val offset = change.position - down.position
          if (!change.pressed) {
            if (dragging) {
              dragging = false
              change.consume()
              currentRelease(offset.x, tracker.calculateVelocity().x)
            } else if (suppressedTap) {
              change.consume()
            }
            break
          }
          if (!dragging) {
            when (classifyHorizontalSwipeMove(offset.x, offset.y, viewConfiguration.touchSlop, allowLeft, allowRight)) {
              HorizontalSwipeMoveDecision.Yield -> break
              HorizontalSwipeMoveDecision.Continue -> continue
              HorizontalSwipeMoveDecision.SuppressTapAndContinue -> {
                suppressedTap = true
                continue
              }
              HorizontalSwipeMoveDecision.StartDrag -> {
                dragging = true
              }
            }
          }
          change.consume()
          currentDrag(offset.x)
        }
      } finally {
        if (dragging) currentCancel()
      }
    }
  }
}

@Stable
internal class ChatSidebarState {
  var open by mutableStateOf(false)
  var dragFraction by mutableStateOf<Float?>(null)
  val settled = Animatable(0f)
  val visible: Boolean get() = open || dragFraction != null || settled.value > 0f
  val progress: Float get() = dragFraction ?: settled.value
}

@Composable
internal fun ChatSidebar(
  state: ChatSidebarState,
  width: Dp,
  creatingConversation: Boolean,
  onClose: () -> Unit,
  onSearch: () -> Unit,
  recentConversations: List<ConversationSummary>,
  selectedConversationId: String?,
  nextOffset: Int?,
  loading: Boolean,
  loadError: Boolean,
  onLoadMore: () -> Unit,
  onRetry: () -> Unit,
  onRecent: (String) -> Unit,
  onHistory: () -> Unit,
  onSettings: () -> Unit,
  onMore: () -> Unit,
  onNew: () -> Unit,
) {
  val listState = rememberLazyListState()
  val motionAllowed = rememberMotionAllowed()
  LaunchedEffect(state.open, state.dragFraction != null, motionAllowed) {
    val fraction = state.dragFraction
    if (fraction != null) return@LaunchedEffect
    val target = if (state.open) 1f else 0f
    val duration = xopcMotionDuration(XopcMotionTokens.StandardMs, motionAllowed)
    if (duration == 0) state.settled.snapTo(target)
    else state.settled.animateTo(target, tween(duration, easing = XopcMotionTokens.StandardEasing))
  }
  if (!state.visible) return

  val scheme = MaterialTheme.colorScheme
  val dismissLabel = stringResource(R.string.assistant_close)
  val density = LocalDensity.current
  val widthPx = with(density) { width.toPx() }
  val closeDistance = with(density) { 96.dp.toPx() }
  val flickDistance = with(density) { 24.dp.toPx() }
  val flickVelocity = with(density) { 550.dp.toPx() }
  val scope = rememberCoroutineScope()
  val settleDrag: (Boolean) -> Unit = { close ->
    state.dragFraction?.let { fraction ->
      scope.launch {
        state.settled.snapTo(fraction)
        if (close) onClose()
        state.dragFraction = null
      }
    }
  }

  Box(
    Modifier
      .fillMaxSize()
      .horizontalSwipe(
        enabled = state.open && widthPx > 0f,
        allowRight = false,
        onDrag = { state.dragFraction = (1f + it / widthPx).coerceIn(0f, 1f) },
        onRelease = { distance, speed ->
          settleDrag(
            -distance >= minOf(widthPx * 0.32f, closeDistance) ||
              -distance >= flickDistance && -speed >= flickVelocity,
          )
        },
        onCancel = { settleDrag(false) },
      ),
  ) {
    Box(
      Modifier
        .matchParentSize()
        .graphicsLayer { alpha = state.progress }
        .background(Color.Black.copy(alpha = 0.40f))
        .then(
          if (state.open) {
            Modifier
              .clickable(role = Role.Button, onClick = onClose)
              .semantics { contentDescription = dismissLabel }
              .testTag("chat-sidebar-scrim")
          } else {
            Modifier
          },
        ),
    )
    Column(
      Modifier
        .align(BiasAbsoluteAlignment(-1f, 0f))
        .width(width)
        .fillMaxHeight()
        .graphicsLayer { translationX = (state.progress - 1f) * size.width }
        .background(scheme.surface)
        .then(
          if (state.open) {
            Modifier.pointerInput(Unit) {
              awaitPointerEventScope { while (true) awaitPointerEvent() }
            }
          } else {
            Modifier.semantics { hideFromAccessibility() }
          },
        )
        .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Vertical))
        .padding(horizontal = 14.dp)
        .testTag("chat-sidebar"),
    ) {
      Row(
        Modifier
          .fillMaxWidth()
          .padding(start = 12.dp, top = 6.dp, bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(0.dp),
      ) {
        Text(
          stringResource(R.string.tab_conversations),
          Modifier.weight(1f),
          style = MaterialTheme.typography.titleLarge,
          fontWeight = FontWeight.SemiBold,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        SidebarIcon(R.string.sidebar_all_conversations, R.drawable.sidebar_history, "chat-sidebar-history", onClick = onHistory)
        SidebarIcon(R.string.tab_more, R.drawable.chat_dock_more, "chat-sidebar-more", onClick = onMore)
        IconButton(
          onClick = onClose,
          modifier = Modifier
            .size(44.dp)
            .testTag("chat-sidebar-close")
            .background(scheme.surfaceContainer, CircleShape),
        ) {
          Icon(
            painterResource(R.drawable.action_close),
            dismissLabel,
            Modifier.size(22.dp),
            tint = scheme.onSurface,
          )
        }
      }

      LazyColumn(
        Modifier.weight(1f).fillMaxWidth().testTag("chat-sidebar-list"),
        state = listState,
        verticalArrangement = Arrangement.spacedBy(2.dp),
        contentPadding = PaddingValues(bottom = 12.dp),
      ) {
        val pinned = recentConversations.filter { it.status == "pinned" }
        if (pinned.isNotEmpty()) {
          item("pinned-heading") { SidebarSectionHeader(R.string.conversations_pinned) }
          items(pinned, key = { it.id }) { row ->
            SidebarConversationRow(row, row.id == selectedConversationId, onRecent)
          }
        }
        item("recent-heading") { SidebarSectionHeader(R.string.conversations_recent) }
        items(recentConversations.filterNot { it.status == "pinned" }, key = { it.id }) { row ->
          SidebarConversationRow(row, row.id == selectedConversationId, onRecent)
        }
        when {
          loading -> item("loading") {
            Box(Modifier.fillMaxWidth().height(44.dp).testTag("chat-sidebar-loading"),
              contentAlignment = Alignment.Center) {
              CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
            }
          }
          loadError -> item("retry") {
            SidebarRow(R.string.conversations_more_error, R.drawable.action_clock,
              "chat-sidebar-retry", onClick = onRetry)
          }
          nextOffset != null -> item("load-more-$nextOffset") {
            LaunchedEffect(state.open, nextOffset) {
              if (state.open) onLoadMore()
            }
            SidebarRow(R.string.conversations_load_more, R.drawable.action_clock,
              "chat-sidebar-load-more", onClick = onLoadMore)
          }
          recentConversations.isEmpty() -> item("empty") {
            Text(stringResource(R.string.sidebar_no_conversations),
              Modifier.padding(horizontal = 10.dp, vertical = 12.dp), color = scheme.onSurfaceVariant)
          }
        }
      }

      Row(
        Modifier.fillMaxWidth().padding(vertical = 8.dp).testTag("chat-sidebar-toolbar"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        val newChatLabel = stringResource(R.string.assistant_action_new_chat)
        Surface(
          onClick = onNew,
          enabled = !creatingConversation,
          shape = CircleShape,
          color = scheme.primaryContainer,
          contentColor = if (creatingConversation) scheme.onSurfaceVariant else scheme.primary,
          modifier = Modifier.testTag("chat-sidebar-new").semantics {
            contentDescription = newChatLabel
          },
        ) {
          Row(
            Modifier.heightIn(min = 44.dp).padding(horizontal = 14.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Icon(painterResource(R.drawable.sidebar_compose), null, Modifier.size(20.dp))
            Text(stringResource(R.string.assistant_new_action), style = MaterialTheme.typography.labelLarge)
          }
        }
        Spacer(Modifier.weight(1f))
        Row(Modifier.background(scheme.surfaceContainerLow, CircleShape).padding(horizontal = 4.dp)) {
          SidebarIcon(R.string.conversations_search, R.drawable.sidebar_search, "chat-sidebar-search", onClick = onSearch)
          SidebarIcon(R.string.settings_title, R.drawable.sidebar_settings, "chat-sidebar-settings", onClick = onSettings)
        }
      }
    }
  }
}

@Composable
private fun SidebarIcon(
  @StringRes label: Int,
  @DrawableRes drawable: Int,
  tag: String,
  onClick: () -> Unit,
) {
  IconButton(onClick = onClick, modifier = Modifier.size(44.dp).testTag(tag)) {
    Icon(
      painterResource(drawable),
      stringResource(label),
      Modifier.size(22.dp),
      tint = MaterialTheme.colorScheme.onSurface,
    )
  }
}

@Composable
private fun SidebarSectionHeader(@StringRes title: Int) {
  Text(
    text = stringResource(title),
    style = MaterialTheme.typography.labelMedium,
    fontWeight = FontWeight.SemiBold,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
    modifier = Modifier.padding(start = 10.dp, end = 10.dp, top = 6.dp, bottom = 4.dp),
  )
}

@Composable
private fun SidebarRow(
  @StringRes label: Int,
  @DrawableRes icon: Int,
  tag: String,
  onClick: () -> Unit,
) {
  Row(
    Modifier
      .fillMaxWidth()
      .heightIn(min = 46.dp)
      .clip(MaterialTheme.shapes.small)
      .clickable(role = Role.Button, onClick = onClick)
      .padding(horizontal = 10.dp)
      .testTag(tag),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
      Icon(
        painterResource(icon),
        null,
        Modifier.size(21.dp),
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
    Text(
      stringResource(label),
      Modifier.weight(1f),
      style = MaterialTheme.typography.bodyLarge,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      color = MaterialTheme.colorScheme.onSurface,
    )
  }
}


@Composable
private fun SidebarConversationRow(
  conversation: ConversationSummary,
  isSelected: Boolean,
  onOpen: (String) -> Unit,
) {
  Text(
    conversation.title.ifBlank { stringResource(R.string.assistant_action_new_chat) },
    style = MaterialTheme.typography.bodyMedium,
    maxLines = 1,
    overflow = TextOverflow.Ellipsis,
    modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp)
      .clip(MaterialTheme.shapes.small)
      .background(if (isSelected) MaterialTheme.colorScheme.primaryContainer else Color.Transparent)
      .clickable(role = Role.Button) { onOpen(conversation.id) }
      .semantics { selected = isSelected }
      .padding(horizontal = 12.dp, vertical = 12.dp)
      .testTag("chat-sidebar-conversation-${conversation.id}"),
  )
}
