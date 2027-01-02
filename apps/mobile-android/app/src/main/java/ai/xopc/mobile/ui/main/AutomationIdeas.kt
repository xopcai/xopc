package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.AutomationIdeaItem
import ai.xopc.mobile.gateway.AutomationIdeasController
import ai.xopc.mobile.gateway.AutomationIdeasResponse
import ai.xopc.mobile.gateway.AutomationIdeasUiState
import ai.xopc.mobile.theme.themedCorners
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

internal val LocalAutomationIdeasController = staticCompositionLocalOf<AutomationIdeasController?> { null }

private data class AutomationStarter(
  val id: String,
  @param:StringRes val titleRes: Int,
  @param:StringRes val promptRes: Int,
  @param:DrawableRes val iconRes: Int,
)

private val automationStarters = listOf(
  AutomationStarter(
    id = "morning",
    titleRes = R.string.automation_idea_morning,
    promptRes = R.string.automation_idea_morning_prompt,
    iconRes = R.drawable.action_clock,
  ),
  AutomationStarter(
    id = "weekly",
    titleRes = R.string.automation_idea_weekly,
    promptRes = R.string.automation_idea_weekly_prompt,
    iconRes = R.drawable.action_task_list,
  ),
  AutomationStarter(
    id = "reading",
    titleRes = R.string.automation_idea_reading,
    promptRes = R.string.automation_idea_reading_prompt,
    iconRes = R.drawable.tab_notes,
  ),
)

private val projectAutomationStarters = listOf(
  AutomationStarter(
    id = "project",
    titleRes = R.string.automation_idea_project,
    promptRes = R.string.automation_idea_current_project_prompt,
    iconRes = R.drawable.action_folder,
  ),
  AutomationStarter(
    id = "weekly",
    titleRes = R.string.automation_idea_weekly,
    promptRes = R.string.automation_idea_weekly_prompt,
    iconRes = R.drawable.action_task_list,
  ),
  AutomationStarter(
    id = "morning",
    titleRes = R.string.automation_idea_morning,
    promptRes = R.string.automation_idea_morning_prompt,
    iconRes = R.drawable.action_clock,
  ),
)

@DrawableRes
private fun iconResForIdea(icon: String): Int = when (icon) {
  "sun", "clock", "calendar" -> R.drawable.action_clock
  "list", "shield" -> R.drawable.action_task_list
  "book", "sparkles", "mail" -> R.drawable.tab_notes
  "folder", "code" -> R.drawable.action_folder
  else -> R.drawable.action_clock
}

@Composable
internal fun AutomationConfigurationWelcome(modifier: Modifier = Modifier) {
  Column(
    modifier.fillMaxWidth().padding(horizontal = 24.dp),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Text(
      stringResource(R.string.automation_setup_heading),
      style = MaterialTheme.typography.headlineSmall,
      textAlign = TextAlign.Center,
    )
    Text(
      stringResource(R.string.automation_setup_hint),
      color = MaterialTheme.colorScheme.onSurfaceVariant,
      style = MaterialTheme.typography.bodyMedium,
      textAlign = TextAlign.Center,
    )
  }
}

@Composable
internal fun AutomationStarterSection(
  projectScoped: Boolean = false,
  projectId: String? = null,
  onSelect: (String) -> Unit,
  modifier: Modifier = Modifier,
) {
  val scheme = MaterialTheme.colorScheme
  val controller = LocalAutomationIdeasController.current
  val config = LocalConfiguration.current
  val localeTag = config.locales[0]?.toLanguageTag() ?: "zh"
  val isZh = localeTag.lowercase().startsWith("zh")
  val ideasState by (controller?.state?.collectAsState() ?: remember { mutableStateOf(AutomationIdeasUiState()) })

  var batchIndex by remember(projectId) { mutableIntStateOf(0) }
  var quickEnableIdea by remember { mutableStateOf<AutomationIdeaItem?>(null) }
  var storeDialogOpen by remember { mutableStateOf(false) }

  LaunchedEffect(controller, localeTag, projectId) {
    controller?.load(locale = localeTag, projectId = projectId)
  }

  val liveResponse = ideasState.response
  val liveDisplayed = remember(liveResponse, ideasState.dismissedIds, batchIndex) {
    if (liveResponse == null) null
    else {
      val actionable = liveResponse.catalog.filter {
        it.id !in ideasState.dismissedIds && it.activationMode != "connect_capability"
      }
      val pool = if (actionable.isNotEmpty()) actionable else liveResponse.catalog.filter { it.id !in ideasState.dismissedIds }
      val pageSize = 3
      if (batchIndex == 0) {
        val featured = liveResponse.featured.filter { it.id !in ideasState.dismissedIds }
        if (featured.isNotEmpty()) {
          val seen = featured.map { it.id }.toSet()
          (featured + pool.filter { it.id !in seen }).take(pageSize)
        } else pool.take(pageSize)
      } else if (pool.size <= pageSize) {
        pool
      } else {
        val start = (batchIndex * pageSize) % pool.size
        List(pageSize) { offset -> pool[(start + offset) % pool.size] }
      }
    }
  }

  val hasMore = liveResponse != null && liveResponse.catalog.size > 3

  Column(
    modifier = modifier
      .fillMaxWidth()
      .padding(top = 8.dp)
      .testTag("automation-ideas"),
    verticalArrangement = Arrangement.spacedBy(9.dp),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 2.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Text(
        text = stringResource(R.string.automation_ideas_title),
        style = MaterialTheme.typography.labelLarge,
        fontWeight = FontWeight.Medium,
        color = scheme.onSurfaceVariant,
        modifier = Modifier.weight(1f),
      )
      if (hasMore) {
        Text(
          text = if (isZh) "换一批" else "Rotate",
          style = MaterialTheme.typography.labelMedium,
          color = scheme.onSurfaceVariant,
          modifier = Modifier
            .clip(CircleShape)
            .clickable { batchIndex++ }
            .padding(horizontal = 8.dp, vertical = 4.dp)
            .testTag("automation-ideas-rotate"),
        )
        Text(
          text = if (isZh) "更多灵感" else "More",
          style = MaterialTheme.typography.labelMedium,
          fontWeight = FontWeight.SemiBold,
          color = scheme.primary,
          modifier = Modifier
            .clip(CircleShape)
            .clickable { storeDialogOpen = true }
            .padding(horizontal = 8.dp, vertical = 4.dp)
            .testTag("automation-ideas-more"),
        )
      }
    }

    if (liveDisplayed != null && liveDisplayed.isNotEmpty()) {
      liveDisplayed.forEach { idea ->
        AutomationLiveIdeaCard(
          idea = idea,
          isZh = isZh,
          onClick = {
            if (controller != null && idea.activationMode == "quick_create" && idea.draft != null) {
              quickEnableIdea = idea
            } else {
              onSelect(idea.prompt)
            }
          },
          onDismiss = { controller?.submitFeedback(idea, "dismiss") },
          onSnooze = { controller?.submitFeedback(idea, "snooze") },
          onCustomizeInChat = { onSelect(idea.prompt) },
        )
      }
    } else {
      val starters = if (projectScoped) projectAutomationStarters else automationStarters
      starters.forEach { starter ->
        val prompt = stringResource(starter.promptRes)
        AutomationStarterCard(
          starter = starter,
          onClick = { onSelect(prompt) },
        )
      }
    }
  }

  val activeQuickIdea = quickEnableIdea
  if (activeQuickIdea != null && controller != null) {
    AutomationIdeaQuickEnableDialog(
      idea = activeQuickIdea,
      isZh = isZh,
      controller = controller,
      projectId = projectId,
      onDismiss = { quickEnableIdea = null },
      onCustomizeInChat = { prompt ->
        quickEnableIdea = null
        onSelect(prompt)
      },
      onActivated = {
        quickEnableIdea = null
        controller.load(locale = localeTag, projectId = projectId, forceRefresh = false)
      },
    )
  }

  if (storeDialogOpen && liveResponse != null && controller != null) {
    AutomationIdeasStoreDialog(
      response = liveResponse,
      dismissedIds = ideasState.dismissedIds,
      refreshing = ideasState.refreshing,
      isZh = isZh,
      onDismiss = { storeDialogOpen = false },
      onRefresh = { controller.load(locale = localeTag, projectId = projectId, forceRefresh = true) },
      onHideIdea = { controller.submitFeedback(it, "dismiss") },
      onSelectIdea = { idea ->
        storeDialogOpen = false
        if (idea.activationMode == "quick_create" && idea.draft != null) {
          quickEnableIdea = idea
        } else {
          onSelect(idea.prompt)
        }
      },
    )
  }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun AutomationLiveIdeaCard(
  idea: AutomationIdeaItem,
  isZh: Boolean,
  onClick: () -> Unit,
  onDismiss: () -> Unit = {},
  onSnooze: () -> Unit = {},
  onCustomizeInChat: () -> Unit = {},
) {
  val scheme = MaterialTheme.colorScheme
  val dashColor = if (idea.isPersonalized) scheme.primary.copy(alpha = 0.45f) else scheme.outlineVariant
  val shape = themedCorners(18)
  val subtitle = idea.reason?.takeIf { it.isNotBlank() } ?: idea.cadenceLabel.takeIf { it.isNotBlank() }
  var menuOpen by remember { mutableStateOf(false) }
  Box(
    modifier = Modifier
      .fillMaxWidth()
      .clip(shape)
      .drawBehind {
        val strokeWidth = 1.3.dp.toPx()
        val radius = 18.dp.toPx()
        drawRoundRect(
          color = dashColor,
          cornerRadius = CornerRadius(radius, radius),
          style = Stroke(
            width = strokeWidth,
            pathEffect = PathEffect.dashPathEffect(floatArrayOf(12f, 9f), 0f),
          ),
        )
      }
      .combinedClickable(
        role = Role.Button,
        onClick = onClick,
        onLongClick = { menuOpen = true },
      )
      .testTag("automation-idea-${idea.id}")
      .padding(horizontal = 15.dp, vertical = 12.dp),
  ) {
    DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
      DropdownMenuItem(
        text = { Text(if (isZh) "和 Ada 聊着改" else "Customize in chat") },
        onClick = {
          menuOpen = false
          onCustomizeInChat()
        },
      )
      DropdownMenuItem(
        text = { Text(if (isZh) "稍后再看 (7 天)" else "Snooze 7 days") },
        onClick = {
          menuOpen = false
          onSnooze()
        },
      )
      DropdownMenuItem(
        text = { Text(if (isZh) "不感兴趣" else "Hide idea", color = scheme.error) },
        onClick = {
          menuOpen = false
          onDismiss()
        },
      )
    }
    Row(
      modifier = Modifier.fillMaxWidth(),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Icon(
        painter = painterResource(iconResForIdea(idea.icon)),
        contentDescription = null,
        tint = scheme.primary,
        modifier = Modifier.size(18.dp),
      )
      Column(
        modifier = Modifier.weight(1f),
        verticalArrangement = Arrangement.spacedBy(2.dp),
      ) {
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Text(
            text = idea.title,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.Medium,
            color = scheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
          )
          if (idea.isPersonalized) {
            Box(
              modifier = Modifier
                .clip(CircleShape)
                .background(scheme.primary.copy(alpha = 0.12f))
                .padding(horizontal = 6.dp, vertical = 1.dp),
            ) {
              Text(
                text = if (isZh) "推荐" else "For you",
                style = MaterialTheme.typography.labelSmall,
                color = scheme.primary,
              )
            }
          }
        }
        if (subtitle != null) {
          Text(
            text = subtitle,
            style = MaterialTheme.typography.bodySmall,
            color = scheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
      Icon(
        painter = painterResource(R.drawable.action_add),
        contentDescription = null,
        tint = if (idea.activationMode == "quick_create" && idea.draft != null) scheme.primary else scheme.onSurfaceVariant,
        modifier = Modifier.size(18.dp),
      )
    }
  }
}

@Composable
private fun AutomationStarterCard(
  starter: AutomationStarter,
  onClick: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val dashColor = scheme.outlineVariant
  val shape = themedCorners(18)
  Box(
    modifier = Modifier
      .fillMaxWidth()
      .clip(shape)
      .drawBehind {
        val strokeWidth = 1.3.dp.toPx()
        val radius = 18.dp.toPx()
        drawRoundRect(
          color = dashColor,
          cornerRadius = CornerRadius(radius, radius),
          style = Stroke(
            width = strokeWidth,
            pathEffect = PathEffect.dashPathEffect(floatArrayOf(12f, 9f), 0f),
          ),
        )
      }
      .clickable(role = Role.Button, onClick = onClick)
      .testTag("automation-idea-${starter.id}")
      .padding(horizontal = 15.dp, vertical = 13.dp),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth(),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Icon(
        painter = painterResource(starter.iconRes),
        contentDescription = null,
        tint = scheme.primary,
        modifier = Modifier.size(18.dp),
      )
      Text(
        text = stringResource(starter.titleRes),
        style = MaterialTheme.typography.bodyMedium,
        fontWeight = FontWeight.Medium,
        color = scheme.onSurface,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.weight(1f),
      )
      Icon(
        painter = painterResource(R.drawable.action_add),
        contentDescription = null,
        tint = scheme.onSurfaceVariant,
        modifier = Modifier.size(18.dp),
      )
    }
  }
}

@Composable
private fun AutomationIdeaQuickEnableDialog(
  idea: AutomationIdeaItem,
  isZh: Boolean,
  controller: AutomationIdeasController,
  projectId: String?,
  onDismiss: () -> Unit,
  onCustomizeInChat: (String) -> Unit,
  onActivated: () -> Unit,
) {
  var name by remember(idea.id) { mutableStateOf(idea.draft?.name ?: idea.title) }
  var cron by remember(idea.id) { mutableStateOf(idea.draft?.cron ?: "30 8 * * *") }
  var instruction by remember(idea.id) { mutableStateOf(idea.draft?.instruction ?: idea.prompt) }
  var submitting by remember { mutableStateOf(false) }
  var errorText by remember { mutableStateOf<String?>(null) }

  AlertDialog(
    onDismissRequest = { if (!submitting) onDismiss() },
    title = { Text(if (isZh) "快速开启定时任务" else "Quick enable automation") },
    text = {
      Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        if (!idea.reason.isNullOrBlank()) {
          Text(
            text = idea.reason,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.primary,
          )
        }
        OutlinedTextField(
          value = name,
          onValueChange = { name = it },
          label = { Text(if (isZh) "任务名称" else "Name") },
          singleLine = true,
          modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
          value = cron,
          onValueChange = { cron = it },
          label = { Text(if (isZh) "执行计划 (Cron)" else "Schedule (Cron)") },
          supportingText = idea.draft?.cadenceLabel?.takeIf { it.isNotBlank() }?.let { cadence ->
            { Text(cadence) }
          },
          singleLine = true,
          modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
          value = instruction,
          onValueChange = { instruction = it },
          label = { Text(if (isZh) "执行指令" else "Instruction") },
          minLines = 3,
          maxLines = 5,
          modifier = Modifier.fillMaxWidth(),
        )
        if (errorText != null) {
          Text(
            text = errorText!!,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.error,
          )
        }
        TextButton(
          onClick = { onCustomizeInChat(idea.prompt) },
          enabled = !submitting,
        ) {
          Text(if (isZh) "和 Ada 聊着改" else "Customize in chat")
        }
      }
    },
    confirmButton = {
      Button(
        enabled = !submitting && name.isNotBlank() && cron.isNotBlank() && instruction.isNotBlank(),
        onClick = {
          submitting = true
          errorText = null
          controller.activate(
            idea = idea,
            name = name.trim(),
            cron = cron.trim(),
            instruction = instruction.trim(),
            projectId = projectId,
          ) { ok, err ->
            submitting = false
            if (ok) onActivated()
            else errorText = err ?: (if (isZh) "启用失败，请检查 Cron 表达式" else "Failed to enable")
          }
        },
      ) {
        if (submitting) {
          CircularProgressIndicator(modifier = Modifier.size(16.dp), strokeWidth = 2.dp)
          Spacer(Modifier.width(8.dp))
        }
        Text(if (isZh) "立即开启" else "Enable")
      }
    },
    dismissButton = {
      TextButton(onClick = onDismiss, enabled = !submitting) {
        Text(if (isZh) "取消" else "Cancel")
      }
    },
  )
}

@Composable
private fun AutomationIdeasStoreDialog(
  response: AutomationIdeasResponse,
  dismissedIds: Set<String>,
  refreshing: Boolean,
  isZh: Boolean,
  onDismiss: () -> Unit,
  onRefresh: () -> Unit,
  onHideIdea: (AutomationIdeaItem) -> Unit,
  onSelectIdea: (AutomationIdeaItem) -> Unit,
) {
  var selectedCategory by remember { mutableStateOf("all") }
  var searchQuery by remember { mutableStateOf("") }

  val filtered = remember(response.catalog, dismissedIds, selectedCategory, searchQuery) {
    val q = searchQuery.trim().lowercase()
    response.catalog.filter { item ->
      if (item.id in dismissedIds) false
      else if (selectedCategory != "all" && item.category != selectedCategory) false
      else if (q.isEmpty()) true
      else item.title.lowercase().contains(q) || item.summary.lowercase().contains(q) || (item.reason?.lowercase()?.contains(q) == true)
    }
  }

  AlertDialog(
    onDismissRequest = onDismiss,
    title = {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Text(
          text = if (isZh) "自动化灵感" else "Automation Ideas",
          modifier = Modifier.weight(1f),
        )
        TextButton(onClick = onRefresh, enabled = !refreshing) {
          Text(if (isZh) "刷新" else "Refresh")
        }
      }
    },
    text = {
      Column(
        modifier = Modifier.fillMaxWidth().heightIn(max = 460.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        OutlinedTextField(
          value = searchQuery,
          onValueChange = { searchQuery = it },
          placeholder = { Text(if (isZh) "搜索灵感场景…" else "Search ideas…") },
          singleLine = true,
          modifier = Modifier.fillMaxWidth(),
        )
        Row(
          modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          FilterChip(
            selected = selectedCategory == "all",
            onClick = { selectedCategory = "all" },
            label = { Text(if (isZh) "全部" else "All") },
          )
          response.categories.forEach { cat ->
            FilterChip(
              selected = selectedCategory == cat.id,
              onClick = { selectedCategory = cat.id },
              label = { Text("${cat.label} (${cat.count})") },
            )
          }
        }
        LazyColumn(
          modifier = Modifier.weight(1f, fill = false),
          verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          items(filtered, key = { it.id }) { item ->
            Surface(
              shape = themedCorners(14),
              tonalElevation = 1.dp,
              modifier = Modifier.fillMaxWidth(),
            ) {
              Column(
                modifier = Modifier.padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
              ) {
                Row(
                  verticalAlignment = Alignment.CenterVertically,
                  horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                  Icon(
                    painter = painterResource(iconResForIdea(item.icon)),
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(16.dp),
                  )
                  Text(
                    text = item.title,
                    style = MaterialTheme.typography.titleSmall,
                    modifier = Modifier.weight(1f),
                  )
                }
                Text(
                  text = item.summary,
                  style = MaterialTheme.typography.bodySmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                  maxLines = 2,
                  overflow = TextOverflow.Ellipsis,
                )
                if (!item.reason.isNullOrBlank()) {
                  Text(
                    text = item.reason,
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.primary,
                  )
                }
                Row(
                  modifier = Modifier.fillMaxWidth(),
                  verticalAlignment = Alignment.CenterVertically,
                ) {
                  val missingCaps = item.requiredCapabilities.filter { !it.connected }
                  Text(
                    text = if (missingCaps.isNotEmpty()) {
                      (if (isZh) "需要：" else "Requires: ") + missingCaps.joinToString(" / ") { it.label }
                    } else item.cadenceLabel,
                    style = MaterialTheme.typography.labelSmall,
                    color = if (missingCaps.isNotEmpty()) MaterialTheme.colorScheme.tertiary else MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.weight(1f),
                  )
                  TextButton(onClick = { onHideIdea(item) }) {
                    Text(if (isZh) "隐藏" else "Hide")
                  }
                  OutlinedButton(onClick = { onSelectIdea(item) }) {
                    Text(
                      when {
                        item.activationMode == "connect_capability" -> if (isZh) "去配置" else "Setup"
                        item.activationMode == "quick_create" && item.draft != null -> if (isZh) "启用" else "Enable"
                        else -> if (isZh) "定制" else "Customize"
                      },
                    )
                  }
                }
              }
            }
          }
        }
      }
    },
    confirmButton = {
      TextButton(onClick = onDismiss) {
        Text(if (isZh) "关闭" else "Close")
      }
    },
  )
}
