package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.AssistantOverviewAccess
import ai.xopc.mobile.gateway.AssistantWork
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalChatColors
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.basicMarquee
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.runInterruptible

private const val ASSISTANT_WORK_REFRESH_MS: Long = 10_000L
private const val ASSISTANT_WORK_CAROUSEL_MS: Long = 5_000L
private val ASSISTANT_WORK_PILL_MAX_WIDTH = 180.dp
private val ASSISTANT_WORK_PILL_HEIGHT = 32.dp
private val ASSISTANT_WORK_TOUCH_HEIGHT = 44.dp

internal data class AssistantActivitySnapshot(
  val current: List<AssistantWork> = emptyList(),
  val inboxPendingCount: Int = 0,
)

internal object AssistantChatActivityCache {
  private val snapshots = LinkedHashMap<String, AssistantActivitySnapshot>(8, 0.75f, true)

  @Synchronized
  fun get(conversationId: String): AssistantActivitySnapshot? =
    conversationId.takeIf(String::isNotBlank)?.let(snapshots::get)

  @Synchronized
  fun put(conversationId: String, snapshot: AssistantActivitySnapshot) {
    if (conversationId.isBlank()) return
    snapshots[conversationId] = snapshot
    while (snapshots.size > 8) {
      val oldest = snapshots.entries.iterator().next().key
      snapshots.remove(oldest)
    }
  }

  @Synchronized
  fun clear() {
    snapshots.clear()
  }
}

internal fun assistantChatWorkingItems(current: List<AssistantWork>): List<AssistantWork> =
  current.filter(AssistantWork::isWorking)

internal fun assistantChatAttentionCount(current: List<AssistantWork>): Int =
  current.count(AssistantWork::needsAttention)

internal fun assistantChatNextSlideIndex(currentIndex: Int, count: Int): Int =
  if (count <= 1) 0 else (currentIndex + 1) % count

@Composable
internal fun AssistantChatActivityBar(
  access: AssistantOverviewAccess?,
  conversationId: String,
  displayName: String,
  active: Boolean,
  refreshKey: Any?,
  onOpenAttention: () -> Unit,
  onOpenTask: (String) -> Unit,
  modifier: Modifier = Modifier,
) {
  val motionAllowed = rememberMotionAllowed()
  val cachedSnapshot = remember(access, conversationId) {
    if (access == null) null else AssistantChatActivityCache.get(conversationId)
  }
  var currentWork by remember(access, conversationId) {
    mutableStateOf(cachedSnapshot?.current ?: emptyList())
  }
  var inboxPendingCount by remember(access, conversationId) {
    mutableStateOf(cachedSnapshot?.inboxPendingCount ?: 0)
  }

  LaunchedEffect(access, conversationId, active, refreshKey) {
    if (access == null || !active || conversationId.isBlank()) return@LaunchedEffect
    while (isActive) {
      try {
        val page = runInterruptible(Dispatchers.IO) { access.work(offset = 0, limit = 1) }
        AssistantChatActivityCache.put(
          conversationId,
          AssistantActivitySnapshot(current = page.current, inboxPendingCount = page.inboxPendingCount),
        )
        if (currentWork != page.current) {
          currentWork = page.current
        }
        if (inboxPendingCount != page.inboxPendingCount) {
          inboxPendingCount = page.inboxPendingCount
        }
      } catch (e: CancellationException) {
        throw e
      } catch (_: Exception) {
        // Keep the last snapshot until the next refresh tick.
      }
      delay(ASSISTANT_WORK_REFRESH_MS)
    }
  }

  val working = remember(currentWork) { assistantChatWorkingItems(currentWork) }
  val attention = remember(currentWork, inboxPendingCount) { assistantChatAttentionCount(currentWork) + inboxPendingCount }
  val attentionColors = LocalAttentionColors.current

  if (working.isNotEmpty()) {
    Row(
      modifier = modifier,
      horizontalArrangement = Arrangement.spacedBy(4.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      AssistantWorkCarouselPill(
        working = working,
        animate = active && motionAllowed,
        onOpenTask = onOpenTask,
      )
      if (attention > 0) {
        val attentionLabel = stringResource(R.string.progress_attention_count, attention)
        Box(
          contentAlignment = Alignment.Center,
          modifier = Modifier
            .defaultMinSize(minWidth = ASSISTANT_WORK_TOUCH_HEIGHT, minHeight = ASSISTANT_WORK_TOUCH_HEIGHT)
            .clip(CircleShape)
            .clickable(role = Role.Button, onClick = onOpenAttention)
            .semantics { contentDescription = attentionLabel }
            .testTag("chat-assistant-attention-compact"),
        ) {
          Box(
            contentAlignment = Alignment.Center,
            modifier = Modifier
              .defaultMinSize(minWidth = ASSISTANT_WORK_PILL_HEIGHT)
              .height(ASSISTANT_WORK_PILL_HEIGHT)
              .clip(CircleShape)
              .background(attentionColors.fill)
              .padding(horizontal = 6.dp),
          ) {
            Text(
              text = if (attention > 99) "99+" else attention.toString(),
              style = MaterialTheme.typography.labelSmall,
              fontWeight = FontWeight.Medium,
              color = attentionColors.foreground,
              maxLines = 1,
            )
          }
        }
      }
    }
  } else {
    Column(
      horizontalAlignment = Alignment.CenterHorizontally,
      modifier = modifier
        .widthIn(max = 240.dp)
        .clip(CircleShape)
        .background(if (attention > 0) attentionColors.fill else MaterialTheme.colorScheme.surface)
        .then(if (attention > 0) Modifier.clickable(onClick = onOpenAttention) else Modifier)
        .padding(horizontal = 14.dp, vertical = 4.dp),
    ) {
      Text(
        text = displayName,
        modifier = Modifier.testTag("chat-assistant-name"),
        style = MaterialTheme.typography.titleMedium,
        fontWeight = FontWeight.Bold,
        maxLines = 1,
        overflow = TextOverflow.Ellipsis,
      )
      if (attention > 0) {
        Text(
          text = stringResource(R.string.progress_attention_count, attention),
          style = MaterialTheme.typography.labelSmall,
          color = attentionColors.foreground,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
  }
}

@Composable
private fun AssistantWorkCarouselPill(
  working: List<AssistantWork>,
  animate: Boolean,
  onOpenTask: (String) -> Unit,
) {
  val activePulseAlpha = if (animate) {
    val transition = rememberInfiniteTransition(label = "assistant-work-pill")
    transition.animateFloat(
      initialValue = 0f,
      targetValue = 0.9f,
      animationSpec = infiniteRepeatable(
        animation = tween(durationMillis = 1400, easing = LinearEasing),
        repeatMode = RepeatMode.Reverse,
      ),
      label = "assistant-work-pill-alpha",
    ).value
  } else {
    0f
  }
  val pulseAlpha by animateFloatAsState(
    targetValue = activePulseAlpha,
    animationSpec = tween(durationMillis = if (animate) 0 else XopcMotionTokens.ExitMs),
    label = "assistant-work-pill-settle",
  )

  Box(
    contentAlignment = Alignment.Center,
    modifier = Modifier
      .fillMaxWidth(0.52f)
      .widthIn(max = ASSISTANT_WORK_PILL_MAX_WIDTH)
      .height(ASSISTANT_WORK_TOUCH_HEIGHT),
  ) {
    Box(
      modifier = Modifier
        .fillMaxWidth()
        .height(ASSISTANT_WORK_PILL_HEIGHT)
        .clip(CircleShape)
        .background(LocalChatColors.current.card),
    ) {
      Box(
        modifier = Modifier
          .fillMaxSize()
          .alpha(pulseAlpha)
          .background(MaterialTheme.colorScheme.primaryContainer),
      )
    }

    if (working.size == 1) {
      AssistantWorkSlideButton(
        task = working[0],
        marqueeEnabled = animate,
        onClick = { onOpenTask(working[0].id) },
      )
    } else {
      val pagerState = rememberPagerState(initialPage = 0) { working.size }
      LaunchedEffect(working.map { it.id }, animate) {
        if (!animate || working.size <= 1) return@LaunchedEffect
        while (isActive) {
          delay(ASSISTANT_WORK_CAROUSEL_MS)
          if (working.size <= 1) break
          val next = assistantChatNextSlideIndex(pagerState.currentPage, working.size)
          pagerState.animateScrollToPage(
            page = next,
            animationSpec = tween(durationMillis = XopcMotionTokens.PagerMs, easing = XopcMotionTokens.StandardEasing),
          )
        }
      }
      HorizontalPager(
        state = pagerState,
        beyondViewportPageCount = 1,
        modifier = Modifier
          .fillMaxWidth()
          .height(ASSISTANT_WORK_TOUCH_HEIGHT)
          .testTag("chat-assistant-work-carousel"),
      ) { page ->
        val task = working.getOrNull(page) ?: return@HorizontalPager
        AssistantWorkSlideButton(
          task = task,
          marqueeEnabled = animate && pagerState.settledPage == page,
          onClick = { onOpenTask(task.id) },
        )
      }
    }
  }
}

@Composable
private fun AssistantWorkSlideButton(
  task: AssistantWork,
  marqueeEnabled: Boolean,
  onClick: () -> Unit,
) {
  Box(
    contentAlignment = Alignment.Center,
    modifier = Modifier
      .fillMaxWidth()
      .height(ASSISTANT_WORK_TOUCH_HEIGHT)
      .clip(CircleShape)
      .clickable(role = Role.Button, onClick = onClick)
      .semantics { contentDescription = task.title }
      .testTag("chat-assistant-work-${task.id}"),
  ) {
    Text(
      text = task.title,
      style = MaterialTheme.typography.labelLarge,
      fontWeight = FontWeight.Medium,
      color = MaterialTheme.colorScheme.onSurface,
      maxLines = 1,
      overflow = TextOverflow.Ellipsis,
      textAlign = TextAlign.Center,
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = 10.dp)
        .then(
          if (marqueeEnabled) {
            Modifier.basicMarquee(iterations = Int.MAX_VALUE, initialDelayMillis = 1200)
          } else {
            Modifier
          },
        ),
    )
  }
}
