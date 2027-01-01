package ai.xopc.mobile.ui.main

import ai.xopc.mobile.theme.themedCorners
import ai.xopc.mobile.theme.themedGroupItemCorners
import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.NoteDetail
import ai.xopc.mobile.gateway.NoteDraft
import ai.xopc.mobile.gateway.NoteMetadataPatch
import ai.xopc.mobile.gateway.NoteAiPreview
import ai.xopc.mobile.gateway.NoteAttachment
import ai.xopc.mobile.gateway.NoteSummary
import ai.xopc.mobile.gateway.ManagedFile
import ai.xopc.mobile.gateway.ManagedFileSpace
import ai.xopc.mobile.gateway.GatewayHttpException
import ai.xopc.mobile.gateway.NoteRecording
import ai.xopc.mobile.gateway.NoteRecordingsGateway
import ai.xopc.mobile.gateway.CameraCaptureStore
import ai.xopc.mobile.gateway.CameraTakePictureContract
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.Manifest
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.media.MediaPlayer
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.background
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.produceState
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.mutableIntStateOf
import java.text.DateFormat
import java.util.Date
import java.io.File

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun NotesScreen(state: NotesUiState, insets: PaddingValues,
  onSearch: (String, String) -> Unit, onLoadMore: () -> Unit, onOpen: (String) -> Unit,
  onNew: () -> Unit = {}, onDraftChange: (String, String) -> Unit = { _, _ -> },
  onSaveDraft: () -> Unit = {}, onCreatedHandled: (String) -> Unit = {},
  onOpenDraft: (String) -> Unit = {}, onEditNote: () -> Unit = {},
  onResolveConflict: (Boolean) -> Unit = {},
  onMetadataChange: (NoteMetadataPatch) -> Unit = {},
  onLoadHistory: () -> Unit = {}, onLoadSnapshot: (Long) -> Unit = {},
  onRestoreSnapshot: () -> Unit = {}, onRestorationHandled: (String) -> Unit = {},
  onDeleteNote: () -> Unit = {}, onDeletionHandled: (String) -> Unit = {},
  onShareNote: () -> Unit = {}, onDismissShare: () -> Unit = {},
  onAiPreview: suspend (String) -> NoteAiPreview = { throw IllegalStateException("AI_UNAVAILABLE") },
  onApplyAi: (NoteAiPreview) -> Unit = {},
  onApplyAiAppend: (NoteAiPreview) -> Unit = {},
  onSaveAiAsNew: suspend (NoteAiPreview) -> String = { throw IllegalStateException("AI_UNAVAILABLE") },
  onAppendNoteTimestamp: (String, String) -> Unit = { _, _ -> },
  onUpdateNoteItemMetadata: (String, NoteMetadataPatch) -> Unit = { _, _ -> },
  onDeleteNoteItem: (String) -> Unit = {},
  onContinueChat: suspend (String, String?) -> String = { _, _ -> throw IllegalStateException("CHAT_UNAVAILABLE") },
  onOpenChat: (String) -> Unit = {},
  onAttachFile: suspend (Uri) -> Unit = { throw IllegalStateException("MEDIA_UNAVAILABLE") },
  onAttachVoice: suspend (ByteArray, Int) -> Unit = { _, _ ->
    throw IllegalStateException("MEDIA_UNAVAILABLE")
  },
  onLoadAttachment: suspend (String, String) -> ByteArray = { _, _ -> byteArrayOf() },
  onToggleTask: (Int, Boolean) -> Unit = { _, _ -> },
  onInsertBlockChange: (Int) -> Unit = {},
  onNoteFileSpaces: suspend () -> List<ManagedFileSpace> = { emptyList() },
  onNoteFiles: suspend (String?, String, String) -> List<ManagedFile> = { _, _, _ -> emptyList() },
  onNoteFileContent: suspend (String) -> ByteArray = { byteArrayOf() },
  onUploadSpaceFile: (suspend (String, String, String, Uri, String?) -> ManagedFile)? = null,
  noteRecordings: NoteRecordingsGateway? = null,
  onExit: (() -> Unit)? = null,
  initialNoteId: String? = null,
  initialProjectDraft: Boolean = false,
  initialEditorOpen: Boolean = initialProjectDraft,
  initialVoiceCapture: Boolean = false,
  initialFileBrowser: Boolean = false,
  onOpenSidebar: (() -> Unit)? = null,
  bottomChromeInset: Dp = 0.dp,
  scrollToTopRevision: Int = 0,
  dockSearchQuery: String? = null,
  onSearchOpenChange: (Boolean) -> Unit = {},
  searchDismissRevision: Int = 0,
  onNavigateRoute: ((MobileRoute) -> Unit)? = null,
  sidebarGesture: Modifier = Modifier,
  isTabActive: Boolean = true,
  onDiscardEmptyDraft: () -> Unit = {}) {
  val context = LocalContext.current
  val configuration = LocalConfiguration.current
  val isChinese = remember(configuration) {
    configuration.locales[0]?.language?.startsWith("zh", ignoreCase = true) == true
  }
  val focusManager = LocalFocusManager.current
  val keyboard = LocalSoftwareKeyboardController.current
  val lifecycleOwner = LocalLifecycleOwner.current
  val scope = rememberCoroutineScope()
  val editorController = remember(state.gatewayId) { NoteRichEditorController() }
  var initialEditorFocusBlock by remember(state.gatewayId) { mutableIntStateOf(0) }
  var initialEditorFocusAtEnd by remember(state.gatewayId) { mutableStateOf(false) }
  var readingToolsOpen by rememberSaveable(state.gatewayId) { mutableStateOf(false) }
  var attachmentSheetOpen by rememberSaveable(state.gatewayId) { mutableStateOf(false) }
  var attachmentBusy by remember(state.gatewayId) { mutableStateOf(false) }
  var attachmentError by remember(state.gatewayId) { mutableStateOf(false) }
  val noteVoice = remember(state.gatewayId) { VoiceMemoRecorder(context) }
  DisposableEffect(noteVoice) { onDispose { noteVoice.cancel() } }
  DisposableEffect(lifecycleOwner, noteVoice) {
    val observer = LifecycleEventObserver { _, event ->
      if (event == Lifecycle.Event.ON_STOP &&
        (noteVoice.phase == "recording" || noteVoice.phase == "paused"))
        noteVoice.stopRecording()
    }
    lifecycleOwner.lifecycle.addObserver(observer)
    onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
  }
  var noteVoiceBusy by remember(state.gatewayId) { mutableStateOf(false) }
  var noteVoiceElapsed by remember(state.gatewayId) { mutableStateOf(0) }
  LaunchedEffect(noteVoice.phase) {
    while (noteVoice.phase == "recording") {
      noteVoiceElapsed = noteVoice.elapsedSeconds
      delay(500)
    }
  }
  val noteVoicePermission = rememberLauncherForActivityResult(
    ActivityResultContracts.RequestPermission()) { granted ->
    if (granted) noteVoice.start() else attachmentError = true
  }
  var previewAttachment by remember(state.gatewayId) { mutableStateOf<NoteAttachment?>(null) }
  fun attach(uri: Uri?) {
    attachmentSheetOpen = false
    if (uri == null) return
    onInsertBlockChange(editorController.activeBlockIndex)
    scope.launch {
      attachmentBusy = true; attachmentError = false
      runCatching { onAttachFile(uri) }.onFailure { attachmentError = true }
      attachmentBusy = false
    }
  }
  val photoPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia(), ::attach)
  val filePicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument(), ::attach)
  var noteCameraUri by rememberSaveable(state.gatewayId) { mutableStateOf<String?>(null) }
  val noteCameraPicker = rememberLauncherForActivityResult(CameraTakePictureContract()) { saved ->
    val uri = noteCameraUri?.let(Uri::parse)
    noteCameraUri = null
    if (uri != null) {
      if (saved) attach(uri) else CameraCaptureStore.discard(context, uri)
    }
  }
  fun launchNoteCamera() {
    var uri: Uri? = null
    try {
      uri = CameraCaptureStore.create(context)
      noteCameraUri = uri.toString()
      noteCameraPicker.launch(uri)
    } catch (_: Exception) {
      uri?.let { CameraCaptureStore.discard(context, it) }
      noteCameraUri = null
      xopcShowToast(context, R.string.camera_capture_error)
    }
  }
  val noteCameraPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
    if (granted) launchNoteCamera() else xopcShowToast(context, R.string.camera_capture_error)
  }
  val uriHandler = LocalUriHandler.current
  var localQuery by rememberSaveable(state.gatewayId) { mutableStateOf(state.search) }
  val query = dockSearchQuery ?: localQuery
  val notesListState = rememberLazyListState()
  var searchOpen by rememberSaveable(state.gatewayId) { mutableStateOf(false) }
  fun collapseSearchKeepingFilter() {
    focusManager.clearFocus(force = true)
    keyboard?.hide()
    if (localQuery.isBlank()) localQuery = ""
    searchOpen = false
  }
  fun closeSearchAndClear() {
    focusManager.clearFocus(force = true)
    keyboard?.hide()
    localQuery = ""
    searchOpen = false
  }
  fun clearSearchFilter() {
    localQuery = ""
  }
  LaunchedEffect(query, state.gatewayId) {
    if (query.trim() != state.search) {
      delay(250)
      onSearch(query.trim(), state.status)
    }
  }
  var selectedId by rememberSaveable(state.gatewayId) { mutableStateOf(initialNoteId) }
  var voiceCapture by rememberSaveable(state.gatewayId) { mutableStateOf(initialVoiceCapture) }
  var voiceCaptureNoteId by rememberSaveable(state.gatewayId) { mutableStateOf(initialNoteId) }
  var recordings by remember(state.gatewayId, selectedId) { mutableStateOf<List<NoteRecording>>(emptyList()) }
  var selectedRecordingId by remember(state.gatewayId, selectedId) { mutableStateOf<String?>(null) }
  var pendingRecordingSeek by remember(state.gatewayId, selectedId) { mutableStateOf<Pair<String, Long>?>(null) }
  var pendingRecordingSeekVersion by remember(state.gatewayId, selectedId) { mutableIntStateOf(0) }
  var recordingsRevision by remember(state.gatewayId, selectedId) { mutableIntStateOf(0) }
  var suggestionsDismissed by remember(state.gatewayId, selectedId) { mutableStateOf(false) }
  val voiceScope = state.gatewayId
  LaunchedEffect(voiceScope, selectedId, recordingsRevision, noteRecordings) {
    val id = selectedId ?: return@LaunchedEffect
    val gatewayId = voiceScope ?: return@LaunchedEffect
    val access = noteRecordings ?: return@LaunchedEffect
    try {
      val fetched = access.list(gatewayId, id)
      recordings = fetched
      if (selectedRecordingId == null || fetched.none { it.id == selectedRecordingId }) {
        selectedRecordingId = fetched.lastOrNull()?.id
      }
    } catch (error: kotlinx.coroutines.CancellationException) {
      throw error
    } catch (_: Exception) {
      // Keep the note body readable even when recordings fail to refresh.
    }
  }
  val detailScroll = key(state.gatewayId, selectedId) { rememberScrollState() }
  var editorOpen by rememberSaveable(state.gatewayId) { mutableStateOf(initialEditorOpen) }
  var fileBrowserOpen by rememberSaveable(state.gatewayId) { mutableStateOf(initialFileBrowser) }
  LaunchedEffect(scrollToTopRevision) {
    if (scrollToTopRevision > 0 && selectedId == null && !editorOpen && !fileBrowserOpen && !voiceCapture) {
      notesListState.animateScrollToItem(0)
    }
  }
  var fileSpaceId by rememberSaveable(state.gatewayId) { mutableStateOf<String?>(null) }
  var filePath by rememberSaveable(state.gatewayId) { mutableStateOf("") }
  var fileSearch by rememberSaveable(state.gatewayId) { mutableStateOf("") }
  var fileSearchOpen by rememberSaveable(state.gatewayId) { mutableStateOf(false) }
  var pendingExternalUrl by remember(state.gatewayId) { mutableStateOf<String?>(null) }
  var selectedFile by remember(state.gatewayId) { mutableStateOf<ManagedFile?>(null) }
  var fileRefreshRevision by rememberSaveable(state.gatewayId) { mutableStateOf(0) }
  var fileSpaces by remember(state.gatewayId) { mutableStateOf<List<ManagedFileSpace>>(emptyList()) }
  var recentFileItems by remember(state.gatewayId) { mutableStateOf<List<ManagedFile>?>(null) }
  var folderItems by remember(state.gatewayId, fileSpaceId, filePath) { mutableStateOf<List<ManagedFile>>(emptyList()) }
  var fileContent by remember(state.gatewayId, selectedFile?.id) { mutableStateOf<ByteArray?>(null) }
  var fileContentLoading by remember(state.gatewayId, selectedFile?.id) {
    mutableStateOf(selectedFile?.let {
      previewFileKind(it.name, it.mimeType) != PreviewFileKind.BINARY || isBitmapPreview(it.name, it.mimeType)
    } == true)
  }
  var filesLoading by remember(state.gatewayId, fileSpaceId, filePath) { mutableStateOf(true) }
  var filesError by remember(state.gatewayId, fileSpaceId, filePath) { mutableStateOf(false) }
  var uploadTarget by rememberSaveable(state.gatewayId) { mutableStateOf<Pair<String, String>?>(null) }
  var uploadBusy by remember(state.gatewayId) { mutableStateOf(false) }
  var uploadIssue by remember(state.gatewayId) { mutableStateOf(0) }
  var conflictUri by rememberSaveable(state.gatewayId) { mutableStateOf<Uri?>(null) }
  var replacementName by rememberSaveable(state.gatewayId) { mutableStateOf("") }
  fun uploadFile(uri: Uri, name: String?) {
    val (space, directory) = uploadTarget ?: return
    val gatewayId = state.gatewayId ?: return
    val upload = onUploadSpaceFile ?: return
    if (uploadBusy || !fileBrowserOpen || fileSpaceId != space || filePath != directory ||
      fileSpaces.none { it.id == space && it.writable }) return
    uploadBusy = true
    uploadIssue = 0
    scope.launch {
      try {
        upload(gatewayId, space, directory, uri, name)
        conflictUri = null
        fileSearch = ""
        fileRefreshRevision++
      } catch (error: kotlinx.coroutines.CancellationException) { throw error }
      catch (error: Exception) {
        if (error is GatewayHttpException && error.status == 409) {
          conflictUri = uri
          replacementName = name.orEmpty()
        } else {
          conflictUri = null
          uploadIssue = if (error.message == "UPLOAD_LIMIT_32_MB") R.string.file_space_upload_limit else R.string.file_space_upload_failed
        }
      } finally { uploadBusy = false }
    }
  }
  val uploadPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) {
    if (it != null) uploadFile(it, null)
  }
  LaunchedEffect(fileBrowserOpen, fileSpaceId, filePath, fileSearch, fileRefreshRevision, state.gatewayId) {
    if (!fileBrowserOpen) return@LaunchedEffect
    val trimmedSearch = fileSearch.trim()
    if (trimmedSearch.isNotEmpty()) delay(250)
    filesLoading = true
    filesError = false
    try {
      if (fileSpaceId == null && trimmedSearch.isEmpty()) {
        try {
          val spaces = onNoteFileSpaces()
          coroutineContext.ensureActive()
          fileSpaces = spaces
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
          throw cancelled
        } catch (_: Exception) {
          filesError = true
        }
      }
      val files = onNoteFiles(fileSpaceId, filePath, trimmedSearch)
      coroutineContext.ensureActive()
      if (fileSpaceId == null) recentFileItems = files else folderItems = files
    } catch (cancelled: kotlinx.coroutines.CancellationException) {
      throw cancelled
    } catch (_: Exception) {
      filesError = true
    } finally {
      coroutineContext.ensureActive()
      filesLoading = false
    }
  }
  LaunchedEffect(state.gatewayId, selectedFile?.id) {
    val file = selectedFile ?: return@LaunchedEffect
    if (!fileContentLoading) return@LaunchedEffect
    try {
      val bytes = onNoteFileContent(file.id)
      coroutineContext.ensureActive()
      fileContent = bytes
    } catch (cancelled: kotlinx.coroutines.CancellationException) {
      throw cancelled
    } catch (_: Exception) {
      fileContent = null
    } finally {
      fileContentLoading = false
    }
  }
  var moreOpen by rememberSaveable(state.gatewayId) { mutableStateOf(false) }
  var aiOpen by rememberSaveable(state.gatewayId) { mutableStateOf(false) }
  var aiInstruction by rememberSaveable(state.gatewayId) { mutableStateOf("") }
  var aiPreview by remember(state.gatewayId) { mutableStateOf<NoteAiPreview?>(null) }
  var aiBusy by remember(state.gatewayId) { mutableStateOf(false) }
  var aiError by remember(state.gatewayId) { mutableStateOf(false) }
  var chatBusy by remember(state.gatewayId) { mutableStateOf(false) }
  var tagsOpen by rememberSaveable(state.gatewayId) { mutableStateOf(false) }
  var historyOpen by rememberSaveable(state.gatewayId) { mutableStateOf(false) }
  var restoreConfirmOpen by rememberSaveable(state.gatewayId) { mutableStateOf(false) }
  var deleteConfirmOpen by rememberSaveable(state.gatewayId) { mutableStateOf(false) }
  var historyTimestamp by rememberSaveable(state.gatewayId) { mutableStateOf<Long?>(null) }
  var selectedTags by rememberSaveable(state.gatewayId) { mutableStateOf<List<String>>(emptyList()) }
  var tagsText by rememberSaveable(state.gatewayId) { mutableStateOf("") }
  val pendingInputTags = parseNoteTagTokens(tagsText)
  val parsedTags = (selectedTags + pendingInputTags).distinct()
  val tagsValid = parsedTags.size <= 100 && parsedTags.all { it.length <= 512 }
  fun commitTagInput() {
    val tokens = parseNoteTagTokens(tagsText)
    if (tokens.isNotEmpty() && tagsValid) {
      selectedTags = (selectedTags + tokens).distinct()
      tagsText = ""
    }
  }
  val closeEditor = {
    val draft = state.draft
    if (draft == null || draft.isBlankLocalDraft()) {
      if (draft != null) onDiscardEmptyDraft()
      if ((initialProjectDraft || initialEditorOpen) && onExit != null) onExit() else editorOpen = false
    }
    else onSaveDraft()
  }
  val closeNote = {
    if ((initialProjectDraft || initialEditorOpen || initialVoiceCapture ||
        (initialNoteId != null && selectedId == initialNoteId)) && onExit != null) onExit()
    else selectedId = null
  }
  val collapseFileSearch = {
    focusManager.clearFocus(force = true)
    keyboard?.hide()
    if (fileSearch.isBlank()) fileSearch = ""
    fileSearchOpen = false
  }
  val closeFileSearch = {
    focusManager.clearFocus(force = true)
    keyboard?.hide()
    fileSearch = ""
    fileSearchOpen = false
  }
  val closeFile = {
    when {
      uploadBusy -> Unit
      fileSearchOpen -> closeFileSearch()
      selectedFile != null -> selectedFile = null
      fileSearch.isNotBlank() -> fileSearch = ""
      filePath.isNotEmpty() -> filePath = filePath.substringBeforeLast('/', "")
      fileSpaceId != null -> fileSpaceId = null
      initialFileBrowser && onExit != null -> onExit()
      else -> fileBrowserOpen = false
    }
  }
  BackHandler(enabled = isTabActive && (editorOpen || selectedId != null)) {
    if (editorOpen) closeEditor() else closeNote()
  }
  BackHandler(enabled = isTabActive && fileBrowserOpen, onBack = closeFile)
  LaunchedEffect(state.createdNoteId) {
    if (state.createdNoteId != null) {
      editorOpen = false
      selectedId = state.createdNoteId
      onCreatedHandled(state.createdNoteId)
    }
  }
  LaunchedEffect(editorOpen) {
    if (!editorOpen) {
      initialEditorFocusAtEnd = false
      initialEditorFocusBlock = 0
    }
  }
  LaunchedEffect(state.restoredSnapshotId) {
    val id = state.restoredSnapshotId
    if (id != null) {
      historyOpen = false
      restoreConfirmOpen = false
      initialEditorFocusAtEnd = false
      initialEditorFocusBlock = 0
      editorOpen = true
      selectedId = id
      onRestorationHandled(id)
    }
  }
  LaunchedEffect(state.deletedNoteId) {
    val id = state.deletedNoteId
    if (id != null) {
      moreOpen = false
      deleteConfirmOpen = false
      editorOpen = false
      if (selectedId == id) closeNote()
      onDeletionHandled(id)
    }
  }
  LaunchedEffect(editorOpen, state.selectedId) {
    if (editorOpen && selectedId == null && state.selectedId != null) selectedId = state.selectedId
  }
  LaunchedEffect(selectedId, state.selectedId) {
    val id = selectedId
    if (id != null && state.selectedId != id && state.deletedNoteId != id) onOpen(id)
  }
  LaunchedEffect(selectedId) {
    moreOpen = false; tagsOpen = false; historyOpen = false; restoreConfirmOpen = false
    aiOpen = false; aiPreview = null; aiError = false
    readingToolsOpen = false
    initialEditorFocusAtEnd = false; initialEditorFocusBlock = 0
    previewAttachment = null
    noteVoice.cancel(); noteVoiceElapsed = 0
    deleteConfirmOpen = false
    onDismissShare()
  }
  val detailReader = remember(selectedId) { MarkdownNoteReadingState() }
  if (readingToolsOpen) {
    NoteReadingDialog(detailReader, onDismiss = { readingToolsOpen = false })
  }
  val activeDetail = state.detail?.takeIf { it.id == selectedId }
  val canEditDetail = activeDetail != null && activeDetail.remoteVersion != null &&
    !state.metadataBusy && !state.deleteBusy
  fun enterEditing(blockIndex: Int = 0) {
    if (!canEditDetail) return
    initialEditorFocusAtEnd = false
    initialEditorFocusBlock = blockIndex
    editorOpen = true
    onEditNote()
  }
  fun enterEditingAtEnd() {
    if (!canEditDetail) return
    initialEditorFocusAtEnd = true
    initialEditorFocusBlock = 0
    editorOpen = true
    onEditNote()
  }
  fun openAiEdit() {
    if (!editorOpen) onEditNote()
    aiInstruction = ""; aiPreview = null; aiError = false; aiOpen = true
  }
  fun openHistorySheet() {
    historyTimestamp = null
    historyOpen = true
    onLoadHistory()
  }
  fun triggerContinueChat(prompt: String? = null) {
    val targetId = selectedId ?: return
    if (!chatBusy) scope.launch {
      chatBusy = true
      runCatching { onContinueChat(targetId, prompt) }.onSuccess(onOpenChat)
        .onFailure { aiError = true }
      chatBusy = false
    }
  }
  fun openNoteLink(link: String) {
    val uri = Uri.parse(link)
    when {
      uri.scheme == "xopc-attachment" && uri.host == "notes" -> {
        val parts = uri.pathSegments
        if (parts.size == 2 && parts[0] == selectedId)
          previewAttachment = state.detail?.attachments?.firstOrNull { it.id == parts[1] }
      }
      externalMessageLink(link) -> pendingExternalUrl = link
      uri.scheme == "xopc" && uri.host == "workspace" && uri.path == "/file" -> {
        val rawPath = uri.getQueryParameter("path").orEmpty()
        val parts = rawPath.split('/')
        if (!rawPath.startsWith('/') && !rawPath.endsWith('/') &&
          parts.isNotEmpty() && parts.all { it.isNotBlank() && it != "." && it != ".." }) {
          fileSpaceId = null
          filePath = parts.dropLast(1).joinToString("/")
          fileSearch = ""
          selectedFile = null
          fileBrowserOpen = true
        }
      }
    }
  }
  if (voiceCapture && noteRecordings != null && voiceScope != null) {
    NoteRecordingCapture(
      gatewayId = voiceScope,
      noteId = voiceCaptureNoteId,
      access = noteRecordings,
      insets = insets,
      onClose = {
        if (initialVoiceCapture && onExit != null) onExit() else voiceCapture = false
      },
      onFinished = { finished ->
        voiceCapture = false
        selectedId = finished.noteId
        voiceCaptureNoteId = finished.noteId
        recordings = (recordings.filterNot { it.id == finished.id } + finished).sortedBy { it.clipIndex }
        selectedRecordingId = finished.id
        suggestionsDismissed = false
        recordingsRevision++
        onOpen(finished.noteId)
        onSearch(query.trim(), state.status)
      },
      onInsertTimestamp = { noteId, clipIndex, elapsedMs ->
        val token = formatRecordingTimestampRef(clipIndex, elapsedMs, isChinese)
        onAppendNoteTimestamp(noteId, token)
      },
    )
    return
  }
  if (conflictUri != null) AlertDialog(onDismissRequest = { if (!uploadBusy) conflictUri = null },
    title = { Text(stringResource(R.string.file_space_upload_conflict)) },
    text = {
      OutlinedTextField(replacementName, { replacementName = it }, singleLine = true, enabled = !uploadBusy,
        label = { Text(stringResource(R.string.file_space_upload_new_name)) },
        modifier = Modifier.testTag("notes-file-upload-name"))
    },
    confirmButton = {
      TextButton(enabled = !uploadBusy && replacementName.isNotBlank() && replacementName.length <= 255 &&
        replacementName.trim() !in setOf(".", "..") && replacementName.none { it.isISOControl() || it in "/\\\"" },
        onClick = { conflictUri?.let { uploadFile(it, replacementName) } },
        modifier = Modifier.testTag("notes-file-upload-rename")) { Text(stringResource(R.string.file_space_upload)) }
    },
    dismissButton = { TextButton(enabled = !uploadBusy, onClick = { conflictUri = null }) { Text(stringResource(R.string.progress_cancel)) } })
  val isNotesRoot = onOpenSidebar != null && !fileBrowserOpen && !editorOpen && selectedId == null
  val showingNotesList = !fileBrowserOpen && !editorOpen && selectedId == null
  val latestOnSearchOpenChange by rememberUpdatedState(onSearchOpenChange)
  LaunchedEffect(searchDismissRevision) {
    if (searchDismissRevision > 0 && searchOpen) {
      focusManager.clearFocus(force = true)
      keyboard?.hide()
      searchOpen = false
    }
  }
  LaunchedEffect(isTabActive) {
    if (!isTabActive && searchOpen) {
      focusManager.clearFocus(force = true)
      keyboard?.hide()
      searchOpen = false
      latestOnSearchOpenChange(false)
    }
  }
  LaunchedEffect(searchOpen, showingNotesList, isTabActive) {
    if (isTabActive) latestOnSearchOpenChange(searchOpen && showingNotesList)
  }
  DisposableEffect(Unit) {
    onDispose { latestOnSearchOpenChange(false) }
  }
  BackHandler(enabled = isTabActive && showingNotesList && (searchOpen || query.isNotBlank())) {
    if (searchOpen) closeSearchAndClear() else clearSearchFilter()
  }
  val noteStatusOptions = listOf(
    "" to R.string.notes_all,
    "inbox" to R.string.notes_inbox,
    "processed" to R.string.notes_processed,
    "archived" to R.string.notes_archived,
  ).map { (statusValue, labelRes) ->
    SegmentOption(statusValue, stringResource(labelRes), "notes-filter-${statusValue.ifEmpty { "all" }}")
  }
  XopcFloatingHeaderScaffold(
    modifier = Modifier.fillMaxSize().then(if (isNotesRoot) sidebarGesture else Modifier).padding(insets),
    header = {
      val back = when {
        fileBrowserOpen -> closeFile
        editorOpen -> closeEditor
        selectedId != null -> closeNote
        searchOpen -> ::closeSearchAndClear
        query.isNotBlank() -> ::clearSearchFilter
        else -> onExit ?: {}
      }
      Column(modifier = Modifier.fillMaxWidth()) {
      XopcPageHeader(
        backTag = "notes-back",
        onBack = back,
        showBack = !isNotesRoot && (onExit != null || fileBrowserOpen || editorOpen || selectedId != null),
        leadingContent = if (isNotesRoot) ({ PageSidebarButton("notes-sidebar", onOpenSidebar) }) else null,
        title = when {
          fileBrowserOpen -> selectedFile?.name
            ?: filePath.substringAfterLast('/').takeIf { it.isNotEmpty() }
            ?: fileSpaces.firstOrNull { it.id == fileSpaceId }?.title
            ?: stringResource(R.string.notes_files)
          else -> null
        },
        titleContent = if (showingNotesList) ({
          PageTitleMenu(noteStatusOptions, state.status, "notes-page-menu", Modifier.fillMaxWidth()) { next ->
            if (next != state.status) {
              scope.launch { notesListState.scrollToItem(0) }
              onSearch(query.trim(), next)
            }
          }
        }) else null,
      ) {
        if (fileBrowserOpen) {
          // Upload action lives in BottomActionSearchBar inside NotesFilesContent.
        } else if (editorOpen) {
          val draft = state.draft
          val conflict = draft?.let { d -> state.draftConflict?.takeIf { it.id == d.id } }
          val blocked = state.draftSaving && conflict != null
          val showSyncPill = state.draftSaving || conflict != null ||
            (draft != null && !draft.isBlankLocalDraft() && draft.version != state.draftSyncedVersion)
          if (showSyncPill) {
            Surface(
              shape = CircleShape,
              color = if (conflict != null) MaterialTheme.colorScheme.errorContainer
                else floatingPillSurfaceColor(MaterialTheme.colorScheme),
              modifier = Modifier.heightIn(min = 34.dp),
            ) {
              Box(Modifier.padding(horizontal = 10.dp, vertical = 6.dp), contentAlignment = Alignment.Center) {
                Text(
                  text = when {
                    conflict != null -> stringResource(R.string.notes_conflict_title)
                    state.draftSaving -> stringResource(R.string.notes_syncing)
                    draft?.version == state.draftSavedVersion -> stringResource(R.string.notes_saved_locally)
                    else -> stringResource(R.string.notes_saving_locally)
                  },
                  style = MaterialTheme.typography.labelSmall,
                  color = if (conflict != null) MaterialTheme.colorScheme.error
                    else MaterialTheme.colorScheme.onSurfaceVariant,
                  maxLines = 1,
                )
              }
            }
          }
          XopcHeaderIconButton(
            onClick = { editorController.undo() },
            enabled = !blocked && editorController.canUndo,
            modifier = Modifier.testTag("notes-undo"),
          ) {
            Text(
              text = "↶",
              style = MaterialTheme.typography.titleMedium,
              color = if (!blocked && editorController.canUndo) MaterialTheme.colorScheme.onSurface
                else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = XopcDesignTokens.DisabledAlpha),
            )
          }
          XopcHeaderIconButton(
            onClick = { editorController.redo() },
            enabled = !blocked && editorController.canRedo,
            modifier = Modifier.testTag("notes-redo"),
          ) {
            Text(
              text = "↷",
              style = MaterialTheme.typography.titleMedium,
              color = if (!blocked && editorController.canRedo) MaterialTheme.colorScheme.onSurface
                else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = XopcDesignTokens.DisabledAlpha),
            )
          }
          if (activeDetail != null && activeDetail.remoteVersion != null) {
            XopcHeaderIconButton(
              onClick = ::openAiEdit,
              enabled = !state.metadataBusy && !state.deleteBusy,
              modifier = Modifier.testTag("note-detail-ai"),
            ) {
              ActionIcon(
                R.drawable.action_lightbulb,
                size = 18.dp,
                color = MaterialTheme.colorScheme.primary,
                contentDescription = stringResource(R.string.notes_ai_edit),
              )
            }
          }
          XopcHeaderPillButton(
            label = stringResource(R.string.notes_save),
            onClick = onSaveDraft,
            enabled = draft != null && conflict == null &&
              (draft.title.isNotBlank() || draft.markdown.isNotBlank() ||
                draft.version == state.draftSyncedVersion),
            accent = true,
            modifier = Modifier.testTag("notes-draft-save"),
          )
        } else if (selectedId != null) {
          val unsyncedDraft = state.draft?.takeIf { it.id == selectedId && it.version != state.draftSyncedVersion }
          val showSyncPill = state.draftSaving || unsyncedDraft != null || state.draftConflict?.id == selectedId
          if (showSyncPill) {
            Surface(
              shape = CircleShape,
              color = floatingPillSurfaceColor(MaterialTheme.colorScheme),
              modifier = Modifier.heightIn(min = 34.dp),
            ) {
              Box(Modifier.padding(horizontal = 10.dp, vertical = 6.dp), contentAlignment = Alignment.Center) {
                Text(
                  text = if (state.draftSaving) stringResource(R.string.notes_syncing)
                    else stringResource(R.string.notes_saved_locally),
                  style = MaterialTheme.typography.labelSmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  maxLines = 1,
                )
              }
            }
          }
          if (activeDetail != null && shouldShowNoteHeaderSearch(activeDetail.markdown)) {
            XopcHeaderIconButton(
              onClick = { readingToolsOpen = true },
              modifier = Modifier.testTag("note-reading-tools"),
            ) {
              ActionIcon(
                R.drawable.action_search,
                size = XopcDesignTokens.IconHeader,
                contentDescription = stringResource(R.string.notes_reading_tools),
              )
            }
          }
          if (activeDetail != null && noteRecordings != null && voiceScope != null) {
            XopcHeaderIconButton(
              onClick = {
                voiceCaptureNoteId = activeDetail.id
                voiceCapture = true
              },
              enabled = !state.deleteBusy,
              modifier = Modifier.testTag("note-detail-record"),
            ) {
              ActionIcon(
                R.drawable.action_microphone,
                size = 18.dp,
                contentDescription = stringResource(R.string.note_recording_add_clip),
              )
            }
          }
          if (activeDetail != null) {
            XopcHeaderIconButton(
              onClick = { triggerContinueChat() },
              enabled = !chatBusy && !state.deleteBusy,
              modifier = Modifier.testTag("note-detail-chat"),
            ) {
              ActionIcon(
                R.drawable.tab_conversations,
                size = 18.dp,
                contentDescription = stringResource(R.string.notes_continue_chat),
              )
            }
            XopcHeaderIconButton(
              onClick = { moreOpen = true },
              enabled = activeDetail.remoteVersion != null && !state.metadataBusy && !state.deleteBusy,
              modifier = Modifier.testTag("note-detail-more"),
            ) {
              ActionIcon(
                R.drawable.action_more_horizontal,
                size = XopcDesignTokens.IconHeader,
                contentDescription = stringResource(R.string.notes_more),
              )
            }
          }
        } else {
          XopcHeaderIconButton(onClick = {
            focusManager.clearFocus(force = true)
            keyboard?.hide()
            if (searchOpen) searchOpen = false
            if (onNavigateRoute != null && isNotesRoot) {
              onNavigateRoute(MobileRoute.NoteFiles)
            } else {
              fileSpaceId = null
              filePath = ""
              fileSearch = ""
              fileSearchOpen = false
              selectedFile = null
              fileBrowserOpen = true
            }
          }, modifier = Modifier.testTag("notes-open-files")) {
            ActionIcon(R.drawable.action_folder, size = XopcDesignTokens.IconHeader, contentDescription = stringResource(R.string.notes_files))
          }
        }
      }
      if (showingNotesList) {
        val motionAllowed = rememberMotionAllowed()
        androidx.compose.animation.AnimatedVisibility(
          visible = !searchOpen && query.isNotBlank(),
          enter = xopcExpandPanelEnter(motionAllowed, Alignment.Top),
          exit = xopcExpandPanelExit(motionAllowed, Alignment.Top),
        ) {
          Box(Modifier.padding(horizontal = XopcDesignTokens.PagePaddingX, vertical = 4.dp)) {
            ActiveSearchChip(
              query = query,
              onEdit = { searchOpen = true },
              onClear = ::clearSearchFilter,
              chipTag = "notes-active-search-chip",
              clearTag = "notes-active-search-clear",
            )
          }
        }
      }
      }
    },
  ) { headerTopPadding ->
    val horizontalPad = if (showingNotesList || fileBrowserOpen) 0.dp else XopcDesignTokens.PagePaddingX
    Column(modifier = Modifier.fillMaxSize().padding(horizontal = horizontalPad),
      verticalArrangement = Arrangement.spacedBy(12.dp)) {
    if (fileBrowserOpen && uploadBusy) androidx.compose.material3.LinearProgressIndicator(
      Modifier.fillMaxWidth().padding(start = XopcDesignTokens.PagePaddingX, end = XopcDesignTokens.PagePaddingX, top = headerTopPadding),
    )
    if (fileBrowserOpen && uploadIssue != 0) XopcInlineBanner(
      message = stringResource(uploadIssue),
      tone = XopcBannerTone.Danger,
      modifier = Modifier.padding(
        start = XopcDesignTokens.PagePaddingX,
        end = XopcDesignTokens.PagePaddingX,
        top = if (uploadBusy) 0.dp else headerTopPadding,
      ),
    )
    val visibleFileSpaces = if (fileSpaceId == null && fileSearch.isBlank()) fileSpaces else emptyList()
    val visibleFileItems = if (fileSpaceId != null) folderItems else
      recentFileItems.orEmpty()
    val activeSpaceTitle = fileSpaces.firstOrNull { it.id == fileSpaceId }?.title
    val fileBreadcrumb = when {
      activeSpaceTitle != null && filePath.isNotEmpty() -> "$activeSpaceTitle / $filePath"
      filePath.isNotEmpty() -> filePath
      else -> ""
    }
    val canUploadToCurrentSpace = selectedFile == null && onUploadSpaceFile != null &&
      fileSpaces.any { it.id == fileSpaceId && it.writable }
    val filesHasTopBanner = uploadBusy || uploadIssue != 0
    if (fileBrowserOpen) NotesFilesContent(
      spaces = visibleFileSpaces,
      items = visibleFileItems,
      selected = selectedFile,
      content = fileContent,
      loading = if (selectedFile != null) fileContentLoading else filesLoading,
      error = selectedFile == null && filesError,
      onRetry = { fileRefreshRevision++ },
      onOpenSpace = { space ->
        selectedFile = null; filePath = ""; fileSearch = ""; fileSearchOpen = false; fileSpaceId = space.id
      },
      onOpenFile = { file ->
        if (file.kind == "directory") {
          fileSpaceId = file.spaceId; filePath = file.relativePath; fileSearch = ""; fileSearchOpen = false
        } else {
          focusManager.clearFocus(force = true)
          fileSearchOpen = false
          selectedFile = file
        }
      },
      modifier = Modifier.weight(1f),
      search = fileSearch,
      searchOpen = fileSearchOpen,
      onOpenSearch = { fileSearchOpen = true },
      onSearchChange = { fileSearch = it },
      onCollapseSearch = collapseFileSearch,
      onCloseSearch = closeFileSearch,
      breadcrumb = fileBreadcrumb,
      showRecentSectionTitle = fileSpaceId == null && fileSearch.isBlank(),
      topInset = if (filesHasTopBanner) 0.dp else headerTopPadding,
      onUpload = if (canUploadToCurrentSpace) ({
        val spaceId = fileSpaceId
        if (spaceId != null) {
          if (fileSearchOpen) collapseFileSearch()
          uploadTarget = spaceId to filePath
          uploadPicker.launch(arrayOf("*/*"))
        }
      }) else null,
      uploadEnabled = !uploadBusy,
    )
    else if (editorOpen) NoteDraftContent(
      state = state,
      onChange = onDraftChange,
      onSave = onSaveDraft,
      modifier = Modifier.weight(1f),
      onResolveConflict = onResolveConflict,
      onQuickPhoto = {
        onInsertBlockChange(editorController.activeBlockIndex)
        photoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
      },
      onAddAttachment = {
        onInsertBlockChange(editorController.activeBlockIndex)
        attachmentSheetOpen = true
      },
      attachmentBusy = attachmentBusy,
      attachmentError = attachmentError,
      controller = editorController,
      initialFocusBlock = initialEditorFocusBlock,
      initialFocusAtEnd = initialEditorFocusAtEnd,
      activeDetail = activeDetail?.takeIf { it.id == state.draft?.id },
      attachments = activeDetail?.takeIf { it.id == state.draft?.id }?.attachments.orEmpty(),
      onLoadAttachment = onLoadAttachment,
      onPreviewAttachment = { previewAttachment = it },
      onDismissEditing = closeEditor,
    )
    else if (selectedId == null) {
      val effectiveBottomInset = resolveBottomDockInset(isNotesRoot, searchOpen, bottomChromeInset)
      Box(Modifier.weight(1f).fillMaxWidth()) {
        NotesListContent(state, query, { localQuery = it },
          { onSearch(query.trim(), state.status) }, { status -> onSearch(query.trim(), status) },
          { id ->
            if (searchOpen) collapseSearchKeepingFilter()
            if (onNavigateRoute != null && isNotesRoot) {
              onOpen(id)
              onNavigateRoute(MobileRoute.NoteDetail(id))
            } else {
              selectedId = id; onOpen(id)
            }
          }, onLoadMore, Modifier.fillMaxSize().padding(horizontal = XopcDesignTokens.PagePaddingX),
          { id ->
            if (searchOpen) collapseSearchKeepingFilter()
            if (onNavigateRoute != null && isNotesRoot) {
              onOpenDraft(id)
              onNavigateRoute(MobileRoute.NoteEditor(noteId = id))
            } else {
              initialEditorFocusAtEnd = false
              initialEditorFocusBlock = 0
              editorOpen = true; onOpenDraft(id)
            }
          }, searchOpen = false,
          listState = notesListState, bottomContentPadding = 84.dp + effectiveBottomInset,
          onSwipePin = { item ->
            val nextPinned = !item.pinned
            onUpdateNoteItemMetadata(item.id, NoteMetadataPatch(pinned = nextPinned))
            xopcShowToast(context, if (nextPinned) R.string.notes_swipe_pin_done else R.string.notes_swipe_unpin_done)
          },
          onSwipeArchive = { item ->
            onUpdateNoteItemMetadata(item.id, NoteMetadataPatch(status = "archived"))
            xopcShowToast(context, R.string.notes_swipe_archive_done)
          },
          onSwipeDelete = { item ->
            onDeleteNoteItem(item.id)
          })
        BottomActionSearchBar(
          label = stringResource(R.string.notes_search),
          expanded = searchOpen,
          query = query,
          onOpen = { searchOpen = true },
          onChange = { localQuery = it },
          onSubmit = { onSearch(query.trim(), state.status) },
          onCollapse = ::collapseSearchKeepingFilter,
          onClose = ::closeSearchAndClear,
          bottomInset = effectiveBottomInset,
          hasTabBarBelow = isNotesRoot,
          searchButtonTag = "notes-open-search",
          inputTag = "notes-search",
          closeButtonTag = "notes-open-search-close",
          modifier = Modifier.align(Alignment.BottomCenter),
        ) {
          Surface(
            modifier = Modifier
              .height(ROOT_DOCK_CONTROL_HEIGHT)
              .testTag("notes-capture-actions"),
            shape = CircleShape,
            color = floatingPillSurfaceColor(MaterialTheme.colorScheme),
          ) {
            Row(
              Modifier.padding(4.dp),
              horizontalArrangement = Arrangement.spacedBy(4.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              if (noteRecordings != null && voiceScope != null) {
                TextButton(
                  onClick = {
                    focusManager.clearFocus(force = true)
                    if (onNavigateRoute != null && isNotesRoot) {
                      onNavigateRoute(MobileRoute.VoiceNoteCapture())
                    } else {
                      voiceCaptureNoteId = null
                      voiceCapture = true
                    }
                  },
                  modifier = Modifier.height(ROOT_DOCK_CONTROL_HEIGHT - 8.dp).testTag("notes-new-voice"),
                  contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
                  colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onSurface),
                ) {
                  Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                    ActionIcon(R.drawable.action_microphone, size = 17.dp)
                    Text(stringResource(R.string.notes_record), maxLines = 1, overflow = TextOverflow.Ellipsis)
                  }
                }
              }
              DockCreateButton(
                label = stringResource(R.string.notes_new),
                tag = "notes-new",
                iconRes = R.drawable.action_new_chat,
                enabled = !state.draftLoading && !state.draftSaving,
              ) {
                focusManager.clearFocus(force = true)
                if (onNavigateRoute != null && isNotesRoot) {
                  onNew()
                  onNavigateRoute(MobileRoute.NoteEditor())
                } else {
                  initialEditorFocusAtEnd = false
                  initialEditorFocusBlock = 0
                  editorOpen = true; onNew()
                }
              }
            }
          }
        }
      }
    } else NotesDetailContent(
      state = state,
      id = selectedId!!,
      onRetry = { onOpen(selectedId!!) },
      modifier = Modifier.weight(1f),
      onEdit = ::enterEditing,
      onEditAtEnd = ::enterEditingAtEnd,
      onStatusChange = { nextStatus ->
        if (activeDetail?.status != nextStatus) {
          onMetadataChange(NoteMetadataPatch(status = nextStatus))
        }
      },
      onToggleTask = onToggleTask,
      onManageTags = {
        selectedTags = activeDetail?.tags?.distinct().orEmpty()
        tagsText = ""
        tagsOpen = true
      },
      onOpenLink = ::openNoteLink,
      onRecordingTimestampClick = { ref ->
        val clip = recordings.firstOrNull { it.clipIndex == ref.clipIndex }
          ?: recordings.getOrNull(ref.clipIndex - 1)
        if (clip != null) {
          selectedRecordingId = clip.id
          pendingRecordingSeek = clip.id to (ref.seconds * 1_000L)
          pendingRecordingSeekVersion++
          scope.launch { runCatching { detailScroll.animateScrollTo(0) } }
        }
      },
      onLoadAttachment = onLoadAttachment,
      onPreviewAttachment = { previewAttachment = it },
      recordings = recordings,
      selectedRecordingId = selectedRecordingId,
      onSelectRecording = { selectedRecordingId = it },
      seekRequest = pendingRecordingSeek,
      seekRequestVersion = pendingRecordingSeekVersion,
      onSeekRequestHandled = { pendingRecordingSeek = null },
      onLoadRecordingAudio = { clip, file ->
        val access = noteRecordings ?: throw IllegalStateException("RECORDINGS_UNAVAILABLE")
        val gw = voiceScope ?: throw IllegalStateException("GATEWAY_UNAVAILABLE")
        access.downloadAudio(gw, clip.noteId, clip.id, file)
      },
      onAddRecordingClip = if (noteRecordings != null && voiceScope != null) {
        {
          voiceCaptureNoteId = selectedId
          voiceCapture = true
        }
      } else null,
      onDeleteRecording = { clip ->
        val access = noteRecordings ?: return@NotesDetailContent
        val gw = voiceScope ?: return@NotesDetailContent
        scope.launch {
          runCatching { access.delete(gw, clip.noteId, clip.id) }
            .onSuccess {
              val remaining = recordings.filterNot { it.id == clip.id }
              recordings = remaining
              if (selectedRecordingId == clip.id) selectedRecordingId = remaining.lastOrNull()?.id
              recordingsRevision++
            }
            .onFailure {
              xopcShowToast(context, R.string.voice_note_discard_error)
            }
        }
      },
      showRecordingSuggestions = !suggestionsDismissed,
      onDismissRecordingSuggestions = { suggestionsDismissed = true },
      onRecordingSuggestionAction = { prompt -> triggerContinueChat(prompt) },
      recordingSuggestionsBusy = chatBusy,
      reader = detailReader,
      scroll = detailScroll,
    )
    }
  }
  pendingExternalUrl?.let { url ->
    val externalLinkFailure = stringResource(R.string.message_open_link_failed)
    XopcConfirmDialog(
      onDismiss = { pendingExternalUrl = null },
      onConfirm = {
        pendingExternalUrl = null
        runCatching { uriHandler.openUri(url) }.onFailure {
          xopcShowToast(context, externalLinkFailure)
        }
      },
      title = stringResource(R.string.message_open_external_title),
      message = url,
      confirmLabel = stringResource(R.string.message_open_external),
    )
  }
  val attachmentToPreview = previewAttachment
  if (attachmentToPreview != null && selectedId != null) {
    val noteId = selectedId!!
    val preview by produceState<Pair<Boolean, ByteArray?>>(false to null,
      noteId, attachmentToPreview.id) {
      value = true to runCatching { onLoadAttachment(noteId, attachmentToPreview.id) }.getOrNull()
    }
    val content = preview.second
    val audioFile = remember(noteId, attachmentToPreview.id) {
      File(context.cacheDir, "note-preview-${attachmentToPreview.id}.tmp")
    }
    var audioPlayer by remember(noteId, attachmentToPreview.id) { mutableStateOf<MediaPlayer?>(null) }
    var audioPreparing by remember(noteId, attachmentToPreview.id) { mutableStateOf(false) }
    DisposableEffect(noteId, attachmentToPreview.id) { onDispose {
      runCatching { audioPlayer?.stop() }; audioPlayer?.release(); audioFile.delete()
    } }
    MobilePreviewSheet(
      onClose = { previewAttachment = null },
      modifier = Modifier.testTag("note-attachment-preview"),
    ) {
      PreviewHeader(attachmentToPreview.fileName, onClose = { previewAttachment = null })
      Box(
        modifier = Modifier.weight(1f).fillMaxWidth(),
        contentAlignment = Alignment.Center,
      ) {
        when {
          !preview.first -> BrandLoadingPanel(minHeight = 120.dp)
          content == null -> Text(
            stringResource(R.string.notes_file_preview_unavailable),
            modifier = Modifier.padding(horizontal = XopcDesignTokens.PagePaddingX),
          )
          attachmentToPreview.type == "image" -> {
            val decoded by produceState<Pair<Boolean, android.graphics.Bitmap?>>(false to null, content) {
              value = true to kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
                decodeChatThumbnail(content, 2048)
              }
            }
            val image = decoded.second
            if (!decoded.first) BrandLoadingPanel(minHeight = 120.dp)
            else if (image != null) ZoomableMessageImage(
              image,
              attachmentToPreview.fileName,
              attachmentToPreview.id,
              active = true,
              modifier = Modifier.fillMaxSize(),
            ) {}
            else Text(
              stringResource(R.string.notes_file_preview_unavailable),
              modifier = Modifier.padding(horizontal = XopcDesignTokens.PagePaddingX),
            )
          }
          attachmentToPreview.type == "audio" -> Button(enabled = !audioPreparing, onClick = {
            if (audioPlayer != null) {
              runCatching { audioPlayer?.stop() }; audioPlayer?.release(); audioPlayer = null
            } else scope.launch {
              audioPreparing = true
              val prepared = runCatching {
                kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                  audioFile.writeBytes(content)
                  MediaPlayer().apply {
                    setDataSource(audioFile.absolutePath)
                    prepare()
                  }
                }
              }.getOrNull()
              audioPreparing = false
              if (prepared != null) {
                prepared.setOnCompletionListener { player -> player.release(); audioPlayer = null }
                audioPlayer = prepared
                runCatching { prepared.start() }.onFailure {
                  prepared.release(); audioPlayer = null
                }
              }
            }
          }) { Text(stringResource(if (audioPlayer == null) R.string.voice_preview
            else R.string.voice_record_stop)) }
          else -> FilePreviewContent(attachmentToPreview.fileName, attachmentToPreview.mimeType,
            content, modifier = Modifier.fillMaxSize())
        }
      }
    }
  }
  if (aiOpen) XopcBottomSheet(XopcSheetPreset.Medium, onDismissRequest = { aiOpen = false },
    modifier = Modifier.testTag("note-ai-sheet")) {
    val formScroll = if (aiPreview == null) Modifier.verticalScroll(rememberScrollState()) else Modifier
    XopcSheetHeader(title = stringResource(R.string.notes_ai_edit), onClose = { aiOpen = false })
    Column(modifier = Modifier.fillMaxWidth().then(formScroll).padding(horizontal = 20.dp, vertical = 8.dp),
      verticalArrangement = Arrangement.spacedBy(12.dp)) {
      if (aiPreview == null) {
        OutlinedTextField(aiInstruction, { aiInstruction = it }, modifier = Modifier.fillMaxWidth()
          .testTag("note-ai-instruction"), minLines = 3, shape = themedCorners(14),
          label = { Text(stringResource(R.string.notes_ai_instruction)) })
        Button(onClick = { scope.launch {
          aiBusy = true; aiError = false
          runCatching { onAiPreview(aiInstruction) }.onSuccess { aiPreview = it }
            .onFailure { aiError = true }
          aiBusy = false
        } }, enabled = !aiBusy && !state.draftLoading &&
          state.draft?.id == selectedId && aiInstruction.isNotBlank(),
          shape = CircleShape,
          modifier = Modifier.fillMaxWidth().height(46.dp).testTag("note-ai-generate")) {
          Text(stringResource(R.string.notes_ai_preview))
        }
      } else {
        Text(aiPreview!!.summary.ifBlank { aiPreview!!.message },
          style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
        Column(modifier = Modifier.fillMaxWidth().weight(1f, fill = false).heightIn(max = 380.dp)
          .verticalScroll(rememberScrollState()).testTag("note-ai-preview"),
          verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Text(stringResource(R.string.notes_ai_before),
            style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
          Surface(shape = themedCorners(14), color = MaterialTheme.colorScheme.surfaceContainerLow) {
            Box(Modifier.fillMaxWidth().padding(14.dp)) { MarkdownContent(aiPreview!!.originalMarkdown) }
          }
          Text(stringResource(R.string.notes_ai_after),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.primary,
            modifier = Modifier.padding(top = 4.dp))
          Surface(shape = themedCorners(14), color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f)) {
            Box(Modifier.fillMaxWidth().padding(14.dp)) { MarkdownContent(aiPreview!!.proposedMarkdown) }
          }
        }
        Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Button(
            onClick = {
              val proposal = aiPreview ?: return@Button
              if (state.draft?.id == selectedId && state.draft?.markdown == proposal.originalMarkdown) {
                onApplyAi(proposal); aiOpen = false; aiPreview = null; editorOpen = true
              } else aiError = true
            },
            enabled = !aiBusy,
            shape = CircleShape,
            modifier = Modifier.fillMaxWidth().height(46.dp).testTag("note-ai-apply"),
          ) {
            Text(stringResource(R.string.notes_ai_replace))
          }
          Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilledTonalButton(
              onClick = {
                val proposal = aiPreview ?: return@FilledTonalButton
                if (state.draft?.id == selectedId && state.draft?.markdown == proposal.originalMarkdown) {
                  onApplyAiAppend(proposal); aiOpen = false; aiPreview = null; editorOpen = true
                } else aiError = true
              },
              enabled = !aiBusy,
              shape = CircleShape,
              modifier = Modifier.weight(1f).height(42.dp).testTag("note-ai-append"),
            ) {
              Text(stringResource(R.string.notes_ai_append), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            FilledTonalButton(
              onClick = {
                val proposal = aiPreview ?: return@FilledTonalButton
                scope.launch {
                  aiBusy = true; aiError = false
                  try {
                    val newId = onSaveAiAsNew(proposal)
                    aiOpen = false
                    aiPreview = null
                    editorOpen = false
                    selectedId = newId
                    xopcShowToast(context, R.string.notes_ai_saved_new)
                  } catch (cancelled: kotlinx.coroutines.CancellationException) {
                    throw cancelled
                  } catch (_: Exception) {
                    aiError = true
                  } finally {
                    aiBusy = false
                  }
                }
              },
              enabled = !aiBusy,
              shape = CircleShape,
              modifier = Modifier.weight(1f).height(42.dp).testTag("note-ai-save-new"),
            ) {
              Text(stringResource(R.string.notes_ai_save_new), maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
          }
          TextButton(
            onClick = { aiPreview = null },
            enabled = !aiBusy,
            modifier = Modifier.align(Alignment.CenterHorizontally).testTag("note-ai-retry"),
          ) {
            Text(stringResource(R.string.notes_ai_retry))
          }
        }
      }
      if (aiBusy) BrandLoadingIndicator(modifier = Modifier.fillMaxWidth())
      if (aiError) Text(stringResource(R.string.progress_load_failed),
        color = MaterialTheme.colorScheme.error)
    }
  }
  if (attachmentSheetOpen) XopcBottomSheet(XopcSheetPreset.Medium, onDismissRequest = { attachmentSheetOpen = false },
    modifier = Modifier.testTag("note-attachment-sheet")) {
    val canAttachMedia = !attachmentBusy && !state.draftSaving &&
      state.draft?.let { it.title.isNotBlank() || it.markdown.isNotBlank() } == true
    XopcSheetHeader(title = stringResource(R.string.notes_insert_title), onClose = { attachmentSheetOpen = false })
    Column(modifier = Modifier.fillMaxWidth().verticalScroll(rememberScrollState())
      .padding(horizontal = 20.dp, vertical = 6.dp),
      verticalArrangement = Arrangement.spacedBy(14.dp)) {
      Text(
        text = stringResource(R.string.notes_insert_section_media),
        style = MaterialTheme.typography.labelLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        NoteInsertGridTile(
          iconRes = R.drawable.action_photo,
          label = stringResource(R.string.assistant_action_photos),
          enabled = canAttachMedia,
          tag = "note-attachment-photo",
          modifier = Modifier.weight(1f),
        ) {
          onInsertBlockChange(editorController.activeBlockIndex)
          photoPicker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
        }
        NoteInsertGridTile(
          iconRes = R.drawable.action_camera,
          label = stringResource(R.string.assistant_action_camera),
          enabled = canAttachMedia,
          tag = "note-attachment-camera",
          modifier = Modifier.weight(1f),
        ) {
          attachmentSheetOpen = false
          onInsertBlockChange(editorController.activeBlockIndex)
          if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
            PackageManager.PERMISSION_GRANTED) launchNoteCamera()
          else noteCameraPermission.launch(Manifest.permission.CAMERA)
        }
        NoteInsertGridTile(
          iconRes = R.drawable.action_microphone,
          label = stringResource(R.string.notes_record),
          enabled = canAttachMedia,
          tag = "note-attachment-voice",
          modifier = Modifier.weight(1f),
        ) {
          attachmentSheetOpen = false
          onInsertBlockChange(editorController.activeBlockIndex)
          if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED) noteVoice.start()
          else noteVoicePermission.launch(Manifest.permission.RECORD_AUDIO)
        }
        NoteInsertGridTile(
          iconRes = R.drawable.action_folder,
          label = stringResource(R.string.assistant_action_local_files),
          enabled = canAttachMedia,
          tag = "note-attachment-file",
          modifier = Modifier.weight(1f),
        ) {
          onInsertBlockChange(editorController.activeBlockIndex)
          filePicker.launch(arrayOf("*/*"))
        }
      }

      Text(
        text = stringResource(R.string.notes_insert_section_blocks),
        style = MaterialTheme.typography.labelLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          NoteInsertGridTile(
            iconRes = R.drawable.action_task_list,
            label = stringResource(R.string.notes_insert_table),
            tag = "note-insert-table",
            modifier = Modifier.weight(1f),
          ) {
            attachmentSheetOpen = false
            editorController.dispatchInsert("table")
          }
          NoteInsertGridTile(
            iconRes = R.drawable.action_lightbulb,
            label = stringResource(R.string.notes_insert_callout),
            tag = "note-insert-callout",
            modifier = Modifier.weight(1f),
          ) {
            attachmentSheetOpen = false
            editorController.dispatchInsert("callout")
          }
          NoteInsertGridTile(
            iconRes = R.drawable.action_code,
            label = stringResource(R.string.notes_insert_code),
            tag = "note-insert-code",
            modifier = Modifier.weight(1f),
          ) {
            attachmentSheetOpen = false
            editorController.dispatchInsert("code")
          }
        }
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          NoteInsertGridTile(
            iconRes = R.drawable.action_link,
            label = stringResource(R.string.notes_insert_link),
            tag = "note-insert-link",
            modifier = Modifier.weight(1f),
          ) {
            attachmentSheetOpen = false
            editorController.dispatchInsert("link")
          }
          NoteInsertGridTile(
            iconRes = R.drawable.action_more_horizontal,
            label = stringResource(R.string.notes_insert_divider),
            tag = "note-insert-divider",
            modifier = Modifier.weight(1f),
          ) {
            attachmentSheetOpen = false
            editorController.dispatchInsert("divider")
          }
          Spacer(Modifier.weight(1f))
        }
      }
      Spacer(Modifier.height(6.dp))
    }
  }
  if (noteVoice.phase != "idle") AlertDialog(onDismissRequest = noteVoice::cancel,
    modifier = Modifier.testTag("note-voice-record-dialog"),
    title = { Text(stringResource(R.string.notes_create_voice)) },
    text = { Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
      Text(when (noteVoice.phase) {
        "recording" -> stringResource(R.string.voice_recording_seconds, noteVoiceElapsed)
        "paused" -> stringResource(R.string.voice_recording_paused_seconds,
          noteVoice.elapsedSeconds)
        "ready" -> stringResource(R.string.voice_recorded_seconds, noteVoice.durationSeconds)
        "playing" -> stringResource(R.string.voice_playing)
        else -> stringResource(R.string.voice_record_error)
      })
      if (noteVoice.error.isNotBlank()) Text(noteVoice.error,
        color = MaterialTheme.colorScheme.error)
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (noteVoice.phase == "recording" || noteVoice.phase == "paused") {
          OutlinedButton(
            onClick = {
              val clipNum = ((recordings.maxOfOrNull { it.clipIndex } ?: 0) + 1).coerceAtLeast(1)
              val token = formatRecordingTimestampRef(clipNum, noteVoice.elapsedSeconds * 1_000L, isChinese)
              editorController.insertTextAtCursor(token)
              xopcShowToast(context, context.getString(R.string.notes_timestamp_inserted, token))
            },
            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
            modifier = Modifier.testTag("note-voice-insert-timestamp"),
          ) {
            ActionIcon(R.drawable.action_clock, size = 15.dp, color = MaterialTheme.colorScheme.primary)
          }
          OutlinedButton(onClick = if (noteVoice.phase == "recording")
            noteVoice::pauseRecording else noteVoice::resumeRecording,
            modifier = Modifier.testTag("note-voice-pause-resume")) {
            Text(stringResource(if (noteVoice.phase == "recording") R.string.voice_record_pause
              else R.string.voice_record_resume))
          }
          Button(onClick = noteVoice::stopRecording,
            modifier = Modifier.testTag("note-voice-stop")) {
            Text(stringResource(R.string.voice_record_stop))
          }
        }
        if (noteVoice.phase == "ready") {
          OutlinedButton(onClick = noteVoice::play) { Text(stringResource(R.string.voice_preview)) }
          Button(onClick = { scope.launch {
            noteVoiceBusy = true; attachmentError = false
            try {
              val (bytes, seconds) = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
                noteVoice.consume()
              }
              onAttachVoice(bytes, seconds)
              noteVoice.cancel()
            } catch (_: Exception) { attachmentError = true }
            noteVoiceBusy = false
          } }, enabled = !noteVoiceBusy, modifier = Modifier.testTag("note-voice-add")) {
            Text(stringResource(R.string.voice_add_attachment))
          }
        }
        if (noteVoice.phase == "playing") OutlinedButton(onClick = noteVoice::stopPlayback) {
          Text(stringResource(R.string.voice_record_stop))
        }
      }
      if (attachmentError) Text(stringResource(R.string.notes_attachment_error),
        color = MaterialTheme.colorScheme.error)
    } }, confirmButton = { TextButton(onClick = noteVoice::cancel) {
      Text(stringResource(R.string.progress_cancel))
    } })
  val detail = state.detail?.takeIf { it.id == selectedId }
  if (historyOpen && detail != null) XopcBottomSheet(XopcSheetPreset.Medium, onDismissRequest = { historyOpen = false },
    modifier = Modifier.testTag("note-history-sheet")) {
    BackHandler(enabled = historyTimestamp != null) {
      historyTimestamp = null
      onLoadHistory()
    }
    Column(modifier = Modifier.fillMaxWidth().heightIn(max = 560.dp)
      .padding(horizontal = 20.dp, vertical = 12.dp),
      verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Text(stringResource(R.string.notes_history), style = MaterialTheme.typography.titleLarge)
      if (state.historyLoading || state.snapshotLoading || state.restoreBusy) {
        BrandLoadingPanel(modifier = Modifier.testTag("note-history-loading"))
      } else if (state.restoreError || state.snapshotError || state.historyError) {
        Text(stringResource(R.string.notes_history_error), color = MaterialTheme.colorScheme.error,
          modifier = Modifier.testTag("note-history-error"))
        OutlinedButton(onClick = {
          if (state.snapshotError && historyTimestamp != null) onLoadSnapshot(historyTimestamp!!)
          else onLoadHistory()
        }, modifier = Modifier.testTag("note-history-retry")) {
          Text(stringResource(R.string.progress_refresh))
        }
      } else if (state.snapshot?.noteId == detail.id) {

        Text(state.snapshot.title ?: detail.title, style = MaterialTheme.typography.titleMedium)
        Column(modifier = Modifier.weight(1f, fill = false)
          .verticalScroll(rememberScrollState()).testTag("note-history-preview")) {
          MarkdownContent(state.snapshot.markdown)
        }
        Button(onClick = { restoreConfirmOpen = true },
          modifier = Modifier.testTag("note-history-restore")) {
          Text(stringResource(R.string.notes_restore_version))
        }
      } else if (state.history.isEmpty()) {
        Text(stringResource(R.string.notes_history_empty), modifier = Modifier.testTag("note-history-empty"))
      } else {
        LazyColumn(modifier = Modifier.heightIn(max = 420.dp)) {
          itemsIndexed(state.history, key = { idx, entry -> "${entry.timestamp}#$idx" }) { _, entry ->
            TextButton(onClick = {
              historyTimestamp = entry.timestamp
              onLoadSnapshot(entry.timestamp)
            }, modifier = Modifier.fillMaxWidth().testTag("note-history-${entry.timestamp}")) {
              Text("${DateFormat.getDateTimeInstance().format(Date(entry.timestamp))} · " +
                entry.snippet.ifBlank { entry.trigger })
            }
          }
        }
      }
    }
  }
  if (restoreConfirmOpen) XopcConfirmDialog(
    onDismiss = { restoreConfirmOpen = false },
    onConfirm = { restoreConfirmOpen = false; onRestoreSnapshot() },
    title = stringResource(R.string.notes_restore_version),
    message = stringResource(R.string.notes_restore_confirm),
    confirmLabel = stringResource(R.string.notes_restore_version),
    confirmTag = "note-history-confirm-restore",
  )
  if (deleteConfirmOpen) XopcConfirmDialog(
    onDismiss = { deleteConfirmOpen = false },
    onConfirm = { deleteConfirmOpen = false; onDeleteNote() },
    title = stringResource(R.string.notes_delete),
    message = stringResource(R.string.notes_delete_confirm),
    confirmLabel = stringResource(R.string.notes_delete),
    destructive = true,
    confirmTag = "note-confirm-delete",
    cancelTag = "note-cancel-delete",
  )
  if (moreOpen && detail != null) XopcBottomSheet(XopcSheetPreset.Medium, onDismissRequest = { moreOpen = false },
    modifier = Modifier.testTag("note-more-sheet")) {
    XopcSheetHeader(title = stringResource(R.string.notes_more), onClose = { moreOpen = false })
    Column(modifier = Modifier.fillMaxWidth().verticalScroll(rememberScrollState())
      .padding(horizontal = 20.dp, vertical = 4.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp)) {
      NoteSheetActionRow(R.drawable.action_search, stringResource(R.string.notes_reading_tools),
        enabled = detail.markdown.isNotBlank() || detailReader.entries.isNotEmpty(),
        tag = "note-more-find") {
        moreOpen = false
        readingToolsOpen = true
      }
      NoteSheetActionRow(R.drawable.action_lightbulb, stringResource(R.string.notes_ai_edit),
        enabled = detail.remoteVersion != null && !state.metadataBusy && !state.deleteBusy,
        tag = "note-detail-ai") {
        moreOpen = false
        openAiEdit()
      }
      NoteSheetActionRow(R.drawable.action_clock, stringResource(R.string.notes_history),
        enabled = !state.metadataBusy && !state.deleteBusy,
        tag = "note-detail-history") {
        moreOpen = false
        openHistorySheet()
      }
      NoteSheetActionRow(R.drawable.action_pin,
        stringResource(if (detail.pinned) R.string.notes_unpin else R.string.notes_pin),
        enabled = !state.metadataBusy, tag = "note-toggle-pin") {
        moreOpen = false
        onMetadataChange(NoteMetadataPatch(pinned = !detail.pinned))
      }
      NoteSheetActionRow(R.drawable.message_bookmark, stringResource(R.string.notes_manage_tags),
        enabled = !state.metadataBusy, tag = "note-manage-tags") {
        selectedTags = detail.tags.distinct()
        tagsText = ""
        moreOpen = false
        tagsOpen = true
      }
      NoteSheetActionRow(R.drawable.message_share, stringResource(R.string.notes_share),
        enabled = !state.shareBusy && !state.metadataBusy && !state.deleteBusy &&
          !state.draftSaving && state.draft?.takeIf {
            it.id == detail.id && it.version != state.draftSyncedVersion
          } == null,
        tag = "note-share") {
        moreOpen = false
        onShareNote()
      }
      if (detail.status != "archived") NoteSheetActionRow(R.drawable.action_folder,
        stringResource(R.string.notes_archive), enabled = !state.metadataBusy, tag = "note-archive") {
        moreOpen = false
        onMetadataChange(NoteMetadataPatch(status = "archived"))
      }
      NoteSheetActionRow(R.drawable.action_delete, stringResource(R.string.notes_delete),
        enabled = !state.deleteBusy && !state.metadataBusy, destructive = true, tag = "note-delete") {
        moreOpen = false
        deleteConfirmOpen = true
      }
    }
  }
  if (state.shareBusy) AlertDialog(onDismissRequest = {},
    title = { Text(stringResource(R.string.notes_share)) },
    text = { BrandLoadingPanel(modifier = Modifier.testTag("note-share-loading"), minHeight = 120.dp) },
    confirmButton = {})
  if (state.shareError) AlertDialog(onDismissRequest = onDismissShare,
    title = { Text(stringResource(R.string.notes_share)) },
    text = { Text(stringResource(R.string.notes_share_error)) },
    confirmButton = { TextButton(onClick = onDismissShare) { Text(stringResource(R.string.assistant_close)) } })
  val share = state.share?.takeIf { it.noteId == selectedId && detail?.id == selectedId }
  if (share != null) XopcBottomSheet(XopcSheetPreset.Medium, onDismissRequest = onDismissShare,
    modifier = Modifier.testTag("note-share-sheet")) {
    Column(modifier = Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(20.dp),
      verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Text(share.title, style = MaterialTheme.typography.titleLarge)
      Text(share.url, color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.testTag("note-share-url"))
      Text(stringResource(when (share.reachability) {
        "public" -> R.string.notes_share_public
        "lan" -> R.string.notes_share_lan
        else -> R.string.notes_share_local
      }))
      if (share.hint.isNotBlank()) Text(share.hint)
      Text(stringResource(R.string.notes_share_expires, share.expiresAt))
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedButton(onClick = {
          (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager)
            .setPrimaryClip(ClipData.newPlainText(share.title, share.url))
        }, modifier = Modifier.testTag("note-share-copy")) { Text(stringResource(R.string.notes_share_copy)) }
        Button(onClick = {
          val send = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, "${share.title}\n${share.url}")
          }
          runCatching { context.startActivity(Intent.createChooser(send, null)) }
        }, modifier = Modifier.testTag("note-share-system")) {
          Text(stringResource(R.string.notes_share_system))
        }
      }
    }
  }
  if (tagsOpen && detail != null) {
    val suggestedTags = remember(state.items, parsedTags) {
      state.items.flatMap { it.tags }.distinct().filterNot { it in parsedTags }.take(18)
    }
    AlertDialog(
      onDismissRequest = { tagsOpen = false },
      title = { Text(stringResource(R.string.notes_manage_tags)) },
      text = {
        Column(
          modifier = Modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
          verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          if (selectedTags.isNotEmpty()) {
            FlowRow(
              modifier = Modifier.fillMaxWidth(),
              horizontalArrangement = Arrangement.spacedBy(6.dp),
              verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              selectedTags.forEach { tag ->
                Surface(
                  onClick = { selectedTags = selectedTags.filterNot { it == tag } },
                  shape = CircleShape,
                  color = MaterialTheme.colorScheme.primaryContainer,
                  modifier = Modifier.testTag("note-tag-chip-$tag"),
                ) {
                  Row(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                  ) {
                    Text(
                      text = "#$tag",
                      style = MaterialTheme.typography.labelMedium,
                      color = MaterialTheme.colorScheme.primary,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                      modifier = Modifier.widthIn(max = 180.dp),
                    )
                    Text(
                      text = "×",
                      style = MaterialTheme.typography.labelMedium,
                      color = MaterialTheme.colorScheme.primary,
                    )
                  }
                }
              }
            }
          } else {
            Text(
              text = stringResource(R.string.notes_tags_empty_hint),
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            OutlinedTextField(
              value = tagsText,
              onValueChange = { tagsText = it.take(51_300) },
              singleLine = true,
              keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
              keyboardActions = KeyboardActions(onDone = { commitTagInput() }),
              placeholder = { Text(stringResource(R.string.notes_tags_hint)) },
              modifier = Modifier.weight(1f).testTag("note-tags-input"),
            )
            FilledTonalButton(
              onClick = ::commitTagInput,
              enabled = pendingInputTags.isNotEmpty() && tagsValid,
              contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
              modifier = Modifier.height(44.dp).testTag("note-tags-add"),
            ) {
              Text(stringResource(R.string.notes_tags_add))
            }
          }
          if (!tagsValid) {
            Text(
              text = stringResource(R.string.notes_tags_limit),
              color = MaterialTheme.colorScheme.error,
              modifier = Modifier.testTag("note-tags-limit"),
            )
          }
          if (suggestedTags.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
              Text(
                text = stringResource(R.string.notes_tags_suggested),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
              FlowRow(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
              ) {
                suggestedTags.forEach { tag ->
                  Surface(
                    onClick = {
                      if (parsedTags.size < 100) {
                        selectedTags = (selectedTags + tag).distinct()
                      }
                    },
                    enabled = parsedTags.size < 100,
                    shape = CircleShape,
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    modifier = Modifier.testTag("note-tag-suggestion-$tag"),
                  ) {
                    Text(
                      text = "#$tag",
                      style = MaterialTheme.typography.labelMedium,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                      modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                      maxLines = 1,
                    )
                  }
                }
              }
            }
          }
        }
      },
      confirmButton = {
        TextButton(
          onClick = {
            tagsOpen = false
            tagsText = ""
            onMetadataChange(NoteMetadataPatch(tags = parsedTags))
          },
          enabled = !state.metadataBusy && tagsValid,
          modifier = Modifier.testTag("note-tags-save"),
        ) {
          Text(stringResource(R.string.notes_tags_save))
        }
      },
      dismissButton = {
        TextButton(onClick = { tagsOpen = false }) {
          Text(stringResource(R.string.assistant_close))
        }
      },
    )
  }
}

@Composable
internal fun NoteDraftContent(
  state: NotesUiState,
  onChange: (String, String) -> Unit,
  onSave: () -> Unit,
  modifier: Modifier = Modifier,
  onResolveConflict: (Boolean) -> Unit = {},
  onQuickPhoto: () -> Unit = {},
  onAddAttachment: () -> Unit = {},
  attachmentBusy: Boolean = false,
  attachmentError: Boolean = false,
  controller: NoteRichEditorController = remember { NoteRichEditorController() },
  initialFocusBlock: Int = 0,
  initialFocusAtEnd: Boolean = false,
  activeDetail: NoteDetail? = null,
  attachments: List<NoteAttachment> = emptyList(),
  onLoadAttachment: suspend (String, String) -> ByteArray = { _, _ -> byteArrayOf() },
  onPreviewAttachment: (NoteAttachment) -> Unit = {},
  onDismissEditing: () -> Unit = onSave,
) {
  val draft = state.draft
  val headerTopPadding = LocalFloatingHeaderTopPadding.current
  val configuration = LocalConfiguration.current
  val isChinese = remember(configuration) {
    configuration.locales[0]?.language?.startsWith("zh", ignoreCase = true) == true
  }
  Column(modifier = modifier.fillMaxWidth()) {
    if (draft == null) {
      Column(
        modifier = Modifier.fillMaxWidth().padding(top = headerTopPadding + 8.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        if (state.draftError) Text(
          stringResource(R.string.notes_draft_error),
          color = MaterialTheme.colorScheme.error,
        )
        else BrandLoadingPanel(modifier = Modifier.testTag("notes-draft-loading"))
      }
      return@Column
    }
    LaunchedEffect(draft.id) {
      controller.resetHistoryState()
    }
    val conflict = state.draftConflict?.takeIf { it.id == draft.id }
    val enabled = !(state.draftSaving && conflict != null)
    val titleHint = stringResource(R.string.notes_title)
    val metaDetail = activeDetail?.takeIf { it.id == draft.id } ?: state.detail?.takeIf { it.id == draft.id }
    val metaTimestamp = remember(metaDetail?.updatedAt, draft.id, isChinese) {
      formatNoteRelativeTimestamp(metaDetail?.updatedAt ?: System.currentTimeMillis(), isChinese)
    }
    val metaStatus = metaDetail?.status ?: "inbox"
    key(draft.id) {
      NoteRichEditor(
        markdown = draft.markdown,
        onMarkdownChange = { nextMarkdown -> onChange(draft.title, nextMarkdown) },
        modifier = Modifier.fillMaxWidth().weight(1f).padding(bottom = 8.dp),
        noteId = draft.id,
        attachments = attachments,
        enabled = enabled,
        initialFocusBlock = initialFocusBlock,
        initialFocusAtEnd = initialFocusAtEnd,
        controller = controller,
        onQuickPhoto = onQuickPhoto,
        onOpenInsert = onAddAttachment,
        onDismissEditing = onDismissEditing,
        onLoadAttachment = onLoadAttachment,
        onPreviewAttachment = onPreviewAttachment,
        headerContent = {
          Column(
            modifier = Modifier.fillMaxWidth().padding(top = headerTopPadding + 4.dp, bottom = 6.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            if (conflict != null) {
              Surface(
                shape = themedCorners(14),
                color = MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.45f),
                modifier = Modifier.fillMaxWidth().testTag("notes-conflict"),
              ) {
                Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                  Text(
                    stringResource(R.string.notes_conflict_title),
                    style = MaterialTheme.typography.titleMedium,
                    color = MaterialTheme.colorScheme.error,
                  )
                  Text(
                    stringResource(R.string.notes_conflict_help),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                  )
                  Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedButton(
                      onClick = { onResolveConflict(false) },
                      enabled = !state.draftSaving,
                      modifier = Modifier.testTag("notes-use-remote"),
                    ) {
                      Text(stringResource(R.string.notes_use_remote))
                    }
                    Button(
                      onClick = { onResolveConflict(true) },
                      enabled = !state.draftSaving,
                      modifier = Modifier.testTag("notes-keep-local"),
                    ) {
                      Text(stringResource(R.string.notes_keep_local))
                    }
                  }
                }
              }
            }
            if (state.draftError) Text(
              stringResource(R.string.notes_draft_error),
              color = MaterialTheme.colorScheme.error,
              modifier = Modifier.testTag("notes-draft-error"),
            )
            if (attachmentError) Text(
              stringResource(R.string.notes_attachment_error),
              color = MaterialTheme.colorScheme.error,
              modifier = Modifier.testTag("note-attachment-error"),
            )
            if (state.draftLimitReached) Text(
              stringResource(R.string.notes_draft_limit),
              color = MaterialTheme.colorScheme.error,
              modifier = Modifier.testTag("notes-draft-limit"),
            )
            if (attachmentBusy) BrandLoadingIndicator(modifier = Modifier.fillMaxWidth())
            BasicTextField(
              value = draft.title,
              onValueChange = { onChange(it, draft.markdown) },
              modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp).testTag("notes-draft-title"),
              textStyle = MaterialTheme.typography.headlineMedium.copy(
                color = MaterialTheme.colorScheme.onSurface,
                fontWeight = FontWeight.Bold,
              ),
              cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
              singleLine = true,
              enabled = enabled,
              decorationBox = { inner ->
                Box(Modifier.fillMaxWidth()) {
                  if (draft.title.isEmpty()) Text(
                    titleHint,
                    style = MaterialTheme.typography.headlineMedium,
                    fontWeight = FontWeight.Bold,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                  )
                  inner()
                }
              },
            )
            // Keep compact metadata row below title input (subtly dimmed) to prevent reading<->editing layout jump.
            Row(
              modifier = Modifier.fillMaxWidth().alpha(0.68f).testTag("note-editor-metadata"),
              horizontalArrangement = Arrangement.spacedBy(8.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Text(
                text = metaTimestamp,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.weight(1f),
              )
              Surface(shape = CircleShape, color = MaterialTheme.colorScheme.surfaceContainerLow) {
                Text(
                  text = noteStatusLabel(metaStatus),
                  modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                  style = MaterialTheme.typography.labelMedium,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
              }
            }
          }
        },
      )
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun NotesListContent(state: NotesUiState, search: String, onSearchChange: (String) -> Unit,
  onSubmit: () -> Unit, onStatus: (String) -> Unit, onOpen: (String) -> Unit,
  onLoadMore: () -> Unit, modifier: Modifier = Modifier, onOpenDraft: (String) -> Unit = {},
  searchOpen: Boolean = false, listState: LazyListState = rememberLazyListState(),
  bottomContentPadding: Dp = 20.dp,
  onSwipePin: ((NoteSummary) -> Unit)? = null,
  onSwipeArchive: ((NoteSummary) -> Unit)? = null,
  onSwipeDelete: ((NoteSummary) -> Unit)? = null) {
  val headerTopPadding = LocalFloatingHeaderTopPadding.current
  val configuration = LocalConfiguration.current
  val isChinese = remember(configuration) {
    configuration.locales[0]?.language?.startsWith("zh", ignoreCase = true) == true
  }
  var userPullRefreshing by remember { mutableStateOf(false) }
  var selectedTag by rememberSaveable(state.gatewayId) { mutableStateOf<String?>(null) }
  var pendingSwipeDelete by remember(state.gatewayId) { mutableStateOf<NoteSummary?>(null) }
  val availableTags = remember(state.items) {
    state.items.flatMap { it.tags }.distinct().take(24)
  }
  LaunchedEffect(state.status) {
    selectedTag = null
  }
  LaunchedEffect(availableTags, state.loading) {
    if (!state.loading && selectedTag != null && selectedTag !in availableTags) {
      selectedTag = null
    }
  }
  LaunchedEffect(state.loading) {
    if (!state.loading) userPullRefreshing = false
  }
  val filteredItems = remember(state.items, selectedTag) {
    val activeTag = selectedTag
    if (activeTag == null) state.items else state.items.filter { activeTag in it.tags }
  }
  pendingSwipeDelete?.let { target ->
    XopcConfirmDialog(
      onDismiss = { pendingSwipeDelete = null },
      onConfirm = {
        pendingSwipeDelete = null
        onSwipeDelete?.invoke(target)
      },
      title = stringResource(R.string.notes_delete),
      message = stringResource(R.string.notes_delete_confirm),
      confirmLabel = stringResource(R.string.notes_delete),
      destructive = true,
      confirmTag = "note-swipe-confirm-delete",
    )
  }
  XopcPullToRefreshBox(
    isRefreshing = userPullRefreshing && state.loading && state.items.isNotEmpty(),
    onRefresh = {
      userPullRefreshing = true
      onSubmit()
    },
    modifier = modifier,
  ) {
    LazyColumn(
      state = listState,
      modifier = Modifier.fillMaxSize().testTag("notes-list"),
      verticalArrangement = Arrangement.spacedBy(8.dp),
      contentPadding = PaddingValues(top = headerTopPadding + 4.dp, bottom = bottomContentPadding),
    ) {
      if (availableTags.isNotEmpty()) {
        item(key = "notes-tag-filter-strip") {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .horizontalScroll(rememberScrollState())
              .testTag("notes-tag-filter-strip"),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            val allSelected = selectedTag == null
            Surface(
              onClick = { selectedTag = null },
              shape = CircleShape,
              color = if (allSelected) MaterialTheme.colorScheme.primaryContainer
                else MaterialTheme.colorScheme.surfaceContainerLow,
              modifier = Modifier.height(30.dp).testTag("notes-tag-filter-all"),
            ) {
              Box(Modifier.padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
                Text(
                  text = stringResource(R.string.notes_tag_filter_all),
                  style = MaterialTheme.typography.labelMedium,
                  fontWeight = if (allSelected) FontWeight.SemiBold else FontWeight.Normal,
                  color = if (allSelected) MaterialTheme.colorScheme.primary
                    else MaterialTheme.colorScheme.onSurfaceVariant,
                  maxLines = 1,
                )
              }
            }
            availableTags.forEach { tag ->
              val active = selectedTag == tag
              Surface(
                onClick = { selectedTag = if (active) null else tag },
                shape = CircleShape,
                color = if (active) MaterialTheme.colorScheme.primaryContainer
                  else MaterialTheme.colorScheme.surfaceContainerLow,
                modifier = Modifier.height(30.dp).testTag("notes-tag-filter-$tag"),
              ) {
                Box(Modifier.padding(horizontal = 11.dp), contentAlignment = Alignment.Center) {
                  Text(
                    text = "#$tag",
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                    color = if (active) MaterialTheme.colorScheme.primary
                      else MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                  )
                }
              }
            }
          }
        }
      }
      if (state.loading && state.items.isEmpty()) item {
        XopcListSkeleton(modifier = Modifier.testTag("notes-loading"), rows = 4)
      }
      if (state.listError) item {
        XopcErrorState(
          message = stringResource(R.string.progress_load_failed),
          retryLabel = stringResource(R.string.progress_refresh),
          onRetry = onSubmit,
          retryTag = "notes-retry",
        )
      }
      val visibleDrafts = visibleNoteDrafts(state.drafts)
      if (!state.loading && !state.listError && filteredItems.isEmpty() && visibleDrafts.isEmpty()) item {
        XopcEmptyState(
          message = stringResource(if (search.isBlank() && selectedTag == null) R.string.notes_empty else R.string.notes_no_matches),
          modifier = Modifier.testTag("notes-empty"),
        )
      }
      items(visibleDrafts, key = { "draft-${it.id}" }) { draft ->
        NoteDraftCard(draft, onOpenDraft)
      }
      items(filteredItems, key = { it.id }) { note ->
        val showArchivedBadge = state.status.isEmpty() && note.status == "archived"
        val swipeEnabled = onSwipePin != null || onSwipeArchive != null || onSwipeDelete != null
        if (swipeEnabled) {
          val latestNote by rememberUpdatedState(note)
          val latestOnSwipePin by rememberUpdatedState(onSwipePin)
          val latestOnSwipeArchive by rememberUpdatedState(onSwipeArchive)
          val latestOnSwipeDelete by rememberUpdatedState(onSwipeDelete)
          @Suppress("DEPRECATION")
          val dismissState = rememberSwipeToDismissBoxState(
            confirmValueChange = { value ->
              when (value) {
                SwipeToDismissBoxValue.StartToEnd -> {
                  latestOnSwipePin?.invoke(latestNote)
                  false
                }
                SwipeToDismissBoxValue.EndToStart -> {
                  if (latestNote.status != "archived" && latestOnSwipeArchive != null) {
                    latestOnSwipeArchive?.invoke(latestNote)
                  } else if (latestOnSwipeDelete != null) {
                    pendingSwipeDelete = latestNote
                  }
                  false
                }
                SwipeToDismissBoxValue.Settled -> true
              }
            },
          )
          SwipeToDismissBox(
            state = dismissState,
            enableDismissFromStartToEnd = onSwipePin != null,
            enableDismissFromEndToStart = onSwipeArchive != null || onSwipeDelete != null,
            backgroundContent = {
              val dir = dismissState.dismissDirection
              if (dir == SwipeToDismissBoxValue.Settled) {
                Box(Modifier.fillMaxSize())
              } else {
                val isPinSide = dir == SwipeToDismissBoxValue.StartToEnd
                val isArchive = note.status != "archived" && onSwipeArchive != null
                val bgColor = when {
                  isPinSide -> MaterialTheme.colorScheme.primaryContainer
                  isArchive -> MaterialTheme.colorScheme.secondaryContainer
                  else -> MaterialTheme.colorScheme.errorContainer
                }
                val fgColor = when {
                  isPinSide -> MaterialTheme.colorScheme.primary
                  isArchive -> MaterialTheme.colorScheme.onSecondaryContainer
                  else -> MaterialTheme.colorScheme.error
                }
                Box(
                  modifier = Modifier
                    .fillMaxSize()
                    .clip(themedCorners(16))
                    .background(bgColor)
                    .padding(horizontal = 18.dp),
                  contentAlignment = if (isPinSide) Alignment.CenterStart else Alignment.CenterEnd,
                ) {
                  Row(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                  ) {
                    ActionIcon(
                      when {
                        isPinSide -> R.drawable.action_pin
                        isArchive -> R.drawable.action_archive
                        else -> R.drawable.action_delete
                      },
                      size = 17.dp,
                      color = fgColor,
                    )
                    Text(
                      text = stringResource(
                        when {
                          isPinSide && note.pinned -> R.string.notes_unpin
                          isPinSide -> R.string.notes_pin
                          isArchive -> R.string.notes_archive
                          else -> R.string.notes_delete
                        },
                      ),
                      style = MaterialTheme.typography.labelLarge,
                      fontWeight = FontWeight.Medium,
                      color = fgColor,
                    )
                  }
                }
              }
            },
          ) {
            NoteCard(note, isChinese = isChinese, showArchivedBadge = showArchivedBadge, onOpen = onOpen)
          }
        } else {
          NoteCard(note, isChinese = isChinese, showArchivedBadge = showArchivedBadge, onOpen = onOpen)
        }
      }
      if (state.hasMore) item {
        OutlinedButton(onClick = onLoadMore, enabled = !state.loadingMore,
          modifier = Modifier.fillMaxWidth().testTag("notes-load-more")) {
          if (state.loadingMore) BrandLoadingIndicator(extent = 20.dp)
          Text(stringResource(R.string.notes_load_more))
        }
      }
      if (state.moreError) item {
        XopcInlineBanner(
          message = stringResource(R.string.notes_more_error),
          tone = XopcBannerTone.Danger,
          modifier = Modifier.testTag("notes-more-error"),
        )
      }
    }
  }
}

@Composable
private fun NotesFilesContent(
  spaces: List<ManagedFileSpace>,
  items: List<ManagedFile>,
  selected: ManagedFile?,
  content: ByteArray?,
  loading: Boolean,
  error: Boolean,
  onRetry: () -> Unit,
  onOpenSpace: (ManagedFileSpace) -> Unit,
  onOpenFile: (ManagedFile) -> Unit,
  modifier: Modifier = Modifier,
  search: String = "",
  searchOpen: Boolean = false,
  onOpenSearch: () -> Unit = {},
  onSearchChange: (String) -> Unit = {},
  onCollapseSearch: () -> Unit = {},
  onCloseSearch: () -> Unit = {},
  breadcrumb: String = "",
  showRecentSectionTitle: Boolean = true,
  topInset: Dp = LocalFloatingHeaderTopPadding.current,
  onUpload: (() -> Unit)? = null,
  uploadEnabled: Boolean = true,
) {
  if (selected != null) {
    Column(
      modifier = modifier.fillMaxSize().padding(top = topInset),
      verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      if (error) {
        XopcInlineBanner(
          message = stringResource(R.string.progress_load_failed),
          tone = XopcBannerTone.Danger,
          actionLabel = stringResource(R.string.progress_refresh),
          onAction = onRetry,
          actionTag = "notes-files-retry",
          modifier = Modifier.padding(horizontal = XopcDesignTokens.PagePaddingX),
        )
      }
      Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = XopcDesignTokens.PagePaddingX),
        verticalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        Text(
          selected.name,
          style = MaterialTheme.typography.titleLarge,
          modifier = Modifier.testTag("notes-file-title"),
        )
        Text(
          selected.relativePath,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
      val isBitmap = isBitmapPreview(selected.name, selected.mimeType)
      val decodedBitmap by produceState<Pair<Boolean, android.graphics.Bitmap?>>(false to null, content, isBitmap) {
        if (content != null && isBitmap) {
          value = true to kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
            decodeChatThumbnail(content, 2048)
          }
        } else {
          value = false to null
        }
      }
      val bitmap = decodedBitmap.second
      if (content != null && isBitmap && !decodedBitmap.first) {
        Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
          BrandLoadingIndicator(extent = 28.dp, modifier = Modifier.testTag("notes-files-loading"))
        }
      } else if (bitmap != null) {
        Image(
          bitmap.asImageBitmap(),
          selected.name,
          modifier = Modifier.fillMaxWidth().weight(1f).testTag("notes-file-image"),
          contentScale = ContentScale.Fit,
        )
      } else if (content != null) {
        FilePreviewContent(
          selected.name,
          selected.mimeType,
          content,
          modifier = Modifier.fillMaxWidth().weight(1f).testTag("notes-file-preview"),
        )
      } else if (loading) {
        Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
          BrandLoadingIndicator(extent = 28.dp, modifier = Modifier.testTag("notes-files-loading"))
        }
      } else {
        XopcEmptyState(
          message = stringResource(R.string.notes_file_preview_unavailable),
          icon = R.drawable.tab_notes,
        )
      }
    }
    return
  }

  val hasContent = spaces.isNotEmpty() || items.isNotEmpty()
  Box(modifier = modifier.fillMaxSize()) {
    XopcPullToRefreshBox(
      isRefreshing = loading && hasContent,
      onRefresh = onRetry,
      modifier = Modifier.fillMaxSize(),
    ) {
      LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(
          start = XopcDesignTokens.PagePaddingX,
          end = XopcDesignTokens.PagePaddingX,
          top = topInset + 4.dp,
          bottom = if (onUpload != null) 84.dp else BOTTOM_SEARCH_CLEARANCE,
        ),
      ) {
        if (onUpload != null && !searchOpen && search.isNotBlank()) {
          item(key = "files-active-search") {
            Box(Modifier.padding(bottom = 8.dp)) {
              ActiveSearchChip(
                query = search,
                onEdit = onOpenSearch,
                onClear = onCloseSearch,
                chipTag = "notes-files-active-search-chip",
                clearTag = "notes-files-active-search-clear",
              )
            }
          }
        }
        if (breadcrumb.isNotBlank()) {
          item(key = "breadcrumb") {
            Row(
              modifier = Modifier.fillMaxWidth().padding(start = 4.dp, bottom = 10.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              ActionIcon(R.drawable.action_folder, size = 14.dp, color = MaterialTheme.colorScheme.onSurfaceVariant)
              Text(
                text = breadcrumb,
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
          }
        }
        if (error && hasContent) {
          item(key = "files-error-banner") {
            XopcInlineBanner(
              message = stringResource(R.string.progress_load_failed),
              tone = XopcBannerTone.Danger,
              actionLabel = stringResource(R.string.progress_refresh),
              onAction = onRetry,
              actionTag = "notes-files-retry",
              modifier = Modifier.padding(bottom = 12.dp),
            )
          }
        }
        if (loading && !hasContent) {
          item(key = "files-loading") {
            XopcListSkeleton(rows = 6, modifier = Modifier.testTag("notes-files-loading"))
          }
        } else if (error && !hasContent) {
          item(key = "files-error") {
            XopcErrorState(
              message = stringResource(R.string.progress_load_failed),
              retryLabel = stringResource(R.string.progress_refresh),
              onRetry = onRetry,
              retryTag = "notes-files-retry",
            )
          }
        } else {
          if (spaces.isNotEmpty()) {
            item(key = "section-spaces") {
              Text(
                text = stringResource(R.string.notes_file_spaces),
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(start = 4.dp, top = 4.dp, bottom = 8.dp),
              )
            }
            itemsIndexed(spaces, key = { _, space -> "space-${space.id}" }) { index, space ->
              FileSpaceGroupRow(
                space = space,
                isFirst = index == 0,
                isLast = index == spaces.lastIndex,
                onOpen = { onOpenSpace(space) },
              )
            }
          }
          if (items.isNotEmpty()) {
            if (showRecentSectionTitle) {
              item(key = "section-recent") {
                Text(
                  text = stringResource(R.string.notes_file_items),
                  style = MaterialTheme.typography.labelLarge,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  modifier = Modifier.padding(
                    start = 4.dp,
                    top = if (spaces.isNotEmpty()) 18.dp else 4.dp,
                    bottom = 8.dp,
                  ),
                )
              }
            }
            itemsIndexed(items, key = { _, file -> "file-${file.id}" }) { index, file ->
              ManagedFileGroupRow(
                file = file,
                isFirst = index == 0,
                isLast = index == items.lastIndex,
                onOpen = { onOpenFile(file) },
              )
            }
          }
          if (!loading && !error && !hasContent) {
            item(key = "files-empty") {
              XopcEmptyState(
                message = stringResource(if (search.isNotBlank()) R.string.notes_no_matches else R.string.notes_files_empty),
                icon = if (search.isNotBlank()) R.drawable.action_search else R.drawable.action_folder,
                actionLabel = if (search.isNotBlank()) stringResource(R.string.conversations_clear) else null,
                onAction = if (search.isNotBlank()) onCloseSearch else null,
              )
            }
          }
        }
      }
    }
    if (onUpload != null) {
      BottomActionSearchBar(
        label = stringResource(R.string.notes_search_files),
        expanded = searchOpen,
        query = search,
        onOpen = onOpenSearch,
        onChange = onSearchChange,
        onCollapse = onCollapseSearch,
        onClose = onCloseSearch,
        maxLength = 200,
        searchButtonTag = "notes-files-open-search",
        inputTag = "notes-files-search",
        clearTag = "notes-files-search-clear",
        closeButtonTag = "notes-files-search-close",
        modifier = Modifier.align(Alignment.BottomCenter),
      ) {
        Surface(
          modifier = Modifier.height(ROOT_DOCK_CONTROL_HEIGHT),
          shape = CircleShape,
          color = floatingPillSurfaceColor(MaterialTheme.colorScheme),
        ) {
          Box(Modifier.padding(4.dp), contentAlignment = Alignment.Center) {
            DockCreateButton(
              label = stringResource(R.string.file_space_upload),
              tag = "notes-file-upload",
              enabled = uploadEnabled,
              onClick = onUpload,
            )
          }
        }
      }
    } else {
      PageBottomSearchBar(
        label = stringResource(R.string.notes_search_files),
        expanded = searchOpen,
        query = search,
        onOpen = onOpenSearch,
        onChange = onSearchChange,
        onCollapse = onCollapseSearch,
        onClose = onCloseSearch,
        maxLength = 200,
        openTag = "notes-files-open-search",
        inputTag = "notes-files-search",
        clearTag = "notes-files-search-clear",
        closeTag = "notes-files-search-close",
        modifier = Modifier.align(Alignment.BottomCenter),
      )
    }
  }
}

@Composable
private fun FileSpaceGroupRow(
  space: ManagedFileSpace,
  isFirst: Boolean,
  isLast: Boolean,
  onOpen: () -> Unit,
) {
  val shape = themedGroupItemCorners(XopcDesignTokens.RadiusMd, isFirst, isLast)
  Surface(
    onClick = onOpen,
    shape = shape,
    color = MaterialTheme.colorScheme.surface,
    modifier = Modifier.fillMaxWidth().testTag("notes-space-${space.id}"),
  ) {
    Column(Modifier.fillMaxWidth()) {
      Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 14.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        XopcListGlyph(R.drawable.action_folder)
        Text(
          text = space.title,
          style = MaterialTheme.typography.titleMedium,
          fontWeight = FontWeight.Medium,
          color = MaterialTheme.colorScheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
        ActionIcon(R.drawable.action_chevron_right, size = XopcDesignTokens.IconChevron, color = MaterialTheme.colorScheme.onSurfaceVariant)
      }
      if (!isLast) {
        HorizontalDivider(
          modifier = Modifier.padding(start = 62.dp, end = 14.dp),
          color = MaterialTheme.colorScheme.outlineVariant,
        )
      }
    }
  }
}

private fun managedFileIcon(file: ManagedFile): Int {
  if (file.kind == "directory") return R.drawable.action_folder
  val mime = file.mimeType.lowercase()
  val ext = file.name.substringAfterLast('.', "").lowercase()
  return when {
    mime.startsWith("image/") || isBitmapPreview(file.name, file.mimeType) -> R.drawable.action_photo
    mime.startsWith("video/") -> R.drawable.action_film
    mime.startsWith("audio/") -> R.drawable.action_music
    ext in setOf("kt", "kts", "java", "ts", "tsx", "js", "jsx", "mjs", "cjs", "py", "go", "rs", "swift",
      "c", "h", "cpp", "hpp", "sql", "json", "yaml", "yml", "toml", "xml", "html", "css", "sh", "ets") -> R.drawable.action_code
    else -> R.drawable.tab_notes
  }
}

private fun formatManagedFileSize(bytes: Long): String = when {
  bytes <= 0L -> ""
  bytes < 1024L -> "$bytes B"
  bytes < 1024L * 1024L -> String.format(java.util.Locale.US, "%.1f KB", bytes / 1024.0)
  bytes < 1024L * 1024L * 1024L -> String.format(java.util.Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0))
  else -> String.format(java.util.Locale.US, "%.1f GB", bytes / (1024.0 * 1024.0 * 1024.0))
}

@Composable
private fun ManagedFileGroupRow(
  file: ManagedFile,
  isFirst: Boolean,
  isLast: Boolean,
  onOpen: () -> Unit,
) {
  val shape = themedGroupItemCorners(XopcDesignTokens.RadiusMd, isFirst, isLast)
  val sizeText = if (file.kind == "directory") "" else formatManagedFileSize(file.size)
  val subtitle = listOf(file.relativePath, sizeText).filter { it.isNotBlank() }.joinToString(" · ")
  Surface(
    onClick = onOpen,
    shape = shape,
    color = MaterialTheme.colorScheme.surface,
    modifier = Modifier.fillMaxWidth().testTag("notes-file-${file.id}"),
  ) {
    Column(Modifier.fillMaxWidth()) {
      Row(
        modifier = Modifier.fillMaxWidth().heightIn(min = 60.dp).padding(horizontal = 14.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        XopcListGlyph(managedFileIcon(file))
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
          Text(
            text = file.name,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Medium,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
          if (subtitle.isNotBlank()) {
            Text(
              text = subtitle,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }
        ActionIcon(R.drawable.action_chevron_right, size = XopcDesignTokens.IconChevron, color = MaterialTheme.colorScheme.onSurfaceVariant)
      }
      if (!isLast) {
        HorizontalDivider(
          modifier = Modifier.padding(start = 62.dp, end = 14.dp),
          color = MaterialTheme.colorScheme.outlineVariant,
        )
      }
    }
  }
}

@Composable
private fun NoteDraftCard(draft: NoteDraft, onOpen: (String) -> Unit) {
  Card(onClick = { onOpen(draft.id) }, modifier = Modifier.fillMaxWidth().testTag("note-draft-${draft.id}")) {
    Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(5.dp)) {
      Text(draft.title.ifBlank { stringResource(R.string.notes_untitled) },
        style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
      Text(stringResource(R.string.notes_local_draft), style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.primary)
      if (draft.markdown.isNotBlank()) MarkdownContent(draft.markdown.take(500),
        modifier = Modifier.fillMaxWidth().testTag("note-draft-preview"), maxLines = 2)
    }
  }
}

@Composable
private fun NoteInsertGridTile(
  iconRes: Int,
  label: String,
  enabled: Boolean = true,
  tag: String = "",
  modifier: Modifier = Modifier,
  onClick: () -> Unit,
) {
  val contentAlpha = if (enabled) 1f else XopcDesignTokens.DisabledAlpha
  Surface(
    onClick = onClick,
    enabled = enabled,
    shape = themedCorners(14),
    color = MaterialTheme.colorScheme.surfaceContainerLow,
    modifier = modifier
      .height(78.dp)
      .then(if (tag.isNotEmpty()) Modifier.testTag(tag) else Modifier),
  ) {
    Column(
      modifier = Modifier.fillMaxSize().padding(horizontal = 6.dp, vertical = 10.dp).alpha(contentAlpha),
      horizontalAlignment = Alignment.CenterHorizontally,
      verticalArrangement = Arrangement.spacedBy(7.dp, Alignment.CenterVertically),
    ) {
      Surface(
        shape = CircleShape,
        color = MaterialTheme.colorScheme.surfaceContainerHigh,
        modifier = Modifier.size(34.dp),
      ) {
        Box(contentAlignment = Alignment.Center) {
          ActionIcon(iconRes, size = 18.dp, color = MaterialTheme.colorScheme.onSurface)
        }
      }
      Text(
        text = label,
        style = MaterialTheme.typography.labelMedium,
        color = MaterialTheme.colorScheme.onSurface,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
    }
  }
}

@Composable
private fun NoteSheetActionRow(iconRes: Int, label: String, enabled: Boolean = true,
  destructive: Boolean = false, tag: String = "", onClick: () -> Unit) {
  val contentColor = if (destructive) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface
  val containerColor = if (destructive) MaterialTheme.colorScheme.errorContainer.copy(alpha = 0.45f)
    else MaterialTheme.colorScheme.surfaceContainerLow
  Surface(onClick = onClick, enabled = enabled, shape = themedCorners(14), color = containerColor,
    modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).then(if (tag.isNotEmpty()) Modifier.testTag(tag) else Modifier)) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
      horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
      ActionIcon(iconRes, size = 18.dp, color = contentColor)
      Text(label, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium,
        color = contentColor, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
    }
  }
}

@Composable
private fun NoteCard(
  note: NoteSummary,
  isChinese: Boolean,
  showArchivedBadge: Boolean = false,
  onOpen: (String) -> Unit,
) {
  Card(
    onClick = { onOpen(note.id) },
    modifier = Modifier.fillMaxWidth().heightIn(min = 64.dp).testTag("note-${note.id}"),
    shape = themedCorners(16),
    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
  ) {
    Column(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 13.dp),
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      val title = note.title.ifBlank { stringResource(R.string.notes_untitled) }
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        if (note.pinned) {
          ActionIcon(R.drawable.action_pin, size = 14.dp, color = MaterialTheme.colorScheme.primary)
        }
        Text(
          text = title,
          style = MaterialTheme.typography.titleMedium,
          fontWeight = FontWeight.SemiBold,
          color = MaterialTheme.colorScheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
        if (showArchivedBadge) {
          Surface(
            shape = CircleShape,
            color = MaterialTheme.colorScheme.surfaceContainerHigh,
          ) {
            Text(
              text = stringResource(R.string.notes_archived),
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
              maxLines = 1,
            )
          }
        }
      }
      if (note.snippet.isNotBlank()) {
        Text(
          text = note.snippet,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
          style = MaterialTheme.typography.bodyMedium.copy(lineHeight = 20.sp),
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        val date = formatNoteRelativeTimestamp(note.updatedAt, isChinese)
        val meta = buildString {
          append(date)
          if (note.projectNames.isNotEmpty()) {
            append(" · ")
            append(note.projectNames.joinToString(" · "))
          }
        }
        Text(
          text = meta,
          style = MaterialTheme.typography.labelMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f, fill = false),
        )
        if (note.kind == "voice" || note.recordingDurationMs != null) {
          Surface(
            shape = CircleShape,
            color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.7f),
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
              horizontalArrangement = Arrangement.spacedBy(3.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              ActionIcon(R.drawable.action_microphone, size = 11.dp, color = MaterialTheme.colorScheme.primary)
              note.recordingDurationMs?.takeIf { it > 0L }?.let { durationMs ->
                Text(
                  text = formatRecordingClock(durationMs),
                  style = MaterialTheme.typography.labelSmall,
                  color = MaterialTheme.colorScheme.primary,
                  maxLines = 1,
                )
              }
            }
          }
        }
        note.tags.take(2).forEach { tag ->
          Surface(
            shape = CircleShape,
            color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.55f),
          ) {
            Text(
              text = "#$tag",
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.primary,
              modifier = Modifier.widthIn(max = 104.dp).padding(horizontal = 7.dp, vertical = 2.dp),
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }
      }
    }
  }
}

@Composable
internal fun NotesDetailContent(
  state: NotesUiState,
  id: String,
  onRetry: () -> Unit,
  modifier: Modifier = Modifier,
  onEdit: (Int) -> Unit = {},
  onEditAtEnd: () -> Unit = { onEdit(0) },
  onStatusChange: ((String) -> Unit)? = null,
  onToggleTask: ((Int, Boolean) -> Unit)? = null,
  onManageTags: (() -> Unit)? = null,
  onOpenLink: (String) -> Unit = {},
  onRecordingTimestampClick: ((RecordingTimestampRef) -> Unit)? = null,
  onLoadAttachment: suspend (String, String) -> ByteArray = { _, _ -> byteArrayOf() },
  onPreviewAttachment: (NoteAttachment) -> Unit = {},
  recordings: List<NoteRecording> = emptyList(),
  selectedRecordingId: String? = null,
  onSelectRecording: (String) -> Unit = {},
  seekRequest: Pair<String, Long>? = null,
  seekRequestVersion: Int = 0,
  onSeekRequestHandled: () -> Unit = {},
  onLoadRecordingAudio: suspend (NoteRecording, File) -> Unit = { _, _ -> },
  onAddRecordingClip: (() -> Unit)? = null,
  onDeleteRecording: (NoteRecording) -> Unit = {},
  showRecordingSuggestions: Boolean = true,
  onDismissRecordingSuggestions: () -> Unit = {},
  onRecordingSuggestionAction: (String?) -> Unit = {},
  recordingSuggestionsBusy: Boolean = false,
  reader: MarkdownNoteReadingState = remember(id) { MarkdownNoteReadingState() },
  scroll: ScrollState = rememberScrollState(),
) {
  val note = state.detail.takeIf { it?.id == id }
  val canEdit = note != null && note.remoteVersion != null && !state.metadataBusy && !state.deleteBusy
  val headerTopPadding = LocalFloatingHeaderTopPadding.current
  Box(modifier = modifier.fillMaxWidth().testTag("note-detail")) {
    Column(
      modifier = Modifier
        .fillMaxSize()
        .verticalScroll(scroll)
        .padding(top = headerTopPadding + 8.dp, bottom = 36.dp),
      verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
      if (state.detailLoading && note == null) BrandLoadingPanel(
        modifier = Modifier.testTag("note-detail-loading"),
      )
      if (state.detailError) OutlinedButton(
        onClick = onRetry,
        modifier = Modifier.testTag("note-detail-retry"),
      ) {
        Text(stringResource(R.string.progress_load_failed))
      }
      if (state.metadataError) Text(
        stringResource(R.string.notes_metadata_error),
        color = MaterialTheme.colorScheme.error,
        modifier = Modifier.testTag("note-metadata-error"),
      )
      if (state.deleteError) Text(
        stringResource(R.string.notes_delete_error),
        color = MaterialTheme.colorScheme.error,
        modifier = Modifier.testTag("note-delete-error"),
      )
      if (state.metadataBusy) BrandLoadingIndicator(
        modifier = Modifier.fillMaxWidth().testTag("note-metadata-busy"),
      )
      if (state.deleteBusy) BrandLoadingIndicator(
        modifier = Modifier.fillMaxWidth().testTag("note-delete-busy"),
      )
      if (note != null) {
        NoteBody(
          note = note,
          canEdit = canEdit,
          onEdit = onEdit,
          onEditAtEnd = onEditAtEnd,
          onStatusChange = onStatusChange,
          onToggleTask = onToggleTask,
          onManageTags = onManageTags,
          onOpenLink = onOpenLink,
          onRecordingTimestampClick = onRecordingTimestampClick,
          onLoadAttachment = onLoadAttachment,
          onPreviewAttachment = onPreviewAttachment,
          recordings = recordings,
          selectedRecordingId = selectedRecordingId,
          onSelectRecording = onSelectRecording,
          seekRequest = seekRequest,
          seekRequestVersion = seekRequestVersion,
          onSeekRequestHandled = onSeekRequestHandled,
          onLoadRecordingAudio = onLoadRecordingAudio,
          onAddRecordingClip = onAddRecordingClip,
          onDeleteRecording = onDeleteRecording,
          showRecordingSuggestions = showRecordingSuggestions,
          onDismissRecordingSuggestions = onDismissRecordingSuggestions,
          onRecordingSuggestionAction = onRecordingSuggestionAction,
          recordingSuggestionsBusy = recordingSuggestionsBusy,
          reader = reader,
        )
      }
    }
  }
}

@Composable
private fun NoteBody(
  note: NoteDetail,
  canEdit: Boolean,
  onEdit: (Int) -> Unit,
  onEditAtEnd: () -> Unit,
  onStatusChange: ((String) -> Unit)?,
  onToggleTask: ((Int, Boolean) -> Unit)?,
  onManageTags: (() -> Unit)?,
  onOpenLink: (String) -> Unit,
  onRecordingTimestampClick: ((RecordingTimestampRef) -> Unit)?,
  onLoadAttachment: suspend (String, String) -> ByteArray,
  onPreviewAttachment: (NoteAttachment) -> Unit,
  recordings: List<NoteRecording>,
  selectedRecordingId: String?,
  onSelectRecording: (String) -> Unit,
  seekRequest: Pair<String, Long>?,
  seekRequestVersion: Int,
  onSeekRequestHandled: () -> Unit,
  onLoadRecordingAudio: suspend (NoteRecording, File) -> Unit,
  onAddRecordingClip: (() -> Unit)?,
  onDeleteRecording: (NoteRecording) -> Unit,
  showRecordingSuggestions: Boolean,
  onDismissRecordingSuggestions: () -> Unit,
  onRecordingSuggestionAction: (String?) -> Unit,
  recordingSuggestionsBusy: Boolean,
  reader: MarkdownNoteReadingState,
) {
  val configuration = LocalConfiguration.current
  val isChinese = remember(configuration) {
    configuration.locales[0]?.language?.startsWith("zh", ignoreCase = true) == true
  }
  var showCreatedMeta by remember(note.id) { mutableStateOf(false) }
  var statusMenuOpen by remember(note.id) { mutableStateOf(false) }

  Box(
    modifier = Modifier
      .fillMaxWidth()
      .clickable(enabled = canEdit) { onEdit(0) }
      .testTag("note-detail-edit"),
  ) {
    Text(
      text = note.title.ifBlank { stringResource(R.string.notes_untitled) },
      style = MaterialTheme.typography.headlineMedium,
      fontWeight = FontWeight.Bold,
      modifier = Modifier.fillMaxWidth().testTag("note-detail-title"),
    )
  }
  Row(
    modifier = Modifier.fillMaxWidth(),
    horizontalArrangement = Arrangement.spacedBy(8.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    val updatedLabel = remember(note.updatedAt, isChinese) {
      formatNoteRelativeTimestamp(note.updatedAt, isChinese)
    }
    val createdLabel = remember(note.createdAt, isChinese) {
      formatNoteRelativeTimestamp(note.createdAt, isChinese)
    }
    val charCount = remember(note.markdown) { countNoteCharacters(note.markdown) }
    val timestampText = if (showCreatedMeta) {
      "${stringResource(R.string.notes_created_at_prefix)} $createdLabel · ${stringResource(R.string.notes_char_count, charCount)}"
    } else {
      updatedLabel
    }
    Text(
      text = timestampText,
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier
        .weight(1f)
        .clickable(
          interactionSource = remember { MutableInteractionSource() },
          indication = null,
        ) { showCreatedMeta = !showCreatedMeta }
        .testTag("note-detail-timestamp"),
    )
    Box {
      val statusInteractive = canEdit && onStatusChange != null
      Surface(
        onClick = { if (statusInteractive) statusMenuOpen = true },
        enabled = statusInteractive,
        shape = CircleShape,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        modifier = Modifier.testTag("note-status-pill"),
      ) {
        Row(
          modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
          horizontalArrangement = Arrangement.spacedBy(4.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Text(
            text = noteStatusLabel(note.status),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          if (statusInteractive) {
            ActionIcon(
              R.drawable.action_chevron_down,
              size = 11.dp,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }
      }
      XopcDropdownMenu(
        expanded = statusMenuOpen,
        onDismissRequest = { statusMenuOpen = false },
      ) {
        listOf(
          "inbox" to R.string.notes_inbox,
          "processed" to R.string.notes_processed,
          "archived" to R.string.notes_archived,
        ).forEach { (statusValue, labelRes) ->
          val selected = note.status == statusValue
          DropdownMenuItem(
            text = {
              Text(
                text = stringResource(labelRes),
                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                color = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
              )
            },
            onClick = {
              statusMenuOpen = false
              onStatusChange?.invoke(statusValue)
            },
            modifier = Modifier.testTag("note-status-option-$statusValue"),
          )
        }
      }
    }
  }
  if (note.tags.isNotEmpty() || (onManageTags != null && canEdit)) {
    Row(
      modifier = Modifier.horizontalScroll(rememberScrollState()),
      horizontalArrangement = Arrangement.spacedBy(6.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      note.tags.forEach { tag ->
        Surface(
          onClick = { onManageTags?.invoke() },
          enabled = onManageTags != null && canEdit,
          shape = CircleShape,
          color = MaterialTheme.colorScheme.primaryContainer,
        ) {
          Text(
            text = "#$tag",
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.primary,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
          )
        }
      }
      if (onManageTags != null && canEdit) {
        Surface(
          onClick = onManageTags,
          shape = CircleShape,
          color = MaterialTheme.colorScheme.surfaceContainerLow,
          modifier = Modifier.testTag("note-inline-add-tag"),
        ) {
          Text(
            text = stringResource(R.string.notes_add_tag),
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
          )
        }
      }
    }
  }
  if (recordings.isNotEmpty()) {
    NoteRecordingsSection(
      recordings = recordings,
      selectedRecordingId = selectedRecordingId,
      onSelectRecording = onSelectRecording,
      loadAudio = onLoadRecordingAudio,
      onAddClip = onAddRecordingClip,
      onDeleteRecording = onDeleteRecording,
      showSuggestions = showRecordingSuggestions,
      onDismissSuggestions = onDismissRecordingSuggestions,
      onSuggestionAction = onRecordingSuggestionAction,
      suggestionsBusy = recordingSuggestionsBusy,
      seekRequest = seekRequest,
      seekRequestVersion = seekRequestVersion,
      onSeekRequestHandled = onSeekRequestHandled,
    )
  }
  val unreferencedAttachments = remember(note.id, note.markdown, note.attachments, recordings) {
    val recordingAttachmentIds = recordings.mapNotNull { it.audioAttachmentId }.toSet()
    note.attachments.filter { attachment ->
      val target = "xopc-attachment://notes/${note.id}/${attachment.id}"
      attachment.id !in recordingAttachmentIds && !note.markdown.contains(target)
    }
  }
  if (note.markdown.isNotEmpty()) {
    MarkdownContent(
      markdown = note.markdown,
      modifier = Modifier.fillMaxWidth().testTag("note-detail-body"),
      selectable = false,
      onOpenLink = onOpenLink,
      renderImage = { destination, rawAlt ->
        NoteReadingInlineImage(
          note = note,
          destination = destination,
          rawAlt = rawAlt,
          onLoadAttachment = onLoadAttachment,
          onPreviewAttachment = onPreviewAttachment,
        )
      },
      noteReader = reader,
      onToggleTask = if (canEdit) onToggleTask else null,
      collapsibleHeadings = true,
      onBlockTap = if (canEdit) onEdit else null,
      onRecordingTimestampClick = if (recordings.isNotEmpty()) onRecordingTimestampClick else null,
    )
  } else {
    Box(
      modifier = Modifier
        .fillMaxWidth()
        .heightIn(min = 160.dp)
        .clickable(enabled = canEdit) { onEdit(0) }
        .padding(vertical = 8.dp)
        .testTag("note-detail-body"),
    ) {
      Text(
        text = stringResource(R.string.notes_empty_body),
        style = MaterialTheme.typography.bodyLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
  }
  if (unreferencedAttachments.isNotEmpty()) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .horizontalScroll(rememberScrollState())
        .testTag("note-attachments"),
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      unreferencedAttachments.forEach { attachment ->
        Surface(
          onClick = { onPreviewAttachment(attachment) },
          shape = themedCorners(12),
          color = MaterialTheme.colorScheme.surfaceContainerLow,
          modifier = Modifier.testTag("note-attachment-${attachment.id}"),
        ) {
          Row(
            Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            ActionIcon(
              if (attachment.type == "audio") R.drawable.action_microphone else R.drawable.action_link,
              size = 15.dp,
              color = MaterialTheme.colorScheme.primary,
            )
            Text(
              attachment.fileName,
              style = MaterialTheme.typography.labelLarge,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }
      }
    }
  }
  if (canEdit) {
    Box(
      modifier = Modifier
        .fillMaxWidth()
        .heightIn(min = 260.dp)
        .clickable(
          interactionSource = remember { MutableInteractionSource() },
          indication = null,
          onClick = onEditAtEnd,
        )
        .testTag("note-reading-trailing-tap"),
    )
  }
}

@Composable
private fun NoteReadingInlineImage(
  note: NoteDetail,
  destination: String,
  rawAlt: String,
  onLoadAttachment: suspend (String, String) -> ByteArray,
  onPreviewAttachment: (NoteAttachment) -> Unit,
) {
  val compact = rawAlt.endsWith("|thumb")
  val alt = if (compact) rawAlt.dropLast(6) else rawAlt
  val attachmentId = remember(destination) { noteAttachmentIdFromUri(destination) }
  val attachment = remember(note.attachments, attachmentId) {
    note.attachments.firstOrNull { it.id == attachmentId }
  }
  val decoded by produceState<android.graphics.Bitmap?>(null, note.id, attachmentId) {
    if (attachmentId.isNotBlank()) {
      value = runCatching {
        val bytes = onLoadAttachment(note.id, attachmentId)
        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
          decodeChatThumbnail(bytes, 1200)
        }
      }.getOrNull()
    }
  }
  val widthModifier = if (compact) Modifier.width(168.dp) else Modifier.fillMaxWidth()
  Box(
    modifier = widthModifier
      .clip(themedCorners(14))
      .background(MaterialTheme.colorScheme.surfaceContainerLow)
      .clickable(enabled = attachment != null) { attachment?.let(onPreviewAttachment) },
  ) {
    val bitmap = decoded
    if (bitmap != null) {
      Image(
        bitmap = bitmap.asImageBitmap(),
        contentDescription = alt,
        contentScale = ContentScale.Crop,
        modifier = Modifier
          .fillMaxWidth()
          .heightIn(min = 100.dp, max = if (compact) 140.dp else 280.dp),
      )
    } else {
      Row(
        modifier = Modifier.fillMaxWidth().padding(14.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        ActionIcon(R.drawable.action_photo, size = 18.dp, color = MaterialTheme.colorScheme.primary)
        Text(
          text = alt.ifBlank { attachment?.fileName ?: "image" },
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
  }
}

@Composable
private fun NoteReadingDialog(reader: MarkdownNoteReadingState, onDismiss: () -> Unit) {
  var query by rememberSaveable { mutableStateOf("") }
  val entries = remember(reader.entries, query) {
    val search = query.trim()
    reader.entries.mapNotNull { entry ->
      if (search.isEmpty()) return@mapNotNull entry.takeIf { it.headingLevel > 0 }
      val index = entry.text.indexOf(search, ignoreCase = true)
      if (index == -1) return@mapNotNull null
      val start = (index - 48).coerceAtLeast(0)
      val end = (index + search.length + 72).coerceAtMost(entry.text.length)
      entry.copy(text = (if (start == 0) "" else "…") + entry.text.substring(start, end), headingLevel = 0)
    }
  }
  AlertDialog(onDismissRequest = onDismiss,
    title = { Text(stringResource(if (query.isBlank()) R.string.notes_outline else R.string.notes_find_results)) },
    text = {
      Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(query, { query = it }, singleLine = true,
          label = { Text(stringResource(R.string.notes_search_body)) },
          modifier = Modifier.fillMaxWidth().testTag("note-find-query"))
        if (entries.isEmpty()) {
          Text(stringResource(if (query.isBlank()) R.string.notes_no_headings else R.string.notes_no_matches))
        } else {
          LazyColumn(Modifier.heightIn(max = 320.dp)) {
            items(entries, key = { it.id }) { entry ->
              TextButton(onClick = { reader.jumpTo(entry.id); onDismiss() },
                modifier = Modifier.fillMaxWidth().testTag("note-find-result")
                  .padding(start = ((entry.headingLevel - 1).coerceAtLeast(0) * 8).dp)) {
                Text(entry.text, Modifier.fillMaxWidth(), maxLines = 3, overflow = TextOverflow.Ellipsis)
              }
            }
          }
        }
      }
    },
    confirmButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.progress_cancel)) } })
}

@Composable
internal fun noteStatusLabel(status: String): String = stringResource(when (status) {
  "inbox" -> R.string.notes_inbox
  "processed" -> R.string.notes_processed
  "archived" -> R.string.notes_archived
  else -> R.string.notes_all
})
