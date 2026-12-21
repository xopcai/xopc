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

fun GatewayViewModel.setConversationHistoryScope(scope: ConversationHistoryScope?) {
  if (conversationHistoryScope == scope) return
  conversationHistoryScope = scope
  searchJob?.cancel()
  mutableState.update { it.copy(conversationSearch = "", conversationResultsQuery = "", conversations = emptyList(),
    conversationTaskGroups = emptyMap(), conversationsHasMore = false) }
  loadConversations("")
}

fun GatewayViewModel.loadConversations(search: String = listSearch) {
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

fun GatewayViewModel.loadRecentConversations() = requestRecentConversations(more = false)

fun GatewayViewModel.loadMoreRecentConversations() = requestRecentConversations(more = true)

internal fun GatewayViewModel.requestRecentConversations(more: Boolean) {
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

internal fun GatewayViewModel.persistRecentConversations() {
  val current = mutableState.value
  val profile = current.profile ?: return
  val rows = current.recentConversations ?: return
  val changedAt = System.currentTimeMillis()
  viewModelScope.launch(Dispatchers.IO) { conversations.cacheRecent(profile, rows, changedAt) }
}

internal fun GatewayViewModel.ensureSidebarDisplayPreferences(gatewayId: String) {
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

internal fun GatewayViewModel.setSidebarGroupBy(groupBy: SidebarGroupBy) {
  SidebarPreferencesStore.writeGroupBy(getApplication(), groupBy)
  mutableState.update { state ->
    state.copy(sidebarDisplay = state.sidebarDisplay.copy(groupBy = groupBy, archivedOnly = false))
  }
  loadRecentConversations()
}

internal fun GatewayViewModel.setSidebarSortBy(sortBy: SidebarSortBy) {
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

internal fun GatewayViewModel.setSidebarArchivedOnly(archivedOnly: Boolean) {
  mutableState.update { state ->
    state.copy(sidebarDisplay = state.sidebarDisplay.copy(archivedOnly = archivedOnly))
  }
  loadRecentConversations()
}

internal fun GatewayViewModel.toggleSidebarProjectCollapsed(projectId: String, index: Int, activeProjectId: String?) {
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

internal fun GatewayViewModel.toggleAllSidebarProjectsCollapsed(activeProjectId: String?) {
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

internal fun GatewayViewModel.toggleSidebarProjectExpanded(projectId: String) {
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

internal fun GatewayViewModel.refreshSidebarModeData() {
  val current = mutableState.value
  if (current.profile == null || current.gatewayBusy || current.pairing) return
  when {
    current.sidebarDisplay.archivedOnly -> loadSidebarArchived(more = false)
    current.sidebarDisplay.groupBy == SidebarGroupBy.Projects -> loadSidebarProjects()
    else -> loadSidebarProjectNamesIfNeeded()
  }
}

internal fun GatewayViewModel.loadSidebarProjects() {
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

internal fun GatewayViewModel.loadSidebarArchived(more: Boolean) {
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

internal fun GatewayViewModel.loadSidebarProjectNamesIfNeeded() {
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

fun GatewayViewModel.updateConversationSearch(text: String) {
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

fun GatewayViewModel.loadMoreConversations() {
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

fun GatewayViewModel.selectConversation(id: String) = selectConversationScoped(id, null)

fun GatewayViewModel.restoreConversation(id: String) = selectConversationScoped(id, null, remember = false)

fun GatewayViewModel.selectProjectConversation(id: String, projectId: String) =
  selectConversationScoped(id, null, remember = false, fallbackToAssistant = false, projectChatOriginId = projectId)

fun GatewayViewModel.retryConversation(id: String) = selectConversationScoped(id,
  mutableState.value.taskConversationTaskId, remember = false,
  fallbackToAssistant = mutableState.value.taskConversationTaskId == null && !mutableState.value.automationConfigurationChat &&
    mutableState.value.projectChatOriginId == null,
  automationConfiguration = mutableState.value.automationConfigurationChat, projectChatOriginId = mutableState.value.projectChatOriginId)

fun GatewayViewModel.beginConversationShare(id: String) {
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

fun GatewayViewModel.confirmConversationShare(ttlMs: Long, attachmentIds: List<String>) {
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

fun GatewayViewModel.revokeConversationShare() {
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

fun GatewayViewModel.dismissConversationShare() {
  if (!mutableState.value.conversationShareBusy) mutableState.update { it.copy(
    conversationShareId = null, conversationShareRevoked = false, conversationSharePreview = null,
    conversationShareError = false, conversationShareResult = null) }
}

fun GatewayViewModel.selectTaskChildConversation(taskId: String, conversationId: String) {
  val available = mutableState.value.conversationTaskGroups.values.any { group ->
    group.items.any { it.taskId == taskId && it.activeConversationId == conversationId }
  }
  if (available) restoreTaskConversation(taskId, conversationId)
}

fun GatewayViewModel.restoreTaskConversation(taskId: String, conversationId: String) {
  selectConversationScoped(conversationId, taskId)
}

