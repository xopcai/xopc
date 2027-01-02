package ai.xopc.mobile.ui.main

import ai.xopc.mobile.theme.themedCorners
import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ChatA2uiSurface
import ai.xopc.mobile.gateway.ChatMcpAppSurface
import ai.xopc.mobile.gateway.ChatPreviewSurface
import ai.xopc.mobile.gateway.ChatScheduleState
import ai.xopc.mobile.gateway.ConversationArtifact
import ai.xopc.mobile.gateway.ConversationMedia
import ai.xopc.mobile.gateway.ConversationMessage
import ai.xopc.mobile.gateway.ConversationReference
import ai.xopc.mobile.gateway.ConversationTarget
import ai.xopc.mobile.gateway.MessageReplyTo
import ai.xopc.mobile.gateway.XopcLinkLoopback
import ai.xopc.mobile.theme.CHAT_MESSAGE_WIDTH
import ai.xopc.mobile.theme.LocalAttentionColors
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.LocalStatusColors
import androidx.compose.ui.graphics.Shape
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.MutableTransitionState
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.mutableFloatStateOf
import kotlin.math.abs
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.ui.graphics.lerp
import android.content.Intent
import android.graphics.Bitmap
import ai.xopc.mobile.ui.compliance.AigcBadgePill
import ai.xopc.mobile.ui.compliance.AigcBadgeVariant
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.media.MediaPlayer
import android.net.Uri
import com.caverock.androidsvg.PreserveAspectRatio
import com.caverock.androidsvg.RenderOptions
import com.caverock.androidsvg.SVG
import kotlin.math.roundToInt
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.PagerDefaults
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.calculateCentroid
import androidx.compose.foundation.gestures.calculatePan
import androidx.compose.foundation.gestures.calculateZoom
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.foundation.background
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.absoluteOffset
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Card
import androidx.compose.material3.Surface
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.Icon
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.LayoutCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withLink
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.FileProvider
import java.io.File
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private val assistantWideText = Regex("""[\r\n#`*_~\[\]<>|$\\]|^(?:[-+]\s|\d+[.)]\s)""")
private const val ASSISTANT_MESSAGE_WIDTH = 0.92f

internal data class MessagePreviewRequest(val conversationId: String, val media: ConversationMedia,
  val imageGallery: List<ConversationMedia> = emptyList())

@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
internal fun ChatMessageCard(message: ConversationMessage, onMore: () -> Unit,
  onOpenTarget: (ConversationTarget) -> Unit,
  onOpenPreview: (ConversationMedia, List<ConversationMedia>) -> Unit,
  onOpenLink: (String) -> Unit, onCopy: (String) -> Unit, actionsEnabled: Boolean = true, textSelectable: Boolean = false,
  previewEligible: Boolean = false, onViewMore: () -> Unit = onMore,
  revealAnswer: Boolean = false,
  loadMedia: (suspend (ConversationMedia) -> ByteArray)? = null, streaming: Boolean = false,
  loadPlaybackUrl: (suspend (ConversationMedia) -> String?)? = null,
  onReading: () -> Unit = {}, selectingText: Boolean = false, onEndSelection: () -> Unit = {},
  onDismissMenu: () -> Unit = {}, menuContent: (@Composable ColumnScope.() -> Unit)? = null,
  chatScheduleState: ChatScheduleState? = null,
  chatScheduleBusy: Boolean = false,
  onActivateScheduleDraft: suspend (String, String) -> Unit = { _, _ -> },
  onCancelScheduleDraft: suspend (String, String) -> Unit = { _, _ -> },
  onEditScheduleProposal: (ChatSchedulePrefill) -> Unit = {},
  onJumpToMessage: ((String) -> Unit)? = null,
  highlighted: Boolean = false,
  highlightRevision: Int = 0,
  fallbackReplyAuthor: String? = null,
  detailMode: Boolean = false,
  onInlineSelectionActiveChange: ((Boolean) -> Unit)? = null,
  onInlineAskInSideChat: ((String) -> Unit)? = null,
  onQuickReply: (() -> Unit)? = null,
  onQuickSideChat: (() -> Unit)? = null,
  onQuickReadAloud: (() -> Unit)? = null,
  readAloudPhase: String = "idle",
  isReadingAloud: Boolean = false,
  canReadAloud: Boolean = false,
  dismissKeyboardIfNeeded: (() -> Boolean)? = null,
  onOpenTaskChat: ((String) -> Unit)? = null) {
  val pauseFollowing by rememberUpdatedState(onReading)
  val isUser = message.role == "user"
  val chat = LocalChatColors.current
  val motionAllowed = rememberMotionAllowed()
  val highlightAlpha = remember(message.renderId) { Animatable(0f) }
  LaunchedEffect(highlighted, highlightRevision) {
    if (highlighted) {
      if (motionAllowed) {
        highlightAlpha.snapTo(0f)
        highlightAlpha.animateTo(1f, tween(180))
        delay(480L)
        highlightAlpha.animateTo(0f, tween(620))
      } else {
        highlightAlpha.snapTo(1f)
        delay(1_250L)
        highlightAlpha.snapTo(0f)
      }
    } else {
      highlightAlpha.snapTo(0f)
    }
  }
  val baseBubbleColor = if (isUser) chat.user else chat.assistant
  val bubbleColor = if (highlightAlpha.value > 0f) {
    lerp(baseBubbleColor, MaterialTheme.colorScheme.primaryContainer, 0.45f * highlightAlpha.value)
  } else baseBubbleColor
  val messageImages = remember(message.media, message.outcome?.artifacts) {
    (message.media.filter { mediaPreviewKind(it) == "image" } +
      message.outcome?.artifacts.orEmpty().filter { it.availability == "available" && it.uri != null &&
        (it.kind == "image" || it.mimeType?.startsWith("image/") == true) }.map {
        ConversationMedia(it.artifactId, it.title, "image", it.mimeType.orEmpty(), it.sizeBytes ?: 0,
          it.uri!!, it.workspaceRelativePath)
      }).distinctBy { it.uri }
  }
  val (userImageMedia, userNonImageMedia) = remember(isUser, message.media) {
    if (!isUser) emptyList<ConversationMedia>() to message.media
    else message.media.partition { mediaPreviewKind(it) == "image" }
  }
  val hasUserImages = isUser && userImageMedia.isNotEmpty()
  val hasUserBodyBelowImages = hasUserImages && (message.text.isNotBlank() || message.references.isNotEmpty() ||
    userNonImageMedia.isNotEmpty() || message.a2uiSurfaces.isNotEmpty() || message.chatPreviews.isNotEmpty() ||
    message.mcpAppSurfaces.isNotEmpty())
  val userImageOnly = hasUserImages && message.replyTo == null && !hasUserBodyBelowImages
  val userSingleStandalonePhoto = userImageOnly && userImageMedia.size == 1
  val needsPreview = remember(message.role, message.text) { messageNeedsPreview(message.role, message.text) }
  val showPreview = !selectingText && previewEligible && needsPreview
  val voiceOnly = isUser && message.replyTo == null && message.text.isBlank() && message.references.isEmpty() &&
    message.media.size == 1 && mediaPreviewKind(message.media.first()) == "audio"
  val horizontalPadding = if (detailMode) 0.dp else if (voiceOnly) 4.dp else 14.dp
  val pacedAssistant = if (isUser) {
    PacedAssistantText(message.text, streaming = false)
  } else {
    rememberPacedAssistantText(
      messageId = message.renderId,
      text = message.text,
      streaming = streaming,
      reveal = revealAnswer,
      conversationSurface = message.conversationSurface,
    )
  }
  val displayText = if (isUser || showPreview || selectingText) message.text else pacedAssistant.text
  val activeStreaming = !isUser && pacedAssistant.streaming
  var peakStreamingWidth by remember(message.renderId) { mutableStateOf(0.dp) }
  BoxWithConstraints(modifier = Modifier.fillMaxWidth().pointerInput(Unit) {
    awaitPointerEventScope {
      while (true) {
        val event = awaitPointerEvent(PointerEventPass.Initial)
        if (event.changes.any { it.pressed && !it.previousPressed }) pauseFollowing()
      }
    }
  }) {
    val maxBubbleWidth = if (isUser) {
      maxWidth.coerceIn(0.dp, 680.dp) * CHAT_MESSAGE_WIDTH
    } else {
      (maxWidth * ASSISTANT_MESSAGE_WIDTH).coerceIn(0.dp, 640.dp)
    }
    val textWidthAllowance = horizontalPadding * 2 + CHAT_BUBBLE_TEXT_SLACK_DP.dp
    val textMeasurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val bodyTextStyle = MaterialTheme.typography.bodyLarge
    val quoteTextStyle = MaterialTheme.typography.bodySmall
    val measureBodyLineDp: (String) -> Float = { line ->
      with(density) {
        textMeasurer.measure(line, bodyTextStyle, maxLines = 1, softWrap = false).size.width.toDp().value
      }
    }
    val measureQuoteLineDp: (String) -> Float = { line ->
      with(density) {
        textMeasurer.measure(line, quoteTextStyle, maxLines = 1, softWrap = false).size.width.toDp().value
      }
    }
    val userReplyPreview = message.replyTo?.let { reply ->
      reply.preview.ifBlank { reply.mediaSummary.orEmpty() }
    }
    val visibleTargets = remember(message.targets, message.a2uiSurfaces, message.chatPreviews, message.mcpAppSurfaces) {
      filterVisibleMessageTargets(
        targets = message.targets,
        a2uiSurfaces = message.a2uiSurfaces,
        chatPreviews = message.chatPreviews,
        mcpAppSurfaces = message.mcpAppSurfaces,
      )
    }
    val detachedChatPreviews = if (!isUser) message.chatPreviews else emptyList()
    val hasDetachedPreviews = detachedChatPreviews.isNotEmpty()
    val hasBubbleBody = if (!hasDetachedPreviews) {
      true
    } else {
      message.text.isNotBlank() ||
        message.references.isNotEmpty() ||
        message.media.isNotEmpty() ||
        message.voiceCallSummary != null ||
        message.a2uiSurfaces.isNotEmpty() ||
        message.mcpAppSurfaces.isNotEmpty() ||
        message.scheduleProposals.isNotEmpty() ||
        message.outcome?.artifacts?.isNotEmpty() == true ||
        message.outcome?.status == "failed" ||
        visibleTargets.isNotEmpty()
    }
    val contentCount = message.media.size + message.references.size + visibleTargets.size +
      message.scheduleProposals.size + message.a2uiSurfaces.size +
      (if (isUser) message.chatPreviews.size else 0) + message.mcpAppSurfaces.size +
      message.outcome?.artifacts.orEmpty().size
    val hasWideSyntax = remember(isUser, displayText) { !isUser && assistantWideText.containsMatchIn(displayText) }
    val wideAssistant = !isUser && (showPreview || contentCount > 0 || message.voiceCallSummary != null || message.outcome?.status == "failed" || hasWideSyntax)
    val minimumWidth = if (isUser) when {
      voiceOnly -> 132.dp
      message.replyTo != null -> 200.dp
      message.media.size == 1 && mediaPreviewKind(message.media.first()) == "audio" -> 180.dp
      contentCount > 1 -> 264.dp
      message.media.any { mediaPreviewKind(it) == "image" } -> 148.dp
      contentCount == 1 -> 220.dp
      else -> 44.dp
    } else 44.dp
    val rawBubbleWidth = when {
      detailMode -> maxWidth
      wideAssistant -> maxBubbleWidth
      hasUserImages -> {
        val measuredTextWidth = computeMeasuredUserTextBubbleWidth(
          text = message.text,
          replyPreview = userReplyPreview,
          horizontalAllowanceDp = textWidthAllowance.value,
          minimumWidthDp = 0f,
          maxBubbleWidthDp = maxBubbleWidth.value,
          measureBodyLineDp = measureBodyLineDp,
          measureQuoteLineDp = measureQuoteLineDp,
        )
        computeUserPhotoBubbleWidth(
          maxBubbleWidth = maxBubbleWidth.value,
          textWidth = measuredTextWidth,
          imageCount = userImageMedia.size,
          imageOnly = userImageOnly,
        ).dp
      }
      isUser -> {
        computeMeasuredUserTextBubbleWidth(
          text = message.text,
          replyPreview = userReplyPreview,
          horizontalAllowanceDp = textWidthAllowance.value,
          minimumWidthDp = minimumWidth.value,
          maxBubbleWidthDp = minOf(maxBubbleWidth.value, CHAT_USER_BUBBLE_MAX_WIDTH_DP),
          measureBodyLineDp = measureBodyLineDp,
          measureQuoteLineDp = measureQuoteLineDp,
        ).dp
      }
      else -> {
        if (displayText.length > 80) {
          maxBubbleWidth
        } else {
          val measured = textMeasurer.measure(displayText, bodyTextStyle,
            maxLines = 1, softWrap = false).size.width
          (with(density) { measured.toDp() } + textWidthAllowance).coerceAtLeast(minimumWidth)
        }
      }
    }.coerceAtMost(maxBubbleWidth)
    LaunchedEffect(activeStreaming, rawBubbleWidth) {
      if (activeStreaming) {
        if (rawBubbleWidth > peakStreamingWidth) peakStreamingWidth = rawBubbleWidth
      } else {
        peakStreamingWidth = 0.dp
      }
    }
    val bubbleWidth = if (detailMode) maxWidth else if (activeStreaming) maxOf(rawBubbleWidth, peakStreamingWidth).coerceAtMost(maxBubbleWidth) else rawBubbleWidth
    Column(modifier = Modifier.fillMaxWidth()
      .padding(top = if (!detailMode && isUser && message.agentReaction != null) 14.dp else 0.dp),
      horizontalAlignment =
      if (detailMode || !isUser) Alignment.Start else Alignment.End,
      verticalArrangement = Arrangement.spacedBy(2.dp)) {
    var bubbleBoundsInRoot by remember(message.id) { mutableStateOf(Rect.Zero) }
    var lastTapOffsetInRoot by remember(message.id) { mutableStateOf<Offset?>(null) }
    var presentedTapOffsetInRoot by remember(message.id) { mutableStateOf<Offset?>(null) }
    val lastTapUptimeMs = remember(message.id) { java.util.concurrent.atomic.AtomicLong(0L) }
    var inlineSelectionActive by remember(message.id) { mutableStateOf(false) }
    val pointerMovedBeyondSlop = remember(message.id) { java.util.concurrent.atomic.AtomicBoolean(false) }
    val hadInlineSelectionAtDown = remember(message.id) { java.util.concurrent.atomic.AtomicBoolean(false) }
    val lastKeyboardDismissAtMs = remember(message.id) { java.util.concurrent.atomic.AtomicLong(0L) }
    val currentInlineSelectionActive by rememberUpdatedState(inlineSelectionActive)
    val widthModifier = if (detailMode) Modifier.fillMaxWidth()
      else if (userSingleStandalonePhoto) Modifier.widthIn(max = bubbleWidth)
      else Modifier.width(bubbleWidth)
    val containerBackground = if (detailMode || userImageOnly) {
      if (!detailMode && highlightAlpha.value > 0f) MaterialTheme.colorScheme.primaryContainer.copy(alpha = 0.45f * highlightAlpha.value)
      else Color.Transparent
    } else bubbleColor
    val usesDirectInlineSelection = !isUser && !showPreview && !activeStreaming && !detailMode &&
      message.voiceCallSummary == null && message.text.isNotBlank() && actionsEnabled
    val effectiveReadPhase = if (readAloudPhase != "idle") readAloudPhase else if (isReadingAloud) "playing" else "idle"
    val showsSpeakingPill = !isUser && !showPreview && !activeStreaming && !detailMode &&
      onQuickReadAloud != null && (effectiveReadPhase == "playing" || effectiveReadPhase == "paused" || effectiveReadPhase == "loading")
    val openBubbleActions: (Boolean) -> Unit = { fromLongPress ->
      val now = android.os.SystemClock.uptimeMillis()
      val blockedByGesture = !fromLongPress && (
        pointerMovedBeyondSlop.get() ||
        hadInlineSelectionAtDown.get() ||
        currentInlineSelectionActive ||
        (now - lastKeyboardDismissAtMs.get() < 250L)
      )
      if (!blockedByGesture) {
        val dismissedKeyboard = dismissKeyboardIfNeeded?.invoke() == true
        if (dismissedKeyboard) {
          lastKeyboardDismissAtMs.set(now)
        }
        if (fromLongPress || !dismissedKeyboard) {
          val freshTap = lastTapOffsetInRoot?.takeIf { now - lastTapUptimeMs.get() < 1200L }
          presentedTapOffsetInRoot = freshTap
          lastTapOffsetInRoot = null
          onMore()
        }
      }
    }
    val longPressAction: (() -> Unit)? = if (actionsEnabled && !selectingText && !usesDirectInlineSelection) {
      { openBubbleActions(true) }
    } else null
    val menuOpen = menuContent != null
    val bubbleScale by animateFloatAsState(
      targetValue = if (menuOpen && motionAllowed) 1.012f else 1f,
      animationSpec = tween(xopcMotionDuration(XopcMotionTokens.MicroMs, motionAllowed), easing = XopcMotionTokens.StandardEasing),
      label = "message bubble scale",
    )
    val bubbleInteraction = remember(message.id) { MutableInteractionSource() }
    if (hasBubbleBody) {
    Box(widthModifier.onGloballyPositioned { coords ->
      if (coords.isAttached) {
        bubbleBoundsInRoot = coords.boundsInRoot()
      }
    }.pointerInput(message.id) {
      val slop = viewConfiguration.touchSlop
      awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
        if (bubbleBoundsInRoot != Rect.Zero) {
          lastTapOffsetInRoot = Offset(
            x = bubbleBoundsInRoot.left + down.position.x,
            y = bubbleBoundsInRoot.top + down.position.y,
          )
          lastTapUptimeMs.set(android.os.SystemClock.uptimeMillis())
        }
        pointerMovedBeyondSlop.set(false)
        hadInlineSelectionAtDown.set(currentInlineSelectionActive)
        while (true) {
          val event = awaitPointerEvent(PointerEventPass.Initial)
          val change = event.changes.firstOrNull { it.id == down.id } ?: break
          if ((change.position - down.position).getDistance() > slop) {
            pointerMovedBeyondSlop.set(true)
            lastTapOffsetInRoot = null
          }
          if (!change.pressed) break
        }
      }
    }.graphicsLayer {
      scaleX = bubbleScale
      scaleY = bubbleScale
    }) {
    Column(modifier = widthModifier
      .then(if (detailMode) Modifier else Modifier.clip(themedCorners(if (isUser) 18 else 20)).background(containerBackground))
      .then(
        if (actionsEnabled && !selectingText && !usesDirectInlineSelection) {
          Modifier.combinedClickable(
            interactionSource = bubbleInteraction,
            indication = null,
            onClick = { if (showPreview) onViewMore() else openBubbleActions(false) },
            onLongClick = { openBubbleActions(true) },
            hapticFeedbackEnabled = true,
            onLongClickLabel = stringResource(R.string.assistant_message_more),
          ).then(if (isUser) Modifier.testTag("message-more-${message.id}") else Modifier)
        } else if (usesDirectInlineSelection && !selectingText) {
          Modifier.clickable(
            interactionSource = bubbleInteraction,
            indication = null,
          ) {
            if (!inlineSelectionActive) {
              openBubbleActions(false)
            }
          }
        } else if (showPreview) {
          Modifier.clickable { onViewMore() }
        } else {
          Modifier
        },
      )
      .then(if (hasUserImages || detailMode) Modifier else Modifier.padding(start = horizontalPadding, end = horizontalPadding,
        top = if (voiceOnly) 0.dp else if (isUser) 11.dp else 13.dp,
        bottom = if (voiceOnly) 0.dp else if (isUser) 11.dp else 13.dp))
      .then(if (isUser) Modifier else Modifier.testTag("message-assistant-card-${message.id}")),
      verticalArrangement = Arrangement.spacedBy(if (hasUserImages) 0.dp else 8.dp)) {
      if (hasUserImages) {
        val isSinglePhoto = userImageMedia.size == 1
        if (message.replyTo != null) {
          Box(Modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 10.dp, bottom = 8.dp)) {
            MessageQuoteCard(
              messageId = message.id,
              replyTo = message.replyTo,
              fallbackAssistantName = fallbackReplyAuthor,
              onJump = onJumpToMessage,
            )
          }
        }
        val mediaTopCorner = when {
          userImageOnly -> 18
          message.replyTo != null -> 0
          else -> 18
        }
        val mediaBottomCorner = when {
          userImageOnly -> 18
          hasUserBodyBelowImages -> 0
          else -> 18
        }
        val verticalPad = if (userImageOnly || isSinglePhoto) 0f else CHAT_USER_MULTI_PHOTO_VERTICAL_PADDING_DP
        val horizontalPad = if (userImageOnly || isSinglePhoto) 0f else CHAT_USER_MEDIA_INSET_DP
        val mediaPadding = if (horizontalPad == 0f && verticalPad == 0f) Modifier else Modifier.padding(
          start = horizontalPad.dp,
          end = horizontalPad.dp,
          top = if (message.replyTo != null) 0.dp else verticalPad.dp,
          bottom = if (hasUserBodyBelowImages) 0.dp else verticalPad.dp,
        )
        MessagePhotoGallery(
          images = userImageMedia,
          fillWidth = !userSingleStandalonePhoto,
          shape = themedCorners(top = mediaTopCorner, bottom = mediaBottomCorner),
          compact = true,
          modifier = mediaPadding,
          load = loadMedia,
          onLongClick = longPressAction,
        ) { item ->
          onOpenPreview(item, messageImages)
        }
        if (hasUserBodyBelowImages) {
          if (isSinglePhoto) {
            Box(
              Modifier
                .fillMaxWidth()
                .height(0.5.dp)
                .background(MaterialTheme.colorScheme.outlineVariant.copy(alpha = 0.45f)),
            )
          }
          Column(
            modifier = Modifier.fillMaxWidth()
              .padding(start = horizontalPadding, end = horizontalPadding, top = 10.dp, bottom = 11.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
          ) {
            if (message.text.isNotBlank()) {
              if (showPreview) MessageTextPreview(message.id, message.text,
                messagePreviewLineLimit(message.role), bubbleColor)
              else {
                MarkdownContent(
                  displayText,
                  modifier = Modifier.fillMaxWidth(),
                  onOpenLink = onOpenLink,
                  onCopyCode = onCopy,
                  streaming = false,
                  selectable = textSelectable,
                )
              }
            }
            if (showPreview) TextButton(onClick = onViewMore, modifier = Modifier.testTag("message-view-more-${message.id}")) {
              Text(stringResource(R.string.assistant_view_more), color = chat.action)
            }
            MessageReferences(message.references, onOpenTarget)
            message.a2uiSurfaces.forEach { surface ->
              androidx.compose.runtime.key(surface.id) { ChatA2uiPanel(surface) }
            }
            message.chatPreviews.forEach { preview ->
              androidx.compose.runtime.key(preview.id) { ChatPreviewPanel(preview) }
            }
            message.mcpAppSurfaces.forEach { mcpApp ->
              androidx.compose.runtime.key(mcpApp.surfaceId) { ChatMcpAppPanel(mcpApp) }
            }
            if (userNonImageMedia.isNotEmpty()) MessageMedia(message.id, userNonImageMedia, true,
              message.text.isNotBlank(), onMore, loadMedia, loadPlaybackUrl) { item, gallery ->
              if (item.uri.startsWith("https://")) onOpenLink(item.uri) else onOpenPreview(item, gallery)
            }
          }
        }
      } else {
      if (isUser && message.replyTo != null) {
        MessageQuoteCard(
          messageId = message.id,
          replyTo = message.replyTo,
          fallbackAssistantName = fallbackReplyAuthor,
          onJump = onJumpToMessage,
        )
      }
      if (!isUser) MessageReferences(message.references, onOpenTarget)
      if (!isUser && message.voiceCallSummary != null) {
        VoiceCallSummaryCard(
          summary = message.voiceCallSummary,
          onOpenTaskChat = { taskId ->
            onOpenTaskChat?.invoke(taskId) ?: onOpenTarget(ConversationTarget("task", taskId, ""))
          },
        )
      } else if (message.text.isNotBlank()) {
        if (showPreview) MessageTextPreview(message.id, message.text,
          messagePreviewLineLimit(message.role), bubbleColor)
        else {
          val renderMarkdownImage: @Composable (String, String) -> Unit = remember(loadMedia, onOpenPreview) {
            { source, alt ->
              val media = remember(source, alt) { markdownImageToConversationMedia(source, alt) }
              MessageReadingImage(media, loadMedia) { onOpenPreview(media, listOf(media)) }
            }
          }
          val renderMarkdownImageGroup: @Composable (List<MarkdownImageItem>) -> Unit = remember(loadMedia, onOpenPreview, isUser) {
            { items ->
              val groupMedia = remember(items) {
                items.mapIndexed { idx, item -> markdownImageToConversationMedia(item.destination, item.alt, idx) }
              }
              MessageImageStack(
                images = groupMedia,
                compact = isUser,
                load = loadMedia,
                onOpen = { selected -> onOpenPreview(selected, groupMedia) },
              )
            }
          }
          MarkdownContent(
            displayText,
            modifier = Modifier.fillMaxWidth(),
            onOpenLink = onOpenLink,
            onCopyCode = onCopy,
            streaming = activeStreaming,
            selectable = textSelectable || usesDirectInlineSelection,
            renderImage = renderMarkdownImage,
            renderImageGroup = renderMarkdownImageGroup,
            onSelectionActiveChange = if (usesDirectInlineSelection) { active ->
              inlineSelectionActive = active
              onInlineSelectionActiveChange?.invoke(active)
            } else null,
            onInlineAskInSideChat = if (usesDirectInlineSelection) onInlineAskInSideChat else null,
            onInlineReply = if (usesDirectInlineSelection) onQuickReply else null,
            onInlineMoreActions = if (usesDirectInlineSelection) onMore else null,
          )
        }
      }
      if (isUser && showPreview) TextButton(onClick = onViewMore, modifier = Modifier.testTag("message-view-more-${message.id}")) {
        Text(stringResource(R.string.assistant_view_more), color = chat.action)
      }
      if (isUser) MessageReferences(message.references, onOpenTarget)
      message.a2uiSurfaces.forEach { surface ->
        androidx.compose.runtime.key(surface.id) { ChatA2uiPanel(surface) }
      }
      if (isUser) {
        message.chatPreviews.forEach { preview ->
          androidx.compose.runtime.key(preview.id) { ChatPreviewPanel(preview) }
        }
      }
      message.mcpAppSurfaces.forEach { mcpApp ->
        androidx.compose.runtime.key(mcpApp.surfaceId) { ChatMcpAppPanel(mcpApp) }
      }
      val visibleMedia = remember(message.media, message.outcome?.artifacts) {
        val outcomeUris = message.outcome?.artifacts.orEmpty()
          .filter { it.availability == "available" && !it.uri.isNullOrBlank() }
          .mapTo(hashSetOf()) { it.uri!! }
        if (outcomeUris.isEmpty()) message.media
        else message.media.filterNot { it.uri in outcomeUris }
      }
      if (visibleMedia.isNotEmpty()) MessageMedia(message.id, visibleMedia, isUser,
        message.text.isNotBlank(), onMore, loadMedia, loadPlaybackUrl) { item, gallery ->
        if (mediaPreviewKind(item) == "image") onOpenPreview(item, messageImages)
        else if (item.uri.startsWith("https://")) onOpenLink(item.uri) else onOpenPreview(item, gallery)
      }
      if (!isUser && (message.outcome?.artifacts?.isNotEmpty() == true ||
        visibleTargets.isNotEmpty() || message.scheduleProposals.isNotEmpty() ||
        message.outcome?.status == "failed")) Column(
        modifier = Modifier.fillMaxWidth().padding(top = 4.dp),
        horizontalAlignment = Alignment.Start, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        MessageOutcome(message.outcome?.artifacts.orEmpty(), message.outcome?.status,
          message.outcome?.summary, loadMedia, { item, gallery ->
            onOpenPreview(item, if (mediaPreviewKind(item) == "image") messageImages else gallery)
          }, onOpenLink)
        MessageTargets(visibleTargets, onOpenTarget)
        message.scheduleProposals.forEach { proposal ->
          ChatScheduleProposalCard(
            proposal = proposal,
            scheduleState = chatScheduleState,
            busy = chatScheduleBusy,
            onActivate = onActivateScheduleDraft,
            onCancel = onCancelScheduleDraft,
            onEdit = onEditScheduleProposal,
          )
        }
      }
      }
    }

    val menuVisibleState = remember(message.id) { MutableTransitionState(false) }
    menuVisibleState.targetState = menuContent != null
    val chatViewportBounds = LocalChatMessageViewportBounds.current
    if (menuContent != null) {
      XopcFloatingMenuPopup(
        visible = menuVisibleState,
        anchorBoundsInRoot = bubbleBoundsInRoot,
        onDismiss = onDismissMenu,
        alignToStart = !isUser,
        alignToEnd = isUser,
        menuWidth = 256.dp,
        bottomClearance = 12.dp,
        tapOffsetInRoot = presentedTapOffsetInRoot,
        viewportBoundsInRoot = chatViewportBounds,
        centerOnWideAnchor = true,
        content = menuContent,
      )
    }

    message.agentReaction?.takeIf { isUser }?.let { reaction ->
      Box(Modifier.align(Alignment.TopStart).offset(x = (-16).dp, y = (-16).dp).size(30.dp, 31.dp)) {
        Box(Modifier.offset(x = 4.dp).size(26.dp).background(chat.reaction, CircleShape),
          contentAlignment = Alignment.Center) {
          Text(reaction.emoji, fontSize = 15.sp, modifier = Modifier.clearAndSetSemantics {
            contentDescription = "${reaction.actorName} ${reaction.emoji}"
          })
        }
        Box(Modifier.offset(x = 3.dp, y = 23.dp).size(5.dp).background(chat.reaction, CircleShape))
        Box(Modifier.offset(y = 28.dp).size(3.dp).background(chat.reaction, CircleShape))
      }
    }
    }
    }
    if (showsSpeakingPill) {
      ChatMessageSpeakingPill(
        messageId = message.id,
        phase = effectiveReadPhase,
        onToggle = onQuickReadAloud,
      )
    }
    if (hasDetachedPreviews) {
      Column(
        modifier = Modifier
          .widthIn(max = 672.dp)
          .fillMaxWidth()
          .padding(top = if (hasBubbleBody) 8.dp else 0.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
      ) {
        detachedChatPreviews.forEach { preview ->
          androidx.compose.runtime.key(preview.id) {
            ChatPreviewPanel(preview)
          }
        }
      }
    }
    }
  }
}

@Composable
private fun MessageQuoteCard(
  messageId: String,
  replyTo: MessageReplyTo,
  fallbackAssistantName: String?,
  onJump: ((String) -> Unit)?,
) {
  val chat = LocalChatColors.current
  val scheme = MaterialTheme.colorScheme
  val author = replyAuthorDisplayName(replyTo, fallbackAssistantName)
  val preview = when {
    replyTo.unavailable -> stringResource(R.string.chat_reply_unavailable)
    replyTo.preview.isNotBlank() -> replyTo.preview
    !replyTo.mediaSummary.isNullOrBlank() -> replyTo.mediaSummary
    else -> ""
  }
  val targetId = replyTo.messageId.ifBlank { replyTo.clientMessageId.orEmpty() }
  val canJump = !replyTo.unavailable && targetId.isNotBlank() && onJump != null
  val accentColor = if (replyTo.unavailable) scheme.outlineVariant else chat.action

  Row(
    modifier = Modifier
      .fillMaxWidth()
      .height(IntrinsicSize.Min)
      .clip(themedCorners(12))
      .background(scheme.surface.copy(alpha = 0.56f))
      .then(if (canJump) Modifier.clickable { onJump(targetId) } else Modifier)
      .padding(horizontal = 9.dp, vertical = 7.dp)
      .testTag("message-quote-$messageId"),
    horizontalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    Box(
      modifier = Modifier
        .width(3.dp)
        .fillMaxHeight()
        .clip(CircleShape)
        .background(accentColor),
    )
    Column(
      modifier = Modifier.weight(1f),
      verticalArrangement = Arrangement.spacedBy(2.dp),
    ) {
      Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
      ) {
        Icon(
          painter = painterResource(R.drawable.message_reply),
          contentDescription = null,
          tint = if (replyTo.unavailable) scheme.onSurfaceVariant else chat.action,
          modifier = Modifier.size(13.dp),
        )
        Text(
          text = author,
          style = MaterialTheme.typography.labelSmall,
          fontWeight = FontWeight.SemiBold,
          color = if (replyTo.unavailable) scheme.onSurfaceVariant else chat.action,
          maxLines = 1,
          overflow = TextOverflow.Ellipsis,
        )
      }
      if (preview.isNotEmpty()) {
        Text(
          text = preview,
          style = MaterialTheme.typography.bodySmall,
          color = scheme.onSurfaceVariant,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
        )
      }
    }
  }
}

@Composable
private fun MessageTextPreview(messageId: String, text: String, lineLimit: Int, background: Color) {
  MarkdownContent(text, modifier = Modifier.testTag("message-preview-$messageId")
    .messagePreviewFade(background),
    maxLines = lineLimit, selectable = false)
}

private fun Modifier.messagePreviewFade(background: Color): Modifier = drawWithCache {
  val fade = Brush.verticalGradient(
    colors = listOf(background.copy(alpha = 0f), background),
    startY = (size.height - 48.dp.toPx()).coerceAtLeast(0f),
    endY = size.height,
  )
  onDrawWithContent {
    drawContent()
    drawRect(fade)
  }
}

@Composable
private fun MessageReferences(items: List<ConversationReference>, onOpen: (ConversationTarget) -> Unit) {
  if (items.isEmpty()) return
  Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
    items.forEach { item ->
      Card(onClick = { onOpen(ConversationTarget(item.kind, item.sourceId, item.title,
        capabilities = listOf("open"))) }, modifier = Modifier.fillMaxWidth()
        .heightIn(min = 40.dp)
        .testTag("message-reference-${item.kind}-${item.sourceId}"),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)) {
        Row(modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 8.dp),
          verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
          Icon(painterResource(if (item.kind == "task") R.drawable.tab_progress else R.drawable.tab_notes),
            contentDescription = null, tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(16.dp))
          Text(item.title, modifier = Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium,
            maxLines = 1, overflow = TextOverflow.Ellipsis)
          ActionIcon(R.drawable.action_chevron_right, color = MaterialTheme.colorScheme.onSurfaceVariant, size = 16.dp)
        }
      }
    }
  }
}

@Composable
private fun MessageMedia(messageId: String, items: List<ConversationMedia>, isUser: Boolean,
  userHasText: Boolean, onUserLongPress: () -> Unit,
  load: (suspend (ConversationMedia) -> ByteArray)?,
  loadPlaybackUrl: (suspend (ConversationMedia) -> String?)?,
  onOpen: (ConversationMedia, List<ConversationMedia>) -> Unit) {
  val (audio, images, attachments) = remember(items) {
    val audioList = mutableListOf<ConversationMedia>()
    val imageList = mutableListOf<ConversationMedia>()
    val otherList = mutableListOf<ConversationMedia>()
    for (item in items) {
      when (mediaPreviewKind(item)) {
        "audio" -> audioList.add(item)
        "image" -> imageList.add(item)
        else -> otherList.add(item)
      }
    }
    Triple(audioList, imageList, otherList)
  }
  var expanded by remember(messageId, attachments.size) { mutableStateOf(false) }

  audio.forEach { item ->
    if (isUser) UserVoiceMessage(item, load, onUserLongPress,
      loadPlaybackUrl = loadPlaybackUrl,
      modifier = Modifier.widthIn(max = if (userHasText) 148.dp else 340.dp).fillMaxWidth())
    else Card(onClick = { onOpen(item, emptyList()) }, modifier = Modifier
      .widthIn(max = if (isUser && userHasText) 148.dp else 340.dp)
      .heightIn(min = 48.dp).testTag("message-audio-${item.id}"),
      colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)) {
      Row(modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        ActionIcon(R.drawable.action_play, size = 18.dp, color = MaterialTheme.colorScheme.onSurface)
        Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
          ActionIcon(R.drawable.action_waveform, size = 20.dp, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Text(mediaShortSize(item.size), style = MaterialTheme.typography.labelSmall,
          color = MaterialTheme.colorScheme.onSurfaceVariant)
      }
    }
  }

  if (images.isNotEmpty()) MessageImageGrid(images, load) { onOpen(it, images) }

  if (attachments.isNotEmpty()) {
    if (!isUser) Text(stringResource(R.string.message_attachments), style = MaterialTheme.typography.labelMedium,
      color = MaterialTheme.colorScheme.onSurfaceVariant)
    (if (expanded) attachments else attachments.take(3)).forEach { item ->
      MessageResultCapsule(title = item.name, icon = R.drawable.tab_notes,
        metadata = mediaDetail(item.mimeType, item.size), enabled = true,
        modifier = Modifier.testTag("message-media-${item.id}"), onClick = { onOpen(item, emptyList()) })
    }
    if (attachments.size > 3) TextButton(onClick = { expanded = !expanded },
      modifier = Modifier.heightIn(min = 48.dp).testTag("message-attachments-toggle-$messageId")) {
      Text(if (expanded) stringResource(R.string.message_fewer_attachments)
        else stringResource(R.string.message_more_attachments, attachments.size - 3))
    }
  }
}

@Composable
internal fun MessageImageGrid(images: List<ConversationMedia>, load: (suspend (ConversationMedia) -> ByteArray)?,
  onOpen: (ConversationMedia) -> Unit) {
  if (images.size == 1) {
    MessageReadingImage(images.first(), load) { onOpen(images.first()) }
    return
  }
  MessagePhotoGallery(
    images = images,
    fillWidth = true,
    shape = themedCorners(12),
    load = load,
    onOpen = onOpen,
  )
}

internal fun markdownImageToConversationMedia(source: String, alt: String, index: Int? = null): ConversationMedia {
  val target = messageLinkTarget(source)
  val id = if (index != null) "$source#$index" else source
  return ConversationMedia(
    id = id,
    name = alt.ifBlank { target?.title ?: "Image" },
    type = "image",
    mimeType = if (source.startsWith("data:image/")) source.substringAfter("data:").substringBefore(';') else "image/*",
    size = 0,
    uri = if (target?.kind == "workspace_file") "" else source,
    workspaceRelativePath = target?.takeIf { it.kind == "workspace_file" }?.id,
  )
}

@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
private fun MessagePhotoGallery(
  images: List<ConversationMedia>,
  fillWidth: Boolean,
  shape: Shape,
  compact: Boolean = false,
  modifier: Modifier = Modifier,
  load: (suspend (ConversationMedia) -> ByteArray)?,
  onLongClick: (() -> Unit)? = null,
  onOpen: (ConversationMedia) -> Unit,
) {
  if (images.isEmpty()) return
  if (images.size == 1) {
    MessagePhotoSingle(
      item = images.first(),
      fillWidth = fillWidth,
      shape = shape,
      modifier = modifier,
      load = load,
      onLongClick = onLongClick,
      onOpen = { onOpen(images.first()) },
    )
    return
  }
  MessageImageStack(
    images = images,
    compact = compact,
    modifier = modifier,
    load = load,
    onLongClick = onLongClick,
    onOpen = onOpen,
  )
}

@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
private fun MessagePhotoSingle(
  item: ConversationMedia,
  fillWidth: Boolean,
  shape: Shape,
  modifier: Modifier = Modifier,
  load: (suspend (ConversationMedia) -> ByteArray)?,
  onLongClick: (() -> Unit)? = null,
  onOpen: () -> Unit,
) {
  var attempt by remember(item) { mutableStateOf(0) }
  val currentLoad by rememberUpdatedState(load)
  val hasLoader = load != null
  val cacheKey = remember(item) { ChatThumbnailCache.bitmapKey(item, 1440) }
  val cachedBitmap = remember(cacheKey) { ChatThumbnailCache.getBitmap(item, 1440) }
  val result by produceState<Result<android.graphics.Bitmap>?>(
    initialValue = cachedBitmap?.let { Result.success(it) },
    cacheKey,
    hasLoader,
    attempt,
  ) {
    if (attempt == 0) {
      val hit = ChatThumbnailCache.getBitmap(item, 1440)
      if (hit != null) {
        value = Result.success(hit)
        return@produceState
      }
    } else {
      value = null
    }
    value = runCatching {
      val bytes = currentLoad?.invoke(item) ?: error("MEDIA_UNAVAILABLE")
      withContext(Dispatchers.Default) { decodeChatThumbnail(bytes, 1440) ?: error("INVALID_IMAGE") }
    }.onSuccess { decoded ->
      ChatThumbnailCache.putBitmap(item, 1440, decoded)
    }.onFailure { if (it is CancellationException) throw it }
  }
  val boxModifier = if (fillWidth) modifier.fillMaxWidth() else modifier
  BoxWithConstraints(boxModifier) {
    val bitmap = result?.getOrNull()
    val ratio = bitmap?.let { it.width.toFloat() / it.height.coerceAtLeast(1) }
      ?: remember(cacheKey) { ChatThumbnailCache.getAspectRatio(item) }
    val size = computeSingleChatImageSize(
      availableWidth = maxWidth.value,
      naturalRatio = ratio,
      fillWidth = fillWidth,
    )
    val clickModifier = if (onLongClick != null) {
      Modifier.combinedClickable(
        onClick = onOpen,
        onLongClick = onLongClick,
        hapticFeedbackEnabled = true,
        onLongClickLabel = stringResource(R.string.assistant_message_more),
      )
    } else {
      Modifier.clickable(onClick = onOpen)
    }
    Box(
      modifier = Modifier
        .width(size.width.dp)
        .height(size.height.dp)
        .clip(shape)
        .background(MaterialTheme.colorScheme.surfaceContainerHigh)
        .then(clickModifier)
        .testTag("message-image-${item.id}"),
      contentAlignment = Alignment.Center,
    ) {
      if (bitmap != null) {
        androidx.compose.foundation.Image(
          bitmap = bitmap.asImageBitmap(),
          contentDescription = item.name,
          modifier = Modifier.fillMaxSize().testTag("message-image-thumbnail-${item.id}"),
          contentScale = ContentScale.Crop,
          alignment = if (prefersTopCropForChatPhoto(ratio)) Alignment.TopCenter else Alignment.Center,
        )
      } else if (result == null) {
        BrandLoadingIndicator(modifier = Modifier.size(24.dp))
      } else {
        Column(
          modifier = Modifier.fillMaxWidth().padding(12.dp),
          horizontalAlignment = Alignment.CenterHorizontally,
          verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          ActionIcon(R.drawable.action_photo, size = 24.dp, color = MaterialTheme.colorScheme.onSurfaceVariant)
          Text(
            item.name,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
          TextButton(onClick = { attempt++ }) { Text(stringResource(R.string.assistant_context_retry)) }
        }
      }
    }
  }
}

@Composable
private fun MessageReadingImage(item: ConversationMedia, load: (suspend (ConversationMedia) -> ByteArray)?, onOpen: () -> Unit) {
  var attempt by remember(item) { mutableStateOf(0) }
  val currentLoad by rememberUpdatedState(load)
  val hasLoader = load != null
  val cacheKey = remember(item) { ChatThumbnailCache.bitmapKey(item, 1440) }
  val cachedBitmap = remember(cacheKey) { ChatThumbnailCache.getBitmap(item, 1440) }
  val result by produceState<Result<android.graphics.Bitmap>?>(
    initialValue = cachedBitmap?.let { Result.success(it) },
    cacheKey,
    hasLoader,
    attempt,
  ) {
    if (attempt == 0) {
      val hit = ChatThumbnailCache.getBitmap(item, 1440)
      if (hit != null) {
        value = Result.success(hit)
        return@produceState
      }
    } else {
      value = null
    }
    value = runCatching {
      val bytes = currentLoad?.invoke(item) ?: error("MEDIA_UNAVAILABLE")
      withContext(Dispatchers.Default) { decodeChatThumbnail(bytes, 1440) ?: error("INVALID_IMAGE") }
    }.onSuccess { decoded ->
      ChatThumbnailCache.putBitmap(item, 1440, decoded)
    }.onFailure { if (it is kotlinx.coroutines.CancellationException) throw it }
  }
  BoxWithConstraints(Modifier.fillMaxWidth()) {
    val bitmap = result?.getOrNull()
    val ratio = bitmap?.let { it.width.toFloat() / it.height.coerceAtLeast(1) }
      ?: remember(cacheKey) { ChatThumbnailCache.getAspectRatio(item) }
      ?: (320f / 180f)
    val width = minOf(maxWidth.value, 320f, 280f * ratio, bitmap?.width?.toFloat() ?: 320f)
    val height = width / ratio
    Card(onClick = onOpen, modifier = Modifier.width(width.dp).height(height.dp).testTag("message-image-${item.id}"),
      colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)) {
      if (bitmap != null) androidx.compose.foundation.Image(bitmap.asImageBitmap(), item.name,
        modifier = Modifier.fillMaxWidth().height(height.dp).testTag("message-image-thumbnail-${item.id}"), contentScale = ContentScale.Fit)
      else if (result == null) Box(Modifier.fillMaxWidth().height(height.dp).background(MaterialTheme.colorScheme.surfaceContainerHigh))
      else Column(Modifier.padding(12.dp)) {
        Text(item.name, maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall)
        TextButton(onClick = { attempt++ }) { Text(stringResource(R.string.assistant_context_retry)) }
      }
    }
  }
}

@Composable
private fun MessageOutcome(items: List<ConversationArtifact>, status: String?, summary: String?,
  load: (suspend (ConversationMedia) -> ByteArray)?,
  onPreview: (ConversationMedia, List<ConversationMedia>) -> Unit, onOpenLink: (String) -> Unit) {
  if (items.isEmpty() && status == null) return
  if (status == "failed") Text(stringResource(R.string.message_result_failed),
    style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error,
    modifier = Modifier.padding(horizontal = 8.dp, vertical = 4.dp))
  if (items.isEmpty() && !summary.isNullOrBlank()) Text(summary, style = MaterialTheme.typography.bodySmall,
    color = MaterialTheme.colorScheme.onSurfaceVariant)
  val images = items.filter { it.availability == "available" && it.uri != null &&
    (it.kind == "image" || it.mimeType?.startsWith("image/") == true) }
    .map { ConversationMedia(it.artifactId, it.title, "image", it.mimeType.orEmpty(),
      it.sizeBytes ?: 0, it.uri!!, it.workspaceRelativePath) }
  if (images.isNotEmpty()) MessageImageGrid(images, load) { onPreview(it, images) }
  items.filterNot { item -> images.any { it.id == item.artifactId } }.forEach { item ->
    val enabled = item.availability == "available" && (item.uri != null || item.shareUrl != null)
    MessageResultCapsule(
      title = item.title,
      icon = R.drawable.tab_notes,
      metadata = if (item.availability != "available") item.availability.replace('_', ' ')
        else item.sizeBytes?.let { mediaDetail("", it) },
      enabled = enabled,
      modifier = Modifier.testTag("message-artifact-${item.artifactId}"),
      onClick = {
        if (item.uri != null) onPreview(ConversationMedia(item.artifactId, item.title, item.kind,
          item.mimeType.orEmpty(), item.sizeBytes ?: 0, item.uri, item.workspaceRelativePath), emptyList())
        else item.shareUrl?.let(onOpenLink)
      },
    )
  }
}

internal fun filterVisibleMessageTargets(
  targets: List<ConversationTarget>,
  a2uiSurfaces: List<ChatA2uiSurface>,
  chatPreviews: List<ChatPreviewSurface>,
  mcpAppSurfaces: List<ChatMcpAppSurface>,
): List<ConversationTarget> {
  if (targets.isEmpty()) return targets
  val previewIds = chatPreviews.mapTo(hashSetOf()) { it.id }
  val a2uiIds = a2uiSurfaces.mapTo(hashSetOf()) { it.id }
  val mcpAppIds = mcpAppSurfaces.mapTo(hashSetOf()) { it.surfaceId }
  return targets.filterNot { target ->
    when (target.kind) {
      "chat_preview" -> target.id in previewIds
      "mcp_app" -> target.id in mcpAppIds
      "a2ui_surface" -> target.id in a2uiIds
      else -> false
    }
  }
}

internal enum class ChatTaskStripTone { Accent, Success, Warning, Danger }

internal data class ChatTaskStripPresentation(
  val tone: ChatTaskStripTone,
  val iconRes: Int,
  val labelRes: Int,
)

internal fun resolveChatTaskStripPresentation(status: String?, operation: String?): ChatTaskStripPresentation {
  val key = status?.trim()?.lowercase().orEmpty().ifBlank { operation?.trim()?.lowercase().orEmpty() }
  return when (key) {
    "completed", "done", "succeeded" -> ChatTaskStripPresentation(
      ChatTaskStripTone.Success,
      R.drawable.action_check_circle,
      R.string.conversations_task_completed,
    )
    "failed", "error" -> ChatTaskStripPresentation(
      ChatTaskStripTone.Danger,
      R.drawable.action_shield_alert,
      R.string.conversations_task_failed,
    )
    "cancelled", "canceled" -> ChatTaskStripPresentation(
      ChatTaskStripTone.Danger,
      R.drawable.action_shield_alert,
      R.string.chat_task_cancelled,
    )
    "waiting_user", "needs_review", "review", "pending_review", "needs_attention" -> ChatTaskStripPresentation(
      ChatTaskStripTone.Warning,
      R.drawable.ic_info_circle,
      R.string.task_status_waiting_user,
    )
    "waiting", "blocked", "paused" -> ChatTaskStripPresentation(
      ChatTaskStripTone.Warning,
      R.drawable.ic_info_circle,
      R.string.conversations_task_waiting,
    )
    "inbox" -> ChatTaskStripPresentation(
      ChatTaskStripTone.Warning,
      R.drawable.ic_info_circle,
      R.string.chat_task_inbox,
    )
    "queued" -> ChatTaskStripPresentation(
      ChatTaskStripTone.Accent,
      R.drawable.action_clock,
      R.string.chat_task_queued,
    )
    "verifying" -> ChatTaskStripPresentation(
      ChatTaskStripTone.Accent,
      R.drawable.action_clock,
      R.string.chat_task_verifying,
    )
    "running", "in_progress", "active", "started", "created", "updated" -> ChatTaskStripPresentation(
      ChatTaskStripTone.Accent,
      R.drawable.action_clock,
      R.string.conversations_task_running,
    )
    else -> ChatTaskStripPresentation(
      ChatTaskStripTone.Accent,
      R.drawable.action_task_list,
      R.string.chat_search_view_task,
    )
  }
}

@Composable
private fun MessageTargets(items: List<ConversationTarget>, onOpen: (ConversationTarget) -> Unit) {
  items.take(6).forEach { item ->
    val enabled = "open" in item.capabilities
    val targetModifier = Modifier.testTag("message-target-${item.kind}-${item.id}")
    val openAction = { onOpen(if (item.kind == "task" && item.searchResult) item.copy(kind = "task-detail") else item) }
    if (item.kind == "task") {
      val presentation = resolveChatTaskStripPresentation(item.status, item.operation)
      val detail = item.projectTitle?.takeIf(String::isNotBlank)
        ?: item.summary?.takeIf(String::isNotBlank)
        ?: stringResource(R.string.chat_task_label)
      MessageTaskStrip(
        title = item.title,
        statusText = stringResource(presentation.labelRes),
        statusIcon = presentation.iconRes,
        detailText = detail,
        tone = presentation.tone,
        enabled = enabled,
        modifier = targetModifier,
        onClick = openAction,
      )
    } else {
      MessageResultCapsule(
        title = item.title,
        icon = when (item.kind) {
          "project" -> R.drawable.tab_progress
          "session" -> R.drawable.tab_conversations
          else -> R.drawable.tab_notes
        },
        metadata = if (item.searchResult) {
          val type = when (item.kind) {
            "session" -> stringResource(R.string.chat_search_result_session)
            "project" -> stringResource(R.string.chat_search_result_project)
            else -> stringResource(R.string.chat_search_result_note)
          }
          listOfNotNull(type, item.projectTitle, item.summary).joinToString(" · ")
        } else when (item.status) {
          "running" -> stringResource(R.string.conversations_task_running)
          "completed" -> stringResource(R.string.conversations_task_completed)
          else -> null
        },
        enabled = enabled,
        modifier = targetModifier,
        onClick = openAction,
      )
    }
    if (item.kind == "task" && item.searchResult && "continue_in_chat" in item.capabilities) {
      TextButton(onClick = { onOpen(item) }, modifier = Modifier.testTag("message-target-continue-${item.id}")) {
        Text(stringResource(R.string.chat_search_continue_task))
      }
    }
  }
}

@Composable
private fun MessageTaskStrip(
  title: String,
  statusText: String,
  statusIcon: Int,
  detailText: String?,
  tone: ChatTaskStripTone,
  enabled: Boolean,
  modifier: Modifier = Modifier,
  onClick: () -> Unit,
) {
  val chatColors = LocalChatColors.current
  val statusColors = LocalStatusColors.current
  val attentionColors = LocalAttentionColors.current
  val toneColor = when (tone) {
    ChatTaskStripTone.Accent -> chatColors.action
    ChatTaskStripTone.Success -> statusColors.success
    ChatTaskStripTone.Warning -> attentionColors.foreground
    ChatTaskStripTone.Danger -> MaterialTheme.colorScheme.error
  }
  Surface(
    onClick = onClick,
    enabled = enabled,
    modifier = modifier.widthIn(max = 320.dp).fillMaxWidth().heightIn(min = 44.dp),
    shape = themedCorners(XopcDesignTokens.RadiusSm),
    color = MaterialTheme.colorScheme.background,
  ) {
    Row(
      modifier = Modifier
        .fillMaxWidth()
        .height(IntrinsicSize.Min)
        .padding(horizontal = 10.dp, vertical = 9.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      Box(
        modifier = Modifier
          .width(3.dp)
          .fillMaxHeight()
          .heightIn(min = 30.dp)
          .clip(CircleShape)
          .background(toneColor),
      )
      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
        Text(
          text = title,
          maxLines = 2,
          overflow = TextOverflow.Ellipsis,
          style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold),
          color = MaterialTheme.colorScheme.onSurface,
        )
        Row(
          verticalAlignment = Alignment.CenterVertically,
          horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          Icon(
            painter = painterResource(statusIcon),
            contentDescription = null,
            tint = toneColor,
            modifier = Modifier.size(12.dp),
          )
          Text(
            text = statusText,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
            color = toneColor,
          )
          if (!detailText.isNullOrBlank()) {
            Text(
              text = "·",
              style = MaterialTheme.typography.labelMedium,
              color = chatColors.tertiary,
            )
            Text(
              text = detailText,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
              style = MaterialTheme.typography.labelMedium,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
              modifier = Modifier.weight(1f, fill = false),
            )
          }
        }
      }
      if (enabled) {
        Box(
          modifier = Modifier
            .size(24.dp)
            .clip(CircleShape)
            .background(MaterialTheme.colorScheme.surface),
          contentAlignment = Alignment.Center,
        ) {
          ActionIcon(
            R.drawable.action_chevron_right,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            size = 12.dp,
          )
        }
      }
    }
  }
}

@Composable
private fun MessageResultCapsule(
  title: String,
  icon: Int,
  metadata: String?,
  enabled: Boolean,
  modifier: Modifier = Modifier,
  onClick: () -> Unit,
) {
  Surface(
    onClick = onClick,
    enabled = enabled,
    modifier = modifier.widthIn(max = 320.dp).fillMaxWidth().heightIn(min = 44.dp),
    shape = themedCorners(XopcDesignTokens.RadiusSm),
    color = MaterialTheme.colorScheme.background,
  ) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
      verticalAlignment = Alignment.CenterVertically,
      horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
      Icon(painterResource(icon), contentDescription = null,
        tint = LocalChatColors.current.action, modifier = Modifier.size(18.dp))
      Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        Text(title, maxLines = 2, overflow = TextOverflow.Ellipsis,
          style = MaterialTheme.typography.bodyMedium)
        if (!metadata.isNullOrBlank()) Text(metadata,
          maxLines = 2, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.labelMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant)
      }
      if (enabled) ActionIcon(R.drawable.action_chevron_right,
        color = MaterialTheme.colorScheme.onSurfaceVariant, size = 14.dp)
    }
  }
}

@Composable
internal fun ColumnScope.MessageMediaPreview(request: MessagePreviewRequest,
  load: suspend (String, ConversationMedia) -> ByteArray, streaming: MessageMediaStreaming?, onClose: () -> Unit) {
  if (mediaPreviewKind(request.media) == "image") {
    MessageImageGallery(request, load, onClose)
    return
  }
  val context = LocalContext.current
  val activeMedia = request.media
  val video = mediaPreviewKind(activeMedia) == "video"
  val audio = mediaPreviewKind(activeMedia) == "audio"
  var retry by remember(request) { mutableStateOf(0) }
  var playbackFailed by remember(request, retry) { mutableStateOf(false) }
  val result by produceState<Result<MessagePreviewContent>?>(null, request.conversationId, activeMedia, retry) {
    value = null
    try {
      val url = if (video || audio) streaming?.playbackUrl?.invoke(request.conversationId, activeMedia) else null
      value = Result.success(if (url != null) MessagePreviewContent(Uri.parse(url))
      else MessagePreviewContent(bytes = load(request.conversationId, activeMedia)))
    } catch (cancelled: CancellationException) { throw cancelled }
    catch (error: Exception) { value = Result.failure(error) }
  }
  val export = rememberPreviewExport(activeMedia.mimeType.ifBlank { "application/octet-stream" })
  val preview = result?.getOrNull()
  val payload = preview?.bytes
  val source = preview?.source
  PreviewHeader(activeMedia.name, onClose, "message-media-preview-close") { dismiss ->
    DropdownMenuItem(text = { Text(stringResource(R.string.preview_download)) }, enabled = preview != null, onClick = {
      dismiss()
      if (payload != null) export(activeMedia.name) { it.write(payload) }
      else if (streaming != null && source != null) export(activeMedia.name) { output ->
        val destination = File.createTempFile("chat-media-export-", ".part", context.cacheDir)
        try {
          streaming.download(request.conversationId, activeMedia, destination)
          destination.inputStream().use { it.copyTo(output) }
        } finally { destination.delete() }
      }
    })
  }
  Column(modifier = Modifier.fillMaxWidth().weight(1f)
    .testTag("message-media-preview")) {
    if (result == null) {
      BrandLoadingPanel(
        modifier = Modifier.fillMaxSize()
          .padding(horizontal = XopcDesignTokens.PagePaddingX, vertical = 12.dp)
          .testTag("message-media-preview-loading"),
      )
    } else if (playbackFailed || preview == null) {
      Column(
        modifier = Modifier.fillMaxWidth().padding(horizontal = XopcDesignTokens.PagePaddingX, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
      ) {
        Text(stringResource(R.string.message_preview_unavailable), color = MaterialTheme.colorScheme.error,
          modifier = Modifier.testTag("message-media-preview-error"))
        if (audio || video) TextButton(onClick = { retry++ }) { Text(stringResource(R.string.music_retry)) }
      }
    } else if (video || audio) {
      if (source != null) {
        if (video) PreviewVideo(source, Modifier.fillMaxWidth().weight(1f), onError = { playbackFailed = true })
        else Box(Modifier.fillMaxWidth().padding(horizontal = XopcDesignTokens.PagePaddingX, vertical = 12.dp)) {
          AudioMessagePreview(source, onError = { playbackFailed = true })
        }
      } else if (payload != null) {
        MessageLocalMediaPreview(payload, activeMedia, video, Modifier.fillMaxWidth().weight(1f),
          onError = { playbackFailed = true })
      }
    } else if (payload == null) {
      Text(stringResource(R.string.message_preview_unavailable), color = MaterialTheme.colorScheme.error,
        modifier = Modifier.padding(horizontal = XopcDesignTokens.PagePaddingX, vertical = 12.dp))
    } else if (previewFileKind(activeMedia.name, activeMedia.mimeType) == PreviewFileKind.SVG) {
      FilePreviewContent(activeMedia.name, activeMedia.mimeType, payload,
        modifier = Modifier.fillMaxWidth().weight(1f))
    } else if (previewFileKind(activeMedia.name, activeMedia.mimeType) != PreviewFileKind.BINARY) {
      FilePreviewContent(activeMedia.name, activeMedia.mimeType, payload,
        modifier = Modifier.fillMaxWidth().weight(1f))
    } else {
      Box(Modifier.fillMaxWidth().padding(horizontal = XopcDesignTokens.PagePaddingX, vertical = 12.dp)) {
        BinaryMessagePreview(payload, activeMedia)
      }
    }

  }
}

internal data class MessageMediaStreaming(
  val playbackUrl: suspend (String, ConversationMedia) -> String?,
  val download: suspend (String, ConversationMedia, File) -> Unit,
)

private data class MessagePreviewContent(val source: Uri? = null, val bytes: ByteArray? = null)

private const val GALLERY_BITMAP_MAX_EXTENT = 2560
private const val GALLERY_THUMBNAIL_MAX_EXTENT = 160

internal fun galleryPagerSnapSpec() = spring<Float>(
  dampingRatio = Spring.DampingRatioNoBouncy,
  stiffness = 700f,
)

internal fun isGalleryThumbnailFullyVisible(
  itemOffset: Int,
  itemSize: Int,
  viewportStartOffset: Int,
  viewportEndOffset: Int,
  beforeContentPadding: Int,
  afterContentPadding: Int,
): Boolean {
  val contentStart = viewportStartOffset + beforeContentPadding
  val contentEnd = viewportEndOffset - afterContentPadding
  return itemOffset >= contentStart && itemOffset + itemSize <= contentEnd
}

@Composable
private fun ColumnScope.MessageImageGallery(request: MessagePreviewRequest,
  load: suspend (String, ConversationMedia) -> ByteArray, onClose: () -> Unit) {
  val gallery = request.imageGallery.takeIf { it.isNotEmpty() } ?: listOf(request.media)
  val pager = rememberPagerState(initialPage = gallery.indexOfFirst { it.id == request.media.id }.coerceAtLeast(0),
    pageCount = { gallery.size })
  val scope = rememberCoroutineScope()
  val context = LocalContext.current
  val sheetGestureController = LocalBottomSheetGestureController.current
  var zoomed by remember(request) { mutableStateOf(false) }
  val blockSheetGestures = gallery.size > 1 || zoomed
  DisposableEffect(sheetGestureController, blockSheetGestures) {
    if (blockSheetGestures) {
      sheetGestureController?.acquireBlock?.invoke()
    }
    onDispose {
      if (blockSheetGestures) {
        sheetGestureController?.releaseBlock?.invoke()
      }
    }
  }
  LaunchedEffect(pager.currentPage) { zoomed = false }
  val galleryCache = remember(request.conversationId, gallery) {
    val maxCacheKib = (Runtime.getRuntime().maxMemory() / 1024L / 8L)
      .toInt()
      .coerceIn(16 * 1024, 48 * 1024)
    BoundedMemoryLruCache<String, Bitmap>(
      maxCost = maxCacheKib,
      costOf = { bmp -> (bmp.allocationByteCount / 1024).coerceAtLeast(1) },
    )
  }
  val selectedImage = gallery[pager.currentPage.coerceIn(0, gallery.lastIndex)]
  val export = rememberPreviewExport(selectedImage.mimeType.ifBlank { "image/*" })
  val unavailableText = stringResource(R.string.message_preview_unavailable)
  PreviewHeader(selectedImage.name, onClose, "message-media-preview-close") { dismiss ->
    DropdownMenuItem(text = { Text(stringResource(R.string.sidebar_share_conversation)) }, onClick = {
      dismiss()
      scope.launch {
        runCatching {
          val bytes = load(request.conversationId, selectedImage)
          val file = withContext(Dispatchers.IO) {
            val directory = File(context.cacheDir, "message-media").apply { mkdirs() }
            directory.listFiles()?.sortedByDescending { it.lastModified() }?.drop(15)?.forEach { it.delete() }
            File.createTempFile("share-", mediaExtension(selectedImage.name), directory).apply { writeBytes(bytes) }
          }
          val uri = FileProvider.getUriForFile(context, "${context.packageName}.camera-capture", file)
          val intent = Intent(Intent.ACTION_SEND)
            .setType(selectedImage.mimeType.ifBlank { "image/*" })
            .putExtra(Intent.EXTRA_STREAM, uri)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          context.startActivity(Intent.createChooser(intent, selectedImage.name))
        }.onFailure {
          if (it is CancellationException) throw it
          xopcShowToast(context, unavailableText)
        }
      }
    })
    DropdownMenuItem(text = { Text(stringResource(R.string.preview_download)) }, onClick = {
      dismiss()
      export(selectedImage.name) { it.write(load(request.conversationId, selectedImage)) }
    })
  }
  val flingBehavior = PagerDefaults.flingBehavior(
    state = pager,
    snapPositionalThreshold = 0.28f,
    snapAnimationSpec = remember { galleryPagerSnapSpec() },
  )
  Column(Modifier.fillMaxWidth().weight(1f)
    .testTag("message-media-preview")) {
    Box(Modifier.fillMaxWidth().weight(1f)) {
    HorizontalPager(
      state = pager,
      modifier = Modifier.fillMaxSize().testTag("message-image-pager"),
      beyondViewportPageCount = 1,
      userScrollEnabled = !zoomed,
      flingBehavior = flingBehavior,
      overscrollEffect = null,
      key = { index -> "${gallery[index].id.ifBlank { gallery[index].uri }}#$index" },
    ) { page ->
      val media = gallery[page]
      val cacheKey = remember(media) { ChatThumbnailCache.bitmapKey(media, GALLERY_BITMAP_MAX_EXTENT) }
      val cached = remember(galleryCache, cacheKey) { galleryCache.get(cacheKey)?.takeUnless { it.isRecycled } }
      val bitmap by produceState<Result<android.graphics.Bitmap>?>(
        initialValue = cached?.let { Result.success(it) },
        cacheKey,
        request.conversationId,
      ) {
        val hit = galleryCache.get(cacheKey)?.takeUnless { it.isRecycled }
        if (hit != null) {
          value = Result.success(hit)
          return@produceState
        }
        value = null
        value = runCatching {
          val bytes = load(request.conversationId, media)
          withContext(Dispatchers.Default) {
            requireNotNull(decodeChatThumbnail(bytes, GALLERY_BITMAP_MAX_EXTENT))
          }.also { decoded ->
            galleryCache.put(cacheKey, decoded)
          }
        }.onFailure { if (it is CancellationException) throw it }
      }
      Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        val image = bitmap?.getOrNull()
        if (image != null) ZoomableMessageImage(
          bitmap = image,
          label = media.name,
          identity = media.id,
          active = page == pager.currentPage,
          modifier = Modifier.fillMaxSize(),
          onDismiss = null,
          onZoomChanged = { zoomed = it },
        )
        else if (bitmap == null) BrandLoadingPanel(modifier = Modifier.testTag("message-image-decoding"))
        else Text(stringResource(R.string.message_preview_unavailable), modifier = Modifier.testTag("message-media-preview-error"))
      }
    }
      val isUserInboundPhoto = selectedImage.uri.startsWith("media://inbound") ||
        selectedImage.uri.contains("media%3A%2F%2Finbound", ignoreCase = true)
      if (!isUserInboundPhoto) {
        AigcBadgePill(
          variant = AigcBadgeVariant.Media,
          overlayDark = true,
          modifier = Modifier.align(Alignment.TopStart).padding(14.dp),
        )
      }
    }
    if (gallery.size > 1 && !zoomed) {
      MessageGalleryThumbnailStrip(
        gallery = gallery,
        currentPage = pager.currentPage,
        conversationId = request.conversationId,
        load = load,
        onSelect = { target ->
          scope.launch { pager.scrollToPage(target.coerceIn(0, gallery.lastIndex)) }
        },
      )
    }
    if (gallery.size > 1) Row(
      Modifier.fillMaxWidth().padding(horizontal = XopcDesignTokens.PagePaddingX, vertical = 10.dp),
      horizontalArrangement = Arrangement.SpaceBetween,
      verticalAlignment = Alignment.CenterVertically,
    ) {
      OutlinedButton(onClick = { scope.launch { pager.scrollToPage((pager.currentPage - 1).coerceAtLeast(0)) } },
        enabled = pager.currentPage > 0, modifier = Modifier.testTag("message-image-previous")) {
        Text(stringResource(R.string.message_previous_image))
      }
      Text(
        "${pager.currentPage + 1} / ${gallery.size}",
        style = MaterialTheme.typography.labelLarge.copy(fontFeatureSettings = "tnum"),
      )
      OutlinedButton(onClick = { scope.launch { pager.scrollToPage((pager.currentPage + 1).coerceAtMost(gallery.lastIndex)) } },
        enabled = pager.currentPage < gallery.lastIndex, modifier = Modifier.testTag("message-image-next")) {
        Text(stringResource(R.string.message_next_image))
      }
    }

  }
}

@Composable
private fun MessageGalleryThumbnailStrip(
  gallery: List<ConversationMedia>,
  currentPage: Int,
  conversationId: String,
  load: suspend (String, ConversationMedia) -> ByteArray,
  onSelect: (Int) -> Unit,
) {
  val listState = rememberLazyListState()
  val activeColor = LocalChatColors.current.action
  LaunchedEffect(currentPage) {
    val target = currentPage.coerceIn(0, gallery.lastIndex)
    val layoutInfo = listState.layoutInfo
    val visible = layoutInfo.visibleItemsInfo.firstOrNull { it.index == target }
    val fullyVisible = visible != null && isGalleryThumbnailFullyVisible(
      itemOffset = visible.offset,
      itemSize = visible.size,
      viewportStartOffset = layoutInfo.viewportStartOffset,
      viewportEndOffset = layoutInfo.viewportEndOffset,
      beforeContentPadding = layoutInfo.beforeContentPadding,
      afterContentPadding = layoutInfo.afterContentPadding,
    )
    if (!fullyVisible) {
      runCatching { listState.scrollToItem(target) }
    }
  }
  LazyRow(
    state = listState,
    modifier = Modifier.fillMaxWidth().padding(top = 6.dp).testTag("message-image-thumbnail-strip"),
    contentPadding = PaddingValues(horizontal = XopcDesignTokens.PagePaddingX),
    horizontalArrangement = Arrangement.spacedBy(8.dp),
    verticalAlignment = Alignment.CenterVertically,
    overscrollEffect = null,
  ) {
    itemsIndexed(gallery, key = { index, item -> "thumb-${item.id.ifBlank { item.uri }}#$index" }) { index, media ->
      val thumbCacheKey = remember(media) { ChatThumbnailCache.bitmapKey(media, GALLERY_THUMBNAIL_MAX_EXTENT) }
      val cachedThumb = remember(thumbCacheKey) { ChatThumbnailCache.getBitmap(media, GALLERY_THUMBNAIL_MAX_EXTENT) }
      val thumb by produceState<android.graphics.Bitmap?>(
        initialValue = cachedThumb,
        thumbCacheKey,
        conversationId,
      ) {
        val hit = ChatThumbnailCache.getBitmap(media, GALLERY_THUMBNAIL_MAX_EXTENT)
        if (hit != null) {
          value = hit
          return@produceState
        }
        value = runCatching {
          val bytes = load(conversationId, media)
          withContext(Dispatchers.Default) {
            decodeChatThumbnail(bytes, GALLERY_THUMBNAIL_MAX_EXTENT)
          }?.also { decoded ->
            ChatThumbnailCache.putBitmap(media, GALLERY_THUMBNAIL_MAX_EXTENT, decoded)
          }
        }.onFailure { if (it is CancellationException) throw it }.getOrNull()
      }
      val selected = index == currentPage
      Box(
        modifier = Modifier
          .size(48.dp)
          .clip(themedCorners(10))
          .background(if (selected) activeColor else Color.Transparent)
          .padding(2.dp)
          .clip(themedCorners(8))
          .background(MaterialTheme.colorScheme.surfaceContainerHigh)
          .clickable { onSelect(index) }
          .testTag("message-image-thumb-$index"),
        contentAlignment = Alignment.Center,
      ) {
        val loadedThumb = thumb
        if (loadedThumb != null) {
          val thumbBitmap = remember(loadedThumb) { loadedThumb.asImageBitmap() }
          androidx.compose.foundation.Image(
            bitmap = thumbBitmap,
            contentDescription = media.name,
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize(),
          )
        }
      }
    }
  }
}

@Composable
internal fun ZoomableMessageImage(
  bitmap: android.graphics.Bitmap,
  label: String,
  identity: String,
  active: Boolean,
  modifier: Modifier = Modifier.fillMaxWidth().height(420.dp),
  onDismiss: (() -> Unit)? = null,
  onZoomChanged: (Boolean) -> Unit,
) {
  val imageBitmap = remember(bitmap) { bitmap.asImageBitmap() }
  var zoom by remember(identity) { mutableFloatStateOf(1f) }
  var offsetX by remember(identity) { mutableFloatStateOf(0f) }
  var offsetY by remember(identity) { mutableFloatStateOf(0f) }
  var dismissY by remember(identity) { mutableFloatStateOf(0f) }
  var animJob by remember(identity) { mutableStateOf<Job?>(null) }
  val scope = rememberCoroutineScope()
  val motionAllowed = rememberMotionAllowed()
  val latestActive by rememberUpdatedState(active)
  val latestBitmap by rememberUpdatedState(bitmap)
  val latestMotionAllowed by rememberUpdatedState(motionAllowed)
  val zoomChanged by rememberUpdatedState(onZoomChanged)
  val latestOnDismiss by rememberUpdatedState(onDismiss)
  val dismissThresholdPx = with(LocalDensity.current) { 110.dp.toPx() }
  LaunchedEffect(active) {
    if (!active && (animJob != null || zoom != 1f || offsetX != 0f || offsetY != 0f || dismissY != 0f)) {
      animJob?.cancel()
      animJob = null
      zoom = 1f
      offsetX = 0f
      offsetY = 0f
      dismissY = 0f
      zoomChanged(false)
    }
  }
  val dismissFraction = (abs(dismissY) / (dismissThresholdPx * 2f)).coerceIn(0f, 0.35f)
  Box(modifier.clipToBounds()) {
    androidx.compose.foundation.Image(imageBitmap, label,
      modifier = Modifier.fillMaxSize()
        .graphicsLayer {
          val scale = zoom * (1f - dismissFraction * 0.25f)
          scaleX = scale
          scaleY = scale
          translationX = offsetX
          translationY = offsetY + dismissY
          alpha = 1f - dismissFraction
        }
        .testTag(if (active) "message-media-preview-image" else "message-media-preview-cached-$identity"),
      contentScale = ContentScale.Fit)
    Box(
      Modifier.matchParentSize()
        .pointerInput(identity) {
          fun clamp(candidate: Offset, scale: Float): Offset {
            val currentBitmap = latestBitmap
            val fit = minOf(size.width.toFloat() / currentBitmap.width, size.height.toFloat() / currentBitmap.height)
            val limitX = ((currentBitmap.width * fit * scale - size.width) / 2).coerceAtLeast(0f)
            val limitY = ((currentBitmap.height * fit * scale - size.height) / 2).coerceAtLeast(0f)
            return Offset(candidate.x.coerceIn(-limitX, limitX), candidate.y.coerceIn(-limitY, limitY))
          }
          detectTapGestures(
            onDoubleTap = { tap ->
              if (!latestActive) return@detectTapGestures
              animJob?.cancel()
              val startZoom = zoom
              val startX = offsetX
              val startY = offsetY
              val targetScale = if (startZoom > 1.05f) 1f else 2f
              val targetOffset = if (targetScale <= 1.01f) {
                Offset.Zero
              } else {
                clamp(
                  Offset(size.width / 2f - tap.x, size.height / 2f - tap.y),
                  targetScale,
                )
              }
              zoomChanged(targetScale > 1.01f)
              if (!latestMotionAllowed) {
                zoom = targetScale
                offsetX = targetOffset.x
                offsetY = targetOffset.y
              } else {
                animJob = scope.launch {
                  val progress = Animatable(0f)
                  progress.animateTo(1f, tween(XopcMotionTokens.MicroMs, easing = XopcMotionTokens.StandardEasing)) {
                    val t = value
                    zoom = startZoom + (targetScale - startZoom) * t
                    offsetX = startX + (targetOffset.x - startX) * t
                    offsetY = startY + (targetOffset.y - startY) * t
                  }
                }
              }
            },
          )
        }
        .pointerInput(identity, dismissThresholdPx) {
          fun clamp(candidate: Offset, scale: Float): Offset {
            val currentBitmap = latestBitmap
            val fit = minOf(size.width.toFloat() / currentBitmap.width, size.height.toFloat() / currentBitmap.height)
            val limitX = ((currentBitmap.width * fit * scale - size.width) / 2).coerceAtLeast(0f)
            val limitY = ((currentBitmap.height * fit * scale - size.height) / 2).coerceAtLeast(0f)
            return Offset(candidate.x.coerceIn(-limitX, limitX), candidate.y.coerceIn(-limitY, limitY))
          }
          awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            var totalDragX = 0f
            var totalDragY = 0f
            var movedPastSlop = false
            var verticalDismissLocked = false
            var horizontalRejected = false
            do {
              val event = awaitPointerEvent()
              val pressedCount = event.changes.count { it.pressed }
              if (latestActive && pressedCount > 1) {
                animJob?.cancel()
                verticalDismissLocked = false
                dismissY = 0f
                val next = (zoom * event.calculateZoom()).coerceIn(1f, 3f)
                val center = event.calculateCentroid(useCurrent = false) - Offset(size.width / 2f, size.height / 2f)
                val currentOffset = Offset(offsetX, offsetY)
                if (center.x.isFinite() && center.y.isFinite()) {
                  val clamped = clamp(center - (center - currentOffset) * (next / zoom) + event.calculatePan(), next)
                  offsetX = clamped.x
                  offsetY = clamped.y
                }
                zoom = next
                zoomChanged(next > 1.01f)
                event.changes.forEach { it.consume() }
              } else if (latestActive && pressedCount == 1) {
                val pan = event.calculatePan()
                totalDragX += pan.x
                totalDragY += pan.y
                if (!movedPastSlop && Offset(totalDragX, totalDragY).getDistance() > viewConfiguration.touchSlop) {
                  movedPastSlop = true
                }
                if (zoom > 1.01f) {
                  // Only consume once pointer actually drags so stationary double-tap UP passes reach detectTapGestures.
                  if (movedPastSlop) {
                    animJob?.cancel()
                    val clamped = clamp(Offset(offsetX + pan.x, offsetY + pan.y), zoom)
                    offsetX = clamped.x
                    offsetY = clamped.y
                    event.changes.forEach { it.consume() }
                  }
                } else if (latestOnDismiss != null && movedPastSlop && !horizontalRejected) {
                  if (!verticalDismissLocked) {
                    if (totalDragY > 0f && totalDragY > abs(totalDragX) * 1.25f) {
                      verticalDismissLocked = true
                      animJob?.cancel()
                    } else {
                      horizontalRejected = true
                    }
                  }
                  if (verticalDismissLocked) {
                    dismissY = (dismissY + pan.y).coerceAtLeast(0f)
                    event.changes.forEach { it.consume() }
                  }
                }
              }
            } while (event.changes.any { it.pressed })
            if (verticalDismissLocked) {
              if (dismissY >= dismissThresholdPx) {
                dismissY = 0f
                latestOnDismiss?.invoke()
              } else if (dismissY > 0f) {
                val startDismiss = dismissY
                if (!latestMotionAllowed) {
                  dismissY = 0f
                } else {
                  animJob = scope.launch {
                    val anim = Animatable(startDismiss)
                    anim.animateTo(0f, tween(XopcMotionTokens.MicroMs, easing = XopcMotionTokens.StandardEasing)) {
                      dismissY = value
                    }
                  }
                }
              }
            }
          }
        },
    )
  }
}

@Composable
private fun MessageLocalMediaPreview(bytes: ByteArray, media: ConversationMedia, video: Boolean,
  modifier: Modifier, onError: () -> Unit) {
  val context = LocalContext.current
  var path by remember(media) { mutableStateOf<File?>(null) }
  LaunchedEffect(media, bytes) {
    var temporary: File? = null
    try {
      temporary = File.createTempFile("media-preview-", mediaExtension(media.name), context.cacheDir)
      withContext(Dispatchers.IO) { temporary.writeBytes(bytes) }
      path = temporary
      kotlinx.coroutines.awaitCancellation()
    } catch (error: kotlinx.coroutines.CancellationException) {
      throw error
    } catch (_: Exception) {
      onError()
    } finally {
      temporary?.delete()
    }
  }
  val file = path
  if (file != null) {
    if (video) PreviewVideo(file, modifier, onError = onError)
    else Box(Modifier.fillMaxWidth().padding(horizontal = XopcDesignTokens.PagePaddingX, vertical = 12.dp)) {
      AudioMessagePreview(Uri.fromFile(file), onError)
    }
  }
  else BrandLoadingPanel(modifier = modifier)
}

@Composable
private fun BinaryMessagePreview(payload: ByteArray, media: ConversationMedia) {
  val context = LocalContext.current
  val scope = rememberCoroutineScope()
  var error by remember(media.id) { mutableStateOf(false) }
  Column(modifier = Modifier.fillMaxWidth().testTag("message-media-preview-binary"),
    verticalArrangement = Arrangement.spacedBy(12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
    Text(mediaSymbol(media), style = MaterialTheme.typography.headlineMedium,
      color = MaterialTheme.colorScheme.onSurfaceVariant)
    Text(stringResource(R.string.message_preview_unsupported),
      color = MaterialTheme.colorScheme.onSurfaceVariant)
    OutlinedButton(onClick = {
      scope.launch {
        error = false
        runCatching {
          val file = withContext(Dispatchers.IO) {
            val directory = File(context.cacheDir, "message-media").apply { mkdirs() }
            directory.listFiles()?.sortedByDescending { it.lastModified() }?.drop(15)?.forEach { it.delete() }
            File.createTempFile("open-", mediaExtension(media.name), directory).apply { writeBytes(payload) }
          }
          val uri = FileProvider.getUriForFile(context, "${context.packageName}.camera-capture", file)
          val intent = Intent(Intent.ACTION_VIEW).setDataAndType(uri, media.mimeType.ifBlank { "application/octet-stream" })
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
          context.startActivity(Intent.createChooser(intent, media.name))
        }.onFailure { error = true }
      }
    }, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("message-media-open-system")) {
      Text(stringResource(R.string.message_open_with_app))
    }
    if (error) Text(stringResource(R.string.message_open_with_app_error), color = MaterialTheme.colorScheme.error)
  }
}

@Composable
private fun AudioMessagePreview(source: Uri, onError: () -> Unit) {
  val context = LocalContext.current
  val latestError by rememberUpdatedState(onError)
  var player by remember(source) { mutableStateOf<MediaPlayer?>(null) }
  var playing by remember(source) { mutableStateOf(false) }
  var durationMs by remember(source) { mutableStateOf(0) }
  var positionMs by remember(source) { mutableStateOf(0) }
  var scrubMs by remember(source) { mutableStateOf<Float?>(null) }
  DisposableEffect(source) {
    val native = MediaPlayer()
    try {
      native.setOnPreparedListener {
        durationMs = it.duration.coerceAtLeast(0)
        player = it
      }
      native.setOnErrorListener { _, _, _ -> latestError(); true }
      native.setOnCompletionListener {
        playing = false
        positionMs = durationMs
      }
      native.setOnSeekCompleteListener { runCatching { positionMs = it.currentPosition } }
      native.setDataSource(context, source, XopcLinkLoopback.playerHeaders(source.toString()))
      native.prepareAsync()
    } catch (_: Exception) {
      latestError()
    }
    onDispose { native.release() }
  }
  LaunchedEffect(player, playing) {
    while (playing) {
      player?.let { runCatching { positionMs = it.currentPosition } }
      delay(200)
    }
  }
  val ready = player
  val seekLabel = stringResource(R.string.music_seek)
  Column(modifier = Modifier.fillMaxWidth().testTag("message-media-preview-audio"),
    verticalArrangement = Arrangement.spacedBy(12.dp)) {
    if (ready == null) {
      BrandLoadingPanel(minHeight = 120.dp)
    } else {
      Slider(
        value = (scrubMs ?: positionMs.toFloat()).coerceIn(0f, durationMs.toFloat()),
        onValueChange = { scrubMs = it },
        onValueChangeFinished = {
          scrubMs?.let { target ->
            positionMs = target.toInt()
            runCatching { ready.seekTo(positionMs.toLong(), MediaPlayer.SEEK_CLOSEST) }
              .onFailure { latestError() }
          }
          scrubMs = null
        },
        valueRange = 0f..durationMs.coerceAtLeast(1).toFloat(),
        enabled = durationMs > 0,
        modifier = Modifier.semantics { contentDescription = seekLabel }.testTag("message-audio-progress"),
      )
      Text("${videoPlaybackTime(positionMs)} / ${videoPlaybackTime(durationMs)}",
        style = MaterialTheme.typography.labelMedium)
      OutlinedButton(onClick = {
        runCatching {
          if (playing) ready.pause() else {
            if (durationMs > 0 && positionMs >= durationMs) ready.seekTo(0)
            ready.start()
          }
          playing = !playing
        }.onFailure {
          playing = false
          latestError()
        }
      }, modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).testTag("message-audio-toggle")) {
        Text(stringResource(if (playing) R.string.message_audio_pause else R.string.message_audio_play))
      }
    }
  }
}

private fun mediaDetail(mimeType: String, size: Long): String {
  val type = mimeType.ifBlank { "file" }
  if (size <= 0) return type
  val formatted = if (size >= 1024 * 1024) "%.1f MB".format(size / (1024.0 * 1024.0))
  else if (size >= 1024) "%.1f KB".format(size / 1024.0) else "$size B"
  return "$type · $formatted"
}

private fun mediaShortSize(size: Long): String = when {
  size <= 0 -> ""
  size >= 1024 * 1024 -> "%.1f MB".format(size / (1024.0 * 1024.0))
  size >= 1024 -> "%.1f KB".format(size / 1024.0)
  else -> "$size B"
}

private fun mediaSymbol(media: ConversationMedia): String = when {
  media.mimeType == "application/pdf" || media.name.endsWith(".pdf", ignoreCase = true) -> "PDF"
  mediaPreviewKind(media) == "video" -> "▶"
  mediaPreviewKind(media) == "text" -> "TXT"
  else -> "▤"
}

private fun mediaPreviewKind(media: ConversationMedia): String {
  val mimeType = media.mimeType.lowercase()
  val extension = media.name.substringAfterLast('.', "").lowercase()
  return when {
    mimeType.startsWith("image/") || media.type == "image" ||
      extension in setOf("png", "jpg", "jpeg", "gif", "webp", "bmp", "heic", "svg") -> "image"
    mimeType.startsWith("audio/") || media.type == "audio" ||
      extension in setOf("mp3", "m4a", "aac", "wav", "ogg", "opus", "flac") -> "audio"
    mimeType.startsWith("video/") || media.type == "video" || extension in setOf("mp4", "mov", "mkv", "webm") -> "video"
    mimeType.startsWith("text/") || mimeType in setOf("application/json", "application/xml") ||
      extension in setOf("txt", "md", "markdown", "json", "csv", "html", "htm", "xml", "log") -> "text"
    else -> "binary"
  }
}

private fun mediaExtension(name: String): String = name.substringAfterLast('.', "tmp")
  .take(8).filter { it.isLetterOrDigit() }.ifBlank { "tmp" }.let { ".$it" }

private const val MAX_CHAT_SVG_BYTES = 2 * 1024 * 1024
private const val MAX_CHAT_SVG_RASTER_PIXELS = 2048
private val chatSvgRootPattern = Regex("<svg(?:\\s|>)", RegexOption.IGNORE_CASE)
private val chatSvgEntityPattern = Regex("<!\\s*(DOCTYPE|ENTITY)\\b", RegexOption.IGNORE_CASE)

internal data class ChatSvgRasterPlan(
  val targetWidth: Int,
  val targetHeight: Int,
  val syntheticViewBoxWidth: Float?,
  val syntheticViewBoxHeight: Float?,
  val applyDefaultPreserveAspectRatio: Boolean,
)

internal fun planChatSvgRaster(
  viewBoxWidth: Float?,
  viewBoxHeight: Float?,
  documentWidth: Float,
  documentHeight: Float,
  hasPreserveAspectRatio: Boolean,
  maxPixel: Int,
): ChatSvgRasterPlan {
  val hasValidViewBox = viewBoxWidth != null && viewBoxHeight != null &&
    viewBoxWidth.isFinite() && viewBoxHeight.isFinite() &&
    viewBoxWidth > 0f && viewBoxHeight > 0f
  val hasValidDocument = documentWidth.isFinite() && documentHeight.isFinite() &&
    documentWidth > 0f && documentHeight > 0f
  val sourceWidth = when {
    hasValidViewBox -> viewBoxWidth
    hasValidDocument -> documentWidth
    else -> 1f
  }
  val sourceHeight = when {
    hasValidViewBox -> viewBoxHeight
    hasValidDocument -> documentHeight
    else -> 1f
  }
  val targetMax = maxPixel.coerceIn(1, MAX_CHAT_SVG_RASTER_PIXELS).toFloat()
  val scale = targetMax / maxOf(sourceWidth, sourceHeight)
  return ChatSvgRasterPlan(
    targetWidth = (sourceWidth * scale).roundToInt().coerceAtLeast(1),
    targetHeight = (sourceHeight * scale).roundToInt().coerceAtLeast(1),
    syntheticViewBoxWidth = if (!hasValidViewBox && hasValidDocument) documentWidth else null,
    syntheticViewBoxHeight = if (!hasValidViewBox && hasValidDocument) documentHeight else null,
    applyDefaultPreserveAspectRatio = !hasPreserveAspectRatio,
  )
}

internal fun extractSafeChatSvgText(bytes: ByteArray): String? {
  if (bytes.isEmpty() || bytes.size > MAX_CHAT_SVG_BYTES) return null
  val first = bytes[0].toInt() and 0xFF
  if (first != 0x3C && first != 0xEF && first != 0x20 && first != 0x09 && first != 0x0A && first != 0x0D) {
    return null
  }
  val text = bytes.decodeToString()
  if (!chatSvgRootPattern.containsMatchIn(text)) return null
  if (chatSvgEntityPattern.containsMatchIn(text)) return null
  return text
}

private fun decodeChatSvgBitmap(text: String, maxPixel: Int): Bitmap? = runCatching {
  val svg = SVG.getFromString(text)
  val viewBox = svg.documentViewBox
  val plan = planChatSvgRaster(
    viewBoxWidth = viewBox?.width(),
    viewBoxHeight = viewBox?.height(),
    documentWidth = svg.documentWidth,
    documentHeight = svg.documentHeight,
    hasPreserveAspectRatio = svg.documentPreserveAspectRatio != null,
    maxPixel = maxPixel,
  )
  if (plan.syntheticViewBoxWidth != null && plan.syntheticViewBoxHeight != null) {
    svg.setDocumentViewBox(0f, 0f, plan.syntheticViewBoxWidth, plan.syntheticViewBoxHeight)
  }
  svg.setDocumentWidth(plan.targetWidth.toFloat())
  svg.setDocumentHeight(plan.targetHeight.toFloat())
  if (plan.applyDefaultPreserveAspectRatio) {
    svg.setDocumentPreserveAspectRatio(PreserveAspectRatio.LETTERBOX)
  }
  val bitmap = Bitmap.createBitmap(plan.targetWidth, plan.targetHeight, Bitmap.Config.ARGB_8888)
  val options = RenderOptions.create().viewPort(0f, 0f, plan.targetWidth.toFloat(), plan.targetHeight.toFloat())
  svg.renderToCanvas(Canvas(bitmap), options)
  bitmap
}.getOrNull()

internal fun decodeChatThumbnail(bytes: ByteArray, maxPixel: Int): android.graphics.Bitmap? = runCatching {
  extractSafeChatSvgText(bytes)?.let { svgText ->
    return@runCatching decodeChatSvgBitmap(svgText, maxPixel)
  }
  val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
  BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
  if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return@runCatching null
  val limit = maxPixel.coerceAtLeast(1)
  var sample = 1
  while (maxOf(bounds.outWidth, bounds.outHeight) / sample > limit) sample *= 2
  BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
}.getOrNull()
