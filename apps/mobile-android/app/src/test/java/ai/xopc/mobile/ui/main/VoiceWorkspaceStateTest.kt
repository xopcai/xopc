package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.VoiceAgentArtifact
import ai.xopc.mobile.gateway.VoiceApprovalRequest
import ai.xopc.mobile.gateway.VoiceSentAttachment
import ai.xopc.mobile.gateway.VoiceTranscriptEntry
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceWorkspaceStateTest {
  @Test fun zeroPollingApprovalLifecycleAndVoiceConfirmSafetyGuard() {
    val highRisk = VoiceApprovalRequest(
      requestId = "req-high",
      title = "Send external email",
      summary = "Emails external recipients",
      operation = "mail.send",
      riskLevel = "high",
      allowVoiceConfirm = false,
    )
    val lowRisk = VoiceApprovalRequest(
      requestId = "req-low",
      title = "Add reminder",
      summary = "Remind at 5pm",
      operation = "todo.create",
      riskLevel = "low",
      allowVoiceConfirm = true,
    )
    val mediumNoVoice = VoiceApprovalRequest(
      requestId = "req-med",
      title = "Update config",
      summary = "Changes gateway port",
      operation = "config.patch",
      riskLevel = "medium",
      allowVoiceConfirm = false,
    )

    var state = VoiceWorkspaceUiState()
    state = state
      .withApprovalRequested(highRisk)
      .withApprovalRequested(lowRisk)
      .withApprovalRequested(mediumNoVoice)

    assertEquals(3, state.pendingApprovals.size)
    assertEquals(3, state.badgeCount)
    assertFalse(state.canConfirmByVoice("req-high"))
    assertFalse(state.canConfirmByVoice("req-med"))
    assertTrue(state.canConfirmByVoice("req-low"))
    assertFalse(state.canConfirmByVoice("missing"))

    state = state.withApprovalResolving("req-high")
    assertTrue("req-high" in state.resolvingApprovalIds)

    state = state.withApprovalResolveFailed("req-high")
    assertFalse("req-high" in state.resolvingApprovalIds)
    assertEquals(3, state.pendingApprovals.size)

    state = state.withApprovalResolved("req-high")
    assertEquals(2, state.pendingApprovals.size)
    assertFalse(state.pendingApprovals.any { it.requestId == "req-high" })
  }

  @Test fun artifactsTranscriptsAndSentAttachmentsAreDeduplicatedAndBounded() {
    var state = VoiceWorkspaceUiState(attachmentSending = true)

    // Deduplicate artifact by artifactId and bound to MAX_ARTIFACTS
    for (i in 1..40) {
      state = state.withArtifact(
        VoiceAgentArtifact(artifactId = "art-$i", title = "Artifact $i", content = "body $i"),
      )
    }
    assertEquals(VoiceWorkspaceUiState.MAX_ARTIFACTS, state.artifacts.size)
    assertEquals("art-9", state.artifacts.first().artifactId)
    assertEquals("art-40", state.artifacts.last().artifactId)

    state = state.withArtifact(
      VoiceAgentArtifact(artifactId = "art-40", title = "Artifact 40 updated", content = "new body"),
    )
    assertEquals(VoiceWorkspaceUiState.MAX_ARTIFACTS, state.artifacts.size)
    assertEquals("Artifact 40 updated", state.artifacts.last().title)

    // Sent attachment clears attachmentSending and records item
    state = state.withSentAttachment(
      VoiceSentAttachment(
        attachmentId = "att-1",
        mimeType = "image/jpeg",
        caption = "Whiteboard photo",
        byteSize = 42_000,
      ),
    )
    assertFalse(state.attachmentSending)
    assertEquals(1, state.sentAttachments.size)
    assertEquals("Whiteboard photo", state.sentAttachments.first().caption)

    // Transcript ignores blank text and deduplicates by id
    state = state.withTranscriptEntry(VoiceTranscriptEntry(id = "u1", role = "user", text = "   "))
    assertTrue(state.transcriptEntries.isEmpty())
    state = state.withTranscriptEntry(VoiceTranscriptEntry(id = "u1", role = "user", text = "Hello"))
    state = state.withTranscriptEntry(VoiceTranscriptEntry(id = "a1", role = "assistant", text = "Hi there"))
    state = state.withTranscriptEntry(VoiceTranscriptEntry(id = "a1", role = "assistant", text = "Hi there!"))
    assertEquals(2, state.transcriptEntries.size)
    assertEquals("Hi there!", state.transcriptEntries.last().text)
  }

  @Test fun zeroHttpApprovalPollingInVoiceSources() {
    val candidates = listOf(File("src/main"), File("app/src/main"))
    val uiMain = candidates.first { it.resolve("java/ai/xopc/mobile/ui/main").isDirectory }
      .resolve("java/ai/xopc/mobile/ui/main")
    val assistantSource = File(uiMain, "GatewayViewModelAssistant.kt").readText()
    val controllerSource = File(uiMain, "RealtimeVoiceController.kt").readText()
    assertFalse(
      "GatewayViewModelAssistant must not poll /api/connectors/approvals",
      assistantSource.contains("/api/connectors/approvals"),
    )
    assertFalse(
      "RealtimeVoiceController must not poll /api/connectors/approvals",
      controllerSource.contains("/api/connectors/approvals"),
    )
    assertFalse(
      "RealtimeVoiceController must not keep legacy approvalJob polling loop",
      controllerSource.contains("approvalJob"),
    )
    val serviceSource = File(uiMain, "VoiceCallForegroundService.kt").readText()
    assertFalse(
      "VoiceCallForegroundController.updateCallState must not call startService() in background on Android 12+",
      serviceSource.contains("app.startService("),
    )
  }

  @Test fun resumeHandshakeAllowsSequenceGapsUntilSessionResumedThenEnforcesStrictContinuity() {
    // Fresh session.start enforces strict +1 continuity.
    assertTrue(isValidVoiceEventSequence(incomingSeq = 1, lastServerSeq = 0, eventType = "session.ready", resumingHandshake = false))
    assertFalse(isValidVoiceEventSequence(incomingSeq = 2, lastServerSeq = 0, eventType = "session.ready", resumingHandshake = false))
    assertFalse(isValidVoiceEventSequence(incomingSeq = 0, lastServerSeq = 0, eventType = "session.ready", resumingHandshake = false))

    // During session.resume handshake (!socketReady), replayed events may skip session.pong or >128 evicted events.
    assertTrue(isValidVoiceEventSequence(incomingSeq = 14, lastServerSeq = 10, eventType = "response.text.delta", resumingHandshake = true))
    assertTrue(isValidVoiceEventSequence(incomingSeq = 150, lastServerSeq = 14, eventType = "response.done", resumingHandshake = true))
    assertTrue(isValidVoiceEventSequence(incomingSeq = 155, lastServerSeq = 150, eventType = "session.resumed", resumingHandshake = true))
    // Duplicates or regressions are still rejected during resume handshake.
    assertFalse(isValidVoiceEventSequence(incomingSeq = 14, lastServerSeq = 14, eventType = "response.text.delta", resumingHandshake = true))
    assertFalse(isValidVoiceEventSequence(incomingSeq = 9, lastServerSeq = 14, eventType = "response.text.delta", resumingHandshake = true))

    // Once session.resumed completes (resumingHandshake = false), strict +1 continuity resumes.
    assertTrue(isValidVoiceEventSequence(incomingSeq = 156, lastServerSeq = 155, eventType = "input.transcript.delta", resumingHandshake = false))
    assertFalse(isValidVoiceEventSequence(incomingSeq = 158, lastServerSeq = 156, eventType = "input.transcript.delta", resumingHandshake = false))
    assertFalse(isValidVoiceEventSequence(incomingSeq = 156, lastServerSeq = 156, eventType = "input.transcript.delta", resumingHandshake = false))
  }
}
