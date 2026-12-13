package ai.xopc.mobile.ui.main

import ai.xopc.mobile.gateway.MobileCacheManager
import ai.xopc.mobile.gateway.NOTE_RECORDING_BYTES_PER_MS
import ai.xopc.mobile.gateway.NOTE_RECORDING_MAX_PCM_BYTES
import ai.xopc.mobile.gateway.NOTE_RECORDING_SAMPLE_RATE
import ai.xopc.mobile.gateway.noteRecordingWavHeader
import android.annotation.SuppressLint
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.io.File
import java.io.RandomAccessFile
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
)

internal class WavCaptureWriter(private val file: File, private val maxPcmBytes: Int = NOTE_RECORDING_MAX_PCM_BYTES) {
  private val raf = RandomAccessFile(file, "rw")
  var pcmBytes: Int = 0
    private set
  val atLimit: Boolean get() = pcmBytes >= maxPcmBytes
  val durationMs: Long get() = (pcmBytes.toLong() / NOTE_RECORDING_BYTES_PER_MS).coerceAtLeast(0L)

  init {
    raf.setLength(0L)
    raf.write(noteRecordingWavHeader(0))
  }

  fun append(frame: ByteArray, length: Int = frame.size): Int {
    val allowed = minOf(length, maxPcmBytes - pcmBytes)
    if (allowed <= 0) return 0
    raf.write(frame, 0, allowed)
    pcmBytes += allowed
    return allowed
  }

  fun finish(): Long {
    raf.seek(0L)
    raf.write(noteRecordingWavHeader(pcmBytes))
    raf.close()
    return durationMs
  }

  fun abort() {
    runCatching { raf.close() }
    file.delete()
  }
}

internal class VoiceNoteRecorder(private val scope: CoroutineScope) {
  var phase by mutableStateOf("idle")
    private set
  var saveFailed by mutableStateOf(false)
    private set
  @Volatile private var durationBytes = 0
  @Volatile private var finishedClip: FinishedAudioClip? = null
  val elapsedMs: Long get() = durationBytes.toLong() / NOTE_RECORDING_BYTES_PER_MS
  val elapsedSeconds: Int get() = (elapsedMs / 1_000L).toInt()
  private val command = MutableStateFlow("idle")
  private var job: Job? = null

  @SuppressLint("MissingPermission")
  fun start(cacheDir: File, onAudioFrame: (ByteArray, Double) -> Unit) {
    check(job?.isActive != true)
    ai.xopc.mobile.playback.MusicPlayback.pause()
    finishedClip?.file?.delete()
    finishedClip = null
    saveFailed = false
    phase = "recording"
    command.value = phase
    durationBytes = 0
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
            maxOf(min, 2560),
          )
          val outputFile = File.createTempFile("note-recording-", ".wav", cacheDir)
          MobileCacheManager.registerActiveTempFile(outputFile)
          val writer = WavCaptureWriter(outputFile)
          val frame = ByteArray(640)
          var completed: FinishedAudioClip? = null
          try {
            check(mic.state == AudioRecord.STATE_INITIALIZED)
            while (!writer.atLimit) {
              when (command.value) {
                "paused" -> {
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
                val slice = if (written == frame.size) frame.copyOf() else frame.copyOfRange(0, written)
                onAudioFrame(slice, offsetMs)
              }
            }
            if (!saveFailed && command.value != "discarding" && writer.pcmBytes > 0) {
              val finalDurationMs = writer.finish()
              completed = FinishedAudioClip(outputFile, finalDurationMs)
            } else {
              writer.abort()
              MobileCacheManager.unregisterActiveTempFile(outputFile)
            }
          } catch (error: Throwable) {
            writer.abort()
            MobileCacheManager.unregisterActiveTempFile(outputFile)
            throw error
          } finally {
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
    if (phase == "recording") transitionTo("paused")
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

  /** Non-suspending abort for Composable disposal: signals the capture loop to delete the temp WAV file. */
  fun cancel() {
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
