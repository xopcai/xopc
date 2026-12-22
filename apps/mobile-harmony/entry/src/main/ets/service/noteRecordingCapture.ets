import { abilityAccessCtrl, common, wantAgent } from '@kit.AbilityKit';
import { audio } from '@kit.AudioKit';
import { avSession } from '@kit.AVSessionKit';
import { backgroundTaskManager } from '@kit.BackgroundTasksKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  NOTE_RECORDING_SAMPLE_RATE,
  xopcAudioLevel,
  xopcPcm16Wav,
  xopcPcmDurationMs,
} from '../common/noteRecordingAudio';
import {
  XopcNoteRecording,
  XopcNoteRecordingCapturePhase,
  XopcNoteRecordingSegment,
} from '../model/noteRecording';
import { XopcNoteRecordingRepository } from '../repository/noteRecordingRepository';
import {
  XopcNoteRecordingLiveStream,
  XopcNoteRecordingLiveStreamCallbacks,
} from './noteRecordingLiveStream';

const XOPC_NOTE_RECORDING_MAX_PCM_BYTES: number = 31 * 1024 * 1024;
const XOPC_SHUTDOWN_TIMEOUT_MS: number = 1500;

export type XopcNoteRecordingLiveStreamFactory = (
  callbacks: XopcNoteRecordingLiveStreamCallbacks,
) => XopcNoteRecordingLiveStream;

function waitWithTimeout(task: Promise<void>): Promise<boolean> {
  return new Promise<boolean>((resolve: (complete: boolean) => void): void => {
    const timer = setTimeout((): void => { resolve(false); }, XOPC_SHUTDOWN_TIMEOUT_MS);
    const done = (complete: boolean): void => { clearTimeout(timer); resolve(complete); };
    task.then((): void => { done(true); }, (): void => { done(false); });
  });
}

/** Multi-clip voice capture service bound directly to any note via /api/notes/:noteId/recordings. */
@ObservedV2
export class XopcNoteRecordingCapture {
  @Trace phase: XopcNoteRecordingCapturePhase = 'idle';
  @Trace noteId: string = '';
  @Trace recordingId: string = '';
  @Trace clipIndex: number = 0;
  @Trace elapsedMs: number = 0;
  @Trace level: number = 0;
  @Trace liveTranscript: string = '';
  @Trace liveInterim: string = '';
  @Trace liveSegments: XopcNoteRecordingSegment[] = [];
  @Trace liveActive: boolean = false;
  @Trace backgroundAvailable: boolean = false;
  @Trace error: string = '';
  @Trace lastFinishedRecording?: XopcNoteRecording;
  @Trace completionRevision: number = 0;

  private repository: XopcNoteRecordingRepository;
  private liveStreamFactory: XopcNoteRecordingLiveStreamFactory;
  private capturer?: audio.AudioCapturer;
  private context?: common.UIAbilityContext;
  private avSessionInstance?: avSession.AVSession;
  private live?: XopcNoteRecordingLiveStream;
  private language: string = '';
  private generation: number = 0;
  private pcmParts: Uint8Array[] = [];
  private capturedBytes: number = 0;
  private capturing: boolean = false;
  private starting: boolean = false;
  private backgroundRunning: boolean = false;
  private clockTimer: number = -1;
  private captureTask: Promise<void> = Promise.resolve();
  private stopTask?: Promise<XopcNoteRecording | undefined>;

  constructor(
    repository: XopcNoteRecordingRepository = new XopcNoteRecordingRepository(),
    liveStreamFactory?: XopcNoteRecordingLiveStreamFactory,
  ) {
    this.repository = repository;
    this.liveStreamFactory = liveStreamFactory
      ?? ((callbacks: XopcNoteRecordingLiveStreamCallbacks): XopcNoteRecordingLiveStream =>
        new XopcNoteRecordingLiveStream(callbacks, this.repository));
  }

  get active(): boolean {
    return this.phase === 'starting' || this.phase === 'recording'
      || this.phase === 'paused' || this.phase === 'finishing';
  }

  isRecordingNote(noteId: string): boolean {
    if (!noteId) return false;
    return (this.active || (this.phase === 'error' && !!this.recordingId)) && this.noteId === noteId;
  }

  async start(
    context: common.UIAbilityContext,
    noteId: string,
    language: string = '',
  ): Promise<XopcNoteRecording | undefined> {
    if (!noteId || this.active || this.starting || this.stopTask) return undefined;
    this.starting = true;
    const generation = ++this.generation;
    this.phase = 'starting';
    this.noteId = noteId;
    this.recordingId = '';
    this.clipIndex = 0;
    this.elapsedMs = 0;
    this.level = 0;
    this.liveTranscript = '';
    this.liveInterim = '';
    this.liveSegments = [];
    this.liveActive = false;
    this.backgroundAvailable = false;
    this.error = '';
    this.language = language.trim();
    this.pcmParts = [];
    this.capturedBytes = 0;
    this.context = context;

    try {
      const permission = await abilityAccessCtrl.createAtManager().requestPermissionsFromUser(
        context,
        ['ohos.permission.MICROPHONE'],
      );
      if (generation !== this.generation) return undefined;
      if (permission.authResults[0] !== 0) throw new Error('MICROPHONE_PERMISSION_REQUIRED');

      const created = await this.repository.start(noteId, this.language || undefined, Date.now());
      if (generation !== this.generation) {
        void this.repository.remove(noteId, created.id).catch((): void => {});
        return undefined;
      }
      this.recordingId = created.id;
      this.clipIndex = created.clipIndex;

      const streamInfo: audio.AudioStreamInfo = {
        samplingRate: NOTE_RECORDING_SAMPLE_RATE,
        channels: audio.AudioChannel.CHANNEL_1,
        sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE,
        encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW,
      };
      this.capturer = await audio.createAudioCapturer({
        streamInfo,
        capturerInfo: { source: audio.SourceType.SOURCE_TYPE_MIC, capturerFlags: 0 },
      });
      this.capturer.on('audioInterrupt', (_event: audio.InterruptEvent): void => {
        if (generation === this.generation && this.capturing) {
          this.phase = 'paused';
          this.level = 0;
          this.live?.pause();
        }
      });
      await this.capturer.start();
      if (generation !== this.generation) {
        await this.releaseAudio();
        return undefined;
      }

      this.capturing = true;
      this.phase = 'recording';
      this.startClock(generation);
      this.captureTask = this.captureLoop(generation);
      void this.startBackground(context, generation);
      this.startLiveStream(generation, noteId, created.id, this.language || undefined);
      return created;
    } catch (caught) {
      await this.releaseAudio();
      if (generation === this.generation) {
        if (this.recordingId) {
          const id = this.recordingId;
          this.recordingId = '';
          void this.repository.remove(noteId, id).catch((): void => {});
        }
        this.error = (caught as Error).message || 'CAPTURE_FAILED';
        this.phase = 'idle';
        this.noteId = '';
        this.clipIndex = 0;
      }
      throw caught as Error;
    } finally {
      this.starting = false;
    }
  }

  togglePause(): void {
    if (this.phase === 'recording') {
      this.phase = 'paused';
      this.level = 0;
      this.live?.pause();
    } else if (this.phase === 'paused') {
      this.phase = 'recording';
      this.live?.resume(this.elapsedMs);
    }
  }

  stop(): Promise<XopcNoteRecording | undefined> {
    if (this.stopTask) return this.stopTask;
    this.stopTask = this.finishRecording().finally((): void => {
      this.stopTask = undefined;
    });
    return this.stopTask;
  }

  async retryFinish(): Promise<XopcNoteRecording | undefined> {
    if (this.phase !== 'error' || !this.noteId || !this.recordingId) return undefined;
    return this.stop();
  }

  async cancel(): Promise<void> {
    ++this.generation;
    const noteId = this.noteId;
    const recordingId = this.recordingId;
    this.capturing = false;
    this.clearClock();
    await this.releaseAudio();
    await waitWithTimeout(this.captureTask);
    await this.releaseLiveStream(false);
    this.clearState();
    if (noteId && recordingId) {
      try { await this.repository.remove(noteId, recordingId); } catch (_error) {}
    }
  }

  private async finishRecording(): Promise<XopcNoteRecording | undefined> {
    const noteId = this.noteId;
    const recordingId = this.recordingId;
    const clipIndex = this.clipIndex;
    if (!noteId || !recordingId) return undefined;
    if (this.phase !== 'recording' && this.phase !== 'paused' && this.phase !== 'error') return undefined;

    this.phase = 'finishing';
    this.error = '';
    this.capturing = false;
    this.level = 0;
    this.clearClock();

    await this.releaseAudio();
    await waitWithTimeout(this.captureTask);
    await this.releaseLiveStream(true);

    const durationMs = Math.max(this.elapsedMs, xopcPcmDurationMs(this.capturedBytes));
    const wav = this.pcmParts.length > 0 ? xopcPcm16Wav(this.pcmParts) : undefined;
    const segments = this.liveSegments.slice();
    const transcriptText = this.liveTranscript.trim();

    try {
      const finished = await this.repository.finish(noteId, recordingId, {
        durationMs,
        transcriptText: transcriptText || undefined,
        language: this.language || undefined,
        segments: segments.length > 0 ? segments : undefined,
        wav,
        fileName: 'clip-' + Math.max(1, clipIndex).toString() + '.wav',
        mimeType: 'audio/wav',
      });
      this.lastFinishedRecording = finished;
      this.completionRevision++;
      this.clearState();
      return finished;
    } catch (caught) {
      this.error = (caught as Error).message || 'RECORDING_FINISH_FAILED';
      this.phase = 'error';
      hilog.warn(0x0000, 'XopcNoteRecording', 'Finish recording failed: %{public}s', this.error);
      return undefined;
    }
  }

  private clearState(): void {
    this.phase = 'idle';
    this.noteId = '';
    this.recordingId = '';
    this.clipIndex = 0;
    this.elapsedMs = 0;
    this.level = 0;
    this.liveTranscript = '';
    this.liveInterim = '';
    this.liveSegments = [];
    this.liveActive = false;
    this.backgroundAvailable = false;
    this.error = '';
    this.language = '';
    this.pcmParts = [];
    this.capturedBytes = 0;
    this.context = undefined;
  }

  private async captureLoop(generation: number): Promise<void> {
    const capturer = this.capturer;
    if (!capturer) return;
    const size = Math.max(640, capturer.getBufferSizeSync());
    try {
      while (generation === this.generation && this.capturing) {
        const data = await capturer.read(size, true);
        if (generation !== this.generation || !this.capturing) return;
        const bytes = new Uint8Array(data);
        if (this.phase === 'paused' || !bytes.byteLength) continue;
        const remaining = XOPC_NOTE_RECORDING_MAX_PCM_BYTES - this.capturedBytes;
        if (remaining <= 0) {
          void this.stop();
          return;
        }
        const offsetMs = xopcPcmDurationMs(this.capturedBytes);
        const copy = bytes.slice(0, Math.min(bytes.byteLength, remaining));
        this.pcmParts.push(copy);
        this.capturedBytes += copy.byteLength;
        this.elapsedMs = xopcPcmDurationMs(this.capturedBytes);
        this.level = xopcAudioLevel(copy);
        try {
          this.live?.sendAudio(copy, offsetMs);
        } catch (_error) {
          void this.releaseLiveStream(false);
        }
        if (this.capturedBytes >= XOPC_NOTE_RECORDING_MAX_PCM_BYTES) {
          void this.stop();
          return;
        }
      }
    } catch (caught) {
      if (generation === this.generation && this.capturing) {
        this.error = (caught as Error).message || 'CAPTURE_FAILED';
        this.capturing = false;
        this.level = 0;
        this.clearClock();
        await this.releaseAudio();
        await this.releaseLiveStream(false);
        this.phase = 'error';
      }
    }
  }

  private startLiveStream(generation: number, noteId: string, recordingId: string, language?: string): void {
    const live = this.liveStreamFactory({
      onTranscript: (text: string, segments: XopcNoteRecordingSegment[], interim: string): void => {
        if (generation !== this.generation) return;
        this.liveTranscript = text;
        this.liveSegments = segments;
        this.liveInterim = interim;
      },
      onAvailability: (available: boolean): void => {
        if (generation === this.generation) this.liveActive = available;
      },
    });
    this.live = live;
    void live.start(noteId, recordingId, language).catch((): void => {
      if (generation === this.generation) this.liveActive = false;
    });
  }

  private async releaseLiveStream(commit: boolean): Promise<void> {
    const live = this.live;
    this.live = undefined;
    this.liveActive = false;
    if (!live) return;
    try {
      if (commit) await live.commitAndClose();
      else await live.close();
      const finalSegments = live.getSegments();
      if (finalSegments.length > this.liveSegments.length) {
        this.liveSegments = finalSegments;
      }
      const combined = live.getCombinedTranscript();
      if (combined.length > this.liveTranscript.length) {
        this.liveTranscript = combined;
      }
    } catch (_error) {}
  }

  private startClock(generation: number): void {
    this.clearClock();
    this.clockTimer = setInterval((): void => {
      if (generation === this.generation && this.phase === 'recording') {
        this.elapsedMs = xopcPcmDurationMs(this.capturedBytes);
      }
    }, 250);
  }

  private clearClock(): void {
    if (this.clockTimer !== -1) clearInterval(this.clockTimer);
    this.clockTimer = -1;
  }

  private async startBackground(context: common.UIAbilityContext, generation: number): Promise<void> {
    try {
      const session = await avSession.createAVSession(context, 'xopc-note-recording', 'audio');
      if (generation !== this.generation || !this.capturing) { await session.destroy(); return; }
      this.avSessionInstance = session;
      session.on('stop', (): void => { if (generation === this.generation) void this.stop(); });
      await session.setAVMetadata({ assetId: 'xopc-note-recording', title: 'xopc', artist: 'Note recording' });
      await session.setAVPlaybackState({
        state: avSession.PlaybackState.PLAYBACK_STATE_PLAY,
        speed: 1,
        position: { elapsedTime: 0, updateTime: Date.now() },
      });
      await session.activate();
      const agent = await wantAgent.getWantAgent({
        wants: [{ bundleName: context.abilityInfo?.bundleName || context.applicationInfo?.name || 'ai.xopc.xopc', abilityName: 'EntryAbility' }],
        actionType: wantAgent.OperationType.START_ABILITY,
        requestCode: 3,
        actionFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG],
      });
      await backgroundTaskManager.startBackgroundRunning(context, ['audioRecording'], agent);
      this.backgroundRunning = generation === this.generation && this.capturing;
      this.backgroundAvailable = this.backgroundRunning;
      if (!this.backgroundRunning) {
        await backgroundTaskManager.stopBackgroundRunning(context);
        await session.destroy();
      }
    } catch (_error) {
      this.backgroundAvailable = false;
    }
  }

  private async releaseAudio(): Promise<void> {
    this.clearClock();
    this.capturing = false;
    const capturer = this.capturer;
    const session = this.avSessionInstance;
    const context = this.context;
    const backgroundRunning = this.backgroundRunning;
    this.capturer = undefined;
    this.avSessionInstance = undefined;
    this.backgroundRunning = false;
    if (capturer) {
      try { capturer.off('audioInterrupt'); } catch (_error) {}
      try { await waitWithTimeout(capturer.stop()); } catch (_error) {}
      try { await waitWithTimeout(capturer.release()); } catch (_error) {}
    }
    if (session) {
      try { await waitWithTimeout(session.setAVPlaybackState({ state: avSession.PlaybackState.PLAYBACK_STATE_STOP })); } catch (_error) {}
      try { await waitWithTimeout(session.deactivate()); } catch (_error) {}
      try { await waitWithTimeout(session.destroy()); } catch (_error) {}
    }
    if (context && backgroundRunning) {
      try { await waitWithTimeout(backgroundTaskManager.stopBackgroundRunning(context)); } catch (_error) {}
    }
  }
}

export const noteRecordingCapture: XopcNoteRecordingCapture = new XopcNoteRecordingCapture();
