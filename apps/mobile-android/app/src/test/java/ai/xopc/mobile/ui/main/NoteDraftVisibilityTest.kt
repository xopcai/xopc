package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.NoteDraft
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class NoteDraftVisibilityTest {
  @Test
  fun blankLocalDraftIsDetectedOnlyForEmptyLocalIds() {
    val blank = NoteDraft("local-00000000-0000-0000-0000-000000000001", "", "   \n ", "m-1", 1)
    val titled = blank.copy(title = "Idea")
    val bodyOnly = blank.copy(markdown = "Body")
    val remoteEmpty = blank.copy(id = "note-remote", baseRemoteVersion = 2)

    assertTrue(blank.isBlankLocalDraft())
    assertFalse(titled.isBlankLocalDraft())
    assertFalse(bodyOnly.isBlankLocalDraft())
    assertFalse(remoteEmpty.isBlankLocalDraft())
  }

  @Test
  fun visibleNoteDraftsOmitsBlankLocalDraftsAndPreservesNonEmptyOnes() {
    val blank = NoteDraft("local-00000000-0000-0000-0000-000000000001", "", "", "m-1", 1)
    val nonEmpty = NoteDraft("local-00000000-0000-0000-0000-000000000002", "Draft", "", "m-2", 2)
    val remote = NoteDraft("note-1", "", "", "m-3", 2, baseRemoteVersion = 1)

    assertEquals(listOf(nonEmpty, remote), visibleNoteDrafts(listOf(blank, nonEmpty, remote)))
    assertEquals(emptyList<NoteDraft>(), visibleNoteDrafts(listOf(blank)))
  }
}
