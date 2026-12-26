package ai.xopc.mobile.ui.main

import ai.xopc.mobile.theme.themedCorners
import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.GatewaySession
import ai.xopc.mobile.gateway.XopcLinkPathKind
import ai.xopc.mobile.gateway.XopcLinkPathSnapshot
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.size
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun GatewayProfilesScreen(state: ConnectionUiState, insets: PaddingValues,
  onBack: () -> Unit, onAdd: () -> Unit,
  onProbe: (String) -> Unit, onActivate: (String) -> Unit,
  onSelectRoute: (String, String) -> Unit,
  onRename: (String, String) -> Unit, onRemove: (String) -> Unit,
  onReprobeP2pNetwork: () -> Unit = { GatewaySession.reprobeActiveP2pNetwork() },
  p2pPathProvider: (String) -> XopcLinkPathSnapshot? = { gatewayId ->
    GatewaySession.activeP2pPathSnapshot(gatewayId)
  }) {
  var expandedId by rememberSaveable { mutableStateOf("") }
  var editingId by rememberSaveable { mutableStateOf("") }
  var editedName by rememberSaveable { mutableStateOf("") }
  var removingId by rememberSaveable { mutableStateOf("") }
  val scope = rememberCoroutineScope()
  var activeP2pPath by remember { mutableStateOf<XopcLinkPathSnapshot?>(null) }
  var reprobingP2p by remember { mutableStateOf(false) }
  val activeP2pGatewayId = state.profile?.takeIf { activeProfile ->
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
    if (editingId.isNotEmpty() && state.gatewayProfiles.firstOrNull { it.gatewayId == editingId }
        ?.name == editedName.trim()) editingId = ""
  }
  XopcFloatingHeaderScaffold(
    modifier = Modifier.fillMaxSize().padding(insets).testTag("gateway-profiles-screen"),
    header = {
      XopcPageHeader("gateways-back", onBack, backEnabled = !state.gatewayBusy,
        title = stringResource(R.string.gateways_heading)) {
        XopcHeaderIconButton(onClick = onAdd, enabled = !state.gatewayBusy, accent = true,
          modifier = Modifier.testTag("gateways-add")) {
          ActionIcon(R.drawable.action_add, size = XopcDesignTokens.IconHeader, color = MaterialTheme.colorScheme.primary)
        }
      }
    },
  ) { headerTopPadding ->
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = headerTopPadding + 4.dp, bottom = 24.dp),
      verticalArrangement = Arrangement.spacedBy(12.dp)) {
      item {
        Text(
          stringResource(R.string.gateways_hint),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.padding(bottom = 4.dp),
        )
      }
      items(state.gatewayProfiles, key = { it.gatewayId }) { profile ->
        val id = profile.gatewayId
        val active = state.profile?.gatewayId == id
        val probe = state.gatewayProbes[id]
        val isActiveP2p = active &&
          profile.p2pLink != null &&
          profile.routes.firstOrNull { it.id == profile.activeRouteId }?.kind == "p2p"
        val p2pPath = if (isActiveP2p) activeP2pPath ?: probe?.result?.p2pPath else null
        Column(Modifier.fillMaxWidth().background(if (active) MaterialTheme.colorScheme.primaryContainer
          else MaterialTheme.colorScheme.surfaceContainerLow, themedCorners(18))
          .padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
          Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).clip(themedCorners(12))
            .clickable { expandedId = if (expandedId == id) "" else id }
            .testTag("gateway-select-$id"), verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Box(
              Modifier
                .size(10.dp)
                .background(
                  if (probe?.phase == "offline") MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primary,
                  androidx.compose.foundation.shape.CircleShape,
                ),
            )
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
              Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(profile.name, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium,
                  maxLines = 1, overflow = TextOverflow.Ellipsis)
                if (profile.isCloud) {
                  Text(
                    stringResource(R.string.cloud_badge),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier
                      .clip(themedCorners(6))
                      .background(MaterialTheme.colorScheme.primary.copy(alpha = 0.12f))
                      .padding(horizontal = 6.dp, vertical = 2.dp),
                  )
                }
              }
              Text(
                if (profile.isCloud && !profile.cloudEmail.isNullOrBlank()) profile.cloudEmail
                else gatewayOrigin(profile),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
              Text(
                if (profile.isCloud) gatewayOrigin(profile)
                else stringResource(R.string.gateways_server_version, probe?.result?.version ?: "—"),
                style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1, overflow = TextOverflow.Ellipsis,
              )
            }
            if (active) Text(stringResource(R.string.gateways_current),
              color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.labelSmall)
            ActionIcon(
              R.drawable.action_chevron_down,
              size = 16.dp,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.graphicsLayer {
                rotationZ = if (expandedId == id) 180f else 0f
              },
            )
          }
          Text(stringResource(when (probe?.phase) {
            "online" -> R.string.gateways_online
            "degraded" -> R.string.gateways_degraded
            "offline" -> R.string.gateways_offline
            else -> R.string.gateways_checking
          }) + (probe?.result?.let { " · ${it.latencyMs} ms" } ?: ""),
            style = MaterialTheme.typography.bodySmall,
            color = if (probe?.phase == "offline") MaterialTheme.colorScheme.error
              else MaterialTheme.colorScheme.onSurfaceVariant)
          if (p2pPath != null) {
            val pathLabel = stringResource(p2pPathKindStringRes(p2pPath.selectedKind))
            Text(
              formatP2pPathSummary(pathLabel, p2pPath.rttMs),
              style = MaterialTheme.typography.labelMedium,
              color = if (p2pPath.selectedKind == XopcLinkPathKind.RELAY) MaterialTheme.colorScheme.onSurfaceVariant
                else MaterialTheme.colorScheme.primary,
              modifier = Modifier.testTag("gateway-p2p-path-$id"),
            )
          }
          if (expandedId == id) {
            if (probe?.phase == "offline") Text(stringResource(when (probe.error) {
              "DEVICE_AUTH_DENIED", "NOT_PAIRED" -> R.string.gateways_probe_auth
              "GATEWAY_IDENTITY_MISMATCH" -> R.string.gateways_probe_identity
              else -> R.string.gateways_probe_network
            }), color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
            probe?.result?.let { result ->
              Text(formatGatewayRouteUrl(result.routeUrl), style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1,
                overflow = TextOverflow.Ellipsis)
            }
            if (!active) Button(onClick = { onActivate(id) },
              enabled = !state.gatewayBusy && probe?.phase in setOf("online", "degraded"),
              modifier = Modifier.fillMaxWidth().testTag("gateway-switch-$id")) {
              Text(stringResource(R.string.gateways_switch))
            }
            if (active && profile.routes.size > 1) {
              Text(stringResource(R.string.gateways_routes), style = MaterialTheme.typography.titleSmall)
              profile.routes.forEach { route ->
                val selected = route.id == profile.activeRouteId
                OutlinedButton(onClick = { onSelectRoute(id, route.id) }, enabled = !state.gatewayBusy && !selected,
                  modifier = Modifier.fillMaxWidth().testTag("gateway-route-${route.id}")) {
                  Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(stringResource(when (route.kind) {
                      "p2p" -> R.string.gateways_route_p2p
                      "tailscale" -> R.string.gateways_route_tailscale
                      "xopc-secure-link" -> R.string.gateways_route_public
                      else -> R.string.gateways_route_https
                    }) + if (selected) " · ${stringResource(R.string.gateways_route_current)}" else "")
                    Text(formatGatewayRouteUrl(route.url), style = MaterialTheme.typography.bodySmall, maxLines = 2,
                      overflow = TextOverflow.Ellipsis)
                  }
                }
              }
            }
            OutlinedButton(onClick = { onProbe(id) },
              enabled = !state.gatewayBusy && probe?.phase != "checking",
              modifier = Modifier.fillMaxWidth().testTag("gateway-check-$id")) {
              Text(stringResource(R.string.gateways_check))
            }
            if (isActiveP2p) {
              OutlinedButton(
                onClick = {
                  if (!reprobingP2p) {
                    reprobingP2p = true
                    scope.launch {
                      try {
                        withContext(Dispatchers.IO) {
                          runCatching { onReprobeP2pNetwork() }
                        }
                        onProbe(id)
                        val immediate = withContext(Dispatchers.IO) {
                          runCatching { p2pPathProvider(id) }.getOrNull()
                        }
                        if (immediate != null) activeP2pPath = immediate
                        delay(1_600L)
                        val followUp = withContext(Dispatchers.IO) {
                          runCatching { p2pPathProvider(id) }.getOrNull()
                        }
                        if (followUp != null) activeP2pPath = followUp
                      } finally {
                        reprobingP2p = false
                      }
                    }
                  }
                },
                enabled = !state.gatewayBusy && !reprobingP2p,
                modifier = Modifier.fillMaxWidth().testTag("gateway-p2p-reprobe-$id"),
              ) {
                Text(stringResource(if (reprobingP2p) R.string.gateways_p2p_reprobing else R.string.gateways_p2p_reprobe))
              }
            }
            if (editingId == id) {
              OutlinedTextField(editedName, { editedName = it.take(80) },
                modifier = Modifier.fillMaxWidth().testTag("gateway-name"),
                label = { Text(stringResource(R.string.gateways_name)) }, singleLine = true)
              Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                TextButton(onClick = { editingId = "" }, enabled = !state.gatewayBusy) {
                  Text(stringResource(R.string.conversations_cancel))
                }
                TextButton(onClick = { onRename(id, editedName) },
                  enabled = !state.gatewayBusy && editedName.isNotBlank(),
                  modifier = Modifier.testTag("gateway-rename-save")) {
                  Text(stringResource(R.string.progress_save))
                }
              }
            } else Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
              TextButton(onClick = { editingId = id; editedName = profile.name }, enabled = !state.gatewayBusy) {
                Text(stringResource(R.string.gateways_rename))
              }
              TextButton(onClick = { removingId = id }, enabled = !state.gatewayBusy,
                modifier = Modifier.testTag("gateway-remove-$id")) {
                Text(stringResource(R.string.gateways_remove), color = MaterialTheme.colorScheme.error)
              }
            }
          }
        }
      }
      if (state.gatewayProfiles.isEmpty()) item {
        Text(stringResource(R.string.gateways_empty), color = MaterialTheme.colorScheme.onSurfaceVariant)
      }
      if (state.gatewayError != null) item {
        Text(stringResource(if (state.gatewayError == "ROUTE_SWITCH_FAILED") R.string.gateways_route_failed else R.string.gateways_failed),
          color = MaterialTheme.colorScheme.error,
          modifier = Modifier.testTag("gateways-error"))
      }
    }
  }
  if (removingId.isNotBlank()) XopcConfirmDialog(
    onDismiss = { removingId = "" },
    onConfirm = {
      val id = removingId; removingId = ""; onRemove(id)
    },
    title = stringResource(R.string.gateways_remove),
    message = stringResource(R.string.gateways_remove_hint),
    confirmLabel = stringResource(R.string.gateways_remove),
    cancelLabel = stringResource(R.string.conversations_cancel),
    destructive = true,
    confirmTag = "gateway-remove-confirm",
  )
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
