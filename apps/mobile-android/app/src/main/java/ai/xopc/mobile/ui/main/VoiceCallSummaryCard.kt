package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.VoiceCallSummary
import ai.xopc.mobile.gateway.VoiceCallSummaryApproval
import ai.xopc.mobile.gateway.VoiceCallSummaryArtifact
import ai.xopc.mobile.gateway.VoiceCallSummaryTask
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import ai.xopc.mobile.ui.compliance.AigcBadgePill
import ai.xopc.mobile.ui.compliance.AigcBadgeVariant
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

private val UUID_PATTERN = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
private val PREFIXED_ID_PATTERN = Regex("^(?:task|run|call|req|tool|artifact|job)[-_][a-zA-Z0-9_-]{6,}$", RegexOption.IGNORE_CASE)
private val RAW_TOOL_ID_PATTERN = Regex("^[a-z][a-z0-9]*(?:[_./:-][a-z0-9]+)+$")

internal fun isRawIdentifierTitle(text: String): Boolean {
  val trimmed = text.trim()
  if (trimmed.isEmpty()) return true
  if (trimmed.any(Char::isWhitespace)) return false
  return UUID_PATTERN.matches(trimmed) ||
    PREFIXED_ID_PATTERN.matches(trimmed) ||
    RAW_TOOL_ID_PATTERN.matches(trimmed)
}

internal fun resolveVoiceSummaryTaskTitle(
  rawTitle: String?,
  unnamedIndex: Int,
  unnamedTotal: Int,
  isZh: Boolean,
): String {
  val cleaned = rawTitle
    ?.replace(Regex("\\s+"), " ")
    ?.replace(Regex("^[#>*\\-\\s]+"), "")
    ?.trim()
    .orEmpty()
  if (cleaned.isNotEmpty() && !isRawIdentifierTitle(cleaned)) {
    return if (cleaned.length <= 80) cleaned else "${cleaned.take(79).trimEnd()}…"
  }
  val base = if (isZh) "后台任务" else "Background task"
  return if (unnamedTotal > 1) "$base $unnamedIndex" else base
}

internal fun formatVoiceSummaryDuration(durationMs: Long, isZh: Boolean): String {
  val totalSec = ((durationMs.coerceAtLeast(0L) + 500L) / 1000L).toInt()
  val hours = totalSec / 3600
  val mins = (totalSec % 3600) / 60
  val secs = totalSec % 60
  return if (isZh) {
    when {
      hours > 0 -> if (mins > 0) "${hours}小时${mins}分" else "${hours}小时"
      mins > 0 -> if (secs > 0) "${mins}分${secs}秒" else "${mins}分钟"
      else -> "${secs}秒"
    }
  } else {
    when {
      hours > 0 -> if (mins > 0) "${hours}h ${mins}m" else "${hours}h"
      mins > 0 -> if (secs > 0) "${mins}m ${secs}s" else "${mins}m"
      else -> "${secs}s"
    }
  }
}

internal fun resolveVoiceSummaryIsZh(summaryLanguage: String?, deviceLanguage: String?): Boolean {
  val normalized = summaryLanguage?.trim()?.lowercase()
  if (normalized == "zh" || normalized?.startsWith("zh-") == true || normalized?.startsWith("zh_") == true) return true
  if (normalized == "en" || normalized?.startsWith("en-") == true || normalized?.startsWith("en_") == true) return false
  return deviceLanguage?.trim()?.lowercase() == "zh"
}

@Composable
internal fun VoiceCallSummaryCard(
  summary: VoiceCallSummary,
  onOpenTaskChat: (String) -> Unit,
  modifier: Modifier = Modifier,
) {
  val deviceLanguage = LocalConfiguration.current.locales[0]?.language
  val isZh = resolveVoiceSummaryIsZh(summary.language, deviceLanguage)
  val durationText = formatVoiceSummaryDuration(summary.durationMs, isZh)
  val headerText = if (isZh) "语音通话 · $durationText" else "Voice call · $durationText"
  val sectionCount = (if (summary.tasks.isNotEmpty()) 1 else 0) +
    (if (summary.approvals.isNotEmpty()) 1 else 0) +
    (if (summary.artifacts.isNotEmpty()) 1 else 0) +
    (if (summary.attachmentsCount > 0) 1 else 0)

  Column(
    modifier = modifier
      .fillMaxWidth()
      .testTag("voice-call-summary-card-${summary.callId}"),
    verticalArrangement = Arrangement.spacedBy(10.dp),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth(),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Box(
        modifier = Modifier
          .size(30.dp)
          .background(MaterialTheme.colorScheme.primaryContainer, CircleShape),
        contentAlignment = Alignment.Center,
      ) {
        Icon(
          painter = painterResource(R.drawable.action_call),
          contentDescription = null,
          tint = MaterialTheme.colorScheme.primary,
          modifier = Modifier.size(16.dp),
        )
      }
      Text(
        text = headerText,
        style = MaterialTheme.typography.titleSmall,
        fontWeight = FontWeight.SemiBold,
        color = MaterialTheme.colorScheme.onSurface,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.weight(1f),
      )
      AigcBadgePill(variant = AigcBadgeVariant.CallSummary)
    }

    if (sectionCount > 0) {
      HorizontalDivider(
        thickness = 0.5.dp,
        color = MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.6f),
      )
    }

    if (summary.tasks.isNotEmpty()) {
      val unnamedTotal = summary.tasks.count { task ->
        val cleaned = task.title?.replace(Regex("\\s+"), " ")?.replace(Regex("^[#>*\\-\\s]+"), "")?.trim().orEmpty()
        cleaned.isEmpty() || isRawIdentifierTitle(cleaned)
      }
      var unnamedCounter = 0
      Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        if (sectionCount > 1) {
          VoiceSummarySectionHeader(stringResource(R.string.voice_summary_section_tasks))
        }
        summary.tasks.forEach { task ->
          val cleaned = task.title?.replace(Regex("\\s+"), " ")?.replace(Regex("^[#>*\\-\\s]+"), "")?.trim().orEmpty()
          val isUnnamed = cleaned.isEmpty() || isRawIdentifierTitle(cleaned)
          val index = if (isUnnamed) ++unnamedCounter else 0
          val displayTitle = resolveVoiceSummaryTaskTitle(task.title, index, unnamedTotal, isZh)
          VoiceSummaryTaskRow(
            task = task,
            title = displayTitle,
            onClick = { onOpenTaskChat(task.taskId) },
          )
        }
      }
    }

    if (summary.approvals.isNotEmpty()) {
      Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        if (sectionCount > 1) {
          VoiceSummarySectionHeader(stringResource(R.string.voice_summary_section_approvals))
        }
        summary.approvals.forEach { approval ->
          VoiceSummaryApprovalRow(approval)
        }
      }
    }

    if (summary.artifacts.isNotEmpty()) {
      Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(6.dp),
      ) {
        if (sectionCount > 1) {
          VoiceSummarySectionHeader(stringResource(R.string.voice_summary_section_artifacts))
        }
        summary.artifacts.forEach { artifact ->
          VoiceSummaryArtifactRow(artifact, isZh)
        }
      }
    }

    if (summary.attachmentsCount > 0) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .background(MaterialTheme.colorScheme.surfaceContainerHigh, themedCorners(12))
          .padding(horizontal = 10.dp, vertical = 8.dp)
          .testTag("voice-summary-attachments"),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        Icon(
          painter = painterResource(R.drawable.action_photo),
          contentDescription = null,
          tint = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.size(16.dp),
        )
        Text(
          text = if (summary.attachmentsCount == 1) {
            stringResource(R.string.voice_summary_shared_images_one)
          } else {
            stringResource(R.string.voice_summary_shared_images_many, summary.attachmentsCount)
          },
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
  }
}

@Composable
private fun VoiceSummarySectionHeader(title: String) {
  Text(
    text = title,
    style = MaterialTheme.typography.labelSmall,
    fontWeight = FontWeight.Medium,
    color = MaterialTheme.colorScheme.onSurfaceVariant,
  )
}

@Composable
private fun VoiceSummaryTaskRow(
  task: VoiceCallSummaryTask,
  title: String,
  onClick: () -> Unit,
) {
  val statusColors = LocalStatusColors.current
  val attentionColors = LocalAttentionColors.current
  val statusLower = task.status.trim().lowercase()
  val statusLabel = stringResource(when (statusLower) {
    "completed" -> R.string.voice_summary_status_completed
    "failed" -> R.string.voice_summary_status_failed
    "cancelled" -> R.string.voice_summary_status_cancelled
    "suspended", "waiting_user" -> R.string.voice_summary_status_suspended
    else -> R.string.voice_summary_status_running
  })
  val (badgeBg, badgeFg) = when (statusLower) {
    "completed" -> statusColors.successSoft to statusColors.success
    "failed" -> MaterialTheme.colorScheme.errorContainer to MaterialTheme.colorScheme.onErrorContainer
    "suspended", "waiting_user" -> attentionColors.fill to attentionColors.foreground
    "cancelled" -> MaterialTheme.colorScheme.surfaceContainerHighest to MaterialTheme.colorScheme.onSurfaceVariant
    else -> MaterialTheme.colorScheme.primaryContainer to MaterialTheme.colorScheme.primary
  }

  Surface(
    onClick = onClick,
    shape = themedCorners(12),
    color = MaterialTheme.colorScheme.surfaceContainerHigh,
    modifier = Modifier
      .fillMaxWidth()
      .testTag("voice-summary-task-${task.taskId}"),
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 12.dp, vertical = 9.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Text(
        text = title,
        style = MaterialTheme.typography.bodyMedium,
        fontWeight = FontWeight.Medium,
        color = MaterialTheme.colorScheme.onSurface,
        maxLines = 2,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.weight(1f),
      )
      VoiceSummaryBadge(text = statusLabel, containerColor = badgeBg, contentColor = badgeFg)
      Icon(
        painter = painterResource(R.drawable.action_chevron_right),
        contentDescription = null,
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.size(14.dp),
      )
    }
  }
}

@Composable
private fun VoiceSummaryApprovalRow(approval: VoiceCallSummaryApproval) {
  val statusColors = LocalStatusColors.current
  val attentionColors = LocalAttentionColors.current
  val title = approval.title.trim().takeIf { it.isNotEmpty() && !isRawIdentifierTitle(it) }
    ?: stringResource(R.string.voice_summary_approval_fallback)
  val decisionLower = approval.decision.trim().lowercase()
  val decisionLabel = stringResource(when (decisionLower) {
    "approved" -> R.string.voice_summary_decision_approved
    "rejected" -> R.string.voice_summary_decision_rejected
    "expired" -> R.string.voice_summary_decision_expired
    else -> R.string.voice_summary_decision_pending
  })
  val badgeText = if (approval.riskLevel == "high") {
    "${stringResource(R.string.voice_summary_high_risk)} · $decisionLabel"
  } else decisionLabel
  val (badgeBg, badgeFg) = when (decisionLower) {
    "approved" -> statusColors.successSoft to statusColors.success
    "rejected" -> MaterialTheme.colorScheme.errorContainer to MaterialTheme.colorScheme.onErrorContainer
    "pending" -> attentionColors.fill to attentionColors.foreground
    else -> MaterialTheme.colorScheme.surfaceContainerHighest to MaterialTheme.colorScheme.onSurfaceVariant
  }

  Row(
    modifier = Modifier
      .fillMaxWidth()
      .background(MaterialTheme.colorScheme.surfaceContainerHigh, themedCorners(12))
      .padding(horizontal = 12.dp, vertical = 8.dp)
      .testTag("voice-summary-approval-${approval.requestId}"),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Text(
      text = title,
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurface,
      maxLines = 2,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier.weight(1f),
    )
    VoiceSummaryBadge(text = badgeText, containerColor = badgeBg, contentColor = badgeFg)
  }
}

@Composable
private fun VoiceSummaryArtifactRow(artifact: VoiceCallSummaryArtifact, isZh: Boolean) {
  val title = artifact.title.trim().takeIf { it.isNotEmpty() && !isRawIdentifierTitle(it) }
    ?: stringResource(R.string.voice_summary_artifact_fallback)
  val kindNormalized = artifact.kind.trim().lowercase()
  val kindLabel = when (kindNormalized) {
    "", "summary" -> null
    "code" -> if (isZh) "代码" else "Code"
    "table" -> if (isZh) "表格" else "Table"
    else -> artifact.kind.trim()
  }
  val iconRes = when (kindNormalized) {
    "code" -> R.drawable.action_code
    else -> R.drawable.material_description
  }

  Row(
    modifier = Modifier
      .fillMaxWidth()
      .background(MaterialTheme.colorScheme.surfaceContainerHigh, themedCorners(12))
      .padding(horizontal = 12.dp, vertical = 8.dp)
      .testTag("voice-summary-artifact-${artifact.artifactId}"),
    verticalAlignment = Alignment.CenterVertically,
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Icon(
      painter = painterResource(iconRes),
      contentDescription = null,
      tint = MaterialTheme.colorScheme.onSurfaceVariant,
      modifier = Modifier.size(15.dp),
    )
    Text(
      text = title,
      style = MaterialTheme.typography.bodySmall,
      color = MaterialTheme.colorScheme.onSurface,
      maxLines = 2,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier.weight(1f),
    )
    if (!kindLabel.isNullOrBlank()) {
      VoiceSummaryBadge(
        text = kindLabel,
        containerColor = MaterialTheme.colorScheme.surfaceContainerHighest,
        contentColor = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
  }
}

@Composable
private fun VoiceSummaryBadge(
  text: String,
  containerColor: Color,
  contentColor: Color,
) {
  Surface(
    shape = RoundedCornerShape(999.dp),
    color = containerColor,
  ) {
    Text(
      text = text,
      style = MaterialTheme.typography.labelSmall,
      fontWeight = FontWeight.Medium,
      color = contentColor,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
    )
  }
}
