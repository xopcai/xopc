package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalChatColors
import android.graphics.Bitmap
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.shape.RoundedCornerShape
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
  personalName: String?,
  personalAvatar: Bitmap?,
  personalAppearance: String,
  personalUnread: Int,
  personalActive: Boolean,
  conversationsUnread: Int = 0,
  conversationsActive: Boolean = false,
  workbenchAttention: Int,
  notesPendingRecording: Boolean,
  tabs: List<MobileTab> = MobileTab.coreTabs,
  spaceLabels: Map<String, String> = emptyMap(),
  onLongPressTab: ((MobileTab) -> Unit)? = null,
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
      .background(scheme.background)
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
              onLongClick = onLongPressTab?.let { handler ->
                {
                  haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                  handler(MobileTab.Ada)
                }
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
              val spaceTitle = spaceLabels[tab.spaceId] ?: tab.spaceId
              val (badgeBg, badgeFg) = BottomTabLayoutEditor.spaceBadgeColors(tab.spaceId, scheme)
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
              ) { selected ->
                Box(
                  modifier = Modifier
                    .size(19.dp)
                    .clip(RoundedCornerShape(6.dp))
                    .background(if (selected) scheme.primary else badgeBg),
                  contentAlignment = Alignment.Center,
                ) {
                  Text(
                    text = spaceTitle.take(1).ifBlank { "A" },
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Bold,
                    color = if (selected) scheme.onPrimary else badgeFg,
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
