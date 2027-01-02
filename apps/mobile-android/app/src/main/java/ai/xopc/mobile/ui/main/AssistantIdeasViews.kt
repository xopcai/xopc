package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.material3.BottomSheetDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.launch

@Composable
internal fun AssistantIdeasCollarChips(
  isZh: Boolean,
  isColdStart: Boolean,
  activeSlotSession: AssistantIdeaSlotSession?,
  onOpenSheet: () -> Unit,
  onSelectSlotOption: (String) -> Unit,
  onExitSlotSession: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme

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
        Surface(
          onClick = onOpenSheet,
          shape = CircleShape,
          color = scheme.surface,
          modifier = Modifier.heightIn(min = 32.dp).testTag("ada-ideas-open-sheet"),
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
  data class FloorSection(val floor: AssistantIdeaFloor) : ElevatorRow {
    override val floorId: String = floor.id
  }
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
        add(ElevatorRow.FloorSection(floor))
      }
      val total = floors.sumOf { it.items.size }
      add(ElevatorRow.Footer(floors.lastOrNull()?.id.orEmpty(), total))
    }
  }
  val floorIndexMap = remember(rows) {
    buildMap {
      rows.forEachIndexed { idx, row ->
        if (row is ElevatorRow.FloorSection) {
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
      val atBottom =
        !contentListState.canScrollForward &&
          contentListState.canScrollBackward &&
          contentListState.layoutInfo.totalItemsCount > 0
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
    preset = XopcSheetPreset.Large,
    onDismissRequest = onDismiss,
    containerColor = scheme.background,
    dragHandle = {
      Box(
        modifier = Modifier.fillMaxWidth().background(scheme.surface),
        contentAlignment = Alignment.Center,
      ) {
        BottomSheetDefaults.DragHandle()
      }
    },
  ) {
    Column(modifier = Modifier.fillMaxWidth().weight(1f, fill = false)) {
      // Compact inline header: horizontal category tabs + close button
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .background(scheme.surface)
          .padding(start = 12.dp, end = 8.dp, top = 2.dp, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        CompositionLocalProvider(LocalMinimumInteractiveComponentSize provides Dp.Unspecified) {
          LazyRow(
            state = tabListState,
            contentPadding = PaddingValues(horizontal = 2.dp, vertical = 2.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            modifier = Modifier.weight(1f).testTag("ada-ideas-elevator-bar"),
          ) {
            itemsIndexed(floors, key = { _, floor -> floor.id }) { _, floor ->
              val isSelected = activeFloorId == floor.id
              Surface(
                onClick = { jumpToFloor(floor.id) },
                shape = CircleShape,
                color = if (isSelected) scheme.primaryContainer else Color.Transparent,
                modifier = Modifier
                  .heightIn(min = 32.dp)
                  .semantics { selected = isSelected }
                  .testTag("ada-ideas-tab-${floor.id}"),
              ) {
                Box(
                  modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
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
        }

        XopcSheetHeaderIconButton(
          iconRes = R.drawable.action_close,
          contentDescription = stringResource(R.string.assistant_close),
          onClick = onDismiss,
          modifier = Modifier.testTag("ada-ideas-sheet-close"),
        )
      }

      HorizontalDivider(
        thickness = 0.5.dp,
        color = scheme.outlineVariant.copy(alpha = 0.7f),
      )

      // Grouped inset list across all categories
      LazyColumn(
        state = contentListState,
        contentPadding = PaddingValues(
          start = 14.dp,
          end = 14.dp,
          top = 12.dp,
          bottom = 32.dp,
        ),
        verticalArrangement = Arrangement.spacedBy(14.dp),
        modifier = Modifier
          .fillMaxWidth()
          .weight(1f)
          .background(scheme.background)
          .testTag("ada-ideas-sheet-scroll"),
      ) {
        itemsIndexed(
          items = rows,
          key = { _, row ->
            when (row) {
              is ElevatorRow.FloorSection -> "floor-${row.floor.id}"
              is ElevatorRow.Footer -> "footer"
            }
          },
        ) { _, row ->
          when (row) {
            is ElevatorRow.FloorSection -> {
              Column(
                modifier = Modifier
                  .fillMaxWidth()
                  .testTag("ada-ideas-floor-${row.floor.id}"),
                verticalArrangement = Arrangement.spacedBy(6.dp),
              ) {
                Row(
                  modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 4.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                  Text(
                    text = row.floor.label,
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.SemiBold,
                    color = scheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                  )
                  Spacer(modifier = Modifier.weight(1f))
                  Text(
                    text = row.floor.subtitle,
                    style = MaterialTheme.typography.labelSmall,
                    color = scheme.onSurfaceVariant.copy(alpha = 0.72f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                  )
                }

                Surface(
                  shape = themedCorners(XopcDesignTokens.RadiusMd),
                  color = scheme.surface,
                  border = BorderStroke(0.5.dp, scheme.outlineVariant.copy(alpha = 0.55f)),
                  modifier = Modifier.fillMaxWidth(),
                ) {
                  Column(modifier = Modifier.fillMaxWidth()) {
                    row.floor.items.forEachIndexed { itemIdx, item ->
                      if (itemIdx > 0) {
                        HorizontalDivider(
                          modifier = Modifier.padding(start = 52.dp, end = 12.dp),
                          thickness = 0.5.dp,
                          color = scheme.outlineVariant.copy(alpha = 0.6f),
                        )
                      }
                      AssistantIdeaRow(
                        item = item,
                        isZh = isZh,
                        onTapCard = {
                          onDismiss()
                          val href = item.navigateHref
                          if (href != null) {
                            onNavigate(href)
                          } else {
                            onPrefill(item)
                          }
                        },
                        onTapDirectSend = {
                          onDismiss()
                          onDirectSend(item)
                        },
                      )
                    }
                  }
                }
              }
            }

            is ElevatorRow.Footer -> {
              Column(
                modifier = Modifier
                  .fillMaxWidth()
                  .padding(top = 6.dp, bottom = 72.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(10.dp),
              ) {
                Text(
                  text = if (isZh) {
                    "共 ${row.totalCount} 个场景 · 也可直接告诉 Ada 你想做什么"
                  } else {
                    "${row.totalCount} scenarios · or just tell Ada what you need"
                  },
                  style = MaterialTheme.typography.labelSmall,
                  color = scheme.onSurfaceVariant.copy(alpha = 0.78f),
                  textAlign = TextAlign.Center,
                )
                floors.firstOrNull()?.let { firstFloor ->
                  CompositionLocalProvider(LocalMinimumInteractiveComponentSize provides Dp.Unspecified) {
                    Surface(
                      onClick = { jumpToFloor(firstFloor.id) },
                      shape = CircleShape,
                      color = scheme.surface,
                      border = BorderStroke(0.5.dp, scheme.outlineVariant.copy(alpha = 0.6f)),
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
}

@Composable
private fun AssistantIdeaRow(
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
    AssistantIdeaTone.NEUTRAL -> scheme.surfaceContainerLow
    AssistantIdeaTone.WARNING -> attention.fill
    AssistantIdeaTone.SUCCESS -> status.successSoft
  }
  val badgeFg = when (item.tone) {
    AssistantIdeaTone.ACCENT -> scheme.primary
    AssistantIdeaTone.NEUTRAL -> scheme.onSurfaceVariant
    AssistantIdeaTone.WARNING -> attention.foreground
    AssistantIdeaTone.SUCCESS -> status.success
  }

  Row(
    modifier = Modifier
      .fillMaxWidth()
      .clickable(onClick = onTapCard)
      .padding(horizontal = 12.dp, vertical = 11.dp)
      .testTag("ada-ideas-card-${item.id}"),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(10.dp),
  ) {
    Box(
      modifier = Modifier
        .size(30.dp)
        .background(badgeBg, themedCorners(9)),
      contentAlignment = Alignment.Center,
    ) {
      Icon(
        painterResource(AssistantIdeasCatalog.iconRes(item.iconKind)),
        contentDescription = null,
        modifier = Modifier.size(15.dp),
        tint = badgeFg,
      )
    }
    Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
      Text(
        text = item.title,
        style = MaterialTheme.typography.titleSmall,
        fontWeight = FontWeight.Medium,
        color = scheme.onSurface,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
      )
      Text(
        text = item.subtitle,
        style = MaterialTheme.typography.bodySmall,
        color = scheme.onSurfaceVariant,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
    }
    if (item.directSend) {
      val sendLabel = if (isZh) "直接发送" else "Send now"
      CompositionLocalProvider(LocalMinimumInteractiveComponentSize provides Dp.Unspecified) {
        Surface(
          onClick = onTapDirectSend,
          shape = CircleShape,
          color = scheme.primaryContainer,
          modifier = Modifier
            .size(30.dp)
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
      }
    } else if (item.navigateHref != null) {
      Icon(
        painterResource(R.drawable.action_chevron_right),
        contentDescription = null,
        modifier = Modifier.size(15.dp),
        tint = scheme.onSurfaceVariant.copy(alpha = 0.7f),
      )
    }
  }
}
