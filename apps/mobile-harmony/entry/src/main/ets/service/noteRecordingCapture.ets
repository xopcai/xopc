import { abilityAccessCtrl, common, wantAgent } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { audio } from '@kit.AudioKit';
import { avSession } from '@kit.AVSessionKit';
import { backgroundTaskManager } from '@kit.BackgroundTasksKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import {
  NOTE_RECORDING_AAC_BIT_RATE,
  NOTE_RECORDING_BYTES_PER_MS,
  NOTE_RECORDING_MAX_DURATION_MS,
  NOTE_RECORDING_MAX_WAV_PCM_BYTES,
  NOTE_RECORDING_SAMPLE_RATE,
  xopcAudioLevel,
  xopcPcm16Wav,
  xopcPcmDurationMs,
  xopcWavHeader,
} from '../common/noteRecordingAudio';
import {
  XopcNoteRecording,
  XopcNoteRecordingCapturePhase,
  XopcNoteRecordingSegment,
} from '../model/noteRecording';
import { XopcNoteRecordingRepository } from '../repository/noteRecordingRepository';
import { noteAacNativeBridge, XopcNoteAacNativeBridge } from './noteRecordingAacNative';
import {
  XopcNoteRecordingLiveStream,
  XopcNoteRecordingLiveStreamCallbacks,
} from './noteRecordingLiveStream';

const XOPC_SHUTDOWN_TIMEOUT_MS: number = 1500;
const XOPC_MAX_PCM_BYTES_FOR_AAC: number = NOTE_RECORDING_MAX_DURATION_MS * NOTE_RECORDING_BYTES_PER_MS;

type CaptureStorageMode = 'aac-file' | 'wav-file' | 'memory-wav';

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

/** Multi-clip long-form voice capture service bound to any note via /api/notes/:noteId/recordings. */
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
  @Trace liveReconnecting: boolean = false;
  @Trace backgroundAvailable: boolean = false;
  @Trace error: string = '';
  @Trace lastFinishedRecording?: XopcNoteRecording;
  @Trace completionRevision: number = 0;

  private repository: XopcNoteRecordingRepository;
  private liveStreamFactory: XopcNoteRecordingLiveStreamFactory;
  private aacBridge: XopcNoteAacNativeBridge;
  private capturer?: audio.AudioCapturer;
  private context?: common.UIAbilityContext;
  private avSessionInstance?: avSession.AVSession;
  private live?: XopcNoteRecordingLiveStream;
  private language: string = '';
  private generation: number = 0;

  private storageMode: CaptureStorageMode = 'memory-wav';
  private maxPcmBytes: number = NOTE_RECORDING_MAX_WAV_PCM_BYTES;
  private outputFilePath: string = '';
  private outputFileMimeType: string = 'audio/wav';
  private outputFile?: fs.File;
  private aacHandle: number = 0;
  private outputFinalized: boolean = false;
  private pcmParts: Uint8Array[] = [];

  private capturedBytes: number = 0;
  private capturing: boolean = false;
  private starting: boolean = false;
  private backgroundRunning: boolean = false;
  private liveInterrupted: boolean = false;
  private clockTimer: number = -1;
  private captureTask: Promise<void> = Promise.resolve();
  private stopTask?: Promise<XopcNoteRecording | undefined>;

  constructor(
    repository: XopcNoteRecordingRepository = new XopcNoteRecordingRepository(),
    liveStreamFactory?: XopcNoteRecordingLiveStreamFactory,
    aacBridge: XopcNoteAacNativeBridge = noteAacNativeBridge,
  ) {
    this.repository = repository;
    this.aacBridge = aacBridge;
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
    this.liveReconnecting = false;
    this.backgroundAvailable = false;
    this.error = '';
    this.language = language.trim();
    this.pcmParts = [];
    this.capturedBytes = 0;
    this.liveInterrupted = false;
    this.outputFinalized = false;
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

      await this.prepareOutputStorage(context);
      if (generation !== this.generation) {
        await this.abortOutputStorage();
        void this.repository.remove(noteId, created.id).catch((): void => {});
        return undefined;
      }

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
        await this.abortOutputStorage();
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
      await this.abortOutputStorage();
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
    await this.abortOutputStorage();
    this.clearState();
    if (noteId && recordingId) {
      try { await this.repository.remove(noteId, recordingId); } catch (_error) {}
    }
  }

  private async prepareOutputStorage(context: common.UIAbilityContext): Promise<void> {
    await this.abortOutputStorage();
    this.storageMode = 'memory-wav';
    this.maxPcmBytes = NOTE_RECORDING_MAX_WAV_PCM_BYTES;
    this.outputFilePath = '';
    this.outputFileMimeType = 'audio/wav';
    this.outputFinalized = false;

    const baseDir = context?.filesDir || context?.cacheDir || '';
    if (!baseDir) return;
    const dir = baseDir + '/note-recordings';
    try {
      await fs.mkdir(dir, true);
    } catch (_error) {}
    void this.pruneStaleRecordingFiles(dir);

    // Prefer streaming hardware AAC-LC `.m4a` encoding (4 hours ≈ 86 MB, O(1) memory).
    if (this.aacBridge.isAvailable()) {
      const m4aPath = dir + '/clip-' + util.generateRandomUUID() + '.m4a';
      try {
        const file = await fs.open(m4aPath, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
        const handle = this.aacBridge.open(file.fd, NOTE_RECORDING_SAMPLE_RATE, NOTE_RECORDING_AAC_BIT_RATE);
        if (handle > 0) {
          this.storageMode = 'aac-file';
          this.maxPcmBytes = XOPC_MAX_PCM_BYTES_FOR_AAC;
          this.outputFile = file;
          this.outputFilePath = m4aPath;
          this.outputFileMimeType = 'audio/mp4';
          this.aacHandle = handle;
          return;
        }
        await fs.close(file);
        try { await fs.unlink(m4aPath); } catch (_error) {}
      } catch (_error) {
        try { await fs.unlink(m4aPath); } catch (_unlinkErr) {}
      }
    }

    // Fallback to streaming disk WAV (240 MiB ≈ 2h 11m, still O(1) memory).
    const wavPath = dir + '/clip-' + util.generateRandomUUID() + '.wav';
    try {
      const file = await fs.open(wavPath, fs.OpenMode.CREATE | fs.OpenMode.READ_WRITE | fs.OpenMode.TRUNC);
      const header = xopcWavHeader(0);
      await fs.write(file.fd, header.buffer.slice(header.byteOffset, header.byteOffset + header.byteLength));
      this.storageMode = 'wav-file';
      this.maxPcmBytes = NOTE_RECORDING_MAX_WAV_PCM_BYTES;
      this.outputFile = file;
      this.outputFilePath = wavPath;
      this.outputFileMimeType = 'audio/wav';
    } catch (_error) {
      try { await fs.unlink(wavPath); } catch (_unlinkErr) {}
      this.storageMode = 'memory-wav';
      this.maxPcmBytes = NOTE_RECORDING_MAX_WAV_PCM_BYTES;
    }
  }

  private writeCapturedPcmSync(copy: Uint8Array): void {
    if (this.storageMode === 'aac-file' && this.aacHandle > 0) {
      const ok = this.aacBridge.feed(
        this.aacHandle,
        copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength),
      );
      if (!ok) throw new Error('AAC_ENCODE_FAILED');
      return;
    }
    this.pcmParts.push(copy);
  }

  private async writeCapturedPcm(copy: Uint8Array): Promise<void> {
    if (this.storageMode === 'wav-file' && this.outputFile) {
      const buf = copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength);
      const written = await fs.write(this.outputFile.fd, buf);
      if (written !== copy.byteLength) throw new Error('DISK_WRITE_INCOMPLETE');
      return;
    }
    this.writeCapturedPcmSync(copy);
  }

  private async finalizeOutputStorage(): Promise<void> {
    if (this.outputFinalized) return;
    if (this.storageMode === 'aac-file') {
      const handle = this.aacHandle;
      this.aacHandle = 0;
      if (handle > 0) {
        try { await this.aacBridge.finish(handle); } catch (_error) {}
      }
      if (this.outputFile) {
        try { await fs.close(this.outputFile); } catch (_error) {}
        this.outputFile = undefined;
      }
      this.outputFinalized = true;
      return;
    }
    if (this.storageMode === 'wav-file' && this.outputFile) {
      try {
        const header = xopcWavHeader(this.capturedBytes);
        await fs.write(
          this.outputFile.fd,
          header.buffer.slice(header.byteOffset, header.byteOffset + header.byteLength),
          { offset: 0, length: header.byteLength },
        );
      } finally {
        try { await fs.close(this.outputFile); } catch (_error) {}
        this.outputFile = undefined;
      }
      this.outputFinalized = true;
    }
  }

  private async pruneStaleRecordingFiles(dir: string): Promise<void> {
    const cutoffSec = Math.floor((Date.now() - 24 * 60 * 60 * 1000) / 1000);
    try {
      const names = await fs.listFile(dir);
      for (const name of names) {
        const fullPath = dir + '/' + name;
        if (fullPath === this.outputFilePath) continue;
        try {
          const stat = await fs.stat(fullPath);
          if (stat.isFile() && stat.mtime > 0 && stat.mtime < cutoffSec) {
            await fs.unlink(fullPath);
          }
        } catch (_itemErr) {}
      }
    } catch (_error) {}
  }

  private async abortOutputStorage(): Promise<void> {
    const handle = this.aacHandle;
    this.aacHandle = 0;
    if (handle > 0) {
      this.aacBridge.abort(handle);
    }
    if (this.outputFile) {
      try { await fs.close(this.outputFile); } catch (_error) {}
      this.outputFile = undefined;
    }
    const path = this.outputFilePath;
    this.outputFilePath = '';
    this.outputFinalized = false;
    if (path) {
      try { await fs.unlink(path); } catch (_error) {}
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
    await this.finalizeOutputStorage();

    const durationMs = Math.max(this.elapsedMs, xopcPcmDurationMs(this.capturedBytes));
    const segments = this.liveSegments.slice();
    const transcriptText = this.liveTranscript.trim();
    const ext = this.outputFileMimeType === 'audio/mp4' ? '.m4a' : '.wav';
    const fileName = 'clip-' + Math.max(1, clipIndex).toString() + ext;
    const wav = this.storageMode === 'memory-wav' && this.pcmParts.length > 0
      ? xopcPcm16Wav(this.pcmParts)
      : undefined;
    const filePath = this.storageMode !== 'memory-wav' && this.outputFilePath && this.capturedBytes > 0
      ? this.outputFilePath
      : undefined;

    try {
      const finished = await this.repository.finish(noteId, recordingId, {
        durationMs,
        transcriptText: transcriptText || undefined,
        language: this.language || undefined,
        segments: segments.length > 0 ? segments : undefined,
        wav,
        filePath,
        fileName,
        mimeType: this.outputFileMimeType,
        liveInterrupted: this.liveInterrupted || undefined,
      });
      this.lastFinishedRecording = finished;
      this.completionRevision++;
      await this.abortOutputStorage();
      this.clearState();
      return finished;
    } catch (caught) {
      // Preserve finalized disk file / memory audio so retryFinish() can re-upload safely.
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
    this.liveReconnecting = false;
    this.backgroundAvailable = false;
    this.error = '';
    this.language = '';
    this.pcmParts = [];
    this.capturedBytes = 0;
    this.liveInterrupted = false;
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
        const remaining = this.maxPcmBytes - this.capturedBytes;
        if (remaining <= 0) {
          void this.stop();
          return;
        }
        const offsetMs = xopcPcmDurationMs(this.capturedBytes);
        const copy = bytes.slice(0, Math.min(bytes.byteLength, remaining));
        this.capturedBytes += copy.byteLength;
        this.elapsedMs = xopcPcmDurationMs(this.capturedBytes);
        this.level = xopcAudioLevel(copy);
        try {
          this.live?.sendAudio(copy, offsetMs);
        } catch (_error) {
          this.liveInterrupted = true;
          void this.releaseLiveStream(false);
        }
        if (this.storageMode === 'wav-file') {
          await this.writeCapturedPcm(copy);
        } else {
          this.writeCapturedPcmSync(copy);
        }
        if (this.capturedBytes >= this.maxPcmBytes) {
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
        await this.finalizeOutputStorage();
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
      onReconnecting: (reconnecting: boolean): void => {
        if (generation === this.generation) {
          this.liveReconnecting = reconnecting;
          if (reconnecting) this.liveInterrupted = true;
        }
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
    this.liveReconnecting = false;
    if (!live) return;
    try {
      if (commit) await live.commitAndClose();
      else await live.close();
      if (typeof live.isInterrupted === 'function' && live.isInterrupted()) {
        this.liveInterrupted = true;
      }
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
