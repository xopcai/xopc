import { media } from '@kit.MediaKit';
import { fileIo as fs } from '@kit.CoreFileKit';
import { audio } from '@kit.AudioKit';
import { xopcLinkTransport } from './xopcLinkNative';

export type XopcChatMediaPlaybackResult = 'completed' | 'failed' | 'interrupted';

export interface XopcChatMediaPlaybackOptions {
  music?: boolean;
  initialPosition?: number;
  surfaceId?: string;
  onVideoSize?: (width: number, height: number) => void;
  onState?: (state: string) => void;
  onPosition?: (position: number) => void;
  onInterrupt?: () => void;
}

const GUARDED_VIDEO_REPREPARE_DISTANCE = 10;
const activePlaybackPaths: Map<string, number> = new Map<string, number>();

export function isChatMediaPlaybackPathActive(path: string): boolean {
  return (activePlaybackPaths.get(path) ?? 0) > 0;
}

function retainPlaybackPath(path: string): void {
  if (!path) return;
  activePlaybackPaths.set(path, (activePlaybackPaths.get(path) ?? 0) + 1);
}

function releasePlaybackPath(path: string): void {
  if (!path) return;
  const count = (activePlaybackPaths.get(path) ?? 0) - 1;
  if (count > 0) activePlaybackPaths.set(path, count);
  else activePlaybackPaths.delete(path);
}

interface XopcVideoSeek {
  position: number;
  resume: boolean;
  onPrepared?: () => void;
}

interface XopcGuardedVideo {
  surfaceId: string;
  muted: boolean;
  rangeStart: number;
  rangeUnsupported: boolean;
  seek?: XopcVideoSeek;
}

@ObservedV2
export class XopcChatMediaPlayback {
  @Trace state: string = 'idle';
  @Trace position: number = 0;
  @Trace duration: number = 0;
  @Trace error: string = '';
  private generation: number = 0;
  private player?: media.AVPlayer;
  private file?: fs.File;
  private localPath: string = '';
  private terminalResult?: XopcChatMediaPlaybackResult;
  private terminal?: (result: XopcChatMediaPlaybackResult) => void;
  private options?: XopcChatMediaPlaybackOptions;
  private guardedVideo?: XopcGuardedVideo;
  private pendingSeek?: number;

  open(path: string, length: number, autoPlay: boolean = false, onDuration?: (seconds: number) => void,
    options?: XopcChatMediaPlaybackOptions): Promise<void> {
    return this.openSource(path, length, false, autoPlay, onDuration, options);
  }

  openUrl(url: string, autoPlay: boolean = false, onDuration?: (seconds: number) => void,
    options?: XopcChatMediaPlaybackOptions): Promise<void> {
    return this.openSource(url, 0, true, autoPlay, onDuration, options);
  }

  private async openSource(source: string, length: number, remote: boolean, autoPlay: boolean,
    onDuration?: (seconds: number) => void, options?: XopcChatMediaPlaybackOptions): Promise<void> {
    const cleanup = this.stop(); const generation = this.generation;
    await cleanup; if (generation !== this.generation) return;
    this.options = options;
    this.terminalResult = undefined;
    this.state = 'loading'; this.error = '';
    try {
      if (!remote) {
        const file = await fs.open(source, fs.OpenMode.READ_ONLY);
        if (generation !== this.generation) { await fs.close(file); return; }
        this.file = file;
        this.localPath = source;
        retainPlaybackPath(source);
      }
      const player = await media.createAVPlayer();
      if (generation !== this.generation) { await player.release(); return; }
      this.player = player;
      player.on('stateChange', (state: string): void => {
        if (generation !== this.generation || this.player !== player) return;
        this.state = state;
        const seek = this.guardedVideo?.seek;
        if (seek) {
          if (state === 'prepared') seek.onPrepared?.();
          return;
        }
        if (state === 'initialized') {
          try {
            if (options?.music) {
              player.audioRendererInfo = { usage: audio.StreamUsage.STREAM_USAGE_MUSIC, rendererFlags: 0 };
            }
            if (options?.surfaceId) player.surfaceId = options.surfaceId;
            player.prepare().catch((error: Error): void => { this.fail(error, generation, options); });
          } catch (error) {
            this.fail(error as Error, generation, options);
            return;
          }
        }
        if (state === 'prepared') {
          if (options?.music) player.audioInterruptMode = audio.InterruptMode.INDEPENDENT_MODE;
          this.duration = player.duration > 0 ? player.duration / 1000 : 0;
          onDuration?.(this.duration);
          const initialSeek = this.pendingSeek !== undefined ? this.pendingSeek : options?.initialPosition;
          this.pendingSeek = undefined;
          if (initialSeek !== undefined && initialSeek > 0) this.seek(initialSeek);
          if (generation !== this.generation) return;
          if (autoPlay) {
            autoPlay = false;
            player.play().catch((error: Error): void => { this.fail(error, generation, options); });
          }
        }
        if (state === 'completed') this.settle('completed');
        options?.onState?.(state);
      });
      player.on('timeUpdate', (time: number): void => {
        if (generation === this.generation && !this.guardedVideo?.seek) {
          this.position = time / 1000;
          options?.onPosition?.(this.position);
        }
      });
      player.on('seekDone', (time: number): void => {
        if (generation === this.generation && !this.guardedVideo?.seek) {
          this.position = time / 1000;
          options?.onPosition?.(this.position);
        }
      });
      player.on('error', (error: Error): void => { this.fail(error, generation, options); });
      if (options?.onVideoSize) {
        player.on('videoSizeChange', (width: number, height: number): void => {
          if (generation === this.generation) options.onVideoSize?.(width, height);
        });
      }
      if (options?.onInterrupt) {
        player.on('audioInterrupt', (event: audio.InterruptEvent): void => {
          if (generation === this.generation && (event.hintType === audio.InterruptHint.INTERRUPT_HINT_PAUSE ||
            event.hintType === audio.InterruptHint.INTERRUPT_HINT_STOP)) options.onInterrupt?.();
        });
      }
      if (remote) {
        const guardHeaders = xopcLinkTransport.applyLocalGuardHeaders(source, {});
        if (Object.keys(guardHeaders).length > 0) {
          const mediaSource = media.createMediaSourceWithUrl(source, guardHeaders);
          if (options?.surfaceId) {
            this.guardedVideo = { surfaceId: options.surfaceId, muted: false, rangeStart: 0, rangeUnsupported: false };
            // Keep the post-seek refill small on the Link proxy.
            await player.setMediaSource(mediaSource, {
              showFirstFrameOnPrepare: true,
              preferredBufferDuration: 5,
              preferredBufferDurationForPlaying: 1,
            });
          } else {
            await player.setMediaSource(mediaSource);
          }
        } else {
          player.url = source;
        }
      } else if (this.file) player.fdSrc = { fd: this.file.fd, offset: 0, length };
    } catch (error) { this.fail(error as Error, generation, options); }
  }

  waitForTerminal(): Promise<XopcChatMediaPlaybackResult> {
    if (this.terminalResult) return Promise.resolve(this.terminalResult);
    return new Promise<XopcChatMediaPlaybackResult>((resolve: (result: XopcChatMediaPlaybackResult) => void): void => {
      this.terminal = resolve;
    });
  }

  private settle(result: XopcChatMediaPlaybackResult): void {
    if (this.terminalResult) return;
    this.terminalResult = result;
    const terminal = this.terminal; this.terminal = undefined;
    if (terminal) terminal(result);
  }

  async toggle(): Promise<void> {
    if (this.guardedVideo?.seek?.resume ?? (this.state === 'playing')) await this.pause();
    else await this.play();
  }

  async play(): Promise<void> {
    if (this.guardedVideo?.seek) { this.guardedVideo.seek.resume = true; return; }
    const generation = this.generation;
    try {
      if (['prepared', 'paused', 'completed'].includes(this.state)) await this.player?.play();
    } catch (error) { this.fail(error as Error, generation, this.options); }
  }

  async pause(): Promise<void> {
    if (this.guardedVideo?.seek) { this.guardedVideo.seek.resume = false; return; }
    const generation = this.generation;
    try { if (this.state === 'playing') await this.player?.pause(); }
    catch (error) { this.fail(error as Error, generation, this.options); }
  }

  setMuted(muted: boolean): void {
    if (this.guardedVideo) {
      this.guardedVideo.muted = muted;
      if (this.guardedVideo.seek) return;
    }
    if (!['prepared', 'playing', 'paused', 'completed'].includes(this.state)) return;
    try { this.player?.setVolume(muted ? 0 : 1); }
    catch (error) { this.fail(error as Error, this.generation, this.options); }
  }

  setVideoSurface(id: string): void {
    if (!id) return;
    if (this.guardedVideo) {
      this.guardedVideo.surfaceId = id;
      if (this.guardedVideo.seek) return;
    }
    if (!['prepared', 'playing', 'paused', 'completed'].includes(this.state)) return;
    try { if (this.player) this.player.surfaceId = id; }
    catch (error) { this.fail(error as Error, this.generation, this.options); }
  }

  seek(seconds: number): void {
    const safeSeconds = Math.max(0, seconds);
    const position = this.duration > 0 ? Math.min(safeSeconds, this.duration) : safeSeconds;
    const video = this.guardedVideo;
    const player = this.player;
    if (video?.seek) { video.seek.position = position; return; }
    if (this.state === 'loading' || this.state === 'initialized') {
      this.pendingSeek = safeSeconds;
      return;
    }
    if (!['prepared', 'playing', 'paused', 'completed'].includes(this.state)) return;
    if (video && player && !video.rangeUnsupported && position < this.duration &&
      (position < video.rangeStart || (this.state !== 'prepared' &&
        Math.abs(position - this.position) >= GUARDED_VIDEO_REPREPARE_DISTANCE))) {
      const seek: XopcVideoSeek = { position, resume: this.state === 'playing' };
      video.seek = seek;
      void this.prepareVideoSeek(player, video, seek, this.generation);
      return;
    }
    try {
      if (this.options?.surfaceId) this.player?.seek(Math.round(position * 1000), media.SeekMode.SEEK_CLOSEST);
      else this.player?.seek(Math.round(position * 1000));
      this.position = position;
    } catch (error) { this.fail(error as Error, this.generation, this.options); }
  }

  private async prepareVideoSeek(player: media.AVPlayer, video: XopcGuardedVideo, seek: XopcVideoSeek,
    generation: number): Promise<void> {
    const boundSurface = video.surfaceId;
    try {
      while (generation === this.generation) {
        // Preparing at the target uses the start watermark instead of the in-play seek buffer.
        await player.stop();
        if (generation !== this.generation) return;
        const position = seek.position;
        const timeMs = Math.min(Math.round(position * 1000), Math.round(this.duration * 1000) - 1);
        try {
          await player.setPlaybackRange(timeMs, -1, media.SeekMode.SEEK_CLOSEST);
          video.rangeStart = timeMs / 1000;
        } catch (error) {
          if (video.rangeStart > 0) throw new Error((error as Error).message);
          video.rangeUnsupported = true;
        }
        if (generation !== this.generation) return;
        const prepared = new Promise<void>((resolve: () => void): void => { seek.onPrepared = resolve; });
        await player.prepare();
        await prepared;
        seek.onPrepared = undefined;
        if (generation !== this.generation) return;
        if (!video.rangeUnsupported && position !== seek.position) continue;

        if (video.surfaceId !== boundSurface) player.surfaceId = video.surfaceId;
        player.setVolume(video.muted ? 0 : 1);
        video.seek = undefined;
        this.state = 'prepared';
        this.position = seek.position;
        this.options?.onPosition?.(this.position);
        if (generation !== this.generation) return;
        if (video.rangeUnsupported) player.seek(Math.round(seek.position * 1000), media.SeekMode.SEEK_CLOSEST);
        if (seek.resume) await player.play();
        else this.options?.onState?.('prepared');
        return;
      }
    } catch (error) { this.fail(error as Error, generation, this.options); }
  }

  private fail(error: Error, generation: number, options?: XopcChatMediaPlaybackOptions): void {
    if (generation !== this.generation) return;
    this.settle('failed');
    this.stop(); this.error = error.message; this.state = 'error';
    options?.onState?.('error');
  }

  async stop(): Promise<void> {
    this.settle('interrupted');
    this.generation++; this.state = 'idle'; this.position = 0; this.duration = 0; this.error = '';
    const player = this.player; const file = this.file; const localPath = this.localPath;
    this.options = undefined;
    this.pendingSeek = undefined;
    this.guardedVideo?.seek?.onPrepared?.();
    this.guardedVideo = undefined;
    this.player = undefined; this.file = undefined; this.localPath = '';
    if (localPath) releasePlaybackPath(localPath);
    try { await player?.release(); } catch (_) {}
    if (file) { try { await fs.close(file); } catch (_) {} }
  }
}
