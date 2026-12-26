package ai.xopc.mobile.ui.main


import ai.xopc.mobile.theme.themedCorners


import ai.xopc.mobile.R
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.Image
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.TextButton
import androidx.compose.material3.Text
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.background
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.text.input.KeyboardType
import kotlinx.coroutines.launch
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
internal fun PairingScreen(
  title: String,
  connection: ConnectionUiState,
  onPair: (String) -> Unit,
  onCancelPairing: () -> Unit,
  onScanPairing: () -> Unit,
  scanning: Boolean,
  scanError: Boolean,
  insets: PaddingValues,
  onBack: (() -> Unit)? = null,
  onSettings: (() -> Unit)? = null,
) {
  // The invitation carries a secret. Keep the draft in memory, not saved instance state.
  var invitation by remember { mutableStateOf("") }
  var manualEntry by rememberSaveable { mutableStateOf(false) }
  var cloudEntry by rememberSaveable { mutableStateOf(false) }
  var cloudEmail by rememberSaveable { mutableStateOf("") }
  var cloudOtp by remember { mutableStateOf("") }
  var cloudOtpSent by rememberSaveable { mutableStateOf(false) }
  var cloudBusy by remember { mutableStateOf(false) }
  var cloudError by remember { mutableStateOf<String?>(null) }
  var showHelp by rememberSaveable { mutableStateOf(false) }
  var dismissedError by remember { mutableStateOf<String?>(null) }
  val cloudActions = LocalCloudAuthActions.current
  val scope = rememberCoroutineScope()
  val busy = connection.pairing || connection.restoring || scanning || cloudBusy
  val secondary = manualEntry || cloudEntry || showHelp || onBack != null
  val closeSecondary = {
    if (manualEntry || cloudEntry || showHelp) {
      manualEntry = false; cloudEntry = false; showHelp = false
      cloudError = null; dismissedError = connection.error
    }
    else onBack?.invoke()
    Unit
  }
  BackHandler(enabled = secondary && !busy, onBack = closeSecondary)
  Column(modifier = Modifier.fillMaxSize().padding(insets)) {
    Row(modifier = Modifier.fillMaxWidth().height(56.dp)
      .padding(start = 16.dp, end = 12.dp),
      verticalAlignment = Alignment.CenterVertically) {
      if (!secondary) {
        Image(painterResource(R.drawable.brand_mark), contentDescription = "xopc",
          modifier = Modifier.size(32.dp))
        Text("xopc", style = MaterialTheme.typography.titleLarge,
          fontWeight = FontWeight.Medium, modifier = Modifier.padding(start = 8.dp))
      }
      Spacer(modifier = Modifier.weight(1f))
      if (onSettings != null) IconButton(onClick = onSettings, enabled = !busy,
        modifier = Modifier.size(44.dp).testTag("pairing-settings")) {
        Icon(painterResource(R.drawable.action_settings),
          contentDescription = stringResource(R.string.settings_title),
          tint = MaterialTheme.colorScheme.onSurfaceVariant)
      }
    }
    Column(modifier = Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())
      .padding(horizontal = 24.dp)) {
      Text(when {
        connection.pairing || connection.restoring -> stringResource(
          if (connection.confirmationCode != null) R.string.pairing_waiting
          else R.string.pairing_connecting)
        showHelp -> stringResource(R.string.pairing_help_title)
        cloudEntry -> stringResource(R.string.cloud_signin_title)
        manualEntry -> stringResource(R.string.pairing_manual_title)
        onBack != null -> title
        else -> stringResource(R.string.pairing_title)
      }, style = MaterialTheme.typography.headlineLarge, fontWeight = FontWeight.Bold,
        modifier = Modifier.fillMaxWidth().padding(top = 40.dp).testTag("pairing-title"))
      Text(when {
        connection.pairing || connection.restoring -> stringResource(
          if (connection.confirmationCode != null) R.string.pairing_approve_hint
          else R.string.pairing_connecting_hint)
        showHelp -> stringResource(R.string.pairing_help_steps)
        cloudEntry -> stringResource(R.string.cloud_signin_hint)
        manualEntry -> stringResource(R.string.pairing_manual_hint)
        else -> stringResource(R.string.pairing_hint)
      }, style = MaterialTheme.typography.bodyLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.fillMaxWidth().padding(top = 16.dp))
      connection.confirmationCode?.let { code ->
        Column(modifier = Modifier.fillMaxWidth().padding(top = 32.dp)
          .background(MaterialTheme.colorScheme.surfaceContainer, themedCorners(20))
          .padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.spacedBy(12.dp)) {
          Text(code, style = MaterialTheme.typography.headlineLarge,
            letterSpacing = 6.sp, modifier = Modifier.testTag("pairing-confirmation-code"))
          Text(stringResource(R.string.pairing_compare),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
      }
      if (cloudEntry && !connection.pairing && !connection.restoring) {
        Column(
          modifier = Modifier.fillMaxWidth().padding(top = 24.dp),
          verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
          BasicTextField(
            value = cloudEmail,
            onValueChange = { cloudEmail = it; cloudError = null },
            enabled = !cloudBusy && !cloudOtpSent,
            singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
            modifier = Modifier.fillMaxWidth()
              .background(MaterialTheme.colorScheme.surfaceContainer, themedCorners(14))
              .padding(horizontal = 16.dp, vertical = 14.dp)
              .testTag("cloud-email-input"),
            textStyle = MaterialTheme.typography.bodyMedium.copy(color = MaterialTheme.colorScheme.onSurface),
            decorationBox = { inner -> Box {
              if (cloudEmail.isEmpty()) Text(
                stringResource(R.string.cloud_email_placeholder),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
              inner()
            } },
          )
          if (cloudOtpSent) {
            BasicTextField(
              value = cloudOtp,
              onValueChange = { cloudOtp = it.filter(Char::isDigit).take(6); cloudError = null },
              enabled = !cloudBusy,
              singleLine = true,
              keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
              modifier = Modifier.fillMaxWidth()
                .background(MaterialTheme.colorScheme.surfaceContainer, themedCorners(14))
                .padding(horizontal = 16.dp, vertical = 14.dp)
                .testTag("cloud-otp-input"),
              textStyle = MaterialTheme.typography.bodyMedium.copy(
                color = MaterialTheme.colorScheme.onSurface,
                letterSpacing = 4.sp,
              ),
              decorationBox = { inner -> Box {
                if (cloudOtp.isEmpty()) Text(
                  stringResource(R.string.cloud_otp_placeholder),
                  style = MaterialTheme.typography.bodyMedium,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                inner()
              } },
            )
            TextButton(
              onClick = { cloudOtpSent = false; cloudOtp = ""; cloudError = null },
              enabled = !cloudBusy,
            ) {
              Text(stringResource(R.string.cloud_change_email))
            }
          }
          if (cloudError != null) {
            Text(
              text = cloudError.orEmpty(),
              color = MaterialTheme.colorScheme.error,
              style = MaterialTheme.typography.bodySmall,
              modifier = Modifier.testTag("cloud-signin-error"),
            )
          }
        }
      }
      if (manualEntry && !connection.pairing && !connection.restoring) {
        BasicTextField(invitation, { invitation = it }, enabled = !scanning,
          modifier = Modifier.fillMaxWidth().height(112.dp).padding(top = 24.dp)
            .background(MaterialTheme.colorScheme.surfaceContainer, themedCorners(16))
            .padding(16.dp).testTag("pairing-link"),
          textStyle = MaterialTheme.typography.bodyMedium.copy(
            color = MaterialTheme.colorScheme.onSurface), maxLines = 5,
          decorationBox = { inner -> Box {
            if (invitation.isEmpty()) Text(stringResource(R.string.pairing_link_label),
              style = MaterialTheme.typography.bodyMedium,
              color = MaterialTheme.colorScheme.onSurfaceVariant)
            inner()
          } })
      }
      if ((connection.error != null && connection.error != dismissedError) ||
        (scanError && !manualEntry && !showHelp)) Text(stringResource(when {
        scanError && !manualEntry && !showHelp -> R.string.pairing_scan_error
        connection.error == "PAIRING_EXPIRED" -> R.string.pairing_error_expired
        connection.error == "PAIRING_REJECTED" -> R.string.pairing_error_rejected
        connection.error == "GATEWAY_IDENTITY_MISMATCH" -> R.string.pairing_error_identity
        connection.error == "INVALID_INVITATION" ||
          connection.error == "INVALID_SECURE_ORIGIN" -> R.string.pairing_error_link
        else -> R.string.pairing_error
      }), color = MaterialTheme.colorScheme.error,
        modifier = Modifier.fillMaxWidth().padding(top = 24.dp).testTag("pairing-error"))
    }
    Column(modifier = Modifier.fillMaxWidth()
      .padding(start = 24.dp, end = 24.dp, bottom = 24.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
      horizontalAlignment = Alignment.CenterHorizontally) {
      when {
        connection.pairing -> TextButton(onClick = onCancelPairing,
          modifier = Modifier.fillMaxWidth().height(48.dp).testTag("pairing-cancel")) {
          Text(stringResource(R.string.progress_cancel))
        }
        connection.restoring -> BrandLoadingIndicator(
          modifier = Modifier.testTag("pairing-progress"))
        showHelp -> Button(onClick = closeSecondary,
          modifier = Modifier.fillMaxWidth().height(52.dp).testTag("pairing-ready")) {
          Text(stringResource(R.string.pairing_ready))
        }
        cloudEntry -> {
          if (!cloudOtpSent) {
            Button(
              onClick = {
                cloudBusy = true
                cloudError = null
                scope.launch {
                  val res = cloudActions.sendOtp(cloudEmail.trim())
                  cloudBusy = false
                  res.onSuccess { cloudOtpSent = true }
                    .onFailure { cloudError = it.message ?: "SEND_OTP_FAILED" }
                }
              },
              enabled = cloudEmail.contains("@") && !cloudBusy,
              modifier = Modifier.fillMaxWidth().height(52.dp).testTag("cloud-send-otp"),
            ) {
              Text(stringResource(if (cloudBusy) R.string.cloud_sending_otp else R.string.cloud_send_otp))
            }
          } else {
            Button(
              onClick = {
                cloudBusy = true
                cloudError = null
                scope.launch {
                  val res = cloudActions.signInWithOtp(cloudEmail.trim(), cloudOtp.trim())
                  cloudBusy = false
                  res.onSuccess {
                    cloudEntry = false
                    cloudOtpSent = false
                    cloudOtp = ""
                    onBack?.invoke()
                  }.onFailure { cloudError = it.message ?: "SIGN_IN_FAILED" }
                }
              },
              enabled = cloudOtp.length >= 6 && !cloudBusy,
              modifier = Modifier.fillMaxWidth().height(52.dp).testTag("cloud-verify-otp"),
            ) {
              Text(stringResource(if (cloudBusy) R.string.cloud_signing_in else R.string.cloud_verify_and_start))
            }
          }
          TextButton(onClick = closeSecondary, enabled = !cloudBusy,
            modifier = Modifier.fillMaxWidth().height(44.dp)) {
            Text(stringResource(R.string.conversations_cancel))
          }
        }
        manualEntry -> Button(onClick = { dismissedError = null; onPair(invitation.trim()) },
          enabled = invitation.isNotBlank() && !scanning,
          modifier = Modifier.fillMaxWidth().height(52.dp).testTag("pairing-submit")) {
          Text(stringResource(R.string.pairing_connect))
        }
        else -> {
          if (cloudActions.enabled) {
            Button(
              onClick = { cloudEntry = true; cloudError = null; dismissedError = connection.error },
              enabled = !scanning,
              modifier = Modifier.fillMaxWidth().height(52.dp).testTag("pairing-cloud"),
            ) {
              Text(stringResource(R.string.cloud_signin_cta))
            }
            OutlinedButton(
              onClick = { dismissedError = connection.error; onScanPairing() },
              enabled = !scanning,
              modifier = Modifier.fillMaxWidth().height(52.dp).testTag("pairing-scan"),
            ) {
              Text(if (scanning) stringResource(R.string.pairing_scanning)
                else stringResource(R.string.pairing_scan))
            }
          } else {
            Button(onClick = { dismissedError = connection.error; onScanPairing() }, enabled = !scanning,
              modifier = Modifier.fillMaxWidth().height(52.dp).testTag("pairing-scan")) {
              Text(if (scanning) stringResource(R.string.pairing_scanning)
                else stringResource(R.string.pairing_scan))
            }
          }
          TextButton(onClick = { manualEntry = true; dismissedError = connection.error }, enabled = !scanning,
            modifier = Modifier.fillMaxWidth().height(48.dp).testTag("pairing-manual")) {
            Text(stringResource(R.string.pairing_manual))
          }
          TextButton(onClick = { showHelp = true; dismissedError = connection.error }, enabled = !scanning,
            modifier = Modifier.fillMaxWidth().height(44.dp).testTag("pairing-help")) {
            Text(stringResource(R.string.pairing_help))
          }
        }
      }
      Text(stringResource(R.string.pairing_requirement),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(top = 20.dp))
    }
  }
}


