package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.ReplaceableMobileTab
import ai.xopc.mobile.gateway.SpaceMobilePinEntry
import ai.xopc.mobile.gateway.SpaceScheduleResolver
import ai.xopc.mobile.gateway.SpaceSummary
import ai.xopc.mobile.gateway.SpacesLayout
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalStatusColors
import androidx.compose.material3.ColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import java.util.UUID

internal sealed interface BottomTabDropOutcome {
  data object LockedAda : BottomTabDropOutcome
  data object SameSlot : BottomTabDropOutcome
  data class PinReplacingNative(val nativeTab: ReplaceableMobileTab) : BottomTabDropOutcome
  data class ReplacePinned(val slot: Int, val existingExtensionId: String) : BottomTabDropOutcome
  data object SwapPinned : BottomTabDropOutcome
  data object SlotsFull : BottomTabDropOutcome
  data object Unpin : BottomTabDropOutcome
}

internal data class BottomTabEditorRequest(
  val id: String = UUID.randomUUID().toString(),
  val initialSelectedTab: MobileTab? = null,
  val pendingExtensionId: String? = null,
)

internal object BottomTabLayoutEditor {
  const val MAX_PINNED_SPACES: Int = 2

  val defaultReplacementOrder: List<ReplaceableMobileTab> = listOf(
    ReplaceableMobileTab.Library,
    ReplaceableMobileTab.Notes,
    ReplaceableMobileTab.Workbench,
    ReplaceableMobileTab.Conversations,
  )

  fun replaceableTab(tab: MobileTab): ReplaceableMobileTab? = when (tab) {
    MobileTab.Conversations -> ReplaceableMobileTab.Conversations
    MobileTab.Workbench -> ReplaceableMobileTab.Workbench
    MobileTab.Notes -> ReplaceableMobileTab.Notes
    MobileTab.Library -> ReplaceableMobileTab.Library
    MobileTab.Ada, is MobileTab.PinnedSpace -> null
  }

  fun installedExtensionIds(spaces: List<SpaceSummary>): Set<String> =
    spaces.asSequence()
      .filter { it.enabled && it.installationState == "installed" }
      .map { it.extensionId }
      .toSet()

  fun normalizedReplacedTabs(
    existing: List<ReplaceableMobileTab>,
    requiredCount: Int,
  ): List<ReplaceableMobileTab> {
    val clamped = requiredCount.coerceIn(0, MAX_PINNED_SPACES)
    val result = mutableListOf<ReplaceableMobileTab>()
    for (tab in existing) {
      if (result.size >= clamped) break
      if (tab !in result) result.add(tab)
    }
    for (tab in defaultReplacementOrder) {
      if (result.size >= clamped) break
      if (tab !in result) result.add(tab)
    }
    return result
  }

  fun pinSpace(
    layout: SpacesLayout,
    extensionId: String,
    targetSlot: Int? = null,
    displacedNativeTab: ReplaceableMobileTab? = null,
  ): SpacesLayout {
    val sortedPins = layout.mobilePins.sortedBy { it.slot }
    val existingIndex = sortedPins.indexOfFirst { it.extensionId == extensionId }
    if (existingIndex >= 0) {
      if (targetSlot != null && sortedPins.size == 2 && sortedPins[existingIndex].slot != targetSlot) {
        return swapPinnedSpaces(layout)
      }
      return layout
    }

    if (sortedPins.size < MAX_PINNED_SPACES) {
      val slot = targetSlot ?: if (sortedPins.any { it.slot == 0 }) 1 else 0
      val nextPins = (sortedPins.filterNot { it.slot == slot } + SpaceMobilePinEntry(slot = slot, extensionId = extensionId, mode = "fixed"))
        .sortedBy { it.slot }
        .mapIndexed { idx, entry -> entry.copy(slot = idx) }
      val nextReplaced = buildList {
        layout.replacedMobileTabs.filterTo(this) { it != displacedNativeTab }
        if (displacedNativeTab != null) add(displacedNativeTab)
      }
      return layout.copy(
        mobilePins = nextPins,
        replacedMobileTabs = normalizedReplacedTabs(nextReplaced, nextPins.size),
      )
    }

    val replaceSlot = if (targetSlot == 0 || targetSlot == 1) targetSlot else 1
    val nextPins = (sortedPins.filterNot { it.slot == replaceSlot } + SpaceMobilePinEntry(slot = replaceSlot, extensionId = extensionId, mode = "fixed"))
      .sortedBy { it.slot }
      .mapIndexed { idx, entry -> entry.copy(slot = idx) }
    return layout.copy(
      mobilePins = nextPins,
      replacedMobileTabs = normalizedReplacedTabs(layout.replacedMobileTabs, nextPins.size),
    )
  }

  fun unpinSpace(layout: SpacesLayout, extensionId: String): SpacesLayout {
    val remaining = layout.mobilePins
      .sortedBy { it.slot }
      .filterNot { it.extensionId == extensionId }
      .mapIndexed { idx, entry -> entry.copy(slot = idx) }
    return layout.copy(
      mobilePins = remaining,
      replacedMobileTabs = normalizedReplacedTabs(layout.replacedMobileTabs, remaining.size),
    )
  }

  fun swapPinnedSpaces(layout: SpacesLayout): SpacesLayout {
    val sortedPins = layout.mobilePins.sortedBy { it.slot }
    if (sortedPins.size != 2) return layout
    return layout.copy(
      mobilePins = listOf(
        sortedPins[1].copy(slot = 0),
        sortedPins[0].copy(slot = 1),
      ),
    )
  }

  fun restoreRelocatedNativeTab(
    layout: SpacesLayout,
    nativeTab: ReplaceableMobileTab,
    replaceVisibleNativeTab: ReplaceableMobileTab? = null,
  ): SpacesLayout {
    val resolvedReplaced = normalizedReplacedTabs(layout.replacedMobileTabs, layout.mobilePins.size)
    val relocatedIdx = resolvedReplaced.indexOf(nativeTab)
    if (relocatedIdx < 0) return layout

    if (replaceVisibleNativeTab != null &&
      replaceVisibleNativeTab != nativeTab &&
      replaceVisibleNativeTab !in resolvedReplaced
    ) {
      val updated = resolvedReplaced.toMutableList()
      updated[relocatedIdx] = replaceVisibleNativeTab
      return layout.copy(replacedMobileTabs = updated)
    }

    val sortedPins = layout.mobilePins.sortedBy { it.slot }
    if (sortedPins.isEmpty()) return layout
    val trimmedPins = sortedPins.dropLast(1).mapIndexed { idx, entry -> entry.copy(slot = idx) }
    val remainingReplaced = resolvedReplaced.filterNot { it == nativeTab }
    return layout.copy(
      mobilePins = trimmedPins,
      replacedMobileTabs = normalizedReplacedTabs(remainingReplaced, trimmedPins.size),
    )
  }

  fun resetToDefault(layout: SpacesLayout): SpacesLayout =
    layout.copy(mobilePins = emptyList(), replacedMobileTabs = emptyList())

  fun evaluateDrop(
    layout: SpacesLayout,
    draggedExtensionId: String,
    hoveredTab: MobileTab,
    installedExtensionIds: Set<String>,
  ): BottomTabDropOutcome {
    val resolved = SpaceScheduleResolver.resolveMobileTabLayout(
      layout = layout,
      installedExtensionIds = installedExtensionIds,
    )
    val activePins = layout.mobilePins
      .sortedBy { it.slot }
      .filter { it.extensionId in installedExtensionIds }
    val isDraggedPinned = activePins.any { it.extensionId == draggedExtensionId }

    return when (hoveredTab) {
      MobileTab.Ada -> BottomTabDropOutcome.LockedAda
      is MobileTab.PinnedSpace -> {
        if (hoveredTab.spaceId == draggedExtensionId) {
          BottomTabDropOutcome.SameSlot
        } else if (isDraggedPinned) {
          BottomTabDropOutcome.SwapPinned
        } else {
          val slot = activePins.firstOrNull { it.extensionId == hoveredTab.spaceId }?.slot ?: 0
          BottomTabDropOutcome.ReplacePinned(slot = slot, existingExtensionId = hoveredTab.spaceId)
        }
      }
      MobileTab.Conversations, MobileTab.Workbench, MobileTab.Notes, MobileTab.Library -> {
        val replaceable = replaceableTab(hoveredTab) ?: return BottomTabDropOutcome.LockedAda
        if (isDraggedPinned) {
          BottomTabDropOutcome.SameSlot
        } else {
          val currentPinnedCount = resolved.visibleBottomTabs.count { it is MobileTab.PinnedSpace }
          if (currentPinnedCount >= MAX_PINNED_SPACES) {
            BottomTabDropOutcome.SlotsFull
          } else {
            BottomTabDropOutcome.PinReplacingNative(replaceable)
          }
        }
      }
    }
  }

  fun applyDrop(
    layout: SpacesLayout,
    draggedExtensionId: String,
    hoveredTab: MobileTab,
    installedExtensionIds: Set<String>,
  ): SpacesLayout? = when (val outcome = evaluateDrop(layout, draggedExtensionId, hoveredTab, installedExtensionIds)) {
    is BottomTabDropOutcome.PinReplacingNative ->
      pinSpace(layout, draggedExtensionId, displacedNativeTab = outcome.nativeTab)
    is BottomTabDropOutcome.ReplacePinned ->
      pinSpace(layout, draggedExtensionId, targetSlot = outcome.slot)
    BottomTabDropOutcome.SwapPinned ->
      swapPinnedSpaces(layout)
    BottomTabDropOutcome.Unpin ->
      unpinSpace(layout, draggedExtensionId)
    BottomTabDropOutcome.LockedAda, BottomTabDropOutcome.SameSlot, BottomTabDropOutcome.SlotsFull ->
      null
  }

  @Composable
  fun spaceBadgeColors(seed: String, scheme: ColorScheme): Pair<Color, Color> {
    val status = LocalStatusColors.current
    val attention = LocalAttentionColors.current
    val palette = listOf(
      scheme.primaryContainer to scheme.primary,
      status.successSoft to status.success,
      scheme.tertiaryContainer to scheme.onTertiaryContainer,
      scheme.errorContainer to scheme.error,
      attention.fill to attention.foreground,
    )
    var hash = 0
    for (ch in seed) {
      hash = (hash * 31 + ch.code)
    }
    val idx = (hash and Int.MAX_VALUE) % palette.size
    return palette[idx]
  }
}
