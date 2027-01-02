package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.StoreAgentCatalogItem
import ai.xopc.mobile.gateway.StoreAgentCatalogPage
import ai.xopc.mobile.gateway.StoreAgentCategory
import ai.xopc.mobile.gateway.StoreAgentDetail
import ai.xopc.mobile.gateway.StoreAgentInstallResult
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.foundation.background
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
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal data class AgentStoreActions(
  val list: suspend (query: String, page: Int) -> StoreAgentCatalogPage = { _, _ -> StoreAgentCatalogPage(emptyList(), emptyList()) },
  val detail: suspend (packageName: String) -> StoreAgentDetail = { error("AGENT_STORE_UNAVAILABLE") },
  val install: suspend (packageName: String) -> StoreAgentInstallResult = { error("AGENT_STORE_UNAVAILABLE") },
)

internal data class AgentStoreCategorySection(
  val id: String,
  val title: String,
  val items: List<StoreAgentCatalogItem>,
)

internal fun buildAgentStoreElevatorSections(
  items: List<StoreAgentCatalogItem>,
  categories: List<StoreAgentCategory>,
  fallbackCategoryTitle: String,
): List<AgentStoreCategorySection> {
  if (items.isEmpty()) return emptyList()
  val hasAnyCategory = items.any { it.categoryId.isNotBlank() }
  if (!hasAnyCategory) return emptyList()

  val knownIds = categories.map { it.id }.toSet()
  val grouped = HashMap<String, MutableList<StoreAgentCatalogItem>>()
  val extraOrder = ArrayList<String>()

  for (item in items) {
    val rawId = item.categoryId.trim()
    val id = rawId.ifEmpty { ELEVATOR_FALLBACK_CATEGORY }
    if (id !in knownIds && id != ELEVATOR_FALLBACK_CATEGORY && id !in grouped) {
      extraOrder += id
    }
    grouped.getOrPut(id) { ArrayList() }.add(item)
  }

  val sections = ArrayList<AgentStoreCategorySection>()
  for (cat in categories) {
    val rows = grouped[cat.id].orEmpty()
    if (rows.isNotEmpty()) sections += AgentStoreCategorySection(cat.id, cat.label, rows)
  }
  for (id in extraOrder) {
    val rows = grouped[id].orEmpty()
    if (rows.isNotEmpty()) sections += AgentStoreCategorySection(id, id, rows)
  }
  val fallbackRows = grouped[ELEVATOR_FALLBACK_CATEGORY].orEmpty()
  if (fallbackRows.isNotEmpty() && ELEVATOR_FALLBACK_CATEGORY !in knownIds) {
    sections += AgentStoreCategorySection(ELEVATOR_FALLBACK_CATEGORY, fallbackCategoryTitle, fallbackRows)
  }
  return sections
}

@Composable
private fun AgentStoreAvatar(
  iconUrl: String?,
  emoji: String?,
  origin: String?,
  label: String,
  size: Dp = 44.dp,
) {
  val colors = MaterialTheme.colorScheme
  if (!iconUrl.isNullOrBlank()) {
    CapabilityLogo(iconUrl, origin, label, CapabilityCategory.Agents.icon, size)
  } else {
    Box(
      modifier = Modifier
        .size(size)
        .clip(themedCorners(13))
        .background(colors.primary.copy(alpha = 0.12f)),
      contentAlignment = Alignment.Center,
    ) {
      Text(
        text = emoji?.takeIf { it.isNotBlank() } ?: "🤖",
        fontSize = (size.value * 0.46f).sp,
      )
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AgentStoreLibrary(
  modifier: Modifier,
  headerTopPadding: Dp,
  actions: AgentStoreActions,
  revision: Int,
  query: String,
  expanded: Boolean,
  onExpand: () -> Unit,
  onChange: (String) -> Unit,
  onClose: () -> Unit,
  onCollapse: () -> Unit,
  onCreate: () -> Unit,
  onInstalled: () -> Unit,
  onExitStore: () -> Unit,
  onStartChat: (String) -> Unit,
) {
  val colors = MaterialTheme.colorScheme
  val statusColors = LocalStatusColors.current
  val scope = rememberCoroutineScope()
  val isZh = LocalConfiguration.current.locales[0].language.startsWith("zh")
  val fallbackCategoryTitle = if (isZh) "其他" else "Other"

  val listState = remember { LazyListState() }
  var result by remember { mutableStateOf<StoreAgentCatalogPage?>(null) }
  var page by remember { mutableStateOf(1) }
  var loading by remember { mutableStateOf(false) }
  var loadingMore by remember { mutableStateOf(false) }
  var failed by remember { mutableStateOf(false) }
  var loadMoreFailed by remember { mutableStateOf(false) }
  var hasMore by remember { mutableStateOf(false) }
  var localRevision by remember { mutableStateOf(0) }
  var loadMoreJob by remember { mutableStateOf<Job?>(null) }
  var activeSection by remember { mutableStateOf<String?>(null) }
  var jumpTarget by remember { mutableStateOf<String?>(null) }
  var jumpJob by remember { mutableStateOf<Job?>(null) }
  var selectedItem by remember { mutableStateOf<StoreAgentCatalogItem?>(null) }

  LaunchedEffect(query, revision, localRevision) {
    loadMoreJob?.cancel()
    loadMoreJob = null
    jumpJob?.cancel()
    jumpTarget = null
    activeSection = null
    loadingMore = false
    loadMoreFailed = false
    loading = true
    failed = false
    hasMore = false
    page = 1
    try {
      if (query.isNotBlank()) delay(300)
      val incoming = actions.list(query, 1)
      result = StoreAgentCatalogPage.merge(null, incoming, 1)
      page = 1
      hasMore = StoreAgentCatalogPage.hasMore(incoming, 1)
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      failed = true
    } finally {
      loading = false
    }
  }

  fun loadMore() {
    if (!hasMore || loading || loadingMore || failed) return
    val nextPage = page + 1
    loadingMore = true
    loadMoreFailed = false
    loadMoreJob?.cancel()
    loadMoreJob = scope.launch {
      try {
        val incoming = actions.list(query, nextPage)
        result = StoreAgentCatalogPage.merge(result, incoming, nextPage)
        page = nextPage
        hasMore = StoreAgentCatalogPage.hasMore(incoming, nextPage)
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        loadMoreFailed = true
      } finally {
        loadingMore = false
      }
    }
  }

  val busy = loading || (result == null && !failed)
  val items = result?.items.orEmpty()
  val sections = remember(busy, failed, result, fallbackCategoryTitle) {
    if (busy || failed || result == null) emptyList()
    else buildAgentStoreElevatorSections(items, result!!.categories, fallbackCategoryTitle)
  }
  val hasElevator = sections.isNotEmpty()
  val sectionIds = sections.map { it.id }
  val elevatorTabs = sections.map { section ->
    ElevatorTab(
      id = section.id,
      title = section.title,
      testTag = "agent-store-tab-${section.id}",
      showIndicatorDot = section.items.any { it.installed },
    )
  }
  val hasSearchChip = !expanded && query.isNotBlank()
  val sectionStartIndices = LinkedHashMap<String, Int>()
  if (hasElevator) {
    var cursor = 0
    if (hasSearchChip) cursor++
    if (busy) cursor++
    if (!busy && failed) cursor++
    if (!busy && !failed && items.isEmpty()) cursor++
    for (section in sections) {
      sectionStartIndices[section.id] = cursor
      cursor += 1 + section.items.size
    }
  }
  val effectiveActive = activeSection?.takeIf { it in sectionIds } ?: sectionIds.firstOrNull()

  LaunchedEffect(sectionIds) {
    if (activeSection !in sectionIds) activeSection = sectionIds.firstOrNull()
  }

  LaunchedEffect(hasElevator, sectionIds, sectionStartIndices, listState) {
    if (!hasElevator) return@LaunchedEffect
    snapshotFlow {
      Triple(listState.firstVisibleItemIndex, listState.canScrollForward, listState.canScrollBackward)
    }.collect { (firstVisible, canForward, canBackward) ->
      if (jumpTarget != null) return@collect
      val resolved = resolveElevatorActiveSection(sectionIds, sectionStartIndices, firstVisible, canForward, canBackward)
      if (resolved != null && resolved != activeSection) {
        activeSection = resolved
      }
    }
  }

  LaunchedEffect(hasMore, loadingMore, loadMoreFailed, listState) {
    if (!hasMore || loadMoreFailed) return@LaunchedEffect
    snapshotFlow {
      val info = listState.layoutInfo
      val lastVisible = info.visibleItemsInfo.lastOrNull()?.index ?: -1
      lastVisible to info.totalItemsCount
    }.collect { (lastVisible, totalCount) ->
      if (totalCount > 0 && lastVisible >= totalCount - 2 && !loadingMore && !loadMoreFailed) {
        loadMore()
      }
    }
  }

  Box(modifier) {
    XopcPullToRefreshBox(
      isRefreshing = loading && result != null,
      onRefresh = { localRevision++ },
      modifier = Modifier.fillMaxSize(),
    ) {
      LazyColumn(
        state = listState,
        modifier = Modifier.fillMaxSize().testTag("capability-catalog-agent-store"),
        contentPadding = PaddingValues(
          start = XopcDesignTokens.PagePaddingX,
          end = XopcDesignTokens.PagePaddingX,
          top = headerTopPadding + if (hasElevator) 46.dp else 4.dp,
          bottom = 84.dp,
        ),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        if (hasSearchChip) item("agent-store-active-search") {
          ActiveSearchChip(
            query = query.trim(),
            onEdit = onExpand,
            onClear = onClose,
            chipTag = "capability-active-search-chip",
            clearTag = "capability-active-search-clear",
          )
        }
        if (busy) item("agent-store-loading") { CapabilityListSkeleton() }
        if (!busy && failed) item("agent-store-error") {
          XopcInlineBanner(
            message = stringResource(R.string.capability_load_failed),
            tone = XopcBannerTone.Warning,
            actionLabel = stringResource(R.string.capability_retry),
            onAction = { localRevision++ },
          )
        }
        if (!busy && !failed && items.isEmpty()) item("agent-store-empty") {
          XopcEmptyState(
            message = stringResource(if (query.isBlank()) R.string.capability_empty else R.string.capability_no_matches),
            icon = R.drawable.action_search,
            actionLabel = if (query.isNotBlank()) stringResource(R.string.capability_clear) else null,
            onAction = if (query.isNotBlank()) ({ onChange("") }) else null,
            modifier = Modifier.padding(top = 24.dp).testTag("agent-store-empty"),
          )
        }
        if (!busy && !failed) {
          if (hasElevator) {
            sections.forEach { section ->
              item("agent-store-section-${section.id}") {
                Text(
                  text = section.title,
                  style = MaterialTheme.typography.labelLarge,
                  color = colors.onSurfaceVariant,
                  modifier = Modifier.padding(top = 10.dp, bottom = 2.dp, start = 4.dp),
                )
              }
              items(section.items, key = { it.name }) { row ->
                AgentStoreRowCard(
                  item = row,
                  origin = result?.origin,
                  onClick = {
                    onCollapse()
                    selectedItem = row
                  },
                )
              }
            }
          } else {
            items(items, key = { it.name }) { row ->
              AgentStoreRowCard(
                item = row,
                origin = result?.origin,
                onClick = {
                  onCollapse()
                  selectedItem = row
                },
              )
            }
          }
          if (hasMore) item("agent-store-footer") {
            Box(
              modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp),
              contentAlignment = Alignment.Center,
            ) {
              when {
                loadingMore -> CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                loadMoreFailed -> TextButton(onClick = { loadMore() }) { Text(stringResource(R.string.capability_retry)) }
                else -> Spacer(Modifier.height(24.dp))
              }
            }
          }
        }
      }
    }

    if (hasElevator) {
      ElevatorCategoryBar(
        tabs = elevatorTabs,
        activeId = effectiveActive,
        onSelect = { sectionId ->
          val targetIndex = sectionStartIndices[sectionId] ?: return@ElevatorCategoryBar
          activeSection = sectionId
          jumpTarget = sectionId
          jumpJob?.cancel()
          jumpJob = scope.launch {
            try {
              listState.animateScrollToItem(targetIndex)
            } finally {
              if (jumpTarget == sectionId) jumpTarget = null
            }
          }
        },
        modifier = Modifier
          .align(Alignment.TopCenter)
          .padding(top = headerTopPadding)
          .background(colors.background)
          .testTag("agent-store-elevator-bar"),
        contentPadding = PaddingValues(horizontal = XopcDesignTokens.PagePaddingX, vertical = 4.dp),
      )
    }

    BottomActionSearchBar(
      label = stringResource(R.string.agent_search_store),
      expanded = expanded,
      query = query,
      onOpen = onExpand,
      onChange = onChange,
      onSubmit = onCollapse,
      onCollapse = onCollapse,
      onClose = onClose,
      searchButtonTag = "capability-open-search",
      inputTag = "capability-search",
      clearTag = "capability-search-clear",
      closeButtonTag = "capability-search-close",
      modifier = Modifier.align(Alignment.BottomCenter),
    ) {
      Surface(
        modifier = Modifier.height(ROOT_DOCK_CONTROL_HEIGHT),
        shape = CircleShape,
        color = floatingPillSurfaceColor(colors),
      ) {
        Box(Modifier.padding(4.dp), contentAlignment = Alignment.Center) {
          DockCreateButton(stringResource(R.string.automation_new_short), "capability-chat-setup-agents") {
            onCollapse()
            onCreate()
          }
        }
      }
    }
  }

  selectedItem?.let { item ->
    XopcBottomSheet(
      preset = XopcSheetPreset.Large,
      onDismissRequest = { selectedItem = null },
      containerColor = colors.background,
    ) {
      AgentStoreDetailSheet(
        item = item,
        origin = result?.origin,
        actions = actions,
        onClose = { selectedItem = null },
        onInstalled = { agentId ->
          val current = result
          if (current != null) {
            result = current.copy(
              items = current.items.map { entry ->
                if (entry.name == item.name) entry.markingInstalled(agentId) else entry
              },
            )
          }
          onInstalled()
        },
        onViewInstalled = {
          selectedItem = null
          onExitStore()
        },
        onStartChat = { agentId ->
          selectedItem = null
          onStartChat(agentId)
        },
      )
    }
  }
}

@Composable
private fun AgentStoreRowCard(
  item: StoreAgentCatalogItem,
  origin: String?,
  onClick: () -> Unit,
) {
  val colors = MaterialTheme.colorScheme
  val statusColors = LocalStatusColors.current
  Surface(
    onClick = onClick,
    shape = themedCorners(18),
    color = colors.surface,
    modifier = Modifier.fillMaxWidth().testTag("agent-store-row-${item.name}"),
  ) {
    Row(
      modifier = Modifier.padding(horizontal = 14.dp, vertical = 13.dp),
      horizontalArrangement = Arrangement.spacedBy(12.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      AgentStoreAvatar(item.iconUrl, item.emoji, origin, item.title, 46.dp)
      Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
          Text(
            text = item.title,
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
            color = colors.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
          )
          if (item.verified) {
            Text(
              text = stringResource(R.string.agent_store_official),
              style = MaterialTheme.typography.labelSmall,
              color = colors.primary,
              modifier = Modifier
                .clip(CircleShape)
                .background(colors.primary.copy(alpha = 0.11f))
                .padding(horizontal = 6.dp, vertical = 1.dp),
            )
          }
        }
        if (item.description.isNotEmpty()) {
          Text(
            text = item.description,
            style = MaterialTheme.typography.bodySmall,
            color = colors.onSurfaceVariant,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
          )
        }
        if (item.playbooks.isNotEmpty() || item.routines.isNotEmpty()) {
          Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.padding(top = 2.dp)) {
            if (item.playbooks.isNotEmpty()) {
              Text(
                text = stringResource(R.string.agent_store_playbooks_count_fmt, item.playbooks.size),
                style = MaterialTheme.typography.labelSmall,
                color = colors.onSurfaceVariant,
                modifier = Modifier
                  .clip(CircleShape)
                  .background(colors.surfaceVariant)
                  .padding(horizontal = 7.dp, vertical = 2.dp),
              )
            }
            if (item.routines.isNotEmpty()) {
              Text(
                text = stringResource(R.string.agent_store_has_routines),
                style = MaterialTheme.typography.labelSmall,
                color = colors.onSurfaceVariant,
                modifier = Modifier
                  .clip(CircleShape)
                  .background(colors.surfaceVariant)
                  .padding(horizontal = 7.dp, vertical = 2.dp),
              )
            }
          }
        }
      }
      Text(
        text = stringResource(if (item.installed) R.string.capability_installed else R.string.capability_action_install),
        style = MaterialTheme.typography.labelMedium,
        fontWeight = FontWeight.SemiBold,
        color = if (item.installed) statusColors.success else colors.primary,
        modifier = Modifier
          .clip(CircleShape)
          .background(if (item.installed) statusColors.successSoft else colors.primary.copy(alpha = 0.11f))
          .padding(horizontal = 12.dp, vertical = 6.dp),
      )
    }
  }
}

@Composable
private fun AgentStoreDetailSheet(
  item: StoreAgentCatalogItem,
  origin: String?,
  actions: AgentStoreActions,
  onClose: () -> Unit,
  onInstalled: (String) -> Unit,
  onViewInstalled: () -> Unit,
  onStartChat: (String) -> Unit,
) {
  val colors = MaterialTheme.colorScheme
  val statusColors = LocalStatusColors.current
  val attentionColors = LocalAttentionColors.current
  val scope = rememberCoroutineScope()

  var detail by remember(item.name) { mutableStateOf<StoreAgentDetail?>(null) }
  var loadingDetail by remember(item.name) { mutableStateOf(false) }
  var installing by remember(item.name) { mutableStateOf(false) }
  var installError by remember(item.name) { mutableStateOf<String?>(null) }
  var installedAgentId by remember(item.name) { mutableStateOf(item.installedAgentId) }
  var isInstalled by remember(item.name) { mutableStateOf(item.installed) }

  LaunchedEffect(item.name) {
    loadingDetail = true
    try {
      val fetched = actions.detail(item.name)
      detail = fetched
      if (fetched.item.installed) {
        isInstalled = true
        installedAgentId = fetched.item.installedAgentId ?: installedAgentId
      }
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      // Keep catalog preview metadata if detail request fails.
    } finally {
      loadingDetail = false
    }
  }

  val current = detail?.item ?: item
  val dependencies = detail?.dependencyStatus.orEmpty()
  val officialLabel = stringResource(R.string.agent_store_official)
  val downloadsLabel = if (current.downloads > 0) stringResource(R.string.agent_store_downloads_fmt, current.downloads) else null
  val subtitle = buildList {
    if (current.verified) add(officialLabel) else current.author?.let { add(it) }
    current.version?.let { add("v$it") }
    downloadsLabel?.let { add(it) }
  }.joinToString(" · ")

  Column(modifier = Modifier.fillMaxSize()) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 18.dp, vertical = 14.dp),
      horizontalArrangement = Arrangement.spacedBy(12.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      AgentStoreAvatar(current.iconUrl, current.emoji, origin, current.title, 48.dp)
      Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
          text = current.title,
          style = MaterialTheme.typography.titleMedium,
          fontWeight = FontWeight.Bold,
          color = colors.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        if (subtitle.isNotEmpty()) {
          Text(subtitle, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant, maxLines = 1)
        }
      }
      IconButton(onClick = onClose, modifier = Modifier.size(34.dp).testTag("agent-store-detail-close")) {
        ActionIcon(R.drawable.action_close, color = colors.onSurfaceVariant, size = 18.dp)
      }
    }
    HorizontalDivider(color = colors.outlineVariant)

    Column(
      modifier = Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 18.dp, vertical = 14.dp),
      verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      installError?.let { msg ->
        XopcInlineBanner(message = msg, tone = XopcBannerTone.Danger)
      }

      SheetSectionCard(stringResource(R.string.agent_store_one_job)) {
        Text(
          text = current.oneJob?.takeIf { it.isNotBlank() } ?: current.description,
          style = MaterialTheme.typography.bodyMedium,
          color = colors.onSurface,
        )
      }

      if (current.antiJobs.isNotEmpty()) {
        SheetSectionCard(stringResource(R.string.agent_store_anti_jobs)) {
          Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
            current.antiJobs.forEach { rule ->
              Text("• $rule", style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
            }
          }
        }
      }

      if (current.playbooks.isNotEmpty()) {
        SheetSectionCard(stringResource(R.string.agent_store_playbooks)) {
          Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            current.playbooks.forEachIndexed { idx, pb ->
              if (idx > 0) HorizontalDivider(color = colors.outlineVariant)
              Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(pb.title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = colors.onSurface)
                if (pb.summary.isNotEmpty()) {
                  Text(pb.summary, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
                }
              }
            }
          }
        }
      }

      if (dependencies.isNotEmpty()) {
        SheetSectionCard(stringResource(R.string.agent_store_dependencies)) {
          Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            dependencies.forEachIndexed { idx, dep ->
              if (idx > 0) HorizontalDivider(color = colors.outlineVariant)
              Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Column(modifier = Modifier.weight(1f).padding(end = 8.dp)) {
                  Text(dep.displayName, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, color = colors.onSurface)
                  if (dep.reason.isNotEmpty()) {
                    Text(dep.reason, style = MaterialTheme.typography.labelSmall, color = colors.onSurfaceVariant)
                  }
                }
                val isReady = dep.status == "installed"
                val statusLabel = when (dep.status) {
                  "installed" -> R.string.capability_state_ready
                  "needs_auth" -> R.string.agent_store_dep_needs_auth
                  else -> R.string.agent_store_dep_optional
                }
                Text(
                  text = stringResource(statusLabel),
                  style = MaterialTheme.typography.labelSmall,
                  color = if (isReady) statusColors.success else attentionColors.foreground,
                  modifier = Modifier
                    .clip(CircleShape)
                    .background(if (isReady) statusColors.successSoft else attentionColors.fill)
                    .padding(horizontal = 8.dp, vertical = 3.dp),
                )
              }
            }
          }
        }
      }

      val noticeRes = when {
        !current.verified -> R.string.agent_store_unverified_notice
        current.routines.isNotEmpty() -> R.string.agent_store_routine_notice
        else -> R.string.agent_store_safety_notice
      }
      Box(
        modifier = Modifier
          .fillMaxWidth()
          .clip(themedCorners(14))
          .background(if (current.verified) colors.primary.copy(alpha = 0.10f) else attentionColors.fill)
          .padding(12.dp),
      ) {
        Text(
          text = stringResource(noticeRes),
          style = MaterialTheme.typography.bodySmall,
          color = if (current.verified) colors.primary else attentionColors.foreground,
        )
      }
    }

    HorizontalDivider(color = colors.outlineVariant)
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .background(colors.surface)
        .padding(horizontal = 18.dp, vertical = 12.dp),
      horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      if (isInstalled) {
        FilledTonalButton(
          onClick = onViewInstalled,
          modifier = Modifier.weight(1f).height(44.dp).testTag("agent-store-view-installed"),
        ) {
          Text(stringResource(R.string.agent_store_view_installed))
        }
        val chatTargetId = installedAgentId
        if (!chatTargetId.isNullOrBlank()) {
          Button(
            onClick = { onStartChat(chatTargetId) },
            modifier = Modifier.weight(1f).height(44.dp).testTag("agent-store-start-chat"),
          ) {
            Text(stringResource(R.string.agent_store_start_chat))
          }
        }
      } else {
        Button(
          onClick = {
            if (installing) return@Button
            installing = true
            installError = null
            scope.launch {
              try {
                val installed = actions.install(current.name)
                isInstalled = true
                installedAgentId = installed.agentId
                onInstalled(installed.agentId)
              } catch (error: CancellationException) {
                throw error
              } catch (error: Exception) {
                installError = error.message?.takeIf { it.isNotBlank() } ?: "Install failed"
              } finally {
                installing = false
              }
            }
          },
          enabled = !installing && !loadingDetail,
          modifier = Modifier.fillMaxWidth().height(44.dp).testTag("agent-store-install-confirm"),
        ) {
          if (installing) {
            CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp, color = colors.onPrimary)
            Spacer(Modifier.size(8.dp))
          }
          Text(stringResource(if (installing) R.string.agent_store_installing else R.string.agent_store_install_confirm))
        }
      }
    }
  }
}

@Composable
private fun SheetSectionCard(title: String, content: @Composable () -> Unit) {
  val colors = MaterialTheme.colorScheme
  Surface(
    shape = themedCorners(16),
    color = colors.surface,
    modifier = Modifier.fillMaxWidth(),
  ) {
    Column(
      modifier = Modifier.padding(14.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Text(title, style = MaterialTheme.typography.labelMedium, color = colors.onSurfaceVariant)
      content()
    }
  }
}
