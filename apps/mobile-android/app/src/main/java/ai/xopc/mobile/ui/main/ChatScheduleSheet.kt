package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ChatSchedule
import ai.xopc.mobile.gateway.ChatScheduleMutationInput
import ai.xopc.mobile.gateway.ChatScheduleRepository
import ai.xopc.mobile.gateway.ChatScheduleRule
import ai.xopc.mobile.gateway.ChatScheduleRun
import ai.xopc.mobile.gateway.ChatScheduleState
import ai.xopc.mobile.gateway.ChatScheduleTriggerResult
import ai.xopc.mobile.gateway.ComposerPaletteItem
import ai.xopc.mobile.gateway.ConversationAgent
import ai.xopc.mobile.gateway.ConversationModel
import ai.xopc.mobile.gateway.DEFAULT_CHAT_SCHEDULE_EXPIRES_HOURS
import ai.xopc.mobile.gateway.DEFAULT_CHAT_SCHEDULE_MAX_FAILURES
import ai.xopc.mobile.gateway.DEFAULT_CHAT_SCHEDULE_MAX_RUNS
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerDefaults
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt
import kotlin.math.roundToLong
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

private enum class SchedulePromptField { WatchPrompt, Prompt, StopCondition }
private enum class ScheduleSubView { Main, PromptEditor, AgentPicker, ModelPicker }

private val quickIntervalPresets = listOf(5, 15, 30, 60)

private data class ScheduleStarterTemplate(
  val id: String,
  val labelRes: Int,
  val mode: String,
  val intervalMinutes: Int,
  val promptRes: Int,
  val stopRes: Int?,
)

private val starterTemplates = listOf(
  ScheduleStarterTemplate(
    id = "pr",
    labelRes = R.string.chat_schedule_template_pr_label,
    mode = "watch",
    intervalMinutes = 15,
    promptRes = R.string.chat_schedule_template_pr_prompt,
    stopRes = R.string.chat_schedule_template_pr_stop,
  ),
  ScheduleStarterTemplate(
    id = "build",
    labelRes = R.string.chat_schedule_template_build_label,
    mode = "watch",
    intervalMinutes = 5,
    promptRes = R.string.chat_schedule_template_build_prompt,
    stopRes = R.string.chat_schedule_template_build_stop,
  ),
  ScheduleStarterTemplate(
    id = "digest",
    labelRes = R.string.chat_schedule_template_digest_label,
    mode = "direct",
    intervalMinutes = 60,
    promptRes = R.string.chat_schedule_template_digest_prompt,
    stopRes = null,
  ),
)

private val stopChipsZh = listOf(
  "PR 已合并/关闭" to "PR 已合并（merged）或关闭（closed）",
  "CI 通过" to "CI 检查全部通过",
  "3 次无变化" to "连续 3 次检查无新变化",
)

private val stopChipsEn = listOf(
  "PR merged/closed" to "PR is merged or closed",
  "CI green" to "All CI checks pass",
  "3x unchanged" to "3 consecutive checks with no changes",
)

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun ChatScheduleSheet(
  request: ChatScheduleSheetRequest,
  gatewayId: String?,
  scheduleState: ChatScheduleState?,
  busy: Boolean,
  agents: List<ConversationAgent>,
  models: List<ConversationModel>,
  onDismiss: () -> Unit,
  onLoadComposerPalette: suspend (String) -> List<ComposerPaletteItem>,
  skillsRevision: Int = 0,
  onCreate: suspend (String, ChatScheduleMutationInput) -> ChatScheduleState,
  onUpdate: suspend (String, String, ChatScheduleMutationInput) -> ChatScheduleState,
  onDelete: suspend (String, String) -> ChatScheduleState,
  onActivateDraft: suspend (String, String) -> ChatScheduleState,
  onTriggerNow: suspend (String, String) -> ChatScheduleTriggerResult,
) {
  val context = LocalContext.current
  val configuration = LocalConfiguration.current
  val localeTag = configuration.locales[0].toLanguageTag()
  val isZh = configuration.locales[0].language == "zh"
  val modelLanguage = if (isZh) "zh" else "en"
  val scope = rememberCoroutineScope()
  val scheme = MaterialTheme.colorScheme
  val statusColors = LocalStatusColors.current
  val attentionColors = LocalAttentionColors.current
  val motionAllowed = rememberMotionAllowed()

  val matchingState = scheduleState?.takeIf { it.conversationId == request.conversationId }
  val schedule = matchingState?.schedule
  val runs = matchingState?.runs.orEmpty()
  val prefill = request.prefill

  var activeTab by remember(request) { mutableStateOf(request.initialTab) }
  var subView by remember(request) { mutableStateOf(ScheduleSubView.Main) }
  var editingField by remember(request) { mutableStateOf(SchedulePromptField.Prompt) }

  var mode by remember(request, schedule?.id) {
    mutableStateOf(prefill?.mode ?: schedule?.mode ?: "watch")
  }
  val seedPrompt = remember(request, schedule?.id) {
    val rawPrompt = (prefill?.prompt ?: schedule?.prompt.orEmpty()).trim()
    val rawWatch = (prefill?.watchPrompt ?: schedule?.watchPrompt.orEmpty()).trim()
    if (rawPrompt.isEmpty() && rawWatch.isNotEmpty()) rawWatch else rawPrompt
  }
  val seedWatchPrompt = remember(request, schedule?.id) {
    val rawPrompt = (prefill?.prompt ?: schedule?.prompt.orEmpty()).trim()
    val rawWatch = (prefill?.watchPrompt ?: schedule?.watchPrompt.orEmpty()).trim()
    val effectiveMode = prefill?.mode ?: schedule?.mode ?: "watch"
    if (effectiveMode == "watch" && rawPrompt.isNotEmpty() && rawWatch.isNotEmpty() && rawWatch != rawPrompt) {
      rawWatch
    } else {
      ""
    }
  }
  var watchPrompt by remember(request, schedule?.id) { mutableStateOf(seedWatchPrompt) }
  var prompt by remember(request, schedule?.id) { mutableStateOf(seedPrompt) }
  var stopCondition by remember(request, schedule?.id) {
    mutableStateOf(prefill?.stopCondition ?: schedule?.stopCondition.orEmpty())
  }
  var watcherAgentId by remember(request, schedule?.id) {
    mutableStateOf(prefill?.watcherAgentId ?: schedule?.watcherAgentId.orEmpty())
  }
  var watcherModel by remember(request, schedule?.id) {
    mutableStateOf(prefill?.watcherModel ?: schedule?.watcherModel.orEmpty())
  }

  val initialRule = prefill?.schedule ?: schedule?.schedule
  var cadenceKind by remember(request, schedule?.id) {
    mutableStateOf(if (initialRule is ChatScheduleRule.Cron) "cron" else "interval")
  }
  val initialMins = remember(initialRule) {
    when (initialRule) {
      is ChatScheduleRule.Interval -> (initialRule.everyMs / 60_000L).coerceAtLeast(1L).toInt()
      else -> 15
    }
  }
  var intervalUnit by remember(request, schedule?.id) {
    mutableStateOf(if (initialMins >= 60 && initialMins % 60 == 0) "hours" else "minutes")
  }
  var intervalValue by remember(request, schedule?.id) {
    mutableStateOf(
      if (initialMins >= 60 && initialMins % 60 == 0) (initialMins / 60).toString()
      else initialMins.toString(),
    )
  }
  var cronExpr by remember(request, schedule?.id) {
    mutableStateOf((initialRule as? ChatScheduleRule.Cron)?.expr ?: "*/15 * * * *")
  }
  var customCadenceExpanded by remember(request, schedule?.id) {
    mutableStateOf(initialRule is ChatScheduleRule.Cron || initialMins !in quickIntervalPresets)
  }

  var advancedExpanded by remember(request) { mutableStateOf(false) }
  var maxRunsText by remember(request, schedule?.id) {
    val src = when {
      prefill?.maxRuns != null -> prefill.maxRuns
      schedule != null -> schedule.maxRuns
      else -> DEFAULT_CHAT_SCHEDULE_MAX_RUNS
    }
    mutableStateOf(src?.toString().orEmpty())
  }
  var expiresHoursText by remember(request, schedule?.id) {
    val src = prefill?.expiresInHours ?: DEFAULT_CHAT_SCHEDULE_EXPIRES_HOURS.toDouble()
    mutableStateOf(if (src % 1.0 == 0.0) src.toInt().toString() else src.toString())
  }
  var maxFailuresText by remember(request, schedule?.id) {
    mutableStateOf((schedule?.maxConsecutiveFailures ?: DEFAULT_CHAT_SCHEDULE_MAX_FAILURES).toString())
  }

  var localBusy by remember(request) { mutableStateOf(false) }
  var errorText by remember(request) { mutableStateOf<String?>(null) }
  var confirmDelete by remember(request) { mutableStateOf(false) }

  val nativeAgents = remember(agents) { agents.filterNot { it.isExternalRuntime } }
  val isEditingDraft = prefill?.scheduleId != null && (schedule == null || schedule.id != prefill.scheduleId)
  val isUpdatingExisting = !isEditingDraft && schedule != null && (schedule.isActive || schedule.isPaused)
  val effectiveBusy = busy || localBusy

  val hasCustomWatchPrompt = mode == "watch" && watchPrompt.trim().isNotEmpty() && watchPrompt.trim() != prompt.trim()
  val isAdvancedCustomized = hasCustomWatchPrompt ||
    watcherAgentId.isNotBlank() ||
    watcherModel.isNotBlank() ||
    maxRunsText.trim() != DEFAULT_CHAT_SCHEDULE_MAX_RUNS.toString() ||
    expiresHoursText.trim() != DEFAULT_CHAT_SCHEDULE_EXPIRES_HOURS.toString() ||
    maxFailuresText.trim() != DEFAULT_CHAT_SCHEDULE_MAX_FAILURES.toString()
  val showStarters = schedule == null && prefill?.scheduleId == null && prompt.isBlank() && watchPrompt.isBlank()

  fun currentIntervalMinutes(): Int? {
    val num = intervalValue.trim().toDoubleOrNull() ?: return null
    if (!num.isFinite() || num <= 0.0) return null
    return (num * if (intervalUnit == "hours") 60.0 else 1.0).roundToInt()
  }

  val activeIntervalMinutes = currentIntervalMinutes()
  val isCustomCadence = customCadenceExpanded || cadenceKind == "cron" || activeIntervalMinutes !in quickIntervalPresets
  val cadenceSummary = if (cadenceKind == "cron") {
    "Cron"
  } else if (activeIntervalMinutes != null && activeIntervalMinutes >= 1) {
    ChatScheduleRepository.formatScheduleCadence(
      ChatScheduleRule.Interval(activeIntervalMinutes * 60_000L),
      isZh = isZh,
    )
  } else {
    stringResource(R.string.chat_schedule_cadence_custom)
  }

  fun handleSave() {
    if (effectiveBusy) return
    errorText = null
    val trimmedPrompt = prompt.trim()
    val trimmedWatch = watchPrompt.trim()
    val effectivePrompt = trimmedPrompt.ifBlank { trimmedWatch }
    if (effectivePrompt.isBlank()) {
      errorText = context.getString(R.string.chat_schedule_err_prompt_required)
      return
    }
    val rule: ChatScheduleRule = if (cadenceKind == "cron") {
      val expr = cronExpr.trim()
      if (expr.isBlank()) {
        errorText = context.getString(R.string.chat_schedule_err_cron_required)
        return
      }
      ChatScheduleRule.Cron(expr = expr)
    } else {
      val numeric = intervalValue.trim().toDoubleOrNull()
      if (numeric == null || !numeric.isFinite() || numeric <= 0.0) {
        errorText = context.getString(R.string.chat_schedule_err_interval)
        return
      }
      val everyMs = (numeric * (if (intervalUnit == "hours") 60.0 else 1.0) * 60_000.0).roundToLong()
      if (everyMs < 60_000L) {
        errorText = context.getString(R.string.chat_schedule_err_interval)
        return
      }
      ChatScheduleRule.Interval(everyMs = everyMs)
    }

    val parsedMaxRuns = if (maxRunsText.trim().isEmpty()) {
      null
    } else {
      val v = maxRunsText.trim().toIntOrNull()
      if (v == null || v < 1) {
        errorText = context.getString(R.string.chat_schedule_err_max_runs)
        return
      }
      v
    }
    val parsedExpires = if (expiresHoursText.trim().isEmpty()) {
      null
    } else {
      val v = expiresHoursText.trim().toDoubleOrNull()
      if (v == null || !v.isFinite() || v <= 0.0) {
        errorText = context.getString(R.string.chat_schedule_err_expires)
        return
      }
      v
    }
    val parsedFailures = (maxFailuresText.trim().toIntOrNull() ?: DEFAULT_CHAT_SCHEDULE_MAX_FAILURES).coerceIn(1, 20)
    val normalizedWatch = if (mode == "watch") trimmedWatch.ifBlank { effectivePrompt } else null
    val normalizedAgent = if (mode == "watch") watcherAgentId.trim().takeIf(String::isNotBlank) else null
    val normalizedModel = if (mode == "watch") watcherModel.trim().takeIf(String::isNotBlank) else null
    val normalizedStop = stopCondition.trim().takeIf(String::isNotBlank)

    val mutation = ChatScheduleMutationInput(
      mode = mode,
      prompt = effectivePrompt,
      watchPrompt = normalizedWatch,
      clearWatchPrompt = normalizedWatch == null,
      watcherAgentId = normalizedAgent,
      clearWatcherAgentId = normalizedAgent == null,
      watcherModel = normalizedModel,
      clearWatcherModel = normalizedModel == null,
      schedule = rule,
      stopCondition = normalizedStop,
      clearStopCondition = normalizedStop == null,
      maxRuns = parsedMaxRuns,
      clearMaxRuns = parsedMaxRuns == null,
      maxConsecutiveFailures = parsedFailures,
      expiresInHours = parsedExpires,
      clearExpiresInHours = parsedExpires == null,
      status = if (isUpdatingExisting) "active" else null,
    )

    localBusy = true
    scope.launch {
      try {
        when {
          isEditingDraft -> {
            val draftId = prefill.scheduleId
            onUpdate(request.conversationId, draftId, mutation)
            onActivateDraft(request.conversationId, draftId)
            xopcShowToast(context, R.string.chat_schedule_toast_enabled)
          }
          isUpdatingExisting -> {
            onUpdate(request.conversationId, schedule.id, mutation)
            xopcShowToast(context, R.string.chat_schedule_toast_saved)
          }
          else -> {
            onCreate(request.conversationId, mutation)
            xopcShowToast(context, R.string.chat_schedule_toast_enabled)
          }
        }
        onDismiss()
      } catch (error: CancellationException) {
        throw error
      } catch (error: Exception) {
        errorText = error.message?.takeIf(String::isNotBlank)
          ?: context.getString(R.string.chat_schedule_err_generic)
      } finally {
        localBusy = false
      }
    }
  }

  XopcBottomSheet(
    preset = XopcSheetPreset.Large,
    onDismissRequest = onDismiss,
    containerColor = scheme.background,
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .fillMaxHeight(0.88f)
        .imePadding()
        .testTag("chat-schedule-sheet"),
    ) {
      when (subView) {
        ScheduleSubView.PromptEditor -> {
          val initialText = when (editingField) {
            SchedulePromptField.WatchPrompt -> watchPrompt
            SchedulePromptField.Prompt -> prompt
            SchedulePromptField.StopCondition -> stopCondition
          }
          val fieldTitle = when (editingField) {
            SchedulePromptField.WatchPrompt -> stringResource(R.string.chat_schedule_field_watch_prompt)
            SchedulePromptField.Prompt -> stringResource(
              when {
                mode == "watch" && hasCustomWatchPrompt -> R.string.chat_schedule_field_prompt_watch
                mode == "watch" -> R.string.chat_schedule_field_task
                else -> R.string.chat_schedule_field_prompt_direct
              },
            )
            SchedulePromptField.StopCondition -> stringResource(R.string.chat_schedule_field_stop)
          }
          val fieldHint = when (editingField) {
            SchedulePromptField.WatchPrompt -> stringResource(R.string.chat_schedule_field_watch_prompt_hint)
            SchedulePromptField.Prompt -> stringResource(
              if (mode == "watch" && !hasCustomWatchPrompt) R.string.chat_schedule_field_task_hint
              else R.string.chat_schedule_field_prompt_hint,
            )
            SchedulePromptField.StopCondition -> stringResource(R.string.chat_schedule_field_stop_hint)
          }
          FocusedSchedulePromptEditor(
            title = fieldTitle,
            placeholder = fieldHint,
            initialText = initialText,
            supportsSlashSkills = editingField != SchedulePromptField.StopCondition,
            stopChips = if (editingField == SchedulePromptField.StopCondition) {
              if (isZh) stopChipsZh else stopChipsEn
            } else emptyList(),
            gatewayId = gatewayId,
            localeTag = localeTag,
            onLoadComposerPalette = onLoadComposerPalette,
            skillsRevision = skillsRevision,
            onCancel = { subView = ScheduleSubView.Main },
            onSave = { updated ->
              when (editingField) {
                SchedulePromptField.WatchPrompt -> watchPrompt = updated
                SchedulePromptField.Prompt -> prompt = updated
                SchedulePromptField.StopCondition -> stopCondition = updated
              }
              subView = ScheduleSubView.Main
            },
          )
        }

        ScheduleSubView.AgentPicker -> {
          XopcSheetHeader(
            title = stringResource(R.string.chat_schedule_watcher_agent),
            onClose = { subView = ScheduleSubView.Main },
            closeTag = "schedule-agent-picker-close",
          )
          LazyColumn(
            modifier = Modifier
              .weight(1f)
              .fillMaxWidth()
              .padding(horizontal = XopcDesignTokens.SheetPaddingX),
            verticalArrangement = Arrangement.spacedBy(8.dp),
            contentPadding = PaddingValues(top = 8.dp, bottom = 20.dp),
          ) {
            item(key = "follow-chat") {
              SchedulePickerRow(
                title = stringResource(R.string.chat_schedule_follow_chat),
                selected = watcherAgentId.isBlank(),
                onClick = {
                  watcherAgentId = ""
                  subView = ScheduleSubView.Main
                },
              )
            }
            items(nativeAgents, key = { it.id }) { agent ->
              SchedulePickerRow(
                title = agentDisplayName(agent),
                subtitle = agent.description,
                selected = watcherAgentId == agent.id,
                onClick = {
                  watcherAgentId = agent.id
                  subView = ScheduleSubView.Main
                },
              )
            }
          }
        }

        ScheduleSubView.ModelPicker -> {
          XopcSheetHeader(
            title = stringResource(R.string.chat_schedule_watcher_model),
            onClose = { subView = ScheduleSubView.Main },
            closeTag = "schedule-model-picker-close",
          )
          LazyColumn(
            modifier = Modifier
              .weight(1f)
              .fillMaxWidth()
              .padding(horizontal = XopcDesignTokens.SheetPaddingX),
            verticalArrangement = Arrangement.spacedBy(8.dp),
            contentPadding = PaddingValues(top = 8.dp, bottom = 20.dp),
          ) {
            item(key = "follow-chat-model") {
              SchedulePickerRow(
                title = stringResource(R.string.chat_schedule_follow_chat),
                selected = watcherModel.isBlank(),
                onClick = {
                  watcherModel = ""
                  subView = ScheduleSubView.Main
                },
              )
            }
            items(models, key = { it.id }) { model ->
              SchedulePickerRow(
                title = model.localizedName(modelLanguage),
                subtitle = model.id,
                selected = watcherModel == model.id,
                onClick = {
                  watcherModel = model.id
                  subView = ScheduleSubView.Main
                },
              )
            }
          }
        }

        ScheduleSubView.Main -> {
          XopcSheetHeader(
            title = stringResource(R.string.chat_schedule_title),
            onClose = onDismiss,
            closeTag = "chat-schedule-close",
          )

          val scheduleTabs = listOf(
            SegmentOption("setup", stringResource(R.string.chat_schedule_tab_setup), "schedule-tab-setup"),
            SegmentOption(
              "runs",
              stringResource(R.string.chat_schedule_tab_runs),
              "schedule-tab-runs",
              count = runs.size.takeIf { it > 0 },
            ),
          )
          val schedulePager = rememberPagerState(
            initialPage = if (activeTab == "runs") 1 else 0,
            pageCount = { scheduleTabs.size },
          )
          LaunchedEffect(schedulePager) {
            snapshotFlow { schedulePager.settledPage }.collect { index ->
              val target = scheduleTabs.getOrNull(index)?.value ?: return@collect
              if (target != activeTab) activeTab = target
            }
          }
          LaunchedEffect(activeTab) {
            val target = scheduleTabs.indexOfFirst { it.value == activeTab }
            if (target >= 0 && schedulePager.currentPage != target) {
              if (xopcPagerAnimated(motionAllowed, target - schedulePager.currentPage)) schedulePager.animateScrollToPage(target)
              else schedulePager.scrollToPage(target)
            }
          }

          Box(
            modifier = Modifier
              .fillMaxWidth()
              .padding(horizontal = XopcDesignTokens.SheetPaddingX, vertical = 4.dp),
          ) {
            SegmentedTabs(
              options = scheduleTabs,
              selected = activeTab,
              onSelect = { next ->
                activeTab = next
                val target = scheduleTabs.indexOfFirst { it.value == next }
                if (target >= 0 && schedulePager.currentPage != target) {
                  scope.launch {
                    if (xopcPagerAnimated(motionAllowed, target - schedulePager.currentPage)) schedulePager.animateScrollToPage(target)
                    else schedulePager.scrollToPage(target)
                  }
                }
              },
              swipeToSelect = true,
              pager = schedulePager,
            )
          }

          HorizontalPager(
            state = schedulePager,
            modifier = Modifier.weight(1f).fillMaxWidth().testTag("chat-schedule-pager"),
            key = { scheduleTabs[it].value },
            flingBehavior = PagerDefaults.flingBehavior(schedulePager, snapPositionalThreshold = 0.33f),
          ) { pageIndex ->
            if (scheduleTabs[pageIndex].value == "setup") {
              Column(modifier = Modifier.fillMaxHeight().fillMaxWidth()) {
                Column(
                  modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .verticalScroll(rememberScrollState())
                    .padding(horizontal = XopcDesignTokens.SheetPaddingX, vertical = 12.dp),
                  verticalArrangement = Arrangement.spacedBy(18.dp),
                ) {
                  if (!errorText.isNullOrBlank()) {
                    Surface(
                      shape = themedCorners(12),
                      color = statusColors.dangerSoft,
                      modifier = Modifier.fillMaxWidth(),
                    ) {
                      Text(
                        text = errorText!!,
                        style = MaterialTheme.typography.bodySmall,
                        color = scheme.error,
                        modifier = Modifier.padding(12.dp),
                      )
                    }
                  }

                  // Existing schedule status + quick controls
                  if (schedule != null && !isEditingDraft && schedule.status != "cancelled") {
                    ScheduleStatusGroupCard(
                      schedule = schedule,
                      isZh = isZh,
                      busy = effectiveBusy,
                      dotColor = when {
                        schedule.isActive -> statusColors.success
                        schedule.isPaused -> attentionColors.foreground
                        schedule.status == "failed" -> scheme.error
                        else -> scheme.onSurfaceVariant
                      },
                      onTriggerNow = {
                        if (effectiveBusy) return@ScheduleStatusGroupCard
                        localBusy = true
                        errorText = null
                        scope.launch {
                          try {
                            val result = onTriggerNow(request.conversationId, schedule.id)
                            when {
                              !result.triggered -> {
                                val reason = ChatScheduleRepository.formatSkipReason(result.skipReason, isZh)
                                xopcShowToast(context, context.getString(R.string.chat_schedule_toast_skipped, reason))
                              }
                              result.run?.decision == "noop" -> {
                                xopcShowToast(context, R.string.chat_schedule_toast_noop)
                              }
                              else -> {
                                xopcShowToast(context, R.string.chat_schedule_toast_triggered)
                              }
                            }
                          } catch (error: CancellationException) {
                            throw error
                          } catch (error: Exception) {
                            errorText = error.message?.takeIf(String::isNotBlank)
                              ?: context.getString(R.string.chat_schedule_err_generic)
                          } finally {
                            localBusy = false
                          }
                        }
                      },
                      onTogglePause = {
                        if (effectiveBusy) return@ScheduleStatusGroupCard
                        localBusy = true
                        errorText = null
                        val nextStatus = if (schedule.isActive) "paused" else "active"
                        scope.launch {
                          try {
                            onUpdate(
                              request.conversationId,
                              schedule.id,
                              ChatScheduleMutationInput(status = nextStatus),
                            )
                            xopcShowToast(
                              context,
                              if (nextStatus == "paused") R.string.chat_schedule_toast_paused
                              else R.string.chat_schedule_toast_resumed,
                            )
                          } catch (error: CancellationException) {
                            throw error
                          } catch (error: Exception) {
                            errorText = error.message?.takeIf(String::isNotBlank)
                              ?: context.getString(R.string.chat_schedule_err_generic)
                          } finally {
                            localBusy = false
                          }
                        }
                      },
                    )
                  }

                  // Block 1: Core task card + starter templates
                  Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                      text = stringResource(
                        if (mode == "watch") R.string.chat_schedule_field_task
                        else R.string.chat_schedule_field_prompt_direct,
                      ),
                      style = MaterialTheme.typography.labelMedium,
                      color = scheme.onSurfaceVariant,
                      modifier = Modifier.padding(horizontal = 4.dp),
                    )
                    Surface(
                      shape = themedCorners(16),
                      color = scheme.surface,
                      modifier = Modifier.fillMaxWidth(),
                    ) {
                      Column(modifier = Modifier.fillMaxWidth()) {
                        if (hasCustomWatchPrompt) {
                          ScheduleGroupedPromptRow(
                            caption = stringResource(R.string.chat_schedule_field_watch_prompt),
                            value = watchPrompt,
                            placeholder = stringResource(R.string.chat_schedule_field_watch_prompt_hint),
                            tag = "schedule-card-watch-prompt",
                            onClick = {
                              editingField = SchedulePromptField.WatchPrompt
                              subView = ScheduleSubView.PromptEditor
                            },
                          )
                          ScheduleInsetDivider()
                          ScheduleGroupedPromptRow(
                            caption = stringResource(R.string.chat_schedule_field_prompt_watch),
                            value = prompt,
                            placeholder = stringResource(R.string.chat_schedule_field_prompt_hint),
                            tag = "schedule-card-prompt",
                            onClick = {
                              editingField = SchedulePromptField.Prompt
                              subView = ScheduleSubView.PromptEditor
                            },
                          )
                        } else {
                          ScheduleGroupedPromptRow(
                            caption = null,
                            value = prompt,
                            placeholder = stringResource(
                              if (mode == "watch") R.string.chat_schedule_field_task_hint
                              else R.string.chat_schedule_field_prompt_hint,
                            ),
                            tag = "schedule-card-prompt",
                            onClick = {
                              editingField = SchedulePromptField.Prompt
                              subView = ScheduleSubView.PromptEditor
                            },
                          )
                        }
                      }
                    }

                    if (showStarters) {
                      Row(
                        modifier = Modifier
                          .fillMaxWidth()
                          .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                      ) {
                        starterTemplates.forEach { tpl ->
                          Surface(
                            shape = CircleShape,
                            color = scheme.surface,
                            modifier = Modifier
                              .clip(CircleShape)
                              .clickable {
                                mode = tpl.mode
                                cadenceKind = "interval"
                                customCadenceExpanded = false
                                if (tpl.intervalMinutes >= 60 && tpl.intervalMinutes % 60 == 0) {
                                  intervalUnit = "hours"
                                  intervalValue = (tpl.intervalMinutes / 60).toString()
                                } else {
                                  intervalUnit = "minutes"
                                  intervalValue = tpl.intervalMinutes.toString()
                                }
                                prompt = context.getString(tpl.promptRes)
                                watchPrompt = ""
                                stopCondition = tpl.stopRes?.let(context::getString).orEmpty()
                                errorText = null
                              },
                          ) {
                            Text(
                              text = stringResource(tpl.labelRes),
                              style = MaterialTheme.typography.labelMedium,
                              color = scheme.onSurface,
                              modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
                            )
                          }
                        }
                      }
                    }
                  }

                  // Block 2: Rules grouped card (Frequency + Notify toggle + Auto-stop)
                  Surface(
                    shape = themedCorners(16),
                    color = scheme.surface,
                    modifier = Modifier.fillMaxWidth(),
                  ) {
                    Column(modifier = Modifier.fillMaxWidth()) {
                      // Row 1: Cadence
                      Column(
                        modifier = Modifier
                          .fillMaxWidth()
                          .padding(16.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp),
                      ) {
                        Row(
                          modifier = Modifier.fillMaxWidth(),
                          verticalAlignment = Alignment.CenterVertically,
                          horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                          Text(
                            text = stringResource(R.string.chat_schedule_cadence),
                            style = MaterialTheme.typography.bodyMedium,
                            color = scheme.onSurface,
                          )
                          Text(
                            text = cadenceSummary,
                            style = MaterialTheme.typography.bodyMedium,
                            color = scheme.primary,
                          )
                        }

                        Row(
                          modifier = Modifier.fillMaxWidth(),
                          horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                          quickIntervalPresets.forEach { presetMin ->
                            val selected = !isCustomCadence && activeIntervalMinutes == presetMin
                            val label = if (presetMin == 60) {
                              if (isZh) "1小时" else "1h"
                            } else {
                              if (isZh) "${presetMin}分" else "${presetMin}m"
                            }
                            SchedulePresetCell(
                              label = label,
                              selected = selected,
                              modifier = Modifier.weight(1f),
                              onClick = {
                                cadenceKind = "interval"
                                customCadenceExpanded = false
                                if (presetMin >= 60 && presetMin % 60 == 0) {
                                  intervalUnit = "hours"
                                  intervalValue = (presetMin / 60).toString()
                                } else {
                                  intervalUnit = "minutes"
                                  intervalValue = presetMin.toString()
                                }
                              },
                            )
                          }
                          SchedulePresetCell(
                            label = stringResource(R.string.chat_schedule_cadence_custom),
                            selected = isCustomCadence,
                            modifier = Modifier.weight(1f),
                            onClick = { customCadenceExpanded = !customCadenceExpanded },
                          )
                        }

                        AnimatedVisibility(
                          visible = isCustomCadence,
                          enter = xopcExpandPanelEnter(motionAllowed, Alignment.Top),
                          exit = xopcExpandPanelExit(motionAllowed, Alignment.Top),
                        ) {
                          Surface(
                            shape = themedCorners(12),
                            color = scheme.background,
                            modifier = Modifier.fillMaxWidth(),
                          ) {
                            Column(
                              modifier = Modifier
                                .fillMaxWidth()
                                .padding(12.dp),
                              verticalArrangement = Arrangement.spacedBy(10.dp),
                            ) {
                              Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                ScheduleChipPill(
                                  label = stringResource(R.string.chat_schedule_cadence_interval),
                                  selected = cadenceKind == "interval",
                                  unselectedColor = scheme.surface,
                                  onClick = { cadenceKind = "interval" },
                                )
                                ScheduleChipPill(
                                  label = stringResource(R.string.chat_schedule_cadence_cron),
                                  selected = cadenceKind == "cron",
                                  unselectedColor = scheme.surface,
                                  onClick = { cadenceKind = "cron" },
                                )
                              }
                              if (cadenceKind == "interval") {
                                Row(
                                  modifier = Modifier.fillMaxWidth(),
                                  horizontalArrangement = Arrangement.spacedBy(8.dp),
                                  verticalAlignment = Alignment.CenterVertically,
                                ) {
                                  ScheduleCompactInput(
                                    value = intervalValue,
                                    onValueChange = { next ->
                                      intervalValue = next.filter { it.isDigit() || it == '.' }.take(6)
                                    },
                                    placeholder = "15",
                                    keyboardType = KeyboardType.Number,
                                    surfaceColor = scheme.surface,
                                    modifier = Modifier.width(88.dp),
                                  )
                                  ScheduleChipPill(
                                    label = stringResource(R.string.chat_schedule_unit_minutes),
                                    selected = intervalUnit == "minutes",
                                    unselectedColor = scheme.surface,
                                    onClick = { intervalUnit = "minutes" },
                                  )
                                  ScheduleChipPill(
                                    label = stringResource(R.string.chat_schedule_unit_hours),
                                    selected = intervalUnit == "hours",
                                    unselectedColor = scheme.surface,
                                    onClick = { intervalUnit = "hours" },
                                  )
                                }
                              } else {
                                ScheduleCompactInput(
                                  value = cronExpr,
                                  onValueChange = { cronExpr = it.take(120) },
                                  placeholder = "*/15 * * * *",
                                  surfaceColor = scheme.surface,
                                  monospace = true,
                                  modifier = Modifier.fillMaxWidth(),
                                )
                                Text(
                                  text = stringResource(R.string.chat_schedule_cron_hint),
                                  style = MaterialTheme.typography.labelSmall,
                                  color = scheme.onSurfaceVariant,
                                )
                              }
                            }
                          }
                        }
                      }

                      ScheduleInsetDivider()

                      // Row 2: Notify only on changes switch
                      Row(
                        modifier = Modifier
                          .fillMaxWidth()
                          .clickable { mode = if (mode == "watch") "direct" else "watch" }
                          .padding(horizontal = 16.dp, vertical = 12.dp)
                          .testTag("schedule-mode-toggle"),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                      ) {
                        Column(
                          modifier = Modifier.weight(1f),
                          verticalArrangement = Arrangement.spacedBy(2.dp),
                        ) {
                          Text(
                            text = stringResource(R.string.chat_schedule_notify_on_change),
                            style = MaterialTheme.typography.bodyMedium,
                            color = scheme.onSurface,
                          )
                          Text(
                            text = stringResource(
                              if (mode == "watch") R.string.chat_schedule_mode_watch_desc
                              else R.string.chat_schedule_mode_direct_desc,
                            ),
                            style = MaterialTheme.typography.bodySmall,
                            color = scheme.onSurfaceVariant,
                          )
                        }
                        Switch(
                          checked = mode == "watch",
                          onCheckedChange = { checked -> mode = if (checked) "watch" else "direct" },
                        )
                      }

                      ScheduleInsetDivider()

                      // Row 3: Auto-stop
                      ScheduleGroupedNavRow(
                        title = stringResource(R.string.chat_schedule_field_stop),
                        value = stopCondition.trim().ifEmpty { stringResource(R.string.chat_schedule_optional) },
                        isPlaceholder = stopCondition.isBlank(),
                        tag = "schedule-card-stop",
                        onClick = {
                          editingField = SchedulePromptField.StopCondition
                          subView = ScheduleSubView.PromptEditor
                        },
                      )
                    }
                  }

                  // Block 3: Collapsible Advanced section
                  Surface(
                    shape = themedCorners(16),
                    color = scheme.surface,
                    modifier = Modifier.fillMaxWidth(),
                  ) {
                    Column(modifier = Modifier.fillMaxWidth()) {
                      Row(
                        modifier = Modifier
                          .fillMaxWidth()
                          .heightIn(min = 50.dp)
                          .clickable { advancedExpanded = !advancedExpanded }
                          .padding(horizontal = 16.dp, vertical = 12.dp)
                          .testTag("schedule-advanced-toggle"),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                      ) {
                        Text(
                          text = stringResource(R.string.chat_schedule_advanced),
                          style = MaterialTheme.typography.bodyMedium,
                          fontWeight = FontWeight.Medium,
                          color = scheme.onSurface,
                          modifier = Modifier.weight(1f),
                        )
                        Text(
                          text = stringResource(
                            if (isAdvancedCustomized) R.string.chat_schedule_advanced_summary_custom
                            else R.string.chat_schedule_advanced_summary_default,
                          ),
                          style = MaterialTheme.typography.labelMedium,
                          color = if (isAdvancedCustomized) scheme.primary else scheme.onSurfaceVariant,
                          maxLines = 1,
                          overflow = TextOverflow.Ellipsis,
                        )
                        Icon(
                          painter = painterResource(
                            if (advancedExpanded) R.drawable.action_chevron_down
                            else R.drawable.action_chevron_right,
                          ),
                          contentDescription = null,
                          tint = scheme.onSurfaceVariant,
                          modifier = Modifier.size(16.dp),
                        )
                      }

                      AnimatedVisibility(
                        visible = advancedExpanded,
                        enter = xopcExpandPanelEnter(motionAllowed, Alignment.Top),
                        exit = xopcExpandPanelExit(motionAllowed, Alignment.Top),
                      ) {
                        Column(modifier = Modifier.fillMaxWidth()) {
                          if (mode == "watch") {
                            val selectedAgentLabel = nativeAgents.firstOrNull { it.id == watcherAgentId }
                              ?.let { agentDisplayName(it) }
                              ?: watcherAgentId.takeIf(String::isNotBlank)
                              ?: stringResource(R.string.chat_schedule_follow_chat)
                            val selectedModelLabel = models.firstOrNull { it.id == watcherModel }
                              ?.localizedName(modelLanguage)
                              ?: watcherModel.takeIf(String::isNotBlank)
                              ?: stringResource(R.string.chat_schedule_follow_chat)

                            ScheduleInsetDivider()
                            ScheduleGroupedNavRow(
                              title = stringResource(R.string.chat_schedule_separate_watch_prompt),
                              value = if (hasCustomWatchPrompt) watchPrompt.trim()
                              else stringResource(R.string.chat_schedule_same_as_task),
                              isPlaceholder = !hasCustomWatchPrompt,
                              tag = "schedule-card-watch-prompt",
                              onClick = {
                                editingField = SchedulePromptField.WatchPrompt
                                subView = ScheduleSubView.PromptEditor
                              },
                            )
                            ScheduleInsetDivider()
                            ScheduleGroupedNavRow(
                              title = stringResource(R.string.chat_schedule_watcher_agent),
                              value = selectedAgentLabel,
                              isPlaceholder = watcherAgentId.isBlank(),
                              tag = "schedule-picker-agent",
                              onClick = { subView = ScheduleSubView.AgentPicker },
                            )
                            ScheduleInsetDivider()
                            ScheduleGroupedNavRow(
                              title = stringResource(R.string.chat_schedule_watcher_model),
                              value = selectedModelLabel,
                              isPlaceholder = watcherModel.isBlank(),
                              tag = "schedule-picker-model",
                              onClick = { subView = ScheduleSubView.ModelPicker },
                            )
                          }

                          ScheduleInsetDivider()
                          ScheduleInlineNumberRow(
                            label = stringResource(R.string.chat_schedule_max_runs),
                            value = maxRunsText,
                            placeholder = "50",
                            onValueChange = { maxRunsText = it.filter(Char::isDigit).take(6) },
                          )
                          ScheduleInsetDivider()
                          ScheduleInlineNumberRow(
                            label = stringResource(R.string.chat_schedule_expires_hours),
                            value = expiresHoursText,
                            placeholder = "24",
                            onValueChange = { expiresHoursText = it.filter { c -> c.isDigit() || c == '.' }.take(6) },
                          )
                          ScheduleInsetDivider()
                          ScheduleInlineNumberRow(
                            label = stringResource(R.string.chat_schedule_max_failures),
                            value = maxFailuresText,
                            placeholder = DEFAULT_CHAT_SCHEDULE_MAX_FAILURES.toString(),
                            onValueChange = { maxFailuresText = it.filter(Char::isDigit).take(2) },
                          )
                        }
                      }
                    }
                  }

                  // Block 4: Destructive delete row at bottom (existing schedules only)
                  if (schedule != null && !isEditingDraft && schedule.status != "cancelled") {
                    Surface(
                      shape = themedCorners(16),
                      color = scheme.surface,
                      modifier = Modifier
                        .fillMaxWidth()
                        .clip(themedCorners(16))
                        .clickable(enabled = !effectiveBusy) { confirmDelete = true }
                        .testTag("schedule-delete-button"),
                    ) {
                      Box(
                        modifier = Modifier
                          .fillMaxWidth()
                          .heightIn(min = XopcDesignTokens.ButtonHeightLg),
                        contentAlignment = Alignment.Center,
                      ) {
                        Text(
                          text = stringResource(R.string.chat_schedule_delete_button),
                          style = MaterialTheme.typography.bodyMedium,
                          fontWeight = FontWeight.Medium,
                          color = scheme.error,
                        )
                      }
                    }
                  }

                  Spacer(Modifier.height(4.dp))
                }

                // Sticky bottom save bar
                HorizontalDivider(thickness = 0.5.dp, color = scheme.outlineVariant.copy(alpha = 0.45f))
                Box(
                  modifier = Modifier
                    .fillMaxWidth()
                    .background(scheme.background)
                    .padding(horizontal = XopcDesignTokens.SheetPaddingX, vertical = 12.dp),
                ) {
                  Button(
                    onClick = ::handleSave,
                    enabled = !effectiveBusy,
                    shape = CircleShape,
                    modifier = Modifier
                      .fillMaxWidth()
                      .heightIn(min = XopcDesignTokens.ButtonHeightLg)
                      .testTag("schedule-save-button"),
                  ) {
                    Text(
                      text = stringResource(
                        when {
                          effectiveBusy && isUpdatingExisting -> R.string.chat_schedule_saving
                          effectiveBusy -> R.string.chat_schedule_enabling
                          isUpdatingExisting -> R.string.chat_schedule_save
                          mode == "watch" -> R.string.chat_schedule_enable_watch
                          else -> R.string.chat_schedule_enable_direct
                        },
                      ),
                      style = MaterialTheme.typography.labelLarge,
                      fontWeight = FontWeight.SemiBold,
                    )
                  }
                }
              }
            } else {
              ScheduleRunsTab(
                schedule = schedule,
                runs = runs,
                isZh = isZh,
                modifier = Modifier.fillMaxHeight().fillMaxWidth(),
              )
            }
          }
        }
      }
    }
  }

  if (confirmDelete && schedule != null) {
    XopcConfirmDialog(
      onDismiss = { confirmDelete = false },
      onConfirm = {
        confirmDelete = false
        localBusy = true
        scope.launch {
          try {
            onDelete(request.conversationId, schedule.id)
            xopcShowToast(context, R.string.chat_schedule_toast_deleted)
            onDismiss()
          } catch (error: CancellationException) {
            throw error
          } catch (error: Exception) {
            errorText = error.message?.takeIf(String::isNotBlank)
              ?: context.getString(R.string.chat_schedule_err_generic)
          } finally {
            localBusy = false
          }
        }
      },
      confirmLabel = stringResource(R.string.chat_schedule_delete),
      title = stringResource(R.string.chat_schedule_delete_title),
      message = stringResource(R.string.chat_schedule_delete_message),
      destructive = true,
      confirmTag = "schedule-confirm-delete",
    )
  }
}

@Composable
private fun ScheduleInsetDivider() {
  HorizontalDivider(
    thickness = 0.5.dp,
    color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.55f),
    modifier = Modifier.padding(start = 16.dp),
  )
}

@Composable
private fun ScheduleStatusGroupCard(
  schedule: ChatSchedule,
  isZh: Boolean,
  busy: Boolean,
  dotColor: androidx.compose.ui.graphics.Color,
  onTriggerNow: () -> Unit,
  onTogglePause: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val statusLabel = stringResource(
    when {
      schedule.isActive && schedule.isWatch -> R.string.chat_schedule_dock_watching
      schedule.isActive -> R.string.chat_schedule_dock_scheduled
      schedule.isPaused && schedule.isWatch -> R.string.chat_schedule_dock_paused_watch
      schedule.isPaused -> R.string.chat_schedule_dock_paused_direct
      schedule.status == "expired" -> R.string.chat_schedule_dock_expired
      schedule.status == "completed" -> R.string.chat_schedule_dock_stopped
      else -> R.string.chat_schedule_status_ended
    },
  )
  val trailingInfo = if (schedule.isActive && schedule.nextRunAtMs != null) {
    stringResource(
      R.string.chat_schedule_dock_next,
      ChatScheduleRepository.formatScheduleTimeShort(schedule.nextRunAtMs),
    )
  } else {
    ChatScheduleRepository.formatScheduleCadence(schedule.schedule, isZh)
  }

  Surface(
    shape = themedCorners(16),
    color = scheme.surface,
    modifier = Modifier.fillMaxWidth(),
  ) {
    Column(modifier = Modifier.fillMaxWidth()) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 16.dp, vertical = 13.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Box(
          modifier = Modifier
            .size(8.dp)
            .clip(CircleShape)
            .background(dotColor),
        )
        Text(
          text = statusLabel,
          style = MaterialTheme.typography.bodyMedium,
          fontWeight = FontWeight.Medium,
          color = scheme.onSurface,
          modifier = Modifier.weight(1f),
        )
        Text(
          text = trailingInfo,
          style = MaterialTheme.typography.labelMedium,
          color = scheme.onSurfaceVariant,
        )
      }

      ScheduleInsetDivider()

      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        if (schedule.isActive) {
          Box(
            modifier = Modifier
              .weight(1f)
              .heightIn(min = XopcDesignTokens.ButtonHeightMd)
              .clickable(enabled = !busy, onClick = onTriggerNow),
            contentAlignment = Alignment.Center,
          ) {
            Text(
              text = stringResource(
                if (schedule.isWatch) R.string.chat_schedule_check_now
                else R.string.chat_schedule_run_now,
              ),
              style = MaterialTheme.typography.bodyMedium,
              fontWeight = FontWeight.Medium,
              color = scheme.primary,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
          Box(
            modifier = Modifier
              .width(0.5.dp)
              .height(22.dp)
              .background(scheme.outlineVariant.copy(alpha = 0.55f)),
          )
        }

        Box(
          modifier = Modifier
            .weight(1f)
            .heightIn(min = XopcDesignTokens.ButtonHeightMd)
            .clickable(enabled = !busy, onClick = onTogglePause),
          contentAlignment = Alignment.Center,
        ) {
          Text(
            text = stringResource(
              when {
                schedule.isActive -> R.string.chat_schedule_pause
                schedule.isTerminal -> R.string.chat_schedule_reenable
                else -> R.string.chat_schedule_resume
              },
            ),
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.Medium,
            color = scheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
    }
  }
}

@Composable
private fun ScheduleGroupedPromptRow(
  caption: String?,
  value: String,
  placeholder: String,
  tag: String,
  onClick: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .heightIn(min = if (caption == null) 76.dp else 56.dp)
      .clickable(onClick = onClick)
      .padding(horizontal = 16.dp, vertical = if (caption == null) 16.dp else 13.dp)
      .testTag(tag),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(12.dp),
  ) {
    Column(
      modifier = Modifier.weight(1f),
      verticalArrangement = Arrangement.spacedBy(5.dp),
    ) {
      if (caption != null) {
        Text(
          text = caption,
          style = MaterialTheme.typography.labelSmall,
          fontWeight = FontWeight.Medium,
          color = scheme.onSurfaceVariant,
        )
      }
      if (value.isBlank()) {
        Text(
          text = placeholder,
          style = MaterialTheme.typography.bodyMedium,
          color = scheme.onSurfaceVariant.copy(alpha = 0.72f),
          maxLines = 3,
          overflow = TextOverflow.Ellipsis,
        )
      } else {
        SchedulePromptText(text = value, maxLines = 4)
      }
    }
    Icon(
      painter = painterResource(R.drawable.action_chevron_right),
      contentDescription = null,
      tint = scheme.onSurfaceVariant,
      modifier = Modifier.size(16.dp),
    )
  }
}

@Composable
private fun ScheduleGroupedNavRow(
  title: String,
  value: String,
  isPlaceholder: Boolean,
  tag: String,
  onClick: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .heightIn(min = 50.dp)
      .clickable(onClick = onClick)
      .padding(horizontal = 16.dp, vertical = 12.dp)
      .testTag(tag),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Text(
      text = title,
      style = MaterialTheme.typography.bodyMedium,
      color = scheme.onSurface,
      modifier = Modifier.weight(1f),
    )
    Text(
      text = value,
      style = MaterialTheme.typography.bodySmall,
      color = if (isPlaceholder) scheme.onSurfaceVariant.copy(alpha = 0.72f) else scheme.onSurfaceVariant,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier.weight(1f, fill = false),
    )
    Icon(
      painter = painterResource(R.drawable.action_chevron_right),
      contentDescription = null,
      tint = scheme.onSurfaceVariant,
      modifier = Modifier.size(16.dp),
    )
  }
}

@Composable
private fun SchedulePresetCell(
  label: String,
  selected: Boolean,
  modifier: Modifier = Modifier,
  onClick: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  Box(
    modifier = modifier
      .heightIn(min = 34.dp)
      .clip(themedCorners(10))
      .background(if (selected) scheme.primaryContainer else scheme.background)
      .clickable(onClick = onClick)
      .padding(horizontal = 4.dp, vertical = 7.dp),
    contentAlignment = Alignment.Center,
  ) {
    Text(
      text = label,
      style = MaterialTheme.typography.labelSmall,
      fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
      color = if (selected) scheme.primary else scheme.onSurfaceVariant,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
    )
  }
}

@Composable
private fun ScheduleInlineNumberRow(
  label: String,
  value: String,
  placeholder: String,
  onValueChange: (String) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  Row(
    modifier = Modifier
      .fillMaxWidth()
      .heightIn(min = 48.dp)
      .padding(horizontal = 16.dp, vertical = 8.dp),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(10.dp),
  ) {
    Text(
      text = label,
      style = MaterialTheme.typography.bodyMedium,
      color = scheme.onSurface,
      modifier = Modifier.weight(1f),
    )
    Surface(
      shape = themedCorners(8),
      color = scheme.background,
      modifier = Modifier.width(84.dp).heightIn(min = 34.dp),
    ) {
      Box(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 7.dp),
        contentAlignment = Alignment.CenterEnd,
      ) {
        if (value.isEmpty()) {
          Text(
            text = placeholder,
            style = MaterialTheme.typography.bodyMedium,
            color = scheme.onSurfaceVariant.copy(alpha = 0.65f),
            textAlign = TextAlign.End,
            modifier = Modifier.fillMaxWidth(),
          )
        }
        BasicTextField(
          value = value,
          onValueChange = onValueChange,
          singleLine = true,
          keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
          textStyle = MaterialTheme.typography.bodyMedium.copy(
            color = scheme.onSurface,
            textAlign = TextAlign.End,
          ),
          cursorBrush = SolidColor(scheme.primary),
          modifier = Modifier.fillMaxWidth(),
        )
      }
    }
  }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FocusedSchedulePromptEditor(
  title: String,
  placeholder: String,
  initialText: String,
  supportsSlashSkills: Boolean,
  stopChips: List<Pair<String, String>>,
  gatewayId: String?,
  localeTag: String,
  onLoadComposerPalette: suspend (String) -> List<ComposerPaletteItem>,
  onCancel: () -> Unit,
  onSave: (String) -> Unit,
  skillsRevision: Int = 0,
) {
  val scheme = MaterialTheme.colorScheme
  val focusRequester = remember { FocusRequester() }
  var fieldValue by remember(initialText) {
    mutableStateOf(TextFieldValue(initialText, TextRange(initialText.length)))
  }
  var catalog by remember(gatewayId, localeTag) { mutableStateOf<List<ComposerPaletteItem>?>(null) }
  var cacheUntil by remember(gatewayId, localeTag) { mutableLongStateOf(0L) }
  var loadedRevision by remember(gatewayId, localeTag) { mutableIntStateOf(-1) }
  var dismissed by remember(gatewayId) { mutableStateOf<Pair<String, Int>?>(null) }

  val slashToken = if (supportsSlashSkills) {
    composerSlashToken(fieldValue)?.takeUnless { dismissed == (fieldValue.text to fieldValue.selection.end) }
  } else null

  LaunchedEffect(Unit) {
    runCatching { focusRequester.requestFocus() }
  }

  LaunchedEffect(gatewayId, localeTag, skillsRevision, slashToken != null) {
    if (!supportsSlashSkills || gatewayId == null || slashToken == null) return@LaunchedEffect
    if (catalog != null && loadedRevision == skillsRevision && System.currentTimeMillis() < cacheUntil) return@LaunchedEffect
    try {
      catalog = onLoadComposerPalette(localeTag).filter { it.skill }
      loadedRevision = skillsRevision
      cacheUntil = System.currentTimeMillis() + 60_000L
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      // Allow user to keep typing even if skill catalog fails transiently.
    }
  }

  val skillSuggestions = remember(catalog, slashToken?.query) {
    val token = slashToken ?: return@remember emptyList()
    catalog.orEmpty()
      .mapNotNull { item ->
        val rank = item.rank(token.query)
        if (rank >= 0) item to rank else null
      }
      .sortedBy { it.second }
      .take(10)
      .map { it.first }
  }

  Column(
    modifier = Modifier
      .fillMaxWidth()
      .fillMaxHeight()
      .testTag("schedule-focused-editor"),
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = XopcDesignTokens.SheetPaddingX, vertical = 10.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      IconButton(
        onClick = onCancel,
        modifier = Modifier.size(40.dp),
        colors = IconButtonDefaults.iconButtonColors(containerColor = scheme.surface),
      ) {
        Icon(
          painter = painterResource(R.drawable.action_back),
          contentDescription = stringResource(R.string.assistant_close),
          tint = scheme.onSurface,
          modifier = Modifier.size(18.dp),
        )
      }
      Text(
        text = title,
        style = MaterialTheme.typography.titleMedium,
        fontWeight = FontWeight.SemiBold,
        color = scheme.onSurface,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.weight(1f),
      )
      Button(
        onClick = { onSave(fieldValue.text) },
        shape = CircleShape,
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp),
        modifier = Modifier.heightIn(min = 38.dp).testTag("schedule-editor-done"),
      ) {
        Text(stringResource(R.string.chat_schedule_done))
      }
    }

    if (stopChips.isNotEmpty()) {
      FlowRow(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = XopcDesignTokens.SheetPaddingX, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        stopChips.forEach { (label, value) ->
          ScheduleChipPill(
            label = label,
            selected = fieldValue.text.trim() == value,
            unselectedColor = scheme.surface,
            onClick = { fieldValue = TextFieldValue(value, TextRange(value.length)) },
          )
        }
      }
    }

    if (supportsSlashSkills) {
      Text(
        text = stringResource(R.string.chat_schedule_slash_hint),
        style = MaterialTheme.typography.labelSmall,
        color = scheme.onSurfaceVariant,
        modifier = Modifier.padding(horizontal = XopcDesignTokens.SheetPaddingX, vertical = 2.dp),
      )
    }

    if (slashToken != null && skillSuggestions.isNotEmpty()) {
      Surface(
        shape = themedCorners(14),
        color = scheme.surface,
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = XopcDesignTokens.SheetPaddingX, vertical = 6.dp),
      ) {
        Column(
          modifier = Modifier
            .fillMaxWidth()
            .heightIn(max = 176.dp)
            .verticalScroll(rememberScrollState()),
        ) {
          skillSuggestions.forEach { item ->
            Column(
              modifier = Modifier
                .fillMaxWidth()
                .clickable {
                  val nextText = fieldValue.text.replaceRange(slashToken.start, slashToken.caret, item.insertion)
                  val nextCaret = slashToken.start + item.insertion.length
                  dismissed = if (item.insertion.endsWith(" ")) null else (nextText to nextCaret)
                  fieldValue = TextFieldValue(nextText, TextRange(nextCaret))
                }
                .padding(horizontal = 14.dp, vertical = 10.dp),
              verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
              Text(
                text = item.title,
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.SemiBold,
                color = scheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
              )
              if (item.description.isNotBlank()) {
                Text(
                  text = item.description,
                  style = MaterialTheme.typography.bodySmall,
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

    Surface(
      shape = themedCorners(16),
      color = scheme.surface,
      modifier = Modifier
        .weight(1f)
        .fillMaxWidth()
        .padding(horizontal = XopcDesignTokens.SheetPaddingX, vertical = 8.dp),
    ) {
      Box(
        modifier = Modifier
          .fillMaxWidth()
          .padding(16.dp),
      ) {
        if (fieldValue.text.isEmpty()) {
          Text(
            text = placeholder,
            style = MaterialTheme.typography.bodyLarge,
            color = scheme.onSurfaceVariant.copy(alpha = 0.72f),
          )
        }
        BasicTextField(
          value = fieldValue,
          onValueChange = { fieldValue = it },
          textStyle = MaterialTheme.typography.bodyLarge.copy(color = scheme.onSurface),
          cursorBrush = SolidColor(scheme.primary),
          modifier = Modifier
            .fillMaxWidth()
            .fillMaxHeight()
            .focusRequester(focusRequester)
            .testTag("schedule-editor-input"),
        )
      }
    }
  }
}

@Composable
private fun ScheduleRunsTab(
  schedule: ChatSchedule?,
  runs: List<ChatScheduleRun>,
  isZh: Boolean,
  modifier: Modifier = Modifier,
) {
  val scheme = MaterialTheme.colorScheme

  LazyColumn(
    modifier = modifier.padding(horizontal = XopcDesignTokens.SheetPaddingX),
    verticalArrangement = Arrangement.spacedBy(10.dp),
    contentPadding = PaddingValues(top = 12.dp, bottom = 24.dp),
  ) {
    if (schedule != null) {
      item(key = "schedule-summary") {
        val cadence = remember(schedule.schedule, isZh) {
          ChatScheduleRepository.formatScheduleCadence(schedule.schedule, isZh)
        }
        val stateSummary = remember(schedule.watcherState) {
          schedule.watcherState?.takeIf(String::isNotBlank)?.let(ChatScheduleRepository::formatWatcherStateSummary)
        }
        Surface(
          shape = themedCorners(16),
          color = scheme.surface,
          modifier = Modifier.fillMaxWidth(),
        ) {
          Column(
            modifier = Modifier.fillMaxWidth().padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            Row(
              modifier = Modifier.fillMaxWidth(),
              horizontalArrangement = Arrangement.SpaceBetween,
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Text(
                text = stringResource(
                  if (schedule.isWatch) R.string.chat_schedule_mode_watch
                  else R.string.chat_schedule_mode_direct,
                ),
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                color = scheme.onSurface,
              )
              Text(
                text = cadence,
                style = MaterialTheme.typography.labelMedium,
                color = scheme.onSurfaceVariant,
              )
            }
            Text(
              text = listOf(
                stringResource(R.string.chat_schedule_summary_checks, schedule.runCount),
                stringResource(R.string.chat_schedule_summary_skips, schedule.skipCount),
              ).joinToString(" · "),
              style = MaterialTheme.typography.bodySmall,
              color = scheme.onSurfaceVariant,
            )
            if (!stateSummary.isNullOrBlank()) {
              Column(
                modifier = Modifier
                  .fillMaxWidth()
                  .clip(themedCorners(10))
                  .background(scheme.background)
                  .padding(horizontal = 10.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp),
              ) {
                Text(
                  text = stringResource(R.string.chat_schedule_watcher_state),
                  style = MaterialTheme.typography.labelSmall,
                  fontWeight = FontWeight.Medium,
                  color = scheme.onSurface,
                )
                Text(
                  text = stateSummary,
                  style = MaterialTheme.typography.bodySmall,
                  color = scheme.onSurfaceVariant,
                )
              }
            }
          }
        }
      }
    }

    if (runs.isEmpty()) {
      item(key = "empty-runs") {
        Box(
          modifier = Modifier.fillMaxWidth().padding(vertical = 36.dp),
          contentAlignment = Alignment.Center,
        ) {
          Text(
            text = stringResource(R.string.chat_schedule_runs_empty),
            style = MaterialTheme.typography.bodyMedium,
            color = scheme.onSurfaceVariant,
          )
        }
      }
    } else {
      items(runs, key = { it.id }) { run ->
        ScheduleRunCard(run = run, isZh = isZh)
      }
    }
  }
}

@Composable
private fun ScheduleRunCard(run: ChatScheduleRun, isZh: Boolean) {
  val scheme = MaterialTheme.colorScheme
  val statusColors = LocalStatusColors.current
  val attentionColors = LocalAttentionColors.current

  val (badgeBg, badgeFg, badgeLabel) = when {
    run.stoppedSchedule || run.decision == "stop" -> Triple(
      scheme.primaryContainer,
      scheme.primary,
      stringResource(R.string.chat_schedule_run_stopped),
    )
    run.status == "running" -> Triple(
      scheme.primaryContainer,
      scheme.primary,
      stringResource(R.string.chat_schedule_run_running),
    )
    run.status == "succeeded" && run.decision == "dispatch" -> Triple(
      statusColors.successSoft,
      statusColors.success,
      stringResource(R.string.chat_schedule_run_dispatched),
    )
    run.status == "succeeded" -> Triple(
      statusColors.successSoft,
      statusColors.success,
      stringResource(R.string.chat_schedule_run_succeeded),
    )
    run.status == "noop" -> Triple(
      scheme.background,
      scheme.onSurfaceVariant,
      stringResource(R.string.chat_schedule_run_noop),
    )
    run.status == "skipped" -> Triple(
      attentionColors.fill,
      attentionColors.foreground,
      stringResource(R.string.chat_schedule_run_skipped),
    )
    run.status == "failed" -> Triple(
      statusColors.dangerSoft,
      scheme.error,
      stringResource(R.string.chat_schedule_run_failed),
    )
    else -> Triple(
      scheme.background,
      scheme.onSurfaceVariant,
      stringResource(R.string.chat_schedule_run_cancelled),
    )
  }

  val detailText = when {
    !run.error.isNullOrBlank() -> run.error
    run.status == "skipped" -> ChatScheduleRepository.formatSkipReason(run.skipReason, isZh)
    !run.stopReason.isNullOrBlank() -> listOfNotNull(run.stopReason, run.stopEvidence).joinToString(" · ")
    !run.watcherSummary.isNullOrBlank() -> run.watcherSummary
    !run.summary.isNullOrBlank() -> run.summary
    else -> null
  }

  Surface(
    shape = themedCorners(16),
    color = scheme.surface,
    modifier = Modifier.fillMaxWidth(),
  ) {
    Column(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
      verticalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Text(
          text = stringResource(R.string.chat_schedule_run_round, run.roundNumber),
          style = MaterialTheme.typography.labelLarge,
          fontWeight = FontWeight.Medium,
          color = scheme.onSurface,
        )
        Box(
          modifier = Modifier
            .clip(CircleShape)
            .background(badgeBg)
            .padding(horizontal = 8.dp, vertical = 2.dp),
        ) {
          Text(
            text = badgeLabel,
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.Medium,
            color = badgeFg,
          )
        }
        Spacer(Modifier.weight(1f))
        Text(
          text = ChatScheduleRepository.formatScheduleTimeShort(run.triggeredAtMs),
          style = MaterialTheme.typography.labelSmall,
          color = scheme.onSurfaceVariant,
        )
      }
      if (!detailText.isNullOrBlank()) {
        Text(
          text = detailText,
          style = MaterialTheme.typography.bodySmall,
          color = if (run.status == "failed") scheme.error else scheme.onSurfaceVariant,
        )
      }
    }
  }
}

@Composable
private fun SchedulePickerRow(
  title: String,
  subtitle: String = "",
  selected: Boolean,
  onClick: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  Surface(
    shape = themedCorners(14),
    color = if (selected) scheme.primaryContainer else scheme.surface,
    modifier = Modifier
      .fillMaxWidth()
      .clip(themedCorners(14))
      .clickable(onClick = onClick),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 13.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(
          text = title,
          style = MaterialTheme.typography.bodyMedium,
          fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
          color = if (selected) scheme.primary else scheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        if (subtitle.isNotBlank()) {
          Text(
            text = subtitle,
            style = MaterialTheme.typography.bodySmall,
            color = scheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
      if (selected) {
        Icon(
          painter = painterResource(R.drawable.action_check_circle),
          contentDescription = null,
          tint = scheme.primary,
          modifier = Modifier.size(18.dp),
        )
      }
    }
  }
}

@Composable
private fun ScheduleChipPill(
  label: String,
  selected: Boolean,
  unselectedColor: androidx.compose.ui.graphics.Color = MaterialTheme.colorScheme.surfaceContainer,
  onClick: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  Box(
    modifier = Modifier
      .clip(CircleShape)
      .background(if (selected) scheme.primaryContainer else unselectedColor)
      .clickable(onClick = onClick)
      .padding(horizontal = 12.dp, vertical = 7.dp),
    contentAlignment = Alignment.Center,
  ) {
    Text(
      text = label,
      style = MaterialTheme.typography.labelMedium,
      fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
      color = if (selected) scheme.primary else scheme.onSurfaceVariant,
    )
  }
}

@Composable
private fun ScheduleCompactInput(
  value: String,
  onValueChange: (String) -> Unit,
  placeholder: String,
  modifier: Modifier = Modifier,
  keyboardType: KeyboardType = KeyboardType.Text,
  surfaceColor: androidx.compose.ui.graphics.Color = MaterialTheme.colorScheme.surfaceContainer,
  monospace: Boolean = false,
) {
  val scheme = MaterialTheme.colorScheme
  Surface(
    shape = themedCorners(10),
    color = surfaceColor,
    modifier = modifier.heightIn(min = 40.dp),
  ) {
    Box(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
      contentAlignment = Alignment.CenterStart,
    ) {
      if (value.isEmpty()) {
        Text(
          text = placeholder,
          style = MaterialTheme.typography.bodyMedium.copy(
            fontFamily = if (monospace) FontFamily.Monospace else FontFamily.Default,
          ),
          color = scheme.onSurfaceVariant.copy(alpha = 0.72f),
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
      BasicTextField(
        value = value,
        onValueChange = onValueChange,
        singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = keyboardType),
        textStyle = MaterialTheme.typography.bodyMedium.copy(
          color = scheme.onSurface,
          fontFamily = if (monospace) FontFamily.Monospace else FontFamily.Default,
        ),
        cursorBrush = SolidColor(scheme.primary),
        modifier = Modifier.fillMaxWidth(),
      )
    }
  }
}
