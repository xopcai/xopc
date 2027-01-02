package ai.xopc.mobile

import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.runtime.rememberNavBackStack
import androidx.navigation3.ui.NavDisplay
import ai.xopc.mobile.ui.main.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.runtime.LaunchedEffect
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect

@Composable
fun MainNavigation(appearanceMode: String, onAppearanceModeChange: (String) -> Unit,
  colorScheme: String, onColorSchemeChange: (String) -> Unit,
  language: String, onLanguageChange: (String) -> Unit) {
  val backStack = rememberNavBackStack(Main)

  NavDisplay(
    backStack = backStack,
    onBack = { if (backStack.size > 1) backStack.removeLastOrNull() },
    entryProvider =
      entryProvider {
        entry<Main> {
          val gateway: GatewayViewModel = viewModel()
          val appUpdate: AppUpdateViewModel = viewModel()
          val connection by gateway.state.collectAsStateWithLifecycle()
          val appUpdateState by appUpdate.state.collectAsStateWithLifecycle()
          val catalogLocale = LocalConfiguration.current.locales[0].toLanguageTag()
          LaunchedEffect(gateway) { gateway.restore(prepareOrdinaryHomeDraft = true) }
          LaunchedEffect(appUpdate) { appUpdate.start(catalogLocale) }
          GatewayForegroundRecovery(
            onForeground = {
              gateway.onForeground()
              appUpdate.onForeground(catalogLocale)
            },
            onBackground = gateway::onBackground,
          )
          val motionAllowed = observeMotionAllowed()
          CompositionLocalProvider(
            LocalChatA2uiRequest provides gateway::requestA2uiSurface,
            LocalMotionAllowed provides motionAllowed,
            LocalCloudAuthActions provides CloudAuthActions(
              enabled = true,
              fetchAuthProviders = gateway::fetchCloudAuthProviders,
              startSocialSignIn = gateway::startCloudSocialSignIn,
              completeSocialSignIn = gateway::completeCloudSocialSignIn,
              sendOtp = gateway::sendCloudOtp,
              signInWithOtp = gateway::signInCloudWithOtp,
              refreshBootstrap = gateway::refreshCloudBootstrap,
              fetchCompanionDevices = gateway::fetchCloudCompanionDevices,
              setCompanionPaused = gateway::setCloudCompanionPaused,
              redeemInvite = gateway::redeemCloudInvite,
              joinWaitlist = gateway::joinCloudWaitlist,
              signOutCloud = gateway::removeGateway,
              deleteCloudAccount = gateway::deleteCloudAccount,
            ),
          ) {
          MainScreen(gatewaySession = gateway.session, browserPreviewAccess = gateway.browserPreview,
            mobilePush = gateway.mobilePush, connection = connection, onPair = gateway::pair,
            onCancelPairing = gateway::cancelPairing,
            onSearchExternalConversations = gateway::searchExternalConversations,
            onAppendExternalFiles = gateway::appendExternalFiles,
            appearanceMode = appearanceMode, onAppearanceModeChange = onAppearanceModeChange,
            colorScheme = colorScheme, onColorSchemeChange = onColorSchemeChange,
            language = language, onLanguageChange = onLanguageChange,
            onConversationSearchChange = gateway::updateConversationSearch,
            onConversationScope = gateway::setConversationHistoryScope,
            onRefreshConversations = { gateway.loadConversations() },
            onRefreshRecentConversations = gateway::loadRecentConversations,
            sidebarDisplayActions = ai.xopc.mobile.ui.main.SidebarDisplayActions(
              onSelectGroupBy = gateway::setSidebarGroupBy,
              onSelectSortBy = gateway::setSidebarSortBy,
              onSelectFilter = gateway::setSidebarFilter,
              onToggleArchivedOnly = gateway::setSidebarArchivedOnly,
              onToggleProjectCollapsed = gateway::toggleSidebarProjectCollapsed,
              onToggleAllProjectsCollapsed = gateway::toggleAllSidebarProjectsCollapsed,
              onToggleProjectExpanded = gateway::toggleSidebarProjectExpanded,
              onReloadProjects = gateway::loadSidebarProjects,
              onLoadMoreArchived = { gateway.loadSidebarArchived(more = true) },
              onRetryArchived = { gateway.loadSidebarArchived(more = connection.sidebarDisplay.archivedNextOffset != null) },
            ),
            onRefreshAssistantUnread = gateway::refreshAssistantUnread,
            onUpdateUnreadViewingContext = gateway::updateUnreadViewingContext,
            onMarkConversationRead = gateway::markConversationRead,
            onMarkAllConversationsRead = { gateway.markAllOrdinaryConversationsRead() },
            onClearConversationsUnread = { onResult -> gateway.markAllOrdinaryConversationsRead(onResult) },
            onClearAssistantUnread = { onResult -> gateway.markAssistantAllRead(onResult) },
            onLoadMoreRecentConversations = gateway::loadMoreRecentConversations,
            onLoadCapabilities = { gateway.loadCapabilities(it, catalogLocale) },
            agentStoreActions = ai.xopc.mobile.ui.main.AgentStoreActions(
              list = { query, page -> gateway.loadAgentStoreCatalog(query, page, catalogLocale) },
              detail = { pkg -> gateway.loadAgentStoreDetail(pkg, catalogLocale) },
              install = { pkg -> gateway.installStoreAgent(pkg, catalogLocale) },
            ),
            onLoadCapabilityDevices = gateway::loadCapabilityDevices,
            onSetDeviceCapability = gateway::setDeviceCapabilityAccess,
            onUseConnectedComputer = gateway::useConnectedComputer,
            onShareDeviceConnectionFile = gateway::useLocalConnectionFile,
            onReselectConnectedComputer = gateway::reselectConnectedComputer,
            companionRequest = gateway::companionRequest,
            onCapabilitySetupChat = { prompt, agentSetup ->
              gateway.startCapabilityChat(prompt, if (agentSetup) if (catalogLocale.startsWith("zh")) "zh-CN" else "en" else null)
            },
            onCapabilityPanel = { category, id, body -> gateway.loadCapabilityPanel(category, id, catalogLocale, body) },
            onCreateAgentConversation = gateway::createAgentConversation,
            onLoadMoreConversations = gateway::loadMoreConversations,
            onLoadOlderHistory = gateway::loadOlderHistory,
            onSelectConversation = gateway::selectConversation, onCreateConversation = gateway::createConversation,
            onCreateOrdinaryDraft = gateway::createOrdinaryDraft,
            onCreateInChatDraft = gateway::createInChatDraft,
            onRestoreConversation = gateway::restoreConversation, onRetryConversation = gateway::retryConversation,
            onSelectProjectConversation = gateway::selectProjectConversation,
            onRetryChatNetwork = gateway::retryChatNetwork,
            onCreateProjectConversation = gateway::createProjectConversation,
            onSelectTaskChildConversation = gateway::selectTaskChildConversation,
            onDiscardDraft = gateway::discardLocalDraft,
            onBeginRename = gateway::beginRename, onRenameDraftChange = gateway::changeRenameDraft,
            onSaveRename = gateway::saveRename, onCancelRename = gateway::cancelRename,
            onTogglePin = gateway::togglePin,
            onToggleArchive = gateway::toggleArchive,
            onBatchConversations = gateway::batchConversations,
            onBeginConversationShare = gateway::beginConversationShare,
            onConfirmConversationShare = gateway::confirmConversationShare,
            onDismissConversationShare = gateway::dismissConversationShare,
            onRevokeConversationShare = gateway::revokeConversationShare,
            onScheduleDelete = gateway::scheduleDelete, onUndoDelete = gateway::undoDelete,
            onDismissComposerErrors = gateway::dismissComposerErrors,
            onChatNavigationHandled = gateway::chatNavigationHandled,
            onDraftChange = gateway::changeDraft, onSendMessage = gateway::sendMessage,
            onObserveSuggestion = gateway::observeNextTurnSuggestion, onSendSuggestion = gateway::sendNextTurnSuggestion,
            onLoadComposerPalette = gateway::loadComposerPalette,
            onAddDraftAttachments = gateway::addDraftAttachments,
            onAddCapturedDraftAttachment = gateway::addCapturedDraftAttachment,
            onRemoveDraftAttachment = gateway::removeDraftAttachment,
            onPreviewDraftImage = gateway::previewDraftImage,
            onPreviewDraftFile = gateway::previewDraftFile,
            onRemoveDraftRef = gateway::removeDraftRef,
            onLoadReferences = gateway::loadReferences, onAddDraftRef = gateway::addDraftRef,
            onSetDraftReplyTo = gateway::setDraftReplyTo,
            onRetryPendingInput = gateway::retryPendingInput,
            onRetryQueuedInput = gateway::retryQueuedInput,
            onStopRun = gateway::stopRun,
            onReloadModels = gateway::loadModels, onSelectModel = gateway::selectModel,
            onSelectThinking = gateway::selectThinking, onSelectServiceTier = gateway::selectServiceTier,
            approvalPolicyActions = ApprovalPolicyActions(
              onReload = gateway::loadInteractionPolicy,
              onSelectTier = gateway::selectApprovalTier,
              onSetPlanMode = gateway::setPlanMode,
              onRevokeGrant = gateway::revokeApprovalGrant,
            ),
            onReloadAgents = gateway::loadAgents, onSwitchAgent = gateway::switchAgent,
            onSwitchAgentInProject = gateway::switchAgentInProject,
            onHandoffAgent = gateway::handoffAgent,
            onClearHandoffError = gateway::clearHandoffError,
            onReloadContext = gateway::loadContext,
            onLoadContextPanel = gateway::loadContextPanel,
            onSetContextDirectory = gateway::setContextDirectory,
            onAddContextFile = gateway::addContextFile,
            onCreateContextConversation = gateway::createContextConversation,
            onRefreshClarification = gateway::refreshClarification,
            onRespondToClarification = gateway::respondToClarification,
            onRefreshChatSchedule = gateway::refreshChatSchedule,
            onCreateChatSchedule = gateway::createChatSchedule,
            onUpdateChatSchedule = gateway::updateChatSchedule,
            onDeleteChatSchedule = gateway::deleteChatSchedule,
            onActivateChatScheduleDraft = gateway::activateChatScheduleDraft,
            onCancelChatScheduleDraft = gateway::cancelChatScheduleDraft,
            onTriggerChatScheduleNow = gateway::triggerChatScheduleNow,
            onRefreshConnectionWait = gateway::refreshConnectionWait,
            onConnectionWaitAction = gateway::actOnConnectionWait,
            onLoadAutomations = gateway::loadAutomations,
            onOpenAutomationConversation = gateway::openAutomationConversation,
            onCloseAutomationConversation = gateway::closeAutomationConversation,
            onLoadAutomationRunEvents = gateway::loadRunEvents,
            onRefreshAutomationDetail = { refreshList -> gateway.refreshSelectedAutomationAndRuns(refreshList = refreshList) },
            onSendAutomationRepairPrompt = gateway::sendAutomationRepairPrompt,
            onAutomationAction = gateway::actOnAutomation,
            assistantOverviewAccess = gateway.assistantOverviewAccess,
            onRequestAutomationConfiguration = gateway::requestAutomationConfiguration,
            onShowAutomationConfiguration = gateway::showAutomationConfiguration,
            onUpdateAutomation = gateway::updateAutomation,
            onDeleteAutomation = gateway::deleteAutomation,
            onLoadNotes = gateway::loadNotes,
            onNoteFileSpaces = gateway::noteFileSpaces,
            onNoteFiles = gateway::noteFiles,
            onNoteFileContent = gateway::noteFileContent,
            onUploadSpaceFile = gateway::uploadSpaceFile,
            noteRecordings = gateway.noteRecordings,
            onLoadMoreNotes = gateway::loadMoreNotes,
            onOpenNote = gateway::openNote,
            noteActions = remember(gateway) {
              NoteEditorActions(
                onNewNote = gateway::beginNoteDraft,
                onNoteDraftChange = gateway::changeNoteDraft,
                onSaveNoteDraft = gateway::saveNoteDraft,
                onDiscardEmptyNoteDraft = gateway::discardEmptyNoteDraft,
                onCreatedNoteHandled = gateway::noteCreationNavigationHandled,
                onOpenNoteDraft = gateway::openNoteDraft,
                onEditNote = gateway::beginEditNote,
                onResolveNoteConflict = gateway::resolveNoteConflict,
                onNoteMetadataChange = gateway::updateNoteMetadata,
                onLoadNoteHistory = gateway::loadNoteHistory,
                onLoadNoteSnapshot = gateway::loadNoteSnapshot,
                onRestoreNoteSnapshot = gateway::restoreNoteSnapshotToDraft,
                onNoteRestorationHandled = gateway::noteSnapshotRestorationHandled,
                onDeleteNote = gateway::deleteNote,
                onNoteDeletionHandled = gateway::noteDeletionHandled,
                onShareNote = gateway::shareNote,
                onDismissNoteShare = gateway::dismissNoteShare,
                onAppendNoteTimestamp = gateway::appendNoteTimestamp,
                onUpdateNoteItemMetadata = gateway::updateNoteItemMetadata,
                onDeleteNoteItem = gateway::deleteNoteItem,
                onContinueNoteChat = gateway::openNoteConversation,
                onAttachNoteFile = gateway::attachNoteFile,
                onAttachNoteVoice = gateway::attachNoteVoice,
                onLoadNoteAttachment = gateway::noteAttachmentBytes,
                onToggleNoteTask = gateway::toggleNoteTask,
                onNoteInsertBlockChange = gateway::setNoteInsertAfterBlockIndex,
              )
            },
            onLoadShares = gateway::loadShares,
            onCloseShares = gateway::closeShareCenter,
            onRevokeShare = gateway::revokeShare,
            onExtendShare = gateway::extendShare,
            memoryRepository = gateway.memoryRepository,
            onLoadAssistant = gateway::loadAssistant,
            onOpenAssistant = gateway::openAssistant,
            onLoadAssistantVoiceSettings = gateway::loadAssistantVoiceSettings,
            onUpdateAssistantProfile = gateway::updateAssistantProfile,
            onUpdateAssistantMessageReactions = gateway::updateAssistantMessageReactions,
            onLoadAssistantApprovalPolicy = gateway::loadAssistantApprovalPolicy,
            onSaveAssistantApprovalPolicy = gateway::saveAssistantApprovalPolicy,
            onResetAssistantConversation = gateway::resetAssistantConversation,
            onLoadAssistantModel = gateway::loadAssistantModel,
            onSaveAssistantModel = gateway::saveAssistantModel,
            onLoadProactivity = gateway::loadProactivity,
            onSaveProactivity = gateway::saveProactivity,
            onUploadAssistantAvatar = gateway::uploadAssistantAvatar,
            onOpenGatewayProfiles = gateway::openGatewayProfiles,
            onProbeGateway = gateway::probeGateway,
            onActivateGateway = gateway::activateGateway,
            onSelectGatewayRoute = gateway::selectGatewayRoute,
            onRenameGateway = gateway::renameGateway,
            onRemoveGateway = gateway::removeGateway,
            onAutomationRunAction = gateway::actOnAutomationRun,
            onRefreshProgressTasks = gateway::refreshProgressTasks,
            onLoadMoreProgressTasks = gateway::loadMoreProgressTasks,
            onOpenProgressTask = gateway::openProgressTask,
            onProgressTaskCommand = gateway::commandProgressTask,
            onResumeProgressTask = gateway::resumeProgressTask,
            onStartProgressTask = gateway::startProgressTask,
            onCreateTaskWithChat = gateway::createTaskWithChat,
            onLoadProgressProjects = gateway::loadProgressProjects,
            onOpenProgressProject = gateway::openProgressProject,
            onWriteProgressProject = gateway::writeProgressProject,
            onCreateProjectNote = gateway::beginProjectNoteDraft,
            onCreateProgressTask = gateway::createProgressTask,
            onResolveTaskConversation = gateway::resolveTaskConversation,
            onRestoreTaskConversation = gateway::restoreTaskConversation,
            onSaveProgressTask = gateway::saveProgressTask,
            onProgressTaskSearchChange = gateway::changeProgressTaskSearch,
            onSubmitProgressTaskSearch = gateway::submitProgressTaskSearch,
            onSaveMessageAsNote = gateway::saveMessageAsNote,
            onReuseMessage = gateway::reuseMessage,
            onRegenerateMessage = gateway::regenerateMessage,
            onLoadMessageMedia = gateway::readMessageMedia,
            messageMediaStreaming = MessageMediaStreaming(gateway::messageMediaPlaybackUrl, gateway::downloadMessageMedia),
            generatedMediaAccess = gateway.generatedMediaAccess,
            modelSettingsAccess = gateway.modelSettingsAccess,
            spaceLibraryAccess = gateway.spaceLibraryAccess,
            spacesAccess = gateway.spacesAccess,
            cacheManager = gateway.cacheManager,
            onUseLibraryFile = gateway::useLibraryFile,
            onSpeechChunk = gateway::speechChunk,
            onTranscribeAudio = gateway::transcribeAudio,
            onCreateVoiceCall = gateway::createVoiceCall,
            onCancelVoiceCall = gateway::cancelVoiceCall,
            onVoiceClarification = gateway::respondToVoiceClarification,
            onSendVoiceRecording = gateway::sendVoiceRecording,
            onMessageNoteFeedbackHandled = gateway::messageNoteFeedbackHandled,
            appUpdateState = appUpdateState,
            appUpdateActions = AppUpdateActions(
              onCheck = { appUpdate.checkForUpdates(manual = true, localeTag = catalogLocale) },
              onDownload = { appUpdate.startDownload() },
              onCancelDownload = appUpdate::cancelDownload,
              onInstall = appUpdate::installReadyApk,
              onDismissBanner = appUpdate::dismissBanner,
            ),
            modifier = Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Horizontal + WindowInsetsSides.Bottom)))
          }
        }
      },
  )
}

@Composable
internal fun GatewayForegroundRecovery(onForeground: () -> Unit, onBackground: () -> Unit) {
  LifecycleEventEffect(Lifecycle.Event.ON_STOP) { onBackground() }
  LifecycleEventEffect(Lifecycle.Event.ON_START) { onForeground() }
}
