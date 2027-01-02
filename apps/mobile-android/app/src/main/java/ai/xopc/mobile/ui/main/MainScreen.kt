package ai.xopc.mobile.ui.main

import org.json.JSONObject

import ai.xopc.mobile.gateway.LastChatTab
import ai.xopc.mobile.gateway.ReplaceableMobileTab
import ai.xopc.mobile.gateway.ChatAttachmentStore
import ai.xopc.mobile.gateway.ConversationHistoryScope
import ai.xopc.mobile.gateway.ChatScheduleMutationInput
import ai.xopc.mobile.gateway.ChatScheduleState
import ai.xopc.mobile.gateway.ChatScheduleTriggerResult
import ai.xopc.mobile.gateway.ClarificationCommand
import ai.xopc.mobile.gateway.SecretSubmission

import ai.xopc.mobile.gateway.CloudRuntimeStatus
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
import android.provider.Settings
import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.CapabilityPage
import ai.xopc.mobile.gateway.ConversationSummary
import ai.xopc.mobile.gateway.ConversationMedia
import ai.xopc.mobile.gateway.GeneratedMediaAccess
import ai.xopc.mobile.playback.MusicPlayback
import ai.xopc.mobile.playback.MusicTrack
import ai.xopc.mobile.ui.compliance.ChatComplianceNotice
import ai.xopc.mobile.gateway.ConversationTarget
import ai.xopc.mobile.gateway.CameraCaptureStore
import ai.xopc.mobile.gateway.CameraTakePictureContract
import ai.xopc.mobile.gateway.ChatAttachment
import ai.xopc.mobile.gateway.NoteMetadataPatch
import ai.xopc.mobile.gateway.VoiceCallConnection
import ai.xopc.mobile.gateway.ManagedFile
import ai.xopc.mobile.gateway.ManagedFileSpace
import ai.xopc.mobile.gateway.MemoryRepository
import ai.xopc.mobile.gateway.PairingProtocol
import ai.xopc.mobile.gateway.PairingQrScanner
import androidx.activity.compose.BackHandler
import androidx.activity.compose.PredictiveBackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewmodel.compose.LocalViewModelStoreOwner
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imeAnimationTarget
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.semantics.selected
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ensureActive

internal enum class HomeTab { Assistant, Conversations, Tasks, Projects, Automations, Notes, Library, Capabilities, Me }

internal fun notesUiStateForGateway(notes: NotesUiState, gatewayId: String?): NotesUiState =
  notes.takeIf { it.gatewayId == gatewayId } ?: NotesUiState(gatewayId = gatewayId)

internal data class MainRenderTarget(
  val stateKey: String,
  val tab: MobileTab,
  val route: MobileRoute?,
  val depth: Int = 0,
)

internal fun HomeTab.toNavSnapshot(): MobileNavSnapshot = when (this) {
  HomeTab.Assistant -> MobileNavSnapshot(selectedTab = MobileTab.Ada)
  HomeTab.Conversations -> MobileNavSnapshot(selectedTab = MobileTab.Conversations)
  HomeTab.Tasks -> MobileNavSnapshot(
    selectedTab = MobileTab.More,
    stacks = MobileNavSnapshot.defaultStacks() + (MobileTab.More to listOf(MobileRoute.TasksBrowse)),
  )
  HomeTab.Projects -> MobileNavSnapshot(
    selectedTab = MobileTab.More,
    stacks = MobileNavSnapshot.defaultStacks() + (MobileTab.More to listOf(MobileRoute.ProjectsBrowse)),
  )
  HomeTab.Automations -> MobileNavSnapshot(selectedTab = MobileTab.Automations)
  HomeTab.Notes -> MobileNavSnapshot(selectedTab = MobileTab.Notes)
  HomeTab.Library -> MobileNavSnapshot(selectedTab = MobileTab.Library)
  HomeTab.Capabilities -> MobileNavSnapshot(
    selectedTab = MobileTab.Ada,
    stacks = MobileNavSnapshot.defaultStacks() + (MobileTab.Ada to listOf(MobileRoute.Capabilities())),
  )
  HomeTab.Me -> MobileNavSnapshot(
    selectedTab = MobileTab.Ada,
    stacks = MobileNavSnapshot.defaultStacks() + (MobileTab.Ada to listOf(MobileRoute.Settings())),
  )
}


// Group callbacks to keep Compose-generated calls below the DEX invoke register limit.
internal class NoteEditorActions(
  val onNewNote: () -> Unit = {},
  val onNoteDraftChange: (String, String) -> Unit = { _, _ -> },
  val onSaveNoteDraft: () -> Unit = {},
  val onDiscardEmptyNoteDraft: () -> Unit = {},
  val onCreatedNoteHandled: (String) -> Unit = {},
  val onOpenNoteDraft: (String) -> Unit = {},
  val onEditNote: () -> Unit = {},
  val onResolveNoteConflict: (Boolean) -> Unit = {},
  val onNoteMetadataChange: (NoteMetadataPatch) -> Unit = {},
  val onLoadNoteHistory: () -> Unit = {},
  val onLoadNoteSnapshot: (Long) -> Unit = {},
  val onRestoreNoteSnapshot: () -> Unit = {},
  val onNoteRestorationHandled: (String) -> Unit = {},
  val onDeleteNote: () -> Unit = {},
  val onNoteDeletionHandled: (String) -> Unit = {},
  val onShareNote: () -> Unit = {},
  val onDismissNoteShare: () -> Unit = {},
  val onAppendNoteTimestamp: (String, String) -> Unit = { _, _ -> },
  val onUpdateNoteItemMetadata: (String, NoteMetadataPatch) -> Unit = { _, _ -> },
  val onDeleteNoteItem: (String) -> Unit = {},
  val onContinueNoteChat: suspend (String, String?) -> String = { _, _ -> throw IllegalStateException("CHAT_UNAVAILABLE") },
  val onAttachNoteFile: suspend (Uri) -> Unit = { throw IllegalStateException("MEDIA_UNAVAILABLE") },
  val onAttachNoteVoice: suspend (ByteArray, Int) -> Unit = { _, _ ->
    throw IllegalStateException("MEDIA_UNAVAILABLE")
  }
,
  val onLoadNoteAttachment: suspend (String, String) -> ByteArray = { _, _ -> byteArrayOf() },
  val onToggleNoteTask: (Int, Boolean) -> Unit = { _, _ -> },
  val onNoteInsertBlockChange: (Int) -> Unit = {},
)

@Composable
internal fun MainScreen(
  modifier: Modifier = Modifier,
  connection: ConnectionUiState = ConnectionUiState(),
  gatewaySession: ai.xopc.mobile.gateway.GatewaySession? = null,
  browserPreviewAccess: ai.xopc.mobile.gateway.BrowserPreviewAccess? = null,
  mobilePush: ai.xopc.mobile.gateway.MobilePushClient? = null,
  onPair: (String) -> Unit = {},
  onCancelPairing: () -> Unit = {},
  onConversationSearchChange: (String) -> Unit = {},
  onConversationScope: (ConversationHistoryScope?) -> Unit = {},
  onRefreshConversations: () -> Unit = {},
  onRefreshRecentConversations: () -> Unit = {},
  sidebarDisplayActions: SidebarDisplayActions = SidebarDisplayActions(),
  onRefreshAssistantUnread: suspend (String, String?, String?) -> Unit = { _, _, _ -> },
  onUpdateUnreadViewingContext: (String?, String?, String?, String?) -> Unit = { _, _, _, _ -> },
  onMarkConversationRead: (String, String?, Long?) -> Unit = { _, _, _ -> },
  onMarkAllConversationsRead: () -> Unit = {},
  onClearConversationsUnread: (((Boolean) -> Unit)) -> Unit = { cb -> onMarkAllConversationsRead(); cb(true) },
  onClearAssistantUnread: (((Boolean) -> Unit)) -> Unit = { cb -> cb(true) },
  onLoadMoreRecentConversations: () -> Unit = {},
  onLoadCapabilities: suspend (String) -> CapabilityPage = { CapabilityPage(emptyList()) },
  agentStoreActions: AgentStoreActions = AgentStoreActions(),
  onCapabilitySetupChat: (String, Boolean) -> Unit = { _, _ -> },
  onCapabilityPanel: suspend (String, String, JSONObject?) -> JSONObject = { _, _, _ -> JSONObject() },
  onSetDeviceCapability: suspend (String, Boolean, String) -> Unit = { _, _, _ -> },
  onLoadCapabilityDevices: suspend () -> ai.xopc.mobile.gateway.DeviceConnections = { ai.xopc.mobile.gateway.DeviceConnections(null, emptyList()) },
  onUseConnectedComputer: suspend (String) -> Unit = {},
  onShareDeviceConnectionFile: suspend (Uri) -> Unit = {},
  companionRequest: CompanionRequest? = null,
  onCreateAgentConversation: (String) -> Unit = {},
  onLoadMoreConversations: () -> Unit = {},
  onLoadOlderHistory: () -> Unit = {},
  onSelectConversation: (String) -> Unit = {},
  onRestoreConversation: (String) -> Unit = onSelectConversation,
  onSelectProjectConversation: (String, String) -> Unit = { id, _ -> onRestoreConversation(id) },
  onRetryConversation: (String) -> Unit = onSelectConversation,
  onRetryChatNetwork: () -> Unit = {},
  onSelectTaskChildConversation: (String, String) -> Unit = { _, _ -> },
  onCreateConversation: () -> Unit = {},
  onCreateOrdinaryDraft: suspend () -> String = { error("UNAVAILABLE") },
  onCreateInChatDraft: (suspend () -> String)? = null,
  onSearchExternalConversations: suspend (String) -> List<ConversationSummary> = { emptyList() },
  onAppendExternalFiles: suspend (ai.xopc.mobile.gateway.ExternalFileBatch, String?) -> Unit = { _, _ -> },
  onCreateProjectConversation: suspend (String) -> String = { error("UNAVAILABLE") },
  onDiscardDraft: (String) -> Unit = {},
  onBeginRename: (String) -> Unit = {},
  onRenameDraftChange: (String) -> Unit = {},
  onSaveRename: () -> Unit = {},
  onCancelRename: () -> Unit = {},
  onTogglePin: (String) -> Unit = {},
  onToggleArchive: (String) -> Unit = {},
  onBatchConversations: (List<String>, String) -> Unit = { _, _ -> },
  onBeginConversationShare: (String) -> Unit = {},
  onConfirmConversationShare: (Long, List<String>) -> Unit = { _, _ -> },
  onDismissConversationShare: () -> Unit = {},
  onRevokeConversationShare: () -> Unit = {},
  onScheduleDelete: (String) -> Unit = {},
  onUndoDelete: () -> Unit = {},
  onDismissComposerErrors: (String?, String?) -> Unit = { _, _ -> },
  onChatNavigationHandled: (String) -> Unit = {},
  onDraftChange: (String) -> Unit = {},
  onObserveSuggestion: (String?) -> Unit = {},
  onSendSuggestion: (String) -> Boolean = { false },
  onLoadComposerPalette: suspend (String) -> List<ComposerPaletteItem> = { emptyList() },
  onAddDraftAttachments: (String, String, List<Uri>) -> Unit = { _, _, _ -> },
  onAddCapturedDraftAttachment: (String, String, Uri) -> Unit = { _, _, _ -> },
  onRemoveDraftAttachment: (String) -> Unit = {},
  onPreviewDraftImage: suspend (String, ChatAttachment) -> Bitmap? = { _, _ -> null },
  onPreviewDraftFile: suspend (String, ChatAttachment) -> ByteArray? = { _, _ -> null },
  onRemoveDraftRef: (String, String) -> Unit = { _, _ -> },
  onLoadReferences: (String, String) -> Unit = { _, _ -> },
  onAddDraftRef: (ReferencePickerItem) -> Boolean = { false },
  onSetDraftReplyTo: (ai.xopc.mobile.gateway.MessageReplyTo?) -> Unit = {},
  onSendMessage: (String) -> Unit = {},
  onRetryPendingInput: () -> Unit = {},
  onRetryQueuedInput: (String) -> Unit = { onRetryPendingInput() },
  onStopRun: () -> Unit = {},
  onReloadModels: () -> Unit = {},
  onSelectModel: (String) -> Unit = {},
  onSelectThinking: (String) -> Unit = {},
  onSelectServiceTier: (String) -> Unit = {},
  approvalPolicyActions: ApprovalPolicyActions = ApprovalPolicyActions(),
  onReloadAgents: () -> Unit = {},
  onSwitchAgent: (String, Boolean) -> Unit = { _, _ -> },
  onSwitchAgentInProject: (String, String, Boolean) -> Unit = { _, _, _ -> },
  onHandoffAgent: (String) -> Unit = {},
  onClearHandoffError: () -> Unit = {},
  onReloadContext: () -> Unit = {},
  onLoadContextPanel: (String, String, String) -> Unit = { _, _, _ -> },
  onSetContextDirectory: () -> Unit = {},
  onAddContextFile: (ManagedFile) -> Unit = {},
  onCreateContextConversation: (String?, String?) -> Unit = { _, _ -> },
  onRefreshClarification: () -> Unit = {},
  onRespondToClarification: (ClarificationCommand) -> Unit = {},
  onRefreshChatSchedule: (String?) -> Unit = {},
  onCreateChatSchedule: suspend (String, ChatScheduleMutationInput) -> ChatScheduleState = { _, _ -> error("UNAVAILABLE") },
  onUpdateChatSchedule: suspend (String, String, ChatScheduleMutationInput) -> ChatScheduleState = { _, _, _ -> error("UNAVAILABLE") },
  onDeleteChatSchedule: suspend (String, String) -> ChatScheduleState = { _, _ -> error("UNAVAILABLE") },
  onActivateChatScheduleDraft: suspend (String, String) -> ChatScheduleState = { _, _ -> error("UNAVAILABLE") },
  onCancelChatScheduleDraft: suspend (String, String) -> ChatScheduleState = { _, _ -> error("UNAVAILABLE") },
  onTriggerChatScheduleNow: suspend (String, String) -> ChatScheduleTriggerResult = { _, _ -> error("UNAVAILABLE") },
  onRefreshConnectionWait: () -> Unit = {},
  onConnectionWaitAction: suspend (ai.xopc.mobile.gateway.ConnectionWaitSnapshot, String, String?, String?) -> String? = { _, _, _, _ -> null },
  onLoadAutomations: () -> Unit = {},
  onOpenAutomationConversation: (String?, String?, String?) -> Unit = { _, _, _ -> },
  onCloseAutomationConversation: () -> Unit = {},
  onLoadAutomationRunEvents: (String) -> Unit = {},
  onRefreshAutomationDetail: (Boolean) -> Unit = {},
  onSendAutomationRepairPrompt: ((String) -> Boolean)? = null,
  onAutomationAction: (String, String) -> Unit = { _, _ -> },
  assistantOverviewAccess: ai.xopc.mobile.gateway.AssistantOverviewAccess? = null,
  onRequestAutomationConfiguration: suspend (String?) -> String = { _ -> error("UNAVAILABLE") },
  onShowAutomationConfiguration: (String, String) -> Unit = { _, _ -> },
  onUpdateAutomation: (String, String, String, String, String) -> Unit = { _, _, _, _, _ -> },
  onDeleteAutomation: (String, String) -> Unit = { _, _ -> },
  onAutomationRunAction: (String, String) -> Unit = { _, _ -> },
  onRefreshProgressTasks: () -> Unit = {},
  onLoadMoreProgressTasks: () -> Unit = {},
  onOpenProgressTask: (String) -> Unit = {},
  onProgressTaskCommand: (String) -> Unit = {},
  onResumeProgressTask: (String) -> Unit = {},
  onStartProgressTask: (String) -> Unit = {},
  onCreateTaskWithChat: () -> Unit = {},
  onLoadProgressProjects: () -> Unit = {},
  onOpenProgressProject: (String) -> Unit = {},
  onWriteProgressProject: suspend (ai.xopc.mobile.gateway.ProjectMutation) -> ai.xopc.mobile.gateway.ProgressProject = { error("UNAVAILABLE") },
  onCreateProjectNote: (String) -> Unit = {},
  onCreateProgressTask: (ProgressTaskEdit) -> Unit = {},
  onResolveTaskConversation: suspend (String) -> String = { error("UNAVAILABLE") },
  onRestoreTaskConversation: (String, String) -> Unit = { _, _ -> },
  onSaveProgressTask: (String, Int, ProgressTaskEdit) -> Unit = { _, _, _ -> },
  onProgressTaskSearchChange: (String) -> Unit = {},
  onSubmitProgressTaskSearch: () -> Unit = {},
  onSaveMessageAsNote: (String) -> Unit = {},
  onReuseMessage: (String) -> Boolean = { false },
  onRegenerateMessage: (String) -> Boolean = { false },
  generatedMediaAccess: GeneratedMediaAccess? = null,
  modelSettingsAccess: ai.xopc.mobile.gateway.ModelSettingsAccess? = null,
  spaceLibraryAccess: ai.xopc.mobile.gateway.SpaceLibraryAccess? = null,
  spacesAccess: ai.xopc.mobile.gateway.SpacesAccess? = null,
  cacheManager: ai.xopc.mobile.gateway.MobileCacheManager? = null,
  onUseLibraryFile: suspend (String, ai.xopc.mobile.gateway.LibraryVersion, ai.xopc.mobile.gateway.LibraryOrigin?) -> Unit =
    { _, _, _ -> error("LIBRARY_UNAVAILABLE") },
  onLoadMessageMedia: suspend (String, ConversationMedia) -> ByteArray = { _, _ ->
    throw IllegalStateException("MEDIA_UNAVAILABLE")
  },
  messageMediaStreaming: MessageMediaStreaming? = null,
  onSpeechChunk: suspend (String, String) -> ByteArray = { _, _ ->
    throw IllegalStateException("SPEECH_UNAVAILABLE")
  },
  onTranscribeAudio: suspend (ByteArray, String) -> String = { _, _ ->
    throw IllegalStateException("TRANSCRIPTION_UNAVAILABLE")
  },
  onCreateVoiceCall: suspend (String) -> VoiceCallConnection = { _ ->
    throw IllegalStateException("VOICE_UNAVAILABLE")
  },
  onCancelVoiceCall: suspend (VoiceCallConnection) -> Unit = {},
  onVoiceClarification: suspend (String, Int, String, String) -> Unit = { _, _, _, _ -> },
  onSendVoiceRecording: suspend (ByteArray, Int) -> Unit = { _, _ ->
    throw IllegalStateException("VOICE_UNAVAILABLE")
  },
  onMessageNoteFeedbackHandled: (MessageNoteFeedback) -> Unit = {},
  onLoadNotes: (String, String) -> Unit = { _, _ -> },
  onNoteFileSpaces: suspend () -> List<ManagedFileSpace> = { emptyList() },
  onNoteFiles: suspend (String?, String, String) -> List<ManagedFile> = { _, _, _ -> emptyList() },
  onNoteFileContent: suspend (String) -> ByteArray = { byteArrayOf() },
  onUploadSpaceFile: (suspend (String, String, String, Uri, String?) -> ManagedFile)? = null,
  noteRecordings: ai.xopc.mobile.gateway.NoteRecordingsGateway? = null,
  onLoadMoreNotes: () -> Unit = {},
  onOpenNote: (String) -> Unit = {},
  noteActions: NoteEditorActions = NoteEditorActions(),
  onLoadShares: () -> Unit = {},
  onCloseShares: () -> Unit = {},
  onRevokeShare: (String) -> Unit = {},
  onExtendShare: (String, Int) -> Unit = { _, _ -> },
  memoryRepository: MemoryRepository? = null,
  onLoadAssistant: () -> Unit = {},
  onOpenAssistant: () -> Unit = {},
  onLoadAssistantVoiceSettings: () -> Unit = {},
  onUpdateAssistantProfile: (String, String, String?, String?) -> Unit = { _, _, _, _ -> },
  onUpdateAssistantMessageReactions: ((Boolean) -> Unit)? = null,
  onLoadAssistantApprovalPolicy: LoadAssistantApprovalPolicy? = null,
  onSaveAssistantApprovalPolicy: SaveAssistantApprovalPolicy? = null,
  onResetAssistantConversation: (suspend () -> Boolean)? = null,
  onLoadAssistantModel: LoadAssistantModel? = null,
  onSaveAssistantModel: SaveAssistantModel? = null,
  onLoadProactivity: suspend () -> ai.xopc.mobile.gateway.ProactivitySettings = { error("UNAVAILABLE") },
  onSaveProactivity: suspend (ai.xopc.mobile.gateway.ProactivitySettings) -> ai.xopc.mobile.gateway.ProactivitySettings = { error("UNAVAILABLE") },
  onUploadAssistantAvatar: suspend (ByteArray) -> Unit = {},
  onOpenGatewayProfiles: () -> Unit = {},
  onProbeGateway: (String) -> Unit = {},
  onActivateGateway: (String) -> Unit = {},
  onSelectGatewayRoute: (String, String) -> Unit = { _, _ -> },
  onRenameGateway: (String, String) -> Unit = { _, _ -> },
  onRemoveGateway: (String) -> Unit = {},
  appearanceMode: String = "system",
  onAppearanceModeChange: (String) -> Unit = {},
  colorScheme: String = "default",
  onColorSchemeChange: (String) -> Unit = {},
  language: String = "system",
  onLanguageChange: (String) -> Unit = {},
  onRespondToSecretRequest: (suspend (String, SecretSubmission) -> Boolean)? = null,
  onClearSecretRequestError: (() -> Unit)? = null,
  appUpdateState: ai.xopc.mobile.gateway.AppUpdateUiState = ai.xopc.mobile.gateway.AppUpdateUiState(),
  appUpdateActions: AppUpdateActions = AppUpdateActions(),
) {
  val context = LocalContext.current
  LaunchedEffect(connection.profile?.gatewayId, gatewaySession) {
    val activeGatewayId = connection.profile?.gatewayId
    if (activeGatewayId != null && gatewaySession != null) {
      ai.xopc.mobile.gateway.ComplianceStore.refresh(context, gatewaySession, activeGatewayId)
    }
  }
  val gatewayVm: GatewayViewModel? =
    if (mobilePush != null && LocalViewModelStoreOwner.current != null) viewModel() else null
  val resolvedRespondToSecretRequest: suspend (String, SecretSubmission) -> Boolean =
    onRespondToSecretRequest ?: { requestId, submission ->
      gatewayVm?.respondToSecretRequest(requestId, submission) ?: false
    }
  val resolvedClearSecretRequestError: () -> Unit =
    onClearSecretRequestError ?: { gatewayVm?.clearSecretRequestError() }
  val copyLabel = stringResource(R.string.assistant_copy)
  val activity = context as? Activity
  val latestPair by rememberUpdatedState(onPair)
  var pairingScannerOpen by remember { mutableStateOf(false) }
  var pairingPermissionRequesting by remember { mutableStateOf(false) }
  var pairingPermissionRationale by remember { mutableStateOf(false) }
  var pairingPermissionPermanentlyDenied by remember { mutableStateOf(false) }
  var pairingScanError by remember { mutableStateOf(false) }
  val handlePairingInvitation: (String) -> Unit = { invitation ->
    val normalizedInvitation = invitation.trim()
    if (PairingProtocol.isCloudDownloadUrl(normalizedInvitation)) {
      pairingScanError = false
      latestPair(normalizedInvitation)
    } else {
      try {
        PairingProtocol.readInvitation(normalizedInvitation)
        pairingScanError = false
        latestPair(normalizedInvitation)
      } catch (_: IllegalArgumentException) {
        pairingScanError = true
      }
    }
  }
  val decodePairingImageUri: suspend (Context, Uri) -> String? = { ctx, uri ->
    withContext(Dispatchers.IO) {
      PairingQrScanner.decode(ctx, uri) { candidate ->
        runCatching { PairingProtocol.readInvitation(candidate.trim()) }.isSuccess
      }
    }
  }
  val pairingCameraPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
    pairingPermissionRequesting = false
    if (granted) pairingScannerOpen = true
    else if (activity != null && ActivityCompat.shouldShowRequestPermissionRationale(activity,
        Manifest.permission.CAMERA)) pairingPermissionRationale = true
    else pairingPermissionPermanentlyDenied = true
  }
  val scanPairingCode: () -> Unit = {
    if (!pairingScannerOpen && !pairingPermissionRequesting && !connection.pairing && !connection.restoring) {
      pairingScanError = false
      pairingPermissionPermanentlyDenied = false
      when {
        ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED ->
          pairingScannerOpen = true
        activity != null && ActivityCompat.shouldShowRequestPermissionRationale(activity,
          Manifest.permission.CAMERA) -> pairingPermissionRationale = true
        else -> {
          pairingPermissionRequesting = true
          pairingCameraPermission.launch(Manifest.permission.CAMERA)
        }
      }
    }
  }
  val pickDraftAttachment = rememberDraftAttachmentPicker(connection, onAddDraftAttachments, onAddCapturedDraftAttachment)
  val navState = rememberMobileTabNavState()
  ExternalIntakeHost(connection, onSearchExternalConversations, onAppendExternalFiles) {
    val targetId = connection.selectedConversationId
    val assistantId = connection.me.agent?.conversationId
    if (targetId != null && targetId != assistantId) {
      navState.openOrdinaryChat(conversationId = targetId)
    } else {
      navState.openPushTarget(PushNavTarget.AdaHome)
    }
  }
  var wasUnpaired by remember { mutableStateOf(connection.profile == null) }
  LaunchedEffect(connection.profile?.gatewayId) {
    if (connection.profile == null) wasUnpaired = true
    else if (wasUnpaired) {
      if (navState.topRoute !is MobileRoute.Settings) {
        val cid = connection.selectedConversationId
        val assistantId = connection.me.agent?.conversationId
        val restored = connection.rememberedLastConversation
        val initialTab = if (connection.startupChatTab == LastChatTab.Ada) MobileTab.Ada else MobileTab.Conversations
        if (initialTab == MobileTab.Ada) {
          navState.resetForGatewaySwitch(
            initialConversationId = restored?.id,
            initialAgentId = restored?.agentId ?: connection.defaultAgentId,
            initialTab = MobileTab.Ada,
            initialTitle = restored?.title,
          )
        } else if (cid != null && cid != assistantId &&
          (connection.localChatDraft || restored?.id == cid)) {
          navState.resetForGatewaySwitch(
            initialConversationId = cid,
            initialAgentId = connection.selectedAgentId.ifBlank { connection.defaultAgentId },
            initialTab = MobileTab.Conversations,
            initialTitle = restored?.takeIf { it.id == cid }?.title,
          )
        } else {
          navState.resetForGatewaySwitch()
        }
      }
      wasUnpaired = false
    }
  }
  LaunchedEffect(connection.chatNavigationId, connection.selectedConversationId) {
    val id = connection.chatNavigationId
    if (id != null && id == connection.selectedConversationId) {
      navState.applyChatNavigation(
        conversationId = id,
        assistantConversationId = connection.me.agent?.conversationId,
        taskId = connection.taskConversationTaskId,
        projectChatOriginId = connection.projectChatOriginId,
        agentId = connection.selectedAgentId.ifBlank { connection.defaultAgentId },
        title = connection.conversationSummary(id)?.title,
      )
      navState.composerFocusConversationId = id.takeIf { connection.chatNavigationFocusComposer }
      onChatNavigationHandled(id)
    }
  }
  LaunchedEffect(connection.messageNoteFeedback) {
    val feedback = connection.messageNoteFeedback ?: return@LaunchedEffect
    xopcShowToast(context, if (feedback.saved) R.string.assistant_saved_note
      else R.string.assistant_save_note_error)
    onMessageNoteFeedbackHandled(feedback)
  }
  val browserInteractionActions = remember(gatewayVm) {
    gatewayVm?.let { vm ->
      object : BrowserInteractionActions {
        override suspend fun peekInputForm(formId: String) = vm.peekBrowserInputForm(formId)
        override suspend fun startInputForm(formId: String) = vm.startBrowserInputForm(formId)
        override suspend fun stageInputFormPage(
          formId: String,
          pageId: String,
          values: Map<String, String>,
          saveToVault: Boolean,
        ) = vm.stageBrowserInputFormPage(formId, pageId, values, saveToVault)
        override suspend fun submitInputForm(
          formId: String,
          payload: ai.xopc.mobile.gateway.BrowserInputSubmitPayload,
          idempotencyKey: String,
        ) = vm.submitBrowserInputForm(formId, payload, idempotencyKey)
        override suspend fun openTakeover(
          assistanceId: String,
          conversationId: String,
          autoAcquireControl: Boolean,
        ) = vm.openBrowserTakeover(assistanceId, conversationId, autoAcquireControl = autoAcquireControl)
        override suspend fun dismissTakeover(
          assistanceId: String,
          conversationId: String,
          clientId: String?,
        ) = vm.dismissBrowserTakeover(assistanceId, conversationId, clientId)
        override suspend fun completeTakeover(
          assistanceId: String,
          conversationId: String,
          clientId: String?,
        ) = vm.completeBrowserTakeover(assistanceId, conversationId, clientId)
        override fun refreshInteractions() {
          vm.refreshBrowserInteractions()
        }
      }
    }
  }
  androidx.compose.runtime.CompositionLocalProvider(
    LocalBrowserInteractionActions provides browserInteractionActions,
  ) {
  BrowserPreviewHost(browserPreviewAccess, connection) {
  androidx.compose.runtime.CompositionLocalProvider(
    LocalSideChatController provides gatewayVm?.sideChats,
    LocalChatStartersController provides gatewayVm?.chatStarters,
    LocalAutomationIdeasController provides gatewayVm?.automationIdeas,
  ) {
  MainContent(navState = navState, mobilePush = mobilePush, connection = connection,
    onPair = onPair, onCancelPairing = onCancelPairing, onScanPairing = scanPairingCode,
    pairingScanning = pairingScannerOpen || pairingPermissionRequesting,
    pairingScanError = pairingScanError, onConversationSearchChange = onConversationSearchChange,
    onConversationScope = onConversationScope,
    onRefreshConversations = onRefreshConversations,
    onRefreshRecentConversations = onRefreshRecentConversations,
    sidebarDisplayActions = sidebarDisplayActions,
    onRefreshAssistantUnread = onRefreshAssistantUnread,
    onUpdateUnreadViewingContext = onUpdateUnreadViewingContext,
    onMarkConversationRead = onMarkConversationRead,
    onMarkAllConversationsRead = onMarkAllConversationsRead,
    onClearConversationsUnread = onClearConversationsUnread,
    onClearAssistantUnread = onClearAssistantUnread,
    onLoadMoreRecentConversations = onLoadMoreRecentConversations,
    onLoadCapabilities = onLoadCapabilities, onCapabilityPanel = onCapabilityPanel,
    agentStoreActions = agentStoreActions,
    onCapabilitySetupChat = onCapabilitySetupChat,
    onLoadCapabilityDevices = onLoadCapabilityDevices, onSetDeviceCapability = onSetDeviceCapability, onUseConnectedComputer = onUseConnectedComputer,
    onShareDeviceConnectionFile = onShareDeviceConnectionFile,
    companionRequest = companionRequest,
    onCreateAgentConversation = onCreateAgentConversation,
    onLoadMoreConversations = onLoadMoreConversations, onLoadOlderHistory = onLoadOlderHistory,
    onSelectConversation = onSelectConversation,
    onRestoreConversation = onRestoreConversation,
    onSelectProjectConversation = onSelectProjectConversation,
    onRetryConversation = onRetryConversation,
    onRetryChatNetwork = onRetryChatNetwork,
    onSelectTaskChildConversation = onSelectTaskChildConversation,
    onCreateConversation = onCreateConversation,
    onCreateOrdinaryDraft = onCreateOrdinaryDraft,
    onCreateInChatDraft = onCreateInChatDraft,
    onCreateProjectConversation = onCreateProjectConversation,
    onDiscardDraft = onDiscardDraft,
    onBeginRename = onBeginRename, onRenameDraftChange = onRenameDraftChange,
    onSaveRename = onSaveRename, onCancelRename = onCancelRename,
    onTogglePin = onTogglePin,
    onToggleArchive = onToggleArchive,
    onBatchConversations = onBatchConversations,
    onBeginConversationShare = onBeginConversationShare,
    onConfirmConversationShare = onConfirmConversationShare,
    onDismissConversationShare = onDismissConversationShare,
    onRevokeConversationShare = onRevokeConversationShare,
    onScheduleDelete = onScheduleDelete, onUndoDelete = onUndoDelete,
    onDismissComposerErrors = onDismissComposerErrors,
    onDraftChange = onDraftChange, onObserveSuggestion = onObserveSuggestion,
    onSendSuggestion = onSendSuggestion, onLoadComposerPalette = onLoadComposerPalette, onRemoveDraftRef = onRemoveDraftRef,
    onPickDraftAttachment = pickDraftAttachment,
    onRemoveDraftAttachment = onRemoveDraftAttachment,
    onPreviewDraftImage = onPreviewDraftImage,
    onPreviewDraftFile = onPreviewDraftFile,
    onLoadReferences = onLoadReferences, onAddDraftRef = onAddDraftRef,
    onSetDraftReplyTo = onSetDraftReplyTo,
    onSendMessage = onSendMessage,
    onRetryPendingInput = onRetryPendingInput,
    onRetryQueuedInput = onRetryQueuedInput,
    onStopRun = onStopRun,
    onReloadModels = onReloadModels, onSelectModel = onSelectModel,
    onSelectThinking = onSelectThinking, onSelectServiceTier = onSelectServiceTier,
    approvalPolicyActions = approvalPolicyActions,
    onReloadAgents = onReloadAgents, onSwitchAgent = onSwitchAgent,
    onSwitchAgentInProject = onSwitchAgentInProject,
    onHandoffAgent = onHandoffAgent, onClearHandoffError = onClearHandoffError,
    onReloadContext = onReloadContext, onLoadContextPanel = onLoadContextPanel,
    onSetContextDirectory = onSetContextDirectory, onAddContextFile = onAddContextFile,
    onCreateContextConversation = onCreateContextConversation,
    onRefreshClarification = onRefreshClarification,
    onRespondToClarification = onRespondToClarification,
    onRefreshChatSchedule = onRefreshChatSchedule,
    onCreateChatSchedule = onCreateChatSchedule,
    onUpdateChatSchedule = onUpdateChatSchedule,
    onDeleteChatSchedule = onDeleteChatSchedule,
    onActivateChatScheduleDraft = onActivateChatScheduleDraft,
    onCancelChatScheduleDraft = onCancelChatScheduleDraft,
    onTriggerChatScheduleNow = onTriggerChatScheduleNow,
    onRefreshConnectionWait = onRefreshConnectionWait,
    onConnectionWaitAction = onConnectionWaitAction,
    onLoadMoreProgressTasks = onLoadMoreProgressTasks,
    onRefreshProgressTasks = onRefreshProgressTasks,
    onLoadAutomations = onLoadAutomations,
    onOpenAutomationConversation = onOpenAutomationConversation,
    onCloseAutomationConversation = onCloseAutomationConversation,
    onLoadAutomationRunEvents = onLoadAutomationRunEvents,
    onRefreshAutomationDetail = onRefreshAutomationDetail,
    onSendAutomationRepairPrompt = onSendAutomationRepairPrompt,
    onAutomationAction = onAutomationAction,
    assistantOverviewAccess = assistantOverviewAccess,
    onRequestAutomationConfiguration = onRequestAutomationConfiguration,
    onShowAutomationConfiguration = onShowAutomationConfiguration,
    onUpdateAutomation = onUpdateAutomation,
    onDeleteAutomation = onDeleteAutomation,
    onAutomationRunAction = onAutomationRunAction,
    onOpenProgressTask = onOpenProgressTask, onProgressTaskSearchChange = onProgressTaskSearchChange,
    onProgressTaskCommand = onProgressTaskCommand,
    onResumeProgressTask = onResumeProgressTask,
    onStartProgressTask = onStartProgressTask,
    onCreateTaskWithChat = onCreateTaskWithChat,
    onLoadProgressProjects = onLoadProgressProjects,
    onOpenProgressProject = onOpenProgressProject,
    onWriteProgressProject = onWriteProgressProject, onCreateProjectNote = onCreateProjectNote,
    onCreateProgressTask = onCreateProgressTask,
    onResolveTaskConversation = onResolveTaskConversation,
    onRestoreTaskConversation = onRestoreTaskConversation,
    onSaveProgressTask = onSaveProgressTask,
    onSubmitProgressTaskSearch = onSubmitProgressTaskSearch,
    onSaveMessageAsNote = onSaveMessageAsNote, onReuseMessage = onReuseMessage,
    onRegenerateMessage = onRegenerateMessage,
    onLoadMessageMedia = onLoadMessageMedia,
    messageMediaStreaming = messageMediaStreaming,
    generatedMediaAccess = generatedMediaAccess,
    modelSettingsAccess = modelSettingsAccess, browserPreviewAccess = browserPreviewAccess, spaceLibraryAccess = spaceLibraryAccess, spacesAccess = spacesAccess, cacheManager = cacheManager ?: gatewayVm?.cacheManager, onUseLibraryFile = onUseLibraryFile,
    onSpeechChunk = onSpeechChunk,
    onTranscribeAudio = onTranscribeAudio,
    onCreateVoiceCall = onCreateVoiceCall, onCancelVoiceCall = onCancelVoiceCall,
    onVoiceClarification = onVoiceClarification,
    onSendVoiceRecording = onSendVoiceRecording,
    onCopyMessageText = { value ->
      (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager)
        .setPrimaryClip(ClipData.newPlainText(copyLabel, value))
      xopcShowToast(context, R.string.assistant_copied)
    },
    onLoadNotes = onLoadNotes, onNoteFileSpaces = onNoteFileSpaces,
    onNoteFiles = onNoteFiles,
    onNoteFileContent = onNoteFileContent, onUploadSpaceFile = onUploadSpaceFile, noteRecordings = noteRecordings,
    onLoadMoreNotes = onLoadMoreNotes, onOpenNote = onOpenNote,
    noteActions = noteActions,
    onLoadShares = onLoadShares, onCloseShares = onCloseShares,
    onRevokeShare = onRevokeShare, onExtendShare = onExtendShare,
    memoryRepository = memoryRepository,
    onLoadAssistant = onLoadAssistant,
    onOpenAssistant = onOpenAssistant,
    onLoadAssistantVoiceSettings = onLoadAssistantVoiceSettings,
    onUpdateAssistantProfile = onUpdateAssistantProfile,
    onUpdateAssistantMessageReactions = onUpdateAssistantMessageReactions,
    onLoadAssistantApprovalPolicy = onLoadAssistantApprovalPolicy,
    onSaveAssistantApprovalPolicy = onSaveAssistantApprovalPolicy,
    onResetAssistantConversation = onResetAssistantConversation,
    onLoadAssistantModel = onLoadAssistantModel, onSaveAssistantModel = onSaveAssistantModel,
    onLoadProactivity = onLoadProactivity,
    onSaveProactivity = onSaveProactivity,
    onUploadAssistantAvatar = onUploadAssistantAvatar,
    onOpenGatewayProfiles = onOpenGatewayProfiles,
    onProbeGateway = onProbeGateway,
    onActivateGateway = onActivateGateway,
    onSelectGatewayRoute = onSelectGatewayRoute,
    onRenameGateway = onRenameGateway,
    onRemoveGateway = onRemoveGateway,
    appearanceMode = appearanceMode, onAppearanceModeChange = onAppearanceModeChange,
    colorScheme = colorScheme, onColorSchemeChange = onColorSchemeChange,
    language = language, onLanguageChange = onLanguageChange,
    onRespondToSecretRequest = resolvedRespondToSecretRequest,
    onClearSecretRequestError = resolvedClearSecretRequestError,
    appUpdateState = appUpdateState,
    appUpdateActions = appUpdateActions,
    onRememberChatTab = { gatewayVm?.rememberChatTab(it) },
    gatewaySession = gatewaySession,
    modifier = modifier)
  }
  }
  }
  if (pairingScannerOpen) PairingQrScannerDialog(
    onDetected = { invitation ->
      pairingScannerOpen = false
      handlePairingInvitation(invitation)
    },
    onClose = { pairingScannerOpen = false },
    onError = {
      pairingScannerOpen = false
      pairingScanError = true
    },
    decodeImageUri = decodePairingImageUri,
  )
  if (pairingPermissionRationale) XopcConfirmDialog(
    onDismiss = { pairingPermissionRationale = false },
    onConfirm = {
      pairingPermissionRationale = false
      pairingPermissionRequesting = true
      pairingCameraPermission.launch(Manifest.permission.CAMERA)
    },
    title = stringResource(R.string.pairing_camera_permission_title),
    message = stringResource(R.string.pairing_camera_permission_message),
    confirmLabel = stringResource(R.string.pairing_camera_permission_continue),
  )
  if (pairingPermissionPermanentlyDenied) XopcConfirmDialog(
    onDismiss = { pairingPermissionPermanentlyDenied = false },
    onConfirm = {
      pairingPermissionPermanentlyDenied = false
      runCatching {
        context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
          Uri.fromParts("package", context.packageName, null)))
      }
    },
    title = stringResource(R.string.pairing_camera_permission_title),
    message = stringResource(R.string.pairing_camera_permission_settings_message),
    confirmLabel = stringResource(R.string.pairing_camera_permission_settings),
  )
}

@Composable
private fun rememberDraftAttachmentPicker(
  connection: ConnectionUiState,
  onAddDraftAttachments: (String, String, List<Uri>) -> Unit,
  onAddCapturedDraftAttachment: (String, String, Uri) -> Unit,
): (String, String, Int) -> Unit {
  val context = LocalContext.current
  val latestAddAttachments by rememberUpdatedState(onAddDraftAttachments)
  val latestAddCapturedAttachment by rememberUpdatedState(onAddCapturedDraftAttachment)
  var pickerGatewayId by rememberSaveable { mutableStateOf<String?>(null) }
  var pickerConversationId by rememberSaveable { mutableStateOf<String?>(null) }
  val handlePickedAttachments: (List<Uri>) -> Unit = { uris ->
    val gatewayId = pickerGatewayId
    val conversationId = pickerConversationId
    pickerGatewayId = null
    pickerConversationId = null
    if (uris.isNotEmpty() && gatewayId != null && connection.profile?.gatewayId == gatewayId) {
      if (conversationId != null && connection.selectedConversationId == conversationId)
        latestAddAttachments(gatewayId, conversationId, uris)
    }
  }
  val documentPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) {
    handlePickedAttachments(listOfNotNull(it))
  }
  val singlePhotoPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) {
    handlePickedAttachments(listOfNotNull(it))
  }
  val photoPicker = rememberLauncherForActivityResult(
    ActivityResultContracts.PickMultipleVisualMedia(ChatAttachmentStore.MAX_ATTACHMENTS),
  ) {
    handlePickedAttachments(it)
  }
  var cameraUri by rememberSaveable { mutableStateOf<String?>(null) }
  var cameraGatewayId by rememberSaveable { mutableStateOf<String?>(null) }
  var cameraConversationId by rememberSaveable { mutableStateOf<String?>(null) }
  val cameraPicker = rememberLauncherForActivityResult(CameraTakePictureContract()) { saved ->
    val uri = cameraUri?.let(Uri::parse)
    val gatewayId = cameraGatewayId
    val conversationId = cameraConversationId
    cameraUri = null
    cameraGatewayId = null
    cameraConversationId = null
    if (uri != null) {
      if (saved && gatewayId != null && connection.profile?.gatewayId == gatewayId &&
        conversationId == connection.selectedConversationId) {
        if (conversationId != null) latestAddCapturedAttachment(gatewayId, conversationId, uri)
      } else CameraCaptureStore.discard(context, uri)
    }
  }
  val capturePhoto: (String, String) -> Unit = { gatewayId, conversationId ->
    var uri: Uri? = null
    try {
      uri = CameraCaptureStore.create(context)
      cameraUri = uri.toString()
      cameraGatewayId = gatewayId
      cameraConversationId = conversationId
      cameraPicker.launch(uri)
    } catch (_: Exception) {
      uri?.let { CameraCaptureStore.discard(context, it) }
      cameraUri = null
      cameraGatewayId = null
      cameraConversationId = null
      xopcShowToast(context, R.string.camera_capture_error)
    }
  }
  var pendingCameraGatewayId by rememberSaveable { mutableStateOf<String?>(null) }
  var pendingCameraConversationId by rememberSaveable { mutableStateOf<String?>(null) }
  val capturePermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
    val gatewayId = pendingCameraGatewayId
    val conversationId = pendingCameraConversationId
    pendingCameraGatewayId = null
    pendingCameraConversationId = null
    if (granted && gatewayId != null && conversationId != null && connection.profile?.gatewayId == gatewayId &&
      conversationId == connection.selectedConversationId) {
      capturePhoto(gatewayId, conversationId)
    }
  }
  val launchCamera: (String, String) -> Unit = { gatewayId, conversationId ->
    if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
      capturePhoto(gatewayId, conversationId)
    } else if (pendingCameraGatewayId == null) {
      pendingCameraGatewayId = gatewayId
      pendingCameraConversationId = conversationId
      capturePermission.launch(Manifest.permission.CAMERA)
    }
  }
  return { kind, conversationId, availableSlots ->
    val gatewayId = connection.profile?.gatewayId
    if (gatewayId != null && connection.selectedConversationId == conversationId && availableSlots > 0) {
      if (kind == "camera") launchCamera(gatewayId, conversationId)
      else {
        pickerGatewayId = gatewayId
        pickerConversationId = conversationId
        when {
          kind != "photos" -> documentPicker.launch(arrayOf("*/*"))
          availableSlots == 1 -> singlePhotoPicker.launch(
            PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly),
          )
          else -> photoPicker.launch(PickVisualMediaRequest.Builder()
            .setMediaType(ActivityResultContracts.PickVisualMedia.ImageOnly)
            .setMaxItems(availableSlots)
            .setOrderedSelection(true)
            .build())
        }
      }
    }
  }
}

@OptIn(ExperimentalLayoutApi::class, ExperimentalMaterial3Api::class)
@Composable
internal fun MainContent(
  selectedTab: HomeTab? = null,
  onSelectTab: (HomeTab) -> Unit = {},
  connection: ConnectionUiState = ConnectionUiState(),
  gatewaySession: ai.xopc.mobile.gateway.GatewaySession? = null,
  onRememberChatTab: (MobileTab) -> Unit = {},
  mobilePush: ai.xopc.mobile.gateway.MobilePushClient? = null,
  onPair: (String) -> Unit = {},
  onCancelPairing: () -> Unit = {},
  onScanPairing: () -> Unit = {},
  pairingScanning: Boolean = false,
  pairingScanError: Boolean = false,
  onConversationSearchChange: (String) -> Unit = {},
  onConversationScope: (ConversationHistoryScope?) -> Unit = {},
  onRefreshConversations: () -> Unit = {},
  onRefreshRecentConversations: () -> Unit = {},
  sidebarDisplayActions: SidebarDisplayActions = SidebarDisplayActions(),
  onRefreshAssistantUnread: suspend (String, String?, String?) -> Unit = { _, _, _ -> },
  onUpdateUnreadViewingContext: (String?, String?, String?, String?) -> Unit = { _, _, _, _ -> },
  onMarkConversationRead: (String, String?, Long?) -> Unit = { _, _, _ -> },
  onMarkAllConversationsRead: () -> Unit = {},
  onClearConversationsUnread: (((Boolean) -> Unit)) -> Unit = { cb -> onMarkAllConversationsRead(); cb(true) },
  onClearAssistantUnread: (((Boolean) -> Unit)) -> Unit = { cb -> cb(true) },
  onLoadMoreRecentConversations: () -> Unit = {},
  onLoadCapabilities: suspend (String) -> CapabilityPage = { CapabilityPage(emptyList()) },
  agentStoreActions: AgentStoreActions = AgentStoreActions(),
  onCapabilitySetupChat: (String, Boolean) -> Unit = { _, _ -> },
  onCapabilityPanel: suspend (String, String, JSONObject?) -> JSONObject = { _, _, _ -> JSONObject() },
  onSetDeviceCapability: suspend (String, Boolean, String) -> Unit = { _, _, _ -> },
  onLoadCapabilityDevices: suspend () -> ai.xopc.mobile.gateway.DeviceConnections = { ai.xopc.mobile.gateway.DeviceConnections(null, emptyList()) },
  onUseConnectedComputer: suspend (String) -> Unit = {},
  onShareDeviceConnectionFile: suspend (Uri) -> Unit = {},
  companionRequest: CompanionRequest? = null,
  onCreateAgentConversation: (String) -> Unit = {},
  onLoadMoreConversations: () -> Unit = {},
  onLoadOlderHistory: () -> Unit = {},
  onSelectConversation: (String) -> Unit = {},
  onRestoreConversation: (String) -> Unit = onSelectConversation,
  onSelectProjectConversation: (String, String) -> Unit = { id, _ -> onRestoreConversation(id) },
  onRetryConversation: (String) -> Unit = onSelectConversation,
  onRetryChatNetwork: () -> Unit = {},
  onSelectTaskChildConversation: (String, String) -> Unit = { _, _ -> },
  onCreateConversation: () -> Unit = {},
  onCreateOrdinaryDraft: suspend () -> String = { error("UNAVAILABLE") },
  onCreateInChatDraft: (suspend () -> String)? = null,
  onCreateProjectConversation: suspend (String) -> String = { error("UNAVAILABLE") },
  onDiscardDraft: (String) -> Unit = {},
  onBeginRename: (String) -> Unit = {},
  onRenameDraftChange: (String) -> Unit = {},
  onSaveRename: () -> Unit = {},
  onCancelRename: () -> Unit = {},
  onTogglePin: (String) -> Unit = {},
  onToggleArchive: (String) -> Unit = {},
  onBatchConversations: (List<String>, String) -> Unit = { _, _ -> },
  onBeginConversationShare: (String) -> Unit = {},
  onConfirmConversationShare: (Long, List<String>) -> Unit = { _, _ -> },
  onDismissConversationShare: () -> Unit = {},
  onRevokeConversationShare: () -> Unit = {},
  onScheduleDelete: (String) -> Unit = {},
  onUndoDelete: () -> Unit = {},
  onDismissComposerErrors: (String?, String?) -> Unit = { _, _ -> },
  onDraftChange: (String) -> Unit = {},
  onObserveSuggestion: (String?) -> Unit = {},
  onSendSuggestion: (String) -> Boolean = { false },
  onLoadComposerPalette: suspend (String) -> List<ComposerPaletteItem> = { emptyList() },
  onPickDraftAttachment: (String, String, Int) -> Unit = { _, _, _ -> },
  onRemoveDraftAttachment: (String) -> Unit = {},
  onPreviewDraftImage: suspend (String, ChatAttachment) -> Bitmap? = { _, _ -> null },
  onPreviewDraftFile: suspend (String, ChatAttachment) -> ByteArray? = { _, _ -> null },
  onRemoveDraftRef: (String, String) -> Unit = { _, _ -> },
  onLoadReferences: (String, String) -> Unit = { _, _ -> },
  onAddDraftRef: (ReferencePickerItem) -> Boolean = { false },
  onSetDraftReplyTo: (ai.xopc.mobile.gateway.MessageReplyTo?) -> Unit = {},
  onSendMessage: (String) -> Unit = {},
  onRetryPendingInput: () -> Unit = {},
  onRetryQueuedInput: (String) -> Unit = { onRetryPendingInput() },
  onStopRun: () -> Unit = {},
  onReloadModels: () -> Unit = {},
  onSelectModel: (String) -> Unit = {},
  onSelectThinking: (String) -> Unit = {},
  onSelectServiceTier: (String) -> Unit = {},
  approvalPolicyActions: ApprovalPolicyActions = ApprovalPolicyActions(),
  onReloadAgents: () -> Unit = {},
  onSwitchAgent: (String, Boolean) -> Unit = { _, _ -> },
  onSwitchAgentInProject: (String, String, Boolean) -> Unit = { _, _, _ -> },
  onHandoffAgent: (String) -> Unit = {},
  onClearHandoffError: () -> Unit = {},
  onReloadContext: () -> Unit = {},
  onLoadContextPanel: (String, String, String) -> Unit = { _, _, _ -> },
  onSetContextDirectory: () -> Unit = {},
  onAddContextFile: (ManagedFile) -> Unit = {},
  onCreateContextConversation: (String?, String?) -> Unit = { _, _ -> },
  onRefreshClarification: () -> Unit = {},
  onRespondToClarification: (ClarificationCommand) -> Unit = {},
  onRefreshChatSchedule: (String?) -> Unit = {},
  onCreateChatSchedule: suspend (String, ChatScheduleMutationInput) -> ChatScheduleState = { _, _ -> error("UNAVAILABLE") },
  onUpdateChatSchedule: suspend (String, String, ChatScheduleMutationInput) -> ChatScheduleState = { _, _, _ -> error("UNAVAILABLE") },
  onDeleteChatSchedule: suspend (String, String) -> ChatScheduleState = { _, _ -> error("UNAVAILABLE") },
  onActivateChatScheduleDraft: suspend (String, String) -> ChatScheduleState = { _, _ -> error("UNAVAILABLE") },
  onCancelChatScheduleDraft: suspend (String, String) -> ChatScheduleState = { _, _ -> error("UNAVAILABLE") },
  onTriggerChatScheduleNow: suspend (String, String) -> ChatScheduleTriggerResult = { _, _ -> error("UNAVAILABLE") },
  onRefreshConnectionWait: () -> Unit = {},
  onConnectionWaitAction: suspend (ai.xopc.mobile.gateway.ConnectionWaitSnapshot, String, String?, String?) -> String? = { _, _, _, _ -> null },
  onLoadAutomations: () -> Unit = {},
  onOpenAutomationConversation: (String?, String?, String?) -> Unit = { _, _, _ -> },
  onCloseAutomationConversation: () -> Unit = {},
  onLoadAutomationRunEvents: (String) -> Unit = {},
  onRefreshAutomationDetail: (Boolean) -> Unit = {},
  onSendAutomationRepairPrompt: ((String) -> Boolean)? = null,
  onAutomationAction: (String, String) -> Unit = { _, _ -> },
  assistantOverviewAccess: ai.xopc.mobile.gateway.AssistantOverviewAccess? = null,
  onRequestAutomationConfiguration: suspend (String?) -> String = { _ -> error("UNAVAILABLE") },
  onShowAutomationConfiguration: (String, String) -> Unit = { _, _ -> },
  onUpdateAutomation: (String, String, String, String, String) -> Unit = { _, _, _, _, _ -> },
  onDeleteAutomation: (String, String) -> Unit = { _, _ -> },
  onAutomationRunAction: (String, String) -> Unit = { _, _ -> },
  onRefreshProgressTasks: () -> Unit = {},
  onLoadMoreProgressTasks: () -> Unit = {},
  onOpenProgressTask: (String) -> Unit = {},
  onProgressTaskCommand: (String) -> Unit = {},
  onResumeProgressTask: (String) -> Unit = {},
  onStartProgressTask: (String) -> Unit = {},
  onCreateTaskWithChat: () -> Unit = {},
  onLoadProgressProjects: () -> Unit = {},
  onOpenProgressProject: (String) -> Unit = {},
  onWriteProgressProject: suspend (ai.xopc.mobile.gateway.ProjectMutation) -> ai.xopc.mobile.gateway.ProgressProject = { error("UNAVAILABLE") },
  onCreateProjectNote: (String) -> Unit = {},
  onCreateProgressTask: (ProgressTaskEdit) -> Unit = {},
  onResolveTaskConversation: suspend (String) -> String = { error("UNAVAILABLE") },
  onRestoreTaskConversation: (String, String) -> Unit = { _, _ -> },
  onSaveProgressTask: (String, Int, ProgressTaskEdit) -> Unit = { _, _, _ -> },
  onProgressTaskSearchChange: (String) -> Unit = {},
  onSubmitProgressTaskSearch: () -> Unit = {},
  onSaveMessageAsNote: (String) -> Unit = {},
  onReuseMessage: (String) -> Boolean = { false },
  onRegenerateMessage: (String) -> Boolean = { false },
  generatedMediaAccess: GeneratedMediaAccess? = null,
  modelSettingsAccess: ai.xopc.mobile.gateway.ModelSettingsAccess? = null,
  browserPreviewAccess: ai.xopc.mobile.gateway.BrowserPreviewAccess? = null,
  spaceLibraryAccess: ai.xopc.mobile.gateway.SpaceLibraryAccess? = null,
  spacesAccess: ai.xopc.mobile.gateway.SpacesAccess? = null,
  cacheManager: ai.xopc.mobile.gateway.MobileCacheManager? = null,
  onUseLibraryFile: suspend (String, ai.xopc.mobile.gateway.LibraryVersion, ai.xopc.mobile.gateway.LibraryOrigin?) -> Unit =
    { _, _, _ -> error("LIBRARY_UNAVAILABLE") },
  onLoadMessageMedia: suspend (String, ConversationMedia) -> ByteArray = { _, _ ->
    throw IllegalStateException("MEDIA_UNAVAILABLE")
  },
  messageMediaStreaming: MessageMediaStreaming? = null,
  onSpeechChunk: suspend (String, String) -> ByteArray = { _, _ ->
    throw IllegalStateException("SPEECH_UNAVAILABLE")
  },
  onTranscribeAudio: suspend (ByteArray, String) -> String = { _, _ ->
    throw IllegalStateException("TRANSCRIPTION_UNAVAILABLE")
  },
  onCreateVoiceCall: suspend (String) -> VoiceCallConnection = { _ ->
    throw IllegalStateException("VOICE_UNAVAILABLE")
  },
  onCancelVoiceCall: suspend (VoiceCallConnection) -> Unit = {},
  onVoiceClarification: suspend (String, Int, String, String) -> Unit = { _, _, _, _ -> },
  onSendVoiceRecording: suspend (ByteArray, Int) -> Unit = { _, _ ->
    throw IllegalStateException("VOICE_UNAVAILABLE")
  },
  onCopyMessageText: (String) -> Unit = {},
  onLoadNotes: (String, String) -> Unit = { _, _ -> },
  onNoteFileSpaces: suspend () -> List<ManagedFileSpace> = { emptyList() },
  onNoteFiles: suspend (String?, String, String) -> List<ManagedFile> = { _, _, _ -> emptyList() },
  onNoteFileContent: suspend (String) -> ByteArray = { byteArrayOf() },
  onUploadSpaceFile: (suspend (String, String, String, Uri, String?) -> ManagedFile)? = null,
  noteRecordings: ai.xopc.mobile.gateway.NoteRecordingsGateway? = null,
  onLoadMoreNotes: () -> Unit = {},
  onOpenNote: (String) -> Unit = {},
  noteActions: NoteEditorActions = NoteEditorActions(),
  onLoadShares: () -> Unit = {},
  onCloseShares: () -> Unit = {},
  onRevokeShare: (String) -> Unit = {},
  onExtendShare: (String, Int) -> Unit = { _, _ -> },
  memoryRepository: MemoryRepository? = null,
  onLoadAssistant: () -> Unit = {},
  onOpenAssistant: () -> Unit = {},
  onLoadAssistantVoiceSettings: () -> Unit = {},
  onUpdateAssistantProfile: (String, String, String?, String?) -> Unit = { _, _, _, _ -> },
  onUpdateAssistantMessageReactions: ((Boolean) -> Unit)? = null,
  onLoadAssistantApprovalPolicy: LoadAssistantApprovalPolicy? = null,
  onSaveAssistantApprovalPolicy: SaveAssistantApprovalPolicy? = null,
  onResetAssistantConversation: (suspend () -> Boolean)? = null,
  onLoadAssistantModel: LoadAssistantModel? = null,
  onSaveAssistantModel: SaveAssistantModel? = null,
  onLoadProactivity: suspend () -> ai.xopc.mobile.gateway.ProactivitySettings = { error("UNAVAILABLE") },
  onSaveProactivity: suspend (ai.xopc.mobile.gateway.ProactivitySettings) -> ai.xopc.mobile.gateway.ProactivitySettings = { error("UNAVAILABLE") },
  onUploadAssistantAvatar: suspend (ByteArray) -> Unit = {},
  onOpenGatewayProfiles: () -> Unit = {},
  onProbeGateway: (String) -> Unit = {},
  onActivateGateway: (String) -> Unit = {},
  onSelectGatewayRoute: (String, String) -> Unit = { _, _ -> },
  onRenameGateway: (String, String) -> Unit = { _, _ -> },
  onRemoveGateway: (String) -> Unit = {},
  appearanceMode: String = "system",
  onAppearanceModeChange: (String) -> Unit = {},
  colorScheme: String = "default",
  onColorSchemeChange: (String) -> Unit = {},
  language: String = "system",
  onLanguageChange: (String) -> Unit = {},
  onRespondToSecretRequest: suspend (String, SecretSubmission) -> Boolean = { _, _ -> false },
  onClearSecretRequestError: () -> Unit = {},
  appUpdateState: ai.xopc.mobile.gateway.AppUpdateUiState = ai.xopc.mobile.gateway.AppUpdateUiState(),
  appUpdateActions: AppUpdateActions = AppUpdateActions(),
  navState: MobileTabNavState = rememberMobileTabNavState(selectedTab?.toNavSnapshot() ?: MobileNavSnapshot()),
  modifier: Modifier = Modifier,
) {
  MainContentScope(
    selectedTab = selectedTab,
    onSelectTab = onSelectTab,
    connection = connection,
    gatewaySession = gatewaySession,
    onRememberChatTab = onRememberChatTab,
    mobilePush = mobilePush,
    onPair = onPair,
    onCancelPairing = onCancelPairing,
    onScanPairing = onScanPairing,
    pairingScanning = pairingScanning,
    pairingScanError = pairingScanError,
    onConversationSearchChange = onConversationSearchChange,
    onConversationScope = onConversationScope,
    onRefreshConversations = onRefreshConversations,
    onRefreshRecentConversations = onRefreshRecentConversations,
    sidebarDisplayActions = sidebarDisplayActions,
    onRefreshAssistantUnread = onRefreshAssistantUnread,
    onUpdateUnreadViewingContext = onUpdateUnreadViewingContext,
    onMarkConversationRead = onMarkConversationRead,
    onMarkAllConversationsRead = onMarkAllConversationsRead,
    onClearConversationsUnread = onClearConversationsUnread,
    onClearAssistantUnread = onClearAssistantUnread,
    onLoadMoreRecentConversations = onLoadMoreRecentConversations,
    onLoadCapabilities = onLoadCapabilities,
    agentStoreActions = agentStoreActions,
    onCapabilitySetupChat = onCapabilitySetupChat,
    onCapabilityPanel = onCapabilityPanel,
    onSetDeviceCapability = onSetDeviceCapability,
    onLoadCapabilityDevices = onLoadCapabilityDevices,
    onUseConnectedComputer = onUseConnectedComputer,
    onShareDeviceConnectionFile = onShareDeviceConnectionFile,
    companionRequest = companionRequest,
    onCreateAgentConversation = onCreateAgentConversation,
    onLoadMoreConversations = onLoadMoreConversations,
    onLoadOlderHistory = onLoadOlderHistory,
    onSelectConversation = onSelectConversation,
    onRestoreConversation = onRestoreConversation,
    onSelectProjectConversation = onSelectProjectConversation,
    onRetryConversation = onRetryConversation,
    onRetryChatNetwork = onRetryChatNetwork,
    onSelectTaskChildConversation = onSelectTaskChildConversation,
    onCreateConversation = onCreateConversation,
    onCreateOrdinaryDraft = onCreateOrdinaryDraft,
    onCreateInChatDraft = onCreateInChatDraft,
    onCreateProjectConversation = onCreateProjectConversation,
    onDiscardDraft = onDiscardDraft,
    onBeginRename = onBeginRename,
    onRenameDraftChange = onRenameDraftChange,
    onSaveRename = onSaveRename,
    onCancelRename = onCancelRename,
    onTogglePin = onTogglePin,
    onToggleArchive = onToggleArchive,
    onBatchConversations = onBatchConversations,
    onBeginConversationShare = onBeginConversationShare,
    onConfirmConversationShare = onConfirmConversationShare,
    onDismissConversationShare = onDismissConversationShare,
    onRevokeConversationShare = onRevokeConversationShare,
    onScheduleDelete = onScheduleDelete,
    onUndoDelete = onUndoDelete,
    onDismissComposerErrors = onDismissComposerErrors,
    onDraftChange = onDraftChange,
    onObserveSuggestion = onObserveSuggestion,
    onSendSuggestion = onSendSuggestion,
    onLoadComposerPalette = onLoadComposerPalette,
    onPickDraftAttachment = onPickDraftAttachment,
    onRemoveDraftAttachment = onRemoveDraftAttachment,
    onPreviewDraftImage = onPreviewDraftImage,
    onPreviewDraftFile = onPreviewDraftFile,
    onRemoveDraftRef = onRemoveDraftRef,
    onLoadReferences = onLoadReferences,
    onAddDraftRef = onAddDraftRef,
    onSetDraftReplyTo = onSetDraftReplyTo,
    onSendMessage = onSendMessage,
    onRetryPendingInput = onRetryPendingInput,
    onRetryQueuedInput = onRetryQueuedInput,
    onStopRun = onStopRun,
    onReloadModels = onReloadModels,
    onSelectModel = onSelectModel,
    onSelectThinking = onSelectThinking,
    onSelectServiceTier = onSelectServiceTier,
    approvalPolicyActions = approvalPolicyActions,
    onReloadAgents = onReloadAgents,
    onSwitchAgent = onSwitchAgent,
    onSwitchAgentInProject = onSwitchAgentInProject,
    onHandoffAgent = onHandoffAgent,
    onClearHandoffError = onClearHandoffError,
    onReloadContext = onReloadContext,
    onLoadContextPanel = onLoadContextPanel,
    onSetContextDirectory = onSetContextDirectory,
    onAddContextFile = onAddContextFile,
    onCreateContextConversation = onCreateContextConversation,
    onRefreshClarification = onRefreshClarification,
    onRespondToClarification = onRespondToClarification,
    onRefreshChatSchedule = onRefreshChatSchedule,
    onCreateChatSchedule = onCreateChatSchedule,
    onUpdateChatSchedule = onUpdateChatSchedule,
    onDeleteChatSchedule = onDeleteChatSchedule,
    onActivateChatScheduleDraft = onActivateChatScheduleDraft,
    onCancelChatScheduleDraft = onCancelChatScheduleDraft,
    onTriggerChatScheduleNow = onTriggerChatScheduleNow,
    onRefreshConnectionWait = onRefreshConnectionWait,
    onConnectionWaitAction = onConnectionWaitAction,
    onLoadAutomations = onLoadAutomations,
    onOpenAutomationConversation = onOpenAutomationConversation,
    onCloseAutomationConversation = onCloseAutomationConversation,
    onLoadAutomationRunEvents = onLoadAutomationRunEvents,
    onRefreshAutomationDetail = onRefreshAutomationDetail,
    onSendAutomationRepairPrompt = onSendAutomationRepairPrompt,
    onAutomationAction = onAutomationAction,
    assistantOverviewAccess = assistantOverviewAccess,
    onRequestAutomationConfiguration = onRequestAutomationConfiguration,
    onShowAutomationConfiguration = onShowAutomationConfiguration,
    onUpdateAutomation = onUpdateAutomation,
    onDeleteAutomation = onDeleteAutomation,
    onAutomationRunAction = onAutomationRunAction,
    onRefreshProgressTasks = onRefreshProgressTasks,
    onLoadMoreProgressTasks = onLoadMoreProgressTasks,
    onOpenProgressTask = onOpenProgressTask,
    onProgressTaskCommand = onProgressTaskCommand,
    onResumeProgressTask = onResumeProgressTask,
    onStartProgressTask = onStartProgressTask,
    onCreateTaskWithChat = onCreateTaskWithChat,
    onLoadProgressProjects = onLoadProgressProjects,
    onOpenProgressProject = onOpenProgressProject,
    onWriteProgressProject = onWriteProgressProject,
    onCreateProjectNote = onCreateProjectNote,
    onCreateProgressTask = onCreateProgressTask,
    onResolveTaskConversation = onResolveTaskConversation,
    onRestoreTaskConversation = onRestoreTaskConversation,
    onSaveProgressTask = onSaveProgressTask,
    onProgressTaskSearchChange = onProgressTaskSearchChange,
    onSubmitProgressTaskSearch = onSubmitProgressTaskSearch,
    onSaveMessageAsNote = onSaveMessageAsNote,
    onReuseMessage = onReuseMessage,
    onRegenerateMessage = onRegenerateMessage,
    generatedMediaAccess = generatedMediaAccess,
    modelSettingsAccess = modelSettingsAccess,
    browserPreviewAccess = browserPreviewAccess,
    spaceLibraryAccess = spaceLibraryAccess,
    spacesAccess = spacesAccess,
    cacheManager = cacheManager,
    onUseLibraryFile = onUseLibraryFile,
    onLoadMessageMedia = onLoadMessageMedia,
    messageMediaStreaming = messageMediaStreaming,
    onSpeechChunk = onSpeechChunk,
    onTranscribeAudio = onTranscribeAudio,
    onCreateVoiceCall = onCreateVoiceCall,
    onCancelVoiceCall = onCancelVoiceCall,
    onVoiceClarification = onVoiceClarification,
    onSendVoiceRecording = onSendVoiceRecording,
    onCopyMessageText = onCopyMessageText,
    onLoadNotes = onLoadNotes,
    onNoteFileSpaces = onNoteFileSpaces,
    onNoteFiles = onNoteFiles,
    onNoteFileContent = onNoteFileContent,
    onUploadSpaceFile = onUploadSpaceFile,
    noteRecordings = noteRecordings,
    onLoadMoreNotes = onLoadMoreNotes,
    onOpenNote = onOpenNote,
    noteActions = noteActions,
    onLoadShares = onLoadShares,
    onCloseShares = onCloseShares,
    onRevokeShare = onRevokeShare,
    onExtendShare = onExtendShare,
    memoryRepository = memoryRepository,
    onLoadAssistant = onLoadAssistant,
    onOpenAssistant = onOpenAssistant,
    onLoadAssistantVoiceSettings = onLoadAssistantVoiceSettings,
    onUpdateAssistantProfile = onUpdateAssistantProfile,
    onUpdateAssistantMessageReactions = onUpdateAssistantMessageReactions,
    onLoadAssistantApprovalPolicy = onLoadAssistantApprovalPolicy,
    onSaveAssistantApprovalPolicy = onSaveAssistantApprovalPolicy,
    onResetAssistantConversation = onResetAssistantConversation,
    onLoadAssistantModel = onLoadAssistantModel,
    onSaveAssistantModel = onSaveAssistantModel,
    onLoadProactivity = onLoadProactivity,
    onSaveProactivity = onSaveProactivity,
    onUploadAssistantAvatar = onUploadAssistantAvatar,
    onOpenGatewayProfiles = onOpenGatewayProfiles,
    onProbeGateway = onProbeGateway,
    onActivateGateway = onActivateGateway,
    onSelectGatewayRoute = onSelectGatewayRoute,
    onRenameGateway = onRenameGateway,
    onRemoveGateway = onRemoveGateway,
    appearanceMode = appearanceMode,
    onAppearanceModeChange = onAppearanceModeChange,
    colorScheme = colorScheme,
    onColorSchemeChange = onColorSchemeChange,
    language = language,
    onLanguageChange = onLanguageChange,
    onRespondToSecretRequest = onRespondToSecretRequest,
    onClearSecretRequestError = onClearSecretRequestError,
    appUpdateState = appUpdateState,
    appUpdateActions = appUpdateActions,
    navState = navState,
    modifier = modifier,
  ).Content()
}

private class MainContentScope(
  val selectedTab: HomeTab?,
  val onSelectTab: (HomeTab) -> Unit = {},
  val connection: ConnectionUiState,
  val gatewaySession: ai.xopc.mobile.gateway.GatewaySession?,
  val onRememberChatTab: (MobileTab) -> Unit = {},
  val mobilePush: ai.xopc.mobile.gateway.MobilePushClient?,
  val onPair: (String) -> Unit = {},
  val onCancelPairing: () -> Unit = {},
  val onScanPairing: () -> Unit = {},
  val pairingScanning: Boolean,
  val pairingScanError: Boolean,
  val onConversationSearchChange: (String) -> Unit = {},
  val onConversationScope: (ConversationHistoryScope?) -> Unit = {},
  val onRefreshConversations: () -> Unit = {},
  val onRefreshRecentConversations: () -> Unit = {},
  val sidebarDisplayActions: SidebarDisplayActions,
  val onRefreshAssistantUnread: suspend (String, String?, String?) -> Unit = { _, _, _ -> },
  val onUpdateUnreadViewingContext: (String?, String?, String?, String?) -> Unit = { _, _, _, _ -> },
  val onMarkConversationRead: (String, String?, Long?) -> Unit = { _, _, _ -> },
  val onMarkAllConversationsRead: () -> Unit = {},
  val onClearConversationsUnread: (((Boolean) -> Unit)) -> Unit = { cb -> onMarkAllConversationsRead(); cb(true) },
  val onClearAssistantUnread: (((Boolean) -> Unit)) -> Unit = { cb -> cb(true) },
  val onLoadMoreRecentConversations: () -> Unit = {},
  val onLoadCapabilities: suspend (String) -> CapabilityPage = { CapabilityPage(emptyList()) },
  val agentStoreActions: AgentStoreActions = AgentStoreActions(),
  val onCapabilitySetupChat: (String, Boolean) -> Unit = { _, _ -> },
  val onCapabilityPanel: suspend (String, String, JSONObject?) -> JSONObject = { _, _, _ -> JSONObject() },
  val onSetDeviceCapability: suspend (String, Boolean, String) -> Unit = { _, _, _ -> },
  val onLoadCapabilityDevices: suspend () -> ai.xopc.mobile.gateway.DeviceConnections = { ai.xopc.mobile.gateway.DeviceConnections(null, emptyList()) },
  val onUseConnectedComputer: suspend (String) -> Unit = {},
  val onShareDeviceConnectionFile: suspend (Uri) -> Unit = {},
  val companionRequest: CompanionRequest? = null,
  val onCreateAgentConversation: (String) -> Unit = {},
  val onLoadMoreConversations: () -> Unit = {},
  val onLoadOlderHistory: () -> Unit = {},
  val onSelectConversation: (String) -> Unit = {},
  val onRestoreConversation: (String) -> Unit = onSelectConversation,
  val onSelectProjectConversation: (String, String) -> Unit = { id, _ -> onRestoreConversation(id) },
  val onRetryConversation: (String) -> Unit = onSelectConversation,
  val onRetryChatNetwork: () -> Unit = {},
  val onSelectTaskChildConversation: (String, String) -> Unit = { _, _ -> },
  val onCreateConversation: () -> Unit = {},
  val onCreateOrdinaryDraft: suspend () -> String = { error("UNAVAILABLE") },
  val onCreateInChatDraft: (suspend () -> String)? = null,
  val onCreateProjectConversation: suspend (String) -> String = { error("UNAVAILABLE") },
  val onDiscardDraft: (String) -> Unit = {},
  val onBeginRename: (String) -> Unit = {},
  val onRenameDraftChange: (String) -> Unit = {},
  val onSaveRename: () -> Unit = {},
  val onCancelRename: () -> Unit = {},
  val onTogglePin: (String) -> Unit = {},
  val onToggleArchive: (String) -> Unit = {},
  val onBatchConversations: (List<String>, String) -> Unit = { _, _ -> },
  val onBeginConversationShare: (String) -> Unit = {},
  val onConfirmConversationShare: (Long, List<String>) -> Unit = { _, _ -> },
  val onDismissConversationShare: () -> Unit = {},
  val onRevokeConversationShare: () -> Unit = {},
  val onScheduleDelete: (String) -> Unit = {},
  val onUndoDelete: () -> Unit = {},
  val onDismissComposerErrors: (String?, String?) -> Unit = { _, _ -> },
  val onDraftChange: (String) -> Unit = {},
  val onObserveSuggestion: (String?) -> Unit = {},
  val onSendSuggestion: (String) -> Boolean = { false },
  val onLoadComposerPalette: suspend (String) -> List<ComposerPaletteItem> = { emptyList() },
  val onPickDraftAttachment: (String, String, Int) -> Unit = { _, _, _ -> },
  val onRemoveDraftAttachment: (String) -> Unit = {},
  val onPreviewDraftImage: suspend (String, ChatAttachment) -> Bitmap? = { _, _ -> null },
  val onPreviewDraftFile: suspend (String, ChatAttachment) -> ByteArray? = { _, _ -> null },
  val onRemoveDraftRef: (String, String) -> Unit = { _, _ -> },
  val onLoadReferences: (String, String) -> Unit = { _, _ -> },
  val onAddDraftRef: (ReferencePickerItem) -> Boolean = { false },
  val onSetDraftReplyTo: (ai.xopc.mobile.gateway.MessageReplyTo?) -> Unit = {},
  val onSendMessage: (String) -> Unit = {},
  val onRetryPendingInput: () -> Unit = {},
  val onRetryQueuedInput: (String) -> Unit = { onRetryPendingInput() },
  val onStopRun: () -> Unit = {},
  val onReloadModels: () -> Unit = {},
  val onSelectModel: (String) -> Unit = {},
  val onSelectThinking: (String) -> Unit = {},
  val onSelectServiceTier: (String) -> Unit = {},
  val approvalPolicyActions: ApprovalPolicyActions,
  val onReloadAgents: () -> Unit = {},
  val onSwitchAgent: (String, Boolean) -> Unit = { _, _ -> },
  val onSwitchAgentInProject: (String, String, Boolean) -> Unit = { _, _, _ -> },
  val onHandoffAgent: (String) -> Unit = {},
  val onClearHandoffError: () -> Unit = {},
  val onReloadContext: () -> Unit = {},
  val onLoadContextPanel: (String, String, String) -> Unit = { _, _, _ -> },
  val onSetContextDirectory: () -> Unit = {},
  val onAddContextFile: (ManagedFile) -> Unit = {},
  val onCreateContextConversation: (String?, String?) -> Unit = { _, _ -> },
  val onRefreshClarification: () -> Unit = {},
  val onRespondToClarification: (ClarificationCommand) -> Unit = {},
  val onRefreshChatSchedule: (String?) -> Unit = {},
  val onCreateChatSchedule: suspend (String, ChatScheduleMutationInput) -> ChatScheduleState = { _, _ -> error("UNAVAILABLE") },
  val onUpdateChatSchedule: suspend (String, String, ChatScheduleMutationInput) -> ChatScheduleState = { _, _, _ -> error("UNAVAILABLE") },
  val onDeleteChatSchedule: suspend (String, String) -> ChatScheduleState = { _, _ -> error("UNAVAILABLE") },
  val onActivateChatScheduleDraft: suspend (String, String) -> ChatScheduleState = { _, _ -> error("UNAVAILABLE") },
  val onCancelChatScheduleDraft: suspend (String, String) -> ChatScheduleState = { _, _ -> error("UNAVAILABLE") },
  val onTriggerChatScheduleNow: suspend (String, String) -> ChatScheduleTriggerResult = { _, _ -> error("UNAVAILABLE") },
  val onRefreshConnectionWait: () -> Unit = {},
  val onConnectionWaitAction: suspend (ai.xopc.mobile.gateway.ConnectionWaitSnapshot, String, String?, String?) -> String? = { _, _, _, _ -> null },
  val onLoadAutomations: () -> Unit = {},
  val onOpenAutomationConversation: (String?, String?, String?) -> Unit = { _, _, _ -> },
  val onCloseAutomationConversation: () -> Unit = {},
  val onLoadAutomationRunEvents: (String) -> Unit = {},
  val onRefreshAutomationDetail: (Boolean) -> Unit = {},
  val onSendAutomationRepairPrompt: ((String) -> Boolean)? = null,
  val onAutomationAction: (String, String) -> Unit = { _, _ -> },
  val assistantOverviewAccess: ai.xopc.mobile.gateway.AssistantOverviewAccess?,
  val onRequestAutomationConfiguration: suspend (String?) -> String = { _ -> error("UNAVAILABLE") },
  val onShowAutomationConfiguration: (String, String) -> Unit = { _, _ -> },
  val onUpdateAutomation: (String, String, String, String, String) -> Unit = { _, _, _, _, _ -> },
  val onDeleteAutomation: (String, String) -> Unit = { _, _ -> },
  val onAutomationRunAction: (String, String) -> Unit = { _, _ -> },
  val onRefreshProgressTasks: () -> Unit = {},
  val onLoadMoreProgressTasks: () -> Unit = {},
  val onOpenProgressTask: (String) -> Unit = {},
  val onProgressTaskCommand: (String) -> Unit = {},
  val onResumeProgressTask: (String) -> Unit = {},
  val onStartProgressTask: (String) -> Unit = {},
  val onCreateTaskWithChat: () -> Unit = {},
  val onLoadProgressProjects: () -> Unit = {},
  val onOpenProgressProject: (String) -> Unit = {},
  val onWriteProgressProject: suspend (ai.xopc.mobile.gateway.ProjectMutation) -> ai.xopc.mobile.gateway.ProgressProject = { error("UNAVAILABLE") },
  val onCreateProjectNote: (String) -> Unit = {},
  val onCreateProgressTask: (ProgressTaskEdit) -> Unit = {},
  val onResolveTaskConversation: suspend (String) -> String = { error("UNAVAILABLE") },
  val onRestoreTaskConversation: (String, String) -> Unit = { _, _ -> },
  val onSaveProgressTask: (String, Int, ProgressTaskEdit) -> Unit = { _, _, _ -> },
  val onProgressTaskSearchChange: (String) -> Unit = {},
  val onSubmitProgressTaskSearch: () -> Unit = {},
  val onSaveMessageAsNote: (String) -> Unit = {},
  val onReuseMessage: (String) -> Boolean = { false },
  val onRegenerateMessage: (String) -> Boolean = { false },
  val generatedMediaAccess: GeneratedMediaAccess?,
  val modelSettingsAccess: ai.xopc.mobile.gateway.ModelSettingsAccess?,
  val browserPreviewAccess: ai.xopc.mobile.gateway.BrowserPreviewAccess?,
  val spaceLibraryAccess: ai.xopc.mobile.gateway.SpaceLibraryAccess?,
  val spacesAccess: ai.xopc.mobile.gateway.SpacesAccess?,
  val cacheManager: ai.xopc.mobile.gateway.MobileCacheManager?,
  val onUseLibraryFile: suspend (String, ai.xopc.mobile.gateway.LibraryVersion, ai.xopc.mobile.gateway.LibraryOrigin?) -> Unit =
    { _, _, _ -> error("LIBRARY_UNAVAILABLE") },
  val onLoadMessageMedia: suspend (String, ConversationMedia) -> ByteArray = { _, _ ->
    throw IllegalStateException("MEDIA_UNAVAILABLE")
  },
  val messageMediaStreaming: MessageMediaStreaming?,
  val onSpeechChunk: suspend (String, String) -> ByteArray = { _, _ ->
    throw IllegalStateException("SPEECH_UNAVAILABLE")
  },
  val onTranscribeAudio: suspend (ByteArray, String) -> String = { _, _ ->
    throw IllegalStateException("TRANSCRIPTION_UNAVAILABLE")
  },
  val onCreateVoiceCall: suspend (String) -> VoiceCallConnection = { _ ->
    throw IllegalStateException("VOICE_UNAVAILABLE")
  },
  val onCancelVoiceCall: suspend (VoiceCallConnection) -> Unit = {},
  val onVoiceClarification: suspend (String, Int, String, String) -> Unit = { _, _, _, _ -> },
  val onSendVoiceRecording: suspend (ByteArray, Int) -> Unit = { _, _ ->
    throw IllegalStateException("VOICE_UNAVAILABLE")
  },
  val onCopyMessageText: (String) -> Unit = {},
  val onLoadNotes: (String, String) -> Unit = { _, _ -> },
  val onNoteFileSpaces: suspend () -> List<ManagedFileSpace> = { emptyList() },
  val onNoteFiles: suspend (String?, String, String) -> List<ManagedFile> = { _, _, _ -> emptyList() },
  val onNoteFileContent: suspend (String) -> ByteArray = { byteArrayOf() },
  val onUploadSpaceFile: (suspend (String, String, String, Uri, String?) -> ManagedFile)? = null,
  val noteRecordings: ai.xopc.mobile.gateway.NoteRecordingsGateway?,
  val onLoadMoreNotes: () -> Unit = {},
  val onOpenNote: (String) -> Unit = {},
  val noteActions: NoteEditorActions,
  val onLoadShares: () -> Unit = {},
  val onCloseShares: () -> Unit = {},
  val onRevokeShare: (String) -> Unit = {},
  val onExtendShare: (String, Int) -> Unit = { _, _ -> },
  val memoryRepository: MemoryRepository?,
  val onLoadAssistant: () -> Unit = {},
  val onOpenAssistant: () -> Unit = {},
  val onLoadAssistantVoiceSettings: () -> Unit = {},
  val onUpdateAssistantProfile: (String, String, String?, String?) -> Unit = { _, _, _, _ -> },
  val onUpdateAssistantMessageReactions: ((Boolean) -> Unit)? = null,
  val onLoadAssistantApprovalPolicy: LoadAssistantApprovalPolicy? = null,
  val onSaveAssistantApprovalPolicy: SaveAssistantApprovalPolicy? = null,
  val onResetAssistantConversation: (suspend () -> Boolean)? = null,
  val onLoadAssistantModel: LoadAssistantModel?,
  val onSaveAssistantModel: SaveAssistantModel?,
  val onLoadProactivity: suspend () -> ai.xopc.mobile.gateway.ProactivitySettings = { error("UNAVAILABLE") },
  val onSaveProactivity: suspend (ai.xopc.mobile.gateway.ProactivitySettings) -> ai.xopc.mobile.gateway.ProactivitySettings = { error("UNAVAILABLE") },
  val onUploadAssistantAvatar: suspend (ByteArray) -> Unit = {},
  val onOpenGatewayProfiles: () -> Unit = {},
  val onProbeGateway: (String) -> Unit = {},
  val onActivateGateway: (String) -> Unit = {},
  val onSelectGatewayRoute: (String, String) -> Unit = { _, _ -> },
  val onRenameGateway: (String, String) -> Unit = { _, _ -> },
  val onRemoveGateway: (String) -> Unit = {},
  val appearanceMode: String,
  val onAppearanceModeChange: (String) -> Unit = {},
  val colorScheme: String,
  val onColorSchemeChange: (String) -> Unit = {},
  val language: String,
  val onLanguageChange: (String) -> Unit = {},
  val onRespondToSecretRequest: suspend (String, SecretSubmission) -> Boolean = { _, _ -> false },
  val onClearSecretRequestError: () -> Unit = {},
  val appUpdateState: ai.xopc.mobile.gateway.AppUpdateUiState,
  val appUpdateActions: AppUpdateActions,
  val navState: MobileTabNavState,
  val modifier: Modifier,
) {
  @OptIn(ExperimentalLayoutApi::class, ExperimentalMaterial3Api::class)
  @Composable
  fun Content() {
  val gatewayId = connection.profile?.gatewayId
  val gatewayScope = connection.profile?.let { it.gatewayId to it.deviceId }
  val isPaired = gatewayId != null
  val activeTab = navState.selectedTab
  val rawTopRoute = navState.topRoute
  val assistantConversationId = connection.me.agent?.conversationId
  val preboundStartupDraftRoute = if (activeTab == MobileTab.Conversations && rawTopRoute == null &&
    connection.selectedConversationId != null && connection.selectedConversationId != assistantConversationId &&
    connection.taskConversationTaskId == null && !connection.automationConfigurationChat &&
    (connection.localChatDraft || connection.rememberedLastConversation?.id == connection.selectedConversationId)) {
    MobileRoute.SessionChat(
      conversationId = connection.selectedConversationId,
      agentId = connection.selectedAgentId.ifBlank { connection.defaultAgentId },
      title = connection.rememberedLastConversation?.takeIf { it.id == connection.selectedConversationId }?.title,
    )
  } else null
  val topRoute = rawTopRoute ?: preboundStartupDraftRoute
  val sideChats = LocalSideChatController.current
  val sideChatState = sideChats?.state?.collectAsState()?.value ?: SideChatUiState()
  val chatStarters = LocalChatStartersController.current
  val starterDeckState = chatStarters?.state?.collectAsState()?.value ?: ChatStartersUiState()
  val isAdaRoot = activeTab == MobileTab.Ada && topRoute == null
  val activeAutomationState = connection.progress.takeIf { it.gatewayId == gatewayId }?.automations
    ?: AutomationUiState()
  val activeAutomationMatchesRoute = (topRoute as? MobileRoute.AutomationConversation)?.let { autoRoute ->
    autoRoute.automationId == null ||
      activeAutomationState.selectedId == autoRoute.automationId ||
      (activeAutomationState.selectedId == null && activeAutomationState.detail?.id == autoRoute.automationId)
  } ?: false
  val isAutomationConversationChat = topRoute is MobileRoute.AutomationConversation &&
    activeAutomationMatchesRoute &&
    !activeAutomationState.conversationReadOnly &&
    activeAutomationState.conversationId != null
  val isChatRoute = isAdaRoot ||
    topRoute is MobileRoute.SessionChat ||
    topRoute is MobileRoute.TaskChat ||
    topRoute is MobileRoute.ProjectChat ||
    topRoute is MobileRoute.AutomationSetupChat ||
    isAutomationConversationChat
  val sessionChatConnection = (topRoute as? MobileRoute.SessionChat)?.let {
    connection.forSessionChat(it.effectiveConversationId)
  }
  val activeChatConnection = when {
    isAdaRoot -> connection.forAdaRoot()
    sessionChatConnection != null -> sessionChatConnection
    else -> connection
  }
  val taskRoute = topRoute as? MobileRoute.TaskChat
  val chatRouteReady = when (topRoute) {
    is MobileRoute.TaskChat -> topRoute.matchesConversation(connection.selectedConversationId, connection.taskConversationTaskId)
    is MobileRoute.SessionChat -> sessionChatConnection != null
    is MobileRoute.AutomationConversation -> isAutomationConversationChat &&
      connection.selectedConversationId == activeAutomationState.conversationId
    else -> true
  }
  val conversationId = activeChatConnection.selectedConversationId.takeIf { chatRouteReady }

  // Bridge external legacy HomeTab updates (used in instrumentation tests).
  var lastExternalTab by remember { mutableStateOf(selectedTab) }
  LaunchedEffect(selectedTab) {
    if (selectedTab != null && selectedTab != lastExternalTab) {
      lastExternalTab = selectedTab
      when (selectedTab) {
        HomeTab.Assistant -> navState.openPushTarget(PushNavTarget.AdaHome)
        HomeTab.Conversations -> navState.selectTab(MobileTab.Conversations)
        HomeTab.Tasks -> {
          navState.selectTab(MobileTab.More)
          if (navState.stackFor(MobileTab.More).lastOrNull() != MobileRoute.TasksBrowse) {
            navState.push(MobileRoute.TasksBrowse, MobileTab.More)
          }
        }
        HomeTab.Projects -> {
          navState.selectTab(MobileTab.More)
          if (navState.stackFor(MobileTab.More).lastOrNull() != MobileRoute.ProjectsBrowse) {
            navState.push(MobileRoute.ProjectsBrowse, MobileTab.More)
          }
        }
        HomeTab.Automations -> navState.selectTab(MobileTab.Automations)
        HomeTab.Notes -> navState.selectTab(MobileTab.Notes)
        HomeTab.Library -> navState.selectTab(MobileTab.Library)
        HomeTab.Capabilities -> navState.openSidebarTool(MobileRoute.Capabilities())
        HomeTab.Me -> navState.openSidebarTool(MobileRoute.Settings())
      }
    }
  }

  val inputVoicePermissionDeniedText = stringResource(R.string.voice_permission_denied)
  val voiceRecordError = stringResource(R.string.voice_record_error)
  val voiceContext = LocalContext.current
  val lifecycleOwner = LocalLifecycleOwner.current
  val voiceScope = rememberCoroutineScope()
  val currentSpeechFetch by rememberUpdatedState(onSpeechChunk)
  val reader = remember(gatewayId, connection.profile?.deviceId) {
    ReadAloudController(voiceContext, voiceScope) { text, language -> currentSpeechFetch(text, language) }
  }
  DisposableEffect(reader) { onDispose { reader.stop() } }
  val currentVoiceCreate by rememberUpdatedState(onCreateVoiceCall)
  val currentVoiceCancel by rememberUpdatedState(onCancelVoiceCall)
  val currentVoiceClarification by rememberUpdatedState(onVoiceClarification)
  val voiceCall = remember(gatewayId) {
    RealtimeVoiceController(voiceContext, voiceScope,
      { id -> currentVoiceCreate(id) }, { call -> currentVoiceCancel(call) },
      { id, version, action, answer -> currentVoiceClarification(id, version, action, answer) })
  }

  val voiceCallActive = isActiveVoicePhase(voiceCall.phase)
  var voiceForegroundActive by remember(voiceCall) { mutableStateOf(false) }
  LaunchedEffect(voiceCallActive) {
    if (voiceCallActive) {
      val isForeground = lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
      voiceForegroundActive = VoiceCallForegroundController.start(voiceContext, isForeground = isForeground)
    } else {
      VoiceCallForegroundController.stop(voiceContext)
      voiceForegroundActive = false
    }
  }
  LaunchedEffect(voiceCall) {
    try { awaitCancellation() }
    finally {
      VoiceCallForegroundController.stop(voiceContext)
      withContext(NonCancellable) { voiceCall.stop() }
    }
  }
  val inputVoice = remember(gatewayId, conversationId, activeTab, topRoute?.routeKey) {
    VoiceMemoRecorder(voiceContext)
  }
  var inputVoiceMode by remember(gatewayId, conversationId, activeTab, topRoute?.routeKey) {
    mutableStateOf(false)
  }
  var inputVoiceHeld by remember(inputVoice) { mutableStateOf(false) }
  var inputVoiceBusy by remember(inputVoice) { mutableStateOf(false) }
  val inputVoiceNotice = remember(inputVoice) { TransientComposerNotice(voiceScope) }
  val inputVoiceError = inputVoiceNotice.message
  val currentInputVoice by rememberUpdatedState(inputVoice)
  var permissionTarget by remember { mutableStateOf<VoiceMemoRecorder?>(null) }
  var inputVoiceDestination by remember(inputVoice) { mutableStateOf("send") }
  var inputVoiceRetryDestination by remember(inputVoice) { mutableStateOf("send") }
  var inputVoiceElapsed by remember(inputVoice) { mutableIntStateOf(0) }
  DisposableEffect(inputVoice) { onDispose { inputVoice.cancel(); inputVoiceNotice.clear() } }
  LaunchedEffect(inputVoiceHeld) {
    while (inputVoiceHeld) {
      inputVoiceElapsed = inputVoice.elapsedSeconds
      delay(250)
    }
  }
  val inputVoicePermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
    val target = permissionTarget
    permissionTarget = null
    if (target !== inputVoice) return@rememberLauncherForActivityResult
    if (granted) inputVoiceMode = true
    else inputVoiceNotice.show(inputVoicePermissionDeniedText)
  }
  val voiceFocusManager = LocalFocusManager.current
  DisposableEffect(lifecycleOwner, voiceCall, inputVoice) {
    val observer = LifecycleEventObserver { _, event ->
      if (event == Lifecycle.Event.ON_STOP) {
        permissionTarget = null; inputVoiceNotice.clear()
        onDismissComposerErrors(gatewayId, conversationId)
        val keepAliveInBackground = (voiceForegroundActive && VoiceCallForegroundController.running) ||
          voiceCall.pickingVisualMedia
        if (isActiveVoicePhase(voiceCall.phase) && !keepAliveInBackground) voiceCall.onBackground()
        if (inputVoice.phase != "idle") {
          inputVoice.cancel(); inputVoiceHeld = false
        }
      } else if (event == Lifecycle.Event.ON_START) {
        voiceScope.launch { voiceCall.onForeground() }
      }
    }
    lifecycleOwner.lifecycle.addObserver(observer)
    onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
  }
  var awaitingVoicePermission by remember(gatewayId) { mutableStateOf(false) }
  var startVoiceWhenConversationReady by remember(gatewayId) { mutableStateOf(false) }
  var activeVoiceConversationId by remember(gatewayId) { mutableStateOf<String?>(null) }
  var voicePermissionDenied by remember(gatewayId) { mutableStateOf(false) }
  val latestVoiceConversationId by rememberUpdatedState(conversationId)
  fun launchVoiceCall(id: String) {
    startVoiceWhenConversationReady = false
    MusicPlayback.pause()
    reader.stop()
    activeVoiceConversationId = id
    voiceScope.launch { voiceCall.start(id) }
  }
  val voicePermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
    awaitingVoicePermission = false
    if (granted) {
      val id = latestVoiceConversationId
      if (id != null) {
        launchVoiceCall(id)
      } else {
        startVoiceWhenConversationReady = true
        onCreateConversation()
      }
    } else {
      startVoiceWhenConversationReady = false
      voicePermissionDenied = true
    }
  }
  fun requestVoice() {
    voicePermissionDenied = false
    if (ContextCompat.checkSelfPermission(voiceContext, Manifest.permission.RECORD_AUDIO) !=
      PackageManager.PERMISSION_GRANTED) {
      awaitingVoicePermission = true
      voicePermission.launch(Manifest.permission.RECORD_AUDIO)
    } else {
      val id = latestVoiceConversationId
      if (id != null) {
        launchVoiceCall(id)
      } else {
        startVoiceWhenConversationReady = true
        onCreateConversation()
      }
    }
  }
  LaunchedEffect(startVoiceWhenConversationReady, conversationId) {
    if (!startVoiceWhenConversationReady) return@LaunchedEffect
    val id = conversationId ?: return@LaunchedEffect
    if (ContextCompat.checkSelfPermission(voiceContext, Manifest.permission.RECORD_AUDIO) !=
      PackageManager.PERMISSION_GRANTED) {
      startVoiceWhenConversationReady = false
      return@LaunchedEffect
    }
    launchVoiceCall(id)
  }

  var taskDetailsOpen by rememberSaveable(gatewayId, connection.taskConversationTaskId) { mutableStateOf(false) }
  var editingOverviewProfile by remember(gatewayId) { mutableStateOf(false) }
  var overviewMedia by remember(gatewayId) { mutableStateOf<MessagePreviewRequest?>(null) }
  val playback = MusicPlayback.state.collectAsStateWithLifecycle()
  val currentMusic by remember { derivedStateOf { playback.value?.track } }
  val activeMusic = currentMusic?.takeIf { it.gatewayId == gatewayId }
  var inlineMusicKey by remember(gatewayId) { mutableStateOf<String?>(null) }
  var musicPlayerOpen by rememberSaveable(gatewayId) { mutableStateOf(false) }
  val downloadMusic = rememberMusicDownload(generatedMediaAccess)
  LaunchedEffect(gatewayId, currentMusic?.gatewayId) {
    if (gatewayId != null && currentMusic?.gatewayId?.let { it != gatewayId } == true) MusicPlayback.stop()
  }
  var openingAutomation by remember(gatewayId) { mutableStateOf(false) }
  var openingProjectChat by remember(gatewayId) { mutableStateOf(false) }
  var openingOrdinaryDraft by remember(gatewayScope) { mutableStateOf(false) }

  var spaces by remember(gatewayScope) { mutableStateOf<List<ai.xopc.mobile.gateway.SpaceSummary>>(emptyList()) }
  var spacesLayout by remember(gatewayScope) { mutableStateOf(ai.xopc.mobile.gateway.SpacesLayout()) }
  var tabEditorRequest by remember(gatewayScope) { mutableStateOf<BottomTabEditorRequest?>(null) }
  val spacesScope = rememberCoroutineScope()
  var pendingToolQrScan by remember { mutableStateOf<Pair<String, (Result<String>) -> Unit>?>(null) }
  val refreshSpaces: suspend () -> Unit = {
    val profile = connection.profile
    val access = spacesAccess
    if (profile != null && access != null) {
      val fetchedSpaces = runCatching { access.listSpaces(profile) }.getOrNull()
      val fetchedLayout = runCatching { access.fetchLayout(profile) }.getOrNull()
      if (fetchedSpaces != null) spaces = fetchedSpaces
      if (fetchedLayout != null) spacesLayout = fetchedLayout
      val currentSpaces = fetchedSpaces ?: spaces
      val currentLayout = fetchedLayout ?: spacesLayout
      val pinnedIds = currentLayout.mobilePins.map { it.extensionId }.toSet()
      val targets = currentSpaces.filter { it.extensionId in pinnedIds && it.activeReleaseId != null }
      if (targets.isNotEmpty()) {
        val accountScope = "${profile.gatewayId}_${profile.deviceId}"
        val appContext = voiceContext.applicationContext
        spacesScope.launch(Dispatchers.IO) {
          val bundleCache = ai.xopc.mobile.gateway.SpaceBundleCache.shared(appContext)
          for (space in targets) {
            val releaseId = space.activeReleaseId ?: continue
            if (bundleCache.hasBundle(accountScope, space.extensionId, releaseId)) continue
            runCatching {
              val manifest = access.fetchBundle(profile, space.id, releaseId)
              bundleCache.store(manifest, accountScope)
            }
          }
        }
      }
    }
  }
  val applySpacesLayout: suspend (ai.xopc.mobile.gateway.SpacesLayout) -> Unit = { nextLayout ->
    val profile = connection.profile
    val access = spacesAccess
    val previousLayout = spacesLayout
    spacesLayout = nextLayout
    if (profile != null && access != null) {
      try {
        val synced = access.patchLayout(
          profile = profile,
          mobilePins = nextLayout.mobilePins,
          replacedMobileTabs = nextLayout.replacedMobileTabs,
          mobileTabOrder = nextLayout.mobileTabOrder,
        )
        spacesLayout = synced
      } catch (e: Throwable) {
        spacesLayout = previousLayout
        throw e
      }
    }
  }
  fun toggleSpaceBottomPin(space: ai.xopc.mobile.gateway.SpaceSummary) {
    val isPinned = spacesLayout.mobilePins.any { it.extensionId == space.extensionId }
    if (isPinned) {
      val next = BottomTabLayoutEditor.unpinSpace(spacesLayout, space.extensionId)
      spacesScope.launch { runCatching { applySpacesLayout(next) } }
      return
    }
    val installedIds = BottomTabLayoutEditor.installedExtensionIds(spaces)
    val activePinnedCount = spacesLayout.mobilePins.count { it.extensionId in installedIds }
    if (activePinnedCount >= BottomTabLayoutEditor.MAX_PINNED_SPACES) {
      tabEditorRequest = BottomTabEditorRequest(pendingExtensionId = space.extensionId)
      return
    }
    val next = BottomTabLayoutEditor.pinSpace(spacesLayout, space.extensionId)
    spacesScope.launch { runCatching { applySpacesLayout(next) } }
  }
  LaunchedEffect(
    gatewayScope,
    connection.profile?.gatewayId,
    connection.profile?.deviceId,
    connection.spacesSyncRevision,
    spacesAccess,
  ) {
    refreshSpaces()
  }
  val resolvedSpaceLayout = remember(spaces, spacesLayout) {
    ai.xopc.mobile.gateway.SpaceScheduleResolver.resolveMobileTabLayout(
      layout = spacesLayout,
      installedExtensionIds = BottomTabLayoutEditor.installedExtensionIds(spaces),
      preferFourCoreTabs = true,
    )
  }
  var savingMoreShortcut by remember { mutableStateOf(false) }
  fun replaceMoreShortcut(incoming: ReplaceableMobileTab, target: ReplaceableMobileTab) {
    if (savingMoreShortcut) return
    val next = BottomTabLayoutEditor.replaceShortcut(
      spacesLayout, resolvedSpaceLayout.visibleBottomTabs, incoming, target,
    ) ?: return
    savingMoreShortcut = true
    spacesScope.launch {
      try {
        applySpacesLayout(next)
      } catch (error: kotlinx.coroutines.CancellationException) {
        throw error
      } catch (_: Exception) {
        xopcShowToast(voiceContext, R.string.more_pin_failed)
      } finally {
        savingMoreShortcut = false
      }
    }
  }
  LaunchedEffect(resolvedSpaceLayout.visibleBottomTabs) {
    val pinnedIds = resolvedSpaceLayout.visibleBottomTabs
      .filterIsInstance<MobileTab.PinnedSpace>()
      .map { it.spaceId }
      .toSet()
    navState.setPinnedSpaceIds(pinnedIds)
  }
  MainToolBridgeEffect(
    navState = navState,
    appearanceMode = appearanceMode,
    colorScheme = colorScheme,
    language = language,
    visibleTabs = resolvedSpaceLayout.visibleBottomTabs,
    onAppearanceModeChange = onAppearanceModeChange,
    onColorSchemeChange = onColorSchemeChange,
    onOpenTabEditor = { tabEditorRequest = BottomTabEditorRequest() },
    getPendingQrScan = { pendingToolQrScan },
    setPendingQrScan = { pendingToolQrScan = it },
  )
  val latestGatewayScope by rememberUpdatedState(gatewayScope)
  val latestGateway by rememberUpdatedState(gatewayId)
  val latestConversation by rememberUpdatedState(conversationId)
  val latestProject by rememberUpdatedState(connection.progress.projectId)
  val tabStateHolder = rememberSaveableStateHolder()
  val sidebar = remember(gatewayId) { ChatSidebarState() }
  fun setSidebarOpen(open: Boolean) {
    sidebar.open = open
    navState.setSidebarOpen(open)
  }
  LaunchedEffect(navState.sidebarOpen) {
    if (sidebar.open != navState.sidebarOpen) sidebar.open = navState.sidebarOpen
  }

  fun syncChatForActiveDestination() {
    val route = navState.topRoute
    val tab = navState.selectedTab
    when {
      tab == MobileTab.Ada && route == null -> {
        val assistantId = connection.me.agent?.conversationId
        if (assistantId != null && connection.selectedConversationId != assistantId) {
          onRestoreConversation(assistantId)
        } else if (assistantId == null && isPaired && !connection.me.agentCreating) {
          onOpenAssistant()
        }
      }
      route is MobileRoute.SessionChat -> {
        val cid = route.effectiveConversationId
        if (cid != null && cid != "pending-draft" && connection.selectedConversationId != cid) {
          onRestoreConversation(cid)
        }
      }
      route is MobileRoute.ProjectChat -> {
        val cid = route.conversationId
        if (cid != null && connection.selectedConversationId != cid) {
          onSelectProjectConversation(cid, route.projectId)
        }
      }
      route is MobileRoute.AutomationSetupChat -> {
        val cid = route.conversationId
        if (cid != null && connection.selectedConversationId != cid) {
          onShowAutomationConfiguration(cid, "")
        }
      }
      route is MobileRoute.AutomationConversation -> {
        val autoState = connection.progress.takeIf { it.gatewayId == gatewayId }?.automations
        val matches = route.automationId == null || autoState?.selectedId == route.automationId
        val cid = autoState?.takeIf { matches && !it.conversationReadOnly }?.conversationId
        if (cid != null && connection.selectedConversationId != cid) {
          onShowAutomationConfiguration(cid, "")
        }
      }
    }
  }

  // Synchronize selectedConversationId whenever navigating between AdaRoot and L1 chat routes.
  LaunchedEffect(activeTab, topRoute, assistantConversationId) {
    syncChatForActiveDestination()
  }

  var taskOpenFailed by remember(gatewayScope, activeTab, taskRoute) { mutableStateOf(false) }
  var taskOpenAttempt by remember(gatewayScope, activeTab, taskRoute) { mutableIntStateOf(0) }
  LaunchedEffect(gatewayScope, activeTab, taskRoute, taskOpenAttempt) {
    if (gatewayScope == null || taskRoute == null || chatRouteReady) return@LaunchedEffect
    taskOpenFailed = false
    val conversation = taskRoute.conversationId
    if (conversation != null) {
      onRestoreTaskConversation(taskRoute.taskId, conversation)
      return@LaunchedEffect
    }
    try {
      val resolvedId = onResolveTaskConversation(taskRoute.taskId)
      coroutineContext.ensureActive()
      if (latestGatewayScope == gatewayScope && navState.selectedTab == activeTab && navState.topRoute == taskRoute) {
        navState.openTaskChat(taskRoute.taskId, conversationId = resolvedId)
      }
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      taskOpenFailed = true
    }
  }

  fun openConversationRoute(id: String, fallbackAgentId: String? = null, fallbackTitle: String? = null) {
    if (id == assistantConversationId) {
      navState.openPushTarget(PushNavTarget.AdaHome)
      onOpenAssistant()
    } else {
      navState.openOrdinaryChat(
        conversationId = id,
        agentId = connection.conversationSummary(id)?.agentId
          ?: fallbackAgentId?.takeIf(String::isNotBlank)
          ?: connection.defaultAgentId,
        title = connection.conversationSummary(id)?.title
          ?: fallbackTitle?.takeIf(String::isNotBlank),
      )
      onSelectConversation(id)
    }
  }

  var ordinaryDraftFailed by remember(gatewayScope) { mutableStateOf(false) }

  fun openNewOrdinaryDraft(fromRoot: Boolean = false, inheritCurrent: Boolean = false) {
    if (!isPaired || openingOrdinaryDraft || connection.creatingConversation) return
    openingOrdinaryDraft = true
    ordinaryDraftFailed = false
    val sourceTab = navState.selectedTab
    val sourceStack = navState.activeStack
    fun sourceIsCurrent() = latestGatewayScope == gatewayScope &&
      navState.selectedTab == sourceTab && navState.activeStack == sourceStack
    voiceScope.launch {
      try {
        val draftId = if (inheritCurrent && onCreateInChatDraft != null) {
          onCreateInChatDraft()
        } else {
          onCreateOrdinaryDraft()
        }
        if (sourceIsCurrent()) {
          val resolvedAgent = if (inheritCurrent) {
            connection.selectedAgentId.ifBlank { connection.defaultAgentId }
          } else {
            connection.defaultAgentId
          }
          navState.openOrdinaryChat(conversationId = draftId, agentId = resolvedAgent)
          onSelectConversation(draftId)
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        if (sourceIsCurrent()) {
          ordinaryDraftFailed = true
          if (!fromRoot) xopcShowToast(voiceContext, R.string.chat_create_error)
        }
      } finally {
        openingOrdinaryDraft = false
      }
    }
  }

  // Automatically replace a deleted / 404 active conversation with a fresh draft, and clean stale routes.
  var handledUnavailableRevision by remember(gatewayId) { mutableIntStateOf(connection.unavailableConversationRevision) }
  LaunchedEffect(connection.unavailableConversationRevision) {
    if (connection.unavailableConversationRevision > handledUnavailableRevision) {
      handledUnavailableRevision = connection.unavailableConversationRevision
      connection.unavailableConversationId?.let { missingId ->
        val wasCurrentVisible = conversationId == missingId ||
          (topRoute is MobileRoute.SessionChat && topRoute.effectiveConversationId == missingId) ||
          (topRoute is MobileRoute.ProjectChat && topRoute.conversationId == missingId)
        navState.onConversationDeletedOrMissing(missingId)
        if (wasCurrentVisible) {
          setSidebarOpen(false)
          openNewOrdinaryDraft(fromRoot = true)
        }
      }
    }
  }

  LaunchedEffect(activeTab, rawTopRoute, gatewayScope, preboundStartupDraftRoute?.conversationId) {
    if (isPaired && activeTab == MobileTab.Conversations && rawTopRoute == null) {
      if (preboundStartupDraftRoute != null) {
        navState.openOrdinaryChat(
          conversationId = preboundStartupDraftRoute.conversationId,
          agentId = preboundStartupDraftRoute.agentId,
          title = preboundStartupDraftRoute.title,
        )
      } else if (connection.rememberedLastConversation != null) {
        val last = connection.rememberedLastConversation
        navState.openOrdinaryChat(
          conversationId = last.id,
          agentId = last.agentId ?: connection.defaultAgentId,
          title = last.title,
        )
        onSelectConversation(last.id)
      } else {
        openNewOrdinaryDraft(fromRoot = true)
      }
    }
  }
  val cloudRuntime by CloudRuntimeStatus.state.collectAsStateWithLifecycle()
  val sidebarCloudProfile = remember(connection.gatewayProfiles, connection.profile) {
    connection.gatewayProfiles.firstOrNull { it.isCloud } ?: connection.profile?.takeIf { it.isCloud }
  }
  val sidebarUserDisplayName = remember(
    cloudRuntime.bootstrap?.displayName,
    sidebarCloudProfile?.cloudEmail,
    cloudRuntime.bootstrap?.email,
    connection.profile?.name,
  ) {
    resolveSidebarUserDisplayName(
      bootstrapDisplayName = cloudRuntime.bootstrap?.displayName,
      cloudProfileEmail = sidebarCloudProfile?.cloudEmail,
      bootstrapEmail = cloudRuntime.bootstrap?.email,
      profileName = connection.profile?.name,
    )
  }
  var connectAppsOpen by remember(gatewayScope) { mutableStateOf(false) }
  var connectAppsSummary by remember(gatewayScope) { mutableStateOf(ConnectAppsSummary()) }
  var connectAppsRefreshToken by remember(gatewayScope) { mutableIntStateOf(0) }
  var connectAppsLastLoadedAtMs by remember(gatewayScope) { mutableLongStateOf(0L) }
  val latestLoadCapabilities by rememberUpdatedState(onLoadCapabilities)
  val latestLoadCapabilityDevices by rememberUpdatedState(onLoadCapabilityDevices)
  fun requestConnectAppsRefresh(force: Boolean) {
    if (!isPaired || gatewayScope == null) return
    val nowMs = android.os.SystemClock.elapsedRealtime()
    val stale = !connectAppsSummary.loaded ||
      connectAppsSummary.failed ||
      connectAppsSummary.hasAnySourceFailure ||
      (nowMs - connectAppsLastLoadedAtMs) >= 30_000L
    if (force || (!connectAppsSummary.loading && stale)) {
      connectAppsRefreshToken++
    }
  }
  LaunchedEffect(isPaired, gatewayScope, language, connectAppsRefreshToken) {
    if (!isPaired || gatewayScope == null) {
      connectAppsSummary = ConnectAppsSummary()
      connectAppsLastLoadedAtMs = 0L
      return@LaunchedEffect
    }
    connectAppsSummary = connectAppsSummary.copy(
      loading = true,
      failed = false,
      connectorsFailed = false,
      devicesFailed = false,
    )
    suspend fun <T> safeFetch(block: suspend () -> T): Result<T> = try {
      Result.success(block())
    } catch (error: CancellationException) {
      throw error
    } catch (error: Exception) {
      Result.failure(error)
    }
    val (connRes, devRes) = coroutineScope {
      val connectorsDeferred = async { safeFetch { latestLoadCapabilities("connections") } }
      val devicesDeferred = async { safeFetch { latestLoadCapabilityDevices() } }
      connectorsDeferred.await() to devicesDeferred.await()
    }
    if (latestGatewayScope != gatewayScope) return@LaunchedEffect
    val anySuccess = connRes.isSuccess || devRes.isSuccess
    val connPage = connRes.getOrNull()
    val devicesVal = devRes.getOrNull()
    if (anySuccess) {
      connectAppsLastLoadedAtMs = android.os.SystemClock.elapsedRealtime()
    }
    connectAppsSummary = connectAppsSummary.copy(
      connectors = connPage?.items ?: connectAppsSummary.connectors,
      connectorsOrigin = connPage?.origin ?: connectAppsSummary.connectorsOrigin,
      devices = devicesVal ?: connectAppsSummary.devices,
      loading = false,
      loaded = connectAppsSummary.loaded || anySuccess,
      failed = !anySuccess && !connectAppsSummary.loaded,
      connectorsFailed = connPage == null || connPage.incomplete,
      devicesFailed = devRes.isFailure,
    )
  }
  LaunchedEffect(sidebar.open, gatewayScope) {
    if (isPaired && sidebar.open) {
      // Wait for the drawer settle spring to land so the refresh state update does not stutter mid-slide.
      snapshotFlow { sidebar.progress >= 0.995f && !sidebar.dragging }.first { it }
      onRefreshRecentConversations()
      requestConnectAppsRefresh(force = false)
    }
  }

  fun openTaskConversation(taskId: String) {
    navState.openTaskChat(taskId = taskId)
  }

  var spaceArrivalReloadTokens by remember(gatewayId) { mutableStateOf<Map<String, Int>>(emptyMap()) }

  fun openSpaceWithArrivalReload(targetId: String) {
    spaceArrivalReloadTokens = spaceArrivalReloadTokens + (targetId to ((spaceArrivalReloadTokens[targetId] ?: 0) + 1))
    navState.openSpace(targetId)
  }

  fun openExtensionNavigationPath(path: String) {
    val uri = android.net.Uri.parse("https://xopc.local$path")
    val segments = uri.pathSegments
    when (segments.firstOrNull()) {
      "tasks" -> {
        val taskId = uri.getQueryParameter("task")?.takeIf(String::isNotBlank)
          ?: segments.getOrNull(1)?.takeIf(String::isNotBlank)
        if (taskId != null) {
          openTaskConversation(taskId)
        } else {
          navState.openPushTarget(PushNavTarget.AdaHome)
          onOpenAssistant()
        }
      }
      "notes" -> {
        val noteId = segments.getOrNull(1)?.takeIf(String::isNotBlank)
        if (noteId != null) {
          onOpenNote(noteId)
          navState.push(MobileRoute.NoteDetail(noteId))
        } else if (MobileTab.Notes in resolvedSpaceLayout.visibleBottomTabs) {
          navState.selectTab(MobileTab.Notes)
        } else {
          navState.push(MobileRoute.NotesBrowse)
        }
      }
      "chat" -> {
        val chatId = uri.getQueryParameter("conversationId")?.takeIf(String::isNotBlank)
          ?: segments.getOrNull(1)?.takeIf(String::isNotBlank)
        if (chatId != null) {
          openConversationRoute(chatId)
        } else {
          navState.selectTab(MobileTab.Conversations)
        }
      }
      "projects" -> {
        navState.selectTab(MobileTab.Conversations)
      }
      "apps", "extensions" -> {
        val targetId = segments.getOrNull(1)
        if (!targetId.isNullOrBlank()) {
          navState.openSpace(targetId)
        } else {
          navState.push(MobileRoute.SpacesHub)
        }
      }
    }
  }

  fun openProjectChat(id: String, projectId: String) {
    navState.openProjectChat(projectId = projectId, conversationId = id, returnConversationId = connection.selectedConversationId)
    onSelectProjectConversation(id, projectId)
  }

  fun openAutomationConversationRoute(
    automationId: String? = null,
    runId: String? = null,
    openControlSheet: Boolean = false,
    prompt: String? = null,
  ) {
    val returnId = conversationId
    onOpenAutomationConversation(automationId, runId, prompt)
    navState.push(
      MobileRoute.AutomationConversation(
        automationId = automationId,
        runId = runId,
        openControlSheet = openControlSheet,
        returnConversationId = returnId,
      ),
    )
  }

  fun arrangeAutomation(projectId: String?, prompt: String) {
    if (gatewayId == null) return
    val base = prompt.trim().ifBlank { voiceContext.getString(R.string.assistant_overview_prefill_schedule) }
    val cleanProjectId = projectId?.trim()?.takeIf(String::isNotBlank)
    val isZh = voiceContext.resources.configuration.locales[0]?.language == "zh"
    val seeded = if (cleanProjectId != null) {
      if (isZh) "在项目「$cleanProjectId」下，$base" else "For project \"$cleanProjectId\", $base"
    } else base
    onCapabilitySetupChat(seeded, false)
  }

  var linkedMcp by remember(gatewayId, conversationId) { mutableStateOf<ConversationTarget?>(null) }
  MainGatewayChangeEffect(
    gatewayId = gatewayId,
    connection = connection,
    assistantConversationId = assistantConversationId,
    topRoute = topRoute,
    rawTopRoute = rawTopRoute,
    activeTab = activeTab,
    preboundStartupDraftRoute = preboundStartupDraftRoute,
    navState = navState,
    onCloseSidebar = { sidebar.open = false },
  )

  fun onRoutePopped(removed: MobileRoute) {
    tabStateHolder.removeState("${gatewayId}:${activeTab.key}:${removed.routeKey}")
    when (removed) {
      is MobileRoute.ShareCenter -> onCloseShares()
      is MobileRoute.AutomationSetupChat -> {
        if (removed.conversationId == connection.selectedConversationId) {
          removed.returnConversationId?.let(onRestoreConversation)
        }
        removed.projectId?.let(onOpenProgressProject)
      }
      is MobileRoute.AutomationConversation -> {
        val boundId = connection.progress.automations.conversationId
        val wasBound = (boundId != null && boundId == connection.selectedConversationId) ||
          connection.automationConfigurationChat
        onCloseAutomationConversation()
        if (wasBound) {
          val restoreId = removed.returnConversationId
            ?: connection.rememberedLastConversation?.id
            ?: assistantConversationId
          restoreId?.let(onRestoreConversation)
        }
        val returningToAutomationsList = (navState.selectedTab == MobileTab.Automations && navState.topRoute == null) ||
          navState.topRoute == MobileRoute.Automations
        if (!returningToAutomationsList) {
          onLoadAutomations()
        }
      }
      is MobileRoute.ProjectChat -> {
        if (removed.conversationId == connection.selectedConversationId) {
          removed.returnConversationId?.let(onRestoreConversation)
        }
        onOpenProgressProject(removed.projectId)
      }
      is MobileRoute.NoteEditor -> {
        removed.projectId?.takeIf { it == connection.progress.projectId }?.let(onOpenProgressProject)
      }
      else -> Unit
    }
    if (navState.topRoute == null && navState.selectedTab == MobileTab.Ada && selectedTab != null) {
      onSelectTab(HomeTab.Assistant)
    }
  }

  fun popCurrentRoute() {
    val current = navState.topRoute
    if (current is MobileRoute.Settings && current.section == "gateways" && connection.gatewayBusy) return
    if (current is MobileRoute.Settings && (current.section == "add" || current.section == "add-link") && (connection.pairing || pairingScanning)) return
    val removed = navState.pop() ?: return
    onRoutePopped(removed)
  }

  var lastNotesTabRefreshMs by remember(gatewayId) { mutableStateOf(0L) }
  LaunchedEffect(activeTab, topRoute, gatewayId, isPaired) {
    if (!isPaired) return@LaunchedEffect
    if (activeTab == MobileTab.Ada && topRoute == null) onLoadAssistant()
    if ((activeTab == MobileTab.Notes && topRoute == null) || topRoute == MobileRoute.NotesBrowse) {
      val nowMs = android.os.SystemClock.elapsedRealtime()
      val notesLoaded = connection.notes.gatewayId == gatewayId &&
        connection.notes.items.isNotEmpty() && !connection.notes.listError
      if (!notesLoaded || nowMs - lastNotesTabRefreshMs >= 15_000L) {
        lastNotesTabRefreshMs = nowMs
        onLoadNotes(connection.notes.search, connection.notes.status)
      }
    }
    if ((activeTab == MobileTab.Automations && topRoute == null) || topRoute == MobileRoute.Automations) {
      onLoadAutomations()
    }
    when (topRoute) {
      MobileRoute.TasksBrowse -> onRefreshProgressTasks()
      MobileRoute.ProjectsBrowse -> onLoadProgressProjects()
      is MobileRoute.Settings -> {
        if (topRoute.section == "gateways") onOpenGatewayProfiles()
        if (topRoute.section == "sharing") onLoadShares()
      }
      MobileRoute.ShareCenter -> onLoadShares()
      else -> Unit
    }
  }
  val latestClarificationRefresh by rememberUpdatedState(onRefreshClarification)
  val latestConnectionWaitRefresh by rememberUpdatedState(onRefreshConnectionWait)
  LaunchedEffect(isChatRoute, gatewayId, conversationId) {
    if (isChatRoute && isPaired && conversationId != null) {
      while (true) {
        latestConnectionWaitRefresh()
        latestClarificationRefresh()
        delay(5_000)
      }
    }
  }
  var assistantActionsOpen by remember(activeTab, topRoute?.routeKey, conversationId) { mutableStateOf(false) }
  var agentPickerOpen by remember(gatewayId, activeTab, topRoute?.routeKey, conversationId) { mutableStateOf(false) }
  var contextOpenModeRequest by remember(gatewayId, activeTab, topRoute?.routeKey, conversationId) { mutableStateOf<String?>(null) }
  var scheduleSheetRequest by remember(gatewayId, activeTab, topRoute?.routeKey, conversationId) {
    mutableStateOf<ChatScheduleSheetRequest?>(null)
  }
  var assistantIdeasSheetOpen by remember(activeTab, topRoute?.routeKey, conversationId) {
    mutableStateOf(false)
  }
  var pendingIdeaFocusRevision by remember(conversationId) { mutableIntStateOf(0) }
  var activeIdeaSlotSession by remember(conversationId) {
    mutableStateOf<AssistantIdeaSlotSession?>(null)
  }
  var assistantComposerValue by remember(conversationId) {
    mutableStateOf(TextFieldValue(activeChatConnection.draftText, selection = TextRange(activeChatConnection.draftText.length)))
  }
  val assistantComposerFocus = remember(conversationId) { FocusRequester() }
  var assistantComposerFocused by remember(conversationId) { mutableStateOf(false) }
  var assistantFocusRevision by remember(conversationId) { mutableIntStateOf(0) }
  var assistantReferenceKind by remember(gatewayId, conversationId) {
    mutableStateOf<String?>(null)
  }
  var assistantReferenceQuery by remember(gatewayId, conversationId) {
    mutableStateOf("")
  }
  val keyboardController = LocalSoftwareKeyboardController.current
  LaunchedEffect(assistantIdeasSheetOpen, pendingIdeaFocusRevision) {
    if (!assistantIdeasSheetOpen && pendingIdeaFocusRevision > 0) {
      androidx.compose.runtime.withFrameNanos { }
      runCatching { assistantComposerFocus.requestFocus() }
      keyboardController?.show()
    }
  }
  val currentTabState by rememberUpdatedState(activeTab)
  val currentComposerConnection by rememberUpdatedState(activeChatConnection)
  var restoreInputKeyboard by remember(inputVoice) { mutableStateOf(false) }
  LaunchedEffect(inputVoiceMode) {
    if (!inputVoiceMode && restoreInputKeyboard) {
      restoreInputKeyboard = false
      runCatching { assistantComposerFocus.requestFocus() }
      keyboardController?.show()
    }
    if (inputVoiceMode) {
      assistantActionsOpen = false
      voiceFocusManager.clearFocus(force = true)
      keyboardController?.hide()
    }
  }
  fun toggleInputVoice() {
    if (inputVoiceBusy || inputVoiceHeld || inputVoice.phase != "idle") return
    inputVoiceNotice.clear()
    if (inputVoiceMode) {
      restoreInputKeyboard = true
      inputVoiceMode = false
    } else if (ContextCompat.checkSelfPermission(voiceContext, Manifest.permission.RECORD_AUDIO) ==
      PackageManager.PERMISSION_GRANTED) {
      assistantActionsOpen = false
      voiceFocusManager.clearFocus(force = true)
      keyboardController?.hide()
      inputVoiceMode = true
    } else { permissionTarget = inputVoice; inputVoicePermission.launch(Manifest.permission.RECORD_AUDIO) }
  }
  fun deliverInputVoice(destination: String) {
    if (inputVoiceBusy || inputVoice.phase != "ready") return
    val targetTab = activeTab
    inputVoiceRetryDestination = destination
    inputVoiceNotice.clear()
    inputVoiceBusy = true
    voiceScope.launch {
      try {
        val (bytes, seconds) = withContext(Dispatchers.IO) { inputVoice.consume() }
        if (destination == "text") {
          val lang = when { language.startsWith("zh") -> "zh"; language.startsWith("en") -> "en"; else -> "" }
          val transcript = onTranscribeAudio(bytes, lang)
          if (inputVoice.phase != "ready" || !currentComposerConnection.matchesComposer(gatewayId, conversationId) || currentTabState != targetTab) return@launch
          val next = if (assistantComposerValue.text.isBlank()) transcript
            else assistantComposerValue.text + "\n" + transcript
          assistantComposerValue = TextFieldValue(next, selection = TextRange(next.length))
          onDraftChange(next)
          restoreInputKeyboard = true
          inputVoiceMode = false
        } else {
          if (inputVoice.phase != "ready" || !currentComposerConnection.matchesComposer(gatewayId, conversationId) || currentTabState != targetTab) return@launch
          onSendVoiceRecording(bytes, seconds)
        }
        inputVoice.cancel()
        inputVoiceNotice.clear()
      } catch (failure: Exception) {
        if (failure is CancellationException) throw failure
        if (currentInputVoice === inputVoice && inputVoice.phase == "ready")
          inputVoiceNotice.show(failure.message ?: voiceRecordError)
      } finally { inputVoiceBusy = false }
    }
  }
  fun startInputVoice(): Boolean {
    if (inputVoiceBusy || inputVoice.phase != "idle" || activeChatConnection.sending) return false
    reader.stop()
    inputVoiceNotice.clear(); inputVoiceDestination = "send"; inputVoiceElapsed = 0
    inputVoice.start()
    inputVoiceHeld = inputVoice.phase == "recording"
    if (!inputVoiceHeld) {
      inputVoiceNotice.show(inputVoice.error)
      inputVoice.cancel()
    }
    return inputVoiceHeld
  }
  fun finishInputVoice(destination: String) {
    if (!inputVoiceHeld) return
    inputVoiceHeld = false
    inputVoiceDestination = "send"
    if (destination == "cancel" || inputVoice.elapsedMilliseconds < 380) {
      inputVoiceNotice.clear(); inputVoice.cancel()
      return
    }
    inputVoice.stopRecording()
    if (inputVoice.phase != "ready") {
      inputVoiceNotice.show(inputVoice.error.ifBlank { voiceRecordError })
      inputVoice.cancel()
      return
    }
    deliverInputVoice(destination)
  }
  LaunchedEffect(inputVoiceElapsed, inputVoiceHeld) {
    if (inputVoiceHeld && inputVoiceElapsed >= 120) finishInputVoice(inputVoiceDestination)
  }
  val focusManager = LocalFocusManager.current
  val openMusicPlayer: () -> Unit = {
    focusManager.clearFocus(force = true)
    keyboardController?.hide()
    musicPlayerOpen = true
  }
  var messageSearchOpen by remember(gatewayId, conversationId, activeTab, topRoute?.routeKey) { mutableStateOf(false) }
  val mainDensity = LocalDensity.current
  val imeInsets = WindowInsets.ime
  val imeTargetInsets = WindowInsets.imeAnimationTarget
  val navBarInsets = WindowInsets.navigationBars
  val imeVisibleRaw = WindowInsets.isImeVisible
  val latestImeVisible by rememberUpdatedState(imeVisibleRaw)
  val imeVisible by remember(mainDensity, imeInsets) {
    derivedStateOf { shouldTreatImeAsOccupying(latestImeVisible, imeInsets.getBottom(mainDensity)) }
  }
  var rootTabDockHeightPx by remember { mutableIntStateOf(0) }
  var inlineComplianceHeightPx by remember { mutableIntStateOf(0) }
  var stableRootChatBottomInset by remember { mutableStateOf(0.dp) }
  var stableNonChatTabBottomInset by remember { mutableStateOf(0.dp) }
  var voiceExpanded by remember(voiceCall) { mutableStateOf(true) }
  val fullScreenOverlayActive = musicPlayerOpen || (voiceCall.phase != "idle" && voiceExpanded)
  val dockSearch = rememberTabDockSearch(gatewayScope, activeTab, topRoute, fullScreenOverlayActive)
  val showDockSearch = dockSearch.isVisible(isPaired && navState.isAtRoot, imeVisible, fullScreenOverlayActive)
  val rootTabBarEligible = isPaired && !dockSearch.anyOpen && navState.showBottomTabBar(
    imeVisible = false,
    fullScreenOverlayActive = fullScreenOverlayActive,
  )
  val showBottomTabBar = isPaired && !dockSearch.anyOpen && navState.showBottomTabBar(
    imeVisible = imeVisible,
    fullScreenOverlayActive = fullScreenOverlayActive,
  )
  val allowSidebarEdgeSwipe = isPaired &&
    navState.allowSidebarEdgeSwipe(fullScreenOverlayActive = fullScreenOverlayActive) &&
    !assistantActionsOpen && !messageSearchOpen && !inputVoiceHeld && !dockSearch.anyOpen
  val showOverview = topRoute is MobileRoute.AssistantOverview
  val showMusicMini = activeMusic != null &&
    (!isChatRoute || inlineMusicKey != activeMusic.key || activeMusic.conversationId != conversationId)
  val rootChatComposer = navState.isAtRoot &&
    (activeTab == MobileTab.Conversations || activeTab == MobileTab.Ada)
  val showBottomChrome = isPaired && isChatRoute && chatRouteReady && !showOverview &&
    (conversationId != null || !activeChatConnection.restoringHomeChat)
  LaunchedEffect(showBottomChrome) {
    if (!showBottomChrome) {
      inputVoiceNotice.clear(); inputVoice.cancel(); inputVoiceHeld = false; inputVoiceMode = false
      assistantActionsOpen = false
      focusManager.clearFocus(force = true)
      keyboardController?.hide()
    }
  }
  LaunchedEffect(conversationId, activeChatConnection.draftText) {
    if (assistantComposerValue.text != activeChatConnection.draftText) {
      val cursor = ai.xopc.mobile.gateway.ProactivityRepository.prefillCursorOffset(activeChatConnection.draftText)
      assistantComposerValue = TextFieldValue(activeChatConnection.draftText, selection = TextRange(cursor))
    }
  }
  LaunchedEffect(conversationId, assistantFocusRevision, showBottomChrome, inputVoiceMode) {
    if (assistantFocusRevision > 0 && isChatRoute && showBottomChrome && !inputVoiceMode) {
      assistantFocusRevision = 0
      runCatching { assistantComposerFocus.requestFocus() }
      keyboardController?.show()
    }
  }
  val focusConversationId = navState.composerFocusConversationId
  LaunchedEffect(focusConversationId, conversationId, showBottomChrome, inputVoiceMode) {
    if (focusConversationId != null && focusConversationId == conversationId && showBottomChrome && !inputVoiceMode) {
      androidx.compose.runtime.withFrameNanos { }
      if (assistantComposerFocus.requestFocus()) keyboardController?.show()
      navState.composerFocusConversationId = null
    }
  }
  LaunchedEffect(assistantReferenceKind, assistantReferenceQuery, gatewayId, conversationId) {
    val kind = assistantReferenceKind ?: return@LaunchedEffect
    if (kind == "file") return@LaunchedEffect
    if (assistantReferenceQuery.isNotEmpty()) delay(250)
    onLoadReferences(kind, assistantReferenceQuery)
  }
  val layoutDirection = LocalLayoutDirection.current
  val refreshAssistantUnread by rememberUpdatedState(onRefreshAssistantUnread)
  val updateUnreadViewingContext by rememberUpdatedState(onUpdateUnreadViewingContext)
  val canMarkAssistantRead = navState.shouldMarkAssistantRead(
    appInForeground = true,
    fullScreenOverlayActive = fullScreenOverlayActive || messageSearchOpen,
  )
  val assistantTranscript = activeChatConnection.historyTranscriptId?.takeIf {
    canMarkAssistantRead && !activeChatConnection.historyLoading && !activeChatConnection.chatError &&
      conversationId == assistantConversationId
  }
  val assistantLastSeq = if (assistantTranscript != null) activeChatConnection.historyLastSeq else null
  val canMarkOrdinaryRead = isChatRoute && conversationId != null && conversationId != assistantConversationId &&
    !sidebar.open && !fullScreenOverlayActive && !messageSearchOpen
  val ordinaryTranscript = activeChatConnection.historyTranscriptId?.takeIf {
    canMarkOrdinaryRead && !activeChatConnection.historyLoading && !activeChatConnection.chatError
  }
  val ordinaryLastSeq = if (ordinaryTranscript != null) activeChatConnection.historyLastSeq else null
  LaunchedEffect(assistantTranscript, ordinaryTranscript, conversationId, sidebar.open) {
    updateUnreadViewingContext(
      conversationId.takeIf { assistantTranscript != null },
      assistantTranscript,
      conversationId.takeIf { ordinaryTranscript != null },
      ordinaryTranscript,
    )
  }
  LaunchedEffect(connection.profile?.deviceId, gatewayId, sidebar.open, assistantTranscript, assistantLastSeq,
    ordinaryTranscript, ordinaryLastSeq, connection.realtimeStatus) {
    if (gatewayId == null) return@LaunchedEffect
    lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
      refreshAssistantUnread(gatewayId, conversationId.takeIf { assistantTranscript != null }, assistantTranscript)
      if (connection.realtimeStatus != "connected") {
        while (true) {
          delay(30_000)
          refreshAssistantUnread(gatewayId, conversationId.takeIf { assistantTranscript != null }, assistantTranscript)
        }
      }
    }
  }
  if (mobilePush != null) {
    MainMobilePushHandler(
      mobilePush = mobilePush,
      connection = connection,
      gatewayId = gatewayId,
      assistantConversationId = assistantConversationId,
      navState = navState,
      onActivateGateway = onActivateGateway,
      onCloseSidebar = { setSidebarOpen(false) },
      onOpenProgressTask = onOpenProgressTask,
      onOpenAssistant = onOpenAssistant,
      onSelectConversation = onSelectConversation,
      onOpenAutomationRun = { runId -> onOpenAutomationConversation(null, runId, null) },
      onOpenNote = onOpenNote,
    )
  }
  val closeKeyboard: () -> Unit = {
    assistantActionsOpen = false
    focusManager.clearFocus(force = true)
    keyboardController?.hide()
  }
  val openSidebar: () -> Unit = {
    dockSearch.close()
    assistantActionsOpen = false
    closeKeyboard()
    setSidebarOpen(true)
  }
  val openScheduleSheet: (ChatScheduleSheetRequest) -> Unit = { req ->
    assistantActionsOpen = false
    closeKeyboard()
    scheduleSheetRequest = req
    onRefreshChatSchedule(req.conversationId)
    onReloadAgents()
    onReloadModels()
  }
  val adaRunning = (connection.selectedConversationId == assistantConversationId &&
    (connection.activeRunId != null || connection.sending)) ||
    (connection.assistantChatSnapshot?.activeRunId != null)

  // Single unified BackHandler following strict 4-level priority:
  // 1. IME (handled by Android) / composer action panel / L2 overlays
  // 2. Sidebar drawer
  // 3. Active tab stack non-empty -> pop()
  // 4. Any tab root -> disabled (system exits/backgrounds app)
  val starterOverlayOpen = isChatRoute && starterDeckState.mode != ChatStarterDeckMode.COLLAPSED
  val hasTransientUi = assistantActionsOpen || messageSearchOpen || musicPlayerOpen ||
    linkedMcp != null || dockSearch.open || starterOverlayOpen || connectAppsOpen
  val canHandleBack = navState.canHandleBack(
    isPaired = isPaired,
    hasTransientUi = hasTransientUi,
    sidebarOpenOverride = sidebar.open,
  )
  val canPredictivePop = canHandleBack && !hasTransientUi && !sidebar.open && !navState.isAtRoot &&
    !(topRoute is MobileRoute.Settings &&
      ((topRoute.section == "gateways" && connection.gatewayBusy) ||
        ((topRoute.section == "add" || topRoute.section == "add-link") && (connection.pairing || pairingScanning))))
  var predictiveBackProgress by remember { mutableFloatStateOf(0f) }
  var predictiveBackFromRight by remember { mutableStateOf(false) }
  MainBackHandlerEffect(
    enabled = canHandleBack && !canPredictivePop,
    hasTransientUi = hasTransientUi,
    sidebarOpen = sidebar.open,
    topRoute = topRoute,
    gatewayBusy = connection.gatewayBusy,
    pairingBusy = connection.pairing || pairingScanning,
    onDismissTransientUi = {
      when {
        connectAppsOpen -> connectAppsOpen = false
        linkedMcp != null -> linkedMcp = null
        musicPlayerOpen -> musicPlayerOpen = false
        dockSearch.open -> dockSearch.close()
        messageSearchOpen -> messageSearchOpen = false
        assistantActionsOpen -> assistantActionsOpen = false
        starterOverlayOpen -> {
          if (starterDeckState.mode == ChatStarterDeckMode.FOCUSED) {
            val prefill = starterDeckState.focusedCard?.prefillPrompt
            if (prefill != null && assistantComposerValue.text == prefill) {
              assistantComposerValue = TextFieldValue("")
              onDraftChange("")
            }
            closeKeyboard()
            chatStarters?.returnToExpanded()
          } else {
            chatStarters?.collapse()
          }
        }
      }
    },
    onCloseSidebar = { setSidebarOpen(false) },
    onPopRoute = {
      when (val action = navState.handleBack(hasTransientUi = false)) {
        BackAction.ClosedSidebar -> setSidebarOpen(false)
        is BackAction.PoppedRoute -> onRoutePopped(action.route)
        BackAction.DismissTransientUi, BackAction.SystemBack -> Unit
      }
    },
  )
  MainPredictiveBackEffect(
    enabled = canPredictivePop,
    routeKey = topRoute?.routeKey,
    activeTab = activeTab,
    onProgress = { fromRight, progress ->
      predictiveBackFromRight = fromRight
      predictiveBackProgress = progress
    },
    onCommit = {
      when (val action = navState.handleBack(hasTransientUi = false)) {
        BackAction.ClosedSidebar -> setSidebarOpen(false)
        is BackAction.PoppedRoute -> onRoutePopped(action.route)
        BackAction.DismissTransientUi, BackAction.SystemBack -> Unit
      }
    },
  )
  var pendingExternalPairingLink by remember { mutableStateOf<String?>(null) }
  MainShortcutEffect(
    isPaired = isPaired,
    navState = navState,
    onDismissOverlays = {
      setSidebarOpen(false)
      connectAppsOpen = false
      dockSearch.close()
      assistantActionsOpen = false
      musicPlayerOpen = false
      linkedMcp = null
    },
    onOpenNewChat = { openNewOrdinaryDraft() },
    onExternalPairingLink = { link ->
      val trimmed = link.trim()
      if (trimmed.isNotEmpty()) {
        pendingExternalPairingLink = trimmed
      }
    },
  )
  pendingExternalPairingLink?.let { externalLink ->
    val displayTarget = remember(externalLink) {
      runCatching {
        val parsed = Uri.parse(externalLink)
        parsed.host?.takeIf(String::isNotBlank) ?: externalLink.take(120)
      }.getOrElse { externalLink.take(120) }
    }
    AlertDialog(
      onDismissRequest = { pendingExternalPairingLink = null },
      title = { Text("Connect to Gateway?") },
      text = {
        Text(
          "An external link requested pairing with a Gateway ($displayTarget). Only continue if you trust this link.",
        )
      },
      confirmButton = {
        TextButton(
          onClick = {
            pendingExternalPairingLink = null
            if (isPaired && topRoute != MobileRoute.Settings("add")) {
              navState.push(MobileRoute.Settings("add"))
            }
            onPair(externalLink)
          },
        ) {
          Text("Connect")
        }
      },
      dismissButton = {
        TextButton(onClick = { pendingExternalPairingLink = null }) {
          Text("Cancel")
        }
      },
    )
  }
  val unreadSwipeController = rememberUnreadSwipeClearController()
  MainUnreadSwipeCleanupEffect(
    controller = unreadSwipeController,
    showBottomTabBar = showBottomTabBar,
    sidebarOpen = sidebar.open,
    showBottomChrome = showBottomChrome,
    gatewayId = gatewayId,
  )
  DisposableEffect(lifecycleOwner, unreadSwipeController) {
    val observer = LifecycleEventObserver { _, event ->
      if (event == Lifecycle.Event.ON_PAUSE || event == Lifecycle.Event.ON_STOP) {
        unreadSwipeController.cancelAndReset()
      }
    }
    lifecycleOwner.lifecycle.addObserver(observer)
    onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
  }
  val clearUnreadFromTab: (MobileTab) -> Unit = { tab ->
    val res = voiceContext.resources
    val failMsg = res.getString(R.string.unread_swipe_clear_failed)
    when (tab) {
      MobileTab.Conversations -> {
        val count = connection.conversationUnreadTotal.coerceAtLeast(1)
        val successMsg = res.getQuantityString(R.plurals.unread_swipe_cleared_conversations, count, count)
        onClearConversationsUnread { ok ->
          xopcShowToast(voiceContext, if (ok) successMsg else failMsg)
        }
      }
      MobileTab.Ada -> {
        val assistantLabel = connection.me.agent?.displayName?.takeIf { it.isNotBlank() } ?: "Ada"
        val successMsg = res.getString(R.string.unread_swipe_cleared_assistant, assistantLabel)
        onClearAssistantUnread { ok ->
          xopcShowToast(voiceContext, if (ok) successMsg else failMsg)
        }
      }
      else -> Unit
    }
  }

  val floatingTabBarSlot: @Composable () -> Unit = {
    FloatingTabBar(
      selectedTab = activeTab,
      onSelectTab = { tab ->
        if (imeVisible || assistantActionsOpen || assistantComposerFocused) closeKeyboard()
        navState.selectTab(tab)
        syncChatForActiveDestination()
        onRememberChatTab(tab)
      },
      assistantAvatar = connection.me.agentAvatar,
      assistantAppearance = connection.me.agent?.appearance ?: "loopi",
      assistantUnread = connection.me.unreadCount,
      assistantActive = adaRunning || connection.adaActiveRun,
      assistantAvatarLoading = connection.me.agentAvatarLoading,
      conversationsUnread = connection.conversationUnreadTotal,
      conversationsActive = connection.conversationsActiveRunCount > 0,
      tabs = resolvedSpaceLayout.visibleBottomTabs,
      spaces = spaces,
      swipeClearController = unreadSwipeController,
      onClearUnread = clearUnreadFromTab,
      bottomFooter = if (showBottomChrome) {
        { ChatComplianceNotice(dockFooter = true) }
      } else null,
    )
  }

  Box(modifier = Modifier.fillMaxSize()) {
  MainScaffoldLayout(
    modifier = modifier,
    sidebar = sidebar,
    layoutDirection = layoutDirection,
    sidebarGestureEnabled = allowSidebarEdgeSwipe,
    onCloseKeyboard = closeKeyboard,
    onOpenSidebar = openSidebar,
    bottomBar = {
      val showNonChatMusic = !showBottomChrome && showMusicMini && !showOverview
      val showUnifiedBottomBar = showBottomChrome || showBottomTabBar || showDockSearch || showNonChatMusic
      if (showUnifiedBottomBar) Column(
        modifier = Modifier
          .fillMaxWidth()
          .then(
            if (showBottomChrome || showDockSearch) Modifier.dockBackdrop(MaterialTheme.colorScheme.background)
            else Modifier,
          )
          .then(if (showBottomChrome) Modifier.padding(top = ROOT_DOCK_TOP_PADDING) else Modifier),
      ) {
        if (showBottomChrome) {
          val cloudRuntime by CloudRuntimeStatus.state.collectAsStateWithLifecycle()
          val cloudBannerSuppressesNotice = connection.profile.isCloud &&
            (cloudRuntime.isWaking || cloudRuntime.insufficientCredits || cloudRuntime.inviteRequired)
          if (conversationId != null && !cloudBannerSuppressesNotice) ChatConnectionNotice(
            status = activeChatConnection.realtimeStatus,
            stage = activeChatConnection.realtimeNoticeStage,
            syncFailed = activeChatConnection.chatSyncError,
            onRetry = onRetryChatNetwork,
            transportPhase = activeChatConnection.transportPhase,
            blockedReason = activeChatConnection.blockedReason,
          )
          if (showMusicMini) MusicMiniPlayer(activeMusic, openMusicPlayer,
            Modifier.padding(horizontal = 12.dp).padding(bottom = 4.dp))
          if (conversationId != null) ConversationMcpAction(conversationId,
            activeChatConnection.sending || activeChatConnection.activeRunId != null, onCapabilityPanel)
          val activeClarification = activeChatConnection.clarification
          val activeSecretRequest = activeChatConnection.activeSecretRequest
          if (activeClarification != null) {
            ClarificationCard(
              activeClarification,
              activeChatConnection.clarificationBusy,
              activeChatConnection.clarificationError,
              onRespondToClarification,
              Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
            )
          } else if (activeSecretRequest != null) {
            SecretRequestCard(
              request = activeSecretRequest,
              submitting = activeChatConnection.secretRequestBusy,
              error = activeChatConnection.secretRequestError,
              onRespond = onRespondToSecretRequest,
              onClearError = onClearSecretRequestError,
              modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
            )
          } else {
            val dockLocaleIsZh = LocalConfiguration.current.locales[0]?.language == "zh"
            val isTaskChatBottom = topRoute is MobileRoute.TaskChat
            val isAutomationBottom = topRoute is MobileRoute.AutomationSetupChat ||
              topRoute is MobileRoute.AutomationConversation ||
              activeChatConnection.automationConfigurationChat
            val isAssistantBottom = activeChatConnection.me.agent?.let {
              it.state == "ready" && it.conversationId == activeChatConnection.selectedConversationId
            } == true
            val bottomContextStrip = if (!isAssistantBottom && !isTaskChatBottom && !isAutomationBottom) {
              chatContextStrip(activeChatConnection.context, activeChatConnection.projectWelcome?.projectName, isZh = dockLocaleIsZh)
            } else null
            val bottomSelectedSummary = activeChatConnection.conversationSummary(activeChatConnection.selectedConversationId)
            val showsDraftCollar = !rootChatComposer && !isAssistantBottom && !isTaskChatBottom && !isAutomationBottom &&
              bottomContextStrip == null &&
              (bottomSelectedSummary?.isLocalDraft == true) &&
              activeChatConnection.messages.isEmpty()
            val executionSession = activeChatConnection.selectedConversationId?.takeIf {
              !isAssistantBottom && !isAutomationBottom && bottomSelectedSummary?.isLocalDraft != true &&
                companionRequest != null
            }
            val companionJobsState = rememberCompanionJobsState(
              gatewayId = gatewayId,
              conversationId = executionSession,
              zh = dockLocaleIsZh,
              running = activeChatConnection.activeRunId != null,
              request = companionRequest,
            )
            val activeTaskRecord = if (isTaskChatBottom) {
              activeChatConnection.progress.detailTask?.takeIf { it.id == activeChatConnection.taskConversationTaskId }
            } else null
            val activeTaskStatusLower = activeTaskRecord?.displayStatus?.trim()?.lowercase().orEmpty()
            val taskChatNeedsAttention = activeTaskRecord?.needsUserAttention == true || activeTaskStatusLower in setOf("waiting_user", "failed")
            val canUseSideChat = sideChats != null && !isAssistantBottom && !isAutomationBottom &&
              bottomSelectedSummary?.isLocalDraft != true &&
              activeChatConnection.selectedConversationId != null
            val sessionSideChats = if (canUseSideChat) {
              sideChatState.itemsForParent(activeChatConnection.selectedConversationId)
            } else emptyList()
            val sideChatAttention = canUseSideChat && sideChatState.hasAttentionForParent(activeChatConnection.selectedConversationId)
            val starterContextBinding = starterDeckState.focusedContextBinding.takeIf {
              starterDeckState.mode == ChatStarterDeckMode.FOCUSED &&
                activeChatConnection.messages.isEmpty() &&
                activeChatConnection.activeRunId == null
            }
            val isAssistantColdStart = isAssistantBottom &&
              activeChatConnection.messages.isEmpty() &&
              !activeChatConnection.historyLoading
            val hasActiveIdeaSlots = isAssistantBottom &&
              activeIdeaSlotSession != null &&
              AssistantIdeasCatalog.hasSlots(assistantComposerValue.text)
            val showsAssistantIdeasCollar = isAssistantBottom &&
              !inputVoiceMode &&
              !assistantActionsOpen &&
              activeChatConnection.activeRunId == null &&
              !activeChatConnection.sending &&
              (hasActiveIdeaSlots || (!imeVisible && assistantComposerValue.text.isBlank()))
            val hasCollarContent = showsAssistantIdeasCollar ||
              (!isTaskChatBottom && (bottomContextStrip != null || showsDraftCollar)) ||
              companionJobsState.visible || sessionSideChats.isNotEmpty() || starterContextBinding != null
            val hasAttentionContext = hasActiveIdeaSlots ||
              bottomContextStrip?.needsAttention == true ||
              sideChatAttention || companionJobsState.needsAttention || starterContextBinding != null
            val showCollar = hasCollarContent && (!imeVisible || hasAttentionContext)
            fun applyAssistantIdea(item: AssistantIdeaItem, sendImmediately: Boolean) {
              assistantActionsOpen = false
              inputVoiceMode = false
              if (sendImmediately) {
                activeIdeaSlotSession = null
                closeKeyboard()
                if (!onSendSuggestion(item.prompt)) {
                  assistantComposerValue = TextFieldValue(item.prompt, selection = TextRange(item.prompt.length))
                  onDraftChange(item.prompt)
                  conversationId?.let { onSendMessage(it) }
                }
                return
              }
              val initialSlot = AssistantIdeasCatalog.initialSlotIndex(item.prompt)
              val caret = AssistantIdeasCatalog.caretOffset(item.prompt)
              assistantComposerValue = TextFieldValue(item.prompt, selection = TextRange(caret))
              onDraftChange(item.prompt)
              activeIdeaSlotSession = if (item.slots.isNotEmpty() && AssistantIdeasCatalog.hasSlots(item.prompt)) {
                AssistantIdeaSlotSession(item = item, slotIndex = initialSlot.coerceIn(0, item.slots.lastIndex))
              } else {
                null
              }
              assistantFocusRevision++
              pendingIdeaFocusRevision++
            }
            fun applyAssistantIdeaSlotOption(option: String) {
              val session = activeIdeaSlotSession ?: return
              val replaced = AssistantIdeasCatalog.replaceSlot(
                text = assistantComposerValue.text,
                slotIndex = session.slotIndex,
                value = option,
                totalSlots = session.item.slots.size,
              )
              assistantComposerValue = TextFieldValue(replaced.text, selection = TextRange(replaced.caretOffset))
              onDraftChange(replaced.text)
              activeIdeaSlotSession = replaced.nextSlotIndex?.let { nextIdx ->
                AssistantIdeaSlotSession(item = session.item, slotIndex = nextIdx)
              }
              runCatching { assistantComposerFocus.requestFocus() }
            }
            if (assistantIdeasSheetOpen && isAssistantBottom) {
              AssistantIdeasSheet(
                isZh = dockLocaleIsZh,
                isColdStart = isAssistantColdStart,
                onDismiss = { assistantIdeasSheetOpen = false },
                onPrefill = { item -> applyAssistantIdea(item, sendImmediately = false) },
                onDirectSend = { item -> applyAssistantIdea(item, sendImmediately = true) },
                onNavigate = { href ->
                  closeKeyboard()
                  val targetTab = href.substringAfter("/capabilities/", "").ifBlank { "connections" }
                  navState.push(MobileRoute.Capabilities(targetTab))
                },
              )
            }
            val showTaskTray = isTaskChatBottom && (!imeVisible || taskChatNeedsAttention)
            val canUseChatSchedule = !isTaskChatBottom && !isAutomationBottom &&
              bottomSelectedSummary?.isLocalDraft != true &&
              activeChatConnection.selectedConversationId != null
            if (canUseChatSchedule) {
              val scheduleConversationId = activeChatConnection.selectedConversationId
              ChatScheduleDock(
                conversationId = scheduleConversationId,
                state = activeChatConnection.chatScheduleState,
                busy = activeChatConnection.chatScheduleBusy,
                onOpenSheet = openScheduleSheet,
                onActivateDraft = { cid, sid -> onActivateChatScheduleDraft(cid, sid) },
                onCancelDraft = { cid, sid -> onCancelChatScheduleDraft(cid, sid) },
              )
            }
            ChatComposerContextDock(
              showsCollar = showCollar,
              showsTopTray = showTaskTray,
              topTray = if (isTaskChatBottom) {
                {
                  TaskChatActionTray(
                    task = activeTaskRecord,
                    fallbackStatus = activeChatConnection.context?.task?.status ?: activeChatConnection.taskWelcome?.status,
                    busy = activeChatConnection.progress.commandBusy || activeChatConnection.progress.editBusy,
                    onCommand = onProgressTaskCommand,
                    onOpenDetails = { closeKeyboard(); taskDetailsOpen = true },
                  )
                }
              } else null,
              chips = {
                if (isAssistantBottom && showsAssistantIdeasCollar) {
                  AssistantIdeasCollarChips(
                    isZh = dockLocaleIsZh,
                    isColdStart = isAssistantColdStart,
                    activeSlotSession = if (hasActiveIdeaSlots) activeIdeaSlotSession else null,
                    onOpenSheet = {
                      closeKeyboard()
                      assistantActionsOpen = false
                      assistantIdeasSheetOpen = true
                    },
                    onSelectSlotOption = { option -> applyAssistantIdeaSlotOption(option) },
                    onExitSlotSession = { activeIdeaSlotSession = null },
                  )
                }
                if (!isTaskChatBottom) {
                  if (bottomContextStrip != null) {
                    ChatContextStripBar(model = bottomContextStrip, onClick = {
                      closeKeyboard()
                      contextOpenModeRequest = "context"
                    })
                  } else if (showsDraftCollar) {
                    val draftAgentId = activeChatConnection.selectedAgentId.ifBlank {
                      bottomSelectedSummary.agentId.orEmpty().ifBlank { activeChatConnection.defaultAgentId }
                    }
                    val draftAgent = activeChatConnection.agents.firstOrNull { it.id == draftAgentId }
                    val draftAgentName = draftAgent?.let { agentDisplayName(it) }
                      ?: draftAgentId.ifBlank { if (dockLocaleIsZh) "主助理" else "Main" }
                    DraftQuickSetupChips(
                      agentAvatar = activeChatConnection.agentAvatars[draftAgentId],
                      agentAvatarRef = draftAgent?.avatar.orEmpty(),
                      agentId = draftAgentId,
                      agentName = draftAgentName,
                      modelLabel = null,
                      projectTitle = activeChatConnection.projectWelcome?.projectName,
                      isZh = dockLocaleIsZh,
                      onSelectAgent = { closeKeyboard(); agentPickerOpen = true },
                      onSelectModel = {},
                      onSelectProject = { closeKeyboard(); contextOpenModeRequest = "project" },
                    )
                  }
                }
                if (canUseSideChat) {
                  SideChatCollarChipsRow(
                    sideChats = sideChats,
                    sideChatState = sideChatState,
                    parentConversationId = activeChatConnection.selectedConversationId,
                    isZh = dockLocaleIsZh,
                    onBeforeOpen = { closeKeyboard() },
                    onOpenConversation = { cid, agentId, title -> openConversationRoute(cid, agentId, title) },
                  )
                }
                starterContextBinding?.let { binding ->
                  StarterContextCollarChip(
                    binding = binding,
                    onRemove = {
                      assistantActionsOpen = false
                      chatStarters?.clearFocusedContextBinding()
                    },
                  )
                }
                if (companionJobsState.visible) {
                  CompanionJobsButton(
                    state = companionJobsState,
                    zh = dockLocaleIsZh,
                    running = activeChatConnection.activeRunId != null,
                  )
                }
              },
              composer = {
                MainBottomSurface("assistant-bottom-surface", assistantActionsOpen) {
                  AssistantComposer(activeChatConnection, assistantComposerValue, { value ->
                    inputVoiceNotice.clear()
                    onDismissComposerErrors(gatewayId, conversationId)
                    assistantComposerValue = value
                    onDraftChange(value.text)
                    if (activeIdeaSlotSession != null && !AssistantIdeasCatalog.hasSlots(value.text)) {
                      activeIdeaSlotSession = null
                    }
                  }, assistantComposerFocus, assistantActionsOpen, { assistantActionsOpen = it },
                    onRemoveDraftRef, onRemoveDraftAttachment, onPreviewDraftImage, onPreviewDraftFile,
                    {
                      activeIdeaSlotSession = null
                      conversationId?.let { cid ->
                        chatStarters?.onSentFromFocusedCard(gatewayId)
                        onSendMessage(cid)
                      }
                    }, onStopRun,
                    inputVoiceMode, inputVoiceHeld, inputVoiceBusy, inputVoice.phase, inputVoiceError,
                    inputVoiceDestination, inputVoiceElapsed,
                    ::toggleInputVoice, onVoiceStart = ::startInputVoice, onVoiceMove = { dx, dy ->
                      inputVoiceDestination = voiceRecordingDestination(dx, dy, inputVoiceDestination)
                    }, onVoiceFinish = ::finishInputVoice, onVoiceCancel = {
                      inputVoice.cancel(); inputVoiceNotice.clear(); inputVoiceHeld = false
                    }, onVoiceRetry = { deliverInputVoice(inputVoiceRetryDestination) },
                    onDismissVoiceError = inputVoiceNotice::clear,
                    onDismissError = { onDismissComposerErrors(gatewayId, conversationId) },
                    onObserveSuggestion = onObserveSuggestion,
                    onLoadComposerPalette = onLoadComposerPalette, rootChat = rootChatComposer,
                    onFocusChange = { assistantComposerFocused = it },
                    onClearDraftReplyTo = { onSetDraftReplyTo(null) })
                  val panelMotionAllowed = rememberMotionAllowed()
                  AnimatedVisibility(visible = assistantActionsOpen,
                    enter = xopcExpandPanelEnter(panelMotionAllowed, Alignment.Bottom),
                    exit = xopcExpandPanelExit(panelMotionAllowed, Alignment.Bottom), label = "assistant-actions") {
                    val showingAssistantVoiceHeader = activeChatConnection.me.agent?.let {
                      it.state == "ready" && it.conversationId == activeChatConnection.selectedConversationId
                    } == true
                    AssistantActionPanel(
                      canSwitchAgent = topRoute !is MobileRoute.AutomationSetupChat &&
                        topRoute !is MobileRoute.AutomationConversation &&
                        topRoute !is MobileRoute.TaskChat && !isAdaRoot,
                      onOpenAgentPicker = {
                        assistantActionsOpen = false
                        agentPickerOpen = true
                      },
                      showsSchedule = canUseChatSchedule,
                      onOpenSchedule = {
                        assistantActionsOpen = false
                        activeChatConnection.selectedConversationId?.let { cid ->
                          openScheduleSheet(ChatScheduleSheetRequest(conversationId = cid))
                        }
                      },
                      showsSideChat = canUseSideChat,
                      onOpenSideChat = {
                        assistantActionsOpen = false
                        closeKeyboard()
                        activeChatConnection.selectedConversationId?.let { cid ->
                          sideChats?.createAndOpen(cid)
                        }
                      },
                      showsVoiceCall = !showingAssistantVoiceHeader &&
                        topRoute !is MobileRoute.AutomationSetupChat &&
                        topRoute !is MobileRoute.AutomationConversation &&
                        topRoute !is MobileRoute.TaskChat,
                      canStartVoiceCall = voiceCall.phase == "idle" &&
                        !awaitingVoicePermission && !startVoiceWhenConversationReady &&
                        !activeChatConnection.creatingConversation &&
                        activeChatConnection.selectedConversationId != null && !activeChatConnection.sending,
                      onStartVoiceCall = {
                        assistantActionsOpen = false
                        closeKeyboard()
                        requestVoice()
                      },
                      canReference = !activeChatConnection.sending,
                      canPick = !activeChatConnection.sending && !activeChatConnection.attachmentLoading &&
                        conversationId != null && conversationId == connection.selectedConversationId &&
                        activeChatConnection.draftAttachments.size < ChatAttachmentStore.MAX_ATTACHMENTS,
                      onPick = { kind ->
                        assistantActionsOpen = false
                        conversationId?.let { target ->
                          onPickDraftAttachment(kind, target,
                            ChatAttachmentStore.MAX_ATTACHMENTS - activeChatConnection.draftAttachments.size)
                        }
                      }, onOpenReference = { kind ->
                        assistantActionsOpen = false
                        assistantReferenceQuery = ""
                        assistantReferenceKind = kind
                      })
                  }
                }
              },
            )
          }
        } else if (showDockSearch || showNonChatMusic) {
          Column(
            modifier = Modifier.fillMaxWidth(),
            horizontalAlignment = Alignment.CenterHorizontally,
          ) {
            if (showNonChatMusic) {
              MusicMiniPlayer(
                activeMusic,
                openMusicPlayer,
                if (showBottomTabBar || showDockSearch) {
                  Modifier.padding(horizontal = 12.dp).padding(top = 4.dp, bottom = 4.dp)
                } else {
                  Modifier.navigationBarsPadding().padding(horizontal = 12.dp, vertical = 7.dp)
                },
              )
            }
            if (showDockSearch) dockSearch.Content()
          }
        }
        // Keep FloatingTabBar in a single stable composition slot across chat and non-chat
        // tabs so its pill Animatable glides smoothly without unmounting/remounting.
        if (showBottomTabBar) {
          val tabBarAlpha = remember { androidx.compose.animation.core.Animatable(1f) }
          val tabBarMotionAllowed = rememberMotionAllowed()
          LaunchedEffect(Unit) {
            if (tabBarMotionAllowed) {
              tabBarAlpha.snapTo(0f)
              tabBarAlpha.animateTo(
                1f,
                androidx.compose.animation.core.tween(
                  durationMillis = XopcMotionTokens.MicroMs,
                  easing = XopcMotionTokens.StandardEasing,
                ),
              )
            }
          }
          Column(
            modifier = Modifier
              .fillMaxWidth()
              .graphicsLayer { alpha = tabBarAlpha.value }
              .onSizeChanged { size ->
                if (showBottomChrome && size.height > 0) rootTabDockHeightPx = size.height
              },
          ) {
            if (showBottomChrome) {
              Spacer(
                Modifier
                  .fillMaxWidth()
                  .height(if (rootChatComposer) ROOT_DOCK_TAB_SPACING else FLOATING_TAB_BAR_COMPOSER_GAP),
              )
            }
            floatingTabBarSlot()
          }
        } else if (showBottomChrome) {
          ChatComplianceNotice(
            modifier = Modifier.onSizeChanged { size ->
              inlineComplianceHeightPx = size.height
            },
          )
          val keyboardSpacingPx = with(mainDensity) {
            if (rootChatComposer && imeVisible) ROOT_DOCK_KEYBOARD_SPACING.roundToPx() else 0
          }
          Spacer(
            Modifier
              .fillMaxWidth()
              .layout { measurable, constraints ->
                val imeBottomPx = imeInsets.getBottom(this)
                val imeAnimating = imeTargetInsets.getBottom(this) != imeBottomPx
                val targetHeight = computeRootDockImeSpacerHeightPx(
                  imeBottomPx = imeBottomPx,
                  navBarBottomPx = navBarInsets.getBottom(this),
                  tabDockHeightPx = (rootTabDockHeightPx - inlineComplianceHeightPx).coerceAtLeast(0),
                  keyboardSpacingPx = keyboardSpacingPx,
                  imeAnimating = imeAnimating,
                  bridgeTabDock = rootTabBarEligible,
                ).coerceIn(constraints.minHeight, constraints.maxHeight)
                val placeable = measurable.measure(
                  constraints.copy(minHeight = targetHeight, maxHeight = targetHeight),
                )
                layout(placeable.width, placeable.height) {
                  placeable.place(0, 0)
                }
              }
              .testTag("bottom-content-mask"),
          )
        }
      }
    },
    page = { insets, sidebarGesture ->
    val readingPositionStore = rememberChatReadingPositionStore(connection.profile?.gatewayId,
      connection.profile?.deviceId)
    val currentBottomInset = insets.calculateBottomPadding()
    if (showBottomTabBar && showBottomChrome && currentBottomInset > 0.dp) {
      stableRootChatBottomInset = currentBottomInset
    }
    if (showBottomTabBar && !showBottomChrome && currentBottomInset > 0.dp) {
      stableNonChatTabBottomInset = currentBottomInset
    }
    val rootInsets = if (showBottomChrome) PaddingValues(
      start = insets.calculateLeftPadding(layoutDirection),
      top = if (isChatRoute) 0.dp else insets.calculateTopPadding(),
      end = insets.calculateRightPadding(layoutDirection)) else insets
    val tabRootInsets = PaddingValues(
      start = insets.calculateLeftPadding(layoutDirection),
      top = insets.calculateTopPadding(),
      end = insets.calculateRightPadding(layoutDirection),
    )
    val tabBottomChromeInset = when {
      showBottomTabBar || showDockSearch -> currentBottomInset
      !navState.isAtRoot && !imeVisible && !fullScreenOverlayActive && stableNonChatTabBottomInset > 0.dp ->
        stableNonChatTabBottomInset
      else -> 0.dp
    }
    val allowUnpairedRoute = topRoute is MobileRoute.Settings || topRoute is MobileRoute.AboutYou ||
      topRoute is MobileRoute.UserGoals || topRoute is MobileRoute.ShareCenter
    val rootCloudRuntime by CloudRuntimeStatus.state.collectAsStateWithLifecycle()
    val cloudInviteGateActive = isPaired && connection.profile.isCloud && rootCloudRuntime.inviteRequired && !allowUnpairedRoute
    if (cloudInviteGateActive) {
      CloudInviteGateScreen(
        profile = connection.profile,
        insets = insets,
        onOpenGateways = { navState.push(MobileRoute.Settings("gateways")) },
        modifier = Modifier.fillMaxSize(),
      )
    } else if (!isPaired && !allowUnpairedRoute) {
      if (connection.restoring && connection.confirmationCode == null) {
        Box(
          modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .testTag("startup-splash"),
          contentAlignment = Alignment.Center,
        ) {
          Image(
            painter = painterResource(R.drawable.brand_mark),
            contentDescription = null,
            modifier = Modifier.size(72.dp),
          )
        }
      } else {
        PairingScreen(
          title = stringResource(R.string.onboarding_welcome_title),
          connection = connection,
          onPair = onPair,
          onCancelPairing = onCancelPairing,
          onScanPairing = onScanPairing,
          scanning = pairingScanning,
          scanError = pairingScanError,
          insets = insets,
          onSettings = { navState.push(MobileRoute.Settings()) },
          startMode = PairingStartMode.Welcome,
          hasCloudAccount = connection.gatewayProfiles.any { it.isCloud },
        )
      }
    } else {
      // Keep visited top-level tabs alive in Composition (bounded to visible bottom tabs + active tab)
      // so switching tabs is a 0ms visibility swap without unmounting lists, chat streams, or WebViews.
      var visitedTabs by remember(gatewayId) { mutableStateOf(listOf(activeTab)) }
      LaunchedEffect(gatewayId, activeTab) {
        if (activeTab !in visitedTabs) {
          visitedTabs = visitedTabs + activeTab
        }
      }
      val visibleTabSet = remember(resolvedSpaceLayout.visibleBottomTabs) {
        resolvedSpaceLayout.visibleBottomTabs.toSet()
      }
      val keepAliveTabs = remember(visitedTabs, visibleTabSet, activeTab) {
        val kept = visitedTabs.filter { it == activeTab || it in visibleTabSet }
        if (activeTab in kept) kept else kept + activeTab
      }
      val pageMotionAllowed = rememberMotionAllowed()
      Box(modifier = Modifier.fillMaxSize()) {
      for (slotTab in keepAliveTabs) {
      key(slotTab.key) {
      val isTabActive = slotTab == activeTab
      val slotStack = navState.stackFor(slotTab)
      val slotRawTopRoute = slotStack.lastOrNull()
      val slotTopRoute = slotRawTopRoute ?: if (slotTab == MobileTab.Conversations) preboundStartupDraftRoute else null
      val isConversationsRootChat = slotTab == MobileTab.Conversations &&
        (slotRawTopRoute == null || (slotStack.singleOrNull() is MobileRoute.SessionChat))
      val renderKey = when {
        isConversationsRootChat -> "${gatewayId}:root:conversations"
        slotTopRoute == null -> "${gatewayId}:root:${slotTab.key}"
        else -> "${gatewayId}:${slotTab.key}:${slotTopRoute.routeKey}"
      }
      val routeDepth = if (isConversationsRootChat || slotTopRoute == null) 0 else slotStack.size
      Box(
        modifier = Modifier
          .fillMaxSize()
          .layout { measurable, constraints ->
            val placeable = measurable.measure(constraints)
            layout(placeable.width, placeable.height) {
              if (isTabActive) {
                placeable.place(0, 0)
              }
            }
          },
      ) {
      AnimatedContent(
        targetState = MainRenderTarget(renderKey, slotTab, slotTopRoute, routeDepth),
        modifier = Modifier.graphicsLayer {
          if (isTabActive && predictiveBackProgress > 0f && pageMotionAllowed) {
            val scale = 1f - predictiveBackProgress * 0.06f
            val direction = if (predictiveBackFromRight) -1f else 1f
            scaleX = scale
            scaleY = scale
            translationX = direction * size.width * predictiveBackProgress * 0.14f
          }
        },
        transitionSpec = {
          when {
            targetState.tab == initialState.tab && targetState.depth > initialState.depth ->
              xopcPushTransition(pageMotionAllowed)
            targetState.tab == initialState.tab && targetState.depth < initialState.depth ->
              xopcPopTransition(pageMotionAllowed)
            else -> xopcTabSwitchTransition()
          }
        },
        contentKey = { it.stateKey },
        label = "main-destination-${slotTab.key}",
      ) { target ->
        tabStateHolder.SaveableStateProvider(target.stateKey) {
          val route = target.route
          @Composable
          fun renderChatSurface(
            chatConn: ConnectionUiState,
            isAdaRootSurface: Boolean,
            sessionChatRoute: MobileRoute.SessionChat? = null,
            isOrdinaryRootSurface: Boolean = false,
            taskChatRoute: MobileRoute.TaskChat? = null,
            projectChatRoute: MobileRoute.ProjectChat? = null,
            automationSetupRoute: MobileRoute.AutomationSetupChat? = null,
            automationConversationRoute: MobileRoute.AutomationConversation? = null,
            automationStateOverride: AutomationUiState? = null,
            automationHeader: (@Composable () -> Unit)? = null,
            onOpenAutomationSheet: ((String?) -> Unit)? = null,
            onRepairAutomationRun: ((ai.xopc.mobile.gateway.AutomationRunSummary) -> Unit)? = null,
          ) {
            val resolvedAutomationState = automationStateOverride ?: activeAutomationState
            val surfaceConversationId = sessionChatRoute?.effectiveConversationId
              ?: projectChatRoute?.conversationId
              ?: automationSetupRoute?.conversationId
              ?: automationConversationRoute?.let { resolvedAutomationState.conversationId }
              ?: chatConn.selectedConversationId
            val surfaceReadingPosition = remember(readingPositionStore, surfaceConversationId) {
              readingPositionStore.positionFor(surfaceConversationId)
            }
            val surfaceBottomChromeInsets = if ((isAdaRootSurface || isOrdinaryRootSurface) &&
              !imeVisible && !fullScreenOverlayActive && !showBottomTabBar && stableRootChatBottomInset > 0.dp
            ) {
              PaddingValues(
                start = insets.calculateLeftPadding(layoutDirection),
                top = insets.calculateTopPadding(),
                end = insets.calculateRightPadding(layoutDirection),
                bottom = stableRootChatBottomInset,
              )
            } else {
              insets
            }
            AssistantScreen(
              connection = chatConn,
                readingPosition = surfaceReadingPosition,
                insets = rootInsets,
                bottomChromeInsets = surfaceBottomChromeInsets,
                onRetryConversation = onRetryConversation,
                onCreateConversation = {
                  openNewOrdinaryDraft(inheritCurrent = !isAdaRootSurface && taskChatRoute == null && automationSetupRoute == null)
                },
                onLoadOlderHistory = onLoadOlderHistory,
                onLoadReferences = onLoadReferences,
                onAddDraftRef = onAddDraftRef,
                onSessionFileContent = onNoteFileContent,
                onRetryPendingInput = onRetryPendingInput,
                onRetryQueuedInput = onRetryQueuedInput,
                onStopRun = onStopRun,
                onReloadModels = onReloadModels,
                onSelectModel = onSelectModel,
                onSelectThinking = onSelectThinking,
                onSelectServiceTier = onSelectServiceTier,
                approvalPolicyActions = approvalPolicyActions,
                onReloadAgents = onReloadAgents,
                onSwitchAgent = onSwitchAgent,
                onSwitchAgentInProject = onSwitchAgentInProject,
                onHandoffAgent = onHandoffAgent,
                onClearHandoffError = onClearHandoffError,
                onReloadContext = onReloadContext,
                onLoadContextPanel = onLoadContextPanel,
                onSetContextDirectory = onSetContextDirectory,
                onAddContextFile = onAddContextFile,
                onCreateContextConversation = onCreateContextConversation,
                onRefreshClarification = onRefreshClarification,
                onRespondToClarification = onRespondToClarification,
                onRefreshConnectionWait = onRefreshConnectionWait,
                onConnectionWaitAction = onConnectionWaitAction,
                onCopyMessageText = onCopyMessageText,
                onSaveMessageAsNote = onSaveMessageAsNote,
                memoryRepository = memoryRepository,
                onOpenMemoryDoc = { docId -> navState.push(MobileRoute.AboutYou(itemId = docId)) },
                onQuoteMessage = { replyTo ->
                  if (inputVoiceMode) {
                    restoreInputKeyboard = true
                    inputVoiceMode = false
                  }
                  inputVoiceNotice.clear()
                  assistantActionsOpen = false
                  onSetDraftReplyTo(replyTo)
                  assistantFocusRevision++
                },
                onAskInSideChat = sideChatAskSelection(
                  sideChats,
                  activeChatConnection.selectedConversationId,
                  activeChatConnection.conversationSummary(activeChatConnection.selectedConversationId)?.isLocalDraft == true,
                  closeKeyboard,
                ),
                onReuseMessage = onReuseMessage,
                onRegenerateMessage = onRegenerateMessage,
                onLoadMessageMedia = onLoadMessageMedia,
                messageMediaStreaming = messageMediaStreaming,
                reader = reader,
                onOpenMessageTarget = { msgTarget ->
                  when (msgTarget.kind) {
                    "note" -> { onOpenNote(msgTarget.id); navState.push(MobileRoute.NoteDetail(msgTarget.id)) }
                    "tasks" -> navState.push(MobileRoute.TasksBrowse)
                    "task" -> openTaskConversation(msgTarget.id)
                    "task-detail" -> { onOpenProgressTask(msgTarget.id); navState.openTaskDetail(msgTarget.id) }
                    "project" -> { onOpenProgressProject(msgTarget.id); navState.push(MobileRoute.ProjectDetail(msgTarget.id)) }
                    "automation" -> openAutomationConversationRoute(automationId = msgTarget.id)
                    "automation-run" -> openAutomationConversationRoute(runId = msgTarget.id)
                    "mcp-setup" -> linkedMcp = msgTarget
                    "session" -> if (msgTarget.id != chatConn.selectedConversationId) {
                      val summary = connection.conversationSummary(msgTarget.id)
                      navState.push(MobileRoute.SessionChat(conversationId = msgTarget.id,
                        agentId = summary?.agentId ?: connection.defaultAgentId, title = summary?.title))
                    }
                    "user_assertion" -> {
                      navState.push(MobileRoute.AboutYou())
                    }
                    "capabilities" -> navState.push(MobileRoute.Capabilities(msgTarget.id.ifEmpty { null }))
                    "settings" -> navState.push(MobileRoute.Settings(section = msgTarget.id.ifEmpty { null }))
                  }
                },
                onComposerValueChange = { value ->
                  assistantComposerValue = value
                  onDraftChange(value.text)
                },
                canShowNextTurnSuggestion = assistantComposerValue.text.isEmpty() &&
                  assistantComposerValue.composition == null &&
                  !inputVoiceMode && !assistantActionsOpen,
                onSendSuggestion = onSendSuggestion,
                onFocusDraft = { assistantFocusRevision++ },
                composerHasText = assistantComposerValue.text.isNotBlank(),
                composerFocused = assistantComposerFocused,
                onClearUnchangedStarterDraft = { prefill ->
                  if (assistantComposerValue.text == prefill) {
                    assistantComposerValue = TextFieldValue("")
                    onDraftChange("")
                  }
                },
                referenceKind = assistantReferenceKind,
                onReferenceKindChange = { assistantReferenceKind = it },
                referenceQuery = assistantReferenceQuery,
                onReferenceQueryChange = { assistantReferenceQuery = it },
                agentPickerOpen = isTabActive && agentPickerOpen,
                onAgentPickerOpenChange = { agentPickerOpen = it },
                contextOpenModeRequest = contextOpenModeRequest.takeIf { isTabActive },
                onContextOpenModeConsumed = { contextOpenModeRequest = null },
                onOpenScheduleSheet = openScheduleSheet,
                onActivateChatScheduleDraft = { cid, sid -> onActivateChatScheduleDraft(cid, sid) },
                onCancelChatScheduleDraft = { cid, sid -> onCancelChatScheduleDraft(cid, sid) },
                onActionsOpenChange = { assistantActionsOpen = it },
                onShareConversation = onBeginConversationShare,
                messageSearchOpen = isTabActive && messageSearchOpen,
                onMessageSearchOpenChange = { messageSearchOpen = it },
                onOpenSidebar = openSidebar,
                onRetryHomeChat = onOpenAssistant,
                onCloseAutomationConfiguration = {
                  closeKeyboard()
                  popCurrentRoute()
                },
                onCloseProjectChat = if (projectChatRoute != null) {
                  { closeKeyboard(); popCurrentRoute() }
                } else null,
                onOpenAssistantOverview = {
                  closeKeyboard()
                  val allowsShare = chatConn.messages.any { it.role == "user" || it.role == "assistant" }
                  navState.push(MobileRoute.AssistantOverview(allowsConversationSharing = allowsShare))
                },
                assistantOverviewAccess = assistantOverviewAccess,
                onOpenAssistantTask = { taskId ->
                  closeKeyboard()
                  openTaskConversation(taskId)
                },
                sidebarGesture = if (isAdaRootSurface || isOrdinaryRootSurface) sidebarGesture else Modifier,
                canStartVoiceCall = voiceCall.phase == "idle" &&
                  !awaitingVoicePermission && !startVoiceWhenConversationReady &&
                  !chatConn.creatingConversation && chatConn.selectedConversationId != null && !chatConn.sending,
                voiceBusy = voiceCall.phase != "idle" || inputVoice.phase != "idle",
                onStartVoiceCall = {
                  assistantActionsOpen = false
                  requestVoice()
                },
                generatedMediaAccess = generatedMediaAccess,
                activeMusic = activeMusic,
                onInlineMusic = { if (isTabActive) inlineMusicKey = it },
                onExpandMusic = openMusicPlayer,
                isAdaRoot = isAdaRootSurface,
                scrollToTopRevision = if (isAdaRootSurface) navState.scrollToTopRevision(MobileTab.Ada) else 0,
                onBackFromChat = if (sessionChatRoute != null && !isOrdinaryRootSurface) {
                  { closeKeyboard(); popCurrentRoute() }
                } else null,
                sessionTitleOverride = sessionChatRoute?.title,
                isTaskChatRoute = taskChatRoute != null,
                isAutomationSetupRoute = automationSetupRoute != null,
                isAutomationConversationRoute = automationConversationRoute != null,
                automationItem = if (automationConversationRoute != null) resolvedAutomationState.detail else null,
                automationRuns = if (automationConversationRoute != null) resolvedAutomationState.runs else emptyList(),
                automationRunsLoading = if (automationConversationRoute != null) resolvedAutomationState.runsLoading else false,
                focusedAutomationRunId = if (automationConversationRoute != null) {
                  resolvedAutomationState.focusedRunId ?: automationConversationRoute.runId
                } else null,
                automationHeader = automationHeader,
                onOpenAutomationSheet = onOpenAutomationSheet,
                onRepairAutomationRun = onRepairAutomationRun,
                onCancelAutomationRun = { runId -> onAutomationRunAction(runId, "cancel") },
                onRerunAutomationRun = { runId -> onAutomationRunAction(runId, "rerun") },
                automationRunActionBusy = resolvedAutomationState.runActionBusy,
                isActive = isTabActive,
                taskChrome = { search, options, readAloudAction ->
                  val tid = taskChatRoute?.taskId ?: chatConn.taskConversationTaskId
                  if (tid != null) {
                    val title = chatConn.context?.task?.title ?: chatConn.taskWelcome?.taskTitle ?: taskChatRoute?.title.orEmpty()
                    val returnTabHint = when (target.tab) {
                      MobileTab.Ada -> HomeTab.Assistant
                      MobileTab.Conversations -> HomeTab.Conversations
                      MobileTab.Notes -> HomeTab.Notes
                      MobileTab.Automations -> HomeTab.Automations
                      MobileTab.More -> HomeTab.Tasks
                      MobileTab.Library, is MobileTab.PinnedSpace -> HomeTab.Library
                    }
                    TaskChatChrome(
                      taskId = tid,
                      title = title,
                      state = chatConn.progress,
                      onClose = { closeKeyboard(); popCurrentRoute() },
                      onReload = { onOpenProgressTask(tid) },
                      onCommand = onProgressTaskCommand,
                      onStart = onStartProgressTask,
                      onSave = onSaveProgressTask,
                      onLoadProjects = onLoadProgressProjects,
                      onSearch = search,
                      onOptions = options,
                      detailsOpen = taskDetailsOpen,
                      onDismissDetails = { taskDetailsOpen = false },
                      returnTab = returnTabHint,
                      externalActions = { gatewayId?.let { id ->
                        assistantOverviewAccess?.taskExternalActions?.let { TaskExternalActions(it, id, tid) }
                      } },
                      readAloudAction = readAloudAction,
                      onOpenDetails = { closeKeyboard(); taskDetailsOpen = true },
                      projectName = chatConn.context?.project?.title?.takeIf(String::isNotBlank),
                    )
                  }
                },
              )
          }

          if (route == null || route == MobileRoute.NotesBrowse) {
            when (if (route == MobileRoute.NotesBrowse) MobileTab.Notes else target.tab) {
              MobileTab.Ada -> renderChatSurface(
                chatConn = connection.forAdaRoot(),
                isAdaRootSurface = true,
              )
              MobileTab.Conversations -> XopcFloatingHeaderScaffold(
                modifier = Modifier.fillMaxSize().then(sidebarGesture).padding(tabRootInsets),
                header = {
                  XopcPageHeader(
                    backTag = "chat-header-sidebar",
                    onBack = openSidebar,
                    title = stringResource(R.string.tab_conversations),
                    leadingContent = { PageSidebarButton("chat-header-sidebar", openSidebar) },
                  )
                },
              ) { headerTopPadding ->
                Column(Modifier.fillMaxSize().padding(top = headerTopPadding)) {
                  if (openingOrdinaryDraft || connection.creatingConversation) {
                    BrandLoadingPanel()
                  } else if (ordinaryDraftFailed) {
                    Button(onClick = { openNewOrdinaryDraft() }, modifier = Modifier.padding(horizontal = 16.dp)) {
                      Text(stringResource(R.string.assistant_action_new_chat))
                    }
                  }
                }
              }
              MobileTab.Notes -> NotesScreen(
                state = notesUiStateForGateway(connection.notes, gatewayId),
                insets = if (route == MobileRoute.NotesBrowse) rootInsets else tabRootInsets,
                onSearch = onLoadNotes,
                onLoadMore = onLoadMoreNotes,
                onOpen = onOpenNote,
                onNew = noteActions.onNewNote,
                onDraftChange = noteActions.onNoteDraftChange,
                onSaveDraft = noteActions.onSaveNoteDraft,
                onDiscardEmptyDraft = noteActions.onDiscardEmptyNoteDraft,
                onCreatedHandled = noteActions.onCreatedNoteHandled,
                onOpenDraft = noteActions.onOpenNoteDraft,
                onEditNote = noteActions.onEditNote,
                onResolveConflict = noteActions.onResolveNoteConflict,
                onMetadataChange = noteActions.onNoteMetadataChange,
                onLoadHistory = noteActions.onLoadNoteHistory,
                onLoadSnapshot = noteActions.onLoadNoteSnapshot,
                onRestoreSnapshot = noteActions.onRestoreNoteSnapshot,
                onRestorationHandled = noteActions.onNoteRestorationHandled,
                onDeleteNote = noteActions.onDeleteNote,
                onDeletionHandled = noteActions.onNoteDeletionHandled,
                onShareNote = noteActions.onShareNote,
                onDismissShare = noteActions.onDismissNoteShare,
                onAppendNoteTimestamp = noteActions.onAppendNoteTimestamp,
                onUpdateNoteItemMetadata = noteActions.onUpdateNoteItemMetadata,
                onDeleteNoteItem = noteActions.onDeleteNoteItem,
                onContinueChat = noteActions.onContinueNoteChat,
                onOpenChat = ::openConversationRoute,
                onAttachFile = noteActions.onAttachNoteFile,
                onAttachVoice = noteActions.onAttachNoteVoice,
                onLoadAttachment = noteActions.onLoadNoteAttachment,
                onToggleTask = noteActions.onToggleNoteTask,
                onInsertBlockChange = noteActions.onNoteInsertBlockChange,
                onNoteFileSpaces = onNoteFileSpaces,
                onNoteFiles = onNoteFiles,
                onNoteFileContent = onNoteFileContent,
                onUploadSpaceFile = onUploadSpaceFile,
                noteRecordings = noteRecordings,
                onExit = if (route == MobileRoute.NotesBrowse) ::popCurrentRoute else null,
                onOpenSidebar = if (route == MobileRoute.NotesBrowse) null else openSidebar,
                isTabActive = if (route == MobileRoute.NotesBrowse) isTabActive else (navState.selectedTab == MobileTab.Notes && navState.activeStack.isEmpty()),
                onSearchOpenChange = { open -> if (route != MobileRoute.NotesBrowse && isTabActive) dockSearch.updateExternalOpen(open) },
                searchDismissRevision = if (isTabActive) dockSearch.dismissRevision else 0,
                bottomChromeInset = tabBottomChromeInset,
                scrollToTopRevision = navState.scrollToTopRevision(MobileTab.Notes),
                onNavigateRoute = { nextRoute -> navState.push(nextRoute) },
                sidebarGesture = sidebarGesture,
              )
              MobileTab.Automations -> AutomationsTabScreen(
                state = connection.progress.takeIf { it.gatewayId == gatewayId }?.automations
                  ?: AutomationUiState(listLoading = true),
                gatewayId = gatewayId,
                insets = tabRootInsets,
                bottomChromeInset = tabBottomChromeInset,
                isRootTab = true,
                isTabActive = isTabActive && navState.activeStack.isEmpty(),
                onSearchOpenChange = { open -> if (isTabActive) dockSearch.updateExternalOpen(open) },
                searchDismissRevision = if (isTabActive) dockSearch.dismissRevision else 0,
                scrollToTopRevision = navState.scrollToTopRevision(MobileTab.Automations),
                sidebarGesture = sidebarGesture,
                onOpenSidebar = openSidebar,
                onRefresh = onLoadAutomations,
                onOpen = { id -> openAutomationConversationRoute(automationId = id) },
                onEdit = { id -> openAutomationConversationRoute(automationId = id, openControlSheet = true) },
                onRunNow = { id ->
                  onAutomationAction(id, "run")
                  openAutomationConversationRoute(automationId = id)
                },
                onToggle = onAutomationAction,
                onDelete = onDeleteAutomation,
                onSchedule = { prompt -> arrangeAutomation(null, prompt) },
              )
              MobileTab.More -> MobileMoreScreen(
                tabRootInsets, tabBottomChromeInset, openSidebar,
                sidebarGesture = sidebarGesture,
                dockSearchQuery = if (isTabActive) dockSearch.query else "",
                onReorderingChange = { editing -> if (isTabActive) dockSearch.updateMoreEditing(editing) },
                visibleTabs = resolvedSpaceLayout.visibleBottomTabs,
                onReplaceShortcut = ::replaceMoreShortcut,
                onOpen = { navState.push(it) },
              )
              MobileTab.Library -> MainLibraryTabHost(
                profile = connection.profile,
                spaceLibraryAccess = spaceLibraryAccess,
                insets = tabRootInsets,
                bottomChromeInset = tabBottomChromeInset,
                isTabActive = navState.selectedTab == MobileTab.Library && navState.activeStack.isEmpty(),
                onSearchOpenChange = { open -> if (isTabActive) dockSearch.updateExternalOpen(open) },
                searchDismissRevision = if (isTabActive) dockSearch.dismissRevision else 0,
                scrollToTopRevision = navState.scrollToTopRevision(target.tab),
                sidebarGesture = sidebarGesture,
                onOpenSidebar = openSidebar,
                onUseLibraryFile = onUseLibraryFile,
                onOpenTaskConversation = ::openTaskConversation,
                onOpenAutomationRun = { runId ->
                  openAutomationConversationRoute(runId = runId)
                },
                onOpenConversationRoute = ::openConversationRoute,
              )
              is MobileTab.PinnedSpace -> MainPinnedSpaceTabHost(
                spaceTab = target.tab as MobileTab.PinnedSpace,
                spaces = spaces,
                profile = connection.profile,
                spacesAccess = spacesAccess,
                insets = tabRootInsets,
                dockSearchQuery = if (isTabActive) dockSearch.query else "",
                bottomChromeInset = tabBottomChromeInset,
                sidebarGesture = sidebarGesture,
                onOpenSidebar = openSidebar,
                onOpenHub = { navState.openSidebarTool(MobileRoute.SpacesHub) },
                onToggleBottomPin = ::toggleSpaceBottomPin,
                onEditBottomTabs = { tabEditorRequest = BottomTabEditorRequest(initialSelectedTab = target.tab) },
                onRefreshSpaces = refreshSpaces,
                onOpenSpace = ::openSpaceWithArrivalReload,
                onNavigatePath = ::openExtensionNavigationPath,
                externalReloadToken = spaceArrivalReloadTokens[(target.tab as MobileTab.PinnedSpace).spaceId] ?: 0,
              )
            }
          } else {
            // L1 Pushed Routes (bottom tab bar automatically hidden, `< Back` shown)
            when (route) {
              MobileRoute.NotesBrowse -> Unit
              MobileRoute.MoreBrowse -> MobileMoreScreen(
                rootInsets, 0.dp, ::popCurrentRoute, asDestination = true,
                visibleTabs = resolvedSpaceLayout.visibleBottomTabs,
                onReplaceShortcut = ::replaceMoreShortcut,
                onOpen = { navState.push(it) },
              )
              is MobileRoute.SessionChat -> {
                val resolvedSessionConn = connection.forSessionChat(route.effectiveConversationId)
                val atRoot = target.tab == MobileTab.Conversations && slotStack.singleOrNull() is MobileRoute.SessionChat
                if (resolvedSessionConn != null) {
                  renderChatSurface(chatConn = resolvedSessionConn, isAdaRootSurface = false, sessionChatRoute = route,
                    isOrdinaryRootSurface = atRoot)
                } else {
                  ChatRouteLoading("session-chat-back", rootInsets, if (atRoot) openSidebar else ::popCurrentRoute,
                    sidebarGesture = if (atRoot) sidebarGesture else Modifier)
                }
              }
              is MobileRoute.TaskChat -> {
                if (route.matchesConversation(connection.selectedConversationId, connection.taskConversationTaskId)) {
                  renderChatSurface(chatConn = connection, isAdaRootSurface = false, taskChatRoute = route)
                } else {
                  ChatRouteLoading("task-chat-close", rootInsets, ::popCurrentRoute,
                    failed = route == taskRoute && taskOpenFailed, onRetry = { taskOpenAttempt++ })
                }
              }
              is MobileRoute.ProjectChat -> renderChatSurface(
                chatConn = connection,
                isAdaRootSurface = false,
                projectChatRoute = route,
              )
              is MobileRoute.AutomationSetupChat -> renderChatSurface(
                chatConn = connection,
                isAdaRootSurface = false,
                automationSetupRoute = route,
              )
              MobileRoute.Automations -> AutomationsTabScreen(
                state = connection.progress.takeIf { it.gatewayId == gatewayId }?.automations
                  ?: AutomationUiState(listLoading = true),
                gatewayId = gatewayId,
                insets = rootInsets,
                bottomChromeInset = 0.dp,
                isRootTab = false,
                isTabActive = isTabActive,
                onBack = ::popCurrentRoute,
                onRefresh = onLoadAutomations,
                onOpen = { id -> openAutomationConversationRoute(automationId = id) },
                onEdit = { id -> openAutomationConversationRoute(automationId = id, openControlSheet = true) },
                onRunNow = { id ->
                  onAutomationAction(id, "run")
                  openAutomationConversationRoute(automationId = id)
                },
                onToggle = onAutomationAction,
                onDelete = onDeleteAutomation,
                onSchedule = { prompt -> arrangeAutomation(null, prompt) },
              )
              is MobileRoute.AutomationConversation -> AutomationConversationHost(
                route = route,
                connection = connection,
                state = activeAutomationState,
                insets = rootInsets,
                isActiveRoute = isTabActive && slotTopRoute == route,
                onBack = {
                  closeKeyboard()
                  popCurrentRoute()
                },
                onRetryOpen = { onOpenAutomationConversation(route.automationId, route.runId, null) },
                onRefreshAutomation = { onRefreshAutomationDetail(false) },
                onRefreshAfterChatTurn = { onRefreshAutomationDetail(true) },
                onAction = onAutomationAction,
                onUpdate = onUpdateAutomation,
                onDelete = onDeleteAutomation,
                onLoadRunEvents = onLoadAutomationRunEvents,
                onRunAction = onAutomationRunAction,
                onCopyText = onCopyMessageText,
                onSendRepairPrompt = { prompt ->
                  val sent = onSendAutomationRepairPrompt?.invoke(prompt) ?: run {
                    onDraftChange(prompt)
                    assistantComposerValue = TextFieldValue(prompt, selection = TextRange(prompt.length))
                    val cid = activeAutomationState.conversationId
                    if (cid != null) {
                      onSendMessage(cid)
                      true
                    } else false
                  }
                  if (!sent) {
                    assistantComposerValue = TextFieldValue(prompt, selection = TextRange(prompt.length))
                    assistantFocusRevision++
                  }
                },
                renderChat = { chatConn, frozenState, automationHeader, onOpenSheet, onRepairRun ->
                  renderChatSurface(
                    chatConn = chatConn,
                    isAdaRootSurface = false,
                    automationConversationRoute = route,
                    automationStateOverride = frozenState,
                    automationHeader = automationHeader,
                    onOpenAutomationSheet = onOpenSheet,
                    onRepairAutomationRun = onRepairRun,
                  )
                },
              )
              is MobileRoute.AssistantOverview -> {
                val overviewAgent = connection.me.agent?.takeIf { it.state == "ready" }
                if (overviewAgent != null) {
                  Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
                    AssistantOverview(
                      access = assistantOverviewAccess,
                      gatewayId = gatewayId,
                      agent = overviewAgent,
                      avatar = connection.me.agentAvatar,
                      avatarLoading = connection.me.agentAvatarLoading,
                      clarification = connection.clarification?.question,
                      onClose = ::popCurrentRoute,
                      onEdit = { editingOverviewProfile = true },
                      onTask = ::openTaskConversation,
                      onPrefillChat = { prompt ->
                        val cursor = ai.xopc.mobile.gateway.ProactivityRepository.prefillCursorOffset(prompt)
                        assistantComposerValue = TextFieldValue(prompt, selection = TextRange(cursor))
                        onDraftChange(prompt)
                        popCurrentRoute()
                        assistantFocusRevision++
                      },
                      onOpenSchedule = { id -> openAutomationConversationRoute(automationId = id) },
                      onDelivery = { delivery ->
                        val source = delivery.conversationId ?: overviewAgent.conversationId
                        val media = delivery.media
                        val deliveryTarget = delivery.target
                        when {
                          delivery.musicJob != null && gatewayId != null && generatedMediaAccess != null -> {
                            if (activeMusic == null || activeMusic.conversationId != source || activeMusic.id != delivery.musicJob)
                              playGeneratedMusic(voiceContext, generatedMediaAccess, MusicTrack(gatewayId, source, delivery.musicJob,
                                delivery.title, delivery.taskTitle ?: overviewAgent.displayName))
                            musicPlayerOpen = true
                          }
                          media != null -> overviewMedia = MessagePreviewRequest(source, media)
                          deliveryTarget?.kind == "note" -> {
                            onOpenNote(deliveryTarget.id)
                            navState.push(MobileRoute.NoteDetail(deliveryTarget.id))
                          }
                          deliveryTarget?.kind == "task" -> openTaskConversation(deliveryTarget.id)
                          deliveryTarget?.kind == "automation" -> openAutomationConversationRoute(automationId = deliveryTarget.id)
                          deliveryTarget?.kind == "project" -> {
                            onOpenProgressProject(deliveryTarget.id)
                            navState.push(MobileRoute.ProjectDetail(deliveryTarget.id))
                          }
                          else -> {
                            val cid = if (deliveryTarget?.kind == "session") deliveryTarget.id else source
                            openConversationRoute(cid)
                          }
                        }
                      },
                      modifier = Modifier.weight(1f),
                    )
                    if (activeMusic != null) MusicMiniPlayer(activeMusic, openMusicPlayer,
                      Modifier.padding(horizontal = 12.dp, vertical = 5.dp))
                    Spacer(Modifier.navigationBarsPadding())
                  }
                  if (editingOverviewProfile) AssistantProfileSheet(
                    state = connection.me,
                    onDismiss = { editingOverviewProfile = false },
                    onLoadVoiceSettings = onLoadAssistantVoiceSettings,
                    onUpdateAgentProfile = onUpdateAssistantProfile,
                    onUploadAvatar = onUploadAssistantAvatar,
                    onLoadModel = onLoadAssistantModel,
                    onSaveModel = onSaveAssistantModel,
                    modelBusy = connection.sending || connection.activeRunId != null || connection.pendingInput != null,
                    onUpdateMessageReactions = onUpdateAssistantMessageReactions,
                    onLoadProactivity = onLoadProactivity,
                    onSaveProactivity = onSaveProactivity,
                    onOpenMemory = { navState.push(MobileRoute.AboutYou(startSection = "settings")) },
                    onLoadApprovalPolicy = onLoadAssistantApprovalPolicy,
                    onSaveApprovalPolicy = onSaveAssistantApprovalPolicy,
                    onResetConversation = onResetAssistantConversation,
                  )
                  overviewMedia?.let { request ->
                    MobilePreviewSheet(onClose = { overviewMedia = null }, heightFraction = 0.95f) {
                      MessageMediaPreview(request, onLoadMessageMedia, messageMediaStreaming) { overviewMedia = null }
                    }
                  }
                }
              }
              is MobileRoute.ConversationSearch -> ConversationsScreen(
                connection = connection,
                insets = rootInsets,
                onSearchChange = onConversationSearchChange,
                onRefresh = onRefreshConversations,
                onLoadMore = onLoadMoreConversations,
                onCreateConversation = { openNewOrdinaryDraft() },
                onStartWithAgent = { agentId ->
                  navState.openOrdinaryChat(
                    conversationId = null,
                    draftId = "pending-draft",
                    agentId = agentId,
                  )
                  onCreateAgentConversation(agentId)
                },
                onReloadAgents = onReloadAgents,
                onSelectConversation = { id ->
                  val isAssistant = id == assistantConversationId
                  navState.openFromSearch(
                    conversationId = id,
                    isAssistant = isAssistant,
                    agentId = connection.conversationSummary(id)?.agentId ?: connection.defaultAgentId,
                    title = connection.conversationSummary(id)?.title,
                  )
                  if (isAssistant) onOpenAssistant() else onSelectConversation(id)
                },
                onSelectTaskChild = { taskId, cid ->
                  navState.openTaskChat(taskId = taskId, conversationId = cid)
                  onSelectTaskChildConversation(taskId, cid)
                },
                onBeginRename = onBeginRename,
                onTogglePin = onTogglePin,
                onToggleArchive = onToggleArchive,
                onMarkRead = onMarkConversationRead,
                onMarkAllRead = onMarkAllConversationsRead,
                onBatchConversations = onBatchConversations,
                onBeginShare = onBeginConversationShare,
                onScheduleDelete = onScheduleDelete,
                onUndoDelete = onUndoDelete,
                onExit = ::popCurrentRoute,
                startSearching = route.autoFocusSearch,
                onScope = onConversationScope,
                onLoadProjects = onLoadProgressProjects,
                isTabActive = isTabActive,
                searchDismissRevision = if (isTabActive) dockSearch.dismissRevision else 0,
              )
              is MobileRoute.TaskDetail, is MobileRoute.TaskEditor, is MobileRoute.ProjectDetail,
              MobileRoute.TasksBrowse, MobileRoute.ProjectsBrowse -> {
                val initialPage = when (route) {
                  is MobileRoute.TaskDetail -> "detail"
                  is MobileRoute.TaskEditor -> "create"
                  is MobileRoute.ProjectDetail -> "project"
                  MobileRoute.TasksBrowse -> "tasks"
                  MobileRoute.ProjectsBrowse -> "projects"
                  else -> "tasks"
                }
                val initialItemId = when (route) {
                  is MobileRoute.TaskDetail -> route.taskId
                  is MobileRoute.TaskEditor -> route.projectId
                  is MobileRoute.ProjectDetail -> route.projectId
                  else -> null
                }
                ProgressScreen(
                  state = connection.progress.takeIf { it.gatewayId == gatewayId }
                    ?: ProgressUiState(gatewayId = gatewayId, loading = true),
                  insets = rootInsets,
                  onRefreshTasks = onRefreshProgressTasks,
                  onLoadMore = onLoadMoreProgressTasks,
                  onOpenTask = onOpenProgressTask,
                  onSearchChange = onProgressTaskSearchChange,
                  onSubmitSearch = onSubmitProgressTaskSearch,
                  onTaskCommand = onProgressTaskCommand,
                  onStartTask = onStartProgressTask,
                  onCreateTaskWithChat = onCreateTaskWithChat,
                  onLoadProjects = onLoadProgressProjects,
                  onOpenProject = onOpenProgressProject,
                  onCreateTask = onCreateProgressTask,
                  onOpenTaskChat = ::openTaskConversation,
                  onSaveTask = onSaveProgressTask,
                  onOpenAutomation = { id -> openAutomationConversationRoute(automationId = id) },
                  onArrangeAutomation = { id, prompt -> arrangeAutomation(id, prompt) },
                  onWriteProject = onWriteProgressProject,
                  onCreateProjectNote = { projectId ->
                    onCreateProjectNote(projectId)
                    navState.push(MobileRoute.NoteEditor(projectId = projectId))
                  },
                  onOpenChat = ::openConversationRoute,
                  onOpenProjectChat = { session ->
                    connection.progress.projectId?.let { openProjectChat(session.id, it) }
                  },
                  onOpenNote = { id -> onOpenNote(id); navState.push(MobileRoute.NoteDetail(id)) },
                  onCreateProjectChat = { projectId ->
                    if (!openingProjectChat && !connection.creatingConversation && connection.progress.project?.id == projectId) {
                      openingProjectChat = true
                      val sourceConversation = conversationId
                      voiceScope.launch {
                        fun sourceActive() = latestGateway == gatewayId &&
                          latestConversation == sourceConversation && latestProject == projectId
                        try {
                          val id = onCreateProjectConversation(projectId)
                          if (sourceActive()) openProjectChat(id, projectId)
                        } catch (error: kotlinx.coroutines.CancellationException) {
                          throw error
                        } catch (_: Exception) {
                          if (sourceActive()) xopcShowToast(voiceContext, R.string.project_save_error)
                        } finally { openingProjectChat = false }
                      }
                    }
                  },
                  chatBusy = connection.creatingConversation || openingProjectChat,
                  initialPage = initialPage,
                  initialItemId = initialItemId,
                  onExit = ::popCurrentRoute,
                  onCloseDelivery = ::popCurrentRoute,
                  externalActions = assistantOverviewAccess?.taskExternalActions,
                  onResumeTask = onResumeProgressTask,
                )
              }
              is MobileRoute.NoteDetail, is MobileRoute.NoteEditor,
              is MobileRoute.VoiceNoteCapture, MobileRoute.NoteFiles -> NotesScreen(
                state = notesUiStateForGateway(connection.notes, gatewayId),
                insets = rootInsets,
                onSearch = onLoadNotes,
                onLoadMore = onLoadMoreNotes,
                onOpen = onOpenNote,
                onNew = noteActions.onNewNote,
                onDraftChange = noteActions.onNoteDraftChange,
                onSaveDraft = noteActions.onSaveNoteDraft,
                onDiscardEmptyDraft = noteActions.onDiscardEmptyNoteDraft,
                onCreatedHandled = noteActions.onCreatedNoteHandled,
                onOpenDraft = noteActions.onOpenNoteDraft,
                onEditNote = noteActions.onEditNote,
                onResolveConflict = noteActions.onResolveNoteConflict,
                onMetadataChange = noteActions.onNoteMetadataChange,
                onLoadHistory = noteActions.onLoadNoteHistory,
                onLoadSnapshot = noteActions.onLoadNoteSnapshot,
                onRestoreSnapshot = noteActions.onRestoreNoteSnapshot,
                onRestorationHandled = noteActions.onNoteRestorationHandled,
                onDeleteNote = noteActions.onDeleteNote,
                onDeletionHandled = noteActions.onNoteDeletionHandled,
                onShareNote = noteActions.onShareNote,
                onDismissShare = noteActions.onDismissNoteShare,
                onAppendNoteTimestamp = noteActions.onAppendNoteTimestamp,
                onUpdateNoteItemMetadata = noteActions.onUpdateNoteItemMetadata,
                onDeleteNoteItem = noteActions.onDeleteNoteItem,
                onContinueChat = noteActions.onContinueNoteChat,
                onOpenChat = ::openConversationRoute,
                onAttachFile = noteActions.onAttachNoteFile,
                onAttachVoice = noteActions.onAttachNoteVoice,
                onLoadAttachment = noteActions.onLoadNoteAttachment,
                onToggleTask = noteActions.onToggleNoteTask,
                onInsertBlockChange = noteActions.onNoteInsertBlockChange,
                onNoteFileSpaces = onNoteFileSpaces,
                onNoteFiles = onNoteFiles,
                onNoteFileContent = onNoteFileContent,
                onUploadSpaceFile = onUploadSpaceFile,
                noteRecordings = noteRecordings,
                initialNoteId = when (route) {
                  is MobileRoute.NoteDetail -> route.noteId
                  is MobileRoute.NoteEditor -> route.noteId
                  is MobileRoute.VoiceNoteCapture -> route.noteId
                  else -> null
                },
                initialProjectDraft = route is MobileRoute.NoteEditor && route.projectId != null,
                initialEditorOpen = route is MobileRoute.NoteEditor,
                initialVoiceCapture = route is MobileRoute.VoiceNoteCapture,
                initialFileBrowser = route is MobileRoute.NoteFiles,
                onExit = ::popCurrentRoute,
                isTabActive = isTabActive,
                searchDismissRevision = if (isTabActive) dockSearch.dismissRevision else 0,
              )
              is MobileRoute.SpaceDetail -> {
                val profile = connection.profile
                val detailSpace = spaces.firstOrNull {
                  it.extensionId == route.spaceId || it.id == route.spaceId
                }
                if (profile != null && spacesAccess != null && detailSpace != null) {
                  val isPinned = spacesLayout.mobilePins.any { it.extensionId == detailSpace.extensionId }
                  SpaceContainerScreen(
                    space = detailSpace,
                    profile = profile,
                    spacesAccess = spacesAccess,
                    insets = rootInsets,
                    isPinnedTabRoot = false,
                    bottomChromeInset = 0.dp,
                    onOpenSidebar = null,
                    onBack = ::popCurrentRoute,
                    onOpenHub = { navState.push(MobileRoute.SpacesHub) },
                    isPinnedToBottomBar = isPinned,
                    onToggleBottomPin = if (detailSpace.enabled && detailSpace.installationState == "installed") {
                      { toggleSpaceBottomPin(detailSpace) }
                    } else null,
                    onEditBottomTabs = {
                      tabEditorRequest = BottomTabEditorRequest(
                        initialSelectedTab = if (isPinned) MobileTab.PinnedSpace(detailSpace.extensionId) else null,
                      )
                    },
                    onRefreshSpaces = refreshSpaces,
                    onOpenSpace = ::openSpaceWithArrivalReload,
                    onNavigatePath = ::openExtensionNavigationPath,
                    externalReloadToken = spaceArrivalReloadTokens[detailSpace.extensionId] ?: 0,
                  )
                }
              }
              MobileRoute.SpacesHub -> {
                val profile = connection.profile
                if (profile != null && spacesAccess != null) {
                  SpacesHubScreen(
                    profile = profile,
                    spacesAccess = spacesAccess,
                    spaces = spaces,
                    layout = spacesLayout,
                    insets = rootInsets,
                    onBack = ::popCurrentRoute,
                    onRefresh = refreshSpaces,
                    onOpenSpace = { selected -> navState.openSpace(selected.extensionId) },
                    onCreateViaChat = { prompt -> onCapabilitySetupChat(prompt, false) },
                    onApplyLayout = applySpacesLayout,
                    onOpenTabEditor = { request -> tabEditorRequest = request },
                  )
                }
              }
              is MobileRoute.FileDetail, is MobileRoute.SessionFiles,
              MobileRoute.LibraryBrowse -> {
                val profile = connection.profile
                if (profile != null && spaceLibraryAccess != null) {
                  SpaceLibraryScreen(
                    insets = rootInsets,
                    profile = profile,
                    access = spaceLibraryAccess,
                    onExit = ::popCurrentRoute,
                    onSource = { source ->
                      when {
                        source.kind == "task" && source.taskId != null -> openTaskConversation(source.taskId)
                        source.kind == "automation" && source.automationRunId != null -> {
                          openAutomationConversationRoute(runId = source.automationRunId)
                        }
                        else -> openConversationRoute(source.conversationId)
                      }
                    },
                    onUse = onUseLibraryFile,
                    isTabActive = isTabActive,
                    searchDismissRevision = if (isTabActive) dockSearch.dismissRevision else 0,
                  )
                }
              }
              is MobileRoute.Capabilities -> CapabilitiesScreen(
                insets = rootInsets,
                me = connection.me,
                agentAvatars = connection.agentAvatars,
                onLoad = onLoadCapabilities,
                agentStoreActions = agentStoreActions,
                onOpenAgent = { item ->
                  if (item.isAssistant) {
                    navState.openPushTarget(PushNavTarget.AdaHome)
                    onOpenAssistant()
                  } else {
                    navState.openOrdinaryChat(
                      conversationId = null,
                      draftId = "pending-draft",
                      agentId = item.id,
                    )
                    onCreateAgentConversation(item.id)
                  }
                },
                onExit = ::popCurrentRoute,
                onPanel = onCapabilityPanel,
                onSetupChat = onCapabilitySetupChat,
                onLoadDevices = onLoadCapabilityDevices,
                onSetDeviceCapability = onSetDeviceCapability,
                onUseComputer = onUseConnectedComputer,
                onShareDeviceFile = onShareDeviceConnectionFile,
                onPairDevice = {
                  navState.push(MobileRoute.Settings("add"))
                  onScanPairing()
                },
                deviceScope = connection.profile?.let { it.gatewayId + ':' + it.deviceId },
                initialCategoryKey = route.section,
              )
              is MobileRoute.AboutYou, MobileRoute.UserGoals -> {
                val aboutRoute = route as? MobileRoute.AboutYou
                AboutYouScreen(
                  gatewayId = connection.profile?.gatewayId,
                  repository = memoryRepository,
                  insets = insets,
                  onBack = ::popCurrentRoute,
                  initialDocId = aboutRoute?.itemId,
                  initialSection = aboutRoute?.startSection,
                  focusGoals = route is MobileRoute.UserGoals,
                  memorySyncRevision = connection.memorySyncRevision,
                )
              }
              MobileRoute.ShareCenter -> {
                val profile = connection.profile
                ShareCenterScreen(
                  state = connection.shares.takeIf { it.gatewayId == profile?.gatewayId }
                    ?: ShareCenterUiState(gatewayId = profile?.gatewayId, loading = profile != null, isCloud = profile?.isCloud == true),
                  connected = profile != null,
                  insets = insets,
                  onBack = ::popCurrentRoute,
                  onRefresh = onLoadShares,
                  onRevoke = onRevokeShare,
                  onExtend = onExtendShare,
                )
              }
              is MobileRoute.Settings -> {
                val profile = connection.profile
                val meState = if (profile == null) MeUiState(gatewayId = "")
                  else connection.me.takeIf { it.gatewayId == profile.gatewayId }
                    ?: MeUiState(gatewayId = profile.gatewayId, loading = true)
                val cloudProfile = connection.gatewayProfiles.firstOrNull { it.isCloud }
                val fallbackSelfHostedName = connection.gatewayProfiles.firstOrNull { !it.isCloud }?.name
                when (route.section) {
                  "models" -> if (profile != null && modelSettingsAccess != null) {
                    ModelSettingsScreen(profile, modelSettingsAccess, rootInsets, ::popCurrentRoute)
                  }
                  "browser-vault" -> if (profile != null && browserPreviewAccess != null) {
                    BrowserVaultSettingsScreen(profile, browserPreviewAccess, rootInsets, ::popCurrentRoute)
                  }
                  "gateways" -> GatewayProfilesScreen(
                    state = connection,
                    insets = insets,
                    onBack = ::popCurrentRoute,
                    onAddCloud = { navState.push(MobileRoute.Settings("cloud-signin")) },
                    onAddScanQR = {
                      navState.push(MobileRoute.Settings("add"))
                      onScanPairing()
                    },
                    onAddPasteLink = { navState.push(MobileRoute.Settings("add-link")) },
                    onOpenCloudAccount = { navState.push(MobileRoute.Settings("account")) },
                    onProbe = onProbeGateway,
                    onActivate = onActivateGateway,
                    onSelectRoute = onSelectGatewayRoute,
                    onRename = onRenameGateway,
                    onRemove = onRemoveGateway,
                  )
                  "cloud-signin" -> PairingScreen(
                    title = stringResource(R.string.cloud_signin_title),
                    connection = connection,
                    onPair = onPair,
                    onCancelPairing = onCancelPairing,
                    onScanPairing = onScanPairing,
                    scanning = pairingScanning,
                    scanError = pairingScanError,
                    insets = insets,
                    onBack = ::popCurrentRoute,
                    startMode = PairingStartMode.CloudSignIn,
                    hasCloudAccount = cloudProfile != null,
                    onCloudSignedIn = {}, // MainGatewayChangeEffect returns to the updated settings.
                  )
                  "add" -> PairingScreen(
                    title = stringResource(R.string.gateways_add),
                    connection = connection,
                    onPair = onPair,
                    onCancelPairing = onCancelPairing,
                    onScanPairing = onScanPairing,
                    scanning = pairingScanning,
                    scanError = pairingScanError,
                    insets = insets,
                    onBack = ::popCurrentRoute,
                    startMode = PairingStartMode.SelfHosted,
                    hasCloudAccount = cloudProfile != null,
                  )
                  "add-link" -> PairingScreen(
                    title = stringResource(R.string.pairing_manual_title),
                    connection = connection,
                    onPair = onPair,
                    onCancelPairing = onCancelPairing,
                    onScanPairing = onScanPairing,
                    scanning = pairingScanning,
                    scanError = pairingScanError,
                    insets = insets,
                    onBack = ::popCurrentRoute,
                    startMode = PairingStartMode.PasteLink,
                    hasCloudAccount = cloudProfile != null,
                  )
                  "sharing" -> ShareCenterScreen(
                    state = connection.shares.takeIf { it.gatewayId == profile?.gatewayId }
                      ?: ShareCenterUiState(gatewayId = profile?.gatewayId, loading = profile != null, isCloud = profile?.isCloud == true),
                    connected = profile != null,
                    insets = insets,
                    onBack = { onCloseShares(); popCurrentRoute() },
                    onRefresh = onLoadShares,
                    onRevoke = onRevokeShare,
                    onExtend = onExtendShare,
                  )
                  else -> SettingsScreen(
                    profile = connection.profile,
                    appearanceMode = appearanceMode,
                    colorScheme = colorScheme,
                    language = language,
                    section = route.section ?: "root",
                    insets = insets,
                    onBack = ::popCurrentRoute,
                    cloudProfile = cloudProfile,
                    fallbackSelfHostedName = fallbackSelfHostedName,
                    onOpenCloudAccount = { navState.push(MobileRoute.Settings("account")) },
                    onOpenCloudSignIn = { navState.push(MobileRoute.Settings("cloud-signin")) },
                    onOpenGateways = { navState.push(MobileRoute.Settings("gateways")) },
                    onOpenModelSettings = modelSettingsAccess?.let { { navState.push(MobileRoute.Settings("models")) } },
                    onOpenBrowserVault = browserPreviewAccess?.let { { navState.push(MobileRoute.Settings("browser-vault")) } },
                    onOpenAppAbout = { navState.push(MobileRoute.Settings("about")) },
                    onOpenNotifications = if (profile != null && mobilePush != null) {
                      { navState.push(MobileRoute.Settings("notifications")) }
                    } else null,
                    notifications = {
                      if (profile != null && mobilePush != null) MobilePushSettings(profile, mobilePush)
                    },
                    onOpenCompliance = if (profile != null && gatewaySession != null) {
                      { navState.push(MobileRoute.Settings("compliance")) }
                    } else null,
                    compliance = {
                      ai.xopc.mobile.ui.compliance.ComplianceSettingsSection(
                        gatewayId = profile?.gatewayId,
                        session = gatewaySession,
                      )
                    },
                    onOpenAbout = { navState.push(MobileRoute.AboutYou(startSection = "settings")) },
                    assistantSettings = {
                      AssistantSettings(
                        state = meState,
                        onOpenAgent = { navState.openPushTarget(PushNavTarget.AdaHome) },
                        onLoadVoiceSettings = onLoadAssistantVoiceSettings,
                        onUpdateAgentProfile = onUpdateAssistantProfile,
                        onUploadAvatar = onUploadAssistantAvatar,
                        onLoadModel = onLoadAssistantModel,
                        onSaveModel = onSaveAssistantModel,
                        onUpdateMessageReactions = onUpdateAssistantMessageReactions,
                        onLoadProactivity = onLoadProactivity,
                        onSaveProactivity = onSaveProactivity,
                        onOpenMemory = { navState.push(MobileRoute.AboutYou(startSection = "settings")) },
                        onLoadApprovalPolicy = onLoadAssistantApprovalPolicy,
                        onSaveApprovalPolicy = onSaveAssistantApprovalPolicy,
                        onResetConversation = onResetAssistantConversation,
                        grouped = true,
                      )
                    },
                    onOpenBottomBar = { tabEditorRequest = BottomTabEditorRequest() },
                    onOpenStorage = { navState.push(MobileRoute.Settings("storage")) },
                    cacheManager = cacheManager,
                    onOpenAppearance = { navState.push(MobileRoute.Settings("appearance")) },
                    onOpenLanguage = { navState.push(MobileRoute.Settings("language")) },
                    onAppearanceModeChange = onAppearanceModeChange,
                    onColorSchemeChange = onColorSchemeChange,
                    onLanguageChange = onLanguageChange,
                    appUpdateState = appUpdateState,
                    appUpdateActions = appUpdateActions,
                  )
                }
              }
            }
          }
        }
      }
      }
      }
      }
      }
    }
    },
    overlays = { sidebarWidth ->
      val onAboutScreen = (topRoute as? MobileRoute.Settings)?.section == "about"
      Column(
        modifier = Modifier
          .align(Alignment.TopCenter)
          .fillMaxWidth()
          .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
          .padding(top = XOPC_PAGE_HEADER_HEIGHT + 4.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        AppUpdateBanner(
          state = appUpdateState,
          actions = appUpdateActions,
          visible = !sidebar.open && !onAboutScreen,
        )
        CloudRuntimeBanner(
          visible = isPaired && !sidebar.open && connection.profile.isCloud,
        )
      }
      linkedMcp?.let { target ->
        target.summary?.let { address ->
          val origin = connection.profile?.let { current ->
            current.routes.firstOrNull { it.id == current.activeRouteId }?.url
          }
          LinkedMcpSetupSheet(target.id, address, origin,
            request = { onCapabilityPanel("connections", "mcp:setup", it) },
            onClose = { linkedMcp = null }, onUseInChat = { prompt ->
              linkedMcp = null
              onCapabilitySetupChat(prompt, false)
            })
        }
      }
      val sidebarRecents = remember(connection.recentConversations, assistantConversationId) {
        connection.recentConversations.orEmpty().filter {
          it.id != assistantConversationId && it.status != "archived"
        }
      }
      ChatSidebar(
        state = sidebar,
        gatewayOrigin = connectAppsSummary.connectorsOrigin
          ?: connection.profile?.let { profile ->
            profile.routes.firstOrNull { it.id == profile.activeRouteId }?.url
          },
        width = sidebarWidth,
        creatingConversation = connection.creatingConversation,
        recentConversations = sidebarRecents,
        unreadByConversation = connection.conversationUnreadById,
        hasUnreadSummary = connection.conversationUnreadSummaryLoaded,
        selectedConversationId = conversationId,
        nextOffset = connection.recentConversationsNextOffset,
        loading = connection.recentConversationsLoading,
        loadError = connection.recentConversationsError,
        onLoadMore = onLoadMoreRecentConversations,
        onRetry = if (connection.recentConversationsNextOffset == null) onRefreshRecentConversations
          else onLoadMoreRecentConversations,
        onRecent = { id ->
          setSidebarOpen(false)
          openConversationRoute(id)
        },
        onSettings = {
          setSidebarOpen(false)
          navState.openSidebarTool(MobileRoute.Settings())
        },
        onClose = { setSidebarOpen(false) },
        onSearch = {
          setSidebarOpen(false)
          navState.openSidebarTool(MobileRoute.ConversationSearch(autoFocusSearch = true))
        },
        onNew = {
          setSidebarOpen(false)
          openNewOrdinaryDraft()
        },
        userDisplayName = sidebarUserDisplayName,
        connectedCapabilities = connectAppsSummary.previewTiles,
        onConnectApps = {
          connectAppsOpen = true
          requestConnectAppsRefresh(force = false)
        },
        canDelete = { row ->
          val live = connection.conversationUnreadById[row.id]
          val active = live?.hasActiveRun ?: (!connection.conversationUnreadSummaryLoaded && row.hasActiveRun)
          !active && !connection.batchConversationBusy && connection.pendingDeleteId == null &&
            (row.id != connection.selectedConversationId || (!connection.sending && connection.activeRunId == null && connection.pendingInput == null))
        },
        onConversationAction = { action, row ->
          when (action) {
            SidebarConversationAction.MarkRead -> {
              val live = connection.conversationUnreadById[row.id]
              onMarkConversationRead(row.id, live?.transcriptId ?: row.transcriptId, live?.lastSeq ?: row.lastSeq)
            }
            SidebarConversationAction.Pin, SidebarConversationAction.Unpin -> onTogglePin(row.id)
            SidebarConversationAction.Rename -> onBeginRename(row.id)
            SidebarConversationAction.Share -> onBeginConversationShare(row.id)
            SidebarConversationAction.Archive, SidebarConversationAction.Unarchive -> onToggleArchive(row.id)
            SidebarConversationAction.Delete -> onBatchConversations(listOf(row.id), "delete")
          }
        },
        actionError = when {
          connection.pinActionError -> stringResource(R.string.conversations_pin_error)
          connection.archiveActionError -> stringResource(R.string.conversations_archive_error)
          connection.batchConversationFailedIds.isNotEmpty() -> stringResource(R.string.conversations_delete_one_error)
          else -> null
        },
        sidebarDisplay = connection.sidebarDisplay,
        hiddenConversationIds = connection.hiddenConversationIds + listOfNotNull(connection.pendingDeleteId),
        displayActions = sidebarDisplayActions.copy(
          onCreateProject = {
            setSidebarOpen(false)
            navState.openSidebarTool(MobileRoute.ProjectsBrowse)
          },
        ),
      )
      if (connectAppsOpen) {
        ConnectAppsSheet(
          summary = connectAppsSummary,
          onDismiss = { connectAppsOpen = false },
          onRefresh = { requestConnectAppsRefresh(force = true) },
          onRefreshDevices = {
            val scopeAtStart = gatewayScope
            try {
              val refreshed = latestLoadCapabilityDevices()
              if (latestGatewayScope == scopeAtStart) {
                connectAppsSummary = connectAppsSummary.copy(
                  devices = refreshed,
                  devicesFailed = false,
                  loaded = true,
                  failed = false,
                )
              }
            } catch (error: CancellationException) {
              throw error
            } catch (_: Exception) {
              // Keep optimistic device capability state if follow-up refresh fails transiently.
            }
          },
          onCapabilityPanel = onCapabilityPanel,
          onCapabilitySetupChat = { prompt, isAgent ->
            connectAppsOpen = false
            setSidebarOpen(false)
            onCapabilitySetupChat(prompt, isAgent)
          },
          onSetDeviceCapability = { capName, allowed, deviceId ->
            onSetDeviceCapability(capName, allowed, deviceId)
            connectAppsSummary = connectAppsSummary.withUpdatedDeviceCapability(deviceId, capName, allowed)
          },
        )
      }
    },
  )
  UnreadSwipeClearOverlay(
    controller = unreadSwipeController,
    conversationsUnread = connection.conversationUnreadTotal,
    assistantUnread = connection.me.unreadCount,
    assistantName = connection.me.agent?.displayName,
  )
  }
  MainSimpleModals(
    isPaired = isPaired,
    connection = connection,
    spaces = spaces,
    spacesLayout = spacesLayout,
    tabEditorRequest = tabEditorRequest,
    onDismissTabEditor = { tabEditorRequest = null },
    onApplySpacesLayout = applySpacesLayout,
    pendingToolQrScan = pendingToolQrScan,
    onClearPendingToolQrScan = { pendingToolQrScan = null },
    onRenameDraftChange = onRenameDraftChange,
    onSaveRename = onSaveRename,
    onCancelRename = onCancelRename,
    onBeginConversationShare = onBeginConversationShare,
    onConfirmConversationShare = onConfirmConversationShare,
    onRevokeConversationShare = onRevokeConversationShare,
    onDismissConversationShare = onDismissConversationShare,
  )
  scheduleSheetRequest?.let { req ->
    ChatScheduleSheet(
      request = req,
      gatewayId = gatewayId,
      scheduleState = activeChatConnection.chatScheduleState,
      busy = activeChatConnection.chatScheduleBusy,
      agents = activeChatConnection.agents,
      models = activeChatConnection.models,
      onDismiss = { scheduleSheetRequest = null },
      onLoadComposerPalette = onLoadComposerPalette,
      skillsRevision = activeChatConnection.skillsSyncRevision,
      onCreate = onCreateChatSchedule,
      onUpdate = onUpdateChatSchedule,
      onDelete = onDeleteChatSchedule,
      onActivateDraft = onActivateChatScheduleDraft,
      onTriggerNow = onTriggerChatScheduleNow,
    )
  }
  SideChatOverlays(
    sideChats = sideChats,
    sideChatState = sideChatState,
    gatewayId = gatewayId,
    parentConversationId = activeChatConnection.selectedConversationId,
    agents = activeChatConnection.agents,
    agentAvatars = activeChatConnection.agentAvatars,
    connected = activeChatConnection.realtimeStatus == "connected",
    onLoadMedia = onLoadMessageMedia,
    onCopyText = onCopyMessageText,
    onQuoteToMainChat = { quoted ->
      val next = ai.xopc.mobile.gateway.SideChatPresentation.formatQuoteForMainChat(quoted, assistantComposerValue.text)
      assistantComposerValue = TextFieldValue(next, selection = TextRange(next.length))
      onDraftChange(next)
    },
    onOpenConversation = { cid, agentId, title -> openConversationRoute(cid, agentId, title) },
  )
  if (musicPlayerOpen && activeMusic != null) MusicPlayerSheet(activeMusic, { musicPlayerOpen = false },
    onSource = {
      musicPlayerOpen = false
      openConversationRoute(activeMusic.conversationId)
    }, onDownload = { downloadMusic(activeMusic) })
  LaunchedEffect(activeMusic) { if (activeMusic == null) musicPlayerOpen = false }
  VoiceCallOverlay(
    voiceCall = voiceCall,
    voiceScope = voiceScope,
    voiceExpanded = voiceExpanded,
    onExpandedChange = { voiceExpanded = it },
    activeVoiceConversationId = activeVoiceConversationId,
    voicePermissionDenied = voicePermissionDenied,
    onDismissPermissionDenied = { voicePermissionDenied = false },
  )
}
}


internal fun ConnectionUiState.matchesComposer(gatewayId: String?, conversationId: String?): Boolean =
  profile?.gatewayId == gatewayId && selectedConversationId == conversationId

@Composable
private fun MainToolBridgeEffect(
  navState: MobileTabNavState,
  appearanceMode: String,
  colorScheme: String,
  language: String,
  visibleTabs: List<MobileTab>,
  onAppearanceModeChange: (String) -> Unit,
  onColorSchemeChange: (String) -> Unit,
  onOpenTabEditor: () -> Unit,
  getPendingQrScan: () -> Pair<String, (Result<String>) -> Unit>?,
  setPendingQrScan: (Pair<String, (Result<String>) -> Unit>?) -> Unit,
) {
  val latestAppearance by rememberUpdatedState(appearanceMode)
  val latestColorScheme by rememberUpdatedState(colorScheme)
  val latestLanguage by rememberUpdatedState(language)
  val latestVisibleTabs by rememberUpdatedState(visibleTabs)
  DisposableEffect(navState, onAppearanceModeChange, onColorSchemeChange) {
    fun wireTab(tab: MobileTab): String = when (tab) {
      MobileTab.Ada -> "ada"
      MobileTab.Conversations -> "conversations"
      MobileTab.Notes -> "notes"
      MobileTab.Automations -> "automations"
      MobileTab.Library -> "library"
      MobileTab.More -> "more"
      is MobileTab.PinnedSpace -> "space:${tab.spaceId}"
    }
    ai.xopc.mobile.gateway.MobileAppToolBridge.register(object : ai.xopc.mobile.gateway.MobileAppToolBridge.Hooks {
      override fun readUIState(): ai.xopc.mobile.gateway.MobileAppUIStateSnapshot =
        ai.xopc.mobile.gateway.MobileAppUIStateSnapshot(
          activeTab = wireTab(navState.selectedTab),
          visibleTabs = latestVisibleTabs.map(::wireTab),
          appearance = latestAppearance,
          colorPreset = latestColorScheme,
          language = latestLanguage,
        )

      override fun openUI(target: String, tab: String?, spaceId: String?): Boolean {
        navState.setSidebarOpen(false)
        return when (target) {
          "bottom_tab_editor" -> {
            onOpenTabEditor()
            true
          }
          "spaces_hub" -> {
            navState.openSidebarTool(MobileRoute.SpacesHub)
            true
          }
          "settings" -> {
            navState.openSidebarTool(MobileRoute.Settings())
            true
          }
          "search" -> {
            navState.openSidebarTool(MobileRoute.ConversationSearch())
            true
          }
          "space" -> {
            val id = spaceId?.trim().orEmpty()
            if (id.isEmpty()) false else {
              val pinnedTab = MobileTab.PinnedSpace(id)
              if (latestVisibleTabs.contains(pinnedTab)) {
                navState.selectTab(pinnedTab)
              } else {
                navState.push(MobileRoute.SpaceDetail(id))
              }
              true
            }
          }
          "tab" -> {
            val nextTab = when (tab) {
              "ada" -> MobileTab.Ada
              "conversations" -> MobileTab.Conversations
              "notes" -> MobileTab.Notes
              "automations" -> MobileTab.Automations
              "library" -> MobileTab.Library
              "more" -> MobileTab.More
              else -> null
            } ?: return false
            navState.selectTab(nextTab)
            true
          }
          else -> false
        }
      }

      override fun setAppearance(appearance: String?, colorPreset: String?): Pair<String, String> {
        val nextAppearance = appearance ?: latestAppearance
        val nextPreset = colorPreset ?: latestColorScheme
        if (appearance != null) onAppearanceModeChange(appearance)
        if (colorPreset != null) onColorSchemeChange(colorPreset)
        return nextAppearance to nextPreset
      }

      override fun startQrScan(invocationId: String, onComplete: (Result<String>) -> Unit): Boolean {
        if (getPendingQrScan() != null) return false
        setPendingQrScan(invocationId to onComplete)
        return true
      }

      override fun cancelScan(invocationId: String) {
        if (getPendingQrScan()?.first == invocationId) {
          setPendingQrScan(null)
        }
      }
    })
    onDispose {
      ai.xopc.mobile.gateway.MobileAppToolBridge.register(null)
    }
  }
}

@Composable
private fun MainGatewayChangeEffect(
  gatewayId: String?,
  connection: ConnectionUiState,
  assistantConversationId: String?,
  topRoute: MobileRoute?,
  rawTopRoute: MobileRoute?,
  activeTab: MobileTab,
  preboundStartupDraftRoute: MobileRoute.SessionChat?,
  navState: MobileTabNavState,
  onCloseSidebar: () -> Unit,
) {
  var previousGatewayId by remember { mutableStateOf(gatewayId) }
  val context = LocalContext.current
  LaunchedEffect(gatewayId, connection.gatewayChange) {
    val restored = connection.rememberedLastConversation
    val initialTab = if (connection.startupChatTab == LastChatTab.Ada) MobileTab.Ada else MobileTab.Conversations
    val signedInFromSettings = connection.gatewayChange == GatewayChange.CloudSignIn &&
      topRoute == MobileRoute.Settings("cloud-signin")
    val switchedFromConnections = connection.gatewayChange == GatewayChange.Switch &&
      topRoute == MobileRoute.Settings("gateways") && previousGatewayId != gatewayId
    if (signedInFromSettings || switchedFromConnections ||
      (connection.gatewayChange == GatewayChange.Switch || connection.gatewayChange == GatewayChange.Pair ||
        connection.gatewayChange == GatewayChange.CloudSignIn) &&
      previousGatewayId != gatewayId) {
      val cid = connection.selectedConversationId
      if (initialTab == MobileTab.Ada) {
        navState.resetForGatewaySwitch(
          initialConversationId = restored?.id,
          initialAgentId = restored?.agentId ?: connection.defaultAgentId,
          initialTab = MobileTab.Ada,
          initialTitle = restored?.title,
        )
      } else if (cid != null && cid != assistantConversationId &&
        (connection.localChatDraft || restored?.id == cid)) {
        navState.resetForGatewaySwitch(
          initialConversationId = cid,
          initialAgentId = connection.selectedAgentId.ifBlank { connection.defaultAgentId },
          initialTab = MobileTab.Conversations,
          initialTitle = restored?.takeIf { it.id == cid }?.title,
        )
      } else {
        navState.resetForGatewaySwitch()
      }
      onCloseSidebar()
      // Clear routes from the old gateway, then reopen only these gateway-independent settings.
      if (signedInFromSettings || switchedFromConnections) {
        navState.push(MobileRoute.Settings())
        if (switchedFromConnections) navState.push(MobileRoute.Settings("gateways"))
      }
      if (signedInFromSettings) {
        xopcShowToast(context, if (connection.gatewayProfiles.any { !it.isCloud })
          R.string.connections_signed_in_with_hosts else R.string.connections_signed_in)
      }
    } else if (topRoute is MobileRoute.Settings && (topRoute.section == "add" || topRoute.section == "add-link") &&
      connection.gatewayChange == GatewayChange.Pair) {
      navState.resetForGatewaySwitch()
      onCloseSidebar()
    } else if (previousGatewayId != null && previousGatewayId != gatewayId &&
      !(topRoute is MobileRoute.Settings && (topRoute.section == "gateways" || topRoute.section == "add" || topRoute.section == "add-link" || topRoute.section == "cloud-signin"))) {
      val cid = connection.selectedConversationId
      if (initialTab == MobileTab.Ada) {
        navState.resetForGatewaySwitch(
          initialConversationId = restored?.id,
          initialAgentId = restored?.agentId ?: connection.defaultAgentId,
          initialTab = MobileTab.Ada,
          initialTitle = restored?.title,
        )
      } else if (cid != null && cid != assistantConversationId &&
        (connection.localChatDraft || restored?.id == cid)) {
        navState.resetForGatewaySwitch(
          initialConversationId = cid,
          initialAgentId = connection.selectedAgentId.ifBlank { connection.defaultAgentId },
          initialTab = MobileTab.Conversations,
          initialTitle = restored?.takeIf { it.id == cid }?.title,
        )
      } else {
        navState.resetForGatewaySwitch()
      }
      onCloseSidebar()
    } else if (previousGatewayId == null && gatewayId != null) {
      if (initialTab == MobileTab.Ada && rawTopRoute == null && activeTab == MobileTab.Conversations) {
        navState.resetForGatewaySwitch(
          initialConversationId = restored?.id,
          initialAgentId = restored?.agentId ?: connection.defaultAgentId,
          initialTab = MobileTab.Ada,
          initialTitle = restored?.title,
        )
      } else if (preboundStartupDraftRoute != null) {
        navState.openOrdinaryChat(
          conversationId = preboundStartupDraftRoute.conversationId,
          agentId = preboundStartupDraftRoute.agentId,
          title = preboundStartupDraftRoute.title,
        )
      }
    }
    previousGatewayId = gatewayId
  }
}

@Composable
private fun MainBackHandlerEffect(
  enabled: Boolean,
  hasTransientUi: Boolean,
  sidebarOpen: Boolean,
  topRoute: MobileRoute?,
  gatewayBusy: Boolean,
  pairingBusy: Boolean,
  onDismissTransientUi: () -> Unit,
  onCloseSidebar: () -> Unit,
  onPopRoute: () -> Unit,
) {
  BackHandler(enabled = enabled) {
    if (hasTransientUi) {
      onDismissTransientUi()
      return@BackHandler
    }
    if (sidebarOpen) {
      onCloseSidebar()
      return@BackHandler
    }
    if (topRoute is MobileRoute.Settings) {
      if (topRoute.section == "gateways" && gatewayBusy) return@BackHandler
      if ((topRoute.section == "add" || topRoute.section == "add-link") && pairingBusy) return@BackHandler
    }
    onPopRoute()
  }
}

@Composable
private fun MainSimpleModals(
  isPaired: Boolean,
  connection: ConnectionUiState,
  spaces: List<ai.xopc.mobile.gateway.SpaceSummary>,
  spacesLayout: ai.xopc.mobile.gateway.SpacesLayout,
  tabEditorRequest: BottomTabEditorRequest?,
  onDismissTabEditor: () -> Unit,
  onApplySpacesLayout: suspend (ai.xopc.mobile.gateway.SpacesLayout) -> Unit,
  pendingToolQrScan: Pair<String, (Result<String>) -> Unit>?,
  onClearPendingToolQrScan: () -> Unit,
  onRenameDraftChange: (String) -> Unit,
  onSaveRename: () -> Unit,
  onCancelRename: () -> Unit,
  onBeginConversationShare: (String) -> Unit,
  onConfirmConversationShare: (Long, List<String>) -> Unit,
  onRevokeConversationShare: () -> Unit,
  onDismissConversationShare: () -> Unit,
) {
  tabEditorRequest?.let { editorReq ->
    BottomTabEditorSheet(
      spaces = spaces,
      layout = spacesLayout,
      assistantName = connection.me.agent?.displayName,
      assistantAvatar = connection.me.agentAvatar,
      assistantAppearance = connection.me.agent?.appearance ?: "loopi",
      request = editorReq,
      onDismiss = onDismissTabEditor,
      onApplyLayout = onApplySpacesLayout,
    )
  }
  pendingToolQrScan?.let { (_, callback) ->
    PairingQrScannerDialog(
      onDetected = { code ->
        onClearPendingToolQrScan()
        callback(Result.success(code))
      },
      onClose = {
        onClearPendingToolQrScan()
        callback(Result.failure(java.util.concurrent.CancellationException("Cancelled by user")))
      },
      onError = {
        onClearPendingToolQrScan()
        callback(Result.failure(IllegalStateException("Camera unavailable for QR scanning")))
      },
    )
  }
  if (connection.renameDraftId != null) {
    RenameConversationDialog(connection, onRenameDraftChange, onSaveRename, onCancelRename)
  }
  if (isPaired) {
    ConversationShareSheet(
      connection,
      onBeginConversationShare,
      onConfirmConversationShare,
      onRevokeConversationShare,
      onDismissConversationShare,
    )
  }
}

@Composable
private fun MainPredictiveBackEffect(
  enabled: Boolean,
  routeKey: String?,
  activeTab: MobileTab,
  onProgress: (fromRight: Boolean, progress: Float) -> Unit,
  onCommit: () -> Unit,
) {
  LaunchedEffect(enabled, routeKey, activeTab) {
    if (!enabled) {
      onProgress(false, 0f)
    }
  }
  PredictiveBackHandler(enabled = enabled) { progress ->
    try {
      progress.collect { event ->
        onProgress(
          event.swipeEdge == androidx.activity.BackEventCompat.EDGE_RIGHT,
          event.progress.coerceIn(0f, 1f),
        )
      }
      onCommit()
    } catch (_: kotlinx.coroutines.CancellationException) {
      // Cancelled back gesture settles cleanly in finally.
    } finally {
      onProgress(false, 0f)
    }
  }
}

@Composable
private fun MainShortcutEffect(
  isPaired: Boolean,
  navState: MobileTabNavState,
  onDismissOverlays: () -> Unit,
  onOpenNewChat: () -> Unit,
  onExternalPairingLink: (String) -> Unit = {},
) {
  val pendingShortcut by ai.xopc.mobile.XopcShortcutInbox.target.collectAsStateWithLifecycle()
  val pendingSpaceRemixUrl by ai.xopc.mobile.XopcSpaceRemixInbox.url.collectAsStateWithLifecycle()
  val pendingPairingLink by ai.xopc.mobile.XopcPairingLinkInbox.link.collectAsStateWithLifecycle()
  val pendingCloudOAuth by ai.xopc.mobile.gateway.CloudSocialAuthInbox.callbackUri.collectAsStateWithLifecycle()
  LaunchedEffect(pendingCloudOAuth, isPaired) {
    if (!isPaired || pendingCloudOAuth == null) return@LaunchedEffect
    if (navState.topRoute != MobileRoute.Settings("cloud-signin")) {
      onDismissOverlays()
      navState.push(MobileRoute.Settings("cloud-signin"))
    }
  }
  LaunchedEffect(pendingPairingLink) {
    if (pendingPairingLink == null) return@LaunchedEffect
    val link = ai.xopc.mobile.XopcPairingLinkInbox.consume() ?: return@LaunchedEffect
    onDismissOverlays()
    onExternalPairingLink(link)
  }
  LaunchedEffect(pendingSpaceRemixUrl, isPaired) {
    if (!isPaired || pendingSpaceRemixUrl == null) return@LaunchedEffect
    onDismissOverlays()
    navState.openSidebarTool(MobileRoute.SpacesHub)
  }
  LaunchedEffect(pendingShortcut, isPaired) {
    if (!isPaired || pendingShortcut == null) return@LaunchedEffect
    val target = ai.xopc.mobile.XopcShortcutInbox.consume() ?: return@LaunchedEffect
    onDismissOverlays()
    when (target) {
      ai.xopc.mobile.XopcShortcutInbox.TARGET_ASK -> {
        if (navState.selectedTab != MobileTab.Ada) {
          navState.selectTab(MobileTab.Ada)
        }
        navState.popToRoot(MobileTab.Ada)
      }
      ai.xopc.mobile.XopcShortcutInbox.TARGET_NEW_CHAT -> {
        if (navState.selectedTab != MobileTab.Conversations) {
          navState.selectTab(MobileTab.Conversations)
        }
        onOpenNewChat()
      }
    }
  }
}

@Composable
private fun MainUnreadSwipeCleanupEffect(
  controller: UnreadSwipeClearController,
  showBottomTabBar: Boolean,
  sidebarOpen: Boolean,
  showBottomChrome: Boolean,
  gatewayId: String?,
) {
  LaunchedEffect(showBottomTabBar, sidebarOpen) {
    if (!showBottomTabBar || sidebarOpen) {
      controller.cancelAndReset()
    }
  }
  LaunchedEffect(showBottomChrome) {
    if (!showBottomChrome) {
      controller.cancelAndReset()
    }
  }
  LaunchedEffect(gatewayId) {
    controller.cancelAndReset()
  }
}

