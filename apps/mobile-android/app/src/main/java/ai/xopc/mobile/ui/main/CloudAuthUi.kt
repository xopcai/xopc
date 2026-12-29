package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.CLOUD_CONSOLE_BILLING_URL
import ai.xopc.mobile.gateway.CloudAuthProviders
import ai.xopc.mobile.gateway.CloudBootstrap
import ai.xopc.mobile.gateway.CloudCompanionDevice
import ai.xopc.mobile.gateway.CloudRuntimeStatus
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

internal data class CloudAuthActions(
  val enabled: Boolean = false,
  val fetchAuthProviders: suspend () -> CloudAuthProviders? = { null },
  val startSocialSignIn: suspend (String) -> Result<String> = { Result.failure(UnsupportedOperationException()) },
  val completeSocialSignIn: suspend (String?, String) -> Result<Unit> = { _, _ -> Result.failure(UnsupportedOperationException()) },
  val sendOtp: suspend (String) -> Result<Unit> = { Result.failure(UnsupportedOperationException()) },
  val signInWithOtp: suspend (String, String) -> Result<Unit> = { _, _ -> Result.failure(UnsupportedOperationException()) },
  val refreshBootstrap: suspend () -> CloudBootstrap? = { null },
  val fetchCompanionDevices: suspend () -> List<CloudCompanionDevice> = { emptyList() },
  val setCompanionPaused: suspend (String, Boolean) -> Result<Unit> = { _, _ -> Result.failure(UnsupportedOperationException()) },
  val redeemInvite: suspend (String) -> Result<Unit> = { Result.failure(UnsupportedOperationException()) },
  val joinWaitlist: suspend () -> Result<Unit> = { Result.failure(UnsupportedOperationException()) },
  val signOutCloud: (String) -> Unit = {},
  val deleteCloudAccount: suspend (String) -> Result<Unit> = { Result.failure(UnsupportedOperationException()) },
)

internal val LocalCloudAuthActions = staticCompositionLocalOf { CloudAuthActions() }

@Composable
internal fun CloudRuntimeBanner(
  visible: Boolean,
  modifier: Modifier = Modifier,
) {
  val runtime by CloudRuntimeStatus.state.collectAsStateWithLifecycle()
  val actions = LocalCloudAuthActions.current
  val uriHandler = LocalUriHandler.current
  val showBanner = visible && (runtime.inviteRequired || runtime.isWaking || runtime.insufficientCredits)

  var elapsedSec by remember(runtime.wakeStartedAtMs) { mutableIntStateOf(0) }
  LaunchedEffect(runtime.isWaking, runtime.wakeStartedAtMs) {
    if (!runtime.isWaking) {
      elapsedSec = 0
      return@LaunchedEffect
    }
    val startedAt = runtime.wakeStartedAtMs ?: System.currentTimeMillis()
    while (true) {
      elapsedSec = ((System.currentTimeMillis() - startedAt) / 1_000L).toInt().coerceAtLeast(0)
      delay(1_000L)
    }
  }

  AnimatedVisibility(
    visible = showBanner,
    enter = fadeIn() + slideInVertically { -it / 2 },
    exit = fadeOut() + slideOutVertically { -it / 2 },
    modifier = modifier.fillMaxWidth(),
  ) {
    when {
      runtime.inviteRequired -> {
        CloudInviteGateBanner(
          revoked = runtime.accessRevoked,
          waitlistPending = runtime.waitlistStatus == "pending",
          reason = runtime.accessReason,
          actions = actions,
        )
      }
      runtime.insufficientCredits -> {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 4.dp)
            .clip(themedCorners(16))
            .background(MaterialTheme.colorScheme.surfaceContainerHigh)
            .padding(start = 14.dp, end = 6.dp, top = 8.dp, bottom = 8.dp)
            .testTag("cloud-credits-banner"),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
              text = stringResource(R.string.cloud_credits_exhausted_title),
              style = MaterialTheme.typography.labelLarge,
              fontWeight = FontWeight.SemiBold,
              color = MaterialTheme.colorScheme.error,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
            Text(
              text = stringResource(R.string.cloud_credits_exhausted_hint),
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 2,
              overflow = TextOverflow.Ellipsis,
            )
          }
          TextButton(onClick = { runCatching { uriHandler.openUri(CLOUD_CONSOLE_BILLING_URL) } }) {
            Text(stringResource(R.string.cloud_open_console), color = MaterialTheme.colorScheme.primary)
          }
        }
      }
      runtime.isWaking -> {
        Box(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 2.dp),
          contentAlignment = Alignment.Center,
        ) {
          Row(
            modifier = Modifier
              .clip(CircleShape)
              .background(MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.96f))
              .padding(horizontal = 14.dp, vertical = 7.dp)
              .testTag("cloud-waking-banner"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            CircularProgressIndicator(
              modifier = Modifier.size(13.dp),
              strokeWidth = 1.8.dp,
              color = MaterialTheme.colorScheme.primary,
            )
            val label = stringResource(R.string.cloud_waking_title)
            Text(
              text = if (elapsedSec >= 2) "$label · ${elapsedSec}s" else label,
              style = MaterialTheme.typography.labelMedium,
              fontWeight = FontWeight.Medium,
              color = MaterialTheme.colorScheme.onSurface,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }
      }
    }
  }
}

@Composable
internal fun CloudInviteGateScreen(
  profile: GatewayProfile,
  insets: androidx.compose.foundation.layout.PaddingValues,
  onOpenGateways: (() -> Unit)? = null,
  modifier: Modifier = Modifier,
) {
  val runtime by CloudRuntimeStatus.state.collectAsStateWithLifecycle()
  val actions = LocalCloudAuthActions.current
  val isZh = androidx.compose.ui.platform.LocalConfiguration.current.locales[0].language == "zh"
  val email = runtime.bootstrap?.email?.takeIf(String::isNotBlank) ?: profile.cloudEmail.orEmpty()

  Column(
    modifier = modifier
      .fillMaxWidth()
      .background(MaterialTheme.colorScheme.background)
      .padding(insets)
      .testTag("cloud-invite-gate"),
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .height(52.dp)
        .padding(start = 20.dp, end = 12.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Text(
        text = "XOPC Cloud",
        style = MaterialTheme.typography.titleMedium,
        fontWeight = FontWeight.SemiBold,
        color = MaterialTheme.colorScheme.onSurface,
      )
      Spacer(modifier = Modifier.weight(1f))
      if (onOpenGateways != null) {
        TextButton(
          onClick = onOpenGateways,
          modifier = Modifier.testTag("cloud-invite-switch-connection"),
        ) {
          Text(stringResource(R.string.cloud_invite_switch_connection))
        }
      }
      TextButton(
        onClick = { actions.signOutCloud(profile.gatewayId) },
        modifier = Modifier.testTag("cloud-invite-sign-out"),
      ) {
        Text(if (isZh) "退出" else "Sign out")
      }
    }
    if (email.isNotBlank()) {
      Text(
        text = email,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
      )
    }
    CloudInviteGateBanner(
      revoked = runtime.accessRevoked,
      waitlistPending = runtime.waitlistStatus == "pending",
      reason = runtime.accessReason,
      actions = actions,
      modifier = Modifier.padding(top = 8.dp),
    )
  }
}

@Composable
private fun CloudInviteGateBanner(
  revoked: Boolean,
  waitlistPending: Boolean,
  reason: String?,
  actions: CloudAuthActions,
  modifier: Modifier = Modifier,
) {
  val scope = rememberCoroutineScope()
  var inviteCode by remember { mutableStateOf("") }
  var busy by remember { mutableStateOf(false) }
  var errorText by remember { mutableStateOf<String?>(null) }

  Column(
    modifier = modifier
      .fillMaxWidth()
      .padding(horizontal = 16.dp, vertical = 8.dp)
      .clip(themedCorners(16))
      .background(MaterialTheme.colorScheme.secondaryContainer)
      .padding(horizontal = 14.dp, vertical = 12.dp)
      .testTag("cloud-invite-banner"),
    verticalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Text(
      text = stringResource(if (revoked) R.string.cloud_access_revoked_title else R.string.cloud_invite_required_title),
      style = MaterialTheme.typography.labelLarge,
      fontWeight = FontWeight.SemiBold,
      color = MaterialTheme.colorScheme.onSecondaryContainer,
    )
    Text(
      text = if (revoked && !reason.isNullOrBlank()) reason else stringResource(
        if (revoked) R.string.cloud_access_revoked_hint else R.string.cloud_invite_required_hint,
      ),
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSecondaryContainer,
    )
    if (!revoked) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        OutlinedTextField(
          value = inviteCode,
          onValueChange = { inviteCode = it.uppercase(); errorText = null },
          enabled = !busy,
          singleLine = true,
          placeholder = { Text("XOPC-XXXX-XXXX") },
          modifier = Modifier.weight(1f).testTag("cloud-invite-code-field"),
        )
        Button(
          onClick = {
            if (inviteCode.isBlank()) return@Button
            busy = true
            errorText = null
            scope.launch {
              val res = actions.redeemInvite(inviteCode.trim())
              busy = false
              res.onSuccess { inviteCode = "" }
                .onFailure { errorText = it.message }
            }
          },
          enabled = !busy && inviteCode.isNotBlank(),
          modifier = Modifier.testTag("cloud-invite-redeem-button"),
        ) {
          Text(stringResource(R.string.cloud_invite_redeem))
        }
      }
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
      ) {
        if (waitlistPending) {
          Text(
            text = stringResource(R.string.cloud_waitlist_pending),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSecondaryContainer,
          )
          TextButton(
            onClick = {
              busy = true
              scope.launch {
                actions.refreshBootstrap()
                busy = false
              }
            },
            enabled = !busy,
          ) {
            Text(stringResource(R.string.cloud_waitlist_check))
          }
        } else {
          TextButton(
            onClick = {
              busy = true
              errorText = null
              scope.launch {
                val res = actions.joinWaitlist()
                busy = false
                res.onFailure { errorText = it.message }
              }
            },
            enabled = !busy,
          ) {
            Text(stringResource(R.string.cloud_waitlist_join))
          }
        }
      }
    }
    if (!errorText.isNullOrBlank()) {
      Text(
        text = errorText.orEmpty(),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.error,
      )
    }
  }
}

@Composable
internal fun SettingsAccountHeaderCard(
  cloudProfile: GatewayProfile?,
  onClick: () -> Unit,
) {
  val runtime by CloudRuntimeStatus.state.collectAsStateWithLifecycle()
  val bootstrap = runtime.bootstrap
  val email = cloudProfile?.cloudEmail ?: bootstrap?.email.orEmpty()
  val displayName = bootstrap?.displayName?.takeIf(String::isNotBlank)
    ?: email.substringBefore('@').takeIf(String::isNotBlank)
    ?: "XOPC Cloud"
  val creditsSuffix = bootstrap?.creditsBalance?.let { stringResource(R.string.cloud_credits_value, it) }

  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clip(themedCorners(18))
      .background(MaterialTheme.colorScheme.surfaceContainerLow)
      .clickable(onClick = onClick)
      .padding(horizontal = 15.dp, vertical = 14.dp)
      .testTag("settings-account-card"),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(13.dp),
  ) {
    if (cloudProfile != null) {
      Box(
        modifier = Modifier
          .size(44.dp)
          .clip(CircleShape)
          .background(MaterialTheme.colorScheme.primaryContainer),
        contentAlignment = Alignment.Center,
      ) {
        Text(
          text = displayName.firstOrNull()?.uppercase() ?: "X",
          style = MaterialTheme.typography.titleMedium,
          fontWeight = FontWeight.SemiBold,
          color = MaterialTheme.colorScheme.primary,
        )
      }
      Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Text(
            text = displayName,
            style = MaterialTheme.typography.bodyLarge,
            fontWeight = FontWeight.SemiBold,
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
          Text(
            text = "XOPC Cloud",
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.primary,
            modifier = Modifier
              .clip(CircleShape)
              .background(MaterialTheme.colorScheme.primaryContainer)
              .padding(horizontal = 7.dp, vertical = 2.dp),
          )
        }
        val subtitle = listOfNotNull(
          email.takeIf(String::isNotBlank),
          creditsSuffix,
        ).joinToString(" · ").ifBlank { stringResource(R.string.cloud_account_section) }
        Text(
          text = subtitle,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    } else {
      Box(
        modifier = Modifier
          .size(44.dp)
          .clip(CircleShape)
          .background(MaterialTheme.colorScheme.primaryContainer),
        contentAlignment = Alignment.Center,
      ) {
        Icon(
          painter = painterResource(R.drawable.ic_cloud_outline),
          contentDescription = null,
          tint = MaterialTheme.colorScheme.primary,
          modifier = Modifier.size(22.dp),
        )
      }
      Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
          text = stringResource(R.string.settings_account_signin_title),
          style = MaterialTheme.typography.bodyLarge,
          fontWeight = FontWeight.SemiBold,
          color = MaterialTheme.colorScheme.primary,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        Text(
          text = stringResource(R.string.settings_account_signin_subtitle),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
    ActionIcon(
      R.drawable.action_chevron_right,
      size = 16.dp,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
  }
}

@Composable
internal fun CloudAccountSettingsSection(
  profile: GatewayProfile,
  actions: CloudAuthActions,
  fallbackHostName: String? = null,
) {
  if (!profile.isCloud) return
  val runtime by CloudRuntimeStatus.state.collectAsStateWithLifecycle()
  val scope = rememberCoroutineScope()
  var confirmSignOut by remember { mutableStateOf(false) }
  var confirmDelete by remember { mutableStateOf(false) }
  var deleting by remember { mutableStateOf(false) }
  var deleteError by remember { mutableStateOf<String?>(null) }

  LaunchedEffect(profile.gatewayId) {
    runCatching { actions.refreshBootstrap() }
  }

  val bootstrap = runtime.bootstrap
  val email = profile.cloudEmail ?: bootstrap?.email.orEmpty()
  val creditsText = bootstrap?.creditsBalance?.let {
    stringResource(R.string.cloud_credits_value, it)
  } ?: "—"

  Text(
    text = stringResource(R.string.cloud_account_section),
    style = MaterialTheme.typography.labelLarge,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
    modifier = Modifier.padding(top = 8.dp, bottom = 2.dp),
  )
  Column(
    modifier = Modifier
      .fillMaxWidth()
      .clip(themedCorners(16))
      .background(MaterialTheme.colorScheme.surfaceContainerLow)
      .padding(horizontal = 16.dp, vertical = 14.dp)
      .testTag("cloud-account-section"),
    verticalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth(),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.SpaceBetween,
    ) {
      Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
          text = "XOPC Cloud",
          style = MaterialTheme.typography.bodyLarge,
          fontWeight = FontWeight.Medium,
          color = MaterialTheme.colorScheme.onSurface,
        )
        if (email.isNotBlank()) {
          Text(
            text = email,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
      Text(
        text = creditsText,
        style = MaterialTheme.typography.labelLarge,
        color = MaterialTheme.colorScheme.primary,
        modifier = Modifier.testTag("cloud-credits-balance"),
      )
    }

    if (deleteError != null) {
      Text(
        text = deleteError.orEmpty(),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.error,
      )
    }

    Row(
      modifier = Modifier.fillMaxWidth().heightIn(min = 40.dp),
      horizontalArrangement = Arrangement.SpaceBetween,
      verticalAlignment = Alignment.CenterVertically,
    ) {
      TextButton(
        onClick = { confirmSignOut = true },
        enabled = !deleting,
        modifier = Modifier.testTag("cloud-sign-out"),
      ) {
        Text(stringResource(R.string.cloud_sign_out))
      }
      TextButton(
        onClick = { confirmDelete = true; deleteError = null },
        enabled = !deleting,
        modifier = Modifier.testTag("cloud-delete-account"),
      ) {
        Text(
          stringResource(if (deleting) R.string.cloud_deleting_account else R.string.cloud_delete_account),
          color = MaterialTheme.colorScheme.error,
        )
      }
    }
  }

  // Connected desktop computers status & remote access pause toggle
  var companions by remember(profile.gatewayId) { mutableStateOf<List<CloudCompanionDevice>>(emptyList()) }
  var loadingCompanions by remember(profile.gatewayId) { mutableStateOf(false) }
  var togglingDeviceId by remember(profile.gatewayId) { mutableStateOf<String?>(null) }
  var companionError by remember(profile.gatewayId) { mutableStateOf<String?>(null) }
  val isZh = androidx.compose.ui.platform.LocalConfiguration.current.locales[0].language == "zh"

  LaunchedEffect(profile.gatewayId) {
    loadingCompanions = true
    companions = actions.fetchCompanionDevices()
    loadingCompanions = false
  }

  Spacer(Modifier.height(8.dp))
  Column(
    modifier = Modifier
      .fillMaxWidth()
      .clip(themedCorners(16))
      .background(MaterialTheme.colorScheme.surfaceContainerLow)
      .padding(16.dp)
      .testTag("cloud-companion-section"),
    verticalArrangement = Arrangement.spacedBy(10.dp),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth(),
      horizontalArrangement = Arrangement.SpaceBetween,
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Text(
        text = if (isZh) "已关联电脑" else "Connected Computers",
        style = MaterialTheme.typography.titleSmall,
        color = MaterialTheme.colorScheme.onSurface,
      )
      TextButton(
        onClick = {
          scope.launch {
            loadingCompanions = true
            companions = actions.fetchCompanionDevices()
            loadingCompanions = false
          }
        },
        enabled = !loadingCompanions,
      ) {
        Text(if (isZh) "刷新" else "Refresh")
      }
    }

    if (companions.isEmpty()) {
      Text(
        text = if (isZh) {
          "暂无在线电脑。在电脑端登录同一账号即可关联。"
        } else {
          "No computers online. Sign in with the same account on Desktop to connect."
        },
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    } else {
      companions.forEach { dev ->
        Column(
          modifier = Modifier
            .fillMaxWidth()
            .clip(themedCorners(12))
            .background(MaterialTheme.colorScheme.surfaceContainer)
            .padding(12.dp),
          verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(
              text = dev.displayName,
              style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.Medium),
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.weight(1f),
            )
            val statusLabel = when {
              dev.paused -> if (isZh) "已暂停" else "Paused"
              dev.screenLocked && dev.unattendedMode != "locked_projects_only" -> if (isZh) "锁屏拦截" else "Locked"
              !dev.activeToolLabel.isNullOrBlank() -> if (isZh) "执行中" else "Running"
              else -> if (isZh) "在线" else "Online"
            }
            Text(
              text = statusLabel,
              style = MaterialTheme.typography.labelSmall,
              color = if (dev.paused) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.primary,
            )
          }
          if (dev.projects.isNotEmpty()) {
            Text(
              text = dev.projects.joinToString(" · ") { p ->
                if (!p.gitBranch.isNullOrBlank()) "${p.label} (${p.gitBranch})" else p.label
              },
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 2,
              overflow = TextOverflow.Ellipsis,
            )
          }
          if (dev.codingAgents.isNotEmpty()) {
            Text(
              text = (if (isZh) "编码工具：" else "Coding tools: ") + dev.codingAgents.joinToString(", "),
              style = MaterialTheme.typography.labelSmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
          if (dev.kind == "desktop") {
            TextButton(
              onClick = {
                scope.launch {
                  togglingDeviceId = dev.deviceId
                  companionError = null
                  val result = actions.setCompanionPaused(dev.deviceId, !dev.paused)
                  result.onFailure { companionError = it.message }
                  companions = actions.fetchCompanionDevices()
                  togglingDeviceId = null
                }
              },
              enabled = togglingDeviceId != dev.deviceId,
            ) {
              Text(
                if (dev.paused) {
                  if (isZh) "恢复访问" else "Resume access"
                } else {
                  if (isZh) "暂停访问" else "Pause access"
                },
              )
            }
          }
        }
      }
    }
    if (!companionError.isNullOrBlank()) {
      Text(
        text = companionError.orEmpty(),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.error,
      )
    }
  }

  if (confirmSignOut) {
    XopcConfirmDialog(
      onDismiss = { confirmSignOut = false },
      onConfirm = {
        confirmSignOut = false
        actions.signOutCloud(profile.gatewayId)
      },
      title = stringResource(R.string.cloud_sign_out_confirm_title),
      message = if (!fallbackHostName.isNullOrBlank()) {
        stringResource(R.string.cloud_sign_out_fallback_message, fallbackHostName)
      } else {
        stringResource(R.string.cloud_sign_out_empty_message)
      },
      confirmLabel = stringResource(R.string.cloud_sign_out),
      cancelLabel = stringResource(R.string.conversations_cancel),
      destructive = true,
      confirmTag = "cloud-sign-out-confirm",
    )
  }

  if (confirmDelete) {
    XopcConfirmDialog(
      onDismiss = { confirmDelete = false },
      onConfirm = {
        confirmDelete = false
        deleting = true
        deleteError = null
        scope.launch {
          val result = actions.deleteCloudAccount(profile.gatewayId)
          deleting = false
          result.onFailure { deleteError = it.message ?: "DELETE_FAILED" }
        }
      },
      title = stringResource(R.string.cloud_delete_account),
      message = stringResource(R.string.cloud_delete_account_confirm),
      confirmLabel = stringResource(R.string.cloud_delete_account),
      cancelLabel = stringResource(R.string.conversations_cancel),
      destructive = true,
      confirmTag = "cloud-delete-account-confirm",
    )
  }
}
