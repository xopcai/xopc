package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

data class ApprovalPolicyActions(
  val onReload: () -> Unit = {},
  val onSelectTier: (String) -> Unit = {},
  val onSetPlanMode: (Boolean) -> Unit = {},
  val onRevokeGrant: (String) -> Unit = {},
)

internal fun formatApprovalPolicySummary(
  approvalTier: String,
  interactionMode: String,
  grantsCount: Int,
  isZh: Boolean,
): String {
  val base = when {
    interactionMode == "plan" -> if (isZh) "只读规划" else "Plan"
    approvalTier == "ask" -> if (isZh) "谨慎确认" else "Ask for approval"
    approvalTier == "full" -> if (isZh) "完全放行" else "Full access"
    else -> if (isZh) "替我审批" else "Approve for me"
  }
  return if (grantsCount > 0) {
    if (isZh) "$base · $grantsCount 项已记住" else "$base · $grantsCount remembered"
  } else {
    base
  }
}

@Composable
internal fun ChatApprovalPolicyPanel(
  connection: ConnectionUiState,
  isLocalDraft: Boolean,
  isZh: Boolean,
  actions: ApprovalPolicyActions,
  onClose: () -> Unit,
) {
  val runBusy = connection.sending || connection.activeRunId != null
  val controlsEnabled = !runBusy && !connection.approvalSaving
  val attentionColors = LocalAttentionColors.current
  val tierItems = listOf(
    Triple(
      "ask",
      if (isZh) "谨慎确认" else "Ask for approval",
      if (isZh) "执行较高风险命令或修改工作区外的内容前询问"
      else "Ask before higher-risk commands or changes outside the workspace",
    ),
    Triple(
      "auto",
      if (isZh) "替我审批" else "Approve for me",
      if (isZh) "常规操作自动放行，仅在检测到高风险或外部写入时询问"
      else "Only ask for actions detected as potentially unsafe or external writes",
    ),
    Triple(
      "full",
      if (isZh) "完全放行" else "Full access",
      if (isZh) "工具策略允许时跳过会话审批提示"
      else "Skip session approval prompts where tool policies permit",
    ),
  )
  ChatOptionsPanel(if (isZh) "操作审批" else "Approval mode", 560.dp, onClose) {
    Column(
      Modifier.weight(1f).verticalScroll(rememberScrollState()),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Text(
        if (isZh) "此处的选择应用于当前对话。"
        else "This selection applies to this conversation.",
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(horizontal = 4.dp),
      )
      tierItems.forEach { (tierId, title, desc) ->
        val isSelected = connection.approvalTier == tierId
        val isDanger = tierId == "full"
        Surface(
          onClick = { if (!isSelected) actions.onSelectTier(tierId) },
          enabled = controlsEnabled,
          shape = themedCorners(14),
          color = when {
            isSelected && isDanger -> attentionColors.fill
            isSelected -> LocalChatColors.current.card
            else -> MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f)
          },
          modifier = Modifier.fillMaxWidth().testTag("assistant-approval-tier-$tierId"),
        ) {
          Row(
            Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
          ) {
            Icon(
              painterResource(approvalPolicyIconRes(tierId, "default")),
              contentDescription = null,
              modifier = Modifier.size(20.dp),
              tint = when {
                isDanger -> attentionColors.foreground
                isSelected -> MaterialTheme.colorScheme.primary
                else -> MaterialTheme.colorScheme.onSurfaceVariant
              },
            )
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
              Text(
                title,
                style = MaterialTheme.typography.bodyLarge,
                fontWeight = FontWeight.Medium,
                color = if (isDanger) attentionColors.foreground else MaterialTheme.colorScheme.onSurface,
              )
              Text(
                desc,
                style = MaterialTheme.typography.bodySmall,
                color = if (isDanger) attentionColors.foreground.copy(alpha = 0.85f)
                else MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
            if (isSelected) {
              Text(
                "✓",
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.SemiBold,
                color = if (isDanger) attentionColors.foreground else MaterialTheme.colorScheme.primary,
              )
            }
          }
        }
      }
      if (!isLocalDraft) {
        Surface(
          shape = themedCorners(14),
          color = LocalChatColors.current.card,
          modifier = Modifier.fillMaxWidth().testTag("assistant-approval-plan-row"),
        ) {
          Row(
            Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
          ) {
            Icon(
              painterResource(R.drawable.action_eye),
              contentDescription = null,
              modifier = Modifier.size(20.dp),
              tint = if (connection.interactionMode == "plan") MaterialTheme.colorScheme.primary
              else MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
              Text(
                if (isZh) "只读规划模式 (Plan)" else "Plan mode (read-only)",
                style = MaterialTheme.typography.bodyLarge,
              )
              Text(
                if (isZh) "仅分析与制定计划，不执行文件写入或变更"
                else "Inspect and propose a plan without editing files",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
            XopcSwitch(
              checked = connection.interactionMode == "plan",
              enabled = controlsEnabled,
              onCheckedChange = { checked -> actions.onSetPlanMode(checked) },
            )
          }
        }
      }
      if (!isLocalDraft && connection.approvalGrants.isNotEmpty()) {
        Surface(
          shape = themedCorners(14),
          color = LocalChatColors.current.card,
          modifier = Modifier.fillMaxWidth().testTag("assistant-approval-grants"),
        ) {
          Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
              Text(
                if (isZh) "本会话已记住的授权 (${connection.approvalGrants.size})"
                else "Remembered this session (${connection.approvalGrants.size})",
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.weight(1f),
              )
              TextButton(
                onClick = { actions.onRevokeGrant("all") },
                enabled = !connection.approvalSaving,
                modifier = Modifier.testTag("assistant-approval-revoke-all"),
              ) {
                Text(
                  if (isZh) "全部撤销" else "Clear all",
                  color = MaterialTheme.colorScheme.error,
                )
              }
            }
            connection.approvalGrants.forEach { grant ->
              Row(
                Modifier.fillMaxWidth().testTag("assistant-approval-grant-${grant.id}"),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
              ) {
                Text(
                  localizeApprovalGrantLabel(grant.label, isZh),
                  style = MaterialTheme.typography.bodySmall,
                  maxLines = 2,
                  overflow = TextOverflow.Ellipsis,
                  modifier = Modifier.weight(1f),
                )
                TextButton(
                  onClick = { actions.onRevokeGrant(grant.id) },
                  enabled = !connection.approvalSaving,
                ) {
                  Text(
                    if (isZh) "撤销" else "Revoke",
                    color = MaterialTheme.colorScheme.error,
                  )
                }
              }
            }
          }
        }
      }
      if (runBusy) {
        Text(
          if (isZh) "请先停止当前运行中的任务再切换审批模式。"
          else "Stop the active run before changing approval mode.",
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.padding(horizontal = 4.dp),
        )
      }
      if (!connection.approvalError.isNullOrBlank()) {
        Text(
          connection.approvalError,
          style = MaterialTheme.typography.bodySmall,
          color = MaterialTheme.colorScheme.error,
          modifier = Modifier.padding(horizontal = 4.dp),
        )
      }
    }
  }
}
