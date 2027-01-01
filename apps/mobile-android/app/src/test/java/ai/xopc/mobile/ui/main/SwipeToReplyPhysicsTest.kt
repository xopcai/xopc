package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.ChatOutbox
import ai.xopc.mobile.gateway.ConversationMedia
import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.ConversationRepository
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.MessageReplyTo
import ai.xopc.mobile.gateway.PendingInput
import ai.xopc.mobile.gateway.QueuedChatInput
import ai.xopc.mobile.gateway.RunStreamEvent
import java.util.UUID
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SwipeToReplyPhysicsTest {

  @Test
  fun physicsConstantsMatchSpecification() {
    assertEquals(10f, SwipeToReplyPhysics.SLOP_DP, 0.001f)
    assertEquals(1.75f, SwipeToReplyPhysics.DIRECTION_RATIO, 0.001f)
    assertEquals(24f, SwipeToReplyPhysics.EDGE_EXCLUSION_DP, 0.001f)
    assertEquals(56f, SwipeToReplyPhysics.THRESHOLD_DP, 0.001f)
    assertEquals(44f, SwipeToReplyPhysics.REENTER_DP, 0.001f)
    assertEquals(74f, SwipeToReplyPhysics.MAX_OFFSET_DP, 0.001f)
    assertEquals(0.85f, SwipeToReplyPhysics.PRE_THRESHOLD_DAMPING, 0.001f)
    assertEquals(0.22f, SwipeToReplyPhysics.POST_THRESHOLD_DAMPING, 0.001f)
    assertTrue(SwipeToReplyPhysics.REBOUND_DAMPING_RATIO >= 0.90f)
    assertTrue(SwipeToReplyPhysics.REBOUND_STIFFNESS >= 650f)
  }

  @Test
  fun dampingPreAndPostThresholdWithRubberBandClamp() {
    val threshold = 56f
    val maxOffset = 74f

    // Rightward or zero drags do not shift the bubble.
    assertEquals(0f, SwipeToReplyPhysics.computeVisualOffsetPx(0f, threshold, maxOffset), 0.001f)
    assertEquals(0f, SwipeToReplyPhysics.computeVisualOffsetPx(25f, threshold, maxOffset), 0.001f)

    // Pre-threshold linear 0.85x damping.
    assertEquals(-17f, SwipeToReplyPhysics.computeVisualOffsetPx(-20f, threshold, maxOffset), 0.001f)
    assertEquals(-47.6f, SwipeToReplyPhysics.computeVisualOffsetPx(-56f, threshold, maxOffset), 0.001f)

    // Post-threshold rubber-band: -(47.6 + (absDx - 56) * 0.22).
    assertEquals(
      -(47.6f + 20f * 0.22f),
      SwipeToReplyPhysics.computeVisualOffsetPx(-76f, threshold, maxOffset),
      0.001f,
    )

    // Clamps cleanly at -MAX_OFFSET.
    assertEquals(-maxOffset, SwipeToReplyPhysics.computeVisualOffsetPx(-500f, threshold, maxOffset), 0.001f)
  }

  @Test
  fun thresholdAndReenterHysteresisFiresHapticOncePerCrossing() {
    val threshold = 56f
    val reenter = 44f

    // Below threshold -> idle, no haptic.
    val step1 = SwipeToReplyPhysics.evaluateArmedState(false, 55.9f, threshold, reenter)
    assertFalse(step1.armed)
    assertFalse(step1.triggerHaptic)

    // Cross >= 56 -> enters armed, fires haptic once.
    val step2 = SwipeToReplyPhysics.evaluateArmedState(step1.armed, 56f, threshold, reenter)
    assertTrue(step2.armed)
    assertTrue(step2.triggerHaptic)

    // Staying above threshold -> stays armed, no duplicate haptic.
    val step3 = SwipeToReplyPhysics.evaluateArmedState(step2.armed, 70f, threshold, reenter)
    assertTrue(step3.armed)
    assertFalse(step3.triggerHaptic)

    // Pulling back inside hysteresis band [44, 56) -> stays armed, no haptic.
    val step4 = SwipeToReplyPhysics.evaluateArmedState(step3.armed, 44f, threshold, reenter)
    assertTrue(step4.armed)
    assertFalse(step4.triggerHaptic)

    // Pulling back < 44 -> drops to idle, no haptic.
    val step5 = SwipeToReplyPhysics.evaluateArmedState(step4.armed, 43.9f, threshold, reenter)
    assertFalse(step5.armed)
    assertFalse(step5.triggerHaptic)

    // Re-crossing >= 56 -> arms again and fires haptic.
    val step6 = SwipeToReplyPhysics.evaluateArmedState(step5.armed, 60f, threshold, reenter)
    assertTrue(step6.armed)
    assertTrue(step6.triggerHaptic)
  }

  @Test
  fun gestureLockAndRightEdgeExclusion() {
    // Right-edge predictive back exclusion (24px zone on 400px screen).
    assertTrue(SwipeToReplyPhysics.isInRightEdgeExclusion(380f, 400f, 24f))
    assertTrue(SwipeToReplyPhysics.isInRightEdgeExclusion(376f, 400f, 24f))
    assertFalse(SwipeToReplyPhysics.isInRightEdgeExclusion(375.9f, 400f, 24f))

    // Sub-slop stays pending.
    assertEquals(SwipeToReplyGestureLock.Pending, SwipeToReplyPhysics.evaluateGestureLock(-6f, 2f, 10f))
    // Rightward drag rejected (yields to sidebar gesture).
    assertEquals(SwipeToReplyGestureLock.Rejected, SwipeToReplyPhysics.evaluateGestureLock(20f, 2f, 10f))
    // Vertical scroll rejected.
    assertEquals(SwipeToReplyGestureLock.Rejected, SwipeToReplyPhysics.evaluateGestureLock(-8f, 18f, 10f))
    // Diagonal where |dx| <= |dy| * 1.75 rejected so curved thumb scrolls yield to LazyColumn.
    assertEquals(SwipeToReplyGestureLock.Rejected, SwipeToReplyPhysics.evaluateGestureLock(-16f, 10f, 10f))
    // Dominant leftward drag locks.
    assertEquals(SwipeToReplyGestureLock.LockedLeft, SwipeToReplyPhysics.evaluateGestureLock(-20f, 10f, 10f))
  }

  @Test
  fun badgeScaleAndAlphaFollowDragProgress() {
    assertEquals(0f, SwipeToReplyPhysics.badgeProgress(0f, 47.6f), 0.001f)
    assertEquals(0.55f, SwipeToReplyPhysics.badgeScale(0f), 0.001f)
    assertEquals(1.0f, SwipeToReplyPhysics.badgeScale(1f), 0.001f)
    assertEquals(0.5f, SwipeToReplyPhysics.badgeAlpha(0.5f), 0.001f)
    assertEquals(1f, SwipeToReplyPhysics.badgeProgress(90f, 47.6f), 0.001f)
  }

  @Test
  fun quotableEligibilityRejectsStreamingFailedAndUnstableMessages() {
    val stableAssistant = ConversationMessage(
      id = "msg-1",
      role = "assistant",
      text = "Hello",
      transcriptEntryId = "entry-uuid-1",
    )
    assertTrue(isMessageQuotable(stableAssistant, isStreaming = false, isFailed = false))
    assertFalse(isMessageQuotable(stableAssistant, isStreaming = true, isFailed = false))
    assertFalse(isMessageQuotable(stableAssistant.copy(answerConfirmed = false), isStreaming = false, isFailed = false))
    assertFalse(isMessageQuotable(stableAssistant.copy(transcriptEntryId = null), isStreaming = false, isFailed = false))

    val userWithClientId = ConversationMessage(
      id = "cm-1",
      role = "user",
      text = "Hi",
      clientMessageId = "cm-1",
    )
    assertTrue(isMessageQuotable(userWithClientId, isStreaming = false, isFailed = false))
    assertFalse(isMessageQuotable(userWithClientId, isStreaming = false, isFailed = true))
  }

  @Test
  fun messageReplyToJsonParsingAndWireSerialization() {
    val fullJson = JSONObject()
      .put("messageId", "entry-123")
      .put("role", "assistant")
      .put("authorName", "Ada")
      .put("preview", "Sure, I can help with that.")
      .put("mediaSummary", "[Image]")
      .put("unavailable", false)

    val parsed = ConversationRepository.parseMessageReplyTo(fullJson)
    assertNotNull(parsed)
    assertEquals("entry-123", parsed!!.messageId)
    assertEquals("assistant", parsed.role)
    assertEquals("Ada", parsed.authorName)
    assertEquals("Sure, I can help with that.", parsed.preview)
    assertEquals("[Image]", parsed.mediaSummary)
    assertFalse(parsed.unavailable)

    // Wire JSON must contain ONLY strict reference keys (messageId, clientMessageId).
    val wire = ConversationRepository.replyToWireJson(parsed)
    assertNotNull(wire)
    assertEquals("entry-123", wire!!.getString("messageId"))
    assertFalse(wire.has("clientMessageId"))
    assertFalse(wire.has("preview"))
    assertFalse(wire.has("role"))
    assertFalse(wire.has("authorName"))

    // User reply with both transcriptEntryId and clientMessageId serializes both.
    val userReply = MessageReplyTo(
      messageId = "entry-user-1",
      role = "user",
      preview = "My earlier note",
      clientMessageId = "client-uuid-99",
    )
    val userWire = ConversationRepository.replyToWireJson(userReply)!!
    assertEquals("entry-user-1", userWire.getString("messageId"))
    assertEquals("client-uuid-99", userWire.getString("clientMessageId"))

    // Snapshot round-trip preserves all display fields.
    val snapshot = ConversationRepository.replyToSnapshotJson(userReply.copy(unavailable = true))
    val roundTripped = ConversationRepository.parseMessageReplyTo(snapshot)
    assertEquals(userReply.copy(unavailable = true), roundTripped)

    // Invalid / empty JSON returns null.
    assertNull(ConversationRepository.parseMessageReplyTo(JSONObject()))
    assertNull(ConversationRepository.parseMessageReplyTo(JSONObject().put("messageId", "x").put("role", "system")))
    assertNull(ConversationRepository.replyToWireJson(null))
  }

  @Test
  fun parseHistoryAndRealtimeUserMessagePreserveTranscriptEntryIdAndReplyTo() {
    val conversationId = "00000000-0000-0000-0000-000000000001"
    val historyRaw = JSONObject()
      .put(
        "session",
        JSONObject()
          .put("key", conversationId)
          .put("transcriptId", "tr-1")
          .put(
            "messages",
            JSONArray()
              .put(
                JSONObject()
                  .put("id", "m1")
                  .put("transcriptEntryId", "entry-a1")
                  .put("role", "assistant")
                  .put("content", "Here is the plan."),
              )
              .put(
                JSONObject()
                  .put("id", "m2")
                  .put("transcriptEntryId", "entry-u2")
                  .put("role", "user")
                  .put("content", "Looks great!")
                  .put(
                    "metadata",
                    JSONObject()
                      .put("clientMessageId", "cm-u2")
                      .put(
                        "replyTo",
                        JSONObject()
                          .put("messageId", "entry-a1")
                          .put("role", "assistant")
                          .put("authorName", "Ada")
                          .put("preview", "Here is the plan."),
                      ),
                  ),
              ),
          ),
      )
      .toString()

    val history = ConversationRepository.parseHistory("00000000-0000-0000-0000-000000000001", historyRaw)
    assertEquals(2, history.messages.size)
    assertEquals("entry-a1", history.messages[0].transcriptEntryId)
    assertNull(history.messages[0].replyTo)
    assertEquals("entry-u2", history.messages[1].transcriptEntryId)
    assertEquals("cm-u2", history.messages[1].clientMessageId)
    assertEquals("entry-a1", history.messages[1].replyTo?.messageId)
    assertEquals("Ada", history.messages[1].replyTo?.authorName)

    val rtUser = RunStreamEvent.parseUserMessage(
      JSONObject()
        .put("transcriptEntryId", "entry-u3")
        .put("content", "Follow up")
        .put(
          "metadata",
          JSONObject()
            .put("clientMessageId", "cm-u3")
            .put(
              "replyTo",
              JSONObject()
                .put("messageId", "entry-a1")
                .put("role", "assistant")
                .put("preview", "Here is the plan."),
            ),
        ),
    )
    assertNotNull(rtUser)
    assertEquals("entry-u3", rtUser!!.transcriptEntryId)
    assertEquals("entry-a1", rtUser.replyTo?.messageId)
  }

  @Test
  fun outboxAndPendingInputPreserveReplyToAcrossRestart() {
    val disk = mutableMapOf<String, String>()
    val profile = GatewayProfile("gw", "gateway", "public", "device", emptyList(), "")
    val outbox = ChatOutbox(disk::get) { k, v -> disk[k] = v }
    val reply = MessageReplyTo(
      messageId = "entry-42",
      role = "assistant",
      authorName = "Ada",
      preview = "Quoted snippet",
      mediaSummary = "[Image]",
    )
    val pending = PendingInput(
      clientMessageId = UUID.randomUUID().toString(),
      content = "Replying offline",
      replyTo = reply,
    )
    val queued = QueuedChatInput("00000000-0000-0000-0000-000000000002", "tr-2", pending)
    outbox.enqueue(profile, queued)

    val reloaded = ChatOutbox(disk::get) { k, v -> disk[k] = v }.list(profile)
    assertEquals(1, reloaded.size)
    assertEquals(reply, reloaded.single().input.replyTo)
  }

  @Test
  fun buildMessageReplyToSummarizesMediaWhenTextBlank() {
    val msg = ConversationMessage(
      id = "m-img",
      role = "user",
      text = "",
      media = listOf(ConversationMedia("1", "photo.png", "image", "image/png", 1024, "xopc-file:1")),
      transcriptEntryId = "entry-img",
      clientMessageId = "cm-img",
    )
    val built = buildMessageReplyTo(msg)
    assertEquals("entry-img", built.messageId)
    assertEquals("cm-img", built.clientMessageId)
    assertEquals("[Image]", built.mediaSummary)
    assertEquals("[Image]", built.preview)
  }

  @Test
  fun badgeVerticalAnchorCentersShortRowsAndTracksTouchOnTallRows() {
    // Short/normal row stays centered.
    assertEquals(0f, SwipeToReplyPhysics.computeBadgeTranslationYPx(80f, 15f, 120f, 28f), 0.001f)
    assertEquals(0f, SwipeToReplyPhysics.computeBadgeTranslationYPx(600f, null, 120f, 28f), 0.001f)
    // Tall row tracks finger Y relative to vertical center (300f), clamped to [28, 572].
    assertEquals(200f, SwipeToReplyPhysics.computeBadgeTranslationYPx(600f, 500f, 120f, 28f), 0.001f)
    assertEquals(-272f, SwipeToReplyPhysics.computeBadgeTranslationYPx(600f, 5f, 120f, 28f), 0.001f)
    assertEquals(272f, SwipeToReplyPhysics.computeBadgeTranslationYPx(600f, 598f, 120f, 28f), 0.001f)
  }

  @Test
  fun assistantMessageEndStreamEventParsesTranscriptEntryId() {
    val data = JSONObject()
      .put("runId", "run-1")
      .put("conversationId", "conv-1")
      .put(
        "payload",
        JSONObject()
          .put("messageId", "msg-1")
          .put("presentation", "answer")
          .put("transcriptEntryId", "entry-live-a1"),
      )
    val event = RunStreamEvent.parse("run:run-1", "assistant_message_end", data)
    assertNotNull(event)
    assertEquals("entry-live-a1", event!!.transcriptEntryId)
  }
}
