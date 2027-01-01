package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.NoteAttachment
import ai.xopc.mobile.theme.LocalNoteSemanticColors
import ai.xopc.mobile.theme.NoteSemanticColors
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.Velocity
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Shared editor state bridge connecting top header undo/redo and insert sheet to NoteRichEditor. */
internal class NoteRichEditorController {
  var canUndo by mutableStateOf(false)
    internal set
  var canRedo by mutableStateOf(false)
    internal set
  var activeBlockIndex by mutableIntStateOf(0)
    internal set

  internal var undoHandler: (() -> Unit)? = null
  internal var redoHandler: (() -> Unit)? = null
  internal var insertHandler: ((String) -> Unit)? = null
  internal var insertTextHandler: ((String) -> Unit)? = null

  fun undo() {
    undoHandler?.invoke()
  }

  fun redo() {
    redoHandler?.invoke()
  }

  fun dispatchInsert(command: String) {
    insertHandler?.invoke(command)
  }

  fun insertTextAtCursor(text: String) {
    insertTextHandler?.invoke(text)
  }

  fun resetHistoryState() {
    canUndo = false
    canRedo = false
  }
}

/**
 * Native Compose WYSIWYG block+inline note editor with a 5-slot floating keyboard accessory capsule,
 * inline Aa formatting panel, contextual table bar, and cursor-accurate block/media insertion.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun NoteRichEditor(
  markdown: String,
  onMarkdownChange: (String) -> Unit,
  modifier: Modifier = Modifier,
  noteId: String = "",
  attachments: List<NoteAttachment> = emptyList(),
  enabled: Boolean = true,
  initialFocusBlock: Int = 0,
  initialFocusAtEnd: Boolean = false,
  controller: NoteRichEditorController = remember { NoteRichEditorController() },
  onQuickPhoto: () -> Unit = {},
  onOpenInsert: () -> Unit = {},
  onDismissEditing: () -> Unit = {},
  onLoadAttachment: suspend (String, String) -> ByteArray = { _, _ -> byteArrayOf() },
  onPreviewAttachment: (NoteAttachment) -> Unit = {},
  headerContent: (@Composable () -> Unit)? = null,
  footerContent: (@Composable () -> Unit)? = null,
) {
  val focusManager = LocalFocusManager.current
  val keyboard = LocalSoftwareKeyboardController.current
  val semanticColors = LocalNoteSemanticColors.current
  val listState = rememberLazyListState()

  val boldPlaceholder = stringResource(R.string.notes_format_placeholder_bold)
  val italicPlaceholder = stringResource(R.string.notes_format_placeholder_italic)
  val strikePlaceholder = stringResource(R.string.notes_format_placeholder_strike)
  val highlightPlaceholder = stringResource(R.string.notes_format_placeholder_highlight)

  fun NoteBlockKind.isNonTextTerminal(): Boolean =
    this == NoteBlockKind.IMAGE || this == NoteBlockKind.TABLE ||
      this == NoteBlockKind.DIVIDER || this == NoteBlockKind.ATTACHMENT ||
      this == NoteBlockKind.CODE

  var ephemeralTrailingBlockId by remember { mutableStateOf<String?>(null) }
  var blocks by remember {
    val parsed = parseNoteDocument(markdown)
    val initial = if (initialFocusAtEnd && parsed.lastOrNull()?.kind?.isNonTextTerminal() == true) {
      val trailing = createEmptyNoteBlock(NoteBlockKind.PARAGRAPH, "")
      ephemeralTrailingBlockId = trailing.id
      parsed + trailing
    } else {
      parsed
    }
    mutableStateOf(initial)
  }
  var lastEmittedMarkdown by remember { mutableStateOf(markdown) }
  var activeBlockIndex by remember {
    val startIdx = if (initialFocusAtEnd) {
      (blocks.size - 1).coerceAtLeast(0)
    } else {
      initialFocusBlock.coerceIn(0, (blocks.size - 1).coerceAtLeast(0))
    }
    mutableIntStateOf(startIdx)
  }
  var activeFieldValue by remember {
    val initialText = blocks.getOrNull(activeBlockIndex)?.text.orEmpty()
    mutableStateOf(TextFieldValue(initialText, TextRange(initialText.length)))
  }
  var undoStack by remember { mutableStateOf<List<String>>(emptyList()) }
  var redoStack by remember { mutableStateOf<List<String>>(emptyList()) }
  var formatPanelOpen by remember { mutableStateOf(false) }
  var linkBarOpen by remember { mutableStateOf(false) }
  var linkLabelDraft by remember { mutableStateOf("") }
  var linkUrlDraft by remember { mutableStateOf("") }
  var focusRequestVersion by remember {
    mutableIntStateOf(if (initialFocusAtEnd || initialFocusBlock > 0) 1 else 0)
  }
  var programmaticScrollActive by remember { mutableStateOf(false) }
  var editorFocused by remember { mutableStateOf(false) }

  LaunchedEffect(Unit) {
    controller.activeBlockIndex = activeBlockIndex
  }

  LaunchedEffect(initialFocusAtEnd, initialFocusBlock) {
    val headerOffset = if (headerContent != null) 1 else 0
    val targetListIndex = (activeBlockIndex + headerOffset).coerceAtLeast(0)
    if (initialFocusAtEnd || initialFocusBlock > 0) {
      val alreadyVisible = listState.layoutInfo.visibleItemsInfo.any { it.index == targetListIndex }
      if (!alreadyVisible) {
        programmaticScrollActive = true
        try {
          runCatching { listState.animateScrollToItem(targetListIndex) }
        } finally {
          programmaticScrollActive = false
        }
      }
    }
  }

  fun syncActiveFieldToBlock(targetIndex: Int, sourceBlocks: List<NoteDocBlock>, cursorAt: Int? = null) {
    val text = sourceBlocks.getOrNull(targetIndex)?.text.orEmpty()
    val caret = (cursorAt ?: text.length).coerceIn(0, text.length)
    activeFieldValue = TextFieldValue(text, TextRange(caret))
  }

  // Re-hydrate when markdown changes externally (e.g. AI edit applied, attachment inserted, snapshot restored).
  if (markdown != lastEmittedMarkdown) {
    val parsed = parseNoteDocument(markdown)
    ephemeralTrailingBlockId = null
    blocks = parsed
    lastEmittedMarkdown = markdown
    val clamped = activeBlockIndex.coerceIn(0, (parsed.size - 1).coerceAtLeast(0))
    activeBlockIndex = clamped
    controller.activeBlockIndex = clamped
    syncActiveFieldToBlock(clamped, parsed)
  }

  fun updateControllerHistory(nextUndo: List<String>, nextRedo: List<String>) {
    controller.canUndo = nextUndo.isNotEmpty()
    controller.canRedo = nextRedo.isNotEmpty()
  }

  fun selectBlock(index: Int, cursorAt: Int? = null, requestFocus: Boolean = false) {
    val clamped = index.coerceIn(0, (blocks.size - 1).coerceAtLeast(0))
    activeBlockIndex = clamped
    controller.activeBlockIndex = clamped
    syncActiveFieldToBlock(clamped, blocks, cursorAt)
    if (requestFocus) focusRequestVersion++
  }

  fun commitBlocks(
    nextBlocks: List<NoteDocBlock>,
    recordUndo: Boolean = true,
    nextActiveIndex: Int = activeBlockIndex,
    nextCursor: Int? = null,
    requestFocus: Boolean = false,
  ) {
    val ensured = nextBlocks.ifEmpty { listOf(createEmptyNoteBlock(NoteBlockKind.PARAGRAPH, "")) }
    val ephemeralId = ephemeralTrailingBlockId
    if (ephemeralId != null) {
      val ephemeralBlock = ensured.firstOrNull { it.id == ephemeralId }
      if (ephemeralBlock == null || ephemeralBlock.kind != NoteBlockKind.PARAGRAPH || ephemeralBlock.text.isNotEmpty()) {
        ephemeralTrailingBlockId = null
      }
    }
    val activeEphemeralId = ephemeralTrailingBlockId
    val serializable = if (activeEphemeralId != null) {
      ensured.filterNot { it.id == activeEphemeralId && it.kind == NoteBlockKind.PARAGRAPH && it.text.isEmpty() }
        .ifEmpty { ensured }
    } else {
      ensured
    }
    val nextMarkdown = serializeNoteDocument(serializable)
    blocks = ensured
    val clamped = nextActiveIndex.coerceIn(0, ensured.lastIndex)
    activeBlockIndex = clamped
    controller.activeBlockIndex = clamped
    if (nextCursor != null) {
      syncActiveFieldToBlock(clamped, ensured, nextCursor)
    } else if (activeFieldValue.text != ensured[clamped].text) {
      syncActiveFieldToBlock(clamped, ensured)
    }
    if (requestFocus) focusRequestVersion++
    if (nextMarkdown != lastEmittedMarkdown) {
      if (recordUndo) {
        val updatedUndo = (undoStack + lastEmittedMarkdown).takeLast(100)
        undoStack = updatedUndo
        redoStack = emptyList()
        updateControllerHistory(updatedUndo, emptyList())
      }
      lastEmittedMarkdown = nextMarkdown
      onMarkdownChange(nextMarkdown)
    }
  }

  fun performUndo() {
    if (undoStack.isEmpty()) return
    val previous = undoStack.last()
    val nextUndo = undoStack.dropLast(1)
    val nextRedo = (redoStack + lastEmittedMarkdown).takeLast(100)
    undoStack = nextUndo
    redoStack = nextRedo
    updateControllerHistory(nextUndo, nextRedo)
    val parsed = parseNoteDocument(previous)
    blocks = parsed
    lastEmittedMarkdown = previous
    val clamped = activeBlockIndex.coerceIn(0, parsed.lastIndex)
    activeBlockIndex = clamped
    controller.activeBlockIndex = clamped
    syncActiveFieldToBlock(clamped, parsed)
    onMarkdownChange(previous)
  }

  fun performRedo() {
    if (redoStack.isEmpty()) return
    val next = redoStack.last()
    val nextRedo = redoStack.dropLast(1)
    val nextUndo = (undoStack + lastEmittedMarkdown).takeLast(100)
    undoStack = nextUndo
    redoStack = nextRedo
    updateControllerHistory(nextUndo, nextRedo)
    val parsed = parseNoteDocument(next)
    blocks = parsed
    lastEmittedMarkdown = next
    val clamped = activeBlockIndex.coerceIn(0, parsed.lastIndex)
    activeBlockIndex = clamped
    controller.activeBlockIndex = clamped
    syncActiveFieldToBlock(clamped, parsed)
    onMarkdownChange(next)
  }

  fun activeBlock(): NoteDocBlock? = blocks.getOrNull(activeBlockIndex)

  fun selectedTextInActiveBlock(): String {
    val block = activeBlock() ?: return ""
    val start = activeFieldValue.selection.min.coerceIn(0, block.text.length)
    val end = activeFieldValue.selection.max.coerceIn(start, block.text.length)
    return if (end > start) block.text.substring(start, end) else ""
  }

  fun insertStructuredBlock(kind: NoteBlockKind) {
    val insertAt = (activeBlockIndex + 1).coerceIn(0, blocks.size)
    val created = createEmptyNoteBlock(kind, "")
    val next = blocks.toMutableList()
    next.add(insertAt, created)
    if ((kind == NoteBlockKind.DIVIDER || kind == NoteBlockKind.TABLE ||
        kind == NoteBlockKind.IMAGE || kind == NoteBlockKind.ATTACHMENT) &&
      insertAt == next.lastIndex) {
      next.add(createEmptyNoteBlock(NoteBlockKind.PARAGRAPH, ""))
    }
    formatPanelOpen = false
    commitBlocks(next, recordUndo = true, nextActiveIndex = insertAt, nextCursor = 0, requestFocus = true)
  }

  fun removeBlock(index: Int) {
    val next = blocks.filterIndexed { i, _ -> i != index }
    val target = (index - 1).coerceAtLeast(0)
    commitBlocks(next, recordUndo = true, nextActiveIndex = target)
  }

  fun updateBlockTextField(index: Int, value: TextFieldValue) {
    if (index !in blocks.indices) return
    val current = blocks[index]
    if (value.text == current.text) {
      activeFieldValue = value
      return
    }
    // Smart Enter continuation for list/todo/heading blocks
    val newlineIndex = value.text.indexOf('\n')
    if (newlineIndex >= 0 && (current.kind == NoteBlockKind.TODO || current.kind == NoteBlockKind.BULLET ||
        current.kind == NoteBlockKind.NUMBERED || current.kind == NoteBlockKind.HEADING)) {
      val before = value.text.substring(0, newlineIndex)
      val after = value.text.substring(newlineIndex + 1).replace("\n", " ")
      val next = blocks.toMutableList()
      if (before.isBlank() && after.isBlank() && current.kind != NoteBlockKind.HEADING) {
        next[index] = current.copy(kind = NoteBlockKind.PARAGRAPH, level = 0, text = "")
        commitBlocks(next, recordUndo = true, nextActiveIndex = index, nextCursor = 0, requestFocus = true)
        return
      }
      next[index] = current.copy(text = before)
      val followKind = if (current.kind == NoteBlockKind.HEADING) NoteBlockKind.PARAGRAPH else current.kind
      val inserted = createEmptyNoteBlock(followKind, after).copy(
        level = if (followKind == NoteBlockKind.PARAGRAPH) 0 else current.level,
        order = if (followKind == NoteBlockKind.NUMBERED) current.order + 1 else 1,
      )
      next.add(index + 1, inserted)
      commitBlocks(next, recordUndo = true, nextActiveIndex = index + 1, nextCursor = 0, requestFocus = true)
      return
    }

    // Markdown line-start shortcuts (# , ## , ### , - , * , 1. , [] , [ ] , [x] , > , ---)
    val shortcut = applyMarkdownLineShortcut(current, value.text, value.selection.start)
    if (shortcut != null) {
      val next = blocks.toMutableList()
      next[index] = shortcut.block
      val targetIndex = if (shortcut.appendTrailingParagraph) {
        next.add(index + 1, createEmptyNoteBlock(NoteBlockKind.PARAGRAPH, ""))
        index + 1
      } else {
        index
      }
      commitBlocks(
        next,
        recordUndo = true,
        nextActiveIndex = targetIndex,
        nextCursor = shortcut.cursorOffset,
        requestFocus = true,
      )
      return
    }

    activeFieldValue = value
    val next = blocks.mapIndexed { idx, item ->
      if (idx == index) item.copy(text = value.text) else item
    }
    commitBlocks(next, recordUndo = true, nextActiveIndex = index)
  }

  fun handleBackspaceAtStart(index: Int): Boolean {
    val result = demoteOrMergeBlock(blocks, index) ?: return false
    commitBlocks(
      result.blocks,
      recordUndo = true,
      nextActiveIndex = result.activeIndex,
      nextCursor = result.cursorOffset,
      requestFocus = true,
    )
    return true
  }

  fun insertPlainTextAtCursor(token: String) {
    if (token.isEmpty()) return
    val current = activeBlock()
    if (current == null || current.kind.isNonTextTerminal()) {
      val next = blocks + createEmptyNoteBlock(NoteBlockKind.PARAGRAPH, token)
      commitBlocks(
        next,
        recordUndo = true,
        nextActiveIndex = next.lastIndex,
        nextCursor = token.length,
        requestFocus = true,
      )
      return
    }
    val start = activeFieldValue.selection.min.coerceIn(0, current.text.length)
    val end = activeFieldValue.selection.max.coerceIn(start, current.text.length)
    val spacer = if (start > 0 && !current.text[start - 1].isWhitespace()) " " else ""
    val inserted = "$spacer$token "
    val nextText = current.text.substring(0, start) + inserted + current.text.substring(end)
    val next = blocks.mapIndexed { idx, item ->
      if (idx == activeBlockIndex) item.copy(text = nextText) else item
    }
    commitBlocks(
      next,
      recordUndo = true,
      nextActiveIndex = activeBlockIndex,
      nextCursor = start + inserted.length,
      requestFocus = true,
    )
  }

  fun setActiveBlockStyle(kind: NoteBlockKind, level: Int = 0) {
    if (activeBlockIndex !in blocks.indices) return
    val next = blocks.mapIndexed { idx, item ->
      if (idx != activeBlockIndex) item
      else if (item.kind == kind && (kind != NoteBlockKind.HEADING || item.level == level)) {
        item.copy(kind = NoteBlockKind.PARAGRAPH, level = 0)
      } else {
        item.copy(
          kind = kind,
          level = level,
          calloutKind = if (kind == NoteBlockKind.CALLOUT) item.calloutKind.ifBlank { "NOTE" } else item.calloutKind,
          order = if (kind == NoteBlockKind.NUMBERED) item.order.coerceAtLeast(1) else item.order,
        )
      }
    }
    commitBlocks(next, recordUndo = true, nextActiveIndex = activeBlockIndex)
  }

  fun adjustActiveIndent(delta: Int) {
    val current = activeBlock() ?: return
    if (current.kind != NoteBlockKind.BULLET && current.kind != NoteBlockKind.NUMBERED &&
      current.kind != NoteBlockKind.TODO) return
    val nextLevel = (current.level + delta).coerceIn(0, 3)
    if (nextLevel == current.level) return
    val next = blocks.mapIndexed { idx, item ->
      if (idx == activeBlockIndex) item.copy(level = nextLevel) else item
    }
    commitBlocks(next, recordUndo = true, nextActiveIndex = activeBlockIndex)
  }

  fun toggleTodoChecked(index: Int) {
    val next = blocks.mapIndexed { idx, item ->
      if (idx == index) item.copy(checked = !item.checked) else item
    }
    commitBlocks(next, recordUndo = true, nextActiveIndex = activeBlockIndex)
  }

  fun cycleCalloutKind(index: Int) {
    val next = blocks.mapIndexed { idx, item ->
      if (idx != index) item
      else {
        val currentIdx = NOTE_CALLOUT_KINDS.indexOf(item.calloutKind.uppercase()).coerceAtLeast(0)
        val nextKind = NOTE_CALLOUT_KINDS[(currentIdx + 1) % NOTE_CALLOUT_KINDS.size]
        item.copy(calloutKind = nextKind)
      }
    }
    commitBlocks(next, recordUndo = true, nextActiveIndex = activeBlockIndex)
  }

  fun applyInlineWrap(prefix: String, suffix: String, placeholder: String) {
    val current = activeBlock() ?: return
    if (current.kind == NoteBlockKind.TABLE || current.kind == NoteBlockKind.IMAGE ||
      current.kind == NoteBlockKind.ATTACHMENT || current.kind == NoteBlockKind.DIVIDER) return
    val start = if (activeFieldValue.selection.length > 0) activeFieldValue.selection.min else current.text.length
    val end = if (activeFieldValue.selection.length > 0) activeFieldValue.selection.max else current.text.length
    val updated = wrapInlineMarkdown(current.text, start, end, prefix, suffix, placeholder)
    val next = blocks.mapIndexed { idx, item ->
      if (idx == activeBlockIndex) item.copy(text = updated) else item
    }
    commitBlocks(next, recordUndo = true, nextActiveIndex = activeBlockIndex, nextCursor = updated.length)
  }

  fun applyHighlight(tone: NoteHighlightTone?) {
    val current = activeBlock() ?: return
    if (current.kind == NoteBlockKind.TABLE || current.kind == NoteBlockKind.IMAGE ||
      current.kind == NoteBlockKind.ATTACHMENT || current.kind == NoteBlockKind.DIVIDER) return
    val start = activeFieldValue.selection.min.coerceIn(0, current.text.length)
    val end = activeFieldValue.selection.max.coerceIn(start, current.text.length)
    val updated = applyHighlightToText(current.text, start, end, tone, highlightPlaceholder)
    val next = blocks.mapIndexed { idx, item ->
      if (idx == activeBlockIndex) item.copy(text = updated) else item
    }
    commitBlocks(next, recordUndo = true, nextActiveIndex = activeBlockIndex, nextCursor = updated.length)
  }

  fun applyLinkInsert() {
    val url = linkUrlDraft.trim()
    if (url.isEmpty()) {
      linkBarOpen = false
      return
    }
    val label = linkLabelDraft.trim().ifEmpty { url }
    val escapedLabel = label.replace(Regex("""([\\\[\]])"""), """\\$1""")
    val token = "[$escapedLabel]($url)"
    val current = activeBlock() ?: return
    val start = if (activeFieldValue.selection.length > 0) activeFieldValue.selection.min else current.text.length
    val end = if (activeFieldValue.selection.length > 0) activeFieldValue.selection.max else current.text.length
    val safeStart = start.coerceIn(0, current.text.length)
    val safeEnd = end.coerceIn(safeStart, current.text.length)
    val nextText = current.text.substring(0, safeStart) + token + current.text.substring(safeEnd)
    val next = blocks.mapIndexed { idx, item ->
      if (idx == activeBlockIndex) item.copy(text = nextText) else item
    }
    linkBarOpen = false
    commitBlocks(next, recordUndo = true, nextActiveIndex = activeBlockIndex, nextCursor = safeStart + token.length)
  }

  fun toggleImageCompact(index: Int) {
    val next = blocks.mapIndexed { idx, item ->
      if (idx == index) item.copy(compactImage = !item.compactImage) else item
    }
    commitBlocks(next, recordUndo = true, nextActiveIndex = activeBlockIndex)
  }

  fun updateTableHeader(blockIndex: Int, colIndex: Int, value: String) {
    val next = blocks.mapIndexed { idx, item ->
      if (idx != blockIndex) item
      else {
        val headers = item.headers.toMutableList()
        if (colIndex in headers.indices) headers[colIndex] = value
        item.copy(headers = headers)
      }
    }
    commitBlocks(next, recordUndo = true, nextActiveIndex = blockIndex)
  }

  fun updateTableCell(blockIndex: Int, rowIndex: Int, colIndex: Int, value: String) {
    val next = blocks.mapIndexed { idx, item ->
      if (idx != blockIndex) item
      else {
        val rows = item.rows.mapIndexed { rIdx, row ->
          if (rIdx != rowIndex) row
          else row.mapIndexed { cIdx, cell -> if (cIdx == colIndex) value else cell }
        }
        item.copy(rows = rows)
      }
    }
    commitBlocks(next, recordUndo = true, nextActiveIndex = blockIndex)
  }

  fun mutateActiveTable(action: String) {
    val current = activeBlock() ?: return
    if (current.kind != NoteBlockKind.TABLE) return
    if (action == "delete") {
      removeBlock(activeBlockIndex)
      return
    }
    val next = blocks.mapIndexed { idx, item ->
      if (idx != activeBlockIndex) item
      else when (action) {
        "addRow" -> item.copy(rows = item.rows + listOf(List(item.headers.size) { "" }))
        "addCol" -> {
          val colNum = item.headers.size + 1
          item.copy(
            headers = item.headers + "Col $colNum",
            alignments = item.alignments + "left",
            rows = item.rows.map { it + "" },
          )
        }
        "delRow" -> if (item.rows.size > 1) item.copy(rows = item.rows.dropLast(1)) else item
        "delCol" -> if (item.headers.size > 1) {
          item.copy(
            headers = item.headers.dropLast(1),
            alignments = item.alignments.dropLast(1),
            rows = item.rows.map { it.dropLast(1) },
          )
        } else item
        else -> item
      }
    }
    commitBlocks(next, recordUndo = true, nextActiveIndex = activeBlockIndex)
  }

  controller.undoHandler = ::performUndo
  controller.redoHandler = ::performRedo
  controller.insertTextHandler = ::insertPlainTextAtCursor
  controller.insertHandler = { command ->
    when (command) {
      "table" -> insertStructuredBlock(NoteBlockKind.TABLE)
      "callout" -> insertStructuredBlock(NoteBlockKind.CALLOUT)
      "code" -> insertStructuredBlock(NoteBlockKind.CODE)
      "divider" -> insertStructuredBlock(NoteBlockKind.DIVIDER)
      "link" -> {
        formatPanelOpen = false
        linkLabelDraft = selectedTextInActiveBlock()
        linkUrlDraft = ""
        linkBarOpen = true
      }
    }
  }

  val activeIsTextBlock = activeBlock()?.kind.let {
    it != NoteBlockKind.TABLE && it != NoteBlockKind.IMAGE &&
      it != NoteBlockKind.ATTACHMENT && it != NoteBlockKind.DIVIDER
  }

  val density = LocalDensity.current
  val imeInsets = WindowInsets.ime
  val latestImeVisible by rememberUpdatedState(WindowInsets.isImeVisible)
  val imeOccupying by remember(density, imeInsets) {
    derivedStateOf { shouldTreatImeAsOccupying(latestImeVisible, imeInsets.getBottom(density)) }
  }
  val isDragged by listState.interactionSource.collectIsDraggedAsState()
  val dismissThresholdPx = with(density) { 12.dp.toPx() }
  val scrollDismissGuard = remember(dismissThresholdPx) {
    ChatScrollKeyboardDismissGuard(dismissThresholdPx)
  }
  val latestProgrammaticScroll by rememberUpdatedState(programmaticScrollActive)
  val latestDismissableActive by rememberUpdatedState(imeOccupying || editorFocused || formatPanelOpen)
  val latestDismissEditingChrome by rememberUpdatedState {
    formatPanelOpen = false
    keyboard?.hide()
    focusManager.clearFocus(force = false)
    Unit
  }

  LaunchedEffect(listState, scrollDismissGuard) {
    snapshotFlow { listState.isScrollInProgress || isDragged }.collect { activeScroll ->
      if (!activeScroll) scrollDismissGuard.resetGesture()
    }
  }
  LaunchedEffect(focusRequestVersion, scrollDismissGuard) {
    scrollDismissGuard.resetGesture()
  }

  val scrollDismissConnection = remember(scrollDismissGuard) {
    object : NestedScrollConnection {
      override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
        if (source == NestedScrollSource.UserInput && !latestProgrammaticScroll && available.y != 0f) {
          if (scrollDismissGuard.onVerticalUserDrag(available.y, latestDismissableActive)) {
            latestDismissEditingChrome()
          }
        }
        return Offset.Zero
      }

      override suspend fun onPostFling(consumed: Velocity, available: Velocity): Velocity {
        scrollDismissGuard.resetGesture()
        return Velocity.Zero
      }
    }
  }

  Column(
    modifier = modifier
      .fillMaxWidth()
      .imePadding(),
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    LazyColumn(
      state = listState,
      modifier = Modifier
        .fillMaxWidth()
        .weight(1f)
        .nestedScroll(scrollDismissConnection)
        .then(if (!activeIsTextBlock) Modifier.testTag("notes-draft-body") else Modifier),
      contentPadding = PaddingValues(top = 4.dp, bottom = 16.dp),
      verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
      if (headerContent != null) {
        item(key = "editor-header") {
          headerContent()
        }
      }

      itemsIndexed(blocks, key = { _, block -> block.id }) { index, block ->
        val isActive = index == activeBlockIndex
        NoteRichEditorBlockRow(
          block = block,
          index = index,
          isActive = isActive,
          enabled = enabled,
          activeFieldValue = activeFieldValue,
          focusRequestVersion = focusRequestVersion,
          noteId = noteId,
          attachments = attachments,
          semanticColors = semanticColors,
          onSelect = {
            formatPanelOpen = false
            selectBlock(index, requestFocus = true)
          },
          onFieldFocusChanged = { focused -> editorFocused = focused },
          onFieldValueChange = { updateBlockTextField(index, it) },
          onBackspaceAtStart = { handleBackspaceAtStart(index) },
          onToggleTodo = { toggleTodoChecked(index) },
          onCycleCallout = { cycleCalloutKind(index) },
          onRemoveBlock = { removeBlock(index) },
          onToggleImageCompact = { toggleImageCompact(index) },
          onUpdateTableHeader = { col, text -> updateTableHeader(index, col, text) },
          onUpdateTableCell = { row, col, text -> updateTableCell(index, row, col, text) },
          onLoadAttachment = onLoadAttachment,
          onPreviewAttachment = onPreviewAttachment,
        )
      }

      if (footerContent != null) {
        item(key = "editor-footer") {
          footerContent()
        }
      }

      // Generous tap canvas below the last block to append / focus a fresh paragraph without dirtying markdown.
      item(key = "editor-bottom-tap-canvas") {
        Box(
          modifier = Modifier
            .fillMaxWidth()
            .height(140.dp)
            .clickable(enabled = enabled) {
              val last = blocks.lastOrNull()
              if (last == null || last.kind != NoteBlockKind.PARAGRAPH || last.text.isNotBlank()) {
                val trailing = createEmptyNoteBlock(NoteBlockKind.PARAGRAPH, "")
                ephemeralTrailingBlockId = trailing.id
                val next = blocks + trailing
                blocks = next
                activeBlockIndex = next.lastIndex
                controller.activeBlockIndex = next.lastIndex
                syncActiveFieldToBlock(next.lastIndex, next, 0)
                focusRequestVersion++
              } else {
                selectBlock(blocks.lastIndex, cursorAt = last.text.length, requestFocus = true)
              }
            },
        )
      }
    }

    if (linkBarOpen && enabled) {
      Surface(
        shape = themedCorners(16),
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        modifier = Modifier.fillMaxWidth().testTag("note-link-bar"),
      ) {
        Row(
          modifier = Modifier.fillMaxWidth().padding(8.dp),
          horizontalArrangement = Arrangement.spacedBy(8.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          NoteInlineCompactInput(
            value = linkLabelDraft,
            onValueChange = { linkLabelDraft = it },
            placeholder = stringResource(R.string.notes_link_label_hint),
            modifier = Modifier.width(104.dp).testTag("note-link-label"),
          )
          NoteInlineCompactInput(
            value = linkUrlDraft,
            onValueChange = { linkUrlDraft = it },
            placeholder = stringResource(R.string.notes_link_url_hint),
            modifier = Modifier.weight(1f).testTag("note-link-url"),
          )
          Button(
            onClick = ::applyLinkInsert,
            shape = CircleShape,
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
            modifier = Modifier.height(36.dp).testTag("note-link-confirm"),
          ) {
            Text(stringResource(R.string.notes_save), style = MaterialTheme.typography.labelMedium)
          }
        }
      }
    }

    if (enabled) {
      NoteFloatingAccessoryCapsule(
        activeBlock = activeBlock(),
        formatPanelOpen = formatPanelOpen,
        onToggleFormatPanel = {
          linkBarOpen = false
          formatPanelOpen = !formatPanelOpen
          if (formatPanelOpen) {
            keyboard?.hide()
            focusManager.clearFocus(force = false)
          }
        },
        onToggleTodo = { setActiveBlockStyle(NoteBlockKind.TODO, 0) },
        onQuickPhoto = {
          formatPanelOpen = false
          keyboard?.hide()
          focusManager.clearFocus(force = false)
          onQuickPhoto()
        },
        onOpenInsert = {
          formatPanelOpen = false
          keyboard?.hide()
          focusManager.clearFocus(force = false)
          onOpenInsert()
        },
        onDismiss = {
          if (formatPanelOpen) {
            formatPanelOpen = false
          } else {
            keyboard?.hide()
            focusManager.clearFocus(force = true)
            onDismissEditing()
          }
        },
        onTableAction = ::mutateActiveTable,
      )

      if (formatPanelOpen) {
        NoteInlineFormatPanel(
          activeBlock = activeBlock(),
          semanticColors = semanticColors,
          onSetStyle = ::setActiveBlockStyle,
          onInlineWrap = { prefix, suffix ->
            val placeholder = when (prefix) {
              "**" -> boldPlaceholder
              "*" -> italicPlaceholder
              "~~" -> strikePlaceholder
              else -> "code"
            }
            applyInlineWrap(prefix, suffix, placeholder)
          },
          onOpenLink = {
            formatPanelOpen = false
            linkLabelDraft = selectedTextInActiveBlock()
            linkUrlDraft = ""
            linkBarOpen = true
          },
          onHighlight = ::applyHighlight,
          onIndent = ::adjustActiveIndent,
        )
      }
    }
  }
}

@Composable
private fun NoteRichEditorBlockRow(
  block: NoteDocBlock,
  index: Int,
  isActive: Boolean,
  enabled: Boolean,
  activeFieldValue: TextFieldValue,
  focusRequestVersion: Int,
  noteId: String,
  attachments: List<NoteAttachment>,
  semanticColors: NoteSemanticColors,
  onSelect: () -> Unit,
  onFieldFocusChanged: (Boolean) -> Unit,
  onFieldValueChange: (TextFieldValue) -> Unit,
  onBackspaceAtStart: () -> Boolean,
  onToggleTodo: () -> Unit,
  onCycleCallout: () -> Unit,
  onRemoveBlock: () -> Unit,
  onToggleImageCompact: () -> Unit,
  onUpdateTableHeader: (Int, String) -> Unit,
  onUpdateTableCell: (Int, Int, String) -> Unit,
  onLoadAttachment: suspend (String, String) -> ByteArray,
  onPreviewAttachment: (NoteAttachment) -> Unit,
) {
  when (block.kind) {
    NoteBlockKind.DIVIDER -> {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .height(28.dp)
          .clickable(enabled = enabled, onClick = onSelect),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        HorizontalDivider(modifier = Modifier.weight(1f), color = MaterialTheme.colorScheme.outlineVariant)
        if (isActive && enabled) {
          NoteBlockRemoveChip(onRemoveBlock)
        }
      }
    }

    NoteBlockKind.IMAGE -> {
      NoteInlineImageBlock(
        block = block,
        noteId = noteId,
        attachments = attachments,
        editable = enabled,
        onSelect = onSelect,
        onToggleCompact = onToggleImageCompact,
        onRemove = onRemoveBlock,
        onLoadAttachment = onLoadAttachment,
        onPreviewAttachment = onPreviewAttachment,
      )
    }

    NoteBlockKind.ATTACHMENT -> {
      NoteInlineAttachmentBlock(
        block = block,
        attachments = attachments,
        editable = enabled,
        onSelect = onSelect,
        onRemove = onRemoveBlock,
        onPreviewAttachment = onPreviewAttachment,
      )
    }

    NoteBlockKind.CODE -> {
      Surface(
        shape = themedCorners(14),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
      ) {
        Column(
          modifier = Modifier.fillMaxWidth().padding(12.dp),
          verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(
              text = block.language.ifBlank { "code" },
              style = MaterialTheme.typography.labelSmall,
              fontFamily = FontFamily.Monospace,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (enabled) NoteBlockRemoveChip(onRemoveBlock)
          }
          NoteEditableTextBlock(
            block = block,
            index = index,
            isActive = isActive,
            enabled = enabled,
            activeFieldValue = activeFieldValue,
            focusRequestVersion = focusRequestVersion,
            semanticColors = semanticColors,
            onSelect = onSelect,
            onFieldFocusChanged = onFieldFocusChanged,
            onFieldValueChange = onFieldValueChange,
            onBackspaceAtStart = onBackspaceAtStart,
          )
        }
      }
    }

    NoteBlockKind.TABLE -> {
      Surface(
        onClick = onSelect,
        enabled = enabled,
        shape = themedCorners(14),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        modifier = Modifier
          .fillMaxWidth()
          .padding(vertical = 4.dp)
          .testTag("note-table-block-$index"),
      ) {
        Column(
          modifier = Modifier
            .fillMaxWidth()
            .horizontalScroll(rememberScrollState())
            .padding(8.dp),
          verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            block.headers.forEachIndexed { colIndex, headerText ->
              NoteTableCellField(
                value = headerText,
                placeholder = "—",
                isHeader = true,
                enabled = enabled,
                onFocus = { onSelect(); onFieldFocusChanged(true) },
                onValueChange = { onUpdateTableHeader(colIndex, it) },
              )
            }
          }
          block.rows.forEachIndexed { rowIndex, row ->
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
              row.forEachIndexed { colIndex, cellText ->
                NoteTableCellField(
                  value = cellText,
                  placeholder = "",
                  isHeader = false,
                  enabled = enabled,
                  onFocus = { onSelect(); onFieldFocusChanged(true) },
                  onValueChange = { onUpdateTableCell(rowIndex, colIndex, it) },
                )
              }
            }
          }
        }
      }
    }

    NoteBlockKind.CALLOUT -> {
      val kind = block.calloutKind.ifBlank { "NOTE" }
      val accent = semanticColors.calloutAccent(kind)
      val fill = semanticColors.calloutFill(kind)
      Surface(
        shape = themedCorners(14),
        color = fill,
        modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
      ) {
        Row(
          modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
          horizontalArrangement = Arrangement.spacedBy(10.dp),
          verticalAlignment = Alignment.Top,
        ) {
          Box(
            modifier = Modifier
              .width(3.dp)
              .heightIn(min = 28.dp)
              .background(accent, RoundedCornerShape(2.dp)),
          )
          Box(
            modifier = Modifier
              .size(28.dp)
              .clip(CircleShape)
              .clickable(enabled = enabled, onClick = onCycleCallout),
            contentAlignment = Alignment.Center,
          ) {
            ActionIcon(calloutIconRes(kind), size = 16.dp, color = accent)
          }
          Box(Modifier.weight(1f)) {
            NoteEditableTextBlock(
              block = block,
              index = index,
              isActive = isActive,
              enabled = enabled,
              activeFieldValue = activeFieldValue,
              focusRequestVersion = focusRequestVersion,
              semanticColors = semanticColors,
              onSelect = onSelect,
              onFieldFocusChanged = onFieldFocusChanged,
              onFieldValueChange = onFieldValueChange,
              onBackspaceAtStart = onBackspaceAtStart,
            )
          }
        }
      }
    }

    NoteBlockKind.QUOTE -> {
      Surface(
        shape = themedCorners(12),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        modifier = Modifier.fillMaxWidth().padding(vertical = 3.dp),
      ) {
        Row(
          modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 6.dp),
          horizontalArrangement = Arrangement.spacedBy(10.dp),
          verticalAlignment = Alignment.Top,
        ) {
          Box(
            modifier = Modifier
              .width(3.dp)
              .heightIn(min = 24.dp)
              .background(MaterialTheme.colorScheme.outlineVariant, RoundedCornerShape(2.dp)),
          )
          Box(Modifier.weight(1f)) {
            NoteEditableTextBlock(
              block = block,
              index = index,
              isActive = isActive,
              enabled = enabled,
              activeFieldValue = activeFieldValue,
              focusRequestVersion = focusRequestVersion,
              semanticColors = semanticColors,
              onSelect = onSelect,
              onFieldFocusChanged = onFieldFocusChanged,
              onFieldValueChange = onFieldValueChange,
              onBackspaceAtStart = onBackspaceAtStart,
            )
          }
        }
      }
    }

    NoteBlockKind.TODO -> {
      val indentDp = (block.level.coerceIn(0, 3) * 18).dp
      Row(
        modifier = Modifier.fillMaxWidth().padding(start = indentDp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.Top,
      ) {
        Box(
          modifier = Modifier
            .size(34.dp)
            .clip(CircleShape)
            .clickable(enabled = enabled, onClick = onToggleTodo)
            .testTag("note-editor-todo-check-$index"),
          contentAlignment = Alignment.Center,
        ) {
          if (block.checked) {
            ActionIcon(R.drawable.action_check_circle, size = 20.dp, color = MaterialTheme.colorScheme.primary)
          } else {
            Box(
              Modifier
                .size(18.dp)
                .border(1.5.dp, MaterialTheme.colorScheme.onSurfaceVariant, CircleShape)
            )
          }
        }
        Box(Modifier.weight(1f)) {
          NoteEditableTextBlock(
            block = block,
            index = index,
            isActive = isActive,
            enabled = enabled,
            activeFieldValue = activeFieldValue,
            focusRequestVersion = focusRequestVersion,
            semanticColors = semanticColors,
            onSelect = onSelect,
            onFieldFocusChanged = onFieldFocusChanged,
            onFieldValueChange = onFieldValueChange,
            onBackspaceAtStart = onBackspaceAtStart,
          )
        }
      }
    }

    NoteBlockKind.BULLET, NoteBlockKind.NUMBERED -> {
      val indentDp = (6 + block.level.coerceIn(0, 3) * 18).dp
      Row(
        modifier = Modifier.fillMaxWidth().padding(start = indentDp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.Top,
      ) {
        Text(
          text = if (block.kind == NoteBlockKind.BULLET) "•" else "${block.order}.",
          style = MaterialTheme.typography.bodyLarge,
          fontWeight = FontWeight.Medium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.padding(top = 6.dp),
        )
        Box(Modifier.weight(1f)) {
          NoteEditableTextBlock(
            block = block,
            index = index,
            isActive = isActive,
            enabled = enabled,
            activeFieldValue = activeFieldValue,
            focusRequestVersion = focusRequestVersion,
            semanticColors = semanticColors,
            onSelect = onSelect,
            onFieldFocusChanged = onFieldFocusChanged,
            onFieldValueChange = onFieldValueChange,
            onBackspaceAtStart = onBackspaceAtStart,
          )
        }
      }
    }

    NoteBlockKind.HEADING, NoteBlockKind.PARAGRAPH -> {
      Box(Modifier.fillMaxWidth().padding(top = if (block.kind == NoteBlockKind.HEADING) 6.dp else 0.dp)) {
        NoteEditableTextBlock(
          block = block,
          index = index,
          isActive = isActive,
          enabled = enabled,
          activeFieldValue = activeFieldValue,
          focusRequestVersion = focusRequestVersion,
          semanticColors = semanticColors,
          onSelect = onSelect,
          onFieldFocusChanged = onFieldFocusChanged,
          onFieldValueChange = onFieldValueChange,
          onBackspaceAtStart = onBackspaceAtStart,
        )
      }
    }
  }
}

@Composable
private fun NoteEditableTextBlock(
  block: NoteDocBlock,
  index: Int,
  isActive: Boolean,
  enabled: Boolean,
  activeFieldValue: TextFieldValue,
  focusRequestVersion: Int,
  semanticColors: NoteSemanticColors,
  onSelect: () -> Unit,
  onFieldFocusChanged: (Boolean) -> Unit,
  onFieldValueChange: (TextFieldValue) -> Unit,
  onBackspaceAtStart: () -> Boolean,
) {
  val textStyle = noteBlockTextStyle(block)
  val keyboard = LocalSoftwareKeyboardController.current
  val placeholder = if (index == 0 && block.kind == NoteBlockKind.PARAGRAPH) {
    stringResource(R.string.notes_body)
  } else ""

  if (isActive && enabled) {
    val requester = remember(block.id) { FocusRequester() }
    LaunchedEffect(block.id, focusRequestVersion) {
      if (focusRequestVersion > 0) {
        runCatching { requester.requestFocus() }
        keyboard?.show()
      }
    }
    BasicTextField(
      value = activeFieldValue,
      onValueChange = onFieldValueChange,
      enabled = enabled,
      textStyle = textStyle,
      cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
      modifier = Modifier
        .fillMaxWidth()
        .padding(vertical = 6.dp)
        .focusRequester(requester)
        .onFocusChanged { onFieldFocusChanged(it.isFocused) }
        .onPreviewKeyEvent { keyEvent ->
          if (keyEvent.type == KeyEventType.KeyDown &&
            keyEvent.key == Key.Backspace &&
            activeFieldValue.selection.collapsed &&
            activeFieldValue.selection.start == 0) {
            onBackspaceAtStart()
          } else {
            false
          }
        }
        .testTag("notes-draft-body"),
      decorationBox = { inner ->
        Box(Modifier.fillMaxWidth()) {
          if (activeFieldValue.text.isEmpty() && placeholder.isNotEmpty()) {
            Text(
              text = placeholder,
              style = textStyle,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
          inner()
        }
      },
    )
  } else {
    val scheme = MaterialTheme.colorScheme
    val rendered = remember(block.text, block.kind, block.checked, semanticColors, scheme) {
      buildWysiwygAnnotatedString(
        block = block,
        linkColor = scheme.primary,
        codeBg = scheme.surfaceContainerLow,
        mutedColor = scheme.onSurfaceVariant,
        defaultColor = scheme.onSurface,
        semanticColors = semanticColors,
      )
    }
    Box(
      modifier = Modifier
        .fillMaxWidth()
        .padding(vertical = 6.dp)
        .clickable(enabled = enabled, onClick = onSelect)
        .testTag("note-editor-block-$index"),
    ) {
      if (block.text.isEmpty()) {
        Text(
          text = placeholder.ifEmpty { " " },
          style = textStyle,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      } else {
        Text(
          text = rendered,
          style = textStyle,
          modifier = Modifier.fillMaxWidth(),
        )
      }
    }
  }
}

@Composable
private fun noteBlockTextStyle(block: NoteDocBlock): TextStyle {
  val muted = (block.kind == NoteBlockKind.TODO && block.checked) || block.kind == NoteBlockKind.QUOTE
  val color = if (muted) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface
  return when (block.kind) {
    NoteBlockKind.HEADING -> when (block.level) {
      1 -> MaterialTheme.typography.bodyLarge.copy(
        fontSize = 26.sp, lineHeight = 34.sp, fontWeight = FontWeight.Bold, color = color,
      )
      2 -> MaterialTheme.typography.bodyLarge.copy(
        fontSize = 21.sp, lineHeight = 29.sp, fontWeight = FontWeight.Bold, color = color,
      )
      else -> MaterialTheme.typography.bodyLarge.copy(
        fontSize = 18.sp, lineHeight = 26.sp, fontWeight = FontWeight.SemiBold, color = color,
      )
    }
    NoteBlockKind.CODE -> MaterialTheme.typography.bodyMedium.copy(
      fontFamily = FontFamily.Monospace, fontSize = 14.sp, lineHeight = 21.sp, color = color,
    )
    else -> MaterialTheme.typography.bodyLarge.copy(
      fontSize = 16.sp,
      lineHeight = 25.sp,
      color = color,
      textDecoration = if (block.kind == NoteBlockKind.TODO && block.checked) TextDecoration.LineThrough else TextDecoration.None,
    )
  }
}

private fun buildWysiwygAnnotatedString(
  block: NoteDocBlock,
  linkColor: Color,
  codeBg: Color,
  mutedColor: Color,
  defaultColor: Color,
  semanticColors: NoteSemanticColors,
): AnnotatedString {
  if (block.kind == NoteBlockKind.CODE) return AnnotatedString(block.text)
  val runs = parseNoteInlineRuns(block.text)
  val isCheckedTodo = block.kind == NoteBlockKind.TODO && block.checked
  val baseColor = if (isCheckedTodo || block.kind == NoteBlockKind.QUOTE) mutedColor else defaultColor
  return buildAnnotatedString {
    for (run in runs) {
      val fg = when {
        run.highlight != null -> semanticColors.highlightFg(run.highlight.key)
        run.href.isNotEmpty() -> linkColor
        else -> baseColor
      }
      val bg = when {
        run.highlight != null -> semanticColors.highlightBg(run.highlight.key)
        run.code -> codeBg
        else -> Color.Unspecified
      }
      val decoration = when {
        run.href.isNotEmpty() -> TextDecoration.Underline
        run.strike || isCheckedTodo -> TextDecoration.LineThrough
        else -> TextDecoration.None
      }
      withStyle(
        SpanStyle(
          color = fg,
          background = bg,
          fontWeight = if (run.bold || block.kind == NoteBlockKind.HEADING) FontWeight.Bold else FontWeight.Normal,
          fontStyle = if (run.italic) FontStyle.Italic else FontStyle.Normal,
          fontFamily = if (run.code) FontFamily.Monospace else null,
          textDecoration = decoration,
        )
      ) {
        append(run.text)
      }
    }
  }
}

@Composable
private fun NoteTableCellField(
  value: String,
  placeholder: String,
  isHeader: Boolean,
  enabled: Boolean,
  onFocus: () -> Unit,
  onValueChange: (String) -> Unit,
) {
  val bg = if (isHeader) MaterialTheme.colorScheme.surfaceContainerHigh else MaterialTheme.colorScheme.surface
  Surface(
    shape = themedCorners(8),
    color = bg,
    modifier = Modifier.width(120.dp).heightIn(min = 38.dp),
  ) {
    BasicTextField(
      value = value,
      onValueChange = onValueChange,
      enabled = enabled,
      singleLine = true,
      textStyle = MaterialTheme.typography.bodyMedium.copy(
        fontWeight = if (isHeader) FontWeight.Medium else FontWeight.Normal,
        color = MaterialTheme.colorScheme.onSurface,
      ),
      cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 10.dp, vertical = 9.dp)
        .onFocusChanged { if (it.isFocused) onFocus() },
      decorationBox = { inner ->
        Box(Modifier.fillMaxWidth()) {
          if (value.isEmpty() && placeholder.isNotEmpty()) {
            Text(placeholder, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
          }
          inner()
        }
      },
    )
  }
}

@Composable
private fun NoteInlineImageBlock(
  block: NoteDocBlock,
  noteId: String,
  attachments: List<NoteAttachment>,
  editable: Boolean,
  onSelect: () -> Unit,
  onToggleCompact: () -> Unit,
  onRemove: () -> Unit,
  onLoadAttachment: suspend (String, String) -> ByteArray,
  onPreviewAttachment: (NoteAttachment) -> Unit,
) {
  val attachmentId = remember(block.href) { noteAttachmentIdFromUri(block.href) }
  val resolvedNoteId = remember(block.href, noteId) {
    noteAttachmentNoteIdFromUri(block.href).ifBlank { noteId }
  }
  val matched = remember(attachments, attachmentId) {
    attachments.firstOrNull { it.id == attachmentId }
  }
  val decoded by produceState<android.graphics.Bitmap?>(null, resolvedNoteId, attachmentId) {
    if (resolvedNoteId.isNotBlank() && attachmentId.isNotBlank()) {
      value = runCatching {
        val bytes = onLoadAttachment(resolvedNoteId, attachmentId)
        withContext(Dispatchers.Default) { decodeChatThumbnail(bytes, 1200) }
      }.getOrNull()
    }
  }
  val containerWidth = if (block.compactImage) Modifier.width(168.dp) else Modifier.fillMaxWidth()
  Box(
    modifier = Modifier
      .fillMaxWidth()
      .padding(vertical = 4.dp),
  ) {
    Box(
      modifier = containerWidth
        .clip(themedCorners(14))
        .background(MaterialTheme.colorScheme.surfaceContainerLow)
        .clickable {
          onSelect()
          if (matched != null) onPreviewAttachment(matched)
        },
    ) {
      val bitmap = decoded
      if (bitmap != null) {
        Image(
          bitmap = bitmap.asImageBitmap(),
          contentDescription = block.alt,
          contentScale = ContentScale.Crop,
          modifier = Modifier
            .fillMaxWidth()
            .heightIn(min = 120.dp, max = if (block.compactImage) 140.dp else 280.dp),
        )
      } else {
        Row(
          modifier = Modifier.fillMaxWidth().padding(16.dp),
          horizontalArrangement = Arrangement.spacedBy(8.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          ActionIcon(R.drawable.action_photo, size = 18.dp, color = MaterialTheme.colorScheme.primary)
          Text(
            text = block.alt.ifBlank { matched?.fileName ?: "image" },
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }

      if (editable) {
        Row(
          modifier = Modifier.align(Alignment.TopEnd).padding(8.dp),
          horizontalArrangement = Arrangement.spacedBy(6.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Surface(
            onClick = onToggleCompact,
            shape = CircleShape,
            color = MaterialTheme.colorScheme.surface,
            modifier = Modifier.testTag("note-image-size-toggle"),
          ) {
            Text(
              text = stringResource(if (block.compactImage) R.string.notes_image_wide else R.string.notes_image_compact),
              style = MaterialTheme.typography.labelSmall,
              fontWeight = FontWeight.Medium,
              color = MaterialTheme.colorScheme.onSurface,
              modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
            )
          }
          NoteBlockRemoveChip(onRemove)
        }
      }
    }
  }
}

@Composable
private fun NoteInlineAttachmentBlock(
  block: NoteDocBlock,
  attachments: List<NoteAttachment>,
  editable: Boolean,
  onSelect: () -> Unit,
  onRemove: () -> Unit,
  onPreviewAttachment: (NoteAttachment) -> Unit,
) {
  val attachmentId = remember(block.href) { noteAttachmentIdFromUri(block.href) }
  val matched = remember(attachments, attachmentId) {
    attachments.firstOrNull { it.id == attachmentId }
  }
  val isAudio = matched?.type == "audio" || block.alt.endsWith(".m4a", ignoreCase = true) ||
    block.alt.endsWith(".mp3", ignoreCase = true) || block.alt.endsWith(".wav", ignoreCase = true)
  Surface(
    onClick = {
      onSelect()
      if (matched != null) onPreviewAttachment(matched)
    },
    shape = themedCorners(14),
    color = MaterialTheme.colorScheme.surfaceContainerLow,
    modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
      horizontalArrangement = Arrangement.spacedBy(10.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Surface(shape = CircleShape, color = MaterialTheme.colorScheme.primaryContainer) {
        Box(Modifier.size(34.dp), contentAlignment = Alignment.Center) {
          ActionIcon(
            if (isAudio) R.drawable.action_microphone else R.drawable.action_link,
            size = 16.dp,
            color = MaterialTheme.colorScheme.primary,
          )
        }
      }
      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
          text = matched?.fileName ?: block.alt.ifBlank { block.text.ifBlank { "file" } },
          style = MaterialTheme.typography.bodyMedium,
          fontWeight = FontWeight.Medium,
          color = MaterialTheme.colorScheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        matched?.durationSeconds?.takeIf { it > 0 }?.let { seconds ->
          Text(
            text = "%02d:%02d".format(seconds / 60, seconds % 60),
            style = MaterialTheme.typography.labelSmall,
            fontFamily = FontFamily.Monospace,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
      if (editable) NoteBlockRemoveChip(onRemove)
    }
  }
}

@Composable
private fun NoteBlockRemoveChip(onClick: () -> Unit) {
  Surface(
    onClick = onClick,
    shape = CircleShape,
    color = MaterialTheme.colorScheme.surfaceContainerHigh,
    modifier = Modifier.size(28.dp),
  ) {
    Box(contentAlignment = Alignment.Center) {
      ActionIcon(R.drawable.action_close, size = 14.dp, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
  }
}

@Composable
private fun NoteInlineCompactInput(
  value: String,
  onValueChange: (String) -> Unit,
  placeholder: String,
  modifier: Modifier = Modifier,
) {
  Surface(
    shape = themedCorners(12),
    color = MaterialTheme.colorScheme.surface,
    modifier = modifier.height(36.dp),
  ) {
    BasicTextField(
      value = value,
      onValueChange = onValueChange,
      singleLine = true,
      textStyle = MaterialTheme.typography.bodySmall.copy(color = MaterialTheme.colorScheme.onSurface),
      cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
      modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp),
      decorationBox = { inner ->
        Box(Modifier.fillMaxWidth()) {
          if (value.isEmpty()) {
            Text(placeholder, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
          }
          inner()
        }
      },
    )
  }
}

@Composable
private fun NoteFloatingAccessoryCapsule(
  activeBlock: NoteDocBlock?,
  formatPanelOpen: Boolean,
  onToggleFormatPanel: () -> Unit,
  onToggleTodo: () -> Unit,
  onQuickPhoto: () -> Unit,
  onOpenInsert: () -> Unit,
  onDismiss: () -> Unit,
  onTableAction: (String) -> Unit,
) {
  Surface(
    shape = CircleShape,
    color = MaterialTheme.colorScheme.surfaceContainerHigh,
    modifier = Modifier
      .fillMaxWidth()
      .height(48.dp)
      .testTag("note-keyboard-accessory"),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 6.dp),
      horizontalArrangement = Arrangement.spacedBy(4.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      if (activeBlock?.kind == NoteBlockKind.TABLE) {
        Row(
          modifier = Modifier.weight(1f).horizontalScroll(rememberScrollState()),
          horizontalArrangement = Arrangement.spacedBy(4.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          NoteTableCapsuleAction(stringResource(R.string.notes_table_add_row), "note-table-add-row") {
            onTableAction("addRow")
          }
          NoteTableCapsuleAction(stringResource(R.string.notes_table_add_col), "note-table-add-col") {
            onTableAction("addCol")
          }
          NoteTableCapsuleAction(stringResource(R.string.notes_table_del_row), "note-table-del-row") {
            onTableAction("delRow")
          }
          NoteTableCapsuleAction(stringResource(R.string.notes_table_del_col), "note-table-del-col") {
            onTableAction("delCol")
          }
          NoteTableCapsuleAction(
            label = stringResource(R.string.notes_table_delete),
            tag = "note-table-delete",
            destructive = true,
          ) { onTableAction("delete") }
        }
      } else {
        // Slot 1: Aa Typography & Highlight drawer
        NoteCapsuleSlotButton(
          active = formatPanelOpen,
          modifier = Modifier.weight(1f).testTag("note-tool-format"),
          onClick = onToggleFormatPanel,
        ) {
          Text(
            text = "Aa",
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.SemiBold,
            color = if (formatPanelOpen) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
          )
        }

        // Slot 2: Checklist toggle
        val todoActive = activeBlock?.kind == NoteBlockKind.TODO
        NoteCapsuleSlotButton(
          active = todoActive,
          modifier = Modifier.weight(1f).testTag("note-tool-todo"),
          onClick = onToggleTodo,
        ) {
          ActionIcon(
            R.drawable.action_check_circle,
            size = 19.dp,
            color = if (todoActive) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
            contentDescription = stringResource(R.string.notes_checklist),
          )
        }

        // Slot 3: Direct Photo Insert
        NoteCapsuleSlotButton(
          active = false,
          modifier = Modifier.weight(1f).testTag("note-tool-photo"),
          onClick = onQuickPhoto,
        ) {
          ActionIcon(
            R.drawable.action_photo,
            size = 19.dp,
            color = MaterialTheme.colorScheme.onSurface,
            contentDescription = stringResource(R.string.assistant_action_photos),
          )
        }

        // Slot 4: Unified + Insert sheet
        NoteCapsuleSlotButton(
          active = false,
          modifier = Modifier.weight(1f).testTag("note-tool-insert"),
          onClick = onOpenInsert,
        ) {
          ActionIcon(
            R.drawable.action_add,
            size = 20.dp,
            color = MaterialTheme.colorScheme.onSurface,
            contentDescription = stringResource(R.string.notes_insert_title),
          )
        }
      }

      // Vertical separator before dismiss button
      Box(
        Modifier
          .width(1.dp)
          .height(22.dp)
          .background(MaterialTheme.colorScheme.outlineVariant)
      )

      // Slot 5: Dismiss keyboard / format drawer
      Surface(
        onClick = onDismiss,
        shape = CircleShape,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        modifier = Modifier.size(38.dp).testTag("note-tool-dismiss"),
      ) {
        Box(contentAlignment = Alignment.Center) {
          ActionIcon(
            R.drawable.action_chevron_down,
            size = 16.dp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            contentDescription = stringResource(R.string.notes_dismiss_keyboard),
          )
        }
      }
    }
  }
}

@Composable
private fun NoteCapsuleSlotButton(
  active: Boolean,
  modifier: Modifier = Modifier,
  onClick: () -> Unit,
  content: @Composable () -> Unit,
) {
  Surface(
    onClick = onClick,
    shape = CircleShape,
    color = if (active) MaterialTheme.colorScheme.primaryContainer else Color.Transparent,
    modifier = modifier.height(38.dp),
  ) {
    Box(contentAlignment = Alignment.Center) {
      content()
    }
  }
}

@Composable
private fun NoteTableCapsuleAction(
  label: String,
  tag: String,
  destructive: Boolean = false,
  onClick: () -> Unit,
) {
  Surface(
    onClick = onClick,
    shape = CircleShape,
    color = if (destructive) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.surfaceContainerLow,
    modifier = Modifier.height(34.dp).testTag(tag),
  ) {
    Box(Modifier.padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
      Text(
        text = label,
        style = MaterialTheme.typography.labelMedium,
        fontWeight = FontWeight.Medium,
        color = if (destructive) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
        maxLines = 1,
      )
    }
  }
}

@Composable
private fun NoteInlineFormatPanel(
  activeBlock: NoteDocBlock?,
  semanticColors: NoteSemanticColors,
  onSetStyle: (NoteBlockKind, Int) -> Unit,
  onInlineWrap: (String, String) -> Unit,
  onOpenLink: () -> Unit,
  onHighlight: (NoteHighlightTone?) -> Unit,
  onIndent: (Int) -> Unit,
) {
  Surface(
    shape = themedCorners(20),
    color = MaterialTheme.colorScheme.surfaceContainerLow,
    modifier = Modifier.fillMaxWidth().testTag("note-format-drawer"),
  ) {
    Column(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      // Row 1: Paragraph style capsules (H1, H2, H3, Body, Code)
      Row(
        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        NoteStylePill(
          label = stringResource(R.string.notes_style_h1),
          active = activeBlock?.kind == NoteBlockKind.HEADING && activeBlock.level == 1,
          tag = "notes-heading-1",
          onClick = { onSetStyle(NoteBlockKind.HEADING, 1) },
        )
        NoteStylePill(
          label = stringResource(R.string.notes_style_h2),
          active = activeBlock?.kind == NoteBlockKind.HEADING && activeBlock.level == 2,
          tag = "notes-heading-2",
          onClick = { onSetStyle(NoteBlockKind.HEADING, 2) },
        )
        NoteStylePill(
          label = stringResource(R.string.notes_style_h3),
          active = activeBlock?.kind == NoteBlockKind.HEADING && activeBlock.level == 3,
          tag = "notes-heading-3",
          onClick = { onSetStyle(NoteBlockKind.HEADING, 3) },
        )
        NoteStylePill(
          label = stringResource(R.string.notes_style_body),
          active = activeBlock?.kind == NoteBlockKind.PARAGRAPH,
          tag = "notes-style-body",
          onClick = { onSetStyle(NoteBlockKind.PARAGRAPH, 0) },
        )
        NoteStylePill(
          label = stringResource(R.string.notes_style_code),
          active = activeBlock?.kind == NoteBlockKind.CODE,
          tag = "notes-style-code",
          onClick = { onSetStyle(NoteBlockKind.CODE, 0) },
        )
      }

      // Row 2: Inline character formatting (B, I, S, Code, Link)
      Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        NoteFormatTile("B", bold = true, modifier = Modifier.weight(1f).testTag("notes-format-b")) {
          onInlineWrap("**", "**")
        }
        NoteFormatTile("I", italic = true, modifier = Modifier.weight(1f).testTag("notes-format-i")) {
          onInlineWrap("*", "*")
        }
        NoteFormatTile("S", strike = true, modifier = Modifier.weight(1f).testTag("notes-format-s")) {
          onInlineWrap("~~", "~~")
        }
        NoteFormatTile("</>", modifier = Modifier.weight(1f).testTag("notes-format-code")) {
          onInlineWrap("`", "`")
        }
        Surface(
          onClick = onOpenLink,
          shape = themedCorners(12),
          color = MaterialTheme.colorScheme.surface,
          modifier = Modifier.weight(1f).height(40.dp).testTag("notes-format-link"),
        ) {
          Box(contentAlignment = Alignment.Center) {
            ActionIcon(
              R.drawable.action_link,
              size = 17.dp,
              color = MaterialTheme.colorScheme.onSurface,
              contentDescription = stringResource(R.string.notes_insert_link),
            )
          }
        }
      }

      // Row 3: 5 Two-Tone Semantic Highlight swatches
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = stringResource(R.string.notes_highlight_label),
          style = MaterialTheme.typography.labelMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Surface(
          onClick = { onHighlight(null) },
          shape = CircleShape,
          color = MaterialTheme.colorScheme.surface,
          modifier = Modifier.height(30.dp).testTag("notes-highlight-clear"),
        ) {
          Box(Modifier.padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
            Text(
              text = stringResource(R.string.notes_highlight_none),
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }
        NoteHighlightTone.entries.forEach { tone ->
          Surface(
            onClick = { onHighlight(tone) },
            shape = CircleShape,
            color = semanticColors.highlightBg(tone.key),
            modifier = Modifier.size(30.dp).testTag("notes-highlight-${tone.key}"),
          ) {
            Box(contentAlignment = Alignment.Center) {
              Box(
                Modifier
                  .size(13.dp)
                  .background(semanticColors.highlightFg(tone.key), CircleShape)
              )
            }
          }
        }
      }

      // Row 4: Lists, Quote, Callout, Indent/Outdent
      Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        NoteFormatTile(
          label = "•",
          active = activeBlock?.kind == NoteBlockKind.BULLET,
          modifier = Modifier.weight(1f).testTag("notes-style-bullet"),
        ) { onSetStyle(NoteBlockKind.BULLET, 0) }
        NoteFormatTile(
          label = "1.",
          active = activeBlock?.kind == NoteBlockKind.NUMBERED,
          modifier = Modifier.weight(1f).testTag("notes-style-numbered"),
        ) { onSetStyle(NoteBlockKind.NUMBERED, 0) }
        NoteFormatTile(
          label = "❝",
          active = activeBlock?.kind == NoteBlockKind.QUOTE,
          modifier = Modifier.weight(1f).testTag("notes-style-quote"),
        ) { onSetStyle(NoteBlockKind.QUOTE, 0) }
        val calloutActive = activeBlock?.kind == NoteBlockKind.CALLOUT
        Surface(
          onClick = { onSetStyle(NoteBlockKind.CALLOUT, 0) },
          shape = themedCorners(12),
          color = if (calloutActive) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface,
          modifier = Modifier.weight(1f).height(40.dp).testTag("notes-style-callout"),
        ) {
          Box(contentAlignment = Alignment.Center) {
            ActionIcon(
              R.drawable.action_lightbulb,
              size = 17.dp,
              color = if (calloutActive) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
              contentDescription = stringResource(R.string.notes_insert_callout),
            )
          }
        }
        Surface(
          onClick = { onIndent(-1) },
          shape = themedCorners(12),
          color = MaterialTheme.colorScheme.surface,
          modifier = Modifier.weight(1f).height(40.dp).testTag("notes-indent-less"),
        ) {
          Box(contentAlignment = Alignment.Center) {
            ActionIcon(
              R.drawable.action_chevron_left,
              size = 15.dp,
              color = MaterialTheme.colorScheme.onSurface,
              contentDescription = stringResource(R.string.notes_indent_less),
            )
          }
        }
        Surface(
          onClick = { onIndent(1) },
          shape = themedCorners(12),
          color = MaterialTheme.colorScheme.surface,
          modifier = Modifier.weight(1f).height(40.dp).testTag("notes-indent-more"),
        ) {
          Box(contentAlignment = Alignment.Center) {
            ActionIcon(
              R.drawable.action_chevron_right,
              size = 15.dp,
              color = MaterialTheme.colorScheme.onSurface,
              contentDescription = stringResource(R.string.notes_indent_more),
            )
          }
        }
      }
    }
  }
}

@Composable
private fun NoteStylePill(
  label: String,
  active: Boolean,
  tag: String,
  onClick: () -> Unit,
) {
  Surface(
    onClick = onClick,
    shape = CircleShape,
    color = if (active) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface,
    modifier = Modifier.height(34.dp).testTag(tag),
  ) {
    Box(Modifier.padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
      Text(
        text = label,
        style = MaterialTheme.typography.labelMedium,
        fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
        color = if (active) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
        maxLines = 1,
      )
    }
  }
}

@Composable
private fun NoteFormatTile(
  label: String,
  bold: Boolean = false,
  italic: Boolean = false,
  strike: Boolean = false,
  active: Boolean = false,
  modifier: Modifier = Modifier,
  onClick: () -> Unit,
) {
  Surface(
    onClick = onClick,
    shape = themedCorners(12),
    color = if (active) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface,
    modifier = modifier.height(40.dp),
  ) {
    Box(contentAlignment = Alignment.Center) {
      Text(
        text = label,
        style = MaterialTheme.typography.titleSmall,
        fontWeight = if (bold) FontWeight.Bold else FontWeight.Medium,
        fontStyle = if (italic) FontStyle.Italic else FontStyle.Normal,
        textDecoration = if (strike) TextDecoration.LineThrough else TextDecoration.None,
        color = if (active) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
      )
    }
  }
}
