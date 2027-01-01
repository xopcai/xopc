package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.theme.themedCorners
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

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
  onSelect: (String) -> Unit,
  modifier: Modifier = Modifier,
) {
  val scheme = MaterialTheme.colorScheme
  val starters = if (projectScoped) projectAutomationStarters else automationStarters
  Column(
    modifier = modifier
      .fillMaxWidth()
      .padding(top = 8.dp)
      .testTag("automation-ideas"),
    verticalArrangement = Arrangement.spacedBy(9.dp),
  ) {
    Text(
      text = stringResource(R.string.automation_ideas_title),
      style = MaterialTheme.typography.labelLarge,
      fontWeight = FontWeight.Medium,
      color = scheme.onSurfaceVariant,
      modifier = Modifier.padding(start = 2.dp),
    )
    starters.forEach { starter ->
      val prompt = stringResource(starter.promptRes)
      AutomationStarterCard(
        starter = starter,
        onClick = { onSelect(prompt) },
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
