package ai.xopc.mobile.ui.main

import org.json.JSONObject

import ai.xopc.mobile.theme.themedCorners
import ai.xopc.mobile.theme.themedGroupItemCorners
import ai.xopc.mobile.theme.CHAT_MESSAGE_WIDTH
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.LocalNoteSemanticColors
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.gateway.ReplaceableMobileTab
import ai.xopc.mobile.gateway.ConversationAgent
import ai.xopc.mobile.gateway.ChatAttachmentStore
import ai.xopc.mobile.gateway.ConversationHistoryScope
import ai.xopc.mobile.gateway.ChatScheduleMutationInput
import ai.xopc.mobile.gateway.ChatScheduleRepository
import ai.xopc.mobile.gateway.ChatScheduleState
import ai.xopc.mobile.gateway.ChatScheduleTriggerResult
import ai.xopc.mobile.gateway.ClarificationCommand
import ai.xopc.mobile.gateway.SecretSubmission

import ai.xopc.mobile.gateway.ComposerPaletteItem
import ai.xopc.mobile.gateway.ProgressTaskEdit

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.provider.Settings
import android.text.format.DateFormat
import android.widget.Toast
import java.net.URI
import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.CapabilityPage
import ai.xopc.mobile.gateway.ConversationSummary
import ai.xopc.mobile.gateway.ConversationTaskChild
import ai.xopc.mobile.gateway.ConversationTaskGroup
import ai.xopc.mobile.gateway.ConversationUnreadItem
import ai.xopc.mobile.gateway.ConversationMedia
import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.GeneratedMediaAccess
import ai.xopc.mobile.gateway.GeneratedMediaItem
import ai.xopc.mobile.gateway.GeneratedMediaKind
import ai.xopc.mobile.gateway.GeneratedMediaScope
import ai.xopc.mobile.playback.MusicPhase
import ai.xopc.mobile.playback.MusicPlayback
import ai.xopc.mobile.playback.MusicTrack
import ai.xopc.mobile.gateway.generatedMediaByReply
import ai.xopc.mobile.gateway.ConversationTarget
import ai.xopc.mobile.gateway.CameraCaptureStore
import ai.xopc.mobile.gateway.CameraTakePictureContract
import ai.xopc.mobile.gateway.ChatAttachment
import ai.xopc.mobile.gateway.TaskWelcomeInfo
import ai.xopc.mobile.gateway.ProjectWelcomeInfo
import ai.xopc.mobile.gateway.NoteMetadataPatch
import ai.xopc.mobile.gateway.NoteAiPreview
import ai.xopc.mobile.gateway.VoiceCallConnection
import ai.xopc.mobile.gateway.ManagedFile
import ai.xopc.mobile.gateway.ManagedFileSpace
import ai.xopc.mobile.gateway.MemoryRepository
import ai.xopc.mobile.gateway.PairingProtocol
import ai.xopc.mobile.gateway.PairingQrScanner
import ai.xopc.mobile.gateway.isBrowserTakeoverTarget
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.ui.draw.alpha
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewmodel.compose.LocalViewModelStoreOwner
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.Image
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.systemGestures
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.TextButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.produceState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.platform.ViewConfiguration
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.foundation.clickable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.zIndex
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import java.time.YearMonth
import java.util.Locale
import java.time.format.DateTimeFormatter
import kotlin.math.roundToInt
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive

@Composable
internal fun ContextDetails(connection: ConnectionUiState, onRetry: () -> Unit,
  onLoadPanel: (String, String, String) -> Unit, onSetDirectory: () -> Unit,
  onAddFile: (ManagedFile) -> Unit, onCreateScope: (String?, String?) -> Unit,
  onLoadReferences: (String, String) -> Unit, onAddReference: (ReferencePickerItem) -> Boolean,
  initialMode: String = "context", initialKind: String = "note",
  onBackToOptions: () -> Unit, onClose: () -> Unit) {
  var mode by remember(connection.selectedConversationId, initialMode) { mutableStateOf(initialMode) }
  var kind by remember(connection.selectedConversationId, initialKind) { mutableStateOf(initialKind) }
  var query by remember(connection.selectedConversationId) { mutableStateOf("") }
  var filePath by remember(connection.selectedConversationId) { mutableStateOf("") }
  var fileAttachmentCount by remember(connection.selectedConversationId) { mutableIntStateOf(-1) }
  val panel = connection.contextPanel
  val summary = connection.context
  val sheetRows = when (mode) {
    "project" -> panel.projects.size + 1
    "environment" -> 2 + if (panel.environment?.worktreeUnavailableReason != null) 1 else 0
    "directory" -> (panel.directories?.entries?.count { it.isDirectory } ?: 0) + 3
    "references" -> 7
    else -> 2 + summary?.sources.orEmpty().size.coerceAtMost(5) +
      (if (summary?.environment != null) 1 else 0) +
      (if (summary?.project == null && summary?.task == null &&
        summary?.workingDirectoryLocked != true) 1 else 0)
  }
  val desiredHeight = when (mode) {
    "environment" -> if (panel.environment?.worktreeUnavailableReason != null) 336.dp else 272.dp
    "project" -> (132 + sheetRows * 68).dp.coerceIn(240.dp, 620.dp)
    "directory" -> (140 + sheetRows * 56).dp.coerceIn(300.dp, 620.dp)
    "references" -> 620.dp
    else -> if (connection.contextLoading || summary == null) 300.dp
      else (132 + sheetRows * 64).dp.coerceIn(280.dp, 620.dp)
  }
  val sheetHeight = minOf(desiredHeight, LocalConfiguration.current.screenHeightDp.dp * 0.84f)
  fun choose(next: String) {
    mode = next
    if (next == "project" || next == "environment") onLoadPanel(next, "", "")
    if (next == "directory") onLoadPanel(next, summary?.effectiveWorkspacePath.orEmpty(), "")
    if (next == "references") { kind = "note"; query = ""; onLoadReferences("note", "") }
  }
  LaunchedEffect(mode, kind, query, filePath) {
    if (mode == "references") {
      delay(250)
      if (kind == "file") onLoadPanel("files", filePath, query)
      else onLoadReferences(kind, query)
    }
  }
  LaunchedEffect(panel.mode, panel.saving) {
    if (mode == "directory" && panel.mode.isBlank() && !panel.saving) mode = "context"
  }
  LaunchedEffect(connection.draftAttachments.size, panel.saving) {
    if (fileAttachmentCount >= 0 && !panel.saving &&
      connection.draftAttachments.size > fileAttachmentCount) onClose()
  }
  BackHandler {
    if (mode != "context") mode = "context" else onBackToOptions()
  }
  Column(modifier = Modifier.fillMaxWidth().height(sheetHeight)
    .padding(start = 24.dp, end = 24.dp, top = 8.dp, bottom = 24.dp),
    verticalArrangement = Arrangement.spacedBy(12.dp)) {
    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
      Text(stringResource(R.string.assistant_context), modifier = Modifier.weight(1f),
        style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
      TextButton(onClick = onClose, modifier = Modifier.testTag("context-close")) {
        Text("×", style = MaterialTheme.typography.headlineMedium)
      }
    }
    if (mode == "references") {
      Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        listOf("note" to R.string.tab_notes, "task" to R.string.progress_tasks,
          "file" to R.string.notes_files).forEach { (value, label) ->
          TextButton(onClick = { kind = value; query = ""; filePath = "" },
            modifier = Modifier.weight(1f).testTag("context-reference-kind-$value")) {
            Text(stringResource(label), color = if (kind == value) MaterialTheme.colorScheme.primary
              else MaterialTheme.colorScheme.onSurfaceVariant)
          }
        }
      }
      OutlinedTextField(query, onValueChange = { if (it.length <= 4096) query = it },
        label = { Text(stringResource(R.string.assistant_reference_search)) },
        singleLine = true, modifier = Modifier.fillMaxWidth().testTag("context-reference-search"))
      if (kind == "file" && filePath.isNotBlank()) TextButton(onClick = {
        filePath = filePath.substringBeforeLast('/', "")
      }) { Text("‹ $filePath", maxLines = 1, overflow = TextOverflow.Ellipsis) }
      if (kind != "file" && connection.draftRefs.size >= 5) Text(
        stringResource(R.string.assistant_reference_limit), color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    val busy = if (mode == "context") connection.contextLoading else if (mode == "references" && kind != "file")
      connection.referencePicker.loading else panel.loading || panel.saving
    val failed = if (mode == "context") connection.contextError else if (mode == "references" && kind != "file")
      connection.referencePicker.error else panel.error
    if (busy) BrandLoadingPanel(modifier = Modifier.testTag("context-loading"))
    if (failed) {
      Text(stringResource(R.string.assistant_context_error), color = MaterialTheme.colorScheme.error)
      TextButton(onClick = {
        when (mode) {
          "context" -> onRetry()
          "references" -> if (kind == "file") onLoadPanel("files", filePath, query)
            else onLoadReferences(kind, query)
          "directory" -> onLoadPanel("directory", panel.directories?.currentPath.orEmpty(), "")
          else -> onLoadPanel(mode, "", "")
        }
      }, modifier = Modifier.testTag("context-retry")) { Text(stringResource(R.string.assistant_context_retry)) }
    }
    LazyColumn(modifier = Modifier.weight(1f).fillMaxWidth(),
      verticalArrangement = Arrangement.spacedBy(8.dp)) {
      when (mode) {
        "context" -> if (summary != null) {
          item { Text(stringResource(R.string.assistant_context_hint),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
          item { ContextRow(summary.project?.title ?: stringResource(R.string.assistant_context_none),
            summary.task?.title.orEmpty(), "context-project", iconRes = R.drawable.action_folder) {
            choose("project")
          } }
          summary.environment?.let { environment -> item {
            ContextRow(if (environment.kind == "managed_worktree") "Worktree" else "Local",
              listOf(environment.rootPath, environment.branch.orEmpty()).filter(String::isNotBlank)
                .joinToString("\n"), "context-environment", iconRes = R.drawable.material_desktop_windows) {
              choose(if (summary.project != null) "environment" else "directory")
            }
          } }
          if (summary.project == null && summary.task == null && !summary.workingDirectoryLocked) item {
            ContextRow(stringResource(R.string.assistant_context_change_directory), "", "context-directory") {
              choose("directory")
            }
          }
          items(summary.sources, key = { it.id }) { source ->
            ContextRow(source.title.ifBlank { source.id }, if (source.unavailable)
              stringResource(R.string.assistant_context_unavailable) else "", "context-source-${source.id}",
              enabled = false, navigable = false, iconRes = R.drawable.tab_notes) {}
          }
          if (summary.sourcesHasMore) item { Text(stringResource(R.string.assistant_context_more_sources)) }
          item { ContextRow(stringResource(R.string.assistant_reference_title), "", "context-add-reference") {
            choose("references")
          } }
        }
        "project" -> {
          item { ContextRow(stringResource(R.string.assistant_context_none), "", "context-project-none") {
            if (summary?.project == null) onClose() else { onCreateScope(null, null); onClose() }
          } }
          items(panel.projects, key = { it.id }) { project ->
            ContextRow((if (summary?.project?.id == project.id) "✓ " else "") + project.name,
              project.description, "context-project-${project.id}") {
              if (summary?.project?.id == project.id) onClose()
              else { onCreateScope(project.id, null); onClose() }
            }
          }
        }
        "environment" -> {
          item { ContextRow("Local", "", "context-local", iconRes = R.drawable.action_folder,
            enabled = panel.environment?.localAvailable == true) {
            onCreateScope(summary?.project?.id, "local_checkout"); onClose()
          } }
          item { ContextRow("Worktree", panel.environment?.worktreeUnavailableReason.orEmpty(),
            "context-worktree", iconRes = R.drawable.action_folder,
            enabled = panel.environment != null &&
              panel.environment.worktreeUnavailableReason == null) {
            onCreateScope(summary?.project?.id, "managed_worktree"); onClose()
          } }
        }
        "directory" -> {
          panel.directories?.let { page ->
            item { Text(page.currentPath, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            page.parentPath?.let { parent -> item { ContextRow("↑", parent, "context-directory-parent") {
              onLoadPanel("directory", parent, "")
            } } }
            items(page.entries.filter { it.isDirectory }, key = { it.absolutePath }) { entry ->
              ContextRow(entry.name, entry.absolutePath, "context-directory-${entry.name}") {
                onLoadPanel("directory", entry.absolutePath, "")
              }
            }
          }
        }
        "references" -> if (kind == "file") {
          items(panel.files, key = { it.id }) { file ->
            ContextRow(file.name, file.relativePath, "context-file-${file.id}",
              enabled = !panel.saving && connection.draftAttachments.none {
                it.workspaceRelativePath == file.relativePath
              }) {
              if (file.kind == "directory") filePath = file.relativePath
              else { fileAttachmentCount = connection.draftAttachments.size; onAddFile(file) }
            }
          }
        } else {
          items(connection.referencePicker.items, key = { it.kind + it.id }) { ref ->
            ContextRow(ref.title, ref.description, "context-reference-${ref.kind}-${ref.id}",
              enabled = connection.draftRefs.size < 5 &&
                connection.draftRefs.none { it.kind == ref.kind && it.sourceId == ref.id }) {
              if (onAddReference(ref)) onClose()
            }
          }
        }
      }
    }
    if (mode == "directory" && panel.directories?.currentPath?.isNotBlank() == true &&
      summary?.workingDirectoryLocked != true) Button(onClick = onSetDirectory,
      enabled = !panel.loading && !panel.saving,
      modifier = Modifier.fillMaxWidth().testTag("context-use-directory")) {
      Text(stringResource(R.string.assistant_context_use_directory))
    }
  }
}

@Composable
internal fun SessionFilesDetails(panel: ContextPanelUiState,
  onLoadPanel: (String, String, String) -> Unit,
  onLoadContent: suspend (String) -> ByteArray, onClose: () -> Unit) {
  var path by remember { mutableStateOf("") }
  var query by remember { mutableStateOf("") }
  var selected by remember { mutableStateOf<ManagedFile?>(null) }
  val content by produceState<ByteArray?>(initialValue = null, selected?.id) {
    value = null
    val file = selected ?: return@produceState
    value = try { onLoadContent(file.id) }
      catch (error: CancellationException) { throw error }
      catch (_: Exception) { byteArrayOf() }
  }
  BackHandler(enabled = selected != null || path.isNotBlank()) {
    if (selected != null) selected = null
    else {
      path = path.substringBeforeLast('/', "")
      onLoadPanel("files", path, query)
    }
  }
  Column(modifier = Modifier.fillMaxWidth().fillMaxHeight(0.9f)
    .padding(vertical = 8.dp),
    verticalArrangement = Arrangement.spacedBy(12.dp)) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(horizontal = XopcDesignTokens.SheetPaddingX),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Text(stringResource(R.string.assistant_session_files),
        style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold,
        modifier = Modifier.weight(1f))
      TextButton(onClick = onClose) { Text("×") }
    }
    if (selected == null) {
      Column(
        modifier = Modifier.fillMaxWidth().weight(1f).padding(horizontal = XopcDesignTokens.SheetPaddingX),
        verticalArrangement = Arrangement.spacedBy(12.dp),
      ) {
      OutlinedTextField(query, onValueChange = { query = it.take(4096) },
        modifier = Modifier.fillMaxWidth().testTag("session-files-search"),
        label = { Text(stringResource(R.string.assistant_reference_search)) },
        singleLine = true, keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { onLoadPanel("files", path, query) }))
      Text(if (path.isBlank()) stringResource(R.string.assistant_session_files) else path,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = 1, overflow = TextOverflow.Ellipsis)
      if (panel.loading) BrandLoadingPanel(modifier = Modifier.testTag("session-files-loading"))
      if (panel.error) {
        Text(stringResource(R.string.assistant_context_error), color = MaterialTheme.colorScheme.error)
        TextButton(onClick = { onLoadPanel("files", path, query) }, enabled = !panel.loading,
          modifier = Modifier.testTag("session-files-retry")) {
          Text(stringResource(R.string.assistant_context_retry))
        }
      }
      LazyColumn(modifier = Modifier.weight(1f),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (!panel.loading && !panel.error && panel.files.isEmpty()) item {
          Text(stringResource(R.string.notes_files_empty),
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        items(panel.files, key = { it.id }) { file ->
          ContextRow(file.name, file.relativePath, "session-file-${file.id}",
            iconRes = if (file.kind == "directory") R.drawable.action_folder else R.drawable.tab_notes) {
            if (file.kind == "directory") {
              path = file.relativePath
              onLoadPanel("files", path, query)
            } else selected = file
          }
        }
      }
      }
    } else {
      val file = selected!!
      Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = XopcDesignTokens.SheetPaddingX),
        verticalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        Text(file.name, style = MaterialTheme.typography.titleMedium)
        Text(file.relativePath, style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant)
      }
      if (content == null) BrandLoadingPanel(modifier = Modifier.testTag("session-file-loading"))
      else if (content!!.isEmpty()) Text(
        stringResource(R.string.notes_file_preview_unavailable),
        modifier = Modifier.padding(horizontal = XopcDesignTokens.SheetPaddingX),
      )
      else if (isBitmapPreview(file.name, file.mimeType)) {
        val bytes = content!!
        val decoded by produceState<Pair<Boolean, Bitmap?>>(false to null, bytes) {
          value = true to withContext(Dispatchers.Default) { decodeChatThumbnail(bytes, 2048) }
        }
        val bitmap = decoded.second
        if (!decoded.first) BrandLoadingPanel(modifier = Modifier.testTag("session-file-loading"))
        else if (bitmap != null) Image(bitmap.asImageBitmap(), file.name,
          modifier = Modifier.fillMaxWidth().weight(1f).testTag("session-file-image"),
          contentScale = ContentScale.Fit)
        else Text(
          stringResource(R.string.notes_file_preview_unavailable),
          modifier = Modifier.padding(horizontal = XopcDesignTokens.SheetPaddingX),
        )
      } else FilePreviewContent(file.name, file.mimeType, content!!,
        modifier = Modifier.fillMaxWidth().weight(1f).testTag("session-file-preview"))
    }
  }
}

@Composable
internal fun ContextRow(title: String, subtitle: String, tag: String, enabled: Boolean = true,
  iconRes: Int? = null, compact: Boolean = false, navigable: Boolean = true,
  flat: Boolean = false, showChevron: Boolean = true,
  onClick: () -> Unit) {
  TextButton(onClick = onClick, enabled = enabled,
    modifier = Modifier.fillMaxWidth().heightIn(min = if (compact) 52.dp else 64.dp)
      .background(if (flat) Color.Transparent else MaterialTheme.colorScheme.surface,
        RoundedCornerShape(if (compact) 12.dp else 14.dp))
      .testTag(tag), contentPadding = PaddingValues(horizontal = if (compact) 12.dp else 16.dp,
      vertical = if (compact) 6.dp else 12.dp)) {
    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(if (compact) 10.dp else 12.dp)) {
      if (iconRes != null) Icon(painterResource(iconRes), contentDescription = null,
        modifier = Modifier.size(if (compact) 20.dp else 23.dp),
        tint = MaterialTheme.colorScheme.onSurfaceVariant)
      Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(title, color = MaterialTheme.colorScheme.onSurface,
          style = if (compact && flat) MaterialTheme.typography.bodyMedium.copy(fontSize = 15.sp, lineHeight = 21.sp)
            else if (compact) MaterialTheme.typography.bodyMedium else MaterialTheme.typography.bodyLarge,
          fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (subtitle.isNotBlank()) Text(subtitle, style = if (flat)
          MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp, lineHeight = 18.sp)
          else MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2,
          overflow = TextOverflow.Ellipsis)
      }
      if (navigable && showChevron) ActionIcon(R.drawable.action_chevron_right, color = MaterialTheme.colorScheme.onSurfaceVariant, size = 16.dp)
    }
  }
}


@Composable
internal fun ReferencePickerSheetContent(
  connection: ConnectionUiState,
  referenceKind: String,
  referenceQuery: String,
  onReferenceKindChange: (String?) -> Unit,
  onReferenceQueryChange: (String) -> Unit,
  onLoadContextPanel: (String, String, String) -> Unit,
  onAddContextFile: (ManagedFile) -> Unit,
  onLoadReferences: (String, String) -> Unit,
  onAddDraftRef: (ReferencePickerItem) -> Boolean,
) {
  var filePath by remember(connection.selectedConversationId) { mutableStateOf("") }
  var fileAttachmentCount by remember { mutableIntStateOf(-1) }
  val panel = connection.contextPanel
  LaunchedEffect(referenceKind, referenceQuery, filePath) {
    if (referenceKind == "file") {
      if (referenceQuery.isNotEmpty()) delay(250)
      onLoadContextPanel("files", filePath, referenceQuery)
    }
  }
  LaunchedEffect(connection.draftAttachments.size, panel.saving) {
    if (fileAttachmentCount >= 0 && !panel.saving &&
      connection.draftAttachments.size > fileAttachmentCount) onReferenceKindChange(null)
  }
  val referenceOptions = listOf(
    "note" to R.string.assistant_action_reference_note,
    "task" to R.string.assistant_action_reference_task,
    "file" to R.string.assistant_action_reference_file,
  ).map { (kind, label) -> SegmentOption(kind, stringResource(label), "assistant-reference-tab-$kind") }
  val referenceMotionAllowed = rememberMotionAllowed()
  val referenceScope = rememberCoroutineScope()
  val referencePager = androidx.compose.foundation.pager.rememberPagerState(
    initialPage = referenceOptions.indexOfFirst { it.value == referenceKind }.coerceAtLeast(0),
    pageCount = { referenceOptions.size },
  )
  val latestReferenceKind by rememberUpdatedState(referenceKind)
  fun selectReferenceKind(kind: String) {
    if (kind == referenceKind) return
    filePath = ""
    onReferenceQueryChange("")
    onReferenceKindChange(kind)
    val target = referenceOptions.indexOfFirst { it.value == kind }
    if (target >= 0 && referencePager.currentPage != target) {
      referenceScope.launch {
        if (xopcPagerAnimated(referenceMotionAllowed, target - referencePager.currentPage)) referencePager.animateScrollToPage(target)
        else referencePager.scrollToPage(target)
      }
    }
  }
  LaunchedEffect(referencePager) {
    androidx.compose.runtime.snapshotFlow { referencePager.settledPage }.collect { index ->
      val target = referenceOptions.getOrNull(index)?.value ?: return@collect
      if (target != latestReferenceKind) {
        filePath = ""
        onReferenceQueryChange("")
        onReferenceKindChange(target)
      }
    }
  }
  LaunchedEffect(referenceKind) {
    val target = referenceOptions.indexOfFirst { it.value == referenceKind }
    if (target >= 0 && referencePager.currentPage != target) {
      if (xopcPagerAnimated(referenceMotionAllowed, target - referencePager.currentPage)) referencePager.animateScrollToPage(target)
      else referencePager.scrollToPage(target)
    }
  }
  Column(modifier = Modifier.fillMaxWidth().fillMaxHeight(0.85f).padding(horizontal = 20.dp, vertical = 12.dp),
    verticalArrangement = Arrangement.spacedBy(8.dp)) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
      Text(stringResource(R.string.assistant_reference_title), style = MaterialTheme.typography.titleMedium,
        modifier = Modifier.weight(1f))
      TextButton(onClick = { onReferenceKindChange(null) }, enabled = !panel.saving) { Text(stringResource(R.string.assistant_close)) }
    }
    SegmentedTabs(
      referenceOptions,
      referenceKind, ::selectReferenceKind,
      enabled = !panel.saving, swipeToSelect = true, pager = referencePager,
    )
    OutlinedTextField(value = referenceQuery, onValueChange = { if (it.length <= 4096) onReferenceQueryChange(it) },
      label = { Text(stringResource(R.string.assistant_reference_search)) },
      modifier = Modifier.fillMaxWidth().testTag("assistant-reference-search"), singleLine = true, enabled = !panel.saving)
    if (referenceKind != "file" && connection.draftRefs.size >= 5) Text(stringResource(R.string.assistant_reference_limit),
      style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    androidx.compose.foundation.pager.HorizontalPager(
      state = referencePager,
      modifier = Modifier.weight(1f).fillMaxWidth().testTag("assistant-reference-pager"),
      key = { referenceOptions[it].value },
      userScrollEnabled = !panel.saving,
      flingBehavior = androidx.compose.foundation.pager.PagerDefaults.flingBehavior(referencePager, snapPositionalThreshold = 0.33f),
    ) { pageIndex ->
      val pageKind = referenceOptions[pageIndex].value
      if (pageKind != referenceKind) {
        Box(Modifier.fillMaxSize()) { BrandLoadingPanel(minHeight = 120.dp) }
      } else Column(Modifier.fillMaxSize()) {
        if (pageKind == "file") {
          if (filePath.isNotBlank()) TextButton(onClick = {
            filePath = filePath.substringBeforeLast('/', "")
            onReferenceQueryChange("")
          }, enabled = !panel.saving, modifier = Modifier.testTag("assistant-reference-file-parent")) {
            Text("‹ $filePath", maxLines = 1, overflow = TextOverflow.Ellipsis)
          }
          val matchingFiles = panel.gatewayId == connection.profile?.gatewayId &&
            panel.conversationId == connection.selectedConversationId && panel.mode == "files" &&
            panel.filePath == filePath && panel.fileQuery == referenceQuery
          if (!matchingFiles || panel.loading) BrandLoadingPanel(minHeight = 120.dp)
          else {
            if (panel.error) {
              Text(stringResource(R.string.assistant_reference_error), color = MaterialTheme.colorScheme.error)
              TextButton(onClick = { onLoadContextPanel("files", filePath, referenceQuery) }, enabled = !panel.saving,
                modifier = Modifier.testTag("assistant-reference-retry")) {
                Text(stringResource(R.string.assistant_context_retry))
              }
            }
            if (!panel.error && panel.files.isEmpty()) Text(stringResource(R.string.assistant_reference_empty),
              color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (panel.saving) BrandLoadingPanel(minHeight = 48.dp)
            LazyColumn(Modifier.weight(1f).fillMaxWidth()) {
              items(panel.files, key = { it.id }) { file ->
                val directory = file.kind == "directory"
                val added = connection.draftAttachments.any { it.workspaceRelativePath == file.relativePath }
                ContextRow(file.name, file.relativePath, "assistant-reference-file-${file.id}",
                  iconRes = if (directory) R.drawable.action_folder else R.drawable.tab_notes,
                  enabled = !panel.saving && !connection.sending && !connection.attachmentLoading &&
                    connection.pendingInput == null && (directory || (!added && connection.draftAttachments.size < 10))) {
                  if (directory) { filePath = file.relativePath; onReferenceQueryChange("") }
                  else { fileAttachmentCount = connection.draftAttachments.size; onAddContextFile(file) }
                }
              }
            }
          }
        } else {
          val picker = connection.referencePicker
          val matching = picker.gatewayId == connection.profile?.gatewayId &&
            picker.conversationId == connection.selectedConversationId &&
            picker.kind == pageKind && picker.query == referenceQuery.trim()
          if (!matching || picker.loading) BrandLoadingPanel(minHeight = 120.dp)
          else if (picker.error) {
            Text(stringResource(R.string.assistant_reference_error), color = MaterialTheme.colorScheme.error)
            TextButton(onClick = { onLoadReferences(pageKind, referenceQuery) },
              modifier = Modifier.testTag("assistant-reference-retry")) {
              Text(stringResource(R.string.assistant_context_retry))
            }
          } else if (picker.items.isEmpty()) {
            Text(stringResource(R.string.assistant_reference_empty),
              color = MaterialTheme.colorScheme.onSurfaceVariant)
          } else LazyColumn(modifier = Modifier.weight(1f).fillMaxWidth()) {
            items(picker.items, key = { it.kind + ":" + it.id }) { item ->
              val alreadyAdded = connection.draftRefs.any { it.kind == item.kind && it.sourceId == item.id }
              TextButton(onClick = { if (onAddDraftRef(item)) onReferenceKindChange(null) },
                enabled = !alreadyAdded && connection.draftRefs.size < 5 && !connection.sending &&
                  connection.pendingInput == null,
                modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp)
                  .testTag("assistant-reference-${item.kind}-${item.id}")) {
                Column(modifier = Modifier.fillMaxWidth()) {
                  Text(item.title.ifBlank { stringResource(R.string.notes_untitled) }, maxLines = 1,
                    overflow = TextOverflow.Ellipsis)
                  if (item.description.isNotBlank()) Text(item.description,
                    style = MaterialTheme.typography.bodySmall, maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
              }
            }
          }
        }
      }
    }
  }
}
