package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.BrowserPreviewAccess
import ai.xopc.mobile.gateway.BrowserVaultAuditEntry
import ai.xopc.mobile.gateway.BrowserVaultKeyProtection
import ai.xopc.mobile.gateway.BrowserVaultLogin
import ai.xopc.mobile.gateway.GatewayHttpException
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.isSensitiveFinancialOrigin
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.themedCorners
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
import androidx.compose.foundation.shape.CircleShape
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.launch

@Composable
internal fun BrowserVaultSettingsScreen(
  profile: GatewayProfile,
  access: BrowserPreviewAccess,
  insets: PaddingValues,
  onBack: () -> Unit,
) {
  val context = LocalContext.current
  val attention = LocalAttentionColors.current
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
  var updatingPolicyId by remember { mutableStateOf<String?>(null) }
  var errorText by remember { mutableStateOf<String?>(null) }
  var searchQuery by remember { mutableStateOf("") }
  var showingCreateForm by remember { mutableStateOf(false) }
  var formOrigin by remember { mutableStateOf("https://") }
  var formLabel by remember { mutableStateOf("") }
  var formUsername by remember { mutableStateOf("") }
  var formPassword by remember { mutableStateOf("") }
  var formTotp by remember { mutableStateOf("") }
  var formPolicy by remember { mutableStateOf("ask") }

  // Apply FLAG_SECURE while the password book settings screen is visible.
  SecureWindowEffect(active = true)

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
        errorText = "当前设备未开启全局密码本管理权限，接管网页时仍可使用安全填入与现场保存。"
      } else {
        errorText = "加载密码本失败，请稍后重试。"
      }
    } catch (_: Exception) {
      canManage = false
      errorText = "暂时连不上电脑端，请检查网络后重试。"
    } finally {
      loading = false
    }
  }

  fun unlock() {
    scope.launch {
      unlockError = null
      when (val result = authenticateBrowserVaultBiometric(context, "解锁密码本", "验证身份以管理已保存账号与使用记录")) {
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
      XopcPageHeader("vault-settings-back", onBack, title = "密码本")
    },
  ) { headerTopPadding ->
    if (!unlocked) {
      Box(
        Modifier.fillMaxSize().padding(top = headerTopPadding, start = 24.dp, end = 24.dp),
        contentAlignment = Alignment.Center,
      ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp)) {
          Text("验证身份以解锁密码本", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold)
          Text(
            "所有账号和密码均本地加密保存，助手永远无法看到明文密码或动态码密钥。",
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
    val isFormFinancial = remember(formOrigin) { isSensitiveFinancialOrigin(formOrigin) }
    LaunchedEffect(isFormFinancial) {
      if (isFormFinancial && formPolicy == "auto") {
        formPolicy = "manual_only"
      }
    }

    LazyColumn(
      modifier = Modifier.fillMaxSize().padding(horizontal = 16.dp),
      contentPadding = PaddingValues(top = headerTopPadding + 8.dp, bottom = 24.dp),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      item {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          FilterChip(selected = selectedTab == 0, onClick = { selectedTab = 0 }, label = { Text("已保存账号 (${entries.size})") })
          FilterChip(selected = selectedTab == 1, onClick = { selectedTab = 1 }, label = { Text("使用记录 (${auditEntries.size})") })
        }
      }
      item {
        Text(
          text = "按网站控制助手能否填入，所有账号本地加密保存。",
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
      keyProtection?.detail?.takeIf { it.isNotBlank() && !it.contains("AES", ignoreCase = true) }?.let { detail ->
        item {
          Text(detail, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
      }
      if (loading && entries.isEmpty() && auditEntries.isEmpty()) {
        item { XopcListSkeleton(rows = 4) }
      } else if (loading) {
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
              placeholder = { Text("搜索网站或账号") },
              singleLine = true,
              modifier = Modifier.fillMaxWidth(),
            )
          }
          item {
            if (!showingCreateForm) {
              OutlinedButton(onClick = { showingCreateForm = true }, modifier = Modifier.fillMaxWidth()) {
                Text("保存新账号")
              }
            } else {
              Surface(shape = themedCorners(14), color = MaterialTheme.colorScheme.surfaceContainerLow) {
                Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                  Text("保存新账号", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                  OutlinedTextField(formOrigin, { formOrigin = it }, label = { Text("网址 (https://...)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                  OutlinedTextField(formLabel, { formLabel = it }, label = { Text("备注名称（选填）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                  OutlinedTextField(formUsername, { formUsername = it }, label = { Text("用户名或邮箱") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                  OutlinedTextField(formPassword, { formPassword = it }, label = { Text("密码") }, visualTransformation = PasswordVisualTransformation(), singleLine = true, modifier = Modifier.fillMaxWidth())
                  OutlinedTextField(formTotp, { formTotp = it }, label = { Text("2FA 密钥（选填）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                  Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                      Text("填充策略", style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Medium)
                      if (isFormFinancial) {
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
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                      listOf("ask" to "每次询问", "manual_only" to "仅手动", "auto" to "自动填").forEach { (valPolicy, lbl) ->
                        val blocked = isFormFinancial && valPolicy == "auto"
                        FilterChip(
                          selected = formPolicy == valPolicy,
                          enabled = !blocked,
                          onClick = { if (!blocked) formPolicy = valPolicy },
                          label = { Text(lbl) },
                        )
                      }
                    }
                    Text(
                      text = if (isFormFinancial) "金融网站仅支持人工接管时手动填入" else vaultPolicyHint(formPolicy),
                      style = MaterialTheme.typography.bodySmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                  }
                  Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                      onClick = {
                        scope.launch {
                          val effectivePolicy = if (isFormFinancial && formPolicy == "auto") "manual_only" else formPolicy
                          runCatching {
                            access.vaultCreate(
                              profile.gatewayId,
                              formOrigin.trim(),
                              formLabel.trim().ifEmpty { null },
                              formUsername.trim(),
                              formPassword,
                              formTotp.trim().ifEmpty { null },
                              effectivePolicy,
                            )
                          }.onSuccess { created ->
                            entries = listOf(created) + entries
                            formOrigin = "https://"
                            formLabel = ""
                            formUsername = ""
                            formPassword = ""
                            formTotp = ""
                            showingCreateForm = false
                            xopcShowToast(context, "已保存「${created.label}」到密码本")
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
            val host = extractTrustedHost(entry.origin).ifBlank { entry.origin }
            val isUpdating = updatingPolicyId == entry.id
            Surface(shape = themedCorners(14), color = MaterialTheme.colorScheme.surfaceContainerLow) {
              Column(
                Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                Row(
                  Modifier.fillMaxWidth(),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                  Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Row(
                      verticalAlignment = Alignment.CenterVertically,
                      horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                      Text(
                        text = entry.label,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                      )
                      if (entry.hasTotp) {
                        Surface(shape = CircleShape, color = MaterialTheme.colorScheme.primaryContainer) {
                          Text(
                            text = "含 2FA",
                            style = MaterialTheme.typography.labelSmall,
                            color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                          )
                        }
                      }
                      if (entry.sensitiveOrigin) {
                        Surface(shape = CircleShape, color = attention.fill) {
                          Text(
                            text = "金融保护",
                            style = MaterialTheme.typography.labelSmall,
                            fontWeight = FontWeight.Medium,
                            color = attention.foreground,
                            modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                          )
                        }
                      }
                    }
                    Text(
                      text = "$host · ${entry.hint}",
                      style = MaterialTheme.typography.bodySmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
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
                Row(
                  modifier = Modifier.fillMaxWidth(),
                  horizontalArrangement = Arrangement.spacedBy(6.dp),
                  verticalAlignment = Alignment.CenterVertically,
                ) {
                  listOf("ask" to "每次询问", "manual_only" to "仅手动", "auto" to "自动填").forEach { (option, label) ->
                    val blocked = entry.sensitiveOrigin && option == "auto"
                    FilterChip(
                      selected = entry.policy == option,
                      enabled = !blocked && !isUpdating,
                      onClick = {
                        if (blocked || entry.policy == option || updatingPolicyId != null) return@FilterChip
                        updatingPolicyId = entry.id
                        errorText = null
                        scope.launch {
                          try {
                            val updated = access.vaultUpdate(profile.gatewayId, entry.id, option)
                            entries = entries.map { if (it.id == updated.id) updated else it }
                            xopcShowToast(context, "已将「${entry.label}」策略设为「${vaultPolicyLabel(option)}」")
                          } catch (err: Exception) {
                            errorText = err.message ?: "更新填充策略失败，请重试。"
                          } finally {
                            updatingPolicyId = null
                          }
                        }
                      },
                      label = { Text(label) },
                      modifier = Modifier.testTag("vault-policy-${entry.id}-$option"),
                    )
                  }
                }
                if (entry.sensitiveOrigin) {
                  Text(
                    text = "金融网站仅支持人工接管时手动填入",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                  )
                }
              }
            }
          }
        }
      } else {
        if (auditEntries.isEmpty() && !loading) {
          item { Text("暂无使用记录", color = MaterialTheme.colorScheme.onSurfaceVariant) }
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
                item.origin?.let { Text(extractTrustedHost(it).ifBlank { it }, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                item.actorLabel?.let { Text(it, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
              }
            }
          }
        }
      }
    }
  }
}

internal fun vaultPolicyLabel(policy: String): String = when (policy) {
  "manual_only" -> "仅手动"
  "auto" -> "自动填"
  else -> "每次询问"
}

internal fun vaultPolicyHint(policy: String): String = when (policy) {
  "manual_only" -> "仅在你亲自接管网页时由你点选填入。"
  "auto" -> "助手可在此网站自动填入此账号，无需每次打扰。"
  else -> "以后助手填入前会先征求你的同意。"
}

internal fun vaultAuditActionLabel(action: String): String = when (action) {
  "fill_password" -> "填入账号密码"
  "fill_totp" -> "填入动态码"
  "takeover_save" -> "保存新账号"
  "create" -> "保存新账号"
  "update" -> "更新填充策略"
  "delete" -> "删除账号"
  "import_csv" -> "批量导入账号"
  else -> action
}
