package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.CloudRuntimeStatus
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.GatewaySession
import ai.xopc.mobile.gateway.XopcLinkPathKind
import ai.xopc.mobile.gateway.XopcLinkPathSnapshot
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun GatewayProfilesScreen(
  state: ConnectionUiState,
  insets: PaddingValues,
  onBack: () -> Unit,
  onAdd: () -> Unit,
  onAddCloud: () -> Unit = onAdd,
  onAddScanQR: () -> Unit = onAdd,
  onAddPasteLink: () -> Unit = onAdd,
  onOpenCloudAccount: () -> Unit = {},
  onProbe: (String) -> Unit,
  onActivate: (String) -> Unit,
  onSelectRoute: (String, String) -> Unit,
  onRename: (String, String) -> Unit,
  onRemove: (String) -> Unit,
  onReprobeP2pNetwork: () -> Unit = { GatewaySession.reprobeActiveP2pNetwork() },
  p2pPathProvider: (String) -> XopcLinkPathSnapshot? = { gatewayId ->
    GatewaySession.activeP2pPathSnapshot(gatewayId)
  },
) {
  var detailId by rememberSaveable { mutableStateOf("") }
  var editingId by rememberSaveable { mutableStateOf("") }
  var editedName by rememberSaveable { mutableStateOf("") }
  var removingId by rememberSaveable { mutableStateOf("") }
  var showingAddSheet by rememberSaveable { mutableStateOf(false) }
  var refreshing by remember { mutableStateOf(false) }
  val scope = rememberCoroutineScope()
  val cloudRuntime by CloudRuntimeStatus.state.collectAsStateWithLifecycle()
  val cloudActions = LocalCloudAuthActions.current
  val statusColors = LocalStatusColors.current

  var activeP2pPath by remember { mutableStateOf<XopcLinkPathSnapshot?>(null) }
  var reprobingP2p by remember { mutableStateOf(false) }

  val cloudProfile = state.gatewayProfiles.firstOrNull { it.isCloud }
  val selfHostedProfiles = remember(state.gatewayProfiles) { state.gatewayProfiles.filterNot { it.isCloud } }

  val activeP2pGatewayId = state.profile?.takeIf { activeProfile ->
    !activeProfile.isCloud &&
      activeProfile.p2pLink != null &&
      activeProfile.routes.firstOrNull { it.id == activeProfile.activeRouteId }?.kind == "p2p"
  }?.gatewayId
  val activeProbeCheckedAt = activeP2pGatewayId?.let { state.gatewayProbes[it]?.result?.checkedAt }

  LaunchedEffect(activeP2pGatewayId, activeProbeCheckedAt) {
    if (activeP2pGatewayId == null) {
      activeP2pPath = null
      return@LaunchedEffect
    }
    val liveSnapshot = withContext(Dispatchers.IO) {
      runCatching { p2pPathProvider(activeP2pGatewayId) }.getOrNull()
    }
    activeP2pPath = liveSnapshot ?: state.gatewayProbes[activeP2pGatewayId]?.result?.p2pPath
  }

  LaunchedEffect(state.gatewayProfiles) {
    if (editingId.isNotEmpty() && state.gatewayProfiles.firstOrNull { it.gatewayId == editingId }?.name == editedName.trim()) {
      editingId = ""
    }
    if (detailId.isNotEmpty() && state.gatewayProfiles.none { it.gatewayId == detailId }) {
      detailId = ""
    }
  }

  XopcFloatingHeaderScaffold(
    modifier = Modifier.fillMaxSize().padding(insets).testTag("gateway-profiles-screen"),
    header = {
      XopcPageHeader(
        backTag = "gateways-back",
        onBack = onBack,
        backEnabled = !state.gatewayBusy,
        title = stringResource(R.string.connections_title),
      ) {
        XopcHeaderIconButton(
          onClick = { showingAddSheet = true },
          enabled = !state.gatewayBusy,
          accent = true,
          modifier = Modifier.testTag("gateways-add"),
        ) {
          ActionIcon(R.drawable.action_add, size = XopcDesignTokens.IconHeader, color = MaterialTheme.colorScheme.primary)
        }
      }
    },
  ) { headerTopPadding ->
    XopcPullToRefreshBox(
      isRefreshing = refreshing,
      onRefresh = {
        scope.launch {
          refreshing = true
          state.gatewayProfiles.forEach { onProbe(it.gatewayId) }
          delay(450L)
          refreshing = false
        }
      },
      modifier = Modifier.fillMaxSize(),
    ) {
      LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = headerTopPadding + 8.dp, bottom = 28.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        // Section 1: Cloud
        if (cloudProfile != null || cloudActions.enabled) {
          item(key = "section-cloud-header") {
            SettingsSectionLabel(R.string.connections_section_cloud)
          }
          item(key = "section-cloud-card") {
            Column(
              modifier = Modifier
                .fillMaxWidth()
                .clip(themedCorners(18))
                .background(MaterialTheme.colorScheme.surfaceContainerLow),
            ) {
              if (cloudProfile != null) {
                val active = state.profile?.gatewayId == cloudProfile.gatewayId
                val probe = state.gatewayProbes[cloudProfile.gatewayId]
                val email = cloudProfile.cloudEmail ?: cloudRuntime.bootstrap?.email.orEmpty()
                val cloudOffline = probe?.phase == "offline"
                val cloudOnline = !cloudOffline && (cloudRuntime.bootstrap?.cellReady == true || probe?.phase == "online")
                val statusLabel = stringResource(
                  when {
                    cloudOffline -> R.string.gateways_offline
                    cloudOnline -> R.string.cloud_instance_online
                    else -> R.string.cloud_instance_standby
                  },
                )
                val summary = if (email.isNotBlank()) "$email · $statusLabel" else statusLabel

                Row(
                  modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 64.dp)
                    .clickable(enabled = !state.gatewayBusy && !active) {
                      onActivate(cloudProfile.gatewayId)
                    }
                    .padding(start = 15.dp, end = 8.dp, top = 12.dp, bottom = 12.dp)
                    .testTag("gateway-select-${cloudProfile.gatewayId}"),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                  Box(
                    modifier = Modifier
                      .size(38.dp)
                      .clip(themedCorners(11))
                      .background(MaterialTheme.colorScheme.primaryContainer),
                    contentAlignment = Alignment.Center,
                  ) {
                    Icon(
                      painter = painterResource(R.drawable.ic_cloud_outline),
                      contentDescription = null,
                      tint = MaterialTheme.colorScheme.primary,
                      modifier = Modifier.size(20.dp),
                    )
                  }
                  Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(
                      text = cloudProfile.name,
                      style = MaterialTheme.typography.bodyLarge,
                      fontWeight = FontWeight.Medium,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                    )
                    Row(
                      verticalAlignment = Alignment.CenterVertically,
                      horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                      Box(
                        modifier = Modifier
                          .size(7.dp)
                          .clip(CircleShape)
                          .background(
                            when {
                              cloudOffline -> MaterialTheme.colorScheme.error
                              cloudOnline -> statusColors.success
                              else -> MaterialTheme.colorScheme.onSurfaceVariant
                            },
                          ),
                      )
                      Text(
                        text = summary,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                      )
                    }
                  }
                  if (active) {
                    ActionIcon(
                      R.drawable.action_check_circle,
                      size = 18.dp,
                      color = MaterialTheme.colorScheme.primary,
                    )
                  }
                  IconButton(
                    onClick = onOpenCloudAccount,
                    modifier = Modifier.size(36.dp).testTag("gateway-cloud-info"),
                  ) {
                    Icon(
                      painter = painterResource(R.drawable.ic_info_circle),
                      contentDescription = stringResource(R.string.cloud_account_section),
                      tint = MaterialTheme.colorScheme.onSurfaceVariant,
                      modifier = Modifier.size(19.dp),
                    )
                  }
                }
              } else {
                Row(
                  modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 60.dp)
                    .clickable(enabled = !state.gatewayBusy, onClick = onAddCloud)
                    .padding(horizontal = 15.dp, vertical = 12.dp)
                    .testTag("connections-inline-cloud-signin"),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                  Box(
                    modifier = Modifier
                      .size(38.dp)
                      .clip(themedCorners(11))
                      .background(MaterialTheme.colorScheme.primaryContainer),
                    contentAlignment = Alignment.Center,
                  ) {
                    Icon(
                      painter = painterResource(R.drawable.ic_cloud_outline),
                      contentDescription = null,
                      tint = MaterialTheme.colorScheme.primary,
                      modifier = Modifier.size(20.dp),
                    )
                  }
                  Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(
                      text = stringResource(R.string.cloud_signin_title),
                      style = MaterialTheme.typography.bodyLarge,
                      fontWeight = FontWeight.SemiBold,
                      color = MaterialTheme.colorScheme.primary,
                    )
                    Text(
                      text = stringResource(R.string.connections_cloud_signin_hint),
                      style = MaterialTheme.typography.bodySmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                    )
                  }
                  ActionIcon(
                    R.drawable.action_chevron_right,
                    size = 16.dp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                  )
                }
              }
            }
          }
        }

        // Section 2: Self-Hosted
        item(key = "section-self-hosted-header") {
          SettingsSectionLabel(R.string.connections_section_self_hosted)
        }
        item(key = "section-self-hosted-card") {
          if (selfHostedProfiles.isEmpty()) {
            Column(
              modifier = Modifier
                .fillMaxWidth()
                .clip(themedCorners(18))
                .background(MaterialTheme.colorScheme.surfaceContainerLow)
                .padding(horizontal = 18.dp, vertical = 22.dp),
              horizontalAlignment = Alignment.CenterHorizontally,
              verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              Text(
                text = stringResource(R.string.connections_self_hosted_empty_title),
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
              )
              Text(
                text = stringResource(R.string.connections_self_hosted_empty_subtitle),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
              )
            }
          } else {
            Column(
              modifier = Modifier
                .fillMaxWidth()
                .clip(themedCorners(18))
                .background(MaterialTheme.colorScheme.surfaceContainerLow),
            ) {
              selfHostedProfiles.forEachIndexed { idx, profile ->
                val id = profile.gatewayId
                val active = state.profile?.gatewayId == id
                val probe = state.gatewayProbes[id]
                val isActiveP2p = active &&
                  profile.p2pLink != null &&
                  profile.routes.firstOrNull { it.id == profile.activeRouteId }?.kind == "p2p"
                val p2pPath = if (isActiveP2p) activeP2pPath ?: probe?.result?.p2pPath else null

                val statusDotColor = when (probe?.phase) {
                  "online" -> statusColors.success
                  "degraded" -> MaterialTheme.colorScheme.tertiary
                  "offline" -> MaterialTheme.colorScheme.error
                  else -> MaterialTheme.colorScheme.onSurfaceVariant
                }
                val summaryText = if (p2pPath != null) {
                  formatP2pPathSummary(stringResource(p2pPathKindStringRes(p2pPath.selectedKind)), p2pPath.rttMs)
                } else {
                  stringResource(
                    when (probe?.phase) {
                      "online" -> R.string.gateways_online
                      "degraded" -> R.string.gateways_degraded
                      "offline" -> R.string.gateways_offline
                      else -> R.string.gateways_checking
                    },
                  ) + (probe?.result?.let { " · ${it.latencyMs} ms" } ?: "")
                }

                Row(
                  modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 64.dp)
                    .clickable(enabled = !state.gatewayBusy) {
                      if (!active && probe?.phase in setOf("online", "degraded")) {
                        onActivate(id)
                      } else if (!active) {
                        detailId = id
                        onProbe(id)
                      }
                    }
                    .padding(start = 15.dp, end = 8.dp, top = 12.dp, bottom = 12.dp)
                    .testTag("gateway-select-$id"),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                  Box(
                    modifier = Modifier
                      .size(38.dp)
                      .clip(themedCorners(11))
                      .background(MaterialTheme.colorScheme.surfaceContainer),
                    contentAlignment = Alignment.Center,
                  ) {
                    Icon(
                      painter = painterResource(R.drawable.material_laptop_mac),
                      contentDescription = null,
                      tint = MaterialTheme.colorScheme.onSurface,
                      modifier = Modifier.size(20.dp),
                    )
                  }
                  Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                    Text(
                      text = profile.name,
                      style = MaterialTheme.typography.bodyLarge,
                      fontWeight = FontWeight.Medium,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                    )
                    Row(
                      verticalAlignment = Alignment.CenterVertically,
                      horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                      Box(
                        modifier = Modifier
                          .size(7.dp)
                          .clip(CircleShape)
                          .background(statusDotColor),
                      )
                      Text(
                        text = summaryText,
                        style = MaterialTheme.typography.bodySmall,
                        color = if (probe?.phase == "offline") MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = if (p2pPath != null) Modifier.testTag("gateway-p2p-path-$id") else Modifier,
                      )
                    }
                  }
                  if (active) {
                    ActionIcon(
                      R.drawable.action_check_circle,
                      size = 18.dp,
                      color = MaterialTheme.colorScheme.primary,
                    )
                  }
                  IconButton(
                    onClick = { detailId = id },
                    modifier = Modifier.size(36.dp).testTag("gateway-detail-$id"),
                  ) {
                    Icon(
                      painter = painterResource(R.drawable.ic_info_circle),
                      contentDescription = stringResource(R.string.gateways_details),
                      tint = MaterialTheme.colorScheme.onSurfaceVariant,
                      modifier = Modifier.size(19.dp),
                    )
                  }
                }

                if (idx < selfHostedProfiles.lastIndex) {
                  HorizontalDivider(
                    modifier = Modifier.padding(start = 65.dp, end = 15.dp),
                    color = MaterialTheme.colorScheme.outlineVariant,
                  )
                }
              }
            }
          }
        }

        item(key = "connections-footer") {
          Text(
            text = stringResource(R.string.connections_footer_note),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 4.dp, vertical = 4.dp),
          )
        }

        if (state.gatewayError != null) {
          item(key = "connections-error") {
            Text(
              text = stringResource(
                if (state.gatewayError == "ROUTE_SWITCH_FAILED") R.string.gateways_route_failed else R.string.gateways_failed,
              ),
              color = MaterialTheme.colorScheme.error,
              modifier = Modifier.testTag("gateways-error"),
            )
          }
        }
      }
    }
  }

  // Smart Compact Add Connection Sheet
  if (showingAddSheet) {
    val hasCloud = cloudProfile != null
    XopcBottomSheet(
      preset = XopcSheetPreset.Compact,
      onDismissRequest = { showingAddSheet = false },
      containerColor = MaterialTheme.colorScheme.background,
    ) {
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 20.dp, vertical = 4.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        XopcSheetHeader(
          title = stringResource(if (hasCloud) R.string.add_connection_sheet_title_self_hosted else R.string.add_connection_sheet_title),
          onClose = { showingAddSheet = false },
        )
        Column(
          modifier = Modifier
            .fillMaxWidth()
            .clip(themedCorners(18))
            .background(MaterialTheme.colorScheme.surfaceContainerLow),
        ) {
          if (!hasCloud && cloudActions.enabled) {
            AddSheetRow(
              iconRes = R.drawable.ic_cloud_outline,
              accentIcon = true,
              title = stringResource(R.string.cloud_signin_title),
              badge = stringResource(R.string.onboarding_recommended_badge),
              subtitle = stringResource(R.string.add_connection_cloud_subtitle),
              tag = "add-sheet-cloud",
              onClick = {
                showingAddSheet = false
                onAddCloud()
              },
            )
            HorizontalDivider(
              modifier = Modifier.padding(start = 64.dp, end = 14.dp),
              color = MaterialTheme.colorScheme.outlineVariant,
            )
            AddSheetRow(
              iconRes = R.drawable.material_laptop_mac,
              accentIcon = false,
              title = stringResource(R.string.add_connection_self_hosted_title),
              badge = null,
              subtitle = stringResource(R.string.add_connection_self_hosted_subtitle),
              tag = "add-sheet-self-hosted",
              onClick = {
                showingAddSheet = false
                onAdd()
              },
            )
          } else {
            AddSheetRow(
              iconRes = R.drawable.material_laptop_mac,
              accentIcon = true,
              title = stringResource(R.string.add_connection_scan_title),
              badge = null,
              subtitle = stringResource(R.string.add_connection_scan_subtitle),
              tag = "add-sheet-scan",
              onClick = {
                showingAddSheet = false
                onAddScanQR()
              },
            )
            HorizontalDivider(
              modifier = Modifier.padding(start = 64.dp, end = 14.dp),
              color = MaterialTheme.colorScheme.outlineVariant,
            )
            AddSheetRow(
              iconRes = R.drawable.action_link,
              accentIcon = false,
              title = stringResource(R.string.pairing_manual),
              badge = null,
              subtitle = stringResource(R.string.add_connection_link_subtitle),
              tag = "add-sheet-paste-link",
              onClick = {
                showingAddSheet = false
                onAddPasteLink()
              },
            )
          }
        }
        if (hasCloud) {
          Text(
            text = stringResource(R.string.add_connection_companion_note),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 4.dp),
          )
        }
      }
    }
  }

  // Host Detail Sheet
  val detailProfile = state.gatewayProfiles.firstOrNull { it.gatewayId == detailId }
  if (detailProfile != null) {
    val id = detailProfile.gatewayId
    val active = state.profile?.gatewayId == id
    val probe = state.gatewayProbes[id]
    val isActiveP2p = active &&
      detailProfile.p2pLink != null &&
      detailProfile.routes.firstOrNull { it.id == detailProfile.activeRouteId }?.kind == "p2p"
    val p2pPath = if (isActiveP2p) activeP2pPath ?: probe?.result?.p2pPath else null

    XopcBottomSheet(
      preset = XopcSheetPreset.Large,
      onDismissRequest = { detailId = ""; editingId = "" },
      containerColor = MaterialTheme.colorScheme.background,
    ) {
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .verticalScroll(rememberScrollState())
          .padding(horizontal = 20.dp, vertical = 4.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        XopcSheetHeader(
          title = detailProfile.name,
          onClose = { detailId = ""; editingId = "" },
        )

        Column(
          modifier = Modifier
            .fillMaxWidth()
            .clip(themedCorners(16))
            .background(MaterialTheme.colorScheme.surfaceContainerLow)
            .padding(16.dp),
          verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          DetailMetaRow(
            label = stringResource(R.string.gateways_server_version_label),
            value = probe?.result?.version ?: "—",
          )
          DetailMetaRow(
            label = stringResource(R.string.gateways_address_label),
            value = gatewayOrigin(detailProfile),
          )
          if (p2pPath != null) {
            DetailMetaRow(
              label = stringResource(R.string.gateways_live_path_label),
              value = formatP2pPathSummary(stringResource(p2pPathKindStringRes(p2pPath.selectedKind)), p2pPath.rttMs),
            )
          }
          if (probe?.phase == "offline") {
            Text(
              text = stringResource(
                when (probe.error) {
                  "DEVICE_AUTH_DENIED", "NOT_PAIRED" -> R.string.gateways_probe_auth
                  "GATEWAY_IDENTITY_MISMATCH" -> R.string.gateways_probe_identity
                  else -> R.string.gateways_probe_network
                },
              ),
              color = MaterialTheme.colorScheme.error,
              style = MaterialTheme.typography.bodySmall,
            )
          }
        }

        if (!active) {
          Button(
            onClick = { onActivate(id); detailId = "" },
            enabled = !state.gatewayBusy && probe?.phase in setOf("online", "degraded"),
            shape = themedCorners(14),
            modifier = Modifier.fillMaxWidth().testTag("gateway-switch-$id"),
          ) {
            Text(stringResource(R.string.gateways_switch), fontWeight = FontWeight.SemiBold)
          }
        }

        Column(
          modifier = Modifier
            .fillMaxWidth()
            .clip(themedCorners(16))
            .background(MaterialTheme.colorScheme.surfaceContainerLow),
        ) {
          DetailActionRow(
            title = stringResource(R.string.gateways_check),
            accent = true,
            enabled = !state.gatewayBusy && probe?.phase != "checking",
            tag = "gateway-check-$id",
            onClick = { onProbe(id) },
          )
          if (isActiveP2p) {
            HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.outlineVariant)
            DetailActionRow(
              title = stringResource(if (reprobingP2p) R.string.gateways_p2p_reprobing else R.string.gateways_p2p_reprobe),
              accent = true,
              enabled = !state.gatewayBusy && !reprobingP2p,
              tag = "gateway-p2p-reprobe-$id",
              onClick = {
                if (!reprobingP2p) {
                  reprobingP2p = true
                  scope.launch {
                    try {
                      withContext(Dispatchers.IO) { runCatching { onReprobeP2pNetwork() } }
                      onProbe(id)
                      val immediate = withContext(Dispatchers.IO) { runCatching { p2pPathProvider(id) }.getOrNull() }
                      if (immediate != null) activeP2pPath = immediate
                      delay(1_600L)
                      val followUp = withContext(Dispatchers.IO) { runCatching { p2pPathProvider(id) }.getOrNull() }
                      if (followUp != null) activeP2pPath = followUp
                    } finally {
                      reprobingP2p = false
                    }
                  }
                }
              },
            )
          }
        }

        if (active && detailProfile.routes.size > 1) {
          SettingsSectionLabel(R.string.gateways_routes)
          Column(
            modifier = Modifier
              .fillMaxWidth()
              .clip(themedCorners(16))
              .background(MaterialTheme.colorScheme.surfaceContainerLow),
          ) {
            detailProfile.routes.forEachIndexed { rIdx, route ->
              val selected = route.id == detailProfile.activeRouteId
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .clickable(enabled = !state.gatewayBusy && !selected) { onSelectRoute(id, route.id) }
                  .padding(horizontal = 16.dp, vertical = 12.dp)
                  .testTag("gateway-route-${route.id}"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
              ) {
                Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                  Text(
                    text = stringResource(
                      when (route.kind) {
                        "p2p" -> R.string.gateways_route_p2p
                        "tailscale" -> R.string.gateways_route_tailscale
                        "xopc-secure-link" -> R.string.gateways_route_public
                        else -> R.string.gateways_route_https
                      },
                    ),
                    style = MaterialTheme.typography.bodyMedium,
                    fontWeight = FontWeight.Medium,
                  )
                  Text(
                    text = formatGatewayRouteUrl(route.url),
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                  )
                }
                if (selected) {
                  ActionIcon(R.drawable.action_check_circle, size = 18.dp, color = MaterialTheme.colorScheme.primary)
                }
              }
              if (rIdx < detailProfile.routes.lastIndex) {
                HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.outlineVariant)
              }
            }
          }
        }

        if (editingId == id) {
          Column(
            modifier = Modifier
              .fillMaxWidth()
              .clip(themedCorners(16))
              .background(MaterialTheme.colorScheme.surfaceContainerLow)
              .padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            OutlinedTextField(
              value = editedName,
              onValueChange = { editedName = it.take(80) },
              modifier = Modifier.fillMaxWidth().testTag("gateway-name"),
              label = { Text(stringResource(R.string.gateways_name)) },
              singleLine = true,
            )
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
              TextButton(onClick = { editingId = "" }, enabled = !state.gatewayBusy) {
                Text(stringResource(R.string.conversations_cancel))
              }
              TextButton(
                onClick = { onRename(id, editedName) },
                enabled = !state.gatewayBusy && editedName.isNotBlank(),
                modifier = Modifier.testTag("gateway-rename-save"),
              ) {
                Text(stringResource(R.string.progress_save))
              }
            }
          }
        } else {
          Column(
            modifier = Modifier
              .fillMaxWidth()
              .clip(themedCorners(16))
              .background(MaterialTheme.colorScheme.surfaceContainerLow),
          ) {
            DetailActionRow(
              title = stringResource(R.string.gateways_rename),
              accent = false,
              enabled = !state.gatewayBusy,
              tag = "gateway-rename-$id",
              onClick = { editingId = id; editedName = detailProfile.name },
            )
            if (!detailProfile.isCloud) {
              HorizontalDivider(modifier = Modifier.padding(horizontal = 16.dp), color = MaterialTheme.colorScheme.outlineVariant)
              DetailActionRow(
                title = stringResource(R.string.gateways_remove),
                destructive = true,
                enabled = !state.gatewayBusy,
                tag = "gateway-remove-$id",
                onClick = { removingId = id },
              )
            }
          }
        }
      }
    }
  }

  if (removingId.isNotBlank()) {
    XopcConfirmDialog(
      onDismiss = { removingId = "" },
      onConfirm = {
        val id = removingId
        removingId = ""
        if (detailId == id) detailId = ""
        onRemove(id)
      },
      title = stringResource(R.string.gateways_remove),
      message = stringResource(R.string.gateways_remove_hint),
      confirmLabel = stringResource(R.string.gateways_remove),
      cancelLabel = stringResource(R.string.conversations_cancel),
      destructive = true,
      confirmTag = "gateway-remove-confirm",
    )
  }
}

@Composable
private fun AddSheetRow(
  iconRes: Int,
  accentIcon: Boolean,
  title: String,
  badge: String?,
  subtitle: String,
  tag: String,
  onClick: () -> Unit,
) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clickable(onClick = onClick)
      .padding(horizontal = 14.dp, vertical = 13.dp)
      .testTag(tag),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Box(
      modifier = Modifier
        .size(38.dp)
        .clip(themedCorners(11))
        .background(if (accentIcon) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surfaceContainer),
      contentAlignment = Alignment.Center,
    ) {
      Icon(
        painter = painterResource(iconRes),
        contentDescription = null,
        tint = if (accentIcon) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface,
        modifier = Modifier.size(19.dp),
      )
    }
    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        Text(
          text = title,
          style = MaterialTheme.typography.bodyMedium,
          fontWeight = FontWeight.SemiBold,
          color = MaterialTheme.colorScheme.onSurface,
        )
        if (!badge.isNullOrBlank()) {
          Text(
            text = badge,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.primary,
            modifier = Modifier
              .clip(CircleShape)
              .background(MaterialTheme.colorScheme.primaryContainer)
              .padding(horizontal = 6.dp, vertical = 2.dp),
          )
        }
      }
      Text(
        text = subtitle,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
    }
    ActionIcon(
      R.drawable.action_chevron_right,
      size = 15.dp,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
  }
}

@Composable
private fun DetailMetaRow(label: String, value: String) {
  Row(
    modifier = Modifier.fillMaxWidth(),
    horizontalArrangement = Arrangement.SpaceBetween,
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Text(
      text = label,
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    Text(
      text = value,
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurface,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )
  }
}

@Composable
private fun DetailActionRow(
  title: String,
  accent: Boolean = false,
  destructive: Boolean = false,
  enabled: Boolean = true,
  tag: String,
  onClick: () -> Unit,
) {
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .heightIn(min = 50.dp)
      .clickable(enabled = enabled, onClick = onClick)
      .padding(horizontal = 16.dp)
      .testTag(tag),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Text(
      text = title,
      style = MaterialTheme.typography.bodyLarge,
      color = when {
        destructive -> MaterialTheme.colorScheme.error
        accent -> MaterialTheme.colorScheme.primary
        else -> MaterialTheme.colorScheme.onSurface
      },
    )
  }
}

private fun gatewayOrigin(profile: GatewayProfile): String = formatGatewayRouteUrl(
  profile.routes.firstOrNull { it.id == profile.activeRouteId }?.url.orEmpty(),
)

internal fun formatGatewayRouteUrl(url: String): String {
  if (url.startsWith("xopc-p2p://")) {
    val id = url.removePrefix("xopc-p2p://")
    return if (id.length > 16) "XOPC Link · ${id.take(8)}…${id.takeLast(6)}" else "XOPC Link · $id"
  }
  return url.removePrefix("https://")
}

internal fun p2pPathKindStringRes(kind: XopcLinkPathKind): Int = when (kind) {
  XopcLinkPathKind.DIRECT_LAN -> R.string.gateways_p2p_path_lan
  XopcLinkPathKind.DIRECT_IPV6 -> R.string.gateways_p2p_path_ipv6
  XopcLinkPathKind.DIRECT_IPV4 -> R.string.gateways_p2p_path_ipv4
  XopcLinkPathKind.RELAY -> R.string.gateways_p2p_path_relay
  XopcLinkPathKind.UNKNOWN -> R.string.gateways_p2p_path_unknown
}

internal fun formatP2pPathSummary(kindLabel: String, rttMs: Long?): String =
  if (rttMs != null) "$kindLabel · $rttMs ms" else kindLabel
