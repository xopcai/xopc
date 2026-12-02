package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ChatSchedule
import ai.xopc.mobile.gateway.ChatScheduleProposal
import ai.xopc.mobile.gateway.ChatScheduleRule
import ai.xopc.mobile.gateway.ChatScheduleRepository
import ai.xopc.mobile.gateway.ChatScheduleState
import ai.xopc.mobile.gateway.SchedulePromptSegment
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch

internal data class ChatSchedulePrefill(
  val scheduleId: String? = null,
  val mode: String? = null,
  val prompt: String? = null,
  val watchPrompt: String? = null,
  val watcherAgentId: String? = null,
  val watcherModel: String? = null,
  val schedule: ChatScheduleRule? = null,
  val stopCondition: String? = null,
  val maxRuns: Int? = null,
  val expiresInHours: Double? = null,
)

internal data class ChatScheduleSheetRequest(
  val conversationId: String,
  val initialTab: String = "setup",
  val prefill: ChatSchedulePrefill? = null,
)

@Composable
internal fun SchedulePromptText(
  text: String,
  modifier: Modifier = Modifier,
  maxLines: Int = Int.MAX_VALUE,
  color: Color = MaterialTheme.colorScheme.onSurfaceVariant,
) {
  val scheme = MaterialTheme.colorScheme
  val segments = remember(text) { ChatScheduleRepository.parseSkillPromptSegments(text) }
  val annotated = remember(segments, scheme.primary, scheme.primaryContainer, color) {
    buildAnnotatedString {
      segments.forEach { segment ->
        when (segment) {
          is SchedulePromptSegment.Text -> {
            withStyle(SpanStyle(color = color)) {
              append(segment.text)
            }
          }
          is SchedulePromptSegment.Skill -> {
            withStyle(
              SpanStyle(
                color = scheme.primary,
                background = scheme.primaryContainer,
                fontWeight = FontWeight.Medium,
              ),
            ) {
              append(" /${segment.canonicalName} ")
            }
          }
        }
      }
    }
  }
  Text(
    text = annotated,
    style = MaterialTheme.typography.bodySmall,
    maxLines = maxLines,
    overflow = TextOverflow.Ellipsis,
    modifier = modifier,
  )
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun ChatScheduleProposalCard(
  proposal: ChatScheduleProposal,
  scheduleState: ChatScheduleState?,
  busy: Boolean,
  onActivate: suspend (String, String) -> Unit,
  onCancel: suspend (String, String) -> Unit,
  onEdit: (ChatSchedulePrefill) -> Unit,
  modifier: Modifier = Modifier,
) {
  val context = LocalContext.current
  val isZh = LocalConfiguration.current.locales[0].language == "zh"
  val scope = rememberCoroutineScope()
  val chatColors = LocalChatColors.current
  val statusColors = LocalStatusColors.current
  val attentionColors = LocalAttentionColors.current
  val scheme = MaterialTheme.colorScheme

  var submitting by remember(proposal.scheduleId) { mutableStateOf<String?>(null) }
  var localResolved by remember(proposal.scheduleId) { mutableStateOf<String?>(null) }
  var errorText by remember(proposal.scheduleId) { mutableStateOf<String?>(null) }

  val matchingState = scheduleState?.takeIf { it.conversationId == proposal.conversationId }
  val isCurrentActive = matchingState?.schedule?.id == proposal.scheduleId &&
    matchingState.schedule.status == "active"
  val isCurrentStopped = matchingState?.schedule?.id == proposal.scheduleId &&
    matchingState.schedule.status !in setOf("active", "draft")
  val isCurrentDraft = matchingState?.draft?.id == proposal.scheduleId &&
    matchingState.draft.status == "draft"
  val isSuperseded = matchingState != null && !isCurrentDraft && !isCurrentActive && !isCurrentStopped

  val effectiveState = when {
    localResolved == "activated" || isCurrentActive -> "activated"
    isCurrentStopped -> "stopped"
    localResolved == "cancelled" || isSuperseded -> "cancelled"
    else -> "pending"
  }

  val cadence = remember(proposal.schedule, isZh) {
    ChatScheduleRepository.formatScheduleCadence(proposal.schedule, isZh)
  }
  val needsReview = proposal.missingDetails.isNotEmpty()
  val isWatch = proposal.mode == "watch"
  val actionBusy = busy || submitting != null

  Surface(
    shape = themedCorners(18),
    color = chatColors.card,
    modifier = modifier
      .fillMaxWidth()
      .testTag("chat-schedule-proposal-${proposal.scheduleId}"),
  ) {
    Column(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Icon(
          painter = painterResource(if (isWatch) R.drawable.action_eye else R.drawable.action_clock),
          contentDescription = null,
          tint = scheme.primary,
          modifier = Modifier.size(16.dp),
        )
        Text(
          text = stringResource(
            if (isWatch) R.string.chat_schedule_proposal_watch_title
            else R.string.chat_schedule_proposal_direct_title,
          ),
          style = MaterialTheme.typography.titleSmall,
          fontWeight = FontWeight.SemiBold,
          color = scheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
        val (badgeBg, badgeFg, badgeLabel) = when (effectiveState) {
          "activated" -> Triple(statusColors.successSoft, statusColors.success, stringResource(R.string.chat_schedule_status_enabled))
          "stopped" -> Triple(scheme.surfaceContainerHigh, scheme.onSurfaceVariant, stringResource(R.string.chat_schedule_status_ended))
          "cancelled" -> Triple(scheme.surfaceContainerHigh, scheme.onSurfaceVariant, stringResource(R.string.chat_schedule_status_cancelled))
          else -> Triple(scheme.primaryContainer, scheme.primary, stringResource(R.string.chat_schedule_status_pending))
        }
        Box(
          modifier = Modifier
            .clip(CircleShape)
            .background(badgeBg)
            .padding(horizontal = 8.dp, vertical = 3.dp),
        ) {
          Text(
            text = badgeLabel,
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.Medium,
            color = badgeFg,
          )
        }
      }

      FlowRow(
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        Box(
          modifier = Modifier
            .clip(CircleShape)
            .background(scheme.surfaceContainer)
            .padding(horizontal = 8.dp, vertical = 3.dp),
        ) {
          Text(
            text = cadence,
            style = MaterialTheme.typography.labelSmall,
            color = scheme.onSurfaceVariant,
          )
        }
        if (proposal.hasBaseline) {
          Box(
            modifier = Modifier
              .clip(CircleShape)
              .background(statusColors.successSoft)
              .padding(horizontal = 8.dp, vertical = 3.dp),
          ) {
            Text(
              text = stringResource(R.string.chat_schedule_baseline_synced),
              style = MaterialTheme.typography.labelSmall,
              color = statusColors.success,
            )
          }
        }
      }

      Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (isWatch && !proposal.watchPrompt.isNullOrBlank()) {
          Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
              text = stringResource(R.string.chat_schedule_field_watch_prompt),
              style = MaterialTheme.typography.labelSmall,
              fontWeight = FontWeight.Medium,
              color = scheme.onSurface,
            )
            SchedulePromptText(text = proposal.watchPrompt)
          }
        }
        if (proposal.prompt.isNotBlank()) {
          Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
              text = stringResource(
                if (isWatch) R.string.chat_schedule_field_prompt_watch
                else R.string.chat_schedule_field_prompt_direct,
              ),
              style = MaterialTheme.typography.labelSmall,
              fontWeight = FontWeight.Medium,
              color = scheme.onSurface,
            )
            SchedulePromptText(text = proposal.prompt)
          }
        }
        if (!proposal.stopCondition.isNullOrBlank()) {
          Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
            Text(
              text = stringResource(R.string.chat_schedule_field_stop),
              style = MaterialTheme.typography.labelSmall,
              fontWeight = FontWeight.Medium,
              color = scheme.onSurface,
            )
            Text(
              text = proposal.stopCondition,
              style = MaterialTheme.typography.bodySmall,
              color = scheme.onSurfaceVariant,
            )
          }
        }
      }

      if (needsReview && effectiveState == "pending") {
        Column(
          modifier = Modifier
            .fillMaxWidth()
            .clip(themedCorners(12))
            .background(attentionColors.fill)
            .padding(horizontal = 10.dp, vertical = 8.dp),
          verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          Text(
            text = stringResource(R.string.chat_schedule_review_missing),
            style = MaterialTheme.typography.labelSmall,
            fontWeight = FontWeight.SemiBold,
            color = attentionColors.foreground,
          )
          proposal.missingDetails.forEach { detail ->
            Text(
              text = "• $detail",
              style = MaterialTheme.typography.bodySmall,
              color = attentionColors.foreground,
            )
          }
        }
      }

      val metaParts = buildList {
        add(stringResource(R.string.chat_schedule_skips_when_busy))
        proposal.maxRuns?.let { add(stringResource(R.string.chat_schedule_max_runs_meta, it)) }
        proposal.expiresInHours?.let { hrs ->
          val formatted = if (hrs % 1.0 == 0.0) hrs.toInt().toString() else hrs.toString()
          add(stringResource(R.string.chat_schedule_expires_meta, formatted))
        }
      }
      Text(
        text = metaParts.joinToString(" · "),
        style = MaterialTheme.typography.labelSmall,
        color = chatColors.tertiary,
      )

      if (!errorText.isNullOrBlank()) {
        Text(
          text = errorText!!,
          style = MaterialTheme.typography.labelSmall,
          color = scheme.error,
        )
      }

      if (effectiveState == "pending") {
        Row(
          modifier = Modifier.fillMaxWidth(),
          horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
          verticalAlignment = Alignment.CenterVertically,
        ) {
          TextButton(
            onClick = {
              if (actionBusy) return@TextButton
              submitting = "cancel"
              errorText = null
              scope.launch {
                try {
                  onCancel(proposal.conversationId, proposal.scheduleId)
                  localResolved = "cancelled"
                } catch (error: CancellationException) {
                  throw error
                } catch (error: Exception) {
                  errorText = error.message?.takeIf(String::isNotBlank)
                    ?: context.getString(R.string.chat_schedule_err_generic)
                } finally {
                  submitting = null
                }
              }
            },
            enabled = !actionBusy,
            contentPadding = PaddingValues(horizontal = 10.dp, vertical = 6.dp),
            modifier = Modifier.heightIn(min = 36.dp),
          ) {
            Text(
              text = stringResource(
                if (submitting == "cancel") R.string.chat_schedule_cancelling else R.string.chat_schedule_cancel,
              ),
              color = scheme.onSurfaceVariant,
            )
          }

          val prefill = remember(proposal) {
            ChatSchedulePrefill(
              scheduleId = proposal.scheduleId,
              mode = proposal.mode,
              prompt = proposal.prompt,
              watchPrompt = proposal.watchPrompt,
              watcherAgentId = proposal.watcherAgentId,
              watcherModel = proposal.watcherModel,
              schedule = proposal.schedule,
              stopCondition = proposal.stopCondition,
              maxRuns = proposal.maxRuns,
              expiresInHours = proposal.expiresInHours,
            )
          }

          if (needsReview) {
            Button(
              onClick = { onEdit(prefill) },
              enabled = !actionBusy,
              contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
              modifier = Modifier.heightIn(min = 36.dp),
            ) {
              Text(stringResource(R.string.chat_schedule_complete_setup))
            }
            FilledTonalButton(
              onClick = {
                if (actionBusy) return@FilledTonalButton
                submitting = "activate"
                errorText = null
                scope.launch {
                  try {
                    onActivate(proposal.conversationId, proposal.scheduleId)
                    localResolved = "activated"
                    xopcShowToast(context, R.string.chat_schedule_toast_enabled)
                  } catch (error: CancellationException) {
                    throw error
                  } catch (error: Exception) {
                    errorText = error.message?.takeIf(String::isNotBlank)
                      ?: context.getString(R.string.chat_schedule_err_generic)
                  } finally {
                    submitting = null
                  }
                }
              },
              enabled = !actionBusy,
              contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
              modifier = Modifier.heightIn(min = 36.dp),
            ) {
              Text(
                stringResource(
                  if (submitting == "activate") R.string.chat_schedule_enabling else R.string.chat_schedule_enable,
                ),
              )
            }
          } else {
            FilledTonalButton(
              onClick = { onEdit(prefill) },
              enabled = !actionBusy,
              contentPadding = PaddingValues(horizontal = 12.dp, vertical = 6.dp),
              modifier = Modifier.heightIn(min = 36.dp),
            ) {
              Text(stringResource(R.string.chat_schedule_edit))
            }
            Button(
              onClick = {
                if (actionBusy) return@Button
                submitting = "activate"
                errorText = null
                scope.launch {
                  try {
                    onActivate(proposal.conversationId, proposal.scheduleId)
                    localResolved = "activated"
                    xopcShowToast(context, R.string.chat_schedule_toast_enabled)
                  } catch (error: CancellationException) {
                    throw error
                  } catch (error: Exception) {
                    errorText = error.message?.takeIf(String::isNotBlank)
                      ?: context.getString(R.string.chat_schedule_err_generic)
                  } finally {
                    submitting = null
                  }
                }
              },
              enabled = !actionBusy,
              contentPadding = PaddingValues(horizontal = 14.dp, vertical = 6.dp),
              modifier = Modifier.heightIn(min = 36.dp),
            ) {
              Text(
                stringResource(
                  if (submitting == "activate") R.string.chat_schedule_enabling else R.string.chat_schedule_enable,
                ),
              )
            }
          }
        }
      }
    }
  }
}

@Composable
internal fun ChatScheduleDock(
  conversationId: String,
  state: ChatScheduleState?,
  busy: Boolean,
  onOpenSheet: (ChatScheduleSheetRequest) -> Unit,
  onActivateDraft: suspend (String, String) -> Unit,
  onCancelDraft: suspend (String, String) -> Unit,
  modifier: Modifier = Modifier,
) {
  val context = LocalContext.current
  val isZh = LocalConfiguration.current.locales[0].language == "zh"
  val scope = rememberCoroutineScope()
  val scheme = MaterialTheme.colorScheme
  val chatColors = LocalChatColors.current
  val statusColors = LocalStatusColors.current

  val matching = state?.takeIf { it.conversationId == conversationId } ?: return
  val schedule = matching.schedule
  val draft = matching.draft?.takeIf { it.isDraft }

  var dismissedUpdatedAt by remember(conversationId, schedule?.id) { mutableStateOf<Long?>(null) }
  var localBusy by remember(conversationId) { mutableStateOf(false) }

  LaunchedEffect(schedule?.id, schedule?.updatedAtMs, schedule?.status) {
    dismissedUpdatedAt = null
  }

  val showSchedule = schedule != null &&
    !schedule.isDraft &&
    schedule.status != "cancelled" &&
    !(schedule.isTerminal && dismissedUpdatedAt == schedule.updatedAtMs)

  if (draft == null && !showSchedule) return

  Column(
    modifier = modifier
      .fillMaxWidth()
      .padding(horizontal = XopcDesignTokens.PagePaddingX, vertical = 4.dp)
      .testTag("chat-schedule-dock"),
    verticalArrangement = Arrangement.spacedBy(6.dp),
  ) {
    if (draft != null) {
      val draftCadence = remember(draft.schedule, isZh) {
        ChatScheduleRepository.formatScheduleCadence(draft.schedule, isZh)
      }
      val openDraftEditor = {
        onOpenSheet(
          ChatScheduleSheetRequest(
            conversationId = conversationId,
            initialTab = "setup",
            prefill = ChatSchedulePrefill(
              scheduleId = draft.id,
              mode = draft.mode,
              prompt = draft.prompt,
              watchPrompt = draft.watchPrompt,
              watcherAgentId = draft.watcherAgentId,
              watcherModel = draft.watcherModel,
              schedule = draft.schedule,
              stopCondition = draft.stopCondition,
              maxRuns = draft.maxRuns,
            ),
          ),
        )
      }
      Surface(
        shape = themedCorners(16),
        color = scheme.primaryContainer,
        modifier = Modifier
          .fillMaxWidth()
          .clip(themedCorners(16))
          .clickable(onClick = openDraftEditor)
          .testTag("chat-schedule-draft-bar"),
      ) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(start = 12.dp, end = 8.dp, top = 6.dp, bottom = 6.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          Icon(
            painter = painterResource(if (draft.isWatch) R.drawable.action_eye else R.drawable.action_clock),
            contentDescription = null,
            tint = scheme.primary,
            modifier = Modifier.size(16.dp),
          )
          Text(
            text = "${stringResource(if (draft.isWatch) R.string.chat_schedule_dock_pending_watch else R.string.chat_schedule_dock_pending_direct)} · $draftCadence",
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.Medium,
            color = scheme.onPrimaryContainer,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
          )
          TextButton(
            onClick = {
              if (busy || localBusy) return@TextButton
              localBusy = true
              scope.launch {
                try {
                  onCancelDraft(conversationId, draft.id)
                } catch (error: CancellationException) {
                  throw error
                } catch (_: Exception) {
                  xopcShowToast(context, R.string.chat_schedule_err_generic)
                } finally {
                  localBusy = false
                }
              }
            },
            enabled = !busy && !localBusy,
            contentPadding = PaddingValues(horizontal = 8.dp, vertical = 2.dp),
            modifier = Modifier.heightIn(min = 32.dp),
          ) {
            Text(
              text = stringResource(R.string.chat_schedule_cancel),
              style = MaterialTheme.typography.labelMedium,
              color = scheme.onSurfaceVariant,
            )
          }
          Button(
            onClick = {
              if (busy || localBusy) return@Button
              localBusy = true
              scope.launch {
                try {
                  onActivateDraft(conversationId, draft.id)
                  xopcShowToast(context, R.string.chat_schedule_toast_enabled)
                } catch (error: CancellationException) {
                  throw error
                } catch (_: Exception) {
                  xopcShowToast(context, R.string.chat_schedule_err_generic)
                } finally {
                  localBusy = false
                }
              }
            },
            enabled = !busy && !localBusy,
            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 2.dp),
            colors = ButtonDefaults.buttonColors(
              containerColor = scheme.primary,
              contentColor = scheme.onPrimary,
            ),
            modifier = Modifier.heightIn(min = 32.dp),
          ) {
            Text(
              text = stringResource(R.string.chat_schedule_enable),
              style = MaterialTheme.typography.labelMedium,
            )
          }
        }
      }
    }

    if (showSchedule) {
      val cadence = remember(schedule.schedule, isZh) {
        ChatScheduleRepository.formatScheduleCadence(schedule.schedule, isZh)
      }
      val nextLabel = remember(schedule.nextRunAtMs) {
        schedule.nextRunAtMs?.let { ChatScheduleRepository.formatScheduleTimeShort(it) }
      }
      val summaryText = when {
        schedule.isActive -> buildList {
          add(
            stringResource(
              if (schedule.isWatch) R.string.chat_schedule_dock_watching
              else R.string.chat_schedule_dock_scheduled,
            ),
          )
          add(cadence)
          if (!nextLabel.isNullOrBlank()) {
            add(stringResource(R.string.chat_schedule_dock_next, nextLabel))
          }
        }.joinToString(" · ")
        schedule.isPaused -> listOfNotNull(
          stringResource(
            if (schedule.isWatch) R.string.chat_schedule_dock_paused_watch
            else R.string.chat_schedule_dock_paused_direct,
          ),
          cadence,
        ).joinToString(" · ")
        else -> listOfNotNull(
          stringResource(
            if (schedule.status == "expired") R.string.chat_schedule_dock_expired
            else R.string.chat_schedule_dock_stopped,
          ),
          schedule.stoppedReason?.takeIf(String::isNotBlank),
        ).joinToString(" · ")
      }

      Surface(
        shape = CircleShape,
        color = chatColors.card,
        modifier = Modifier
          .fillMaxWidth()
          .heightIn(min = 38.dp)
          .clip(CircleShape)
          .clickable {
            onOpenSheet(
              ChatScheduleSheetRequest(
                conversationId = conversationId,
                initialTab = if (schedule.isTerminal) "runs" else "setup",
              ),
            )
          }
          .testTag("chat-schedule-status-capsule"),
      ) {
        Row(
          modifier = Modifier
            .fillMaxWidth()
            .padding(start = 12.dp, end = if (schedule.isTerminal) 4.dp else 10.dp, top = 8.dp, bottom = 8.dp),
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          when {
            schedule.isActive -> {
              Box(
                modifier = Modifier
                  .size(8.dp)
                  .clip(CircleShape)
                  .background(statusColors.success),
              )
            }
            schedule.isTerminal -> {
              Icon(
                painter = painterResource(R.drawable.action_check_circle),
                contentDescription = null,
                tint = if (schedule.status == "failed") scheme.error else statusColors.success,
                modifier = Modifier.size(15.dp),
              )
            }
            else -> {
              Icon(
                painter = painterResource(if (schedule.isWatch) R.drawable.action_eye else R.drawable.action_clock),
                contentDescription = null,
                tint = scheme.onSurfaceVariant,
                modifier = Modifier.size(15.dp),
              )
            }
          }
          Text(
            text = summaryText,
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.Medium,
            color = if (schedule.isPaused) scheme.onSurfaceVariant else scheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
          )
          if (schedule.isTerminal) {
            IconButton(
              onClick = { dismissedUpdatedAt = schedule.updatedAtMs },
              modifier = Modifier.size(28.dp),
            ) {
              Icon(
                painter = painterResource(R.drawable.action_close),
                contentDescription = stringResource(R.string.assistant_close),
                tint = scheme.onSurfaceVariant,
                modifier = Modifier.size(14.dp),
              )
            }
          } else {
            Icon(
              painter = painterResource(R.drawable.action_chevron_right),
              contentDescription = null,
              tint = scheme.onSurfaceVariant,
              modifier = Modifier.size(14.dp),
            )
          }
        }
      }
    }
  }
}
