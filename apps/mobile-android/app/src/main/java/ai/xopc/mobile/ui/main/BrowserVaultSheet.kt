package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.BrowserVaultLogin
import ai.xopc.mobile.gateway.BrowserVaultResult
import android.os.SystemClock
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BrowserVaultSheet(
  origin: String,
  load: suspend () -> List<BrowserVaultLogin>,
  fill: suspend (String, Boolean) -> BrowserVaultResult,
  save: (suspend (label: String?, username: String, password: String, totpSecret: String?, policy: String) -> BrowserVaultLogin)? = null,
  onSuccess: (Int, Long?) -> Unit,
  onClose: () -> Unit,
) {
  val context = LocalContext.current
  var logins by remember { mutableStateOf<List<BrowserVaultLogin>?>(null) }
  var failure by remember { mutableStateOf<Int?>(null) }
  var customFailure by remember { mutableStateOf<String?>(null) }
  var pending by remember { mutableStateOf<String?>(null) }
  var attempt by remember { mutableIntStateOf(0) }
  var showingSaveForm by remember { mutableStateOf(false) }
  var saveLabel by remember { mutableStateOf("") }
  var saveUsername by remember { mutableStateOf("") }
  var savePassword by remember { mutableStateOf("") }
  var saveTotp by remember { mutableStateOf("") }
  var savePolicy by remember { mutableStateOf("ask") }
  val scope = rememberCoroutineScope()

  LaunchedEffect(attempt) {
    logins = null
    failure = null
    customFailure = null
    try {
      logins = load()
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      failure = R.string.browser_vault_error
    }
  }

  fun submit(login: BrowserVaultLogin, otp: Boolean) {
    if (pending != null) return
    pending = login.id
    failure = null
    customFailure = null
    scope.launch {
      try {
        val auth = authenticateBrowserVaultBiometric(
          context = context,
          title = if (otp) "验证身份以填入 2FA 验证码" else "验证身份以填充账号密码",
          subtitle = "${login.label} · $origin",
        )
        when (auth) {
          BiometricGateResult.Authenticated -> Unit
          BiometricGateResult.Cancelled -> return@launch
          is BiometricGateResult.Failed -> {
            customFailure = auth.message
            return@launch
          }
        }
        val start = SystemClock.elapsedRealtime()
        val result = fill(login.id, otp)
        when {
          otp && result.code -> onSuccess(R.string.browser_vault_code, start + result.seconds * 1000L)
          otp -> failure = R.string.browser_vault_missing_code
          result.user && result.password -> onSuccess(R.string.browser_vault_filled, null)
          result.user -> onSuccess(R.string.browser_vault_user, null)
          result.password -> onSuccess(R.string.browser_vault_password, null)
          else -> failure = R.string.browser_vault_missing
        }
      } catch (e: CancellationException) {
        throw e
      } catch (_: Exception) {
        failure = R.string.browser_vault_error
      } finally {
        pending = null
      }
    }
  }

  fun submitSave() {
    val saveFn = save ?: return
    if (pending != null) return
    val user = saveUsername.trim()
    val pass = savePassword
    if (user.isEmpty() || pass.isEmpty()) return
    pending = "__save__"
    failure = null
    customFailure = null
    scope.launch {
      try {
        val auth = authenticateBrowserVaultBiometric(
          context = context,
          title = "验证身份以保存凭据",
          subtitle = origin,
        )
        if (auth != BiometricGateResult.Authenticated) {
          if (auth is BiometricGateResult.Failed) customFailure = auth.message
          return@launch
        }
        val created = saveFn(
          saveLabel.trim().ifEmpty { null },
          user,
          pass,
          saveTotp.trim().ifEmpty { null },
          savePolicy,
        )
        saveLabel = ""
        saveUsername = ""
        savePassword = ""
        saveTotp = ""
        showingSaveForm = false
        logins = listOf(created) + logins.orEmpty()
      } catch (e: CancellationException) {
        throw e
      } catch (err: Exception) {
        customFailure = err.message ?: "保存失败"
      } finally {
        pending = null
      }
    }
  }

  XopcBottomSheet(
    preset = XopcSheetPreset.Large,
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = { pending == null }),
    onDismissRequest = { if (pending == null) onClose() },
  ) {
    Column(Modifier.padding(horizontal = 20.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(R.string.browser_vault_title), Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
        TextButton(onClick = onClose, enabled = pending == null) { Text(stringResource(R.string.browser_vault_close)) }
      }
      Text(origin, style = MaterialTheme.typography.titleSmall)
      Text(stringResource(R.string.browser_vault_hint), color = MaterialTheme.colorScheme.onSurfaceVariant)
      customFailure?.let {
        Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error)
      }
      failure?.let {
        Text(stringResource(it), Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error)
        if (it == R.string.browser_vault_error) {
          TextButton(onClick = { attempt++ }) { Text(stringResource(R.string.browser_vault_retry)) }
        }
      }
      if (logins == null && failure == null) LinearProgressIndicator(Modifier.fillMaxWidth())
      if (logins?.isEmpty() == true) Text(stringResource(R.string.browser_vault_empty))
      LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        items(logins.orEmpty(), key = { it.id }) { login ->
          Column(Modifier.fillMaxWidth().padding(vertical = 6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(login.label, style = MaterialTheme.typography.titleMedium)
            Text(login.hint, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
              Button({ submit(login, false) }, Modifier.testTag("browser-vault-fill"), enabled = pending == null) {
                Text(stringResource(R.string.browser_vault_fill))
              }
              if (login.hasTotp) {
                OutlinedButton({ submit(login, true) }, Modifier.testTag("browser-vault-otp"), enabled = pending == null) {
                  Text(stringResource(R.string.browser_vault_otp))
                }
              }
            }
            if (pending == login.id) LinearProgressIndicator(Modifier.fillMaxWidth())
          }
        }
        if (save != null && logins != null) {
          item(key = "__save_section__") {
            HorizontalDivider(Modifier.padding(vertical = 6.dp))
            if (!showingSaveForm) {
              OutlinedButton(
                onClick = { showingSaveForm = true },
                enabled = pending == null,
                modifier = Modifier.fillMaxWidth(),
              ) {
                Text("保存当前站点登录到凭据库")
              }
            } else {
              Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("保存到凭据库 ($origin)", style = MaterialTheme.typography.titleSmall)
                OutlinedTextField(
                  value = saveLabel,
                  onValueChange = { saveLabel = it },
                  label = { Text("名称（可选）") },
                  singleLine = true,
                  modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                  value = saveUsername,
                  onValueChange = { saveUsername = it },
                  label = { Text("账号 / 邮箱 / 手机号") },
                  singleLine = true,
                  modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                  value = savePassword,
                  onValueChange = { savePassword = it },
                  label = { Text("密码") },
                  visualTransformation = PasswordVisualTransformation(),
                  singleLine = true,
                  modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                  value = saveTotp,
                  onValueChange = { saveTotp = it },
                  label = { Text("2FA TOTP 密钥（可选）") },
                  singleLine = true,
                  modifier = Modifier.fillMaxWidth(),
                )
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                  listOf("manual_only" to "仅手动", "ask" to "填充前询问", "auto" to "自动").forEach { (value, label) ->
                    FilterChip(
                      selected = savePolicy == value,
                      onClick = { savePolicy = value },
                      label = { Text(label) },
                    )
                  }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                  Button(
                    onClick = { submitSave() },
                    enabled = pending == null && saveUsername.isNotBlank() && savePassword.isNotEmpty(),
                  ) {
                    Text("保存")
                  }
                  TextButton(
                    onClick = {
                      showingSaveForm = false
                      savePassword = ""
                      saveTotp = ""
                    },
                    enabled = pending == null,
                  ) {
                    Text("取消")
                  }
                }
              }
            }
          }
        }
      }
    }
  }
}
