package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.BrowserPreviewAccess
import ai.xopc.mobile.gateway.BrowserVaultAuditEntry
import ai.xopc.mobile.gateway.BrowserVaultKeyProtection
import ai.xopc.mobile.gateway.BrowserVaultLogin
import ai.xopc.mobile.gateway.GatewayHttpException
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch
import java.text.DateFormat
import java.util.Date

@Composable
internal fun BrowserVaultSettingsScreen(
  profile: GatewayProfile,
  access: BrowserPreviewAccess,
  insets: PaddingValues,
  onBack: () -> Unit,
) {
  val context = LocalContext.current
  val scope = rememberCoroutineScope()
  var unlocked by remember { mutableStateOf(false) }
  var unlockError by remember { mutableStateOf<String?>(null) }
  var selectedTab by remember { mutableIntStateOf(0) }
  var entries by remember { mutableStateOf<List<BrowserVaultLogin>>(emptyList()) }
  var auditEntries by remember { mutableStateOf<List<BrowserVaultAuditEntry>>(emptyList()) }
  var keyProtection by remember { mutableStateOf<BrowserVaultKeyProtection?>(null) }
  var canManage by remember { mutableStateOf(false) }
  var permissionDenied by remember { mutableStateOf(false) }
  var loading by remember { mutableStateOf(false) }
  var errorText by remember { mutableStateOf<String?>(null) }
  var searchQuery by remember { mutableStateOf("") }
  var showingCreateForm by remember { mutableStateOf(false) }
  var formOrigin by remember { mutableStateOf("https://") }
  var formLabel by remember { mutableStateOf("") }
  var formUsername by remember { mutableStateOf("") }
  var formPassword by remember { mutableStateOf("") }
  var formTotp by remember { mutableStateOf("") }
  var formPolicy by remember { mutableStateOf("ask") }

  DisposableEffect(Unit) {
    onDispose {
      formPassword = ""
      formTotp = ""
    }
  }

  suspend fun loadData() {
    loading = true
    errorText = null
    permissionDenied = false
    try {
      val list = access.vaultListAll(profile.gatewayId)
      entries = list.entries
      canManage = list.canManage
      keyProtection = list.keyProtection
      if (list.canManage) {
        auditEntries = runCatching { access.vaultAudit(profile.gatewayId, 50) }.getOrDefault(emptyList())
      }
    } catch (err: GatewayHttpException) {
      canManage = false
      if (err.status == 403 || err.status == 409) {
        permissionDenied = true
        errorText = "当前移动设备未开启全局凭据库管理权限（vault.manage），接管浏览器时仍可使用安全填充与即时保存。"
      } else {
        errorText = "加载凭据库失败（HTTP ${err.status}），请重试。"
      }
    } catch (_: Exception) {
      canManage = false
      errorText = "无法连接网关加载凭据库，请检查网络后重试。"
    } finally {
      loading = false
    }
  }

  fun unlock() {
    scope.launch {
      unlockError = null
      when (val result = authenticateBrowserVaultBiometric(context, "解锁浏览器凭据库", "验证身份以管理已保存网站凭据与审计记录")) {
        BiometricGateResult.Authenticated -> {
          unlocked = true
          loadData()
        }
        BiometricGateResult.Cancelled -> Unit
        is BiometricGateResult.Failed -> unlockError = result.message
      }
    }
  }

  LaunchedEffect(profile.gatewayId) {
    if (!unlocked) unlock()
  }

  XopcFloatingHeaderScaffold(
    modifier = Modifier.fillMaxSize().padding(insets),
    header = {
      XopcPageHeader("vault-settings-back", onBack, title = "浏览器凭据库")
    },
  ) { headerTopPadding ->
    if (!unlocked) {
      Box(
        Modifier.fillMaxSize().padding(top = headerTopPadding, start = 24.dp, end = 24.dp),
        contentAlignment = Alignment.Center,
      ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
          Text("验证身份以解锁凭据库", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
          Text(
            "所有密码均以 AES-256-GCM 加密存储，AI 永远无法看到明文密码或 2FA 密钥。",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          unlockError?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
          Button(onClick = { unlock() }) { Text("验证身份") }
        }
      }
      return@XopcFloatingHeaderScaffold
    }

    val filtered = remember(entries, searchQuery) {
      val q = searchQuery.trim().lowercase()
      if (q.isEmpty()) entries else entries.filter {
        it.label.lowercase().contains(q) || it.origin.lowercase().contains(q) || it.hint.lowercase().contains(q)
      }
    }

    LazyColumn(
      modifier = Modifier.fillMaxSize().padding(horizontal = 16.dp),
      contentPadding = PaddingValues(top = headerTopPadding + 8.dp, bottom = 24.dp),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      item {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          FilterChip(selected = selectedTab == 0, onClick = { selectedTab = 0 }, label = { Text("已保存凭据 (${entries.size})") })
          FilterChip(selected = selectedTab == 1, onClick = { selectedTab = 1 }, label = { Text("使用审计 (${auditEntries.size})") })
        }
      }
      keyProtection?.let { kp ->
        item {
          Text(kp.detail, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
      }
      if (loading) {
        item { LinearProgressIndicator(Modifier.fillMaxWidth()) }
      }
      errorText?.let { err ->
        item {
          Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
              err,
              style = MaterialTheme.typography.bodySmall,
              color = if (permissionDenied) MaterialTheme.colorScheme.onSurfaceVariant else MaterialTheme.colorScheme.error,
            )
            if (!permissionDenied) {
              OutlinedButton(onClick = { scope.launch { loadData() } }) { Text("重试") }
            }
          }
        }
      }

      if (selectedTab == 0) {
        if (canManage) {
          item {
            OutlinedTextField(
              value = searchQuery,
              onValueChange = { searchQuery = it },
              placeholder = { Text("搜索站点或账号") },
              singleLine = true,
              modifier = Modifier.fillMaxWidth(),
            )
          }
          item {
            if (!showingCreateForm) {
              OutlinedButton(onClick = { showingCreateForm = true }, modifier = Modifier.fillMaxWidth()) {
                Text("新增网站凭据")
              }
            } else {
              Surface(shape = themedCorners(14), color = MaterialTheme.colorScheme.surfaceContainerLow) {
                Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                  Text("新增网站凭据", style = MaterialTheme.typography.titleSmall)
                  OutlinedTextField(formOrigin, { formOrigin = it }, label = { Text("网址 (https://...)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                  OutlinedTextField(formLabel, { formLabel = it }, label = { Text("名称（可选）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                  OutlinedTextField(formUsername, { formUsername = it }, label = { Text("账号 / 邮箱") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                  OutlinedTextField(formPassword, { formPassword = it }, label = { Text("密码") }, visualTransformation = PasswordVisualTransformation(), singleLine = true, modifier = Modifier.fillMaxWidth())
                  OutlinedTextField(formTotp, { formTotp = it }, label = { Text("2FA TOTP 密钥（可选）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                  Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    listOf("manual_only" to "仅手动", "ask" to "填充前询问", "auto" to "自动").forEach { (valPolicy, lbl) ->
                      FilterChip(selected = formPolicy == valPolicy, onClick = { formPolicy = valPolicy }, label = { Text(lbl) })
                    }
                  }
                  Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                      onClick = {
                        scope.launch {
                          runCatching {
                            access.vaultCreate(profile.gatewayId, formOrigin.trim(), formLabel.trim().ifEmpty { null }, formUsername.trim(), formPassword, formTotp.trim().ifEmpty { null }, formPolicy)
                          }.onSuccess { created ->
                            entries = listOf(created) + entries
                            formOrigin = "https://"
                            formLabel = ""
                            formUsername = ""
                            formPassword = ""
                            formTotp = ""
                            showingCreateForm = false
                          }.onFailure { err ->
                            errorText = err.message ?: "保存失败"
                          }
                        }
                      },
                      enabled = formUsername.isNotBlank() && formPassword.isNotEmpty(),
                    ) { Text("保存") }
                    TextButton(onClick = { showingCreateForm = false; formPassword = ""; formTotp = "" }) { Text("取消") }
                  }
                }
              }
            }
          }
          items(filtered, key = { it.id }) { entry ->
            Surface(shape = themedCorners(14), color = MaterialTheme.colorScheme.surfaceContainerLow) {
              Row(
                Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                  Text(entry.label, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                  Text(entry.origin, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                  Text(
                    "${entry.hint} · ${vaultPolicyLabel(entry.policy)}${if (entry.hasTotp) " · 2FA" else ""}",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                  )
                }
                TextButton(
                  onClick = {
                    scope.launch {
                      runCatching { access.vaultDelete(profile.gatewayId, entry.id) }
                        .onSuccess { entries = entries.filterNot { it.id == entry.id } }
                    }
                  },
                ) {
                  Text("删除", color = MaterialTheme.colorScheme.error)
                }
              }
            }
          }
        }
      } else {
        if (auditEntries.isEmpty() && !loading) {
          item { Text("暂无使用审计记录", color = MaterialTheme.colorScheme.onSurfaceVariant) }
        } else {
          items(auditEntries, key = { it.id }) { item ->
            Surface(shape = themedCorners(12), color = MaterialTheme.colorScheme.surfaceContainerLow) {
              Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                  Text(vaultAuditActionLabel(item.action), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.SemiBold)
                  Text(
                    DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(item.timestamp)),
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                  )
                }
                item.origin?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                item.actorLabel?.let { Text(it, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
              }
            }
          }
        }
      }
    }
  }
}

private fun vaultPolicyLabel(policy: String): String = when (policy) {
  "manual_only" -> "仅手动"
  "auto" -> "自动填充"
  else -> "填充前询问"
}

private fun vaultAuditActionLabel(action: String): String = when (action) {
  "fill_password" -> "填充账号密码"
  "fill_totp" -> "填入 2FA 验证码"
  "takeover_save" -> "接管期保存凭据"
  "create" -> "新增凭据"
  "update" -> "更新凭据"
  "delete" -> "删除凭据"
  "import_csv" -> "CSV 导入"
  else -> action
}
