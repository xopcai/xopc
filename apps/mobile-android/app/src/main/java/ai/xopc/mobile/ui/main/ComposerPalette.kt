package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.ComposerPaletteItem
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.clickable
import androidx.compose.ui.Alignment
import androidx.compose.ui.platform.LocalView
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException

internal data class ComposerSlashToken(val start: Int, val caret: Int, val query: String)

internal fun composerSlashToken(value: TextFieldValue): ComposerSlashToken? {
  val caret = value.selection.end
  if (!value.selection.collapsed || value.composition != null || caret == 0 || caret > value.text.length) return null
  val start = value.text.lastIndexOf('/', caret - 1)
  if (start < 0) return null
  if (start > 0 && !value.text[start - 1].isWhitespace()) return null
  val query = value.text.substring(start + 1, caret)
  if (query.any(Char::isWhitespace) || query.startsWith("skill:")) return null
  return ComposerSlashToken(start, caret, query)
}

internal fun isSkillCatalogConfigReloadSection(section: String?): Boolean {
  val normalized = section?.trim().orEmpty()
  return normalized.isEmpty() ||
    normalized == "skills" ||
    normalized == "agents" ||
    normalized == "extensions" ||
    normalized == "full"
}

@Composable
internal fun ComposerPaletteSuggestions(value: TextFieldValue, focused: Boolean, gatewayId: String?,
  locale: String, load: suspend (String) -> List<ComposerPaletteItem>, onChange: (TextFieldValue) -> Unit,
  skillsRevision: Int = 0) {
  var dismissed by remember(gatewayId) { mutableStateOf<Pair<String, Int>?>(null) }
  val rawToken = if (focused) composerSlashToken(value) else null
  val token = rawToken?.takeUnless { dismissed == (value.text to value.selection.end) }
  var catalog by remember(gatewayId, locale) { mutableStateOf<List<ComposerPaletteItem>?>(null) }
  var cacheUntil by remember(gatewayId, locale) { mutableLongStateOf(0L) }
  var loadedRevision by remember(gatewayId, locale) { mutableIntStateOf(-1) }
  LaunchedEffect(gatewayId, locale, skillsRevision, token != null) {
    if (gatewayId == null || token == null) return@LaunchedEffect
    if (catalog != null && loadedRevision == skillsRevision && System.currentTimeMillis() < cacheUntil) return@LaunchedEffect
    try {
      catalog = load(locale)
      loadedRevision = skillsRevision
      cacheUntil = System.currentTimeMillis() + 60_000L
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      // Leave the current draft editable and allow another slash to retry.
    }
  }
  val suggestions = remember(catalog, token?.query, token?.start == 0) {
    if (token == null) return@remember emptyList()
    catalog.orEmpty()
      .mapNotNull { item ->
        if (!item.skill && token.start != 0) return@mapNotNull null
        val rank = item.rank(token.query)
        if (rank >= 0) item to rank else null
      }
      .sortedBy { it.second }
      .take(12)
      .map { it.first }
  }
  val motionAllowed = rememberMotionAllowed()
  val view = LocalView.current
  var lastToken by remember { mutableStateOf<ComposerSlashToken?>(null) }
  var lastSuggestions by remember { mutableStateOf<List<ComposerPaletteItem>>(emptyList()) }
  SideEffect {
    if (token != null && suggestions.isNotEmpty()) {
      lastToken = token
      lastSuggestions = suggestions
    }
  }
  AnimatedVisibility(
    visible = token != null && suggestions.isNotEmpty(),
    enter = xopcExpandPanelEnter(motionAllowed, Alignment.Bottom),
    exit = xopcExpandPanelExit(motionAllowed, Alignment.Bottom),
    label = "composer-palette-suggestions",
  ) {
    val activeToken = token ?: lastToken ?: return@AnimatedVisibility
    val shownSuggestions = if (suggestions.isNotEmpty()) suggestions else lastSuggestions
    if (shownSuggestions.isEmpty()) return@AnimatedVisibility
    Surface(
      modifier = Modifier.fillMaxWidth().padding(bottom = 6.dp),
      shape = MaterialTheme.shapes.medium,
      color = MaterialTheme.colorScheme.surfaceContainerHigh,
    ) {
      Column(Modifier.fillMaxWidth().heightIn(max = 180.dp).verticalScroll(rememberScrollState())) {
        shownSuggestions.forEach { item ->
          Column(
            modifier = Modifier.fillMaxWidth()
              .clickable(enabled = token != null) {
                val current = token ?: return@clickable
                if (current.start !in 0..current.caret || current.caret > value.text.length) return@clickable
                XopcHaptics.selection(view)
                val text = value.text.replaceRange(current.start, current.caret, item.insertion)
                val nextCaret = current.start + item.insertion.length
                dismissed = if (item.insertion.endsWith(" ")) null else (text to nextCaret)
                onChange(TextFieldValue(text, TextRange(nextCaret)))
              }
              .padding(horizontal = 14.dp, vertical = 10.dp)
              .testTag("composer-palette-${item.id}"),
            verticalArrangement = Arrangement.spacedBy(2.dp),
          ) {
            Text(item.title, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold,
              color = MaterialTheme.colorScheme.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (item.description.isNotBlank()) {
              Text(item.description, style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
          }
        }
      }
    }
  }
}
