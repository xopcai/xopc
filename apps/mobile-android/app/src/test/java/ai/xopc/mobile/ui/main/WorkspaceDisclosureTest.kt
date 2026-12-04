package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.DisclosureModuleId
import ai.xopc.mobile.gateway.DisclosureModuleState
import ai.xopc.mobile.gateway.ExperiencePreset
import ai.xopc.mobile.gateway.SpaceScheduleResolver
import ai.xopc.mobile.gateway.SpacesLayout
import ai.xopc.mobile.gateway.WorkspaceDisclosureState
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class WorkspaceDisclosureTest {

  @Test
  fun focusedDefaultShowsOnlyAdaAndConversationsTabs() {
    val resolved = SpaceScheduleResolver.resolveMobileTabLayout(
      layout = SpacesLayout(),
      installedExtensionIds = emptySet(),
      disclosure = WorkspaceDisclosureState.defaultFocused,
    )
    assertEquals(listOf(MobileTab.Ada, MobileTab.Conversations), resolved.visibleBottomTabs)
    assertTrue(resolved.relocatedCoreTabs.isEmpty())
  }

  @Test
  fun unlockingTasksRevealsWorkbenchTab() {
    val state = WorkspaceDisclosureState.defaultFocused.copy(
      modules = WorkspaceDisclosureState.defaultFocused.modules.updating(
        DisclosureModuleId.Tasks,
        DisclosureModuleState(unlocked = true, pinnedInNav = true, source = "trigger"),
      ),
    )
    val resolved = SpaceScheduleResolver.resolveMobileTabLayout(
      layout = SpacesLayout(),
      installedExtensionIds = emptySet(),
      disclosure = state,
    )
    assertEquals(
      listOf(MobileTab.Ada, MobileTab.Conversations, MobileTab.Workbench),
      resolved.visibleBottomTabs,
    )
  }

  @Test
  fun standardPresetRevealsFourTabsAndFullPresetRevealsAllFive() {
    val standard = SpaceScheduleResolver.resolveMobileTabLayout(
      layout = SpacesLayout(),
      installedExtensionIds = emptySet(),
      disclosure = WorkspaceDisclosureState.forPreset(ExperiencePreset.Standard),
    )
    assertEquals(
      listOf(MobileTab.Ada, MobileTab.Conversations, MobileTab.Workbench, MobileTab.Library),
      standard.visibleBottomTabs,
    )

    val full = SpaceScheduleResolver.resolveMobileTabLayout(
      layout = SpacesLayout(),
      installedExtensionIds = emptySet(),
      disclosure = WorkspaceDisclosureState.forPreset(ExperiencePreset.Full),
    )
    assertEquals(MobileTab.coreTabs, full.visibleBottomTabs)
  }

  @Test
  fun parsesGatewayPayloadRoundTrip() {
    val payload = JSONObject(
      """
      {
        "ok": true,
        "state": {
          "version": 1,
          "preset": "standard",
          "completedTurns": 4,
          "activeDays": 2,
          "deepUnderstandingInvite": "accepted",
          "modules": {
            "tasks": { "unlocked": true, "pinnedInNav": true, "source": "preset" },
            "space": { "unlocked": true, "pinnedInNav": false, "source": "manual" }
          }
        }
      }
      """.trimIndent(),
    )
    val parsed = WorkspaceDisclosureState.fromJson(payload)
    assertEquals(ExperiencePreset.Standard, parsed.preset)
    assertEquals(4, parsed.completedTurns)
    assertTrue(parsed.modules.tasks.pinnedInNav)
    assertTrue(parsed.modules.space.unlocked)
    assertFalse(parsed.modules.space.pinnedInNav)
  }
}
