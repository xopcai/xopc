package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.SpaceSummary
import ai.xopc.mobile.theme.LocalChatColors
import android.graphics.Bitmap
import android.os.Build
import android.view.HapticFeedbackConstants
import android.view.View
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsHoveredAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.sin
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.hapticfeedback.HapticFeedback
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInRoot
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.onClick
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException

private val FLOATING_TAB_ITEM_HEIGHT = 44.dp
private val FLOATING_TAB_PILL_WIDTH = 60.dp
internal val FLOATING_TAB_BAR_HEIGHT: Dp = 46.dp
internal val FLOATING_TAB_BAR_TOP_PADDING: Dp = 2.dp
internal val FLOATING_TAB_BAR_COMPOSER_GAP: Dp = 6.dp
internal val FLOATING_TAB_BAR_BOTTOM_MARGIN: Dp = 0.dp
internal val FLOATING_TAB_BAR_TOTAL_INSET: Dp = FLOATING_TAB_BAR_HEIGHT + FLOATING_TAB_BAR_TOP_PADDING + FLOATING_TAB_BAR_BOTTOM_MARGIN + FLOATING_TAB_BAR_COMPOSER_GAP

internal fun floatingPillSurfaceColor(scheme: ColorScheme): Color = scheme.surface

/**
 * Icon-only navigation with accessible labels and at least 44dp touch targets.
 * Selection, hover, and press share the same capsule.
 */
@Composable
internal fun FloatingTabBar(
  selectedTab: MobileTab,
  onSelectTab: (MobileTab) -> Unit,
  assistantAvatar: Bitmap?,
  assistantAppearance: String,
  assistantUnread: Int,
  assistantActive: Boolean,
  assistantAvatarLoading: Boolean = false,
  conversationsUnread: Int = 0,
  conversationsActive: Boolean = false,
  tabs: List<MobileTab> = MobileTab.primaryTabs,
  spaces: List<SpaceSummary> = emptyList(),
  spaceLabels: Map<String, String> = emptyMap(),
  onLongPressTab: ((MobileTab) -> Unit)? = null,
  swipeClearController: UnreadSwipeClearController? = null,
  onClearUnread: ((MobileTab) -> Unit)? = null,
  bottomFooter: (@Composable () -> Unit)? = null,
  modifier: Modifier = Modifier,
) {
  val scheme = MaterialTheme.colorScheme
  val chatColors = LocalChatColors.current
  val haptics = LocalHapticFeedback.current
  val spacesById = remember(spaces) { spaces.associateBy { it.extensionId } }
  val barLabel = stringResource(R.string.tab_bar_description)
  val conversationsLabel = stringResource(R.string.tab_conversations)
  val notesLabel = stringResource(R.string.tab_notes)
  val automationsLabel = stringResource(R.string.progress_automations)
  val libraryLabel = stringResource(R.string.library_title)
  val clearUnreadActionLabel = stringResource(R.string.unread_swipe_a11y_clear)

  Column(
    modifier = modifier
      .fillMaxWidth()
      .drawBehind {
        val shieldTopY = (FLOATING_TAB_BAR_TOP_PADDING + FLOATING_TAB_BAR_HEIGHT / 2)
          .toPx()
          .coerceIn(0f, size.height)
        if (shieldTopY > 0f) {
          drawRect(
            brush = Brush.verticalGradient(
              0f to scheme.background.copy(alpha = 0f),
              0.35f to scheme.background.copy(alpha = 0.24f),
              0.72f to scheme.background.copy(alpha = 0.76f),
              1f to scheme.background,
              startY = 0f,
              endY = shieldTopY,
            ),
            topLeft = Offset.Zero,
            size = Size(size.width, shieldTopY),
          )
        }
        if (size.height > shieldTopY) {
          drawRect(
            color = scheme.background,
            topLeft = Offset(0f, shieldTopY),
            size = Size(size.width, size.height - shieldTopY),
          )
        }
      }
      .navigationBarsPadding()
      .padding(horizontal = ROOT_DOCK_HORIZONTAL_PADDING)
      .padding(top = FLOATING_TAB_BAR_TOP_PADDING, bottom = FLOATING_TAB_BAR_BOTTOM_MARGIN),
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    val motionAllowed = rememberMotionAllowed()
    val rawSelectedIndex = tabs.indexOf(selectedTab)
    val hasSelectedTab = rawSelectedIndex >= 0
    val selectedIndex = rawSelectedIndex.coerceAtLeast(0)
    val tabCount = tabs.size.coerceAtLeast(1)
    val animatedTabIndex = remember { Animatable(selectedIndex.toFloat()) }
    var lastTargetIndex by remember { mutableStateOf(selectedIndex) }
    var spanDistance by remember { mutableStateOf(0f) }
    LaunchedEffect(rawSelectedIndex, motionAllowed) {
      if (!hasSelectedTab) {
        spanDistance = 0f
      } else if (!motionAllowed) {
        spanDistance = 0f
        lastTargetIndex = selectedIndex
        animatedTabIndex.snapTo(selectedIndex.toFloat())
      } else if (selectedIndex != lastTargetIndex) {
        spanDistance = abs(selectedIndex - animatedTabIndex.value).coerceAtLeast(1f)
        lastTargetIndex = selectedIndex
        animatedTabIndex.animateTo(
          targetValue = selectedIndex.toFloat(),
          animationSpec = XopcMotionTokens.standardSpring(),
        )
        spanDistance = 0f
      }
    }
    val pillFillColor = scheme.primaryContainer
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .height(FLOATING_TAB_BAR_HEIGHT)
        .semantics { contentDescription = barLabel }
        .testTag("floating-tab-bar")
        .padding(horizontal = 4.dp)
        .drawBehind {
          if (!hasSelectedTab) return@drawBehind
          val gapPx = 2.dp.toPx()
          val totalGaps = (tabCount - 1).coerceAtLeast(0) * gapPx
          val slotWidth = ((size.width - totalGaps) / tabCount).coerceAtLeast(0f)
          val basePillWidth = minOf(FLOATING_TAB_PILL_WIDTH.toPx(), slotWidth)
          val current = animatedTabIndex.value.coerceIn(0f, (tabCount - 1).toFloat())
          val travelProgress = if (spanDistance > 0.01f) {
            (1f - (abs(selectedIndex - current) / spanDistance)).coerceIn(0f, 1f)
          } else 0f
          val stretchFactor = 1f + (sin(travelProgress * PI).toFloat() * 0.10f)
          val pillWidth = (basePillWidth * stretchFactor).coerceAtMost(size.width)
          val pillHeight = FLOATING_TAB_ITEM_HEIGHT.toPx().coerceAtMost(size.height)
          val visualIndex = if (layoutDirection == LayoutDirection.Rtl) (tabCount - 1) - current else current
          val centerX = visualIndex * (slotWidth + gapPx) + slotWidth / 2f
          val left = (centerX - pillWidth / 2f).coerceIn(0f, (size.width - pillWidth).coerceAtLeast(0f))
          val top = (size.height - pillHeight) / 2f
          drawRoundRect(
            color = pillFillColor,
            topLeft = Offset(left, top),
            size = Size(pillWidth, pillHeight),
            cornerRadius = CornerRadius(pillHeight / 2f, pillHeight / 2f),
          )
        },
      horizontalArrangement = Arrangement.spacedBy(2.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      val assistantStatus = when {
        assistantUnread > 0 -> pluralStringResource(
          R.plurals.assistant_unread_messages, assistantUnread, assistantUnread
        )
        assistantActive -> stringResource(R.string.assistant_running)
        else -> null
      }
      val conversationsUnreadDesc = when {
        conversationsUnread > 0 -> pluralStringResource(
          R.plurals.conversations_unread_messages, conversationsUnread, conversationsUnread
        )
        conversationsActive -> stringResource(R.string.conversations_active_run_desc)
        else -> null
      }

      for (tab in tabs) {
        when (tab) {
          MobileTab.Ada -> FloatingTabSlot(
            label = stringResource(R.string.p0_tab_assistant),
            isSelected = selectedTab == MobileTab.Ada,
            tag = "floating-tab-ada",
            badgeCount = assistantUnread,
            badgeFill = scheme.primary,
            badgeTextColor = scheme.onPrimary,
            badgeTag = "floating-tab-ada-badge",
            badgeContentDescription = assistantStatus,
            showDot = assistantActive && assistantUnread == 0,
            dotColor = chatColors.action,
            dotTag = "floating-tab-ada-active-dot",
            dotDescription = null,
            onClick = { onSelectTab(MobileTab.Ada) },
            onLongClick = onLongPressTab?.let { handler ->
              {
                haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
                handler(MobileTab.Ada)
              }
            },
            tab = MobileTab.Ada,
            swipeClearController = swipeClearController,
            onClearUnread = onClearUnread?.let { handler -> { handler(MobileTab.Ada) } },
            clearUnreadActionLabel = clearUnreadActionLabel,
            modifier = Modifier.weight(1f),
          ) { selected ->
            AssistantAvatar(
              avatar = assistantAvatar,
              appearance = assistantAppearance,
              extent = 22.dp,
              active = selected || assistantActive,
              loading = assistantAvatarLoading,
            )
          }

          MobileTab.Conversations -> FloatingTabSlot(
            label = conversationsLabel,
            isSelected = selectedTab == MobileTab.Conversations,
            tag = "floating-tab-conversations",
            badgeCount = conversationsUnread,
            badgeFill = scheme.primary,
            badgeTextColor = scheme.onPrimary,
            badgeTag = "floating-tab-conversations-badge",
            badgeContentDescription = conversationsUnreadDesc,
            showDot = false,
            dotColor = chatColors.action,
            dotTag = null,
            dotDescription = null,
            onClick = { onSelectTab(MobileTab.Conversations) },
            onLongClick = onLongPressTab?.let { handler ->
              {
                haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
                handler(MobileTab.Conversations)
              }
            },
            tab = MobileTab.Conversations,
            swipeClearController = swipeClearController,
            onClearUnread = onClearUnread?.let { handler -> { handler(MobileTab.Conversations) } },
            clearUnreadActionLabel = clearUnreadActionLabel,
            modifier = Modifier.weight(1f),
          ) { selected ->
            Icon(
              painter = painterResource(R.drawable.chat_dock_conversations),
              contentDescription = null,
              tint = if (selected) scheme.primary else scheme.onSurfaceVariant,
              modifier = Modifier.size(22.dp),
            )
          }

          MobileTab.Notes -> FloatingTabSlot(
            label = notesLabel,
            isSelected = selectedTab == MobileTab.Notes,
            tag = "floating-tab-notes",
            badgeCount = 0,
            badgeFill = scheme.primary,
            badgeTextColor = scheme.onPrimary,
            badgeTag = null,
            badgeContentDescription = null,
            showDot = false,
            dotColor = scheme.error,
            dotTag = null,
            dotDescription = null,
            onClick = { onSelectTab(MobileTab.Notes) },
            onLongClick = onLongPressTab?.let { handler ->
              {
                haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
                handler(MobileTab.Notes)
              }
            },
            modifier = Modifier.weight(1f),
          ) { selected ->
            Icon(
              painter = painterResource(R.drawable.chat_dock_notes),
              contentDescription = null,
              tint = if (selected) scheme.primary else scheme.onSurfaceVariant,
              modifier = Modifier.size(22.dp),
            )
          }

          MobileTab.Automations -> FloatingTabSlot(
            label = automationsLabel,
            isSelected = selectedTab == MobileTab.Automations,
            tag = "floating-tab-automations",
            badgeCount = 0,
            badgeFill = scheme.primary,
            badgeTextColor = scheme.onPrimary,
            badgeTag = null,
            badgeContentDescription = null,
            showDot = false,
            dotColor = scheme.primary,
            dotTag = null,
            dotDescription = null,
            onClick = { onSelectTab(MobileTab.Automations) },
            onLongClick = onLongPressTab?.let { handler ->
              {
                haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
                handler(MobileTab.Automations)
              }
            },
            modifier = Modifier.weight(1f),
          ) { selected ->
            Icon(
              painter = painterResource(R.drawable.more_automations),
              contentDescription = null,
              tint = if (selected) scheme.primary else scheme.onSurfaceVariant,
              modifier = Modifier.size(21.dp),
            )
          }

          MobileTab.Library -> FloatingTabSlot(
            label = libraryLabel,
            isSelected = selectedTab == MobileTab.Library,
            tag = "floating-tab-library",
            badgeCount = 0,
            badgeFill = scheme.primary,
            badgeTextColor = scheme.onPrimary,
            badgeTag = null,
            badgeContentDescription = null,
            showDot = false,
            dotColor = scheme.primary,
            dotTag = null,
            dotDescription = null,
            onClick = { onSelectTab(MobileTab.Library) },
            onLongClick = onLongPressTab?.let { handler ->
              {
                haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
                handler(MobileTab.Library)
              }
            },
            modifier = Modifier.weight(1f),
          ) { selected ->
            Icon(
              painter = painterResource(R.drawable.chat_dock_library),
              contentDescription = null,
              tint = if (selected) scheme.primary else scheme.onSurfaceVariant,
              modifier = Modifier.size(22.dp),
            )
          }

          MobileTab.More -> FloatingTabSlot(
            label = stringResource(R.string.tab_more),
            isSelected = selectedTab == MobileTab.More,
            tag = "floating-tab-more",
            badgeCount = 0,
            badgeFill = scheme.primary,
            badgeTextColor = scheme.onPrimary,
            badgeTag = null,
            badgeContentDescription = null,
            showDot = false,
            dotColor = scheme.primary,
            dotTag = null,
            dotDescription = null,
            onClick = { onSelectTab(MobileTab.More) },
            onLongClick = null,
            modifier = Modifier.weight(1f),
          ) { selected ->
            Icon(
              painter = painterResource(R.drawable.chat_dock_more),
              contentDescription = null,
              tint = if (selected) scheme.primary else scheme.onSurfaceVariant,
              modifier = Modifier.size(22.dp),
            )
          }

          is MobileTab.PinnedSpace -> {
            val space = spacesById[tab.spaceId] ?: spaces.firstOrNull { it.id == tab.spaceId }
            val spaceTitle = BottomTabLayoutEditor.tabDisplayLabel(
              space?.name ?: spaceLabels[tab.spaceId],
              fallback = tab.spaceId,
            )
            FloatingTabSlot(
              label = spaceTitle,
              isSelected = selectedTab == tab,
              tag = "floating-tab-space-${tab.spaceId}",
              badgeCount = 0,
              badgeFill = scheme.primary,
              badgeTextColor = scheme.onPrimary,
              badgeTag = null,
              badgeContentDescription = null,
              showDot = false,
              dotColor = scheme.primary,
              dotTag = null,
              dotDescription = null,
              onClick = { onSelectTab(tab) },
              onLongClick = onLongPressTab?.let { handler ->
                {
                  haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
                  handler(tab)
                }
              },
              modifier = Modifier.weight(1f),
            ) { _ ->
              SpaceAppIcon(
                iconUrl = space?.iconUrl,
                icon = space?.icon,
                label = spaceTitle,
                seed = tab.spaceId,
                size = 20.dp,
                cornerRadius = 6.dp,
              )
            }
          }
        }
      }
    }
    bottomFooter?.invoke()
  }
}

private fun triggerThresholdHaptic(view: View, haptics: HapticFeedback) {
  if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
    view.performHapticFeedback(HapticFeedbackConstants.CONFIRM)
  } else {
    haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
  }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun FloatingTabSlot(
  label: String,
  isSelected: Boolean,
  tag: String,
  badgeCount: Int,
  badgeFill: Color,
  badgeTextColor: Color,
  badgeTag: String?,
  badgeContentDescription: String?,
  showDot: Boolean,
  dotColor: Color,
  dotTag: String?,
  dotDescription: String?,
  onClick: () -> Unit,
  onLongClick: (() -> Unit)? = null,
  tab: MobileTab? = null,
  swipeClearController: UnreadSwipeClearController? = null,
  onClearUnread: (() -> Unit)? = null,
  clearUnreadActionLabel: String? = null,
  modifier: Modifier = Modifier,
  icon: @Composable (selected: Boolean) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val haptics = LocalHapticFeedback.current
  val view = LocalView.current
  val motionAllowed = rememberMotionAllowed()
  val interaction = remember { MutableInteractionSource() }
  val hovered by interaction.collectIsHoveredAsState()
  val pressed by interaction.collectIsPressedAsState()
  val supportsSwipeClear = tab != null && UnreadSwipeClearGeometry.supportsSwipeClear(tab)
  val canSwipeClearUnread = supportsSwipeClear && badgeCount > 0 && swipeClearController != null && onClearUnread != null
  var pointerPressed by remember(tab, canSwipeClearUnread) { mutableStateOf(false) }

  val currentOnClick by rememberUpdatedState(onClick)
  val currentBadgeCount by rememberUpdatedState(badgeCount)
  val currentOnClearUnread by rememberUpdatedState(onClearUnread)
  val currentMotionAllowed by rememberUpdatedState(motionAllowed)

  val highlightAlpha by animateFloatAsState(
    targetValue = if (hovered || pressed || pointerPressed) 0.08f else 0f,
    animationSpec = tween(XopcMotionTokens.MicroMs, easing = XopcMotionTokens.StandardEasing),
    label = "tab highlight",
  )

  val isBurstBounceActive = tab != null && swipeClearController != null &&
    swipeClearController.activeTab == tab &&
    swipeClearController.phase == UnreadSwipeClearPhase.Burst
  val targetIconScale = if (tab != null && swipeClearController != null) {
    swipeClearController.iconScaleFor(tab)
  } else 1f
  val animatedIconScale by animateFloatAsState(
    targetValue = targetIconScale,
    animationSpec = tween(
      durationMillis = xopcMotionDuration(XopcMotionTokens.MicroMs, motionAllowed),
      easing = XopcMotionTokens.StandardEasing,
    ),
    label = "tab icon scale",
  )
  val effectiveIconScale = if (isBurstBounceActive) {
    swipeClearController.iconBurstScale.value
  } else {
    animatedIconScale
  }
  val badgeDetached = tab != null && swipeClearController?.isBadgeDetached(tab) == true

  val gestureModifier = if (canSwipeClearUnread) {
    Modifier
      .pointerInput(tab, canSwipeClearUnread, swipeClearController) {
        awaitEachGesture {
          val down = awaitFirstDown(requireUnconsumed = false)
          val pointerId = down.id
          val downPos = down.position
          var lastPos = downPos
          val pressSlopPx = UnreadSwipeClearGeometry.PRESS_CANCEL_SLOP_DP.dp.toPx()
          swipeClearController.beginPress(tab)
          pointerPressed = true

          var releasedBeforeArm = false
          var cancelledBeforeArm = false

          val waitResult = withTimeoutOrNull(UnreadSwipeClearGeometry.ARM_DELAY_MS) {
            while (true) {
              val event = awaitPointerEvent()
              val change = event.changes.firstOrNull { it.id == pointerId } ?: break
              lastPos = change.position
              if (!change.pressed) {
                if (!change.isConsumed) {
                  change.consume()
                  releasedBeforeArm = true
                } else {
                  cancelledBeforeArm = true
                }
                break
              }
              if ((change.position - downPos).getDistance() > pressSlopPx) {
                cancelledBeforeArm = true
                break
              }
            }
          }

          if (waitResult != null) {
            pointerPressed = false
            swipeClearController.cancelPressIfMatching(tab)
            if (releasedBeforeArm && !cancelledBeforeArm) {
              currentOnClick()
            }
            return@awaitEachGesture
          }

          val armOrigin = lastPos
          val armed = swipeClearController.arm(
            tab = tab,
            densityPx = density,
            badgeCount = currentBadgeCount,
            motionAllowed = currentMotionAllowed,
          )
          if (!armed) {
            pointerPressed = false
            return@awaitEachGesture
          }

          var prevPhase = swipeClearController.phase
          var pointerCancelled = false
          try {
            while (true) {
              val event = awaitPointerEvent()
              val change = event.changes.firstOrNull { it.id == pointerId }
              if (change == null) {
                pointerCancelled = true
                break
              }
              if (!change.pressed) {
                change.consume()
                break
              }
              change.consume()
              swipeClearController.updateDrag(
                deltaPx = change.position - armOrigin,
                densityPx = density,
                motionAllowed = currentMotionAllowed,
              )
              val nextPhase = swipeClearController.phase
              if (prevPhase != UnreadSwipeClearPhase.ThresholdReached &&
                nextPhase == UnreadSwipeClearPhase.ThresholdReached
              ) {
                triggerThresholdHaptic(view, haptics)
              }
              prevPhase = nextPhase
            }
          } catch (ce: CancellationException) {
            pointerPressed = false
            if (swipeClearController.phase != UnreadSwipeClearPhase.Burst) {
              swipeClearController.cancelAndReset()
            }
            throw ce
          }

          pointerPressed = false
          if (pointerCancelled) {
            swipeClearController.cancelAndReset()
          } else {
            val committed = swipeClearController.release(
              liveBadgeCount = currentBadgeCount,
              motionAllowed = currentMotionAllowed,
            )
            if (committed) {
              currentOnClearUnread?.invoke()
            }
          }
        }
      }
      .semantics {
        role = Role.Tab
        selected = isSelected
        val status = badgeContentDescription ?: dotDescription
        contentDescription = if (status == null) label else "$label, $status"
        onClick(label = null) {
          currentOnClick()
          true
        }
        if (clearUnreadActionLabel != null) {
          customActions = listOf(
            CustomAccessibilityAction(clearUnreadActionLabel) {
              currentOnClearUnread?.invoke()
              true
            },
          )
        }
      }
  } else {
    Modifier
      .combinedClickable(
        interactionSource = interaction,
        indication = null,
        role = Role.Tab,
        onClick = onClick,
        onLongClick = onLongClick,
      )
      .semantics {
        selected = isSelected
        val status = badgeContentDescription ?: dotDescription
        contentDescription = if (status == null) label else "$label, $status"
        if (supportsSwipeClear && badgeCount > 0 && clearUnreadActionLabel != null && onClearUnread != null) {
          customActions = listOf(
            CustomAccessibilityAction(clearUnreadActionLabel) {
              currentOnClearUnread?.invoke()
              true
            },
          )
        }
      }
  }

  Box(
    modifier = modifier
      .height(FLOATING_TAB_ITEM_HEIGHT)
      .then(gestureModifier)
      .testTag(tag),
    contentAlignment = Alignment.Center,
  ) {
    Box(
      Modifier.widthIn(max = FLOATING_TAB_PILL_WIDTH).fillMaxWidth().height(FLOATING_TAB_ITEM_HEIGHT)
        .background(scheme.onSurface.copy(alpha = highlightAlpha), CircleShape),
    )
    Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
      Box(
        modifier = Modifier.graphicsLayer {
          scaleX = effectiveIconScale
          scaleY = effectiveIconScale
        },
        contentAlignment = Alignment.Center,
      ) {
        icon(isSelected)
      }
      if (badgeCount > 0) {
        Text(
          text = if (badgeCount > 99) "99+" else badgeCount.toString(),
          color = badgeTextColor,
          fontSize = 10.sp,
          lineHeight = 12.sp,
          fontWeight = FontWeight.SemiBold,
          maxLines = 1,
          modifier = Modifier
            .align(Alignment.TopEnd)
            .offset(x = 13.dp, y = (-4).dp)
            .onGloballyPositioned { coords ->
              if (supportsSwipeClear && swipeClearController != null) {
                val topLeft = coords.positionInRoot()
                swipeClearController.updateAnchor(
                  tab,
                  Offset(
                    topLeft.x + coords.size.width / 2f,
                    topLeft.y + coords.size.height / 2f,
                  ),
                )
              }
            }
            .graphicsLayer { alpha = if (badgeDetached) 0f else 1f }
            .background(badgeFill, CircleShape)
            .padding(horizontal = 4.dp, vertical = 1.dp)
            .let { if (badgeTag != null) it.testTag(badgeTag) else it }
            .clearAndSetSemantics {},
        )
      } else if (showDot) {
        val dotReveal = remember { Animatable(if (motionAllowed) 0f else 1f) }
        LaunchedEffect(showDot, motionAllowed) {
          val duration = xopcMotionDuration(XopcMotionTokens.MicroMs, motionAllowed)
          if (duration > 0) {
            dotReveal.animateTo(1f, tween(duration, easing = XopcMotionTokens.StandardEasing))
          } else {
            dotReveal.snapTo(1f)
          }
        }
        Box(
          Modifier
            .align(Alignment.TopEnd)
            .offset(x = 4.dp, y = (-2).dp)
            .graphicsLayer {
              alpha = dotReveal.value
              scaleX = 0.6f + 0.4f * dotReveal.value
              scaleY = 0.6f + 0.4f * dotReveal.value
            }
            .size(7.dp)
            .clip(CircleShape)
            .background(dotColor)
            .let { if (dotTag != null) it.testTag(dotTag) else it },
        )
      }
    }
  }
}
