package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.AssistantRecord
import ai.xopc.mobile.gateway.SecretRequestView
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SecretRequestStateTest {
  @Test
  fun suggestionPollingCoversSlowPredictionsAndStops() {
    assertEquals(600L, suggestionPollDelay(0))
    assertEquals(1200L, suggestionPollDelay(8))
    assertNull(suggestionPollDelay(23))
    assertEquals(24_600L, (0..23).mapNotNull(::suggestionPollDelay).sum())
  }

  private fun sampleRequest(
    id: String = "sr-1",
    conversationId: String = "conv-assistant",
    status: String = "pending",
  ) = SecretRequestView(
    requestId = id,
    conversationId = conversationId,
    runId = "run-1",
    toolCallId = "call-1",
    label = "API Key",
    reason = "Authenticate request",
    delivery = "tool",
    status = status,
    supportsReference = false,
  )

  @Test
  fun activeSecretRequestSelectsFirstPendingAndBlocksNextTurnSuggestion() {
    val answered = sampleRequest(id = "sr-done", status = "saved")
    val pending = sampleRequest(id = "sr-pending", status = "pending")
    val base = ConnectionUiState(
      selectedConversationId = "conv-assistant",
      historyTranscriptId = "tx-1",
      realtimeStatus = "connected",
      secretRequests = listOf(answered, pending),
    )

    assertEquals("sr-pending", base.activeSecretRequest?.requestId)
    assertFalse(base.canSuggestNextTurn())

    val resolved = base.copy(secretRequests = listOf(answered, pending.copy(status = "declined")))
    assertNull(resolved.activeSecretRequest)
    assertTrue(resolved.canSuggestNextTurn())
  }

  @Test
  fun snapshotCurrentChatAndForAdaRootPreserveSecretRequests() {
    val assistantId = "11111111-1111-1111-1111-111111111111"
    val otherId = "22222222-2222-2222-2222-222222222222"
    val assistantReq = sampleRequest(id = "sr-p", conversationId = assistantId, status = "pending")
    val otherReq = sampleRequest(id = "sr-o", conversationId = otherId, status = "saved")

    val assistantState = ConnectionUiState(
      selectedConversationId = assistantId,
      secretRequests = listOf(assistantReq),
      me = MeUiState(
        agent = AssistantRecord(
          agentId = "ada",
          displayName = "Ada",
          appearance = "loopi",
          state = "ready",
          conversationId = assistantId,
          errorMessage = null,
        ),
      ),
    )
    val snapshot = assistantState.snapshotCurrentChat()!!
    assertEquals(listOf(assistantReq), snapshot.secretRequests)

    val switchingToOther = assistantState.copy(
      selectedConversationId = otherId,
      secretRequests = listOf(otherReq),
      secretRequestBusy = true,
      secretRequestError = "stale",
      assistantChatSnapshot = snapshot,
    )
    val adaRoot = switchingToOther.forAdaRoot()
    assertEquals(assistantId, adaRoot.selectedConversationId)
    assertEquals(listOf(assistantReq), adaRoot.secretRequests)
    assertFalse(adaRoot.secretRequestBusy)
    assertNull(adaRoot.secretRequestError)

    val coldAdaRoot = switchingToOther.copy(assistantChatSnapshot = null).forAdaRoot()
    assertTrue(coldAdaRoot.secretRequests.isEmpty())
    assertFalse(coldAdaRoot.secretRequestBusy)
    assertNull(coldAdaRoot.secretRequestError)
  }

  @Test
  fun executeSecretSubmissionPropagatesCancellationAndHandlesFailure() = runTest {
    assertTrue(executeSecretSubmission { true })
    assertFalse(executeSecretSubmission { false })
    assertFalse(executeSecretSubmission { throw IllegalStateException("network") })
    var cancelled = false
    try {
      executeSecretSubmission { throw CancellationException("cancelled") }
    } catch (_: CancellationException) {
      cancelled = true
    }
    assertTrue(cancelled)
  }
}
