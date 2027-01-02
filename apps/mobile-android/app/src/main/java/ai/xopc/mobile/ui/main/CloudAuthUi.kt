package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.CLOUD_CONSOLE_BILLING_URL
import ai.xopc.mobile.gateway.CloudAuthProviders
import ai.xopc.mobile.gateway.CloudBootstrap
import ai.xopc.mobile.gateway.CloudCompanionDevice
import ai.xopc.mobile.gateway.CloudRuntimeStatus
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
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
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.text.NumberFormat
import java.util.Locale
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
  val displayName = cloudAccountName(cloudProfile, bootstrap?.displayName, email)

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
        Text(
          text = displayName,
          style = MaterialTheme.typography.bodyLarge,
          fontWeight = FontWeight.SemiBold,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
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
          text = stringResource(R.string.settings_account_signed_out),
          style = MaterialTheme.typography.bodyLarge,
          fontWeight = FontWeight.SemiBold,
          color = MaterialTheme.colorScheme.primary,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        Text(
          text = stringResource(R.string.settings_account_signin_title),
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
private fun cloudAccountName(profile: GatewayProfile?, displayName: String?, email: String): String =
  displayName?.takeIf(String::isNotBlank)
    ?: profile?.name?.takeIf { it.isNotBlank() && it != "XOPC Cloud" }
    ?: email.substringBefore('@').takeIf(String::isNotBlank)
    ?: stringResource(R.string.cloud_account_section)

private fun formatCreditCount(value: Long): String =
  NumberFormat.getIntegerInstance(Locale.US).format(value.coerceAtLeast(0L))

@Composable
private fun AccountSectionHeader(
  title: String,
  trailing: (@Composable () -> Unit)? = null,
  modifier: Modifier = Modifier,
) {
  Row(
    modifier = modifier
      .fillMaxWidth()
      .padding(start = 4.dp, end = 2.dp, top = 16.dp, bottom = 6.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.SpaceBetween,
  ) {
    Text(
      text = title,
      style = MaterialTheme.typography.labelMedium,
      fontWeight = FontWeight.Medium,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
    trailing?.invoke()
  }
}

@Composable
private fun AccountStatusPill(
  label: String,
  background: Color,
  foreground: Color,
  dotColor: Color = foreground,
) {
  Row(
    modifier = Modifier
      .clip(CircleShape)
      .background(background)
      .padding(horizontal = 9.dp, vertical = 4.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(5.dp),
  ) {
    Box(
      modifier = Modifier
        .size(6.dp)
        .clip(CircleShape)
        .background(dotColor),
    )
    Text(
      text = label,
      style = MaterialTheme.typography.labelSmall,
      fontWeight = FontWeight.Medium,
      color = foreground,
      maxLines = 1,
    )
  }
}

@Composable
private fun AccountInlineRefreshButton(
  refreshing: Boolean,
  label: String,
  refreshingLabel: String,
  onClick: () -> Unit,
) {
  Row(
    modifier = Modifier
      .clip(themedCorners(8))
      .clickable(enabled = !refreshing, onClick = onClick)
      .padding(horizontal = 8.dp, vertical = 4.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(4.dp),
  ) {
    if (refreshing) {
      CircularProgressIndicator(
        modifier = Modifier.size(12.dp),
        strokeWidth = 1.6.dp,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    } else {
      Icon(
        painter = painterResource(R.drawable.action_refresh),
        contentDescription = null,
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.size(13.dp),
      )
    }
    Text(
      text = if (refreshing) refreshingLabel else label,
      style = MaterialTheme.typography.labelMedium,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
  }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun CloudAccountSettingsSection(
  profile: GatewayProfile,
  actions: CloudAuthActions,
  fallbackHostName: String? = null,
) {
  if (!profile.isCloud) return
  val runtime by CloudRuntimeStatus.state.collectAsStateWithLifecycle()
  val scope = rememberCoroutineScope()
  val uriHandler = LocalUriHandler.current
  val statusColors = LocalStatusColors.current
  val attentionColors = LocalAttentionColors.current

  var confirmSignOut by remember { mutableStateOf(false) }
  var confirmDelete by remember { mutableStateOf(false) }
  var deleting by remember { mutableStateOf(false) }
  var deleteError by remember { mutableStateOf<String?>(null) }
  var refreshingCredits by remember(profile.gatewayId) { mutableStateOf(false) }
  var guideExpanded by remember(profile.gatewayId) { mutableStateOf(false) }

  var companions by remember(profile.gatewayId) { mutableStateOf<List<CloudCompanionDevice>>(emptyList()) }
  var loadingCompanions by remember(profile.gatewayId) { mutableStateOf(false) }
  var companionsLoadedOnce by remember(profile.gatewayId) { mutableStateOf(false) }
  var togglingDeviceId by remember(profile.gatewayId) { mutableStateOf<String?>(null) }
  var companionError by remember(profile.gatewayId) { mutableStateOf<String?>(null) }

  LaunchedEffect(profile.gatewayId) {
    refreshingCredits = true
    runCatching { actions.refreshBootstrap() }
    refreshingCredits = false
  }

  LaunchedEffect(profile.gatewayId) {
    loadingCompanions = true
    companions = runCatching { actions.fetchCompanionDevices() }.getOrDefault(emptyList())
    loadingCompanions = false
    companionsLoadedOnce = true
  }

  val bootstrap = runtime.bootstrap
  val email = profile.cloudEmail?.takeIf(String::isNotBlank) ?: bootstrap?.email.orEmpty()
  val displayName = cloudAccountName(profile, bootstrap?.displayName, email)
  val initialChar = displayName.trim().firstOrNull()?.uppercase()
    ?: email.trim().firstOrNull()?.uppercase()
    ?: "X"

  val isOnline = bootstrap?.cellReady == true ||
    bootstrap?.cellState.equals("online", ignoreCase = true) ||
    bootstrap?.cellState.equals("running", ignoreCase = true)
  val instanceStatusLabel = when {
    runtime.isWaking -> stringResource(R.string.cloud_waking_title).removeSuffix("…")
    isOnline -> stringResource(R.string.cloud_companions_status_online)
    bootstrap != null -> stringResource(R.string.cloud_instance_standby)
    else -> null
  }

  // 1. Identity Card (pure identity + cloud runtime status, no destructive actions)
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .padding(top = 4.dp)
      .clip(themedCorners(16))
      .background(MaterialTheme.colorScheme.surface)
      .padding(horizontal = 14.dp, vertical = 14.dp)
      .testTag("cloud-account-section"),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Box(
      modifier = Modifier
        .size(44.dp)
        .clip(CircleShape)
        .background(MaterialTheme.colorScheme.primaryContainer),
      contentAlignment = Alignment.Center,
    ) {
      Text(
        text = initialChar,
        style = MaterialTheme.typography.titleMedium,
        fontWeight = FontWeight.SemiBold,
        color = MaterialTheme.colorScheme.primary,
      )
    }
    Column(
      modifier = Modifier.weight(1f),
      verticalArrangement = Arrangement.spacedBy(3.dp),
    ) {
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        Text(
          text = displayName,
          style = MaterialTheme.typography.titleSmall,
          fontWeight = FontWeight.SemiBold,
          color = MaterialTheme.colorScheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        Text(
          text = "Cloud",
          style = MaterialTheme.typography.labelSmall,
          fontWeight = FontWeight.Medium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier
            .clip(CircleShape)
            .background(MaterialTheme.colorScheme.background)
            .border(0.5.dp, MaterialTheme.colorScheme.outlineVariant, CircleShape)
            .padding(horizontal = 6.dp, vertical = 1.dp),
        )
      }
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
    if (instanceStatusLabel != null) {
      AccountStatusPill(
        label = instanceStatusLabel,
        background = when {
          isOnline -> statusColors.successSoft
          runtime.isWaking -> MaterialTheme.colorScheme.primaryContainer
          else -> MaterialTheme.colorScheme.background
        },
        foreground = when {
          isOnline -> statusColors.success
          runtime.isWaking -> MaterialTheme.colorScheme.primary
          else -> MaterialTheme.colorScheme.onSurfaceVariant
        },
      )
    }
  }

  // 2. Credits & Usage Card
  AccountSectionHeader(
    title = stringResource(R.string.cloud_credits_section_title),
    trailing = {
      AccountInlineRefreshButton(
        refreshing = refreshingCredits,
        label = stringResource(R.string.cloud_credits_refresh),
        refreshingLabel = stringResource(R.string.cloud_credits_refreshing),
        onClick = {
          scope.launch {
            refreshingCredits = true
            runCatching { actions.refreshBootstrap() }
            refreshingCredits = false
          }
        },
      )
    },
  )

  Column(
    modifier = Modifier
      .fillMaxWidth()
      .clip(themedCorners(16))
      .background(MaterialTheme.colorScheme.surface)
      .padding(horizontal = 15.dp, vertical = 14.dp),
    verticalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth(),
      verticalAlignment = Alignment.Top,
      horizontalArrangement = Arrangement.SpaceBetween,
    ) {
      Column(verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(
          text = stringResource(R.string.cloud_credits_available),
          style = MaterialTheme.typography.labelMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (refreshingCredits && bootstrap?.creditsBalance == null) {
          Box(
            modifier = Modifier
              .width(128.dp)
              .height(28.dp)
              .clip(themedCorners(7))
              .background(MaterialTheme.colorScheme.surfaceContainer),
          )
        } else {
          Row(
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            modifier = Modifier.testTag("cloud-credits-balance"),
          ) {
            Text(
              text = bootstrap?.creditsBalance?.let(::formatCreditCount) ?: "—",
              style = MaterialTheme.typography.headlineSmall.copy(
                fontWeight = FontWeight.SemiBold,
                fontFeatureSettings = "tnum",
              ),
              color = MaterialTheme.colorScheme.onSurface,
            )
            if (bootstrap?.creditsBalance != null) {
              Text(
                text = "Credits",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(bottom = 3.dp),
              )
            }
          }
        }
      }
      Row(
        modifier = Modifier
          .clip(themedCorners(8))
          .clickable { runCatching { uriHandler.openUri(CLOUD_CONSOLE_BILLING_URL) } }
          .padding(horizontal = 8.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
      ) {
        Text(
          text = stringResource(R.string.cloud_credits_billing_link),
          style = MaterialTheme.typography.labelMedium,
          fontWeight = FontWeight.Medium,
          color = MaterialTheme.colorScheme.primary,
        )
        Text(
          text = "↗",
          style = MaterialTheme.typography.labelMedium,
          color = MaterialTheme.colorScheme.primary,
        )
      }
    }

    val granted = bootstrap?.grantedCredits
    val purchased = bootstrap?.purchasedCredits
    if (granted != null || purchased != null) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Column(
          modifier = Modifier
            .weight(1f)
            .clip(themedCorners(10))
            .background(MaterialTheme.colorScheme.background)
            .padding(horizontal = 11.dp, vertical = 8.dp),
          verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
          Text(
            text = stringResource(R.string.cloud_credits_monthly_granted),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          Text(
            text = granted?.let(::formatCreditCount) ?: "0",
            style = MaterialTheme.typography.bodyMedium.copy(
              fontWeight = FontWeight.SemiBold,
              fontFeatureSettings = "tnum",
            ),
            color = MaterialTheme.colorScheme.onSurface,
          )
        }
        Column(
          modifier = Modifier
            .weight(1f)
            .clip(themedCorners(10))
            .background(MaterialTheme.colorScheme.background)
            .padding(horizontal = 11.dp, vertical = 8.dp),
          verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
          Text(
            text = stringResource(R.string.cloud_credits_purchased),
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          Text(
            text = purchased?.let(::formatCreditCount) ?: "0",
            style = MaterialTheme.typography.bodyMedium.copy(
              fontWeight = FontWeight.SemiBold,
              fontFeatureSettings = "tnum",
            ),
            color = MaterialTheme.colorScheme.onSurface,
          )
        }
      }
    }

    Text(
      text = stringResource(R.string.cloud_credits_footer),
      style = MaterialTheme.typography.labelSmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
    )
  }

  // 3. Connected Computers Section
  val onlineDeviceCount = companions.count { !it.paused }
  val companionTitle = if (companions.isNotEmpty()) {
    "${stringResource(R.string.cloud_companions_title)} ($onlineDeviceCount/${companions.size})"
  } else {
    stringResource(R.string.cloud_companions_title)
  }
  AccountSectionHeader(
    title = companionTitle,
    trailing = {
      AccountInlineRefreshButton(
        refreshing = loadingCompanions,
        label = stringResource(R.string.cloud_credits_refresh),
        refreshingLabel = stringResource(R.string.cloud_credits_refreshing),
        onClick = {
          scope.launch {
            loadingCompanions = true
            companionError = null
            companions = runCatching { actions.fetchCompanionDevices() }.getOrDefault(companions)
            loadingCompanions = false
            companionsLoadedOnce = true
          }
        },
      )
    },
  )

  Column(
    modifier = Modifier
      .fillMaxWidth()
      .clip(themedCorners(16))
      .background(MaterialTheme.colorScheme.surface)
      .animateContentSize()
      .testTag("cloud-companion-section"),
  ) {
    if (loadingCompanions && !companionsLoadedOnce) {
      Column(
        modifier = Modifier.padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        Box(
          modifier = Modifier
            .fillMaxWidth()
            .height(64.dp)
            .clip(themedCorners(12))
            .background(MaterialTheme.colorScheme.surfaceContainer),
        )
        Box(
          modifier = Modifier
            .fillMaxWidth(0.7f)
            .height(14.dp)
            .clip(themedCorners(6))
            .background(MaterialTheme.colorScheme.surfaceContainer),
        )
      }
    } else if (companions.isEmpty()) {
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 16.dp, vertical = 20.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Box(
          modifier = Modifier
            .size(44.dp)
            .clip(themedCorners(14))
            .background(MaterialTheme.colorScheme.background),
          contentAlignment = Alignment.Center,
        ) {
          Icon(
            painter = painterResource(R.drawable.material_laptop_mac),
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(22.dp),
          )
        }
        Text(
          text = stringResource(R.string.cloud_companions_empty_title),
          style = MaterialTheme.typography.titleSmall,
          fontWeight = FontWeight.SemiBold,
          color = MaterialTheme.colorScheme.onSurface,
        )
        Text(
          text = stringResource(R.string.cloud_companions_empty_desc),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          textAlign = TextAlign.Center,
        )
        Row(
          modifier = Modifier
            .padding(top = 4.dp)
            .clip(CircleShape)
            .border(1.dp, MaterialTheme.colorScheme.outlineVariant, CircleShape)
            .clickable { guideExpanded = !guideExpanded }
            .padding(horizontal = 14.dp, vertical = 7.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          Text(
            text = stringResource(R.string.cloud_companions_guide_toggle),
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.Medium,
            color = MaterialTheme.colorScheme.onSurface,
          )
          Icon(
            painter = painterResource(R.drawable.action_chevron_down),
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier
              .size(14.dp)
              .rotate(if (guideExpanded) 180f else 0f),
          )
        }
        AnimatedVisibility(visible = guideExpanded) {
          val steps = listOf(
            stringResource(R.string.cloud_companions_guide_step_1),
            if (email.isNotBlank()) {
              stringResource(R.string.cloud_companions_guide_step_2, email)
            } else {
              stringResource(R.string.cloud_companions_guide_step_2_fallback)
            },
            stringResource(R.string.cloud_companions_guide_step_3),
          )
          Column(
            modifier = Modifier
              .fillMaxWidth()
              .padding(top = 6.dp)
              .clip(themedCorners(12))
              .background(MaterialTheme.colorScheme.background)
              .padding(12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            steps.forEachIndexed { idx, stepText ->
              Row(
                verticalAlignment = Alignment.Top,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                Box(
                  modifier = Modifier
                    .padding(top = 1.dp)
                    .size(18.dp)
                    .clip(CircleShape)
                    .background(MaterialTheme.colorScheme.surface)
                    .border(0.5.dp, MaterialTheme.colorScheme.outlineVariant, CircleShape),
                  contentAlignment = Alignment.Center,
                ) {
                  Text(
                    text = "${idx + 1}",
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = MaterialTheme.colorScheme.onSurface,
                  )
                }
                Text(
                  text = stepText,
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  modifier = Modifier.weight(1f),
                )
              }
            }
          }
        }
      }
    } else {
      companions.forEachIndexed { idx, dev ->
        if (idx > 0) {
          HorizontalDivider(
            modifier = Modifier.padding(horizontal = 14.dp),
            thickness = 0.5.dp,
            color = MaterialTheme.colorScheme.outlineVariant,
          )
        }
        val isLocked = dev.screenLocked && dev.unattendedMode != "locked_projects_only"
        val isRunning = !dev.paused && !isLocked && !dev.activeToolLabel.isNullOrBlank()
        val statusLabel = when {
          dev.paused -> stringResource(R.string.cloud_companions_status_paused)
          isLocked -> stringResource(R.string.cloud_companions_status_locked)
          isRunning -> stringResource(R.string.cloud_companions_status_running)
          else -> stringResource(R.string.cloud_companions_status_online)
        }
        val statusBg = when {
          dev.paused -> attentionColors.fill
          isLocked -> MaterialTheme.colorScheme.background
          isRunning -> MaterialTheme.colorScheme.primaryContainer
          else -> statusColors.successSoft
        }
        val statusFg = when {
          dev.paused -> attentionColors.foreground
          isLocked -> MaterialTheme.colorScheme.onSurfaceVariant
          isRunning -> MaterialTheme.colorScheme.primary
          else -> statusColors.success
        }

        Column(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 13.dp),
          verticalArrangement = Arrangement.spacedBy(9.dp),
        ) {
          Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            Box(
              modifier = Modifier
                .size(34.dp)
                .clip(themedCorners(10))
                .background(MaterialTheme.colorScheme.background),
              contentAlignment = Alignment.Center,
            ) {
              Icon(
                painter = painterResource(
                  if (dev.kind == "browser_extension") R.drawable.settings_globe else R.drawable.material_laptop_mac,
                ),
                contentDescription = null,
                tint = if (dev.paused) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.size(17.dp),
              )
            }
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(1.dp)) {
              Text(
                text = dev.displayName,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
              Text(
                text = if (isRunning && !dev.activeToolLabel.isNullOrBlank()) {
                  stringResource(R.string.cloud_companions_running_tool, dev.activeToolLabel)
                } else {
                  stringResource(R.string.cloud_companions_desktop_subtitle, dev.platform)
                },
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
            AccountStatusPill(label = statusLabel, background = statusBg, foreground = statusFg)
          }

          if (dev.projects.isNotEmpty()) {
            FlowRow(
              horizontalArrangement = Arrangement.spacedBy(6.dp),
              verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
              dev.projects.forEach { project ->
                Row(
                  modifier = Modifier
                    .clip(themedCorners(7))
                    .background(MaterialTheme.colorScheme.background)
                    .padding(horizontal = 8.dp, vertical = 3.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                  Text(
                    text = project.label,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurface,
                  )
                  if (!project.gitBranch.isNullOrBlank()) {
                    Text(
                      text = project.gitBranch,
                      style = MaterialTheme.typography.labelSmall.copy(
                        fontFamily = FontFamily.Monospace,
                        fontSize = 10.sp,
                      ),
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                  }
                }
              }
            }
          }

          if (dev.codingAgents.isNotEmpty() || dev.kind == "desktop") {
            Row(
              modifier = Modifier.fillMaxWidth(),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.SpaceBetween,
            ) {
              if (dev.codingAgents.isNotEmpty()) {
                Text(
                  text = stringResource(R.string.cloud_companions_tools, dev.codingAgents.joinToString(" · ")),
                  style = MaterialTheme.typography.labelSmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                  modifier = Modifier.weight(1f).padding(end = 8.dp),
                )
              } else {
                Spacer(modifier = Modifier.weight(1f))
              }
              if (dev.kind == "desktop") {
                val busy = togglingDeviceId == dev.deviceId
                val pillBg = if (dev.paused) MaterialTheme.colorScheme.primaryContainer else MaterialTheme.colorScheme.surface
                val pillFg = if (dev.paused) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface
                Row(
                  modifier = Modifier
                    .clip(themedCorners(8))
                    .background(pillBg)
                    .then(
                      if (dev.paused) Modifier
                      else Modifier.border(0.8.dp, MaterialTheme.colorScheme.outlineVariant, themedCorners(8)),
                    )
                    .clickable(enabled = !busy) {
                      scope.launch {
                        togglingDeviceId = dev.deviceId
                        companionError = null
                        val result = actions.setCompanionPaused(dev.deviceId, !dev.paused)
                        result.onFailure { companionError = it.message }
                        companions = runCatching { actions.fetchCompanionDevices() }.getOrDefault(companions)
                        togglingDeviceId = null
                      }
                    }
                    .padding(horizontal = 10.dp, vertical = 6.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                  if (busy) {
                    CircularProgressIndicator(
                      modifier = Modifier.size(12.dp),
                      strokeWidth = 1.6.dp,
                      color = pillFg,
                    )
                  } else {
                    Icon(
                      painter = painterResource(if (dev.paused) R.drawable.action_play else R.drawable.action_pause_fill),
                      contentDescription = null,
                      tint = pillFg,
                      modifier = Modifier.size(12.dp),
                    )
                  }
                  Text(
                    text = stringResource(
                      if (dev.paused) R.string.cloud_companions_resume else R.string.cloud_companions_pause,
                    ),
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.Medium,
                    color = pillFg,
                  )
                }
              }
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
        modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
      )
    }
  }

  // 4. Account Management (Sign Out — neutral, separated from destructive action)
  AccountSectionHeader(
    title = stringResource(R.string.cloud_account_management_section),
    modifier = Modifier.padding(top = 6.dp),
  )
  Column(
    modifier = Modifier
      .fillMaxWidth()
      .clip(themedCorners(16))
      .background(MaterialTheme.colorScheme.surface),
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .heightIn(min = 52.dp)
        .clickable(enabled = !deleting) { confirmSignOut = true }
        .padding(horizontal = 16.dp, vertical = 12.dp)
        .testTag("cloud-sign-out"),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      Text(
        text = stringResource(R.string.cloud_sign_out),
        style = MaterialTheme.typography.bodyLarge,
        fontWeight = FontWeight.Medium,
        color = MaterialTheme.colorScheme.onSurface,
        modifier = Modifier.weight(1f),
      )
      ActionIcon(
        R.drawable.action_chevron_right,
        size = 16.dp,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
  }

  if (deleteError != null) {
    Text(
      text = deleteError.orEmpty(),
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.error,
      modifier = Modifier.padding(horizontal = 6.dp, vertical = 6.dp),
    )
  }

  // 5. Bottom Danger Zone (Delete Account — visually isolated)
  Column(
    modifier = Modifier
      .fillMaxWidth()
      .padding(top = 20.dp, bottom = 12.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    Row(
      modifier = Modifier
        .clip(CircleShape)
        .clickable(enabled = !deleting) {
          confirmDelete = true
          deleteError = null
        }
        .padding(horizontal = 16.dp, vertical = 8.dp)
        .testTag("cloud-delete-account"),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      if (deleting) {
        CircularProgressIndicator(
          modifier = Modifier.size(14.dp),
          strokeWidth = 1.8.dp,
          color = MaterialTheme.colorScheme.error,
        )
      } else {
        Icon(
          painter = painterResource(R.drawable.action_delete),
          contentDescription = null,
          tint = MaterialTheme.colorScheme.error,
          modifier = Modifier.size(15.dp),
        )
      }
      Text(
        text = stringResource(if (deleting) R.string.cloud_deleting_account else R.string.cloud_delete_account),
        style = MaterialTheme.typography.bodyMedium,
        fontWeight = FontWeight.Medium,
        color = MaterialTheme.colorScheme.error,
      )
    }
    Text(
      text = stringResource(R.string.cloud_delete_account_hint),
      style = MaterialTheme.typography.labelSmall,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      textAlign = TextAlign.Center,
      modifier = Modifier.padding(horizontal = 24.dp),
    )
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
