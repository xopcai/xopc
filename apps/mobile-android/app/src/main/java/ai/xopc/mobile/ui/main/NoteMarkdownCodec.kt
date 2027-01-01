package ai.xopc.mobile.ui.main

import java.net.URLDecoder
import java.util.concurrent.atomic.AtomicInteger

/** Semantic two-tone highlight tones supported in notes Markdown (`==text==` and `=={tone}text==`). */
internal enum class NoteHighlightTone(val key: String) {
  AMBER("amber"),
  MINT("mint"),
  BLUE("blue"),
  PURPLE("purple"),
  CORAL("coral"),
}

internal enum class NoteBlockKind {
  PARAGRAPH,
  HEADING,
  BULLET,
  NUMBERED,
  TODO,
  QUOTE,
  CALLOUT,
  CODE,
  TABLE,
  DIVIDER,
  IMAGE,
  ATTACHMENT,
}

internal data class NoteInlineRun(
  val text: String,
  val bold: Boolean = false,
  val italic: Boolean = false,
  val strike: Boolean = false,
  val code: Boolean = false,
  val href: String = "",
  val highlight: NoteHighlightTone? = null,
)

internal data class NoteDocBlock(
  val id: String = createNoteBlockId(),
  val kind: NoteBlockKind = NoteBlockKind.PARAGRAPH,
  val level: Int = 0,
  val order: Int = 1,
  val checked: Boolean = false,
  val calloutKind: String = "",
  val language: String = "",
  val text: String = "",
  val headers: List<String> = emptyList(),
  val alignments: List<String> = emptyList(),
  val rows: List<List<String>> = emptyList(),
  val alt: String = "",
  val href: String = "",
  val compactImage: Boolean = false,
)

internal val NOTE_CALLOUT_KINDS: List<String> = listOf("NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION")

private const val NOTE_ATTACHMENT_URI_PREFIX = "xopc-attachment://notes/"

private val noteBlockIdCounter = AtomicInteger(0)

private val INLINE_TOKEN_REGEX = Regex(
  """(`+)[^\n]*?\1(?!`)|==(?:\{(amber|mint|blue|purple|coral)\})?([^\n=]+?)==|\[(?:\\.|[^\]\\])*\]\((?:\\.|[^()\\]|\([^()]*\))*\)|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|\*[^*\n]+\*|_[^_\n]+_"""
)

internal val NOTE_HIGHLIGHT_REGEX = Regex("""==(?:\{(amber|mint|blue|purple|coral)\})?([^\n=]+?)==""")

private val FENCE_OPEN_REGEX = Regex("""^\s{0,3}(`{3,}|~{3,})(.*)$""")
private val FENCE_CLOSE_REGEX = Regex("""^\s{0,3}(`{3,}|~{3,})\s*$""")
private val TABLE_SEP_CELL_REGEX = Regex("""^:?-{3,}:?$""")
private val IMAGE_LINE_REGEX = Regex("""^!\[((?:\\.|[^\]])*)\]\(([^)\s]+)\)\s*$""")
private val ATTACHMENT_LINE_REGEX = Regex("""^\[((?:\\.|[^\]])*)\]\((xopc-attachment://notes/[^)\s]+)\)\s*$""")
private val DIVIDER_LINE_REGEX = Regex("""^\s{0,3}(---+|\*\*\*+|___+)\s*$""")
private val HEADING_LINE_REGEX = Regex("""^(#{1,6})\s+(.*)$""")
private val TODO_LINE_REGEX = Regex("""^(\s*)[-+*]\s+\[([ xX])\]\s?(.*)$""")
private val BULLET_LINE_REGEX = Regex("""^(\s*)[-+*]\s+(.*)$""")
private val NUMBERED_LINE_REGEX = Regex("""^(\s*)(\d+)[.)]\s+(.*)$""")
private val CALLOUT_LINE_REGEX = Regex("""^\s*>\s*\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$""", RegexOption.IGNORE_CASE)
private val CALLOUT_DIRECTIVE_REGEX = Regex("""^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:\s+(.*))?$""", RegexOption.IGNORE_CASE)
private val QUOTE_LINE_REGEX = Regex("""^\s*>\s?(.*)$""")
private val QUOTE_PREFIX_REGEX = Regex("""^\s*>\s?""")
private val TASK_TOGGLE_LINE_REGEX = Regex("""^(\s*(?:[-+*]|\d+[.)])\s+\[)([ xX])(\]\s*.*)$""")

internal fun createNoteBlockId(): String = "nb-${noteBlockIdCounter.incrementAndGet()}"

internal fun createEmptyNoteBlock(
  kind: NoteBlockKind = NoteBlockKind.PARAGRAPH,
  text: String = "",
): NoteDocBlock = NoteDocBlock(
  id = createNoteBlockId(),
  kind = kind,
  level = if (kind == NoteBlockKind.HEADING) 1 else 0,
  order = 1,
  checked = false,
  calloutKind = if (kind == NoteBlockKind.CALLOUT) "NOTE" else "",
  language = "",
  text = text,
  headers = if (kind == NoteBlockKind.TABLE) listOf("Col 1", "Col 2") else emptyList(),
  alignments = if (kind == NoteBlockKind.TABLE) listOf("left", "left") else emptyList(),
  rows = if (kind == NoteBlockKind.TABLE) listOf(listOf("", ""), listOf("", "")) else emptyList(),
  alt = "",
  href = "",
  compactImage = false,
)

internal fun normalizeHighlightTone(raw: String?): NoteHighlightTone = when (raw?.lowercase()) {
  "mint" -> NoteHighlightTone.MINT
  "blue" -> NoteHighlightTone.BLUE
  "purple" -> NoteHighlightTone.PURPLE
  "coral" -> NoteHighlightTone.CORAL
  else -> NoteHighlightTone.AMBER
}

internal fun parseCalloutDirective(firstLine: String): Pair<String, String>? {
  val match = CALLOUT_DIRECTIVE_REGEX.matchEntire(firstLine.trim()) ?: return null
  return match.groupValues[1].uppercase() to match.groupValues[2]
}

private fun splitTableLine(line: String): List<String> {
  var trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.substring(1)
  if (trimmed.endsWith('|') && !trimmed.endsWith("\\|")) {
    trimmed = trimmed.substring(0, trimmed.length - 1)
  }
  val cells = mutableListOf<String>()
  val current = StringBuilder()
  var backticks = 0
  var i = 0
  while (i < trimmed.length) {
    val ch = trimmed[i]
    if (ch == '\\' && i + 1 < trimmed.length && trimmed[i + 1] == '|') {
      current.append('|')
      i += 2
    } else if (ch == '`') {
      var end = i
      while (end < trimmed.length && trimmed[end] == '`') end++
      val count = end - i
      if (backticks == 0) backticks = count
      else if (backticks == count) backticks = 0
      current.append(trimmed, i, end)
      i = end
    } else if (ch == '|' && backticks == 0) {
      cells.add(current.toString().trim())
      current.setLength(0)
      i++
    } else {
      current.append(ch)
      i++
    }
  }
  cells.add(current.toString().trim())
  return cells
}

private fun isTableSeparatorLine(cells: List<String>, expectedCount: Int): Boolean =
  cells.isNotEmpty() && cells.size == expectedCount && cells.all { TABLE_SEP_CELL_REGEX.matches(it) }

private fun parseTableAlignments(cells: List<String>): List<String> = cells.map { cell ->
  val left = cell.startsWith(':')
  val right = cell.endsWith(':')
  when {
    left && right -> "center"
    right -> "right"
    else -> "left"
  }
}

private fun escapeTableCell(value: String): String =
  value.replace(Regex("""\r?\n"""), " ").replace("|", "\\|").trim()

private fun unescapeBracketText(raw: String): String =
  raw.replace(Regex("""\\([\\\[\]])"""), "$1")

private fun escapeBracketText(raw: String): String =
  raw.replace(Regex("""([\\\[\]])"""), """\\$1""")

/** Parses inline Markdown formatting including bold, italic, strike, code, links and two-tone highlights. */
internal fun parseNoteInlineRuns(source: String): List<NoteInlineRun> {
  if (source.isEmpty()) return emptyList()
  val runs = mutableListOf<NoteInlineRun>()
  var cursor = 0
  for (match in INLINE_TOKEN_REGEX.findAll(source)) {
    if (match.range.first > cursor) {
      runs.add(NoteInlineRun(text = source.substring(cursor, match.range.first)))
    }
    val token = match.value
    when {
      token.startsWith('`') -> {
        val ticks = token.takeWhile { it == '`' }
        val inner = if (token.endsWith(ticks) && token.length > ticks.length * 2) {
          token.substring(ticks.length, token.length - ticks.length)
        } else token
        runs.add(NoteInlineRun(text = inner, code = true))
      }
      token.startsWith("==") -> {
        val tone = normalizeHighlightTone(match.groups[2]?.value)
        val inner = match.groups[3]?.value.orEmpty()
        runs.add(NoteInlineRun(text = inner, highlight = tone))
      }
      token.startsWith('[') -> {
        val split = token.indexOf("](")
        if (split > 0) {
          val label = unescapeBracketText(token.substring(1, split))
          val href = token.substring(split + 2, token.length - 1).replace(Regex("""\\([()])"""), "$1")
          runs.add(NoteInlineRun(text = label.ifEmpty { href }, href = href))
        } else {
          runs.add(NoteInlineRun(text = token))
        }
      }
      token.startsWith("**") || token.startsWith("__") -> {
        runs.add(NoteInlineRun(text = token.substring(2, token.length - 2), bold = true))
      }
      token.startsWith("~~") -> {
        runs.add(NoteInlineRun(text = token.substring(2, token.length - 2), strike = true))
      }
      else -> {
        runs.add(NoteInlineRun(text = token.substring(1, token.length - 1), italic = true))
      }
    }
    cursor = match.range.last + 1
  }
  if (cursor < source.length) {
    runs.add(NoteInlineRun(text = source.substring(cursor)))
  }
  return runs
}

/** Serializes inline runs back to canonical Markdown. */
internal fun serializeNoteInlineRuns(runs: List<NoteInlineRun>): String = buildString {
  for (run in runs) {
    if (run.text.isEmpty()) continue
    var value = run.text
    when {
      run.href.isNotEmpty() -> {
        value = "[${escapeBracketText(value)}](${run.href})"
      }
      run.code -> {
        value = "`$value`"
      }
      else -> {
        if (run.bold) value = "**$value**"
        if (run.italic) value = "*$value*"
        if (run.strike) value = "~~$value~~"
        if (run.highlight != null) {
          value = if (run.highlight == NoteHighlightTone.AMBER) "==$value=="
          else "=={${run.highlight.key}}$value=="
        }
      }
    }
    append(value)
  }
}

/** Strips inline Markdown markers for plain display snippets. */
internal fun stripInlineMarkdown(source: String): String =
  parseNoteInlineRuns(source).joinToString("") { it.text }

/** Parses canonical Markdown into structured visual blocks for the WYSIWYG note editor. */
internal fun parseNoteDocument(markdown: String): List<NoteDocBlock> {
  val normalized = markdown.replace("\r\n", "\n").replace('\r', '\n')
  if (normalized.isEmpty()) return listOf(createEmptyNoteBlock(NoteBlockKind.PARAGRAPH, ""))
  val lines = normalized.split('\n')
  val blocks = mutableListOf<NoteDocBlock>()
  var i = 0

  while (i < lines.size) {
    val line = lines[i]

    // Fenced code block
    val fenceMatch = FENCE_OPEN_REGEX.matchEntire(line)
    if (fenceMatch != null) {
      val fence = fenceMatch.groupValues[1]
      val language = fenceMatch.groupValues[2].trim().split(Regex("""\s+""")).firstOrNull().orEmpty()
      val codeLines = mutableListOf<String>()
      i++
      while (i < lines.size) {
        val closeMatch = FENCE_CLOSE_REGEX.matchEntire(lines[i])
        if (closeMatch != null && closeMatch.groupValues[1][0] == fence[0] &&
          closeMatch.groupValues[1].length >= fence.length) {
          i++
          break
        }
        codeLines.add(lines[i])
        i++
      }
      blocks.add(
        createEmptyNoteBlock(NoteBlockKind.CODE, codeLines.joinToString("\n"))
          .copy(language = language)
      )
      continue
    }

    // Blank line separator between blocks
    if (line.isBlank()) {
      i++
      continue
    }

    // GFM Pipe Table
    if (line.contains('|') && i + 1 < lines.size) {
      val headers = splitTableLine(line)
      val separatorCells = splitTableLine(lines[i + 1])
      if (isTableSeparatorLine(separatorCells, headers.size)) {
        val alignments = parseTableAlignments(separatorCells)
        val rows = mutableListOf<List<String>>()
        i += 2
        while (i < lines.size && lines[i].isNotBlank() && lines[i].contains('|')) {
          val rowCells = splitTableLine(lines[i])
          val padded = List(headers.size) { col -> rowCells.getOrElse(col) { "" } }
          rows.add(padded)
          i++
        }
        blocks.add(
          createEmptyNoteBlock(NoteBlockKind.TABLE, "").copy(
            headers = headers,
            alignments = alignments,
            rows = if (rows.isNotEmpty()) rows else listOf(List(headers.size) { "" }),
          )
        )
        continue
      }
    }

    // Standalone inline image (supports ![alt|thumb](href))
    val imageMatch = IMAGE_LINE_REGEX.matchEntire(line.trim())
    if (imageMatch != null) {
      val rawAlt = unescapeBracketText(imageMatch.groupValues[1])
      val compact = rawAlt.endsWith("|thumb")
      val alt = if (compact) rawAlt.dropLast(6) else rawAlt
      blocks.add(
        createEmptyNoteBlock(NoteBlockKind.IMAGE, "").copy(
          alt = alt,
          href = imageMatch.groupValues[2],
          compactImage = compact,
        )
      )
      i++
      continue
    }

    // Standalone note attachment link (audio / file capsule)
    val attachMatch = ATTACHMENT_LINE_REGEX.matchEntire(line.trim())
    if (attachMatch != null) {
      val label = unescapeBracketText(attachMatch.groupValues[1])
      blocks.add(
        createEmptyNoteBlock(NoteBlockKind.ATTACHMENT, label).copy(
          alt = label,
          href = attachMatch.groupValues[2],
        )
      )
      i++
      continue
    }

    // Horizontal divider
    if (DIVIDER_LINE_REGEX.matches(line)) {
      blocks.add(createEmptyNoteBlock(NoteBlockKind.DIVIDER, ""))
      i++
      continue
    }

    // Heading H1-H3 (clamp H4-H6 to H3 for note editor)
    val headingMatch = HEADING_LINE_REGEX.matchEntire(line)
    if (headingMatch != null) {
      blocks.add(
        createEmptyNoteBlock(NoteBlockKind.HEADING, headingMatch.groupValues[2])
          .copy(level = headingMatch.groupValues[1].length.coerceAtMost(3))
      )
      i++
      continue
    }

    // Checklist item: - [ ] / - [x]
    val todoMatch = TODO_LINE_REGEX.matchEntire(line)
    if (todoMatch != null) {
      blocks.add(
        createEmptyNoteBlock(NoteBlockKind.TODO, todoMatch.groupValues[3]).copy(
          level = (todoMatch.groupValues[1].length / 2).coerceIn(0, 3),
          checked = todoMatch.groupValues[2].equals("x", ignoreCase = true),
        )
      )
      i++
      continue
    }

    // Bullet item
    val bulletMatch = BULLET_LINE_REGEX.matchEntire(line)
    if (bulletMatch != null) {
      blocks.add(
        createEmptyNoteBlock(NoteBlockKind.BULLET, bulletMatch.groupValues[2])
          .copy(level = (bulletMatch.groupValues[1].length / 2).coerceIn(0, 3))
      )
      i++
      continue
    }

    // Numbered list item
    val numberedMatch = NUMBERED_LINE_REGEX.matchEntire(line)
    if (numberedMatch != null) {
      blocks.add(
        createEmptyNoteBlock(NoteBlockKind.NUMBERED, numberedMatch.groupValues[3]).copy(
          level = (numberedMatch.groupValues[1].length / 2).coerceIn(0, 3),
          order = numberedMatch.groupValues[2].toIntOrNull()?.coerceAtLeast(1) ?: 1,
        )
      )
      i++
      continue
    }

    // Callout block: > [!NOTE|TIP|IMPORTANT|WARNING|CAUTION]
    val calloutMatch = CALLOUT_LINE_REGEX.matchEntire(line)
    if (calloutMatch != null) {
      val kind = calloutMatch.groupValues[1].uppercase()
      val bodyLines = mutableListOf<String>()
      if (calloutMatch.groupValues[2].isNotBlank()) {
        bodyLines.add(calloutMatch.groupValues[2].trim())
      }
      i++
      while (i < lines.size && QUOTE_PREFIX_REGEX.containsMatchIn(lines[i])) {
        bodyLines.add(lines[i].replaceFirst(QUOTE_PREFIX_REGEX, ""))
        i++
      }
      blocks.add(
        createEmptyNoteBlock(NoteBlockKind.CALLOUT, bodyLines.joinToString("\n"))
          .copy(calloutKind = kind)
      )
      continue
    }

    // Blockquote
    val quoteMatch = QUOTE_LINE_REGEX.matchEntire(line)
    if (quoteMatch != null) {
      val quoteLines = mutableListOf(quoteMatch.groupValues[1])
      i++
      while (i < lines.size && QUOTE_PREFIX_REGEX.containsMatchIn(lines[i]) &&
        !CALLOUT_LINE_REGEX.matches(lines[i])) {
        quoteLines.add(lines[i].replaceFirst(QUOTE_PREFIX_REGEX, ""))
        i++
      }
      blocks.add(createEmptyNoteBlock(NoteBlockKind.QUOTE, quoteLines.joinToString("\n")))
      continue
    }

    // Paragraph (single line per block for crisp mobile editing)
    blocks.add(createEmptyNoteBlock(NoteBlockKind.PARAGRAPH, line))
    i++
  }

  return if (blocks.isNotEmpty()) blocks else listOf(createEmptyNoteBlock(NoteBlockKind.PARAGRAPH, ""))
}

private fun NoteBlockKind.isListLike(): Boolean =
  this == NoteBlockKind.BULLET || this == NoteBlockKind.NUMBERED || this == NoteBlockKind.TODO

/** Serializes structured visual blocks back into clean canonical GFM Markdown. */
internal fun serializeNoteDocument(blocks: List<NoteDocBlock>): String = buildString {
  for (i in blocks.indices) {
    val block = blocks[i]
    val prev = if (i > 0) blocks[i - 1] else null
    val serialized = when (block.kind) {
      NoteBlockKind.HEADING -> {
        val level = block.level.coerceIn(1, 3)
        "${"#".repeat(level)} ${block.text}"
      }
      NoteBlockKind.BULLET -> {
        val indent = "  ".repeat(block.level.coerceIn(0, 3))
        "$indent- ${block.text}"
      }
      NoteBlockKind.NUMBERED -> {
        val indent = "  ".repeat(block.level.coerceIn(0, 3))
        val num = block.order.coerceAtLeast(1)
        "$indent$num. ${block.text}"
      }
      NoteBlockKind.TODO -> {
        val indent = "  ".repeat(block.level.coerceIn(0, 3))
        val mark = if (block.checked) "- [x] " else "- [ ] "
        "$indent$mark${block.text}"
      }
      NoteBlockKind.QUOTE -> {
        block.text.split('\n').joinToString("\n") { "> $it" }
      }
      NoteBlockKind.CALLOUT -> {
        val kind = block.calloutKind.ifBlank { "NOTE" }.uppercase()
        val body = block.text.split('\n').joinToString("\n") { "> $it" }
        "> [!$kind]\n$body"
      }
      NoteBlockKind.CODE -> {
        "```${block.language}\n${block.text}\n```"
      }
      NoteBlockKind.TABLE -> {
        val colCount = block.headers.size.coerceAtLeast(1)
        val headers = List(colCount) { c -> escapeTableCell(block.headers.getOrElse(c) { "" }) }
        val seps = List(colCount) { c ->
          when (block.alignments.getOrElse(c) { "left" }) {
            "center" -> ":---:"
            "right" -> "---:"
            else -> "---"
          }
        }
        val tableLines = mutableListOf(
          "| ${headers.joinToString(" | ")} |",
          "| ${seps.joinToString(" | ")} |",
        )
        for (row in block.rows) {
          val cells = List(colCount) { c -> escapeTableCell(row.getOrElse(c) { "" }) }
          tableLines.add("| ${cells.joinToString(" | ")} |")
        }
        tableLines.joinToString("\n")
      }
      NoteBlockKind.DIVIDER -> "---"
      NoteBlockKind.IMAGE -> {
        val baseAlt = escapeBracketText(block.alt.ifEmpty { "image" })
        val rawAlt = if (block.compactImage) "$baseAlt|thumb" else baseAlt
        "![$rawAlt](${block.href})"
      }
      NoteBlockKind.ATTACHMENT -> {
        val rawLabel = escapeBracketText(block.alt.ifEmpty { block.text.ifEmpty { "file" } })
        "[$rawLabel](${block.href})"
      }
      NoteBlockKind.PARAGRAPH -> block.text
    }

    when {
      i == 0 -> append(serialized)
      block.kind.isListLike() && prev?.kind?.isListLike() == true -> {
        append('\n').append(serialized)
      }
      block.kind == NoteBlockKind.PARAGRAPH && prev?.kind == NoteBlockKind.PARAGRAPH -> {
        append('\n').append(serialized)
      }
      else -> append("\n\n").append(serialized)
    }
  }
}

/** Toggles the Nth GFM task list checkbox in Markdown while skipping fenced code blocks. */
internal fun toggleMarkdownTaskAtIndex(markdown: String, taskIndex: Int, checked: Boolean): String {
  if (taskIndex < 0) return markdown
  val lines = markdown.replace("\r\n", "\n").replace('\r', '\n').split('\n').toMutableList()
  var fence = ""
  var currentIndex = 0
  for (i in lines.indices) {
    val line = lines[i]
    val fenceMatch = FENCE_OPEN_REGEX.matchEntire(line)
    if (fenceMatch != null) {
      val token = fenceMatch.groupValues[1]
      if (fence.isEmpty()) fence = token
      else if (token[0] == fence[0] && token.length >= fence.length && fenceMatch.groupValues[2].isBlank()) {
        fence = ""
      }
      continue
    }
    if (fence.isNotEmpty()) continue
    val match = TASK_TOGGLE_LINE_REGEX.matchEntire(line) ?: continue
    if (currentIndex == taskIndex) {
      lines[i] = match.groupValues[1] + (if (checked) "x" else " ") + match.groupValues[3]
      return lines.joinToString("\n")
    }
    currentIndex++
  }
  return markdown
}

/** Inserts Markdown for a newly uploaded attachment after a specific block index (or at end). */
internal fun insertAttachmentMarkdownAtBlock(
  markdown: String,
  attachmentMarkdown: String,
  afterBlockIndex: Int,
): String {
  if (markdown.isBlank()) return attachmentMarkdown
  val blocks = parseNoteDocument(markdown)
  val insertedBlocks = parseNoteDocument(attachmentMarkdown)
  if (afterBlockIndex < 0 || afterBlockIndex >= blocks.size) {
    return markdown.trimEnd() + "\n\n" + attachmentMarkdown
  }
  val next = blocks.subList(0, afterBlockIndex + 1) + insertedBlocks + blocks.subList(afterBlockIndex + 1, blocks.size)
  return serializeNoteDocument(next)
}

/** Wraps or toggles inline Markdown markers around a text range. */
internal fun wrapInlineMarkdown(
  source: String,
  start: Int,
  end: Int,
  prefix: String,
  suffix: String,
  placeholder: String,
): String {
  val safeStart = start.coerceIn(0, source.length)
  val safeEnd = end.coerceIn(safeStart, source.length)
  val selected = source.substring(safeStart, safeEnd)
  if (selected.startsWith(prefix) && selected.endsWith(suffix) && selected.length >= prefix.length + suffix.length) {
    return source.substring(0, safeStart) +
      selected.substring(prefix.length, selected.length - suffix.length) +
      source.substring(safeEnd)
  }
  val inner = selected.ifEmpty { placeholder }
  return source.substring(0, safeStart) + prefix + inner + suffix + source.substring(safeEnd)
}

/** Applies or clears a two-tone semantic highlight on a selected range or full text. */
internal fun applyHighlightToText(
  source: String,
  start: Int,
  end: Int,
  tone: NoteHighlightTone?,
  placeholder: String = "highlight",
): String {
  val safeStart = start.coerceIn(0, source.length)
  val safeEnd = end.coerceIn(safeStart, source.length)
  val hasSelection = safeEnd > safeStart
  val targetStart = if (hasSelection) safeStart else 0
  val targetEnd = if (hasSelection) safeEnd else source.length
  val target = source.substring(targetStart, targetEnd)
  val stripped = NOTE_HIGHLIGHT_REGEX.replace(target) { it.groupValues[2] }
  if (tone == null) {
    return source.substring(0, targetStart) + stripped + source.substring(targetEnd)
  }
  val content = stripped.ifEmpty { placeholder }
  val wrapped = if (tone == NoteHighlightTone.AMBER) "==$content==" else "=={${tone.key}}$content=="
  return source.substring(0, targetStart) + wrapped + source.substring(targetEnd)
}

/** Checks whether a Markdown href points to an internal note attachment. */
internal fun isNoteAttachmentUri(href: String): Boolean = href.startsWith(NOTE_ATTACHMENT_URI_PREFIX)

/** Extracts attachmentId from a canonical `xopc-attachment://notes/{noteId}/{attachmentId}` URI. */
internal fun noteAttachmentIdFromUri(href: String): String {
  if (!href.startsWith(NOTE_ATTACHMENT_URI_PREFIX)) return ""
  val tail = href.removePrefix(NOTE_ATTACHMENT_URI_PREFIX)
  val slash = tail.indexOf('/')
  if (slash < 0) return ""
  return runCatching { URLDecoder.decode(tail.substring(slash + 1), "UTF-8") }.getOrDefault(tail.substring(slash + 1))
}

/** Extracts noteId from a canonical `xopc-attachment://notes/{noteId}/{attachmentId}` URI. */
internal fun noteAttachmentNoteIdFromUri(href: String): String {
  if (!href.startsWith(NOTE_ATTACHMENT_URI_PREFIX)) return ""
  val tail = href.removePrefix(NOTE_ATTACHMENT_URI_PREFIX)
  val slash = tail.indexOf('/')
  if (slash < 0) return ""
  return runCatching { URLDecoder.decode(tail.substring(0, slash), "UTF-8") }.getOrDefault(tail.substring(0, slash))
}

internal data class MarkdownLineShortcutResult(
  val block: NoteDocBlock,
  val cursorOffset: Int = 0,
  val appendTrailingParagraph: Boolean = false,
)

internal data class BlockDemoteOrMergeResult(
  val blocks: List<NoteDocBlock>,
  val activeIndex: Int,
  val cursorOffset: Int,
)

private val SHORTCUT_NUMBERED_REGEX = Regex("""^(\d+)\.\s(.*)$""")

/**
 * Converts Markdown line-start prefixes (`# `, `## `, `### `, `- `, `* `, `1. `, `[] `, `[ ] `, `[x] `, `> `, `---`)
 * typed at the start of a paragraph into the corresponding visual block.
 */
internal fun applyMarkdownLineShortcut(
  block: NoteDocBlock,
  nextText: String,
  selectionOffset: Int = 0,
): MarkdownLineShortcutResult? {
  if (block.kind != NoteBlockKind.PARAGRAPH || nextText.contains('\n')) return null
  fun adjustedCursor(prefixLength: Int, body: String): Int =
    (selectionOffset - prefixLength).coerceIn(0, body.length)
  return when {
    nextText == "---" || nextText == "--- " -> MarkdownLineShortcutResult(
      block = block.copy(kind = NoteBlockKind.DIVIDER, level = 0, text = ""),
      cursorOffset = 0,
      appendTrailingParagraph = true,
    )
    nextText.startsWith("### ") -> {
      val body = nextText.removePrefix("### ")
      MarkdownLineShortcutResult(
        block = block.copy(kind = NoteBlockKind.HEADING, level = 3, text = body),
        cursorOffset = adjustedCursor(4, body),
      )
    }
    nextText.startsWith("## ") -> {
      val body = nextText.removePrefix("## ")
      MarkdownLineShortcutResult(
        block = block.copy(kind = NoteBlockKind.HEADING, level = 2, text = body),
        cursorOffset = adjustedCursor(3, body),
      )
    }
    nextText.startsWith("# ") -> {
      val body = nextText.removePrefix("# ")
      MarkdownLineShortcutResult(
        block = block.copy(kind = NoteBlockKind.HEADING, level = 1, text = body),
        cursorOffset = adjustedCursor(2, body),
      )
    }
    nextText.startsWith("- [x] ") || nextText.startsWith("- [X] ") -> {
      val body = nextText.substring(6)
      MarkdownLineShortcutResult(
        block = block.copy(kind = NoteBlockKind.TODO, level = 0, checked = true, text = body),
        cursorOffset = adjustedCursor(6, body),
      )
    }
    nextText.startsWith("[x] ") || nextText.startsWith("[X] ") -> {
      val body = nextText.substring(4)
      MarkdownLineShortcutResult(
        block = block.copy(kind = NoteBlockKind.TODO, level = 0, checked = true, text = body),
        cursorOffset = adjustedCursor(4, body),
      )
    }
    nextText.startsWith("- [ ] ") -> {
      val body = nextText.substring(6)
      MarkdownLineShortcutResult(
        block = block.copy(kind = NoteBlockKind.TODO, level = 0, checked = false, text = body),
        cursorOffset = adjustedCursor(6, body),
      )
    }
    nextText.startsWith("- [] ") -> {
      val body = nextText.substring(5)
      MarkdownLineShortcutResult(
        block = block.copy(kind = NoteBlockKind.TODO, level = 0, checked = false, text = body),
        cursorOffset = adjustedCursor(5, body),
      )
    }
    nextText.startsWith("[ ] ") -> {
      val body = nextText.substring(4)
      MarkdownLineShortcutResult(
        block = block.copy(kind = NoteBlockKind.TODO, level = 0, checked = false, text = body),
        cursorOffset = adjustedCursor(4, body),
      )
    }
    nextText.startsWith("[] ") -> {
      val body = nextText.substring(3)
      MarkdownLineShortcutResult(
        block = block.copy(kind = NoteBlockKind.TODO, level = 0, checked = false, text = body),
        cursorOffset = adjustedCursor(3, body),
      )
    }
    nextText.startsWith("- ") || nextText.startsWith("* ") -> {
      val body = nextText.substring(2)
      MarkdownLineShortcutResult(
        block = block.copy(kind = NoteBlockKind.BULLET, level = 0, text = body),
        cursorOffset = adjustedCursor(2, body),
      )
    }
    nextText.startsWith("> ") -> {
      val body = nextText.substring(2)
      MarkdownLineShortcutResult(
        block = block.copy(kind = NoteBlockKind.QUOTE, level = 0, text = body),
        cursorOffset = adjustedCursor(2, body),
      )
    }
    else -> {
      val numbered = SHORTCUT_NUMBERED_REGEX.matchEntire(nextText) ?: return null
      val order = numbered.groupValues[1].toIntOrNull()?.coerceAtLeast(1) ?: 1
      val body = numbered.groupValues[2]
      val prefixLen = nextText.length - body.length
      MarkdownLineShortcutResult(
        block = block.copy(kind = NoteBlockKind.NUMBERED, level = 0, order = order, text = body),
        cursorOffset = adjustedCursor(prefixLen, body),
      )
    }
  }
}

/**
 * Handles smart backspace at the start of a block:
 * - Demotes styled blocks (`HEADING`/`BULLET`/`NUMBERED`/`TODO`/`QUOTE`/`CALLOUT`) to `PARAGRAPH`.
 * - Removes an empty `PARAGRAPH` when `index > 0` and focuses the end of the previous block.
 */
internal fun demoteOrMergeBlock(
  blocks: List<NoteDocBlock>,
  index: Int,
): BlockDemoteOrMergeResult? {
  if (index !in blocks.indices) return null
  val current = blocks[index]
  return when (current.kind) {
    NoteBlockKind.HEADING,
    NoteBlockKind.BULLET,
    NoteBlockKind.NUMBERED,
    NoteBlockKind.TODO,
    NoteBlockKind.QUOTE,
    NoteBlockKind.CALLOUT -> {
      val updated = blocks.mapIndexed { idx, item ->
        if (idx == index) item.copy(
          kind = NoteBlockKind.PARAGRAPH,
          level = 0,
          order = 1,
          checked = false,
          calloutKind = "",
        ) else item
      }
      BlockDemoteOrMergeResult(blocks = updated, activeIndex = index, cursorOffset = 0)
    }
    NoteBlockKind.PARAGRAPH -> {
      if (current.text.isEmpty() && index > 0) {
        val updated = blocks.filterIndexed { idx, _ -> idx != index }
        val prevIndex = index - 1
        BlockDemoteOrMergeResult(
          blocks = updated,
          activeIndex = prevIndex,
          cursorOffset = updated[prevIndex].text.length,
        )
      } else {
        null
      }
    }
    else -> null
  }
}
