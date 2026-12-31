package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.BrowserPreviewAccess
import ai.xopc.mobile.gateway.BrowserVaultAuditEntry
import ai.xopc.mobile.gateway.BrowserVaultGenericCredential
import ai.xopc.mobile.gateway.BrowserVaultKeyProtection
import ai.xopc.mobile.gateway.BrowserVaultLogin
import ai.xopc.mobile.gateway.BrowserVaultPersonalInfo
import ai.xopc.mobile.gateway.GatewayHttpException
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.isSensitiveFinancialOrigin
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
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
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

private val PERSONAL_DETAIL_KINDS = listOf(
  "name" to "姓名",
  "phone" to "手机号",
  "email" to "邮箱",
  "address" to "地址",
  "id_number" to "证件号",
  "birth_date" to "出生日期",
  "custom" to "自定义",
)

private val SELF_OWNER_ALIASES = setOf("我", "本人", "self", "me")

private fun normalizePersonalInfoOwnerGroup(owner: String?): String {
  val trimmed = owner?.trim().orEmpty()
  return if (trimmed.isEmpty() || trimmed.lowercase() in SELF_OWNER_ALIASES) "本人" else trimmed
}

private fun isVaultItemChangedConflict(err: Throwable): Boolean {
  val httpErr = err as? GatewayHttpException ?: return false
  return httpErr.code == "VAULT_ITEM_CHANGED" ||
    (httpErr.status == 409 && (httpErr.code == null || httpErr.body?.contains("VAULT_ITEM_CHANGED") == true))
}

@OptIn(ExperimentalLayoutApi::class)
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
  var credentials by remember { mutableStateOf<List<BrowserVaultGenericCredential>>(emptyList()) }
  var personalInfo by remember { mutableStateOf<List<BrowserVaultPersonalInfo>>(emptyList()) }
  var auditEntries by remember { mutableStateOf<List<BrowserVaultAuditEntry>>(emptyList()) }
  var keyProtection by remember { mutableStateOf<BrowserVaultKeyProtection?>(null) }
  var canManage by remember { mutableStateOf(false) }
  var permissionDenied by remember { mutableStateOf(false) }
  var loading by remember { mutableStateOf(false) }
  var saving by remember { mutableStateOf(false) }
  var updatingPolicyId by remember { mutableStateOf<String?>(null) }
  var errorText by remember { mutableStateOf<String?>(null) }
  var searchQuery by remember { mutableStateOf("") }

  // Site login create form state.
  var showingCreateForm by remember { mutableStateOf(false) }
  var formOrigin by remember { mutableStateOf("https://") }
  var formLabel by remember { mutableStateOf("") }
  var formUsername by remember { mutableStateOf("") }
  var formPassword by remember { mutableStateOf("") }
  var formTotp by remember { mutableStateOf("") }
  var formPolicy by remember { mutableStateOf("ask") }

  // Generic credential create/edit form state.
  var showingCredForm by remember { mutableStateOf(false) }
  var editingCred by remember { mutableStateOf<BrowserVaultGenericCredential?>(null) }
  var credTitle by remember { mutableStateOf("") }
  var credOwner by remember { mutableStateOf("我") }
  var credAccount by remember { mutableStateOf("") }
  var credPassword by remember { mutableStateOf("") }
  var credTotp by remember { mutableStateOf("") }
  var credWebsite by remember { mutableStateOf("") }
  var credNotes by remember { mutableStateOf("") }

  // Personal info create/edit form state.
  var showingPiForm by remember { mutableStateOf(false) }
  var editingPi by remember { mutableStateOf<BrowserVaultPersonalInfo?>(null) }
  var piDetailKind by remember { mutableStateOf("name") }
  var piOwner by remember { mutableStateOf("") }
  var piFieldLabel by remember { mutableStateOf("") }
  var piValue by remember { mutableStateOf("") }

  fun clearCredForm() {
    showingCredForm = false
    editingCred = null
    credTitle = ""
    credOwner = "我"
    credAccount = ""
    credPassword = ""
    credTotp = ""
    credWebsite = ""
    credNotes = ""
  }

  fun clearPiForm() {
    showingPiForm = false
    editingPi = null
    piDetailKind = "name"
    piOwner = ""
    piFieldLabel = ""
    piValue = ""
  }

  // Apply FLAG_SECURE while the vault settings screen is visible.
  SecureWindowEffect(active = true)

  DisposableEffect(Unit) {
    onDispose {
      formPassword = ""
      formTotp = ""
      credPassword = ""
      credTotp = ""
      piValue = ""
    }
  }

  suspend fun loadData() {
    loading = true
    errorText = null
    permissionDenied = false
    try {
      val items = access.vaultListItems(profile.gatewayId)
      entries = items.logins
      credentials = items.credentials
      personalInfo = items.personalInfo
      canManage = items.canManage
      keyProtection = items.keyProtection
      if (items.canManage) {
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
      when (val result = authenticateBrowserVaultBiometric(context, "解锁密码本", "验证身份以管理已保存账号、个人资料与使用记录")) {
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
            "所有账号、密码与个人资料均本地加密保存，助手永远无法看到明文密码或动态码密钥。",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          unlockError?.let { Text(it, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall) }
          Button(onClick = { unlock() }) { Text("验证身份") }
        }
      }
      return@XopcFloatingHeaderScaffold
    }

    val filteredLogins = remember(entries, searchQuery) {
      val q = searchQuery.trim().lowercase()
      if (q.isEmpty()) entries else entries.filter {
        it.label.lowercase().contains(q) || it.origin.lowercase().contains(q) || it.hint.lowercase().contains(q)
      }
    }
    val filteredCredentials = remember(credentials, searchQuery) {
      val q = searchQuery.trim().lowercase()
      if (q.isEmpty()) credentials else credentials.filter {
        it.title.lowercase().contains(q) ||
          it.owner.lowercase().contains(q) ||
          it.accountHint.orEmpty().lowercase().contains(q) ||
          it.website.orEmpty().lowercase().contains(q)
      }
    }
    val groupedPersonalInfo = remember(personalInfo) {
      personalInfo.groupBy { normalizePersonalInfoOwnerGroup(it.owner) }
        .entries
        .sortedBy { if (it.key == "本人") "" else it.key }
    }
    val isFormFinancial = remember(formOrigin) { isSensitiveFinancialOrigin(formOrigin) }
    LaunchedEffect(isFormFinancial) {
      if (isFormFinancial && formPolicy == "auto") {
        formPolicy = "manual_only"
      }
    }

    val passwordBoxCount = entries.size + credentials.size

    LazyColumn(
      modifier = Modifier.fillMaxSize().padding(horizontal = 16.dp),
      contentPadding = PaddingValues(top = headerTopPadding + 8.dp, bottom = 24.dp),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      item {
        FlowRow(
          horizontalArrangement = Arrangement.spacedBy(8.dp),
          verticalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          FilterChip(
            selected = selectedTab == 0,
            onClick = { selectedTab = 0 },
            label = { Text("密码箱 ($passwordBoxCount)") },
            modifier = Modifier.testTag("vault-tab-passwords"),
          )
          FilterChip(
            selected = selectedTab == 1,
            onClick = { selectedTab = 1 },
            label = { Text("个人资料 (${personalInfo.size})") },
            modifier = Modifier.testTag("vault-tab-personal-info"),
          )
          FilterChip(
            selected = selectedTab == 2,
            onClick = { selectedTab = 2 },
            label = { Text("使用记录 (${auditEntries.size})") },
            modifier = Modifier.testTag("vault-tab-audit"),
          )
        }
      }
      item {
        Text(
          text = "按网站控制助手能否填入，所有账号与个人资料均本地加密保存。",
          style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
      keyProtection?.detail?.takeIf { it.isNotBlank() && !it.contains("AES", ignoreCase = true) }?.let { detail ->
        item {
          Text(detail, style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
      }
      if (loading && entries.isEmpty() && credentials.isEmpty() && personalInfo.isEmpty() && auditEntries.isEmpty()) {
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

      when (selectedTab) {
        0 -> {
          if (canManage) {
            item {
              OutlinedTextField(
                value = searchQuery,
                onValueChange = { searchQuery = it },
                placeholder = { Text("搜索网站、账号或标题") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
              )
            }

            // Section 1: 站点登录
            item {
              Row(
                Modifier.fillMaxWidth().padding(top = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
              ) {
                Text(
                  text = "站点登录 (${filteredLogins.size})",
                  style = MaterialTheme.typography.titleSmall,
                  fontWeight = FontWeight.SemiBold,
                )
                if (!showingCreateForm) {
                  TextButton(onClick = { showingCreateForm = true }) { Text("+ 添加站点登录") }
                }
              }
            }

            if (showingCreateForm) {
              item {
                Surface(shape = themedCorners(14), color = MaterialTheme.colorScheme.surfaceContainerLow) {
                  Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text("保存新站点登录", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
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
                          if (saving) return@Button
                          saving = true
                          errorText = null
                          scope.launch {
                            try {
                              val effectivePolicy = if (isFormFinancial && formPolicy == "auto") "manual_only" else formPolicy
                              val created = access.vaultCreate(
                                profile.gatewayId,
                                formOrigin.trim(),
                                formLabel.trim().ifEmpty { null },
                                formUsername.trim(),
                                formPassword,
                                formTotp.trim().ifEmpty { null },
                                effectivePolicy,
                              )
                              entries = listOf(created) + entries
                              formOrigin = "https://"
                              formLabel = ""
                              formUsername = ""
                              formPassword = ""
                              formTotp = ""
                              showingCreateForm = false
                              xopcShowToast(context, "已保存「${created.label}」到密码本")
                            } catch (cancelled: CancellationException) {
                              throw cancelled
                            } catch (err: Exception) {
                              if (isVaultItemChangedConflict(err)) {
                                loadData()
                                if (errorText == null) errorText = "密码本内容已更新，已自动刷新，请重试。"
                              } else {
                                errorText = err.message ?: "保存失败"
                              }
                            } finally {
                              saving = false
                            }
                          }
                        },
                        enabled = !saving && formUsername.isNotBlank() && formPassword.isNotEmpty(),
                      ) { Text("保存") }
                      TextButton(
                        onClick = { showingCreateForm = false; formPassword = ""; formTotp = "" },
                        enabled = !saving,
                      ) { Text("取消") }
                    }
                  }
                }
              }
            }

            if (filteredLogins.isEmpty() && !loading) {
              item {
                Text(
                  text = if (searchQuery.isBlank()) "暂无站点登录" else "未找到匹配的站点登录",
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
              }
            } else {
              items(filteredLogins, key = { "login-${it.id}" }) { entry ->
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
                            runCatching { access.vaultDeleteItem(profile.gatewayId, "login", entry.id) }
                              .onSuccess { entries = entries.filterNot { it.id == entry.id } }
                              .onFailure { err -> errorText = err.message ?: "删除失败" }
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

            // Section 2: 通用账密（未绑定）
            item {
              Row(
                Modifier.fillMaxWidth().padding(top = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
              ) {
                Text(
                  text = "通用账密（未绑定）(${filteredCredentials.size})",
                  style = MaterialTheme.typography.titleSmall,
                  fontWeight = FontWeight.SemiBold,
                )
                if (!showingCredForm) {
                  TextButton(
                    onClick = {
                      clearCredForm()
                      showingCredForm = true
                    },
                  ) { Text("+ 添加通用账密") }
                }
              }
            }

            if (showingCredForm) {
              item {
                val isEditing = editingCred != null
                Surface(shape = themedCorners(14), color = MaterialTheme.colorScheme.surfaceContainerLow) {
                  Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                      text = if (isEditing) "编辑通用账密" else "新增通用账密",
                      style = MaterialTheme.typography.titleSmall,
                      fontWeight = FontWeight.SemiBold,
                    )
                    OutlinedTextField(credTitle, { credTitle = it }, label = { Text("标题（如：公司邮箱、12306）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(credOwner, { credOwner = it }, label = { Text("归属人（默认我）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(credAccount, { credAccount = it }, label = { Text(if (isEditing) "账号（留空保持不变）" else "账号 / 用户名（选填）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(credPassword, { credPassword = it }, label = { Text(if (isEditing) "新密码（留空保持不变）" else "密码（选填）") }, visualTransformation = PasswordVisualTransformation(), singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(credTotp, { credTotp = it }, label = { Text(if (isEditing) "新 2FA 密钥（留空保持不变）" else "2FA 密钥（选填）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(credWebsite, { credWebsite = it }, label = { Text("参考网址（选填）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(credNotes, { credNotes = it }, label = { Text("备注（选填）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                      Button(
                        onClick = {
                          if (saving) return@Button
                          val currentEdit = editingCred
                          saving = true
                          errorText = null
                          scope.launch {
                            try {
                              if (currentEdit == null) {
                                val created = access.vaultCreateGenericCredential(
                                  gatewayId = profile.gatewayId,
                                  title = credTitle.trim(),
                                  owner = credOwner.trim().ifEmpty { null },
                                  account = credAccount.ifEmpty { null },
                                  password = credPassword.ifEmpty { null },
                                  totpSecret = credTotp.trim().ifEmpty { null },
                                  website = credWebsite.trim().ifEmpty { null },
                                  notes = credNotes.trim().ifEmpty { null },
                                )
                                credentials = listOf(created) + credentials
                                clearCredForm()
                                xopcShowToast(context, "已保存「${created.title}」")
                              } else {
                                val updated = access.vaultUpdateGenericCredential(
                                  gatewayId = profile.gatewayId,
                                  id = currentEdit.id,
                                  revision = currentEdit.revision,
                                  title = credTitle.trim(),
                                  owner = credOwner.trim().ifEmpty { null },
                                  account = credAccount.takeIf(String::isNotEmpty),
                                  password = credPassword.takeIf(String::isNotEmpty),
                                  totpSecret = credTotp.trim().takeIf(String::isNotEmpty),
                                  website = credWebsite.trim(),
                                  notes = credNotes.trim(),
                                )
                                credentials = credentials.map { if (it.id == updated.id) updated else it }
                                clearCredForm()
                                xopcShowToast(context, "已更新「${updated.title}」")
                              }
                            } catch (cancelled: CancellationException) {
                              throw cancelled
                            } catch (err: Exception) {
                              if (isVaultItemChangedConflict(err)) {
                                loadData()
                                if (currentEdit != null) {
                                  editingCred = credentials.firstOrNull { it.id == currentEdit.id }
                                  if (editingCred == null) clearCredForm()
                                }
                                if (errorText == null) errorText = "该条目已在其他设备更新，已自动刷新最新内容，请重试。"
                              } else {
                                errorText = err.message ?: if (currentEdit == null) "保存通用账密失败" else "更新通用账密失败"
                              }
                            } finally {
                              saving = false
                            }
                          }
                        },
                        enabled = !saving && credTitle.isNotBlank(),
                      ) { Text("保存") }
                      TextButton(onClick = { clearCredForm() }, enabled = !saving) { Text("取消") }
                    }
                  }
                }
              }
            }

            if (filteredCredentials.isEmpty() && !loading) {
              item {
                Text(
                  text = if (searchQuery.isBlank()) "暂无通用账密，使用时确认即可绑定到具体网站。" else "未找到匹配的通用账密",
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
              }
            } else {
              items(filteredCredentials, key = { "cred-${it.id}" }) { cred ->
                val metaParts = listOfNotNull(
                  cred.owner.takeIf(String::isNotBlank),
                  cred.accountHint?.takeIf(String::isNotBlank),
                  cred.website?.takeIf(String::isNotBlank),
                )
                Surface(shape = themedCorners(14), color = MaterialTheme.colorScheme.surfaceContainerLow) {
                  Column(
                    Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                  ) {
                    Row(
                      Modifier.fillMaxWidth(),
                      verticalAlignment = Alignment.CenterVertically,
                      horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Row(
                          verticalAlignment = Alignment.CenterVertically,
                          horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                          Text(
                            text = cred.title,
                            style = MaterialTheme.typography.titleSmall,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f, fill = false),
                          )
                          if (cred.hasTotp) {
                            Surface(shape = CircleShape, color = MaterialTheme.colorScheme.primaryContainer) {
                              Text(
                                text = "含 2FA",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.primary,
                                modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                              )
                            }
                          }
                          cred.boundOrigin?.takeIf(String::isNotBlank)?.let { origin ->
                            Surface(shape = CircleShape, color = MaterialTheme.colorScheme.secondaryContainer) {
                              Text(
                                text = "已绑定 ${extractTrustedHost(origin).ifBlank { origin }}",
                                style = MaterialTheme.typography.labelSmall,
                                color = MaterialTheme.colorScheme.onSecondaryContainer,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
                              )
                            }
                          }
                        }
                        if (metaParts.isNotEmpty()) {
                          Text(
                            text = metaParts.joinToString(" · "),
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                          )
                        }
                      }
                      TextButton(
                        onClick = {
                          editingCred = cred
                          credTitle = cred.title
                          credOwner = cred.owner
                          credAccount = ""
                          credPassword = ""
                          credTotp = ""
                          credWebsite = cred.website.orEmpty()
                          credNotes = cred.notes.orEmpty()
                          showingCredForm = true
                        },
                      ) { Text("编辑") }
                      TextButton(
                        onClick = {
                          scope.launch {
                            runCatching { access.vaultDeleteItem(profile.gatewayId, "credential", cred.id, cred.revision) }
                              .onSuccess { credentials = credentials.filterNot { it.id == cred.id } }
                              .onFailure { err -> errorText = err.message ?: "删除失败" }
                          }
                        },
                      ) {
                        Text("删除", color = MaterialTheme.colorScheme.error)
                      }
                    }
                  }
                }
              }
            }
          }
        }

        1 -> {
          if (canManage) {
            item {
              if (!showingPiForm) {
                OutlinedButton(
                  onClick = {
                    clearPiForm()
                    showingPiForm = true
                  },
                  modifier = Modifier.fillMaxWidth().testTag("vault-add-personal-info"),
                ) {
                  Text("+ 新增个人资料")
                }
              } else {
                val isEditing = editingPi != null
                Surface(shape = themedCorners(14), color = MaterialTheme.colorScheme.surfaceContainerLow) {
                  Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                      text = if (isEditing) "编辑个人资料" else "新增个人资料",
                      style = MaterialTheme.typography.titleSmall,
                      fontWeight = FontWeight.SemiBold,
                    )
                    if (!isEditing) {
                      FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                      ) {
                        PERSONAL_DETAIL_KINDS.forEach { (kindKey, kindLabel) ->
                          FilterChip(
                            selected = piDetailKind == kindKey,
                            onClick = { piDetailKind = kindKey },
                            label = { Text(kindLabel) },
                          )
                        }
                      }
                    } else {
                      Text(
                        text = "类型：${vaultPersonalDetailKindLabel(piDetailKind)}",
                        style = MaterialTheme.typography.labelMedium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                      )
                    }
                    OutlinedTextField(piOwner, { piOwner = it }, label = { Text("归属人（选填，留空为本人）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(piFieldLabel, { piFieldLabel = it }, label = { Text("标签（选填，如：收货地址、公司电话）") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                    OutlinedTextField(
                      value = piValue,
                      onValueChange = { piValue = it },
                      label = { Text(if (isEditing) "新内容（留空保持不变）" else "内容") },
                      singleLine = piDetailKind != "address",
                      modifier = Modifier.fillMaxWidth(),
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                      Button(
                        onClick = {
                          if (saving) return@Button
                          val currentEdit = editingPi
                          saving = true
                          errorText = null
                          scope.launch {
                            try {
                              if (currentEdit == null) {
                                val created = access.vaultCreatePersonalInfo(
                                  gatewayId = profile.gatewayId,
                                  detailKind = piDetailKind,
                                  value = piValue.trim(),
                                  owner = piOwner.trim().ifEmpty { null },
                                  fieldLabel = piFieldLabel.trim().ifEmpty { null },
                                )
                                personalInfo = listOf(created) + personalInfo
                                clearPiForm()
                                xopcShowToast(context, "已保存个人资料")
                              } else {
                                val updated = access.vaultUpdatePersonalInfo(
                                  gatewayId = profile.gatewayId,
                                  id = currentEdit.id,
                                  revision = currentEdit.revision,
                                  value = piValue.trim().ifEmpty { null },
                                  owner = piOwner.trim(),
                                  fieldLabel = piFieldLabel.trim(),
                                )
                                personalInfo = personalInfo.map { if (it.id == updated.id) updated else it }
                                clearPiForm()
                                xopcShowToast(context, "已更新个人资料")
                              }
                            } catch (cancelled: CancellationException) {
                              throw cancelled
                            } catch (err: Exception) {
                              if (isVaultItemChangedConflict(err)) {
                                loadData()
                                if (currentEdit != null) {
                                  editingPi = personalInfo.firstOrNull { it.id == currentEdit.id }
                                  if (editingPi == null) clearPiForm()
                                }
                                if (errorText == null) errorText = "该条目已在其他设备更新，已自动刷新最新内容，请重试。"
                              } else {
                                errorText = err.message ?: if (currentEdit == null) "保存个人资料失败" else "更新个人资料失败"
                              }
                            } finally {
                              saving = false
                            }
                          }
                        },
                        enabled = !saving && (if (isEditing) {
                          piValue.isNotBlank() ||
                            piOwner.trim() != editingPi?.owner.orEmpty() ||
                            piFieldLabel.trim() != editingPi?.fieldLabel.orEmpty()
                        } else {
                          piValue.isNotBlank()
                        }),
                      ) { Text("保存") }
                      TextButton(onClick = { clearPiForm() }, enabled = !saving) { Text("取消") }
                    }
                  }
                }
              }
            }

            if (groupedPersonalInfo.isEmpty() && !loading) {
              item {
                Text(
                  text = "暂无个人资料，填写网页表单时可勾选加密保存或在此手动添加。",
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
              }
            } else {
              groupedPersonalInfo.forEach { (ownerGroup, groupItems) ->
                item(key = "pi-group-$ownerGroup") {
                  Text(
                    text = "$ownerGroup (${groupItems.size})",
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.padding(top = 6.dp),
                  )
                }
                items(groupItems, key = { "pi-${it.id}" }) { item ->
                  val kindLabel = vaultPersonalDetailKindLabel(item.detailKind)
                  val titleText = item.fieldLabel?.takeIf(String::isNotBlank)?.let { "$kindLabel · $it" } ?: kindLabel
                  Surface(shape = themedCorners(14), color = MaterialTheme.colorScheme.surfaceContainerLow) {
                    Row(
                      Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
                      verticalAlignment = Alignment.CenterVertically,
                      horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                        Text(
                          text = titleText,
                          style = MaterialTheme.typography.labelLarge,
                          fontWeight = FontWeight.SemiBold,
                          maxLines = 1,
                          overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                          text = item.valueHint,
                          style = MaterialTheme.typography.bodySmall,
                          color = MaterialTheme.colorScheme.onSurfaceVariant,
                          maxLines = 2,
                          overflow = TextOverflow.Ellipsis,
                        )
                      }
                      TextButton(
                        onClick = {
                          editingPi = item
                          piDetailKind = item.detailKind
                          piOwner = item.owner.orEmpty()
                          piFieldLabel = item.fieldLabel.orEmpty()
                          piValue = ""
                          showingPiForm = true
                        },
                      ) { Text("编辑") }
                      TextButton(
                        onClick = {
                          scope.launch {
                            runCatching { access.vaultDeleteItem(profile.gatewayId, "personal_info", item.id, item.revision) }
                              .onSuccess { personalInfo = personalInfo.filterNot { it.id == item.id } }
                              .onFailure { err -> errorText = err.message ?: "删除失败" }
                          }
                        },
                      ) {
                        Text("删除", color = MaterialTheme.colorScheme.error)
                      }
                    }
                  }
                }
              }
            }
          }
        }

        else -> {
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

internal fun vaultPersonalDetailKindLabel(kind: String): String = when (kind) {
  "name" -> "姓名"
  "phone" -> "手机号"
  "email" -> "邮箱"
  "address" -> "地址"
  "id_number" -> "证件号"
  "birth_date" -> "出生日期"
  else -> "自定义"
}

internal fun vaultAuditActionLabel(action: String): String = when (action) {
  "fill_password" -> "填入账号密码"
  "fill_totp" -> "填入动态码"
  "auto_fill_password" -> "自动填入密码"
  "auto_fill_totp" -> "自动填入动态码"
  "bind_credential" -> "绑定并填入账密"
  "fill_personal_info" -> "填入个人资料"
  "create_personal_info" -> "新增个人资料"
  "update_personal_info" -> "更新个人资料"
  "delete_personal_info" -> "删除个人资料"
  "takeover_save" -> "接管时保存账号"
  "create" -> "保存新条目"
  "update" -> "更新条目"
  "delete" -> "删除条目"
  "import_csv" -> "批量导入账号"
  "denied" -> "已拒绝访问"
  else -> action
}
