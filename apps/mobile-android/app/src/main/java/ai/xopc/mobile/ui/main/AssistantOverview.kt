package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.AssistantDelivery
import ai.xopc.mobile.gateway.AssistantDeliveryPage
import ai.xopc.mobile.gateway.AssistantOverviewAccess
import ai.xopc.mobile.gateway.AssistantPendingItem
import ai.xopc.mobile.gateway.AssistantRecord
import ai.xopc.mobile.gateway.AssistantWork
import ai.xopc.mobile.gateway.AssistantWorkPage
import ai.xopc.mobile.gateway.AutomationSummary
import ai.xopc.mobile.gateway.AutonomyPromotion
import ai.xopc.mobile.gateway.ProactiveFocusRule
import ai.xopc.mobile.gateway.ProactiveFollowingSnapshot
import ai.xopc.mobile.gateway.ProactiveMatter
import ai.xopc.mobile.gateway.ProactiveOneShotFollowUp
import ai.xopc.mobile.gateway.ProactiveRecurringFollowUp
import ai.xopc.mobile.gateway.ProactivityRepository
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import android.graphics.Bitmap
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerDefaults
import androidx.compose.foundation.pager.PagerState
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.FloatState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.nestedscroll.NestedScrollConnection
import androidx.compose.ui.input.nestedscroll.NestedScrollSource
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.hideFromAccessibility
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.text.DateFormat
import java.time.DayOfWeek
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.temporal.TemporalAdjusters
import java.util.Date
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.runInterruptible

internal data class AssistantOverviewList<T>(
  val value: T? = null,
  val loading: Boolean = true,
  val failed: Boolean = false,
)

internal enum class AssistantOverviewTab { Tasks, Following, Library }

@Composable
internal fun AssistantOverview(
  access: AssistantOverviewAccess?,
  agent: AssistantRecord,
  avatar: Bitmap?,
  clarification: String?,
  onClose: () -> Unit,
  onEdit: () -> Unit,
  onTask: (String) -> Unit,
  onPrefillChat: (String) -> Unit,
  onOpenSchedule: (String) -> Unit,
  onDelivery: (AssistantDelivery) -> Unit,
  modifier: Modifier = Modifier,
  gatewayId: String? = null,
  avatarLoading: Boolean = false,
) {
  val context = LocalContext.current
  val scope = rememberCoroutineScope()
  var tab by rememberSaveable(agent.conversationId) { mutableStateOf(AssistantOverviewTab.Tasks) }
  var work by remember(agent.conversationId) { mutableStateOf(AssistantOverviewList<AssistantWorkPage>()) }
  var following by remember(agent.conversationId) { mutableStateOf(AssistantOverviewList<ProactiveFollowingSnapshot>()) }
  var promotions by remember(agent.conversationId) { mutableStateOf(AssistantOverviewList<List<AutonomyPromotion>>()) }
  var schedules by remember(agent.conversationId) { mutableStateOf(AssistantOverviewList<List<AutomationSummary>>()) }
  var projectNames by remember(agent.conversationId) { mutableStateOf<Map<String, String>>(emptyMap()) }
  var focusRules by remember(agent.conversationId) { mutableStateOf(AssistantOverviewList<List<ProactiveFocusRule>>()) }
  var deliveries by remember(access, agent.conversationId) { mutableStateOf(AssistantOverviewList<AssistantDeliveryPage>()) }
  var followingOpened by remember(access, agent.conversationId) { mutableStateOf(tab == AssistantOverviewTab.Following) }
  var libraryOpened by remember(access, agent.conversationId) { mutableStateOf(tab == AssistantOverviewTab.Library) }
  var workOffset by remember(agent.conversationId) { mutableIntStateOf(0) }
  var deliveryOffset by remember(access, agent.conversationId) { mutableIntStateOf(0) }
  var workRevision by remember { mutableIntStateOf(0) }
  var followingRevision by remember { mutableIntStateOf(0) }
  var promotionRevision by remember { mutableIntStateOf(0) }
  var scheduleRevision by remember { mutableIntStateOf(0) }
  var focusRuleRevision by remember { mutableIntStateOf(0) }
  var deliveryRevision by remember { mutableIntStateOf(0) }
  var busyIds by remember(agent.conversationId) { mutableStateOf<Set<String>>(emptySet()) }
  var proactive by remember(access, gatewayId, agent.conversationId) {
    mutableStateOf(AssistantOverviewList<List<AssistantPendingItem>>(loading = access != null && gatewayId != null))
  }
  var proactiveRevision by remember(gatewayId, agent.conversationId) { mutableIntStateOf(0) }
  var pendingApproval by remember(gatewayId, agent.conversationId) { mutableStateOf<AssistantPendingItem?>(null) }

  LaunchedEffect(access, gatewayId, agent.conversationId, proactiveRevision) {
    if (access == null || gatewayId == null) return@LaunchedEffect
    proactive = proactive.copy(loading = true, failed = false)
    try {
      proactive = AssistantOverviewList(runInterruptible(Dispatchers.IO) { access.pending(gatewayId) }, loading = false)
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      proactive = proactive.copy(loading = false, failed = true)
    }
  }

  LaunchedEffect(access, agent.conversationId, workRevision, workOffset) {
    val previous = work.value
    work = AssistantOverviewList(previous)
    try {
      val page = runInterruptible(Dispatchers.IO) { checkNotNull(access).work(workOffset) }
      val history = if (workOffset == 0) page.history else previous?.history.orEmpty() + page.history
      work = AssistantOverviewList(
        page.copy(
          history = history.distinctBy { it.id },
          total = if (page.history.isEmpty()) history.size else page.total,
        ),
        loading = false,
      )
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      work = AssistantOverviewList(previous, loading = false, failed = true)
    }
  }

  LaunchedEffect(access, agent.conversationId, followingRevision) {
    val previous = following.value
    following = AssistantOverviewList(previous)
    try {
      following = AssistantOverviewList(
        runInterruptible(Dispatchers.IO) { checkNotNull(access).following() },
        loading = false,
      )
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      following = AssistantOverviewList(previous, loading = false, failed = true)
    }
  }

  LaunchedEffect(access, agent.conversationId, promotionRevision) {
    val previous = promotions.value
    promotions = AssistantOverviewList(previous)
    try {
      promotions = AssistantOverviewList(
        runInterruptible(Dispatchers.IO) { checkNotNull(access).pendingPromotions() },
        loading = false,
      )
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      promotions = AssistantOverviewList(previous, loading = false, failed = true)
    }
  }

  LaunchedEffect(access, agent.conversationId, scheduleRevision) {
    val previous = schedules.value
    schedules = AssistantOverviewList(previous)
    try {
      schedules = AssistantOverviewList(
        runInterruptible(Dispatchers.IO) { checkNotNull(access).schedules() },
        loading = false,
      )
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      schedules = AssistantOverviewList(previous, loading = false, failed = true)
    }
  }

  val hasProjectSchedules = schedules.value.orEmpty().any { !it.projectId.isNullOrBlank() }
  LaunchedEffect(access, agent.conversationId, hasProjectSchedules) {
    if (access == null || !hasProjectSchedules) return@LaunchedEffect
    projectNames = runInterruptible(Dispatchers.IO) { access.projectNames() }
  }

  LaunchedEffect(access, agent.conversationId, followingOpened, focusRuleRevision) {
    if (!followingOpened) return@LaunchedEffect
    val previous = focusRules.value
    focusRules = AssistantOverviewList(previous)
    try {
      focusRules = AssistantOverviewList(
        runInterruptible(Dispatchers.IO) { checkNotNull(access).focusRules() },
        loading = false,
      )
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      focusRules = AssistantOverviewList(previous, loading = false, failed = true)
    }
  }

  LaunchedEffect(access, agent.conversationId, libraryOpened, deliveryRevision, deliveryOffset) {
    if (!libraryOpened) return@LaunchedEffect
    val previous = deliveries.value
    deliveries = AssistantOverviewList(previous)
    try {
      val page = runInterruptible(Dispatchers.IO) { checkNotNull(access).deliveries(deliveryOffset, agent.conversationId) }
      val items = if (deliveryOffset == 0) page.items else previous?.items.orEmpty() + page.items
      deliveries = AssistantOverviewList(page.copy(items = items.distinctBy { it.id }), loading = false)
    } catch (e: CancellationException) {
      throw e
    } catch (_: Exception) {
      deliveries = AssistantOverviewList(previous, loading = false, failed = true)
    }
  }

  fun runMutation(key: String, successToastRes: Int? = null, block: () -> Unit, onSuccess: () -> Unit) {
    if (access == null || key in busyIds) return
    busyIds = busyIds + key
    scope.launch {
      try {
        runInterruptible(Dispatchers.IO) { block() }
        onSuccess()
        if (successToastRes != null) xopcShowToast(context, successToastRes)
      } catch (e: CancellationException) {
        throw e
      } catch (_: Exception) {
        xopcShowToast(context, R.string.assistant_overview_action_failed)
      } finally {
        busyIds = busyIds - key
      }
    }
  }

  fun resolvePending(item: AssistantPendingItem, action: String) {
    if (gatewayId == null) return
    runMutation(key = "pending-${item.id}", block = { checkNotNull(access).resolvePending(gatewayId, item.id, action) },
      onSuccess = {
        proactive = proactive.copy(value = proactive.value.orEmpty().filterNot { it.id == item.id })
        proactiveRevision++
      })
  }

  pendingApproval?.let { item ->
    AlertDialog(onDismissRequest = { pendingApproval = null },
      title = { Text(stringResource(R.string.ada_pending_approve)) },
      text = { Text(listOfNotNull(item.title, item.proposal, item.draft).joinToString("\n\n"),
        modifier = Modifier.heightIn(max = 300.dp).verticalScroll(rememberScrollState())) },
      dismissButton = { TextButton(onClick = { pendingApproval = null }) { Text(stringResource(android.R.string.cancel)) } },
      confirmButton = { TextButton(onClick = { pendingApproval = null; resolvePending(item, "approve") }) {
        Text(stringResource(R.string.ada_pending_approve))
      } })
  }

  AssistantOverviewContent(
    agent = agent,
    avatar = avatar,
    clarification = clarification,
    tab = tab,
    onTab = { next ->
      tab = next
      if (next == AssistantOverviewTab.Following) followingOpened = true
      if (next == AssistantOverviewTab.Library) libraryOpened = true
    },
    work = work,
    proactive = proactive,
    onProactiveRetry = { proactiveRevision++ },
    onProactiveApprove = { item -> if (item.requiresApproval) pendingApproval = item else resolvePending(item, "approve") },
    onProactiveDigest = { item -> resolvePending(item, "move_to_digest") },
    following = following,
    promotions = promotions,
    schedules = schedules,
    projectNames = projectNames,
    focusRules = focusRules,
    deliveries = deliveries,
    busyIds = busyIds,
    onClose = onClose,
    onEdit = onEdit,
    onTask = onTask,
    onPrefillChat = onPrefillChat,
    onOpenSchedule = onOpenSchedule,
    onDelivery = onDelivery,
    onWorkMore = {
      if (work.failed) workRevision++ else workOffset = work.value?.history?.size ?: 0
    },
    onFollowingRetry = {
      followingRevision++
      promotionRevision++
    },
    onScheduleRetry = { scheduleRevision++ },
    onFocusRulesRetry = { focusRuleRevision++ },
    onDeliveryMore = {
      if (deliveries.failed) deliveryRevision++ else deliveries.value?.nextOffset?.let { deliveryOffset = it }
    },
    onAcceptPromotion = { promo ->
      runMutation(
        key = "promo-${promo.id}",
        block = { checkNotNull(access).acceptPromotion(promo.id) },
        onSuccess = {
          promotionRevision++
          focusRuleRevision++
          followingRevision++
        },
      )
    },
    onDismissPromotion = { promo ->
      runMutation(
        key = "promo-${promo.id}",
        block = { checkNotNull(access).dismissPromotion(promo.id) },
        onSuccess = { promotionRevision++ },
      )
    },
    onToggleRecurring = { item ->
      val nextStatus = if (item.status == "active") "paused" else "active"
      runMutation(
        key = "recurring-${item.id}",
        block = { checkNotNull(access).patchAttentionStatus(item.id, item.revision, nextStatus) },
        onSuccess = { followingRevision++ },
      )
    },
    onStopRecurring = { item ->
      runMutation(
        key = "recurring-${item.id}",
        block = { checkNotNull(access).patchAttentionStatus(item.id, item.revision, "completed") },
        onSuccess = { followingRevision++ },
      )
    },
    onToggleSchedule = { task ->
      runMutation(
        key = "schedule-${task.id}",
        block = { checkNotNull(access).setScheduleEnabled(task, !task.enabled) },
        onSuccess = { scheduleRevision++ },
      )
    },
    onRunSchedule = { task ->
      runMutation(
        key = "schedule-${task.id}",
        successToastRes = R.string.assistant_overview_run_started,
        block = { checkNotNull(access).runScheduleNow(task) },
        onSuccess = { scheduleRevision++ },
      )
    },
    onToggleFocusRule = { rule ->
      runMutation(
        key = "focus-${rule.id}",
        block = { checkNotNull(access).setFocusRuleEnabled(rule.id, !rule.enabled, rule.revision) },
        onSuccess = { focusRuleRevision++ },
      )
    },
    onDeleteFocusRule = { rule ->
      runMutation(
        key = "focus-${rule.id}",
        block = { checkNotNull(access).deleteFocusRule(rule.id) },
        onSuccess = { focusRuleRevision++ },
      )
    },
    avatarLoading = avatarLoading,
    modifier = modifier,
  )
}

@Composable
internal fun AssistantOverviewContent(
  agent: AssistantRecord,
  avatar: Bitmap?,
  clarification: String?,
  tab: AssistantOverviewTab,
  onTab: (AssistantOverviewTab) -> Unit,
  work: AssistantOverviewList<AssistantWorkPage>,
  following: AssistantOverviewList<ProactiveFollowingSnapshot> = AssistantOverviewList(ProactiveFollowingSnapshot(), loading = false),
  promotions: AssistantOverviewList<List<AutonomyPromotion>> = AssistantOverviewList(emptyList(), loading = false),
  schedules: AssistantOverviewList<List<AutomationSummary>> = AssistantOverviewList(emptyList(), loading = false),
  projectNames: Map<String, String> = emptyMap(),
  focusRules: AssistantOverviewList<List<ProactiveFocusRule>> = AssistantOverviewList(emptyList(), loading = false),
  deliveries: AssistantOverviewList<AssistantDeliveryPage> = AssistantOverviewList(),
  proactive: AssistantOverviewList<List<AssistantPendingItem>> = AssistantOverviewList(loading = false),
  onProactiveRetry: () -> Unit = {},
  onProactiveApprove: (AssistantPendingItem) -> Unit = {},
  onProactiveDigest: (AssistantPendingItem) -> Unit = {},
  busyIds: Set<String> = emptySet(),
  onClose: () -> Unit = {},
  onEdit: () -> Unit = {},
  onTask: (String) -> Unit = {},
  onPrefillChat: (String) -> Unit = {},
  onOpenSchedule: (String) -> Unit = {},
  onDelivery: (AssistantDelivery) -> Unit = {},
  onWorkMore: () -> Unit = {},
  onFollowingRetry: () -> Unit = {},
  onScheduleRetry: () -> Unit = {},
  onFocusRulesRetry: () -> Unit = {},
  onDeliveryMore: () -> Unit = {},
  onAcceptPromotion: (AutonomyPromotion) -> Unit = {},
  onDismissPromotion: (AutonomyPromotion) -> Unit = {},
  onToggleRecurring: (ProactiveRecurringFollowUp) -> Unit = {},
  onStopRecurring: (ProactiveRecurringFollowUp) -> Unit = {},
  onToggleSchedule: (AutomationSummary) -> Unit = {},
  onRunSchedule: (AutomationSummary) -> Unit = {},
  onToggleFocusRule: (ProactiveFocusRule) -> Unit = {},
  onDeleteFocusRule: (ProactiveFocusRule) -> Unit = {},
  avatarLoading: Boolean = false,
  modifier: Modifier = Modifier,
) {
  val tabs = AssistantOverviewTab.entries
  val pager = key(agent.conversationId) {
    rememberPagerState(initialPage = tab.ordinal) { tabs.size }
  }
  val scope = rememberCoroutineScope()
  val commitTab by rememberUpdatedState(onTab)
  LaunchedEffect(pager) {
    snapshotFlow { pager.settledPage }.collect { page ->
      tabs.getOrNull(page)?.let(commitTab)
    }
  }
  val density = LocalDensity.current
  val maxCollapse = with(density) { 60.dp.toPx() }
  val collapse = rememberSaveable(agent.conversationId) { mutableFloatStateOf(0f) }
  val scroll = remember(maxCollapse) {
    object : NestedScrollConnection {
      override fun onPreScroll(available: Offset, source: NestedScrollSource): Offset {
        val before = collapse.floatValue
        val next = (before - available.y).coerceIn(0f, maxCollapse)
        if (next != before) collapse.floatValue = next
        return Offset(0f, before - next)
      }
    }
  }

  val current = work.value?.current.orEmpty()
  val needsAttention = current.filter { it.needsAttention }
  val active = current.filter { !it.needsAttention && !it.ended }
  val attention = needsAttention.size + proactive.value.orEmpty().size + (if (clarification != null) 1 else 0)
  val running = active.count { it.displayStatus == "running" }
  val followingBadge = ProactivityRepository.followingBadgeCount(following.value, promotions.value, schedules.value)

  val taskPrefill = stringResource(R.string.assistant_overview_prefill_task)
  val followUpPrefill = stringResource(R.string.assistant_overview_prefill_followup)
  val schedulePrefill = stringResource(R.string.assistant_overview_prefill_schedule)
  val focusRulePrefill = stringResource(R.string.assistant_overview_prefill_focus_rule)
  val taskStarters = listOf(
    stringResource(R.string.assistant_overview_task_starter_1),
    stringResource(R.string.assistant_overview_task_starter_2),
  )
  val followingStarters = listOf(
    stringResource(R.string.assistant_overview_following_starter_1),
    stringResource(R.string.assistant_overview_following_starter_2),
    stringResource(R.string.assistant_overview_following_starter_3),
  )

  Column(
    modifier
      .fillMaxSize()
      .background(MaterialTheme.colorScheme.background)
      .windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))
      .padding(horizontal = 16.dp)
      .testTag("assistant-overview"),
  ) {
    AssistantOverviewHeader(
      agent = agent,
      avatar = avatar,
      avatarLoading = avatarLoading,
      attention = attention,
      running = running,
      followingBadge = followingBadge,
      pager = pager,
      collapse = collapse,
      maxCollapse = maxCollapse,
      onTab = { selected ->
        scope.launch { pager.animateScrollToPage(selected.ordinal) }
      },
      onClose = onClose,
      onEdit = onEdit,
    )

    HorizontalPager(
      state = pager,
      modifier = Modifier
        .fillMaxWidth()
        .weight(1f)
        .testTag("assistant-overview-pager"),
      flingBehavior = PagerDefaults.flingBehavior(pager, snapPositionalThreshold = 0.33f),
    ) { index ->
      val pageTab = tabs[index]
      val accessibility = if (index == pager.settledPage) Modifier else Modifier.semantics { hideFromAccessibility() }
      val listTag = when (pageTab) {
        AssistantOverviewTab.Tasks -> "assistant-overview-task-list"
        AssistantOverviewTab.Following -> "assistant-overview-following-list"
        AssistantOverviewTab.Library -> "assistant-overview-library-list"
      }

      LazyColumn(
        modifier = Modifier
          .fillMaxSize()
          .nestedScroll(scroll)
          .then(accessibility)
          .testTag(listTag),
        contentPadding = PaddingValues(bottom = 16.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        when (pageTab) {
          AssistantOverviewTab.Tasks -> {
            item("tasks-create-bar") {
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .padding(top = 2.dp, bottom = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
              ) {
                ChatFirstActionPill(
                  label = stringResource(R.string.assistant_overview_new_task),
                  icon = R.drawable.action_add,
                  tag = "assistant-overview-new-task",
                  onClick = { onPrefillChat(taskPrefill) },
                )
              }
            }

            if (work.loading && work.value == null) {
              item("tasks-loading") { XopcListSkeleton(rows = 3) }
            }

            if (attention > 0 || proactive.failed) {
              item("tasks-attention-header") { OverviewSection(stringResource(R.string.assistant_overview_attention)) }
            }
            clarification?.let { question ->
              item("clarification") {
                OverviewRow(
                  title = question,
                  description = stringResource(R.string.assistant_overview_attention),
                  icon = R.drawable.tab_progress,
                  tag = "assistant-overview-clarification",
                  attention = true,
                  onClick = onClose,
                )
              }
            }
            items(needsAttention, key = { it.id }) { task -> OverviewTaskRow(task, onTask) }
            if (proactive.loading && proactive.value == null) item("proactive-loading") { XopcListSkeleton(rows = 1) }
            if (proactive.failed) item("proactive-error") {
              TextButton(onClick = onProactiveRetry, enabled = !proactive.loading) {
                Text(stringResource(R.string.ada_pending_retry))
              }
            }
            items(proactive.value.orEmpty(), key = { "pending-${it.id}" }) { item ->
              Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 8.dp)) {
                Text(item.title, style = MaterialTheme.typography.titleSmall)
                Text(item.summary, style = MaterialTheme.typography.bodySmall)
                val enabled = !proactive.failed && "pending-${item.id}" !in busyIds
                Row {
                  TextButton(enabled = enabled, onClick = { onProactiveApprove(item) }) {
                    Text(stringResource(if (item.requiresApproval) R.string.ada_pending_approve else R.string.ada_pending_handled))
                  }
                  TextButton(enabled = enabled, onClick = { onProactiveDigest(item) }) {
                    Text(stringResource(R.string.ada_pending_digest))
                  }
                }
              }
            }

            if (active.isNotEmpty()) {
              item("tasks-current-header") { OverviewSection(stringResource(R.string.assistant_overview_current)) }
            }
            items(active, key = { it.id }) { task -> OverviewTaskRow(task, onTask) }

            val included = (needsAttention + active).map { it.id }.toSet()
            val history = (current.filter { it.ended } + work.value?.history.orEmpty())
              .distinctBy { it.id }
              .filterNot { it.id in included }
              .sortedByDescending { it.updatedAt }
            val zone = ZoneId.systemDefault()
            val today = LocalDate.now(zone)
            val monday = today.with(TemporalAdjusters.previousOrSame(DayOfWeek.MONDAY))
            history.groupBy {
              val date = Instant.ofEpochMilli(it.updatedAt).atZone(zone).toLocalDate()
              when {
                date >= today -> R.string.assistant_overview_today
                date >= monday -> R.string.assistant_overview_week
                else -> R.string.assistant_overview_earlier
              }
            }.forEach { (label, tasks) ->
              item("history-$label") { OverviewSection(stringResource(label)) }
              items(tasks, key = { it.id }) { task -> OverviewTaskRow(task, onTask) }
            }

            val tasksEmpty = !work.loading && !work.failed && !proactive.loading && !proactive.failed && proactive.value.orEmpty().isEmpty() &&
              clarification == null && needsAttention.isEmpty() && active.isEmpty() && history.isEmpty()
            if (tasksEmpty) {
              item("tasks-empty") {
                ChatFirstEmptyState(
                  message = stringResource(R.string.assistant_overview_tasks_empty),
                  starters = taskStarters,
                  tagPrefix = "assistant-overview-task-starter",
                  onSelect = onPrefillChat,
                )
              }
            }

            if (work.failed || (work.value?.let { it.history.size < it.total } == true)) {
              item("tasks-footer") {
                TextButton(onClick = onWorkMore, enabled = !work.loading, modifier = Modifier.fillMaxWidth()) {
                  Text(stringResource(if (work.failed) R.string.progress_refresh else R.string.progress_load_more))
                }
              }
            }
          }

          AssistantOverviewTab.Following -> {
            item("following-create-bar") {
              Row(
                modifier = Modifier
                  .fillMaxWidth()
                  .padding(top = 2.dp, bottom = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                verticalAlignment = Alignment.CenterVertically,
              ) {
                ChatFirstActionPill(
                  label = stringResource(R.string.assistant_overview_add_followup),
                  icon = R.drawable.action_eye,
                  tag = "assistant-overview-add-followup",
                  onClick = { onPrefillChat(followUpPrefill) },
                )
                ChatFirstActionPill(
                  label = stringResource(R.string.assistant_overview_add_schedule),
                  icon = R.drawable.action_clock,
                  tag = "assistant-overview-add-schedule",
                  onClick = { onPrefillChat(schedulePrefill) },
                )
              }
            }

            val pendingPromotions = promotions.value.orEmpty().filter { it.status == "pending" }
            val matters = following.value?.matters.orEmpty()
            val oneShot = following.value?.oneShot.orEmpty()
            val recurring = following.value?.recurring.orEmpty()
            val scheduleItems = schedules.value.orEmpty()
            val ruleItems = focusRules.value.orEmpty()

            val initialFollowingLoading = following.loading && following.value == null &&
              schedules.loading && schedules.value == null &&
              focusRules.loading && focusRules.value == null
            val anyFailed = following.failed || promotions.failed || schedules.failed || focusRules.failed
            val anyLoading = following.loading || promotions.loading || schedules.loading || focusRules.loading
            val isEmpty = !anyLoading && !anyFailed &&
              ProactivityRepository.isFollowingEmpty(following.value, promotions.value, schedules.value, focusRules.value)

            if (initialFollowingLoading) {
              item("following-loading") {
                XopcListSkeleton(modifier = Modifier.testTag("assistant-overview-following-loading"), rows = 3)
              }
            } else if (isEmpty) {
              item("following-empty") {
                ChatFirstEmptyState(
                  message = stringResource(R.string.assistant_overview_following_empty),
                  starters = followingStarters,
                  tagPrefix = "assistant-overview-following-starter",
                  onSelect = onPrefillChat,
                )
              }
            } else {
              val showFollowingSection = pendingPromotions.isNotEmpty() ||
                matters.isNotEmpty() || oneShot.isNotEmpty() || recurring.isNotEmpty() ||
                following.failed || promotions.failed
              if (showFollowingSection) {
                item("following-section-header") {
                  OverviewSection(stringResource(R.string.assistant_overview_following_section))
                }
                if (following.failed || promotions.failed) {
                  item("following-retry") {
                    TextButton(onClick = onFollowingRetry) {
                      Text(stringResource(R.string.progress_refresh))
                    }
                  }
                }
                items(pendingPromotions, key = { "promo-${it.id}" }) { promo ->
                  AutonomyPromotionCard(
                    promotion = promo,
                    busy = "promo-${promo.id}" in busyIds,
                    onAccept = { onAcceptPromotion(promo) },
                    onDismiss = { onDismissPromotion(promo) },
                  )
                }
                items(matters, key = { "matter-${it.id}" }) { matter ->
                  val adjustPrompt = stringResource(R.string.assistant_overview_prefill_adjust_followup, matter.title)
                  MatterFollowUpRow(
                    matter = matter,
                    onAdjustInChat = { onPrefillChat(adjustPrompt) },
                  )
                }
                items(oneShot, key = { "oneshot-${it.id}" }) { item ->
                  val adjustPrompt = stringResource(R.string.assistant_overview_prefill_adjust_followup, item.displayTitle)
                  OneShotFollowUpRow(
                    item = item,
                    onAdjustInChat = { onPrefillChat(adjustPrompt) },
                  )
                }
                items(recurring, key = { "recurring-${it.id}" }) { item ->
                  val adjustPrompt = stringResource(R.string.assistant_overview_prefill_adjust_followup, item.subject)
                  RecurringFollowUpRow(
                    item = item,
                    busy = "recurring-${item.id}" in busyIds,
                    onTogglePause = { onToggleRecurring(item) },
                    onStop = { onStopRecurring(item) },
                    onAdjustInChat = { onPrefillChat(adjustPrompt) },
                  )
                }
              }

              if (scheduleItems.isNotEmpty() || schedules.failed) {
                item("schedules-section-header") {
                  OverviewSection(stringResource(R.string.assistant_overview_schedules))
                }
                if (schedules.failed) {
                  item("schedules-retry") {
                    TextButton(onClick = onScheduleRetry) {
                      Text(stringResource(R.string.progress_refresh))
                    }
                  }
                }
                items(scheduleItems, key = { "schedule-${it.id}" }) { task ->
                  val adjustPrompt = stringResource(R.string.assistant_overview_prefill_adjust_schedule, task.name)
                  FollowingScheduleRow(
                    task = task,
                    projectName = task.projectId?.let(projectNames::get),
                    busy = "schedule-${task.id}" in busyIds,
                    onOpen = { onOpenSchedule(task.id) },
                    onToggleEnabled = { onToggleSchedule(task) },
                    onRunNow = { onRunSchedule(task) },
                    onAdjustInChat = { onPrefillChat(adjustPrompt) },
                  )
                }
              }

              item("focus-rules-section-header") {
                Row(
                  modifier = Modifier
                    .fillMaxWidth()
                    .padding(top = 4.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                  OverviewSection(stringResource(R.string.assistant_overview_focus_rules_section))
                  TextButton(
                    onClick = { onPrefillChat(focusRulePrefill) },
                    modifier = Modifier.testTag("assistant-overview-add-focus-rule"),
                  ) {
                    Text(stringResource(R.string.assistant_overview_add_focus_rule))
                  }
                }
              }
              if (focusRules.loading && focusRules.value == null) {
                item("focus-rules-loading") { XopcListSkeleton(rows = 2) }
              }
              if (focusRules.failed) {
                item("focus-rules-retry") {
                  TextButton(onClick = onFocusRulesRetry) {
                    Text(stringResource(R.string.progress_refresh))
                  }
                }
              }
              items(ruleItems, key = { "focus-${it.id}" }) { rule ->
                FocusRuleRow(
                  rule = rule,
                  busy = "focus-${rule.id}" in busyIds,
                  onToggleEnabled = { onToggleFocusRule(rule) },
                  onDelete = { onDeleteFocusRule(rule) },
                )
              }
            }
          }

          AssistantOverviewTab.Library -> {
            if (deliveries.loading && deliveries.value == null) item { DeliveryListSkeleton() }
            items(deliveries.value?.items.orEmpty(), key = { it.id }) { delivery ->
              OverviewRow(
                title = delivery.title,
                description = delivery.taskTitle ?: stringResource(R.string.assistant_overview_source),
                icon = R.drawable.tab_notes,
                tag = "assistant-overview-delivery-${delivery.id}",
                onClick = { onDelivery(delivery) },
              )
            }
            if (deliveries.value?.items?.isEmpty() == true && !deliveries.loading && !deliveries.failed) {
              item {
                Text(
                  stringResource(R.string.assistant_overview_no_deliveries),
                  Modifier.padding(12.dp),
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
              }
            }
            if (deliveries.loading && deliveries.value != null) {
              item("delivery-footer") {
                Box(
                  Modifier
                    .fillMaxWidth()
                    .height(48.dp)
                    .testTag("assistant-overview-library-loading-more"),
                  contentAlignment = Alignment.Center,
                ) {
                  BrandLoadingIndicator(extent = 22.dp, compact = true)
                }
              }
            } else if (deliveries.failed || deliveries.value?.nextOffset != null) {
              item("delivery-footer") {
                TextButton(onClick = onDeliveryMore, modifier = Modifier.fillMaxWidth()) {
                  Text(stringResource(if (deliveries.failed) R.string.me_retry else R.string.progress_load_more))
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
private fun AssistantOverviewHeader(
  agent: AssistantRecord,
  avatar: Bitmap?,
  avatarLoading: Boolean,
  attention: Int,
  running: Int,
  followingBadge: Int,
  pager: PagerState,
  collapse: FloatState,
  maxCollapse: Float,
  onTab: (AssistantOverviewTab) -> Unit,
  onClose: () -> Unit,
  onEdit: () -> Unit,
) {
  val extent = (116 - 48 * (collapse.floatValue / maxCollapse).coerceIn(0f, 1f)).dp
  val selectedTab = AssistantOverviewTab.entries.getOrElse(pager.settledPage) { AssistantOverviewTab.Tasks }
  Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
    IconButton(onClick = onClose, modifier = Modifier.align(Alignment.End).testTag("assistant-overview-close")) {
      Icon(painterResource(R.drawable.action_close), stringResource(R.string.assistant_close))
    }
    val editLabel = stringResource(R.string.assistant_overview_edit)
    Box(
      Modifier
        .size(extent)
        .clip(CircleShape)
        .testTag("assistant-overview-avatar")
        .clickable(role = Role.Button, onClick = onEdit)
        .semantics { contentDescription = editLabel },
    ) {
      AssistantAvatar(avatar, agent.appearance, extent, active = true, loading = avatarLoading)
    }
    Text(
      agent.displayName,
      Modifier.padding(top = 5.dp),
      fontWeight = FontWeight.Bold,
      style = MaterialTheme.typography.headlineSmall,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )
    if (attention > 0 || running > 0) {
      Row(
        Modifier.padding(top = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        Box(
          Modifier
            .size(6.dp)
            .background(
              if (attention > 0) LocalAttentionColors.current.foreground else MaterialTheme.colorScheme.primary,
              CircleShape,
            ),
        )
        Text(
          if (attention > 0) stringResource(R.string.progress_attention_count, attention)
          else stringResource(R.string.assistant_overview_running, running),
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
      }
    }
    SegmentedTabs(
      options = listOf(
        SegmentOption(
          value = AssistantOverviewTab.Tasks,
          label = stringResource(R.string.progress_tasks),
          tag = "assistant-overview-tasks-tab",
          icon = R.drawable.action_task_list,
          count = attention.takeIf { it > 0 },
        ),
        SegmentOption(
          value = AssistantOverviewTab.Following,
          label = stringResource(R.string.assistant_overview_following),
          tag = "assistant-overview-following-tab",
          icon = R.drawable.action_eye,
          count = followingBadge.takeIf { it > 0 },
        ),
        SegmentOption(
          value = AssistantOverviewTab.Library,
          label = stringResource(R.string.assistant_overview_library),
          tag = "assistant-overview-library-tab",
          icon = R.drawable.tab_notes,
        ),
      ),
      selected = selectedTab,
      onSelect = onTab,
      modifier = Modifier.padding(top = 12.dp, bottom = 8.dp),
      swipeToSelect = true,
      pager = pager,
    )
  }
}

@Composable
private fun ChatFirstActionPill(
  label: String,
  icon: Int,
  tag: String,
  onClick: () -> Unit,
) {
  Surface(
    onClick = onClick,
    modifier = Modifier
      .heightIn(min = 36.dp)
      .testTag(tag),
    shape = CircleShape,
    color = MaterialTheme.colorScheme.surfaceContainer,
    contentColor = MaterialTheme.colorScheme.onSurface,
  ) {
    Row(
      modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      Icon(
        painter = painterResource(icon),
        contentDescription = null,
        modifier = Modifier.size(15.dp),
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      Text(
        text = label,
        style = MaterialTheme.typography.labelLarge,
        fontWeight = FontWeight.Medium,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
    }
  }
}

@Composable
private fun ChatFirstEmptyState(
  message: String,
  starters: List<String>,
  tagPrefix: String,
  onSelect: (String) -> Unit,
) {
  Column(
    modifier = Modifier
      .fillMaxWidth()
      .padding(horizontal = 4.dp, vertical = 18.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(10.dp),
  ) {
    Text(
      text = message,
      style = MaterialTheme.typography.bodyMedium,
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      textAlign = TextAlign.Center,
      modifier = Modifier.padding(horizontal = 8.dp),
    )
    Column(
      modifier = Modifier.fillMaxWidth(),
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      starters.forEachIndexed { index, starter ->
        Surface(
          onClick = { onSelect(starter) },
          modifier = Modifier
            .fillMaxWidth()
            .testTag("$tagPrefix-$index"),
          shape = themedCorners(12),
          color = MaterialTheme.colorScheme.surfaceContainerLow,
          contentColor = MaterialTheme.colorScheme.onSurface,
        ) {
          Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 11.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Text(
              text = starter,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.weight(1f),
            )
            Icon(
              painter = painterResource(R.drawable.action_chevron_right),
              contentDescription = null,
              modifier = Modifier.size(14.dp),
              tint = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }
      }
    }
  }
}

@Composable
private fun AutonomyPromotionCard(
  promotion: AutonomyPromotion,
  busy: Boolean,
  onAccept: () -> Unit,
  onDismiss: () -> Unit,
) {
  Surface(
    modifier = Modifier
      .fillMaxWidth()
      .testTag("assistant-overview-promotion-${promotion.id}"),
    shape = themedCorners(14),
    color = MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.55f),
    contentColor = MaterialTheme.colorScheme.onPrimaryContainer,
  ) {
    Column(
      modifier = Modifier.padding(12.dp),
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        Icon(
          painter = painterResource(R.drawable.action_bolt),
          contentDescription = null,
          modifier = Modifier.size(16.dp),
          tint = MaterialTheme.colorScheme.primary,
        )
        Text(
          text = promotion.title,
          style = MaterialTheme.typography.titleSmall,
          fontWeight = FontWeight.SemiBold,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
      }
      if (promotion.summary.isNotBlank()) {
        Text(
          text = promotion.summary,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurface,
        )
      }
      Text(
        text = listOfNotNull(
          stringResource(R.string.assistant_overview_promotion_streak, promotion.consecutiveApprovals),
          promotion.safetyBoundary.takeIf(String::isNotBlank),
        ).joinToString(" · "),
        style = MaterialTheme.typography.labelSmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      Row(
        modifier = Modifier.padding(top = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Surface(
          onClick = onAccept,
          enabled = !busy,
          modifier = Modifier.testTag("assistant-overview-promotion-accept-${promotion.id}"),
          shape = CircleShape,
          color = MaterialTheme.colorScheme.primary,
          contentColor = MaterialTheme.colorScheme.onPrimary,
        ) {
          Text(
            text = stringResource(R.string.assistant_overview_promotion_accept),
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.Medium,
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp),
          )
        }
        Surface(
          onClick = onDismiss,
          enabled = !busy,
          modifier = Modifier.testTag("assistant-overview-promotion-dismiss-${promotion.id}"),
          shape = CircleShape,
          color = MaterialTheme.colorScheme.surfaceContainerHigh,
          contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
        ) {
          Text(
            text = stringResource(R.string.assistant_overview_promotion_dismiss),
            style = MaterialTheme.typography.labelMedium,
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 7.dp),
          )
        }
      }
    }
  }
}

@Composable
private fun MatterFollowUpRow(
  matter: ProactiveMatter,
  onAdjustInChat: () -> Unit,
) {
  val waiting = matter.status == "waiting_user"
  val paused = matter.status == "paused"
  val statusLabel = when {
    waiting -> stringResource(R.string.assistant_overview_matter_waiting)
    paused -> stringResource(R.string.assistant_overview_matter_paused)
    else -> stringResource(R.string.assistant_overview_matter_active)
  }
  val nextCheck = matter.nextCheckAt?.let { formatOverviewTimestamp(it) }?.let {
    stringResource(R.string.assistant_overview_next_check, it)
  }
  val subtitle = matter.lastSummary.ifBlank { matter.goal.ifBlank { matter.notifyWhen } }
  val meta = listOfNotNull(statusLabel, nextCheck).joinToString(" · ")
  Surface(
    modifier = Modifier
      .fillMaxWidth()
      .testTag("assistant-overview-matter-${matter.id}"),
    shape = themedCorners(12),
    color = if (waiting) LocalAttentionColors.current.fill else MaterialTheme.colorScheme.surfaceContainerLow,
    contentColor = MaterialTheme.colorScheme.onSurface,
  ) {
    Row(
      modifier = Modifier
        .heightIn(min = 56.dp)
        .padding(start = 10.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Icon(
        painter = painterResource(R.drawable.action_eye),
        contentDescription = null,
        modifier = Modifier.size(18.dp),
        tint = if (waiting) LocalAttentionColors.current.foreground else MaterialTheme.colorScheme.onSurfaceVariant,
      )
      Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
          text = matter.title,
          style = MaterialTheme.typography.titleSmall,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
        if (subtitle.isNotBlank()) {
          Text(
            text = subtitle,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
          )
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
          Box(
            Modifier
              .size(6.dp)
              .background(
                when {
                  waiting -> LocalAttentionColors.current.foreground
                  paused -> MaterialTheme.colorScheme.onSurfaceVariant
                  else -> MaterialTheme.colorScheme.primary
                },
                CircleShape,
              ),
          )
          Text(
            text = meta,
            style = MaterialTheme.typography.labelSmall,
            color = if (waiting) LocalAttentionColors.current.foreground else MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
      InlineRowActionButton(
        icon = R.drawable.tab_conversations,
        contentDescription = stringResource(R.string.assistant_overview_adjust_in_chat),
        tag = "assistant-overview-matter-adjust-${matter.id}",
        onClick = onAdjustInChat,
      )
    }
  }
}

@Composable
private fun OneShotFollowUpRow(
  item: ProactiveOneShotFollowUp,
  onAdjustInChat: () -> Unit,
) {
  val checkText = item.checkAt?.let { formatOverviewTimestamp(it) }?.let {
    stringResource(R.string.assistant_overview_check_at, it)
  }
  val summaryText = item.waitSummary?.takeIf(String::isNotBlank) ?: item.summary.takeIf(String::isNotBlank)
  val description = listOfNotNull(checkText, summaryText).joinToString(" · ")
    .ifBlank { stringResource(R.string.assistant_overview_matter_active) }
  Surface(
    modifier = Modifier
      .fillMaxWidth()
      .testTag("assistant-overview-oneshot-${item.id}"),
    shape = themedCorners(12),
    color = MaterialTheme.colorScheme.surfaceContainerLow,
    contentColor = MaterialTheme.colorScheme.onSurface,
  ) {
    Row(
      modifier = Modifier
        .heightIn(min = 52.dp)
        .padding(start = 10.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Icon(
        painter = painterResource(R.drawable.action_clock),
        contentDescription = null,
        modifier = Modifier.size(18.dp),
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
          text = item.displayTitle,
          style = MaterialTheme.typography.titleSmall,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
        Text(
          text = description,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
      }
      InlineRowActionButton(
        icon = R.drawable.tab_conversations,
        contentDescription = stringResource(R.string.assistant_overview_adjust_in_chat),
        tag = "assistant-overview-oneshot-adjust-${item.id}",
        onClick = onAdjustInChat,
      )
    }
  }
}

@Composable
private fun RecurringFollowUpRow(
  item: ProactiveRecurringFollowUp,
  busy: Boolean,
  onTogglePause: () -> Unit,
  onStop: () -> Unit,
  onAdjustInChat: () -> Unit,
) {
  val active = item.status == "active"
  val statusLabel = stringResource(
    if (active) R.string.assistant_overview_matter_active else R.string.assistant_overview_matter_paused,
  )
  val nextCheck = if (active) {
    item.nextCheckAt?.let { formatOverviewTimestamp(it) }?.let {
      stringResource(R.string.assistant_overview_next_check, it)
    }
  } else null
  val meta = listOfNotNull(statusLabel, nextCheck).joinToString(" · ")
  Surface(
    modifier = Modifier
      .fillMaxWidth()
      .testTag("assistant-overview-recurring-${item.id}"),
    shape = themedCorners(12),
    color = MaterialTheme.colorScheme.surfaceContainerLow,
    contentColor = MaterialTheme.colorScheme.onSurface,
  ) {
    Row(
      modifier = Modifier
        .heightIn(min = 56.dp)
        .padding(start = 10.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Icon(
        painter = painterResource(R.drawable.action_eye),
        contentDescription = null,
        modifier = Modifier.size(18.dp),
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
          text = item.subject,
          style = MaterialTheme.typography.titleSmall,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
        if (item.summary.isNotBlank()) {
          Text(
            text = item.summary,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
          Box(
            Modifier
              .size(6.dp)
              .background(
                if (active) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                CircleShape,
              ),
          )
          Text(
            text = meta,
            style = MaterialTheme.typography.labelSmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
      Row(verticalAlignment = Alignment.CenterVertically) {
        InlineRowActionButton(
          icon = if (active) R.drawable.message_pause else R.drawable.action_play,
          contentDescription = stringResource(
            if (active) R.string.assistant_overview_pause else R.string.assistant_overview_resume,
          ),
          tag = "assistant-overview-recurring-toggle-${item.id}",
          enabled = !busy,
          onClick = onTogglePause,
        )
        InlineRowActionButton(
          icon = R.drawable.action_stop,
          contentDescription = stringResource(R.string.assistant_overview_stop),
          tag = "assistant-overview-recurring-stop-${item.id}",
          enabled = !busy,
          onClick = onStop,
        )
        InlineRowActionButton(
          icon = R.drawable.tab_conversations,
          contentDescription = stringResource(R.string.assistant_overview_adjust_in_chat),
          tag = "assistant-overview-recurring-adjust-${item.id}",
          enabled = !busy,
          onClick = onAdjustInChat,
        )
      }
    }
  }
}

@Composable
private fun FollowingScheduleRow(
  task: AutomationSummary,
  projectName: String? = null,
  busy: Boolean,
  onOpen: () -> Unit,
  onToggleEnabled: () -> Unit,
  onRunNow: () -> Unit,
  onAdjustInChat: () -> Unit,
) {
  val description = if (!task.enabled) {
    stringResource(
      if (isCompletedOneTimeAutomation(task)) R.string.automation_status_completed
      else R.string.automation_paused,
    )
  } else {
    task.nextRunAtMs?.let { formatOverviewTimestamp(it) }
      ?: stringResource(R.string.assistant_overview_repeats)
  }
  Surface(
    modifier = Modifier
      .fillMaxWidth()
      .testTag("assistant-overview-schedule-${task.id}"),
    shape = themedCorners(12),
    color = MaterialTheme.colorScheme.surfaceContainerLow,
    contentColor = MaterialTheme.colorScheme.onSurface,
  ) {
    Row(
      modifier = Modifier
        .heightIn(min = 56.dp)
        .padding(start = 10.dp, end = 4.dp, top = 6.dp, bottom = 6.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Row(
        modifier = Modifier
          .weight(1f)
          .clip(themedCorners(8))
          .clickable(role = Role.Button, onClick = onOpen)
          .padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        Icon(
          painter = painterResource(R.drawable.action_clock),
          contentDescription = null,
          modifier = Modifier.size(18.dp),
          tint = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            Text(
              text = task.name,
              style = MaterialTheme.typography.titleSmall,
              maxLines = 2,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.weight(1f, fill = false),
            )
            if (!projectName.isNullOrBlank()) {
              Surface(
                shape = CircleShape,
                color = MaterialTheme.colorScheme.surfaceContainerHigh,
                contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
              ) {
                Text(
                  text = projectName,
                  style = MaterialTheme.typography.labelSmall,
                  maxLines = 1,
                  overflow = TextOverflow.Ellipsis,
                  modifier = Modifier.padding(horizontal = 6.dp, vertical = 1.dp),
                )
              }
            }
          }
          Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            Box(
              Modifier
                .size(6.dp)
                .background(
                  if (task.enabled) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant,
                  CircleShape,
                ),
            )
            Text(
              text = description,
              style = MaterialTheme.typography.bodySmall,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }
      }
      Row(verticalAlignment = Alignment.CenterVertically) {
        if (task.canToggle) {
          InlineRowActionButton(
            icon = if (task.enabled) R.drawable.message_pause else R.drawable.action_play,
            contentDescription = stringResource(
              if (task.enabled) R.string.assistant_overview_pause else R.string.assistant_overview_resume,
            ),
            tag = "assistant-overview-schedule-toggle-${task.id}",
            enabled = !busy,
            onClick = onToggleEnabled,
          )
        }
        if (task.canRun) {
          InlineRowActionButton(
            icon = R.drawable.action_refresh,
            contentDescription = stringResource(R.string.assistant_overview_run_now),
            tag = "assistant-overview-schedule-run-${task.id}",
            enabled = !busy,
            onClick = onRunNow,
          )
        }
        InlineRowActionButton(
          icon = R.drawable.tab_conversations,
          contentDescription = stringResource(R.string.assistant_overview_adjust_in_chat),
          tag = "assistant-overview-schedule-adjust-${task.id}",
          enabled = !busy,
          onClick = onAdjustInChat,
        )
      }
    }
  }
}

@Composable
private fun FocusRuleRow(
  rule: ProactiveFocusRule,
  busy: Boolean,
  onToggleEnabled: () -> Unit,
  onDelete: () -> Unit,
) {
  val modeLabel = when (rule.mode) {
    "mute" -> stringResource(R.string.assistant_overview_focus_mode_mute)
    "briefing_topic" -> stringResource(R.string.assistant_overview_focus_mode_briefing)
    else -> stringResource(R.string.assistant_overview_focus_mode_watch)
  }
  val (pillFill, pillText) = when (rule.mode) {
    "mute" -> MaterialTheme.colorScheme.surfaceContainerHigh to MaterialTheme.colorScheme.onSurfaceVariant
    "briefing_topic" -> LocalStatusColors.current.successSoft to LocalStatusColors.current.success
    else -> MaterialTheme.colorScheme.primaryContainer to MaterialTheme.colorScheme.primary
  }
  Surface(
    modifier = Modifier
      .fillMaxWidth()
      .testTag("assistant-overview-focus-${rule.id}"),
    shape = themedCorners(12),
    color = MaterialTheme.colorScheme.surfaceContainerLow,
    contentColor = MaterialTheme.colorScheme.onSurface,
  ) {
    Row(
      modifier = Modifier
        .heightIn(min = 56.dp)
        .padding(start = 10.dp, end = 4.dp, top = 8.dp, bottom = 8.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Surface(shape = CircleShape, color = pillFill, contentColor = pillText) {
            Text(
              text = modeLabel,
              style = MaterialTheme.typography.labelSmall,
              fontWeight = FontWeight.Medium,
              modifier = Modifier.padding(horizontal = 8.dp, vertical = 2.dp),
            )
          }
          Text(
            text = rule.title,
            style = MaterialTheme.typography.titleSmall,
            color = if (rule.enabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
          )
        }
        if (rule.instruction.isNotBlank() && rule.instruction != rule.title) {
          Text(
            text = rule.instruction,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
      XopcSwitch(
        checked = rule.enabled,
        onCheckedChange = { onToggleEnabled() },
        enabled = !busy,
        modifier = Modifier
          .scale(0.82f)
          .testTag("assistant-overview-focus-toggle-${rule.id}"),
      )
      InlineRowActionButton(
        icon = R.drawable.action_delete,
        contentDescription = stringResource(R.string.assistant_overview_focus_delete),
        tag = "assistant-overview-focus-delete-${rule.id}",
        enabled = !busy,
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
        onClick = onDelete,
      )
    }
  }
}

@Composable
private fun InlineRowActionButton(
  icon: Int,
  contentDescription: String,
  tag: String,
  enabled: Boolean = true,
  tint: Color = MaterialTheme.colorScheme.onSurfaceVariant,
  onClick: () -> Unit,
) {
  IconButton(
    onClick = onClick,
    enabled = enabled,
    modifier = Modifier
      .size(36.dp)
      .testTag(tag),
  ) {
    Icon(
      painter = painterResource(icon),
      contentDescription = contentDescription,
      modifier = Modifier.size(17.dp),
      tint = tint,
    )
  }
}

private fun formatOverviewTimestamp(epochMs: Long): String =
  DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(epochMs))

@Composable
private fun DeliveryListSkeleton() {
  XopcListSkeleton(modifier = Modifier.testTag("assistant-overview-library-loading"), rows = 3)
}

@Composable
private fun OverviewSection(title: String) {
  Text(
    title,
    Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
    style = MaterialTheme.typography.labelLarge,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
  )
}

@Composable
private fun OverviewTaskRow(task: AssistantWork, onTask: (String) -> Unit) {
  val status = taskPresentationLabel(task.displayStatus)
  val stamp = task.updatedAt.takeIf { it > 0 }?.let { DateFormat.getDateInstance(DateFormat.SHORT).format(Date(it)) }
  OverviewRow(
    title = task.title,
    description = listOfNotNull(status, stamp).joinToString(" · "),
    icon = R.drawable.tab_progress,
    tag = "assistant-overview-task-${task.id}",
    attention = task.needsAttention,
    onClick = { onTask(task.id) },
  )
}

@Composable
private fun OverviewRow(
  title: String,
  description: String,
  icon: Int,
  tag: String,
  attention: Boolean = false,
  onClick: () -> Unit,
) {
  Surface(
    onClick = onClick,
    modifier = Modifier
      .fillMaxWidth()
      .testTag(tag),
    shape = themedCorners(12),
    color = if (attention) LocalAttentionColors.current.fill else Color.Transparent,
    contentColor = MaterialTheme.colorScheme.onSurface,
  ) {
    Row(
      Modifier
        .heightIn(min = 52.dp)
        .padding(horizontal = 8.dp, vertical = 5.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      Icon(painterResource(icon), null, Modifier.size(19.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(title, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
          if (attention) Box(Modifier.size(6.dp).background(LocalAttentionColors.current.foreground, CircleShape))
          Text(
            description,
            style = MaterialTheme.typography.bodySmall,
            color = if (attention) LocalAttentionColors.current.foreground else MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }
      }
      Icon(painterResource(R.drawable.action_chevron_right), null, Modifier.size(14.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
  }
}
