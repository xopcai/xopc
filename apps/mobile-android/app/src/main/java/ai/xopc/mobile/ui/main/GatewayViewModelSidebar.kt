package ai.xopc.mobile.ui.main



import ai.xopc.mobile.gateway.ConversationHistoryScope
import android.app.Application
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.isActive
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.catch
import kotlinx.coroutines.flow.update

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

internal fun GatewayViewModel.scheduleSidebarRefresh(immediate: Boolean = false) {
  val current = mutableState.value
  if (current.profile == null || current.gatewayBusy || current.pairing) return
  sidebarRefreshDebounceJob?.cancel()
  sidebarRefreshDebounceJob = viewModelScope.launch {
    if (!immediate) delay(250)
    loadRecentConversations()
  }
}

internal fun GatewayViewModel.applySidebarTitlePatch(conversationId: String, name: String) {
  val trimmed = name.trim()
  if (conversationId.isBlank() || trimmed.isBlank()) return
  mutableState.update { state ->
    val display = state.sidebarDisplay
    state.copy(
      recentConversations = state.recentConversations?.map { row ->
        if (row.id == conversationId) row.copy(title = trimmed) else row
      },
      conversations = state.conversations.map { row ->
        if (row.id == conversationId) row.copy(title = trimmed) else row
      },
      sidebarDisplay = display.copy(
        pinnedSessions = display.pinnedSessions.map { row ->
          if (row.id == conversationId) row.copy(title = trimmed) else row
        },
        inboxSessions = display.inboxSessions.map { row ->
          if (row.id == conversationId) row.copy(title = trimmed) else row
        },
        archivedConversations = display.archivedConversations.map { row ->
          if (row.id == conversationId) row.copy(title = trimmed) else row
        },
        projectGroups = display.projectGroups.map { group ->
          group.copy(sessions = group.sessions.map { row ->
            if (row.id == conversationId) row.copy(title = trimmed) else row
          })
        },
      ),
    )
  }
}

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
  if (more) {
    if (recentConversationsJob?.isActive == true) return
  } else {
    recentConversationsJob?.cancel()
  }
  val requestedAt = System.currentTimeMillis()
  val silentRefresh = !more && !current.recentConversations.isNullOrEmpty()
  mutableState.update { state ->
    state.copy(
      recentConversationsLoading = if (silentRefresh) false else true,
      recentConversationsError = false,
      recentConversationsNextOffset = if (more) offset else state.recentConversationsNextOffset,
      recentConversationsNextCursor = if (more) cursor else state.recentConversationsNextCursor,
    )
  }
  val activeFilter = mutableState.value.sidebarDisplay.filter
  recentConversationsJob = viewModelScope.launch {
    try {
      val page = conversations.recent(offset, cursor, current.me.agent?.conversationId, activeFilter)
      mutableState.update { state ->
        val retained = if (more) state.recentConversations.orEmpty() else emptyList()
        val seen = retained.mapTo(mutableSetOf()) { it.id }
        val merged = retained + page.items.filter { seen.add(it.id) }
        state.copy(
          recentConversations = merged,
          recentConversationsNextOffset = page.nextOffset,
          recentConversationsNextCursor = page.nextCursor,
          recentConversationsLoading = false,
          recentConversationsError = false,
        )
      }
      if (!more && activeFilter == SidebarSessionFilter.All) {
        withContext(Dispatchers.IO) { conversations.cacheRecent(profile, page.items, requestedAt) }
      }
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      mutableState.update { state ->
        state.copy(
          recentConversationsError = if (!more && !state.recentConversations.isNullOrEmpty()) false else true,
          recentConversationsLoading = false,
        )
      }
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
  val filter = SidebarPreferencesStore.readFilter(app)
  val collapseState = SidebarPreferencesStore.readCollapseState(app, gatewayId)
  mutableState.update { state ->
    state.copy(sidebarDisplay = state.sidebarDisplay.copy(
      groupBy = groupBy, sortBy = sortBy, filter = filter, collapseState = collapseState,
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

internal fun GatewayViewModel.setSidebarFilter(filter: SidebarSessionFilter) {
  if (mutableState.value.sidebarDisplay.filter == filter) return
  SidebarPreferencesStore.writeFilter(getApplication(), filter)
  recentConversationsJob?.cancel()
  mutableState.update { state ->
    state.copy(
      recentConversationsNextOffset = null,
      recentConversationsNextCursor = null,
      sidebarDisplay = state.sidebarDisplay.copy(
        filter = filter,
        expandedProjectIds = emptySet(),
        archivedNextOffset = null,
      ),
    )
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
      val activeFilter = display.filter
      val fetched = runInterruptible(Dispatchers.IO) { conversations.projectConversations(projectId, activeFilter) }
        .filter { it.id != assistantId && it.status != "archived" && it.status != "pinned" && it.matchesSidebarFilter(activeFilter) }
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
  val hasExistingProjects = current.sidebarDisplay.projectGroups.isNotEmpty() || current.sidebarDisplay.inboxSessions.isNotEmpty()
  mutableState.update { state ->
    state.copy(sidebarDisplay = state.sidebarDisplay.copy(
      projectsLoading = !hasExistingProjects,
      projectsError = false,
    ))
  }
  sidebarProjectsJob = viewModelScope.launch {
    val activeFilter = current.sidebarDisplay.filter
    try {
      val payload = runInterruptible(Dispatchers.IO) { conversations.sidebarChatList(selectedId, activeFilter) }
      if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
      mutableState.update { state ->
        val display = state.sidebarDisplay
        val filteredGroups = payload.projects.mapNotNull { group ->
          val sessions = group.sessions.filter {
            it.id != assistantId && it.status != "archived" && it.matchesSidebarFilter(activeFilter)
          }
          if ((activeFilter == SidebarSessionFilter.Automation || activeFilter == SidebarSessionFilter.Channel) && sessions.isEmpty() && !group.sessionHasMore) {
            null
          } else {
            group.copy(sessions = sessions, sessionTotal = maxOf(group.sessionTotal, sessions.size))
          }
        }
        val orderedGroups = SidebarOrdering.orderProjectGroups(filteredGroups, display.sortBy, payload.layouts)
        val filteredPinned = payload.pinned.filter {
          it.id != assistantId && it.status != "archived" && it.matchesSidebarFilter(activeFilter)
        }
        val orderedPinned = SidebarOrdering.orderItems(filteredPinned, payload.layouts["pinned"]) { it.id }
        val filteredInbox = payload.inbox.filter {
          it.id != assistantId && it.status != "archived" && it.matchesSidebarFilter(activeFilter)
        }.sortedByDescending { SidebarOrdering.parseTimestampMs(it.updatedAt) }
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
      if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
      // Fallback to /api/projects + recent conversations when /api/sidebar/chat-list is unavailable.
      try {
        val projects = runInterruptible(Dispatchers.IO) { progressRepository.projects() }
        val existingRecents = mutableState.value.recentConversations.orEmpty()
        val recents = existingRecents.ifEmpty {
          conversations.recent(0, null, assistantId, activeFilter).items
        }
        if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
        val sessionsByProject = mutableMapOf<String, MutableList<ai.xopc.mobile.gateway.ConversationSummary>>()
        val standalone = mutableListOf<ai.xopc.mobile.gateway.ConversationSummary>()
        val pinned = mutableListOf<ai.xopc.mobile.gateway.ConversationSummary>()
        for (item in recents) {
          if (item.status == "archived" || item.id == assistantId || !item.matchesSidebarFilter(activeFilter)) continue
          if (item.status == "pinned") {
            pinned += item
            continue
          }
          val pid = item.projectId
          if (!pid.isNullOrBlank()) {
            sessionsByProject.getOrPut(pid) { mutableListOf() } += item
          } else {
            standalone += item
          }
        }
        val fallbackGroups = projects.filter { it.status != "archived" }.mapNotNull { p ->
          val pSessions = sessionsByProject[p.id].orEmpty()
          if ((activeFilter == SidebarSessionFilter.Automation || activeFilter == SidebarSessionFilter.Channel) && pSessions.isEmpty()) {
            null
          } else {
            SidebarProjectGroup(
              project = SidebarProjectInfo(
                id = p.id,
                name = p.name,
                status = p.status.ifBlank { "active" },
                updatedAt = p.pinnedAt ?: 0L,
                pinnedAt = p.pinnedAt,
              ),
              sessions = pSessions,
              sessionTotal = pSessions.size,
              sessionHasMore = false,
            )
          }
        }
        mutableState.update { state ->
          val display = state.sidebarDisplay
          val orderedGroups = SidebarOrdering.orderProjectGroups(fallbackGroups, display.sortBy, emptyMap())
          val orderedInbox = standalone.sortedByDescending { SidebarOrdering.parseTimestampMs(it.updatedAt) }
          val names = display.projectNames.toMutableMap()
          orderedGroups.forEach { names[it.project.id] = it.project.name }
          state.copy(sidebarDisplay = display.copy(
            projectGroups = orderedGroups,
            inboxSessions = orderedInbox,
            pinnedSessions = pinned,
            projectNames = names,
            layouts = emptyMap(),
            projectsLoading = false,
            projectsError = false,
          ))
        }
      } catch (fallbackError: CancellationException) {
        throw fallbackError
      } catch (_: Exception) {
        if (mutableState.value.profile?.gatewayId == gatewayId) {
          mutableState.update { state ->
            state.copy(sidebarDisplay = state.sidebarDisplay.copy(projectsLoading = false, projectsError = true))
          }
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
      val activeFilter = current.sidebarDisplay.filter
      val page = runInterruptible(Dispatchers.IO) {
        conversations.archivedConversations(offset = offset, sidebarFilter = activeFilter)
      }
      if (mutableState.value.profile?.gatewayId != gatewayId) return@launch
      val filtered = page.items.filter { it.id != assistantId && it.matchesSidebarFilter(activeFilter) }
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

