import { abilityAccessCtrl, common, wantAgent } from '@kit.AbilityKit';
import { audio } from '@kit.AudioKit';
import { avSession } from '@kit.AVSessionKit';
import { backgroundTaskManager } from '@kit.BackgroundTasksKit';
import { hilog } from '@kit.PerformanceAnalysisKit';
import { systemDateTime } from '@kit.BasicServicesKit';
import { XopcVoiceOpusConfig } from '../model/voice';
import { xopcVoiceNative } from './xopcLinkNative';
import { XopcVoiceNativeBridge } from './xopcLinkTransport';

export const XOPC_BARGE_IN_FADE_MS: number = 15;
const XOPC_PLAYBACK_SAMPLE_RATE: number = 24000;
const XOPC_BARGE_IN_FADE_BYTES: number = Math.round(XOPC_PLAYBACK_SAMPLE_RATE * XOPC_BARGE_IN_FADE_MS / 1000) * 2;

// HarmonyOS @ohos.multimodalInput.keyCode values for headset and media keys.
const KEY_ACTION_DOWN: number = 1;
const KEYCODE_MEDIA_PLAY_PAUSE: number = 10;
const KEYCODE_MEDIA_STOP: number = 11;
const KEYCODE_VOLUME_MUTE: number = 22;
const KEYCODE_MUTE: number = 23;
const KEYCODE_MEDIA_PLAY: number = 2085;
const KEYCODE_MEDIA_PAUSE: number = 2086;
const KEYCODE_PLAYPAUSE: number = 2630;

export type XopcVoiceHeadsetAction = 'toggle_mute' | 'toggle_hold' | 'hangup';

export interface XopcVoiceNativeMediaConfig {
  peerEndpointId: string;
  relayUrl?: string;
  directAddrs?: string[];
  sessionId: string;
  mediaToken: string;
  connectionEpoch: number;
  sampleRateIn?: number;
  sampleRateOut?: number;
  codec?: string;
  opus?: XopcVoiceOpusConfig;
  runtimeKey?: string;
}

interface XopcVoiceNativeJsonResult {
  ok?: boolean;
  error?: string;
  captureFast?: boolean;
  playbackFast?: boolean;
}

interface XopcVoiceNativeOpenPayload {
  peerEndpointId: string;
  relayUrl?: string;
  directAddrs?: string[];
  sessionId: string;
  mediaToken: string;
  connectionEpoch: number;
  sampleRateIn: number;
  sampleRateOut: number;
  codec: string;
  opus?: XopcVoiceOpusConfig;
}

export interface XopcVoiceAudioCallbacks {
  onInput: (bytes: Uint8Array, capturedAtMs: number) => void;
  onBuffered: (responseId: string, milliseconds: number) => void;
  onPlayed: (responseId: string, milliseconds: number, source: string) => void;
  onRoute: (name: string) => void;
  onFailure: (reason: string) => void;
  onMediaPlay?: () => void;
  onMediaPause?: () => void;
  onMediaStop?: () => void;
  onToggleMute?: () => void;
  onHeadsetButton?: (action: XopcVoiceHeadsetAction) => void;
  onNativeFallback?: (reason: string) => void;
}

/**
 * Applies a pop-free half-cosine fade-out envelope (default 15 ms @ 24 kHz) to signed 16-bit LE PCM audio.
 * Samples beyond the fade window are zeroed.
 */
export function applyCosineFadeOutPcm16(
  pcmBytes: Uint8Array,
  sampleRate: number = XOPC_PLAYBACK_SAMPLE_RATE,
  fadeMs: number = XOPC_BARGE_IN_FADE_MS,
): Uint8Array {
  const usableBytes = pcmBytes.byteLength - (pcmBytes.byteLength % 2);
  const out = new Uint8Array(usableBytes);
  if (usableBytes === 0) return out;
  const totalSamples = usableBytes / 2;
  const targetFadeSamples = fadeMs <= 0 ? 0 : Math.max(1, Math.round(sampleRate * fadeMs / 1000));
  const fadeSamples = Math.min(totalSamples, targetFadeSamples);
  const srcView = new DataView(pcmBytes.buffer, pcmBytes.byteOffset, usableBytes);
  const dstView = new DataView(out.buffer);
  for (let i = 0; i < fadeSamples; i++) {
    const sample = srcView.getInt16(i * 2, true);
    const gain = 0.5 * (1 + Math.cos(Math.PI * (i + 1) / fadeSamples));
    const faded = Math.max(-32768, Math.min(32767, Math.round(sample * gain)));
    dstView.setInt16(i * 2, faded, true);
  }
  return out;
}

export class XopcVoiceCallAudio {
  private nativeBridge: XopcVoiceNativeBridge;
  private nativeActive: boolean = false;
  private nativeStreamId: number = 0;
  private appliedEpoch: number = 0;
  private capturer?: audio.AudioCapturer;
  private renderer?: audio.AudioRenderer;
  private callbacks?: XopcVoiceAudioCallbacks;
  private generation: number = 0;
  private capturing: boolean = false;
  private muted: boolean = false;
  private sessionMuted: boolean = false;
  private held: boolean = false;
  private speaker: boolean = false;
  private responseId: string = '';
  private playedMs: number = 0;
  private writtenMs: number = 0;
  private playbackGeneration: number = 0;
  private playbackTimer: number = -1;
  private frameBase: number = 0;
  private lastFramePosition: number = 0;
  private playbackPositionAvailable: boolean = true;
  private playback: Promise<void> = Promise.resolve();
  private lastPcmTail: Uint8Array = new Uint8Array(0);
  private context?: common.UIAbilityContext;
  private session?: avSession.AVSession;
  private backgroundRunning: boolean = false;
  backgroundFailed: boolean = false;
  private ducked: boolean = false;
  private duckVolume: number = 1;

  constructor(nativeBridge: XopcVoiceNativeBridge = xopcVoiceNative) {
    this.nativeBridge = nativeBridge;
  }

  isNativeActive(): boolean {
    return this.nativeActive;
  }

  async start(
    context: common.UIAbilityContext,
    background: boolean,
    callbacks: XopcVoiceAudioCallbacks,
    title: string = '',
    nativeMedia?: XopcVoiceNativeMediaConfig,
  ): Promise<void> {
    const generation = this.generation + 1;
    await this.stop();
    if (generation !== this.generation) throw new Error('CANCELLED');
    const permission = await abilityAccessCtrl.createAtManager().requestPermissionsFromUser(context,
      ['ohos.permission.MICROPHONE']);
    if (generation !== this.generation) throw new Error('CANCELLED');
    if (permission.authResults[0] !== 0) throw new Error('MICROPHONE_PERMISSION_REQUIRED');
    this.context = context; this.callbacks = callbacks; this.muted = false; this.sessionMuted = false; this.held = false; this.speaker = false;
    this.backgroundFailed = false;
    this.lastPcmTail = new Uint8Array(0);

    if (nativeMedia !== undefined) {
      const attached = await this.tryStartNativeMedia(context, generation, background, callbacks, title, nativeMedia);
      if (attached) return;
      if (generation !== this.generation) throw new Error('CANCELLED');
    }

    const input: audio.AudioStreamInfo = { samplingRate: 16000, channels: audio.AudioChannel.CHANNEL_1,
      sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE, encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW };
    const output: audio.AudioStreamInfo = { samplingRate: 24000, channels: audio.AudioChannel.CHANNEL_1,
      sampleFormat: audio.AudioSampleFormat.SAMPLE_FORMAT_S16LE, encodingType: audio.AudioEncodingType.ENCODING_TYPE_RAW };
    try {
      const renderer = await audio.createAudioRenderer({ streamInfo: output,
        rendererInfo: { usage: audio.StreamUsage.STREAM_USAGE_VOICE_COMMUNICATION, rendererFlags: 0 },
        privacyType: audio.AudioPrivacyType.PRIVACY_TYPE_PRIVATE });
      if (generation !== this.generation) { await renderer.release(); throw new Error('CANCELLED'); }
      this.renderer = renderer;
      const capturer = await audio.createAudioCapturer({ streamInfo: input,
        capturerInfo: { source: audio.SourceType.SOURCE_TYPE_VOICE_COMMUNICATION, capturerFlags: 0 } });
      if (generation !== this.generation) { await capturer.release(); throw new Error('CANCELLED'); }
      this.capturer = capturer;
      this.renderer.setInterruptModeSync(audio.InterruptMode.INDEPENDENT_MODE);
      this.renderer.on('audioInterrupt', (event: audio.InterruptEvent): void => {
        if (generation === this.generation && event.hintType === audio.InterruptHint.INTERRUPT_HINT_STOP) {
          hilog.warn(0x0000, 'XopcVoice', 'Voice playback interrupted'); callbacks.onFailure('AUDIO_INTERRUPTED');
        }
      });
      this.renderer.on('outputDeviceChange', (devices: audio.AudioDeviceDescriptors): void => {
        if (generation === this.generation) callbacks.onRoute(this.routeName(devices));
      });
      this.capturer.on('audioInterrupt', (event: audio.InterruptEvent): void => {
        if (generation === this.generation && (event.hintType === audio.InterruptHint.INTERRUPT_HINT_STOP
          || event.hintType === audio.InterruptHint.INTERRUPT_HINT_PAUSE)) {
          hilog.warn(0x0000, 'XopcVoice', 'Voice capture interrupted'); callbacks.onFailure('CAPTURE_INTERRUPTED');
        }
      });
      await renderer.start();
      if (generation !== this.generation) throw new Error('CANCELLED');
      await capturer.start();
      if (generation !== this.generation) throw new Error('CANCELLED');
      if (background) await this.startMediaSession(context, generation, title);
      const outputDevices = await renderer.getCurrentOutputDevices();
      if (generation !== this.generation) throw new Error('CANCELLED');
      this.capturing = true;
      callbacks.onRoute(this.routeName(outputDevices));
      this.captureLoop(generation);
    } catch (error) {
      hilog.warn(0x0000, 'XopcVoice', 'Voice audio setup failed: %{public}s', (error as Error).message);
      if (generation === this.generation) await this.stop();
      throw error as Error;
    }
  }

  private async tryStartNativeMedia(
    context: common.UIAbilityContext,
    generation: number,
    background: boolean,
    callbacks: XopcVoiceAudioCallbacks,
    title: string,
    nativeMedia: XopcVoiceNativeMediaConfig,
  ): Promise<boolean> {
    if (!this.nativeBridge.isVoiceAvailable()) {
      callbacks.onNativeFallback?.('XOPC_LINK_NATIVE_UNAVAILABLE');
      return false;
    }
    const sampleRateIn = nativeMedia.sampleRateIn ?? 16000;
    const sampleRateOut = nativeMedia.sampleRateOut ?? XOPC_PLAYBACK_SAMPLE_RATE;
    const openPayload: XopcVoiceNativeOpenPayload = {
      peerEndpointId: nativeMedia.peerEndpointId,
      relayUrl: nativeMedia.relayUrl,
      directAddrs: nativeMedia.directAddrs,
      sessionId: nativeMedia.sessionId,
      mediaToken: nativeMedia.mediaToken,
      connectionEpoch: nativeMedia.connectionEpoch,
      sampleRateIn,
      sampleRateOut,
      codec: nativeMedia.codec ?? 'opus',
      opus: nativeMedia.opus,
    };
    try {
      const openRaw = await this.nativeBridge.voiceOpen(JSON.stringify(openPayload), nativeMedia.runtimeKey);
      if (generation !== this.generation) {
        await this.nativeBridge.voiceClose();
        throw new Error('CANCELLED');
      }
      const openResult = JSON.parse(openRaw) as XopcVoiceNativeJsonResult;
      if (!openResult.ok) {
        throw new Error(openResult.error ?? 'VOICE_NATIVE_OPEN_FAILED');
      }
      this.muted = true;
      this.nativeBridge.voiceSetMuted(true);
      const startRaw = await this.nativeBridge.voiceStartAudio(sampleRateIn, sampleRateOut);
      if (generation !== this.generation) {
        await this.nativeBridge.voiceClose();
        throw new Error('CANCELLED');
      }
      const startResult = JSON.parse(startRaw) as XopcVoiceNativeJsonResult;
      if (!startResult.ok) {
        throw new Error(startResult.error ?? 'OHAUDIO_START_FAILED');
      }
      this.nativeActive = true;
      this.nativeStreamId = 0;
      this.appliedEpoch = nativeMedia.connectionEpoch;
      this.capturing = true;
      if (background) await this.startMediaSession(context, generation, title);
      if (generation !== this.generation) throw new Error('CANCELLED');
      callbacks.onRoute(this.speaker ? 'speaker' : 'system');
      return true;
    } catch (error) {
      const rawReason = (error as Error).message || 'OHAUDIO_FALLBACK';
      if (rawReason === 'CANCELLED') {
        throw error as Error;
      }
      const reason = (rawReason.trim() || 'OHAUDIO_FALLBACK').slice(0, 160);
      this.nativeActive = false;
      this.appliedEpoch = 0;
      this.muted = false;
      this.capturing = false;
      try { await this.nativeBridge.voiceClose(); } catch (_closeErr) {}
      hilog.warn(0x0000, 'XopcVoice', 'Native OHAudio bridge failed, falling back to ArkTS audio: %{public}s', reason);
      callbacks.onNativeFallback?.(reason);
      return false;
    }
  }

  private async startMediaSession(context: common.UIAbilityContext, generation: number, title: string): Promise<void> {
    try {
      const session = await avSession.createAVSession(context, 'xopc-live-voice', 'audio');
      if (generation !== this.generation) { await session.destroy(); return; }
      this.session = session;
      this.registerMediaSessionCallbacks(session, generation);
      const label = title.trim() || 'Live voice';
      await session.setAVMetadata({ assetId: 'xopc-live-voice', title: label, artist: 'xopc' });
      await session.setAVPlaybackState({ state: avSession.PlaybackState.PLAYBACK_STATE_PLAY, speed: 1,
        position: { elapsedTime: 0, updateTime: Date.now() } });
      if (generation !== this.generation) return;
      await session.activate();
      if (generation !== this.generation) return;
      this.syncMediaSessionState(this.sessionMuted, this.held);
      const agent = await wantAgent.getWantAgent({
        wants: [{ bundleName: context.abilityInfo?.bundleName || context.applicationInfo?.name || 'ai.xopc.xopc', abilityName: 'EntryAbility' }],
        actionType: wantAgent.OperationType.START_ABILITY, requestCode: 2,
        actionFlags: [wantAgent.WantAgentFlags.UPDATE_PRESENT_FLAG]
      });
      if (generation !== this.generation) return;
      await backgroundTaskManager.startBackgroundRunning(context, ['audioPlayback', 'audioRecording'], agent);
      if (generation === this.generation) {
        this.backgroundRunning = true;
        this.backgroundFailed = false;
      } else if (!this.backgroundRunning) {
        await backgroundTaskManager.stopBackgroundRunning(context);
      }
    } catch (error) {
      if (generation === this.generation) {
        this.backgroundRunning = false;
        this.backgroundFailed = true;
        const session = this.session;
        if (session) {
          this.session = undefined;
          this.unregisterMediaSessionCallbacks(session);
          try { await session.deactivate(); } catch (_err) {}
          try { await session.destroy(); } catch (_err) {}
        }
      }
      hilog.warn(0x0000, 'XopcVoice', 'Voice background session unavailable: %{public}s',
        (error as Error).message || String(error));
    }
  }

  private registerMediaSessionCallbacks(session: avSession.AVSession, generation: number): void {
    const dispatchStop = (): void => {
      if (generation !== this.generation) return;
      if (this.callbacks?.onMediaStop) this.callbacks.onMediaStop();
      else this.callbacks?.onFailure('ended');
    };
    const dispatchPlay = (): void => {
      if (generation !== this.generation) return;
      this.callbacks?.onMediaPlay?.();
    };
    const dispatchPause = (): void => {
      if (generation !== this.generation) return;
      this.callbacks?.onMediaPause?.();
    };
    const dispatchToggleMute = (): void => {
      if (generation !== this.generation) return;
      this.callbacks?.onToggleMute?.();
    };
    const dispatchHeadset = (action: XopcVoiceHeadsetAction): void => {
      if (generation !== this.generation) return;
      if (this.callbacks?.onHeadsetButton) {
        this.callbacks.onHeadsetButton(action);
      } else if (action === 'hangup') {
        dispatchStop();
      } else if (action === 'toggle_mute') {
        dispatchToggleMute();
      } else if (this.held) {
        dispatchPlay();
      } else {
        dispatchPause();
      }
    };

    session.on('stop', dispatchStop);
    try { session.on('play', dispatchPlay); } catch (_err) {}
    try { session.on('pause', dispatchPause); } catch (_err) {}
    try { session.on('toggleCallMute', dispatchToggleMute); } catch (_err) {}
    try { session.on('hangUp', dispatchStop); } catch (_err) {}
    try { session.on('answer', dispatchPlay); } catch (_err) {}
    try {
      session.on('handleKeyEvent', (event): void => {
        if (generation !== this.generation || !event) return;
        const action = Number(event.action);
        if (!Number.isNaN(action) && action !== KEY_ACTION_DOWN) return;
        const keyCode = Number(event.key?.code);
        if (keyCode === KEYCODE_MUTE || keyCode === KEYCODE_VOLUME_MUTE) {
          dispatchHeadset('toggle_mute');
        } else if (keyCode === KEYCODE_MEDIA_PLAY_PAUSE || keyCode === KEYCODE_PLAYPAUSE) {
          dispatchHeadset('toggle_mute');
        } else if (keyCode === KEYCODE_MEDIA_PLAY) {
          dispatchPlay();
        } else if (keyCode === KEYCODE_MEDIA_PAUSE) {
          dispatchPause();
        } else if (keyCode === KEYCODE_MEDIA_STOP) {
          dispatchHeadset('hangup');
        }
      });
    } catch (_err) {}
  }

  private unregisterMediaSessionCallbacks(session: avSession.AVSession): void {
    if (typeof session.off !== 'function') return;
    try { session.off('stop'); } catch (_err) {}
    try { session.off('play'); } catch (_err) {}
    try { session.off('pause'); } catch (_err) {}
    try { session.off('toggleCallMute'); } catch (_err) {}
    try { session.off('hangUp'); } catch (_err) {}
    try { session.off('answer'); } catch (_err) {}
    try { session.off('handleKeyEvent'); } catch (_err) {}
  }

  syncMediaSessionState(muted: boolean, held: boolean): void {
    this.sessionMuted = muted;
    this.held = held;
    const session = this.session;
    if (!session) return;
    const pauseState = avSession.PlaybackState.PLAYBACK_STATE_PAUSE ?? (3 as avSession.PlaybackState);
    const playbackState = held ? pauseState : avSession.PlaybackState.PLAYBACK_STATE_PLAY;
    try {
      const playbackPromise = session.setAVPlaybackState({
        state: playbackState,
        speed: held ? 0 : 1,
        position: { elapsedTime: 0, updateTime: Date.now() },
      });
      if (playbackPromise && typeof playbackPromise.catch === 'function') {
        playbackPromise.catch((): void => {});
      }
    } catch (_err) {}
    if (typeof session.setAVCallState === 'function' && avSession.CallState !== undefined) {
      const callState = held ? avSession.CallState.CALL_STATE_HOLDING : avSession.CallState.CALL_STATE_ACTIVE;
      try {
        const callPromise = session.setAVCallState({ state: callState, muted });
        if (callPromise && typeof callPromise.catch === 'function') {
          callPromise.catch((): void => {});
        }
      } catch (_err) {}
    }
  }

  private async captureLoop(generation: number): Promise<void> {
    const capturer = this.capturer;
    if (!capturer) return;
    // A 20 ms read prevents a larger hardware buffer from delaying uplink frames.
    const size = 640;
    try {
      while (generation === this.generation && this.capturing) {
        const data = await capturer.read(size, true);
        if (generation !== this.generation || !this.capturing) return;
        const bytes = new Uint8Array(data);
        // Estimate the first sample from read completion; this is not a hardware capture timestamp.
        const capturedAtMs = Math.max(0, systemDateTime.getUptime(systemDateTime.TimeType.STARTUP, false) - bytes.byteLength / 32);
        if (!this.muted && bytes.byteLength) this.callbacks?.onInput(bytes, capturedAtMs);
      }
    } catch (error) {
      if (generation === this.generation && this.capturing) {
        hilog.warn(0x0000, 'XopcVoice', 'Voice capture failed: %{public}s', (error as Error).message);
        this.callbacks?.onFailure('CAPTURE_FAILED');
      }
    }
  }

  setMuted(value: boolean): void {
    this.muted = value;
    if (this.nativeActive) {
      this.nativeBridge.voiceSetMuted(value);
    }
  }

  async ensurePlaybackReady(): Promise<void> {
    if (this.nativeActive && this.capturing) return;
    const renderer = this.renderer;
    if (!renderer || !this.capturer || !this.capturing) throw new Error('AUDIO_UNAVAILABLE');
    if (renderer.state !== audio.AudioState.STATE_RUNNING) await renderer.start();
    if (renderer !== this.renderer || !this.capturing || renderer.state !== audio.AudioState.STATE_RUNNING) {
      throw new Error('AUDIO_UNAVAILABLE');
    }
  }

  duck(value: boolean): void {
    if (this.nativeActive) {
      this.ducked = value;
      return;
    }
    const renderer = this.renderer;
    if (!renderer || this.ducked === value) return;
    try {
      if (value) this.duckVolume = renderer.getVolume();
      renderer.setVolumeWithRamp(value ? this.duckVolume * 0.25 : this.duckVolume, value ? 60 : 120);
      this.ducked = value;
    } catch (error) {
      hilog.warn(0x0000, 'XopcVoice', 'Voice ducking unavailable: %{public}s', (error as Error).message);
    }
  }

  async setSpeaker(value: boolean): Promise<void> {
    const generation = this.generation;
    await audio.getAudioManager().getRoutingManager().setCommunicationDevice(audio.CommunicationDeviceType.SPEAKER, value);
    if (generation === this.generation) {
      this.speaker = value;
      if (this.nativeActive) {
        this.callbacks?.onRoute(value ? 'speaker' : 'earpiece');
      }
    }
    // The renderer's outputDeviceChange listener reports the resulting route on ArkTS playback.
  }

  private recordPcmTail(bytes: Uint8Array): void {
    if (bytes.byteLength === 0) return;
    if (bytes.byteLength >= XOPC_BARGE_IN_FADE_BYTES) {
      this.lastPcmTail = bytes.slice(bytes.byteLength - XOPC_BARGE_IN_FADE_BYTES);
      return;
    }
    const mergedLen = Math.min(XOPC_BARGE_IN_FADE_BYTES, this.lastPcmTail.byteLength + bytes.byteLength);
    const keepFromPrev = mergedLen - bytes.byteLength;
    const merged = new Uint8Array(mergedLen);
    if (keepFromPrev > 0) {
      merged.set(this.lastPcmTail.slice(this.lastPcmTail.byteLength - keepFromPrev), 0);
    }
    merged.set(bytes, keepFromPrev);
    this.lastPcmTail = merged;
  }

  enqueue(responseId: string, bytes: Uint8Array): void {
    if (this.nativeActive) return;
    const generation = this.generation;
    const playbackGeneration = this.playbackGeneration;
    const copy = bytes.slice();
    this.recordPcmTail(copy);
    this.playback = this.playback.then(async (): Promise<void> => {
      const renderer = this.renderer;
      if (generation !== this.generation || playbackGeneration !== this.playbackGeneration || !renderer) return;
      if (this.responseId !== responseId) {
        this.responseId = responseId; this.playedMs = 0; this.writtenMs = 0;
        this.playbackPositionAvailable = true;
        try {
          this.frameBase = renderer.getAudioTimestampInfoSync().framePos;
          this.lastFramePosition = this.frameBase;
        } catch (_error) { this.playbackPositionAvailable = false; }
      }
      let offset = 0;
      while (offset < copy.byteLength) {
        if (generation !== this.generation || playbackGeneration !== this.playbackGeneration) return;
        const remaining = offset === 0 ? copy : copy.slice(offset);
        const written = await renderer.write(remaining.buffer);
        if (written <= 0) throw new Error('Incomplete voice playback write');
        offset += written;
        if (generation !== this.generation || playbackGeneration !== this.playbackGeneration) return;
        this.writtenMs += written / 48;
        this.callbacks?.onBuffered(responseId, Math.floor(this.writtenMs));
        try { this.updatePlayed(renderer, responseId); }
        catch (_error) { this.playbackPositionAvailable = false; this.clearPlaybackTimer(); }
      }
      this.startPlaybackTimer(generation, playbackGeneration);
    }).catch((error: Error): void => {
      if (generation === this.generation && playbackGeneration === this.playbackGeneration) {
        hilog.warn(0x0000, 'XopcVoice', 'Voice playback failed: %{public}s', error.message);
        this.callbacks?.onFailure('PLAYBACK_FAILED');
      }
    });
  }

  finish(responseId: string): void {
    if (this.nativeActive) return;
    const generation = this.generation;
    const playbackGeneration = this.playbackGeneration;
    void this.playback.then(async (): Promise<void> => {
      const renderer = this.renderer;
      if (generation !== this.generation || playbackGeneration !== this.playbackGeneration || !renderer || this.responseId !== responseId) return;
      this.clearPlaybackTimer();
      let timer: number = -1;
      try {
        await Promise.race<void>([renderer.drain(), new Promise<void>((_resolve, reject): void => {
          timer = setTimeout((): void => reject(new Error('Voice playback drain timed out')), 15_000);
        })]);
      } finally { if (timer !== -1) clearTimeout(timer); }
      if (generation !== this.generation || playbackGeneration !== this.playbackGeneration || this.responseId !== responseId) return;
      this.clearPlaybackTimer();
      this.playedMs = Math.floor(this.writtenMs);
      this.callbacks?.onPlayed(responseId, this.playedMs, 'drain');
    }).catch((error: Error): void => {
      if (generation === this.generation && playbackGeneration === this.playbackGeneration) {
        hilog.warn(0x0000, 'XopcVoice', 'Voice playback drain failed: %{public}s', error.message);
        this.callbacks?.onFailure('PLAYBACK_FAILED');
      }
    });
  }

  /**
   * Immediately fades out playback over `fadeMs` (default 15 ms cosine ramp) on local barge-in.
   * Returns played duration in milliseconds for server-side truncation.
   */
  async bargeInFade(streamId: number = 0, fadeMs: number = XOPC_BARGE_IN_FADE_MS): Promise<number> {
    if (this.nativeActive) {
      return this.nativeBridge.voiceBargeInFade(streamId || this.nativeStreamId, fadeMs);
    }
    const playedBeforeFade = this.playedMs;
    const tail = this.lastPcmTail;
    this.lastPcmTail = new Uint8Array(0);
    this.duck(false);
    ++this.playbackGeneration;
    this.clearPlaybackTimer();
    this.responseId = '';
    this.playedMs = 0;
    this.writtenMs = 0;
    const generation = this.generation;
    this.playback = this.playback.then(async (): Promise<void> => {
      const renderer = this.renderer;
      if (generation !== this.generation || !renderer) return;
      try { await renderer.flush(); } catch (_error) {}
      if (tail.byteLength >= 2 && fadeMs > 0) {
        const faded = applyCosineFadeOutPcm16(tail, XOPC_PLAYBACK_SAMPLE_RATE, fadeMs);
        if (faded.byteLength > 0) {
          try { await renderer.write(faded.buffer); } catch (_error) {}
        }
      }
    });
    await this.playback;
    return playedBeforeFade;
  }

  updateEpoch(newEpoch: number): number {
    if (!this.nativeActive) return 0;
    if (newEpoch <= this.appliedEpoch) return 0;
    const rc = this.nativeBridge.voiceUpdateEpoch(newEpoch);
    if (rc === 0) {
      this.appliedEpoch = newEpoch;
    }
    return rc;
  }

  getNativeStats(): string {
    if (!this.nativeActive) return '';
    return this.nativeBridge.voiceGetStats();
  }

  private startPlaybackTimer(generation: number, playbackGeneration: number): void {
    if (this.playbackTimer !== -1 || !this.playbackPositionAvailable) return;
    this.playbackTimer = setInterval((): void => {
      const renderer = this.renderer;
      if (generation !== this.generation || playbackGeneration !== this.playbackGeneration || !renderer || !this.responseId) {
        this.clearPlaybackTimer(); return;
      }
      try { this.updatePlayed(renderer, this.responseId); }
      catch (_error) { this.playbackPositionAvailable = false; this.clearPlaybackTimer(); }
    }, 40);
  }

  private updatePlayed(renderer: audio.AudioRenderer, responseId: string): void {
    if (!this.playbackPositionAvailable) return;
    const framePosition = renderer.getAudioTimestampInfoSync().framePos;
    if (framePosition < this.lastFramePosition) this.frameBase -= this.lastFramePosition;
    this.lastFramePosition = framePosition;
    const milliseconds = Math.min(Math.floor(this.writtenMs), Math.floor((framePosition - this.frameBase) / 24));
    if (milliseconds <= this.playedMs) return;
    this.playedMs = milliseconds;
    this.callbacks?.onPlayed(responseId, milliseconds, 'timestamp');
    if (this.playedMs >= this.writtenMs) this.clearPlaybackTimer();
  }

  private clearPlaybackTimer(): void {
    if (this.playbackTimer !== -1) clearInterval(this.playbackTimer);
    this.playbackTimer = -1;
  }

  async flush(): Promise<void> {
    if (this.nativeActive) {
      this.nativeBridge.voiceBargeInFade(this.nativeStreamId, XOPC_BARGE_IN_FADE_MS);
      return;
    }
    this.duck(false);
    ++this.playbackGeneration; this.clearPlaybackTimer();
    this.responseId = ''; this.playedMs = 0; this.writtenMs = 0;
    this.lastPcmTail = new Uint8Array(0);
    this.playback = this.playback.then(async (): Promise<void> => {
      try { await this.renderer?.flush(); } catch (_error) {}
    });
    await this.playback;
  }

  private routeName(devices: audio.AudioDeviceDescriptors): string {
    const type = devices.length ? devices[0].deviceType : audio.DeviceType.INVALID;
    if (type === audio.DeviceType.SPEAKER) return 'speaker';
    if (type === audio.DeviceType.EARPIECE) return 'earpiece';
    if (type === audio.DeviceType.BLUETOOTH_A2DP || type === audio.DeviceType.BLUETOOTH_SCO
      || type === audio.DeviceType.HEARING_AID || type === audio.DeviceType.NEARLINK) return 'bluetooth';
    if (type === audio.DeviceType.WIRED_HEADSET || type === audio.DeviceType.WIRED_HEADPHONES
      || type === audio.DeviceType.USB_HEADSET) return 'headset';
    return this.speaker ? 'speaker' : 'system';
  }

  async stop(): Promise<void> {
    ++this.generation; ++this.playbackGeneration; this.clearPlaybackTimer();
    this.capturing = false;
    this.ducked = false; this.duckVolume = 1;
    this.sessionMuted = false;
    this.held = false;
    this.responseId = ''; this.playedMs = 0; this.writtenMs = 0;
    this.lastPcmTail = new Uint8Array(0);
    const wasNative = this.nativeActive;
    this.nativeActive = false;
    this.nativeStreamId = 0;
    this.appliedEpoch = 0;
    const capturer = this.capturer; const renderer = this.renderer;
    const context = this.context; const session = this.session; const backgroundRunning = this.backgroundRunning;
    this.capturer = undefined; this.renderer = undefined; this.callbacks = undefined;
    this.context = undefined; this.session = undefined; this.backgroundRunning = false; this.backgroundFailed = false;
    if (wasNative) {
      try { await this.nativeBridge.voiceStopAudio(); } catch (_error) {}
      try { await this.nativeBridge.voiceClose(); } catch (_error) {}
    }
    if (capturer) { try { capturer.off('audioInterrupt'); } catch (_error) {}
      try { await capturer.stop(); } catch (_error) {} try { await capturer.release(); } catch (_error) {} }
    if (renderer) { try { renderer.off('audioInterrupt'); renderer.off('outputDeviceChange'); } catch (_error) {}
      try { await renderer.stop(); } catch (_error) {} try { await renderer.release(); } catch (_error) {} }
    if (session) {
      this.unregisterMediaSessionCallbacks(session);
      try { await session.setAVPlaybackState({ state: avSession.PlaybackState.PLAYBACK_STATE_STOP }); } catch (_error) {}
      try { await session.deactivate(); } catch (_error) {} try { await session.destroy(); } catch (_error) {}
    }
    if (context && backgroundRunning) { try { await backgroundTaskManager.stopBackgroundRunning(context); } catch (_error) {} }
  }
}

export const voiceCallAudio: XopcVoiceCallAudio = new XopcVoiceCallAudio();
