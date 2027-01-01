import Foundation
import Testing
@testable import XopcMobile

struct NoteUXEnhancementTests {
    // MARK: - Relative Human Timestamp (No Seconds) & Metadata

    @Test func formatsRelativeHumanTimestampsWithoutSeconds() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(secondsFromGMT: 8 * 3600))
        let zhLocale = Locale(identifier: "zh-Hans")
        let enLocale = Locale(identifier: "en_US")

        let now = try #require(calendar.date(from: DateComponents(year: 2026, month: 6, day: 15, hour: 18, minute: 30, second: 45)))
        let today = try #require(calendar.date(from: DateComponents(year: 2026, month: 6, day: 15, hour: 9, minute: 5, second: 59)))
        let yesterday = try #require(calendar.date(from: DateComponents(year: 2026, month: 6, day: 14, hour: 21, minute: 40, second: 12)))
        let sameYear = try #require(calendar.date(from: DateComponents(year: 2026, month: 3, day: 8, hour: 14, minute: 20, second: 33)))
        let otherYear = try #require(calendar.date(from: DateComponents(year: 2024, month: 11, day: 2, hour: 8, minute: 7, second: 19)))

        #expect(NotePresentation.relativeTimestamp(from: today, now: now, locale: zhLocale, calendar: calendar) == "今天 09:05")
        #expect(NotePresentation.relativeTimestamp(from: yesterday, now: now, locale: zhLocale, calendar: calendar) == "昨天 21:40")
        #expect(NotePresentation.relativeTimestamp(from: sameYear, now: now, locale: zhLocale, calendar: calendar) == "3月8日 14:20")
        #expect(NotePresentation.relativeTimestamp(from: otherYear, now: now, locale: zhLocale, calendar: calendar) == "2024年11月2日 08:07")

        #expect(NotePresentation.relativeTimestamp(from: today, now: now, locale: enLocale, calendar: calendar) == "Today 09:05")
        #expect(NotePresentation.relativeTimestamp(from: yesterday, now: now, locale: enLocale, calendar: calendar) == "Yesterday 21:40")
        #expect(NotePresentation.relativeTimestamp(from: sameYear, now: now, locale: enLocale, calendar: calendar) == "Mar 8, 14:20")
        #expect(NotePresentation.relativeTimestamp(from: otherYear, now: now, locale: enLocale, calendar: calendar) == "Nov 2, 2024 08:07")

        // Verify seconds are never rendered in any case.
        for formatted in [
            NotePresentation.relativeTimestamp(from: today, now: now, locale: zhLocale, calendar: calendar),
            NotePresentation.relativeTimestamp(from: yesterday, now: now, locale: zhLocale, calendar: calendar),
            NotePresentation.relativeTimestamp(from: sameYear, now: now, locale: enLocale, calendar: calendar),
            NotePresentation.relativeTimestamp(from: otherYear, now: now, locale: enLocale, calendar: calendar)
        ] {
            #expect(formatted.filter { $0 == ":" }.count == 1)
        }

        // Midnight & year boundaries
        let newYearsMoment = try #require(calendar.date(from: DateComponents(year: 2026, month: 1, day: 1, hour: 0, minute: 0, second: 1)))
        let justBeforeMidnight = try #require(calendar.date(from: DateComponents(year: 2025, month: 12, day: 31, hour: 23, minute: 59, second: 59)))
        let zeroClock = try #require(calendar.date(from: DateComponents(year: 2026, month: 1, day: 1, hour: 0, minute: 0, second: 0)))
        #expect(NotePresentation.relativeTimestamp(from: justBeforeMidnight, now: newYearsMoment, locale: zhLocale, calendar: calendar) == "昨天 23:59")
        #expect(NotePresentation.relativeTimestamp(from: justBeforeMidnight, now: newYearsMoment, locale: enLocale, calendar: calendar) == "Yesterday 23:59")
        #expect(NotePresentation.relativeTimestamp(from: zeroClock, now: newYearsMoment, locale: zhLocale, calendar: calendar) == "今天 00:00")
        #expect(NotePresentation.relativeTimestamp(from: zeroClock, now: newYearsMoment, locale: enLocale, calendar: calendar) == "Today 00:00")
    }

    @Test func computesCharacterCountAndHeaderSearchVisibility() throws {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = try #require(TimeZone(secondsFromGMT: 8 * 3600))
        let now = try #require(calendar.date(from: DateComponents(year: 2026, month: 6, day: 15, hour: 12, minute: 0)))
        let createdMs = Int64(now.timeIntervalSince1970 * 1000)

        let shortPlain = "短记录内容"
        #expect(NotePresentation.characterCount(markdown: shortPlain) == 5)
        #expect(!NotePresentation.shouldShowHeaderSearch(markdown: shortPlain))

        // Headings inside fenced code blocks must NOT trigger header search visibility
        let fencedBackticks = """
        ```python
        # Not a markdown heading
        print("hi")
        ```
        """
        #expect(!NotePresentation.shouldShowHeaderSearch(markdown: fencedBackticks))

        let fencedTildes = """
        ~~~bash
        ## Also not a heading
        echo ok
        ~~~
        """
        #expect(!NotePresentation.shouldShowHeaderSearch(markdown: fencedTildes))

        let withHeading = "# 会议纪要\n\n简短正文"
        #expect(NotePresentation.shouldShowHeaderSearch(markdown: withHeading))
        #expect(NotePresentation.characterCount(markdown: withHeading) == 8)

        let longPlain = String(repeating: "字", count: 240)
        #expect(NotePresentation.shouldShowHeaderSearch(markdown: longPlain))
        #expect(NotePresentation.characterCount(markdown: longPlain) == 240)

        let detailZh = NotePresentation.detailedMetadataText(
            createdAt: createdMs,
            markdown: shortPlain,
            now: now,
            locale: Locale(identifier: "zh-Hans"),
            calendar: calendar
        )
        #expect(detailZh == "创建于 今天 12:00 · 5 字")

        let detailEn = NotePresentation.detailedMetadataText(
            createdAt: createdMs,
            markdown: shortPlain,
            now: now,
            locale: Locale(identifier: "en_US"),
            calendar: calendar
        )
        #expect(detailEn == "Created Today 12:00 · 5 chars")
    }

    // MARK: - Markdown Line-Start Shortcuts & Smart Backspace

    @Test func convertsParagraphLineStartShortcutsToStructuredBlocks() throws {
        let base = NoteDocBlock(id: "b-1", kind: .paragraph, text: "")

        let heading1 = try #require(NoteBlockEditing.applyLineStartShortcut(to: base, newText: "# Title"))
        #expect(heading1.block.id == "b-1" && heading1.block.kind == .heading && heading1.block.level == 1 && heading1.block.text == "Title")

        let heading2 = try #require(NoteBlockEditing.applyLineStartShortcut(to: base, newText: "## Section"))
        #expect(heading2.block.kind == .heading && heading2.block.level == 2 && heading2.block.text == "Section")

        let heading3 = try #require(NoteBlockEditing.applyLineStartShortcut(to: base, newText: "### Sub"))
        #expect(heading3.block.kind == .heading && heading3.block.level == 3 && heading3.block.text == "Sub")

        let bulletDash = try #require(NoteBlockEditing.applyLineStartShortcut(to: base, newText: "- Item"))
        #expect(bulletDash.block.kind == .bullet && bulletDash.block.text == "Item")

        let bulletStar = try #require(NoteBlockEditing.applyLineStartShortcut(to: base, newText: "* Star"))
        #expect(bulletStar.block.kind == .bullet && bulletStar.block.text == "Star")

        let numbered = try #require(NoteBlockEditing.applyLineStartShortcut(to: base, newText: "1. First"))
        #expect(numbered.block.kind == .numbered && numbered.block.order == 1 && numbered.block.text == "First")

        let todoEmpty = try #require(NoteBlockEditing.applyLineStartShortcut(to: base, newText: "[] Task"))
        #expect(todoEmpty.block.kind == .todo && !todoEmpty.block.checked && todoEmpty.block.text == "Task")

        let todoSpaced = try #require(NoteBlockEditing.applyLineStartShortcut(to: base, newText: "[ ] Open"))
        #expect(todoSpaced.block.kind == .todo && !todoSpaced.block.checked && todoSpaced.block.text == "Open")

        let todoChecked = try #require(NoteBlockEditing.applyLineStartShortcut(to: base, newText: "[x] Done"))
        #expect(todoChecked.block.kind == .todo && todoChecked.block.checked && todoChecked.block.text == "Done")

        let quote = try #require(NoteBlockEditing.applyLineStartShortcut(to: base, newText: "> Quoted"))
        #expect(quote.block.kind == .quote && quote.block.text == "Quoted")

        let divider = try #require(NoteBlockEditing.applyLineStartShortcut(to: base, newText: "--- next"))
        #expect(divider.block.kind == .divider)
        #expect(divider.trailingParagraph?.kind == .paragraph && divider.trailingParagraph?.text == "next")

        let dividerOnEnter = try #require(NoteBlockEditing.applyDividerOnEnter(to: base, before: "---", after: "after"))
        #expect(dividerOnEnter.block.kind == .divider)
        #expect(dividerOnEnter.trailingParagraph?.kind == .paragraph && dividerOnEnter.trailingParagraph?.text == "after")
        #expect(NoteBlockEditing.applyDividerOnEnter(to: base, before: "--", after: "") == nil)

        // Non-paragraph blocks should not re-trigger line-start shortcuts
        let alreadyHeading = NoteDocBlock(id: "h-1", kind: .heading, level: 1, text: "")
        #expect(NoteBlockEditing.applyLineStartShortcut(to: alreadyHeading, newText: "- nope") == nil)
    }

    @Test func smartBackspaceDemotesEmptyStyledBlockAndDeletesEmptyParagraph() {
        let styledBlocks = [
            NoteDocBlock(id: "1", kind: .heading, level: 2, text: ""),
            NoteDocBlock(id: "2", kind: .todo, level: 1, checked: true, text: ""),
            NoteDocBlock(id: "3", kind: .quote, text: "")
        ]

        let demotedHeading = NoteBlockEditing.handleBackspaceOnEmptyBlock(blocks: styledBlocks, at: 0)
        #expect(demotedHeading.changed)
        #expect(demotedHeading.focusIndex == 0)
        #expect(demotedHeading.blocks[0].kind == .paragraph && demotedHeading.blocks[0].level == 0)

        let demotedTodo = NoteBlockEditing.handleBackspaceOnEmptyBlock(blocks: styledBlocks, at: 1)
        #expect(demotedTodo.changed)
        #expect(demotedTodo.focusIndex == 1)
        #expect(demotedTodo.blocks[1].kind == .paragraph && !demotedTodo.blocks[1].checked)

        let demotedQuote = NoteBlockEditing.handleBackspaceOnEmptyBlock(blocks: styledBlocks, at: 2)
        #expect(demotedQuote.changed)
        #expect(demotedQuote.blocks[2].kind == .paragraph)

        // Non-empty blocks must NOT be demoted or deleted by empty-block backspace
        let nonEmpty = [NoteDocBlock(id: "h1", kind: .heading, level: 1, text: "Keep")]
        let untouched = NoteBlockEditing.handleBackspaceOnEmptyBlock(blocks: nonEmpty, at: 0)
        #expect(!untouched.changed)
        #expect(untouched.blocks[0].text == "Keep")

        // Empty paragraph at index > 0 removes itself and focuses previous block
        let paragraphs = [
            NoteDocBlock(id: "p1", kind: .paragraph, text: "First"),
            NoteDocBlock(id: "p2", kind: .paragraph, text: "")
        ]
        let removed = NoteBlockEditing.handleBackspaceOnEmptyBlock(blocks: paragraphs, at: 1)
        #expect(removed.changed)
        #expect(removed.blocks.count == 1)
        #expect(removed.focusIndex == 0)

        // Empty paragraph at index 0 stays put
        let onlyEmpty = [NoteDocBlock(id: "p0", kind: .paragraph, text: "")]
        let unchanged = NoteBlockEditing.handleBackspaceOnEmptyBlock(blocks: onlyEmpty, at: 0)
        #expect(!unchanged.changed)
    }

    // MARK: - Recording Timestamp Ref Formatting, Parsing & URL Linkification

    @Test func formatsParsesAndLinkifiesRecordingTimestampRefs() throws {
        let zhRef = NotePresentation.formatRecordingTimestampRef(clipIndex: 1, elapsedMs: 84000, isChinese: true)
        #expect(zhRef == "[录音1 · 01:24]")

        let enRef = NotePresentation.formatRecordingTimestampRef(clipIndex: 2, elapsedMs: 3_725_000, isChinese: false)
        #expect(enRef == "[Clip 2 · 01:02:05]")

        let parsedZh = try #require(NotePresentation.parseRecordingTimestampRef(zhRef))
        #expect(parsedZh.clipIndex == 1)
        #expect(parsedZh.seconds == 84)

        let parsedEn = try #require(NotePresentation.parseRecordingTimestampRef(enRef))
        #expect(parsedEn.clipIndex == 2)
        #expect(parsedEn.seconds == 3725)

        let parsedSingleDigitHour = try #require(NotePresentation.parseRecordingTimestampRef("[录音1 · 1:02:15]"))
        #expect(parsedSingleDigitHour.clipIndex == 1)
        #expect(parsedSingleDigitHour.seconds == 3735)

        #expect(NotePresentation.parseRecordingTimestampRef("plain text") == nil)

        let url = try #require(NotePresentation.recordingClipURL(clipIndex: 3, seconds: 95))
        #expect(url.absoluteString == "xopc-note-clip://3/95")
        let parsedURL = try #require(NotePresentation.parseRecordingClipURL(url))
        #expect(parsedURL.clipIndex == 3)
        #expect(parsedURL.seconds == 95)

        let sentence = "重点讨论 [录音1 · 01:24] 后续行动"
        let linkified = NotePresentation.linkifyRecordingTimestampRefs(in: sentence)
        #expect(linkified.contains("(xopc-note-clip://1/84)"))
        // Linkifying an already-linkified string must be idempotent
        #expect(NotePresentation.linkifyRecordingTimestampRefs(in: linkified) == linkified)

        let extracted = NotePresentation.extractRecordingTimestampRefs(in: sentence)
        #expect(extracted.count == 1)
        #expect(extracted[0].clipIndex == 1 && extracted[0].seconds == 84)
    }

    @Test func timestampLinkifierSkipsCodeSpansFencedCodeAndExistingLinks() {
        let inlineCode = "示例 `[录音1 · 01:24]` 与正文 [录音2 · 1:02:15]"
        let linkifiedInline = NotePresentation.linkifyRecordingTimestampRefs(in: inlineCode)
        #expect(linkifiedInline.contains("`[录音1 · 01:24]`"))
        #expect(linkifiedInline.contains("(xopc-note-clip://2/3735)"))
        let extractedInline = NotePresentation.extractRecordingTimestampRefs(in: inlineCode)
        #expect(extractedInline.count == 1 && extractedInline[0].clipIndex == 2)

        let existingLink = "[查看 [录音1 · 01:24] 详情](https://example.com) 和 [录音1 · 01:24](https://example.com)"
        #expect(NotePresentation.linkifyRecordingTimestampRefs(in: existingLink) == existingLink)
        #expect(NotePresentation.extractRecordingTimestampRefs(in: existingLink).isEmpty)

        let fenced = """
        ```text
        [录音1 · 01:24]
        ```
        正文 [录音1 · 00:45]
        """
        let linkifiedFenced = NotePresentation.linkifyRecordingTimestampRefs(in: fenced)
        #expect(linkifiedFenced.contains("```text\n[录音1 · 01:24]\n```"))
        #expect(linkifiedFenced.contains("(xopc-note-clip://1/45)"))
        #expect(NotePresentation.extractRecordingTimestampRefs(in: fenced).count == 1)
    }

    // MARK: - Tag Picker Parsing, Pending Draft Save & Suggestion Filtering

    @Test func parsesChipTagTokensAndCommitsPendingDraftOnSave() {
        let parsed = NoteTagsSheet.parseTagTokens("#产品, 灵感，待跟进  ##产品、C# ＃工作")
        #expect(parsed == ["产品", "灵感", "待跟进", "C#", "工作"])

        // Saving directly without tapping Return or + commits pending draft text
        let saved = NoteTagsSheet.mergedTags(existing: ["已有"], pendingDraft: "#新标签， 已有")
        #expect(saved == ["已有", "新标签"])

        // Suggested tags exclude tags already active on the note
        let suggestions = NoteTagsSheet.unselectedSuggestedTags(
            suggestedTags: ["工作", "产品", "灵感", "工作"],
            activeTags: ["产品"]
        )
        #expect(suggestions == ["工作", "灵感"])
    }
}

extension NoteUXEnhancementTests {
    // MARK: - AI Preview 3 Modes (Replace / Append / Save as New)

    @Test func mergesAiProposalsAcrossReplaceAppendAndSaveAsNewWithoutDuplication() {
        let original = "# 计划\n\n旧内容"
        let appendOp = makePatchOp(type: "appendSection", heading: "下一步", markdown: "- [ ] 跟进测试")
        let prependOp = makePatchOp(type: "prependSection", heading: "摘要", markdown: "核心结论")
        let rewriteOp = NotePatchOperation(
            type: "replaceRange", from: 0, toOffset: original.count, offset: nil,
            sectionId: nil, heading: nil, markdown: "# 润色版\n\n更清晰的内容",
            title: nil, tags: nil, status: nil
        )

        #expect(
            NoteMarkdownCodec.mergeAiProposal(original: original, operations: [appendOp], mode: .append)
                == "# 计划\n\n旧内容\n\n---\n\n## 下一步\n\n- [ ] 跟进测试"
        )
        #expect(
            NoteMarkdownCodec.mergeAiProposal(original: "   \n", operations: [appendOp], mode: .append)
                == "## 下一步\n\n- [ ] 跟进测试"
        )
        #expect(
            NoteMarkdownCodec.mergeAiProposal(original: original, operations: [prependOp], mode: .append)
                == "# 计划\n\n旧内容\n\n---\n\n## 摘要\n\n核心结论"
        )
        #expect(
            NoteMarkdownCodec.mergeAiProposal(original: original, operations: [prependOp, appendOp], mode: .append)
                == "# 计划\n\n旧内容\n\n---\n\n## 摘要\n\n核心结论\n\n## 下一步\n\n- [ ] 跟进测试"
        )
        #expect(
            NoteMarkdownCodec.mergeAiProposal(original: original, operations: [rewriteOp], mode: .append)
                == "# 计划\n\n旧内容\n\n---\n\n# 润色版\n\n更清晰的内容"
        )
        #expect(
            NoteMarkdownCodec.mergeAiProposal(original: original, operations: [rewriteOp], mode: .replace)
                == "# 润色版\n\n更清晰的内容"
        )
    }

    @Test func derivesAiNewNoteTitleCleanly() {
        #expect(
            NoteMarkdownCodec.deriveAiNewNoteTitle(currentTitle: "周报", noteTitle: nil, updatedMarkdown: "正文") == "周报 (AI)"
        )
        #expect(
            NoteMarkdownCodec.deriveAiNewNoteTitle(currentTitle: "周报 (AI)", noteTitle: nil, updatedMarkdown: "正文") == "周报 (AI)"
        )
        #expect(
            NoteMarkdownCodec.deriveAiNewNoteTitle(currentTitle: "", noteTitle: nil, updatedMarkdown: "# 会议总结\n\n内容") == "会议总结"
        )
        #expect(
            NoteMarkdownCodec.deriveAiNewNoteTitle(currentTitle: "", noteTitle: nil, updatedMarkdown: "纯正文", locale: Locale(identifier: "en_US")) == "AI Note"
        )
    }

    @Test func localizesNewNotesUserFacingStringsInEnglish() {
        let englishLocale = Locale(identifier: "en_US")
        let expected: [(String, String)] = [
            ("收件箱", "Inbox"),
            ("已处理", "Processed"),
            ("已归档", "Archived"),
            ("时间戳", "Timestamp"),
            ("替换原文", "Replace Original"),
            ("追加到末尾", "Append"),
            ("存为新笔记", "Save as New"),
            ("常用标签", "Suggested Tags"),
            ("已选标签", "Selected Tags"),
            ("管理标签", "Manage Tags"),
            ("AI 编辑", "AI Edit")
        ]
        for (key, translation) in expected {
            #expect(AppLocalization.string(key, locale: englishLocale) == translation)
        }
    }

    private func makePatchOp(type: String, heading: String?, markdown: String) -> NotePatchOperation {
        NotePatchOperation(
            type: type, from: nil, toOffset: nil, offset: nil,
            sectionId: nil, heading: heading, markdown: markdown,
            title: nil, tags: nil, status: nil
        )
    }
}
