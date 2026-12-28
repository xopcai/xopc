package ai.xopc.mobile.ui.main

import android.content.Context
import android.content.Intent
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.contextmenu.builder.item
import androidx.compose.foundation.text.contextmenu.modifier.appendTextContextMenuComponents
import androidx.compose.foundation.text.input.OutputTransformation
import androidx.compose.foundation.text.input.rememberTextFieldState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.FilledTonalIconButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ai.xopc.mobile.R
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.themedCorners
import kotlinx.coroutines.delay

internal data class ChatTextSelectionRequest(
  val text: String,
  val messageId: String = "",
  val allowSideChat: Boolean = false,
  val initialAnchorFraction: Float? = null,
)

@Composable
internal fun MessageMenuItem(@StringRes label: Int, @DrawableRes icon: Int, id: String,
  enabled: Boolean = true, onClick: () -> Unit) {
  DropdownMenuItem(text = { Text(stringResource(label)) }, onClick = onClick,
    leadingIcon = { Icon(painterResource(icon), contentDescription = null, modifier = Modifier.size(20.dp)) },
    enabled = enabled, modifier = Modifier.testTag("message-$id-action"))
  HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f))
}

internal fun shareMessageText(context: Context, text: String) {
  if (text.isEmpty()) return
  val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
  runCatching { context.startActivity(Intent.createChooser(send, null)) }
}

internal fun computeSelectionParagraphRanges(text: String): List<TextRange> {
  if (text.isEmpty()) return emptyList()
  val ranges = mutableListOf<TextRange>()
  var index = 0
  val total = text.length
  while (index < total) {
    while (index < total && text[index] == '\n') index++
    if (index >= total) break
    val start = index
    val nextBreak = text.indexOf('\n', start)
    val end = if (nextBreak >= 0) nextBreak else total
    if (end > start) {
      ranges += TextRange(start, end)
    }
    index = if (nextBreak >= 0) nextBreak + 1 else total
  }
  return ranges
}

internal fun expandSelectionToParagraph(text: String, current: TextRange): TextRange? {
  if (current.collapsed || text.isEmpty()) return null
  val selStart = current.min.coerceIn(0, text.length)
  val selEnd = current.max.coerceIn(selStart, text.length)
  if (selEnd <= selStart) return null
  val paragraphs = computeSelectionParagraphRanges(text)
  var unionStart = Int.MAX_VALUE
  var unionEnd = -1
  for (para in paragraphs) {
    if (selStart < para.end && selEnd > para.start) {
      if (para.start < unionStart) unionStart = para.start
      if (para.end > unionEnd) unionEnd = para.end
    }
  }
  if (unionEnd <= unionStart) return null
  return TextRange(unionStart, unionEnd)
}

internal fun canExpandSelectionToParagraph(text: String, current: TextRange): Boolean {
  val expanded = expandSelectionToParagraph(text, current) ?: return false
  return expanded.start < current.min || expanded.end > current.max
}

internal fun initialSelectionRange(text: String, anchorFraction: Float? = null): TextRange {
  val total = text.length
  if (total <= 0) return TextRange.Zero
  if (total <= 160) return TextRange(0, total)
  val paragraphs = computeSelectionParagraphRanges(text)
  if (paragraphs.isEmpty()) return TextRange(0, total)
  if (anchorFraction != null) {
    val clamped = anchorFraction.coerceIn(0f, 1f)
    val index = ((clamped * paragraphs.size).toInt()).coerceIn(0, paragraphs.lastIndex)
    return paragraphs[index]
  }
  // Avoid forcefully jumping to paragraph 0 when no anchor was provided on long text.
  return TextRange.Zero
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
internal fun ChatTextSelectionSheet(
  sourceText: String,
  initialAnchorFraction: Float? = null,
  onCopy: (String) -> Unit,
  onAskInSideChat: ((String) -> Unit)? = null,
  onDismiss: () -> Unit,
) {
  val context = LocalContext.current
  val chatColors = LocalChatColors.current
  val isZh = remember(context) {
    context.resources.configuration.locales[0]?.language?.startsWith("zh") == true
  }
  val shareLabel = stringResource(R.string.conversations_share)
  val sideChatLabel = stringResource(R.string.side_chat_ask_action)
  val document = remember(sourceText) {
    markdownSelectableText(sourceText).takeIf { it.isNotBlank() }
      ?: AnnotatedString(sourceText)
  }

  XopcBottomSheet(
    preset = XopcSheetPreset.Large,
    onDismissRequest = onDismiss,
    dragHandle = null,
    sheetGesturesEnabled = false,
  ) {
    key(document.text) {
      val state = rememberTextFieldState(document.text)
      val scrollState = rememberScrollState()
      val focusRequester = remember { FocusRequester() }
      var initialized by remember { mutableStateOf(false) }
      val formatting = remember(document) {
        OutputTransformation {
          val maxLen = length
          document.spanStyles.forEach {
            if (it.start in 0..maxLen && it.end in it.start..maxLen) addStyle(it.item, it.start, it.end)
          }
        }
      }

      val totalLen = state.text.length
      val selStart = state.selection.min.coerceIn(0, totalLen)
      val selEnd = state.selection.max.coerceIn(selStart, totalLen)
      val selectedText = if (selEnd > selStart) state.text.subSequence(selStart, selEnd).toString() else ""
      val hasSelection = selectedText.isNotEmpty()
      val isAllSelected = totalLen > 0 && selStart == 0 && selEnd == totalLen
      val activeText = if (hasSelection) selectedText else state.text.toString()

      LaunchedEffect(Unit) {
        if (initialized || totalLen <= 0) return@LaunchedEffect
        initialized = true
        delay(100)
        runCatching { focusRequester.requestFocus() }
        val initial = initialSelectionRange(state.text.toString(), initialAnchorFraction)
        if (!initial.collapsed) {
          state.edit { selection = initial }
        }
        if (initialAnchorFraction != null && scrollState.maxValue > 0) {
          val targetScroll = (initialAnchorFraction.coerceIn(0f, 1f) * scrollState.maxValue).toInt()
          scrollState.scrollTo(targetScroll)
        }
      }

      val subtitle = if (hasSelection) {
        if (isZh) "已选 ${selectedText.length} 字" else "${selectedText.length} selected"
      } else {
        if (isZh) "拖动或长按文字选择" else "Drag handles or long-press to select"
      }

      Column(
        modifier = Modifier
          .fillMaxWidth()
          .fillMaxHeight(0.88f)
          .claimSidebarRightSwipe(true)
          .testTag("chat-text-selection-sheet"),
      ) {
        XopcSheetHeader(
          title = stringResource(R.string.assistant_select_text),
          subtitle = subtitle,
          onClose = onDismiss,
          closeTag = "chat-select-text-close",
        )
        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f))

        Box(
          modifier = Modifier
            .weight(1f)
            .fillMaxWidth()
            .verticalScroll(scrollState)
            .padding(horizontal = 18.dp, vertical = 16.dp),
        ) {
          BasicTextField(
            state = state,
            readOnly = true,
            outputTransformation = formatting,
            cursorBrush = SolidColor(chatColors.action),
            textStyle = MaterialTheme.typography.bodyLarge.copy(
              color = MaterialTheme.colorScheme.onSurface,
              lineHeight = 27.sp,
            ),
            modifier = Modifier
              .fillMaxWidth()
              .focusRequester(focusRequester)
              .testTag("message-inline-selection")
              .appendTextContextMenuComponents {
                if (!state.selection.collapsed) {
                  if (onAskInSideChat != null) {
                    item("xopc-side-chat", sideChatLabel, R.drawable.chat_dock_conversations) {
                      val snippet = selectedText.trim()
                      if (snippet.isNotEmpty()) {
                        onAskInSideChat(snippet)
                        onDismiss()
                      }
                      close()
                    }
                  }
                  item("xopc-share-text", shareLabel, R.drawable.message_share) {
                    shareMessageText(context, selectedText)
                    close()
                  }
                }
              },
          )
        }

        HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f))

        Row(
          modifier = Modifier
            .fillMaxWidth()
            .background(MaterialTheme.colorScheme.surface)
            .padding(horizontal = 14.dp, vertical = 12.dp)
            .testTag("message-selection-toolbar"),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          val canExpandParagraph = remember(state.text, state.selection) {
            canExpandSelectionToParagraph(state.text.toString(), state.selection)
          }
          if (canExpandParagraph) {
            FilledTonalButton(
              onClick = {
                val expanded = expandSelectionToParagraph(state.text.toString(), state.selection)
                if (expanded != null) {
                  state.edit { selection = expanded }
                }
              },
              shape = themedCorners(12),
              contentPadding = PaddingValues(horizontal = 10.dp, vertical = 0.dp),
              modifier = Modifier.height(40.dp).testTag("message-selection-paragraph"),
            ) {
              Text(
                text = if (isZh) "选此段" else "Paragraph",
                style = MaterialTheme.typography.labelLarge,
              )
            }
          }

          FilledTonalButton(
            onClick = {
              state.edit {
                selection = if (isAllSelected) TextRange.Zero else TextRange(0, totalLen)
              }
            },
            shape = themedCorners(12),
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
            modifier = Modifier.height(40.dp).testTag("message-selection-select-all"),
          ) {
            Text(
              text = if (isAllSelected) (if (isZh) "取消全选" else "Clear") else stringResource(android.R.string.selectAll),
              style = MaterialTheme.typography.labelLarge,
            )
          }

          if (onAskInSideChat != null) {
            FilledTonalIconButton(
              onClick = {
                val snippet = activeText.trim()
                if (snippet.isNotEmpty()) {
                  onAskInSideChat(snippet)
                  onDismiss()
                }
              },
              shape = themedCorners(12),
              colors = IconButtonDefaults.filledTonalIconButtonColors(),
              modifier = Modifier.size(40.dp).testTag("message-selection-side-chat"),
            ) {
              Icon(
                painterResource(R.drawable.chat_dock_conversations),
                contentDescription = sideChatLabel,
                modifier = Modifier.size(18.dp),
              )
            }
          }

          FilledTonalIconButton(
            onClick = { shareMessageText(context, activeText) },
            shape = themedCorners(12),
            colors = IconButtonDefaults.filledTonalIconButtonColors(),
            modifier = Modifier.size(40.dp).testTag("message-selection-share"),
          ) {
            Icon(
              painterResource(R.drawable.message_share),
              contentDescription = shareLabel,
              modifier = Modifier.size(18.dp),
            )
          }

          Spacer(Modifier.weight(1f))

          Button(
            onClick = {
              if (activeText.isNotEmpty()) {
                onCopy(activeText)
              }
              onDismiss()
            },
            shape = themedCorners(12),
            colors = ButtonDefaults.buttonColors(
              containerColor = chatColors.action,
              contentColor = chatColors.onAction,
            ),
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 0.dp),
            modifier = Modifier.height(40.dp).testTag("message-selection-copy"),
          ) {
            Icon(
              painterResource(R.drawable.message_copy),
              contentDescription = null,
              modifier = Modifier.size(16.dp),
            )
            Spacer(Modifier.width(6.dp))
            Text(
              text = if (hasSelection) {
                if (isZh) "复制所选" else stringResource(R.string.assistant_copy)
              } else {
                if (isZh) "复制全文" else "Copy all"
              },
              style = MaterialTheme.typography.labelLarge,
              fontWeight = FontWeight.SemiBold,
            )
          }
        }
      }
    }
  }
}
