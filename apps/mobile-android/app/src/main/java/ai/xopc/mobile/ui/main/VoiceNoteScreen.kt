package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.NoteRecording
import ai.xopc.mobile.gateway.NoteRecordingLive
import ai.xopc.mobile.gateway.NoteRecordingsGateway
import ai.xopc.mobile.theme.themedCorners
import android.Manifest
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaPlayer
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

@Composable
internal fun NoteRecordingCapture(
  gatewayId: String,
  noteId: String?,
  access: NoteRecordingsGateway,
  insets: PaddingValues,
  onClose: () -> Unit,
  onFinished: (NoteRecording) -> Unit,
  onInsertTimestamp: ((noteId: String, clipIndex: Int, elapsedMs: Long) -> Unit)? = null,
) {
  val context = LocalContext.current
  val view = LocalView.current
  val owner = LocalLifecycleOwner.current
  val localeTag = LocalConfiguration.current.locales[0].toLanguageTag()
  val languageHint = remember(localeTag) {
    when {
      localeTag.startsWith("zh", ignoreCase = true) -> "zh"
      localeTag.startsWith("en", ignoreCase = true) -> "en"
      else -> null
    }
  }
  val scope = rememberCoroutineScope()
  val recorder = remember(gatewayId, noteId) { VoiceNoteRecorder(scope) }

  var targetNoteId by remember(gatewayId, noteId) { mutableStateOf(noteId) }
  var activeRecording by remember(gatewayId, noteId) { mutableStateOf<NoteRecording?>(null) }
  var live by remember(gatewayId, noteId) { mutableStateOf<NoteRecordingLive?>(null) }
  var pendingClip by remember(gatewayId, noteId) { mutableStateOf<FinishedAudioClip?>(null) }
  val liveText = live?.transcript?.collectAsState()?.value.orEmpty()
  val liveSegments = live?.segments?.collectAsState()?.value.orEmpty()
  val liveReconnecting = live?.reconnecting?.collectAsState()?.value ?: false
  var elapsed by remember { mutableIntStateOf(0) }
  var busy by remember { mutableStateOf(false) }
  var issue by remember { mutableIntStateOf(0) }
  var confirmClose by remember { mutableStateOf(false) }
  var autoStartAttempted by remember(gatewayId, noteId) { mutableStateOf(false) }

  val active = recorder.phase == "recording" || recorder.phase == "paused"
  val finishing = recorder.phase == "finishing" || recorder.phase == "discarding"

  val close: () -> Unit = {
    if (!busy && !finishing) {
      if (active || recorder.phase == "ready" || pendingClip != null) confirmClose = true else onClose()
    }
  }

  BackHandler(onBack = close)

  if (active) {
    DisposableEffect(view) {
      val previous = view.keepScreenOn
      view.keepScreenOn = true
      onDispose { view.keepScreenOn = previous }
    }
    DisposableEffect(context) {
      NoteRecordingForegroundController.start(context)
      val audioManager = context.getSystemService(AudioManager::class.java)
      val focusListener = AudioManager.OnAudioFocusChangeListener { change ->
        if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
          if (recorder.phase == "recording") {
            recorder.pauseRecording()
            live?.pause()
          }
        }
      }
      val focusRequest = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE)
          .setAudioAttributes(
            AudioAttributes.Builder()
              .setUsage(AudioAttributes.USAGE_MEDIA)
              .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
              .build(),
          )
          .setOnAudioFocusChangeListener(focusListener, Handler(Looper.getMainLooper()))
          .build()
      } else {
        null
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && focusRequest != null) {
        runCatching { audioManager?.requestAudioFocus(focusRequest) }
      }
      onDispose {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && focusRequest != null) {
          runCatching { audioManager?.abandonAudioFocusRequest(focusRequest) }
        }
        NoteRecordingForegroundController.stop(context)
      }
    }
  }

  LaunchedEffect(recorder.phase) {
    if (recorder.phase == "recording" || recorder.phase == "paused") {
      NoteRecordingForegroundController.updateState(context, paused = recorder.phase == "paused")
    }
  }

  DisposableEffect(owner, recorder) {
    onDispose {
      NoteRecordingForegroundController.stop(context)
      live?.close()
      pendingClip?.file?.delete()
      recorder.cancel()
    }
  }

  fun beginCapture() {
    if (busy || active) return
    scope.launch {
      busy = true
      issue = 0
      try {
        val resolvedNoteId = targetNoteId ?: access.createNoteForRecording(gatewayId).id.also {
          targetNoteId = it
        }
        val started = access.start(
          gatewayId = gatewayId,
          noteId = resolvedNoteId,
          language = languageHint,
          recordedAt = System.currentTimeMillis(),
        )
        activeRecording = started
        val stream = access.openLiveStream(gatewayId, resolvedNoteId, started.id, languageHint)
        live = stream
        elapsed = 0
        val recordingsDir = File(context.filesDir, "note-recordings")
        recorder.start(recordingsDir) { pcm, offsetMs ->
          stream?.audio(pcm, offsetMs)
        }
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Exception) {
        issue = R.string.voice_note_upload_error
      } finally {
        busy = false
      }
    }
  }

  fun submitFinishedClip(clip: FinishedAudioClip) {
    val rec = activeRecording ?: return
    val resolvedNoteId = targetNoteId ?: rec.noteId
    scope.launch {
      busy = true
      issue = 0
      try {
        val stream = live
        stream?.commit()
        val finalSegments = stream?.segments?.value.orEmpty()
        val finalTranscript = stream?.transcript?.value?.trim()?.takeIf(String::isNotEmpty)
        val finished = access.finish(
          gatewayId = gatewayId,
          noteId = resolvedNoteId,
          recordingId = rec.id,
          durationMs = clip.durationMs,
          audioFile = clip.file,
          mimeType = clip.mimeType,
          transcriptText = finalTranscript,
          language = languageHint,
          segments = finalSegments.takeIf { it.isNotEmpty() },
          liveInterrupted = stream?.interrupted == true,
        )
        stream?.close()
        live = null
        clip.file.delete()
        pendingClip = null
        activeRecording = null
        recorder.reset()
        onFinished(finished)
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Exception) {
        issue = R.string.voice_note_upload_error
      } finally {
        busy = false
      }
    }
  }

  val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
    if (granted) beginCapture() else issue = R.string.voice_note_permission
  }

  LaunchedEffect(gatewayId, noteId) {
    if (!autoStartAttempted) {
      autoStartAttempted = true
      if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
        beginCapture()
      }
    }
  }

  LaunchedEffect(live) {
    live?.connect()
  }

  LaunchedEffect(recorder.phase) {
    while (recorder.phase == "recording") {
      elapsed = recorder.elapsedSeconds
      delay(250)
    }
  }

  LaunchedEffect(recorder.phase, confirmClose) {
    if (recorder.phase == "ready" && !confirmClose) {
      val clip = recorder.takeFinishedClip() ?: return@LaunchedEffect
      pendingClip = clip
      recorder.reset()
      submitFinishedClip(clip)
    } else if (recorder.phase == "error") {
      confirmClose = false
      live?.close()
      live = null
    }
  }

  XopcFloatingHeaderScaffold(
    modifier = Modifier.fillMaxSize().padding(insets).testTag("voice-note-capture"),
    header = {
      val clipIndex = activeRecording?.clipIndex
      XopcPageHeader(
        backTag = "voice-note-back",
        onBack = close,
        backEnabled = !busy && !finishing,
        title = if (clipIndex != null) stringResource(R.string.note_recording_clip_label, clipIndex)
          else stringResource(R.string.voice_note_title),
      )
    },
  ) { headerTopPadding ->
    Column(
      Modifier
        .fillMaxSize()
        .padding(
          start = XopcDesignTokens.PagePaddingX,
          end = XopcDesignTokens.PagePaddingX,
          top = headerTopPadding + 4.dp,
        ),
      verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      if (confirmClose) {
        XopcConfirmDialog(
          onDismiss = { if (!busy && !finishing) confirmClose = false },
          onConfirm = {
            confirmClose = false
            scope.launch {
              val rec = activeRecording
              val resolvedNoteId = targetNoteId ?: rec?.noteId
              recorder.discard()
              live?.close()
              live = null
              pendingClip?.file?.delete()
              pendingClip = null
              busy = true
              try {
                if (rec != null && resolvedNoteId != null) {
                  runCatching { access.delete(gatewayId, resolvedNoteId, rec.id) }
                }
                activeRecording = null
                onClose()
              } catch (cancelled: CancellationException) {
                throw cancelled
              } finally {
                busy = false
              }
            }
          },
          title = stringResource(R.string.voice_note_discard),
          confirmLabel = stringResource(R.string.progress_confirm),
          destructive = true,
          confirmEnabled = !busy && !finishing,
        )
      }

      if (issue != 0) {
        Text(
          text = stringResource(issue),
          color = MaterialTheme.colorScheme.error,
          style = MaterialTheme.typography.bodyMedium,
          modifier = Modifier.testTag("voice-note-error"),
        )
      }
      if (busy || finishing) {
        LinearProgressIndicator(Modifier.fillMaxWidth().testTag("voice-note-saving"))
      }

      when {
        active -> {
          Surface(
            shape = themedCorners(20),
            color = MaterialTheme.colorScheme.surfaceContainerLow,
            modifier = Modifier.fillMaxWidth(),
          ) {
            Column(
              Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 22.dp),
              horizontalAlignment = Alignment.CenterHorizontally,
              verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
              Surface(
                shape = CircleShape,
                color = if (recorder.phase == "paused") MaterialTheme.colorScheme.surfaceContainerHigh
                  else MaterialTheme.colorScheme.errorContainer,
              ) {
                Row(
                  Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
                  horizontalArrangement = Arrangement.spacedBy(6.dp),
                  verticalAlignment = Alignment.CenterVertically,
                ) {
                  Surface(
                    shape = CircleShape,
                    color = if (recorder.phase == "paused") MaterialTheme.colorScheme.onSurfaceVariant
                      else MaterialTheme.colorScheme.error,
                    modifier = Modifier.size(7.dp),
                  ) {}
                  Text(
                    text = stringResource(
                      if (recorder.phase == "paused") R.string.note_recording_status_paused
                      else R.string.note_recording_status_live,
                    ),
                    style = MaterialTheme.typography.labelMedium,
                    color = if (recorder.phase == "paused") MaterialTheme.colorScheme.onSurfaceVariant
                      else MaterialTheme.colorScheme.onErrorContainer,
                    modifier = Modifier.testTag("voice-note-timer"),
                  )
                }
              }
              Text(
                text = formatRecordingClock(elapsed * 1_000L),
                fontSize = 40.sp,
                fontWeight = FontWeight.Medium,
                fontFamily = FontFamily.Monospace,
                color = MaterialTheme.colorScheme.onSurface,
              )
              if (recorder.phase == "recording") {
                val level = recorder.audioLevel.coerceIn(0.08f, 1f)
                Row(
                  horizontalArrangement = Arrangement.spacedBy(4.dp),
                  verticalAlignment = Alignment.CenterVertically,
                  modifier = Modifier.height(18.dp),
                ) {
                  listOf(0.55f, 0.85f, 1.0f, 0.78f, 0.62f).forEach { factor ->
                    Surface(
                      shape = CircleShape,
                      color = MaterialTheme.colorScheme.error,
                      modifier = Modifier
                        .width(3.dp)
                        .height((4f + 14f * level * factor).dp),
                    ) {}
                  }
                }
              }
              if (liveReconnecting) {
                Text(
                  text = stringResource(R.string.note_recording_live_reconnecting),
                  style = MaterialTheme.typography.labelSmall,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
              }
            }
          }

          Surface(
            shape = themedCorners(18),
            color = MaterialTheme.colorScheme.surfaceContainerLow,
            modifier = Modifier.fillMaxWidth().weight(1f),
          ) {
            Column(
              Modifier.fillMaxSize().padding(16.dp),
              verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
              Text(
                text = stringResource(R.string.voice_note_live_transcript),
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
              if (liveText.isBlank() && liveSegments.isEmpty()) {
                Text(
                  text = stringResource(R.string.voice_note_live_waiting),
                  style = MaterialTheme.typography.bodyMedium,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
              } else {
                val lines = if (liveText.isNotBlank()) liveText.split('\n').filter { it.isNotBlank() }
                  else liveSegments.map { it.text }
                LazyColumn(
                  modifier = Modifier.weight(1f).testTag("voice-note-live-text"),
                  reverseLayout = true,
                  verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                  items(lines.asReversed()) { line ->
                    Text(line, style = MaterialTheme.typography.bodyLarge)
                  }
                }
              }
            }
          }

          val isChinese = localeTag.startsWith("zh", ignoreCase = true)
          Row(
            Modifier.fillMaxWidth().padding(bottom = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            if (onInsertTimestamp != null && targetNoteId != null) {
              FilledTonalButton(
                onClick = {
                  val resolvedId = targetNoteId ?: return@FilledTonalButton
                  val clipNum = activeRecording?.clipIndex ?: 1
                  val currentMs = recorder.elapsedMs
                  onInsertTimestamp(resolvedId, clipNum, currentMs)
                  val ref = formatRecordingTimestampRef(clipNum, currentMs, isChinese)
                  xopcShowToast(context, context.getString(R.string.notes_timestamp_inserted, ref))
                },
                shape = CircleShape,
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 0.dp),
                modifier = Modifier.height(48.dp).testTag("voice-note-insert-timestamp"),
              ) {
                Row(
                  horizontalArrangement = Arrangement.spacedBy(5.dp),
                  verticalAlignment = Alignment.CenterVertically,
                ) {
                  ActionIcon(R.drawable.action_clock, size = 16.dp, color = MaterialTheme.colorScheme.primary)
                  Text(stringResource(R.string.notes_timestamp_insert), maxLines = 1)
                }
              }
            }
            FilledTonalButton(
              onClick = {
                if (recorder.phase == "paused") {
                  recorder.resumeRecording()
                  live?.resume(recorder.elapsedMs.toDouble())
                } else {
                  elapsed = recorder.elapsedSeconds
                  recorder.pauseRecording()
                  live?.pause()
                }
              },
              shape = CircleShape,
              modifier = Modifier.weight(1f).height(48.dp).testTag("voice-note-pause"),
            ) {
              Text(
                stringResource(
                  if (recorder.phase == "paused") R.string.voice_note_resume else R.string.voice_note_pause,
                ),
              )
            }
            Button(
              onClick = recorder::stopRecording,
              shape = CircleShape,
              colors = ButtonDefaults.buttonColors(
                containerColor = MaterialTheme.colorScheme.error,
                contentColor = MaterialTheme.colorScheme.onError,
              ),
              modifier = Modifier.weight(1f).height(48.dp).testTag("voice-note-finish"),
            ) {
              Text(stringResource(R.string.voice_note_finish))
            }
          }
        }

        pendingClip != null -> {
          val clip = requireNotNull(pendingClip)
          Surface(
            shape = themedCorners(20),
            color = MaterialTheme.colorScheme.surfaceContainerLow,
            modifier = Modifier.fillMaxWidth(),
          ) {
            Column(
              Modifier.fillMaxWidth().padding(20.dp),
              verticalArrangement = Arrangement.spacedBy(12.dp),
              horizontalAlignment = Alignment.CenterHorizontally,
            ) {
              Text(
                text = if (busy) stringResource(R.string.note_recording_finishing)
                  else formatRecordingClock(clip.durationMs),
                style = MaterialTheme.typography.titleMedium,
                fontFamily = if (busy) FontFamily.Default else FontFamily.Monospace,
              )
              if (!busy) {
                Button(
                  onClick = { submitFinishedClip(clip) },
                  shape = CircleShape,
                  modifier = Modifier.fillMaxWidth().height(48.dp).testTag("voice-note-finish-retry"),
                ) {
                  Text(stringResource(R.string.voice_note_retry))
                }
              }
            }
          }
        }

        finishing -> {
          Text(
            text = stringResource(R.string.note_recording_finishing),
            style = MaterialTheme.typography.bodyMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
          )
        }

        else -> {
          Surface(
            shape = themedCorners(20),
            color = MaterialTheme.colorScheme.surfaceContainerLow,
            modifier = Modifier.fillMaxWidth(),
          ) {
            Column(
              Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 28.dp),
              horizontalAlignment = Alignment.CenterHorizontally,
              verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
              Surface(
                shape = CircleShape,
                color = MaterialTheme.colorScheme.primaryContainer,
                modifier = Modifier.size(64.dp),
              ) {
                Box(contentAlignment = Alignment.Center) {
                  Icon(
                    painter = painterResource(R.drawable.action_microphone),
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(28.dp),
                  )
                }
              }
              if (recorder.phase == "error") {
                Text(
                  text = stringResource(
                    if (recorder.saveFailed) R.string.voice_note_save_error else R.string.voice_record_error,
                  ),
                  color = MaterialTheme.colorScheme.error,
                  style = MaterialTheme.typography.bodySmall,
                  textAlign = TextAlign.Center,
                )
              }
              Button(
                enabled = !busy,
                shape = CircleShape,
                onClick = {
                  if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    beginCapture()
                  } else {
                    permission.launch(Manifest.permission.RECORD_AUDIO)
                  }
                },
                modifier = Modifier.fillMaxWidth().height(48.dp).testTag("voice-note-record"),
              ) {
                Text(stringResource(R.string.voice_note_record))
              }
            }
          }
        }
      }
    }
  }
}

@Composable
internal fun NoteRecordingsSection(
  recordings: List<NoteRecording>,
  selectedRecordingId: String?,
  onSelectRecording: (String) -> Unit,
  loadAudio: suspend (NoteRecording, File) -> Unit,
  onAddClip: (() -> Unit)?,
  onDeleteRecording: (NoteRecording) -> Unit,
  showSuggestions: Boolean,
  onDismissSuggestions: () -> Unit,
  onSuggestionAction: (prompt: String?) -> Unit,
  suggestionsBusy: Boolean = false,
  seekRequest: Pair<String, Long>? = null,
  seekRequestVersion: Int = 0,
  onSeekRequestHandled: () -> Unit = {},
  modifier: Modifier = Modifier,
) {
  if (recordings.isEmpty()) return

  val context = LocalContext.current
  val scope = rememberCoroutineScope()
  val activeClip = remember(recordings, selectedRecordingId) {
    recordings.firstOrNull { it.id == selectedRecordingId } ?: recordings.last()
  }

  var transcriptSheetOpen by rememberSaveable(activeClip.noteId) { mutableStateOf(false) }
  var pendingDelete by remember(activeClip.noteId) { mutableStateOf<NoteRecording?>(null) }

  // MediaPlayer state scoped to the active clip
  var player by remember(activeClip.id) { mutableStateOf<MediaPlayer?>(null) }
  var loadJob by remember(activeClip.id) { mutableStateOf<Job?>(null) }
  var playing by remember(activeClip.id) { mutableStateOf(false) }
  var audioLoading by remember(activeClip.id) { mutableStateOf(false) }
  var audioFailed by remember(activeClip.id) { mutableStateOf(false) }
  var positionMs by remember(activeClip.id) { mutableLongStateOf(0L) }
  var totalDurationMs by remember(activeClip.id) { mutableLongStateOf(activeClip.durationMs.coerceAtLeast(0L)) }
  var pendingSeekMs by remember(activeClip.id) { mutableStateOf<Long?>(null) }

  DisposableEffect(activeClip.id) {
    onDispose {
      loadJob?.cancel()
      loadJob = null
      pendingSeekMs = null
      runCatching { player?.stop() }
      player?.release()
      player = null
    }
  }

  LaunchedEffect(playing, player) {
    while (playing && player != null) {
      positionMs = runCatching { player?.currentPosition?.toLong() ?: positionMs }.getOrDefault(positionMs)
      val dur = runCatching { player?.duration?.toLong() ?: 0L }.getOrDefault(0L)
      if (dur > 0L) totalDurationMs = dur
      delay(250)
    }
  }

  fun seekMediaPlayer(mp: MediaPlayer, targetMs: Long) {
    val clamped = targetMs.coerceAtLeast(0L)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      mp.seekTo(clamped, MediaPlayer.SEEK_CLOSEST)
    } else {
      mp.seekTo(clamped.toInt())
    }
  }

  fun clampSeekPosition(rawMs: Long, durationMs: Long): Long {
    val nonNeg = rawMs.coerceAtLeast(0L)
    return if (durationMs > 0L) nonNeg.coerceAtMost((durationMs - 200L).coerceAtLeast(0L)) else nonNeg
  }

  fun togglePlay(seekToMs: Long? = null) {
    if (!activeClip.hasAudio || activeClip.status != "ready") return
    if (audioLoading) {
      // Remember the latest seek target while preparing instead of silently dropping it.
      if (seekToMs != null) pendingSeekMs = seekToMs
      return
    }
    val current = player
    if (current != null) {
      if (seekToMs != null) {
        val dur = runCatching { current.duration.toLong() }.getOrDefault(totalDurationMs)
        if (dur > 0L) totalDurationMs = dur
        val clamped = clampSeekPosition(seekToMs, dur)
        runCatching { seekMediaPlayer(current, clamped) }
        positionMs = clamped
        if (!playing) {
          ai.xopc.mobile.playback.MusicPlayback.pause()
          current.start()
          playing = true
        }
      } else {
        if (playing) {
          current.pause()
          playing = false
        } else {
          ai.xopc.mobile.playback.MusicPlayback.pause()
          current.start()
          playing = true
        }
      }
      return
    }
    pendingSeekMs = seekToMs
    loadJob?.cancel()
    loadJob = scope.launch {
      audioLoading = true
      audioFailed = false
      var preparing: MediaPlayer? = null
      try {
        val file = withContext(Dispatchers.IO) {
          File.createTempFile("note-clip-${activeClip.clipIndex}-", ".audio", context.cacheDir)
        }
        val ready = try {
          loadAudio(activeClip, file)
          withContext(Dispatchers.IO) {
            MediaPlayer().also { mp ->
              preparing = mp
              mp.setDataSource(file.absolutePath)
              mp.prepare()
            }
          }
        } finally {
          file.delete()
        }
        if (!isActive) {
          ready.release()
          preparing = null
          return@launch
        }
        ai.xopc.mobile.playback.MusicPlayback.pause()
        ready.setOnCompletionListener {
          playing = false
          positionMs = 0L
        }
        val dur = runCatching { ready.duration.toLong() }.getOrDefault(0L)
        if (dur > 0L) totalDurationMs = dur
        val requestedSeek = pendingSeekMs
        pendingSeekMs = null
        if (requestedSeek != null) {
          val clamped = clampSeekPosition(requestedSeek, dur)
          if (clamped > 0L) {
            val seekDone = CompletableDeferred<Unit>()
            ready.setOnSeekCompleteListener {
              ready.setOnSeekCompleteListener(null)
              seekDone.complete(Unit)
            }
            runCatching { seekMediaPlayer(ready, clamped) }
              .onFailure { seekDone.complete(Unit) }
            withTimeoutOrNull(500L) { seekDone.await() }
            ready.setOnSeekCompleteListener(null)
            if (!isActive) {
              ready.release()
              preparing = null
              return@launch
            }
          }
          positionMs = clamped
        }
        ready.start()
        player = ready
        preparing = null
        playing = true
      } catch (cancelled: CancellationException) {
        throw cancelled
      } catch (_: Exception) {
        audioFailed = true
      } finally {
        preparing?.release()
        audioLoading = false
        loadJob = null
      }
    }
  }

  LaunchedEffect(activeClip.id, seekRequestVersion) {
    val req = seekRequest ?: return@LaunchedEffect
    if (seekRequestVersion > 0 && req.first == activeClip.id) {
      togglePlay(seekToMs = req.second)
      onSeekRequestHandled()
    }
  }

  Column(
    modifier = modifier.fillMaxWidth().testTag("note-recordings-section"),
    verticalArrangement = Arrangement.spacedBy(8.dp),
  ) {
    // Multi-clip switcher row when 2+ clips are attached
    if (recordings.size > 1) {
      Row(
        modifier = Modifier
          .fillMaxWidth()
          .horizontalScroll(rememberScrollState())
          .testTag("note-recording-clip-switcher"),
        horizontalArrangement = Arrangement.spacedBy(6.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        recordings.forEach { clip ->
          val selected = clip.id == activeClip.id
          Surface(
            onClick = { onSelectRecording(clip.id) },
            shape = CircleShape,
            color = if (selected) MaterialTheme.colorScheme.primaryContainer
              else MaterialTheme.colorScheme.surfaceContainerLow,
            modifier = Modifier.height(30.dp).testTag("note-recording-clip-${clip.clipIndex}"),
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 10.dp),
              horizontalArrangement = Arrangement.spacedBy(5.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              Text(
                text = stringResource(R.string.note_recording_clip_label, clip.clipIndex),
                style = MaterialTheme.typography.labelMedium,
                fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
                color = if (selected) MaterialTheme.colorScheme.primary
                  else MaterialTheme.colorScheme.onSurfaceVariant,
              )
              if (clip.durationMs > 0L) {
                Text(
                  text = formatRecordingClock(clip.durationMs),
                  style = MaterialTheme.typography.labelSmall,
                  fontFamily = FontFamily.Monospace,
                  color = if (selected) MaterialTheme.colorScheme.primary
                    else MaterialTheme.colorScheme.onSurfaceVariant,
                )
              }
            }
          }
        }
        if (onAddClip != null) {
          Surface(
            onClick = onAddClip,
            shape = CircleShape,
            color = MaterialTheme.colorScheme.surfaceContainerLow,
            modifier = Modifier.height(30.dp).testTag("note-recording-append"),
          ) {
            Row(
              modifier = Modifier.padding(horizontal = 10.dp),
              horizontalArrangement = Arrangement.spacedBy(4.dp),
              verticalAlignment = Alignment.CenterVertically,
            ) {
              ActionIcon(
                R.drawable.action_microphone,
                size = 13.dp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
              Text(
                text = stringResource(R.string.note_recording_add_clip),
                style = MaterialTheme.typography.labelMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
          }
        }
      }
    }

    // Compact audio clip pill (play/pause, progress, clip label, open raw transcript sheet)
    val progress = if (totalDurationMs > 0L) {
      (positionMs.toFloat() / totalDurationMs.toFloat()).coerceIn(0f, 1f)
    } else 0f

    Surface(
      shape = themedCorners(16),
      color = MaterialTheme.colorScheme.surfaceContainerLow,
      modifier = Modifier.fillMaxWidth().testTag("note-recording-pill"),
    ) {
      Row(
        modifier = Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        Surface(
          onClick = { togglePlay() },
          enabled = activeClip.hasAudio && !audioLoading && activeClip.status == "ready",
          shape = CircleShape,
          color = if (activeClip.hasAudio && activeClip.status == "ready") {
            MaterialTheme.colorScheme.primaryContainer
          } else {
            MaterialTheme.colorScheme.surfaceContainerHigh
          },
          modifier = Modifier.size(36.dp).testTag("note-recording-play"),
        ) {
          Box(contentAlignment = Alignment.Center) {
            if (audioLoading) {
              CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp)
            } else {
              Icon(
                painter = painterResource(
                  if (playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play,
                ),
                contentDescription = stringResource(
                  if (playing) R.string.voice_note_pause else R.string.voice_note_play,
                ),
                tint = if (activeClip.hasAudio && activeClip.status == "ready") {
                  MaterialTheme.colorScheme.primary
                } else {
                  MaterialTheme.colorScheme.onSurfaceVariant
                },
                modifier = Modifier.size(18.dp),
              )
            }
          }
        }

        Column(
          modifier = Modifier.weight(1f),
          verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
          ) {
            Text(
              text = when (activeClip.status) {
                "failed" -> stringResource(R.string.note_recording_failed)
                "recording" -> stringResource(R.string.note_recording_in_progress)
                else -> stringResource(R.string.note_recording_clip_label, activeClip.clipIndex)
              },
              style = MaterialTheme.typography.labelLarge,
              fontWeight = FontWeight.Medium,
              color = if (activeClip.status == "failed") MaterialTheme.colorScheme.error
                else MaterialTheme.colorScheme.onSurface,
              maxLines = 1,
              overflow = TextOverflow.Ellipsis,
            )
            Text(
              text = if (playing || positionMs > 0L) {
                "${formatRecordingClock(positionMs)} / ${formatRecordingClock(totalDurationMs)}"
              } else {
                formatRecordingClock(totalDurationMs)
              },
              style = MaterialTheme.typography.labelSmall,
              fontFamily = FontFamily.Monospace,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
          LinearProgressIndicator(
            progress = { progress },
            modifier = Modifier.fillMaxWidth().height(3.dp),
          )
        }

        Surface(
          onClick = { transcriptSheetOpen = true },
          shape = CircleShape,
          color = MaterialTheme.colorScheme.surfaceContainerHigh,
          modifier = Modifier.height(32.dp).testTag("note-recording-transcript-button"),
        ) {
          Box(
            modifier = Modifier.padding(horizontal = 10.dp),
            contentAlignment = Alignment.Center,
          ) {
            Text(
              text = stringResource(R.string.voice_note_transcript),
              style = MaterialTheme.typography.labelMedium,
              color = MaterialTheme.colorScheme.onSurface,
              maxLines = 1,
            )
          }
        }
      }
    }

    if (audioFailed) {
      Text(
        text = stringResource(R.string.voice_note_play_error),
        color = MaterialTheme.colorScheme.error,
        style = MaterialTheme.typography.bodySmall,
      )
    }

    // Calm post-recording suggestion strip wired into the note's unified AI chat
    if (showSuggestions && recordings.any { it.status == "ready" }) {
      PostRecordingSuggestionStrip(
        busy = suggestionsBusy,
        onOrganize = onSuggestionAction,
        onDismiss = onDismissSuggestions,
      )
    }
  }

  if (transcriptSheetOpen) {
    NoteTranscriptSheet(
      recordings = recordings,
      activeClip = activeClip,
      onSelectRecording = onSelectRecording,
      onSeekAndPlay = { startMs -> togglePlay(startMs) },
      onRequestDelete = { clip ->
        transcriptSheetOpen = false
        pendingDelete = clip
      },
      onDismiss = { transcriptSheetOpen = false },
    )
  }

  pendingDelete?.let { clip ->
    XopcConfirmDialog(
      onDismiss = { pendingDelete = null },
      onConfirm = {
        pendingDelete = null
        onDeleteRecording(clip)
      },
      title = stringResource(R.string.voice_note_discard_action),
      message = stringResource(R.string.note_recording_delete_confirm),
      confirmLabel = stringResource(R.string.voice_note_discard_action),
      destructive = true,
      confirmTag = "note-recording-confirm-delete",
    )
  }
}

@Composable
internal fun PostRecordingSuggestionStrip(
  busy: Boolean,
  onOrganize: (prompt: String?) -> Unit,
  onDismiss: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val organizePrompt = stringResource(R.string.note_recording_prompt_organize)
  val extractPrompt = stringResource(R.string.note_recording_prompt_extract)
  Surface(
    shape = themedCorners(14),
    color = MaterialTheme.colorScheme.surfaceContainerLow,
    modifier = modifier.fillMaxWidth().testTag("note-recording-suggestions"),
  ) {
    Row(
      modifier = Modifier.fillMaxWidth().padding(start = 10.dp, end = 6.dp, top = 8.dp, bottom = 8.dp),
      horizontalArrangement = Arrangement.spacedBy(6.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Row(
        modifier = Modifier.weight(1f).horizontalScroll(rememberScrollState()),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
      ) {
        SuggestionChipPill(
          label = stringResource(R.string.note_recording_suggest_organize),
          accent = true,
          enabled = !busy,
          tag = "note-suggestion-organize",
          onClick = { onOrganize(organizePrompt) },
        )
        SuggestionChipPill(
          label = stringResource(R.string.note_recording_suggest_extract),
          accent = false,
          enabled = !busy,
          tag = "note-suggestion-extract",
          onClick = { onOrganize(extractPrompt) },
        )
        SuggestionChipPill(
          label = stringResource(R.string.note_recording_suggest_chat),
          accent = false,
          enabled = !busy,
          tag = "note-suggestion-chat",
          onClick = { onOrganize(null) },
        )
      }
      IconButton(
        onClick = onDismiss,
        enabled = !busy,
        modifier = Modifier.size(28.dp).testTag("note-suggestions-dismiss"),
      ) {
        ActionIcon(
          R.drawable.action_close,
          size = 14.dp,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          contentDescription = stringResource(R.string.note_recording_dismiss_suggestions),
        )
      }
    }
  }
}

@Composable
private fun SuggestionChipPill(
  label: String,
  accent: Boolean,
  enabled: Boolean,
  tag: String,
  onClick: () -> Unit,
) {
  Surface(
    onClick = onClick,
    enabled = enabled,
    shape = CircleShape,
    color = if (accent) MaterialTheme.colorScheme.primaryContainer
      else MaterialTheme.colorScheme.surfaceContainerHigh,
    modifier = Modifier.height(34.dp).testTag(tag),
  ) {
    Box(
      modifier = Modifier.padding(horizontal = 12.dp),
      contentAlignment = Alignment.Center,
    ) {
      Text(
        text = label,
        style = MaterialTheme.typography.labelMedium,
        fontWeight = FontWeight.Medium,
        color = if (accent) MaterialTheme.colorScheme.primary
          else MaterialTheme.colorScheme.onSurface,
        maxLines = 1,
      )
    }
  }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun NoteTranscriptSheet(
  recordings: List<NoteRecording>,
  activeClip: NoteRecording,
  onSelectRecording: (String) -> Unit,
  onSeekAndPlay: (Long) -> Unit,
  onRequestDelete: (NoteRecording) -> Unit,
  onDismiss: () -> Unit,
) {
  XopcBottomSheet(
    preset = XopcSheetPreset.Medium,
    onDismissRequest = onDismiss,
    modifier = Modifier.testTag("note-recording-transcript-sheet"),
  ) {
    XopcSheetHeader(
      title = stringResource(R.string.note_recording_raw_transcript),
      onClose = onDismiss,
    )
    Column(
      modifier = Modifier
        .fillMaxWidth()
        .padding(horizontal = XopcDesignTokens.SheetPaddingX)
        .padding(bottom = 16.dp),
      verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
      if (recordings.size > 1) {
        Row(
          modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
          horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
          recordings.forEach { clip ->
            val selected = clip.id == activeClip.id
            Surface(
              onClick = { onSelectRecording(clip.id) },
              shape = CircleShape,
              color = if (selected) MaterialTheme.colorScheme.primaryContainer
                else MaterialTheme.colorScheme.surfaceContainerLow,
              modifier = Modifier.height(30.dp),
            ) {
              Box(Modifier.padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
                Text(
                  text = stringResource(R.string.note_recording_clip_label, clip.clipIndex),
                  style = MaterialTheme.typography.labelMedium,
                  color = if (selected) MaterialTheme.colorScheme.primary
                    else MaterialTheme.colorScheme.onSurfaceVariant,
                )
              }
            }
          }
        }
      }

      if (activeClip.segments.isNotEmpty()) {
        LazyColumn(
          modifier = Modifier.fillMaxWidth().weight(1f, fill = false).heightIn(max = 380.dp),
          verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
          items(activeClip.segments, key = { it.sequence }) { segment ->
            Surface(
              shape = themedCorners(14),
              color = MaterialTheme.colorScheme.surfaceContainerLow,
              modifier = Modifier.fillMaxWidth(),
            ) {
              Column(
                modifier = Modifier.fillMaxWidth().padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
              ) {
                Row(
                  horizontalArrangement = Arrangement.spacedBy(8.dp),
                  verticalAlignment = Alignment.CenterVertically,
                ) {
                  Surface(
                    shape = CircleShape,
                    color = MaterialTheme.colorScheme.primaryContainer,
                    onClick = { if (activeClip.hasAudio) onSeekAndPlay(segment.startedAtMs) },
                    enabled = activeClip.hasAudio,
                    modifier = Modifier.testTag("note-transcript-seek-${segment.sequence}"),
                  ) {
                    Text(
                      text = formatRecordingClock(segment.startedAtMs),
                      modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                      style = MaterialTheme.typography.labelSmall,
                      fontFamily = FontFamily.Monospace,
                      color = MaterialTheme.colorScheme.primary,
                    )
                  }
                  segment.speakerLabel?.let { speaker ->
                    Text(
                      text = speaker,
                      style = MaterialTheme.typography.labelMedium,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                  }
                }
                SelectionContainer {
                  Text(segment.text, style = MaterialTheme.typography.bodyLarge)
                }
              }
            }
          }
        }
      } else if (activeClip.transcriptText.isNotBlank()) {
        Surface(
          shape = themedCorners(14),
          color = MaterialTheme.colorScheme.surfaceContainerLow,
          modifier = Modifier.fillMaxWidth(),
        ) {
          SelectionContainer {
            Text(
              text = activeClip.transcriptText,
              style = MaterialTheme.typography.bodyLarge,
              modifier = Modifier.fillMaxWidth().padding(14.dp),
            )
          }
        }
      } else {
        Text(
          text = stringResource(R.string.voice_note_empty_transcript),
          style = MaterialTheme.typography.bodyMedium,
          color = MaterialTheme.colorScheme.onSurfaceVariant,
          modifier = Modifier.padding(vertical = 12.dp),
        )
      }

      Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.End,
      ) {
        TextButton(
          onClick = { onRequestDelete(activeClip) },
          colors = ButtonDefaults.textButtonColors(contentColor = MaterialTheme.colorScheme.error),
          modifier = Modifier.testTag("note-recording-delete"),
        ) {
          Text(stringResource(R.string.voice_note_discard_action))
        }
      }
    }
  }
}

internal fun formatRecordingClock(milliseconds: Long): String {
  val seconds = milliseconds.coerceAtLeast(0L) / 1_000L
  val hours = seconds / 3_600L
  val minutes = (seconds % 3_600L) / 60L
  val remainder = seconds % 60L
  return if (hours > 0L) {
    "%02d:%02d:%02d".format(hours, minutes, remainder)
  } else {
    "%02d:%02d".format(minutes, remainder)
  }
}
