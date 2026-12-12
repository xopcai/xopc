package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ContextDelegatedTask
import ai.xopc.mobile.gateway.ConversationContext
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalChatColors
import android.graphics.Bitmap
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.constrainHeight
import androidx.compose.ui.unit.constrainWidth
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

internal data class ChatHeaderModelParts(
  val name: String,
  val suffix: String?,
) {
  val fullText: String
    get() = if (suffix.isNullOrBlank()) name else "$name $suffix"
}

internal data class ChatHeaderIdentityModel(
  val primaryText: String,
  val secondaryText: String?,
  val modelName: String?,
  val accessibilitySummary: String,
)

internal data class ChatContextStripModel(
  val hasProject: Boolean,
  val projectTitle: String?,
  val taskText: String?,
  val environmentTag: String?,
  val needsAttention: Boolean,
  val isTaskActive: Boolean,
) {
  val summaryText: String
    get() = listOfNotNull(projectTitle, taskText, environmentTag)
      .filter { it.isNotBlank() }
      .joinToString(" · ")
}

private val attentionStates = setOf("review", "failed", "blocked", "needsuser", "needs_user", "waiting_for_user")
private val activeStates = setOf("running", "active", "in_progress", "verifying", "queued", "allocating")

internal fun shortThinkingLabel(level: String, isZh: Boolean): String? {
  return when (level.trim().lowercase()) {
    "", "off", "none" -> null
    "minimal" -> if (isZh) "极低" else "Min"
    "low" -> if (isZh) "低" else "Low"
    "medium" -> if (isZh) "中" else "Med"
    "high" -> if (isZh) "高" else "High"
    "xhigh" -> if (isZh) "极高" else "XHigh"
    "max" -> if (isZh) "最高" else "Max"
    else -> level.trim()
  }
}

internal fun chatModelSubtitleParts(
  modelName: String?,
  thinkingMode: String?,
  thinkingLevel: String,
  isFastEnabled: Boolean,
  isZh: Boolean,
): ChatHeaderModelParts? {
  val trimmed = modelName?.trim().orEmpty()
  if (trimmed.isEmpty()) return null
  val effort = if (thinkingMode == "levels" || thinkingMode == "toggle") {
    shortThinkingLabel(thinkingLevel, isZh)
  } else {
    null
  }
  val suffix = when {
    effort != null && isFastEnabled -> "· $effort ⚡"
    effort != null -> "· $effort"
    isFastEnabled -> "⚡"
    else -> null
  }
  return ChatHeaderModelParts(trimmed, suffix)
}

internal fun chatModelSubtitle(
  modelName: String?,
  thinkingMode: String?,
  thinkingLevel: String,
  isFastEnabled: Boolean,
  isZh: Boolean,
): String? = chatModelSubtitleParts(modelName, thinkingMode, thinkingLevel, isFastEnabled, isZh)?.fullText

private val openRouterTagRegex = Regex(":[A-Za-z0-9_-]+$")
private val parentheticalRegex = Regex("\\s*\\([^)]*\\)")
private val bracketedRegex = Regex("\\s*\\[[^\\]]*\\]")
private val multiSpaceRegex = Regex("\\s+")
private val trailingModelPatterns = listOf(
  Regex("[\\s_-]+20\\d{2}(?:[-_.]?\\d{2}){1,2}$", RegexOption.IGNORE_CASE),
  Regex("[\\s_-]+(?:0[1-9]|1[0-2])[-_](?:0[1-9]|[12]\\d|3[01])$", RegexOption.IGNORE_CASE),
  Regex("[\\s_-]+(?:preview|latest|exp|experimental|beta|alpha|stable)$", RegexOption.IGNORE_CASE),
)
private val vendorPrefixRegex = Regex(
  "^(?:anthropic|openai|google|meta|xai|alibaba|moonshotai|moonshot|zhipu|bytedance)[\\s-]+([A-Za-z].+)$",
  RegexOption.IGNORE_CASE,
)
private val claudeVersionFamilyRegex = Regex(
  "^claude([\\s-]+)(\\d+(?:[.-]\\d+)?)[\\s-]+(opus|sonnet|haiku)(.*)$",
  RegexOption.IGNORE_CASE,
)
private val claudeFamilyPrefixRegex = Regex("^claude[\\s-]+([A-Za-z].+)$", RegexOption.IGNORE_CASE)

internal fun shortModelName(raw: String?): String? {
  val trimmedInput = raw?.trim().orEmpty()
  if (trimmedInput.isEmpty()) return null

  val postSlash = trimmedInput.substringAfterLast('/').trim()
  if (postSlash.isEmpty()) return null

  var candidate = postSlash

  val colonIndex = candidate.indexOf(':')
  if (colonIndex > 0 && colonIndex + 1 < candidate.length && candidate[colonIndex + 1] == ' ') {
    val prefix = candidate.substring(0, colonIndex).trim()
    val remainder = candidate.substring(colonIndex + 1).trim()
    if (prefix.isNotEmpty() && prefix.length <= 24 && prefix.none(Char::isDigit) && remainder.isNotEmpty()) {
      candidate = remainder
    }
  }

  val withoutTag = candidate.replace(openRouterTagRegex, "").trim()
  if (withoutTag.isNotEmpty()) candidate = withoutTag

  candidate = candidate
    .replace(parentheticalRegex, "")
    .replace(bracketedRegex, "")
    .replace(multiSpaceRegex, " ")
    .trim()

  var changed = true
  while (changed) {
    changed = false
    for (pattern in trailingModelPatterns) {
      val next = candidate.replace(pattern, "").replace(multiSpaceRegex, " ").trim()
      if (next != candidate && next.isNotEmpty()) {
        candidate = next
        changed = true
      }
    }
  }

  vendorPrefixRegex.matchEntire(candidate)?.let { match ->
    val stripped = match.groupValues[1].trim()
    if (stripped.isNotEmpty()) candidate = stripped
  }

  val claudeVersionMatch = claudeVersionFamilyRegex.matchEntire(candidate)
  if (claudeVersionMatch != null) {
    val sep = if (claudeVersionMatch.groupValues[1].contains('-') && !candidate.contains(' ')) "-" else " "
    val version = claudeVersionMatch.groupValues[2]
    val family = claudeVersionMatch.groupValues[3]
    val tail = claudeVersionMatch.groupValues[4]
    candidate = "$family$sep$version$tail"
  } else {
    claudeFamilyPrefixRegex.matchEntire(candidate)?.let { match ->
      val stripped = match.groupValues[1].trim()
      if (stripped.isNotEmpty()) candidate = stripped
    }
  }

  candidate = candidate.replace(multiSpaceRegex, " ").trim()
  return candidate.ifEmpty { postSlash }
}

internal fun chatHeaderIdentity(
  conversationTitle: String?,
  isDraft: Boolean,
  agentId: String?,
  defaultAgentId: String?,
  agentName: String,
  runtimeBadge: String?,
  modelParts: ChatHeaderModelParts?,
  isZh: Boolean = true,
): ChatHeaderIdentityModel {
  val shortModel = shortModelName(modelParts?.name)
  val modelDisplay = if (shortModel != null) {
    val suffix = modelParts?.suffix?.trim().orEmpty()
    if (suffix.isNotEmpty()) "$shortModel $suffix" else shortModel
  } else {
    if (isZh) "默认模型" else "Default model"
  }
  val trimmedTitle = conversationTitle?.trim().orEmpty()
  val hasConversationTitle = !isDraft && trimmedTitle.isNotEmpty()
  val trimmedAgent = agentName.trim()
  val normalizedAgent = agentId?.trim()?.lowercase().orEmpty()
  val normalizedDefault = defaultAgentId?.trim()?.lowercase().orEmpty().ifEmpty { "main" }
  val isDefaultAgent = normalizedAgent.isEmpty() || normalizedAgent == normalizedDefault
  val primaryText = when {
    hasConversationTitle -> trimmedTitle
    !isDefaultAgent && trimmedAgent.isNotEmpty() -> trimmedAgent
    else -> if (isZh) "新对话" else "New chat"
  }
  val secondaryText = if (!isDefaultAgent && trimmedAgent.isNotEmpty() && primaryText != trimmedAgent) {
    "$trimmedAgent · $modelDisplay"
  } else {
    modelDisplay
  }
  val accessibilitySummary = listOf(primaryText, secondaryText)
    .filter { it.isNotEmpty() }
    .joinToString("，")
  return ChatHeaderIdentityModel(
    primaryText = primaryText,
    secondaryText = secondaryText,
    modelName = shortModel,
    accessibilitySummary = accessibilitySummary,
  )
}

internal fun localizedTaskPhase(phase: String?, isZh: Boolean): String? {
  return when (phase?.trim()?.lowercase().orEmpty()) {
    "review" -> if (isZh) "待验收" else "Review"
    "failed" -> if (isZh) "失败" else "Failed"
    "blocked" -> if (isZh) "受阻" else "Blocked"
    "needsuser", "needs_user", "waiting_for_user" -> if (isZh) "待处理" else "Needs you"
    "running", "active", "in_progress" -> if (isZh) "进行中" else "Active"
    "verifying" -> if (isZh) "验证中" else "Verifying"
    "queued" -> if (isZh) "排队中" else "Queued"
    "ready" -> if (isZh) "待开始" else "Ready"
    "backlog", "captured" -> if (isZh) "待规划" else "Backlog"
    "waiting" -> if (isZh) "等待中" else "Waiting"
    "paused" -> if (isZh) "已暂停" else "Paused"
    "completed", "done" -> if (isZh) "已完成" else "Done"
    "closed", "ended" -> if (isZh) "已结束" else "Closed"
    "cancelled" -> if (isZh) "已取消" else "Cancelled"
    else -> null
  }
}

internal fun chatContextStrip(
  context: ConversationContext?,
  fallbackProjectName: String?,
  isZh: Boolean,
): ChatContextStripModel? {
  val projectTitle = (context?.project?.title?.takeIf(String::isNotBlank)
    ?: fallbackProjectName?.takeIf(String::isNotBlank))?.trim()
  val taskTitle = context?.task?.title?.trim()?.takeIf(String::isNotEmpty)
  val taskPhase = context?.task?.phase?.trim()
  val delegatedTasks: List<ContextDelegatedTask> = context?.delegatedTasks.orEmpty()
  val delegatedCount = maxOf(context?.delegatedTaskCount ?: 0, delegatedTasks.size)

  if (projectTitle == null && taskTitle == null && delegatedCount <= 0) {
    return null
  }

  var taskText: String? = null
  var needsAttention = false
  var isTaskActive = false

  if (taskTitle != null) {
    val phaseLabel = localizedTaskPhase(taskPhase, isZh)
    taskText = if (phaseLabel != null) "$taskTitle · $phaseLabel" else taskTitle
    val lower = taskPhase?.lowercase().orEmpty()
    needsAttention = lower in attentionStates
    isTaskActive = lower in activeStates
  } else if (delegatedCount > 0) {
    val attentionCount = delegatedTasks.count { item ->
      item.phase.lowercase() in attentionStates || (item.runStatus?.lowercase() in attentionStates)
    }
    val activeCount = delegatedTasks.count { item ->
      item.phase.lowercase() in activeStates || (item.runStatus?.lowercase() in activeStates)
    }
    needsAttention = attentionCount > 0
    isTaskActive = activeCount > 0
    taskText = if (attentionCount > 0) {
      if (isZh) "$delegatedCount 项任务 · $attentionCount 待处理"
      else "$delegatedCount tasks · $attentionCount needs you"
    } else {
      if (isZh) "$delegatedCount 项派出任务"
      else "$delegatedCount ${if (delegatedCount == 1) "task" else "tasks"}"
    }
  }

  var environmentTag: String? = null
  if (taskText == null && projectTitle != null) {
    val branch = context?.environment?.branch?.trim()?.takeIf(String::isNotEmpty)
    if (context?.environment?.kind == "managed_worktree") {
      environmentTag = if (branch != null) "Worktree · $branch" else "Worktree"
    } else if (branch != null) {
      environmentTag = branch
    }
  }

  return ChatContextStripModel(
    hasProject = projectTitle != null,
    projectTitle = projectTitle,
    taskText = taskText,
    environmentTag = environmentTag,
    needsAttention = needsAttention,
    isTaskActive = isTaskActive,
  )
}

internal fun shouldShowRuntimeBadge(agentName: String, badge: String?): Boolean {
  val trimmed = badge?.trim().orEmpty()
  if (trimmed.isEmpty()) return false
  return !agentName.contains(trimmed, ignoreCase = true)
}

@Composable
internal fun ChatHeaderBar(
  leading: @Composable () -> Unit,
  center: @Composable () -> Unit,
  trailing: @Composable () -> Unit,
  modifier: Modifier = Modifier,
) {
  Layout(
    modifier = modifier
      .fillMaxWidth()
      .heightIn(min = 44.dp),
    content = {
      Box { leading() }
      Box(contentAlignment = Alignment.Center) { center() }
      Box { trailing() }
    },
  ) { (leadingMeasurable, centerMeasurable, trailingMeasurable), constraints ->
    val loose = constraints.copy(minWidth = 0, minHeight = 0)
    val leadingPlaceable = leadingMeasurable.measure(loose)
    val trailingPlaceable = trailingMeasurable.measure(
      loose.copy(
        maxWidth = if (loose.hasBoundedWidth) {
          (loose.maxWidth - leadingPlaceable.width).coerceAtLeast(0)
        } else {
          Constraints.Infinity
        },
      ),
    )
    val gap = 8.dp.roundToPx()
    val startSpace = if (leadingPlaceable.width > 0) leadingPlaceable.width + gap else 0
    val endSpace = if (trailingPlaceable.width > 0) trailingPlaceable.width + gap else 0
    val centerMaxWidth = if (loose.hasBoundedWidth) {
      (loose.maxWidth - startSpace - endSpace).coerceAtLeast(0)
    } else {
      Constraints.Infinity
    }
    val centerPlaceable = centerMeasurable.measure(loose.copy(maxWidth = centerMaxWidth))
    val width = constraints.constrainWidth(startSpace + centerPlaceable.width + endSpace)
    val height = constraints.constrainHeight(
      maxOf(leadingPlaceable.height, centerPlaceable.height, trailingPlaceable.height),
    )
    layout(width, height) {
      if (leadingPlaceable.width > 0) {
        leadingPlaceable.placeRelative(0, (height - leadingPlaceable.height) / 2)
      }
      if (trailingPlaceable.width > 0) {
        trailingPlaceable.placeRelative(width - trailingPlaceable.width, (height - trailingPlaceable.height) / 2)
      }
      if (centerPlaceable.width > 0) {
        val centerStart = ((width - centerPlaceable.width) / 2)
          .coerceIn(startSpace, (width - endSpace - centerPlaceable.width).coerceAtLeast(startSpace))
        centerPlaceable.placeRelative(centerStart, (height - centerPlaceable.height) / 2)
      }
    }
  }
}

@Composable
internal fun ChatHeaderIdentityPill(
  identity: ChatHeaderIdentityModel,
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
  avatar: (@Composable () -> Unit)? = null,
) {
  Surface(
    onClick = onClick,
    shape = CircleShape,
    color = floatingPillSurfaceColor(MaterialTheme.colorScheme),
    modifier = modifier
      .defaultMinSize(minHeight = 44.dp)
      .semantics { contentDescription = identity.accessibilitySummary }
      .testTag("chat-header-identity"),
  ) {
    Row(modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp),
      horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
      avatar?.invoke()
      Column(
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(1.dp),
      ) {
        Text(
          text = identity.primaryText,
          style = MaterialTheme.typography.titleSmall.copy(fontSize = 15.sp),
          fontWeight = FontWeight.SemiBold,
          color = MaterialTheme.colorScheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        if (!identity.secondaryText.isNullOrBlank()) {
          Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
          ) {
            Text(
              text = identity.secondaryText,
              style = MaterialTheme.typography.labelSmall,
              fontWeight = FontWeight.Medium,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              modifier = Modifier.weight(1f, fill = false),
            )
            Icon(
              painter = painterResource(R.drawable.action_chevron_down),
              contentDescription = null,
              tint = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.size(11.dp),
            )
          }
        }
      }
    }
  }
}

@Composable
internal fun ChatComposerContextDock(
  showsCollar: Boolean,
  chips: @Composable RowScope.() -> Unit,
  composer: @Composable () -> Unit,
  modifier: Modifier = Modifier,
) {
  Column(modifier = modifier.fillMaxWidth()) {
    if (showsCollar) {
      val scroll = rememberScrollState()
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = ROOT_DOCK_HORIZONTAL_PADDING)
          .testTag("chat-context-collar")
          .claimSidebarRightSwipe(scroll.maxValue > 0)
          .horizontalScroll(scroll)
          .padding(vertical = ROOT_DOCK_TOP_PADDING),
        horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.Start),
        verticalAlignment = Alignment.CenterVertically,
        content = chips,
      )
    }
    composer()
  }
}

@Composable
internal fun ChatContextStripBar(
  model: ChatContextStripModel,
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val attentionColors = LocalAttentionColors.current
  val chipColor = when {
    model.needsAttention -> attentionColors.fill
    model.isTaskActive -> MaterialTheme.colorScheme.primaryContainer
    else -> MaterialTheme.colorScheme.surface
  }
  val accentTextColor = when {
    model.needsAttention -> attentionColors.foreground
    model.isTaskActive -> LocalChatColors.current.action
    else -> MaterialTheme.colorScheme.onSurface
  }
  val mutedTextColor = when {
    model.needsAttention -> attentionColors.foreground
    model.isTaskActive -> LocalChatColors.current.action
    else -> MaterialTheme.colorScheme.onSurfaceVariant
  }
  Surface(
    onClick = onClick,
    shape = CircleShape,
    color = chipColor,
    modifier = modifier
      .heightIn(min = 32.dp)
      .semantics { contentDescription = model.summaryText }
      .testTag("chat-context-bar"),
  ) {
    Row(
      modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
      if (model.needsAttention || model.isTaskActive) {
        Box(
          modifier = Modifier
            .size(6.dp)
            .background(
              if (model.needsAttention) attentionColors.foreground else MaterialTheme.colorScheme.primary,
              CircleShape,
            ),
        )
      } else {
        Icon(
          painter = painterResource(if (model.hasProject) R.drawable.action_folder else R.drawable.action_check_circle),
          contentDescription = null,
          tint = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.size(13.dp),
        )
      }
      if (!model.taskText.isNullOrBlank()) {
        Text(
          text = model.taskText,
          style = MaterialTheme.typography.labelMedium,
          fontWeight = FontWeight.Medium,
          color = accentTextColor,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.widthIn(max = 180.dp),
        )
      }
      if (!model.projectTitle.isNullOrBlank()) {
        if (!model.taskText.isNullOrBlank()) {
          Text(
            text = "·",
            style = MaterialTheme.typography.labelMedium,
            color = mutedTextColor,
          )
        }
        Text(
          text = model.projectTitle,
          style = MaterialTheme.typography.labelMedium,
          fontWeight = FontWeight.Medium,
          color = if (model.needsAttention) attentionColors.foreground else MaterialTheme.colorScheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.widthIn(max = if (model.taskText != null) 120.dp else 220.dp),
        )
      }
      if (model.taskText.isNullOrBlank() && !model.environmentTag.isNullOrBlank()) {
        Text(
          text = "·",
          style = MaterialTheme.typography.labelMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
          text = model.environmentTag,
          style = MaterialTheme.typography.labelMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.widthIn(max = 140.dp),
        )
      }
      Icon(
        painter = painterResource(
          if (!model.taskText.isNullOrBlank()) R.drawable.action_chevron_right else R.drawable.action_chevron_down,
        ),
        contentDescription = null,
        tint = mutedTextColor,
        modifier = Modifier.size(12.dp),
      )
    }
  }
}

@Composable
internal fun DraftQuickSetupChips(
  agentAvatar: Bitmap?,
  agentAvatarRef: String,
  agentId: String,
  agentName: String,
  modelLabel: String?,
  projectTitle: String?,
  isZh: Boolean,
  onSelectAgent: () -> Unit,
  onSelectModel: () -> Unit,
  onSelectProject: () -> Unit,
  modifier: Modifier = Modifier,
) {
  Row(
    modifier = modifier.testTag("chat-draft-quick-actions"),
    horizontalArrangement = Arrangement.spacedBy(6.dp),
    verticalAlignment = Alignment.CenterVertically,
  ) {
    Surface(
      onClick = onSelectAgent,
      shape = CircleShape,
      color = MaterialTheme.colorScheme.surface,
      modifier = Modifier.heightIn(min = 32.dp).testTag("chat-welcome-agent"),
    ) {
      Row(
        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        AgentAvatar(agentAvatar, agentAvatarRef, agentId, 16.dp, false, fallbackName = agentName)
        Text(
          text = agentName,
          style = MaterialTheme.typography.labelMedium,
          fontWeight = FontWeight.Medium,
          color = MaterialTheme.colorScheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        Icon(
          painter = painterResource(R.drawable.action_chevron_down),
          contentDescription = null,
          tint = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.size(11.dp),
        )
      }
    }
    Surface(
      onClick = onSelectProject,
      shape = CircleShape,
      color = MaterialTheme.colorScheme.surface,
      modifier = Modifier.heightIn(min = 32.dp).testTag("chat-welcome-project"),
    ) {
      Row(
        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
        horizontalArrangement = Arrangement.spacedBy(5.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Icon(
          painter = painterResource(R.drawable.action_folder),
          contentDescription = null,
          tint = if (projectTitle != null) LocalChatColors.current.action else MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.size(13.dp),
        )
        Text(
          text = projectTitle ?: if (isZh) "关联项目" else "Project",
          style = MaterialTheme.typography.labelMedium,
          fontWeight = FontWeight.Medium,
          color = MaterialTheme.colorScheme.onSurface,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
        Icon(
          painter = painterResource(R.drawable.action_chevron_down),
          contentDescription = null,
          tint = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.size(11.dp),
        )
      }
    }
  }
}
