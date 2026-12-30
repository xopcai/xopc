package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ReplaceableMobileTab
import ai.xopc.mobile.gateway.SpaceScheduleResolver
import ai.xopc.mobile.gateway.SpaceSummary
import ai.xopc.mobile.gateway.SpacesLayout
import android.graphics.Bitmap
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import kotlin.math.floor
import kotlin.math.roundToInt

private sealed interface EditorDragSource {
  val label: String

  data class BarTab(val tab: MobileTab, val fromIndex: Int, override val label: String) : EditorDragSource
  data class RelocatedNative(val nativeTab: ReplaceableMobileTab, override val label: String) : EditorDragSource
  data class SpaceItem(val space: SpaceSummary, override val label: String) : EditorDragSource
}

@Composable
internal fun BottomTabEditorSheet(
  spaces: List<SpaceSummary>,
  layout: SpacesLayout,
  assistantName: String?,
  assistantAvatar: Bitmap?,
  assistantAppearance: String,
  request: BottomTabEditorRequest,
  onDismiss: () -> Unit,
  onApplyLayout: suspend (SpacesLayout) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val scope = rememberCoroutineScope()
  val haptics = LocalHapticFeedback.current

  val installedSpaces = remember(spaces) { spaces.filter { it.enabled && it.installationState == "installed" } }
  val installedIds = remember(spaces) { BottomTabLayoutEditor.installedExtensionIds(spaces) }
  val resolved = remember(layout, installedIds) {
    SpaceScheduleResolver.resolveMobileTabLayout(layout = layout, installedExtensionIds = installedIds)
  }
  val spaceLabels = remember(spaces) { spaces.associate { it.extensionId to it.name } }
  val spacesById = remember(spaces) { spaces.associateBy { it.extensionId } }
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

  // Drag state
  var dragSource by remember(request.id) { mutableStateOf<EditorDragSource?>(null) }
  var dragWindowOffset by remember(request.id) { mutableStateOf(Offset.Zero) }
  var hoverPillIndex by remember(request.id) { mutableStateOf(-1) }
  var hoverRemoveZone by remember(request.id) { mutableStateOf(false) }

  var rootWindowOrigin by remember { mutableStateOf(Offset.Zero) }
  var pillWindowRect by remember { mutableStateOf(Rect.Zero) }

  val latestLayout by rememberUpdatedState(layout)
  val latestResolved by rememberUpdatedState(resolved)
  val latestInstalledIds by rememberUpdatedState(installedIds)
  val latestActivePins by rememberUpdatedState(activePinnedEntries)
  val latestSaving by rememberUpdatedState(saving)

  val adaLabel = assistantName?.trim()?.takeIf { it.isNotEmpty() } ?: "Ada"
  val hasCustomization = BottomTabLayoutEditor.hasCustomization(layout)

  fun nativeLabel(tab: ReplaceableMobileTab): String = when (tab) {
    ReplaceableMobileTab.Conversations -> "对话"
    ReplaceableMobileTab.Notes -> "笔记"
    ReplaceableMobileTab.Automations -> "自动化"
    ReplaceableMobileTab.Library -> "资料库"
  }

  fun tabLabel(tab: MobileTab): String = when (tab) {
    MobileTab.Ada -> adaLabel
    MobileTab.Conversations -> "对话"
    MobileTab.Notes -> "笔记"
    MobileTab.Automations -> "自动化"
    MobileTab.Library -> "资料库"
    MobileTab.More -> "更多"
    is MobileTab.PinnedSpace -> BottomTabLayoutEditor.tabDisplayLabel(
      spacesById[tab.spaceId]?.name ?: spaceLabels[tab.spaceId],
      fallback = tab.spaceId,
    )
  }

  fun isSpacePinned(extensionId: String): Boolean = latestActivePins.any { it.extensionId == extensionId }

  fun isAddModeExternalDrag(source: EditorDragSource?): Boolean {
    if (latestResolved.visibleBottomTabs.size >= BottomTabLayoutEditor.MAX_BOTTOM_TABS) return false
    return when (source) {
      is EditorDragSource.RelocatedNative -> true
      is EditorDragSource.SpaceItem ->
        !isSpacePinned(source.space.extensionId) && latestActivePins.size < BottomTabLayoutEditor.MAX_PINNED_SPACES
      else -> false
    }
  }

  fun canShowRemoveZone(source: EditorDragSource?): Boolean = when (source) {
    is EditorDragSource.BarTab -> true
    is EditorDragSource.SpaceItem -> isSpacePinned(source.space.extensionId)
    else -> false
  }

  fun canRemoveDragged(source: EditorDragSource?): Boolean =
    canShowRemoveZone(source) && latestResolved.visibleBottomTabs.size > BottomTabLayoutEditor.MIN_BOTTOM_TABS

  fun slotAcceptsExternalDrop(source: EditorDragSource?, tab: MobileTab): Boolean {
    if (tab == MobileTab.Ada) return false
    if (isAddModeExternalDrag(source)) return true
    return when (source) {
      is EditorDragSource.RelocatedNative -> true
      is EditorDragSource.SpaceItem -> {
        val extId = source.space.extensionId
        if (isSpacePinned(extId)) tab != MobileTab.PinnedSpace(extId)
        else if (tab is MobileTab.PinnedSpace) true
        else latestActivePins.size < BottomTabLayoutEditor.MAX_PINNED_SPACES
      }
      else -> false
    }
  }

  fun clearDrag() {
    dragSource = null
    hoverPillIndex = -1
    hoverRemoveZone = false
  }

  fun commit(nextLayout: SpacesLayout, summary: String?) {
    val previous = latestLayout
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

  fun updateDragHover(windowPos: Offset, source: EditorDragSource) {
    dragWindowOffset = windowPos
    val pill = pillWindowRect
    val tabs = latestResolved.visibleBottomTabs
    val visualCount = if (isAddModeExternalDrag(source)) tabs.size + 1 else tabs.size
    var nextIdx = -1
    var nextRemove = false

    if (pill.width > 1f && visualCount > 0) {
      val topTol = if (source is EditorDragSource.BarTab) 96f else 72f
      val bottomTol = if (source is EditorDragSource.BarTab) 48f else 60f
      val inPillY = windowPos.y >= pill.top - topTol && windowPos.y <= pill.bottom + bottomTol
      val inPillX = windowPos.x >= pill.left - 36f && windowPos.x <= pill.right + 36f
      if (inPillY && inPillX) {
        val raw = floor(((windowPos.x - pill.left) / pill.width) * visualCount).toInt()
        nextIdx = raw.coerceIn(0, visualCount - 1)
      } else if (windowPos.y > pill.bottom + bottomTol && canShowRemoveZone(source)) {
        nextRemove = true
      }
    }

    hoverPillIndex = nextIdx
    hoverRemoveZone = nextRemove
  }

  fun finishDrag() {
    val source = dragSource ?: return
    val pillIdx = hoverPillIndex
    val removeZone = hoverRemoveZone
    val addMode = isAddModeExternalDrag(source)
    val currentLayout = latestLayout
    val tabs = latestResolved.visibleBottomTabs
    val ids = latestInstalledIds
    clearDrag()

    when (source) {
      is EditorDragSource.BarTab -> {
        if (removeZone) {
          val next = BottomTabLayoutEditor.removeVisibleTabFromBottomBar(currentLayout, source.tab, ids)
          if (next != null) {
            commit(next, "已将「${source.label}」移出底栏（${tabs.size - 1}/${BottomTabLayoutEditor.MAX_BOTTOM_TABS}）")
          } else {
            statusBanner = "底部导航至少保留 ${BottomTabLayoutEditor.MIN_BOTTOM_TABS} 项"
          }
        } else if (pillIdx == 0) {
          statusBanner = "$adaLabel 永久锁定在第 1 位"
        } else if (pillIdx in 1..tabs.lastIndex && pillIdx != source.fromIndex) {
          val next = BottomTabLayoutEditor.reorderVisibleTab(currentLayout, source.tab, pillIdx, ids)
          commit(next, "已调整「${source.label}」的位置")
        }
      }

      is EditorDragSource.SpaceItem -> {
        val extId = source.space.extensionId
        if (removeZone && isSpacePinned(extId)) {
          val next = BottomTabLayoutEditor.removeVisibleTabFromBottomBar(currentLayout, MobileTab.PinnedSpace(extId), ids)
          if (next != null) {
            commit(next, "已将「${source.label}」移出底栏（${tabs.size - 1}/${BottomTabLayoutEditor.MAX_BOTTOM_TABS}）")
          } else {
            statusBanner = "底部导航至少保留 ${BottomTabLayoutEditor.MIN_BOTTOM_TABS} 项"
          }
        } else if (pillIdx == 0) {
          statusBanner = "$adaLabel 永久锁定在第 1 位"
        } else if (addMode && pillIdx in 1..tabs.size) {
          val next = BottomTabLayoutEditor.insertSpaceIntoBottomBar(currentLayout, extId, pillIdx, ids)
          if (next != null) {
            pendingPinSpaceId = null
            commit(next, "已将「${source.label}」加入底栏第 ${pillIdx + 1} 位")
          }
        } else if (pillIdx in 1..tabs.lastIndex) {
          val targetTab = tabs[pillIdx]
          val next = BottomTabLayoutEditor.dropSpaceIntoBottomBar(currentLayout, extId, targetTab, ids)
          if (next != null) {
            pendingPinSpaceId = null
            val summary = if (isSpacePinned(extId)) "已调整「${source.label}」的位置"
            else "已用「${source.label}」替换「${tabLabel(targetTab)}」"
            commit(next, summary)
          } else if (!isSpacePinned(extId) && latestActivePins.size >= BottomTabLayoutEditor.MAX_PINNED_SPACES) {
            pendingPinSpaceId = extId
            statusBanner = "最多固定 2 个个人应用，请拖到已有应用槽位替换"
          }
        }
      }

      is EditorDragSource.RelocatedNative -> {
        if (pillIdx == 0) {
          statusBanner = "$adaLabel 永久锁定在第 1 位"
        } else if (addMode && pillIdx in 1..tabs.size) {
          val next = BottomTabLayoutEditor.insertRelocatedNativeTabIntoBottomBar(currentLayout, source.nativeTab, pillIdx, ids)
          if (next != null) {
            commit(next, "已将「${source.label}」加入底栏第 ${pillIdx + 1} 位")
          }
        } else if (pillIdx in 1..tabs.lastIndex) {
          val targetTab = tabs[pillIdx]
          val next = BottomTabLayoutEditor.dropRelocatedNativeTabIntoBottomBar(currentLayout, source.nativeTab, targetTab, ids)
          if (next != null) {
            commit(next, "已用「${source.label}」替换「${tabLabel(targetTab)}」")
          }
        }
      }
    }
  }

  fun dragContextHint(): Pair<String, Color> {
    val source = dragSource
    val tabs = resolved.visibleBottomTabs
    if (source != null) {
      if (hoverRemoveZone) {
        if (!canRemoveDragged(source)) {
          return "底部导航至少保留 ${BottomTabLayoutEditor.MIN_BOTTOM_TABS} 项，无法继续移出" to scheme.onSurfaceVariant
        }
        return "松手移出「${source.label}」（底栏将变为 ${tabs.size - 1}/${BottomTabLayoutEditor.MAX_BOTTOM_TABS}）" to scheme.error
      }
      if (hoverPillIndex == 0) {
        return "$adaLabel 永久锁定在第 1 位" to scheme.onSurfaceVariant
      }
      if (isAddModeExternalDrag(source) && hoverPillIndex in 1..tabs.size) {
        return "松手新增「${source.label}」到第 ${hoverPillIndex + 1} 位（${tabs.size + 1}/${BottomTabLayoutEditor.MAX_BOTTOM_TABS}）" to scheme.primary
      }
      if (hoverPillIndex in 1..tabs.lastIndex) {
        val targetTab = tabs[hoverPillIndex]
        val targetName = tabLabel(targetTab)
        return when (source) {
          is EditorDragSource.BarTab -> {
            if (hoverPillIndex == source.fromIndex) "左右拖动调整顺序，向下拖出移出底栏" to scheme.onSurfaceVariant
            else "松手将「${source.label}」移至第 ${hoverPillIndex + 1} 位" to scheme.primary
          }
          is EditorDragSource.SpaceItem -> {
            val extId = source.space.extensionId
            when {
              isSpacePinned(extId) && targetTab == MobileTab.PinnedSpace(extId) ->
                "左右拖动可调顺序，向下拖出可移出底栏" to scheme.onSurfaceVariant
              isSpacePinned(extId) ->
                "松手将「${source.label}」移至第 ${hoverPillIndex + 1} 位" to scheme.primary
              targetTab is MobileTab.PinnedSpace ->
                "松手用「${source.label}」替换「$targetName」" to scheme.primary
              activePinnedEntries.size >= BottomTabLayoutEditor.MAX_PINNED_SPACES ->
                "最多固定 2 个个人应用，请拖到已有应用槽位替换" to scheme.error
              else ->
                "底栏已满 5 项，松手用「${source.label}」替换「$targetName」" to scheme.primary
            }
          }
          is EditorDragSource.RelocatedNative ->
            "底栏已满 5 项，松手用「${source.label}」替换「$targetName」" to scheme.primary
        }
      }
      return when {
        source is EditorDragSource.BarTab -> "左右拖动调整顺序，向下拖出移出底栏" to scheme.onSurfaceVariant
        isAddModeExternalDrag(source) -> "拖到上方底栏即可新增（当前 ${tabs.size}/${BottomTabLayoutEditor.MAX_BOTTOM_TABS}）" to scheme.onSurfaceVariant
        else -> "拖到上方底栏槽位即可替换（满 5 项）" to scheme.onSurfaceVariant
      }
    }

    val text = statusBanner ?: selectedTab?.let { sel ->
      "已选中「${tabLabel(sel)}」：点下方入口替换此槽位，或直接拖动排序/向下移出"
    } ?: "支持 2～5 项：拖出即减少，拖入即新增，满 5 项时替换（个人应用最多 2 个）"
    return text to scheme.onSurfaceVariant
  }

  XopcBottomSheet(
    drawerHeightFraction = if (installedSpaces.size > 1) 0.56f else 0.46f,
    onDismissRequest = onDismiss,
  ) {
    Box(
      modifier = Modifier
        .fillMaxSize()
        .testTag("bottom-tab-editor-sheet")
        .onGloballyPositioned { rootWindowOrigin = it.positionInWindow() },
    ) {
      Column(
        modifier = Modifier
          .fillMaxWidth()
          .navigationBarsPadding()
          .padding(horizontal = 16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        // Header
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
            textAlign = TextAlign.Center,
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
        } else if (undoMessage != null && undoLayout != null && dragSource == null) {
          Surface(
            shape = RoundedCornerShape(12.dp),
            color = scheme.surfaceContainerLow,
          ) {
            Row(
              modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Text(undoMessage.orEmpty(), style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
              TextButton(
                onClick = {
                  val prev = undoLayout ?: return@TextButton
                  undoLayout = null
                  undoMessage = null
                  commit(prev, null)
                },
                enabled = !saving,
              ) { Text("撤销") }
            }
          }
        }

        // Fixed preview pill section (2-5 slots)
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            Text(
              "当前底部导航（拖动排序/移出）",
              style = MaterialTheme.typography.labelMedium,
              color = scheme.onSurfaceVariant,
              modifier = Modifier.weight(1f),
            )
            Text(
              "${resolved.visibleBottomTabs.size}/${BottomTabLayoutEditor.MAX_BOTTOM_TABS} · 应用 ${activePinnedEntries.size}/${BottomTabLayoutEditor.MAX_PINNED_SPACES}",
              style = MaterialTheme.typography.labelSmall,
              color = scheme.onSurfaceVariant,
            )
          }

          Surface(
            shape = CircleShape,
            color = scheme.surfaceContainerLow,
            modifier = Modifier
              .fillMaxWidth()
              .then(
                if (dragSource != null && hoverPillIndex >= 1) Modifier.border(1.5.dp, scheme.primary, CircleShape)
                else Modifier,
              )
              .onGloballyPositioned { pillWindowRect = it.boundsInWindow() }
              .testTag("bottom-tab-editor-preview"),
          ) {
            val tabs = resolved.visibleBottomTabs
            val showAddGhost = isAddModeExternalDrag(dragSource)
            val visualCount = if (showAddGhost) tabs.size + 1 else tabs.size
            val stepPx = if (pillWindowRect.width > 1f && visualCount > 0) {
              pillWindowRect.width / visualCount
            } else 0f

            Row(
              modifier = Modifier.fillMaxWidth().padding(horizontal = 6.dp, vertical = 6.dp),
              horizontalArrangement = Arrangement.spacedBy(4.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              tabs.forEachIndexed { index, tab ->
                val isAda = tab == MobileTab.Ada
                val isSelected = selectedTab == tab && dragSource == null
                val label = tabLabel(tab)
                val barDrag = dragSource as? EditorDragSource.BarTab
                val isBeingDraggedFromBar = barDrag?.tab == tab
                val isExternalHover = !showAddGhost && dragSource != null && dragSource !is EditorDragSource.BarTab && hoverPillIndex == index
                val acceptsExternal = isExternalHover && slotAcceptsExternalDrop(dragSource, tab)

                val targetShiftPx = when {
                  barDrag != null && !hoverRemoveZone && hoverPillIndex >= 1 && barDrag.fromIndex >= 1 && index != 0 -> {
                    val fromIdx = barDrag.fromIndex
                    val toIdx = hoverPillIndex
                    when {
                      fromIdx == toIdx -> 0f
                      index == fromIdx -> (toIdx - fromIdx) * stepPx
                      fromIdx < toIdx && index in (fromIdx + 1)..toIdx -> -stepPx
                      fromIdx > toIdx && index in toIdx until fromIdx -> stepPx
                      else -> 0f
                    }
                  }
                  showAddGhost && !hoverRemoveZone && hoverPillIndex >= 1 && index != 0 -> {
                    if (index in hoverPillIndex until tabs.size) stepPx else 0f
                  }
                  else -> 0f
                }
                val animatedShiftX by animateFloatAsState(targetValue = targetShiftPx, label = "tabShiftX")

                var slotOrigin by remember(tab) { mutableStateOf(Offset.Zero) }

                Box(
                  modifier = Modifier
                    .weight(1f)
                    .graphicsLayer { translationX = animatedShiftX }
                    .onGloballyPositioned { slotOrigin = it.positionInWindow() },
                  contentAlignment = Alignment.TopEnd,
                ) {
                  Box(
                    modifier = Modifier
                      .fillMaxWidth()
                      .heightIn(min = 48.dp)
                      .scale(if (acceptsExternal) 1.06f else 1f)
                      .alpha(
                        when {
                          isBeingDraggedFromBar && hoverRemoveZone -> 0.35f
                          isBeingDraggedFromBar -> 0.5f
                          isAda && dragSource != null -> 0.5f
                          else -> 1f
                        },
                      )
                      .clip(CircleShape)
                      .background(
                        when {
                          isBeingDraggedFromBar && hoverRemoveZone -> scheme.errorContainer
                          isBeingDraggedFromBar || acceptsExternal || isSelected -> scheme.primaryContainer
                          isExternalHover -> scheme.surfaceVariant
                          else -> Color.Transparent
                        },
                      )
                      .then(
                        when {
                          isBeingDraggedFromBar && hoverRemoveZone -> Modifier.border(1.5.dp, scheme.error, CircleShape)
                          isBeingDraggedFromBar || acceptsExternal || isSelected -> Modifier.border(1.5.dp, scheme.primary, CircleShape)
                          else -> Modifier
                        },
                      )
                      .then(
                        if (!isAda) {
                          Modifier.pointerInput(tab) {
                            var currentWindowPos = Offset.Zero
                            detectDragGestures(
                              onDragStart = { startOffset ->
                                if (latestSaving) return@detectDragGestures
                                val liveIdx = latestResolved.visibleBottomTabs.indexOf(tab)
                                if (liveIdx < 1) return@detectDragGestures
                                haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
                                statusBanner = null
                                selectedTab = null
                                val src = EditorDragSource.BarTab(tab = tab, fromIndex = liveIdx, label = tabLabel(tab))
                                dragSource = src
                                currentWindowPos = slotOrigin + startOffset
                                updateDragHover(currentWindowPos, src)
                              },
                              onDrag = { change, dragAmount ->
                                val src = dragSource as? EditorDragSource.BarTab ?: return@detectDragGestures
                                if (src.tab != tab) return@detectDragGestures
                                change.consume()
                                currentWindowPos += dragAmount
                                updateDragHover(currentWindowPos, src)
                              },
                              onDragEnd = {
                                if ((dragSource as? EditorDragSource.BarTab)?.tab == tab) finishDrag()
                              },
                              onDragCancel = {
                                if ((dragSource as? EditorDragSource.BarTab)?.tab == tab) clearDrag()
                              },
                            )
                          }
                        } else Modifier,
                      )
                      .clickable {
                        if (dragSource != null) return@clickable
                        if (isAda) {
                          statusBanner = "$adaLabel 永久锁定在第 1 位"
                        } else {
                          statusBanner = null
                          selectedTab = if (selectedTab == tab) null else tab
                        }
                      }
                      .padding(horizontal = 6.dp, vertical = 4.dp),
                    contentAlignment = Alignment.Center,
                  ) {
                    val slotSpace = (tab as? MobileTab.PinnedSpace)?.let {
                      spacesById[it.spaceId] ?: spaces.firstOrNull { s -> s.id == it.spaceId }
                    }
                    Column(
                      modifier = Modifier.fillMaxWidth(),
                      horizontalAlignment = Alignment.CenterHorizontally,
                      verticalArrangement = Arrangement.spacedBy(2.dp),
                    ) {
                      EditorSlotIcon(tab, label, isSelected || acceptsExternal, assistantAvatar, assistantAppearance, slotSpace)
                      Text(
                        label,
                        fontSize = 10.sp,
                        lineHeight = 12.sp,
                        fontWeight = if (isSelected || acceptsExternal) FontWeight.SemiBold else FontWeight.Medium,
                        color = when {
                          isAda -> scheme.onSurfaceVariant.copy(alpha = 0.65f)
                          isSelected || acceptsExternal -> scheme.primary
                          else -> scheme.onSurface
                        },
                        textAlign = TextAlign.Center,
                        maxLines = 1,
                        softWrap = false,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier
                          .fillMaxWidth()
                          .widthIn(max = 80.dp),
                      )
                    }
                  }
                  if (tab is MobileTab.PinnedSpace && dragSource == null) {
                    Box(
                      modifier = Modifier
                        .offset(x = (-2).dp, y = (-2).dp)
                        .size(16.dp)
                        .clip(CircleShape)
                        .background(scheme.onSurfaceVariant.copy(alpha = 0.85f))
                        .clickable(enabled = !saving) {
                          val next = BottomTabLayoutEditor.removeVisibleTabFromBottomBar(layout, tab, installedIds)
                            ?: BottomTabLayoutEditor.unpinSpace(layout, tab.spaceId)
                          if (selectedTab == tab) selectedTab = null
                          pendingPinSpaceId = null
                          commit(next, "已将「$label」移出底栏")
                        },
                      contentAlignment = Alignment.Center,
                    ) {
                      Text("×", fontSize = 10.sp, color = scheme.surface, fontWeight = FontWeight.Bold)
                    }
                  }
                }
              }

              if (showAddGhost) {
                val ghostTargetShiftPx = if (!hoverRemoveZone && hoverPillIndex in 1..tabs.size) {
                  (hoverPillIndex - tabs.size) * stepPx
                } else 0f
                val animatedGhostShiftX by animateFloatAsState(targetValue = ghostTargetShiftPx, label = "addGhostShiftX")
                Box(
                  modifier = Modifier
                    .weight(1f)
                    .heightIn(min = 48.dp)
                    .graphicsLayer { translationX = animatedGhostShiftX }
                    .clip(CircleShape)
                    .background(if (hoverPillIndex >= 1) scheme.primaryContainer else Color.Transparent)
                    .border(1.5.dp, scheme.primary, CircleShape),
                  contentAlignment = Alignment.Center,
                ) {
                  Text(
                    text = if (hoverPillIndex >= 1) "+ 放入" else "+ 新增",
                    fontSize = 10.sp,
                    fontWeight = FontWeight.SemiBold,
                    color = scheme.primary,
                    maxLines = 1,
                  )
                }
              }
            }
          }

          // Drag-out remove zone when dragging from the bottom bar
          if (canShowRemoveZone(dragSource)) {
            val removable = canRemoveDragged(dragSource)
            Surface(
              shape = RoundedCornerShape(14.dp),
              color = when {
                hoverRemoveZone && removable -> scheme.error
                removable -> scheme.errorContainer
                else -> scheme.surfaceVariant
              },
              modifier = Modifier
                .fillMaxWidth()
                .then(
                  if (removable) Modifier.border(1.dp, scheme.error.copy(alpha = 0.55f), RoundedCornerShape(14.dp))
                  else Modifier,
                ),
            ) {
              Text(
                text = when {
                  !removable -> "底部导航至少保留 ${BottomTabLayoutEditor.MIN_BOTTOM_TABS} 项，无法继续移出"
                  hoverRemoveZone -> "松手移出「${dragSource?.label.orEmpty()}」（剩余 ${resolved.visibleBottomTabs.size - 1} 项）"
                  else -> "拖到下方移出底栏"
                },
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                color = when {
                  hoverRemoveZone && removable -> scheme.onError
                  removable -> scheme.error
                  else -> scheme.onSurfaceVariant
                },
                textAlign = TextAlign.Center,
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp),
              )
            }
          }

          val (hintText, hintColor) = dragContextHint()
          Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Text(
              hintText,
              style = MaterialTheme.typography.bodySmall,
              fontWeight = if (dragSource != null) FontWeight.Medium else FontWeight.Normal,
              color = hintColor,
              modifier = Modifier.weight(1f),
            )
            if (activePinnedEntries.size == 2 && dragSource == null) {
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

        // Scrollable lower lists
        Column(
          modifier = Modifier
            .fillMaxWidth()
            .weight(1f, fill = false)
            .verticalScroll(rememberScrollState(), enabled = dragSource == null)
            .padding(bottom = 24.dp),
          verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
          // Full slot prompt
          val pendingSpace = pendingPinSpaceId?.let { id -> installedSpaces.firstOrNull { it.extensionId == id } }
          if (pendingSpace != null) {
            Surface(shape = RoundedCornerShape(14.dp), color = scheme.primaryContainer.copy(alpha = 0.7f)) {
              Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                  "已固定 2 个个人应用，选择要替换为「${pendingSpace.name}」的位置：",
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
                          val next = BottomTabLayoutEditor.dropSpaceIntoBottomBar(
                            layout,
                            pendingSpace.extensionId,
                            MobileTab.PinnedSpace(entry.extensionId),
                            installedIds,
                          ) ?: BottomTabLayoutEditor.pinSpace(layout, pendingSpace.extensionId, targetSlot = entry.slot)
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
              Text("已移入侧栏的原生入口（拖入新增/替换）", style = MaterialTheme.typography.labelMedium, color = scheme.onSurfaceVariant)
              Surface(
                shape = RoundedCornerShape(16.dp),
                color = scheme.surfaceContainerLow,
              ) {
                Column(Modifier.fillMaxWidth()) {
                  resolved.relocatedCoreTabs.forEachIndexed { index, nativeTab ->
                    val isFull = resolved.visibleBottomTabs.size >= BottomTabLayoutEditor.MAX_BOTTOM_TABS
                    val selectedForReplace = selectedTab?.takeIf { isFull }
                    val actionLabel = when {
                      selectedForReplace != null -> "替换「${tabLabel(selectedForReplace)}」"
                      !isFull -> "加入底栏"
                      else -> "放回底栏"
                    }
                    val isDraggingThis = (dragSource as? EditorDragSource.RelocatedNative)?.nativeTab == nativeTab
                    var rowOrigin by remember(nativeTab) { mutableStateOf(Offset.Zero) }
                    var handleOrigin by remember(nativeTab) { mutableStateOf(Offset.Zero) }

                    Row(
                      modifier = Modifier
                        .fillMaxWidth()
                        .alpha(if (isDraggingThis) 0.4f else 1f)
                        .onGloballyPositioned { rowOrigin = it.positionInWindow() }
                        .pointerInput(nativeTab) {
                          var currentWindowPos = Offset.Zero
                          detectDragGesturesAfterLongPress(
                            onDragStart = { startOffset ->
                              if (latestSaving) return@detectDragGesturesAfterLongPress
                              haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
                              statusBanner = null
                              selectedTab = null
                              val src = EditorDragSource.RelocatedNative(nativeTab, nativeLabel(nativeTab))
                              dragSource = src
                              currentWindowPos = rowOrigin + startOffset
                              updateDragHover(currentWindowPos, src)
                            },
                            onDrag = { change, dragAmount ->
                              val src = dragSource as? EditorDragSource.RelocatedNative ?: return@detectDragGesturesAfterLongPress
                              if (src.nativeTab != nativeTab) return@detectDragGesturesAfterLongPress
                              change.consume()
                              currentWindowPos += dragAmount
                              updateDragHover(currentWindowPos, src)
                            },
                            onDragEnd = {
                              if ((dragSource as? EditorDragSource.RelocatedNative)?.nativeTab == nativeTab) finishDrag()
                            },
                            onDragCancel = {
                              if ((dragSource as? EditorDragSource.RelocatedNative)?.nativeTab == nativeTab) clearDrag()
                            },
                          )
                        }
                        .padding(start = 6.dp, end = 12.dp, top = 10.dp, bottom = 10.dp),
                      verticalAlignment = Alignment.CenterVertically,
                      horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                      DragGripHandle(
                        tint = scheme.onSurfaceVariant.copy(alpha = 0.65f),
                        modifier = Modifier
                          .onGloballyPositioned { handleOrigin = it.positionInWindow() }
                          .pointerInput(nativeTab) {
                            var currentWindowPos = Offset.Zero
                            detectDragGestures(
                              onDragStart = { startOffset ->
                                if (latestSaving) return@detectDragGestures
                                haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
                                statusBanner = null
                                selectedTab = null
                                val src = EditorDragSource.RelocatedNative(nativeTab, nativeLabel(nativeTab))
                                dragSource = src
                                currentWindowPos = handleOrigin + startOffset
                                updateDragHover(currentWindowPos, src)
                              },
                              onDrag = { change, dragAmount ->
                                val src = dragSource as? EditorDragSource.RelocatedNative ?: return@detectDragGestures
                                if (src.nativeTab != nativeTab) return@detectDragGestures
                                change.consume()
                                currentWindowPos += dragAmount
                                updateDragHover(currentWindowPos, src)
                              },
                              onDragEnd = {
                                if ((dragSource as? EditorDragSource.RelocatedNative)?.nativeTab == nativeTab) finishDrag()
                              },
                              onDragCancel = {
                                if ((dragSource as? EditorDragSource.RelocatedNative)?.nativeTab == nativeTab) clearDrag()
                              },
                            )
                          },
                      )
                      Box(
                        modifier = Modifier.size(30.dp).clip(RoundedCornerShape(8.dp)).background(scheme.surfaceVariant),
                        contentAlignment = Alignment.Center,
                      ) {
                        NativeTabIcon(nativeTab, scheme.onSurfaceVariant)
                      }
                      Column(Modifier.weight(1f)) {
                        Text(nativeLabel(nativeTab), style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
                        Text(
                          when {
                            selectedForReplace != null -> "将替换「${tabLabel(selectedForReplace)}」"
                            !isFull -> "拖动进入底栏即可新增"
                            else -> "拖动进入底栏槽位即可替换"
                          },
                          style = MaterialTheme.typography.labelSmall,
                          color = scheme.onSurfaceVariant,
                        )
                      }
                      Surface(
                        shape = CircleShape,
                        color = scheme.primaryContainer,
                        modifier = Modifier.clip(CircleShape).clickable(enabled = !saving && dragSource == null) {
                          val tabs = resolved.visibleBottomTabs
                          if (tabs.size < BottomTabLayoutEditor.MAX_BOTTOM_TABS) {
                            val added = BottomTabLayoutEditor.insertRelocatedNativeTabIntoBottomBar(layout, nativeTab, tabs.size, installedIds)
                            if (added != null) {
                              selectedTab = null
                              commit(added, "已将「${nativeLabel(nativeTab)}」加入底栏")
                              return@clickable
                            }
                          }
                          val sel = selectedTab
                          if (sel != null) {
                            val replaced = BottomTabLayoutEditor.dropRelocatedNativeTabIntoBottomBar(layout, nativeTab, sel, installedIds)
                            if (replaced != null) {
                              selectedTab = null
                              commit(replaced, "已用「${nativeLabel(nativeTab)}」替换「${tabLabel(sel)}」")
                              return@clickable
                            }
                          }
                          val next = BottomTabLayoutEditor.restoreRelocatedNativeTab(
                            layout,
                            nativeTab,
                            selectedTab?.let(BottomTabLayoutEditor::replaceableTab),
                          )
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

          // User apps section
          Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("可固定的个人应用（拖入新增/替换）", style = MaterialTheme.typography.labelMedium, color = scheme.onSurfaceVariant)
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
                color = scheme.surfaceContainerLow,
              ) {
                Column(Modifier.fillMaxWidth()) {
                  installedSpaces.forEachIndexed { index, space ->
                    val pinEntry = activePinnedEntries.firstOrNull { it.extensionId == space.extensionId }
                    val selectedNative = selectedTab?.let(BottomTabLayoutEditor::replaceableTab)
                    val selectedPinnedSlot = (selectedTab as? MobileTab.PinnedSpace)?.let { sel ->
                      activePinnedEntries.firstOrNull { it.extensionId == sel.spaceId }?.slot
                    }
                    val isDraggingThis = (dragSource as? EditorDragSource.SpaceItem)?.space?.extensionId == space.extensionId
                    val isFull = resolved.visibleBottomTabs.size >= BottomTabLayoutEditor.MAX_BOTTOM_TABS
                    var rowOrigin by remember(space.extensionId) { mutableStateOf(Offset.Zero) }
                    var handleOrigin by remember(space.extensionId) { mutableStateOf(Offset.Zero) }

                    Row(
                      modifier = Modifier
                        .fillMaxWidth()
                        .alpha(if (isDraggingThis) 0.4f else 1f)
                        .onGloballyPositioned { rowOrigin = it.positionInWindow() }
                        .pointerInput(space.extensionId) {
                          var currentWindowPos = Offset.Zero
                          detectDragGesturesAfterLongPress(
                            onDragStart = { startOffset ->
                              if (latestSaving) return@detectDragGesturesAfterLongPress
                              haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
                              statusBanner = null
                              selectedTab = null
                              val src = EditorDragSource.SpaceItem(space, space.name.ifBlank { space.extensionId })
                              dragSource = src
                              currentWindowPos = rowOrigin + startOffset
                              updateDragHover(currentWindowPos, src)
                            },
                            onDrag = { change, dragAmount ->
                              val src = dragSource as? EditorDragSource.SpaceItem ?: return@detectDragGesturesAfterLongPress
                              if (src.space.extensionId != space.extensionId) return@detectDragGesturesAfterLongPress
                              change.consume()
                              currentWindowPos += dragAmount
                              updateDragHover(currentWindowPos, src)
                            },
                            onDragEnd = {
                              if ((dragSource as? EditorDragSource.SpaceItem)?.space?.extensionId == space.extensionId) finishDrag()
                            },
                            onDragCancel = {
                              if ((dragSource as? EditorDragSource.SpaceItem)?.space?.extensionId == space.extensionId) clearDrag()
                            },
                          )
                        }
                        .padding(start = 6.dp, end = 12.dp, top = 10.dp, bottom = 10.dp),
                      verticalAlignment = Alignment.CenterVertically,
                      horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                      DragGripHandle(
                        tint = scheme.onSurfaceVariant.copy(alpha = 0.65f),
                        modifier = Modifier
                          .onGloballyPositioned { handleOrigin = it.positionInWindow() }
                          .pointerInput(space.extensionId) {
                            var currentWindowPos = Offset.Zero
                            detectDragGestures(
                              onDragStart = { startOffset ->
                                if (latestSaving) return@detectDragGestures
                                haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
                                statusBanner = null
                                selectedTab = null
                                val src = EditorDragSource.SpaceItem(space, space.name.ifBlank { space.extensionId })
                                dragSource = src
                                currentWindowPos = handleOrigin + startOffset
                                updateDragHover(currentWindowPos, src)
                              },
                              onDrag = { change, dragAmount ->
                                val src = dragSource as? EditorDragSource.SpaceItem ?: return@detectDragGestures
                                if (src.space.extensionId != space.extensionId) return@detectDragGestures
                                change.consume()
                                currentWindowPos += dragAmount
                                updateDragHover(currentWindowPos, src)
                              },
                              onDragEnd = {
                                if ((dragSource as? EditorDragSource.SpaceItem)?.space?.extensionId == space.extensionId) finishDrag()
                              },
                              onDragCancel = {
                                if ((dragSource as? EditorDragSource.SpaceItem)?.space?.extensionId == space.extensionId) clearDrag()
                              },
                            )
                          },
                      )
                      SpaceAppIcon(
                        iconUrl = space.iconUrl,
                        icon = space.icon,
                        label = space.name.ifBlank { space.extensionId },
                        seed = space.extensionId.ifBlank { space.id },
                        size = 30.dp,
                        cornerRadius = 9.dp,
                      )
                      Column(Modifier.weight(1f)) {
                        Text(space.name, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(
                          if (pinEntry != null) "已固定在底栏"
                          else space.description ?: space.idea.ifBlank {
                            if (!isFull) "拖动进入底栏即可新增" else "拖动进入底栏槽位即可替换"
                          },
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
                          modifier = Modifier.clip(CircleShape).clickable(enabled = !saving && dragSource == null) {
                            val next = BottomTabLayoutEditor.removeVisibleTabFromBottomBar(
                              layout,
                              MobileTab.PinnedSpace(space.extensionId),
                              installedIds,
                            ) ?: BottomTabLayoutEditor.unpinSpace(layout, space.extensionId)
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
                          !isFull && activePinnedEntries.size < BottomTabLayoutEditor.MAX_PINNED_SPACES -> "加入底栏"
                          selectedNative != null && activePinnedEntries.size < BottomTabLayoutEditor.MAX_PINNED_SPACES -> "替换「${nativeLabel(selectedNative)}」"
                          else -> "固定"
                        }
                        Surface(
                          shape = CircleShape,
                          color = scheme.primary,
                          modifier = Modifier.clip(CircleShape).clickable(enabled = !saving && dragSource == null) {
                            val tabs = resolved.visibleBottomTabs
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
                              tabs.size < BottomTabLayoutEditor.MAX_BOTTOM_TABS -> {
                                val added = BottomTabLayoutEditor.insertSpaceIntoBottomBar(layout, space.extensionId, tabs.size, installedIds)
                                if (added != null) {
                                  pendingPinSpaceId = null
                                  selectedTab = null
                                  commit(added, "已将「${space.name}」加入底栏")
                                }
                              }
                              else -> {
                                val next = selectedTab?.let {
                                  BottomTabLayoutEditor.dropSpaceIntoBottomBar(layout, space.extensionId, it, installedIds)
                                } ?: BottomTabLayoutEditor.pinSpace(layout, space.extensionId, displacedNativeTab = selectedNative)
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

      // Floating drag preview pill
      val activeDrag = dragSource
      if (activeDrag != null) {
        val localX = (dragWindowOffset.x - rootWindowOrigin.x).roundToInt() - 110
        val localY = ((dragWindowOffset.y - rootWindowOrigin.y).roundToInt() - 96).coerceAtLeast(8)
        EditorFloatingDragPill(
          source = activeDrag,
          hoverRemove = hoverRemoveZone,
          spacesById = spacesById,
          modifier = Modifier.offset { IntOffset(localX, localY) },
        )
      }
    }
  }
}

@Composable
private fun DragGripHandle(tint: Color, modifier: Modifier = Modifier) {
  Column(
    modifier = modifier.size(width = 24.dp, height = 34.dp),
    verticalArrangement = Arrangement.spacedBy(3.dp, Alignment.CenterVertically),
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    repeat(3) {
      Box(
        modifier = Modifier
          .width(12.dp)
          .height(1.5.dp)
          .clip(CircleShape)
          .background(tint),
      )
    }
  }
}

@Composable
private fun EditorFloatingDragPill(
  source: EditorDragSource,
  hoverRemove: Boolean,
  spacesById: Map<String, SpaceSummary>,
  modifier: Modifier = Modifier,
) {
  val scheme = MaterialTheme.colorScheme
  Surface(
    shape = CircleShape,
    color = if (hoverRemove) scheme.errorContainer else scheme.surface,
    modifier = modifier.border(1.5.dp, if (hoverRemove) scheme.error else scheme.primary, CircleShape),
  ) {
    Row(
      modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      when (source) {
        is EditorDragSource.SpaceItem -> {
          SpaceAppIcon(
            iconUrl = source.space.iconUrl,
            icon = source.space.icon,
            label = source.label,
            seed = source.space.extensionId,
            size = 24.dp,
            cornerRadius = 7.dp,
          )
        }
        is EditorDragSource.RelocatedNative -> {
          NativeTabIcon(source.nativeTab, if (hoverRemove) scheme.error else scheme.primary)
        }
        is EditorDragSource.BarTab -> {
          when (val tab = source.tab) {
            is MobileTab.PinnedSpace -> {
              val space = spacesById[tab.spaceId]
              SpaceAppIcon(
                iconUrl = space?.iconUrl,
                icon = space?.icon,
                label = source.label,
                seed = tab.spaceId,
                size = 24.dp,
                cornerRadius = 7.dp,
              )
            }
            else -> {
              val native = BottomTabLayoutEditor.replaceableTab(tab)
              if (native != null) NativeTabIcon(native, if (hoverRemove) scheme.error else scheme.primary)
            }
          }
        }
      }
      Text(
        text = source.label,
        style = MaterialTheme.typography.labelLarge,
        fontWeight = FontWeight.SemiBold,
        color = if (hoverRemove) scheme.error else scheme.onSurface,
        maxLines = 1,
        softWrap = false,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.widthIn(max = 180.dp),
      )
    }
  }
}

@Composable
private fun EditorSlotIcon(
  tab: MobileTab,
  label: String,
  selected: Boolean,
  assistantAvatar: Bitmap?,
  assistantAppearance: String,
  space: SpaceSummary? = null,
) {
  val scheme = MaterialTheme.colorScheme
  val tint = if (selected) scheme.primary else scheme.onSurfaceVariant
  when (tab) {
    MobileTab.Ada -> AssistantAvatar(
      avatar = assistantAvatar,
      appearance = assistantAppearance,
      extent = 19.dp,
      active = selected,
    )
    MobileTab.Conversations -> Icon(painterResource(R.drawable.tab_conversations), null, Modifier.size(18.dp), tint = tint)
    MobileTab.Notes -> Icon(painterResource(R.drawable.chat_dock_notes), null, Modifier.size(19.dp), tint = tint)
    MobileTab.Automations -> Icon(painterResource(R.drawable.more_automations), null, Modifier.size(18.dp), tint = tint)
    MobileTab.Library -> Icon(painterResource(R.drawable.chat_dock_library), null, Modifier.size(19.dp), tint = tint)
    MobileTab.More -> Icon(painterResource(R.drawable.action_capabilities), null, Modifier.size(18.dp), tint = tint)
    is MobileTab.PinnedSpace -> {
      SpaceAppIcon(
        iconUrl = space?.iconUrl,
        icon = space?.icon,
        label = label,
        seed = tab.spaceId,
        size = 20.dp,
        cornerRadius = 6.dp,
      )
    }
  }
}

@Composable
private fun NativeTabIcon(tab: ReplaceableMobileTab, tint: Color) {
  val res = when (tab) {
    ReplaceableMobileTab.Conversations -> R.drawable.tab_conversations
    ReplaceableMobileTab.Notes -> R.drawable.chat_dock_notes
    ReplaceableMobileTab.Automations -> R.drawable.more_automations
    ReplaceableMobileTab.Library -> R.drawable.chat_dock_library
  }
  Icon(painterResource(res), null, Modifier.size(17.dp), tint = tint)
}
