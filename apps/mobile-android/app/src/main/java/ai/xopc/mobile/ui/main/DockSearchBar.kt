package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

internal val ROOT_DOCK_CONTROL_HEIGHT = 48.dp
internal val ROOT_DOCK_HORIZONTAL_PADDING = 12.dp
internal val ROOT_DOCK_SHADOW_ELEVATION = 3.dp
internal val ROOT_DOCK_TOP_PADDING = 4.dp
internal val ROOT_DOCK_TAB_SPACING = 8.dp - FLOATING_TAB_BAR_TOP_PADDING
internal val ROOT_DOCK_KEYBOARD_SPACING = 6.dp

internal fun Modifier.dockBackdrop(canvas: Color): Modifier = drawBehind {
  val fadeAbove = 16.dp.toPx()
  val fieldMidpoint = (ROOT_DOCK_TOP_PADDING + ROOT_DOCK_CONTROL_HEIGHT / 2).toPx().coerceAtMost(size.height)
  val span = fadeAbove + fieldMidpoint
  drawRect(
    brush = Brush.verticalGradient(
      0f to canvas.copy(alpha = 0f),
      fadeAbove / span to canvas.copy(alpha = 0.64f),
      1f to canvas,
      startY = -fadeAbove,
      endY = fieldMidpoint,
    ),
    topLeft = Offset(0f, -fadeAbove),
    size = Size(size.width, span),
  )
  drawRect(
    color = canvas,
    topLeft = Offset(0f, fieldMidpoint),
    size = Size(size.width, size.height - fieldMidpoint),
  )
}

@Composable
internal fun rememberTabDockSearch(
  gatewayScope: Pair<String, String>?,
  tab: MobileTab,
  route: MobileRoute?,
  overlayVisible: Boolean,
): TabDockSearch {
  val search = remember(gatewayScope, tab, route) { TabDockSearch(tab) }
  LaunchedEffect(overlayVisible) {
    if (overlayVisible) search.close()
  }
  return search
}

@Stable
internal class TabDockSearch(private val tab: MobileTab) {
  var open by mutableStateOf(false)
    private set
  var query by mutableStateOf("")
    private set
  private var workbenchLabel by mutableIntStateOf(R.string.dock_search_progress)
  private var moreEditing by mutableStateOf(false)

  fun setWorkbenchTitle(title: Int) {
    workbenchLabel = title
  }

  fun updateMoreEditing(editing: Boolean) {
    moreEditing = editing
    if (editing) close()
  }

  fun isVisible(atRoot: Boolean, keyboardVisible: Boolean, overlayVisible: Boolean): Boolean =
    atRoot && tab != MobileTab.Conversations && tab != MobileTab.Ada &&
      !moreEditing && !overlayVisible && (open || !keyboardVisible)

  fun close() {
    open = false
    query = ""
  }

  @Composable
  fun Content() {
    val label = when (tab) {
      MobileTab.Workbench -> workbenchLabel
      MobileTab.Notes -> R.string.notes_search
      MobileTab.Library -> R.string.notes_search_files
      is MobileTab.PinnedSpace -> R.string.dock_search_page
      else -> R.string.dock_search_hint
    }
    DockSearchBar(
      label = stringResource(label), expanded = open, query = query,
      onOpen = { open = true }, onChange = { query = it }, onClose = ::close,
    )
  }
}

@Composable
internal fun DockSearchBar(
  label: String,
  expanded: Boolean,
  query: String,
  onOpen: () -> Unit,
  onChange: (String) -> Unit,
  onClose: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val focus = LocalFocusManager.current
  val keyboard = LocalSoftwareKeyboardController.current
  val fill = floatingPillSurfaceColor(scheme)
  val fieldSurface = Modifier.height(ROOT_DOCK_CONTROL_HEIGHT)
    .shadow(ROOT_DOCK_SHADOW_ELEVATION, themedCorners(XopcDesignTokens.RadiusComposer)).background(fill)
  Row(
    Modifier.fillMaxWidth().then(if (expanded) Modifier.navigationBarsPadding() else Modifier)
      .padding(start = ROOT_DOCK_HORIZONTAL_PADDING, end = ROOT_DOCK_HORIZONTAL_PADDING, top = ROOT_DOCK_TOP_PADDING,
        bottom = if (expanded) ROOT_DOCK_KEYBOARD_SPACING else ROOT_DOCK_TAB_SPACING)
      .testTag("dock-search-bar"),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    if (expanded) {
      BasicTextField(
        value = query,
        onValueChange = { onChange(it.take(160)) },
        modifier = Modifier.weight(1f).then(fieldSurface)
          .then(searchInputFocus()).testTag("dock-search-input"),
        textStyle = MaterialTheme.typography.bodyLarge.copy(color = scheme.onSurface),
        cursorBrush = SolidColor(scheme.primary),
        singleLine = true,
        keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = {
          focus.clearFocus()
          keyboard?.hide()
        }),
        decorationBox = { field ->
          Row(
            Modifier.fillMaxWidth().padding(horizontal = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
          ) {
            Icon(painterResource(R.drawable.action_search), null, Modifier.size(21.dp))
            Box(Modifier.weight(1f)) {
              if (query.isEmpty()) Text(label, color = scheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
              field()
            }
          }
        },
      )
      IconButton(
        onClick = {
          focus.clearFocus()
          keyboard?.hide()
          onClose()
        },
        modifier = Modifier.size(ROOT_DOCK_CONTROL_HEIGHT).background(fill, CircleShape).testTag("dock-search-close"),
      ) {
        Icon(painterResource(R.drawable.action_close), stringResource(R.string.assistant_close), Modifier.size(22.dp))
      }
    } else {
      Box(
        Modifier.weight(1f).then(fieldSurface)
          .clickable(role = Role.Button, onClick = onOpen).testTag("dock-search-open"),
      ) {
        Icon(
          painterResource(R.drawable.action_search), null,
          Modifier.align(Alignment.CenterStart).padding(start = 14.dp).size(21.dp),
        )
        Text(label, Modifier.align(Alignment.Center).padding(horizontal = 44.dp),
          color = scheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
      }
    }
  }
}
