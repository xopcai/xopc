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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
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
import androidx.compose.ui.text.input.ImeAction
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
    item.group == "configured" ||
      (category == CapabilityCategory.Plugins && item.group == "installed" && status == "account_missing") ->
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
  val plugins: List<CapabilityItem> = emptyList(),
  val pluginsOrigin: String? = null,
  val devices: DeviceConnections? = null,
  val loading: Boolean = false,
  val loaded: Boolean = false,
  val failed: Boolean = false,
  val connectorsFailed: Boolean = false,
  val pluginsFailed: Boolean = false,
  val devicesFailed: Boolean = false,
) {
  val hasAnySourceFailure: Boolean
    get() = connectorsFailed || pluginsFailed || devicesFailed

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

  val installedPlugins: List<CapabilityItem>
    get() = plugins.filter(::isPluginInstalledOrAttention)

  val connectedCount: Int
    get() = connectedConnectors.size + installedPlugins.size + enabledDeviceCapabilities.size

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
      val readyPlugins = installedPlugins.filter {
        classifyConnectAppCapability(it, CapabilityCategory.Plugins) == ConnectAppCapabilityState.Ready
      }
      val attentionConnectors = connectedConnectors.filter {
        classifyConnectAppCapability(it, CapabilityCategory.Connections) == ConnectAppCapabilityState.Attention
      }
      val attentionPlugins = installedPlugins.filter {
        classifyConnectAppCapability(it, CapabilityCategory.Plugins) == ConnectAppCapabilityState.Attention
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
      readyPlugins.forEach { item ->
        add(
          SidebarCapabilityTile(
            id = "plugin:${item.id}",
            name = item.name,
            iconUrl = item.iconUrl,
            origin = pluginsOrigin,
            fallbackIcon = R.drawable.more_plugins,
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
      attentionPlugins.forEach { item ->
        add(
          SidebarCapabilityTile(
            id = "plugin:${item.id}",
            name = item.name,
            iconUrl = item.iconUrl,
            origin = pluginsOrigin,
            fallbackIcon = R.drawable.more_plugins,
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

internal fun isPluginInstalledOrAttention(item: CapabilityItem): Boolean {
  val state = classifyConnectAppCapability(item, CapabilityCategory.Plugins)
  return state == ConnectAppCapabilityState.Ready || state == ConnectAppCapabilityState.Attention
}

internal enum class ConnectAppsView {
  Discover,
  Installed,
}

internal enum class ConnectAppsCategory(val key: String) {
  All("all"),
  Device("device"),
  Connections("connections"),
  Plugins("plugins"),
}

private data class ConnectAppsDetailTarget(
  val category: CapabilityCategory,
  val item: CapabilityItem,
  val origin: String?,
)

internal fun matchesCapabilityQuery(item: CapabilityItem, query: String): Boolean {
  val q = query.trim()
  if (q.isEmpty()) return true
  return listOf(item.name, item.description, item.id).any { it.contains(q, ignoreCase = true) }
}

internal fun matchesDeviceCapabilityQuery(capability: DeviceCapability, query: String): Boolean {
  val q = query.trim()
  if (q.isEmpty()) return true
  return listOf(capability.title, capability.titleZh, capability.name).any { it.contains(q, ignoreCase = true) }
}

internal fun matchesCustomMcpQuery(query: String, title: String, description: String): Boolean {
  val q = query.trim()
  if (q.isEmpty()) return true
  return listOf("mcp", "mcp:setup", title, description).any { it.contains(q, ignoreCase = true) }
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
  var selectedCategory by remember { mutableStateOf(ConnectAppsCategory.All) }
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

    LaunchedEffect(view, selectedCategory) {
      listState.scrollToItem(0)
    }

    fun openDetail(category: CapabilityCategory, item: CapabilityItem, origin: String?) {
      focus.clearFocus()
      keyboard?.hide()
      detailTarget = ConnectAppsDetailTarget(category, item, origin)
    }

    BackHandler(enabled = view == ConnectAppsView.Installed && detailTarget == null) {
      focus.clearFocus()
      keyboard?.hide()
      installedQuery = ""
      view = ConnectAppsView.Discover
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
            onClick = {
              focus.clearFocus()
              keyboard?.hide()
              discoverQuery = ""
              view = ConnectAppsView.Installed
            },
            shape = CircleShape,
            color = scheme.surfaceContainer,
            modifier = Modifier
              .heightIn(min = 36.dp)
              .testTag("connect-apps-installed-pill"),
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
              Text(
                text = stringResource(R.string.connect_apps_connected_pill, summary.connectedCount),
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.Medium,
                color = scheme.onSurface,
                maxLines = 1,
              )
              Icon(
                painterResource(R.drawable.action_chevron_right),
                contentDescription = null,
                modifier = Modifier.size(14.dp),
                tint = scheme.onSurfaceVariant,
              )
            }
          }
        }

        // Category chips
        LazyRow(
          modifier = Modifier.fillMaxWidth(),
          contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp),
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          val categories = listOf(
            ConnectAppsCategory.All to R.string.connect_apps_tab_all,
            ConnectAppsCategory.Device to R.string.connect_apps_tab_device,
            ConnectAppsCategory.Connections to R.string.connect_apps_tab_connections,
            ConnectAppsCategory.Plugins to R.string.connect_apps_tab_plugins,
          )
          items(categories, key = { it.first.key }) { (cat, labelRes) ->
            val isSelected = selectedCategory == cat
            Surface(
              onClick = { selectedCategory = cat },
              shape = CircleShape,
              color = if (isSelected) scheme.onSurface else scheme.surfaceContainer,
              modifier = Modifier
                .heightIn(min = 34.dp)
                .semantics { selected = isSelected }
                .testTag("connect-apps-chip-${cat.key}"),
            ) {
              Row(
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
              ) {
                if (cat == ConnectAppsCategory.Device && summary.hasAnyEnabledDeviceCapability) {
                  Box(
                    Modifier
                      .size(6.dp)
                      .clip(CircleShape)
                      .background(statusColors.success),
                  )
                }
                Text(
                  text = stringResource(labelRes),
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
            text = stringResource(R.string.connect_apps_installed_title),
            style = MaterialTheme.typography.titleLarge,
            fontWeight = FontWeight.SemiBold,
            color = scheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
          )
        }
      }

      // Main scrollable list
      LazyColumn(
        state = listState,
        modifier = Modifier
          .weight(1f)
          .fillMaxWidth()
          .testTag("connect-apps-list"),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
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
          val filteredConnectors = summary.visibleConnectors.filter { matchesCapabilityQuery(it, discoverQuery) }
          val filteredPlugins = summary.plugins.filter { matchesCapabilityQuery(it, discoverQuery) }
          val filteredDeviceCaps = summary.deviceCapabilities.filter { matchesDeviceCapabilityQuery(it, discoverQuery) }
          val hasQuery = discoverQuery.isNotBlank()
          val matchesCustomMcp = matchesCustomMcpQuery(discoverQuery, mcpTitle, mcpDesc)

          when (selectedCategory) {
            ConnectAppsCategory.All -> {
              if (summary.hasAnySourceFailure) {
                item("all-partial-error") {
                  XopcInlineBanner(
                    message = stringResource(R.string.capability_load_failed),
                    tone = XopcBannerTone.Danger,
                    actionLabel = stringResource(R.string.capability_retry),
                    onAction = onRefresh,
                  )
                }
              }
              val showCustomMcpInAll = hasQuery && matchesCustomMcp
              if (filteredConnectors.isNotEmpty() || showCustomMcpInAll) {
                item("sec-connectors") {
                  ConnectAppsSectionHeader(stringResource(R.string.connect_apps_tab_connections))
                }
                items(filteredConnectors, key = { "all-conn:${it.id}" }) { item ->
                  ConnectAppCapabilityRow(
                    item = item,
                    category = CapabilityCategory.Connections,
                    origin = summary.connectorsOrigin,
                    showKindPill = true,
                    onClick = { openDetail(CapabilityCategory.Connections, item, summary.connectorsOrigin) },
                  )
                }
                if (showCustomMcpInAll) {
                  item("all-custom-mcp") {
                    ConnectAppsCustomMcpRow(
                      title = mcpTitle,
                      description = mcpDesc,
                      onClick = {
                        openDetail(
                          CapabilityCategory.Connections,
                          CapabilityItem(id = "mcp:setup", name = mcpTitle, description = mcpDesc, group = "available"),
                          summary.connectorsOrigin,
                        )
                      },
                    )
                  }
                }
              }
              if (filteredPlugins.isNotEmpty()) {
                item("sec-plugins") {
                  ConnectAppsSectionHeader(stringResource(R.string.connect_apps_tab_plugins))
                }
                items(filteredPlugins, key = { "all-plugin:${it.id}" }) { item ->
                  ConnectAppCapabilityRow(
                    item = item,
                    category = CapabilityCategory.Plugins,
                    origin = summary.pluginsOrigin,
                    showKindPill = true,
                    onClick = { openDetail(CapabilityCategory.Plugins, item, summary.pluginsOrigin) },
                  )
                }
              }
              if (hasQuery && filteredDeviceCaps.isNotEmpty()) {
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
                !showCustomMcpInAll &&
                filteredPlugins.isEmpty() &&
                (!hasQuery || filteredDeviceCaps.isEmpty()) &&
                !summary.hasAnySourceFailure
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
            }

            ConnectAppsCategory.Device -> {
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

            ConnectAppsCategory.Connections -> {
              if (summary.connectorsFailed) {
                item("conn-error") {
                  XopcInlineBanner(
                    message = stringResource(R.string.capability_load_failed),
                    tone = XopcBannerTone.Danger,
                    actionLabel = stringResource(R.string.capability_retry),
                    onAction = onRefresh,
                  )
                }
              }
              if (filteredConnectors.isEmpty() && !matchesCustomMcp && !summary.connectorsFailed) {
                item("conn-empty") {
                  XopcEmptyState(
                    message = stringResource(if (hasQuery) R.string.capability_no_matches else R.string.capability_empty),
                    icon = R.drawable.action_search,
                    actionLabel = if (hasQuery) stringResource(R.string.capability_clear) else null,
                    onAction = if (hasQuery) ({ discoverQuery = "" }) else null,
                    modifier = Modifier.padding(top = 24.dp),
                  )
                }
              } else {
                items(filteredConnectors, key = { "conn:${it.id}" }) { item ->
                  ConnectAppCapabilityRow(
                    item = item,
                    category = CapabilityCategory.Connections,
                    origin = summary.connectorsOrigin,
                    showKindPill = false,
                    onClick = { openDetail(CapabilityCategory.Connections, item, summary.connectorsOrigin) },
                  )
                }
                if (matchesCustomMcp) {
                  item("conn-custom-mcp") {
                    ConnectAppsCustomMcpRow(
                      title = mcpTitle,
                      description = mcpDesc,
                      onClick = {
                        openDetail(
                          CapabilityCategory.Connections,
                          CapabilityItem(id = "mcp:setup", name = mcpTitle, description = mcpDesc, group = "available"),
                          summary.connectorsOrigin,
                        )
                      },
                    )
                  }
                }
              }
            }

            ConnectAppsCategory.Plugins -> {
              if (summary.pluginsFailed) {
                item("plugins-error") {
                  XopcInlineBanner(
                    message = stringResource(R.string.capability_load_failed),
                    tone = XopcBannerTone.Danger,
                    actionLabel = stringResource(R.string.capability_retry),
                    onAction = onRefresh,
                  )
                }
              }
              if (filteredPlugins.isEmpty() && !summary.pluginsFailed) {
                item("plugins-empty") {
                  XopcEmptyState(
                    message = stringResource(if (hasQuery) R.string.capability_no_matches else R.string.capability_empty),
                    icon = R.drawable.action_search,
                    actionLabel = if (hasQuery) stringResource(R.string.capability_clear) else null,
                    onAction = if (hasQuery) ({ discoverQuery = "" }) else null,
                    modifier = Modifier.padding(top = 24.dp),
                  )
                }
              } else {
                items(filteredPlugins, key = { "plugin:${it.id}" }) { item ->
                  ConnectAppCapabilityRow(
                    item = item,
                    category = CapabilityCategory.Plugins,
                    origin = summary.pluginsOrigin,
                    showKindPill = false,
                    onClick = { openDetail(CapabilityCategory.Plugins, item, summary.pluginsOrigin) },
                  )
                }
              }
            }
          }
        } else {
          // View 2: Connected & Installed
          val filteredConnectors = summary.connectedConnectors.filter { matchesCapabilityQuery(it, installedQuery) }
          val filteredPlugins = summary.installedPlugins.filter { matchesCapabilityQuery(it, installedQuery) }
          val filteredDeviceCaps = summary.enabledDeviceCapabilities.filter { matchesDeviceCapabilityQuery(it, installedQuery) }
          val hasQuery = installedQuery.isNotBlank()

          if (summary.hasAnySourceFailure) {
            item("inst-partial-error") {
              XopcInlineBanner(
                message = stringResource(R.string.capability_load_failed),
                tone = XopcBannerTone.Danger,
                actionLabel = stringResource(R.string.capability_retry),
                onAction = onRefresh,
              )
            }
          }
          if (filteredConnectors.isNotEmpty()) {
            item("inst-connectors-header") {
              ConnectAppsSectionHeader(stringResource(R.string.connect_apps_installed_connectors))
            }
            items(filteredConnectors, key = { "inst-conn:${it.id}" }) { item ->
              ConnectAppCapabilityRow(
                item = item,
                category = CapabilityCategory.Connections,
                origin = summary.connectorsOrigin,
                showKindPill = false,
                onClick = { openDetail(CapabilityCategory.Connections, item, summary.connectorsOrigin) },
              )
            }
          }
          if (filteredPlugins.isNotEmpty()) {
            item("inst-plugins-header") {
              ConnectAppsSectionHeader(stringResource(R.string.connect_apps_installed_plugins))
            }
            items(filteredPlugins, key = { "inst-plugin:${it.id}" }) { item ->
              ConnectAppCapabilityRow(
                item = item,
                category = CapabilityCategory.Plugins,
                origin = summary.pluginsOrigin,
                showKindPill = false,
                onClick = { openDetail(CapabilityCategory.Plugins, item, summary.pluginsOrigin) },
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
            filteredPlugins.isEmpty() &&
            filteredDeviceCaps.isEmpty() &&
            !summary.hasAnySourceFailure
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

      // Sticky bottom search bar
      ConnectAppsSearchBar(
        query = activeQuery,
        onQueryChange = { next ->
          if (view == ConnectAppsView.Discover) discoverQuery = next else installedQuery = next
        },
        placeholder = stringResource(R.string.connect_apps_search_placeholder),
        onSearch = {
          focus.clearFocus()
          keyboard?.hide()
        },
      )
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
            if (target.category == CapabilityCategory.Connections) target.item.id else target.item.targetId ?: target.item.id,
            body,
          )
        },
        onChanged = onRefresh,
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
private fun ConnectAppsCustomMcpRow(
  title: String,
  description: String,
  onClick: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .padding(top = 4.dp)
      .clip(themedCorners(16))
      .background(scheme.surfaceContainerLow)
      .clickable(role = Role.Button, onClick = onClick)
      .padding(horizontal = 14.dp, vertical = 12.dp)
      .testTag("connect-apps-add-mcp"),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Box(
      modifier = Modifier
        .size(42.dp)
        .clip(themedCorners(12))
        .background(scheme.surfaceContainer),
      contentAlignment = Alignment.Center,
    ) {
      Icon(
        painterResource(R.drawable.action_link),
        contentDescription = null,
        modifier = Modifier.size(20.dp),
        tint = scheme.onSurfaceVariant,
      )
    }
    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
      Text(
        text = title,
        style = MaterialTheme.typography.titleSmall,
        fontWeight = FontWeight.Medium,
        color = scheme.onSurface,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
      Text(
        text = description,
        style = MaterialTheme.typography.bodySmall,
        color = scheme.onSurfaceVariant,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
    }
    Icon(
      painterResource(R.drawable.action_chevron_right),
      contentDescription = null,
      modifier = Modifier.size(16.dp),
      tint = scheme.onSurfaceVariant,
    )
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
  showKindPill: Boolean,
  onClick: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val attentionColors = LocalAttentionColors.current
  val badgeState = classifyConnectAppCapability(item, category)
  val ctaLabelRes = when (badgeState) {
    ConnectAppCapabilityState.Attention -> R.string.connect_apps_cta_attention
    ConnectAppCapabilityState.Disabled -> R.string.capability_disabled
    ConnectAppCapabilityState.Configured -> R.string.capability_configured
    ConnectAppCapabilityState.Ready ->
      if (category == CapabilityCategory.Connections) R.string.connect_apps_cta_connected else R.string.connect_apps_cta_installed
    ConnectAppCapabilityState.Available ->
      if (category == CapabilityCategory.Connections) R.string.connect_apps_cta_connect else R.string.connect_apps_cta_install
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
  val kindLabelRes = if (category == CapabilityCategory.Connections) {
    R.string.connect_apps_kind_connector
  } else {
    R.string.connect_apps_kind_plugin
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
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        Text(
          text = item.name,
          style = MaterialTheme.typography.titleSmall,
          fontWeight = FontWeight.SemiBold,
          color = scheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f, fill = false),
        )
        if (showKindPill) {
          Text(
            text = stringResource(kindLabelRes),
            style = MaterialTheme.typography.labelSmall,
            color = scheme.onSurfaceVariant,
            maxLines = 1,
            modifier = Modifier
              .clip(CircleShape)
              .background(scheme.surfaceContainer)
              .padding(horizontal = 7.dp, vertical = 2.dp),
          )
        }
      }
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

@Composable
private fun ConnectAppsSearchBar(
  query: String,
  onQueryChange: (String) -> Unit,
  placeholder: String,
  onSearch: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .padding(horizontal = 16.dp, vertical = 10.dp)
      .height(44.dp)
      .clip(CircleShape)
      .background(scheme.surfaceContainer)
      .padding(horizontal = 14.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Icon(
      painterResource(R.drawable.action_search),
      contentDescription = null,
      modifier = Modifier.size(18.dp),
      tint = scheme.onSurfaceVariant,
    )
    Box(
      modifier = Modifier.weight(1f),
      contentAlignment = Alignment.CenterStart,
    ) {
      if (query.isEmpty()) {
        Text(
          text = placeholder,
          style = MaterialTheme.typography.bodyMedium,
          color = scheme.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
      BasicTextField(
        value = query,
        onValueChange = onQueryChange,
        singleLine = true,
        textStyle = MaterialTheme.typography.bodyMedium.copy(color = scheme.onSurface),
        cursorBrush = SolidColor(scheme.primary),
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { onSearch() }),
        modifier = Modifier
          .fillMaxWidth()
          .testTag("connect-apps-search-input"),
      )
    }
    if (query.isNotEmpty()) {
      IconButton(
        onClick = { onQueryChange("") },
        modifier = Modifier
          .size(28.dp)
          .testTag("connect-apps-search-clear"),
      ) {
        Icon(
          painterResource(R.drawable.action_close),
          contentDescription = stringResource(R.string.capability_clear),
          modifier = Modifier.size(14.dp),
          tint = scheme.onSurfaceVariant,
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
