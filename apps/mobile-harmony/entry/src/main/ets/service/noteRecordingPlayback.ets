import { common } from '@kit.AbilityKit';
import { util } from '@kit.ArkTS';
import { fileIo as fs } from '@kit.CoreFileKit';
import { XopcNoteRecording } from '../model/noteRecording';
import { XopcNoteRecordingRepository } from '../repository/noteRecordingRepository';
import { XopcChatMediaPlayback } from './chatMediaPlayback';

/** Playback service for individual note recording clips via /api/notes/:noteId/recordings/:recordingId/audio. */
@ObservedV2
export class XopcNoteRecordingPlayback {
  @Trace noteId: string = '';
  @Trace recordingId: string = '';
  @Trace clipIndex: number = 0;
  @Trace durationMs: number = 0;
  @Trace loading: boolean = false;
  @Trace error: string = '';
  @Trace player: XopcChatMediaPlayback = new XopcChatMediaPlayback();

  private repository: XopcNoteRecordingRepository;
  private path: string = '';
  private generation: number = 0;

  constructor(repository: XopcNoteRecordingRepository = new XopcNoteRecordingRepository()) {
    this.repository = repository;
  }

  isActive(recordingId: string): boolean {
    return !!recordingId && this.recordingId === recordingId;
  }

  isPlaying(recordingId: string): boolean {
    return this.isActive(recordingId) && this.player.state === 'playing';
  }

  private isPlayerReusable(): boolean {
    const state = this.player.state;
    return state === 'prepared' || state === 'playing' || state === 'paused' || state === 'completed';
  }

  private isPlayerPreparing(): boolean {
    const state = this.player.state;
    return state === 'loading' || state === 'initialized';
  }

  async togglePlay(context: common.Context, recording: XopcNoteRecording): Promise<void> {
    if (this.recordingId === recording.id && this.path && !this.loading && this.isPlayerReusable()) {
      await this.player.toggle();
      return;
    }
    await this.loadAndOpen(context, recording);
  }

  /** Seeks to the requested second offset in a recording clip and starts playback. */
  async seekAndPlay(context: common.Context, recording: XopcNoteRecording, seconds: number): Promise<void> {
    const targetSeconds = Math.max(0, seconds);
    if (this.recordingId === recording.id && this.path && !this.loading) {
      if (this.isPlayerReusable()) {
        this.player.seek(targetSeconds);
        if (this.player.state !== 'playing') await this.player.play();
        return;
      }
      if (this.isPlayerPreparing()) {
        this.player.seek(targetSeconds);
        return;
      }
    }
    await this.loadAndOpen(context, recording, targetSeconds);
  }

  private async loadAndOpen(context: common.Context, recording: XopcNoteRecording,
    initialPositionSeconds?: number): Promise<void> {
    await this.stop();
    const generation = this.generation;
    this.noteId = recording.noteId;
    this.recordingId = recording.id;
    this.clipIndex = recording.clipIndex;
    this.durationMs = Math.max(0, recording.durationMs);
    this.loading = true;
    this.error = '';
    try {
      const bytes = await this.repository.audio(recording.noteId, recording.id);
      if (generation !== this.generation) return;
      const mime = (recording.mimeType ?? '').toLowerCase();
      const ext = mime.includes('mp4') || mime.includes('m4a') ? '.m4a'
        : mime.includes('mpeg') ? '.mp3'
        : mime.includes('webm') ? '.webm'
        : '.wav';
      const path = context.cacheDir + '/note-clip-' + util.generateRandomUUID() + ext;
      const file = await fs.open(path, fs.OpenMode.CREATE | fs.OpenMode.WRITE_ONLY);
      try {
        try {
          if (await fs.write(file.fd, bytes) !== bytes.byteLength) throw new Error('INCOMPLETE_MEDIA');
        } finally {
          await fs.close(file);
        }
      } catch (caught) {
        try { await fs.unlink(path); } catch (_error) {}
        throw caught as Error;
      }
      if (generation !== this.generation) {
        try { await fs.unlink(path); } catch (_error) {}
        return;
      }
      this.path = path;
      if (initialPositionSeconds !== undefined && initialPositionSeconds > 0) {
        await this.player.open(path, bytes.byteLength, true, undefined, { initialPosition: initialPositionSeconds });
      } else {
        await this.player.open(path, bytes.byteLength, true);
      }
      if (this.durationMs === 0 && this.player.duration > 0) {
        this.durationMs = Math.round(this.player.duration * 1000);
      }
    } catch (caught) {
      if (generation === this.generation) {
        this.error = (caught as Error).message || 'PLAYBACK_FAILED';
      }
    } finally {
      if (generation === this.generation) this.loading = false;
    }
  }

  async stop(): Promise<void> {
    this.generation++;
    this.loading = false;
    this.error = '';
    this.noteId = '';
    this.recordingId = '';
    this.clipIndex = 0;
    this.durationMs = 0;
    await this.player.stop();
    const path = this.path;
    this.path = '';
    if (path) {
      try { await fs.unlink(path); } catch (_error) {}
    }
  }
}

export const noteRecordingPlayback: XopcNoteRecordingPlayback = new XopcNoteRecordingPlayback();
