package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.CLOUD_CONSOLE_BILLING_URL
import ai.xopc.mobile.gateway.CloudBootstrap
import ai.xopc.mobile.gateway.CloudRuntimeStatus
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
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
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.launch

internal data class CloudAuthActions(
  val enabled: Boolean = false,
  val sendOtp: suspend (String) -> Result<Unit> = { Result.failure(UnsupportedOperationException()) },
  val signInWithOtp: suspend (String, String) -> Result<Unit> = { _, _ -> Result.failure(UnsupportedOperationException()) },
  val refreshBootstrap: suspend () -> CloudBootstrap? = { null },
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
  if (!visible) return
  val runtime by CloudRuntimeStatus.state.collectAsStateWithLifecycle()
  val actions = LocalCloudAuthActions.current
  val uriHandler = LocalUriHandler.current
  if (runtime.inviteRequired) {
    CloudInviteGateBanner(
      revoked = runtime.accessRevoked,
      waitlistPending = runtime.waitlistStatus == "pending",
      reason = runtime.accessReason,
      actions = actions,
      modifier = modifier,
    )
    return
  }
  if (!runtime.isWaking && !runtime.insufficientCredits) return

  val isCredits = runtime.insufficientCredits
  val containerColor = if (isCredits) {
    MaterialTheme.colorScheme.errorContainer
  } else {
    MaterialTheme.colorScheme.secondaryContainer
  }
  val contentColor = if (isCredits) {
    MaterialTheme.colorScheme.onErrorContainer
  } else {
    MaterialTheme.colorScheme.onSecondaryContainer
  }

  Row(
    modifier = modifier
      .fillMaxWidth()
      .padding(horizontal = 16.dp, vertical = 8.dp)
      .clip(themedCorners(16))
      .background(containerColor)
      .padding(horizontal = 14.dp, vertical = 10.dp)
      .testTag(if (isCredits) "cloud-credits-banner" else "cloud-waking-banner"),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(10.dp),
  ) {
    if (!isCredits) {
      CircularProgressIndicator(
        modifier = Modifier.size(16.dp),
        strokeWidth = 2.dp,
        color = contentColor,
      )
    }
    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
      Text(
        text = stringResource(if (isCredits) R.string.cloud_credits_exhausted_title else R.string.cloud_waking_title),
        style = MaterialTheme.typography.labelLarge,
        fontWeight = FontWeight.SemiBold,
        color = contentColor,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
      Text(
        text = stringResource(if (isCredits) R.string.cloud_credits_exhausted_hint else R.string.cloud_waking_hint),
        style = MaterialTheme.typography.bodySmall,
        color = contentColor,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
      )
    }
    if (isCredits) {
      TextButton(onClick = { runCatching { uriHandler.openUri(CLOUD_CONSOLE_BILLING_URL) } }) {
        Text(stringResource(R.string.cloud_open_console), color = contentColor)
      }
    }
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
internal fun CloudAccountSettingsSection(
  profile: GatewayProfile,
  actions: CloudAuthActions,
) {
  if (!profile.isCloud) return
  val runtime by CloudRuntimeStatus.state.collectAsStateWithLifecycle()
  val scope = rememberCoroutineScope()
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
        onClick = { actions.signOutCloud(profile.gatewayId) },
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
