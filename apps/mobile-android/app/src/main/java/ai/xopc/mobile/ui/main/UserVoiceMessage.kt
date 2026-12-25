package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.ConversationMedia
import ai.xopc.mobile.gateway.XopcLinkLoopback
import ai.xopc.mobile.theme.LocalChatColors
import ai.xopc.mobile.theme.themedCorners
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import java.io.File
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.sin
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

private fun voiceWaveformEnvelope(seed: String, count: Int = 24): List<Float> {
  val hash = seed.hashCode()
  return List(count) { i ->
    val phase = ((hash ushr (i % 16)) and 0xFF) / 255f
    val wave = abs(sin((i * 0.52 + phase * 3.14159)))
    (0.24f + wave.toFloat() * 0.72f).coerceIn(0.22f, 0.96f)
  }
}

/** Compact in-bubble playback with inline 24-bar progress waveform, tabular duration, AudioFocus, and noisy-audio guard. */
@OptIn(androidx.compose.foundation.ExperimentalFoundationApi::class)
@Composable
internal fun UserVoiceMessage(media: ConversationMedia,
  load: (suspend (ConversationMedia) -> ByteArray)?, onLongPress: () -> Unit, modifier: Modifier = Modifier,
  loadPlaybackUrl: (suspend (ConversationMedia) -> String?)? = null) {
  val context = LocalContext.current
  val view = LocalView.current
  val audioManager = remember(context) { context.getSystemService(Context.AUDIO_SERVICE) as AudioManager }
  var requestCount by remember(media) { mutableIntStateOf(0) }
  var playing by remember(media) { mutableStateOf(false) }
  var completed by remember(media) { mutableStateOf(false) }
  var playbackFailed by remember(media) { mutableStateOf(false) }
  val unavailable = stringResource(R.string.message_preview_unavailable)
  var positionMs by remember(media) { mutableIntStateOf(0) }
  var draggingFraction by remember(media) { mutableStateOf<Float?>(null) }
  val waveformBars = remember(media.id, media.name, media.size) {
    voiceWaveformEnvelope("${media.id}:${media.name}:${media.size}")
  }
  val audioAttributes = remember {
    AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_MEDIA)
      .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
      .build()
  }
  val resource by produceState<Result<MediaPlayer>?>(null, media, requestCount) {
    if (requestCount == 0) return@produceState
    value = null
    var file: File? = null
    var native: MediaPlayer? = null
    try {
      val url = loadPlaybackUrl?.invoke(media)
      val source = if (url != null) Uri.parse(url) else {
        val payload = requireNotNull(load) { "MEDIA_UNAVAILABLE" }.invoke(media)
        withContext(NonCancellable + Dispatchers.IO) {
          val cached = File.createTempFile("voice-", ".audio", context.cacheDir)
          file = cached
          cached.writeBytes(payload)
          Uri.fromFile(cached)
        }
      }
      val player = MediaPlayer()
      native = player
      player.setAudioAttributes(audioAttributes)
      player.setDataSource(context, source, XopcLinkLoopback.playerHeaders(source.toString()))
      suspendCancellableCoroutine { continuation ->
        player.setOnPreparedListener { if (continuation.isActive) continuation.resume(Unit) }
        player.setOnErrorListener { _, _, _ ->
          if (continuation.isActive) continuation.resumeWithException(IllegalStateException("MEDIA_UNAVAILABLE"))
          true
        }
        player.prepareAsync()
      }
      player.setOnCompletionListener {
        playing = false
        completed = true
        positionMs = runCatching { it.duration }.getOrDefault(positionMs).coerceAtLeast(0)
      }
      player.setOnSeekCompleteListener {
        runCatching { positionMs = it.currentPosition }
      }
      player.setOnErrorListener { _, _, _ ->
        playing = false
        playbackFailed = true
        xopcShowToast(context, unavailable)
        true
      }
      player.start()
      playing = true
      completed = false
      positionMs = 0
      value = Result.success(player)
      awaitCancellation()
    } catch (error: CancellationException) {
      throw error
    } catch (error: Exception) {
      value = Result.failure(error)
      xopcShowToast(context, unavailable)
    } finally {
      native?.release()
      file?.delete()
    }
  }
  val ready = resource?.getOrNull()
  DisposableEffect(playing, ready) {
    val activePlayer = ready
    if (!playing || activePlayer == null) return@DisposableEffect onDispose {}
    val mainHandler = Handler(Looper.getMainLooper())
    val focus = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
      .setAudioAttributes(audioAttributes)
      .setOnAudioFocusChangeListener({ change ->
        if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
          runCatching { if (activePlayer.isPlaying) activePlayer.pause() }
          playing = false
        }
      }, mainHandler)
      .build()
    val granted = runCatching { audioManager.requestAudioFocus(focus) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED }
      .getOrDefault(false)
    if (!granted) {
      runCatching { if (activePlayer.isPlaying) activePlayer.pause() }
      playing = false
      return@DisposableEffect onDispose {}
    }
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(ctx: Context?, intent: Intent?) {
        if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) {
          runCatching { if (activePlayer.isPlaying) activePlayer.pause() }
          playing = false
        }
      }
    }
    ContextCompat.registerReceiver(
      context,
      receiver,
      IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
      ContextCompat.RECEIVER_NOT_EXPORTED,
    )
    onDispose {
      runCatching { context.unregisterReceiver(receiver) }
      runCatching { audioManager.abandonAudioFocusRequest(focus) }
    }
  }
  LaunchedEffect(ready, playing) {
    while (playing) {
      ready?.let { runCatching { positionMs = it.currentPosition } }
      delay(120)
    }
  }
  val busy = requestCount > 0 && resource == null
  val failed = playbackFailed || resource?.isFailure == true
  val foreground = if (failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface
  val secondary = MaterialTheme.colorScheme.onSurfaceVariant
  val accent = LocalChatColors.current.action
  val duration = ready?.let { runCatching { it.duration.takeIf { d -> d > 0 }?.div(1000.0) }.getOrNull() }
    ?: media.durationSeconds ?: 0.0
  val durationMs = (duration * 1000.0).toFloat()
  val liveProgress = if (durationMs > 0f) {
    draggingFraction ?: (positionMs.toFloat() / durationMs).coerceIn(0f, 1f)
  } else 0f
  val latestReady by rememberUpdatedState(ready)
  val latestDurationMs by rememberUpdatedState(durationMs)
  val seekToFraction: (Float) -> Unit = { fraction ->
    val player = latestReady
    if (player != null && latestDurationMs > 0f) {
      val clamped = fraction.coerceIn(0f, 1f)
      val targetMs = (clamped * latestDurationMs).toInt()
      positionMs = targetMs
      if (clamped < 0.99f) completed = false
      runCatching { player.seekTo(targetMs.toLong(), MediaPlayer.SEEK_CLOSEST) }
        .onFailure { playbackFailed = true; playing = false }
    }
  }
  val displaySeconds = if (playing && duration > 0) {
    val currentSec = (liveProgress * duration).toDouble()
    ceil((duration - currentSec).coerceAtLeast(0.0)).toInt().coerceAtLeast(1)
  } else {
    ceil(duration).toInt().coerceAtLeast(1)
  }
  Column(modifier) {
    Row(modifier = Modifier.fillMaxWidth().height(48.dp)
      .clip(themedCorners(12))
      .testTag("message-audio-${media.id}")
      .combinedClickable(onLongClick = onLongPress,
        onClickLabel = stringResource(if (playing) R.string.message_audio_pause else R.string.message_audio_play), onClick = {
        if (busy || load == null && loadPlaybackUrl == null) return@combinedClickable
        XopcHaptics.click(view)
        if (failed) {
          requestCount++
          playbackFailed = false
        } else if (ready == null) requestCount++
        else runCatching {
          if (playing) ready.pause()
          else {
            if (completed) { ready.seekTo(0); completed = false }
            ready.start()
          }
          playing = !playing
        }.onFailure { playbackFailed = true; playing = false }
      }).padding(horizontal = 10.dp),
      horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
      if (busy) BrandLoadingIndicator(modifier = Modifier.size(20.dp))
      else if (playing) Canvas(Modifier.size(24.dp).testTag("message-audio-playing-${media.id}")) {
        drawCircle(foreground)
        val side = 8.dp.toPx()
        drawRect(secondary, topLeft = Offset((size.width - side) / 2, (size.height - side) / 2),
          size = Size(side, side))
      } else Icon(painterResource(R.drawable.action_speaker), contentDescription = null,
        tint = foreground, modifier = Modifier.size(24.dp))
      Canvas(
        Modifier
          .weight(1f)
          .height(30.dp)
          .pointerInput(media.id, ready != null && durationMs > 0f) {
            if (ready == null || durationMs <= 0f) return@pointerInput
            detectHorizontalDragGestures(
              onDragStart = { start ->
                if (size.width > 0) draggingFraction = (start.x / size.width.toFloat()).coerceIn(0f, 1f)
              },
              onHorizontalDrag = { change, _ ->
                if (size.width > 0) {
                  change.consume()
                  draggingFraction = (change.position.x / size.width.toFloat()).coerceIn(0f, 1f)
                }
              },
              onDragEnd = {
                draggingFraction?.let { fraction ->
                  XopcHaptics.selection(view)
                  seekToFraction(fraction)
                }
                draggingFraction = null
              },
              onDragCancel = { draggingFraction = null },
            )
          },
      ) {
        val count = waveformBars.size
        val step = size.width / count.toFloat()
        val stroke = (step * 0.48f).coerceIn(2.dp.toPx(), 3.dp.toPx())
        val activeBars = if (ready != null || playing || completed) (liveProgress * count).toInt() else -1
        waveformBars.forEachIndexed { index, amp ->
          val x = step * (index + 0.5f)
          val half = (size.height * 0.44f * amp).coerceAtLeast(2.dp.toPx())
          val barColor = if (index <= activeBars && liveProgress > 0f) accent else secondary.copy(alpha = 0.55f)
          drawLine(
            color = barColor,
            start = Offset(x, size.height / 2f - half),
            end = Offset(x, size.height / 2f + half),
            strokeWidth = stroke,
            cap = StrokeCap.Round,
          )
        }
      }
      if (duration > 0) Text(
        text = "${displaySeconds}″",
        style = MaterialTheme.typography.labelMedium.copy(fontSize = 13.sp, fontFeatureSettings = "tnum"),
        color = secondary,
        modifier = Modifier.testTag("message-audio-duration-${media.id}"),
      )
    }
  }
}
