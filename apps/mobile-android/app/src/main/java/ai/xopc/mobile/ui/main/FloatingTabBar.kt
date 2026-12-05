package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.SpaceSummary
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalChatColors
import android.graphics.Bitmap
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsHoveredAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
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
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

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
  conversationsUnread: Int = 0,
  conversationsActive: Boolean = false,
  workbenchAttention: Int,
  notesPendingRecording: Boolean,
  tabs: List<MobileTab> = MobileTab.primaryTabs,
  spaces: List<SpaceSummary> = emptyList(),
  spaceLabels: Map<String, String> = emptyMap(),
  onLongPressTab: ((MobileTab) -> Unit)? = null,
  modifier: Modifier = Modifier,
) {
  val scheme = MaterialTheme.colorScheme
  val chatColors = LocalChatColors.current
  val attentionColors = LocalAttentionColors.current
  val haptics = LocalHapticFeedback.current
  val spacesById = remember(spaces) { spaces.associateBy { it.extensionId } }
  val barLabel = stringResource(R.string.tab_bar_description)
  val conversationsLabel = stringResource(R.string.tab_conversations)
  val workbenchLabel = stringResource(R.string.tab_progress)
  val notesLabel = stringResource(R.string.tab_notes)
  val libraryLabel = stringResource(R.string.library_title)
  val pendingRecordingDescription = stringResource(R.string.notes_pending_recording_indicator)

  Box(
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
    contentAlignment = Alignment.Center,
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .height(FLOATING_TAB_BAR_HEIGHT)
        .semantics { contentDescription = barLabel }
        .testTag("floating-tab-bar")
        .padding(horizontal = 4.dp),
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
            onClick = {
              haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
              onSelectTab(MobileTab.Ada)
            },
            onLongClick = onLongPressTab?.let { handler ->
              {
                haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                handler(MobileTab.Ada)
              }
            },
            modifier = Modifier.weight(1f),
          ) { selected ->
            AssistantAvatar(
              avatar = assistantAvatar,
              appearance = assistantAppearance,
              extent = 22.dp,
              active = selected || assistantActive,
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
            showDot = conversationsActive && conversationsUnread == 0,
            dotColor = chatColors.action,
            dotTag = "floating-tab-conversations-active-dot",
            dotDescription = null,
            onClick = {
              haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
              onSelectTab(MobileTab.Conversations)
            },
            onLongClick = onLongPressTab?.let { handler ->
              {
                haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                handler(MobileTab.Conversations)
              }
            },
            modifier = Modifier.weight(1f),
          ) { selected ->
            Icon(
              painter = painterResource(R.drawable.chat_dock_conversations),
              contentDescription = null,
              tint = if (selected) scheme.primary else scheme.onSurfaceVariant,
              modifier = Modifier.size(22.dp),
            )
          }

          MobileTab.Workbench -> FloatingTabSlot(
            label = workbenchLabel,
            isSelected = selectedTab == MobileTab.Workbench,
            tag = "floating-tab-workbench",
            badgeCount = workbenchAttention,
            badgeFill = attentionColors.fill,
            badgeTextColor = attentionColors.foreground,
            badgeTag = "floating-tab-workbench-badge",
            badgeContentDescription = if (workbenchAttention > 0) {
              stringResource(R.string.progress_attention_count, workbenchAttention)
            } else null,
            showDot = false,
            dotColor = attentionColors.foreground,
            dotTag = null,
            dotDescription = null,
            onClick = {
              haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
              onSelectTab(MobileTab.Workbench)
            },
            onLongClick = onLongPressTab?.let { handler ->
              {
                haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                handler(MobileTab.Workbench)
              }
            },
            modifier = Modifier.weight(1f),
          ) { selected ->
            Icon(
              painter = painterResource(R.drawable.chat_dock_progress),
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
            showDot = notesPendingRecording,
            dotColor = scheme.error,
            dotTag = "floating-tab-notes-dot",
            dotDescription = pendingRecordingDescription,
            onClick = {
              haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
              onSelectTab(MobileTab.Notes)
            },
            onLongClick = onLongPressTab?.let { handler ->
              {
                haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                handler(MobileTab.Notes)
              }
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
            onClick = {
              haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
              onSelectTab(MobileTab.Library)
            },
            onLongClick = onLongPressTab?.let { handler ->
              {
                haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                handler(MobileTab.Library)
              }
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
            onClick = {
              haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
              onSelectTab(MobileTab.More)
            },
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
              onClick = {
                haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                onSelectTab(tab)
              },
              onLongClick = onLongPressTab?.let { handler ->
                {
                  haptics.performHapticFeedback(HapticFeedbackType.LongPress)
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
  modifier: Modifier = Modifier,
  icon: @Composable (selected: Boolean) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val interaction = remember { MutableInteractionSource() }
  val hovered by interaction.collectIsHoveredAsState()
  val pressed by interaction.collectIsPressedAsState()
  val highlightAlpha by animateFloatAsState(
    targetValue = if (hovered || pressed) 0.08f else 0f,
    animationSpec = tween(XopcMotionTokens.MicroMs, easing = XopcMotionTokens.StandardEasing),
    label = "tab highlight",
  )
  val selectionFill = if (isSelected) scheme.primaryContainer else Color.Transparent

  Box(
    modifier = modifier
      .height(FLOATING_TAB_ITEM_HEIGHT)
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
      }
      .testTag(tag),
    contentAlignment = Alignment.Center,
  ) {
    Box(
      Modifier.widthIn(max = FLOATING_TAB_PILL_WIDTH).fillMaxWidth().height(FLOATING_TAB_ITEM_HEIGHT)
        .background(scheme.onSurface.copy(alpha = highlightAlpha).compositeOver(selectionFill), CircleShape),
    )
    Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
      icon(isSelected)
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
            .background(badgeFill, CircleShape)
            .padding(horizontal = 4.dp, vertical = 1.dp)
            .let { if (badgeTag != null) it.testTag(badgeTag) else it }
            .clearAndSetSemantics {},
        )
      } else if (showDot) {
        Box(
          Modifier
            .align(Alignment.TopEnd)
            .offset(x = 4.dp, y = (-2).dp)
            .size(7.dp)
            .clip(CircleShape)
            .background(dotColor)
            .let { if (dotTag != null) it.testTag(dotTag) else it },
        )
      }
    }
  }
}
