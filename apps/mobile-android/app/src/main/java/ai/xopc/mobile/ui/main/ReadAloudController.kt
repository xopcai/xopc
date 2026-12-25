package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.MobileCacheManager
import ai.xopc.mobile.gateway.speechChunks
import ai.xopc.mobile.gateway.speechLanguage
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import androidx.core.content.ContextCompat
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.File
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.supervisorScope
import kotlinx.coroutines.withContext
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

internal data class ReadAloudUiState(
  val phase: String = "idle",
  val sourceId: String = "",
  val error: String = "",
  val segment: Int = 0,
  val segmentCount: Int = 0,
  val continuousEnabled: Boolean = false,
)

internal data class ChatSpeechScope(
  val gatewayId: String,
  val conversationId: String,
  val transcriptId: String?,
)

internal data class ChatSpeechReply(val id: String, val text: String)

internal data class ReadAloudPosition(
  val chunk: Int = 0,
  val offset: Int = 0,
  val autoplay: Boolean = true,
)

internal interface ReadAloudAudioSink {
  suspend fun play(
    bytes: ByteArray,
    position: ReadAloudPosition,
    onPhaseChanged: (String) -> Unit,
    onFocusLoss: () -> Unit,
    onTransientPause: () -> Unit,
  )

  fun currentPositionMs(): Int?
  fun togglePause(): String?
  fun releaseOutput()
}

private class MediaPlayerReadAloudSink(
  private val context: Context,
  private val scope: CoroutineScope,
) : ReadAloudAudioSink {
  private var player: MediaPlayer? = null
  private var file: File? = null
  private var focus: AudioFocusRequest? = null
  private var noisyReceiver: BroadcastReceiver? = null
  private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager

  override suspend fun play(
    bytes: ByteArray,
    position: ReadAloudPosition,
    onPhaseChanged: (String) -> Unit,
    onFocusLoss: () -> Unit,
    onTransientPause: () -> Unit,
  ) {
    val output = File(context.cacheDir, "xopc-speech-${UUID.randomUUID()}.audio")
    MobileCacheManager.registerActiveTempFile(output)
    try {
      withContext(Dispatchers.IO) { output.writeBytes(bytes) }
    } catch (error: Exception) {
      MobileCacheManager.unregisterActiveTempFile(output)
      output.delete()
      throw error
    }
    file = output
    val attributes = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA)
      .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
    if (focus == null) {
      val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
        .setAudioAttributes(attributes)
        .setOnAudioFocusChangeListener { change ->
          scope.launch {
            when (change) {
              AudioManager.AUDIOFOCUS_LOSS -> onFocusLoss()
              AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> onTransientPause()
              AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> player?.setVolume(0.2f, 0.2f)
              AudioManager.AUDIOFOCUS_GAIN -> player?.setVolume(1f, 1f)
            }
          }
        }.build()
      if (audioManager.requestAudioFocus(request) != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
        releasePlayer()
        throw IllegalStateException("AUDIO_FOCUS_UNAVAILABLE")
      }
      focus = request
    }
    if (noisyReceiver == null) {
      val receiver = object : BroadcastReceiver() {
        override fun onReceive(ctx: Context?, intent: Intent?) {
          if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) {
            scope.launch { onTransientPause() }
          }
        }
      }
      ContextCompat.registerReceiver(
        context,
        receiver,
        IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY),
        ContextCompat.RECEIVER_NOT_EXPORTED,
      )
      noisyReceiver = receiver
    }
    try {
      suspendCancellableCoroutine<Unit> { continuation ->
        val active = MediaPlayer()
        player = active
        active.setAudioAttributes(attributes)
        fun prepared() {
          if (!continuation.isActive) return
          if (position.autoplay) active.start()
          onPhaseChanged(if (position.autoplay) "playing" else "paused")
        }
        active.setOnPreparedListener {
          if (!continuation.isActive) return@setOnPreparedListener
          if (position.offset > 0) {
            it.setOnSeekCompleteListener { outputPlayer ->
              outputPlayer.setOnSeekCompleteListener(null)
              prepared()
            }
            it.seekTo(
              position.offset.coerceAtMost((it.duration - 1).coerceAtLeast(0)).toLong(),
              MediaPlayer.SEEK_CLOSEST,
            )
          } else {
            prepared()
          }
        }
        active.setOnCompletionListener { if (continuation.isActive) continuation.resume(Unit) }
        active.setOnErrorListener { _, _, _ ->
          if (continuation.isActive) continuation.resumeWithException(IllegalStateException("PLAYBACK_FAILED"))
          true
        }
        try {
          active.setDataSource(output.absolutePath)
          active.prepareAsync()
        } catch (error: Exception) {
          if (continuation.isActive) continuation.resumeWithException(error)
        }
        continuation.invokeOnCancellation { releasePlayer() }
      }
    } finally {
      releasePlayer()
    }
  }

  override fun currentPositionMs(): Int? =
    player?.let { active -> runCatching { active.currentPosition }.getOrNull() }

  override fun togglePause(): String? {
    val active = player ?: return null
    return if (active.isPlaying) {
      active.pause()
      "paused"
    } else {
      active.start()
      "playing"
    }
  }

  private fun releasePlayer() {
    val active = player
    player = null
    if (active != null) runCatching { active.release() }
    val output = file
    file = null
    if (output != null) {
      MobileCacheManager.unregisterActiveTempFile(output)
      output.delete()
    }
  }

  override fun releaseOutput() {
    releasePlayer()
    val receiver = noisyReceiver
    noisyReceiver = null
    if (receiver != null) runCatching { context.unregisterReceiver(receiver) }
    val request = focus
    focus = null
    if (request != null) audioManager.abandonAudioFocusRequest(request)
  }
}

/** Foreground speech playback with bounded chunks, one-segment prefetch, and per-conversation continuous queue. */
internal class ReadAloudController(
  private val scope: CoroutineScope,
  private val fetch: suspend (String, String) -> ByteArray,
  private val sink: ReadAloudAudioSink,
  private val onBeforePlayback: () -> Unit = { ai.xopc.mobile.playback.MusicPlayback.pause() },
  private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
  constructor(
    context: Context,
    scope: CoroutineScope,
    fetch: suspend (String, String) -> ByteArray,
  ) : this(
    scope = scope,
    fetch = fetch,
    sink = MediaPlayerReadAloudSink(context, scope),
  )

  var state by mutableStateOf(ReadAloudUiState())
    private set

  private var job: Job? = null
  private var generation = 0

  private class Reading(
    val conversationId: String,
    val queue: ArrayDeque<ChatSpeechReply>,
    val seen: MutableSet<String>,
    var firstRowId: String,
  ) {
    var position: ReadAloudPosition? = null
  }

  private val readings = mutableMapOf<ChatSpeechScope, Reading>()
  private var activeScope: ChatSpeechScope? = null
  private var activeGatewayId: String = ""
  private var replies = emptyList<ChatSpeechReply>()
  private var firstRowId: String = ""
  private var fallbackLanguage = "en-US"
  private var playbackAllowed = true
  private var playbackPosition = ReadAloudPosition()

  fun showConversation(
    chat: ChatSpeechScope,
    replies: List<ChatSpeechReply>,
    language: String,
    playbackAllowed: Boolean = true,
    rowIds: List<String> = emptyList(),
  ) {
    val normalized = chat.copy(transcriptId = chat.transcriptId?.takeIf { it.isNotBlank() })
    if (activeScope != normalized) {
      activeScope?.let(::leaveConversation)
      if (activeGatewayId != normalized.gatewayId) readings.clear()
      if (normalized.transcriptId != null) {
        val draftKey = normalized.copy(transcriptId = null)
        readings.remove(draftKey)?.let { readings[normalized] = it }
        readings.entries.removeAll { (key, reading) ->
          reading.conversationId == normalized.conversationId && key != normalized
        }
      }
      activeGatewayId = normalized.gatewayId
      activeScope = normalized
    }
    this.replies = replies
    this.firstRowId = rowIds.firstOrNull().orEmpty()
    this.fallbackLanguage = language
    this.playbackAllowed = playbackAllowed
    val reading = readings[normalized]
    val enabled = reading != null
    if (state.continuousEnabled != enabled) {
      state = state.copy(continuousEnabled = enabled)
    }
    if (reading == null) return

    // History paged above the baseline is older than when continuous mode was enabled.
    if (reading.firstRowId.isNotEmpty() && firstRowId != reading.firstRowId) {
      val firstKnown = rowIds.indexOf(reading.firstRowId)
      if (firstKnown > 0) {
        for (index in 0 until firstKnown) {
          reading.seen.add(rowIds[index])
        }
      }
    }
    reading.firstRowId = firstRowId

    val anchor = replies.indexOfLast { it.id in reading.seen }
    replies.drop(anchor + 1).forEach { reply ->
      if (reading.seen.add(reply.id)) reading.queue.addLast(reply)
    }
    if (reading.queue.isNotEmpty() && state.phase == "idle" && playbackAllowed) {
      playNext()
    }
  }

  fun toggleContinuous(chat: ChatSpeechScope) {
    val normalized = chat.copy(transcriptId = chat.transcriptId?.takeIf { it.isNotBlank() })
    if (activeScope != normalized) return
    if (readings.containsKey(normalized)) {
      readings.remove(normalized)
      stopOutput()
    } else {
      val seen = replies.mapTo(mutableSetOf()) { it.id }
      readings[normalized] = Reading(
        conversationId = normalized.conversationId,
        queue = ArrayDeque(),
        seen = seen,
        firstRowId = firstRowId,
      )
      state = state.copy(continuousEnabled = true)
    }
  }

  fun leaveConversation(chat: ChatSpeechScope) {
    val normalized = chat.copy(transcriptId = chat.transcriptId?.takeIf { it.isNotBlank() })
    if (activeScope != normalized) return
    readings[normalized]?.let { reading ->
      if (reading.queue.firstOrNull()?.id == state.sourceId && state.sourceId.isNotEmpty()) {
        val currentChunk = (state.segment - 1).coerceAtLeast(0)
        val offset = sink.currentPositionMs()?.takeIf { it >= 0 } ?: playbackPosition.offset
        reading.position = ReadAloudPosition(
          chunk = currentChunk,
          offset = offset,
          autoplay = state.phase == "playing" || (state.phase == "loading" && playbackPosition.autoplay),
        )
      }
    }
    activeScope = null
    replies = emptyList()
    firstRowId = ""
    stopOutput()
  }

  fun readFrom(chat: ChatSpeechScope, reply: ChatSpeechReply) {
    val normalized = chat.copy(transcriptId = chat.transcriptId?.takeIf { it.isNotBlank() })
    if (activeScope != normalized || !playbackAllowed) return
    onBeforePlayback()
    val reading = readings[normalized]
    if (reading == null) {
      startSpeech(reply, saved = null)
      return
    }
    reading.seen.add(reply.id)
    val remaining = reading.queue.filter { it.id != reply.id }
    reading.queue.clear()
    reading.queue.addLast(reply)
    reading.queue.addAll(remaining)
    reading.position = null
    playNext()
  }

  fun speak(chat: ChatSpeechScope, reply: ChatSpeechReply) {
    readFrom(chat, reply)
  }

  private fun playNext() {
    val reading = activeScope?.let(readings::get)
    if (reading == null || !playbackAllowed) {
      stopOutput()
      return
    }
    while (reading.queue.isNotEmpty()) {
      val reply = reading.queue.first()
      val chunks = speechChunks(reply.text)
      if (chunks.isNotEmpty()) {
        startSpeech(reply, saved = reading.position)
        return
      }
      reading.queue.removeFirst()
      reading.position = null
    }
    stopOutput()
  }

  private fun startSpeech(reply: ChatSpeechReply, saved: ReadAloudPosition?) {
    val chunks = speechChunks(reply.text)
    if (chunks.isEmpty()) return
    stopOutput()
    val initial = saved ?: ReadAloudPosition()
    val first = initial.chunk.coerceIn(chunks.indices)
    playbackPosition = initial.copy(chunk = first)
    val current = ++generation
    val continuous = activeScope?.let(readings::containsKey) == true
    state = ReadAloudUiState(
      phase = "loading",
      sourceId = reply.id,
      error = "",
      segment = first + 1,
      segmentCount = chunks.size,
      continuousEnabled = continuous,
    )
    job = scope.launch {
      try {
        supervisorScope {
          val language = speechLanguage(reply.text, fallbackLanguage)
          fun request(index: Int) = async(ioDispatcher) { fetch(chunks[index], language) }
          fun prefetch(index: Int) = if (index < chunks.lastIndex) request(index + 1) else null
          var pending = request(first)
          var next = prefetch(first)
          for (index in first..chunks.lastIndex) {
            state = state.copy(phase = "loading", segment = index + 1)
            val chunkPosition = if (index == first) initial else ReadAloudPosition(chunk = index)
            playbackPosition = chunkPosition
            activeScope?.let(readings::get)?.let { reading ->
              if (reading.queue.firstOrNull()?.id == reply.id) {
                reading.position = chunkPosition
              }
            }
            val bytes = try {
              pending.await()
            } catch (error: Exception) {
              if (index == first || error is CancellationException) throw error
              request(index).await()
            }
            if (current != generation) return@supervisorScope
            require(bytes.isNotEmpty() && bytes.size <= 16 * 1024 * 1024) { "INVALID_SPEECH_AUDIO" }
            if (index > first) next = prefetch(index)
            sink.play(
              bytes = bytes,
              position = chunkPosition,
              onPhaseChanged = { phase ->
                if (current == generation) state = state.copy(phase = phase)
              },
              onFocusLoss = {
                if (current == generation) stop()
              },
              onTransientPause = {
                if (current == generation && state.phase == "playing") toggle()
              },
            )
            pending = next ?: break
          }
        }
        if (current == generation) {
          sink.releaseOutput()
          val reading = activeScope?.let(readings::get)
          if (reading != null && reading.queue.firstOrNull()?.id == reply.id) {
            reading.queue.removeFirst()
            reading.position = null
          }
          playNext()
        }
      } catch (_: CancellationException) {
      } catch (error: Exception) {
        if (current == generation) {
          val message = error.message?.takeIf { it.isNotBlank() } ?: "SPEECH_FAILED"
          stop(preserveError = true)
          state = state.copy(error = message)
        }
      }
    }
  }

  fun toggle() {
    runCatching {
      val nextPhase = sink.togglePause() ?: return
      state = state.copy(phase = nextPhase)
    }.onFailure { stop() }
  }

  fun dismissError() {
    if (state.error.isNotEmpty()) {
      state = state.copy(error = "")
    }
  }

  fun stop(preserveError: Boolean = false) {
    activeScope?.let(readings::get)?.let { reading ->
      reading.queue.clear()
      reading.position = null
    }
    stopOutput(preserveError)
  }

  private fun stopOutput(preserveError: Boolean = false) {
    generation++
    job?.cancel()
    job = null
    sink.releaseOutput()
    val continuous = activeScope?.let(readings::containsKey) == true
    val preservedError = if (preserveError) state.error else ""
    state = ReadAloudUiState(
      phase = "idle",
      sourceId = "",
      error = preservedError,
      segment = 0,
      segmentCount = 0,
      continuousEnabled = continuous,
    )
  }
}
