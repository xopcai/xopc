package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.InAppMessageBannerItem
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.themedCorners
import android.graphics.Bitmap
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.roundToInt

internal val FLOATING_TAB_BAR_HEIGHT: Dp = 54.dp
internal val FLOATING_TAB_BAR_TOP_PADDING: Dp = 2.dp
internal val FLOATING_TAB_BAR_COMPOSER_GAP: Dp = 6.dp
internal val FLOATING_TAB_BAR_BOTTOM_MARGIN: Dp = 0.dp
internal val FLOATING_TAB_BAR_FADE_HEIGHT: Dp = 24.dp
internal val FLOATING_TAB_BAR_TOTAL_INSET: Dp = FLOATING_TAB_BAR_HEIGHT + FLOATING_TAB_BAR_TOP_PADDING + FLOATING_TAB_BAR_BOTTOM_MARGIN + FLOATING_TAB_BAR_COMPOSER_GAP

/** Smoothly dissolves scrollable content at its bottom edge into the floating tab bar without a solid backdrop block. */
internal fun Modifier.floatingTabBottomEdgeFade(
  enabled: Boolean = true,
  fadeHeight: Dp = FLOATING_TAB_BAR_FADE_HEIGHT,
  bottomClearance: Dp = 0.dp,
): Modifier = if (!enabled) this else this
  .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
  .drawWithContent {
    drawContent()
    val clearancePx = bottomClearance.toPx().coerceIn(0f, size.height)
    val fadeEndY = (size.height - clearancePx).coerceAtLeast(0f)
    val fadeStartY = (fadeEndY - fadeHeight.toPx()).coerceAtLeast(0f)
    if (fadeEndY > fadeStartY) {
      drawRect(
        brush = Brush.verticalGradient(
          0f to Color.Black,
          0.45f to Color.Black.copy(alpha = 0.72f),
          0.85f to Color.Black.copy(alpha = 0.16f),
          1f to Color.Transparent,
          startY = fadeStartY,
          endY = fadeEndY,
        ),
        topLeft = Offset(0f, fadeStartY),
        size = Size(size.width, fadeEndY - fadeStartY),
        blendMode = BlendMode.DstIn,
      )
    }
    if (clearancePx > 0f) {
      drawRect(
        color = Color.Transparent,
        topLeft = Offset(0f, fadeEndY),
        size = Size(size.width, size.height - fadeEndY),
        blendMode = BlendMode.DstIn,
      )
    }
  }

internal fun floatingPillSurfaceColor(scheme: ColorScheme): Color = scheme.surface

/**
 * Floating pill bottom navigation bar with 5 core slots (Ada, Conversations, Workbench, Notes, Library).
 * Designed with >=44dp touch targets, borderless pill surface matching chat input, and active capsule highlight.
 */
@Composable
internal fun FloatingTabBar(
  selectedTab: MobileTab,
  onSelectTab: (MobileTab) -> Unit,
  personalName: String?,
  personalAvatar: Bitmap?,
  personalAppearance: String,
  personalUnread: Int,
  personalActive: Boolean,
  conversationsUnread: Int = 0,
  conversationsActive: Boolean = false,
  workbenchAttention: Int,
  notesPendingRecording: Boolean,
  modifier: Modifier = Modifier,
) {
  val scheme = MaterialTheme.colorScheme
  val chatColors = LocalChatColors.current
  val attentionColors = LocalAttentionColors.current
  val haptics = LocalHapticFeedback.current
  val barLabel = stringResource(R.string.tab_bar_description)
  val adaLabel = personalName?.trim()?.takeIf { it.isNotEmpty() } ?: stringResource(R.string.tab_ada_fallback)
  val conversationsLabel = stringResource(R.string.tab_conversations)
  val workbenchLabel = stringResource(R.string.tab_workbench)
  val notesLabel = stringResource(R.string.tab_notes)
  val libraryLabel = stringResource(R.string.library_title)
  val pendingRecordingDescription = stringResource(R.string.notes_pending_recording_indicator)

  // Borderless opaque pill surface matching the chat composer background.
  val pillColor = floatingPillSurfaceColor(scheme)

  Box(
    modifier = modifier
      .fillMaxWidth()
      .navigationBarsPadding()
      .padding(horizontal = 12.dp)
      .padding(top = FLOATING_TAB_BAR_TOP_PADDING, bottom = FLOATING_TAB_BAR_BOTTOM_MARGIN),
    contentAlignment = Alignment.Center,
  ) {
    Surface(
      shape = CircleShape,
      color = pillColor,
      modifier = Modifier
        .fillMaxWidth()
        .widthIn(max = 440.dp)
        .height(FLOATING_TAB_BAR_HEIGHT)
        .semantics { contentDescription = barLabel }
        .testTag("floating-tab-bar"),
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 4.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(2.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        val adaUnreadDesc = if (personalUnread > 0) {
          pluralStringResource(R.plurals.personal_unread_messages, personalUnread, personalUnread)
        } else null
        FloatingTabSlot(
          label = adaLabel,
          isSelected = selectedTab == MobileTab.Ada,
          tag = "floating-tab-ada",
          badgeCount = personalUnread,
          badgeFill = scheme.primary,
          badgeTextColor = scheme.onPrimary,
          badgeTag = "floating-tab-ada-badge",
          badgeContentDescription = adaUnreadDesc,
          showDot = personalActive && personalUnread == 0,
          dotColor = chatColors.action,
          dotTag = "floating-tab-ada-active-dot",
          dotDescription = null,
          onClick = {
            haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            onSelectTab(MobileTab.Ada)
          },
          modifier = Modifier.weight(1f),
        ) { selected ->
          PersonalAgentAvatar(
            avatar = personalAvatar,
            appearance = personalAppearance,
            extent = 19.dp,
            active = selected || personalActive,
          )
        }

        val conversationsUnreadDesc = when {
          conversationsUnread > 0 -> pluralStringResource(
            R.plurals.conversations_unread_messages, conversationsUnread, conversationsUnread
          )
          conversationsActive -> stringResource(R.string.conversations_active_run_desc)
          else -> null
        }
        FloatingTabSlot(
          label = conversationsLabel,
          isSelected = selectedTab == MobileTab.Conversations,
          tag = "floating-tab-conversations",
          badgeCount = conversationsUnread,
          badgeFill = scheme.primary,
          badgeTextColor = scheme.onPrimary,
          badgeTag = "floating-tab-conversations-badge",
          badgeContentDescription = conversationsUnreadDesc,
          showDot = conversationsActive && conversationsUnread == 0,
          dotColor = chatColors.action,
          dotTag = "floating-tab-conversations-active-dot",
          dotDescription = null,
          onClick = {
            haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            onSelectTab(MobileTab.Conversations)
          },
          modifier = Modifier.weight(1f),
        ) { selected ->
          Icon(
            painter = painterResource(R.drawable.tab_conversations),
            contentDescription = null,
            tint = if (selected) scheme.primary else scheme.onSurfaceVariant,
            modifier = Modifier.size(18.dp),
          )
        }

        FloatingTabSlot(
          label = workbenchLabel,
          isSelected = selectedTab == MobileTab.Workbench,
          tag = "floating-tab-workbench",
          badgeCount = workbenchAttention,
          badgeFill = attentionColors.fill,
          badgeTextColor = attentionColors.foreground,
          badgeTag = "floating-tab-workbench-badge",
          badgeContentDescription = null,
          showDot = false,
          dotColor = attentionColors.foreground,
          dotTag = null,
          dotDescription = null,
          onClick = {
            haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            onSelectTab(MobileTab.Workbench)
          },
          modifier = Modifier.weight(1f),
        ) { selected ->
          Icon(
            painter = painterResource(R.drawable.tab_progress),
            contentDescription = null,
            tint = if (selected) scheme.primary else scheme.onSurfaceVariant,
            modifier = Modifier.size(18.dp),
          )
        }

        FloatingTabSlot(
          label = notesLabel,
          isSelected = selectedTab == MobileTab.Notes,
          tag = "floating-tab-notes",
          badgeCount = 0,
          badgeFill = scheme.primary,
          badgeTextColor = scheme.onPrimary,
          badgeTag = null,
          badgeContentDescription = null,
          showDot = notesPendingRecording,
          dotColor = scheme.error,
          dotTag = "floating-tab-notes-dot",
          dotDescription = pendingRecordingDescription,
          onClick = {
            haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            onSelectTab(MobileTab.Notes)
          },
          modifier = Modifier.weight(1f),
        ) { selected ->
          Icon(
            painter = painterResource(R.drawable.tab_notes),
            contentDescription = null,
            tint = if (selected) scheme.primary else scheme.onSurfaceVariant,
            modifier = Modifier.size(18.dp),
          )
        }

        FloatingTabSlot(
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
          onClick = {
            haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            onSelectTab(MobileTab.Library)
          },
          modifier = Modifier.weight(1f),
        ) { selected ->
          Icon(
            painter = painterResource(R.drawable.action_folder),
            contentDescription = null,
            tint = if (selected) scheme.primary else scheme.onSurfaceVariant,
            modifier = Modifier.size(18.dp),
          )
        }
      }
    }
  }
}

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
  modifier: Modifier = Modifier,
  icon: @Composable (selected: Boolean) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val capsuleColor = if (isSelected) scheme.primaryContainer else Color.Transparent
  val textColor = if (isSelected) scheme.primary else scheme.onSurfaceVariant
  val interaction = remember { MutableInteractionSource() }

  Box(
    modifier = modifier
      .heightIn(min = 44.dp)
      .clip(CircleShape)
      .background(capsuleColor)
      .clickable(
        interactionSource = interaction,
        indication = null,
        role = Role.Tab,
        onClick = onClick,
      )
      .semantics {
        selected = isSelected
        if (badgeContentDescription != null) {
          contentDescription = "$label, $badgeContentDescription"
        }
      }
      .testTag(tag),
    contentAlignment = Alignment.Center,
  ) {
    Column(
      horizontalAlignment = Alignment.CenterHorizontally,
      verticalArrangement = Arrangement.spacedBy(1.dp),
      modifier = Modifier.padding(horizontal = 2.dp, vertical = 3.dp),
    ) {
      Box(contentAlignment = Alignment.TopEnd) {
        Box(Modifier.size(20.dp), contentAlignment = Alignment.Center) {
          icon(isSelected)
        }
        if (badgeCount > 0) {
          val badgeMod = Modifier
            .offset(x = 8.dp, y = (-4).dp)
            .background(badgeFill, CircleShape)
            .padding(horizontal = 4.dp, vertical = 1.dp)
            .let { m -> if (badgeTag != null) m.testTag(badgeTag) else m }
          Text(
            text = if (badgeCount > 99) "99+" else badgeCount.toString(),
            color = badgeTextColor,
            fontSize = 10.sp,
            lineHeight = 12.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            modifier = badgeMod,
          )
        } else if (showDot) {
          val dotMod = Modifier
            .offset(x = 3.dp, y = (-1).dp)
            .size(7.dp)
            .clip(CircleShape)
            .background(dotColor)
            .let { m -> if (dotTag != null) m.testTag(dotTag) else m }
            .let { m ->
              if (dotDescription != null) m.semantics { contentDescription = dotDescription } else m
            }
          Box(dotMod)
        }
      }
      Text(
        text = label,
        color = textColor,
        fontSize = 10.sp,
        lineHeight = 12.sp,
        fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
        maxLines = 1,
        softWrap = false,
        overflow = TextOverflow.Ellipsis,
      )
    }
  }
}

@Composable
internal fun InAppMessageBanner(
  banner: InAppMessageBannerItem,
  personalAvatar: Bitmap?,
  personalAppearance: String,
  onClick: () -> Unit,
  onDismiss: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val scheme = MaterialTheme.colorScheme
  var dragOffsetY by remember(banner.id) { mutableFloatStateOf(0f) }
  Box(
    modifier = modifier
      .fillMaxWidth()
      .statusBarsPadding()
      .padding(horizontal = 16.dp, vertical = 8.dp),
    contentAlignment = Alignment.TopCenter,
  ) {
    Surface(
      shape = themedCorners(20),
      color = scheme.surface,
      modifier = Modifier
        .fillMaxWidth()
        .widthIn(max = 420.dp)
        .offset { IntOffset(0, dragOffsetY.roundToInt().coerceAtMost(0)) }
        .pointerInput(banner.id) {
          detectVerticalDragGestures(
            onVerticalDrag = { _, dragAmount ->
              dragOffsetY = (dragOffsetY + dragAmount).coerceAtMost(0f)
            },
            onDragEnd = {
              if (dragOffsetY < -36f) onDismiss() else dragOffsetY = 0f
            },
            onDragCancel = { dragOffsetY = 0f },
          )
        }
        .clip(themedCorners(20))
        .clickable(onClick = onClick)
        .testTag("in-app-message-banner"),
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 14.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        if (banner.domain == "ada") {
          PersonalAgentAvatar(
            avatar = personalAvatar,
            appearance = personalAppearance,
            extent = 32.dp,
            active = true,
          )
        } else {
          Box(
            modifier = Modifier
              .size(32.dp)
              .clip(CircleShape)
              .background(scheme.primaryContainer),
            contentAlignment = Alignment.Center,
          ) {
            Icon(
              painter = painterResource(R.drawable.tab_conversations),
              contentDescription = null,
              tint = scheme.primary,
              modifier = Modifier.size(16.dp),
            )
          }
        }
        Column(
          modifier = Modifier.weight(1f),
          verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
          Text(
            text = banner.title,
            style = MaterialTheme.typography.titleSmall,
            color = scheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
          Text(
            text = banner.previewText.ifBlank { stringResource(R.string.in_app_banner_fallback_body) },
            style = MaterialTheme.typography.bodySmall,
            color = scheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
        if (banner.unreadCount > 0) {
          Text(
            text = if (banner.unreadCount > 99) "99+" else banner.unreadCount.toString(),
            color = scheme.onPrimary,
            fontSize = 11.sp,
            lineHeight = 13.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
            modifier = Modifier
              .background(scheme.primary, CircleShape)
              .padding(horizontal = 6.dp, vertical = 2.dp),
          )
        }
      }
    }
  }
}
