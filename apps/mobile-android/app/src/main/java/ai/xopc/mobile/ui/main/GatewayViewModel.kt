package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.parseBrowserInputFormView
import ai.xopc.mobile.gateway.parseBrowserTakeoverView
import ai.xopc.mobile.gateway.loadDesktopChatTarget
import ai.xopc.mobile.gateway.loadDeviceConnections
import ai.xopc.mobile.gateway.setDeviceCapability
import org.json.JSONObject

import ai.xopc.mobile.gateway.ComposerPaletteItem
import ai.xopc.mobile.gateway.composerPaletteAsync

import ai.xopc.mobile.gateway.CloudRuntimeStatus
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.GatewaySession
import ai.xopc.mobile.gateway.GeneratedMediaAccess
import ai.xopc.mobile.gateway.MobileCacheManager
import ai.xopc.mobile.gateway.SpaceBundleCache
import ai.xopc.mobile.gateway.GatewayHttpException
import ai.xopc.mobile.gateway.ChatScheduleRepository
import ai.xopc.mobile.gateway.ClarificationRepository
import ai.xopc.mobile.gateway.ClarificationCommand
import ai.xopc.mobile.gateway.ConversationRepository
import ai.xopc.mobile.gateway.NextTurnSuggestion
import ai.xopc.mobile.gateway.ConversationSummary
import ai.xopc.mobile.gateway.ConversationContextRef
import ai.xopc.mobile.gateway.ChatAttachment
import ai.xopc.mobile.gateway.CameraCaptureStore
import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.MessageReplyTo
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
import ai.xopc.mobile.gateway.LastChatTab
import ai.xopc.mobile.gateway.LastConversationReference
import ai.xopc.mobile.gateway.NewSessionPreferences
import ai.xopc.mobile.gateway.NewSessionProjectIntent
import ai.xopc.mobile.gateway.ConnectionWaitRepository
import ai.xopc.mobile.gateway.ProgressRepository
import ai.xopc.mobile.gateway.ConversationHistoryScope
import ai.xopc.mobile.gateway.ProgressProjectSession
import ai.xopc.mobile.gateway.AutomationRepository
import ai.xopc.mobile.gateway.NoteRepository
import ai.xopc.mobile.gateway.FileRepository
import ai.xopc.mobile.gateway.NoteDraftStore
import ai.xopc.mobile.gateway.ShareRepository
import ai.xopc.mobile.gateway.MemoryRepository
import ai.xopc.mobile.gateway.AssistantRepository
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
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Log
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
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

class GatewayViewModel internal constructor(application: Application, internal val session: GatewaySession) :
  AndroidViewModel(application) {
  constructor(application: Application) : this(application, GatewaySession(application))
  internal val mobilePush = ai.xopc.mobile.gateway.MobilePushClient(application, session)
  val generatedMediaAccess = GeneratedMediaAccess(session)
  val modelSettingsAccess = ai.xopc.mobile.gateway.ModelSettingsAccess(session)
  val spaceLibraryAccess = ai.xopc.mobile.gateway.SpaceLibraryAccess(session)
  val spacesAccess = ai.xopc.mobile.gateway.SpacesAccess(session)
  internal val conversations = ConversationRepository(session, application)
  internal val outboxWake = Channel<Unit>(Channel.CONFLATED)
  internal val clarificationRepository = ClarificationRepository(session)
  internal val chatScheduleRepository = ChatScheduleRepository(session)
  internal var chatScheduleJob: Job? = null
  internal var chatScheduleRevision: Int = 0
  internal var clarificationJob: Job? = null
  internal var clarificationAttempt: Triple<String, ClarificationCommand, String>? = null
  internal var secretRequestJob: Job? = null
  internal var secretRequestPollJob: Job? = null
  internal var secretRequestRevision: Int = 0
  internal var browserInteractionJob: Job? = null
  internal var browserInteractionPollJob: Job? = null
  internal var browserInteractionRevision: Int = 0
  internal var subscribedBrowserSessionTopic: String? = null
  internal val connectionWaitRepository = ConnectionWaitRepository(session)
  internal val progressRepository = ProgressRepository(session)
  internal val automationRepository = AutomationRepository(session)
  val assistantOverviewAccess = ai.xopc.mobile.gateway.AssistantOverviewAccess(session, automationRepository)
  internal val noteRepository = NoteRepository(session)
  @Volatile internal var unfilteredNotes: NotesUiState? = null
  internal val fileRepository = FileRepository(session)
  internal val noteRecordings = ai.xopc.mobile.gateway.NoteRecordingsAccess(session)
  internal val shareRepository = ShareRepository(session)
  val memoryRepository = MemoryRepository(session)
  internal val assistantRepository = AssistantRepository(session)
  internal val noteDraftStore = NoteDraftStore(application)
  internal val realtime = RealtimeClient(session, ai.xopc.mobile.gateway.DeviceTools(application, session))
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
    clearMediaMemoryCaches = {
      clearCapabilityLogoCache()
      clearAssistantAvatarCache()
      clearDiskAssistantAvatars()
    },
    hasMediaMemoryEntries = { hasCapabilityLogoCacheEntries() || hasAssistantAvatarCacheEntries() },
    spaceBundleCache = SpaceBundleCache.shared(application),
  )
  internal val mutableState = MutableStateFlow(ConnectionUiState(restoring = true))
  internal var restoreStarted = false
  internal var preferOrdinaryHomeDraft = false
  internal val knownLocalDraftIds = hashSetOf<String>()
  internal val cachedChatSnapshots = LinkedHashMap<String, ChatSessionSnapshot>()
  internal val streamBuffer = ChatStreamBuffer()
  internal val closedNarrations = hashSetOf<String>()
  internal var streamCommitJob: Job? = null
  val state = mutableState.asStateFlow()
  internal var listRevision = 0
  internal var listSearch = ""
  internal var conversationHistoryScope: ConversationHistoryScope? = null
  internal var searchJob: Job? = null
  internal var recentConversationsJob: Job? = null
  internal var sidebarRefreshDebounceJob: Job? = null
  internal var sidebarProjectsJob: Job? = null
  internal var sidebarArchivedJob: Job? = null
  internal var remoteConversationOffset = 0
  internal var remoteConversationCursor: String? = null
  internal var historyRevision = 0
  internal val importingDraftAttachments = mutableSetOf<Pair<String, String>>()
  internal var contextRevision = 0
  internal var historyJob: Job? = null
  internal var desktopTargetJob: Job? = null
  internal var olderHistoryJob: Job? = null
  internal var runStateJob: Job? = null
  internal var modelJob: Job? = null
  internal var interactionPolicyJob: Job? = null
  internal var agentJob: Job? = null
  internal var contextJob: Job? = null
  internal var contextPanelJob: Job? = null
  internal var contextPanelRevision = 0
  internal var markAllOrdinaryReadSeq = 0L
  internal var markAssistantReadSeq = 0L
  internal var connectionWaitJob: Job? = null
  internal var connectionWaitRevision = 0
  internal var referenceJob: Job? = null
  internal var referenceRevision = 0
  internal var progressJob: Job? = null
  internal var progressMoreJob: Job? = null
  internal var progressDetailJob: Job? = null
  internal var progressCommandJob: Job? = null
  internal var progressEditJob: Job? = null
  internal var projectsJob: Job? = null
  internal var projectDetailJob: Job? = null
  internal var automationJob: Job? = null
  internal var automationListJob: Job? = null
  internal var notesJob: Job? = null
  internal var sharesJob: Job? = null
  internal var sharesRevision = 0
  internal var assistantJob: Job? = null
  @Volatile internal var assistantAvatarGeneration: Int = 0
  @Volatile internal var viewedAdaConversationId: String? = null
  @Volatile internal var viewedAdaTranscriptId: String? = null
  @Volatile internal var viewedSessionConversationId: String? = null
  @Volatile internal var viewedSessionTranscriptId: String? = null
  internal var noteDetailJob: Job? = null
  internal var noteHistoryJob: Job? = null
  internal var noteSnapshotJob: Job? = null
  internal var noteRestoreJob: Job? = null
  internal var pendingNoteDeletion: PendingNoteDeletion? = null
  internal var noteDraftJob: Job? = null
  internal var noteAutoSaveJob: Job? = null
  internal var noteCloseAfterSave = false
  internal val noteDraftLock = Mutex()
  internal val noteTimestampLock = Mutex()
  internal var notesRevision = 0
  internal var noteDetailRevision = 0
  internal var automationRevision = 0
  internal var automationListRevision = 0
  internal var progressRevision = 0
  internal var progressDetailRevision = 0
  internal var progressCommandRevision = 0
  internal var projectsRevision = 0
  internal var projectDetailRevision = 0
  internal var createTaskSignature = ""
  internal var createTaskKey = ""
  internal var realtimeJob: Job? = null
  internal var realtimeNoticeJob: Job? = null
  internal var foregroundRouteCheckJob: Job? = null
  internal var p2pPromotionJob: Job? = null
  internal var p2pPromotionAttempt = 0
  internal var realtimeReadyRevision = 0
  @Volatile internal var realtimeEnabled = false
  internal var phoneOffline = false
  @Volatile internal var returnedFromBackground = false
  internal var backgroundedAtMs: Long? = null
  @Volatile internal var modelLoadConnectionError = false
  @Volatile internal var agentLoadConnectionError = false
  @Volatile internal var contextLoadConnectionError = false
  @Volatile internal var runStateConnectionError = false
  @Volatile internal var assistantOpenConnectionError = false

  init {
    viewModelScope.launch {
      mutableState.map { Triple(it.profile?.gatewayId, it.profile?.deviceId, it.realtimeStatus) }
        .distinctUntilChanged().collect { outboxWake.trySend(Unit) }
    }
    viewModelScope.launch {
      var wasWaking = false
      CloudRuntimeStatus.state.map { it.isWaking }.distinctUntilChanged().collect { waking ->
        if (wasWaking && !waking && realtimeEnabled && mutableState.value.profile?.isCloud == true) {
          if (mutableState.value.realtimeStatus != "connected") {
            realtime.retryNow()
          } else {
            recoverConnectedState()
          }
        }
        wasWaking = waking
      }
    }
    viewModelScope.launch { drainOutbox() }
    viewModelScope.launch {
      realtime.browserInputFormEvents.collect { data ->
        parseBrowserInputFormView(data)?.let(::applyBrowserInputFormUpdate)
      }
    }
    viewModelScope.launch {
      realtime.browserTakeoverEvents.collect { data ->
        parseBrowserTakeoverView(data)?.let(::applyBrowserTakeoverUpdate)
      }
    }
    viewModelScope.launch {
      mutableState.map { Pair(it.selectedConversationId, it.localChatDraft) }
        .distinctUntilChanged()
        .collect { (cid, isDraft) ->
          val nextTopic = if (!cid.isNullOrBlank() && !isDraft) "session:$cid" else null
          val prevTopic = subscribedBrowserSessionTopic
          if (prevTopic != nextTopic) {
            if (prevTopic != null) realtime.unsubscribeExtraTopic(prevTopic)
            subscribedBrowserSessionTopic = nextTopic
            if (nextTopic != null) realtime.subscribeExtraTopic(nextTopic)
          }
        }
    }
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
    // Bounded automatic recovery for transient auxiliary load errors (models, agents, context,
    // run state, assistant open) so brief Cloud/VPN glitches heal without forcing manual refresh.
    viewModelScope.launch {
      mutableState.map { state ->
        val ready = state.realtimeStatus == "connected" && !state.historyLoading && !state.draftModelLoading
        if (!ready) return@map null
        val id = state.selectedConversationId
        val needsAssistantOpen = id == null && state.me.agentError && assistantOpenConnectionError && !state.me.agentCreating
        val needsModels = id != null && state.modelError && modelLoadConnectionError && !state.modelsLoading && !state.modelSaving
        val needsAgents = id != null && state.agentError && agentLoadConnectionError && !state.agentsLoading
        val needsContext = id != null && !state.localChatDraft && state.contextError && contextLoadConnectionError &&
          state.taskScopeLoading && !state.contextLoading
        val needsRunState = id != null && state.stopError && runStateConnectionError && runStateJob?.isActive != true
        if (needsAssistantOpen || needsModels || needsAgents || needsContext || needsRunState) {
          Triple(
            id,
            state.profile?.gatewayId,
            listOf(needsAssistantOpen, needsModels, needsAgents, needsContext, needsRunState),
          )
        } else null
      }.distinctUntilChanged().collectLatest { target ->
        if (target == null) return@collectLatest
        for (waitMs in longArrayOf(1_500L, 3_500L, 7_000L)) {
          delay(waitMs)
          if (!realtimeEnabled || returnedFromBackground || phoneOffline) return@collectLatest
          val current = mutableState.value
          if (current.realtimeStatus != "connected" || current.profile?.gatewayId != target.second) return@collectLatest
          val id = current.selectedConversationId
          var triggered = false
          if (id == null && current.me.agentError && assistantOpenConnectionError && !current.me.agentCreating) {
            openAssistant(remember = false)
            triggered = true
          }
          if (id != null && id == target.first) {
            if (current.modelError && modelLoadConnectionError && !current.modelsLoading && !current.modelSaving) {
              loadModels(id)
              triggered = true
            }
            if (current.agentError && agentLoadConnectionError && !current.agentsLoading) {
              loadAgents(id)
              triggered = true
            }
            if (!current.localChatDraft && current.contextError && contextLoadConnectionError &&
              current.taskScopeLoading && !current.contextLoading) {
              loadContext()
              triggered = true
            }
            if (current.stopError && runStateConnectionError && runStateJob?.isActive != true) {
              refreshRunState(id)
              triggered = true
            }
          }
          if (!triggered) return@collectLatest
        }
      }
    }
    application.getSystemService(ConnectivityManager::class.java)?.let { connectivity ->
      viewModelScope.launch {
        var routeCheck: Job? = null
        var pendingNetworkLoss = false
        val (initialNetwork, initialEnv) = withContext(Dispatchers.IO) {
          val active = runCatching { connectivity.activeNetwork }.getOrNull()
          active to connectivity.classifyNetworkEnvironment(active)
        }
        var previous = initialNetwork
        phoneOffline = previous == null
        session.updateNetworkEnvironment(initialEnv)
        realtime.onNetworkChanged(if (previous == null) NetworkStatus.OFFLINE else NetworkStatus.ONLINE)
        connectivity.defaultNetworkChanges().catch {
          phoneOffline = false
          session.updateNetworkEnvironment(NetworkEnvironment.OTHER)
          if (realtimeEnabled) realtime.onNetworkChanged(NetworkStatus.UNKNOWN)
        }.collectLatest { event ->
          val (network, environment) = when {
            event.network == null -> {
              pendingNetworkLoss = true
              delay(400)
              withContext(Dispatchers.IO) {
                val active = runCatching { connectivity.activeNetwork }.getOrNull()
                active to connectivity.classifyNetworkEnvironment(active)
              }
            }
            event.pathChanged -> {
              delay(500)
              withContext(Dispatchers.IO) {
                val active = runCatching { connectivity.activeNetwork }.getOrNull()
                active to connectivity.classifyNetworkEnvironment(active)
              }
            }
            else -> withContext(Dispatchers.IO) {
              event.network to connectivity.classifyNetworkEnvironment(event.network)
            }
          }
          val changed = event.pathChanged || network != previous || (pendingNetworkLoss && network != null)
          pendingNetworkLoss = false
          previous = network
          phoneOffline = network == null
          if (changed) {
            runCatching {
              Log.i("XopcNetwork", "network changed online=${network != null} env=$environment pathChanged=${event.pathChanged}")
            }
            session.updateNetworkEnvironment(environment)
            p2pPromotionAttempt = 0
          }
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
                val updated = session.currentProfile()
                updated?.let {
                  mutableState.update { state -> state.copy(profile = it) }
                }
                val promotedToP2p = updated?.routes?.firstOrNull { it.id == updated.activeRouteId }?.kind == "p2p"
                val idleForMigration = mutableState.value.activeRunId == null
                if (realtimeEnabled) {
                  if (promotedToP2p) {
                    if (idleForMigration) {
                      pendingP2pRouteMigration = false
                      realtime.migrateRouteSeamlessly()
                    } else {
                      pendingP2pRouteMigration = true
                    }
                  } else if (frames == realtime.inboundFrameCount()) {
                    realtime.retryNow()
                  }
                }
              }
              schedulePeriodicP2pPromotionIfNeeded()
            }
          }
        }
      }
    }
    viewModelScope.launch {
      var prevActiveRun = false
      mutableState.collect { current ->
        val active = current.activeRunId != null
        if (prevActiveRun && !active) {
          if (returnedFromBackground) {
            RealtimeKeepAliveController.stop(getApplication())
          } else if (pendingP2pRouteMigration && realtimeEnabled) {
            pendingP2pRouteMigration = false
            val profileNow = session.currentProfile()
            val onP2p = profileNow?.routes?.firstOrNull { it.id == profileNow.activeRouteId }?.kind == "p2p"
            if (onP2p) {
              realtime.migrateRouteSeamlessly()
            }
          }
        }
        prevActiveRun = active
      }
    }
    viewModelScope.launch(Dispatchers.IO) {
      runCatching {
        session.prewarmP2pIfAvailable()
        if (session.bootstrapP2pIfNeeded()) {
          session.currentProfile()?.let { updated ->
            mutableState.update { it.copy(profile = updated) }
          }
        }
      }
      schedulePeriodicP2pPromotionIfNeeded()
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
      mutableState.update { it.copy(assistantChatSnapshot = null, ordinaryChatSnapshot = null) }
    }
  }

  internal fun hasInMemoryChatCaches(): Boolean =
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
  internal var pairingJob: Job? = null
  internal var cancelPairingJob: Job? = null
  internal var gatewayProbeGeneration = 0
  internal var draftWriteJob: Job? = null
  internal var suggestionJob: Job? = null
  internal var suggestionLocale: String? = null
  private var suggestionOwner: Pair<String, String>? = null
  private var consumedSuggestion: String? = null
  internal var refWriteJob: Job? = null
  internal var replyWriteJob: Job? = null
  internal var deleteJob: Job? = null
  internal val draftWriteLock = Mutex()
  internal val sendLocksByConversation = mutableMapOf<String, Mutex>()
  internal val inFlightSendsByConversation = mutableMapOf<String, Int>()
  internal val inFlightMessageIdsByConversation = mutableMapOf<String, MutableSet<String>>()


  fun onBackground() {
    returnedFromBackground = true
    backgroundedAtMs = System.currentTimeMillis()
    foregroundRouteCheckJob?.cancel()
    foregroundRouteCheckJob = null
    p2pPromotionJob?.cancel()
    p2pPromotionJob = null
    realtimeNoticeJob?.cancel()
    realtimeNoticeJob = null
    mutableState.update { state ->
      if (state.realtimeNoticeStage == 0) state else state.copy(realtimeNoticeStage = 0)
    }
    runCatching {
      Log.i("XopcNetwork", "onBackground status=${mutableState.value.realtimeStatus} activeRun=${mutableState.value.activeRunId != null}")
    }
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
    foregroundRouteCheckJob?.cancel()
    foregroundRouteCheckJob = null
    if (realtimeEnabled) {
      val isCloud = session.currentProfile()?.isCloud == true
      if (backgroundDurationMs >= 5_000L && (isCloud || backgroundDurationMs >= BackoffPolicy.BACKOFF_RESET_AFTER_MS)) {
        ai.xopc.mobile.gateway.GatewayHttpClients.evictIdleConnections()
      }
      if (isCloud) {
        viewModelScope.launch(Dispatchers.IO) { session.prewarmCloudIfNeeded() }
      } else {
        viewModelScope.launch(Dispatchers.IO) {
          runCatching {
            session.prewarmP2pIfAvailable()
            if (session.bootstrapP2pIfNeeded()) {
              session.currentProfile()?.let { updated ->
                mutableState.update { it.copy(profile = updated) }
              }
            }
          }
        }
      }
      val reason = when {
        backgroundDurationMs >= BackoffPolicy.BACKOFF_RESET_AFTER_MS -> WakeupReason.APPLICATION_ACTIVE_LONG
        backgroundDurationMs >= 5_000L -> WakeupReason.APPLICATION_ACTIVE_PROBE
        else -> WakeupReason.APPLICATION_ACTIVE
      }
      val currentStatus = mutableState.value.realtimeStatus
      val framesBefore = realtime.inboundFrameCount()
      runCatching {
        Log.i("XopcNetwork", "onForeground bgMs=$backgroundDurationMs reason=$reason status=$currentStatus")
      }
      realtime.onWakeup(reason)
      if (currentStatus == "connecting" || currentStatus == "reconnecting" || currentStatus == "network_offline") {
        showRealtimeNotice(startVisible = false)
      }
      if (backgroundDurationMs >= 5_000L) {
        foregroundRouteCheckJob = viewModelScope.launch(Dispatchers.IO) {
          // Give the live socket wakeup probe a moment to answer before probing routes.
          delay(1_000)
          if (returnedFromBackground || !realtimeEnabled) return@launch
          val snapshot = realtime.transportState()
          val currentProfile = session.currentProfile()
          val activeRoute = currentProfile?.routes?.firstOrNull { it.id == currentProfile.activeRouteId }
          val socketProvenAlive = snapshot.phase == TransportPhase.CONNECTED &&
            realtime.inboundFrameCount() > framesBefore
          if (socketProvenAlive && (activeRoute?.kind == "p2p" || (currentProfile?.routes?.size ?: 0) < 2)) {
            return@launch
          }
          val switched = runCatching {
            session.evaluateBestRoute(session.currentNetworkEnvironment(), forceFailover = false)
          }.getOrDefault(false)
          if (switched && !returnedFromBackground) {
            runCatching { Log.i("XopcNetwork", "onForeground route switched") }
            val updated = session.currentProfile()
            updated?.let {
              mutableState.update { state -> state.copy(profile = it) }
            }
            val promotedToP2p = updated?.routes?.firstOrNull { it.id == updated.activeRouteId }?.kind == "p2p"
            val idleForMigration = mutableState.value.activeRunId == null
            if (realtimeEnabled) {
              if (promotedToP2p && realtime.transportState().phase == TransportPhase.CONNECTED && framesBefore != realtime.inboundFrameCount()) {
                if (idleForMigration) {
                  pendingP2pRouteMigration = false
                  realtime.migrateRouteSeamlessly()
                } else {
                  pendingP2pRouteMigration = true
                }
              } else if (realtime.transportState().phase != TransportPhase.CONNECTED ||
                framesBefore == realtime.inboundFrameCount() ||
                (promotedToP2p && idleForMigration)
              ) {
                realtime.retryNow()
              }
            }
          }
          schedulePeriodicP2pPromotionIfNeeded()
        }
      } else {
        schedulePeriodicP2pPromotionIfNeeded()
      }
    }
  }

  private var pendingP2pRouteMigration: Boolean = false

  private fun schedulePeriodicP2pPromotionIfNeeded() {
    p2pPromotionJob?.cancel()
    p2pPromotionJob = null
    if (returnedFromBackground || !realtimeEnabled) return
    val current = session.currentProfile() ?: return
    if (current.isCloud || current.pinnedRoute || current.p2pLink == null) return
    val activeRoute = current.routes.firstOrNull { it.id == current.activeRouteId }
    if (activeRoute?.kind == "p2p" && realtime.isLiveSocketOnP2p()) {
      p2pPromotionAttempt = 0
      return
    }
    val attempt = p2pPromotionAttempt
    p2pPromotionJob = viewModelScope.launch(Dispatchers.IO) {
      delay(ai.xopc.mobile.gateway.XopcNetBridge.nextP2pPromotionDelayMs(attempt))
      if (returnedFromBackground || !realtimeEnabled) return@launch
      val busy = mutableState.value.activeRunId != null
      if (ai.xopc.mobile.gateway.XopcNetBridge.shouldAttemptP2pPromotion(foreground = !returnedFromBackground, busy = busy)) {
        val currentNow = session.currentProfile()
        val alreadyRouteP2p = currentNow?.routes?.firstOrNull { it.id == currentNow.activeRouteId }?.kind == "p2p"
        if (alreadyRouteP2p && !realtime.isLiveSocketOnP2p()) {
          if (mutableState.value.activeRunId == null) {
            pendingP2pRouteMigration = false
            realtime.migrateRouteSeamlessly()
          } else {
            pendingP2pRouteMigration = true
          }
          p2pPromotionAttempt += 1
          schedulePeriodicP2pPromotionIfNeeded()
          return@launch
        }
        val switched = runCatching {
          session.evaluateBestRoute(session.currentNetworkEnvironment(), forceFailover = false)
        }.getOrDefault(false)
        if (switched && !returnedFromBackground) {
          val updated = session.currentProfile()
          updated?.let {
            mutableState.update { state -> state.copy(profile = it) }
          }
          val promotedToP2p = updated?.routes?.firstOrNull { it.id == updated.activeRouteId }?.kind == "p2p"
          if (promotedToP2p) {
            p2pPromotionAttempt = 0
            if (mutableState.value.activeRunId == null) {
              pendingP2pRouteMigration = false
              realtime.migrateRouteSeamlessly()
            } else {
              pendingP2pRouteMigration = true
            }
            return@launch
          }
        }
      }
      p2pPromotionAttempt += 1
      schedulePeriodicP2pPromotionIfNeeded()
    }
  }

  fun retryChatNetwork() {
    val current = mutableState.value
    if (!realtimeEnabled) return
    if (current.realtimeStatus != "connected" || current.transportPhase == TransportPhase.BLOCKED) {
      showRealtimeNotice(startVisible = true)
    }
    realtime.retryNow()
    if (current.realtimeStatus == "connected") {
      current.selectedConversationId?.let(::refreshChatAfterConnection)
    }
  }

  internal fun wakeRealtimeIfAuthBlocked() {
    val current = mutableState.value
    if (realtimeEnabled &&
      current.transportPhase == TransportPhase.BLOCKED &&
      current.blockedReason == BlockedReason.AUTHENTICATION) {
      realtime.onWakeup(WakeupReason.CREDENTIALS_CHANGED)
    }
  }

  internal fun updateRealtimeStatus(status: String) {
    if (status == "connecting" || status == "reconnecting" || status == "network_offline") {
      val current = mutableState.value
      val resuming = !returnedFromBackground &&
        current.realtimeStatus == "network_offline" && status == "reconnecting" &&
        current.realtimeNoticeStage > 0
      mutableState.update { state ->
        val updated = state.copy(
          realtimeStatus = status,
          realtimeNoticeStage = when {
            returnedFromBackground -> 0
            resuming -> 1
            else -> state.realtimeNoticeStage
          },
        )
        updated.copy(subscriptionSyncState = computeSubscriptionSyncState(updated))
      }
      if (!returnedFromBackground && (resuming || realtimeNoticeJob == null)) {
        showRealtimeNotice(startVisible = resuming)
      }
    } else {
      realtimeNoticeJob?.cancel()
      realtimeNoticeJob = null
      mutableState.update { state ->
        val updated = state.copy(realtimeStatus = status, realtimeNoticeStage = 0)
        updated.copy(subscriptionSyncState = computeSubscriptionSyncState(updated))
      }
    }
  }

  internal fun computeSubscriptionSyncState(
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

  internal fun showRealtimeNotice(startVisible: Boolean = false) {
    realtimeNoticeJob?.cancel()
    realtimeNoticeJob = viewModelScope.launch {
      if (!startVisible) {
        val graceMs = if (mutableState.value.realtimeStatus == "network_offline") 1_500L else 3_000L
        delay(graceMs)
      }
      mutableState.update { it.copy(realtimeNoticeStage = 1) }
      delay(if (startVisible) 9_000L else 9_000L)
      mutableState.update { it.copy(realtimeNoticeStage = 2) }
    }
  }

  internal fun recoverConnectedState() {
    val current = mutableState.value
    if (current.profile == null) return
    if (current.conversationsError && !current.conversationsLoading) {
      loadConversations()
    }
    val selectedId = current.selectedConversationId
    if (selectedId != null) {
      refreshChatAfterConnection(selectedId)
    } else if (current.me.agentError && !current.me.agentCreating) {
      openAssistant(remember = false)
    }
    if (current.me.agent == null && current.me.agentError && !current.me.agentLoading && !current.me.agentCreating) {
      loadAssistant()
    }
  }

  internal fun refreshChatAfterConnection(id: String) {
    val current = mutableState.value
    if (current.historyLoading || current.draftModelLoading) return
    if ((current.chatSyncError && !current.draftModelReady) || (current.chatError && current.messages.isEmpty())) {
      retryConversation(id)
      return
    }
    refreshSelectedHistory(id)
    refreshRunState(id)
    if (!current.modelsLoading && (current.modelError || modelLoadConnectionError ||
        current.selectedModelId.isBlank() || current.models.isEmpty())) {
      loadModels(id)
    }
    if (!current.agentsLoading && (current.agentError || agentLoadConnectionError || current.agents.isEmpty())) {
      loadAgents(id)
    }
    if (!current.contextLoading && !current.localChatDraft &&
      (current.contextError || contextLoadConnectionError || current.taskScopeLoading)) {
      loadContext()
    }
    refreshClarification()
    refreshSecretRequests()
    refreshBrowserInteractions()
    refreshChatSchedule(id)
  }

  internal fun connectRealtime(recovering: Boolean = false) {
    realtimeEnabled = true
    if (realtimeJob?.isCompleted == false) {
      realtime.connect(recovering)
      return
    }
    realtimeJob = viewModelScope.launch {
      realtime.run(
        onTransportState = { snapshot ->
          val status = when (snapshot.phase) {
            TransportPhase.AVAILABLE, TransportPhase.BLOCKED -> "offline"
            TransportPhase.OFFLINE -> "network_offline"
            TransportPhase.CONNECTING ->
              if (snapshot.recovering || snapshot.failureCount > 0 || snapshot.attempt > 1) "reconnecting" else "connecting"
            TransportPhase.BACKOFF -> "reconnecting"
            TransportPhase.CONNECTED -> "connected"
          }
          mutableState.update {
            it.copy(transportPhase = snapshot.phase, blockedReason = snapshot.blockedReason)
          }
          updateRealtimeStatus(status)
          if (snapshot.isConnected) {
            realtimeReadyRevision++
            recoverConnectedState()
          }
        },
        onSubscriptionState = { topics ->
          mutableState.update { state ->
            state.copy(subscriptionSyncState = computeSubscriptionSyncState(state, topics))
          }
        },
        onConnectionVerified = {
          recoverConnectedState()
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
            val activeGatewayId = mutableState.value.profile?.gatewayId
            if (activeGatewayId != null) {
              viewModelScope.launch {
                ai.xopc.mobile.gateway.ComplianceStore.refresh(getApplication(), session, activeGatewayId)
              }
            }
          } else if (topic == "gateway" && eventName == "memory.changed") {
            mutableState.update { it.copy(memorySyncRevision = it.memorySyncRevision + 1) }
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
              refreshBrowserInteractions()
              refreshChatSchedule(id)
            }
          } else if (topic == "gateway") {
            mutableState.update {
              it.copy(
                skillsSyncRevision = it.skillsSyncRevision + 1,
                memorySyncRevision = it.memorySyncRevision + 1,
              )
            }
            if (mutableState.value.selectedConversationId != null) {
              refreshSecretRequests()
              refreshBrowserInteractions()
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
                refreshBrowserInteractions()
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

  internal fun discardStream() {
    streamCommitJob?.cancel(); streamCommitJob = null
    streamBuffer.clear()
    closedNarrations.clear()
  }

  internal fun flushStream() {
    streamCommitJob?.cancel(); streamCommitJob = null
    val current = mutableState.value
    val committed = streamBuffer.drain(current.liveMessages)
    mutableState.update { state ->
      state.copy(liveMessages = committed
        .filterNot { live -> state.messages.any { live.id in it.sourceIds } || live.id in closedNarrations })
    }
  }

  internal fun handleRunEvent(event: RunStreamEvent): Boolean {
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
          val media = userMsg.media
          val nextLive = if (alreadyExists) {
            if (!cid.isNullOrBlank() && (media.isNotEmpty() || !userMsg.transcriptEntryId.isNullOrBlank() || userMsg.replyTo != null)) {
              sealedLive.map { row ->
                if (row.role == "user" && (row.id == cid || row.renderId == cid || cid in row.sourceIds)) {
                  val nextText = if (media.isNotEmpty() && row.media.isEmpty() && text.isEmpty()) "" else row.text
                  row.copy(
                    text = nextText,
                    media = if (media.isNotEmpty()) media else row.media,
                    hasNonTextContent = row.hasNonTextContent || media.isNotEmpty(),
                    transcriptEntryId = userMsg.transcriptEntryId ?: row.transcriptEntryId,
                    replyTo = userMsg.replyTo ?: row.replyTo,
                    clientMessageId = row.clientMessageId ?: cid,
                  )
                } else row
              }
            } else {
              sealedLive
            }
          } else if (text.isEmpty() && media.isEmpty()) {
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
              hasNonTextContent = media.isNotEmpty(),
              media = media,
              timestampMs = ts,
              transcriptEntryId = userMsg.transcriptEntryId,
              replyTo = userMsg.replyTo,
              clientMessageId = cid,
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
        refreshBrowserInteractions()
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
                transcriptEntryId = event.transcriptEntryId ?: message.transcriptEntryId,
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

  internal fun gatewayMutationBusy(): Boolean {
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
  internal suspend fun quiesceGateway() {
    chatStarters.reset()
    realtimeEnabled = false
    discardStream()
    draftWriteJob?.cancelAndJoin()
    refWriteJob?.cancelAndJoin()
    replyWriteJob?.cancelAndJoin()
    noteDraftJob?.cancelAndJoin()
    noteAutoSaveJob?.cancelAndJoin()
    val current = mutableState.value
    val oldId = current.profile?.gatewayId
    withContext(Dispatchers.IO) {
      if (!current.historyLoading && !current.chatError) current.selectedConversationId?.let { id ->
        conversations.saveComposerDraft(id, current.draftText)
        conversations.saveComposerRefs(id, current.draftRefs)
        conversations.saveComposerReplyTo(id, current.draftReplyTo)
      }
      if (oldId != null) current.notes.draft?.let { draft ->
        noteDraftLock.withLock {
          if (draft.isBlankLocalDraft() || draft.version == current.notes.draftSyncedVersion) {
            noteDraftStore.remove(oldId, draft.id)
          } else {
            noteDraftStore.save(oldId, draft)
          }
        }
      }
    }
    val readers = listOf(searchJob, recentConversationsJob, sidebarRefreshDebounceJob, historyJob, desktopTargetJob, olderHistoryJob, runStateJob, modelJob, agentJob,
      contextJob, contextPanelJob, connectionWaitJob, clarificationJob, secretRequestJob, secretRequestPollJob,
      browserInteractionJob, browserInteractionPollJob, referenceJob, suggestionJob,
      progressJob, progressMoreJob, progressDetailJob, progressCommandJob, progressEditJob,
      projectsJob, projectDetailJob, automationJob, automationListJob, notesJob, sharesJob, noteDetailJob, noteHistoryJob,
      noteSnapshotJob, noteRestoreJob, assistantJob, deleteJob)
    clarificationAttempt = null
    secretRequestRevision++
    browserInteractionRevision++
    subscribedBrowserSessionTopic?.let { topic ->
      realtime.unsubscribeExtraTopic(topic)
      subscribedBrowserSessionTopic = null
    }
    readers.forEach { it?.cancel() }
    kotlinx.coroutines.withTimeoutOrNull(2_000L) {
      readers.forEach { it?.join() }
    }
    deleteJob = null
    realtime.disconnect()
    kotlinx.coroutines.withTimeoutOrNull(1_500L) {
      realtimeJob?.cancelAndJoin()
    }
    realtimeJob?.cancel()
    realtimeJob = null
    realtime.watchRun(null)
    listRevision++; historyRevision++; contextRevision++; contextPanelRevision++
    connectionWaitRevision++; referenceRevision++
    progressRevision++; progressDetailRevision++
    projectsRevision++; projectDetailRevision++; automationRevision++; automationListRevision++
    notesRevision++; noteDetailRevision++
    sharesRevision++
    listSearch = ""
    conversationHistoryScope = null
    remoteConversationOffset = 0
    remoteConversationCursor = null
    modelLoadConnectionError = false
    agentLoadConnectionError = false
    contextLoadConnectionError = false
    runStateConnectionError = false
    assistantOpenConnectionError = false
    updateRealtimeStatus("offline")
  }

  internal suspend fun adoptGateway(profile: GatewayProfile?, change: GatewayChange? = null) {
    val currentMusic = ai.xopc.mobile.playback.MusicPlayback.state.value?.track
    if (currentMusic != null && currentMusic.gatewayId != profile?.gatewayId) ai.xopc.mobile.playback.MusicPlayback.stop()
    gatewayProbeGeneration++
    val (profiles, recent) = withContext(Dispatchers.IO) {
      session.savedProfiles() to profile?.let(conversations::cachedRecent)
    }
    unfilteredNotes = null
    cachedChatSnapshots.clear()
    knownLocalDraftIds.clear()
    val savedStartupPrefs = if (profile != null && preferOrdinaryHomeDraft) {
      withContext(Dispatchers.IO) {
        runCatching { conversations.newSessionPreferences() }.getOrNull()
      }
    } else null
    val savedLastTab = savedStartupPrefs?.lastChatTab ?: LastChatTab.Conversations
    val savedLastConversation = savedStartupPrefs?.lastConversation
    val startupDraft = if (profile != null && preferOrdinaryHomeDraft &&
      savedLastTab != LastChatTab.Ada && savedLastConversation == null) {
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
    if (profile != null && preferOrdinaryHomeDraft && savedLastTab == LastChatTab.Ada) {
      mutableState.value = ConnectionUiState(
        profile = profile,
        restoring = false,
        gatewayProfiles = profiles,
        gatewayChange = change,
        recentConversations = recent,
        conversationsLoading = true,
        progress = ProgressUiState(gatewayId = profile.gatewayId),
        restoringHomeChat = true,
        startupChatTab = LastChatTab.Ada,
        rememberedLastConversation = savedLastConversation,
      )
    } else if (profile != null && preferOrdinaryHomeDraft && savedLastConversation != null) {
      mutableState.value = ConnectionUiState(
        profile = profile,
        restoring = false,
        gatewayProfiles = profiles,
        gatewayChange = change,
        recentConversations = recent,
        conversationsLoading = true,
        progress = ProgressUiState(gatewayId = profile.gatewayId),
        restoringHomeChat = false,
        startupChatTab = LastChatTab.Conversations,
        rememberedLastConversation = savedLastConversation,
        selectedConversationId = savedLastConversation.id,
        localChatDraft = false,
        historyLoading = true,
        selectedAgentId = savedLastConversation.agentId.orEmpty(),
      )
    } else if (startupDraft != null) {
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
        startupChatTab = LastChatTab.Conversations,
        rememberedLastConversation = null,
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
        progress = ProgressUiState(gatewayId = profile?.gatewayId), restoringHomeChat = profile != null,
        startupChatTab = savedLastTab, rememberedLastConversation = savedLastConversation)
    }
    if (profile == null) return
    if (profile.isCloud) {
      if (CloudRuntimeStatus.state.value.inviteRequired) return
      viewModelScope.launch(Dispatchers.IO) { session.prewarmCloudIfNeeded() }
    }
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
    if (preferOrdinaryHomeDraft && savedLastTab == LastChatTab.Ada) {
      openAssistant(remember = false)
      return
    }
    if (preferOrdinaryHomeDraft && savedLastConversation != null) {
      loadAssistant()
      selectConversationScoped(savedLastConversation.id, taskId = null, remember = false, fallbackToAssistant = false)
      return
    }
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
    mutableState.update { it.copy(gatewayBusy = true, switchingGatewayId = gatewayId, gatewayError = null) }
    viewModelScope.launch {
      var quiesced = false
      try {
        runInterruptible(Dispatchers.IO) { session.probeProfile(gatewayId) }
        quiesceGateway(); quiesced = true
        val profile = runInterruptible(Dispatchers.IO) { session.activate(gatewayId) }
        adoptGateway(profile, GatewayChange.Switch)
      } catch (error: CancellationException) {
        mutableState.update { it.copy(gatewayBusy = false, switchingGatewayId = null) }
        throw error
      } catch (error: Exception) {
        mutableState.update { it.copy(gatewayBusy = false, switchingGatewayId = null,
          gatewayError = "SWITCH_FAILED") }
        if (quiesced && session.currentProfile()?.gatewayId == old.gatewayId) {
          connectRealtime(); loadConversations()
          mutableState.value.selectedConversationId?.let { selectConversation(it) }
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

  suspend fun fetchCloudAuthProviders(): ai.xopc.mobile.gateway.CloudAuthProviders? =
    runCatching { withContext(Dispatchers.IO) { session.cloudAuth.fetchAuthProviders() } }.getOrNull()

  suspend fun startCloudSocialSignIn(provider: String): Result<String> = runCatching {
    withContext(Dispatchers.IO) {
      session.startCloudSocialSignIn(provider = provider).authorizeUrl
    }
  }

  suspend fun completeCloudSocialSignIn(provider: String?, callbackUri: String): Result<Unit> {
    val job = viewModelScope.async {
      val deviceName = "${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}".trim()
      val tokens = withContext(Dispatchers.IO) {
        session.completeCloudSocialSignIn(providerHint = provider, callbackUri = callbackUri, deviceName = deviceName)
      }
      val hadActive = mutableState.value.profile != null
      if (hadActive) quiesceGateway()
      val activated = withContext(Dispatchers.IO) {
        session.activateCloudSession(tokens = tokens, email = tokens.email.orEmpty())
      }
      adoptGateway(activated, GatewayChange.CloudSignIn)
    }
    return try {
      Result.success(job.await())
    } catch (err: CancellationException) {
      throw err
    } catch (err: Throwable) {
      Result.failure(err)
    }
  }

  suspend fun sendCloudOtp(email: String): Result<Unit> = runCatching {
    withContext(Dispatchers.IO) {
      session.cloudAuth.sendEmailOtp(email = email)
    }
  }

  suspend fun signInCloudWithOtp(email: String, otp: String): Result<Unit> {
    val job = viewModelScope.async {
      val deviceName = "${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}".trim()
      val tokens = withContext(Dispatchers.IO) {
        session.cloudAuth.signInWithEmailOtp(email = email, otp = otp, deviceName = deviceName)
      }
      val hadActive = mutableState.value.profile != null
      if (hadActive) quiesceGateway()
      val activated = withContext(Dispatchers.IO) {
        session.activateCloudSession(tokens = tokens, email = email)
      }
      adoptGateway(activated, GatewayChange.CloudSignIn)
    }
    return try {
      Result.success(job.await())
    } catch (err: CancellationException) {
      throw err
    } catch (err: Throwable) {
      Result.failure(err)
    }
  }

  suspend fun refreshCloudBootstrap(): ai.xopc.mobile.gateway.CloudBootstrap? =
    runCatching { withContext(Dispatchers.IO) { session.refreshCloudBootstrap() } }.getOrNull()

  suspend fun fetchCloudCompanionDevices(): List<ai.xopc.mobile.gateway.CloudCompanionDevice> =
    runCatching { withContext(Dispatchers.IO) { session.fetchCloudCompanionDevices() } }.getOrDefault(emptyList())

  suspend fun setCloudCompanionPaused(deviceId: String, paused: Boolean): Result<Unit> = runCatching {
    withContext(Dispatchers.IO) { session.setCloudCompanionPaused(deviceId, paused) }
  }

  suspend fun redeemCloudInvite(code: String): Result<Unit> = runCatching {
    withContext(Dispatchers.IO) { session.redeemCloudInvite(code) }
    adoptGateway(mutableState.value.profile)
  }

  suspend fun joinCloudWaitlist(): Result<Unit> = runCatching {
    withContext(Dispatchers.IO) { session.joinCloudWaitlist() }
  }

  suspend fun deleteCloudAccount(gatewayId: String): Result<Unit> = runCatching {
    val wasActive = mutableState.value.profile?.gatewayId == gatewayId
    if (wasActive) quiesceGateway()
    val next = withContext(Dispatchers.IO) { session.deleteCloudAccount(gatewayId) }
    runCatching {
      withContext(Dispatchers.IO) {
        conversations.removeGatewayLocal(gatewayId)
        noteDraftStore.removeGateway(gatewayId)
        chatStarters.clearGateway(gatewayId)
      }
    }
    if (wasActive) adoptGateway(next)
    else {
      val profiles = withContext(Dispatchers.IO) { session.savedProfiles() }
      mutableState.update { it.copy(gatewayProfiles = profiles, gatewayProbes = it.gatewayProbes - gatewayId) }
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
    if (ai.xopc.mobile.gateway.PairingProtocol.isCloudDownloadUrl(link)) {
      mutableState.update { it.copy(error = "CLOUD_DOWNLOAD_QR") }
      return
    }
    val oldProfile = mutableState.value.profile
    if (oldProfile != null && gatewayMutationBusy()) {
      mutableState.update { it.copy(error = "GATEWAY_OPERATION_BUSY", gatewayError = "GATEWAY_OPERATION_BUSY") }
      return
    }
    mutableState.update { it.copy(pairing = true, confirmationCode = null, error = null, gatewayError = null, gatewayChange = null) }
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
        val known = setOf("CLOUD_DOWNLOAD_QR", "INVALID_INVITATION", "INVALID_SECURE_ORIGIN", "PAIRING_EXPIRED", "PAIRING_REJECTED",
          "PAIRING_CANCELLED", "PAIRING_ALREADY_PENDING", "GATEWAY_IDENTITY_MISMATCH", "NO_VERIFIED_ROUTE")
        mutableState.update { it.copy(pairing = false, confirmationCode = null,
          error = error.message?.takeIf(known::contains) ?: "PAIRING_FAILED") }
        if (quiesced && session.currentProfile()?.gatewayId == oldProfile?.gatewayId) {
          connectRealtime(); loadConversations()
          mutableState.value.selectedConversationId?.let { selectConversation(it) }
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


  internal fun rememberChatTab(tab: MobileTab) {
    val chatTab = when (tab) {
      MobileTab.Ada -> LastChatTab.Ada
      MobileTab.Conversations -> LastChatTab.Conversations
      else -> return
    }
    if (mutableState.value.profile == null) return
    viewModelScope.launch(Dispatchers.IO) {
      runCatching { conversations.rememberLastChatTab(chatTab) }
    }
  }

  private fun rememberLastOrdinaryConversation(
    id: String,
    title: String? = null,
    agentId: String? = null,
    projectId: String? = null,
    markConversationsTab: Boolean = true,
  ) {
    val state = mutableState.value
    if (state.profile == null || id.isBlank() || id == state.me.agent?.conversationId || id in knownLocalDraftIds) return
    val existingSummary = state.conversationSummary(id)
    val ref = LastConversationReference(
      id = id,
      title = title?.takeIf(String::isNotBlank) ?: existingSummary?.title?.takeIf(String::isNotBlank),
      agentId = agentId?.takeIf(String::isNotBlank) ?: existingSummary?.agentId?.takeIf(String::isNotBlank),
      projectId = projectId?.takeIf(String::isNotBlank) ?: existingSummary?.projectId?.takeIf(String::isNotBlank),
    ).sanitized() ?: return
    mutableState.update { it.copy(rememberedLastConversation = ref) }
    viewModelScope.launch(Dispatchers.IO) {
      runCatching {
        conversations.rememberLastConversation(ref)
        if (markConversationsTab) conversations.rememberLastChatTab(LastChatTab.Conversations)
      }
    }
  }

  private fun clearLastOrdinaryConversation(id: String) {
    if (id.isBlank()) return
    mutableState.update { state ->
      if (state.rememberedLastConversation?.id == id) state.copy(rememberedLastConversation = null) else state
    }
    viewModelScope.launch(Dispatchers.IO) {
      runCatching { conversations.clearLastConversation(id) }
    }
  }

  internal fun saveCurrentChatSnapshot() {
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
    } else if (current.taskConversationTaskId == null && !current.automationConfigurationChat) {
      mutableState.update { it.copy(ordinaryChatSnapshot = snap) }
    }
  }

  internal fun selectConversationScoped(id: String, taskId: String?, remember: Boolean = taskId == null,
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
    modelLoadConnectionError = false
    agentLoadConnectionError = false
    contextLoadConnectionError = false
    runStateConnectionError = false
    clarificationJob?.cancel()
    clarificationAttempt = null
    secretRequestJob?.cancel()
    secretRequestPollJob?.cancel()
    secretRequestRevision++
    browserInteractionJob?.cancel()
    browserInteractionPollJob?.cancel()
    browserInteractionRevision++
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
    if (remember && !isKnownLocalDraft && taskId == null && !automationConfiguration &&
      id != mutableState.value.me.agent?.conversationId) {
      rememberLastOrdinaryConversation(
        id = id,
        title = summary?.title,
        agentId = summary?.agentId ?: cached?.selectedAgentId,
        projectId = summary?.projectId,
        markConversationsTab = true,
      )
    }
    mutableState.update { it.copy(selectedConversationId = id, desktopChatTarget = cached?.desktopChatTarget,
      sending = (inFlightSendsByConversation[id] ?: 0) > 0,
      approvalTier = "auto", interactionMode = "default", approvalGrants = emptyList(),
      approvalSaving = false, approvalError = null,
      taskConversationTaskId = taskId, localChatDraft = isKnownLocalDraft, restoringHomeChat = false,
      automationConfigurationChat = automationConfiguration,
      projectChatOriginId = projectChatOriginId ?: it.projectChatOriginId.takeIf { taskId != null || automationConfiguration },
      clarification = cached?.clarification, clarificationBusy = false, clarificationError = null,
      secretRequests = cached?.secretRequests.orEmpty(), secretRequestBusy = false, secretRequestError = null,
      browserInputForms = cached?.browserInputForms.orEmpty(), browserTakeovers = cached?.browserTakeovers.orEmpty(),
      chatScheduleState = cached?.chatScheduleState, chatScheduleBusy = false,
      taskScopeLoading = taskId == null && !hasCachedContent && !isKnownLocalDraft,
      messages = cached?.messages.orEmpty(),
      handoffFrom = cached?.handoffFrom,
      handoffs = cached?.handoffs.orEmpty(),
      handoffError = null,
      draftText = if (initialDraft.isNotBlank()) initialDraft else cached?.draftText.orEmpty(),
      draftRefs = cached?.draftRefs.orEmpty(),
      draftAttachments = cached?.draftAttachments.orEmpty(),
      draftReplyTo = cached?.draftReplyTo,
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
        replyWriteJob?.join()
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
            replyTo = runCatching { conversations.composerReplyTo(id) }.getOrNull(),
          )
        }
        val (local, composer, refs, attachments, migrated, replyTo) = restored
        if (migrated != null) outboxWake.trySend(Unit)
        if (revision == historyRevision) mutableState.update {
          val updated = it.copy(
            draftText = composer,
            draftRefs = refs,
            draftAttachments = attachments,
            draftReplyTo = replyTo,
            pendingInput = null,
            taskConversationTaskId = taskId ?: migrated?.taskId,
            localChatDraft = local != null,
            taskScopeLoading = !hasCachedContent && local == null && taskId == null && migrated?.taskId == null,
            selectedAgentId = local?.agentId?.takeIf(String::isNotBlank) ?: it.selectedAgentId,
          )
          if (updated == it) it else updated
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
            mutableState.update {
              val nextMessages = if (it.messages == history.messages) it.messages else history.messages
              val nextHandoffs = if (it.handoffs == history.handoffs) it.handoffs else history.handoffs
              val nextBefore = history.nextBeforeCursor?.takeIf { _ -> history.transcriptId != null }
              val nextAgentId = history.agentId ?: it.conversationSummary(id)?.agentId.orEmpty()
              val updated = it.copy(
                messages = nextMessages,
                handoffFrom = history.handoffFrom,
                handoffs = nextHandoffs,
                historyLoading = false,
                draftModelReady = true,
                historyTranscriptId = history.transcriptId,
                historyLastSeq = history.lastSeq,
                historyBefore = nextBefore,
                selectedAgentId = nextAgentId,
              )
              if (updated == it) it else updated
            }
            if (remember && taskId == null && !automationConfiguration &&
              id != mutableState.value.me.agent?.conversationId) {
              val latestSummary = mutableState.value.conversationSummary(id)
              rememberLastOrdinaryConversation(
                id = id,
                title = latestSummary?.title,
                agentId = history.agentId ?: latestSummary?.agentId,
                projectId = latestSummary?.projectId,
                markConversationsTab = true,
              )
            }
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
          if (revision == historyRevision) refreshBrowserInteractions()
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
        if (id != mutableState.value.me.agent?.conversationId &&
          error is ai.xopc.mobile.gateway.GatewayHttpException && error.status == 404) {
          cachedChatSnapshots.remove(id)
          clearLastOrdinaryConversation(id)
          withContext(Dispatchers.IO) { session.clearMainConversationId(id) }
          mutableState.update {
            it.copy(unavailableConversationId = id, unavailableConversationRevision = it.unavailableConversationRevision + 1)
          }
          if (fallbackToAssistant && revision == historyRevision) openAssistant(remember = false)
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


  internal fun refreshSelectedHistory(id: String) {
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

  internal suspend fun fetchActiveRunAfterInterruption(id: String): String? {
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

  internal fun refreshRunState(id: String) {
    if (mutableState.value.selectedConversationId != id) return
    runStateJob?.cancel()
    runStateJob = viewModelScope.launch {
      try {
        val previousRunId = mutableState.value.activeRunId
        val runId = fetchActiveRunAfterInterruption(id)
        runStateConnectionError = false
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
            refreshBrowserInteractions()
          } else {
            syncSecretRequestPolling()
            syncBrowserInteractionPolling()
          }
        }
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        Log.w("GatewayViewModel", "Failed to refresh run state (${error.javaClass.simpleName}: ${error.message})")
        val current = mutableState.value
        if (current.selectedConversationId == id) {
          val networkError = error.isChatConnectionError()
          runStateConnectionError = networkError
          // While realtime is still connecting/reconnecting, refreshChatAfterConnection will re-check
          // run state automatically once connected instead of flashing a transient error banner.
          if (!networkError || current.realtimeStatus == "connected") {
            mutableState.update { it.copy(stopError = true) }
          }
        }
      }
    }
  }

  fun observeNextTurnSuggestion(locale: String?) {
    suggestionLocale = locale
    refreshNextTurnSuggestion()
  }

  internal fun refreshNextTurnSuggestion() {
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
          val (status, suggestion) = withContext(Dispatchers.IO) { conversations.nextTurnSuggestion(id, locale) }
          val latest = mutableState.value
          if (latest.profile?.gatewayId != profile.gatewayId || latest.profile.deviceId != profile.deviceId ||
            latest.selectedConversationId != id ||
            latest.historyTranscriptId != transcriptId || !latest.canSuggestNextTurn()) return@launch
          if (status == "ready" && suggestion != null && suggestion.id != consumedSuggestion && suggestion.conversationId == id &&
            suggestion.transcriptId == transcriptId && suggestion.locale == locale &&
            (latest.selectedAgentId.isEmpty() || latest.selectedAgentId == suggestion.agentId) &&
            suggestion.expiresAt > System.currentTimeMillis() && suggestion.prompt.isNotBlank()) {
            suggestionOwner = profile.gatewayId to profile.deviceId
            mutableState.update { it.copy(nextTurnSuggestion = suggestion) }
            delay((suggestion.expiresAt - System.currentTimeMillis()).coerceAtLeast(0))
            mutableState.update { it.copy(nextTurnSuggestion = null) }
            return@launch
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
      current.draftReplyTo != null ||
      current.pendingInput != null || !current.canSuggestNextTurn() || current.sending ||
      current.attachmentLoading || current.isConversationDeleting(conversationId) ||
      current.taskScopeLoading || !current.draftModelReady || current.realtimeStatus != "connected") return false
    val suggestion = current.nextTurnSuggestion ?: return false
    val profile = current.profile ?: return false
    if (id != suggestion.id || suggestionOwner != (profile.gatewayId to profile.deviceId) ||
      conversationId != suggestion.conversationId || current.historyTranscriptId != suggestion.transcriptId ||
      suggestion.expiresAt <= System.currentTimeMillis()) return false
    consumedSuggestion = id
    mutableState.update { it.copy(nextTurnSuggestion = null) }
    return sendContent(conversationId, suggestion.prompt, refsOverride = emptyList(), attachmentsOverride = emptyList(),
      preserveDraft = false, replyToOverride = null, useReplyToOverride = true)
  }

  fun changeDraft(text: String) {
    val current = mutableState.value
    val id = current.selectedConversationId ?: return
    val gatewayId = current.profile?.gatewayId ?: return
    if (current.isConversationDeleting(id) || current.historyLoading) return
    if (text.length > 32_000) return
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
      preserveDraft = true, replyToOverride = null, useReplyToOverride = true)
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
        decodeChatThumbnail(bytes, 1024)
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

  internal fun importDraftAttachments(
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

  fun setDraftReplyTo(replyTo: MessageReplyTo?) {
    val current = mutableState.value
    val id = current.selectedConversationId ?: return
    val gatewayId = current.profile?.gatewayId ?: return
    if (current.isConversationDeleting(id) || current.historyLoading) return
    val previous = current.draftReplyTo
    if (previous == replyTo) return
    mutableState.update { it.copy(draftReplyTo = replyTo) }
    replyWriteJob?.cancel()
    replyWriteJob = viewModelScope.launch {
      try {
        runInterruptible(Dispatchers.IO) {
          synchronized(session) {
            if (session.currentProfile()?.gatewayId == gatewayId) conversations.saveComposerReplyTo(id, replyTo)
          }
        }
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        if (mutableState.value.selectedConversationId == id) {
          mutableState.update { it.copy(chatError = true, draftReplyTo = previous) }
        }
      }
    }
  }

  internal fun persistDraftRefs(id: String, refs: List<ConversationContextRef>,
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

  suspend fun loadAgentStoreCatalog(query: String, page: Int, locale: String): ai.xopc.mobile.gateway.StoreAgentCatalogPage {
    return runInterruptible(Dispatchers.IO) {
      ai.xopc.mobile.gateway.AgentStoreRepository(session).list(query, page, locale)
    }
  }

  suspend fun loadAgentStoreDetail(packageName: String, locale: String): ai.xopc.mobile.gateway.StoreAgentDetail {
    return runInterruptible(Dispatchers.IO) {
      ai.xopc.mobile.gateway.AgentStoreRepository(session).detail(packageName, locale)
    }
  }

  suspend fun installStoreAgent(packageName: String, locale: String): ai.xopc.mobile.gateway.StoreAgentInstallResult {
    return runInterruptible(Dispatchers.IO) {
      ai.xopc.mobile.gateway.AgentStoreRepository(session).install(packageName, locale, includeRoutines = false)
    }
  }

  internal suspend fun companionRequest(gatewayId: String, path: String, method: String, body: String): JSONObject =
    runInterruptible(Dispatchers.IO) {
      check(path.startsWith("/api/execution/") || path.startsWith("/api/endpoint-tools/targets/") ||
        path == "/api/endpoint-tools/compatibility")
      val response = JSONObject(session.request(path, method, body, expectedGatewayId = gatewayId))
      check(response.optBoolean("ok"))
      response.optJSONObject("payload") ?: JSONObject()
    }

  internal fun refreshDesktopTarget(conversationId: String) {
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

  internal fun openCapabilityConversation(profile: ai.xopc.mobile.gateway.GatewayProfile, conversationId: String) {
    val active = mutableState.value.profile
    if (active?.gatewayId != profile.gatewayId || active.deviceId != profile.deviceId) return
    selectConversation(conversationId)
    mutableState.update { it.copy(chatNavigationId = conversationId) }
  }

  fun createAgentConversation(agentId: String) {
    createConversationFor(agentId, false, resolveRememberedScope = true)
  }

  fun startCapabilityChat(prompt: String, agentSetupLanguage: String?) {
    val trimmed = prompt.trim()
    val seeded = if (agentSetupLanguage != null && !trimmed.startsWith("/skill:")) {
      if (trimmed.isEmpty()) "/skill:design-agent " else "/skill:design-agent $trimmed"
    } else trimmed
    openAssistant(remember = true, initialDraft = seeded)
  }

  fun createConversation() {
    val current = mutableState.value
    val projectChatOriginId = current.projectChatOriginId
    createConversationFor(current.defaultAgentId, false,
      projectChatOriginId = projectChatOriginId, retainCurrentProject = projectChatOriginId != null,
      resolveRememberedScope = projectChatOriginId == null)
  }

  internal data class ResolvedOrdinaryDraftArgs(
    val agentId: String,
    val projectId: String?,
    val executionMode: String?,
  )

  internal fun currentDraftProjectId(source: ConnectionUiState, id: String): String? {
    source.context?.let { return it.project?.id }
    if (source.realtimeStatus == "connected") {
      runCatching { conversations.context(id) }.getOrNull()?.let { return it.project?.id }
    }
    return source.projectChatOriginId ?: source.conversationSummary(id)?.projectId ?: conversations.draft(id)?.projectId
  }

  internal fun resolveOrdinaryDraftArgs(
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

  internal suspend fun createOrdinaryDraftInternal(inheritCurrent: Boolean): String {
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
    mutableState.update {
      if (it.chatNavigationId == id) it.copy(chatNavigationId = null, chatNavigationFocusComposer = false) else it
    }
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
          browserInteractionJob?.cancel()
          browserInteractionPollJob?.cancel()
          browserInteractionRevision++
          contextRevision++
          realtime.watchRun(null)
          mutableState.update { it.copy(selectedConversationId = null, messages = emptyList(), draftText = "",
            historyLoading = false, draftModelLoading = false, draftModelReady = true,
            activeRunId = null, liveMessages = emptyList(), pendingInput = null,
            clarification = null, clarificationBusy = false, clarificationError = null,
            secretRequests = emptyList(), secretRequestBusy = false, secretRequestError = null,
            browserInputForms = emptyList(), browserTakeovers = emptyList(),
            runProgress = AssistantRunProgress(),
            models = emptyList(), selectedModelId = "", agents = emptyList(), agentAvatars = emptyMap(), selectedAgentId = "",
            context = null, contextLoading = false, taskWelcome = null, projectWelcome = null,
            unavailableConversationId = id, unavailableConversationRevision = it.unavailableConversationRevision + 1) }
          openAssistant(remember = false)
        } else {
          cachedChatSnapshots.remove(id)
          if (mutableState.value.ordinaryChatSnapshot?.conversationId == id) {
            mutableState.update { it.copy(ordinaryChatSnapshot = null) }
          }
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
        mutableState.update { state ->
          val display = state.sidebarDisplay
          state.copy(
            renamingConversation = false,
            renameDraftId = null,
            recentConversationsLoading = false,
            renameDraftText = "",
            recentConversations = state.recentConversations?.map { row ->
              if (row.id == id) row.copy(title = name) else row
            },
            conversations = state.conversations.map { item ->
              if (item.id == id) item.copy(title = name) else item
            },
            sidebarDisplay = display.copy(
              pinnedSessions = display.pinnedSessions.map { row -> if (row.id == id) row.copy(title = name) else row },
              inboxSessions = display.inboxSessions.map { row -> if (row.id == id) row.copy(title = name) else row },
              archivedConversations = display.archivedConversations.map { row -> if (row.id == id) row.copy(title = name) else row },
              projectGroups = display.projectGroups.map { group ->
                group.copy(sessions = group.sessions.map { row -> if (row.id == id) row.copy(title = name) else row })
              },
            ),
            rememberedLastConversation = state.rememberedLastConversation?.let { ref ->
              if (ref.id == id) ref.copy(title = name) else ref
            },
          )
        }
        withContext(Dispatchers.IO) { runCatching { conversations.updateLastConversationTitle(id, name) } }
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
        if (archived) clearLastOrdinaryConversation(id)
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
        val display = mutableState.value.sidebarDisplay
        if (!archived) {
          if (display.groupBy == SidebarGroupBy.Projects) loadSidebarProjects()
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
      current.renamingConversation) return
    val targets = ids.distinct().mapNotNull { id ->
      current.conversationSummary(id)?.takeUnless { it.isLocalDraft || current.isConversationDeleting(id) }
    }
    if (targets.isEmpty() || (action == "delete" && targets.any {
      it.id == current.selectedConversationId && (current.sending || current.activeRunId != null || current.pendingInput != null)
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
            } else if (action == "archive" && item.status != "archived" &&
              mutableState.value.profile?.gatewayId == gatewayId) {
              clearLastOrdinaryConversation(item.id)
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

  internal fun finishConversationDeletion(id: String, gatewayId: String) {
    val current = mutableState.value
    val wasSelected = current.selectedConversationId == id
    knownLocalDraftIds -= id
    cachedChatSnapshots.remove(id)
    if (current.ordinaryChatSnapshot?.conversationId == id) {
      mutableState.update { it.copy(ordinaryChatSnapshot = null) }
    }
    clearLastOrdinaryConversation(id)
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
      browserInteractionJob?.cancel()
      browserInteractionPollJob?.cancel()
      browserInteractionRevision++
      chatScheduleJob?.cancel()
      chatScheduleRevision++
      historyRevision++
      contextRevision++
      realtime.watchRun(null)
    }
    mutableState.update { state ->
      val display = state.sidebarDisplay
      val archivedBefore = display.archivedConversations.size
      val nextArchived = display.archivedConversations.filterNot { it.id == id }
      val removedArchived = archivedBefore - nextArchived.size
      val updatedDisplay = display.copy(
        pinnedSessions = display.pinnedSessions.filterNot { it.id == id },
        inboxSessions = display.inboxSessions.filterNot { it.id == id },
        archivedConversations = nextArchived,
        archivedNextOffset = display.archivedNextOffset?.let { offset ->
          if (removedArchived > 0) (offset - removedArchived).coerceAtLeast(0) else offset
        },
        projectGroups = display.projectGroups.map { group ->
          val remaining = group.sessions.filterNot { it.id == id }
          val removed = group.sessions.size - remaining.size
          group.copy(sessions = remaining, sessionTotal = maxOf(remaining.size, group.sessionTotal - removed))
        },
      )
      val updated = state.copy(
        hiddenConversationIds = state.hiddenConversationIds + id,
        recentConversations = state.recentConversations?.filterNot { it.id == id },
        recentConversationsNextOffset = state.recentConversationsNextOffset?.let {
          if (state.recentConversationsNextCursor == null && state.recentConversations.orEmpty().any { row -> row.id == id }) {
            (it - 1).coerceAtLeast(0)
          } else it
        },
        conversations = state.conversations.filterNot { it.id == id },
        sidebarDisplay = updatedDisplay,
        unavailableConversationId = id,
        unavailableConversationRevision = state.unavailableConversationRevision + 1,
      )
      if (!wasSelected) updated else updated.copy(selectedConversationId = null, messages = emptyList(),
        draftText = "", draftRefs = emptyList(), draftAttachments = emptyList(), draftReplyTo = null,
        historyLoading = false, activeRunId = null, liveMessages = emptyList(), clarification = null,
        clarificationBusy = false, clarificationError = null, secretRequests = emptyList(),
        secretRequestBusy = false, secretRequestError = null,
        browserInputForms = emptyList(), browserTakeovers = emptyList(), runProgress = AssistantRunProgress(),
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
        }
        mutableState.update { it.copy(chatNavigationId = result.conversationId) }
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

  internal fun createConversationFor(agentId: String, discardCurrentDraft: Boolean,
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
        knownLocalDraftIds += draft.conversationId
        if (projectChatOriginId != null) selectProjectConversation(draft.conversationId, projectChatOriginId)
        else selectConversation(draft.conversationId)
        mutableState.update {
          it.copy(
            selectedAgentId = draft.agentId.ifBlank { it.selectedAgentId },
            chatNavigationId = draft.conversationId,
          )
        }
        loadConversations()
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        mutableState.update { it.copy(creatingConversation = false, chatError = true) }
      }
    }
  }

  internal suspend fun drainOutbox() {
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
        if (current() && head.startsConversation) {
          knownLocalDraftIds -= head.conversationId
          if (head.input.taskId == null && !mutableState.value.automationConfigurationChat &&
            head.conversationId != mutableState.value.me.agent?.conversationId) {
            rememberLastOrdinaryConversation(
              id = head.conversationId,
              agentId = mutableState.value.selectedAgentId,
              markConversationsTab = true,
            )
          }
        }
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
                replyTo = head.input.replyTo,
                clientMessageId = msgId,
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

  internal suspend fun enqueueChat(profile: GatewayProfile, entry: QueuedChatInput) {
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
        if (input.replyTo != null && conversations.composerReplyTo(id) == input.replyTo) {
          conversations.saveComposerReplyTo(id, null)
        }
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
        draftReplyTo = if (input.replyTo != null && state.draftReplyTo == input.replyTo) null else state.draftReplyTo,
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

  internal fun sendContent(id: String, content: String, modelPrepared: Boolean = false,
    refsOverride: List<ConversationContextRef>? = null,
    attachmentsOverride: List<ChatAttachment>? = null, preserveDraft: Boolean = false,
    replyToOverride: MessageReplyTo? = null, useReplyToOverride: Boolean = false): Boolean {
    val original = mutableState.value
    val profile = original.profile ?: return false
    val queueable = !preserveDraft && original.canQueueChat(content)
    val waiting = original.queuedInputs.any { it.conversationId == id }
    val refs = refsOverride ?: mutableState.value.draftRefs
    val attachments = attachmentsOverride ?: mutableState.value.draftAttachments
    val replyTo = if (useReplyToOverride) replyToOverride else mutableState.value.draftReplyTo
    if ((content.isBlank() && refs.isEmpty() && attachments.isEmpty()) ||
      mutableState.value.selectedConversationId != id ||
      mutableState.value.attachmentLoading ||
      mutableState.value.isConversationDeleting(id) ||
      mutableState.value.taskScopeLoading ||
      (!modelPrepared && !original.draftModelReady && !(queueable && original.realtimeStatus != "connected")) ||
      ((original.realtimeStatus != "connected" || waiting) && !queueable)) return false
    val clientMessageId = UUID.randomUUID().toString()
    val queued = QueuedChatInput(id, if (original.localChatDraft) "" else original.historyTranscriptId.orEmpty(),
      PendingInput(clientMessageId, content, original.taskConversationTaskId, refs, attachments, replyTo),
      startsConversation = original.localChatDraft)
    val optimisticText = content.ifBlank { (attachments.map { it.name } + refs.map { it.title }).joinToString("\n") }
    val clearDraftImmediately = !preserveDraft
    if (clearDraftImmediately) {
      draftWriteJob?.cancel()
      replyWriteJob?.cancel()
    }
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
      replyTo = replyTo,
      clientMessageId = clientMessageId,
    )
    mutableState.update { it.copy(sending = true, sendError = false, sendErrorDetail = null,
      pendingInput = null,
      clarification = null,
      draftText = if (clearDraftImmediately) "" else it.draftText,
      draftRefs = if (clearDraftImmediately) emptyList() else it.draftRefs,
      draftAttachments = if (clearDraftImmediately) emptyList() else it.draftAttachments,
      draftReplyTo = if (clearDraftImmediately) null else it.draftReplyTo,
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
            if (clearDraftImmediately) {
              runCatching { conversations.saveComposerDraft(id, "") }
              if (replyTo != null) runCatching { conversations.saveComposerReplyTo(id, null) }
            }
            if (taskId != null) conversations.sendTask(taskId, id, content, realtime.turnClaim(), refs, attachments, clientMessageId, replyTo)
            else conversations.send(id, content, realtime.turnClaim(), refs, attachments, clientMessageId, replyTo = replyTo)
          }
          knownLocalDraftIds -= id
          val sameRun = runId.isNotBlank() && mutableState.value.activeRunId == runId && mutableState.value.realtimeStatus == "connected"
          val hasMoreInFlight = (inFlightSendsByConversation[id] ?: 0) > 1
          if (mutableState.value.selectedConversationId == id) {
            if (!sameRun && !hasMoreInFlight) discardStream()
            val clearDraft = !preserveDraft && !clearDraftImmediately && mutableState.value.draftText == content
            if (clearDraft) runInterruptible(Dispatchers.IO) {
              conversations.saveComposerDraft(id, "")
              if (replyTo != null) conversations.saveComposerReplyTo(id, null)
            }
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
                draftReplyTo = if (clearDraft && state.draftReplyTo == replyTo) null else state.draftReplyTo,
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
            val restoreDraft = clearDraftImmediately && state.draftText.isEmpty() && state.draftRefs.isEmpty() && state.draftAttachments.isEmpty() && state.draftReplyTo == null
            state.copy(
              draftText = if (restoreDraft) content else state.draftText,
              draftRefs = if (restoreDraft) refs else state.draftRefs,
              draftAttachments = if (restoreDraft) attachments else state.draftAttachments,
              draftReplyTo = if (restoreDraft) replyTo else state.draftReplyTo,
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
                refreshBrowserInteractions()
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
