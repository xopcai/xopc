package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.MemoryDocMeta
import ai.xopc.mobile.gateway.MemoryParsedDoc
import ai.xopc.mobile.gateway.MemoryParsedEntry
import ai.xopc.mobile.gateway.MemoryPatchRequest
import ai.xopc.mobile.gateway.MemoryPrivacySettings
import ai.xopc.mobile.gateway.MemoryRepository
import ai.xopc.mobile.gateway.MemoryRevision
import ai.xopc.mobile.gateway.MemorySearchHit
import ai.xopc.mobile.gateway.MemoryTreeResponse
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalNoteSemanticColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerDefaults
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private const val DEFAULT_GOALS_SECTION = "当前重点与目标"

private fun isGoalsSectionTitle(title: String): Boolean {
  val lower = title.trim().lowercase()
  return lower.contains("目标") || lower.contains("重点") || lower.contains("goal") || lower.contains("focus")
}

private fun isEmptyNarrative(narrative: String?): Boolean {
  val text = narrative?.trim().orEmpty()
  return text.isEmpty() || text.contains("还没有足够的了解") || text.startsWith("Not enough context yet", ignoreCase = true)
}

@Composable
@OptIn(ExperimentalMaterial3Api::class)
internal fun AboutYouScreen(
  gatewayId: String?,
  repository: MemoryRepository?,
  insets: PaddingValues,
  onBack: () -> Unit,
  initialTree: MemoryTreeResponse? = null,
  initialProfileDoc: MemoryParsedDoc? = null,
  initialRevisions: List<MemoryRevision> = emptyList(),
  initialDocId: String? = null,
  initialSection: String? = null,
  focusGoals: Boolean = false,
  memorySyncRevision: Int = 0,
) {
  val sections = listOf("about", "timeline", "settings")
  val resolvedInitialSection = when (initialSection) {
    "timeline" -> "timeline"
    "settings" -> "settings"
    else -> "about"
  }
  var activeSection by rememberSaveable(gatewayId, resolvedInitialSection) { mutableStateOf(resolvedInitialSection) }
  val pager = key(gatewayId) {
    rememberPagerState(initialPage = sections.indexOf(activeSection).coerceAtLeast(0)) { sections.size }
  }
  val aboutListState = rememberLazyListState()
  val scope = rememberCoroutineScope()

  var tree by remember(gatewayId) { mutableStateOf(initialTree) }
  var profileDoc by remember(gatewayId) { mutableStateOf(initialProfileDoc) }
  var revisions by remember(gatewayId) { mutableStateOf(initialRevisions) }
  var settings by remember(gatewayId) { mutableStateOf(MemoryPrivacySettings()) }
  var loading by remember(gatewayId) { mutableStateOf(initialProfileDoc == null && repository != null) }
  var refreshing by remember(gatewayId) { mutableStateOf(false) }
  var docRefreshing by remember(gatewayId, initialDocId) { mutableStateOf(false) }
  var didAutoScrollGoals by rememberSaveable(gatewayId, focusGoals) { mutableStateOf(false) }
  var loadError by remember(gatewayId) { mutableStateOf(false) }
  var revisionsLoaded by remember(gatewayId) { mutableStateOf(initialRevisions.isNotEmpty() || repository == null) }
  var revisionsError by remember(gatewayId) { mutableStateOf(false) }
  var settingsLoaded by remember(gatewayId) { mutableStateOf(repository == null) }
  var settingsError by remember(gatewayId) { mutableStateOf(false) }

  // Sub-notebook drill-down
  val resolvedInitialDocId = initialDocId?.takeIf { it.isNotBlank() && it != "profile" }
  var openedDocId by rememberSaveable(gatewayId, resolvedInitialDocId) { mutableStateOf(resolvedInitialDocId) }
  var openedDoc by remember(gatewayId, openedDocId) { mutableStateOf<MemoryParsedDoc?>(null) }
  var openedDocLoading by remember(gatewayId, openedDocId) { mutableStateOf(false) }
  var openedDocError by remember(gatewayId, openedDocId) { mutableStateOf(false) }

  // Top-expanded global search
  var searchOpen by rememberSaveable(gatewayId) { mutableStateOf(false) }
  var searchQuery by rememberSaveable(gatewayId) { mutableStateOf("") }
  var searchHits by remember(gatewayId) { mutableStateOf<List<MemorySearchHit>>(emptyList()) }
  var searching by remember(gatewayId) { mutableStateOf(false) }
  var searchError by remember(gatewayId) { mutableStateOf(false) }

  // Header overflow menu
  var overflowMenuOpen by remember { mutableStateOf(false) }

  // Quick correction ("AI 眼中的你")
  var quickInput by rememberSaveable(gatewayId) { mutableStateOf("") }
  var quickBusy by remember { mutableStateOf(false) }
  var toastText by remember { mutableStateOf<String?>(null) }
  var toastRevertId by remember { mutableStateOf<String?>(null) }

  // Sheet / Dialog states
  var createSheetOpen by remember { mutableStateOf(false) }
  var createDocKind by remember { mutableStateOf<String?>(null) }
  var addingTarget by remember { mutableStateOf<Pair<String, String>?>(null) } // docId to sectionTitle
  var editingTarget by remember { mutableStateOf<Triple<String, String, MemoryParsedEntry>?>(null) } // docId, docKind, entry
  var rawEditorDoc by remember { mutableStateOf<MemoryParsedDoc?>(null) }
  var confirmDeleteDoc by remember { mutableStateOf<MemoryParsedDoc?>(null) }
  var consolidating by remember { mutableStateOf(false) }
  var expandedRevIds by remember { mutableStateOf<Set<String>>(emptySet()) }

  val context = LocalContext.current
  val focusManager = LocalFocusManager.current
  val keyboard = LocalSoftwareKeyboardController.current

  suspend fun reloadAll(silent: Boolean = false, fromRefresh: Boolean = false) {
    val repo = repository ?: return
    if (fromRefresh) refreshing = true else if (!silent) loading = true
    try {
      coroutineScope {
        val treeDeferred = async(Dispatchers.IO) { repo.fetchTree() }
        val profileDeferred = async(Dispatchers.IO) { repo.fetchDoc("profile") }
        val revisionsDeferred = async(Dispatchers.IO) { runCatching { repo.fetchRevisions(40) } }
        val settingsDeferred = async(Dispatchers.IO) { runCatching { repo.fetchSettings() } }

        val fetchedTree = treeDeferred.await()
        val fetchedProfile = profileDeferred.await()
        tree = fetchedTree
        profileDoc = fetchedProfile
        loadError = false

        revisionsDeferred.await()
          .onSuccess {
            revisions = it
            revisionsLoaded = true
            revisionsError = false
          }
          .onFailure {
            if (it is CancellationException) throw it
            revisionsError = true
          }

        settingsDeferred.await()
          .onSuccess {
            settings = it
            settingsLoaded = true
            settingsError = false
          }
          .onFailure {
            if (it is CancellationException) throw it
            settingsError = true
          }
      }
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      loadError = true
    } finally {
      if (fromRefresh) refreshing = false else if (!silent) loading = false
    }
  }

  suspend fun reloadOpenedDoc(docId: String, silent: Boolean = false, fromRefresh: Boolean = false) {
    val repo = repository ?: return
    if (fromRefresh) {
      docRefreshing = true
    } else if (!silent) {
      openedDocLoading = true
      openedDocError = false
    }
    try {
      openedDoc = withContext(Dispatchers.IO) { repo.fetchDoc(docId) }
      openedDocError = false
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      openedDocError = true
    } finally {
      if (fromRefresh) docRefreshing = false else if (!silent) openedDocLoading = false
    }
  }

  fun runConsolidate() {
    if (consolidating || repository == null) return
    scope.launch {
      consolidating = true
      try {
        val res = withContext(Dispatchers.IO) { repository.consolidate() }
        toastText = res.summary
        toastRevertId = null
        reloadAll(silent = true)
      } catch (e: CancellationException) {
        throw e
      } catch (_: Exception) {
        toastText = context.getString(R.string.memory_consolidate_failed)
      } finally {
        consolidating = false
      }
    }
  }

  LaunchedEffect(gatewayId, repository) {
    if (repository != null && initialProfileDoc == null) reloadAll()
  }

  LaunchedEffect(focusGoals, profileDoc != null) {
    if (focusGoals && !didAutoScrollGoals && profileDoc != null && activeSection == "about") {
      didAutoScrollGoals = true
      runCatching { aboutListState.animateScrollToItem(1) }
    }
  }

  LaunchedEffect(memorySyncRevision) {
    if (memorySyncRevision > 0 && repository != null && rawEditorDoc == null) {
      reloadAll(silent = true)
      val currentDocId = openedDocId
      if (currentDocId != null) reloadOpenedDoc(currentDocId, silent = true)
    }
  }

  LaunchedEffect(openedDocId) {
    val id = openedDocId
    if (id != null && repository != null) reloadOpenedDoc(id)
  }

  LaunchedEffect(searchQuery) {
    val trimmed = searchQuery.trim()
    if (trimmed.isEmpty() || repository == null) {
      searchHits = emptyList()
      searchError = false
      return@LaunchedEffect
    }
    delay(220)
    searching = true
    searchError = false
    try {
      searchHits = withContext(Dispatchers.IO) { repository.search(trimmed) }
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      searchHits = emptyList()
      searchError = true
    } finally {
      searching = false
    }
  }

  LaunchedEffect(pager) {
    snapshotFlow { pager.settledPage }.collect { idx ->
      activeSection = sections[idx]
    }
  }

  LaunchedEffect(toastText) {
    if (toastText != null) {
      delay(4500)
      toastText = null
      toastRevertId = null
    }
  }

  fun showSection(key: String) {
    val idx = sections.indexOf(key)
    if (idx < 0) return
    activeSection = key
    scope.launch { pager.animateScrollToPage(idx) }
  }

  fun closeSearch() {
    focusManager.clearFocus()
    keyboard?.hide()
    searchOpen = false
    searchQuery = ""
  }

  BackHandler(openedDocId != null || searchOpen || searchQuery.isNotBlank()) {
    if (openedDocId != null) openedDocId = null else closeSearch()
  }

  val canvasColor = MaterialTheme.colorScheme.background

  XopcFloatingHeaderScaffold(
    modifier = Modifier.fillMaxSize().padding(insets).testTag("about-you-screen"),
    header = {
      Box(Modifier.fillMaxWidth()) {
        // Soft top scrim fade so scrolled text dissolves gently beneath header pills
        Box(
          Modifier
            .fillMaxWidth()
            .height(74.dp)
            .background(
              Brush.verticalGradient(
                0f to canvasColor,
                0.65f to canvasColor.copy(alpha = 0.92f),
                1f to Color.Transparent,
              ),
            ),
        )
        if (searchOpen && openedDocId == null) {
          AboutYouTopSearchHeader(
            query = searchQuery,
            onQueryChange = { searchQuery = it.take(100) },
            onClose = ::closeSearch,
          )
        } else {
          XopcPageHeader(
            backTag = "about-you-back",
            onBack = {
              when {
                openedDocId != null -> openedDocId = null
                searchOpen || searchQuery.isNotBlank() -> closeSearch()
                else -> onBack()
              }
            },
            title = if (openedDocId != null) (openedDoc?.frontmatter?.title ?: stringResource(R.string.memory_notebook_fallback)) else null,
            titleContent = if (openedDocId == null) ({
              PageTitleMenu(
                listOf(
                  SegmentOption("about", stringResource(R.string.memory_tab_about), "about-you-tab-overview"),
                  SegmentOption("timeline", stringResource(R.string.memory_tab_timeline), "about-you-tab-timeline"),
                  SegmentOption("settings", stringResource(R.string.memory_tab_settings), "about-you-tab-settings"),
                ),
                activeSection,
                "about-you-menu",
                onSelect = ::showSection,
              )
            }) else null,
          ) {
            if (openedDocId == null) {
              XopcHeaderIconButton(
                onClick = { searchOpen = true },
                modifier = Modifier.testTag("about-you-search-toggle"),
              ) {
                ActionIcon(
                  R.drawable.action_search,
                  size = XopcDesignTokens.IconHeader,
                  contentDescription = stringResource(R.string.memory_search_placeholder),
                )
              }
            }
            Box {
              XopcHeaderIconButton(
                onClick = { overflowMenuOpen = true },
                modifier = Modifier.testTag("about-you-more"),
              ) {
                ActionIcon(
                  R.drawable.action_more_horizontal,
                  size = XopcDesignTokens.IconHeader,
                  contentDescription = stringResource(R.string.memory_raw_action),
                )
              }
              XopcDropdownMenu(
                expanded = overflowMenuOpen,
                onDismissRequest = { overflowMenuOpen = false },
                modifier = Modifier.widthIn(min = 200.dp),
              ) {
                val targetDoc = if (openedDocId != null) openedDoc else profileDoc
                if (targetDoc != null) {
                  DropdownMenuItem(
                    text = { Text(stringResource(R.string.memory_menu_raw)) },
                    onClick = {
                      overflowMenuOpen = false
                      rawEditorDoc = targetDoc
                    },
                  )
                }
                if (openedDocId == null) {
                  DropdownMenuItem(
                    text = { Text(stringResource(R.string.memory_menu_consolidate)) },
                    enabled = !consolidating && repository != null,
                    onClick = {
                      overflowMenuOpen = false
                      runConsolidate()
                    },
                  )
                  DropdownMenuItem(
                    text = { Text(stringResource(R.string.memory_menu_settings)) },
                    onClick = {
                      overflowMenuOpen = false
                      showSection("settings")
                    },
                  )
                } else {
                  val doc = openedDoc
                  if (doc != null && doc.frontmatter.kind != "profile") {
                    XopcMenuDangerSeparator()
                    DropdownMenuItem(
                      text = { Text(stringResource(R.string.memory_delete_doc), color = MaterialTheme.colorScheme.error) },
                      onClick = {
                        overflowMenuOpen = false
                        confirmDeleteDoc = doc
                      },
                    )
                  }
                }
              }
            }
          }
        }
      }
    },
  ) { headerTopPadding ->
    Box(Modifier.fillMaxSize()) {
      val activeDocId = openedDocId
      val listBottomPadding = if (toastText != null) 84.dp else 36.dp
      if (activeDocId != null) {
        MemoryDocDetailContent(
          doc = openedDoc,
          loading = openedDocLoading,
          refreshing = docRefreshing,
          loadError = openedDocError,
          topPadding = headerTopPadding,
          bottomPadding = listBottomPadding,
          onRefresh = { scope.launch { reloadOpenedDoc(activeDocId, fromRefresh = true) } },
          onRetry = { scope.launch { reloadOpenedDoc(activeDocId) } },
          onAddEntry = { sec -> addingTarget = activeDocId to sec },
          onEditEntry = { entry ->
            editingTarget = Triple(activeDocId, openedDoc?.frontmatter?.kind ?: "topic", entry)
          },
          onToggleCheck = { entry ->
            scope.launch {
              val repo = repository ?: return@launch
              try {
                val (_, updated) = withContext(Dispatchers.IO) {
                  repo.patchDoc(activeDocId, MemoryPatchRequest(action = "toggle_check", entryKey = entry.entryKey))
                }
                openedDoc = updated
              } catch (e: CancellationException) {
                throw e
              } catch (_: Exception) {
                toastText = context.getString(R.string.memory_action_failed)
              }
            }
          },
        )
      } else if (searchOpen || searchQuery.trim().isNotEmpty()) {
        LazyColumn(
          Modifier.fillMaxSize(),
          contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = headerTopPadding + 8.dp, bottom = 32.dp),
          verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          if (searchQuery.trim().isEmpty()) {
            item {
              Surface(
                shape = themedCorners(18),
                color = MaterialTheme.colorScheme.surface,
                modifier = Modifier.fillMaxWidth(),
              ) {
                Text(
                  stringResource(R.string.memory_search_hint),
                  style = MaterialTheme.typography.bodyMedium,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  modifier = Modifier.padding(20.dp),
                )
              }
            }
          } else if (searching) {
            item { XopcListSkeleton(rows = 3) }
          } else if (searchError) {
            item {
              XopcErrorState(
                message = stringResource(R.string.memory_search_failed),
                retryLabel = stringResource(R.string.memory_retry),
                onRetry = {
                  val q = searchQuery.trim()
                  if (q.isNotEmpty() && repository != null) {
                    scope.launch {
                      searching = true
                      searchError = false
                      try {
                        searchHits = withContext(Dispatchers.IO) { repository.search(q) }
                      } catch (e: CancellationException) {
                        throw e
                      } catch (_: Exception) {
                        searchError = true
                      } finally {
                        searching = false
                      }
                    }
                  }
                },
              )
            }
          } else if (searchHits.isEmpty()) {
            item {
              XopcEmptyState(
                message = stringResource(R.string.memory_search_empty),
                icon = R.drawable.action_search,
                actionLabel = stringResource(R.string.conversations_clear),
                onAction = ::closeSearch,
              )
            }
          } else {
            item {
              Surface(
                shape = themedCorners(18),
                color = MaterialTheme.colorScheme.surface,
                modifier = Modifier.fillMaxWidth(),
              ) {
                Column {
                  searchHits.forEachIndexed { idx, hit ->
                    if (idx > 0) {
                      HorizontalDivider(
                        modifier = Modifier.padding(horizontal = 14.dp),
                        thickness = 0.5.dp,
                        color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f),
                      )
                    }
                    Row(
                      modifier = Modifier
                        .fillMaxWidth()
                        .clickable {
                          closeSearch()
                          if (hit.docId == "profile") showSection("about") else openedDocId = hit.docId
                        }
                        .padding(horizontal = 14.dp, vertical = 12.dp),
                      verticalAlignment = Alignment.CenterVertically,
                      horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                        Text(
                          "${hit.docTitle} · ${hit.sectionTitle}",
                          style = MaterialTheme.typography.labelMedium,
                          color = MaterialTheme.colorScheme.primary,
                          maxLines = 1,
                          overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                          hit.cleanText,
                          style = MaterialTheme.typography.bodyMedium,
                          color = MaterialTheme.colorScheme.onSurface,
                          maxLines = 3,
                          overflow = TextOverflow.Ellipsis,
                        )
                      }
                      ActionIcon(R.drawable.action_chevron_right, size = 14.dp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                  }
                }
              }
            }
          }
        }
      } else {
        XopcPullToRefreshBox(
          isRefreshing = refreshing,
          onRefresh = { scope.launch { reloadAll(fromRefresh = true) } },
          modifier = Modifier.fillMaxSize(),
        ) {
          HorizontalPager(
            pager,
            modifier = Modifier.fillMaxSize().testTag("about-you-pager"),
            key = { sections[it] },
            flingBehavior = PagerDefaults.flingBehavior(pager, snapPositionalThreshold = 0.33f),
          ) { index ->
            when (sections[index]) {
              "about" -> LazyColumn(
                state = aboutListState,
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = headerTopPadding + 8.dp, bottom = listBottomPadding),
                verticalArrangement = Arrangement.spacedBy(20.dp),
              ) {
                val currentProfile = profileDoc
                if (loading && currentProfile == null) {
                  item { XopcListSkeleton(rows = 4) }
                } else if (loadError && currentProfile == null) {
                  item {
                    XopcErrorState(
                      message = stringResource(R.string.memory_load_failed),
                      retryLabel = stringResource(R.string.memory_retry),
                      onRetry = { scope.launch { reloadAll() } },
                    )
                  }
                } else if (currentProfile != null) {
                  // 1. Calm Hero Portrait Card + Recessed Quick Composer
                  item(key = "hero") {
                    HeroPortraitCard(
                      narrativeSummary = currentProfile.narrativeSummary,
                      quickInput = quickInput,
                      quickBusy = quickBusy,
                      canSubmit = !quickBusy && quickInput.isNotBlank() && repository != null,
                      onQuickInputChange = { quickInput = it.take(400) },
                      onSubmit = {
                        val text = quickInput.trim()
                        if (text.isEmpty()) return@HeroPortraitCard
                        scope.launch {
                          val repo = repository ?: return@launch
                          quickBusy = true
                          try {
                            val res = withContext(Dispatchers.IO) { repo.quickCorrect(text) }
                            quickInput = ""
                            profileDoc = res.doc
                            toastText = context.getString(R.string.memory_quick_correct_done, res.receipts.size)
                            toastRevertId = res.receipts.firstOrNull()?.revisionId
                            reloadAll(silent = true)
                          } catch (e: CancellationException) {
                            throw e
                          } catch (_: Exception) {
                            toastText = context.getString(R.string.memory_quick_correct_failed)
                          } finally {
                            quickBusy = false
                          }
                        }
                      },
                    )
                  }

                  val visibleSections = currentProfile.sections.filter {
                    it.title != "AI 眼中的你" && !it.title.equals("about you", ignoreCase = true) && it.title != "历史变更"
                  }
                  val goalsSection = visibleSections.firstOrNull { isGoalsSectionTitle(it.title) }
                  val goalsTitle = goalsSection?.title ?: DEFAULT_GOALS_SECTION
                  val goalsEntries = goalsSection?.entries.orEmpty()
                  val profileSections = visibleSections.filterNot { it === goalsSection }

                  // 2. Elevated Focus & Goals Card
                  item(key = "goals") {
                    GoalsFocusSection(
                      entries = goalsEntries,
                      onAdd = { addingTarget = "profile" to goalsTitle },
                      onEdit = { editingTarget = Triple("profile", "profile", it) },
                      onToggleCheck = { entry ->
                        scope.launch {
                          val repo = repository ?: return@launch
                          try {
                            val (_, updated) = withContext(Dispatchers.IO) {
                              repo.patchDoc("profile", MemoryPatchRequest(action = "toggle_check", entryKey = entry.entryKey))
                            }
                            profileDoc = updated
                          } catch (e: CancellationException) {
                            throw e
                          } catch (_: Exception) {
                            toastText = context.getString(R.string.memory_action_failed)
                          }
                        }
                      },
                    )
                  }

                  // 3. Unified Personal Profile Grouped Card (Collapses empty sections into 48dp rows!)
                  if (profileSections.isNotEmpty()) {
                    item(key = "profile-group") {
                      UnifiedProfileGroupSection(
                        sections = profileSections,
                        onAdd = { secTitle -> addingTarget = "profile" to secTitle },
                        onEdit = { editingTarget = Triple("profile", "profile", it) },
                      )
                    }
                  }

                  // 4. Zero-Overflow 3-Column Memory Notebooks Section
                  tree?.let { t ->
                    item(key = "notebooks") {
                      MemoryNotebooksSection(
                        tree = t,
                        onOpenDoc = { openedDocId = it },
                        onCreateNew = {
                          createDocKind = null
                          createSheetOpen = true
                        },
                      )
                    }
                  }
                }
              }

              "timeline" -> LazyColumn(
                Modifier.fillMaxSize(),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = headerTopPadding + 8.dp, bottom = listBottomPadding),
                verticalArrangement = Arrangement.spacedBy(16.dp),
              ) {
                tree?.lastDreamingSummary?.takeIf { it.isNotBlank() }?.let { summary ->
                  item {
                    DreamingStrip(summary)
                  }
                }
                if (loading && !revisionsLoaded) {
                  item { XopcListSkeleton(rows = 3) }
                } else if ((loadError || revisionsError) && revisions.isEmpty()) {
                  item {
                    XopcErrorState(
                      message = stringResource(R.string.memory_timeline_load_failed),
                      retryLabel = stringResource(R.string.memory_retry),
                      onRetry = { scope.launch { reloadAll() } },
                    )
                  }
                } else if (revisions.isEmpty()) {
                  item {
                    XopcEmptyState(
                      message = stringResource(R.string.memory_timeline_empty),
                      icon = R.drawable.action_clock,
                    )
                  }
                } else {
                  item {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                      SectionHeadingRow(
                        title = stringResource(R.string.memory_timeline_changes_title),
                        countText = revisions.size.toString(),
                      )
                      Surface(
                        shape = themedCorners(18),
                        color = MaterialTheme.colorScheme.surface,
                        modifier = Modifier.fillMaxWidth(),
                      ) {
                        Column {
                          revisions.forEachIndexed { idx, rev ->
                            if (idx > 0) {
                              HorizontalDivider(
                                modifier = Modifier.padding(horizontal = 14.dp),
                                thickness = 0.5.dp,
                                color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f),
                              )
                            }
                            val expanded = rev.revisionId in expandedRevIds
                            TimelineRevisionRow(
                              rev = rev,
                              expanded = expanded,
                              canRevert = rev.revertedAt == null && rev.action != "revert" && repository != null,
                              onToggle = {
                                expandedRevIds = if (expanded) expandedRevIds - rev.revisionId else expandedRevIds + rev.revisionId
                              },
                              onRevert = {
                                scope.launch {
                                  val repo = repository ?: return@launch
                                  try {
                                    withContext(Dispatchers.IO) { repo.revertRevision(rev.revisionId) }
                                    toastText = context.getString(R.string.memory_reverted_notice)
                                    toastRevertId = null
                                    reloadAll(silent = true)
                                  } catch (e: CancellationException) {
                                    throw e
                                  } catch (_: Exception) {
                                    toastText = context.getString(R.string.memory_revert_failed)
                                  }
                                }
                              },
                            )
                          }
                        }
                      }
                    }
                  }
                }
              }

              else -> LazyColumn(
                Modifier.fillMaxSize(),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = headerTopPadding + 8.dp, bottom = listBottomPadding),
                verticalArrangement = Arrangement.spacedBy(20.dp),
              ) {
                if (loading && !settingsLoaded) {
                  item { XopcListSkeleton(rows = 3) }
                } else if ((loadError || settingsError) && !settingsLoaded) {
                  item {
                    XopcErrorState(
                      message = stringResource(R.string.memory_settings_load_failed),
                      retryLabel = stringResource(R.string.memory_retry),
                      onRetry = { scope.launch { reloadAll() } },
                    )
                  }
                } else {
                  // Group 1: Memory Behavior
                  item {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                      SectionHeadingRow(title = stringResource(R.string.memory_settings_group_behavior))
                      Surface(
                        shape = themedCorners(18),
                        color = MaterialTheme.colorScheme.surface,
                        modifier = Modifier.fillMaxWidth(),
                      ) {
                        Column {
                          Row(
                            Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 13.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                          ) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                              Text(stringResource(R.string.memory_settings_enable_title), style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                              Text(stringResource(R.string.memory_settings_enable_desc), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            XopcSwitch(checked = settings.memoryEnabled, onCheckedChange = { next ->
                              val prev = settings
                              settings = settings.copy(memoryEnabled = next)
                              scope.launch {
                                val repo = repository ?: return@launch
                                try {
                                  withContext(Dispatchers.IO) { repo.updateSettings(memoryEnabled = next) }
                                } catch (e: CancellationException) {
                                  throw e
                                } catch (_: Exception) {
                                  settings = prev
                                  toastText = context.getString(R.string.memory_settings_save_failed)
                                }
                              }
                            })
                          }
                          HorizontalDivider(
                            modifier = Modifier.padding(horizontal = 14.dp),
                            thickness = 0.5.dp,
                            color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f),
                          )
                          Row(
                            Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 13.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                          ) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                              Text(stringResource(R.string.memory_settings_refs_title), style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
                              Text(stringResource(R.string.memory_settings_refs_desc), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                            XopcSwitch(checked = settings.showMemoryReferences, onCheckedChange = { next ->
                              val prev = settings
                              settings = settings.copy(showMemoryReferences = next)
                              scope.launch {
                                val repo = repository ?: return@launch
                                try {
                                  withContext(Dispatchers.IO) { repo.updateSettings(showMemoryReferences = next) }
                                } catch (e: CancellationException) {
                                  throw e
                                } catch (_: Exception) {
                                  settings = prev
                                  toastText = context.getString(R.string.memory_settings_save_failed)
                                }
                              }
                            })
                          }
                          HorizontalDivider(
                            modifier = Modifier.padding(horizontal = 14.dp),
                            thickness = 0.5.dp,
                            color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f),
                          )
                          Column(
                            Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 13.dp),
                            verticalArrangement = Arrangement.spacedBy(10.dp),
                          ) {
                            Text(
                              stringResource(R.string.memory_settings_sensitive_title),
                              style = MaterialTheme.typography.bodyLarge,
                              fontWeight = FontWeight.Medium,
                            )
                            SegmentedTabs(
                              options = listOf(
                                SegmentOption("confirm", stringResource(R.string.memory_settings_sensitive_confirm), "memory-sensitive-confirm"),
                                SegmentOption("deny", stringResource(R.string.memory_settings_sensitive_deny), "memory-sensitive-deny"),
                                SegmentOption("allow", stringResource(R.string.memory_settings_sensitive_allow), "memory-sensitive-allow"),
                              ),
                              selected = settings.sensitiveWritePolicy,
                              onSelect = { key ->
                                if (key == settings.sensitiveWritePolicy) return@SegmentedTabs
                                val prev = settings
                                settings = settings.copy(sensitiveWritePolicy = key)
                                scope.launch {
                                  val repo = repository ?: return@launch
                                  try {
                                    withContext(Dispatchers.IO) { repo.updateSettings(sensitiveWritePolicy = key) }
                                  } catch (e: CancellationException) {
                                    throw e
                                  } catch (_: Exception) {
                                    settings = prev
                                    toastText = context.getString(R.string.memory_settings_save_failed)
                                  }
                                }
                              },
                            )
                          }
                        }
                      }
                    }
                  }

                  // Group 2: Maintenance & Markdown Source
                  item {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                      SectionHeadingRow(title = stringResource(R.string.memory_settings_group_maintenance))
                      Surface(
                        shape = themedCorners(18),
                        color = MaterialTheme.colorScheme.surface,
                        modifier = Modifier.fillMaxWidth(),
                      ) {
                        Column {
                          Row(
                            Modifier
                              .fillMaxWidth()
                              .clickable(enabled = !consolidating && repository != null) { runConsolidate() }
                              .padding(horizontal = 14.dp, vertical = 13.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                          ) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                              Text(
                                stringResource(R.string.memory_consolidate_button),
                                style = MaterialTheme.typography.bodyLarge,
                                fontWeight = FontWeight.Medium,
                              )
                              Text(
                                tree?.lastDreamingSummary?.takeIf { it.isNotBlank() }
                                  ?: stringResource(R.string.memory_consolidate_idle_desc),
                                style = MaterialTheme.typography.bodySmall,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                              )
                            }
                            if (consolidating) {
                              CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
                            } else {
                              Text(
                                stringResource(R.string.memory_consolidate_run),
                                style = MaterialTheme.typography.labelLarge,
                                fontWeight = FontWeight.SemiBold,
                                color = MaterialTheme.colorScheme.primary,
                              )
                            }
                          }
                          if (profileDoc != null) {
                            HorizontalDivider(
                              modifier = Modifier.padding(horizontal = 14.dp),
                              thickness = 0.5.dp,
                              color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.5f),
                            )
                            Row(
                              Modifier
                                .fillMaxWidth()
                                .clickable { rawEditorDoc = profileDoc }
                                .padding(horizontal = 14.dp, vertical = 13.dp),
                              verticalAlignment = Alignment.CenterVertically,
                              horizontalArrangement = Arrangement.spacedBy(12.dp),
                            ) {
                              Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                                Text(
                                  stringResource(R.string.memory_settings_raw_title),
                                  style = MaterialTheme.typography.bodyLarge,
                                  fontWeight = FontWeight.Medium,
                                )
                                Text(
                                  stringResource(R.string.memory_settings_raw_desc),
                                  style = MaterialTheme.typography.bodySmall,
                                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                              }
                              ActionIcon(R.drawable.action_chevron_right, size = 14.dp, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                          }
                        }
                      }
                      tree?.let { t ->
                        val dir = t.memoryDir.ifBlank { "~/.xopc/memory" }
                        Text(
                          "$dir · ${stringResource(R.string.memory_local_storage_stats, t.totalEntries, t.recentRevisionCount)}",
                          style = MaterialTheme.typography.labelSmall,
                          color = MaterialTheme.colorScheme.onSurfaceVariant,
                          modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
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

      // Floating Bottom Undo / Toast Capsule Bar
      toastText?.let { bannerText ->
        XopcUndoBar(
          message = bannerText,
          undoLabel = if (toastRevertId != null) stringResource(R.string.memory_undo) else stringResource(R.string.memory_dismiss),
          onUndo = {
            val revId = toastRevertId
            if (revId == null) {
              toastText = null
              return@XopcUndoBar
            }
            scope.launch {
              val repo = repository ?: return@launch
              try {
                withContext(Dispatchers.IO) { repo.revertRevision(revId) }
                toastText = context.getString(R.string.memory_reverted_notice)
                toastRevertId = null
                reloadAll(silent = true)
                openedDocId?.let { reloadOpenedDoc(it, silent = true) }
              } catch (e: CancellationException) {
                throw e
              } catch (_: Exception) {
                toastText = context.getString(R.string.memory_revert_failed)
              }
            }
          },
          modifier = Modifier
            .align(Alignment.BottomCenter)
            .padding(horizontal = 16.dp, vertical = 14.dp),
        )
      }
    }
  }

  // ===== Bottom Sheet: Create New Project / Topic Notebook =====
  if (createSheetOpen) {
    var title by remember(createDocKind) { mutableStateOf("") }
    var summary by remember(createDocKind) { mutableStateOf("") }
    XopcBottomSheet(
      preset = XopcSheetPreset.Compact,
      onDismissRequest = { createSheetOpen = false; createDocKind = null },
    ) {
      val kind = createDocKind
      XopcSheetHeader(
        title = when (kind) {
          "project" -> stringResource(R.string.memory_create_project_title)
          "topic" -> stringResource(R.string.memory_create_topic_title)
          else -> stringResource(R.string.memory_create_choose_title)
        },
        onClose = { createSheetOpen = false; createDocKind = null },
        onBack = if (kind != null) ({ createDocKind = null }) else null,
      )
      Column(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        if (kind == null) {
          val palette = LocalNoteSemanticColors.current
          NotebookCreateOptionCard(
            iconRes = R.drawable.action_folder,
            iconBg = palette.amberBg,
            iconFg = palette.amberFg,
            title = stringResource(R.string.memory_create_project_title),
            subtitle = stringResource(R.string.memory_create_project_desc),
            onClick = { createDocKind = "project" },
          )
          NotebookCreateOptionCard(
            iconRes = R.drawable.more_notes,
            iconBg = palette.purpleBg,
            iconFg = palette.purpleFg,
            title = stringResource(R.string.memory_create_topic_title),
            subtitle = stringResource(R.string.memory_create_topic_desc),
            onClick = { createDocKind = "topic" },
          )
        } else {
          RecessedTextInput(
            value = title,
            onValueChange = { title = it.take(80) },
            placeholder = stringResource(if (kind == "project") R.string.memory_project_name_label else R.string.memory_topic_name_label),
            singleLine = true,
          )
          RecessedTextInput(
            value = summary,
            onValueChange = { summary = it.take(200) },
            placeholder = stringResource(R.string.memory_summary_optional),
            singleLine = true,
          )
          Spacer(Modifier.height(4.dp))
          Button(
            enabled = title.isNotBlank() && repository != null,
            onClick = {
              val t = title.trim()
              val s = summary.trim().takeIf { it.isNotEmpty() }
              createSheetOpen = false
              createDocKind = null
              scope.launch {
                val repo = repository ?: return@launch
                try {
                  val created = withContext(Dispatchers.IO) { repo.createDoc(kind, t, s) }
                  reloadAll(silent = true)
                  openedDocId = created.docId
                } catch (e: CancellationException) {
                  throw e
                } catch (_: Exception) {
                  toastText = context.getString(R.string.memory_create_failed)
                }
              }
            },
            shape = themedCorners(14),
            modifier = Modifier.fillMaxWidth().heightIn(min = XopcDesignTokens.ButtonHeightMd),
          ) {
            Text(stringResource(R.string.memory_create))
          }
        }
        Spacer(Modifier.height(12.dp))
      }
    }
  }

  // ===== Bottom Sheet: Add Entry =====
  addingTarget?.let { (docId, sectionTitle) ->
    var text by remember(docId, sectionTitle) { mutableStateOf("") }
    var pinned by remember(docId, sectionTitle) { mutableStateOf(false) }
    var isHardRule by remember(docId, sectionTitle) { mutableStateOf(false) }
    XopcBottomSheet(
      preset = XopcSheetPreset.Medium,
      onDismissRequest = { addingTarget = null },
    ) {
      XopcSheetHeader(
        title = stringResource(R.string.memory_add_to_section, sectionTitle),
        onClose = { addingTarget = null },
      )
      Column(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp).imePadding(),
        verticalArrangement = Arrangement.spacedBy(14.dp),
      ) {
        RecessedTextInput(
          value = text,
          onValueChange = { text = it.take(600) },
          placeholder = stringResource(R.string.memory_content_label),
          singleLine = false,
          minHeight = 112.dp,
        )
        EntryOptionsCard(
          pinned = pinned,
          onPinnedChange = { pinned = it },
          showHardRule = docId == "profile",
          isHardRule = isHardRule,
          onHardRuleChange = { isHardRule = it },
        )
        Button(
          enabled = text.isNotBlank() && repository != null,
          onClick = {
            val content = text.trim()
            val isCheckable = isGoalsSectionTitle(sectionTitle) || sectionTitle.contains("待办") || sectionTitle.contains("承诺")
            addingTarget = null
            scope.launch {
              val repo = repository ?: return@launch
              try {
                val (_, updated) = withContext(Dispatchers.IO) {
                  repo.patchDoc(
                    docId,
                    MemoryPatchRequest(
                      action = "add",
                      section = sectionTitle,
                      content = content,
                      pinned = pinned,
                      isHardRule = if (docId == "profile") isHardRule else null,
                      checked = if (isCheckable) false else null,
                    ),
                  )
                }
                if (docId == "profile") profileDoc = updated else openedDoc = updated
                reloadAll(silent = true)
              } catch (e: CancellationException) {
                throw e
              } catch (_: Exception) {
                toastText = context.getString(R.string.memory_save_failed)
              }
            }
          },
          shape = themedCorners(14),
          modifier = Modifier.fillMaxWidth().heightIn(min = XopcDesignTokens.ButtonHeightMd),
        ) {
          Text(stringResource(R.string.memory_save))
        }
        Spacer(Modifier.height(12.dp))
      }
    }
  }

  // ===== Bottom Sheet: Edit Entry (with Pin / HardRule / Forget) =====
  editingTarget?.let { (docId, docKind, entry) ->
    var text by remember(entry.entryKey) { mutableStateOf(entry.cleanText) }
    var pinned by remember(entry.entryKey) { mutableStateOf(entry.pinned) }
    var isHardRule by remember(entry.entryKey) { mutableStateOf(entry.isHardRule) }
    XopcBottomSheet(
      preset = XopcSheetPreset.Medium,
      onDismissRequest = { editingTarget = null },
    ) {
      XopcSheetHeader(
        title = stringResource(R.string.memory_edit_title),
        subtitle = listOfNotNull(androidOriginName(context, entry.origin), entry.entryDate).joinToString(" · "),
        onClose = { editingTarget = null },
      )
      Column(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp).imePadding(),
        verticalArrangement = Arrangement.spacedBy(14.dp),
      ) {
        RecessedTextInput(
          value = text,
          onValueChange = { text = it.take(600) },
          placeholder = stringResource(R.string.memory_content_label),
          singleLine = false,
          minHeight = 112.dp,
        )
        EntryOptionsCard(
          pinned = pinned,
          onPinnedChange = { pinned = it },
          showHardRule = docKind == "profile",
          isHardRule = isHardRule,
          onHardRuleChange = { isHardRule = it },
        )
        Row(
          Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          XopcButton(
            label = stringResource(R.string.memory_forget),
            variant = XopcButtonVariant.Danger,
            enabled = repository != null,
            onClick = {
              editingTarget = null
              scope.launch {
                val repo = repository ?: return@launch
                try {
                  val (receipt, updated) = withContext(Dispatchers.IO) {
                    repo.patchDoc(docId, MemoryPatchRequest(action = "remove", entryKey = entry.entryKey))
                  }
                  if (docId == "profile") profileDoc = updated else openedDoc = updated
                  toastText = context.getString(R.string.memory_forgotten_notice)
                  toastRevertId = receipt.revisionId
                  reloadAll(silent = true)
                } catch (e: CancellationException) {
                  throw e
                } catch (_: Exception) {
                  toastText = context.getString(R.string.memory_forget_failed)
                }
              }
            },
          )
          Button(
            enabled = text.isNotBlank() && repository != null,
            onClick = {
              val content = text.trim()
              editingTarget = null
              scope.launch {
                val repo = repository ?: return@launch
                try {
                  val (_, updated) = withContext(Dispatchers.IO) {
                    repo.patchDoc(
                      docId,
                      MemoryPatchRequest(
                        action = "replace",
                        content = content,
                        entryKey = entry.entryKey,
                        pinned = pinned,
                        isHardRule = if (docKind == "profile") isHardRule else null,
                        recordHistory = docKind == "project",
                      ),
                    )
                  }
                  if (docId == "profile") profileDoc = updated else openedDoc = updated
                  reloadAll(silent = true)
                } catch (e: CancellationException) {
                  throw e
                } catch (_: Exception) {
                  toastText = context.getString(R.string.memory_save_failed)
                }
              }
            },
            shape = themedCorners(14),
            modifier = Modifier.weight(1f).heightIn(min = XopcDesignTokens.ButtonHeightMd),
          ) {
            Text(stringResource(R.string.memory_save))
          }
        }
        Spacer(Modifier.height(12.dp))
      }
    }
  }

  // ===== Bottom Sheet: Raw Markdown Source Editor =====
  rawEditorDoc?.let { doc ->
    var draft by remember(doc.docId) { mutableStateOf(doc.rawMarkdown) }
    XopcBottomSheet(
      preset = XopcSheetPreset.Large,
      onDismissRequest = { rawEditorDoc = null },
    ) {
      XopcSheetHeader(
        title = doc.relPath,
        onClose = { rawEditorDoc = null },
      )
      Column(
        Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 8.dp).imePadding(),
        verticalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        RecessedTextInput(
          value = draft,
          onValueChange = { draft = it },
          placeholder = "",
          singleLine = false,
          minHeight = 260.dp,
          monospace = true,
          modifier = Modifier.weight(1f, fill = false),
        )
        Button(
          enabled = repository != null,
          onClick = {
            val content = draft
            rawEditorDoc = null
            scope.launch {
              val repo = repository ?: return@launch
              try {
                val updated = withContext(Dispatchers.IO) { repo.saveDocRaw(doc.docId, content) }
                if (doc.docId == "profile") profileDoc = updated else openedDoc = updated
                reloadAll(silent = true)
              } catch (e: CancellationException) {
                throw e
              } catch (_: Exception) {
                toastText = context.getString(R.string.memory_save_failed)
              }
            }
          },
          shape = themedCorners(14),
          modifier = Modifier.fillMaxWidth().heightIn(min = XopcDesignTokens.ButtonHeightMd),
        ) {
          Text(stringResource(R.string.memory_save))
        }
        Spacer(Modifier.height(12.dp))
      }
    }
  }

  // ===== Confirm Delete Notebook Dialog =====
  confirmDeleteDoc?.let { targetDoc ->
    XopcConfirmDialog(
      onDismiss = { confirmDeleteDoc = null },
      onConfirm = {
        confirmDeleteDoc = null
        scope.launch {
          val repo = repository ?: return@launch
          try {
            withContext(Dispatchers.IO) { repo.deleteDoc(targetDoc.docId) }
            openedDocId = null
            toastText = context.getString(R.string.memory_deleted_notice, targetDoc.frontmatter.title)
            toastRevertId = null
            reloadAll(silent = true)
          } catch (e: CancellationException) {
            throw e
          } catch (_: Exception) {
            toastText = context.getString(R.string.memory_delete_failed)
          }
        }
      },
      title = stringResource(R.string.memory_delete_doc_title, targetDoc.frontmatter.title),
      message = stringResource(R.string.memory_delete_doc_message),
      confirmLabel = stringResource(R.string.memory_delete),
      cancelLabel = stringResource(R.string.memory_cancel),
      destructive = true,
      confirmEnabled = repository != null,
    )
  }
}

@Composable
private fun AboutYouTopSearchHeader(
  query: String,
  onQueryChange: (String) -> Unit,
  onClose: () -> Unit,
) {
  val focusRequester = remember { FocusRequester() }
  LaunchedEffect(Unit) { runCatching { focusRequester.requestFocus() } }
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .padding(horizontal = XopcDesignTokens.PagePaddingX, vertical = 8.dp)
      .heightIn(min = XopcDesignTokens.ButtonHeightMd),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    XopcHeaderIconButton(
      onClick = onClose,
      modifier = Modifier.testTag("about-you-back"),
    ) {
      ActionIcon(R.drawable.action_back, size = XopcDesignTokens.IconHeader, contentDescription = stringResource(R.string.progress_back))
    }
    Surface(
      shape = CircleShape,
      color = floatingPillSurfaceColor(MaterialTheme.colorScheme),
      modifier = Modifier.weight(1f).heightIn(min = XopcDesignTokens.ButtonHeightMd),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth().padding(start = 14.dp, end = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        ActionIcon(R.drawable.action_search, size = 17.dp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        BasicTextField(
          value = query,
          onValueChange = onQueryChange,
          singleLine = true,
          textStyle = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurface),
          cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
          keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
          modifier = Modifier
            .weight(1f)
            .focusRequester(focusRequester)
            .testTag("about-you-search"),
          decorationBox = { inner ->
            Box(contentAlignment = Alignment.CenterStart) {
              if (query.isEmpty()) {
                Text(
                  stringResource(R.string.memory_search_placeholder),
                  style = MaterialTheme.typography.bodyMedium,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }
              inner()
            }
          },
        )
        if (query.isNotEmpty()) {
          Box(
            modifier = Modifier
              .size(28.dp)
              .clip(CircleShape)
              .background(MaterialTheme.colorScheme.surfaceContainer)
              .clickable { onQueryChange("") }
              .testTag("about-you-search-clear"),
            contentAlignment = Alignment.Center,
          ) {
            ActionIcon(R.drawable.action_close, size = 14.dp, color = MaterialTheme.colorScheme.onSurfaceVariant)
          }
        }
      }
    }
    XopcHeaderIconButton(
      onClick = onClose,
      modifier = Modifier.testTag("about-you-search-toggle-close"),
    ) {
      ActionIcon(R.drawable.action_close, size = XopcDesignTokens.IconHeader, contentDescription = stringResource(R.string.assistant_close))
    }
  }
}

@Composable
private fun HeroPortraitCard(
  narrativeSummary: String?,
  quickInput: String,
  quickBusy: Boolean,
  canSubmit: Boolean,
  onQuickInputChange: (String) -> Unit,
  onSubmit: () -> Unit,
) {
  val empty = isEmptyNarrative(narrativeSummary)
  val scheme = MaterialTheme.colorScheme
  val inputFocusRequester = remember { FocusRequester() }
  Surface(
    shape = themedCorners(20),
    color = scheme.surface,
    modifier = Modifier.fillMaxWidth().testTag("ai-portrait-card"),
  ) {
    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Row(
        Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
      ) {
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Box(Modifier.size(7.dp).clip(CircleShape).background(scheme.primary))
          Text(
            stringResource(R.string.memory_portrait_title),
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.SemiBold,
            color = scheme.primary,
          )
        }
        Text(
          stringResource(if (empty) R.string.memory_portrait_status_empty else R.string.memory_portrait_status_ready),
          style = MaterialTheme.typography.labelSmall,
          color = scheme.onSurfaceVariant,
        )
      }

      Text(
        text = if (empty) stringResource(R.string.memory_portrait_empty) else narrativeSummary!!.trim(),
        style = MaterialTheme.typography.bodyMedium,
        color = if (empty) scheme.onSurfaceVariant else scheme.onSurface,
      )

      // Recessed borderless quick-correction capsule
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .clip(CircleShape)
          .background(scheme.surfaceContainer)
          .padding(start = 14.dp, end = 5.dp, top = 5.dp, bottom = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        BasicTextField(
          value = quickInput,
          onValueChange = onQuickInputChange,
          singleLine = true,
          textStyle = MaterialTheme.typography.bodyMedium.copy(color = scheme.onSurface),
          cursorBrush = SolidColor(scheme.primary),
          keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
          keyboardActions = KeyboardActions(onSend = { if (canSubmit) onSubmit() }),
          modifier = Modifier.weight(1f).padding(vertical = 5.dp).focusRequester(inputFocusRequester),
          decorationBox = { inner ->
            Box(contentAlignment = Alignment.CenterStart) {
              if (quickInput.isEmpty()) {
                Text(
                  stringResource(R.string.memory_quick_correct_placeholder),
                  style = MaterialTheme.typography.bodySmall,
                  color = scheme.onSurfaceVariant,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }
              inner()
            }
          },
        )
        Box(
          modifier = Modifier
            .size(32.dp)
            .clip(CircleShape)
            .background(if (canSubmit) scheme.primary else scheme.surfaceContainerHigh)
            .clickable(enabled = canSubmit, onClick = onSubmit),
          contentAlignment = Alignment.Center,
        ) {
          if (quickBusy) {
            CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 2.dp, color = scheme.onPrimary)
          } else {
            ActionIcon(
              R.drawable.action_arrow_up,
              size = 16.dp,
              color = if (canSubmit) scheme.onPrimary else scheme.onSurfaceVariant,
              contentDescription = stringResource(R.string.memory_quick_correct_submit),
            )
          }
        }
      }

      if (empty) {
        val starters = listOf(
          stringResource(R.string.memory_starter_identity_label) to stringResource(R.string.memory_starter_identity_prompt),
          stringResource(R.string.memory_starter_style_label) to stringResource(R.string.memory_starter_style_prompt),
          stringResource(R.string.memory_starter_goal_label) to stringResource(R.string.memory_starter_goal_prompt),
        )
        Row(
          modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          starters.forEach { (label, prompt) ->
            Box(
              modifier = Modifier
                .clip(CircleShape)
                .background(scheme.surfaceContainerLow)
                .clickable {
                  onQuickInputChange(prompt)
                  runCatching { inputFocusRequester.requestFocus() }
                }
                .padding(horizontal = 10.dp, vertical = 5.dp),
            ) {
              Text(label, style = MaterialTheme.typography.labelMedium, color = scheme.onSurfaceVariant)
            }
          }
        }
      }
    }
  }
}

@Composable
private fun SectionHeadingRow(
  title: String,
  countText: String? = null,
  actionContent: (@Composable () -> Unit)? = null,
) {
  Row(
    modifier = Modifier.fillMaxWidth().padding(horizontal = 4.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.SpaceBetween,
  ) {
    Row(
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      Text(
        title,
        style = MaterialTheme.typography.labelLarge,
        fontWeight = FontWeight.SemiBold,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      if (!countText.isNullOrBlank()) {
        Text(
          countText,
          style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
          color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.8f),
        )
      }
    }
    actionContent?.invoke()
  }
}

@Composable
private fun CompactAddIconButton(onClick: () -> Unit, contentDescription: String) {
  Box(
    modifier = Modifier
      .size(28.dp)
      .clip(CircleShape)
      .background(MaterialTheme.colorScheme.surfaceContainerHigh)
      .clickable(onClick = onClick),
    contentAlignment = Alignment.Center,
  ) {
    ActionIcon(R.drawable.action_add, size = 15.dp, color = MaterialTheme.colorScheme.onSurfaceVariant, contentDescription = contentDescription)
  }
}

@Composable
private fun GoalsFocusSection(
  entries: List<MemoryParsedEntry>,
  onAdd: () -> Unit,
  onEdit: (MemoryParsedEntry) -> Unit,
  onToggleCheck: (MemoryParsedEntry) -> Unit,
) {
  val activeCount = entries.count { it.checked != true }
  val palette = LocalNoteSemanticColors.current
  val statusColors = LocalStatusColors.current
  val scheme = MaterialTheme.colorScheme

  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    SectionHeadingRow(
      title = stringResource(R.string.memory_goals_title),
      countText = if (entries.isNotEmpty()) stringResource(R.string.memory_goals_active_count, activeCount) else null,
      actionContent = {
        CompactAddIconButton(onClick = onAdd, contentDescription = stringResource(R.string.memory_section_add))
      },
    )
    Surface(
      shape = themedCorners(18),
      color = scheme.surface,
      modifier = Modifier.fillMaxWidth(),
    ) {
      if (entries.isEmpty()) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onAdd)
            .padding(horizontal = 14.dp, vertical = 13.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          Box(
            modifier = Modifier.size(30.dp).clip(themedCorners(9)).background(palette.amberBg),
            contentAlignment = Alignment.Center,
          ) {
            ActionIcon(R.drawable.more_goals, size = 16.dp, color = palette.amberFg)
          }
          Text(
            stringResource(R.string.memory_goals_empty_hint),
            style = MaterialTheme.typography.bodySmall,
            color = scheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
          )
          ActionIcon(R.drawable.action_chevron_right, size = 14.dp, color = scheme.onSurfaceVariant)
        }
      } else {
        Column {
          entries.forEachIndexed { idx, entry ->
            if (idx > 0) {
              HorizontalDivider(
                modifier = Modifier.padding(start = 44.dp, end = 14.dp),
                thickness = 0.5.dp,
                color = scheme.outlineVariant.copy(alpha = 0.5f),
              )
            }
            val done = entry.checked == true
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .clickable { onEdit(entry) }
                .padding(horizontal = 14.dp, vertical = 12.dp),
              verticalAlignment = Alignment.Top,
              horizontalArrangement = Arrangement.spacedBy(11.dp),
            ) {
              Box(
                modifier = Modifier
                  .padding(top = 2.dp)
                  .size(20.dp)
                  .clip(CircleShape)
                  .background(if (done) statusColors.success else Color.Transparent)
                  .then(
                    if (!done) Modifier.border(1.5.dp, scheme.outline, CircleShape) else Modifier,
                  )
                  .clickable { onToggleCheck(entry) },
                contentAlignment = Alignment.Center,
              ) {
                if (done) {
                  ActionIcon(R.drawable.action_check, size = 12.dp, color = scheme.onPrimary)
                }
              }
              Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                  entry.cleanText,
                  style = MaterialTheme.typography.bodyMedium,
                  color = if (done) scheme.onSurfaceVariant else scheme.onSurface,
                  textDecoration = if (done) TextDecoration.LineThrough else TextDecoration.None,
                )
                EntryBadgesMetaRow(entry)
              }
            }
          }
        }
      }
    }
  }
}

@Composable
private fun UnifiedProfileGroupSection(
  sections: List<ai.xopc.mobile.gateway.MemoryParsedSection>,
  onAdd: (String) -> Unit,
  onEdit: (MemoryParsedEntry) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    SectionHeadingRow(title = stringResource(R.string.memory_profile_group_title))
    Surface(
      shape = themedCorners(18),
      color = scheme.surface,
      modifier = Modifier.fillMaxWidth(),
    ) {
      Column {
        sections.forEachIndexed { secIdx, sec ->
          if (secIdx > 0) {
            HorizontalDivider(
              modifier = Modifier.padding(horizontal = 14.dp),
              thickness = 0.5.dp,
              color = scheme.outlineVariant.copy(alpha = 0.5f),
            )
          }
          if (sec.entries.isEmpty()) {
            val hint = when {
              sec.title.contains("身份") || sec.title.contains("背景") -> stringResource(R.string.memory_identity_empty_hint)
              sec.title.contains("偏好") || sec.title.contains("规则") -> stringResource(R.string.memory_preferences_empty_hint)
              else -> stringResource(R.string.memory_section_empty_hint)
            }
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .clickable { onAdd(sec.title) }
                .padding(horizontal = 14.dp, vertical = 14.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
              Text(
                sec.title,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
                color = scheme.onSurface,
              )
              Spacer(Modifier.weight(1f))
              Text(
                hint,
                style = MaterialTheme.typography.bodySmall,
                color = scheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
              ActionIcon(R.drawable.action_add, size = 15.dp, color = scheme.onSurfaceVariant)
            }
          } else {
            Column {
              Row(
                modifier = Modifier.fillMaxWidth().padding(start = 14.dp, end = 14.dp, top = 12.dp, bottom = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
              ) {
                Text(
                  sec.title,
                  style = MaterialTheme.typography.labelMedium,
                  fontWeight = FontWeight.SemiBold,
                  color = scheme.onSurfaceVariant,
                )
                CompactAddIconButton(onClick = { onAdd(sec.title) }, contentDescription = stringResource(R.string.memory_section_add))
              }
              sec.entries.forEachIndexed { entryIdx, entry ->
                if (entryIdx > 0) {
                  HorizontalDivider(
                    modifier = Modifier.padding(horizontal = 14.dp),
                    thickness = 0.5.dp,
                    color = scheme.outlineVariant.copy(alpha = 0.5f),
                  )
                }
                Row(
                  modifier = Modifier
                    .fillMaxWidth()
                    .clickable { onEdit(entry) }
                    .padding(horizontal = 14.dp, vertical = 10.dp),
                  verticalAlignment = Alignment.Top,
                  horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                  Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(entry.cleanText, style = MaterialTheme.typography.bodyMedium, color = scheme.onSurface)
                    if (entry.pinned || entry.isHardRule) {
                      EntryBadgesMetaRow(entry, showOrigin = false)
                    }
                  }
                  ActionIcon(R.drawable.action_chevron_right, size = 14.dp, color = scheme.onSurfaceVariant)
                }
              }
            }
          }
        }
      }
    }
  }
}

@Composable
private fun EntryBadgesMetaRow(entry: MemoryParsedEntry, showOrigin: Boolean = true) {
  val context = LocalContext.current
  val scheme = MaterialTheme.colorScheme
  val attention = LocalAttentionColors.current
  val metaText = if (showOrigin) {
    listOfNotNull(entry.entryDate, androidOriginName(context, entry.origin)).joinToString(" · ")
  } else ""
  if (!entry.pinned && !entry.isHardRule && metaText.isEmpty()) return
  Row(
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    if (entry.pinned) {
      Box(
        Modifier
          .clip(themedCorners(6))
          .background(scheme.primaryContainer)
          .padding(horizontal = 6.dp, vertical = 1.dp),
      ) {
        Text(stringResource(R.string.memory_tag_pinned), style = MaterialTheme.typography.labelSmall, color = scheme.primary)
      }
    }
    if (entry.isHardRule) {
      Box(
        Modifier
          .clip(themedCorners(6))
          .background(attention.fill)
          .padding(horizontal = 6.dp, vertical = 1.dp),
      ) {
        Text(stringResource(R.string.memory_tag_hard_rule), style = MaterialTheme.typography.labelSmall, color = attention.foreground)
      }
    }
    if (metaText.isNotEmpty()) {
      Text(metaText, style = MaterialTheme.typography.labelSmall, color = scheme.onSurfaceVariant)
    }
  }
}

private data class NotebookRowSpec(
  val doc: MemoryDocMeta,
  val kindLabel: String,
  val iconRes: Int,
  val iconBg: Color,
  val iconFg: Color,
)

@Composable
private fun MemoryNotebooksSection(
  tree: MemoryTreeResponse,
  onOpenDoc: (String) -> Unit,
  onCreateNew: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val palette = LocalNoteSemanticColors.current
  val projectLabel = stringResource(R.string.memory_badge_project)
  val topicLabel = stringResource(R.string.memory_badge_topic)
  val agentLabel = stringResource(R.string.memory_badge_agent)
  val journalLabel = stringResource(R.string.memory_badge_journal)

  val rows = buildList {
    tree.projects.forEach { add(NotebookRowSpec(it, projectLabel, R.drawable.action_folder, palette.amberBg, palette.amberFg)) }
    tree.topics.forEach { add(NotebookRowSpec(it, topicLabel, R.drawable.more_notes, palette.purpleBg, palette.purpleFg)) }
    tree.agents.forEach { add(NotebookRowSpec(it, agentLabel, R.drawable.more_agents, palette.mintBg, palette.mintFg)) }
    tree.journals.take(3).forEach { add(NotebookRowSpec(it, journalLabel, R.drawable.action_clock, scheme.surfaceContainer, scheme.onSurfaceVariant)) }
  }

  Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    SectionHeadingRow(
      title = stringResource(R.string.memory_notebooks_title),
      countText = if (rows.isNotEmpty()) rows.size.toString() else null,
      actionContent = {
        Row(
          modifier = Modifier
            .clip(themedCorners(8))
            .clickable(onClick = onCreateNew)
            .padding(horizontal = 6.dp, vertical = 3.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(3.dp),
        ) {
          ActionIcon(R.drawable.action_add, size = 14.dp, color = scheme.primary)
          Text(
            stringResource(R.string.memory_notebooks_new),
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.Medium,
            color = scheme.primary,
          )
        }
      },
    )
    Surface(
      shape = themedCorners(18),
      color = scheme.surface,
      modifier = Modifier.fillMaxWidth(),
    ) {
      if (rows.isEmpty()) {
        Text(
          stringResource(R.string.memory_notebooks_empty),
          style = MaterialTheme.typography.bodySmall,
          color = scheme.onSurfaceVariant,
          modifier = Modifier.padding(16.dp),
        )
      } else {
        Column {
          rows.forEachIndexed { idx, spec ->
            if (idx > 0) {
              HorizontalDivider(
                modifier = Modifier.padding(start = 60.dp, end = 14.dp),
                thickness = 0.5.dp,
                color = scheme.outlineVariant.copy(alpha = 0.5f),
              )
            }
            val subText = listOfNotNull(spec.kindLabel, spec.doc.summary.takeIf { it.isNotBlank() }).joinToString(" · ")
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .clickable { onOpenDoc(spec.doc.docId) }
                .padding(horizontal = 14.dp, vertical = 12.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
              Box(
                modifier = Modifier.size(34.dp).clip(themedCorners(10)).background(spec.iconBg),
                contentAlignment = Alignment.Center,
              ) {
                ActionIcon(spec.iconRes, size = 17.dp, color = spec.iconFg)
              }
              Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(
                  spec.doc.title,
                  style = MaterialTheme.typography.bodyMedium,
                  fontWeight = FontWeight.Medium,
                  color = scheme.onSurface,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
                Text(
                  subText,
                  style = MaterialTheme.typography.bodySmall,
                  color = scheme.onSurfaceVariant,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }
              Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
              ) {
                Text(
                  spec.doc.entryCount.toString(),
                  style = MaterialTheme.typography.labelMedium.copy(fontFeatureSettings = "tnum"),
                  color = scheme.onSurfaceVariant,
                  maxLines = 1,
                )
                ActionIcon(R.drawable.action_chevron_right, size = 14.dp, color = scheme.onSurfaceVariant)
              }
            }
          }
        }
      }
    }
  }
}

@Composable
private fun DreamingStrip(summary: String) {
  val scheme = MaterialTheme.colorScheme
  val palette = LocalNoteSemanticColors.current
  Surface(
    shape = themedCorners(14),
    color = scheme.surface,
    modifier = Modifier.fillMaxWidth(),
  ) {
    Row(
      Modifier.padding(horizontal = 14.dp, vertical = 11.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Box(
        Modifier.size(30.dp).clip(themedCorners(9)).background(palette.blueBg),
        contentAlignment = Alignment.Center,
      ) {
        ActionIcon(R.drawable.action_lightbulb, size = 15.dp, color = palette.blueFg)
      }
      Text(
        summary,
        style = MaterialTheme.typography.bodySmall,
        color = scheme.onSurfaceVariant,
        modifier = Modifier.weight(1f),
      )
    }
  }
}

@Composable
private fun TimelineRevisionRow(
  rev: MemoryRevision,
  expanded: Boolean,
  canRevert: Boolean,
  onToggle: () -> Unit,
  onRevert: () -> Unit,
) {
  val context = LocalContext.current
  val scheme = MaterialTheme.colorScheme
  val attention = LocalAttentionColors.current
  Column(
    modifier = Modifier
      .fillMaxWidth()
      .clickable(onClick = onToggle)
      .padding(horizontal = 14.dp, vertical = 13.dp),
    verticalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Row(
      Modifier.fillMaxWidth(),
      verticalAlignment = Alignment.Top,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(rev.summary, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, color = scheme.onSurface)
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Box(
            Modifier.clip(themedCorners(5)).background(scheme.surfaceContainer).padding(horizontal = 6.dp, vertical = 1.dp),
          ) {
            Text(androidActorName(context, rev.actor), style = MaterialTheme.typography.labelSmall, color = scheme.onSurfaceVariant)
          }
          Text(
            rev.docTitle,
            style = MaterialTheme.typography.bodySmall,
            color = scheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
          )
          if (rev.revertedAt != null) {
            Box(
              Modifier.clip(themedCorners(5)).background(attention.fill).padding(horizontal = 6.dp, vertical = 1.dp),
            ) {
              Text(stringResource(R.string.memory_reverted_badge), style = MaterialTheme.typography.labelSmall, color = attention.foreground)
            }
          }
        }
      }
      ActionIcon(
        if (expanded) R.drawable.action_chevron_down else R.drawable.action_chevron_right,
        size = 14.dp,
        color = scheme.onSurfaceVariant,
      )
    }
    if (expanded) {
      AndroidDiffLines(rev.diffUnified)
      if (canRevert) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
          Box(
            modifier = Modifier
              .clip(CircleShape)
              .background(scheme.primaryContainer)
              .clickable(onClick = onRevert)
              .padding(horizontal = 12.dp, vertical = 6.dp),
          ) {
            Text(
              stringResource(R.string.memory_revert_change),
              style = MaterialTheme.typography.labelMedium,
              fontWeight = FontWeight.Medium,
              color = scheme.primary,
            )
          }
        }
      }
    }
  }
}

@Composable
private fun MemoryDocDetailContent(
  doc: MemoryParsedDoc?,
  loading: Boolean,
  refreshing: Boolean,
  loadError: Boolean,
  topPadding: Dp,
  bottomPadding: Dp,
  onRefresh: () -> Unit,
  onRetry: () -> Unit,
  onAddEntry: (String) -> Unit,
  onEditEntry: (MemoryParsedEntry) -> Unit,
  onToggleCheck: (MemoryParsedEntry) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val statusColors = LocalStatusColors.current
  XopcPullToRefreshBox(
    isRefreshing = refreshing,
    onRefresh = onRefresh,
    modifier = Modifier.fillMaxSize(),
  ) {
    LazyColumn(
      Modifier.fillMaxSize(),
      contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = topPadding + 8.dp, bottom = bottomPadding),
      verticalArrangement = Arrangement.spacedBy(18.dp),
    ) {
    if (loading && doc == null) {
      item { XopcListSkeleton(rows = 4) }
    } else if (loadError && doc == null) {
      item {
        XopcErrorState(
          message = stringResource(R.string.memory_doc_load_failed),
          retryLabel = stringResource(R.string.memory_retry),
          onRetry = onRetry,
        )
      }
    } else if (doc != null) {
      if (doc.frontmatter.summary.isNotBlank()) {
        item {
          Text(
            doc.frontmatter.summary,
            style = MaterialTheme.typography.bodySmall,
            color = scheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 4.dp),
          )
        }
      }
      itemsIndexed(doc.sections, key = { idx, sec -> "${sec.title}#$idx" }) { _, sec ->
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          SectionHeadingRow(
            title = sec.title,
            countText = if (sec.entries.isNotEmpty()) sec.entries.size.toString() else null,
            actionContent = if (sec.title != "历史变更") ({
              CompactAddIconButton(onClick = { onAddEntry(sec.title) }, contentDescription = stringResource(R.string.memory_section_add))
            }) else null,
          )
          Surface(
            shape = themedCorners(18),
            color = scheme.surface,
            modifier = Modifier.fillMaxWidth(),
          ) {
            if (sec.entries.isEmpty()) {
              Text(
                stringResource(R.string.memory_section_empty),
                style = MaterialTheme.typography.bodySmall,
                color = scheme.onSurfaceVariant,
                modifier = Modifier
                  .fillMaxWidth()
                  .clickable(enabled = sec.title != "历史变更") { onAddEntry(sec.title) }
                  .padding(14.dp),
              )
            } else {
              Column {
                sec.entries.forEachIndexed { idx, entry ->
                  if (idx > 0) {
                    HorizontalDivider(
                      modifier = Modifier.padding(horizontal = 14.dp),
                      thickness = 0.5.dp,
                      color = scheme.outlineVariant.copy(alpha = 0.5f),
                    )
                  }
                  Row(
                    modifier = Modifier
                      .fillMaxWidth()
                      .clickable { onEditEntry(entry) }
                      .padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.Top,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                  ) {
                    if (entry.checked != null) {
                      val done = entry.checked
                      Box(
                        modifier = Modifier
                          .padding(top = 2.dp)
                          .size(20.dp)
                          .clip(CircleShape)
                          .background(if (done) statusColors.success else Color.Transparent)
                          .then(if (!done) Modifier.border(1.5.dp, scheme.outline, CircleShape) else Modifier)
                          .clickable { onToggleCheck(entry) },
                        contentAlignment = Alignment.Center,
                      ) {
                        if (done) ActionIcon(R.drawable.action_check, size = 12.dp, color = scheme.onPrimary)
                      }
                    }
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                      Text(
                        entry.cleanText,
                        style = MaterialTheme.typography.bodyMedium,
                        color = if (entry.checked == true) scheme.onSurfaceVariant else scheme.onSurface,
                        textDecoration = if (entry.checked == true) TextDecoration.LineThrough else TextDecoration.None,
                      )
                      EntryBadgesMetaRow(entry)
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
}

@Composable
private fun NotebookCreateOptionCard(
  iconRes: Int,
  iconBg: Color,
  iconFg: Color,
  title: String,
  subtitle: String,
  onClick: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clip(themedCorners(16))
      .background(scheme.surfaceContainerLow)
      .clickable(onClick = onClick)
      .padding(14.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Box(
      modifier = Modifier.size(36.dp).clip(themedCorners(10)).background(iconBg),
      contentAlignment = Alignment.Center,
    ) {
      ActionIcon(iconRes, size = 18.dp, color = iconFg)
    }
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
      Text(title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, color = scheme.onSurface)
      Text(subtitle, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
    }
    ActionIcon(R.drawable.action_chevron_right, size = 14.dp, color = scheme.onSurfaceVariant)
  }
}

@Composable
private fun EntryOptionsCard(
  pinned: Boolean,
  onPinnedChange: (Boolean) -> Unit,
  showHardRule: Boolean,
  isHardRule: Boolean,
  onHardRuleChange: (Boolean) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  Column(
    modifier = Modifier
      .fillMaxWidth()
      .clip(themedCorners(14))
      .background(scheme.surfaceContainerLow),
  ) {
    Row(
      Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      Column(Modifier.weight(1f)) {
        Text(stringResource(R.string.memory_pin), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
        Text(stringResource(R.string.memory_pin_desc), style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
      }
      XopcSwitch(checked = pinned, onCheckedChange = onPinnedChange)
    }
    if (showHardRule) {
      HorizontalDivider(
        modifier = Modifier.padding(horizontal = 14.dp),
        thickness = 0.5.dp,
        color = scheme.outlineVariant.copy(alpha = 0.5f),
      )
      Row(
        Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        Column(Modifier.weight(1f)) {
          Text(stringResource(R.string.memory_hard_rule_option), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
          Text(stringResource(R.string.memory_hard_rule_desc), style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
        }
        XopcSwitch(checked = isHardRule, onCheckedChange = onHardRuleChange)
      }
    }
  }
}

@Composable
private fun RecessedTextInput(
  value: String,
  onValueChange: (String) -> Unit,
  placeholder: String,
  singleLine: Boolean,
  modifier: Modifier = Modifier,
  minHeight: Dp = 46.dp,
  monospace: Boolean = false,
) {
  val scheme = MaterialTheme.colorScheme
  val baseStyle = if (monospace) {
    MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace, color = scheme.onSurface)
  } else {
    MaterialTheme.typography.bodyMedium.copy(color = scheme.onSurface)
  }
  Box(
    modifier = modifier
      .fillMaxWidth()
      .heightIn(min = minHeight)
      .clip(themedCorners(14))
      .background(scheme.surfaceContainer)
      .padding(horizontal = 14.dp, vertical = 12.dp),
    contentAlignment = if (singleLine) Alignment.CenterStart else Alignment.TopStart,
  ) {
    BasicTextField(
      value = value,
      onValueChange = onValueChange,
      singleLine = singleLine,
      textStyle = baseStyle,
      cursorBrush = SolidColor(scheme.primary),
      modifier = Modifier.fillMaxWidth(),
      decorationBox = { inner ->
        Box(contentAlignment = if (singleLine) Alignment.CenterStart else Alignment.TopStart) {
          if (value.isEmpty() && placeholder.isNotEmpty()) {
            Text(placeholder, style = baseStyle.copy(color = scheme.onSurfaceVariant))
          }
          inner()
        }
      },
    )
  }
}

@Composable
private fun AndroidDiffLines(diff: String) {
  val lines = diff.lines().filter { !it.startsWith("--- ") && !it.startsWith("+++ ") && !it.startsWith("@@ ") }
    .filter { it.startsWith("+") || it.startsWith("-") }
  val statusColors = LocalStatusColors.current
  Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
    if (lines.isEmpty()) {
      Text(stringResource(R.string.memory_diff_empty), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    } else {
      lines.forEach { line ->
        val added = line.startsWith("+")
        val bg = if (added) statusColors.successSoft else statusColors.dangerSoft
        val fg = if (added) statusColors.success else MaterialTheme.colorScheme.error
        Text(
          line,
          style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
          color = fg,
          modifier = Modifier.fillMaxWidth().background(bg, themedCorners(8)).padding(horizontal = 8.dp, vertical = 5.dp),
        )
      }
    }
  }
}

private fun androidOriginName(context: android.content.Context, origin: String): String = when (origin) {
  "explicit" -> context.getString(R.string.memory_origin_explicit)
  "learned" -> context.getString(R.string.memory_origin_learned)
  "verified" -> context.getString(R.string.memory_origin_verified)
  "manual" -> context.getString(R.string.memory_origin_manual)
  "migrated" -> context.getString(R.string.memory_origin_migrated)
  else -> origin
}

private fun androidActorName(context: android.content.Context, actor: String): String = when (actor) {
  "user" -> context.getString(R.string.memory_actor_user)
  "agent_tool" -> context.getString(R.string.memory_actor_agent_tool)
  "background_learn" -> context.getString(R.string.memory_actor_background_learn)
  "dreaming" -> context.getString(R.string.memory_actor_dreaming)
  "external_edit" -> context.getString(R.string.memory_actor_external_edit)
  "migration" -> context.getString(R.string.memory_actor_migration)
  else -> actor
}
