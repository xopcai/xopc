package ai.xopc.mobile.ui.main

import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.themedCorners
import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ConversationMedia
import ai.xopc.mobile.gateway.ConversationMessage
import android.graphics.Bitmap
import android.text.format.DateFormat
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal fun messageSearchContent(message: ConversationMessage, kind: String): String = when (kind) {
  "files", "images" -> {
    val images = kind == "images"
    (message.media.filter { it.mimeType.startsWith("image/") == images }.map { it.name } +
      message.outcome?.artifacts.orEmpty().filter {
        it.kind != "site" && (it.mimeType?.startsWith("image/") == true || it.kind == "image") == images
      }.map { it.title }).distinct().joinToString("\n")
  }
  "links" -> (Regex("https?://[^\\s<>]+", RegexOption.IGNORE_CASE).findAll(message.text)
    .map { it.value.trimEnd('.', ',', ')', ']', '。', '，') }.toList() +
    message.references.mapNotNull { it.url } + message.outcome?.artifacts.orEmpty()
      .mapNotNull { it.shareUrl ?: it.uri?.takeIf { uri -> uri.startsWith("https://") || uri.startsWith("http://") } })
    .distinct().joinToString("\n")
  else -> message.text
}

internal fun buildHighlightedSearchText(
  text: String,
  query: String,
  highlightBackground: Color,
  highlightForeground: Color,
): AnnotatedString {
  val needle = query.trim()
  if (needle.isEmpty()) return AnnotatedString(text)
  return buildAnnotatedString {
    append(text)
    var start = 0
    var matches = 0
    while (start < text.length && matches < 24) {
      val index = text.indexOf(needle, startIndex = start, ignoreCase = true)
      if (index < 0) break
      val end = index + needle.length
      addStyle(
        SpanStyle(
          background = highlightBackground,
          color = highlightForeground,
          fontWeight = FontWeight.SemiBold,
        ),
        start = index,
        end = end,
      )
      start = end
      matches++
    }
  }
}

private data class ChatSearchImageTile(
  val key: String,
  val messageId: String,
  val label: String,
  val media: ConversationMedia?,
)

@Composable
internal fun ChatMessageSearch(
  messages: List<ConversationMessage>,
  hasOlder: Boolean,
  loadingOlder: Boolean,
  onLoadOlder: () -> Unit,
  onClose: () -> Unit,
  onSelect: (String) -> Unit,
  conversationId: String? = null,
  onLoadMedia: (suspend (String, ConversationMedia) -> ByteArray)? = null,
) {
  var queryField by remember { mutableStateOf(TextFieldValue("")) }
  var committedQuery by remember { mutableStateOf("") }
  var kind by remember { mutableStateOf("messages") }
  val focus = remember { FocusRequester() }
  val keyboard = LocalSoftwareKeyboardController.current
  val locale = LocalConfiguration.current.locales[0]
  val is24Hour = DateFormat.is24HourFormat(LocalContext.current)
  val nowMs = remember { System.currentTimeMillis() }
  val close = { keyboard?.hide(); onClose() }
  Dialog(onDismissRequest = close, properties = DialogProperties(usePlatformDefaultWidth = false,
    decorFitsSystemWindows = false)) {
    LaunchedEffect(Unit) { runCatching { focus.requestFocus() }; keyboard?.show() }
    val results = remember(messages, committedQuery, kind) {
      val needle = committedQuery.trim()
      messages.map { it to messageSearchContent(it, kind) }.filter { (_, text) ->
        text.isNotBlank() && (needle.isEmpty() && kind != "messages" ||
          needle.isNotEmpty() && text.contains(needle, ignoreCase = true))
      }
    }
    val imageTiles = remember(results, kind, committedQuery) {
      if (kind != "images") emptyList()
      else {
        val needle = committedQuery.trim()
        results.flatMap { (message, _) ->
          val seenUris = mutableSetOf<String>()
          val mediaItems = message.media.filter {
            it.mimeType.startsWith("image/") &&
              (needle.isEmpty() || it.name.contains(needle, ignoreCase = true))
          }.mapIndexed { idx, media ->
            if (media.uri.isNotBlank()) seenUris.add(media.uri)
            ChatSearchImageTile(
              key = "${message.id}:media:${media.id.ifBlank { idx.toString() }}",
              messageId = message.id,
              label = media.name,
              media = media,
            )
          }
          val artifactItems = message.outcome?.artifacts.orEmpty().filter {
            it.kind != "site" && (it.mimeType?.startsWith("image/") == true || it.kind == "image") &&
              (needle.isEmpty() || it.title.contains(needle, ignoreCase = true)) &&
              (it.uri.isNullOrBlank() || seenUris.add(it.uri))
          }.mapIndexed { idx, artifact ->
            val artifactMedia = artifact.uri?.takeIf(String::isNotBlank)?.let { uri ->
              ConversationMedia(
                id = artifact.artifactId.ifBlank { "${message.id}:artifact:$idx" },
                name = artifact.title,
                type = "image",
                mimeType = artifact.mimeType ?: "image/png",
                size = 0L,
                uri = uri,
              )
            }
            ChatSearchImageTile(
              key = "${message.id}:artifact:${artifact.artifactId.ifBlank { idx.toString() }}",
              messageId = message.id,
              label = artifact.title,
              media = artifactMedia,
            )
          }
          mediaItems + artifactItems
        }
      }
    }
    val chatColors = LocalChatColors.current
    Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.surfaceContainerLow)
      .statusBarsPadding().navigationBarsPadding().imePadding().testTag("chat-message-search-screen")) {
      if (kind == "images") {
        LazyVerticalGrid(
          columns = GridCells.Fixed(3),
          modifier = Modifier.weight(1f).fillMaxWidth().testTag("chat-search-results"),
          contentPadding = PaddingValues(16.dp),
          horizontalArrangement = Arrangement.spacedBy(8.dp),
          verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          items(imageTiles, key = { it.key }) { tile ->
            SearchImageGridCell(
              tile = tile,
              conversationId = conversationId,
              onLoadMedia = onLoadMedia,
              onClick = { keyboard?.hide(); onSelect(tile.messageId) },
            )
          }
          if (committedQuery.isNotBlank() && imageTiles.isEmpty()) {
            item(span = { GridItemSpan(maxLineSpan) }) {
              Text(stringResource(R.string.chat_search_empty), color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
          }
          if (hasOlder) {
            item(span = { GridItemSpan(maxLineSpan) }) {
              TextButton(onClick = onLoadOlder, enabled = !loadingOlder, modifier = Modifier.testTag("chat-search-older")) {
                Text(stringResource(R.string.assistant_older_messages))
              }
            }
          }
        }
      } else {
        LazyColumn(Modifier.weight(1f).fillMaxWidth().testTag("chat-search-results"),
          contentPadding = PaddingValues(20.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
          items(results, key = { it.first.id }) { (message, text) ->
            val highlighted = remember(text, committedQuery, chatColors.action) {
              buildHighlightedSearchText(
                text = text,
                query = committedQuery,
                highlightBackground = chatColors.action.copy(alpha = 0.18f),
                highlightForeground = chatColors.action,
              )
            }
            Column(Modifier.fillMaxWidth().clip(themedCorners(16)).background(MaterialTheme.colorScheme.surface)
              .clickable { keyboard?.hide(); onSelect(message.id) }.padding(16.dp)
              .testTag("chat-search-result-${message.id}"),
              verticalArrangement = Arrangement.spacedBy(6.dp)) {
              Text(highlighted, maxLines = 4, overflow = TextOverflow.Ellipsis,
                style = MaterialTheme.typography.bodyLarge)
              message.timestampMs?.let { ts ->
                Text(
                  text = ChatTimeFormatter.formatSeparator(ts, nowMs = nowMs, locale = locale, is24Hour = is24Hour),
                  style = MaterialTheme.typography.labelSmall.copy(fontSize = 12.sp, fontFeatureSettings = "tnum"),
                  color = chatColors.tertiary,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                  modifier = Modifier.testTag("chat-search-time-${message.id}"),
                )
              }
            }
          }
          if (committedQuery.isNotBlank() && results.isEmpty()) item {
            Text(stringResource(R.string.chat_search_empty), color = MaterialTheme.colorScheme.onSurfaceVariant)
          }
          if (hasOlder && (committedQuery.isNotBlank() || kind != "messages")) item {
            TextButton(onClick = onLoadOlder, enabled = !loadingOlder, modifier = Modifier.testTag("chat-search-older")) {
              Text(stringResource(R.string.assistant_older_messages))
            }
          }
        }
      }
      Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        SegmentedTabs(
          listOf("messages" to R.string.chat_search_messages, "files" to R.string.chat_search_files,
            "links" to R.string.chat_search_links, "images" to R.string.chat_search_images).map { (id, label) ->
            SegmentOption(id, stringResource(label), "chat-search-category-$id")
          }, kind, { id -> kind = id; runCatching { focus.requestFocus() }; keyboard?.show() }, swipeToSelect = true,
        )
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
          Row(Modifier.weight(1f).heightIn(min = 48.dp).background(MaterialTheme.colorScheme.surface, CircleShape)
            .padding(horizontal = 16.dp), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            ActionIcon(R.drawable.action_search, color = MaterialTheme.colorScheme.onSurfaceVariant, size = 20.dp)
            BasicTextField(
              value = queryField,
              onValueChange = { next ->
                val clamped = if (next.text.length > 500) next.copy(text = next.text.take(500)) else next
                queryField = clamped
                if (clamped.composition == null) {
                  committedQuery = clamped.text
                }
              },
              singleLine = true,
              textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface),
              modifier = Modifier.weight(1f).focusRequester(focus).testTag("chat-message-search-input"),
              keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
              keyboardActions = KeyboardActions(onSearch = {
                committedQuery = queryField.text
                keyboard?.hide()
              }),
              decorationBox = { field ->
                Box {
                  if (queryField.text.isEmpty()) Text(
                    stringResource(R.string.assistant_step_search),
                    style = MaterialTheme.typography.bodyLarge,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                  )
                  field()
                }
              },
            )
          }
          FilledIconButton(onClick = close, modifier = Modifier.size(48.dp).testTag("chat-search-close"),
            colors = IconButtonDefaults.filledIconButtonColors(containerColor = MaterialTheme.colorScheme.surface,
              contentColor = MaterialTheme.colorScheme.onSurface)) {
            ActionIcon(R.drawable.action_close, contentDescription = stringResource(R.string.assistant_close))
          }
        }
      }
    }
  }
}

@Composable
private fun SearchImageGridCell(
  tile: ChatSearchImageTile,
  conversationId: String?,
  onLoadMedia: (suspend (String, ConversationMedia) -> ByteArray)?,
  onClick: () -> Unit,
) {
  val bitmap by produceState<Bitmap?>(null, tile.key, conversationId) {
    val media = tile.media ?: return@produceState
    val convId = conversationId ?: return@produceState
    val loader = onLoadMedia ?: return@produceState
    value = runCatching {
      val bytes = loader(convId, media)
      withContext(Dispatchers.Default) { decodeChatThumbnail(bytes, 320) }
    }.onFailure { if (it is CancellationException) throw it }.getOrNull()
  }
  Box(
    modifier = Modifier
      .aspectRatio(1f)
      .clip(themedCorners(12))
      .background(MaterialTheme.colorScheme.surface)
      .clickable(onClick = onClick)
      .testTag("chat-search-result-${tile.messageId}"),
    contentAlignment = Alignment.Center,
  ) {
    if (bitmap != null) {
      Image(
        bitmap = bitmap!!.asImageBitmap(),
        contentDescription = tile.label,
        contentScale = ContentScale.Crop,
        modifier = Modifier.fillMaxSize(),
      )
    } else {
      Column(
        modifier = Modifier.padding(8.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        ActionIcon(R.drawable.action_photo, color = MaterialTheme.colorScheme.onSurfaceVariant, size = 22.dp)
        Text(
          text = tile.label,
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
  }
}
