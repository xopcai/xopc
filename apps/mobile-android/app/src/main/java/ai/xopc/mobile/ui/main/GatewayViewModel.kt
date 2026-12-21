package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.DesktopChatTarget
import ai.xopc.mobile.gateway.loadDesktopChatTarget
import ai.xopc.mobile.gateway.loadDeviceConnections
import ai.xopc.mobile.gateway.setDeviceCapability
import org.json.JSONObject

import ai.xopc.mobile.gateway.ComposerPaletteItem
import ai.xopc.mobile.gateway.composerPaletteAsync
import ai.xopc.mobile.gateway.ProgressTaskEdit

import ai.xopc.mobile.theme.LanguagePreference
import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.GatewayProbe
import ai.xopc.mobile.gateway.GatewaySession
import ai.xopc.mobile.gateway.GeneratedMediaAccess
import ai.xopc.mobile.gateway.MobileCacheManager
import ai.xopc.mobile.gateway.SpaceBundleCache
import ai.xopc.mobile.gateway.GatewayHttpException
import ai.xopc.mobile.gateway.VoiceCallConnection
import ai.xopc.mobile.gateway.voiceConversationRequest
import ai.xopc.mobile.gateway.ChatScheduleMutationInput
import ai.xopc.mobile.gateway.ChatScheduleRepository
import ai.xopc.mobile.gateway.ChatScheduleState
import ai.xopc.mobile.gateway.ChatScheduleTriggerResult
import ai.xopc.mobile.gateway.ClarificationRepository
import ai.xopc.mobile.gateway.ClarificationRequest
import ai.xopc.mobile.gateway.ClarificationCommand
import ai.xopc.mobile.gateway.SecretRequestSubmitException
import ai.xopc.mobile.gateway.SecretRequestView
import ai.xopc.mobile.gateway.SecretSubmission
import ai.xopc.mobile.gateway.SessionApprovalGrant
import ai.xopc.mobile.gateway.ConversationRepository
import ai.xopc.mobile.gateway.NextTurnSuggestion
import ai.xopc.mobile.gateway.ConversationSummary
import ai.xopc.mobile.gateway.ConversationUnreadItem
import ai.xopc.mobile.gateway.ConversationUnreadSummary
import ai.xopc.mobile.gateway.ConversationTaskGroup
import ai.xopc.mobile.gateway.ConversationSharePreview
import ai.xopc.mobile.gateway.ConversationShare
import ai.xopc.mobile.gateway.ConversationContextRef
import ai.xopc.mobile.gateway.ChatAttachment
import ai.xopc.mobile.gateway.CameraCaptureStore
import ai.xopc.mobile.gateway.LocalConversationDraft
import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.ChatA2uiSurface
import ai.xopc.mobile.gateway.ChatMcpAppSurface
import ai.xopc.mobile.gateway.mergeChatA2uiSurfaces
import ai.xopc.mobile.gateway.mergeChatMcpAppSurfaces
import ai.xopc.mobile.gateway.mergeChatPreviewSurfaces
import ai.xopc.mobile.gateway.ConversationMedia
import ai.xopc.mobile.gateway.ChatOutbox
import ai.xopc.mobile.gateway.QueuedChatInput
import ai.xopc.mobile.gateway.PendingInput
import ai.xopc.mobile.gateway.ConversationModel
import ai.xopc.mobile.gateway.ModelSelection
import ai.xopc.mobile.gateway.NewSessionPreferences
import ai.xopc.mobile.gateway.NewSessionProjectIntent
import ai.xopc.mobile.gateway.ChatProjectScope
import ai.xopc.mobile.gateway.ConversationAgent
import ai.xopc.mobile.gateway.ConversationContext
import ai.xopc.mobile.gateway.SessionHandoffFromMeta
import ai.xopc.mobile.gateway.SessionHandoffLinkMeta
import ai.xopc.mobile.gateway.ContextEnvironmentOptions
import ai.xopc.mobile.gateway.ContextDirectoryPage
import ai.xopc.mobile.gateway.ConnectionWaitRepository
import ai.xopc.mobile.gateway.ConnectionWaitSnapshot
import ai.xopc.mobile.gateway.TaskWelcomeInfo
import ai.xopc.mobile.gateway.ProjectWelcomeInfo
import ai.xopc.mobile.gateway.ProgressRepository
import ai.xopc.mobile.gateway.ProgressTask
import ai.xopc.mobile.gateway.ConversationHistoryScope
import ai.xopc.mobile.gateway.ProgressProject
import ai.xopc.mobile.gateway.ProgressProjectSession
import ai.xopc.mobile.gateway.AutomationRepository
import ai.xopc.mobile.gateway.AutomationSummary
import ai.xopc.mobile.gateway.AutomationRunSummary
import ai.xopc.mobile.gateway.AutomationRunEvent
import ai.xopc.mobile.gateway.NoteRepository
import ai.xopc.mobile.gateway.FileRepository
import ai.xopc.mobile.gateway.ManagedFile
import ai.xopc.mobile.gateway.ManagedFileSpace
import ai.xopc.mobile.gateway.NoteSummary
import ai.xopc.mobile.gateway.NoteDetail
import ai.xopc.mobile.gateway.NoteSyncResult
import ai.xopc.mobile.gateway.NoteMetadataPatch
import ai.xopc.mobile.gateway.NoteHistoryEntry
import ai.xopc.mobile.gateway.NoteSnapshot
import ai.xopc.mobile.gateway.NoteShare
import ai.xopc.mobile.gateway.NoteAiPreview
import ai.xopc.mobile.gateway.NoteDraft
import ai.xopc.mobile.gateway.NoteDraftStore
import ai.xopc.mobile.gateway.ShareRepository
import ai.xopc.mobile.gateway.ShareItem
import ai.xopc.mobile.gateway.MemoryRepository
import ai.xopc.mobile.gateway.AssistantRepository
import ai.xopc.mobile.gateway.AssistantRecord
import ai.xopc.mobile.gateway.AssistantVoiceChoices
import ai.xopc.mobile.gateway.AssistantVoicePreference
import ai.xopc.mobile.gateway.BackoffPolicy
import ai.xopc.mobile.gateway.BlockedReason
import ai.xopc.mobile.gateway.NetworkStatus
import ai.xopc.mobile.gateway.RealtimeClient
import ai.xopc.mobile.gateway.SubscriptionSyncState
import ai.xopc.mobile.gateway.TopicSubscriptionState
import ai.xopc.mobile.gateway.TransportPhase
import ai.xopc.mobile.gateway.WakeupReason
import ai.xopc.mobile.gateway.NetworkEnvironment
import ai.xopc.mobile.gateway.classifyNetworkEnvironment
import ai.xopc.mobile.gateway.defaultNetworkChanges
import ai.xopc.mobile.gateway.RealtimeKeepAliveController
import ai.xopc.mobile.gateway.RunStreamEvent
import android.app.Application
import android.net.ConnectivityManager
import android.net.Uri
import android.provider.OpenableColumns
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Log
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.isActive
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.update
import java.util.UUID
import java.io.IOException

private fun Exception.isChatConnectionError(): Boolean = this is IOException ||
  (this is ai.xopc.mobile.gateway.GatewayHttpException && status in 502..504) || message == "NO_VERIFIED_ROUTE"

data class ProgressUiState(
  val gatewayId: String? = null,
  val tasks: List<ProgressTask> = emptyList(),
  val taskTotal: Int = 0,
  val loading: Boolean = false,
  val tasksError: Boolean = false,
  val loadingMore: Boolean = false,
  val moreError: Boolean = false,
  val detailTaskId: String? = null,
  val detailTask: ProgressTask? = null,
  val detailLoading: Boolean = false,
  val detailError: Boolean = false,
  val taskSearchText: String = "",
  val taskSearch: String = "",
  val commandBusy: Boolean = false,
  val commandError: Boolean = false,
  val editBusy: Boolean = false,
  val editError: Boolean = false,
  val editSavedRevision: Int = 0,
  val creatingTaskChat: Boolean = false,
  val createTaskChatError: Boolean = false,
  val agents: List<ConversationAgent> = emptyList(),
  val agentsLoading: Boolean = false,
  val agentsError: Boolean = false,
  val projects: List<ProgressProject> = emptyList(),
  val projectsLoading: Boolean = false,
  val projectsError: Boolean = false,
  val projectId: String? = null,
  val project: ProgressProject? = null,
  val projectTasks: List<ProgressTask> = emptyList(),
  val projectTasksLoading: Boolean = false,
  val projectTasksError: Boolean = false,
  val projectSessions: List<ProgressProjectSession> = emptyList(),
  val projectSessionsLoading: Boolean = false,
  val projectSessionsError: Boolean = false,
  val projectNotes: List<NoteSummary> = emptyList(),
  val projectNotesLoading: Boolean = false,
  val projectNotesError: Boolean = false,
  val projectAutomations: List<AutomationSummary> = emptyList(),
  val projectAutomationsLoading: Boolean = false,
  val projectAutomationsError: Boolean = false,
  val projectLoading: Boolean = false,
  val projectError: Boolean = false,
  val createBusy: Boolean = false,
  val createError: Boolean = false,
  val createSavedRevision: Int = 0,
  val createdTaskId: String? = null,
  val taskChatBusy: Boolean = false,
  val taskChatError: Boolean = false,
  val automations: AutomationUiState = AutomationUiState(),
)
data class AutomationUiState(
  val items: List<AutomationSummary> = emptyList(),
  val listLoading: Boolean = false,
  val listLoaded: Boolean = false,
  val listError: Boolean = false,
  val selectedId: String? = null,
  val detail: AutomationSummary? = null,
  val detailLoading: Boolean = false,
  val detailError: Boolean = false,
  val runs: List<AutomationRunSummary> = emptyList(),
  val runsError: Boolean = false,
  val selectedRunId: String? = null,
  val run: AutomationRunSummary? = null,
  val runLoading: Boolean = false,
  val runError: Boolean = false,
  val events: List<AutomationRunEvent> = emptyList(),
  val eventsError: Boolean = false,
  val actionBusy: Boolean = false,
  val actionError: Boolean = false,
  val editBusy: Boolean = false,
  val editError: Boolean = false,
  val editedRevision: Int = 0,
  val deleteBusy: Boolean = false,
  val deleteError: Boolean = false,
  val deletedId: String? = null,
  val runActionBusy: Boolean = false,
  val runActionError: Boolean = false,
  val rerunNavigationId: String? = null,
)
data class NotesUiState(
  val gatewayId: String? = null,
  val items: List<NoteSummary> = emptyList(),
  val search: String = "",
  val status: String = "",
  val total: Int = 0,
  val hasMore: Boolean = false,
  val loading: Boolean = false,
  val loadingMore: Boolean = false,
  val listError: Boolean = false,
  val moreError: Boolean = false,
  val selectedId: String? = null,
  val detail: NoteDetail? = null,
  val detailLoading: Boolean = false,
  val detailError: Boolean = false,
  val metadataBusy: Boolean = false,
  val metadataError: Boolean = false,
  val deleteBusy: Boolean = false,
  val deleteError: Boolean = false,
  val shareBusy: Boolean = false,
  val shareError: Boolean = false,
  val share: NoteShare? = null,
  val deletedNoteId: String? = null,
  val history: List<NoteHistoryEntry> = emptyList(),
  val historyLoading: Boolean = false,
  val historyError: Boolean = false,
  val snapshot: NoteSnapshot? = null,
  val snapshotLoading: Boolean = false,
  val snapshotError: Boolean = false,
  val restoreBusy: Boolean = false,
  val restoreError: Boolean = false,
  val restoredSnapshotId: String? = null,
  val draft: NoteDraft? = null,
  val drafts: List<NoteDraft> = emptyList(),
  val draftLoading: Boolean = false,
  val draftSaving: Boolean = false,
  val draftError: Boolean = false,
  val draftLimitReached: Boolean = false,
  val draftConflict: NoteDetail? = null,
  val draftSavedVersion: Long = 0,
  val draftSyncedVersion: Long = 0,
  val createdNoteId: String? = null,
)
data class MeUiState(
  val gatewayId: String? = null,
  val agent: AssistantRecord? = null,
  val agentLoading: Boolean = false,
  val agentCreating: Boolean = false,
  val agentError: Boolean = false,
  val unreadCount: Int = 0,
  val agentProfileSaving: Boolean = false,
  val agentProfileError: Boolean = false,
  val agentVoiceChoices: AssistantVoiceChoices? = null,
  val agentAvatar: Bitmap? = null,
  val loading: Boolean = false,
  val error: Boolean = false,
)

enum class GatewayChange { Switch, Pair }

data class ChatSessionSnapshot(
  val conversationId: String,
  val messages: List<ConversationMessage> = emptyList(),
  val liveMessages: List<ConversationMessage> = emptyList(),
  val activeRunId: String? = null,
  internal val runProgress: AssistantRunProgress = AssistantRunProgress(),
  val historyTranscriptId: String? = null,
  val historyLastSeq: Long? = null,
  val historyBefore: String? = null,
  val draftText: String = "",
  val draftRefs: List<ConversationContextRef> = emptyList(),
  val draftAttachments: List<ChatAttachment> = emptyList(),
  val pendingInput: PendingInput? = null,
  val sending: Boolean = false,
  val optimisticText: String = "",
  val chatSendMessageId: String? = null,
  val optimisticPreviousUserId: String? = null,
  val models: List<ConversationModel> = emptyList(),
  val selectedModelId: String = "",
  val thinkingLevel: String = "off",
  val serviceTier: String = "default",
  val modelConfigVersion: Long? = null,
  val agents: List<ConversationAgent> = emptyList(),
  val agentAvatars: Map<String, Bitmap> = emptyMap(),
  val selectedAgentId: String = "",
  val context: ConversationContext? = null,
  val clarification: ClarificationRequest? = null,
  val secretRequests: List<SecretRequestView> = emptyList(),
  val connectionWait: ConnectionWaitUiState = ConnectionWaitUiState(),
  val taskWelcome: TaskWelcomeInfo? = null,
  val projectWelcome: ProjectWelcomeInfo? = null,
  val desktopChatTarget: DesktopChatTarget? = null,
  val draftModelReady: Boolean = true,
  val handoffFrom: SessionHandoffFromMeta? = null,
  val handoffs: List<SessionHandoffLinkMeta> = emptyList(),
  val chatScheduleState: ChatScheduleState? = null,
)

data class ConnectionUiState(
  val clarification: ClarificationRequest? = null,
  val clarificationBusy: Boolean = false,
  val clarificationError: String? = null,
  val secretRequests: List<SecretRequestView> = emptyList(),
  val secretRequestBusy: Boolean = false,
  val secretRequestError: String? = null,
  val chatScheduleState: ChatScheduleState? = null,
  val chatScheduleBusy: Boolean = false,
  val profile: GatewayProfile? = null,
  val gatewayProfiles: List<GatewayProfile> = emptyList(),
  val gatewayProbes: Map<String, GatewayProbeUiState> = emptyMap(),
  val gatewayBusy: Boolean = false,
  val gatewayChange: GatewayChange? = null,
  val gatewayError: String? = null,
  val restoring: Boolean = false,
  val pairing: Boolean = false,
  val confirmationCode: String? = null,
  val error: String? = null,
  val conversations: List<ConversationSummary> = emptyList(),
  val conversationUnreadTotal: Int = 0,
  val conversationUnreadById: Map<String, ConversationUnreadItem> = emptyMap(),
  val conversationUnreadSummaryLoaded: Boolean = false,
  val conversationsActiveRunCount: Int = 0,
  val spacesSyncRevision: Int = 0,
  val skillsSyncRevision: Int = 0,
  val adaActiveRun: Boolean = false,
  val assistantUnreadSnapshot: ConversationUnreadItem? = null,
  val conversationTaskGroups: Map<String, ConversationTaskGroup> = emptyMap(),
  val conversationSearch: String = "",
  val selectedConversationId: String? = null,
  val desktopChatTarget: DesktopChatTarget? = null,
  val taskConversationTaskId: String? = null,
  val automationConfigurationChat: Boolean = false,
  val taskScopeLoading: Boolean = false,
  val localChatDraft: Boolean = false,
  val messages: List<ConversationMessage> = emptyList(),
  val handoffFrom: SessionHandoffFromMeta? = null,
  val handoffs: List<SessionHandoffLinkMeta> = emptyList(),
  val handoffSubmitting: Boolean = false,
  val handoffError: String? = null,
  val savingMessageNoteId: String? = null,
  val messageNoteFeedback: MessageNoteFeedback? = null,
  val recentConversations: List<ConversationSummary>? = null,
  val recentConversationsNextOffset: Int? = null,
  val recentConversationsNextCursor: String? = null,
  val recentConversationsLoading: Boolean = false,
  val recentConversationsError: Boolean = false,
  val sidebarDisplay: SidebarDisplayState = SidebarDisplayState(),
  val conversationsLoading: Boolean = false,
  val conversationsError: Boolean = false,
  val conversationResultsQuery: String = "",
  val conversationsLoadingMore: Boolean = false,
  val conversationsHasMore: Boolean = false,
  val conversationsMoreError: Boolean = false,
  val conversationShareId: String? = null,
  val conversationShareRevoked: Boolean = false,
  val conversationSharePreview: ConversationSharePreview? = null,
  val conversationShareBusy: Boolean = false,
  val conversationShareError: Boolean = false,
  val conversationShareResult: ConversationShare? = null,
  val discardingDraftId: String? = null,
  val discardDraftError: Boolean = false,
  val renameDraftId: String? = null,
  val renameDraftText: String = "",
  val renamingConversation: Boolean = false,
  val renameError: Boolean = false,
  val pinningConversationId: String? = null,
  val pinActionError: Boolean = false,
  val archivingConversationId: String? = null,
  val archiveActionError: Boolean = false,
  val pendingDeleteId: String? = null,
  val hiddenConversationIds: Set<String> = emptySet(),
  val deleteCommitting: Boolean = false,
  val deleteActionError: Boolean = false,
  val batchConversationBusy: Boolean = false,
  val batchConversationFailedIds: List<String> = emptyList(),
  val batchConversationRevision: Int = 0,
  val historyLoading: Boolean = false,
  val historyTranscriptId: String? = null,
  val historyLastSeq: Long? = null,
  val musicJobsRevision: Int = 0,
  val historyBefore: String? = null,
  val historyLoadingOlder: Boolean = false,
  val historyOlderError: Boolean = false,
  val chatError: Boolean = false,
  val chatSyncError: Boolean = false,
  val realtimeStatus: String = "offline",
  val realtimeNoticeStage: Int = 0,
  val queuedInputs: List<QueuedChatInput> = emptyList(),
  val transportPhase: TransportPhase = TransportPhase.AVAILABLE,
  val blockedReason: BlockedReason? = null,
  val subscriptionSyncState: SubscriptionSyncState = SubscriptionSyncState.EMPTY,
  val sending: Boolean = false,
  val optimisticText: String = "",
  val chatSendSequence: Long = 0,
  val chatSendMessageId: String? = null,
  val optimisticPreviousUserId: String? = null,
  val sendError: Boolean = false,
  val sendErrorDetail: String? = null,
  val sendRejected: Boolean = false,
  val pendingInput: PendingInput? = null,
  val nextTurnSuggestion: NextTurnSuggestion? = null,
  val draftText: String = "",
  val draftRefs: List<ConversationContextRef> = emptyList(),
  val draftAttachments: List<ChatAttachment> = emptyList(),
  val attachmentLoading: Boolean = false,
  val attachmentError: Boolean = false,
  val referencePicker: ReferencePickerUiState = ReferencePickerUiState(),
  val chatNavigationId: String? = null,
  val projectChatOriginId: String? = null,
  val restoringHomeChat: Boolean = false,
  val creatingConversation: Boolean = false,
  val draftModelLoading: Boolean = false,
  val draftModelReady: Boolean = true,
  val activeRunId: String? = null,
  val stoppingRun: Boolean = false,
  val stopError: Boolean = false,
  val runError: Boolean = false,
  val liveMessages: List<ConversationMessage> = emptyList(),
  internal val runProgress: AssistantRunProgress = AssistantRunProgress(),
  val models: List<ConversationModel> = emptyList(),
  val selectedModelId: String = "",
  val thinkingLevel: String = "off",
  val serviceTier: String = "default",
  val modelConfigVersion: Long? = null,
  val modelsLoading: Boolean = false,
  val modelSaving: Boolean = false,
  val modelError: Boolean = false,
  val approvalTier: String = "auto",
  val interactionMode: String = "default",
  val approvalGrants: List<SessionApprovalGrant> = emptyList(),
  val approvalSaving: Boolean = false,
  val approvalError: String? = null,
  val agents: List<ConversationAgent> = emptyList(),
  val agentAvatars: Map<String, Bitmap> = emptyMap(),
  val selectedAgentId: String = "",
  val defaultAgentId: String = "main",
  val agentsLoading: Boolean = false,
  val agentError: Boolean = false,
  val context: ConversationContext? = null,
  val contextLoading: Boolean = false,
  val contextError: Boolean = false,
  val contextPanel: ContextPanelUiState = ContextPanelUiState(),
  val connectionWait: ConnectionWaitUiState = ConnectionWaitUiState(),
  val taskWelcome: TaskWelcomeInfo? = null,
  val projectWelcome: ProjectWelcomeInfo? = null,
  val progress: ProgressUiState = ProgressUiState(),
  val notes: NotesUiState = NotesUiState(),
  val shares: ShareCenterUiState = ShareCenterUiState(),
  val me: MeUiState = MeUiState(),
  val assistantChatSnapshot: ChatSessionSnapshot? = null,
  val unavailableConversationId: String? = null,
  val unavailableConversationRevision: Int = 0,
) {
  val activeSecretRequest: SecretRequestView?
    get() = secretRequests.firstOrNull { it.status == "pending" }

  val liveText: String = liveMessages.joinToString("\n\n") { it.text }

  internal fun isConversationDeleting(id: String?): Boolean =
    id != null && (pendingDeleteId == id || id in hiddenConversationIds)

  internal fun conversationSummary(id: String?): ConversationSummary? =
    conversations.firstOrNull { it.id == id }
      ?: recentConversations?.firstOrNull { it.id == id }
      ?: sidebarDisplay.pinnedSessions.firstOrNull { it.id == id }
      ?: sidebarDisplay.inboxSessions.firstOrNull { it.id == id }
      ?: sidebarDisplay.archivedConversations.firstOrNull { it.id == id }
      ?: sidebarDisplay.projectGroups.firstNotNullOfOrNull { g -> g.sessions.firstOrNull { it.id == id } }

  internal fun snapshotCurrentChat(): ChatSessionSnapshot? {
    val id = selectedConversationId ?: return null
    return ChatSessionSnapshot(
      conversationId = id,
      messages = messages,
      liveMessages = liveMessages,
      activeRunId = activeRunId,
      runProgress = runProgress,
      historyTranscriptId = historyTranscriptId,
      historyLastSeq = historyLastSeq,
      historyBefore = historyBefore,
      draftText = draftText,
      draftRefs = draftRefs,
      draftAttachments = draftAttachments,
      pendingInput = pendingInput,
      sending = sending,
      optimisticText = optimisticText,
      chatSendMessageId = chatSendMessageId,
      optimisticPreviousUserId = optimisticPreviousUserId,
      models = models,
      selectedModelId = selectedModelId,
      thinkingLevel = thinkingLevel,
      serviceTier = serviceTier,
      modelConfigVersion = modelConfigVersion,
      agents = agents,
      agentAvatars = agentAvatars,
      selectedAgentId = selectedAgentId,
      context = context,
      clarification = clarification,
      secretRequests = secretRequests,
      connectionWait = connectionWait,
      taskWelcome = taskWelcome,
      projectWelcome = projectWelcome,
      desktopChatTarget = desktopChatTarget,
      draftModelReady = draftModelReady,
      handoffFrom = handoffFrom,
      handoffs = handoffs,
      chatScheduleState = chatScheduleState,
    )
  }

  /**
   * Returns a view strictly bound to Ada's assistant conversation so AdaRoot (L0)
   * never displays an ordinary chat's messages, draft, or active run while SessionChat (L1) is pushed.
   */
  internal fun forAdaRoot(): ConnectionUiState {
    val assistantId = me.agent?.conversationId ?: return this
    if (selectedConversationId == assistantId) return this
    val snap = assistantChatSnapshot?.takeIf { it.conversationId == assistantId }
    return if (snap != null) {
      copy(
        selectedConversationId = assistantId,
        taskConversationTaskId = null,
        automationConfigurationChat = false,
        projectChatOriginId = null,
        messages = snap.messages,
        liveMessages = snap.liveMessages,
        activeRunId = snap.activeRunId,
        runProgress = snap.runProgress,
        historyLoading = false,
        historyTranscriptId = snap.historyTranscriptId,
        historyLastSeq = snap.historyLastSeq,
        historyBefore = snap.historyBefore,
        draftText = snap.draftText,
        draftRefs = snap.draftRefs,
        draftAttachments = snap.draftAttachments,
        pendingInput = snap.pendingInput,
        sending = snap.sending,
        optimisticText = snap.optimisticText,
        chatSendMessageId = snap.chatSendMessageId,
        optimisticPreviousUserId = snap.optimisticPreviousUserId,
        models = snap.models,
        selectedModelId = snap.selectedModelId,
        thinkingLevel = snap.thinkingLevel,
        serviceTier = snap.serviceTier,
        modelConfigVersion = snap.modelConfigVersion,
        agents = snap.agents,
        agentAvatars = snap.agentAvatars,
        selectedAgentId = snap.selectedAgentId,
        context = snap.context,
        clarification = snap.clarification,
        secretRequests = snap.secretRequests,
        secretRequestBusy = false,
        secretRequestError = null,
        chatScheduleState = snap.chatScheduleState,
        chatScheduleBusy = false,
        handoffFrom = snap.handoffFrom,
        handoffs = snap.handoffs,
        connectionWait = snap.connectionWait,
        taskWelcome = null,
        projectWelcome = null,
        desktopChatTarget = snap.desktopChatTarget,
        draftModelReady = snap.draftModelReady,
        chatError = false,
      )
    } else {
      copy(
        selectedConversationId = assistantId,
        taskConversationTaskId = null,
        automationConfigurationChat = false,
        projectChatOriginId = null,
        messages = emptyList(),
        liveMessages = emptyList(),
        activeRunId = null,
        runProgress = AssistantRunProgress(),
        historyLoading = true,
        draftText = "",
        draftRefs = emptyList(),
        draftAttachments = emptyList(),
        pendingInput = null,
        sending = false,
        optimisticText = "",
        secretRequests = emptyList(),
        secretRequestBusy = false,
        secretRequestError = null,
        chatScheduleState = null,
        chatScheduleBusy = false,
        chatError = false,
      )
    }
  }
}

internal fun suggestionPollDelay(attempt: Int): Long? = when {
  attempt < 5 -> 600L
  attempt < 23 -> 1200L
  else -> null
}

internal fun ConnectionUiState.canSuggestNextTurn(): Boolean =
  historyTranscriptId != null && selectedConversationId != null && realtimeStatus == "connected" &&
    !historyLoading && !sending && draftModelReady && !modelSaving && !attachmentLoading &&
    draftText.isEmpty() && draftRefs.isEmpty() && draftAttachments.isEmpty() && pendingInput == null &&
    activeRunId == null && clarification == null && activeSecretRequest == null && connectionWait.snapshot?.wait == null

data class ConnectionWaitUiState(val gatewayId: String? = null, val conversationId: String? = null,
  val snapshot: ConnectionWaitSnapshot? = null, val loading: Boolean = false, val error: Boolean = false)

data class MessageNoteFeedback(val messageId: String, val saved: Boolean)

data class ReferencePickerItem(val kind: String, val id: String, val title: String,
  val description: String, val version: String)
data class ReferencePickerUiState(val gatewayId: String? = null, val conversationId: String? = null,
  val kind: String = "", val query: String = "", val items: List<ReferencePickerItem> = emptyList(),
  val loading: Boolean = false, val error: Boolean = false)
data class ContextPanelUiState(val gatewayId: String? = null, val conversationId: String? = null,
  val mode: String = "", val loading: Boolean = false, val error: Boolean = false,
  val projects: List<ProgressProject> = emptyList(),
  val environment: ContextEnvironmentOptions? = null,
  val directories: ContextDirectoryPage? = null,
  val files: List<ManagedFile> = emptyList(), val filePath: String = "", val fileQuery: String = "",
  val saving: Boolean = false)

data class ShareCenterUiState(val gatewayId: String? = null, val items: List<ShareItem> = emptyList(),
  val loading: Boolean = false, val busyId: String? = null, val error: Boolean = false)

data class GatewayProbeUiState(val phase: String = "checking", val result: GatewayProbe? = null,
  val error: String? = null)

internal fun ConnectionUiState.canQueueChat(content: String): Boolean =
  (!historyTranscriptId.isNullOrBlank() || (localChatDraft && taskConversationTaskId == null)) && !taskScopeLoading &&
    blockedReason == null && !content.trimStart().startsWith("/")

private data class PendingNoteDeletion(val gatewayId: String, val id: String,
  val revision: Long, val mutationId: String)

private data class RestoredComposer(val draft: LocalConversationDraft?, val text: String,
  val refs: List<ConversationContextRef>, val attachments: List<ChatAttachment>,
  val pending: PendingInput?)

class GatewayViewModel internal constructor(application: Application, private val session: GatewaySession) :
  AndroidViewModel(application) {
  constructor(application: Application) : this(application, GatewaySession(application))
  internal val mobilePush = ai.xopc.mobile.gateway.MobilePushClient(application, session)
  val generatedMediaAccess = GeneratedMediaAccess(session)
  val modelSettingsAccess = ai.xopc.mobile.gateway.ModelSettingsAccess(session)
  val spaceLibraryAccess = ai.xopc.mobile.gateway.SpaceLibraryAccess(session)
  val spacesAccess = ai.xopc.mobile.gateway.SpacesAccess(session)
  private val conversations = ConversationRepository(session, application)
  private val outboxWake = Channel<Unit>(Channel.CONFLATED)
  private val clarificationRepository = ClarificationRepository(session)
  private val chatScheduleRepository = ChatScheduleRepository(session)
  private var chatScheduleJob: Job? = null
  private var chatScheduleRevision: Int = 0
  private var clarificationJob: Job? = null
  private var clarificationAttempt: Triple<String, ClarificationCommand, String>? = null
  private var secretRequestJob: Job? = null
  private var secretRequestPollJob: Job? = null
  private var secretRequestRevision: Int = 0
  private val connectionWaitRepository = ConnectionWaitRepository(session)
  private val progressRepository = ProgressRepository(session)
  private val automationRepository = AutomationRepository(session)
  val assistantOverviewAccess = ai.xopc.mobile.gateway.AssistantOverviewAccess(session, automationRepository)
  private val noteRepository = NoteRepository(session)
  @Volatile private var unfilteredNotes: NotesUiState? = null
  private val fileRepository = FileRepository(session)
  internal val noteRecordings = ai.xopc.mobile.gateway.NoteRecordingsAccess(session)
  private val shareRepository = ShareRepository(session)
  val memoryRepository = MemoryRepository(session)
  private val assistantRepository = AssistantRepository(session)
  private val noteDraftStore = NoteDraftStore(application)
  private val realtime = RealtimeClient(session, ai.xopc.mobile.gateway.DeviceTools(application, session))
  internal val browserPreview = ai.xopc.mobile.gateway.BrowserPreviewAccess(session, realtime)
  internal val sideChats = SideChatController(application, session, realtime, viewModelScope)
  internal val chatStarters = ChatStartersController(application, session, viewModelScope)
  val cacheManager: MobileCacheManager = MobileCacheManager.create(
    context = application,
    chatHistoryDiskUsageBytes = conversations::historyCacheDiskUsageBytes,
    clearChatHistory = conversations::clearHistoryCache,
    clearSecureStoreMetadata = conversations::clearMetadataCaches,
    clearChatStartersSnapshots = chatStarters::clearCachedSnapshots,
    clearInMemoryChatCaches = ::clearInMemorySnapshots,
    hasChatMetadataMemoryEntries = ::hasInMemoryChatCaches,
    clearMediaMemoryCaches = ::clearCapabilityLogoCache,
    hasMediaMemoryEntries = ::hasCapabilityLogoCacheEntries,
    spaceBundleCache = SpaceBundleCache.shared(application),
  )
  private val mutableState = MutableStateFlow(ConnectionUiState(restoring = true))
  private var restoreStarted = false
  private var preferOrdinaryHomeDraft = false
  private val knownLocalDraftIds = hashSetOf<String>()
  private val cachedChatSnapshots = LinkedHashMap<String, ChatSessionSnapshot>()
  private val streamBuffer = ChatStreamBuffer()
  private val closedNarrations = hashSetOf<String>()
  private var streamCommitJob: Job? = null
  val state = mutableState.asStateFlow()
  private var listRevision = 0
  private var listSearch = ""
  private var conversationHistoryScope: ConversationHistoryScope? = null
  private var searchJob: Job? = null
  private var recentConversationsJob: Job? = null
  private var sidebarProjectsJob: Job? = null
  private var sidebarArchivedJob: Job? = null
  private var remoteConversationOffset = 0
  private var remoteConversationCursor: String? = null
  private var historyRevision = 0
  private val importingDraftAttachments = mutableSetOf<Pair<String, String>>()
  private var contextRevision = 0
  private var historyJob: Job? = null
  private var desktopTargetJob: Job? = null
  private var olderHistoryJob: Job? = null
  private var runStateJob: Job? = null
  private var modelJob: Job? = null
  private var interactionPolicyJob: Job? = null
  private var agentJob: Job? = null
  private var contextJob: Job? = null
  private var contextPanelJob: Job? = null
  private var contextPanelRevision = 0
  private var markAllOrdinaryReadSeq = 0L
  private var markAssistantReadSeq = 0L
  private var connectionWaitJob: Job? = null
  private var connectionWaitRevision = 0
  private var referenceJob: Job? = null
  private var referenceRevision = 0
  private var progressJob: Job? = null
  private var progressMoreJob: Job? = null
  private var progressDetailJob: Job? = null
  private var progressCommandJob: Job? = null
  private var progressEditJob: Job? = null
  private var projectsJob: Job? = null
  private var projectDetailJob: Job? = null
  private var automationJob: Job? = null
  private var notesJob: Job? = null
  private var sharesJob: Job? = null
  private var sharesRevision = 0
  private var assistantJob: Job? = null
  @Volatile private var viewedAdaConversationId: String? = null
  @Volatile private var viewedAdaTranscriptId: String? = null
  @Volatile private var viewedSessionConversationId: String? = null
  @Volatile private var viewedSessionTranscriptId: String? = null
  private var noteDetailJob: Job? = null
  private var noteHistoryJob: Job? = null
  private var noteSnapshotJob: Job? = null
  private var noteRestoreJob: Job? = null
  private var pendingNoteDeletion: PendingNoteDeletion? = null
  private var noteDraftJob: Job? = null
  private var noteAutoSaveJob: Job? = null
  private var noteCloseAfterSave = false
  private val noteDraftLock = Mutex()
  private var notesRevision = 0
  private var noteDetailRevision = 0
  private var automationRevision = 0
  private var progressRevision = 0
  private var progressDetailRevision = 0
  private var progressCommandRevision = 0
  private var projectsRevision = 0
  private var projectDetailRevision = 0
  private var createTaskSignature = ""
  private var createTaskKey = ""
  private var realtimeJob: Job? = null
  private var realtimeNoticeJob: Job? = null
  private var realtimeReadyRevision = 0
  private var realtimeEnabled = false
  private var phoneOffline = false
  private var returnedFromBackground = false
  private var backgroundedAtMs: Long? = null

  init {
    viewModelScope.launch {
      mutableState.map { Triple(it.profile?.gatewayId, it.profile?.deviceId, it.realtimeStatus) }
        .distinctUntilChanged().collect { outboxWake.trySend(Unit) }
    }
    viewModelScope.launch { drainOutbox() }
    viewModelScope.launch {
      var retryMs = 2_000L
      mutableState.map { state ->
        state.selectedConversationId?.takeIf { state.chatSyncError && state.realtimeStatus == "connected" &&
          !state.historyLoading && !state.draftModelLoading && !state.sending }
      }.distinctUntilChanged().collectLatest { id ->
        if (id == null) {
          // Briefly clearing the error during a retry must not reset the backoff.
          delay(15_000)
          retryMs = 2_000L
          return@collectLatest
        }
        while (realtimeEnabled && mutableState.value.chatSyncError && mutableState.value.selectedConversationId == id) {
          delay(retryMs)
          if (!realtimeEnabled) break
          if (returnedFromBackground) {
            retryMs = 15_000L
            continue
          }
          retryMs = (retryMs * 2).coerceAtMost(15_000L)
          refreshChatAfterConnection(id)
        }
      }
    }
    application.getSystemService(ConnectivityManager::class.java)?.let { connectivity ->
      viewModelScope.launch {
        var routeCheck: Job? = null
        var pendingNetworkLoss = false
        var previous = connectivity.activeNetwork
        phoneOffline = previous == null
        session.updateNetworkEnvironment(connectivity.classifyNetworkEnvironment(previous))
        realtime.onNetworkChanged(if (previous == null) NetworkStatus.OFFLINE else NetworkStatus.ONLINE)
        connectivity.defaultNetworkChanges().catch {
          phoneOffline = false
          session.updateNetworkEnvironment(NetworkEnvironment.OTHER)
          if (realtimeEnabled) realtime.onNetworkChanged(NetworkStatus.UNKNOWN)
        }.collectLatest { event ->
          val network = when {
            event.network == null -> {
              pendingNetworkLoss = true
              delay(400)
              connectivity.activeNetwork
            }
            event.pathChanged -> {
              delay(250)
              connectivity.activeNetwork
            }
            else -> event.network
          }
          val changed = event.pathChanged || network != previous || (pendingNetworkLoss && network != null)
          pendingNetworkLoss = false
          previous = network
          phoneOffline = network == null
          val environment = connectivity.classifyNetworkEnvironment(network)
          if (changed) session.updateNetworkEnvironment(environment)
          if (changed && realtimeEnabled) {
            routeCheck?.cancel()
            val frames = realtime.inboundFrameCount()
            realtime.onNetworkChanged(if (network == null) NetworkStatus.OFFLINE else NetworkStatus.ONLINE)
            // A slow route check must not hold up observation of the next network.
            if (network != null) routeCheck = launch {
              delay(700)
              val switched = runInterruptible(Dispatchers.IO) {
                runCatching { session.evaluateBestRoute(environment, forceFailover = false) }.getOrDefault(false)
              }
              if (switched) {
                session.currentProfile()?.let { updated ->
                  mutableState.update { it.copy(profile = updated) }
                }
                if (realtimeEnabled && frames == realtime.inboundFrameCount()) realtime.retryNow()
              }
            }
          }
        }
      }
    }
    viewModelScope.launch {
      var prevActiveRun = false
      mutableState.collect { current ->
        val active = current.activeRunId != null
        if (prevActiveRun && !active && returnedFromBackground) {
          RealtimeKeepAliveController.stop(getApplication())
        }
        prevActiveRun = active
      }
    }
    viewModelScope.launch(Dispatchers.IO) {
      delay(5_000)
      runCatching { cacheManager.performStartupHygiene() }
    }
  }

  /**
   * Clears in-memory view/list/session snapshots after user-triggered cache cleanup.
   * Never touches authentication, gateway profiles, preferences, or unsent drafts.
   */
  fun clearInMemorySnapshots() {
    spaceLibraryAccess.clearCache()
    generatedMediaAccess.clearCache()
    realtime.clearBootstrapCache()
    unfilteredNotes = null
    viewModelScope.launch(Dispatchers.Main.immediate) {
      unfilteredNotes = null
      cachedChatSnapshots.clear()
    }
  }

  private fun hasInMemoryChatCaches(): Boolean =
    conversations.hasMetadataCacheEntries() ||
      chatStarters.hasCachedSnapshots() ||
      spaceLibraryAccess.hasCachedEntries() ||
      generatedMediaAccess.hasCachedEntries() ||
      unfilteredNotes != null ||
      cachedChatSnapshots.isNotEmpty()

  override fun onCleared() {
    RealtimeKeepAliveController.stop(getApplication())
    Thread({ runCatching { session.disconnect() } }, "xopc-session-close").apply { isDaemon = true }.start()
    super.onCleared()
  }
  private var pairingJob: Job? = null
  private var cancelPairingJob: Job? = null
  private var gatewayProbeGeneration = 0
  private var draftWriteJob: Job? = null
  private var suggestionJob: Job? = null
  private var suggestionLocale: String? = null
  private var suggestionImpression: SuggestionImpression? = null
  private var acceptedSuggestion: SuggestionImpression? = null

  private data class SuggestionImpression(val gatewayId: String, val deviceId: String, val suggestion: NextTurnSuggestion,
    val impressionId: String = UUID.randomUUID().toString(), val acceptance: Job? = null)
  private var refWriteJob: Job? = null
  private var deleteJob: Job? = null
  private val draftWriteLock = Mutex()
  private val sendLocksByConversation = mutableMapOf<String, Mutex>()
  private val inFlightSendsByConversation = mutableMapOf<String, Int>()
  private val inFlightMessageIdsByConversation = mutableMapOf<String, MutableSet<String>>()

  fun loadAssistant() {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    if (mutableState.value.me.agentCreating) return
    assistantJob?.cancel()
    mutableState.update { state ->
      val previous = state.me.takeIf { it.gatewayId == gatewayId } ?: MeUiState(gatewayId)
      state.copy(me = previous.copy(agentLoading = true, agentError = false))
    }
    assistantJob = viewModelScope.launch {
      try {
        val agent = runInterruptible(Dispatchers.IO) { assistantRepository.get() }
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(me = it.me.copy(agent = agent, agentAvatar = null,
            agentLoading = false))
        }
        if (agent?.appearance == "custom") {
          val avatar = runInterruptible(Dispatchers.IO) { loadAssistantAvatar(agent) }
          if (mutableState.value.profile?.gatewayId == gatewayId &&
            mutableState.value.me.agent?.agentId == agent.agentId) mutableState.update {
            it.copy(me = it.me.copy(agentAvatar = avatar))
          }
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(me = it.me.copy(agentLoading = false, agentError = true))
        }
      }
    }
  }

  fun openAssistant() = openAssistant(remember = true)

  fun updateUnreadViewingContext(
    adaConversationId: String?,
    adaTranscriptId: String?,
    sessionConversationId: String?,
    sessionTranscriptId: String?,
  ) {
    viewedAdaConversationId = adaConversationId
    viewedAdaTranscriptId = adaTranscriptId
    viewedSessionConversationId = sessionConversationId
    viewedSessionTranscriptId = sessionTranscriptId
  }

  fun markConversationRead(conversationId: String, transcriptId: String?, lastSeq: Long?) {
    val profile = mutableState.value.profile ?: return
    val gatewayId = profile.gatewayId
    val existing = mutableState.value.conversationUnreadById[conversationId]
    val resolvedTranscript = transcriptId?.takeIf { it.isNotBlank() } ?: existing?.transcriptId ?: return
    val resolvedSeq = lastSeq ?: existing?.lastSeq ?: 0L
    val prevMap = mutableState.value.conversationUnreadById
    val prevTotal = mutableState.value.conversationUnreadTotal
    val prevLoaded = mutableState.value.conversationUnreadSummaryLoaded
    if (existing != null && existing.unreadCount > 0 && resolvedSeq >= existing.lastSeq) {
      val nextMap = prevMap.toMutableMap().apply {
        if (existing.hasActiveRun || !prevLoaded) put(conversationId, existing.copy(unreadCount = 0))
        else remove(conversationId)
      }
      mutableState.update {
        it.copy(
          conversationUnreadById = nextMap,
          conversationUnreadTotal = nextMap.values.sumOf { item -> item.unreadCount },
        )
      }
    }
    viewModelScope.launch {
      try {
        val result = runInterruptible(Dispatchers.IO) {
          assistantRepository.markConversationRead(gatewayId, conversationId, resolvedTranscript, resolvedSeq)
        }
        if (mutableState.value.profile != profile) return@launch
        if (result != null) {
          mutableState.update { state ->
            val currentItem = state.conversationUnreadById[conversationId]
            val activeRun = currentItem?.hasActiveRun == true
            val nextMap = state.conversationUnreadById.toMutableMap()
            if (result.unreadCount > 0 || activeRun || !state.conversationUnreadSummaryLoaded) {
              nextMap[conversationId] = ConversationUnreadItem(
                conversationId = result.conversationId,
                transcriptId = result.transcriptId,
                lastSeq = result.lastSeq,
                unreadCount = result.unreadCount,
                hasActiveRun = activeRun,
              )
            } else {
              nextMap.remove(conversationId)
            }
            state.copy(
              conversationUnreadById = nextMap,
              conversationUnreadTotal = nextMap.values.sumOf { item -> item.unreadCount },
              conversationsActiveRunCount = nextMap.values.count { item -> item.hasActiveRun },
            )
          }
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile == profile) {
          mutableState.update { it.copy(conversationUnreadById = prevMap, conversationUnreadTotal = prevTotal) }
        }
      }
    }
  }

  fun markAllOrdinaryConversationsRead(onResult: ((Boolean) -> Unit)? = null) {
    val profile = mutableState.value.profile ?: run {
      onResult?.invoke(false)
      return
    }
    val gatewayId = profile.gatewayId
    val requestSeq = ++markAllOrdinaryReadSeq
    val prevMap = mutableState.value.conversationUnreadById
    val prevTotal = mutableState.value.conversationUnreadTotal
    val prevLoaded = mutableState.value.conversationUnreadSummaryLoaded
    val optimisticMap = prevMap.mapNotNull { (k, v) -> if (v.hasActiveRun) k to v.copy(unreadCount = 0) else null }.toMap()
    mutableState.update {
      it.copy(
        conversationUnreadById = optimisticMap,
        conversationUnreadTotal = 0,
        conversationUnreadSummaryLoaded = true,
      )
    }
    viewModelScope.launch {
      try {
        val summary = runInterruptible(Dispatchers.IO) {
          assistantRepository.markAllOrdinaryConversationsRead(gatewayId)
        }
        if (mutableState.value.profile == profile && requestSeq == markAllOrdinaryReadSeq) {
          applyUnreadSummary(summary)
          onResult?.invoke(true)
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile == profile && requestSeq == markAllOrdinaryReadSeq) {
          mutableState.update {
            it.copy(
              conversationUnreadById = prevMap,
              conversationUnreadTotal = prevTotal,
              conversationUnreadSummaryLoaded = prevLoaded,
            )
          }
          onResult?.invoke(false)
        }
      }
    }
  }

  fun markAssistantAllRead(onResult: ((Boolean) -> Unit)? = null) {
    val profile = mutableState.value.profile ?: run {
      onResult?.invoke(false)
      return
    }
    val gatewayId = profile.gatewayId
    val requestSeq = ++markAssistantReadSeq
    val prevUnreadCount = mutableState.value.me.unreadCount
    val prevSnapshot = mutableState.value.assistantUnreadSnapshot
    mutableState.update { state ->
      state.copy(
        me = state.me.copy(unreadCount = 0),
        assistantUnreadSnapshot = state.assistantUnreadSnapshot?.copy(unreadCount = 0),
      )
    }
    viewModelScope.launch {
      try {
        val cachedTranscriptId = prevSnapshot?.transcriptId?.takeIf { it.isNotBlank() }
        val cachedLastSeq = prevSnapshot?.lastSeq ?: 0L
        val target = if (cachedTranscriptId != null && cachedLastSeq > 0L) {
          cachedTranscriptId to cachedLastSeq
        } else {
          val fetched = runInterruptible(Dispatchers.IO) {
            assistantRepository.unread(gatewayId)
          }
          if (fetched != null && fetched.transcriptId.isNotBlank() && fetched.lastSeq > 0L) {
            fetched.transcriptId to fetched.lastSeq
          } else {
            null
          }
        }
        if (target == null) {
          if (mutableState.value.profile == profile && requestSeq == markAssistantReadSeq) {
            onResult?.invoke(true)
          }
          return@launch
        }
        val (transcriptId, lastSeq) = target
        val result = runInterruptible(Dispatchers.IO) {
          assistantRepository.markRead(gatewayId, transcriptId, lastSeq)
        }
        if (mutableState.value.profile == profile && requestSeq == markAssistantReadSeq) {
          mutableState.update { state ->
            val nextSnap = result?.let {
              ConversationUnreadItem(
                conversationId = it.conversationId,
                transcriptId = it.transcriptId,
                lastSeq = it.lastSeq,
                unreadCount = it.unreadCount,
                hasActiveRun = state.adaActiveRun,
              )
            } ?: state.assistantUnreadSnapshot?.copy(
              transcriptId = transcriptId,
              lastSeq = lastSeq,
              unreadCount = 0,
            )
            state.copy(
              me = state.me.copy(unreadCount = result?.unreadCount ?: 0),
              assistantUnreadSnapshot = nextSnap,
            )
          }
          onResult?.invoke(true)
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile == profile && requestSeq == markAssistantReadSeq) {
          mutableState.update { state ->
            state.copy(
              me = state.me.copy(unreadCount = prevUnreadCount),
              assistantUnreadSnapshot = prevSnapshot,
            )
          }
          onResult?.invoke(false)
        }
      }
    }
  }

  private fun applyUnreadSummary(summary: ConversationUnreadSummary) {
    mutableState.update { state ->
      state.copy(
        me = state.me.copy(unreadCount = summary.assistant?.unreadCount ?: 0),
        adaActiveRun = summary.assistant?.hasActiveRun ?: false,
        assistantUnreadSnapshot = summary.assistant,
        conversationUnreadTotal = summary.totalUnreadCount,
        conversationUnreadById = summary.byConversation,
        conversationUnreadSummaryLoaded = true,
        conversationsActiveRunCount = summary.activeRunCount,
      )
    }
  }

  private fun handleSessionsTopicEvent(eventName: String, data: JSONObject?) {
    if (data == null) return
    val profile = mutableState.value.profile ?: return
    val gatewayId = profile.gatewayId
    if (eventName == "session.schedule.updated") {
      val cid = data.optString("conversationId")
      if (cid.isBlank()) return
      if (cid == mutableState.value.selectedConversationId) {
        val merged = runCatching {
          ChatScheduleRepository.parseRealtimeUpdate(data, mutableState.value.chatScheduleState)
        }.getOrNull()
        if (merged != null) {
          mutableState.update { state ->
            if (state.selectedConversationId == cid) state.copy(chatScheduleState = merged) else state
          }
        }
        refreshChatSchedule(cid)
      } else {
        cachedChatSnapshots[cid]?.let { snap ->
          val merged = runCatching {
            ChatScheduleRepository.parseRealtimeUpdate(data, snap.chatScheduleState)
          }.getOrNull()
          if (merged != null) {
            cachedChatSnapshots[cid] = snap.copy(chatScheduleState = merged)
          }
        }
      }
      return
    }
    if (eventName == "run.started" || eventName == "run.completed") {
      val cid = data.optString("conversationId")
      if (cid.isBlank()) return
      val active = eventName == "run.started"
      val completedRunId = data.optString("runId")
      val current = mutableState.value
      if (cid == current.selectedConversationId) {
        if (!active && current.activeRunId != null && (completedRunId.isBlank() || completedRunId == current.activeRunId)) {
          val settledStatus = data.optString("status").ifBlank { if (current.stoppingRun) "cancelled" else "success" }
          realtime.watchRun(null)
          mutableState.update {
            it.copy(
              activeRunId = null,
              stoppingRun = false,
              stopError = false,
              runProgress = it.runProgress.copy(status = settledStatus),
            )
          }
          refreshSelectedHistory(cid)
          refreshSecretRequests()
        } else if (current.activeRunId == null && !current.sending) {
          if (active) refreshRunState(cid) else refreshSelectedHistory(cid)
        }
      }
      val adaCid = mutableState.value.me.agent?.conversationId
      if (cid == adaCid) {
        mutableState.update { it.copy(adaActiveRun = active) }
      } else {
        mutableState.update { state ->
          val nextMap = state.conversationUnreadById.toMutableMap()
          val existing = nextMap[cid] ?: ConversationUnreadItem(cid, "", 0L, 0, active)
          val updated = existing.copy(hasActiveRun = active)
          if (updated.unreadCount > 0 || updated.hasActiveRun || !state.conversationUnreadSummaryLoaded) nextMap[cid] = updated else nextMap.remove(cid)
          state.copy(
            conversationUnreadById = nextMap,
            conversationsActiveRunCount = nextMap.values.count { it.hasActiveRun },
          )
        }
      }
      return
    }
    if (eventName != "session.unread.updated") return
    val domain = data.optString("domain")
    val cid = data.optString("conversationId")
    val transcriptId = data.optString("transcriptId")
    val lastSeq = data.optLong("lastSeq", 0L)
    val unreadCount = data.optInt("unreadCount", 0).coerceAtLeast(0)
    val totalDomainUnread = data.optInt("totalDomainUnread", 0).coerceAtLeast(0)
    val reason = data.optString("reason")
    val isIncoming = reason in setOf("assistant_reply", "proactive", "task_result") && unreadCount > 0

    if (domain == "assistant") {
      mutableState.update { state ->
        val prevSnap = state.assistantUnreadSnapshot
        val resolvedCid = cid.ifBlank { prevSnap?.conversationId ?: state.me.agent?.conversationId.orEmpty() }
        val resolvedTranscriptId = transcriptId.ifBlank { prevSnap?.transcriptId.orEmpty() }
        val resolvedLastSeq = if (lastSeq > 0L) lastSeq else (prevSnap?.lastSeq ?: 0L)
        val nextSnap = if (resolvedCid.isNotBlank() || resolvedTranscriptId.isNotBlank()) {
          ConversationUnreadItem(
            conversationId = resolvedCid,
            transcriptId = resolvedTranscriptId,
            lastSeq = resolvedLastSeq,
            unreadCount = unreadCount,
            hasActiveRun = state.adaActiveRun,
          )
        } else prevSnap
        state.copy(
          me = state.me.copy(unreadCount = unreadCount),
          assistantUnreadSnapshot = nextSnap,
        )
      }
      val viewingAda = cid.isNotBlank() && cid == viewedAdaConversationId
      if (viewingAda && unreadCount > 0) {
        viewModelScope.launch {
          refreshAssistantUnread(gatewayId, viewedAdaConversationId, viewedAdaTranscriptId)
        }
      }
    } else if (domain == "conversations") {
      if (cid.isBlank() && reason == "marked_read") {
        mutableState.update { state ->
          val nextMap = state.conversationUnreadById.mapNotNull { (k, v) ->
            if (v.hasActiveRun) k to v.copy(unreadCount = 0) else null
          }.toMap()
          state.copy(
            conversationUnreadById = nextMap,
            conversationUnreadTotal = 0,
            conversationUnreadSummaryLoaded = true,
            conversationsActiveRunCount = nextMap.values.count { it.hasActiveRun },
          )
        }
        return
      }
      mutableState.update { state ->
        val nextMap = state.conversationUnreadById.toMutableMap()
        val activeRun = nextMap[cid]?.hasActiveRun == true
        if (reason == "deleted" || reason == "archived") {
          nextMap.remove(cid)
        } else if (unreadCount > 0 || activeRun || !state.conversationUnreadSummaryLoaded) {
          nextMap[cid] = ConversationUnreadItem(cid, transcriptId, lastSeq, unreadCount, activeRun)
        } else {
          nextMap.remove(cid)
        }
        state.copy(
          conversationUnreadById = nextMap,
          conversationUnreadTotal = totalDomainUnread,
          conversationsActiveRunCount = nextMap.values.count { it.hasActiveRun },
        )
      }
      if (isIncoming && searchJob?.isActive != true) {
        loadConversations()
      }
      val viewingSession = cid.isNotBlank() && cid == viewedSessionConversationId
      if (viewingSession && unreadCount > 0) {
        val current = mutableState.value
        if (transcriptId != current.historyTranscriptId || lastSeq > (current.historyLastSeq ?: 0L)) {
          if (historyJob?.isActive != true) refreshSelectedHistory(cid)
        } else {
          markConversationRead(cid, transcriptId, minOf(lastSeq, current.historyLastSeq ?: lastSeq))
        }
      }
    }
  }

  suspend fun refreshAssistantUnread(gatewayId: String, viewedConversationId: String?, viewedTranscriptId: String?) {
    val profile = mutableState.value.profile ?: return
    if (profile.gatewayId != gatewayId) return
    try {
      val summary = runInterruptible(Dispatchers.IO) { assistantRepository.unreadSummary(gatewayId) }
      if (mutableState.value.profile != profile) return
      applyUnreadSummary(summary)
      val assistantSnap = summary.assistant
      val current = mutableState.value
      if (assistantSnap != null && assistantSnap.unreadCount > 0 && assistantSnap.conversationId == viewedConversationId &&
        assistantSnap.conversationId == current.selectedConversationId && !current.historyLoading && !current.chatError) {
        if (assistantSnap.transcriptId != current.historyTranscriptId || assistantSnap.lastSeq > (current.historyLastSeq ?: 0)) {
          if (historyJob?.isActive != true) refreshSelectedHistory(assistantSnap.conversationId)
        } else if (assistantSnap.transcriptId == viewedTranscriptId && assistantSnap.transcriptId == current.historyTranscriptId) {
          val lastSeq = minOf(assistantSnap.lastSeq, current.historyLastSeq ?: 0L)
          if (lastSeq > 0) {
            val result = runInterruptible(Dispatchers.IO) {
              assistantRepository.markRead(gatewayId, assistantSnap.transcriptId, lastSeq)
            }
            if (mutableState.value.profile == profile) mutableState.update { state ->
              val nextSnap = result?.let {
                ConversationUnreadItem(
                  conversationId = it.conversationId,
                  transcriptId = it.transcriptId,
                  lastSeq = it.lastSeq,
                  unreadCount = it.unreadCount,
                  hasActiveRun = state.adaActiveRun,
                )
              } ?: state.assistantUnreadSnapshot?.copy(unreadCount = 0)
              state.copy(
                me = state.me.copy(unreadCount = result?.unreadCount ?: 0),
                assistantUnreadSnapshot = nextSnap,
              )
            }
          }
        }
      }
      val sessionCid = viewedSessionConversationId
      val sessionSnap = sessionCid?.let { summary.byConversation[it] }
      if (sessionSnap != null && sessionSnap.unreadCount > 0 &&
        sessionSnap.conversationId == current.selectedConversationId && !current.historyLoading && !current.chatError) {
        if (sessionSnap.transcriptId != current.historyTranscriptId || sessionSnap.lastSeq > (current.historyLastSeq ?: 0)) {
          if (historyJob?.isActive != true) refreshSelectedHistory(sessionSnap.conversationId)
        } else if (sessionSnap.transcriptId == viewedSessionTranscriptId && sessionSnap.transcriptId == current.historyTranscriptId) {
          val lastSeq = minOf(sessionSnap.lastSeq, current.historyLastSeq ?: 0L)
          if (lastSeq > 0) {
            markConversationRead(sessionSnap.conversationId, sessionSnap.transcriptId, lastSeq)
          }
        }
      }
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) { /* Keep the last server-confirmed count until the next refresh. */ }
  }

  private fun openAssistant(remember: Boolean) {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    if (mutableState.value.me.agentCreating) return
    assistantJob?.cancel()
    val revision = historyRevision
    mutableState.update { it.copy(restoringHomeChat = !remember, me = it.me.copy(agentCreating = true,
      agentLoading = false, agentError = false)) }
    assistantJob = viewModelScope.launch {
      try {
        val agent = runInterruptible(Dispatchers.IO) { assistantRepository.openOrCreate() }
        if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
        mutableState.update { it.copy(restoringHomeChat = false, me = it.me.copy(agent = agent, agentAvatar = null,
          agentCreating = false, agentError = false)) }
        if (revision == historyRevision) {
          selectConversationScoped(agent.conversationId, null, remember = remember, fallbackToAssistant = false)
          if (remember) mutableState.update { it.copy(chatNavigationId = agent.conversationId) }
        }
        loadConversations()
        if (agent.appearance == "custom") {
          val avatar = runInterruptible(Dispatchers.IO) { loadAssistantAvatar(agent) }
          if (mutableState.value.profile?.gatewayId == gatewayId &&
            mutableState.value.me.agent?.agentId == agent.agentId) mutableState.update {
            it.copy(me = it.me.copy(agentAvatar = avatar))
          }
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(restoringHomeChat = false, me = it.me.copy(agentCreating = false, agentError = true))
        }
      }
    }
  }

  suspend fun loadAssistantModel(gatewayId: String, conversationId: String): ModelSelection =
    runInterruptible(Dispatchers.IO) {
      val agent = assistantModelTarget(gatewayId, conversationId)
      conversations.modelSelection(conversationId, agent.agentId)
    }

  suspend fun saveAssistantModel(gatewayId: String, conversationId: String, model: ConversationModel,
    configVersion: Long?): ModelSelection {
    val selection = runInterruptible(Dispatchers.IO) {
      assistantModelTarget(gatewayId, conversationId)
      val state = mutableState.value
      check(state.selectedConversationId != conversationId ||
        (!state.modelSaving && !state.sending && state.activeRunId == null && state.pendingInput == null))
      conversations.setModel(conversationId, model, configVersion)
    }
    if (mutableState.value.profile?.gatewayId == gatewayId &&
      mutableState.value.selectedConversationId == conversationId) loadModels()
    return selection
  }

  private fun assistantModelTarget(gatewayId: String, conversationId: String): AssistantRecord {
    val state = mutableState.value
    check(state.profile?.gatewayId == gatewayId && session.currentProfile()?.gatewayId == gatewayId)
    return requireNotNull(state.me.agent?.takeIf {
      it.state == "ready" && it.conversationId == conversationId
    })
  }

  suspend fun loadProactivity(): ai.xopc.mobile.gateway.ProactivitySettings {
    val gatewayId = mutableState.value.profile?.gatewayId
    val result = runInterruptible(Dispatchers.IO) { assistantRepository.proactivity() }
    check(mutableState.value.profile?.gatewayId == gatewayId) { "GATEWAY_CHANGED" }
    return result
  }

  suspend fun saveProactivity(settings: ai.xopc.mobile.gateway.ProactivitySettings): ai.xopc.mobile.gateway.ProactivitySettings {
    val gatewayId = mutableState.value.profile?.gatewayId
    val result = runInterruptible(Dispatchers.IO) { assistantRepository.updateProactivity(settings) }
    check(mutableState.value.profile?.gatewayId == gatewayId) { "GATEWAY_CHANGED" }
    return result
  }

  suspend fun uploadAssistantAvatar(bytes: ByteArray) {
    val gatewayId = mutableState.value.profile?.gatewayId
    requireNotNull(mutableState.value.me.agent)
    runInterruptible(Dispatchers.IO) { assistantRepository.uploadAvatar(bytes) }
    check(mutableState.value.profile?.gatewayId == gatewayId) { "GATEWAY_CHANGED" }
  }

  fun loadAssistantVoiceChoices() {
    loadAssistant()
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    viewModelScope.launch {
      val choices = runCatching { runInterruptible(Dispatchers.IO) {
        assistantRepository.voiceChoices()
      } }.getOrNull()
      if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(me = it.me.copy(agentVoiceChoices = choices))
      }
    }
  }

  fun updateAssistantProfile(name: String, appearance: String,
    voiceId: String?, openingGreetingEnabled: Boolean, callEngine: String) {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    val agent = mutableState.value.me.agent?.takeIf { it.state == "ready" } ?: return
    if (mutableState.value.me.agentProfileSaving) return
    mutableState.update { it.copy(me = it.me.copy(agentProfileSaving = true,
      agentProfileError = false)) }
    viewModelScope.launch {
      try {
        val route = mutableState.value.me.agentVoiceChoices
        val voice = if (route == null || voiceId == null || voiceId == agent.voicePreference?.voice ||
            (voiceId.isEmpty() && agent.voicePreference?.voice == "default")) agent.voicePreference
          else if (voiceId.isEmpty()) null
          else AssistantVoicePreference(route.provider, route.model, voiceId)
        val updated = runInterruptible(Dispatchers.IO) {
          assistantRepository.updateProfile(agent, name, appearance, voice, openingGreetingEnabled, callEngine)
        }
        if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
        mutableState.update { it.copy(me = it.me.copy(agent = updated,
          agentProfileSaving = false, agentProfileError = false)) }
        if (updated.appearance == "custom") {
          val avatar = runInterruptible(Dispatchers.IO) { loadAssistantAvatar(updated) }
          if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
            it.copy(me = it.me.copy(agentAvatar = avatar))
          }
        } else mutableState.update { it.copy(me = it.me.copy(agentAvatar = null)) }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(me = it.me.copy(agentProfileSaving = false, agentProfileError = true))
        }
      }
    }
  }

  private fun loadAssistantAvatar(agent: AssistantRecord): Bitmap? = runCatching {
    val bytes = assistantRepository.avatar(agent) ?: return null
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    require(bounds.outWidth in 1..1024 && bounds.outHeight in 1..1024) { "INVALID_ASSISTANT_AVATAR" }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
  }.getOrNull()

  suspend fun noteFileSpaces(): List<ManagedFileSpace> = withContext(Dispatchers.IO) {
    fileRepository.spaces()
  }

  suspend fun noteFiles(spaceId: String? = null, path: String = "", search: String = ""):
    List<ManagedFile> = withContext(Dispatchers.IO) { fileRepository.list(spaceId, path, search) }

  suspend fun noteFileContent(id: String): ByteArray = withContext(Dispatchers.IO) {
    fileRepository.content(id)
  }

  fun loadNotes(search: String = mutableState.value.notes.search,
    status: String = mutableState.value.notes.status) {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    restoreNoteDraft(gatewayId)
    notesJob?.cancel()
    val revision = ++notesRevision
    val unfiltered = search.isBlank() && status.isEmpty()
    mutableState.update { state ->
      val previous = state.notes.takeIf { it.gatewayId == gatewayId } ?: NotesUiState(gatewayId = gatewayId)
      val sameQuery = previous.search == search.trim() && previous.status == status
      val cached = unfilteredNotes?.takeIf { unfiltered && it.gatewayId == gatewayId }
      state.copy(notes = previous.copy(search = search.trim(), status = status,
        items = if (sameQuery) previous.items else cached?.items.orEmpty(),
        total = if (sameQuery) previous.total else cached?.total ?: 0, hasMore = sameQuery && previous.hasMore,
        loading = true, listError = false, moreError = false))
    }
    notesJob = viewModelScope.launch {
      try {
        val page = runInterruptible(Dispatchers.IO) { noteRepository.list(search, status) }
        if (revision == notesRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(notes = it.notes.copy(items = page.items, total = page.total,
            hasMore = page.hasMore, loading = false))
        }
        if (unfiltered && revision == notesRevision && mutableState.value.profile?.gatewayId == gatewayId) {
          unfilteredNotes = mutableState.value.notes
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (revision == notesRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(notes = it.notes.copy(loading = false, listError = true))
        }
      }
    }
  }

  private fun restoreNoteDraft(gatewayId: String) {
    viewModelScope.launch {
      try {
        val drafts = withContext(Dispatchers.IO) { noteDraftLock.withLock { noteDraftStore.pending(gatewayId) } }
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          val active = it.notes.draft
          val merged = drafts.map { saved ->
            active?.takeIf { current -> current.id == saved.id && current.version > saved.version } ?: saved
          }
          it.copy(notes = it.notes.copy(drafts = if (active != null &&
            active.version != it.notes.draftSyncedVersion && merged.none { saved -> saved.id == active.id })
            listOf(active) + merged else merged))
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(notes = it.notes.copy(draftError = true))
        }
      }
    }
  }

  fun beginNoteDraft() = beginNoteDraft(null)

  fun beginProjectNoteDraft(projectId: String) = beginNoteDraft(projectId)

  private fun beginNoteDraft(projectId: String?) {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    if (mutableState.value.notes.draftLoading || mutableState.value.notes.draftSaving ||
      mutableState.value.notes.metadataBusy) return
    val previous = mutableState.value.notes.draft
    val previousSynced = mutableState.value.notes.draftSyncedVersion
    noteDraftJob?.cancel()
    noteAutoSaveJob?.cancel()
    noteCloseAfterSave = false
    mutableState.update { it.copy(notes = it.notes.copy(draft = null, draftLoading = true, draftError = false,
      selectedId = null, detail = null, createdNoteId = null,
      draftSyncedVersion = 0)) }
    viewModelScope.launch {
      try {
        val draft = withContext(Dispatchers.IO) { noteDraftLock.withLock {
          if (previous != null && previous.version != previousSynced) noteDraftStore.save(gatewayId, previous)
          noteDraftStore.create(gatewayId, projectId)
        } }
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(notes = it.notes.copy(draft = draft, draftLoading = false,
            draftSavedVersion = draft.version, draftSyncedVersion = 0,
            drafts = listOf(draft) + it.notes.drafts))
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(notes = it.notes.copy(draft = previous, draftLoading = false, draftError = true))
        }
      }
    }
  }

  fun openNoteDraft(id: String) {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    val previous = mutableState.value.notes.draft
    val previousSynced = mutableState.value.notes.draftSyncedVersion
    noteDraftJob?.cancel()
    noteAutoSaveJob?.cancel()
    noteCloseAfterSave = false
    mutableState.update { it.copy(notes = it.notes.copy(draft = null, draftLoading = true,
      draftError = false, draftConflict = null)) }
    viewModelScope.launch {
      try {
        val draft = withContext(Dispatchers.IO) { noteDraftLock.withLock {
          if (previous != null && previous.version != previousSynced) noteDraftStore.save(gatewayId, previous)
          noteDraftStore.load(gatewayId, id)
        } }
          ?: throw IllegalStateException("NOTE_DRAFT_NOT_FOUND")
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(notes = it.notes.copy(draft = draft, draftLoading = false,
            draftSavedVersion = draft.version, draftSyncedVersion = 0))
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(notes = it.notes.copy(draft = previous, draftLoading = false, draftError = true))
        }
      }
    }
  }

  fun beginEditNote() {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    val detail = mutableState.value.notes.detail ?: return
    val revision = detail.remoteVersion ?: return
    if (mutableState.value.notes.draftLoading || mutableState.value.notes.draftSaving ||
      mutableState.value.notes.metadataBusy) return
    val previous = mutableState.value.notes.draft
    val previousSynced = mutableState.value.notes.draftSyncedVersion
    noteDraftJob?.cancel()
    noteAutoSaveJob?.cancel()
    noteCloseAfterSave = false
    mutableState.update { it.copy(notes = it.notes.copy(draft = null, draftLoading = true,
      draftError = false, draftConflict = null)) }
    viewModelScope.launch {
      try {
        val draft = withContext(Dispatchers.IO) { noteDraftLock.withLock {
          if (previous != null && previous.version != previousSynced) noteDraftStore.save(gatewayId, previous)
          noteDraftStore.load(gatewayId, detail.id) ?: NoteDraft(detail.id, detail.title,
            detail.markdown, UUID.randomUUID().toString(), 1, revision).also {
            noteDraftStore.save(gatewayId, it)
          }
        } }
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(notes = it.notes.copy(draft = draft, draftLoading = false,
            draftSavedVersion = draft.version,
            draftSyncedVersion = if (draft.title == detail.title && draft.markdown == detail.markdown &&
              draft.baseRemoteVersion == revision) draft.version else 0,
            draftConflict = detail.takeIf { remote -> draft.baseRemoteVersion != revision },
            drafts = listOf(draft) + it.notes.drafts.filterNot { saved -> saved.id == draft.id }))
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(notes = it.notes.copy(draft = previous, draftLoading = false, draftError = true))
        }
      }
    }
  }

  fun changeNoteDraft(title: String, markdown: String) {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    val current = mutableState.value.notes.draft ?: return
    if (mutableState.value.notes.draftSaving && mutableState.value.notes.draftConflict != null) return
    if (title == current.title && markdown == current.markdown) return
    if (title.length > 1000 || markdown.length > 2_000_000 ||
      markdown.toByteArray(Charsets.UTF_8).size > 4_500_000) {
      mutableState.update { it.copy(notes = it.notes.copy(draftLimitReached = true)) }
      return
    }
    val next = current.copy(title = title, markdown = markdown, version = current.version + 1)
    mutableState.update { it.copy(notes = it.notes.copy(draft = next, draftError = false,
      draftLimitReached = false,
      drafts = if (it.notes.drafts.any { saved -> saved.id == next.id })
        it.notes.drafts.map { saved -> if (saved.id == next.id) next else saved }
      else listOf(next) + it.notes.drafts)) }
    noteAutoSaveJob?.cancel()
    noteDraftJob?.cancel()
    noteDraftJob = viewModelScope.launch {
      try {
        withContext(Dispatchers.IO) { noteDraftLock.withLock {
          val latest = mutableState.value.notes.draft?.takeIf { it.id == next.id } ?: return@withLock
          noteDraftStore.save(gatewayId, latest)
          if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
            val active = it.notes.draft
            if (active?.id == latest.id && active.version == latest.version)
              it.copy(notes = it.notes.copy(draftSavedVersion = latest.version)) else it
          }
        } }
        if (mutableState.value.notes.draft?.id == next.id &&
          mutableState.value.notes.draft?.version == next.version) scheduleNoteAutoSave(gatewayId, next)
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(notes = it.notes.copy(draftError = true))
        }
      }
    }
  }

  suspend fun previewNoteAi(instruction: String): NoteAiPreview {
    val notes = mutableState.value.notes
    val note = requireNotNull(notes.detail?.takeIf { it.id == notes.selectedId }) { "NOTE_UNAVAILABLE" }
    val markdown = notes.draft?.takeIf { it.id == note.id }?.markdown ?: note.markdown
    return runInterruptible(Dispatchers.IO) { noteRepository.previewAiEdit(note, instruction, markdown) }
  }

  fun applyNoteAi(preview: NoteAiPreview) {
    val notes = mutableState.value.notes
    val draft = notes.draft ?: return
    if (draft.id != notes.selectedId || draft.markdown != preview.originalMarkdown) return
    changeNoteDraft(preview.title ?: draft.title, preview.proposedMarkdown)
    if (preview.tags != null || preview.status != null) viewModelScope.launch {
      val synced = withTimeoutOrNull(30_000) { state.first { current ->
        val active = current.notes.draft
        current.profile?.gatewayId == notes.gatewayId && current.notes.selectedId == draft.id &&
          active?.id == draft.id && active.version == current.notes.draftSyncedVersion &&
          !current.notes.draftSaving && !current.notes.metadataBusy
      } }
      if (synced != null) updateNoteMetadata(NoteMetadataPatch(tags = preview.tags,
        status = preview.status))
    }
  }

  suspend fun openNoteConversation(id: String, prompt: String? = null): String {
    draftWriteJob?.join()
    val conversationId = runInterruptible(Dispatchers.IO) {
      noteRepository.openConversation(id).also { cid ->
        if (!prompt.isNullOrBlank()) {
          conversations.saveComposerDraft(cid, prompt)
        }
      }
    }
    selectConversation(conversationId)
    return conversationId
  }

  private fun readProductFile(uri: Uri, optimizeImages: Boolean = false): Triple<String, String, ByteArray> {
    require(uri.scheme == "content") { "INVALID_ATTACHMENT_URI" }
    val resolver = getApplication<Application>().contentResolver
    val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
      ?.use { if (it.moveToFirst()) it.getString(0) else null }
      ?.substringAfterLast('/')?.substringAfterLast('\\')?.take(255)?.ifBlank { null }
      ?: "attachment"
    val mimeType = resolver.getType(uri)?.takeIf {
      it.matches(Regex("[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+"))
    } ?: "application/octet-stream"
    val canOptimize = optimizeImages && ai.xopc.mobile.gateway.ImageUploadOptimizer.isOptimizableRasterImage(mimeType, name)
    val maxReadBytes = if (canOptimize) ai.xopc.mobile.gateway.ImageUploadOptimizer.MAX_SOURCE_BYTES else 32 * 1024 * 1024
    val output = java.io.ByteArrayOutputStream()
    resolver.openInputStream(uri)?.use { input ->
      val buffer = ByteArray(8192)
      while (true) {
        val count = input.read(buffer)
        if (count < 0) break
        require(output.size() + count <= maxReadBytes) { "UPLOAD_LIMIT_32_MB" }
        output.write(buffer, 0, count)
      }
    } ?: throw IllegalStateException("ATTACHMENT_UNAVAILABLE")
    val rawBytes = output.toByteArray()
    if (canOptimize) {
      val prepared = ai.xopc.mobile.gateway.ImageUploadOptimizer.optimizeUri(
        resolver = resolver,
        uri = uri,
        name = name,
        mimeType = mimeType,
        rawBytes = rawBytes,
        hardMaxBytes = 32 * 1024 * 1024,
      )
      require(prepared.bytes.size <= 32 * 1024 * 1024) { "UPLOAD_LIMIT_32_MB" }
      return Triple(prepared.name, prepared.mimeType, prepared.bytes)
    }
    return Triple(name, mimeType, rawBytes)
  }

  @Volatile private var noteInsertAfterBlockIndex: Int = -1

  fun setNoteInsertAfterBlockIndex(index: Int) {
    noteInsertAfterBlockIndex = index
  }

  fun toggleNoteTask(taskIndex: Int, checked: Boolean) {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    val notes = mutableState.value.notes
    val detail = notes.detail?.takeIf { it.id == notes.selectedId } ?: return
    val revision = detail.remoteVersion ?: return
    if (notes.draftSaving || notes.metadataBusy || notes.deleteBusy) return
    val updated = toggleMarkdownTaskAtIndex(detail.markdown, taskIndex, checked)
    if (updated == detail.markdown) return
    val optimistic = detail.copy(markdown = updated)
    val draft = NoteDraft(
      id = detail.id,
      title = detail.title,
      markdown = updated,
      mutationId = UUID.randomUUID().toString(),
      version = (notes.draft?.takeIf { it.id == detail.id }?.version ?: 0) + 1,
      baseRemoteVersion = revision,
    )
    mutableState.update { state ->
      state.copy(notes = state.notes.copy(detail = optimistic, detailError = false))
    }
    viewModelScope.launch {
      try {
        val result = runInterruptible(Dispatchers.IO) { noteRepository.sync(draft) }
        if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
        mutableState.update { state ->
          if (state.notes.selectedId != detail.id) state
          else state.copy(notes = state.notes.copy(detail = result.note, detailError = false))
        }
        loadNotes()
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) {
          mutableState.update { state ->
            if (state.notes.selectedId != detail.id) state
            else state.copy(notes = state.notes.copy(detail = detail, detailError = true))
          }
        }
      }
    }
  }

  suspend fun attachNoteFile(uri: Uri) {
    val (name, mime, bytes) = runInterruptible(Dispatchers.IO) { readProductFile(uri, optimizeImages = true) }
    attachNoteBytes(name, mime, bytes)
  }

  internal suspend fun uploadSpaceFile(gatewayId: String, spaceId: String, directory: String,
    uri: Uri, replacementName: String?): ManagedFile = runInterruptible(Dispatchers.IO) {
    val (name, mime, bytes) = readProductFile(uri, optimizeImages = false)
    val uploadName = replacementName?.trim() ?: name.trim().map {
      if (it.isISOControl() || it in "/\\\"") '_' else it
    }.joinToString("").takeIf { it.isNotBlank() && it != "." && it != ".." } ?: "attachment"
    session.withActiveGateway(gatewayId) { fileRepository.upload(spaceId, directory, uploadName, mime, bytes) }
  }

  suspend fun attachNoteVoice(bytes: ByteArray, durationSeconds: Int) {
    require(durationSeconds in 1..600 && bytes.size in 1..(20 * 1024 * 1024)) {
      "INVALID_VOICE_ATTACHMENT"
    }
    attachNoteBytes("voice.m4a", "audio/mp4", bytes, durationSeconds)
  }

  private suspend fun attachNoteBytes(name: String, mimeType: String, bytes: ByteArray,
    durationSeconds: Int? = null) {
    val initial = mutableState.value.notes
    val localDraft = initial.draft?.takeIf { it.id.startsWith("local-") }
    if (localDraft != null) {
      require(localDraft.title.isNotBlank() || localDraft.markdown.isNotBlank()) {
        "EMPTY_NOTE"
      }
      if (!initial.draftSaving) submitNoteDraft()
      withTimeoutOrNull(30_000) { state.first { current ->
        val notes = current.notes
        notes.draftError || (notes.draft?.id != localDraft.id &&
          notes.draft?.baseRemoteVersion?.let { it > 0 } == true &&
          notes.detail?.id == notes.draft.id && !notes.draftSaving)
      } } ?: throw IllegalStateException("NOTE_SAVE_PENDING")
      require(!mutableState.value.notes.draftError) { "NOTE_SAVE_FAILED" }
    }
    val notes = mutableState.value.notes
    val note = notes.detail?.takeIf { it.id == notes.selectedId }
      ?: throw IllegalStateException("NOTE_UNAVAILABLE")
    require(notes.draft?.id == note.id && note.remoteVersion != null) { "SAVE_NOTE_FIRST" }
    if (notes.draft.version != notes.draftSyncedVersion && !notes.draftSaving) submitNoteDraft()
    withTimeoutOrNull(30_000) { state.first { current ->
      val draft = current.notes.draft
      current.notes.selectedId == note.id && draft?.id == note.id &&
        draft.version == current.notes.draftSyncedVersion && !current.notes.draftSaving
    } } ?: throw IllegalStateException("NOTE_SAVE_PENDING")
    val attachment = runInterruptible(Dispatchers.IO) {
      noteRepository.addMedia(note.id, name, mimeType, bytes,
        UUID.randomUUID().toString(), durationSeconds)
    }
    val latest = mutableState.value.notes
    if (latest.selectedId != note.id || latest.draft?.id != note.id) return
    mutableState.update { current -> current.copy(notes = current.notes.copy(
      detail = current.notes.detail?.takeIf { it.id == note.id }?.let {
        it.copy(attachments = it.attachments + attachment)
      } ?: current.notes.detail)) }
    val escaped = attachment.fileName.replace("\\", "\\\\")
      .replace("[", "\\[").replace("]", "\\]")
    val target = "xopc-attachment://notes/${note.id}/${attachment.id}"
    val markdown = if (attachment.type == "image") "![$escaped]($target)"
      else "[$escaped]($target)"
    val updatedMarkdown = insertAttachmentMarkdownAtBlock(
      latest.draft.markdown,
      markdown,
      noteInsertAfterBlockIndex,
    )
    changeNoteDraft(latest.draft.title, updatedMarkdown)
  }

  suspend fun noteAttachmentBytes(noteId: String, attachmentId: String): ByteArray =
    runInterruptible(Dispatchers.IO) { noteRepository.mediaBytes(noteId, attachmentId) }

  suspend fun createVoiceCall(conversationId: String, mode: String, logicalCallId: String, recovery: Boolean): VoiceCallConnection =
    runInterruptible(Dispatchers.IO) {
      require(mode == "auto" || mode == "natural" || mode == "assistant") { "INVALID_VOICE_MODE" }
      conversations.materializeForVoice(conversationId)
      val body = voiceConversationRequest(conversationId, mode,
        if (java.util.Locale.getDefault().language == "zh") "zh" else "en", logicalCallId, recovery).toString()
      val result = org.json.JSONObject(session.request("/api/voice/realtime/sessions?include=timingMetrics", "POST", body))
        .getJSONObject("payload")
      val timing = result.optJSONArray("timingMetrics")
      val timingMetrics = (0 until (timing?.length() ?: 0)).map { timing!!.getString(it) }
      require(result.getInt("protocolVersion") == 3 &&
        result.getJSONObject("inputFormat").getInt("sampleRate") == 16_000 &&
        result.getString("websocketPath") == "/api/voice/realtime/v3/ws") { "UNSUPPORTED_VOICE_SESSION" }
      val auth = session.voiceAuth()
      VoiceCallConnection(result.getString("sessionId"), result.getString("ticket"),
        result.getString("websocketPath"), result.getInt("connectionEpoch"), auth.origin,
        auth.bearer, result.getJSONObject("limits").getLong("maxSessionMs"),
        result.getJSONObject("route").getString("engine"), result.optBoolean("bargeIn", true), timingMetrics,
        result.optJSONObject("openingGreeting")?.takeIf { it.optBoolean("accepted") }?.optString("greetingResponseId")?.takeIf { it.isNotBlank() })
    }

  suspend fun cancelVoiceCall(call: VoiceCallConnection) = runInterruptible(Dispatchers.IO) {
    val body = org.json.JSONObject().put("sessionId", call.sessionId).put("ticket", call.ticket)
    session.cancelVoiceCall(call, body.toString())
    Unit
  }

  suspend fun respondToVoiceClarification(requestId: String, version: Int,
    action: String, submissionJson: String) = runInterruptible(Dispatchers.IO) {
    require(requestId.matches(Regex("[A-Za-z0-9_-]{1,160}")) && version > 0)
    val body = org.json.JSONObject(submissionJson)
    require(body.getString("action") == action && body.getInt("expectedVersion") == version)
    session.request("/api/clarifications/$requestId/responses", "POST", body.toString())
    Unit
  }

  suspend fun pendingVoiceApproval(conversationId: String): VoiceApproval? =
    runInterruptible(Dispatchers.IO) {
      require(conversationId.matches(Regex("[0-9a-fA-F-]{36}"))) { "INVALID_CONVERSATION_ID" }
      val rows = org.json.JSONObject(session.request(
        "/api/connectors/approvals?status=pending&conversationId=$conversationId"))
        .getJSONObject("payload").getJSONArray("approvals")
      (0 until rows.length()).asSequence().map(rows::getJSONObject).firstOrNull { row ->
        row.optString("conversationId") == conversationId && row.optString("status") == "pending" &&
          runCatching { java.time.Instant.parse(row.getString("expiresAt"))
            .isAfter(java.time.Instant.now()) }.getOrDefault(false)
      }?.let { VoiceApproval(it.getString("id"), it.optString("actionId"), conversationId) }
    }

  suspend fun respondToVoiceApproval(approval: VoiceApproval, allow: Boolean) =
    runInterruptible(Dispatchers.IO) {
      val body = org.json.JSONObject().put("id", approval.id)
        .put("decision", if (allow) "approved" else "denied")
        .put("conversationId", approval.conversationId)
      session.request("/api/connectors/approvals/respond", "POST", body.toString())
      Unit
    }

  private fun scheduleNoteAutoSave(gatewayId: String, draft: NoteDraft) {
    noteAutoSaveJob?.cancel()
    noteAutoSaveJob = viewModelScope.launch {
      delay(650)
      val current = mutableState.value.notes
      val active = current.draft
      if (mutableState.value.profile?.gatewayId == gatewayId && active?.id == draft.id &&
        active.version == draft.version && current.draftConflict == null &&
        !current.draftSaving) submitNoteDraft()
    }
  }

  fun saveNoteDraft() {
    if (mutableState.value.profile == null || mutableState.value.notes.draft == null) return
    noteCloseAfterSave = true
    submitNoteDraft()
  }

  private fun submitNoteDraft() {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    val notes = mutableState.value.notes
    val draft = notes.draft ?: return
    if (notes.draftSaving || notes.draftConflict != null) return
    if (draft.version == notes.draftSyncedVersion ||
      (draft.baseRemoteVersion > 0 && notes.detail?.let { remote ->
        remote.id == draft.id && remote.remoteVersion == draft.baseRemoteVersion &&
          remote.title == draft.title && remote.markdown == draft.markdown
      } == true)) {
      if (!noteCloseAfterSave) return
      mutableState.update { it.copy(notes = it.notes.copy(draftSaving = true, draftError = false)) }
      viewModelScope.launch {
        try {
          withContext(Dispatchers.IO) { noteDraftLock.withLock {
            val latest = mutableState.value.notes.draft
            if (latest?.id == draft.id && latest.version > draft.version)
              noteDraftStore.save(gatewayId, latest)
            else noteDraftStore.remove(gatewayId, draft.id)
          } }
          if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update { state ->
            val active = state.notes.draft
            if (active?.id == draft.id && active.version > draft.version)
              state.copy(notes = state.notes.copy(draftSaving = false))
            else state.copy(notes = state.notes.copy(draft = null, draftSaving = false,
              draftSavedVersion = 0, draftSyncedVersion = 0, createdNoteId = draft.id,
              drafts = state.notes.drafts.filterNot { saved -> saved.id == draft.id }))
          }
          val latest = mutableState.value.notes.draft
          if (latest?.id == draft.id && latest.version > draft.version)
            scheduleNoteAutoSave(gatewayId, latest)
          else noteCloseAfterSave = false
        } catch (error: CancellationException) { throw error }
        catch (_: Exception) {
          if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
            it.copy(notes = it.notes.copy(draftError = true))
          }
        }
      }
      return
    }
    if (draft.id.startsWith("local-") && draft.title.isBlank() && draft.markdown.isBlank()) return
    noteAutoSaveJob?.cancel()
    mutableState.update { it.copy(notes = it.notes.copy(draftSaving = true, draftError = false)) }
    viewModelScope.launch {
      try {
        noteDraftJob?.cancelAndJoin()
        withContext(Dispatchers.IO) { noteDraftLock.withLock {
          val latest = mutableState.value.notes.draft?.takeIf { it.id == draft.id &&
            it.version >= draft.version } ?: draft
          noteDraftStore.save(gatewayId, latest)
        } }
        val result = runInterruptible(Dispatchers.IO) {
          if (draft.id.startsWith("local-")) NoteSyncResult(noteRepository.create(draft), false)
          else noteRepository.sync(draft)
        }
        if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
        if (result.conflict) {
          mutableState.update {
            it.copy(notes = it.notes.copy(draftSaving = false, draftConflict = result.note))
          }
          noteCloseAfterSave = false
          return@launch
        }
        val nextMutationId = UUID.randomUUID().toString()
        val closeRequested = noteCloseAfterSave
        mutableState.update { state ->
          state.copy(notes = applyNoteSave(state.notes, draft, result.note,
            nextMutationId, closeRequested))
        }
        val persistedVersion = withContext(Dispatchers.IO) { noteDraftLock.withLock {
          val latest = mutableState.value.notes
          val remaining = latest.draft?.takeIf { it.id == result.note.id &&
            it.version > latest.draftSyncedVersion }
          noteDraftStore.replaceAfterSave(gatewayId, draft.id, remaining)
          remaining?.version
        } }
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(notes = it.notes.copy(draftSaving = false,
            draftSavedVersion = if (persistedVersion != null &&
              it.notes.draft?.version == persistedVersion) persistedVersion
              else it.notes.draftSavedVersion))
        }
        val latest = mutableState.value.notes.draft
        if (latest != null && latest.version > mutableState.value.notes.draftSyncedVersion) {
          scheduleNoteAutoSave(gatewayId, latest)
        } else {
          noteCloseAfterSave = false
        }
        loadNotes()
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(notes = it.notes.copy(draftSaving = false, draftError = true))
        }
        noteCloseAfterSave = false
      }
    }
  }

  fun resolveNoteConflict(useLocal: Boolean) {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    val notes = mutableState.value.notes
    val draft = notes.draft ?: return
    val remote = notes.draftConflict ?: return
    val revision = remote.remoteVersion ?: return
    if (draft.id != remote.id || notes.draftSaving) return
    mutableState.update { it.copy(notes = it.notes.copy(draftSaving = true, draftError = false)) }
    viewModelScope.launch {
      try {
        if (useLocal) {
          val rebased = draft.copy(baseRemoteVersion = revision, version = draft.version + 1)
          withContext(Dispatchers.IO) { noteDraftLock.withLock { noteDraftStore.save(gatewayId, rebased) } }
          if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
            it.copy(notes = it.notes.copy(draft = rebased, draftSaving = false, draftConflict = null,
              draftSavedVersion = rebased.version,
              drafts = it.notes.drafts.map { saved -> if (saved.id == rebased.id) rebased else saved }))
          }
          noteCloseAfterSave = false
          submitNoteDraft()
        } else {
          withContext(Dispatchers.IO) { noteDraftLock.withLock { noteDraftStore.remove(gatewayId, draft.id) } }
          if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
            it.copy(notes = it.notes.copy(draft = null, draftSaving = false, draftConflict = null,
              draftSavedVersion = 0, draftSyncedVersion = 0, detail = remote,
              createdNoteId = remote.id,
              drafts = it.notes.drafts.filterNot { saved -> saved.id == draft.id }))
          }
          noteCloseAfterSave = false
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(notes = it.notes.copy(draftSaving = false, draftError = true))
        }
      }
    }
  }

  fun noteCreationNavigationHandled(id: String) {
    mutableState.update { state ->
      if (state.notes.createdNoteId == id) state.copy(notes = state.notes.copy(createdNoteId = null))
      else state
    }
  }

  fun loadMoreNotes() {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    val notes = current.notes
    if (notes.gatewayId != gatewayId || notes.loading || notes.loadingMore || !notes.hasMore) return
    notesJob?.cancel()
    val revision = ++notesRevision
    mutableState.update { it.copy(notes = it.notes.copy(loadingMore = true, moreError = false)) }
    notesJob = viewModelScope.launch {
      try {
        val page = runInterruptible(Dispatchers.IO) {
          noteRepository.list(notes.search, notes.status, notes.items.size)
        }
        if (revision == notesRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          val existing = it.notes.items
          it.copy(notes = it.notes.copy(items = existing + page.items.filter { next ->
            existing.none { old -> old.id == next.id }
          }, total = page.total, hasMore = page.hasMore, loadingMore = false))
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (revision == notesRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(notes = it.notes.copy(loadingMore = false, moreError = true))
        }
      }
    }
  }

  fun openNote(id: String) {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    noteDetailJob?.cancel()
    noteHistoryJob?.cancel()
    noteSnapshotJob?.cancel()
    noteRestoreJob?.cancel()
    val revision = ++noteDetailRevision
    mutableState.update { it.copy(notes = it.notes.copy(selectedId = id, detail = null,
      detailLoading = true, detailError = false, metadataError = false,
      history = emptyList(), historyLoading = false, historyError = false,
      snapshot = null, snapshotLoading = false, snapshotError = false,
      restoreBusy = false, restoreError = false, restoredSnapshotId = null,
      deleteError = false, deletedNoteId = null, share = null, shareError = false)) }
    noteDetailJob = viewModelScope.launch {
      try {
        val detail = runInterruptible(Dispatchers.IO) { noteRepository.detail(id) }
        if (revision == noteDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(notes = it.notes.copy(detail = detail, detailLoading = false))
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (revision == noteDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(notes = it.notes.copy(detailLoading = false, detailError = true))
        }
      }
    }
  }

  fun loadNoteHistory() {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    val id = mutableState.value.notes.detail?.id?.takeIf { it == mutableState.value.notes.selectedId }
      ?: return
    noteHistoryJob?.cancel()
    noteSnapshotJob?.cancel()
    mutableState.update { it.copy(notes = it.notes.copy(historyLoading = true,
      historyError = false, snapshot = null, snapshotLoading = false, snapshotError = false)) }
    noteHistoryJob = viewModelScope.launch {
      try {
        val entries = runInterruptible(Dispatchers.IO) { noteRepository.history(id) }
        if (mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.notes.selectedId == id) mutableState.update {
          it.copy(notes = it.notes.copy(history = entries, historyLoading = false))
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.notes.selectedId == id) mutableState.update {
          it.copy(notes = it.notes.copy(historyLoading = false, historyError = true))
        }
      }
    }
  }

  fun loadNoteSnapshot(timestamp: Long) {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    val notes = mutableState.value.notes
    val id = notes.detail?.id?.takeIf { it == notes.selectedId } ?: return
    if (notes.history.none { it.timestamp == timestamp }) return
    noteSnapshotJob?.cancel()
    mutableState.update { it.copy(notes = it.notes.copy(snapshot = null,
      snapshotLoading = true, snapshotError = false)) }
    noteSnapshotJob = viewModelScope.launch {
      try {
        val snapshot = runInterruptible(Dispatchers.IO) { noteRepository.snapshot(id, timestamp) }
        if (mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.notes.selectedId == id) mutableState.update {
          it.copy(notes = it.notes.copy(snapshot = snapshot, snapshotLoading = false))
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.notes.selectedId == id) mutableState.update {
          it.copy(notes = it.notes.copy(snapshotLoading = false, snapshotError = true))
        }
      }
    }
  }

  fun restoreNoteSnapshotToDraft() {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    val notes = mutableState.value.notes
    val detail = notes.detail?.takeIf { it.id == notes.selectedId } ?: return
    val snapshot = notes.snapshot?.takeIf { it.noteId == detail.id } ?: return
    if (detail.remoteVersion == null) return
    if (notes.restoreBusy || notes.draftSaving || notes.metadataBusy) return
    noteDraftJob?.cancel()
    noteAutoSaveJob?.cancel()
    noteCloseAfterSave = false
    mutableState.update { it.copy(notes = it.notes.copy(restoreBusy = true, restoreError = false)) }
    noteRestoreJob = viewModelScope.launch {
      try {
        val restored = withContext(Dispatchers.IO) { noteDraftLock.withLock {
          val previous = noteDraftStore.load(gatewayId, detail.id)
          restoredNoteDraft(detail, snapshot, previous, UUID.randomUUID().toString()).also {
            if (it.needsSync) noteDraftStore.save(gatewayId, it.draft)
            else noteDraftStore.remove(gatewayId, detail.id)
          }
        } }
        if (mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.notes.selectedId == detail.id) {
          mutableState.update { state -> state.copy(notes = state.notes.copy(
            draft = restored.draft, draftSavedVersion = restored.draft.version,
            draftSyncedVersion = if (restored.needsSync) 0 else restored.draft.version,
            draftConflict = null, draftError = false, draftLoading = false,
            drafts = (if (restored.needsSync) listOf(restored.draft) else emptyList()) +
              state.notes.drafts.filterNot { it.id == restored.draft.id },
            restoreBusy = false, restoredSnapshotId = detail.id)) }
          if (restored.needsSync) scheduleNoteAutoSave(gatewayId, restored.draft)
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(notes = it.notes.copy(restoreBusy = false, restoreError = true))
        }
      }
    }
  }

  fun noteSnapshotRestorationHandled(id: String) {
    mutableState.update { state -> if (state.notes.restoredSnapshotId == id)
      state.copy(notes = state.notes.copy(restoredSnapshotId = null)) else state }
  }

  fun updateNoteMetadata(patch: NoteMetadataPatch) {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    val current = mutableState.value.notes
    val note = current.detail?.takeIf { it.id == current.selectedId } ?: return
    if (current.metadataBusy || current.draftSaving ||
      current.draft?.takeIf { it.id == note.id && it.version != current.draftSyncedVersion } != null) return
    mutableState.update { it.copy(notes = it.notes.copy(metadataBusy = true, metadataError = false)) }
    viewModelScope.launch {
      try {
        val updated = runInterruptible(Dispatchers.IO) { noteRepository.updateMetadata(note, patch) }
        if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
        withContext(Dispatchers.IO) { noteDraftLock.withLock {
          val notes = mutableState.value.notes
          val clean = notes.draft?.takeIf { it.id == note.id && it.version == notes.draftSyncedVersion }
          if (clean != null) noteDraftStore.save(gatewayId,
            clean.copy(baseRemoteVersion = updated.remoteVersion ?: clean.baseRemoteVersion))
        } }
        mutableState.update { state ->
          val notes = state.notes
          state.copy(notes = notes.copy(
            detail = if (notes.selectedId == note.id) updated else notes.detail,
            draft = notes.draft?.let { active ->
              if (active.id == note.id && active.version == notes.draftSyncedVersion)
                active.copy(baseRemoteVersion = updated.remoteVersion ?: active.baseRemoteVersion) else active
            },
            items = notes.items.map { item -> if (item.id == note.id) item.copy(
              title = updated.title, status = updated.status, pinned = updated.pinned,
              tags = updated.tags, updatedAt = updated.updatedAt) else item },
            metadataBusy = false))
        }
        loadNotes()
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) {
          val latest = try { runInterruptible(Dispatchers.IO) { noteRepository.detail(note.id) } }
            catch (_: Exception) { null }
          mutableState.update { state -> state.copy(notes = state.notes.copy(
            detail = if (state.notes.selectedId == note.id) latest ?: state.notes.detail else state.notes.detail,
            metadataBusy = false, metadataError = true)) }
        }
      }
    }
  }

  fun deleteNote() {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    val current = mutableState.value.notes
    val note = current.detail?.takeIf { it.id == current.selectedId } ?: return
    val revision = note.remoteVersion ?: return
    if (current.deleteBusy || current.metadataBusy || current.draftSaving ||
      current.restoreBusy || current.draft?.takeIf {
        it.id == note.id && it.version != current.draftSyncedVersion
      } != null) {
      mutableState.update { it.copy(notes = it.notes.copy(deleteError = true)) }
      return
    }
    val command = pendingNoteDeletion?.takeIf { it.gatewayId == gatewayId &&
      it.id == note.id && it.revision == revision }
      ?: PendingNoteDeletion(gatewayId, note.id, revision, UUID.randomUUID().toString())
    pendingNoteDeletion = command
    mutableState.update { it.copy(notes = it.notes.copy(deleteBusy = true, deleteError = false)) }
    viewModelScope.launch {
      try {
        runInterruptible(Dispatchers.IO) { noteRepository.delete(note, command.mutationId) }
        withContext(Dispatchers.IO) { noteDraftLock.withLock { noteDraftStore.remove(gatewayId, note.id) } }
        pendingNoteDeletion = null
        if (mutableState.value.profile?.gatewayId == gatewayId) {
          if (mutableState.value.notes.selectedId == note.id) {
            ++noteDetailRevision
            noteDetailJob?.cancel()
            noteHistoryJob?.cancel()
            noteSnapshotJob?.cancel()
          }
          mutableState.update { state ->
            val notes = state.notes
            val selected = notes.selectedId == note.id
            val sameDraft = notes.draft?.id == note.id
            state.copy(notes = notes.copy(
              items = notes.items.filterNot { it.id == note.id },
              total = (notes.total - notes.items.count { it.id == note.id }).coerceAtLeast(0),
              selectedId = if (selected) null else notes.selectedId,
              detail = if (selected) null else notes.detail,
              draft = if (sameDraft) null else notes.draft,
              drafts = notes.drafts.filterNot { it.id == note.id },
              draftSavedVersion = if (sameDraft) 0 else notes.draftSavedVersion,
              draftSyncedVersion = if (sameDraft) 0 else notes.draftSyncedVersion,
              history = if (selected) emptyList() else notes.history,
              snapshot = if (selected) null else notes.snapshot,
              deleteBusy = false, deleteError = false,
              deletedNoteId = if (selected) note.id else notes.deletedNoteId))
          }
          loadNotes()
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) {
          val latest = try { runInterruptible(Dispatchers.IO) { noteRepository.detail(note.id) } }
            catch (error: CancellationException) { throw error }
            catch (_: Exception) { null }
          if (latest != null && latest.remoteVersion != revision) pendingNoteDeletion = null
          mutableState.update { state -> state.copy(notes = state.notes.copy(
            detail = if (state.notes.selectedId == note.id) latest ?: state.notes.detail else state.notes.detail,
            deleteBusy = false, deleteError = true)) }
          loadNotes()
        }
      }
    }
  }

  fun noteDeletionHandled(id: String) {
    mutableState.update { state -> if (state.notes.deletedNoteId == id)
      state.copy(notes = state.notes.copy(deletedNoteId = null)) else state }
  }

  fun shareNote() {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    val notes = mutableState.value.notes
    val note = notes.detail?.takeIf { it.id == notes.selectedId } ?: return
    if (notes.shareBusy || notes.metadataBusy || notes.deleteBusy || notes.draftSaving ||
      notes.draft?.takeIf { it.id == note.id && it.version != notes.draftSyncedVersion } != null) {
      mutableState.update { it.copy(notes = it.notes.copy(shareError = true)) }
      return
    }
    mutableState.update { it.copy(notes = it.notes.copy(shareBusy = true, shareError = false, share = null)) }
    viewModelScope.launch {
      try {
        val result = runInterruptible(Dispatchers.IO) { noteRepository.share(note) }
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update { state ->
          state.copy(notes = state.notes.copy(shareBusy = false,
            share = if (state.notes.selectedId == note.id) result else null))
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) {
          val latest = try { runInterruptible(Dispatchers.IO) { noteRepository.detail(note.id) } }
            catch (error: CancellationException) { throw error }
            catch (_: Exception) { null }
          mutableState.update { state -> state.copy(notes = state.notes.copy(
            detail = if (state.notes.selectedId == note.id) latest ?: state.notes.detail else state.notes.detail,
            shareBusy = false, shareError = state.notes.selectedId == note.id)) }
        }
      }
    }
  }

  fun dismissNoteShare() {
    mutableState.update { it.copy(notes = it.notes.copy(share = null, shareError = false)) }
  }

  fun loadShares() {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    if (mutableState.value.shares.busyId != null) return
    sharesJob?.cancel()
    val revision = ++sharesRevision
    mutableState.update { state ->
      val previous = state.shares.takeIf { it.gatewayId == gatewayId }
        ?: ShareCenterUiState(gatewayId = gatewayId)
      state.copy(shares = previous.copy(loading = true, error = false))
    }
    sharesJob = viewModelScope.launch {
      try {
        val items = runInterruptible(Dispatchers.IO) { shareRepository.list() }
        if (sharesRevision == revision && mutableState.value.profile?.gatewayId == gatewayId)
          mutableState.update { it.copy(shares = it.shares.copy(items = items, loading = false)) }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (sharesRevision == revision && mutableState.value.profile?.gatewayId == gatewayId)
          mutableState.update { it.copy(shares = it.shares.copy(loading = false, error = true)) }
      }
    }
  }

  fun closeShareCenter() {
    if (mutableState.value.shares.busyId != null) return
    sharesRevision++
    sharesJob?.cancel()
    mutableState.update { it.copy(shares = it.shares.copy(loading = false)) }
  }

  fun revokeShare(id: String) = mutateShare(id) { item ->
    shareRepository.revoke(item.id)
    item.copy(revoked = true)
  }

  fun extendShare(id: String, days: Int) = mutateShare(id) { item ->
    val result = shareRepository.extend(item, days)
    item.copy(expiresAt = result.expiresAt, url = result.url, expired = false)
  }

  private fun mutateShare(id: String, mutation: (ShareItem) -> ShareItem) {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    val shares = mutableState.value.shares
    val item = shares.items.firstOrNull { it.id == id } ?: return
    if (shares.gatewayId != gatewayId || shares.busyId != null || !item.active) return
    sharesJob?.cancel()
    val revision = ++sharesRevision
    mutableState.update { it.copy(shares = it.shares.copy(busyId = id, loading = false, error = false)) }
    viewModelScope.launch {
      var confirmed: ShareItem? = null
      try {
        val updated = runInterruptible(Dispatchers.IO) { mutation(item) }
        confirmed = updated
        if (revision == sharesRevision && mutableState.value.profile?.gatewayId == gatewayId)
          mutableState.update { state -> state.copy(shares = state.shares.copy(
            items = state.shares.items.map { if (it.id == id) updated else it })) }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) { /* Re-read before reporting an uncertain write as failed. */ }
      try {
        val latest = runInterruptible(Dispatchers.IO) { shareRepository.list() }
        if (revision == sharesRevision && mutableState.value.profile?.gatewayId == gatewayId)
          mutableState.update { state -> state.copy(shares = state.shares.copy(
            items = latest, error = confirmed == null)) }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (revision == sharesRevision && mutableState.value.profile?.gatewayId == gatewayId)
          mutableState.update { it.copy(shares = it.shares.copy(error = true)) }
      } finally {
        if (revision == sharesRevision && mutableState.value.profile?.gatewayId == gatewayId)
          mutableState.update { it.copy(shares = it.shares.copy(busyId = null)) }
      }
    }
  }

  fun loadAutomations() {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    automationJob?.cancel()
    val revision = ++automationRevision
    mutableState.update { state ->
      state.copy(progress = state.progress.copy(automations = state.progress.automations.copy(
        listLoading = true, listError = false)))
    }
    automationJob = viewModelScope.launch {
      try {
        val items = runInterruptible(Dispatchers.IO) { automationRepository.list() }
        if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(items = items, listLoaded = true)))
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(listError = true)))
        }
      } finally {
        if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(listLoading = false)))
        }
      }
    }
  }

  fun openAutomation(id: String) {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    automationJob?.cancel()
    val revision = ++automationRevision
    mutableState.update { state ->
      val previous = state.progress.automations
      state.copy(progress = state.progress.copy(automations = previous.copy(
        selectedId = id, detail = null, detailLoading = true, detailError = false,
        runs = emptyList(), runsError = false, selectedRunId = null, run = null, events = emptyList(),
        actionError = if (previous.selectedId == id) previous.actionError else false,
        editError = if (previous.selectedId == id) previous.editError else false,
        deleteError = if (previous.selectedId == id) previous.deleteError else false)))
    }
    automationJob = viewModelScope.launch {
      try {
        val detail = runInterruptible(Dispatchers.IO) { automationRepository.detail(id) }
        if (revision != automationRevision || mutableState.value.profile?.gatewayId != gatewayId) return@launch
        mutableState.update { it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(
          detail = detail, detailLoading = false))) }
        try {
          val runs = runInterruptible(Dispatchers.IO) { automationRepository.runs(id) }
          if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
            it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(runs = runs)))
          }
        } catch (error: CancellationException) { throw error }
        catch (_: Exception) {
          if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
            it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(runsError = true)))
          }
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(detailError = true)))
        }
      } finally {
        if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(detailLoading = false)))
        }
      }
    }
  }

  fun openAutomationRun(id: String) {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    automationJob?.cancel()
    val revision = ++automationRevision
    mutableState.update { state ->
      val previous = state.progress.automations
      val sameRun = previous.selectedRunId == id
      state.copy(progress = state.progress.copy(automations = state.progress.automations.copy(
        selectedRunId = id, run = if (sameRun) previous.run else null,
        runLoading = true, runError = false,
        events = if (sameRun) previous.events else emptyList(), eventsError = false,
        runActionError = if (sameRun) previous.runActionError else false,
        rerunNavigationId = null)))
    }
    automationJob = viewModelScope.launch {
      try {
        val run = runInterruptible(Dispatchers.IO) { automationRepository.run(id) }
        if (revision != automationRevision || mutableState.value.profile?.gatewayId != gatewayId) return@launch
        mutableState.update { it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(
          run = run, runLoading = false))) }
        try {
          val events = runInterruptible(Dispatchers.IO) { automationRepository.events(id) }
          if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
            it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(events = events)))
          }
        } catch (error: CancellationException) { throw error }
        catch (_: Exception) {
          if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
            it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(eventsError = true)))
          }
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(runError = true)))
        }
      } finally {
        if (revision == automationRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(runLoading = false)))
        }
      }
    }
  }

  fun actOnAutomationRun(id: String, action: String) {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    val run = current.progress.automations.run?.takeIf {
      it.id == id && current.progress.automations.selectedRunId == id
    } ?: return
    if (current.progress.automations.runActionBusy) return
    mutableState.update { it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(
      runActionBusy = true, runActionError = false))) }
    viewModelScope.launch {
      var failed = false
      var rerunId: String? = null
      try {
        runInterruptible(Dispatchers.IO) {
          when (action) {
            "cancel" -> automationRepository.cancelRun(run)
            "rerun" -> automationRepository.rerun(run).also { rerunId = it.id }
            else -> throw IllegalArgumentException("INVALID_AUTOMATION_RUN_ACTION")
          }
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) { failed = true }
      finally {
        if (mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.progress.automations.selectedRunId == id) {
          mutableState.update { it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(
            runActionBusy = false, runActionError = failed, rerunNavigationId = rerunId))) }
          if (rerunId == null) openAutomationRun(id)
        }
      }
    }
  }

  fun actOnAutomation(id: String, action: String) {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    val automations = current.progress.automations
    val item = (automations.detail?.takeIf { it.id == id && automations.selectedId == id }
      ?: automations.items.firstOrNull { it.id == id }) ?: return
    if (automations.actionBusy || automations.deleteBusy) return
    mutableState.update { it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(
      actionBusy = true, actionError = false))) }
    viewModelScope.launch {
      var failed = false
      try {
        runInterruptible(Dispatchers.IO) {
          when (action) {
            "run" -> automationRepository.runNow(item)
            "pause" -> automationRepository.setEnabled(item, false)
            "resume" -> automationRepository.setEnabled(item, true)
            else -> throw IllegalArgumentException("INVALID_AUTOMATION_ACTION")
          }
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) { failed = true }
      finally {
        if (mutableState.value.profile?.gatewayId == gatewayId) {
          mutableState.update { it.copy(progress = it.progress.copy(automations = it.progress.automations.copy(
            actionBusy = false, actionError = failed))) }
          if (mutableState.value.progress.automations.selectedId == id) openAutomation(id)
          loadAutomations()
        }
      }
    }
  }

  suspend fun requestAutomationConfiguration(projectId: String?, assistantLocale: String?): String {
    val gatewayId = mutableState.value.profile?.gatewayId ?: error("NO_GATEWAY")
    return runInterruptible(Dispatchers.IO) {
      session.withActiveGateway(gatewayId) { automationRepository.openConfiguration(projectId, assistantLocale) }
    }
  }

  fun showAutomationConfiguration(id: String, prompt: String) =
    selectConversationScoped(id, null, remember = false, fallbackToAssistant = false,
      automationConfiguration = true, initialDraft = prompt)

  fun updateAutomation(id: String, name: String, instruction: String, cron: String, key: String) {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    val item = current.progress.automations.detail?.takeIf {
      it.id == id && current.progress.automations.selectedId == id
    } ?: return
    if (current.progress.automations.editBusy) return
    mutableState.update { it.copy(progress = it.progress.copy(automations =
      it.progress.automations.copy(editBusy = true, editError = false))) }
    viewModelScope.launch {
      try {
        val updated = runInterruptible(Dispatchers.IO) {
          automationRepository.update(item, name, instruction, cron, key)
        }
        if (mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.progress.automations.selectedId == id) {
          mutableState.update { it.copy(progress = it.progress.copy(automations =
            it.progress.automations.copy(editBusy = false, detail = updated,
              editedRevision = it.progress.automations.editedRevision + 1))) }
          loadAutomations()
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.progress.automations.selectedId == id) mutableState.update {
          it.copy(progress = it.progress.copy(automations =
            it.progress.automations.copy(editBusy = false, editError = true)))
        }
      }
    }
  }

  fun deleteAutomation(id: String, key: String) {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    val automations = current.progress.automations
    val item = (automations.detail?.takeIf { it.id == id && automations.selectedId == id }
      ?: automations.items.firstOrNull { it.id == id }) ?: return
    if (automations.deleteBusy || automations.actionBusy) return
    mutableState.update { it.copy(progress = it.progress.copy(automations =
      it.progress.automations.copy(deleteBusy = true, deleteError = false, deletedId = null))) }
    viewModelScope.launch {
      try {
        runInterruptible(Dispatchers.IO) { automationRepository.delete(item, key) }
        if (mutableState.value.profile?.gatewayId == gatewayId) {
          mutableState.update { it.copy(progress = it.progress.copy(automations =
            it.progress.automations.copy(deleteBusy = false, deletedId = id,
              items = it.progress.automations.items.filterNot { entry -> entry.id == id }))) }
          loadAutomations()
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(automations =
            it.progress.automations.copy(deleteBusy = false, deleteError = true)))
        }
      }
    }
  }

  fun changeProgressTaskSearch(text: String) {
    mutableState.update { it.copy(progress = it.progress.copy(taskSearchText = text.take(4096))) }
  }

  fun submitProgressTaskSearch() {
    val query = mutableState.value.progress.taskSearchText.trim()
    mutableState.update { state ->
      val progress = state.progress
      state.copy(progress = progress.copy(taskSearch = query,
        tasks = if (query == progress.taskSearch) progress.tasks else emptyList(),
        taskTotal = if (query == progress.taskSearch) progress.taskTotal else 0))
    }
    refreshProgressTasks()
  }

  fun refreshProgressTasks() {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    progressJob?.cancel()
    progressMoreJob?.cancel()
    val revision = ++progressRevision
    val query = mutableState.value.progress.taskSearch
    mutableState.update { state ->
      val previous = state.progress.takeIf { it.gatewayId == gatewayId } ?: ProgressUiState(gatewayId = gatewayId)
      state.copy(progress = previous.copy(loading = true, loadingMore = false,
        tasksError = false, moreError = false))
    }
    progressJob = viewModelScope.launch {
      try {
        val page = runInterruptible(Dispatchers.IO) { progressRepository.tasks(search = query) }
        if (revision == progressRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(tasks = page.items, taskTotal = page.total))
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (revision == progressRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(tasksError = true))
        }
      }
      if (revision == progressRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
        it.copy(progress = it.progress.copy(loading = false))
      }
    }
  }

  fun loadMoreProgressTasks() {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    val progress = current.progress
    if (progress.gatewayId != gatewayId || progress.loading || progress.loadingMore || progress.tasksError ||
      progress.tasks.size >= progress.taskTotal) return
    val revision = progressRevision
    val offset = progress.tasks.size
    mutableState.update { it.copy(progress = it.progress.copy(loadingMore = true, moreError = false)) }
    progressMoreJob = viewModelScope.launch {
      try {
        val page = runInterruptible(Dispatchers.IO) { progressRepository.tasks(offset = offset, search = progress.taskSearch) }
        if (revision == progressRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update { state ->
          val seen = state.progress.tasks.mapTo(mutableSetOf()) { it.id }
          val newTasks = page.items.filter { seen.add(it.id) }
          state.copy(progress = state.progress.copy(tasks = state.progress.tasks + newTasks,
            taskTotal = if (newTasks.isEmpty()) state.progress.tasks.size else page.total, loadingMore = false))
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (revision == progressRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(loadingMore = false, moreError = true))
        }
      }
    }
  }

  fun openProgressTask(id: String) {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    if (!id.matches(Regex("[A-Za-z0-9_-]{1,128}"))) return
    progressDetailJob?.cancel()
    val revision = ++progressDetailRevision
    mutableState.update { state ->
      val current = state.progress.takeIf { it.gatewayId == gatewayId } ?: ProgressUiState(gatewayId = gatewayId)
      state.copy(progress = current.copy(detailTaskId = id, detailTask = current.detailTask.takeIf { current.detailTaskId == id },
        detailLoading = true, detailError = false, commandError = false, editError = false))
    }
    progressDetailJob = viewModelScope.launch {
      try {
        val task = runInterruptible(Dispatchers.IO) { progressRepository.task(id) }
        if (revision == progressDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) {
          mutableState.update { it.copy(progress = it.progress.copy(detailTask = task, detailLoading = false)) }
          if ("start" in task.allowedCommands) loadProgressAgents()
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (revision == progressDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(detailLoading = false, detailError = true))
        }
      }
    }
  }

  private fun loadProgressAgents() {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    if (current.progress.gatewayId != gatewayId || current.progress.agentsLoading) return
    mutableState.update { it.copy(progress = it.progress.copy(agentsLoading = true, agentsError = false)) }
    viewModelScope.launch {
      try {
        val catalog = runInterruptible(Dispatchers.IO) { conversations.agents() }
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(agents = catalog.agents, agentsLoading = false))
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(agentsLoading = false, agentsError = true))
        }
      }
    }
  }

  suspend fun resolveTaskConversation(taskId: String): String {
    val profile = checkNotNull(mutableState.value.profile)
    val id = runInterruptible(Dispatchers.IO) { conversations.ensureTaskConversation(taskId) }
    val active = mutableState.value.profile
    check(active?.gatewayId == profile.gatewayId && active.deviceId == profile.deviceId) { "GATEWAY_CHANGED" }
    loadConversations()
    return id
  }

  fun commandProgressTask(action: String) = runProgressTaskCommand(action, "")

  fun startProgressTask(agentId: String) = runProgressTaskCommand("start", agentId)

  fun loadProgressProjects() {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    projectsJob?.cancel()
    val revision = ++projectsRevision
    mutableState.update { it.copy(progress = it.progress.copy(projectsLoading = true, projectsError = false)) }
    projectsJob = viewModelScope.launch {
      try {
        val items = runInterruptible(Dispatchers.IO) { progressRepository.projects() }
        if (revision == projectsRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(projects = items, projectsLoading = false))
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (revision == projectsRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(projectsLoading = false, projectsError = true))
        }
      }
    }
  }

  fun openProgressProject(id: String) {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    if (!id.matches(Regex("[A-Za-z0-9_-]{1,128}"))) return
    projectDetailJob?.cancel()
    val revision = ++projectDetailRevision
    mutableState.update { state ->
      val progress = state.progress
      val sameProject = progress.project?.id == id
      state.copy(progress = progress.copy(projectId = id, project = progress.project.takeIf { sameProject },
        projectTasks = if (sameProject) progress.projectTasks else emptyList(),
        projectSessions = if (sameProject) progress.projectSessions else emptyList(),
        projectNotes = if (sameProject) progress.projectNotes else emptyList(),
        projectAutomations = if (sameProject) progress.projectAutomations else emptyList(),
        projectTasksLoading = true, projectTasksError = false, projectSessionsLoading = true,
        projectSessionsError = false, projectNotesLoading = true, projectNotesError = false,
        projectAutomationsLoading = true, projectAutomationsError = false, projectLoading = !sameProject,
        projectError = false))
    }
    projectDetailJob = viewModelScope.launch {
      try {
        val project = runInterruptible(Dispatchers.IO) { progressRepository.project(id) }
        if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(project = project, projectLoading = false))
        }
        val local = runInterruptible(Dispatchers.IO) {
          conversations.projectDrafts(id).map { draft ->
            ProgressProjectSession(draft.conversationId, "", 0, isLocalDraft = true)
          }
        }
        if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(projectSessions = local))
        }
        kotlinx.coroutines.supervisorScope {
          launch {
            try {
              val tasks = runInterruptible(Dispatchers.IO) { progressRepository.projectTasks(id) }
              if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
                it.copy(progress = it.progress.copy(projectTasks = tasks.items, projectTasksLoading = false))
              }
            } catch (error: CancellationException) { throw error }
            catch (_: Exception) {
              if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
                it.copy(progress = it.progress.copy(projectTasksLoading = false, projectTasksError = true))
              }
            }
          }
          launch {
            try {
              val sessions = runInterruptible(Dispatchers.IO) {
                local + progressRepository.projectSessions(id).filterNot { row -> local.any { it.id == row.id } }
              }
              if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
                it.copy(progress = it.progress.copy(projectSessions = sessions, projectSessionsLoading = false))
              }
            } catch (error: CancellationException) { throw error }
            catch (_: Exception) {
              if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
                it.copy(progress = it.progress.copy(projectSessionsLoading = false, projectSessionsError = true))
              }
            }
          }
          launch {
            try {
              val notes = runInterruptible(Dispatchers.IO) { noteRepository.listProject(id).items }
              if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
                it.copy(progress = it.progress.copy(projectNotes = notes, projectNotesLoading = false))
              }
            } catch (error: CancellationException) { throw error }
            catch (_: Exception) {
              if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
                it.copy(progress = it.progress.copy(projectNotesLoading = false, projectNotesError = true))
              }
            }
          }
          launch {
            try {
              val automations = runInterruptible(Dispatchers.IO) { automationRepository.listProject(id) }
              if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
                it.copy(progress = it.progress.copy(projectAutomations = automations,
                  projectAutomationsLoading = false))
              }
            } catch (error: CancellationException) { throw error }
            catch (_: Exception) {
              if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
                it.copy(progress = it.progress.copy(projectAutomationsLoading = false,
                  projectAutomationsError = true))
              }
            }
          }
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (revision == projectDetailRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(projectLoading = false, projectTasksLoading = false, projectSessionsLoading = false,
            projectNotesLoading = false, projectAutomationsLoading = false, projectError = true))
        }
      }
    }
  }

  suspend fun writeProgressProject(mutation: ai.xopc.mobile.gateway.ProjectMutation): ProgressProject {
    val gatewayId = mutableState.value.profile?.gatewayId ?: error("NO_GATEWAY")
    val project = runInterruptible(Dispatchers.IO) {
      session.withActiveGateway(gatewayId) { progressRepository.writeProject(mutation) }
    }
    check(mutableState.value.profile?.gatewayId == gatewayId)
    loadProgressProjects()
    return project
  }

  fun createProgressTask(draft: ProgressTaskEdit) {
    val (title, body, projectId, priority, dueAt) = draft
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    if (current.progress.createBusy || title.trim().isEmpty()) return
    val cleanProject = projectId.trim()
    val signature = listOf(gatewayId, title.trim(), body, cleanProject, priority, dueAt?.toString().orEmpty()).joinToString("\u0000")
    if (signature != createTaskSignature) {
      createTaskSignature = signature
      createTaskKey = UUID.randomUUID().toString()
    }
    val key = createTaskKey
    mutableState.update { it.copy(progress = it.progress.copy(createBusy = true, createError = false)) }
    viewModelScope.launch {
      try {
        val created = runInterruptible(Dispatchers.IO) {
          session.withActiveGateway(gatewayId) { progressRepository.createTask(title, body, cleanProject, key, priority, dueAt) }
        }
        if (mutableState.value.profile?.gatewayId == gatewayId) {
          require(created.projectId.orEmpty() == cleanProject) { "MISMATCHED_PROGRESS_TASK_CREATE" }
          createTaskSignature = ""
          createTaskKey = ""
          mutableState.update { it.copy(progress = it.progress.copy(createBusy = false,
            createSavedRevision = it.progress.createSavedRevision + 1, createdTaskId = created.id)) }
          if (current.progress.projectId == cleanProject && cleanProject.isNotEmpty()) openProgressProject(cleanProject)
          refreshProgressTasks()
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(createBusy = false, createError = true))
        }
      }
    }
  }

  fun createTaskWithChat() {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    if (current.creatingConversation || current.progress.creatingTaskChat) return
    val prompt = getApplication<Application>().getString(R.string.progress_create_task_prompt)
    mutableState.update { it.copy(creatingConversation = true,
      progress = it.progress.copy(creatingTaskChat = true, createTaskChatError = false)) }
    viewModelScope.launch {
      try {
        draftWriteJob?.join()
        val draft = runInterruptible(Dispatchers.IO) {
          conversations.createDraft(current.defaultAgentId).also {
            conversations.saveComposerDraft(it.conversationId, prompt)
          }
        }
        if (mutableState.value.profile?.gatewayId == gatewayId) {
          mutableState.update { it.copy(creatingConversation = false,
            progress = it.progress.copy(creatingTaskChat = false)) }
          selectConversation(draft.conversationId)
          mutableState.update { it.copy(chatNavigationId = draft.conversationId) }
          loadConversations()
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(creatingConversation = false,
            progress = it.progress.copy(creatingTaskChat = false, createTaskChatError = true))
        }
      }
    }
  }

  private fun runProgressTaskCommand(action: String, agentId: String) {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    val task = current.progress.detailTask ?: return
    if (current.progress.gatewayId != gatewayId || current.progress.detailTaskId != task.id ||
      current.progress.commandBusy ||
      (action.substringBefore(':') !in setOf("review", "signoff") &&
        (if (action == "cancel_task") "close" else action.substringBefore(':')) !in task.allowedCommands) ||
      (action == "start" && agentId.trim().isEmpty())) return
    val revision = ++progressCommandRevision
    val key = UUID.randomUUID().toString()
    mutableState.update { it.copy(progress = it.progress.copy(commandBusy = true, commandError = false)) }
    progressCommandJob = viewModelScope.launch {
      try {
        val updated = runInterruptible(Dispatchers.IO) { progressRepository.command(task, action, key, agentId) }
        if (revision == progressCommandRevision && mutableState.value.profile?.gatewayId == gatewayId) mutableState.update { state ->
          val progress = state.progress
          val selected = if (progress.detailTaskId == task.id) updated else progress.detailTask
          state.copy(progress = progress.copy(detailTask = selected, commandBusy = false,
            tasks = progress.tasks.map { if (it.id == updated.id) updated else it }))
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (revision == progressCommandRevision && mutableState.value.profile?.gatewayId == gatewayId) {
          if (mutableState.value.progress.detailTaskId == task.id) openProgressTask(task.id)
          mutableState.update { it.copy(progress = it.progress.copy(commandBusy = false, commandError = true)) }
        }
      }
    }
  }

  fun saveProgressTask(id: String, expectedVersion: Int, edit: ProgressTaskEdit) {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    val task = current.progress.detailTask
    if (current.progress.gatewayId != gatewayId || current.progress.detailTaskId != id ||
      task?.id != id || task.version != expectedVersion || current.progress.editBusy ||
      current.progress.commandBusy) {
      mutableState.update { it.copy(progress = it.progress.copy(editError = true)) }
      return
    }
    mutableState.update { it.copy(progress = it.progress.copy(editBusy = true, editError = false)) }
    progressEditJob = viewModelScope.launch {
      try {
        val updated = runInterruptible(Dispatchers.IO) { progressRepository.updateTask(task, edit.title, edit.body, edit.projectId, edit.priority, edit.dueAt) }
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update { state ->
          val progress = state.progress
          state.copy(progress = progress.copy(editBusy = false, editSavedRevision = progress.editSavedRevision + 1,
            tasks = progress.tasks.map { if (it.id == updated.id) updated else it }))
        }
        if (mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.progress.detailTaskId == id) openProgressTask(id)
        if (mutableState.value.profile?.gatewayId == gatewayId) refreshProgressTasks()
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(progress = it.progress.copy(editBusy = false, editError = true))
        }
      }
    }
  }

  fun onBackground() {
    returnedFromBackground = true
    backgroundedAtMs = System.currentTimeMillis()
    realtime.notifyBackground()
    if (mutableState.value.profile != null && mutableState.value.activeRunId != null) {
      RealtimeKeepAliveController.start(getApplication())
    }
  }

  fun onForeground() {
    RealtimeKeepAliveController.stop(getApplication())
    if (!returnedFromBackground) return
    returnedFromBackground = false
    val backgroundDurationMs = backgroundedAtMs?.let { (System.currentTimeMillis() - it).coerceAtLeast(0L) } ?: 0L
    backgroundedAtMs = null
    if (realtimeEnabled) {
      val reason = if (backgroundDurationMs >= BackoffPolicy.BACKOFF_RESET_AFTER_MS) {
        WakeupReason.APPLICATION_ACTIVE_LONG
      } else {
        WakeupReason.APPLICATION_ACTIVE
      }
      realtime.onWakeup(reason)
      if (backgroundDurationMs >= 5_000L) {
        viewModelScope.launch(Dispatchers.IO) {
          runCatching { session.reprobeP2pNetwork() }
          delay(700)
          val switched = runCatching {
            session.evaluateBestRoute(session.currentNetworkEnvironment(), forceFailover = false)
          }.getOrDefault(false)
          if (switched) {
            session.currentProfile()?.let { updated ->
              mutableState.update { it.copy(profile = updated) }
            }
            realtime.retryNow()
          }
        }
      }
    }
  }

  fun retryChatNetwork() {
    val current = mutableState.value
    if (!realtimeEnabled) return
    if (current.realtimeStatus != "connected") {
      showRealtimeNotice(startVisible = true)
    }
    realtime.retryNow()
    if (current.realtimeStatus == "connected") {
      current.selectedConversationId?.let(::refreshChatAfterConnection)
    }
  }

  private fun wakeRealtimeIfAuthBlocked() {
    val current = mutableState.value
    if (realtimeEnabled &&
      current.transportPhase == TransportPhase.BLOCKED &&
      current.blockedReason == BlockedReason.AUTHENTICATION) {
      realtime.onWakeup(WakeupReason.CREDENTIALS_CHANGED)
    }
  }

  private fun updateRealtimeStatus(status: String) {
    if (status == "connecting" || status == "reconnecting" || status == "network_offline") {
      val current = mutableState.value
      val resuming = current.realtimeStatus == "network_offline" && status == "reconnecting" &&
        current.realtimeNoticeStage > 0
      mutableState.update { state ->
        val updated = state.copy(
          realtimeStatus = status,
          realtimeNoticeStage = if (resuming) 1 else state.realtimeNoticeStage,
        )
        updated.copy(subscriptionSyncState = computeSubscriptionSyncState(updated))
      }
      if (resuming || realtimeNoticeJob == null) showRealtimeNotice(startVisible = resuming)
    } else {
      realtimeNoticeJob?.cancel()
      realtimeNoticeJob = null
      mutableState.update { state ->
        val updated = state.copy(realtimeStatus = status, realtimeNoticeStage = 0)
        updated.copy(subscriptionSyncState = computeSubscriptionSyncState(updated))
      }
    }
  }

  private fun computeSubscriptionSyncState(
    state: ConnectionUiState,
    topics: Map<String, TopicSubscriptionState> = realtime.subscriptionStates(),
  ): SubscriptionSyncState {
    val hasCached = state.messages.isNotEmpty() || state.historyTranscriptId != null
    if (state.historyLoading) return SubscriptionSyncState.SYNCHRONIZING
    if (state.chatSyncError || state.chatError) {
      return if (hasCached) SubscriptionSyncState.CACHED else SubscriptionSyncState.EMPTY
    }
    if (state.realtimeStatus != "connected") {
      return if (hasCached) SubscriptionSyncState.CACHED else SubscriptionSyncState.EMPTY
    }
    val runTopic = state.activeRunId?.let { "run:$it" }
    val runState = runTopic?.let { topics[it]?.syncState }
    val sessionsState = topics["sessions"]?.syncState
    if (runState == SubscriptionSyncState.SYNCHRONIZING || sessionsState == SubscriptionSyncState.SYNCHRONIZING) {
      return SubscriptionSyncState.SYNCHRONIZING
    }
    if (runTopic != null && (runState == SubscriptionSyncState.CACHED || runState == SubscriptionSyncState.EMPTY)) {
      return if (hasCached) SubscriptionSyncState.CACHED else runState
    }
    if (sessionsState == SubscriptionSyncState.CACHED || sessionsState == SubscriptionSyncState.EMPTY) {
      return if (hasCached) SubscriptionSyncState.CACHED else sessionsState
    }
    if (sessionsState == SubscriptionSyncState.LIVE && (runState == null || runState == SubscriptionSyncState.LIVE)) {
      return SubscriptionSyncState.LIVE
    }
    return if (hasCached) SubscriptionSyncState.CACHED else SubscriptionSyncState.EMPTY
  }

  private fun showRealtimeNotice(startVisible: Boolean = false) {
    realtimeNoticeJob?.cancel()
    realtimeNoticeJob = viewModelScope.launch {
      if (!startVisible) delay(1_500)
      mutableState.update { it.copy(realtimeNoticeStage = 1) }
      delay(if (startVisible) 8_000 else 6_500)
      mutableState.update { it.copy(realtimeNoticeStage = 2) }
    }
  }

  private fun refreshChatAfterConnection(id: String) {
    val current = mutableState.value
    if (current.historyLoading || current.draftModelLoading) return
    if (current.chatSyncError && !current.draftModelReady) {
      retryConversation(id)
      return
    }
    refreshSelectedHistory(id)
    refreshRunState(id)
    if (!current.modelsLoading && (current.modelError || current.selectedModelId.isBlank())) {
      loadModels(id)
    }
    refreshClarification()
    refreshSecretRequests()
    refreshChatSchedule(id)
  }

  private fun connectRealtime(recovering: Boolean = false) {
    realtimeEnabled = true
    if (realtimeJob?.isCompleted == false) {
      realtime.connect(recovering)
      return
    }
    realtimeJob = viewModelScope.launch {
      realtime.run(
        onState = { status ->
          updateRealtimeStatus(status)
          if (status == "connected") {
            realtimeReadyRevision++
            mutableState.value.selectedConversationId?.let(::refreshChatAfterConnection)
          }
        },
        onTransportState = { snapshot ->
          mutableState.update {
            it.copy(transportPhase = snapshot.phase, blockedReason = snapshot.blockedReason)
          }
        },
        onSubscriptionState = { topics ->
          mutableState.update { state ->
            state.copy(subscriptionSyncState = computeSubscriptionSyncState(state, topics))
          }
        },
        onConnectionVerified = {
          mutableState.value.selectedConversationId?.let(::refreshChatAfterConnection)
          mutableState.value.profile?.gatewayId?.let { gid ->
            viewModelScope.launch { refreshAssistantUnread(gid, viewedAdaConversationId, viewedAdaTranscriptId) }
          }
        },
        onTopicEventApplied = { topic, eventName, data ->
          if (eventName == "spaces.layout.updated" || eventName.startsWith("local_app.")) {
            mutableState.update { it.copy(spacesSyncRevision = it.spacesSyncRevision + 1) }
          } else if (eventName == "ui_surface.updated") {
            val updatedA2ui = data?.let(ChatA2uiSurface::fromSnapshot)
            val updatedMcp = data?.let(ChatMcpAppSurface::fromSnapshot)
            if (updatedA2ui != null || updatedMcp != null) {
              mutableState.update { state ->
                fun patchRows(rows: List<ConversationMessage>) = rows.map { row ->
                  val nextA2ui = if (updatedA2ui != null && row.a2uiSurfaces.any { it.id == updatedA2ui.id }) {
                    mergeChatA2uiSurfaces(row.a2uiSurfaces, listOf(updatedA2ui))
                  } else {
                    row.a2uiSurfaces
                  }
                  val nextMcp = if (updatedMcp != null && row.mcpAppSurfaces.any { it.surfaceId == updatedMcp.surfaceId }) {
                    mergeChatMcpAppSurfaces(row.mcpAppSurfaces, listOf(updatedMcp))
                  } else {
                    row.mcpAppSurfaces
                  }
                  if (nextA2ui === row.a2uiSurfaces && nextMcp === row.mcpAppSurfaces) row
                  else row.copy(a2uiSurfaces = nextA2ui, mcpAppSurfaces = nextMcp)
                }
                state.copy(messages = patchRows(state.messages), liveMessages = patchRows(state.liveMessages))
              }
            }
          } else if (topic == "gateway" && eventName == "config.reload") {
            val section = data?.optString("section")?.takeIf(String::isNotBlank)
            if (isSkillCatalogConfigReloadSection(section)) {
              mutableState.update { it.copy(skillsSyncRevision = it.skillsSyncRevision + 1) }
            }
          } else if (topic == "sessions") {
            handleSessionsTopicEvent(eventName, data)
          }
          true
        },
        hasCachedData = { topic ->
          val current = mutableState.value
          if (topic.startsWith("run:") || topic == "sessions") {
            current.messages.isNotEmpty() || current.historyTranscriptId != null
          } else false
        },
        onInvalidation = { topic ->
          if (topic == "sessions") {
            if (searchJob?.isActive != true) loadConversations()
            mutableState.value.selectedConversationId?.let { id ->
              refreshSelectedHistory(id)
              refreshRunState(id)
              refreshClarification()
              refreshSecretRequests()
              refreshChatSchedule(id)
            }
          } else if (topic == "gateway") {
            mutableState.update { it.copy(skillsSyncRevision = it.skillsSyncRevision + 1) }
            if (mutableState.value.selectedConversationId != null) {
              refreshSecretRequests()
            }
          } else if (topic.startsWith("run:")) {
            val current = mutableState.value
            if (topic == "run:${current.activeRunId}") {
              flushStream()
              current.selectedConversationId?.let { id ->
                refreshSelectedHistory(id)
                refreshRunState(id)
                refreshClarification()
                refreshSecretRequests()
              }
            }
          }
        },
        onRunEvent = ::handleRunEvent,
        onTaskResult = { conversationId ->
          if (mutableState.value.selectedConversationId == conversationId) refreshSelectedHistory(conversationId)
        },
        onSuggestionChanged = { conversationId ->
          if (conversationId == null || mutableState.value.selectedConversationId == conversationId) refreshNextTurnSuggestion()
        },
        recovering = recovering,
      )
    }
  }

  private fun discardStream() {
    streamCommitJob?.cancel(); streamCommitJob = null
    streamBuffer.clear()
    closedNarrations.clear()
  }

  private fun flushStream() {
    streamCommitJob?.cancel(); streamCommitJob = null
    val current = mutableState.value
    val committed = streamBuffer.drain(current.liveMessages)
    mutableState.update { state ->
      state.copy(liveMessages = committed
        .filterNot { live -> state.messages.any { live.id in it.sourceIds } || live.id in closedNarrations })
    }
  }

  private fun handleRunEvent(event: RunStreamEvent): Boolean {
    val current = mutableState.value
    if (event.runId != current.activeRunId || event.conversationId != current.selectedConversationId) return false
    if (event.type != "assistant_delta") flushStream()
    mutableState.update { state ->
      val nextProgress = state.runProgress.forRun(event.runId).apply(event)
      val musicBump = if (event.type == "tool_end" && event.toolName == "music_generation" && event.status == "success") 1 else 0
      state.copy(
        runProgress = nextProgress,
        musicJobsRevision = state.musicJobsRevision + musicBump,
      )
    }
    if (event.a2uiSurfaces.isNotEmpty()) mutableState.update { state ->
      fun applySurfaces(rows: List<ConversationMessage>) = rows.map { row ->
        val matches = event.a2uiSurfaces.filter { surface -> row.a2uiSurfaces.any { it.id == surface.id } }
        if (matches.isEmpty()) row else row.copy(a2uiSurfaces = mergeChatA2uiSurfaces(row.a2uiSurfaces, matches))
      }
      val saved = applySurfaces(state.messages)
      val live = applySurfaces(state.liveMessages)
      val existingIds = (saved + live).flatMap { it.a2uiSurfaces }.mapTo(hashSetOf()) { it.id }
      val added = event.a2uiSurfaces.filter { it.id !in existingIds && (it.messages.isNotEmpty() || it.fallback.isNotEmpty()) }
        .map { ConversationMessage("a2ui:${it.id}", "assistant", "", turnId = event.runId,
          hasNonTextContent = true, a2uiSurfaces = listOf(it)) }
      state.copy(messages = saved, liveMessages = live + added)
    }
    if (event.chatPreviews.isNotEmpty()) mutableState.update { state ->
      fun applyPreviews(rows: List<ConversationMessage>) = rows.map { row ->
        val matches = event.chatPreviews.filter { preview -> row.chatPreviews.any { it.id == preview.id } }
        if (matches.isEmpty()) row else row.copy(chatPreviews = mergeChatPreviewSurfaces(row.chatPreviews, matches))
      }
      val saved = applyPreviews(state.messages)
      val live = applyPreviews(state.liveMessages)
      val existingIds = (saved + live).flatMap { it.chatPreviews }.mapTo(hashSetOf()) { it.id }
      val added = event.chatPreviews.filter { it.id !in existingIds }
        .map { ConversationMessage("preview:${it.id}", "assistant", "", turnId = event.runId,
          hasNonTextContent = true, chatPreviews = listOf(it)) }
      state.copy(messages = saved, liveMessages = live + added)
    }
    if (event.mcpAppSurfaces.isNotEmpty()) mutableState.update { state ->
      fun applyMcpApps(rows: List<ConversationMessage>) = rows.map { row ->
        val matches = event.mcpAppSurfaces.filter { surface -> row.mcpAppSurfaces.any { it.surfaceId == surface.surfaceId } }
        if (matches.isEmpty()) row else row.copy(mcpAppSurfaces = mergeChatMcpAppSurfaces(row.mcpAppSurfaces, matches))
      }
      val saved = applyMcpApps(state.messages)
      val live = applyMcpApps(state.liveMessages)
      val existingIds = (saved + live).flatMap { it.mcpAppSurfaces }.mapTo(hashSetOf()) { it.surfaceId }
      val added = event.mcpAppSurfaces.filter { it.surfaceId !in existingIds && (it.resourceUri.isNotBlank() || it.fallbackMarkdown.isNotBlank()) }
        .map { ConversationMessage("mcpapp:${it.surfaceId}", "assistant", "", turnId = event.runId,
          hasNonTextContent = true, mcpAppSurfaces = listOf(it)) }
      state.copy(messages = saved, liveMessages = live + added)
    }
    when (event.type) {
      "run_start", "tool_start", "tool_end", "progress", "ui_surface" -> return true
      "user_message" -> {
        val userMsg = event.userMessage ?: return true
        mutableState.update { state ->
          val sealedLive = state.liveMessages.map { row ->
            if (row.role == "assistant" && row.turnId == event.runId && row.text.isNotBlank()) {
              row.copy(answerConfirmed = true)
            } else row
          }
          val cid = userMsg.clientMessageId
          val alreadyExists = !cid.isNullOrBlank() && (
            state.messages.any { it.id == cid || it.renderId == cid || cid in it.sourceIds } ||
              sealedLive.any { it.id == cid || it.renderId == cid || cid in it.sourceIds }
            )
          val text = userMsg.text.trim()
          val nextLive = if (alreadyExists || text.isEmpty()) {
            sealedLive
          } else {
            val rowId = cid ?: "steer:${event.runId}:${System.nanoTime()}"
            val ts = maxOf(
              userMsg.timestampMs ?: System.currentTimeMillis(),
              (state.messages + sealedLive).mapNotNull { it.timestampMs }.maxOrNull() ?: 0L,
            )
            sealedLive + ConversationMessage(
              id = rowId,
              role = "user",
              text = text,
              turnId = event.runId,
              timestampMs = ts,
            )
          }
          state.copy(
            clarification = null,
            liveMessages = nextLive,
          )
        }
        return true
      }
      "assistant_delta" -> {
        val delta = event.delta ?: return false
        val id = event.messageId ?: "live:${event.runId}"
        val refreshed = mutableState.value
        if (id in closedNarrations || refreshed.messages.any { id in it.sourceIds }) return false
        val isConversationSurface = event.textSurface == "conversation" || refreshed.runProgress.textSurface == "conversation"
        if (isConversationSurface) {
          mutableState.update { state ->
            val lastUserIndex = state.liveMessages.indexOfLast { it.role == "user" }
            state.copy(liveMessages = state.liveMessages.filterIndexed { index, it ->
              !(index > lastUserIndex && it.role == "assistant" && it.turnId == event.runId &&
                it.conversationSurface && !it.answerConfirmed && it.id != id)
            })
          }
        }
        val liveNow = mutableState.value.liveMessages
        if (!streamBuffer.append(id, event.runId, liveNow, delta, event.offset, conversationSurface = isConversationSurface)) {
          flushStream()
          realtime.watchRun(null)
          realtime.watchRun(event.runId)
          refreshSelectedHistory(current.selectedConversationId)
          return false
        }
        if (liveNow.isEmpty() || liveNow.none { it.id == id }) flushStream()
        else if (streamCommitJob == null) streamCommitJob = viewModelScope.launch {
          delay(32)
          streamCommitJob = null
          flushStream()
        }
        return true
      }
      "clarify_request" -> {
        refreshClarification()
        return true
      }
      "run_end" -> {
        refreshClarification()
        realtime.watchRun(null)
        mutableState.update { it.copy(activeRunId = null, stoppingRun = false, stopError = false,
          runProgress = it.runProgress.copy(status = event.status ?: "success")) }
        refreshSelectedHistory(current.selectedConversationId)
        refreshRunState(current.selectedConversationId)
        refreshSecretRequests()
        return true
      }
      "assistant_message_end" -> {
        if (event.presentation == "narration") {
          val id = event.messageId ?: "live:${event.runId}"
          closedNarrations += id
          mutableState.update { state ->
            val existing = state.liveMessages.firstOrNull { it.id == id }
            if (existing?.conversationSurface == true) {
              state
            } else {
              state.copy(
                runProgress = state.runProgress.record(id, existing?.text.orEmpty()),
                liveMessages = state.liveMessages.filterNot { it.id == id }
              )
            }
          }
        } else if (event.presentation == "answer") {
          val id = event.messageId ?: "live:${event.runId}"
          mutableState.update { state ->
            val steps = state.runProgress.completedToolCount
            state.copy(liveMessages = state.liveMessages.map { message ->
              if (message.id == id) message.copy(
                answerConfirmed = true,
                executionStepCount = maxOf(message.executionStepCount, steps),
              ) else message
            })
          }
        }
        return true
      }
      "error" -> {
        mutableState.update { it.copy(runError = true, activeRunId = null,
          runProgress = it.runProgress.copy(status = "error")) }
        return true
      }
      else -> return false
    }
  }

  private fun gatewayMutationBusy(): Boolean {
    val current = mutableState.value
    return current.gatewayBusy || current.pairing || current.sending || current.attachmentLoading ||
      current.creatingConversation || current.modelSaving || current.deleteCommitting ||
      current.batchConversationBusy ||
      current.notes.draftSaving ||
      current.shares.busyId != null ||
      current.progress.commandBusy || current.progress.editBusy || current.progress.createBusy ||
      current.progress.automations.actionBusy ||
      current.progress.automations.editBusy || current.progress.automations.deleteBusy
  }

  /** Persist visible local input before any connection identity is changed. */
  private suspend fun quiesceGateway() {
    chatStarters.reset()
    realtimeEnabled = false
    discardStream()
    draftWriteJob?.cancelAndJoin()
    refWriteJob?.cancelAndJoin()
    noteDraftJob?.cancelAndJoin()
    noteAutoSaveJob?.cancelAndJoin()
    val current = mutableState.value
    val oldId = current.profile?.gatewayId
    withContext(Dispatchers.IO) {
      if (!current.historyLoading && !current.chatError) current.selectedConversationId?.let { id ->
        conversations.saveComposerDraft(id, current.draftText)
        conversations.saveComposerRefs(id, current.draftRefs)
      }
      if (oldId != null) current.notes.draft?.let { draft ->
        noteDraftLock.withLock { noteDraftStore.save(oldId, draft) }
      }
    }
    val readers = listOf(searchJob, recentConversationsJob, historyJob, desktopTargetJob, olderHistoryJob, runStateJob, modelJob, agentJob,
      contextJob, contextPanelJob, connectionWaitJob, clarificationJob, secretRequestJob, secretRequestPollJob, referenceJob, suggestionJob,
      progressJob, progressMoreJob, progressDetailJob, progressCommandJob, progressEditJob,
      projectsJob, projectDetailJob, automationJob, notesJob, sharesJob, noteDetailJob, noteHistoryJob,
      noteSnapshotJob, noteRestoreJob, assistantJob, deleteJob)
    clarificationAttempt = null
    secretRequestRevision++
    readers.forEach { it?.cancel() }
    readers.forEach { it?.join() }
    deleteJob = null
    realtime.disconnect()
    realtimeJob?.cancelAndJoin()
    realtimeJob = null
    realtime.watchRun(null)
    listRevision++; historyRevision++; contextRevision++; contextPanelRevision++
    connectionWaitRevision++; referenceRevision++
    progressRevision++; progressDetailRevision++
    projectsRevision++; projectDetailRevision++; automationRevision++
    notesRevision++; noteDetailRevision++
    sharesRevision++
    listSearch = ""
    conversationHistoryScope = null
    remoteConversationOffset = 0
    remoteConversationCursor = null
    updateRealtimeStatus("offline")
  }

  private suspend fun adoptGateway(profile: GatewayProfile?, change: GatewayChange? = null) {
    val currentMusic = ai.xopc.mobile.playback.MusicPlayback.state.value?.track
    if (currentMusic != null && currentMusic.gatewayId != profile?.gatewayId) ai.xopc.mobile.playback.MusicPlayback.stop()
    gatewayProbeGeneration++
    val (profiles, recent) = withContext(Dispatchers.IO) {
      session.savedProfiles() to profile?.let(conversations::cachedRecent)
    }
    unfilteredNotes = null
    cachedChatSnapshots.clear()
    knownLocalDraftIds.clear()
    val startupDraft = if (profile != null && preferOrdinaryHomeDraft) {
      withContext(Dispatchers.IO) {
        runCatching {
          val resolved = resolveOrdinaryDraftArgs(ConnectionUiState(profile = profile), inheritCurrent = false)
          val created = conversations.createDraft(
            resolved.agentId,
            resolved.projectId,
            resolved.executionMode,
            lookupProject = false,
          )
          conversations.rememberSelectedAgent(created.agentId)
          conversations.rememberLastChatScope(created.projectId)
          val cachedModel = conversations.cachedModelSelection(created.conversationId, created.agentId)
          created to cachedModel
        }.getOrNull()
      }
    } else null
    if (startupDraft != null) {
      val (draft, cachedModel) = startupDraft
      knownLocalDraftIds += draft.conversationId
      val resolvedModelId = draft.model.trim().ifBlank { cachedModel?.selectedId.orEmpty() }
      val resolvedThinking = draft.thinkingLevel.takeIf { draft.model.isNotBlank() && it.isNotBlank() }
        ?: cachedModel?.thinkingLevel
        ?: "off"
      val resolvedTier = draft.serviceTier?.ifBlank { "default" } ?: cachedModel?.serviceTier ?: "default"
      mutableState.value = ConnectionUiState(
        profile = profile,
        restoring = false,
        gatewayProfiles = profiles,
        gatewayChange = change,
        recentConversations = recent,
        conversationsLoading = true,
        progress = ProgressUiState(gatewayId = profile?.gatewayId),
        restoringHomeChat = false,
        selectedConversationId = draft.conversationId,
        localChatDraft = true,
        historyLoading = false,
        taskScopeLoading = false,
        draftModelLoading = draft.model.isBlank(),
        draftModelReady = draft.model.isNotBlank(),
        models = cachedModel?.models.orEmpty(),
        selectedModelId = resolvedModelId,
        thinkingLevel = resolvedThinking,
        serviceTier = resolvedTier,
        selectedAgentId = draft.agentId,
      )
    } else {
      mutableState.value = ConnectionUiState(profile = profile, restoring = false, gatewayProfiles = profiles,
        gatewayChange = change, recentConversations = recent, conversationsLoading = profile != null,
        progress = ProgressUiState(gatewayId = profile?.gatewayId), restoringHomeChat = profile != null)
    }
    if (profile == null) return
    withContext(Dispatchers.IO) {
      try {
        conversations.migrateQuickComposerDraft()
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        Log.w("XopcAndroid", "Quick-composer migration deferred: ${error.javaClass.simpleName}")
      }
    }
    connectRealtime()
    loadConversations()
    if (startupDraft != null) {
      val draft = startupDraft.first
      val draftId = draft.conversationId
      loadAssistant()
      if (draft.model.isBlank()) {
        val revision = ++historyRevision
        historyJob?.cancel()
        historyJob = viewModelScope.launch {
          try {
            runInterruptible(Dispatchers.IO) { conversations.prepareDraftModel(draftId) }
            if (revision == historyRevision && mutableState.value.selectedConversationId == draftId) {
              wakeRealtimeIfAuthBlocked()
              mutableState.update { it.copy(draftModelLoading = false, draftModelReady = true) }
              loadModels(draftId)
              loadAgents(draftId)
            }
          } catch (error: CancellationException) {
            throw error
          } catch (_: Exception) {
            if (revision == historyRevision && mutableState.value.selectedConversationId == draftId) {
              mutableState.update { it.copy(draftModelLoading = false, chatSyncError = true) }
              loadModels(draftId)
              loadAgents(draftId)
            }
          }
        }
      } else {
        loadModels(draftId)
        loadAgents(draftId)
      }
      return
    }
    if (mutableState.value.profile?.gatewayId != profile.gatewayId || mutableState.value.selectedConversationId != null) return
    // Cold start always defaults to AdaRoot (bottom tab bar visible).
    openAssistant(remember = false)
  }

  fun openGatewayProfiles() {
    val generation = ++gatewayProbeGeneration
    viewModelScope.launch {
      try {
        val profiles = withContext(Dispatchers.IO) { session.savedProfiles() }
        if (generation != gatewayProbeGeneration) return@launch
        mutableState.update { it.copy(gatewayProfiles = profiles, gatewayProbes = emptyMap(), gatewayError = null) }
        profiles.forEach { probeGateway(it.gatewayId) }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) { if (generation == gatewayProbeGeneration)
        mutableState.update { it.copy(gatewayError = "LOAD_FAILED") } }
    }
  }

  fun probeGateway(gatewayId: String) {
    val generation = gatewayProbeGeneration
    val current = mutableState.value
    if (current.gatewayBusy || current.gatewayProfiles.none { it.gatewayId == gatewayId } ||
      current.gatewayProbes[gatewayId]?.phase == "checking") return
    mutableState.update { it.copy(gatewayProbes = it.gatewayProbes +
      (gatewayId to GatewayProbeUiState())) }
    viewModelScope.launch {
      try {
        val result = runInterruptible(Dispatchers.IO) { session.probeProfile(gatewayId) }
        if (generation == gatewayProbeGeneration &&
          mutableState.value.gatewayProfiles.any { it.gatewayId == gatewayId }) mutableState.update {
          it.copy(gatewayProbes = it.gatewayProbes + (gatewayId to GatewayProbeUiState(
            phase = if (result.status in setOf("healthy", "ok")) "online" else "degraded", result = result)))
        }
      } catch (error: CancellationException) { throw error }
      catch (error: Exception) {
        if (generation == gatewayProbeGeneration &&
          mutableState.value.gatewayProfiles.any { it.gatewayId == gatewayId }) mutableState.update {
          it.copy(gatewayProbes = it.gatewayProbes + (gatewayId to GatewayProbeUiState(
            phase = "offline", error = error.message)))
        }
      }
    }
  }

  fun renameGateway(gatewayId: String, name: String) {
    if (mutableState.value.gatewayBusy) return
    mutableState.update { it.copy(gatewayBusy = true, gatewayError = null) }
    viewModelScope.launch {
      try {
        val (updated, profiles) = withContext(Dispatchers.IO) {
          val updated = session.renameProfile(gatewayId, name)
          updated to session.savedProfiles()
        }
        mutableState.update { it.copy(profile = if (it.profile?.gatewayId == gatewayId) updated else it.profile,
          gatewayProfiles = profiles, gatewayBusy = false) }
      } catch (error: CancellationException) { throw error }
      catch (error: Exception) { mutableState.update { it.copy(gatewayBusy = false,
        gatewayError = error.message ?: "RENAME_FAILED") } }
    }
  }

  fun activateGateway(gatewayId: String) {
    val old = mutableState.value.profile ?: return
    if (old.gatewayId == gatewayId || mutableState.value.gatewayBusy) return
    if (gatewayMutationBusy()) {
      mutableState.update { it.copy(gatewayError = "GATEWAY_OPERATION_BUSY") }
      return
    }
    mutableState.update { it.copy(gatewayBusy = true, gatewayError = null) }
    viewModelScope.launch {
      var quiesced = false
      try {
        runInterruptible(Dispatchers.IO) { session.probeProfile(gatewayId) }
        quiesceGateway(); quiesced = true
        val profile = runInterruptible(Dispatchers.IO) { session.activate(gatewayId) }
        adoptGateway(profile, GatewayChange.Switch)
      } catch (error: CancellationException) { throw error }
      catch (error: Exception) {
        mutableState.update { it.copy(gatewayBusy = false,
          gatewayError = error.message ?: "SWITCH_FAILED") }
        if (quiesced && session.currentProfile()?.gatewayId == old.gatewayId) {
          connectRealtime(); loadConversations()
          mutableState.value.selectedConversationId?.let(::selectConversation)
        }
      }
    }
  }

  fun selectGatewayRoute(gatewayId: String, routeId: String) {
    if (mutableState.value.profile?.gatewayId != gatewayId || mutableState.value.gatewayBusy) return
    if (gatewayMutationBusy()) {
      mutableState.update { it.copy(gatewayError = "GATEWAY_OPERATION_BUSY") }
      return
    }
    mutableState.update { it.copy(gatewayBusy = true, gatewayError = null) }
    viewModelScope.launch {
      try {
        val (profile, probe) = runInterruptible(Dispatchers.IO) {
          val result = session.selectRoute(gatewayId, routeId)
          checkNotNull(session.currentProfile()) to result
        }
        gatewayProbeGeneration++
        mutableState.update { state -> state.copy(
          profile = profile,
          gatewayProfiles = state.gatewayProfiles.map { if (it.gatewayId == gatewayId) profile else it },
          gatewayProbes = state.gatewayProbes + (gatewayId to GatewayProbeUiState(
            phase = if (probe.status in setOf("healthy", "ok")) "online" else "degraded", result = probe)),
        ) }
        realtime.clearBootstrapCache()
        realtime.disconnect()
        connectRealtime()
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        mutableState.update { it.copy(gatewayError = "ROUTE_SWITCH_FAILED") }
      } finally {
        mutableState.update { it.copy(gatewayBusy = false) }
      }
    }
  }

  fun removeGateway(gatewayId: String) {
    if (mutableState.value.gatewayBusy) return
    if (gatewayMutationBusy() && mutableState.value.profile?.gatewayId == gatewayId) {
      mutableState.update { it.copy(gatewayError = "GATEWAY_OPERATION_BUSY") }
      return
    }
    mutableState.update { it.copy(gatewayBusy = true, gatewayError = null) }
    gatewayProbeGeneration++
    viewModelScope.launch {
      var quiesced = false
      try {
        if (mutableState.value.profile?.gatewayId == gatewayId) { quiesceGateway(); quiesced = true }
        val next = withContext(Dispatchers.IO) { session.removeProfile(gatewayId) }
        val cleanupFailed = runCatching { withContext(Dispatchers.IO) {
          conversations.removeGatewayLocal(gatewayId)
          noteDraftStore.removeGateway(gatewayId)
          chatStarters.clearGateway(gatewayId)
        } }.isFailure
        if (quiesced) adoptGateway(next)
        else {
          val profiles = withContext(Dispatchers.IO) { session.savedProfiles() }
          mutableState.update { it.copy(gatewayProfiles = profiles,
            gatewayProbes = it.gatewayProbes - gatewayId, gatewayBusy = false) }
        }
        if (cleanupFailed) mutableState.update { it.copy(gatewayError = "LOCAL_CLEANUP_FAILED") }
      } catch (error: CancellationException) { throw error }
      catch (error: Exception) {
        mutableState.update { it.copy(gatewayBusy = false,
          gatewayError = error.message ?: "REMOVE_FAILED") }
        if (quiesced) connectRealtime()
      }
    }
  }

  fun restore(prepareOrdinaryHomeDraft: Boolean = false) {
    if (prepareOrdinaryHomeDraft) preferOrdinaryHomeDraft = true
    if (restoreStarted || mutableState.value.profile != null) return
    restoreStarted = true
    mutableState.update { it.copy(restoring = true, error = null) }
    viewModelScope.launch {
      try {
        val profile = runInterruptible(Dispatchers.IO) {
          session.restore { code -> mutableState.update { it.copy(confirmationCode = code) } }
        }
        adoptGateway(profile)
      } catch (error: CancellationException) {
        restoreStarted = false
        throw error
      } catch (_: Exception) {
        restoreStarted = false
        mutableState.update { it.copy(restoring = false, error = "RESTORE_FAILED") }
      }
    }
  }

  fun pair(link: String) {
    if (mutableState.value.pairing) return
    val oldProfile = mutableState.value.profile
    if (oldProfile != null && gatewayMutationBusy()) {
      mutableState.update { it.copy(gatewayError = "GATEWAY_OPERATION_BUSY") }
      return
    }
    mutableState.update { it.copy(pairing = true, confirmationCode = null, error = null, gatewayChange = null) }
    pairingJob = viewModelScope.launch {
      var quiesced = false
      try {
        if (oldProfile != null) { quiesceGateway(); quiesced = true }
        val profile = runInterruptible(Dispatchers.IO) {
          session.pair(link) { code -> mutableState.update { it.copy(confirmationCode = code) } }
        }
        adoptGateway(profile, GatewayChange.Pair)
      } catch (error: CancellationException) {
        mutableState.update { it.copy(pairing = false, confirmationCode = null) }
        if (quiesced && session.currentProfile()?.gatewayId == oldProfile?.gatewayId) {
          connectRealtime(); loadConversations()
        }
        throw error
      } catch (error: Exception) {
        val known = setOf("INVALID_INVITATION", "INVALID_SECURE_ORIGIN", "PAIRING_EXPIRED", "PAIRING_REJECTED",
          "PAIRING_CANCELLED", "PAIRING_ALREADY_PENDING", "GATEWAY_IDENTITY_MISMATCH", "NO_VERIFIED_ROUTE")
        mutableState.update { it.copy(pairing = false, confirmationCode = null,
          error = error.message?.takeIf(known::contains) ?: "PAIRING_FAILED") }
        if (quiesced && session.currentProfile()?.gatewayId == oldProfile?.gatewayId) {
          connectRealtime(); loadConversations()
          mutableState.value.selectedConversationId?.let(::selectConversation)
        }
      } finally {
        pairingJob = null
      }
    }
  }

  fun cancelPairing() {
    if (!mutableState.value.pairing || cancelPairingJob?.isActive == true) return
    val active = pairingJob
    cancelPairingJob = viewModelScope.launch {
      try {
        active?.cancelAndJoin()
        withContext(Dispatchers.IO) { session.cancelPairing() }
        mutableState.update { it.copy(pairing = false, confirmationCode = null, error = null) }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        mutableState.update { it.copy(pairing = false, confirmationCode = null,
          error = "PAIRING_CANCEL_FAILED") }
      } finally { cancelPairingJob = null }
    }
  }

  fun setConversationHistoryScope(scope: ConversationHistoryScope?) {
    if (conversationHistoryScope == scope) return
    conversationHistoryScope = scope
    searchJob?.cancel()
    mutableState.update { it.copy(conversationSearch = "", conversationResultsQuery = "", conversations = emptyList(),
      conversationTaskGroups = emptyMap(), conversationsHasMore = false) }
    loadConversations("")
  }

  fun loadConversations(search: String = listSearch) {
    if (mutableState.value.profile == null) return
    listSearch = search.trim()
    val query = listSearch
    val scope = conversationHistoryScope
    remoteConversationOffset = 0
    remoteConversationCursor = null
    val assistantId = mutableState.value.me.agent?.conversationId
    val revision = ++listRevision
    mutableState.update { it.copy(conversationsLoading = true, conversationsLoadingMore = false,
      conversationsHasMore = false, conversationsMoreError = false, conversationsError = false) }
    viewModelScope.launch {
      try {
        val (result, pinned) = runInterruptible(Dispatchers.IO) {
          val page = conversations.list(search = query, scope = scope, mobileView = query.isBlank(), excludedId = assistantId)
          val pinnedPage = if (query.isBlank() && !page.mobileView) conversations.pinnedHistory(scope) else null
          page to pinnedPage
        }
        if (revision == listRevision) {
          remoteConversationOffset = result.remoteCount
          remoteConversationCursor = result.nextCursor
          val combinedItems = if (pinned != null) {
            val seen = pinned.items.mapTo(mutableSetOf()) { it.id }
            pinned.items + result.items.filter { seen.add(it.id) }
          } else result.items
          val combinedTaskGroups = if (pinned != null) pinned.taskGroups + result.taskGroups else result.taskGroups
          mutableState.update { it.copy(conversations = combinedItems, conversationTaskGroups = combinedTaskGroups,
            conversationResultsQuery = query,
            conversationsLoading = false,
            conversationsHasMore = result.hasMore) }
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        if (revision == listRevision) mutableState.update { it.copy(conversationsLoading = false, conversationsError = true) }
      }
    }
  }

  fun loadRecentConversations() = requestRecentConversations(more = false)

  fun loadMoreRecentConversations() = requestRecentConversations(more = true)

  private fun requestRecentConversations(more: Boolean) {
    val current = mutableState.value
    val profile = current.profile ?: return
    if (current.gatewayBusy || current.pairing) return
    val offset = if (more) current.recentConversationsNextOffset ?: return else 0
    val cursor = current.recentConversationsNextCursor.takeIf { more }
    if (!more && current.agents.isEmpty() && agentJob?.isActive != true) loadAgents(current.selectedConversationId)
    if (!more) {
      ensureSidebarDisplayPreferences(profile.gatewayId)
      refreshSidebarModeData()
      val display = mutableState.value.sidebarDisplay
      if (display.archivedOnly || display.groupBy == SidebarGroupBy.Projects) return
    }
    if (recentConversationsJob?.isActive == true) return
    val requestedAt = System.currentTimeMillis()
    mutableState.update { it.copy(recentConversationsLoading = true, recentConversationsError = false,
      recentConversationsNextOffset = offset.takeIf { more }, recentConversationsNextCursor = cursor) }
    recentConversationsJob = viewModelScope.launch {
      try {
        val page = conversations.recent(offset, cursor, current.me.agent?.conversationId)
        mutableState.update { state ->
          val retained = if (more) state.recentConversations.orEmpty() else emptyList()
          val seen = retained.mapTo(mutableSetOf()) { it.id }
          state.copy(recentConversations = retained + page.items.filter { seen.add(it.id) },
            recentConversationsNextOffset = page.nextOffset, recentConversationsNextCursor = page.nextCursor)
        }
        if (!more) withContext(Dispatchers.IO) { conversations.cacheRecent(profile, page.items, requestedAt) }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        mutableState.update { it.copy(recentConversationsError = true) }
      } finally {
        if (isActive) mutableState.update { it.copy(recentConversationsLoading = false) }
      }
    }
  }

  private fun persistRecentConversations() {
    val current = mutableState.value
    val profile = current.profile ?: return
    val rows = current.recentConversations ?: return
    val changedAt = System.currentTimeMillis()
    viewModelScope.launch(Dispatchers.IO) { conversations.cacheRecent(profile, rows, changedAt) }
  }

  private fun ensureSidebarDisplayPreferences(gatewayId: String) {
    val app = getApplication<Application>()
    val groupBy = SidebarPreferencesStore.readGroupBy(app)
    val sortBy = SidebarPreferencesStore.readSortBy(app)
    val collapseState = SidebarPreferencesStore.readCollapseState(app, gatewayId)
    mutableState.update { state ->
      state.copy(sidebarDisplay = state.sidebarDisplay.copy(
        groupBy = groupBy, sortBy = sortBy, collapseState = collapseState,
      ))
    }
  }

  internal fun setSidebarGroupBy(groupBy: SidebarGroupBy) {
    SidebarPreferencesStore.writeGroupBy(getApplication(), groupBy)
    mutableState.update { state ->
      state.copy(sidebarDisplay = state.sidebarDisplay.copy(groupBy = groupBy, archivedOnly = false))
    }
    loadRecentConversations()
  }

  internal fun setSidebarSortBy(sortBy: SidebarSortBy) {
    SidebarPreferencesStore.writeSortBy(getApplication(), sortBy)
    mutableState.update { state ->
      val display = state.sidebarDisplay
      val orderedGroups = SidebarOrdering.orderProjectGroups(display.projectGroups, sortBy, display.layouts)
      val orderedInbox = if (sortBy == SidebarSortBy.Recent) {
        display.inboxSessions.sortedByDescending { SidebarOrdering.parseTimestampMs(it.updatedAt) }
      } else {
        SidebarOrdering.orderItems(
          display.inboxSessions.sortedByDescending { SidebarOrdering.parseTimestampMs(it.updatedAt) },
          display.layouts["inbox"],
        ) { it.id }
      }
      state.copy(sidebarDisplay = display.copy(
        sortBy = sortBy, projectGroups = orderedGroups, inboxSessions = orderedInbox,
      ))
    }
  }

  internal fun setSidebarArchivedOnly(archivedOnly: Boolean) {
    mutableState.update { state ->
      state.copy(sidebarDisplay = state.sidebarDisplay.copy(archivedOnly = archivedOnly))
    }
    loadRecentConversations()
  }

  internal fun toggleSidebarProjectCollapsed(projectId: String, index: Int, activeProjectId: String?) {
    val gatewayId = mutableState.value.profile?.gatewayId ?: "default"
    mutableState.update { state ->
      val display = state.sidebarDisplay
      val currentlyCollapsed = SidebarPreferencesStore.isProjectCollapsed(projectId, index, activeProjectId, display.collapseState)
      val nextCollapsed = display.collapseState.collapsed.toMutableSet()
      val nextExpanded = display.collapseState.expanded.toMutableSet()
      val nextExpandedProjects = display.expandedProjectIds.toMutableSet()
      if (currentlyCollapsed) {
        nextCollapsed.remove(projectId)
        nextExpanded.add(projectId)
      } else {
        nextExpanded.remove(projectId)
        nextCollapsed.add(projectId)
        nextExpandedProjects.remove(projectId)
      }
      val nextState = SidebarProjectCollapseState(nextCollapsed, nextExpanded)
      SidebarPreferencesStore.writeCollapseState(getApplication(), gatewayId, nextState)
      state.copy(sidebarDisplay = display.copy(collapseState = nextState, expandedProjectIds = nextExpandedProjects))
    }
  }

  internal fun toggleAllSidebarProjectsCollapsed(activeProjectId: String?) {
    val gatewayId = mutableState.value.profile?.gatewayId ?: "default"
    mutableState.update { state ->
      val display = state.sidebarDisplay
      val allIds = display.projectGroups.map { it.project.id }.toSet()
      val allCollapsed = display.projectGroups.isNotEmpty() && display.projectGroups.withIndex().all { (idx, group) ->
        SidebarPreferencesStore.isProjectCollapsed(group.project.id, idx, activeProjectId, display.collapseState)
      }
      val nextState = if (allCollapsed) {
        SidebarProjectCollapseState(collapsed = emptySet(), expanded = allIds)
      } else {
        SidebarProjectCollapseState(collapsed = allIds, expanded = emptySet())
      }
      SidebarPreferencesStore.writeCollapseState(getApplication(), gatewayId, nextState)
      state.copy(sidebarDisplay = display.copy(
        collapseState = nextState,
        expandedProjectIds = if (allCollapsed) display.expandedProjectIds else emptySet(),
      ))
    }
  }

  internal fun toggleSidebarProjectExpanded(projectId: String) {
    val display = mutableState.value.sidebarDisplay
    if (projectId in display.expandedProjectIds) {
      mutableState.update { state ->
        state.copy(sidebarDisplay = state.sidebarDisplay.copy(
          expandedProjectIds = state.sidebarDisplay.expandedProjectIds - projectId,
        ))
      }
      return
    }
    val group = display.projectGroups.firstOrNull { it.project.id == projectId } ?: return
    if (!group.sessionHasMore) {
      mutableState.update { state ->
        state.copy(sidebarDisplay = state.sidebarDisplay.copy(
          expandedProjectIds = state.sidebarDisplay.expandedProjectIds + projectId,
        ))
      }
      return
    }
    if (projectId in display.loadingProjectIds) return
    val gatewayId = mutableState.value.profile?.gatewayId ?: return
    val assistantId = mutableState.value.me.agent?.conversationId
    mutableState.update { state ->
      state.copy(sidebarDisplay = state.sidebarDisplay.copy(
        loadingProjectIds = state.sidebarDisplay.loadingProjectIds + projectId,
      ))
    }
    viewModelScope.launch {
      try {
        val fetched = runInterruptible(Dispatchers.IO) { conversations.projectConversations(projectId) }
          .filter { it.id != assistantId && it.status != "archived" && it.status != "pinned" }
        if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
        mutableState.update { state ->
          val currentDisplay = state.sidebarDisplay
          val ordered = if (currentDisplay.sortBy == SidebarSortBy.Recent) {
            fetched.sortedByDescending { SidebarOrdering.parseTimestampMs(it.updatedAt) }
          } else {
            SidebarOrdering.orderItems(fetched, currentDisplay.layouts["project:$projectId"]) { it.id }
          }
          state.copy(sidebarDisplay = currentDisplay.copy(
            projectGroups = currentDisplay.projectGroups.map { entry ->
              if (entry.project.id == projectId) entry.copy(sessions = ordered, sessionTotal = ordered.size, sessionHasMore = false)
              else entry
            },
            expandedProjectIds = currentDisplay.expandedProjectIds + projectId,
            loadingProjectIds = currentDisplay.loadingProjectIds - projectId,
          ))
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        mutableState.update { state ->
          state.copy(sidebarDisplay = state.sidebarDisplay.copy(
            expandedProjectIds = state.sidebarDisplay.expandedProjectIds + projectId,
            loadingProjectIds = state.sidebarDisplay.loadingProjectIds - projectId,
          ))
        }
      }
    }
  }

  internal fun refreshSidebarModeData() {
    val current = mutableState.value
    if (current.profile == null || current.gatewayBusy || current.pairing) return
    when {
      current.sidebarDisplay.archivedOnly -> loadSidebarArchived(more = false)
      current.sidebarDisplay.groupBy == SidebarGroupBy.Projects -> loadSidebarProjects()
      else -> loadSidebarProjectNamesIfNeeded()
    }
  }

  internal fun loadSidebarProjects() {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    if (current.gatewayBusy || current.pairing) return
    val assistantId = current.me.agent?.conversationId
    val selectedId = current.selectedConversationId
    sidebarProjectsJob?.cancel()
    mutableState.update { state ->
      state.copy(sidebarDisplay = state.sidebarDisplay.copy(projectsLoading = true, projectsError = false))
    }
    sidebarProjectsJob = viewModelScope.launch {
      try {
        val payload = runInterruptible(Dispatchers.IO) { conversations.sidebarChatList(selectedId) }
        if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
        mutableState.update { state ->
          val display = state.sidebarDisplay
          val filteredGroups = payload.projects.map { group ->
            val sessions = group.sessions.filter { it.id != assistantId && it.status != "archived" }
            group.copy(sessions = sessions, sessionTotal = maxOf(group.sessionTotal, sessions.size))
          }
          val orderedGroups = SidebarOrdering.orderProjectGroups(filteredGroups, display.sortBy, payload.layouts)
          val filteredPinned = payload.pinned.filter { it.id != assistantId && it.status != "archived" }
          val orderedPinned = SidebarOrdering.orderItems(filteredPinned, payload.layouts["pinned"]) { it.id }
          val filteredInbox = payload.inbox.filter { it.id != assistantId && it.status != "archived" }
            .sortedByDescending { SidebarOrdering.parseTimestampMs(it.updatedAt) }
          val orderedInbox = if (display.sortBy == SidebarSortBy.Recent) filteredInbox
          else SidebarOrdering.orderItems(filteredInbox, payload.layouts["inbox"]) { it.id }
          val names = display.projectNames.toMutableMap()
          orderedGroups.forEach { names[it.project.id] = it.project.name }
          state.copy(sidebarDisplay = display.copy(
            projectGroups = orderedGroups,
            inboxSessions = orderedInbox,
            pinnedSessions = orderedPinned,
            projectNames = names,
            layouts = payload.layouts,
            projectsLoading = false,
            projectsError = false,
          ))
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) {
          mutableState.update { state ->
            state.copy(sidebarDisplay = state.sidebarDisplay.copy(projectsLoading = false, projectsError = true))
          }
        }
      }
    }
  }

  internal fun loadSidebarArchived(more: Boolean) {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    if (current.gatewayBusy || current.pairing) return
    val offset = if (more) current.sidebarDisplay.archivedNextOffset ?: return else 0
    val assistantId = current.me.agent?.conversationId
    sidebarArchivedJob?.cancel()
    mutableState.update { state ->
      state.copy(sidebarDisplay = state.sidebarDisplay.copy(archivedLoading = true, archivedError = false))
    }
    sidebarArchivedJob = viewModelScope.launch {
      try {
        val page = runInterruptible(Dispatchers.IO) { conversations.archivedConversations(offset = offset) }
        if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
        val filtered = page.items.filter { it.id != assistantId }
        mutableState.update { state ->
          val display = state.sidebarDisplay
          val retained = if (more) display.archivedConversations else emptyList()
          val seen = retained.mapTo(mutableSetOf()) { it.id }
          state.copy(sidebarDisplay = display.copy(
            archivedConversations = retained + filtered.filter { seen.add(it.id) },
            archivedNextOffset = if (page.hasMore && page.items.isNotEmpty()) offset + page.items.size else null,
            archivedLoading = false,
            archivedError = false,
          ))
        }
        loadSidebarProjectNamesIfNeeded()
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) {
          mutableState.update { state ->
            state.copy(sidebarDisplay = state.sidebarDisplay.copy(archivedLoading = false, archivedError = true))
          }
        }
      }
    }
  }

  private fun loadSidebarProjectNamesIfNeeded() {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    if (current.sidebarDisplay.projectNames.isNotEmpty()) return
    viewModelScope.launch {
      try {
        val list = runInterruptible(Dispatchers.IO) { progressRepository.projects() }
        if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
        mutableState.update { state ->
          val names = state.sidebarDisplay.projectNames.toMutableMap()
          list.forEach { names[it.id] = it.name }
          state.copy(sidebarDisplay = state.sidebarDisplay.copy(projectNames = names))
        }
      } catch (_: Exception) {
        // Optional subtitle metadata.
      }
    }
  }

  fun updateConversationSearch(text: String) {
    if (text == mutableState.value.conversationSearch) return
    searchJob?.cancel()
    listSearch = text.trim()
    remoteConversationOffset = 0
    remoteConversationCursor = null
    listRevision++
    mutableState.update { state ->
      val clearingResults = listSearch.isEmpty() && state.conversationResultsQuery.isNotEmpty()
      state.copy(conversationSearch = text, conversationsLoading = true,
        conversations = if (clearingResults) emptyList() else state.conversations,
        conversationTaskGroups = if (clearingResults) emptyMap() else state.conversationTaskGroups,
        conversationsLoadingMore = false, conversationsHasMore = false,
        conversationsMoreError = false, conversationsError = false)
    }
    searchJob = viewModelScope.launch {
      delay(250)
      loadConversations(text)
    }
  }

  fun loadMoreConversations() {
    val current = mutableState.value
    if (current.profile == null || current.conversationsLoading || current.conversationsLoadingMore || !current.conversationsHasMore) return
    val revision = listRevision
    val offset = remoteConversationOffset
    val cursor = remoteConversationCursor
    val search = listSearch
    val scope = conversationHistoryScope
    mutableState.update { it.copy(conversationsLoadingMore = true, conversationsMoreError = false) }
    viewModelScope.launch {
      try {
        val page = runInterruptible(Dispatchers.IO) {
          conversations.list(search, offset, scope = scope, mobileView = cursor != null, cursor = cursor,
            excludedId = current.me.agent?.conversationId)
        }
        if (revision == listRevision) {
          remoteConversationOffset = offset + page.remoteCount
          remoteConversationCursor = page.nextCursor
          mutableState.update { state ->
            val seen = state.conversations.mapTo(mutableSetOf()) { it.id }
            state.copy(conversations = state.conversations + page.items.filter { seen.add(it.id) },
              conversationTaskGroups = state.conversationTaskGroups + page.taskGroups,
              conversationsLoadingMore = false, conversationsHasMore = page.hasMore)
          }
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        if (revision == listRevision) mutableState.update { it.copy(conversationsLoadingMore = false, conversationsMoreError = true) }
      }
    }
  }

  fun selectConversation(id: String) = selectConversationScoped(id, null)

  fun restoreConversation(id: String) = selectConversationScoped(id, null, remember = false)

  fun selectProjectConversation(id: String, projectId: String) =
    selectConversationScoped(id, null, remember = false, fallbackToAssistant = false, projectChatOriginId = projectId)

  fun retryConversation(id: String) = selectConversationScoped(id,
    mutableState.value.taskConversationTaskId, remember = false,
    fallbackToAssistant = mutableState.value.taskConversationTaskId == null && !mutableState.value.automationConfigurationChat &&
      mutableState.value.projectChatOriginId == null,
    automationConfiguration = mutableState.value.automationConfigurationChat, projectChatOriginId = mutableState.value.projectChatOriginId)

  fun beginConversationShare(id: String) {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    if (current.conversationShareBusy || (id != current.selectedConversationId &&
      current.conversationSummary(id)?.takeUnless { it.isLocalDraft } == null)) return
    mutableState.update { it.copy(conversationShareBusy = true, conversationShareError = false,
      conversationShareId = id, conversationShareRevoked = false,
      conversationSharePreview = null, conversationShareResult = null) }
    viewModelScope.launch {
      try {
        val (result, preview) = runInterruptible(Dispatchers.IO) {
          val active = conversations.activeShare(id)
          active to if (active == null) conversations.sharePreview(id) else null
        }
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(conversationShareBusy = false, conversationShareResult = result, conversationSharePreview = preview)
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(conversationShareBusy = false, conversationShareError = true)
        }
      }
    }
  }

  fun confirmConversationShare(ttlMs: Long, attachmentIds: List<String>) {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    val preview = current.conversationSharePreview ?: return
    if (current.conversationShareBusy) return
    mutableState.update { it.copy(conversationShareBusy = true, conversationShareError = false) }
    viewModelScope.launch {
      try {
        val result = runInterruptible(Dispatchers.IO) { conversations.share(preview, ttlMs, attachmentIds) }
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(conversationShareBusy = false, conversationShareResult = result)
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(conversationShareBusy = false, conversationShareError = true)
        }
      }
    }
  }

  fun revokeConversationShare() {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    val share = current.conversationShareResult ?: return
    if (current.conversationShareBusy) return
    mutableState.update { it.copy(conversationShareBusy = true, conversationShareError = false) }
    viewModelScope.launch {
      try {
        runInterruptible(Dispatchers.IO) { shareRepository.revoke(share.id) }
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(conversationShareBusy = false, conversationShareResult = null,
            conversationSharePreview = null, conversationShareRevoked = true)
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) mutableState.update {
          it.copy(conversationShareBusy = false, conversationShareError = true)
        }
      }
    }
  }

  fun dismissConversationShare() {
    if (!mutableState.value.conversationShareBusy) mutableState.update { it.copy(
      conversationShareId = null, conversationShareRevoked = false, conversationSharePreview = null,
      conversationShareError = false, conversationShareResult = null) }
  }

  fun selectTaskChildConversation(taskId: String, conversationId: String) {
    val available = mutableState.value.conversationTaskGroups.values.any { group ->
      group.items.any { it.taskId == taskId && it.activeConversationId == conversationId }
    }
    if (available) restoreTaskConversation(taskId, conversationId)
  }

  fun restoreTaskConversation(taskId: String, conversationId: String) {
    selectConversationScoped(conversationId, taskId)
  }

  private fun saveCurrentChatSnapshot() {
    val current = mutableState.value
    val snap = current.snapshotCurrentChat() ?: return
    if (current.historyLoading && snap.messages.isEmpty() && snap.draftText.isEmpty()) return
    cachedChatSnapshots.remove(snap.conversationId)
    cachedChatSnapshots[snap.conversationId] = snap
    if (cachedChatSnapshots.size > 12) {
      cachedChatSnapshots.remove(cachedChatSnapshots.keys.first())
    }
    if (snap.conversationId == current.me.agent?.conversationId) {
      mutableState.update { it.copy(assistantChatSnapshot = snap) }
    }
  }

  private fun selectConversationScoped(id: String, taskId: String?, remember: Boolean = taskId == null,
    fallbackToAssistant: Boolean = taskId == null, automationConfiguration: Boolean = false,
    initialDraft: String = "", projectChatOriginId: String? = null) {
    discardStream()
    if (mutableState.value.profile == null || mutableState.value.discardingDraftId == id ||
      mutableState.value.isConversationDeleting(id)) return
    val previousId = mutableState.value.selectedConversationId
    if (previousId != null && previousId != id) {
      saveCurrentChatSnapshot()
    }
    historyJob?.cancel()
    olderHistoryJob?.cancel()
    runStateJob?.cancel()
    modelJob?.cancel()
    agentJob?.cancel()
    contextJob?.cancel()
    contextRevision++
    contextPanelJob?.cancel()
    contextPanelRevision++
    connectionWaitJob?.cancel()
    connectionWaitRevision++
    clarificationJob?.cancel()
    clarificationAttempt = null
    secretRequestJob?.cancel()
    secretRequestPollJob?.cancel()
    secretRequestRevision++
    chatScheduleJob?.cancel()
    chatScheduleRevision++
    referenceJob?.cancel()
    referenceRevision++
    realtime.watchRun(null)
    val revision = ++historyRevision
    val connectionRevision = realtimeReadyRevision
    val cached = cachedChatSnapshots[id]
    val hasCachedContent = cached != null && (cached.messages.isNotEmpty() || cached.historyTranscriptId != null)
    val summary = mutableState.value.conversationSummary(id)
    val isKnownLocalDraft = !hasCachedContent &&
      (summary?.isLocalDraft == true || (summary == null && id in knownLocalDraftIds))
    mutableState.update { it.copy(selectedConversationId = id, desktopChatTarget = cached?.desktopChatTarget,
      sending = (inFlightSendsByConversation[id] ?: 0) > 0,
      approvalTier = "auto", interactionMode = "default", approvalGrants = emptyList(),
      approvalSaving = false, approvalError = null,
      taskConversationTaskId = taskId, localChatDraft = isKnownLocalDraft, restoringHomeChat = false,
      automationConfigurationChat = automationConfiguration,
      projectChatOriginId = projectChatOriginId ?: it.projectChatOriginId.takeIf { taskId != null || automationConfiguration },
      clarification = cached?.clarification, clarificationBusy = false, clarificationError = null,
      secretRequests = cached?.secretRequests.orEmpty(), secretRequestBusy = false, secretRequestError = null,
      chatScheduleState = cached?.chatScheduleState, chatScheduleBusy = false,
      taskScopeLoading = taskId == null && !hasCachedContent && !isKnownLocalDraft,
      messages = cached?.messages.orEmpty(),
      handoffFrom = cached?.handoffFrom,
      handoffs = cached?.handoffs.orEmpty(),
      handoffError = null,
      draftText = if (initialDraft.isNotBlank()) initialDraft else cached?.draftText.orEmpty(),
      draftRefs = cached?.draftRefs.orEmpty(),
      draftAttachments = cached?.draftAttachments.orEmpty(),
      attachmentLoading = it.profile?.gatewayId?.let { gatewayId ->
        (gatewayId to id) in importingDraftAttachments
      } == true,
      attachmentError = false,
      historyLoading = !hasCachedContent && !isKnownLocalDraft,
      historyTranscriptId = cached?.historyTranscriptId,
      historyLastSeq = cached?.historyLastSeq,
      historyBefore = cached?.historyBefore,
      historyLoadingOlder = false,
      historyOlderError = false,
      draftModelLoading = false, draftModelReady = cached?.draftModelReady ?: false,
      chatError = false, chatSyncError = false,
      activeRunId = cached?.activeRunId,
      stoppingRun = false, stopError = false, runError = false,
      liveMessages = cached?.liveMessages.orEmpty(),
      runProgress = cached?.runProgress ?: AssistantRunProgress(),
      pendingInput = cached?.pendingInput, sendError = false, sendErrorDetail = null, sendRejected = false,
      optimisticText = cached?.optimisticText.orEmpty(),
      optimisticPreviousUserId = cached?.optimisticPreviousUserId,
      chatSendMessageId = cached?.chatSendMessageId,
      referencePicker = ReferencePickerUiState(),
      contextPanel = ContextPanelUiState()) }
    val summaryAgentId = mutableState.value.conversationSummary(id)?.agentId?.takeIf(String::isNotBlank)
      ?: cached?.selectedAgentId?.takeIf(String::isNotBlank)
    val cachedModel = if (cached?.selectedModelId.isNullOrBlank()) {
      conversations.cachedModelSelection(id, summaryAgentId)
    } else null
    mutableState.update { it.copy(
      models = cached?.models?.takeIf(List<ConversationModel>::isNotEmpty) ?: cachedModel?.models.orEmpty(),
      selectedModelId = cached?.selectedModelId?.takeIf(String::isNotBlank) ?: cachedModel?.selectedId.orEmpty(),
      thinkingLevel = cached?.thinkingLevel?.takeIf { _ -> !cached.selectedModelId.isBlank() }
        ?: cachedModel?.thinkingLevel ?: "off",
      serviceTier = cached?.serviceTier?.takeIf { _ -> !cached.selectedModelId.isBlank() }
        ?: cachedModel?.serviceTier ?: "default",
      modelConfigVersion = cached?.modelConfigVersion,
      modelsLoading = false, modelSaving = false, modelError = false,
      agents = cached?.agents.orEmpty(), agentAvatars = cached?.agentAvatars.orEmpty(),
      selectedAgentId = cached?.selectedAgentId.orEmpty(), agentsLoading = false, agentError = false) }
    mutableState.update { it.copy(context = cached?.context, contextLoading = false, contextError = false,
      connectionWait = cached?.connectionWait ?: ConnectionWaitUiState(it.profile?.gatewayId, id),
      taskWelcome = cached?.taskWelcome, projectWelcome = cached?.projectWelcome) }
    refreshDesktopTarget(id)
    historyJob = viewModelScope.launch {
      try {
        draftWriteJob?.join()
        refWriteJob?.join()
        val restored = runInterruptible(Dispatchers.IO) {
          if (remember) runCatching { session.saveMainConversationId(id) }
          if (initialDraft.isNotBlank()) runCatching { conversations.saveComposerDraft(id, initialDraft) }
          val localDraft = runCatching { conversations.draft(id) }.getOrNull()
          if (localDraft != null && taskId == null && !automationConfiguration && localDraft.agentSetupLanguage == null) {
            runCatching { conversations.rememberSelectedAgent(localDraft.agentId) }
            runCatching { conversations.rememberLastChatScope(localDraft.projectId) }
          }
          val activeProfile = session.currentProfile()
          val migratedPending = if (activeProfile != null && (inFlightSendsByConversation[id] ?: 0) == 0) {
            runCatching { conversations.migratePendingInputToOutbox(activeProfile, id) }.getOrNull()
          } else null
          RestoredComposer(
            draft = localDraft,
            text = runCatching { conversations.composerDraft(id) }.getOrDefault(""),
            refs = runCatching { conversations.composerRefs(id) }.getOrDefault(emptyList()),
            attachments = runCatching { conversations.composerAttachments(id) }.getOrDefault(emptyList()),
            pending = migratedPending?.input,
          )
        }
        val (local, composer, refs, attachments, migrated) = restored
        if (migrated != null) outboxWake.trySend(Unit)
        if (revision == historyRevision) mutableState.update {
          it.copy(draftText = composer, draftRefs = refs, draftAttachments = attachments, pendingInput = null,
            taskConversationTaskId = taskId ?: migrated?.taskId, localChatDraft = local != null,
            taskScopeLoading = local == null && taskId == null && migrated?.taskId == null,
            selectedAgentId = local?.agentId.orEmpty())
        }
        if (local != null) {
          knownLocalDraftIds += id
          if (revision == historyRevision) mutableState.update { it.copy(historyLoading = false,
            selectedModelId = local.model.trim().ifBlank { it.selectedModelId },
            draftModelLoading = local.model.isBlank(), draftModelReady = local.model.isNotBlank()) }
          if (local.model.isBlank()) {
            runInterruptible(Dispatchers.IO) { conversations.prepareDraftModel(id) }
            if (revision == historyRevision) {
              wakeRealtimeIfAuthBlocked()
              mutableState.update { it.copy(draftModelLoading = false, draftModelReady = true) }
            }
          }
          if (revision == historyRevision) loadModels(id)
          if (revision == historyRevision) loadAgents(id)
        } else {
          knownLocalDraftIds -= id
          if (revision == historyRevision) loadModels(id)
          if (!hasCachedContent) {
            val diskCached = runInterruptible(Dispatchers.IO) { conversations.cachedHistory(id) }
            if (diskCached != null && revision == historyRevision) {
              mutableState.update { it.copy(
                messages = diskCached.messages,
                handoffFrom = diskCached.handoffFrom,
                handoffs = diskCached.handoffs,
                historyLoading = false,
                draftModelReady = true,
                historyTranscriptId = diskCached.transcriptId,
                historyLastSeq = diskCached.lastSeq,
                historyBefore = diskCached.nextBeforeCursor?.takeIf { _ -> diskCached.transcriptId != null },
                selectedAgentId = diskCached.agentId ?: it.conversationSummary(id)?.agentId.orEmpty(),
              ) }
            }
          }
          val history = runInterruptible(Dispatchers.IO) { conversations.history(id) }
          val previousAgentId = mutableState.value.conversationSummary(id)?.agentId?.takeIf(String::isNotBlank)
            ?: mutableState.value.selectedAgentId.takeIf(String::isNotBlank)
          if (revision == historyRevision) {
            wakeRealtimeIfAuthBlocked()
            mutableState.update { it.copy(messages = history.messages,
              handoffFrom = history.handoffFrom,
              handoffs = history.handoffs,
              historyLoading = false, draftModelReady = true,
              historyTranscriptId = history.transcriptId,
              historyLastSeq = history.lastSeq,
              historyBefore = history.nextBeforeCursor?.takeIf { _ -> history.transcriptId != null },
              selectedAgentId = history.agentId ?: it.conversationSummary(id)?.agentId.orEmpty()) }
          }
          if (revision == historyRevision) refreshRunState(id)
          val resolvedAgentId = history.agentId?.takeIf(String::isNotBlank)
          if (revision == historyRevision && (
              (resolvedAgentId != null && resolvedAgentId != previousAgentId) ||
                mutableState.value.modelError ||
                mutableState.value.selectedModelId.isBlank()
            )) {
            loadModels(id)
          }
          if (revision == historyRevision) loadAgents(id)
          if (revision == historyRevision) loadContext()
          if (revision == historyRevision) refreshConnectionWait()
          if (revision == historyRevision) refreshClarification()
          if (revision == historyRevision) refreshSecretRequests()
          if (revision == historyRevision) refreshChatSchedule(id)
        }
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        android.util.Log.w("GatewayViewModel", "Failed to load conversation history (${error.javaClass.simpleName}: ${error.message})")
        if (revision != historyRevision) return@launch
        val networkError = error.isChatConnectionError()
        mutableState.update { state ->
          val updated = state.copy(
            historyLoading = false,
            draftModelLoading = false,
            taskScopeLoading = false,
            chatError = !networkError,
            chatSyncError = networkError,
          )
          updated.copy(subscriptionSyncState = computeSubscriptionSyncState(updated))
        }
        if (networkError && realtimeReadyRevision != connectionRevision && mutableState.value.realtimeStatus == "connected") {
          refreshChatAfterConnection(id)
        }
        if (fallbackToAssistant && id != mutableState.value.me.agent?.conversationId &&
          error is ai.xopc.mobile.gateway.GatewayHttpException && error.status == 404) {
          cachedChatSnapshots.remove(id)
          withContext(Dispatchers.IO) { session.clearMainConversationId(id) }
          mutableState.update {
            it.copy(unavailableConversationId = id, unavailableConversationRevision = it.unavailableConversationRevision + 1)
          }
          if (revision == historyRevision) openAssistant(remember = false)
        }
      }
    }
  }

  fun loadOlderHistory() {
    val current = mutableState.value
    val id = current.selectedConversationId ?: return
    val transcriptId = current.historyTranscriptId ?: return
    val before = current.historyBefore ?: return
    if (current.historyLoading || current.historyLoadingOlder || current.profile == null) return
    val revision = historyRevision
    mutableState.update { it.copy(historyLoadingOlder = true, historyOlderError = false) }
    olderHistoryJob = viewModelScope.launch {
      try {
        val older = runInterruptible(Dispatchers.IO) { conversations.history(id, before) }
        if (revision != historyRevision) return@launch
        mutableState.update { state ->
          if (state.selectedConversationId != id || state.historyTranscriptId != transcriptId ||
            state.historyBefore != before) state
          else if (older.transcriptId != transcriptId || older.nextBeforeCursor == before) {
            state.copy(historyLoadingOlder = false, historyOlderError = true)
          } else {
            val existingIds = state.messages.mapTo(mutableSetOf()) { it.id }
            val existingSourceIds = state.messages.flatMapTo(mutableSetOf()) { it.sourceIds }
            val filteredOlder = older.messages.filter { msg ->
              existingIds.add(msg.id) && msg.sourceIds.none { it in existingSourceIds }
            }
            state.copy(messages = ensureUniqueRenderIds(filteredOlder + state.messages),
              historyBefore = older.nextBeforeCursor, historyLoadingOlder = false,
              historyOlderError = false)
          }
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        if (revision == historyRevision) mutableState.update { state ->
          if (state.selectedConversationId == id && state.historyBefore == before)
            state.copy(historyLoadingOlder = false, historyOlderError = true) else state
        }
      }
    }
  }

  fun saveMessageAsNote(messageId: String) {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    val conversationId = current.selectedConversationId ?: return
    val message = current.messages.firstOrNull { it.id == messageId && it.role == "assistant" } ?: return
    if (current.savingMessageNoteId != null || message.text.isBlank()) return
    val text = message.text
    val mutationId = UUID.nameUUIDFromBytes(
      "$gatewayId:$conversationId:$messageId:$text".toByteArray(Charsets.UTF_8)).toString()
    mutableState.update { it.copy(savingMessageNoteId = messageId, messageNoteFeedback = null) }
    viewModelScope.launch {
      val saved = try {
        runInterruptible(Dispatchers.IO) { noteRepository.quickCaptureMessage(text, mutationId) }
        true
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) { false }
      mutableState.update { state ->
        if (state.savingMessageNoteId != messageId) state
        else state.copy(savingMessageNoteId = null,
          messageNoteFeedback = if (state.profile?.gatewayId == gatewayId &&
            state.selectedConversationId == conversationId) MessageNoteFeedback(messageId, saved) else null)
      }
    }
  }

  fun messageNoteFeedbackHandled(feedback: MessageNoteFeedback) {
    mutableState.update { state ->
      if (state.messageNoteFeedback == feedback) state.copy(messageNoteFeedback = null) else state
    }
  }

  suspend fun readMessageMedia(conversationId: String, media: ConversationMedia): ByteArray =
    withContext(Dispatchers.IO) { conversations.readMessageMedia(conversationId, media) }

  internal suspend fun messageMediaPlaybackUrl(conversationId: String, media: ConversationMedia): String? =
    withContext(Dispatchers.IO) { conversations.messageMediaPlaybackUrl(conversationId, media) }

  internal suspend fun downloadMessageMedia(conversationId: String, media: ConversationMedia, destination: java.io.File) =
    withContext(Dispatchers.IO) { conversations.downloadMessageMedia(conversationId, media, destination) }

  internal suspend fun requestA2uiSurface(path: String, method: String, body: String): String {
    val gatewayId = checkNotNull(session.currentProfile()?.gatewayId)
    return withContext(Dispatchers.IO) {
      session.request(path, method, body, expectedGatewayId = gatewayId)
    }
  }

  fun loadContext() {
    val id = mutableState.value.selectedConversationId ?: return
    contextJob?.cancel()
    val revision = ++contextRevision
    mutableState.update { it.copy(contextLoading = true, contextError = false,
      taskWelcome = null, projectWelcome = null) }
    contextJob = viewModelScope.launch {
      try {
        val result = runInterruptible(Dispatchers.IO) {
          val loaded = conversations.context(id)
          val snapshot = mutableState.value
          if (loaded.task == null &&
            !snapshot.automationConfigurationChat &&
            snapshot.taskConversationTaskId == null &&
            id != snapshot.me.agent?.conversationId
          ) {
            conversations.rememberLastChatScope(loaded.project?.id)
            val effectiveAgent = snapshot.selectedAgentId.ifBlank { snapshot.conversationSummary(id)?.agentId.orEmpty() }
            if (effectiveAgent.isNotBlank()) conversations.rememberSelectedAgent(effectiveAgent)
          }
          loaded
        }
        if (revision == contextRevision && mutableState.value.selectedConversationId == id) mutableState.update {
          val expectedTask = it.taskConversationTaskId
          if (expectedTask != null && result.task?.id != expectedTask) it.copy(
            contextLoading = false, contextError = true, taskScopeLoading = true)
          else it.copy(context = result, contextLoading = false, taskScopeLoading = false,
            taskConversationTaskId = result.task?.id)
        }
        val taskWelcome = result.task?.let { task ->
          try { runInterruptible(Dispatchers.IO) { conversations.taskWelcome(task) } }
          catch (error: CancellationException) { throw error }
          catch (_: Exception) { null }
        }
        val projectWelcome = if (result.task == null) result.project?.let { project ->
          try { runInterruptible(Dispatchers.IO) { conversations.projectWelcome(project) } }
          catch (error: CancellationException) { throw error }
          catch (_: Exception) { null }
        } else null
        if (revision == contextRevision && mutableState.value.selectedConversationId == id) mutableState.update {
          it.copy(taskWelcome = taskWelcome, projectWelcome = projectWelcome)
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        if (revision == contextRevision && mutableState.value.selectedConversationId == id) mutableState.update {
          it.copy(contextLoading = false, contextError = true, taskScopeLoading = true)
        }
      }
    }
  }

  fun loadContextPanel(mode: String, path: String = "", query: String = "") {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    val conversationId = current.selectedConversationId ?: return
    if (mode !in setOf("project", "environment", "directory", "files") ||
      path.length > 4096 || query.length > 4096) return
    contextPanelJob?.cancel()
    val revision = ++contextPanelRevision
    mutableState.update { it.copy(contextPanel = ContextPanelUiState(gatewayId, conversationId,
      mode = mode, loading = true, filePath = path, fileQuery = query)) }
    contextPanelJob = viewModelScope.launch {
      try {
        val loaded = runInterruptible(Dispatchers.IO) {
          when (mode) {
            "project" -> ContextPanelUiState(gatewayId, conversationId, mode,
              projects = progressRepository.projects().filter { it.status != "archived" })
            "environment" -> ContextPanelUiState(gatewayId, conversationId, mode,
              environment = conversations.contextEnvironmentOptions(
                requireNotNull(current.context?.project?.id)))
            "directory" -> ContextPanelUiState(gatewayId, conversationId, mode,
              directories = conversations.contextDirectories(path))
            else -> {
              conversations.materialize(conversationId, "session_resources")
              val root = org.json.JSONObject(session.request(
                "/api/files/contexts/session/${java.net.URLEncoder.encode(conversationId, "UTF-8")}"))
              val spaceId = root.getJSONObject("space").getString("id")
              ContextPanelUiState(gatewayId, conversationId, mode,
                files = fileRepository.list(spaceId, path, query), filePath = path, fileQuery = query)
            }
          }
        }
        if (revision == contextPanelRevision && mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.selectedConversationId == conversationId) mutableState.update {
          it.copy(contextPanel = loaded)
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (revision == contextPanelRevision && mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.selectedConversationId == conversationId) mutableState.update {
          it.copy(contextPanel = it.contextPanel.copy(loading = false, error = true))
        }
      }
    }
  }

  fun setContextDirectory() {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    val id = current.selectedConversationId ?: return
    val path = current.contextPanel.directories?.currentPath ?: return
    if (current.context?.workingDirectoryLocked == true || current.contextPanel.saving ||
      current.contextPanel.loading || path.isBlank()) return
    contextPanelJob?.cancel()
    val revision = ++contextPanelRevision
    mutableState.update { it.copy(contextPanel = it.contextPanel.copy(saving = true, error = false)) }
    contextPanelJob = viewModelScope.launch {
      try {
        runInterruptible(Dispatchers.IO) { conversations.setContextDirectory(id, path) }
        if (revision == contextPanelRevision && mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.selectedConversationId == id) {
          mutableState.update { it.copy(contextPanel = ContextPanelUiState()) }
          loadContext()
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (revision == contextPanelRevision && mutableState.value.selectedConversationId == id) mutableState.update {
          it.copy(contextPanel = it.contextPanel.copy(saving = false, error = true))
        }
      }
    }
  }

  fun addContextFile(file: ManagedFile) {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    val id = current.selectedConversationId ?: return
    if (file.kind != "file" || current.contextPanel.saving || current.contextPanel.loading || current.sending ||
      current.attachmentLoading || current.draftAttachments.size >= 10 ||
      current.contextPanel.gatewayId != gatewayId || current.contextPanel.conversationId != id ||
      current.contextPanel.files.none { it == file } || current.pendingInput != null || current.draftAttachments.any {
        it.workspaceRelativePath == file.relativePath
      }) return
    if (file.size !in 1..ai.xopc.mobile.gateway.ChatAttachmentStore.MAX_BYTES.toLong() ||
      current.draftAttachments.sumOf { it.size.toLong() } + file.size > ai.xopc.mobile.gateway.ChatAttachmentStore.MAX_TOTAL_BYTES.toLong()) {
      mutableState.update { it.copy(contextPanel = it.contextPanel.copy(error = true)) }
      return
    }
    contextPanelJob?.cancel()
    val revision = ++contextPanelRevision
    mutableState.update { it.copy(contextPanel = it.contextPanel.copy(saving = true, error = false)) }
    contextPanelJob = viewModelScope.launch {
      try {
        val attachment = runInterruptible(Dispatchers.IO) {
          conversations.addComposerFile(gatewayId, id, file)
        }
        if (revision == contextPanelRevision && mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.selectedConversationId == id) mutableState.update {
          it.copy(draftAttachments = it.draftAttachments + attachment,
            contextPanel = it.contextPanel.copy(saving = false))
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (revision == contextPanelRevision && mutableState.value.selectedConversationId == id) mutableState.update {
          it.copy(contextPanel = it.contextPanel.copy(saving = false, error = true))
        }
      }
    }
  }

  fun createContextConversation(projectId: String?, mode: String?) {
    val current = mutableState.value
    if (current.sending || current.historyLoading || current.pendingInput != null) return
    if (projectId == current.context?.project?.id &&
      (mode == null || mode == current.context?.environment?.kind)) return
    createConversationFor(current.selectedAgentId.ifBlank { current.defaultAgentId }, false,
      projectId = projectId, executionMode = mode, projectChatOriginId = current.projectChatOriginId)
  }

  fun refreshClarification() {
    val current = mutableState.value
    val id = current.selectedConversationId ?: return
    val gatewayId = current.profile?.gatewayId ?: return
    if (current.historyLoading || current.clarificationBusy || clarificationJob?.isActive == true) return
    clarificationJob = viewModelScope.launch {
      try {
        val prompt = runInterruptible(Dispatchers.IO) { if (conversations.draft(id) != null) null else clarificationRepository.snapshot(id) }
        if (mutableState.value.selectedConversationId == id && mutableState.value.profile?.gatewayId == gatewayId)
          mutableState.update { it.copy(clarification = prompt) }
      } catch (failure: CancellationException) { throw failure }
      catch (failure: Exception) {
        if (mutableState.value.selectedConversationId == id && mutableState.value.profile?.gatewayId == gatewayId)
          mutableState.update { it.copy(clarificationError = failure.message) }
      }
    }
  }

  fun respondToClarification(command: ClarificationCommand) {
    val current = mutableState.value
    val prompt = current.clarification ?: return
    if (current.clarificationBusy || prompt.expired()) return
    val gatewayId = current.profile?.gatewayId
    val previous = clarificationAttempt
    val key = if (previous?.first == prompt.id && previous.second == command) previous.third else UUID.randomUUID().toString()
    clarificationAttempt = Triple(prompt.id, command, key)
    mutableState.update { it.copy(clarificationBusy = true, clarificationError = null) }
    viewModelScope.launch {
      try {
        runInterruptible(Dispatchers.IO) { clarificationRepository.respond(prompt, command, key) }
        if (mutableState.value.profile?.gatewayId == gatewayId && mutableState.value.clarification?.id == prompt.id) {
          mutableState.update { it.copy(clarification = null, clarificationBusy = false) }
          clarificationAttempt = null
          refreshRunState(prompt.conversationId); refreshSelectedHistory(prompt.conversationId)
        }
      } catch (failure: CancellationException) { throw failure }
      catch (failure: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId && mutableState.value.clarification?.id == prompt.id)
          mutableState.update { it.copy(clarificationBusy = false, clarificationError = failure.message) }
        refreshClarification()
      }
    }
  }

  fun clearSecretRequestError() {
    if (mutableState.value.secretRequestError != null) {
      mutableState.update { it.copy(secretRequestError = null) }
    }
  }

  fun refreshSecretRequests() {
    val current = mutableState.value
    val id = current.selectedConversationId ?: return
    val gatewayId = current.profile?.gatewayId ?: return
    if (current.historyLoading || current.secretRequestBusy) return
    secretRequestJob?.cancel()
    val revision = ++secretRequestRevision
    secretRequestJob = viewModelScope.launch {
      try {
        val requests = runInterruptible(Dispatchers.IO) {
          conversations.listSecretRequests(id)
        }
        if (revision == secretRequestRevision &&
          mutableState.value.selectedConversationId == id &&
          mutableState.value.profile?.gatewayId == gatewayId
        ) {
          mutableState.update { state ->
            val pendingStillPresent = requests.any { it.status == "pending" }
            state.copy(
              secretRequests = requests,
              secretRequestError = if (pendingStillPresent) state.secretRequestError else null,
            )
          }
          syncSecretRequestPolling()
        }
      } catch (failure: CancellationException) {
        throw failure
      } catch (_: Exception) {
        // Keep current secret request list on transient sync failures.
      }
    }
  }

  fun refreshChatSchedule(conversationId: String? = mutableState.value.selectedConversationId) {
    val current = mutableState.value
    val id = conversationId?.takeIf(String::isNotBlank) ?: return
    val gatewayId = current.profile?.gatewayId ?: return
    if (current.conversationSummary(id)?.isLocalDraft == true) {
      if (current.selectedConversationId == id) {
        mutableState.update { it.copy(chatScheduleState = null) }
      }
      return
    }
    chatScheduleJob?.cancel()
    val revision = ++chatScheduleRevision
    chatScheduleJob = viewModelScope.launch {
      try {
        val state = runInterruptible(Dispatchers.IO) {
          chatScheduleRepository.getState(id)
        }
        if (revision == chatScheduleRevision &&
          mutableState.value.selectedConversationId == id &&
          mutableState.value.profile?.gatewayId == gatewayId
        ) {
          mutableState.update { it.copy(chatScheduleState = state) }
        }
      } catch (failure: CancellationException) {
        throw failure
      } catch (_: Exception) {
        // Keep last known schedule state on transient network errors.
      }
    }
  }

  suspend fun createChatSchedule(conversationId: String, input: ChatScheduleMutationInput): ChatScheduleState {
    mutableState.update { it.copy(chatScheduleBusy = true) }
    return try {
      val updated = runInterruptible(Dispatchers.IO) {
        chatScheduleRepository.create(conversationId, input)
      }
      mutableState.update { state ->
        if (state.selectedConversationId == conversationId) {
          state.copy(chatScheduleState = updated, chatScheduleBusy = false)
        } else {
          state.copy(chatScheduleBusy = false)
        }
      }
      updated
    } catch (error: CancellationException) {
      mutableState.update { it.copy(chatScheduleBusy = false) }
      throw error
    } catch (error: Exception) {
      mutableState.update { it.copy(chatScheduleBusy = false) }
      throw error
    }
  }

  suspend fun updateChatSchedule(
    conversationId: String,
    scheduleId: String,
    input: ChatScheduleMutationInput,
  ): ChatScheduleState {
    mutableState.update { it.copy(chatScheduleBusy = true) }
    return try {
      val updated = runInterruptible(Dispatchers.IO) {
        chatScheduleRepository.update(conversationId, scheduleId, input)
      }
      mutableState.update { state ->
        if (state.selectedConversationId == conversationId) {
          state.copy(chatScheduleState = updated, chatScheduleBusy = false)
        } else {
          state.copy(chatScheduleBusy = false)
        }
      }
      updated
    } catch (error: CancellationException) {
      mutableState.update { it.copy(chatScheduleBusy = false) }
      throw error
    } catch (error: Exception) {
      mutableState.update { it.copy(chatScheduleBusy = false) }
      throw error
    }
  }

  suspend fun deleteChatSchedule(conversationId: String, scheduleId: String): ChatScheduleState {
    mutableState.update { it.copy(chatScheduleBusy = true) }
    return try {
      val updated = runInterruptible(Dispatchers.IO) {
        chatScheduleRepository.delete(conversationId, scheduleId)
      }
      mutableState.update { state ->
        if (state.selectedConversationId == conversationId) {
          state.copy(chatScheduleState = updated, chatScheduleBusy = false)
        } else {
          state.copy(chatScheduleBusy = false)
        }
      }
      updated
    } catch (error: CancellationException) {
      mutableState.update { it.copy(chatScheduleBusy = false) }
      throw error
    } catch (error: Exception) {
      mutableState.update { it.copy(chatScheduleBusy = false) }
      throw error
    }
  }

  suspend fun activateChatScheduleDraft(conversationId: String, scheduleId: String): ChatScheduleState {
    mutableState.update { it.copy(chatScheduleBusy = true) }
    return try {
      val updated = runInterruptible(Dispatchers.IO) {
        chatScheduleRepository.activateDraft(conversationId, scheduleId)
      }
      mutableState.update { state ->
        if (state.selectedConversationId == conversationId) {
          state.copy(chatScheduleState = updated, chatScheduleBusy = false)
        } else {
          state.copy(chatScheduleBusy = false)
        }
      }
      updated
    } catch (error: CancellationException) {
      mutableState.update { it.copy(chatScheduleBusy = false) }
      throw error
    } catch (error: Exception) {
      mutableState.update { it.copy(chatScheduleBusy = false) }
      throw error
    }
  }

  suspend fun cancelChatScheduleDraft(conversationId: String, scheduleId: String): ChatScheduleState {
    mutableState.update { it.copy(chatScheduleBusy = true) }
    return try {
      val updated = runInterruptible(Dispatchers.IO) {
        chatScheduleRepository.cancelDraft(conversationId, scheduleId)
      }
      mutableState.update { state ->
        if (state.selectedConversationId == conversationId) {
          state.copy(chatScheduleState = updated, chatScheduleBusy = false)
        } else {
          state.copy(chatScheduleBusy = false)
        }
      }
      updated
    } catch (error: CancellationException) {
      mutableState.update { it.copy(chatScheduleBusy = false) }
      throw error
    } catch (error: Exception) {
      mutableState.update { it.copy(chatScheduleBusy = false) }
      throw error
    }
  }

  suspend fun triggerChatScheduleNow(conversationId: String, scheduleId: String): ChatScheduleTriggerResult {
    mutableState.update { it.copy(chatScheduleBusy = true) }
    return try {
      val result = runInterruptible(Dispatchers.IO) {
        chatScheduleRepository.triggerNow(conversationId, scheduleId)
      }
      mutableState.update { state ->
        val nextState = result.state?.takeIf { state.selectedConversationId == conversationId }
          ?: state.chatScheduleState
        state.copy(chatScheduleState = nextState, chatScheduleBusy = false)
      }
      if (result.state == null) refreshChatSchedule(conversationId)
      result
    } catch (error: CancellationException) {
      mutableState.update { it.copy(chatScheduleBusy = false) }
      throw error
    } catch (error: Exception) {
      mutableState.update { it.copy(chatScheduleBusy = false) }
      throw error
    }
  }

  private fun syncSecretRequestPolling() {
    val current = mutableState.value
    val id = current.selectedConversationId
    val gatewayId = current.profile?.gatewayId
    val shouldPoll = id != null &&
      gatewayId != null &&
      current.realtimeStatus != "offline" &&
      (current.activeSecretRequest != null || current.activeRunId != null)
    if (!shouldPoll) {
      secretRequestPollJob?.cancel()
      secretRequestPollJob = null
      return
    }
    if (secretRequestPollJob?.isActive == true) return
    secretRequestPollJob = viewModelScope.launch {
      while (true) {
        delay(3_500)
        val latest = mutableState.value
        val activeId = latest.selectedConversationId
        val activeGatewayId = latest.profile?.gatewayId
        if (activeId == null ||
          activeGatewayId == null ||
          (latest.activeSecretRequest == null && latest.activeRunId == null)
        ) {
          break
        }
        if (!latest.historyLoading && !latest.secretRequestBusy) {
          val revision = secretRequestRevision
          try {
            val requests = runInterruptible(Dispatchers.IO) {
              conversations.listSecretRequests(activeId)
            }
            if (revision == secretRequestRevision &&
              mutableState.value.selectedConversationId == activeId &&
              mutableState.value.profile?.gatewayId == activeGatewayId
            ) {
              mutableState.update { state ->
                val pendingStillPresent = requests.any { it.status == "pending" }
                state.copy(
                  secretRequests = requests,
                  secretRequestError = if (pendingStillPresent) state.secretRequestError else null,
                )
              }
            }
          } catch (failure: CancellationException) {
            throw failure
          } catch (_: Exception) {
            // Continue polling while pending/running.
          }
        }
      }
      secretRequestPollJob = null
    }
  }

  suspend fun respondToSecretRequest(requestId: String, submission: SecretSubmission): Boolean {
    val current = mutableState.value
    val target = current.secretRequests.firstOrNull { it.requestId == requestId && it.status == "pending" }
      ?: return false
    val gatewayId = current.profile?.gatewayId ?: return false
    if (current.secretRequestBusy) return false
    mutableState.update { it.copy(secretRequestBusy = true, secretRequestError = null) }
    return try {
      val updated = runInterruptible(Dispatchers.IO) {
        conversations.respondToSecretRequest(requestId, submission)
      }
      cachedChatSnapshots[target.conversationId]?.let { snap ->
        val updatedSnapList = if (snap.secretRequests.any { it.requestId == updated.requestId }) {
          snap.secretRequests.map { if (it.requestId == updated.requestId) updated else it }
        } else {
          snap.secretRequests + updated
        }
        cachedChatSnapshots[target.conversationId] = snap.copy(secretRequests = updatedSnapList)
      }
      if (mutableState.value.profile?.gatewayId == gatewayId &&
        mutableState.value.selectedConversationId == target.conversationId
      ) {
        mutableState.update { state ->
          val replaced = if (state.secretRequests.any { it.requestId == updated.requestId }) {
            state.secretRequests.map { if (it.requestId == updated.requestId) updated else it }
          } else {
            state.secretRequests + updated
          }
          state.copy(
            secretRequests = replaced,
            secretRequestBusy = false,
            secretRequestError = null,
          )
        }
        syncSecretRequestPolling()
        refreshRunState(target.conversationId)
        refreshSelectedHistory(target.conversationId)
      }
      true
    } catch (failure: CancellationException) {
      if (mutableState.value.profile?.gatewayId == gatewayId &&
        mutableState.value.selectedConversationId == target.conversationId
      ) {
        mutableState.update { it.copy(secretRequestBusy = false) }
      }
      throw failure
    } catch (failure: Exception) {
      val submitError = failure as? SecretRequestSubmitException
      val errorText = submitError?.message?.takeIf(String::isNotBlank)
        ?: "Could not save secret. Try again."
      if (mutableState.value.profile?.gatewayId == gatewayId &&
        mutableState.value.selectedConversationId == target.conversationId
      ) {
        mutableState.update { it.copy(secretRequestBusy = false, secretRequestError = errorText) }
        if (submitError?.status == 409) {
          refreshSecretRequests()
        }
      }
      false
    }
  }

  fun refreshConnectionWait() {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    val id = current.selectedConversationId ?: return
    if (current.historyLoading || current.connectionWait.loading) return
    connectionWaitJob?.cancel()
    val revision = ++connectionWaitRevision
    mutableState.update { it.copy(connectionWait = it.connectionWait.copy(gatewayId = gatewayId,
      conversationId = id, loading = it.connectionWait.snapshot == null, error = false)) }
    connectionWaitJob = viewModelScope.launch {
      try {
        val snapshot = runInterruptible(Dispatchers.IO) {
          if (conversations.draft(id) != null) null else connectionWaitRepository.snapshot(id)
        }
        if (revision == connectionWaitRevision && mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.selectedConversationId == id) mutableState.update {
          val previous = it.connectionWait.snapshot
          val accepted = if (snapshot != null && previous != null &&
            previous.transcriptId == snapshot.transcriptId && previous.revision > snapshot.revision) previous
          else snapshot
          it.copy(connectionWait = ConnectionWaitUiState(gatewayId, id, accepted))
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (revision == connectionWaitRevision && mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.selectedConversationId == id) mutableState.update {
          it.copy(connectionWait = it.connectionWait.copy(loading = false, error = true))
        }
      }
    }
  }

  suspend fun actOnConnectionWait(snapshot: ConnectionWaitSnapshot, action: String, needKey: String?, accountId: String?): String? {
    val start = mutableState.value
    val profile = checkNotNull(start.profile)
    val id = checkNotNull(start.selectedConversationId)
    check(start.connectionWait.snapshot == snapshot) { "CONNECTION_STATE_CHANGED" }
    val result = runInterruptible(Dispatchers.IO) {
      session.withActiveGateway(profile.gatewayId) {
        check(session.currentProfile()?.deviceId == profile.deviceId) { "GATEWAY_CHANGED" }
        connectionWaitRepository.act(id, snapshot, action, needKey, accountId)
      }
    }
    val current = mutableState.value
    if (current.profile?.gatewayId != profile.gatewayId || current.profile.deviceId != profile.deviceId ||
      current.selectedConversationId != id) return null
    mutableState.update { it.copy(connectionWait = ConnectionWaitUiState(profile.gatewayId, id, result.snapshot)) }
    return result.authorizationUrl
  }

  fun loadAgents() = loadAgents(mutableState.value.selectedConversationId)

  private fun loadAgents(id: String?) {
    if (mutableState.value.selectedConversationId != id) return
    val profile = mutableState.value.profile ?: return
    fun isCurrent(): Boolean {
      val state = mutableState.value
      return state.selectedConversationId == id && state.profile?.gatewayId == profile.gatewayId &&
        state.profile.deviceId == profile.deviceId
    }
    agentJob?.cancel()
    mutableState.update { it.copy(agentsLoading = true, agentError = false, agentAvatars = emptyMap()) }
    agentJob = viewModelScope.launch {
      try {
        val catalog = runInterruptible(Dispatchers.IO) { conversations.agents() }
        if (!isCurrent()) return@launch
        mutableState.update { it.copy(
          agents = catalog.agents, defaultAgentId = catalog.defaultId, agentsLoading = false,
          selectedAgentId = if (id == null) it.selectedAgentId else it.selectedAgentId.ifBlank { catalog.defaultId }) }
        val ordered = catalog.agents.sortedBy { it.id != mutableState.value.selectedAgentId }
        for (agent in ordered) {
          if (!isCurrent()) break
          if (runtimeAvatar(agent.avatar) != null || (agent.avatar.isBlank() && starterMotionAtlas(agent.id) != null)) continue
          val bitmap = try {
            runInterruptible(Dispatchers.IO) {
              conversations.agentAvatar(agent)?.let { bytes -> android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size) }
            }
          } catch (error: CancellationException) { throw error } catch (_: Exception) { null }
          if (bitmap != null && isCurrent())
            mutableState.update { it.copy(agentAvatars = it.agentAvatars + (agent.id to bitmap)) }
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        if (isCurrent()) mutableState.update {
          it.copy(agentsLoading = false, agentError = true)
        }
      }
    }
  }

  fun loadModels() {
    val id = mutableState.value.selectedConversationId ?: return
    loadModels(id)
  }

  fun loadInteractionPolicy() {
    val id = mutableState.value.selectedConversationId ?: return
    loadInteractionPolicy(id)
  }

  private fun loadInteractionPolicy(id: String) {
    if (mutableState.value.selectedConversationId != id) return
    interactionPolicyJob?.cancel()
    interactionPolicyJob = viewModelScope.launch {
      try {
        val policy = runInterruptible(Dispatchers.IO) { conversations.interactionPolicy(id) }
        if (mutableState.value.selectedConversationId == id) {
          mutableState.update {
            it.copy(
              approvalTier = policy.approvalTier,
              interactionMode = policy.mode,
              approvalGrants = policy.grants,
              approvalError = null,
            )
          }
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        // Keep last known approval policy when Gateway is older or temporarily unreachable.
      }
    }
  }

  private fun loadModels(id: String) {
    if (mutableState.value.selectedConversationId != id) return
    modelJob?.cancel()
    loadInteractionPolicy(id)
    mutableState.update { it.copy(modelsLoading = true, modelError = false) }
    modelJob = viewModelScope.launch {
      try {
        val stateSnapshot = mutableState.value
        val agentId = stateSnapshot.conversationSummary(id)?.agentId?.takeIf(String::isNotBlank)
          ?: stateSnapshot.selectedAgentId.takeIf(String::isNotBlank)
        val selection = runInterruptible(Dispatchers.IO) { conversations.modelSelection(id, agentId) }
        if (mutableState.value.selectedConversationId == id) mutableState.update { it.copy(
          models = selection.models, selectedModelId = selection.selectedId,
          modelConfigVersion = selection.configVersion, thinkingLevel = selection.thinkingLevel,
          serviceTier = selection.serviceTier,
          modelsLoading = false) }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        if (mutableState.value.selectedConversationId == id) mutableState.update {
          it.copy(modelsLoading = false, modelError = true)
        }
      }
    }
  }

  fun selectModel(modelId: String) {
    val current = mutableState.value
    val id = current.selectedConversationId ?: return
    val model = current.models.firstOrNull { it.id == modelId } ?: return
    if (current.modelSaving || current.modelsLoading || current.sending || current.activeRunId != null ||
      current.pendingInput != null || modelId == current.selectedModelId) return
    mutableState.update { it.copy(modelSaving = true, modelError = false) }
    viewModelScope.launch {
      try {
        val effectiveAgentId = current.selectedAgentId.ifBlank { current.defaultAgentId }
        val result = runInterruptible(Dispatchers.IO) {
          conversations.setModel(id, model, current.modelConfigVersion, current.thinkingLevel, effectiveAgentId)
        }
        if (mutableState.value.selectedConversationId == id) mutableState.update { it.copy(
          selectedModelId = result.selectedId, modelConfigVersion = result.configVersion,
          thinkingLevel = result.thinkingLevel,
          modelSaving = false, modelError = false) }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        if (mutableState.value.selectedConversationId == id) {
          mutableState.update { it.copy(modelSaving = false, modelError = true) }
        }
      }
    }
  }

  fun selectThinking(level: String) {
    val current = mutableState.value
    val id = current.selectedConversationId ?: return
    val model = current.models.firstOrNull { it.id == current.selectedModelId } ?: return
    if (model.thinkingMode !in setOf("levels", "toggle") || level !in model.thinkingOptions ||
      current.modelSaving || current.modelsLoading || current.sending || current.activeRunId != null ||
      current.pendingInput != null || level == current.thinkingLevel) return
    mutableState.update { it.copy(modelSaving = true, modelError = false) }
    viewModelScope.launch {
      try {
        val effectiveAgentId = current.selectedAgentId.ifBlank { current.defaultAgentId }
        val result = runInterruptible(Dispatchers.IO) {
          conversations.setThinking(id, level, current.modelConfigVersion, effectiveAgentId)
        }
        if (mutableState.value.selectedConversationId == id) mutableState.update { it.copy(
          thinkingLevel = result.thinkingLevel, modelConfigVersion = result.configVersion,
          serviceTier = result.serviceTier,
          modelSaving = false, modelError = false) }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.selectedConversationId == id) mutableState.update {
          it.copy(modelSaving = false, modelError = true)
        }
      }
    }
  }

  fun selectServiceTier(tier: String) {
    val current = mutableState.value
    val id = current.selectedConversationId ?: return
    if (current.modelSaving || current.modelsLoading || current.sending || current.activeRunId != null ||
      current.pendingInput != null || tier == current.serviceTier) return
    val previous = current.serviceTier
    mutableState.update { it.copy(serviceTier = tier, modelSaving = true, modelError = false) }
    viewModelScope.launch {
      try {
        val result = runInterruptible(Dispatchers.IO) {
          conversations.setServiceTier(id, tier)
        }
        if (mutableState.value.selectedConversationId == id) mutableState.update { it.copy(
          serviceTier = result.serviceTier, modelConfigVersion = result.configVersion,
          modelSaving = false, modelError = false) }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.selectedConversationId == id) mutableState.update {
          it.copy(serviceTier = previous, modelSaving = false, modelError = true)
        }
      }
    }
  }

  fun selectApprovalTier(tier: String) {
    val current = mutableState.value
    val id = current.selectedConversationId ?: return
    if (current.approvalSaving || current.sending || current.activeRunId != null || tier == current.approvalTier) return
    val previous = current.approvalTier
    mutableState.update { it.copy(approvalTier = tier, approvalSaving = true, approvalError = null) }
    viewModelScope.launch {
      try {
        val updated = runInterruptible(Dispatchers.IO) {
          conversations.updateInteractionPolicy(id, approvalTier = tier)
        }
        if (mutableState.value.selectedConversationId == id) {
          mutableState.update {
            it.copy(
              approvalTier = updated.approvalTier,
              interactionMode = updated.mode,
              approvalGrants = updated.grants,
              approvalSaving = false,
              approvalError = null,
            )
          }
        }
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        if (mutableState.value.selectedConversationId == id) {
          mutableState.update {
            it.copy(
              approvalTier = previous,
              approvalSaving = false,
              approvalError = error.message ?: "UPDATE_FAILED",
            )
          }
        }
      }
    }
  }

  fun setPlanMode(enabled: Boolean) {
    val current = mutableState.value
    val id = current.selectedConversationId ?: return
    val nextMode = if (enabled) "plan" else "default"
    if (current.approvalSaving || current.sending || current.activeRunId != null || nextMode == current.interactionMode) return
    val previous = current.interactionMode
    mutableState.update { it.copy(interactionMode = nextMode, approvalSaving = true, approvalError = null) }
    viewModelScope.launch {
      try {
        val updated = runInterruptible(Dispatchers.IO) {
          conversations.updateInteractionPolicy(id, mode = nextMode)
        }
        if (mutableState.value.selectedConversationId == id) {
          mutableState.update {
            it.copy(
              approvalTier = updated.approvalTier,
              interactionMode = updated.mode,
              approvalGrants = updated.grants,
              approvalSaving = false,
              approvalError = null,
            )
          }
        }
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        if (mutableState.value.selectedConversationId == id) {
          mutableState.update {
            it.copy(
              interactionMode = previous,
              approvalSaving = false,
              approvalError = error.message ?: "UPDATE_FAILED",
            )
          }
        }
      }
    }
  }

  fun revokeApprovalGrant(grantId: String) {
    val current = mutableState.value
    val id = current.selectedConversationId ?: return
    if (current.approvalSaving) return
    mutableState.update { it.copy(approvalSaving = true, approvalError = null) }
    viewModelScope.launch {
      try {
        val remaining = runInterruptible(Dispatchers.IO) {
          conversations.revokeApprovalGrant(id, grantId)
        }
        if (mutableState.value.selectedConversationId == id) {
          mutableState.update {
            it.copy(
              approvalGrants = remaining,
              approvalSaving = false,
              approvalError = null,
            )
          }
        }
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        if (mutableState.value.selectedConversationId == id) {
          mutableState.update {
            it.copy(
              approvalSaving = false,
              approvalError = error.message ?: "REVOKE_FAILED",
            )
          }
        }
      }
    }
  }

  private fun refreshSelectedHistory(id: String) {
    val current = mutableState.value
    if (current.selectedConversationId != id || current.historyLoading || current.draftModelLoading) return
    historyJob?.cancel()
    olderHistoryJob?.cancel()
    val revision = ++historyRevision
    mutableState.update { it.copy(historyLoadingOlder = false, chatSyncError = false) }
    historyJob = viewModelScope.launch {
      try {
        val history = runInterruptible(Dispatchers.IO) {
          val isLocalDraft = runCatching { conversations.draft(id) != null }.getOrDefault(false)
          if (isLocalDraft) null else conversations.history(id)
        }
        if (revision == historyRevision && history != null) wakeRealtimeIfAuthBlocked()
        if (revision == historyRevision) flushStream()
        if (revision == historyRevision) mutableState.update { state ->
          val overlap = history?.messages?.firstNotNullOfOrNull { latest ->
            state.messages.indexOfFirst { it.id == latest.id }.takeIf { it >= 0 }
          }
          val retainOlder = history != null && history.transcriptId != null &&
            history.transcriptId == state.historyTranscriptId && overlap != null
          val rawMessages = when {
              history == null -> state.messages
              retainOlder -> {
                val incomingIds = history.messages.mapTo(hashSetOf()) { it.id }
                val incomingSourceIds = history.messages.flatMapTo(hashSetOf()) { it.sourceIds }
                state.messages.take(overlap).filter { old ->
                  old.id !in incomingIds && old.sourceIds.none { it in incomingSourceIds }
                } + history.messages
              }
              else -> history.messages
            }
          val previousSurfaces = (state.messages + state.liveMessages).flatMap { it.a2uiSurfaces }.associateBy { it.id }
          val previousPreviews = (state.messages + state.liveMessages).flatMap { it.chatPreviews }.associateBy { it.id }
          val previousMcpApps = (state.messages + state.liveMessages).flatMap { it.mcpAppSurfaces }.associateBy { it.surfaceId }
          val usedRenderIds = HashSet<String>(rawMessages.size)
          val nextMessages = ensureUniqueRenderIds(rawMessages.map { original ->
            val surfaces = original.a2uiSurfaces.map { surface -> surface.merge(previousSurfaces[surface.id] ?: surface) }
            val previews = original.chatPreviews.map { preview -> previousPreviews[preview.id]?.merge(preview) ?: preview }
            val mcpApps = original.mcpAppSurfaces.map { app -> app.merge(previousMcpApps[app.surfaceId] ?: app) }
            val message = if (surfaces == original.a2uiSurfaces && previews == original.chatPreviews && mcpApps == original.mcpAppSurfaces) {
              original
            } else {
              original.copy(a2uiSurfaces = surfaces, chatPreviews = previews, mcpAppSurfaces = mcpApps)
            }
            val retained = state.messages.firstOrNull { old -> old.sourceIds.any { it in message.sourceIds } }
              ?: state.liveMessages.firstOrNull { matchesSavedHistoryReply(it, message) }
            val resolved = if (retained == null || !usedRenderIds.add(retained.renderId)) {
              usedRenderIds.add(message.renderId)
              message
            } else {
              message.copy(renderId = retained.renderId).let { if (it == retained) retained else it }
            }
            resolved
          })
          val latestUser = nextMessages.lastOrNull { it.role == "user" }
          val optimisticConfirmed = state.optimisticText.isNotBlank() && latestUser != null &&
            (latestUser.renderId == state.chatSendMessageId || latestUser.renderId == latestUser.id &&
              latestUser.id != state.optimisticPreviousUserId && latestUser.text == state.optimisticText)
          val confirmedIds = if (optimisticConfirmed && !state.chatSendMessageId.isNullOrBlank()) {
            setOf(state.chatSendMessageId)
          } else emptySet()
          val retainedLive = retainUnsavedLiveMessages(state.liveMessages, nextMessages, state.activeRunId, confirmedIds)
          val updated = state.copy(messages = nextMessages, pendingInput = null,
            handoffFrom = history?.handoffFrom ?: state.handoffFrom,
            handoffs = history?.handoffs ?: state.handoffs,
            runProgress = state.runProgress.restore(nextMessages),
            liveMessages = retainedLive,
            optimisticText = if (optimisticConfirmed) "" else state.optimisticText,
            optimisticPreviousUserId = if (optimisticConfirmed) null else state.optimisticPreviousUserId,
            historyTranscriptId = history?.transcriptId ?: state.historyTranscriptId,
            historyLastSeq = if (history == null) state.historyLastSeq else history.lastSeq,
            historyBefore = when {
              history == null || retainOlder -> state.historyBefore
              else -> history.nextBeforeCursor?.takeIf { _ -> history.transcriptId != null }
            }, historyLoadingOlder = false, historyOlderError = false,
            historyLoading = false, chatError = false, chatSyncError = false)
          updated.copy(subscriptionSyncState = computeSubscriptionSyncState(updated))
        }
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        android.util.Log.w("GatewayViewModel", "Failed to refresh conversation history (${error.javaClass.simpleName}: ${error.message})")
        if (revision == historyRevision) mutableState.update { state ->
          val networkError = error.isChatConnectionError()
          val updated = state.copy(historyLoading = false, chatError = !networkError, chatSyncError = networkError)
          updated.copy(subscriptionSyncState = computeSubscriptionSyncState(updated))
        }
      }
    }
  }

  private suspend fun fetchActiveRunAfterInterruption(id: String): String? {
    var retryMs = 2_000L
    while (true) {
      try {
        return runInterruptible(Dispatchers.IO) { conversations.activeRun(id) }
      } catch (error: Exception) {
        if (!error.isChatConnectionError()) throw error
        val current = mutableState.value
        if (current.selectedConversationId != id || !realtimeEnabled ||
          current.realtimeStatus != "connected" || returnedFromBackground) throw error
        delay(retryMs)
        retryMs = (retryMs * 2).coerceAtMost(15_000L)
        if (mutableState.value.selectedConversationId != id || !realtimeEnabled ||
          mutableState.value.realtimeStatus != "connected" || returnedFromBackground) throw error
      }
    }
  }

  private fun refreshRunState(id: String) {
    if (mutableState.value.selectedConversationId != id) return
    runStateJob?.cancel()
    runStateJob = viewModelScope.launch {
      try {
        val previousRunId = mutableState.value.activeRunId
        val runId = fetchActiveRunAfterInterruption(id)
        wakeRealtimeIfAuthBlocked()
        if (mutableState.value.selectedConversationId == id && mutableState.value.activeRunId == previousRunId) {
          mutableState.update {
            it.copy(activeRunId = runId, stoppingRun = if (runId != null && runId == previousRunId) it.stoppingRun else false, stopError = false,
              runError = if (runId != it.activeRunId) false else it.runError,
              runProgress = if (runId != null) it.runProgress.forRun(runId).restore(it.messages) else it.runProgress,
              liveMessages = if (runId == null || runId == it.activeRunId) it.liveMessages else emptyList())
          }
          realtime.watchRun(runId)
          if (runId != previousRunId) {
            refreshSelectedHistory(id)
            refreshSecretRequests()
          } else {
            syncSecretRequestPolling()
          }
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        if (mutableState.value.selectedConversationId == id) mutableState.update { it.copy(stopError = true) }
      }
    }
  }

  fun observeNextTurnSuggestion(locale: String?) {
    suggestionLocale = locale
    refreshNextTurnSuggestion()
  }

  private fun refreshNextTurnSuggestion() {
    suggestionJob?.cancel()
    mutableState.update { it.copy(nextTurnSuggestion = null) }
    val locale = suggestionLocale ?: return
    val current = mutableState.value
    val profile = current.profile ?: return
    val id = current.selectedConversationId ?: return
    val transcriptId = current.historyTranscriptId ?: return
    if (!current.canSuggestNextTurn()) return
    suggestionJob = viewModelScope.launch {
      try {
        var attempt = 0
        while (true) {
          val (status, suggestion) = withContext(Dispatchers.IO) { conversations.nextTurnSuggestion(id, locale) }
          val latest = mutableState.value
          if (latest.profile?.gatewayId != profile.gatewayId || latest.profile.deviceId != profile.deviceId ||
            latest.selectedConversationId != id ||
            latest.historyTranscriptId != transcriptId || !latest.canSuggestNextTurn()) return@launch
          if (status == "ready" && suggestion != null && suggestion.conversationId == id &&
            suggestion.transcriptId == transcriptId && suggestion.locale == locale &&
            (latest.selectedAgentId.isEmpty() || latest.selectedAgentId == suggestion.agentId) &&
            suggestion.expiresAt > System.currentTimeMillis() && suggestion.prompt.isNotBlank()) {
            val previous = suggestionImpression
            val impression = previous?.takeIf {
              it.gatewayId == profile.gatewayId && it.deviceId == profile.deviceId && it.suggestion.id == suggestion.id
            } ?: SuggestionImpression(profile.gatewayId, profile.deviceId, suggestion)
            suggestionImpression = impression
            mutableState.update { it.copy(nextTurnSuggestion = suggestion) }
            if (impression !== previous) reportSuggestion(impression, "shown")
            delay((suggestion.expiresAt - System.currentTimeMillis()).coerceAtLeast(0))
            mutableState.update { it.copy(nextTurnSuggestion = null) }
            return@launch
          }
          if (status != "pending") return@launch
          delay(suggestionPollDelay(attempt++) ?: return@launch)
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        // The ordinary placeholder is available on older or disconnected Gateways.
      }
    }
  }

  fun sendNextTurnSuggestion(id: String): Boolean {
    val current = mutableState.value
    val conversationId = current.selectedConversationId ?: return false
    if (current.draftText.isNotEmpty() || current.draftRefs.isNotEmpty() || current.draftAttachments.isNotEmpty() ||
      current.pendingInput != null || !current.canSuggestNextTurn() || current.sending ||
      current.attachmentLoading || current.isConversationDeleting(conversationId) ||
      current.taskScopeLoading || !current.draftModelReady || current.realtimeStatus != "connected") return false
    val prompt = acceptNextTurnSuggestion(id) ?: return false
    return sendContent(conversationId, prompt, refsOverride = emptyList(), attachmentsOverride = emptyList(), preserveDraft = false)
  }

  fun acceptNextTurnSuggestion(id: String): String? {
    val impression = suggestionImpression ?: return null
    val current = mutableState.value
    val suggestion = current.nextTurnSuggestion ?: return null
    if (!current.canSuggestNextTurn() || id != suggestion.id || impression.suggestion.id != id ||
      current.profile?.gatewayId != impression.gatewayId || current.profile.deviceId != impression.deviceId ||
      current.selectedConversationId != suggestion.conversationId ||
      current.historyTranscriptId != suggestion.transcriptId || suggestion.expiresAt <= System.currentTimeMillis()) return null
    acceptedSuggestion = impression.copy(acceptance = reportSuggestion(impression, "accepted"))
    mutableState.update { it.copy(nextTurnSuggestion = null) }
    return suggestion.prompt
  }

  private fun reportSuggestion(impression: SuggestionImpression, event: String, edited: Boolean? = null): Job =
    viewModelScope.launch(Dispatchers.IO) {
      try {
        impression.acceptance?.join()
        val profile = session.currentProfile()
        if (profile?.gatewayId == impression.gatewayId && profile.deviceId == impression.deviceId) {
          conversations.nextTurnSuggestionFeedback(impression.suggestion, impression.impressionId, event, edited)
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        // Feedback is optional.
      }
    }

  fun changeDraft(text: String) {
    val current = mutableState.value
    val id = current.selectedConversationId ?: return
    val gatewayId = current.profile?.gatewayId ?: return
    if (current.isConversationDeleting(id) || current.historyLoading) return
    if (text.length > 32_000) return
    if (text.isEmpty()) acceptedSuggestion = null
    mutableState.update { it.copy(draftText = text) }
    draftWriteJob?.cancel()
    draftWriteJob = viewModelScope.launch {
      try {
        delay(150)
        draftWriteLock.withLock {
          withContext(Dispatchers.IO) {
            synchronized(session) {
              if (session.currentProfile()?.gatewayId == gatewayId) conversations.saveComposerDraft(id, text)
            }
          }
        }
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        Log.w("XopcAndroid", "Draft save failed: ${error.javaClass.simpleName}:${error.message}")
        mutableState.update { if (it.selectedConversationId == id) it.copy(chatError = true) else it }
      }
    }
  }

  fun reuseMessage(messageId: String): Boolean {
    val current = mutableState.value
    val message = current.messages.firstOrNull { it.id == messageId && it.role == "user" } ?: return false
    if (message.text.isBlank() || message.text.length > 32_000 || message.hasNonTextContent ||
      current.selectedConversationId == null ||
      current.sending || current.pendingInput != null || current.attachmentLoading ||
      current.draftAttachments.isNotEmpty() || current.draftRefs.isNotEmpty() ||
      current.isConversationDeleting(current.selectedConversationId)) return false
    changeDraft(message.text)
    return true
  }

  fun regenerateMessage(messageId: String): Boolean {
    val current = mutableState.value
    val assistantIndex = current.messages.indexOfFirst { it.id == messageId && it.role == "assistant" }
    if (assistantIndex <= 0 || current.activeRunId != null || current.sending ||
      current.pendingInput != null || current.realtimeStatus != "connected") return false
    val source = current.messages.subList(0, assistantIndex).lastOrNull { it.role == "user" } ?: return false
    if (source.text.isBlank() || source.hasNonTextContent || source.text.length > 32_000) return false
    val id = current.selectedConversationId ?: return false
    return sendContent(id, source.text, refsOverride = emptyList(), attachmentsOverride = emptyList(),
      preserveDraft = true)
  }

  fun addDraftAttachments(gatewayId: String, conversationId: String, uris: List<Uri>) =
    importDraftAttachments(gatewayId, conversationId, uris)

  suspend fun previewDraftImage(conversationId: String, item: ChatAttachment): Bitmap? {
    if (mutableState.value.selectedConversationId != conversationId ||
      mutableState.value.profile == null) return null
    return withContext(Dispatchers.IO) {
      if (item.workspaceRelativePath == null || item.workspaceFileId == null ||
        !item.mimeType.startsWith("image/")) conversations.composerImagePreview(conversationId, item)
      else runCatching {
        val bytes = fileRepository.content(item.workspaceFileId)
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) null else {
          var sample = 1
          while (bounds.outWidth / sample > 1024 || bounds.outHeight / sample > 1024) sample *= 2
          BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply {
            inSampleSize = sample
            inPreferredConfig = Bitmap.Config.RGB_565
          })
        }
      }.getOrNull()
    }
  }

  suspend fun previewDraftFile(conversationId: String, item: ChatAttachment): ByteArray? {
    if (mutableState.value.selectedConversationId != conversationId ||
      mutableState.value.profile == null || item.type != "document") return null
    return withContext(Dispatchers.IO) {
      if (item.workspaceFileId != null) runCatching {
        fileRepository.content(item.workspaceFileId).takeIf { it.size == item.size && it.size <= ai.xopc.mobile.gateway.ChatAttachmentStore.MAX_BYTES }
      }.getOrNull()
      else conversations.composerFilePreview(conversationId, item)
    }
  }

  suspend fun speechChunk(text: String, language: String): ByteArray =
    withContext(Dispatchers.IO) { session.requestSpeech(text, language) }

  suspend fun transcribeAudio(bytes: ByteArray, language: String): String =
    withContext(Dispatchers.IO) { session.transcribeAudio(bytes, language) }

  suspend fun sendVoiceRecording(bytes: ByteArray, durationSeconds: Int) {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: throw IllegalStateException("NOT_PAIRED")
    val conversationId = current.selectedConversationId ?: throw IllegalStateException("NO_CONVERSATION")
    require(!current.sending && current.pendingInput == null && !current.attachmentLoading) {
      "COMPOSER_BUSY"
    }
    val attachment = runInterruptible(Dispatchers.IO) {
      conversations.addComposerVoice(gatewayId, conversationId, bytes, durationSeconds)
    }
    if (!sendContent(conversationId, "", refsOverride = emptyList(),
        attachmentsOverride = listOf(attachment), preserveDraft = true)) {
      throw IllegalStateException("COMPOSER_BUSY")
    }
  }

  fun addCapturedDraftAttachment(gatewayId: String, conversationId: String, uri: Uri) =
    importDraftAttachments(gatewayId, conversationId, listOf(uri), capturedUri = uri)

  private fun importDraftAttachments(
    gatewayId: String,
    conversationId: String,
    uris: List<Uri>,
    capturedUri: Uri? = null,
  ) {
    val current = mutableState.value
    val scope = gatewayId to conversationId
    if (current.profile?.gatewayId != gatewayId || current.selectedConversationId != conversationId ||
      uris.isEmpty() || current.attachmentLoading || current.sending || current.pendingInput != null ||
      !importingDraftAttachments.add(scope)) {
      if (capturedUri != null) CameraCaptureStore.discard(getApplication(), capturedUri)
      return
    }
    mutableState.update { it.copy(attachmentLoading = true, attachmentError = false) }
    viewModelScope.launch {
      val available = (ai.xopc.mobile.gateway.ChatAttachmentStore.MAX_ATTACHMENTS - current.draftAttachments.size)
        .coerceAtLeast(0)
      var failed = uris.size > available
      var items: List<ChatAttachment>? = null
      try {
        for (uri in uris.take(available)) {
          try {
            runInterruptible(Dispatchers.IO) {
              conversations.addComposerAttachment(gatewayId, conversationId, uri)
            }
          } catch (error: CancellationException) {
            throw error
          } catch (error: Exception) {
            failed = true
            Log.w("XopcAndroid", "Attachment import failed: ${error.javaClass.simpleName}")
          }
        }
        if (mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.selectedConversationId == conversationId) {
          items = runInterruptible(Dispatchers.IO) { conversations.composerAttachments(conversationId) }
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        failed = true
      } finally {
        importingDraftAttachments.remove(scope)
        mutableState.update {
          if (it.profile?.gatewayId == gatewayId && it.selectedConversationId == conversationId) {
            it.copy(draftAttachments = items ?: it.draftAttachments, attachmentLoading = false, attachmentError = failed)
          } else it
        }
        if (capturedUri != null) CameraCaptureStore.discard(getApplication(), capturedUri)
      }
    }
  }

  fun removeDraftAttachment(attachmentId: String) {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    val conversationId = current.selectedConversationId ?: return
    if (current.sending || current.pendingInput != null || current.attachmentLoading ||
      current.draftAttachments.none { it.id == attachmentId }) return
    mutableState.update { it.copy(attachmentLoading = true, attachmentError = false) }
    viewModelScope.launch {
      try {
        runInterruptible(Dispatchers.IO) {
          conversations.removeComposerAttachment(gatewayId, conversationId, attachmentId)
        }
        if (mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.selectedConversationId == conversationId) mutableState.update {
          it.copy(draftAttachments = it.draftAttachments.filterNot { item -> item.id == attachmentId },
            attachmentLoading = false)
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.selectedConversationId == conversationId) mutableState.update {
          it.copy(attachmentLoading = false, attachmentError = true)
        }
      }
    }
  }

  fun loadReferences(kind: String, query: String) {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    val conversationId = current.selectedConversationId ?: return
    if (kind !in setOf("note", "task") || query.length > 4096) return
    referenceJob?.cancel()
    val revision = ++referenceRevision
    val search = query.trim()
    mutableState.update { it.copy(referencePicker = ReferencePickerUiState(
      gatewayId = gatewayId, conversationId = conversationId, kind = kind, query = search,
      loading = true)) }
    referenceJob = viewModelScope.launch {
      try {
        val items = runInterruptible(Dispatchers.IO) {
          if (kind == "note") noteRepository.list(search, limit = 50).items
            .filter { it.status != "trashed" }
            .map { ReferencePickerItem("note", it.id,
              it.title.ifBlank { it.snippet }.take(300), it.snippet.take(300),
              it.updatedAt.toString()) }
          else progressRepository.tasks(search = search).items.map {
            ReferencePickerItem("task", it.id, it.title.take(300), it.body.take(300),
              it.version.takeIf { version -> version > 0 }?.toString().orEmpty())
          }
        }
        if (revision == referenceRevision && mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.selectedConversationId == conversationId) mutableState.update {
          it.copy(referencePicker = it.referencePicker.copy(items = items, loading = false))
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (revision == referenceRevision && mutableState.value.profile?.gatewayId == gatewayId &&
          mutableState.value.selectedConversationId == conversationId) mutableState.update {
          it.copy(referencePicker = it.referencePicker.copy(loading = false, error = true))
        }
      }
    }
  }

  fun addDraftRef(item: ReferencePickerItem): Boolean {
    val current = mutableState.value
    val id = current.selectedConversationId ?: return false
    if (current.sending || current.pendingInput != null || current.draftRefs.size >= 5 ||
      current.referencePicker.gatewayId != current.profile?.gatewayId ||
      current.referencePicker.conversationId != id || current.referencePicker.kind != item.kind ||
      current.referencePicker.items.none { it == item } ||
      current.draftRefs.any { it.kind == item.kind && it.sourceId == item.id }) return false
    val refs = current.draftRefs + ConversationContextRef(item.kind, item.id, item.version, item.title)
    if (runCatching { ConversationRepository.contextRefsJson(refs) }.isFailure) return false
    persistDraftRefs(id, refs, current.draftRefs)
    return true
  }

  fun removeDraftRef(kind: String, sourceId: String) {
    val current = mutableState.value
    val id = current.selectedConversationId ?: return
    if (current.sending || current.pendingInput != null) return
    val refs = current.draftRefs.filterNot { it.kind == kind && it.sourceId == sourceId }
    if (refs == current.draftRefs) return
    persistDraftRefs(id, refs, current.draftRefs)
  }

  private fun persistDraftRefs(id: String, refs: List<ConversationContextRef>,
    previous: List<ConversationContextRef>) {
    mutableState.update { it.copy(draftRefs = refs) }
    refWriteJob?.cancel()
    refWriteJob = viewModelScope.launch {
      try {
        runInterruptible(Dispatchers.IO) { conversations.saveComposerRefs(id, refs) }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) { if (mutableState.value.selectedConversationId == id)
        mutableState.update { it.copy(chatError = true, draftRefs = previous) } }
    }
  }

  suspend fun searchExternalConversations(query: String): List<ConversationSummary> =
    runInterruptible(Dispatchers.IO) { conversations.list(query, limit = 30).items.filter { it.status != "archived" } }

  suspend fun appendExternalFiles(batch: ai.xopc.mobile.gateway.ExternalFileBatch, target: String?) {
    val profile = mutableState.value.profile ?: error("NOT_PAIRED")
    val intake = ai.xopc.mobile.gateway.ExternalFileIntake.get(getApplication())
    draftWriteJob?.join()
    val id = runInterruptible(Dispatchers.IO) {
      check(session.currentProfile()?.gatewayId == profile.gatewayId && session.currentProfile()?.deviceId == profile.deviceId) { "GATEWAY_CHANGED" }
      val targetId = batch.targetConversation ?: target ?: conversations.createDraft(mutableState.value.defaultAgentId.ifBlank { "main" }).conversationId
      if (conversations.draft(targetId) == null) {
        val metadata = JSONObject(session.request("/api/sessions/$targetId")).optJSONObject("session")
        require(metadata != null && metadata.optString("status") != "archived") { "INTAKE_TARGET_UNAVAILABLE" }
      }
      intake.bind(batch, profile.gatewayId, profile.deviceId, targetId)
      check(session.currentProfile()?.gatewayId == profile.gatewayId && session.currentProfile()?.deviceId == profile.deviceId) { "GATEWAY_CHANGED" }
      intake.commit(batch, profile.gatewayId, targetId)
      intake.dismiss(batch.id)
      targetId
    }
    if (mutableState.value.profile?.gatewayId != profile.gatewayId || mutableState.value.profile?.deviceId != profile.deviceId) return
    if (mutableState.value.selectedConversationId == id) {
      val files = runInterruptible(Dispatchers.IO) { conversations.composerAttachments(id) }
      mutableState.update { it.copy(draftAttachments = files, chatNavigationId = id) }
    } else {
      selectConversation(id)
      mutableState.update { it.copy(chatNavigationId = id) }
    }
  }

  suspend fun loadCapabilityPanel(category: String, id: String, locale: String, command: JSONObject?): JSONObject {
    val response = runInterruptible(Dispatchers.IO) {
      ai.xopc.mobile.gateway.CapabilityRepository(session).panel(category, id, locale, command)
    }
    if (category == "agents" && command != null && mutableState.value.me.agent?.agentId == id) {
      loadAssistant()
    }
    return response
  }

  internal suspend fun loadComposerPalette(locale: String): List<ComposerPaletteItem> {
    val gatewayId = mutableState.value.profile?.gatewayId ?: return emptyList()
    return session.composerPaletteAsync(gatewayId, locale)
  }

  suspend fun loadCapabilities(category: String, locale: String): ai.xopc.mobile.gateway.CapabilityPage {
    return runInterruptible(Dispatchers.IO) {
      ai.xopc.mobile.gateway.CapabilityRepository(session).load(category, locale)
    }
  }

  private fun refreshDesktopTarget(conversationId: String) {
    desktopTargetJob?.cancel()
    val profile = mutableState.value.profile ?: return
    desktopTargetJob = viewModelScope.launch {
      while (mutableState.value.selectedConversationId == conversationId && mutableState.value.profile == profile) {
        val target = try {
          runInterruptible(Dispatchers.IO) { session.loadDesktopChatTarget(conversationId) }
        } catch (error: CancellationException) {
          throw error
        } catch (_: Exception) {
          null
        }
        if (mutableState.value.selectedConversationId != conversationId || mutableState.value.profile != profile) return@launch
        mutableState.update { it.copy(desktopChatTarget = target) }
        if (target == null) return@launch
        delay(5_000)
      }
    }
  }

  internal fun reselectConnectedComputer() {
    val state = mutableState.value
    val id = state.selectedConversationId ?: return
    val endpoint = state.desktopChatTarget?.reselectEndpointId ?: return
    viewModelScope.launch {
      try {
        runInterruptible(Dispatchers.IO) {
          check(session.currentProfile() == state.profile)
          session.request("/api/endpoint-tools/targets/$id", "PUT", JSONObject().put("endpointId", endpoint).toString())
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        // The next status refresh retains the recovery action if the device is still available.
      }
      if (mutableState.value.selectedConversationId == id && mutableState.value.profile == state.profile) refreshDesktopTarget(id)
    }
  }

  internal suspend fun setDeviceCapabilityAccess(toolName: String, allowed: Boolean, deviceId: String) {
    if (allowed) ai.xopc.mobile.gateway.DeviceDataTools.prepareCapabilityPermission(toolName)
    runInterruptible(Dispatchers.IO) { session.setDeviceCapability(toolName, allowed, deviceId) }
  }

  internal suspend fun loadCapabilityDevices() = runInterruptible(Dispatchers.IO) { session.loadDeviceConnections() }

  internal suspend fun useConnectedComputer(endpointId: String) {
    val profile = checkNotNull(mutableState.value.profile)
    val id = runInterruptible(Dispatchers.IO) {
      val active = session.currentProfile()
      check(active?.gatewayId == profile.gatewayId && active.deviceId == profile.deviceId)
      val result = JSONObject(session.request("/api/endpoint-tools/device-connections/chat", "POST",
        JSONObject().put("endpointId", endpointId).toString()))
      result.getJSONObject("payload").getString("conversationId")
    }
    openCapabilityConversation(profile, id)
  }

  internal suspend fun useLocalConnectionFile(uri: Uri) {
    val state = mutableState.value
    val profile = checkNotNull(state.profile)
    val id = runInterruptible(Dispatchers.IO) {
      synchronized(session) {
        val active = session.currentProfile()
        check(active?.gatewayId == profile.gatewayId && active.deviceId == profile.deviceId)
        val draft = conversations.createDraft(state.defaultAgentId.ifBlank { "main" })
        try {
          conversations.addComposerAttachment(profile.gatewayId, draft.conversationId, uri)
          draft.conversationId
        } catch (error: Exception) {
          conversations.discardDraft(draft.conversationId)
          throw error
        }
      }
    }
    openCapabilityConversation(profile, id)
  }

  private fun openCapabilityConversation(profile: ai.xopc.mobile.gateway.GatewayProfile, conversationId: String) {
    val active = mutableState.value.profile
    if (active?.gatewayId != profile.gatewayId || active.deviceId != profile.deviceId) return
    selectConversation(conversationId)
    mutableState.update { it.copy(chatNavigationId = conversationId) }
  }

  fun createAgentConversation(agentId: String) {
    createConversationFor(agentId, false, resolveRememberedScope = true)
  }

  fun startCapabilityChat(prompt: String, agentSetupLanguage: String?) {
    createConversationFor(mutableState.value.defaultAgentId, false, prompt = prompt, agentSetupLanguage = agentSetupLanguage)
  }

  fun createConversation() {
    val current = mutableState.value
    val projectChatOriginId = current.projectChatOriginId
    createConversationFor(current.defaultAgentId, false,
      projectChatOriginId = projectChatOriginId, retainCurrentProject = projectChatOriginId != null,
      resolveRememberedScope = projectChatOriginId == null)
  }

  private data class ResolvedOrdinaryDraftArgs(
    val agentId: String,
    val projectId: String?,
    val executionMode: String?,
  )

  private fun currentDraftProjectId(source: ConnectionUiState, id: String): String? {
    source.context?.let { return it.project?.id }
    if (source.realtimeStatus == "connected") {
      runCatching { conversations.context(id) }.getOrNull()?.let { return it.project?.id }
    }
    return source.projectChatOriginId ?: source.conversationSummary(id)?.projectId ?: conversations.draft(id)?.projectId
  }

  private fun resolveOrdinaryDraftArgs(
    source: ConnectionUiState,
    explicitAgentId: String? = null,
    inheritCurrent: Boolean = false,
  ): ResolvedOrdinaryDraftArgs {
    if (inheritCurrent || (source.projectChatOriginId != null && explicitAgentId == null)) {
      val currentId = source.selectedConversationId
      val isOrdinaryCurrent = currentId != null &&
        currentId != source.me.agent?.conversationId &&
        source.taskConversationTaskId == null &&
        !source.automationConfigurationChat
      val currentProjectId = if (isOrdinaryCurrent) {
        currentDraftProjectId(source, currentId)
      } else null
      val currentAgentId = if (isOrdinaryCurrent) {
        source.selectedAgentId.ifBlank { source.conversationSummary(currentId)?.agentId.orEmpty() }.takeIf(String::isNotBlank)
      } else null
      val agentId = NewSessionPreferences.resolveAgentId(
        intentProject = NewSessionProjectIntent.InheritCurrent,
        explicitAgentId = explicitAgentId,
        currentAgentId = currentAgentId,
        selectedAgentId = conversations.newSessionPreferences().selectedAgentId,
        defaultAgentId = source.defaultAgentId,
      )
      return ResolvedOrdinaryDraftArgs(agentId, currentProjectId, null)
    }
    val prefs = conversations.newSessionPreferences()
    val validSelectedAgent = prefs.selectedAgentId?.takeIf { candidate ->
      source.agents.isEmpty() || source.agents.any { it.id.equals(candidate, ignoreCase = true) }
    }
    val rememberedProjectId = prefs.lastChatScope.projectIdOrNull
    if (rememberedProjectId != null) {
      val lookup = if (source.realtimeStatus == "connected") {
        conversations.lookupProjectForNewSession(rememberedProjectId)
      } else ConversationRepository.RememberedProjectLookup.TransientFailure
      return when (lookup) {
        is ConversationRepository.RememberedProjectLookup.Active -> {
          val project = lookup.project
          val agentId = NewSessionPreferences.resolveAgentId(
            intentProject = NewSessionProjectIntent.RememberLast,
            explicitAgentId = explicitAgentId,
            projectDefaultAgentId = project.defaultAgentId,
            selectedAgentId = validSelectedAgent,
            defaultAgentId = source.defaultAgentId,
          )
          ResolvedOrdinaryDraftArgs(
            agentId = agentId,
            projectId = project.id,
            executionMode = "local_checkout".takeIf { !project.workspaceRoot.isNullOrBlank() },
          )
        }
        ConversationRepository.RememberedProjectLookup.UnavailableOrArchived -> {
          conversations.rememberLastChatScope(null)
          val agentId = NewSessionPreferences.resolveAgentId(
            intentProject = NewSessionProjectIntent.None,
            explicitAgentId = explicitAgentId,
            selectedAgentId = validSelectedAgent,
            defaultAgentId = source.defaultAgentId,
          )
          ResolvedOrdinaryDraftArgs(agentId, null, null)
        }
        ConversationRepository.RememberedProjectLookup.TransientFailure -> {
          val agentId = NewSessionPreferences.resolveAgentId(
            intentProject = NewSessionProjectIntent.RememberLast,
            explicitAgentId = explicitAgentId,
            selectedAgentId = validSelectedAgent,
            defaultAgentId = source.defaultAgentId,
          )
          ResolvedOrdinaryDraftArgs(agentId, rememberedProjectId, null)
        }
      }
    }
    val agentId = NewSessionPreferences.resolveAgentId(
      intentProject = NewSessionProjectIntent.None,
      explicitAgentId = explicitAgentId,
      selectedAgentId = validSelectedAgent,
      defaultAgentId = source.defaultAgentId,
    )
    return ResolvedOrdinaryDraftArgs(agentId, null, null)
  }

  suspend fun createOrdinaryDraft(): String = createOrdinaryDraftInternal(inheritCurrent = false)

  suspend fun createInChatDraft(): String = createOrdinaryDraftInternal(inheritCurrent = true)

  private suspend fun createOrdinaryDraftInternal(inheritCurrent: Boolean): String {
    val source = mutableState.value
    val profile = checkNotNull(source.profile)
    check(!source.creatingConversation) { "DRAFT_CREATION_IN_PROGRESS" }
    mutableState.update { it.copy(creatingConversation = true) }
    try {
      draftWriteJob?.join()
      val draft = runInterruptible(Dispatchers.IO) {
        val active = session.currentProfile()
        check(active?.gatewayId == profile.gatewayId && active.deviceId == profile.deviceId) { "GATEWAY_CHANGED" }
        val resolved = resolveOrdinaryDraftArgs(source, inheritCurrent = inheritCurrent)
        val created = conversations.createDraft(resolved.agentId, resolved.projectId, resolved.executionMode,
          lookupProject = inheritCurrent && source.realtimeStatus == "connected")
        conversations.rememberSelectedAgent(created.agentId)
        conversations.rememberLastChatScope(created.projectId)
        created
      }
      val active = mutableState.value.profile
      check(active?.gatewayId == profile.gatewayId && active.deviceId == profile.deviceId) { "GATEWAY_CHANGED" }
      knownLocalDraftIds += draft.conversationId
      loadConversations()
      return draft.conversationId
    } finally {
      mutableState.update {
        if (it.profile?.gatewayId == profile.gatewayId && it.profile.deviceId == profile.deviceId) {
          it.copy(creatingConversation = false)
        } else it
      }
    }
  }

  suspend fun useLibraryFile(id: String, version: ai.xopc.mobile.gateway.LibraryVersion,
    origin: ai.xopc.mobile.gateway.LibraryOrigin?) {
    val state = mutableState.value
    val profile = checkNotNull(state.profile)
    require(version.sizeBytes in 1..ai.xopc.mobile.gateway.ChatAttachmentStore.MAX_BYTES.toLong())
    val bytes = spaceLibraryAccess.content(profile, id, version)
    val conversation = runInterruptible(Dispatchers.IO) {
      synchronized(session) {
        val current = session.currentProfile()
        check(current?.gatewayId == profile.gatewayId && current.deviceId == profile.deviceId) { "GATEWAY_CHANGED" }
        val draft = conversations.createDraft(state.defaultAgentId.ifBlank { "main" }, origin?.projectId?.takeIf { origin.available })
        try {
          conversations.addComposerFileBytes(profile.gatewayId, draft.conversationId, version.safeName, version.mimeType, bytes)
          draft.conversationId
        } catch (error: Exception) {
          conversations.discardDraft(draft.conversationId)
          throw error
        }
      }
    }
    val current = mutableState.value.profile
    if (current?.gatewayId != profile.gatewayId || current.deviceId != profile.deviceId) return
    selectConversation(conversation)
    mutableState.update { it.copy(chatNavigationId = conversation) }
  }

  suspend fun createProjectConversation(projectId: String): String {
    val current = mutableState.value
    val profile = checkNotNull(current.profile)
    val project = checkNotNull(current.progress.project?.takeIf { it.id == projectId })
    draftWriteJob?.join()
    val draft = runInterruptible(Dispatchers.IO) {
      val active = session.currentProfile()
      check(active?.gatewayId == profile.gatewayId && active.deviceId == profile.deviceId) { "GATEWAY_CHANGED" }
      val prefs = conversations.newSessionPreferences()
      val validSelected = prefs.selectedAgentId?.takeIf { candidate ->
        current.agents.isEmpty() || current.agents.any { it.id.equals(candidate, ignoreCase = true) }
      }
      val resolvedAgent = NewSessionPreferences.resolveAgentId(
        intentProject = NewSessionProjectIntent.Project(projectId),
        projectDefaultAgentId = project.defaultAgentId,
        selectedAgentId = validSelected,
        defaultAgentId = current.defaultAgentId,
      )
      val created = conversations.createDraft(resolvedAgent,
        projectId, "local_checkout".takeIf { !project.workspaceRoot.isNullOrBlank() }, lookupProject = false)
      conversations.rememberSelectedAgent(created.agentId)
      conversations.rememberLastChatScope(created.projectId)
      created
    }
    val active = mutableState.value.profile
    check(active?.gatewayId == profile.gatewayId && active.deviceId == profile.deviceId) { "GATEWAY_CHANGED" }
    loadConversations()
    return draft.conversationId
  }

  fun dismissComposerErrors(gatewayId: String?, conversationId: String?) {
    mutableState.update { it.clearComposerFeedback(gatewayId, conversationId) }
  }

  fun chatNavigationHandled(id: String) {
    mutableState.update { if (it.chatNavigationId == id) it.copy(chatNavigationId = null) else it }
  }

  fun discardLocalDraft(id: String) {
    val current = mutableState.value
    if (current.profile == null || current.discardingDraftId != null || current.creatingConversation ||
      current.sending || current.conversations.none { it.id == id && it.isLocalDraft }) return
    mutableState.update { it.copy(discardingDraftId = id, discardDraftError = false) }
    viewModelScope.launch {
      try {
        if (mutableState.value.selectedConversationId == id) {
          draftWriteJob?.cancelAndJoin()
          historyJob?.cancelAndJoin()
          historyRevision++
        }
        runInterruptible(Dispatchers.IO) {
          conversations.discardDraft(id)
          session.clearMainConversationId(id)
        }
        knownLocalDraftIds -= id
        if (mutableState.value.selectedConversationId == id) {
          cachedChatSnapshots.remove(id)
          runStateJob?.cancel()
          modelJob?.cancel()
          agentJob?.cancel()
          contextJob?.cancel()
          secretRequestJob?.cancel()
          secretRequestPollJob?.cancel()
          secretRequestRevision++
          contextRevision++
          realtime.watchRun(null)
          mutableState.update { it.copy(selectedConversationId = null, messages = emptyList(), draftText = "",
            historyLoading = false, draftModelLoading = false, draftModelReady = true,
            activeRunId = null, liveMessages = emptyList(), pendingInput = null,
            clarification = null, clarificationBusy = false, clarificationError = null,
            secretRequests = emptyList(), secretRequestBusy = false, secretRequestError = null,
            runProgress = AssistantRunProgress(),
            models = emptyList(), selectedModelId = "", agents = emptyList(), agentAvatars = emptyMap(), selectedAgentId = "",
            context = null, contextLoading = false, taskWelcome = null, projectWelcome = null,
            unavailableConversationId = id, unavailableConversationRevision = it.unavailableConversationRevision + 1) }
          openAssistant(remember = false)
        } else {
          cachedChatSnapshots.remove(id)
        }
        mutableState.update { it.copy(discardingDraftId = null) }
        loadConversations()
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        mutableState.update { it.copy(discardingDraftId = null, discardDraftError = true) }
        if (mutableState.value.selectedConversationId == id) selectConversation(id)
      }
    }
  }

  fun beginRename(id: String) {
    val current = mutableState.value
    val item = current.conversationSummary(id)?.takeUnless { it.isLocalDraft } ?: return
    if (current.renamingConversation) return
    mutableState.update { it.copy(renameDraftId = id, renameDraftText = item.title, renameError = false) }
  }

  fun changeRenameDraft(text: String) {
    if (text.length > 200 || mutableState.value.renamingConversation) return
    mutableState.update { it.copy(renameDraftText = text, renameError = false) }
  }

  fun cancelRename() {
    if (mutableState.value.renamingConversation) return
    mutableState.update { it.copy(renameDraftId = null, renameDraftText = "", renameError = false) }
  }

  fun saveRename() {
    val current = mutableState.value
    val id = current.renameDraftId ?: return
    val name = current.renameDraftText.trim()
    if (current.profile == null || current.renamingConversation || name.isEmpty()) return
    mutableState.update { it.copy(renamingConversation = true, renameError = false) }
    viewModelScope.launch {
      try {
        runInterruptible(Dispatchers.IO) { conversations.rename(id, name) }
        recentConversationsJob?.cancel()
        mutableState.update { it.copy(renamingConversation = false, renameDraftId = null,
          recentConversationsLoading = false, renameDraftText = "", recentConversations = it.recentConversations?.map { row ->
            if (row.id == id) row.copy(title = name) else row
          }, conversations = it.conversations.map { item ->
            if (item.id == id) item.copy(title = name) else item
          }) }
        persistRecentConversations()
        loadConversations()
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        mutableState.update { it.copy(renamingConversation = false, renameError = true) }
      }
    }
  }

  fun togglePin(id: String) {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    val item = current.conversationSummary(id)?.takeUnless { it.isLocalDraft } ?: return
    if (current.pinningConversationId != null || current.archivingConversationId != null ||
      current.renamingConversation) return
    val previousStatus = item.status
    val pinned = previousStatus != "pinned"
    val status = if (pinned) "pinned" else "active"
    val previousPinnedSessions = current.sidebarDisplay.pinnedSessions
    recentConversationsJob?.cancel()
    mutableState.update { state ->
      val display = state.sidebarDisplay
      val nextPinned = if (pinned) {
        if (display.pinnedSessions.any { row -> row.id == id }) display.pinnedSessions
        else listOf(item.copy(status = "pinned")) + display.pinnedSessions
      } else {
        display.pinnedSessions.filterNot { row -> row.id == id }
      }
      state.copy(
        pinningConversationId = id,
        pinActionError = false,
        archiveActionError = false,
        batchConversationFailedIds = emptyList(),
        recentConversationsLoading = false,
        recentConversations = state.recentConversations?.map { row ->
          if (row.id == id) row.copy(status = status) else row
        },
        conversations = state.conversations.map { row ->
          if (row.id == id) row.copy(status = status) else row
        },
        sidebarDisplay = display.copy(
          pinnedSessions = nextPinned,
          projectGroups = display.projectGroups.map { group ->
            group.copy(sessions = group.sessions.map { row -> if (row.id == id) row.copy(status = status) else row })
          },
          inboxSessions = display.inboxSessions.map { row -> if (row.id == id) row.copy(status = status) else row },
        ),
      )
    }
    viewModelScope.launch {
      try {
        runInterruptible(Dispatchers.IO) { conversations.setPinned(id, pinned) }
        if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
        mutableState.update { it.copy(pinningConversationId = null) }
        persistRecentConversations()
        loadConversations()
        val display = mutableState.value.sidebarDisplay
        if (display.groupBy == SidebarGroupBy.Projects && !display.archivedOnly) {
          loadSidebarProjects()
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) {
          mutableState.update { state ->
            val display = state.sidebarDisplay
            state.copy(
              pinningConversationId = null,
              pinActionError = true,
              recentConversations = state.recentConversations?.map { row ->
                if (row.id == id) row.copy(status = previousStatus) else row
              },
              conversations = state.conversations.map { row ->
                if (row.id == id) row.copy(status = previousStatus) else row
              },
              sidebarDisplay = display.copy(
                pinnedSessions = previousPinnedSessions,
                projectGroups = display.projectGroups.map { group ->
                  group.copy(sessions = group.sessions.map { row ->
                    if (row.id == id) row.copy(status = previousStatus) else row
                  })
                },
                inboxSessions = display.inboxSessions.map { row ->
                  if (row.id == id) row.copy(status = previousStatus) else row
                },
              ),
            )
          }
        }
      }
    }
  }

  fun toggleArchive(id: String) {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    val item = current.conversationSummary(id)?.takeUnless { it.isLocalDraft } ?: return
    if (current.archivingConversationId != null || current.pinningConversationId != null ||
      current.renamingConversation) return
    val previousStatus = item.status
    val archived = previousStatus != "archived"
    val previousRecentIndex = current.recentConversations?.indexOfFirst { it.id == id } ?: -1
    recentConversationsJob?.cancel()
    mutableState.update { it.copy(
      archivingConversationId = id,
      archiveActionError = false,
      pinActionError = false,
      batchConversationFailedIds = emptyList(),
      recentConversationsLoading = false,
      recentConversations = it.recentConversations?.filterNot { row -> archived && row.id == id },
      conversations = it.conversations.map { row ->
        if (row.id == id) row.copy(status = if (archived) "archived" else "active") else row
      },
    ) }
    viewModelScope.launch {
      try {
        runInterruptible(Dispatchers.IO) { conversations.setArchived(id, archived) }
        if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
        mutableState.update { state ->
          val display = state.sidebarDisplay
          val updatedDisplay = if (archived) {
            display.copy(
              pinnedSessions = display.pinnedSessions.filterNot { it.id == id },
              inboxSessions = display.inboxSessions.filterNot { it.id == id },
              projectGroups = display.projectGroups.map { group ->
                val remaining = group.sessions.filterNot { it.id == id }
                val removed = group.sessions.size - remaining.size
                group.copy(sessions = remaining, sessionTotal = maxOf(remaining.size, group.sessionTotal - removed))
              },
            )
          } else {
            display.copy(archivedConversations = display.archivedConversations.filterNot { it.id == id })
          }
          state.copy(archivingConversationId = null, sidebarDisplay = updatedDisplay)
        }
        persistRecentConversations()
        val recents = mutableState.value.recentConversations
        if (!archived) {
          loadRecentConversations()
        } else if (recents != null && recents.size < 20 && mutableState.value.recentConversationsNextOffset != null) {
          loadRecentConversations()
        }
        loadConversations()
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) {
          mutableState.update { state ->
            val restoredRecents = if (archived && state.recentConversations != null &&
              state.recentConversations.none { it.id == id }) {
              state.recentConversations.toMutableList().apply {
                val targetIndex = if (previousRecentIndex in 0..size) previousRecentIndex else size
                add(targetIndex, item)
              }
            } else state.recentConversations
            state.copy(
              archivingConversationId = null,
              archiveActionError = true,
              recentConversations = restoredRecents,
              conversations = state.conversations.map { row ->
                if (row.id == id) row.copy(status = previousStatus) else row
              },
            )
          }
        }
      }
    }
  }

  fun batchConversations(ids: List<String>, action: String) {
    if (action !in setOf("pin", "archive", "delete")) return
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    if (current.batchConversationBusy || current.pendingDeleteId != null || current.deleteCommitting ||
      current.pinningConversationId != null || current.archivingConversationId != null ||
      current.renamingConversation || current.sending) return
    val targets = ids.distinct().mapNotNull { id ->
      current.conversationSummary(id)?.takeUnless { it.isLocalDraft || current.isConversationDeleting(id) }
    }
    if (targets.isEmpty() || (action == "delete" && targets.any {
      it.id == current.selectedConversationId && (current.activeRunId != null || current.pendingInput != null)
    })) return
    val targetIds = targets.mapTo(HashSet()) { it.id }
    val originalRecentsById = current.recentConversations.orEmpty().withIndex()
      .filter { it.value.id in targetIds }
      .associate { it.value.id to (it.index to it.value) }
    val originalConversationsById = current.conversations.withIndex()
      .filter { it.value.id in targetIds }
      .associate { it.value.id to (it.index to it.value) }
    val removesRecents = action == "delete" || action == "archive"
    if (removesRecents) recentConversationsJob?.cancel()
    mutableState.update { state ->
      state.copy(
        batchConversationBusy = true,
        hiddenConversationIds = if (action == "delete") state.hiddenConversationIds + targetIds else state.hiddenConversationIds,
        batchConversationFailedIds = emptyList(),
        pinActionError = false,
        archiveActionError = false,
        recentConversationsLoading = state.recentConversationsLoading && !removesRecents,
        recentConversations = state.recentConversations?.filterNot { it.id in targetIds && action == "archive" }
          ?.map { row ->
            if (row.id !in targetIds) row else row.copy(status = when (action) {
              "pin" -> "pinned"
              "archive" -> if (row.status == "archived") "active" else "archived"
              else -> row.status
            })
          },
        conversations = state.conversations.map { row ->
            if (row.id !in targetIds) row else row.copy(status = when (action) {
              "pin" -> "pinned"
              "archive" -> if (row.status == "archived") "active" else "archived"
              else -> row.status
            })
          },
      )
    }
    viewModelScope.launch {
      val failed = mutableListOf<String>()
      val completed = mutableListOf<String>()
      try {
        for (item in targets) {
          if (mutableState.value.profile?.gatewayId != gatewayId) break
          try {
            runInterruptible(Dispatchers.IO) {
              when (action) {
                "pin" -> if (item.status != "pinned") conversations.setPinned(item.id, true)
                "archive" -> conversations.setArchived(item.id, item.status != "archived")
                else -> session.withActiveGateway(gatewayId) { conversations.delete(item.id) }
              }
            }
            completed += item.id
            if (action == "delete" && mutableState.value.profile?.gatewayId == gatewayId) {
              finishConversationDeletion(item.id, gatewayId)
            }
          } catch (error: CancellationException) { throw error }
          catch (_: Exception) { failed += item.id }
        }
        if (mutableState.value.profile?.gatewayId == gatewayId) {
          val failedSet = failed.toHashSet()
          mutableState.update { state ->
            val nextRecents = if (failedSet.isNotEmpty() && state.recentConversations != null) {
              val list = state.recentConversations.toMutableList()
              for (failedId in failed) {
                val original = originalRecentsById[failedId] ?: continue
                val existingIndex = list.indexOfFirst { it.id == failedId }
                if (existingIndex >= 0) list[existingIndex] = original.second
                else list.add(original.first.coerceIn(0, list.size), original.second)
              }
              list
            } else state.recentConversations
            val nextConversations = if (failedSet.isNotEmpty()) {
              val list = state.conversations.toMutableList()
              for (failedId in failed) {
                val original = originalConversationsById[failedId] ?: continue
                val existingIndex = list.indexOfFirst { it.id == failedId }
                if (existingIndex >= 0) list[existingIndex] = original.second
                else list.add(original.first.coerceIn(0, list.size), original.second)
              }
              list
            } else state.conversations
            state.copy(
              recentConversations = nextRecents,
              conversations = nextConversations,
              batchConversationBusy = false,
              batchConversationFailedIds = failed,
              hiddenConversationIds = state.hiddenConversationIds - failedSet,
              batchConversationRevision = state.batchConversationRevision + 1,
            )
          }
          if (removesRecents && completed.isNotEmpty()) {
            persistRecentConversations()
            val recents = mutableState.value.recentConversations
            if (failed.isEmpty() && recents != null && recents.size < 20 &&
              mutableState.value.recentConversationsNextOffset != null) {
              loadRecentConversations()
            }
          }
          // Keep failed rows from later pages visible until the user retries or changes the list.
          if (action != "delete" && failed.isEmpty() && completed.isNotEmpty()) loadConversations()
        }
      } catch (error: CancellationException) {
        if (mutableState.value.profile?.gatewayId == gatewayId) {
          mutableState.update { it.copy(batchConversationBusy = false,
            hiddenConversationIds = it.hiddenConversationIds - (targetIds - completed.toSet())) }
        }
        throw error
      }
    }
  }

  fun scheduleDelete(id: String) {
    val current = mutableState.value
    val gatewayId = current.profile?.gatewayId ?: return
    val item = current.conversations.firstOrNull { it.id == id && !it.isLocalDraft } ?: return
    if (current.isConversationDeleting(id) || current.pendingDeleteId != null || current.batchConversationBusy || current.pinningConversationId != null ||
      current.archivingConversationId != null || current.renamingConversation || current.sending ||
      (current.selectedConversationId == id &&
        (current.activeRunId != null || current.pendingInput != null))) return
    mutableState.update { it.copy(pendingDeleteId = item.id, deleteActionError = false) }
    deleteJob = viewModelScope.launch {
      try {
        delay(5_000)
        if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
        mutableState.update { it.copy(deleteCommitting = true) }
        runInterruptible(Dispatchers.IO) {
          session.withActiveGateway(gatewayId) { conversations.delete(id) }
        }
        if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
        finishConversationDeletion(id, gatewayId)
        mutableState.update { it.copy(pendingDeleteId = null, deleteCommitting = false) }
        persistRecentConversations()
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) {
          mutableState.update { it.copy(pendingDeleteId = null, deleteCommitting = false, deleteActionError = true) }
        }
      }
    }
  }

  private fun finishConversationDeletion(id: String, gatewayId: String) {
    val current = mutableState.value
    val wasSelected = current.selectedConversationId == id
    knownLocalDraftIds -= id
    cachedChatSnapshots.remove(id)
    // Offset pagination can overlap after a deletion. The next page deduplicates rows by ID.
    if (remoteConversationCursor == null && current.conversations.any { it.id == id }) {
      remoteConversationOffset = (remoteConversationOffset - 1).coerceAtLeast(0)
    }
    if (wasSelected) {
      historyJob?.cancel()
      olderHistoryJob?.cancel()
      runStateJob?.cancel()
      modelJob?.cancel()
      agentJob?.cancel()
      contextJob?.cancel()
      secretRequestJob?.cancel()
      secretRequestPollJob?.cancel()
      secretRequestRevision++
      chatScheduleJob?.cancel()
      chatScheduleRevision++
      historyRevision++
      contextRevision++
      realtime.watchRun(null)
    }
    mutableState.update { state ->
      val updated = state.copy(
        hiddenConversationIds = state.hiddenConversationIds + id,
        recentConversations = state.recentConversations?.filterNot { it.id == id },
        recentConversationsNextOffset = state.recentConversationsNextOffset?.let {
          if (state.recentConversationsNextCursor == null && state.recentConversations.orEmpty().any { row -> row.id == id }) {
            (it - 1).coerceAtLeast(0)
          } else it
        },
        conversations = state.conversations.filterNot { it.id == id },
        unavailableConversationId = id,
        unavailableConversationRevision = state.unavailableConversationRevision + 1,
      )
      if (!wasSelected) updated else updated.copy(selectedConversationId = null, messages = emptyList(),
        draftText = "", draftRefs = emptyList(), draftAttachments = emptyList(),
        historyLoading = false, activeRunId = null, liveMessages = emptyList(), clarification = null,
        clarificationBusy = false, clarificationError = null, secretRequests = emptyList(),
        secretRequestBusy = false, secretRequestError = null, runProgress = AssistantRunProgress(),
        pendingInput = null, models = emptyList(), selectedModelId = "", agents = emptyList(), agentAvatars = emptyMap(),
        selectedAgentId = "", context = null, contextLoading = false, taskWelcome = null, projectWelcome = null)
    }
    viewModelScope.launch(Dispatchers.IO) {
      try {
        session.withActiveGateway(gatewayId) { session.clearMainConversationId(id) }
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        Log.w("XopcAndroid", "Deleted conversation selection cleanup failed: ${error.javaClass.simpleName}")
      }
    }
  }

  fun undoDelete() {
    val current = mutableState.value
    if (current.pendingDeleteId == null || current.deleteCommitting) return
    deleteJob?.cancel()
    mutableState.update { it.copy(pendingDeleteId = null) }
  }

  fun switchAgent(agentId: String, discardCurrentDraft: Boolean) {
    val current = mutableState.value
    if (current.agents.none { it.id == agentId }) return
    createConversationFor(agentId, discardCurrentDraft, projectId = current.context?.project?.id,
      projectChatOriginId = current.projectChatOriginId, retainCurrentProject = current.projectChatOriginId != null)
  }

  fun switchAgentInProject(agentId: String, projectId: String, discardCurrentDraft: Boolean) {
    val current = mutableState.value
    if (current.agents.none { it.id == agentId }) return
    createConversationFor(agentId, discardCurrentDraft, projectId = projectId, executionMode = "local_checkout")
  }

  fun clearHandoffError() {
    mutableState.update { it.copy(handoffError = null) }
  }

  fun handoffAgent(targetAgentId: String) {
    val source = mutableState.value
    val profile = source.profile ?: return
    val sourceId = source.selectedConversationId ?: return
    if (source.creatingConversation || source.handoffSubmitting || source.sending || source.activeRunId != null) return
    if (source.agents.none { it.id == targetAgentId }) return
    val projectChatOriginId = source.projectChatOriginId
    mutableState.update { it.copy(handoffSubmitting = true, handoffError = null) }
    viewModelScope.launch {
      try {
        draftWriteJob?.join()
        val result = runInterruptible(Dispatchers.IO) {
          val active = session.currentProfile()
          check(active?.gatewayId == profile.gatewayId && active.deviceId == profile.deviceId) { "GATEWAY_CHANGED" }
          val handoff = conversations.handoffToAgent(sourceId, targetAgentId, confirmRestrictedContext = true)
          conversations.rememberSelectedAgent(targetAgentId)
          val unsentDraft = source.draftText.ifBlank { conversations.composerDraft(sourceId) }
          if (unsentDraft.isNotBlank()) {
            conversations.saveComposerDraft(handoff.conversationId, unsentDraft)
            conversations.saveComposerDraft(sourceId, "")
          }
          handoff
        }
        val active = mutableState.value.profile
        if (active?.gatewayId != profile.gatewayId || active.deviceId != profile.deviceId) return@launch
        mutableState.update { it.copy(handoffSubmitting = false, handoffError = null) }
        if (projectChatOriginId != null) {
          selectProjectConversation(result.conversationId, projectChatOriginId)
        } else {
          selectConversation(result.conversationId)
          mutableState.update { it.copy(chatNavigationId = result.conversationId) }
        }
        loadConversations()
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        mutableState.update {
          it.copy(
            handoffSubmitting = false,
            handoffError = error.message?.takeIf(String::isNotBlank) ?: "HANDOFF_FAILED",
          )
        }
      }
    }
  }

  private fun createConversationFor(agentId: String, discardCurrentDraft: Boolean,
    projectId: String? = null, executionMode: String? = null, prompt: String? = null, agentSetupLanguage: String? = null,
    projectChatOriginId: String? = null, retainCurrentProject: Boolean = false, resolveRememberedScope: Boolean = false) {
    val source = mutableState.value
    val profile = source.profile ?: return
    if (source.creatingConversation) return
    val previousId = source.selectedConversationId
    mutableState.update { it.copy(creatingConversation = true, chatError = false) }
    viewModelScope.launch {
      try {
        draftWriteJob?.join()
        val draft = runInterruptible(Dispatchers.IO) {
          val active = session.currentProfile()
          check(active?.gatewayId == profile.gatewayId && active.deviceId == profile.deviceId) { "GATEWAY_CHANGED" }
          val resolved = if (resolveRememberedScope && projectId == null && !retainCurrentProject) {
            resolveOrdinaryDraftArgs(source, explicitAgentId = agentId.takeIf(String::isNotBlank))
          } else {
            val draftProjectId = if (retainCurrentProject && previousId != null) {
              currentDraftProjectId(source, previousId)
            } else projectId
            ResolvedOrdinaryDraftArgs(agentId, draftProjectId, executionMode)
          }
          val created = conversations.createDraft(resolved.agentId, resolved.projectId, resolved.executionMode, agentSetupLanguage,
            lookupProject = !resolveRememberedScope && source.realtimeStatus == "connected")
          if (agentSetupLanguage == null && prompt == null) {
            conversations.rememberSelectedAgent(created.agentId)
            conversations.rememberLastChatScope(created.projectId)
          }
          if (prompt != null) conversations.saveComposerDraft(created.conversationId, prompt)
          if (discardCurrentDraft && previousId != null) conversations.saveComposerDraft(previousId, "")
          created
        }
        val active = mutableState.value.profile
        if (active?.gatewayId != profile.gatewayId || active.deviceId != profile.deviceId) return@launch
        val current = mutableState.value
        if (projectChatOriginId != null &&
          (current.projectChatOriginId != projectChatOriginId || current.selectedConversationId != previousId)) {
          mutableState.update { it.copy(creatingConversation = false) }
          return@launch
        }
        mutableState.update { current -> current.copy(creatingConversation = false,
          progress = if (draft.projectId != null && current.progress.projectId == draft.projectId)
            current.progress.copy(projectSessions = listOf(ProgressProjectSession(
              draft.conversationId, "", 0, isLocalDraft = true)) +
              current.progress.projectSessions.filterNot { it.id == draft.conversationId })
          else current.progress) }
        if (projectChatOriginId != null) selectProjectConversation(draft.conversationId, projectChatOriginId)
        else selectConversation(draft.conversationId)
        if (prompt != null) mutableState.update { it.copy(chatNavigationId = draft.conversationId) }
        loadConversations()
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        mutableState.update { it.copy(creatingConversation = false, chatError = true) }
      }
    }
  }

  private suspend fun drainOutbox() {
    val outbox = conversations.outbox ?: return
    var retryMs = 1_000L
    for (wake in outboxWake) {
      val profile = mutableState.value.profile ?: continue
      fun current(): Boolean = mutableState.value.profile?.let {
        it.gatewayId == profile.gatewayId && it.deviceId == profile.deviceId
      } == true
      try {
        val rows = withContext(Dispatchers.IO) { outbox.list(profile) }
        if (!current()) continue
        mutableState.update { it.copy(queuedInputs = rows) }
        val head = ChatOutbox.next(rows) ?: continue
        if (mutableState.value.realtimeStatus != "connected") continue
        val transcript = try {
          runInterruptible(Dispatchers.IO) {
            if (!head.attempted) outbox.markAttempted(profile, head.input.clientMessageId)
            conversations.sendQueued(profile, head, realtime.turnClaim())
          }
        } catch (error: CancellationException) {
          throw error
        } catch (error: Exception) {
          if (!current()) continue
          if (ChatOutbox.interrupted(error)) throw error
          withContext(Dispatchers.IO) { outbox.finish(profile, head.input.clientMessageId, failed = true) }
          outboxWake.trySend(Unit)
          continue
        }
        withContext(Dispatchers.IO) { outbox.finish(profile, head.input.clientMessageId, transcript = transcript) }
        if (current() && head.startsConversation) knownLocalDraftIds -= head.conversationId
        retryMs = 1_000L
        if (current() && mutableState.value.selectedConversationId == head.conversationId) {
          mutableState.update { state ->
            val msgId = head.input.clientMessageId
            val displayText = head.input.content.ifBlank {
              (head.input.attachments.map { it.name } + head.input.contextRefs.map { it.title }).joinToString("\n")
            }
            val alreadyShown = state.messages.any { it.id == msgId || it.renderId == msgId } ||
              state.liveMessages.any { it.id == msgId || it.renderId == msgId }
            val nextLive = if (alreadyShown || displayText.isBlank()) {
              state.liveMessages
            } else {
              val ts = maxOf(
                System.currentTimeMillis(),
                (state.messages + state.liveMessages).mapNotNull { it.timestampMs }.maxOrNull() ?: 0L,
              )
              state.liveMessages + ConversationMessage(
                id = msgId,
                role = "user",
                text = displayText,
                turnId = state.activeRunId,
                timestampMs = ts,
              )
            }
            state.copy(
              localChatDraft = if (head.startsConversation) false else state.localChatDraft,
              historyTranscriptId = if (head.startsConversation) transcript else state.historyTranscriptId,
              draftModelReady = if (head.startsConversation) true else state.draftModelReady,
              draftModelLoading = if (head.startsConversation) false else state.draftModelLoading,
              liveMessages = nextLive,
            )
          }
          refreshSelectedHistory(head.conversationId)
          refreshRunState(head.conversationId)
        }
        outboxWake.trySend(Unit)
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        // A new route or account can become available during backoff.
        withTimeoutOrNull(retryMs) { outboxWake.receive() }
        retryMs = (retryMs * 2).coerceAtMost(15_000L)
        outboxWake.trySend(Unit)
      }
    }
  }

  private suspend fun enqueueChat(profile: GatewayProfile, entry: QueuedChatInput) {
    val outbox = checkNotNull(conversations.outbox)
    val input = entry.input
    val id = entry.conversationId
    val rows = withContext(Dispatchers.IO) {
      check(session.currentProfile()?.gatewayId == profile.gatewayId && session.currentProfile()?.deviceId == profile.deviceId)
      conversations.clearPendingInput(profile, id, input.clientMessageId)
      outbox.enqueue(profile, entry)
      runCatching {
        if (conversations.composerDraft(id) == input.content) conversations.saveComposerDraft(id, "")
        if (conversations.composerRefs(id) == input.contextRefs) conversations.saveComposerRefs(id, emptyList())
      }
      outbox.list(profile)
    }
    mutableState.update { state ->
      if (state.profile?.gatewayId != profile.gatewayId || state.profile.deviceId != profile.deviceId) state
      else if (state.selectedConversationId != id) state.copy(queuedInputs = rows)
      else state.copy(
        queuedInputs = rows,
        sending = (inFlightSendsByConversation[id] ?: 0) > 1,
        optimisticText = "",
        pendingInput = null,
        liveMessages = state.liveMessages.filterNot { it.id == input.clientMessageId },
        draftText = if (state.draftText == input.content) "" else state.draftText,
        draftRefs = state.draftRefs - input.contextRefs.toSet(),
        draftAttachments = state.draftAttachments - input.attachments.toSet(),
      )
    }
    outboxWake.trySend(Unit)
  }

  fun sendMessage(conversationId: String) {
    val current = mutableState.value
    if (current.selectedConversationId != conversationId) return
    sendContent(conversationId, current.draftText)
  }

  fun retryQueuedInput(clientMessageId: String) {
    val current = mutableState.value
    val profile = current.profile ?: return
    val target = current.queuedInputs.firstOrNull {
      it.conversationId == current.selectedConversationId && it.input.clientMessageId == clientMessageId && it.failed
    } ?: return
    val outbox = conversations.outbox ?: return
    viewModelScope.launch {
      try {
        val rows = withContext(Dispatchers.IO) {
          check(session.currentProfile()?.gatewayId == profile.gatewayId && session.currentProfile()?.deviceId == profile.deviceId)
          outbox.retry(profile, clientMessageId)
          outbox.list(profile)
        }
        if (mutableState.value.profile?.gatewayId == profile.gatewayId && mutableState.value.profile?.deviceId == profile.deviceId) {
          mutableState.update { it.copy(queuedInputs = rows, sendError = false, sendErrorDetail = null) }
        }
        outboxWake.trySend(Unit)
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        mutableState.update { it.copy(sendError = true) }
      }
    }
  }

  fun retryPendingInput() {
    val current = mutableState.value
    val id = current.selectedConversationId ?: return
    val failed = current.queuedInputs.firstOrNull { it.conversationId == id && it.failed }
    if (failed != null) {
      retryQueuedInput(failed.input.clientMessageId)
      return
    }
    val pending = current.pendingInput ?: return
    sendContent(id, pending.content)
  }

  private fun sendContent(id: String, content: String, modelPrepared: Boolean = false,
    refsOverride: List<ConversationContextRef>? = null,
    attachmentsOverride: List<ChatAttachment>? = null, preserveDraft: Boolean = false): Boolean {
    val original = mutableState.value
    val profile = original.profile ?: return false
    val queueable = !preserveDraft && original.canQueueChat(content)
    val waiting = original.queuedInputs.any { it.conversationId == id }
    val refs = refsOverride ?: mutableState.value.draftRefs
    val attachments = attachmentsOverride ?: mutableState.value.draftAttachments
    if ((content.isBlank() && refs.isEmpty() && attachments.isEmpty()) ||
      mutableState.value.selectedConversationId != id ||
      mutableState.value.attachmentLoading ||
      mutableState.value.isConversationDeleting(id) ||
      mutableState.value.taskScopeLoading ||
      (!modelPrepared && !original.draftModelReady && !(queueable && original.realtimeStatus != "connected")) ||
      ((original.realtimeStatus != "connected" || waiting) && !queueable)) return false
    val accepted = acceptedSuggestion?.takeIf { !preserveDraft && content.isNotBlank() &&
      it.gatewayId == mutableState.value.profile?.gatewayId && it.deviceId == mutableState.value.profile?.deviceId &&
      it.suggestion.conversationId == id &&
      it.suggestion.transcriptId == mutableState.value.historyTranscriptId }
    val clientMessageId = UUID.randomUUID().toString()
    val queued = QueuedChatInput(id, if (original.localChatDraft) "" else original.historyTranscriptId.orEmpty(),
      PendingInput(clientMessageId, content, original.taskConversationTaskId, refs, attachments),
      startsConversation = original.localChatDraft)
    val optimisticText = content.ifBlank { (attachments.map { it.name } + refs.map { it.title }).joinToString("\n") }
    val clearDraftImmediately = !preserveDraft
    if (clearDraftImmediately) draftWriteJob?.cancel()
    if (original.activeRunId != null) flushStream()
    val nextInFlight = (inFlightSendsByConversation[id] ?: 0) + 1
    inFlightSendsByConversation[id] = nextInFlight
    inFlightMessageIdsByConversation.getOrPut(id) { mutableSetOf() }.add(clientMessageId)
    val sendLock = sendLocksByConversation.getOrPut(id) { Mutex() }
    val optimisticTs = maxOf(
      System.currentTimeMillis(),
      (original.messages + original.liveMessages).mapNotNull { it.timestampMs }.maxOrNull() ?: 0L,
    )
    val optimisticUserRow = ConversationMessage(
      id = clientMessageId,
      role = "user",
      text = optimisticText,
      turnId = original.activeRunId,
      timestampMs = optimisticTs,
    )
    mutableState.update { it.copy(sending = true, sendError = false, sendErrorDetail = null,
      pendingInput = null,
      clarification = null,
      draftText = if (clearDraftImmediately) "" else it.draftText,
      draftRefs = if (clearDraftImmediately) emptyList() else it.draftRefs,
      draftAttachments = if (clearDraftImmediately) emptyList() else it.draftAttachments,
      runProgress = if (it.activeRunId == null) AssistantRunProgress() else it.runProgress,
      liveMessages = run {
        val base = if (it.activeRunId != null || nextInFlight > 1) {
          it.liveMessages.map { row ->
            if (row.role == "assistant" && row.turnId == it.activeRunId && row.text.isNotBlank()) row.copy(answerConfirmed = true)
            else row
          }
        } else {
          retainUnsavedLiveMessages(it.liveMessages, it.messages, null)
        }
        if (base.any { row -> row.id == clientMessageId }) base
        else base + optimisticUserRow.copy(turnId = it.activeRunId)
      },
      chatSendSequence = it.chatSendSequence + 1,
      chatSendMessageId = clientMessageId,
      sendRejected = false, optimisticText = optimisticText,
      optimisticPreviousUserId = it.messages.lastOrNull { message -> message.role == "user" }?.id) }
    viewModelScope.launch {
      sendLock.withLock {
        try {
          if (refs.isNotEmpty()) refWriteJob?.join()
          if (queueable && (original.realtimeStatus != "connected" || waiting ||
              withContext(Dispatchers.IO) { conversations.outbox?.list(profile)?.any { it.conversationId == id } == true })) {
            enqueueChat(profile, queued)
            return@withLock
          }
          val taskId = original.taskConversationTaskId
          val runId = runInterruptible(Dispatchers.IO) {
            if (clearDraftImmediately) runCatching { conversations.saveComposerDraft(id, "") }
            if (taskId != null) conversations.sendTask(taskId, id, content, realtime.turnClaim(), refs, attachments, clientMessageId)
            else conversations.send(id, content, realtime.turnClaim(), refs, attachments, clientMessageId)
          }
          if (accepted != null) {
            if (acceptedSuggestion == accepted) acceptedSuggestion = null
            reportSuggestion(accepted, "submitted", content.trim() != accepted.suggestion.prompt)
          }
          knownLocalDraftIds -= id
          val sameRun = runId.isNotBlank() && mutableState.value.activeRunId == runId && mutableState.value.realtimeStatus == "connected"
          val hasMoreInFlight = (inFlightSendsByConversation[id] ?: 0) > 1
          if (mutableState.value.selectedConversationId == id) {
            if (!sameRun && !hasMoreInFlight) discardStream()
            val clearDraft = !preserveDraft && !clearDraftImmediately && mutableState.value.draftText == content
            if (clearDraft) runInterruptible(Dispatchers.IO) { conversations.saveComposerDraft(id, "") }
            mutableState.update { state ->
              val nextLive = when {
                sameRun || hasMoreInFlight -> state.liveMessages
                else -> state.liveMessages.filter { row -> row.id == clientMessageId }
              }
              state.copy(
                draftText = if (clearDraft) "" else state.draftText,
                draftRefs = if (clearDraft && state.draftRefs.map { ref -> ref.copy(title = "") } ==
                  refs.map { ref -> ref.copy(title = "") }) emptyList() else state.draftRefs,
                draftAttachments = state.draftAttachments.filterNot { item -> attachments.any { sent -> sent.id == item.id } },
                pendingInput = null,
                localChatDraft = false,
                activeRunId = runId.takeIf(String::isNotBlank),
                runError = false,
                liveMessages = nextLive,
                runProgress = if (runId.isNotBlank()) state.runProgress.forRun(runId) else AssistantRunProgress(),
              )
            }
            if (!sameRun) realtime.watchRun(runId.takeIf(String::isNotBlank))
          }
          if (!sameRun) {
            refreshSelectedHistory(id)
            refreshRunState(id)
            loadModels(id)
            loadConversations()
          }
        } catch (error: CancellationException) {
          throw error
        } catch (error: Exception) {
          if (queueable && ChatOutbox.interrupted(error)) {
            try {
              enqueueChat(profile, queued.copy(attempted = true))
              return@withLock
            } catch (cancelled: CancellationException) { throw cancelled }
            catch (_: Exception) { /* Preserve the draft if local storage fails. */ }
          }
          Log.w("XopcAndroid", "Send failed: ${error.javaClass.simpleName}:${error.message}")
          runCatching { withContext(Dispatchers.IO) { conversations.clearPendingInput(profile, id, clientMessageId) } }
          if (mutableState.value.selectedConversationId == id) mutableState.update { state ->
            val restoreDraft = clearDraftImmediately && state.draftText.isEmpty() && state.draftRefs.isEmpty() && state.draftAttachments.isEmpty()
            state.copy(
              draftText = if (restoreDraft) content else state.draftText,
              draftRefs = if (restoreDraft) refs else state.draftRefs,
              draftAttachments = if (restoreDraft) attachments else state.draftAttachments,
              liveMessages = state.liveMessages.filterNot { it.id == clientMessageId },
              optimisticText = if (state.chatSendMessageId == clientMessageId) "" else state.optimisticText,
              sendError = true,
              pendingInput = null,
              sendErrorDetail = (error as? GatewayHttpException)?.detail,
              sendRejected = error is GatewayHttpException && error.status in 400..499,
            )
          }
        } finally {
          inFlightMessageIdsByConversation[id]?.remove(clientMessageId)
          if (inFlightMessageIdsByConversation[id]?.isEmpty() == true) {
            inFlightMessageIdsByConversation.remove(id)
          }
          val remaining = ((inFlightSendsByConversation[id] ?: 1) - 1).coerceAtLeast(0)
          if (remaining == 0) inFlightSendsByConversation.remove(id)
          else inFlightSendsByConversation[id] = remaining
          mutableState.update { state ->
            state.copy(sending = (inFlightSendsByConversation[state.selectedConversationId] ?: 0) > 0)
          }
        }
      }
    }
    return true
  }

  fun stopRun() {
    flushStream()
    val id = mutableState.value.selectedConversationId ?: return
    val runId = mutableState.value.activeRunId ?: return
    if (mutableState.value.stoppingRun) return
    mutableState.update { it.copy(stoppingRun = true, stopError = false) }
    viewModelScope.launch {
      try {
        val idle = runInterruptible(Dispatchers.IO) { conversations.abortRun(runId) }
        val latest = mutableState.value
        if (latest.selectedConversationId == id) {
          if (latest.activeRunId != runId) {
            // Terminal stream event already settled this run.
            mutableState.update { it.copy(stoppingRun = false, stopError = false) }
          } else if (idle) {
            realtime.watchRun(null)
            mutableState.update {
              it.copy(activeRunId = null, stoppingRun = false, stopError = false,
                runProgress = it.runProgress.forRun(runId).copy(status = "cancelled"))
            }
            refreshSelectedHistory(id)
          } else {
            mutableState.update { it.copy(runProgress = it.runProgress.forRun(runId).copy(status = "cancelled")) }
            // Poll active run briefly in case the realtime terminal event is delayed or dropped.
            repeat(40) {
              delay(400)
              val state = mutableState.value
              if (state.selectedConversationId != id || state.activeRunId != runId || !state.stoppingRun) return@launch
              val currentRunId = runCatching { runInterruptible(Dispatchers.IO) { conversations.activeRun(id) } }.getOrNull()
              val after = mutableState.value
              if (after.selectedConversationId != id || after.activeRunId != runId || !after.stoppingRun) return@launch
              if (currentRunId == null || currentRunId != runId) {
                realtime.watchRun(currentRunId)
                mutableState.update {
                  it.copy(
                    activeRunId = currentRunId,
                    stoppingRun = false,
                    stopError = false,
                    runProgress = it.runProgress.forRun(runId).copy(status = "cancelled"),
                  )
                }
                refreshSelectedHistory(id)
                refreshSecretRequests()
                return@launch
              }
            }
            if (mutableState.value.selectedConversationId == id && mutableState.value.activeRunId == runId) {
              refreshRunState(id)
            }
          }
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        if (mutableState.value.selectedConversationId == id) mutableState.update {
          it.copy(stoppingRun = false, stopError = true)
        }
      }
    }
  }
}
