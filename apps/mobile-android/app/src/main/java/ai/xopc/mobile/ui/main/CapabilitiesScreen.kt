package ai.xopc.mobile.ui.main

import ai.xopc.mobile.theme.themedCorners
import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.CapabilityItem
import ai.xopc.mobile.gateway.CapabilityPage
import ai.xopc.mobile.gateway.ConversationAgent
import ai.xopc.mobile.gateway.GatewayHttpException
import android.Manifest
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.PersistableBundle
import android.provider.MediaStore
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Surface
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import org.json.JSONObject
import org.json.JSONArray
import androidx.compose.foundation.Image
import androidx.compose.material3.AlertDialog
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import kotlinx.coroutines.launch

internal enum class CapabilityCategory(val key: String, val title: Int, val icon: Int) {
  Skills("skills", R.string.capability_skills, R.drawable.action_task_list),
  Connections("connections", R.string.capability_connections, R.drawable.action_phone),
  Devices("devices", R.string.capability_devices, R.drawable.action_phone),
  Agents("agents", R.string.capability_agents, R.drawable.tab_assistant),
  Channels("channels", R.string.capability_channels, R.drawable.tab_conversations),
}

private val capabilityGroups = listOf("attention", "assistant", "expert", "connected", "installed", "configured", "disabled", "available")

internal fun effectiveCapabilityStatus(row: CapabilityItem, category: CapabilityCategory): String? {
  if (category == CapabilityCategory.Agents) return null
  if (!row.status.isNullOrBlank()) return row.status
  return when (row.group) {
    "connected", "installed" -> "ready"
    "attention" -> if (category == CapabilityCategory.Connections) "auth_expired" else "account_missing"
    "configured" -> "account_missing"
    "disabled" -> "disabled"
    "available" -> "account_missing"
    else -> null
  }
}

private fun capabilityActionString(status: String?, category: CapabilityCategory): Int? {
  if (category != CapabilityCategory.Connections && category != CapabilityCategory.Channels) {
    return null
  }
  return when (status) {
    "auth_expired" -> R.string.capability_action_renew
    "account_missing" -> R.string.capability_action_connect
    "not_installed" -> R.string.capability_action_install
    "device_offline" -> R.string.capability_action_inspect
    else -> null
  }
}

@Composable
private fun CapabilityStatusPill(status: String?) {
  val colors = MaterialTheme.colorScheme
  val statusColors = ai.xopc.mobile.theme.LocalStatusColors.current
  val attentionColors = ai.xopc.mobile.theme.LocalAttentionColors.current
  val (labelRes, fg, bg) = when (status) {
    "ready" -> Triple(R.string.capability_state_ready, statusColors.success, statusColors.successSoft)
    "auth_expired" -> Triple(R.string.capability_state_auth_expired, attentionColors.foreground, attentionColors.fill)
    "device_offline" -> Triple(R.string.capability_state_offline, attentionColors.foreground, attentionColors.fill)
    "account_missing" -> Triple(R.string.capability_state_account_missing, colors.onSurfaceVariant, colors.surfaceVariant)
    "not_installed" -> Triple(R.string.capability_state_not_installed, colors.onSurfaceVariant, colors.surfaceVariant)
    "disabled" -> Triple(R.string.capability_disabled, colors.onSurfaceVariant, colors.surfaceVariant)
    else -> return
  }
  Text(
    text = stringResource(labelRes),
    style = MaterialTheme.typography.labelSmall,
    color = fg,
    maxLines = 1,
    modifier = Modifier
      .clip(CircleShape)
      .background(bg)
      .padding(horizontal = 7.dp, vertical = 2.dp),
  )
}

private fun capabilityGroup(group: String) = when (group) {
  "assistant" -> R.string.capability_my_assistants
  "expert" -> R.string.capability_experts
  "installed" -> R.string.capability_installed
  "configured" -> R.string.capability_configured
  "connected" -> R.string.capability_connected
  "attention" -> R.string.capability_attention
  "disabled" -> R.string.capability_disabled
  else -> R.string.capability_available
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun CapabilitiesScreen(insets: PaddingValues, me: MeUiState,
  agentAvatars: Map<String, Bitmap>,
  onLoad: suspend (String) -> CapabilityPage, onOpenAgent: (CapabilityItem) -> Unit,
  onExit: () -> Unit, onSetupChat: (String, Boolean) -> Unit,
  onPanel: suspend (String, String, JSONObject?) -> JSONObject,
  agentStoreActions: AgentStoreActions = AgentStoreActions(),
  onLoadDevices: suspend () -> ai.xopc.mobile.gateway.DeviceConnections = { ai.xopc.mobile.gateway.DeviceConnections(null, emptyList()) },
  onSetDeviceCapability: suspend (String, Boolean, String) -> Unit = { _, _, _ -> },
  onUseComputer: suspend (String) -> Unit = {},
  onShareDeviceFile: suspend (android.net.Uri) -> Unit = {},
  onPairDevice: () -> Unit = {},
  deviceScope: String? = null,
  initialCategoryKey: String? = null,
) {
  val category = remember(initialCategoryKey) {
    initialCategoryKey?.let { key -> CapabilityCategory.entries.firstOrNull { it.key == key } }
      ?: CapabilityCategory.Skills
  }
  val scope = rememberCoroutineScope()
  val currentLoad by rememberUpdatedState(onLoad)
  var catalog by remember(deviceScope, category) { mutableStateOf<CapabilityPage?>(null) }
  var loading by remember(deviceScope, category) { mutableStateOf(false) }
  var failed by remember(deviceScope, category) { mutableStateOf(false) }
  var query by remember(deviceScope, category) { mutableStateOf("") }
  var searchOpen by remember(deviceScope, category) { mutableStateOf(false) }
  var loadJob by remember(deviceScope, category) { mutableStateOf<kotlinx.coroutines.Job?>(null) }
  val listState = remember(deviceScope, category) { LazyListState() }
  var detail by remember(deviceScope, category) { mutableStateOf<CapabilityItem?>(null) }
  val keyboard = LocalSoftwareKeyboardController.current
  val focus = LocalFocusManager.current
  val colors = MaterialTheme.colorScheme
  val origin = catalog?.origin
  val skills = category == CapabilityCategory.Skills
  val agents = category == CapabilityCategory.Agents
  val connections = category == CapabilityCategory.Connections
  var market by remember(deviceScope, category) { mutableStateOf(false) }
  var refreshMarket by remember(deviceScope, category) { mutableStateOf(0) }
  var agentStore by remember(deviceScope, category) { mutableStateOf(false) }
  var refreshAgentStore by remember(deviceScope, category) { mutableStateOf(0) }
  val contactsToolPrompt = stringResource(R.string.device_tool_contacts_prompt)
  val calendarToolPrompt = stringResource(R.string.device_tool_calendar_prompt)
  val locationToolPrompt = stringResource(R.string.device_tool_location_prompt)

  fun load(refresh: Boolean = false) {
    if (category == CapabilityCategory.Devices) return
    if (!refresh && (loading || catalog != null || failed)) return
    loadJob?.cancel()
    loading = true
    failed = false
    val job = scope.launch {
      try {
        catalog = currentLoad(category.key)
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        failed = true
      } finally {
        if (loadJob === coroutineContext[kotlinx.coroutines.Job]) {
          loadJob = null
          loading = false
        }
      }
    }
    loadJob = job
  }

  fun updateQuery(value: String) {
    if (query == value) return
    query = value
    listState.requestScrollToItem(0)
  }

  fun collapseSearch() {
    focus.clearFocus()
    keyboard?.hide()
    if (query.isBlank()) query = ""
    searchOpen = false
  }

  fun closeSearch() {
    focus.clearFocus()
    keyboard?.hide()
    updateQuery("")
    searchOpen = false
  }

  BackHandler(enabled = category != CapabilityCategory.Devices && (searchOpen || query.isNotBlank() || (skills && market) || (agents && agentStore))) {
    if (searchOpen || query.isNotBlank()) closeSearch()
    else if (skills && market) {
      closeSearch()
      market = false
    } else if (agents && agentStore) {
      closeSearch()
      agentStore = false
    }
  }

  LaunchedEffect(deviceScope, category) {
    load()
  }

  XopcFloatingHeaderScaffold(
    modifier = Modifier.fillMaxSize().background(colors.background).padding(insets),
    header = {
      XopcPageHeader(
        backTag = "capability-back",
        onBack = {
          if (category != CapabilityCategory.Devices && (searchOpen || query.isNotBlank())) closeSearch()
          else if (skills && market) {
            closeSearch()
            market = false
          } else if (agents && agentStore) {
            closeSearch()
            agentStore = false
          }
          else onExit()
        },
        title = stringResource(
          when {
            skills && market -> R.string.skill_market_tab
            agents && agentStore -> R.string.agent_store_tab
            else -> category.title
          },
        ),
      )
    },
  ) { headerTopPadding ->
    Box(Modifier.fillMaxSize()) {
      if (category == CapabilityCategory.Devices) {
        Box(
          Modifier
            .fillMaxSize()
            .padding(horizontal = XopcDesignTokens.PagePaddingX)
            .testTag("capability-catalog-${category.key}"),
        ) {
          androidx.compose.runtime.key(deviceScope) {
            DeviceConnectionsScreen(onLoadDevices, onUseComputer, onShareDeviceFile, { tool ->
              val prompt = when (tool) {
                "mobile.contacts.pick" -> contactsToolPrompt
                "mobile.calendar.query_events" -> calendarToolPrompt
                else -> locationToolPrompt
              }
              onSetupChat(prompt, false)
            }, onPairDevice, setCapability = onSetDeviceCapability, active = true)
          }
        }
      } else if (skills) {
        androidx.compose.runtime.key(deviceScope) {
          SkillLibrary(
            modifier = Modifier.fillMaxSize(),
            catalog = catalog, loading = loading, failed = failed, market = market, revision = refreshMarket,
            onRefresh = { load(refresh = true) }, onPanel = onPanel,
            onSelect = { next, keep ->
              if (keep) collapseSearch() else closeSearch()
              market = next
            },
            onOpen = { collapseSearch(); detail = it }, query = query, expanded = searchOpen,
            onExpand = { searchOpen = true }, onChange = ::updateQuery, onClose = ::closeSearch,
            onCollapse = ::collapseSearch, onCreate = { onSetupChat(it, false) },
          )
        }
      } else if (agents && agentStore) {
        val agentPrompt = stringResource(R.string.capability_agent_setup_prompt)
        androidx.compose.runtime.key(deviceScope) {
          AgentStoreLibrary(
            modifier = Modifier.fillMaxSize(),
            headerTopPadding = headerTopPadding,
            actions = agentStoreActions,
            revision = refreshAgentStore,
            query = query,
            expanded = searchOpen,
            onExpand = { searchOpen = true },
            onChange = ::updateQuery,
            onClose = ::closeSearch,
            onCollapse = ::collapseSearch,
            onCreate = { onSetupChat(agentPrompt, true) },
            onInstalled = { load(refresh = true) },
            onExitStore = {
              closeSearch()
              agentStore = false
            },
            onStartChat = { agentId ->
              onOpenAgent(CapabilityItem(id = agentId, name = agentId, group = "expert"))
            },
          )
        }
      } else {
        val pending = loading || (catalog == null && !failed)
        val matchedItems = capabilityMatchedItems(category, catalog, me, query)
        val groups = matchedItems.groupBy { it.group }
        val search = query.trim()
        val isZh = LocalConfiguration.current.locales[0].language.startsWith("zh")
        val installedSectionTitle = stringResource(R.string.connect_apps_mine)
        val fallbackCategoryTitle = if (isZh) "其他" else "Other"
        val connectionSections = if (connections) {
          buildConnectionElevatorSections(
            items = matchedItems,
            includeInstalledSection = true,
            installedTitle = installedSectionTitle,
            fallbackCategoryTitle = fallbackCategoryTitle,
          )
        } else {
          emptyList()
        }
        val connectionSectionIds = connectionSections.map { it.id }
        val connectionTabs = connectionSections.map { section ->
          ElevatorTab(
            id = section.id,
            title = section.title,
            testTag = "capability-connection-tab-${section.id}",
          )
        }
        var activeConnectionSection by remember(deviceScope, category) { mutableStateOf<String?>(null) }
        var connectionJumpTarget by remember(deviceScope, category) { mutableStateOf<String?>(null) }
        var connectionJumpJob by remember(deviceScope, category) { mutableStateOf<Job?>(null) }
        val hasConnectionElevator = connections && connectionSections.isNotEmpty()
        val connectionSectionStartIndices = LinkedHashMap<String, Int>()
        if (hasConnectionElevator) {
          var cursor = 0
          if (!searchOpen && search.isNotEmpty()) cursor++
          if (pending && catalog == null) cursor++
          if (failed || catalog?.incomplete == true) cursor++
          if (!pending && !failed && groups.isEmpty()) cursor++
          for (section in connectionSections) {
            connectionSectionStartIndices[section.id] = cursor
            cursor += 1 + section.items.size
          }
        }
        val effectiveConnectionActive = activeConnectionSection?.takeIf { it in connectionSectionIds }
          ?: connectionSectionIds.firstOrNull()
        LaunchedEffect(connectionSectionIds) {
          if (activeConnectionSection !in connectionSectionIds) {
            activeConnectionSection = connectionSectionIds.firstOrNull()
          }
        }
        LaunchedEffect(hasConnectionElevator, connectionSectionIds, connectionSectionStartIndices, listState) {
          if (!hasConnectionElevator) return@LaunchedEffect
          snapshotFlow {
            Triple(listState.firstVisibleItemIndex, listState.canScrollForward, listState.canScrollBackward)
          }.collect { (firstVisible, canForward, canBackward) ->
            if (connectionJumpTarget != null) return@collect
            val resolved = resolveElevatorActiveSection(
              orderedSectionIds = connectionSectionIds,
              sectionStartIndices = connectionSectionStartIndices,
              firstVisibleItemIndex = firstVisible,
              canScrollForward = canForward,
              canScrollBackward = canBackward,
            )
            if (resolved != null && resolved != activeConnectionSection) {
              activeConnectionSection = resolved
            }
          }
        }
        XopcPullToRefreshBox(
          isRefreshing = loading && catalog != null,
          onRefresh = { load(refresh = true) },
          modifier = Modifier.fillMaxSize(),
        ) {
          LazyColumn(
            state = listState,
            modifier = Modifier.fillMaxSize().testTag("capability-catalog-${category.key}"),
            contentPadding = PaddingValues(
              start = XopcDesignTokens.PagePaddingX,
              end = XopcDesignTokens.PagePaddingX,
              top = headerTopPadding + if (hasConnectionElevator) 46.dp else 4.dp,
              bottom = if (connections || agents) 84.dp else BOTTOM_SEARCH_CLEARANCE,
            ),
            verticalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            if ((connections || agents) && !searchOpen && search.isNotEmpty()) item("capability-active-search") {
              ActiveSearchChip(
                query = search,
                onEdit = { searchOpen = true },
                onClear = ::closeSearch,
                chipTag = "capability-active-search-chip",
                clearTag = "capability-active-search-clear",
              )
            }
            if (pending && catalog == null) item { CapabilityListSkeleton() }
            if (failed || catalog?.incomplete == true) item {
              XopcInlineBanner(
                message = stringResource(if (failed) R.string.capability_load_failed else R.string.capability_partial),
                tone = if (failed) XopcBannerTone.Danger else XopcBannerTone.Warning,
                actionLabel = stringResource(R.string.capability_retry),
                onAction = { load(refresh = true) },
              )
            }
            if (!pending && !failed && groups.isEmpty()) item {
              XopcEmptyState(
                message = stringResource(if (search.isEmpty()) R.string.capability_empty else R.string.capability_no_matches),
                icon = R.drawable.action_search,
                actionLabel = if (search.isNotEmpty()) stringResource(R.string.capability_clear) else null,
                onAction = if (search.isNotEmpty()) ({ updateQuery("") }) else null,
                modifier = Modifier.padding(top = 24.dp).testTag("capability-empty"),
              )
            }
            if (hasConnectionElevator) {
              connectionSections.forEach { section ->
                item("connection-section-${section.id}") {
                  Text(
                    section.title,
                    style = MaterialTheme.typography.labelLarge,
                    color = colors.onSurfaceVariant,
                    modifier = Modifier.padding(top = 14.dp, bottom = 2.dp, start = 4.dp),
                  )
                }
                items(section.items, key = { it.id }) { row ->
                  val resolvedStatus = effectiveCapabilityStatus(row, category)
                  val actionRes = capabilityActionString(resolvedStatus, category)
                  CapabilityCard(
                    row.name,
                    row.description,
                    modifier = Modifier.testTag("capability-row-${row.id}"),
                    onClick = {
                      focus.clearFocus(); keyboard?.hide()
                      detail = row
                    },
                    statusBadge = if (resolvedStatus != null) ({ CapabilityStatusPill(resolvedStatus) }) else null,
                    leading = { CapabilityItemIcon(row, category, catalog?.origin, me, agentAvatars) },
                  ) {
                    if (actionRes != null) {
                      Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(stringResource(actionRes), style = MaterialTheme.typography.labelLarge, color = colors.primary)
                        ActionIcon(R.drawable.action_chevron_right, color = colors.onSurfaceVariant, size = 14.dp)
                      }
                    } else {
                      ActionIcon(R.drawable.action_chevron_right, color = colors.onSurfaceVariant, size = 14.dp)
                    }
                  }
                }
              }
            } else {
              capabilityGroups.forEach { group ->
                val rows = groups[group] ?: return@forEach
                item("group-$group") {
                  Text(stringResource(capabilityGroup(group)), style = MaterialTheme.typography.labelLarge,
                    color = colors.onSurfaceVariant, modifier = Modifier.padding(top = 14.dp, bottom = 2.dp, start = 4.dp))
                }
                items(rows, key = { it.id }) { row ->
                  val isAgent = category == CapabilityCategory.Agents
                  val canOpenRow = !isAgent || row.group != "disabled"
                  val resolvedStatus = effectiveCapabilityStatus(row, category)
                  val actionRes = capabilityActionString(resolvedStatus, category)
                  CapabilityCard(row.name, row.description, modifier = Modifier.testTag("capability-row-${row.id}"),
                    onClick = if (canOpenRow) ({
                      focus.clearFocus(); keyboard?.hide()
                      if (isAgent) onOpenAgent(row) else detail = row
                    }) else null,
                    statusBadge = if (resolvedStatus != null) ({ CapabilityStatusPill(resolvedStatus) }) else null,
                    leading = { CapabilityItemIcon(row, category, catalog?.origin, me, agentAvatars) }) {
                    if (isAgent) {
                      val settingsLabel = "${stringResource(R.string.settings_title)} · ${row.name}"
                      IconButton(onClick = {
                        focus.clearFocus(); keyboard?.hide(); detail = row
                      }, modifier = Modifier.size(44.dp).testTag("capability-settings-${row.id}")) {
                        ActionIcon(R.drawable.action_more_horizontal, color = colors.onSurfaceVariant,
                          contentDescription = settingsLabel, size = 18.dp)
                      }
                    } else if (actionRes != null) {
                      Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(stringResource(actionRes), style = MaterialTheme.typography.labelLarge, color = colors.primary)
                        ActionIcon(R.drawable.action_chevron_right, color = colors.onSurfaceVariant, size = 14.dp)
                      }
                    } else {
                      ActionIcon(R.drawable.action_chevron_right, color = colors.onSurfaceVariant, size = 14.dp)
                    }
                  }
                }
              }
            }
            if (agents && !pending && (search.isNotEmpty() || groups.isEmpty())) item("capability-search-agent-store") {
              Box(modifier = Modifier.fillMaxWidth().padding(top = 4.dp), contentAlignment = Alignment.Center) {
                TextButton(
                  onClick = {
                    collapseSearch()
                    refreshAgentStore++
                    agentStore = true
                  },
                  modifier = Modifier.testTag("capability-search-agent-store"),
                ) {
                  Text(stringResource(R.string.agent_search_store))
                }
              }
            }
          }
        }
        if (hasConnectionElevator) {
          ElevatorCategoryBar(
            tabs = connectionTabs,
            activeId = effectiveConnectionActive,
            onSelect = { sectionId ->
              val targetIndex = connectionSectionStartIndices[sectionId] ?: return@ElevatorCategoryBar
              activeConnectionSection = sectionId
              connectionJumpTarget = sectionId
              connectionJumpJob?.cancel()
              connectionJumpJob = scope.launch {
                try {
                  listState.animateScrollToItem(targetIndex)
                } finally {
                  if (connectionJumpTarget == sectionId) {
                    connectionJumpTarget = null
                  }
                }
              }
            },
            modifier = Modifier
              .align(Alignment.TopCenter)
              .padding(top = headerTopPadding)
              .background(colors.background)
              .testTag("capability-connections-elevator-bar"),
            contentPadding = PaddingValues(horizontal = XopcDesignTokens.PagePaddingX, vertical = 4.dp),
          )
        }
        if (connections || agents) {
          val createLabel = stringResource(if (connections) R.string.connect_apps_create else R.string.automation_new_short)
          val createTag = if (connections) "capability-add-mcp" else "capability-chat-setup-agents"
          val mcpTitle = stringResource(R.string.capability_add_mcp)
          val agentPrompt = stringResource(R.string.capability_agent_setup_prompt)
          BottomActionSearchBar(
            label = stringResource(R.string.capability_search, stringResource(category.title)),
            expanded = searchOpen,
            query = query,
            onOpen = { searchOpen = true },
            onChange = ::updateQuery,
            onSubmit = ::collapseSearch,
            onCollapse = ::collapseSearch,
            onClose = ::closeSearch,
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
              Row(
                Modifier.padding(4.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically,
              ) {
                if (agents) {
                  TextButton(
                    onClick = {
                      closeSearch()
                      refreshAgentStore++
                      agentStore = true
                    },
                    modifier = Modifier
                      .height(ROOT_DOCK_CONTROL_HEIGHT - 8.dp)
                      .testTag("capability-open-agent-store"),
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
                    colors = ButtonDefaults.textButtonColors(contentColor = colors.onSurface),
                  ) {
                    Row(
                      horizontalArrangement = Arrangement.spacedBy(6.dp),
                      verticalAlignment = Alignment.CenterVertically,
                    ) {
                      ActionIcon(R.drawable.action_capabilities, size = 17.dp)
                      Text(
                        stringResource(R.string.agent_store_tab),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                      )
                    }
                  }
                }
                DockCreateButton(createLabel, createTag) {
                  collapseSearch()
                  if (connections) detail = CapabilityItem("mcp:setup", mcpTitle, group = "available")
                  else onSetupChat(agentPrompt, true)
                }
              }
            }
          }
        } else {
          PageBottomSearchBar(
            label = stringResource(R.string.capability_search, stringResource(category.title)),
            expanded = searchOpen,
            query = query,
            onOpen = { searchOpen = true },
            onChange = ::updateQuery,
            onCollapse = ::collapseSearch,
            onClose = ::closeSearch,
            openTag = "capability-open-search",
            inputTag = "capability-search",
            clearTag = "capability-search-clear",
            closeTag = "capability-search-close",
            modifier = Modifier.align(Alignment.BottomCenter),
          )
        }
      }
    }
  }
  detail?.let { row ->
    val chat = if (category == CapabilityCategory.Agents && row.group != "disabled") {
      { detail = null; onOpenAgent(row) }
    } else null
    XopcBottomSheet(XopcSheetPreset.Large, onDismissRequest = { detail = null }, containerColor = colors.surface) {
      CapabilitySettingsPanel(row.name, row.description, origin, icon = {
        CapabilityItemIcon(row, category, origin, me, agentAvatars, 44.dp)
      }, request = { body ->
        onPanel(category.key, if (category == CapabilityCategory.Connections) row.id else row.targetId ?: row.id, body)
      }, onChanged = {
        if (market) {
          refreshMarket++
          if (row.group == "available") { market = false; closeSearch() }
        }
        load(refresh = true)
      }, onChat = chat, onClose = { detail = null },
        onUseInChat = { prompt -> detail = null; onSetupChat(prompt, false) },
        isMcpSetup = row.id == "mcp:setup")
    }
  }
}

internal data class SkillStorePage(
  val items: List<CapabilityItem>,
  val categories: List<Pair<String, String>>,
  val totalPages: Int,
  val incomplete: Boolean,
)

internal fun mergeSkillStorePage(current: SkillStorePage?, incoming: SkillStorePage, page: Int): SkillStorePage {
  val seen = LinkedHashSet<String>()
  val merged = ArrayList<CapabilityItem>()
  if (page > 1 && current != null) {
    for (item in current.items) {
      if (seen.add(item.id)) merged += item
    }
  }
  for (item in incoming.items) {
    if (seen.add(item.id)) merged += item
  }
  val categories = incoming.categories.ifEmpty { current?.categories.orEmpty() }
  return SkillStorePage(
    items = merged,
    categories = categories,
    totalPages = incoming.totalPages,
    incomplete = if (page > 1 && current != null) current.incomplete || incoming.incomplete else incoming.incomplete,
  )
}

internal fun hasMoreSkillStorePages(incoming: SkillStorePage, page: Int): Boolean =
  incoming.items.isNotEmpty() && page < incoming.totalPages

private fun JSONObject.skillStorePage(): SkillStorePage {
  require(has("items"))
  return SkillStorePage(
    objects("items").map { row ->
      CapabilityItem(
        row.getString("id"),
        row.getString("name"),
        row.optString("description"),
        row.getString("group"),
        targetId = row.value("targetId"),
        iconUrl = row.value("iconUrl"),
        storeCategory = row.value("storeCategory"),
        storeCategoryLabel = row.value("storeCategoryLabel"),
      )
    },
    objects("categories").map { it.getString("id") to it.getString("label") },
    optInt("totalPages", 1), optBoolean("incomplete"),
  )
}

@Composable
private fun SkillLibrary(
  modifier: Modifier, catalog: CapabilityPage?, loading: Boolean, failed: Boolean, market: Boolean, revision: Int,
  onRefresh: () -> Unit, onPanel: suspend (String, String, JSONObject?) -> JSONObject,
  onSelect: (Boolean, Boolean) -> Unit, onOpen: (CapabilityItem) -> Unit, query: String, expanded: Boolean,
  onExpand: () -> Unit, onChange: (String) -> Unit, onClose: () -> Unit, onCollapse: () -> Unit, onCreate: (String) -> Unit,
) {
  val scope = rememberCoroutineScope()
  val context = LocalContext.current
  val colors = MaterialTheme.colorScheme
  val title = stringResource(R.string.skill_market_tab)
  val prompt = stringResource(R.string.capability_skill_setup_prompt)
  val list = remember { LazyListState() }
  var filter by remember(market) { mutableStateOf("") }
  var loadedPage by remember(market) { mutableStateOf(0) }
  var retry by remember { mutableStateOf(0) }
  var result by remember(market) { mutableStateOf<SkillStorePage?>(null) }
  var pending by remember(market) { mutableStateOf(market) }
  var loadingMore by remember(market) { mutableStateOf(false) }
  var error by remember(market) { mutableStateOf(false) }
  var loadMoreError by remember(market) { mutableStateOf(false) }
  var hasMore by remember(market) { mutableStateOf(false) }
  var marketGeneration by remember { mutableStateOf(0) }
  var loadMoreJob by remember { mutableStateOf<Job?>(null) }
  var saving by remember { mutableStateOf(false) }
  var undo by remember(market) { mutableStateOf<CapabilityItem?>(null) }
  val latestPanel by rememberUpdatedState(onPanel)
  LaunchedEffect(market, filter, query, retry, revision, title) {
    loadMoreJob?.cancel()
    loadMoreJob = null
    loadingMore = false
    loadMoreError = false
    marketGeneration++
    val generation = marketGeneration
    list.scrollToItem(0)
    if (!market) {
      loadedPage = 0
      hasMore = false
      return@LaunchedEffect
    }
    pending = true
    error = false
    hasMore = false
    try {
      if (query.isNotBlank()) delay(350)
      val values = JSONObject().put("category", filter).put("query", query.trim()).put("page", "1")
      val response = latestPanel("skills", "marketplace:browse", JSONObject().put("action", "browse").put("values", values))
      coroutineContext.ensureActive()
      if (generation != marketGeneration) return@LaunchedEffect
      val incoming = response.skillStorePage()
      result = mergeSkillStorePage(result, incoming, page = 1)
      loadedPage = 1
      hasMore = hasMoreSkillStorePages(incoming, page = 1)
    } catch (cancelled: CancellationException) {
      throw cancelled
    } catch (_: Exception) {
      if (generation == marketGeneration) error = true
    } finally {
      if (generation == marketGeneration) pending = false
    }
  }
  fun loadMore() {
    if (!market || !hasMore || pending || loadingMore || error) return
    val nextPage = loadedPage + 1
    val generation = marketGeneration
    val category = filter
    val search = query.trim()
    loadingMore = true
    loadMoreError = false
    loadMoreJob?.cancel()
    loadMoreJob = scope.launch {
      try {
        val values = JSONObject().put("category", category).put("query", search).put("page", nextPage.toString())
        val response = latestPanel("skills", "marketplace:browse", JSONObject().put("action", "browse").put("values", values))
        coroutineContext.ensureActive()
        if (generation != marketGeneration) return@launch
        val incoming = response.skillStorePage()
        result = mergeSkillStorePage(result, incoming, page = nextPage)
        loadedPage = nextPage
        hasMore = hasMoreSkillStorePages(incoming, page = nextPage)
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Exception) {
        if (generation == marketGeneration) loadMoreError = true
      } finally {
        if (generation == marketGeneration) loadingMore = false
      }
    }
  }
  LaunchedEffect(undo, loading, saving) {
    if (undo != null && !loading && !saving) {
      delay(5000)
      undo = null
    }
  }
  fun save(row: CapabilityItem, reverting: Boolean = false) {
    if (saving) return
    saving = true
    undo = null
    val enable = (row.group == "disabled") != reverting
    scope.launch {
      try {
        val values = JSONObject().put("enabled", enable.toString())
        latestPanel("skills", row.id, JSONObject().put("action", "save").put("values", values))
        if (!reverting) undo = row
        onRefresh()
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Exception) {
        xopcShowToast(context, R.string.skill_save_failed)
        onRefresh()
      } finally {
        saving = false
      }
    }
  }
  val busy = if (market) pending else loading && catalog == null
  val broken = if (market) error else failed
  val rows = if (market) result?.items.orEmpty() else catalog?.items.orEmpty().filter {
    listOf(it.name, it.id, it.description).any { text -> text.contains(query.trim(), ignoreCase = true) }
  }
  val currentLoadMore by rememberUpdatedState(::loadMore)
  LaunchedEffect(market, hasMore, pending, loadingMore, error, loadMoreError, rows.size) {
    if (!market || !hasMore || pending || loadingMore || error || loadMoreError) return@LaunchedEffect
    snapshotFlow {
      val layout = list.layoutInfo
      layout.totalItemsCount > 0 &&
        (layout.visibleItemsInfo.lastOrNull()?.index ?: -1) >= (layout.totalItemsCount - 3).coerceAtLeast(0)
    }.collect { nearEnd -> if (nearEnd) currentLoadMore() }
  }
  val headerTopPadding = LocalFloatingHeaderTopPadding.current
  val hasSearchChip = !expanded && query.isNotBlank()
  val allLabel = stringResource(R.string.connect_apps_tab_all)
  val isZh = LocalConfiguration.current.locales[0].language.startsWith("zh")
  val categories = result?.categories.orEmpty()
  val marketSections = if (market) {
    buildSkillStoreElevatorSections(
      items = rows,
      categories = categories,
      fallbackCategoryTitle = if (isZh) "其他" else "Other",
    )
  } else {
    emptyList()
  }
  val hasMarketElevator = market && !busy && !broken && marketSections.isNotEmpty()
  val hasLegacyCategoryRow = market && !busy && !broken && !hasMarketElevator && (categories.isNotEmpty() || filter.isNotEmpty())
  val marketSectionIds = marketSections.map { it.id }
  val marketElevatorTabs = marketSections.map { section ->
    ElevatorTab(
      id = section.id,
      title = section.title,
      testTag = "skill-market-tab-${section.id}",
    )
  }
  var activeMarketSection by remember(market) { mutableStateOf<String?>(null) }
  var marketJumpTarget by remember(market) { mutableStateOf<String?>(null) }
  var marketJumpJob by remember(market) { mutableStateOf<Job?>(null) }
  val marketSectionStartIndices = LinkedHashMap<String, Int>()
  if (hasMarketElevator && !busy && !broken) {
    var cursor = 0
    if (hasSearchChip) cursor++
    if (result?.incomplete == true) cursor++
    if (rows.isEmpty()) cursor++
    for (section in marketSections) {
      marketSectionStartIndices[section.id] = cursor
      cursor += 1 + section.items.size
    }
  }
  val effectiveMarketActive = activeMarketSection?.takeIf { it in marketSectionIds }
    ?: marketSectionIds.firstOrNull()
  LaunchedEffect(marketSectionIds) {
    if (activeMarketSection !in marketSectionIds) {
      activeMarketSection = marketSectionIds.firstOrNull()
    }
  }
  LaunchedEffect(hasMarketElevator, marketSectionIds, marketSectionStartIndices, list) {
    if (!hasMarketElevator) return@LaunchedEffect
    snapshotFlow {
      Triple(list.firstVisibleItemIndex, list.canScrollForward, list.canScrollBackward)
    }.collect { (firstVisible, canForward, canBackward) ->
      if (marketJumpTarget != null) return@collect
      val resolved = resolveElevatorActiveSection(
        orderedSectionIds = marketSectionIds,
        sectionStartIndices = marketSectionStartIndices,
        firstVisibleItemIndex = firstVisible,
        canScrollForward = canForward,
        canScrollBackward = canBackward,
      )
      if (resolved != null && resolved != activeMarketSection) {
        activeMarketSection = resolved
      }
    }
  }
  Box(modifier) {
    XopcPullToRefreshBox(isRefreshing = !market && loading && catalog != null,
      onRefresh = { if (market) retry++ else onRefresh() }, modifier = Modifier.fillMaxSize()) {
      LazyColumn(state = list, modifier = Modifier.fillMaxSize().testTag("capability-catalog-skills"),
        contentPadding = PaddingValues(
          start = 18.dp,
          end = 18.dp,
          top = if (hasMarketElevator) headerTopPadding + 46.dp else headerTopPadding + 4.dp,
          bottom = if (undo != null) 144.dp else 84.dp,
        ),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (hasSearchChip) item(key = "skills-active-search") {
          ActiveSearchChip(
            query = query,
            onEdit = onExpand,
            onClear = onClose,
          )
        }
        if (hasLegacyCategoryRow) item(key = "skills-market-categories") {
          LazyRow(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            items(listOf("" to allLabel) + categories) { (id, label) ->
              FilterChip(selected = filter == id, onClick = { filter = id }, label = { Text(label) })
            }
          }
        }
          if (busy) item { CapabilityListSkeleton() }
          if (!busy && (broken || market && result?.incomplete == true)) item {
            XopcInlineBanner(message = stringResource(if (broken) R.string.capability_load_failed else R.string.capability_partial),
              tone = XopcBannerTone.Warning, actionLabel = stringResource(R.string.capability_retry),
              onAction = { if (market) retry++ else onRefresh() })
            if (market && broken) TextButton(onClick = { onOpen(CapabilityItem("marketplace:search", title, group = "available")) }) {
              Text(stringResource(R.string.skill_search_store))
            }
          }
          if (!busy && !broken) {
            if (!market && rows.isNotEmpty()) item {
              Text(stringResource(R.string.skill_enabled) + " " + rows.count { it.group != "disabled" } + " / " + rows.size,
                style = MaterialTheme.typography.labelLarge, color = colors.onSurfaceVariant)
            }
            if (rows.isEmpty()) item {
              XopcEmptyState(message = stringResource(if (query.isBlank()) R.string.capability_empty else R.string.capability_no_matches),
                icon = R.drawable.action_search, modifier = Modifier.testTag("capability-empty"))
            }
            if (hasMarketElevator) {
              marketSections.forEach { section ->
                item(key = "skill-section-${section.id}") {
                  Text(
                    section.title,
                    style = MaterialTheme.typography.labelLarge,
                    color = colors.onSurfaceVariant,
                    modifier = Modifier.padding(top = 10.dp, bottom = 2.dp, start = 4.dp),
                  )
                }
                items(section.items, key = { it.id }) { row ->
                  CapabilityCard(row.name, row.description, modifier = Modifier.testTag("capability-row-${row.id}"),
                    onClick = if (saving) null else ({ undo = null; onOpen(row) }),
                    leading = { CapabilityLogo(row.iconUrl, catalog?.origin, row.name, CapabilityCategory.Skills.icon, 42.dp) }) {
                    Text(stringResource(if (row.group == "available") R.string.capability_action_install else R.string.capability_installed),
                      color = colors.primary, style = MaterialTheme.typography.labelLarge)
                  }
                }
              }
            } else {
              items(rows, key = { it.id }) { row ->
                CapabilityCard(row.name, row.description, modifier = Modifier.testTag("capability-row-${row.id}"),
                  onClick = if (saving) null else ({ undo = null; onOpen(row) }),
                  leading = { CapabilityLogo(row.iconUrl, catalog?.origin, row.name, CapabilityCategory.Skills.icon, 42.dp) }) {
                  if (market) Text(stringResource(if (row.group == "available") R.string.capability_action_install else R.string.capability_installed),
                    color = colors.primary, style = MaterialTheme.typography.labelLarge)
                  else XopcSwitch(checked = row.group != "disabled", onCheckedChange = { save(row) },
                    enabled = !saving && !loading, modifier = Modifier.testTag("skill-toggle-${row.id}"))
                }
              }
            }
            if (!market && (query.isNotBlank() || rows.isEmpty())) item {
              TextButton(onClick = { onSelect(true, true) }) { Text(stringResource(R.string.skill_search_store)) }
            }
            if (market && hasMore) item(key = "skill-market-footer") {
              Box(
                modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp).testTag("skill-market-load-more"),
                contentAlignment = Alignment.Center,
              ) {
                when {
                  loadingMore -> CircularProgressIndicator(
                    modifier = Modifier.size(20.dp),
                    strokeWidth = 2.dp,
                    color = colors.onSurfaceVariant,
                  )
                  loadMoreError -> TextButton(onClick = ::loadMore) {
                    Text(stringResource(R.string.capability_retry))
                  }
                  else -> Spacer(Modifier.height(32.dp))
                }
              }
            }
          }
        }
      }
    if (hasMarketElevator) {
      ElevatorCategoryBar(
        tabs = marketElevatorTabs,
        activeId = effectiveMarketActive,
        onSelect = { sectionId ->
          val targetIndex = marketSectionStartIndices[sectionId] ?: return@ElevatorCategoryBar
          activeMarketSection = sectionId
          marketJumpTarget = sectionId
          marketJumpJob?.cancel()
          marketJumpJob = scope.launch {
            try {
              list.animateScrollToItem(targetIndex)
            } finally {
              if (marketJumpTarget == sectionId) {
                marketJumpTarget = null
              }
            }
          }
        },
        modifier = Modifier
          .align(Alignment.TopCenter)
          .padding(top = headerTopPadding)
          .background(colors.background)
          .testTag("skill-market-elevator-bar"),
        contentPadding = PaddingValues(horizontal = 18.dp, vertical = 4.dp),
      )
    }
    undo?.let { row ->
      XopcUndoBar(
        message = row.name + " · " + stringResource(if (row.group == "disabled") R.string.skill_enabled else R.string.capability_disabled),
        undoLabel = stringResource(R.string.skill_undo),
        onUndo = { save(row, true) },
        enabled = !loading && !saving,
        modifier = Modifier
          .align(Alignment.BottomCenter)
          .padding(start = 16.dp, end = 16.dp, bottom = BOTTOM_SEARCH_CLEARANCE),
      )
    }
    BottomActionSearchBar(
      label = stringResource(if (market) R.string.skill_search_store else R.string.capability_search_installed_skills),
      expanded = expanded, query = query, onOpen = onExpand, onChange = onChange,
      onSubmit = onCollapse, onCollapse = onCollapse, onClose = onClose,
      searchButtonTag = "capability-open-search", inputTag = "capability-search",
      clearTag = "capability-search-clear", closeButtonTag = "capability-search-close",
      modifier = Modifier.align(Alignment.BottomCenter),
    ) {
      Surface(
        modifier = Modifier.height(ROOT_DOCK_CONTROL_HEIGHT),
        shape = CircleShape,
        color = floatingPillSurfaceColor(colors),
      ) {
        Row(
          Modifier.padding(4.dp),
          horizontalArrangement = Arrangement.spacedBy(4.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          if (!market) {
            TextButton(
              onClick = { onSelect(true, false) },
              modifier = Modifier
                .height(ROOT_DOCK_CONTROL_HEIGHT - 8.dp)
                .testTag("capability-add-skills"),
              contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
              colors = ButtonDefaults.textButtonColors(contentColor = colors.onSurface),
            ) {
              Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
              ) {
                ActionIcon(R.drawable.action_capabilities, size = 17.dp)
                Text(
                  title,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }
            }
          }
          DockCreateButton(stringResource(R.string.skill_create), "capability-chat-setup-skills") {
            onCollapse()
            onCreate(prompt)
          }
        }
      }
    }
  }
}

@Composable
internal fun CapabilityListSkeleton() {
  XopcListSkeleton(modifier = Modifier.testTag("capability-loading"), rows = 3)
}

@Composable
internal fun CapabilityCard(
  title: String, description: String, modifier: Modifier = Modifier, onClick: (() -> Unit)? = null,
  statusBadge: (@Composable () -> Unit)? = null,
  leading: @Composable () -> Unit, trailing: (@Composable () -> Unit)? = null,
) {
  val colors = MaterialTheme.colorScheme
  val press = if (onClick != null) Modifier
    .clickable(onClick = onClick)
    .pointerInput(Unit) { detectHorizontalDragGestures { change, _ -> change.consume() } }
  else Modifier
  Row(modifier.fillMaxWidth().heightIn(min = 76.dp).clip(themedCorners(18)).background(colors.surface)
    .then(press).padding(horizontal = 14.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(14.dp)) {
    leading()
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Text(title, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f, fill = false))
        statusBadge?.invoke()
      }
      if (description.isNotBlank()) Text(description, style = MaterialTheme.typography.bodySmall,
        color = colors.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
    trailing?.invoke()
  }
}

@Composable
private fun capabilityMatchedItems(kind: CapabilityCategory, page: CapabilityPage?, me: MeUiState, query: String):
  List<CapabilityItem> {
  val agent = me.agent?.takeIf { it.state == "ready" && kind == CapabilityCategory.Agents }
  val rows = page?.items.orEmpty().filterNot { it.id == agent?.agentId }.map { item ->
    if (kind != CapabilityCategory.Agents) item
    else {
      val profile = ConversationAgent(item.id, item.name, item.description)
      item.copy(name = agentDisplayName(profile), description = agentDisplayDescription(profile))
    }
  }
  val entries = if (agent == null) rows else listOf(CapabilityItem(
    agent.agentId, agent.displayName, stringResource(R.string.capability_assistant_description), "assistant", isAssistant = true,
  )) + rows
  val search = query.trim()
  return entries.filter { row ->
    search.isEmpty() || listOf(row.name, row.id, row.description, row.storeCategoryLabel.orEmpty()).any { it.contains(search, ignoreCase = true) }
  }
}

@Composable
private fun CapabilityItemIcon(item: CapabilityItem, category: CapabilityCategory, origin: String?,
  me: MeUiState, avatars: Map<String, Bitmap>, extent: Dp = 48.dp) {
  when {
    item.isAssistant -> AssistantAvatar(me.agentAvatar, me.agent?.appearance.orEmpty(), extent, active = false, loading = me.agentAvatarLoading)
    category == CapabilityCategory.Agents -> AgentAvatar(avatars[item.id], item.avatar.orEmpty(), item.id, extent, active = false)
    item.id == "mcp:setup" -> CapabilityLogo(null, origin, "", R.drawable.action_link, extent)
    else -> CapabilityLogo(item.iconUrl, origin,
      if (item.id == "marketplace:search") "" else item.name, category.icon, extent)
  }
}

@Composable
private fun capabilityLabel(zh: String, en: String) =
  if (LocalConfiguration.current.locales[0].language == "zh") zh else en

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ConversationMcpAction(conversationId: String, activeRun: Boolean,
  onPanel: suspend (String, String, JSONObject?) -> JSONObject) {
  val key = "conversation:$conversationId"
  val defaultTitle = stringResource(R.string.capability_mcp_continue)
  var ready by remember(conversationId) { mutableStateOf(false) }
  var card by remember(conversationId) { mutableStateOf<JSONObject?>(null) }
  var show by remember(conversationId) { mutableStateOf(false) }
  var revision by remember(conversationId) { mutableStateOf(0) }
  LaunchedEffect(conversationId, activeRun, revision) {
    if (activeRun) return@LaunchedEffect
    try {
      val payload = onPanel("connections", key, null)
      ready = payload.optBoolean("available")
      card = if (ready) payload.optJSONObject("inlineCard") else null
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      ready = false
      card = null
    }
  }
  val title = card?.value("title") ?: defaultTitle
  if (ready) {
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val colors = MaterialTheme.colorScheme
    val openPanel = { focus.clearFocus(); keyboard?.hide(); show = true }
    val inlineCard = card
    if (inlineCard != null) {
      val tone = inlineCard.value("tone")
      Row(
        Modifier.fillMaxWidth().padding(horizontal = 16.dp).padding(bottom = 6.dp)
          .clip(themedCorners(16)).background(colors.surfaceContainerLow)
          .padding(horizontal = 14.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        ActionIcon(
          if (tone == "success") R.drawable.action_check_circle else R.drawable.action_link,
          color = if (tone == "success") ai.xopc.mobile.theme.LocalStatusColors.current.success else colors.primary,
          contentDescription = null,
          size = 20.dp,
        )
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
          Text(inlineCard.value("title") ?: defaultTitle, style = MaterialTheme.typography.titleSmall,
            maxLines = 1, overflow = TextOverflow.Ellipsis)
          inlineCard.value("subtitle")?.let { subtitle ->
            Text(subtitle, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant,
              maxLines = 1, overflow = TextOverflow.Ellipsis)
          }
        }
        Button(onClick = openPanel, contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
          modifier = Modifier.testTag("chat-mcp-setup")) {
          Text(inlineCard.value("actionLabel") ?: defaultTitle, style = MaterialTheme.typography.labelLarge)
        }
      }
    } else {
      Box(Modifier.fillMaxWidth().padding(bottom = 6.dp), contentAlignment = Alignment.Center) {
        FilledTonalButton(onClick = openPanel, modifier = Modifier.testTag("chat-mcp-setup")) { Text(defaultTitle) }
      }
    }
  }
  if (show) {
    val close: () -> Unit = { show = false; revision++ }
    XopcBottomSheet(XopcSheetPreset.Large, onDismissRequest = close, containerColor = MaterialTheme.colorScheme.surface) {
      CapabilitySettingsPanel(title, "", null, icon = {
        CapabilityLogo(null, null, "", R.drawable.action_capabilities, 44.dp)
      }, request = { body -> onPanel("connections", key, body) }, onChanged = {}, onChat = null, onClose = close,
        onUseInChat = { close() }, isConversation = true)
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun LinkedMcpSetupSheet(name: String, serverUrl: String, origin: String?,
  request: suspend (JSONObject?) -> JSONObject, onClose: () -> Unit, onUseInChat: (String) -> Unit) {
  XopcBottomSheet(XopcSheetPreset.Large, onDismissRequest = onClose, containerColor = MaterialTheme.colorScheme.surface) {
    CapabilitySettingsPanel(stringResource(R.string.capability_add_mcp), "", origin,
      icon = { CapabilityLogo(null, origin, "", R.drawable.action_link, 44.dp) },
      request = request, onChanged = {}, onChat = null, onClose = onClose, onUseInChat = onUseInChat,
      isMcpSetup = true, initialFields = mapOf("id" to name, "target" to serverUrl, "url" to serverUrl))
  }
}

private fun JSONObject.objects(key: String): List<JSONObject> = optJSONArray(key)?.let { array ->
  (0 until array.length()).map { array.getJSONObject(it) }
}.orEmpty()

private fun JSONObject.value(key: String): String? = (opt(key) as? String)?.takeIf(String::isNotBlank)

private fun JSONObject.strings(key: String): List<String> = optJSONArray(key)?.let { array ->
  (0 until array.length()).mapNotNull { array.optString(it).takeIf(String::isNotBlank) }
}.orEmpty()

private fun safeHttpsUrl(raw: String?): String? = raw?.takeIf { value ->
  val uri = Uri.parse(value)
  uri.scheme == "https" && uri.host != null && uri.userInfo == null
}

@Composable
internal fun CapabilitySettingsPanel(name: String, summary: String, origin: String?, icon: @Composable () -> Unit,
  request: suspend (JSONObject?) -> JSONObject, onChanged: () -> Unit, onChat: (() -> Unit)?, onClose: () -> Unit,
  onUseInChat: ((String) -> Unit)? = null, isMcpSetup: Boolean = false, isConversation: Boolean = false,
  initialFields: Map<String, String> = emptyMap()) {
  val scope = rememberCoroutineScope()
  val browser = LocalUriHandler.current
  val keyboard = LocalSoftwareKeyboardController.current
  val focus = LocalFocusManager.current
  val requestFailure = capabilityLabel("暂时无法完成，请重试。", "Could not complete this action. Try again.")
  val waitingTooLong = capabilityLabel("等待时间过长，可以刷新状态或重新开始。", "This is taking longer than expected. Refresh or start again.")
  var panel by remember { mutableStateOf<JSONObject?>(null) }
  var values by remember { mutableStateOf(emptyMap<String, String>()) }
  var retainedValues by remember { mutableStateOf(emptyMap<String, String>()) }
  var requestRevision by remember { mutableStateOf(0) }
  var busy by remember { mutableStateOf(false) }
  var activeActionId by remember { mutableStateOf<String?>(null) }
  var errorMessage by remember { mutableStateOf<String?>(null) }
  var advanced by remember { mutableStateOf(false) }
  var detailsOpen by remember { mutableStateOf(false) }
  var openWhenReady by remember { mutableStateOf(false) }
  var openedUrl by remember { mutableStateOf<String?>(null) }
  var pollingNow by remember { mutableStateOf(false) }
  var confirm by remember { mutableStateOf<JSONObject?>(null) }

  fun authorizationUrl(value: JSONObject?): String? = value?.value("authorizationUrl")?.takeIf { raw ->
    val uri = Uri.parse(raw)
    uri.scheme == "https" && uri.host != null && uri.userInfo == null
  }

  suspend fun load(action: String? = null, polling: Boolean = false) {
    if (busy || (polling && pollingNow)) return
    if (polling) pollingNow = true
    if (!polling) {
      busy = true
      activeActionId = action
      errorMessage = null
      if (action?.startsWith("authorize") == true || action?.startsWith("status:") == true || action?.startsWith("status-server:") == true) {
        openWhenReady = true
        openedUrl = null
      }
    }
    val previous = values
    val revision = ++requestRevision
    val submitted = if (isMcpSetup) {
      panel?.objects("fields").orEmpty().filter { capabilityItemVisible(it, values) }
        .mapNotNull { field -> field.optString("id").takeIf(String::isNotBlank)?.let { id -> id to values[id].orEmpty() } }
        .toMap()
    } else values
    val priorPoll = panel?.value("pollAction")
    val priorFlow = panel?.value("flow")
    try {
      val result = request(action?.let {
        JSONObject().put("action", it).put("values", if (polling) JSONObject() else JSONObject(submitted)).apply {
          panel?.value("flow")?.let { flow -> put("flow", flow) }
          panel?.opt("revision")?.let { revision -> put("revision", revision) }
        }
      })
      if (revision != requestRevision || polling && (busy || panel?.value("pollAction") != action || panel?.value("flow") != priorFlow)) return
      val prefill = if (panel == null && action == null) initialFields else emptyMap()
      panel = result
      val resultActions = result.objects("actions")
      if (resultActions.any { it.optBoolean("dismiss") } && resultActions.none { it.value("id") == "add-another" }) {
        retainedValues = emptyMap()
      }
      values = result.objects("fields").associate { field ->
        val id = field.getString("id")
        id to ((if (polling) previous[id] else null)
          ?: (if (field.optBoolean("retain")) retainedValues[id] else null)
          ?: prefill[id]
          ?: if (field.value("type") == "secret") "" else field.optString("value", ""))
      }
      errorMessage = null
      val url = authorizationUrl(result)
      if ((openWhenReady || result.optBoolean("autoOpen")) && url != null && url != openedUrl) {
        openedUrl = url
        openWhenReady = false
        runCatching { browser.openUri(url) }.onFailure { errorMessage = requestFailure }
      }
      if (isMcpSetup) {
        if (result.value("tone") == "success" || (action == "save" && resultActions.any { it.optBoolean("dismiss") })) onChanged()
      } else if ((!polling && action != null && action != "search") ||
        (polling && priorPoll != null && result.value("pollAction") == null)) onChanged()
    } catch (cancelled: CancellationException) { throw cancelled }
    catch (error: Exception) {
      if (!polling) errorMessage = (error as? GatewayHttpException)?.detail ?: requestFailure
    }
    finally {
      if (polling) pollingNow = false
      else {
        busy = false
        activeActionId = null
      }
    }
  }

  LaunchedEffect(Unit) { load() }
  val pollAction = panel?.value("pollAction")
  val flow = panel?.value("flow")
  LifecycleEventEffect(Lifecycle.Event.ON_RESUME) {
    panel?.value("pollAction")?.let { action -> scope.launch { load(action, polling = true) } }
  }
  LaunchedEffect(pollAction, flow) {
    val action = pollAction ?: return@LaunchedEffect
    repeat(90) { attempt ->
      delay(if (attempt < 10) 1500 else 3000)
      if (panel?.value("pollAction") != action) return@LaunchedEffect
      load(action, polling = true)
    }
    if (panel?.value("pollAction") == action) errorMessage = waitingTooLong
  }
  fun perform(action: JSONObject) {
    if (busy) return
    focus.clearFocus()
    keyboard?.hide()
    if (action.optBoolean("dismiss")) onClose()
    else if (action.value("confirmation") != null && !action.optBoolean("inlineReview")) confirm = action
    else scope.launch { load(action.getString("id")) }
  }
  fun updateField(field: JSONObject, id: String, value: String) {
    values = values + (id to value)
    if (field.optBoolean("retain")) retainedValues = retainedValues + (id to value)
    if (field.value("presentation") == "segmented") {
      focus.clearFocus()
      keyboard?.hide()
      errorMessage = null
    }
  }
  val allFields = panel?.objects("fields").orEmpty().filter { capabilityItemVisible(it, values) }
  val allActions = panel?.objects("actions").orEmpty().filter { capabilityItemVisible(it, values) }
  val mainActions = allActions.filter { !it.optBoolean("advanced") }
  val hasAdvanced = allFields.any { it.optBoolean("advanced") } || allActions.any { it.optBoolean("advanced") }
  val authUrl = authorizationUrl(panel)
  val qrValue = panel?.value("qrUrl")
  var showQr by remember(authUrl) { mutableStateOf(false) }
  val qrOnly = if (authUrl == null) qrValue else null
  val results = panel?.objects("results").orEmpty()
  val steps = panel?.strings("steps").orEmpty()
  val visibleLinks = panel?.objects("links").orEmpty().filter { link ->
    capabilityItemVisible(link, values) && safeHttpsUrl(link.value("url")) != null && link.value("label") != null
  }
  val visibleCopyable = panel?.optJSONObject("copyable")?.takeIf { block ->
    capabilityItemVisible(block, values) && block.value("content") != null
  }
  val readyPrompt = panel?.value("chatPrompt")?.takeIf {
    pollAction == null && errorMessage == null && onUseInChat != null &&
      panel?.objects("fields").orEmpty().none { field ->
        val id = field.getString("id")
        val initial = if (field.value("type") == "secret") "" else field.optString("value", "")
        values[id].orEmpty() != initial
      }
  }
  val drawerHeight = Modifier.fillMaxHeight(.82f)
  val expiresAt = panel?.optLong("expiresAt") ?: 0L
  val primary = mainActions.firstOrNull()?.takeIf { readyPrompt == null && authUrl == null && qrOnly == null && pollAction == null }
  val cancel = mainActions.find { it.value("id") == "pair-cancel" }
  val initialLoading = panel == null && errorMessage == null
  val submitting = panel != null && busy
  val hasFooter = readyPrompt != null || authUrl != null || qrOnly != null || primary != null || cancel != null
  val motionAllowed = rememberMotionAllowed()
  val formAlpha by animateFloatAsState(
    targetValue = if (submitting) 0.58f else 1f,
    animationSpec = tween(durationMillis = if (motionAllowed) XopcMotionTokens.MicroMs else 0),
    label = "capability-panel-submitting-alpha",
  )
  val colors = MaterialTheme.colorScheme
  Column(Modifier.fillMaxWidth().then(drawerHeight)) {
    Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 12.dp),
      horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
      icon()
      Text(name, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge, maxLines = 2, overflow = TextOverflow.Ellipsis)
      if (onChat != null) {
        IconButton(onClick = onChat, modifier = Modifier.size(44.dp).background(MaterialTheme.colorScheme.primaryContainer, CircleShape)
          .testTag("capability-start-chat")) {
          ActionIcon(R.drawable.tab_conversations, contentDescription = stringResource(R.string.capability_start_chat))
        }
      }
      IconButton(onClick = onClose, modifier = Modifier.size(44.dp).background(MaterialTheme.colorScheme.surfaceContainer, CircleShape)
        .testTag("capability-panel-close")) {
        ActionIcon(R.drawable.action_close, contentDescription = stringResource(R.string.assistant_close))
      }
    }
    if (submitting && !hasFooter) {
      CapabilitySubmittingHairline(motionAllowed = motionAllowed)
    }
    Column(Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState())
      .padding(start = 20.dp, end = 20.dp, top = 8.dp, bottom = 16.dp),
      verticalArrangement = Arrangement.spacedBy(12.dp)) {
      val headline = panel?.value("headline")?.takeIf { it.trim() != name.trim() }
      val subtitle = panel?.value("subtitle")
      if (headline != null || subtitle != null) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
          headline?.let { Text(it, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold) }
          subtitle?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant) }
        }
      }
      val status = panel?.value("message")
      if (status != null || readyPrompt != null) Row(Modifier.fillMaxWidth().background(colors.surfaceContainerLow, themedCorners(16))
        .padding(horizontal = 14.dp, vertical = 12.dp).testTag("capability-panel-status"),
        horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
        if (panel?.value("tone") == "success" || readyPrompt != null) {
          ActionIcon(
            R.drawable.action_check_circle,
            color = ai.xopc.mobile.theme.LocalStatusColors.current.success,
            contentDescription = null,
            size = 18.dp,
          )
        } else if (pollAction != null) {
          XopcPulsingDot(colors.primary)
        }
        Text(status ?: capabilityLabel("可在对话中使用", "Ready to use in chat"),
          style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant)
      }
      else if (summary.isNotEmpty()) Text(summary, color = MaterialTheme.colorScheme.onSurfaceVariant)
      if (initialLoading) {
        XopcPanelSkeleton(modifier = Modifier.testTag("capability-panel-loading"))
      }
      errorMessage?.let {
        Text(it, color = MaterialTheme.colorScheme.error)
        if (panel == null) TextButton(onClick = { scope.launch { load() } }, enabled = !busy) {
          Text(capabilityLabel("重试", "Retry"))
        }
        if (pollAction != null) TextButton(onClick = { scope.launch { load(pollAction) } }, enabled = !busy) {
          Text(capabilityLabel("刷新状态", "Refresh status"))
        }
      }
      if (panel != null) {
        Column(
          modifier = Modifier.fillMaxWidth().alpha(formAlpha),
          verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
          if (steps.isNotEmpty()) CapabilityPanelSteps(steps)
          visibleCopyable?.let { CapabilityCopyableCard(it, busy) }
          if (visibleLinks.isNotEmpty()) CapabilityPanelLinks(visibleLinks, busy) { url ->
            runCatching { browser.openUri(url) }.onFailure { errorMessage = requestFailure }
          }
          panel?.value("reviewText")?.let { review ->
            Text(review, Modifier.fillMaxWidth().background(colors.surfaceContainerLow, themedCorners(16))
              .padding(14.dp).testTag("capability-panel-review-text"),
              style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace))
          }
          CapabilitySetupOptions(authUrl, panel?.value("deviceVerificationCode"), qrValue, expiresAt, busy,
            showQr, onToggleQr = { showQr = !showQr })
          if (!isMcpSetup) CapabilityPanelDetails(panel, detailsOpen, busy) {
            focus.clearFocus()
            keyboard?.hide()
            detailsOpen = !detailsOpen
          }
          for (field in allFields.filter { !it.optBoolean("advanced") }) {
            CapabilityInput(field, values, busy, { id, text -> updateField(field, id, text) },
              onSearch = { keyboard?.hide(); scope.launch { load("search") } })
          }
          if (isMcpSetup) CapabilityPanelDetails(panel, detailsOpen, busy) {
            focus.clearFocus()
            keyboard?.hide()
            detailsOpen = !detailsOpen
          }
          for (action in mainActions.filter { it != primary && it != cancel }) {
            CapabilityActionButton(
              action = action,
              primary = false,
              busy = busy,
              loading = submitting && activeActionId == action.getString("id"),
            ) { perform(action) }
          }
          for (result in results) {
            Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceContainer, themedCorners(14)).padding(12.dp),
              verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
              CapabilityLogo(result.value("iconUrl"), origin, result.optString("name"), R.drawable.action_task_list, 40.dp)
              Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(result.optString("name"), style = MaterialTheme.typography.titleSmall)
                result.value("summary")?.let { Text(it, style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis) }
                Text(result.optString("source"), style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
              }
              val action = result.optJSONObject("action")
              if (action != null) {
                val actionLoading = submitting && activeActionId == action.optString("id")
                TextButton(onClick = { perform(action) }, enabled = !busy,
                  modifier = Modifier.testTag("capability-panel-" + action.optString("id"))) {
                  if (actionLoading) {
                    CircularProgressIndicator(
                      modifier = Modifier.size(14.dp),
                      strokeWidth = 2.dp,
                      color = colors.primary,
                    )
                    Spacer(Modifier.size(6.dp))
                  }
                  Text(action.optString("label"))
                }
              } else Text(capabilityLabel("已安装", "Installed"), style = MaterialTheme.typography.labelSmall)
            }
          }
          if (hasAdvanced) {
            val label = panel?.value("advancedLabel") ?: capabilityLabel("更多选项", "More options")
            CapabilityDisclosure(
              label = label,
              expanded = advanced,
              testTag = "capability-panel-more",
              enabled = !busy,
              onToggle = {
                focus.clearFocus()
                keyboard?.hide()
                advanced = !advanced
              },
            ) {
              for (field in allFields.filter { it.optBoolean("advanced") }) {
                CapabilityInput(field, values, busy, { id, text -> updateField(field, id, text) })
              }
              for (action in allActions.filter { it.optBoolean("advanced") }) {
                CapabilityActionButton(
                  action = action,
                  primary = false,
                  busy = busy,
                  loading = submitting && activeActionId == action.getString("id"),
                ) { perform(action) }
              }
            }
          }
        }
      }
    }
    if (initialLoading) {
      XopcPanelFooterSkeleton()
    } else if (hasFooter) {
      if (submitting) {
        CapabilitySubmittingHairline(motionAllowed = motionAllowed)
      } else {
        HorizontalDivider(color = colors.outlineVariant.copy(alpha = .5f))
      }
      Column(Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = 10.dp, bottom = 8.dp)) {
        when {
          readyPrompt != null -> Button(onClick = {
            focus.clearFocus()
            keyboard?.hide()
            onUseInChat?.invoke(readyPrompt)
          }, enabled = !busy, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)
            .testTag("capability-use-in-chat")) {
            Text(if (isConversation) capabilityLabel("返回对话", "Back to chat") else capabilityLabel("通过对话使用", "Use in chat"))
          }
          authUrl != null -> Button(onClick = {
            runCatching { browser.openUri(authUrl) }.onSuccess { openedUrl = authUrl }
              .onFailure { errorMessage = requestFailure }
          }, enabled = !busy, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)
            .testTag("capability-panel-open-authorization")) {
            Text(when {
              openedUrl == authUrl -> capabilityLabel("重新打开授权页", "Reopen authorization")
              panel?.value("deviceVerificationCode") != null -> capabilityLabel("打开验证页", "Open verification page")
              else -> capabilityLabel("前往授权", "Open authorization")
            })
          }
          qrOnly != null -> CapabilityQrSaveButton(qrOnly, expiresAt, busy, primary = true)
          primary != null -> CapabilityActionButton(
            action = primary,
            primary = true,
            busy = busy,
            loading = submitting && (activeActionId == null || activeActionId == primary.getString("id")),
          ) { perform(primary) }
        }
        if (cancel != null && cancel != primary) {
          CapabilityActionButton(
            action = cancel,
            primary = false,
            busy = busy,
            loading = submitting && activeActionId == cancel.getString("id"),
          ) { perform(cancel) }
        }
      }
    }
  }
  confirm?.let { action ->
    XopcConfirmDialog(
      onDismiss = { confirm = null },
      onConfirm = { confirm = null; scope.launch { load(action.getString("id")) } },
      title = action.getString("label"),
      message = action.optString("confirmation"),
      confirmLabel = capabilityLabel("确认", "Confirm"),
      cancelLabel = capabilityLabel("取消", "Cancel"),
      destructive = isDestructiveCapabilityAction(action),
    )
  }
}

@Composable
private fun CapabilityDisclosure(
  label: String,
  expanded: Boolean,
  testTag: String,
  enabled: Boolean,
  onToggle: () -> Unit,
  content: @Composable () -> Unit,
) {
  val colors = MaterialTheme.colorScheme
  Column(Modifier.fillMaxWidth().clip(themedCorners(14)).background(colors.surfaceContainerLow)) {
    Row(
      Modifier.fillMaxWidth().heightIn(min = 44.dp).testTag(testTag)
        .clickable(enabled = enabled, role = Role.Button, onClick = onToggle)
        .padding(horizontal = 14.dp, vertical = 10.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Text(
        label,
        Modifier.weight(1f),
        style = MaterialTheme.typography.bodyMedium,
        fontWeight = FontWeight.Medium,
        color = colors.onSurface,
      )
      ActionIcon(
        if (expanded) R.drawable.action_chevron_down else R.drawable.action_chevron_right,
        color = colors.onSurfaceVariant,
        contentDescription = null,
        size = 14.dp,
      )
    }
    if (expanded) {
      Column(Modifier.padding(start = 14.dp, end = 14.dp, top = 2.dp, bottom = 14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        content()
      }
    }
  }
}

@Composable
private fun CapabilityPanelDetails(panel: JSONObject?, open: Boolean, busy: Boolean, onToggle: () -> Unit) {
  val details = panel?.value("details") ?: return
  CapabilityDisclosure(
    label = panel.value("detailsLabel") ?: capabilityLabel("查看详情", "View details"),
    expanded = open,
    testTag = "capability-panel-review-details",
    enabled = !busy,
    onToggle = onToggle,
  ) {
    Text(details, color = MaterialTheme.colorScheme.onSurfaceVariant, style = MaterialTheme.typography.bodySmall)
  }
}

@Composable
private fun CapabilitySetupOptions(authorizationUrl: String?, userCode: String?, qrValue: String?,
  expiresAt: Long, busy: Boolean, showQr: Boolean, onToggleQr: () -> Unit) {
  val context = LocalContext.current
  val colors = MaterialTheme.colorScheme
  val card = themedCorners(16)
  if (authorizationUrl != null && userCode != null) {
    Row(Modifier.fillMaxWidth().background(colors.surfaceContainerLow, card)
      .padding(horizontal = 14.dp, vertical = 8.dp),
      horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Text(capabilityLabel("验证码", "Verification code"), style = MaterialTheme.typography.labelMedium, color = colors.onSurfaceVariant)
        Text(userCode, style = MaterialTheme.typography.titleMedium, fontFamily = FontFamily.Monospace)
      }
      FilledTonalButton(onClick = {
        copySensitiveClip(context, userCode)
      }, enabled = !busy, modifier = Modifier.heightIn(min = 44.dp)) {
        ActionIcon(R.drawable.message_copy, contentDescription = null, size = 16.dp)
        Spacer(Modifier.size(6.dp))
        Text(capabilityLabel("复制", "Copy"))
      }
    }
  }
  if (authorizationUrl != null && qrValue != null) {
    TextButton(onClick = onToggleQr, enabled = !busy,
      modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp).background(colors.surfaceContainerLow, card)
        .testTag("capability-panel-other-methods")) {
      Text(if (showQr) capabilityLabel("收起二维码", "Hide QR code") else capabilityLabel("其他方式", "Other ways"),
        Modifier.weight(1f))
      ActionIcon(R.drawable.action_chevron_down, contentDescription = null, size = 16.dp,
        modifier = Modifier.rotate(if (showQr) 180f else 0f))
    }
  }
  if (qrValue != null && (authorizationUrl == null || showQr)) {
    val qr = remember(qrValue) { runCatching { shareQrBitmap(qrValue, size = 512, margin = 4) }.getOrNull() }
    if (qr != null) Column(Modifier.fillMaxWidth().background(colors.surfaceContainerLow, card).padding(16.dp),
      horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Image(qr.asImageBitmap(), capabilityLabel("授权二维码", "Authorization QR code"),
        Modifier.size(188.dp).clip(themedCorners(16)).background(Color.White).padding(4.dp).testTag("capability-panel-qr"))
      Text(capabilityLabel("从扫一扫的相册入口选图，或用另一台设备扫码。",
        "Select the saved image if the scanner supports Photos, or scan with another device."),
        style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant, textAlign = TextAlign.Center)
      if (authorizationUrl != null) CapabilityQrSaveButton(qrValue, expiresAt, busy, primary = false)
    }
  }
}

@Composable
private fun CapabilityQrSaveButton(qrValue: String, expiresAt: Long, busy: Boolean, primary: Boolean) {
  val context = LocalContext.current
  val scope = rememberCoroutineScope()
  var saving by remember(qrValue) { mutableStateOf(false) }
  var saveMessage by remember(qrValue) { mutableStateOf<Pair<Boolean, String>?>(null) }
  val expired = capabilityLabel("二维码已过期，请刷新状态。", "The QR code expired. Refresh its status.")
  val failure = capabilityLabel("未能保存二维码，请检查相册权限后重试。", "Could not save the QR code. Check photo access and try again.")
  val saved = capabilityLabel("已保存到相册。", "Saved to Photos.")
  fun save() {
    if (saving) return
    if (expiresAt > 0 && System.currentTimeMillis() >= expiresAt) {
      saveMessage = false to expired
      return
    }
    saving = true
    scope.launch {
      try {
        withContext(Dispatchers.IO) { saveCapabilityQr(context, shareQrBitmap(qrValue, size = 512, margin = 4)) }
        saveMessage = true to saved
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Exception) {
        saveMessage = false to failure
      } finally {
        saving = false
      }
    }
  }
  val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
    if (granted) save() else saveMessage = false to failure
  }
  Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
    val saveLabel = if (saving) capabilityLabel("正在保存…", "Saving…") else capabilityLabel("保存二维码", "Save QR code")
    val modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("capability-panel-save-qr")
    val onSave = {
      if (Build.VERSION.SDK_INT < 29 && ContextCompat.checkSelfPermission(context, Manifest.permission.WRITE_EXTERNAL_STORAGE)
        != PackageManager.PERMISSION_GRANTED) permission.launch(Manifest.permission.WRITE_EXTERNAL_STORAGE)
      else save()
    }
    if (primary) Button(onClick = onSave, enabled = !busy && !saving, modifier = modifier) { Text(saveLabel) }
    else TextButton(onClick = onSave, enabled = !busy && !saving, modifier = modifier) { Text(saveLabel) }
    saveMessage?.let { (success, message) ->
      Text(message, color = if (success) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.error)
    }
  }
}

private fun saveCapabilityQr(context: Context, qr: Bitmap) {
  val resolver = context.contentResolver
  val values = ContentValues().apply {
    put(MediaStore.Images.Media.DISPLAY_NAME, "xopc-qr-${System.currentTimeMillis()}.png")
    put(MediaStore.Images.Media.MIME_TYPE, "image/png")
    if (Build.VERSION.SDK_INT >= 29) {
      put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES)
      put(MediaStore.Images.Media.IS_PENDING, 1)
    }
  }
  val destination = checkNotNull(resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values))
  try {
    checkNotNull(resolver.openOutputStream(destination)).use { check(qr.compress(Bitmap.CompressFormat.PNG, 100, it)) }
    if (Build.VERSION.SDK_INT >= 29) {
      val complete = ContentValues().apply { put(MediaStore.Images.Media.IS_PENDING, 0) }
      check(resolver.update(destination, complete, null, null) == 1)
    }
  } catch (error: Exception) {
    runCatching { resolver.delete(destination, null, null) }
    throw error
  }
}

@Composable
private fun CapabilitySubmittingHairline(motionAllowed: Boolean) {
  val colors = MaterialTheme.colorScheme
  val modifier = Modifier.fillMaxWidth().height(2.dp)
  if (motionAllowed) {
    LinearProgressIndicator(
      modifier = modifier,
      color = colors.primary,
      trackColor = colors.outlineVariant.copy(alpha = 0.25f),
    )
  } else {
    LinearProgressIndicator(
      progress = { 1f },
      modifier = modifier,
      color = colors.primary.copy(alpha = 0.65f),
      trackColor = colors.outlineVariant.copy(alpha = 0.25f),
    )
  }
}

private fun isDestructiveCapabilityAction(action: JSONObject): Boolean {
  val id = action.optString("id")
  return action.optBoolean("destructive", false) || id == "remove" || id.startsWith("disconnect:")
}

@Composable
private fun CapabilityActionButton(
  action: JSONObject,
  primary: Boolean,
  busy: Boolean,
  loading: Boolean = false,
  onClick: () -> Unit,
) {
  val colors = MaterialTheme.colorScheme
  val destructive = isDestructiveCapabilityAction(action)
  val modifier = Modifier.fillMaxWidth().heightIn(min = if (primary) 48.dp else 44.dp)
    .testTag("capability-panel-" + action.getString("id"))
  if (primary) {
    val container = if (destructive) colors.error else colors.primary
    val content = if (destructive) colors.onError else colors.onPrimary
    val buttonColors = if (loading) {
      ButtonDefaults.buttonColors(
        containerColor = container,
        contentColor = content,
        disabledContainerColor = container.copy(alpha = 0.84f),
        disabledContentColor = content,
      )
    } else {
      ButtonDefaults.buttonColors(
        containerColor = container,
        contentColor = content,
      )
    }
    Button(onClick = onClick, modifier = modifier, enabled = !busy, colors = buttonColors) {
      if (loading) {
        CircularProgressIndicator(
          modifier = Modifier.size(16.dp),
          strokeWidth = 2.dp,
          color = content,
        )
        Spacer(Modifier.size(8.dp))
      }
      Text(action.getString("label"))
    }
  } else if (action.value("id") == "pair-cancel") {
    TextButton(onClick = onClick, modifier = modifier, enabled = !busy) {
      if (loading) {
        CircularProgressIndicator(
          modifier = Modifier.size(15.dp),
          strokeWidth = 2.dp,
          color = colors.onSurfaceVariant,
        )
        Spacer(Modifier.size(8.dp))
      }
      Text(action.getString("label"), color = colors.onSurfaceVariant)
    }
  } else {
    val statusColors = ai.xopc.mobile.theme.LocalStatusColors.current
    val container = if (destructive) statusColors.dangerSoft else colors.primaryContainer
    val content = if (destructive) colors.error else colors.primary
    val buttonColors = if (loading) {
      ButtonDefaults.filledTonalButtonColors(
        containerColor = container,
        contentColor = content,
        disabledContainerColor = container.copy(alpha = 0.84f),
        disabledContentColor = content,
      )
    } else {
      ButtonDefaults.filledTonalButtonColors(
        containerColor = container,
        contentColor = content,
      )
    }
    FilledTonalButton(
      onClick = onClick,
      modifier = modifier,
      enabled = !busy,
      shape = themedCorners(XopcDesignTokens.RadiusSm),
      colors = buttonColors,
    ) {
      if (loading) {
        CircularProgressIndicator(
          modifier = Modifier.size(15.dp),
          strokeWidth = 2.dp,
          color = content,
        )
        Spacer(Modifier.size(8.dp))
      }
      Text(action.getString("label"), fontWeight = FontWeight.Medium, textAlign = TextAlign.Center)
    }
  }
}

@Composable
private fun CapabilityPanelSteps(steps: List<String>) {
  val colors = MaterialTheme.colorScheme
  Column(Modifier.fillMaxWidth().background(colors.surfaceContainerLow, themedCorners(16))
    .padding(14.dp).testTag("capability-panel-steps"),
    verticalArrangement = Arrangement.spacedBy(8.dp)) {
    steps.forEachIndexed { index, step ->
      Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.Top) {
        if (steps.size > 1) {
          Text("${index + 1}.", style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, color = colors.primary)
        }
        Text(step, Modifier.weight(1f), style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
      }
    }
  }
}

@Composable
private fun CapabilityCopyableCard(block: JSONObject, busy: Boolean) {
  val context = LocalContext.current
  val colors = MaterialTheme.colorScheme
  val label = block.value("label").orEmpty()
  val content = block.value("content").orEmpty()
  val note = block.value("note")
  var copied by remember(content) { mutableStateOf(false) }
  Column(Modifier.fillMaxWidth().background(colors.surfaceContainerLow, themedCorners(16))
    .padding(14.dp).testTag("capability-panel-copyable"),
    verticalArrangement = Arrangement.spacedBy(8.dp)) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
      Text(label, Modifier.weight(1f), style = MaterialTheme.typography.labelLarge, color = colors.onSurface)
      FilledTonalButton(onClick = {
        copySensitiveClip(context, content)
        copied = true
      }, enabled = !busy, modifier = Modifier.heightIn(min = 38.dp).testTag("capability-panel-copy-block")) {
        ActionIcon(if (copied) R.drawable.action_check_circle else R.drawable.message_copy, contentDescription = null, size = 15.dp)
        Spacer(Modifier.size(6.dp))
        Text(if (copied) capabilityLabel("已复制", "Copied") else capabilityLabel("复制", "Copy"))
      }
    }
    Box(Modifier.fillMaxWidth().heightIn(max = 140.dp).background(colors.surfaceContainer, themedCorners(12))
      .verticalScroll(rememberScrollState()).padding(10.dp)) {
      Text(content, style = MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace), color = colors.onSurface)
    }
    if (note != null) {
      Text(note, style = MaterialTheme.typography.bodySmall, color = colors.onSurfaceVariant)
    }
  }
}

private fun copySensitiveClip(context: Context, text: String) {
  val clip = ClipData.newPlainText("", text)
  val sensitiveExtra = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
    ClipDescription.EXTRA_IS_SENSITIVE
  } else {
    "android.content.extra.IS_SENSITIVE"
  }
  clip.description.extras = PersistableBundle().apply { putBoolean(sensitiveExtra, true) }
  context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(clip)
}

@Composable
private fun CapabilityPanelLinks(links: List<JSONObject>, busy: Boolean, onOpen: (String) -> Unit) {
  val colors = MaterialTheme.colorScheme
  Column(Modifier.fillMaxWidth().testTag("capability-panel-links"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
    for (link in links) {
      val label = link.value("label") ?: continue
      val url = safeHttpsUrl(link.value("url")) ?: continue
      Row(Modifier.fillMaxWidth().heightIn(min = 44.dp).clip(themedCorners(14))
        .background(colors.surfaceContainerLow).clickable(enabled = !busy, role = Role.Button) { onOpen(url) }
        .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Text(label, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = colors.primary)
        ActionIcon(R.drawable.action_chevron_right, color = colors.primary, contentDescription = null, size = 14.dp)
      }
    }
  }
}

@Composable
private fun CapabilityInput(field: JSONObject, values: Map<String, String>, busy: Boolean,
  onChange: (String, String) -> Unit, onSearch: () -> Unit = {}) {
      val id = field.getString("id")
      val rawLabel = field.getString("label")
      val required = field.optBoolean("required")
      val label = if (required) "$rawLabel *" else rawLabel
      val description = field.value("description")
      val format = field.value("format")
      val isJson = format == "json" || id == "mcp-json"
      val isUrl = format == "url" || id == "url" || id == "target"
      val isCode = format == "code" || isJson || isUrl || id in setOf("mcp-json", "target", "url", "command", "args", "cwd")
      val pasteable = field.optBoolean("pasteable")
      val clipboard = LocalContext.current.getSystemService(ClipboardManager::class.java)
      val value = values[id].orEmpty()
      val change: (String) -> Unit = { onChange(id, it) }
      Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
      when (field.getString("type")) {
        "list" -> {
          val groups = value.lineSequence().map(String::trim).filter(String::isNotEmpty).distinct().toList()
          var pending by remember(id, value) { mutableStateOf("") }
          val removeLabel = capabilityLabel("移除", "Remove")
          val addLabel = field.value("addLabel") ?: capabilityLabel("添加项目", "Add item")
          val addGroup = {
            val item = pending.trim()
            if (item.isNotEmpty() && item.none { it == ',' || it == '\n' || it == '\r' }) {
              if (item !in groups) change((groups + item).joinToString("\n"))
              pending = ""
            }
          }
          Column(Modifier.fillMaxWidth().testTag("capability-field-$id"), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(label, style = MaterialTheme.typography.labelLarge)
            for (group in groups) {
              Row(verticalAlignment = Alignment.CenterVertically) {
                Text(group, Modifier.weight(1f))
                TextButton(onClick = { change(groups.filterNot { it == group }.joinToString("\n")) }, enabled = !busy,
                  modifier = Modifier.semantics { contentDescription = "$removeLabel $group" }) {
                  Text(removeLabel)
                }
              }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
              TextField(pending, { pending = it.take(160) }, Modifier.weight(1f), singleLine = true, enabled = !busy,
                placeholder = { Text(field.optString("hint")) }, keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { addGroup() }))
              TextButton(onClick = addGroup, enabled = !busy && pending.isNotBlank()) { Text(addLabel) }
            }
          }
        }
        "toggle" -> Row(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceContainer, themedCorners(14))
          .padding(horizontal = 14.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
          Text(rawLabel, Modifier.weight(1f))
          XopcSwitch(checked = value == "true", onCheckedChange = { change(it.toString()) }, enabled = !busy,
            modifier = Modifier.semantics { contentDescription = rawLabel }.testTag("capability-field-$id"))
        }
        "headers" -> Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
          Text(label, style = MaterialTheme.typography.labelLarge)
          CapabilityKeyValueEditor(field, id, value, busy, change)
        }
        "select" -> {
          val options = field.objects("options")
          var open by remember(id) { mutableStateOf(false) }
          if (field.value("presentation") == "segmented") {
            CapabilityModeSelector(id, rawLabel, options, value, busy, change)
          } else Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.surfaceContainer, themedCorners(14)).padding(12.dp)) {
            Text(label, style = MaterialTheme.typography.labelLarge)
            Box {
              TextButton(onClick = { open = true }, enabled = !busy,
                modifier = Modifier.testTag("capability-field-$id")) {
                Text(options.firstOrNull { it.optString("id") == value }?.optString("label") ?: rawLabel)
              }
              XopcDropdownMenu(open, onDismissRequest = { open = false }) {
                options.forEach { option ->
                  DropdownMenuItem(text = { Text(option.optString("label")) },
                    onClick = { change(option.getString("id")); open = false })
                }
              }
            }
          }
        }
        else -> TextField(value, change,
          Modifier.fillMaxWidth().testTag("capability-field-$id"), enabled = !busy,
          label = { Text(label) }, placeholder = field.value("hint")?.let { hint -> { Text(hint) } },
          trailingIcon = if (pasteable) ({
            TextButton(
              onClick = {
                val clip = clipboard?.primaryClip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.text?.toString()?.trim()
                if (!clip.isNullOrEmpty()) change(clip)
              },
              enabled = !busy,
              modifier = Modifier.testTag("capability-paste-$id"),
            ) { Text(capabilityLabel("粘贴", "Paste")) }
          }) else null,
          shape = themedCorners(14),
          colors = TextFieldDefaults.colors(focusedIndicatorColor = androidx.compose.ui.graphics.Color.Transparent,
            unfocusedIndicatorColor = androidx.compose.ui.graphics.Color.Transparent,
            disabledIndicatorColor = androidx.compose.ui.graphics.Color.Transparent),
          keyboardOptions = KeyboardOptions(
            keyboardType = when {
              isUrl -> KeyboardType.Uri
              field.value("type") == "secret" -> KeyboardType.Password
              else -> KeyboardType.Text
            },
            autoCorrectEnabled = !isCode && field.value("type") != "secret",
            imeAction = if (id == "query") ImeAction.Search else ImeAction.Default),
          keyboardActions = KeyboardActions(onSearch = { onSearch() }),
          singleLine = field.value("type") != "multiline",
          minLines = when { isJson -> 5; id == "target" -> 2; else -> 1 },
          maxLines = when { isJson -> 9; id == "target" -> 5; id == "args" -> 6; else -> Int.MAX_VALUE },
          textStyle = if (isJson) MaterialTheme.typography.bodySmall.copy(fontFamily = FontFamily.Monospace)
            else MaterialTheme.typography.bodyLarge,
          visualTransformation = if (field.value("type") == "secret") PasswordVisualTransformation()
            else VisualTransformation.None)
      }
      if (description != null) {
        Text(description, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.padding(horizontal = 4.dp))
      }
      }
}

private fun capabilityItemVisible(item: JSONObject, values: Map<String, String>): Boolean {
  val condition = item.optJSONObject("visibleWhen") ?: return true
  return values[condition.getString("field")].orEmpty() == condition.getString("value")
}

@Composable
private fun CapabilityModeSelector(id: String, label: String, options: List<JSONObject>, value: String,
  busy: Boolean, onChange: (String) -> Unit) {
  val colors = MaterialTheme.colorScheme
  Row(Modifier.fillMaxWidth().background(colors.surfaceContainer, themedCorners(14)).padding(4.dp)
    .selectableGroup().semantics { contentDescription = label }.testTag("capability-field-$id"),
    horizontalArrangement = Arrangement.spacedBy(4.dp)) {
    for (option in options) {
      val key = option.getString("id")
      val selected = value == key
      Box(Modifier.weight(1f).heightIn(min = 44.dp).clip(themedCorners(10))
        .background(if (selected) colors.surface else Color.Transparent)
        .selectable(selected, enabled = !busy, role = Role.Tab, onClick = { onChange(key) })
        .testTag("capability-option-$key"),
        contentAlignment = Alignment.Center) {
        Text(option.getString("label"), Modifier.padding(horizontal = 4.dp, vertical = 6.dp),
          color = if (selected) colors.primary else colors.onSurfaceVariant,
          style = MaterialTheme.typography.labelLarge, textAlign = TextAlign.Center)
      }
    }
  }
}

@Composable
private fun CapabilityKeyValueEditor(field: JSONObject, id: String, encoded: String, busy: Boolean, onChange: (String) -> Unit) {
  val rows = remember(encoded) {
    val input = runCatching { JSONArray(encoded) }.getOrNull()
    List(input?.length() ?: 0) { index ->
      val row = input?.optJSONArray(index)
      row?.optString(0).orEmpty() to row?.optString(1).orEmpty()
    }.ifEmpty { listOf("" to "") }
  }
  fun update(next: List<Pair<String, String>>) {
    onChange(JSONArray(next.map { (name, value) -> JSONArray(listOf(name, value)) }).toString())
  }
  val environment = id == "mcp-env"
  val prefix = if (environment) "mcp-env" else "mcp-header"
  val nameLabel = field.value("keyLabel") ?: if (environment) capabilityLabel("变量名", "Variable name") else capabilityLabel("请求头名称", "Header name")
  val valueLabel = field.value("valueLabel") ?: if (environment) capabilityLabel("变量值", "Variable value") else capabilityLabel("请求头值", "Header value")
  val keyPlaceholder = field.value("keyPlaceholder") ?: if (environment) "API_KEY" else "X-API-Key"
  val addLabel = field.value("addLabel") ?: if (environment) capabilityLabel("添加变量", "Add variable") else capabilityLabel("添加请求头", "Add header")
  val maxItems = field.optInt("maxItems", if (environment) 32 else 16).coerceAtLeast(1)
  val removeLabel = if (environment) capabilityLabel("移除变量", "Remove variable") else capabilityLabel("移除请求头", "Remove header")
  Column(Modifier.fillMaxWidth().testTag("capability-field-$id"), verticalArrangement = Arrangement.spacedBy(10.dp)) {
    rows.forEachIndexed { index, (name, value) ->
      Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.Top) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
          val fieldColors = TextFieldDefaults.colors(focusedIndicatorColor = Color.Transparent,
            unfocusedIndicatorColor = Color.Transparent, disabledIndicatorColor = Color.Transparent)
          TextField(name, { text -> update(rows.toMutableList().apply { this[index] = text to value }) },
            Modifier.fillMaxWidth().testTag("$prefix-name-$index"), enabled = !busy,
            label = { Text(nameLabel) }, placeholder = { Text(keyPlaceholder) }, singleLine = true,
            shape = themedCorners(12), colors = fieldColors, keyboardOptions = KeyboardOptions(autoCorrectEnabled = false))
          TextField(value, { text -> update(rows.toMutableList().apply { this[index] = name to text }) },
            Modifier.fillMaxWidth().testTag("$prefix-value-$index"), enabled = !busy,
            label = { Text(valueLabel) }, singleLine = true, visualTransformation = PasswordVisualTransformation(),
            shape = themedCorners(12), colors = fieldColors, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
        }
        if (rows.size > 1) {
          IconButton(onClick = { update(rows.filterIndexed { rowIndex, _ -> rowIndex != index }) }, enabled = !busy) {
            ActionIcon(R.drawable.action_close, contentDescription = removeLabel, size = 16.dp)
          }
        }
      }
    }
    if (rows.size < maxItems) {
      TextButton(onClick = { update(rows + ("" to "")) }, enabled = !busy) {
        ActionIcon(R.drawable.action_add, color = MaterialTheme.colorScheme.primary, contentDescription = null, size = 16.dp)
        Spacer(Modifier.size(6.dp))
        Text(addLabel)
      }
    }
  }
}
