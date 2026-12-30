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
  const val MIN_BOTTOM_TABS: Int = 2
  const val MAX_BOTTOM_TABS: Int = 5
  const val MAX_PINNED_SPACES: Int = 2

  val defaultReplacementOrder: List<ReplaceableMobileTab> = listOf(
    ReplaceableMobileTab.Library,
    ReplaceableMobileTab.Notes,
    ReplaceableMobileTab.Automations,
    ReplaceableMobileTab.Conversations,
  )

  private val defaultNonAdaCoreOrder: List<String> = listOf(
    "conversations",
    "notes",
    "automations",
    "library",
  )

  fun wireToken(tab: MobileTab): String = when (tab) {
    MobileTab.Ada -> "ada"
    MobileTab.Conversations -> "conversations"
    MobileTab.Notes -> "notes"
    MobileTab.Automations -> "automations"
    MobileTab.Library -> "library"
    MobileTab.More -> "more"
    is MobileTab.PinnedSpace -> "pinnedSpace:${tab.spaceId}"
  }

  private fun isDefaultCoreOrder(order: List<String>): Boolean = order == defaultNonAdaCoreOrder

  private fun normalizeCustomOrder(order: List<String>, pins: List<SpaceMobilePinEntry>): List<String> {
    if (order.isEmpty()) return emptyList()
    if (pins.isEmpty() && isDefaultCoreOrder(order)) return emptyList()
    return order.take(4)
  }

  private fun syncPinSlotsToOrder(
    pins: List<SpaceMobilePinEntry>,
    order: List<String>,
  ): List<SpaceMobilePinEntry> {
    if (pins.size <= 1) {
      return pins.mapIndexed { idx, entry -> entry.copy(slot = idx) }
    }
    val ordered = mutableListOf<SpaceMobilePinEntry>()
    for (token in order) {
      if (!token.startsWith("pinnedSpace:")) continue
      val extId = token.removePrefix("pinnedSpace:")
      val match = pins.firstOrNull { it.extensionId == extId }
      if (match != null && ordered.none { it.extensionId == match.extensionId }) {
        ordered += match
      }
    }
    for (entry in pins) {
      if (ordered.none { it.extensionId == entry.extensionId }) ordered += entry
    }
    return ordered.mapIndexed { idx, entry -> entry.copy(slot = idx) }
  }

  fun hasCustomization(layout: SpacesLayout): Boolean =
    layout.mobilePins.isNotEmpty() ||
      layout.replacedMobileTabs.isNotEmpty() ||
      (layout.mobileTabOrder.isNotEmpty() && !isDefaultCoreOrder(layout.mobileTabOrder))

  fun replaceableTab(tab: MobileTab): ReplaceableMobileTab? = when (tab) {
    MobileTab.Conversations -> ReplaceableMobileTab.Conversations
    MobileTab.Notes -> ReplaceableMobileTab.Notes
    MobileTab.Automations -> ReplaceableMobileTab.Automations
    MobileTab.Library -> ReplaceableMobileTab.Library
    MobileTab.Ada, MobileTab.More, is MobileTab.PinnedSpace -> null
  }

  fun shortcutReplacementTargets(
    visibleTabs: List<MobileTab>,
    incoming: ReplaceableMobileTab,
  ): List<ReplaceableMobileTab> {
    if (MobileTab.More !in visibleTabs || incoming.toMobileTab() in visibleTabs) return emptyList()
    return visibleTabs.mapNotNull(::replaceableTab).filter { it != ReplaceableMobileTab.Conversations }
  }

  fun replaceShortcut(
    layout: SpacesLayout,
    visibleTabs: List<MobileTab>,
    incoming: ReplaceableMobileTab,
    target: ReplaceableMobileTab,
  ): SpacesLayout? {
    if (target !in shortcutReplacementTargets(visibleTabs, incoming)) return null
    val order = visibleTabs.filter { it != MobileTab.Ada }.map {
      if (it == target.toMobileTab()) incoming.wireKey else wireToken(it)
    }
    return layout.copy(
      replacedMobileTabs = ReplaceableMobileTab.entries.filter { it.wireKey !in order },
      mobileTabOrder = order,
    )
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
      val normalizedReplaced = normalizedReplacedTabs(nextReplaced, nextPins.size)
      val nextOrder = layout.mobileTabOrder.toMutableList()
      if (nextOrder.isNotEmpty()) {
        val displaced = displacedNativeTab
          ?: normalizedReplaced.firstOrNull { it.wireKey in nextOrder }
        val newToken = "pinnedSpace:$extensionId"
        val idx = displaced?.let { nextOrder.indexOf(it.wireKey) } ?: -1
        if (idx >= 0) nextOrder[idx] = newToken else nextOrder.add(newToken)
      }
      return layout.copy(
        mobilePins = nextPins,
        replacedMobileTabs = normalizedReplaced,
        mobileTabOrder = normalizeCustomOrder(nextOrder, nextPins),
      )
    }

    val replaceSlot = if (targetSlot == 0 || targetSlot == 1) targetSlot else 1
    val replacedPin = sortedPins.firstOrNull { it.slot == replaceSlot }
    val nextPins = (sortedPins.filterNot { it.slot == replaceSlot } + SpaceMobilePinEntry(slot = replaceSlot, extensionId = extensionId, mode = "fixed"))
      .sortedBy { it.slot }
      .mapIndexed { idx, entry -> entry.copy(slot = idx) }
    val nextOrder = layout.mobileTabOrder.toMutableList()
    if (nextOrder.isNotEmpty() && replacedPin != null) {
      val idx = nextOrder.indexOf("pinnedSpace:${replacedPin.extensionId}")
      if (idx >= 0) nextOrder[idx] = "pinnedSpace:$extensionId"
    }
    return layout.copy(
      mobilePins = nextPins,
      replacedMobileTabs = normalizedReplacedTabs(layout.replacedMobileTabs, nextPins.size),
      mobileTabOrder = normalizeCustomOrder(nextOrder, nextPins),
    )
  }

  fun unpinSpace(layout: SpacesLayout, extensionId: String): SpacesLayout {
    val previousReplaced = normalizedReplacedTabs(layout.replacedMobileTabs, layout.mobilePins.size)
    val remaining = layout.mobilePins
      .sortedBy { it.slot }
      .filterNot { it.extensionId == extensionId }
      .mapIndexed { idx, entry -> entry.copy(slot = idx) }
    val nextReplaced = normalizedReplacedTabs(layout.replacedMobileTabs, remaining.size)
    val nextOrder = if (layout.mobileTabOrder.isNotEmpty()) {
      val restoredNative = previousReplaced.firstOrNull { it !in nextReplaced }
      val removedToken = "pinnedSpace:$extensionId"
      buildList {
        for (token in layout.mobileTabOrder) {
          if (token == removedToken) {
            if (restoredNative != null && restoredNative.wireKey !in layout.mobileTabOrder) {
              add(restoredNative.wireKey)
            }
          } else {
            add(token)
          }
        }
      }
    } else emptyList()
    return layout.copy(
      mobilePins = remaining,
      replacedMobileTabs = nextReplaced,
      mobileTabOrder = normalizeCustomOrder(nextOrder, remaining),
    )
  }

  fun swapPinnedSpaces(layout: SpacesLayout): SpacesLayout {
    val sortedPins = layout.mobilePins.sortedBy { it.slot }
    if (sortedPins.size != 2) return layout
    val nextOrder = layout.mobileTabOrder.toMutableList()
    if (nextOrder.isNotEmpty()) {
      val t0 = "pinnedSpace:${sortedPins[0].extensionId}"
      val t1 = "pinnedSpace:${sortedPins[1].extensionId}"
      val i0 = nextOrder.indexOf(t0)
      val i1 = nextOrder.indexOf(t1)
      if (i0 >= 0 && i1 >= 0) {
        nextOrder[i0] = t1
        nextOrder[i1] = t0
      }
    }
    return layout.copy(
      mobilePins = listOf(
        sortedPins[1].copy(slot = 0),
        sortedPins[0].copy(slot = 1),
      ),
      mobileTabOrder = nextOrder,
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
    val nextOrder = layout.mobileTabOrder.toMutableList()

    if (replaceVisibleNativeTab != null &&
      replaceVisibleNativeTab != nativeTab &&
      replaceVisibleNativeTab !in resolvedReplaced
    ) {
      val updated = resolvedReplaced.toMutableList()
      updated[relocatedIdx] = replaceVisibleNativeTab
      if (nextOrder.isNotEmpty()) {
        val idx = nextOrder.indexOf(replaceVisibleNativeTab.wireKey)
        if (idx >= 0) nextOrder[idx] = nativeTab.wireKey
      }
      return layout.copy(
        replacedMobileTabs = updated,
        mobileTabOrder = normalizeCustomOrder(nextOrder, layout.mobilePins),
      )
    }

    val sortedPins = layout.mobilePins.sortedBy { it.slot }
    if (sortedPins.isEmpty()) return layout
    val removedPin = sortedPins.last()
    val trimmedPins = sortedPins.dropLast(1).mapIndexed { idx, entry -> entry.copy(slot = idx) }
    val remainingReplaced = resolvedReplaced.filterNot { it == nativeTab }
    if (nextOrder.isNotEmpty()) {
      val idx = nextOrder.indexOf("pinnedSpace:${removedPin.extensionId}")
      if (idx >= 0) nextOrder[idx] = nativeTab.wireKey
    }
    return layout.copy(
      mobilePins = trimmedPins,
      replacedMobileTabs = normalizedReplacedTabs(remainingReplaced, trimmedPins.size),
      mobileTabOrder = normalizeCustomOrder(nextOrder, trimmedPins),
    )
  }

  fun resetToDefault(layout: SpacesLayout): SpacesLayout =
    layout.copy(mobilePins = emptyList(), replacedMobileTabs = emptyList(), mobileTabOrder = emptyList())

  fun reorderVisibleTab(
    layout: SpacesLayout,
    draggedTab: MobileTab,
    targetIndex: Int,
    installedExtensionIds: Set<String>,
  ): SpacesLayout {
    if (draggedTab == MobileTab.Ada || targetIndex < 1) return layout
    val resolved = SpaceScheduleResolver.resolveMobileTabLayout(layout, installedExtensionIds)
    val nonAda = resolved.visibleBottomTabs.drop(1)
    val fromIdx = nonAda.indexOf(draggedTab)
    if (fromIdx < 0) return layout
    val toIdx = (targetIndex - 1).coerceIn(0, nonAda.lastIndex)
    if (fromIdx == toIdx) return layout

    val reordered = nonAda.toMutableList()
    val moved = reordered.removeAt(fromIdx)
    reordered.add(toIdx, moved)
    val nextOrder = reordered.map(::wireToken)
    val syncedPins = syncPinSlotsToOrder(layout.mobilePins, nextOrder)
    return layout.copy(
      mobilePins = syncedPins,
      mobileTabOrder = normalizeCustomOrder(nextOrder, syncedPins),
    )
  }

  fun insertSpaceIntoBottomBar(
    layout: SpacesLayout,
    extensionId: String,
    insertIndex: Int,
    installedExtensionIds: Set<String>,
  ): SpacesLayout? {
    if (insertIndex < 1 || extensionId !in installedExtensionIds) return null
    val resolved = SpaceScheduleResolver.resolveMobileTabLayout(layout, installedExtensionIds)
    if (resolved.visibleBottomTabs.size >= MAX_BOTTOM_TABS) return null

    val activePins = layout.mobilePins.sortedBy { it.slot }.filter { it.extensionId in installedExtensionIds }
    if (activePins.size >= MAX_PINNED_SPACES || activePins.any { it.extensionId == extensionId }) return null

    val nonAda = resolved.visibleBottomTabs.drop(1)
    val clampedIdx = (insertIndex - 1).coerceIn(0, nonAda.size)
    val nextOrder = nonAda.map(::wireToken).toMutableList()
    nextOrder.add(clampedIdx, "pinnedSpace:$extensionId")

    val combinedPins = activePins + SpaceMobilePinEntry(slot = activePins.size, extensionId = extensionId, mode = "fixed")
    val syncedPins = syncPinSlotsToOrder(combinedPins, nextOrder)
    return layout.copy(
      mobilePins = syncedPins,
      replacedMobileTabs = resolved.relocatedCoreTabs,
      mobileTabOrder = normalizeCustomOrder(nextOrder, syncedPins),
    )
  }

  fun insertRelocatedNativeTabIntoBottomBar(
    layout: SpacesLayout,
    nativeTab: ReplaceableMobileTab,
    insertIndex: Int,
    installedExtensionIds: Set<String>,
  ): SpacesLayout? {
    if (insertIndex < 1) return null
    val resolved = SpaceScheduleResolver.resolveMobileTabLayout(layout, installedExtensionIds)
    if (resolved.visibleBottomTabs.size >= MAX_BOTTOM_TABS) return null
    if (nativeTab !in resolved.relocatedCoreTabs) return null

    val nonAda = resolved.visibleBottomTabs.drop(1)
    val clampedIdx = (insertIndex - 1).coerceIn(0, nonAda.size)
    val nextOrder = nonAda.map(::wireToken).toMutableList()
    nextOrder.add(clampedIdx, nativeTab.wireKey)

    val remainingReplaced = resolved.relocatedCoreTabs.filterNot { it == nativeTab }
    val syncedPins = syncPinSlotsToOrder(layout.mobilePins, nextOrder)
    return layout.copy(
      mobilePins = syncedPins,
      replacedMobileTabs = remainingReplaced,
      mobileTabOrder = normalizeCustomOrder(nextOrder, syncedPins),
    )
  }

  fun dropSpaceIntoBottomBar(
    layout: SpacesLayout,
    extensionId: String,
    targetTab: MobileTab,
    installedExtensionIds: Set<String>,
  ): SpacesLayout? {
    if (targetTab == MobileTab.Ada) return null
    val resolved = SpaceScheduleResolver.resolveMobileTabLayout(layout, installedExtensionIds)
    val nonAda = resolved.visibleBottomTabs.drop(1)
    val targetIdx = nonAda.indexOf(targetTab)
    if (targetIdx < 0) return null

    val activePins = layout.mobilePins.sortedBy { it.slot }.filter { it.extensionId in installedExtensionIds }
    val isAlreadyPinned = activePins.any { it.extensionId == extensionId }
    if (isAlreadyPinned) {
      val draggedTab = MobileTab.PinnedSpace(extensionId)
      if (draggedTab == targetTab) return null
      return reorderVisibleTab(layout, draggedTab, targetIdx + 1, installedExtensionIds)
    }

    if (resolved.visibleBottomTabs.size < MAX_BOTTOM_TABS) {
      if (activePins.size < MAX_PINNED_SPACES) {
        return insertSpaceIntoBottomBar(layout, extensionId, targetIdx + 1, installedExtensionIds)
      }
      if (targetTab !is MobileTab.PinnedSpace) return null
    }

    if (targetTab is MobileTab.PinnedSpace) {
      val replaceSlot = activePins.firstOrNull { it.extensionId == targetTab.spaceId }?.slot ?: 0
      val nextOrder = nonAda.map(::wireToken).toMutableList()
      nextOrder[targetIdx] = "pinnedSpace:$extensionId"
      val nextPins = activePins.filterNot { it.slot == replaceSlot } +
        SpaceMobilePinEntry(slot = replaceSlot, extensionId = extensionId, mode = "fixed")
      val syncedPins = syncPinSlotsToOrder(nextPins, nextOrder)
      return layout.copy(
        mobilePins = syncedPins,
        replacedMobileTabs = resolved.relocatedCoreTabs,
        mobileTabOrder = normalizeCustomOrder(nextOrder, syncedPins),
      )
    }

    val replaceable = replaceableTab(targetTab) ?: return null
    if (activePins.size >= MAX_PINNED_SPACES) return null
    val nextOrder = nonAda.map(::wireToken).toMutableList()
    nextOrder[targetIdx] = "pinnedSpace:$extensionId"
    val nextPins = activePins + SpaceMobilePinEntry(slot = activePins.size, extensionId = extensionId, mode = "fixed")
    val syncedPins = syncPinSlotsToOrder(nextPins, nextOrder)
    val nextReplaced = resolved.relocatedCoreTabs.filterNot { it == replaceable } + replaceable
    return layout.copy(
      mobilePins = syncedPins,
      replacedMobileTabs = nextReplaced,
      mobileTabOrder = normalizeCustomOrder(nextOrder, syncedPins),
    )
  }

  fun dropRelocatedNativeTabIntoBottomBar(
    layout: SpacesLayout,
    nativeTab: ReplaceableMobileTab,
    targetTab: MobileTab,
    installedExtensionIds: Set<String>,
  ): SpacesLayout? {
    if (targetTab == MobileTab.Ada) return null
    val resolved = SpaceScheduleResolver.resolveMobileTabLayout(layout, installedExtensionIds)
    if (nativeTab !in resolved.relocatedCoreTabs) return null
    val nonAda = resolved.visibleBottomTabs.drop(1)
    val targetIdx = nonAda.indexOf(targetTab)
    if (targetIdx < 0) return null

    if (resolved.visibleBottomTabs.size < MAX_BOTTOM_TABS) {
      return insertRelocatedNativeTabIntoBottomBar(layout, nativeTab, targetIdx + 1, installedExtensionIds)
    }

    val nextOrder = nonAda.map(::wireToken).toMutableList()
    nextOrder[targetIdx] = nativeTab.wireKey

    if (targetTab is MobileTab.PinnedSpace) {
      val remainingPins = layout.mobilePins
        .sortedBy { it.slot }
        .filterNot { it.extensionId == targetTab.spaceId }
      val syncedPins = syncPinSlotsToOrder(remainingPins, nextOrder)
      val remainingReplaced = resolved.relocatedCoreTabs.filterNot { it == nativeTab }
      return layout.copy(
        mobilePins = syncedPins,
        replacedMobileTabs = remainingReplaced,
        mobileTabOrder = normalizeCustomOrder(nextOrder, syncedPins),
      )
    }

    val targetNative = replaceableTab(targetTab) ?: return null
    if (targetNative == nativeTab) return null
    val updatedReplaced = resolved.relocatedCoreTabs.toMutableList()
    val relocatedIdx = updatedReplaced.indexOf(nativeTab)
    if (relocatedIdx < 0) return null
    updatedReplaced[relocatedIdx] = targetNative
    val syncedPins = syncPinSlotsToOrder(layout.mobilePins, nextOrder)
    return layout.copy(
      mobilePins = syncedPins,
      replacedMobileTabs = updatedReplaced,
      mobileTabOrder = normalizeCustomOrder(nextOrder, syncedPins),
    )
  }

  fun removeVisibleTabFromBottomBar(
    layout: SpacesLayout,
    draggedTab: MobileTab,
    installedExtensionIds: Set<String>,
  ): SpacesLayout? {
    if (draggedTab == MobileTab.Ada) return null
    val resolved = SpaceScheduleResolver.resolveMobileTabLayout(layout, installedExtensionIds)
    if (resolved.visibleBottomTabs.size <= MIN_BOTTOM_TABS) return null

    val nonAda = resolved.visibleBottomTabs.drop(1)
    val fromIdx = nonAda.indexOf(draggedTab)
    if (fromIdx < 0) return null

    val nextOrder = nonAda.map(::wireToken).toMutableList()
    nextOrder.removeAt(fromIdx)

    if (draggedTab is MobileTab.PinnedSpace) {
      val remainingPins = layout.mobilePins
        .sortedBy { it.slot }
        .filterNot { it.extensionId == draggedTab.spaceId }
      val syncedPins = syncPinSlotsToOrder(remainingPins, nextOrder)
      return layout.copy(
        mobilePins = syncedPins,
        replacedMobileTabs = resolved.relocatedCoreTabs,
        mobileTabOrder = normalizeCustomOrder(nextOrder, syncedPins),
      )
    }

    val targetNative = replaceableTab(draggedTab) ?: return null
    val nextReplaced = if (targetNative in resolved.relocatedCoreTabs) {
      resolved.relocatedCoreTabs
    } else {
      resolved.relocatedCoreTabs + targetNative
    }
    val syncedPins = syncPinSlotsToOrder(layout.mobilePins, nextOrder)
    return layout.copy(
      mobilePins = syncedPins,
      replacedMobileTabs = nextReplaced,
      mobileTabOrder = normalizeCustomOrder(nextOrder, syncedPins),
    )
  }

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
      MobileTab.Ada, MobileTab.More -> BottomTabDropOutcome.LockedAda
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
      MobileTab.Conversations, MobileTab.Notes, MobileTab.Automations, MobileTab.Library -> {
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

  private val whitespaceRun = Regex("\\s+")

  fun tabDisplayLabel(raw: String?, fallback: String = "App"): String {
    val normalized = raw?.trim()?.replace(whitespaceRun, " ").orEmpty()
    if (normalized.isNotEmpty()) return normalized
    val fallbackNormalized = fallback.trim().replace(whitespaceRun, " ")
    return fallbackNormalized.ifEmpty { "App" }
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
