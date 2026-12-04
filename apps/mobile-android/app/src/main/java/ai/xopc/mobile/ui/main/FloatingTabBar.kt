package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.SpaceSummary
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalChatColors
import android.graphics.Bitmap
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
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
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal val FLOATING_TAB_BAR_HEIGHT: Dp = 54.dp
internal val FLOATING_TAB_BAR_TOP_PADDING: Dp = 2.dp
internal val FLOATING_TAB_BAR_COMPOSER_GAP: Dp = 6.dp
internal val FLOATING_TAB_BAR_BOTTOM_MARGIN: Dp = 0.dp
internal val FLOATING_TAB_BAR_TOTAL_INSET: Dp = FLOATING_TAB_BAR_HEIGHT + FLOATING_TAB_BAR_TOP_PADDING + FLOATING_TAB_BAR_BOTTOM_MARGIN + FLOATING_TAB_BAR_COMPOSER_GAP

internal fun floatingPillSurfaceColor(scheme: ColorScheme): Color = scheme.surface

/**
 * Floating pill bottom navigation bar with 5 core slots (Ada, Conversations, Workbench, Notes, Library).
 * Designed with >=44dp touch targets, borderless pill surface matching chat input, and active capsule highlight.
 */
@Composable
internal fun FloatingTabBar(
  selectedTab: MobileTab,
  onSelectTab: (MobileTab) -> Unit,
  assistantName: String?,
  assistantAvatar: Bitmap?,
  assistantAppearance: String,
  assistantUnread: Int,
  assistantActive: Boolean,
  conversationsUnread: Int = 0,
  conversationsActive: Boolean = false,
  workbenchAttention: Int,
  notesPendingRecording: Boolean,
  tabs: List<MobileTab> = MobileTab.coreTabs,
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
  val adaLabel = assistantName?.trim()?.takeIf { it.isNotEmpty() } ?: stringResource(R.string.tab_ada_fallback)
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
      .padding(horizontal = 12.dp)
      .padding(top = FLOATING_TAB_BAR_TOP_PADDING, bottom = FLOATING_TAB_BAR_BOTTOM_MARGIN),
    contentAlignment = Alignment.Center,
  ) {
    val maxPillWidth = when {
      tabs.size <= 2 -> 224.dp
      tabs.size == 3 -> 316.dp
      tabs.size == 4 -> 392.dp
      else -> 440.dp
    }
    Surface(
      shape = CircleShape,
      color = pillColor,
      modifier = Modifier
        .fillMaxWidth()
        .widthIn(max = maxPillWidth)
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
        val adaUnreadDesc = if (assistantUnread > 0) {
          pluralStringResource(R.plurals.assistant_unread_messages, assistantUnread, assistantUnread)
        } else null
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
              label = adaLabel,
              isSelected = selectedTab == MobileTab.Ada,
              tag = "floating-tab-ada",
              badgeCount = assistantUnread,
              badgeFill = scheme.primary,
              badgeTextColor = scheme.onPrimary,
              badgeTag = "floating-tab-ada-badge",
              badgeContentDescription = adaUnreadDesc,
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
                extent = 19.dp,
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
                painter = painterResource(R.drawable.tab_conversations),
                contentDescription = null,
                tint = if (selected) scheme.primary else scheme.onSurfaceVariant,
                modifier = Modifier.size(18.dp),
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
              badgeContentDescription = null,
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
                painter = painterResource(R.drawable.tab_progress),
                contentDescription = null,
                tint = if (selected) scheme.primary else scheme.onSurfaceVariant,
                modifier = Modifier.size(18.dp),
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
  val capsuleColor = if (isSelected) scheme.primaryContainer else Color.Transparent
  val textColor = if (isSelected) scheme.primary else scheme.onSurfaceVariant
  val interaction = remember { MutableInteractionSource() }

  Box(
    modifier = modifier
      .heightIn(min = 44.dp)
      .clip(CircleShape)
      .background(capsuleColor)
      .combinedClickable(
        interactionSource = interaction,
        indication = null,
        role = Role.Tab,
        onClick = onClick,
        onLongClick = onLongClick,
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
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 6.dp, vertical = 3.dp),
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
        textAlign = TextAlign.Center,
        maxLines = 1,
        softWrap = false,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier
          .fillMaxWidth()
          .widthIn(max = 80.dp),
      )
    }
  }
}
