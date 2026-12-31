package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.theme.themedCorners
import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

internal val ROOT_DOCK_CONTROL_HEIGHT = 48.dp
internal val ROOT_DOCK_HORIZONTAL_PADDING = 12.dp
internal val ROOT_DOCK_SHADOW_ELEVATION = 3.dp
internal val ROOT_DOCK_TOP_PADDING = 4.dp
internal val ROOT_DOCK_TAB_SPACING = 8.dp - FLOATING_TAB_BAR_TOP_PADDING
internal val ROOT_DOCK_KEYBOARD_SPACING = 6.dp
internal val BOTTOM_SEARCH_CLEARANCE = 76.dp

internal fun resolveBottomDockInset(isRootTab: Boolean, searchOpen: Boolean, bottomChromeInset: Dp): Dp =
  if (searchOpen || !isRootTab) 0.dp else bottomChromeInset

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
  var externalOpen by mutableStateOf(false)
    private set
  var query by mutableStateOf("")
    private set
  var dismissRevision by mutableIntStateOf(0)
    private set
  private var moreEditing by mutableStateOf(false)

  val anyOpen: Boolean
    get() = open || externalOpen

  fun updateExternalOpen(isOpen: Boolean) {
    externalOpen = isOpen
  }

  fun updateMoreEditing(editing: Boolean) {
    moreEditing = editing
    if (editing) close()
  }

  fun isVisible(atRoot: Boolean, keyboardVisible: Boolean, overlayVisible: Boolean): Boolean =
    atRoot && tab != MobileTab.Conversations && tab != MobileTab.Ada && tab != MobileTab.Notes &&
      tab != MobileTab.Automations && tab != MobileTab.Library && !moreEditing && !overlayVisible && (open || !keyboardVisible)

  fun close() {
    open = false
    externalOpen = false
    query = ""
    dismissRevision++
  }

  @Composable
  fun Content() {
    val label = when (tab) {
      MobileTab.Notes -> R.string.notes_search
      MobileTab.Automations -> R.string.automation_search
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
  val motionAllowed = rememberMotionAllowed()
  val fill = floatingPillSurfaceColor(scheme)
  val fieldSurface = Modifier.height(ROOT_DOCK_CONTROL_HEIGHT)
    .shadow(ROOT_DOCK_SHADOW_ELEVATION, themedCorners(XopcDesignTokens.RadiusComposer)).background(fill)
  Box(
    Modifier.fillMaxWidth().then(if (expanded) Modifier.navigationBarsPadding() else Modifier)
      .padding(start = ROOT_DOCK_HORIZONTAL_PADDING, end = ROOT_DOCK_HORIZONTAL_PADDING, top = ROOT_DOCK_TOP_PADDING,
        bottom = if (expanded) ROOT_DOCK_KEYBOARD_SPACING else ROOT_DOCK_TAB_SPACING)
      .testTag("dock-search-bar"),
  ) {
    AnimatedContent(
      targetState = expanded,
      transitionSpec = {
        if (!motionAllowed) {
          fadeIn(tween(0)) togetherWith fadeOut(tween(0))
        } else {
          (fadeIn(tween(220)) + scaleIn(initialScale = 0.96f, animationSpec = tween(220))) togetherWith
            (fadeOut(tween(150)) + scaleOut(targetScale = 0.96f, animationSpec = tween(150)))
        }
      },
      label = "dock-search-morph",
    ) { isExpanded ->
      Row(
        Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        if (isExpanded) {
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
                Modifier.fillMaxWidth().padding(start = 14.dp, end = if (query.isNotEmpty()) 8.dp else 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
              ) {
                Icon(painterResource(R.drawable.action_search), null, Modifier.size(21.dp), tint = scheme.onSurface)
                Box(Modifier.weight(1f)) {
                  if (query.isEmpty()) Text(label, style = MaterialTheme.typography.bodyLarge, color = scheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                  field()
                }
                if (query.isNotEmpty()) {
                  Box(
                    modifier = Modifier.size(28.dp).clip(CircleShape).clickable(role = Role.Button) { onChange("") },
                    contentAlignment = Alignment.Center,
                  ) {
                    Icon(
                      painterResource(R.drawable.action_close),
                      contentDescription = stringResource(R.string.conversations_clear),
                      tint = scheme.onSurfaceVariant,
                      modifier = Modifier.size(16.dp),
                    )
                  }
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
            modifier = Modifier
              .size(ROOT_DOCK_CONTROL_HEIGHT)
              .shadow(ROOT_DOCK_SHADOW_ELEVATION, CircleShape)
              .background(fill, CircleShape)
              .testTag("dock-search-close"),
          ) {
            Icon(painterResource(R.drawable.action_close), stringResource(R.string.assistant_close), Modifier.size(22.dp), tint = scheme.onSurface)
          }
        } else {
          Box(
            Modifier.weight(1f).then(fieldSurface)
              .clickable(role = Role.Button, onClick = onOpen).testTag("dock-search-open"),
          ) {
            Icon(
              painterResource(R.drawable.action_search), null,
              Modifier.align(Alignment.CenterStart).padding(start = 14.dp).size(21.dp),
              tint = scheme.onSurfaceVariant,
            )
            Text(label, Modifier.align(Alignment.Center).padding(horizontal = 44.dp),
              style = MaterialTheme.typography.bodyLarge,
              color = scheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
          }
        }
      }
    }
  }
}

/** Unified bottom-docked floating pill search bar for sub-pages (Files, Capabilities, Library, Automations, Projects, Tasks, Memory). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun PageBottomSearchBar(
  label: String,
  expanded: Boolean,
  query: String,
  onOpen: () -> Unit,
  onChange: (String) -> Unit,
  onCollapse: () -> Unit,
  onClose: () -> Unit,
  onSubmit: () -> Unit = {},
  maxLength: Int = 160,
  autoFocus: Boolean = true,
  bottomInset: Dp = 0.dp,
  hasTabBarBelow: Boolean = false,
  backdropColor: Color = MaterialTheme.colorScheme.background,
  openTag: String = "page-search-open",
  inputTag: String = "page-search-input",
  clearTag: String = "$inputTag-clear",
  closeTag: String = "$openTag-close",
  modifier: Modifier = Modifier,
) {
  val scheme = MaterialTheme.colorScheme
  val focus = LocalFocusManager.current
  val keyboard = LocalSoftwareKeyboardController.current
  val motionAllowed = rememberMotionAllowed()
  val imeVisible = WindowInsets.isImeVisible
  var keyboardSeenWhileOpen by remember { mutableStateOf(false) }

  LaunchedEffect(expanded, imeVisible) {
    if (!expanded) {
      keyboardSeenWhileOpen = false
    } else if (imeVisible) {
      keyboardSeenWhileOpen = true
    } else if (keyboardSeenWhileOpen) {
      keyboardSeenWhileOpen = false
      onCollapse()
    }
  }

  val fill = floatingPillSurfaceColor(scheme)
  val trimmed = query.trim()
  val hasActiveQuery = trimmed.isNotEmpty()
  val bottomSpacing = bottomInset + when {
    expanded -> ROOT_DOCK_KEYBOARD_SPACING
    hasTabBarBelow -> ROOT_DOCK_TAB_SPACING
    else -> 8.dp
  }
  val fieldSurface = Modifier
    .height(ROOT_DOCK_CONTROL_HEIGHT)
    .shadow(ROOT_DOCK_SHADOW_ELEVATION, themedCorners(XopcDesignTokens.RadiusComposer))
    .background(fill)

  Box(
    modifier = modifier
      .fillMaxWidth()
      .dockBackdrop(backdropColor)
      .padding(
        start = ROOT_DOCK_HORIZONTAL_PADDING,
        end = ROOT_DOCK_HORIZONTAL_PADDING,
        top = ROOT_DOCK_TOP_PADDING,
        bottom = bottomSpacing,
      )
      .testTag("page-bottom-search-bar"),
  ) {
    AnimatedContent(
      targetState = expanded,
      transitionSpec = {
        if (!motionAllowed) {
          fadeIn(tween(0)) togetherWith fadeOut(tween(0))
        } else {
          (fadeIn(tween(220)) + scaleIn(initialScale = 0.96f, animationSpec = tween(220))) togetherWith
            (fadeOut(tween(150)) + scaleOut(targetScale = 0.96f, animationSpec = tween(150)))
        }
      },
      label = "page-bottom-search-morph",
    ) { isExpanded ->
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        if (isExpanded) {
          BasicTextField(
            value = query,
            onValueChange = { onChange(it.take(maxLength)) },
            modifier = Modifier
              .weight(1f)
              .then(fieldSurface)
              .then(if (autoFocus) searchInputFocus() else Modifier)
              .testTag(inputTag),
            textStyle = MaterialTheme.typography.bodyLarge.copy(color = scheme.onSurface),
            cursorBrush = SolidColor(scheme.primary),
            singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = {
              focus.clearFocus()
              keyboard?.hide()
              onSubmit()
              onCollapse()
            }),
            decorationBox = { field ->
              Row(
                Modifier.fillMaxWidth().padding(start = 14.dp, end = if (query.isNotEmpty()) 8.dp else 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
              ) {
                Icon(painterResource(R.drawable.action_search), null, Modifier.size(21.dp), tint = scheme.onSurface)
                Box(Modifier.weight(1f)) {
                  if (query.isEmpty()) {
                    Text(
                      text = label,
                      style = MaterialTheme.typography.bodyLarge,
                      color = scheme.onSurfaceVariant,
                      maxLines = 1,
                      overflow = TextOverflow.Ellipsis,
                    )
                  }
                  field()
                }
                if (query.isNotEmpty()) {
                  Box(
                    modifier = Modifier
                      .size(28.dp)
                      .clip(CircleShape)
                      .clickable(role = Role.Button) { onChange("") }
                      .testTag(clearTag),
                    contentAlignment = Alignment.Center,
                  ) {
                    Icon(
                      painterResource(R.drawable.action_close),
                      contentDescription = stringResource(R.string.conversations_clear),
                      tint = scheme.onSurfaceVariant,
                      modifier = Modifier.size(16.dp),
                    )
                  }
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
            modifier = Modifier
              .size(ROOT_DOCK_CONTROL_HEIGHT)
              .shadow(ROOT_DOCK_SHADOW_ELEVATION, CircleShape)
              .background(fill, CircleShape)
              .testTag(closeTag),
          ) {
            Icon(
              painterResource(R.drawable.action_close),
              stringResource(R.string.assistant_close),
              Modifier.size(22.dp),
              tint = scheme.onSurface,
            )
          }
        } else if (hasActiveQuery) {
          Row(
            modifier = Modifier
              .weight(1f)
              .then(fieldSurface)
              .padding(start = 14.dp, end = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            Row(
              modifier = Modifier
                .weight(1f)
                .height(ROOT_DOCK_CONTROL_HEIGHT)
                .clickable(role = Role.Button, onClick = onOpen)
                .testTag(openTag),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
              Icon(
                painterResource(R.drawable.action_search),
                contentDescription = null,
                modifier = Modifier.size(21.dp),
                tint = scheme.primary,
              )
              Text(
                text = trimmed,
                style = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Medium),
                color = scheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
            }
            Box(
              modifier = Modifier
                .size(28.dp)
                .clip(CircleShape)
                .clickable(role = Role.Button, onClick = onClose)
                .testTag(clearTag),
              contentAlignment = Alignment.Center,
            ) {
              Icon(
                painterResource(R.drawable.action_close),
                contentDescription = stringResource(R.string.conversations_clear),
                tint = scheme.onSurfaceVariant,
                modifier = Modifier.size(16.dp),
              )
            }
          }
        } else {
          Box(
            Modifier
              .weight(1f)
              .then(fieldSurface)
              .clickable(role = Role.Button, onClick = onOpen)
              .testTag(openTag),
          ) {
            Icon(
              painterResource(R.drawable.action_search),
              contentDescription = null,
              modifier = Modifier.align(Alignment.CenterStart).padding(start = 14.dp).size(21.dp),
              tint = scheme.onSurfaceVariant,
            )
            Text(
              text = label,
              modifier = Modifier.align(Alignment.Center).padding(horizontal = 44.dp),
              style = MaterialTheme.typography.bodyLarge,
              color = scheme.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }
      }
    }
  }
}

@Composable
internal fun ActiveSearchChip(
  query: String,
  onEdit: () -> Unit,
  onClear: () -> Unit,
  chipTag: String = "active-search-chip",
  clearTag: String = "active-search-clear",
  modifier: Modifier = Modifier,
) {
  val scheme = MaterialTheme.colorScheme
  Surface(
    modifier = modifier.heightIn(min = 34.dp),
    shape = CircleShape,
    color = scheme.primaryContainer,
  ) {
    Row(
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
      Row(
        modifier = Modifier
          .clickable(role = Role.Button, onClick = onEdit)
          .padding(start = 12.dp, end = 6.dp, top = 7.dp, bottom = 7.dp)
          .testTag(chipTag),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        Icon(
          painterResource(R.drawable.action_search),
          contentDescription = null,
          tint = scheme.onPrimaryContainer,
          modifier = Modifier.size(14.dp),
        )
        Text(
          text = query.trim(),
          style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium),
          color = scheme.onPrimaryContainer,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.widthIn(max = 180.dp),
        )
      }
      Box(
        modifier = Modifier
          .padding(end = 3.dp)
          .size(28.dp)
          .clip(CircleShape)
          .clickable(role = Role.Button, onClick = onClear)
          .testTag(clearTag),
        contentAlignment = Alignment.Center,
      ) {
        Icon(
          painterResource(R.drawable.action_close),
          contentDescription = stringResource(R.string.assistant_close),
          tint = scheme.onPrimaryContainer,
          modifier = Modifier.size(14.dp),
        )
      }
    }
  }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun BottomActionSearchBar(
  label: String,
  expanded: Boolean,
  query: String,
  onOpen: () -> Unit,
  onChange: (String) -> Unit,
  onCollapse: () -> Unit,
  onClose: () -> Unit,
  onSubmit: () -> Unit = {},
  maxLength: Int = 160,
  bottomInset: Dp = 0.dp,
  hasTabBarBelow: Boolean = false,
  backdropColor: Color = MaterialTheme.colorScheme.background,
  searchButtonTag: String = "bottom-search-open",
  inputTag: String = "bottom-search-input",
  clearTag: String = "bottom-search-clear",
  closeButtonTag: String = "bottom-search-close",
  modifier: Modifier = Modifier,
  actions: @Composable () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val focus = LocalFocusManager.current
  val keyboard = LocalSoftwareKeyboardController.current
  val motionAllowed = rememberMotionAllowed()
  val imeVisible = WindowInsets.isImeVisible
  var keyboardSeenWhileOpen by remember { mutableStateOf(false) }

  LaunchedEffect(expanded, imeVisible) {
    if (!expanded) {
      keyboardSeenWhileOpen = false
    } else if (imeVisible) {
      keyboardSeenWhileOpen = true
    } else if (keyboardSeenWhileOpen) {
      keyboardSeenWhileOpen = false
      onCollapse()
    }
  }

  val fill = floatingPillSurfaceColor(scheme)
  val hasActiveQuery = query.trim().isNotEmpty()
  val bottomSpacing = bottomInset + when {
    expanded -> ROOT_DOCK_KEYBOARD_SPACING
    hasTabBarBelow -> ROOT_DOCK_TAB_SPACING
    else -> 8.dp
  }
  val fieldSurface = Modifier.height(ROOT_DOCK_CONTROL_HEIGHT)
    .shadow(ROOT_DOCK_SHADOW_ELEVATION, themedCorners(XopcDesignTokens.RadiusComposer))
    .background(fill)

  Box(
    modifier = modifier
      .fillMaxWidth()
      .dockBackdrop(backdropColor)
      .padding(
        start = ROOT_DOCK_HORIZONTAL_PADDING,
        end = ROOT_DOCK_HORIZONTAL_PADDING,
        top = ROOT_DOCK_TOP_PADDING,
        bottom = bottomSpacing,
      )
      .testTag("bottom-action-search-bar"),
  ) {
    AnimatedContent(
      targetState = expanded,
      transitionSpec = {
        if (!motionAllowed) {
          fadeIn(tween(0)) togetherWith fadeOut(tween(0))
        } else {
          (fadeIn(tween(220)) + scaleIn(initialScale = 0.96f, animationSpec = tween(220))) togetherWith
            (fadeOut(tween(150)) + scaleOut(targetScale = 0.96f, animationSpec = tween(150)))
        }
      },
      label = "bottom-action-search-morph",
    ) { isExpanded ->
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = if (isExpanded) {
          Arrangement.spacedBy(8.dp)
        } else {
          Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally)
        },
      ) {
        if (isExpanded) {
          BasicTextField(
            value = query,
            onValueChange = { onChange(it.take(maxLength)) },
            modifier = Modifier.weight(1f).then(fieldSurface)
              .then(searchInputFocus()).testTag(inputTag),
            textStyle = MaterialTheme.typography.bodyLarge.copy(color = scheme.onSurface),
            cursorBrush = SolidColor(scheme.primary),
            singleLine = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            keyboardActions = KeyboardActions(onSearch = {
              focus.clearFocus()
              keyboard?.hide()
              onSubmit()
              onCollapse()
            }),
            decorationBox = { field ->
              Row(
                Modifier.fillMaxWidth().padding(start = 14.dp, end = if (query.isNotEmpty()) 8.dp else 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
              ) {
                Icon(painterResource(R.drawable.action_search), null, Modifier.size(21.dp), tint = scheme.onSurface)
                Box(Modifier.weight(1f)) {
                  if (query.isEmpty()) Text(label, style = MaterialTheme.typography.bodyLarge, color = scheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                  field()
                }
                if (query.isNotEmpty()) {
                  Box(
                    modifier = Modifier
                      .size(28.dp)
                      .clip(CircleShape)
                      .clickable(role = Role.Button) { onChange("") }
                      .testTag(clearTag),
                    contentAlignment = Alignment.Center,
                  ) {
                    Icon(
                      painterResource(R.drawable.action_close),
                      contentDescription = stringResource(R.string.conversations_clear),
                      tint = scheme.onSurfaceVariant,
                      modifier = Modifier.size(16.dp),
                    )
                  }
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
            modifier = Modifier
              .size(ROOT_DOCK_CONTROL_HEIGHT)
              .shadow(ROOT_DOCK_SHADOW_ELEVATION, CircleShape)
              .background(fill, CircleShape)
              .testTag(closeButtonTag),
          ) {
            Icon(
              painterResource(R.drawable.action_close),
              stringResource(R.string.assistant_close),
              Modifier.size(22.dp),
              tint = scheme.onSurface,
            )
          }
        } else {
          IconButton(
            onClick = onOpen,
            modifier = Modifier
              .size(ROOT_DOCK_CONTROL_HEIGHT)
              .shadow(ROOT_DOCK_SHADOW_ELEVATION, CircleShape)
              .background(if (hasActiveQuery) scheme.primaryContainer else fill, CircleShape)
              .semantics { contentDescription = label }
              .testTag(searchButtonTag),
          ) {
            Icon(
              painterResource(R.drawable.action_search),
              contentDescription = null,
              modifier = Modifier.size(21.dp),
              tint = if (hasActiveQuery) scheme.onPrimaryContainer else scheme.onSurface,
            )
          }
          Box(Modifier.weight(1f, fill = false).shadow(ROOT_DOCK_SHADOW_ELEVATION, CircleShape)) {
            actions()
          }
        }
      }
    }
  }
}

@Composable
internal fun DockCreateButton(
  label: String,
  tag: String,
  @DrawableRes iconRes: Int = R.drawable.action_add,
  enabled: Boolean = true,
  onClick: () -> Unit,
) {
  Button(
    onClick = onClick,
    enabled = enabled,
    modifier = Modifier
      .height(ROOT_DOCK_CONTROL_HEIGHT - 8.dp)
      .testTag(tag),
    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
    shape = CircleShape,
    colors = ButtonDefaults.buttonColors(
      containerColor = MaterialTheme.colorScheme.primaryContainer,
      contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
    ),
  ) {
    Row(
      horizontalArrangement = Arrangement.spacedBy(6.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      ActionIcon(iconRes, size = 17.dp)
      Text(
        label,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
    }
  }
}
