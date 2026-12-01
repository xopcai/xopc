package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.AndroidSqliteSpaceOfflineRecordsStore
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.SpaceBundleCache
import ai.xopc.mobile.gateway.SpaceMobilePinEntry
import ai.xopc.mobile.gateway.SpacePendingApproval
import ai.xopc.mobile.gateway.SpaceRecordConflictItem
import ai.xopc.mobile.gateway.SpaceSummary
import ai.xopc.mobile.gateway.SpacesAccess
import ai.xopc.mobile.gateway.SpacesLayout
import ai.xopc.mobile.gateway.StoreAppItem
import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun SpaceContainerScreen(
  space: SpaceSummary,
  profile: GatewayProfile,
  spacesAccess: SpacesAccess,
  isPinnedTabRoot: Boolean,
  bottomChromeInset: Dp,
  onOpenSidebar: (() -> Unit)?,
  onBack: (() -> Unit)?,
  onOpenHub: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val context = LocalContext.current
  val density = LocalDensity.current
  val scheme = MaterialTheme.colorScheme
  val isDark = isSystemInDarkTheme()
  val coroutineScope = rememberCoroutineScope()
  val accountScope = remember(profile.gatewayId, profile.deviceId) { "${profile.gatewayId}_${profile.deviceId}" }
  val bundleCache = remember(context) { SpaceBundleCache(File(context.filesDir, "xopc-space-bundles")) }
  val recordsStore = remember(context) { AndroidSqliteSpaceOfflineRecordsStore(context) }

  var entryUrl by remember(space.id, space.activeReleaseId) { mutableStateOf<String?>(null) }
  var loading by remember(space.id, space.activeReleaseId) { mutableStateOf(true) }
  var loadError by remember(space.id, space.activeReleaseId) { mutableStateOf<String?>(null) }
  var isOffline by remember { mutableStateOf(false) }
  var pendingCount by remember { mutableIntStateOf(0) }
  var conflicts by remember { mutableStateOf<List<SpaceRecordConflictItem>>(emptyList()) }
  var showConflicts by remember { mutableStateOf(false) }
  var showRefineBar by remember { mutableStateOf(false) }
  var refineText by remember { mutableStateOf("") }
  var refineBusy by remember { mutableStateOf(false) }
  var refineNotice by remember { mutableStateOf<String?>(null) }
  var pendingApproval by remember { mutableStateOf<Pair<SpacePendingApproval, (Boolean) -> Unit>?>(null) }
  var reloadToken by remember { mutableIntStateOf(0) }

  val tabBarInsetPx = with(density) { (if (isPinnedTabRoot) bottomChromeInset else 0.dp).roundToPx() }
  val bridge = remember(space.id, space.activeReleaseId, accountScope) {
    SpaceNativeBridge(
      context = context,
      scope = coroutineScope,
      space = space,
      profile = profile,
      accountScope = accountScope,
      spacesAccess = spacesAccess,
      recordsStore = recordsStore,
      surface = if (isPinnedTabRoot) "tab" else "fullscreen",
      tabBarInsetPx = tabBarInsetPx,
      isDarkMode = isDark,
      onConnectivityChanged = { offline, pending ->
        isOffline = offline
        pendingCount = pending
      },
      onRequestApproval = { approval, callback ->
        pendingApproval = approval to callback
      },
      onShareText = { text ->
        val intent = Intent(Intent.ACTION_SEND).apply {
          type = "text/plain"
          putExtra(Intent.EXTRA_TEXT, text)
        }
        runCatching { context.startActivity(Intent.createChooser(intent, space.name)) }
      },
    )
  }

  LaunchedEffect(space.id, space.activeReleaseId, accountScope) {
    loading = true
    loadError = null
    val releaseId = space.activeReleaseId ?: "v${space.activeVersion ?: 1}"
    val cached = withContext(Dispatchers.IO) { bundleCache.hasBundle(accountScope, space.extensionId, releaseId) }
    if (cached) {
      entryUrl = buildAndroidSpaceEntryUrl(space.extensionId, releaseId, "ui/index.html")
      loading = false
      coroutineScope.launch(Dispatchers.IO) {
        bridge.flushPendingMutations()
        conflicts = recordsStore.conflicts(accountScope, space.extensionId)
      }
      return@LaunchedEffect
    }
    val activeReleaseId = space.activeReleaseId
    if (activeReleaseId == null) {
      loadError = "请先在应用工坊发布稳定版本后再在手机打开。"
      loading = false
      return@LaunchedEffect
    }
    try {
      val manifest = spacesAccess.fetchBundle(profile, space.id, activeReleaseId)
      withContext(Dispatchers.IO) { bundleCache.store(manifest, accountScope) }
      entryUrl = buildAndroidSpaceEntryUrl(manifest.extensionId, manifest.releaseId, manifest.entrypoint)
      isOffline = false
      coroutineScope.launch(Dispatchers.IO) {
        bridge.flushPendingMutations()
        conflicts = recordsStore.conflicts(accountScope, space.extensionId)
      }
    } catch (error: Throwable) {
      isOffline = true
      loadError = "电脑离线或应用资源不可用：${error.message.orEmpty()}"
    }
    loading = false
  }

  Box(
    modifier = modifier
      .fillMaxSize()
      .background(scheme.background)
      .statusBarsPadding(),
  ) {
    Column(Modifier.fillMaxSize()) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .background(scheme.surface)
          .padding(horizontal = 8.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        if (isPinnedTabRoot && onOpenSidebar != null) {
          XopcHeaderIconButton(onClick = onOpenSidebar) {
            Icon(painterResource(R.drawable.action_menu), "打开导航", Modifier.size(20.dp), tint = scheme.onSurface)
          }
        } else if (onBack != null) {
          XopcHeaderIconButton(onClick = onBack) {
            Icon(painterResource(R.drawable.action_back), "返回", Modifier.size(20.dp), tint = scheme.onSurface)
          }
        }

        Column(Modifier.weight(1f)) {
          Text(
            text = space.name,
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            color = scheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
          when {
            isOffline -> Text(
              text = if (pendingCount > 0) "离线模式 · 待同步 $pendingCount 项" else "离线缓存",
              style = MaterialTheme.typography.labelSmall,
              color = scheme.onSurfaceVariant,
            )
            pendingCount > 0 -> Text(
              text = "正在同步 $pendingCount 项…",
              style = MaterialTheme.typography.labelSmall,
              color = scheme.primary,
            )
          }
        }

        XopcHeaderIconButton(onClick = { showRefineBar = !showRefineBar }, accent = true) {
          Icon(painterResource(R.drawable.action_capabilities), "微调应用", Modifier.size(18.dp), tint = scheme.primary)
        }
        XopcHeaderIconButton(onClick = onOpenHub) {
          Icon(painterResource(R.drawable.action_folder), "管理应用", Modifier.size(18.dp), tint = scheme.onSurfaceVariant)
        }
      }

      if (conflicts.isNotEmpty()) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .background(scheme.primary)
            .clickable { showConflicts = true }
            .padding(horizontal = 14.dp, vertical = 8.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Text(
            text = "有 ${conflicts.size} 条离线修改与电脑端冲突，点击查看",
            style = MaterialTheme.typography.labelMedium,
            color = scheme.onPrimary,
            modifier = Modifier.weight(1f),
          )
        }
      }

      Box(Modifier.weight(1f).fillMaxWidth()) {
        when {
          loading -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            CircularProgressIndicator()
          }
          entryUrl != null -> SpaceWebView(
            entryUrl = entryUrl!!,
            accountScope = accountScope,
            bundleCache = bundleCache,
            bridge = bridge,
            tabBarInsetPx = tabBarInsetPx,
            isDarkMode = isDark,
            reloadToken = reloadToken,
            modifier = Modifier.fillMaxSize(),
          )
          else -> Column(
            modifier = Modifier.fillMaxSize().padding(24.dp),
            verticalArrangement = Arrangement.Center,
            horizontalAlignment = Alignment.CenterHorizontally,
          ) {
            Text(
              text = loadError ?: "应用暂不可用",
              style = MaterialTheme.typography.bodyMedium,
              color = scheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(12.dp))
            Button(onClick = { reloadToken += 1 }) { Text("重试") }
          }
        }
      }
    }

    if (showRefineBar) {
      Surface(
        shape = RoundedCornerShape(20.dp),
        color = scheme.surface,
        modifier = Modifier
          .align(Alignment.BottomCenter)
          .fillMaxWidth()
          .padding(horizontal = 12.dp)
          .padding(bottom = if (isPinnedTabRoot) bottomChromeInset + 10.dp else 12.dp),
      ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Row(verticalAlignment = Alignment.CenterVertically) {
            Text("让 Ada 修改这个应用", style = MaterialTheme.typography.labelMedium, color = scheme.primary, modifier = Modifier.weight(1f))
            TextButton(onClick = { showRefineBar = false }) { Text("收起") }
          }
          LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(listOf("加一个筛选", "优化手机排版", "加每日提醒")) { chip ->
              Surface(
                shape = CircleShape,
                color = scheme.surfaceContainer,
                modifier = Modifier.clickable {
                  refineText = if (refineText.isBlank()) chip else "$refineText $chip"
                },
              ) {
                Text(chip, style = MaterialTheme.typography.labelSmall, modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp))
              }
            }
          }
          Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(
              value = refineText,
              onValueChange = { refineText = it },
              placeholder = { Text("描述想修改的布局或提醒…") },
              modifier = Modifier.weight(1f),
              maxLines = 3,
            )
            Button(
              enabled = !refineBusy && refineText.isNotBlank(),
              onClick = {
                val instruction = refineText.trim()
                coroutineScope.launch {
                  refineBusy = true
                  refineNotice = null
                  try {
                    spacesAccess.submitMobileRefine(profile, space.id, instruction)
                    refineText = ""
                    refineNotice = "已发送给 Ada 在后台改版，构建通过后可刷新预览。"
                  } catch (error: Throwable) {
                    refineNotice = "提交失败：${error.message.orEmpty()}"
                  }
                  refineBusy = false
                }
              },
            ) {
              Text(if (refineBusy) "…" else "发送")
            }
          }
          refineNotice?.let {
            Text(it, style = MaterialTheme.typography.labelSmall, color = scheme.onSurfaceVariant)
          }
        }
      }
    }
  }

  pendingApproval?.let { (approval, callback) ->
    AlertDialog(
      onDismissRequest = {
        pendingApproval = null
        callback(false)
      },
      title = { Text(approval.title) },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Text(approval.summary)
          approval.details.forEach { detail ->
            Text("• $detail", style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
          }
        }
      },
      confirmButton = {
        Button(onClick = {
          pendingApproval = null
          callback(true)
        }) { Text("确认授权") }
      },
      dismissButton = {
        OutlinedButton(onClick = {
          pendingApproval = null
          callback(false)
        }) { Text("拒绝") }
      },
    )
  }

  if (showConflicts && conflicts.isNotEmpty()) {
    val first = conflicts.first()
    AlertDialog(
      onDismissRequest = { showConflicts = false },
      title = { Text("离线同步冲突") },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Text("${first.collection} · ${first.recordId}（电脑端 v${first.serverRecord.version}）")
          Text("电脑端：${first.serverRecord.dataJson}", style = MaterialTheme.typography.bodySmall)
          first.clientDataJson?.let {
            Text("手机离线：$it", style = MaterialTheme.typography.bodySmall, color = scheme.primary)
          }
        }
      },
      confirmButton = {
        Button(onClick = {
          coroutineScope.launch(Dispatchers.IO) {
            recordsStore.resolveConflictKeepClient(accountScope, space.extensionId, first)
            bridge.flushPendingMutations()
            conflicts = recordsStore.conflicts(accountScope, space.extensionId)
            showConflicts = conflicts.isNotEmpty()
          }
        }) { Text("采用手机修改") }
      },
      dismissButton = {
        OutlinedButton(onClick = {
          coroutineScope.launch(Dispatchers.IO) {
            recordsStore.resolveConflictKeepServer(accountScope, space.extensionId, first.clientMutationId)
            conflicts = recordsStore.conflicts(accountScope, space.extensionId)
            showConflicts = conflicts.isNotEmpty()
          }
        }) { Text("保留电脑端") }
      },
    )
  }
}

@Composable
internal fun SpacesHubScreen(
  profile: GatewayProfile,
  spacesAccess: SpacesAccess,
  spaces: List<SpaceSummary>,
  layout: SpacesLayout,
  onBack: () -> Unit,
  onRefresh: suspend () -> Unit,
  onOpenSpace: (SpaceSummary) -> Unit,
  onLayoutUpdated: (SpacesLayout) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val scope = rememberCoroutineScope()
  var showCreate by remember { mutableStateOf(false) }
  var newName by remember { mutableStateOf("") }
  var newIdea by remember { mutableStateOf("") }
  var busy by remember { mutableStateOf(false) }
  var errorText by remember { mutableStateOf<String?>(null) }
  var storeApps by remember { mutableStateOf<List<StoreAppItem>>(emptyList()) }
  var installingPackage by remember { mutableStateOf<String?>(null) }

  LaunchedEffect(profile.gatewayId, spaces.size) {
    runCatching { spacesAccess.listStoreApps(profile) }
      .onSuccess { storeApps = it }
  }

  val templates = listOf(
    "晨间简报" to "做一个晨间简报小应用，聚合今日天气、核心待办、重要日程和一句灵感，支持一键标记完成。",
    "饮水与运动打卡" to "做一个简洁的每日饮水与运动打卡小应用，记录每次喝水毫升数与运动分钟数，展示今日进度和 7 天趋势。",
    "阅读清单与摘录" to "做一个个人阅读清单与书摘收集小应用，按“在读 / 想读 / 已读”分类，支持记录进度和金句摘录。",
    "订阅与账单管家" to "做一个个人订阅与月度账单追踪小应用，记录续费日期、金额和分类，高亮即将续费项并汇总月度支出。",
    "微习惯连续打卡" to "做一个微习惯连续打卡小应用，展示今日习惯卡片、一键完成、连胜天数和最近 30 天热力格子。",
    "旅行行程与预算" to "做一个旅行行程与预算追踪小应用，按日期分组展示行程项、预订状态和总预算支出。",
  )

  Column(
    modifier = Modifier
      .fillMaxSize()
      .background(scheme.background)
      .statusBarsPadding(),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 8.dp, vertical = 6.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      XopcHeaderIconButton(onClick = onBack) {
        Icon(painterResource(R.drawable.action_back), "返回", Modifier.size(20.dp), tint = scheme.onSurface)
      }
      Text("我的应用", style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f).padding(start = 8.dp))
      Button(onClick = { newName = ""; newIdea = ""; showCreate = true }) { Text("新建") }
    }

    errorText?.let {
      Text(it, color = scheme.error, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp))
    }

    LazyColumn(
      modifier = Modifier.weight(1f),
      contentPadding = PaddingValues(16.dp),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      if (spaces.isEmpty()) {
        item {
          Surface(shape = RoundedCornerShape(16.dp), color = scheme.surface) {
            Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
              Text("还没有自定义应用", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
              Text("用一句话告诉 Ada，生成一个可在手机离线使用的个人看板或追踪器。", style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
            }
          }
        }
      } else {
        items(spaces, key = { it.id }) { space ->
          val pinEntry = layout.mobilePins.firstOrNull { it.extensionId == space.extensionId }
          Surface(
            shape = RoundedCornerShape(16.dp),
            color = scheme.surface,
            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).clickable { onOpenSpace(space) },
          ) {
            Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
              Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(space.name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                Text(space.description ?: space.idea, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
              }
              OutlinedButton(
                enabled = !busy,
                onClick = {
                  scope.launch {
                    busy = true
                    errorText = null
                    try {
                      val nextPins = if (pinEntry != null) {
                        layout.mobilePins.filterNot { it.extensionId == space.extensionId }
                      } else {
                        val cleaned = layout.mobilePins.filterNot { it.extensionId == space.extensionId }
                        val slot = if (cleaned.any { it.slot == 0 }) 1 else 0
                        cleaned.filterNot { it.slot == slot } + SpaceMobilePinEntry(slot = slot, extensionId = space.extensionId, mode = "fixed")
                      }
                      val updated = spacesAccess.patchLayout(profile, mobilePins = nextPins)
                      onLayoutUpdated(updated)
                    } catch (e: Throwable) {
                      errorText = e.message
                    }
                    busy = false
                  }
                },
              ) {
                Text(if (pinEntry != null) "取消底栏 #${pinEntry.slot + 1}" else "固定底栏")
              }
            }
          }
        }
      }

      if (storeApps.isNotEmpty()) {
        item {
          Text("应用商店 · 一键安装即用", style = MaterialTheme.typography.labelMedium, color = scheme.onSurfaceVariant, modifier = Modifier.padding(top = 8.dp))
        }
        items(storeApps, key = { "store:${it.name}" }) { item ->
          Surface(
            shape = RoundedCornerShape(14.dp),
            color = scheme.surface,
            modifier = Modifier.fillMaxWidth(),
          ) {
            Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
              Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                Text(
                  if (item.verified) "${item.displayName} · 官方" else item.displayName,
                  style = MaterialTheme.typography.titleSmall,
                  fontWeight = FontWeight.Medium,
                )
                Text(item.description, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text("v${item.latestVersion} · 仅本地离线", style = MaterialTheme.typography.labelSmall, color = scheme.onSurfaceVariant)
              }
              val installedId = item.installedAppId
              when {
                installedId != null && item.updateAvailable -> {
                  Button(
                    enabled = installingPackage == null,
                    onClick = {
                      scope.launch {
                        installingPackage = item.name
                        errorText = null
                        try {
                          spacesAccess.upgradeStoreApp(profile, installedId)
                          onRefresh()
                          storeApps = spacesAccess.listStoreApps(profile)
                        } catch (e: Throwable) {
                          errorText = e.message
                        }
                        installingPackage = null
                      }
                    },
                  ) { Text(if (installingPackage == item.name) "升级中…" else "升级") }
                }
                installedId != null -> {
                  OutlinedButton(onClick = {
                    spaces.firstOrNull { it.id == installedId }?.let(onOpenSpace)
                  }) { Text("打开") }
                }
                else -> {
                  Button(
                    enabled = installingPackage == null,
                    onClick = {
                      scope.launch {
                        installingPackage = item.name
                        errorText = null
                        try {
                          val installed = spacesAccess.installStoreApp(profile, item.name)
                          onRefresh()
                          storeApps = spacesAccess.listStoreApps(profile)
                          onOpenSpace(installed)
                        } catch (e: Throwable) {
                          errorText = e.message
                        }
                        installingPackage = null
                      }
                    },
                  ) { Text(if (installingPackage == item.name) "安装中…" else "安装") }
                }
              }
            }
          }
        }
      } else {
        item {
          Text("快速起手模板", style = MaterialTheme.typography.labelMedium, color = scheme.onSurfaceVariant, modifier = Modifier.padding(top = 8.dp))
        }
        items(templates) { (title, idea) ->
          Surface(
            shape = RoundedCornerShape(14.dp),
            color = scheme.surface,
            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).clickable {
              newName = title
              newIdea = idea
              showCreate = true
            },
          ) {
            Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
              Text(title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Medium)
              Text(idea, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 2)
            }
          }
        }
      }
    }
  }

  if (showCreate) {
    AlertDialog(
      onDismissRequest = { showCreate = false },
      title = { Text("新建应用") },
      text = {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
          OutlinedTextField(value = newName, onValueChange = { newName = it }, label = { Text("应用名称（可选，留空自动命名）") }, singleLine = true)
          OutlinedTextField(value = newIdea, onValueChange = { newIdea = it }, label = { Text("告诉 Ada 你想要什么") }, minLines = 3)
        }
      },
      confirmButton = {
        Button(
          enabled = !busy && newIdea.isNotBlank(),
          onClick = {
            scope.launch {
              busy = true
              errorText = null
              try {
                val created = spacesAccess.createSpace(profile, newName.trim().ifBlank { null }, newIdea.trim())
                showCreate = false
                onRefresh()
                onOpenSpace(created)
              } catch (e: Throwable) {
                errorText = e.message
              }
              busy = false
            }
          },
        ) { Text(if (busy) "创建中…" else "创建") }
      },
      dismissButton = { TextButton(onClick = { showCreate = false }) { Text("取消") } },
    )
  }
}
