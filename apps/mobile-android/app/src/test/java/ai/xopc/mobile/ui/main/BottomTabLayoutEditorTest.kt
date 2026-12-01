package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.ReplaceableMobileTab
import ai.xopc.mobile.gateway.SpaceScheduleResolver
import ai.xopc.mobile.gateway.SpacesLayout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class BottomTabLayoutEditorTest {
  private val installed = setOf("brief", "bills", "habits")

  @Test
  fun pinReplacingSpecificNativeTabDisplacesThatTab() {
    val updated = BottomTabLayoutEditor.pinSpace(
      layout = SpacesLayout.Empty,
      extensionId = "brief",
      displacedNativeTab = ReplaceableMobileTab.Workbench,
    )
    assertEquals(listOf("brief"), updated.mobilePins.map { it.extensionId })
    assertEquals(listOf(ReplaceableMobileTab.Workbench), updated.replacedMobileTabs)

    val resolved = SpaceScheduleResolver.resolveMobileTabLayout(updated, installed)
    assertEquals(
      listOf(
        MobileTab.Ada,
        MobileTab.Conversations,
        MobileTab.Notes,
        MobileTab.Library,
        MobileTab.PinnedSpace("brief"),
      ),
      resolved.visibleBottomTabs,
    )
    assertEquals(listOf(ReplaceableMobileTab.Workbench), resolved.relocatedCoreTabs)
  }

  @Test
  fun dropEvaluationProtectsAdaHandlesFullSlotsAndReplacesPinned() {
    val twoPins = BottomTabLayoutEditor.pinSpace(
      layout = BottomTabLayoutEditor.pinSpace(SpacesLayout.Empty, "brief", displacedNativeTab = ReplaceableMobileTab.Library),
      extensionId = "bills",
      displacedNativeTab = ReplaceableMobileTab.Notes,
    )

    assertEquals(
      BottomTabDropOutcome.LockedAda,
      BottomTabLayoutEditor.evaluateDrop(twoPins, "habits", MobileTab.Ada, installed),
    )
    assertEquals(
      BottomTabDropOutcome.SlotsFull,
      BottomTabLayoutEditor.evaluateDrop(twoPins, "habits", MobileTab.Workbench, installed),
    )
    assertEquals(
      BottomTabDropOutcome.ReplacePinned(slot = 0, existingExtensionId = "brief"),
      BottomTabLayoutEditor.evaluateDrop(twoPins, "habits", MobileTab.PinnedSpace("brief"), installed),
    )
    assertEquals(
      BottomTabDropOutcome.SwapPinned,
      BottomTabLayoutEditor.evaluateDrop(twoPins, "brief", MobileTab.PinnedSpace("bills"), installed),
    )

    val replaced = BottomTabLayoutEditor.applyDrop(twoPins, "habits", MobileTab.PinnedSpace("brief"), installed)
    assertEquals(listOf("habits", "bills"), replaced?.mobilePins?.map { it.extensionId })
    assertEquals(listOf(ReplaceableMobileTab.Library, ReplaceableMobileTab.Notes), replaced?.replacedMobileTabs)

    val swapped = BottomTabLayoutEditor.applyDrop(twoPins, "brief", MobileTab.PinnedSpace("bills"), installed)
    assertEquals(listOf("bills", "brief"), swapped?.mobilePins?.map { it.extensionId })
  }

  @Test
  fun restoreRelocatedNativeTabSwapsOrUnpinsCleanly() {
    val twoPins = BottomTabLayoutEditor.pinSpace(
      layout = BottomTabLayoutEditor.pinSpace(SpacesLayout.Empty, "brief", displacedNativeTab = ReplaceableMobileTab.Library),
      extensionId = "bills",
      displacedNativeTab = ReplaceableMobileTab.Notes,
    )

    val swappedNative = BottomTabLayoutEditor.restoreRelocatedNativeTab(
      layout = twoPins,
      nativeTab = ReplaceableMobileTab.Library,
      replaceVisibleNativeTab = ReplaceableMobileTab.Workbench,
    )
    assertEquals(listOf("brief", "bills"), swappedNative.mobilePins.map { it.extensionId })
    assertEquals(listOf(ReplaceableMobileTab.Workbench, ReplaceableMobileTab.Notes), swappedNative.replacedMobileTabs)

    val restored = BottomTabLayoutEditor.restoreRelocatedNativeTab(
      layout = twoPins,
      nativeTab = ReplaceableMobileTab.Library,
      replaceVisibleNativeTab = null,
    )
    assertEquals(listOf("brief"), restored.mobilePins.map { it.extensionId })
    assertEquals(listOf(ReplaceableMobileTab.Notes), restored.replacedMobileTabs)
  }

  @Test
  fun unpinAndResetRestoreDefaults() {
    val twoPins = BottomTabLayoutEditor.pinSpace(
      layout = BottomTabLayoutEditor.pinSpace(SpacesLayout.Empty, "brief", displacedNativeTab = ReplaceableMobileTab.Library),
      extensionId = "bills",
      displacedNativeTab = ReplaceableMobileTab.Notes,
    )
    val afterUnpin = BottomTabLayoutEditor.unpinSpace(twoPins, "brief")
    assertEquals(listOf("bills"), afterUnpin.mobilePins.map { it.extensionId })
    assertEquals(listOf(0), afterUnpin.mobilePins.map { it.slot })
    assertEquals(listOf(ReplaceableMobileTab.Library), afterUnpin.replacedMobileTabs)

    val reset = BottomTabLayoutEditor.resetToDefault(twoPins)
    assertTrue(reset.mobilePins.isEmpty())
    assertTrue(reset.replacedMobileTabs.isEmpty())
  }
}
