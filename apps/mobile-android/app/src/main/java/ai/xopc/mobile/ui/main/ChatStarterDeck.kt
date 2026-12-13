package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ChatStarterBackgroundAction
import ai.xopc.mobile.gateway.ChatStarterCard
import ai.xopc.mobile.gateway.ChatStarterCitation
import ai.xopc.mobile.gateway.ChatStarterContextBinding
import ai.xopc.mobile.gateway.ChatStarterGreeting
import ai.xopc.mobile.gateway.ChatStarterScope
import ai.xopc.mobile.gateway.ChatStartersRepository
import ai.xopc.mobile.gateway.GatewaySession
import ai.xopc.mobile.gateway.StarterFeedbackAction
import ai.xopc.mobile.gateway.filterActiveStarterCards
import ai.xopc.mobile.gateway.findCitationAnchorRanges
import ai.xopc.mobile.gateway.formatStarterGreeting
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalStatusColors
import ai.xopc.mobile.theme.themedCorners
import android.content.Context
import androidx.annotation.DrawableRes
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal enum class ChatStarterDeckMode {
  COLLAPSED,
  EXPANDED,
  FOCUSED,
}

internal data class ChatStartersUiState(
  val scopeKey: String = "",
  val gatewayId: String? = null,
  val projectId: String? = null,
  val greeting: ChatStarterGreeting = ChatStarterGreeting(),
  val scope: ChatStarterScope = ChatStarterScope(),
  val cards: List<ChatStarterCard> = emptyList(),
  val mode: ChatStarterDeckMode = ChatStarterDeckMode.COLLAPSED,
  val focusedCard: ChatStarterCard? = null,
  val focusedContextBinding: ChatStarterContextBinding? = null,
  val refreshing: Boolean = false,
  val busyCardIds: Set<String> = emptySet(),
  val loadedOnce: Boolean = false,
)

internal class ChatStartersController(
  context: Context,
  session: GatewaySession,
  private val scope: CoroutineScope,
) {
  private val repository = ChatStartersRepository(context, session)
  private val mutableState = MutableStateFlow(ChatStartersUiState())
  val state = mutableState.asStateFlow()

  private val sessionDismissedByScope = HashMap<String, MutableSet<String>>()
  private var refreshJob: Job? = null
  private var currentScopeKey: String = ""

  fun reset() {
    refreshJob?.cancel()
    refreshJob = null
    currentScopeKey = ""
    sessionDismissedByScope.clear()
    mutableState.value = ChatStartersUiState()
  }

  fun clearGateway(gatewayId: String) {
    if (mutableState.value.gatewayId == gatewayId) {
      reset()
    }
    scope.launch(Dispatchers.IO) {
      runCatching { repository.clearGateway(gatewayId) }
    }
  }

  fun clearCachedSnapshots() {
    repository.clearAllSnapshots()
    mutableState.value = mutableState.value.copy(loadedOnce = false)
  }

  fun hasCachedSnapshots(): Boolean = repository.hasCachedSnapshots()

  fun ensureLoaded(
    gatewayId: String,
    locale: String,
    projectId: String?,
    forceRefresh: Boolean = false,
  ) {
    val cleanProject = projectId?.trim()?.takeIf(String::isNotEmpty)
    val scopeKey = buildScopeKey(gatewayId, cleanProject, locale)
    val scopeChanged = scopeKey != currentScopeKey
    if (!scopeChanged && !forceRefresh && mutableState.value.loadedOnce) {
      return
    }
    currentScopeKey = scopeKey

    if (scopeChanged) {
      refreshJob?.cancel()
      val dismissed = sessionDismissedByScope[scopeKey].orEmpty()
      val cached = runCatching {
        repository.readCached(gatewayId, cleanProject, sessionDismissedIds = dismissed)
      }.getOrNull()
      mutableState.value = ChatStartersUiState(
        scopeKey = scopeKey,
        gatewayId = gatewayId,
        projectId = cleanProject,
        greeting = cached?.greeting ?: mutableState.value.greeting,
        scope = cached?.scope ?: ChatStarterScope(
          kind = if (cleanProject != null) "project" else "global",
          projectId = cleanProject,
        ),
        cards = cached?.cards.orEmpty(),
        mode = ChatStarterDeckMode.COLLAPSED,
        focusedCard = null,
        focusedContextBinding = null,
        refreshing = true,
        loadedOnce = cached != null,
      )
    } else {
      mutableState.update { it.copy(refreshing = true) }
    }

    refreshJob?.cancel()
    refreshJob = scope.launch {
      try {
        val dismissed = sessionDismissedByScope[scopeKey].orEmpty()
        val fetched = withContext(Dispatchers.IO) {
          repository.fetch(
            gatewayId = gatewayId,
            locale = locale,
            projectId = cleanProject,
            sessionDismissedIds = dismissed,
          )
        }
        if (currentScopeKey != scopeKey) return@launch
        val latestDismissed = sessionDismissedByScope[scopeKey].orEmpty()
        val activeCards = filterActiveStarterCards(
          cards = fetched.cards,
          dismissedIds = latestDismissed + repository.dismissedReadinessIds(gatewayId),
        )
        mutableState.update { state ->
          val nextFocused = state.focusedCard?.takeIf { focused -> activeCards.any { it.id == focused.id } }
          val nextMode = when {
            activeCards.isEmpty() -> ChatStarterDeckMode.COLLAPSED
            state.mode == ChatStarterDeckMode.FOCUSED && nextFocused == null -> ChatStarterDeckMode.EXPANDED
            else -> state.mode
          }
          state.copy(
            greeting = fetched.greeting,
            scope = fetched.scope,
            cards = activeCards,
            mode = nextMode,
            focusedCard = nextFocused,
            focusedContextBinding = if (nextFocused == null) null else state.focusedContextBinding,
            refreshing = false,
            loadedOnce = true,
          )
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        if (currentScopeKey == scopeKey) {
          mutableState.update { it.copy(refreshing = false, loadedOnce = true) }
        }
      }
    }
  }

  fun expand() {
    mutableState.update { state ->
      if (state.cards.isEmpty()) state
      else state.copy(mode = ChatStarterDeckMode.EXPANDED, focusedCard = null, focusedContextBinding = null)
    }
  }

  fun collapse() {
    mutableState.update { state ->
      state.copy(mode = ChatStarterDeckMode.COLLAPSED, focusedCard = null, focusedContextBinding = null)
    }
  }

  fun focusCard(card: ChatStarterCard) {
    mutableState.update { state ->
      state.copy(
        mode = ChatStarterDeckMode.FOCUSED,
        focusedCard = card,
        focusedContextBinding = card.contextBinding,
      )
    }
  }

  fun returnToExpanded() {
    mutableState.update { state ->
      val nextMode = if (state.cards.isNotEmpty()) ChatStarterDeckMode.EXPANDED else ChatStarterDeckMode.COLLAPSED
      state.copy(mode = nextMode, focusedCard = null, focusedContextBinding = null)
    }
  }

  fun clearFocusedContextBinding() {
    mutableState.update { it.copy(focusedContextBinding = null) }
  }

  fun dismissWithFeedback(
    gatewayId: String,
    card: ChatStarterCard,
    action: StarterFeedbackAction,
  ) {
    removeCardOptimistically(card)
    scope.launch(Dispatchers.IO) {
      runCatching { repository.recordFeedback(gatewayId, card, action) }
    }
  }

  fun onSentFromFocusedCard(gatewayId: String?) {
    val current = mutableState.value
    val card = current.focusedCard ?: return
    if (current.mode != ChatStarterDeckMode.FOCUSED) return
    removeCardOptimistically(card)
    mutableState.update {
      it.copy(mode = ChatStarterDeckMode.COLLAPSED, focusedCard = null, focusedContextBinding = null)
    }
    if (!gatewayId.isNullOrBlank()) {
      scope.launch(Dispatchers.IO) {
        runCatching { repository.recordFeedback(gatewayId, card, StarterFeedbackAction.DISCUSSED) }
      }
    }
  }

  fun runBackgroundAction(
    gatewayId: String,
    card: ChatStarterCard,
    action: ChatStarterBackgroundAction,
    onResult: (Boolean) -> Unit,
  ) {
    mutableState.update { it.copy(busyCardIds = it.busyCardIds + card.id) }
    scope.launch {
      val succeeded = try {
        withContext(Dispatchers.IO) {
          repository.executeBackgroundAction(gatewayId, action)
        }
        true
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        false
      }
      mutableState.update { it.copy(busyCardIds = it.busyCardIds - card.id) }
      if (succeeded) {
        removeCardOptimistically(card)
      }
      onResult(succeeded)
    }
  }

  private fun removeCardOptimistically(card: ChatStarterCard) {
    val key = currentScopeKey
    if (key.isNotEmpty()) {
      val set = sessionDismissedByScope.getOrPut(key) { LinkedHashSet() }
      set.add(card.id)
      card.feedbackTarget?.targetId?.takeIf { card.feedbackTarget.kind == "readiness_idea" }?.let(set::add)
    }
    mutableState.update { state ->
      val remaining = state.cards.filterNot { it.id == card.id }
      val nextFocused = state.focusedCard?.takeIf { it.id != card.id }
      val nextMode = when {
        remaining.isEmpty() -> ChatStarterDeckMode.COLLAPSED
        state.mode == ChatStarterDeckMode.FOCUSED && nextFocused == null -> ChatStarterDeckMode.EXPANDED
        else -> state.mode
      }
      state.copy(
        cards = remaining,
        mode = nextMode,
        focusedCard = nextFocused,
        focusedContextBinding = if (nextFocused == null) null else state.focusedContextBinding,
      )
    }
  }

  private fun buildScopeKey(gatewayId: String, projectId: String?, locale: String): String =
    "$gatewayId:${projectId ?: "__global__"}:$locale"
}

internal val LocalChatStartersController = staticCompositionLocalOf<ChatStartersController?> { null }

/** State 0: Centered personalized greeting + optional collapsed teaser stack on empty new chat. */
@Composable
internal fun ChatStarterWelcomeView(
  viewportHeight: Dp,
  state: ChatStartersUiState,
  isZh: Boolean,
  projectTitle: String?,
  composerHasText: Boolean,
  composerFocused: Boolean,
  onExpandDeck: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val motionAllowed = rememberMotionAllowed()
  val haptics = LocalHapticFeedback.current
  val greetingPair = remember(state.greeting.callName, state.greeting.timezone, isZh) {
    formatStarterGreeting(state.greeting.callName, state.greeting.timezone, isZh)
  }
  val resolvedProject = state.scope.projectName?.takeIf(String::isNotBlank)
    ?: projectTitle?.takeIf(String::isNotBlank)
  val showCollapsedStack = state.cards.isNotEmpty() && !composerHasText && !composerFocused

  Column(
    modifier = modifier
      .fillMaxWidth()
      .verticalScroll(rememberScrollState())
      .heightIn(min = viewportHeight)
      .padding(
        start = 4.dp,
        end = 4.dp,
        top = if (viewportHeight < 620.dp) 16.dp else 28.dp,
        bottom = 24.dp,
      )
      .testTag("assistant-welcome"),
    horizontalAlignment = Alignment.CenterHorizontally,
    verticalArrangement = Arrangement.spacedBy(20.dp, Alignment.CenterVertically),
  ) {
    Column(
      horizontalAlignment = Alignment.CenterHorizontally,
      verticalArrangement = Arrangement.spacedBy(6.dp),
      modifier = Modifier.padding(horizontal = 12.dp),
    ) {
      if (!resolvedProject.isNullOrBlank()) {
        Surface(
          shape = CircleShape,
          color = MaterialTheme.colorScheme.surfaceContainerLow,
        ) {
          Row(
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(5.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            ActionIcon(
              resource = R.drawable.action_folder,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              size = 13.dp,
            )
            Text(
              text = resolvedProject,
              style = MaterialTheme.typography.labelMedium,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }
        Spacer(Modifier.height(4.dp))
      }

      Text(
        text = greetingPair.first,
        fontSize = 26.sp,
        lineHeight = 34.sp,
        fontWeight = FontWeight.Medium,
        color = MaterialTheme.colorScheme.onBackground,
        textAlign = TextAlign.Center,
        modifier = Modifier.testTag("starter-welcome-headline"),
      )
      Text(
        text = greetingPair.second,
        style = MaterialTheme.typography.bodyMedium,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        textAlign = TextAlign.Center,
        modifier = Modifier.testTag("starter-welcome-subtitle"),
      )
    }

    AnimatedVisibility(
      visible = showCollapsedStack,
      enter = fadeIn(
        tween(
          durationMillis = xopcMotionDuration(XopcMotionTokens.StandardMs, motionAllowed),
          easing = XopcMotionTokens.StandardEasing,
        ),
      ) + scaleIn(
        initialScale = 0.96f,
        animationSpec = tween(
          durationMillis = xopcMotionDuration(XopcMotionTokens.StandardMs, motionAllowed),
          easing = XopcMotionTokens.StandardEasing,
        ),
      ),
      exit = fadeOut(
        tween(
          durationMillis = xopcMotionDuration(XopcMotionTokens.ExitMs, motionAllowed),
          easing = XopcMotionTokens.StandardEasing,
        ),
      ) + scaleOut(
        targetScale = 0.96f,
        animationSpec = tween(
          durationMillis = xopcMotionDuration(XopcMotionTokens.ExitMs, motionAllowed),
          easing = XopcMotionTokens.StandardEasing,
        ),
      ),
      label = "starter-collapsed-stack",
    ) {
      val lead = state.cards.firstOrNull()
      if (lead != null) {
        StarterCollapsedStack(
          leadCard = lead,
          totalCount = state.cards.size,
          onClick = {
            haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            onExpandDeck()
          },
          modifier = Modifier
            .fillMaxWidth()
            .widthIn(max = 520.dp)
            .padding(horizontal = 4.dp),
        )
      }
    }
  }
}

@Composable
private fun StarterCollapsedStack(
  leadCard: ChatStarterCard,
  totalCount: Int,
  onClick: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val scheme = MaterialTheme.colorScheme
  val cardShape = themedCorners(XopcDesignTokens.RadiusLg)
  val stackBottomPad = when {
    totalCount >= 3 -> 14.dp
    totalCount == 2 -> 8.dp
    else -> 0.dp
  }

  Box(
    modifier = modifier.padding(bottom = stackBottomPad),
    contentAlignment = Alignment.TopCenter,
  ) {
    if (totalCount >= 3) {
      Surface(
        shape = cardShape,
        color = scheme.surface,
        modifier = Modifier
          .fillMaxWidth()
          .height(72.dp)
          .offset(y = 11.dp)
          .graphicsLayer {
            scaleX = 0.92f
            alpha = 0.35f
          },
      ) {}
    }
    if (totalCount >= 2) {
      Surface(
        shape = cardShape,
        color = scheme.surface,
        modifier = Modifier
          .fillMaxWidth()
          .height(72.dp)
          .offset(y = 6.dp)
          .graphicsLayer {
            scaleX = 0.96f
            alpha = 0.65f
          },
      ) {}
    }

    Surface(
      onClick = onClick,
      shape = cardShape,
      color = scheme.surface,
      modifier = Modifier
        .fillMaxWidth()
        .testTag("starter-collapsed-card"),
    ) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .padding(horizontal = XopcDesignTokens.CardPaddingCompact, vertical = XopcDesignTokens.CardPaddingCompact),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(XopcDesignTokens.GroupGap),
      ) {
        StarterIconBadge(iconKind = leadCard.iconKind)
        Column(
          modifier = Modifier.weight(1f),
          verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
          Text(
            text = leadCard.title,
            style = MaterialTheme.typography.titleSmall,
            fontWeight = FontWeight.Medium,
            color = scheme.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
          val teaser = leadCard.teaser.ifBlank { leadCard.summary }
          if (teaser.isNotBlank()) {
            Text(
              text = teaser,
              style = MaterialTheme.typography.bodySmall,
              color = scheme.onSurfaceVariant,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
          }
        }
        if (totalCount > 1) {
          Surface(
            shape = CircleShape,
            color = scheme.surfaceContainerHigh,
            modifier = Modifier.testTag("starter-collapsed-count"),
          ) {
            Text(
              text = stringResource(R.string.starter_deck_count_badge, totalCount),
              style = MaterialTheme.typography.labelSmall,
              fontWeight = FontWeight.Medium,
              color = scheme.onSurfaceVariant,
              modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
            )
          }
        }
        ActionIcon(
          resource = R.drawable.action_chevron_right,
          color = scheme.onSurfaceVariant,
          size = XopcDesignTokens.IconChevron,
        )
      }
    }
  }
}

/** State 1 (Expanded Bounded Deck) & State 2 (Focused Card + Scrim) overlay hosted in AssistantScreen. */
@Composable
internal fun ChatStarterDeckOverlay(
  state: ChatStartersUiState,
  topInset: Dp,
  bottomClearance: Dp,
  isZh: Boolean,
  onCollapse: () -> Unit,
  onReturnToExpanded: () -> Unit,
  onRefresh: () -> Unit,
  onSelectCardCta: (ChatStarterCard) -> Unit,
  onFeedback: (ChatStarterCard, StarterFeedbackAction) -> Unit,
  onBackgroundAction: (ChatStarterCard, ChatStarterBackgroundAction) -> Unit,
  onOpenLink: (String) -> Unit,
  modifier: Modifier = Modifier,
) {
  val motionAllowed = rememberMotionAllowed()
  val visible = state.mode != ChatStarterDeckMode.COLLAPSED
  var selectedCitation by remember(state.scopeKey) { mutableStateOf<ChatStarterCitation?>(null) }

  AnimatedVisibility(
    visible = visible,
    enter = fadeIn(
      tween(
        durationMillis = xopcMotionDuration(XopcMotionTokens.StandardMs, motionAllowed),
        easing = XopcMotionTokens.StandardEasing,
      ),
    ),
    exit = fadeOut(
      tween(
        durationMillis = xopcMotionDuration(XopcMotionTokens.ExitMs, motionAllowed),
        easing = XopcMotionTokens.StandardEasing,
      ),
    ),
    modifier = modifier.fillMaxSize(),
    label = "starter-deck-overlay",
  ) {
    AnimatedContent(
      targetState = state.mode,
      modifier = Modifier
        .fillMaxSize()
        .background(MaterialTheme.colorScheme.background),
      transitionSpec = {
        val enterMs = xopcMotionDuration(XopcMotionTokens.StandardMs, motionAllowed)
        val exitMs = xopcMotionDuration(XopcMotionTokens.ExitMs, motionAllowed)
        (fadeIn(tween(enterMs, easing = XopcMotionTokens.StandardEasing)) +
          scaleIn(initialScale = 0.98f, animationSpec = tween(enterMs, easing = XopcMotionTokens.StandardEasing))) togetherWith
          fadeOut(tween(exitMs, easing = XopcMotionTokens.StandardEasing))
      },
      label = "starter-deck-mode-transition",
    ) { mode ->
      when (mode) {
        ChatStarterDeckMode.EXPANDED -> ExpandedStarterDeckView(
          state = state,
          topInset = topInset,
          bottomClearance = bottomClearance,
          onClose = onCollapse,
          onRefresh = onRefresh,
          onSelectCardCta = onSelectCardCta,
          onFeedback = onFeedback,
          onBackgroundAction = onBackgroundAction,
          onInspectCitation = { selectedCitation = it },
        )
        ChatStarterDeckMode.FOCUSED -> {
          val card = state.focusedCard
          if (card != null) {
            FocusedStarterCardView(
              card = card,
              topInset = topInset,
              bottomClearance = bottomClearance,
              onReturnToDeck = onReturnToExpanded,
              onInspectCitation = { selectedCitation = it },
            )
          }
        }
        ChatStarterDeckMode.COLLAPSED -> Unit
      }
    }
  }

  selectedCitation?.let { citation ->
    StarterEvidenceSheet(
      citation = citation,
      isZh = isZh,
      onDismiss = { selectedCitation = null },
      onOpenLink = { href ->
        selectedCitation = null
        onOpenLink(href)
      },
    )
  }
}

@Composable
private fun ExpandedStarterDeckView(
  state: ChatStartersUiState,
  topInset: Dp,
  bottomClearance: Dp,
  onClose: () -> Unit,
  onRefresh: () -> Unit,
  onSelectCardCta: (ChatStarterCard) -> Unit,
  onFeedback: (ChatStarterCard, StarterFeedbackAction) -> Unit,
  onBackgroundAction: (ChatStarterCard, ChatStarterBackgroundAction) -> Unit,
  onInspectCitation: (ChatStarterCitation) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val topControlClearance = topInset + 64.dp

  Box(
    modifier = Modifier
      .fillMaxSize()
      .background(scheme.background)
      .testTag("starter-expanded-deck"),
  ) {
    LazyColumn(
      modifier = Modifier.fillMaxSize(),
      contentPadding = PaddingValues(
        start = XopcDesignTokens.PagePaddingX,
        end = XopcDesignTokens.PagePaddingX,
        top = topControlClearance,
        bottom = bottomClearance + 24.dp,
      ),
      horizontalAlignment = Alignment.CenterHorizontally,
      verticalArrangement = Arrangement.spacedBy(XopcDesignTokens.GroupGap, Alignment.CenterVertically),
    ) {
      items(state.cards, key = { it.id }) { card ->
        StarterDeckCard(
          card = card,
          showCta = true,
          showOverflowMenu = true,
          busy = card.id in state.busyCardIds,
          onTapCta = { onSelectCardCta(card) },
          onFeedback = { action -> onFeedback(card, action) },
          onBackgroundAction = { bg -> onBackgroundAction(card, bg) },
          onInspectCitation = onInspectCitation,
          modifier = Modifier.widthIn(max = 520.dp),
        )
      }
      item(key = "starter-hard-stop-footer") {
        Column(
          modifier = Modifier
            .fillMaxWidth()
            .padding(top = 8.dp, bottom = 12.dp)
            .testTag("starter-deck-footer"),
          horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          Text(
            text = stringResource(R.string.starter_deck_footer_count, state.cards.size),
            style = MaterialTheme.typography.bodySmall,
            color = scheme.onSurfaceVariant,
            textAlign = TextAlign.Center,
          )
          TextButton(
            onClick = onRefresh,
            enabled = !state.refreshing,
            modifier = Modifier
              .heightIn(min = XopcDesignTokens.ButtonHeightSm)
              .testTag("starter-deck-refresh"),
          ) {
            Row(
              horizontalArrangement = Arrangement.spacedBy(6.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              ActionIcon(
                resource = R.drawable.action_refresh,
                color = scheme.primary,
                size = 15.dp,
              )
              Text(
                text = stringResource(
                  if (state.refreshing) R.string.starter_deck_refreshing else R.string.starter_deck_refresh,
                ),
                style = MaterialTheme.typography.labelLarge,
                color = scheme.primary,
              )
            }
          }
        }
      }
    }

    // Floating top-left 44dp circular close button (×)
    XopcHeaderIconButton(
      onClick = onClose,
      modifier = Modifier
        .align(Alignment.TopStart)
        .padding(start = XopcDesignTokens.PagePaddingX, top = topInset + 8.dp)
        .testTag("starter-deck-close"),
    ) {
      ActionIcon(
        resource = R.drawable.action_close,
        color = scheme.onSurface,
        size = XopcDesignTokens.IconHeader,
        contentDescription = stringResource(R.string.starter_deck_close),
      )
    }
  }
}

@Composable
private fun FocusedStarterCardView(
  card: ChatStarterCard,
  topInset: Dp,
  bottomClearance: Dp,
  onReturnToDeck: () -> Unit,
  onInspectCitation: (ChatStarterCitation) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val topControlClearance = topInset + 64.dp

  BoxWithConstraints(
    modifier = Modifier
      .fillMaxSize()
      .background(scheme.background)
      .clickable(
        interactionSource = remember { MutableInteractionSource() },
        indication = null,
        onClick = onReturnToDeck,
      )
      .testTag("starter-focused-overlay"),
  ) {
    val minContentHeight = (maxHeight - topControlClearance - bottomClearance - 20.dp).coerceAtLeast(0.dp)
    Column(
      modifier = Modifier
        .fillMaxSize()
        .verticalScroll(rememberScrollState())
        .padding(
          start = XopcDesignTokens.PagePaddingX,
          end = XopcDesignTokens.PagePaddingX,
          top = topControlClearance,
          bottom = bottomClearance + 20.dp,
        )
        .heightIn(min = minContentHeight),
      horizontalAlignment = Alignment.CenterHorizontally,
      verticalArrangement = Arrangement.Center,
    ) {
      StarterDeckCard(
        card = card,
        showCta = false,
        showOverflowMenu = false,
        busy = false,
        onTapCta = {},
        onFeedback = {},
        onBackgroundAction = {},
        onInspectCitation = onInspectCitation,
        modifier = Modifier
          .widthIn(max = 520.dp)
          .clickable(
            interactionSource = remember { MutableInteractionSource() },
            indication = null,
            onClick = {},
          )
          .testTag("starter-focused-card"),
      )
    }

    XopcHeaderIconButton(
      onClick = onReturnToDeck,
      modifier = Modifier
        .align(Alignment.TopStart)
        .padding(start = XopcDesignTokens.PagePaddingX, top = topInset + 8.dp)
        .testTag("starter-focused-close"),
    ) {
      ActionIcon(
        resource = R.drawable.action_close,
        color = scheme.onSurface,
        size = XopcDesignTokens.IconHeader,
        contentDescription = stringResource(R.string.starter_deck_close),
      )
    }
  }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun StarterDeckCard(
  card: ChatStarterCard,
  showCta: Boolean,
  showOverflowMenu: Boolean,
  busy: Boolean,
  onTapCta: () -> Unit,
  onFeedback: (StarterFeedbackAction) -> Unit,
  onBackgroundAction: (ChatStarterBackgroundAction) -> Unit,
  onInspectCitation: (ChatStarterCitation) -> Unit,
  modifier: Modifier = Modifier,
) {
  val scheme = MaterialTheme.colorScheme
  val haptics = LocalHapticFeedback.current
  var menuOpen by remember(card.id) { mutableStateOf(false) }

  Surface(
    shape = themedCorners(XopcDesignTokens.RadiusLg),
    color = scheme.surface,
    modifier = modifier
      .fillMaxWidth()
      .alpha(if (busy) XopcDesignTokens.DisabledAlpha else 1f)
      .testTag("starter-card-${card.id}"),
  ) {
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(XopcDesignTokens.CardPadding),
      verticalArrangement = Arrangement.spacedBy(XopcDesignTokens.GroupGap),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        StarterIconBadge(iconKind = card.iconKind)
        Text(
          text = card.title,
          style = MaterialTheme.typography.titleMedium,
          fontWeight = FontWeight.SemiBold,
          color = scheme.onSurface,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
          modifier = Modifier.weight(1f),
        )
        if (showOverflowMenu) {
          Box {
            IconButton(
              onClick = { menuOpen = true },
              enabled = !busy,
              modifier = Modifier
                .size(36.dp)
                .testTag("starter-card-more-${card.id}"),
            ) {
              ActionIcon(
                resource = R.drawable.action_more_horizontal,
                color = scheme.onSurfaceVariant,
                size = XopcDesignTokens.IconRow,
                contentDescription = stringResource(R.string.starter_deck_more),
              )
            }
            DropdownMenu(
              expanded = menuOpen,
              onDismissRequest = { menuOpen = false },
            ) {
              card.backgroundAction?.let { bg ->
                DropdownMenuItem(
                  text = { Text(bg.label, color = scheme.primary, fontWeight = FontWeight.Medium) },
                  onClick = {
                    menuOpen = false
                    haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
                    onBackgroundAction(bg)
                  },
                )
              }
              DropdownMenuItem(
                text = { Text(stringResource(R.string.starter_deck_action_done)) },
                onClick = {
                  menuOpen = false
                  onFeedback(StarterFeedbackAction.ALREADY_DONE)
                },
              )
              DropdownMenuItem(
                text = { Text(stringResource(R.string.starter_deck_action_snooze)) },
                onClick = {
                  menuOpen = false
                  onFeedback(StarterFeedbackAction.SNOOZED)
                },
              )
              DropdownMenuItem(
                text = { Text(stringResource(R.string.starter_deck_action_less)) },
                onClick = {
                  menuOpen = false
                  onFeedback(StarterFeedbackAction.LESS_LIKE_THIS)
                },
              )
            }
          }
        }
      }

      val bodyText = card.summary.ifBlank { card.teaser }
      if (bodyText.isNotBlank()) {
        val anchorSpans = remember(bodyText, card.citations) {
          findCitationAnchorRanges(bodyText, card.citations)
        }
        val matchedIndices = remember(anchorSpans) { anchorSpans.map { it.citationIndex }.toSet() }
        val unmatchedCitations = remember(card.citations, matchedIndices) {
          card.citations.filterIndexed { index, _ -> index !in matchedIndices }
        }

        StarterSummaryWithCitations(
          summary = bodyText,
          spans = anchorSpans,
          maxLines = if (showCta) 4 else 8,
          onInspectCitation = onInspectCitation,
        )

        if (unmatchedCitations.isNotEmpty()) {
          FlowRow(
            horizontalArrangement = Arrangement.spacedBy(6.dp),
            verticalArrangement = Arrangement.spacedBy(6.dp),
          ) {
            unmatchedCitations.forEach { citation ->
              Surface(
                onClick = { onInspectCitation(citation) },
                shape = CircleShape,
                color = scheme.surfaceContainerLow,
              ) {
                Row(
                  modifier = Modifier.padding(horizontal = 10.dp, vertical = 5.dp),
                  horizontalArrangement = Arrangement.spacedBy(4.dp),
                  verticalAlignment = Alignment.CenterVertically,
                ) {
                  ActionIcon(
                    resource = citationSourceIcon(citation.sourceType),
                    color = scheme.onSurfaceVariant,
                    size = 12.dp,
                  )
                  Text(
                    text = citation.sourceLabel,
                    style = MaterialTheme.typography.labelSmall,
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

      if (showCta) {
        Button(
          onClick = {
            haptics.performHapticFeedback(HapticFeedbackType.TextHandleMove)
            onTapCta()
          },
          enabled = !busy,
          shape = CircleShape,
          colors = ButtonDefaults.buttonColors(
            containerColor = scheme.primary,
            contentColor = scheme.onPrimary,
          ),
          contentPadding = PaddingValues(horizontal = 20.dp, vertical = 10.dp),
          modifier = Modifier
            .fillMaxWidth()
            .height(XopcDesignTokens.ButtonHeightMd)
            .testTag("starter-card-cta-${card.id}"),
        ) {
          Text(
            text = card.ctaLabel,
            style = MaterialTheme.typography.labelLarge,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
          )
        }
      }
    }
  }
}

@Composable
private fun StarterSummaryWithCitations(
  summary: String,
  spans: List<ai.xopc.mobile.gateway.StarterCitationAnchorSpan>,
  maxLines: Int,
  onInspectCitation: (ChatStarterCitation) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val underlineColor = scheme.primary.copy(alpha = 0.65f)
  var layoutResult by remember(summary, spans) { mutableStateOf<TextLayoutResult?>(null) }

  val annotated = remember(summary, spans, scheme.primary) {
    buildAnnotatedString {
      append(summary)
      spans.forEach { span ->
        addLink(
          clickable = LinkAnnotation.Clickable(
            tag = "citation-${span.citationIndex}",
            styles = TextLinkStyles(
              style = SpanStyle(
                color = scheme.primary,
                fontWeight = FontWeight.Medium,
              ),
            ),
            linkInteractionListener = { onInspectCitation(span.citation) },
          ),
          start = span.start,
          end = span.end,
        )
      }
    }
  }

  Text(
    text = annotated,
    style = MaterialTheme.typography.bodyMedium,
    color = scheme.onSurfaceVariant,
    maxLines = maxLines,
    overflow = TextOverflow.Ellipsis,
    onTextLayout = { layoutResult = it },
    modifier = Modifier
      .fillMaxWidth()
      .drawBehind {
        val layout = layoutResult ?: return@drawBehind
        if (spans.isEmpty()) return@drawBehind
        val dash = PathEffect.dashPathEffect(floatArrayOf(2.5.dp.toPx(), 2.5.dp.toPx()), 0f)
        val strokePx = 1.2.dp.toPx()
        val verticalOffset = 1.dp.toPx()
        for (span in spans) {
          if (span.start >= layout.layoutInput.text.length) continue
          val safeEnd = span.end.coerceAtMost(layout.layoutInput.text.length)
          if (safeEnd <= span.start) continue
          val startLine = layout.getLineForOffset(span.start)
          val endLine = layout.getLineForOffset((safeEnd - 1).coerceAtLeast(span.start))
          for (line in startLine..endLine) {
            if (line >= layout.lineCount) break
            val segStart = if (line == startLine) span.start else layout.getLineStart(line)
            val segEnd = if (line == endLine) safeEnd else layout.getLineEnd(line, visibleEnd = true)
            if (segEnd <= segStart) continue
            val left = layout.getHorizontalPosition(segStart, usePrimaryDirection = true)
            val right = layout.getHorizontalPosition(segEnd, usePrimaryDirection = true)
            val y = layout.getLineBottom(line) - verticalOffset
            drawLine(
              color = underlineColor,
              start = Offset(minOf(left, right), y),
              end = Offset(maxOf(left, right), y),
              strokeWidth = strokePx,
              pathEffect = dash,
            )
          }
        }
      },
  )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun StarterEvidenceSheet(
  citation: ChatStarterCitation,
  isZh: Boolean,
  onDismiss: () -> Unit,
  onOpenLink: (String) -> Unit,
) {
  val scheme = MaterialTheme.colorScheme
  val observedLabel = remember(citation.observedAt, isZh) {
    citation.observedAt?.let { formatEvidenceTimestamp(it, isZh) }.orEmpty()
  }

  XopcBottomSheet(
    preset = XopcSheetPreset.Compact,
    onDismissRequest = onDismiss,
  ) {
    XopcSheetHeader(
      title = citation.sourceLabel,
      subtitle = listOfNotNull(
        evidenceSourceTypeLabel(citation.sourceType, isZh),
        observedLabel.takeIf(String::isNotBlank),
      ).joinToString(" · "),
      onClose = onDismiss,
      closeTag = "starter-evidence-close",
    )
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(
          start = XopcDesignTokens.SheetPaddingX,
          end = XopcDesignTokens.SheetPaddingX,
          bottom = 24.dp,
        ),
      verticalArrangement = Arrangement.spacedBy(XopcDesignTokens.GroupGap),
    ) {
      if (citation.excerpt.isNotBlank()) {
        Surface(
          shape = themedCorners(XopcDesignTokens.RadiusMd),
          color = scheme.surfaceContainerLow,
          modifier = Modifier.fillMaxWidth(),
        ) {
          Text(
            text = citation.excerpt,
            style = MaterialTheme.typography.bodyMedium,
            color = scheme.onSurface,
            modifier = Modifier.padding(XopcDesignTokens.CardPaddingCompact),
          )
        }
      }
      val href = citation.href?.trim().orEmpty()
      if (href.isNotEmpty()) {
        XopcButton(
          label = stringResource(R.string.starter_deck_open_source),
          onClick = { onOpenLink(href) },
          variant = XopcButtonVariant.Tonal,
          size = XopcButtonSize.Md,
          modifier = Modifier
            .fillMaxWidth()
            .testTag("starter-evidence-open"),
        )
      }
    }
  }
}

/** Removable context chip shown in ChatComposerContextDock during State 2 (Focused Card). */
@Composable
internal fun StarterContextCollarChip(
  binding: ChatStarterContextBinding,
  onRemove: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val scheme = MaterialTheme.colorScheme
  val label = buildString {
    binding.projectName?.takeIf(String::isNotBlank)?.let { append(it) }
    if (binding.evidenceCount > 0) {
      if (isNotEmpty()) append(" · ")
      append(stringResource(R.string.starter_deck_context_evidence, binding.evidenceCount))
    }
  }
  if (label.isBlank()) return

  Surface(
    shape = CircleShape,
    color = scheme.primaryContainer,
    modifier = modifier
      .heightIn(min = 32.dp)
      .testTag("starter-context-collar-chip"),
  ) {
    Row(
      modifier = Modifier.padding(start = 10.dp, end = 4.dp, top = 4.dp, bottom = 4.dp),
      horizontalArrangement = Arrangement.spacedBy(6.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      ActionIcon(
        resource = R.drawable.action_folder,
        color = scheme.primary,
        size = 13.dp,
      )
      Text(
        text = label,
        style = MaterialTheme.typography.labelMedium,
        fontWeight = FontWeight.Medium,
        color = scheme.primary,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
        modifier = Modifier.widthIn(max = 200.dp),
      )
      val removeDesc = stringResource(R.string.starter_deck_remove_context)
      Box(
        modifier = Modifier
          .size(24.dp)
          .clip(CircleShape)
          .clickable(role = Role.Button, onClick = onRemove)
          .semantics { contentDescription = removeDesc }
          .testTag("starter-context-collar-remove"),
        contentAlignment = Alignment.Center,
      ) {
        ActionIcon(
          resource = R.drawable.action_close,
          color = scheme.primary,
          size = 12.dp,
        )
      }
    }
  }
}

@Composable
private fun StarterIconBadge(iconKind: String) {
  val scheme = MaterialTheme.colorScheme
  val status = LocalStatusColors.current
  val attention = LocalAttentionColors.current
  val (containerColor, iconColor, drawableRes) = when (iconKind) {
    "integration" -> Triple(scheme.primaryContainer, scheme.primary, R.drawable.action_capabilities)
    "code_change" -> Triple(status.successSoft, status.success, R.drawable.action_code)
    "mail" -> Triple(scheme.primaryContainer, scheme.primary, R.drawable.chat_dock_conversations)
    "calendar" -> Triple(attention.fill, attention.foreground, R.drawable.material_calendar_month)
    "risk" -> Triple(attention.fill, attention.foreground, R.drawable.action_bolt)
    "research" -> Triple(scheme.primaryContainer, scheme.primary, R.drawable.action_lightbulb)
    "digest" -> Triple(scheme.surfaceContainerHigh, scheme.onSurfaceVariant, R.drawable.material_description)
    "project" -> Triple(scheme.primaryContainer, scheme.primary, R.drawable.more_projects)
    "setup" -> Triple(scheme.surfaceContainerHigh, scheme.onSurfaceVariant, R.drawable.settings_sliders)
    else -> Triple(scheme.surfaceContainerHigh, scheme.onSurfaceVariant, R.drawable.action_lightbulb)
  }

  Box(
    modifier = Modifier
      .size(32.dp)
      .clip(themedCorners(XopcDesignTokens.RadiusSm))
      .background(containerColor),
    contentAlignment = Alignment.Center,
  ) {
    ActionIcon(
      resource = drawableRes,
      color = iconColor,
      size = XopcDesignTokens.IconRow,
    )
  }
}

@DrawableRes
private fun citationSourceIcon(sourceType: String): Int = when (sourceType) {
  "project" -> R.drawable.action_folder
  "task" -> R.drawable.action_task_list
  "conversation" -> R.drawable.chat_dock_conversations
  "calendar" -> R.drawable.material_calendar_month
  "mail", "communication" -> R.drawable.more_share
  "github", "local_git" -> R.drawable.action_code
  "local_folder", "file" -> R.drawable.material_folder_open
  "web_watch" -> R.drawable.action_link
  else -> R.drawable.material_description
}

private fun evidenceSourceTypeLabel(sourceType: String, isZh: Boolean): String = when (sourceType) {
  "project" -> if (isZh) "项目" else "Project"
  "task" -> if (isZh) "任务" else "Task"
  "conversation" -> if (isZh) "对话" else "Conversation"
  "calendar" -> if (isZh) "日程" else "Calendar"
  "mail" -> if (isZh) "邮件" else "Mail"
  "communication" -> if (isZh) "沟通" else "Message"
  "github" -> "GitHub"
  "local_git" -> if (isZh) "本地代码库" else "Local Git"
  "local_folder" -> if (isZh) "本地目录" else "Local Folder"
  "web_watch" -> if (isZh) "网页追踪" else "Web Watch"
  "file" -> if (isZh) "文件" else "File"
  "user_model" -> if (isZh) "个人记忆" else "Memory"
  else -> if (isZh) "线索来源" else "Source"
}

private fun formatEvidenceTimestamp(epochMs: Long, isZh: Boolean): String = runCatching {
  val instant = Instant.ofEpochMilli(epochMs)
  val formatter = DateTimeFormatter.ofPattern(
    if (isZh) "MM月dd日 HH:mm" else "MMM d, HH:mm",
    if (isZh) Locale.SIMPLIFIED_CHINESE else Locale.US,
  ).withZone(ZoneId.systemDefault())
  formatter.format(instant)
}.getOrDefault("")

internal fun showStarterFeedbackToast(context: Context, action: StarterFeedbackAction) {
  val res = when (action) {
    StarterFeedbackAction.ALREADY_DONE -> R.string.starter_deck_feedback_done
    StarterFeedbackAction.SNOOZED -> R.string.starter_deck_feedback_snoozed
    StarterFeedbackAction.LESS_LIKE_THIS -> R.string.starter_deck_feedback_less
    StarterFeedbackAction.DISCUSSED -> return
  }
  xopcShowToast(context, res)
}
