package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.NoteDetail
import ai.xopc.mobile.gateway.NoteDraft
import ai.xopc.mobile.gateway.NoteSummary
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NoteDetailOpenStateTest {
  private fun profile(gatewayId: String) = GatewayProfile(
    gatewayId = gatewayId,
    name = "Sanitized Gateway $gatewayId",
    gatewayPublicKey = "",
    deviceId = "device-fixture",
    routes = emptyList(),
    activeRouteId = "",
  )

  private fun detail(id: String, title: String, markdown: String) = NoteDetail(
    id = id,
    title = title,
    markdown = markdown,
    status = "inbox",
    kind = "thought",
    updatedAt = 2_000L,
    pinned = false,
    tags = listOf("fixture"),
    remoteVersion = 3L,
  )

  @Test
  fun directOpenWithoutVisitingNotesListInitializesGatewayIdAndShowsLoadingThenBody() {
    val target = messageLinkTarget("xopc://open?kind=note&id=note-fixture-1")
    assertEquals("note", target?.kind)
    assertEquals("note-fixture-1", target?.id)

    val gatewayId = "gw-alpha"
    val initial = ConnectionUiState(profile = profile(gatewayId), notes = NotesUiState())
    assertNull(initial.notes.gatewayId)

    val loadingState = initial.copy(notes = beginOpenNoteState(initial.notes, gatewayId, target!!.id))
    val visibleLoading = notesUiStateForGateway(loadingState.notes, gatewayId)
    assertEquals(gatewayId, visibleLoading.gatewayId)
    assertEquals("note-fixture-1", visibleLoading.selectedId)
    assertTrue(visibleLoading.detailLoading)
    assertFalse(visibleLoading.detailError)
    assertNull(visibleLoading.detail)

    val loadedDetail = detail("note-fixture-1", "Fixture Note", "# Fixture Note\nDirect body")
    val successState = applyOpenNoteResult(
      state = loadingState,
      gatewayId = gatewayId,
      id = "note-fixture-1",
      revision = 1,
      currentRevision = 1,
      detail = loadedDetail,
    )
    val visibleSuccess = notesUiStateForGateway(successState.notes, gatewayId)
    assertEquals(gatewayId, visibleSuccess.gatewayId)
    assertEquals("note-fixture-1", visibleSuccess.selectedId)
    assertFalse(visibleSuccess.detailLoading)
    assertFalse(visibleSuccess.detailError)
    assertEquals(loadedDetail, visibleSuccess.detail)
  }

  @Test
  fun directOpenFailureIsVisibleAndRetryRecoversToBody() {
    val gatewayId = "gw-alpha"
    val initial = ConnectionUiState(profile = profile(gatewayId), notes = NotesUiState())
    val loading1 = initial.copy(notes = beginOpenNoteState(initial.notes, gatewayId, "note-fixture-fail"))

    val failed = applyOpenNoteFailure(
      state = loading1,
      gatewayId = gatewayId,
      id = "note-fixture-fail",
      revision = 1,
      currentRevision = 1,
    )
    val visibleError = notesUiStateForGateway(failed.notes, gatewayId)
    assertEquals(gatewayId, visibleError.gatewayId)
    assertEquals("note-fixture-fail", visibleError.selectedId)
    assertFalse(visibleError.detailLoading)
    assertTrue(visibleError.detailError)
    assertNull(visibleError.detail)

    val retrying = failed.copy(notes = beginOpenNoteState(failed.notes, gatewayId, "note-fixture-fail"))
    val visibleRetryLoading = notesUiStateForGateway(retrying.notes, gatewayId)
    assertTrue(visibleRetryLoading.detailLoading)
    assertFalse(visibleRetryLoading.detailError)

    val recoveredDetail = detail("note-fixture-fail", "Recovered", "Recovered fixture body")
    val recovered = applyOpenNoteResult(
      state = retrying,
      gatewayId = gatewayId,
      id = "note-fixture-fail",
      revision = 2,
      currentRevision = 2,
      detail = recoveredDetail,
    )
    val visibleRecovered = notesUiStateForGateway(recovered.notes, gatewayId)
    assertFalse(visibleRecovered.detailLoading)
    assertFalse(visibleRecovered.detailError)
    assertEquals(recoveredDetail, visibleRecovered.detail)
  }

  @Test
  fun openingNoteAfterVisitingNotesListPreservesLoadedListState() {
    val gatewayId = "gw-alpha"
    val summary = NoteSummary("note-1", "List Item", "Snippet", "inbox", "thought", 1_000L, true, listOf("tag"))
    val draft = NoteDraft("local-1", "Draft", "Local text", "mut-1", 2)
    val loadedList = NotesUiState(
      gatewayId = gatewayId,
      items = listOf(summary),
      search = "item",
      status = "inbox",
      total = 10,
      hasMore = true,
      drafts = listOf(draft),
    )

    val opened = beginOpenNoteState(loadedList, gatewayId, "note-1")
    assertEquals(gatewayId, opened.gatewayId)
    assertEquals(listOf(summary), opened.items)
    assertEquals("item", opened.search)
    assertEquals("inbox", opened.status)
    assertEquals(10, opened.total)
    assertTrue(opened.hasMore)
    assertEquals(listOf(draft), opened.drafts)
    assertEquals("note-1", opened.selectedId)
    assertTrue(opened.detailLoading)
    assertNull(opened.detail)
  }

  @Test
  fun rapidNoteSwitchClearsPreviousDetailAndIgnoresStaleResponses() {
    val gatewayId = "gw-alpha"
    val detailA = detail("note-a", "Note A", "Body A")
    val detailB = detail("note-b", "Note B", "Body B")

    val loadedA = ConnectionUiState(
      profile = profile(gatewayId),
      notes = NotesUiState(gatewayId = gatewayId, selectedId = "note-a", detail = detailA),
    )
    val switchingToB = loadedA.copy(notes = beginOpenNoteState(loadedA.notes, gatewayId, "note-b"))
    assertEquals("note-b", switchingToB.notes.selectedId)
    assertNull(switchingToB.notes.detail)
    assertTrue(switchingToB.notes.detailLoading)

    val afterStaleSuccessA = applyOpenNoteResult(
      state = switchingToB,
      gatewayId = gatewayId,
      id = "note-a",
      revision = 1,
      currentRevision = 2,
      detail = detailA,
    )
    assertEquals(switchingToB, afterStaleSuccessA)

    val afterStaleErrorA = applyOpenNoteFailure(
      state = switchingToB,
      gatewayId = gatewayId,
      id = "note-a",
      revision = 1,
      currentRevision = 2,
    )
    assertEquals(switchingToB, afterStaleErrorA)

    val loadedB = applyOpenNoteResult(
      state = switchingToB,
      gatewayId = gatewayId,
      id = "note-b",
      revision = 2,
      currentRevision = 2,
      detail = detailB,
    )
    assertEquals(detailB, loadedB.notes.detail)
    assertFalse(loadedB.notes.detailLoading)

    val afterLateResultMismatchedId = applyOpenNoteResult(
      state = loadedB,
      gatewayId = gatewayId,
      id = "note-a",
      revision = 2,
      currentRevision = 2,
      detail = detailA,
    )
    assertEquals(loadedB, afterLateResultMismatchedId)
  }

  @Test
  fun gatewaySwitchHidesPreviousDetailDiscardsOldStateAndIgnoresStaleResponses() {
    val detailA = detail("note-shared-id", "Alpha Note", "Alpha body")
    val detailB = detail("note-shared-id", "Beta Note", "Beta body")
    val alphaNotes = NotesUiState(
      gatewayId = "gw-alpha",
      items = listOf(NoteSummary("note-alpha-item", "Alpha", "Snippet", "inbox", "thought", 1_000L, false, emptyList())),
      selectedId = "note-shared-id",
      detail = detailA,
    )

    val projectedForBeta = notesUiStateForGateway(alphaNotes, "gw-beta")
    assertEquals("gw-beta", projectedForBeta.gatewayId)
    assertNull(projectedForBeta.selectedId)
    assertNull(projectedForBeta.detail)
    assertTrue(projectedForBeta.items.isEmpty())

    val openedOnBeta = beginOpenNoteState(alphaNotes, "gw-beta", "note-shared-id")
    assertEquals("gw-beta", openedOnBeta.gatewayId)
    assertTrue(openedOnBeta.items.isEmpty())
    assertNull(openedOnBeta.detail)
    assertTrue(openedOnBeta.detailLoading)

    val betaState = ConnectionUiState(profile = profile("gw-beta"), notes = openedOnBeta)
    val afterStaleAlphaSuccess = applyOpenNoteResult(
      state = betaState,
      gatewayId = "gw-alpha",
      id = "note-shared-id",
      revision = 1,
      currentRevision = 1,
      detail = detailA,
    )
    assertEquals(betaState, afterStaleAlphaSuccess)

    val afterStaleAlphaFailure = applyOpenNoteFailure(
      state = betaState,
      gatewayId = "gw-alpha",
      id = "note-shared-id",
      revision = 1,
      currentRevision = 1,
    )
    assertEquals(betaState, afterStaleAlphaFailure)

    val betaLoaded = applyOpenNoteResult(
      state = betaState,
      gatewayId = "gw-beta",
      id = "note-shared-id",
      revision = 2,
      currentRevision = 2,
      detail = detailB,
    )
    assertEquals(detailB, betaLoaded.notes.detail)
    assertFalse(betaLoaded.notes.detailLoading)
  }
}
