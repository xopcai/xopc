package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.CapabilityItem
import ai.xopc.mobile.gateway.ConnectedDevice
import ai.xopc.mobile.gateway.DeviceCapability
import ai.xopc.mobile.gateway.DeviceConnections
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import androidx.activity.compose.BackHandler
import androidx.annotation.DrawableRes
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import org.json.JSONObject

internal data class SidebarCapabilityTile(
  val id: String,
  val name: String,
  val iconUrl: String?,
  val origin: String?,
  @param:DrawableRes val fallbackIcon: Int,
  val preferFallbackIcon: Boolean = false,
)

internal enum class ConnectAppCapabilityState {
  Attention,
  Disabled,
  Ready,
  Configured,
  Available,
}

internal fun classifyConnectAppCapability(
  item: CapabilityItem,
  category: CapabilityCategory,
): ConnectAppCapabilityState {
  val status = effectiveCapabilityStatus(item, category)
  return when {
    status == "disabled" || item.group == "disabled" ->
      ConnectAppCapabilityState.Disabled
    status == "auth_expired" || status == "device_offline" || item.group == "attention" ->
      ConnectAppCapabilityState.Attention
    status == "ready" ->
      ConnectAppCapabilityState.Ready
    item.group == "configured" ->
      ConnectAppCapabilityState.Configured
    item.group == "connected" || item.group == "installed" ->
      ConnectAppCapabilityState.Ready
    else ->
      ConnectAppCapabilityState.Available
  }
}

internal data class ConnectAppsSummary(
  val connectors: List<CapabilityItem> = emptyList(),
  val connectorsOrigin: String? = null,
  val devices: DeviceConnections? = null,
  val loading: Boolean = false,
  val loaded: Boolean = false,
  val failed: Boolean = false,
  val connectorsFailed: Boolean = false,
  val devicesFailed: Boolean = false,
) {
  val hasAnySourceFailure: Boolean
    get() = connectorsFailed || devicesFailed

  val currentDevice: ConnectedDevice?
    get() = devices?.devices?.firstOrNull { it.id == devices.currentDeviceId }

  val deviceCapabilities: List<DeviceCapability>
    get() = currentDevice?.capabilities.orEmpty()

  val enabledDeviceCapabilities: List<DeviceCapability>
    get() = deviceCapabilities.filter { it.allowed }

  val visibleConnectors: List<CapabilityItem>
    get() = connectors.filterNot { it.id == "mcp:setup" }

  val connectedConnectors: List<CapabilityItem>
    get() = visibleConnectors.filter(::isConnectorConnectedOrAttention)

  val connectedCount: Int
    get() = connectedConnectors.size + enabledDeviceCapabilities.size

  val hasAnyEnabledDeviceCapability: Boolean
    get() = enabledDeviceCapabilities.isNotEmpty()

  fun withUpdatedDeviceCapability(
    deviceId: String,
    capabilityName: String,
    allowed: Boolean,
  ): ConnectAppsSummary {
    val current = devices ?: return this
    val updatedDevices = current.devices.map { device ->
      if (device.id != deviceId) device
      else device.copy(
        capabilities = device.capabilities?.map { cap ->
          if (cap.name == capabilityName) cap.copy(allowed = allowed) else cap
        },
      )
    }
    return copy(devices = current.copy(devices = updatedDevices))
  }

  val previewTiles: List<SidebarCapabilityTile>
    get() = buildList {
      val readyConnectors = connectedConnectors.filter {
        classifyConnectAppCapability(it, CapabilityCategory.Connections) == ConnectAppCapabilityState.Ready
      }
      val attentionConnectors = connectedConnectors.filter {
        classifyConnectAppCapability(it, CapabilityCategory.Connections) == ConnectAppCapabilityState.Attention
      }
      readyConnectors.forEach { item ->
        add(
          SidebarCapabilityTile(
            id = "conn:${item.id}",
            name = item.name,
            iconUrl = item.iconUrl,
            origin = connectorsOrigin,
            fallbackIcon = R.drawable.more_connections,
          ),
        )
      }
      enabledDeviceCapabilities.forEach { cap ->
        add(
          SidebarCapabilityTile(
            id = "device:${cap.name}",
            name = cap.title.ifBlank { cap.titleZh }.ifBlank { cap.name },
            iconUrl = null,
            origin = null,
            fallbackIcon = deviceCapabilityIcon(cap.name),
            preferFallbackIcon = true,
          ),
        )
      }
      attentionConnectors.forEach { item ->
        add(
          SidebarCapabilityTile(
            id = "conn:${item.id}",
            name = item.name,
            iconUrl = item.iconUrl,
            origin = connectorsOrigin,
            fallbackIcon = R.drawable.more_connections,
          ),
        )
      }
    }.take(3)
}

internal fun isConnectorConnectedOrAttention(item: CapabilityItem): Boolean {
  if (item.id == "mcp:setup") return false
  val state = classifyConnectAppCapability(item, CapabilityCategory.Connections)
  return state == ConnectAppCapabilityState.Ready || state == ConnectAppCapabilityState.Attention
}

internal enum class ConnectAppsView {
  Discover,
  Installed,
}

internal fun connectorChips(items: List<CapabilityItem>): List<Pair<String, String>> =
  items.mapNotNull { item ->
    item.storeCategory?.let { "store-$it" to (item.storeCategoryLabel ?: it) }
  }.distinctBy { it.first }

private data class ConnectAppsDetailTarget(
  val category: CapabilityCategory,
  val item: CapabilityItem,
  val origin: String?,
)

internal fun matchesCapabilityQuery(item: CapabilityItem, query: String): Boolean {
  val q = query.trim()
  if (q.isEmpty()) return true
  return listOf(item.name, item.description, item.id, item.storeCategoryLabel.orEmpty()).any { it.contains(q, ignoreCase = true) }
}

internal fun matchesDeviceCapabilityQuery(capability: DeviceCapability, query: String): Boolean {
  val q = query.trim()
  if (q.isEmpty()) return true
  return listOf(capability.title, capability.titleZh, capability.name).any { it.contains(q, ignoreCase = true) }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ConnectAppsSheet(
  summary: ConnectAppsSummary,
  onDismiss: () -> Unit,
  onRefresh: () -> Unit,
  onRefreshDevices: suspend () -> Unit = {},
  onCapabilityPanel: suspend (String, String, JSONObject?) -> JSONObject,
  onCapabilitySetupChat: (String, Boolean) -> Unit,
  onSetDeviceCapability: suspend (String, Boolean, String) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val statusColors = LocalStatusColors.current
  val context = LocalContext.current
  val isZh = LocalConfiguration.current.locales[0].language.startsWith("zh")
  val scope = rememberCoroutineScope()

  var view by remember { mutableStateOf(ConnectAppsView.Discover) }
  var selectedCategory by remember { mutableStateOf("all") }
  val installedIds = summary.visibleConnectors.filter { it.group != "available" }.map { it.id }
  var previousIds by remember { mutableStateOf(installedIds) }
  var recentId by remember { mutableStateOf<String?>(null) }
  LaunchedEffect(installedIds) {
    if (previousIds.isNotEmpty()) installedIds.firstOrNull { it !in previousIds }?.let { recentId = it }
    previousIds = installedIds
  }
  var scopedList by remember { mutableStateOf(false) }
  var searchOpen by remember { mutableStateOf(false) }
  val categories = listOf(
    "all" to stringResource(R.string.connect_apps_tab_all),
    "device" to stringResource(R.string.connect_apps_tab_device),
  ) + connectorChips(summary.visibleConnectors)
  LaunchedEffect(categories) {
    if (categories.none { it.first == selectedCategory }) selectedCategory = "all"
  }
  var discoverQuery by remember { mutableStateOf("") }
  var installedQuery by remember { mutableStateOf("") }
  var busyDeviceCap by remember { mutableStateOf<String?>(null) }
  var detailTarget by remember { mutableStateOf<ConnectAppsDetailTarget?>(null) }

  val activeQuery = if (view == ConnectAppsView.Discover) discoverQuery else installedQuery

  fun toggleDeviceCapability(capability: DeviceCapability) {
    val current = summary.currentDevice ?: return
    if (busyDeviceCap != null) return
    val nextAllowed = !capability.allowed
    busyDeviceCap = capability.name
    scope.launch {
      try {
        onSetDeviceCapability(capability.name, nextAllowed, current.id)
        onRefreshDevices()
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        xopcShowToast(context, R.string.connect_apps_device_toggle_error)
      } finally {
        if (busyDeviceCap == capability.name) busyDeviceCap = null
      }
    }
  }

  XopcBottomSheet(
    preset = XopcSheetPreset.Immersive,
    onDismissRequest = onDismiss,
    containerColor = scheme.surface,
  ) {
    val focus = LocalFocusManager.current
    val keyboard = LocalSoftwareKeyboardController.current
    val listState = rememberLazyListState()
    val chipState = rememberLazyListState()
    LaunchedEffect(view, selectedCategory, categories) {
      if (view == ConnectAppsView.Discover) {
        val index = categories.indexOfFirst { it.first == selectedCategory }
        if (index >= 0 && chipState.layoutInfo.visibleItemsInfo.none { it.index == index }) {
          chipState.scrollToItem(index)
        }
      }
    }

    LaunchedEffect(view, selectedCategory, activeQuery) {
      listState.scrollToItem(0)
    }

    fun openDetail(category: CapabilityCategory, item: CapabilityItem, origin: String?) {
      focus.clearFocus()
      keyboard?.hide()
      searchOpen = false
      detailTarget = ConnectAppsDetailTarget(category, item, origin)
    }

    BackHandler(enabled = view == ConnectAppsView.Installed && detailTarget == null) {
      focus.clearFocus()
      keyboard?.hide()
      searchOpen = false
      installedQuery = ""
      view = ConnectAppsView.Discover
    }

    fun collapseSearch() {
      focus.clearFocus(force = true)
      keyboard?.hide()
      searchOpen = false
    }
    fun showMyApps(scoped: Boolean) {
      collapseSearch()
      scopedList = scoped
      installedQuery = if (scoped) discoverQuery else ""
      view = ConnectAppsView.Installed
    }
    fun updateQuery(next: String) {
      if (view == ConnectAppsView.Discover) discoverQuery = next else installedQuery = next
    }
    BackHandler(enabled = searchOpen && detailTarget == null) {
      collapseSearch()
      updateQuery("")
    }

    val mcpTitle = stringResource(R.string.connect_apps_add_custom_mcp)
    val mcpDesc = stringResource(R.string.connect_apps_add_custom_mcp_desc)

    Column(
      modifier = Modifier
        .fillMaxSize()
        .imePadding()
        .testTag("connect-apps-sheet"),
    ) {
      // Header
      if (view == ConnectAppsView.Discover) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 12.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          IconButton(
            onClick = onDismiss,
            modifier = Modifier
              .size(40.dp)
              .clip(CircleShape)
              .background(scheme.surfaceContainer)
              .testTag("connect-apps-close"),
          ) {
            Icon(
              painterResource(R.drawable.action_close),
              contentDescription = stringResource(R.string.assistant_close),
              modifier = Modifier.size(18.dp),
              tint = scheme.onSurface,
            )
          }
          Text(
            text = stringResource(R.string.connect_apps_title),
            style = MaterialTheme.typography.titleLarge,
            fontWeight = FontWeight.SemiBold,
            color = scheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
          )
          Surface(
            onClick = { showMyApps(false) },
            shape = CircleShape,
            color = scheme.surfaceContainer,
            modifier = Modifier
              .heightIn(min = 36.dp)
              .testTag("connect-apps-installed-pill"),
          ) {
            Icon(
              painterResource(R.drawable.action_more_horizontal),
              contentDescription = stringResource(R.string.connect_apps_mine),
              modifier = Modifier.padding(10.dp).size(20.dp),
            )
          }
        }

        // Category chips
        LazyRow(
          state = chipState,
          modifier = Modifier.fillMaxWidth(),
          contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp),
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          items(categories, key = { it.first }) { (cat, label) ->
            val isSelected = selectedCategory == cat
            Surface(
              onClick = { selectedCategory = cat },
              shape = CircleShape,
              color = if (isSelected) scheme.onSurface else scheme.surfaceContainer,
              modifier = Modifier
                .heightIn(min = 34.dp)
                .semantics { selected = isSelected }
                .testTag("connect-apps-chip-$cat"),
            ) {
              Row(
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
              ) {
                if (cat == "device" && summary.hasAnyEnabledDeviceCapability) {
                  Box(
                    Modifier
                      .size(6.dp)
                      .clip(CircleShape)
                      .background(statusColors.success),
                  )
                }
                Text(
                  text = label,
                  style = MaterialTheme.typography.labelLarge,
                  fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                  color = if (isSelected) scheme.surface else scheme.onSurfaceVariant,
                  maxLines = 1,
                )
              }
            }
          }
        }
      } else {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 12.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          IconButton(
            onClick = {
              focus.clearFocus()
              keyboard?.hide()
              searchOpen = false
              installedQuery = ""
              view = ConnectAppsView.Discover
            },
            modifier = Modifier
              .size(40.dp)
              .clip(CircleShape)
              .background(scheme.surfaceContainer)
              .testTag("connect-apps-back"),
          ) {
            Icon(
              painterResource(R.drawable.action_chevron_left),
              contentDescription = stringResource(R.string.connect_apps_back),
              modifier = Modifier.size(18.dp),
              tint = scheme.onSurface,
            )
          }
          Text(
            text = stringResource(R.string.connect_apps_mine),
            style = MaterialTheme.typography.titleLarge,
            fontWeight = FontWeight.SemiBold,
            color = scheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
          )
        }
      }

      // Main scrollable list + overlaid bottom search/create dock
      Box(
        modifier = Modifier
          .weight(1f)
          .fillMaxWidth(),
      ) {
      LazyColumn(
        state = listState,
        modifier = Modifier
          .fillMaxSize()
          .testTag("connect-apps-list"),
        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 84.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        if (!searchOpen && activeQuery.isNotBlank()) {
          item("active-query") {
            ActiveSearchChip(
              query = activeQuery.trim(),
              onEdit = { searchOpen = true },
              onClear = { updateQuery("") },
              chipTag = "connect-apps-active-search-chip",
              clearTag = "connect-apps-active-search-clear",
            )
          }
        }
        if (!summary.loaded && !summary.failed) {
          item("loading") {
            XopcListSkeleton(rows = 4)
          }
        } else if (summary.failed && !summary.loaded) {
          item("error") {
            XopcInlineBanner(
              message = stringResource(R.string.capability_load_failed),
              tone = XopcBannerTone.Danger,
              actionLabel = stringResource(R.string.capability_retry),
              onAction = onRefresh,
            )
          }
        } else if (view == ConnectAppsView.Discover) {
          val filteredConnectors = summary.visibleConnectors.filter {
            (selectedCategory == "all" || selectedCategory == "store-${it.storeCategory}") &&
              matchesCapabilityQuery(it, discoverQuery)
          }
          val filteredDeviceCaps = summary.deviceCapabilities.filter { matchesDeviceCapabilityQuery(it, discoverQuery) }
          val hasQuery = discoverQuery.isNotBlank()
          if (selectedCategory != "device") {
            val partial = summary.connectorsFailed || (selectedCategory == "all" && summary.devicesFailed)
            if (partial) {
              item("all-partial-error") {
                XopcInlineBanner(
                  message = stringResource(R.string.capability_partial),
                  tone = XopcBannerTone.Danger,
                  actionLabel = stringResource(R.string.capability_retry),
                  onAction = onRefresh,
                )
              }
            }
            val (mine, available) = filteredConnectors.partition { it.group != "available" }
            if (mine.isNotEmpty()) {
              item("mine-title") {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                  ConnectAppsSectionHeader(stringResource(R.string.connect_apps_mine))
                  if (mine.size > 4) {
                    TextButton(onClick = { showMyApps(true) }) {
                      Text(stringResource(R.string.connect_apps_view_all))
                    }
                  }
                }
              }
              item("mine-$selectedCategory-$recentId") {
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                  items(mine.sortedByDescending { it.id == recentId }, key = { it.id }) { item ->
                    ConnectAppTile(item, summary.connectorsOrigin) {
                      openDetail(CapabilityCategory.Connections, item, summary.connectorsOrigin)
                    }
                  }
                }
              }
            }
            if (available.isNotEmpty()) {
              item("sec-connectors") { ConnectAppsSectionHeader(stringResource(R.string.connect_apps_add_apps)) }
              items(available, key = { "all-conn:${it.id}" }) { item ->
                ConnectAppCapabilityRow(
                  item = item,
                  category = CapabilityCategory.Connections,
                  origin = summary.connectorsOrigin,
                  onClick = { openDetail(CapabilityCategory.Connections, item, summary.connectorsOrigin) },
                )
              }
            }
            if (selectedCategory == "all" && hasQuery && filteredDeviceCaps.isNotEmpty()) {
              item("sec-device-search") {
                ConnectAppsSectionHeader(stringResource(R.string.connect_apps_tab_device))
              }
              items(filteredDeviceCaps, key = { "all-dev:${it.name}" }) { cap ->
                ConnectAppDeviceRow(
                  capability = cap,
                  isZh = isZh,
                  busy = busyDeviceCap == cap.name,
                  enabled = busyDeviceCap == null,
                  onToggle = { toggleDeviceCapability(cap) },
                )
              }
            }
            if (
              filteredConnectors.isEmpty() &&
              (selectedCategory != "all" || !hasQuery || filteredDeviceCaps.isEmpty()) &&
              !partial
            ) {
              item("all-empty") {
                XopcEmptyState(
                  message = stringResource(if (hasQuery) R.string.capability_no_matches else R.string.capability_empty),
                  icon = R.drawable.action_search,
                  actionLabel = if (hasQuery) stringResource(R.string.capability_clear) else null,
                  onAction = if (hasQuery) ({ discoverQuery = "" }) else null,
                  modifier = Modifier.padding(top = 24.dp),
                )
              }
            }
          } else {
            if (summary.devicesFailed) {
              item("device-error") {
                XopcInlineBanner(
                  message = stringResource(R.string.capability_load_failed),
                  tone = XopcBannerTone.Danger,
                  actionLabel = stringResource(R.string.capability_retry),
                  onAction = onRefresh,
                )
              }
            }
            item("device-header") {
              val deviceName = summary.currentDevice?.name?.takeIf(String::isNotBlank)
                ?: stringResource(R.string.connect_apps_this_device_fallback)
              Column(
                modifier = Modifier
                  .fillMaxWidth()
                  .clip(themedCorners(16))
                  .background(scheme.surfaceContainerLow)
                  .padding(horizontal = 14.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
              ) {
                Text(
                  text = deviceName,
                  style = MaterialTheme.typography.titleMedium,
                  fontWeight = FontWeight.SemiBold,
                  color = scheme.onSurface,
                )
                Text(
                  text = stringResource(R.string.connect_apps_device_subtitle),
                  style = MaterialTheme.typography.bodySmall,
                  color = scheme.onSurfaceVariant,
                )
              }
            }
            if (filteredDeviceCaps.isEmpty() && !summary.devicesFailed) {
              item("device-empty") {
                XopcEmptyState(
                  message = stringResource(if (hasQuery) R.string.capability_no_matches else R.string.connect_apps_device_empty),
                  icon = R.drawable.action_phone,
                  actionLabel = if (hasQuery) stringResource(R.string.capability_clear) else null,
                  onAction = if (hasQuery) ({ discoverQuery = "" }) else null,
                  modifier = Modifier.padding(top = 16.dp),
                )
              }
            } else {
              items(filteredDeviceCaps, key = { "dev:${it.name}" }) { cap ->
                ConnectAppDeviceRow(
                  capability = cap,
                  isZh = isZh,
                  busy = busyDeviceCap == cap.name,
                  enabled = busyDeviceCap == null,
                  onToggle = { toggleDeviceCapability(cap) },
                )
              }
            }
          }
        } else {
          // My apps
          val filteredConnectors = summary.visibleConnectors.filter {
            it.group != "available" && (!scopedList || selectedCategory == "all" || selectedCategory == "store-${it.storeCategory}") &&
              matchesCapabilityQuery(it, installedQuery)
          }
          val filteredDeviceCaps = summary.enabledDeviceCapabilities.filter { !scopedList && matchesDeviceCapabilityQuery(it, installedQuery) }
          val hasQuery = installedQuery.isNotBlank()

          val partial = summary.connectorsFailed || (!scopedList && summary.devicesFailed)
          if (partial) {
            item("inst-partial-error") {
              XopcInlineBanner(
                message = stringResource(R.string.capability_partial),
                tone = XopcBannerTone.Danger,
                actionLabel = stringResource(R.string.capability_retry),
                onAction = onRefresh,
              )
            }
          }
          if (filteredConnectors.isNotEmpty()) {
            items(filteredConnectors, key = { "inst-conn:${it.id}" }) { item ->
              ConnectAppCapabilityRow(
                item = item,
                category = CapabilityCategory.Connections,
                origin = summary.connectorsOrigin,
                onClick = { openDetail(CapabilityCategory.Connections, item, summary.connectorsOrigin) },
              )
            }
          }
          if (filteredDeviceCaps.isNotEmpty()) {
            item("inst-device-header") {
              ConnectAppsSectionHeader(stringResource(R.string.connect_apps_installed_device))
            }
            items(filteredDeviceCaps, key = { "inst-dev:${it.name}" }) { cap ->
              ConnectAppDeviceRow(
                capability = cap,
                isZh = isZh,
                busy = busyDeviceCap == cap.name,
                enabled = busyDeviceCap == null,
                onToggle = { toggleDeviceCapability(cap) },
              )
            }
          }
          if (
            filteredConnectors.isEmpty() &&
            filteredDeviceCaps.isEmpty() &&
            !partial
          ) {
            item("inst-empty") {
              XopcEmptyState(
                message = stringResource(if (hasQuery) R.string.capability_no_matches else R.string.connect_apps_installed_empty),
                icon = if (hasQuery) R.drawable.action_search else R.drawable.more_connections,
                actionLabel = if (hasQuery) stringResource(R.string.capability_clear) else null,
                onAction = if (hasQuery) ({ installedQuery = "" }) else null,
                modifier = Modifier.padding(top = 24.dp),
              )
            }
          }
        }
      }

      BottomActionSearchBar(
        label = stringResource(R.string.connect_apps_search_placeholder),
        expanded = searchOpen,
        query = activeQuery,
        onOpen = { searchOpen = true },
        onChange = ::updateQuery,
        onSubmit = ::collapseSearch,
        onCollapse = ::collapseSearch,
        onClose = { collapseSearch(); updateQuery("") },
        backdropColor = scheme.surface,
        surfaceColor = scheme.surfaceContainer,
        searchButtonTag = "connect-apps-open-search",
        inputTag = "connect-apps-search-input",
        closeButtonTag = "connect-apps-search-clear",
        modifier = Modifier.align(Alignment.BottomCenter),
      ) {
        Surface(
          modifier = Modifier.height(ROOT_DOCK_CONTROL_HEIGHT),
          shape = CircleShape,
          color = scheme.surfaceContainer,
        ) {
          Box(Modifier.padding(4.dp), contentAlignment = Alignment.Center) {
            DockCreateButton(stringResource(R.string.connect_apps_create), "connect-apps-add-mcp") {
              openDetail(
                CapabilityCategory.Connections,
                CapabilityItem(id = "mcp:setup", name = mcpTitle, description = mcpDesc, group = "available"),
                summary.connectorsOrigin,
              )
            }
          }
        }
      }
      }
    }
  }

  detailTarget?.let { target ->
    XopcBottomSheet(
      preset = XopcSheetPreset.Large,
      onDismissRequest = { detailTarget = null },
      containerColor = scheme.surface,
    ) {
      CapabilitySettingsPanel(
        name = target.item.name,
        summary = target.item.description,
        origin = target.origin,
        icon = {
          CapabilityLogo(
            reference = if (target.item.id == "mcp:setup") null else target.item.iconUrl,
            origin = target.origin,
            label = if (target.item.id == "mcp:setup") "" else target.item.name,
            fallback = if (target.item.id == "mcp:setup") R.drawable.action_link else target.category.icon,
            extent = 44.dp,
          )
        },
        request = { body ->
          onCapabilityPanel(
            target.category.key,
            target.item.id,
            body,
          )
        },
        onChanged = {
          if (target.item.id == "mcp:setup") {
            selectedCategory = "all"
            view = ConnectAppsView.Discover
            discoverQuery = ""
            installedQuery = ""
          }
          onRefresh()
        },
        onChat = null,
        onClose = { detailTarget = null },
        onUseInChat = { prompt ->
          detailTarget = null
          onDismiss()
          onCapabilitySetupChat(prompt, false)
        },
        isMcpSetup = target.item.id == "mcp:setup",
      )
    }
  }
}

@Composable
private fun ConnectAppTile(item: CapabilityItem, origin: String?, onClick: () -> Unit) {
  val scheme = MaterialTheme.colorScheme
  val state = classifyConnectAppCapability(item, CapabilityCategory.Connections)
  Column(
    modifier = Modifier.width(78.dp).clip(themedCorners(16))
      .clickable(role = Role.Button, onClick = onClick)
      .testTag("connect-apps-row-connections-${item.id}"),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    Box(Modifier.size(56.dp).background(scheme.surfaceContainer, themedCorners(16)), contentAlignment = Alignment.Center) {
      CapabilityLogo(reference = item.iconUrl, origin = origin, label = item.name,
        fallback = CapabilityCategory.Connections.icon, extent = 42.dp)
      if (state != ConnectAppCapabilityState.Ready) {
        val disabled = state == ConnectAppCapabilityState.Disabled
        val label = stringResource(if (disabled) R.string.capability_disabled else R.string.connect_apps_cta_attention)
        Text(
          if (disabled) "Ⅱ" else "!",
          modifier = Modifier.align(Alignment.TopEnd).background(LocalAttentionColors.current.fill, CircleShape)
            .padding(horizontal = 6.dp).semantics { contentDescription = label },
          style = MaterialTheme.typography.labelSmall,
          color = LocalAttentionColors.current.foreground,
        )
      }
    }
    Text(item.name, style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
  }
}

@Composable
private fun ConnectAppsSectionHeader(title: String) {
  Text(
    text = title,
    style = MaterialTheme.typography.labelLarge,
    fontWeight = FontWeight.SemiBold,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
    modifier = Modifier.padding(start = 4.dp, top = 8.dp, bottom = 2.dp),
  )
}

@Composable
private fun ConnectAppCapabilityRow(
  item: CapabilityItem,
  category: CapabilityCategory,
  origin: String?,
  onClick: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val attentionColors = LocalAttentionColors.current
  val badgeState = classifyConnectAppCapability(item, category)
  val ctaLabelRes = when (badgeState) {
    ConnectAppCapabilityState.Attention -> R.string.connect_apps_cta_attention
    ConnectAppCapabilityState.Disabled -> R.string.capability_disabled
    ConnectAppCapabilityState.Configured -> R.string.capability_configured
    ConnectAppCapabilityState.Ready -> R.string.connect_apps_cta_connected
    ConnectAppCapabilityState.Available -> R.string.connect_apps_cta_connect
  }
  val ctaBg = when (badgeState) {
    ConnectAppCapabilityState.Attention -> attentionColors.fill
    ConnectAppCapabilityState.Disabled,
    ConnectAppCapabilityState.Configured,
    ConnectAppCapabilityState.Ready,
    -> scheme.surfaceContainer
    ConnectAppCapabilityState.Available -> scheme.surfaceContainerHigh
  }
  val ctaFg = when (badgeState) {
    ConnectAppCapabilityState.Attention -> attentionColors.foreground
    ConnectAppCapabilityState.Disabled,
    ConnectAppCapabilityState.Configured,
    ConnectAppCapabilityState.Ready,
    -> scheme.onSurfaceVariant
    ConnectAppCapabilityState.Available -> scheme.onSurface
  }

  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clip(themedCorners(16))
      .background(scheme.surfaceContainerLow)
      .clickable(role = Role.Button, onClick = onClick)
      .padding(horizontal = 12.dp, vertical = 11.dp)
      .testTag("connect-apps-row-${category.key}-${item.id}"),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    CapabilityLogo(
      reference = item.iconUrl,
      origin = origin,
      label = item.name,
      fallback = category.icon,
      extent = 42.dp,
    )
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
      Text(
        text = item.name,
        style = MaterialTheme.typography.titleSmall,
        fontWeight = FontWeight.SemiBold,
        color = scheme.onSurface,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
      if (item.description.isNotBlank()) {
        Text(
          text = item.description,
          style = MaterialTheme.typography.bodySmall,
          color = scheme.onSurfaceVariant,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
    Box(
      modifier = Modifier
        .clip(CircleShape)
        .background(ctaBg)
        .padding(horizontal = 12.dp, vertical = 6.dp),
      contentAlignment = Alignment.Center,
    ) {
      Text(
        text = stringResource(ctaLabelRes),
        style = MaterialTheme.typography.labelMedium,
        fontWeight = FontWeight.Medium,
        color = ctaFg,
        maxLines = 1,
      )
    }
  }
}

@Composable
private fun ConnectAppDeviceRow(
  capability: DeviceCapability,
  isZh: Boolean,
  busy: Boolean,
  enabled: Boolean,
  onToggle: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val title = if (isZh) capability.titleZh.ifBlank { capability.title } else capability.title.ifBlank { capability.titleZh }
  val ctaBg = if (capability.allowed) scheme.surfaceContainerHigh else scheme.primary
  val ctaFg = if (capability.allowed) scheme.onSurfaceVariant else scheme.onPrimary
  val ctaText = stringResource(if (capability.allowed) R.string.connect_apps_cta_enabled else R.string.connect_apps_cta_allow)

  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clip(themedCorners(16))
      .background(scheme.surfaceContainerLow)
      .clickable(enabled = enabled, role = Role.Button, onClick = onToggle)
      .padding(horizontal = 12.dp, vertical = 11.dp)
      .semantics { contentDescription = "$title, $ctaText" }
      .testTag("connect-apps-device-${capability.name}"),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Box(
      modifier = Modifier
        .size(42.dp)
        .clip(themedCorners(12))
        .background(if (capability.allowed) scheme.primaryContainer else scheme.surfaceContainer),
      contentAlignment = Alignment.Center,
    ) {
      Icon(
        painterResource(deviceCapabilityIcon(capability.name)),
        contentDescription = null,
        modifier = Modifier.size(20.dp),
        tint = if (capability.allowed) scheme.primary else scheme.onSurfaceVariant,
      )
    }
    Text(
      text = title,
      style = MaterialTheme.typography.titleSmall,
      fontWeight = FontWeight.Medium,
      color = scheme.onSurface,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier.weight(1f),
    )
    Box(
      modifier = Modifier
        .clip(CircleShape)
        .background(ctaBg)
        .padding(horizontal = 14.dp, vertical = 7.dp),
      contentAlignment = Alignment.Center,
    ) {
      if (busy) {
        CircularProgressIndicator(
          modifier = Modifier.size(14.dp),
          strokeWidth = 2.dp,
          color = ctaFg,
        )
      } else {
        Text(
          text = ctaText,
          style = MaterialTheme.typography.labelMedium,
          fontWeight = FontWeight.SemiBold,
          color = ctaFg,
          maxLines = 1,
        )
      }
    }
  }
}

@DrawableRes
internal fun deviceCapabilityIcon(name: String): Int = when {
  name.startsWith("mobile.calendar.") || name.contains("calendar", ignoreCase = true) -> R.drawable.material_calendar_month
  name.startsWith("mobile.contacts.") || name.contains("contact", ignoreCase = true) -> R.drawable.material_contacts
  name.startsWith("mobile.camera.") || name.contains("camera", ignoreCase = true) -> R.drawable.action_camera
  name.startsWith("mobile.media.") || name.contains("photo", ignoreCase = true) -> R.drawable.material_photo_library
  name.contains("location", ignoreCase = true) -> R.drawable.material_location_on
  name.startsWith("mobile.file.") || name.contains("file", ignoreCase = true) -> R.drawable.material_folder_open
  name.contains("audio", ignoreCase = true) || name.contains("mic", ignoreCase = true) -> R.drawable.action_microphone
  else -> R.drawable.action_phone
}
