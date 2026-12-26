package ai.xopc.mobile.ui.main

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerDefaults
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Checkbox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import ai.xopc.mobile.R
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import ai.xopc.mobile.gateway.MemoryDocMeta
import ai.xopc.mobile.gateway.MemoryParsedDoc
import ai.xopc.mobile.gateway.MemoryParsedEntry
import ai.xopc.mobile.gateway.MemoryPatchRequest
import ai.xopc.mobile.gateway.MemoryPrivacySettings
import ai.xopc.mobile.gateway.MemoryRepository
import ai.xopc.mobile.gateway.MemoryRevision
import ai.xopc.mobile.gateway.MemorySearchHit
import ai.xopc.mobile.gateway.MemoryTreeResponse
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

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
  val scope = rememberCoroutineScope()

  var tree by remember(gatewayId) { mutableStateOf(initialTree) }
  var profileDoc by remember(gatewayId) { mutableStateOf(initialProfileDoc) }
  var revisions by remember(gatewayId) { mutableStateOf(initialRevisions) }
  var settings by remember(gatewayId) { mutableStateOf(MemoryPrivacySettings()) }
  var loading by remember(gatewayId) { mutableStateOf(initialProfileDoc == null && repository != null) }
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

  // Search across all notebooks
  var searchOpen by rememberSaveable(gatewayId) { mutableStateOf(false) }
  var searchQuery by rememberSaveable(gatewayId) { mutableStateOf("") }
  var searchHits by remember(gatewayId) { mutableStateOf<List<MemorySearchHit>>(emptyList()) }
  var searching by remember(gatewayId) { mutableStateOf(false) }
  var searchError by remember(gatewayId) { mutableStateOf(false) }

  // Quick correction ("AI 眼中的你")
  var quickInput by rememberSaveable(gatewayId) { mutableStateOf("") }
  var quickBusy by remember { mutableStateOf(false) }
  var toastText by remember { mutableStateOf<String?>(null) }
  var toastRevertId by remember { mutableStateOf<String?>(null) }

  // Dialog states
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

  suspend fun reloadAll(silent: Boolean = false) {
    val repo = repository ?: return
    if (!silent) loading = true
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
      if (!silent) loading = false
    }
  }

  suspend fun reloadOpenedDoc(docId: String, silent: Boolean = false) {
    val repo = repository ?: return
    if (!silent) {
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
      if (!silent) openedDocLoading = false
    }
  }

  LaunchedEffect(gatewayId, repository) {
    if (repository != null && initialProfileDoc == null) reloadAll()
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
    delay(250)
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

  fun showSection(key: String) {
    val idx = sections.indexOf(key)
    if (idx < 0) return
    activeSection = key
    scope.launch { pager.animateScrollToPage(idx) }
  }

  fun collapseSearch() {
    focusManager.clearFocus()
    keyboard?.hide()
    if (searchQuery.isBlank()) searchQuery = ""
    searchOpen = false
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

  XopcFloatingHeaderScaffold(
    modifier = Modifier.fillMaxSize().padding(insets).testTag("about-you-screen"),
    header = {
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
            Modifier.fillMaxWidth(),
            onSelect = ::showSection,
          )
        }) else null,
      ) {
        if (openedDocId != null) {
          val doc = openedDoc
          if (doc != null) {
            TextButton(onClick = { rawEditorDoc = doc }) {
              Text(stringResource(R.string.memory_raw_action), style = MaterialTheme.typography.labelLarge)
            }
          }
        }
      }
    },
  ) { headerTopPadding ->
    val activeDocId = openedDocId
    if (activeDocId != null) {
      MemoryDocDetailContent(
        doc = openedDoc,
        loading = openedDocLoading,
        loadError = openedDocError,
        topPadding = headerTopPadding,
        toastText = toastText,
        canRevertToast = toastRevertId != null,
        onRevertToast = {
          val revId = toastRevertId ?: return@MemoryDocDetailContent
          scope.launch {
            val repo = repository ?: return@launch
            try {
              withContext(Dispatchers.IO) { repo.revertRevision(revId) }
              toastText = context.getString(R.string.memory_reverted_notice)
              toastRevertId = null
              reloadOpenedDoc(activeDocId)
              reloadAll(silent = true)
            } catch (e: CancellationException) {
              throw e
            } catch (_: Exception) {
              toastText = context.getString(R.string.memory_revert_failed)
            }
          }
        },
        onDismissToast = { toastText = null; toastRevertId = null },
        onRetry = { scope.launch { reloadOpenedDoc(activeDocId) } },
        onAddEntry = { sec -> addingTarget = activeDocId to sec },
        onEditEntry = { entry ->
          editingTarget = Triple(activeDocId, openedDoc?.frontmatter?.kind ?: "topic", entry)
        },
        onTogglePin = { entry ->
          scope.launch {
            val repo = repository ?: return@launch
            try {
              val (_, updated) = withContext(Dispatchers.IO) {
                repo.patchDoc(activeDocId, MemoryPatchRequest(action = "toggle_pin", entryKey = entry.entryKey))
              }
              openedDoc = updated
            } catch (e: CancellationException) {
              throw e
            } catch (_: Exception) {
              toastText = context.getString(R.string.memory_action_failed)
            }
          }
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
        onForgetEntry = { entry ->
          scope.launch {
            val repo = repository ?: return@launch
            try {
              val (receipt, updated) = withContext(Dispatchers.IO) {
                repo.patchDoc(activeDocId, MemoryPatchRequest(action = "remove", entryKey = entry.entryKey))
              }
              openedDoc = updated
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
        onDeleteDoc = {
          openedDoc?.let { confirmDeleteDoc = it }
        },
      )
    } else {
      Box(Modifier.fillMaxSize()) {
      if (searchQuery.trim().isNotEmpty()) {
      LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = headerTopPadding + 8.dp, bottom = BOTTOM_SEARCH_CLEARANCE),
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        if (searching) {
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
          itemsIndexed(searchHits, key = { idx, hit -> "${hit.docId}:${hit.entryKey}#$idx" }) { _, hit ->
            Card(
              onClick = {
                closeSearch()
                if (hit.docId == "profile") showSection("about") else openedDocId = hit.docId
              },
              shape = themedCorners(16),
              colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
              modifier = Modifier.fillMaxWidth(),
            ) {
              Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text("${hit.docTitle} · ${hit.sectionTitle}", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                Text(hit.cleanText, style = MaterialTheme.typography.bodyMedium, maxLines = 3, overflow = TextOverflow.Ellipsis)
              }
            }
          }
        }
      }
      } else {
      HorizontalPager(
        pager,
        modifier = Modifier.fillMaxSize().testTag("about-you-pager"),
        key = { sections[it] },
        flingBehavior = PagerDefaults.flingBehavior(pager, snapPositionalThreshold = 0.33f),
      ) { index ->
        when (sections[index]) {
          "about" -> LazyColumn(
            Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = headerTopPadding + 8.dp, bottom = BOTTOM_SEARCH_CLEARANCE),
            verticalArrangement = Arrangement.spacedBy(12.dp),
          ) {
            toastText?.let { bannerText ->
              item {
                ToastBanner(bannerText, toastRevertId != null, onRevert = {
                  val revId = toastRevertId ?: return@ToastBanner
                  scope.launch {
                    val repo = repository ?: return@launch
                    try {
                      withContext(Dispatchers.IO) { repo.revertRevision(revId) }
                      toastText = context.getString(R.string.memory_reverted_notice)
                      toastRevertId = null
                      reloadAll()
                    } catch (e: CancellationException) {
                      throw e
                    } catch (_: Exception) {
                      toastText = context.getString(R.string.memory_revert_failed)
                    }
                  }
                }, onDismiss = { toastText = null; toastRevertId = null })
              }
            }
            val currentProfile = profileDoc
            if (loading && currentProfile == null) {
              item { XopcListSkeleton(rows = 4) }
            } else if (loadError && currentProfile == null) {
              item {
                Column(Modifier.fillMaxWidth().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                  Text(stringResource(R.string.memory_load_failed), color = MaterialTheme.colorScheme.onSurfaceVariant)
                  Button(onClick = { scope.launch { reloadAll() } }) { Text(stringResource(R.string.memory_retry)) }
                }
              }
            } else if (currentProfile != null) {
              // Hero Card: "AI 眼中的你" + One-Line Correction Box
              item {
                Card(
                  shape = themedCorners(18),
                  colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
                  modifier = Modifier.fillMaxWidth().testTag("ai-portrait-card"),
                ) {
                  Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(stringResource(R.string.memory_portrait_title), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.SemiBold)
                    Text(
                      currentProfile.narrativeSummary ?: stringResource(R.string.memory_portrait_empty),
                      style = MaterialTheme.typography.bodyLarge,
                    )
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                      OutlinedTextField(
                        value = quickInput,
                        onValueChange = { quickInput = it.take(400) },
                        placeholder = {
                          Text(
                            stringResource(R.string.memory_quick_correct_placeholder),
                            style = MaterialTheme.typography.bodySmall,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                          )
                        },
                        singleLine = true,
                        modifier = Modifier.weight(1f),
                      )
                      Button(
                        enabled = !quickBusy && quickInput.isNotBlank() && repository != null,
                        onClick = {
                          val text = quickInput.trim()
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
                      ) {
                        if (quickBusy) CircularProgressIndicator(
                          Modifier.size(16.dp),
                          strokeWidth = 2.dp,
                          color = MaterialTheme.colorScheme.onPrimary,
                        )
                        else Text(stringResource(R.string.memory_quick_correct_submit))
                      }
                    }
                  }
                }
              }

              // Core Profile Sections
              val visibleSections = currentProfile.sections.filter {
                it.title != "AI 眼中的你" && !it.title.equals("about you", ignoreCase = true)
              }
              itemsIndexed(visibleSections, key = { idx, sec -> "${sec.title}#$idx" }) { _, sec ->
                MemorySectionCard(
                  sectionTitle = sec.title,
                  entries = sec.entries,
                  onAdd = if (sec.title == "历史变更") null else { { addingTarget = "profile" to sec.title } },
                  onEdit = { editingTarget = Triple("profile", "profile", it) },
                  onTogglePin = { entry ->
                    scope.launch {
                      val repo = repository ?: return@launch
                      try {
                        val (_, updated) = withContext(Dispatchers.IO) {
                          repo.patchDoc("profile", MemoryPatchRequest(action = "toggle_pin", entryKey = entry.entryKey))
                        }
                        profileDoc = updated
                      } catch (e: CancellationException) {
                        throw e
                      } catch (_: Exception) {
                        toastText = context.getString(R.string.memory_action_failed)
                      }
                    }
                  },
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
                  onForget = { entry ->
                    scope.launch {
                      val repo = repository ?: return@launch
                      try {
                        val (receipt, updated) = withContext(Dispatchers.IO) {
                          repo.patchDoc("profile", MemoryPatchRequest(action = "remove", entryKey = entry.entryKey))
                        }
                        profileDoc = updated
                        toastText = context.getString(R.string.memory_forgotten_notice)
                        toastRevertId = receipt.revisionId
                        reloadAll()
                      } catch (e: CancellationException) {
                        throw e
                      } catch (_: Exception) {
                        toastText = context.getString(R.string.memory_forget_failed)
                      }
                    }
                  },
                )
              }

              // Memory Notebooks ("我的记忆本")
              tree?.let { t ->
                item {
                  MemoryNotebooksCard(
                    tree = t,
                    onOpenDoc = { openedDocId = it },
                    onCreateProject = { createDocKind = "project" },
                    onCreateTopic = { createDocKind = "topic" },
                  )
                }
              }

              item {
                OutlinedButton(
                  onClick = { rawEditorDoc = profileDoc },
                  modifier = Modifier.fillMaxWidth(),
                ) {
                  Text(stringResource(R.string.memory_view_raw))
                }
              }
            }
          }

          "timeline" -> LazyColumn(
            Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = headerTopPadding + 8.dp, bottom = BOTTOM_SEARCH_CLEARANCE),
            verticalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            toastText?.let { bannerText ->
              item {
                ToastBanner(bannerText, toastRevertId != null, onRevert = {
                  val revId = toastRevertId ?: return@ToastBanner
                  scope.launch {
                    val repo = repository ?: return@launch
                    try {
                      withContext(Dispatchers.IO) { repo.revertRevision(revId) }
                      toastText = context.getString(R.string.memory_reverted_notice)
                      toastRevertId = null
                      reloadAll()
                    } catch (e: CancellationException) {
                      throw e
                    } catch (_: Exception) {
                      toastText = context.getString(R.string.memory_revert_failed)
                    }
                  }
                }, onDismiss = { toastText = null; toastRevertId = null })
              }
            }
            tree?.lastDreamingSummary?.let { summary ->
              item {
                Card(shape = themedCorners(14), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow), modifier = Modifier.fillMaxWidth()) {
                  Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(stringResource(R.string.memory_last_dreaming), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                    Text(summary, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                  }
                }
              }
            }
            if (loading && !revisionsLoaded) {
              item { XopcListSkeleton(rows = 3) }
            } else if ((loadError || revisionsError) && revisions.isEmpty()) {
              item {
                Column(Modifier.fillMaxWidth().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                  Text(stringResource(R.string.memory_timeline_load_failed), color = MaterialTheme.colorScheme.onSurfaceVariant)
                  Button(onClick = { scope.launch { reloadAll() } }) { Text(stringResource(R.string.memory_retry)) }
                }
              }
            } else if (revisions.isEmpty()) {
              item { Text(stringResource(R.string.memory_timeline_empty), color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp)) }
            } else {
              itemsIndexed(revisions, key = { idx, rev -> "${rev.revisionId}#$idx" }) { _, rev ->
                val expanded = rev.revisionId in expandedRevIds
                Card(
                  onClick = { expandedRevIds = if (expanded) expandedRevIds - rev.revisionId else expandedRevIds + rev.revisionId },
                  shape = themedCorners(16),
                  colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
                  modifier = Modifier.fillMaxWidth(),
                ) {
                  Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(rev.summary, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                    Text("${rev.docTitle} · ${androidActorName(context, rev.actor)}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (expanded) {
                      AndroidDiffLines(rev.diffUnified)
                      if (rev.revertedAt == null && rev.action != "revert" && repository != null) {
                        OutlinedButton(onClick = {
                          scope.launch {
                            try {
                              withContext(Dispatchers.IO) { repository.revertRevision(rev.revisionId) }
                              toastText = context.getString(R.string.memory_reverted_notice)
                              reloadAll(silent = true)
                            } catch (e: CancellationException) {
                              throw e
                            } catch (_: Exception) {
                              toastText = context.getString(R.string.memory_revert_failed)
                            }
                          }
                        }) { Text(stringResource(R.string.memory_revert_change)) }
                      }
                    }
                  }
                }
              }
            }
          }

          else -> LazyColumn(
            Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = headerTopPadding + 8.dp, bottom = BOTTOM_SEARCH_CLEARANCE),
            verticalArrangement = Arrangement.spacedBy(12.dp),
          ) {
            toastText?.let { bannerText ->
              item {
                ToastBanner(bannerText, toastRevertId != null, onRevert = {
                  val revId = toastRevertId ?: return@ToastBanner
                  scope.launch {
                    val repo = repository ?: return@launch
                    try {
                      withContext(Dispatchers.IO) { repo.revertRevision(revId) }
                      toastText = context.getString(R.string.memory_reverted_notice)
                      toastRevertId = null
                      reloadAll()
                    } catch (e: CancellationException) {
                      throw e
                    } catch (_: Exception) {
                      toastText = context.getString(R.string.memory_revert_failed)
                    }
                  }
                }, onDismiss = { toastText = null; toastRevertId = null })
              }
            }
            if (loading && !settingsLoaded) {
              item { XopcListSkeleton(rows = 3) }
            } else if ((loadError || settingsError) && !settingsLoaded) {
              item {
                Column(Modifier.fillMaxWidth().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                  Text(stringResource(R.string.memory_settings_load_failed), color = MaterialTheme.colorScheme.onSurfaceVariant)
                  Button(onClick = { scope.launch { reloadAll() } }) { Text(stringResource(R.string.memory_retry)) }
                }
              }
            } else {
              item {
                Card(shape = themedCorners(16), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow), modifier = Modifier.fillMaxWidth()) {
                  Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                      Column(Modifier.weight(1f)) {
                        Text(stringResource(R.string.memory_settings_enable_title), style = MaterialTheme.typography.bodyLarge)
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
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                      Column(Modifier.weight(1f)) {
                        Text(stringResource(R.string.memory_settings_refs_title), style = MaterialTheme.typography.bodyLarge)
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
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
                    Text(stringResource(R.string.memory_settings_sensitive_title), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                      listOf(
                        "confirm" to stringResource(R.string.memory_settings_sensitive_confirm),
                        "deny" to stringResource(R.string.memory_settings_sensitive_deny),
                        "allow" to stringResource(R.string.memory_settings_sensitive_allow),
                      ).forEach { (key, label) ->
                        FilterChip(
                          selected = settings.sensitiveWritePolicy == key,
                          onClick = {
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
                          label = { Text(label) },
                        )
                      }
                    }
                  }
                }
              }
              item {
                Button(
                  enabled = !consolidating && repository != null,
                  onClick = {
                    scope.launch {
                      val repo = repository ?: return@launch
                      consolidating = true
                      try {
                        val res = withContext(Dispatchers.IO) { repo.consolidate() }
                        toastText = res.summary
                        toastRevertId = null
                        reloadAll(silent = true)
                      } catch (e: CancellationException) {
                        throw e
                      } catch (_: Exception) {
                        toastText = context.getString(R.string.memory_consolidate_failed)
                      } finally { consolidating = false }
                    }
                  },
                  modifier = Modifier.fillMaxWidth(),
                ) {
                  if (consolidating) CircularProgressIndicator(
                    Modifier.size(16.dp),
                    strokeWidth = 2.dp,
                    color = MaterialTheme.colorScheme.onPrimary,
                  )
                  else Text(stringResource(R.string.memory_consolidate_button))
                }
              }
              tree?.let { t ->
                item {
                  Card(shape = themedCorners(16), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow), modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                      Text(stringResource(R.string.memory_local_storage_title), style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                      if (t.memoryDir.isNotBlank()) {
                        Text(t.memoryDir, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                      }
                      Text(stringResource(R.string.memory_local_storage_stats, t.totalEntries, t.recentRevisionCount), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                  }
                }
              }
            }
          }
        }
      }
      }
      PageBottomSearchBar(
        label = stringResource(R.string.memory_search_placeholder),
        expanded = searchOpen,
        query = searchQuery,
        onOpen = { searchOpen = true },
        onChange = { searchQuery = it.take(100) },
        onCollapse = ::collapseSearch,
        onClose = ::closeSearch,
        maxLength = 100,
        openTag = "about-you-search-toggle",
        inputTag = "about-you-search",
        clearTag = "about-you-search-clear",
        closeTag = "about-you-search-toggle-close",
        modifier = Modifier.align(Alignment.BottomCenter),
      )
      }
    }
  }

  // Create New Project/Topic Dialog
  createDocKind?.let { kind ->
    var title by remember { mutableStateOf("") }
    var summary by remember { mutableStateOf("") }
    AlertDialog(
      onDismissRequest = { createDocKind = null },
      title = { Text(stringResource(if (kind == "project") R.string.memory_create_project_title else R.string.memory_create_topic_title)) },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
          OutlinedTextField(title, { title = it.take(80) }, label = { Text(stringResource(if (kind == "project") R.string.memory_project_name_label else R.string.memory_topic_name_label)) }, singleLine = true)
          OutlinedTextField(summary, { summary = it.take(200) }, label = { Text(stringResource(R.string.memory_summary_optional)) })
        }
      },
      confirmButton = {
        TextButton(enabled = title.isNotBlank() && repository != null, onClick = {
          val t = title.trim()
          val s = summary.trim().takeIf { it.isNotEmpty() }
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
        }) { Text(stringResource(R.string.memory_create)) }
      },
      dismissButton = { TextButton(onClick = { createDocKind = null }) { Text(stringResource(R.string.memory_cancel)) } },
    )
  }

  // Add Entry Dialog
  addingTarget?.let { (docId, sectionTitle) ->
    var text by remember { mutableStateOf("") }
    var pinned by remember { mutableStateOf(false) }
    var isHardRule by remember { mutableStateOf(false) }
    AlertDialog(
      onDismissRequest = { addingTarget = null },
      title = { Text(stringResource(R.string.memory_add_to_section, sectionTitle)) },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          OutlinedTextField(text, { text = it.take(600) }, label = { Text(stringResource(R.string.memory_content_label)) }, minLines = 2)
          Row(verticalAlignment = Alignment.CenterVertically) {
            Checkbox(pinned, { pinned = it })
            Text(stringResource(R.string.memory_pin_option), style = MaterialTheme.typography.bodySmall)
          }
          if (docId == "profile") {
            Row(verticalAlignment = Alignment.CenterVertically) {
              Checkbox(isHardRule, { isHardRule = it })
              Text(stringResource(R.string.memory_hard_rule_option), style = MaterialTheme.typography.bodySmall)
            }
          }
        }
      },
      confirmButton = {
        TextButton(enabled = text.isNotBlank() && repository != null, onClick = {
          val content = text.trim()
          val isTodo = sectionTitle.contains("待办") || sectionTitle.contains("承诺")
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
                    checked = if (isTodo) false else null,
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
        }) { Text(stringResource(R.string.memory_save)) }
      },
      dismissButton = { TextButton(onClick = { addingTarget = null }) { Text(stringResource(R.string.memory_cancel)) } },
    )
  }

  // Edit Entry Dialog
  editingTarget?.let { (docId, docKind, entry) ->
    var text by remember(entry.entryKey) { mutableStateOf(entry.cleanText) }
    var pinned by remember(entry.entryKey) { mutableStateOf(entry.pinned) }
    var isHardRule by remember(entry.entryKey) { mutableStateOf(entry.isHardRule) }
    AlertDialog(
      onDismissRequest = { editingTarget = null },
      title = { Text(stringResource(R.string.memory_edit_title)) },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          OutlinedTextField(text, { text = it.take(600) }, minLines = 3)
          Row(verticalAlignment = Alignment.CenterVertically) {
            Checkbox(pinned, { pinned = it })
            Text(stringResource(R.string.memory_pin_option), style = MaterialTheme.typography.bodySmall)
          }
          if (docKind == "profile") {
            Row(verticalAlignment = Alignment.CenterVertically) {
              Checkbox(isHardRule, { isHardRule = it })
              Text(stringResource(R.string.memory_hard_rule_option), style = MaterialTheme.typography.bodySmall)
            }
          }
        }
      },
      confirmButton = {
        TextButton(enabled = text.isNotBlank() && repository != null, onClick = {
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
        }) { Text(stringResource(R.string.memory_save)) }
      },
      dismissButton = { TextButton(onClick = { editingTarget = null }) { Text(stringResource(R.string.memory_cancel)) } },
    )
  }

  // Confirm Delete Notebook Dialog
  confirmDeleteDoc?.let { targetDoc ->
    AlertDialog(
      onDismissRequest = { confirmDeleteDoc = null },
      title = { Text(stringResource(R.string.memory_delete_doc_title, targetDoc.frontmatter.title)) },
      text = { Text(stringResource(R.string.memory_delete_doc_message)) },
      confirmButton = {
        TextButton(enabled = repository != null, onClick = {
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
        }) { Text(stringResource(R.string.memory_delete), color = MaterialTheme.colorScheme.error) }
      },
      dismissButton = { TextButton(onClick = { confirmDeleteDoc = null }) { Text(stringResource(R.string.memory_cancel)) } },
    )
  }

  // Raw Markdown Editor Dialog
  rawEditorDoc?.let { doc ->
    var draft by remember(doc.docId) { mutableStateOf(doc.rawMarkdown) }
    AlertDialog(
      onDismissRequest = { rawEditorDoc = null },
      title = { Text(doc.relPath, style = MaterialTheme.typography.titleMedium) },
      text = {
        OutlinedTextField(
          value = draft,
          onValueChange = { draft = it },
          textStyle = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace),
          minLines = 10,
          maxLines = 16,
          modifier = Modifier.fillMaxWidth().imePadding(),
        )
      },
      confirmButton = {
        TextButton(enabled = repository != null, onClick = {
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
        }) { Text(stringResource(R.string.memory_save)) }
      },
      dismissButton = { TextButton(onClick = { rawEditorDoc = null }) { Text(stringResource(R.string.memory_cancel)) } },
    )
  }
}

@Composable
private fun ToastBanner(text: String, canRevert: Boolean, onRevert: () -> Unit, onDismiss: () -> Unit) {
  Card(shape = themedCorners(12), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer), modifier = Modifier.fillMaxWidth()) {
    Row(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
      Text(text, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
      if (canRevert) TextButton(onClick = onRevert) { Text(stringResource(R.string.memory_undo)) }
      TextButton(onClick = onDismiss) { Text(stringResource(R.string.memory_dismiss)) }
    }
  }
}

@Composable
private fun MemorySectionCard(
  sectionTitle: String,
  entries: List<MemoryParsedEntry>,
  onAdd: (() -> Unit)?,
  onEdit: (MemoryParsedEntry) -> Unit,
  onTogglePin: (MemoryParsedEntry) -> Unit,
  onToggleCheck: ((MemoryParsedEntry) -> Unit)?,
  onForget: (MemoryParsedEntry) -> Unit,
) {
  val context = LocalContext.current
  Card(shape = themedCorners(16), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow), modifier = Modifier.fillMaxWidth()) {
    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(sectionTitle, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
        if (onAdd != null) TextButton(onClick = onAdd) { Text(stringResource(R.string.memory_section_add)) }
      }
      if (entries.isEmpty()) {
        Text(stringResource(R.string.memory_section_empty), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
      } else {
        entries.forEachIndexed { idx, entry ->
          if (idx > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.35f))
          Row(Modifier.fillMaxWidth().clip(themedCorners(10)).clickable { onEdit(entry) }.padding(vertical = 4.dp), verticalAlignment = Alignment.Top) {
            if (entry.checked != null && onToggleCheck != null) {
              Checkbox(checked = entry.checked, onCheckedChange = { onToggleCheck(entry) })
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
              Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (entry.pinned) Text(stringResource(R.string.memory_tag_pinned), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                if (entry.isHardRule) Text(stringResource(R.string.memory_tag_hard_rule), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.tertiary)
              }
              Text(
                entry.cleanText,
                style = MaterialTheme.typography.bodyMedium,
                textDecoration = if (entry.checked == true) TextDecoration.LineThrough else TextDecoration.None,
              )
              Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                  listOfNotNull(androidOriginName(context, entry.origin), entry.entryDate).joinToString(" · "),
                  style = MaterialTheme.typography.labelSmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  modifier = Modifier.weight(1f),
                )
                TextButton(onClick = { onTogglePin(entry) }) {
                  Text(stringResource(if (entry.pinned) R.string.memory_unpin else R.string.memory_pin), style = MaterialTheme.typography.labelSmall)
                }
                TextButton(onClick = { onForget(entry) }) {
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

@Composable
private fun MemoryNotebooksCard(
  tree: MemoryTreeResponse,
  onOpenDoc: (String) -> Unit,
  onCreateProject: () -> Unit,
  onCreateTopic: () -> Unit,
) {
  val projectBadge = stringResource(R.string.memory_badge_project)
  val topicBadge = stringResource(R.string.memory_badge_topic)
  val agentBadge = stringResource(R.string.memory_badge_agent)
  val journalBadge = stringResource(R.string.memory_badge_journal)
  val docs: List<Pair<MemoryDocMeta, String>> = tree.projects.map { it to projectBadge } +
    tree.topics.map { it to topicBadge } +
    tree.agents.map { it to agentBadge } +
    tree.journals.take(3).map { it to journalBadge }
  Card(shape = themedCorners(16), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow), modifier = Modifier.fillMaxWidth()) {
    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.memory_notebooks_title), style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
        TextButton(onClick = onCreateProject) { Text(stringResource(R.string.memory_add_project)) }
        TextButton(onClick = onCreateTopic) { Text(stringResource(R.string.memory_add_topic)) }
      }
      if (docs.isEmpty()) {
        Text(stringResource(R.string.memory_notebooks_empty), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
      } else {
        docs.forEachIndexed { idx, (doc, badge) ->
          if (idx > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.35f))
          Row(Modifier.fillMaxWidth().clip(themedCorners(10)).clickable { onOpenDoc(doc.docId) }.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
              Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(doc.title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                Text(badge, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
              }
              if (doc.summary.isNotBlank()) {
                Text(doc.summary, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
              }
            }
            Text(stringResource(R.string.memory_entry_count, doc.entryCount), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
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
  loadError: Boolean,
  topPadding: androidx.compose.ui.unit.Dp,
  toastText: String?,
  canRevertToast: Boolean,
  onRevertToast: () -> Unit,
  onDismissToast: () -> Unit,
  onRetry: () -> Unit,
  onAddEntry: (String) -> Unit,
  onEditEntry: (MemoryParsedEntry) -> Unit,
  onTogglePin: (MemoryParsedEntry) -> Unit,
  onToggleCheck: (MemoryParsedEntry) -> Unit,
  onForgetEntry: (MemoryParsedEntry) -> Unit,
  onDeleteDoc: () -> Unit,
) {
  LazyColumn(
    Modifier.fillMaxSize(),
    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = topPadding + 8.dp, bottom = 32.dp),
    verticalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    toastText?.let { bannerText ->
      item {
        ToastBanner(bannerText, canRevertToast, onRevert = onRevertToast, onDismiss = onDismissToast)
      }
    }
    if (loading && doc == null) {
      item { XopcListSkeleton(rows = 4) }
    } else if (loadError && doc == null) {
      item {
        Column(Modifier.fillMaxWidth().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Text(stringResource(R.string.memory_doc_load_failed), color = MaterialTheme.colorScheme.onSurfaceVariant)
          Button(onClick = onRetry) { Text(stringResource(R.string.memory_retry)) }
        }
      }
    } else if (doc != null) {
      if (doc.frontmatter.summary.isNotBlank()) {
        item { Text(doc.frontmatter.summary, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
      }
      itemsIndexed(doc.sections, key = { idx, sec -> "${sec.title}#$idx" }) { _, sec ->
        MemorySectionCard(
          sectionTitle = sec.title,
          entries = sec.entries,
          onAdd = if (sec.title == "历史变更") null else { { onAddEntry(sec.title) } },
          onEdit = onEditEntry,
          onTogglePin = onTogglePin,
          onToggleCheck = onToggleCheck,
          onForget = onForgetEntry,
        )
      }
      if (doc.frontmatter.kind != "profile") {
        item {
          Spacer(Modifier.height(4.dp))
          OutlinedButton(onClick = onDeleteDoc, modifier = Modifier.fillMaxWidth()) {
            Text(stringResource(R.string.memory_delete_doc), color = MaterialTheme.colorScheme.error)
          }
        }
      }
    }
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
          modifier = Modifier.fillMaxWidth().background(bg, RoundedCornerShape(6.dp)).padding(horizontal = 8.dp, vertical = 4.dp),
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
