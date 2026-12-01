package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ReplaceableMobileTab
import ai.xopc.mobile.gateway.SpaceScheduleResolver
import ai.xopc.mobile.gateway.SpaceSummary
import ai.xopc.mobile.gateway.SpacesLayout
import android.graphics.Bitmap
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun BottomTabEditorSheet(
  spaces: List<SpaceSummary>,
  layout: SpacesLayout,
  personalName: String?,
  personalAvatar: Bitmap?,
  personalAppearance: String,
  request: BottomTabEditorRequest,
  onDismiss: () -> Unit,
  onApplyLayout: suspend (SpacesLayout) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val scope = rememberCoroutineScope()
  val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = false)

  val installedSpaces = remember(spaces) { spaces.filter { it.enabled && it.installationState == "installed" } }
  val installedIds = remember(spaces) { BottomTabLayoutEditor.installedExtensionIds(spaces) }
  val resolved = remember(layout, installedIds) {
    SpaceScheduleResolver.resolveMobileTabLayout(layout = layout, installedExtensionIds = installedIds)
  }
  val spaceLabels = remember(spaces) { spaces.associate { it.extensionId to it.name } }
  val activePinnedEntries = remember(layout, installedIds) {
    layout.mobilePins.sortedBy { it.slot }.filter { it.extensionId in installedIds }
  }

  var selectedTab by remember(request.id) {
    val initial = request.initialSelectedTab?.takeIf { it != MobileTab.Ada && it in resolved.visibleBottomTabs }
      ?: if (request.pendingExtensionId != null && activePinnedEntries.size >= BottomTabLayoutEditor.MAX_PINNED_SPACES) {
        activePinnedEntries.lastOrNull()?.let { MobileTab.PinnedSpace(it.extensionId) }
      } else null
    mutableStateOf<MobileTab?>(initial)
  }
  var pendingPinSpaceId by remember(request.id) {
    val pending = request.pendingExtensionId?.takeIf { id ->
      activePinnedEntries.none { it.extensionId == id } && activePinnedEntries.size >= BottomTabLayoutEditor.MAX_PINNED_SPACES
    }
    mutableStateOf(pending)
  }
  var statusBanner by remember(request.id) { mutableStateOf<String?>(null) }
  var undoLayout by remember(request.id) { mutableStateOf<SpacesLayout?>(null) }
  var undoMessage by remember(request.id) { mutableStateOf<String?>(null) }
  var errorMessage by remember(request.id) { mutableStateOf<String?>(null) }
  var saving by remember(request.id) { mutableStateOf(false) }

  val adaLabel = personalName?.trim()?.takeIf { it.isNotEmpty() } ?: "Ada"
  val hasCustomization = layout.mobilePins.isNotEmpty() || layout.replacedMobileTabs.isNotEmpty()

  fun nativeLabel(tab: ReplaceableMobileTab): String = when (tab) {
    ReplaceableMobileTab.Conversations -> "对话"
    ReplaceableMobileTab.Workbench -> "工作台"
    ReplaceableMobileTab.Notes -> "笔记"
    ReplaceableMobileTab.Library -> "资料库"
  }

  fun tabLabel(tab: MobileTab): String = when (tab) {
    MobileTab.Ada -> adaLabel
    MobileTab.Conversations -> "对话"
    MobileTab.Workbench -> "工作台"
    MobileTab.Notes -> "笔记"
    MobileTab.Library -> "资料库"
    is MobileTab.PinnedSpace -> spaceLabels[tab.spaceId] ?: tab.spaceId
  }

  fun commit(nextLayout: SpacesLayout, summary: String?) {
    val previous = layout
    errorMessage = null
    statusBanner = null
    saving = true
    scope.launch {
      try {
        onApplyLayout(nextLayout)
        if (summary != null) {
          undoLayout = previous
          undoMessage = summary
        }
      } catch (e: Throwable) {
        errorMessage = e.message ?: "更新底栏失败"
      }
      saving = false
    }
  }

  ModalBottomSheet(
    onDismissRequest = onDismiss,
    sheetState = sheetState,
    containerColor = scheme.background,
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .navigationBarsPadding()
        .verticalScroll(rememberScrollState())
        .padding(horizontal = 16.dp)
        .padding(bottom = 24.dp),
      verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        if (hasCustomization) {
          TextButton(
            onClick = { commit(BottomTabLayoutEditor.resetToDefault(layout), "已恢复默认底部导航") },
            enabled = !saving,
            modifier = Modifier.testTag("bottom-tab-editor-reset"),
          ) { Text("重置") }
        } else {
          Spacer(Modifier.size(48.dp, 1.dp))
        }
        Text(
          text = "编辑底部导航",
          style = MaterialTheme.typography.titleMedium,
          fontWeight = FontWeight.SemiBold,
          modifier = Modifier.weight(1f),
          textAlign = androidx.compose.ui.text.style.TextAlign.Center,
        )
        TextButton(
          onClick = onDismiss,
          modifier = Modifier.testTag("bottom-tab-editor-done"),
        ) { Text("完成", fontWeight = FontWeight.SemiBold) }
      }

      if (errorMessage != null) {
        Surface(shape = RoundedCornerShape(12.dp), color = scheme.errorContainer) {
          Text(
            errorMessage!!,
            style = MaterialTheme.typography.bodySmall,
            color = scheme.onErrorContainer,
            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 9.dp),
          )
        }
      } else if (undoMessage != null && undoLayout != null) {
        Surface(
          shape = RoundedCornerShape(12.dp),
          color = scheme.surface,
          border = BorderStroke(0.5.dp, scheme.outlineVariant),
        ) {
          Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(undoMessage!!, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
            TextButton(
              onClick = {
                val prev = undoLayout!!
                undoLayout = null
                undoMessage = null
                commit(prev, null)
              },
              enabled = !saving,
            ) { Text("撤销") }
          }
        }
      }

      // Live 5-slot preview pill
      Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
          Text(
            "当前底部导航（点选槽位替换）",
            style = MaterialTheme.typography.labelMedium,
            color = scheme.onSurfaceVariant,
            modifier = Modifier.weight(1f),
          )
          Text(
            "${activePinnedEntries.size}/${BottomTabLayoutEditor.MAX_PINNED_SPACES}",
            style = MaterialTheme.typography.labelSmall,
            color = scheme.onSurfaceVariant,
          )
        }

        Surface(
          shape = CircleShape,
          color = scheme.surface,
          border = BorderStroke(0.75.dp, scheme.outlineVariant),
          modifier = Modifier.fillMaxWidth().testTag("bottom-tab-editor-preview"),
        ) {
          Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            resolved.visibleBottomTabs.forEach { tab ->
              val isAda = tab == MobileTab.Ada
              val isSelected = selectedTab == tab
              val label = tabLabel(tab)
              Box(
                modifier = Modifier.weight(1f),
                contentAlignment = Alignment.TopEnd,
              ) {
                Box(
                  modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(min = 48.dp)
                    .clip(CircleShape)
                    .background(if (isSelected) scheme.primaryContainer else Color.Transparent)
                    .then(if (isSelected) Modifier.border(1.5.dp, scheme.primary, CircleShape) else Modifier)
                    .clickable {
                      if (isAda) {
                        statusBanner = "Ada 永久锁定在第 1 位"
                      } else {
                        statusBanner = null
                        selectedTab = if (selectedTab == tab) null else tab
                      }
                    }
                    .padding(horizontal = 2.dp, vertical = 4.dp),
                  contentAlignment = Alignment.Center,
                ) {
                  Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(2.dp)) {
                    EditorSlotIcon(tab, label, isSelected, personalAvatar, personalAppearance)
                    Text(
                      label,
                      fontSize = 10.sp,
                      lineHeight = 12.sp,
                      fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                      color = when {
                        isAda -> scheme.onSurfaceVariant.copy(alpha = 0.65f)
                        isSelected -> scheme.primary
                        else -> scheme.onSurface
                      },
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                    )
                  }
                }
                if (tab is MobileTab.PinnedSpace) {
                  Box(
                    modifier = Modifier
                      .offset(x = (-2).dp, y = (-2).dp)
                      .size(16.dp)
                      .clip(CircleShape)
                      .background(scheme.onSurfaceVariant.copy(alpha = 0.85f))
                      .clickable(enabled = !saving) {
                        val next = BottomTabLayoutEditor.unpinSpace(layout, tab.spaceId)
                        if (selectedTab == tab) selectedTab = null
                        pendingPinSpaceId = null
                        commit(next, "已取消固定「$label」")
                      },
                    contentAlignment = Alignment.Center,
                  ) {
                    Text("×", fontSize = 10.sp, color = scheme.surface, fontWeight = FontWeight.Bold)
                  }
                }
              }
            }
          }
        }

        Row(
          modifier = Modifier.fillMaxWidth(),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          val hintText = statusBanner ?: selectedTab?.let { sel ->
            val name = tabLabel(sel)
            if (sel is MobileTab.PinnedSpace) "已选中「$name」：点下方应用替换，或点 × 移除"
            else "已选中「$name」：点下方应用或入口将直接替换此槽位"
          } ?: "Ada 锁定第 1 位；最多固定 2 个应用，被替换入口自动移至侧栏顶部"
          Text(hintText, style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant, modifier = Modifier.weight(1f))
          if (activePinnedEntries.size == 2) {
            Surface(
              shape = CircleShape,
              color = scheme.primaryContainer,
              modifier = Modifier
                .clip(CircleShape)
                .clickable(enabled = !saving) {
                  commit(BottomTabLayoutEditor.swapPinnedSpaces(layout), "已互换两个应用的位置")
                }
                .testTag("bottom-tab-editor-swap"),
            ) {
              Text(
                "⇄ 互换顺序",
                style = MaterialTheme.typography.labelSmall,
                fontWeight = FontWeight.SemiBold,
                color = scheme.primary,
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
              )
            }
          }
        }
      }

      // Full slot prompt
      val pendingSpace = pendingPinSpaceId?.let { id -> installedSpaces.firstOrNull { it.extensionId == id } }
      if (pendingSpace != null) {
        Surface(shape = RoundedCornerShape(14.dp), color = scheme.primaryContainer.copy(alpha = 0.7f)) {
          Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
              "底栏已满 2 个应用，选择要替换为「${pendingSpace.name}」的位置：",
              style = MaterialTheme.typography.labelMedium,
              color = scheme.onPrimaryContainer,
            )
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
              activePinnedEntries.forEach { entry ->
                val existingName = spaceLabels[entry.extensionId] ?: entry.extensionId
                Surface(
                  shape = RoundedCornerShape(10.dp),
                  color = scheme.primary,
                  modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(10.dp))
                    .clickable(enabled = !saving) {
                      val next = BottomTabLayoutEditor.pinSpace(layout, pendingSpace.extensionId, targetSlot = entry.slot)
                      pendingPinSpaceId = null
                      selectedTab = MobileTab.PinnedSpace(pendingSpace.extensionId)
                      commit(next, "已用「${pendingSpace.name}」替换「$existingName」")
                    },
                ) {
                  Text(
                    "替换「$existingName」",
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.SemiBold,
                    color = scheme.onPrimary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
                  )
                }
              }
            }
          }
        }
      }

      // Relocated native tabs section
      if (resolved.relocatedCoreTabs.isNotEmpty()) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Text("已移入侧栏的原生入口", style = MaterialTheme.typography.labelMedium, color = scheme.onSurfaceVariant)
          Surface(
            shape = RoundedCornerShape(16.dp),
            color = scheme.surface,
            border = BorderStroke(0.5.dp, scheme.outlineVariant),
          ) {
            Column(Modifier.fillMaxWidth()) {
              resolved.relocatedCoreTabs.forEachIndexed { index, nativeTab ->
                val selectedNative = selectedTab?.let(BottomTabLayoutEditor::replaceableTab)
                val actionLabel = if (selectedNative != null) "替换「${nativeLabel(selectedNative)}」" else "放回底栏"
                Row(
                  modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                  Box(
                    modifier = Modifier.size(30.dp).clip(RoundedCornerShape(8.dp)).background(scheme.surfaceVariant),
                    contentAlignment = Alignment.Center,
                  ) {
                    NativeTabIcon(nativeTab, scheme.onSurfaceVariant)
                  }
                  Column(Modifier.weight(1f)) {
                    Text(nativeLabel(nativeTab), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                    Text(
                      if (selectedNative != null) "将与「${nativeLabel(selectedNative)}」互换位置" else "当前在侧栏顶部「快捷入口」",
                      style = MaterialTheme.typography.labelSmall,
                      color = scheme.onSurfaceVariant,
                    )
                  }
                  Surface(
                    shape = CircleShape,
                    color = scheme.primaryContainer,
                    modifier = Modifier.clip(CircleShape).clickable(enabled = !saving) {
                      val next = BottomTabLayoutEditor.restoreRelocatedNativeTab(layout, nativeTab, selectedNative)
                      selectedTab = null
                      commit(next, "已将「${nativeLabel(nativeTab)}」放回底栏")
                    },
                  ) {
                    Text(
                      actionLabel,
                      style = MaterialTheme.typography.labelSmall,
                      fontWeight = FontWeight.SemiBold,
                      color = scheme.primary,
                      modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                    )
                  }
                }
                if (index < resolved.relocatedCoreTabs.lastIndex) {
                  HorizontalDivider(modifier = Modifier.padding(start = 54.dp), color = scheme.outlineVariant)
                }
              }
            }
          }
        }
      }

      // Personal apps section
      Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("可固定的个人应用", style = MaterialTheme.typography.labelMedium, color = scheme.onSurfaceVariant)
        if (installedSpaces.isEmpty()) {
          Surface(shape = RoundedCornerShape(16.dp), color = scheme.surface) {
            Text(
              "还没有已安装的个人应用，前往「我的应用」获取或用对话创建。",
              style = MaterialTheme.typography.bodySmall,
              color = scheme.onSurfaceVariant,
              modifier = Modifier.fillMaxWidth().padding(14.dp),
            )
          }
        } else {
          Surface(
            shape = RoundedCornerShape(16.dp),
            color = scheme.surface,
            border = BorderStroke(0.5.dp, scheme.outlineVariant),
          ) {
            Column(Modifier.fillMaxWidth()) {
              installedSpaces.forEachIndexed { index, space ->
                val pinEntry = activePinnedEntries.firstOrNull { it.extensionId == space.extensionId }
                val (badgeBg, badgeFg) = BottomTabLayoutEditor.spaceBadgeColors(space.extensionId, scheme)
                val selectedNative = selectedTab?.let(BottomTabLayoutEditor::replaceableTab)
                val selectedPinnedSlot = (selectedTab as? MobileTab.PinnedSpace)?.let { sel ->
                  activePinnedEntries.firstOrNull { it.extensionId == sel.spaceId }?.slot
                }
                Row(
                  modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                  Box(
                    modifier = Modifier.size(30.dp).clip(RoundedCornerShape(9.dp)).background(badgeBg),
                    contentAlignment = Alignment.Center,
                  ) {
                    Text(space.name.take(1).ifBlank { "A" }, fontSize = 12.sp, fontWeight = FontWeight.Bold, color = badgeFg)
                  }
                  Column(Modifier.weight(1f)) {
                    Text(space.name, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Text(
                      if (pinEntry != null) "已固定 · 自定义槽位 ${pinEntry.slot + 1}"
                      else space.description ?: space.idea.ifBlank { "自定义个人应用" },
                      style = MaterialTheme.typography.labelSmall,
                      color = if (pinEntry != null) scheme.primary else scheme.onSurfaceVariant,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                    )
                  }
                  if (pinEntry != null) {
                    Surface(
                      shape = CircleShape,
                      color = scheme.surfaceVariant,
                      modifier = Modifier.clip(CircleShape).clickable(enabled = !saving) {
                        val next = BottomTabLayoutEditor.unpinSpace(layout, space.extensionId)
                        if (selectedTab == MobileTab.PinnedSpace(space.extensionId)) selectedTab = null
                        pendingPinSpaceId = null
                        commit(next, "已移出「${space.name}」")
                      },
                    ) {
                      Text("移出", style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = scheme.onSurfaceVariant, modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp))
                    }
                  } else {
                    val btnLabel = when {
                      selectedPinnedSlot != null -> "替换槽位 ${selectedPinnedSlot + 1}"
                      selectedNative != null && activePinnedEntries.size < BottomTabLayoutEditor.MAX_PINNED_SPACES -> "替换「${nativeLabel(selectedNative)}」"
                      else -> "固定"
                    }
                    Surface(
                      shape = CircleShape,
                      color = scheme.primary,
                      modifier = Modifier.clip(CircleShape).clickable(enabled = !saving) {
                        when {
                          selectedPinnedSlot != null -> {
                            val next = BottomTabLayoutEditor.pinSpace(layout, space.extensionId, targetSlot = selectedPinnedSlot)
                            pendingPinSpaceId = null
                            selectedTab = MobileTab.PinnedSpace(space.extensionId)
                            commit(next, "已固定「${space.name}」到底栏")
                          }
                          activePinnedEntries.size >= BottomTabLayoutEditor.MAX_PINNED_SPACES -> {
                            pendingPinSpaceId = space.extensionId
                          }
                          else -> {
                            val next = BottomTabLayoutEditor.pinSpace(layout, space.extensionId, displacedNativeTab = selectedNative)
                            pendingPinSpaceId = null
                            selectedTab = null
                            commit(next, "已固定「${space.name}」到底栏")
                          }
                        }
                      },
                    ) {
                      Text(btnLabel, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.SemiBold, color = scheme.onPrimary, modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp))
                    }
                  }
                }
                if (index < installedSpaces.lastIndex) {
                  HorizontalDivider(modifier = Modifier.padding(start = 54.dp), color = scheme.outlineVariant)
                }
              }
            }
          }
        }
      }
    }
  }
}

@Composable
private fun EditorSlotIcon(
  tab: MobileTab,
  label: String,
  selected: Boolean,
  personalAvatar: Bitmap?,
  personalAppearance: String,
) {
  val scheme = MaterialTheme.colorScheme
  val tint = if (selected) scheme.primary else scheme.onSurfaceVariant
  when (tab) {
    MobileTab.Ada -> PersonalAgentAvatar(
      avatar = personalAvatar,
      appearance = personalAppearance,
      extent = 19.dp,
      active = selected,
    )
    MobileTab.Conversations -> Icon(painterResource(R.drawable.tab_conversations), null, Modifier.size(18.dp), tint = tint)
    MobileTab.Workbench -> Icon(painterResource(R.drawable.tab_progress), null, Modifier.size(18.dp), tint = tint)
    MobileTab.Notes -> Icon(painterResource(R.drawable.tab_notes), null, Modifier.size(18.dp), tint = tint)
    MobileTab.Library -> Icon(painterResource(R.drawable.action_folder), null, Modifier.size(18.dp), tint = tint)
    is MobileTab.PinnedSpace -> {
      val (bg, fg) = BottomTabLayoutEditor.spaceBadgeColors(tab.spaceId, scheme)
      Box(
        modifier = Modifier
          .size(19.dp)
          .clip(RoundedCornerShape(6.dp))
          .background(if (selected) scheme.primary else bg),
        contentAlignment = Alignment.Center,
      ) {
        Text(
          label.take(1).ifBlank { "A" },
          fontSize = 10.sp,
          fontWeight = FontWeight.Bold,
          color = if (selected) scheme.onPrimary else fg,
        )
      }
    }
  }
}

@Composable
private fun NativeTabIcon(tab: ReplaceableMobileTab, tint: Color) {
  val res = when (tab) {
    ReplaceableMobileTab.Conversations -> R.drawable.tab_conversations
    ReplaceableMobileTab.Workbench -> R.drawable.tab_progress
    ReplaceableMobileTab.Notes -> R.drawable.tab_notes
    ReplaceableMobileTab.Library -> R.drawable.action_folder
  }
  Icon(painterResource(res), null, Modifier.size(17.dp), tint = tint)
}
