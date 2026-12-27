package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.SpaceShareAccessPolicy
import ai.xopc.mobile.gateway.SpaceShareBinding
import ai.xopc.mobile.gateway.SpaceShareCollaboratorRole
import ai.xopc.mobile.gateway.SpaceShareMode
import ai.xopc.mobile.gateway.SpaceSharePolicyPatch
import ai.xopc.mobile.gateway.SpaceSharePublishRequest
import ai.xopc.mobile.gateway.SpaceShareStatus
import ai.xopc.mobile.gateway.SpaceShareUrlNormalizer
import ai.xopc.mobile.gateway.SpaceSummary
import ai.xopc.mobile.gateway.SpacesAccess
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SpaceShareSheet(
  space: SpaceSummary,
  profile: GatewayProfile,
  spacesAccess: SpacesAccess,
  onClose: () -> Unit,
) {
  val context = LocalContext.current
  val scheme = MaterialTheme.colorScheme
  val statusColors = LocalStatusColors.current
  val scope = rememberCoroutineScope()

  var loading by remember(space.id) { mutableStateOf(true) }
  var status by remember(space.id) { mutableStateOf<SpaceShareStatus?>(null) }
  var spaceMode by remember(space.id) { mutableStateOf(SpaceShareMode.Snapshot) }
  var accessPolicy by remember(space.id) { mutableStateOf(SpaceShareAccessPolicy.PublicRo) }
  var allowGuestSandboxPlay by remember(space.id) { mutableStateOf(true) }
  var allowRemix by remember(space.id) { mutableStateOf(true) }
  var includeRealRecords by remember(space.id) { mutableStateOf(true) }
  var selectedCollections by remember(space.id) { mutableStateOf<Set<String>>(emptySet()) }
  var customSlug by remember(space.id) { mutableStateOf("") }

  var inviteEmail by remember(space.id) { mutableStateOf("") }
  var inviteRole by remember(space.id) { mutableStateOf(SpaceShareCollaboratorRole.Editor) }
  var roleMenuOpen by remember { mutableStateOf(false) }
  var lastInviteUrl by remember(space.id) { mutableStateOf<String?>(null) }

  var busyAction by remember(space.id) { mutableStateOf<String?>(null) }
  var feedbackBanner by remember(space.id) { mutableStateOf<String?>(null) }
  var errorBanner by remember(space.id) { mutableStateOf<String?>(null) }
  var showRevokeConfirm by remember { mutableStateOf(false) }

  fun applyLoadedStatus(next: SpaceShareStatus) {
    status = next
    val meta = next.binding?.spaceMeta
    if (meta != null) {
      spaceMode = meta.spaceMode
      accessPolicy = meta.accessPolicy
      allowGuestSandboxPlay = meta.allowGuestSandboxPlay
      allowRemix = meta.allowRemix
      selectedCollections = meta.allowedCollections.toSet()
    } else {
      selectedCollections = next.collections.map { it.name }.toSet()
    }
  }

  suspend fun reloadStatus() {
    runCatching { spacesAccess.fetchSpaceShareStatus(profile, space.id) }
      .onSuccess { applyLoadedStatus(it) }
      .onFailure { errorBanner = it.message ?: "读取分享状态失败" }
  }

  LaunchedEffect(space.id) {
    loading = true
    reloadStatus()
    loading = false
  }

  fun copyToClipboard(label: String, text: String, toast: String) {
    val cm = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
    cm?.setPrimaryClip(ClipData.newPlainText(label, text))
    errorBanner = null
    feedbackBanner = toast
  }

  fun effectivePolicy(): SpaceShareAccessPolicy =
    if (spaceMode == SpaceShareMode.Snapshot) SpaceShareAccessPolicy.PublicRo
    else if (accessPolicy == SpaceShareAccessPolicy.PublicRo) SpaceShareAccessPolicy.LinkEdit
    else accessPolicy

  val binding = status?.binding
  val collections = status?.collections.orEmpty()
  val collaborators = status?.collaborators.orEmpty()
  val hostedConnected = status?.hostedShareConnected != false

  XopcBottomSheet(
    preset = XopcSheetPreset.Large,
    onDismissRequest = onClose,
  ) {
    Column(Modifier.fillMaxWidth().navigationBarsPadding()) {
      XopcSheetHeader(
        title = "云端分享 (*.xopc.space)",
        subtitle = space.name,
        closeTag = "space-share-sheet-close",
        onClose = onClose,
      )

      Column(
        modifier = Modifier
          .fillMaxWidth()
          .weight(1f, fill = false)
          .verticalScroll(rememberScrollState())
          .padding(horizontal = XopcDesignTokens.SheetPaddingX)
          .padding(top = 8.dp, bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
      ) {
        if (errorBanner != null) {
          XopcInlineBanner(message = errorBanner!!, tone = XopcBannerTone.Danger)
        } else if (feedbackBanner != null) {
          XopcInlineBanner(message = feedbackBanner!!, tone = XopcBannerTone.Success)
        }

        if (loading) {
          XopcListSkeleton(rows = 3)
        } else {
          if (!hostedConnected) {
            Surface(
              shape = themedCorners(XopcDesignTokens.RadiusMd),
              color = scheme.secondaryContainer,
            ) {
              Column(
                modifier = Modifier.fillMaxWidth().padding(14.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
              ) {
                Text(
                  text = "尚未连接 XOPC 托管分享账号",
                  style = MaterialTheme.typography.titleSmall,
                  fontWeight = FontWeight.SemiBold,
                  color = scheme.onSecondaryContainer,
                )
                Text(
                  text = "请先切换至 XOPC Cloud 模式，或在桌面/Web 端「设置 → 分享」连接 XOPC 账号后再发布到 *.xopc.space。",
                  style = MaterialTheme.typography.bodySmall,
                  color = scheme.onSurfaceVariant,
                )
              }
            }
          }

          if (binding != null) {
            PublishedLinkCard(
              binding = binding,
              onCopy = { copyToClipboard("xopc-space-share", binding.shareUrl, "已复制分享链接") },
              onShare = {
                val shareIntent = Intent(Intent.ACTION_SEND).apply {
                  type = "text/plain"
                  putExtra(Intent.EXTRA_SUBJECT, space.name)
                  putExtra(Intent.EXTRA_TEXT, binding.shareUrl)
                }
                context.startActivity(Intent.createChooser(shareIntent, "分享 Space"))
              },
              onOpen = {
                runCatching {
                  context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(binding.shareUrl)))
                }
              },
            )
          }

          // Mode selector
          Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
              text = "分享模式",
              style = MaterialTheme.typography.labelMedium,
              fontWeight = FontWeight.SemiBold,
              color = scheme.onSurfaceVariant,
            )
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
              SpaceShareMode.entries.forEach { mode ->
                val active = spaceMode == mode
                Surface(
                  shape = CircleShape,
                  color = if (active) scheme.primaryContainer else scheme.surfaceContainer,
                  modifier = Modifier
                    .weight(1f)
                    .heightIn(min = XopcDesignTokens.ButtonHeightSm)
                    .clip(CircleShape)
                    .clickable(enabled = busyAction == null) {
                      spaceMode = mode
                      accessPolicy = if (mode == SpaceShareMode.Collaborative) SpaceShareAccessPolicy.LinkEdit else SpaceShareAccessPolicy.PublicRo
                    },
                ) {
                  Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(vertical = 8.dp)) {
                    Text(
                      text = mode.label,
                      style = MaterialTheme.typography.labelMedium,
                      fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                      color = if (active) scheme.primary else scheme.onSurface,
                    )
                  }
                }
              }
            }
          }

          if (spaceMode == SpaceShareMode.Collaborative) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
              Text(
                text = "协作访问权限",
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                color = scheme.onSurfaceVariant,
              )
              Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                listOf(SpaceShareAccessPolicy.LinkEdit, SpaceShareAccessPolicy.InviteOnly).forEach { policy ->
                  val current = if (accessPolicy == SpaceShareAccessPolicy.PublicRo) SpaceShareAccessPolicy.LinkEdit else accessPolicy
                  val active = current == policy
                  Surface(
                    shape = CircleShape,
                    color = if (active) scheme.primaryContainer else scheme.surfaceContainer,
                    modifier = Modifier
                      .weight(1f)
                      .heightIn(min = XopcDesignTokens.ButtonHeightSm)
                      .clip(CircleShape)
                      .clickable(enabled = busyAction == null) { accessPolicy = policy },
                  ) {
                    Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(vertical = 8.dp)) {
                      Text(
                        text = policy.label,
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                        color = if (active) scheme.primary else scheme.onSurface,
                      )
                    }
                  }
                }
              }
            }
          }
          if (binding == null) {
            OutlinedTextField(
              value = customSlug,
              onValueChange = { customSlug = it.take(32) },
              label = { Text("子域前缀（可选，例如 tokyo-trip）") },
              singleLine = true,
              modifier = Modifier.fillMaxWidth(),
            )
          }

          // Switches
          Surface(
            shape = themedCorners(XopcDesignTokens.RadiusMd),
            color = scheme.surfaceContainerLow,
          ) {
            Column(Modifier.fillMaxWidth()) {
              if (spaceMode == SpaceShareMode.Snapshot) {
                ShareToggleRow("允许访客本地试玩（刷新重置）", allowGuestSandboxPlay) { allowGuestSandboxPlay = it }
                HorizontalDivider(modifier = Modifier.padding(start = 14.dp))
              }
              ShareToggleRow("允许一键 Remix 脱敏蓝图", allowRemix) { allowRemix = it }
              HorizontalDivider(modifier = Modifier.padding(start = 14.dp))
              ShareToggleRow("附带已选集合初始数据", includeRealRecords) { includeRealRecords = it }
            }
          }

          if (collections.isNotEmpty()) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
              Text(
                text = "开放共享的数据集合（白名单）",
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                color = scheme.onSurfaceVariant,
              )
              Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                collections.forEach { col ->
                  val active = col.name in selectedCollections
                  Surface(
                    shape = CircleShape,
                    color = if (active) scheme.primaryContainer else scheme.surfaceContainer,
                    modifier = Modifier
                      .clip(CircleShape)
                      .clickable(enabled = busyAction == null) {
                        selectedCollections = if (active) selectedCollections - col.name else selectedCollections + col.name
                      },
                  ) {
                    Text(
                      text = col.displayTitle,
                      style = MaterialTheme.typography.labelMedium,
                      fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                      color = if (active) scheme.primary else scheme.onSurfaceVariant,
                      modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                    )
                  }
                }
              }
            }
          }

          // Primary Publish & Secondary Actions
          Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Button(
              onClick = {
                scope.launch {
                  busyAction = "publish"
                  errorBanner = null
                  feedbackBanner = null
                  runCatching {
                    spacesAccess.publishSpaceShare(
                      profile = profile,
                      appId = space.id,
                      input = SpaceSharePublishRequest(
                        spaceMode = spaceMode,
                        accessPolicy = effectivePolicy(),
                        allowGuestSandboxPlay = allowGuestSandboxPlay,
                        allowRemix = allowRemix,
                        includeRealRecords = includeRealRecords,
                        publicCollections = selectedCollections.sorted(),
                        appSlug = if (binding == null) customSlug.trim().ifEmpty { null } else null,
                      ),
                    )
                  }.onSuccess { published ->
                    reloadStatus()
                    feedbackBanner = "已发布到 ${published.shareUrl}（v${published.snapshotRevision}）"
                  }.onFailure { err ->
                    errorBanner = err.message ?: "发布失败"
                  }
                  busyAction = null
                }
              },
              enabled = busyAction == null && hostedConnected,
              modifier = Modifier.fillMaxWidth().heightIn(min = XopcDesignTokens.ButtonHeightMd),
            ) {
              Text(
                when {
                  busyAction == "publish" -> "发布中…"
                  binding == null -> "发布到 *.xopc.space"
                  else -> "推送更新版本"
                },
              )
            }

            if (binding != null) {
              Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Surface(
                  shape = themedCorners(XopcDesignTokens.RadiusSm),
                  color = scheme.surfaceContainer,
                  modifier = Modifier
                    .weight(1f)
                    .heightIn(min = XopcDesignTokens.ButtonHeightSm)
                    .clip(themedCorners(XopcDesignTokens.RadiusSm))
                    .clickable(enabled = busyAction == null) {
                      scope.launch {
                        busyAction = "policy"
                        errorBanner = null
                        feedbackBanner = null
                        runCatching {
                          spacesAccess.updateSpaceSharePolicy(
                            profile = profile,
                            appId = space.id,
                            patch = SpaceSharePolicyPatch(
                              spaceMode = spaceMode,
                              accessPolicy = effectivePolicy(),
                              allowedCollections = selectedCollections.sorted(),
                            ),
                          )
                        }.onSuccess {
                          reloadStatus()
                          feedbackBanner = "分享模式与权限设置已实时生效"
                        }.onFailure { err ->
                          errorBanner = err.message ?: "更新权限失败"
                        }
                        busyAction = null
                      }
                    },
                ) {
                  Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(vertical = 9.dp)) {
                    Text(
                      text = if (busyAction == "policy") "保存中…" else "保存权限设置",
                      style = MaterialTheme.typography.labelMedium,
                      fontWeight = FontWeight.SemiBold,
                      color = scheme.onSurface,
                    )
                  }
                }

                Surface(
                  shape = themedCorners(XopcDesignTokens.RadiusSm),
                  color = scheme.errorContainer,
                  modifier = Modifier
                    .weight(1f)
                    .heightIn(min = XopcDesignTokens.ButtonHeightSm)
                    .clip(themedCorners(XopcDesignTokens.RadiusSm))
                    .clickable(enabled = busyAction == null) { showRevokeConfirm = true },
                ) {
                  Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(vertical = 9.dp)) {
                    Text(
                      text = if (busyAction == "revoke") "撤销中…" else "撤销下线",
                      style = MaterialTheme.typography.labelMedium,
                      fontWeight = FontWeight.SemiBold,
                      color = scheme.onErrorContainer,
                    )
                  }
                }
              }
            }
          }

          if (binding?.spaceMeta?.spaceMode == SpaceShareMode.Collaborative) {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
              Text(
                text = "多人协作数据同步",
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                color = scheme.onSurfaceVariant,
              )
              Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                listOf(false to "拉取至审核收件箱", true to "双向同步").forEach { (pushOwner, label) ->
                  val actionKey = if (pushOwner) "push" else "sync"
                  Surface(
                    shape = CircleShape,
                    color = if (!pushOwner) scheme.primaryContainer else scheme.surfaceContainer,
                    modifier = Modifier
                      .weight(1f)
                      .heightIn(min = XopcDesignTokens.ButtonHeightSm)
                      .clip(CircleShape)
                      .clickable(enabled = busyAction == null) {
                        scope.launch {
                          busyAction = actionKey
                          errorBanner = null
                          feedbackBanner = null
                          runCatching {
                            spacesAccess.syncSpaceShareCollabRecords(
                              profile = profile,
                              appId = space.id,
                              reviewMode = "inbox",
                              pushOwnerRecords = pushOwner,
                            )
                          }.onSuccess { res ->
                            feedbackBanner = "同步完成：拉取 ${res.pulled} 条，新增 ${res.imported} 条待审核（收件箱 ${res.pendingInboxCount} 条）"
                          }.onFailure { err ->
                            errorBanner = err.message ?: "同步失败"
                          }
                          busyAction = null
                        }
                      },
                  ) {
                    Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(vertical = 8.dp)) {
                      Text(
                        text = if (busyAction == actionKey) "同步中…" else label,
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.SemiBold,
                        color = if (!pushOwner) scheme.primary else scheme.onSurface,
                      )
                    }
                  }
                }
              }
            }

            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
              Text(
                text = "受邀协作者管理",
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                color = scheme.onSurfaceVariant,
              )
              Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                OutlinedTextField(
                  value = inviteEmail,
                  onValueChange = { inviteEmail = it },
                  placeholder = { Text("teammate@example.com") },
                  singleLine = true,
                  modifier = Modifier.weight(1f),
                )
                Box {
                  Surface(
                    shape = themedCorners(XopcDesignTokens.RadiusSm),
                    color = scheme.surfaceContainer,
                    modifier = Modifier
                      .heightIn(min = XopcDesignTokens.ButtonHeightMd)
                      .clip(themedCorners(XopcDesignTokens.RadiusSm))
                      .clickable { roleMenuOpen = true },
                  ) {
                    Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(horizontal = 10.dp)) {
                      Text(inviteRole.label, style = MaterialTheme.typography.labelMedium)
                    }
                  }
                  DropdownMenu(expanded = roleMenuOpen, onDismissRequest = { roleMenuOpen = false }) {
                    SpaceShareCollaboratorRole.entries.forEach { role ->
                      DropdownMenuItem(
                        text = { Text(role.label) },
                        onClick = {
                          inviteRole = role
                          roleMenuOpen = false
                        },
                      )
                    }
                  }
                }
                Button(
                  enabled = busyAction == null && inviteEmail.trim().isNotEmpty(),
                  onClick = {
                    val email = inviteEmail.trim().lowercase()
                    if (!SpaceShareUrlNormalizer.isValidCollaboratorEmail(email)) {
                      errorBanner = "请输入有效的邮箱地址"
                      return@Button
                    }
                    scope.launch {
                      busyAction = "invite"
                      errorBanner = null
                      feedbackBanner = null
                      runCatching {
                        spacesAccess.inviteSpaceShareCollaborator(profile, space.id, email, inviteRole)
                      }.onSuccess { res ->
                        inviteEmail = ""
                        lastInviteUrl = res.inviteUrl
                        reloadStatus()
                        feedbackBanner = "已邀请 $email，可复制专属邀请链接发送"
                      }.onFailure { err ->
                        errorBanner = err.message ?: "邀请失败"
                      }
                      busyAction = null
                    }
                  },
                ) { Text("邀请") }
              }

              lastInviteUrl?.let { url ->
                Surface(
                  shape = themedCorners(XopcDesignTokens.RadiusSm),
                  color = scheme.primaryContainer,
                ) {
                  Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                  ) {
                    Text(
                      text = url,
                      style = MaterialTheme.typography.labelSmall,
                      fontFamily = FontFamily.Monospace,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                      modifier = Modifier.weight(1f),
                    )
                    Text(
                      text = "复制邀请链",
                      style = MaterialTheme.typography.labelSmall,
                      fontWeight = FontWeight.SemiBold,
                      color = scheme.primary,
                      modifier = Modifier.clickable {
                        copyToClipboard("xopc-space-invite", url, "已复制专属邀请链接")
                      },
                    )
                  }
                }
              }

              if (collaborators.isEmpty()) {
                Text(
                  text = "暂无受邀成员。若设为「仅受邀邮箱」，添加成员后即可通过邀请链接加入。",
                  style = MaterialTheme.typography.bodySmall,
                  color = scheme.onSurfaceVariant,
                )
              } else {
                Surface(
                  shape = themedCorners(XopcDesignTokens.RadiusMd),
                  color = scheme.surfaceContainerLow,
                ) {
                  Column(Modifier.fillMaxWidth()) {
                    collaborators.forEachIndexed { idx, collab ->
                      Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                      ) {
                        Text(
                          text = collab.email,
                          style = MaterialTheme.typography.bodySmall,
                          maxLines = 1,
                          overflow = TextOverflow.Ellipsis,
                          modifier = Modifier.weight(1f),
                        )
                        Text(
                          text = collab.role.label,
                          style = MaterialTheme.typography.labelSmall,
                          color = scheme.onSurfaceVariant,
                        )
                        Text(
                          text = "移除",
                          style = MaterialTheme.typography.labelSmall,
                          fontWeight = FontWeight.Medium,
                          color = scheme.error,
                          modifier = Modifier.clickable(enabled = busyAction == null) {
                            scope.launch {
                              busyAction = "rm:${collab.email}"
                              runCatching {
                                spacesAccess.revokeSpaceShareCollaborator(profile, space.id, collab.email)
                              }.onSuccess { reloadStatus() }
                                .onFailure { errorBanner = it.message ?: "移除失败" }
                              busyAction = null
                            }
                          },
                        )
                      }
                      if (idx < collaborators.lastIndex) {
                        HorizontalDivider(modifier = Modifier.padding(start = 14.dp))
                      }
                    }
                  }
                }
              }
            }
          }
        }

        Spacer(Modifier.height(4.dp))
      }
    }
  }

  if (showRevokeConfirm) {
    AlertDialog(
      onDismissRequest = { showRevokeConfirm = false },
      title = { Text("撤销云端分享？") },
      text = { Text("撤销后 *.xopc.space 公网链接将立即失效，不影响本地 Space 数据。") },
      confirmButton = {
        Button(
          onClick = {
            showRevokeConfirm = false
            scope.launch {
              busyAction = "revoke"
              errorBanner = null
              feedbackBanner = null
              runCatching { spacesAccess.revokeSpaceShare(profile, space.id) }
                .onSuccess {
                  lastInviteUrl = null
                  reloadStatus()
                  feedbackBanner = "已撤销分享链接，公网访问已立即下线"
                }
                .onFailure { errorBanner = it.message ?: "撤销失败" }
              busyAction = null
            }
          },
        ) { Text("撤销下线") }
      },
      dismissButton = {
        TextButton(onClick = { showRevokeConfirm = false }) { Text("取消") }
      },
    )
  }
}

@Composable
private fun PublishedLinkCard(
  binding: SpaceShareBinding,
  onCopy: () -> Unit,
  onShare: () -> Unit,
  onOpen: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  Surface(
    shape = themedCorners(XopcDesignTokens.RadiusMd),
    color = scheme.surfaceContainerLow,
  ) {
    Column(
      modifier = Modifier.fillMaxWidth().padding(14.dp),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Text(
        text = binding.shareUrl,
        style = MaterialTheme.typography.bodySmall,
        fontFamily = FontFamily.Monospace,
        fontWeight = FontWeight.Medium,
        color = scheme.primary,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
      )
      Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("v${binding.snapshotRevision}", style = MaterialTheme.typography.labelSmall, color = scheme.onSurfaceVariant)
        Text(
          if (binding.spaceMeta?.spaceMode == SpaceShareMode.Collaborative) "多人实时协作" else "只读快照",
          style = MaterialTheme.typography.labelSmall,
          color = scheme.onSurfaceVariant,
        )
        Text("访问 ${binding.viewCount}", style = MaterialTheme.typography.labelSmall, color = scheme.onSurfaceVariant)
      }
      Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        listOf(
          Triple("复制链接", scheme.surfaceContainer, onCopy),
          Triple("分享", scheme.surfaceContainer, onShare),
          Triple("打开", scheme.primaryContainer, onOpen),
        ).forEachIndexed { idx, (label, bg, action) ->
          Surface(
            shape = CircleShape,
            color = bg,
            modifier = Modifier
              .weight(1f)
              .heightIn(min = XopcDesignTokens.ButtonHeightSm)
              .clip(CircleShape)
              .clickable(onClick = action),
          ) {
            Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(vertical = 8.dp)) {
              Text(
                text = label,
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                color = if (idx == 2) scheme.primary else scheme.onSurface,
              )
            }
          }
        }
      }
    }
  }
}

@Composable
private fun ShareToggleRow(
  label: String,
  checked: Boolean,
  onCheckedChange: (Boolean) -> Unit,
) {
  Row(
    modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 6.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Text(
      text = label,
      style = MaterialTheme.typography.bodyMedium,
      modifier = Modifier.weight(1f),
    )
    XopcSwitch(checked = checked, onCheckedChange = onCheckedChange)
  }
}
