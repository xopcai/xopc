package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.DesktopChatTarget


import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.GatewayProbe
import ai.xopc.mobile.gateway.GatewayHttpException
import ai.xopc.mobile.gateway.ChatScheduleState
import ai.xopc.mobile.gateway.ClarificationRequest
import ai.xopc.mobile.gateway.BrowserInputFormView
import ai.xopc.mobile.gateway.BrowserTakeoverView
import ai.xopc.mobile.gateway.SecretRequestView
import ai.xopc.mobile.gateway.SessionApprovalGrant
import ai.xopc.mobile.gateway.NextTurnSuggestion
import ai.xopc.mobile.gateway.ConversationSummary
import ai.xopc.mobile.gateway.ConversationUnreadItem
import ai.xopc.mobile.gateway.ConversationTaskGroup
import ai.xopc.mobile.gateway.ConversationSharePreview
import ai.xopc.mobile.gateway.ConversationShare
import ai.xopc.mobile.gateway.ConversationContextRef
import ai.xopc.mobile.gateway.ChatAttachment
import ai.xopc.mobile.gateway.LocalConversationDraft
import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.MessageReplyTo
import ai.xopc.mobile.gateway.QueuedChatInput
import ai.xopc.mobile.gateway.PendingInput
import ai.xopc.mobile.gateway.ConversationModel
import ai.xopc.mobile.gateway.ConversationAgent
import ai.xopc.mobile.gateway.ConversationContext
import ai.xopc.mobile.gateway.SessionHandoffFromMeta
import ai.xopc.mobile.gateway.SessionHandoffLinkMeta
import ai.xopc.mobile.gateway.ContextEnvironmentOptions
import ai.xopc.mobile.gateway.ContextDirectoryPage
import ai.xopc.mobile.gateway.ConnectionWaitSnapshot
import ai.xopc.mobile.gateway.LastChatTab
import ai.xopc.mobile.gateway.LastConversationReference
import ai.xopc.mobile.gateway.TaskWelcomeInfo
import ai.xopc.mobile.gateway.ProjectWelcomeInfo
import ai.xopc.mobile.gateway.ProgressTask
import ai.xopc.mobile.gateway.ProgressProject
import ai.xopc.mobile.gateway.ProgressProjectSession
import ai.xopc.mobile.gateway.AutomationSummary
import ai.xopc.mobile.gateway.AutomationRunSummary
import ai.xopc.mobile.gateway.AutomationRunEvent
import ai.xopc.mobile.gateway.ManagedFile
import ai.xopc.mobile.gateway.NoteSummary
import ai.xopc.mobile.gateway.NoteDetail
import ai.xopc.mobile.gateway.NoteHistoryEntry
import ai.xopc.mobile.gateway.NoteSnapshot
import ai.xopc.mobile.gateway.NoteShare
import ai.xopc.mobile.gateway.NoteDraft
import ai.xopc.mobile.gateway.ShareItem
import ai.xopc.mobile.gateway.AssistantRecord
import ai.xopc.mobile.gateway.BosonVoiceSettings
import ai.xopc.mobile.gateway.BlockedReason
import ai.xopc.mobile.gateway.SubscriptionSyncState
import ai.xopc.mobile.gateway.TransportPhase
import ai.xopc.mobile.gateway.VoiceAgentArtifact
import ai.xopc.mobile.gateway.VoiceApprovalRequest
import ai.xopc.mobile.gateway.VoiceMediaQuality
import ai.xopc.mobile.gateway.VoiceSentAttachment
import ai.xopc.mobile.gateway.VoiceTranscriptEntry
import android.graphics.Bitmap
import java.io.IOException

internal fun Exception.isChatConnectionError(): Boolean = this is IOException ||
  (this is ai.xopc.mobile.gateway.GatewayHttpException && status in setOf(408, 429, 502, 503, 504)) ||
  (this is ai.xopc.mobile.gateway.CloudAuthException && status in setOf(408, 429, 502, 503, 504)) ||
  message == "NO_VERIFIED_ROUTE"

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
  val resumingTaskIds: Set<String> = emptySet(),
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
  val conversationId: String? = null,
  val conversationLoading: Boolean = false,
  val conversationError: Boolean = false,
  val conversationReadOnly: Boolean = false,
  val focusedRunId: String? = null,
  val runEventsByRunId: Map<String, List<AutomationRunEvent>> = emptyMap(),
  val loadingEventRunIds: Set<String> = emptySet(),
  val failedEventRunIds: Set<String> = emptySet(),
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
  val bosonVoiceSettings: BosonVoiceSettings? = null,
  val bosonVoiceLoading: Boolean = false,
  val bosonVoiceError: Boolean = false,
  val agentAvatar: Bitmap? = null,
  val agentAvatarLoading: Boolean = false,
  val loading: Boolean = false,
  val error: Boolean = false,
)

enum class GatewayChange { Switch, Pair, CloudSignIn }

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
  val draftReplyTo: MessageReplyTo? = null,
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
  val browserInputForms: List<BrowserInputFormView> = emptyList(),
  val browserTakeovers: List<BrowserTakeoverView> = emptyList(),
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
  val browserInputForms: List<BrowserInputFormView> = emptyList(),
  val browserTakeovers: List<BrowserTakeoverView> = emptyList(),
  val chatScheduleState: ChatScheduleState? = null,
  val chatScheduleBusy: Boolean = false,
  val profile: GatewayProfile? = null,
  val gatewayProfiles: List<GatewayProfile> = emptyList(),
  val gatewayProbes: Map<String, GatewayProbeUiState> = emptyMap(),
  val gatewayBusy: Boolean = false,
  val switchingGatewayId: String? = null,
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
  val memorySyncRevision: Int = 0,
  val adaActiveRun: Boolean = false,
  val assistantUnreadSnapshot: ConversationUnreadItem? = null,
  val conversationTaskGroups: Map<String, ConversationTaskGroup> = emptyMap(),
  val conversationSearch: String = "",
  val selectedConversationId: String? = null,
  val startupChatTab: LastChatTab = LastChatTab.Conversations,
  val rememberedLastConversation: LastConversationReference? = null,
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
  val draftReplyTo: MessageReplyTo? = null,
  val attachmentLoading: Boolean = false,
  val attachmentError: Boolean = false,
  val referencePicker: ReferencePickerUiState = ReferencePickerUiState(),
  val chatNavigationId: String? = null,
  val chatNavigationFocusComposer: Boolean = false,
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
  val ordinaryChatSnapshot: ChatSessionSnapshot? = null,
  val unavailableConversationId: String? = null,
  val unavailableConversationRevision: Int = 0,
) {
  val activeSecretRequest: SecretRequestView?
    get() = secretRequests.firstOrNull { it.status == "pending" }

  val hasActiveBrowserInteractions: Boolean
    get() = browserInputForms.any { it.isActive } || browserTakeovers.any { !it.isTerminal }

  val liveText: String
    get() = liveMessages.joinToString("\n\n") { it.text }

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
      draftReplyTo = draftReplyTo,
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
      browserInputForms = browserInputForms,
      browserTakeovers = browserTakeovers,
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
        draftReplyTo = snap.draftReplyTo,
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
        browserInputForms = snap.browserInputForms,
        browserTakeovers = snap.browserTakeovers,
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
        draftReplyTo = null,
        pendingInput = null,
        sending = false,
        optimisticText = "",
        secretRequests = emptyList(),
        secretRequestBusy = false,
        secretRequestError = null,
        browserInputForms = emptyList(),
        browserTakeovers = emptyList(),
        chatScheduleState = null,
        chatScheduleBusy = false,
        chatError = false,
      )
    }
  }

  /**
   * Returns a view bound to an ordinary session conversation synchronously from the
   * in-memory snapshot when available, avoiding a 1-frame loading flicker while
   * switching between Ada and Conversations tabs.
   */
  internal fun forSessionChat(conversationId: String?): ConnectionUiState? {
    if (conversationId.isNullOrBlank()) return null
    if (selectedConversationId == conversationId) return this
    val snap = ordinaryChatSnapshot?.takeIf { it.conversationId == conversationId } ?: return null
    return copy(
      selectedConversationId = conversationId,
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
      draftReplyTo = snap.draftReplyTo,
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
      browserInputForms = snap.browserInputForms,
      browserTakeovers = snap.browserTakeovers,
      chatScheduleState = snap.chatScheduleState,
      chatScheduleBusy = false,
      handoffFrom = snap.handoffFrom,
      handoffs = snap.handoffs,
      connectionWait = snap.connectionWait,
      taskWelcome = snap.taskWelcome,
      projectWelcome = snap.projectWelcome,
      desktopChatTarget = snap.desktopChatTarget,
      draftModelReady = snap.draftModelReady,
      chatError = false,
    )
  }
}

internal fun ConnectionUiState.canSuggestNextTurn(): Boolean =
  historyTranscriptId != null && selectedConversationId != null && realtimeStatus == "connected" &&
    !historyLoading && !sending && draftModelReady && !modelSaving && !attachmentLoading &&
    draftText.isEmpty() && draftRefs.isEmpty() && draftAttachments.isEmpty() && draftReplyTo == null && pendingInput == null &&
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
  val loading: Boolean = false, val busyId: String? = null, val error: Boolean = false,
  val hostedConnected: Boolean = true, val isCloud: Boolean = false)

data class GatewayProbeUiState(val phase: String = "checking", val result: GatewayProbe? = null,
  val error: String? = null)

internal fun ConnectionUiState.canQueueChat(content: String): Boolean =
  (!historyTranscriptId.isNullOrBlank() || (localChatDraft && taskConversationTaskId == null)) && !taskScopeLoading &&
    blockedReason == null && !content.trimStart().startsWith("/")

internal data class PendingNoteDeletion(val gatewayId: String, val id: String,
  val revision: Long, val mutationId: String)

internal data class RestoredComposer(val draft: LocalConversationDraft?, val text: String,
  val refs: List<ConversationContextRef>, val attachments: List<ChatAttachment>,
  val pending: PendingInput?, val replyTo: MessageReplyTo? = null)

/** Live Voice SOTA v4 workspace drawer state (zero-polling approvals, artifacts, transcripts, attachments). */
data class VoiceWorkspaceUiState(
  val artifacts: List<VoiceAgentArtifact> = emptyList(),
  val pendingApprovals: List<VoiceApprovalRequest> = emptyList(),
  val transcriptEntries: List<VoiceTranscriptEntry> = emptyList(),
  val sentAttachments: List<VoiceSentAttachment> = emptyList(),
  val mediaQuality: VoiceMediaQuality? = null,
  val drawerExpanded: Boolean = false,
  val attachmentSending: Boolean = false,
  val resolvingApprovalIds: Set<String> = emptySet(),
) {
  val badgeCount: Int
    get() = pendingApprovals.size + artifacts.size

  val hasContent: Boolean
    get() = pendingApprovals.isNotEmpty() || artifacts.isNotEmpty() ||
      sentAttachments.isNotEmpty() || transcriptEntries.isNotEmpty()

  fun withApprovalRequested(request: VoiceApprovalRequest): VoiceWorkspaceUiState {
    val updated = pendingApprovals.filterNot { it.requestId == request.requestId } + request
    return copy(
      pendingApprovals = updated.takeLast(MAX_PENDING_APPROVALS),
      resolvingApprovalIds = resolvingApprovalIds - request.requestId,
    )
  }

  fun withApprovalResolving(requestId: String): VoiceWorkspaceUiState =
    copy(resolvingApprovalIds = resolvingApprovalIds + requestId)

  fun withApprovalResolveFailed(requestId: String): VoiceWorkspaceUiState =
    copy(resolvingApprovalIds = resolvingApprovalIds - requestId)

  fun withApprovalResolved(requestId: String): VoiceWorkspaceUiState =
    copy(
      pendingApprovals = pendingApprovals.filterNot { it.requestId == requestId },
      resolvingApprovalIds = resolvingApprovalIds - requestId,
    )

  fun withArtifact(artifact: VoiceAgentArtifact): VoiceWorkspaceUiState {
    val updated = artifacts.filterNot { it.artifactId == artifact.artifactId } + artifact
    return copy(artifacts = updated.takeLast(MAX_ARTIFACTS))
  }

  fun withTranscriptEntry(entry: VoiceTranscriptEntry): VoiceWorkspaceUiState {
    if (entry.text.isBlank()) return this
    val updated = transcriptEntries.filterNot { it.id == entry.id } + entry
    return copy(transcriptEntries = updated.takeLast(MAX_TRANSCRIPT_ENTRIES))
  }

  fun withSentAttachment(attachment: VoiceSentAttachment): VoiceWorkspaceUiState {
    val updated = sentAttachments.filterNot { it.attachmentId == attachment.attachmentId } + attachment
    return copy(
      sentAttachments = updated.takeLast(MAX_SENT_ATTACHMENTS),
      attachmentSending = false,
    )
  }

  fun canConfirmByVoice(requestId: String): Boolean {
    val request = pendingApprovals.firstOrNull { it.requestId == requestId } ?: return false
    return !request.requiresExplicitTap
  }

  companion object {
    const val MAX_PENDING_APPROVALS = 16
    const val MAX_ARTIFACTS = 32
    const val MAX_TRANSCRIPT_ENTRIES = 120
    const val MAX_SENT_ATTACHMENTS = 16
  }
}

