package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.theme.LocalNoteSemanticColors
import ai.xopc.mobile.theme.NoteSemanticColors
import ai.xopc.mobile.theme.themedCorners
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.contextmenu.builder.item
import androidx.compose.foundation.text.contextmenu.data.TextContextMenuItem
import androidx.compose.foundation.text.contextmenu.data.TextContextMenuKeys
import androidx.compose.foundation.text.contextmenu.data.TextContextMenuSession
import androidx.compose.foundation.text.contextmenu.modifier.appendTextContextMenuComponents
import androidx.compose.foundation.text.contextmenu.modifier.filterTextContextMenuComponents
import androidx.compose.foundation.text.contextmenu.provider.LocalTextContextMenuToolbarProvider
import androidx.compose.foundation.text.contextmenu.provider.TextContextMenuDataProvider
import androidx.compose.foundation.text.contextmenu.provider.TextContextMenuProvider
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.Clipboard
import androidx.compose.ui.platform.LocalClipboard
import androidx.compose.ui.platform.LocalTextToolbar
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.platform.TextToolbar
import androidx.compose.ui.platform.TextToolbarStatus
import androidx.compose.ui.platform.ViewConfiguration
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.FileProvider
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextIndent
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import java.util.IdentityHashMap
import org.commonmark.ext.gfm.strikethrough.Strikethrough
import org.commonmark.ext.gfm.strikethrough.StrikethroughExtension
import org.commonmark.ext.gfm.tables.TableBlock
import org.commonmark.ext.gfm.tables.TableCell
import org.commonmark.ext.gfm.tables.TableRow
import org.commonmark.ext.gfm.tables.TablesExtension
import org.commonmark.node.BlockQuote
import org.commonmark.node.BulletList
import org.commonmark.node.Code
import org.commonmark.node.Emphasis
import org.commonmark.node.FencedCodeBlock
import org.commonmark.node.HardLineBreak
import org.commonmark.node.Heading
import org.commonmark.node.HtmlBlock
import org.commonmark.node.HtmlInline
import org.commonmark.node.Image
import org.commonmark.node.IndentedCodeBlock
import org.commonmark.node.Link
import org.commonmark.node.ListItem
import org.commonmark.node.Node
import org.commonmark.node.OrderedList
import org.commonmark.node.Paragraph
import org.commonmark.node.SoftLineBreak
import org.commonmark.node.StrongEmphasis
import org.commonmark.node.Text as MarkdownTextNode
import org.commonmark.node.ThematicBreak
import org.commonmark.parser.Parser
import org.commonmark.parser.IncludeSourceSpans
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.withContext

private const val MARKDOWN_SYNC_PARSE_LIMIT = 16_384

private val markdownParser = Parser.builder().extensions(listOf(
  TablesExtension.create(), StrikethroughExtension.create()))
  .customBlockParserFactory(MathBlockParser.Factory())
  .includeSourceSpans(IncludeSourceSpans.BLOCKS_AND_INLINES).build()

internal val LocalMarkdownSelection = androidx.compose.runtime.compositionLocalOf { true }

private val LocalMarkdownSource = androidx.compose.runtime.compositionLocalOf { "" }
private val LocalStreamingMarkdown = androidx.compose.runtime.compositionLocalOf { false }
private val LocalMathEnabled = androidx.compose.runtime.compositionLocalOf { true }

internal data class MarkdownRenderBlock(val id: String, val node: Node, val fingerprint: String)

private data class ParsedMarkdown(val source: String, val blocks: List<MarkdownRenderBlock>)
private class RetainedBlocksHolder(var blocks: List<MarkdownRenderBlock> = emptyList())

internal fun sliceSourceSpans(raw: String, node: Node): String {
  if (raw.isEmpty()) return ""
  return node.sourceSpans.asSequence()
    .filter { it.inputIndex < raw.length }
    .joinToString("\n") { span ->
      val start = span.inputIndex.coerceIn(0, raw.length)
      val end = (span.inputIndex + span.length).coerceIn(start, raw.length)
      raw.substring(start, end)
    }
}

internal fun projectMarkdown(source: String, previous: List<MarkdownRenderBlock> = emptyList()): List<MarkdownRenderBlock> {
  val retained = previous.associateBy { it.id }
  val root = runCatching { markdownParser.parse(source) }.getOrElse {
    Paragraph().apply { appendChild(MarkdownTextNode(source)) }
  }
  val usedIds = HashSet<String>()
  return root.children().mapIndexed { index, node ->
    val baseId = node.sourceSpans.firstOrNull()?.inputIndex?.let { "source:$it" } ?: "unpositioned:$index"
    val id = if (usedIds.add(baseId)) baseId else {
      var suffix = 1
      var candidate = "$baseId#$suffix"
      while (!usedIds.add(candidate)) {
        suffix++
        candidate = "$baseId#$suffix"
      }
      candidate
    }
    val fingerprint = buildString { appendMarkdownFingerprint(node) }
    retained[id]?.takeIf { it.fingerprint == fingerprint } ?: MarkdownRenderBlock(id, node, fingerprint)
  }
}

private fun StringBuilder.appendMarkdownFingerprint(node: Node) {
  append(node.javaClass.name).append(':')
  append(when (node) {
    is MathSourceBlock -> node.source
    is MarkdownTextNode -> node.literal
    is Code -> node.literal
    is FencedCodeBlock -> node.info + ":" + node.literal + ":" + node.closingFenceLength
    is IndentedCodeBlock -> node.literal
    is HtmlBlock -> node.literal
    is HtmlInline -> node.literal
    is Heading -> node.level
    is OrderedList -> node.markerStartNumber
    is Link -> node.destination + ":" + node.title
    is Image -> node.destination + ":" + node.title
    is TableCell -> "${node.isHeader}:${node.alignment}"
    else -> ""
  }).append('\u0000')
  node.children().forEach { appendMarkdownFingerprint(it) }
  append('\u0001')
}

internal data class MarkdownImageItem(
  val destination: String,
  val alt: String,
)

private val LocalMarkdownImageRenderer = compositionLocalOf<(@Composable (String, String) -> Unit)?> { null }
private val LocalMarkdownImageGroupRenderer = compositionLocalOf<(@Composable (List<MarkdownImageItem>) -> Unit)?> { null }
private val LocalMarkdownTaskToggle = compositionLocalOf<((Int, Boolean) -> Unit)?> { null }
private val LocalMarkdownTaskIndices = compositionLocalOf<IdentityHashMap<Node, Int>> { IdentityHashMap() }

private fun collectTaskNodeIndices(blocks: List<MarkdownRenderBlock>): IdentityHashMap<Node, Int> {
  val map = IdentityHashMap<Node, Int>()
  var nextIndex = 0
  fun visit(node: Node, insideBulletList: Boolean) {
    when (node) {
      is FencedCodeBlock, is IndentedCodeBlock -> return
      is BulletList -> node.children().forEach { visit(it, true) }
      is OrderedList -> node.children().forEach { visit(it, false) }
      is ListItem -> {
        node.children().forEachIndexed { childIndex, child ->
          if (childIndex == 0 && insideBulletList && child is Paragraph) {
            val firstText = (child.firstChild as? MarkdownTextNode)?.literal
            val taskMarker = firstText?.take(4)?.takeIf {
              it == "[ ] " || it.equals("[x] ", ignoreCase = true)
            }
            if (taskMarker != null) {
              map[child] = nextIndex++
            }
          }
          if (child is BulletList || child is OrderedList || child is BlockQuote) {
            visit(child, child is BulletList)
          }
        }
      }
      else -> node.children().forEach { visit(it, false) }
    }
  }
  blocks.forEach { visit(it.node, false) }
  return map
}

private fun isMarkdownBlockHiddenByCollapse(
  blocks: List<MarkdownRenderBlock>,
  index: Int,
  collapsedIndices: Set<Int>,
): Boolean {
  if (collapsedIndices.isEmpty()) return false
  var activeCollapseLevel = 0
  for (i in 0 until index.coerceAtMost(blocks.size)) {
    val heading = blocks[i].node as? Heading ?: continue
    if (activeCollapseLevel > 0 && heading.level <= activeCollapseLevel) {
      activeCollapseLevel = 0
    }
    if (activeCollapseLevel == 0 && i in collapsedIndices) {
      activeCollapseLevel = heading.level
    }
  }
  if (activeCollapseLevel == 0) return false
  val targetHeading = blocks[index].node as? Heading
  if (targetHeading != null && targetHeading.level <= activeCollapseLevel) return false
  return true
}

internal fun calloutIconRes(calloutKind: String): Int = when (calloutKind.uppercase()) {
  "TIP" -> R.drawable.action_lightbulb
  "IMPORTANT" -> R.drawable.action_bolt
  "WARNING" -> R.drawable.action_bolt
  "CAUTION" -> R.drawable.action_bolt
  else -> R.drawable.action_lightbulb
}

internal fun redundantMarkdownImageLink(node: Node, next: Node): Boolean {
  if (node !is Paragraph || next !is Paragraph) return false
  val link = node.firstChild as? Link ?: return false
  val image = next.firstChild as? Image ?: return false
  if (link.next != null || image.next != null) return false
  val label = buildString { link.children().forEach { if (it is MarkdownTextNode) append(it.literal) } }
  if (!Regex("^(查看(?:高清|原|大)?图片|查看大图|查看原图|view(?: (?:full[- ]size|original|hd))? image)$", RegexOption.IGNORE_CASE).matches(label)) return false
  fun identity(value: String) = messageLinkTarget(value)?.let { "${it.kind}:${it.id}" } ?: value
  return identity(link.destination) == identity(image.destination)
}

internal data class MarkdownNoteReadingEntry(val id: String, val text: String, val headingLevel: Int)
internal data class MarkdownNoteReadingTarget(val id: String, val request: Int)

internal class MarkdownNoteReadingState {
  var entries by mutableStateOf<List<MarkdownNoteReadingEntry>>(emptyList())
  var target by mutableStateOf<MarkdownNoteReadingTarget?>(null)
    private set

  fun jumpTo(id: String) {
    target = MarkdownNoteReadingTarget(id, (target?.request ?: 0) + 1)
  }
}

internal fun extractMarkdownImageOnlyParagraph(node: Node): List<MarkdownImageItem>? {
  if (node !is Paragraph) return null
  val images = mutableListOf<MarkdownImageItem>()
  var child = node.firstChild
  while (child != null) {
    when (child) {
      is Image -> {
        val destination = child.destination.orEmpty().trim()
        if (destination.isEmpty()) return null
        val alt = buildString { child.children().forEach { if (it is MarkdownTextNode) append(it.literal) } }
        images += MarkdownImageItem(destination = destination, alt = alt)
      }
      is Link -> {
        var foundImg = false
        var inner = child.firstChild
        while (inner != null) {
          when (inner) {
            is Image -> {
              val destination = inner.destination.orEmpty().trim()
              if (destination.isEmpty()) return null
              val alt = buildString { inner.children().forEach { if (it is MarkdownTextNode) append(it.literal) } }
              images += MarkdownImageItem(destination = destination, alt = alt)
              foundImg = true
            }
            is MarkdownTextNode -> if (inner.literal.isNotBlank()) return null
            is SoftLineBreak, is HardLineBreak -> Unit
            else -> return null
          }
          inner = inner.next
        }
        if (!foundImg) return null
      }
      is MarkdownTextNode -> if (child.literal.isNotBlank()) return null
      is SoftLineBreak, is HardLineBreak -> Unit
      else -> return null
    }
    child = child.next
  }
  return images.takeIf { it.isNotEmpty() }
}

/** Shared native Markdown renderer for messages, previews, and document content. */
@Composable
internal fun MarkdownContent(
  markdown: String,
  modifier: Modifier = Modifier,
  maxLines: Int? = null,
  onOpenLink: ((String) -> Unit)? = null,
  onCopyCode: ((String) -> Unit)? = null,
  streaming: Boolean = false,
  selectable: Boolean = true,
  renderImage: (@Composable (String, String) -> Unit)? = null,
  renderImageGroup: (@Composable (List<MarkdownImageItem>) -> Unit)? = null,
  noteReader: MarkdownNoteReadingState? = null,
  onToggleTask: ((Int, Boolean) -> Unit)? = null,
  collapsibleHeadings: Boolean = false,
  onBlockTap: ((Int) -> Unit)? = null,
  onSelectionActiveChange: ((Boolean) -> Unit)? = null,
  onInlineAskInSideChat: ((String) -> Unit)? = null,
  onInlineReply: (() -> Unit)? = null,
  onInlineMoreActions: (() -> Unit)? = null,
  onRecordingTimestampClick: ((RecordingTimestampRef) -> Unit)? = null,
) {
  CompositionLocalProvider(
    LocalMarkdownSelection provides (selectable && onBlockTap == null),
    LocalMarkdownSelectionCallbacks provides MarkdownInlineSelectionCallbacks(
      onSelectionActiveChange = onSelectionActiveChange,
      onAskInSideChat = onInlineAskInSideChat,
      onReply = onInlineReply,
      onMoreActions = onInlineMoreActions,
    ),
    LocalMarkdownImageRenderer provides renderImage,
    LocalMarkdownImageGroupRenderer provides renderImageGroup,
    LocalMarkdownTaskToggle provides onToggleTask,
    LocalMarkdownRecordingTimestampClick provides onRecordingTimestampClick,
  ) {
    MarkdownDocument(
      markdown = markdown,
      modifier = modifier,
      maxLines = maxLines,
      onOpenLink = onOpenLink,
      onCopyCode = onCopyCode,
      streaming = streaming,
      noteReader = noteReader,
      collapsibleHeadings = collapsibleHeadings,
      onBlockTap = onBlockTap,
    )
  }
}

private data class MarkdownInlineSelectionCallbacks(
  val onSelectionActiveChange: ((Boolean) -> Unit)? = null,
  val onAskInSideChat: ((String) -> Unit)? = null,
  val onReply: (() -> Unit)? = null,
  val onMoreActions: (() -> Unit)? = null,
)

private val LocalMarkdownSelectionCallbacks = compositionLocalOf { MarkdownInlineSelectionCallbacks() }
private val LocalMarkdownRecordingTimestampClick = compositionLocalOf<((RecordingTimestampRef) -> Unit)?> { null }

internal class ScrollFriendlySelectionViewConfiguration(
  private val delegate: ViewConfiguration,
) : ViewConfiguration by delegate {
  // Disables SelectionContainer's double-tap-and-drag (touchSelectionSubsequentPress) path,
  // which otherwise consumes vertical drag deltas on PointerEventPass.Main before a parent
  // LazyColumn can scroll whenever two touches land within doubleTapTimeoutMillis (e.g.
  // tapping to stop a fling and immediately swiping, or rapid consecutive scroll swipes).
  // Long-press text selection and handle dragging still use longPressTimeoutMillis unchanged.
  override val doubleTapTimeoutMillis: Long = 0L
}

/**
 * Reference-counted active-session tracker for text selection context menus.
 * Handles overlapping coroutine cancellations (e.g., dragging a selection handle) without
 * spuriously flickering the active state to false while another toolbar session is open.
 */
internal class ChatSelectionMenuLifecycleTracker {
  private var activeSessions: Int = 0

  val isActive: Boolean
    get() = activeSessions > 0

  fun onSessionStart(): Boolean {
    activeSessions += 1
    return activeSessions == 1
  }

  fun onSessionEnd(): Boolean {
    if (activeSessions <= 0) return false
    activeSessions -= 1
    return activeSessions == 0
  }

  fun reset(): Boolean {
    val wasActive = activeSessions > 0
    activeSessions = 0
    return wasActive
  }
}

/**
 * Tracks active native Android floating [android.view.ActionMode] sessions and the most recent
 * [ChatTextSelection] owner that built context menu components.
 *
 * Needed because Compose Foundation 1.10+ defaults `LocalTextContextMenuToolbarProvider` to `null`
 * and installs its internal `AndroidTextContextMenuToolbarProvider` inside `SelectionContainer`.
 */
internal object XopcActionModeTracker {
  private val activeModes = java.util.Collections.newSetFromMap(java.util.IdentityHashMap<Any, Boolean>())
  private var actionModeActive by mutableStateOf(false)
  private var activeOwnerToken by mutableStateOf<Any?>(null)

  fun markMenuOwner(ownerToken: Any) {
    activeOwnerToken = ownerToken
  }

  fun onStarted(mode: Any?) {
    if (mode != null) activeModes.add(mode)
    actionModeActive = activeModes.isNotEmpty()
  }

  fun onFinished(mode: Any?) {
    if (mode != null) activeModes.remove(mode)
    actionModeActive = activeModes.isNotEmpty()
    if (!actionModeActive) {
      activeOwnerToken = null
    }
  }

  fun clearOwner(ownerToken: Any) {
    if (activeOwnerToken === ownerToken) {
      activeOwnerToken = null
    }
  }

  fun isOwnerActive(ownerToken: Any): Boolean = actionModeActive && activeOwnerToken === ownerToken

  fun resetForTest() {
    activeModes.clear()
    actionModeActive = false
    activeOwnerToken = null
  }
}

@Composable
internal fun ChatTextSelection(enabled: Boolean, content: @Composable () -> Unit) {
  if (!enabled) {
    content()
    return
  }
  val context = LocalContext.current
  val callbacks = LocalMarkdownSelectionCallbacks.current
  val latestCallbacks by rememberUpdatedState(callbacks)
  val baseToolbar = LocalTextToolbar.current
  val baseToolbarProvider = LocalTextContextMenuToolbarProvider.current
  val baseClipboard = LocalClipboard.current
  val baseViewConfiguration = LocalViewConfiguration.current
  val scrollFriendlyViewConfiguration = remember(baseViewConfiguration) {
    ScrollFriendlySelectionViewConfiguration(baseViewConfiguration)
  }
  val sideChatLabel = stringResource(R.string.side_chat_ask_action)
  val replyLabel = stringResource(R.string.assistant_reply)
  val moreLabel = stringResource(R.string.assistant_message_more)
  val ownerToken = remember { Any() }
  val menuLifecycle = remember { ChatSelectionMenuLifecycleTracker() }
  var providerMenuActive by remember { mutableStateOf(false) }
  var legacyToolbarActive by remember { mutableStateOf(false) }
  var latestCopyAction by remember { mutableStateOf<(() -> Unit)?>(null) }
  var latestContextMenuCopyItem by remember { mutableStateOf<TextContextMenuItem?>(null) }
  var pendingSideChatHandler by remember { mutableStateOf<((String) -> Unit)?>(null) }
  val hasToolbarHooks = callbacks.onSelectionActiveChange != null || callbacks.onAskInSideChat != null
  val hasContextMenuActions = callbacks.onAskInSideChat != null || callbacks.onReply != null || callbacks.onMoreActions != null
  val effectiveSelectionActive = providerMenuActive ||
    legacyToolbarActive ||
    (hasToolbarHooks && XopcActionModeTracker.isOwnerActive(ownerToken))
  var lastReportedSelectionActive by remember { mutableStateOf(false) }

  LaunchedEffect(effectiveSelectionActive, hasToolbarHooks) {
    val target = hasToolbarHooks && effectiveSelectionActive
    if (target != lastReportedSelectionActive) {
      lastReportedSelectionActive = target
      latestCallbacks.onSelectionActiveChange?.invoke(target)
    }
  }

  val wrappedClipboard = remember(baseClipboard, callbacks.onAskInSideChat != null) {
    if (callbacks.onAskInSideChat == null) {
      baseClipboard
    } else {
      object : Clipboard {
        override suspend fun getClipEntry(): ClipEntry? = baseClipboard.getClipEntry()

        override suspend fun setClipEntry(clipEntry: ClipEntry?) {
          val sideChatHandler = pendingSideChatHandler
          if (sideChatHandler != null) {
            pendingSideChatHandler = null
            val snippet = clipEntry?.clipData?.takeIf { it.itemCount > 0 }
              ?.getItemAt(0)?.coerceToText(context)?.toString()?.trim().orEmpty()
            if (snippet.isNotEmpty()) {
              sideChatHandler(snippet)
            }
            return
          }
          baseClipboard.setClipEntry(clipEntry)
        }

        @Suppress("OVERRIDE_DEPRECATION", "DEPRECATION")
        override val nativeClipboard: ClipboardManager
          get() = baseClipboard.nativeClipboard
      }
    }
  }

  val wrappedToolbarProvider = remember(baseToolbarProvider, hasToolbarHooks) {
    if (baseToolbarProvider == null || !hasToolbarHooks) {
      baseToolbarProvider
    } else {
      object : TextContextMenuProvider {
        override suspend fun showTextContextMenu(dataProvider: TextContextMenuDataProvider) {
          if (menuLifecycle.onSessionStart()) {
            providerMenuActive = true
          }
          try {
            baseToolbarProvider.showTextContextMenu(dataProvider)
          } finally {
            if (menuLifecycle.onSessionEnd()) {
              providerMenuActive = false
            }
          }
        }
      }
    }
  }

  val wrappedToolbar = remember(baseToolbar, hasToolbarHooks) {
    if (!hasToolbarHooks) {
      baseToolbar
    } else {
      object : TextToolbar {
        override val status: TextToolbarStatus
          get() = baseToolbar.status

        override fun showMenu(
          rect: Rect,
          onCopyRequested: (() -> Unit)?,
          onPasteRequested: (() -> Unit)?,
          onCutRequested: (() -> Unit)?,
          onSelectAllRequested: (() -> Unit)?,
        ) {
          latestCopyAction = onCopyRequested
          legacyToolbarActive = true
          baseToolbar.showMenu(
            rect,
            onCopyRequested,
            onPasteRequested,
            onCutRequested,
            onSelectAllRequested,
          )
        }

        override fun hide() {
          latestCopyAction = null
          legacyToolbarActive = false
          baseToolbar.hide()
        }
      }
    }
  }

  androidx.compose.runtime.DisposableEffect(ownerToken, hasToolbarHooks) {
    onDispose {
      latestCopyAction = null
      latestContextMenuCopyItem = null
      pendingSideChatHandler = null
      XopcActionModeTracker.clearOwner(ownerToken)
      menuLifecycle.reset()
      providerMenuActive = false
      legacyToolbarActive = false
      if (lastReportedSelectionActive) {
        lastReportedSelectionActive = false
        latestCallbacks.onSelectionActiveChange?.invoke(false)
      }
    }
  }

  CompositionLocalProvider(
    LocalTextToolbar provides wrappedToolbar,
    LocalTextContextMenuToolbarProvider provides wrappedToolbarProvider,
    LocalClipboard provides wrappedClipboard,
    LocalViewConfiguration provides scrollFriendlyViewConfiguration,
  ) {
    val selectionModifier = Modifier
      .claimSidebarRightSwipe(effectiveSelectionActive)
      .then(
        if (hasToolbarHooks) {
          Modifier.filterTextContextMenuComponents { component ->
            XopcActionModeTracker.markMenuOwner(ownerToken)
            if (component is TextContextMenuItem && component.key == TextContextMenuKeys.CopyKey) {
              latestContextMenuCopyItem = component
            }
            true
          }
        } else {
          Modifier
        },
      )
      .then(
        if (hasContextMenuActions) {
          Modifier.appendTextContextMenuComponents {
            latestCallbacks.onAskInSideChat?.let { askSideChat ->
              item("xopc-inline-side-chat", sideChatLabel, R.drawable.chat_dock_conversations) {
                val copyItem = latestContextMenuCopyItem
                if (copyItem != null) {
                  pendingSideChatHandler = askSideChat
                  copyItem.onClick.invoke(object : TextContextMenuSession {
                    override fun close() = Unit
                  })
                } else {
                  val legacyCopy = latestCopyAction
                  if (legacyCopy != null) {
                    legacyCopy()
                    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                    val snippet = clipboard?.primaryClip?.takeIf { it.itemCount > 0 }
                      ?.getItemAt(0)?.coerceToText(context)?.toString()?.trim().orEmpty()
                    if (snippet.isNotEmpty()) {
                      askSideChat(snippet)
                    }
                  }
                }
                close()
              }
            }
            latestCallbacks.onReply?.let { reply ->
              item("xopc-inline-reply", replyLabel, R.drawable.message_reply) {
                reply()
                close()
              }
            }
            latestCallbacks.onMoreActions?.let { more ->
              item("xopc-inline-more", moreLabel, R.drawable.action_more_horizontal) {
                more()
                close()
              }
            }
          }
        } else {
          Modifier
        },
      )
    SelectionContainer(modifier = selectionModifier, content = content)
  }
}

@Composable
private fun MarkdownSelection(content: @Composable () -> Unit) {
  ChatTextSelection(LocalMarkdownSelection.current, content)
}

@Composable
private fun MarkdownDocument(
  markdown: String,
  modifier: Modifier,
  maxLines: Int?,
  onOpenLink: ((String) -> Unit)?,
  onCopyCode: ((String) -> Unit)?,
  streaming: Boolean,
  noteReader: MarkdownNoteReadingState?,
  collapsibleHeadings: Boolean,
  onBlockTap: ((Int) -> Unit)?,
) {
  val retainedRef = remember { RetainedBlocksHolder() }
  val syncParsed = remember(markdown) {
    if (markdown.length <= MARKDOWN_SYNC_PARSE_LIMIT) {
      val projected = projectMarkdown(markdown, retainedRef.blocks)
      retainedRef.blocks = projected
      ParsedMarkdown(markdown, projected)
    } else {
      null
    }
  }
  var asyncParsed by remember { mutableStateOf<ParsedMarkdown?>(null) }
  val latestMarkdown by rememberUpdatedState(markdown)
  LaunchedEffect(markdown.length > MARKDOWN_SYNC_PARSE_LIMIT) {
    if (latestMarkdown.length <= MARKDOWN_SYNC_PARSE_LIMIT) {
      asyncParsed = null
      return@LaunchedEffect
    }
    // Single-flight conflated loop prevents cancellation starvation on large streaming docs.
    snapshotFlow { latestMarkdown }.conflate().collect { source ->
      if (source.length > MARKDOWN_SYNC_PARSE_LIMIT) {
        val previous = asyncParsed?.blocks ?: retainedRef.blocks
        val projected = withContext(Dispatchers.Default) { projectMarkdown(source, previous) }
        retainedRef.blocks = projected
        asyncParsed = ParsedMarkdown(source, projected)
      } else {
        asyncParsed = null
      }
    }
  }
  val parsed = syncParsed ?: asyncParsed
  if (parsed == null) {
    if (markdown.isNotBlank()) {
      MarkdownSelection {
        Text(
          text = markdown.take(4096),
          modifier = modifier.testTag("markdown-content"),
          style = MaterialTheme.typography.bodyLarge.copy(lineHeight = 26.sp),
          maxLines = maxLines ?: Int.MAX_VALUE,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
    return
  }
  val document = parsed.blocks
  val documentSource = parsed.source
  LaunchedEffect(noteReader, parsed) {
    if (noteReader != null) noteReader.entries = withContext(Dispatchers.Default) {
      document.mapNotNull { block ->
        val spans = block.node.sourceSpans
        if (spans.isEmpty()) return@mapNotNull null
        val start = spans.first().inputIndex.coerceIn(0, documentSource.length)
        val end = (spans.last().inputIndex + spans.last().length).coerceIn(start, documentSource.length)
        val level = (block.node as? Heading)?.level ?: 0
        val text = documentSource.substring(start, end).trim().let { if (level == 0) it else it.trimStart('#').trim() }
        MarkdownNoteReadingEntry(block.id, text, level)
      }
    }
  }
  val linkColor = MaterialTheme.colorScheme.primary
  val semanticColors = LocalNoteSemanticColors.current
  val mathEnabled = remember(documentSource) { MathMarkdownSyntax.candidateCount(documentSource) <= 256 }
  val taskIndices = remember(document) { collectTaskNodeIndices(document) }
  var collapsedHeadings by remember { mutableStateOf<Set<Int>>(emptySet()) }
  if (maxLines != null) {
    val preview = remember(document, linkColor, onOpenLink, semanticColors) {
      buildAnnotatedString { document.forEach { appendPreview(it.node, linkColor, onOpenLink, semanticColors = semanticColors) } }
    }
    MarkdownSelection {
      Text(preview, modifier = modifier,
        style = MaterialTheme.typography.bodyLarge, maxLines = maxLines,
        overflow = TextOverflow.Ellipsis)
    }
  } else {
    ChatTextSelection(LocalMarkdownSelection.current) {
      CompositionLocalProvider(LocalMarkdownSelection provides false) {
    Column(modifier = modifier.testTag("markdown-content"),
      verticalArrangement = Arrangement.spacedBy(12.dp)) {
      val imageRenderer = LocalMarkdownImageRenderer.current
      val imageGroupRenderer = LocalMarkdownImageGroupRenderer.current
      val visible = if (imageRenderer == null && imageGroupRenderer == null) document else document.filterIndexed { index, block ->
        index + 1 >= document.size || !redundantMarkdownImageLink(block.node, document[index + 1].node)
      }
      var visibleIndex = 0
      while (visibleIndex < visible.size) {
        val block = visible[visibleIndex]
        if (collapsibleHeadings && isMarkdownBlockHiddenByCollapse(visible, visibleIndex, collapsedHeadings)) {
          visibleIndex += 1
          continue
        }
        val initialImages = if (imageGroupRenderer != null && noteReader == null && onBlockTap == null) {
          extractMarkdownImageOnlyParagraph(block.node)
        } else {
          null
        }
        if (initialImages != null) {
          val collected = initialImages.toMutableList()
          var nextIndex = visibleIndex + 1
          while (nextIndex < visible.size) {
            if (collapsibleHeadings && isMarkdownBlockHiddenByCollapse(visible, nextIndex, collapsedHeadings)) break
            val nextImages = extractMarkdownImageOnlyParagraph(visible[nextIndex].node) ?: break
            collected.addAll(nextImages)
            nextIndex += 1
          }
          if (collected.size > 1 && imageGroupRenderer != null) {
            key("image-group-${block.id}") {
              Box(Modifier.fillMaxWidth()) {
                imageGroupRenderer(collected)
              }
            }
            visibleIndex = nextIndex
            continue
          }
        }
        key(block.id) {
          CompositionLocalProvider(
            LocalMarkdownSource provides documentSource,
            LocalMathEnabled provides mathEnabled,
            LocalMarkdownTaskIndices provides taskIndices,
            LocalStreamingMarkdown provides (streaming && block.id == document.lastOrNull()?.id && block.node !is TableBlock),
          ) {
            val tapModifier = if (onBlockTap != null) {
              Modifier.clickable { onBlockTap(visibleIndex) }
            } else Modifier
            val heading = block.node as? Heading
            val headingCollapsed = visibleIndex in collapsedHeadings
            val currentVisibleIndex = visibleIndex
            val onToggleCollapse: (() -> Unit)? = if (collapsibleHeadings && heading != null) {
              {
                collapsedHeadings = if (headingCollapsed) {
                  collapsedHeadings - currentVisibleIndex
                } else {
                  collapsedHeadings + currentVisibleIndex
                }
              }
            } else null
            if (noteReader == null) {
              Box(Modifier.fillMaxWidth().then(tapModifier)) {
                MarkdownBlock(
                  node = block.node,
                  linkColor = linkColor,
                  semanticColors = semanticColors,
                  onOpenLink = onOpenLink,
                  onCopyCode = onCopyCode,
                  isFirstBlock = currentVisibleIndex == 0,
                  headingCollapsed = headingCollapsed,
                  onToggleHeadingCollapse = onToggleCollapse,
                  headingToggleTag = if (onToggleCollapse != null) "markdown-heading-toggle-$currentVisibleIndex" else null,
                  streamingTable = streaming && block.id == document.lastOrNull()?.id,
                )
              }
            } else {
              val requester = remember { BringIntoViewRequester() }
              val target = noteReader.target?.takeIf { it.id == block.id }
              LaunchedEffect(target) {
                if (target != null) requester.bringIntoView()
              }
              Box(Modifier.fillMaxWidth().bringIntoViewRequester(requester)
                .background(if (target != null) MaterialTheme.colorScheme.primaryContainer else Color.Transparent,
                  RoundedCornerShape(6.dp))
                .then(tapModifier)) {
                MarkdownBlock(
                  node = block.node,
                  linkColor = linkColor,
                  semanticColors = semanticColors,
                  onOpenLink = onOpenLink,
                  onCopyCode = onCopyCode,
                  isFirstBlock = currentVisibleIndex == 0,
                  headingCollapsed = headingCollapsed,
                  onToggleHeadingCollapse = onToggleCollapse,
                  headingToggleTag = if (onToggleCollapse != null) "markdown-heading-toggle-$currentVisibleIndex" else null,
                  streamingTable = streaming && block.id == document.lastOrNull()?.id,
                )
              }
            }
          }
        }
        visibleIndex += 1
      }
    }
      }
    }
  }
}

@Composable
private fun MarkdownBlock(
  node: Node,
  linkColor: Color,
  semanticColors: NoteSemanticColors,
  onOpenLink: ((String) -> Unit)?,
  onCopyCode: ((String) -> Unit)?,
  isFirstBlock: Boolean = false,
  headingCollapsed: Boolean = false,
  onToggleHeadingCollapse: (() -> Unit)? = null,
  headingToggleTag: String? = null,
  streamingTable: Boolean = false,
) {
  when (node) {
    is MathSourceBlock -> MathMarkdownView(node.source, LocalStreamingMarkdown.current, display = true, enabled = LocalMathEnabled.current, onCopy = onCopyCode)
    is Paragraph -> MarkdownParagraph(node, linkColor, semanticColors, onOpenLink)
    is Heading -> {
      val headingStyle = when (node.level) {
        1 -> MaterialTheme.typography.bodyLarge.copy(fontSize = 22.sp, lineHeight = 30.sp)
        2 -> MaterialTheme.typography.bodyLarge.copy(fontSize = 19.sp, lineHeight = 27.sp)
        3 -> MaterialTheme.typography.bodyLarge.copy(fontSize = 17.sp, lineHeight = 25.sp)
        else -> MaterialTheme.typography.bodyLarge.copy(lineHeight = 25.sp)
      }
      val topPadding = if (isFirstBlock) 0.dp else if (node.level <= 2) 6.dp else 2.dp
      if (onToggleHeadingCollapse != null) {
        Row(
          modifier = Modifier.fillMaxWidth().padding(top = topPadding),
          horizontalArrangement = Arrangement.spacedBy(4.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Box(
            modifier = Modifier
              .size(28.dp)
              .clip(CircleShape)
              .then(if (headingToggleTag != null) Modifier.testTag(headingToggleTag) else Modifier)
              .clickable(onClick = onToggleHeadingCollapse),
            contentAlignment = Alignment.Center,
          ) {
            ActionIcon(
              R.drawable.action_chevron_down,
              size = 14.dp,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.rotate(if (headingCollapsed) -90f else 0f),
            )
          }
          MarkdownInlineText(
            node = node,
            linkColor = linkColor,
            semanticColors = semanticColors,
            onOpenLink = onOpenLink,
            modifier = Modifier.weight(1f).testTag("markdown-heading"),
            style = headingStyle,
            bold = true,
          )
        }
      } else {
        MarkdownInlineText(
          node = node,
          linkColor = linkColor,
          semanticColors = semanticColors,
          onOpenLink = onOpenLink,
          modifier = Modifier.fillMaxWidth().padding(top = topPadding).testTag("markdown-heading"),
          style = headingStyle,
          bold = true,
        )
      }
    }
    is FencedCodeBlock -> if (node.info.trim() == "chart") {
      ChartMarkdownView(node.literal, closed = node.hasClosedChartFence(), onCopy = onCopyCode)
    } else if (node.info.trim() == "math") {
      val raw = LocalMarkdownSource.current
      val text = sliceSourceSpans(raw, node).ifBlank { node.literal }
      MathMarkdownView(text, LocalStreamingMarkdown.current, display = true, enabled = LocalMathEnabled.current, onCopy = onCopyCode)
    } else MarkdownCodeBlock(node.literal, node.info, onCopyCode)
    is IndentedCodeBlock -> MarkdownCodeBlock(node.literal, "", onCopyCode)
    is BulletList, is OrderedList -> MarkdownList(node, linkColor, semanticColors, onOpenLink, onCopyCode)
    is BlockQuote -> MarkdownBlockQuoteOrCallout(node, linkColor, semanticColors, onOpenLink, onCopyCode)
    is TableBlock -> MarkdownTable(node, linkColor, semanticColors, onOpenLink, streaming = streamingTable)
    is ThematicBreak -> HorizontalDivider(
      modifier = Modifier.padding(vertical = 4.dp),
      thickness = 0.5.dp,
      color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f),
    )
    is HtmlBlock -> MarkdownSelection { Text(node.literal) }
    else -> Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
      node.children().forEach { MarkdownBlock(it, linkColor, semanticColors, onOpenLink, onCopyCode) }
    }
  }
}

@Composable
private fun MarkdownBlockQuoteOrCallout(
  node: BlockQuote,
  linkColor: Color,
  semanticColors: NoteSemanticColors,
  onOpenLink: ((String) -> Unit)?,
  onCopyCode: ((String) -> Unit)?,
) {
  val children = node.children()
  val firstParagraph = children.firstOrNull() as? Paragraph
  val firstText = (firstParagraph?.firstChild as? MarkdownTextNode)?.literal
  val callout = firstText?.let { parseCalloutDirective(it) }
  if (callout != null) {
    val (kind, remainderOnFirstLine) = callout
    val accent = semanticColors.calloutAccent(kind)
    val fill = semanticColors.calloutFill(kind)
    val codeBackground = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.07f)
    Surface(
      shape = themedCorners(12),
      color = fill,
      modifier = Modifier.fillMaxWidth().testTag("markdown-callout"),
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .drawBehind {
            val barWidth = 3.dp.toPx()
            val inset = 10.dp.toPx()
            val barHeight = (size.height - inset * 2).coerceAtLeast(0f)
            val radius = 1.5.dp.toPx()
            drawRoundRect(
              color = accent,
              topLeft = Offset(10.dp.toPx(), inset),
              size = Size(barWidth, barHeight),
              cornerRadius = CornerRadius(radius, radius),
            )
          }
          .padding(start = 22.dp, end = 12.dp, top = 10.dp, bottom = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.Top,
      ) {
        ActionIcon(
          calloutIconRes(kind),
          size = 16.dp,
          color = accent,
          modifier = Modifier.padding(top = 4.dp),
        )
        Column(
          modifier = Modifier.weight(1f),
          verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          val onTimestampClick = LocalMarkdownRecordingTimestampClick.current
          val firstInline = remember(firstParagraph, linkColor, codeBackground, semanticColors, onOpenLink, remainderOnFirstLine, onTimestampClick) {
            buildAnnotatedString {
              var skipLeadingBreak = remainderOnFirstLine.isEmpty()
              firstParagraph.children().forEachIndexed { idx, child ->
                if (idx == 0) {
                  if (remainderOnFirstLine.isNotEmpty()) {
                    appendTextWithHighlights(remainderOnFirstLine, semanticColors, linkColor, onTimestampClick)
                  }
                } else if (skipLeadingBreak && (child is SoftLineBreak || child is HardLineBreak)) {
                  skipLeadingBreak = false
                } else {
                  skipLeadingBreak = false
                  appendInline(child, linkColor, codeBackground, semanticColors, onOpenLink, onTimestampClick = onTimestampClick)
                }
              }
            }
          }
          if (firstInline.text.isNotBlank()) {
            MarkdownSelection {
              StreamingMarkdownText(
                firstInline,
                LocalStreamingMarkdown.current,
                Modifier.fillMaxWidth(),
                MaterialTheme.typography.bodyLarge.copy(lineHeight = 26.sp),
                null,
              )
            }
          }
          children.drop(1).forEach { child ->
            MarkdownBlock(child, linkColor, semanticColors, onOpenLink, onCopyCode)
          }
        }
      }
    }
    return
  }
  val quoteBarColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.45f)
  Column(
    modifier = Modifier
      .fillMaxWidth()
      .drawBehind {
        val barWidth = 3.dp.toPx()
        val radius = 1.5.dp.toPx()
        drawRoundRect(
          color = quoteBarColor,
          topLeft = Offset.Zero,
          size = Size(barWidth, size.height),
          cornerRadius = CornerRadius(radius, radius),
        )
      }
      .padding(start = 13.dp, top = 2.dp, bottom = 2.dp)
      .testTag("markdown-quote"),
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    CompositionLocalProvider(LocalContentColor provides MaterialTheme.colorScheme.onSurfaceVariant) {
      children.forEach { MarkdownBlock(it, linkColor, semanticColors, onOpenLink, onCopyCode) }
    }
  }
}

@Composable
private fun MarkdownParagraph(
  node: Paragraph,
  linkColor: Color,
  semanticColors: NoteSemanticColors,
  onOpenLink: ((String) -> Unit)?,
) {
  val renderImage = LocalMarkdownImageRenderer.current
  val renderImageGroup = LocalMarkdownImageGroupRenderer.current
  val children = node.children().toList()
  if ((renderImage == null && renderImageGroup == null) || children.none { it is Image }) {
    MarkdownInlineText(node, linkColor, semanticColors, onOpenLink, modifier = Modifier.fillMaxWidth().testTag("markdown-paragraph"))
    return
  }
  val groups = remember(node) {
    val result = mutableListOf<List<Node>>()
    var pending = mutableListOf<Node>()
    children.forEach { child ->
      if (child is Image) {
        if (pending.isNotEmpty()) result.add(pending.toList())
        pending = mutableListOf(); result.add(listOf(child))
      } else pending.add(child)
    }
    if (pending.isNotEmpty()) result.add(pending)
    result
  }
  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    var groupIdx = 0
    while (groupIdx < groups.size) {
      val group = groups[groupIdx]
      val image = group.singleOrNull() as? Image
      if (image != null) {
        val runImages = mutableListOf<MarkdownImageItem>()
        var nextIdx = groupIdx
        while (nextIdx < groups.size) {
          val candidate = groups[nextIdx]
          val img = candidate.singleOrNull() as? Image
          if (img != null) {
            val alt = buildString { img.children().forEach { if (it is MarkdownTextNode) append(it.literal) } }
            runImages += MarkdownImageItem(destination = img.destination.orEmpty(), alt = alt)
            nextIdx += 1
          } else if (candidate.all { it is SoftLineBreak || it is HardLineBreak || (it is MarkdownTextNode && it.literal.isBlank()) }) {
            nextIdx += 1
          } else {
            break
          }
        }
        if (runImages.size > 1 && renderImageGroup != null) {
          renderImageGroup(runImages)
        } else {
          runImages.forEach { item -> renderImage?.invoke(item.destination, item.alt) }
        }
        groupIdx = nextIdx
      } else {
        val codeBackground = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.07f)
        val onTimestampClick = LocalMarkdownRecordingTimestampClick.current
        val text = buildAnnotatedString { group.forEach { appendInline(it, linkColor, codeBackground, semanticColors, onOpenLink, onTimestampClick = onTimestampClick) } }
        if (text.text.isNotBlank()) MarkdownSelection {
          StreamingMarkdownText(text, LocalStreamingMarkdown.current, Modifier.fillMaxWidth(),
            MaterialTheme.typography.bodyLarge.copy(lineHeight = 26.sp), null)
        }
        groupIdx += 1
      }
    }
  }
}

@Composable
private fun MarkdownInlineText(
  node: Node,
  linkColor: Color,
  semanticColors: NoteSemanticColors,
  onOpenLink: ((String) -> Unit)?,
  modifier: Modifier = Modifier,
  style: androidx.compose.ui.text.TextStyle = MaterialTheme.typography.bodyLarge.copy(lineHeight = 26.sp),
  bold: Boolean = false,
  prefix: String = "",
  taskMarker: String? = null,
) {
  val rawSource = LocalMarkdownSource.current
  val original = sliceSourceSpans(rawSource, node)
  val readingText = original.removePrefix(taskMarker.orEmpty())
  val hasMath = MathMarkdownSyntax.mayContain(readingText)
  val nativeMathMode = remember(node, readingText, hasMath) {
    if (!hasMath) NativeMathMode.NONE
    else classifyNativeInlineMath(node, readingText)
  }
  val codeBackground = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.07f)
  val markerColor = MaterialTheme.colorScheme.onSurfaceVariant
  val onTimestampClick = LocalMarkdownRecordingTimestampClick.current
  val content = remember(node, linkColor, codeBackground, markerColor, semanticColors, onOpenLink, prefix, taskMarker, nativeMathMode, readingText, onTimestampClick) {
    buildAnnotatedString {
      if (prefix.isNotEmpty()) {
        withStyle(SpanStyle(color = markerColor)) { append(prefix) }
      }
      if (nativeMathMode == NativeMathMode.RAW_TEXT) {
        appendTextWithSimpleMath(readingText, semanticColors, linkColor, onTimestampClick)
      } else {
        val renderSimpleMath = nativeMathMode == NativeMathMode.INLINE_NODES || nativeMathMode == NativeMathMode.WEBVIEW
        node.children().forEachIndexed { index, child ->
          if (index == 0 && taskMarker != null && child is MarkdownTextNode) {
            val cleaned = child.literal.removePrefix(taskMarker)
            if (renderSimpleMath) appendTextWithSimpleMath(cleaned, semanticColors, linkColor, onTimestampClick)
            else appendTextWithHighlights(cleaned, semanticColors, linkColor, onTimestampClick)
          } else {
            appendInline(child, linkColor, codeBackground, semanticColors, onOpenLink, renderSimpleMath = renderSimpleMath, onTimestampClick = onTimestampClick)
          }
        }
      }
    }
  }
  val readingStyle = if (prefix.isNotEmpty()) {
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val markerWidth = remember(prefix, style, density) {
      with(density) { measurer.measure(AnnotatedString(prefix), style).size.width.toSp() }
    }
    style.copy(textIndent = TextIndent(firstLine = 0.sp, restLine = markerWidth))
  } else style
  if (hasMath && nativeMathMode == NativeMathMode.WEBVIEW) {
    MathMarkdownView(
      source = prefix + readingText,
      streaming = LocalStreamingMarkdown.current,
      modifier = modifier,
      fontSize = style.fontSize.value,
      enabled = LocalMathEnabled.current,
      onOpenLink = onOpenLink,
      fallbackContent = {
        MarkdownSelection {
          StreamingMarkdownText(content, LocalStreamingMarkdown.current, Modifier.fillMaxWidth(), readingStyle,
            if (bold) FontWeight.SemiBold else null)
        }
      },
    )
    return
  }
  MarkdownSelection {
    StreamingMarkdownText(content, LocalStreamingMarkdown.current, modifier, readingStyle,
      if (bold) FontWeight.SemiBold else null)
  }
}

private val codeTokenRegex = Regex(
  "(//[^\\n]*|/\\*[\\s\\S]*?\\*/|#[^\\n]*)|" +
    "(\"(?:\\\\.|[^\"\\\\])*\"|'(?:\\\\.|[^'\\\\])*'|`(?:\\\\.|[^`\\\\])*`)|" +
    "\\b(fun|val|var|class|struct|enum|interface|object|protocol|extension|import|export|from|return|if|else|when|switch|case|for|while|do|try|catch|throw|finally|async|await|const|let|function|def|public|private|internal|override|suspend|true|false|null|nil|none|self|this|super|new|in|is|as|type|select|where|order|group|by|join|insert|update|delete|create|table)\\b|" +
    "\\b(0x[0-9a-fA-F]+|\\d+(?:\\.\\d+)?)\\b|" +
    "\\b([A-Z][A-Za-z0-9_]{1,32})\\b",
)

private fun highlightCodeSnippet(
  code: String,
  commentColor: Color,
  semanticColors: NoteSemanticColors,
): AnnotatedString {
  if (code.length > 20_000) return AnnotatedString(code)
  val stringColor = semanticColors.mintFg
  val keywordColor = semanticColors.coralFg
  val numberColor = semanticColors.blueFg
  val typeColor = semanticColors.purpleFg
  return buildAnnotatedString {
    append(code)
    codeTokenRegex.findAll(code).take(1200).forEach { match ->
      val style = when {
        match.groups[1] != null -> SpanStyle(color = commentColor, fontStyle = FontStyle.Italic)
        match.groups[2] != null -> SpanStyle(color = stringColor)
        match.groups[3] != null -> SpanStyle(color = keywordColor, fontWeight = FontWeight.Medium)
        match.groups[4] != null -> SpanStyle(color = numberColor)
        match.groups[5] != null -> SpanStyle(color = typeColor)
        else -> null
      }
      if (style != null) {
        addStyle(style, match.range.first, match.range.last + 1)
      }
    }
  }
}

@Composable
private fun MarkdownCodeBlock(code: String, info: String, onCopyCode: ((String) -> Unit)?) {
  val language = info.substringBefore(' ').trim()
  var expanded by remember { mutableStateOf(false) }
  var copied by remember { mutableStateOf(false) }
  var copyJob by remember { mutableStateOf<Job?>(null) }
  val scope = rememberCoroutineScope()
  val streaming = LocalStreamingMarkdown.current
  val commentColor = MaterialTheme.colorScheme.onSurfaceVariant
  val semanticColors = LocalNoteSemanticColors.current
  val raw = code.trimEnd('\n', '\r')
  val preview = remember(raw) { markdownCodePreview(raw) }
  val displayedText = if (expanded) raw else preview
  val highlighted = remember(displayedText, streaming, commentColor, semanticColors) {
    if (streaming) AnnotatedString(displayedText) else highlightCodeSnippet(displayedText, commentColor, semanticColors)
  }
  val codeSurface = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.045f)
  val headerSurface = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.045f)
  Surface(
    modifier = Modifier.fillMaxWidth().testTag("markdown-code-block"),
    shape = themedCorners(12),
    color = codeSurface,
  ) {
    Column(modifier = Modifier.fillMaxWidth()) {
      if (language.isNotEmpty() || onCopyCode != null) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .background(headerSurface)
            .padding(start = 12.dp, end = 6.dp, top = 4.dp, bottom = 4.dp),
          horizontalArrangement = Arrangement.spacedBy(8.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Text(
            text = language,
            modifier = Modifier.weight(1f),
            style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
          if (onCopyCode != null) {
            TextButton(
              onClick = {
                onCopyCode(raw)
                copied = true
                copyJob?.cancel()
                copyJob = scope.launch {
                  delay(1_500L)
                  copied = false
                }
              },
              contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
              modifier = Modifier.heightIn(min = 30.dp),
            ) {
              Text(
                text = if (copied) "✓ ${stringResource(R.string.assistant_copied)}" else stringResource(R.string.assistant_copy_code),
                style = MaterialTheme.typography.labelMedium,
                color = if (copied) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
          }
        }
      }
      val codeScroll = rememberScrollState()
      MarkdownSelection {
        Text(
          text = highlighted,
          modifier = Modifier
            .fillMaxWidth()
            .claimSidebarRightSwipe(codeScroll.value > 0)
            .horizontalScroll(codeScroll)
            .padding(horizontal = 12.dp, vertical = 10.dp)
            .testTag("markdown-code-text"),
          fontFamily = FontFamily.Monospace,
          style = MaterialTheme.typography.bodySmall.copy(lineHeight = 20.sp),
          color = MaterialTheme.colorScheme.onSurface,
          softWrap = false,
        )
      }
      if (preview.length < raw.length) {
        TextButton(
          onClick = { expanded = !expanded },
          contentPadding = PaddingValues(horizontal = 12.dp, vertical = 4.dp),
          modifier = Modifier.heightIn(min = 36.dp),
        ) {
          Text(
            text = stringResource(if (expanded) R.string.message_collapse_content else R.string.assistant_view_more),
            style = MaterialTheme.typography.labelMedium,
          )
        }
      }
    }
  }
}

@Composable
private fun MarkdownList(
  node: Node,
  linkColor: Color,
  semanticColors: NoteSemanticColors,
  onOpenLink: ((String) -> Unit)?,
  onCopyCode: ((String) -> Unit)?,
  depth: Int = 0,
) {
  val start = (node as? OrderedList)?.markerStartNumber ?: 1
  val taskToggle = LocalMarkdownTaskToggle.current
  val taskIndices = LocalMarkdownTaskIndices.current
  // Only nesting adds a gutter; continuation lines align after the native marker width.
  val indentation = (depth.coerceAtMost(3) * 14).dp
  Column(verticalArrangement = Arrangement.spacedBy(5.dp),
    modifier = Modifier.fillMaxWidth().testTag("markdown-list")) {
    node.children().filterIsInstance<ListItem>().forEachIndexed { index, item ->
      val marker = if (node is OrderedList) "${start + index}. " else "• "
      item.children().forEachIndexed { childIndex, child ->
        when (child) {
          is BulletList, is OrderedList -> MarkdownList(child, linkColor, semanticColors, onOpenLink,
            onCopyCode, depth + 1)
          is Paragraph -> {
            val firstText = (child.firstChild as? MarkdownTextNode)?.literal
            val taskMarker = firstText?.take(4)?.takeIf {
              childIndex == 0 && node is BulletList && (it == "[ ] " || it.equals("[x] ", ignoreCase = true))
            }
            val taskIndex = if (taskMarker != null) taskIndices[child] else null
            if (taskMarker != null && taskToggle != null && taskIndex != null) {
              val checked = !taskMarker[1].isWhitespace()
              Row(
                modifier = Modifier.fillMaxWidth().padding(start = indentation).testTag("markdown-list-paragraph"),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.Top,
              ) {
                Box(
                  modifier = Modifier
                    .size(28.dp)
                    .clip(CircleShape)
                    .testTag("markdown-task-checkbox-$taskIndex")
                    .clickable { taskToggle(taskIndex, !checked) },
                  contentAlignment = Alignment.Center,
                ) {
                  if (checked) {
                    ActionIcon(R.drawable.action_check_circle, size = 20.dp, color = MaterialTheme.colorScheme.primary)
                  } else {
                    Box(
                      Modifier
                        .size(18.dp)
                        .border(1.5.dp, MaterialTheme.colorScheme.onSurfaceVariant, CircleShape)
                    )
                  }
                }
                val taskStyle = MaterialTheme.typography.bodyLarge.copy(
                  lineHeight = 26.sp,
                  color = if (checked) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
                  textDecoration = if (checked) TextDecoration.LineThrough else TextDecoration.None,
                )
                MarkdownInlineText(
                  node = child,
                  linkColor = linkColor,
                  semanticColors = semanticColors,
                  onOpenLink = onOpenLink,
                  modifier = Modifier.weight(1f).padding(top = 2.dp),
                  style = taskStyle,
                  taskMarker = taskMarker,
                )
              }
            } else {
              val visibleMarker = when {
                taskMarker != null -> if (taskMarker[1] == ' ') "☐ " else "☑ "
                childIndex == 0 -> marker
                else -> ""
              }
              MarkdownInlineText(child, linkColor, semanticColors, onOpenLink,
                modifier = Modifier.fillMaxWidth().padding(start = indentation).testTag("markdown-list-paragraph"),
                prefix = visibleMarker, taskMarker = taskMarker)
            }
          }
          else -> Column(modifier = Modifier.fillMaxWidth().padding(start = indentation)) {
            if (childIndex == 0) Text(marker.trimEnd(), style = MaterialTheme.typography.bodyLarge)
            MarkdownBlock(child, linkColor, semanticColors, onOpenLink, onCopyCode)
          }
        }
      }
    }
  }
}

private val compactTableNumber = Regex(
  """[+−-]?(?:\p{Sc}\s?|v)?\p{Nd}+(?:[.,:/\u00a0\u202f-]\p{Nd}+)*(?:\s?(?:[%％‰]|\p{Sc}|ms|s|KB|MB|GB|TB))?""",
  RegexOption.IGNORE_CASE,
)

private data class MarkdownTableCell(val content: AnnotatedString, val header: Boolean, val alignment: TextAlign) {
  val weight: FontWeight get() = if (header) FontWeight.SemiBold else FontWeight.Normal
}

@Composable
private fun MarkdownTable(
  node: TableBlock,
  linkColor: Color,
  semanticColors: NoteSemanticColors,
  onOpenLink: ((String) -> Unit)?,
  streaming: Boolean = false,
) {
  var expanded by remember { mutableStateOf(false) }
  val codeBackground = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.07f)
  val tableSurface = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.035f)
  val headerSurface = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.06f)
  val rowDividerColor = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.45f)
  val rows = remember(node) { node.children().flatMap { it.children() } }
  val allRows = remember(rows, streaming, linkColor, codeBackground, semanticColors, onOpenLink) {
    val mapped = rows.map { row ->
      row.children().filterIsInstance<TableCell>().map { cell ->
        val content = buildAnnotatedString {
          cell.children().forEach { appendInline(it, linkColor, codeBackground, semanticColors, onOpenLink, renderSimpleMath = true) }
        }
        val alignment = when (cell.alignment) {
          TableCell.Alignment.CENTER -> TextAlign.Center
          TableCell.Alignment.RIGHT -> TextAlign.End
          else -> TextAlign.Start
        }
        MarkdownTableCell(content, cell.isHeader, alignment)
      }
    }
    if (streaming && mapped.size > 1 && mapped.last().none { it.header } && mapped.last().all { it.content.text.isBlank() }) {
      mapped.dropLast(1)
    } else {
      mapped
    }
  }
  val visibleRows = remember(allRows, expanded) {
    if (expanded) allRows else allRows.take(40)
  }
  val measure = rememberTextMeasurer()
  val density = LocalDensity.current
  val style = MaterialTheme.typography.bodyMedium.copy(lineHeight = 20.sp)
  val inset = 10.dp
  BoxWithConstraints(Modifier.fillMaxWidth()) {
    val viewport = constraints.maxWidth
    val widths = remember(visibleRows, viewport, measure, density, style) {
      val count = visibleRows.maxOfOrNull { it.size } ?: 0
      val minimum = IntArray(count)
      val preferred = IntArray(count)
      val insetPx = with(density) { inset.roundToPx() }
      val smallest = with(density) { 28.dp.roundToPx() }
      val wrapWidth = with(density) { 64.dp.roundToPx() }
      val largest = with(density) { 320.dp.roundToPx() }
      visibleRows.forEach { row ->
        row.forEachIndexed { column, cell ->
          val sample = cell.content.subSequence(0, minOf(cell.content.length, 64))
          val textWidth = measure.measure(sample, style.copy(fontWeight = cell.weight), softWrap = false, maxLines = 1).size.width
          val width = maxOf(smallest, textWidth + 2 * insetPx + 1)
          val compact = !cell.header && cell.content.length <= 16 && compactTableNumber.matches(cell.content.text)
          minimum[column] = maxOf(minimum[column], if (compact) width else minOf(width, wrapWidth))
          preferred[column] = maxOf(preferred[column], if (compact) width else minOf(width, largest))
        }
      }
      val minTotal = minimum.sum()
      val extra = preferred.sum() - minTotal
      val fraction = if (extra > 0) ((viewport - minTotal).toFloat() / extra).coerceIn(0f, 1f) else 0f
      minimum.indices.map { column ->
        val width = minimum[column] + ((preferred[column] - minimum[column]) * fraction).toInt()
        with(density) { width.toDp() }
      }
    }
    val totalWidth = widths.fold(0.dp) { acc, w -> acc + w }
    val tableWidth = maxOf(maxWidth, totalWidth)
    val tableScroll = rememberScrollState()
    var fullScreenOpen by remember { mutableStateOf(false) }
    var tableCopied by remember { mutableStateOf(false) }
    var tableCopyJob by remember { mutableStateOf<Job?>(null) }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
      val isZh = context.resources.configuration.locales[0].language == "zh"
    Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
      if (!streaming && allRows.isNotEmpty()) {
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.End,
          verticalAlignment = Alignment.CenterVertically,
        ) {
          TextButton(
            onClick = {
              copyMarkdownTableToClipboard(context, allRows)
              tableCopied = true
              tableCopyJob?.cancel()
              tableCopyJob = scope.launch {
                delay(1_500L)
                tableCopied = false
              }
            },
            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
            modifier = Modifier.heightIn(min = 30.dp).testTag("markdown-table-copy"),
          ) {
            Text(
              text = if (tableCopied) "✓ ${stringResource(R.string.assistant_copied)}" else stringResource(R.string.assistant_copy),
              style = MaterialTheme.typography.labelMedium,
              color = if (tableCopied) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
          TextButton(
            onClick = { scope.launch { shareMarkdownTableCsv(context, allRows) } },
            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
            modifier = Modifier.heightIn(min = 30.dp).testTag("markdown-table-csv"),
          ) {
            Text("CSV", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
          }
          TextButton(
            onClick = { fullScreenOpen = true },
            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
            modifier = Modifier.heightIn(min = 30.dp).testTag("markdown-table-expand"),
          ) {
            Text(
              text = if (isZh) "全屏" else "Expand",
              style = MaterialTheme.typography.labelMedium,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }
      }
      MarkdownSelection {
        Box(
          modifier = Modifier
            .fillMaxWidth()
            .clip(themedCorners(12))
            .background(tableSurface),
        ) {
          Column(
            modifier = Modifier
              .fillMaxWidth()
              .claimSidebarRightSwipe(tableScroll.value > 0)
              .horizontalScroll(tableScroll)
              .testTag("markdown-table"),
          ) {
            visibleRows.forEachIndexed { rowIndex, row ->
              val isHeaderRow = row.any { it.header }
              Row(
                modifier = Modifier
                  .width(tableWidth)
                  .background(if (isHeaderRow) headerSurface else Color.Transparent),
                verticalAlignment = Alignment.Top,
              ) {
                row.forEachIndexed { column, cell ->
                  Text(
                    text = cell.content,
                    modifier = Modifier
                      .width(widths[column])
                      .padding(horizontal = inset, vertical = 9.dp),
                    style = style,
                    color = if (cell.header) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.92f),
                    textAlign = cell.alignment,
                    fontWeight = cell.weight,
                  )
                }
              }
              if (rowIndex < visibleRows.lastIndex) {
                HorizontalDivider(
                  modifier = Modifier.width(tableWidth),
                  thickness = 0.5.dp,
                  color = rowDividerColor,
                )
              }
            }
          }
        }
      }
      if (fullScreenOpen) {
        MarkdownTableFullScreenDialog(
          rows = allRows,
          widths = widths,
          style = style,
          inset = inset,
          headerSurface = headerSurface,
          rowDividerColor = rowDividerColor,
          isZh = isZh,
          onCopy = { copyMarkdownTableToClipboard(context, allRows) },
          onExportCsv = { scope.launch { shareMarkdownTableCsv(context, allRows) } },
          onDismiss = { fullScreenOpen = false },
        )
      }
      if (rows.size > 40) TextButton(onClick = { expanded = !expanded }) {
        Text(stringResource(if (expanded) R.string.message_collapse_content else R.string.assistant_view_more))
      }
    }
  }
}

internal fun markdownCodePreview(source: String, lines: Int = 40): String {
  var cursor = 0
  repeat(lines) { index ->
    val end = source.indexOf('\n', cursor)
    if (end < 0) return source
    if (index == lines - 1) return source.substring(0, end)
    cursor = end + 1
  }
  return source
}

private fun AnnotatedString.Builder.appendPlainWithRecordingRefs(
  text: String,
  linkColor: Color,
  onTimestampClick: ((RecordingTimestampRef) -> Unit)?,
) {
  if (onTimestampClick == null || !text.contains('[')) {
    append(text)
    return
  }
  val refs = findRecordingTimestampRefs(text)
  if (refs.isEmpty()) {
    append(text)
    return
  }
  var cursor = 0
  for ((range, ref) in refs) {
    if (range.first > cursor) {
      append(text.substring(cursor, range.first))
    }
    withLink(
      LinkAnnotation.Clickable(
        tag = "recording-timestamp-${ref.clipIndex}-${ref.seconds}",
        styles = TextLinkStyles(
          style = SpanStyle(
            color = linkColor,
            background = linkColor.copy(alpha = 0.12f),
            fontWeight = FontWeight.Medium,
            fontFamily = FontFamily.Monospace,
          ),
        ),
      ) {
        onTimestampClick(ref)
      },
    ) {
      append(ref.raw)
    }
    cursor = range.last + 1
  }
  if (cursor < text.length) {
    append(text.substring(cursor))
  }
}

private fun AnnotatedString.Builder.appendTextWithHighlights(
  text: String,
  semanticColors: NoteSemanticColors?,
  linkColor: Color = Color.Unspecified,
  onTimestampClick: ((RecordingTimestampRef) -> Unit)? = null,
) {
  if (!text.contains("==")) {
    appendPlainWithRecordingRefs(text, linkColor, onTimestampClick)
    return
  }
  var cursor = 0
  for (match in NOTE_HIGHLIGHT_REGEX.findAll(text)) {
    if (match.range.first > cursor) {
      appendPlainWithRecordingRefs(text.substring(cursor, match.range.first), linkColor, onTimestampClick)
    }
    val tone = normalizeHighlightTone(match.groups[1]?.value)
    val inner = match.groups[2]?.value.orEmpty()
    if (semanticColors != null) {
      withStyle(SpanStyle(color = semanticColors.highlightFg(tone.key), background = semanticColors.highlightBg(tone.key))) {
        appendPlainWithRecordingRefs(inner, linkColor, onTimestampClick)
      }
    } else {
      appendPlainWithRecordingRefs(inner, linkColor, onTimestampClick)
    }
    cursor = match.range.last + 1
  }
  if (cursor < text.length) {
    appendPlainWithRecordingRefs(text.substring(cursor), linkColor, onTimestampClick)
  }
}

private enum class NativeMathMode { NONE, INLINE_NODES, RAW_TEXT, WEBVIEW }

private fun classifyNativeInlineMath(node: Node, readingText: String): NativeMathMode {
  if (!SimpleNativeMath.canRenderParagraphNatively(readingText)) return NativeMathMode.WEBVIEW
  val expectedSegments = MathMarkdownSyntax.findInlineMathSegments(
    MathMarkdownSyntax.stripInlineCodeSpans(readingText),
  ).size
  var leafSegments = 0
  var hasNonTextFormatting = false
  fun walk(current: Node) {
    when (current) {
      is MarkdownTextNode -> leafSegments += MathMarkdownSyntax.findInlineMathSegments(current.literal).size
      is Code, is Link, is Image, is Strikethrough, is StrongEmphasis, is HtmlInline -> hasNonTextFormatting = true
      else -> current.children().forEach { walk(it) }
    }
  }
  node.children().forEach { walk(it) }
  if (leafSegments == expectedSegments) return NativeMathMode.INLINE_NODES
  // CommonMark can split `$x_1 + x_2$` across Emphasis nodes due to underscores; render raw text natively when safe.
  if (!hasNonTextFormatting && node !is Heading) return NativeMathMode.RAW_TEXT
  return NativeMathMode.WEBVIEW
}

private fun AnnotatedString.Builder.appendTextWithSimpleMath(
  text: String,
  semanticColors: NoteSemanticColors?,
  linkColor: Color = Color.Unspecified,
  onTimestampClick: ((RecordingTimestampRef) -> Unit)? = null,
) {
  val segments = MathMarkdownSyntax.findInlineMathSegments(text)
  if (segments.isEmpty()) {
    appendTextWithHighlights(text, semanticColors, linkColor, onTimestampClick)
    return
  }
  var cursor = 0
  for (segment in segments) {
    if (segment.start > cursor) {
      appendTextWithHighlights(text.substring(cursor, segment.start), semanticColors, linkColor, onTimestampClick)
    }
    if (!SimpleNativeMath.appendFormula(this, segment.body)) {
      append(text.substring(segment.start, segment.end))
    }
    cursor = segment.end
  }
  if (cursor < text.length) {
    appendTextWithHighlights(text.substring(cursor), semanticColors, linkColor, onTimestampClick)
  }
}

private fun AnnotatedString.Builder.appendInline(
  node: Node,
  linkColor: Color,
  codeBackground: Color = Color.Gray.copy(alpha = 0.12f),
  semanticColors: NoteSemanticColors?,
  onOpenLink: ((String) -> Unit)?,
  renderSimpleMath: Boolean = false,
  onTimestampClick: ((RecordingTimestampRef) -> Unit)? = null,
) {
  when (node) {
    is MarkdownTextNode -> if (renderSimpleMath) appendTextWithSimpleMath(node.literal, semanticColors, linkColor, onTimestampClick)
      else appendTextWithHighlights(node.literal, semanticColors, linkColor, onTimestampClick)
    is Code -> withStyle(SpanStyle(fontFamily = FontFamily.Monospace, fontSize = 0.88.em,
      background = codeBackground)) { append(node.literal) }
    is Emphasis -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) {
      node.children().forEach { appendInline(it, linkColor, codeBackground, semanticColors, onOpenLink, renderSimpleMath, onTimestampClick) }
    }
    is StrongEmphasis -> withStyle(SpanStyle(fontWeight = FontWeight.Bold)) {
      node.children().forEach { appendInline(it, linkColor, codeBackground, semanticColors, onOpenLink, renderSimpleMath, onTimestampClick) }
    }
    is Strikethrough -> withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough)) {
      node.children().forEach { appendInline(it, linkColor, codeBackground, semanticColors, onOpenLink, renderSimpleMath, onTimestampClick) }
    }
    is Link -> if (onOpenLink != null && safeMarkdownLink(node.destination)) {
      withLink(LinkAnnotation.Url(node.destination,
        TextLinkStyles(style = SpanStyle(color = linkColor,
          textDecoration = TextDecoration.Underline))) { onOpenLink(node.destination) }) {
        // Suppress recording timestamp clickables inside markdown links to avoid nested LinkAnnotations.
        node.children().forEach { appendInline(it, linkColor, codeBackground, semanticColors, onOpenLink, renderSimpleMath, onTimestampClick = null) }
      }
    } else node.children().forEach { appendInline(it, linkColor, codeBackground, semanticColors, onOpenLink, renderSimpleMath, onTimestampClick = null) }
    is Image -> node.children().forEach { appendInline(it, linkColor, codeBackground, semanticColors, onOpenLink, renderSimpleMath, onTimestampClick) }
    is SoftLineBreak -> append(' ')
    is HardLineBreak -> append('\n')
    is HtmlInline -> append(node.literal)
    else -> node.children().forEach { appendInline(it, linkColor, codeBackground, semanticColors, onOpenLink, renderSimpleMath, onTimestampClick) }
  }
}

internal fun markdownSelectableText(markdown: String): AnnotatedString = buildAnnotatedString {
  val document = projectMarkdown(markdown)
  document.forEachIndexed { index, block ->
    if (index + 1 == document.size || !redundantMarkdownImageLink(block.node, document[index + 1].node)) {
      appendPreview(block.node, Color.Unspecified, null, forSelection = true, semanticColors = null)
    }
  }
}.let { it.subSequence(0, it.text.trimEnd().length) }

private fun AnnotatedString.Builder.appendPreview(
  node: Node,
  linkColor: Color,
  onOpenLink: ((String) -> Unit)?,
  forSelection: Boolean = false,
  semanticColors: NoteSemanticColors? = null,
) {
  when (node) {
    is MathSourceBlock -> append(SimpleNativeMath.readableFallback(node.source))
    is HtmlBlock -> append(node.literal.trim())
    is FencedCodeBlock -> append(node.literal.trim())
    is IndentedCodeBlock -> append(node.literal.trim())
    is OrderedList -> node.children().forEachIndexed { index, child ->
      append("${(node.markerStartNumber ?: 1) + index}. ")
      appendPreview(child, linkColor, onOpenLink, forSelection, semanticColors)
    }
    is BulletList -> node.children().forEach { child ->
      append("• "); appendPreview(child, linkColor, onOpenLink, forSelection, semanticColors)
    }
    is Heading -> withStyle(SpanStyle(fontWeight = FontWeight.SemiBold)) {
      node.children().forEach { appendInline(it, linkColor, semanticColors = semanticColors, onOpenLink = onOpenLink) }
    }
    is TableCell -> {
      node.children().forEach { appendInline(it, linkColor, semanticColors = semanticColors, onOpenLink = onOpenLink) }
      append(if (forSelection) "  " else " · ")
    }
    is Paragraph -> node.children().forEach { appendInline(it, linkColor, semanticColors = semanticColors, onOpenLink = onOpenLink) }
    else -> node.children().forEach { appendPreview(it, linkColor, onOpenLink, forSelection, semanticColors) }
  }
  if (node is Paragraph || node is Heading || node is FencedCodeBlock || node is IndentedCodeBlock ||
    node is MathSourceBlock || node is HtmlBlock || node is TableRow)
    append('\n')
}

private fun safeMarkdownLink(url: String): Boolean = externalMessageLink(url) || messageLinkTarget(url) != null

private fun Node.children(): List<Node> = buildList {
  var child = firstChild
  while (child != null) { add(child); child = child.next }
}

internal fun FencedCodeBlock.hasClosedChartFence(): Boolean = (closingFenceLength ?: 0) >= openingFenceLength

private fun copyMarkdownTableToClipboard(context: Context, rows: List<List<MarkdownTableCell>>) {
  val tsv = rows.joinToString("\n") { row ->
    row.joinToString("\t") { it.content.text.replace('\t', ' ').replace("\r\n", " ").replace('\n', ' ') }
  }
  val html = buildString {
    append("<table>")
    rows.forEach { row ->
      append("<tr>")
      row.forEach { cell ->
        val tag = if (cell.header) "th" else "td"
        val escaped = cell.content.text
          .replace("&", "&amp;")
          .replace("<", "&lt;")
          .replace(">", "&gt;")
        append("<").append(tag).append(">").append(escaped).append("</").append(tag).append(">")
      }
      append("</tr>")
    }
    append("</table>")
  }
  val manager = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return
  manager.setPrimaryClip(ClipData.newHtmlText("table", tsv, html))
}

private suspend fun shareMarkdownTableCsv(context: Context, rows: List<List<MarkdownTableCell>>) {
  val csv = rows.joinToString("\r\n") { row ->
    row.joinToString(",") { cell ->
      val text = cell.content.text
      if (text.any { it == ',' || it == '"' || it == '\n' || it == '\r' }) {
        "\"${text.replace("\"", "\"\"")}\""
      } else {
        text
      }
    }
  }
  runCatching {
    val file = withContext(Dispatchers.IO) {
      val dir = File(context.cacheDir, "message-media").apply { mkdirs() }
      dir.listFiles()?.sortedByDescending { it.lastModified() }?.drop(15)?.forEach { it.delete() }
      File.createTempFile("table-", ".csv", dir).apply { writeText(csv, Charsets.UTF_8) }
    }
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.camera-capture", file)
    val intent = Intent(Intent.ACTION_SEND)
      .setType("text/csv")
      .putExtra(Intent.EXTRA_STREAM, uri)
      .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    context.startActivity(Intent.createChooser(intent, "table.csv"))
  }.onFailure {
    if (it is CancellationException) throw it
    xopcShowToast(context, context.getString(R.string.message_preview_unavailable))
  }
}

@Composable
private fun MarkdownTableFullScreenDialog(
  rows: List<List<MarkdownTableCell>>,
  widths: List<androidx.compose.ui.unit.Dp>,
  style: androidx.compose.ui.text.TextStyle,
  inset: androidx.compose.ui.unit.Dp,
  headerSurface: Color,
  rowDividerColor: Color,
  isZh: Boolean,
  onCopy: () -> Unit,
  onExportCsv: () -> Unit,
  onDismiss: () -> Unit,
) {
  var rotated by remember { mutableStateOf(false) }
  var copied by remember { mutableStateOf(false) }
  var copyJob by remember { mutableStateOf<Job?>(null) }
  val scope = rememberCoroutineScope()
  val hScroll = rememberScrollState()
  val vScroll = rememberScrollState()
  val totalWidth = widths.fold(0.dp) { acc, w -> acc + w }
  Dialog(
    onDismissRequest = onDismiss,
    properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false),
  ) {
    Column(
      modifier = Modifier
        .fillMaxSize()
        .background(MaterialTheme.colorScheme.surface)
        .statusBarsPadding()
        .navigationBarsPadding()
        .testTag("markdown-table-fullscreen"),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        TextButton(onClick = { rotated = !rotated }, modifier = Modifier.testTag("markdown-table-rotate")) {
          Text(if (rotated) (if (isZh) "竖排" else "Portrait") else (if (isZh) "横看 90°" else "Rotate 90°"))
        }
        Spacer(Modifier.weight(1f))
        TextButton(onClick = {
          onCopy()
          copied = true
          copyJob?.cancel()
          copyJob = scope.launch { delay(1_500L); copied = false }
        }) {
          Text(if (copied) "✓ ${stringResource(R.string.assistant_copied)}" else stringResource(R.string.assistant_copy))
        }
        TextButton(onClick = onExportCsv) {
          Text("CSV")
        }
        TextButton(onClick = onDismiss, modifier = Modifier.testTag("markdown-table-fullscreen-close")) {
          Text(stringResource(R.string.assistant_close))
        }
      }
      HorizontalDivider(thickness = 0.5.dp, color = rowDividerColor)
      Box(
        modifier = Modifier.weight(1f).fillMaxWidth().padding(12.dp),
        contentAlignment = Alignment.Center,
      ) {
        val rotationModifier = if (rotated) {
          Modifier
            .layout { measurable, constraints ->
              val swapped = constraints.copy(
                minWidth = constraints.minHeight,
                maxWidth = constraints.maxHeight,
                minHeight = constraints.minWidth,
                maxHeight = constraints.maxWidth,
              )
              val placeable = measurable.measure(swapped)
              layout(placeable.height, placeable.width) {
                placeable.place(
                  x = (placeable.height - placeable.width) / 2,
                  y = (placeable.width - placeable.height) / 2,
                )
              }
            }
            .rotate(90f)
        } else {
          Modifier
        }
        Box(
          modifier = Modifier
            .fillMaxSize()
            .then(rotationModifier)
            .verticalScroll(vScroll)
            .horizontalScroll(hScroll),
        ) {
          Column(modifier = Modifier.width(maxOf(totalWidth, 240.dp))) {
            rows.forEachIndexed { rowIndex, row ->
              val isHeaderRow = row.any { it.header }
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .background(if (isHeaderRow) headerSurface else Color.Transparent),
                verticalAlignment = Alignment.Top,
              ) {
                row.forEachIndexed { column, cell ->
                  Text(
                    text = cell.content,
                    modifier = Modifier
                      .width(widths.getOrElse(column) { 96.dp })
                      .padding(horizontal = inset, vertical = 10.dp),
                    style = style,
                    color = if (cell.header) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurface.copy(alpha = 0.92f),
                    textAlign = cell.alignment,
                    fontWeight = cell.weight,
                  )
                }
              }
              if (rowIndex < rows.lastIndex) {
                HorizontalDivider(thickness = 0.5.dp, color = rowDividerColor)
              }
            }
          }
        }
      }
    }
  }
}
