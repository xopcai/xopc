package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.CapabilityItem
import ai.xopc.mobile.theme.LocalStatusColors
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp

internal const val ELEVATOR_SECTION_INSTALLED = "mine"
internal const val ELEVATOR_SECTION_DEVICE = "device"
internal const val ELEVATOR_SECTION_AVAILABLE = "available"
internal const val ELEVATOR_FALLBACK_CATEGORY = "custom"

internal data class ElevatorTab(
  val id: String,
  val title: String,
  val testTag: String,
  val showIndicatorDot: Boolean = false,
)

internal data class CapabilityCategorySection(
  val id: String,
  val title: String,
  val items: List<CapabilityItem>,
)

private val installedGroupPriority = mapOf(
  "attention" to 0,
  "connected" to 1,
  "installed" to 2,
  "configured" to 3,
  "disabled" to 4,
)

internal fun buildConnectionElevatorSections(
  items: List<CapabilityItem>,
  includeInstalledSection: Boolean,
  installedTitle: String,
  fallbackCategoryTitle: String,
): List<CapabilityCategorySection> {
  val hasStoreCategories = items.any { !it.storeCategory.isNullOrBlank() }
  if (!hasStoreCategories) return emptyList()

  val sections = ArrayList<CapabilityCategorySection>()
  if (includeInstalledSection) {
    val installed = items.filter { it.group != "available" }
      .sortedBy { installedGroupPriority[it.group] ?: 99 }
    if (installed.isNotEmpty()) {
      sections += CapabilityCategorySection(ELEVATOR_SECTION_INSTALLED, installedTitle, installed)
    }
  }
  val available = if (includeInstalledSection) items.filter { it.group == "available" } else items
  sections += groupStoreCategories(available, fallbackCategoryTitle)
  return sections
}

internal fun groupStoreCategories(
  items: List<CapabilityItem>,
  fallbackCategoryTitle: String,
): List<CapabilityCategorySection> {
  val order = ArrayList<String>()
  val labels = HashMap<String, String>()
  val grouped = HashMap<String, MutableList<CapabilityItem>>()

  for (item in items) {
    val rawId = item.storeCategory?.trim().orEmpty()
    val id = rawId.ifEmpty { ELEVATOR_FALLBACK_CATEGORY }
    if (id !in grouped) {
      order += id
      val rawLabel = item.storeCategoryLabel?.trim().orEmpty()
      labels[id] = if (rawId.isEmpty()) fallbackCategoryTitle else rawLabel.ifEmpty { id }
      grouped[id] = ArrayList()
    }
    grouped.getValue(id).add(item)
  }

  val fallbackIdx = order.indexOf(ELEVATOR_FALLBACK_CATEGORY)
  if (fallbackIdx >= 0 && order.size > 1) {
    order.removeAt(fallbackIdx)
    order.add(ELEVATOR_FALLBACK_CATEGORY)
  }

  return order.mapNotNull { id ->
    val rows = grouped[id].orEmpty()
    if (rows.isEmpty()) null else CapabilityCategorySection(id, labels[id] ?: id, rows)
  }
}

internal fun buildSkillStoreElevatorSections(
  items: List<CapabilityItem>,
  categories: List<Pair<String, String>>,
  fallbackCategoryTitle: String,
): List<CapabilityCategorySection> {
  val hasStoreCategories = items.any { !it.storeCategory.isNullOrBlank() }
  if (!hasStoreCategories) return emptyList()

  val knownIds = categories.map { it.first }.toSet()
  val grouped = HashMap<String, MutableList<CapabilityItem>>()
  val extraOrder = ArrayList<String>()
  val extraLabels = HashMap<String, String>()

  for (item in items) {
    val rawId = item.storeCategory?.trim().orEmpty()
    val id = rawId.ifEmpty { ELEVATOR_FALLBACK_CATEGORY }
    if (id !in knownIds && id != ELEVATOR_FALLBACK_CATEGORY && id !in grouped) {
      extraOrder += id
      extraLabels[id] = item.storeCategoryLabel?.trim().orEmpty().ifEmpty { id }
    }
    grouped.getOrPut(id) { ArrayList() }.add(item)
  }

  val sections = ArrayList<CapabilityCategorySection>()
  for ((id, label) in categories) {
    val rows = grouped[id].orEmpty()
    if (rows.isNotEmpty()) sections += CapabilityCategorySection(id, label, rows)
  }
  for (id in extraOrder) {
    val rows = grouped[id].orEmpty()
    if (rows.isNotEmpty()) sections += CapabilityCategorySection(id, extraLabels[id] ?: id, rows)
  }
  val fallbackRows = grouped[ELEVATOR_FALLBACK_CATEGORY].orEmpty()
  if (fallbackRows.isNotEmpty() && ELEVATOR_FALLBACK_CATEGORY !in knownIds) {
    sections += CapabilityCategorySection(ELEVATOR_FALLBACK_CATEGORY, fallbackCategoryTitle, fallbackRows)
  }
  return sections
}

internal fun resolveElevatorActiveSection(
  orderedSectionIds: List<String>,
  sectionStartIndices: Map<String, Int>,
  firstVisibleItemIndex: Int,
  canScrollForward: Boolean,
  canScrollBackward: Boolean,
): String? {
  if (orderedSectionIds.isEmpty()) return null
  if (!canScrollForward && canScrollBackward) {
    return orderedSectionIds.last()
  }
  var active: String? = null
  for (id in orderedSectionIds) {
    val start = sectionStartIndices[id] ?: continue
    if (start <= firstVisibleItemIndex) {
      active = id
    } else {
      break
    }
  }
  return active ?: orderedSectionIds.first()
}

@Composable
internal fun ElevatorCategoryBar(
  tabs: List<ElevatorTab>,
  activeId: String?,
  onSelect: (String) -> Unit,
  modifier: Modifier = Modifier,
  contentPadding: PaddingValues = PaddingValues(horizontal = 16.dp, vertical = 4.dp),
) {
  val scheme = MaterialTheme.colorScheme
  val statusColors = LocalStatusColors.current
  val chipState = rememberLazyListState()

  LaunchedEffect(activeId, tabs) {
    val index = tabs.indexOfFirst { it.id == activeId }
    if (index < 0) return@LaunchedEffect
    val layout = chipState.layoutInfo
    val visible = layout.visibleItemsInfo.firstOrNull { it.index == index }
    val fullyVisible = visible != null &&
      visible.offset >= layout.viewportStartOffset &&
      visible.offset + visible.size <= layout.viewportEndOffset
    if (!fullyVisible) {
      val viewportWidth = (layout.viewportEndOffset - layout.viewportStartOffset).coerceAtLeast(0)
      val chipWidth = visible?.size ?: 0
      val centerOffset = if (viewportWidth > 0 && chipWidth > 0) -((viewportWidth - chipWidth) / 2) else -32
      chipState.animateScrollToItem(index, scrollOffset = centerOffset)
    }
  }

  LazyRow(
    state = chipState,
    modifier = modifier.fillMaxWidth(),
    contentPadding = contentPadding,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    items(tabs, key = { it.id }) { tab ->
      val isSelected = activeId == tab.id
      Surface(
        onClick = { onSelect(tab.id) },
        shape = CircleShape,
        color = if (isSelected) scheme.onSurface else scheme.surfaceContainer,
        modifier = Modifier
          .heightIn(min = 34.dp)
          .semantics { selected = isSelected }
          .testTag(tab.testTag),
      ) {
        Row(
          modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          if (tab.showIndicatorDot) {
            Box(
              Modifier
                .size(6.dp)
                .clip(CircleShape)
                .background(statusColors.success),
            )
          }
          Text(
            text = tab.title,
            style = MaterialTheme.typography.labelLarge,
            fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
            color = if (isSelected) scheme.surface else scheme.onSurfaceVariant,
            maxLines = 1,
          )
        }
      }
    }
  }
}
