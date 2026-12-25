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
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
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
) {
  val sections = listOf("about", "timeline", "settings")
  var activeSection by rememberSaveable(gatewayId) { mutableStateOf("about") }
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

  // Sub-notebook drill-down
  var openedDocId by rememberSaveable(gatewayId) { mutableStateOf<String?>(null) }
  var openedDoc by remember(gatewayId, openedDocId) { mutableStateOf<MemoryParsedDoc?>(null) }
  var openedDocLoading by remember(gatewayId, openedDocId) { mutableStateOf(false) }

  // Search across all notebooks
  var searchOpen by rememberSaveable(gatewayId) { mutableStateOf(false) }
  var searchQuery by rememberSaveable(gatewayId) { mutableStateOf("") }
  var searchHits by remember(gatewayId) { mutableStateOf<List<MemorySearchHit>>(emptyList()) }
  var searching by remember(gatewayId) { mutableStateOf(false) }

  // Quick correction ("AI 眼中的你")
  var quickInput by rememberSaveable(gatewayId) { mutableStateOf("") }
  var quickBusy by remember { mutableStateOf(false) }
  var toastText by remember { mutableStateOf<String?>(null) }
  var toastRevertId by remember { mutableStateOf<String?>(null) }

  // Dialog states
  var createDocKind by remember { mutableStateOf<String?>(null) }
  var addingTarget by remember { mutableStateOf<Pair<String, String>?>(null) } // docId to sectionTitle
  var editingTarget by remember { mutableStateOf<Pair<String, MemoryParsedEntry>?>(null) }
  var rawEditorDoc by remember { mutableStateOf<MemoryParsedDoc?>(null) }
  var consolidating by remember { mutableStateOf(false) }
  var expandedRevIds by remember { mutableStateOf<Set<String>>(emptySet()) }

  val focusManager = LocalFocusManager.current
  val keyboard = LocalSoftwareKeyboardController.current

  suspend fun reloadAll() {
    val repo = repository ?: return
    loading = true
    try {
      val (t, p, r, s) = withContext(Dispatchers.IO) {
        Quadruple(repo.fetchTree(), repo.fetchDoc("profile"), repo.fetchRevisions(40), repo.fetchSettings())
      }
      tree = t
      profileDoc = p
      revisions = r
      settings = s
      loadError = false
    } catch (_: Exception) {
      loadError = true
    } finally {
      loading = false
    }
  }

  suspend fun reloadOpenedDoc(docId: String) {
    val repo = repository ?: return
    openedDocLoading = true
    try {
      openedDoc = withContext(Dispatchers.IO) { repo.fetchDoc(docId) }
    } catch (_: Exception) {
    } finally {
      openedDocLoading = false
    }
  }

  LaunchedEffect(gatewayId, repository) {
    if (repository != null && initialProfileDoc == null) reloadAll()
  }

  LaunchedEffect(openedDocId) {
    val id = openedDocId
    if (id != null && repository != null) reloadOpenedDoc(id)
  }

  LaunchedEffect(searchQuery) {
    val trimmed = searchQuery.trim()
    if (trimmed.isEmpty() || repository == null) {
      searchHits = emptyList()
      return@LaunchedEffect
    }
    delay(250)
    searching = true
    try {
      searchHits = withContext(Dispatchers.IO) { repository.search(trimmed) }
    } catch (_: Exception) {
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

  fun closeSearch() {
    focusManager.clearFocus()
    keyboard?.hide()
    searchOpen = false
    searchQuery = ""
  }

  BackHandler(openedDocId != null || searchOpen) {
    if (openedDocId != null) openedDocId = null else closeSearch()
  }

  XopcFloatingHeaderScaffold(
    modifier = Modifier.fillMaxSize().padding(insets).testTag("about-you-screen"),
    header = {
      Column(Modifier.fillMaxWidth()) {
        XopcPageHeader(
          backTag = "about-you-back",
          onBack = {
            when {
              openedDocId != null -> openedDocId = null
              searchOpen -> closeSearch()
              else -> onBack()
            }
          },
          title = if (openedDocId != null) (openedDoc?.frontmatter?.title ?: "记忆本") else null,
          titleContent = if (openedDocId == null) ({
            PageTitleMenu(
              listOf(
                SegmentOption("about", "关于你", "about-you-tab-overview"),
                SegmentOption("timeline", "动态", "about-you-tab-timeline"),
                SegmentOption("settings", "设置", "about-you-tab-settings"),
              ),
              activeSection,
              "about-you-menu",
              Modifier.fillMaxWidth(),
              onSelect = ::showSection,
            )
          }) else null,
        ) {
          if (openedDocId == null) {
            PageSearchButton(searchOpen, R.string.about_you_search, "about-you-search-toggle") {
              if (searchOpen) closeSearch() else searchOpen = true
            }
          } else {
            val doc = openedDoc
            if (doc != null) {
              TextButton(onClick = { rawEditorDoc = doc }) {
                Text("原文", style = MaterialTheme.typography.labelLarge)
              }
            }
          }
        }
        if (openedDocId == null && searchOpen) {
          XopcPageSearchField(
            query = searchQuery,
            onQueryChange = { searchQuery = it.take(100) },
            placeholder = "搜索全部记忆本…",
            tag = "about-you-search",
            maxLength = 100,
            modifier = Modifier.padding(start = 20.dp, end = 20.dp, bottom = 8.dp),
          )
        }
      }
    },
  ) { headerTopPadding ->
    val activeDocId = openedDocId
    if (activeDocId != null) {
      MemoryDocDetailContent(
        doc = openedDoc,
        loading = openedDocLoading,
        topPadding = headerTopPadding,
        onAddEntry = { sec -> addingTarget = activeDocId to sec },
        onEditEntry = { entry -> editingTarget = activeDocId to entry },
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
              toastText = "操作失败，请重试"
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
              toastText = "操作失败，请重试"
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
              toastText = "已遗忘该条记忆"
              toastRevertId = receipt.revisionId
              reloadAll()
            } catch (e: CancellationException) {
              throw e
            } catch (_: Exception) {
              toastText = "遗忘失败，请重试"
            }
          }
        },
        onDeleteDoc = {
          scope.launch {
            val repo = repository ?: return@launch
            try {
              withContext(Dispatchers.IO) { repo.deleteDoc(activeDocId) }
              openedDocId = null
              reloadAll()
            } catch (e: CancellationException) {
              throw e
            } catch (_: Exception) {
              toastText = "删除失败，请重试"
            }
          }
        },
      )
    } else if (searchOpen && searchQuery.trim().isNotEmpty()) {
      LazyColumn(
        Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = headerTopPadding + 8.dp, bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        if (searching) {
          item { XopcListSkeleton(rows = 3) }
        } else if (searchHits.isEmpty()) {
          item { Text("未找到相关记忆", color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp)) }
        } else {
          itemsIndexed(searchHits, key = { idx, hit -> "${hit.docId}:${hit.entryKey}#$idx" }) { _, hit ->
            Card(
              onClick = {
                closeSearch()
                if (hit.docId == "profile") showSection("about") else openedDocId = hit.docId
              },
              shape = themedCorners(16),
              colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow),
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
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = headerTopPadding + 8.dp, bottom = 32.dp),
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
                      toastText = "已还原到先前版本"
                      toastRevertId = null
                      reloadAll()
                    } catch (e: CancellationException) {
                      throw e
                    } catch (_: Exception) {
                      toastText = "还原失败，请重试"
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
                  Text("暂时无法读取记忆", color = MaterialTheme.colorScheme.onSurfaceVariant)
                  Button(onClick = { scope.launch { reloadAll() } }) { Text("重试") }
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
                    Text("✦ AI 眼中的你", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary, fontWeight = FontWeight.SemiBold)
                    Text(
                      currentProfile.narrativeSummary ?: "还没有足够的了解，可以在下方直接说一句介绍自己或修正偏好。",
                      style = MaterialTheme.typography.bodyLarge,
                    )
                    HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                      OutlinedTextField(
                        value = quickInput,
                        onValueChange = { quickInput = it.take(400) },
                        placeholder = {
                          Text(
                            "一句话修正，如“叫我 Alex，先给结论”",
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
                              toastText = "已更新画像（${res.receipts.size} 项变更）"
                              toastRevertId = res.receipts.firstOrNull()?.revisionId
                              reloadAll()
                            } catch (_: Exception) {
                              toastText = "修正失败，请重试"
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
                        else Text("修正")
                      }
                    }
                  }
                }
              }

              // Core Profile Sections
              val visibleSections = currentProfile.sections.filter { it.title != "AI 眼中的你" }
              itemsIndexed(visibleSections, key = { idx, sec -> "${sec.title}#$idx" }) { _, sec ->
                MemorySectionCard(
                  sectionTitle = sec.title,
                  entries = sec.entries,
                  onAdd = { addingTarget = "profile" to sec.title },
                  onEdit = { editingTarget = "profile" to it },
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
                        toastText = "操作失败，请重试"
                      }
                    }
                  },
                  onToggleCheck = null,
                  onForget = { entry ->
                    scope.launch {
                      val repo = repository ?: return@launch
                      try {
                        val (receipt, updated) = withContext(Dispatchers.IO) {
                          repo.patchDoc("profile", MemoryPatchRequest(action = "remove", entryKey = entry.entryKey))
                        }
                        profileDoc = updated
                        toastText = "已遗忘该条记忆"
                        toastRevertId = receipt.revisionId
                        reloadAll()
                      } catch (e: CancellationException) {
                        throw e
                      } catch (_: Exception) {
                        toastText = "遗忘失败，请重试"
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
                  Text("查看 / 编辑纯文本")
                }
              }
            }
          }

          "timeline" -> LazyColumn(
            Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = headerTopPadding + 8.dp, bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            tree?.lastDreamingSummary?.let { summary ->
              item {
                Card(shape = themedCorners(14), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow), modifier = Modifier.fillMaxWidth()) {
                  Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text("最近整理", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
                    Text(summary, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                  }
                }
              }
            }
            if (revisions.isEmpty()) {
              item { Text("暂无记忆变更动态", color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(16.dp)) }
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
                    Text("${rev.docTitle} · ${androidActorName(rev.actor)}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    if (expanded) {
                      AndroidDiffLines(rev.diffUnified)
                      if (rev.revertedAt == null && rev.action != "revert" && repository != null) {
                        OutlinedButton(onClick = {
                          scope.launch {
                            try {
                              withContext(Dispatchers.IO) { repository.revertRevision(rev.revisionId) }
                              toastText = "已还原该条更改"
                              reloadAll()
                            } catch (e: CancellationException) {
                              throw e
                            } catch (_: Exception) {
                              toastText = "还原失败，请重试"
                            }
                          }
                        }) { Text("还原此更改") }
                      }
                    }
                  }
                }
              }
            }
          }

          else -> LazyColumn(
            Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = headerTopPadding + 8.dp, bottom = 32.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
          ) {
            item {
              Card(shape = themedCorners(16), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow), modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                  Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                      Text("启用长期记忆", style = MaterialTheme.typography.bodyLarge)
                      Text("允许助手记住你的偏好与常用背景", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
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
                          toastText = "保存设置失败，请重试"
                        }
                      }
                    })
                  }
                  HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
                  Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                      Text("回答底部显示参考记忆", style = MaterialTheme.typography.bodyLarge)
                      Text("点击可查看来源、标记不相关或遗忘", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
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
                          toastText = "保存设置失败，请重试"
                        }
                      }
                    })
                  }
                  HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.4f))
                  Text("个人敏感信息策略", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                  Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf("confirm" to "先询问", "deny" to "不保存", "allow" to "允许").forEach { (key, label) ->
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
                              toastText = "保存设置失败，请重试"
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
                      reloadAll()
                    } catch (e: CancellationException) {
                      throw e
                    } catch (_: Exception) {
                      toastText = "整理记忆失败，请重试"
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
                else Text("✦ 立即整理记忆")
              }
            }
          }
        }
      }
    }
  }

  // Create New Project/Topic Dialog
  createDocKind?.let { kind ->
    var title by remember { mutableStateOf("") }
    var summary by remember { mutableStateOf("") }
    AlertDialog(
      onDismissRequest = { createDocKind = null },
      title = { Text(if (kind == "project") "新建项目记忆" else "新建主题笔记") },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
          OutlinedTextField(title, { title = it.take(80) }, label = { Text(if (kind == "project") "项目名称" else "主题名称") }, singleLine = true)
          OutlinedTextField(summary, { summary = it.take(200) }, label = { Text("一句话摘要（可选）") })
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
              reloadAll()
              openedDocId = created.docId
            } catch (e: CancellationException) {
              throw e
            } catch (_: Exception) {
              toastText = "创建失败，请重试"
            }
          }
        }) { Text("创建") }
      },
      dismissButton = { TextButton(onClick = { createDocKind = null }) { Text("取消") } },
    )
  }

  // Add Entry Dialog
  addingTarget?.let { (docId, sectionTitle) ->
    var text by remember { mutableStateOf("") }
    var pinned by remember { mutableStateOf(false) }
    AlertDialog(
      onDismissRequest = { addingTarget = null },
      title = { Text("添加到「$sectionTitle」") },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          OutlinedTextField(text, { text = it.take(600) }, label = { Text("记忆内容") }, minLines = 2)
          Row(verticalAlignment = Alignment.CenterVertically) {
            Checkbox(pinned, { pinned = it })
            Text("置顶（长期记住）", style = MaterialTheme.typography.bodySmall)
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
                repo.patchDoc(docId, MemoryPatchRequest(action = "add", section = sectionTitle, content = content, pinned = pinned, checked = if (isTodo) false else null))
              }
              if (docId == "profile") profileDoc = updated else openedDoc = updated
              reloadAll()
            } catch (e: CancellationException) {
              throw e
            } catch (_: Exception) {
              toastText = "保存失败，请重试"
            }
          }
        }) { Text("保存") }
      },
      dismissButton = { TextButton(onClick = { addingTarget = null }) { Text("取消") } },
    )
  }

  // Edit Entry Dialog
  editingTarget?.let { (docId, entry) ->
    var text by remember { mutableStateOf(entry.cleanText) }
    AlertDialog(
      onDismissRequest = { editingTarget = null },
      title = { Text("编辑记忆") },
      text = { OutlinedTextField(text, { text = it.take(600) }, minLines = 3) },
      confirmButton = {
        TextButton(enabled = text.isNotBlank() && repository != null, onClick = {
          val content = text.trim()
          editingTarget = null
          scope.launch {
            val repo = repository ?: return@launch
            try {
              val (_, updated) = withContext(Dispatchers.IO) {
                repo.patchDoc(docId, MemoryPatchRequest(action = "replace", content = content, entryKey = entry.entryKey, recordHistory = true))
              }
              if (docId == "profile") profileDoc = updated else openedDoc = updated
              reloadAll()
            } catch (e: CancellationException) {
              throw e
            } catch (_: Exception) {
              toastText = "保存失败，请重试"
            }
          }
        }) { Text("保存") }
      },
      dismissButton = { TextButton(onClick = { editingTarget = null }) { Text("取消") } },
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
              reloadAll()
            } catch (e: CancellationException) {
              throw e
            } catch (_: Exception) {
              toastText = "保存失败，请重试"
            }
          }
        }) { Text("保存") }
      },
      dismissButton = { TextButton(onClick = { rawEditorDoc = null }) { Text("取消") } },
    )
  }
}

private data class Quadruple<A, B, C, D>(val a: A, val b: B, val c: C, val d: D)

@Composable
private fun ToastBanner(text: String, canRevert: Boolean, onRevert: () -> Unit, onDismiss: () -> Unit) {
  Card(shape = themedCorners(12), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.secondaryContainer), modifier = Modifier.fillMaxWidth()) {
    Row(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
      Text(text, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
      if (canRevert) TextButton(onClick = onRevert) { Text("撤销") }
      TextButton(onClick = onDismiss) { Text("关闭") }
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
  Card(shape = themedCorners(16), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow), modifier = Modifier.fillMaxWidth()) {
    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(sectionTitle, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
        if (onAdd != null) TextButton(onClick = onAdd) { Text("+ 添加") }
      }
      if (entries.isEmpty()) {
        Text("暂无条目", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
      } else {
        entries.forEachIndexed { idx, entry ->
          if (idx > 0) HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.35f))
          Row(Modifier.fillMaxWidth().clip(themedCorners(10)).clickable { onEdit(entry) }.padding(vertical = 4.dp), verticalAlignment = Alignment.Top) {
            if (entry.checked != null && onToggleCheck != null) {
              Checkbox(checked = entry.checked, onCheckedChange = { onToggleCheck(entry) })
            }
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
              Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                if (entry.pinned) Text("置顶", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary)
                if (entry.isHardRule) Text("硬规则", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.tertiary)
              }
              Text(
                entry.cleanText,
                style = MaterialTheme.typography.bodyMedium,
                textDecoration = if (entry.checked == true) TextDecoration.LineThrough else TextDecoration.None,
              )
              Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(
                  listOfNotNull(androidOriginName(entry.origin), entry.entryDate).joinToString(" · "),
                  style = MaterialTheme.typography.labelSmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  modifier = Modifier.weight(1f),
                )
                TextButton(onClick = { onTogglePin(entry) }) { Text(if (entry.pinned) "取消置顶" else "置顶", style = MaterialTheme.typography.labelSmall) }
                TextButton(onClick = { onForget(entry) }) { Text("遗忘", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.error) }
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
  val docs: List<Pair<MemoryDocMeta, String>> = tree.projects.map { it to "项目" } +
    tree.topics.map { it to "主题" } +
    tree.agents.map { it to "助手" } +
    tree.journals.take(3).map { it to "日志" }
  Card(shape = themedCorners(16), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow), modifier = Modifier.fillMaxWidth()) {
    Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text("我的记忆本", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
        TextButton(onClick = onCreateProject) { Text("+ 项目") }
        TextButton(onClick = onCreateTopic) { Text("+ 主题") }
      }
      if (docs.isEmpty()) {
        Text("还没有项目或主题记忆本", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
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
            Text("${doc.entryCount} 条 ›", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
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
  topPadding: androidx.compose.ui.unit.Dp,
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
    if (loading && doc == null) {
      item { XopcListSkeleton(rows = 4) }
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
            Text("删除此记忆本", color = MaterialTheme.colorScheme.error)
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
      Text("无显著文本变更", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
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

private fun androidOriginName(origin: String): String = when (origin) {
  "explicit" -> "明确告知"
  "learned" -> "对话习得"
  "verified" -> "验证通过"
  "manual" -> "手动编辑"
  "migrated" -> "已迁移"
  else -> origin
}

private fun androidActorName(actor: String): String = when (actor) {
  "user" -> "你的修改"
  "agent_tool" -> "对话中记住"
  "background_learn" -> "自动学习"
  "dreaming" -> "记忆整理"
  "external_edit" -> "外部编辑器"
  "migration" -> "迁移"
  else -> actor
}
