package ai.xopc.mobile.ui.main

import ai.xopc.mobile.R
import ai.xopc.mobile.gateway.NoteDetail
import ai.xopc.mobile.gateway.PendingVoiceNote
import ai.xopc.mobile.theme.themedCorners
import ai.xopc.mobile.gateway.VoiceNoteConsent
import ai.xopc.mobile.gateway.VoiceNoteDetail
import ai.xopc.mobile.gateway.VoiceNotesGateway
import ai.xopc.mobile.gateway.VoiceNoteLive
import android.Manifest
import android.content.pm.PackageManager
import android.media.MediaPlayer
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import java.io.File
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun VoiceNoteCapture(gatewayId: String, access: VoiceNotesGateway, insets: PaddingValues,
  recoveryOnly: Boolean = false, onClose: () -> Unit, onOpen: (VoiceNoteDetail) -> Unit) {
  val context = LocalContext.current
  val view = LocalView.current
  val owner = LocalLifecycleOwner.current
  val scope = rememberCoroutineScope()
  val recorder = remember(gatewayId) { VoiceNoteRecorder(scope) }
  var draft by remember(gatewayId) { mutableStateOf<PendingVoiceNote?>(null) }
  var live by remember(gatewayId) { mutableStateOf<VoiceNoteLive?>(null) }
  var fallbackTranscript by remember(gatewayId) { mutableStateOf("") }
  val streamText = live?.transcript?.collectAsState()?.value.orEmpty()
  val liveAvailable = live?.available?.collectAsState()?.value == true
  var elapsed by remember { mutableIntStateOf(0) }
  var settings by remember { mutableStateOf<VoiceNoteConsent?>(null) }
  var pending by remember { mutableStateOf<List<PendingVoiceNote>>(emptyList()) }
  var busy by remember { mutableStateOf(false) }
  var issue by remember { mutableIntStateOf(0) }
  var revision by remember { mutableIntStateOf(0) }
  var confirmClose by remember { mutableStateOf(false) }
  var pendingDiscard by remember(gatewayId) { mutableStateOf<PendingVoiceNote?>(null) }
  var pendingLoaded by remember(gatewayId) { mutableStateOf(false) }
  val active = recorder.phase == "recording" || recorder.phase == "paused"
  val finishing = recorder.phase == "finishing" || recorder.phase == "discarding"
  val close: () -> Unit = {
    if (!busy && !finishing) {
      if (active || recorder.phase == "ready") confirmClose = true else onClose()
    }
  }
  BackHandler(onBack = close)
  if (active) DisposableEffect(view) {
    val previous = view.keepScreenOn
    view.keepScreenOn = true
    onDispose { view.keepScreenOn = previous }
  }
  DisposableEffect(owner, recorder) {
    val observer = LifecycleEventObserver { _, event ->
      if (event == Lifecycle.Event.ON_STOP) recorder.stopRecording()
    }
    owner.lifecycle.addObserver(observer)
    onDispose {
      owner.lifecycle.removeObserver(observer)
      recorder.stopRecording()
    }
  }
  fun start() {
    val recording = PendingVoiceNote(UUID.randomUUID().toString(), System.currentTimeMillis(), segmented = true)
    val stream = access.liveTranscription(gatewayId)
    draft = recording
    live = stream
    fallbackTranscript = ""
    elapsed = 0
    issue = 0
    recorder.start({ index, wav -> access.append(gatewayId, recording, index, wav) },
      { frame -> stream?.audio(frame) })
  }
  val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
    if (it) start() else issue = R.string.voice_note_permission
  }
  LaunchedEffect(gatewayId, revision) {
    try {
      pending = access.pending(gatewayId)
      pendingLoaded = true
      settings = access.settings(gatewayId)
      if (issue == R.string.voice_note_load_error) issue = 0
      val previous = pending
      previous.mapNotNull { it.noteId }.distinct().forEach { id ->
        try {
          access.detail(gatewayId, id)
        } catch (error: CancellationException) { throw error }
        catch (_: Exception) { /* Keep the pending item when the Gateway is unavailable. */ }
      }
      if (previous.any { it.noteId != null }) pending = access.pending(gatewayId)
    } catch (error: CancellationException) { throw error }
    catch (_: Exception) { issue = R.string.voice_note_load_error }
  }
  LaunchedEffect(recorder.phase) {
    while (recorder.phase == "recording") {
      elapsed = recorder.elapsedSeconds
      delay(250)
    }
  }
  fun submit(draft: PendingVoiceNote) {
    scope.launch {
      busy = true
      issue = 0
      try {
        onOpen(access.submit(gatewayId, draft))
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) {
        live = null
        issue = R.string.voice_note_upload_error
        revision++
      } finally { busy = false }
    }
  }
  LaunchedEffect(live) { live?.connect() }
  LaunchedEffect(draft, active) {
    val recording = draft ?: return@LaunchedEffect
    if (!active) return@LaunchedEffect
    while (true) {
      try {
        access.publishLive(gatewayId, recording, live?.available?.value != true)?.let { fallbackTranscript = it }
        delay(1_500)
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) { delay(3_000) }
    }
  }
  LaunchedEffect(recorder.phase, confirmClose) {
    if (recorder.phase == "ready" && !confirmClose) {
      live?.commit()
      val saved = draft ?: return@LaunchedEffect
      pending = listOf(saved) + pending.filter { it.id != saved.id }
      recorder.reset()
      submit(saved)
    } else if (recorder.phase == "error") {
      confirmClose = false
      live = null
      revision++
    }
  }
  XopcFloatingHeaderScaffold(
    modifier = Modifier.fillMaxSize().padding(insets).testTag("voice-note-capture"),
    header = {
      XopcPageHeader(
        backTag = "voice-note-back",
        onBack = close,
        backEnabled = !busy && !finishing,
        title = stringResource(if (recoveryOnly) R.string.voice_note_pending else R.string.voice_note_title),
      )
    },
  ) { headerTopPadding ->
    Column(Modifier.fillMaxSize().padding(start = XopcDesignTokens.PagePaddingX, end = XopcDesignTokens.PagePaddingX, top = headerTopPadding + 4.dp),
      verticalArrangement = Arrangement.spacedBy(12.dp)) {
    if (confirmClose) XopcConfirmDialog(
      onDismiss = { if (!busy && !finishing) confirmClose = false },
      onConfirm = {
        confirmClose = false
        scope.launch {
          val current = draft
          recorder.discard()
          live = null
          busy = true
          try {
            if (current != null) access.discard(gatewayId, current)
            onClose()
          } catch (error: CancellationException) { throw error }
          catch (_: Exception) {
            issue = R.string.voice_note_discard_error
            revision++
          } finally { busy = false }
        }
      },
      title = stringResource(R.string.voice_note_discard),
      confirmLabel = stringResource(R.string.progress_confirm),
      destructive = true,
      confirmEnabled = !busy && !finishing,
    )
    pendingDiscard?.let { saved ->
      XopcConfirmDialog(
        onDismiss = { pendingDiscard = null },
        onConfirm = {
          pendingDiscard = null
          busy = true
          issue = 0
          scope.launch {
            try {
              access.discard(gatewayId, saved)
              pending = pending.filterNot { it.id == saved.id }
            } catch (error: CancellationException) { throw error }
            catch (_: Exception) { issue = R.string.voice_note_discard_error }
            finally { busy = false }
          }
        },
        title = stringResource(R.string.voice_note_discard),
        message = stringResource(R.string.voice_note_discard_local_message),
        confirmLabel = stringResource(R.string.voice_note_discard_action),
        destructive = true,
      )
    }
    if (issue != 0) Text(stringResource(issue), color = MaterialTheme.colorScheme.error,
      modifier = Modifier.testTag("voice-note-error"))
    if (busy || finishing) LinearProgressIndicator(Modifier.fillMaxWidth().testTag("voice-note-saving"))
    when {
      active -> {
        Surface(shape = themedCorners(20), color = MaterialTheme.colorScheme.surfaceContainerLow,
          modifier = Modifier.fillMaxWidth()) {
          Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 22.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Surface(shape = CircleShape,
              color = if (recorder.phase == "paused") MaterialTheme.colorScheme.surfaceContainerHigh
                else MaterialTheme.colorScheme.errorContainer) {
              Row(Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically) {
                Surface(shape = CircleShape,
                  color = if (recorder.phase == "paused") MaterialTheme.colorScheme.onSurfaceVariant
                    else MaterialTheme.colorScheme.error,
                  modifier = Modifier.size(7.dp)) {}
                Text(stringResource(if (recorder.phase == "paused") R.string.voice_recording_paused_seconds
                  else R.string.voice_recording_seconds, elapsed),
                  style = MaterialTheme.typography.labelMedium,
                  color = if (recorder.phase == "paused") MaterialTheme.colorScheme.onSurfaceVariant
                    else MaterialTheme.colorScheme.onErrorContainer,
                  modifier = Modifier.testTag("voice-note-timer"))
              }
            }
            Text(recordingTime(elapsed * 1000L),
              fontSize = 40.sp, fontWeight = FontWeight.Medium, fontFamily = FontFamily.Monospace,
              color = MaterialTheme.colorScheme.onSurface)
          }
        }
        Surface(shape = themedCorners(18), color = MaterialTheme.colorScheme.surfaceContainerLow,
          modifier = Modifier.fillMaxWidth().weight(1f)) {
          Column(Modifier.fillMaxSize().padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(stringResource(R.string.voice_note_live_transcript),
              style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            val preview = if (liveAvailable || fallbackTranscript.isBlank()) streamText else fallbackTranscript
            if (preview.isBlank()) {
              Text(stringResource(R.string.voice_note_live_waiting),
                style = MaterialTheme.typography.bodyMedium,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            } else {
              LazyColumn(Modifier.weight(1f).testTag("voice-note-live-text"), reverseLayout = true,
                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                items(preview.split('\n').asReversed()) { line ->
                  Text(line, style = MaterialTheme.typography.bodyLarge)
                }
              }
            }
          }
        }
        Row(Modifier.fillMaxWidth().padding(bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
          FilledTonalButton(onClick = {
            if (recorder.phase == "paused") recorder.resumeRecording()
            else { elapsed = recorder.elapsedSeconds; recorder.pauseRecording() }
          }, shape = CircleShape, modifier = Modifier.weight(1f).height(48.dp).testTag("voice-note-pause")) {
            Text(stringResource(if (recorder.phase == "paused") R.string.voice_note_resume else R.string.voice_note_pause))
          }
          Button(onClick = recorder::stopRecording, shape = CircleShape,
            colors = ButtonDefaults.buttonColors(containerColor = MaterialTheme.colorScheme.error,
              contentColor = MaterialTheme.colorScheme.onError),
            modifier = Modifier.weight(1f).height(48.dp).testTag("voice-note-finish")) {
            Text(stringResource(R.string.voice_note_finish))
          }
        }
      }
      finishing -> Unit
      settings?.acknowledged == false -> {
        Surface(shape = themedCorners(20), color = MaterialTheme.colorScheme.surfaceContainerLow,
          modifier = Modifier.fillMaxWidth()) {
          Column(Modifier.fillMaxWidth().padding(20.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text(stringResource(R.string.voice_note_consent), style = MaterialTheme.typography.bodyLarge,
              color = MaterialTheme.colorScheme.onSurface)
            Button(enabled = !busy, shape = CircleShape, onClick = {
              val policy = settings ?: return@Button
              scope.launch {
                busy = true
                try {
                  access.acknowledge(gatewayId, policy.version)
                  settings = policy.copy(acknowledged = true)
                  issue = 0
                } catch (error: CancellationException) { throw error }
                catch (_: Exception) { issue = R.string.voice_note_load_error }
                finally { busy = false }
              }
            }, modifier = Modifier.fillMaxWidth().height(48.dp).testTag("voice-note-consent")) {
              Text(stringResource(R.string.voice_note_agree))
            }
          }
        }
      }
      settings?.acknowledged == true && !recoveryOnly -> {
        Surface(shape = themedCorners(20), color = MaterialTheme.colorScheme.surfaceContainerLow,
          modifier = Modifier.fillMaxWidth()) {
          Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 28.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Surface(shape = CircleShape, color = MaterialTheme.colorScheme.primaryContainer,
              modifier = Modifier.size(64.dp)) {
              Box(contentAlignment = Alignment.Center) {
                Icon(painterResource(R.drawable.action_microphone), contentDescription = null,
                  tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(28.dp))
              }
            }
            Text(stringResource(R.string.voice_note_record_limit), style = MaterialTheme.typography.bodyMedium,
              color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
            if (recorder.phase == "error") {
              Text(stringResource(if (recorder.saveFailed) R.string.voice_note_save_error else R.string.voice_record_error),
                color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall,
                textAlign = TextAlign.Center)
            }
            Button(enabled = !busy, shape = CircleShape, onClick = {
              if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) start()
              else permission.launch(Manifest.permission.RECORD_AUDIO)
            }, modifier = Modifier.fillMaxWidth().height(48.dp).testTag("voice-note-record")) {
              Text(stringResource(R.string.voice_note_record))
            }
          }
        }
      }
      issue == R.string.voice_note_load_error -> TextButton(onClick = { revision++ }) {
        Text(stringResource(R.string.voice_note_retry))
      }
      recoveryOnly && pendingLoaded -> if (pending.isEmpty()) {
        Text(stringResource(R.string.voice_note_no_pending), color = MaterialTheme.colorScheme.onSurfaceVariant)
      }
      else -> LinearProgressIndicator(Modifier.fillMaxWidth())
    }
    if (!active && !finishing && pending.isNotEmpty()) LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
      if (!recoveryOnly) item {
        Text(stringResource(R.string.voice_note_pending), style = MaterialTheme.typography.titleMedium)
      }
      items(pending, key = { it.id }) { saved ->
        PendingRecordingCard(saved, !busy && settings?.acknowledged == true, !busy,
          onRecover = { submit(saved) }, onDiscard = { pendingDiscard = saved })
      }
    }
    }
  }
}

@Composable
private fun PendingRecordingCard(recording: PendingVoiceNote, canRecover: Boolean, canDiscard: Boolean,
  onRecover: () -> Unit, onDiscard: () -> Unit) {
  var menuOpen by remember { mutableStateOf(false) }
  Surface(Modifier.fillMaxWidth(), shape = themedCorners(14), color = MaterialTheme.colorScheme.surfaceContainer) {
    Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
      Text(recordingDate(recording.recordedAt), style = MaterialTheme.typography.titleSmall)
      Text(stringResource(R.string.voice_note_local_copy), style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant)
      Row(verticalAlignment = Alignment.CenterVertically) {
        FilledTonalButton(onClick = onRecover, enabled = canRecover,
          colors = ButtonDefaults.filledTonalButtonColors(containerColor = MaterialTheme.colorScheme.primaryContainer,
            contentColor = MaterialTheme.colorScheme.primary),
          modifier = Modifier.testTag("voice-note-upload-retry")) {
          Text(stringResource(R.string.voice_note_recover))
        }
        Spacer(Modifier.weight(1f))
        Box {
          IconButton(onClick = { menuOpen = true }, enabled = canDiscard) {
            Icon(painterResource(R.drawable.action_more_horizontal), stringResource(R.string.notes_more))
          }
          DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
            DropdownMenuItem(text = { Text(stringResource(R.string.voice_note_discard_action),
              color = MaterialTheme.colorScheme.error) }, onClick = {
              menuOpen = false
              onDiscard()
            })
          }
        }
      }
    }
  }
}

@Composable
internal fun VoiceNoteResult(
  detail: VoiceNoteDetail,
  loadAudio: suspend (File) -> Unit,
  onRetry: () -> Unit,
  busy: Boolean,
  retryError: Boolean,
  modifier: Modifier = Modifier,
  note: NoteDetail? = null,
  canEdit: Boolean = note?.remoteVersion != null,
  onEditNote: (Int) -> Unit = {},
  onToggleTask: ((Int, Boolean) -> Unit)? = null,
  onOpenLink: (String) -> Unit = {},
  noteReader: MarkdownNoteReadingState? = null,
) {
  val context = LocalContext.current
  val scope = rememberCoroutineScope()
  val headerTopPadding = LocalFloatingHeaderTopPadding.current
  var tab by rememberSaveable(detail.id) { mutableStateOf("summary") }

  // Floating mini audio playback state — capsule is visible ONLY while playback is active (playing or paused mid-session).
  var player by remember(detail.id) { mutableStateOf<MediaPlayer?>(null) }
  var sessionActive by remember(detail.id) { mutableStateOf(false) }
  var playing by remember(detail.id) { mutableStateOf(false) }
  var audioLoading by remember(detail.id) { mutableStateOf(false) }
  var audioFailed by remember(detail.id) { mutableStateOf(false) }
  var positionMs by remember(detail.id) { mutableLongStateOf(0L) }
  var totalDurationMs by remember(detail.id) { mutableLongStateOf(detail.durationMs.coerceAtLeast(0L)) }

  DisposableEffect(detail.id) {
    onDispose {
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

  fun closeAudioSession() {
    runCatching { player?.stop() }
    player?.release()
    player = null
    playing = false
    sessionActive = false
    positionMs = 0L
  }

  fun toggleAudioPlayback(seekToMs: Long? = null) {
    if (audioLoading) return
    val current = player
    if (current != null) {
      if (seekToMs != null) {
        runCatching { current.seekTo(seekToMs.toInt().coerceAtLeast(0)) }
        positionMs = seekToMs
        if (!playing) {
          ai.xopc.mobile.playback.MusicPlayback.pause()
          current.start()
          playing = true
        }
        sessionActive = true
      } else {
        if (playing) {
          current.pause()
          playing = false
        } else {
          ai.xopc.mobile.playback.MusicPlayback.pause()
          current.start()
          playing = true
        }
        sessionActive = true
      }
      return
    }
    scope.launch {
      audioLoading = true
      audioFailed = false
      var preparing: MediaPlayer? = null
      try {
        val file = withContext(Dispatchers.IO) { File.createTempFile("voice-note-", ".audio", context.cacheDir) }
        val ready = try {
          loadAudio(file)
          withContext(Dispatchers.IO) {
            MediaPlayer().also { tool ->
              preparing = tool
              tool.setDataSource(file.absolutePath)
              tool.prepare()
            }
          }
        } finally { file.delete() }
        ai.xopc.mobile.playback.MusicPlayback.pause()
        ready.setOnCompletionListener {
          playing = false
          sessionActive = false
          positionMs = 0L
        }
        if (seekToMs != null && seekToMs > 0L) {
          runCatching { ready.seekTo(seekToMs.toInt()) }
          positionMs = seekToMs
        }
        if (ready.duration > 0) totalDurationMs = ready.duration.toLong()
        ready.start()
        player = ready
        preparing = null
        playing = true
        sessionActive = true
      } catch (error: CancellationException) { throw error }
      catch (_: Exception) { audioFailed = true }
      finally { preparing?.release(); audioLoading = false }
    }
  }

  Box(modifier = modifier.fillMaxWidth()) {
    LazyColumn(
      modifier = Modifier.fillMaxSize()
        .swipePageSelection(listOf("summary", "transcript", "note"), tab, onSelect = { tab = it })
        .testTag("voice-note-detail"),
      contentPadding = PaddingValues(
        top = headerTopPadding + 8.dp,
        bottom = if (sessionActive) 88.dp else 28.dp,
      ),
      verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
      item(key = "voice-header") {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
          Box(
            modifier = Modifier
              .fillMaxWidth()
              .clickable(enabled = canEdit) { onEditNote(0) }
              .testTag("note-detail-edit"),
          ) {
            Text(
              text = voiceRecordingTitle(note?.title?.takeIf { it.isNotBlank() } ?: detail.title),
              style = MaterialTheme.typography.headlineMedium,
              fontWeight = FontWeight.Bold,
              modifier = Modifier.fillMaxWidth().testTag("note-detail-title"),
            )
          }
          Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalAlignment = Alignment.CenterVertically,
          ) {
            if (note != null) {
              Text(
                text = recordingDate(note.updatedAt),
                modifier = Modifier.weight(1f),
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            } else {
              Spacer(Modifier.weight(1f))
            }
            if (detail.audioSaved) {
              Surface(
                enabled = !audioLoading,
                onClick = { toggleAudioPlayback() },
                shape = CircleShape,
                color = MaterialTheme.colorScheme.primaryContainer,
                modifier = Modifier.height(30.dp).testTag("voice-note-playback"),
              ) {
                Row(
                  modifier = Modifier.padding(horizontal = 10.dp),
                  horizontalArrangement = Arrangement.spacedBy(5.dp),
                  verticalAlignment = Alignment.CenterVertically,
                ) {
                  if (audioLoading) {
                    CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 1.8.dp)
                  } else {
                    Icon(
                      painter = painterResource(
                        if (playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play,
                      ),
                      contentDescription = null,
                      tint = MaterialTheme.colorScheme.primary,
                      modifier = Modifier.size(14.dp),
                    )
                  }
                  Text(
                    text = when {
                      detail.durationMs > 0 -> recordingTime(detail.durationMs)
                      playing -> stringResource(R.string.voice_note_pause)
                      else -> stringResource(R.string.voice_note_play)
                    },
                    style = MaterialTheme.typography.labelMedium,
                    fontWeight = FontWeight.Medium,
                    fontFamily = if (detail.durationMs > 0) FontFamily.Monospace else FontFamily.Default,
                    color = MaterialTheme.colorScheme.primary,
                  )
                }
              }
            }
            if (note != null) {
              Surface(shape = CircleShape, color = MaterialTheme.colorScheme.surfaceContainerLow) {
                Text(
                  text = noteStatusLabel(note.status),
                  modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
                  style = MaterialTheme.typography.labelMedium,
                  color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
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
        }
      }

      if (detail.status != "completed" || detail.processing || detail.canRetry || retryError) {
        item(key = "voice-status") { VoiceNoteStatus(detail, busy, retryError, onRetry) }
      }

      item(key = "voice-tabs") {
        SegmentedTabs(
          options = listOf(
            SegmentOption("summary", stringResource(R.string.voice_note_summary), "voice-note-tab-summary"),
            SegmentOption("transcript", stringResource(R.string.voice_note_transcript), "voice-note-tab-transcript"),
            SegmentOption("note", stringResource(R.string.voice_note_tab_note), "voice-note-tab-note"),
          ),
          selected = tab,
          onSelect = { tab = it },
          swipeToSelect = true,
        )
      }

      when (tab) {
        "note" -> item(key = "voice-user-note") {
          val noteMarkdown = note?.markdown.orEmpty()
          if (noteMarkdown.isNotBlank()) {
            MarkdownContent(
              markdown = noteMarkdown,
              modifier = Modifier.fillMaxWidth().testTag("note-detail-body"),
              selectable = false,
              onOpenLink = onOpenLink,
              noteReader = noteReader,
              onToggleTask = if (canEdit) onToggleTask else null,
              collapsibleHeadings = true,
              onBlockTap = if (canEdit) onEditNote else null,
            )
          } else {
            Box(
              modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 160.dp)
                .clickable(enabled = canEdit) { onEditNote(0) }
                .padding(vertical = 12.dp)
                .testTag("note-detail-body"),
            ) {
              Text(
                text = stringResource(R.string.notes_tap_to_write),
                style = MaterialTheme.typography.bodyLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
          }
        }

        "transcript" -> {
          if (detail.segments.isEmpty()) item(key = "voice-transcript-fallback") {
            if (detail.transcript.isNotBlank()) {
              Surface(shape = themedCorners(16), color = MaterialTheme.colorScheme.surfaceContainerLow) {
                SelectionContainer {
                  Text(
                    detail.transcript,
                    Modifier.fillMaxWidth().padding(16.dp),
                    style = MaterialTheme.typography.bodyLarge,
                  )
                }
              }
            } else {
              Text(
                stringResource(R.string.voice_note_empty_transcript),
                color = MaterialTheme.colorScheme.onSurfaceVariant,
              )
            }
          }
          items(detail.segments, key = { it.index }) { segment ->
            Surface(shape = themedCorners(16), color = MaterialTheme.colorScheme.surfaceContainerLow) {
              Column(Modifier.fillMaxWidth().padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                  Surface(
                    shape = CircleShape,
                    color = MaterialTheme.colorScheme.primaryContainer,
                    onClick = { if (detail.audioSaved) toggleAudioPlayback(segment.startedAt) },
                    enabled = detail.audioSaved && !audioLoading,
                  ) {
                    Text(
                      recordingTime(segment.startedAt),
                      Modifier.padding(horizontal = 8.dp, vertical = 3.dp),
                      style = MaterialTheme.typography.labelSmall,
                      fontFamily = FontFamily.Monospace,
                      color = MaterialTheme.colorScheme.primary,
                    )
                  }
                  segment.speaker?.let { speaker ->
                    Text(
                      speaker,
                      style = MaterialTheme.typography.labelMedium,
                      color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                  }
                }
                SelectionContainer { Text(segment.text, style = MaterialTheme.typography.bodyLarge) }
              }
            }
          }
        }

        else -> {
          if (detail.summary.isNotBlank() || detail.keyPoints.isNotEmpty()) item(key = "voice-summary") {
            Surface(shape = themedCorners(18), color = MaterialTheme.colorScheme.surfaceContainerLow) {
              SelectionContainer {
                Column(Modifier.fillMaxWidth().padding(18.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                  Text(
                    stringResource(R.string.voice_note_summary),
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                  )
                  if (detail.summary.isNotBlank()) Text(
                    detail.summary,
                    style = MaterialTheme.typography.bodyLarge,
                    modifier = Modifier.testTag("voice-note-summary"),
                  )
                  detail.keyPoints.forEach { point ->
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                      Text("•", color = MaterialTheme.colorScheme.onSurfaceVariant)
                      Text(point, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                    }
                  }
                }
              }
            }
          } else if (detail.transcript.isNotBlank()) item(key = "voice-summary-fallback") {
            Surface(shape = themedCorners(16), color = MaterialTheme.colorScheme.surfaceContainerLow) {
              Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(detail.transcript.take(400), style = MaterialTheme.typography.bodyLarge)
                TextButton(onClick = { tab = "transcript" }) { Text(stringResource(R.string.voice_note_transcript)) }
              }
            }
          }
        }
      }
    }

    // Floating Mini Audio Control Capsule — ONLY rendered while audio playback is active (playing or paused mid-session).
    if (sessionActive) {
      VoiceNoteMiniAudioCapsule(
        playing = playing,
        positionMs = positionMs,
        durationMs = totalDurationMs,
        onTogglePlayPause = { toggleAudioPlayback() },
        onClose = ::closeAudioSession,
        modifier = Modifier
          .align(Alignment.BottomCenter)
          .padding(bottom = 12.dp),
      )
    }
  }
}

@Composable
private fun VoiceNoteMiniAudioCapsule(
  playing: Boolean,
  positionMs: Long,
  durationMs: Long,
  onTogglePlayPause: () -> Unit,
  onClose: () -> Unit,
  modifier: Modifier = Modifier,
) {
  val progress = if (durationMs > 0L) (positionMs.toFloat() / durationMs.toFloat()).coerceIn(0f, 1f) else 0f
  Surface(
    shape = CircleShape,
    color = MaterialTheme.colorScheme.surfaceContainerHigh,
    modifier = modifier
      .fillMaxWidth()
      .height(54.dp)
      .testTag("voice-note-mini-player"),
  ) {
    Row(
      modifier = Modifier.fillMaxSize().padding(horizontal = 8.dp),
      horizontalArrangement = Arrangement.spacedBy(10.dp),
      verticalAlignment = Alignment.CenterVertically,
    ) {
      Surface(
        onClick = onTogglePlayPause,
        shape = CircleShape,
        color = MaterialTheme.colorScheme.primaryContainer,
        modifier = Modifier.size(38.dp).testTag("voice-note-mini-toggle"),
      ) {
        Box(contentAlignment = Alignment.Center) {
          Icon(
            painter = painterResource(
              if (playing) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play,
            ),
            contentDescription = stringResource(if (playing) R.string.voice_note_pause else R.string.voice_note_play),
            tint = MaterialTheme.colorScheme.primary,
            modifier = Modifier.size(18.dp),
          )
        }
      }
      Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
          Text(
            text = recordingTime(positionMs),
            style = MaterialTheme.typography.labelSmall,
            fontFamily = FontFamily.Monospace,
            color = MaterialTheme.colorScheme.onSurface,
          )
          if (durationMs > 0L) {
            Text(
              text = recordingTime(durationMs),
              style = MaterialTheme.typography.labelSmall,
              fontFamily = FontFamily.Monospace,
              color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
          }
        }
        LinearProgressIndicator(
          progress = { progress },
          modifier = Modifier.fillMaxWidth().height(3.dp),
        )
      }
      Surface(
        onClick = onClose,
        shape = CircleShape,
        color = MaterialTheme.colorScheme.surfaceContainerLow,
        modifier = Modifier.size(34.dp).testTag("voice-note-mini-close"),
      ) {
        Box(contentAlignment = Alignment.Center) {
          ActionIcon(
            R.drawable.action_close,
            size = 15.dp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            contentDescription = stringResource(R.string.assistant_close),
          )
        }
      }
    }
  }
}

private val GENERATED_RECORDING_TITLE = Regex("""Discussion · \d{4}-\d{2}-\d{2} \d{2}:\d{2}""")

@Composable
internal fun voiceRecordingTitle(title: String): String =
  if (title.isBlank() || GENERATED_RECORDING_TITLE.matches(title)) stringResource(R.string.notes_create_voice) else title

@Composable
internal fun recordingDate(timestamp: Long): String {
  val context = LocalContext.current
  return android.text.format.DateUtils.formatDateTime(context, timestamp,
    android.text.format.DateUtils.FORMAT_SHOW_DATE or android.text.format.DateUtils.FORMAT_SHOW_YEAR or
      android.text.format.DateUtils.FORMAT_SHOW_TIME)
}

private fun recordingTime(milliseconds: Long): String {
  val seconds = milliseconds.coerceAtLeast(0) / 1000
  return "%02d:%02d".format(seconds / 60, seconds % 60)
}

@Composable
private fun VoiceNoteStatus(detail: VoiceNoteDetail, busy: Boolean, retryError: Boolean, onRetry: () -> Unit) {
  var expanded by rememberSaveable(detail.id) { mutableStateOf(false) }
  val status = when {
    detail.status == "completed" -> R.string.voice_note_completed
    detail.status == "cancelled" -> R.string.voice_note_cancelled
    detail.canRetry && !detail.audioSaved -> R.string.voice_note_upload_attention
    detail.canRetry && detail.failureStage == "organization" -> R.string.voice_note_summary_attention
    detail.canRetry -> R.string.voice_note_attention
    detail.status == "recording" -> R.string.voice_note_remote_recording
    !detail.audioSaved -> R.string.voice_note_saving
    detail.status == "organizing" -> R.string.voice_note_organizing
    else -> R.string.voice_note_transcribing
  }
  Surface(shape = themedCorners(14), color = MaterialTheme.colorScheme.surfaceContainerLow) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)) {
      if (detail.canRetry) {
        Surface(onClick = { expanded = !expanded }, color = MaterialTheme.colorScheme.surfaceContainerLow) {
          Row(Modifier.fillMaxWidth().heightIn(min = 44.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(stringResource(status), modifier = Modifier.weight(1f).testTag("voice-note-status"),
              style = MaterialTheme.typography.titleSmall)
            Icon(painterResource(R.drawable.action_chevron_down), null, Modifier.size(16.dp).rotate(if (expanded) 180f else 0f),
              tint = MaterialTheme.colorScheme.onSurfaceVariant)
          }
        }
        if (expanded) {
          Text(stringResource(if (detail.audioSaved) R.string.voice_note_retry_saved else R.string.voice_note_upload_error),
            style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
      } else {
        Text(stringResource(status), Modifier.padding(vertical = 8.dp).testTag("voice-note-status"),
          style = MaterialTheme.typography.titleSmall)
      }
      if (detail.processing || busy) LinearProgressIndicator(Modifier.fillMaxWidth().padding(bottom = 8.dp))
      if (retryError) Text(stringResource(R.string.voice_note_load_error), color = MaterialTheme.colorScheme.error,
        style = MaterialTheme.typography.bodySmall)
      if (detail.canRetry || retryError) {
        FilledTonalButton(onClick = onRetry, enabled = !busy,
          colors = ButtonDefaults.filledTonalButtonColors(containerColor = MaterialTheme.colorScheme.primaryContainer,
            contentColor = MaterialTheme.colorScheme.primary),
          modifier = Modifier.testTag("voice-note-result-retry")) {
          Text(stringResource(R.string.voice_note_retry))
        }
      }
    }
  }
}
