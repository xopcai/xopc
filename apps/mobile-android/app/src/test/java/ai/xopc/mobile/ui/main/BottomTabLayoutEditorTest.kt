package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.ReplaceableMobileTab
import ai.xopc.mobile.gateway.SpaceScheduleResolver
import ai.xopc.mobile.gateway.SpacesLayout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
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
    assertTrue(reset.mobileTabOrder.isEmpty())
  }

  @Test
  fun dragReorderDragInAddAndDragOutShrinkRespect2To5Bounds() {
    assertFalse(BottomTabLayoutEditor.hasCustomization(SpacesLayout.Empty))

    val reorderedNative = BottomTabLayoutEditor.reorderVisibleTab(
      SpacesLayout.Empty,
      MobileTab.Notes,
      1,
      installed,
    )
    assertTrue(BottomTabLayoutEditor.hasCustomization(reorderedNative))
    assertEquals(
      listOf(MobileTab.Ada, MobileTab.Notes, MobileTab.Conversations, MobileTab.Workbench, MobileTab.Library),
      SpaceScheduleResolver.resolveMobileTabLayout(reorderedNative, installed).visibleBottomTabs,
    )

    // Drag out shrinks 5 -> 4 -> 3 -> 2 and refuses < 2
    val four = BottomTabLayoutEditor.removeVisibleTabFromBottomBar(SpacesLayout.Empty, MobileTab.Library, installed)
    assertNotNull(four)
    assertEquals(
      listOf(MobileTab.Ada, MobileTab.Conversations, MobileTab.Workbench, MobileTab.Notes),
      SpaceScheduleResolver.resolveMobileTabLayout(four!!, installed).visibleBottomTabs,
    )
    val three = BottomTabLayoutEditor.removeVisibleTabFromBottomBar(four, MobileTab.Notes, installed)!!
    val two = BottomTabLayoutEditor.removeVisibleTabFromBottomBar(three, MobileTab.Workbench, installed)!!
    assertEquals(
      listOf(MobileTab.Ada, MobileTab.Conversations),
      SpaceScheduleResolver.resolveMobileTabLayout(two, installed).visibleBottomTabs,
    )
    assertNull(BottomTabLayoutEditor.removeVisibleTabFromBottomBar(two, MobileTab.Conversations, installed))

    // Drag in adds when < 5
    val threeWithApp = BottomTabLayoutEditor.insertSpaceIntoBottomBar(two, "brief", 1, installed)!!
    assertEquals(
      listOf(MobileTab.Ada, MobileTab.PinnedSpace("brief"), MobileTab.Conversations),
      SpaceScheduleResolver.resolveMobileTabLayout(threeWithApp, installed).visibleBottomTabs,
    )
    val fourWithNative = BottomTabLayoutEditor.insertRelocatedNativeTabIntoBottomBar(
      threeWithApp,
      ReplaceableMobileTab.Workbench,
      3,
      installed,
    )!!
    val fiveWithSecondApp = BottomTabLayoutEditor.dropSpaceIntoBottomBar(
      fourWithNative,
      "bills",
      MobileTab.Conversations,
      installed,
    )!!
    assertEquals(
      listOf(MobileTab.Ada, MobileTab.PinnedSpace("brief"), MobileTab.PinnedSpace("bills"), MobileTab.Conversations, MobileTab.Workbench),
      SpaceScheduleResolver.resolveMobileTabLayout(fiveWithSecondApp, installed).visibleBottomTabs,
    )

    // Full at 5/5: drag in replaces in place
    val replacedAtFull = BottomTabLayoutEditor.dropRelocatedNativeTabIntoBottomBar(
      fiveWithSecondApp,
      ReplaceableMobileTab.Notes,
      MobileTab.PinnedSpace("brief"),
      installed,
    )!!
    assertEquals(
      listOf(MobileTab.Ada, MobileTab.Notes, MobileTab.PinnedSpace("bills"), MobileTab.Conversations, MobileTab.Workbench),
      SpaceScheduleResolver.resolveMobileTabLayout(replacedAtFull, installed).visibleBottomTabs,
    )

    // Dragging pinned app out shrinks 5 -> 4
    val shrunk = BottomTabLayoutEditor.removeVisibleTabFromBottomBar(
      replacedAtFull,
      MobileTab.PinnedSpace("bills"),
      installed,
    )!!
    assertEquals(
      listOf(MobileTab.Ada, MobileTab.Notes, MobileTab.Conversations, MobileTab.Workbench),
      SpaceScheduleResolver.resolveMobileTabLayout(shrunk, installed).visibleBottomTabs,
    )
    assertTrue(shrunk.mobilePins.isEmpty())
  }

  @Test
  fun tabDisplayLabelNormalizesWhitespaceAndFallback() {
    assertEquals("晨间 简报", BottomTabLayoutEditor.tabDisplayLabel("  晨间\n  简报  ", fallback = "brief"))
    assertEquals("my-app", BottomTabLayoutEditor.tabDisplayLabel("   ", fallback = "  my-app  "))
    assertEquals("App", BottomTabLayoutEditor.tabDisplayLabel(null, fallback = "  "))
  }
}
