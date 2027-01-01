package ai.xopc.mobile.ui.main

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class NoteMarkdownCodecTest {

  @Test
  fun parseAndSerializeAllBlockKindsRoundTrip() {
    val markdown = listOf(
      "# Title H1",
      "## Section H2",
      "### Subsection H3",
      "Paragraph with **bold**, *italic*, ~~strike~~, `code`, ==amber==, =={mint}mint==, and [link](https://example.com).",
      "- Bullet 1\n  - Nested bullet\n1. First item\n2. Second item\n- [ ] Open task\n  - [x] Done subtask",
      "> Quoted line 1\n> Quoted line 2",
      "> [!TIP]\n> Remember to sync drafts.",
      "```kotlin\nval x = 42\n```",
      "| Name | Score |\n| --- | ---: |\n| Alice | 98 |\n| Bob | 85 |",
      "---",
      "![Photo|thumb](xopc-attachment://notes/note-1/att-img)",
      "[voice.m4a](xopc-attachment://notes/note-1/att-aud)",
    ).joinToString("\n\n")

    val blocks = parseNoteDocument(markdown)
    assertEquals(17, blocks.size)
    assertEquals(NoteBlockKind.HEADING, blocks[0].kind)
    assertEquals(1, blocks[0].level)
    assertEquals("Title H1", blocks[0].text)
    assertEquals(2, blocks[1].level)
    assertEquals(3, blocks[2].level)
    assertEquals(NoteBlockKind.PARAGRAPH, blocks[3].kind)

    assertEquals(NoteBlockKind.BULLET, blocks[4].kind)
    assertEquals(0, blocks[4].level)
    assertEquals(NoteBlockKind.BULLET, blocks[5].kind)
    assertEquals(1, blocks[5].level)
    assertEquals(NoteBlockKind.NUMBERED, blocks[6].kind)
    assertEquals(1, blocks[6].order)
    assertEquals(NoteBlockKind.NUMBERED, blocks[7].kind)
    assertEquals(2, blocks[7].order)
    assertEquals(NoteBlockKind.TODO, blocks[8].kind)
    assertFalse(blocks[8].checked)
    assertEquals(NoteBlockKind.TODO, blocks[9].kind)
    assertTrue(blocks[9].checked)
    assertEquals(1, blocks[9].level)

    assertEquals(NoteBlockKind.QUOTE, blocks[10].kind)
    assertEquals("Quoted line 1\nQuoted line 2", blocks[10].text)

    assertEquals(NoteBlockKind.CALLOUT, blocks[11].kind)
    assertEquals("TIP", blocks[11].calloutKind)
    assertEquals("Remember to sync drafts.", blocks[11].text)

    assertEquals(NoteBlockKind.CODE, blocks[12].kind)
    assertEquals("kotlin", blocks[12].language)
    assertEquals("val x = 42", blocks[12].text)

    assertEquals(NoteBlockKind.TABLE, blocks[13].kind)
    assertEquals(listOf("Name", "Score"), blocks[13].headers)
    assertEquals(listOf("left", "right"), blocks[13].alignments)
    assertEquals(listOf(listOf("Alice", "98"), listOf("Bob", "85")), blocks[13].rows)

    assertEquals(NoteBlockKind.DIVIDER, blocks[14].kind)

    assertEquals(NoteBlockKind.IMAGE, blocks[15].kind)
    assertEquals("Photo", blocks[15].alt)
    assertTrue(blocks[15].compactImage)
    assertEquals("xopc-attachment://notes/note-1/att-img", blocks[15].href)

    assertEquals(NoteBlockKind.ATTACHMENT, blocks[16].kind)
    assertEquals("voice.m4a", blocks[16].alt)
    assertEquals("xopc-attachment://notes/note-1/att-aud", blocks[16].href)

    assertEquals(markdown, serializeNoteDocument(blocks))
  }

  @Test
  fun parseNoteInlineRunsSupportsFiveHighlightTonesAndFormatting() {
    val source = "Start **bold** _it_ ~~del~~ `fn()` ==warn== =={blue}info== =={purple}idea== =={coral}err== =={mint}ok== [docs](https://x.ai)"
    val runs = parseNoteInlineRuns(source)
    assertEquals("Start ", runs[0].text)
    assertTrue(runs[1].bold)
    assertEquals("bold", runs[1].text)
    assertTrue(runs[3].italic)
    assertEquals("it", runs[3].text)
    assertTrue(runs[5].strike)
    assertEquals("del", runs[5].text)
    assertTrue(runs[7].code)
    assertEquals("fn()", runs[7].text)
    assertEquals(NoteHighlightTone.AMBER, runs[9].highlight)
    assertEquals("warn", runs[9].text)
    assertEquals(NoteHighlightTone.BLUE, runs[11].highlight)
    assertEquals("info", runs[11].text)
    assertEquals(NoteHighlightTone.PURPLE, runs[13].highlight)
    assertEquals("idea", runs[13].text)
    assertEquals(NoteHighlightTone.CORAL, runs[15].highlight)
    assertEquals("err", runs[15].text)
    assertEquals(NoteHighlightTone.MINT, runs[17].highlight)
    assertEquals("ok", runs[17].text)
    assertEquals("https://x.ai", runs[19].href)
    assertEquals("docs", runs[19].text)

    val serialized = serializeNoteInlineRuns(runs)
    assertTrue(serialized.contains("==warn=="))
    assertTrue(serialized.contains("=={blue}info=="))
    assertTrue(serialized.contains("=={purple}idea=="))
    assertTrue(serialized.contains("=={coral}err=="))
    assertTrue(serialized.contains("=={mint}ok=="))
    assertEquals(
      "Start bold it del fn() warn info idea err ok docs",
      stripInlineMarkdown(source),
    )
  }

  @Test
  fun toggleMarkdownTaskAtIndexSkipsFencedCodeBlocks() {
    val source = listOf(
      "- [ ] First task",
      "```markdown",
      "- [ ] Not a real task",
      "```",
      "  - [x] Second task",
    ).joinToString("\n")

    val toggledFirst = toggleMarkdownTaskAtIndex(source, 0, true)
    assertTrue(toggledFirst.startsWith("- [x] First task"))
    assertTrue(toggledFirst.contains("```markdown\n- [ ] Not a real task\n```"))

    val toggledSecond = toggleMarkdownTaskAtIndex(toggledFirst, 1, false)
    assertTrue(toggledSecond.endsWith("  - [ ] Second task"))
  }

  @Test
  fun insertAttachmentMarkdownAtBlockInsertsAfterCursorBlock() {
    val doc = "# Plan\n\nFirst paragraph\n\nSecond paragraph"
    val inserted = insertAttachmentMarkdownAtBlock(
      doc,
      "![diagram.png](xopc-attachment://notes/n1/a1)",
      afterBlockIndex = 1,
    )
    val blocks = parseNoteDocument(inserted)
    assertEquals(4, blocks.size)
    assertEquals(NoteBlockKind.HEADING, blocks[0].kind)
    assertEquals(NoteBlockKind.PARAGRAPH, blocks[1].kind)
    assertEquals("First paragraph", blocks[1].text)
    assertEquals(NoteBlockKind.IMAGE, blocks[2].kind)
    assertEquals("diagram.png", blocks[2].alt)
    assertEquals(NoteBlockKind.PARAGRAPH, blocks[3].kind)
    assertEquals("Second paragraph", blocks[3].text)
  }

  @Test
  fun wrapInlineMarkdownAndApplyHighlightToTextToggleCleanly() {
    assertEquals("Hello **world**!", wrapInlineMarkdown("Hello world!", 6, 11, "**", "**", "bold"))
    assertEquals("Hello world!", wrapInlineMarkdown("Hello **world**!", 6, 15, "**", "**", "bold"))
    assertEquals("Hello =={mint}world==!", applyHighlightToText("Hello world!", 6, 11, NoteHighlightTone.MINT))
    assertEquals("Hello world!", applyHighlightToText("Hello =={mint}world==!", 6, 21, null))
    assertEquals("==Full line==", applyHighlightToText("Full line", 0, 0, NoteHighlightTone.AMBER))
  }

  @Test
  fun attachmentUriHelpersExtractIdsSafely() {
    val uri = "xopc-attachment://notes/note-42/att%2099"
    assertTrue(isNoteAttachmentUri(uri))
    assertEquals("note-42", noteAttachmentNoteIdFromUri(uri))
    assertEquals("att 99", noteAttachmentIdFromUri(uri))
    assertFalse(isNoteAttachmentUri("https://example.com/a.png"))
    assertEquals("", noteAttachmentIdFromUri("https://example.com/a.png"))
    assertEquals("WARNING" to "Watch out", parseCalloutDirective("[!warning] Watch out"))
    assertNull(parseCalloutDirective("Normal quote"))
  }

  @Test
  fun applyMarkdownLineShortcutConvertsParagraphPrefixesToBlocks() {
    val para = createEmptyNoteBlock(NoteBlockKind.PARAGRAPH, "")

    val h1 = applyMarkdownLineShortcut(para, "# Title")
    assertEquals(NoteBlockKind.HEADING, h1?.block?.kind)
    assertEquals(1, h1?.block?.level)
    assertEquals("Title", h1?.block?.text)

    val h2 = applyMarkdownLineShortcut(para, "## Sub")
    assertEquals(NoteBlockKind.HEADING, h2?.block?.kind)
    assertEquals(2, h2?.block?.level)
    assertEquals("Sub", h2?.block?.text)

    val h3 = applyMarkdownLineShortcut(para, "### Deep")
    assertEquals(NoteBlockKind.HEADING, h3?.block?.kind)
    assertEquals(3, h3?.block?.level)
    assertEquals("Deep", h3?.block?.text)

    val bulletDash = applyMarkdownLineShortcut(para, "- item")
    assertEquals(NoteBlockKind.BULLET, bulletDash?.block?.kind)
    assertEquals("item", bulletDash?.block?.text)

    val bulletStar = applyMarkdownLineShortcut(para, "* item")
    assertEquals(NoteBlockKind.BULLET, bulletStar?.block?.kind)
    assertEquals("item", bulletStar?.block?.text)

    val numbered = applyMarkdownLineShortcut(para, "3. third")
    assertEquals(NoteBlockKind.NUMBERED, numbered?.block?.kind)
    assertEquals(3, numbered?.block?.order)
    assertEquals("third", numbered?.block?.text)

    val todoEmpty = applyMarkdownLineShortcut(para, "[] buy milk")
    assertEquals(NoteBlockKind.TODO, todoEmpty?.block?.kind)
    assertFalse(todoEmpty!!.block.checked)
    assertEquals("buy milk", todoEmpty.block.text)

    val todoSpaced = applyMarkdownLineShortcut(para, "[ ] review PR")
    assertEquals(NoteBlockKind.TODO, todoSpaced?.block?.kind)
    assertFalse(todoSpaced!!.block.checked)
    assertEquals("review PR", todoSpaced.block.text)

    val todoChecked = applyMarkdownLineShortcut(para, "[x] shipped")
    assertEquals(NoteBlockKind.TODO, todoChecked?.block?.kind)
    assertTrue(todoChecked!!.block.checked)
    assertEquals("shipped", todoChecked.block.text)

    val quote = applyMarkdownLineShortcut(para, "> wisdom")
    assertEquals(NoteBlockKind.QUOTE, quote?.block?.kind)
    assertEquals("wisdom", quote?.block?.text)

    val divider = applyMarkdownLineShortcut(para, "---")
    assertEquals(NoteBlockKind.DIVIDER, divider?.block?.kind)
    assertTrue(divider!!.appendTrailingParagraph)

    val dividerSpaced = applyMarkdownLineShortcut(para, "--- ")
    assertEquals(NoteBlockKind.DIVIDER, dividerSpaced?.block?.kind)
    assertTrue(dividerSpaced!!.appendTrailingParagraph)

    // Selection-aware cursor preservation: typing at start vs pasting full line
    val typedAtStart = applyMarkdownLineShortcut(para, "# Existing", selectionOffset = 2)
    assertEquals(NoteBlockKind.HEADING, typedAtStart?.block?.kind)
    assertEquals("Existing", typedAtStart?.block?.text)
    assertEquals(0, typedAtStart?.cursorOffset)

    val pastedHeading = applyMarkdownLineShortcut(para, "# Title", selectionOffset = 7)
    assertEquals(NoteBlockKind.HEADING, pastedHeading?.block?.kind)
    assertEquals("Title", pastedHeading?.block?.text)
    assertEquals(5, pastedHeading?.cursorOffset)

    val pastedTodo = applyMarkdownLineShortcut(para, "- [ ] buy milk", selectionOffset = 14)
    assertEquals(NoteBlockKind.TODO, pastedTodo?.block?.kind)
    assertEquals("buy milk", pastedTodo?.block?.text)
    assertEquals(8, pastedTodo?.cursorOffset)

    // Non-paragraph or non-matching text should not convert
    val heading = createEmptyNoteBlock(NoteBlockKind.HEADING, "Already heading")
    assertNull(applyMarkdownLineShortcut(heading, "# Still heading"))
    assertNull(applyMarkdownLineShortcut(para, "Regular text"))
    assertNull(applyMarkdownLineShortcut(para, "# No\nmultiline"))
  }

  @Test
  fun demoteOrMergeBlockDemotesStyledBlocksAndMergesEmptyParagraphs() {
    val styledKinds = listOf(
      createEmptyNoteBlock(NoteBlockKind.HEADING, "Title").copy(level = 2),
      createEmptyNoteBlock(NoteBlockKind.BULLET, "Item"),
      createEmptyNoteBlock(NoteBlockKind.NUMBERED, "Step").copy(order = 4),
      createEmptyNoteBlock(NoteBlockKind.TODO, "Task").copy(checked = true),
      createEmptyNoteBlock(NoteBlockKind.QUOTE, "Quote"),
      createEmptyNoteBlock(NoteBlockKind.CALLOUT, "Tip").copy(calloutKind = "TIP"),
    )
    for (block in styledKinds) {
      val result = demoteOrMergeBlock(listOf(block), 0)
      assertEquals(NoteBlockKind.PARAGRAPH, result?.blocks?.first()?.kind)
      assertEquals(block.text, result?.blocks?.first()?.text)
      assertEquals(0, result?.activeIndex)
      assertEquals(0, result?.cursorOffset)
    }

    val prev = createEmptyNoteBlock(NoteBlockKind.PARAGRAPH, "Previous line")
    val empty = createEmptyNoteBlock(NoteBlockKind.PARAGRAPH, "")
    val merged = demoteOrMergeBlock(listOf(prev, empty), 1)
    assertEquals(1, merged?.blocks?.size)
    assertEquals(0, merged?.activeIndex)
    assertEquals("Previous line".length, merged?.cursorOffset)

    // Index 0 empty paragraph or non-empty paragraph returns null
    assertNull(demoteOrMergeBlock(listOf(empty), 0))
    assertNull(demoteOrMergeBlock(listOf(prev, createEmptyNoteBlock(NoteBlockKind.PARAGRAPH, "Keep")), 1))
  }
}
