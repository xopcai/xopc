package ai.xopc.mobile.ui.main

import org.json.JSONObject

import ai.xopc.mobile.theme.themedCorners
import ai.xopc.mobile.theme.themedGroupItemCorners
import ai.xopc.mobile.theme.CHAT_MESSAGE_WIDTH
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.LocalNoteSemanticColors
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.gateway.ReplaceableMobileTab
import ai.xopc.mobile.gateway.ConversationAgent
import ai.xopc.mobile.gateway.ChatAttachmentStore
import ai.xopc.mobile.gateway.ConversationHistoryScope
import ai.xopc.mobile.gateway.ChatScheduleMutationInput
import ai.xopc.mobile.gateway.ChatScheduleRepository
import ai.xopc.mobile.gateway.ChatScheduleState
import ai.xopc.mobile.gateway.ChatScheduleTriggerResult
import ai.xopc.mobile.gateway.ClarificationCommand
import ai.xopc.mobile.gateway.SecretSubmission

import ai.xopc.mobile.gateway.ComposerPaletteItem
import ai.xopc.mobile.gateway.ProgressTaskEdit

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.provider.Settings
import android.text.format.DateFormat
import android.widget.Toast
import java.net.URI
import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.CapabilityPage
import ai.xopc.mobile.gateway.ConversationSummary
import ai.xopc.mobile.gateway.ConversationTaskChild
import ai.xopc.mobile.gateway.ConversationTaskGroup
import ai.xopc.mobile.gateway.ConversationUnreadItem
import ai.xopc.mobile.gateway.ConversationMedia
import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.GeneratedMediaAccess
import ai.xopc.mobile.gateway.GeneratedMediaItem
import ai.xopc.mobile.gateway.GeneratedMediaKind
import ai.xopc.mobile.gateway.GeneratedMediaScope
import ai.xopc.mobile.playback.MusicPhase
import ai.xopc.mobile.playback.MusicPlayback
import ai.xopc.mobile.playback.MusicTrack
import ai.xopc.mobile.gateway.generatedMediaByReply
import ai.xopc.mobile.gateway.ConversationTarget
import ai.xopc.mobile.gateway.CameraCaptureStore
import ai.xopc.mobile.gateway.CameraTakePictureContract
import ai.xopc.mobile.gateway.ChatAttachment
import ai.xopc.mobile.gateway.TaskWelcomeInfo
import ai.xopc.mobile.gateway.ProjectWelcomeInfo
import ai.xopc.mobile.gateway.NoteMetadataPatch
import ai.xopc.mobile.gateway.NoteAiPreview
import ai.xopc.mobile.gateway.VoiceCallConnection
import ai.xopc.mobile.gateway.ManagedFile
import ai.xopc.mobile.gateway.ManagedFileSpace
import ai.xopc.mobile.gateway.MemoryRepository
import ai.xopc.mobile.gateway.PairingProtocol
import ai.xopc.mobile.gateway.PairingQrScanner
import ai.xopc.mobile.gateway.isBrowserTakeoverTarget
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.ui.draw.alpha
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewmodel.compose.LocalViewModelStoreOwner
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.Image
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.systemGestures
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.IconButton
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.material3.TextButton
import androidx.compose.material3.Surface
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.produceState
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.platform.ViewConfiguration
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupProperties
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.foundation.clickable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.expandVertically
import androidx.compose.animation.shrinkVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.zIndex
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import java.time.YearMonth
import java.util.Locale
import java.time.format.DateTimeFormatter
import kotlin.math.roundToInt
import kotlinx.coroutines.flow.conflate
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive

internal enum class MoreEntry(val id: String, val label: Int, val profile: Boolean = false) {
  Workshop("more-spaces", R.string.more_app_workshop),
  Projects("more-projects", R.string.progress_projects),
  Tasks("more-tasks", R.string.progress_tasks),
  Automations("more-automations", R.string.progress_automations),
  Notes("more-notes", R.string.tab_notes),
  Library("more-library", R.string.library_title),
  Plugins("more-capability-plugins", R.string.capability_plugins),
  Skills("more-capability-skills", R.string.capability_skills),
  Connections("more-capability-connections", R.string.capability_connections),
  Devices("more-capability-devices", R.string.capability_devices),
  Agents("more-capability-agents", R.string.capability_agents),
  Channels("more-capability-channels", R.string.capability_channels),
  About("more-about-you", R.string.about_you_title, true),
  Goals("more-goals", R.string.me_goals, true),
  Share("more-share-center", R.string.sidebar_share_center, true),
  EditTabs("more-edit-tabs", R.string.more_edit_tabs, true);

  val pinTab: ReplaceableMobileTab?
    get() = when (this) {
      Notes -> ReplaceableMobileTab.Notes
      Library -> ReplaceableMobileTab.Library
      else -> null
    }
}

internal fun readMoreOrder(saved: String?): List<MoreEntry> {
  val defaults = MoreEntry.entries
  val entriesById = defaults.associateBy { it.id }
  return (saved.orEmpty().split(',').mapNotNull(entriesById::get) + defaults).distinct()
}

internal data class MoreCardDrag(val entry: MoreEntry, val start: Offset, val travel: Offset = Offset.Zero) {
  val location: Offset get() = start + travel
}

@Composable
internal fun MobileMoreScreen(
  insets: PaddingValues,
  bottomInset: Dp,
  onSidebar: () -> Unit,
  asDestination: Boolean = false,
  sidebarGesture: Modifier = Modifier,
  dockSearchQuery: String = "",
  onReorderingChange: (Boolean) -> Unit = {},
  onEditTabs: () -> Unit,
  visibleTabs: List<MobileTab>,
  onReplaceShortcut: (ReplaceableMobileTab, ReplaceableMobileTab) -> Unit,
  onOpen: (MobileRoute) -> Unit,
) {
  val context = LocalContext.current
  val preferences = remember(context) { context.getSharedPreferences("more-layout", android.content.Context.MODE_PRIVATE) }
  var savedOrder by remember(preferences) { mutableStateOf(readMoreOrder(preferences.getString("card-order", null))) }
  var draftOrder by remember { mutableStateOf<List<MoreEntry>?>(null) }
  val editing = draftOrder != null
  val order = draftOrder ?: savedOrder
  val keyword = dockSearchQuery.trim()
  val matchingEntries = order.filter { stringResource(it.label).contains(keyword, ignoreCase = true) }
  val functionEntries = matchingEntries.filter { !it.profile }
  val profileEntries = matchingEntries.filter { it.profile }
  LaunchedEffect(editing) { onReorderingChange(editing) }
  val frames = remember { mutableMapOf<MoreEntry, Rect>() }
  var drag by remember { mutableStateOf<MoreCardDrag?>(null) }
  var dropTarget by remember { mutableStateOf<MoreEntry?>(null) }
  val palette = LocalNoteSemanticColors.current
  val scheme = MaterialTheme.colorScheme
  val motionAllowed = rememberMotionAllowed()
  val wiggle = if (editing && motionAllowed) {
    val transition = rememberInfiniteTransition(label = "More card editing")
    transition.animateFloat(
      initialValue = -1.1f, targetValue = 1.1f,
      animationSpec = infiniteRepeatable(tween(205), RepeatMode.Reverse), label = "Card rotation",
    )
  } else null

  fun moveCard(source: MoreEntry, target: MoreEntry) {
    val current = draftOrder ?: return
    if (source == target || source.profile != target.profile) return
    draftOrder = current.toMutableList().apply {
      val destination = indexOf(target)
      remove(source)
      add(destination, source)
    }
  }

  fun cancelEditing() {
    drag = null
    dropTarget = null
    draftOrder = null
  }

  fun saveOrder() {
    val next = draftOrder ?: return
    preferences.edit().putString("card-order", next.joinToString(",") { it.id }).apply()
    savedOrder = next
    cancelEditing()
  }

  BackHandler(enabled = editing, onBack = ::cancelEditing)
  val renderCard: @Composable (MoreEntry, Modifier) -> Unit = { entry, itemModifier ->
    val (icon, route) = when (entry) {
      MoreEntry.Workshop -> R.drawable.more_workshop to MobileRoute.SpacesHub
      MoreEntry.Projects -> R.drawable.more_projects to MobileRoute.ProjectsBrowse
      MoreEntry.Tasks -> R.drawable.action_check_circle to MobileRoute.TasksBrowse
      MoreEntry.Automations -> R.drawable.more_automations to MobileRoute.Automations
      MoreEntry.Notes -> R.drawable.more_notes to MobileRoute.NotesBrowse
      MoreEntry.Library -> R.drawable.more_library to MobileRoute.LibraryBrowse
      MoreEntry.Plugins -> R.drawable.more_plugins to MobileRoute.Capabilities("plugins")
      MoreEntry.Skills -> R.drawable.more_skills to MobileRoute.Capabilities("skills")
      MoreEntry.Connections -> R.drawable.more_connections to MobileRoute.Capabilities("connections")
      MoreEntry.Devices -> R.drawable.more_devices to MobileRoute.Capabilities("devices")
      MoreEntry.Agents -> R.drawable.more_agents to MobileRoute.Capabilities("agents")
      MoreEntry.Channels -> R.drawable.more_channels to MobileRoute.Capabilities("channels")
      MoreEntry.About -> R.drawable.more_profile to MobileRoute.AboutYou()
      MoreEntry.Goals -> R.drawable.more_goals to MobileRoute.UserGoals
      MoreEntry.Share -> R.drawable.more_share to MobileRoute.ShareCenter
      MoreEntry.EditTabs -> R.drawable.more_tablayout to null
    }
    val (fill, tint) = when (entry) {
      MoreEntry.Projects, MoreEntry.Skills, MoreEntry.Goals -> palette.amberBg to palette.amberFg
      MoreEntry.Automations, MoreEntry.Agents, MoreEntry.EditTabs -> palette.purpleBg to palette.purpleFg
      MoreEntry.Notes, MoreEntry.Connections, MoreEntry.Channels, MoreEntry.Share -> palette.mintBg to palette.mintFg
      MoreEntry.Library, MoreEntry.Devices -> scheme.surfaceContainer to scheme.onSurfaceVariant
      else -> palette.blueBg to palette.blueFg
    }
    val pinTab = entry.pinTab
    val activeDrag = drag?.takeIf { it.entry == entry }
    val group = if (entry.profile) profileEntries else functionEntries
    val position = group.indexOf(entry)
    val earlier = stringResource(R.string.more_move_earlier)
    val later = stringResource(R.string.more_move_later)
    val dragModifier = if (editing) Modifier
      .pointerInput(entry) {
        detectDragGestures(
          onDragStart = { local ->
            val frame = frames[entry]
            if (frame != null) drag = MoreCardDrag(entry, frame.topLeft + local)
          },
          onDrag = { change, amount ->
            val current = drag
            if (current?.entry == entry) {
              change.consume()
              val next = current.copy(travel = current.travel + amount)
              drag = next
              dropTarget = frames.entries.firstOrNull { (candidate, frame) ->
                candidate != entry && candidate.profile == entry.profile && next.location in frame
              }?.key
            }
          },
          onDragEnd = {
            dropTarget?.let { moveCard(entry, it) }
            drag = null
            dropTarget = null
          },
          onDragCancel = {
            drag = null
            dropTarget = null
          },
        )
      }
      .semantics {
        customActions = buildList {
          group.getOrNull(position - 1)?.let { target ->
            add(CustomAccessibilityAction(earlier) { moveCard(entry, target); true })
          }
          group.getOrNull(position + 1)?.let { target ->
            add(CustomAccessibilityAction(later) { moveCard(entry, target); true })
          }
        }
      }
    else Modifier
    DisposableEffect(entry) { onDispose { frames.remove(entry) } }
    Box(
      itemModifier.zIndex(if (activeDrag != null) 2f else 0f)
        .onGloballyPositioned { frames[entry] = it.boundsInWindow() }
        .then(dragModifier),
    ) {
      MoreCard(
        label = entry.label, icon = icon, tag = entry.id, fill = fill, tint = tint,
        pinTargets = if (pinTab != null) BottomTabLayoutEditor.shortcutReplacementTargets(visibleTabs, pinTab) else emptyList(),
        onPin = { target -> pinTab?.let { onReplaceShortcut(it, target) } },
        editing = editing,
        dropTarget = dropTarget == entry,
        modifier = Modifier.graphicsLayer {
          translationX = activeDrag?.travel?.x ?: 0f
          translationY = activeDrag?.travel?.y ?: 0f
          scaleX = if (activeDrag == null) 1f else 1.035f
          scaleY = scaleX
          rotationZ = if (activeDrag == null) (wiggle?.value ?: 0f) * if (position % 2 == 0) 1f else -1f else 0f
        },
        onReorder = { draftOrder = savedOrder },
        onClick = {
          when (entry) {
            MoreEntry.EditTabs -> onEditTabs()
            else -> if (route != null) onOpen(route)
          }
        },
      )
    }
  }

  Column(
    Modifier.fillMaxSize().padding(insets).background(scheme.background)
      .then(if (editing) Modifier else sidebarGesture),
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    XopcPageHeader(
      backTag = "more-back",
      onBack = onSidebar,
      title = stringResource(if (editing) R.string.more_reorder else R.string.tab_more),
      leadingContent = when {
        editing -> { { MoreHeaderButton(R.drawable.action_close, R.string.progress_cancel, "more-reorder-cancel", ::cancelEditing) } }
        asDestination -> null
        else -> { { MoreHeaderButton(R.drawable.action_menu, R.string.chat_open_drawer, "more-sidebar", onSidebar) } }
      },
      actions = {
        if (editing) {
          MoreHeaderButton(R.drawable.action_check_circle, R.string.more_reorder_done, "more-reorder-done", ::saveOrder)
        } else {
          MoreHeaderButton(R.drawable.action_settings, R.string.settings_title, "more-settings") {
            onOpen(MobileRoute.Settings())
          }
        }
      },
    )
    LazyVerticalGrid(
      columns = GridCells.Fixed(2),
      modifier = Modifier.widthIn(max = 592.dp).fillMaxWidth().weight(1f).testTag("more-list"),
      contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 12.dp, bottom = bottomInset + 16.dp),
      verticalArrangement = Arrangement.spacedBy(12.dp),
      horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      items(functionEntries, key = { it.id }) { entry ->
        renderCard(entry, if (keyword.isEmpty()) Modifier.animateItem() else Modifier)
      }
      if (profileEntries.isNotEmpty()) item("profile-heading", span = { GridItemSpan(maxLineSpan) }) {
        Text(stringResource(R.string.tab_me), Modifier.padding(start = 4.dp, top = 4.dp),
          style = MaterialTheme.typography.labelLarge, color = scheme.onSurfaceVariant)
      }
      if (keyword.isNotEmpty() && functionEntries.isEmpty() && profileEntries.isEmpty()) {
        item("no-results", span = { GridItemSpan(maxLineSpan) }) {
          XopcEmptyState(message = stringResource(R.string.dock_search_no_results))
        }
      }
      items(profileEntries, key = { it.id }) { entry ->
        renderCard(entry, if (keyword.isEmpty()) Modifier.animateItem() else Modifier)
      }
      if (!editing && keyword.isEmpty()) item("more-pin-hint", span = { GridItemSpan(maxLineSpan) }) {
        Text(stringResource(R.string.more_pin_hint),
          Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 12.dp).testTag("more-pin-hint"),
          style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant, textAlign = TextAlign.Center)
      }
    }
  }
}

@Composable
internal fun MoreHeaderButton(
  @androidx.annotation.DrawableRes icon: Int,
  @androidx.annotation.StringRes label: Int,
  tag: String,
  onClick: () -> Unit,
) {
  IconButton(
    onClick = onClick,
    modifier = Modifier.size(44.dp).background(floatingPillSurfaceColor(MaterialTheme.colorScheme), CircleShape).testTag(tag),
  ) {
    Icon(painterResource(icon), stringResource(label), Modifier.size(22.dp))
  }
}

@Composable
internal fun MoreCard(
  @androidx.annotation.StringRes label: Int,
  @androidx.annotation.DrawableRes icon: Int,
  tag: String,
  fill: Color,
  tint: Color,
  pinTargets: List<ReplaceableMobileTab> = emptyList(),
  onPin: (ReplaceableMobileTab) -> Unit = {},
  editing: Boolean,
  dropTarget: Boolean,
  modifier: Modifier,
  onReorder: () -> Unit,
  onClick: () -> Unit,
) {
  val pinMenu = remember { androidx.compose.animation.core.MutableTransitionState(false) }
  var queuedMenuAction by remember { mutableStateOf<(() -> Unit)?>(null) }
  val scheme = MaterialTheme.colorScheme
  val shape = MaterialTheme.shapes.large
  val pinAction = stringResource(R.string.more_pin_to_tab)
  val haptics = LocalHapticFeedback.current
  val systemConfiguration = LocalViewConfiguration.current
  val cardConfiguration = remember(systemConfiguration) {
    object : ViewConfiguration by systemConfiguration {
      override val longPressTimeoutMillis = systemConfiguration.longPressTimeoutMillis.let { duration ->
        if (duration > 500L) duration else duration.coerceAtMost(300L)
      }
    }
  }
  LaunchedEffect(pinMenu.isIdle, pinMenu.currentState) {
    if (pinMenu.isIdle && !pinMenu.currentState) {
      val action = queuedMenuAction
      queuedMenuAction = null
      action?.invoke()
    }
  }
  Box(modifier) {
    val interaction = if (editing) Modifier else Modifier.combinedClickable(
      onClick = onClick, role = Role.Button, hapticFeedbackEnabled = false,
      onLongClick = {
        haptics.performHapticFeedback(HapticFeedbackType.GestureThresholdActivate)
        pinMenu.targetState = true
      },
    )
    CompositionLocalProvider(LocalViewConfiguration provides cardConfiguration) {
      Column(
        modifier = Modifier.fillMaxWidth().heightIn(min = 108.dp).clip(shape).background(scheme.surface)
          .then(if (dropTarget) Modifier.border(1.dp, scheme.primary, shape) else Modifier)
          .then(interaction).testTag(tag).padding(14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
          Box(Modifier.size(40.dp).background(fill, MaterialTheme.shapes.medium), contentAlignment = Alignment.Center) {
            Icon(painterResource(icon), null, Modifier.size(24.dp), tint = tint)
          }
        }
        Text(stringResource(label), style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold)
      }
    }
    if (!editing) {
      MoreCardMenu(pinMenu, onDismiss = { pinMenu.targetState = false }) {
        if (pinTargets.isNotEmpty()) Column(Modifier.padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 4.dp)) {
          Text(pinAction, style = MaterialTheme.typography.titleSmall)
          Text(stringResource(R.string.more_pin_replace), style = MaterialTheme.typography.bodySmall, color = scheme.onSurfaceVariant)
        }
        pinTargets.forEach { target ->
          val (title, icon) = when (target) {
            ReplaceableMobileTab.Notes -> R.string.tab_notes to R.drawable.more_notes
            ReplaceableMobileTab.Library -> R.string.library_title to R.drawable.more_library
            ReplaceableMobileTab.Conversations -> R.string.tab_conversations to R.drawable.chat_dock_conversations
          }
          DropdownMenuItem(
            text = { Text(stringResource(title)) },
            leadingIcon = { Icon(painterResource(icon), null, Modifier.size(20.dp)) },
            modifier = Modifier.testTag("more-pin-replace-${target.wireKey}"),
            onClick = {
              if (pinMenu.targetState) {
                queuedMenuAction = { onPin(target) }
                pinMenu.targetState = false
              }
            },
          )
        }
        DropdownMenuItem(
          text = { Text(stringResource(R.string.more_reorder)) },
          modifier = Modifier.testTag("more-reorder-menu"),
          onClick = {
            if (pinMenu.targetState) {
              queuedMenuAction = onReorder
              pinMenu.targetState = false
            }
          },
        )
      }
    }
  }
}

