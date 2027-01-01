package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch

@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun AssistantIdeasCollarChips(
  isZh: Boolean,
  isColdStart: Boolean,
  compactOnly: Boolean,
  activeSlotSession: AssistantIdeaSlotSession?,
  onOpenSheet: () -> Unit,
  onSelectQuickItem: (AssistantIdeaItem) -> Unit,
  onSelectSlotOption: (String) -> Unit,
  onExitSlotSession: () -> Unit,
  onToggleCompact: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  var menuExpanded by remember { mutableStateOf(false) }

  CompositionLocalProvider(LocalMinimumInteractiveComponentSize provides Dp.Unspecified) {
    Row(
      horizontalArrangement = Arrangement.spacedBy(6.dp),
      verticalAlignment = Alignment.CenterVertically,
      modifier = Modifier.testTag("ada-ideas-collar"),
    ) {
      val currentSlot = activeSlotSession?.currentSlot
      if (activeSlotSession != null && currentSlot != null) {
        val total = activeSlotSession.item.slots.size
        val stepSuffix = if (total > 1) " (${activeSlotSession.slotIndex.coerceIn(0, total - 1) + 1}/$total)" else ""
        val backLabel = if (isZh) "填入${currentSlot.label}$stepSuffix" else "Fill ${currentSlot.label}$stepSuffix"

        Surface(
          onClick = onExitSlotSession,
          shape = CircleShape,
          color = scheme.primaryContainer,
          modifier = Modifier.heightIn(min = 32.dp).testTag("ada-ideas-slot-back"),
        ) {
          Row(
            modifier = Modifier.padding(horizontal = 11.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
          ) {
            Icon(
              painterResource(R.drawable.action_chevron_left),
              contentDescription = null,
              modifier = Modifier.size(12.dp),
              tint = scheme.primary,
            )
            Text(
              text = backLabel,
              style = MaterialTheme.typography.labelMedium,
              fontWeight = FontWeight.SemiBold,
              color = scheme.primary,
              maxLines = 1,
            )
          }
        }

        currentSlot.options.forEachIndexed { idx, option ->
          Surface(
            onClick = { onSelectSlotOption(option) },
            shape = CircleShape,
            color = scheme.surface,
            modifier = Modifier.heightIn(min = 32.dp).testTag("ada-ideas-slot-option-$idx"),
          ) {
            Box(
              modifier = Modifier.padding(horizontal = 11.dp, vertical = 6.dp),
              contentAlignment = Alignment.Center,
            ) {
              Text(
                text = option,
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.Medium,
                color = scheme.onSurface,
                maxLines = 1,
              )
            }
          }
        }
      } else {
        Box {
          Box(
            modifier = Modifier
              .heightIn(min = 32.dp)
              .clip(CircleShape)
              .background(scheme.surface)
              .combinedClickable(
                onClick = onOpenSheet,
                onLongClick = { menuExpanded = true },
              )
              .testTag("ada-ideas-open-sheet"),
            contentAlignment = Alignment.Center,
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 11.dp, vertical = 6.dp),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
              Icon(
                painterResource(R.drawable.action_lightbulb),
                contentDescription = null,
                modifier = Modifier.size(14.dp),
                tint = scheme.primary,
              )
              Text(
                text = if (isZh) "灵感" else "Ideas",
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.SemiBold,
                color = scheme.onSurface,
                maxLines = 1,
              )
              if (isColdStart) {
                Box(
                  modifier = Modifier
                    .size(5.dp)
                    .background(scheme.primary, CircleShape),
                )
              }
              Icon(
                painterResource(R.drawable.action_chevron_down),
                contentDescription = null,
                modifier = Modifier.size(12.dp),
                tint = scheme.onSurfaceVariant,
              )
            }
          }

          XopcDropdownMenu(
            expanded = menuExpanded,
            onDismissRequest = { menuExpanded = false },
          ) {
            DropdownMenuItem(
              text = {
                Text(
                  if (compactOnly) {
                    if (isZh) "显示快捷场景胶囊" else "Show quick scenario pills"
                  } else {
                    if (isZh) "仅保留「灵感」胶囊" else "Keep only Ideas pill"
                  },
                )
              },
              leadingIcon = {
                Icon(
                  painterResource(R.drawable.action_lightbulb),
                  contentDescription = null,
                  modifier = Modifier.size(16.dp),
                )
              },
              onClick = {
                menuExpanded = false
                onToggleCompact()
              },
            )
          }
        }

        if (!compactOnly) {
          val quickItems = remember(isZh, isColdStart) {
            AssistantIdeasCatalog.quickCollarItems(isZh = isZh, isColdStart = isColdStart)
          }
          quickItems.forEach { item ->
            Surface(
              onClick = { onSelectQuickItem(item) },
              shape = CircleShape,
              color = scheme.surface,
              modifier = Modifier.heightIn(min = 32.dp).testTag("ada-ideas-quick-${item.id}"),
            ) {
              Row(
                modifier = Modifier.padding(horizontal = 11.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
              ) {
                Icon(
                  painterResource(AssistantIdeasCatalog.iconRes(item.iconKind)),
                  contentDescription = null,
                  modifier = Modifier.size(13.dp),
                  tint = scheme.onSurfaceVariant,
                )
                Text(
                  text = item.shortLabel,
                  style = MaterialTheme.typography.labelMedium,
                  fontWeight = FontWeight.Medium,
                  color = scheme.onSurface,
                  maxLines = 1,
                )
              }
            }
          }
        }
      }
    }
  }
}

@Composable
internal fun AssistantEmptyHeroIdeaCard(
  isZh: Boolean,
  onSelect: (AssistantIdeaItem) -> Unit,
  modifier: Modifier = Modifier,
) {
  val scheme = MaterialTheme.colorScheme
  val item = remember(isZh) { AssistantIdeasCatalog.heroColdStartItem(isZh) }
  Surface(
    onClick = { onSelect(item) },
    shape = themedCorners(XopcDesignTokens.RadiusMd),
    color = scheme.surface,
    modifier = modifier.fillMaxWidth().widthIn(max = 420.dp).testTag("ada-empty-hero-idea"),
  ) {
    Row(
      modifier = Modifier.padding(XopcDesignTokens.CardPaddingCompact),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      Box(
        modifier = Modifier
          .size(36.dp)
          .background(scheme.primaryContainer, themedCorners(10)),
        contentAlignment = Alignment.Center,
      ) {
        Icon(
          painterResource(AssistantIdeasCatalog.iconRes(item.iconKind)),
          contentDescription = null,
          modifier = Modifier.size(17.dp),
          tint = scheme.primary,
        )
      }
      Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
          text = item.title,
          style = MaterialTheme.typography.titleSmall,
          fontWeight = FontWeight.SemiBold,
          color = scheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        Text(
          text = item.subtitle,
          style = MaterialTheme.typography.bodySmall,
          color = scheme.onSurfaceVariant,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
      }
      Icon(
        painterResource(R.drawable.action_chevron_right),
        contentDescription = null,
        modifier = Modifier.size(15.dp),
        tint = scheme.onSurfaceVariant,
      )
    }
  }
}

private sealed interface ElevatorRow {
  val floorId: String
  data class FloorHeader(val floor: AssistantIdeaFloor) : ElevatorRow {
    override val floorId: String = floor.id
  }
  data class ScenarioCardRow(override val floorId: String, val item: AssistantIdeaItem) : ElevatorRow
  data class Footer(override val floorId: String, val totalCount: Int) : ElevatorRow
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AssistantIdeasSheet(
  isZh: Boolean,
  isColdStart: Boolean,
  onDismiss: () -> Unit,
  onPrefill: (AssistantIdeaItem) -> Unit,
  onDirectSend: (AssistantIdeaItem) -> Unit,
  onNavigate: (String) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val scope = rememberCoroutineScope()
  val motionAllowed = rememberMotionAllowed()

  val floors = remember(isZh, isColdStart) {
    AssistantIdeasCatalog.floors(isZh = isZh, isColdStart = isColdStart)
  }
  val rows = remember(floors) {
    buildList {
      floors.forEach { floor ->
        add(ElevatorRow.FloorHeader(floor))
        floor.items.forEach { item ->
          add(ElevatorRow.ScenarioCardRow(floor.id, item))
        }
      }
      val total = floors.sumOf { it.items.size }
      add(ElevatorRow.Footer(floors.lastOrNull()?.id.orEmpty(), total))
    }
  }
  val floorIndexMap = remember(rows) {
    buildMap {
      rows.forEachIndexed { idx, row ->
        if (row is ElevatorRow.FloorHeader) {
          put(row.floor.id, idx)
        }
      }
    }
  }

  val tabListState = rememberLazyListState()
  val contentListState = rememberLazyListState()
  var activeFloorId by remember(floors) { mutableStateOf(floors.firstOrNull()?.id.orEmpty()) }
  var jumpLockUntilMs by remember { mutableLongStateOf(0L) }

  // Scroll -> Elevator Tab bidirectional sync
  LaunchedEffect(contentListState, rows, floors) {
    snapshotFlow {
      val atBottom = !contentListState.canScrollForward && contentListState.layoutInfo.totalItemsCount > 0
      val idx = contentListState.firstVisibleItemIndex.coerceIn(0, rows.lastIndex.coerceAtLeast(0))
      atBottom to idx
    }
      .distinctUntilChanged()
      .collect { (atBottom, idx) ->
        if (System.currentTimeMillis() < jumpLockUntilMs) return@collect
        val nextFloor = if (atBottom) {
          floors.lastOrNull()?.id
        } else {
          rows.getOrNull(idx)?.floorId
        }
        if (!nextFloor.isNullOrBlank() && nextFloor != activeFloorId) {
          activeFloorId = nextFloor
          val tabIdx = floors.indexOfFirst { it.id == nextFloor }
          if (tabIdx >= 0) {
            if (motionAllowed) {
              tabListState.animateScrollToItem((tabIdx - 1).coerceAtLeast(0))
            } else {
              tabListState.scrollToItem((tabIdx - 1).coerceAtLeast(0))
            }
          }
        }
      }
  }

  fun jumpToFloor(floorId: String) {
    val targetRowIndex = floorIndexMap[floorId] ?: return
    val targetTabIndex = floors.indexOfFirst { it.id == floorId }
    jumpLockUntilMs = System.currentTimeMillis() + 450L
    activeFloorId = floorId
    scope.launch {
      if (targetTabIndex >= 0) {
        if (motionAllowed) {
          tabListState.animateScrollToItem((targetTabIndex - 1).coerceAtLeast(0))
        } else {
          tabListState.scrollToItem((targetTabIndex - 1).coerceAtLeast(0))
        }
      }
      if (motionAllowed) {
        contentListState.animateScrollToItem(targetRowIndex)
      } else {
        contentListState.scrollToItem(targetRowIndex)
      }
    }
  }

  XopcBottomSheet(
    preset = XopcSheetPreset.Medium,
    onDismissRequest = onDismiss,
  ) {
    Column(modifier = Modifier.fillMaxWidth().weight(1f, fill = false)) {
      XopcSheetHeader(
        title = if (isZh) "灵感与场景" else "Ideas & Scenarios",
        subtitle = if (isZh) "下滑浏览全部分类，点选快速填入" else "Scroll all categories, tap to fill composer",
        closeTag = "ada-ideas-sheet-close",
        onClose = onDismiss,
      )

      // Sticky Elevator Tabs
      LazyRow(
        state = tabListState,
        contentPadding = PaddingValues(horizontal = XopcDesignTokens.SheetPaddingX, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        modifier = Modifier.fillMaxWidth().testTag("ada-ideas-elevator-bar"),
      ) {
        itemsIndexed(floors, key = { _, floor -> floor.id }) { _, floor ->
          val isSelected = activeFloorId == floor.id
          Surface(
            onClick = { jumpToFloor(floor.id) },
            shape = CircleShape,
            color = if (isSelected) scheme.primaryContainer else scheme.surfaceContainerLow,
            modifier = Modifier
              .heightIn(min = 32.dp)
              .semantics { selected = isSelected }
              .testTag("ada-ideas-tab-${floor.id}"),
          ) {
            Box(
              modifier = Modifier.padding(horizontal = 13.dp, vertical = 6.dp),
              contentAlignment = Alignment.Center,
            ) {
              Text(
                text = floor.label,
                style = MaterialTheme.typography.labelMedium,
                fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                color = if (isSelected) scheme.primary else scheme.onSurfaceVariant,
                maxLines = 1,
              )
            }
          }
        }
      }

      // All-floors Continuous Elevator List
      LazyColumn(
        state = contentListState,
        contentPadding = PaddingValues(
          start = XopcDesignTokens.SheetPaddingX,
          end = XopcDesignTokens.SheetPaddingX,
          top = 8.dp,
          bottom = 32.dp,
        ),
        verticalArrangement = Arrangement.spacedBy(9.dp),
        modifier = Modifier.fillMaxWidth().weight(1f).testTag("ada-ideas-sheet-scroll"),
      ) {
        itemsIndexed(
          items = rows,
          key = { idx, row ->
            when (row) {
              is ElevatorRow.FloorHeader -> "floor-${row.floor.id}"
              is ElevatorRow.ScenarioCardRow -> "card-${row.floorId}-${row.item.id}-$idx"
              is ElevatorRow.Footer -> "footer"
            }
          },
        ) { idx, row ->
          when (row) {
            is ElevatorRow.FloorHeader -> {
              val isActiveFloor = activeFloorId == row.floor.id
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .padding(top = if (idx == 0) 2.dp else 12.dp, bottom = 2.dp, start = 2.dp, end = 2.dp)
                  .testTag("ada-ideas-floor-${row.floor.id}"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
              ) {
                Box(
                  modifier = Modifier
                    .size(6.dp)
                    .background(
                      if (isActiveFloor) scheme.primary else scheme.onSurfaceVariant.copy(alpha = 0.35f),
                      CircleShape,
                    ),
                )
                Text(
                  text = row.floor.label,
                  style = MaterialTheme.typography.labelLarge,
                  fontWeight = FontWeight.SemiBold,
                  color = scheme.onSurface,
                )
                Spacer(modifier = Modifier.weight(1f))
                Text(
                  text = row.floor.subtitle,
                  style = MaterialTheme.typography.labelSmall,
                  color = scheme.onSurfaceVariant,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                )
              }
            }

            is ElevatorRow.ScenarioCardRow -> {
              AssistantIdeaCard(
                item = row.item,
                isZh = isZh,
                onTapCard = {
                  onDismiss()
                  val href = row.item.navigateHref
                  if (href != null) {
                    onNavigate(href)
                  } else {
                    onPrefill(row.item)
                  }
                },
                onTapDirectSend = {
                  onDismiss()
                  onDirectSend(row.item)
                },
              )
            }

            is ElevatorRow.Footer -> {
              Column(
                modifier = Modifier
                  .fillMaxWidth()
                  .padding(top = 12.dp, bottom = 96.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp),
              ) {
                Text(
                  text = if (isZh) {
                    "已浏览全部 ${row.totalCount} 个场景 · 也可以直接告诉 Ada 你想做什么"
                  } else {
                    "Browsed all ${row.totalCount} scenarios · or just tell Ada what you need"
                  },
                  style = MaterialTheme.typography.labelSmall,
                  color = scheme.onSurfaceVariant,
                  textAlign = TextAlign.Center,
                )
                floors.firstOrNull()?.let { firstFloor ->
                  Surface(
                    onClick = { jumpToFloor(firstFloor.id) },
                    shape = CircleShape,
                    color = scheme.surfaceContainerLow,
                    modifier = Modifier
                      .heightIn(min = XopcDesignTokens.ButtonHeightSm)
                      .testTag("ada-ideas-back-to-top"),
                  ) {
                    Box(
                      modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                      contentAlignment = Alignment.Center,
                    ) {
                      Text(
                        text = if (isZh) "回到顶部" else "Back to top",
                        style = MaterialTheme.typography.labelMedium,
                        fontWeight = FontWeight.Medium,
                        color = scheme.onSurfaceVariant,
                      )
                    }
                  }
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
private fun AssistantIdeaCard(
  item: AssistantIdeaItem,
  isZh: Boolean,
  onTapCard: () -> Unit,
  onTapDirectSend: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val attention = LocalAttentionColors.current
  val status = LocalStatusColors.current

  val badgeBg = when (item.tone) {
    AssistantIdeaTone.ACCENT -> scheme.primaryContainer
    AssistantIdeaTone.NEUTRAL -> scheme.surfaceContainerHigh
    AssistantIdeaTone.WARNING -> attention.fill
    AssistantIdeaTone.SUCCESS -> status.successSoft
  }
  val badgeFg = when (item.tone) {
    AssistantIdeaTone.ACCENT -> scheme.primary
    AssistantIdeaTone.NEUTRAL -> scheme.onSurfaceVariant
    AssistantIdeaTone.WARNING -> attention.foreground
    AssistantIdeaTone.SUCCESS -> status.success
  }

  Surface(
    onClick = onTapCard,
    shape = themedCorners(XopcDesignTokens.RadiusMd),
    color = scheme.surfaceContainerLow,
    modifier = Modifier.fillMaxWidth().testTag("ada-ideas-card-${item.id}"),
  ) {
    Column(
      modifier = Modifier.padding(XopcDesignTokens.CardPaddingCompact),
      verticalArrangement = Arrangement.spacedBy(9.dp),
    ) {
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        Box(
          modifier = Modifier
            .size(34.dp)
            .background(badgeBg, themedCorners(10)),
          contentAlignment = Alignment.Center,
        ) {
          Icon(
            painterResource(AssistantIdeasCatalog.iconRes(item.iconKind)),
            contentDescription = null,
            modifier = Modifier.size(16.dp),
            tint = badgeFg,
          )
        }
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
          Text(
            text = item.title,
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
            color = scheme.onSurface,
          )
          Text(
            text = item.subtitle,
            style = MaterialTheme.typography.bodySmall,
            color = scheme.onSurfaceVariant,
          )
        }
        if (item.directSend) {
          val sendLabel = if (isZh) "直接发送" else "Send now"
          Surface(
            onClick = onTapDirectSend,
            shape = CircleShape,
            color = scheme.surface,
            modifier = Modifier
              .size(32.dp)
              .semantics { contentDescription = sendLabel }
              .testTag("ada-ideas-direct-${item.id}"),
          ) {
            Box(contentAlignment = Alignment.Center) {
              Icon(
                painterResource(R.drawable.action_arrow_up),
                contentDescription = null,
                modifier = Modifier.size(14.dp),
                tint = scheme.primary,
              )
            }
          }
        } else if (item.navigateHref != null) {
          Icon(
            painterResource(R.drawable.action_chevron_right),
            contentDescription = null,
            modifier = Modifier.size(15.dp),
            tint = scheme.onSurfaceVariant,
          )
        }
      }

      if (item.navigateHref == null) {
        val placeholder = if (isZh) "待填入" else "fill in"
        val segments = remember(item.prompt, placeholder) {
          AssistantIdeasCatalog.parsePromptSegments(item.prompt, placeholder)
        }
        val annotated = remember(segments, scheme.primary, scheme.onSurfaceVariant) {
          buildAnnotatedString {
            segments.forEach { seg ->
              if (seg.isSlot) {
                withStyle(SpanStyle(color = scheme.primary, fontWeight = FontWeight.Medium)) {
                  append(seg.text)
                }
              } else {
                withStyle(SpanStyle(color = scheme.onSurfaceVariant)) {
                  append(seg.text)
                }
              }
            }
          }
        }
        Box(
          modifier = Modifier
            .fillMaxWidth()
            .background(scheme.surface, themedCorners(10))
            .padding(horizontal = 10.dp, vertical = 8.dp),
        ) {
          Text(
            text = annotated,
            fontSize = 12.sp,
            lineHeight = 18.sp,
          )
        }
      }
    }
  }
}
