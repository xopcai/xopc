package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.AndroidSqliteSpaceOfflineRecordsStore
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.SpaceBundleCache
import ai.xopc.mobile.gateway.SpaceMobilePinEntry
import ai.xopc.mobile.gateway.SpacePendingApproval
import ai.xopc.mobile.gateway.SpacePickedImage
import ai.xopc.mobile.gateway.SpaceRecordConflictItem
import ai.xopc.mobile.gateway.SpaceSummary
import ai.xopc.mobile.gateway.SpacesAccess
import ai.xopc.mobile.gateway.SpacesLayout
import ai.xopc.mobile.gateway.StoreAppItem
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import java.io.ByteArrayOutputStream
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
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
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.io.File
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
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
  insets: PaddingValues = PaddingValues(),
  isPinnedToBottomBar: Boolean = false,
  onToggleBottomPin: (() -> Unit)? = null,
  onEditBottomTabs: (() -> Unit)? = null,
  onRefreshSpaces: (suspend () -> Unit)? = null,
  onOpenSpace: (String) -> Unit = {},
  onNavigatePath: (String) -> Unit = {},
  externalReloadToken: Int = 0,
  modifier: Modifier = Modifier,
  findInPage: String = "",
) {
  val context = LocalContext.current
  val density = LocalDensity.current
  val scheme = MaterialTheme.colorScheme
  val isDark = isSystemInDarkTheme()
  val coroutineScope = rememberCoroutineScope()
  val accountScope = remember(profile.gatewayId, profile.deviceId) { "${profile.gatewayId}_${profile.deviceId}" }
  val bundleCache = remember(context) { SpaceBundleCache.shared(context) }
  val recordsStore = remember(context) { AndroidSqliteSpaceOfflineRecordsStore(context) }

  var entryUrl by remember(space.id, space.activeReleaseId) { mutableStateOf<String?>(null) }
  var loading by remember(space.id, space.activeReleaseId) { mutableStateOf(true) }
  var loadError by remember(space.id, space.activeReleaseId) { mutableStateOf<String?>(null) }
  var isOffline by remember { mutableStateOf(false) }
  var pendingCount by remember { mutableIntStateOf(0) }
  var conflicts by remember { mutableStateOf<List<SpaceRecordConflictItem>>(emptyList()) }
  var showConflicts by remember { mutableStateOf(false) }
  var showRefineBar by remember { mutableStateOf(false) }
  var showQuickSettings by remember { mutableStateOf(false) }
  var refineText by remember { mutableStateOf("") }
  var refineBusy by remember { mutableStateOf(false) }
  var refineNotice by remember { mutableStateOf<String?>(null) }
  var pendingApproval by remember { mutableStateOf<Pair<SpacePendingApproval, (Boolean) -> Unit>?>(null) }
  var pendingImagePick by remember { mutableStateOf<((SpacePickedImage?) -> Unit)?>(null) }
  var seedBannerDismissed by remember(space.id) { mutableStateOf(false) }
  var seedClearing by remember(space.id) { mutableStateOf(false) }
  var reloadToken by remember { mutableIntStateOf(0) }
  var prepareToken by remember { mutableIntStateOf(0) }

  LaunchedEffect(externalReloadToken) {
    if (externalReloadToken > 0) {
      reloadToken += 1
    }
  }

  val imagePickerLauncher = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri: Uri? ->
    val callback = pendingImagePick
    pendingImagePick = null
    if (callback == null) return@rememberLauncherForActivityResult
    if (uri == null) {
      callback(null)
      return@rememberLauncherForActivityResult
    }
    coroutineScope.launch(Dispatchers.IO) {
      val picked = runCatching { readPickedSpaceImage(context, uri) }.getOrNull()
      withContext(Dispatchers.Main) { callback(picked) }
    }
  }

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
        pendingApproval?.second?.invoke(false)
        pendingApproval = approval to callback
      },
      onShareText = { text ->
        val intent = Intent(Intent.ACTION_SEND).apply {
          type = "text/plain"
          putExtra(Intent.EXTRA_TEXT, text)
        }
        runCatching { context.startActivity(Intent.createChooser(intent, space.name)) }
      },
      onShowNotification = { notification ->
        val text = if (!notification.message.isNullOrBlank()) {
          "${notification.title} · ${notification.message}"
        } else {
          notification.title
        }
        xopcShowToast(context, text)
      },
      onPickImage = { _, callback ->
        pendingImagePick?.invoke(null)
        pendingImagePick = callback
        runCatching {
          imagePickerLauncher.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))
        }.onFailure {
          pendingImagePick = null
          callback(null)
        }
      },
      onOpenSpace = onOpenSpace,
      onNavigatePath = onNavigatePath,
    )
  }

  LaunchedEffect(space.id, space.activeReleaseId, accountScope, prepareToken) {
    loading = true
    loadError = null
    val releaseId = space.activeReleaseId ?: "v${space.activeVersion ?: 1}"
    val cached = withContext(Dispatchers.IO) { bundleCache.hasBundle(accountScope, space.extensionId, releaseId) }
    if (cached) {
      val cachedEntry = withContext(Dispatchers.IO) {
        bundleCache.readEntrypoint(accountScope, space.extensionId, releaseId)
      }
      entryUrl = buildAndroidSpaceEntryUrl(space.extensionId, releaseId, cachedEntry)
      loading = false
      coroutineScope.launch(Dispatchers.IO) {
        bridge.flushPendingMutations()
        conflicts = recordsStore.conflicts(accountScope, space.extensionId)
      }
      return@LaunchedEffect
    }
    val activeReleaseId = space.activeReleaseId
    if (activeReleaseId == null) {
      loadError = "这个应用还在准备中，完成后即可在手机打开。"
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
    } catch (_: Throwable) {
      isOffline = true
      loadError = "电脑暂时离线，恢复连接后点击重试即可打开；已缓存的应用支持离线使用。"
    }
    loading = false
  }

  Box(
    modifier = modifier
      .fillMaxSize()
      .background(scheme.background)
      .padding(insets),
  ) {
    Column(Modifier.fillMaxSize()) {
      ChatHeaderBar(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = XopcDesignTokens.PagePaddingX, vertical = 8.dp),
        leading = {
          if (isPinnedTabRoot && onOpenSidebar != null) {
            XopcHeaderIconButton(onClick = onOpenSidebar) {
              Icon(painterResource(R.drawable.action_menu), "打开导航", Modifier.size(20.dp), tint = scheme.onSurface)
            }
          } else if (onBack != null) {
            XopcHeaderIconButton(onClick = onBack) {
              Icon(painterResource(R.drawable.action_back), "返回", Modifier.size(20.dp), tint = scheme.onSurface)
            }
          }
        },
        center = {
          Surface(
            shape = CircleShape,
            color = floatingPillSurfaceColor(scheme),
            modifier = Modifier.heightIn(min = XopcDesignTokens.ButtonHeightMd),
          ) {
            Column(
              modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
              horizontalAlignment = Alignment.CenterHorizontally,
              verticalArrangement = Arrangement.Center,
            ) {
              Text(
                text = space.name,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = scheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
              when {
                isOffline -> Text(
                  text = if (pendingCount > 0) "离线已保存 · 待同步 $pendingCount 条" else "离线已保存",
                  style = MaterialTheme.typography.labelSmall,
                  color = scheme.onSurfaceVariant,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
                pendingCount > 0 -> Text(
                  text = "正在同步 $pendingCount 条…",
                  style = MaterialTheme.typography.labelSmall,
                  color = scheme.primary,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }
            }
          }
        },
        trailing = {
          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(XopcDesignTokens.ItemGap),
          ) {
            XopcHeaderIconButton(
              onClick = {
                if (entryUrl == null) {
                  prepareToken += 1
                } else {
                  reloadToken += 1
                  coroutineScope.launch(Dispatchers.IO) { bridge.flushPendingMutations() }
                }
              },
              modifier = Modifier.testTag("space-reload"),
            ) {
              Icon(painterResource(R.drawable.action_refresh), "刷新应用", Modifier.size(18.dp), tint = scheme.onSurface)
            }
            XopcHeaderIconButton(
              onClick = { showQuickSettings = true },
              modifier = Modifier.testTag("space-settings"),
            ) {
              Icon(painterResource(R.drawable.action_settings), "应用设置", Modifier.size(18.dp), tint = scheme.onSurface)
            }
          }
        },
      )

      val seedCount = space.seedRecordCount ?: 0
      if (!seedBannerDismissed && seedCount > 0) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .background(scheme.primaryContainer)
            .padding(horizontal = 14.dp, vertical = 6.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Text(
            text = "当前含 $seedCount 条示例记录供你试用",
            style = MaterialTheme.typography.labelMedium,
            color = scheme.onSurface,
            modifier = Modifier.weight(1f),
          )
          TextButton(
            enabled = !seedClearing,
            onClick = {
              coroutineScope.launch {
                seedClearing = true
                runCatching { spacesAccess.clearSpaceSeedRecords(profile, space.id) }
                  .onSuccess {
                    seedBannerDismissed = true
                    reloadToken += 1
                    onRefreshSpaces?.invoke()
                  }
                seedClearing = false
              }
            },
            modifier = Modifier.testTag("space-clear-seed-inline"),
          ) {
            Text(if (seedClearing) "清空中…" else "一键清空")
          }
          TextButton(onClick = { seedBannerDismissed = true }) {
            Text("忽略", color = scheme.onSurfaceVariant)
          }
        }
      }

      if (conflicts.isNotEmpty()) {
        val attentionColors = ai.xopc.mobile.theme.LocalAttentionColors.current
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .background(attentionColors.fill)
            .clickable { showConflicts = true }
            .padding(horizontal = 14.dp, vertical = 8.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          Text(
            text = "有 ${conflicts.size} 条离线修改与电脑端冲突，点击查看",
            style = MaterialTheme.typography.labelMedium,
            color = attentionColors.foreground,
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
            findInPage = findInPage,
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
            Button(onClick = { prepareToken += 1 }) { Text("重试") }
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
                onClick = {
                  refineText = if (refineText.isBlank()) chip else "$refineText $chip"
                },
                shape = CircleShape,
                color = scheme.surfaceContainer,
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
                    refineNotice = "已交给 Ada 在后台微调，完成后会提醒你一键切换。"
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

  if (showQuickSettings) {
    SpaceQuickSettingsSheet(
      space = space,
      profile = profile,
      spacesAccess = spacesAccess,
      isPinnedToBottomBar = isPinnedToBottomBar,
      onToggleBottomPin = onToggleBottomPin,
      onEditBottomTabs = onEditBottomTabs,
      onRefine = { showRefineBar = true },
      onOpenHub = onOpenHub,
      onAppearanceApplied = { updated ->
        bridge.accentPreset = updated.accentPreset
        bridge.pushEnvironmentUpdate()
        coroutineScope.launch { onRefreshSpaces?.invoke() }
      },
      onRolledBack = {
        coroutineScope.launch {
          onRefreshSpaces?.invoke()
          reloadToken += 1
        }
      },
      onSeedCleared = {
        reloadToken += 1
        coroutineScope.launch { onRefreshSpaces?.invoke() }
      },
      onClose = { showQuickSettings = false },
    )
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
        }) { Text("允许继续") }
      },
      dismissButton = {
        OutlinedButton(onClick = {
          pendingApproval = null
          callback(false)
        }) { Text("取消") }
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
          coroutineScope.launch {
            try {
              val remaining = withContext(Dispatchers.IO) {
                recordsStore.resolveConflictKeepClient(accountScope, space.extensionId, first)
                bridge.flushPendingMutations()
                recordsStore.conflicts(accountScope, space.extensionId)
              }
              conflicts = remaining
              showConflicts = remaining.isNotEmpty()
            } catch (e: CancellationException) {
              throw e
            } catch (_: Exception) {
              showConflicts = false
            }
          }
        }) { Text("采用手机修改") }
      },
      dismissButton = {
        OutlinedButton(onClick = {
          coroutineScope.launch {
            try {
              val remaining = withContext(Dispatchers.IO) {
                recordsStore.resolveConflictKeepServer(accountScope, space.extensionId, first.clientMutationId)
                recordsStore.conflicts(accountScope, space.extensionId)
              }
              conflicts = remaining
              showConflicts = remaining.isNotEmpty()
            } catch (e: CancellationException) {
              throw e
            } catch (_: Exception) {
              showConflicts = false
            }
          }
        }) { Text("保留电脑端") }
      },
    )
  }
}

private fun spaceCategoryLabel(category: String): String = when (category.lowercase()) {
  "all" -> "全部"
  "efficiency" -> "效率与创作"
  "lifestyle" -> "日常生活"
  "reading" -> "阅读与学习"
  "tools" -> "实用工具"
  "daily" -> "每日安排"
  "life" -> "日常生活"
  "home" -> "家庭事务"
  "food" -> "饮食与备餐"
  "shopping" -> "采购与购物"
  "health" -> "健康与运动"
  "finance" -> "财务与账单"
  "travel" -> "旅行与出行"
  "learning" -> "阅读与学习"
  "leisure" -> "兴趣与休闲"
  "relationships" -> "亲友与社交"
  "productivity" -> "效率与创作"
  "business" -> "商务与交付"
  "utility" -> "实用工具"
  else -> category
}

private fun spaceStatusLabel(status: String, isPinned: Boolean): String = when {
  isPinned -> "已固定底栏"
  status == "installed" -> "已就绪"
  status == "preview_ready" -> "预览草稿"
  status == "failed" || status == "error" -> "待修复"
  status == "building" || status == "draft" -> "草稿中"
  else -> "本地可用"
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
  onCreateViaChat: (String) -> Unit,
  onApplyLayout: suspend (SpacesLayout) -> Unit,
  onOpenTabEditor: (BottomTabEditorRequest) -> Unit,
  insets: PaddingValues = PaddingValues(),
) {
  val scheme = MaterialTheme.colorScheme
  val context = LocalContext.current
  val focusManager = LocalFocusManager.current
  val keyboard = LocalSoftwareKeyboardController.current
  val scope = rememberCoroutineScope()
  val haptics = LocalHapticFeedback.current
  val accountScope = remember(profile.gatewayId, profile.deviceId) { "${profile.gatewayId}_${profile.deviceId}" }
  var busy by remember { mutableStateOf(false) }
  var searchOpen by rememberSaveable(profile.gatewayId) { mutableStateOf(false) }
  var searchQuery by rememberSaveable(profile.gatewayId) { mutableStateOf("") }
  val cleanQuery = searchQuery.trim()
  val hasSearchQuery = cleanQuery.isNotEmpty()
  fun collapseSearch() {
    focusManager.clearFocus(force = true)
    keyboard?.hide()
    if (searchQuery.isBlank()) searchQuery = ""
    searchOpen = false
  }
  fun closeSearch() {
    focusManager.clearFocus(force = true)
    keyboard?.hide()
    searchQuery = ""
    searchOpen = false
  }
  var showRemixImport by remember { mutableStateOf(false) }
  var remixInitialUrl by remember { mutableStateOf("") }
  val pendingRemixUrl by ai.xopc.mobile.XopcSpaceRemixInbox.url.collectAsStateWithLifecycle()
  LaunchedEffect(pendingRemixUrl) {
    val incoming = ai.xopc.mobile.XopcSpaceRemixInbox.consume() ?: return@LaunchedEffect
    remixInitialUrl = incoming
    showRemixImport = true
  }
  var errorText by remember { mutableStateOf<String?>(null) }
  var storeApps by remember { mutableStateOf<List<StoreAppItem>>(emptyList()) }
  var selectedCategory by remember { mutableStateOf("all") }
  var installingPackages by remember { mutableStateOf<Set<String>>(emptySet()) }
  var pendingRemoveSpace by remember { mutableStateOf<SpaceSummary?>(null) }
  var draggedSpace by remember { mutableStateOf<SpaceSummary?>(null) }
  var dragWindowOffset by remember { mutableStateOf(Offset.Zero) }
  var rootWindowOrigin by remember { mutableStateOf(Offset.Zero) }
  val slotRects = remember { mutableStateMapOf<MobileTab, Rect>() }
  var unpinZoneRect by remember { mutableStateOf<Rect?>(null) }
  var hoveredTab by remember { mutableStateOf<MobileTab?>(null) }
  var hoveringUnpinZone by remember { mutableStateOf(false) }
  var undoToastText by remember { mutableStateOf<String?>(null) }
  var undoPreviousLayout by remember { mutableStateOf<SpacesLayout?>(null) }
  var undoDismissJob by remember { mutableStateOf<Job?>(null) }
  val createAppChatPrompt = if (java.util.Locale.getDefault().language.equals("zh", ignoreCase = true)) {
    "帮我创建一个可安装的自定义应用，先问我想做什么。"
  } else {
    "Help me create an installable custom app. Ask what it should do."
  }

  val installedIds = remember(spaces) { BottomTabLayoutEditor.installedExtensionIds(spaces) }
  val resolvedLayout = remember(layout, installedIds) {
    ai.xopc.mobile.gateway.SpaceScheduleResolver.resolveMobileTabLayout(layout, installedIds)
  }
  val spaceLabels = remember(spaces) { spaces.associate { it.extensionId to it.name } }
  val activePinnedCount = remember(layout, installedIds) {
    layout.mobilePins.count { it.extensionId in installedIds }
  }

  fun applyWithToast(nextLayout: SpacesLayout, toast: String?) {
    val previous = layout
    scope.launch {
      busy = true
      errorText = null
      try {
        onApplyLayout(nextLayout)
        if (toast != null) {
          undoDismissJob?.cancel()
          undoPreviousLayout = previous
          undoToastText = toast
          undoDismissJob = scope.launch {
            delay(4000)
            undoToastText = null
            undoPreviousLayout = null
          }
        }
      } catch (e: Throwable) {
        errorText = e.message ?: "更新底栏失败"
      }
      busy = false
    }
  }

  fun updateHoverAt(windowPos: Offset, space: SpaceSummary) {
    val isPinned = layout.mobilePins.any { it.extensionId == space.extensionId }
    val unpinRect = unpinZoneRect
    if (isPinned && unpinRect != null && unpinRect.inflate(36f).contains(windowPos)) {
      hoveringUnpinZone = true
      hoveredTab = null
      return
    }
    hoveringUnpinZone = false
    val matched = slotRects.entries.firstOrNull { (_, rect) ->
      val expanded = Rect(rect.left - 8f, rect.top - 72f, rect.right + 8f, rect.bottom + 72f)
      expanded.contains(windowPos)
    }?.key
    hoveredTab = matched
  }

  fun finishDrag(space: SpaceSummary) {
    val isPinned = layout.mobilePins.any { it.extensionId == space.extensionId }
    val targetTab = hoveredTab
    val shouldUnpin = hoveringUnpinZone && isPinned
    draggedSpace = null
    hoveredTab = null
    hoveringUnpinZone = false

    if (shouldUnpin) {
      applyWithToast(BottomTabLayoutEditor.unpinSpace(layout, space.extensionId), "已取消「${space.name}」的底栏固定")
      return
    }
    if (targetTab == null) return
    val next = BottomTabLayoutEditor.applyDrop(layout, space.extensionId, targetTab, installedIds) ?: return
    val toast = when (val outcome = BottomTabLayoutEditor.evaluateDrop(layout, space.extensionId, targetTab, installedIds)) {
      BottomTabDropOutcome.SwapPinned -> "已互换底栏应用位置"
      is BottomTabDropOutcome.ReplacePinned -> "已用「${space.name}」替换「${spaceLabels[outcome.existingExtensionId] ?: outcome.existingExtensionId}」"
      else -> "已将「${space.name}」固定到底栏"
    }
    applyWithToast(next, toast)
  }

  LaunchedEffect(profile.gatewayId, spaces.size) {
    runCatching { spacesAccess.listStoreApps(profile) }
      .onSuccess { storeApps = it }
  }

  val inspirationChips = listOf(
    "晨间简报" to "帮我创建一个可安装的自定义应用「晨间简报」：顶部显示今日问候与完成进度，列出今日最重要的 3 件事并支持离线一键勾选。",
    "订阅账单" to "帮我创建一个可安装的自定义应用「订阅账单」：记录月度/年度订阅服务、金额和续费日，自动汇总月支出并提醒即将扣费项。",
    "习惯热力图" to "帮我创建一个可安装的自定义应用「习惯打卡」：每天一键打卡核心微习惯，展示连胜天数和最近 7 天热力点。",
    "专注复盘" to "帮我创建一个可安装的自定义应用「每日复盘」：记录今日 3 件收获、情绪打分和明日计划，支持按天翻阅。",
    "阅读摘录" to "帮我创建一个可安装的自定义应用「阅读摘录」：收集文章和书摘，按待读、在读、已读分类筛选。",
  )

  val categories = remember(storeApps) {
    buildList {
      add("all")
      storeApps.flatMap { listOfNotNull(it.category) + it.categories }
        .map(String::trim).filter(String::isNotEmpty)
        .distinct()
        .forEach(::add)
    }
  }
  val featuredStoreApps = remember(storeApps) {
    val verified = storeApps.filter { it.verified }
    (if (verified.isNotEmpty()) verified else storeApps).take(3)
  }
  val filteredSpaces = remember(spaces, cleanQuery) {
    if (cleanQuery.isEmpty()) spaces
    else spaces.filter { space ->
      listOfNotNull(space.name, space.description, space.idea, space.extensionId)
        .any { it.contains(cleanQuery, ignoreCase = true) }
    }
  }
  val filteredStoreApps = remember(storeApps, selectedCategory, cleanQuery) {
    storeApps.filter { app ->
      val matchesCat = cleanQuery.isNotEmpty() || selectedCategory == "all" || app.category == selectedCategory || selectedCategory in app.categories
      val matchesQuery = cleanQuery.isEmpty() || listOfNotNull(app.displayName, app.name, app.description, app.category)
        .any { it.contains(cleanQuery, ignoreCase = true) }
      matchesCat && matchesQuery
    }
  }
  val spaceRows = remember(filteredSpaces) { filteredSpaces.chunked(2) }

  BackHandler(enabled = draggedSpace == null && (searchOpen || hasSearchQuery)) {
    closeSearch()
  }

  XopcFloatingHeaderScaffold(
    modifier = Modifier
      .fillMaxSize()
      .background(scheme.background)
      .padding(insets)
      .onGloballyPositioned { rootWindowOrigin = it.positionInWindow() },
    header = {
      Column(Modifier.fillMaxWidth()) {
        XopcPageHeader(
          backTag = "spaces-hub-back",
          onBack = { if (searchOpen || hasSearchQuery) closeSearch() else onBack() },
          title = stringResource(R.string.more_app_workshop),
        )
        if (!searchOpen && hasSearchQuery) {
          Box(Modifier.padding(horizontal = XopcDesignTokens.PagePaddingX, vertical = 4.dp)) {
            ActiveSearchChip(
              query = cleanQuery,
              onEdit = { searchOpen = true },
              onClear = ::closeSearch,
              chipTag = "spaces-hub-active-search-chip",
              clearTag = "spaces-hub-active-search-clear",
            )
          }
        }
      }
    },
  ) { headerTopPadding ->
    Box(Modifier.fillMaxSize()) {
      val hasUndoBar = undoToastText != null && undoPreviousLayout != null
      LazyColumn(
        modifier = Modifier.fillMaxSize(),
        userScrollEnabled = draggedSpace == null,
        contentPadding = PaddingValues(
          start = 16.dp,
          end = 16.dp,
          top = headerTopPadding + 6.dp,
          bottom = if (draggedSpace != null || hasUndoBar) 144.dp else 84.dp,
        ),
        verticalArrangement = Arrangement.spacedBy(14.dp),
      ) {
      errorText?.let { message ->
        item("error") {
          Surface(shape = RoundedCornerShape(14.dp), color = scheme.errorContainer) {
            Row(
              modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              Text(message, color = scheme.onErrorContainer, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
              TextButton(onClick = { errorText = null }) { Text("关闭") }
            }
          }
        }
      }

      if (!hasSearchQuery) item("creator-studio") {
        Surface(shape = RoundedCornerShape(20.dp), color = scheme.surface) {
          Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
              Text("用对话打造专属应用", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
              Text("描述你想要的看板或小工具，Ada 自动设计并生成", style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
            }
            Surface(
              shape = RoundedCornerShape(14.dp),
              color = scheme.surfaceVariant.copy(alpha = 0.65f),
              modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).clickable { onCreateViaChat(createAppChatPrompt) },
            ) {
              Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 11.dp),
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Text("说说你想做什么应用…", style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, modifier = Modifier.weight(1f))
                Text("去对话", style = MaterialTheme.typography.labelMedium, color = scheme.primary, fontWeight = FontWeight.SemiBold)
              }
            }
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
              items(inspirationChips, key = { it.first }) { (label, prompt) ->
                Surface(
                  shape = RoundedCornerShape(14.dp),
                  color = scheme.surfaceVariant.copy(alpha = 0.55f),
                  modifier = Modifier.clip(RoundedCornerShape(14.dp)).clickable { onCreateViaChat(prompt) },
                ) {
                  Text(label, style = MaterialTheme.typography.labelSmall, color = scheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 11.dp, vertical = 6.dp))
                }
              }
            }
          }
        }
      }

      if (hasSearchQuery && filteredSpaces.isEmpty() && filteredStoreApps.isEmpty()) {
        item("search-empty") {
          XopcEmptyState(
            message = stringResource(R.string.dock_search_no_results),
            icon = R.drawable.action_search,
            actionLabel = stringResource(R.string.conversations_clear),
            onAction = ::closeSearch,
            modifier = Modifier.padding(top = 24.dp).testTag("spaces-hub-search-empty"),
          )
        }
      }

      if (filteredSpaces.isNotEmpty()) {
        item("my-apps-header") {
          Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
              Text("我的应用 (${filteredSpaces.size})", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
              Surface(
                shape = CircleShape,
                color = scheme.primaryContainer,
                modifier = Modifier
                  .clip(CircleShape)
                  .clickable { onOpenTabEditor(BottomTabEditorRequest()) }
                  .testTag("spaces-hub-edit-bottom-tabs"),
              ) {
                Text(
                  text = if (activePinnedCount > 0) "底栏 $activePinnedCount/2 · 编辑" else "编辑底栏",
                  style = MaterialTheme.typography.labelSmall,
                  fontWeight = FontWeight.Medium,
                  color = scheme.primary,
                  modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                )
              }
            }
            if (installedIds.isNotEmpty()) {
              Text(
                "长按应用卡片并拖到底部槽位，可直接固定或替换底栏",
                style = MaterialTheme.typography.labelSmall,
                color = scheme.onSurfaceVariant,
              )
            }
          }
        }

        items(spaceRows, key = { row -> row.joinToString(":") { it.id } }) { row ->
          Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            row.forEach { space ->
              val pinEntry = layout.mobilePins.firstOrNull { it.extensionId == space.extensionId }
              val canDragToPin = space.enabled && space.installationState == "installed"
              val isBeingDragged = draggedSpace?.extensionId == space.extensionId
              var cardWindowOrigin by remember(space.id) { mutableStateOf(Offset.Zero) }
              Surface(
                shape = RoundedCornerShape(18.dp),
                color = if (isBeingDragged) scheme.primaryContainer else scheme.surface,
                modifier = Modifier
                  .weight(1f)
                  .scale(if (isBeingDragged) 0.96f else 1f)
                  .alpha(if (isBeingDragged) 0.45f else 1f)
                  .clip(RoundedCornerShape(18.dp))
                  .onGloballyPositioned { cardWindowOrigin = it.positionInWindow() }
                  .then(
                    if (canDragToPin) {
                      Modifier.pointerInput(space.extensionId, layout, installedIds) {
                        var currentWindowPos = Offset.Zero
                        detectDragGesturesAfterLongPress(
                          onDragStart = { startOffset ->
                            haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
                            currentWindowPos = cardWindowOrigin + startOffset
                            dragWindowOffset = currentWindowPos
                            draggedSpace = space
                            updateHoverAt(currentWindowPos, space)
                          },
                          onDrag = { change, dragAmount ->
                            change.consume()
                            currentWindowPos += dragAmount
                            dragWindowOffset = currentWindowPos
                            updateHoverAt(currentWindowPos, space)
                          },
                          onDragEnd = { finishDrag(space) },
                          onDragCancel = {
                            draggedSpace = null
                            hoveredTab = null
                            hoveringUnpinZone = false
                          },
                        )
                      }
                    } else Modifier,
                  )
                  .clickable {
                    if (draggedSpace == null) onOpenSpace(space)
                  },
              ) {
                Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                  Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    SpaceAppIcon(
                      iconUrl = space.iconUrl ?: storeApps.firstOrNull {
                        (it.installedAppId != null && it.installedAppId == space.id) || it.displayName == space.name
                      }?.iconUrl,
                      icon = space.icon,
                      label = space.name.ifBlank { space.extensionId },
                      seed = space.extensionId.ifBlank { space.id },
                      size = 40.dp,
                      cornerRadius = 12.dp,
                    )
                    Spacer(Modifier.weight(1f))
                    if (canDragToPin) {
                      Surface(
                        shape = CircleShape,
                        color = if (pinEntry != null) scheme.primaryContainer else scheme.surfaceVariant.copy(alpha = 0.6f),
                        modifier = Modifier.clip(CircleShape).clickable(enabled = !busy) {
                          if (pinEntry != null) {
                            applyWithToast(BottomTabLayoutEditor.unpinSpace(layout, space.extensionId), "已取消「${space.name}」的底栏固定")
                          } else if (activePinnedCount >= BottomTabLayoutEditor.MAX_PINNED_SPACES) {
                            onOpenTabEditor(BottomTabEditorRequest(pendingExtensionId = space.extensionId))
                          } else {
                            applyWithToast(BottomTabLayoutEditor.pinSpace(layout, space.extensionId), "已将「${space.name}」固定到底栏")
                          }
                        },
                      ) {
                        Text(
                          if (pinEntry != null) "已钉" else "固定",
                          style = MaterialTheme.typography.labelSmall,
                          color = if (pinEntry != null) scheme.primary else scheme.onSurfaceVariant,
                          modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp),
                        )
                      }
                    }
                  }
                  Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    Text(space.name, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(space.description ?: space.idea.ifBlank { "自定义个人应用" }, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                  }
                  Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    Text(
                      spaceStatusLabel(space.status, pinEntry != null),
                      style = MaterialTheme.typography.labelSmall,
                      color = if (pinEntry != null) scheme.primary else scheme.onSurfaceVariant,
                      modifier = Modifier.weight(1f),
                    )
                    Text(
                      if (space.status == "installed") "卸载" else "删除",
                      style = MaterialTheme.typography.labelSmall,
                      color = scheme.error,
                      modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable(enabled = !busy) {
                        pendingRemoveSpace = space
                      }.padding(horizontal = 6.dp, vertical = 2.dp),
                    )
                  }
                }
              }
            }
            if (row.size == 1) Spacer(Modifier.weight(1f))
          }
        }
      }

      if (storeApps.isNotEmpty() && (!hasSearchQuery || filteredStoreApps.isNotEmpty())) {
        if (!hasSearchQuery && featuredStoreApps.isNotEmpty()) {
          item("spotlight-header") {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
              Text("精选推荐", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
              Text("编辑严选", style = MaterialTheme.typography.labelSmall, color = scheme.onSurfaceVariant)
            }
          }
          item("spotlight-carousel") {
            LazyRow(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
              itemsIndexed(featuredStoreApps, key = { idx, item -> "spot:${item.name}#$idx" }) { _, item ->
                Surface(
                  shape = RoundedCornerShape(20.dp),
                  color = scheme.surface,
                  modifier = Modifier.fillParentMaxWidth(0.82f),
                ) {
                  Column {
                    Column(
                      modifier = Modifier.fillMaxWidth().background(scheme.primaryContainer.copy(alpha = 0.45f)).padding(16.dp),
                      verticalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                      Text("精选推荐 · ${item.category?.let(::spaceCategoryLabel) ?: "官方"}", style = MaterialTheme.typography.labelSmall, color = scheme.primary, fontWeight = FontWeight.SemiBold)
                      Text(item.displayName, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                      Text(item.description, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                    Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 11.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                      SpaceAppIcon(
                        iconUrl = item.iconUrl,
                        icon = null,
                        label = item.displayName,
                        seed = item.name,
                        size = 38.dp,
                        cornerRadius = 10.dp,
                      )
                      Column(Modifier.weight(1f)) {
                        Text(item.displayName, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text("官方认证 · 离线可用", style = MaterialTheme.typography.labelSmall, color = scheme.onSurfaceVariant)
                      }
                      val installedId = item.installedAppId
                      val isBusy = item.name in installingPackages
                      when {
                        installedId != null && item.updateAvailable -> Button(enabled = !isBusy, onClick = {
                          scope.launch {
                            installingPackages = installingPackages + item.name; errorText = null
                            runCatching { spacesAccess.upgradeStoreApp(profile, installedId); onRefresh(); storeApps = spacesAccess.listStoreApps(profile) }.onFailure { errorText = it.message }
                            installingPackages = installingPackages - item.name
                          }
                        }) { Text(if (isBusy) "更新中" else "更新") }
                        installedId != null -> OutlinedButton(onClick = { spaces.firstOrNull { it.id == installedId }?.let(onOpenSpace) }) { Text("打开") }
                        else -> Button(enabled = !isBusy, onClick = {
                          scope.launch {
                            installingPackages = installingPackages + item.name; errorText = null
                            runCatching { spacesAccess.installStoreApp(profile, item.name); onRefresh(); storeApps = spacesAccess.listStoreApps(profile) }.onFailure { errorText = it.message }
                            installingPackages = installingPackages - item.name
                          }
                        }) { Text(if (isBusy) "安装中" else "获取") }
                      }
                    }
                  }
                }
              }
            }
          }
        }

        item("store-header") {
          Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
              Text("探索全部", style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
              Text("一键获取 · 离线可用", style = MaterialTheme.typography.labelSmall, color = scheme.onSurfaceVariant)
            }
            if (!hasSearchQuery && categories.size > 1) {
              LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(categories, key = { it }) { cat ->
                  val active = selectedCategory == cat
                  Surface(
                    shape = RoundedCornerShape(16.dp),
                    color = if (active) scheme.onSurface else scheme.surface,
                    modifier = Modifier.clip(RoundedCornerShape(16.dp)).clickable { selectedCategory = cat },
                  ) {
                    Text(
                      spaceCategoryLabel(cat),
                      style = MaterialTheme.typography.labelMedium,
                      color = if (active) scheme.surface else scheme.onSurfaceVariant,
                      modifier = Modifier.padding(horizontal = 13.dp, vertical = 6.dp),
                    )
                  }
                }
              }
            }
          }
        }

        itemsIndexed(filteredStoreApps, key = { idx, item -> "store:${item.name}:${if (hasSearchQuery) "search" else selectedCategory}#$idx" }) { _, item ->
          Surface(
            shape = RoundedCornerShape(18.dp),
            color = scheme.surface,
            modifier = Modifier.fillMaxWidth(),
          ) {
            Row(Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
              SpaceAppIcon(
                iconUrl = item.iconUrl,
                icon = null,
                label = item.displayName,
                seed = item.name,
                size = 48.dp,
                cornerRadius = 13.dp,
              )
              Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(
                  if (item.verified) "${item.displayName} · 官方" else item.displayName,
                  style = MaterialTheme.typography.titleSmall,
                  fontWeight = FontWeight.SemiBold,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
                Text(item.description, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
                Text(
                  if (item.installedAppId != null && item.updateAvailable) "有新版本 v${item.latestVersion}"
                  else "${item.category?.let { spaceCategoryLabel(it) + " · " } ?: ""}离线可用",
                  style = MaterialTheme.typography.labelSmall,
                  color = if (item.installedAppId != null && item.updateAvailable) scheme.primary else scheme.onSurfaceVariant,
                )
              }
              val installedId = item.installedAppId
              val isBusy = item.name in installingPackages
              when {
                installedId != null && item.updateAvailable -> {
                  Button(
                    enabled = !isBusy,
                    onClick = {
                      scope.launch {
                        installingPackages = installingPackages + item.name
                        errorText = null
                        try {
                          spacesAccess.upgradeStoreApp(profile, installedId)
                          onRefresh()
                          storeApps = spacesAccess.listStoreApps(profile)
                        } catch (e: Throwable) {
                          errorText = e.message
                        }
                        installingPackages = installingPackages - item.name
                      }
                    },
                  ) { Text(if (isBusy) "更新中" else "更新") }
                }
                installedId != null -> {
                  OutlinedButton(onClick = {
                    spaces.firstOrNull { it.id == installedId }?.let(onOpenSpace)
                  }) { Text("打开") }
                }
                else -> {
                  Button(
                    enabled = !isBusy,
                    onClick = {
                      scope.launch {
                        installingPackages = installingPackages + item.name
                        errorText = null
                        try {
                          spacesAccess.installStoreApp(profile, item.name)
                          onRefresh()
                          storeApps = spacesAccess.listStoreApps(profile)
                        } catch (e: Throwable) {
                          errorText = e.message
                        }
                        installingPackages = installingPackages - item.name
                      }
                    },
                  ) { Text(if (isBusy) "安装中" else "获取") }
                }
              }
            }
          }
        }
      }
    }

    val activeDragged = draggedSpace
    if (activeDragged != null) {
      SpaceDragDropDock(
        draggedSpace = activeDragged,
        visibleTabs = resolvedLayout.visibleBottomTabs,
        spaceLabels = spaceLabels,
        layout = layout,
        installedExtensionIds = installedIds,
        hoveredTab = hoveredTab,
        hoveringUnpinZone = hoveringUnpinZone,
        isDraggedPinned = layout.mobilePins.any { it.extensionId == activeDragged.extensionId },
        onSlotPositioned = { tab, rect -> slotRects[tab] = rect },
        onUnpinZonePositioned = { rect -> unpinZoneRect = rect },
        modifier = Modifier.align(Alignment.BottomCenter),
        spaces = spaces,
      )

      val localX = (dragWindowOffset.x - rootWindowOrigin.x).roundToInt() - 120
      val localY = ((dragWindowOffset.y - rootWindowOrigin.y).roundToInt() - 110).coerceAtLeast(32)
      SpaceDragPreviewPill(
        space = activeDragged,
        modifier = Modifier.offset { IntOffset(localX, localY) },
      )
    } else {
      if (undoToastText != null && undoPreviousLayout != null) {
        val currentUndoText = undoToastText ?: ""
        Surface(
          shape = RoundedCornerShape(14.dp),
          color = scheme.surfaceContainerHigh,
          modifier = Modifier
            .align(Alignment.BottomCenter)
            .fillMaxWidth()
            .padding(start = 16.dp, end = 16.dp, bottom = BOTTOM_SEARCH_CLEARANCE),
        ) {
          Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(currentUndoText, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
            TextButton(onClick = {
              val prev = undoPreviousLayout ?: return@TextButton
              undoDismissJob?.cancel()
              undoToastText = null
              undoPreviousLayout = null
              applyWithToast(prev, null)
            }) { Text("撤销") }
          }
        }
      }
      BottomActionSearchBar(
        label = stringResource(R.string.spaces_search),
        expanded = searchOpen,
        query = searchQuery,
        onOpen = { searchOpen = true },
        onChange = { searchQuery = it },
        onSubmit = ::collapseSearch,
        onCollapse = ::collapseSearch,
        onClose = ::closeSearch,
        searchButtonTag = "spaces-hub-open-search",
        inputTag = "spaces-hub-search",
        clearTag = "spaces-hub-search-clear",
        closeButtonTag = "spaces-hub-open-search-close",
        modifier = Modifier.align(Alignment.BottomCenter),
      ) {
        Surface(
          modifier = Modifier
            .height(ROOT_DOCK_CONTROL_HEIGHT)
            .testTag("spaces-hub-actions"),
          shape = CircleShape,
          color = floatingPillSurfaceColor(scheme),
        ) {
          Row(
            Modifier.padding(4.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            TextButton(
              onClick = {
                collapseSearch()
                showRemixImport = true
              },
              modifier = Modifier
                .height(ROOT_DOCK_CONTROL_HEIGHT - 8.dp)
                .testTag("spaces-hub-remix-import"),
              contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
              colors = ButtonDefaults.textButtonColors(contentColor = scheme.onSurface),
            ) {
              Row(
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
              ) {
                ActionIcon(R.drawable.action_link, size = 17.dp)
                Text(
                  stringResource(R.string.spaces_import_short),
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }
            }
            DockCreateButton(
              label = stringResource(R.string.automation_new_short),
              tag = "spaces-hub-create",
            ) {
              collapseSearch()
              onCreateViaChat(createAppChatPrompt)
            }
          }
        }
      }
    }
    }
  }

  if (showRemixImport) {
    SpaceRemixImportSheet(
      profile = profile,
      spacesAccess = spacesAccess,
      initialUrl = remixInitialUrl,
      onImported = { imported ->
        scope.launch {
          onRefresh()
          val updated = runCatching { spacesAccess.listSpaces(profile) }.getOrDefault(spaces)
          updated.firstOrNull { it.extensionId == imported.extensionId || it.id == imported.appId }
            ?.let { onOpenSpace(it) }
        }
      },
      onClose = {
        showRemixImport = false
        remixInitialUrl = ""
      },
    )
  }

  pendingRemoveSpace?.let { target ->
    val isInstalled = target.status == "installed"
    AlertDialog(
      onDismissRequest = { if (!busy) pendingRemoveSpace = null },
      title = { Text(if (isInstalled) "卸载「${target.name}」" else "删除「${target.name}」") },
      text = { Text("卸载后将自动取消底部导航栏固定，重新获取可继续使用原有数据。") },
      confirmButton = {
        Button(
          enabled = !busy,
          onClick = {
            scope.launch {
              busy = true
              errorText = null
              try {
                spacesAccess.removeStoreApp(profile, target.id, deleteRecords = false)
                withContext(Dispatchers.IO) {
                  runCatching { SpaceBundleCache.shared(context).removeExtension(accountScope, target.extensionId) }
                  runCatching { AndroidSqliteSpaceOfflineRecordsStore(context).purgeExtension(accountScope, target.extensionId) }
                }
                pendingRemoveSpace = null
                onRefresh()
                storeApps = spacesAccess.listStoreApps(profile)
              } catch (e: Throwable) {
                errorText = e.message
              }
              busy = false
            }
          },
        ) { Text(if (isInstalled) "卸载" else "删除") }
      },
      dismissButton = { TextButton(enabled = !busy, onClick = { pendingRemoveSpace = null }) { Text("取消") } },
    )
  }
}

private fun readPickedSpaceImage(context: android.content.Context, uri: Uri): SpacePickedImage? {
  val resolver = context.contentResolver
  val rawBytes = resolver.openInputStream(uri)?.use { it.readBytes() } ?: return null
  if (rawBytes.isEmpty() || rawBytes.size > 20 * 1024 * 1024) return null
  var mimeType = resolver.getType(uri)?.takeIf { it.startsWith("image/") } ?: "image/jpeg"
  var displayName = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
    if (cursor.moveToFirst()) cursor.getString(0)?.takeIf { it.isNotBlank() } else null
  } ?: "photo-${System.currentTimeMillis()}.jpg"
  var bytes = rawBytes
  if (bytes.size > 1_400_000) {
    val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
    if (bmp != null) {
      val out = ByteArrayOutputStream()
      bmp.compress(Bitmap.CompressFormat.JPEG, 72, out)
      bmp.recycle()
      bytes = out.toByteArray()
      mimeType = "image/jpeg"
      if (!displayName.endsWith(".jpg", ignoreCase = true) && !displayName.endsWith(".jpeg", ignoreCase = true)) {
        displayName = "${displayName.substringBeforeLast('.')}.jpg"
      }
    }
  }
  return SpacePickedImage(
    name = displayName,
    mimeType = mimeType,
    size = bytes.size,
    contentBase64 = Base64.encodeToString(bytes, Base64.NO_WRAP),
  )
}
