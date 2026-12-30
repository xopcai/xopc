package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ReplaceableMobileTab
import ai.xopc.mobile.gateway.SpaceSummary
import ai.xopc.mobile.gateway.SpacesLayout
import ai.xopc.mobile.theme.LocalAttentionColors
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun SpaceDragDropDock(
  draggedSpace: SpaceSummary,
  visibleTabs: List<MobileTab>,
  spaceLabels: Map<String, String>,
  layout: SpacesLayout,
  installedExtensionIds: Set<String>,
  hoveredTab: MobileTab?,
  hoveringUnpinZone: Boolean,
  isDraggedPinned: Boolean,
  onSlotPositioned: (MobileTab, Rect) -> Unit,
  onUnpinZonePositioned: (Rect) -> Unit,
  modifier: Modifier = Modifier,
  spaces: List<SpaceSummary> = emptyList(),
) {
  val scheme = MaterialTheme.colorScheme
  val spacesById = remember(spaces) { spaces.associateBy { it.extensionId } }

  fun nativeLabel(tab: ReplaceableMobileTab): String = when (tab) {
    ReplaceableMobileTab.Conversations -> "对话"
    ReplaceableMobileTab.Notes -> "笔记"
    ReplaceableMobileTab.Automations -> "自动化"
    ReplaceableMobileTab.Library -> "资料库"
  }

  val attention = LocalAttentionColors.current
  val (calloutText, calloutBg, calloutFg) = when {
    hoveringUnpinZone && isDraggedPinned -> Triple(
      "松手取消「${draggedSpace.name}」的底栏固定",
      scheme.errorContainer,
      scheme.error,
    )
    hoveredTab == null -> Triple(
      if (isDraggedPinned) "拖到另一应用可互换位置，或拖到上方取消固定" else "拖到下方底栏槽位即可固定",
      scheme.surface,
      scheme.onSurfaceVariant,
    )
    else -> when (val outcome = BottomTabLayoutEditor.evaluateDrop(layout, draggedSpace.extensionId, hoveredTab, installedExtensionIds)) {
      BottomTabDropOutcome.LockedAda -> Triple("Ada 永久锁定在第 1 位", scheme.surfaceVariant, scheme.onSurfaceVariant)
      BottomTabDropOutcome.SameSlot -> Triple("「${draggedSpace.name}」已在底栏，可拖到上方取消固定", scheme.surfaceVariant, scheme.onSurfaceVariant)
      is BottomTabDropOutcome.PinReplacingNative -> Triple("松手固定 ·「${nativeLabel(outcome.nativeTab)}」将移至侧栏顶部", scheme.primaryContainer, scheme.primary)
      is BottomTabDropOutcome.ReplacePinned -> Triple("松手替换「${spaceLabels[outcome.existingExtensionId] ?: outcome.existingExtensionId}」", scheme.primaryContainer, scheme.primary)
      BottomTabDropOutcome.SwapPinned -> Triple("松手互换两个应用的位置", scheme.primaryContainer, scheme.primary)
      BottomTabDropOutcome.SlotsFull -> Triple("已满 2 个应用，请拖到已有应用槽位替换", attention.fill, attention.foreground)
      BottomTabDropOutcome.Unpin -> Triple("松手取消底栏固定", scheme.errorContainer, scheme.error)
    }
  }

  Column(
    modifier = modifier
      .fillMaxWidth()
      .navigationBarsPadding()
      .padding(horizontal = 14.dp)
      .padding(bottom = 22.dp)
      .testTag("spaces-drag-drop-dock"),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(10.dp),
  ) {
    if (isDraggedPinned) {
      Surface(
        shape = CircleShape,
        color = if (hoveringUnpinZone) scheme.error else scheme.errorContainer,
        modifier = Modifier
          .scale(if (hoveringUnpinZone) 1.05f else 1f)
          .onGloballyPositioned { onUnpinZonePositioned(it.boundsInWindow()) },
      ) {
        Text(
          text = "拖到此处取消底栏固定",
          style = MaterialTheme.typography.labelMedium,
          fontWeight = FontWeight.SemiBold,
          color = if (hoveringUnpinZone) scheme.onError else scheme.error,
          modifier = Modifier.padding(horizontal = 16.dp, vertical = 9.dp),
        )
      }
    }

    Surface(
      shape = CircleShape,
      color = calloutBg,
    ) {
      Text(
        text = calloutText,
        style = MaterialTheme.typography.labelMedium,
        fontWeight = FontWeight.SemiBold,
        color = calloutFg,
        modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp),
      )
    }

    Surface(
      shape = CircleShape,
      color = scheme.surfaceContainerHigh,
      modifier = Modifier.fillMaxWidth().widthIn(max = 440.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        visibleTabs.forEach { tab ->
          val isHovered = hoveredTab == tab
          val outcome = BottomTabLayoutEditor.evaluateDrop(layout, draggedSpace.extensionId, tab, installedExtensionIds)
          val acceptsDrop = outcome is BottomTabDropOutcome.PinReplacingNative ||
            outcome is BottomTabDropOutcome.ReplacePinned ||
            outcome is BottomTabDropOutcome.SwapPinned
          val highlight = isHovered && acceptsDrop
          val slotSpace = (tab as? MobileTab.PinnedSpace)?.let {
            spacesById[it.spaceId] ?: spaces.firstOrNull { s -> s.id == it.spaceId }
          }
          val title = when (tab) {
            MobileTab.Ada -> "Ada"
            MobileTab.Conversations -> "对话"
            MobileTab.Notes -> "笔记"
            MobileTab.Automations -> "自动化"
            MobileTab.Library -> "资料库"
            MobileTab.More -> "更多"
            is MobileTab.PinnedSpace -> BottomTabLayoutEditor.tabDisplayLabel(
              slotSpace?.name ?: spaceLabels[tab.spaceId],
              fallback = tab.spaceId,
            )
          }

          Box(
            modifier = Modifier
              .weight(1f)
              .heightIn(min = 48.dp)
              .scale(if (highlight) 1.07f else 1f)
              .alpha(if (tab == MobileTab.Ada) 0.55f else if (acceptsDrop) 1f else 0.72f)
              .clip(CircleShape)
              .background(if (highlight) scheme.primaryContainer else if (isHovered) scheme.surfaceVariant else Color.Transparent)
              .then(if (highlight) Modifier.border(1.5.dp, scheme.primary, CircleShape) else Modifier)
              .onGloballyPositioned { onSlotPositioned(tab, it.boundsInWindow()) }
              .padding(horizontal = 6.dp, vertical = 4.dp),
            contentAlignment = Alignment.Center,
          ) {
            Column(
              modifier = Modifier.fillMaxWidth(),
              horizontalAlignment = Alignment.CenterHorizontally,
              verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
              DockSlotIcon(tab, title, highlight, slotSpace)
              Text(
                text = title,
                fontSize = 10.sp,
                lineHeight = 12.sp,
                fontWeight = if (isHovered) FontWeight.Bold else FontWeight.Medium,
                color = if (tab == MobileTab.Ada) scheme.onSurfaceVariant else if (highlight) scheme.primary else scheme.onSurface,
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
      }
    }
  }
}

@Composable
internal fun SpaceDragPreviewPill(space: SpaceSummary, modifier: Modifier = Modifier) {
  val scheme = MaterialTheme.colorScheme
  val displayName = BottomTabLayoutEditor.tabDisplayLabel(space.name, fallback = space.extensionId)
  Surface(
    shape = CircleShape,
    color = scheme.surfaceContainerHigh,
    modifier = modifier,
  ) {
    Row(
      modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      SpaceAppIcon(
        iconUrl = space.iconUrl,
        icon = space.icon,
        label = displayName,
        seed = space.extensionId.ifBlank { space.id },
        size = 26.dp,
        cornerRadius = 8.dp,
      )
      Text(
        text = displayName,
        style = MaterialTheme.typography.labelLarge,
        fontWeight = FontWeight.SemiBold,
        maxLines = 1,
        softWrap = false,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.widthIn(max = 180.dp),
      )
    }
  }
}

@Composable
private fun DockSlotIcon(tab: MobileTab, label: String, highlight: Boolean, space: SpaceSummary? = null) {
  val scheme = MaterialTheme.colorScheme
  val tint = if (highlight) scheme.primary else scheme.onSurfaceVariant
  when (tab) {
    MobileTab.Ada -> Icon(painterResource(R.drawable.action_capabilities), null, Modifier.size(17.dp), tint = tint)
    MobileTab.Conversations -> Icon(painterResource(R.drawable.tab_conversations), null, Modifier.size(17.dp), tint = tint)
    MobileTab.Notes -> Icon(painterResource(R.drawable.chat_dock_notes), null, Modifier.size(18.dp), tint = tint)
    MobileTab.Automations -> Icon(painterResource(R.drawable.more_automations), null, Modifier.size(17.dp), tint = tint)
    MobileTab.Library -> Icon(painterResource(R.drawable.chat_dock_library), null, Modifier.size(18.dp), tint = tint)
    MobileTab.More -> Icon(painterResource(R.drawable.action_capabilities), null, Modifier.size(18.dp), tint = tint)
    is MobileTab.PinnedSpace -> {
      SpaceAppIcon(
        iconUrl = space?.iconUrl,
        icon = space?.icon,
        label = label,
        seed = tab.spaceId,
        size = 20.dp,
        cornerRadius = 6.dp,
      )
    }
  }
}
