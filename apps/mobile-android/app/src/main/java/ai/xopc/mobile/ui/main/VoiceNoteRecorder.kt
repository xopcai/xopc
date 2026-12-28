package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.MobileCacheManager
import ai.xopc.mobile.gateway.NOTE_RECORDING_AAC_BIT_RATE
import ai.xopc.mobile.gateway.NOTE_RECORDING_BYTES_PER_MS
import ai.xopc.mobile.gateway.NOTE_RECORDING_MAX_DURATION_MS
import ai.xopc.mobile.gateway.NOTE_RECORDING_MAX_PCM_BYTES
import ai.xopc.mobile.gateway.NOTE_RECORDING_SAMPLE_RATE
import ai.xopc.mobile.gateway.noteRecordingWavHeader
import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaFormat
import android.media.MediaMuxer
import android.media.MediaRecorder
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.File
import java.io.RandomAccessFile
import kotlin.math.abs
import kotlin.math.min
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal data class FinishedAudioClip(
  val file: File,
  val durationMs: Long,
  val mimeType: String = "audio/mp4",
)

internal interface RecordingCaptureWriter {
  val file: File
  val mimeType: String
  val pcmBytes: Long
  val atLimit: Boolean
  val durationMs: Long
  fun append(frame: ByteArray, length: Int = frame.size): Int
  fun finish(): Long
  fun abort()
}

internal class WavCaptureWriter(
  override val file: File,
  private val maxPcmBytes: Long = NOTE_RECORDING_MAX_PCM_BYTES.toLong(),
) : RecordingCaptureWriter {
  override val mimeType: String = "audio/wav"
  private val raf = RandomAccessFile(file, "rw")
  override var pcmBytes: Long = 0L
    private set
  override val atLimit: Boolean get() = pcmBytes >= maxPcmBytes
  override val durationMs: Long get() = (pcmBytes / NOTE_RECORDING_BYTES_PER_MS).coerceAtLeast(0L)

  init {
    raf.setLength(0L)
    raf.write(noteRecordingWavHeader(0))
  }

  override fun append(frame: ByteArray, length: Int): Int {
    val allowed = minOf(length.toLong(), maxPcmBytes - pcmBytes).toInt()
    if (allowed <= 0) return 0
    raf.write(frame, 0, allowed)
    pcmBytes += allowed.toLong()
    return allowed
  }

  override fun finish(): Long {
    raf.seek(0L)
    raf.write(noteRecordingWavHeader(pcmBytes.coerceAtMost(Int.MAX_VALUE.toLong()).toInt()))
    raf.close()
    return durationMs
  }

  override fun abort() {
    runCatching { raf.close() }
    file.delete()
  }
}

/**
 * Streaming hardware/software AAC-LC `.m4a` encoder backed by [MediaCodec] + [MediaMuxer].
 * Keeps 4 hours of speech recording around ~86 MB in O(1) memory while allowing simultaneous
 * raw 16 kHz PCM16 frame delivery to the live transcription WebSocket.
 */
internal class AacM4aCaptureWriter(
  override val file: File,
  private val maxDurationMs: Long = NOTE_RECORDING_MAX_DURATION_MS,
  bitRate: Int = NOTE_RECORDING_AAC_BIT_RATE,
) : RecordingCaptureWriter {
  override val mimeType: String = "audio/mp4"
  private val maxPcmBytes: Long = maxDurationMs * NOTE_RECORDING_BYTES_PER_MS
  override var pcmBytes: Long = 0L
    private set
  override val atLimit: Boolean get() = pcmBytes >= maxPcmBytes
  override val durationMs: Long get() = (pcmBytes / NOTE_RECORDING_BYTES_PER_MS).coerceAtLeast(0L)

  private val codec: MediaCodec
  private val muxer: MediaMuxer
  private val bufferInfo = MediaCodec.BufferInfo()
  private var trackIndex = -1
  private var muxerStarted = false
  private var totalSamplesSubmitted = 0L
  private var closed = false

  init {
    val format = MediaFormat.createAudioFormat(
      MediaFormat.MIMETYPE_AUDIO_AAC,
      NOTE_RECORDING_SAMPLE_RATE,
      1,
    ).apply {
      setInteger(MediaFormat.KEY_AAC_PROFILE, MediaCodecInfo.CodecProfileLevel.AACObjectLC)
      setInteger(MediaFormat.KEY_BIT_RATE, bitRate)
      setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, 16_384)
    }
    var createdCodec: MediaCodec? = null
    var createdMuxer: MediaMuxer? = null
    try {
      createdCodec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_AAC)
      createdCodec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
      createdCodec.start()
      createdMuxer = MediaMuxer(file.absolutePath, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
      codec = createdCodec
      muxer = createdMuxer
    } catch (error: Throwable) {
      runCatching { createdCodec?.stop() }
      runCatching { createdCodec?.release() }
      runCatching { createdMuxer?.release() }
      file.delete()
      throw error
    }
  }

  override fun append(frame: ByteArray, length: Int): Int {
    if (closed) return 0
    val allowed = minOf(length.toLong(), maxPcmBytes - pcmBytes).toInt()
    val aligned = allowed - (allowed % 2)
    if (aligned <= 0) return 0
    var offset = 0
    var emptyPollRetries = 0
    while (offset < aligned) {
      val inputIndex = codec.dequeueInputBuffer(10_000L)
      if (inputIndex >= 0) {
        emptyPollRetries = 0
        val inputBuffer = codec.getInputBuffer(inputIndex)
        if (inputBuffer != null) {
          inputBuffer.clear()
          val chunkSize = minOf(aligned - offset, inputBuffer.remaining())
          val evenChunk = chunkSize - (chunkSize % 2)
          if (evenChunk > 0) {
            inputBuffer.put(frame, offset, evenChunk)
            val ptsUs = (totalSamplesSubmitted * 1_000_000L) / NOTE_RECORDING_SAMPLE_RATE
            codec.queueInputBuffer(inputIndex, 0, evenChunk, ptsUs, 0)
            totalSamplesSubmitted += (evenChunk / 2).toLong()
            offset += evenChunk
          }
        }
      } else if (++emptyPollRetries > 50) {
        throw IllegalStateException("AAC_ENCODER_STALLED")
      }
      drainEncoder(endOfStream = false)
    }
    pcmBytes += aligned.toLong()
    return aligned
  }

  override fun finish(): Long {
    if (closed) return durationMs
    closed = true
    try {
      var queuedEos = false
      for (attempt in 0 until 20) {
        val inputIndex = codec.dequeueInputBuffer(10_000L)
        if (inputIndex >= 0) {
          val ptsUs = (totalSamplesSubmitted * 1_000_000L) / NOTE_RECORDING_SAMPLE_RATE
          codec.queueInputBuffer(inputIndex, 0, 0, ptsUs, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
          queuedEos = true
          break
        }
        drainEncoder(endOfStream = false)
      }
      drainEncoder(endOfStream = queuedEos)
    } finally {
      runCatching { codec.stop() }
      runCatching { codec.release() }
      if (muxerStarted) {
        runCatching { muxer.stop() }
      }
      runCatching { muxer.release() }
    }
    if (!muxerStarted || file.length() <= 0L) {
      file.delete()
      throw IllegalStateException("AAC_EMPTY_OUTPUT")
    }
    return durationMs
  }

  override fun abort() {
    if (closed) {
      file.delete()
      return
    }
    closed = true
    runCatching { codec.stop() }
    runCatching { codec.release() }
    if (muxerStarted) {
      runCatching { muxer.stop() }
    }
    runCatching { muxer.release() }
    file.delete()
  }

  private fun drainEncoder(endOfStream: Boolean) {
    val timeoutUs = if (endOfStream) 10_000L else 0L
    var eosSpinGuard = 0
    while (true) {
      val outputIndex = codec.dequeueOutputBuffer(bufferInfo, timeoutUs)
      when {
        outputIndex == MediaCodec.INFO_TRY_AGAIN_LATER -> {
          if (!endOfStream || ++eosSpinGuard >= 50) return
        }
        outputIndex == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
          if (!muxerStarted) {
            trackIndex = muxer.addTrack(codec.outputFormat)
            muxer.start()
            muxerStarted = true
          }
        }
        outputIndex >= 0 -> {
          val encoded = codec.getOutputBuffer(outputIndex)
          if (encoded != null && bufferInfo.size > 0 && (bufferInfo.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) {
            if (!muxerStarted) {
              trackIndex = muxer.addTrack(codec.outputFormat)
              muxer.start()
              muxerStarted = true
            }
            encoded.position(bufferInfo.offset)
            encoded.limit(bufferInfo.offset + bufferInfo.size)
            muxer.writeSampleData(trackIndex, encoded, bufferInfo)
          }
          val isEos = (bufferInfo.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0
          codec.releaseOutputBuffer(outputIndex, false)
          if (isEos) return
        }
      }
    }
  }
}

private fun pruneStaleRecordingFiles(storageDir: File) {
  val cutoffMs = System.currentTimeMillis() - 24L * 60 * 60 * 1000
  storageDir.listFiles()?.forEach { candidate ->
    if (candidate.isFile && candidate.lastModified() < cutoffMs) {
      runCatching { candidate.delete() }
    }
  }
}

private fun createPreferredCaptureWriter(storageDir: File): RecordingCaptureWriter {
  storageDir.mkdirs()
  pruneStaleRecordingFiles(storageDir)
  for (bitRate in listOf(NOTE_RECORDING_AAC_BIT_RATE, 48_000)) {
    val m4aFile = File.createTempFile("note-recording-", ".m4a", storageDir)
    val writer = runCatching { AacM4aCaptureWriter(m4aFile, bitRate = bitRate) }.getOrNull()
    if (writer != null) return writer
    m4aFile.delete()
  }
  val wavFile = File.createTempFile("note-recording-", ".wav", storageDir)
  return WavCaptureWriter(wavFile)
}

private fun computePcmLevel(frame: ByteArray, length: Int): Float {
  val samples = length / 2
  if (samples <= 0) return 0f
  var sum = 0L
  var idx = 0
  while (idx + 1 < length) {
    val lo = frame[idx].toInt() and 0xFF
    val hi = frame[idx + 1].toInt()
    val sample = (hi shl 8) or lo
    sum += abs(sample)
    idx += 2
  }
  val avg = sum.toFloat() / samples.toFloat()
  return min(1f, avg / 9_000f).coerceAtLeast(0.06f)
}

internal class VoiceNoteRecorder(private val scope: CoroutineScope) {
  var phase by mutableStateOf("idle")
    private set
  var saveFailed by mutableStateOf(false)
    private set
  var audioLevel by mutableFloatStateOf(0f)
    private set
  var reachedLimit by mutableStateOf(false)
    private set
  @Volatile private var durationBytes = 0L
  @Volatile private var finishedClip: FinishedAudioClip? = null
  val elapsedMs: Long get() = durationBytes / NOTE_RECORDING_BYTES_PER_MS
  val elapsedSeconds: Int get() = (elapsedMs / 1_000L).toInt()
  private val command = MutableStateFlow("idle")
  private var job: Job? = null

  @SuppressLint("MissingPermission")
  fun start(storageDir: File, onAudioFrame: (ByteArray, Double) -> Unit) {
    check(job?.isActive != true)
    ai.xopc.mobile.playback.MusicPlayback.pause()
    finishedClip?.file?.delete()
    finishedClip = null
    saveFailed = false
    reachedLimit = false
    audioLevel = 0f
    phase = "recording"
    command.value = phase
    durationBytes = 0L
    job = scope.launch {
      try {
        val clip = withContext(Dispatchers.IO) {
          val min = AudioRecord.getMinBufferSize(
            NOTE_RECORDING_SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
          )
          check(min > 0) { "AUDIO_UNAVAILABLE" }
          val mic = AudioRecord(
            MediaRecorder.AudioSource.MIC,
            NOTE_RECORDING_SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
            maxOf(min, 4096),
          )
          val writer = createPreferredCaptureWriter(storageDir)
          val outputFile = writer.file
          MobileCacheManager.registerActiveTempFile(outputFile)
          val frame = ByteArray(1280) // 40 ms chunks at 16 kHz PCM16 mono
          var completed: FinishedAudioClip? = null
          try {
            check(mic.state == AudioRecord.STATE_INITIALIZED)
            while (!writer.atLimit) {
              when (command.value) {
                "paused" -> {
                  audioLevel = 0f
                  if (mic.recordingState == AudioRecord.RECORDSTATE_RECORDING) mic.stop()
                  command.first { it != "paused" }
                  continue
                }
                "recording" -> Unit
                else -> break
              }
              if (mic.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                mic.startRecording()
                check(mic.recordingState == AudioRecord.RECORDSTATE_RECORDING)
              }
              val read = mic.read(frame, 0, frame.size, AudioRecord.READ_BLOCKING)
              check(read >= 0) { "CAPTURE_FAILED" }
              if (read <= 0 || command.value != "recording") continue
              val offsetMs = writer.durationMs.toDouble()
              val written = try {
                writer.append(frame, read)
              } catch (error: Exception) {
                saveFailed = true
                throw error
              }
              if (written > 0) {
                durationBytes = writer.pcmBytes
                audioLevel = computePcmLevel(frame, written)
                val slice = if (written == frame.size) frame.copyOf() else frame.copyOfRange(0, written)
                onAudioFrame(slice, offsetMs)
              }
            }
            if (writer.atLimit) {
              reachedLimit = true
            }
            if (!saveFailed && command.value != "discarding" && writer.pcmBytes > 0L) {
              val finalDurationMs = writer.finish()
              completed = FinishedAudioClip(outputFile, finalDurationMs, writer.mimeType)
            } else {
              writer.abort()
              MobileCacheManager.unregisterActiveTempFile(outputFile)
            }
          } catch (error: Throwable) {
            writer.abort()
            MobileCacheManager.unregisterActiveTempFile(outputFile)
            throw error
          } finally {
            audioLevel = 0f
            try {
              if (mic.recordingState == AudioRecord.RECORDSTATE_RECORDING) mic.stop()
            } finally {
              mic.release()
            }
          }
          completed
        }
        finishedClip = clip
        if (phase != "discarding") {
          phase = if (clip != null) "ready" else "error"
        }
      } catch (error: CancellationException) {
        throw error
      } catch (_: Exception) {
        if (phase != "discarding") phase = "error"
      }
    }
  }

  fun pauseRecording() {
    if (phase == "recording") {
      audioLevel = 0f
      transitionTo("paused")
    }
  }

  fun resumeRecording() {
    if (phase == "paused") {
      ai.xopc.mobile.playback.MusicPlayback.pause()
      transitionTo("recording")
    }
  }

  fun stopRecording() {
    if (phase == "recording" || phase == "paused") transitionTo("finishing")
  }

  /** Non-suspending abort for Composable disposal: signals the capture loop to delete the temp file. */
  fun cancel() {
    audioLevel = 0f
    if (phase == "recording" || phase == "paused" || phase == "starting") {
      transitionTo("discarding")
    }
    finishedClip?.file?.let {
      MobileCacheManager.unregisterActiveTempFile(it)
      it.delete()
    }
    finishedClip = null
  }

  fun takeFinishedClip(): FinishedAudioClip? {
    val clip = finishedClip
    finishedClip = null
    clip?.file?.let(MobileCacheManager::unregisterActiveTempFile)
    return clip
  }

  suspend fun discard() {
    audioLevel = 0f
    transitionTo("discarding")
    job?.join()
    finishedClip?.file?.let {
      MobileCacheManager.unregisterActiveTempFile(it)
      it.delete()
    }
    finishedClip = null
    transitionTo("idle")
  }

  fun reset() {
    audioLevel = 0f
    reachedLimit = false
    finishedClip?.file?.let {
      MobileCacheManager.unregisterActiveTempFile(it)
      it.delete()
    }
    finishedClip = null
    transitionTo("idle")
  }

  private fun transitionTo(value: String) {
    command.value = value
    phase = value
  }
}
