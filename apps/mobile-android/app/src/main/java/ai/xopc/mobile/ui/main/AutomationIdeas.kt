package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.theme.themedCorners
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp

private data class AutomationIdea(
  val id: String,
  val category: String,
  val titleRes: Int,
  val cadenceRes: Int,
  val summaryRes: Int,
  val promptRes: Int,
  val iconRes: Int,
)

private val automationIdeaCategories = listOf(
  "all" to R.string.automation_examples_cat_all,
  "briefing" to R.string.automation_examples_cat_briefing,
  "project" to R.string.automation_examples_cat_project,
  "reminder" to R.string.automation_examples_cat_reminder,
)

private val automationIdeas = listOf(
  AutomationIdea(
    id = "morning",
    category = "briefing",
    titleRes = R.string.automation_idea_morning,
    cadenceRes = R.string.automation_idea_morning_cadence,
    summaryRes = R.string.automation_idea_morning_summary,
    promptRes = R.string.automation_idea_morning_prompt,
    iconRes = R.drawable.action_clock,
  ),
  AutomationIdea(
    id = "weekly",
    category = "briefing",
    titleRes = R.string.automation_idea_weekly,
    cadenceRes = R.string.automation_idea_weekly_cadence,
    summaryRes = R.string.automation_idea_weekly_summary,
    promptRes = R.string.automation_idea_weekly_prompt,
    iconRes = R.drawable.tab_notes,
  ),
  AutomationIdea(
    id = "project",
    category = "project",
    titleRes = R.string.automation_idea_project,
    cadenceRes = R.string.automation_idea_project_cadence,
    summaryRes = R.string.automation_idea_project_summary,
    promptRes = R.string.automation_idea_project_prompt,
    iconRes = R.drawable.action_folder,
  ),
  AutomationIdea(
    id = "reminder",
    category = "reminder",
    titleRes = R.string.automation_idea_reminder,
    cadenceRes = R.string.automation_idea_reminder_cadence,
    summaryRes = R.string.automation_idea_reminder_summary,
    promptRes = R.string.automation_idea_reminder_prompt,
    iconRes = R.drawable.action_bolt,
  ),
  AutomationIdea(
    id = "health",
    category = "project",
    titleRes = R.string.automation_idea_health,
    cadenceRes = R.string.automation_idea_health_cadence,
    summaryRes = R.string.automation_idea_health_summary,
    promptRes = R.string.automation_idea_health_prompt,
    iconRes = R.drawable.action_check_circle,
  ),
  AutomationIdea(
    id = "evening",
    category = "briefing",
    titleRes = R.string.automation_idea_evening,
    cadenceRes = R.string.automation_idea_evening_cadence,
    summaryRes = R.string.automation_idea_evening_summary,
    promptRes = R.string.automation_idea_evening_prompt,
    iconRes = R.drawable.action_task_list,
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
internal fun AutomationIdeas(
  projectScoped: Boolean = false,
  showIntro: Boolean = false,
  showHeading: Boolean = true,
  onSelect: (String) -> Unit,
) {
  Column(Modifier.fillMaxWidth().testTag("automation-ideas"), verticalArrangement = Arrangement.spacedBy(8.dp)) {
    if (showIntro) {
      Icon(
        painterResource(R.drawable.action_clock),
        null,
        Modifier.align(Alignment.CenterHorizontally).size(28.dp),
        tint = MaterialTheme.colorScheme.onSurfaceVariant,
      )
      AutomationConfigurationWelcome(Modifier.padding(bottom = 12.dp))
    }
    if (showHeading) {
      Text(
        stringResource(R.string.automation_ideas_title),
        Modifier.padding(horizontal = 8.dp),
        style = MaterialTheme.typography.labelLarge,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
      )
    }
    automationIdeas.take(4).forEach { idea ->
      val prompt = stringResource(
        if (projectScoped && idea.id == "project") R.string.automation_idea_current_project_prompt else idea.promptRes,
      )
      AutomationIdeaCard(idea = idea, onClick = { onSelect(prompt) })
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun AutomationExamplesSheet(
  projectScoped: Boolean = false,
  onDismiss: () -> Unit,
  onSelectPrompt: (String) -> Unit,
  onCreateCustom: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  var selectedCategory by rememberSaveable { mutableStateOf("all") }
  val visibleIdeas = automationIdeas.filter { selectedCategory == "all" || it.category == selectedCategory }

  XopcBottomSheet(
    preset = XopcSheetPreset.Large,
    onDismissRequest = onDismiss,
    modifier = Modifier.testTag("automation-examples-sheet"),
  ) {
    Column(modifier = Modifier.fillMaxWidth()) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(start = 20.dp, end = 12.dp, top = 4.dp, bottom = 10.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
          Text(
            text = stringResource(R.string.automation_ideas_title),
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.SemiBold,
            color = scheme.onSurface,
          )
          Text(
            text = stringResource(R.string.automation_examples_subtitle),
            style = MaterialTheme.typography.bodySmall,
            color = scheme.onSurfaceVariant,
          )
        }
        IconButton(
          onClick = onDismiss,
          modifier = Modifier
            .size(34.dp)
            .clip(CircleShape)
            .background(scheme.surfaceContainerHigh)
            .testTag("automation-examples-close"),
        ) {
          ActionIcon(
            R.drawable.action_close,
            contentDescription = stringResource(R.string.assistant_close),
            color = scheme.onSurfaceVariant,
            size = 16.dp,
          )
        }
      }

      Row(
        modifier = Modifier
          .fillMaxWidth()
          .horizontalScroll(rememberScrollState())
          .padding(horizontal = 20.dp, vertical = 2.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        automationIdeaCategories.forEach { (key, labelRes) ->
          val active = selectedCategory == key
          Surface(
            shape = CircleShape,
            color = if (active) scheme.primaryContainer else scheme.surfaceContainerHigh,
            modifier = Modifier
              .clip(CircleShape)
              .clickable(role = Role.RadioButton) { selectedCategory = key }
              .testTag("automation-examples-cat-$key"),
          ) {
            Text(
              text = stringResource(labelRes),
              style = MaterialTheme.typography.labelMedium,
              fontWeight = FontWeight.Medium,
              color = if (active) scheme.onPrimaryContainer else scheme.onSurfaceVariant,
              modifier = Modifier.padding(horizontal = 13.dp, vertical = 7.dp),
            )
          }
        }
      }

      LazyColumn(
        modifier = Modifier
          .fillMaxWidth()
          .weight(1f, fill = false)
          .testTag("automation-ideas"),
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
      ) {
        items(visibleIdeas, key = { it.id }) { idea ->
          val prompt = stringResource(
            if (projectScoped && idea.id == "project") R.string.automation_idea_current_project_prompt else idea.promptRes,
          )
          AutomationIdeaCard(
            idea = idea,
            onClick = {
              onDismiss()
              onSelectPrompt(prompt)
            },
          )
        }
      }

      HorizontalDivider(color = scheme.outlineVariant.copy(alpha = 0.6f))
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = 20.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
      ) {
        Text(
          text = stringResource(R.string.automation_examples_footer_hint),
          style = MaterialTheme.typography.bodySmall,
          color = scheme.onSurfaceVariant,
        )
        TextButton(
          onClick = {
            onDismiss()
            onCreateCustom()
          },
          contentPadding = PaddingValues(horizontal = 8.dp, vertical = 4.dp),
          modifier = Modifier.height(36.dp).testTag("automation-examples-custom"),
        ) {
          Row(
            horizontalArrangement = Arrangement.spacedBy(4.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(
              text = stringResource(R.string.automation_examples_custom_cta),
              style = MaterialTheme.typography.labelLarge,
              fontWeight = FontWeight.SemiBold,
            )
            ActionIcon(
              R.drawable.action_chevron_right,
              color = scheme.primary,
              size = 14.dp,
            )
          }
        }
      }
    }
  }
}

@Composable
private fun AutomationIdeaCard(
  idea: AutomationIdea,
  onClick: () -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  Card(
    onClick = onClick,
    modifier = Modifier
      .fillMaxWidth()
      .testTag("automation-idea-${idea.id}"),
    shape = themedCorners(16),
    colors = CardDefaults.cardColors(containerColor = scheme.surfaceContainerLow),
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 13.dp, vertical = 12.dp),
      horizontalArrangement = Arrangement.spacedBy(12.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Box(
        modifier = Modifier
          .size(40.dp)
          .clip(themedCorners(12))
          .background(scheme.surface),
        contentAlignment = Alignment.Center,
      ) {
        Icon(
          painterResource(idea.iconRes),
          contentDescription = null,
          modifier = Modifier.size(19.dp),
          tint = scheme.primary,
        )
      }
      Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          Text(
            text = stringResource(idea.titleRes),
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.SemiBold,
            color = scheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f, fill = false),
          )
          Surface(
            shape = CircleShape,
            color = scheme.surfaceContainerHigh,
          ) {
            Text(
              text = stringResource(idea.cadenceRes),
              style = MaterialTheme.typography.labelSmall,
              color = scheme.onSurfaceVariant,
              modifier = Modifier.padding(horizontal = 7.dp, vertical = 2.dp),
              maxLines = 1,
            )
          }
        }
        Text(
          text = stringResource(idea.summaryRes),
          style = MaterialTheme.typography.bodySmall,
          color = scheme.onSurfaceVariant,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
      }
      Box(
        modifier = Modifier
          .size(28.dp)
          .clip(CircleShape)
          .background(scheme.primaryContainer),
        contentAlignment = Alignment.Center,
      ) {
        Icon(
          painterResource(R.drawable.action_chevron_right),
          contentDescription = null,
          modifier = Modifier.size(15.dp),
          tint = scheme.onPrimaryContainer,
        )
      }
    }
  }
}
