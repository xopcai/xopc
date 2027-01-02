package ai.xopc.mobile.ui.main


import ai.xopc.mobile.theme.themedCorners
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.gateway.ChatScheduleRepository
import ai.xopc.mobile.gateway.ClarificationCommand


import android.content.Context
import android.text.format.DateFormat
import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ConversationMedia
import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.MessageReplyTo
import ai.xopc.mobile.gateway.GeneratedMediaAccess
import ai.xopc.mobile.gateway.GeneratedMediaItem
import ai.xopc.mobile.gateway.GeneratedMediaKind
import ai.xopc.mobile.gateway.GeneratedMediaScope
import ai.xopc.mobile.playback.MusicPhase
import ai.xopc.mobile.playback.MusicPlayback
import ai.xopc.mobile.playback.MusicTrack
import ai.xopc.mobile.gateway.generatedMediaByReply
import ai.xopc.mobile.gateway.ConversationTarget
import ai.xopc.mobile.gateway.ManagedFile
import ai.xopc.mobile.gateway.MobilePushForegroundTracker
import androidx.activity.compose.BackHandler
import androidx.compose.ui.draw.alpha
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.TextButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.collectAsState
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
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.semantics.selected
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.unit.Velocity
import ai.xopc.mobile.gateway.MemoryPatchRequest
import ai.xopc.mobile.gateway.MemoryReceipt
import ai.xopc.mobile.gateway.AutomationRunSummary
import ai.xopc.mobile.gateway.AutomationSummary
import ai.xopc.mobile.gateway.MemoryRepository
import ai.xopc.mobile.gateway.TurnMemoryReference
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun AssistantScreen(connection: ConnectionUiState, readingPosition: ChatReadingPosition, insets: PaddingValues,
  bottomChromeInsets: PaddingValues,
  onRetryConversation: (String) -> Unit, onCreateConversation: () -> Unit,
  onLoadOlderHistory: () -> Unit,
  onLoadReferences: (String, String) -> Unit,
  onAddDraftRef: (ReferencePickerItem) -> Boolean,
  onSessionFileContent: suspend (String) -> ByteArray,
  onRetryPendingInput: () -> Unit,
  onRetryQueuedInput: (String) -> Unit = { onRetryPendingInput() },
  onStopRun: () -> Unit = {},
  onReloadModels: () -> Unit, onSelectModel: (String) -> Unit,
  onSelectThinking: (String) -> Unit, onSelectServiceTier: (String) -> Unit,
  approvalPolicyActions: ApprovalPolicyActions = ApprovalPolicyActions(),
  onReloadAgents: () -> Unit, onSwitchAgent: (String, Boolean) -> Unit,
  onSwitchAgentInProject: (String, String, Boolean) -> Unit,
  onHandoffAgent: (String) -> Unit = {},
  onClearHandoffError: () -> Unit = {},
  onReloadContext: () -> Unit,
  onLoadContextPanel: (String, String, String) -> Unit,
  onSetContextDirectory: () -> Unit,
  onAddContextFile: (ManagedFile) -> Unit,
  onCreateContextConversation: (String?, String?) -> Unit,
  onRefreshClarification: () -> Unit,
  onRespondToClarification: (ClarificationCommand) -> Unit,
  onRefreshConnectionWait: () -> Unit,
  onConnectionWaitAction: suspend (ai.xopc.mobile.gateway.ConnectionWaitSnapshot, String, String?, String?) -> String?,
  onCopyMessageText: (String) -> Unit,
  onSaveMessageAsNote: (String) -> Unit,
  memoryRepository: MemoryRepository? = null,
  onOpenMemoryDoc: ((String) -> Unit)? = null,
  onQuoteMessage: (MessageReplyTo) -> Unit = {},
  onAskInSideChat: ((String, String) -> Unit)? = null,
  onReuseMessage: (String) -> Boolean,
  onRegenerateMessage: (String) -> Boolean,
  onLoadMessageMedia: suspend (String, ConversationMedia) -> ByteArray,
  messageMediaStreaming: MessageMediaStreaming?,
  reader: ReadAloudController,
  onOpenMessageTarget: (ConversationTarget) -> Unit,
  onComposerValueChange: (TextFieldValue) -> Unit,
  canShowNextTurnSuggestion: Boolean = false,
  onSendSuggestion: (String) -> Boolean = { false },
  onFocusDraft: () -> Unit,
  composerHasText: Boolean = false,
  composerFocused: Boolean = false,
  onClearUnchangedStarterDraft: (String) -> Unit = {},
  referenceKind: String?, onReferenceKindChange: (String?) -> Unit,
  referenceQuery: String, onReferenceQueryChange: (String) -> Unit,
  agentPickerOpen: Boolean, onAgentPickerOpenChange: (Boolean) -> Unit,
  contextOpenModeRequest: String? = null, onContextOpenModeConsumed: () -> Unit = {},
  onOpenScheduleSheet: (ChatScheduleSheetRequest) -> Unit = {},
  onActivateChatScheduleDraft: suspend (String, String) -> Unit = { _, _ -> },
  onCancelChatScheduleDraft: suspend (String, String) -> Unit = { _, _ -> },
  onActionsOpenChange: (Boolean) -> Unit,
  onShareConversation: (String) -> Unit,
  messageSearchOpen: Boolean,
  onMessageSearchOpenChange: (Boolean) -> Unit,
  canStartVoiceCall: Boolean,
  voiceBusy: Boolean = false,
  onStartVoiceCall: () -> Unit,
  onOpenSidebar: () -> Unit,
  onRetryHomeChat: () -> Unit,
  onCloseAutomationConfiguration: () -> Unit = {},
  onCloseProjectChat: (() -> Unit)? = null,
  onOpenAssistantOverview: () -> Unit = {},
  assistantOverviewAccess: ai.xopc.mobile.gateway.AssistantOverviewAccess? = null,
  onOpenAssistantTask: (String) -> Unit = {},
  sidebarGesture: Modifier,
  generatedMediaAccess: GeneratedMediaAccess? = null,
  activeMusic: MusicTrack? = null,
  onInlineMusic: (String?) -> Unit = {},
  onExpandMusic: () -> Unit = {},
  isAdaRoot: Boolean = false,
  scrollToTopRevision: Int = 0,
  onBackFromChat: (() -> Unit)? = null,
  sessionTitleOverride: String? = null,
  isTaskChatRoute: Boolean = false,
  isAutomationSetupRoute: Boolean = false,
  isAutomationConversationRoute: Boolean = false,
  automationItem: AutomationSummary? = null,
  automationRuns: List<AutomationRunSummary> = emptyList(),
  automationRunsLoading: Boolean = false,
  focusedAutomationRunId: String? = null,
  automationHeader: (@Composable () -> Unit)? = null,
  onOpenAutomationSheet: ((String?) -> Unit)? = null,
  onRepairAutomationRun: ((AutomationRunSummary) -> Unit)? = null,
  onCancelAutomationRun: ((String) -> Unit)? = null,
  onRerunAutomationRun: ((String) -> Unit)? = null,
  automationRunActionBusy: Boolean = false,
  isActive: Boolean = true,
  taskChrome: @Composable (() -> Unit, () -> Unit, @Composable () -> Unit) -> Unit = { _, _, _ -> }) {
  val focusManager = LocalFocusManager.current
  val keyboardController = LocalSoftwareKeyboardController.current
  val assistantOverviewLabel = stringResource(R.string.assistant_overview_open)
  val uriHandler = LocalUriHandler.current
  val context = LocalContext.current
  val speechGateway = connection.profile?.let { "${it.gatewayId}:${it.deviceId}" }.orEmpty()
  val speechChat = connection.selectedConversationId?.let {
    ChatSpeechScope(speechGateway, it, connection.historyTranscriptId)
  }
  val locale = LocalConfiguration.current.locales[0]
  val speechLanguage = locale.toLanguageTag()
  val modelLanguage = locale.language
  val speechReplies = remember(connection.messages, connection.activeRunId) {
    connection.messages.mapNotNull { message ->
      if (message.role != "assistant" || !message.answerConfirmed || message.text.isBlank() ||
        (connection.activeRunId != null && message.turnId == connection.activeRunId) ||
        message.media.any { it.mimeType.startsWith("audio/") }) null
      else ChatSpeechReply(message.id, message.text)
    }
  }
  val speechRowIds = remember(connection.messages) { connection.messages.map { it.id } }
  DisposableEffect(reader, speechChat) {
    onDispose { speechChat?.let(reader::leaveConversation) }
  }
  LaunchedEffect(isActive, connection.selectedConversationId, connection.historyLoading) {
    if (isActive && connection.selectedConversationId != null && !connection.historyLoading && !connection.chatError &&
      connection.messages.isEmpty() && connection.context == null && !connection.contextError) onReloadContext()
  }
  val selected = connection.conversationSummary(connection.selectedConversationId)
  var modelPickerOpen by remember(connection.selectedConversationId) { mutableStateOf(false) }
  var memoryReferencesTurnId by remember(connection.selectedConversationId) { mutableStateOf<String?>(null) }
  var thinkingPickerOpen by remember(connection.selectedConversationId) { mutableStateOf(false) }
  var approvalPickerOpen by remember(connection.selectedConversationId) { mutableStateOf(false) }
  var pendingModelChoice by remember(connection.selectedConversationId) { mutableStateOf<String?>(null) }
  var pendingThinkingChoice by remember(connection.selectedConversationId) { mutableStateOf<String?>(null) }
  LaunchedEffect(connection.modelSaving, connection.modelError, connection.selectedModelId, connection.thinkingLevel,
    pendingModelChoice, pendingThinkingChoice) {
    if (!connection.modelSaving) {
      if (pendingModelChoice == connection.selectedModelId) {
        modelPickerOpen = false
        pendingModelChoice = null
      }
      if (pendingThinkingChoice == connection.thinkingLevel) {
        thinkingPickerOpen = false
        pendingThinkingChoice = null
      }
      if (connection.modelError) { pendingModelChoice = null; pendingThinkingChoice = null }
    }
  }
  var modelQuery by remember(connection.selectedConversationId) { mutableStateOf("") }
  var agentQuery by remember(connection.selectedConversationId) { mutableStateOf("") }
  LaunchedEffect(agentPickerOpen) {
    if (agentPickerOpen) {
      agentQuery = ""
      onReloadAgents()
    }
  }
  var pendingAgentId by remember(connection.selectedConversationId) { mutableStateOf<String?>(null) }
  var pendingHandoffAgentId by remember(connection.selectedConversationId) { mutableStateOf<String?>(null) }
  var contextOpen by remember(connection.selectedConversationId) { mutableStateOf(false) }
  var sessionFilesOpen by remember(connection.selectedConversationId) { mutableStateOf(false) }
  var contextInitialMode by remember(connection.selectedConversationId) { mutableStateOf("context") }
  var contextInitialKind by remember(connection.selectedConversationId) { mutableStateOf("note") }
  var optionsOpen by remember(connection.selectedConversationId) { mutableStateOf(false) }
  LaunchedEffect(contextOpenModeRequest) {
    val requested = contextOpenModeRequest ?: return@LaunchedEffect
    contextInitialMode = requested
    contextInitialKind = "note"
    contextOpen = true
    onReloadContext()
    onContextOpenModeConsumed()
  }

  val optimisticSentAtMs = remember(connection.chatSendMessageId) {
    maxOf(System.currentTimeMillis(), connection.messages.mapNotNull { it.timestampMs }.maxOrNull() ?: 0L)
  }
  val queuedForConversation = remember(connection.queuedInputs, connection.selectedConversationId) {
    connection.queuedInputs.filter { it.conversationId == connection.selectedConversationId }
  }
  val failedQueuedIds = remember(queuedForConversation) {
    queuedForConversation.filter { it.failed }.mapTo(hashSetOf()) { it.input.clientMessageId }
  }
  val inlineQueuedMessages = remember(queuedForConversation, connection.messages, connection.liveMessages) {
    val existingIds = (connection.messages + connection.liveMessages).flatMapTo(hashSetOf()) { it.sourceIds + it.renderId }
    val baseTs = maxOf(
      System.currentTimeMillis(),
      (connection.messages + connection.liveMessages).mapNotNull { it.timestampMs }.maxOrNull() ?: 0L,
    )
    queuedForConversation.mapIndexedNotNull { idx, entry ->
      val msgId = entry.input.clientMessageId
      if (msgId in existingIds) return@mapIndexedNotNull null
      val displayText = entry.input.content.ifBlank {
        (entry.input.attachments.map { it.name } + entry.input.contextRefs.map { it.title }).joinToString("\n")
      }
      if (displayText.isBlank()) return@mapIndexedNotNull null
      ConversationMessage(
        id = msgId,
        role = "user",
        text = displayText,
        timestampMs = baseTs + idx,
        replyTo = entry.input.replyTo,
        clientMessageId = msgId,
      )
    }
  }
  val liveForDisplay = remember(connection.liveMessages, inlineQueuedMessages) {
    if (inlineQueuedMessages.isEmpty()) connection.liveMessages
    else connection.liveMessages + inlineQueuedMessages
  }
  val optimisticUser = remember(connection.chatSendMessageId, connection.optimisticText, connection.messages, liveForDisplay) {
    connection.chatSendMessageId?.takeIf { id ->
      connection.optimisticText.isNotBlank() &&
        connection.messages.none { it.renderId == id || it.id == id } &&
        liveForDisplay.none { it.renderId == id || it.id == id }
    }?.let { ConversationMessage(it, "user", connection.optimisticText, timestampMs = optimisticSentAtMs) }
  }
  val presentationHistory = remember(connection.messages) {
    ChatPresentationHistory(connection.messages)
  }
  val displayMessages = remember(presentationHistory, liveForDisplay, optimisticUser) {
    presentationHistory.withLive(
      live = liveForDisplay,
      trailingOptimistic = optimisticUser,
    )
  }
  val is24HourFormat = DateFormat.is24HourFormat(context)
  var timestampNowMs by remember { mutableStateOf(System.currentTimeMillis()) }
  val timestampLifecycle = LocalLifecycleOwner.current.lifecycle
  DisposableEffect(timestampLifecycle) {
    val observer = LifecycleEventObserver { _, event ->
      if (event == Lifecycle.Event.ON_RESUME) {
        timestampNowMs = System.currentTimeMillis()
      }
    }
    timestampLifecycle.addObserver(observer)
    onDispose { timestampLifecycle.removeObserver(observer) }
  }
  val isAssistantChat = connection.me.agent?.let {
    it.state == "ready" && it.conversationId == connection.selectedConversationId
  } == true
  val showStagedProgress = !isAssistantChat && (connection.sending || connection.activeRunId != null ||
    connection.runProgress.terminalStatus != null)
  val lastUserIndex = displayMessages.indexOfLast { it.role == "user" }
  val answerStarted = displayMessages.drop(lastUserIndex + 1).any {
    it.role == "assistant" && it.turnId == connection.runProgress.runId &&
      it.answerConfirmed && it.text.isNotBlank()
  }
  val latestConnection by rememberUpdatedState(connection)
  val selectedMessageConversationId = connection.selectedConversationId
  val mediaScope = connection.profile?.let { profile ->
    selectedMessageConversationId?.let { id ->
      connection.historyTranscriptId?.let { transcript -> GeneratedMediaScope(profile.gatewayId, profile.deviceId, id, transcript) }
    }
  }
  val generatedMedia = remember(generatedMediaAccess, mediaScope) {
    GeneratedMediaChatState(mediaScope?.let { generatedMediaAccess?.snapshot(it) }.orEmpty())
  }
  val mediaCoroutine = rememberCoroutineScope()
  val mediaLifecycle = LocalLifecycleOwner.current.lifecycle
  val mediaRunActive = connection.activeRunId != null || connection.sending
  LaunchedEffect(generatedMedia, generatedMediaAccess, mediaRunActive, mediaLifecycle, connection.musicJobsRevision) {
    val access = generatedMediaAccess ?: return@LaunchedEffect
    val scope = mediaScope ?: return@LaunchedEffect
    mediaLifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
      generatedMedia.observe(access, scope, mediaRunActive)
    }
  }
  val generatedCards = remember(generatedMedia.items, displayMessages) {
    generatedMediaByReply(generatedMedia.items, displayMessages)
  }
  SideEffect {
    onInlineMusic(activeMusic?.takeIf { track -> track.conversationId == selectedMessageConversationId &&
      generatedMedia.items.any { it.id == track.id && it.kind == GeneratedMediaKind.Music } }?.key)
  }
  val musicPlayback = MusicPlayback.state.collectAsStateWithLifecycle()
  val musicPlaying by remember { derivedStateOf { musicPlayback.value?.phase == MusicPhase.Playing } }
  LaunchedEffect(musicPlaying) {
    if (musicPlaying) { generatedMedia.presentedVideo = null; reader.stop() }
  }
  val readAloudPlaybackAllowed = !voiceBusy && !musicPlaying && generatedMedia.presentedVideo == null
  val canToggleContinuousRead = !connection.historyLoading && speechChat != null &&
    (reader.state.continuousEnabled || selected?.isLocalDraft == true || !connection.historyTranscriptId.isNullOrBlank())
  LaunchedEffect(isActive, reader, speechChat, connection.historyLoading, speechReplies, speechRowIds, speechLanguage, readAloudPlaybackAllowed) {
    if (isActive && speechChat != null && !connection.historyLoading) {
      reader.showConversation(speechChat, speechReplies, speechLanguage, readAloudPlaybackAllowed, speechRowIds)
    } else if (speechChat != null) {
      reader.leaveConversation(speechChat)
    }
  }
  val toggleContinuousRead: () -> Unit = {
    val chat = speechChat
    if (canToggleContinuousRead && chat != null) {
      reader.showConversation(chat, speechReplies, speechLanguage, readAloudPlaybackAllowed, speechRowIds)
      reader.toggleContinuous(chat)
    }
  }
  var previewMusic by remember(mediaScope) { mutableStateOf<MusicTrack?>(null) }
  fun musicTrack(item: GeneratedMediaItem, scope: GeneratedMediaScope) = MusicTrack(scope.gatewayId,
    scope.conversationId, item.id, item.title.orEmpty().ifBlank { context.getString(R.string.music_notification_channel) },
    connection.me.agent?.displayName?.takeIf { isAssistantChat }
      ?: connection.conversationSummary(selectedMessageConversationId)?.title.orEmpty(),
    item.lyrics, (item.duration ?: 0).coerceIn(0, Int.MAX_VALUE / 1000) * 1000)
  val playGeneratedMedia: (GeneratedMediaItem) -> Unit = { item ->
    reader.stop()
    if (item.kind == GeneratedMediaKind.Music && mediaScope != null) {
      generatedMedia.presentedVideo = null
      playGeneratedMusic(context, generatedMediaAccess, musicTrack(item, mediaScope))
    } else if (item.kind == GeneratedMediaKind.Video && mediaScope != null && generatedMediaAccess != null) {
      focusManager.clearFocus(force = true)
      keyboardController?.hide()
      MusicPlayback.pause()
      generatedMedia.presentedVideo = item
    }
  }
  val openGeneratedMedia: (GeneratedMediaItem) -> Unit = { item ->
    if (item.kind == GeneratedMediaKind.Video) {
      playGeneratedMedia(item)
    } else {
      focusManager.clearFocus(force = true)
      keyboardController?.hide()
      previewMusic = mediaScope?.let { musicTrack(item, it) }
    }
  }
  var musicCardBounds by remember(activeMusic?.key, selectedMessageConversationId) { mutableStateOf<Rect?>(null) }
  var chatContentBounds by remember { mutableStateOf<Rect?>(null) }
  val confirmGeneratedMedia: (GeneratedMediaItem) -> Unit = { card ->
    if (!mediaRunActive && mediaScope != null && generatedMediaAccess != null) {
      mediaCoroutine.launch { generatedMedia.confirm(generatedMediaAccess, mediaScope, card) }
    }
  }
  DisposableEffect(generatedMedia, generatedMediaAccess, mediaLifecycle) {
    val observer = LifecycleEventObserver { _, event ->
      if (event == Lifecycle.Event.ON_STOP) generatedMedia.presentedVideo = null
    }
    mediaLifecycle.addObserver(observer)
    onDispose {
      mediaLifecycle.removeObserver(observer)
      generatedMedia.presentedVideo = null
    }
  }
  val externalLinkFailure = stringResource(R.string.message_open_link_failed)
  var messageActionsId by remember(connection.selectedConversationId) { mutableStateOf<String?>(null) }
  var inlineSelectingMessageId by remember(connection.selectedConversationId) { mutableStateOf<String?>(null) }
  var textSelectionRequest by remember(connection.selectedConversationId) { mutableStateOf<ChatTextSelectionRequest?>(null) }
  var messageDetailId by remember(connection.selectedConversationId) { mutableStateOf<String?>(null) }
  val messageDetailScroll = remember(connection.selectedConversationId, messageDetailId) { ScrollState(0) }
  var previewRequest by remember(connection.selectedConversationId) { mutableStateOf<MessagePreviewRequest?>(null) }
  var externalUrl by remember(connection.selectedConversationId) { mutableStateOf<String?>(null) }
  val openLink: (String) -> Unit = { link ->
    messageActionsId = null
    val target = messageLinkTarget(link)
    if (target != null && target.kind in setOf("file", "workspace_file")) {
      val conversationId = selectedMessageConversationId ?: "".takeIf { target.kind == "file" }
      if (conversationId != null) {
        val file = ConversationMedia(target.id, target.title, "file", "application/octet-stream", 0,
          if (target.kind == "file") "xopc-file:${target.id}" else "",
          workspaceRelativePath = target.id.takeIf { target.kind == "workspace_file" })
        previewRequest = MessagePreviewRequest(conversationId, file)
      }
    } else if (target != null) onOpenMessageTarget(target)
    else if (externalMessageLink(link)) externalUrl = link
  }
  val showConnectionWait = connection.connectionWait.gatewayId == connection.profile?.gatewayId &&
    connection.connectionWait.conversationId == connection.selectedConversationId &&
    connection.connectionWait.snapshot?.wait?.phase?.let { it != "ready" } == true

  val messageListState = readingPosition.listState
  LaunchedEffect(messageListState.isScrollInProgress) {
    if (messageListState.isScrollInProgress && messageActionsId != null) {
      messageActionsId = null
    }
  }
  var positionedAtLatest by readingPosition.positionedAtLatest
  var followBottom by readingPosition.followBottom
  var waitingForUserScrollEnd by remember(readingPosition) { mutableStateOf(false) }
  var timelineTailHeight by remember(readingPosition) { mutableIntStateOf(0) }
  val historyMessageIds = remember(connection.messages) { connection.messages.mapTo(HashSet()) { it.id } }
  val liveMessageIds = remember(connection.liveMessages) { connection.liveMessages.mapTo(HashSet()) { it.id } }
  var userScrolledTowardLatest by remember(readingPosition) { mutableStateOf(false) }
  var olderAnchor by remember(readingPosition) { mutableStateOf<Pair<String, Int>?>(null) }
  val messageDraggedState = messageListState.interactionSource.collectIsDraggedAsState()
  val density = LocalDensity.current
  val imeVisible = WindowInsets.ime.getBottom(density) > 0
  val bottomGap = if (showConnectionWait) 104.dp else 12.dp
  val latestLabelGapPx = with(density) { 24.dp.roundToPx() }
  val latestMarkerPx = with(density) { 1.dp.roundToPx() }
  val imeInsets = WindowInsets.ime
  val latestImeVisible by rememberUpdatedState(WindowInsets.isImeVisible)
  val imeOccupying by remember(density, imeInsets) {
    derivedStateOf { shouldTreatImeAsOccupying(latestImeVisible, imeInsets.getBottom(density)) }
  }
  val dismissKeyboardThresholdPx = with(density) { 8.dp.toPx() }
  val scrollKeyboardDismissGuard = remember(readingPosition, dismissKeyboardThresholdPx) {
    ChatScrollKeyboardDismissGuard(dismissKeyboardThresholdPx)
  }
  val scrollDirectionDeadzonePx = with(density) { 12.dp.toPx() }
  val scrollDirectionTracker = remember(readingPosition, scrollDirectionDeadzonePx) {
    ChatScrollDirectionTracker(scrollDirectionDeadzonePx)
  }
  val latestKeyboardActive by rememberUpdatedState(imeOccupying || composerFocused)
  val latestDismissKeyboard by rememberUpdatedState {
    focusManager.clearFocus(force = true)
    keyboardController?.hide()
    Unit
  }
  val answeredSecrets = remember(connection.secretRequests) {
    connection.secretRequests.filter { !it.isPending }
  }
  val hasActiveLiveAnswer = connection.activeRunId != null &&
    displayMessages.drop(lastUserIndex + 1).any {
      it.role == "assistant" && it.isVisibleInTimeline() && it.text.isNotBlank() &&
        (it.turnId == null || it.turnId == connection.activeRunId)
    }
  val showAssistantWaiting = isAssistantChat && (connection.sending || connection.activeRunId != null) && !connection.runError &&
    connection.clarification == null && connection.activeSecretRequest == null &&
    (connection.runProgress.runningTool != null || !hasActiveLiveAnswer)
  val hasUnanchoredMedia = generatedCards.containsKey("")
  val hasHandoffIncoming = !isAssistantChat && connection.handoffFrom != null
  val hasHandoffOutgoing = !isAssistantChat && connection.handoffs.isNotEmpty()
  val suggestionLocale = if (modelLanguage == "zh") "zh" else "en"
  val activeNextTurnSuggestion = connection.nextTurnSuggestion?.takeIf {
    canShowNextTurnSuggestion && connection.canSuggestNextTurn() &&
      displayMessages.lastOrNull()?.role == "assistant" &&
      it.conversationId == connection.selectedConversationId &&
      it.transcriptId == connection.historyTranscriptId &&
      it.locale == suggestionLocale &&
      it.expiresAt > System.currentTimeMillis()
  }
  val leadingRows = (if (hasHandoffIncoming) 1 else 0) + (if (connection.historyBefore != null) 1 else 0)
  val baseTimeline = remember(automationRuns, displayMessages) {
    if (automationRuns.isEmpty()) {
      displayMessages.mapIndexed { index, message ->
        AutomationTimelineEntry.ChatEntry(index, message, message.timestampMs ?: 0L)
      }
    } else {
      interleaveAutomationTimeline(automationRuns, displayMessages)
    }
  }
  val hasOlderHistory = connection.historyBefore != null
  val timelineItems = remember(baseTimeline, selectedMessageConversationId, connection.browserInputForms,
    connection.browserTakeovers, hasOlderHistory, connection.messages) {
    placeBrowserInteractions(baseTimeline, selectedMessageConversationId, connection.browserInputForms,
      connection.browserTakeovers, hasOlderHistory, connection.messages)
  }
  val latestRowIndex = leadingRows + timelineItems.size + (if (hasUnanchoredMedia) 1 else 0) +
    (if (showStagedProgress || showAssistantWaiting) 1 else 0) + answeredSecrets.size +
    (if (hasHandoffOutgoing) 1 else 0) +
    (if (activeNextTurnSuggestion != null) 1 else 0)
  val latestRowIndexState by rememberUpdatedState(latestRowIndex)
  val latestMarkerPxState by rememberUpdatedState(latestMarkerPx)
  val latestLabelGapPxState by rememberUpdatedState(latestLabelGapPx)
  var lastTranscript by readingPosition.transcriptId
  LaunchedEffect(readingPosition, connection.historyTranscriptId) {
    val transcript = connection.historyTranscriptId ?: return@LaunchedEffect
    if (lastTranscript != null && lastTranscript != transcript) {
      positionedAtLatest = false
      followBottom = true
      userScrolledTowardLatest = false
    }
    lastTranscript = transcript
  }
  var forceFollowAfterSend by remember(readingPosition) { mutableStateOf(false) }
  var observedSendSequence by remember(readingPosition) { mutableStateOf(connection.chatSendSequence) }
  fun contentBottomPx(layout: androidx.compose.foundation.lazy.LazyListLayoutInfo): Int =
    (layout.viewportEndOffset - layout.afterContentPadding).coerceAtLeast(0)
  fun latestIsVisible(gap: Int): Boolean {
    val layout = messageListState.layoutInfo
    val marker = layout.visibleItemsInfo.lastOrNull { it.key == "assistant-latest" } ?: return false
    return marker.offset + marker.size <= contentBottomPx(layout) + gap
  }
  val latestVisible by remember(messageListState, latestLabelGapPx) {
    derivedStateOf { latestIsVisible(latestLabelGapPxState) }
  }
  val activeForegroundGateway = connection.profile?.gatewayId
  val activeForegroundConversation = connection.selectedConversationId
  val foregroundLifecycleOwner = LocalLifecycleOwner.current
  val foregroundPushOwner = remember { java.util.UUID.randomUUID().toString() }
  DisposableEffect(foregroundLifecycleOwner, foregroundPushOwner, activeForegroundGateway, activeForegroundConversation) {
    if (foregroundLifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) {
      MobilePushForegroundTracker.setActiveChat(
        foregroundPushOwner,
        activeForegroundGateway,
        activeForegroundConversation,
      )
    }
    val observer = LifecycleEventObserver { _, event ->
      when (event) {
        Lifecycle.Event.ON_RESUME -> MobilePushForegroundTracker.setActiveChat(
          foregroundPushOwner,
          activeForegroundGateway,
          activeForegroundConversation,
        )
        Lifecycle.Event.ON_PAUSE, Lifecycle.Event.ON_STOP ->
          MobilePushForegroundTracker.clearForOwner(foregroundPushOwner)
        else -> Unit
      }
    }
    foregroundLifecycleOwner.lifecycle.addObserver(observer)
    onDispose {
      foregroundLifecycleOwner.lifecycle.removeObserver(observer)
      MobilePushForegroundTracker.clearForOwner(foregroundPushOwner)
    }
  }
  val unseenScope = remember(readingPosition, connection.selectedConversationId, connection.historyTranscriptId) {
    Triple(readingPosition, connection.selectedConversationId, connection.historyTranscriptId)
  }
  var unseenReplyCount by remember(unseenScope) { mutableIntStateOf(0) }
  var lastObservedAssistantKey by remember(unseenScope) { mutableStateOf<String?>(null) }
  val latestAssistantMessageKey = remember(connection.messages) {
    connection.messages
      .lastOrNull { it.role == "assistant" && it.isVisibleInTimeline(streaming = false) }
      ?.let { it.turnId ?: it.renderId }
  }
  LaunchedEffect(unseenScope, latestAssistantMessageKey, connection.historyLoading, connection.historyLoadingOlder) {
    if (connection.historyLoading || connection.historyLoadingOlder) return@LaunchedEffect
    val prior = lastObservedAssistantKey
    if (prior != null && latestAssistantMessageKey != null && latestAssistantMessageKey != prior &&
      positionedAtLatest && !followBottom && !latestVisible
    ) {
      unseenReplyCount = (unseenReplyCount + 1).coerceAtMost(99)
    }
    if (latestAssistantMessageKey != null) {
      lastObservedAssistantKey = latestAssistantMessageKey
    }
  }
  LaunchedEffect(followBottom, latestVisible) {
    if (followBottom || latestVisible) {
      unseenReplyCount = 0
    }
  }
  val showJumpBottom by remember(readingPosition, messageListState) {
    derivedStateOf {
      positionedAtLatest && !followBottom && !latestVisible &&
        (userScrolledTowardLatest || unseenReplyCount > 0)
    }
  }
  val jumpScope = rememberCoroutineScope()
  var jumpJob by remember(messageListState) { mutableStateOf<Job?>(null) }
  var highlightJob by remember(messageListState) { mutableStateOf<Job?>(null) }
  var highlightedMessageRenderId by remember(connection.selectedConversationId) { mutableStateOf<String?>(null) }
  var highlightRevision by remember(connection.selectedConversationId) { mutableIntStateOf(0) }
  DisposableEffect(messageListState) {
    onDispose {
      jumpJob?.cancel()
      highlightJob?.cancel()
    }
  }
  val handleJumpToMessage: (String) -> Unit = { targetId ->
    val targetEntryIndex = timelineItems.indexOfFirst { entry ->
      entry is AutomationTimelineEntry.ChatEntry && (
        entry.message.transcriptEntryId == targetId ||
          entry.message.id == targetId ||
          targetId in entry.message.sourceIds ||
          entry.message.renderId == targetId ||
          entry.message.clientMessageId == targetId
      )
    }
    if (targetEntryIndex >= 0) {
      val targetRenderId = (timelineItems[targetEntryIndex] as AutomationTimelineEntry.ChatEntry).message.renderId
      jumpJob?.cancel()
      highlightJob?.cancel()
      waitingForUserScrollEnd = false
      olderAnchor = null
      followBottom = false
      positionedAtLatest = true
      userScrolledTowardLatest = false
      val job = jumpScope.launch(start = CoroutineStart.LAZY) {
        try {
          messageListState.animateScrollToItem(leadingRows + targetEntryIndex)
        } finally {
          if (jumpJob == coroutineContext[Job]) jumpJob = null
        }
        highlightedMessageRenderId = targetRenderId
        highlightRevision++
        highlightJob = jumpScope.launch {
          kotlinx.coroutines.delay(1_300L)
          if (highlightedMessageRenderId == targetRenderId) {
            highlightedMessageRenderId = null
          }
        }
      }
      jumpJob = job
      job.start()
    }
  }
  val timelineKeys = remember(timelineItems) { timelineItems.mapTo(hashSetOf()) { it.key } }
  val latestTimelineKeys by rememberUpdatedState(timelineKeys)
  val latestLeadingRows by rememberUpdatedState(leadingRows)
  val latestOnLoadOlderHistory by rememberUpdatedState(onLoadOlderHistory)
  fun captureOlderAnchor(): Pair<String, Int>? {
    val visible = messageListState.layoutInfo.visibleItemsInfo.firstOrNull { item ->
      item.key in latestTimelineKeys
    }
    return (visible?.key as? String)?.let { it to visible.offset }
  }
  fun triggerLoadOlderHistory() {
    val latest = latestConnection
    if (latest.historyBefore == null || latest.historyLoading || latest.historyLoadingOlder) return
    olderAnchor = captureOlderAnchor()
    followBottom = false
    userScrolledTowardLatest = false
    latestOnLoadOlderHistory()
  }
  val messageScrollDirection = remember(readingPosition, scrollKeyboardDismissGuard, scrollDirectionTracker) {
    object : NestedScrollConnection {
      override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
        if (source == NestedScrollSource.UserInput && available.y != 0f) {
          if (scrollKeyboardDismissGuard.onVerticalUserDrag(available.y, latestKeyboardActive)) {
            latestDismissKeyboard()
          }
          val atTopOfShortList = available.y > 0f && !messageListState.canScrollBackward
          val atBottomEdge = available.y < 0f && !messageListState.canScrollForward
          if ((atTopOfShortList || atBottomEdge) && latestIsVisible(latestLabelGapPxState)) {
            if (atTopOfShortList && latestConnection.historyBefore != null && !latestConnection.historyLoading &&
              !latestConnection.historyLoadingOlder && !latestConnection.historyOlderError) {
              triggerLoadOlderHistory()
            }
            if (atBottomEdge && !followBottom && scrollDirectionTracker.onVerticalUserDrag(available.y)) {
              waitingForUserScrollEnd = true
              userScrolledTowardLatest = true
            }
            return Offset.Zero
          }
          jumpJob?.cancel()
          forceFollowAfterSend = false
          if (!latestConnection.historyLoadingOlder) olderAnchor = null
          followBottom = false
          positionedAtLatest = true
          waitingForUserScrollEnd = true
          userScrolledTowardLatest = scrollDirectionTracker.onVerticalUserDrag(available.y)
        }
        return Offset.Zero
      }

      override suspend fun onPostFling(consumed: Velocity, available: Velocity): Velocity {
        scrollKeyboardDismissGuard.resetGesture()
        scrollDirectionTracker.reset()
        return Velocity.Zero
      }
    }
  }
  val welcomeScrollKeyboardDismiss = remember(scrollKeyboardDismissGuard) {
    object : NestedScrollConnection {
      override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
        if (source == NestedScrollSource.UserInput && available.y != 0f) {
          if (scrollKeyboardDismissGuard.onVerticalUserDrag(available.y, latestKeyboardActive)) {
            latestDismissKeyboard()
          }
        }
        return Offset.Zero
      }

      override suspend fun onPostFling(consumed: Velocity, available: Velocity): Velocity {
        scrollKeyboardDismissGuard.resetGesture()
        return Velocity.Zero
      }
    }
  }
  LaunchedEffect(readingPosition) {
    snapshotFlow {
      (messageListState.isScrollInProgress || messageDraggedState.value) to waitingForUserScrollEnd
    }.collect { (scrolling, waiting) ->
      if (!scrolling) {
        scrollKeyboardDismissGuard.resetGesture()
        scrollDirectionTracker.reset()
        if (waiting) {
          waitingForUserScrollEnd = false
          if (userScrolledTowardLatest && latestIsVisible(latestLabelGapPxState)) {
            followBottom = true
            userScrolledTowardLatest = false
          }
        }
      }
    }
  }
  LaunchedEffect(imeOccupying, composerFocused) {
    if (!imeOccupying && !composerFocused) {
      scrollKeyboardDismissGuard.resetGesture()
    }
  }
  LaunchedEffect(readingPosition) {
    snapshotFlow {
      val latest = latestConnection
      val firstVisible = messageListState.firstVisibleItemIndex
      val scrolling = messageListState.isScrollInProgress || messageDraggedState.value
      val nearTop = firstVisible <= latestLeadingRows + 4
      val olderItemVisible = messageListState.layoutInfo.visibleItemsInfo.any { it.key == "assistant-older" }
      val userScrollingUp = !followBottom && !userScrolledTowardLatest && scrolling && nearTop
      val reachedOlderSentinel = olderItemVisible && (!followBottom || !latestIsVisible(1))
      positionedAtLatest && (userScrollingUp || reachedOlderSentinel) &&
        latest.historyBefore != null && !latest.historyLoading &&
        !latest.historyLoadingOlder && !latest.historyOlderError
    }.distinctUntilChanged().collect { shouldLoad ->
      if (shouldLoad) triggerLoadOlderHistory()
    }
  }
  LaunchedEffect(connection.historyLoadingOlder) {
    if (!connection.historyLoadingOlder) return@LaunchedEffect
    val preLoadIds = latestTimelineKeys
    snapshotFlow {
      messageListState.layoutInfo.visibleItemsInfo.firstOrNull { it.key in preLoadIds }
        ?.let { (it.key as String) to it.offset }
    }.collect { anchor ->
      if (anchor != null) olderAnchor = anchor
    }
  }
  LaunchedEffect(connection.historyLoadingOlder, timelineItems.firstOrNull()?.key) {
    val saved = olderAnchor ?: return@LaunchedEffect
    if (connection.historyLoadingOlder) return@LaunchedEffect
    val index = timelineItems.indexOfFirst { it.key == saved.first }
    if (index >= 0) messageListState.requestScrollToItem(leadingRows + index, -saved.second)
    olderAnchor = null
  }
  fun isSettledAtBottom(): Boolean {
    val layout = messageListState.layoutInfo
    if (layout.viewportSize.height <= 0 || layout.totalItemsCount == 0) return false
    return latestIsVisible(1) || (!messageListState.canScrollForward && layout.visibleItemsInfo.isNotEmpty())
  }
  suspend fun scrollMessagesToBottom(force: Boolean = false) {
    if (!shouldAllowAutoFollowScroll(
        hasJumpJob = jumpJob != null,
        waitingForUserScrollEnd = waitingForUserScrollEnd,
        hasOlderAnchor = olderAnchor != null,
        isScrollInProgress = messageListState.isScrollInProgress,
        isUserDragged = messageDraggedState.value,
        positionedAtLatest = positionedAtLatest,
        followBottom = followBottom,
        force = force,
      )) {
      if (!positionedAtLatest && messageListState.layoutInfo.totalItemsCount > 0) {
        positionedAtLatest = true
      }
      return
    }
    val layout = messageListState.layoutInfo
    if (layout.viewportSize.height <= 0 || layout.totalItemsCount <= 0) return
    val currentLatestRowIndex = latestRowIndexState
    if (!positionedAtLatest && layout.totalItemsCount <= currentLatestRowIndex) return
    val targetIndex = currentLatestRowIndex.coerceIn(0, layout.totalItemsCount - 1)
    if (!latestIsVisible(1) || force) {
      val bottomOffset = (contentBottomPx(layout) - latestMarkerPxState).coerceAtLeast(0)
      if (!positionedAtLatest) {
        // Commit the initial jump before revealing the timeline so frame 1 at index 0 never flashes.
        messageListState.scrollToItem(targetIndex, -bottomOffset)
        if (!isSettledAtBottom()) {
          val updated = messageListState.layoutInfo
          val retryOffset = (contentBottomPx(updated) - latestMarkerPxState).coerceAtLeast(0)
          if (updated.totalItemsCount > 0) {
            messageListState.scrollToItem(latestRowIndexState.coerceIn(0, updated.totalItemsCount - 1), -retryOffset)
          }
        }
      } else {
        messageListState.requestScrollToItem(targetIndex, -bottomOffset)
      }
    }
    positionedAtLatest = true
    followBottom = true
    userScrolledTowardLatest = false
  }
  LaunchedEffect(readingPosition, connection.chatSendSequence) {
    if (connection.chatSendSequence != observedSendSequence &&
      connection.chatSendMessageId != null) {
      jumpJob?.cancel()
      jumpJob = null
      waitingForUserScrollEnd = false
      olderAnchor = null
      if (!positionedAtLatest && timelineItems.isEmpty()) {
        positionedAtLatest = true
      }
      followBottom = true
      userScrolledTowardLatest = false
      if (messageListState.layoutInfo.totalItemsCount > latestRowIndexState) {
        forceFollowAfterSend = false
        scrollMessagesToBottom(force = true)
      } else {
        forceFollowAfterSend = true
      }
    }
    observedSendSequence = connection.chatSendSequence
  }
  val activeSuggestionIdState by rememberUpdatedState(activeNextTurnSuggestion?.id)
  val latestAutomationRunsLoading by rememberUpdatedState(automationRunsLoading)
  LaunchedEffect(readingPosition, generatedMedia) {
    snapshotFlow {
      val latest = latestConnection
      val layout = messageListState.layoutInfo
      val tailOverflow = if (followBottom && !waitingForUserScrollEnd) {
        val marker = layout.visibleItemsInfo.lastOrNull { it.key == "assistant-latest" }
        if (marker == null) -1 else (marker.offset + marker.size - contentBottomPx(layout)).coerceAtLeast(0)
      } else 0
      listOf(latest.messages.lastOrNull(), latest.liveMessages.lastOrNull(), latest.activeRunId,
        latest.historyLoading, latest.historyLoadingOlder, latestAutomationRunsLoading, latest.optimisticText, latest.queuedInputs.size,
        generatedMedia.items.isNotEmpty(), activeSuggestionIdState,
        latestRowIndexState,
        layout.totalItemsCount, layout.viewportSize.height, layout.beforeContentPadding, layout.afterContentPadding,
        tailOverflow, timelineTailHeight, followBottom, forceFollowAfterSend, waitingForUserScrollEnd,
        messageListState.isScrollInProgress, messageDraggedState.value)
    }.conflate().collect {
      // Layout info can change during a LazyColumn measure. Only the initial scroll forces a remeasure.
      if (!positionedAtLatest) withFrameNanos { }
      val latest = latestConnection
      val layout = messageListState.layoutInfo
      if (!latest.historyLoading && !latest.historyLoadingOlder && !latestAutomationRunsLoading && layout.totalItemsCount > 0) {
        val forced = forceFollowAfterSend && layout.totalItemsCount > latestRowIndexState
        scrollMessagesToBottom(force = forced)
        if (forced) {
          forceFollowAfterSend = false
        }
      }
    }
  }
  var scrolledFocusedAutomationRunId by remember(readingPosition) { mutableStateOf<String?>(null) }
  LaunchedEffect(focusedAutomationRunId, timelineItems.size, connection.historyLoading, automationRunsLoading) {
    val targetRunId = focusedAutomationRunId ?: return@LaunchedEffect
    if (connection.historyLoading || automationRunsLoading || scrolledFocusedAutomationRunId == targetRunId) return@LaunchedEffect
    val targetIndex = timelineItems.indexOfFirst { it.key == "automation-run-$targetRunId" }
    if (targetIndex >= 0) {
      scrolledFocusedAutomationRunId = targetRunId
      if (targetIndex < timelineItems.lastIndex) {
        followBottom = false
        positionedAtLatest = true
        messageListState.scrollToItem(leadingRows + targetIndex)
      }
    }
  }
  LaunchedEffect(scrollToTopRevision) {
    if (scrollToTopRevision > 0 && timelineItems.isNotEmpty()) {
      val layout = messageListState.layoutInfo
      val currentLatestRowIndex = latestRowIndexState
      if (currentLatestRowIndex < layout.totalItemsCount) {
        val bottomOffset = (contentBottomPx(layout) - latestMarkerPxState).coerceAtLeast(0)
        messageListState.animateScrollToItem(currentLatestRowIndex, -bottomOffset)
        followBottom = true
        userScrolledTowardLatest = false
        positionedAtLatest = true
      }
    }
  }
  val statusIssue = when {
    connection.chatError -> R.string.chat_load_error
    connection.contextError && connection.taskScopeLoading -> R.string.assistant_task_scope_error
    connection.runError -> R.string.assistant_run_error
    connection.stopError -> R.string.assistant_stop_error
    connection.agentError -> R.string.assistant_agent_error
    connection.modelError -> R.string.assistant_model_error
    else -> null
  }
  val retryStatus: () -> Unit = when (statusIssue) {
    R.string.assistant_task_scope_error -> onReloadContext
    R.string.assistant_agent_error -> onReloadAgents
    R.string.assistant_model_error -> onReloadModels
    else -> { { connection.selectedConversationId?.let(onRetryConversation) } }
  }
  val chatTopInset = WindowInsets.safeDrawing.asPaddingValues().calculateTopPadding()
  val scopedHeader = automationHeader == null && (isAutomationSetupRoute || connection.automationConfigurationChat)
  val taskHeader = automationHeader == null && (isTaskChatRoute || isTaskChat(connection))
  var headerHeightPx by remember(automationHeader != null, scopedHeader, taskHeader, isAssistantChat) { mutableIntStateOf(0) }
  val headerClearance = resolveChatHeaderClearance(
    measuredHeightDp = headerHeightPx.takeIf { it > 0 }?.let { with(LocalDensity.current) { it.toDp() } },
    chatTopInset = chatTopInset,
    isAdaChat = isAssistantChat,
    hasAutomationHeader = automationHeader != null,
  )
  val topClearancePx = with(density) { headerClearance.toPx() }
  val showStickyMusic by remember(
    musicPlaying,
    activeMusic,
    selectedMessageConversationId,
    generatedMedia,
    topClearancePx,
    bottomChromeInsets,
    density,
  ) {
    derivedStateOf {
      val bottomClearancePx = with(density) { bottomChromeInsets.calculateBottomPadding().toPx() }
      musicPlaying && activeMusic?.conversationId == selectedMessageConversationId &&
        generatedMedia.items.any { it.kind == GeneratedMediaKind.Music && it.id == activeMusic?.id } &&
        chatContentBounds?.let { viewport ->
          musicCardBounds?.let { card ->
            card.height <= 0 || card.bottom <= viewport.top + topClearancePx || card.top >= viewport.bottom - bottomClearancePx
          } ?: true
        } == true
    }
  }
  var stickyMusicHeightPx by remember { mutableIntStateOf(0) }
  val timelineHeaderClearance = headerClearance +
    (if (showStickyMusic) with(density) { stickyMusicHeightPx.toDp() } + 4.dp else 0.dp)
  val chatStarters = LocalChatStartersController.current
  val starterState = chatStarters?.state?.collectAsState()?.value ?: ChatStartersUiState()
  val starterGatewayId = connection.profile?.gatewayId?.takeIf(String::isNotBlank)
  val starterLocale = if (modelLanguage == "zh") "zh" else "en"
  val starterProjectId = connection.context?.project?.id?.takeIf(String::isNotBlank)
    ?: connection.projectChatOriginId?.takeIf(String::isNotBlank)
  val isEmptyForWelcome = !connection.historyLoading && !automationRunsLoading && timelineItems.isEmpty() && generatedCards.isEmpty() &&
    answeredSecrets.isEmpty() &&
    !connection.chatError &&
    connection.historyBefore == null && connection.activeRunId == null &&
    connection.liveText.isBlank() && connection.optimisticText.isBlank() && !showStagedProgress
  val isStarterEligible = chatStarters != null && starterGatewayId != null &&
    !isTaskChat(connection) && !connection.automationConfigurationChat && !isAutomationConversationRoute
  LaunchedEffect(isStarterEligible, starterGatewayId, starterProjectId, starterLocale, connection.selectedConversationId) {
    if (isStarterEligible) {
      chatStarters.ensureLoaded(starterGatewayId, starterLocale, starterProjectId)
    }
  }
  LaunchedEffect(connection.selectedConversationId, isEmptyForWelcome) {
    if (!isEmptyForWelcome) {
      chatStarters?.collapse()
    }
  }
  val currentOnActionsOpenChange by rememberUpdatedState(onActionsOpenChange)
  Box(modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).padding(insets)
    .onGloballyPositioned { if (it.isAttached) chatContentBounds = it.boundsInWindow() }
    .pointerInput(focusManager, keyboardController) {
      awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        currentOnActionsOpenChange(false)
        while (true) {
          val event = awaitPointerEvent(PointerEventPass.Final)
          if (event.changes.size != 1) break
          val change = event.changes.single()
          if (change.id != down.id || (change.position - down.position).getDistance() > viewConfiguration.touchSlop) break
          if (!change.pressed) {
            if (!change.isConsumed && change.uptimeMillis - down.uptimeMillis < viewConfiguration.longPressTimeoutMillis) {
              focusManager.clearFocus(force = true)
              keyboardController?.hide()
            }
            break
          }
        }
      }
    }.testTag("assistant-content-area")) {
  Column(modifier = Modifier.fillMaxSize().then(sidebarGesture)
    .padding(start = 16.dp, end = 16.dp, bottom = 16.dp),
    verticalArrangement = Arrangement.spacedBy(12.dp)) {
    if (connection.selectedConversationId == null) {
      Spacer(Modifier.height(headerClearance))
      if (connection.me.agentCreating || connection.restoringHomeChat) BrandLoadingPanel()
      else if (connection.me.agentError) {
        Text(stringResource(R.string.assistant_open_error), color = MaterialTheme.colorScheme.onSurfaceVariant)
        TextButton(onClick = onRetryHomeChat) { Text(stringResource(R.string.progress_refresh)) }
      }
      else Text(stringResource(R.string.assistant_choose_conversation), style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant)
    } else {
      if (statusIssue != null) Row(modifier = Modifier.fillMaxWidth().padding(top = timelineHeaderClearance),
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(statusIssue), modifier = Modifier.weight(1f),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 3)
        TextButton(onClick = retryStatus, modifier = Modifier.testTag("assistant-status-retry")) {
          Text(stringResource(R.string.progress_refresh))
        }
      }
      if (reader.state.error.isNotEmpty()) ComposerFeedback(
        stringResource(R.string.assistant_speech_error), reader::dismissError,
        Modifier.padding(top = if (statusIssue == null) timelineHeaderClearance else 0.dp)
          .testTag("assistant-read-aloud-error"), scopeKey = reader)
      val topBannerActive = statusIssue != null || reader.state.error.isNotEmpty()
      val contentTopClearance = if (topBannerActive) 0.dp else timelineHeaderClearance
      val showAutomationColdLoading = shouldShowAutomationColdLoading(
        isAutomationConversationRoute = isAutomationConversationRoute,
        historyLoading = connection.historyLoading,
        automationRunsLoading = automationRunsLoading,
      )
      if ((connection.historyLoading && timelineItems.isEmpty()) || showAutomationColdLoading) {
        Box(modifier = Modifier.weight(1f).padding(top = contentTopClearance)) { AssistantHistorySkeleton() }
      } else if (isEmptyForWelcome) {
        BoxWithConstraints(modifier = Modifier.weight(1f).fillMaxWidth()
          .nestedScroll(welcomeScrollKeyboardDismiss)
          .padding(ChatMessagePadding(bottomChromeInsets, contentTopClearance, 0.dp))
          .testTag("assistant-welcome-viewport")) {
          val viewportMaxHeight = maxHeight
          Column(modifier = Modifier.fillMaxSize()) {
            if (!isAssistantChat && connection.handoffFrom != null) {
              val handoffFrom = connection.handoffFrom
              val sourceAgent = connection.agents.firstOrNull { it.id == handoffFrom.agentId }
              val sourceLabel = sourceAgent?.let { agentDisplayName(it) }
                ?: handoffFrom.agentName?.takeIf(String::isNotBlank)
                ?: handoffFrom.agentId
              val isZh = modelLanguage == "zh"
              val headingText = when {
                handoffFrom.selectedCount > 0 -> if (isZh) "已承接来自 $sourceLabel 的 ${handoffFrom.selectedCount} 条上下文"
                  else "Carried ${handoffFrom.selectedCount} turns from $sourceLabel"
                !handoffFrom.name.isNullOrBlank() -> if (isZh) "承接自 $sourceLabel · ${handoffFrom.name}"
                  else "Context carried over from $sourceLabel · ${handoffFrom.name}"
                else -> if (isZh) "承接自 $sourceLabel 的对话上下文"
                  else "Context carried over from $sourceLabel"
              }
              Surface(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag("assistant-handoff-incoming"),
                shape = themedCorners(12),
                color = LocalChatColors.current.card,
              ) {
                Column(
                  modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                  verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                  Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                  ) {
                    Text(
                      headingText,
                      style = MaterialTheme.typography.labelLarge,
                      color = MaterialTheme.colorScheme.onSurface,
                      maxLines = 2,
                      overflow = TextOverflow.Ellipsis,
                      modifier = Modifier.weight(1f),
                    )
                    TextButton(
                      onClick = {
                        onOpenMessageTarget(ConversationTarget(
                          kind = "session",
                          id = handoffFrom.conversationId,
                          title = handoffFrom.name ?: sourceLabel,
                        ))
                      },
                      modifier = Modifier.testTag("assistant-handoff-open-source"),
                    ) {
                      Text(if (isZh) "查看原对话" else "Original chat", style = MaterialTheme.typography.labelMedium)
                    }
                  }
                  handoffFrom.contextPreview?.takeIf(String::isNotBlank)?.let { preview ->
                    Text(
                      preview,
                      style = MaterialTheme.typography.bodySmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                      maxLines = 2,
                      overflow = TextOverflow.Ellipsis,
                    )
                  }
                }
              }
            }
            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
          if (isAutomationConversationRoute) {
            Box(
              modifier = Modifier.fillMaxSize().padding(horizontal = 24.dp),
              contentAlignment = Alignment.Center,
            ) {
              Text(
                text = stringResource(R.string.automation_conversation_empty),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = androidx.compose.ui.text.style.TextAlign.Center,
              )
            }
          } else if (connection.automationConfigurationChat) AutomationConfigurationWelcome()
          else if (isStarterEligible) {
            val activeProjectTitle = connection.context?.project?.title?.takeIf(String::isNotBlank)
              ?: connection.projectWelcome?.projectName?.takeIf(String::isNotBlank)
            ChatStarterWelcomeView(
              viewportHeight = viewportMaxHeight,
              state = starterState,
              isZh = modelLanguage == "zh",
              projectTitle = activeProjectTitle,
              composerHasText = composerHasText,
              composerFocused = composerFocused,
              onExpandDeck = {
                focusManager.clearFocus(force = true)
                keyboardController?.hide()
                chatStarters.expand()
              },
            )
          } else {
            val activeAgentId = connection.selectedAgentId.ifBlank { selected?.agentId.orEmpty().ifBlank { connection.defaultAgentId } }
            val activeAgent = connection.agents.firstOrNull { it.id == activeAgentId }
            val activeAgentName = activeAgent?.let { agentDisplayName(it) } ?: activeAgentId.ifBlank { "Main" }
            val activeModel = connection.models.firstOrNull { it.id == connection.selectedModelId }
            val activeFastTier = activeModel?.fastServiceTier()
            val activeFastEnabled = activeFastTier != null && connection.serviceTier.isNotBlank() &&
              connection.serviceTier != "default" &&
              (connection.serviceTier == activeFastTier.id || activeModel.serviceTiers.any { it.id == connection.serviceTier })
            val activeModelSubtitle = chatModelSubtitle(
              modelName = activeModel?.localizedName(modelLanguage) ?: connection.selectedModelId.substringAfterLast('/'),
              thinkingMode = activeModel?.thinkingMode,
              thinkingLevel = connection.thinkingLevel,
              isFastEnabled = activeFastEnabled,
              isZh = modelLanguage == "zh",
            )
            val activeProjectTitle = connection.context?.project?.title?.takeIf(String::isNotBlank)
              ?: connection.projectWelcome?.projectName?.takeIf(String::isNotBlank)
            val isStandaloneDraft = selected?.isLocalDraft == true && !isAssistantChat &&
              !isTaskChat(connection) && connection.projectWelcome == null
            AssistantWelcome(viewportMaxHeight, if (connection.contextLoading || isAssistantChat) null else
              taskRecommendation(connection.taskWelcome) ?: projectRecommendation(connection.projectWelcome),
              assistantName = connection.me.agent?.displayName.takeIf { isAssistantChat },
              standaloneDraft = isStandaloneDraft,
              showQuickSetup = !isAssistantChat && !isTaskChat(connection) && !connection.automationConfigurationChat,
              agentAvatar = connection.agentAvatars[activeAgentId],
              agentAvatarRef = activeAgent?.avatar.orEmpty(),
              agentId = activeAgentId,
              agentName = activeAgentName,
              modelLabel = activeModelSubtitle,
              projectTitle = activeProjectTitle,
              isZh = modelLanguage == "zh",
              composerActive = composerFocused || composerHasText,
              onSelectAgent = { onAgentPickerOpenChange(true) },
              onSelectModel = { modelQuery = ""; modelPickerOpen = true; onReloadModels() },
              onSelectProject = {
                contextInitialMode = "projects"
                contextOpen = true
                onLoadContextPanel("projects", "", "")
              }) { prompt ->
              onActionsOpenChange(false)
              onComposerValueChange(TextFieldValue(prompt, selection = TextRange(prompt.length)))
              onFocusDraft()
            }
          }
            }
          }
        }
      } else {
        val timelineMotionAllowed = rememberMotionAllowed()
        val timelineRevealed = shouldRevealChatTimeline(
          positionedAtLatest = positionedAtLatest,
          timelineEmpty = timelineItems.isEmpty(),
        )
        val timelineAlpha by animateFloatAsState(
          targetValue = if (timelineRevealed) 1f else 0f,
          animationSpec = if (timelineRevealed) {
            tween(
              durationMillis = xopcMotionDuration(XopcMotionTokens.MicroMs, timelineMotionAllowed),
              easing = XopcMotionTokens.StandardEasing,
            )
          } else {
            snap()
          },
          label = "chat-timeline-reveal",
        )
        var timelineBoundsInRoot by remember { mutableStateOf<Rect?>(null) }
        Box(modifier = Modifier.weight(1f).fillMaxWidth()
          .onGloballyPositioned { if (it.isAttached) timelineBoundsInRoot = it.boundsInRoot() }) {
          val effectiveTimelineHeaderClearance = if (topBannerActive) 0.dp else timelineHeaderClearance
          val messageViewportBounds = timelineBoundsInRoot?.let { bounds ->
            val topPx = with(density) { effectiveTimelineHeaderClearance.toPx() }
            val extraBottomDp = (bottomChromeInsets.calculateBottomPadding() - insets.calculateBottomPadding())
              .coerceAtLeast(0.dp)
            val bottomPx = with(density) { extraBottomDp.toPx() }
            Rect(
              left = bounds.left,
              top = bounds.top + topPx,
              right = bounds.right,
              bottom = (bounds.bottom - bottomPx).coerceAtLeast(bounds.top + topPx),
            )
          }
          val replyAgentId = connection.selectedAgentId.ifBlank { selected?.agentId.orEmpty().ifBlank { connection.defaultAgentId } }
          val activeReplyAssistantName = connection.me.agent?.takeIf { isAssistantChat }?.displayName
            ?: connection.agents.firstOrNull { it.id == replyAgentId }?.let { agentDisplayName(it) }
          val suppressPlacementAnim = shouldSuppressTimelinePlacementAnimation(
            hasOlderAnchor = olderAnchor != null,
            historyLoadingOlder = connection.historyLoadingOlder,
            sending = connection.sending,
            activeRunId = connection.activeRunId,
            hasLiveText = connection.liveText.isNotEmpty(),
            showStagedProgress = showStagedProgress,
            showAssistantWaiting = showAssistantWaiting,
          )
          val latestJumpJob by rememberUpdatedState(jumpJob)
          val latestFollowBottom by rememberUpdatedState(followBottom)
          val loadConversationMedia: suspend (ConversationMedia) -> ByteArray = remember(onLoadMessageMedia, selectedMessageConversationId) {
            { media -> onLoadMessageMedia(selectedMessageConversationId, media) }
          }
          val loadConversationPlaybackUrl: (suspend (ConversationMedia) -> String?)? = remember(messageMediaStreaming, selectedMessageConversationId) {
            messageMediaStreaming?.let { access -> { media -> access.playbackUrl(selectedMessageConversationId, media) } }
          }
          val openConversationPreview: (ConversationMedia, List<ConversationMedia>) -> Unit = remember(selectedMessageConversationId) {
            { media, gallery -> previewRequest = MessagePreviewRequest(selectedMessageConversationId, media, gallery) }
          }
          val trackMusicBounds = musicPlaying && activeMusic?.conversationId == selectedMessageConversationId
          LazyColumn(modifier = Modifier.fillMaxSize().graphicsLayer { alpha = timelineAlpha }.testTag("assistant-message-list")
            .pointerInput(messageListState, scrollDirectionTracker) {
              awaitEachGesture {
                val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
                val latest = latestConnection
                if (latestFollowBottom && shouldPauseAutoFollowOnTouchDown(
                    activeRunId = latest.activeRunId,
                    sending = latest.sending,
                    hasLiveMessages = latest.liveMessages.isNotEmpty(),
                  )) {
                  followBottom = false
                  userScrolledTowardLatest = false
                  scrollDirectionTracker.reset()
                }
                val flingTapGuardActive = messageListState.isScrollInProgress && !messageDraggedState.value &&
                  latestJumpJob == null && !latestFollowBottom
                if (!flingTapGuardActive) return@awaitEachGesture
                // Let down propagate so LazyColumn halts the fling and drag continuation still works;
                // only swallow the pointer-up if it was a stationary tap stopping the fling.
                while (true) {
                  val event = awaitPointerEvent(PointerEventPass.Initial)
                  val change = event.changes.firstOrNull { it.id == down.id } ?: break
                  if ((change.position - down.position).getDistance() > viewConfiguration.touchSlop) break
                  if (!change.pressed) {
                    change.consume()
                    break
                  }
                }
              }
            }
            .nestedScroll(messageScrollDirection),
            state = messageListState,
            contentPadding = ChatMessagePadding(bottomChromeInsets, effectiveTimelineHeaderClearance, bottomGap),
            verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.Top)) {
        if (!isAssistantChat && connection.handoffFrom != null) {
          val handoffFrom = connection.handoffFrom
          item(key = "assistant-handoff-incoming") {
            val sourceAgent = connection.agents.firstOrNull { it.id == handoffFrom.agentId }
            val sourceLabel = sourceAgent?.let { agentDisplayName(it) }
              ?: handoffFrom.agentName?.takeIf(String::isNotBlank)
              ?: handoffFrom.agentId
            val isZh = modelLanguage == "zh"
            val summaryText = if (!handoffFrom.name.isNullOrBlank()) {
              if (isZh) "承接自 $sourceLabel · ${handoffFrom.name}" else "Context carried over from $sourceLabel · ${handoffFrom.name}"
            } else {
              if (isZh) "承接自 $sourceLabel 的对话上下文" else "Context carried over from $sourceLabel"
            }
            Surface(
              modifier = Modifier.fillMaxWidth().testTag("assistant-handoff-incoming"),
              shape = themedCorners(12),
              color = LocalChatColors.current.card,
            ) {
              Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                Text(
                  summaryText,
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  maxLines = 2,
                  overflow = TextOverflow.Ellipsis,
                  modifier = Modifier.weight(1f),
                )
                TextButton(
                  onClick = {
                    onOpenMessageTarget(ConversationTarget(
                      kind = "session",
                      id = handoffFrom.conversationId,
                      title = handoffFrom.name ?: sourceLabel,
                    ))
                  },
                  modifier = Modifier.testTag("assistant-handoff-open-source"),
                ) {
                  Text(if (isZh) "查看原对话" else "Original chat", style = MaterialTheme.typography.labelMedium)
                }
              }
            }
          }
        }
        if (connection.historyBefore != null) item(key = "assistant-older") {
          Box(
            modifier = Modifier.fillMaxWidth().heightIn(min = 36.dp).testTag("assistant-load-older"),
            contentAlignment = Alignment.Center,
          ) {
            if (connection.historyOlderError) {
              TextButton(onClick = { triggerLoadOlderHistory() }) {
                Text(stringResource(R.string.assistant_older_retry))
              }
            } else {
              BrandLoadingIndicator(extent = 20.dp)
            }
          }
        }
        val latestMessageId = displayMessages.lastOrNull {
          it.role == "user" || it.role == "assistant"
        }?.id
        val lastTimelineKey = timelineItems.lastOrNull()?.key
        items(
          timelineItems,
          key = { it.key },
          contentType = { entry ->
            when (entry) {
              is AutomationTimelineEntry.RunEntry -> "automation-run"
              is AutomationTimelineEntry.ChatEntry -> entry.message.role
              is AutomationTimelineEntry.BrowserEntry.Input -> "browser-input-form"
              is AutomationTimelineEntry.BrowserEntry.Takeover -> "browser-takeover"
            }
          },
        ) { entry ->
          val tailMeasurement = if (entry.key == lastTimelineKey) {
            Modifier.onSizeChanged { timelineTailHeight = it.height }
          } else Modifier
          when (entry) {
            is AutomationTimelineEntry.BrowserEntry.Input -> BrowserInputCard(entry.form, tailMeasurement)
            is AutomationTimelineEntry.BrowserEntry.Takeover -> BrowserTakeoverCard(entry.takeover, tailMeasurement)
            is AutomationTimelineEntry.RunEntry -> {
              val run = entry.run
              AutomationRunTimelineEntry(
                run = run,
                automationName = automationItem?.name.orEmpty(),
                readOnly = false,
                actionBusy = automationRunActionBusy,
                onOpenSheet = { onOpenAutomationSheet?.invoke(null) },
                onOpenDiagnostics = { onOpenAutomationSheet?.invoke(run.id) },
                onCopyText = onCopyMessageText,
                onRepairWithAda = onRepairAutomationRun?.let { handler -> { handler(run) } },
                onCancelRun = { onCancelAutomationRun?.invoke(run.id) },
                onRerun = { onRerunAutomationRun?.invoke(run.id) },
                modifier = tailMeasurement,
              )
            }
            is AutomationTimelineEntry.ChatEntry -> {
          val index = entry.index
          val message = entry.message
          val isLive = message.sourceIds.any(liveMessageIds::contains)
          val isStreamingMessage = !message.answerConfirmed || (connection.activeRunId != null && isLive && message.role == "assistant")
          val isFailedMessage = message.role == "user" && message.id in failedQueuedIds
          val messageQuotable = isMessageQuotable(message, isStreaming = isStreamingMessage, isFailed = isFailedMessage)
          val swipeReplyEnabled = messageQuotable &&
            textSelectionRequest == null &&
            inlineSelectingMessageId == null &&
            messageActionsId == null &&
            !connection.isConversationDeleting(connection.selectedConversationId)
          val timeSeparator = ChatTimeFormatter.separatorLabel(index, timestampNowMs, locale, is24Hour = is24HourFormat) {
            displayMessages[it].timestampMs
          }
          val animatePlacement = shouldAnimateTimelinePlacement(
            motionAllowed = timelineMotionAllowed,
            followBottom = followBottom,
            suppressPlacementAnim = suppressPlacementAnim,
          )
          val animateFade = shouldAnimateTimelineFade(
            motionAllowed = timelineMotionAllowed,
            followBottom = followBottom,
            suppressPlacementAnim = suppressPlacementAnim,
            isLive = isLive,
          )
          val itemMotionModifier = if (animatePlacement || animateFade) {
            Modifier.animateItem(
              fadeInSpec = if (animateFade) tween(XopcMotionTokens.MicroMs, easing = XopcMotionTokens.StandardEasing) else null,
              fadeOutSpec = if (animateFade) tween(XopcMotionTokens.MicroMs, easing = XopcMotionTokens.StandardEasing) else null,
              placementSpec = if (animatePlacement) tween(XopcMotionTokens.StandardMs, easing = XopcMotionTokens.StandardEasing) else null,
            )
          } else Modifier
          Column(itemMotionModifier.then(tailMeasurement).then(if (isLive) Modifier.testTag("assistant-live-output") else Modifier)) {
          if (timeSeparator != null) {
            ChatTimeSeparator(
              label = timeSeparator,
              messageId = message.id,
              topPadding = if (index == 0) 0.dp else 4.dp,
            )
          }
          if (message.role == "assistant" && message.memoryReceipts.isNotEmpty()) {
            MemoryReceiptPillsRow(
              receipts = message.memoryReceipts,
              repository = memoryRepository,
              onOpenDoc = onOpenMemoryDoc,
            )
          }
          SwipeToReplyRow(
            messageId = message.renderId,
            enabled = swipeReplyEnabled,
            onReply = {
              onQuoteMessage(buildMessageReplyTo(message, activeReplyAssistantName))
            },
          ) {
          val canStopThisMessageRun = !isAssistantChat && connection.activeRunId != null && !connection.stoppingRun &&
            message.role == "assistant" && message.turnId == connection.activeRunId
          val canOpenMessageActions = message.text.isNotBlank() ||
            (message.id in historyMessageIds && message.role == "assistant") ||
            messageQuotable ||
            canStopThisMessageRun
          if (messageActionsId == message.id && !canOpenMessageActions) {
            LaunchedEffect(message.id) { messageActionsId = null }
          }
          CompositionLocalProvider(LocalChatMessageViewportBounds provides messageViewportBounds) {
          ChatMessageCard(message, onReading = {
            val latest = latestConnection
            if (shouldPauseAutoFollowOnTouchDown(
                activeRunId = latest.activeRunId,
                sending = latest.sending,
                hasLiveMessages = latest.liveMessages.isNotEmpty(),
              )) {
              followBottom = false
              userScrolledTowardLatest = false
            }
          },
            streaming = connection.activeRunId != null && isLive,
            actionsEnabled = canOpenMessageActions,
            onMore = {
              messageActionsId = message.id
            },
            selectingText = false,
            onEndSelection = {},
            onDismissMenu = { messageActionsId = null },
            menuContent = if (canOpenMessageActions) {
              messageActionsId?.takeIf { it == message.id }
                ?.let { id -> displayMessages.firstOrNull { it.id == id } }?.let { actionsMessage ->
              {
                val canStopThisRun = !isAssistantChat && connection.activeRunId != null && !connection.stoppingRun &&
                  actionsMessage.role == "assistant" && actionsMessage.turnId == connection.activeRunId
                val isPersistedMessage = actionsMessage.id in historyMessageIds
                val actionStreaming = !actionsMessage.answerConfirmed ||
                  (connection.activeRunId != null && actionsMessage.sourceIds.any(liveMessageIds::contains) && actionsMessage.role == "assistant")
                val actionFailed = actionsMessage.role == "user" && actionsMessage.id in failedQueuedIds
                val quotable = isMessageQuotable(actionsMessage, isStreaming = actionStreaming, isFailed = actionFailed)
                val hasAnyText = actionsMessage.text.isNotBlank()
                val hasText = isPersistedMessage && hasAnyText
                val codeText = remember(actionsMessage.text) { if (isPersistedMessage) extractMarkdownCodeBlocks(actionsMessage.text) else "" }

                val quickActions = buildList {
                  if (hasAnyText) {
                    add(
                      ChatMessageQuickAction(
                        id = "copy",
                        label = R.string.assistant_copy,
                        icon = R.drawable.message_copy,
                      ) {
                        messageActionsId = null
                        onCopyMessageText(actionsMessage.text)
                      },
                    )
                  }
                  if (isPersistedMessage && actionsMessage.role == "assistant" && hasText &&
                    actionsMessage.media.none { it.mimeType.startsWith("audio/") } &&
                    reader.state.phase != "loading") {
                    val phase = if (reader.state.sourceId == actionsMessage.id) reader.state.phase else "idle"
                    val label = when (phase) {
                      "playing" -> R.string.assistant_pause
                      "paused" -> R.string.assistant_resume
                      else -> R.string.assistant_read_aloud
                    }
                    add(
                      ChatMessageQuickAction(
                        id = "read-aloud",
                        label = label,
                        icon = if (phase == "playing") R.drawable.message_pause else R.drawable.action_speaker,
                        active = phase == "playing" || phase == "paused",
                      ) {
                        messageActionsId = null
                        if (phase == "playing" || phase == "paused") reader.toggle()
                        else speechChat?.let { chat ->
                          generatedMedia.presentedVideo = null
                          reader.showConversation(chat, speechReplies, speechLanguage, !voiceBusy, speechRowIds)
                          reader.readFrom(chat, ChatSpeechReply(actionsMessage.id, actionsMessage.text))
                        }
                      },
                    )
                  }
                  if (quotable) {
                    add(
                      ChatMessageQuickAction(
                        id = "reply",
                        label = R.string.assistant_reply,
                        icon = R.drawable.message_reply,
                      ) {
                        messageActionsId = null
                        onQuoteMessage(buildMessageReplyTo(actionsMessage, activeReplyAssistantName))
                      },
                    )
                  }
                  if (hasText && onAskInSideChat != null && actionsMessage.role == "assistant") {
                    add(
                      ChatMessageQuickAction(
                        id = "side-chat",
                        label = R.string.side_chat_ask_action,
                        icon = R.drawable.chat_dock_conversations,
                      ) {
                        messageActionsId = null
                        onAskInSideChat(actionsMessage.text, actionsMessage.id)
                      },
                    )
                  }
                  val canReuseMessage = !connection.sending && connection.pendingInput == null &&
                    !connection.attachmentLoading && connection.draftAttachments.isEmpty() && connection.draftRefs.isEmpty()
                  if (actionsMessage.role == "user" && hasText && actionsMessage.text.length <= 32_000 &&
                    !actionsMessage.hasNonTextContent && canReuseMessage) {
                    add(
                      ChatMessageQuickAction(
                        id = "reuse",
                        label = R.string.assistant_reuse,
                        icon = android.R.drawable.ic_menu_edit,
                      ) {
                        if (onReuseMessage(actionsMessage.id)) {
                          messageActionsId = null
                          onActionsOpenChange(false)
                          onFocusDraft()
                        }
                      },
                    )
                  }
                }

                val hasListItems = hasAnyText || (isPersistedMessage && actionsMessage.role == "assistant")
                ChatMessagePopoverQuickRow(quickActions)
                if (quickActions.isNotEmpty() && hasListItems) {
                  ChatMessagePopoverDivider()
                }

                if (hasAnyText) {
                  ChatMessagePopoverListItem(
                    label = R.string.assistant_select_text,
                    icon = R.drawable.message_select_text,
                    id = "select-text",
                  ) {
                    messageActionsId = null
                    textSelectionRequest = ChatTextSelectionRequest(
                      text = actionsMessage.text,
                      messageId = actionsMessage.id,
                      allowSideChat = isPersistedMessage && actionsMessage.role == "assistant",
                    )
                  }
                }
                if (isPersistedMessage && actionsMessage.role == "assistant") {
                  if (hasText && connection.savingMessageNoteId == null) {
                    ChatMessagePopoverListItem(
                      label = R.string.assistant_save_note,
                      icon = R.drawable.message_bookmark,
                      id = "save-note",
                    ) {
                      messageActionsId = null
                      onSaveMessageAsNote(actionsMessage.id)
                    }
                  }
                  val assistantIndex = connection.messages.indexOfFirst { it.id == actionsMessage.id }
                  val source = connection.messages.take(assistantIndex.coerceAtLeast(0)).lastOrNull { it.role == "user" }
                  val canRegenerate = source != null && source.text.isNotBlank() && !source.hasNonTextContent &&
                    connection.activeRunId == null && !connection.sending && connection.pendingInput == null &&
                    connection.realtimeStatus == "connected"
                  if (canRegenerate) {
                    ChatMessagePopoverListItem(
                      label = R.string.assistant_regenerate,
                      icon = R.drawable.action_refresh,
                      id = "regenerate",
                    ) {
                      if (onRegenerateMessage(actionsMessage.id)) messageActionsId = null
                    }
                  }
                  if (hasText) {
                    ChatMessagePopoverListItem(
                      label = R.string.conversations_share,
                      icon = R.drawable.message_share,
                      id = "share",
                    ) {
                      messageActionsId = null
                      shareMessageText(context, actionsMessage.text)
                    }
                  }
                  if (!actionsMessage.turnId.isNullOrBlank() && memoryRepository != null) {
                    ChatMessagePopoverListItem(
                      label = R.string.assistant_memory_references,
                      icon = R.drawable.more_profile,
                      id = "memory-refs",
                    ) {
                      messageActionsId = null
                      memoryReferencesTurnId = actionsMessage.turnId
                    }
                  }
                  ChatMessagePopoverListItem(
                    label = R.string.assistant_message_detail,
                    icon = R.drawable.tab_notes,
                    id = "detail",
                  ) {
                    messageActionsId = null
                    messageDetailId = actionsMessage.id
                  }
                  if (codeText.isNotEmpty()) {
                    ChatMessagePopoverListItem(
                      label = R.string.assistant_copy_code,
                      icon = R.drawable.message_copy,
                      id = "copy-code",
                    ) {
                      messageActionsId = null
                      onCopyMessageText(codeText)
                    }
                  }
                }
                if (canStopThisRun) {
                  if (quickActions.isNotEmpty() || hasListItems) {
                    XopcMenuDangerSeparator()
                  }
                  ChatMessagePopoverListItem(
                    label = R.string.assistant_stop,
                    icon = R.drawable.action_close,
                    id = "stop-run",
                    destructive = true,
                  ) {
                    messageActionsId = null
                    onStopRun()
                  }
                }
              }
            }
            } else null,
            onOpenTarget = onOpenMessageTarget,
            onOpenPreview = openConversationPreview, onOpenLink = openLink, onCopy = onCopyMessageText,
            previewEligible = messagePreviewEligible(
              collapseLongMessages = ai.xopc.mobile.theme.LocalChatDisplayPreferences.current.collapseLongMessages,
              messageId = message.id,
              latestMessageId = latestMessageId,
              isPersisted = message.id in historyMessageIds,
            ),
            onViewMore = { messageDetailId = message.id },
            revealAnswer = connection.liveMessages.any { it.answerConfirmed && !it.conversationSurface && it.id in message.sourceIds },
            loadMedia = loadConversationMedia,
            loadPlaybackUrl = loadConversationPlaybackUrl,
            chatScheduleState = connection.chatScheduleState,
            chatScheduleBusy = connection.chatScheduleBusy,
            onActivateScheduleDraft = onActivateChatScheduleDraft,
            onCancelScheduleDraft = onCancelChatScheduleDraft,
            onEditScheduleProposal = { prefill ->
              onOpenScheduleSheet(
                ChatScheduleSheetRequest(
                  conversationId = selectedMessageConversationId,
                  initialTab = "setup",
                  prefill = prefill,
                ),
              )
            },
            onJumpToMessage = handleJumpToMessage,
            onInlineSelectionActiveChange = { active ->
              if (active) {
                inlineSelectingMessageId = message.id
                val latest = latestConnection
                if (latest.activeRunId != null || latest.sending) {
                  followBottom = false
                  userScrolledTowardLatest = false
                }
              } else if (inlineSelectingMessageId == message.id) {
                inlineSelectingMessageId = null
              }
            },
            onInlineAskInSideChat = if (message.role == "assistant" && message.id in historyMessageIds &&
              onAskInSideChat != null) {
              { snippet -> onAskInSideChat(snippet, message.id) }
            } else null,
            onQuickReply = if (messageQuotable) {
              { onQuoteMessage(buildMessageReplyTo(message, activeReplyAssistantName)) }
            } else null,
            onQuickSideChat = if (message.role == "assistant" && message.id in historyMessageIds &&
              message.text.isNotBlank() && onAskInSideChat != null) {
              { onAskInSideChat(message.text, message.id) }
            } else null,
            onQuickReadAloud = if (message.role == "assistant" && message.id in historyMessageIds &&
              message.text.isNotBlank() && message.media.none { it.mimeType.startsWith("audio/") }) {
              {
                val phase = if (reader.state.sourceId == message.id) reader.state.phase else "idle"
                if (phase == "playing" || phase == "paused") {
                  reader.toggle()
                } else {
                  speechChat?.let { chat ->
                    generatedMedia.presentedVideo = null
                    reader.showConversation(chat, speechReplies, speechLanguage, !voiceBusy, speechRowIds)
                    reader.readFrom(chat, ChatSpeechReply(message.id, message.text))
                  }
                }
              }
            } else null,
            readAloudPhase = if (reader.state.sourceId == message.id) reader.state.phase else "idle",
            isReadingAloud = reader.state.sourceId == message.id && reader.state.phase == "playing",
            canReadAloud = reader.state.phase != "loading",
            dismissKeyboardIfNeeded = {
              if (imeVisible) {
                focusManager.clearFocus(force = true)
                keyboardController?.hide()
                true
              } else {
                false
              }
            },
            highlighted = highlightedMessageRenderId == message.renderId,
            highlightRevision = highlightRevision,
            fallbackReplyAuthor = activeReplyAssistantName)
          }
          }
            if (message.role == "user" && message.id in failedQueuedIds) {
              Row(
                modifier = Modifier.fillMaxWidth().padding(top = 2.dp),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Text(
                  stringResource(R.string.assistant_unsent),
                  style = MaterialTheme.typography.labelSmall,
                  color = MaterialTheme.colorScheme.error,
                )
                TextButton(
                  onClick = { onRetryQueuedInput(message.id) },
                  contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                  modifier = Modifier.testTag("message-retry-${message.id}"),
                ) {
                  Text(stringResource(R.string.assistant_retry), style = MaterialTheme.typography.labelSmall)
                }
              }
            }
            generatedCards[message.renderId]?.let { cards ->
              GeneratedMediaRows(
                cards, generatedMedia.submitting || mediaRunActive, generatedMedia.failedDraftId,
                playGeneratedMedia, confirmGeneratedMedia, selectedMessageConversationId, activeMusic, openGeneratedMedia,
              ) { if (trackMusicBounds) musicCardBounds = it }
            }
          }
            }
          }
        }
        generatedCards[""]?.let { cards ->
          item(key = "generated-media-unanchored") {
            GeneratedMediaRows(
              cards, generatedMedia.submitting || mediaRunActive, generatedMedia.failedDraftId,
              playGeneratedMedia, confirmGeneratedMedia, selectedMessageConversationId, activeMusic, openGeneratedMedia,
            ) { if (trackMusicBounds) musicCardBounds = it }
          }
        }
        if (showStagedProgress) {
          item(key = "assistant-waiting") {
            val activeAgent = connection.agents.firstOrNull { it.id == connection.selectedAgentId }
            val activeAgentId = activeAgent?.id ?: connection.selectedAgentId
            val activeAgentName = activeAgent?.let { agentDisplayName(it) } ?: activeAgentId
            val activeAssistantAppearance = connection.me.agent?.appearance ?: "loopi"
            LiveExecutionStatusBar(
              isAssistantChat = false,
              progress = connection.runProgress,
              connected = connection.realtimeStatus == "connected",
              paused = connection.clarification != null || connection.activeSecretRequest != null,
              assistantAvatar = connection.me.agentAvatar,
              assistantAppearance = activeAssistantAppearance,
              assistantAvatarLoading = connection.me.agentAvatarLoading,
              agentAvatar = connection.agentAvatars[activeAgentId],
              agentAvatarReference = activeAgent?.avatar.orEmpty(),
              agentId = activeAgentId,
              agentDisplayName = activeAgentName,
            )
          }
        } else if (showAssistantWaiting) {
          item(key = "assistant-waiting") {
            AdaThinkingBubble(
              connected = connection.realtimeStatus == "connected",
            )
          }
        }
        items(answeredSecrets, key = { "secret-request-${it.requestId}" }) { secretRequest ->
          SecretRequestCard(
            request = secretRequest,
            submitting = false,
            error = null,
            onRespond = { _, _ -> false },
            modifier = Modifier.fillMaxWidth(),
          )
        }
        if (!isAssistantChat && connection.handoffs.isNotEmpty()) {
          val latestHandoff = connection.handoffs.last()
          item(key = "assistant-handoff-outgoing") {
            val targetAgent = connection.agents.firstOrNull { it.id == latestHandoff.targetAgentId }
            val targetLabel = targetAgent?.let { agentDisplayName(it) }
              ?: latestHandoff.targetAgentName?.takeIf(String::isNotBlank)
              ?: latestHandoff.targetAgentId
            val isZh = modelLanguage == "zh"
            Surface(
              modifier = Modifier.fillMaxWidth().testTag("assistant-handoff-outgoing"),
              shape = themedCorners(12),
              color = LocalChatColors.current.card,
            ) {
              Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                Text(
                  if (isZh) "已携上下文转交至 $targetLabel 继续推进" else "Continued with $targetLabel in a linked session",
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  maxLines = 2,
                  overflow = TextOverflow.Ellipsis,
                  modifier = Modifier.weight(1f),
                )
                TextButton(
                  onClick = {
                    onOpenMessageTarget(ConversationTarget(
                      kind = "session",
                      id = latestHandoff.conversationId,
                      title = targetLabel,
                    ))
                  },
                  modifier = Modifier.testTag("assistant-handoff-open-target"),
                ) {
                  Text(if (isZh) "打开会话" else "Open session", style = MaterialTheme.typography.labelMedium)
                }
              }
            }
          }
        }
        activeNextTurnSuggestion?.let { suggestion ->
          item(key = "assistant-next-turn-suggestion") {
            val sendLabel = stringResource(R.string.assistant_send_suggestion, suggestion.prompt)
            val sendEnabled = !connection.sending && !connection.attachmentLoading &&
              !connection.taskScopeLoading && connection.draftModelReady &&
              connection.realtimeStatus == "connected" &&
              !connection.isConversationDeleting(connection.selectedConversationId)
            Row(modifier = Modifier.fillMaxWidth()) {
              Surface(
                onClick = {
                  focusManager.clearFocus(force = true)
                  keyboardController?.hide()
                  onSendSuggestion(suggestion.id)
                },
                enabled = sendEnabled,
                shape = themedCorners(16),
                color = LocalChatColors.current.card,
                modifier = Modifier
                  .widthIn(max = 320.dp)
                  .heightIn(min = 44.dp)
                  .semantics { contentDescription = sendLabel }
                  .testTag("assistant-next-turn-suggestion"),
              ) {
                Row(
                  modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                  Text(
                    suggestion.prompt,
                    modifier = Modifier.weight(1f, fill = false).clearAndSetSemantics {},
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                  )
                  Text(
                    "↗",
                    modifier = Modifier.clearAndSetSemantics {},
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.primary,
                  )
                }
              }
            }
          }
        }
        item(key = "assistant-latest") { Spacer(Modifier.height(1.dp)) }
      }
          if (timelineAlpha < 1f) {
            Box(modifier = Modifier.fillMaxSize().padding(top = effectiveTimelineHeaderClearance).graphicsLayer { alpha = 1f - timelineAlpha }) {
              AssistantHistorySkeleton()
            }
          }
        }
      }
    }
  }
    if (showStickyMusic && activeMusic != null) {
      MusicMiniPlayer(activeMusic, onExpandMusic,
        Modifier.align(Alignment.TopCenter).padding(top = headerClearance + 4.dp, start = 12.dp, end = 12.dp)
          .onSizeChanged { stickyMusicHeightPx = it.height }, sticky = true)
    }
    val canvas = MaterialTheme.colorScheme.background
    Box(Modifier.align(Alignment.TopCenter).fillMaxWidth().height(chatTopInset)
      .background(canvas)
      .testTag("chat-status-bar-background"))
    if (automationHeader != null) {
      Box(
        modifier = Modifier
          .align(Alignment.TopCenter)
          .fillMaxWidth()
          .onSizeChanged { headerHeightPx = it.height },
      ) {
        automationHeader()
      }
    } else if (scopedHeader) {
      val headerFill = LocalChatColors.current.card
      Surface(
        color = canvas,
        modifier = Modifier.align(Alignment.TopCenter).fillMaxWidth()
          .onSizeChanged { headerHeightPx = it.height },
      ) {
        Row(Modifier.fillMaxWidth()
          .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top))
          .padding(horizontal = 12.dp, vertical = 8.dp).testTag("chat-floating-header"),
          verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          IconButton(onClick = onCloseAutomationConfiguration,
            modifier = Modifier.size(44.dp).testTag("automation-configuration-close"),
            colors = IconButtonDefaults.iconButtonColors(
              containerColor = headerFill,
              disabledContainerColor = headerFill,
            )) {
            Icon(painterResource(R.drawable.action_chevron_left), stringResource(R.string.progress_back))
          }
          Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            Text(stringResource(R.string.automation_setup_title),
              modifier = Modifier.background(headerFill, themedCorners(16))
                .padding(horizontal = 12.dp, vertical = 8.dp),
              style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
          }
          val scopedBrowserStatus = LocalBrowserPreviewStatus.current
          LocalBrowserPreviewOpen.current?.let { openPreview ->
            BrowserPreviewHeaderButton(
              onClick = openPreview,
              needsUser = scopedBrowserStatus?.status == "needs_user",
              pillColor = headerFill,
              modifier = Modifier.size(44.dp),
            )
          }
          ChatContinuousReadButton(
            state = reader.state,
            enabled = canToggleContinuousRead,
            searchOpen = messageSearchOpen,
            pillColor = headerFill,
            onToggleContinuous = toggleContinuousRead,
            onTogglePlayback = reader::toggle,
            onStopPlayback = { reader.stop() },
          )
        }
      }
    } else if (!taskHeader) {
      val assistant = connection.me.agent?.takeIf { it.state == "ready" &&
        it.conversationId == connection.selectedConversationId }
      val headerAgentId = connection.selectedAgentId.ifBlank { selected?.agentId.orEmpty().ifBlank { connection.defaultAgentId } }
      val headerAgent = connection.agents.firstOrNull { it.id == headerAgentId }
      val headerAgentName = headerAgent?.let { agentDisplayName(it) } ?: headerAgentId.ifBlank { "Main" }
      val selectedModelKey = connection.selectedModelId.trim()
      val headerModel = connection.models.firstOrNull { it.id == selectedModelKey }
        ?: connection.models.filter { selectedModelKey.isNotEmpty() && it.id.endsWith("/$selectedModelKey") }
          .singleOrNull()
      val headerFastTier = headerModel?.fastServiceTier()
      val headerFastEnabled = headerFastTier != null && connection.serviceTier.isNotBlank() &&
        connection.serviceTier != "default" &&
        (connection.serviceTier == headerFastTier.id || headerModel.serviceTiers.any { it.id == connection.serviceTier })
      val headerModelParts = chatModelSubtitleParts(
        modelName = headerModel?.localizedName(modelLanguage) ?: connection.selectedModelId.substringAfterLast('/'),
        thinkingMode = headerModel?.thinkingMode,
        thinkingLevel = connection.thinkingLevel,
        isFastEnabled = headerFastEnabled,
        isZh = modelLanguage == "zh",
      )
      val headerPillColor = floatingPillSurfaceColor(MaterialTheme.colorScheme)
      if (assistant != null) {
        Column(Modifier.align(Alignment.TopCenter).fillMaxWidth()
          .onSizeChanged { headerHeightPx = it.height }
          .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top))
          .padding(horizontal = 12.dp, vertical = 8.dp).testTag("chat-floating-header"),
          horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.spacedBy(6.dp)) {
          val headerButtonColors = IconButtonDefaults.iconButtonColors(
            containerColor = headerPillColor,
            disabledContainerColor = headerPillColor,
          )
          Box(Modifier.fillMaxWidth().height(64.dp)) {
            Row(Modifier.align(Alignment.TopStart), horizontalArrangement = Arrangement.spacedBy(XopcDesignTokens.ItemGap)) {
              if (onCloseProjectChat != null) IconButton(onClick = onCloseProjectChat,
                modifier = Modifier.size(44.dp).testTag("project-chat-close"),
                colors = headerButtonColors) {
                Icon(painterResource(R.drawable.action_chevron_left), stringResource(R.string.progress_back))
              }
              if (onBackFromChat != null) IconButton(onClick = onBackFromChat,
                modifier = Modifier.size(44.dp).testTag("session-chat-back"),
                colors = headerButtonColors) {
                Icon(painterResource(R.drawable.action_chevron_left), stringResource(R.string.progress_back))
              } else IconButton(onClick = onOpenSidebar,
                modifier = Modifier.size(44.dp).testTag("chat-header-sidebar"),
                colors = headerButtonColors) {
                Icon(painterResource(R.drawable.action_menu), stringResource(R.string.chat_open_drawer), Modifier.size(22.dp))
              }
            }
            IconButton(onClick = onOpenAssistantOverview,
              modifier = Modifier.align(Alignment.TopCenter).size(62.dp).semantics {
                contentDescription = assistantOverviewLabel
              }.testTag("chat-assistant-overview"),
              colors = headerButtonColors) {
              AssistantAvatar(connection.me.agentAvatar, assistant.appearance, 62.dp,
                active = !messageSearchOpen, loading = connection.me.agentAvatarLoading)
            }
            Row(Modifier.align(Alignment.TopEnd),
              horizontalArrangement = Arrangement.spacedBy(XopcDesignTokens.ItemGap),
              verticalAlignment = Alignment.CenterVertically) {
              val browserPreviewStatus = LocalBrowserPreviewStatus.current
              LocalBrowserPreviewOpen.current?.let { openPreview ->
                BrowserPreviewHeaderButton(
                  onClick = openPreview,
                  needsUser = browserPreviewStatus?.status == "needs_user",
                  pillColor = headerPillColor,
                  modifier = Modifier.size(44.dp),
                )
              }
              IconButton(onClick = {
                focusManager.clearFocus()
                keyboardController?.hide()
                onStartVoiceCall()
              }, enabled = canStartVoiceCall,
                modifier = Modifier.size(44.dp).testTag("chat-header-voice-call"),
                colors = headerButtonColors) {
                Icon(painterResource(R.drawable.action_call),
                  stringResource(R.string.assistant_action_voice_natural), Modifier.size(21.dp))
              }
              ChatContinuousReadButton(
                state = reader.state,
                enabled = canToggleContinuousRead,
                searchOpen = messageSearchOpen,
                pillColor = headerPillColor,
                onToggleContinuous = toggleContinuousRead,
                onTogglePlayback = reader::toggle,
                onStopPlayback = { reader.stop() },
              )
            }
          }
          AssistantChatActivityBar(
            access = assistantOverviewAccess,
            conversationId = assistant.conversationId,
            displayName = assistant.displayName,
            active = isActive && !messageSearchOpen && !connection.chatError,
            refreshKey = Pair(connection.activeRunId, connection.messages.size),
            onOpenAttention = { onOpenMessageTarget(ConversationTarget("tasks", "", "")) },
            onOpenTask = onOpenAssistantTask,
          )
        }
      } else {
        Column(Modifier.align(Alignment.TopCenter).fillMaxWidth()
          .onSizeChanged { headerHeightPx = it.height }
          .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top))
          .padding(horizontal = 12.dp, vertical = 8.dp).testTag("chat-floating-header"),
          horizontalAlignment = Alignment.Start) {
          val resolvedTitle = selected?.title?.takeIf { it.isNotBlank() && !selected.isLocalDraft }
            ?: sessionTitleOverride?.takeIf { it.isNotBlank() }
          val headerIdentity = chatHeaderIdentity(
            conversationTitle = resolvedTitle,
            isDraft = selected?.isLocalDraft == true || resolvedTitle == null,
            agentId = headerAgentId,
            defaultAgentId = connection.defaultAgentId,
            agentName = headerAgentName,
            runtimeBadge = headerAgent?.externalRuntimeBadge,
            modelParts = headerModelParts,
            isZh = modelLanguage == "zh",
          )
          val headerButtonColors = IconButtonDefaults.iconButtonColors(
            containerColor = headerPillColor,
            disabledContainerColor = headerPillColor,
          )
          ChatHeaderBar(
            leading = {
              Row(horizontalArrangement = Arrangement.spacedBy(XopcDesignTokens.ItemGap), verticalAlignment = Alignment.CenterVertically) {
                when {
                  onCloseProjectChat != null -> IconButton(onClick = onCloseProjectChat,
                    modifier = Modifier.size(44.dp).testTag("project-chat-close"),
                    colors = headerButtonColors) {
                    Icon(painterResource(R.drawable.action_chevron_left), stringResource(R.string.progress_back))
                  }
                  onBackFromChat != null -> IconButton(onClick = onBackFromChat,
                    modifier = Modifier.size(44.dp).testTag("session-chat-back"),
                    colors = headerButtonColors) {
                    Icon(painterResource(R.drawable.action_chevron_left), stringResource(R.string.progress_back))
                  }
                  else -> IconButton(onClick = onOpenSidebar,
                    modifier = Modifier.size(44.dp).testTag("chat-header-sidebar"),
                    colors = headerButtonColors) {
                    Icon(painterResource(R.drawable.action_menu), stringResource(R.string.chat_open_drawer), Modifier.size(22.dp))
                  }
                }
              }
            },
            center = {
              ChatHeaderIdentityPill(
                identity = headerIdentity,
                avatar = {
                  androidx.compose.runtime.key(connection.selectedConversationId, headerAgentId) {
                    AgentAvatar(connection.agentAvatars[headerAgentId], headerAgent?.avatar.orEmpty(), headerAgentId, 24.dp,
                      active = true, working = connection.activeRunId != null || connection.sending,
                      waiting = connection.clarification != null || connection.activeSecretRequest != null ||
                        connection.runProgress.terminalStatus == "suspended",
                      delivered = connection.runProgress.status in setOf("success", "completed"))
                  }
                },
                onClick = { optionsOpen = true },
              )
            },
            trailing = {
              val browserPreviewStatus = LocalBrowserPreviewStatus.current
              Row(horizontalArrangement = Arrangement.spacedBy(XopcDesignTokens.ItemGap),
                verticalAlignment = Alignment.CenterVertically) {
                LocalBrowserPreviewOpen.current?.let { openPreview ->
                  BrowserPreviewHeaderButton(
                    onClick = openPreview,
                    needsUser = browserPreviewStatus?.status == "needs_user",
                    pillColor = headerPillColor,
                    modifier = Modifier.size(44.dp),
                  )
                }
                ChatContinuousReadButton(
                  state = reader.state,
                  enabled = canToggleContinuousRead,
                  searchOpen = messageSearchOpen,
                  pillColor = headerPillColor,
                  onToggleContinuous = toggleContinuousRead,
                  onTogglePlayback = reader::toggle,
                  onStopPlayback = { reader.stop() },
                )
              }
            },
          )
        }
      }
    }
  if (taskHeader) taskChrome({ onMessageSearchOpenChange(true) }, { optionsOpen = true }, {
    val taskBrowserStatus = LocalBrowserPreviewStatus.current
    val taskPillColor = floatingPillSurfaceColor(MaterialTheme.colorScheme)
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
      LocalBrowserPreviewOpen.current?.let { openPreview ->
        BrowserPreviewHeaderButton(
          onClick = openPreview,
          needsUser = taskBrowserStatus?.status == "needs_user",
          pillColor = taskPillColor,
          modifier = Modifier.size(44.dp),
        )
      }
      ChatContinuousReadButton(
        state = reader.state,
        enabled = canToggleContinuousRead,
        searchOpen = messageSearchOpen,
        pillColor = taskPillColor,
        onToggleContinuous = toggleContinuousRead,
        onTogglePlayback = reader::toggle,
        onStopPlayback = { reader.stop() },
      )
    }
  })
  if (showConnectionWait && connection.clarification == null && connection.activeSecretRequest == null) Box(modifier = Modifier.align(Alignment.BottomCenter)
    .padding(ChatBottomOverlayPadding(bottomChromeInsets, horizontal = 16.dp, extraBottom = 8.dp))) {
    ConnectionWaitCard(connection.connectionWait, onRefreshConnectionWait, onConnectionWaitAction)
  }
  val jumpMotionAllowed = rememberMotionAllowed()
  val jumpDurationMs = xopcMotionDuration(XopcMotionTokens.MicroMs, jumpMotionAllowed)
  androidx.compose.animation.AnimatedVisibility(
    visible = showJumpBottom,
    enter = androidx.compose.animation.fadeIn(androidx.compose.animation.core.tween(jumpDurationMs)) +
      androidx.compose.animation.scaleIn(
        initialScale = 0.88f,
        animationSpec = androidx.compose.animation.core.tween(jumpDurationMs, easing = XopcMotionTokens.StandardEasing),
      ),
    exit = androidx.compose.animation.fadeOut(androidx.compose.animation.core.tween(jumpDurationMs)) +
      androidx.compose.animation.scaleOut(
        targetScale = 0.88f,
        animationSpec = androidx.compose.animation.core.tween(jumpDurationMs, easing = XopcMotionTokens.StandardEasing),
      ),
    modifier = Modifier.align(Alignment.BottomCenter)
      .padding(ChatBottomOverlayPadding(bottomChromeInsets, extraBottom = if (showConnectionWait) 108.dp else 4.dp)),
  ) {
    val jumpLabel = stringResource(R.string.assistant_jump_bottom)
    val onJumpClick = {
      if (jumpJob == null && !waitingForUserScrollEnd) {
        userScrolledTowardLatest = false
        unseenReplyCount = 0
        val job = jumpScope.launch(start = CoroutineStart.LAZY) {
          try {
            val layout = messageListState.layoutInfo
            if (layout.totalItemsCount > 0) {
              val bottomOffset = (contentBottomPx(layout) - latestMarkerPxState).coerceAtLeast(0)
              messageListState.animateScrollToItem(
                latestRowIndexState.coerceIn(0, layout.totalItemsCount - 1),
                -bottomOffset,
              )
            }
            followBottom = true
          } finally {
            if (jumpJob == coroutineContext[Job]) jumpJob = null
          }
          scrollMessagesToBottom(force = true)
        }
        jumpJob = job
        job.start()
      }
    }
    if (unseenReplyCount > 0 && connection.activeRunId == null && !connection.sending) {
      Surface(
        onClick = onJumpClick,
        shape = CircleShape,
        color = LocalChatColors.current.action,
        contentColor = LocalChatColors.current.onAction,
        modifier = Modifier
          .heightIn(min = 36.dp)
          .padding(bottom = 4.dp)
          .semantics { contentDescription = jumpLabel }
          .testTag("assistant-jump-bottom"),
      ) {
        Row(
          modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
          horizontalArrangement = Arrangement.spacedBy(5.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          ActionIcon(
            R.drawable.action_arrow_down,
            color = LocalChatColors.current.onAction,
            size = 15.dp,
            modifier = Modifier.testTag("assistant-jump-arrow"),
          )
          Text(
            text = if (unseenReplyCount >= 99) "99+" else unseenReplyCount.toString(),
            style = MaterialTheme.typography.labelMedium.copy(
              fontWeight = FontWeight.SemiBold,
              fontFeatureSettings = "tnum",
            ),
            color = LocalChatColors.current.onAction,
            modifier = Modifier.testTag("assistant-jump-unread-count"),
          )
        }
      }
    } else {
      IconButton(onClick = onJumpClick, modifier = Modifier
        .size(44.dp)
        .semantics { contentDescription = jumpLabel }.testTag("assistant-jump-bottom")) {
        Box(modifier = Modifier.size(36.dp)
          .background(MaterialTheme.colorScheme.surfaceContainerHigh, CircleShape),
          contentAlignment = Alignment.Center) {
          if (connection.activeRunId != null || connection.sending)
            BrandLoadingIndicator(extent = 20.dp, compact = true,
              modifier = Modifier.testTag("assistant-jump-working"))
          else ActionIcon(R.drawable.action_arrow_down,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.testTag("assistant-jump-arrow"))
        }
      }
    }
  }
  if (isStarterEligible && isEmptyForWelcome) {
    ChatStarterDeckOverlay(
      state = starterState,
      topInset = chatTopInset,
      bottomClearance = if (starterState.mode != ChatStarterDeckMode.COLLAPSED) bottomChromeInsets.calculateBottomPadding() else 0.dp,
      isZh = modelLanguage == "zh",
      onCollapse = { chatStarters.collapse() },
      onReturnToExpanded = {
        starterState.focusedCard?.prefillPrompt?.let(onClearUnchangedStarterDraft)
        focusManager.clearFocus(force = true)
        keyboardController?.hide()
        chatStarters.returnToExpanded()
      },
      onRefresh = {
        chatStarters.ensureLoaded(starterGatewayId, starterLocale, starterProjectId, forceRefresh = true)
      },
      onSelectCardCta = { card ->
        onActionsOpenChange(false)
        val navHref = card.navigateHref?.trim()?.takeIf(String::isNotEmpty)
        if (navHref != null && messageLinkTarget(navHref) != null) {
          chatStarters.collapse()
          openLink(navHref)
        } else {
          chatStarters.focusCard(card)
          onComposerValueChange(TextFieldValue(card.prefillPrompt, selection = TextRange(card.prefillPrompt.length)))
          onFocusDraft()
        }
      },
      onFeedback = { card, action ->
        chatStarters.dismissWithFeedback(starterGatewayId, card, action)
        showStarterFeedbackToast(context, action)
      },
      onBackgroundAction = { card, bgAction ->
        chatStarters.runBackgroundAction(starterGatewayId, card, bgAction) { succeeded ->
          xopcShowToast(
            context,
            if (succeeded) R.string.starter_deck_action_started else R.string.starter_deck_action_failed,
          )
        }
      },
      onOpenLink = openLink,
    )
  }
  }
  val referenceFileSaving by rememberUpdatedState(referenceKind == "file" && connection.contextPanel.saving)
  val presentedVideo = generatedMedia.presentedVideo
  if (presentedVideo != null && mediaScope != null && generatedMediaAccess != null) {
    GeneratedVideoSheet(presentedVideo, mediaScope.conversationId, generatedMediaAccess) { generatedMedia.presentedVideo = null }
  }
  if (referenceKind != null) XopcBottomSheet(XopcSheetPreset.Large,
    onDismissRequest = { if (!referenceFileSaving) onReferenceKindChange(null) },
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true,
      confirmValueChange = { it != androidx.compose.material3.SheetValue.Hidden || !referenceFileSaving })) {
    ReferencePickerSheetContent(
      connection = connection,
      referenceKind = referenceKind,
      referenceQuery = referenceQuery,
      onReferenceKindChange = onReferenceKindChange,
      onReferenceQueryChange = onReferenceQueryChange,
      onLoadContextPanel = onLoadContextPanel,
      onAddContextFile = onAddContextFile,
      onLoadReferences = onLoadReferences,
      onAddDraftRef = onAddDraftRef,
    )
  }

  var externalProjectAgentId by remember { mutableStateOf<String?>(null) }
  var pendingExternalProject by remember { mutableStateOf<Pair<String, String>?>(null) }
  val closeOptions: () -> Unit = {
    optionsOpen = false; contextOpen = false; modelPickerOpen = false
    thinkingPickerOpen = false; approvalPickerOpen = false; externalProjectAgentId = null; onAgentPickerOpenChange(false)
    pendingModelChoice = null; pendingThinkingChoice = null
  }
  LaunchedEffect(optionsOpen, approvalPickerOpen) {
    if (optionsOpen || approvalPickerOpen) approvalPolicyActions.onReload()
  }
  if (messageSearchOpen) ChatMessageSearch(
    messages = connection.messages,
    hasOlder = connection.historyBefore != null,
    loadingOlder = connection.historyLoadingOlder,
    onLoadOlder = onLoadOlderHistory,
    onClose = { onMessageSearchOpenChange(false) },
    onSelect = { id ->
      onMessageSearchOpenChange(false)
      handleJumpToMessage(id)
    },
    conversationId = connection.selectedConversationId,
    onLoadMedia = onLoadMessageMedia,
  )
  if (optionsOpen || contextOpen || modelPickerOpen || thinkingPickerOpen || agentPickerOpen || approvalPickerOpen)
    XopcBottomSheet(XopcSheetPreset.Large, onDismissRequest = closeOptions) {
    if (modelPickerOpen) {
      val currentModel = connection.models.firstOrNull { it.id == connection.selectedModelId }
      val supportsThinking = currentModel?.thinkingMode in setOf("levels", "toggle") &&
        currentModel?.thinkingOptions.orEmpty().size > 1
      val pickerFastTier = currentModel?.fastServiceTier()
      ChatOptionsPanel(stringResource(R.string.assistant_model), 620.dp, closeOptions) {
        OutlinedTextField(modelQuery, { modelQuery = it }, modifier = Modifier.fillMaxWidth(),
          label = { Text(stringResource(R.string.assistant_model_search)) }, singleLine = true)
        if (connection.modelsLoading) ChatOptionsSkeleton()
        if (connection.modelError) Text(stringResource(R.string.assistant_model_error),
          color = MaterialTheme.colorScheme.error)
        if (connection.modelError) TextButton(onClick = onReloadModels) {
          Text(stringResource(R.string.assistant_model_retry))
        }
        LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
          if (!connection.modelsLoading && (supportsThinking || pickerFastTier != null)) {
            item(key = "model-inline-controls") {
              val controlsEnabled = !connection.modelSaving && !connection.sending &&
                connection.activeRunId == null && connection.pendingInput == null
              Surface(shape = themedCorners(14), color = LocalChatColors.current.card) {
                Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                  if (supportsThinking) {
                    Text(stringResource(R.string.assistant_thinking), style = MaterialTheme.typography.labelMedium,
                      color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                      currentModel?.thinkingOptions.orEmpty().forEach { level ->
                        val isChosen = level == connection.thinkingLevel
                        Surface(
                          onClick = { if (!isChosen) onSelectThinking(level) },
                          enabled = controlsEnabled,
                          shape = CircleShape,
                          color = if (isChosen) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant,
                        ) {
                          Text(
                            thinkingLevelLabel(level),
                            style = MaterialTheme.typography.labelMedium,
                            color = if (isChosen) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                          )
                        }
                      }
                    }
                  }
                  if (pickerFastTier != null) {
                    val isFastEnabled = connection.serviceTier.isNotBlank() && connection.serviceTier != "default" &&
                      (connection.serviceTier == pickerFastTier.id || currentModel.serviceTiers.any { it.id == connection.serviceTier })
                    val isZh = modelLanguage == "zh"
                    val speedToken = Regex("""(\d+(?:\.\d+)?x)\s*speed""", RegexOption.IGNORE_CASE)
                      .find(pickerFastTier.description)?.groupValues?.getOrNull(1) ?: "1.5x"
                    val fastSubtitle = if (isZh) "$speedToken 极速 · 消耗更多额度" else "$speedToken speed · More usage"
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                      horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                      Column(Modifier.weight(1f)) {
                        Text(if (isZh) "极速模式" else "Fast mode", style = MaterialTheme.typography.bodyMedium)
                        Text(fastSubtitle, style = MaterialTheme.typography.bodySmall,
                          color = MaterialTheme.colorScheme.onSurfaceVariant)
                      }
                      XopcSwitch(
                        checked = isFastEnabled,
                        enabled = controlsEnabled,
                        onCheckedChange = { checked -> onSelectServiceTier(if (checked) pickerFastTier.id else "default") },
                      )
                    }
                  }
                }
              }
            }
          }
          val search = modelQuery.trim()
          val matches = connection.models.filter { model ->
            listOf(model.localizedName(modelLanguage), model.name, model.id).any { it.contains(search, ignoreCase = true) }
          }
          if (!connection.modelsLoading && !connection.modelError && matches.isEmpty()) item {
            Text(stringResource(if (connection.models.isEmpty()) R.string.assistant_models_empty else R.string.ms_no_match))
          }
          if (!connection.modelsLoading) items(matches, key = { it.id }) { model ->
            ContextRow("${if (model.id == connection.selectedModelId) "✓ " else ""}${model.localizedName(modelLanguage)}",
              model.id, "model-${model.id}",
              enabled = !connection.modelSaving && !connection.sending && connection.activeRunId == null &&
                connection.pendingInput == null,
              flat = true, showChevron = false) {
              if (model.id == connection.selectedModelId) closeOptions()
              else { pendingModelChoice = model.id; onSelectModel(model.id) }
            }
          }
        }
      }
    } else if (thinkingPickerOpen) {
      val model = connection.models.firstOrNull { it.id == connection.selectedModelId }
      ChatOptionsPanel(stringResource(R.string.assistant_thinking),
        (136 + model?.thinkingOptions.orEmpty().size * 60).coerceIn(280, 620).dp, closeOptions) {
        if (connection.modelError) Text(stringResource(R.string.assistant_model_error),
          color = MaterialTheme.colorScheme.error)
        if (connection.modelError) TextButton(onClick = onReloadModels) {
          Text(stringResource(R.string.assistant_model_retry))
        }
        LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
          if (model?.thinkingMode in setOf("levels", "toggle")) items(model?.thinkingOptions.orEmpty()) { level ->
            ContextRow(thinkingLevelLabel(level), if (level == connection.thinkingLevel) "✓" else "",
              "thinking-$level", flat = true,
              enabled = !connection.modelsLoading && !connection.modelSaving && !connection.sending &&
                connection.activeRunId == null && connection.pendingInput == null) {
              if (level == connection.thinkingLevel) closeOptions()
              else { pendingThinkingChoice = level; onSelectThinking(level) }
            }
          } else item { Text(stringResource(if (model?.thinkingMode == "fixed")
            R.string.assistant_thinking_fixed else R.string.assistant_thinking_unsupported),
            color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(12.dp)) }
        }
      }
    } else if (approvalPickerOpen) {
      ChatApprovalPolicyPanel(
        connection = connection,
        isLocalDraft = selected?.isLocalDraft == true,
        isZh = modelLanguage == "zh",
        actions = approvalPolicyActions,
        onClose = closeOptions,
      )
    } else if (agentPickerOpen) {
      val pickingProjectAgent = externalProjectAgentId?.let { id -> connection.agents.firstOrNull { it.id == id } }
      if (pickingProjectAgent != null) {
        val workspaceProjects = connection.contextPanel.projects.filter { !it.workspaceRoot.isNullOrBlank() }
        val isZh = modelLanguage == "zh"
        ChatOptionsPanel(agentDisplayName(pickingProjectAgent), 520.dp, closeOptions) {
          TextButton(onClick = { externalProjectAgentId = null }) {
            Text(if (isZh) "← 返回智能体列表" else "← Back to agents")
          }
          if (connection.contextPanel.loading && connection.contextPanel.mode == "projects") {
            ChatOptionsSkeleton()
          } else if (workspaceProjects.isEmpty()) {
            Text(
              if (isZh) "${agentDisplayName(pickingProjectAgent)} 运行在电脑端，请先在电脑端为至少一个项目绑定本地目录后再使用。"
              else "${agentDisplayName(pickingProjectAgent)} runs on your host computer. Bind a local workspace folder to a project on desktop first.",
              style = MaterialTheme.typography.bodyMedium,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.padding(12.dp),
            )
          } else {
            Text(
              if (isZh) "选择要操作的代码项目" else "Select a project workspace",
              style = MaterialTheme.typography.labelMedium,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.padding(horizontal = 4.dp),
            )
            LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
              items(workspaceProjects, key = { it.id }) { project ->
                ContextRow(project.name, project.workspaceRoot.orEmpty(), "external-project-${project.id}",
                  flat = true, enabled = !connection.creatingConversation) {
                  val hasDraft = connection.draftText.isNotBlank() || connection.draftAttachments.isNotEmpty() || connection.draftRefs.isNotEmpty()
                  if (hasDraft) {
                    pendingExternalProject = pickingProjectAgent.id to project.id
                  } else {
                    closeOptions()
                    onSwitchAgentInProject(pickingProjectAgent.id, project.id, false)
                  }
                }
              }
            }
          }
        }
      } else {
      ChatOptionsPanel(stringResource(R.string.assistant_agent), 620.dp, closeOptions) {
        OutlinedTextField(agentQuery, { agentQuery = it }, modifier = Modifier.fillMaxWidth(),
          label = { Text(stringResource(R.string.assistant_agent_search)) }, singleLine = true)
        if (connection.agentsLoading) ChatOptionsSkeleton()
        if (connection.agentError) Text(stringResource(R.string.assistant_agent_error),
          color = MaterialTheme.colorScheme.error)
        if (connection.agentError) TextButton(onClick = onReloadAgents) {
          Text(stringResource(R.string.assistant_agent_retry))
        }
        val agentRows = if (connection.agentsLoading) emptyList() else connection.agents.map {
          Triple(it, agentDisplayName(it), agentDisplayDescription(it))
        }.filter { (agent, name, description) ->
          listOf(name, description, agent.id, agent.name).any { it.contains(agentQuery.trim(), ignoreCase = true) }
        }
        LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
          items(agentRows, key = { it.first.id }) { (agent, name, description) ->
            val assistant = connection.me.agent?.takeIf { it.agentId == agent.id }
            val selectedHere = agent.id == connection.selectedAgentId
            val canHandoffSession = !isAssistantChat && !isTaskChat(connection) &&
              !connection.automationConfigurationChat && selected?.isLocalDraft != true &&
              connection.selectedConversationId != null &&
              connection.messages.any { it.role == "user" || it.role == "assistant" }
            Surface(onClick = {
              when {
                selectedHere -> closeOptions()
                assistant != null -> { closeOptions(); onRetryHomeChat() }
                canHandoffSession -> {
                  pendingHandoffAgentId = agent.id
                }
                agent.isExternalRuntime && (connection.context?.project?.id == null || connection.context.environment == null) -> {
                  externalProjectAgentId = agent.id
                  onLoadContextPanel("projects", "", "")
                }
                connection.draftText.isNotBlank() || connection.draftAttachments.isNotEmpty() || connection.draftRefs.isNotEmpty() ->
                  pendingAgentId = agent.id
                else -> { closeOptions(); onSwitchAgent(agent.id, false) }
              }
            }, enabled = !connection.creatingConversation && !connection.handoffSubmitting, modifier = Modifier.fillMaxWidth().testTag("agent-${agent.id}"),
              shape = themedCorners(14), color = LocalChatColors.current.card) {
              Row(Modifier.heightIn(min = 60.dp).padding(10.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                if (assistant != null) AssistantAvatar(connection.me.agentAvatar, assistant.appearance, 40.dp, false, loading = connection.me.agentAvatarLoading)
                else AgentAvatar(connection.agentAvatars[agent.id], agent.avatar, agent.id, 40.dp, false, fallbackName = name)
                Column(Modifier.weight(1f)) {
                  Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(name, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    agent.externalRuntimeBadge?.let { badge ->
                      Surface(shape = themedCorners(999), color = MaterialTheme.colorScheme.surfaceVariant) {
                        Text(
                          badge,
                          style = MaterialTheme.typography.labelSmall,
                          color = MaterialTheme.colorScheme.onSurfaceVariant,
                          modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                        )
                      }
                    }
                  }
                  if (description.isNotBlank()) Text(description, style = MaterialTheme.typography.bodySmall, maxLines = 2,
                    overflow = TextOverflow.Ellipsis, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (selectedHere) Text("✓", color = MaterialTheme.colorScheme.primary)
              }
            }
          }
        }
      }
      }
    } else
    if (contextOpen) {
      ContextDetails(connection, onReloadContext, onLoadContextPanel, onSetContextDirectory,
        onAddContextFile, onCreateContextConversation, onLoadReferences, onAddDraftRef,
        initialMode = contextInitialMode, initialKind = contextInitialKind,
        onBackToOptions = { contextOpen = false; optionsOpen = true },
        onClose = { contextOpen = false; optionsOpen = false })
    } else {
    val contextSummary = listOfNotNull(connection.context?.project?.title?.takeIf(String::isNotBlank),
      connection.context?.environment?.let { if (it.kind == "managed_worktree") "Worktree" else "Local" })
      .joinToString(" · ")
    val isZh = modelLanguage == "zh"
    ChatOptionsPanel(stringResource(R.string.assistant_options), height = 520.dp, onClose = closeOptions) {
      Column(Modifier.weight(1f).verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        val fullTitle = selected?.takeIf { !it.isLocalDraft }?.title?.trim()
          ?.takeIf { it.isNotEmpty() && it != "新对话" && it != "New chat" }
        if (!isAssistantChat && fullTitle != null) {
          Surface(
            shape = themedCorners(14),
            color = LocalChatColors.current.card,
            modifier = Modifier.fillMaxWidth().testTag("assistant-options-title"),
          ) {
            Column(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
              verticalArrangement = Arrangement.spacedBy(4.dp)) {
              Text(if (isZh) "当前对话" else "Conversation",
                style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
              Text(fullTitle, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Medium,
                maxLines = 3, overflow = TextOverflow.Ellipsis)
            }
          }
        }
        val quickItems = buildList {
          add(ChatOptionQuickItem(
            label = stringResource(R.string.assistant_action_new_chat),
            iconRes = R.drawable.action_new_chat,
            tag = "assistant-new",
            enabled = !connection.creatingConversation,
            onClick = { optionsOpen = false; onCreateConversation() },
          ))
          if (connection.selectedConversationId != null) {
            val shareId = connection.selectedConversationId
            add(ChatOptionQuickItem(
              label = stringResource(R.string.assistant_session_files),
              iconRes = R.drawable.action_folder,
              tag = "assistant-session-files",
              onClick = {
                optionsOpen = false; sessionFilesOpen = true
                onLoadContextPanel("files", "", "")
              },
            ))
            add(ChatOptionQuickItem(
              label = stringResource(R.string.chat_assistant_search),
              iconRes = R.drawable.action_search,
              tag = "assistant-search",
              onClick = { closeOptions(); onMessageSearchOpenChange(true) },
            ))
            if (connection.messages.any { it.role == "user" || it.role == "assistant" }) {
              add(ChatOptionQuickItem(
                label = stringResource(R.string.conversations_share),
                iconRes = R.drawable.action_share,
                tag = "assistant-share",
                onClick = { closeOptions(); onShareConversation(shareId) },
              ))
            }
          }
        }
        ChatOptionQuickStrip(quickItems)
        if (connection.selectedConversationId != null) {
          val shareId = connection.selectedConversationId
          val assistant = connection.me.agent
          val isAssistantConversation = assistant?.state == "ready" &&
            assistant.conversationId == connection.selectedConversationId
          val selectedModel = connection.models.firstOrNull { it.id == connection.selectedModelId }
          val supportsThinkingInline = selectedModel?.thinkingMode in setOf("levels", "toggle") &&
            selectedModel?.thinkingOptions.orEmpty().size > 1
          val thinkingEnabled = !connection.modelsLoading && !connection.modelSaving && !connection.sending &&
            connection.activeRunId == null && connection.pendingInput == null
          val fastTier = selectedModel?.fastServiceTier()

          ChatOptionSectionLabel(if (isZh) "模型与对话" else "Model & Chat")
          ChatOptionGroupCard {
            if (!isAssistantConversation) {
              ChatOptionRow(
                title = stringResource(R.string.assistant_agent),
                value = connection.agents.firstOrNull { it.id == connection.selectedAgentId }?.name
                  ?: connection.selectedAgentId,
                tag = "assistant-agent",
                iconRes = R.drawable.tab_assistant,
                enabled = !connection.creatingConversation,
                onClick = { optionsOpen = false; onAgentPickerOpenChange(true) },
              )
              ChatOptionRowDivider()
            }
            ChatOptionRow(
              title = stringResource(R.string.assistant_model),
              value = selectedModel?.localizedName(modelLanguage) ?: connection.selectedModelId,
              tag = "assistant-model",
              iconRes = R.drawable.action_model_chip,
              enabled = !connection.modelSaving,
              onClick = { optionsOpen = false; modelQuery = ""; modelPickerOpen = true; onReloadModels() },
            )
            ChatOptionRowDivider()
            ChatOptionThinkingRow(
              title = stringResource(R.string.assistant_thinking),
              summary = when (selectedModel?.thinkingMode) {
                "levels", "toggle" -> thinkingLevelLabel(connection.thinkingLevel)
                "fixed" -> stringResource(R.string.assistant_thinking_fixed)
                else -> stringResource(R.string.assistant_thinking_unsupported)
              },
              options = selectedModel?.thinkingOptions.orEmpty(),
              selectedLevel = connection.thinkingLevel,
              supportsInline = supportsThinkingInline,
              pickerEnabled = !connection.modelsLoading,
              inlineEnabled = thinkingEnabled,
              compactLabels = isZh,
              levelLabel = { thinkingLevelLabel(it) },
              onSelectLevel = { level -> onSelectThinking(level) },
              onOpenPicker = { optionsOpen = false; thinkingPickerOpen = true },
            )
            if (fastTier != null) {
              ChatOptionRowDivider()
              val isFastEnabled = connection.serviceTier.isNotBlank() && connection.serviceTier != "default" &&
                (connection.serviceTier == fastTier.id || selectedModel.serviceTiers.any { it.id == connection.serviceTier })
              val speedToken = Regex("""(\d+(?:\.\d+)?x)\s*speed""", RegexOption.IGNORE_CASE)
                .find(fastTier.description)?.groupValues?.getOrNull(1) ?: "1.5x"
              val fastSubtitle = if (isZh) "$speedToken 极速 · 消耗更多额度" else "$speedToken speed · More usage"
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .heightIn(min = 52.dp)
                  .alpha(if (thinkingEnabled) 1f else XopcDesignTokens.DisabledAlpha)
                  .padding(horizontal = 14.dp, vertical = 8.dp)
                  .testTag("assistant-fast-mode"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp),
              ) {
                Icon(
                  painterResource(R.drawable.action_bolt),
                  contentDescription = null,
                  modifier = Modifier.size(20.dp),
                  tint = if (isFastEnabled) MaterialTheme.colorScheme.primary
                  else MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                  Text(
                    if (isZh) "极速模式" else "Fast mode",
                    style = MaterialTheme.typography.bodyLarge,
                    fontWeight = FontWeight.Medium,
                  )
                  Text(
                    fastSubtitle,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                  )
                }
                XopcSwitch(
                  checked = isFastEnabled,
                  enabled = thinkingEnabled,
                  onCheckedChange = { checked ->
                    onSelectServiceTier(if (checked) fastTier.id else "default")
                  },
                )
              }
            }
          }

          ChatOptionSectionLabel(if (isZh) "安全与会话" else "Safety & Session")
          ChatOptionGroupCard {
            ChatOptionRow(
              title = if (isZh) "操作审批" else "Approval mode",
              value = formatApprovalPolicySummary(
                approvalTier = connection.approvalTier,
                interactionMode = connection.interactionMode,
                grantsCount = connection.approvalGrants.size,
                isZh = isZh,
              ),
              tag = "assistant-approval-policy",
              iconRes = approvalPolicyIconRes(connection.approvalTier, connection.interactionMode),
              tone = approvalPolicyTone(connection.approvalTier, connection.interactionMode),
              valueAsBadge = true,
              onClick = {
                optionsOpen = false
                approvalPickerOpen = true
                approvalPolicyActions.onReload()
              },
            )
            ChatOptionRowDivider()
            ChatOptionRow(
              title = stringResource(R.string.assistant_context),
              value = contextSummary,
              tag = "assistant-context",
              iconRes = R.drawable.action_layers,
              onClick = {
                optionsOpen = false; contextInitialMode = "context"; contextInitialKind = "note"
                contextOpen = true; onReloadContext()
              },
            )
            if (!isTaskChatRoute && !isAutomationSetupRoute && !connection.automationConfigurationChat &&
              selected?.isLocalDraft != true) {
              val activeSchedule = connection.chatScheduleState
                ?.takeIf { it.conversationId == shareId }
                ?.schedule
                ?.takeIf { !it.isDraft && it.status != "cancelled" }
              val scheduleSubtitle = when {
                activeSchedule == null -> ""
                activeSchedule.isActive -> ChatScheduleRepository.formatScheduleCadence(activeSchedule.schedule, isZh)
                activeSchedule.isPaused -> stringResource(
                  if (activeSchedule.isWatch) R.string.chat_schedule_dock_paused_watch
                  else R.string.chat_schedule_dock_paused_direct,
                )
                else -> stringResource(R.string.chat_schedule_status_ended)
              }
              ChatOptionRowDivider()
              ChatOptionRow(
                title = stringResource(R.string.chat_schedule_title),
                value = scheduleSubtitle,
                tag = "assistant-schedule",
                iconRes = R.drawable.action_clock,
                onClick = {
                  closeOptions()
                  onOpenScheduleSheet(ChatScheduleSheetRequest(conversationId = shareId))
                },
              )
            }
          }
        }
      }
    }
    }
  }
  textSelectionRequest?.let { request ->
    ChatTextSelectionSheet(
      sourceText = request.text,
      initialAnchorFraction = request.initialAnchorFraction,
      onCopy = onCopyMessageText,
      onAskInSideChat = if (request.allowSideChat && onAskInSideChat != null) {
        { snippet -> onAskInSideChat(snippet, request.messageId) }
      } else null,
      onDismiss = { textSelectionRequest = null },
    )
  }
  val detailMessage = connection.messages.firstOrNull { it.id == messageDetailId }
  if (detailMessage != null) XopcBottomSheet(XopcSheetPreset.Immersive, onDismissRequest = { messageDetailId = null }) {
    val detailTimestamp = detailMessage.timestampMs?.let { ts ->
      ChatTimeFormatter.formatSeparator(ts, nowMs = timestampNowMs, locale = locale, is24Hour = is24HourFormat)
    }.orEmpty()
    Column(modifier = Modifier.fillMaxSize().testTag("message-detail-panel")) {
      XopcSheetHeader(
        title = stringResource(R.string.assistant_message_detail),
        subtitle = detailTimestamp,
        subtitleTag = "message-detail-timestamp",
        onClose = { messageDetailId = null },
        closeTag = "message-detail-close",
        trailing = {
          if (detailMessage.text.isNotBlank()) {
            XopcSheetHeaderIconButton(
              iconRes = R.drawable.message_select_text,
              contentDescription = stringResource(R.string.assistant_select_text),
              onClick = {
                val snapshot = detailMessage.text
                val id = detailMessage.id
                val allowSideChat = detailMessage.role == "assistant"
                messageDetailId = null
                textSelectionRequest = ChatTextSelectionRequest(snapshot, id, allowSideChat)
              },
              modifier = Modifier.testTag("message-detail-select-text"),
            )
          }
        },
      )
      HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
      Column(modifier = Modifier.fillMaxWidth().weight(1f).verticalScroll(messageDetailScroll)
        .padding(horizontal = XopcDesignTokens.SheetPaddingX, vertical = 16.dp)
        .testTag("message-detail-scroll")) {
        ChatMessageCard(detailMessage, onMore = {}, onOpenTarget = onOpenMessageTarget,
          onOpenPreview = { media, gallery -> connection.selectedConversationId?.let {
            previewRequest = MessagePreviewRequest(it, media, gallery)
          } }, onOpenLink = openLink, onCopy = onCopyMessageText, actionsEnabled = false, textSelectable = true,
          previewEligible = false,
          detailMode = true,
          loadMedia = { media -> onLoadMessageMedia(requireNotNull(connection.selectedConversationId), media) },
          loadPlaybackUrl = messageMediaStreaming?.let { access ->
            { media -> access.playbackUrl(requireNotNull(connection.selectedConversationId), media) }
          })
      }
    }
  }
  val downloadPreviewMusic = rememberMusicDownload(generatedMediaAccess)
  previewMusic?.let { track ->
    MusicPlayerSheet(track, { previewMusic = null }, onSource = null,
      onDownload = { downloadPreviewMusic(track) }, onPlay = {
        reader.stop()
        playGeneratedMusic(context, generatedMediaAccess, track)
      })
  }
  previewRequest?.let { request ->
    MobilePreviewSheet(onClose = { previewRequest = null }, heightFraction = 0.95f) {
      MessageMediaPreview(request, onLoadMessageMedia, messageMediaStreaming) { previewRequest = null }
    }
  }
  externalUrl?.let { url ->
    XopcConfirmDialog(
      onDismiss = { externalUrl = null },
      onConfirm = {
        externalUrl = null
        runCatching { uriHandler.openUri(url) }.onFailure {
          xopcShowToast(context, externalLinkFailure)
        }
      },
      title = stringResource(R.string.message_open_external_title),
      message = url,
      confirmLabel = stringResource(R.string.message_open_external),
    )
  }
  if (sessionFilesOpen) XopcBottomSheet(XopcSheetPreset.Large, onDismissRequest = { sessionFilesOpen = false }) {
    SessionFilesDetails(connection.contextPanel, onLoadContextPanel, onSessionFileContent) {
      sessionFilesOpen = false
    }
  }
  pendingAgentId?.let { agentId ->
    XopcConfirmDialog(
      onDismiss = { pendingAgentId = null },
      onConfirm = { pendingAgentId = null; closeOptions(); onSwitchAgent(agentId, true) },
      title = stringResource(R.string.assistant_discard_draft_title),
      message = stringResource(R.string.assistant_discard_draft_message),
      confirmLabel = stringResource(R.string.assistant_discard_draft_confirm),
      cancelLabel = stringResource(R.string.assistant_discard_draft_cancel),
      destructive = true,
      confirmTag = "agent-discard-confirm",
    )
  }
  pendingExternalProject?.let { (agentId, projectId) ->
    XopcConfirmDialog(
      onDismiss = { pendingExternalProject = null },
      onConfirm = { pendingExternalProject = null; closeOptions(); onSwitchAgentInProject(agentId, projectId, true) },
      title = stringResource(R.string.assistant_discard_draft_title),
      message = stringResource(R.string.assistant_discard_draft_message),
      confirmLabel = stringResource(R.string.assistant_discard_draft_confirm),
      cancelLabel = stringResource(R.string.assistant_discard_draft_cancel),
      destructive = true,
      confirmTag = "external-project-discard-confirm",
    )
  }
  pendingHandoffAgentId?.let { targetAgentId ->
    val targetAgent = connection.agents.firstOrNull { it.id == targetAgentId }
    val targetName = targetAgent?.let { agentDisplayName(it) } ?: targetAgentId
    val sourceAgent = connection.agents.firstOrNull { it.id == connection.selectedAgentId }
    val sourceName = sourceAgent?.let { agentDisplayName(it) } ?: connection.selectedAgentId.ifBlank { "Main" }
    val isZh = modelLanguage == "zh"
    val sessionBusy = connection.sending || connection.activeRunId != null
    val bodyText = when {
      sessionBusy -> if (isZh) "请等待当前回复完成或先停止生成，再携上下文切换。"
        else "Wait for the current reply to finish or stop it before carrying context over."
      targetAgent?.externalRuntimeBadge != null -> if (isZh)
        "首条消息将把本对话摘要同步给外部 ${targetAgent.externalRuntimeBadge} 助手。"
        else "A summary of this conversation will be shared with ${targetAgent.externalRuntimeBadge} on your first message."
      else -> if (isZh) "将与 $sourceName 的上下文带入 $targetName 继续，或开启空白对话。"
        else "Carry context from $sourceName to $targetName, or start a blank chat."
    }
    androidx.compose.material3.AlertDialog(
      onDismissRequest = { if (!connection.handoffSubmitting) pendingHandoffAgentId = null },
      title = {
        Text(if (isZh) "切换到 $targetName" else "Switch to $targetName")
      },
      text = {
        Text(bodyText, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
      },
      confirmButton = {
        TextButton(
          enabled = !sessionBusy && !connection.handoffSubmitting,
          onClick = {
            pendingHandoffAgentId = null
            closeOptions()
            onHandoffAgent(targetAgentId)
          },
          modifier = Modifier.testTag("agent-handoff-confirm"),
        ) {
          Text(if (isZh) "携上下文切换" else "Carry context")
        }
      },
      dismissButton = {
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
          TextButton(
            enabled = !connection.handoffSubmitting,
            onClick = { pendingHandoffAgentId = null },
          ) {
            Text(if (isZh) "取消" else "Cancel")
          }
          TextButton(
            enabled = !connection.handoffSubmitting,
            onClick = {
              pendingHandoffAgentId = null
              if (targetAgent?.isExternalRuntime == true && (connection.context?.project?.id == null || connection.context.environment == null)) {
                externalProjectAgentId = targetAgentId
                onLoadContextPanel("projects", "", "")
              } else if (connection.draftText.isNotBlank() || connection.draftAttachments.isNotEmpty() || connection.draftRefs.isNotEmpty()) {
                pendingAgentId = targetAgentId
              } else {
                closeOptions()
                onSwitchAgent(targetAgentId, false)
              }
            },
            modifier = Modifier.testTag("agent-handoff-blank"),
          ) {
            Text(if (isZh) "空白新对话" else "Blank chat")
          }
        }
      },
    )
  }
  memoryReferencesTurnId?.let { activeTurnId ->
    memoryRepository?.let { repo ->
      MemoryReferencesDialog(
        turnId = activeTurnId,
        repository = repo,
        onOpenDoc = { docId ->
          memoryReferencesTurnId = null
          onOpenMemoryDoc?.invoke(docId)
        },
        onDismiss = { memoryReferencesTurnId = null },
      )
    }
  }
  connection.handoffError?.let { errorText ->
    val isZh = modelLanguage == "zh"
    androidx.compose.material3.AlertDialog(
      onDismissRequest = onClearHandoffError,
      title = { Text(if (isZh) "携上下文切换失败" else "Handoff failed") },
      text = { Text(errorText) },
      confirmButton = {
        TextButton(onClick = onClearHandoffError) {
          Text(if (isZh) "好" else "OK")
        }
      },
    )
  }
}

@Composable
private fun MemoryReceiptPillsRow(
  receipts: List<MemoryReceipt>,
  repository: MemoryRepository?,
  onOpenDoc: ((String) -> Unit)?,
) {
  val scope = rememberCoroutineScope()
  var revertedIds by remember(receipts) { mutableStateOf<Set<String>>(emptySet()) }
  var revertingId by remember { mutableStateOf<String?>(null) }
  var errorText by remember { mutableStateOf<String?>(null) }
  val revertFailedMsg = stringResource(R.string.memory_revert_failed)

  Column(
    modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 4.dp),
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    errorText?.let { err ->
      Text(err, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.error)
    }
    receipts.forEach { receipt ->
      val revId = receipt.revisionId
      val isReverted = revId != null && revId in revertedIds
      val actionLabel = when {
        isReverted -> stringResource(R.string.memory_receipt_reverted)
        receipt.status == "saved" -> stringResource(R.string.memory_receipt_saved)
        receipt.status == "removed" -> stringResource(R.string.memory_receipt_removed)
        else -> stringResource(R.string.memory_receipt_updated)
      }
      Surface(
        shape = ai.xopc.mobile.theme.themedCorners(12),
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        modifier = Modifier.fillMaxWidth(),
      ) {
        Row(
          modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Text(actionLabel, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = MaterialTheme.colorScheme.primary)
          if (receipt.docTitle.isNotBlank()) {
            Text(receipt.docTitle, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
          }
          Text(
            receipt.newContent ?: receipt.summary,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
          )
          if (onOpenDoc != null && receipt.docId.isNotBlank()) {
            TextButton(onClick = { onOpenDoc(receipt.docId) }, contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp)) {
              Text(stringResource(R.string.memory_view_action), style = MaterialTheme.typography.labelSmall)
            }
          }
          if (revId != null && !isReverted && repository != null) {
            TextButton(
              enabled = revertingId == null,
              onClick = {
                scope.launch {
                  revertingId = revId
                  errorText = null
                  try {
                    withContext(Dispatchers.IO) { repository.revertRevision(revId) }
                    revertedIds = revertedIds + revId
                  } catch (e: CancellationException) {
                    throw e
                  } catch (_: Exception) {
                    errorText = revertFailedMsg
                  } finally {
                    revertingId = null
                  }
                }
              },
              contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp),
            ) {
              Text(stringResource(R.string.memory_undo), style = MaterialTheme.typography.labelSmall)
            }
          }
        }
      }
    }
  }
}

@Composable
private fun MemoryReferencesDialog(
  turnId: String,
  repository: MemoryRepository,
  onOpenDoc: (String) -> Unit,
  onDismiss: () -> Unit,
) {
  val scope = rememberCoroutineScope()
  var loading by remember(turnId) { mutableStateOf(true) }
  var loadError by remember(turnId) { mutableStateOf(false) }
  var items by remember(turnId) { mutableStateOf<List<TurnMemoryReference>>(emptyList()) }
  var hiddenIds by remember(turnId) { mutableStateOf<Set<String>>(emptySet()) }
  var markedIds by remember(turnId) { mutableStateOf<Set<String>>(emptySet()) }
  var busyId by remember { mutableStateOf<String?>(null) }
  var actionError by remember { mutableStateOf<String?>(null) }
  val actionFailedMsg = stringResource(R.string.memory_action_failed)
  val forgetFailedMsg = stringResource(R.string.memory_forget_failed)

  suspend fun loadRefs() {
    loading = true
    loadError = false
    try {
      items = withContext(Dispatchers.IO) { repository.fetchTurnMemoryReferences(turnId) }
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      loadError = true
    } finally {
      loading = false
    }
  }

  LaunchedEffect(turnId) { loadRefs() }

  val visible = items.filter { it.id !in hiddenIds }
  AlertDialog(
    onDismissRequest = onDismiss,
    title = { Text(stringResource(R.string.memory_refs_title)) },
    text = {
      Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        actionError?.let { err ->
          Text(err, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
        }
        when {
          loading -> XopcListSkeleton(rows = 2)
          loadError -> {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
              Text(stringResource(R.string.memory_refs_load_failed), color = MaterialTheme.colorScheme.onSurfaceVariant)
              TextButton(onClick = { scope.launch { loadRefs() } }) { Text(stringResource(R.string.memory_retry)) }
            }
          }
          visible.isEmpty() -> {
            Text(stringResource(R.string.memory_refs_empty), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
          }
          else -> {
            LazyColumn(
              modifier = Modifier.fillMaxWidth().height(280.dp),
              verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              items(visible, key = { it.id }) { ref ->
                val isMarked = ref.id in markedIds
                val isBusy = busyId == ref.id
                Surface(
                  shape = ai.xopc.mobile.theme.themedCorners(12),
                  color = MaterialTheme.colorScheme.surfaceContainerLow,
                  modifier = Modifier.fillMaxWidth(),
                ) {
                  Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(
                      listOfNotNull(ref.docTitle ?: ref.sourceLabel, ref.sectionTitle).joinToString(" · "),
                      style = MaterialTheme.typography.labelSmall,
                      color = MaterialTheme.colorScheme.primary,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                    )
                    Text(ref.content, style = MaterialTheme.typography.bodySmall)
                    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                      if (!ref.docId.isNullOrBlank()) {
                        TextButton(onClick = { onOpenDoc(ref.docId) }, contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp)) {
                          Text(stringResource(R.string.memory_view_action), style = MaterialTheme.typography.labelSmall)
                        }
                      }
                      if (!ref.docId.isNullOrBlank() && !ref.entryKey.isNullOrBlank()) {
                        TextButton(
                          enabled = !isBusy && !isMarked,
                          onClick = {
                            scope.launch {
                              busyId = ref.id
                              actionError = null
                              try {
                                withContext(Dispatchers.IO) { repository.submitMemoryFeedback(ref.entryKey, ref.docId, "irrelevant") }
                                markedIds = markedIds + ref.id
                              } catch (e: CancellationException) {
                                throw e
                              } catch (_: Exception) {
                                actionError = actionFailedMsg
                              } finally {
                                busyId = null
                              }
                            }
                          },
                          contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp),
                        ) {
                          Text(
                            stringResource(if (isMarked) R.string.memory_refs_marked else R.string.memory_refs_irrelevant),
                            style = MaterialTheme.typography.labelSmall,
                          )
                        }
                        TextButton(
                          enabled = !isBusy,
                          onClick = {
                            scope.launch {
                              busyId = ref.id
                              actionError = null
                              try {
                                withContext(Dispatchers.IO) {
                                  repository.patchDoc(ref.docId, MemoryPatchRequest(action = "remove", entryKey = ref.entryKey))
                                }
                                hiddenIds = hiddenIds + ref.id
                              } catch (e: CancellationException) {
                                throw e
                              } catch (_: Exception) {
                                actionError = forgetFailedMsg
                              } finally {
                                busyId = null
                              }
                            }
                          },
                          contentPadding = PaddingValues(horizontal = 6.dp, vertical = 0.dp),
                        ) {
                          Text(stringResource(R.string.memory_forget), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.error)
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
    confirmButton = {
      TextButton(onClick = onDismiss) { Text(stringResource(R.string.memory_refs_close)) }
    },
  )
}

