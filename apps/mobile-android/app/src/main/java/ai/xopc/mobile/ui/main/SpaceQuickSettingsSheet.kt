package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.GatewayProfile
import ai.xopc.mobile.gateway.SpaceAccentPreset
import ai.xopc.mobile.gateway.SpaceQuickSettingsPatch
import ai.xopc.mobile.gateway.SpaceReleaseSummary
import ai.xopc.mobile.gateway.SpaceSummary
import ai.xopc.mobile.gateway.SpacesAccess
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import androidx.annotation.DrawableRes
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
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
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

private val SPACE_ICON_CHOICES = listOf("✨", "☕️", "💧", "💳", "🔥", "📚", "✈️", "☀️", "🥗", "🌙", "🧠", "🐾")

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SpaceQuickSettingsSheet(
  space: SpaceSummary,
  profile: GatewayProfile,
  spacesAccess: SpacesAccess,
  isPinnedToBottomBar: Boolean,
  onToggleBottomPin: (() -> Unit)?,
  onEditBottomTabs: (() -> Unit)?,
  onRefine: () -> Unit,
  onOpenHub: () -> Unit,
  onAppearanceApplied: (SpaceSummary) -> Unit,
  onRolledBack: (SpaceSummary) -> Unit,
  onSeedCleared: () -> Unit,
  onClose: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val statusColors = LocalStatusColors.current
  val scope = rememberCoroutineScope()

  var editedName by remember(space.id) { mutableStateOf(space.name) }
  var selectedIcon by remember(space.id) { mutableStateOf(space.icon ?: "✨") }
  var selectedAccent by remember(space.id) { mutableStateOf(SpaceAccentPreset.fromWireValue(space.accentPreset)) }
  var iconMenuOpen by remember { mutableStateOf(false) }
  var releases by remember(space.id) { mutableStateOf<List<SpaceReleaseSummary>>(emptyList()) }
  var permissions by remember(space.id) { mutableStateOf<List<String>>(emptyList()) }
  var loadingDetail by remember(space.id) { mutableStateOf(true) }
  var saving by remember { mutableStateOf(false) }
  var statusBanner by remember { mutableStateOf<String?>(null) }
  var errorMessage by remember { mutableStateOf<String?>(null) }
  var showShareSheet by remember(space.id) { mutableStateOf(false) }

  LaunchedEffect(space.id) {
    loadingDetail = true
    runCatching { spacesAccess.fetchSpaceDetailWithReleases(profile, space.id) }
      .onSuccess { detail ->
        releases = detail.releases
        permissions = detail.permissions
      }
    loadingDetail = false
  }

  fun saveAppearance(name: String? = null, icon: String? = null, accent: SpaceAccentPreset? = null) {
    scope.launch {
      saving = true
      errorMessage = null
      runCatching {
        spacesAccess.updateSpaceQuickSettings(
          profile = profile,
          appId = space.id,
          patch = SpaceQuickSettingsPatch(name = name, icon = icon, accentPreset = accent),
        )
      }.onSuccess { updated ->
        statusBanner = "已即时生效"
        onAppearanceApplied(updated)
      }.onFailure { err ->
        errorMessage = err.message ?: "保存设置失败"
      }
      saving = false
    }
  }

  fun clearSeedData() {
    scope.launch {
      saving = true
      errorMessage = null
      runCatching { spacesAccess.clearSpaceSeedRecords(profile, space.id) }
        .onSuccess { res ->
          statusBanner = "已清空 ${res.clearedCount} 条示例数据"
          onSeedCleared()
        }
        .onFailure { err ->
          errorMessage = err.message ?: "清空示例数据失败"
        }
      saving = false
    }
  }

  fun rollback(releaseId: String) {
    scope.launch {
      saving = true
      errorMessage = null
      runCatching { spacesAccess.rollbackSpace(profile, space.id, releaseId) }
        .onSuccess { updated ->
          onRolledBack(updated)
          onClose()
        }
        .onFailure { err ->
          errorMessage = err.message ?: "切换版本失败"
        }
      saving = false
    }
  }

  XopcBottomSheet(
    preset = XopcSheetPreset.Large,
    onDismissRequest = onClose,
  ) {
    Column(Modifier.fillMaxWidth().navigationBarsPadding()) {
      XopcSheetHeader(
        title = "应用设置",
        subtitle = space.activeVersion?.let { "版本 v$it · 本地离线可用" } ?: "本地离线可用",
        closeTag = "space-quick-settings-close",
        onClose = onClose,
      )

      Column(
        modifier = Modifier
          .fillMaxWidth()
          .weight(1f, fill = false)
          .verticalScroll(rememberScrollState())
          .padding(horizontal = XopcDesignTokens.SheetPaddingX)
          .padding(top = 8.dp, bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(18.dp),
      ) {
        if (errorMessage != null) {
          XopcInlineBanner(message = errorMessage!!, tone = XopcBannerTone.Danger)
        } else if (statusBanner != null) {
          XopcInlineBanner(message = statusBanner!!, tone = XopcBannerTone.Success)
        }

        // Identity & Instant Rename / Icon
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
          Text(
            text = "名称与图标（即时生效）",
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.SemiBold,
            color = scheme.onSurfaceVariant,
          )
          Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            Box {
              Box(
                modifier = Modifier
                  .size(48.dp)
                  .clip(RoundedCornerShape(14.dp))
                  .background(scheme.primaryContainer)
                  .clickable(enabled = !saving) { iconMenuOpen = true },
                contentAlignment = Alignment.Center,
              ) {
                Text(selectedIcon, fontSize = 22.sp)
              }
              DropdownMenu(expanded = iconMenuOpen, onDismissRequest = { iconMenuOpen = false }) {
                SPACE_ICON_CHOICES.forEach { emoji ->
                  DropdownMenuItem(
                    text = { Text(emoji, fontSize = 20.sp) },
                    onClick = {
                      iconMenuOpen = false
                      selectedIcon = emoji
                      saveAppearance(icon = emoji)
                    },
                  )
                }
              }
            }

            OutlinedTextField(
              value = editedName,
              onValueChange = { editedName = it },
              placeholder = { Text("应用名称") },
              singleLine = true,
              modifier = Modifier.weight(1f),
            )

            Button(
              onClick = { saveAppearance(name = editedName.trim()) },
              enabled = !saving && editedName.trim().isNotEmpty(),
            ) {
              Text("保存")
            }
          }
        }

        // Instant Accent Theme Preset
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
          Text(
            text = "外观强调色（0 延迟切换）",
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.SemiBold,
            color = scheme.onSurfaceVariant,
          )
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            SpaceAccentPreset.entries.forEach { preset ->
              val active = selectedAccent == preset
              Surface(
                shape = CircleShape,
                color = if (active) scheme.primaryContainer else scheme.surfaceContainer,
                modifier = Modifier
                  .weight(1f)
                  .heightIn(min = XopcDesignTokens.ButtonHeightSm)
                  .clip(CircleShape)
                  .clickable(enabled = !saving) {
                    selectedAccent = preset
                    saveAppearance(accent = preset)
                  },
              ) {
                Box(contentAlignment = Alignment.Center, modifier = Modifier.padding(vertical = 8.dp)) {
                  Text(
                    text = preset.label,
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                    color = if (active) scheme.primary else scheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                  )
                }
              }
            }
          }
        }

        // App Actions & Navigation
        Surface(
          shape = themedCorners(XopcDesignTokens.RadiusMd),
          color = scheme.surfaceContainerLow,
        ) {
          Column(Modifier.fillMaxWidth()) {
            SpaceSettingsActionRow(
              iconRes = R.drawable.more_share,
              title = "云端分享 (*.xopc.space)",
              value = "发布与协作",
              modifier = Modifier.testTag("space-settings-share"),
              onClick = { showShareSheet = true },
            )
            HorizontalDivider(modifier = Modifier.padding(start = 48.dp))

            SpaceSettingsActionRow(
              iconRes = R.drawable.action_capabilities,
              title = "微调这个应用",
              value = null,
              modifier = Modifier.testTag("space-settings-refine"),
              onClick = {
                onClose()
                onRefine()
              },
            )
            HorizontalDivider(modifier = Modifier.padding(start = 48.dp))

            if (onToggleBottomPin != null) {
              SpaceSettingsActionRow(
                iconRes = R.drawable.action_pin,
                title = if (isPinnedToBottomBar) "取消底栏固定" else "固定到底部导航栏",
                value = if (isPinnedToBottomBar) "已固定" else "未固定",
                modifier = Modifier.testTag("space-settings-toggle-pin"),
                onClick = {
                  onClose()
                  onToggleBottomPin()
                },
              )
              HorizontalDivider(modifier = Modifier.padding(start = 48.dp))
            }

            if (onEditBottomTabs != null) {
              SpaceSettingsActionRow(
                iconRes = R.drawable.action_task_list,
                title = "编辑底部导航",
                value = null,
                modifier = Modifier.testTag("space-settings-edit-tabs"),
                onClick = {
                  onClose()
                  onEditBottomTabs()
                },
              )
              HorizontalDivider(modifier = Modifier.padding(start = 48.dp))
            }

            if ((space.seedRecordCount ?: 0) > 0) {
              SpaceSettingsActionRow(
                iconRes = R.drawable.action_delete,
                title = "一键清空示例数据",
                value = "${space.seedRecordCount ?: 0} 条示例",
                modifier = Modifier.testTag("space-settings-clear-seed"),
                onClick = { clearSeedData() },
              )
              HorizontalDivider(modifier = Modifier.padding(start = 48.dp))
            }

            SpaceSettingsActionRow(
              iconRes = R.drawable.action_folder,
              title = "管理全部应用",
              value = null,
              modifier = Modifier.testTag("space-settings-open-hub"),
              onClick = {
                onClose()
                onOpenHub()
              },
            )
          }
        }

        // Version History & 1-Tap Rollback
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Text(
            text = "历史版本与回滚",
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.SemiBold,
            color = scheme.onSurfaceVariant,
          )
          when {
            loadingDetail -> XopcListSkeleton(rows = 2)
            releases.isEmpty() -> Text(
              text = "当前为首个已发布版本",
              style = MaterialTheme.typography.bodySmall,
              color = scheme.onSurfaceVariant,
            )
            else -> Surface(
              shape = themedCorners(XopcDesignTokens.RadiusMd),
              color = scheme.surfaceContainerLow,
            ) {
              val visible = releases.take(5)
              Column(Modifier.fillMaxWidth()) {
                visible.forEachIndexed { idx, rel ->
                  Row(
                    modifier = Modifier
                      .fillMaxWidth()
                      .padding(horizontal = 14.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                  ) {
                    Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                      Text(
                        text = "版本 v${rel.version}",
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.Medium,
                        color = scheme.onSurface,
                      )
                      Text(
                        text = if (rel.isActive) "当前运行中" else "可一键回滚",
                        style = MaterialTheme.typography.labelSmall,
                        color = if (rel.isActive) statusColors.success else scheme.onSurfaceVariant,
                      )
                    }
                    if (!rel.isActive && rel.healthStatus == "healthy") {
                      Surface(
                        shape = CircleShape,
                        color = scheme.primaryContainer,
                        modifier = Modifier
                          .clip(CircleShape)
                          .clickable(enabled = !saving) { rollback(rel.id) },
                      ) {
                        Text(
                          text = "切回此版",
                          style = MaterialTheme.typography.labelMedium,
                          fontWeight = FontWeight.SemiBold,
                          color = scheme.primary,
                          modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                        )
                      }
                    }
                  }
                  if (idx < visible.lastIndex) {
                    HorizontalDivider(modifier = Modifier.padding(start = 14.dp))
                  }
                }
              }
            }
          }
        }

        if (permissions.isNotEmpty()) {
          Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
              text = "已声明权限",
              style = MaterialTheme.typography.labelMedium,
              fontWeight = FontWeight.SemiBold,
              color = scheme.onSurfaceVariant,
            )
            Text(
              text = permissions.joinToString(" · "),
              style = MaterialTheme.typography.bodySmall,
              color = scheme.onSurfaceVariant,
            )
          }
        }

        Spacer(Modifier.height(4.dp))
      }
    }
  }

  if (showShareSheet) {
    SpaceShareSheet(
      space = space,
      profile = profile,
      spacesAccess = spacesAccess,
      onClose = { showShareSheet = false },
    )
  }
}

@Composable
private fun SpaceSettingsActionRow(
  @DrawableRes iconRes: Int,
  title: String,
  value: String?,
  modifier: Modifier = Modifier,
  onClick: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  Row(
    modifier = modifier
      .fillMaxWidth()
      .heightIn(min = XopcDesignTokens.ButtonHeightLg)
      .clickable(onClick = onClick)
      .padding(horizontal = 14.dp, vertical = 10.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Icon(
      painter = painterResource(iconRes),
      contentDescription = null,
      modifier = Modifier.size(18.dp),
      tint = scheme.primary,
    )
    Text(
      text = title,
      style = MaterialTheme.typography.bodyMedium,
      color = scheme.onSurface,
      modifier = Modifier.weight(1f),
    )
    if (value != null) {
      Text(
        text = value,
        style = MaterialTheme.typography.labelSmall,
        color = scheme.onSurfaceVariant,
      )
    }
    Icon(
      painter = painterResource(R.drawable.action_chevron_right),
      contentDescription = null,
      modifier = Modifier.size(14.dp),
      tint = scheme.onSurfaceVariant,
    )
  }
}
