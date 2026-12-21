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

internal enum class HomeTab { Assistant, Conversations, Tasks, Projects, Automations, Notes, Library, Capabilities, Me }

private data class MainRenderTarget(
  val stateKey: String,
  val tab: MobileTab,
  val route: MobileRoute?,
)

private fun HomeTab.toNavSnapshot(): MobileNavSnapshot = when (this) {
  HomeTab.Assistant -> MobileNavSnapshot(selectedTab = MobileTab.Ada)
  HomeTab.Conversations -> MobileNavSnapshot(selectedTab = MobileTab.Conversations)
  HomeTab.Tasks -> MobileNavSnapshot(
    selectedTab = MobileTab.More,
    stacks = MobileNavSnapshot.defaultStacks() + (MobileTab.More to listOf(MobileRoute.TasksBrowse)),
  )
  HomeTab.Projects -> MobileNavSnapshot(
    selectedTab = MobileTab.More,
    stacks = MobileNavSnapshot.defaultStacks() + (MobileTab.More to listOf(MobileRoute.ProjectsBrowse)),
  )
  HomeTab.Automations -> MobileNavSnapshot(
    selectedTab = MobileTab.More,
    stacks = MobileNavSnapshot.defaultStacks() + (MobileTab.More to listOf(MobileRoute.Automations)),
  )
  HomeTab.Notes -> MobileNavSnapshot(selectedTab = MobileTab.Notes)
  HomeTab.Library -> MobileNavSnapshot(selectedTab = MobileTab.Library)
  HomeTab.Capabilities -> MobileNavSnapshot(
    selectedTab = MobileTab.Ada,
    stacks = MobileNavSnapshot.defaultStacks() + (MobileTab.Ada to listOf(MobileRoute.Capabilities())),
  )
  HomeTab.Me -> MobileNavSnapshot(
    selectedTab = MobileTab.Ada,
    stacks = MobileNavSnapshot.defaultStacks() + (MobileTab.Ada to listOf(MobileRoute.Settings())),
  )
}

private data class WelcomeRecommendation(val title: String, val reason: String, val prompt: String)

@Composable
private fun thinkingLevelLabel(level: String): String = stringResource(when (level) {
  "off" -> R.string.assistant_thinking_off
  "minimal" -> R.string.assistant_thinking_minimal
  "low" -> R.string.assistant_thinking_low
  "medium" -> R.string.assistant_thinking_medium
  "high" -> R.string.assistant_thinking_high
  "xhigh" -> R.string.assistant_thinking_xhigh
  "max" -> R.string.assistant_thinking_max
  "ultra" -> R.string.assistant_thinking_ultra
  else -> R.string.assistant_thinking_unknown
})

@Composable
private fun taskRecommendation(info: TaskWelcomeInfo?): WelcomeRecommendation? {
  if (info == null) return null
  val task = info.taskTitle
  return when {
    !info.attentionSummary.isNullOrBlank() -> WelcomeRecommendation(
      stringResource(R.string.welcome_task_attention_title, info.attentionSummary),
      stringResource(R.string.welcome_task_attention_reason, task),
      stringResource(R.string.welcome_task_attention_prompt, task, info.attentionSummary))
    !info.recentFailure.isNullOrBlank() -> WelcomeRecommendation(
      stringResource(R.string.welcome_task_failure_title, info.recentFailure),
      stringResource(R.string.welcome_task_failure_reason, task),
      stringResource(R.string.welcome_task_failure_prompt, task, info.recentFailure))
    info.phase == "review" || info.operationalState == "verifying" -> WelcomeRecommendation(
      stringResource(R.string.welcome_task_review_title),
      stringResource(R.string.welcome_task_review_reason, task),
      stringResource(R.string.welcome_task_review_prompt, task))
    info.phase == "closed" -> WelcomeRecommendation(
      stringResource(R.string.welcome_task_closed_title),
      stringResource(R.string.welcome_task_closed_reason, task),
      stringResource(R.string.welcome_task_closed_prompt, task))
    !info.nextAction.isNullOrBlank() -> WelcomeRecommendation(
      stringResource(R.string.welcome_task_next_title, info.nextAction),
      stringResource(R.string.welcome_task_next_reason, task),
      stringResource(R.string.welcome_task_next_prompt, task, info.nextAction))
    else -> null
  }
}

@Composable
private fun projectRecommendation(info: ProjectWelcomeInfo?): WelcomeRecommendation? {
  if (info == null) return null
  val project = info.projectName
  return when {
    !info.blockedReason.isNullOrBlank() -> WelcomeRecommendation(
      stringResource(R.string.welcome_project_blocked_title, info.blockedReason),
      stringResource(R.string.welcome_project_blocked_reason, project),
      stringResource(R.string.welcome_project_blocked_prompt, project, info.blockedReason))
    !info.recentFailure.isNullOrBlank() -> WelcomeRecommendation(
      stringResource(R.string.welcome_project_failure_title, info.recentFailure),
      stringResource(R.string.welcome_project_failure_reason, project),
      stringResource(R.string.welcome_project_failure_prompt, project, info.recentFailure))
    !info.recommendedAction.isNullOrBlank() -> WelcomeRecommendation(
      stringResource(R.string.welcome_project_next_title, info.recommendedAction),
      stringResource(R.string.welcome_project_next_reason, project),
      stringResource(R.string.welcome_project_next_prompt, project, info.recommendedAction))
    else -> null
  }
}

@Composable
private fun AssistantWelcome(viewportHeight: androidx.compose.ui.unit.Dp,
  recommendation: WelcomeRecommendation?, assistantName: String?, standaloneDraft: Boolean,
  showQuickSetup: Boolean = false,
  agentAvatar: Bitmap? = null,
  agentAvatarRef: String = "",
  agentId: String = "main",
  agentName: String = "",
  modelLabel: String? = null,
  projectTitle: String? = null,
  isZh: Boolean = false,
  onSelectAgent: () -> Unit = {},
  onSelectModel: () -> Unit = {},
  onSelectProject: () -> Unit = {},
  onChoose: (String) -> Unit) {
  Column(modifier = Modifier.fillMaxWidth().verticalScroll(rememberScrollState())
    .heightIn(min = viewportHeight).padding(start = 8.dp, end = 8.dp,
      top = if (viewportHeight < 620.dp) 16.dp else 28.dp, bottom = 28.dp)
    .testTag("assistant-welcome"),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(18.dp, Alignment.CenterVertically)) {
    if (assistantName == null && !standaloneDraft) {
      AgentAvatar(agentAvatar, agentAvatarRef, agentId, if (viewportHeight < 620.dp) 88.dp else 108.dp,
        active = true, fallbackName = agentName, modifier = Modifier.testTag("assistant-welcome-loopi"))
    } else if (standaloneDraft) {
      if (showQuickSetup && agentName.isNotBlank()) {
        AgentAvatar(agentAvatar, agentAvatarRef, agentId, 52.dp, active = true, fallbackName = agentName)
      } else {
        val mark = if (MaterialTheme.colorScheme.background.luminance() < 0.2f)
          R.drawable.sidebar_brand_dark else R.drawable.sidebar_brand_light
        Icon(painterResource(mark), null, Modifier.size(44.dp), tint = Color.Unspecified)
      }
    }
    Text(when {
      assistantName != null -> stringResource(R.string.assistant_chat_greeting, assistantName)
      standaloneDraft -> stringResource(R.string.chat_draft_greeting)
      else -> stringResource(R.string.assistant_welcome)
    }, fontSize = if (standaloneDraft) 26.sp else 20.sp, lineHeight = 28.sp,
      fontWeight = FontWeight.Medium, textAlign = androidx.compose.ui.text.style.TextAlign.Center)
    if (assistantName != null) Text(stringResource(R.string.assistant_chat_invitation),
      color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
    if (recommendation != null) {
      Card(onClick = { onChoose(recommendation.prompt) },
        modifier = Modifier.fillMaxWidth().testTag("assistant-welcome-recommendation")) {
        Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
          Text(recommendation.title, style = MaterialTheme.typography.titleMedium, maxLines = 2,
            overflow = TextOverflow.Ellipsis)
          Text(recommendation.reason, style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1,
            overflow = TextOverflow.Ellipsis)
        }
      }
    }
  }
}

@Composable
private fun AssistantHistorySkeleton() {
  val skeletonAlpha = rememberSkeletonAlpha()
  Column(modifier = Modifier.fillMaxWidth().padding(16.dp).alpha(skeletonAlpha).testTag("assistant-history-skeleton"),
    verticalArrangement = Arrangement.spacedBy(16.dp)) {
    repeat(4) { index ->
      Box(modifier = Modifier.fillMaxWidth(if (index % 2 == 0) 0.9f else 0.7f)
        .height(64.dp).background(MaterialTheme.colorScheme.surface, themedCorners(12)))
    }
  }
}

@Composable
private fun ChatRouteLoading(
  backTag: String,
  insets: PaddingValues,
  onBack: () -> Unit,
  sidebarGesture: Modifier = Modifier,
  failed: Boolean = false,
  onRetry: () -> Unit = {},
) {
  Column(Modifier.fillMaxSize().then(sidebarGesture).padding(insets)) {
    IconButton(onClick = onBack, modifier = Modifier.testTag(backTag)) {
      Icon(painterResource(R.drawable.action_chevron_left), stringResource(R.string.progress_back))
    }
    if (failed) {
      Column(Modifier.padding(horizontal = 16.dp)) {
        Text(stringResource(R.string.progress_task_chat_error))
        TextButton(onClick = onRetry, modifier = Modifier.testTag("task-chat-open-retry")) {
          Text(stringResource(R.string.assistant_retry))
        }
      }
    } else {
      AssistantHistorySkeleton()
    }
  }
}

@Composable
internal fun MainScreen(
  modifier: Modifier = Modifier,
  connection: ConnectionUiState = ConnectionUiState(),
  browserPreviewAccess: ai.xopc.mobile.gateway.BrowserPreviewAccess? = null,
  mobilePush: ai.xopc.mobile.gateway.MobilePushClient? = null,
  onPair: (String) -> Unit = {},
  onCancelPairing: () -> Unit = {},
  onConversationSearchChange: (String) -> Unit = {},
  onConversationScope: (ConversationHistoryScope?) -> Unit = {},
  onRefreshConversations: () -> Unit = {},
  onRefreshRecentConversations: () -> Unit = {},
  sidebarDisplayActions: SidebarDisplayActions = SidebarDisplayActions(),
  onRefreshAssistantUnread: suspend (String, String?, String?) -> Unit = { _, _, _ -> },
  onUpdateUnreadViewingContext: (String?, String?, String?, String?) -> Unit = { _, _, _, _ -> },
  onMarkConversationRead: (String, String?, Long?) -> Unit = { _, _, _ -> },
  onMarkAllConversationsRead: () -> Unit = {},
  onClearConversationsUnread: (((Boolean) -> Unit)) -> Unit = { cb -> onMarkAllConversationsRead(); cb(true) },
  onClearAssistantUnread: (((Boolean) -> Unit)) -> Unit = { cb -> cb(true) },
  onLoadMoreRecentConversations: () -> Unit = {},
  onLoadCapabilities: suspend (String) -> CapabilityPage = { CapabilityPage(emptyList()) },
  onCapabilitySetupChat: (String, Boolean) -> Unit = { _, _ -> },
  onCapabilityPanel: suspend (String, String, JSONObject?) -> JSONObject = { _, _, _ -> JSONObject() },
  onSetDeviceCapability: suspend (String, Boolean, String) -> Unit = { _, _, _ -> },
  onLoadCapabilityDevices: suspend () -> ai.xopc.mobile.gateway.DeviceConnections = { ai.xopc.mobile.gateway.DeviceConnections(null, emptyList()) },
  onUseConnectedComputer: suspend (String) -> Unit = {},
  onShareDeviceConnectionFile: suspend (Uri) -> Unit = {},
  onReselectConnectedComputer: () -> Unit = {},
  onCreateAgentConversation: (String) -> Unit = {},
  onLoadMoreConversations: () -> Unit = {},
  onLoadOlderHistory: () -> Unit = {},
  onSelectConversation: (String) -> Unit = {},
  onRestoreConversation: (String) -> Unit = onSelectConversation,
  onSelectProjectConversation: (String, String) -> Unit = { id, _ -> onRestoreConversation(id) },
  onRetryConversation: (String) -> Unit = onSelectConversation,
  onRetryChatNetwork: () -> Unit = {},
  onSelectTaskChildConversation: (String, String) -> Unit = { _, _ -> },
  onCreateConversation: () -> Unit = {},
  onCreateOrdinaryDraft: suspend () -> String = { error("UNAVAILABLE") },
  onCreateInChatDraft: (suspend () -> String)? = null,
  onSearchExternalConversations: suspend (String) -> List<ConversationSummary> = { emptyList() },
  onAppendExternalFiles: suspend (ai.xopc.mobile.gateway.ExternalFileBatch, String?) -> Unit = { _, _ -> },
  onCreateProjectConversation: suspend (String) -> String = { error("UNAVAILABLE") },
  onDiscardDraft: (String) -> Unit = {},
  onBeginRename: (String) -> Unit = {},
  onRenameDraftChange: (String) -> Unit = {},
  onSaveRename: () -> Unit = {},
  onCancelRename: () -> Unit = {},
  onTogglePin: (String) -> Unit = {},
  onToggleArchive: (String) -> Unit = {},
  onBatchConversations: (List<String>, String) -> Unit = { _, _ -> },
  onBeginConversationShare: (String) -> Unit = {},
  onConfirmConversationShare: (Long, List<String>) -> Unit = { _, _ -> },
  onDismissConversationShare: () -> Unit = {},
  onRevokeConversationShare: () -> Unit = {},
  onScheduleDelete: (String) -> Unit = {},
  onUndoDelete: () -> Unit = {},
  onDismissComposerErrors: (String?, String?) -> Unit = { _, _ -> },
  onChatNavigationHandled: (String) -> Unit = {},
  onDraftChange: (String) -> Unit = {},
  onObserveSuggestion: (String?) -> Unit = {},
  onSendSuggestion: (String) -> Boolean = { false },
  onLoadComposerPalette: suspend (String) -> List<ComposerPaletteItem> = { emptyList() },
  onAddDraftAttachments: (String, String, List<Uri>) -> Unit = { _, _, _ -> },
  onAddCapturedDraftAttachment: (String, String, Uri) -> Unit = { _, _, _ -> },
  onRemoveDraftAttachment: (String) -> Unit = {},
  onPreviewDraftImage: suspend (String, ChatAttachment) -> Bitmap? = { _, _ -> null },
  onPreviewDraftFile: suspend (String, ChatAttachment) -> ByteArray? = { _, _ -> null },
  onRemoveDraftRef: (String, String) -> Unit = { _, _ -> },
  onLoadReferences: (String, String) -> Unit = { _, _ -> },
  onAddDraftRef: (ReferencePickerItem) -> Boolean = { false },
  onSendMessage: (String) -> Unit = {},
  onRetryPendingInput: () -> Unit = {},
  onRetryQueuedInput: (String) -> Unit = { onRetryPendingInput() },
  onStopRun: () -> Unit = {},
  onReloadModels: () -> Unit = {},
  onSelectModel: (String) -> Unit = {},
  onSelectThinking: (String) -> Unit = {},
  onSelectServiceTier: (String) -> Unit = {},
  approvalPolicyActions: ApprovalPolicyActions = ApprovalPolicyActions(),
  onReloadAgents: () -> Unit = {},
  onSwitchAgent: (String, Boolean) -> Unit = { _, _ -> },
  onSwitchAgentInProject: (String, String, Boolean) -> Unit = { _, _, _ -> },
  onHandoffAgent: (String) -> Unit = {},
  onClearHandoffError: () -> Unit = {},
  onReloadContext: () -> Unit = {},
  onLoadContextPanel: (String, String, String) -> Unit = { _, _, _ -> },
  onSetContextDirectory: () -> Unit = {},
  onAddContextFile: (ManagedFile) -> Unit = {},
  onCreateContextConversation: (String?, String?) -> Unit = { _, _ -> },
  onRefreshClarification: () -> Unit = {},
  onRespondToClarification: (ClarificationCommand) -> Unit = {},
  onRefreshChatSchedule: (String?) -> Unit = {},
  onCreateChatSchedule: suspend (String, ChatScheduleMutationInput) -> ChatScheduleState = { _, _ -> error("UNAVAILABLE") },
  onUpdateChatSchedule: suspend (String, String, ChatScheduleMutationInput) -> ChatScheduleState = { _, _, _ -> error("UNAVAILABLE") },
  onDeleteChatSchedule: suspend (String, String) -> ChatScheduleState = { _, _ -> error("UNAVAILABLE") },
  onActivateChatScheduleDraft: suspend (String, String) -> ChatScheduleState = { _, _ -> error("UNAVAILABLE") },
  onCancelChatScheduleDraft: suspend (String, String) -> ChatScheduleState = { _, _ -> error("UNAVAILABLE") },
  onTriggerChatScheduleNow: suspend (String, String) -> ChatScheduleTriggerResult = { _, _ -> error("UNAVAILABLE") },
  onRefreshConnectionWait: () -> Unit = {},
  onConnectionWaitAction: suspend (ai.xopc.mobile.gateway.ConnectionWaitSnapshot, String, String?, String?) -> String? = { _, _, _, _ -> null },
  onLoadAutomations: () -> Unit = {},
  onOpenAutomation: (String) -> Unit = {},
  onOpenAutomationRun: (String) -> Unit = {},
  onAutomationAction: (String, String) -> Unit = { _, _ -> },
  assistantOverviewAccess: ai.xopc.mobile.gateway.AssistantOverviewAccess? = null,
  onRequestAutomationConfiguration: suspend (String?, String?) -> String = { _, _ -> error("UNAVAILABLE") },
  onShowAutomationConfiguration: (String, String) -> Unit = { _, _ -> },
  onUpdateAutomation: (String, String, String, String, String) -> Unit = { _, _, _, _, _ -> },
  onDeleteAutomation: (String, String) -> Unit = { _, _ -> },
  onAutomationRunAction: (String, String) -> Unit = { _, _ -> },
  onRefreshProgressTasks: () -> Unit = {},
  onLoadMoreProgressTasks: () -> Unit = {},
  onOpenProgressTask: (String) -> Unit = {},
  onProgressTaskCommand: (String) -> Unit = {},
  onStartProgressTask: (String) -> Unit = {},
  onCreateTaskWithChat: () -> Unit = {},
  onLoadProgressProjects: () -> Unit = {},
  onOpenProgressProject: (String) -> Unit = {},
  onWriteProgressProject: suspend (ai.xopc.mobile.gateway.ProjectMutation) -> ai.xopc.mobile.gateway.ProgressProject = { error("UNAVAILABLE") },
  onCreateProjectNote: (String) -> Unit = {},
  onCreateProgressTask: (ProgressTaskEdit) -> Unit = {},
  onResolveTaskConversation: suspend (String) -> String = { error("UNAVAILABLE") },
  onRestoreTaskConversation: (String, String) -> Unit = { _, _ -> },
  onSaveProgressTask: (String, Int, ProgressTaskEdit) -> Unit = { _, _, _ -> },
  onProgressTaskSearchChange: (String) -> Unit = {},
  onSubmitProgressTaskSearch: () -> Unit = {},
  onSaveMessageAsNote: (String) -> Unit = {},
  onReuseMessage: (String) -> Boolean = { false },
  onRegenerateMessage: (String) -> Boolean = { false },
  generatedMediaAccess: GeneratedMediaAccess? = null,
  modelSettingsAccess: ai.xopc.mobile.gateway.ModelSettingsAccess? = null,
  spaceLibraryAccess: ai.xopc.mobile.gateway.SpaceLibraryAccess? = null,
  spacesAccess: ai.xopc.mobile.gateway.SpacesAccess? = null,
  cacheManager: ai.xopc.mobile.gateway.MobileCacheManager? = null,
  onUseLibraryFile: suspend (String, ai.xopc.mobile.gateway.LibraryVersion, ai.xopc.mobile.gateway.LibraryOrigin?) -> Unit =
    { _, _, _ -> error("LIBRARY_UNAVAILABLE") },
  onLoadMessageMedia: suspend (String, ConversationMedia) -> ByteArray = { _, _ ->
    throw IllegalStateException("MEDIA_UNAVAILABLE")
  },
  messageMediaStreaming: MessageMediaStreaming? = null,
  onSpeechChunk: suspend (String, String) -> ByteArray = { _, _ ->
    throw IllegalStateException("SPEECH_UNAVAILABLE")
  },
  onTranscribeAudio: suspend (ByteArray, String) -> String = { _, _ ->
    throw IllegalStateException("TRANSCRIPTION_UNAVAILABLE")
  },
  onCreateVoiceCall: suspend (String, String, String, Boolean) -> VoiceCallConnection = { _, _, _, _ ->
    throw IllegalStateException("VOICE_UNAVAILABLE")
  },
  onCancelVoiceCall: suspend (VoiceCallConnection) -> Unit = {},
  onVoiceClarification: suspend (String, Int, String, String) -> Unit = { _, _, _, _ -> },
  onPendingVoiceApproval: suspend (String) -> VoiceApproval? = { null },
  onRespondVoiceApproval: suspend (VoiceApproval, Boolean) -> Unit = { _, _ -> },
  onSendVoiceRecording: suspend (ByteArray, Int) -> Unit = { _, _ ->
    throw IllegalStateException("VOICE_UNAVAILABLE")
  },
  onMessageNoteFeedbackHandled: (MessageNoteFeedback) -> Unit = {},
  onLoadNotes: (String, String) -> Unit = { _, _ -> },
  onNoteFileSpaces: suspend () -> List<ManagedFileSpace> = { emptyList() },
  onNoteFiles: suspend (String?, String, String) -> List<ManagedFile> = { _, _, _ -> emptyList() },
  onNoteFileContent: suspend (String) -> ByteArray = { byteArrayOf() },
  onUploadSpaceFile: (suspend (String, String, String, Uri, String?) -> ManagedFile)? = null,
  noteRecordings: ai.xopc.mobile.gateway.NoteRecordingsGateway? = null,
  onLoadMoreNotes: () -> Unit = {},
  onOpenNote: (String) -> Unit = {},
  onNewNote: () -> Unit = {},
  onNoteDraftChange: (String, String) -> Unit = { _, _ -> },
  onSaveNoteDraft: () -> Unit = {},
  onCreatedNoteHandled: (String) -> Unit = {},
  onOpenNoteDraft: (String) -> Unit = {},
  onEditNote: () -> Unit = {},
  onResolveNoteConflict: (Boolean) -> Unit = {},
  onNoteMetadataChange: (NoteMetadataPatch) -> Unit = {},
  onLoadNoteHistory: () -> Unit = {},
  onLoadNoteSnapshot: (Long) -> Unit = {},
  onRestoreNoteSnapshot: () -> Unit = {},
  onNoteRestorationHandled: (String) -> Unit = {},
  onDeleteNote: () -> Unit = {},
  onNoteDeletionHandled: (String) -> Unit = {},
  onShareNote: () -> Unit = {},
  onDismissNoteShare: () -> Unit = {},
  onNoteAiPreview: suspend (String) -> NoteAiPreview = { throw IllegalStateException("AI_UNAVAILABLE") },
  onApplyNoteAi: (NoteAiPreview) -> Unit = {},
  onContinueNoteChat: suspend (String, String?) -> String = { _, _ -> throw IllegalStateException("CHAT_UNAVAILABLE") },
  onAttachNoteFile: suspend (Uri) -> Unit = { throw IllegalStateException("MEDIA_UNAVAILABLE") },
  onAttachNoteVoice: suspend (ByteArray, Int) -> Unit = { _, _ ->
    throw IllegalStateException("MEDIA_UNAVAILABLE")
  },
  onLoadNoteAttachment: suspend (String, String) -> ByteArray = { _, _ -> byteArrayOf() },
  onToggleNoteTask: (Int, Boolean) -> Unit = { _, _ -> },
  onNoteInsertBlockChange: (Int) -> Unit = {},
  onLoadShares: () -> Unit = {},
  onCloseShares: () -> Unit = {},
  onRevokeShare: (String) -> Unit = {},
  onExtendShare: (String, Int) -> Unit = { _, _ -> },
  memoryRepository: MemoryRepository? = null,
  onLoadAssistant: () -> Unit = {},
  onOpenAssistant: () -> Unit = {},
  onLoadAssistantVoiceChoices: () -> Unit = {},
  onUpdateAssistantProfile: (String, String, String?, Boolean, String) -> Unit = { _, _, _, _, _ -> },
  onLoadAssistantModel: LoadAssistantModel? = null,
  onSaveAssistantModel: SaveAssistantModel? = null,
  onLoadProactivity: suspend () -> ai.xopc.mobile.gateway.ProactivitySettings = { error("UNAVAILABLE") },
  onSaveProactivity: suspend (ai.xopc.mobile.gateway.ProactivitySettings) -> ai.xopc.mobile.gateway.ProactivitySettings = { error("UNAVAILABLE") },
  onUploadAssistantAvatar: suspend (ByteArray) -> Unit = {},
  onOpenGatewayProfiles: () -> Unit = {},
  onProbeGateway: (String) -> Unit = {},
  onActivateGateway: (String) -> Unit = {},
  onSelectGatewayRoute: (String, String) -> Unit = { _, _ -> },
  onRenameGateway: (String, String) -> Unit = { _, _ -> },
  onRemoveGateway: (String) -> Unit = {},
  appearanceMode: String = "system",
  onAppearanceModeChange: (String) -> Unit = {},
  colorScheme: String = "default",
  onColorSchemeChange: (String) -> Unit = {},
  language: String = "system",
  onLanguageChange: (String) -> Unit = {},
  onRespondToSecretRequest: (suspend (String, SecretSubmission) -> Boolean)? = null,
  onClearSecretRequestError: (() -> Unit)? = null,
  appUpdateState: ai.xopc.mobile.gateway.AppUpdateUiState = ai.xopc.mobile.gateway.AppUpdateUiState(),
  appUpdateActions: AppUpdateActions = AppUpdateActions(),
) {
  val context = LocalContext.current
  val gatewayVm: GatewayViewModel? =
    if (mobilePush != null && LocalViewModelStoreOwner.current != null) viewModel() else null
  val resolvedRespondToSecretRequest: suspend (String, SecretSubmission) -> Boolean =
    onRespondToSecretRequest ?: { requestId, submission ->
      gatewayVm?.respondToSecretRequest(requestId, submission) ?: false
    }
  val resolvedClearSecretRequestError: () -> Unit =
    onClearSecretRequestError ?: { gatewayVm?.clearSecretRequestError() }
  val copyLabel = stringResource(R.string.assistant_copy)
  val activity = context as? Activity
  val latestPair by rememberUpdatedState(onPair)
  var pairingScannerOpen by remember { mutableStateOf(false) }
  var pairingPermissionRequesting by remember { mutableStateOf(false) }
  var pairingPermissionRationale by remember { mutableStateOf(false) }
  var pairingPermissionPermanentlyDenied by remember { mutableStateOf(false) }
  var pairingScanError by remember { mutableStateOf(false) }
  val handlePairingInvitation: (String) -> Unit = { invitation ->
    val normalizedInvitation = invitation.trim()
    try {
      PairingProtocol.readInvitation(normalizedInvitation)
      pairingScanError = false
      latestPair(normalizedInvitation)
    } catch (_: IllegalArgumentException) {
      pairingScanError = true
    }
  }
  val decodePairingImageUri: suspend (Context, Uri) -> String? = { ctx, uri ->
    withContext(Dispatchers.IO) {
      PairingQrScanner.decode(ctx, uri) { candidate ->
        runCatching { PairingProtocol.readInvitation(candidate.trim()) }.isSuccess
      }
    }
  }
  val latestAddAttachments by rememberUpdatedState(onAddDraftAttachments)
  val latestAddCapturedAttachment by rememberUpdatedState(onAddCapturedDraftAttachment)
  var pickerGatewayId by rememberSaveable { mutableStateOf<String?>(null) }
  var pickerConversationId by rememberSaveable { mutableStateOf<String?>(null) }
  val handlePickedAttachments: (List<Uri>) -> Unit = { uris ->
    val gatewayId = pickerGatewayId
    val conversationId = pickerConversationId
    pickerGatewayId = null
    pickerConversationId = null
    if (uris.isNotEmpty() && gatewayId != null && connection.profile?.gatewayId == gatewayId) {
      if (conversationId != null && connection.selectedConversationId == conversationId)
        latestAddAttachments(gatewayId, conversationId, uris)
    }
  }
  val documentPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) {
    handlePickedAttachments(listOfNotNull(it))
  }
  val singlePhotoPicker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) {
    handlePickedAttachments(listOfNotNull(it))
  }
  val photoPicker = rememberLauncherForActivityResult(
    ActivityResultContracts.PickMultipleVisualMedia(ChatAttachmentStore.MAX_ATTACHMENTS),
  ) {
    handlePickedAttachments(it)
  }
  val pairingCameraPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
    pairingPermissionRequesting = false
    if (granted) pairingScannerOpen = true
    else if (activity != null && ActivityCompat.shouldShowRequestPermissionRationale(activity,
        Manifest.permission.CAMERA)) pairingPermissionRationale = true
    else pairingPermissionPermanentlyDenied = true
  }
  val scanPairingCode: () -> Unit = {
    if (!pairingScannerOpen && !pairingPermissionRequesting && !connection.pairing && !connection.restoring) {
      pairingScanError = false
      pairingPermissionPermanentlyDenied = false
      when {
        ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED ->
          pairingScannerOpen = true
        activity != null && ActivityCompat.shouldShowRequestPermissionRationale(activity,
          Manifest.permission.CAMERA) -> pairingPermissionRationale = true
        else -> {
          pairingPermissionRequesting = true
          pairingCameraPermission.launch(Manifest.permission.CAMERA)
        }
      }
    }
  }
  var cameraUri by rememberSaveable { mutableStateOf<String?>(null) }
  var cameraGatewayId by rememberSaveable { mutableStateOf<String?>(null) }
  var cameraConversationId by rememberSaveable { mutableStateOf<String?>(null) }
  val cameraPicker = rememberLauncherForActivityResult(CameraTakePictureContract()) { saved ->
    val uri = cameraUri?.let(Uri::parse)
    val gatewayId = cameraGatewayId
    val conversationId = cameraConversationId
    cameraUri = null
    cameraGatewayId = null
    cameraConversationId = null
    if (uri != null) {
      if (saved && gatewayId != null && connection.profile?.gatewayId == gatewayId &&
        conversationId == connection.selectedConversationId) {
        if (conversationId != null) latestAddCapturedAttachment(gatewayId, conversationId, uri)
      } else CameraCaptureStore.discard(context, uri)
    }
  }
  val capturePhoto: (String, String) -> Unit = { gatewayId, conversationId ->
    var uri: Uri? = null
    try {
      uri = CameraCaptureStore.create(context)
      cameraUri = uri.toString()
      cameraGatewayId = gatewayId
      cameraConversationId = conversationId
      cameraPicker.launch(uri)
    } catch (_: Exception) {
      uri?.let { CameraCaptureStore.discard(context, it) }
      cameraUri = null
      cameraGatewayId = null
      cameraConversationId = null
      xopcShowToast(context, R.string.camera_capture_error)
    }
  }
  var pendingCameraGatewayId by rememberSaveable { mutableStateOf<String?>(null) }
  var pendingCameraConversationId by rememberSaveable { mutableStateOf<String?>(null) }
  val capturePermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
    val gatewayId = pendingCameraGatewayId
    val conversationId = pendingCameraConversationId
    pendingCameraGatewayId = null
    pendingCameraConversationId = null
    if (granted && gatewayId != null && conversationId != null && connection.profile?.gatewayId == gatewayId &&
      conversationId == connection.selectedConversationId) {
      capturePhoto(gatewayId, conversationId)
    }
  }
  val launchCamera: (String, String) -> Unit = { gatewayId, conversationId ->
    if (ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
      capturePhoto(gatewayId, conversationId)
    } else if (pendingCameraGatewayId == null) {
      pendingCameraGatewayId = gatewayId
      pendingCameraConversationId = conversationId
      capturePermission.launch(Manifest.permission.CAMERA)
    }
  }
  val navState = rememberMobileTabNavState()
  ExternalIntakeHost(connection, onSearchExternalConversations, onAppendExternalFiles) {
    val targetId = connection.selectedConversationId
    val assistantId = connection.me.agent?.conversationId
    if (targetId != null && targetId != assistantId) {
      navState.openOrdinaryChat(conversationId = targetId)
    } else {
      navState.openPushTarget(PushNavTarget.AdaHome)
    }
  }
  var wasUnpaired by remember { mutableStateOf(connection.profile == null) }
  LaunchedEffect(connection.profile?.gatewayId) {
    if (connection.profile == null) wasUnpaired = true
    else if (wasUnpaired) {
      if (navState.topRoute !is MobileRoute.Settings) {
        val cid = connection.selectedConversationId
        val assistantId = connection.me.agent?.conversationId
        if (cid != null && cid != assistantId && connection.localChatDraft) {
          navState.resetForGatewaySwitch(
            initialConversationId = cid,
            initialAgentId = connection.selectedAgentId.ifBlank { connection.defaultAgentId },
          )
        } else {
          navState.resetForGatewaySwitch()
        }
      }
      wasUnpaired = false
    }
  }
  LaunchedEffect(connection.chatNavigationId, connection.selectedConversationId) {
    val id = connection.chatNavigationId
    if (id != null && id == connection.selectedConversationId) {
      val assistantId = connection.me.agent?.conversationId
      val taskId = connection.taskConversationTaskId
      when {
        id == assistantId -> navState.openPushTarget(PushNavTarget.AdaHome)
        taskId != null -> navState.openTaskChat(taskId = taskId, conversationId = id)
        else -> navState.openOrdinaryChat(
          conversationId = id,
          agentId = connection.selectedAgentId.ifBlank { connection.defaultAgentId },
          title = connection.conversationSummary(id)?.title,
        )
      }
      onChatNavigationHandled(id)
    }
  }
  LaunchedEffect(connection.messageNoteFeedback) {
    val feedback = connection.messageNoteFeedback ?: return@LaunchedEffect
    xopcShowToast(context, if (feedback.saved) R.string.assistant_saved_note
      else R.string.assistant_save_note_error)
    onMessageNoteFeedbackHandled(feedback)
  }
  BrowserPreviewHost(browserPreviewAccess, connection) {
  androidx.compose.runtime.CompositionLocalProvider(
    LocalSideChatController provides gatewayVm?.sideChats,
    LocalChatStartersController provides gatewayVm?.chatStarters,
  ) {
  MainContent(navState = navState, mobilePush = mobilePush, connection = connection,
    onPair = onPair, onCancelPairing = onCancelPairing, onScanPairing = scanPairingCode,
    pairingScanning = pairingScannerOpen || pairingPermissionRequesting,
    pairingScanError = pairingScanError, onConversationSearchChange = onConversationSearchChange,
    onConversationScope = onConversationScope,
    onRefreshConversations = onRefreshConversations,
    onRefreshRecentConversations = onRefreshRecentConversations,
    sidebarDisplayActions = sidebarDisplayActions,
    onRefreshAssistantUnread = onRefreshAssistantUnread,
    onUpdateUnreadViewingContext = onUpdateUnreadViewingContext,
    onMarkConversationRead = onMarkConversationRead,
    onMarkAllConversationsRead = onMarkAllConversationsRead,
    onClearConversationsUnread = onClearConversationsUnread,
    onClearAssistantUnread = onClearAssistantUnread,
    onLoadMoreRecentConversations = onLoadMoreRecentConversations,
    onLoadCapabilities = onLoadCapabilities, onCapabilityPanel = onCapabilityPanel,
    onCapabilitySetupChat = onCapabilitySetupChat,
    onLoadCapabilityDevices = onLoadCapabilityDevices, onSetDeviceCapability = onSetDeviceCapability, onUseConnectedComputer = onUseConnectedComputer,
    onShareDeviceConnectionFile = onShareDeviceConnectionFile, onReselectConnectedComputer = onReselectConnectedComputer,
    onCreateAgentConversation = onCreateAgentConversation,
    onLoadMoreConversations = onLoadMoreConversations, onLoadOlderHistory = onLoadOlderHistory,
    onSelectConversation = onSelectConversation,
    onRestoreConversation = onRestoreConversation,
    onSelectProjectConversation = onSelectProjectConversation,
    onRetryConversation = onRetryConversation,
    onRetryChatNetwork = onRetryChatNetwork,
    onSelectTaskChildConversation = onSelectTaskChildConversation,
    onCreateConversation = onCreateConversation,
    onCreateOrdinaryDraft = onCreateOrdinaryDraft,
    onCreateInChatDraft = onCreateInChatDraft,
    onCreateProjectConversation = onCreateProjectConversation,
    onDiscardDraft = onDiscardDraft,
    onBeginRename = onBeginRename, onRenameDraftChange = onRenameDraftChange,
    onSaveRename = onSaveRename, onCancelRename = onCancelRename,
    onTogglePin = onTogglePin,
    onToggleArchive = onToggleArchive,
    onBatchConversations = onBatchConversations,
    onBeginConversationShare = onBeginConversationShare,
    onConfirmConversationShare = onConfirmConversationShare,
    onDismissConversationShare = onDismissConversationShare,
    onRevokeConversationShare = onRevokeConversationShare,
    onScheduleDelete = onScheduleDelete, onUndoDelete = onUndoDelete,
    onDismissComposerErrors = onDismissComposerErrors,
    onDraftChange = onDraftChange, onObserveSuggestion = onObserveSuggestion,
    onSendSuggestion = onSendSuggestion, onLoadComposerPalette = onLoadComposerPalette, onRemoveDraftRef = onRemoveDraftRef,
    onPickDraftAttachment = { kind, conversationId, availableSlots ->
      val gatewayId = connection.profile?.gatewayId
      if (gatewayId != null && connection.selectedConversationId == conversationId && availableSlots > 0) {
        if (kind == "camera") launchCamera(gatewayId, conversationId)
        else {
          pickerGatewayId = gatewayId
          pickerConversationId = conversationId
          when {
            kind != "photos" -> documentPicker.launch(arrayOf("*/*"))
            availableSlots == 1 -> singlePhotoPicker.launch(
              PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly),
            )
            else -> photoPicker.launch(PickVisualMediaRequest.Builder()
              .setMediaType(ActivityResultContracts.PickVisualMedia.ImageOnly)
              .setMaxItems(availableSlots)
              .setOrderedSelection(true)
              .build())
          }
        }
      }
    },
    onRemoveDraftAttachment = onRemoveDraftAttachment,
    onPreviewDraftImage = onPreviewDraftImage,
    onPreviewDraftFile = onPreviewDraftFile,
    onLoadReferences = onLoadReferences, onAddDraftRef = onAddDraftRef,
    onSendMessage = onSendMessage,
    onRetryPendingInput = onRetryPendingInput,
    onRetryQueuedInput = onRetryQueuedInput,
    onStopRun = onStopRun,
    onReloadModels = onReloadModels, onSelectModel = onSelectModel,
    onSelectThinking = onSelectThinking, onSelectServiceTier = onSelectServiceTier,
    approvalPolicyActions = approvalPolicyActions,
    onReloadAgents = onReloadAgents, onSwitchAgent = onSwitchAgent,
    onSwitchAgentInProject = onSwitchAgentInProject,
    onHandoffAgent = onHandoffAgent, onClearHandoffError = onClearHandoffError,
    onReloadContext = onReloadContext, onLoadContextPanel = onLoadContextPanel,
    onSetContextDirectory = onSetContextDirectory, onAddContextFile = onAddContextFile,
    onCreateContextConversation = onCreateContextConversation,
    onRefreshClarification = onRefreshClarification,
    onRespondToClarification = onRespondToClarification,
    onRefreshChatSchedule = onRefreshChatSchedule,
    onCreateChatSchedule = onCreateChatSchedule,
    onUpdateChatSchedule = onUpdateChatSchedule,
    onDeleteChatSchedule = onDeleteChatSchedule,
    onActivateChatScheduleDraft = onActivateChatScheduleDraft,
    onCancelChatScheduleDraft = onCancelChatScheduleDraft,
    onTriggerChatScheduleNow = onTriggerChatScheduleNow,
    onRefreshConnectionWait = onRefreshConnectionWait,
    onConnectionWaitAction = onConnectionWaitAction,
    onLoadMoreProgressTasks = onLoadMoreProgressTasks,
    onRefreshProgressTasks = onRefreshProgressTasks,
    onLoadAutomations = onLoadAutomations,
    onOpenAutomation = onOpenAutomation,
    onOpenAutomationRun = onOpenAutomationRun,
    onAutomationAction = onAutomationAction,
    assistantOverviewAccess = assistantOverviewAccess,
    onRequestAutomationConfiguration = onRequestAutomationConfiguration,
    onShowAutomationConfiguration = onShowAutomationConfiguration,
    onUpdateAutomation = onUpdateAutomation,
    onDeleteAutomation = onDeleteAutomation,
    onAutomationRunAction = onAutomationRunAction,
    onOpenProgressTask = onOpenProgressTask, onProgressTaskSearchChange = onProgressTaskSearchChange,
    onProgressTaskCommand = onProgressTaskCommand,
    onStartProgressTask = onStartProgressTask,
    onCreateTaskWithChat = onCreateTaskWithChat,
    onLoadProgressProjects = onLoadProgressProjects,
    onOpenProgressProject = onOpenProgressProject,
    onWriteProgressProject = onWriteProgressProject, onCreateProjectNote = onCreateProjectNote,
    onCreateProgressTask = onCreateProgressTask,
    onResolveTaskConversation = onResolveTaskConversation,
    onRestoreTaskConversation = onRestoreTaskConversation,
    onSaveProgressTask = onSaveProgressTask,
    onSubmitProgressTaskSearch = onSubmitProgressTaskSearch,
    onSaveMessageAsNote = onSaveMessageAsNote, onReuseMessage = onReuseMessage,
    onRegenerateMessage = onRegenerateMessage,
    onLoadMessageMedia = onLoadMessageMedia,
    messageMediaStreaming = messageMediaStreaming,
    generatedMediaAccess = generatedMediaAccess,
    modelSettingsAccess = modelSettingsAccess, browserPreviewAccess = browserPreviewAccess, spaceLibraryAccess = spaceLibraryAccess, spacesAccess = spacesAccess, cacheManager = cacheManager ?: gatewayVm?.cacheManager, onUseLibraryFile = onUseLibraryFile,
    onSpeechChunk = onSpeechChunk,
    onTranscribeAudio = onTranscribeAudio,
    onCreateVoiceCall = onCreateVoiceCall, onCancelVoiceCall = onCancelVoiceCall,
    onVoiceClarification = onVoiceClarification,
    onPendingVoiceApproval = onPendingVoiceApproval,
    onRespondVoiceApproval = onRespondVoiceApproval,
    onSendVoiceRecording = onSendVoiceRecording,
    onCopyMessageText = { value ->
      (context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager)
        .setPrimaryClip(ClipData.newPlainText(copyLabel, value))
      xopcShowToast(context, R.string.assistant_copied)
    },
    onLoadNotes = onLoadNotes, onNoteFileSpaces = onNoteFileSpaces,
    onNoteFiles = onNoteFiles,
    onNoteFileContent = onNoteFileContent, onUploadSpaceFile = onUploadSpaceFile, noteRecordings = noteRecordings,
    onLoadMoreNotes = onLoadMoreNotes, onOpenNote = onOpenNote,
    onNewNote = onNewNote, onNoteDraftChange = onNoteDraftChange, onSaveNoteDraft = onSaveNoteDraft,
    onCreatedNoteHandled = onCreatedNoteHandled,
    onOpenNoteDraft = onOpenNoteDraft,
    onEditNote = onEditNote, onResolveNoteConflict = onResolveNoteConflict,
    onNoteMetadataChange = onNoteMetadataChange,
    onLoadNoteHistory = onLoadNoteHistory, onLoadNoteSnapshot = onLoadNoteSnapshot,
    onRestoreNoteSnapshot = onRestoreNoteSnapshot,
    onNoteRestorationHandled = onNoteRestorationHandled,
    onDeleteNote = onDeleteNote, onNoteDeletionHandled = onNoteDeletionHandled,
    onShareNote = onShareNote, onDismissNoteShare = onDismissNoteShare,
    onNoteAiPreview = onNoteAiPreview, onApplyNoteAi = onApplyNoteAi,
    onContinueNoteChat = onContinueNoteChat,
    onAttachNoteFile = onAttachNoteFile,
    onAttachNoteVoice = onAttachNoteVoice,
    onLoadNoteAttachment = onLoadNoteAttachment,
    onToggleNoteTask = onToggleNoteTask,
    onNoteInsertBlockChange = onNoteInsertBlockChange,
    onLoadShares = onLoadShares, onCloseShares = onCloseShares,
    onRevokeShare = onRevokeShare, onExtendShare = onExtendShare,
    memoryRepository = memoryRepository,
    onLoadAssistant = onLoadAssistant,
    onOpenAssistant = onOpenAssistant,
    onLoadAssistantVoiceChoices = onLoadAssistantVoiceChoices,
    onUpdateAssistantProfile = onUpdateAssistantProfile,
    onLoadAssistantModel = onLoadAssistantModel, onSaveAssistantModel = onSaveAssistantModel,
    onLoadProactivity = onLoadProactivity,
    onSaveProactivity = onSaveProactivity,
    onUploadAssistantAvatar = onUploadAssistantAvatar,
    onOpenGatewayProfiles = onOpenGatewayProfiles,
    onProbeGateway = onProbeGateway,
    onActivateGateway = onActivateGateway,
    onSelectGatewayRoute = onSelectGatewayRoute,
    onRenameGateway = onRenameGateway,
    onRemoveGateway = onRemoveGateway,
    appearanceMode = appearanceMode, onAppearanceModeChange = onAppearanceModeChange,
    colorScheme = colorScheme, onColorSchemeChange = onColorSchemeChange,
    language = language, onLanguageChange = onLanguageChange,
    onRespondToSecretRequest = resolvedRespondToSecretRequest,
    onClearSecretRequestError = resolvedClearSecretRequestError,
    appUpdateState = appUpdateState,
    appUpdateActions = appUpdateActions,
    modifier = modifier)
  }
  }
  if (pairingScannerOpen) PairingQrScannerDialog(
    onDetected = { invitation ->
      pairingScannerOpen = false
      handlePairingInvitation(invitation)
    },
    onClose = { pairingScannerOpen = false },
    onError = {
      pairingScannerOpen = false
      pairingScanError = true
    },
    decodeImageUri = decodePairingImageUri,
  )
  if (pairingPermissionRationale) XopcConfirmDialog(
    onDismiss = { pairingPermissionRationale = false },
    onConfirm = {
      pairingPermissionRationale = false
      pairingPermissionRequesting = true
      pairingCameraPermission.launch(Manifest.permission.CAMERA)
    },
    title = stringResource(R.string.pairing_camera_permission_title),
    message = stringResource(R.string.pairing_camera_permission_message),
    confirmLabel = stringResource(R.string.pairing_camera_permission_continue),
  )
  if (pairingPermissionPermanentlyDenied) XopcConfirmDialog(
    onDismiss = { pairingPermissionPermanentlyDenied = false },
    onConfirm = {
      pairingPermissionPermanentlyDenied = false
      runCatching {
        context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
          Uri.fromParts("package", context.packageName, null)))
      }
    },
    title = stringResource(R.string.pairing_camera_permission_title),
    message = stringResource(R.string.pairing_camera_permission_settings_message),
    confirmLabel = stringResource(R.string.pairing_camera_permission_settings),
  )
}

@OptIn(ExperimentalLayoutApi::class, ExperimentalMaterial3Api::class)
@Composable
internal fun MainContent(
  selectedTab: HomeTab? = null,
  onSelectTab: (HomeTab) -> Unit = {},
  connection: ConnectionUiState = ConnectionUiState(),
  mobilePush: ai.xopc.mobile.gateway.MobilePushClient? = null,
  onPair: (String) -> Unit = {},
  onCancelPairing: () -> Unit = {},
  onScanPairing: () -> Unit = {},
  pairingScanning: Boolean = false,
  pairingScanError: Boolean = false,
  onConversationSearchChange: (String) -> Unit = {},
  onConversationScope: (ConversationHistoryScope?) -> Unit = {},
  onRefreshConversations: () -> Unit = {},
  onRefreshRecentConversations: () -> Unit = {},
  sidebarDisplayActions: SidebarDisplayActions = SidebarDisplayActions(),
  onRefreshAssistantUnread: suspend (String, String?, String?) -> Unit = { _, _, _ -> },
  onUpdateUnreadViewingContext: (String?, String?, String?, String?) -> Unit = { _, _, _, _ -> },
  onMarkConversationRead: (String, String?, Long?) -> Unit = { _, _, _ -> },
  onMarkAllConversationsRead: () -> Unit = {},
  onClearConversationsUnread: (((Boolean) -> Unit)) -> Unit = { cb -> onMarkAllConversationsRead(); cb(true) },
  onClearAssistantUnread: (((Boolean) -> Unit)) -> Unit = { cb -> cb(true) },
  onLoadMoreRecentConversations: () -> Unit = {},
  onLoadCapabilities: suspend (String) -> CapabilityPage = { CapabilityPage(emptyList()) },
  onCapabilitySetupChat: (String, Boolean) -> Unit = { _, _ -> },
  onCapabilityPanel: suspend (String, String, JSONObject?) -> JSONObject = { _, _, _ -> JSONObject() },
  onSetDeviceCapability: suspend (String, Boolean, String) -> Unit = { _, _, _ -> },
  onLoadCapabilityDevices: suspend () -> ai.xopc.mobile.gateway.DeviceConnections = { ai.xopc.mobile.gateway.DeviceConnections(null, emptyList()) },
  onUseConnectedComputer: suspend (String) -> Unit = {},
  onShareDeviceConnectionFile: suspend (Uri) -> Unit = {},
  onReselectConnectedComputer: () -> Unit = {},
  onCreateAgentConversation: (String) -> Unit = {},
  onLoadMoreConversations: () -> Unit = {},
  onLoadOlderHistory: () -> Unit = {},
  onSelectConversation: (String) -> Unit = {},
  onRestoreConversation: (String) -> Unit = onSelectConversation,
  onSelectProjectConversation: (String, String) -> Unit = { id, _ -> onRestoreConversation(id) },
  onRetryConversation: (String) -> Unit = onSelectConversation,
  onRetryChatNetwork: () -> Unit = {},
  onSelectTaskChildConversation: (String, String) -> Unit = { _, _ -> },
  onCreateConversation: () -> Unit = {},
  onCreateOrdinaryDraft: suspend () -> String = { error("UNAVAILABLE") },
  onCreateInChatDraft: (suspend () -> String)? = null,
  onCreateProjectConversation: suspend (String) -> String = { error("UNAVAILABLE") },
  onDiscardDraft: (String) -> Unit = {},
  onBeginRename: (String) -> Unit = {},
  onRenameDraftChange: (String) -> Unit = {},
  onSaveRename: () -> Unit = {},
  onCancelRename: () -> Unit = {},
  onTogglePin: (String) -> Unit = {},
  onToggleArchive: (String) -> Unit = {},
  onBatchConversations: (List<String>, String) -> Unit = { _, _ -> },
  onBeginConversationShare: (String) -> Unit = {},
  onConfirmConversationShare: (Long, List<String>) -> Unit = { _, _ -> },
  onDismissConversationShare: () -> Unit = {},
  onRevokeConversationShare: () -> Unit = {},
  onScheduleDelete: (String) -> Unit = {},
  onUndoDelete: () -> Unit = {},
  onDismissComposerErrors: (String?, String?) -> Unit = { _, _ -> },
  onDraftChange: (String) -> Unit = {},
  onObserveSuggestion: (String?) -> Unit = {},
  onSendSuggestion: (String) -> Boolean = { false },
  onLoadComposerPalette: suspend (String) -> List<ComposerPaletteItem> = { emptyList() },
  onPickDraftAttachment: (String, String, Int) -> Unit = { _, _, _ -> },
  onRemoveDraftAttachment: (String) -> Unit = {},
  onPreviewDraftImage: suspend (String, ChatAttachment) -> Bitmap? = { _, _ -> null },
  onPreviewDraftFile: suspend (String, ChatAttachment) -> ByteArray? = { _, _ -> null },
  onRemoveDraftRef: (String, String) -> Unit = { _, _ -> },
  onLoadReferences: (String, String) -> Unit = { _, _ -> },
  onAddDraftRef: (ReferencePickerItem) -> Boolean = { false },
  onSendMessage: (String) -> Unit = {},
  onRetryPendingInput: () -> Unit = {},
  onRetryQueuedInput: (String) -> Unit = { onRetryPendingInput() },
  onStopRun: () -> Unit = {},
  onReloadModels: () -> Unit = {},
  onSelectModel: (String) -> Unit = {},
  onSelectThinking: (String) -> Unit = {},
  onSelectServiceTier: (String) -> Unit = {},
  approvalPolicyActions: ApprovalPolicyActions = ApprovalPolicyActions(),
  onReloadAgents: () -> Unit = {},
  onSwitchAgent: (String, Boolean) -> Unit = { _, _ -> },
  onSwitchAgentInProject: (String, String, Boolean) -> Unit = { _, _, _ -> },
  onHandoffAgent: (String) -> Unit = {},
  onClearHandoffError: () -> Unit = {},
  onReloadContext: () -> Unit = {},
  onLoadContextPanel: (String, String, String) -> Unit = { _, _, _ -> },
  onSetContextDirectory: () -> Unit = {},
  onAddContextFile: (ManagedFile) -> Unit = {},
  onCreateContextConversation: (String?, String?) -> Unit = { _, _ -> },
  onRefreshClarification: () -> Unit = {},
  onRespondToClarification: (ClarificationCommand) -> Unit = {},
  onRefreshChatSchedule: (String?) -> Unit = {},
  onCreateChatSchedule: suspend (String, ChatScheduleMutationInput) -> ChatScheduleState = { _, _ -> error("UNAVAILABLE") },
  onUpdateChatSchedule: suspend (String, String, ChatScheduleMutationInput) -> ChatScheduleState = { _, _, _ -> error("UNAVAILABLE") },
  onDeleteChatSchedule: suspend (String, String) -> ChatScheduleState = { _, _ -> error("UNAVAILABLE") },
  onActivateChatScheduleDraft: suspend (String, String) -> ChatScheduleState = { _, _ -> error("UNAVAILABLE") },
  onCancelChatScheduleDraft: suspend (String, String) -> ChatScheduleState = { _, _ -> error("UNAVAILABLE") },
  onTriggerChatScheduleNow: suspend (String, String) -> ChatScheduleTriggerResult = { _, _ -> error("UNAVAILABLE") },
  onRefreshConnectionWait: () -> Unit = {},
  onConnectionWaitAction: suspend (ai.xopc.mobile.gateway.ConnectionWaitSnapshot, String, String?, String?) -> String? = { _, _, _, _ -> null },
  onLoadAutomations: () -> Unit = {},
  onOpenAutomation: (String) -> Unit = {},
  onOpenAutomationRun: (String) -> Unit = {},
  onAutomationAction: (String, String) -> Unit = { _, _ -> },
  assistantOverviewAccess: ai.xopc.mobile.gateway.AssistantOverviewAccess? = null,
  onRequestAutomationConfiguration: suspend (String?, String?) -> String = { _, _ -> error("UNAVAILABLE") },
  onShowAutomationConfiguration: (String, String) -> Unit = { _, _ -> },
  onUpdateAutomation: (String, String, String, String, String) -> Unit = { _, _, _, _, _ -> },
  onDeleteAutomation: (String, String) -> Unit = { _, _ -> },
  onAutomationRunAction: (String, String) -> Unit = { _, _ -> },
  onRefreshProgressTasks: () -> Unit = {},
  onLoadMoreProgressTasks: () -> Unit = {},
  onOpenProgressTask: (String) -> Unit = {},
  onProgressTaskCommand: (String) -> Unit = {},
  onStartProgressTask: (String) -> Unit = {},
  onCreateTaskWithChat: () -> Unit = {},
  onLoadProgressProjects: () -> Unit = {},
  onOpenProgressProject: (String) -> Unit = {},
  onWriteProgressProject: suspend (ai.xopc.mobile.gateway.ProjectMutation) -> ai.xopc.mobile.gateway.ProgressProject = { error("UNAVAILABLE") },
  onCreateProjectNote: (String) -> Unit = {},
  onCreateProgressTask: (ProgressTaskEdit) -> Unit = {},
  onResolveTaskConversation: suspend (String) -> String = { error("UNAVAILABLE") },
  onRestoreTaskConversation: (String, String) -> Unit = { _, _ -> },
  onSaveProgressTask: (String, Int, ProgressTaskEdit) -> Unit = { _, _, _ -> },
  onProgressTaskSearchChange: (String) -> Unit = {},
  onSubmitProgressTaskSearch: () -> Unit = {},
  onSaveMessageAsNote: (String) -> Unit = {},
  onReuseMessage: (String) -> Boolean = { false },
  onRegenerateMessage: (String) -> Boolean = { false },
  generatedMediaAccess: GeneratedMediaAccess? = null,
  modelSettingsAccess: ai.xopc.mobile.gateway.ModelSettingsAccess? = null,
  browserPreviewAccess: ai.xopc.mobile.gateway.BrowserPreviewAccess? = null,
  spaceLibraryAccess: ai.xopc.mobile.gateway.SpaceLibraryAccess? = null,
  spacesAccess: ai.xopc.mobile.gateway.SpacesAccess? = null,
  cacheManager: ai.xopc.mobile.gateway.MobileCacheManager? = null,
  onUseLibraryFile: suspend (String, ai.xopc.mobile.gateway.LibraryVersion, ai.xopc.mobile.gateway.LibraryOrigin?) -> Unit =
    { _, _, _ -> error("LIBRARY_UNAVAILABLE") },
  onLoadMessageMedia: suspend (String, ConversationMedia) -> ByteArray = { _, _ ->
    throw IllegalStateException("MEDIA_UNAVAILABLE")
  },
  messageMediaStreaming: MessageMediaStreaming? = null,
  onSpeechChunk: suspend (String, String) -> ByteArray = { _, _ ->
    throw IllegalStateException("SPEECH_UNAVAILABLE")
  },
  onTranscribeAudio: suspend (ByteArray, String) -> String = { _, _ ->
    throw IllegalStateException("TRANSCRIPTION_UNAVAILABLE")
  },
  onCreateVoiceCall: suspend (String, String, String, Boolean) -> VoiceCallConnection = { _, _, _, _ ->
    throw IllegalStateException("VOICE_UNAVAILABLE")
  },
  onCancelVoiceCall: suspend (VoiceCallConnection) -> Unit = {},
  onVoiceClarification: suspend (String, Int, String, String) -> Unit = { _, _, _, _ -> },
  onPendingVoiceApproval: suspend (String) -> VoiceApproval? = { null },
  onRespondVoiceApproval: suspend (VoiceApproval, Boolean) -> Unit = { _, _ -> },
  onSendVoiceRecording: suspend (ByteArray, Int) -> Unit = { _, _ ->
    throw IllegalStateException("VOICE_UNAVAILABLE")
  },
  onCopyMessageText: (String) -> Unit = {},
  onLoadNotes: (String, String) -> Unit = { _, _ -> },
  onNoteFileSpaces: suspend () -> List<ManagedFileSpace> = { emptyList() },
  onNoteFiles: suspend (String?, String, String) -> List<ManagedFile> = { _, _, _ -> emptyList() },
  onNoteFileContent: suspend (String) -> ByteArray = { byteArrayOf() },
  onUploadSpaceFile: (suspend (String, String, String, Uri, String?) -> ManagedFile)? = null,
  noteRecordings: ai.xopc.mobile.gateway.NoteRecordingsGateway? = null,
  onLoadMoreNotes: () -> Unit = {},
  onOpenNote: (String) -> Unit = {},
  onNewNote: () -> Unit = {},
  onNoteDraftChange: (String, String) -> Unit = { _, _ -> },
  onSaveNoteDraft: () -> Unit = {},
  onCreatedNoteHandled: (String) -> Unit = {},
  onOpenNoteDraft: (String) -> Unit = {},
  onEditNote: () -> Unit = {},
  onResolveNoteConflict: (Boolean) -> Unit = {},
  onNoteMetadataChange: (NoteMetadataPatch) -> Unit = {},
  onLoadNoteHistory: () -> Unit = {},
  onLoadNoteSnapshot: (Long) -> Unit = {},
  onRestoreNoteSnapshot: () -> Unit = {},
  onNoteRestorationHandled: (String) -> Unit = {},
  onDeleteNote: () -> Unit = {},
  onNoteDeletionHandled: (String) -> Unit = {},
  onShareNote: () -> Unit = {},
  onDismissNoteShare: () -> Unit = {},
  onNoteAiPreview: suspend (String) -> NoteAiPreview = { throw IllegalStateException("AI_UNAVAILABLE") },
  onApplyNoteAi: (NoteAiPreview) -> Unit = {},
  onContinueNoteChat: suspend (String, String?) -> String = { _, _ -> throw IllegalStateException("CHAT_UNAVAILABLE") },
  onAttachNoteFile: suspend (Uri) -> Unit = { throw IllegalStateException("MEDIA_UNAVAILABLE") },
  onAttachNoteVoice: suspend (ByteArray, Int) -> Unit = { _, _ ->
    throw IllegalStateException("MEDIA_UNAVAILABLE")
  },
  onLoadNoteAttachment: suspend (String, String) -> ByteArray = { _, _ -> byteArrayOf() },
  onToggleNoteTask: (Int, Boolean) -> Unit = { _, _ -> },
  onNoteInsertBlockChange: (Int) -> Unit = {},
  onLoadShares: () -> Unit = {},
  onCloseShares: () -> Unit = {},
  onRevokeShare: (String) -> Unit = {},
  onExtendShare: (String, Int) -> Unit = { _, _ -> },
  memoryRepository: MemoryRepository? = null,
  onLoadAssistant: () -> Unit = {},
  onOpenAssistant: () -> Unit = {},
  onLoadAssistantVoiceChoices: () -> Unit = {},
  onUpdateAssistantProfile: (String, String, String?, Boolean, String) -> Unit = { _, _, _, _, _ -> },
  onLoadAssistantModel: LoadAssistantModel? = null,
  onSaveAssistantModel: SaveAssistantModel? = null,
  onLoadProactivity: suspend () -> ai.xopc.mobile.gateway.ProactivitySettings = { error("UNAVAILABLE") },
  onSaveProactivity: suspend (ai.xopc.mobile.gateway.ProactivitySettings) -> ai.xopc.mobile.gateway.ProactivitySettings = { error("UNAVAILABLE") },
  onUploadAssistantAvatar: suspend (ByteArray) -> Unit = {},
  onOpenGatewayProfiles: () -> Unit = {},
  onProbeGateway: (String) -> Unit = {},
  onActivateGateway: (String) -> Unit = {},
  onSelectGatewayRoute: (String, String) -> Unit = { _, _ -> },
  onRenameGateway: (String, String) -> Unit = { _, _ -> },
  onRemoveGateway: (String) -> Unit = {},
  appearanceMode: String = "system",
  onAppearanceModeChange: (String) -> Unit = {},
  colorScheme: String = "default",
  onColorSchemeChange: (String) -> Unit = {},
  language: String = "system",
  onLanguageChange: (String) -> Unit = {},
  onRespondToSecretRequest: suspend (String, SecretSubmission) -> Boolean = { _, _ -> false },
  onClearSecretRequestError: () -> Unit = {},
  appUpdateState: ai.xopc.mobile.gateway.AppUpdateUiState = ai.xopc.mobile.gateway.AppUpdateUiState(),
  appUpdateActions: AppUpdateActions = AppUpdateActions(),
  navState: MobileTabNavState = rememberMobileTabNavState(selectedTab?.toNavSnapshot() ?: MobileNavSnapshot()),
  modifier: Modifier = Modifier,
) {
  val gatewayId = connection.profile?.gatewayId
  val gatewayScope = connection.profile?.let { it.gatewayId to it.deviceId }
  val isPaired = gatewayId != null
  val activeTab = navState.selectedTab
  val rawTopRoute = navState.topRoute
  val assistantConversationId = connection.me.agent?.conversationId
  val preboundStartupDraftRoute = if (activeTab == MobileTab.Conversations && rawTopRoute == null &&
    connection.selectedConversationId != null && connection.selectedConversationId != assistantConversationId &&
    connection.localChatDraft) {
    MobileRoute.SessionChat(
      conversationId = connection.selectedConversationId,
      agentId = connection.selectedAgentId.ifBlank { connection.defaultAgentId },
    )
  } else null
  val topRoute = rawTopRoute ?: preboundStartupDraftRoute
  val sideChats = LocalSideChatController.current
  val sideChatState = sideChats?.state?.collectAsState()?.value ?: SideChatUiState()
  val chatStarters = LocalChatStartersController.current
  val starterDeckState = chatStarters?.state?.collectAsState()?.value ?: ChatStartersUiState()
  val isAdaRoot = activeTab == MobileTab.Ada && topRoute == null
  val isChatRoute = isAdaRoot ||
    topRoute is MobileRoute.SessionChat ||
    topRoute is MobileRoute.TaskChat ||
    topRoute is MobileRoute.ProjectChat ||
    topRoute is MobileRoute.AutomationSetupChat
  val activeChatConnection = if (isAdaRoot) connection.forAdaRoot() else connection
  val taskRoute = topRoute as? MobileRoute.TaskChat
  val chatRouteReady = when (topRoute) {
    is MobileRoute.TaskChat -> topRoute.matchesConversation(connection.selectedConversationId, connection.taskConversationTaskId)
    is MobileRoute.SessionChat -> topRoute.effectiveConversationId == connection.selectedConversationId
    else -> true
  }
  val conversationId = activeChatConnection.selectedConversationId.takeIf { chatRouteReady }

  // Bridge external legacy HomeTab updates (used in instrumentation tests).
  var lastExternalTab by remember { mutableStateOf(selectedTab) }
  LaunchedEffect(selectedTab) {
    if (selectedTab != null && selectedTab != lastExternalTab) {
      lastExternalTab = selectedTab
      when (selectedTab) {
        HomeTab.Assistant -> navState.openPushTarget(PushNavTarget.AdaHome)
        HomeTab.Conversations -> navState.selectTab(MobileTab.Conversations)
        HomeTab.Tasks -> {
          navState.selectTab(MobileTab.More)
          if (navState.stackFor(MobileTab.More).lastOrNull() != MobileRoute.TasksBrowse) {
            navState.push(MobileRoute.TasksBrowse, MobileTab.More)
          }
        }
        HomeTab.Projects -> {
          navState.selectTab(MobileTab.More)
          if (navState.stackFor(MobileTab.More).lastOrNull() != MobileRoute.ProjectsBrowse) {
            navState.push(MobileRoute.ProjectsBrowse, MobileTab.More)
          }
        }
        HomeTab.Automations -> {
          navState.selectTab(MobileTab.More)
          if (navState.stackFor(MobileTab.More).lastOrNull() != MobileRoute.Automations) {
            navState.push(MobileRoute.Automations, MobileTab.More)
          }
        }
        HomeTab.Notes -> navState.selectTab(MobileTab.Notes)
        HomeTab.Library -> navState.selectTab(MobileTab.Library)
        HomeTab.Capabilities -> navState.openSidebarTool(MobileRoute.Capabilities())
        HomeTab.Me -> navState.openSidebarTool(MobileRoute.Settings())
      }
    }
  }

  val inputVoicePermissionDeniedText = stringResource(R.string.voice_permission_denied)
  val voiceRecordError = stringResource(R.string.voice_record_error)
  val voiceContext = LocalContext.current
  val lifecycleOwner = LocalLifecycleOwner.current
  val voiceScope = rememberCoroutineScope()
  val currentSpeechFetch by rememberUpdatedState(onSpeechChunk)
  val reader = remember(gatewayId, connection.profile?.deviceId) {
    ReadAloudController(voiceContext, voiceScope) { text, language -> currentSpeechFetch(text, language) }
  }
  DisposableEffect(reader) { onDispose { reader.stop() } }
  val currentVoiceCreate by rememberUpdatedState(onCreateVoiceCall)
  val currentVoiceCancel by rememberUpdatedState(onCancelVoiceCall)
  val currentVoiceClarification by rememberUpdatedState(onVoiceClarification)
  val currentPendingVoiceApproval by rememberUpdatedState(onPendingVoiceApproval)
  val currentRespondVoiceApproval by rememberUpdatedState(onRespondVoiceApproval)
  val voiceCall = remember(gatewayId) {
    RealtimeVoiceController(voiceContext, voiceScope,
      { id, mode, callId, recovery -> currentVoiceCreate(id, mode, callId, recovery) }, { call -> currentVoiceCancel(call) },
      { id, version, action, answer -> currentVoiceClarification(id, version, action, answer) },
      { id -> currentPendingVoiceApproval(id) },
      { approval, allow -> currentRespondVoiceApproval(approval, allow) })
  }

  LaunchedEffect(voiceCall) {
    try { awaitCancellation() }
    finally { withContext(NonCancellable) { voiceCall.stop() } }
  }
  val inputVoice = remember(gatewayId, conversationId, activeTab, topRoute?.routeKey) {
    VoiceMemoRecorder(voiceContext)
  }
  var inputVoiceMode by remember(gatewayId, conversationId, activeTab, topRoute?.routeKey) {
    mutableStateOf(false)
  }
  var inputVoiceHeld by remember(inputVoice) { mutableStateOf(false) }
  var inputVoiceBusy by remember(inputVoice) { mutableStateOf(false) }
  val inputVoiceNotice = remember(inputVoice) { TransientComposerNotice(voiceScope) }
  val inputVoiceError = inputVoiceNotice.message
  val currentInputVoice by rememberUpdatedState(inputVoice)
  var permissionTarget by remember { mutableStateOf<VoiceMemoRecorder?>(null) }
  var inputVoiceDestination by remember(inputVoice) { mutableStateOf("send") }
  var inputVoiceRetryDestination by remember(inputVoice) { mutableStateOf("send") }
  var inputVoiceElapsed by remember(inputVoice) { mutableIntStateOf(0) }
  DisposableEffect(inputVoice) { onDispose { inputVoice.cancel(); inputVoiceNotice.clear() } }
  LaunchedEffect(inputVoiceHeld) {
    while (inputVoiceHeld) {
      inputVoiceElapsed = inputVoice.elapsedSeconds
      delay(250)
    }
  }
  val inputVoicePermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
    val target = permissionTarget
    permissionTarget = null
    if (target !== inputVoice) return@rememberLauncherForActivityResult
    if (granted) inputVoiceMode = true
    else inputVoiceNotice.show(inputVoicePermissionDeniedText)
  }
  val voiceFocusManager = LocalFocusManager.current
  DisposableEffect(lifecycleOwner, voiceCall, inputVoice) {
    val observer = LifecycleEventObserver { _, event ->
      if (event == Lifecycle.Event.ON_STOP) {
        permissionTarget = null; inputVoiceNotice.clear()
        onDismissComposerErrors(gatewayId, conversationId)
        if (voiceCall.phase != "idle") voiceCall.onBackground()
        if (inputVoice.phase != "idle") {
          inputVoice.cancel(); inputVoiceHeld = false
        }
      } else if (event == Lifecycle.Event.ON_START) {
        voiceScope.launch { voiceCall.onForeground() }
      }
    }
    lifecycleOwner.lifecycle.addObserver(observer)
    onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
  }
  var pendingVoiceMode by remember(gatewayId) { mutableStateOf<String?>(null) }
  var activeVoiceConversationId by remember(gatewayId) { mutableStateOf<String?>(null) }
  var voicePermissionDenied by remember(gatewayId) { mutableStateOf(false) }
  val voicePermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
    if (granted) {
      pendingVoiceMode = pendingVoiceMode ?: "auto"
      if (conversationId == null) onCreateConversation()
    }
    else { pendingVoiceMode = null; voicePermissionDenied = true }
  }
  fun requestVoice(mode: String) {
    pendingVoiceMode = mode
    voicePermissionDenied = false
    if (ContextCompat.checkSelfPermission(voiceContext, Manifest.permission.RECORD_AUDIO) !=
      PackageManager.PERMISSION_GRANTED) voicePermission.launch(Manifest.permission.RECORD_AUDIO)
    else if (conversationId == null) onCreateConversation()
  }
  LaunchedEffect(pendingVoiceMode, conversationId) {
    val mode = pendingVoiceMode ?: return@LaunchedEffect
    val id = conversationId ?: return@LaunchedEffect
    if (ContextCompat.checkSelfPermission(voiceContext, Manifest.permission.RECORD_AUDIO) !=
      PackageManager.PERMISSION_GRANTED) return@LaunchedEffect
    pendingVoiceMode = null
    MusicPlayback.pause()
    reader.stop()
    activeVoiceConversationId = id
    voiceCall.start(id, mode)
  }

  var taskDetailsOpen by rememberSaveable(gatewayId, connection.taskConversationTaskId) { mutableStateOf(false) }
  var editingOverviewProfile by remember(gatewayId) { mutableStateOf(false) }
  var overviewMedia by remember(gatewayId) { mutableStateOf<MessagePreviewRequest?>(null) }
  val playback = MusicPlayback.state.collectAsStateWithLifecycle()
  val currentMusic by remember { derivedStateOf { playback.value?.track } }
  val activeMusic = currentMusic?.takeIf { it.gatewayId == gatewayId }
  var inlineMusicKey by remember(gatewayId) { mutableStateOf<String?>(null) }
  var musicPlayerOpen by rememberSaveable(gatewayId) { mutableStateOf(false) }
  val downloadMusic = rememberMusicDownload(generatedMediaAccess)
  LaunchedEffect(gatewayId, currentMusic?.gatewayId) {
    if (gatewayId != null && currentMusic?.gatewayId?.let { it != gatewayId } == true) MusicPlayback.stop()
  }
  var openingAutomation by remember(gatewayId) { mutableStateOf(false) }
  var openingProjectChat by remember(gatewayId) { mutableStateOf(false) }
  var openingOrdinaryDraft by remember(gatewayScope) { mutableStateOf(false) }

  var spaces by remember(gatewayScope) { mutableStateOf<List<ai.xopc.mobile.gateway.SpaceSummary>>(emptyList()) }
  var spacesLayout by remember(gatewayScope) { mutableStateOf(ai.xopc.mobile.gateway.SpacesLayout()) }
  var tabEditorRequest by remember(gatewayScope) { mutableStateOf<BottomTabEditorRequest?>(null) }
  val spacesScope = rememberCoroutineScope()
  var pendingToolQrScan by remember { mutableStateOf<Pair<String, (Result<String>) -> Unit>?>(null) }
  val refreshSpaces: suspend () -> Unit = {
    val profile = connection.profile
    val access = spacesAccess
    if (profile != null && access != null) {
      val fetchedSpaces = runCatching { access.listSpaces(profile) }.getOrNull()
      val fetchedLayout = runCatching { access.fetchLayout(profile) }.getOrNull()
      if (fetchedSpaces != null) spaces = fetchedSpaces
      if (fetchedLayout != null) spacesLayout = fetchedLayout
      val currentSpaces = fetchedSpaces ?: spaces
      val currentLayout = fetchedLayout ?: spacesLayout
      val pinnedIds = currentLayout.mobilePins.map { it.extensionId }.toSet()
      val targets = currentSpaces.filter { it.extensionId in pinnedIds && it.activeReleaseId != null }
      if (targets.isNotEmpty()) {
        val accountScope = "${profile.gatewayId}_${profile.deviceId}"
        val appContext = voiceContext.applicationContext
        spacesScope.launch(Dispatchers.IO) {
          val bundleCache = ai.xopc.mobile.gateway.SpaceBundleCache.shared(appContext)
          for (space in targets) {
            val releaseId = space.activeReleaseId ?: continue
            if (bundleCache.hasBundle(accountScope, space.extensionId, releaseId)) continue
            runCatching {
              val manifest = access.fetchBundle(profile, space.id, releaseId)
              bundleCache.store(manifest, accountScope)
            }
          }
        }
      }
    }
  }
  val applySpacesLayout: suspend (ai.xopc.mobile.gateway.SpacesLayout) -> Unit = { nextLayout ->
    val profile = connection.profile
    val access = spacesAccess
    val previousLayout = spacesLayout
    spacesLayout = nextLayout
    if (profile != null && access != null) {
      try {
        val synced = access.patchLayout(
          profile = profile,
          mobilePins = nextLayout.mobilePins,
          replacedMobileTabs = nextLayout.replacedMobileTabs,
          mobileTabOrder = nextLayout.mobileTabOrder,
        )
        spacesLayout = synced
      } catch (e: Throwable) {
        spacesLayout = previousLayout
        throw e
      }
    }
  }
  fun toggleSpaceBottomPin(space: ai.xopc.mobile.gateway.SpaceSummary) {
    val isPinned = spacesLayout.mobilePins.any { it.extensionId == space.extensionId }
    if (isPinned) {
      val next = BottomTabLayoutEditor.unpinSpace(spacesLayout, space.extensionId)
      spacesScope.launch { runCatching { applySpacesLayout(next) } }
      return
    }
    val installedIds = BottomTabLayoutEditor.installedExtensionIds(spaces)
    val activePinnedCount = spacesLayout.mobilePins.count { it.extensionId in installedIds }
    if (activePinnedCount >= BottomTabLayoutEditor.MAX_PINNED_SPACES) {
      tabEditorRequest = BottomTabEditorRequest(pendingExtensionId = space.extensionId)
      return
    }
    val next = BottomTabLayoutEditor.pinSpace(spacesLayout, space.extensionId)
    spacesScope.launch { runCatching { applySpacesLayout(next) } }
  }
  LaunchedEffect(
    gatewayScope,
    connection.profile?.gatewayId,
    connection.profile?.deviceId,
    connection.spacesSyncRevision,
    spacesAccess,
  ) {
    refreshSpaces()
  }
  val resolvedSpaceLayout = remember(spaces, spacesLayout) {
    ai.xopc.mobile.gateway.SpaceScheduleResolver.resolveMobileTabLayout(
      layout = spacesLayout,
      installedExtensionIds = BottomTabLayoutEditor.installedExtensionIds(spaces),
      preferFourCoreTabs = true,
    )
  }
  var savingMoreShortcut by remember { mutableStateOf(false) }
  fun replaceMoreShortcut(incoming: ReplaceableMobileTab, target: ReplaceableMobileTab) {
    if (savingMoreShortcut) return
    val next = BottomTabLayoutEditor.replaceShortcut(
      spacesLayout, resolvedSpaceLayout.visibleBottomTabs, incoming, target,
    ) ?: return
    savingMoreShortcut = true
    spacesScope.launch {
      try {
        applySpacesLayout(next)
      } catch (error: kotlinx.coroutines.CancellationException) {
        throw error
      } catch (_: Exception) {
        xopcShowToast(voiceContext, R.string.more_pin_failed)
      } finally {
        savingMoreShortcut = false
      }
    }
  }
  LaunchedEffect(resolvedSpaceLayout.visibleBottomTabs) {
    val pinnedIds = resolvedSpaceLayout.visibleBottomTabs
      .filterIsInstance<MobileTab.PinnedSpace>()
      .map { it.spaceId }
      .toSet()
    navState.setPinnedSpaceIds(pinnedIds)
  }
  val latestAppearance by rememberUpdatedState(appearanceMode)
  val latestColorScheme by rememberUpdatedState(colorScheme)
  val latestLanguage by rememberUpdatedState(language)
  val latestVisibleTabs by rememberUpdatedState(resolvedSpaceLayout.visibleBottomTabs)
  DisposableEffect(navState, onAppearanceModeChange, onColorSchemeChange) {
    fun wireTab(tab: MobileTab): String = when (tab) {
      MobileTab.Ada -> "ada"
      MobileTab.Conversations -> "conversations"
      MobileTab.Notes -> "notes"
      MobileTab.Library -> "library"
      MobileTab.More -> "more"
      is MobileTab.PinnedSpace -> "space:${tab.spaceId}"
    }
    ai.xopc.mobile.gateway.MobileAppToolBridge.register(object : ai.xopc.mobile.gateway.MobileAppToolBridge.Hooks {
      override fun readUIState(): ai.xopc.mobile.gateway.MobileAppUIStateSnapshot =
        ai.xopc.mobile.gateway.MobileAppUIStateSnapshot(
          activeTab = wireTab(navState.selectedTab),
          visibleTabs = latestVisibleTabs.map(::wireTab),
          appearance = latestAppearance,
          colorPreset = latestColorScheme,
          language = latestLanguage,
        )

      override fun openUI(target: String, tab: String?, spaceId: String?): Boolean {
        navState.setSidebarOpen(false)
        return when (target) {
          "bottom_tab_editor" -> {
            tabEditorRequest = BottomTabEditorRequest()
            true
          }
          "spaces_hub" -> {
            navState.openSidebarTool(MobileRoute.SpacesHub)
            true
          }
          "settings" -> {
            navState.openSidebarTool(MobileRoute.Settings())
            true
          }
          "search" -> {
            navState.openSidebarTool(MobileRoute.ConversationSearch())
            true
          }
          "space" -> {
            val id = spaceId?.trim().orEmpty()
            if (id.isEmpty()) false else {
              val pinnedTab = MobileTab.PinnedSpace(id)
              if (latestVisibleTabs.contains(pinnedTab)) {
                navState.selectTab(pinnedTab)
              } else {
                navState.push(MobileRoute.SpaceDetail(id))
              }
              true
            }
          }
          "tab" -> {
            val nextTab = when (tab) {
              "ada" -> MobileTab.Ada
              "conversations" -> MobileTab.Conversations
              "notes" -> MobileTab.Notes
              "library" -> MobileTab.Library
              "more" -> MobileTab.More
              else -> null
            } ?: return false
            navState.selectTab(nextTab)
            true
          }
          else -> false
        }
      }

      override fun setAppearance(appearance: String?, colorPreset: String?): Pair<String, String> {
        val nextAppearance = appearance ?: latestAppearance
        val nextPreset = colorPreset ?: latestColorScheme
        if (appearance != null) onAppearanceModeChange(appearance)
        if (colorPreset != null) onColorSchemeChange(colorPreset)
        return nextAppearance to nextPreset
      }

      override fun startQrScan(invocationId: String, onComplete: (Result<String>) -> Unit): Boolean {
        if (pendingToolQrScan != null) return false
        pendingToolQrScan = invocationId to onComplete
        return true
      }

      override fun cancelScan(invocationId: String) {
        if (pendingToolQrScan?.first == invocationId) {
          pendingToolQrScan = null
        }
      }
    })
    onDispose {
      ai.xopc.mobile.gateway.MobileAppToolBridge.register(null)
    }
  }
  val latestGatewayScope by rememberUpdatedState(gatewayScope)
  val latestGateway by rememberUpdatedState(gatewayId)
  val latestConversation by rememberUpdatedState(conversationId)
  val latestProject by rememberUpdatedState(connection.progress.projectId)
  val tabStateHolder = rememberSaveableStateHolder()
  val sidebar = remember(gatewayId) { ChatSidebarState() }
  fun setSidebarOpen(open: Boolean) {
    sidebar.open = open
    navState.setSidebarOpen(open)
  }
  LaunchedEffect(navState.sidebarOpen) {
    if (sidebar.open != navState.sidebarOpen) sidebar.open = navState.sidebarOpen
  }

  fun syncChatForActiveDestination() {
    val route = navState.topRoute
    val tab = navState.selectedTab
    when {
      tab == MobileTab.Ada && route == null -> {
        val assistantId = connection.me.agent?.conversationId
        if (assistantId != null && connection.selectedConversationId != assistantId) {
          onRestoreConversation(assistantId)
        } else if (assistantId == null && isPaired && !connection.me.agentCreating) {
          onOpenAssistant()
        }
      }
      route is MobileRoute.SessionChat -> {
        val cid = route.effectiveConversationId
        if (cid != null && cid != "pending-draft" && connection.selectedConversationId != cid) {
          onRestoreConversation(cid)
        }
      }
      route is MobileRoute.ProjectChat -> {
        val cid = route.conversationId
        if (cid != null && connection.selectedConversationId != cid) {
          onSelectProjectConversation(cid, route.projectId)
        }
      }
    }
  }

  // Synchronize selectedConversationId whenever navigating between AdaRoot and L1 chat routes.
  LaunchedEffect(activeTab, topRoute, assistantConversationId) {
    syncChatForActiveDestination()
  }

  var taskOpenFailed by remember(gatewayScope, activeTab, taskRoute) { mutableStateOf(false) }
  var taskOpenAttempt by remember(gatewayScope, activeTab, taskRoute) { mutableIntStateOf(0) }
  LaunchedEffect(gatewayScope, activeTab, taskRoute, taskOpenAttempt) {
    if (gatewayScope == null || taskRoute == null || chatRouteReady) return@LaunchedEffect
    taskOpenFailed = false
    val conversation = taskRoute.conversationId
    if (conversation != null) {
      onRestoreTaskConversation(taskRoute.taskId, conversation)
      return@LaunchedEffect
    }
    try {
      val resolvedId = onResolveTaskConversation(taskRoute.taskId)
      coroutineContext.ensureActive()
      if (latestGatewayScope == gatewayScope && navState.selectedTab == activeTab && navState.topRoute == taskRoute) {
        navState.openTaskChat(taskRoute.taskId, conversationId = resolvedId)
      }
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      taskOpenFailed = true
    }
  }

  fun openConversationRoute(id: String) {
    if (id == assistantConversationId) {
      navState.openPushTarget(PushNavTarget.AdaHome)
      onOpenAssistant()
    } else {
      navState.openOrdinaryChat(
        conversationId = id,
        agentId = connection.conversationSummary(id)?.agentId ?: connection.defaultAgentId,
        title = connection.conversationSummary(id)?.title,
      )
      onSelectConversation(id)
    }
  }

  var ordinaryDraftFailed by remember(gatewayScope) { mutableStateOf(false) }

  fun openNewOrdinaryDraft(fromRoot: Boolean = false, inheritCurrent: Boolean = false) {
    if (!isPaired || openingOrdinaryDraft || connection.creatingConversation) return
    openingOrdinaryDraft = true
    ordinaryDraftFailed = false
    val sourceTab = navState.selectedTab
    val sourceStack = navState.activeStack
    fun sourceIsCurrent() = latestGatewayScope == gatewayScope &&
      navState.selectedTab == sourceTab && navState.activeStack == sourceStack
    voiceScope.launch {
      try {
        val draftId = if (inheritCurrent && onCreateInChatDraft != null) {
          onCreateInChatDraft()
        } else {
          onCreateOrdinaryDraft()
        }
        if (sourceIsCurrent()) {
          val resolvedAgent = if (inheritCurrent) {
            connection.selectedAgentId.ifBlank { connection.defaultAgentId }
          } else {
            connection.defaultAgentId
          }
          navState.openOrdinaryChat(conversationId = draftId, agentId = resolvedAgent)
          onSelectConversation(draftId)
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        if (sourceIsCurrent()) {
          ordinaryDraftFailed = true
          if (!fromRoot) xopcShowToast(voiceContext, R.string.chat_create_error)
        }
      } finally {
        openingOrdinaryDraft = false
      }
    }
  }

  // Automatically replace a deleted / 404 active conversation with a fresh draft, and clean stale routes.
  var handledUnavailableRevision by remember(gatewayId) { mutableIntStateOf(connection.unavailableConversationRevision) }
  LaunchedEffect(connection.unavailableConversationRevision) {
    if (connection.unavailableConversationRevision > handledUnavailableRevision) {
      handledUnavailableRevision = connection.unavailableConversationRevision
      connection.unavailableConversationId?.let { missingId ->
        val wasCurrentVisible = conversationId == missingId ||
          (topRoute is MobileRoute.SessionChat && topRoute.effectiveConversationId == missingId) ||
          (topRoute is MobileRoute.ProjectChat && topRoute.conversationId == missingId)
        navState.onConversationDeletedOrMissing(missingId)
        if (wasCurrentVisible) {
          setSidebarOpen(false)
          openNewOrdinaryDraft(fromRoot = true)
        }
      }
    }
  }

  LaunchedEffect(activeTab, rawTopRoute, gatewayScope, preboundStartupDraftRoute?.conversationId) {
    if (isPaired && activeTab == MobileTab.Conversations && rawTopRoute == null) {
      if (preboundStartupDraftRoute != null) {
        navState.openOrdinaryChat(
          conversationId = preboundStartupDraftRoute.conversationId,
          agentId = preboundStartupDraftRoute.agentId,
        )
      } else {
        openNewOrdinaryDraft(fromRoot = true)
      }
    }
  }
  LaunchedEffect(sidebar.open, gatewayScope) {
    if (isPaired && sidebar.open) {
      // Wait for the drawer settle spring to land so the refresh state update does not stutter mid-slide.
      snapshotFlow { sidebar.progress >= 0.995f && !sidebar.dragging }.first { it }
      onRefreshRecentConversations()
    }
  }

  fun openTaskConversation(taskId: String) {
    navState.openTaskChat(taskId = taskId)
  }

  fun openProjectChat(id: String, projectId: String) {
    navState.openProjectChat(projectId = projectId, conversationId = id, returnConversationId = connection.selectedConversationId)
    onSelectProjectConversation(id, projectId)
  }

  val automationLocale = LocalConfiguration.current.locales[0].toLanguageTag()
  fun arrangeAutomation(projectId: String?, assistantSchedule: Boolean, prompt: String) {
    if (openingAutomation || gatewayId == null || topRoute is MobileRoute.AutomationSetupChat) return
    openingAutomation = true
    val sourceTab = activeTab
    val sourceConversation = conversationId
    voiceScope.launch {
      try {
        val id = onRequestAutomationConfiguration(projectId, automationLocale.takeIf { assistantSchedule })
        if (latestGateway != gatewayId || latestConversation != sourceConversation ||
          projectId != null && latestProject != projectId) return@launch
        onShowAutomationConfiguration(id, prompt)
        navState.push(
          MobileRoute.AutomationSetupChat(
            returnConversationId = sourceConversation,
            projectId = projectId,
            prompt = prompt,
            assistantSchedule = assistantSchedule,
            conversationId = id,
          ),
          tab = sourceTab,
        )
      } catch (error: kotlinx.coroutines.CancellationException) {
        throw error
      } catch (error: Exception) {
        if (latestGateway == gatewayId && latestConversation == sourceConversation)
          xopcShowToast(voiceContext, if (assistantSchedule && (error as? ai.xopc.mobile.gateway.GatewayHttpException)?.status == 400)
            R.string.automation_setup_assistant_update_gateway else R.string.automation_create_error)
      } finally { openingAutomation = false }
    }
  }

  var linkedMcp by remember(gatewayId, conversationId) { mutableStateOf<ConversationTarget?>(null) }
  var previousGatewayId by remember { mutableStateOf(gatewayId) }
  LaunchedEffect(gatewayId, connection.gatewayChange) {
    if (connection.gatewayChange == GatewayChange.Switch && previousGatewayId != gatewayId) {
      val cid = connection.selectedConversationId
      if (cid != null && cid != assistantConversationId && connection.localChatDraft) {
        navState.resetForGatewaySwitch(
          initialConversationId = cid,
          initialAgentId = connection.selectedAgentId.ifBlank { connection.defaultAgentId },
        )
      } else {
        navState.resetForGatewaySwitch()
      }
      sidebar.open = false
    } else if (topRoute is MobileRoute.Settings && topRoute.section == "add" &&
      connection.gatewayChange == GatewayChange.Pair) {
      navState.pop()
    } else if (previousGatewayId != null && previousGatewayId != gatewayId &&
      !(topRoute is MobileRoute.Settings && (topRoute.section == "gateways" || topRoute.section == "add"))) {
      val cid = connection.selectedConversationId
      if (cid != null && cid != assistantConversationId && connection.localChatDraft) {
        navState.resetForGatewaySwitch(
          initialConversationId = cid,
          initialAgentId = connection.selectedAgentId.ifBlank { connection.defaultAgentId },
        )
      } else {
        navState.resetForGatewaySwitch()
      }
      sidebar.open = false
    } else if (previousGatewayId == null && gatewayId != null && preboundStartupDraftRoute != null) {
      navState.openOrdinaryChat(
        conversationId = preboundStartupDraftRoute.conversationId,
        agentId = preboundStartupDraftRoute.agentId,
      )
    }
    previousGatewayId = gatewayId
  }

  fun onRoutePopped(removed: MobileRoute) {
    tabStateHolder.removeState("${gatewayId}:${activeTab.key}:${removed.routeKey}")
    when (removed) {
      is MobileRoute.ShareCenter -> onCloseShares()
      is MobileRoute.AutomationSetupChat -> {
        if (removed.conversationId == connection.selectedConversationId) {
          removed.returnConversationId?.let(onRestoreConversation)
        }
        removed.projectId?.let(onOpenProgressProject)
      }
      is MobileRoute.ProjectChat -> {
        if (removed.conversationId == connection.selectedConversationId) {
          removed.returnConversationId?.let(onRestoreConversation)
        }
        onOpenProgressProject(removed.projectId)
      }
      is MobileRoute.NoteEditor -> {
        removed.projectId?.takeIf { it == connection.progress.projectId }?.let(onOpenProgressProject)
      }
      else -> Unit
    }
    if (navState.topRoute == null && navState.selectedTab == MobileTab.Ada && selectedTab != null) {
      onSelectTab(HomeTab.Assistant)
    }
  }

  fun popCurrentRoute() {
    val current = navState.topRoute
    if (current is MobileRoute.Settings && current.section == "gateways" && connection.gatewayBusy) return
    if (current is MobileRoute.Settings && current.section == "add" && (connection.pairing || pairingScanning)) return
    val removed = navState.pop() ?: return
    onRoutePopped(removed)
  }

  LaunchedEffect(activeTab, topRoute, gatewayId, isPaired) {
    if (!isPaired) return@LaunchedEffect
    if (activeTab == MobileTab.Ada && topRoute == null) onLoadAssistant()
    if ((activeTab == MobileTab.Notes && topRoute == null) || topRoute == MobileRoute.NotesBrowse) {
      onLoadNotes(connection.notes.search, connection.notes.status)
    }
    when (topRoute) {
      MobileRoute.TasksBrowse -> onRefreshProgressTasks()
      MobileRoute.ProjectsBrowse -> onLoadProgressProjects()
      is MobileRoute.Automations -> onLoadAutomations()
      is MobileRoute.Settings -> {
        if (topRoute.section == "gateways") onOpenGatewayProfiles()
        if (topRoute.section == "sharing") onLoadShares()
      }
      MobileRoute.ShareCenter -> onLoadShares()
      else -> Unit
    }
  }
  val latestClarificationRefresh by rememberUpdatedState(onRefreshClarification)
  val latestConnectionWaitRefresh by rememberUpdatedState(onRefreshConnectionWait)
  LaunchedEffect(isChatRoute, gatewayId, conversationId) {
    if (isChatRoute && isPaired && conversationId != null) {
      while (true) {
        latestConnectionWaitRefresh()
        latestClarificationRefresh()
        delay(5_000)
      }
    }
  }
  var assistantActionsOpen by remember(activeTab, topRoute?.routeKey, conversationId) { mutableStateOf(false) }
  var agentPickerOpen by remember(gatewayId, activeTab, topRoute?.routeKey, conversationId) { mutableStateOf(false) }
  var contextOpenModeRequest by remember(gatewayId, activeTab, topRoute?.routeKey, conversationId) { mutableStateOf<String?>(null) }
  var scheduleSheetRequest by remember(gatewayId, activeTab, topRoute?.routeKey, conversationId) {
    mutableStateOf<ChatScheduleSheetRequest?>(null)
  }
  var assistantComposerValue by remember(conversationId) {
    mutableStateOf(TextFieldValue(activeChatConnection.draftText, selection = TextRange(activeChatConnection.draftText.length)))
  }
  val assistantComposerFocus = remember(conversationId) { FocusRequester() }
  var assistantComposerFocused by remember(conversationId) { mutableStateOf(false) }
  var assistantFocusRevision by remember(conversationId) { mutableIntStateOf(0) }
  var assistantReferenceKind by remember(gatewayId, conversationId) {
    mutableStateOf<String?>(null)
  }
  var assistantReferenceQuery by remember(gatewayId, conversationId) {
    mutableStateOf("")
  }
  val keyboardController = LocalSoftwareKeyboardController.current
  val currentTabState by rememberUpdatedState(activeTab)
  val currentComposerConnection by rememberUpdatedState(activeChatConnection)
  var restoreInputKeyboard by remember(inputVoice) { mutableStateOf(false) }
  LaunchedEffect(inputVoiceMode) {
    if (!inputVoiceMode && restoreInputKeyboard) {
      restoreInputKeyboard = false
      runCatching { assistantComposerFocus.requestFocus() }
      keyboardController?.show()
    }
    if (inputVoiceMode) {
      assistantActionsOpen = false
      voiceFocusManager.clearFocus(force = true)
      keyboardController?.hide()
    }
  }
  fun toggleInputVoice() {
    if (inputVoiceBusy || inputVoiceHeld || inputVoice.phase != "idle") return
    inputVoiceNotice.clear()
    if (inputVoiceMode) {
      restoreInputKeyboard = true
      inputVoiceMode = false
    } else if (ContextCompat.checkSelfPermission(voiceContext, Manifest.permission.RECORD_AUDIO) ==
      PackageManager.PERMISSION_GRANTED) {
      assistantActionsOpen = false
      voiceFocusManager.clearFocus(force = true)
      keyboardController?.hide()
      inputVoiceMode = true
    } else { permissionTarget = inputVoice; inputVoicePermission.launch(Manifest.permission.RECORD_AUDIO) }
  }
  fun deliverInputVoice(destination: String) {
    if (inputVoiceBusy || inputVoice.phase != "ready") return
    val targetTab = activeTab
    inputVoiceRetryDestination = destination
    inputVoiceNotice.clear()
    inputVoiceBusy = true
    voiceScope.launch {
      try {
        val (bytes, seconds) = withContext(Dispatchers.IO) { inputVoice.consume() }
        if (destination == "text") {
          val lang = when { language.startsWith("zh") -> "zh"; language.startsWith("en") -> "en"; else -> "" }
          val transcript = onTranscribeAudio(bytes, lang)
          if (inputVoice.phase != "ready" || !currentComposerConnection.matchesComposer(gatewayId, conversationId) || currentTabState != targetTab) return@launch
          val next = if (assistantComposerValue.text.isBlank()) transcript
            else assistantComposerValue.text + "\n" + transcript
          assistantComposerValue = TextFieldValue(next, selection = TextRange(next.length))
          onDraftChange(next)
          restoreInputKeyboard = true
          inputVoiceMode = false
        } else {
          if (inputVoice.phase != "ready" || !currentComposerConnection.matchesComposer(gatewayId, conversationId) || currentTabState != targetTab) return@launch
          onSendVoiceRecording(bytes, seconds)
        }
        inputVoice.cancel()
        inputVoiceNotice.clear()
      } catch (failure: Exception) {
        if (failure is CancellationException) throw failure
        if (currentInputVoice === inputVoice && inputVoice.phase == "ready")
          inputVoiceNotice.show(failure.message ?: voiceRecordError)
      } finally { inputVoiceBusy = false }
    }
  }
  fun startInputVoice(): Boolean {
    if (inputVoiceBusy || inputVoice.phase != "idle" || activeChatConnection.sending) return false
    reader.stop()
    inputVoiceNotice.clear(); inputVoiceDestination = "send"; inputVoiceElapsed = 0
    inputVoice.start()
    inputVoiceHeld = inputVoice.phase == "recording"
    if (!inputVoiceHeld) {
      inputVoiceNotice.show(inputVoice.error)
      inputVoice.cancel()
    }
    return inputVoiceHeld
  }
  fun finishInputVoice(destination: String) {
    if (!inputVoiceHeld) return
    inputVoiceHeld = false
    inputVoiceDestination = "send"
    if (destination == "cancel" || inputVoice.elapsedMilliseconds < 380) {
      inputVoiceNotice.clear(); inputVoice.cancel()
      return
    }
    inputVoice.stopRecording()
    if (inputVoice.phase != "ready") {
      inputVoiceNotice.show(inputVoice.error.ifBlank { voiceRecordError })
      inputVoice.cancel()
      return
    }
    deliverInputVoice(destination)
  }
  LaunchedEffect(inputVoiceElapsed, inputVoiceHeld) {
    if (inputVoiceHeld && inputVoiceElapsed >= 120) finishInputVoice(inputVoiceDestination)
  }
  val focusManager = LocalFocusManager.current
  val openMusicPlayer: () -> Unit = {
    focusManager.clearFocus(force = true)
    keyboardController?.hide()
    musicPlayerOpen = true
  }
  var messageSearchOpen by remember(gatewayId, conversationId, activeTab, topRoute?.routeKey) { mutableStateOf(false) }
  val imeVisible = WindowInsets.isImeVisible
  var voiceExpanded by remember(voiceCall) { mutableStateOf(true) }
  val fullScreenOverlayActive = musicPlayerOpen || (voiceCall.phase != "idle" && voiceExpanded)
  val dockSearch = rememberTabDockSearch(gatewayScope, activeTab, topRoute, fullScreenOverlayActive)
  val showDockSearch = dockSearch.isVisible(isPaired && navState.isAtRoot, imeVisible, fullScreenOverlayActive)
  val showBottomTabBar = isPaired && !dockSearch.anyOpen && navState.showBottomTabBar(
    imeVisible = imeVisible,
    fullScreenOverlayActive = fullScreenOverlayActive,
  )
  val allowSidebarEdgeSwipe = isPaired &&
    navState.allowSidebarEdgeSwipe(fullScreenOverlayActive = fullScreenOverlayActive) &&
    !assistantActionsOpen && !messageSearchOpen && !inputVoiceHeld && !dockSearch.anyOpen
  val showOverview = topRoute is MobileRoute.AssistantOverview
  val showMusicMini = activeMusic != null &&
    (!isChatRoute || inlineMusicKey != activeMusic.key || activeMusic.conversationId != conversationId)
  val rootChatComposer = navState.isAtRoot &&
    (activeTab == MobileTab.Conversations || activeTab == MobileTab.Ada)
  val showBottomChrome = isPaired && isChatRoute && chatRouteReady && !showOverview &&
    (conversationId != null || !activeChatConnection.restoringHomeChat)
  LaunchedEffect(showBottomChrome) {
    if (!showBottomChrome) {
      inputVoiceNotice.clear(); inputVoice.cancel(); inputVoiceHeld = false; inputVoiceMode = false
      assistantActionsOpen = false
      focusManager.clearFocus(force = true)
      keyboardController?.hide()
    }
  }
  LaunchedEffect(conversationId, activeChatConnection.draftText) {
    if (assistantComposerValue.text != activeChatConnection.draftText) assistantComposerValue =
      TextFieldValue(activeChatConnection.draftText, selection = TextRange(activeChatConnection.draftText.length))
  }
  LaunchedEffect(conversationId, assistantFocusRevision, showBottomChrome) {
    if (assistantFocusRevision > 0 && isChatRoute && showBottomChrome) {
      assistantFocusRevision = 0
      runCatching { assistantComposerFocus.requestFocus() }
      keyboardController?.show()
    }
  }
  LaunchedEffect(assistantReferenceKind, assistantReferenceQuery, gatewayId, conversationId) {
    val kind = assistantReferenceKind ?: return@LaunchedEffect
    if (kind == "file") return@LaunchedEffect
    if (assistantReferenceQuery.isNotEmpty()) delay(250)
    onLoadReferences(kind, assistantReferenceQuery)
  }
  val layoutDirection = LocalLayoutDirection.current
  val refreshAssistantUnread by rememberUpdatedState(onRefreshAssistantUnread)
  val updateUnreadViewingContext by rememberUpdatedState(onUpdateUnreadViewingContext)
  val canMarkAssistantRead = navState.shouldMarkAssistantRead(
    appInForeground = true,
    fullScreenOverlayActive = fullScreenOverlayActive || messageSearchOpen,
  )
  val assistantTranscript = activeChatConnection.historyTranscriptId?.takeIf {
    canMarkAssistantRead && !activeChatConnection.historyLoading && !activeChatConnection.chatError &&
      conversationId == assistantConversationId
  }
  val assistantLastSeq = if (assistantTranscript != null) activeChatConnection.historyLastSeq else null
  val canMarkOrdinaryRead = isChatRoute && conversationId != null && conversationId != assistantConversationId &&
    !sidebar.open && !fullScreenOverlayActive && !messageSearchOpen
  val ordinaryTranscript = activeChatConnection.historyTranscriptId?.takeIf {
    canMarkOrdinaryRead && !activeChatConnection.historyLoading && !activeChatConnection.chatError
  }
  val ordinaryLastSeq = if (ordinaryTranscript != null) activeChatConnection.historyLastSeq else null
  LaunchedEffect(assistantTranscript, ordinaryTranscript, conversationId, sidebar.open) {
    updateUnreadViewingContext(
      conversationId.takeIf { assistantTranscript != null },
      assistantTranscript,
      conversationId.takeIf { ordinaryTranscript != null },
      ordinaryTranscript,
    )
  }
  LaunchedEffect(connection.profile?.deviceId, gatewayId, sidebar.open, assistantTranscript, assistantLastSeq,
    ordinaryTranscript, ordinaryLastSeq, connection.realtimeStatus) {
    if (gatewayId == null) return@LaunchedEffect
    lifecycleOwner.lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
      refreshAssistantUnread(gatewayId, conversationId.takeIf { assistantTranscript != null }, assistantTranscript)
      if (connection.realtimeStatus != "connected") {
        while (true) {
          delay(30_000)
          refreshAssistantUnread(gatewayId, conversationId.takeIf { assistantTranscript != null }, assistantTranscript)
        }
      }
    }
  }
  if (mobilePush != null) {
    MainMobilePushHandler(
      mobilePush = mobilePush,
      connection = connection,
      gatewayId = gatewayId,
      assistantConversationId = assistantConversationId,
      navState = navState,
      onActivateGateway = onActivateGateway,
      onCloseSidebar = { setSidebarOpen(false) },
      onOpenProgressTask = onOpenProgressTask,
      onOpenAssistant = onOpenAssistant,
      onSelectConversation = onSelectConversation,
      onOpenAutomationRun = onOpenAutomationRun,
      onOpenNote = onOpenNote,
    )
  }
  val closeKeyboard: () -> Unit = {
    focusManager.clearFocus(force = true)
    keyboardController?.hide()
  }
  val openSidebar: () -> Unit = {
    dockSearch.close()
    assistantActionsOpen = false
    closeKeyboard()
    setSidebarOpen(true)
  }
  val openScheduleSheet: (ChatScheduleSheetRequest) -> Unit = { req ->
    assistantActionsOpen = false
    closeKeyboard()
    scheduleSheetRequest = req
    onRefreshChatSchedule(req.conversationId)
    onReloadAgents()
    onReloadModels()
  }
  val adaRunning = (connection.selectedConversationId == assistantConversationId &&
    (connection.activeRunId != null || connection.sending)) ||
    (connection.assistantChatSnapshot?.activeRunId != null)

  // Single unified BackHandler following strict 4-level priority:
  // 1. IME (handled by Android) / composer action panel / L2 overlays
  // 2. Sidebar drawer
  // 3. Active tab stack non-empty -> pop()
  // 4. Any tab root -> disabled (system exits/backgrounds app)
  val starterOverlayOpen = isChatRoute && starterDeckState.mode != ChatStarterDeckMode.COLLAPSED
  val hasTransientUi = assistantActionsOpen || messageSearchOpen || musicPlayerOpen ||
    linkedMcp != null || dockSearch.open || starterOverlayOpen
  val canHandleBack = navState.canHandleBack(
    isPaired = isPaired,
    hasTransientUi = hasTransientUi,
    sidebarOpenOverride = sidebar.open,
  )
  BackHandler(enabled = canHandleBack) {
    if (hasTransientUi) {
      when {
        linkedMcp != null -> linkedMcp = null
        musicPlayerOpen -> musicPlayerOpen = false
        dockSearch.open -> dockSearch.close()
        messageSearchOpen -> messageSearchOpen = false
        assistantActionsOpen -> assistantActionsOpen = false
        starterOverlayOpen -> {
          if (starterDeckState.mode == ChatStarterDeckMode.FOCUSED) {
            val prefill = starterDeckState.focusedCard?.prefillPrompt
            if (prefill != null && assistantComposerValue.text == prefill) {
              assistantComposerValue = TextFieldValue("")
              onDraftChange("")
            }
            closeKeyboard()
            chatStarters?.returnToExpanded()
          } else {
            chatStarters?.collapse()
          }
        }
      }
      return@BackHandler
    }
    if (sidebar.open) {
      setSidebarOpen(false)
      return@BackHandler
    }
    if (topRoute is MobileRoute.Settings) {
      if (topRoute.section == "gateways" && connection.gatewayBusy) return@BackHandler
      if (topRoute.section == "add" && (connection.pairing || pairingScanning)) return@BackHandler
    }
    when (val action = navState.handleBack(hasTransientUi = false)) {
      BackAction.ClosedSidebar -> setSidebarOpen(false)
      is BackAction.PoppedRoute -> onRoutePopped(action.route)
      BackAction.DismissTransientUi, BackAction.SystemBack -> Unit
    }
  }

  val unreadSwipeController = rememberUnreadSwipeClearController()
  LaunchedEffect(showBottomTabBar, sidebar.open) {
    if (!showBottomTabBar || sidebar.open) {
      unreadSwipeController.cancelAndReset()
    }
  }
  LaunchedEffect(showBottomChrome) {
    if (!showBottomChrome) {
      unreadSwipeController.cancelAndReset()
    }
  }
  LaunchedEffect(gatewayId) {
    unreadSwipeController.cancelAndReset()
  }
  DisposableEffect(lifecycleOwner, unreadSwipeController) {
    val observer = LifecycleEventObserver { _, event ->
      if (event == Lifecycle.Event.ON_PAUSE || event == Lifecycle.Event.ON_STOP) {
        unreadSwipeController.cancelAndReset()
      }
    }
    lifecycleOwner.lifecycle.addObserver(observer)
    onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
  }
  val clearUnreadFromTab: (MobileTab) -> Unit = { tab ->
    val res = voiceContext.resources
    val failMsg = res.getString(R.string.unread_swipe_clear_failed)
    when (tab) {
      MobileTab.Conversations -> {
        val count = connection.conversationUnreadTotal.coerceAtLeast(1)
        val successMsg = res.getQuantityString(R.plurals.unread_swipe_cleared_conversations, count, count)
        onClearConversationsUnread { ok ->
          xopcShowToast(voiceContext, if (ok) successMsg else failMsg)
        }
      }
      MobileTab.Ada -> {
        val assistantLabel = connection.me.agent?.displayName?.takeIf { it.isNotBlank() } ?: "Ada"
        val successMsg = res.getString(R.string.unread_swipe_cleared_assistant, assistantLabel)
        onClearAssistantUnread { ok ->
          xopcShowToast(voiceContext, if (ok) successMsg else failMsg)
        }
      }
      else -> Unit
    }
  }

  val floatingTabBarSlot: @Composable () -> Unit = {
    FloatingTabBar(
      selectedTab = activeTab,
      onSelectTab = { tab ->
        closeKeyboard()
        navState.selectTab(tab)
      },
      assistantAvatar = connection.me.agentAvatar,
      assistantAppearance = connection.me.agent?.appearance ?: "loopi",
      assistantUnread = connection.me.unreadCount,
      assistantActive = adaRunning || connection.adaActiveRun,
      conversationsUnread = connection.conversationUnreadTotal,
      conversationsActive = connection.conversationsActiveRunCount > 0,
      tabs = resolvedSpaceLayout.visibleBottomTabs,
      spaces = spaces,
      swipeClearController = unreadSwipeController,
      onClearUnread = clearUnreadFromTab,
    )
  }

  Box(modifier = Modifier.fillMaxSize()) {
  MainScaffoldLayout(
    modifier = modifier,
    sidebar = sidebar,
    layoutDirection = layoutDirection,
    sidebarGestureEnabled = allowSidebarEdgeSwipe,
    onCloseKeyboard = closeKeyboard,
    onOpenSidebar = openSidebar,
    bottomBar = {
      if (showBottomChrome) Column(
        modifier = Modifier
          .fillMaxWidth()
          .dockBackdrop(MaterialTheme.colorScheme.background)
          .padding(top = ROOT_DOCK_TOP_PADDING),
      ) {
          if (conversationId != null) ChatConnectionNotice(
            activeChatConnection.realtimeStatus, activeChatConnection.realtimeNoticeStage,
            activeChatConnection.chatSyncError, onRetryChatNetwork)
          if (showMusicMini) MusicMiniPlayer(activeMusic, openMusicPlayer,
            Modifier.padding(horizontal = 12.dp).padding(bottom = 4.dp))
          if (conversationId != null) ConversationMcpAction(conversationId,
            activeChatConnection.sending || activeChatConnection.activeRunId != null, onCapabilityPanel)
          val activeClarification = activeChatConnection.clarification
          val activeSecretRequest = activeChatConnection.activeSecretRequest
          if (activeClarification != null) {
            ClarificationCard(
              activeClarification,
              activeChatConnection.clarificationBusy,
              activeChatConnection.clarificationError,
              onRespondToClarification,
              Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
            )
          } else if (activeSecretRequest != null) {
            SecretRequestCard(
              request = activeSecretRequest,
              submitting = activeChatConnection.secretRequestBusy,
              error = activeChatConnection.secretRequestError,
              onRespond = onRespondToSecretRequest,
              onClearError = onClearSecretRequestError,
              modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp),
            )
          } else {
            val dockLocaleIsZh = LocalConfiguration.current.locales[0]?.language == "zh"
            val isTaskChatBottom = topRoute is MobileRoute.TaskChat
            val isAutomationBottom = topRoute is MobileRoute.AutomationSetupChat || activeChatConnection.automationConfigurationChat
            val isAssistantBottom = activeChatConnection.me.agent?.let {
              it.state == "ready" && it.conversationId == activeChatConnection.selectedConversationId
            } == true
            val bottomContextStrip = if (!isAssistantBottom && !isTaskChatBottom && !isAutomationBottom) {
              chatContextStrip(activeChatConnection.context, activeChatConnection.projectWelcome?.projectName, isZh = dockLocaleIsZh)
            } else null
            val bottomSelectedSummary = activeChatConnection.conversationSummary(activeChatConnection.selectedConversationId)
            val showsDraftCollar = !rootChatComposer && !isAssistantBottom && !isTaskChatBottom && !isAutomationBottom &&
              bottomContextStrip == null &&
              (bottomSelectedSummary?.isLocalDraft == true) &&
              activeChatConnection.messages.isEmpty()
            val bottomDesktopTarget = activeChatConnection.desktopChatTarget
            val desktopTargetNeedsAttention = bottomDesktopTarget?.state in setOf("offline", "authorization_required", "reselect")
            val activeTaskRecord = if (isTaskChatBottom) {
              activeChatConnection.progress.detailTask?.takeIf { it.id == activeChatConnection.taskConversationTaskId }
            } else null
            val activeTaskPhaseLower = activeTaskRecord?.phase?.trim()?.lowercase().orEmpty()
            val taskChatNeedsAttention = activeTaskPhaseLower in setOf("review", "failed", "blocked", "needsuser", "needs_user", "waiting_for_user")
            val canUseSideChat = sideChats != null && !isAssistantBottom && !isAutomationBottom &&
              bottomSelectedSummary?.isLocalDraft != true &&
              activeChatConnection.selectedConversationId != null
            val sessionSideChats = if (canUseSideChat) {
              sideChatState.itemsForParent(activeChatConnection.selectedConversationId)
            } else emptyList()
            val sideChatAttention = canUseSideChat && sideChatState.hasAttentionForParent(activeChatConnection.selectedConversationId)
            val starterContextBinding = starterDeckState.focusedContextBinding.takeIf {
              starterDeckState.mode == ChatStarterDeckMode.FOCUSED &&
                activeChatConnection.messages.isEmpty() &&
                activeChatConnection.activeRunId == null
            }
            val hasCollarContent = isTaskChatBottom || bottomContextStrip != null || sessionSideChats.isNotEmpty() || bottomDesktopTarget != null || showsDraftCollar || starterContextBinding != null
            val hasAttentionContext = bottomContextStrip?.needsAttention == true || sideChatAttention || desktopTargetNeedsAttention || taskChatNeedsAttention || starterContextBinding != null
            val showCollar = hasCollarContent && (!imeVisible || hasAttentionContext)
            val canUseChatSchedule = !isTaskChatBottom && !isAutomationBottom &&
              bottomSelectedSummary?.isLocalDraft != true &&
              activeChatConnection.selectedConversationId != null
            if (canUseChatSchedule) {
              val scheduleConversationId = activeChatConnection.selectedConversationId
              ChatScheduleDock(
                conversationId = scheduleConversationId,
                state = activeChatConnection.chatScheduleState,
                busy = activeChatConnection.chatScheduleBusy,
                onOpenSheet = openScheduleSheet,
                onActivateDraft = { cid, sid -> onActivateChatScheduleDraft(cid, sid) },
                onCancelDraft = { cid, sid -> onCancelChatScheduleDraft(cid, sid) },
              )
            }
            ChatComposerContextDock(
              showsCollar = showCollar,
              chips = {
                if (isTaskChatBottom) {
                  TaskDetailsTip(
                    onOpen = { closeKeyboard(); taskDetailsOpen = true },
                    phase = activeTaskRecord?.phase ?: activeChatConnection.context?.task?.phase,
                  )
                  val taskProjectName = activeChatConnection.context?.project?.title?.takeIf(String::isNotBlank)
                    ?: activeChatConnection.progress.projects.firstOrNull { it.id == activeTaskRecord?.projectId }?.name?.takeIf(String::isNotBlank)
                  if (!taskProjectName.isNullOrBlank()) {
                    Surface(
                      shape = CircleShape,
                      color = MaterialTheme.colorScheme.surface,
                      modifier = Modifier.heightIn(min = 32.dp),
                    ) {
                      Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                      ) {
                        Icon(
                          painter = painterResource(R.drawable.action_folder),
                          contentDescription = null,
                          tint = MaterialTheme.colorScheme.onSurfaceVariant,
                          modifier = Modifier.size(13.dp),
                        )
                        Text(
                          text = taskProjectName,
                          style = MaterialTheme.typography.labelMedium,
                          fontWeight = FontWeight.Medium,
                          color = MaterialTheme.colorScheme.onSurface,
                          maxLines = 1,
                          overflow = TextOverflow.Ellipsis,
                        )
                      }
                    }
                  }
                } else {
                  if (bottomContextStrip != null) {
                    ChatContextStripBar(model = bottomContextStrip, onClick = {
                      closeKeyboard()
                      contextOpenModeRequest = "context"
                    })
                  } else if (showsDraftCollar) {
                    val draftAgentId = activeChatConnection.selectedAgentId.ifBlank {
                      bottomSelectedSummary.agentId.orEmpty().ifBlank { activeChatConnection.defaultAgentId }
                    }
                    val draftAgent = activeChatConnection.agents.firstOrNull { it.id == draftAgentId }
                    val draftAgentName = draftAgent?.let { agentDisplayName(it) }
                      ?: draftAgentId.ifBlank { if (dockLocaleIsZh) "主助理" else "Main" }
                    DraftQuickSetupChips(
                      agentAvatar = activeChatConnection.agentAvatars[draftAgentId],
                      agentAvatarRef = draftAgent?.avatar.orEmpty(),
                      agentId = draftAgentId,
                      agentName = draftAgentName,
                      modelLabel = null,
                      projectTitle = activeChatConnection.projectWelcome?.projectName,
                      isZh = dockLocaleIsZh,
                      onSelectAgent = { closeKeyboard(); agentPickerOpen = true },
                      onSelectModel = {},
                      onSelectProject = { closeKeyboard(); contextOpenModeRequest = "project" },
                    )
                  }
                }
                if (canUseSideChat) {
                  SideChatCollarChipsRow(
                    sideChats = sideChats,
                    sideChatState = sideChatState,
                    parentConversationId = activeChatConnection.selectedConversationId,
                    isZh = dockLocaleIsZh,
                    onBeforeOpen = { closeKeyboard() },
                    onOpenConversation = { cid -> openConversationRoute(cid) },
                  )
                }
                starterContextBinding?.let { binding ->
                  StarterContextCollarChip(
                    binding = binding,
                    onRemove = { chatStarters?.clearFocusedContextBinding() },
                  )
                }
                bottomDesktopTarget?.let { target ->
                  DesktopTargetCollarChip(
                    target = target,
                    enabled = !activeChatConnection.sending && activeChatConnection.activeRunId == null,
                    onReselect = onReselectConnectedComputer,
                  )
                }
              },
              composer = {
                MainBottomSurface("assistant-bottom-surface", assistantActionsOpen) {
                  AssistantComposer(activeChatConnection, assistantComposerValue, { value ->
                    inputVoiceNotice.clear()
                    onDismissComposerErrors(gatewayId, conversationId)
                    assistantComposerValue = value
                    onDraftChange(value.text)
                  }, assistantComposerFocus, assistantActionsOpen, { assistantActionsOpen = it },
                    onRemoveDraftRef, onRemoveDraftAttachment, onPreviewDraftImage, onPreviewDraftFile,
                    {
                      conversationId?.let { cid ->
                        chatStarters?.onSentFromFocusedCard(gatewayId)
                        onSendMessage(cid)
                      }
                    }, onStopRun,
                    inputVoiceMode, inputVoiceHeld, inputVoiceBusy, inputVoice.phase, inputVoiceError,
                    inputVoiceDestination, inputVoiceElapsed,
                    ::toggleInputVoice, onVoiceStart = ::startInputVoice, onVoiceMove = { dx, dy ->
                      inputVoiceDestination = voiceRecordingDestination(dx, dy, inputVoiceDestination)
                    }, onVoiceFinish = ::finishInputVoice, onVoiceCancel = {
                      inputVoice.cancel(); inputVoiceNotice.clear(); inputVoiceHeld = false
                    }, onVoiceRetry = { deliverInputVoice(inputVoiceRetryDestination) },
                    onDismissVoiceError = inputVoiceNotice::clear,
                    onDismissError = { onDismissComposerErrors(gatewayId, conversationId) },
                    onObserveSuggestion = onObserveSuggestion,
                    onLoadComposerPalette = onLoadComposerPalette, rootChat = rootChatComposer,
                    onFocusChange = { assistantComposerFocused = it })
                  val panelMotionAllowed = rememberMotionAllowed()
                  AnimatedVisibility(visible = assistantActionsOpen,
                    enter = xopcExpandPanelEnter(panelMotionAllowed, Alignment.Bottom),
                    exit = xopcExpandPanelExit(panelMotionAllowed, Alignment.Bottom), label = "assistant-actions") {
                    val showingAssistantVoiceHeader = activeChatConnection.me.agent?.let {
                      it.state == "ready" && it.conversationId == activeChatConnection.selectedConversationId
                    } == true
                    AssistantActionPanel(
                      canSwitchAgent = topRoute !is MobileRoute.AutomationSetupChat &&
                        topRoute !is MobileRoute.TaskChat && !isAdaRoot,
                      onOpenAgentPicker = {
                        assistantActionsOpen = false
                        agentPickerOpen = true
                      },
                      showsSchedule = canUseChatSchedule,
                      onOpenSchedule = {
                        assistantActionsOpen = false
                        activeChatConnection.selectedConversationId?.let { cid ->
                          openScheduleSheet(ChatScheduleSheetRequest(conversationId = cid))
                        }
                      },
                      showsSideChat = canUseSideChat,
                      onOpenSideChat = {
                        assistantActionsOpen = false
                        closeKeyboard()
                        activeChatConnection.selectedConversationId?.let { cid ->
                          sideChats?.createAndOpen(cid)
                        }
                      },
                      showsVoiceCall = !showingAssistantVoiceHeader &&
                        topRoute !is MobileRoute.AutomationSetupChat && topRoute !is MobileRoute.TaskChat,
                      canStartVoiceCall = voiceCall.phase == "idle" && pendingVoiceMode == null &&
                        !activeChatConnection.creatingConversation &&
                        activeChatConnection.selectedConversationId != null && !activeChatConnection.sending,
                      onStartVoiceCall = {
                        assistantActionsOpen = false
                        closeKeyboard()
                        requestVoice("auto")
                      },
                      canRecord = !inputVoiceBusy && !inputVoiceMode && inputVoice.phase == "idle" && !activeChatConnection.sending,
                      canReference = !activeChatConnection.sending,
                      canPick = !activeChatConnection.sending && !activeChatConnection.attachmentLoading &&
                        conversationId != null && conversationId == connection.selectedConversationId &&
                        activeChatConnection.draftAttachments.size < ChatAttachmentStore.MAX_ATTACHMENTS,
                      onPick = { kind ->
                        assistantActionsOpen = false
                        conversationId?.let { target ->
                          onPickDraftAttachment(kind, target,
                            ChatAttachmentStore.MAX_ATTACHMENTS - activeChatConnection.draftAttachments.size)
                        }
                      }, onVoiceAction = {
                        assistantActionsOpen = false
                        toggleInputVoice()
                      }, onOpenReference = { kind ->
                        assistantActionsOpen = false
                        assistantReferenceQuery = ""
                        assistantReferenceKind = kind
                      })
                  }
                }
              },
            )
          }
          if (showBottomTabBar) {
            Spacer(
              Modifier
                .fillMaxWidth()
                .height(if (rootChatComposer) ROOT_DOCK_TAB_SPACING else FLOATING_TAB_BAR_COMPOSER_GAP),
            )
            floatingTabBarSlot()
          } else {
            Spacer(Modifier.fillMaxWidth().navigationBarsPadding()
              .height(if (rootChatComposer && imeVisible) ROOT_DOCK_KEYBOARD_SPACING else 0.dp).testTag("bottom-content-mask"))
          }
      } else if (showBottomTabBar || showDockSearch) {
        MainTabBottomDock(
          showDockSearch = showDockSearch,
          showBottomTabBar = showBottomTabBar,
          activeMusic = activeMusic.takeIf { showMusicMini && !showOverview },
          onOpenMusicPlayer = openMusicPlayer,
          dockSearch = dockSearch,
          floatingTabBarSlot = floatingTabBarSlot,
        )
      } else if (showMusicMini && !showOverview) {
        MusicMiniPlayer(activeMusic, openMusicPlayer, Modifier.navigationBarsPadding()
          .padding(horizontal = 12.dp, vertical = 7.dp))
      }
    },
    page = { insets, sidebarGesture ->
    val readingPosition = rememberChatReadingPosition(connection.profile?.gatewayId,
      connection.profile?.deviceId, conversationId)
    val rootInsets = if (showBottomChrome) PaddingValues(
      start = insets.calculateLeftPadding(layoutDirection),
      top = if (isChatRoute) 0.dp else insets.calculateTopPadding(),
      end = insets.calculateRightPadding(layoutDirection)) else insets
    val tabRootInsets = if (showBottomTabBar || showDockSearch) PaddingValues(
      start = insets.calculateLeftPadding(layoutDirection),
      top = insets.calculateTopPadding(),
      end = insets.calculateRightPadding(layoutDirection),
    ) else rootInsets
    val tabBottomChromeInset = if (showBottomTabBar || showDockSearch) insets.calculateBottomPadding() else 0.dp
    val allowUnpairedRoute = topRoute is MobileRoute.Settings || topRoute is MobileRoute.AboutYou ||
      topRoute is MobileRoute.UserGoals || topRoute is MobileRoute.ShareCenter
    if (!isPaired && !allowUnpairedRoute) {
      if (connection.restoring && connection.confirmationCode == null) {
        Box(
          modifier = Modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background)
            .testTag("startup-splash"),
          contentAlignment = Alignment.Center,
        ) {
          Image(
            painter = painterResource(R.drawable.brand_mark),
            contentDescription = null,
            modifier = Modifier.size(72.dp),
          )
        }
      } else {
        PairingScreen(stringResource(R.string.pairing_title), connection, onPair, onCancelPairing,
          onScanPairing, pairingScanning, pairingScanError, insets,
          onSettings = { navState.push(MobileRoute.Settings()) })
      }
    } else {
      val isConversationsRootChat = activeTab == MobileTab.Conversations &&
        (rawTopRoute == null || (navState.isAtRoot && topRoute is MobileRoute.SessionChat))
      val renderKey = when {
        isConversationsRootChat -> "${gatewayId}:root:conversations"
        topRoute == null -> "${gatewayId}:root:${activeTab.key}"
        else -> "${gatewayId}:${activeTab.key}:${topRoute.routeKey}"
      }
      val pageMotionAllowed = rememberMotionAllowed()
      AnimatedContent(
        targetState = MainRenderTarget(renderKey, activeTab, topRoute),
        transitionSpec = { xopcScreenTransition(pageMotionAllowed) },
        contentKey = { it.stateKey },
        label = "main-destination",
      ) { target ->
        tabStateHolder.SaveableStateProvider(target.stateKey) {
          val route = target.route
          @Composable
          fun renderChatSurface(
            chatConn: ConnectionUiState,
            isAdaRootSurface: Boolean,
            sessionChatRoute: MobileRoute.SessionChat? = null,
            isOrdinaryRootSurface: Boolean = false,
            taskChatRoute: MobileRoute.TaskChat? = null,
            projectChatRoute: MobileRoute.ProjectChat? = null,
            automationSetupRoute: MobileRoute.AutomationSetupChat? = null,
          ) {
            AssistantScreen(
              connection = chatConn,
                readingPosition = readingPosition,
                insets = rootInsets,
                bottomChromeInsets = insets,
                onRetryConversation = onRetryConversation,
                onCreateConversation = {
                  openNewOrdinaryDraft(inheritCurrent = !isAdaRootSurface && taskChatRoute == null && automationSetupRoute == null)
                },
                onLoadOlderHistory = onLoadOlderHistory,
                onLoadReferences = onLoadReferences,
                onAddDraftRef = onAddDraftRef,
                onSessionFileContent = onNoteFileContent,
                onRetryPendingInput = onRetryPendingInput,
                onRetryQueuedInput = onRetryQueuedInput,
                onStopRun = onStopRun,
                onReloadModels = onReloadModels,
                onSelectModel = onSelectModel,
                onSelectThinking = onSelectThinking,
                onSelectServiceTier = onSelectServiceTier,
                approvalPolicyActions = approvalPolicyActions,
                onReloadAgents = onReloadAgents,
                onSwitchAgent = onSwitchAgent,
                onSwitchAgentInProject = onSwitchAgentInProject,
                onHandoffAgent = onHandoffAgent,
                onClearHandoffError = onClearHandoffError,
                onReloadContext = onReloadContext,
                onLoadContextPanel = onLoadContextPanel,
                onSetContextDirectory = onSetContextDirectory,
                onAddContextFile = onAddContextFile,
                onCreateContextConversation = onCreateContextConversation,
                onRefreshClarification = onRefreshClarification,
                onRespondToClarification = onRespondToClarification,
                onRefreshConnectionWait = onRefreshConnectionWait,
                onConnectionWaitAction = onConnectionWaitAction,
                onCopyMessageText = onCopyMessageText,
                onSaveMessageAsNote = onSaveMessageAsNote,
                onAskInSideChat = sideChatAskSelection(
                  sideChats,
                  activeChatConnection.selectedConversationId,
                  activeChatConnection.conversationSummary(activeChatConnection.selectedConversationId)?.isLocalDraft == true,
                  closeKeyboard,
                ),
                onReuseMessage = onReuseMessage,
                onRegenerateMessage = onRegenerateMessage,
                onLoadMessageMedia = onLoadMessageMedia,
                messageMediaStreaming = messageMediaStreaming,
                reader = reader,
                onOpenMessageTarget = { msgTarget ->
                  when (msgTarget.kind) {
                    "note" -> { onOpenNote(msgTarget.id); navState.push(MobileRoute.NoteDetail(msgTarget.id)) }
                    "tasks" -> navState.push(MobileRoute.TasksBrowse)
                    "task" -> openTaskConversation(msgTarget.id)
                    "task-detail" -> { onOpenProgressTask(msgTarget.id); navState.openTaskDetail(msgTarget.id) }
                    "project" -> { onOpenProgressProject(msgTarget.id); navState.push(MobileRoute.ProjectDetail(msgTarget.id)) }
                    "automation" -> { onOpenAutomation(msgTarget.id); navState.push(MobileRoute.AutomationDetail(msgTarget.id)) }
                    "automation-run" -> { onOpenAutomationRun(msgTarget.id); navState.push(MobileRoute.AutomationRun(msgTarget.id)) }
                    "mcp-setup" -> linkedMcp = msgTarget
                    "session" -> if (msgTarget.id != chatConn.selectedConversationId) {
                      val summary = connection.conversationSummary(msgTarget.id)
                      navState.push(MobileRoute.SessionChat(conversationId = msgTarget.id,
                        agentId = summary?.agentId ?: connection.defaultAgentId, title = summary?.title))
                    }
                    "user_assertion" -> {
                      navState.push(MobileRoute.AboutYou())
                    }
                    "settings" -> navState.push(MobileRoute.Settings(section = msgTarget.id.ifEmpty { null }))
                  }
                },
                onComposerValueChange = { value ->
                  assistantComposerValue = value
                  onDraftChange(value.text)
                },
                canShowNextTurnSuggestion = assistantComposerValue.text.isEmpty() &&
                  assistantComposerValue.composition == null &&
                  !inputVoiceMode && !assistantActionsOpen,
                onSendSuggestion = onSendSuggestion,
                onFocusDraft = { assistantFocusRevision++ },
                composerHasText = assistantComposerValue.text.isNotBlank(),
                composerFocused = assistantComposerFocused,
                onClearUnchangedStarterDraft = { prefill ->
                  if (assistantComposerValue.text == prefill) {
                    assistantComposerValue = TextFieldValue("")
                    onDraftChange("")
                  }
                },
                referenceKind = assistantReferenceKind,
                onReferenceKindChange = { assistantReferenceKind = it },
                referenceQuery = assistantReferenceQuery,
                onReferenceQueryChange = { assistantReferenceQuery = it },
                agentPickerOpen = agentPickerOpen,
                onAgentPickerOpenChange = { agentPickerOpen = it },
                contextOpenModeRequest = contextOpenModeRequest,
                onContextOpenModeConsumed = { contextOpenModeRequest = null },
                onOpenScheduleSheet = openScheduleSheet,
                onActivateChatScheduleDraft = { cid, sid -> onActivateChatScheduleDraft(cid, sid) },
                onCancelChatScheduleDraft = { cid, sid -> onCancelChatScheduleDraft(cid, sid) },
                onActionsOpenChange = { assistantActionsOpen = it },
                onShareConversation = onBeginConversationShare,
                messageSearchOpen = messageSearchOpen,
                onMessageSearchOpenChange = { messageSearchOpen = it },
                onOpenSidebar = openSidebar,
                onRetryHomeChat = onOpenAssistant,
                onCloseAutomationConfiguration = {
                  closeKeyboard()
                  popCurrentRoute()
                },
                onCloseProjectChat = if (projectChatRoute != null) {
                  { closeKeyboard(); popCurrentRoute() }
                } else null,
                onOpenAssistantOverview = {
                  closeKeyboard()
                  val allowsShare = chatConn.messages.any { it.role == "user" || it.role == "assistant" }
                  navState.push(MobileRoute.AssistantOverview(allowsConversationSharing = allowsShare))
                },
                assistantOverviewAccess = assistantOverviewAccess,
                onOpenAssistantTask = { taskId ->
                  closeKeyboard()
                  openTaskConversation(taskId)
                },
                sidebarGesture = if (isAdaRootSurface || isOrdinaryRootSurface) sidebarGesture else Modifier,
                canStartVoiceCall = voiceCall.phase == "idle" && pendingVoiceMode == null &&
                  !chatConn.creatingConversation && chatConn.selectedConversationId != null && !chatConn.sending,
                voiceBusy = voiceCall.phase != "idle" || inputVoice.phase != "idle",
                onReselectConnectedComputer = onReselectConnectedComputer,
                onStartVoiceCall = {
                  assistantActionsOpen = false
                  requestVoice("auto")
                },
                generatedMediaAccess = generatedMediaAccess,
                activeMusic = activeMusic,
                onInlineMusic = { inlineMusicKey = it },
                onExpandMusic = openMusicPlayer,
                isAdaRoot = isAdaRootSurface,
                scrollToTopRevision = if (isAdaRootSurface) navState.scrollToTopRevision(MobileTab.Ada) else 0,
                onBackFromChat = if (sessionChatRoute != null && !isOrdinaryRootSurface) {
                  { closeKeyboard(); popCurrentRoute() }
                } else null,
                sessionTitleOverride = sessionChatRoute?.title,
                isTaskChatRoute = taskChatRoute != null,
                isAutomationSetupRoute = automationSetupRoute != null,
                taskChrome = { search, options, readAloudAction ->
                  val tid = taskChatRoute?.taskId ?: chatConn.taskConversationTaskId
                  if (tid != null) {
                    val title = chatConn.context?.task?.title ?: chatConn.taskWelcome?.taskTitle ?: taskChatRoute?.title.orEmpty()
                    val returnTabHint = when (target.tab) {
                      MobileTab.Ada -> HomeTab.Assistant
                      MobileTab.Conversations -> HomeTab.Conversations
                      MobileTab.Notes -> HomeTab.Notes
                      MobileTab.More -> HomeTab.Tasks
                      MobileTab.Library, is MobileTab.PinnedSpace -> HomeTab.Library
                    }
                    TaskChatChrome(
                      taskId = tid,
                      title = title,
                      state = chatConn.progress,
                      onClose = { closeKeyboard(); popCurrentRoute() },
                      onReload = { onOpenProgressTask(tid) },
                      onCommand = onProgressTaskCommand,
                      onStart = onStartProgressTask,
                      onSave = onSaveProgressTask,
                      onLoadProjects = onLoadProgressProjects,
                      onSearch = search,
                      onOptions = options,
                      detailsOpen = taskDetailsOpen,
                      onDismissDetails = { taskDetailsOpen = false },
                      returnTab = returnTabHint,
                      externalActions = { gatewayId?.let { id ->
                        assistantOverviewAccess?.taskExternalActions?.let { TaskExternalActions(it, id, tid) }
                      } },
                      readAloudAction = readAloudAction,
                    )
                  }
                },
              )
          }

          if (route == null || route == MobileRoute.NotesBrowse) {
            when (if (route == MobileRoute.NotesBrowse) MobileTab.Notes else target.tab) {
              MobileTab.Ada -> renderChatSurface(
                chatConn = connection.forAdaRoot(),
                isAdaRootSurface = true,
              )
              MobileTab.Conversations -> Column(Modifier.fillMaxSize().then(sidebarGesture).padding(tabRootInsets)) {
                XopcPageHeader(backTag = "chat-header-sidebar", onBack = openSidebar,
                  title = stringResource(R.string.tab_conversations), leadingContent = {
                    IconButton(onClick = openSidebar, modifier = Modifier.testTag("chat-header-sidebar")) {
                      Icon(painterResource(R.drawable.action_menu), stringResource(R.string.chat_open_drawer))
                    }
                  })
                if (openingOrdinaryDraft || connection.creatingConversation) {
                  BrandLoadingPanel()
                } else if (ordinaryDraftFailed) {
                  Button(onClick = { openNewOrdinaryDraft() }, modifier = Modifier.padding(horizontal = 16.dp)) {
                    Text(stringResource(R.string.assistant_action_new_chat))
                  }
                }
              }
              MobileTab.Notes -> NotesScreen(
                state = connection.notes.takeIf { it.gatewayId == gatewayId }
                  ?: NotesUiState(gatewayId = gatewayId),
                insets = tabRootInsets,
                onSearch = onLoadNotes,
                onLoadMore = onLoadMoreNotes,
                onOpen = onOpenNote,
                onNew = onNewNote,
                onDraftChange = onNoteDraftChange,
                onSaveDraft = onSaveNoteDraft,
                onCreatedHandled = onCreatedNoteHandled,
                onOpenDraft = onOpenNoteDraft,
                onEditNote = onEditNote,
                onResolveConflict = onResolveNoteConflict,
                onMetadataChange = onNoteMetadataChange,
                onLoadHistory = onLoadNoteHistory,
                onLoadSnapshot = onLoadNoteSnapshot,
                onRestoreSnapshot = onRestoreNoteSnapshot,
                onRestorationHandled = onNoteRestorationHandled,
                onDeleteNote = onDeleteNote,
                onDeletionHandled = onNoteDeletionHandled,
                onShareNote = onShareNote,
                onDismissShare = onDismissNoteShare,
                onAiPreview = onNoteAiPreview,
                onApplyAi = onApplyNoteAi,
                onContinueChat = onContinueNoteChat,
                onOpenChat = ::openConversationRoute,
                onAttachFile = onAttachNoteFile,
                onAttachVoice = onAttachNoteVoice,
                onLoadAttachment = onLoadNoteAttachment,
                onToggleTask = onToggleNoteTask,
                onInsertBlockChange = onNoteInsertBlockChange,
                onNoteFileSpaces = onNoteFileSpaces,
                onNoteFiles = onNoteFiles,
                onNoteFileContent = onNoteFileContent,
                onUploadSpaceFile = onUploadSpaceFile,
                noteRecordings = noteRecordings,
                onExit = if (route == MobileRoute.NotesBrowse) ::popCurrentRoute else null,
                onOpenSidebar = if (route == MobileRoute.NotesBrowse) null else openSidebar,
                onSearchOpenChange = dockSearch::updateExternalOpen,
                bottomChromeInset = tabBottomChromeInset,
                scrollToTopRevision = navState.scrollToTopRevision(MobileTab.Notes),
                onNavigateRoute = { nextRoute -> navState.push(nextRoute) },
                sidebarGesture = sidebarGesture,
              )
              MobileTab.More -> MobileMoreScreen(
                tabRootInsets, tabBottomChromeInset, openSidebar,
                sidebarGesture = sidebarGesture,
                dockSearchQuery = dockSearch.query,
                onReorderingChange = dockSearch::updateMoreEditing,
                onEditTabs = { tabEditorRequest = BottomTabEditorRequest() },
                visibleTabs = resolvedSpaceLayout.visibleBottomTabs,
                onReplaceShortcut = ::replaceMoreShortcut,
                onOpen = { navState.push(it) },
              )
              MobileTab.Library -> MainLibraryTabHost(
                profile = connection.profile,
                spaceLibraryAccess = spaceLibraryAccess,
                insets = tabRootInsets,
                dockSearchQuery = dockSearch.query,
                bottomChromeInset = tabBottomChromeInset,
                scrollToTopRevision = navState.scrollToTopRevision(target.tab),
                sidebarGesture = sidebarGesture,
                onOpenSidebar = openSidebar,
                onUseLibraryFile = onUseLibraryFile,
                onOpenTaskConversation = ::openTaskConversation,
                onOpenAutomationRun = { runId ->
                  onOpenAutomationRun(runId)
                  navState.push(MobileRoute.AutomationRun(runId))
                },
                onOpenConversationRoute = ::openConversationRoute,
              )
              is MobileTab.PinnedSpace -> MainPinnedSpaceTabHost(
                spaceTab = target.tab as MobileTab.PinnedSpace,
                spaces = spaces,
                profile = connection.profile,
                spacesAccess = spacesAccess,
                dockSearchQuery = dockSearch.query,
                bottomChromeInset = tabBottomChromeInset,
                sidebarGesture = sidebarGesture,
                onOpenSidebar = openSidebar,
                onOpenHub = { navState.openSidebarTool(MobileRoute.SpacesHub) },
                onToggleBottomPin = ::toggleSpaceBottomPin,
                onEditBottomTabs = { tabEditorRequest = BottomTabEditorRequest(initialSelectedTab = target.tab) },
                onRefreshSpaces = refreshSpaces,
              )
            }
          } else {
            // L1 Pushed Routes (bottom tab bar automatically hidden, `< Back` shown)
            when (route) {
              MobileRoute.NotesBrowse -> Unit
              MobileRoute.MoreBrowse -> MobileMoreScreen(
                rootInsets, 0.dp, ::popCurrentRoute, asDestination = true,
                onEditTabs = { tabEditorRequest = BottomTabEditorRequest() },
                visibleTabs = resolvedSpaceLayout.visibleBottomTabs,
                onReplaceShortcut = ::replaceMoreShortcut,
                onOpen = { navState.push(it) },
              )
              is MobileRoute.SessionChat -> {
                if (route.effectiveConversationId == connection.selectedConversationId) {
                  renderChatSurface(chatConn = connection, isAdaRootSurface = false, sessionChatRoute = route,
                    isOrdinaryRootSurface = target.tab == MobileTab.Conversations && navState.isAtRoot)
                } else {
                  val atRoot = target.tab == MobileTab.Conversations && navState.isAtRoot
                  ChatRouteLoading("session-chat-back", rootInsets, if (atRoot) openSidebar else ::popCurrentRoute,
                    sidebarGesture = if (atRoot) sidebarGesture else Modifier)
                }
              }
              is MobileRoute.TaskChat -> {
                if (route.matchesConversation(connection.selectedConversationId, connection.taskConversationTaskId)) {
                  renderChatSurface(chatConn = connection, isAdaRootSurface = false, taskChatRoute = route)
                } else {
                  ChatRouteLoading("task-chat-close", rootInsets, ::popCurrentRoute,
                    failed = route == taskRoute && taskOpenFailed, onRetry = { taskOpenAttempt++ })
                }
              }
              is MobileRoute.ProjectChat -> renderChatSurface(
                chatConn = connection,
                isAdaRootSurface = false,
                projectChatRoute = route,
              )
              is MobileRoute.AutomationSetupChat -> renderChatSurface(
                chatConn = connection,
                isAdaRootSurface = false,
                automationSetupRoute = route,
              )
              is MobileRoute.AssistantOverview -> {
                val overviewAgent = connection.me.agent?.takeIf { it.state == "ready" }
                if (overviewAgent != null) {
                  Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
                    AssistantOverview(
                      access = assistantOverviewAccess,
                      gatewayId = gatewayId,
                      agent = overviewAgent,
                      avatar = connection.me.agentAvatar,
                      clarification = connection.clarification?.question,
                      onClose = ::popCurrentRoute,
                      onEdit = { editingOverviewProfile = true },
                      onTask = ::openTaskConversation,
                      onPrefillChat = { prompt ->
                        val cursor = ai.xopc.mobile.gateway.ProactivityRepository.prefillCursorOffset(prompt)
                        assistantComposerValue = TextFieldValue(prompt, selection = TextRange(cursor))
                        onDraftChange(prompt)
                        popCurrentRoute()
                        assistantFocusRevision++
                      },
                      onOpenSchedule = { id ->
                        onOpenAutomation(id)
                        navState.push(MobileRoute.AutomationDetail(id))
                      },
                      onDelivery = { delivery ->
                        val source = delivery.conversationId ?: overviewAgent.conversationId
                        val media = delivery.media
                        val deliveryTarget = delivery.target
                        when {
                          delivery.musicJob != null && gatewayId != null && generatedMediaAccess != null -> {
                            if (activeMusic == null || activeMusic.conversationId != source || activeMusic.id != delivery.musicJob)
                              playGeneratedMusic(voiceContext, generatedMediaAccess, MusicTrack(gatewayId, source, delivery.musicJob,
                                delivery.title, delivery.taskTitle ?: overviewAgent.displayName))
                            musicPlayerOpen = true
                          }
                          media != null -> overviewMedia = MessagePreviewRequest(source, media)
                          deliveryTarget?.kind == "note" -> {
                            onOpenNote(deliveryTarget.id)
                            navState.push(MobileRoute.NoteDetail(deliveryTarget.id))
                          }
                          deliveryTarget?.kind == "task" -> openTaskConversation(deliveryTarget.id)
                          deliveryTarget?.kind == "automation" -> {
                            onOpenAutomation(deliveryTarget.id)
                            navState.push(MobileRoute.AutomationDetail(deliveryTarget.id))
                          }
                          deliveryTarget?.kind == "project" -> {
                            onOpenProgressProject(deliveryTarget.id)
                            navState.push(MobileRoute.ProjectDetail(deliveryTarget.id))
                          }
                          else -> {
                            val cid = if (deliveryTarget?.kind == "session") deliveryTarget.id else source
                            openConversationRoute(cid)
                          }
                        }
                      },
                      modifier = Modifier.weight(1f),
                    )
                    if (activeMusic != null) MusicMiniPlayer(activeMusic, openMusicPlayer,
                      Modifier.padding(horizontal = 12.dp, vertical = 5.dp))
                    Spacer(Modifier.navigationBarsPadding())
                  }
                  if (editingOverviewProfile) AssistantProfileSheet(connection.me, { editingOverviewProfile = false },
                    onLoadAssistantVoiceChoices, onUpdateAssistantProfile,
                    onUploadAvatar = onUploadAssistantAvatar, onLoadModel = onLoadAssistantModel, onSaveModel = onSaveAssistantModel,
                    modelBusy = connection.sending || connection.activeRunId != null || connection.pendingInput != null,
                    onShare = { onBeginConversationShare(overviewAgent.conversationId) }.takeIf {
                      route.allowsConversationSharing
                    })
                  overviewMedia?.let { request ->
                    MobilePreviewSheet(onClose = { overviewMedia = null }, heightFraction = 0.95f) {
                      MessageMediaPreview(request, onLoadMessageMedia, messageMediaStreaming) { overviewMedia = null }
                    }
                  }
                }
              }
              is MobileRoute.ConversationSearch -> ConversationsScreen(
                connection = connection,
                insets = rootInsets,
                onSearchChange = onConversationSearchChange,
                onRefresh = onRefreshConversations,
                onLoadMore = onLoadMoreConversations,
                onCreateConversation = { openNewOrdinaryDraft() },
                onStartWithAgent = { agentId ->
                  navState.openOrdinaryChat(
                    conversationId = null,
                    draftId = "pending-draft",
                    agentId = agentId,
                  )
                  onCreateAgentConversation(agentId)
                },
                onReloadAgents = onReloadAgents,
                onSelectConversation = { id ->
                  val isAssistant = id == assistantConversationId
                  navState.openFromSearch(
                    conversationId = id,
                    isAssistant = isAssistant,
                    agentId = connection.conversationSummary(id)?.agentId ?: connection.defaultAgentId,
                    title = connection.conversationSummary(id)?.title,
                  )
                  if (isAssistant) onOpenAssistant() else onSelectConversation(id)
                },
                onSelectTaskChild = { taskId, cid ->
                  navState.openTaskChat(taskId = taskId, conversationId = cid)
                  onSelectTaskChildConversation(taskId, cid)
                },
                onBeginRename = onBeginRename,
                onTogglePin = onTogglePin,
                onToggleArchive = onToggleArchive,
                onMarkRead = onMarkConversationRead,
                onMarkAllRead = onMarkAllConversationsRead,
                onBatchConversations = onBatchConversations,
                onBeginShare = onBeginConversationShare,
                onScheduleDelete = onScheduleDelete,
                onUndoDelete = onUndoDelete,
                onExit = ::popCurrentRoute,
                startSearching = route.autoFocusSearch,
                onScope = onConversationScope,
                onLoadProjects = onLoadProgressProjects,
              )
              is MobileRoute.TaskDetail, is MobileRoute.TaskEditor, is MobileRoute.ProjectDetail,
              MobileRoute.TasksBrowse, MobileRoute.ProjectsBrowse, MobileRoute.Automations,
              is MobileRoute.AutomationDetail, is MobileRoute.AutomationRun -> {
                val initialPage = when (route) {
                  is MobileRoute.TaskDetail -> "detail"
                  is MobileRoute.TaskEditor -> "create"
                  is MobileRoute.ProjectDetail -> "project"
                  MobileRoute.TasksBrowse -> "tasks"
                  MobileRoute.ProjectsBrowse -> "projects"
                  MobileRoute.Automations -> "automations"
                  is MobileRoute.AutomationDetail -> "automation"
                  is MobileRoute.AutomationRun -> "automation-run"
                  else -> "tasks"
                }
                val initialItemId = when (route) {
                  is MobileRoute.TaskDetail -> route.taskId
                  is MobileRoute.TaskEditor -> route.projectId
                  is MobileRoute.ProjectDetail -> route.projectId
                  is MobileRoute.AutomationDetail -> route.automationId
                  is MobileRoute.AutomationRun -> route.runId
                  else -> null
                }
                ProgressScreen(
                  state = connection.progress.takeIf { it.gatewayId == gatewayId }
                    ?: ProgressUiState(gatewayId = gatewayId, loading = true),
                  insets = rootInsets,
                  onRefreshTasks = onRefreshProgressTasks,
                  onLoadMore = onLoadMoreProgressTasks,
                  onOpenTask = onOpenProgressTask,
                  onSearchChange = onProgressTaskSearchChange,
                  onSubmitSearch = onSubmitProgressTaskSearch,
                  onTaskCommand = onProgressTaskCommand,
                  onStartTask = onStartProgressTask,
                  onCreateTaskWithChat = onCreateTaskWithChat,
                  onLoadProjects = onLoadProgressProjects,
                  onOpenProject = onOpenProgressProject,
                  onCreateTask = onCreateProgressTask,
                  onOpenTaskChat = ::openTaskConversation,
                  onSaveTask = onSaveProgressTask,
                  onLoadAutomations = onLoadAutomations,
                  onOpenAutomation = onOpenAutomation,
                  onOpenAutomationRun = onOpenAutomationRun,
                  onAutomationAction = onAutomationAction,
                  onArrangeAutomation = { id, prompt -> arrangeAutomation(id, false, prompt) },
                  onWriteProject = onWriteProgressProject,
                  onCreateProjectNote = { projectId ->
                    onCreateProjectNote(projectId)
                    navState.push(MobileRoute.NoteEditor(projectId = projectId))
                  },
                  onUpdateAutomation = onUpdateAutomation,
                  onDeleteAutomation = onDeleteAutomation,
                  onAutomationRunAction = onAutomationRunAction,
                  onOpenChat = ::openConversationRoute,
                  onOpenProjectChat = { session ->
                    connection.progress.projectId?.let { openProjectChat(session.id, it) }
                  },
                  onOpenNote = { id -> onOpenNote(id); navState.push(MobileRoute.NoteDetail(id)) },
                  onCreateProjectChat = { projectId ->
                    if (!openingProjectChat && !connection.creatingConversation && connection.progress.project?.id == projectId) {
                      openingProjectChat = true
                      val sourceConversation = conversationId
                      voiceScope.launch {
                        fun sourceActive() = latestGateway == gatewayId &&
                          latestConversation == sourceConversation && latestProject == projectId
                        try {
                          val id = onCreateProjectConversation(projectId)
                          if (sourceActive()) openProjectChat(id, projectId)
                        } catch (error: kotlinx.coroutines.CancellationException) {
                          throw error
                        } catch (_: Exception) {
                          if (sourceActive()) xopcShowToast(voiceContext, R.string.project_save_error)
                        } finally { openingProjectChat = false }
                      }
                    }
                  },
                  chatBusy = connection.creatingConversation || openingProjectChat,
                  initialPage = initialPage,
                  initialItemId = initialItemId,
                  onExit = ::popCurrentRoute,
                  onCloseDelivery = ::popCurrentRoute,
                  externalActions = assistantOverviewAccess?.taskExternalActions,
                )
              }
              is MobileRoute.NoteDetail, is MobileRoute.NoteEditor,
              is MobileRoute.VoiceNoteCapture, MobileRoute.NoteFiles -> NotesScreen(
                state = connection.notes.takeIf { it.gatewayId == gatewayId }
                  ?: NotesUiState(gatewayId = gatewayId),
                insets = rootInsets,
                onSearch = onLoadNotes,
                onLoadMore = onLoadMoreNotes,
                onOpen = onOpenNote,
                onNew = onNewNote,
                onDraftChange = onNoteDraftChange,
                onSaveDraft = onSaveNoteDraft,
                onCreatedHandled = onCreatedNoteHandled,
                onOpenDraft = onOpenNoteDraft,
                onEditNote = onEditNote,
                onResolveConflict = onResolveNoteConflict,
                onMetadataChange = onNoteMetadataChange,
                onLoadHistory = onLoadNoteHistory,
                onLoadSnapshot = onLoadNoteSnapshot,
                onRestoreSnapshot = onRestoreNoteSnapshot,
                onRestorationHandled = onNoteRestorationHandled,
                onDeleteNote = onDeleteNote,
                onDeletionHandled = onNoteDeletionHandled,
                onShareNote = onShareNote,
                onDismissShare = onDismissNoteShare,
                onAiPreview = onNoteAiPreview,
                onApplyAi = onApplyNoteAi,
                onContinueChat = onContinueNoteChat,
                onOpenChat = ::openConversationRoute,
                onAttachFile = onAttachNoteFile,
                onAttachVoice = onAttachNoteVoice,
                onLoadAttachment = onLoadNoteAttachment,
                onToggleTask = onToggleNoteTask,
                onInsertBlockChange = onNoteInsertBlockChange,
                onNoteFileSpaces = onNoteFileSpaces,
                onNoteFiles = onNoteFiles,
                onNoteFileContent = onNoteFileContent,
                onUploadSpaceFile = onUploadSpaceFile,
                noteRecordings = noteRecordings,
                initialNoteId = when (route) {
                  is MobileRoute.NoteDetail -> route.noteId
                  is MobileRoute.NoteEditor -> route.noteId
                  is MobileRoute.VoiceNoteCapture -> route.noteId
                  else -> null
                },
                initialProjectDraft = route is MobileRoute.NoteEditor && route.projectId != null,
                initialEditorOpen = route is MobileRoute.NoteEditor,
                initialVoiceCapture = route is MobileRoute.VoiceNoteCapture,
                initialFileBrowser = route is MobileRoute.NoteFiles,
                onExit = ::popCurrentRoute,
              )
              is MobileRoute.SpaceDetail -> {
                val profile = connection.profile
                val detailSpace = spaces.firstOrNull {
                  it.extensionId == route.spaceId || it.id == route.spaceId
                }
                if (profile != null && spacesAccess != null && detailSpace != null) {
                  val isPinned = spacesLayout.mobilePins.any { it.extensionId == detailSpace.extensionId }
                  SpaceContainerScreen(
                    space = detailSpace,
                    profile = profile,
                    spacesAccess = spacesAccess,
                    isPinnedTabRoot = false,
                    bottomChromeInset = 0.dp,
                    onOpenSidebar = null,
                    onBack = ::popCurrentRoute,
                    onOpenHub = { navState.push(MobileRoute.SpacesHub) },
                    isPinnedToBottomBar = isPinned,
                    onToggleBottomPin = if (detailSpace.enabled && detailSpace.installationState == "installed") {
                      { toggleSpaceBottomPin(detailSpace) }
                    } else null,
                    onEditBottomTabs = {
                      tabEditorRequest = BottomTabEditorRequest(
                        initialSelectedTab = if (isPinned) MobileTab.PinnedSpace(detailSpace.extensionId) else null,
                      )
                    },
                    onRefreshSpaces = refreshSpaces,
                  )
                }
              }
              MobileRoute.SpacesHub -> {
                val profile = connection.profile
                if (profile != null && spacesAccess != null) {
                  SpacesHubScreen(
                    profile = profile,
                    spacesAccess = spacesAccess,
                    spaces = spaces,
                    layout = spacesLayout,
                    onBack = ::popCurrentRoute,
                    onRefresh = refreshSpaces,
                    onOpenSpace = { selected -> navState.openSpace(selected.extensionId) },
                    onCreateViaChat = { prompt -> onCapabilitySetupChat(prompt, false) },
                    onApplyLayout = applySpacesLayout,
                    onOpenTabEditor = { request -> tabEditorRequest = request },
                  )
                }
              }
              is MobileRoute.FileDetail, is MobileRoute.SessionFiles,
              MobileRoute.LibraryBrowse -> {
                val profile = connection.profile
                if (profile != null && spaceLibraryAccess != null) {
                  SpaceLibraryScreen(
                    insets = rootInsets,
                    profile = profile,
                    access = spaceLibraryAccess,
                    onExit = ::popCurrentRoute,
                    onSource = { source ->
                      when {
                        source.kind == "task" && source.taskId != null -> openTaskConversation(source.taskId)
                        source.kind == "automation" && source.automationRunId != null -> {
                          onOpenAutomationRun(source.automationRunId)
                          navState.push(MobileRoute.AutomationRun(source.automationRunId))
                        }
                        else -> openConversationRoute(source.conversationId)
                      }
                    },
                    onUse = onUseLibraryFile,
                  )
                }
              }
              is MobileRoute.Capabilities -> CapabilitiesScreen(
                insets = rootInsets,
                me = connection.me,
                agentAvatars = connection.agentAvatars,
                onLoad = onLoadCapabilities,
                onOpenAgent = { item ->
                  if (item.isAssistant) {
                    navState.openPushTarget(PushNavTarget.AdaHome)
                    onOpenAssistant()
                  } else {
                    navState.openOrdinaryChat(
                      conversationId = null,
                      draftId = "pending-draft",
                      agentId = item.id,
                    )
                    onCreateAgentConversation(item.id)
                  }
                },
                onExit = ::popCurrentRoute,
                onPanel = onCapabilityPanel,
                onSetupChat = onCapabilitySetupChat,
                onLoadDevices = onLoadCapabilityDevices,
                onSetDeviceCapability = onSetDeviceCapability,
                onUseComputer = onUseConnectedComputer,
                onShareDeviceFile = onShareDeviceConnectionFile,
                onPairDevice = onScanPairing,
                deviceScope = connection.profile?.let { it.gatewayId + ':' + it.deviceId },
                initialCategoryKey = route.section,
              )
              is MobileRoute.AboutYou, MobileRoute.UserGoals -> {
                AboutYouScreen(
                  gatewayId = connection.profile?.gatewayId,
                  repository = memoryRepository,
                  insets = insets,
                  onBack = ::popCurrentRoute,
                )
              }
              MobileRoute.ShareCenter -> {
                val profile = connection.profile
                ShareCenterScreen(
                  state = connection.shares.takeIf { it.gatewayId == profile?.gatewayId }
                    ?: ShareCenterUiState(gatewayId = profile?.gatewayId, loading = profile != null),
                  connected = profile != null,
                  insets = insets,
                  onBack = ::popCurrentRoute,
                  onRefresh = onLoadShares,
                  onRevoke = onRevokeShare,
                  onExtend = onExtendShare,
                )
              }
              is MobileRoute.Settings -> {
                val profile = connection.profile
                val meState = if (profile == null) MeUiState(gatewayId = "")
                  else connection.me.takeIf { it.gatewayId == profile.gatewayId }
                    ?: MeUiState(gatewayId = profile.gatewayId, loading = true)
                when (route.section) {
                  "models" -> if (profile != null && modelSettingsAccess != null) {
                    ModelSettingsScreen(profile, modelSettingsAccess, rootInsets, ::popCurrentRoute)
                  }
                  "browser-vault" -> if (profile != null && browserPreviewAccess != null) {
                    BrowserVaultSettingsScreen(profile, browserPreviewAccess, rootInsets, ::popCurrentRoute)
                  }
                  "gateways" -> GatewayProfilesScreen(
                    connection, insets,
                    onBack = ::popCurrentRoute,
                    onAdd = { navState.push(MobileRoute.Settings("add")) },
                    onProbe = onProbeGateway,
                    onActivate = onActivateGateway,
                    onSelectRoute = onSelectGatewayRoute,
                    onRename = onRenameGateway,
                    onRemove = onRemoveGateway,
                  )
                  "add" -> PairingScreen(
                    stringResource(R.string.gateways_add), connection, onPair, onCancelPairing, onScanPairing,
                    pairingScanning, pairingScanError, insets, onBack = ::popCurrentRoute,
                  )
                  "sharing" -> ShareCenterScreen(
                    state = connection.shares.takeIf { it.gatewayId == profile?.gatewayId }
                      ?: ShareCenterUiState(gatewayId = profile?.gatewayId, loading = profile != null),
                    connected = profile != null,
                    insets = insets,
                    onBack = { onCloseShares(); popCurrentRoute() },
                    onRefresh = onLoadShares,
                    onRevoke = onRevokeShare,
                    onExtend = onExtendShare,
                  )
                  else -> SettingsScreen(
                    profile = connection.profile,
                    appearanceMode = appearanceMode,
                    colorScheme = colorScheme,
                    language = language,
                    section = route.section ?: "root",
                    insets = insets,
                    onBack = ::popCurrentRoute,
                    onOpenGateways = { navState.push(MobileRoute.Settings("gateways")) },
                    onOpenModelSettings = modelSettingsAccess?.let { { navState.push(MobileRoute.Settings("models")) } },
                    onOpenBrowserVault = browserPreviewAccess?.let { { navState.push(MobileRoute.Settings("browser-vault")) } },
                    onOpenAppAbout = { navState.push(MobileRoute.Settings("about")) },
                    onOpenNotifications = if (profile != null && mobilePush != null) {
                      { navState.push(MobileRoute.Settings("notifications")) }
                    } else null,
                    notifications = {
                      if (profile != null && mobilePush != null) MobilePushSettings(profile, mobilePush)
                    },
                    onOpenAbout = { navState.push(MobileRoute.AboutYou(startSection = "overview")) },
                    assistantSettings = {
                      AssistantSettings(meState, {
                        navState.openPushTarget(PushNavTarget.AdaHome)
                      }, onLoadAssistantVoiceChoices,
                        onUpdateAssistantProfile, onUploadAssistantAvatar, onLoadAssistantModel, onSaveAssistantModel)
                    },
                    onOpenSharing = { navState.push(MobileRoute.ShareCenter) },
                    onOpenStorage = { navState.push(MobileRoute.Settings("storage")) },
                    cacheManager = cacheManager,
                    onOpenAppearance = { navState.push(MobileRoute.Settings("appearance")) },
                    onOpenLanguage = { navState.push(MobileRoute.Settings("language")) },
                    onAppearanceModeChange = onAppearanceModeChange,
                    onColorSchemeChange = onColorSchemeChange,
                    onLanguageChange = onLanguageChange,
                    appUpdateState = appUpdateState,
                    appUpdateActions = appUpdateActions,
                  )
                }
              }
            }
          }
        }
      }
    }
    },
    overlays = { sidebarWidth ->
      val onAboutScreen = (topRoute as? MobileRoute.Settings)?.section == "about"
      AppUpdateBanner(
        state = appUpdateState,
        actions = appUpdateActions,
        visible = !sidebar.open && !onAboutScreen,
        modifier = Modifier.align(Alignment.TopCenter),
      )
      linkedMcp?.let { target ->
        target.summary?.let { address ->
          val origin = connection.profile?.let { current ->
            current.routes.firstOrNull { it.id == current.activeRouteId }?.url
          }
          LinkedMcpSetupSheet(target.id, address, origin,
            request = { onCapabilityPanel("connections", "mcp:setup", it) },
            onClose = { linkedMcp = null }, onUseInChat = { prompt ->
              linkedMcp = null
              onCapabilitySetupChat(prompt, false)
            })
        }
      }
      val sidebarRecents = remember(connection.recentConversations, assistantConversationId) {
        connection.recentConversations.orEmpty().filter {
          it.id != assistantConversationId && it.status != "archived"
        }
      }
      ChatSidebar(
        state = sidebar,
        width = sidebarWidth,
        creatingConversation = connection.creatingConversation,
        recentConversations = sidebarRecents,
        unreadByConversation = connection.conversationUnreadById,
        hasUnreadSummary = connection.conversationUnreadSummaryLoaded,
        selectedConversationId = conversationId,
        nextOffset = connection.recentConversationsNextOffset,
        loading = connection.recentConversationsLoading,
        loadError = connection.recentConversationsError,
        onLoadMore = onLoadMoreRecentConversations,
        onRetry = if (connection.recentConversationsNextOffset == null) onRefreshRecentConversations
          else onLoadMoreRecentConversations,
        onRecent = { id ->
          setSidebarOpen(false)
          openConversationRoute(id)
        },
        onHistory = {
          setSidebarOpen(false)
          onConversationSearchChange("")
          navState.openSidebarTool(MobileRoute.ConversationSearch(autoFocusSearch = false))
        },
        onSettings = {
          setSidebarOpen(false)
          navState.openSidebarTool(MobileRoute.Settings())
        },
        onMore = {
          setSidebarOpen(false)
          navState.openSidebarTool(MobileRoute.MoreBrowse)
        },
        onClose = { setSidebarOpen(false) },
        onSearch = {
          setSidebarOpen(false)
          navState.openSidebarTool(MobileRoute.ConversationSearch(autoFocusSearch = true))
        },
        onNew = {
          setSidebarOpen(false)
          openNewOrdinaryDraft()
        },
        canDelete = { row ->
          val live = connection.conversationUnreadById[row.id]
          val active = live?.hasActiveRun ?: (!connection.conversationUnreadSummaryLoaded && row.hasActiveRun)
          !active && !connection.sending && !connection.batchConversationBusy && connection.pendingDeleteId == null &&
            (row.id != connection.selectedConversationId || (connection.activeRunId == null && connection.pendingInput == null))
        },
        onConversationAction = { action, row ->
          when (action) {
            SidebarConversationAction.MarkRead -> {
              val live = connection.conversationUnreadById[row.id]
              onMarkConversationRead(row.id, live?.transcriptId ?: row.transcriptId, live?.lastSeq ?: row.lastSeq)
            }
            SidebarConversationAction.Pin, SidebarConversationAction.Unpin -> onTogglePin(row.id)
            SidebarConversationAction.Rename -> onBeginRename(row.id)
            SidebarConversationAction.Share -> onBeginConversationShare(row.id)
            SidebarConversationAction.Archive, SidebarConversationAction.Unarchive -> onToggleArchive(row.id)
            SidebarConversationAction.Delete -> onBatchConversations(listOf(row.id), "delete")
          }
        },
        actionError = when {
          connection.pinActionError -> stringResource(R.string.conversations_pin_error)
          connection.archiveActionError -> stringResource(R.string.conversations_archive_error)
          connection.batchConversationFailedIds.isNotEmpty() -> stringResource(R.string.conversations_delete_one_error)
          else -> null
        },
        sidebarDisplay = connection.sidebarDisplay,
        hiddenConversationIds = connection.hiddenConversationIds + listOfNotNull(connection.pendingDeleteId),
        displayActions = sidebarDisplayActions.copy(
          onCreateProject = {
            setSidebarOpen(false)
            navState.openSidebarTool(MobileRoute.ProjectsBrowse)
          },
        ),
      )
    },
  )
  UnreadSwipeClearOverlay(
    controller = unreadSwipeController,
    conversationsUnread = connection.conversationUnreadTotal,
    assistantUnread = connection.me.unreadCount,
    assistantName = connection.me.agent?.displayName,
  )
  }
  tabEditorRequest?.let { editorReq ->
    BottomTabEditorSheet(
      spaces = spaces,
      layout = spacesLayout,
      assistantName = connection.me.agent?.displayName,
      assistantAvatar = connection.me.agentAvatar,
      assistantAppearance = connection.me.agent?.appearance ?: "loopi",
      request = editorReq,
      onDismiss = { tabEditorRequest = null },
      onApplyLayout = applySpacesLayout,
    )
  }
  pendingToolQrScan?.let { (_, callback) ->
    PairingQrScannerDialog(
      onDetected = { code ->
        pendingToolQrScan = null
        callback(Result.success(code))
      },
      onClose = {
        pendingToolQrScan = null
        callback(Result.failure(java.util.concurrent.CancellationException("Cancelled by user")))
      },
      onError = {
        pendingToolQrScan = null
        callback(Result.failure(IllegalStateException("Camera unavailable for QR scanning")))
      },
    )
  }
  if (connection.renameDraftId != null) {
    RenameConversationDialog(connection, onRenameDraftChange, onSaveRename, onCancelRename)
  }
  if (isPaired) ConversationShareSheet(connection, onBeginConversationShare,
    onConfirmConversationShare, onRevokeConversationShare, onDismissConversationShare)
  scheduleSheetRequest?.let { req ->
    ChatScheduleSheet(
      request = req,
      gatewayId = gatewayId,
      scheduleState = activeChatConnection.chatScheduleState,
      busy = activeChatConnection.chatScheduleBusy,
      agents = activeChatConnection.agents,
      models = activeChatConnection.models,
      onDismiss = { scheduleSheetRequest = null },
      onLoadComposerPalette = onLoadComposerPalette,
      skillsRevision = activeChatConnection.skillsSyncRevision,
      onCreate = onCreateChatSchedule,
      onUpdate = onUpdateChatSchedule,
      onDelete = onDeleteChatSchedule,
      onActivateDraft = onActivateChatScheduleDraft,
      onTriggerNow = onTriggerChatScheduleNow,
    )
  }
  SideChatOverlays(
    sideChats = sideChats,
    sideChatState = sideChatState,
    gatewayId = gatewayId,
    parentConversationId = activeChatConnection.selectedConversationId,
    onQuoteToMainChat = { quoted ->
      val next = ai.xopc.mobile.gateway.SideChatPresentation.formatQuoteForMainChat(quoted, assistantComposerValue.text)
      assistantComposerValue = TextFieldValue(next, selection = TextRange(next.length))
      onDraftChange(next)
    },
    onOpenConversation = { cid -> openConversationRoute(cid) },
  )
  if (musicPlayerOpen && activeMusic != null) MusicPlayerSheet(activeMusic, { musicPlayerOpen = false },
    onSource = {
      musicPlayerOpen = false
      openConversationRoute(activeMusic.conversationId)
    }, onDownload = { downloadMusic(activeMusic) })
  LaunchedEffect(activeMusic) { if (activeMusic == null) musicPlayerOpen = false }
  VoiceCallOverlay(
    voiceCall, voiceScope, voiceExpanded, { voiceExpanded = it },
    activeVoiceConversationId, voicePermissionDenied,
  )
}

@Composable
private fun RenameConversationDialog(
  connection: ConnectionUiState,
  onRenameDraftChange: (String) -> Unit,
  onSaveRename: () -> Unit,
  onCancelRename: () -> Unit,
) {
  AlertDialog(
    onDismissRequest = onCancelRename,
    title = { Text(stringResource(R.string.conversations_rename)) },
    text = {
      Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(
          value = connection.renameDraftText,
          onValueChange = onRenameDraftChange,
          modifier = Modifier.fillMaxWidth().testTag("conversations-rename-input"),
          singleLine = true,
          label = { Text(stringResource(R.string.conversations_name)) },
          enabled = !connection.renamingConversation,
        )
        if (connection.renameError) {
          Text(stringResource(R.string.conversations_rename_error), color = MaterialTheme.colorScheme.error)
        }
      }
    },
    confirmButton = {
      TextButton(
        onClick = onSaveRename,
        enabled = connection.renameDraftText.isNotBlank() && !connection.renamingConversation,
        modifier = Modifier.testTag("conversations-rename-save"),
      ) { Text(stringResource(R.string.conversations_save)) }
    },
    dismissButton = {
      TextButton(onClick = onCancelRename, enabled = !connection.renamingConversation) {
        Text(stringResource(R.string.conversations_cancel))
      }
    },
  )
}

@Composable
private fun DesktopTargetCollarChip(
  target: ai.xopc.mobile.gateway.DesktopChatTarget,
  enabled: Boolean,
  onReselect: () -> Unit,
) {
  val label = stringResource(R.string.device_execution_target, target.name)
  val status = when (target.state) {
    "offline" -> stringResource(R.string.device_execution_offline)
    "authorization_required" -> stringResource(R.string.device_execution_authorization)
    "reselect" -> stringResource(R.string.device_execution_reselect)
    else -> ""
  }
  val needsAttention = status.isNotBlank()
  val attentionColors = LocalAttentionColors.current
  val text = if (status.isBlank()) label else "$label · $status"
  if (target.reselectEndpointId != null) {
    Surface(
      onClick = onReselect,
      enabled = enabled,
      shape = CircleShape,
      color = if (needsAttention) attentionColors.fill else MaterialTheme.colorScheme.surface,
      modifier = Modifier.heightIn(min = 32.dp).testTag("chat-execution-device"),
    ) {
      Box(Modifier.padding(horizontal = 10.dp, vertical = 6.dp), contentAlignment = Alignment.Center) {
        Text(
          text,
          style = MaterialTheme.typography.labelMedium,
          fontWeight = FontWeight.Medium,
          color = if (needsAttention) attentionColors.foreground else LocalChatColors.current.action,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
  } else {
    Surface(
      shape = CircleShape,
      color = if (needsAttention) attentionColors.fill else MaterialTheme.colorScheme.surface,
      modifier = Modifier.heightIn(min = 32.dp).testTag("chat-execution-device"),
    ) {
      Box(Modifier.padding(horizontal = 10.dp, vertical = 6.dp), contentAlignment = Alignment.Center) {
        Text(
          text,
          style = MaterialTheme.typography.labelMedium,
          fontWeight = FontWeight.Medium,
          color = if (needsAttention) attentionColors.foreground else MaterialTheme.colorScheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
  }
}

@Composable
private fun VoiceCallOverlay(
  voiceCall: RealtimeVoiceController,
  voiceScope: kotlinx.coroutines.CoroutineScope,
  voiceExpanded: Boolean,
  onExpandedChange: (Boolean) -> Unit,
  activeVoiceConversationId: String?,
  voicePermissionDenied: Boolean,
) {
  var voiceMiniX by remember(voiceCall) { mutableStateOf(0f) }
  var voiceMiniY by remember(voiceCall) { mutableStateOf(0f) }
  val miniDensity = LocalDensity.current
  val miniConfiguration = LocalConfiguration.current
  val voiceMiniMaxX = with(miniDensity) { miniConfiguration.screenWidthDp.dp.toPx() * 0.05f }
  val voiceMiniMaxY = with(miniDensity) { miniConfiguration.screenHeightDp.dp.toPx() * 0.75f }
  LaunchedEffect(voiceCall.phase) { if (voiceCall.phase == "idle") onExpandedChange(true) }
  if (voiceCall.phase != "idle" && voiceExpanded) AlertDialog(
    onDismissRequest = { onExpandedChange(false) },
    modifier = Modifier.testTag("voice-call-dialog"),
    title = { Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween,
      verticalAlignment = Alignment.CenterVertically) {
      Text(stringResource(if (voiceCall.mode == "natural")
        R.string.assistant_action_voice_natural else R.string.assistant_action_voice_assistant))
      TextButton(onClick = { onExpandedChange(false) }, modifier = Modifier.testTag("voice-minimize")) {
        Text(stringResource(R.string.voice_minimize))
      }
    } },
    text = { Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
      Text(when (voiceCall.phase) {
        "connecting" -> stringResource(R.string.voice_connecting)
        "recovering" -> stringResource(R.string.voice_reconnecting)
        "connected" -> stringResource(if (voiceCall.requestedMute) R.string.voice_muted_status
          else if (voiceCall.speaking) R.string.voice_speaking
          else if (voiceCall.activity.isNotBlank() || voiceCall.taskId.isNotBlank()) R.string.voice_working
          else R.string.voice_listening)
        else -> stringResource(R.string.voice_paused)
      }, style = MaterialTheme.typography.titleMedium)
      if (voiceCall.phase == "paused") {
        Text(
          stringResource(R.string.voice_paused_hint),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
      if (voiceCall.userText.isNotBlank()) Text(voiceCall.userText,
        modifier = Modifier.testTag("voice-user-transcript"))
      if (voiceCall.assistantText.isNotBlank()) MarkdownContent(voiceCall.assistantText,
        modifier = Modifier.testTag("voice-assistant-transcript"))
      voiceCall.clarification?.let { pending ->
        ClarificationCard(pending, voiceCall.clarificationBusy, voiceCall.error.ifBlank { null },
          onCommand = { command -> voiceScope.launch { voiceCall.answerClarification(command) } }, modifier = Modifier.fillMaxWidth())
      }
      voiceCall.approval?.let { approval ->
        Text(stringResource(R.string.voice_approval_needed),
          style = MaterialTheme.typography.titleSmall)
        Text(approval.actionId)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          Button(onClick = { voiceScope.launch { voiceCall.answerApproval(true) } },
            enabled = !voiceCall.approvalBusy,
            modifier = Modifier.testTag("voice-approval-allow")) {
            Text(stringResource(R.string.voice_approval_allow))
          }
          OutlinedButton(onClick = { voiceScope.launch { voiceCall.answerApproval(false) } },
            enabled = !voiceCall.approvalBusy,
            modifier = Modifier.testTag("voice-approval-deny")) {
            Text(stringResource(R.string.voice_approval_deny))
          }
        }
      }
      if (voiceCall.error.isNotBlank()) Text(stringResource(when (voiceCall.error) {
        "NETWORK", "route_lost", "OMNI_CONNECTION_CLOSED", "OMNI_CONNECTION_FAILED" ->
          R.string.voice_error_network
        "CAPTURE_FAILED", "CAPTURE_INTERRUPTED" -> R.string.voice_error_microphone
        "PLAYBACK_FAILED", "PLAYBACK_STALLED", "AUDIO_QUEUE_FULL" -> R.string.voice_error_playback
        "NO_RESPONSE_AUDIO" -> R.string.voice_reply_text_only
        "RESPONSE_FAILED" -> R.string.voice_reply_interrupted
        "INPUT_BACKPRESSURE", "EMPTY_UTTERANCE" -> R.string.voice_repeat_input
        "INPUT_DROPPED" -> if (voiceCall.phase == "connected") R.string.voice_repeat_input else R.string.voice_error_input_dropped
        "ROUTE_CHANGE_FAILED" -> R.string.voice_error_route
        "TIME_LIMIT" -> R.string.voice_error_time_limit
        "background" -> R.string.voice_error_background
        else -> R.string.voice_error_generic
      }),
        color = MaterialTheme.colorScheme.error, modifier = Modifier.testTag("voice-call-error"))
      if (voiceCall.phase == "paused" && activeVoiceConversationId != null)
        Button(onClick = { voiceScope.launch {
          voiceCall.start(requireNotNull(activeVoiceConversationId), voiceCall.mode)
        } }, modifier = Modifier.testTag("voice-retry")) {
          Text(stringResource(R.string.voice_retry))
        }
      if (voicePermissionDenied) Text(stringResource(R.string.voice_permission_denied),
        color = MaterialTheme.colorScheme.error)
      Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        VoiceCallToggle(R.string.voice_mute, R.drawable.action_microphone, voiceCall.requestedMute, voiceCall.phase == "connected", "voice-mute") {
          voiceCall.changeMuted(!voiceCall.requestedMute)
        }
        VoiceCallToggle(R.string.voice_speaker, R.drawable.action_speaker, voiceCall.speaker, voiceCall.phase == "connected", "voice-speaker") {
          voiceCall.changeSpeaker(!voiceCall.speaker)
        }
        TextButton(onClick = voiceCall::stopReply,
          enabled = voiceCall.phase == "connected" &&
            (if (voiceCall.taskId.isNotBlank()) !voiceCall.taskCancelling else voiceCall.hasReply),
          modifier = Modifier.testTag("voice-stop-reply")) {
          Text(stringResource(if (voiceCall.taskId.isNotBlank()) R.string.voice_cancel_task
            else R.string.voice_stop_reply))
        }
      }
    } },
    confirmButton = { TextButton(onClick = { voiceScope.launch { voiceCall.stop() } },
      modifier = Modifier.testTag("voice-end")) { Text(stringResource(R.string.voice_end)) } })
  if (voiceCall.phase != "idle" && !voiceExpanded) Popup(
    alignment = Alignment.BottomCenter,
    offset = IntOffset(voiceMiniX.roundToInt(), voiceMiniY.roundToInt() - 110),
    properties = PopupProperties(focusable = false)) {
    Card(onClick = { onExpandedChange(true) },
      modifier = Modifier.fillMaxWidth(0.9f).navigationBarsPadding()
        .pointerInput(voiceCall) { detectDragGestures { change, drag ->
          change.consume()
          voiceMiniX = (voiceMiniX + drag.x).coerceIn(-voiceMiniMaxX, voiceMiniMaxX)
          voiceMiniY = (voiceMiniY + drag.y).coerceIn(-voiceMiniMaxY, 0f)
        } }.testTag("voice-call-mini")) {
      Row(modifier = Modifier.fillMaxWidth().padding(12.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Text("◉", color = MaterialTheme.colorScheme.primary)
        Column(modifier = Modifier.weight(1f)) {
          Text(stringResource(if (voiceCall.mode == "natural")
            R.string.assistant_action_voice_natural else R.string.assistant_action_voice_assistant),
            maxLines = 1)
          Text(stringResource(when (voiceCall.phase) {
            "connecting" -> R.string.voice_connecting
            "recovering" -> R.string.voice_reconnecting
            "paused" -> R.string.voice_paused
            else -> if (voiceCall.requestedMute) R.string.voice_muted_status
              else if (voiceCall.speaking) R.string.voice_speaking else R.string.voice_listening
          }), style = MaterialTheme.typography.bodySmall)
        }
        TextButton(onClick = { voiceScope.launch { voiceCall.stop() } },
          modifier = Modifier.testTag("voice-mini-end")) { Text(stringResource(R.string.voice_end)) }
      }
    }
  }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MainScaffoldLayout(
  modifier: Modifier,
  sidebar: ChatSidebarState,
  layoutDirection: LayoutDirection,
  sidebarGestureEnabled: Boolean,
  onCloseKeyboard: () -> Unit,
  onOpenSidebar: () -> Unit,
  bottomBar: @Composable () -> Unit,
  page: @Composable (PaddingValues, Modifier) -> Unit,
  overlays: @Composable androidx.compose.foundation.layout.BoxScope.(Dp) -> Unit,
) {
  // Pass independent slots so the layout lambda does not capture every screen callback.
  val swipeExclusions = remember { HorizontalSwipeExclusionRegistry() }
  CompositionLocalProvider(LocalHorizontalSwipeExclusions provides swipeExclusions) {
  BoxWithConstraints(modifier.fillMaxSize()) {
    val sidebarWidth = (maxWidth * 0.84f).coerceAtMost(350.dp)
    val density = LocalDensity.current
    val backEdge = with(density) { 24.dp.roundToPx() }
    val leftBackEdge = maxOf(WindowInsets.systemGestures.getLeft(density, layoutDirection), backEdge)
    val rightBackEdge = maxOf(WindowInsets.systemGestures.getRight(density, layoutDirection), backEdge)
    val sidebarWidthPx = with(density) { sidebarWidth.toPx() }
    val latestGestureEnabled by rememberUpdatedState(sidebarGestureEnabled)
    val latestCloseKeyboard by rememberUpdatedState(onCloseKeyboard)
    val latestOpenSidebar by rememberUpdatedState(onOpenSidebar)
    val imeVisible by rememberUpdatedState(WindowInsets.isImeVisible)
    val sidebarGesture = remember(leftBackEdge, rightBackEdge, sidebarWidthPx, sidebar, density) {
      Modifier.horizontalSwipe(
        leftGestureEdge = leftBackEdge,
        rightGestureEdge = rightBackEdge,
        allowLeft = false,
        respectExclusions = true,
        enabledProvider = { latestGestureEnabled && !sidebar.open && sidebarWidthPx > 0f },
        onPrepare = { sidebar.prepareDrag() },
        onCancelPrepare = { sidebar.cancelPrepare() },
        onDrag = { distance ->
          if (!sidebar.dragging && imeVisible) latestCloseKeyboard()
          sidebar.drag(distance, sidebarWidthPx)
        },
        onRelease = { distance, speed ->
          if (sidebar.release(distance, speed, sidebarWidthPx, density.density, opening = true)) {
            latestOpenSidebar()
          }
        },
        onCancel = { sidebar.finishDrag() },
      )
    }
    Scaffold(
      modifier = Modifier
        .imePadding()
        .graphicsLayer {
          // Pure draw-phase GPU parallax shift as the drawer slides in.
          val p = sidebar.progress
          translationX = if (p > 0f) p * sidebarWidthPx * SIDEBAR_CONTENT_PARALLAX_FRACTION else 0f
        }
        .then(if (sidebar.open) Modifier.semantics { hideFromAccessibility() } else Modifier),
      containerColor = MaterialTheme.colorScheme.background,
      bottomBar = bottomBar,
    ) { insets ->
      page(insets, sidebarGesture)
    }
    overlays(sidebarWidth)
  }
  }
}

private fun ConnectionUiState.matchesComposer(gatewayId: String?, conversationId: String?): Boolean =
  profile?.gatewayId == gatewayId && selectedConversationId == conversationId

@Composable
private fun MainMobilePushHandler(
  mobilePush: ai.xopc.mobile.gateway.MobilePushClient,
  connection: ConnectionUiState,
  gatewayId: String?,
  assistantConversationId: String?,
  navState: MobileTabNavState,
  onActivateGateway: (String) -> Unit,
  onCloseSidebar: () -> Unit,
  onOpenProgressTask: (String) -> Unit,
  onOpenAssistant: () -> Unit,
  onSelectConversation: (String) -> Unit,
  onOpenAutomationRun: (String) -> Unit,
  onOpenNote: (String) -> Unit,
) {
  val context = LocalContext.current
  val lifecycleOwner = LocalLifecycleOwner.current
  val refreshBrowserPreview = LocalBrowserPreviewRefresh.current
  val clickRevision by ai.xopc.mobile.gateway.MobilePushInbox.revision.collectAsStateWithLifecycle()
  val tokenRevision by ai.xopc.mobile.gateway.MobilePushInbox.tokenRevision.collectAsStateWithLifecycle()
  val lifecycle by lifecycleOwner.lifecycle.currentStateFlow.collectAsStateWithLifecycle()
  val profile = connection.profile
  val active = lifecycle.isAtLeast(Lifecycle.State.STARTED)
  LaunchedEffect(active, profile?.deviceId, gatewayId, tokenRevision) {
    if (active && profile != null) {
      try { mobilePush.restore(profile, tokenRevision) }
      catch (error: kotlinx.coroutines.CancellationException) { throw error }
      catch (_: Exception) { }
    }
  }
  LaunchedEffect(active, clickRevision, gatewayId, connection.gatewayProfiles) {
    if (!active || profile == null) return@LaunchedEffect
    val inbox = ai.xopc.mobile.gateway.MobilePushInbox
    val route = inbox.pending(context).firstOrNull() ?: return@LaunchedEffect
    val click = ai.xopc.mobile.gateway.MobilePushClick.decode(route)
    if (click == null || connection.gatewayProfiles.none { it.gatewayId == click.gatewayId } &&
      click.gatewayId != gatewayId) {
      inbox.forget(context, route)
      return@LaunchedEffect
    }
    if (click.gatewayId != gatewayId) {
      onActivateGateway(click.gatewayId)
      return@LaunchedEffect
    }
    while (true) {
      try {
        val target = mobilePush.acknowledge(click)
        onCloseSidebar()
        when (target?.optString("kind")) {
          "task" -> {
            val tid = target.getString("taskId")
            navState.openPushTarget(PushNavTarget.TaskDetail(tid))
            onOpenProgressTask(tid)
          }
          "task_chat" -> {
            val tid = target.getString("taskId")
            navState.openPushTarget(PushNavTarget.TaskChat(tid))
          }
          "chat", "browser_takeover" -> {
            val cid = target.getString("conversationId")
            if (target.isBrowserTakeoverTarget()) refreshBrowserPreview(cid)
            if (cid == assistantConversationId) {
              navState.openPushTarget(PushNavTarget.AdaHome)
              onOpenAssistant()
            } else {
              navState.openPushTarget(PushNavTarget.OrdinaryChat(cid))
              onSelectConversation(cid)
            }
          }
          "automation_run" -> {
            val rid = target.getString("runId")
            navState.openPushTarget(PushNavTarget.AutomationRun(rid))
            onOpenAutomationRun(rid)
          }
          "note" -> {
            val nid = target.getString("noteId")
            navState.openPushTarget(PushNavTarget.NoteDetail(nid))
            onOpenNote(nid)
          }
        }
        inbox.forget(context, route)
        return@LaunchedEffect
      } catch (error: kotlinx.coroutines.CancellationException) {
        throw error
      } catch (error: ai.xopc.mobile.gateway.GatewayHttpException) {
        if (error.status == 404) {
          inbox.forget(context, route)
          return@LaunchedEffect
        }
      } catch (_: Exception) { }
      delay(5_000)
    }
  }
}

@Composable
private fun MainTabBottomDock(
  showDockSearch: Boolean,
  showBottomTabBar: Boolean,
  activeMusic: MusicTrack?,
  onOpenMusicPlayer: () -> Unit,
  dockSearch: TabDockSearch,
  floatingTabBarSlot: @Composable () -> Unit,
) {
  Column(
    modifier = Modifier.fillMaxWidth()
      .then(if (showDockSearch) Modifier.dockBackdrop(MaterialTheme.colorScheme.background) else Modifier),
    horizontalAlignment = Alignment.CenterHorizontally,
  ) {
    if (activeMusic != null) {
      MusicMiniPlayer(
        activeMusic,
        onOpenMusicPlayer,
        Modifier.padding(horizontal = 12.dp).padding(top = 4.dp, bottom = 4.dp),
      )
    }
    if (showDockSearch) dockSearch.Content()
    if (showBottomTabBar) floatingTabBarSlot()
  }
}

@Composable
private fun MainLibraryTabHost(
  profile: ai.xopc.mobile.gateway.GatewayProfile?,
  spaceLibraryAccess: ai.xopc.mobile.gateway.SpaceLibraryAccess?,
  insets: PaddingValues,
  dockSearchQuery: String,
  bottomChromeInset: Dp,
  scrollToTopRevision: Int,
  sidebarGesture: Modifier,
  onOpenSidebar: () -> Unit,
  onUseLibraryFile: suspend (String, ai.xopc.mobile.gateway.LibraryVersion, ai.xopc.mobile.gateway.LibraryOrigin?) -> Unit,
  onOpenTaskConversation: (String) -> Unit,
  onOpenAutomationRun: (String) -> Unit,
  onOpenConversationRoute: (String) -> Unit,
) {
  if (profile == null || spaceLibraryAccess == null) return
  SpaceLibraryScreen(
    insets = insets,
    profile = profile,
    access = spaceLibraryAccess,
    onExit = {},
    onSource = { source ->
      when {
        source.kind == "task" && source.taskId != null -> onOpenTaskConversation(source.taskId)
        source.kind == "automation" && source.automationRunId != null -> onOpenAutomationRun(source.automationRunId)
        else -> onOpenConversationRoute(source.conversationId)
      }
    },
    onUse = onUseLibraryFile,
    onOpenSidebar = onOpenSidebar,
    dockSearchQuery = dockSearchQuery,
    bottomChromeInset = bottomChromeInset,
    scrollToTopRevision = scrollToTopRevision,
    sidebarGesture = sidebarGesture,
  )
}

@Composable
private fun MainPinnedSpaceTabHost(
  spaceTab: MobileTab.PinnedSpace,
  spaces: List<ai.xopc.mobile.gateway.SpaceSummary>,
  profile: ai.xopc.mobile.gateway.GatewayProfile?,
  spacesAccess: ai.xopc.mobile.gateway.SpacesAccess?,
  dockSearchQuery: String,
  bottomChromeInset: Dp,
  sidebarGesture: Modifier,
  onOpenSidebar: () -> Unit,
  onOpenHub: () -> Unit,
  onToggleBottomPin: (ai.xopc.mobile.gateway.SpaceSummary) -> Unit,
  onEditBottomTabs: () -> Unit,
  onRefreshSpaces: suspend () -> Unit,
) {
  val pinnedSpace = spaces.firstOrNull {
    it.extensionId == spaceTab.spaceId || it.id == spaceTab.spaceId
  }
  if (profile == null || spacesAccess == null || pinnedSpace == null) return
  SpaceContainerScreen(
    space = pinnedSpace,
    profile = profile,
    spacesAccess = spacesAccess,
    isPinnedTabRoot = true,
    findInPage = dockSearchQuery,
    bottomChromeInset = bottomChromeInset,
    onOpenSidebar = onOpenSidebar,
    onBack = null,
    onOpenHub = onOpenHub,
    isPinnedToBottomBar = true,
    onToggleBottomPin = { onToggleBottomPin(pinnedSpace) },
    onEditBottomTabs = onEditBottomTabs,
    onRefreshSpaces = onRefreshSpaces,
    modifier = sidebarGesture,
  )
}

@Composable
private fun MainBottomSurface(tag: String, expanded: Boolean,
  content: @Composable androidx.compose.foundation.layout.ColumnScope.() -> Unit) {
  Column(modifier = Modifier.fillMaxWidth().padding(horizontal = ROOT_DOCK_HORIZONTAL_PADDING).testTag(tag)
    .background(if (expanded) MaterialTheme.colorScheme.surface else Color.Transparent, themedCorners(XopcDesignTokens.RadiusComposer)),
    content = content)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DraftAttachmentStrip(items: List<ChatAttachment>, scopeKey: String?, tagPrefix: String,
  canRemove: Boolean, onRemove: (String) -> Unit,
  onPreviewImage: suspend (ChatAttachment) -> Bitmap?,
  onPreviewFile: suspend (ChatAttachment) -> ByteArray?) {
  var previewId by remember(scopeKey) { mutableStateOf<String?>(null) }
  val previewItem = items.firstOrNull { it.id == previewId && it.type == "image" }
  val previewFile = items.firstOrNull { it.id == previewId && it.type == "document" }
  val previewLabel = stringResource(R.string.assistant_attachment_preview)
  val removeLabel = stringResource(R.string.assistant_attachment_remove)
  if (items.isNotEmpty()) {
    val attachmentScroll = rememberScrollState()
    Row(modifier = Modifier.fillMaxWidth().claimSidebarRightSwipe(attachmentScroll.value > 0).horizontalScroll(attachmentScroll)
      .padding(bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp),
      verticalAlignment = Alignment.CenterVertically) {
      items.forEach { item ->
        if (item.type == "image") {
          val loaded by produceState<Pair<Boolean, Bitmap?>>(false to null,
            scopeKey, item.id, item.size) {
            value = true to runCatching { onPreviewImage(item) }.getOrNull()
          }
          Box(modifier = Modifier.size(96.dp).clip(themedCorners(12))
            .background(MaterialTheme.colorScheme.surfaceContainerHigh)
            .clickable { previewId = item.id }
            .semantics { contentDescription = "$previewLabel: ${item.name}" }
            .testTag("$tagPrefix-attachment-${item.id}")) {
            if (loaded.second != null) Image(loaded.second!!.asImageBitmap(),
              contentDescription = null, modifier = Modifier.fillMaxSize()
                .testTag("$tagPrefix-attachment-thumbnail-${item.id}"),
              contentScale = ContentScale.Crop)
            else Box(Modifier.fillMaxSize().padding(8.dp), contentAlignment = Alignment.Center) {
              if (!loaded.first) BrandLoadingIndicator(Modifier.size(24.dp))
              else Text(item.name, style = MaterialTheme.typography.labelSmall, maxLines = 3,
                overflow = TextOverflow.Ellipsis)
            }
            TextButton(onClick = { onRemove(item.id) }, enabled = canRemove,
              modifier = Modifier.align(Alignment.TopEnd).size(34.dp)
                .background(Color.Black.copy(alpha = 0.7f), CircleShape)
                .semantics { contentDescription = "$removeLabel: ${item.name}" }
                .testTag("$tagPrefix-attachment-remove-${item.id}"),
              contentPadding = PaddingValues(0.dp)) {
              Text("×", color = Color.White, style = MaterialTheme.typography.titleMedium)
            }
          }
        } else {
          Row(modifier = Modifier.clip(themedCorners(12))
            .background(MaterialTheme.colorScheme.surfaceContainerHigh)
            .clickable { previewId = item.id }.padding(start = 12.dp)
            .testTag("$tagPrefix-attachment-${item.id}"),
            verticalAlignment = Alignment.CenterVertically) {
            Text(item.name, modifier = Modifier.size(width = 130.dp, height = 48.dp)
              .padding(top = 14.dp), maxLines = 1, overflow = TextOverflow.Ellipsis)
            TextButton(onClick = { onRemove(item.id) }, enabled = canRemove,
              modifier = Modifier.testTag("$tagPrefix-attachment-remove-${item.id}")) {
              Text(stringResource(R.string.assistant_attachment_remove))
            }
          }
        }
      }
    }
  }
  if (previewItem != null) {
    MobilePreviewSheet(onClose = { previewId = null },
      modifier = Modifier.testTag("$tagPrefix-attachment-preview")) {
      val loaded by produceState<Pair<Boolean, Bitmap?>>(false to null,
        scopeKey, previewItem.id, previewItem.size) {
        value = true to runCatching { onPreviewImage(previewItem) }.getOrNull()
      }
      PreviewHeader(previewItem.name, onClose = { previewId = null })
      Box(modifier = Modifier.weight(1f).fillMaxWidth(), contentAlignment = Alignment.Center) {
        if (loaded.second != null) Image(loaded.second!!.asImageBitmap(),
          contentDescription = previewItem.name, modifier = Modifier.fillMaxSize()
            .testTag("$tagPrefix-attachment-preview-image"), contentScale = ContentScale.Fit)
        else if (!loaded.first) BrandLoadingIndicator(modifier = Modifier.fillMaxWidth())
        else Text(stringResource(R.string.assistant_attachment_preview_unavailable),
          modifier = Modifier.padding(horizontal = XopcDesignTokens.PagePaddingX),
          color = MaterialTheme.colorScheme.onSurfaceVariant)
      }
    }
  }
  if (previewFile != null) {
    MobilePreviewSheet(onClose = { previewId = null },
      modifier = Modifier.testTag("$tagPrefix-file-preview")) {
      val loaded by produceState<Pair<Boolean, ByteArray?>>(false to null, scopeKey, previewFile.id) {
        value = true to runCatching { onPreviewFile(previewFile) }.getOrNull()
      }
      PreviewHeader(previewFile.name, onClose = { previewId = null })
      Box(Modifier.weight(1f).fillMaxWidth(),
        contentAlignment = Alignment.Center) {
        if (!loaded.first) BrandLoadingIndicator()
        else if (loaded.second != null) FilePreviewContent(previewFile.name, previewFile.mimeType, loaded.second!!,
          modifier = Modifier.fillMaxSize())
        else Text(stringResource(R.string.message_preview_unavailable),
          modifier = Modifier.padding(horizontal = XopcDesignTokens.PagePaddingX))
      }
    }
  }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun AssistantComposer(connection: ConnectionUiState, composerValue: TextFieldValue,
  onComposerValueChange: (TextFieldValue) -> Unit, composerFocus: FocusRequester,
  actionsOpen: Boolean, onActionsOpenChange: (Boolean) -> Unit,
  onRemoveDraftRef: (String, String) -> Unit, onRemoveDraftAttachment: (String) -> Unit,
  onPreviewImage: suspend (String, ChatAttachment) -> Bitmap?,
  onPreviewFile: suspend (String, ChatAttachment) -> ByteArray?,
  onSendMessage: () -> Unit, onStopRun: () -> Unit,
  voiceMode: Boolean, voiceHeld: Boolean, voiceBusy: Boolean, voicePhase: String,
  voiceError: String, voiceDestination: String, voiceSeconds: Int,
  onVoiceToggle: () -> Unit, onVoiceStart: () -> Boolean,
  onVoiceMove: (Float, Float) -> Unit, onVoiceFinish: (String) -> Unit,
  onVoiceCancel: () -> Unit, onVoiceRetry: () -> Unit,
  onDismissVoiceError: () -> Unit, onDismissError: () -> Unit,
  onObserveSuggestion: (String?) -> Unit,
  onLoadComposerPalette: suspend (String) -> List<ComposerPaletteItem>, rootChat: Boolean,
  onFocusChange: (Boolean) -> Unit = {}) {
  val focusManager = LocalFocusManager.current
  val keyboardController = LocalSoftwareKeyboardController.current
  var composerFocused by remember { mutableStateOf(false) }
  val showVoicePad = voiceMode || voicePhase != "idle"
  val hasPayload = composerValue.text.isNotBlank() || connection.draftRefs.isNotEmpty() ||
    connection.draftAttachments.isNotEmpty()
  val expandedComposer = (rootChat && composerFocused && WindowInsets.isImeVisible && !showVoicePad) ||
    composerValue.text.isNotEmpty() || connection.draftRefs.isNotEmpty() || connection.draftAttachments.isNotEmpty()
  val showRootVoiceToggle = showVoicePad || !hasPayload
  val voiceToggleDisabled = voiceBusy || voicePhase != "idle"
  val lifecycleOwner = LocalLifecycleOwner.current
  var foreground by remember(lifecycleOwner) {
    mutableStateOf(lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED))
  }
  DisposableEffect(lifecycleOwner) {
    val observer = LifecycleEventObserver { _, _ ->
      foreground = lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)
    }
    lifecycleOwner.lifecycle.addObserver(observer)
    onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
  }
  val locale = if (LocalConfiguration.current.locales[0]?.language == "zh") "zh" else "en"
  val canSuggest = foreground && connection.canSuggestNextTurn() && !showVoicePad && !actionsOpen &&
    composerValue.text.isEmpty() && composerValue.composition == null
  DisposableEffect(canSuggest, connection.profile?.gatewayId, connection.selectedConversationId,
    connection.historyTranscriptId, connection.selectedModelId, connection.selectedAgentId, locale) {
    if (canSuggest) onObserveSuggestion(locale)
    onDispose { if (canSuggest) onObserveSuggestion(null) }
  }
  val toggleActions: () -> Unit = {
    if (!actionsOpen) {
      focusManager.clearFocus(force = true)
      keyboardController?.hide()
    }
    onActionsOpenChange(!actionsOpen)
  }
  Column(modifier = Modifier.fillMaxWidth()) {
    val feedback = when {
      connection.sendError -> when {
        connection.sendErrorDetail != null -> stringResource(R.string.assistant_send_rejected_detail, connection.sendErrorDetail)
        connection.sendRejected -> stringResource(R.string.assistant_send_rejected)
        else -> stringResource(R.string.assistant_send_error)
      }
      connection.attachmentError -> stringResource(R.string.assistant_attachment_error)
      else -> ""
    }
    ComposerFeedback(feedback, onDismissError, Modifier.testTag("assistant-attachment-error"),
      scopeKey = connection.profile?.gatewayId to connection.selectedConversationId)
    if (connection.attachmentLoading) BrandLoadingIndicator(modifier = Modifier.fillMaxWidth()
      .testTag("assistant-attachment-loading"))
    ComposerFeedback(voiceError, onDismissVoiceError, Modifier.testTag("assistant-voice-error"), autoDismiss = false)
    if (connection.pendingDeleteId == connection.selectedConversationId) {
      Text(stringResource(R.string.conversations_pending_delete), color = MaterialTheme.colorScheme.error)
    }
    Column(modifier = Modifier.fillMaxWidth().heightIn(max = 152.dp)
      .verticalScroll(rememberScrollState())) {
    connection.draftRefs.forEach { ref ->
      Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        val kindLabel = when (ref.kind) {
          "note" -> stringResource(R.string.assistant_action_reference_note)
          "task" -> stringResource(R.string.assistant_action_reference_task)
          else -> stringResource(R.string.assistant_assertion_ref)
        }
        Text(kindLabel + " · " + ref.title.ifBlank { ref.sourceId },
          modifier = Modifier.weight(1f).testTag("assistant-ref-${ref.kind}-${ref.sourceId}"),
          style = MaterialTheme.typography.bodySmall, maxLines = 1,
          overflow = TextOverflow.Ellipsis, color = MaterialTheme.colorScheme.onSurfaceVariant)
        TextButton(onClick = { onRemoveDraftRef(ref.kind, ref.sourceId) },
          enabled = !connection.sending,
          modifier = Modifier.testTag("assistant-remove-ref-${ref.kind}-${ref.sourceId}")) {
          Text(stringResource(R.string.assistant_remove_ref))
        }
      }
    }
    DraftAttachmentStrip(connection.draftAttachments,
      "${connection.profile?.gatewayId}:${connection.selectedConversationId}", "assistant",
      !connection.attachmentLoading && !connection.sending,
      onRemoveDraftAttachment,
      { item -> connection.selectedConversationId?.let { onPreviewImage(it, item) } },
      { item -> connection.selectedConversationId?.let { onPreviewFile(it, item) } })
    }
    ComposerPaletteSuggestions(composerValue, composerFocused && !showVoicePad && !actionsOpen,
      connection.profile?.gatewayId, locale, onLoadComposerPalette, onComposerValueChange,
      skillsRevision = connection.skillsSyncRevision)
    val assistant = connection.me.agent?.takeIf { it.conversationId == connection.selectedConversationId }
    val composerScheme = MaterialTheme.colorScheme
    Surface(
      shape = themedCorners(XopcDesignTokens.RadiusComposer),
      color = if (actionsOpen) Color.Transparent else floatingPillSurfaceColor(composerScheme),
      modifier = Modifier.fillMaxWidth().testTag("assistant-composer-shell"),
    ) {
    Column(modifier = Modifier.fillMaxWidth()) {
      Row(modifier = Modifier.fillMaxWidth()
        .heightIn(min = ROOT_DOCK_CONTROL_HEIGHT).padding(horizontal = 4.dp),
        verticalAlignment = if (rootChat && !expandedComposer) Alignment.CenterVertically else Alignment.Bottom) {
        if (!expandedComposer) {
          if (rootChat) AssistantAddAction(connection, actionsOpen, toggleActions, voiceBusy || voiceHeld)
          else VoiceInputToggle(voiceMode, voiceToggleDisabled, onVoiceToggle)
        }
        if (showVoicePad) {
          VoiceInputPad(Modifier.weight(1f), voiceHeld, voiceBusy, voicePhase,
            voiceDestination, voiceSeconds, onVoiceStart, onVoiceMove, onVoiceFinish,
            onVoiceCancel, onVoiceRetry)
        } else BasicTextField(value = composerValue, onValueChange = onComposerValueChange,
          modifier = Modifier.weight(1f).heightIn(min = 48.dp).focusRequester(composerFocus)
            .onFocusChanged {
              composerFocused = it.isFocused
              onFocusChange(it.isFocused)
              if (it.isFocused) onActionsOpenChange(false)
            }
            .padding(horizontal = 12.dp, vertical = 10.dp).testTag("assistant-input"),
          textStyle = MaterialTheme.typography.bodyLarge.copy(color = MaterialTheme.colorScheme.onSurface),
          maxLines = 5, enabled = !connection.historyLoading &&
            !connection.isConversationDeleting(connection.selectedConversationId),
          decorationBox = { innerTextField ->
            Box {
              if (composerValue.text.isEmpty()) Text(
                when {
                  assistant != null -> stringResource(R.string.chat_ask_assistant, assistant.displayName)
                  else -> stringResource(R.string.assistant_input_hint)
                },
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
              innerTextField()
            }
          })
        if (!expandedComposer) {
          if (!rootChat) AssistantAddAction(connection, actionsOpen, toggleActions, voiceBusy || voiceHeld)
          else if (showRootVoiceToggle) VoiceInputToggle(voiceMode, voiceToggleDisabled, onVoiceToggle)
          AssistantComposerButtons(connection, onSendMessage, voiceBusy || voiceHeld)
        }
      }
      if (expandedComposer) {
        Row(modifier = Modifier.fillMaxWidth().padding(start = 4.dp, end = 4.dp),
          horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically) {
          if (rootChat) AssistantAddAction(connection, actionsOpen, toggleActions, voiceBusy || voiceHeld)
          else VoiceInputToggle(voiceMode, voiceToggleDisabled, onVoiceToggle)
          Spacer(Modifier.weight(1f))
          if (!rootChat) AssistantAddAction(connection, actionsOpen, toggleActions, voiceBusy || voiceHeld)
          else if (showRootVoiceToggle) VoiceInputToggle(voiceMode, voiceToggleDisabled, onVoiceToggle)
          AssistantComposerButtons(connection, onSendMessage, voiceBusy || voiceHeld)
        }
      }
    }
    }
  }
}

@Composable
private fun VoiceInputPad(modifier: Modifier, voiceHeld: Boolean, voiceBusy: Boolean,
  voicePhase: String, voiceDestination: String, voiceSeconds: Int,
  onVoiceStart: () -> Boolean, onVoiceMove: (Float, Float) -> Unit,
  onVoiceFinish: (String) -> Unit, onVoiceCancel: () -> Unit, onVoiceRetry: () -> Unit) {
  val holdLabel = stringResource(R.string.voice_input_hold)
  val density = LocalDensity.current
  val currentVoiceStart by rememberUpdatedState(onVoiceStart)
  val currentVoiceMove by rememberUpdatedState(onVoiceMove)
  val currentVoiceFinish by rememberUpdatedState(onVoiceFinish)
  val currentVoiceCancel by rememberUpdatedState(onVoiceCancel)
  Column(modifier) {
    if (voiceHeld) Row(modifier = Modifier.fillMaxWidth().height(56.dp).padding(horizontal = 16.dp),
      horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
      Text("✕", color = if (voiceDestination == "cancel") MaterialTheme.colorScheme.error
        else MaterialTheme.colorScheme.onSurfaceVariant)
      Text("◖))  %02d:%02d".format(voiceSeconds / 60, voiceSeconds % 60),
        color = MaterialTheme.colorScheme.primary)
      Text("☷", color = if (voiceDestination == "text") MaterialTheme.colorScheme.primary
        else MaterialTheme.colorScheme.onSurfaceVariant)
    }
    if (voicePhase == "ready" && !voiceBusy) Row(modifier = Modifier.fillMaxWidth().height(48.dp),
      verticalAlignment = Alignment.CenterVertically) {
      TextButton(onClick = onVoiceCancel, modifier = Modifier.weight(1f)
        .testTag("assistant-voice-cancel")) { Text(stringResource(R.string.progress_cancel)) }
      TextButton(onClick = onVoiceRetry, modifier = Modifier.weight(1f)
        .testTag("assistant-voice-retry")) { Text(stringResource(R.string.voice_input_retry)) }
    } else Box(modifier = Modifier.fillMaxWidth().height(48.dp)
      .pointerInput(voiceBusy) {
        awaitEachGesture {
          val down = awaitFirstDown(requireUnconsumed = false)
          if (!currentVoiceStart()) return@awaitEachGesture
          var destination = "send"
          var released = false
          do {
            val event = awaitPointerEvent()
            val change = event.changes.firstOrNull { it.id == down.id }
            if (change == null) break
            val dx = (change.position.x - down.position.x) / density.density
            val dy = (change.position.y - down.position.y) / density.density
            destination = voiceRecordingDestination(dx, dy, destination)
            currentVoiceMove(dx, dy)
            released = !change.pressed
          } while (!released)
          if (released) currentVoiceFinish(destination) else currentVoiceCancel()
        }
      }.semantics { contentDescription = holdLabel }
      .testTag("assistant-voice-record"), contentAlignment = Alignment.Center) {
      Text(when {
        voiceBusy -> stringResource(R.string.voice_input_working)
        voiceDestination == "cancel" -> stringResource(R.string.voice_input_release_cancel)
        voiceDestination == "text" -> stringResource(R.string.voice_input_release_text)
        voiceHeld -> stringResource(R.string.voice_input_release_send)
        else -> stringResource(R.string.voice_input_hold)
      }, color = if (voiceDestination == "cancel") MaterialTheme.colorScheme.error
        else MaterialTheme.colorScheme.onSurface)
    }
  }
}

private fun voiceRecordingDestination(dx: Float, dy: Float, current: String): String {
  if (current == "cancel" && dy < -52 && dx < -24) return "cancel"
  if (current == "text" && dy < -52 && dx > 24) return "text"
  return when {
    dy < -72 && dx < -40 -> "cancel"
    dy < -72 && dx > 40 -> "text"
    else -> "send"
  }
}

@Composable
internal fun VoiceCallToggle(label: Int, icon: Int, active: Boolean, enabled: Boolean, tag: String, onClick: () -> Unit) {
  val colors = MaterialTheme.colorScheme
  TextButton(onClick = onClick, enabled = enabled, contentPadding = PaddingValues(4.dp),
    modifier = Modifier.testTag(tag).semantics { selected = active }) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(4.dp)) {
      Box(Modifier.size(44.dp).background(
        if (active) colors.primary else colors.surfaceContainerHigh, CircleShape),
        contentAlignment = Alignment.Center) {
        Icon(painterResource(icon), contentDescription = null, modifier = Modifier.size(22.dp),
          tint = if (active) colors.onPrimary else colors.onSurface)
      }
      Text(stringResource(label), fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal)
    }
  }
}

@Composable
private fun VoiceInputToggle(active: Boolean, disabled: Boolean, onClick: () -> Unit,
  tag: String = "assistant-voice-toggle") {
  val label = stringResource(if (active) R.string.voice_input_keyboard else R.string.assistant_action_voice)
  IconButton(onClick = onClick, enabled = !disabled,
    modifier = Modifier.size(48.dp).semantics {
      contentDescription = label
    }.testTag(tag)) {
    if (active) Text("⌨", color = MaterialTheme.colorScheme.primary,
      style = MaterialTheme.typography.titleLarge)
    else Icon(painterResource(R.drawable.action_microphone), contentDescription = null,
      tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(24.dp))
  }
}

@Composable
private fun AssistantActionPanel(canRecord: Boolean, canReference: Boolean, onOpenReference: (String) -> Unit,
  canPick: Boolean, onPick: (String) -> Unit, onVoiceAction: () -> Unit,
  canSwitchAgent: Boolean, onOpenAgentPicker: () -> Unit,
  showsSchedule: Boolean = false, onOpenSchedule: () -> Unit = {},
  showsSideChat: Boolean = false, onOpenSideChat: () -> Unit = {},
  showsVoiceCall: Boolean = false, canStartVoiceCall: Boolean = false, onStartVoiceCall: () -> Unit = {}) {
  val actionRows = listOf(
    listOf(
      Triple(R.string.assistant_action_photos, R.drawable.action_photo, "photos"),
      Triple(R.string.assistant_action_camera, R.drawable.action_camera, "camera"),
      Triple(R.string.assistant_action_local_files, R.drawable.action_folder, "local-files"),
      Triple(R.string.assistant_action_voice, R.drawable.action_microphone, "voice"),
    ),
    listOfNotNull(
      Triple(R.string.assistant_action_reference_note, R.drawable.tab_notes, "reference-note"),
      Triple(R.string.assistant_action_reference_task, R.drawable.tab_progress, "reference-task"),
      Triple(R.string.assistant_action_reference_file, R.drawable.action_folder, "reference-file"),
      Triple(R.string.assistant_action_switch_agent, R.drawable.tab_assistant, "switch-agent").takeIf { canSwitchAgent },
    ),
    listOfNotNull(
      Triple(R.string.assistant_action_voice_natural, R.drawable.action_call, "voice-call").takeIf { showsVoiceCall },
      Triple(R.string.chat_schedule_action_label, R.drawable.action_clock, "chat-schedule").takeIf { showsSchedule },
      Triple(R.string.side_chat_title, R.drawable.chat_dock_conversations, "side-chat").takeIf { showsSideChat },
    ),
  )
  Column(Modifier.fillMaxWidth().padding(horizontal = 6.dp).padding(top = 2.dp, bottom = 10.dp)
    .testTag("assistant-action-panel"), verticalArrangement = Arrangement.spacedBy(4.dp)) {
    actionRows.filter { it.isNotEmpty() }.forEach { row ->
      Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        row.forEach { (label, icon, id) ->
          val enabled = when (id) {
            "voice" -> canRecord
            "chat-schedule" -> showsSchedule
            "side-chat" -> showsSideChat
            "switch-agent" -> canSwitchAgent
            "voice-call" -> canStartVoiceCall
            "reference-note", "reference-task" -> canReference
            else -> canPick
          }
          TextButton(onClick = {
            when {
              id == "voice" -> onVoiceAction()
              id == "chat-schedule" -> onOpenSchedule()
              id == "side-chat" -> onOpenSideChat()
              id == "switch-agent" -> onOpenAgentPicker()
              id == "voice-call" -> onStartVoiceCall()
              id.startsWith("reference-") -> onOpenReference(id.removePrefix("reference-"))
              else -> onPick(id)
            }
          }, enabled = enabled, modifier = Modifier.weight(1f).height(84.dp).testTag("assistant-action-$id"),
            shape = themedCorners(14), contentPadding = PaddingValues(0.dp)) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(6.dp)) {
              Box(Modifier.size(48.dp).background(MaterialTheme.colorScheme.surfaceContainerHighest, themedCorners(14)),
                contentAlignment = Alignment.Center) {
                Icon(painterResource(icon), null, Modifier.size(24.dp),
                  tint = MaterialTheme.colorScheme.onSurface.copy(alpha = if (enabled) 1f else .5f))
              }
              Text(stringResource(label), style = MaterialTheme.typography.labelMedium, textAlign = TextAlign.Center,
                color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
            }
          }
        }
        repeat(4 - row.size) { Spacer(Modifier.weight(1f)) }
      }
    }
  }
}

@Composable
private fun AssistantAddAction(connection: ConnectionUiState, open: Boolean, onClick: () -> Unit, voiceBusy: Boolean) {
  val label = stringResource(if (open) R.string.composer_close_actions else R.string.composer_add_actions)
  IconButton(onClick, enabled = !voiceBusy && !connection.sending && !connection.attachmentLoading &&
    !connection.isConversationDeleting(connection.selectedConversationId),
    modifier = Modifier.size(44.dp).testTag("assistant-actions-toggle")) {
    Icon(painterResource(if (open) R.drawable.action_close else R.drawable.action_add), label,
      Modifier.size(22.dp), tint = MaterialTheme.colorScheme.onSurface)
  }
}

internal val COMPOSER_ACTION_CIRCLE_SIZE = 32.dp
internal val COMPOSER_ACTION_TOUCH_WIDTH = 40.dp
internal val COMPOSER_ACTION_TOUCH_HEIGHT = 44.dp

@Composable
private fun AssistantComposerButtons(connection: ConnectionUiState,
  onSendMessage: () -> Unit, voiceBusy: Boolean) {
  val hasPayload = connection.draftText.isNotBlank() || connection.draftRefs.isNotEmpty() ||
    connection.draftAttachments.isNotEmpty()
  if (hasPayload) {
    val sendLabel = stringResource(R.string.assistant_send)
    val sendEnabled = !voiceBusy && !connection.taskScopeLoading &&
      !connection.attachmentLoading &&
      (if (connection.realtimeStatus == "connected") connection.draftModelReady else connection.canQueueChat(connection.draftText)) &&
      !connection.isConversationDeleting(connection.selectedConversationId)
    val sendCircleColor = if (sendEnabled) LocalChatColors.current.action else LocalChatColors.current.action.copy(alpha = 0.38f)
    IconButton(onClick = onSendMessage,
      modifier = Modifier.size(width = COMPOSER_ACTION_TOUCH_WIDTH, height = COMPOSER_ACTION_TOUCH_HEIGHT)
        .semantics { contentDescription = sendLabel }.testTag("assistant-send"),
      enabled = sendEnabled) {
      Box(Modifier.size(COMPOSER_ACTION_CIRCLE_SIZE).background(sendCircleColor, CircleShape)
        .testTag("assistant-send-circle"), contentAlignment = Alignment.Center) {
        Icon(painterResource(R.drawable.action_arrow_up), contentDescription = null,
          modifier = Modifier.size(16.dp), tint = LocalChatColors.current.onAction)
      }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun AssistantScreen(connection: ConnectionUiState, readingPosition: ChatReadingPosition, insets: PaddingValues,
  bottomChromeInsets: PaddingValues,
  onRetryConversation: (String) -> Unit, onCreateConversation: () -> Unit,
  onLoadOlderHistory: () -> Unit,
  onLoadReferences: (String, String) -> Unit,
  onAddDraftRef: (ReferencePickerItem) -> Boolean,
  onSessionFileContent: suspend (String) -> ByteArray,
  onRetryPendingInput: () -> Unit,
  onRetryQueuedInput: (String) -> Unit = { onRetryPendingInput() },
  onStopRun: () -> Unit = {},
  onReloadModels: () -> Unit, onSelectModel: (String) -> Unit,
  onSelectThinking: (String) -> Unit, onSelectServiceTier: (String) -> Unit,
  approvalPolicyActions: ApprovalPolicyActions = ApprovalPolicyActions(),
  onReloadAgents: () -> Unit, onSwitchAgent: (String, Boolean) -> Unit,
  onSwitchAgentInProject: (String, String, Boolean) -> Unit,
  onHandoffAgent: (String) -> Unit = {},
  onClearHandoffError: () -> Unit = {},
  onReloadContext: () -> Unit,
  onLoadContextPanel: (String, String, String) -> Unit,
  onSetContextDirectory: () -> Unit,
  onAddContextFile: (ManagedFile) -> Unit,
  onCreateContextConversation: (String?, String?) -> Unit,
  onRefreshClarification: () -> Unit,
  onRespondToClarification: (ClarificationCommand) -> Unit,
  onRefreshConnectionWait: () -> Unit,
  onConnectionWaitAction: suspend (ai.xopc.mobile.gateway.ConnectionWaitSnapshot, String, String?, String?) -> String?,
  onCopyMessageText: (String) -> Unit,
  onSaveMessageAsNote: (String) -> Unit,
  onAskInSideChat: ((String, String) -> Unit)? = null,
  onReuseMessage: (String) -> Boolean,
  onRegenerateMessage: (String) -> Boolean,
  onLoadMessageMedia: suspend (String, ConversationMedia) -> ByteArray,
  messageMediaStreaming: MessageMediaStreaming?,
  reader: ReadAloudController,
  onOpenMessageTarget: (ConversationTarget) -> Unit,
  onComposerValueChange: (TextFieldValue) -> Unit,
  canShowNextTurnSuggestion: Boolean = false,
  onSendSuggestion: (String) -> Boolean = { false },
  onFocusDraft: () -> Unit,
  composerHasText: Boolean = false,
  composerFocused: Boolean = false,
  onClearUnchangedStarterDraft: (String) -> Unit = {},
  referenceKind: String?, onReferenceKindChange: (String?) -> Unit,
  referenceQuery: String, onReferenceQueryChange: (String) -> Unit,
  agentPickerOpen: Boolean, onAgentPickerOpenChange: (Boolean) -> Unit,
  contextOpenModeRequest: String? = null, onContextOpenModeConsumed: () -> Unit = {},
  onOpenScheduleSheet: (ChatScheduleSheetRequest) -> Unit = {},
  onActivateChatScheduleDraft: suspend (String, String) -> Unit = { _, _ -> },
  onCancelChatScheduleDraft: suspend (String, String) -> Unit = { _, _ -> },
  onActionsOpenChange: (Boolean) -> Unit,
  onShareConversation: (String) -> Unit,
  messageSearchOpen: Boolean,
  onMessageSearchOpenChange: (Boolean) -> Unit,
  canStartVoiceCall: Boolean,
  voiceBusy: Boolean = false,
  onStartVoiceCall: () -> Unit,
  onReselectConnectedComputer: () -> Unit = {},
  onOpenSidebar: () -> Unit,
  onRetryHomeChat: () -> Unit,
  onCloseAutomationConfiguration: () -> Unit = {},
  onCloseProjectChat: (() -> Unit)? = null,
  onOpenAssistantOverview: () -> Unit = {},
  assistantOverviewAccess: ai.xopc.mobile.gateway.AssistantOverviewAccess? = null,
  onOpenAssistantTask: (String) -> Unit = {},
  sidebarGesture: Modifier,
  generatedMediaAccess: GeneratedMediaAccess? = null,
  activeMusic: MusicTrack? = null,
  onInlineMusic: (String?) -> Unit = {},
  onExpandMusic: () -> Unit = {},
  isAdaRoot: Boolean = false,
  scrollToTopRevision: Int = 0,
  onBackFromChat: (() -> Unit)? = null,
  sessionTitleOverride: String? = null,
  isTaskChatRoute: Boolean = false,
  isAutomationSetupRoute: Boolean = false,
  taskChrome: @Composable (() -> Unit, () -> Unit, @Composable () -> Unit) -> Unit = { _, _, _ -> }) {
  val focusManager = LocalFocusManager.current
  val keyboardController = LocalSoftwareKeyboardController.current
  val assistantOverviewLabel = stringResource(R.string.assistant_overview_open)
  val bottomChromeHeight = bottomChromeInsets.calculateBottomPadding()
  val uriHandler = LocalUriHandler.current
  val context = LocalContext.current
  val speechGateway = connection.profile?.let { "${it.gatewayId}:${it.deviceId}" }.orEmpty()
  val speechChat = connection.selectedConversationId?.let {
    ChatSpeechScope(speechGateway, it, connection.historyTranscriptId)
  }
  val locale = LocalConfiguration.current.locales[0]
  val speechLanguage = locale.toLanguageTag()
  val modelLanguage = locale.language
  val speechReplies = remember(connection.messages, connection.activeRunId) {
    connection.messages.mapNotNull { message ->
      if (message.role != "assistant" || !message.answerConfirmed || message.text.isBlank() ||
        (connection.activeRunId != null && message.turnId == connection.activeRunId) ||
        message.media.any { it.mimeType.startsWith("audio/") }) null
      else ChatSpeechReply(message.id, message.text)
    }
  }
  val speechRowIds = remember(connection.messages) { connection.messages.map { it.id } }
  DisposableEffect(reader, speechChat) {
    onDispose { speechChat?.let(reader::leaveConversation) }
  }
  LaunchedEffect(connection.selectedConversationId, connection.historyLoading) {
    if (connection.selectedConversationId != null && !connection.historyLoading && !connection.chatError &&
      connection.messages.isEmpty() && connection.context == null && !connection.contextError) onReloadContext()
  }
  val selected = connection.conversationSummary(connection.selectedConversationId)
  var modelPickerOpen by remember(connection.selectedConversationId) { mutableStateOf(false) }
  var thinkingPickerOpen by remember(connection.selectedConversationId) { mutableStateOf(false) }
  var approvalPickerOpen by remember(connection.selectedConversationId) { mutableStateOf(false) }
  var pendingModelChoice by remember(connection.selectedConversationId) { mutableStateOf<String?>(null) }
  var pendingThinkingChoice by remember(connection.selectedConversationId) { mutableStateOf<String?>(null) }
  LaunchedEffect(connection.modelSaving, connection.modelError, connection.selectedModelId, connection.thinkingLevel,
    pendingModelChoice, pendingThinkingChoice) {
    if (!connection.modelSaving) {
      if (pendingModelChoice == connection.selectedModelId) {
        modelPickerOpen = false
        pendingModelChoice = null
      }
      if (pendingThinkingChoice == connection.thinkingLevel) {
        thinkingPickerOpen = false
        pendingThinkingChoice = null
      }
      if (connection.modelError) { pendingModelChoice = null; pendingThinkingChoice = null }
    }
  }
  var modelQuery by remember(connection.selectedConversationId) { mutableStateOf("") }
  var agentQuery by remember(connection.selectedConversationId) { mutableStateOf("") }
  LaunchedEffect(agentPickerOpen) {
    if (agentPickerOpen) {
      agentQuery = ""
      onReloadAgents()
    }
  }
  var pendingAgentId by remember(connection.selectedConversationId) { mutableStateOf<String?>(null) }
  var pendingHandoffAgentId by remember(connection.selectedConversationId) { mutableStateOf<String?>(null) }
  var contextOpen by remember(connection.selectedConversationId) { mutableStateOf(false) }
  var sessionFilesOpen by remember(connection.selectedConversationId) { mutableStateOf(false) }
  var contextInitialMode by remember(connection.selectedConversationId) { mutableStateOf("context") }
  var contextInitialKind by remember(connection.selectedConversationId) { mutableStateOf("note") }
  var optionsOpen by remember(connection.selectedConversationId) { mutableStateOf(false) }
  LaunchedEffect(contextOpenModeRequest) {
    val requested = contextOpenModeRequest ?: return@LaunchedEffect
    contextInitialMode = requested
    contextInitialKind = "note"
    contextOpen = true
    onReloadContext()
    onContextOpenModeConsumed()
  }

  val optimisticSentAtMs = remember(connection.chatSendMessageId) {
    maxOf(System.currentTimeMillis(), connection.messages.mapNotNull { it.timestampMs }.maxOrNull() ?: 0L)
  }
  val queuedForConversation = remember(connection.queuedInputs, connection.selectedConversationId) {
    connection.queuedInputs.filter { it.conversationId == connection.selectedConversationId }
  }
  val failedQueuedIds = remember(queuedForConversation) {
    queuedForConversation.filter { it.failed }.mapTo(hashSetOf()) { it.input.clientMessageId }
  }
  val inlineQueuedMessages = remember(queuedForConversation, connection.messages, connection.liveMessages) {
    val existingIds = (connection.messages + connection.liveMessages).flatMapTo(hashSetOf()) { it.sourceIds + it.renderId }
    val baseTs = maxOf(
      System.currentTimeMillis(),
      (connection.messages + connection.liveMessages).mapNotNull { it.timestampMs }.maxOrNull() ?: 0L,
    )
    queuedForConversation.mapIndexedNotNull { idx, entry ->
      val msgId = entry.input.clientMessageId
      if (msgId in existingIds) return@mapIndexedNotNull null
      val displayText = entry.input.content.ifBlank {
        (entry.input.attachments.map { it.name } + entry.input.contextRefs.map { it.title }).joinToString("\n")
      }
      if (displayText.isBlank()) return@mapIndexedNotNull null
      ConversationMessage(
        id = msgId,
        role = "user",
        text = displayText,
        timestampMs = baseTs + idx,
      )
    }
  }
  val liveForDisplay = remember(connection.liveMessages, inlineQueuedMessages) {
    if (inlineQueuedMessages.isEmpty()) connection.liveMessages
    else connection.liveMessages + inlineQueuedMessages
  }
  val optimisticUser = remember(connection.chatSendMessageId, connection.optimisticText, connection.messages, liveForDisplay) {
    connection.chatSendMessageId?.takeIf { id ->
      connection.optimisticText.isNotBlank() &&
        connection.messages.none { it.renderId == id || it.id == id } &&
        liveForDisplay.none { it.renderId == id || it.id == id }
    }?.let { ConversationMessage(it, "user", connection.optimisticText, timestampMs = optimisticSentAtMs) }
  }
  val presentationHistory = remember(connection.messages) {
    ChatPresentationHistory(connection.messages)
  }
  val displayMessages = remember(presentationHistory, liveForDisplay, optimisticUser) {
    presentationHistory.withLive(
      live = liveForDisplay,
      trailingOptimistic = optimisticUser,
    )
  }
  val is24HourFormat = DateFormat.is24HourFormat(context)
  var timestampNowMs by remember { mutableStateOf(System.currentTimeMillis()) }
  val timestampLifecycle = LocalLifecycleOwner.current.lifecycle
  DisposableEffect(timestampLifecycle) {
    val observer = LifecycleEventObserver { _, event ->
      if (event == Lifecycle.Event.ON_RESUME) {
        timestampNowMs = System.currentTimeMillis()
      }
    }
    timestampLifecycle.addObserver(observer)
    onDispose { timestampLifecycle.removeObserver(observer) }
  }
  val isAssistantChat = connection.me.agent?.let {
    it.state == "ready" && it.conversationId == connection.selectedConversationId
  } == true
  val showStagedProgress = !isAssistantChat && (connection.sending || connection.activeRunId != null ||
    connection.runProgress.terminalStatus != null)
  val lastUserIndex = displayMessages.indexOfLast { it.role == "user" }
  val answerStarted = displayMessages.drop(lastUserIndex + 1).any {
    it.role == "assistant" && it.turnId == connection.runProgress.runId &&
      it.answerConfirmed && it.text.isNotBlank()
  }
  val latestConnection by rememberUpdatedState(connection)
  val selectedMessageConversationId = connection.selectedConversationId
  val mediaScope = connection.profile?.let { profile ->
    selectedMessageConversationId?.let { id ->
      connection.historyTranscriptId?.let { transcript -> GeneratedMediaScope(profile.gatewayId, profile.deviceId, id, transcript) }
    }
  }
  val generatedMedia = remember(generatedMediaAccess, mediaScope) {
    GeneratedMediaChatState(mediaScope?.let { generatedMediaAccess?.snapshot(it) }.orEmpty())
  }
  val mediaCoroutine = rememberCoroutineScope()
  val mediaLifecycle = LocalLifecycleOwner.current.lifecycle
  val mediaRunActive = connection.activeRunId != null || connection.sending
  LaunchedEffect(generatedMedia, generatedMediaAccess, mediaRunActive, mediaLifecycle, connection.musicJobsRevision) {
    val access = generatedMediaAccess ?: return@LaunchedEffect
    val scope = mediaScope ?: return@LaunchedEffect
    mediaLifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
      generatedMedia.observe(access, scope, mediaRunActive)
    }
  }
  val generatedCards = remember(generatedMedia.items, displayMessages) {
    generatedMediaByReply(generatedMedia.items, displayMessages)
  }
  SideEffect {
    onInlineMusic(activeMusic?.takeIf { track -> track.conversationId == selectedMessageConversationId &&
      generatedMedia.items.any { it.id == track.id && it.kind == GeneratedMediaKind.Music } }?.key)
  }
  val musicPlayback = MusicPlayback.state.collectAsStateWithLifecycle()
  val musicPlaying by remember { derivedStateOf { musicPlayback.value?.phase == MusicPhase.Playing } }
  LaunchedEffect(musicPlaying) {
    if (musicPlaying) { generatedMedia.presentedVideo = null; reader.stop() }
  }
  val readAloudPlaybackAllowed = !voiceBusy && !musicPlaying && generatedMedia.presentedVideo == null
  val canToggleContinuousRead = !connection.historyLoading && speechChat != null &&
    (reader.state.continuousEnabled || selected?.isLocalDraft == true || !connection.historyTranscriptId.isNullOrBlank())
  LaunchedEffect(reader, speechChat, connection.historyLoading, speechReplies, speechRowIds, speechLanguage, readAloudPlaybackAllowed) {
    if (speechChat != null && !connection.historyLoading) {
      reader.showConversation(speechChat, speechReplies, speechLanguage, readAloudPlaybackAllowed, speechRowIds)
    } else if (speechChat != null) {
      reader.leaveConversation(speechChat)
    }
  }
  val toggleContinuousRead: () -> Unit = {
    val chat = speechChat
    if (canToggleContinuousRead && chat != null) {
      reader.showConversation(chat, speechReplies, speechLanguage, readAloudPlaybackAllowed, speechRowIds)
      reader.toggleContinuous(chat)
    }
  }
  var previewMusic by remember(mediaScope) { mutableStateOf<MusicTrack?>(null) }
  fun musicTrack(item: GeneratedMediaItem, scope: GeneratedMediaScope) = MusicTrack(scope.gatewayId,
    scope.conversationId, item.id, item.title.orEmpty().ifBlank { context.getString(R.string.music_notification_channel) },
    connection.me.agent?.displayName?.takeIf { isAssistantChat }
      ?: connection.conversationSummary(selectedMessageConversationId)?.title.orEmpty(),
    item.lyrics, (item.duration ?: 0).coerceIn(0, Int.MAX_VALUE / 1000) * 1000)
  val playGeneratedMedia: (GeneratedMediaItem) -> Unit = { item ->
    reader.stop()
    if (item.kind == GeneratedMediaKind.Music && mediaScope != null) {
      generatedMedia.presentedVideo = null
      playGeneratedMusic(context, generatedMediaAccess, musicTrack(item, mediaScope))
    } else if (item.kind == GeneratedMediaKind.Video && mediaScope != null && generatedMediaAccess != null) {
      focusManager.clearFocus(force = true)
      keyboardController?.hide()
      MusicPlayback.pause()
      generatedMedia.presentedVideo = item
    }
  }
  val openGeneratedMedia: (GeneratedMediaItem) -> Unit = { item ->
    if (item.kind == GeneratedMediaKind.Video) {
      playGeneratedMedia(item)
    } else {
      focusManager.clearFocus(force = true)
      keyboardController?.hide()
      previewMusic = mediaScope?.let { musicTrack(item, it) }
    }
  }
  var musicCardBounds by remember(activeMusic?.key, selectedMessageConversationId) { mutableStateOf<Rect?>(null) }
  var browserCardBounds by remember(selectedMessageConversationId) { mutableStateOf<Rect?>(null) }
  var chatContentBounds by remember { mutableStateOf<Rect?>(null) }
  val confirmGeneratedMedia: (GeneratedMediaItem) -> Unit = { card ->
    if (!mediaRunActive && mediaScope != null && generatedMediaAccess != null) {
      mediaCoroutine.launch { generatedMedia.confirm(generatedMediaAccess, mediaScope, card) }
    }
  }
  DisposableEffect(generatedMedia, generatedMediaAccess, mediaLifecycle) {
    val observer = LifecycleEventObserver { _, event ->
      if (event == Lifecycle.Event.ON_STOP) generatedMedia.presentedVideo = null
    }
    mediaLifecycle.addObserver(observer)
    onDispose {
      mediaLifecycle.removeObserver(observer)
      generatedMedia.presentedVideo = null
    }
  }
  val externalLinkFailure = stringResource(R.string.message_open_link_failed)
  var messageActionsId by remember(connection.selectedConversationId) { mutableStateOf<String?>(null) }
  var selectingMessageId by remember(connection.selectedConversationId) { mutableStateOf<String?>(null) }
  BackHandler(selectingMessageId != null) { selectingMessageId = null }
  var messageDetailId by remember(connection.selectedConversationId) { mutableStateOf<String?>(null) }
  val messageDetailScroll = remember(connection.selectedConversationId, messageDetailId) { ScrollState(0) }
  var previewRequest by remember(connection.selectedConversationId) { mutableStateOf<MessagePreviewRequest?>(null) }
  var externalUrl by remember(connection.selectedConversationId) { mutableStateOf<String?>(null) }
  val openLink: (String) -> Unit = { link ->
    val target = messageLinkTarget(link)
    if (target != null && target.kind in setOf("file", "workspace_file")) {
      val conversationId = selectedMessageConversationId ?: "".takeIf { target.kind == "file" }
      if (conversationId != null) {
        val file = ConversationMedia(target.id, target.title, "file", "application/octet-stream", 0,
          if (target.kind == "file") "xopc-file:${target.id}" else "",
          workspaceRelativePath = target.id.takeIf { target.kind == "workspace_file" })
        previewRequest = MessagePreviewRequest(conversationId, file)
      }
    } else if (target != null) onOpenMessageTarget(target)
    else if (externalMessageLink(link)) externalUrl = link
  }
  val showConnectionWait = connection.connectionWait.gatewayId == connection.profile?.gatewayId &&
    connection.connectionWait.conversationId == connection.selectedConversationId &&
    connection.connectionWait.snapshot?.wait?.phase?.let { it != "ready" } == true
  val browserStatus = LocalBrowserPreviewStatus.current
  val browserOpenAction = LocalBrowserPreviewOpen.current
  val browserTakeoverAction = LocalBrowserPreviewTakeover.current
  val browserHandbackAction = LocalBrowserPreviewHandback.current
  val browserStopTaskAction = LocalBrowserPreviewStopTask.current
  val showLiveBrowserActivity = browserStatus?.available == true && browserStatus.status != "ended" &&
    (browserStatus.status != "needs_user" || shouldShowBrowserTakeoverBanner(browserStatus, browserTakeoverAction != null))
  val browserActivityRunId = browserStatus?.runId
  val browserActivityAnchor = remember(displayMessages, browserActivityRunId, browserStatus?.outcome, showLiveBrowserActivity) {
    if (showLiveBrowserActivity || browserStatus?.outcome != null) {
      browserActivityMessageId(displayMessages, browserActivityRunId)
    } else null
  }
  val showUnanchoredBrowserActivity = showLiveBrowserActivity && browserActivityAnchor == null &&
    (browserActivityRunId == null || connection.activeRunId == null || browserActivityRunId == connection.activeRunId)
  val messageListState = readingPosition.listState
  var positionedAtLatest by readingPosition.positionedAtLatest
  var followBottom by readingPosition.followBottom
  var waitingForUserScrollEnd by remember(readingPosition) { mutableStateOf(false) }
  var timelineTailHeight by remember(readingPosition) { mutableIntStateOf(0) }
  val historyMessageIds = remember(connection.messages) { connection.messages.mapTo(HashSet()) { it.id } }
  val liveMessageIds = remember(connection.liveMessages) { connection.liveMessages.mapTo(HashSet()) { it.id } }
  var userScrolledTowardLatest by remember(readingPosition) { mutableStateOf(false) }
  var olderAnchor by remember(readingPosition) { mutableStateOf<Pair<String, Int>?>(null) }
  val messageDragged by messageListState.interactionSource.collectIsDraggedAsState()
  val density = LocalDensity.current
  val bottomGap = if (showConnectionWait) 104.dp else 12.dp
  val bottomChromePx = with(density) { (bottomChromeHeight + bottomGap).roundToPx() }
  val latestLabelGapPx = with(density) { 24.dp.roundToPx() }
  val latestMarkerPx = with(density) { 1.dp.roundToPx() }
  val answeredSecrets = remember(connection.secretRequests) {
    connection.secretRequests.filter { !it.isPending }
  }
  val hasActiveLiveAnswer = connection.activeRunId != null &&
    displayMessages.drop(lastUserIndex + 1).any {
      it.role == "assistant" && it.isVisibleInTimeline() && it.text.isNotBlank() &&
        (it.turnId == null || it.turnId == connection.activeRunId)
    }
  val showAssistantWaiting = isAssistantChat && (connection.sending || connection.activeRunId != null) && !connection.runError &&
    connection.clarification == null && connection.activeSecretRequest == null &&
    (connection.runProgress.runningTool != null || !hasActiveLiveAnswer)
  val hasUnanchoredMedia = generatedCards.containsKey("")
  val hasHandoffIncoming = !isAssistantChat && connection.handoffFrom != null
  val hasHandoffOutgoing = !isAssistantChat && connection.handoffs.isNotEmpty()
  val suggestionLocale = if (modelLanguage == "zh") "zh" else "en"
  val activeNextTurnSuggestion = connection.nextTurnSuggestion?.takeIf {
    canShowNextTurnSuggestion && connection.canSuggestNextTurn() &&
      displayMessages.lastOrNull()?.role == "assistant" &&
      it.conversationId == connection.selectedConversationId &&
      it.transcriptId == connection.historyTranscriptId &&
      it.locale == suggestionLocale &&
      it.expiresAt > System.currentTimeMillis()
  }
  val leadingRows = (if (hasHandoffIncoming) 1 else 0) + (if (connection.historyBefore != null) 1 else 0)
  val latestRowIndex = leadingRows + displayMessages.size + (if (hasUnanchoredMedia) 1 else 0) +
    (if (showStagedProgress || showAssistantWaiting) 1 else 0) + answeredSecrets.size +
    (if (hasHandoffOutgoing) 1 else 0) + (if (showUnanchoredBrowserActivity) 1 else 0) +
    (if (activeNextTurnSuggestion != null) 1 else 0)
  var lastTranscript by readingPosition.transcriptId
  LaunchedEffect(connection.historyTranscriptId) {
    val transcript = connection.historyTranscriptId ?: return@LaunchedEffect
    if (lastTranscript != null && lastTranscript != transcript) {
      positionedAtLatest = false
      followBottom = true
      userScrolledTowardLatest = false
    }
    lastTranscript = transcript
  }
  var observedSendSequence by remember(readingPosition) { mutableStateOf(connection.chatSendSequence) }
  LaunchedEffect(connection.chatSendSequence) {
    if (connection.chatSendSequence != observedSendSequence &&
      connection.chatSendMessageId != null) {
      olderAnchor = null
      followBottom = true
      userScrolledTowardLatest = false
    }
    observedSendSequence = connection.chatSendSequence
  }
  fun latestIsVisible(gap: Int): Boolean {
    val layout = messageListState.layoutInfo
    val marker = layout.visibleItemsInfo.lastOrNull { it.key == "assistant-latest" } ?: return false
    return marker.offset + marker.size <= layout.viewportEndOffset - bottomChromePx + gap
  }
  val latestVisible by remember(messageListState, bottomChromePx, latestLabelGapPx) {
    derivedStateOf { latestIsVisible(latestLabelGapPx) }
  }
  val showJumpBottom = positionedAtLatest && !followBottom && !latestVisible && userScrolledTowardLatest
  val jumpScope = rememberCoroutineScope()
  var jumpJob by remember(messageListState) { mutableStateOf<Job?>(null) }
  DisposableEffect(messageListState) {
    onDispose { jumpJob?.cancel() }
  }
  val messageScrollDirection = remember(readingPosition) {
    object : NestedScrollConnection {
      override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
        if (source == NestedScrollSource.UserInput && available.y != 0f) {
          jumpJob?.cancel()
          olderAnchor = null
          followBottom = false
          positionedAtLatest = true
          waitingForUserScrollEnd = true
          userScrolledTowardLatest = available.y < 0f
        }
        return Offset.Zero
      }
    }
  }
  LaunchedEffect(readingPosition, bottomChromePx) {
    snapshotFlow { messageListState.isScrollInProgress || messageDragged }.collect { scrolling ->
      if (!scrolling && waitingForUserScrollEnd) {
        waitingForUserScrollEnd = false
        if (userScrolledTowardLatest && latestIsVisible(latestLabelGapPx)) {
          followBottom = true
          userScrolledTowardLatest = false
        }
      }
    }
  }
  LaunchedEffect(connection.historyLoadingOlder, displayMessages.firstOrNull()?.renderId) {
    val saved = olderAnchor ?: return@LaunchedEffect
    if (connection.historyLoadingOlder) return@LaunchedEffect
    val index = displayMessages.indexOfFirst { it.renderId == saved.first }
    if (index >= 0) messageListState.requestScrollToItem(leadingRows + index, -saved.second)
    olderAnchor = null
  }
  fun isSettledAtBottom(): Boolean {
    val layout = messageListState.layoutInfo
    if (layout.viewportSize.height <= 0 || layout.totalItemsCount == 0) return false
    return latestIsVisible(1) || (!messageListState.canScrollForward && layout.visibleItemsInfo.isNotEmpty())
  }
  suspend fun scrollMessagesToBottom(force: Boolean = false) {
    if (jumpJob != null || waitingForUserScrollEnd || olderAnchor != null ||
      (positionedAtLatest && !followBottom && !force)) {
      if (!positionedAtLatest && messageListState.layoutInfo.totalItemsCount > 0) {
        positionedAtLatest = true
      }
      return
    }
    val layout = messageListState.layoutInfo
    if (layout.viewportSize.height <= 0 || layout.totalItemsCount <= 0) return
    val targetIndex = latestRowIndex.coerceIn(0, layout.totalItemsCount - 1)
    if (!latestIsVisible(1) || force) {
      val bottomOffset = (layout.viewportEndOffset - bottomChromePx - latestMarkerPx).coerceAtLeast(0)
      if (!positionedAtLatest) {
        // Commit the initial jump before revealing the timeline so frame 1 at index 0 never flashes.
        messageListState.scrollToItem(targetIndex, -bottomOffset)
        if (!isSettledAtBottom()) {
          val updated = messageListState.layoutInfo
          val retryOffset = (updated.viewportEndOffset - bottomChromePx - latestMarkerPx).coerceAtLeast(0)
          if (updated.totalItemsCount > 0) {
            messageListState.scrollToItem(latestRowIndex.coerceIn(0, updated.totalItemsCount - 1), -retryOffset)
          }
        }
      } else {
        messageListState.requestScrollToItem(targetIndex, -bottomOffset)
      }
    }
    positionedAtLatest = true
    followBottom = true
    userScrolledTowardLatest = false
  }
  LaunchedEffect(readingPosition, generatedMedia, latestRowIndex, bottomChromePx) {
    snapshotFlow {
      val latest = latestConnection
      val layout = messageListState.layoutInfo
      listOf(latest.messages.lastOrNull(), latest.liveMessages.lastOrNull(), latest.activeRunId,
        latest.historyLoading, latest.historyLoadingOlder, latest.optimisticText, latest.queuedInputs.size,
        generatedMedia.items.isNotEmpty(),
        layout.totalItemsCount, layout.viewportSize.height, layout.beforeContentPadding,
        timelineTailHeight, followBottom, waitingForUserScrollEnd)
    }.conflate().collect {
      // Layout info can change during a LazyColumn measure. Only the initial scroll forces a remeasure.
      if (!positionedAtLatest) withFrameNanos { }
      val latest = latestConnection
      val layout = messageListState.layoutInfo
      if (!latest.historyLoading && !latest.historyLoadingOlder && layout.totalItemsCount > 0) {
        scrollMessagesToBottom()
      }
    }
  }
  LaunchedEffect(scrollToTopRevision) {
    if (scrollToTopRevision > 0 && displayMessages.isNotEmpty()) {
      val layout = messageListState.layoutInfo
      if (latestRowIndex < layout.totalItemsCount) {
        val bottomOffset = (layout.viewportEndOffset - bottomChromePx - latestMarkerPx).coerceAtLeast(0)
        messageListState.animateScrollToItem(latestRowIndex, -bottomOffset)
        followBottom = true
        userScrolledTowardLatest = false
        positionedAtLatest = true
      }
    }
  }
  val statusIssue = when {
    connection.chatError -> R.string.chat_load_error
    connection.contextError && connection.taskScopeLoading -> R.string.assistant_task_scope_error
    connection.runError -> R.string.assistant_run_error
    connection.stopError -> R.string.assistant_stop_error
    connection.agentError -> R.string.assistant_agent_error
    connection.modelError -> R.string.assistant_model_error
    else -> null
  }
  val retryStatus: () -> Unit = when (statusIssue) {
    R.string.assistant_task_scope_error -> onReloadContext
    R.string.assistant_agent_error -> onReloadAgents
    R.string.assistant_model_error -> onReloadModels
    else -> { { connection.selectedConversationId?.let(onRetryConversation) } }
  }
  val chatTopInset = WindowInsets.safeDrawing.asPaddingValues().calculateTopPadding()
  val scopedHeader = isAutomationSetupRoute || connection.automationConfigurationChat
  val taskHeader = isTaskChatRoute || isTaskChat(connection)
  var headerHeightPx by remember(scopedHeader, taskHeader, isAssistantChat) { mutableIntStateOf(0) }
  val headerClearance = if (headerHeightPx > 0) with(LocalDensity.current) { headerHeightPx.toDp() }
    else chatTopInset + if (isAssistantChat) 110.dp else 72.dp
  val topClearancePx = with(LocalDensity.current) { headerClearance.toPx() }
  val bottomClearancePx = with(LocalDensity.current) { bottomChromeHeight.toPx() }
  val showStickyMusic = musicPlaying && activeMusic?.conversationId == selectedMessageConversationId &&
    generatedMedia.items.any { it.kind == GeneratedMediaKind.Music && it.id == activeMusic?.id } &&
    chatContentBounds?.let { viewport ->
      musicCardBounds?.let { card ->
        card.height <= 0 || card.bottom <= viewport.top + topClearancePx || card.top >= viewport.bottom - bottomClearancePx
      } ?: true
    } == true
  var stickyMusicHeightPx by remember { mutableIntStateOf(0) }
  var stickyBrowserHeightPx by remember { mutableIntStateOf(0) }
  val showStickyBrowser = showLiveBrowserActivity &&
    chatContentBounds?.let { viewport ->
      browserCardBounds?.let { card ->
        card.height <= 0 || card.bottom <= viewport.top + topClearancePx + 8f || card.top >= viewport.bottom - bottomClearancePx - 8f
      } ?: true
    } == true
  LaunchedEffect(showStickyBrowser) {
    if (!showStickyBrowser) stickyBrowserHeightPx = 0
  }
  val stickyTopExtra = (if (showStickyMusic) with(density) { stickyMusicHeightPx.toDp() } + 4.dp else 0.dp) +
    (if (showStickyBrowser) with(density) { stickyBrowserHeightPx.toDp() } + 4.dp else 0.dp)
  val timelineHeaderClearance = headerClearance + stickyTopExtra
  val chatStarters = LocalChatStartersController.current
  val starterState = chatStarters?.state?.collectAsState()?.value ?: ChatStartersUiState()
  val starterGatewayId = connection.profile?.gatewayId?.takeIf(String::isNotBlank)
  val starterLocale = if (modelLanguage == "zh") "zh" else "en"
  val starterProjectId = connection.context?.project?.id?.takeIf(String::isNotBlank)
    ?: connection.projectChatOriginId?.takeIf(String::isNotBlank)
  val isEmptyForWelcome = !connection.historyLoading && displayMessages.isEmpty() && generatedCards.isEmpty() &&
    answeredSecrets.isEmpty() && !connection.chatError &&
    connection.historyBefore == null && connection.activeRunId == null &&
    connection.liveText.isBlank() && connection.optimisticText.isBlank() && !showStagedProgress
  val isStarterEligible = chatStarters != null && starterGatewayId != null &&
    !isTaskChat(connection) && !connection.automationConfigurationChat
  LaunchedEffect(isStarterEligible, starterGatewayId, starterProjectId, starterLocale, connection.selectedConversationId) {
    if (isStarterEligible) {
      chatStarters.ensureLoaded(starterGatewayId, starterLocale, starterProjectId)
    }
  }
  LaunchedEffect(connection.selectedConversationId, isEmptyForWelcome) {
    if (!isEmptyForWelcome) {
      chatStarters?.collapse()
    }
  }
  Box(modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).padding(insets)
    .onGloballyPositioned { if (it.isAttached) chatContentBounds = it.boundsInWindow() }
    .pointerInput(focusManager, keyboardController) {
      awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        while (true) {
          val event = awaitPointerEvent(PointerEventPass.Final)
          if (event.changes.size != 1) break
          val change = event.changes.single()
          if (change.id != down.id || (change.position - down.position).getDistance() > viewConfiguration.touchSlop) break
          if (!change.pressed) {
            if (change.uptimeMillis - down.uptimeMillis < viewConfiguration.longPressTimeoutMillis) {
              focusManager.clearFocus(force = true)
              keyboardController?.hide()
            }
            break
          }
        }
      }
    }.testTag("assistant-content-area")) {
  Column(modifier = Modifier.fillMaxSize().then(sidebarGesture)
    .padding(start = 16.dp, end = 16.dp, bottom = 16.dp),
    verticalArrangement = Arrangement.spacedBy(12.dp)) {
    if (connection.selectedConversationId == null) {
      Spacer(Modifier.height(headerClearance))
      if (connection.me.agentCreating || connection.restoringHomeChat) BrandLoadingPanel()
      else if (connection.me.agentError) {
        Text(stringResource(R.string.assistant_open_error), color = MaterialTheme.colorScheme.onSurfaceVariant)
        TextButton(onClick = onRetryHomeChat) { Text(stringResource(R.string.progress_refresh)) }
      }
      else Text(stringResource(R.string.assistant_choose_conversation), style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant)
    } else {
      if (statusIssue != null) Row(modifier = Modifier.fillMaxWidth().padding(top = timelineHeaderClearance),
        horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(stringResource(statusIssue), modifier = Modifier.weight(1f),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 3)
        TextButton(onClick = retryStatus, modifier = Modifier.testTag("assistant-status-retry")) {
          Text(stringResource(R.string.progress_refresh))
        }
      }
      if (reader.state.error.isNotEmpty()) ComposerFeedback(
        stringResource(R.string.assistant_speech_error), reader::dismissError,
        Modifier.padding(top = if (statusIssue == null) timelineHeaderClearance else 0.dp)
          .testTag("assistant-read-aloud-error"), scopeKey = reader)
      val topBannerActive = statusIssue != null || reader.state.error.isNotEmpty()
      val contentTopClearance = if (topBannerActive) 0.dp else timelineHeaderClearance
      if (connection.historyLoading && displayMessages.isEmpty()) {
        Box(modifier = Modifier.weight(1f).padding(top = contentTopClearance)) { AssistantHistorySkeleton() }
      } else if (!connection.historyLoading && displayMessages.isEmpty() && generatedCards.isEmpty() &&
        answeredSecrets.isEmpty() && !connection.chatError &&
        connection.historyBefore == null && connection.activeRunId == null &&
        connection.liveText.isBlank() && connection.optimisticText.isBlank() && !showStagedProgress) {
        BoxWithConstraints(modifier = Modifier.weight(1f).fillMaxWidth()
          .padding(top = contentTopClearance, bottom = bottomChromeHeight).testTag("assistant-welcome-viewport")) {
          val viewportMaxHeight = maxHeight
          Column(modifier = Modifier.fillMaxSize()) {
            if (!isAssistantChat && connection.handoffFrom != null) {
              val handoffFrom = connection.handoffFrom
              val sourceAgent = connection.agents.firstOrNull { it.id == handoffFrom.agentId }
              val sourceLabel = sourceAgent?.let { agentDisplayName(it) }
                ?: handoffFrom.agentName?.takeIf(String::isNotBlank)
                ?: handoffFrom.agentId
              val isZh = modelLanguage == "zh"
              val headingText = when {
                handoffFrom.selectedCount > 0 -> if (isZh) "已承接来自 $sourceLabel 的 ${handoffFrom.selectedCount} 条上下文"
                  else "Carried ${handoffFrom.selectedCount} turns from $sourceLabel"
                !handoffFrom.name.isNullOrBlank() -> if (isZh) "承接自 $sourceLabel · ${handoffFrom.name}"
                  else "Context carried over from $sourceLabel · ${handoffFrom.name}"
                else -> if (isZh) "承接自 $sourceLabel 的对话上下文"
                  else "Context carried over from $sourceLabel"
              }
              Surface(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).testTag("assistant-handoff-incoming"),
                shape = themedCorners(12),
                color = LocalChatColors.current.card,
              ) {
                Column(
                  modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                  verticalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                  Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                  ) {
                    Text(
                      headingText,
                      style = MaterialTheme.typography.labelLarge,
                      color = MaterialTheme.colorScheme.onSurface,
                      maxLines = 2,
                      overflow = TextOverflow.Ellipsis,
                      modifier = Modifier.weight(1f),
                    )
                    TextButton(
                      onClick = {
                        onOpenMessageTarget(ConversationTarget(
                          kind = "session",
                          id = handoffFrom.conversationId,
                          title = handoffFrom.name ?: sourceLabel,
                        ))
                      },
                      modifier = Modifier.testTag("assistant-handoff-open-source"),
                    ) {
                      Text(if (isZh) "查看原对话" else "Original chat", style = MaterialTheme.typography.labelMedium)
                    }
                  }
                  handoffFrom.contextPreview?.takeIf(String::isNotBlank)?.let { preview ->
                    Text(
                      preview,
                      style = MaterialTheme.typography.bodySmall,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                      maxLines = 2,
                      overflow = TextOverflow.Ellipsis,
                    )
                  }
                }
              }
            }
            Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
          if (connection.automationConfigurationChat) AutomationConfigurationWelcome()
          else if (isStarterEligible) {
            val activeProjectTitle = connection.context?.project?.title?.takeIf(String::isNotBlank)
              ?: connection.projectWelcome?.projectName?.takeIf(String::isNotBlank)
            ChatStarterWelcomeView(
              viewportHeight = viewportMaxHeight,
              state = starterState,
              isZh = modelLanguage == "zh",
              projectTitle = activeProjectTitle,
              composerHasText = composerHasText,
              composerFocused = composerFocused,
              onExpandDeck = {
                focusManager.clearFocus(force = true)
                keyboardController?.hide()
                chatStarters.expand()
              },
            )
          } else {
            val activeAgentId = connection.selectedAgentId.ifBlank { selected?.agentId.orEmpty().ifBlank { connection.defaultAgentId } }
            val activeAgent = connection.agents.firstOrNull { it.id == activeAgentId }
            val activeAgentName = activeAgent?.let { agentDisplayName(it) } ?: activeAgentId.ifBlank { "Main" }
            val activeModel = connection.models.firstOrNull { it.id == connection.selectedModelId }
            val activeFastTier = activeModel?.fastServiceTier()
            val activeFastEnabled = activeFastTier != null && connection.serviceTier.isNotBlank() &&
              connection.serviceTier != "default" &&
              (connection.serviceTier == activeFastTier.id || activeModel.serviceTiers.any { it.id == connection.serviceTier })
            val activeModelSubtitle = chatModelSubtitle(
              modelName = activeModel?.localizedName(modelLanguage) ?: connection.selectedModelId.substringAfterLast('/'),
              thinkingMode = activeModel?.thinkingMode,
              thinkingLevel = connection.thinkingLevel,
              isFastEnabled = activeFastEnabled,
              isZh = modelLanguage == "zh",
            )
            val activeProjectTitle = connection.context?.project?.title?.takeIf(String::isNotBlank)
              ?: connection.projectWelcome?.projectName?.takeIf(String::isNotBlank)
            val isStandaloneDraft = selected?.isLocalDraft == true && !isAssistantChat &&
              !isTaskChat(connection) && connection.projectWelcome == null
            AssistantWelcome(viewportMaxHeight, if (connection.contextLoading || isAssistantChat) null else
              taskRecommendation(connection.taskWelcome) ?: projectRecommendation(connection.projectWelcome),
              assistantName = connection.me.agent?.displayName.takeIf { isAssistantChat },
              standaloneDraft = isStandaloneDraft,
              showQuickSetup = !isAssistantChat && !isTaskChat(connection) && !connection.automationConfigurationChat,
              agentAvatar = connection.agentAvatars[activeAgentId],
              agentAvatarRef = activeAgent?.avatar.orEmpty(),
              agentId = activeAgentId,
              agentName = activeAgentName,
              modelLabel = activeModelSubtitle,
              projectTitle = activeProjectTitle,
              isZh = modelLanguage == "zh",
              onSelectAgent = { onAgentPickerOpenChange(true) },
              onSelectModel = { modelQuery = ""; modelPickerOpen = true; onReloadModels() },
              onSelectProject = {
                contextInitialMode = "projects"
                contextOpen = true
                onLoadContextPanel("projects", "", "")
              }) { prompt ->
              onActionsOpenChange(false)
              onComposerValueChange(TextFieldValue(prompt, selection = TextRange(prompt.length)))
              onFocusDraft()
            }
          }
            }
          }
        }
      } else {
        val timelineMotionAllowed = rememberMotionAllowed()
        val timelineRevealed = positionedAtLatest || connection.messages.isEmpty()
        val timelineAlpha by animateFloatAsState(
          targetValue = if (timelineRevealed) 1f else 0f,
          animationSpec = if (timelineRevealed) {
            tween(
              durationMillis = xopcMotionDuration(XopcMotionTokens.MicroMs, timelineMotionAllowed),
              easing = XopcMotionTokens.StandardEasing,
            )
          } else {
            snap()
          },
          label = "chat-timeline-reveal",
        )
        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
          val effectiveTimelineHeaderClearance = if (topBannerActive) 0.dp else timelineHeaderClearance
          LazyColumn(modifier = Modifier.fillMaxSize().graphicsLayer { alpha = timelineAlpha }.testTag("assistant-message-list")
            .nestedScroll(messageScrollDirection),
            state = messageListState,
            contentPadding = ChatMessagePadding(bottomChromeInsets, effectiveTimelineHeaderClearance, bottomGap),
            verticalArrangement = Arrangement.spacedBy(16.dp, Alignment.Top)) {
        if (!isAssistantChat && connection.handoffFrom != null) {
          val handoffFrom = connection.handoffFrom
          item(key = "assistant-handoff-incoming") {
            val sourceAgent = connection.agents.firstOrNull { it.id == handoffFrom.agentId }
            val sourceLabel = sourceAgent?.let { agentDisplayName(it) }
              ?: handoffFrom.agentName?.takeIf(String::isNotBlank)
              ?: handoffFrom.agentId
            val isZh = modelLanguage == "zh"
            val summaryText = if (!handoffFrom.name.isNullOrBlank()) {
              if (isZh) "承接自 $sourceLabel · ${handoffFrom.name}" else "Context carried over from $sourceLabel · ${handoffFrom.name}"
            } else {
              if (isZh) "承接自 $sourceLabel 的对话上下文" else "Context carried over from $sourceLabel"
            }
            Surface(
              modifier = Modifier.fillMaxWidth().testTag("assistant-handoff-incoming"),
              shape = themedCorners(12),
              color = LocalChatColors.current.card,
            ) {
              Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                Text(
                  summaryText,
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  maxLines = 2,
                  overflow = TextOverflow.Ellipsis,
                  modifier = Modifier.weight(1f),
                )
                TextButton(
                  onClick = {
                    onOpenMessageTarget(ConversationTarget(
                      kind = "session",
                      id = handoffFrom.conversationId,
                      title = handoffFrom.name ?: sourceLabel,
                    ))
                  },
                  modifier = Modifier.testTag("assistant-handoff-open-source"),
                ) {
                  Text(if (isZh) "查看原对话" else "Original chat", style = MaterialTheme.typography.labelMedium)
                }
              }
            }
          }
        }
        if (connection.historyBefore != null) item(key = "assistant-older") {
          Box(modifier = Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
            if (connection.historyLoadingOlder) BrandLoadingIndicator(extent = 20.dp)
            else TextButton(onClick = {
              val visible = messageListState.layoutInfo.visibleItemsInfo.firstOrNull { item ->
                displayMessages.any { it.renderId == item.key }
              }
              olderAnchor = (visible?.key as? String)?.let { it to visible.offset }
              followBottom = false
              userScrolledTowardLatest = false
              onLoadOlderHistory()
            }, modifier = Modifier.testTag("assistant-load-older")) {
              Text(stringResource(if (connection.historyOlderError) R.string.assistant_older_retry
                else R.string.assistant_older_messages))
            }
          }
        }
        val latestMessageId = displayMessages.lastOrNull {
          it.role == "user" || it.role == "assistant"
        }?.id
        itemsIndexed(displayMessages, key = { _, message -> message.renderId }) { index, message ->
          val isLive = message.sourceIds.any(liveMessageIds::contains)
          val timeSeparator = ChatTimeFormatter.separatorLabel(index, timestampNowMs, locale, is24Hour = is24HourFormat) {
            displayMessages[it].timestampMs
          }
          val tailMeasurement = if (message.renderId == displayMessages.lastOrNull()?.renderId) {
            Modifier.onSizeChanged { timelineTailHeight = it.height }
          } else Modifier
          Column(tailMeasurement.then(if (isLive) Modifier.testTag("assistant-live-output") else Modifier)) {
          if (timeSeparator != null) {
            ChatTimeSeparator(
              label = timeSeparator,
              messageId = message.id,
              topPadding = if (index == 0) 0.dp else 4.dp,
            )
          }
          ChatMessageCard(message, onReading = {
            followBottom = false
            userScrolledTowardLatest = false
          },
            streaming = followBottom && connection.activeRunId != null && isLive,
            actionsEnabled = message.id in historyMessageIds ||
              (connection.activeRunId != null && message.role == "assistant" && message.turnId == connection.activeRunId),
            onMore = {
              selectingMessageId = null
              messageActionsId = message.id
            },
            selectingText = selectingMessageId == message.id,
            onEndSelection = { if (selectingMessageId == message.id) selectingMessageId = null },
            onDismissMenu = { messageActionsId = null },
            menuContent = messageActionsId?.takeIf { it == message.id }
              ?.let { id -> displayMessages.firstOrNull { it.id == id } }?.let { actionsMessage ->
              {
                val canStopThisRun = connection.activeRunId != null && actionsMessage.role == "assistant" &&
                  actionsMessage.turnId == connection.activeRunId
                if (canStopThisRun) {
                  MessageMenuItem(
                    if (connection.stoppingRun) R.string.assistant_stopping else R.string.assistant_stop,
                    R.drawable.action_close,
                    "stop-run",
                    enabled = !connection.stoppingRun,
                  ) {
                    messageActionsId = null
                    onStopRun()
                  }
                }
                val isPersistedMessage = actionsMessage.id in historyMessageIds
                val hasText = isPersistedMessage && actionsMessage.text.isNotBlank()
                val codeText = remember(actionsMessage.text) { if (isPersistedMessage) extractMarkdownCodeBlocks(actionsMessage.text) else "" }
                if (hasText) {
                  MessageMenuItem(R.string.assistant_copy, R.drawable.message_copy, "copy") {
                    messageActionsId = null
                    onCopyMessageText(actionsMessage.text)
                  }
                  MessageMenuItem(R.string.assistant_select_text, R.drawable.message_select_text, "select-text") {
                    messageActionsId = null
                    selectingMessageId = actionsMessage.id
                  }
                  if (onAskInSideChat != null && actionsMessage.role == "assistant") {
                    MessageMenuItem(R.string.side_chat_ask_action, R.drawable.chat_dock_conversations, "side-chat") {
                      messageActionsId = null
                      onAskInSideChat(actionsMessage.text, actionsMessage.id)
                    }
                  }
                }
                if (isPersistedMessage && actionsMessage.role == "assistant") {
                  val assistantIndex = connection.messages.indexOfFirst { it.id == actionsMessage.id }
                  val source = connection.messages.take(assistantIndex.coerceAtLeast(0)).lastOrNull { it.role == "user" }
                  if (source != null && source.text.isNotBlank() && !source.hasNonTextContent) {
                    MessageMenuItem(R.string.assistant_regenerate, R.drawable.action_refresh, "regenerate",
                      enabled = connection.activeRunId == null && !connection.sending && connection.pendingInput == null &&
                        connection.realtimeStatus == "connected") {
                      if (onRegenerateMessage(actionsMessage.id)) messageActionsId = null
                    }
                  }
                  if (hasText && actionsMessage.media.none { it.mimeType.startsWith("audio/") }) {
                    val phase = if (reader.state.sourceId == actionsMessage.id) reader.state.phase else "idle"
                    val label = when (phase) {
                      "playing" -> R.string.assistant_pause
                      "paused" -> R.string.assistant_resume
                      else -> R.string.assistant_read_aloud
                    }
                    MessageMenuItem(label, if (phase == "playing") R.drawable.message_pause else R.drawable.action_speaker,
                      "read-aloud", enabled = reader.state.phase != "loading") {
                      messageActionsId = null
                      if (phase == "playing" || phase == "paused") reader.toggle()
                      else speechChat?.let { chat ->
                        generatedMedia.presentedVideo = null
                        reader.showConversation(chat, speechReplies, speechLanguage, !voiceBusy, speechRowIds)
                        reader.readFrom(chat, ChatSpeechReply(actionsMessage.id, actionsMessage.text))
                      }
                    }
                  }
                  if (hasText) {
                    MessageMenuItem(R.string.conversations_share, R.drawable.message_share, "share") {
                      messageActionsId = null
                      shareMessageText(context, actionsMessage.text)
                    }
                    MessageMenuItem(R.string.assistant_save_note, R.drawable.message_bookmark, "save-note",
                      enabled = connection.savingMessageNoteId == null) {
                      messageActionsId = null
                      onSaveMessageAsNote(actionsMessage.id)
                    }
                  }
                  MessageMenuItem(R.string.assistant_message_detail, R.drawable.tab_notes, "detail") {
                    messageActionsId = null
                    messageDetailId = actionsMessage.id
                  }
                  if (codeText.isNotEmpty()) MessageMenuItem(R.string.assistant_copy_code, R.drawable.message_copy, "copy-code") {
                    messageActionsId = null
                    onCopyMessageText(codeText)
                  }
                }
                if (actionsMessage.role == "user" && hasText && actionsMessage.text.length <= 32_000 &&
                  !actionsMessage.hasNonTextContent) {
                  MessageMenuItem(R.string.assistant_reuse, android.R.drawable.ic_menu_edit, "reuse",
                    enabled = !connection.sending && connection.pendingInput == null &&
                      !connection.attachmentLoading && connection.draftAttachments.isEmpty() && connection.draftRefs.isEmpty()) {
                    if (onReuseMessage(actionsMessage.id)) {
                      messageActionsId = null
                      onActionsOpenChange(false)
                      onFocusDraft()
                    }
                  }
                }
              }
            },
            onOpenTarget = onOpenMessageTarget,
            onOpenPreview = { media, gallery ->
              previewRequest = MessagePreviewRequest(connection.selectedConversationId, media, gallery)
            }, onOpenLink = openLink, onCopy = onCopyMessageText,
            previewEligible = messagePreviewEligible(
              collapseLongMessages = ai.xopc.mobile.theme.LocalChatDisplayPreferences.current.collapseLongMessages,
              messageId = message.id,
              latestMessageId = latestMessageId,
              isPersisted = message.id in historyMessageIds,
            ),
            onViewMore = { messageDetailId = message.id },
            revealAnswer = connection.liveMessages.any { it.answerConfirmed && !it.conversationSurface && it.id in message.sourceIds },
            loadMedia = { media -> onLoadMessageMedia(selectedMessageConversationId, media) },
            loadPlaybackUrl = messageMediaStreaming?.let { access -> { media -> access.playbackUrl(selectedMessageConversationId, media) } },
            chatScheduleState = connection.chatScheduleState,
            chatScheduleBusy = connection.chatScheduleBusy,
            onActivateScheduleDraft = onActivateChatScheduleDraft,
            onCancelScheduleDraft = onCancelChatScheduleDraft,
            onEditScheduleProposal = { prefill ->
              onOpenScheduleSheet(
                ChatScheduleSheetRequest(
                  conversationId = selectedMessageConversationId,
                  initialTab = "setup",
                  prefill = prefill,
                ),
              )
            })
            if (message.role == "user" && message.id in failedQueuedIds) {
              Row(
                modifier = Modifier.fillMaxWidth().padding(top = 2.dp),
                horizontalArrangement = Arrangement.End,
                verticalAlignment = Alignment.CenterVertically,
              ) {
                Text(
                  stringResource(R.string.assistant_unsent),
                  style = MaterialTheme.typography.labelSmall,
                  color = MaterialTheme.colorScheme.error,
                )
                TextButton(
                  onClick = { onRetryQueuedInput(message.id) },
                  contentPadding = PaddingValues(horizontal = 8.dp, vertical = 0.dp),
                  modifier = Modifier.testTag("message-retry-${message.id}"),
                ) {
                  Text(stringResource(R.string.assistant_retry), style = MaterialTheme.typography.labelSmall)
                }
              }
            }
            if (browserStatus != null && message.renderId == browserActivityAnchor) {
              BrowserActivityCard(
                status = browserStatus,
                onOpen = browserOpenAction,
                onTakeover = browserTakeoverAction,
                onStopTask = browserStopTaskAction,
                modifier = Modifier.padding(top = 8.dp),
                onHandback = browserHandbackAction,
                onBoundsChanged = { browserCardBounds = it },
              )
            }
            generatedCards[message.renderId]?.let { cards ->
              GeneratedMediaRows(
                cards, generatedMedia.submitting || mediaRunActive, generatedMedia.failedDraftId,
                playGeneratedMedia, confirmGeneratedMedia, selectedMessageConversationId, activeMusic, openGeneratedMedia,
                loadMedia = { media -> onLoadMessageMedia(selectedMessageConversationId, media) },
                onOpenImage = { media, gallery ->
                  previewRequest = MessagePreviewRequest(connection.selectedConversationId, media, gallery)
                },
              ) { musicCardBounds = it }
            }
          }
        }
        generatedCards[""]?.let { cards ->
          item(key = "generated-media-unanchored") {
            GeneratedMediaRows(
              cards, generatedMedia.submitting || mediaRunActive, generatedMedia.failedDraftId,
              playGeneratedMedia, confirmGeneratedMedia, selectedMessageConversationId, activeMusic, openGeneratedMedia,
              loadMedia = { media -> onLoadMessageMedia(selectedMessageConversationId, media) },
              onOpenImage = { media, gallery ->
                previewRequest = MessagePreviewRequest(connection.selectedConversationId, media, gallery)
              },
            ) { musicCardBounds = it }
          }
        }
        if (browserStatus != null && showUnanchoredBrowserActivity) item(key = "assistant-browser-activity") {
          BrowserActivityCard(
            status = browserStatus,
            onOpen = browserOpenAction,
            onTakeover = browserTakeoverAction,
            onStopTask = browserStopTaskAction,
            onHandback = browserHandbackAction,
            onBoundsChanged = { browserCardBounds = it },
          )
        }
        if (showStagedProgress || showAssistantWaiting) {
          item(key = "assistant-waiting") {
            val activeAgent = connection.agents.firstOrNull { it.id == connection.selectedAgentId }
            val activeAgentId = activeAgent?.id ?: connection.selectedAgentId
            val activeAgentName = activeAgent?.let { agentDisplayName(it) } ?: activeAgentId
            val activeAssistantAppearance = connection.me.agent?.appearance ?: "loopi"
            LiveExecutionStatusBar(
              isAssistantChat = isAssistantChat,
              progress = connection.runProgress,
              connected = connection.realtimeStatus == "connected",
              paused = !isAssistantChat && (connection.clarification != null || connection.activeSecretRequest != null),
              assistantAvatar = connection.me.agentAvatar,
              assistantAppearance = activeAssistantAppearance,
              agentAvatar = connection.agentAvatars[activeAgentId],
              agentAvatarReference = activeAgent?.avatar.orEmpty(),
              agentId = activeAgentId,
              agentDisplayName = activeAgentName,
              stoppingRun = connection.stoppingRun,
              onStopRun = if (connection.activeRunId != null) onStopRun else null,
            )
          }
        }
        items(answeredSecrets, key = { "secret-request-${it.requestId}" }) { secretRequest ->
          SecretRequestCard(
            request = secretRequest,
            submitting = false,
            error = null,
            onRespond = { _, _ -> false },
            modifier = Modifier.fillMaxWidth(),
          )
        }
        if (!isAssistantChat && connection.handoffs.isNotEmpty()) {
          val latestHandoff = connection.handoffs.last()
          item(key = "assistant-handoff-outgoing") {
            val targetAgent = connection.agents.firstOrNull { it.id == latestHandoff.targetAgentId }
            val targetLabel = targetAgent?.let { agentDisplayName(it) }
              ?: latestHandoff.targetAgentName?.takeIf(String::isNotBlank)
              ?: latestHandoff.targetAgentId
            val isZh = modelLanguage == "zh"
            Surface(
              modifier = Modifier.fillMaxWidth().testTag("assistant-handoff-outgoing"),
              shape = themedCorners(12),
              color = LocalChatColors.current.card,
            ) {
              Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                Text(
                  if (isZh) "已携上下文转交至 $targetLabel 继续推进" else "Continued with $targetLabel in a linked session",
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  maxLines = 2,
                  overflow = TextOverflow.Ellipsis,
                  modifier = Modifier.weight(1f),
                )
                TextButton(
                  onClick = {
                    onOpenMessageTarget(ConversationTarget(
                      kind = "session",
                      id = latestHandoff.conversationId,
                      title = targetLabel,
                    ))
                  },
                  modifier = Modifier.testTag("assistant-handoff-open-target"),
                ) {
                  Text(if (isZh) "打开会话" else "Open session", style = MaterialTheme.typography.labelMedium)
                }
              }
            }
          }
        }
        activeNextTurnSuggestion?.let { suggestion ->
          item(key = "assistant-next-turn-suggestion") {
            val sendLabel = stringResource(R.string.assistant_send_suggestion, suggestion.prompt)
            val sendEnabled = !connection.sending && !connection.attachmentLoading &&
              !connection.taskScopeLoading && connection.draftModelReady &&
              connection.realtimeStatus == "connected" &&
              !connection.isConversationDeleting(connection.selectedConversationId)
            Row(modifier = Modifier.fillMaxWidth()) {
              Surface(
                onClick = {
                  focusManager.clearFocus(force = true)
                  keyboardController?.hide()
                  onSendSuggestion(suggestion.id)
                },
                enabled = sendEnabled,
                shape = themedCorners(16),
                color = LocalChatColors.current.card,
                modifier = Modifier
                  .widthIn(max = 320.dp)
                  .heightIn(min = 44.dp)
                  .semantics { contentDescription = sendLabel }
                  .testTag("assistant-next-turn-suggestion"),
              ) {
                Row(
                  modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                  Text(
                    suggestion.prompt,
                    modifier = Modifier.weight(1f, fill = false).clearAndSetSemantics {},
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                  )
                  Text(
                    "↗",
                    modifier = Modifier.clearAndSetSemantics {},
                    style = MaterialTheme.typography.labelLarge,
                    color = MaterialTheme.colorScheme.primary,
                  )
                }
              }
            }
          }
        }
        item(key = "assistant-latest") { Spacer(Modifier.height(1.dp)) }
      }
          if (timelineAlpha < 1f) {
            Box(modifier = Modifier.fillMaxSize().padding(top = headerClearance).graphicsLayer { alpha = 1f - timelineAlpha }) {
              AssistantHistorySkeleton()
            }
          }
        }
      }
    }
  }
    if (showStickyMusic && activeMusic != null) {
      MusicMiniPlayer(activeMusic, onExpandMusic,
        Modifier.align(Alignment.TopCenter).padding(top = headerClearance + 4.dp, start = 12.dp, end = 12.dp)
          .onSizeChanged { stickyMusicHeightPx = it.height }, sticky = true)
    }
    if (showStickyBrowser) {
      val stickyStatus = browserStatus
      if (stickyStatus != null) {
      val stickyBrowserTop = headerClearance + 4.dp +
        if (showStickyMusic) with(density) { stickyMusicHeightPx.toDp() } + 4.dp else 0.dp
      FloatingBrowserActivityBar(
        status = stickyStatus,
        onOpen = browserOpenAction,
        onTakeover = browserTakeoverAction,
        onStopTask = browserStopTaskAction,
        modifier = Modifier
          .align(Alignment.TopCenter)
          .padding(top = stickyBrowserTop, start = 12.dp, end = 12.dp)
          .onSizeChanged { stickyBrowserHeightPx = it.height },
        onHandback = browserHandbackAction,
      )
      }
    }
    val canvas = MaterialTheme.colorScheme.background
    Box(Modifier.align(Alignment.TopCenter).fillMaxWidth().height(chatTopInset)
      .background(canvas)
      .testTag("chat-status-bar-background"))
    if (scopedHeader) {
      val headerFill = LocalChatColors.current.card
      Surface(
        color = canvas,
        modifier = Modifier.align(Alignment.TopCenter).fillMaxWidth()
          .onSizeChanged { headerHeightPx = it.height },
      ) {
        Row(Modifier.fillMaxWidth()
          .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top))
          .padding(horizontal = 12.dp, vertical = 8.dp).testTag("chat-floating-header"),
          verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          IconButton(onClick = onCloseAutomationConfiguration,
            modifier = Modifier.size(44.dp).background(headerFill, CircleShape).testTag("automation-configuration-close")) {
            Icon(painterResource(R.drawable.action_chevron_left), stringResource(R.string.progress_back))
          }
          Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            Text(stringResource(R.string.automation_setup_title),
              modifier = Modifier.background(headerFill, themedCorners(16))
                .padding(horizontal = 12.dp, vertical = 8.dp),
              style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
          }
          val scopedBrowserStatus = LocalBrowserPreviewStatus.current
          LocalBrowserPreviewOpen.current?.let { openPreview ->
            BrowserPreviewHeaderButton(
              onClick = openPreview,
              needsUser = scopedBrowserStatus?.status == "needs_user",
              pillColor = headerFill,
              modifier = Modifier.size(44.dp),
            )
          }
          ChatContinuousReadButton(
            state = reader.state,
            enabled = canToggleContinuousRead,
            searchOpen = messageSearchOpen,
            pillColor = headerFill,
            onToggleContinuous = toggleContinuousRead,
            onTogglePlayback = reader::toggle,
            onStopPlayback = { reader.stop() },
          )
        }
      }
    } else if (!taskHeader) {
      val assistant = connection.me.agent?.takeIf { it.state == "ready" &&
        it.conversationId == connection.selectedConversationId }
      val headerAgentId = connection.selectedAgentId.ifBlank { selected?.agentId.orEmpty().ifBlank { connection.defaultAgentId } }
      val headerAgent = connection.agents.firstOrNull { it.id == headerAgentId }
      val headerAgentName = headerAgent?.let { agentDisplayName(it) } ?: headerAgentId.ifBlank { "Main" }
      val selectedModelKey = connection.selectedModelId.trim()
      val headerModel = connection.models.firstOrNull { it.id == selectedModelKey }
        ?: connection.models.filter { selectedModelKey.isNotEmpty() && it.id.endsWith("/$selectedModelKey") }
          .singleOrNull()
      val headerFastTier = headerModel?.fastServiceTier()
      val headerFastEnabled = headerFastTier != null && connection.serviceTier.isNotBlank() &&
        connection.serviceTier != "default" &&
        (connection.serviceTier == headerFastTier.id || headerModel.serviceTiers.any { it.id == connection.serviceTier })
      val headerModelParts = chatModelSubtitleParts(
        modelName = headerModel?.localizedName(modelLanguage) ?: connection.selectedModelId.substringAfterLast('/'),
        thinkingMode = headerModel?.thinkingMode,
        thinkingLevel = connection.thinkingLevel,
        isFastEnabled = headerFastEnabled,
        isZh = modelLanguage == "zh",
      )
      val headerPillColor = floatingPillSurfaceColor(MaterialTheme.colorScheme)
      if (assistant != null) {
        Column(Modifier.align(Alignment.TopCenter).fillMaxWidth()
          .onSizeChanged { headerHeightPx = it.height }
          .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top))
          .padding(horizontal = 12.dp, vertical = 8.dp).testTag("chat-floating-header"),
          horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.spacedBy(6.dp)) {
          Box(Modifier.fillMaxWidth().height(64.dp)) {
            Row(Modifier.align(Alignment.TopStart), horizontalArrangement = Arrangement.spacedBy(3.dp)) {
              if (onCloseProjectChat != null) IconButton(onClick = onCloseProjectChat,
                modifier = Modifier.size(44.dp).background(headerPillColor, CircleShape).testTag("project-chat-close")) {
                Icon(painterResource(R.drawable.action_chevron_left), stringResource(R.string.progress_back))
              }
              if (onBackFromChat != null) IconButton(onClick = onBackFromChat,
                modifier = Modifier.size(44.dp).background(headerPillColor, CircleShape).testTag("session-chat-back")) {
                Icon(painterResource(R.drawable.action_chevron_left), stringResource(R.string.progress_back))
              } else IconButton(onClick = onOpenSidebar,
                modifier = Modifier.size(44.dp).background(headerPillColor, CircleShape).testTag("chat-header-sidebar")) {
                Icon(painterResource(R.drawable.action_menu), stringResource(R.string.chat_open_drawer), Modifier.size(22.dp))
              }
            }
            IconButton(onClick = onOpenAssistantOverview,
              modifier = Modifier.align(Alignment.TopCenter).size(62.dp).background(headerPillColor, CircleShape).semantics {
                contentDescription = assistantOverviewLabel
              }.testTag("chat-assistant-overview")) {
              AssistantAvatar(connection.me.agentAvatar, assistant.appearance, 62.dp,
                active = !messageSearchOpen)
            }
            Row(Modifier.align(Alignment.TopEnd),
              horizontalArrangement = Arrangement.spacedBy(3.dp),
              verticalAlignment = Alignment.CenterVertically) {
              val browserPreviewStatus = LocalBrowserPreviewStatus.current
              LocalBrowserPreviewOpen.current?.let { openPreview ->
                BrowserPreviewHeaderButton(
                  onClick = openPreview,
                  needsUser = browserPreviewStatus?.status == "needs_user",
                  pillColor = headerPillColor,
                  modifier = Modifier.size(44.dp),
                )
              }
              IconButton(onClick = {
                focusManager.clearFocus()
                keyboardController?.hide()
                onStartVoiceCall()
              }, enabled = canStartVoiceCall,
                modifier = Modifier.size(44.dp).background(headerPillColor, CircleShape).testTag("chat-header-voice-call")) {
                Icon(painterResource(R.drawable.action_call),
                  stringResource(R.string.assistant_action_voice_natural), Modifier.size(21.dp))
              }
              ChatContinuousReadButton(
                state = reader.state,
                enabled = canToggleContinuousRead,
                searchOpen = messageSearchOpen,
                pillColor = headerPillColor,
                onToggleContinuous = toggleContinuousRead,
                onTogglePlayback = reader::toggle,
                onStopPlayback = { reader.stop() },
              )
            }
          }
          AssistantChatActivityBar(
            access = assistantOverviewAccess,
            conversationId = assistant.conversationId,
            displayName = assistant.displayName,
            active = !messageSearchOpen && !connection.chatError,
            refreshKey = Pair(connection.activeRunId, connection.messages.size),
            onOpenAttention = { onOpenMessageTarget(ConversationTarget("tasks", "", "")) },
            onOpenTask = onOpenAssistantTask,
          )
        }
      } else {
        Column(Modifier.align(Alignment.TopCenter).fillMaxWidth()
          .onSizeChanged { headerHeightPx = it.height }
          .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top))
          .padding(horizontal = 12.dp, vertical = 8.dp).testTag("chat-floating-header"),
          horizontalAlignment = Alignment.Start) {
          val resolvedTitle = selected?.title?.takeIf { it.isNotBlank() && !selected.isLocalDraft }
            ?: sessionTitleOverride?.takeIf { it.isNotBlank() }
          val headerIdentity = chatHeaderIdentity(
            conversationTitle = resolvedTitle,
            isDraft = selected?.isLocalDraft == true || resolvedTitle == null,
            agentId = headerAgentId,
            defaultAgentId = connection.defaultAgentId,
            agentName = headerAgentName,
            runtimeBadge = headerAgent?.externalRuntimeBadge,
            modelParts = headerModelParts,
            isZh = modelLanguage == "zh",
          )
          ChatHeaderBar(
            leading = {
              Row(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalAlignment = Alignment.CenterVertically) {
                when {
                  onCloseProjectChat != null -> IconButton(onClick = onCloseProjectChat,
                    modifier = Modifier.size(44.dp).background(headerPillColor, CircleShape).testTag("project-chat-close")) {
                    Icon(painterResource(R.drawable.action_chevron_left), stringResource(R.string.progress_back))
                  }
                  onBackFromChat != null -> IconButton(onClick = onBackFromChat,
                    modifier = Modifier.size(44.dp).background(headerPillColor, CircleShape).testTag("session-chat-back")) {
                    Icon(painterResource(R.drawable.action_chevron_left), stringResource(R.string.progress_back))
                  }
                  else -> IconButton(onClick = onOpenSidebar,
                    modifier = Modifier.size(44.dp).background(headerPillColor, CircleShape).testTag("chat-header-sidebar")) {
                    Icon(painterResource(R.drawable.action_menu), stringResource(R.string.chat_open_drawer), Modifier.size(22.dp))
                  }
                }
              }
            },
            center = {
              ChatHeaderIdentityPill(
                identity = headerIdentity,
                avatar = {
                  androidx.compose.runtime.key(connection.selectedConversationId, headerAgentId) {
                    AgentAvatar(connection.agentAvatars[headerAgentId], headerAgent?.avatar.orEmpty(), headerAgentId, 24.dp,
                      active = true, working = connection.activeRunId != null || connection.sending,
                      waiting = connection.clarification != null || connection.activeSecretRequest != null ||
                        connection.runProgress.terminalStatus == "suspended",
                      delivered = connection.runProgress.status in setOf("success", "completed"))
                  }
                },
                onClick = { optionsOpen = true },
              )
            },
            trailing = {
              val browserPreviewStatus = LocalBrowserPreviewStatus.current
              Row(horizontalArrangement = Arrangement.spacedBy(3.dp),
                verticalAlignment = Alignment.CenterVertically) {
                LocalBrowserPreviewOpen.current?.let { openPreview ->
                  BrowserPreviewHeaderButton(
                    onClick = openPreview,
                    needsUser = browserPreviewStatus?.status == "needs_user",
                    pillColor = headerPillColor,
                    modifier = Modifier.size(44.dp),
                  )
                }
                ChatContinuousReadButton(
                  state = reader.state,
                  enabled = canToggleContinuousRead,
                  searchOpen = messageSearchOpen,
                  pillColor = headerPillColor,
                  onToggleContinuous = toggleContinuousRead,
                  onTogglePlayback = reader::toggle,
                  onStopPlayback = { reader.stop() },
                )
              }
            },
          )
        }
      }
    }
  if (taskHeader) taskChrome({ onMessageSearchOpenChange(true) }, { optionsOpen = true }, {
    val taskBrowserStatus = LocalBrowserPreviewStatus.current
    val taskPillColor = floatingPillSurfaceColor(MaterialTheme.colorScheme)
    Row(horizontalArrangement = Arrangement.spacedBy(3.dp), verticalAlignment = Alignment.CenterVertically) {
      LocalBrowserPreviewOpen.current?.let { openPreview ->
        BrowserPreviewHeaderButton(
          onClick = openPreview,
          needsUser = taskBrowserStatus?.status == "needs_user",
          pillColor = taskPillColor,
          modifier = Modifier.size(44.dp),
        )
      }
      ChatContinuousReadButton(
        state = reader.state,
        enabled = canToggleContinuousRead,
        searchOpen = messageSearchOpen,
        pillColor = taskPillColor,
        onToggleContinuous = toggleContinuousRead,
        onTogglePlayback = reader::toggle,
        onStopPlayback = { reader.stop() },
      )
    }
  })
  if (showConnectionWait && connection.clarification == null && connection.activeSecretRequest == null) Box(modifier = Modifier.align(Alignment.BottomCenter)
    .padding(start = 16.dp, end = 16.dp, bottom = bottomChromeHeight + 8.dp)) {
    ConnectionWaitCard(connection.connectionWait, onRefreshConnectionWait, onConnectionWaitAction)
  }
  if (showJumpBottom) {
    val jumpLabel = stringResource(R.string.assistant_jump_bottom)
    val bannerOffset = if (showConnectionWait) 108.dp else 0.dp
    IconButton(onClick = {
      if (jumpJob == null && !waitingForUserScrollEnd) {
        userScrolledTowardLatest = false
        val job = jumpScope.launch(start = CoroutineStart.LAZY) {
          try {
            val layout = messageListState.layoutInfo
            val bottomOffset = (layout.viewportEndOffset - bottomChromePx - latestMarkerPx).coerceAtLeast(0)
            messageListState.animateScrollToItem(latestRowIndex, -bottomOffset)
            followBottom = true
          } finally {
            jumpJob = null
          }
          scrollMessagesToBottom(force = true)
        }
        jumpJob = job
        job.start()
      }
    }, modifier = Modifier.align(Alignment.BottomCenter)
      .padding(bottom = bottomChromeHeight + if (bannerOffset > 0.dp) bannerOffset else 4.dp)
      .size(44.dp)
      .semantics { contentDescription = jumpLabel }.testTag("assistant-jump-bottom")) {
      Box(modifier = Modifier.size(36.dp)
        .background(MaterialTheme.colorScheme.surfaceContainerHigh, CircleShape),
        contentAlignment = Alignment.Center) {
        if (connection.activeRunId != null || connection.sending)
          BrandLoadingIndicator(extent = 20.dp, compact = true,
            modifier = Modifier.testTag("assistant-jump-working"))
        else ActionIcon(R.drawable.action_arrow_down,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.testTag("assistant-jump-arrow"))
      }
    }
  }
  if (isStarterEligible && isEmptyForWelcome) {
    ChatStarterDeckOverlay(
      state = starterState,
      topInset = chatTopInset,
      bottomClearance = bottomChromeHeight,
      isZh = modelLanguage == "zh",
      onCollapse = { chatStarters.collapse() },
      onReturnToExpanded = {
        starterState.focusedCard?.prefillPrompt?.let(onClearUnchangedStarterDraft)
        focusManager.clearFocus(force = true)
        keyboardController?.hide()
        chatStarters.returnToExpanded()
      },
      onRefresh = {
        chatStarters.ensureLoaded(starterGatewayId, starterLocale, starterProjectId, forceRefresh = true)
      },
      onSelectCardCta = { card ->
        onActionsOpenChange(false)
        chatStarters.focusCard(card)
        onComposerValueChange(TextFieldValue(card.prefillPrompt, selection = TextRange(card.prefillPrompt.length)))
        onFocusDraft()
      },
      onFeedback = { card, action ->
        chatStarters.dismissWithFeedback(starterGatewayId, card, action)
        showStarterFeedbackToast(context, action)
      },
      onBackgroundAction = { card, bgAction ->
        chatStarters.runBackgroundAction(starterGatewayId, card, bgAction) { succeeded ->
          xopcShowToast(
            context,
            if (succeeded) R.string.starter_deck_action_started else R.string.starter_deck_action_failed,
          )
        }
      },
      onOpenLink = openLink,
    )
  }
  }
  val referenceFileSaving by rememberUpdatedState(referenceKind == "file" && connection.contextPanel.saving)
  val presentedVideo = generatedMedia.presentedVideo
  if (presentedVideo != null && mediaScope != null && generatedMediaAccess != null) {
    GeneratedVideoSheet(presentedVideo, mediaScope.conversationId, generatedMediaAccess) { generatedMedia.presentedVideo = null }
  }
  if (referenceKind != null) XopcBottomSheet(XopcSheetPreset.Large,
    onDismissRequest = { if (!referenceFileSaving) onReferenceKindChange(null) },
    sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true,
      confirmValueChange = { it != androidx.compose.material3.SheetValue.Hidden || !referenceFileSaving })) {
    ReferencePickerSheetContent(
      connection = connection,
      referenceKind = referenceKind,
      referenceQuery = referenceQuery,
      onReferenceKindChange = onReferenceKindChange,
      onReferenceQueryChange = onReferenceQueryChange,
      onLoadContextPanel = onLoadContextPanel,
      onAddContextFile = onAddContextFile,
      onLoadReferences = onLoadReferences,
      onAddDraftRef = onAddDraftRef,
    )
  }

  var externalProjectAgentId by remember { mutableStateOf<String?>(null) }
  var pendingExternalProject by remember { mutableStateOf<Pair<String, String>?>(null) }
  val closeOptions: () -> Unit = {
    optionsOpen = false; contextOpen = false; modelPickerOpen = false
    thinkingPickerOpen = false; approvalPickerOpen = false; externalProjectAgentId = null; onAgentPickerOpenChange(false)
    pendingModelChoice = null; pendingThinkingChoice = null
  }
  LaunchedEffect(optionsOpen, approvalPickerOpen) {
    if (optionsOpen || approvalPickerOpen) approvalPolicyActions.onReload()
  }
  if (messageSearchOpen) ChatMessageSearch(connection.messages, connection.historyBefore != null,
    connection.historyLoadingOlder, onLoadOlderHistory, onClose = { onMessageSearchOpenChange(false) },
    onSelect = { id -> onMessageSearchOpenChange(false); messageDetailId = id })
  if (optionsOpen || contextOpen || modelPickerOpen || thinkingPickerOpen || agentPickerOpen || approvalPickerOpen)
    XopcBottomSheet(XopcSheetPreset.Large, onDismissRequest = closeOptions) {
    if (modelPickerOpen) {
      val currentModel = connection.models.firstOrNull { it.id == connection.selectedModelId }
      val supportsThinking = currentModel?.thinkingMode in setOf("levels", "toggle") &&
        currentModel?.thinkingOptions.orEmpty().size > 1
      val pickerFastTier = currentModel?.fastServiceTier()
      ChatOptionsPanel(stringResource(R.string.assistant_model), 620.dp, closeOptions) {
        OutlinedTextField(modelQuery, { modelQuery = it }, modifier = Modifier.fillMaxWidth(),
          label = { Text(stringResource(R.string.assistant_model_search)) }, singleLine = true)
        if (connection.modelsLoading) ChatOptionsSkeleton()
        if (connection.modelError) Text(stringResource(R.string.assistant_model_error),
          color = MaterialTheme.colorScheme.error)
        if (connection.modelError) TextButton(onClick = onReloadModels) {
          Text(stringResource(R.string.assistant_model_retry))
        }
        LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
          if (!connection.modelsLoading && (supportsThinking || pickerFastTier != null)) {
            item(key = "model-inline-controls") {
              val controlsEnabled = !connection.modelSaving && !connection.sending &&
                connection.activeRunId == null && connection.pendingInput == null
              Surface(shape = themedCorners(14), color = LocalChatColors.current.card) {
                Column(Modifier.fillMaxWidth().padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                  if (supportsThinking) {
                    Text(stringResource(R.string.assistant_thinking), style = MaterialTheme.typography.labelMedium,
                      color = MaterialTheme.colorScheme.onSurfaceVariant)
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                      currentModel?.thinkingOptions.orEmpty().forEach { level ->
                        val isChosen = level == connection.thinkingLevel
                        Surface(
                          onClick = { if (!isChosen) onSelectThinking(level) },
                          enabled = controlsEnabled,
                          shape = CircleShape,
                          color = if (isChosen) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surfaceVariant,
                        ) {
                          Text(
                            thinkingLevelLabel(level),
                            style = MaterialTheme.typography.labelMedium,
                            color = if (isChosen) MaterialTheme.colorScheme.onPrimary else MaterialTheme.colorScheme.onSurface,
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
                          )
                        }
                      }
                    }
                  }
                  if (pickerFastTier != null) {
                    val isFastEnabled = connection.serviceTier.isNotBlank() && connection.serviceTier != "default" &&
                      (connection.serviceTier == pickerFastTier.id || currentModel.serviceTiers.any { it.id == connection.serviceTier })
                    val isZh = modelLanguage == "zh"
                    val speedToken = Regex("""(\d+(?:\.\d+)?x)\s*speed""", RegexOption.IGNORE_CASE)
                      .find(pickerFastTier.description)?.groupValues?.getOrNull(1) ?: "1.5x"
                    val fastSubtitle = if (isZh) "$speedToken 极速 · 消耗更多额度" else "$speedToken speed · More usage"
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
                      horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                      Column(Modifier.weight(1f)) {
                        Text(if (isZh) "极速模式" else "Fast mode", style = MaterialTheme.typography.bodyMedium)
                        Text(fastSubtitle, style = MaterialTheme.typography.bodySmall,
                          color = MaterialTheme.colorScheme.onSurfaceVariant)
                      }
                      androidx.compose.material3.Switch(
                        checked = isFastEnabled,
                        enabled = controlsEnabled,
                        onCheckedChange = { checked -> onSelectServiceTier(if (checked) pickerFastTier.id else "default") },
                      )
                    }
                  }
                }
              }
            }
          }
          val search = modelQuery.trim()
          val matches = connection.models.filter { model ->
            listOf(model.localizedName(modelLanguage), model.name, model.id).any { it.contains(search, ignoreCase = true) }
          }
          if (!connection.modelsLoading && !connection.modelError && matches.isEmpty()) item {
            Text(stringResource(if (connection.models.isEmpty()) R.string.assistant_models_empty else R.string.ms_no_match))
          }
          if (!connection.modelsLoading) items(matches, key = { it.id }) { model ->
            ContextRow("${if (model.id == connection.selectedModelId) "✓ " else ""}${model.localizedName(modelLanguage)}",
              model.id, "model-${model.id}",
              enabled = !connection.modelSaving && !connection.sending && connection.activeRunId == null &&
                connection.pendingInput == null,
              flat = true, showChevron = false) {
              if (model.id == connection.selectedModelId) closeOptions()
              else { pendingModelChoice = model.id; onSelectModel(model.id) }
            }
          }
        }
      }
    } else if (thinkingPickerOpen) {
      val model = connection.models.firstOrNull { it.id == connection.selectedModelId }
      ChatOptionsPanel(stringResource(R.string.assistant_thinking),
        (136 + model?.thinkingOptions.orEmpty().size * 60).coerceIn(280, 620).dp, closeOptions) {
        if (connection.modelError) Text(stringResource(R.string.assistant_model_error),
          color = MaterialTheme.colorScheme.error)
        if (connection.modelError) TextButton(onClick = onReloadModels) {
          Text(stringResource(R.string.assistant_model_retry))
        }
        LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
          if (model?.thinkingMode in setOf("levels", "toggle")) items(model?.thinkingOptions.orEmpty()) { level ->
            ContextRow(thinkingLevelLabel(level), if (level == connection.thinkingLevel) "✓" else "",
              "thinking-$level", flat = true,
              enabled = !connection.modelsLoading && !connection.modelSaving && !connection.sending &&
                connection.activeRunId == null && connection.pendingInput == null) {
              if (level == connection.thinkingLevel) closeOptions()
              else { pendingThinkingChoice = level; onSelectThinking(level) }
            }
          } else item { Text(stringResource(if (model?.thinkingMode == "fixed")
            R.string.assistant_thinking_fixed else R.string.assistant_thinking_unsupported),
            color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(12.dp)) }
        }
      }
    } else if (approvalPickerOpen) {
      ChatApprovalPolicyPanel(
        connection = connection,
        isLocalDraft = selected?.isLocalDraft == true,
        isZh = modelLanguage == "zh",
        actions = approvalPolicyActions,
        onClose = closeOptions,
      )
    } else if (agentPickerOpen) {
      val pickingProjectAgent = externalProjectAgentId?.let { id -> connection.agents.firstOrNull { it.id == id } }
      if (pickingProjectAgent != null) {
        val workspaceProjects = connection.contextPanel.projects.filter { !it.workspaceRoot.isNullOrBlank() }
        val isZh = modelLanguage == "zh"
        ChatOptionsPanel(agentDisplayName(pickingProjectAgent), 520.dp, closeOptions) {
          TextButton(onClick = { externalProjectAgentId = null }) {
            Text(if (isZh) "← 返回智能体列表" else "← Back to agents")
          }
          if (connection.contextPanel.loading && connection.contextPanel.mode == "projects") {
            ChatOptionsSkeleton()
          } else if (workspaceProjects.isEmpty()) {
            Text(
              if (isZh) "${agentDisplayName(pickingProjectAgent)} 运行在电脑宿主机，请在电脑端为至少一个项目绑定本地目录后再使用。"
              else "${agentDisplayName(pickingProjectAgent)} runs on your host computer. Bind a local workspace folder to a project on desktop first.",
              style = MaterialTheme.typography.bodyMedium,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.padding(12.dp),
            )
          } else {
            Text(
              if (isZh) "选择要操作的代码项目" else "Select a project workspace",
              style = MaterialTheme.typography.labelMedium,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.padding(horizontal = 4.dp),
            )
            LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
              items(workspaceProjects, key = { it.id }) { project ->
                ContextRow(project.name, project.workspaceRoot.orEmpty(), "external-project-${project.id}",
                  flat = true, enabled = !connection.creatingConversation) {
                  val hasDraft = connection.draftText.isNotBlank() || connection.draftAttachments.isNotEmpty() || connection.draftRefs.isNotEmpty()
                  if (hasDraft) {
                    pendingExternalProject = pickingProjectAgent.id to project.id
                  } else {
                    closeOptions()
                    onSwitchAgentInProject(pickingProjectAgent.id, project.id, false)
                  }
                }
              }
            }
          }
        }
      } else {
      ChatOptionsPanel(stringResource(R.string.assistant_agent), 620.dp, closeOptions) {
        OutlinedTextField(agentQuery, { agentQuery = it }, modifier = Modifier.fillMaxWidth(),
          label = { Text(stringResource(R.string.assistant_agent_search)) }, singleLine = true)
        if (connection.agentsLoading) ChatOptionsSkeleton()
        if (connection.agentError) Text(stringResource(R.string.assistant_agent_error),
          color = MaterialTheme.colorScheme.error)
        if (connection.agentError) TextButton(onClick = onReloadAgents) {
          Text(stringResource(R.string.assistant_agent_retry))
        }
        val agentRows = if (connection.agentsLoading) emptyList() else connection.agents.map {
          Triple(it, agentDisplayName(it), agentDisplayDescription(it))
        }.filter { (agent, name, description) ->
          listOf(name, description, agent.id, agent.name).any { it.contains(agentQuery.trim(), ignoreCase = true) }
        }
        LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
          items(agentRows, key = { it.first.id }) { (agent, name, description) ->
            val assistant = connection.me.agent?.takeIf { it.agentId == agent.id }
            val selectedHere = agent.id == connection.selectedAgentId
            val canHandoffSession = !isAssistantChat && !isTaskChat(connection) &&
              !connection.automationConfigurationChat && selected?.isLocalDraft != true &&
              connection.selectedConversationId != null &&
              connection.messages.any { it.role == "user" || it.role == "assistant" }
            Surface(onClick = {
              when {
                selectedHere -> closeOptions()
                assistant != null -> { closeOptions(); onRetryHomeChat() }
                canHandoffSession -> {
                  pendingHandoffAgentId = agent.id
                }
                agent.isExternalRuntime && (connection.context?.project?.id == null || connection.context.environment == null) -> {
                  externalProjectAgentId = agent.id
                  onLoadContextPanel("projects", "", "")
                }
                connection.draftText.isNotBlank() || connection.draftAttachments.isNotEmpty() || connection.draftRefs.isNotEmpty() ->
                  pendingAgentId = agent.id
                else -> { closeOptions(); onSwitchAgent(agent.id, false) }
              }
            }, enabled = !connection.creatingConversation && !connection.handoffSubmitting, modifier = Modifier.fillMaxWidth().testTag("agent-${agent.id}"),
              shape = themedCorners(14), color = LocalChatColors.current.card) {
              Row(Modifier.heightIn(min = 60.dp).padding(10.dp), verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                if (assistant != null) AssistantAvatar(connection.me.agentAvatar, assistant.appearance, 40.dp, false)
                else AgentAvatar(connection.agentAvatars[agent.id], agent.avatar, agent.id, 40.dp, false, fallbackName = name)
                Column(Modifier.weight(1f)) {
                  Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text(name, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    agent.externalRuntimeBadge?.let { badge ->
                      Surface(shape = themedCorners(999), color = MaterialTheme.colorScheme.surfaceVariant) {
                        Text(
                          badge,
                          style = MaterialTheme.typography.labelSmall,
                          color = MaterialTheme.colorScheme.onSurfaceVariant,
                          modifier = Modifier.padding(horizontal = 6.dp, vertical = 2.dp),
                        )
                      }
                    }
                  }
                  if (description.isNotBlank()) Text(description, style = MaterialTheme.typography.bodySmall, maxLines = 2,
                    overflow = TextOverflow.Ellipsis, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                if (selectedHere) Text("✓", color = MaterialTheme.colorScheme.primary)
              }
            }
          }
        }
      }
      }
    } else
    if (contextOpen) {
      ContextDetails(connection, onReloadContext, onLoadContextPanel, onSetContextDirectory,
        onAddContextFile, onCreateContextConversation, onLoadReferences, onAddDraftRef,
        initialMode = contextInitialMode, initialKind = contextInitialKind,
        onBackToOptions = { contextOpen = false; optionsOpen = true },
        onClose = { contextOpen = false; optionsOpen = false })
    } else {
    val contextSummary = listOfNotNull(connection.context?.project?.title?.takeIf(String::isNotBlank),
      connection.context?.environment?.let { if (it.kind == "managed_worktree") "Worktree" else "Local" })
      .joinToString(" · ")
    ChatOptionsPanel(stringResource(R.string.assistant_options), onClose = closeOptions) {
      Column(Modifier.weight(1f).verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        val fullTitle = selected?.takeIf { !it.isLocalDraft }?.title?.trim()
          ?.takeIf { it.isNotEmpty() && it != "新对话" && it != "New chat" }
        if (!isAssistantChat && fullTitle != null) {
          Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp).testTag("assistant-options-title"),
            verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(if (modelLanguage == "zh") "当前对话" else "Conversation",
              style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(fullTitle, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Medium,
              maxLines = 3, overflow = TextOverflow.Ellipsis)
          }
        }
        if (connection.selectedConversationId != null) {
          val shareId = connection.selectedConversationId
          if (connection.messages.any { it.role == "user" || it.role == "assistant" }) {
            ContextRow(stringResource(R.string.conversations_share), "", "assistant-share",
              compact = true, flat = true) {
              closeOptions()
              onShareConversation(shareId)
            }
          }
          ContextRow(stringResource(R.string.chat_assistant_search), "", "assistant-search",
            iconRes = R.drawable.action_search, compact = true, flat = true) {
            closeOptions(); onMessageSearchOpenChange(true)
          }
          ContextRow(stringResource(R.string.assistant_context), contextSummary, "assistant-context",
            iconRes = R.drawable.action_folder, compact = true, flat = true) {
            optionsOpen = false; contextInitialMode = "context"; contextInitialKind = "note"
            contextOpen = true; onReloadContext()
          }
          if (!isTaskChatRoute && !isAutomationSetupRoute && !connection.automationConfigurationChat &&
            selected?.isLocalDraft != true) {
            val activeSchedule = connection.chatScheduleState
              ?.takeIf { it.conversationId == shareId }
              ?.schedule
              ?.takeIf { !it.isDraft && it.status != "cancelled" }
            val scheduleSubtitle = when {
              activeSchedule == null -> ""
              activeSchedule.isActive -> ChatScheduleRepository.formatScheduleCadence(activeSchedule.schedule, modelLanguage == "zh")
              activeSchedule.isPaused -> stringResource(
                if (activeSchedule.isWatch) R.string.chat_schedule_dock_paused_watch
                else R.string.chat_schedule_dock_paused_direct,
              )
              else -> stringResource(R.string.chat_schedule_status_ended)
            }
            ContextRow(stringResource(R.string.chat_schedule_title), scheduleSubtitle, "assistant-schedule",
              iconRes = R.drawable.action_clock, compact = true, flat = true) {
              closeOptions()
              onOpenScheduleSheet(ChatScheduleSheetRequest(conversationId = shareId))
            }
          }
          val assistant = connection.me.agent
          val isAssistantConversation = assistant?.state == "ready" &&
            assistant.conversationId == connection.selectedConversationId
          if (!isAssistantConversation) {
            ContextRow(stringResource(R.string.assistant_agent),
              connection.agents.firstOrNull { it.id == connection.selectedAgentId }?.name
                ?: connection.selectedAgentId, "assistant-agent", iconRes = R.drawable.tab_assistant,
              compact = true, flat = true, enabled = !connection.creatingConversation) {
              optionsOpen = false; onAgentPickerOpenChange(true)
            }
          }
          ContextRow(stringResource(R.string.assistant_model),
            connection.models.firstOrNull { it.id == connection.selectedModelId }?.localizedName(modelLanguage)
              ?: connection.selectedModelId, "assistant-model", iconRes = R.drawable.action_waveform,
            compact = true, flat = true, enabled = !connection.modelSaving) {
            optionsOpen = false; modelQuery = ""; modelPickerOpen = true; onReloadModels()
          }
          val selectedModel = connection.models.firstOrNull { it.id == connection.selectedModelId }
          ContextRow(stringResource(R.string.assistant_thinking),
            when (selectedModel?.thinkingMode) {
              "levels", "toggle" -> thinkingLevelLabel(connection.thinkingLevel)
              "fixed" -> stringResource(R.string.assistant_thinking_fixed)
              else -> stringResource(R.string.assistant_thinking_unsupported)
            }, "assistant-thinking", iconRes = R.drawable.action_waveform, compact = true, flat = true) {
            optionsOpen = false; thinkingPickerOpen = true
          }
          val fastTier = selectedModel?.fastServiceTier()
          if (fastTier != null) {
            val isFastEnabled = connection.serviceTier.isNotBlank() && connection.serviceTier != "default" &&
              (connection.serviceTier == fastTier.id || selectedModel.serviceTiers.any { it.id == connection.serviceTier })
            val isZh = modelLanguage == "zh"
            val speedToken = Regex("""(\d+(?:\.\d+)?x)\s*speed""", RegexOption.IGNORE_CASE)
              .find(fastTier.description)?.groupValues?.getOrNull(1) ?: "1.5x"
            val fastSubtitle = if (isZh) "$speedToken 极速 · 消耗更多额度" else "$speedToken speed · More usage"
            val toggleEnabled = !connection.modelsLoading && !connection.modelSaving && !connection.sending &&
              connection.activeRunId == null && connection.pendingInput == null
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 52.dp)
                .padding(horizontal = 12.dp, vertical = 6.dp)
                .testTag("assistant-fast-mode"),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
              Column(Modifier.weight(1f)) {
                Text(if (isZh) "极速模式" else "Fast mode", style = MaterialTheme.typography.bodyLarge)
                Text(
                  fastSubtitle,
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
              }
              androidx.compose.material3.Switch(
                checked = isFastEnabled,
                enabled = toggleEnabled,
                onCheckedChange = { checked ->
                  onSelectServiceTier(if (checked) fastTier.id else "default")
                },
              )
            }
          }
          ContextRow(
            if (modelLanguage == "zh") "操作审批" else "Approval mode",
            formatApprovalPolicySummary(
              approvalTier = connection.approvalTier,
              interactionMode = connection.interactionMode,
              grantsCount = connection.approvalGrants.size,
              isZh = modelLanguage == "zh",
            ),
            "assistant-approval-policy",
            compact = true,
            flat = true,
          ) {
            optionsOpen = false
            approvalPickerOpen = true
            approvalPolicyActions.onReload()
          }
        }
        ContextRow(stringResource(R.string.assistant_action_new_chat), "", "assistant-new",
          iconRes = R.drawable.action_new_chat, compact = true, flat = true,
          enabled = !connection.creatingConversation) {
          optionsOpen = false; onCreateConversation()
        }
        if (connection.selectedConversationId != null) {
          ContextRow(stringResource(R.string.assistant_session_files), "", "assistant-session-files",
            iconRes = R.drawable.action_folder, compact = true, flat = true) {
            optionsOpen = false; sessionFilesOpen = true
            onLoadContextPanel("files", "", "")
          }
        }
      }
    }
    }
  }
  val detailMessage = connection.messages.firstOrNull { it.id == messageDetailId }
  if (detailMessage != null) XopcBottomSheet(XopcSheetPreset.Large, onDismissRequest = { messageDetailId = null }) {
    Column(modifier = Modifier.fillMaxWidth().fillMaxHeight(0.85f)
      .padding(start = 12.dp, end = 12.dp, bottom = 16.dp).testTag("message-detail-panel")) {
      XopcSheetHeader(
        title = stringResource(R.string.assistant_message_detail),
        onClose = { messageDetailId = null },
        closeTag = "message-detail-close",
      )
      Column(modifier = Modifier.fillMaxWidth().weight(1f).verticalScroll(messageDetailScroll)
        .testTag("message-detail-scroll")) {
        detailMessage.timestampMs?.let { ts ->
          Text(
            text = ChatTimeFormatter.formatSeparator(ts, nowMs = timestampNowMs, locale = locale, is24Hour = is24HourFormat),
            style = MaterialTheme.typography.labelSmall.copy(fontSize = 12.sp, fontFeatureSettings = "tnum"),
            color = LocalChatColors.current.tertiary,
            modifier = Modifier.padding(horizontal = 4.dp, vertical = 8.dp).testTag("message-detail-timestamp"),
          )
        }
        ChatMessageCard(detailMessage, onMore = {}, onOpenTarget = onOpenMessageTarget,
          onOpenPreview = { media, gallery -> connection.selectedConversationId?.let {
            previewRequest = MessagePreviewRequest(it, media, gallery)
          } }, onOpenLink = openLink, onCopy = onCopyMessageText, actionsEnabled = false, textSelectable = true,
          previewEligible = false,
          loadMedia = { media -> onLoadMessageMedia(requireNotNull(connection.selectedConversationId), media) },
          loadPlaybackUrl = messageMediaStreaming?.let { access ->
            { media -> access.playbackUrl(requireNotNull(connection.selectedConversationId), media) }
          })
      }
    }
  }
  val downloadPreviewMusic = rememberMusicDownload(generatedMediaAccess)
  previewMusic?.let { track ->
    MusicPlayerSheet(track, { previewMusic = null }, onSource = null,
      onDownload = { downloadPreviewMusic(track) }, onPlay = {
        reader.stop()
        playGeneratedMusic(context, generatedMediaAccess, track)
      })
  }
  previewRequest?.let { request ->
    MobilePreviewSheet(onClose = { previewRequest = null }, heightFraction = 0.95f) {
      MessageMediaPreview(request, onLoadMessageMedia, messageMediaStreaming) { previewRequest = null }
    }
  }
  externalUrl?.let { url ->
    XopcConfirmDialog(
      onDismiss = { externalUrl = null },
      onConfirm = {
        externalUrl = null
        runCatching { uriHandler.openUri(url) }.onFailure {
          xopcShowToast(context, externalLinkFailure)
        }
      },
      title = stringResource(R.string.message_open_external_title),
      message = url,
      confirmLabel = stringResource(R.string.message_open_external),
    )
  }
  if (sessionFilesOpen) XopcBottomSheet(XopcSheetPreset.Large, onDismissRequest = { sessionFilesOpen = false }) {
    SessionFilesDetails(connection.contextPanel, onLoadContextPanel, onSessionFileContent) {
      sessionFilesOpen = false
    }
  }
  pendingAgentId?.let { agentId ->
    XopcConfirmDialog(
      onDismiss = { pendingAgentId = null },
      onConfirm = { pendingAgentId = null; closeOptions(); onSwitchAgent(agentId, true) },
      title = stringResource(R.string.assistant_discard_draft_title),
      message = stringResource(R.string.assistant_discard_draft_message),
      confirmLabel = stringResource(R.string.assistant_discard_draft_confirm),
      cancelLabel = stringResource(R.string.assistant_discard_draft_cancel),
      destructive = true,
      confirmTag = "agent-discard-confirm",
    )
  }
  pendingExternalProject?.let { (agentId, projectId) ->
    XopcConfirmDialog(
      onDismiss = { pendingExternalProject = null },
      onConfirm = { pendingExternalProject = null; closeOptions(); onSwitchAgentInProject(agentId, projectId, true) },
      title = stringResource(R.string.assistant_discard_draft_title),
      message = stringResource(R.string.assistant_discard_draft_message),
      confirmLabel = stringResource(R.string.assistant_discard_draft_confirm),
      cancelLabel = stringResource(R.string.assistant_discard_draft_cancel),
      destructive = true,
      confirmTag = "external-project-discard-confirm",
    )
  }
  pendingHandoffAgentId?.let { targetAgentId ->
    val targetAgent = connection.agents.firstOrNull { it.id == targetAgentId }
    val targetName = targetAgent?.let { agentDisplayName(it) } ?: targetAgentId
    val sourceAgent = connection.agents.firstOrNull { it.id == connection.selectedAgentId }
    val sourceName = sourceAgent?.let { agentDisplayName(it) } ?: connection.selectedAgentId.ifBlank { "Main" }
    val isZh = modelLanguage == "zh"
    val sessionBusy = connection.sending || connection.activeRunId != null
    val bodyText = when {
      sessionBusy -> if (isZh) "请等待当前回复完成或先停止生成，再携上下文切换。"
        else "Wait for the current reply to finish or stop it before carrying context over."
      targetAgent?.externalRuntimeBadge != null -> if (isZh)
        "首条消息将把本对话摘要提供给外部 ${targetAgent.externalRuntimeBadge} 运行时。"
        else "A summary of this conversation will be shared with ${targetAgent.externalRuntimeBadge} on your first message."
      else -> if (isZh) "将与 $sourceName 的上下文带入 $targetName 继续，或开启空白对话。"
        else "Carry context from $sourceName to $targetName, or start a blank chat."
    }
    androidx.compose.material3.AlertDialog(
      onDismissRequest = { if (!connection.handoffSubmitting) pendingHandoffAgentId = null },
      title = {
        Text(if (isZh) "切换到 $targetName" else "Switch to $targetName")
      },
      text = {
        Text(bodyText, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
      },
      confirmButton = {
        TextButton(
          enabled = !sessionBusy && !connection.handoffSubmitting,
          onClick = {
            pendingHandoffAgentId = null
            closeOptions()
            onHandoffAgent(targetAgentId)
          },
          modifier = Modifier.testTag("agent-handoff-confirm"),
        ) {
          Text(if (isZh) "携上下文切换" else "Carry context")
        }
      },
      dismissButton = {
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
          TextButton(
            enabled = !connection.handoffSubmitting,
            onClick = { pendingHandoffAgentId = null },
          ) {
            Text(if (isZh) "取消" else "Cancel")
          }
          TextButton(
            enabled = !connection.handoffSubmitting,
            onClick = {
              pendingHandoffAgentId = null
              if (targetAgent?.isExternalRuntime == true && (connection.context?.project?.id == null || connection.context.environment == null)) {
                externalProjectAgentId = targetAgentId
                onLoadContextPanel("projects", "", "")
              } else if (connection.draftText.isNotBlank() || connection.draftAttachments.isNotEmpty() || connection.draftRefs.isNotEmpty()) {
                pendingAgentId = targetAgentId
              } else {
                closeOptions()
                onSwitchAgent(targetAgentId, false)
              }
            },
            modifier = Modifier.testTag("agent-handoff-blank"),
          ) {
            Text(if (isZh) "空白新对话" else "Blank chat")
          }
        }
      },
    )
  }
  connection.handoffError?.let { errorText ->
    val isZh = modelLanguage == "zh"
    androidx.compose.material3.AlertDialog(
      onDismissRequest = onClearHandoffError,
      title = { Text(if (isZh) "携上下文切换失败" else "Handoff failed") },
      text = { Text(errorText) },
      confirmButton = {
        TextButton(onClick = onClearHandoffError) {
          Text(if (isZh) "好" else "OK")
        }
      },
    )
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ConversationsScreen(
  connection: ConnectionUiState,
  insets: PaddingValues,
  onSearchChange: (String) -> Unit,
  onRefresh: () -> Unit,
  onLoadMore: () -> Unit,
  onCreateConversation: () -> Unit,
  onStartWithAgent: ((String) -> Unit)? = null,
  onReloadAgents: () -> Unit = {},
  onSelectConversation: (String) -> Unit,
  onSelectTaskChild: (String, String) -> Unit,
  onBeginRename: (String) -> Unit,
  onTogglePin: (String) -> Unit,
  onToggleArchive: (String) -> Unit,
  onMarkRead: (String, String?, Long?) -> Unit = { _, _, _ -> },
  onMarkAllRead: () -> Unit = {},
  onBatchConversations: (List<String>, String) -> Unit,
  onBeginShare: (String) -> Unit,
  onScheduleDelete: (String) -> Unit,
  onUndoDelete: () -> Unit,
  onExit: (() -> Unit)? = null,
  startSearching: Boolean = false,
  onScope: (ConversationHistoryScope?) -> Unit,
  onLoadProjects: () -> Unit,
  onOpenSidebar: (() -> Unit)? = null,
  bottomChromeInset: Dp = 0.dp,
  scrollToTopRevision: Int = 0,
  sidebarGesture: Modifier = Modifier,
) {
  val isConversationsRoot = onOpenSidebar != null && onExit == null
  val navigation = rememberNavigationPreferences()
  var mode by rememberSaveable(connection.profile?.gatewayId, startSearching) {
    mutableStateOf(if (startSearching) "recent"
      else navigation.selection("conversation-history", listOf("recent", "projects"), "recent"))
  }
  var groupId by rememberSaveable(connection.profile?.gatewayId, startSearching) { mutableStateOf("") }
  var groupName by rememberSaveable(connection.profile?.gatewayId, startSearching) { mutableStateOf("") }
  var groupQuery by rememberSaveable(connection.profile?.gatewayId, startSearching) { mutableStateOf("") }
  val browsingGroups = mode != "recent" && groupId.isEmpty()
  val scope = when {
    mode == "projects" && groupId == "unassigned" -> ConversationHistoryScope.Unassigned
    mode == "projects" && groupId.isNotEmpty() -> ConversationHistoryScope.Project(groupId)
    else -> ConversationHistoryScope.Recent
  }
  val currentScopeSetter by rememberUpdatedState(onScope)
  DisposableEffect(connection.profile?.gatewayId) {
    onDispose { currentScopeSetter(null) }
  }
  LaunchedEffect(connection.profile?.gatewayId, browsingGroups, scope) {
    if (!browsingGroups) onScope(scope)
  }
  LaunchedEffect(mode, connection.profile?.gatewayId) {
    if (mode == "projects") onLoadProjects()
  }
  var menuConversationId by rememberSaveable { mutableStateOf<String?>(null) }
  var searchOpen by remember(startSearching) { mutableStateOf(startSearching) }
  var expandedTaskParents by rememberSaveable { mutableStateOf(emptyList<String>()) }
  var collapsedTaskParents by rememberSaveable { mutableStateOf(emptyList<String>()) }
  var selecting by rememberSaveable(connection.profile?.gatewayId) { mutableStateOf(false) }
  var selectedIds by rememberSaveable(connection.profile?.gatewayId) { mutableStateOf(emptyList<String>()) }
  var confirmBatchDelete by rememberSaveable(connection.profile?.gatewayId) { mutableStateOf(false) }
  var expertPickerOpen by rememberSaveable(connection.profile?.gatewayId) { mutableStateOf(false) }
  var expertPickerQuery by rememberSaveable(connection.profile?.gatewayId) { mutableStateOf("") }
  val agentsById = remember(connection.agents) {
    connection.agents.associateBy { it.id }
  }
  LaunchedEffect(connection.batchConversationRevision) {
    if (connection.batchConversationRevision > 0) {
      selectedIds = connection.batchConversationFailedIds
      selecting = selectedIds.isNotEmpty()
    }
  }
  val listState = rememberLazyListState()
  val currentLoadMore by rememberUpdatedState(onLoadMore)
  var lastAppliedScopeKey by rememberSaveable(connection.profile?.gatewayId) { mutableStateOf("") }
  val currentScopeKey = "${connection.profile?.gatewayId}:$scope:${connection.conversationSearch}"
  LaunchedEffect(currentScopeKey) {
    if (lastAppliedScopeKey.isNotEmpty() && lastAppliedScopeKey != currentScopeKey) {
      listState.scrollToItem(0)
      expandedTaskParents = emptyList()
      collapsedTaskParents = emptyList()
    }
    lastAppliedScopeKey = currentScopeKey
  }
  LaunchedEffect(connection.profile?.gatewayId, connection.conversationSearch,
    connection.conversationsHasMore, connection.conversationsLoading,
    connection.conversationsLoadingMore, connection.conversationsMoreError, browsingGroups) {
    if (browsingGroups || !connection.conversationsHasMore || connection.conversationsLoading ||
      connection.conversationsLoadingMore || connection.conversationsMoreError) return@LaunchedEffect
    if (ConversationGroups.visibleHistory(connection.conversations).isEmpty()) {
      currentLoadMore()
      return@LaunchedEffect
    }
    snapshotFlow {
      val layout = listState.layoutInfo
      layout.totalItemsCount > 0 &&
        (layout.visibleItemsInfo.lastOrNull()?.index ?: -1) >= layout.totalItemsCount - 2
    }.collect { nearEnd -> if (nearEnd) currentLoadMore() }
  }
  val focusManager = LocalFocusManager.current
  val keyboardController = LocalSoftwareKeyboardController.current
  val menuConversation = connection.conversations.firstOrNull { it.id == menuConversationId && !it.isLocalDraft }
  if (menuConversation != null) XopcBottomSheet(XopcSheetPreset.Compact, onDismissRequest = { menuConversationId = null }) {
    val managementEnabled = !connection.renamingConversation && connection.pinningConversationId == null &&
      connection.archivingConversationId == null && !connection.conversationShareBusy
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp),
      verticalArrangement = Arrangement.spacedBy(4.dp)) {
      Text(menuConversation.title, style = MaterialTheme.typography.titleMedium, maxLines = 2,
        overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp))
      val menuUnread = resolveConversationRowUnreadCount(
        connection.conversationUnreadById[menuConversation.id],
        menuConversation.unreadCount,
        connection.conversationUnreadSummaryLoaded,
      )
      if (menuUnread > 0) {
        val unreadItem = connection.conversationUnreadById[menuConversation.id]
        TextButton(onClick = {
          menuConversationId = null
          onMarkRead(menuConversation.id, unreadItem?.transcriptId ?: menuConversation.transcriptId,
            unreadItem?.lastSeq ?: menuConversation.lastSeq)
        },
          enabled = managementEnabled,
          modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("mark-read-conversation-${menuConversation.id}")) {
          Text(stringResource(R.string.conversations_mark_read), modifier = Modifier.fillMaxWidth())
        }
      }
      TextButton(onClick = { menuConversationId = null; onBeginShare(menuConversation.id) },
        enabled = managementEnabled,
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("share-conversation-${menuConversation.id}")) {
        Text(stringResource(R.string.conversations_share), modifier = Modifier.fillMaxWidth())
      }
      TextButton(onClick = { menuConversationId = null; onBeginRename(menuConversation.id) },
        enabled = managementEnabled,
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("rename-conversation-${menuConversation.id}")) {
        Text(stringResource(R.string.conversations_rename), modifier = Modifier.fillMaxWidth())
      }
      TextButton(onClick = { menuConversationId = null; onTogglePin(menuConversation.id) },
        enabled = managementEnabled,
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("pin-conversation-${menuConversation.id}")) {
        Text(stringResource(if (menuConversation.status == "pinned") R.string.conversations_unpin
          else R.string.conversations_pin), modifier = Modifier.fillMaxWidth())
      }
      TextButton(onClick = { menuConversationId = null; onToggleArchive(menuConversation.id) },
        enabled = managementEnabled,
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("archive-conversation-${menuConversation.id}")) {
        Text(stringResource(if (menuConversation.status == "archived") R.string.conversations_unarchive
          else R.string.conversations_archive), modifier = Modifier.fillMaxWidth())
      }
      TextButton(onClick = {
        menuConversationId = null
        selectedIds = listOf(menuConversation.id)
        selecting = true
      }, enabled = managementEnabled,
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("select-conversation-${menuConversation.id}")) {
        Text(stringResource(R.string.conversations_select), modifier = Modifier.fillMaxWidth())
      }
      HorizontalDivider()
      TextButton(onClick = { menuConversationId = null; onScheduleDelete(menuConversation.id) },
        enabled = managementEnabled && connection.pendingDeleteId == null && !connection.sending &&
          (menuConversation.id != connection.selectedConversationId ||
            (connection.activeRunId == null && connection.pendingInput == null)),
        modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("delete-conversation-${menuConversation.id}")) {
        Text(stringResource(R.string.conversations_delete), color = MaterialTheme.colorScheme.error,
          modifier = Modifier.fillMaxWidth())
      }
      TextButton(onClick = { menuConversationId = null }, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp)) {
        Text(stringResource(R.string.conversations_cancel))
      }
    }
  }
  if (expertPickerOpen) XopcBottomSheet(XopcSheetPreset.Medium, onDismissRequest = { expertPickerOpen = false }) {
    LaunchedEffect(Unit) {
      if (connection.agents.isEmpty() && !connection.agentsLoading) onReloadAgents()
    }
    ChatOptionsPanel(stringResource(R.string.assistant_agent), 560.dp, { expertPickerOpen = false }) {
      OutlinedTextField(expertPickerQuery, { expertPickerQuery = it }, modifier = Modifier.fillMaxWidth(),
        label = { Text(stringResource(R.string.assistant_agent_search)) }, singleLine = true)
      if (connection.agentsLoading && connection.agents.isEmpty()) ChatOptionsSkeleton()
      if (connection.agentError) Text(stringResource(R.string.assistant_agent_error),
        color = MaterialTheme.colorScheme.error)
      if (connection.agentError) TextButton(onClick = onReloadAgents) {
        Text(stringResource(R.string.assistant_agent_retry))
      }
      val pickerAgents = connection.agents.map {
        Triple(it, agentDisplayName(it), agentDisplayDescription(it))
      }.filter { (agent, name, description) ->
        listOf(name, description, agent.id, agent.name).any { it.contains(expertPickerQuery.trim(), ignoreCase = true) }
      }
      LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        items(pickerAgents, key = { it.first.id }) { (agent, name, description) ->
          Surface(
            onClick = {
              expertPickerOpen = false
              expertPickerQuery = ""
              if (onStartWithAgent != null) onStartWithAgent(agent.id) else onCreateConversation()
            },
            enabled = !connection.creatingConversation,
            modifier = Modifier.fillMaxWidth().testTag("conversations-agent-picker-${agent.id}"),
            shape = themedCorners(14),
            color = LocalChatColors.current.card,
          ) {
            Row(Modifier.heightIn(min = 60.dp).padding(10.dp), verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(12.dp)) {
              AgentAvatar(
                avatar = connection.agentAvatars[agent.id],
                reference = agent.avatar.orEmpty(),
                agentId = agent.id,
                extent = 40.dp,
                active = false,
                fallbackName = name,
              )
              Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                  Text(name, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                  agent.externalRuntimeBadge?.let { badge ->
                    Surface(shape = themedCorners(999), color = MaterialTheme.colorScheme.surfaceVariant) {
                      Text(badge, fontSize = 10.sp, fontWeight = FontWeight.Medium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp))
                    }
                  }
                }
                if (description.isNotBlank()) {
                  Text(description, style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis)
                }
              }
            }
          }
        }
      }
    }
  }
  if (confirmBatchDelete) XopcConfirmDialog(
    onDismiss = { confirmBatchDelete = false },
    onConfirm = {
      confirmBatchDelete = false
      onBatchConversations(selectedIds, "delete")
    },
    title = stringResource(R.string.conversations_delete),
    message = stringResource(R.string.conversations_batch_delete_confirm, selectedIds.size),
    confirmLabel = stringResource(R.string.conversations_delete),
    cancelLabel = stringResource(R.string.conversations_cancel),
    destructive = true,
    confirmTag = "conversations-batch-delete-confirm",
  )
  val activeSearchQuery = if (browsingGroups) groupQuery else connection.conversationSearch
  fun collapseSearchKeepingFilter() {
    focusManager.clearFocus(force = true)
    keyboardController?.hide()
    if (browsingGroups) {
      if (groupQuery.isBlank()) groupQuery = ""
    } else if (connection.conversationSearch.isBlank() && connection.conversationSearch.isNotEmpty()) {
      onSearchChange("")
    }
    searchOpen = false
  }
  fun clearSearchFilter() {
    if (browsingGroups) groupQuery = ""
    else if (connection.conversationSearch.isNotEmpty()) onSearchChange("")
  }
  fun closeSearch() {
    onSearchChange("")
    groupQuery = ""
    searchOpen = false
    focusManager.clearFocus(force = true)
    keyboardController?.hide()
  }
  fun clearGroup() {
    closeSearch()
    groupId = ""
    groupName = ""
  }
  BackHandler(enabled = selecting) {
    selecting = false
    selectedIds = emptyList()
  }
  BackHandler(enabled = !selecting && (searchOpen || activeSearchQuery.isNotBlank() || groupId.isNotEmpty())) {
    when {
      searchOpen -> closeSearch()
      activeSearchQuery.isNotBlank() -> clearSearchFilter()
      else -> clearGroup()
    }
  }
  val historyModes = listOf(
    SegmentOption("recent", stringResource(R.string.conversations_recent), "sessions-mode-recent"),
    SegmentOption("projects", stringResource(R.string.progress_projects), "sessions-mode-projects"),
  )
  val sessionsMotionAllowed = rememberMotionAllowed()
  val modePager = androidx.compose.foundation.pager.rememberPagerState(
    initialPage = historyModes.indexOfFirst { it.value == mode }.coerceAtLeast(0),
    pageCount = { historyModes.size },
  )
  var searchingBeforeMenu by remember { mutableStateOf(false) }
  fun selectMode(value: String) {
    if (mode == value) return
    clearSearchFilter()
    groupId = ""
    groupName = ""
    mode = value
    navigation.rememberSelection("conversation-history", value)
  }
  LaunchedEffect(scrollToTopRevision) {
    if (scrollToTopRevision > 0) {
      if (selecting) {
        selecting = false
        selectedIds = emptyList()
      }
      if (groupId.isNotEmpty()) clearGroup()
      if (searchOpen) closeSearch()
      if (mode != "recent") selectMode("recent")
      listState.animateScrollToItem(0)
    }
  }
  LaunchedEffect(modePager) {
    snapshotFlow { modePager.settledPage }.collect { index ->
      val target = historyModes.getOrNull(index)?.value ?: return@collect
      if (target != mode) selectMode(target)
    }
  }
  LaunchedEffect(mode) {
    val targetIndex = historyModes.indexOfFirst { it.value == mode }
    if (targetIndex >= 0 && modePager.currentPage != targetIndex) {
      val distance = targetIndex - modePager.currentPage
      if (xopcPagerAnimated(sessionsMotionAllowed, distance)) modePager.animateScrollToPage(targetIndex)
      else modePager.scrollToPage(targetIndex)
    }
  }
  val clearLabel = stringResource(R.string.conversations_clear)
  val newConversationLabel = stringResource(R.string.assistant_new_action)
  val searchLabel = stringResource(if (browsingGroups) {
    R.string.conversations_search_projects
  } else {
    R.string.conversations_search
  })
  val sidebarAction = onOpenSidebar.takeIf { isConversationsRoot && groupId.isEmpty() && !selecting }
  XopcFloatingHeaderScaffold(
    modifier = Modifier
      .fillMaxSize()
      .then(if (isConversationsRoot && groupId.isEmpty() && !selecting) sidebarGesture else Modifier)
      .padding(insets),
    header = {
      Column(modifier = Modifier.fillMaxWidth()) {
        XopcPageHeader(
          backTag = "conversations-back",
          onBack = { if (groupId.isNotEmpty()) clearGroup() else onExit?.invoke() },
          showBack = !selecting && sidebarAction == null && (groupId.isNotEmpty() || onExit != null),
          leadingContent = sidebarAction?.let { action -> ({ PageSidebarButton("conversations-sidebar", action) }) },
          title = if (selecting) stringResource(R.string.conversations_selected, selectedIds.size) else null,
          titleContent = if (!selecting) ({ PageTitleMenu(historyModes, mode, "sessions-mode-menu", Modifier.fillMaxWidth(),
            onOpen = { searchingBeforeMenu = searchOpen }) {
            selectMode(it)
            if (searchingBeforeMenu) searchOpen = true
          } }) else null,
        ) {
          if (selecting) {
            XopcHeaderPillButton(
              label = stringResource(R.string.conversations_cancel),
              onClick = { selecting = false; selectedIds = emptyList() },
              enabled = !connection.batchConversationBusy,
              modifier = Modifier.testTag("conversations-selection-cancel"),
            )
          }
          if (!selecting && !searchOpen && connection.conversationUnreadTotal > 0) {
            val markAllReadLabel = stringResource(R.string.conversations_mark_all_read)
            XopcHeaderIconButton(
              onClick = onMarkAllRead,
              modifier = Modifier
                .semantics { contentDescription = markAllReadLabel }
                .testTag("conversations-mark-all-read"),
            ) {
              Icon(
                painterResource(R.drawable.action_check_circle),
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurface,
                modifier = Modifier.size(XopcDesignTokens.IconHeader),
              )
            }
          }
        }
        val showActiveSearchChip = !selecting && !searchOpen && activeSearchQuery.isNotBlank()
        if (groupId.isNotEmpty() || showActiveSearchChip) {
          Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = XopcDesignTokens.PagePaddingX, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            if (groupId.isNotEmpty()) {
              XopcHeaderPillButton(
                label = "$groupName ×",
                onClick = ::clearGroup,
                modifier = Modifier.testTag("sessions-clear-group"),
              )
            }
            if (showActiveSearchChip) {
              ActiveSearchChip(
                query = activeSearchQuery,
                onEdit = { searchOpen = true },
                onClear = ::clearSearchFilter,
                chipTag = "conversations-active-search-chip",
                clearTag = "conversations-active-search-clear",
              )
            }
          }
        }
      }
    },
  ) { headerTopPadding ->
    Box(modifier = Modifier.fillMaxSize()) {
    Column(modifier = Modifier.fillMaxSize().padding(horizontal = XopcDesignTokens.PagePaddingX),
      verticalArrangement = Arrangement.spacedBy(12.dp)) {
    androidx.compose.foundation.pager.HorizontalPager(
      state = modePager,
      modifier = Modifier.fillMaxWidth().weight(1f).testTag("sessions-mode-pager"),
      key = { historyModes[it].value },
      userScrollEnabled = false,
      flingBehavior = androidx.compose.foundation.pager.PagerDefaults.flingBehavior(modePager, snapPositionalThreshold = 0.33f),
    ) { pageIndex ->
      val pageMode = historyModes[pageIndex].value
      if (pageMode != mode) {
        Box(Modifier.fillMaxSize().padding(top = headerTopPadding)) { XopcListSkeleton(rows = 4) }
      } else Column(Modifier.fillMaxSize()) page@{
      if (browsingGroups) {
        val loading = connection.progress.projectsLoading
        val failed = connection.progress.projectsError
        val groups = listOf("unassigned" to stringResource(R.string.conversations_unassigned)) +
          connection.progress.projects.filter { it.status != "archived" }.map { it.id to it.name }
        val matches = groups.filter { (_, name) -> name.contains(groupQuery.trim(), ignoreCase = true) }
        when {
          loading -> Box(Modifier.padding(top = headerTopPadding)) { XopcListSkeleton(rows = 4) }
          failed -> Box(Modifier.padding(top = headerTopPadding)) {
            XopcErrorState(
              message = stringResource(R.string.chat_load_error),
              retryLabel = stringResource(R.string.progress_refresh),
              onRetry = onLoadProjects,
            )
          }
          matches.isEmpty() -> Box(Modifier.padding(top = headerTopPadding)) {
            XopcEmptyState(message = stringResource(R.string.progress_no_matches))
          }
          else -> LazyColumn(
            verticalArrangement = Arrangement.spacedBy(8.dp),
            contentPadding = PaddingValues(top = headerTopPadding, bottom = bottomChromeInset + 80.dp),
          ) {
            items(matches, key = { it.first }) { (id, name) ->
              Card(onClick = { closeSearch(); groupId = id; groupName = name },
                modifier = Modifier.fillMaxWidth().testTag("sessions-group-$id"), shape = themedCorners(16)) {
                Row(
                  Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                  Text(name, modifier = Modifier.weight(1f))
                  ActionIcon(R.drawable.action_chevron_right, size = 16.dp)
                }
              }
            }
          }
        }
        return@page
      }
      val hasTopNotice = (connection.conversationsLoading && connection.conversations.isEmpty()) ||
        connection.conversationsError || connection.pinActionError || connection.archiveActionError ||
        connection.deleteActionError || connection.batchConversationFailedIds.isNotEmpty() ||
        connection.discardDraftError || connection.pendingDeleteId != null || selecting
      if (hasTopNotice) Spacer(Modifier.height(headerTopPadding))
      if (connection.conversationsLoading && connection.conversations.isEmpty()) XopcListSkeleton(rows = 5)
      if (connection.conversationsError) XopcInlineBanner(
        message = stringResource(R.string.chat_load_error),
        tone = XopcBannerTone.Danger,
        actionLabel = stringResource(R.string.progress_refresh),
        onAction = onRefresh,
        actionEnabled = !connection.conversationsLoading,
        actionTag = "conversations-retry",
      )
      if (connection.pinActionError) XopcInlineBanner(stringResource(R.string.conversations_pin_error), tone = XopcBannerTone.Danger)
      if (connection.archiveActionError) XopcInlineBanner(stringResource(R.string.conversations_archive_error), tone = XopcBannerTone.Danger)
      if (connection.deleteActionError) XopcInlineBanner(stringResource(R.string.conversations_delete_error), tone = XopcBannerTone.Danger)
      if (connection.batchConversationFailedIds.isNotEmpty()) XopcInlineBanner(
        stringResource(R.string.conversations_batch_failed, connection.batchConversationFailedIds.size),
        tone = XopcBannerTone.Danger,
        modifier = Modifier.testTag("conversations-batch-error"),
      )
      if (connection.discardDraftError) XopcInlineBanner(stringResource(R.string.conversations_discard_error), tone = XopcBannerTone.Danger)
      if (connection.pendingDeleteId != null) XopcUndoBar(
        message = stringResource(R.string.conversations_pending_delete),
        undoLabel = stringResource(R.string.conversations_undo),
        onUndo = onUndoDelete,
        enabled = !connection.deleteCommitting,
        undoTag = "conversations-undo-delete",
      )
      if (selecting) XopcBatchActionBar(
        actions = listOf(
          XopcBatchAction(
            label = stringResource(R.string.conversations_archive),
            onClick = { onBatchConversations(selectedIds, "archive") },
            enabled = selectedIds.isNotEmpty() && !connection.batchConversationBusy,
            tag = "conversations-batch-archive",
          ),
          XopcBatchAction(
            label = stringResource(R.string.conversations_pin),
            onClick = { onBatchConversations(selectedIds, "pin") },
            enabled = selectedIds.isNotEmpty() && !connection.batchConversationBusy,
            tag = "conversations-batch-pin",
          ),
          XopcBatchAction(
            label = stringResource(R.string.conversations_rename),
            onClick = { selectedIds.singleOrNull()?.let(onBeginRename) },
            enabled = selectedIds.size == 1 && !connection.batchConversationBusy,
            tag = "conversations-batch-rename",
          ),
          XopcBatchAction(
            label = stringResource(R.string.conversations_delete),
            onClick = { confirmBatchDelete = true },
            enabled = selectedIds.isNotEmpty() && !connection.batchConversationBusy,
            destructive = true,
            tag = "conversations-batch-delete",
          ),
        ),
        modifier = Modifier.testTag("conversations-batch-bar"),
      )
      XopcPullToRefreshBox(
        isRefreshing = connection.conversationsLoading && connection.conversations.isNotEmpty(),
        onRefresh = { if (!connection.conversationsLoading && !connection.conversationsLoadingMore) onRefresh() },
        modifier = Modifier.fillMaxSize().testTag("conversations-refresh-gesture"),
      ) {
      LazyColumn(state = listState, modifier = Modifier.fillMaxSize().testTag("conversations-list"),
        contentPadding = PaddingValues(top = if (hasTopNotice) 0.dp else headerTopPadding, bottom = bottomChromeInset + 80.dp)) {
        val visibleGroups = ConversationGroups.group(ConversationGroups.visibleHistory(connection.conversations)
          .filterNot { connection.isConversationDeleting(it.id) || it.id == connection.me.agent?.conversationId })
        visibleGroups.forEachIndexed { groupIndex, group ->
          item(key = "section-${group.id}") {
            Text(conversationGroupLabel(group.id),
              style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
              fontSize = 12.sp,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.padding(
                top = if (groupIndex == 0) 6.dp else 18.dp,
                bottom = 8.dp,
                start = 4.dp,
              ))
          }
          group.items.forEachIndexed { itemIndex, conversation ->
            val taskGroup = connection.conversationTaskGroups[conversation.id]
              ?.takeIf { it.total > 0 && connection.conversationSearch.isBlank() }
            val taskExpanded = taskGroup != null && conversation.id !in collapsedTaskParents &&
              (conversation.id in expandedTaskParents || taskGroup.items.any {
                it.activeConversationId == connection.selectedConversationId
              })
            val showExpandedTasks = taskGroup != null && taskExpanded && !selecting &&
              connection.conversationSearch.isBlank() && taskGroup.items.isNotEmpty()
            val isFirstInGroup = itemIndex == 0
            val isLastSessionInGroup = itemIndex == group.items.lastIndex
            val rowAgentId = conversation.agentId?.takeIf { it.isNotBlank() } ?: connection.defaultAgentId
            val rowAgent = agentsById[rowAgentId]
            item(key = conversation.id) {
              val rowAgentName = rowAgent?.let { agentDisplayName(it) } ?: rowAgentId
              val secondaryAgentName = ConversationGroups.secondaryAgentName(
                agentId = rowAgentId,
                defaultAgentId = connection.defaultAgentId,
                displayName = rowAgentName,
              )
              val unreadItem = connection.conversationUnreadById[conversation.id]
              val rowUnreadCount = resolveConversationRowUnreadCount(
                unreadItem,
                conversation.unreadCount,
                connection.conversationUnreadSummaryLoaded,
              )
              val rowActiveRun = resolveConversationRowActiveRun(
                unreadItem,
                conversation.hasActiveRun,
                connection.conversationUnreadSummaryLoaded,
              )
              ConversationCard(conversation, showTime = true,
                groupId = group.id,
                isFirst = isFirstInGroup,
                isLast = isLastSessionInGroup && !showExpandedTasks,
                agentAvatar = connection.agentAvatars[rowAgentId],
                agentAvatarRef = rowAgent?.avatar.orEmpty(),
                agentId = rowAgentId,
                agentFallbackName = rowAgentName,
                secondaryAgentName = secondaryAgentName,
                unreadCount = rowUnreadCount,
                hasActiveRun = rowActiveRun,
                taskGroup = taskGroup, taskExpanded = taskExpanded,
                onToggleTasks = if (taskGroup == null) null else ({
                  if (taskExpanded) {
                    expandedTaskParents = expandedTaskParents - conversation.id
                    collapsedTaskParents = collapsedTaskParents + conversation.id
                  } else {
                    collapsedTaskParents = collapsedTaskParents - conversation.id
                    expandedTaskParents = expandedTaskParents + conversation.id
                  }
                }),
                onMenu = if (selecting) null else ({ menuConversationId = conversation.id }),
                selected = conversation.id == connection.selectedConversationId,
                selectionMode = selecting,
                selectionSelected = conversation.id in selectedIds,
                discardEnabled = connection.discardingDraftId == null && !connection.creatingConversation && !connection.sending,
                onClick = {
                  if (selecting) selectedIds = if (conversation.id in selectedIds)
                    selectedIds - conversation.id else selectedIds + conversation.id
                  else onSelectConversation(conversation.id)
                })
            }
            if (showExpandedTasks) {
              taskGroup.items.forEachIndexed { taskIndex, child ->
                val isLastTask = isLastSessionInGroup && taskIndex == taskGroup.items.lastIndex
                item(key = "task-${conversation.id}-${child.taskId}") {
                  ConversationTaskRow(child, isLast = isLastTask, onOpen = { id -> onSelectTaskChild(child.taskId, id) })
                }
              }
            }
          }
        }
        if (connection.conversationsHasMore) item {
          OutlinedButton(onClick = onLoadMore,
            enabled = !connection.conversationsLoading && !connection.conversationsLoadingMore,
            modifier = Modifier.fillMaxWidth().padding(top = 12.dp).testTag("conversations-load-more")) {
            if (connection.conversationsLoadingMore) BrandLoadingIndicator(extent = 20.dp)
            Text(stringResource(if (connection.conversationsLoadingMore) R.string.conversations_loading_more
              else R.string.conversations_load_more))
          }
        }
        if (connection.conversationsMoreError) item {
          Text(stringResource(R.string.conversations_more_error), color = MaterialTheme.colorScheme.error,
            modifier = Modifier.padding(top = 8.dp))
        }
      }
      }
      }
    }
    }
    if (!selecting && connection.pendingDeleteId == null) {
      BottomActionSearchBar(
        label = searchLabel,
        expanded = searchOpen,
        query = activeSearchQuery,
        onOpen = { searchOpen = true },
        onChange = { if (browsingGroups) groupQuery = it else onSearchChange(it) },
        onCollapse = ::collapseSearchKeepingFilter,
        onClose = ::closeSearch,
        bottomInset = bottomChromeInset,
        hasTabBarBelow = isConversationsRoot,
        searchButtonTag = "conversations-open-search",
        inputTag = "conversations-search",
        closeButtonTag = "conversations-clear",
        modifier = Modifier.align(Alignment.BottomCenter),
      ) {
        Surface(
          modifier = Modifier
            .height(ROOT_DOCK_CONTROL_HEIGHT)
            .testTag("conversations-capture-actions"),
          shape = CircleShape,
          color = floatingPillSurfaceColor(MaterialTheme.colorScheme),
        ) {
          Row(
            Modifier.padding(4.dp),
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            TextButton(
              onClick = {
                focusManager.clearFocus(force = true)
                expertPickerQuery = ""
                expertPickerOpen = true
              },
              modifier = Modifier.height(ROOT_DOCK_CONTROL_HEIGHT - 8.dp).testTag("conversations-choose-expert"),
              contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
              colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.onSurface),
            ) {
              Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                ActionIcon(R.drawable.material_contacts, size = 17.dp)
                Text(stringResource(R.string.conversations_choose_expert), maxLines = 1, overflow = TextOverflow.Ellipsis)
              }
            }
            Button(
              onClick = {
                focusManager.clearFocus(force = true)
                onCreateConversation()
              },
              modifier = Modifier.height(ROOT_DOCK_CONTROL_HEIGHT - 8.dp).testTag("chats-new"),
              contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
              enabled = !connection.creatingConversation,
              shape = CircleShape,
              colors = ButtonDefaults.buttonColors(
                containerColor = MaterialTheme.colorScheme.primaryContainer,
                contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
              ),
            ) {
              Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                ActionIcon(R.drawable.action_new_chat, size = 17.dp)
                Text(newConversationLabel, maxLines = 1, overflow = TextOverflow.Ellipsis)
              }
            }
          }
        }
      }
    }
    }
  }
}

internal fun resolveConversationRowUnreadCount(
  live: ConversationUnreadItem?,
  fallback: Int,
  summaryLoaded: Boolean,
): Int = (live?.unreadCount ?: if (summaryLoaded) 0 else fallback).coerceAtLeast(0)

internal fun resolveConversationRowActiveRun(
  live: ConversationUnreadItem?,
  fallback: Boolean,
  summaryLoaded: Boolean,
): Boolean = live?.hasActiveRun ?: if (summaryLoaded) false else fallback

@Composable
private fun ConversationCard(conversation: ConversationSummary, showTime: Boolean = false,
  groupId: String = "", isFirst: Boolean = true, isLast: Boolean = true,
  agentAvatar: Bitmap? = null, agentAvatarRef: String = "", agentId: String = "main",
  agentFallbackName: String = agentId, secondaryAgentName: String? = null,
  unreadCount: Int = 0, hasActiveRun: Boolean = false,
  onDiscard: (() -> Unit)? = null, onMenu: (() -> Unit)? = null, selected: Boolean = false,
  selectionMode: Boolean = false, selectionSelected: Boolean = false,
  taskGroup: ConversationTaskGroup? = null, taskExpanded: Boolean = false,
  onToggleTasks: (() -> Unit)? = null,
  discardEnabled: Boolean = true, onClick: () -> Unit, modifier: Modifier = Modifier) {
  val haptics = LocalHapticFeedback.current
  val locale = LocalConfiguration.current.locales[0]
  val contextMenuLabel = stringResource(R.string.conversations_more_actions)
  val taskExpandLabel = stringResource(R.string.conversations_expand_tasks)
  val taskCollapseLabel = stringResource(R.string.conversations_collapse_tasks)
  val shape = themedGroupItemCorners(16, isFirst, isLast)
  val displayTitle = if (conversation.isLocalDraft) stringResource(R.string.assistant_new_conversation) else conversation.title
  val trimmedTitle = displayTitle.trim()
  val isUntitledPlaceholder = trimmedTitle.isEmpty() || trimmedTitle == "新对话" ||
    trimmedTitle.equals("New chat", ignoreCase = true)
  val preview = conversation.lastMessagePreview?.trim().orEmpty()
  val showTaskPill = taskGroup != null && onToggleTasks != null && !selectionMode
  val hasSecondLine = hasActiveRun || preview.isNotEmpty() || secondaryAgentName != null ||
    conversation.status == "archived" || showTaskPill || unreadCount > 0
  val isZh = locale.language.equals("zh", ignoreCase = true)

  Surface(modifier = modifier.fillMaxWidth().clip(shape).testTag("conversation-row-${conversation.id}")
    .semantics {
      if (selectionMode) this.selected = selectionSelected
      if (onMenu != null) customActions = listOf(CustomAccessibilityAction(contextMenuLabel) {
        onMenu(); true
      })
    }.combinedClickable(onClick = onClick,
    onLongClick = onMenu?.let { action -> { haptics.performHapticFeedback(HapticFeedbackType.LongPress); action() } },
    onLongClickLabel = if (onMenu != null) stringResource(R.string.conversations_more_actions) else null),
    shape = shape,
    color = if (selected) MaterialTheme.colorScheme.primaryContainer
      else MaterialTheme.colorScheme.surfaceContainer) {
    Column(modifier = Modifier.fillMaxWidth()) {
      Column(modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
          if (selectionMode) Text(if (selectionSelected) "☑" else "□",
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.primary)
          if (secondaryAgentName != null) {
            AgentAvatar(
              avatar = agentAvatar,
              reference = agentAvatarRef,
              agentId = agentId,
              extent = 28.dp,
              active = false,
              fallbackName = agentFallbackName,
            )
          }
          Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
              Row(modifier = Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(5.dp),
                verticalAlignment = Alignment.CenterVertically) {
                if (conversation.status == "pinned") {
                  ActionIcon(R.drawable.action_pin, size = 13.dp, color = MaterialTheme.colorScheme.primary)
                }
                Text(displayTitle,
                  style = MaterialTheme.typography.titleMedium.copy(
                    fontSize = 15.5.sp,
                    fontWeight = if (unreadCount > 0) FontWeight.SemiBold else FontWeight.Medium,
                  ),
                  color = if (conversation.status == "archived" || isUntitledPlaceholder)
                    MaterialTheme.colorScheme.onSurfaceVariant
                  else MaterialTheme.colorScheme.onSurface,
                  maxLines = 1, overflow = TextOverflow.Ellipsis,
                  modifier = Modifier.weight(1f))
              }
              if (showTime) Text(conversationAgeLabel(conversation.updatedAt, groupId),
                style = MaterialTheme.typography.bodySmall.copy(fontSize = 12.sp, fontFeatureSettings = "tnum"),
                color = if (unreadCount > 0) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1)
            }
            if (hasSecondLine) {
              Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                if (hasActiveRun) {
                  Row(modifier = Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(5.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(6.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primary))
                    Text(stringResource(R.string.conversations_replying),
                      style = MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp),
                      color = MaterialTheme.colorScheme.primary, maxLines = 1)
                  }
                } else {
                  Row(modifier = Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(5.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    if (secondaryAgentName != null) {
                      Text(secondaryAgentName,
                        style = MaterialTheme.typography.labelSmall.copy(fontSize = 12.sp, fontWeight = FontWeight.Medium),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    if (secondaryAgentName != null && (preview.isNotEmpty() || conversation.status == "archived")) {
                      Text("·", style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    if (preview.isNotEmpty()) {
                      Text(preview,
                        style = MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1, overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false))
                    } else if (conversation.status == "archived") {
                      Text(stringResource(R.string.conversations_archived),
                        style = MaterialTheme.typography.labelSmall.copy(fontSize = 12.sp),
                        color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
                    }
                  }
                }
                if (showTaskPill) {
                  Surface(
                    onClick = onToggleTasks,
                    shape = CircleShape,
                    color = MaterialTheme.colorScheme.surfaceContainerLow,
                    modifier = Modifier.testTag("conversation-tasks-${conversation.id}").semantics {
                      contentDescription = if (taskExpanded) taskCollapseLabel else taskExpandLabel
                    },
                  ) {
                    Row(
                      modifier = Modifier.padding(start = 8.dp, end = 6.dp, top = 3.dp, bottom = 3.dp),
                      horizontalArrangement = Arrangement.spacedBy(3.dp),
                      verticalAlignment = Alignment.CenterVertically,
                    ) {
                      Text(
                        if (isZh) "${taskGroup.total} 任务" else "${taskGroup.total} tasks",
                        fontSize = 11.sp,
                        fontWeight = FontWeight.Medium,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                      )
                      Icon(painterResource(if (taskExpanded) R.drawable.action_chevron_down else R.drawable.action_chevron_right),
                        contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(12.dp).testTag("conversation-task-chevron-${conversation.id}"))
                    }
                  }
                }
                if (unreadCount > 0) {
                  Text(
                    text = if (unreadCount > 99) "99+" else unreadCount.toString(),
                    color = MaterialTheme.colorScheme.onPrimary,
                    fontSize = 10.sp,
                    lineHeight = 12.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    modifier = Modifier
                      .background(MaterialTheme.colorScheme.primary, CircleShape)
                      .padding(horizontal = 6.dp, vertical = 2.dp)
                      .testTag("conversation-unread-${conversation.id}"),
                  )
                }
              }
            }
          }
        }
        if (!showTime) Text(stringResource(R.string.conversations_message_count, conversation.messageCount),
          style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        if (onDiscard != null) TextButton(onClick = onDiscard, enabled = discardEnabled,
          modifier = Modifier.testTag("discard-draft-${conversation.id}")) {
          Text(stringResource(R.string.conversations_discard))
        }
      }
      if (!isLast) {
        HorizontalDivider(
          modifier = Modifier.padding(horizontal = 16.dp),
          thickness = 0.5.dp,
          color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.55f),
        )
      }
    }
  }
}

@Composable
private fun ConversationTaskRow(child: ConversationTaskChild, isLast: Boolean = true, onOpen: (String) -> Unit) {
  val status = child.runStatus ?: child.phase
  val label = when (status) {
    "running", "active", "verifying" -> stringResource(R.string.conversations_task_running)
    "completed", "succeeded", "closed" -> stringResource(R.string.conversations_task_completed)
    "failed" -> stringResource(R.string.conversations_task_failed)
    "backlog", "ready", "queued", "waiting" -> stringResource(R.string.conversations_task_waiting)
    else -> status
  }
  val shape = themedGroupItemCorners(16, isFirst = false, isLast = isLast)
  Surface(modifier = Modifier.fillMaxWidth().clip(shape), shape = shape, color = MaterialTheme.colorScheme.surfaceContainerLow) {
    Column(modifier = Modifier.fillMaxWidth()) {
      Row(modifier = Modifier.fillMaxWidth().heightIn(min = 44.dp)
        .clickable(enabled = child.activeConversationId != null) {
          child.activeConversationId?.let(onOpen)
        }.testTag("conversation-task-${child.taskId}")
        .padding(start = 28.dp, end = 16.dp, top = 8.dp, bottom = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(modifier = Modifier.size(6.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primary))
        Text(child.title, modifier = Modifier.weight(1f).testTag("conversation-task-title-${child.taskId}"), maxLines = 1, overflow = TextOverflow.Ellipsis,
          style = MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp), color = MaterialTheme.colorScheme.onSurfaceVariant)
        Text(label, maxLines = 1, style = MaterialTheme.typography.bodySmall.copy(fontSize = 12.sp),
          color = MaterialTheme.colorScheme.onSurfaceVariant)
      }
      if (!isLast) {
        HorizontalDivider(
          modifier = Modifier.padding(start = 28.dp, end = 16.dp),
          thickness = 0.5.dp,
          color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.55f),
        )
      }
    }
  }
}

@Composable
private fun conversationGroupLabel(id: String): String {
  val locale = LocalConfiguration.current.locales[0]
  return when (id) {
  "pinned" -> stringResource(R.string.conversations_pinned)
  "today" -> stringResource(R.string.conversations_today)
  "yesterday" -> stringResource(R.string.conversations_yesterday)
  "this_week" -> stringResource(R.string.conversations_this_week)
  "last_week" -> stringResource(R.string.conversations_last_week)
  "this_month" -> stringResource(R.string.conversations_this_month)
  "earlier" -> stringResource(R.string.conversations_earlier)
  else -> runCatching {
    YearMonth.parse(id).format(DateTimeFormatter.ofPattern("LLLL yyyy", locale))
  }.getOrDefault(id)
  }
}

@Composable
private fun conversationAgeLabel(updatedAt: String, groupId: String = ""): String {
  val locale = LocalConfiguration.current.locales[0]
  return ConversationGroups.formatTimestamp(updatedAt, locale, groupId)
}

@Composable
private fun ContextDetails(connection: ConnectionUiState, onRetry: () -> Unit,
  onLoadPanel: (String, String, String) -> Unit, onSetDirectory: () -> Unit,
  onAddFile: (ManagedFile) -> Unit, onCreateScope: (String?, String?) -> Unit,
  onLoadReferences: (String, String) -> Unit, onAddReference: (ReferencePickerItem) -> Boolean,
  initialMode: String = "context", initialKind: String = "note",
  onBackToOptions: () -> Unit, onClose: () -> Unit) {
  var mode by remember(connection.selectedConversationId, initialMode) { mutableStateOf(initialMode) }
  var kind by remember(connection.selectedConversationId, initialKind) { mutableStateOf(initialKind) }
  var query by remember(connection.selectedConversationId) { mutableStateOf("") }
  var filePath by remember(connection.selectedConversationId) { mutableStateOf("") }
  var fileAttachmentCount by remember(connection.selectedConversationId) { mutableIntStateOf(-1) }
  val panel = connection.contextPanel
  val summary = connection.context
  val sheetRows = when (mode) {
    "project" -> panel.projects.size + 1
    "environment" -> 2 + if (panel.environment?.worktreeUnavailableReason != null) 1 else 0
    "directory" -> (panel.directories?.entries?.count { it.isDirectory } ?: 0) + 3
    "references" -> 7
    else -> 2 + summary?.sources.orEmpty().size.coerceAtMost(5) +
      (if (summary?.environment != null) 1 else 0) +
      (if (summary?.project == null && summary?.task == null &&
        summary?.workingDirectoryLocked != true) 1 else 0)
  }
  val desiredHeight = when (mode) {
    "environment" -> if (panel.environment?.worktreeUnavailableReason != null) 336.dp else 272.dp
    "project" -> (132 + sheetRows * 68).dp.coerceIn(240.dp, 620.dp)
    "directory" -> (140 + sheetRows * 56).dp.coerceIn(300.dp, 620.dp)
    "references" -> 620.dp
    else -> if (connection.contextLoading || summary == null) 300.dp
      else (132 + sheetRows * 64).dp.coerceIn(280.dp, 620.dp)
  }
  val sheetHeight = minOf(desiredHeight, LocalConfiguration.current.screenHeightDp.dp * 0.84f)
  fun choose(next: String) {
    mode = next
    if (next == "project" || next == "environment") onLoadPanel(next, "", "")
    if (next == "directory") onLoadPanel(next, summary?.effectiveWorkspacePath.orEmpty(), "")
    if (next == "references") { kind = "note"; query = ""; onLoadReferences("note", "") }
  }
  LaunchedEffect(mode, kind, query, filePath) {
    if (mode == "references") {
      delay(250)
      if (kind == "file") onLoadPanel("files", filePath, query)
      else onLoadReferences(kind, query)
    }
  }
  LaunchedEffect(panel.mode, panel.saving) {
    if (mode == "directory" && panel.mode.isBlank() && !panel.saving) mode = "context"
  }
  LaunchedEffect(connection.draftAttachments.size, panel.saving) {
    if (fileAttachmentCount >= 0 && !panel.saving &&
      connection.draftAttachments.size > fileAttachmentCount) onClose()
  }
  BackHandler {
    if (mode != "context") mode = "context" else onBackToOptions()
  }
  Column(modifier = Modifier.fillMaxWidth().height(sheetHeight)
    .padding(start = 24.dp, end = 24.dp, top = 8.dp, bottom = 24.dp),
    verticalArrangement = Arrangement.spacedBy(12.dp)) {
    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
      Text(stringResource(R.string.assistant_context), modifier = Modifier.weight(1f),
        style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
      TextButton(onClick = onClose, modifier = Modifier.testTag("context-close")) {
        Text("×", style = MaterialTheme.typography.headlineMedium)
      }
    }
    if (mode == "references") {
      Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        listOf("note" to R.string.tab_notes, "task" to R.string.progress_tasks,
          "file" to R.string.notes_files).forEach { (value, label) ->
          TextButton(onClick = { kind = value; query = ""; filePath = "" },
            modifier = Modifier.weight(1f).testTag("context-reference-kind-$value")) {
            Text(stringResource(label), color = if (kind == value) MaterialTheme.colorScheme.primary
              else MaterialTheme.colorScheme.onSurfaceVariant)
          }
        }
      }
      OutlinedTextField(query, onValueChange = { if (it.length <= 4096) query = it },
        label = { Text(stringResource(R.string.assistant_reference_search)) },
        singleLine = true, modifier = Modifier.fillMaxWidth().testTag("context-reference-search"))
      if (kind == "file" && filePath.isNotBlank()) TextButton(onClick = {
        filePath = filePath.substringBeforeLast('/', "")
      }) { Text("‹ $filePath", maxLines = 1, overflow = TextOverflow.Ellipsis) }
      if (kind != "file" && connection.draftRefs.size >= 5) Text(
        stringResource(R.string.assistant_reference_limit), color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
    val busy = if (mode == "context") connection.contextLoading else if (mode == "references" && kind != "file")
      connection.referencePicker.loading else panel.loading || panel.saving
    val failed = if (mode == "context") connection.contextError else if (mode == "references" && kind != "file")
      connection.referencePicker.error else panel.error
    if (busy) BrandLoadingPanel(modifier = Modifier.testTag("context-loading"))
    if (failed) {
      Text(stringResource(R.string.assistant_context_error), color = MaterialTheme.colorScheme.error)
      TextButton(onClick = {
        when (mode) {
          "context" -> onRetry()
          "references" -> if (kind == "file") onLoadPanel("files", filePath, query)
            else onLoadReferences(kind, query)
          "directory" -> onLoadPanel("directory", panel.directories?.currentPath.orEmpty(), "")
          else -> onLoadPanel(mode, "", "")
        }
      }, modifier = Modifier.testTag("context-retry")) { Text(stringResource(R.string.assistant_context_retry)) }
    }
    LazyColumn(modifier = Modifier.weight(1f).fillMaxWidth(),
      verticalArrangement = Arrangement.spacedBy(8.dp)) {
      when (mode) {
        "context" -> if (summary != null) {
          item { Text(stringResource(R.string.assistant_context_hint),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
          item { ContextRow(summary.project?.title ?: stringResource(R.string.assistant_context_none),
            summary.task?.title.orEmpty(), "context-project", iconRes = R.drawable.action_folder) {
            choose("project")
          } }
          summary.environment?.let { environment -> item {
            ContextRow(if (environment.kind == "managed_worktree") "Worktree" else "Local",
              listOf(environment.rootPath, environment.branch.orEmpty()).filter(String::isNotBlank)
                .joinToString("\n"), "context-environment", iconRes = R.drawable.material_desktop_windows) {
              choose(if (summary.project != null) "environment" else "directory")
            }
          } }
          if (summary.project == null && summary.task == null && !summary.workingDirectoryLocked) item {
            ContextRow(stringResource(R.string.assistant_context_change_directory), "", "context-directory") {
              choose("directory")
            }
          }
          items(summary.sources, key = { it.id }) { source ->
            ContextRow(source.title.ifBlank { source.id }, if (source.unavailable)
              stringResource(R.string.assistant_context_unavailable) else "", "context-source-${source.id}",
              enabled = false, navigable = false, iconRes = R.drawable.tab_notes) {}
          }
          if (summary.sourcesHasMore) item { Text(stringResource(R.string.assistant_context_more_sources)) }
          item { ContextRow(stringResource(R.string.assistant_reference_title), "", "context-add-reference") {
            choose("references")
          } }
        }
        "project" -> {
          item { ContextRow(stringResource(R.string.assistant_context_none), "", "context-project-none") {
            if (summary?.project == null) onClose() else { onCreateScope(null, null); onClose() }
          } }
          items(panel.projects, key = { it.id }) { project ->
            ContextRow((if (summary?.project?.id == project.id) "✓ " else "") + project.name,
              project.description, "context-project-${project.id}") {
              if (summary?.project?.id == project.id) onClose()
              else { onCreateScope(project.id, null); onClose() }
            }
          }
        }
        "environment" -> {
          item { ContextRow("Local", "", "context-local", iconRes = R.drawable.action_folder,
            enabled = panel.environment?.localAvailable == true) {
            onCreateScope(summary?.project?.id, "local_checkout"); onClose()
          } }
          item { ContextRow("Worktree", panel.environment?.worktreeUnavailableReason.orEmpty(),
            "context-worktree", iconRes = R.drawable.action_folder,
            enabled = panel.environment != null &&
              panel.environment.worktreeUnavailableReason == null) {
            onCreateScope(summary?.project?.id, "managed_worktree"); onClose()
          } }
        }
        "directory" -> {
          panel.directories?.let { page ->
            item { Text(page.currentPath, color = MaterialTheme.colorScheme.onSurfaceVariant) }
            page.parentPath?.let { parent -> item { ContextRow("↑", parent, "context-directory-parent") {
              onLoadPanel("directory", parent, "")
            } } }
            items(page.entries.filter { it.isDirectory }, key = { it.absolutePath }) { entry ->
              ContextRow(entry.name, entry.absolutePath, "context-directory-${entry.name}") {
                onLoadPanel("directory", entry.absolutePath, "")
              }
            }
          }
        }
        "references" -> if (kind == "file") {
          items(panel.files, key = { it.id }) { file ->
            ContextRow(file.name, file.relativePath, "context-file-${file.id}",
              enabled = !panel.saving && connection.draftAttachments.none {
                it.workspaceRelativePath == file.relativePath
              }) {
              if (file.kind == "directory") filePath = file.relativePath
              else { fileAttachmentCount = connection.draftAttachments.size; onAddFile(file) }
            }
          }
        } else {
          items(connection.referencePicker.items, key = { it.kind + it.id }) { ref ->
            ContextRow(ref.title, ref.description, "context-reference-${ref.kind}-${ref.id}",
              enabled = connection.draftRefs.size < 5 &&
                connection.draftRefs.none { it.kind == ref.kind && it.sourceId == ref.id }) {
              if (onAddReference(ref)) onClose()
            }
          }
        }
      }
    }
    if (mode == "directory" && panel.directories?.currentPath?.isNotBlank() == true &&
      summary?.workingDirectoryLocked != true) Button(onClick = onSetDirectory,
      enabled = !panel.loading && !panel.saving,
      modifier = Modifier.fillMaxWidth().testTag("context-use-directory")) {
      Text(stringResource(R.string.assistant_context_use_directory))
    }
  }
}

@Composable
private fun SessionFilesDetails(panel: ContextPanelUiState,
  onLoadPanel: (String, String, String) -> Unit,
  onLoadContent: suspend (String) -> ByteArray, onClose: () -> Unit) {
  var path by remember { mutableStateOf("") }
  var query by remember { mutableStateOf("") }
  var selected by remember { mutableStateOf<ManagedFile?>(null) }
  val content by produceState<ByteArray?>(initialValue = null, selected?.id) {
    value = null
    val file = selected ?: return@produceState
    value = try { onLoadContent(file.id) }
      catch (error: CancellationException) { throw error }
      catch (_: Exception) { byteArrayOf() }
  }
  BackHandler(enabled = selected != null || path.isNotBlank()) {
    if (selected != null) selected = null
    else {
      path = path.substringBeforeLast('/', "")
      onLoadPanel("files", path, query)
    }
  }
  Column(modifier = Modifier.fillMaxWidth().fillMaxHeight(0.9f)
    .padding(vertical = 8.dp),
    verticalArrangement = Arrangement.spacedBy(12.dp)) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(horizontal = XopcDesignTokens.SheetPaddingX),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Text(stringResource(R.string.assistant_session_files),
        style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold,
        modifier = Modifier.weight(1f))
      TextButton(onClick = onClose) { Text("×") }
    }
    if (selected == null) {
      Column(
        modifier = Modifier.fillMaxWidth().weight(1f).padding(horizontal = XopcDesignTokens.SheetPaddingX),
        verticalArrangement = Arrangement.spacedBy(12.dp),
      ) {
      OutlinedTextField(query, onValueChange = { query = it.take(4096) },
        modifier = Modifier.fillMaxWidth().testTag("session-files-search"),
        label = { Text(stringResource(R.string.assistant_reference_search)) },
        singleLine = true, keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { onLoadPanel("files", path, query) }))
      Text(if (path.isBlank()) stringResource(R.string.assistant_session_files) else path,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        maxLines = 1, overflow = TextOverflow.Ellipsis)
      if (panel.loading) BrandLoadingPanel(modifier = Modifier.testTag("session-files-loading"))
      if (panel.error) {
        Text(stringResource(R.string.assistant_context_error), color = MaterialTheme.colorScheme.error)
        TextButton(onClick = { onLoadPanel("files", path, query) }, enabled = !panel.loading,
          modifier = Modifier.testTag("session-files-retry")) {
          Text(stringResource(R.string.assistant_context_retry))
        }
      }
      LazyColumn(modifier = Modifier.weight(1f),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (!panel.loading && !panel.error && panel.files.isEmpty()) item {
          Text(stringResource(R.string.notes_files_empty),
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        items(panel.files, key = { it.id }) { file ->
          ContextRow(file.name, file.relativePath, "session-file-${file.id}",
            iconRes = if (file.kind == "directory") R.drawable.action_folder else R.drawable.tab_notes) {
            if (file.kind == "directory") {
              path = file.relativePath
              onLoadPanel("files", path, query)
            } else selected = file
          }
        }
      }
      }
    } else {
      val file = selected!!
      Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = XopcDesignTokens.SheetPaddingX),
        verticalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        Text(file.name, style = MaterialTheme.typography.titleMedium)
        Text(file.relativePath, style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant)
      }
      if (content == null) BrandLoadingPanel(modifier = Modifier.testTag("session-file-loading"))
      else if (content!!.isEmpty()) Text(
        stringResource(R.string.notes_file_preview_unavailable),
        modifier = Modifier.padding(horizontal = XopcDesignTokens.SheetPaddingX),
      )
      else if (isBitmapPreview(file.name, file.mimeType)) {
        val bytes = content!!
        val decoded by produceState<Pair<Boolean, Bitmap?>>(false to null, bytes) {
          value = true to withContext(Dispatchers.Default) { decodeChatThumbnail(bytes, 2048) }
        }
        val bitmap = decoded.second
        if (!decoded.first) BrandLoadingPanel(modifier = Modifier.testTag("session-file-loading"))
        else if (bitmap != null) Image(bitmap.asImageBitmap(), file.name,
          modifier = Modifier.fillMaxWidth().weight(1f).testTag("session-file-image"),
          contentScale = ContentScale.Fit)
        else Text(
          stringResource(R.string.notes_file_preview_unavailable),
          modifier = Modifier.padding(horizontal = XopcDesignTokens.SheetPaddingX),
        )
      } else FilePreviewContent(file.name, file.mimeType, content!!,
        modifier = Modifier.fillMaxWidth().weight(1f).testTag("session-file-preview"))
    }
  }
}

@Composable
internal fun ContextRow(title: String, subtitle: String, tag: String, enabled: Boolean = true,
  iconRes: Int? = null, compact: Boolean = false, navigable: Boolean = true,
  flat: Boolean = false, showChevron: Boolean = true,
  onClick: () -> Unit) {
  TextButton(onClick = onClick, enabled = enabled,
    modifier = Modifier.fillMaxWidth().heightIn(min = if (compact) 52.dp else 64.dp)
      .background(if (flat) Color.Transparent else MaterialTheme.colorScheme.surface,
        RoundedCornerShape(if (compact) 12.dp else 14.dp))
      .testTag(tag), contentPadding = PaddingValues(horizontal = if (compact) 12.dp else 16.dp,
      vertical = if (compact) 6.dp else 12.dp)) {
    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(if (compact) 10.dp else 12.dp)) {
      if (iconRes != null) Icon(painterResource(iconRes), contentDescription = null,
        modifier = Modifier.size(if (compact) 20.dp else 23.dp),
        tint = MaterialTheme.colorScheme.onSurfaceVariant)
      Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(title, color = MaterialTheme.colorScheme.onSurface,
          style = if (compact && flat) MaterialTheme.typography.bodyMedium.copy(fontSize = 15.sp, lineHeight = 21.sp)
            else if (compact) MaterialTheme.typography.bodyMedium else MaterialTheme.typography.bodyLarge,
          fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (subtitle.isNotBlank()) Text(subtitle, style = if (flat)
          MaterialTheme.typography.bodySmall.copy(fontSize = 13.sp, lineHeight = 18.sp)
          else MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 2,
          overflow = TextOverflow.Ellipsis)
      }
      if (navigable && showChevron) ActionIcon(R.drawable.action_chevron_right, color = MaterialTheme.colorScheme.onSurfaceVariant, size = 16.dp)
    }
  }
}

@Composable
private fun PairingScreen(
  title: String,
  connection: ConnectionUiState,
  onPair: (String) -> Unit,
  onCancelPairing: () -> Unit,
  onScanPairing: () -> Unit,
  scanning: Boolean,
  scanError: Boolean,
  insets: PaddingValues,
  onBack: (() -> Unit)? = null,
  onSettings: (() -> Unit)? = null,
) {
  // The invitation carries a secret. Keep the draft in memory, not saved instance state.
  var invitation by remember { mutableStateOf("") }
  var manualEntry by rememberSaveable { mutableStateOf(false) }
  var showHelp by rememberSaveable { mutableStateOf(false) }
  var dismissedError by remember { mutableStateOf<String?>(null) }
  val busy = connection.pairing || connection.restoring || scanning
  val secondary = manualEntry || showHelp || onBack != null
  val closeSecondary = {
    if (manualEntry || showHelp) {
      manualEntry = false; showHelp = false; dismissedError = connection.error
    }
    else onBack?.invoke()
    Unit
  }
  BackHandler(enabled = secondary && !busy, onBack = closeSecondary)
  Column(modifier = Modifier.fillMaxSize().padding(insets)) {
    Row(modifier = Modifier.fillMaxWidth().height(56.dp)
      .padding(start = 16.dp, end = 12.dp),
      verticalAlignment = Alignment.CenterVertically) {
      if (!secondary) {
        Image(painterResource(R.drawable.brand_mark), contentDescription = "xopc",
          modifier = Modifier.size(32.dp))
        Text("xopc", style = MaterialTheme.typography.titleLarge,
          fontWeight = FontWeight.Medium, modifier = Modifier.padding(start = 8.dp))
      }
      Spacer(modifier = Modifier.weight(1f))
      if (onSettings != null) IconButton(onClick = onSettings, enabled = !busy,
        modifier = Modifier.size(44.dp).testTag("pairing-settings")) {
        Icon(painterResource(R.drawable.action_settings),
          contentDescription = stringResource(R.string.settings_title),
          tint = MaterialTheme.colorScheme.onSurfaceVariant)
      }
    }
    Column(modifier = Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState())
      .padding(horizontal = 24.dp)) {
      Text(when {
        connection.pairing || connection.restoring -> stringResource(
          if (connection.confirmationCode != null) R.string.pairing_waiting
          else R.string.pairing_connecting)
        showHelp -> stringResource(R.string.pairing_help_title)
        manualEntry -> stringResource(R.string.pairing_manual_title)
        onBack != null -> title
        else -> stringResource(R.string.pairing_title)
      }, style = MaterialTheme.typography.headlineLarge, fontWeight = FontWeight.Bold,
        modifier = Modifier.fillMaxWidth().padding(top = 40.dp).testTag("pairing-title"))
      Text(when {
        connection.pairing || connection.restoring -> stringResource(
          if (connection.confirmationCode != null) R.string.pairing_approve_hint
          else R.string.pairing_connecting_hint)
        showHelp -> stringResource(R.string.pairing_help_steps)
        manualEntry -> stringResource(R.string.pairing_manual_hint)
        else -> stringResource(R.string.pairing_hint)
      }, style = MaterialTheme.typography.bodyLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.fillMaxWidth().padding(top = 16.dp))
      connection.confirmationCode?.let { code ->
        Column(modifier = Modifier.fillMaxWidth().padding(top = 32.dp)
          .background(MaterialTheme.colorScheme.surfaceContainer, themedCorners(20))
          .padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.spacedBy(12.dp)) {
          Text(code, style = MaterialTheme.typography.headlineLarge,
            letterSpacing = 6.sp, modifier = Modifier.testTag("pairing-confirmation-code"))
          Text(stringResource(R.string.pairing_compare),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
      }
      if (manualEntry && !connection.pairing && !connection.restoring) {
        BasicTextField(invitation, { invitation = it }, enabled = !scanning,
          modifier = Modifier.fillMaxWidth().height(112.dp).padding(top = 24.dp)
            .background(MaterialTheme.colorScheme.surfaceContainer, themedCorners(16))
            .padding(16.dp).testTag("pairing-link"),
          textStyle = MaterialTheme.typography.bodyMedium.copy(
            color = MaterialTheme.colorScheme.onSurface), maxLines = 5,
          decorationBox = { inner -> Box {
            if (invitation.isEmpty()) Text(stringResource(R.string.pairing_link_label),
              color = MaterialTheme.colorScheme.onSurfaceVariant)
            inner()
          } })
      }
      if ((connection.error != null && connection.error != dismissedError) ||
        (scanError && !manualEntry && !showHelp)) Text(stringResource(when {
        scanError && !manualEntry && !showHelp -> R.string.pairing_scan_error
        connection.error == "PAIRING_EXPIRED" -> R.string.pairing_error_expired
        connection.error == "PAIRING_REJECTED" -> R.string.pairing_error_rejected
        connection.error == "GATEWAY_IDENTITY_MISMATCH" -> R.string.pairing_error_identity
        connection.error == "INVALID_INVITATION" ||
          connection.error == "INVALID_SECURE_ORIGIN" -> R.string.pairing_error_link
        else -> R.string.pairing_error
      }), color = MaterialTheme.colorScheme.error,
        modifier = Modifier.fillMaxWidth().padding(top = 24.dp).testTag("pairing-error"))
    }
    Column(modifier = Modifier.fillMaxWidth()
      .padding(start = 24.dp, end = 24.dp, bottom = 24.dp),
      verticalArrangement = Arrangement.spacedBy(8.dp),
      horizontalAlignment = Alignment.CenterHorizontally) {
      when {
        connection.pairing -> TextButton(onClick = onCancelPairing,
          modifier = Modifier.fillMaxWidth().height(48.dp).testTag("pairing-cancel")) {
          Text(stringResource(R.string.progress_cancel))
        }
        connection.restoring -> BrandLoadingIndicator(
          modifier = Modifier.testTag("pairing-progress"))
        showHelp -> Button(onClick = closeSecondary,
          modifier = Modifier.fillMaxWidth().height(52.dp).testTag("pairing-ready")) {
          Text(stringResource(R.string.pairing_ready))
        }
        manualEntry -> Button(onClick = { dismissedError = null; onPair(invitation.trim()) },
          enabled = invitation.isNotBlank() && !scanning,
          modifier = Modifier.fillMaxWidth().height(52.dp).testTag("pairing-submit")) {
          Text(stringResource(R.string.pairing_connect))
        }
        else -> {
          Button(onClick = { dismissedError = connection.error; onScanPairing() }, enabled = !scanning,
            modifier = Modifier.fillMaxWidth().height(52.dp).testTag("pairing-scan")) {
            Text(if (scanning) stringResource(R.string.pairing_scanning)
              else stringResource(R.string.pairing_scan))
          }
          TextButton(onClick = { manualEntry = true; dismissedError = connection.error }, enabled = !scanning,
            modifier = Modifier.fillMaxWidth().height(48.dp).testTag("pairing-manual")) {
            Text(stringResource(R.string.pairing_manual))
          }
          TextButton(onClick = { showHelp = true; dismissedError = connection.error }, enabled = !scanning,
            modifier = Modifier.fillMaxWidth().height(44.dp).testTag("pairing-help")) {
            Text(stringResource(R.string.pairing_help))
          }
        }
      }
      Text(stringResource(R.string.pairing_requirement),
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(top = 20.dp))
    }
  }
}


private enum class MoreEntry(val id: String, val label: Int, val profile: Boolean = false) {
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

private fun readMoreOrder(saved: String?): List<MoreEntry> {
  val defaults = MoreEntry.entries
  val entriesById = defaults.associateBy { it.id }
  return (saved.orEmpty().split(',').mapNotNull(entriesById::get) + defaults).distinct()
}

private data class MoreCardDrag(val entry: MoreEntry, val start: Offset, val travel: Offset = Offset.Zero) {
  val location: Offset get() = start + travel
}

@Composable
private fun MobileMoreScreen(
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
private fun MoreHeaderButton(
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
private fun MoreCard(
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

@Composable
private fun ReferencePickerSheetContent(
  connection: ConnectionUiState,
  referenceKind: String,
  referenceQuery: String,
  onReferenceKindChange: (String?) -> Unit,
  onReferenceQueryChange: (String) -> Unit,
  onLoadContextPanel: (String, String, String) -> Unit,
  onAddContextFile: (ManagedFile) -> Unit,
  onLoadReferences: (String, String) -> Unit,
  onAddDraftRef: (ReferencePickerItem) -> Boolean,
) {
  var filePath by remember(connection.selectedConversationId) { mutableStateOf("") }
  var fileAttachmentCount by remember { mutableIntStateOf(-1) }
  val panel = connection.contextPanel
  LaunchedEffect(referenceKind, referenceQuery, filePath) {
    if (referenceKind == "file") {
      if (referenceQuery.isNotEmpty()) delay(250)
      onLoadContextPanel("files", filePath, referenceQuery)
    }
  }
  LaunchedEffect(connection.draftAttachments.size, panel.saving) {
    if (fileAttachmentCount >= 0 && !panel.saving &&
      connection.draftAttachments.size > fileAttachmentCount) onReferenceKindChange(null)
  }
  val referenceOptions = listOf(
    "note" to R.string.assistant_action_reference_note,
    "task" to R.string.assistant_action_reference_task,
    "file" to R.string.assistant_action_reference_file,
  ).map { (kind, label) -> SegmentOption(kind, stringResource(label), "assistant-reference-tab-$kind") }
  val referenceMotionAllowed = rememberMotionAllowed()
  val referenceScope = rememberCoroutineScope()
  val referencePager = androidx.compose.foundation.pager.rememberPagerState(
    initialPage = referenceOptions.indexOfFirst { it.value == referenceKind }.coerceAtLeast(0),
    pageCount = { referenceOptions.size },
  )
  val latestReferenceKind by rememberUpdatedState(referenceKind)
  fun selectReferenceKind(kind: String) {
    if (kind == referenceKind) return
    filePath = ""
    onReferenceQueryChange("")
    onReferenceKindChange(kind)
    val target = referenceOptions.indexOfFirst { it.value == kind }
    if (target >= 0 && referencePager.currentPage != target) {
      referenceScope.launch {
        if (xopcPagerAnimated(referenceMotionAllowed, target - referencePager.currentPage)) referencePager.animateScrollToPage(target)
        else referencePager.scrollToPage(target)
      }
    }
  }
  LaunchedEffect(referencePager) {
    androidx.compose.runtime.snapshotFlow { referencePager.settledPage }.collect { index ->
      val target = referenceOptions.getOrNull(index)?.value ?: return@collect
      if (target != latestReferenceKind) {
        filePath = ""
        onReferenceQueryChange("")
        onReferenceKindChange(target)
      }
    }
  }
  LaunchedEffect(referenceKind) {
    val target = referenceOptions.indexOfFirst { it.value == referenceKind }
    if (target >= 0 && referencePager.currentPage != target) {
      if (xopcPagerAnimated(referenceMotionAllowed, target - referencePager.currentPage)) referencePager.animateScrollToPage(target)
      else referencePager.scrollToPage(target)
    }
  }
  Column(modifier = Modifier.fillMaxWidth().fillMaxHeight(0.85f).padding(horizontal = 20.dp, vertical = 12.dp),
    verticalArrangement = Arrangement.spacedBy(8.dp)) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
      Text(stringResource(R.string.assistant_reference_title), style = MaterialTheme.typography.titleMedium,
        modifier = Modifier.weight(1f))
      TextButton(onClick = { onReferenceKindChange(null) }, enabled = !panel.saving) { Text(stringResource(R.string.assistant_close)) }
    }
    SegmentedTabs(
      referenceOptions,
      referenceKind, ::selectReferenceKind,
      enabled = !panel.saving, swipeToSelect = true, pager = referencePager,
    )
    OutlinedTextField(value = referenceQuery, onValueChange = { if (it.length <= 4096) onReferenceQueryChange(it) },
      label = { Text(stringResource(R.string.assistant_reference_search)) },
      modifier = Modifier.fillMaxWidth().testTag("assistant-reference-search"), singleLine = true, enabled = !panel.saving)
    if (referenceKind != "file" && connection.draftRefs.size >= 5) Text(stringResource(R.string.assistant_reference_limit),
      style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    androidx.compose.foundation.pager.HorizontalPager(
      state = referencePager,
      modifier = Modifier.weight(1f).fillMaxWidth().testTag("assistant-reference-pager"),
      key = { referenceOptions[it].value },
      userScrollEnabled = !panel.saving,
      flingBehavior = androidx.compose.foundation.pager.PagerDefaults.flingBehavior(referencePager, snapPositionalThreshold = 0.33f),
    ) { pageIndex ->
      val pageKind = referenceOptions[pageIndex].value
      if (pageKind != referenceKind) {
        Box(Modifier.fillMaxSize()) { BrandLoadingPanel(minHeight = 120.dp) }
      } else Column(Modifier.fillMaxSize()) {
        if (pageKind == "file") {
          if (filePath.isNotBlank()) TextButton(onClick = {
            filePath = filePath.substringBeforeLast('/', "")
            onReferenceQueryChange("")
          }, enabled = !panel.saving, modifier = Modifier.testTag("assistant-reference-file-parent")) {
            Text("‹ $filePath", maxLines = 1, overflow = TextOverflow.Ellipsis)
          }
          val matchingFiles = panel.gatewayId == connection.profile?.gatewayId &&
            panel.conversationId == connection.selectedConversationId && panel.mode == "files" &&
            panel.filePath == filePath && panel.fileQuery == referenceQuery
          if (!matchingFiles || panel.loading) BrandLoadingPanel(minHeight = 120.dp)
          else {
            if (panel.error) {
              Text(stringResource(R.string.assistant_reference_error), color = MaterialTheme.colorScheme.error)
              TextButton(onClick = { onLoadContextPanel("files", filePath, referenceQuery) }, enabled = !panel.saving,
                modifier = Modifier.testTag("assistant-reference-retry")) {
                Text(stringResource(R.string.assistant_context_retry))
              }
            }
            if (!panel.error && panel.files.isEmpty()) Text(stringResource(R.string.assistant_reference_empty),
              color = MaterialTheme.colorScheme.onSurfaceVariant)
            if (panel.saving) BrandLoadingPanel(minHeight = 48.dp)
            LazyColumn(Modifier.weight(1f).fillMaxWidth()) {
              items(panel.files, key = { it.id }) { file ->
                val directory = file.kind == "directory"
                val added = connection.draftAttachments.any { it.workspaceRelativePath == file.relativePath }
                ContextRow(file.name, file.relativePath, "assistant-reference-file-${file.id}",
                  iconRes = if (directory) R.drawable.action_folder else R.drawable.tab_notes,
                  enabled = !panel.saving && !connection.sending && !connection.attachmentLoading &&
                    connection.pendingInput == null && (directory || (!added && connection.draftAttachments.size < 10))) {
                  if (directory) { filePath = file.relativePath; onReferenceQueryChange("") }
                  else { fileAttachmentCount = connection.draftAttachments.size; onAddContextFile(file) }
                }
              }
            }
          }
        } else {
          val picker = connection.referencePicker
          val matching = picker.gatewayId == connection.profile?.gatewayId &&
            picker.conversationId == connection.selectedConversationId &&
            picker.kind == pageKind && picker.query == referenceQuery.trim()
          if (!matching || picker.loading) BrandLoadingPanel(minHeight = 120.dp)
          else if (picker.error) {
            Text(stringResource(R.string.assistant_reference_error), color = MaterialTheme.colorScheme.error)
            TextButton(onClick = { onLoadReferences(pageKind, referenceQuery) },
              modifier = Modifier.testTag("assistant-reference-retry")) {
              Text(stringResource(R.string.assistant_context_retry))
            }
          } else if (picker.items.isEmpty()) {
            Text(stringResource(R.string.assistant_reference_empty),
              color = MaterialTheme.colorScheme.onSurfaceVariant)
          } else LazyColumn(modifier = Modifier.weight(1f).fillMaxWidth()) {
            items(picker.items, key = { it.kind + ":" + it.id }) { item ->
              val alreadyAdded = connection.draftRefs.any { it.kind == item.kind && it.sourceId == item.id }
              TextButton(onClick = { if (onAddDraftRef(item)) onReferenceKindChange(null) },
                enabled = !alreadyAdded && connection.draftRefs.size < 5 && !connection.sending &&
                  connection.pendingInput == null,
                modifier = Modifier.fillMaxWidth().heightIn(min = 56.dp)
                  .testTag("assistant-reference-${item.kind}-${item.id}")) {
                Column(modifier = Modifier.fillMaxWidth()) {
                  Text(item.title.ifBlank { stringResource(R.string.notes_untitled) }, maxLines = 1,
                    overflow = TextOverflow.Ellipsis)
                  if (item.description.isNotBlank()) Text(item.description,
                    style = MaterialTheme.typography.bodySmall, maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
              }
            }
          }
        }
      }
    }
  }
}
