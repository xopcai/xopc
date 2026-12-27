package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.ConversationNarration
import ai.xopc.mobile.gateway.ConversationRepository
import ai.xopc.mobile.gateway.GeneratedMediaKind
import ai.xopc.mobile.gateway.RunStreamEvent
import ai.xopc.mobile.gateway.generatedMediaByReply
import ai.xopc.mobile.gateway.parseGeneratedMedia
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ChatRenderingTest {
  @Test fun longReplayCrossesPublishedAndBufferedTextWithoutDuplicatingTheSeam() {
    val buffer = ChatStreamBuffer()
    val text = "甲😀".repeat(100_000)
    val rows = listOf(ConversationMessage("a", "assistant", text))
    assertTrue(buffer.append("a", "r", rows, "乙", text.length))
    assertFalse(buffer.append("a", "r", rows, "😀错", text.length - 2))
    assertTrue(buffer.append("a", "r", rows, "😀乙丙", text.length - 2, true))
    val result = buffer.drain(rows).single()
    assertEquals(text + "乙丙", result.text)
    assertTrue(result.conversationSurface)
    assertEquals(text, rows.single().text)
  }

  @Test fun streamingProjectionReusesPrefixAndResolvesCrossBoundaryKeyCollisions() {
    val saved = List(10_000) { ConversationMessage("m$it", "user", "history") }
    val history = ChatPresentationHistory(saved)
    val live = ConversationMessage("assistant", "assistant", "new", renderId = "m1")
    val first = history.withLive(listOf(live))
    val second = history.withLive(listOf(live.copy(text = "updated")))
    assertSame(saved.first(), second.first())
    assertEquals("new", first.last().text)
    assertEquals("updated", second.last().text)
    assertEquals(ensureUniqueRenderIds(saved + live), first)
    assertEquals(first.last().renderId, second.last().renderId)
    assertEquals(10_001, second.map { it.renderId }.toSet().size)
  }

  @Test fun genericA2uiCardIsVisibleFromTheRunAndFromCardOnlyHistory() {
    val id = "11111111-1111-4111-8111-111111111111"
    val packet = """{"version":"v0.9","createSurface":{"surfaceId":"card","catalogId":"https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"}}"""
    val event = RunStreamEvent.parse("run:run", "ui_surface", JSONObject("""
      {"runId":"run","conversationId":"$id","payload":{"kind":"a2ui_surface","surfaceId":"card",
        "operation":"open","revision":1,"messagesV09":[$packet]}}
    """.trimIndent()))!!
    val live = ConversationMessage("a2ui:card", "assistant", "", turnId = "run", a2uiSurfaces = event.a2uiSurfaces)
    assertEquals("card", chatPresentationMessages(emptyList(), listOf(live)).single().a2uiSurfaces.single().id)
    val saved = ConversationRepository.parseHistory(id, """
      {"session":{"key":"$id","messages":[{"id":"saved","role":"assistant","turnId":"run","content":"",
        "deliveries":[{"version":1,"operation":"created","presentation":{"kind":"a2ui_surface","surfaceId":"card",
          "fallbackMarkdown":"Card fallback","messagesV09":[$packet]}}]}]}}
    """.trimIndent()).messages
    val combined = chatPresentationMessages(saved, listOf(live)).single().a2uiSurfaces.single()
    assertEquals(1, combined.revision)
    assertEquals("Card fallback", combined.fallback)
    assertEquals(event.a2uiSurfaces.single().messages, chatPresentationMessages(saved, emptyList()).single().a2uiSurfaces.single().messages)
  }

  @Test fun chatConnectionNoticeDistinguishesShortOutagesAndSyncFailures() {
    assertNull(chatConnectionNoticeTitle("reconnecting", 0, true))
    assertEquals(R.string.chat_network_reconnecting, chatConnectionNoticeTitle("reconnecting", 1, false))
    assertEquals(R.string.chat_gateway_unreachable, chatConnectionNoticeTitle("reconnecting", 2, false))
    assertEquals(R.string.chat_network_offline, chatConnectionNoticeTitle("network_offline", 2, true))
    assertEquals(R.string.chat_sync_interrupted, chatConnectionNoticeTitle("connected", 0, true))
    assertNull(chatConnectionNoticeTitle("connected", 2, false))
    assertEquals(
      R.string.chat_gateway_auth_expired,
      chatConnectionNoticeTitle(
        "offline",
        0,
        false,
        transportPhase = ai.xopc.mobile.gateway.TransportPhase.BLOCKED,
        blockedReason = ai.xopc.mobile.gateway.BlockedReason.AUTHENTICATION,
      ),
    )
    assertEquals(
      R.string.chat_gateway_update_required,
      chatConnectionNoticeTitle(
        "offline",
        0,
        false,
        transportPhase = ai.xopc.mobile.gateway.TransportPhase.BLOCKED,
        blockedReason = ai.xopc.mobile.gateway.BlockedReason.UNSUPPORTED,
      ),
    )
    assertEquals(
      R.string.chat_gateway_blocked,
      chatConnectionNoticeTitle(
        "offline",
        0,
        false,
        transportPhase = ai.xopc.mobile.gateway.TransportPhase.BLOCKED,
        blockedReason = ai.xopc.mobile.gateway.BlockedReason.CONFIGURATION,
      ),
    )
  }

  @Test fun workspaceImagesCollapseOnlyMatchingViewLinks() {
    val nodes = projectMarkdown("[查看高清图片](/xopc/workspace/file?path=cat.jpg)\n\n![Cat](xopc://workspace/file?path=cat.jpg)", emptyList())
    assertTrue(redundantMarkdownImageLink(nodes[0].node, nodes[1].node))
    val download = projectMarkdown("[下载图片](/xopc/workspace/file?path=cat.jpg)\n\n![Cat](xopc://workspace/file?path=cat.jpg)", emptyList())
    assertTrue(!redundantMarkdownImageLink(download[0].node, download[1].node))
    val other = projectMarkdown("[查看大图](/xopc/workspace/file?path=other.jpg)\n\n![Cat](xopc://workspace/file?path=cat.jpg)", emptyList())
    assertTrue(!redundantMarkdownImageLink(other[0].node, other[1].node))
  }

  @Test fun stagesStayOrderedWhileDraftsArePendingAndDisappearWithTheFinalAnswer() {
    var progress = AssistantRunProgress("run")
    (1..4).forEach { progress = progress.record("stage-$it", "阶段 $it") }
    progress = progress.record("stage-4", "重放")
    assertEquals(listOf("阶段 1", "阶段 2", "阶段 3", "阶段 4"), progress.visibleStages(false).map { it.text })
    assertEquals(listOf("stage-2", "stage-3", "stage-4"), progress.visibleStages(false).takeLast(3).map { it.id })
    assertTrue(progress.visibleStages(true).isEmpty())
    assertTrue(progress.copy(status = "success").visibleStages(false).isEmpty())
    assertEquals(4, progress.stages.size)
  }

  @Test fun terminalStatesRetainStagesAndNewRunsStartClean() {
    val progress = AssistantRunProgress("run").record("stage", "正在安装")
    listOf("error", "cancelled", "suspended").forEach { status ->
      val stopped = progress.copy(status = status)
      assertEquals(status, stopped.terminalStatus)
      assertEquals("正在安装", stopped.visibleStages(true).single().text)
      assertEquals(stopped, stopped.forRun("run"))
      assertTrue(stopped.forRun("next").stages.isEmpty())
      assertEquals(null, stopped.forRun("next").terminalStatus)
    }
  }

  @Test fun historyRecoveryRestoresPublicStagesWithoutDuplicatingReplayOrMixingTurns() {
    val progress = AssistantRunProgress("run").record("stage-2", "安装中")
    val history = listOf(
      ConversationMessage("saved", "assistant", "", "run", narrations = listOf(
        ConversationNarration("stage-1", "确认连接"), ConversationNarration("stage-2", "安装中"))),
      ConversationMessage("other", "assistant", "", "old", narrations = listOf(ConversationNarration("private", "其他会话"))),
    )
    val restored = progress.restore(history)
    assertEquals(listOf("确认连接", "安装中"), restored.visibleStages(false).map { it.text })
    assertEquals(restored, restored.restore(history))
  }

  @Test fun transportDraftsWaitForAnswerClassification() {
    val buffer = ChatStreamBuffer()
    assertTrue(buffer.append("draft", "run", emptyList(), "Checking the sources", 0))
    val drafts = buffer.drain(emptyList())
    assertEquals("Checking the sources", drafts.single().text)
    assertTrue(chatPresentationMessages(emptyList(), drafts).isEmpty())
    val confirmed = drafts.map { it.copy(answerConfirmed = true) }
    assertEquals(confirmed, chatPresentationMessages(emptyList(), confirmed))
  }

  @Test fun completedToolOnlyMessagesDoNotLeaveEmptyCards() {
    val process = ConversationMessage("tool", "assistant", "", "run", hasNonTextContent = true)
    assertTrue(chatPresentationMessages(listOf(process), emptyList()).isEmpty())
  }

  @Test fun generatedMediaOnlyReplyStaysInChatAfterLiveTextArrives() {
    val saved = ConversationMessage("media", "assistant", "", "turn", generatedMediaIds = listOf("song"))
    val live = ConversationMessage("answer", "assistant", "Ready", "turn")
    val row = chatPresentationMessages(listOf(saved), listOf(live)).single()
    assertEquals("media", row.renderId)
    assertEquals(listOf("song"), row.generatedMediaIds)
  }

  @Test fun historicalGeneratedMediaReappearsOnlyWithItsOriginalReply() {
    val items = parseGeneratedMedia(JSONObject("""{"jobs":[
      {"id":"old-song","state":"completed"},
      {"id":"failed-song","state":"failed"},
      {"id":"new-song","state":"queued"}
    ]}"""), GeneratedMediaKind.Music) + parseGeneratedMedia(JSONObject("""{"transcriptId":"current","jobs":[
      {"id":"completed-video","state":"completed","transcriptId":"current"},
      {"id":"failed-video","state":"failed","transcriptId":"current"},
      {"id":"active-video","state":"running","transcriptId":"current"}
    ],"draft":{"id":"draft-video","revision":1}}"""), GeneratedMediaKind.Video)
    val latest = ConversationMessage("latest", "assistant", "A newer reply")
    val original = ConversationMessage("original", "assistant", "", generatedMediaIds = listOf("old-song", "completed-video"))

    assertEquals(mapOf("" to listOf("new-song", "active-video")),
      generatedMediaByReply(items, listOf(latest)).mapValues { (_, cards) -> cards.map { it.id } })
    assertEquals(mapOf("" to listOf("new-song", "active-video"), original.renderId to listOf("old-song", "completed-video")),
      generatedMediaByReply(items, listOf(original, latest)).mapValues { (_, cards) -> cards.map { it.id } })
  }

  @Test fun generatedMediaCreditEstimateUsesTenThousandMicroPerCredit() {
    assertEquals("预估 30.00 积分", formatGeneratedMediaCreditEstimate(300_000L, zh = true))
    assertEquals("Estimated 30.00 credits", formatGeneratedMediaCreditEstimate(300_000L, zh = false))
    assertEquals("预估 8.43 积分", formatGeneratedMediaCreditEstimate(84_320L, zh = true))
    assertEquals("Estimated 0.50 credits", formatGeneratedMediaCreditEstimate(5_000L, zh = false))
    assertEquals("Estimated 0.00 credits", formatGeneratedMediaCreditEstimate(-100L, zh = false))
  }

  @Test fun historyAndLiveSegmentsShareOnePresentationRow() {
    val saved = ConversationMessage("a", "assistant", "First", "r")
    val live = ConversationMessage("b", "assistant", "Second", "r")
    val rows = chatPresentationMessages(listOf(saved), listOf(live))
    assertEquals(1, rows.size)
    assertEquals("First\nSecond", rows.single().text)
    assertEquals(saved.renderId, rows.single().renderId)
    assertEquals(setOf("a", "b"), rows.single().sourceIds)
    assertEquals(listOf(saved), chatPresentationMessages(listOf(saved), listOf(saved)))
  }

  @Test fun publishedReplyWithDifferentHistoryIdAppearsOnce() {
    val saved = ConversationMessage("row-4", "assistant", "Ready", "r")
    val published = ConversationMessage("msg_r_1", "assistant", "Ready\n", "r")
    val separateTurn = ConversationMessage("msg_other_1", "assistant", "Ready", "other")

    val rows = chatPresentationMessages(listOf(saved), listOf(published, separateTurn))

    assertEquals(listOf("Ready", "Ready"), rows.map { it.text })
    assertEquals(saved.id, rows.first().id)
    assertEquals(saved.renderId, rows.first().renderId)
    assertEquals(setOf(saved.id, published.id), rows.first().sourceIds)
  }

  @Test fun aReplayedPacketCanExtendAnIncompleteReceivedPrefix() {
    val buffer = ChatStreamBuffer()
    val visible = listOf(ConversationMessage("m", "assistant", "Hello wor", "r"))
    assertTrue(buffer.append("m", "r", visible, "world", 6))
    assertEquals("Hello world", buffer.drain(visible).single().text)
  }
  @Test fun codePreviewIsExplicitAndTheOriginalRemainsComplete() {
    val source = (0 until 100).joinToString("\n") { "line $it" }
    assertEquals(40, markdownCodePreview(source).lines().size)
    assertTrue(source.endsWith("line 99"))
  }
  @Test fun linksRetainInternalRoutesAndRejectExecutableOrCredentialedExternalTargets() {
    assertEquals("note", messageLinkTarget("/notes/report.md")?.kind)
    assertEquals("a", messageLinkTarget("/automations/a")?.id)
    assertEquals("a", messageLinkTarget("#/automations?automation=a")?.id)
    assertNull(messageLinkTarget("/automations?automation=bad id"))
    assertEquals("docs/中文.md", messageLinkTarget("xopc://workspace/file?path=docs%2F%E4%B8%AD%E6%96%87.md")?.id)
    assertNull(messageLinkTarget("xopc://workspace/file?path=../secrets"))
    assertTrue(externalMessageLink("http://example.com/page"))
    assertFalse(externalMessageLink("https://user:password@example.com/page"))
    assertFalse(externalMessageLink("javascript:alert(1)"))
  }
  @Test fun receivedOffsetsAndReplayAreIndependentOfUiCommit() {
    val buffer = ChatStreamBuffer()
    assertTrue(buffer.append("a", "r", emptyList(), "你😀", 0))
    assertTrue(buffer.append("a", "r", emptyList(), "你😀好", 0))
    assertFalse(buffer.append("a", "r", emptyList(), "gap", 8))
    val committed = buffer.drain(emptyList())
    assertEquals("你😀好", committed.single().text)
    assertTrue(buffer.append("b", "r", committed, "B", 0))
    assertEquals(listOf("a", "b"), buffer.drain(committed).map { it.id })
  }

  @Test fun missingPrefixDoesNotReplaceRetainedContent() {
    val previous = listOf(ConversationMessage("m", "assistant", "hello", "r"))
    val buffer = ChatStreamBuffer()
    assertFalse(buffer.append("m", "r", previous, "different", 0))
    assertFalse(buffer.append("m", "r", previous, "bad", -1))
    assertEquals(previous, buffer.drain(previous))
  }

  @Test fun markdownKeepsPrefixNodeAndTailIdentity() {
    val first = projectMarkdown("# Title\n\nPartial")
    val next = projectMarkdown("# Title\n\nPartial **bold**", first)
    assertSame(first[0], next[0])
    assertEquals(first[1].id, next[1].id)
    assertNotEquals(first[1].fingerprint, next[1].fingerprint)
  }

  @Test fun changedReferenceDefinitionInvalidatesTheDependentPrefix() {
    val first = projectMarkdown("[docs][ref]\n\n[ref]: https://example.com/one")
    val next = projectMarkdown("[docs][ref]\n\n[ref]: https://example.com/two", first)
    assertEquals(first[0].id, next[0].id)
    assertNotEquals(first[0].fingerprint, next[0].fingerprint)
  }

  @Test fun longRepliesAreRetainedWithoutSilentTruncation() {
    val buffer = ChatStreamBuffer()
    val text = "a".repeat(100_000)
    assertTrue(buffer.append("m", "r", emptyList(), text, 0))
    assertEquals(text, buffer.drain(emptyList()).single().text)
  }

  @Test fun conversationSurfaceStreamsImmediatelyAndSuppressesSilentReplyPrefix() {
    val buffer = ChatStreamBuffer()
    assertTrue(buffer.append("silent", "r", emptyList(), "NO_", 0, conversationSurface = true))
    val silentDraft = buffer.drain(emptyList())
    assertTrue(chatPresentationMessages(emptyList(), silentDraft).isEmpty())

    assertTrue(buffer.append("m1", "r", emptyList(), "先给你看结论。", 0, conversationSurface = true))
    val live = buffer.drain(emptyList())
    assertEquals(listOf("先给你看结论。"), chatPresentationMessages(emptyList(), live).map { it.text })
  }

  @Test fun liveActivityTracksToolLifecycleCountsAndGroupedSteps() {
    var progress = AssistantRunProgress("r")
    assertNull(progress.runningTool)
    assertEquals(0, progress.completedToolCount)

    progress = progress.apply(
      ai.xopc.mobile.gateway.RunStreamEvent(
        runId = "r", conversationId = "c", type = "tool_start",
        messageId = null, delta = null, offset = null,
        toolCallId = "t1", toolName = "web_search", toolLabel = "联网检索", toolAmbientLabel = "联网查资料", toolTarget = "xopc",
      )
    )
    assertEquals("t1", progress.runningTool?.id)
    assertEquals(listOf("联网检索"), progress.executionDrawerRows(isAssistant = false).map { it.title })
    assertEquals(listOf("联网查资料"), progress.executionDrawerRows(isAssistant = true).map { it.title })

    progress = progress.apply(
      ai.xopc.mobile.gateway.RunStreamEvent(
        runId = "r", conversationId = "c", type = "tool_end",
        messageId = null, delta = null, offset = null,
        status = "success", toolCallId = "t1", toolName = "web_search",
      )
    )
    assertNull(progress.runningTool)
    assertEquals(1, progress.completedToolCount)

    progress = progress.apply(
      ai.xopc.mobile.gateway.RunStreamEvent(
        runId = "r", conversationId = "c", type = "tool_start",
        messageId = null, delta = null, offset = null,
        toolCallId = "t2", toolName = "tool_search", toolInternal = true,
      )
    )
    progress = progress.apply(
      ai.xopc.mobile.gateway.RunStreamEvent(
        runId = "r", conversationId = "c", type = "tool_end",
        messageId = null, delta = null, offset = null,
        status = "success", toolCallId = "t2", toolName = "tool_search", toolInternal = true,
      )
    )
    assertEquals(2, progress.completedToolCount)
    assertEquals(1, progress.executionDrawerRows(isAssistant = false).size)
  }

  @Test fun adaptiveStreamPacerSmoothsSingleCharBurstAndRespectsGraphemeBoundaries() {
    val text = "好" + "这是一段模拟突发返回的长回复内容。".repeat(8)
    val pacer = AdaptiveStreamPacer(initialLength = 1)
    pacer.observe(text.length, nowMs = 250L)

    var displayed = 1
    var now = 274L
    val steps = mutableListOf<Int>()
    while (displayed < text.length && steps.size < 40) {
      val next = pacer.nextLength(displayed, text, nowMs = now, streamEnded = false)
      assertTrue(next > displayed)
      steps += next - displayed
      displayed = next
      now += 24L
    }

    assertEquals(text.length, displayed)
    assertTrue("Expected multi-step smooth drain, got $steps", steps.size >= 8)
    assertTrue("First step after burst should ease in gently, got ${steps.first()}", steps.first() <= 4)

    val emojiText = "你😀好👨‍👩‍👧‍👦结束"
    val boundary = AdaptiveStreamPacer.graphemeBoundary(emojiText, 2, 0)
    assertFalse(Character.isLowSurrogate(emojiText[boundary]))
    assertEquals(1, AdaptiveStreamPacer.initialDisplayLength("好", isLiveConversation = true, revealAnswer = false))
    assertEquals(4, AdaptiveStreamPacer.initialDisplayLength("好的，我来帮你整理一下", isLiveConversation = true, revealAnswer = false))
    assertEquals(300, AdaptiveStreamPacer.initialDisplayLength("字".repeat(300), isLiveConversation = true, revealAnswer = false))
    assertEquals(10, AdaptiveStreamPacer.initialDisplayLength("历史消息已经完整完成", isLiveConversation = false, revealAnswer = false))
    assertEquals(24L, AdaptiveStreamPacer.commitIntervalMs("普通文本"))
    assertEquals(40L, AdaptiveStreamPacer.commitIntervalMs("```kotlin\nval x = 1"))
    assertEquals(56L, AdaptiveStreamPacer.commitIntervalMs("| a | b |\n| --- | --- |\n| 1 | 2 |"))
  }

  @Test fun chatPresentationAndHistoryParsingGuaranteeUniqueRenderIds() {
    val dupClientJson = """
      {"session":{"key":"c1","messages":[
        {"id":"u1","role":"user","content":"hi","metadata":{"clientMessageId":"dup-client"}},
        {"id":"u2","role":"user","content":"hi again","metadata":{"clientMessageId":"dup-client"}}
      ]}}
    """.trimIndent()
    val parsed = ConversationRepository.parseHistory("c1", dupClientJson).messages
    assertEquals(2, parsed.map { it.renderId }.toSet().size)

    val history = listOf(
      ConversationMessage("row-5", "assistant", "Answer", turnId = "r1", sourceIds = setOf("row-5"), renderId = "live-1"),
      ConversationMessage("u2", "user", "Follow up", renderId = "u2"),
    )
    val live = listOf(
      ConversationMessage("live-1", "assistant", "Answer", turnId = "r1", sourceIds = setOf("live-1"), renderId = "live-1", answerConfirmed = true),
    )
    val presented = chatPresentationMessages(history, live)
    assertEquals(presented.size, presented.map { it.renderId }.toSet().size)

    val splitCollision = ensureUniqueRenderIds(listOf(
      ConversationMessage("m1", "assistant", "Part 1", renderId = "shared"),
      ConversationMessage("m2", "assistant", "Part 2", renderId = "shared"),
      ConversationMessage("m3", "assistant", "Part 3", renderId = "shared"),
    ))
    assertEquals(3, splitCollision.map { it.renderId }.toSet().size)
  }

  @Test fun markdownSelectableTextRetainsMathHtmlAndTables() {
    val math = markdownSelectableText("\$\$\nE = mc^2\n\$\$").text
    assertTrue("Expected math fallback text, got '$math'", math.contains("E = mc^2"))

    val html = markdownSelectableText("<div>Important block</div>").text
    assertTrue("Expected html block text, got '$html'", html.contains("Important block"))

    val table = markdownSelectableText("| A | B |\n| --- | --- |\n| 1 | 2 |").text
    assertTrue("Expected table cells, got '$table'", table.contains("A") && table.contains("2"))
  }

  @Test fun scheduleProposalOnlyAssistantMessageRemainsVisibleInTimeline() {
    val proposal = ai.xopc.mobile.gateway.ChatScheduleProposal(
      scheduleId = "sched-1",
      conversationId = "11111111-1111-4111-8111-111111111111",
      mode = "watch",
      prompt = "Check CI",
      schedule = ai.xopc.mobile.gateway.ChatScheduleRule.Interval(15 * 60_000L),
    )
    val msg = ConversationMessage("sched-msg", "assistant", "", hasNonTextContent = true, scheduleProposals = listOf(proposal))
    assertEquals(listOf("sched-msg"), chatPresentationMessages(listOf(msg), emptyList()).map { it.id })
  }

  @Test fun sendingNewMessageDoesNotDuplicatePreviouslySavedLiveReply() {
    val saved = ConversationMessage("row-4", "assistant", "Ready", turnId = "r1")
    val optimisticUser = ConversationMessage("client-2", "user", "Follow up")
    val staleLive = ConversationMessage("msg_r1_1", "assistant", "Ready\n", turnId = "r1", answerConfirmed = true)

    assertTrue(retainUnsavedLiveMessages(listOf(staleLive), listOf(saved), activeRunId = null).isEmpty())

    val rows = ChatPresentationHistory(listOf(saved, optimisticUser)).withLive(listOf(staleLive))
    assertEquals(listOf("Ready", "Follow up"), rows.map { it.text })
    assertEquals(listOf("assistant", "user"), rows.map { it.role })
  }

  @Test fun retainUnsavedLiveMessagesHandlesCombinedSegmentsAndKeepsUnsavedTurns() {
    val savedCombined = ConversationMessage("row-5", "assistant", "First\nSecond", turnId = "r1")
    val livePart1 = ConversationMessage("msg_r1_1", "assistant", "First", turnId = "r1")
    val livePart2 = ConversationMessage("msg_r1_2", "assistant", "Second", turnId = "r1")
    val unsavedNext = ConversationMessage("msg_r2_1", "assistant", "Next answer", turnId = "r2")

    assertEquals(
      listOf("msg_r2_1"),
      retainUnsavedLiveMessages(listOf(livePart1, livePart2, unsavedNext), listOf(savedCombined), activeRunId = "r2").map { it.id },
    )
  }

  @Test fun trailingOptimisticUserStaysAfterUnsavedPreviousReply() {
    val previousUser = ConversationMessage("u1", "user", "First")
    val unsavedPreviousReply = ConversationMessage("msg_r1_1", "assistant", "First reply", turnId = "r1")
    val optimisticUser = ConversationMessage("client-2", "user", "Second")

    val rows = ChatPresentationHistory(listOf(previousUser)).withLive(
      live = listOf(unsavedPreviousReply),
      trailingOptimistic = optimisticUser,
    )
    assertEquals(listOf("First", "First reply", "Second"), rows.map { it.text })
    assertEquals(listOf("user", "assistant", "user"), rows.map { it.role })
  }

  @Test fun liveSteeredUserMessageIsNotMergedIntoSameTurnAssistantReply() {
    val initialUser = ConversationMessage("u1", "user", "Check today's flights")
    val preSteerReply = ConversationMessage("msg_r1_1", "assistant", "Checking today.", turnId = "r1", answerConfirmed = true)
    val steeredUser = ConversationMessage("cm-steer-1", "user", "Actually check tomorrow", turnId = "r1")
    val postSteerReply = ConversationMessage("msg_r1_2", "assistant", "Sure, checking tomorrow.", turnId = "r1")

    val rows = ChatPresentationHistory(listOf(initialUser)).withLive(
      live = listOf(preSteerReply, steeredUser, postSteerReply),
    )
    assertEquals(listOf("user", "assistant", "user", "assistant"), rows.map { it.role })
    assertEquals(
      listOf("Check today's flights", "Checking today.", "Actually check tomorrow", "Sure, checking tomorrow."),
      rows.map { it.text },
    )
  }

  @Test fun persistedSteeredUserMatchedByClientRenderIdDeduplicatesLiveOptimisticRow() {
    val persistedSteer = ConversationMessage(
      id = "msg_server_2",
      role = "user",
      text = "Actually check tomorrow",
      turnId = "r1",
      renderId = "cm-steer-1",
    )
    val liveOptimisticSteer = ConversationMessage(
      id = "cm-steer-1",
      role = "user",
      text = "Actually check tomorrow",
      turnId = "r1",
    )
    val postSteerReply = ConversationMessage(
      id = "msg_r1_2",
      role = "assistant",
      text = "Sure, checking tomorrow.",
      turnId = "r1",
    )

    val retained = retainUnsavedLiveMessages(
      liveMessages = listOf(liveOptimisticSteer, postSteerReply),
      savedMessages = listOf(persistedSteer),
      activeRunId = "r1",
    )
    assertEquals(listOf("msg_r1_2"), retained.map { it.id })

    val rows = ChatPresentationHistory(listOf(persistedSteer)).withLive(
      live = listOf(liveOptimisticSteer, postSteerReply),
    )
    assertEquals(listOf("user", "assistant"), rows.map { it.role })
    assertEquals(listOf("Actually check tomorrow", "Sure, checking tomorrow."), rows.map { it.text })
    assertEquals(listOf("cm-steer-1", "msg_r1_2"), rows.map { it.renderId })
  }

  @Test fun parseUserMessageDecodesSteeredAttachmentsWithoutText() {
    val frame = org.json.JSONObject(
      """
      {
        "runId": "r-img",
        "conversationId": "conv-1",
        "payload": {
          "message": {
            "role": "user",
            "turnId": "r-img",
            "content": "",
            "attachments": [
              {
                "id": "att-1",
                "type": "image",
                "name": "design.png",
                "mimeType": "image/png",
                "size": 2048,
                "uri": "xopc-media:att-1.png"
              },
              {
                "id": "att-2",
                "type": "file",
                "name": "spec.pdf",
                "mimeType": "application/pdf",
                "size": 4096,
                "uri": "xopc-media:att-2.pdf"
              }
            ],
            "metadata": { "steered": true, "clientMessageId": "cm-steer-img" },
            "timestamp": 1730000001000
          }
        }
      }
      """.trimIndent(),
    )
    val event = ai.xopc.mobile.gateway.RunStreamEvent.parse("run:r-img", "user_message", frame)
    val userMessage = event?.userMessage
    assertEquals("cm-steer-img", userMessage?.clientMessageId)
    assertEquals("", userMessage?.text)
    assertEquals(true, userMessage?.steered)
    assertEquals(listOf("xopc-media:att-1.png", "xopc-media:att-2.pdf"), userMessage?.media?.map { it.uri })
  }

  @Test fun attachmentOnlyLiveSteeredUserMessageRendersAndDeduplicatesWithSavedHistory() {
    val image = ai.xopc.mobile.gateway.ConversationMedia(
      id = "att-1",
      name = "design.png",
      type = "image",
      mimeType = "image/png",
      size = 2048L,
      uri = "xopc-media:att-1.png",
    )
    val liveSteer = ConversationMessage(
      id = "steer:r1:1",
      role = "user",
      text = "",
      turnId = "r1",
      hasNonTextContent = true,
      media = listOf(image),
    )
    val postSteerReply = ConversationMessage(
      id = "msg_r1_2",
      role = "assistant",
      text = "Got the image.",
      turnId = "r1",
    )

    val liveRows = ChatPresentationHistory(emptyList()).withLive(listOf(liveSteer, postSteerReply))
    assertEquals(listOf("user", "assistant"), liveRows.map { it.role })
    assertEquals(listOf(image), liveRows[0].media)

    val savedSteer = ConversationMessage(
      id = "msg_server_steer",
      role = "user",
      text = "",
      turnId = "r1",
      hasNonTextContent = true,
      media = listOf(image),
    )
    val retained = retainUnsavedLiveMessages(
      liveMessages = listOf(liveSteer, postSteerReply),
      savedMessages = listOf(savedSteer),
      activeRunId = "r1",
    )
    assertEquals(listOf("msg_r1_2"), retained.map { it.id })
  }
}
