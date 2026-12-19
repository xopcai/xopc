package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.BrowserVaultAuditEntry
import ai.xopc.mobile.gateway.BrowserVaultLogin
import ai.xopc.mobile.gateway.BrowserVaultResult
import ai.xopc.mobile.gateway.isSensitiveFinancialOrigin
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.themedCorners
import android.os.SystemClock
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BrowserVaultSheet(
  origin: String,
  load: suspend () -> List<BrowserVaultLogin>,
  fill: suspend (String, Boolean) -> BrowserVaultResult,
  save: (suspend (label: String?, username: String, password: String, totpSecret: String?, policy: String) -> BrowserVaultLogin)? = null,
  loadAudit: (suspend () -> List<BrowserVaultAuditEntry>)? = null,
  preferOtp: Boolean = false,
  onOtpFilled: ((BrowserVaultLogin) -> Unit)? = null,
  onSuccess: (Int, Long?) -> Unit,
  onClose: () -> Unit,
) {
  val context = LocalContext.current
  val attention = LocalAttentionColors.current
  var logins by remember { mutableStateOf<List<BrowserVaultLogin>?>(null) }
  var auditEntries by remember { mutableStateOf<List<BrowserVaultAuditEntry>?>(null) }
  var auditLoading by remember { mutableStateOf(false) }
  var selectedTab by remember { mutableIntStateOf(0) }
  var failure by remember { mutableStateOf<Int?>(null) }
  var customFailure by remember { mutableStateOf<String?>(null) }
  var pending by remember { mutableStateOf<String?>(null) }
  var attempt by remember { mutableIntStateOf(0) }
  var showingSaveForm by remember { mutableStateOf(false) }
  var saveLabel by remember { mutableStateOf("") }
  var saveUsername by remember { mutableStateOf("") }
  var savePassword by remember { mutableStateOf("") }
  var saveTotp by remember { mutableStateOf("") }
  val isFinancialOrigin = remember(origin, logins) {
    isSensitiveFinancialOrigin(origin) || logins?.any { it.sensitiveOrigin } == true
  }
  var savePolicy by remember(origin, isFinancialOrigin) {
    mutableStateOf(if (isFinancialOrigin) "manual_only" else "ask")
  }
  val scope = rememberCoroutineScope()

  // Keep FLAG_SECURE active for the entire sheet lifecycle.
  SecureWindowEffect(active = true)

  DisposableEffect(Unit) {
    onDispose {
      savePassword = ""
      saveTotp = ""
    }
  }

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

  LaunchedEffect(selectedTab, loadAudit) {
    if (selectedTab != 1 || loadAudit == null || auditEntries != null) return@LaunchedEffect
    auditLoading = true
    auditEntries = try {
      loadAudit()
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      emptyList()
    } finally {
      auditLoading = false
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
          title = if (otp) "验证身份以填入 2FA 动态码" else "验证身份以填入账号密码",
          subtitle = "${login.label} · ${extractTrustedHost(origin).ifBlank { origin }}",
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
          otp && result.code -> {
            onOtpFilled?.invoke(login)
            onSuccess(R.string.browser_vault_code, start + result.seconds * 1000L)
          }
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

  fun submitSave(fillAfter: Boolean) {
    val saveFn = save ?: return
    if (pending != null) return
    val user = saveUsername.trim()
    val pass = savePassword
    if (user.isEmpty() || pass.isEmpty()) return
    val effectivePolicy = if (isFinancialOrigin && savePolicy == "auto") "manual_only" else savePolicy
    pending = "__save__"
    failure = null
    customFailure = null
    scope.launch {
      try {
        val auth = authenticateBrowserVaultBiometric(
          context = context,
          title = if (fillAfter) "验证身份以保存并填入账号" else "验证身份以保存新账号",
          subtitle = extractTrustedHost(origin).ifBlank { origin },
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
          effectivePolicy,
        )
        saveLabel = ""
        saveUsername = ""
        savePassword = ""
        saveTotp = ""
        showingSaveForm = false
        logins = listOf(created) + logins.orEmpty()
        if (fillAfter) {
          val result = fill(created.id, false)
          when {
            result.user && result.password -> onSuccess(R.string.browser_vault_filled, null)
            result.user -> onSuccess(R.string.browser_vault_user, null)
            result.password -> onSuccess(R.string.browser_vault_password, null)
            else -> xopcShowToast(context, "已保存到密码本，请切换密码登录后重试填入")
          }
        } else {
          xopcShowToast(context, "已保存「${created.label}」到密码本")
        }
      } catch (e: CancellationException) {
        throw e
      } catch (err: Exception) {
        customFailure = err.message ?: "保存失败"
      } finally {
        pending = null
      }
    }
  }

  val hostLabel = remember(origin) { extractTrustedHost(origin).ifBlank { origin } }

  XopcBottomSheet(
    preset = XopcSheetPreset.Large,
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = { pending == null }),
    onDismissRequest = { if (pending == null) onClose() },
  ) {
    // Also secure the bottom sheet's own Dialog window on Android.
    SecureWindowEffect(active = true)

    Column(Modifier.padding(horizontal = 20.dp, vertical = 12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
          Text(
            text = if (showingSaveForm) "保存新账号" else stringResource(R.string.browser_vault_title),
            style = MaterialTheme.typography.titleLarge,
            fontWeight = FontWeight.SemiBold,
          )
          Text(
            text = "仅匹配 $hostLabel",
            style = MaterialTheme.typography.labelMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
        if (showingSaveForm) {
          TextButton(
            onClick = {
              showingSaveForm = false
              savePassword = ""
              saveTotp = ""
            },
            enabled = pending == null,
          ) { Text("返回") }
        }
        TextButton(onClick = onClose, enabled = pending == null) { Text(stringResource(R.string.browser_vault_close)) }
      }

      if (!showingSaveForm) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          FilterChip(
            selected = selectedTab == 0,
            onClick = { selectedTab = 0 },
            label = { Text("已保存 (${logins?.size ?: 0})") },
          )
          FilterChip(
            selected = selectedTab == 1,
            onClick = { selectedTab = 1 },
            label = { Text("使用记录") },
          )
        }
      }

      customFailure?.let {
        Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error)
      }
      failure?.let {
        Text(stringResource(it), Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error)
        if (it == R.string.browser_vault_error) {
          TextButton(onClick = { attempt++ }) { Text(stringResource(R.string.browser_vault_retry)) }
        }
      }

      if (showingSaveForm) {
        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          item(key = "__save_form__") {
            Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
              OutlinedTextField(
                value = saveUsername,
                onValueChange = { saveUsername = it },
                label = { Text("用户名或邮箱") },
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
                value = saveLabel,
                onValueChange = { saveLabel = it },
                label = { Text("备注名称（选填）") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
              )
              OutlinedTextField(
                value = saveTotp,
                onValueChange = { saveTotp = it },
                label = { Text("2FA 密钥（选填）") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
              )
              Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Row(
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                  Text("填充策略", style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Medium)
                  if (isFinancialOrigin) {
                    Surface(shape = CircleShape, color = attention.fill) {
                      Text(
                        text = "金融保护",
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Medium,
                        color = attention.foreground,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                      )
                    }
                  }
                }
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                  listOf("ask" to "每次询问", "manual_only" to "仅手动", "auto" to "自动填").forEach { (value, label) ->
                    val blocked = isFinancialOrigin && value == "auto"
                    FilterChip(
                      selected = savePolicy == value,
                      enabled = !blocked && pending == null,
                      onClick = { if (!blocked) savePolicy = value },
                      label = { Text(label) },
                    )
                  }
                }
                Text(
                  text = if (isFinancialOrigin) {
                    "金融类网站不支持自动填入，仅支持人工接管时手动填入。"
                  } else {
                    vaultPolicyHint(savePolicy)
                  },
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
              }
              if (pending == "__save__") LinearProgressIndicator(Modifier.fillMaxWidth())
              Row(
                modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                Button(
                  onClick = { submitSave(fillAfter = true) },
                  enabled = pending == null && saveUsername.isNotBlank() && savePassword.isNotEmpty(),
                  modifier = Modifier.weight(1f).testTag("browser-vault-save-and-fill"),
                ) {
                  Text("保存并填入")
                }
                OutlinedButton(
                  onClick = { submitSave(fillAfter = false) },
                  enabled = pending == null && saveUsername.isNotBlank() && savePassword.isNotEmpty(),
                  modifier = Modifier.weight(1f).testTag("browser-vault-save-only"),
                ) {
                  Text("仅保存")
                }
              }
            }
          }
        }
      } else if (selectedTab == 1) {
        if (auditLoading) LinearProgressIndicator(Modifier.fillMaxWidth())
        val itemsList = auditEntries.orEmpty()
        if (!auditLoading && itemsList.isEmpty()) {
          Text(
            text = "暂无使用记录",
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(vertical = 12.dp),
          )
        } else {
          LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(itemsList.take(20), key = { it.id }) { item ->
              Surface(shape = themedCorners(12), color = MaterialTheme.colorScheme.surfaceContainerLow) {
                Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                  Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    Text(
                      text = vaultAuditActionLabel(item.action),
                      style = MaterialTheme.typography.labelLarge,
                      fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                      text = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(item.timestamp)),
                      style = MaterialTheme.typography.labelSmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                  }
                  item.origin?.let {
                    Text(
                      text = extractTrustedHost(it).ifBlank { it },
                      style = MaterialTheme.typography.bodySmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                  }
                  item.actorLabel?.let {
                    Text(
                      text = it,
                      style = MaterialTheme.typography.labelSmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                  }
                }
              }
            }
          }
        }
      } else {
        if (logins == null && failure == null) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (logins?.isEmpty() == true) {
          Text(
            text = stringResource(R.string.browser_vault_empty),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          items(logins.orEmpty(), key = { it.id }) { login ->
            Surface(shape = themedCorners(14), color = MaterialTheme.colorScheme.surfaceContainerLow) {
              Column(
                Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
              ) {
                Row(
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                  Text(
                    text = login.label,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f, fill = false),
                  )
                  Surface(shape = CircleShape, color = MaterialTheme.colorScheme.surfaceContainerHighest) {
                    Text(
                      text = vaultPolicyLabel(login.policy),
                      style = MaterialTheme.typography.labelSmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                      modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                    )
                  }
                  if (login.sensitiveOrigin) {
                    Surface(shape = CircleShape, color = attention.fill) {
                      Text(
                        text = "金融保护",
                        style = MaterialTheme.typography.labelSmall,
                        color = attention.foreground,
                        modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
                      )
                    }
                  }
                }
                Text(
                  text = login.hint,
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                  if (preferOtp && login.hasTotp) {
                    Button(
                      onClick = { submit(login, true) },
                      modifier = Modifier.testTag("browser-vault-otp"),
                      enabled = pending == null,
                    ) {
                      Text(stringResource(R.string.browser_vault_otp))
                    }
                    OutlinedButton(
                      onClick = { submit(login, false) },
                      modifier = Modifier.testTag("browser-vault-fill"),
                      enabled = pending == null,
                    ) {
                      Text(stringResource(R.string.browser_vault_fill))
                    }
                  } else {
                    Button(
                      onClick = { submit(login, false) },
                      modifier = Modifier.testTag("browser-vault-fill"),
                      enabled = pending == null,
                    ) {
                      Text(stringResource(R.string.browser_vault_fill))
                    }
                    if (login.hasTotp) {
                      OutlinedButton(
                        onClick = { submit(login, true) },
                        modifier = Modifier.testTag("browser-vault-otp"),
                        enabled = pending == null,
                      ) {
                        Text(stringResource(R.string.browser_vault_otp))
                      }
                    }
                  }
                }
                if (pending == login.id) LinearProgressIndicator(Modifier.fillMaxWidth())
              }
            }
          }
          if (save != null && logins != null) {
            item(key = "__save_trigger__") {
              HorizontalDivider(Modifier.padding(vertical = 4.dp))
              OutlinedButton(
                onClick = { showingSaveForm = true },
                enabled = pending == null,
                modifier = Modifier.fillMaxWidth().testTag("browser-vault-add"),
              ) {
                Text("保存新账号")
              }
            }
          }
          item(key = "__vault_hint__") {
            Text(
              text = stringResource(R.string.browser_vault_hint),
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.padding(top = 4.dp, bottom = 8.dp),
            )
          }
        }
      }
    }
  }
}
