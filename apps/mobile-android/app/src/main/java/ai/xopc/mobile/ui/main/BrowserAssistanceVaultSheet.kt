package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.AssistanceBrowserVaultContext
import ai.xopc.mobile.gateway.AssistanceVaultLoginResult
import ai.xopc.mobile.gateway.AssistanceVaultOtpResult
import ai.xopc.mobile.gateway.BrowserVaultLogin
import ai.xopc.mobile.gateway.isSensitiveFinancialOrigin
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.Checkbox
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BrowserAssistanceVaultSheet(
  assistanceId: String,
  category: String,
  siteFallback: String,
  mode: String,
  loadContext: suspend () -> AssistanceBrowserVaultContext,
  submitSavedLogin: suspend (credentialId: String) -> AssistanceVaultLoginResult,
  submitDirectLogin: suspend (username: String, password: String, saveToVault: Boolean, policy: String) -> AssistanceVaultLoginResult,
  submitSavedTotp: suspend (credentialId: String) -> AssistanceVaultOtpResult,
  submitDirectOtp: suspend (code: String) -> AssistanceVaultOtpResult,
  onResumed: (notice: String) -> Unit,
  onFallbackBrowser: (() -> Unit)?,
  onClose: () -> Unit,
) {
  val context = LocalContext.current
  val scope = rememberCoroutineScope()

  var vaultCtx by remember(assistanceId) { mutableStateOf<AssistanceBrowserVaultContext?>(null) }
  var loadError by remember(assistanceId) { mutableStateOf<String?>(null) }
  var attempt by remember(assistanceId) { mutableIntStateOf(0) }
  var showDirectForm by remember(assistanceId) { mutableStateOf(false) }

  var username by remember(assistanceId) { mutableStateOf("") }
  var password by remember(assistanceId) { mutableStateOf("") }
  var showPassword by remember(assistanceId) { mutableStateOf(false) }
  var saveToVault by remember(assistanceId) { mutableStateOf(true) }
  var policy by remember(assistanceId) { mutableStateOf("ask") }
  var otpCode by remember(assistanceId) { mutableStateOf("") }

  var pendingKey by remember(assistanceId) { mutableStateOf<String?>(null) }
  var errorText by remember(assistanceId) { mutableStateOf<String?>(null) }

  SecureWindowEffect(active = true)

  DisposableEffect(assistanceId) {
    onDispose {
      password = ""
      otpCode = ""
    }
  }

  LaunchedEffect(assistanceId, attempt) {
    vaultCtx = null
    loadError = null
    errorText = null
    try {
      val loaded = loadContext()
      vaultCtx = loaded
      val financial = loaded.sensitiveOrigin || isSensitiveFinancialOrigin(loaded.origin)
      policy = if (financial) "manual_only" else "ask"
      val qrOnly = loaded.entries.isEmpty() &&
        loaded.formHints != null &&
        !loaded.formHints.hasPasswordInput &&
        loaded.formHints.hasQrLoginCue
      showDirectForm = loaded.entries.isEmpty() && !qrOnly
    } catch (e: CancellationException) {
      throw e
    } catch (err: Exception) {
      loadError = err.message?.takeIf(String::isNotBlank) ?: "无法加载密码本，请检查连接后重试。"
    }
  }

  val isBusy = pendingKey != null
  val entries = vaultCtx?.entries.orEmpty()
  val totpEntries = remember(entries) { entries.filter { it.hasTotp } }
  val hostLabel = remember(vaultCtx?.origin, siteFallback) {
    val origin = vaultCtx?.origin.orEmpty()
    extractTrustedHost(origin).ifBlank { siteFallback.ifBlank { origin } }
  }
  val isFinancial = remember(vaultCtx) {
    vaultCtx != null && (vaultCtx!!.sensitiveOrigin || isSensitiveFinancialOrigin(vaultCtx!!.origin))
  }
  val qrOnlyCollapsed = category == "login" &&
    entries.isEmpty() &&
    !showDirectForm &&
    vaultCtx?.formHints != null &&
    !vaultCtx!!.formHints!!.hasPasswordInput &&
    vaultCtx!!.formHints!!.hasQrLoginCue

  fun runSavedLogin(entry: BrowserVaultLogin) {
    if (isBusy) return
    pendingKey = "saved:${entry.id}"
    errorText = null
    scope.launch {
      try {
        val auth = authenticateBrowserVaultBiometric(
          context = context,
          title = "验证身份以安全登录",
          subtitle = "$hostLabel · ${entry.hint}",
        )
        if (auth != BiometricGateResult.Authenticated) {
          if (auth is BiometricGateResult.Failed) errorText = auth.message
          return@launch
        }
        val result = submitSavedLogin(entry.id)
        if (!result.filledUsername && !result.filledPassword) {
          errorText = "当前网页未检测到账号密码输入框，请先切到密码登录页或改用浏览器操作。"
          return@launch
        }
        onResumed("已安全填入账号密码，正在继续登录…")
      } catch (e: CancellationException) {
        throw e
      } catch (err: Exception) {
        errorText = err.message?.takeIf(String::isNotBlank) ?: "填入失败，请检查网页状态后重试。"
      } finally {
        pendingKey = null
      }
    }
  }

  fun runDirectLogin() {
    val trimmedUser = username.trim()
    val rawPassword = password
    if (isBusy || trimmedUser.isEmpty() || rawPassword.isEmpty()) return
    pendingKey = "direct"
    errorText = null
    password = ""
    scope.launch {
      try {
        val effectivePolicy = if (isFinancial) "manual_only" else policy
        val result = submitDirectLogin(trimmedUser, rawPassword, saveToVault, effectivePolicy)
        if (result.savedEntry != null) {
          vaultCtx = vaultCtx?.copy(entries = listOf(result.savedEntry) + vaultCtx!!.entries.filterNot { it.id == result.savedEntry.id })
        }
        if (!result.filledUsername && !result.filledPassword) {
          password = rawPassword
          errorText = "当前网页未检测到账号密码输入框，请先切到密码登录页或改用浏览器操作。"
          return@launch
        }
        username = ""
        val notice = when {
          result.saveWarning != null -> "已安全填入并继续登录（本次未能保存到密码本）"
          result.savedEntry != null -> "已保存到密码本并安全填入，正在继续登录…"
          else -> "已安全填入账号密码，正在继续登录…"
        }
        onResumed(notice)
      } catch (e: CancellationException) {
        password = rawPassword
        throw e
      } catch (err: Exception) {
        password = rawPassword
        errorText = err.message?.takeIf(String::isNotBlank) ?: "登录填入失败，请稍后重试。"
      } finally {
        pendingKey = null
      }
    }
  }

  fun runSavedTotp(entry: BrowserVaultLogin) {
    if (isBusy) return
    pendingKey = "totp:${entry.id}"
    errorText = null
    scope.launch {
      try {
        val auth = authenticateBrowserVaultBiometric(
          context = context,
          title = "验证身份以填入动态码",
          subtitle = "$hostLabel · ${entry.hint}",
        )
        if (auth != BiometricGateResult.Authenticated) {
          if (auth is BiometricGateResult.Failed) errorText = auth.message
          return@launch
        }
        val result = submitSavedTotp(entry.id)
        if (!result.filled) {
          errorText = "当前网页未检测到验证码输入框，请打开验证框或改用浏览器操作。"
          return@launch
        }
        onResumed("已安全填入 2FA 动态码，正在继续…")
      } catch (e: CancellationException) {
        throw e
      } catch (err: Exception) {
        errorText = err.message?.takeIf(String::isNotBlank) ?: "填入动态码失败，请稍后重试。"
      } finally {
        pendingKey = null
      }
    }
  }

  fun runDirectOtp() {
    val trimmedCode = otpCode.trim()
    if (isBusy || trimmedCode.isEmpty()) return
    pendingKey = "otp-code"
    errorText = null
    otpCode = ""
    scope.launch {
      try {
        val result = submitDirectOtp(trimmedCode)
        if (!result.filled) {
          otpCode = trimmedCode
          errorText = "当前网页未检测到验证码输入框，请改用浏览器操作。"
          return@launch
        }
        onResumed("已安全填入验证码，正在继续…")
      } catch (e: CancellationException) {
        otpCode = trimmedCode
        throw e
      } catch (err: Exception) {
        otpCode = trimmedCode
        errorText = err.message?.takeIf(String::isNotBlank) ?: "验证码填入失败，请稍后重试。"
      } finally {
        pendingKey = null
      }
    }
  }

  XopcBottomSheet(
    preset = XopcSheetPreset.Large,
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = { !isBusy }),
    onDismissRequest = { if (!isBusy) onClose() },
  ) {
    SecureWindowEffect(active = true)

    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 20.dp, vertical = 12.dp)
        .testTag("browser-assistance-vault-sheet"),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Row(verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
          Text(
            text = if (category == "mfa") "安全填入验证码" else "密码本安全登录",
            style = MaterialTheme.typography.titleLarge,
            fontWeight = FontWeight.SemiBold,
          )
          Text(
            text = buildString {
              if (hostLabel.isNotBlank()) append(hostLabel).append(" · ")
              append("直填网页，助手不可见")
            },
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
        TextButton(onClick = { if (!isBusy) onClose() }, enabled = !isBusy) {
          Text("关闭")
        }
      }

      if (vaultCtx == null && loadError == null) {
        LinearProgressIndicator(Modifier.fillMaxWidth())
      } else if (loadError != null) {
        Text(
          text = loadError!!,
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.error,
          modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        )
        OutlinedButton(onClick = { attempt += 1 }, enabled = !isBusy) {
          Text("重试")
        }
      } else if (category == "login") {
        when {
          qrOnlyCollapsed -> {
            Surface(
              shape = themedCorners(12),
              color = MaterialTheme.colorScheme.surfaceContainerHigh,
              modifier = Modifier.fillMaxWidth(),
            ) {
              Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                  text = "当前网页正处于扫码登录，可直接扫码后在聊天中点击继续，或切换为账号密码登录。",
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                OutlinedButton(
                  onClick = { showDirectForm = true },
                  enabled = !isBusy,
                ) {
                  Text("改用账号密码登录")
                }
              }
            }
          }

          !showDirectForm && entries.isNotEmpty() -> {
            LazyColumn(
              modifier = Modifier.weight(1f, fill = false),
              verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              items(entries, key = { it.id }) { entry ->
                val rowBusy = pendingKey == "saved:${entry.id}"
                Surface(
                  shape = themedCorners(12),
                  color = MaterialTheme.colorScheme.surfaceContainerHigh,
                  modifier = Modifier.fillMaxWidth(),
                ) {
                  Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                  ) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                      Text(
                        text = entry.label,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                      )
                      Text(
                        text = buildString {
                          append(entry.hint)
                          if (entry.hasTotp) append(" · 2FA")
                        },
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                      )
                    }
                    Button(
                      onClick = { runSavedLogin(entry) },
                      enabled = !isBusy,
                      shape = themedCorners(10),
                      modifier = Modifier.testTag("assistance-vault-saved-login-${entry.id}"),
                    ) {
                      Text(if (rowBusy) "填入中…" else "一键登录")
                    }
                  }
                }
              }
            }
            TextButton(
              onClick = {
                showDirectForm = true
                errorText = null
              },
              enabled = !isBusy,
            ) {
              Text("+ 使用其他账号登录")
            }
          }

          else -> {
            OutlinedTextField(
              value = username,
              onValueChange = {
                username = it
                if (errorText != null) errorText = null
              },
              label = { Text("用户名、手机号或邮箱") },
              singleLine = true,
              enabled = !isBusy,
              keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next),
              modifier = Modifier.fillMaxWidth().testTag("assistance-vault-username"),
            )
            OutlinedTextField(
              value = password,
              onValueChange = {
                password = it
                if (errorText != null) errorText = null
              },
              label = { Text("密码（直填网页，助手不可见）") },
              singleLine = true,
              enabled = !isBusy,
              visualTransformation = if (showPassword) VisualTransformation.None else PasswordVisualTransformation(),
              keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
              trailingIcon = {
                TextButton(onClick = { showPassword = !showPassword }, enabled = !isBusy) {
                  Text(if (showPassword) "隐藏" else "显示")
                }
              },
              modifier = Modifier.fillMaxWidth().testTag("assistance-vault-password"),
            )

            Row(
              modifier = Modifier
                .fillMaxWidth()
                .clip(themedCorners(10))
                .clickable(enabled = !isBusy) { saveToVault = !saveToVault },
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Checkbox(
                checked = saveToVault,
                onCheckedChange = { if (!isBusy) saveToVault = it },
                enabled = !isBusy,
              )
              Text(
                text = "安全保存到密码本（下次免输）",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurface,
              )
            }

            if (saveToVault && !isFinancial) {
              Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf("ask" to "每次询问", "manual_only" to "仅手动", "auto" to "自动填").forEach { (value, label) ->
                  FilterChip(
                    selected = policy == value,
                    onClick = { if (!isBusy) policy = value },
                    label = { Text(label) },
                  )
                }
              }
            } else if (saveToVault && isFinancial) {
              Text(
                text = "敏感金融站点将自动设为「仅手动」保护策略。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }

            Row(
              modifier = Modifier.fillMaxWidth(),
              horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              Button(
                onClick = { runDirectLogin() },
                enabled = !isBusy && username.trim().isNotEmpty() && password.isNotEmpty(),
                shape = themedCorners(10),
                modifier = Modifier.weight(1f).testTag("assistance-vault-direct-submit"),
              ) {
                Text(if (pendingKey == "direct") "安全填入中…" else "安全填入并登录")
              }
              if (entries.isNotEmpty()) {
                OutlinedButton(
                  onClick = {
                    showDirectForm = false
                    password = ""
                    errorText = null
                  },
                  enabled = !isBusy,
                  shape = themedCorners(10),
                ) {
                  Text("已存账号")
                }
              }
            }
          }
        }
      } else {
        if (totpEntries.isNotEmpty()) {
          Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            totpEntries.forEach { entry ->
              val rowBusy = pendingKey == "totp:${entry.id}"
              Surface(
                shape = themedCorners(12),
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
                modifier = Modifier.fillMaxWidth(),
              ) {
                Row(
                  modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                  Column(Modifier.weight(1f)) {
                    Text(entry.label, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(entry.hint, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                  }
                  Button(
                    onClick = { runSavedTotp(entry) },
                    enabled = !isBusy,
                    shape = themedCorners(10),
                  ) {
                    Text(if (rowBusy) "填入中…" else "填入 2FA")
                  }
                }
              }
            }
          }
        }

        OutlinedTextField(
          value = otpCode,
          onValueChange = {
            otpCode = it
            if (errorText != null) errorText = null
          },
          label = { Text("短信 / 邮箱 / 动态验证码") },
          singleLine = true,
          enabled = !isBusy,
          keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number, imeAction = ImeAction.Done),
          modifier = Modifier.fillMaxWidth().testTag("assistance-vault-otp-code"),
        )
        Button(
          onClick = { runDirectOtp() },
          enabled = !isBusy && otpCode.trim().isNotEmpty(),
          shape = themedCorners(10),
          modifier = Modifier.fillMaxWidth().testTag("assistance-vault-otp-submit"),
        ) {
          Text(if (pendingKey == "otp-code") "安全填入中…" else "填入验证码并继续")
        }
      }

      if (errorText != null) {
        Text(
          text = errorText!!,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.error,
          modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite },
        )
      }

      if (onFallbackBrowser != null) {
        HorizontalDivider(modifier = Modifier.padding(top = 4.dp))
        TextButton(
          onClick = {
            if (!isBusy) {
              onClose()
              onFallbackBrowser()
            }
          },
          enabled = !isBusy,
          modifier = Modifier.align(Alignment.End),
        ) {
          Text(if (mode == "extension") "查看电脑 Chrome 画面" else "改去浏览器手动操作")
        }
      }
    }
  }
}
