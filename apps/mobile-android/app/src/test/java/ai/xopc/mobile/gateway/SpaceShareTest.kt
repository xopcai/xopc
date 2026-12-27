package ai.xopc.mobile.gateway

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class SpaceShareTest {

  @Test
  fun normalizesStandardAndBareXopcSpaceLinks() {
    assertEquals(
      "https://tokyo-trip.xopc.space/__space_api__/blueprint",
      SpaceShareUrlNormalizer.normalizeBlueprintUrl("https://tokyo-trip.xopc.space"),
    )
    assertEquals(
      "https://tokyo-trip.xopc.space/__space_api__/blueprint",
      SpaceShareUrlNormalizer.normalizeBlueprintUrl("https://tokyo-trip.xopc.space/sub/path?x=1"),
    )
    assertEquals(
      "https://tokyo-trip.xopc.space/__space_api__/blueprint",
      SpaceShareUrlNormalizer.normalizeBlueprintUrl("tokyo-trip.xopc.space"),
    )
    assertEquals(
      "https://tokyo-trip.xopc.space/__space_api__/blueprint",
      SpaceShareUrlNormalizer.normalizeBlueprintUrl("https://TOKYO-TRIP.XOPC.SPACE/__space_api__/blueprint"),
    )
  }

  @Test
  fun unwrapsOnlyRemixImportWrapperLinks() {
    val hashUrl = "https://app.xopc.ai/#/spaces/import?url=https%3A%2F%2Fbudget.xopc.space%2F__space_api__%2Fblueprint&title=Budget"
    assertEquals(
      "https://budget.xopc.space/__space_api__/blueprint",
      SpaceShareUrlNormalizer.normalizeBlueprintUrl(hashUrl),
    )

    val pathUrl = "https://app.xopc.ai/spaces/import?url=https%3A%2F%2Fplanner.xopc.space"
    assertEquals(
      "https://planner.xopc.space/__space_api__/blueprint",
      SpaceShareUrlNormalizer.normalizeBlueprintUrl(pathUrl),
    )

    val deepLink = "xopc://spaces/import?url=https%3A%2F%2Fhabits.xopc.space"
    assertEquals(
      "https://habits.xopc.space/__space_api__/blueprint",
      SpaceShareUrlNormalizer.normalizeBlueprintUrl(deepLink),
    )

    assertEquals(
      "https://tokyo.xopc.space/__space_api__/blueprint",
      SpaceShareUrlNormalizer.normalizeBlueprintUrl("https://tokyo.xopc.space/?url=https%3A%2F%2Fevil.example"),
    )
  }

  @Test
  fun rejectsInvalidUntrustedAndUserinfoHosts() {
    assertThrows(IllegalArgumentException::class.java) {
      SpaceShareUrlNormalizer.normalizeBlueprintUrl("   ")
    }
    assertThrows(IllegalArgumentException::class.java) {
      SpaceShareUrlNormalizer.normalizeBlueprintUrl("http://tokyo-trip.xopc.space")
    }
    assertThrows(IllegalArgumentException::class.java) {
      SpaceShareUrlNormalizer.normalizeBlueprintUrl("https://evil.com@tokyo-trip.xopc.space")
    }
    assertThrows(IllegalArgumentException::class.java) {
      SpaceShareUrlNormalizer.normalizeBlueprintUrl("https://user:pass@tokyo-trip.xopc.space")
    }
    assertThrows(IllegalArgumentException::class.java) {
      SpaceShareUrlNormalizer.normalizeBlueprintUrl("https://evil.example.com/__space_api__/blueprint")
    }
    assertThrows(IllegalArgumentException::class.java) {
      SpaceShareUrlNormalizer.normalizeBlueprintUrl("https://fake-xopc.space")
    }
  }

  @Test
  fun validatesCollaboratorEmails() {
    assertTrue(SpaceShareUrlNormalizer.isValidCollaboratorEmail("alice+work@example.com"))
    assertTrue(SpaceShareUrlNormalizer.isValidCollaboratorEmail("bob@sub.company.co"))
    assertFalse(SpaceShareUrlNormalizer.isValidCollaboratorEmail(""))
    assertFalse(SpaceShareUrlNormalizer.isValidCollaboratorEmail("not-an-email"))
    assertFalse(SpaceShareUrlNormalizer.isValidCollaboratorEmail("alice@localhost"))
    assertFalse(SpaceShareUrlNormalizer.isValidCollaboratorEmail("alice @example.com"))
  }
}
