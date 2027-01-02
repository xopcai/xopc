package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.AutomationRunEvent
import ai.xopc.mobile.gateway.AutomationRunSummary
import ai.xopc.mobile.gateway.AutomationSummary
import ai.xopc.mobile.gateway.BrowserInputFormView
import ai.xopc.mobile.gateway.BrowserTakeoverView
import ai.xopc.mobile.gateway.ConversationAgent
import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.util.UUID
import kotlinx.coroutines.delay

internal sealed interface AutomationTimelineEntry {
  val sortTimeMs: Long
  val orderBucket: Int
  val tieOrder: Int
  val key: String

  data class RunEntry(
    val run: AutomationRunSummary,
    override val sortTimeMs: Long,
    override val tieOrder: Int = 0,
  ) : AutomationTimelineEntry {
    override val orderBucket: Int = 0
    override val key: String = "automation-run-${run.id}"
  }

  data class ChatEntry(
    val index: Int,
    val message: ConversationMessage,
    override val sortTimeMs: Long,
  ) : AutomationTimelineEntry {
    override val orderBucket: Int = 1
    override val tieOrder: Int = index
    override val key: String = message.renderId
  }

  sealed interface BrowserEntry : AutomationTimelineEntry {
    val runId: String
    val isTerminal: Boolean
    override val orderBucket: Int get() = 2
    override val tieOrder: Int get() = 0

    data class Input(val form: BrowserInputFormView) : BrowserEntry {
      override val key = "browser-input-form-${form.formId}"
      override val sortTimeMs get() = form.createdAt
      override val runId get() = form.runId
      override val isTerminal get() = !form.isActive
    }

    data class Takeover(val takeover: BrowserTakeoverView) : BrowserEntry {
      override val key = "browser-takeover-${takeover.assistanceId}"
      override val sortTimeMs get() = takeover.createdAt
      override val runId get() = takeover.runId
      override val isTerminal get() = takeover.isTerminal
    }
  }
}

internal fun sortAutomationRunsChronologically(
  runs: List<AutomationRunSummary>,
): List<AutomationRunSummary> {
  // Backend returns runs newest-first; reversing before sorting ensures deterministic oldest-first
  // tie-breaking when two runs share a timestamp or omit timestamps.
  val total = runs.size
  return runs.withIndex()
    .sortedWith(
      compareBy<IndexedValue<AutomationRunSummary>> { it.value.startedAtMs ?: it.value.createdAtMs ?: 0L }
        .thenBy { it.value.createdAtMs ?: 0L }
        .thenBy { total - 1 - it.index }
        .thenBy { it.value.id },
    )
    .map { it.value }
}

internal fun interleaveAutomationTimeline(
  runs: List<AutomationRunSummary>,
  messages: List<ConversationMessage>,
): List<AutomationTimelineEntry> {
  val sortedRuns = sortAutomationRunsChronologically(runs)
  val runEntries = sortedRuns.mapIndexed { index, run ->
    AutomationTimelineEntry.RunEntry(
      run = run,
      sortTimeMs = run.startedAtMs ?: run.createdAtMs ?: 0L,
      tieOrder = index,
    )
  }
  // Anchor null-timestamp messages: keep trailing live/optimistic messages at Long.MAX_VALUE,
  // while anchoring any in-between null-timestamp message to the last known timestamp so it
  // stays in chronological conversation order.
  val lastTimestampedIndex = messages.indexOfLast { it.timestampMs != null }
  var anchorMs = 0L
  val chatEntries = messages.mapIndexed { index, message ->
    val ts = message.timestampMs
    val sortMs = when {
      ts != null -> {
        anchorMs = ts
        ts
      }
      index < lastTimestampedIndex -> anchorMs
      else -> Long.MAX_VALUE
    }
    AutomationTimelineEntry.ChatEntry(
      index = index,
      message = message,
      sortTimeMs = sortMs,
    )
  }
  return (runEntries + chatEntries).sortedWith(
    compareBy<AutomationTimelineEntry> { it.sortTimeMs }
      .thenBy { it.orderBucket }
      .thenBy { it.tieOrder }
      .thenBy { it.key },
  )
}

internal fun isAutomationRunActive(status: String): Boolean =
  status in setOf("queued", "running", "cancelling")

internal fun isAutomationRunRetryable(status: String): Boolean =
  status in setOf("failed", "timeout", "timed_out", "cancelled")

internal fun formatRunDurationShort(durationMs: Long?): String? {
  val ms = durationMs?.takeIf { it >= 0 } ?: return null
  val totalSec = (ms / 1000L).coerceAtLeast(1L)
  val min = totalSec / 60L
  val sec = totalSec % 60L
  return if (min > 0) "${min}m${sec}s" else "${totalSec}s"
}

@Composable
internal fun AutomationConversationHeader(
  item: AutomationSummary?,
  busy: Boolean,
  onBack: () -> Unit,
  onRunNow: () -> Unit,
  onOpenSettings: () -> Unit,
  applyStatusBarInsets: Boolean = true,
  modifier: Modifier = Modifier,
) {
  val scheme = MaterialTheme.colorScheme
  Row(
    modifier = modifier
      .fillMaxWidth()
      .then(
        if (applyStatusBarInsets) Modifier.windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top))
        else Modifier,
      )
      .padding(horizontal = XopcDesignTokens.PagePaddingX, vertical = 8.dp)
      .testTag("automation-conversation-header"),
    horizontalArrangement = Arrangement.SpaceBetween,
    verticalAlignment = Alignment.CenterVertically,
  ) {
    XopcHeaderIconButton(
      onClick = onBack,
      modifier = Modifier.testTag("automation-conversation-back"),
    ) {
      ActionIcon(
        R.drawable.action_chevron_left,
        contentDescription = stringResource(R.string.progress_back),
        color = scheme.onSurface,
        size = XopcDesignTokens.IconHeader,
      )
    }
    Surface(
      shape = CircleShape,
      color = floatingPillSurfaceColor(scheme),
      modifier = Modifier
        .height(XopcDesignTokens.ButtonHeightMd)
        .testTag("automation-conversation-actions-pill"),
    ) {
      Row(
        modifier = Modifier.padding(horizontal = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
      ) {
        if (item == null || item.canRun) {
          IconButton(
            onClick = onRunNow,
            enabled = item != null && item.canRun && !busy,
            modifier = Modifier
              .size(38.dp)
              .testTag("automation-header-run-now"),
          ) {
            ActionIcon(
              R.drawable.action_play,
              contentDescription = stringResource(R.string.automation_run_now),
              color = if (item != null && item.canRun && !busy) scheme.onSurface else scheme.onSurfaceVariant.copy(alpha = 0.4f),
              size = 18.dp,
            )
          }
        }
        IconButton(
          onClick = onOpenSettings,
          enabled = item != null,
          modifier = Modifier
            .size(38.dp)
            .testTag("automation-header-settings"),
        ) {
          ActionIcon(
            R.drawable.action_more_horizontal,
            contentDescription = stringResource(R.string.automation_settings),
            color = if (item != null) scheme.onSurface else scheme.onSurfaceVariant.copy(alpha = 0.4f),
            size = XopcDesignTokens.IconHeader,
          )
        }
      }
    }
  }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun AutomationRunTimelineEntry(
  run: AutomationRunSummary,
  automationName: String,
  readOnly: Boolean,
  actionBusy: Boolean,
  onOpenSheet: () -> Unit,
  onOpenDiagnostics: () -> Unit,
  onCopyText: (String) -> Unit,
  onRepairWithAda: (() -> Unit)?,
  onCancelRun: () -> Unit,
  onRerun: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val scheme = MaterialTheme.colorScheme
  var confirmCancel by rememberSaveable(run.id) { mutableStateOf(false) }
  val active = isAutomationRunActive(run.status)
  val failed = run.status in setOf("failed", "timeout", "timed_out")
  val retryable = isAutomationRunRetryable(run.status)
  val title = run.automationName.ifBlank { automationName }
  val timeMs = run.startedAtMs ?: run.createdAtMs

  Column(
    modifier = modifier
      .fillMaxWidth()
      .testTag("automation-timeline-run-${run.id}"),
    verticalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    if (timeMs != null) {
      Text(
        text = formatAutomationTime(timeMs),
        style = MaterialTheme.typography.labelSmall,
        color = scheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
        modifier = Modifier
          .fillMaxWidth()
          .padding(top = 6.dp, bottom = 2.dp),
      )
    }

    Row(
      modifier = Modifier
        .clip(themedCorners(10))
        .clickable(role = Role.Button, onClick = onOpenSheet)
        .padding(vertical = 2.dp)
        .testTag("automation-run-header-${run.id}"),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
      Text(
        text = title,
        style = MaterialTheme.typography.labelLarge,
        fontWeight = FontWeight.Medium,
        color = scheme.onSurfaceVariant,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.weight(1f, fill = false),
      )
      Icon(
        painter = painterResource(R.drawable.action_chevron_right),
        contentDescription = null,
        tint = scheme.onSurfaceVariant,
        modifier = Modifier.size(14.dp),
      )
      val chipBg = when {
        failed -> scheme.errorContainer
        active -> scheme.primaryContainer
        else -> scheme.surfaceContainerHigh
      }
      val chipFg = when {
        failed -> scheme.onErrorContainer
        active -> scheme.onPrimaryContainer
        else -> scheme.onSurfaceVariant
      }
      val chipLabel = when {
        failed -> stringResource(R.string.automation_run_interrupted)
        run.manual && !active -> stringResource(R.string.automation_manual_run_chip)
        else -> runStatusLabel(run.status)
      }
      Surface(shape = CircleShape, color = chipBg) {
        Text(
          text = chipLabel,
          style = MaterialTheme.typography.labelSmall,
          color = chipFg,
          modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
          maxLines = 1,
        )
      }
    }

    when {
      active -> {
        Surface(
          shape = themedCorners(16),
          color = scheme.surfaceContainerLow,
          modifier = Modifier.fillMaxWidth(),
        ) {
          Row(
            modifier = Modifier
              .fillMaxWidth()
              .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            XopcPulsingDot(color = scheme.primary)
            Text(
              text = runStatusLabel(run.status),
              style = MaterialTheme.typography.bodyMedium,
              color = scheme.onSurface,
              modifier = Modifier.weight(1f),
            )
            Surface(
              onClick = { confirmCancel = true },
              enabled = !actionBusy,
              shape = CircleShape,
              color = scheme.surfaceContainerHigh,
              modifier = Modifier.testTag("automation-cancel-run-${run.id}"),
            ) {
              Text(
                text = stringResource(R.string.automation_cancel_run),
                style = MaterialTheme.typography.labelMedium,
                color = scheme.error,
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp),
              )
            }
          }
        }
      }

      retryable -> {
        Surface(
          shape = themedCorners(16),
          color = scheme.errorContainer,
          modifier = Modifier
            .fillMaxWidth()
            .testTag("automation-run-error-${run.id}"),
        ) {
          Column(
            modifier = Modifier
              .fillMaxWidth()
              .padding(horizontal = 14.dp, vertical = 13.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            Text(
              text = run.error?.takeIf { it.isNotBlank() }
                ?: run.summary?.takeIf { it.isNotBlank() }
                ?: runStatusLabel(run.status),
              style = MaterialTheme.typography.bodyMedium,
              color = scheme.onErrorContainer,
            )
            FlowRow(
              horizontalArrangement = Arrangement.spacedBy(8.dp),
              verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              if (!readOnly && onRepairWithAda != null) {
                Surface(
                  onClick = onRepairWithAda,
                  shape = CircleShape,
                  color = scheme.surface,
                  modifier = Modifier.testTag("automation-run-repair-${run.id}"),
                ) {
                  Text(
                    text = stringResource(R.string.automation_repair_with_ada),
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.Medium,
                    color = scheme.onSurface,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                  )
                }
              }
              Surface(
                onClick = onOpenDiagnostics,
                shape = CircleShape,
                color = scheme.onErrorContainer.copy(alpha = 0.12f),
                modifier = Modifier.testTag("automation-run-diagnostics-${run.id}"),
              ) {
                Text(
                  text = stringResource(R.string.automation_view_diagnostics),
                  style = MaterialTheme.typography.labelMedium,
                  color = scheme.onErrorContainer,
                  modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                )
              }
              Surface(
                onClick = onRerun,
                enabled = !actionBusy,
                shape = CircleShape,
                color = scheme.onErrorContainer.copy(alpha = 0.12f),
                modifier = Modifier.testTag("automation-rerun-${run.id}"),
              ) {
                Text(
                  text = stringResource(R.string.automation_rerun),
                  style = MaterialTheme.typography.labelMedium,
                  color = scheme.onErrorContainer,
                  modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                )
              }
            }
          }
        }
      }

      else -> {
        val summary = run.summary?.trim().orEmpty()
        if (summary.isNotEmpty()) {
          MarkdownContent(
            markdown = summary,
            modifier = Modifier
              .fillMaxWidth()
              .testTag("automation-run-summary-${run.id}"),
          )
        } else {
          Text(
            text = stringResource(R.string.automation_run_completed_empty),
            style = MaterialTheme.typography.bodyMedium,
            color = scheme.onSurfaceVariant,
          )
        }
        Row(
          horizontalArrangement = Arrangement.spacedBy(4.dp),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          if (summary.isNotEmpty()) {
            Row(
              modifier = Modifier
                .clip(themedCorners(8))
                .clickable(role = Role.Button) { onCopyText(summary) }
                .padding(horizontal = 8.dp, vertical = 5.dp)
                .testTag("automation-run-copy-${run.id}"),
              verticalAlignment = Alignment.CenterVertically,
              horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
              Icon(
                painter = painterResource(R.drawable.message_copy),
                contentDescription = stringResource(R.string.assistant_copy),
                tint = scheme.onSurfaceVariant,
                modifier = Modifier.size(14.dp),
              )
              Text(
                text = stringResource(R.string.assistant_copy),
                style = MaterialTheme.typography.labelMedium,
                color = scheme.onSurfaceVariant,
              )
            }
          }
          Row(
            modifier = Modifier
              .clip(themedCorners(8))
              .clickable(role = Role.Button, onClick = onOpenDiagnostics)
              .padding(horizontal = 8.dp, vertical = 5.dp)
              .testTag("automation-run-diagnostics-${run.id}"),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
          ) {
            Icon(
              painter = painterResource(R.drawable.ic_info_circle),
              contentDescription = stringResource(R.string.automation_diagnostics_action),
              tint = scheme.onSurfaceVariant,
              modifier = Modifier.size(14.dp),
            )
            Text(
              text = stringResource(R.string.automation_diagnostics_action),
              style = MaterialTheme.typography.labelMedium,
              color = scheme.onSurfaceVariant,
            )
          }
        }
      }
    }
  }

  if (confirmCancel) {
    XopcConfirmDialog(
      onDismiss = { confirmCancel = false },
      onConfirm = {
        confirmCancel = false
        onCancelRun()
      },
      title = stringResource(R.string.automation_cancel_run),
      message = stringResource(R.string.automation_cancel_confirm),
      confirmLabel = stringResource(R.string.progress_confirm),
      destructive = true,
      confirmTag = "automation-cancel-confirm",
    )
  }
}

internal fun shouldShowAutomationReadOnlyLoading(
  state: AutomationUiState,
  hasSortedRuns: Boolean,
): Boolean =
  state.conversationLoading || ((state.detailLoading || state.runsLoading) && !hasSortedRuns)

@Composable
internal fun AutomationReadOnlyConversationScreen(
  state: AutomationUiState,
  insets: PaddingValues,
  onBack: () -> Unit,
  onRetry: () -> Unit,
  onRunNow: () -> Unit,
  onOpenSettings: (String?) -> Unit,
  onCopyText: (String) -> Unit,
  onRunAction: (String, String) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val item = state.detail
  val sortedRuns = remember(state.runs) {
    sortAutomationRunsChronologically(state.runs)
  }
  val listState = rememberLazyListState()
  var initialScrolledFor by remember(state.selectedId, state.focusedRunId) { mutableStateOf(false) }
  var lastRunCount by remember(state.selectedId) { mutableStateOf(0) }
  LaunchedEffect(state.selectedId, sortedRuns.size, state.focusedRunId) {
    if (sortedRuns.isEmpty()) return@LaunchedEffect
    val focusedIndex = state.focusedRunId?.let { target ->
      sortedRuns.indexOfFirst { it.id == target }.takeIf { it >= 0 }
    }
    if (!initialScrolledFor) {
      lastRunCount = sortedRuns.size
      val targetIndex = focusedIndex ?: sortedRuns.lastIndex
      val bannerCount = (if (state.conversationReadOnly) 1 else 0) +
        (if (state.conversationError) 1 else 0) +
        (if (state.runsError) 1 else 0) +
        (if (state.actionError || state.runActionError) 1 else 0)
      if (bannerCount + targetIndex > 0) {
        listState.scrollToItem(bannerCount + targetIndex)
      }
      initialScrolledFor = true
    } else if (sortedRuns.size > lastRunCount) {
      lastRunCount = sortedRuns.size
      val bannerCount = (if (state.conversationReadOnly) 1 else 0) +
        (if (state.conversationError) 1 else 0) +
        (if (state.runsError) 1 else 0) +
        (if (state.actionError || state.runActionError) 1 else 0)
      listState.animateScrollToItem(bannerCount + sortedRuns.lastIndex)
    } else {
      lastRunCount = sortedRuns.size
    }
  }
  val motionAllowed = rememberMotionAllowed()
  val timelineRevealed = initialScrolledFor || sortedRuns.size <= 1
  val timelineAlpha by animateFloatAsState(
    targetValue = if (timelineRevealed) 1f else 0f,
    animationSpec = if (timelineRevealed) {
      tween(
        durationMillis = xopcMotionDuration(XopcMotionTokens.MicroMs, motionAllowed),
        easing = XopcMotionTokens.StandardEasing,
      )
    } else {
      snap()
    },
    label = "automation-readonly-timeline-reveal",
  )
  XopcFloatingHeaderScaffold(
    modifier = Modifier
      .fillMaxSize()
      .background(scheme.background)
      .padding(insets),
    header = {
      AutomationConversationHeader(
        item = item,
        busy = state.actionBusy || state.deleteBusy,
        onBack = onBack,
        onRunNow = onRunNow,
        onOpenSettings = { onOpenSettings(null) },
        applyStatusBarInsets = false,
      )
    },
  ) { headerTopPadding ->
    when {
      shouldShowAutomationReadOnlyLoading(state, sortedRuns.isNotEmpty()) -> {
        Box(
          modifier = Modifier
            .fillMaxSize()
            .padding(top = headerTopPadding, start = XopcDesignTokens.PagePaddingX, end = XopcDesignTokens.PagePaddingX)
            .testTag("automation-conversation-loading"),
        ) {
          AssistantHistorySkeleton()
        }
      }
      state.detailError && item == null -> {
        Box(
          modifier = Modifier
            .fillMaxSize()
            .padding(top = headerTopPadding, start = XopcDesignTokens.PagePaddingX, end = XopcDesignTokens.PagePaddingX),
        ) {
          XopcErrorState(
            message = stringResource(R.string.progress_load_failed),
            retryLabel = stringResource(R.string.progress_refresh),
            onRetry = onRetry,
            retryTag = "automation-conversation-retry",
          )
        }
      }
      else -> {
        LazyColumn(
          state = listState,
          modifier = Modifier
            .fillMaxSize()
            .graphicsLayer { alpha = timelineAlpha }
            .padding(horizontal = XopcDesignTokens.PagePaddingX)
            .testTag("automation-readonly-timeline"),
          contentPadding = PaddingValues(top = headerTopPadding + 4.dp, bottom = 28.dp),
          verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
          if (state.conversationReadOnly) {
            item(key = "automation-readonly-banner") {
              XopcInlineBanner(
                message = stringResource(R.string.automation_readonly_notice),
                tone = XopcBannerTone.Info,
                modifier = Modifier.testTag("automation-readonly-banner"),
              )
            }
          }
          if (state.conversationError) {
            item(key = "automation-conversation-error") {
              XopcErrorState(
                message = stringResource(R.string.chat_load_error),
                retryLabel = stringResource(R.string.progress_refresh),
                onRetry = onRetry,
                retryTag = "automation-conversation-error-retry",
              )
            }
          }
          if (state.runsError) {
            item(key = "automation-runs-error") {
              XopcErrorState(
                message = stringResource(R.string.progress_load_failed),
                retryLabel = stringResource(R.string.progress_refresh),
                onRetry = onRetry,
                retryTag = "automation-runs-retry",
              )
            }
          }
          if (state.actionError || state.runActionError) {
            item(key = "automation-readonly-action-error") {
              XopcInlineBanner(
                message = stringResource(
                  if (state.runActionError) R.string.automation_run_action_error else R.string.automation_action_error,
                ),
                tone = XopcBannerTone.Danger,
              )
            }
          }
          if (sortedRuns.isEmpty()) {
            item(key = "automation-no-runs") {
              Text(
                text = stringResource(R.string.automation_no_runs),
                style = MaterialTheme.typography.bodyMedium,
                color = scheme.onSurfaceVariant,
                textAlign = TextAlign.Center,
                modifier = Modifier
                  .fillMaxWidth()
                  .padding(vertical = 36.dp),
              )
            }
          } else {
            items(sortedRuns, key = { it.id }) { run ->
              AutomationRunTimelineEntry(
                run = run,
                automationName = item?.name.orEmpty(),
                readOnly = true,
                actionBusy = state.runActionBusy,
                onOpenSheet = { onOpenSettings(null) },
                onOpenDiagnostics = { onOpenSettings(run.id) },
                onCopyText = onCopyText,
                onRepairWithAda = null,
                onCancelRun = { onRunAction(run.id, "cancel") },
                onRerun = { onRunAction(run.id, "rerun") },
              )
            }
          }
        }
      }
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AutomationControlSheet(
  item: AutomationSummary,
  state: AutomationUiState,
  agents: List<ConversationAgent>,
  initialFocusedRunId: String? = null,
  initialEditing: Boolean = false,
  onDismiss: () -> Unit,
  onAction: (String) -> Unit,
  onUpdate: (name: String, instruction: String, cron: String, key: String) -> Unit,
  onDelete: (String) -> Unit,
  onLoadRunEvents: (String) -> Unit,
  onRunAction: (String, String) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val statusColors = LocalStatusColors.current
  val freqLabel = stringResource(automationFrequencyCategoryRes(item))
  val cadenceLabel = automationScheduleLabel(item)
  val statusLabel = stringResource(automationStatusRes(item))
  val executorLabel = item.agentId?.takeIf { it.isNotBlank() }?.let { id ->
    agents.firstOrNull { it.id == id }?.name?.takeIf(String::isNotBlank) ?: id
  } ?: stringResource(R.string.automation_executor_default)
  val notificationLabel = when (item.notificationPolicy) {
    "all" -> stringResource(R.string.automation_notify_all)
    "none" -> stringResource(R.string.automation_notify_none)
    else -> stringResource(R.string.automation_notify_attention)
  }

  var instructionExpanded by rememberSaveable(item.id) { mutableStateOf(false) }
  var editing by rememberSaveable(item.id, initialEditing) {
    mutableStateOf(initialEditing && item.canEditSchedule && item.updatedAtMs > 0)
  }
  var editName by rememberSaveable(item.id) { mutableStateOf(item.name) }
  var editInstruction by rememberSaveable(item.id) { mutableStateOf(item.instruction) }
  var editCron by rememberSaveable(item.id) { mutableStateOf(item.schedule) }
  var advancedSchedule by rememberSaveable(item.id) { mutableStateOf(false) }
  var editKey by rememberSaveable(item.id) { mutableStateOf(UUID.randomUUID().toString()) }
  var editStartedRevision by rememberSaveable(item.id) { mutableStateOf(state.editedRevision) }
  var expandedRunId by rememberSaveable(item.id, initialFocusedRunId) { mutableStateOf(initialFocusedRunId) }
  var confirmRun by rememberSaveable(item.id) { mutableStateOf(false) }
  var confirmDelete by rememberSaveable(item.id) { mutableStateOf(false) }
  var confirmCancelRunId by rememberSaveable(item.id) { mutableStateOf<String?>(null) }
  val deleteKey = rememberSaveable(item.id, item.updatedAtMs) { UUID.randomUUID().toString() }

  LaunchedEffect(item.updatedAtMs) {
    editKey = UUID.randomUUID().toString()
  }
  LaunchedEffect(state.editedRevision) {
    if (editing && state.editedRevision > editStartedRevision) {
      editing = false
    }
  }
  LaunchedEffect(expandedRunId) {
    val rid = expandedRunId ?: return@LaunchedEffect
    if (rid !in state.runEventsByRunId && rid !in state.loadingEventRunIds) {
      onLoadRunEvents(rid)
    }
  }

  XopcBottomSheet(
    preset = XopcSheetPreset.Large,
    onDismissRequest = onDismiss,
    modifier = Modifier.testTag("automation-control-sheet"),
  ) {
    XopcSheetHeader(
      title = item.name,
      subtitle = "$freqLabel · $cadenceLabel · $statusLabel",
      onClose = onDismiss,
      closeTag = "automation-sheet-close",
    )
    HorizontalDivider(color = scheme.outlineVariant.copy(alpha = 0.45f))
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .weight(1f, fill = false)
        .imePadding()
        .verticalScroll(rememberScrollState())
        .padding(horizontal = XopcDesignTokens.SheetPaddingX, vertical = 14.dp),
      verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      if (state.actionError || state.deleteError || state.runActionError) {
        val errorText = when {
          state.deleteError -> stringResource(R.string.automation_delete_error)
          state.runActionError -> stringResource(R.string.automation_run_action_error)
          else -> stringResource(R.string.automation_action_error)
        }
        XopcInlineBanner(
          message = errorText,
          tone = XopcBannerTone.Danger,
          modifier = Modifier.testTag(
            when {
              state.deleteError -> "automation-delete-error"
              state.runActionError -> "automation-run-action-error"
              else -> "automation-action-error"
            },
          ),
        )
      }

      if (item.canRun || (item.canToggle && item.updatedAtMs > 0)) {
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          if (item.canRun) {
            Button(
              onClick = { confirmRun = true },
              enabled = !state.actionBusy && !state.deleteBusy,
              shape = themedCorners(12),
              modifier = Modifier
                .weight(1f)
                .height(42.dp)
                .testTag("automation-run-now"),
            ) {
              Text(stringResource(R.string.automation_run_now), maxLines = 1)
            }
          }
          if (item.canToggle && item.updatedAtMs > 0) {
            Button(
              onClick = { onAction(if (item.enabled) "pause" else "resume") },
              enabled = !state.actionBusy && !state.deleteBusy,
              shape = themedCorners(12),
              colors = ButtonDefaults.buttonColors(
                containerColor = scheme.surfaceContainerHigh,
                contentColor = scheme.onSurface,
              ),
              modifier = Modifier
                .weight(1f)
                .height(42.dp)
                .testTag("automation-toggle"),
            ) {
              Text(
                text = stringResource(if (item.enabled) R.string.automation_pause_task else R.string.automation_resume_task),
                maxLines = 1,
              )
            }
          }
        }
      }

      // Grouped settings card
      Surface(
        shape = themedCorners(16),
        color = scheme.surfaceContainerLow,
        modifier = Modifier.fillMaxWidth(),
      ) {
        Column(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 12.dp),
          verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
          AutomationSheetKeyValueRow(
            label = stringResource(R.string.automation_field_cadence),
            value = cadenceLabel,
          )
          AutomationSheetKeyValueRow(
            label = stringResource(R.string.automation_field_next_run),
            value = item.nextRunAtMs?.takeIf { item.enabled }?.let(::formatAutomationTime)
              ?: stringResource(
                if (isCompletedOneTimeAutomation(item)) R.string.automation_status_completed
                else R.string.automation_paused,
              ),
          )
          AutomationSheetKeyValueRow(
            label = stringResource(R.string.automation_field_last_run),
            value = item.lastRunAtMs?.let(::formatAutomationTime) ?: "—",
          )
          AutomationSheetKeyValueRow(
            label = stringResource(R.string.automation_field_executor),
            value = executorLabel,
          )
          AutomationSheetKeyValueRow(
            label = stringResource(R.string.automation_field_notification),
            value = notificationLabel,
          )
          item.timeZone?.takeIf { it.isNotBlank() }?.let { tz ->
            AutomationSheetKeyValueRow(
              label = stringResource(R.string.automation_field_timezone),
              value = tz,
            )
          }
        }
      }

      // Task instructions card
      if (item.instruction.isNotBlank() || item.description.isNotBlank() || !item.lastError.isNullOrBlank()) {
        Surface(
          shape = themedCorners(16),
          color = scheme.surfaceContainerLow,
          modifier = Modifier.fillMaxWidth(),
        ) {
          Column(
            modifier = Modifier
              .fillMaxWidth()
              .padding(horizontal = 14.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Text(
              text = stringResource(R.string.automation_instruction_section),
              style = MaterialTheme.typography.labelMedium,
              fontWeight = FontWeight.SemiBold,
              color = scheme.onSurfaceVariant,
            )
            item.lastError?.takeIf { it.isNotBlank() }?.let { err ->
              Text(
                text = err,
                style = MaterialTheme.typography.bodySmall,
                color = scheme.error,
              )
            }
            val bodyText = item.instruction.ifBlank { item.description }
            if (bodyText.isNotBlank()) {
              MarkdownContent(
                markdown = bodyText,
                maxLines = if (instructionExpanded) null else 4,
                modifier = Modifier
                  .fillMaxWidth()
                  .testTag("automation-definition-body"),
              )
              TextButton(
                onClick = { instructionExpanded = !instructionExpanded },
                contentPadding = PaddingValues(horizontal = 0.dp, vertical = 2.dp),
                modifier = Modifier.testTag("automation-definition-toggle"),
              ) {
                Text(
                  text = stringResource(
                    if (instructionExpanded) R.string.automation_hide_definition
                    else R.string.automation_show_definition,
                  ),
                )
              }
            }
          }
        }
      }

      // Inline rule editor
      if (item.canEditSchedule && item.updatedAtMs > 0) {
        Surface(
          shape = themedCorners(16),
          color = scheme.surfaceContainerLow,
          modifier = Modifier.fillMaxWidth(),
        ) {
          Column(
            modifier = Modifier
              .fillMaxWidth()
              .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
          ) {
            Row(
              modifier = Modifier
                .fillMaxWidth()
                .clickable(role = Role.Button) {
                  if (!editing) {
                    editName = item.name
                    editInstruction = item.instruction
                    editCron = item.schedule
                    editKey = UUID.randomUUID().toString()
                    editStartedRevision = state.editedRevision
                  }
                  editing = !editing
                }
                .padding(vertical = 4.dp)
                .testTag("automation-edit"),
              horizontalArrangement = Arrangement.SpaceBetween,
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Text(
                text = stringResource(R.string.automation_edit),
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
                color = scheme.primary,
              )
              Icon(
                painter = painterResource(
                  if (editing) R.drawable.action_chevron_down else R.drawable.action_chevron_right,
                ),
                contentDescription = null,
                tint = scheme.onSurfaceVariant,
                modifier = Modifier.size(16.dp),
              )
            }
            if (editing) {
              val trimmedName = editName.trim()
              val trimmedInstruction = editInstruction.trim()
              val trimmedCron = editCron.trim()
              val valid = trimmedName.isNotEmpty() && trimmedName.length <= 200 &&
                trimmedInstruction.isNotEmpty() && trimmedInstruction.length <= 50000 &&
                trimmedCron.isNotEmpty() && trimmedCron.length <= 256
              val changed = trimmedName != item.name.trim() ||
                trimmedInstruction != item.instruction.trim() ||
                trimmedCron != item.schedule.trim()
              OutlinedTextField(
                value = editName,
                onValueChange = {
                  editName = it.take(200)
                  editKey = UUID.randomUUID().toString()
                },
                label = { Text(stringResource(R.string.automation_name)) },
                readOnly = !item.canEditDetails,
                singleLine = true,
                modifier = Modifier.fillMaxWidth().testTag("automation-edit-name"),
              )
              OutlinedTextField(
                value = editInstruction,
                onValueChange = {
                  editInstruction = it.take(50000)
                  editKey = UUID.randomUUID().toString()
                },
                label = { Text(stringResource(R.string.automation_instruction)) },
                readOnly = !item.canEditDetails,
                minLines = 3,
                maxLines = 6,
                modifier = Modifier.fillMaxWidth().testTag("automation-edit-instruction"),
              )
              Text(
                text = automationScheduleLabel(item.copy(schedule = editCron)),
                style = MaterialTheme.typography.bodySmall,
                color = scheme.onSurfaceVariant,
              )
              TextButton(
                onClick = { advancedSchedule = !advancedSchedule },
                contentPadding = PaddingValues(horizontal = 0.dp, vertical = 2.dp),
                modifier = Modifier.testTag("automation-edit-advanced"),
              ) {
                Text(stringResource(R.string.automation_advanced_schedule))
              }
              if (advancedSchedule) {
                OutlinedTextField(
                  value = editCron,
                  onValueChange = {
                    editCron = it.take(256)
                    editKey = UUID.randomUUID().toString()
                  },
                  label = { Text(stringResource(R.string.automation_cron)) },
                  singleLine = true,
                  modifier = Modifier.fillMaxWidth().testTag("automation-edit-cron"),
                )
              }
              if (!item.canEditDetails) {
                Text(
                  text = stringResource(R.string.automation_managed_schedule_only),
                  style = MaterialTheme.typography.bodySmall,
                  color = scheme.onSurfaceVariant,
                )
              }
              if (state.editError) {
                Text(
                  text = stringResource(R.string.automation_edit_error),
                  style = MaterialTheme.typography.bodySmall,
                  color = scheme.error,
                  modifier = Modifier.testTag("automation-edit-error"),
                )
              }
              Button(
                onClick = { onUpdate(editName, editInstruction, editCron, editKey) },
                enabled = valid && changed && !state.editBusy,
                shape = themedCorners(12),
                modifier = Modifier.fillMaxWidth().testTag("automation-edit-save"),
              ) {
                Text(stringResource(R.string.automation_save))
              }
            }
          }
        }
      }

      // Recent runs & inline diagnostics
      Surface(
        shape = themedCorners(16),
        color = scheme.surfaceContainerLow,
        modifier = Modifier.fillMaxWidth(),
      ) {
        Column(
          modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 12.dp),
          verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Text(
            text = stringResource(R.string.automation_diagnostics_section),
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.SemiBold,
            color = scheme.onSurfaceVariant,
          )
          if (state.runs.isEmpty()) {
            Text(
              text = stringResource(R.string.automation_no_runs),
              style = MaterialTheme.typography.bodySmall,
              color = scheme.onSurfaceVariant,
            )
          } else {
            val displayedRuns = remember(state.runs, initialFocusedRunId) {
              val top = state.runs.take(15)
              val focused = initialFocusedRunId?.let { rid ->
                state.runs.firstOrNull { it.id == rid }
              }
              if (focused != null && top.none { it.id == focused.id }) top + focused else top
            }
            displayedRuns.forEachIndexed { index, run ->
              if (index > 0) {
                HorizontalDivider(color = scheme.outlineVariant.copy(alpha = 0.4f))
              }
              val isExpanded = expandedRunId == run.id
              val dotColor = when {
                run.status in setOf("failed", "timeout", "timed_out") -> scheme.error
                isAutomationRunActive(run.status) -> scheme.primary
                run.status in setOf("succeeded", "done") -> statusColors.success
                else -> scheme.onSurfaceVariant
              }
              val timePart = (run.startedAtMs ?: run.createdAtMs)?.let(::formatAutomationTime)
              val durationPart = formatRunDurationShort(run.durationMs)
              val metaLine = listOfNotNull(timePart, runStatusLabel(run.status), durationPart).joinToString(" · ")
              Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(6.dp),
              ) {
                Row(
                  modifier = Modifier
                    .fillMaxWidth()
                    .clip(themedCorners(8))
                    .clickable(role = Role.Button) {
                      expandedRunId = if (isExpanded) null else run.id
                    }
                    .padding(vertical = 4.dp)
                    .testTag("automation-sheet-run-${run.id}"),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                  Box(
                    modifier = Modifier
                      .size(7.dp)
                      .clip(CircleShape)
                      .background(dotColor),
                  )
                  Text(
                    text = metaLine,
                    style = MaterialTheme.typography.bodySmall,
                    color = scheme.onSurface,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                  )
                  Icon(
                    painter = painterResource(
                      if (isExpanded) R.drawable.action_chevron_down else R.drawable.action_chevron_right,
                    ),
                    contentDescription = null,
                    tint = scheme.onSurfaceVariant,
                    modifier = Modifier.size(14.dp),
                  )
                }
                if (isExpanded) {
                  AutomationRunDiagnosticsInline(
                    run = run,
                    events = state.runEventsByRunId[run.id],
                    loading = run.id in state.loadingEventRunIds,
                    failed = run.id in state.failedEventRunIds,
                    actionBusy = state.runActionBusy,
                    onRetryEvents = { onLoadRunEvents(run.id) },
                    onCancel = { confirmCancelRunId = run.id },
                    onRerun = { onRunAction(run.id, "rerun") },
                  )
                }
              }
            }
          }
        }
      }

      if (item.canDelete && item.updatedAtMs > 0) {
        TextButton(
          onClick = { confirmDelete = true },
          enabled = !state.deleteBusy && !state.actionBusy,
          modifier = Modifier
            .fillMaxWidth()
            .testTag("automation-delete"),
        ) {
          Text(
            text = stringResource(R.string.automation_delete),
            color = scheme.error,
          )
        }
      }

      Spacer(Modifier.height(6.dp))
    }
  }

  if (confirmRun) {
    XopcConfirmDialog(
      onDismiss = { confirmRun = false },
      onConfirm = {
        confirmRun = false
        onAction("run")
      },
      title = stringResource(R.string.automation_run_now),
      message = stringResource(R.string.automation_run_confirm),
      confirmLabel = stringResource(R.string.progress_confirm),
      confirmTag = "automation-run-confirm",
    )
  }
  if (confirmDelete) {
    XopcConfirmDialog(
      onDismiss = { confirmDelete = false },
      onConfirm = {
        confirmDelete = false
        onDelete(deleteKey)
      },
      title = stringResource(R.string.automation_delete),
      message = stringResource(R.string.automation_delete_confirm),
      confirmLabel = stringResource(R.string.progress_confirm),
      destructive = true,
      confirmTag = "automation-delete-confirm",
    )
  }
  confirmCancelRunId?.let { rid ->
    XopcConfirmDialog(
      onDismiss = { confirmCancelRunId = null },
      onConfirm = {
        confirmCancelRunId = null
        onRunAction(rid, "cancel")
      },
      title = stringResource(R.string.automation_cancel_run),
      message = stringResource(R.string.automation_cancel_confirm),
      confirmLabel = stringResource(R.string.progress_confirm),
      destructive = true,
      confirmTag = "automation-cancel-confirm",
    )
  }
}

@Composable
private fun AutomationRunDiagnosticsInline(
  run: AutomationRunSummary,
  events: List<AutomationRunEvent>?,
  loading: Boolean,
  failed: Boolean,
  actionBusy: Boolean,
  onRetryEvents: () -> Unit,
  onCancel: () -> Unit,
  onRerun: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  Column(
    modifier = Modifier
      .fillMaxWidth()
      .padding(start = 15.dp, top = 2.dp, bottom = 4.dp)
      .testTag("automation-sheet-run-events-${run.id}"),
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    run.error?.takeIf { it.isNotBlank() }?.let { err ->
      Text(
        text = err,
        style = MaterialTheme.typography.bodySmall,
        color = scheme.error,
      )
    }
    if (isAutomationRunActive(run.status)) {
      TextButton(
        onClick = onCancel,
        enabled = !actionBusy,
        contentPadding = PaddingValues(horizontal = 0.dp, vertical = 2.dp),
        modifier = Modifier.testTag("automation-sheet-cancel-${run.id}"),
      ) {
        Text(stringResource(R.string.automation_cancel_run), color = scheme.error)
      }
    } else if (isAutomationRunRetryable(run.status)) {
      TextButton(
        onClick = onRerun,
        enabled = !actionBusy,
        contentPadding = PaddingValues(horizontal = 0.dp, vertical = 2.dp),
        modifier = Modifier.testTag("automation-sheet-rerun-${run.id}"),
      ) {
        Text(stringResource(R.string.automation_rerun))
      }
    }
    when {
      loading && events.isNullOrEmpty() -> {
        Text(
          text = stringResource(R.string.automation_timeline) + "…",
          style = MaterialTheme.typography.labelSmall,
          color = scheme.onSurfaceVariant,
        )
      }
      failed && events.isNullOrEmpty() -> {
        TextButton(
          onClick = onRetryEvents,
          contentPadding = PaddingValues(horizontal = 0.dp, vertical = 2.dp),
          modifier = Modifier.testTag("automation-events-retry-${run.id}"),
        ) {
          Text(stringResource(R.string.progress_load_failed))
        }
      }
      events.isNullOrEmpty() -> {
        Text(
          text = stringResource(R.string.automation_no_events),
          style = MaterialTheme.typography.labelSmall,
          color = scheme.onSurfaceVariant,
        )
      }
      else -> {
        events.forEach { event ->
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.Top,
          ) {
            Text(
              text = event.message,
              style = MaterialTheme.typography.bodySmall,
              color = scheme.onSurfaceVariant,
              modifier = Modifier.weight(1f),
            )
            event.createdAtMs?.let { ts ->
              Text(
                text = formatAutomationShortClock(ts),
                style = MaterialTheme.typography.labelSmall,
                color = scheme.onSurfaceVariant,
              )
            }
          }
        }
      }
    }
  }
}

@Composable
private fun AutomationSheetKeyValueRow(
  label: String,
  value: String,
) {
  val scheme = MaterialTheme.colorScheme
  Row(
    modifier = Modifier.fillMaxWidth(),
    horizontalArrangement = Arrangement.SpaceBetween,
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Text(
      text = label,
      style = MaterialTheme.typography.bodySmall,
      color = scheme.onSurface,
    )
    Text(
      text = value,
      style = MaterialTheme.typography.bodySmall,
      color = scheme.onSurfaceVariant,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      textAlign = TextAlign.End,
      modifier = Modifier.padding(start = 12.dp),
    )
  }
}

@Composable
internal fun AutomationConversationHost(
  route: MobileRoute.AutomationConversation,
  connection: ConnectionUiState,
  state: AutomationUiState,
  insets: PaddingValues,
  isActiveRoute: Boolean = true,
  onBack: () -> Unit,
  onRetryOpen: () -> Unit,
  onRefreshAutomation: () -> Unit,
  onRefreshAfterChatTurn: () -> Unit = onRefreshAutomation,
  onAction: (String, String) -> Unit,
  onUpdate: (String, String, String, String, String) -> Unit,
  onDelete: (String, String) -> Unit,
  onLoadRunEvents: (String) -> Unit,
  onRunAction: (String, String) -> Unit,
  onCopyText: (String) -> Unit,
  onSendRepairPrompt: (String) -> Unit,
  renderChat: @Composable (
    chatConn: ConnectionUiState,
    frozenState: AutomationUiState,
    automationHeader: @Composable () -> Unit,
    onOpenSheet: (String?) -> Unit,
    onRepairRun: (AutomationRunSummary) -> Unit,
  ) -> Unit,
) {
  val context = LocalContext.current
  val matchesRoute = route.automationId == null ||
    state.selectedId == route.automationId ||
    (state.selectedId == null && state.detail?.id == route.automationId)
  val liveEffectiveState = if (matchesRoute) state else AutomationUiState(
    selectedId = route.automationId,
    detailLoading = true,
    runsLoading = true,
    conversationLoading = true,
    focusedRunId = route.runId,
  )
  val liveChatReady = !liveEffectiveState.conversationReadOnly &&
    liveEffectiveState.conversationId != null &&
    connection.selectedConversationId == liveEffectiveState.conversationId
  var lastActiveState by remember(route.routeKey) { mutableStateOf(liveEffectiveState) }
  var lastBoundChatConnection by remember(route.routeKey) { mutableStateOf<ConnectionUiState?>(null) }
  if (isActiveRoute) {
    lastActiveState = liveEffectiveState
    if (liveChatReady) {
      lastBoundChatConnection = connection
    }
  }
  val effectiveState = if (isActiveRoute) liveEffectiveState else lastActiveState
  val displayChatConnection = when {
    liveChatReady -> connection
    !isActiveRoute -> lastBoundChatConnection
    else -> null
  }
  val item = effectiveState.detail?.takeIf { effectiveState.selectedId == null || it.id == effectiveState.selectedId }
  val activeAutomationId = item?.id ?: route.automationId
  var controlSheetOpen by rememberSaveable(route.routeKey) { mutableStateOf(route.openControlSheet) }
  var openEditorInitially by rememberSaveable(route.routeKey) { mutableStateOf(route.openControlSheet) }
  var sheetFocusedRunId by rememberSaveable(route.routeKey) { mutableStateOf<String?>(null) }
  var confirmHeaderRunNow by rememberSaveable(route.routeKey) { mutableStateOf(false) }

  val latestOnBack by rememberUpdatedState(onBack)
  val latestOnRefreshAutomation by rememberUpdatedState(onRefreshAutomation)
  val latestOnRefreshAfterChatTurn by rememberUpdatedState(onRefreshAfterChatTurn)

  // Auto-pop when this scheduled task is deleted.
  LaunchedEffect(isActiveRoute, effectiveState.deletedId, activeAutomationId) {
    if (isActiveRoute && activeAutomationId != null && effectiveState.deletedId == activeAutomationId) {
      controlSheetOpen = false
      openEditorInitially = false
      latestOnBack()
    }
  }

  // Surface action/run-action failures when the control sheet is closed.
  LaunchedEffect(isActiveRoute, effectiveState.actionError) {
    if (isActiveRoute && effectiveState.actionError && !controlSheetOpen) {
      xopcShowToast(context, R.string.automation_action_error)
    }
  }
  LaunchedEffect(isActiveRoute, effectiveState.runActionError) {
    if (isActiveRoute && effectiveState.runActionError && !controlSheetOpen) {
      xopcShowToast(context, R.string.automation_run_action_error)
    }
  }

  // Poll every 4 seconds while any run is active.
  val hasActiveRun = effectiveState.runs.any { isAutomationRunActive(it.status) } || !item?.runningRunId.isNullOrBlank()
  LaunchedEffect(isActiveRoute, hasActiveRun, activeAutomationId) {
    if (isActiveRoute && hasActiveRun && activeAutomationId != null) {
      while (true) {
        delay(4_000)
        latestOnRefreshAutomation()
      }
    }
  }

  // Refresh automation detail, runs & list when Ada finishes a turn in this conversation.
  var hadActiveChatRun by remember(route.routeKey) { mutableStateOf(false) }
  val chatRunActive = isActiveRoute &&
    (connection.activeRunId != null || connection.sending) &&
    effectiveState.conversationId != null &&
    connection.selectedConversationId == effectiveState.conversationId
  LaunchedEffect(chatRunActive) {
    if (chatRunActive) {
      hadActiveChatRun = true
    } else if (hadActiveChatRun) {
      hadActiveChatRun = false
      latestOnRefreshAfterChatTurn()
    }
  }

  val openSheet: (String?) -> Unit = { focusRunId ->
    sheetFocusedRunId = focusRunId
    openEditorInitially = false
    focusRunId?.let(onLoadRunEvents)
    controlSheetOpen = true
  }

  val headerSlot: @Composable () -> Unit = {
    AutomationConversationHeader(
      item = item,
      busy = effectiveState.actionBusy || effectiveState.deleteBusy,
      onBack = onBack,
      onRunNow = { confirmHeaderRunNow = true },
      onOpenSettings = { openSheet(null) },
      applyStatusBarInsets = true,
    )
  }

  val repairTemplate = stringResource(R.string.automation_repair_prompt)
  val onRepairRun: (AutomationRunSummary) -> Unit = { run ->
    val taskTitle = run.automationName.ifBlank { item?.name.orEmpty() }
    val reason = run.error?.takeIf { it.isNotBlank() } ?: run.status
    val prompt = String.format(repairTemplate, taskTitle, reason)
    onSendRepairPrompt(prompt)
  }

  if (displayChatConnection != null) {
    renderChat(displayChatConnection, effectiveState, headerSlot, openSheet, onRepairRun)
  } else {
    AutomationReadOnlyConversationScreen(
      state = effectiveState,
      insets = insets,
      onBack = onBack,
      onRetry = onRetryOpen,
      onRunNow = { confirmHeaderRunNow = true },
      onOpenSettings = openSheet,
      onCopyText = onCopyText,
      onRunAction = onRunAction,
    )
  }

  if (controlSheetOpen && item != null) {
    AutomationControlSheet(
      item = item,
      state = effectiveState,
      agents = connection.agents,
      initialFocusedRunId = sheetFocusedRunId,
      initialEditing = openEditorInitially && sheetFocusedRunId == null,
      onDismiss = {
        controlSheetOpen = false
        openEditorInitially = false
      },
      onAction = { action -> onAction(item.id, action) },
      onUpdate = { name, instruction, cron, key -> onUpdate(item.id, name, instruction, cron, key) },
      onDelete = { key -> onDelete(item.id, key) },
      onLoadRunEvents = onLoadRunEvents,
      onRunAction = onRunAction,
    )
  }

  if (confirmHeaderRunNow && item != null) {
    XopcConfirmDialog(
      onDismiss = { confirmHeaderRunNow = false },
      onConfirm = {
        confirmHeaderRunNow = false
        onAction(item.id, "run")
      },
      title = stringResource(R.string.automation_run_now),
      message = stringResource(R.string.automation_run_confirm),
      confirmLabel = stringResource(R.string.progress_confirm),
      confirmTag = "automation-run-confirm",
    )
  }
}
