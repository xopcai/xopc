import { describe, expect, it, vi } from 'vitest';

const kitMocks = vi.hoisted(() => ({
  warn: vi.fn(),
  requestPermissionsFromUser: vi.fn(async () => ({ authResults: [0] })),
  createAudioRenderer: vi.fn(),
  createAudioCapturer: vi.fn(),
  createAVSession: vi.fn(),
  getWantAgent: vi.fn(),
  startBackgroundRunning: vi.fn(),
  stopBackgroundRunning: vi.fn(),
}));

vi.mock('@kit.AbilityKit', () => ({
  abilityAccessCtrl: {
    createAtManager: () => ({ requestPermissionsFromUser: kitMocks.requestPermissionsFromUser }),
  },
  common: {},
  wantAgent: {
    OperationType: { START_ABILITY: 1 },
    WantAgentFlags: { UPDATE_PRESENT_FLAG: 1 },
    getWantAgent: kitMocks.getWantAgent,
  },
}));
vi.mock('@kit.BasicServicesKit', () => ({ systemDateTime: { TimeType: { STARTUP: 1 }, getUptime: () => 1000 } }));
vi.mock('@kit.AudioKit', () => ({
  audio: {
    AudioChannel: { CHANNEL_1: 1 },
    AudioSampleFormat: { SAMPLE_FORMAT_S16LE: 1 },
    AudioEncodingType: { ENCODING_TYPE_RAW: 0 },
    StreamUsage: { STREAM_USAGE_VOICE_COMMUNICATION: 2 },
    SourceType: { SOURCE_TYPE_VOICE_COMMUNICATION: 7 },
    AudioPrivacyType: { PRIVACY_TYPE_PRIVATE: 1 },
    InterruptMode: { INDEPENDENT_MODE: 1 },
    InterruptHint: { INTERRUPT_HINT_PAUSE: 2, INTERRUPT_HINT_STOP: 3 },
    AudioState: { STATE_RUNNING: 2 },
    createAudioRenderer: kitMocks.createAudioRenderer,
    createAudioCapturer: kitMocks.createAudioCapturer,
    DeviceType: {
      INVALID: 0,
      EARPIECE: 1,
      SPEAKER: 2,
      WIRED_HEADSET: 3,
      WIRED_HEADPHONES: 4,
      BLUETOOTH_SCO: 7,
      BLUETOOTH_A2DP: 8,
      USB_HEADSET: 22,
      HEARING_AID: 30,
      NEARLINK: 31,
    },
  },
}));
vi.mock('@kit.AVSessionKit', () => ({
  avSession: {
    PlaybackState: { PLAYBACK_STATE_PLAY: 2, PLAYBACK_STATE_PAUSE: 3, PLAYBACK_STATE_STOP: 6 },
    CallState: { CALL_STATE_IDLE: 0, CALL_STATE_ACTIVE: 2, CALL_STATE_HOLDING: 5 },
    createAVSession: kitMocks.createAVSession,
  },
}));
vi.mock('@kit.BackgroundTasksKit', () => ({
  backgroundTaskManager: {
    startBackgroundRunning: kitMocks.startBackgroundRunning,
    stopBackgroundRunning: kitMocks.stopBackgroundRunning,
  },
}));
vi.mock('@kit.PerformanceAnalysisKit', () => ({ hilog: { warn: kitMocks.warn } }));

import { applyCosineFadeOutPcm16, XopcVoiceCallAudio } from '../entry/src/main/ets/service/voiceCallAudio.ets';
import { xopcVoiceNative } from '../entry/src/main/ets/service/xopcLinkNative.ets';
import type { XopcVoiceNativeBridge } from '../entry/src/main/ets/service/xopcLinkTransport.ets';

describe('Harmony voice playback acknowledgement', () => {
  it('resumes output after route setup before declaring playback ready', async () => {
    const call = new XopcVoiceCallAudio();
    const renderer = { state: 3, start: vi.fn(async () => { renderer.state = 2; }) };
    Object.assign(call, { renderer, capturer: {}, capturing: true });
    await call.ensurePlaybackReady();
    expect(renderer.start).toHaveBeenCalledOnce();
    await call.ensurePlaybackReady();
    expect(renderer.start).toHaveBeenCalledOnce();
  });

  it('does not declare missing or stopped audio ready', async () => {
    const call = new XopcVoiceCallAudio();
    await expect(call.ensurePlaybackReady()).rejects.toThrow('AUDIO_UNAVAILABLE');
    const renderer = { state: 3, start: vi.fn(async () => {}) };
    Object.assign(call, { renderer, capturer: {}, capturing: true });
    await expect(call.ensurePlaybackReady()).rejects.toThrow('AUDIO_UNAVAILABLE');
  });
  it('reads exactly one 20 ms uplink frame even when the hardware buffer is larger', async () => {
    const call = new XopcVoiceCallAudio();
    const read = vi.fn(async () => new ArrayBuffer(640));
    const state = call as unknown as { capturer: object; generation: number; capturing: boolean;
      callbacks: object; captureLoop: (generation: number) => Promise<void> };
    const onInput = vi.fn(() => { state.capturing = false; });
    state.generation = 1; state.capturing = true;
    state.capturer = { getBufferSizeSync: () => 4096, read };
    state.callbacks = { onInput, onFailure: vi.fn() };
    await state.captureLoop(1);
    expect(read).toHaveBeenCalledWith(640, true);
    expect(onInput).toHaveBeenCalledWith(expect.any(Uint8Array), 980);
  });

  it('ignores a rejected write from playback that the user has flushed', async () => {
    let rejectWrite!: (error: Error) => void;
    const renderer = {
      getAudioTimestampInfoSync: () => ({ framePos: 0, timestamp: 0 }),
      write: vi.fn(() => new Promise<number>((_resolve, reject) => { rejectWrite = reject; })),
      flush: vi.fn(async () => {}), stop: vi.fn(async () => {}), release: vi.fn(async () => {}), off: vi.fn(),
    };
    const onFailure = vi.fn();
    const call = new XopcVoiceCallAudio();
    const state = call as unknown as { renderer: typeof renderer; generation: number; callbacks: object };
    state.renderer = renderer; state.generation = 1;
    state.callbacks = { onInput: vi.fn(), onBuffered: vi.fn(), onPlayed: vi.fn(), onRoute: vi.fn(), onFailure };
    call.enqueue('response-1', new Uint8Array(960));
    await vi.waitFor(() => expect(renderer.write).toHaveBeenCalledOnce());
    const flushed = call.flush();
    rejectWrite(new Error('Write interrupted by flush'));
    await flushed;
    expect(onFailure).not.toHaveBeenCalled();
    await call.stop();
  });

  it('acknowledges renderer writes and waits for drain when the playback timestamp stalls', async () => {
    let finishDrain!: () => void;
    const drain = vi.fn(() => new Promise<void>((resolve) => { finishDrain = resolve; }));
    const renderer = {
      getAudioTimestampInfoSync: () => ({ framePos: 0, timestamp: 0 }),
      write: vi.fn(async (bytes: ArrayBuffer) => bytes.byteLength),
      drain, stop: vi.fn(async () => {}), release: vi.fn(async () => {}), off: vi.fn(),
    };
    const onBuffered = vi.fn();
    const onPlayed = vi.fn();
    const onFailure = vi.fn();
    const call = new XopcVoiceCallAudio();
    const state = call as unknown as { renderer: typeof renderer; generation: number; callbacks: object };
    state.renderer = renderer;
    state.generation = 1;
    state.callbacks = { onInput: vi.fn(), onBuffered, onPlayed, onRoute: vi.fn(), onFailure };

    call.enqueue('response-1', new Uint8Array(960));
    await vi.waitFor(() => expect(onBuffered).toHaveBeenCalledWith('response-1', 20));
    expect(onPlayed).not.toHaveBeenCalled();

    call.finish('response-1');
    await vi.waitFor(() => expect(drain).toHaveBeenCalledOnce());
    expect(onPlayed).not.toHaveBeenCalled();
    finishDrain();
    await vi.waitFor(() => expect(onPlayed).toHaveBeenCalledWith('response-1', 20, 'drain'));
    expect(onFailure).not.toHaveBeenCalled();
    await call.stop();
  });

  it('flushes promptly when playback drain is still waiting', async () => {
    let finishDrain!: () => void;
    const drain = vi.fn(() => new Promise<void>((resolve) => { finishDrain = resolve; }));
    const flush = vi.fn(async () => {});
    const renderer = {
      getAudioTimestampInfoSync: () => ({ framePos: 0, timestamp: 0 }),
      write: vi.fn(async (bytes: ArrayBuffer) => bytes.byteLength),
      drain, flush, stop: vi.fn(async () => {}), release: vi.fn(async () => {}), off: vi.fn(),
    };
    const onPlayed = vi.fn();
    const call = new XopcVoiceCallAudio();
    const state = call as unknown as { renderer: typeof renderer; generation: number; callbacks: object };
    state.renderer = renderer;
    state.generation = 1;
    state.callbacks = { onInput: vi.fn(), onBuffered: vi.fn(), onPlayed, onRoute: vi.fn(), onFailure: vi.fn() };

    call.enqueue('response-1', new Uint8Array(960));
    call.finish('response-1');
    await vi.waitFor(() => expect(drain).toHaveBeenCalledOnce());
    await call.flush();
    expect(flush).toHaveBeenCalledOnce();
    finishDrain();
    await Promise.resolve();
    expect(onPlayed).not.toHaveBeenCalled();
    await call.stop();
  });
  it('ramps down once and restores the original renderer volume', () => {
    const renderer = { getVolume: vi.fn(() => 0.8), setVolumeWithRamp: vi.fn() };
    const call = new XopcVoiceCallAudio(); (call as any).renderer = renderer;
    call.duck(true); call.duck(true); call.duck(false); call.duck(false);
    expect(renderer.getVolume).toHaveBeenCalledOnce();
    expect(renderer.setVolumeWithRamp.mock.calls).toEqual([[0.2, 60], [0.8, 120]]);
  });

  it('uses assistant name in AVSession metadata and cleans up on background task failure', async () => {
    vi.clearAllMocks();
    const session = {
      on: vi.fn(),
      setAVMetadata: vi.fn(async () => {}),
      setAVPlaybackState: vi.fn(async () => {}),
      activate: vi.fn(async () => {}),
      deactivate: vi.fn(async () => {}),
      destroy: vi.fn(async () => {}),
    };
    kitMocks.createAVSession.mockResolvedValue(session);
    kitMocks.getWantAgent.mockResolvedValue({});
    kitMocks.startBackgroundRunning.mockResolvedValueOnce(undefined);

    const call = new XopcVoiceCallAudio();
    (call as any).generation = 1;
    await (call as any).startMediaSession({ abilityInfo: { bundleName: 'ai.xopc.xopc' } }, 1, 'Ada');
    expect(session.setAVMetadata).toHaveBeenCalledWith({ assetId: 'xopc-live-voice', title: 'Ada', artist: 'xopc' });
    expect(call.backgroundFailed).toBe(false);

    kitMocks.startBackgroundRunning.mockRejectedValueOnce(new Error('BACKGROUND_DENIED'));
    await (call as any).startMediaSession({ abilityInfo: { bundleName: 'ai.xopc.xopc' } }, 1, 'Ada');
    expect(call.backgroundFailed).toBe(true);
    expect(session.deactivate).toHaveBeenCalled();
    expect(session.destroy).toHaveBeenCalled();
    expect(kitMocks.warn).toHaveBeenCalledWith(
      0x0000,
      'XopcVoice',
      'Voice background session unavailable: %{public}s',
      'BACKGROUND_DENIED',
    );
  });

  it('prevents stale startMediaSession calls from clobbering or stopping a newer generation background task', async () => {
    vi.clearAllMocks();
    const makeSession = () => ({
      on: vi.fn(),
      setAVMetadata: vi.fn(async () => {}),
      setAVPlaybackState: vi.fn(async () => {}),
      activate: vi.fn(async () => {}),
      deactivate: vi.fn(async () => {}),
      destroy: vi.fn(async () => {}),
    });
    const session1 = makeSession();
    const session2 = makeSession();
    let resolveBg1!: () => void;
    let rejectBg3!: (err: Error) => void;
    kitMocks.createAVSession
      .mockResolvedValueOnce(session1)
      .mockResolvedValueOnce(session2)
      .mockResolvedValueOnce(makeSession());
    kitMocks.getWantAgent.mockResolvedValue({});
    kitMocks.startBackgroundRunning
      .mockImplementationOnce(() => new Promise<void>((res) => { resolveBg1 = res; }))
      .mockResolvedValueOnce(undefined)
      .mockImplementationOnce(() => new Promise<void>((_res, rej) => { rejectBg3 = rej; }));
    kitMocks.stopBackgroundRunning.mockResolvedValue(undefined);

    const call = new XopcVoiceCallAudio();
    const ctx = { abilityInfo: { bundleName: 'ai.xopc.xopc' } };

    // Start generation 1 and let it block on startBackgroundRunning
    (call as any).generation = 1;
    const gen1 = (call as any).startMediaSession(ctx, 1, 'Ada');
    await vi.waitFor(() => expect(kitMocks.startBackgroundRunning).toHaveBeenCalledTimes(1));

    // Advance to generation 2 and complete startMediaSession successfully
    (call as any).generation = 2;
    await (call as any).startMediaSession(ctx, 2, 'Ada');
    expect((call as any).backgroundRunning).toBe(true);
    expect(call.backgroundFailed).toBe(false);

    // Generation 1 now resolves late: must NOT clear backgroundRunning or stop gen 2's background task
    resolveBg1();
    await gen1;
    expect((call as any).backgroundRunning).toBe(true);
    expect(call.backgroundFailed).toBe(false);
    expect(kitMocks.stopBackgroundRunning).not.toHaveBeenCalled();

    // Start generation 3, advance to generation 4 with active background task, then fail generation 3
    (call as any).generation = 3;
    const gen3 = (call as any).startMediaSession(ctx, 3, 'Ada');
    await vi.waitFor(() => expect(kitMocks.startBackgroundRunning).toHaveBeenCalledTimes(3));
    (call as any).generation = 4;
    (call as any).session = session2;
    (call as any).backgroundRunning = true;
    call.backgroundFailed = false;
    rejectBg3(new Error('STALE_BG_ERROR'));
    await gen3;
    expect((call as any).backgroundRunning).toBe(true);
    expect(call.backgroundFailed).toBe(false);
    expect(session2.deactivate).not.toHaveBeenCalled();
    expect(session2.destroy).not.toHaveBeenCalled();
  });

  it('stops leaked background task when stale startMediaSession resolves with no newer active background task', async () => {
    vi.clearAllMocks();
    const session = {
      on: vi.fn(),
      setAVMetadata: vi.fn(async () => {}),
      setAVPlaybackState: vi.fn(async () => {}),
      activate: vi.fn(async () => {}),
      deactivate: vi.fn(async () => {}),
      destroy: vi.fn(async () => {}),
    };
    let resolveBg!: () => void;
    kitMocks.createAVSession.mockResolvedValueOnce(session);
    kitMocks.getWantAgent.mockResolvedValue({});
    kitMocks.startBackgroundRunning.mockImplementationOnce(() => new Promise<void>((res) => { resolveBg = res; }));
    kitMocks.stopBackgroundRunning.mockResolvedValue(undefined);

    const call = new XopcVoiceCallAudio();
    const ctx = { abilityInfo: { bundleName: 'ai.xopc.xopc' } };
    (call as any).generation = 1;
    const pending = (call as any).startMediaSession(ctx, 1, 'Ada');
    await vi.waitFor(() => expect(kitMocks.startBackgroundRunning).toHaveBeenCalledTimes(1));

    await call.stop();
    resolveBg();
    await pending;
    expect((call as any).backgroundRunning).toBe(false);
    expect(kitMocks.stopBackgroundRunning).toHaveBeenCalledWith(ctx);
  });

  it('maps hearing aid, nearlink, and wired headphone audio routes accurately', () => {
    const call = new XopcVoiceCallAudio();
    const routeName = (deviceType: number) => (call as any).routeName([{ deviceType }]);
    expect(routeName(2)).toBe('speaker');
    expect(routeName(1)).toBe('earpiece');
    expect(routeName(7)).toBe('bluetooth');
    expect(routeName(8)).toBe('bluetooth');
    expect(routeName(30)).toBe('bluetooth');
    expect(routeName(31)).toBe('bluetooth');
    expect(routeName(3)).toBe('headset');
    expect(routeName(4)).toBe('headset');
    expect(routeName(22)).toBe('headset');
  });

  it('degrades xopcVoiceNative gracefully when native .so symbols are absent', async () => {
    expect(xopcVoiceNative.isVoiceAvailable()).toBe(false);
    expect(JSON.parse(await xopcVoiceNative.voiceOpen('{}'))).toEqual({ ok: false, error: 'XOPC_LINK_NATIVE_UNAVAILABLE' });
    expect(JSON.parse(await xopcVoiceNative.voiceStartAudio())).toEqual({ ok: false, error: 'XOPC_LINK_NATIVE_UNAVAILABLE' });
    expect(xopcVoiceNative.voiceSetMuted(true)).toBe(false);
    expect(xopcVoiceNative.voiceBargeInFade(1, 15)).toBe(0);
    expect(xopcVoiceNative.voiceUpdateEpoch(2)).toBe(-1);
    expect(JSON.parse(xopcVoiceNative.voiceGetStats())).toEqual({ ok: false, error: 'XOPC_LINK_NATIVE_UNAVAILABLE' });
    await expect(xopcVoiceNative.voiceStopAudio()).resolves.toBeUndefined();
    await expect(xopcVoiceNative.voiceClose()).resolves.toBeUndefined();
  });

  it('attaches native OHAudio + xopc_voice bridge on quic-opus and tears down cleanly', async () => {
    vi.clearAllMocks();
    kitMocks.requestPermissionsFromUser.mockResolvedValueOnce({ authResults: [0] });
    const nativeBridge: XopcVoiceNativeBridge = {
      isVoiceAvailable: vi.fn(() => true),
      voiceOpen: vi.fn(async () => JSON.stringify({ ok: true, datagram: true, sessionTag: 42 })),
      voiceStartAudio: vi.fn(async () => JSON.stringify({ ok: true, captureFast: true, playbackFast: true, sampleRateIn: 16000, sampleRateOut: 24000 })),
      voiceStopAudio: vi.fn(async () => {}),
      voiceSetMuted: vi.fn(() => true),
      voiceBargeInFade: vi.fn(() => 240),
      voiceUpdateEpoch: vi.fn(() => 0),
      voiceGetStats: vi.fn(() => JSON.stringify({ ok: true, datagram: true, ohAudio: { running: true, captureFast: true } })),
      voiceClose: vi.fn(async () => {}),
    };
    const call = new XopcVoiceCallAudio(nativeBridge);
    const onRoute = vi.fn();
    const onNativeFallback = vi.fn();

    await call.start(
      {} as never,
      false,
      { onInput: vi.fn(), onBuffered: vi.fn(), onPlayed: vi.fn(), onRoute, onFailure: vi.fn(), onNativeFallback },
      'Ada',
      {
        peerEndpointId: 'aa'.repeat(32),
        relayUrl: 'https://relay.xopc.ai/',
        sessionId: 'v4-session',
        mediaToken: 't'.repeat(32),
        connectionEpoch: 1,
        sampleRateIn: 16000,
        sampleRateOut: 24000,
        codec: 'opus',
        runtimeKey: 'rt-1',
      },
    );

    expect(call.isNativeActive()).toBe(true);
    expect(kitMocks.createAudioRenderer).not.toHaveBeenCalled();
    expect(kitMocks.createAudioCapturer).not.toHaveBeenCalled();
    expect(onNativeFallback).not.toHaveBeenCalled();
    expect(onRoute).toHaveBeenCalledWith('system');
    expect(nativeBridge.voiceOpen).toHaveBeenCalledWith(expect.stringContaining('"sessionId":"v4-session"'), 'rt-1');
    expect(nativeBridge.voiceStartAudio).toHaveBeenCalledWith(16000, 24000);
    // Native OHAudio must be explicitly muted BEFORE voiceStartAudio opens capture
    expect(nativeBridge.voiceSetMuted).toHaveBeenCalledWith(true);
    expect((nativeBridge.voiceSetMuted as any).mock.invocationCallOrder[0]).toBeLessThan(
      (nativeBridge.voiceStartAudio as any).mock.invocationCallOrder[0],
    );

    await expect(call.ensurePlaybackReady()).resolves.toBeUndefined();

    call.setMuted(false);
    expect(nativeBridge.voiceSetMuted).toHaveBeenLastCalledWith(false);
    call.setMuted(true);
    expect(nativeBridge.voiceSetMuted).toHaveBeenLastCalledWith(true);

    expect(await call.bargeInFade(7, 15)).toBe(240);
    expect(nativeBridge.voiceBargeInFade).toHaveBeenCalledWith(7, 15);

    // Epoch deduplication: initial epoch (1), duplicate epoch (3), and stale epoch (2) are ignored
    expect(call.updateEpoch(1)).toBe(0);
    expect(nativeBridge.voiceUpdateEpoch).not.toHaveBeenCalled();
    expect(call.updateEpoch(3)).toBe(0);
    expect(nativeBridge.voiceUpdateEpoch).toHaveBeenCalledTimes(1);
    expect(nativeBridge.voiceUpdateEpoch).toHaveBeenCalledWith(3);
    expect(call.updateEpoch(3)).toBe(0);
    expect(call.updateEpoch(2)).toBe(0);
    expect(nativeBridge.voiceUpdateEpoch).toHaveBeenCalledTimes(1);

    expect(JSON.parse(call.getNativeStats()).ohAudio.captureFast).toBe(true);

    await call.stop();
    expect(call.isNativeActive()).toBe(false);
    expect(nativeBridge.voiceStopAudio).toHaveBeenCalledOnce();
    expect(nativeBridge.voiceClose).toHaveBeenCalledOnce();
  });

  it('falls back seamlessly to ArkTS AudioCapturer/AudioRenderer when native OHAudio fails', async () => {
    vi.clearAllMocks();
    kitMocks.requestPermissionsFromUser.mockResolvedValueOnce({ authResults: [0] });
    const fakeRenderer = {
      state: 2,
      setInterruptModeSync: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      release: vi.fn(async () => {}),
      getCurrentOutputDevices: vi.fn(async () => [{ deviceType: 1 }]),
    };
    const fakeCapturer = {
      on: vi.fn(),
      off: vi.fn(),
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      release: vi.fn(async () => {}),
      read: vi.fn(() => new Promise<ArrayBuffer>(() => {})),
    };
    kitMocks.createAudioRenderer.mockResolvedValueOnce(fakeRenderer);
    kitMocks.createAudioCapturer.mockResolvedValueOnce(fakeCapturer);

    const nativeBridge: XopcVoiceNativeBridge = {
      isVoiceAvailable: vi.fn(() => true),
      voiceOpen: vi.fn(async () => JSON.stringify({ ok: true, datagram: false })),
      voiceStartAudio: vi.fn(async () => JSON.stringify({ ok: false, error: 'OHAUDIO_RENDERER_START_FAILED' })),
      voiceStopAudio: vi.fn(async () => {}),
      voiceSetMuted: vi.fn(() => false),
      voiceBargeInFade: vi.fn(() => 0),
      voiceUpdateEpoch: vi.fn(() => -1),
      voiceGetStats: vi.fn(() => '{}'),
      voiceClose: vi.fn(async () => {}),
    };

    const call = new XopcVoiceCallAudio(nativeBridge);
    const onRoute = vi.fn();
    const onNativeFallback = vi.fn();
    await call.start(
      {} as never,
      false,
      { onInput: vi.fn(), onBuffered: vi.fn(), onPlayed: vi.fn(), onRoute, onFailure: vi.fn(), onNativeFallback },
      'Ada',
      {
        peerEndpointId: 'bb'.repeat(32),
        sessionId: 'v4-fallback',
        mediaToken: 'm'.repeat(32),
        connectionEpoch: 1,
      },
    );

    expect(call.isNativeActive()).toBe(false);
    expect(nativeBridge.voiceClose).toHaveBeenCalledOnce();
    expect(onNativeFallback).toHaveBeenCalledWith('OHAUDIO_RENDERER_START_FAILED');
    expect(kitMocks.createAudioRenderer).toHaveBeenCalledOnce();
    expect(kitMocks.createAudioCapturer).toHaveBeenCalledOnce();
    expect(onRoute).toHaveBeenCalledWith('earpiece');
    await call.stop();
  });

  it('applies a smooth 15 ms cosine fade-out to PCM16 buffers and on ArkTS bargeInFade', async () => {
    const sampleCount = 480; // 20 ms @ 24 kHz
    const pcm = new Uint8Array(sampleCount * 2);
    const view = new DataView(pcm.buffer);
    for (let i = 0; i < sampleCount; i++) view.setInt16(i * 2, 16000, true);

    const faded = applyCosineFadeOutPcm16(pcm, 24000, 15);
    const outView = new DataView(faded.buffer);
    // 15 ms @ 24 kHz = 360 samples
    expect(outView.getInt16(0, true)).toBeGreaterThan(15900);
    expect(outView.getInt16(180 * 2, true)).toBeLessThan(8100);
    expect(outView.getInt16(180 * 2, true)).toBeGreaterThan(7800);
    expect(outView.getInt16(359 * 2, true)).toBe(0);
    // Samples after the 15 ms window are zeroed
    expect(outView.getInt16(400 * 2, true)).toBe(0);

    const writtenBuffers: ArrayBuffer[] = [];
    const renderer = {
      getAudioTimestampInfoSync: () => ({ framePos: 480, timestamp: 0 }),
      write: vi.fn(async (buf: ArrayBuffer) => { writtenBuffers.push(buf); return buf.byteLength; }),
      flush: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      release: vi.fn(async () => {}),
      off: vi.fn(),
    };
    const call = new XopcVoiceCallAudio();
    const state = call as any;
    state.renderer = renderer;
    state.generation = 1;
    state.callbacks = { onInput: vi.fn(), onBuffered: vi.fn(), onPlayed: vi.fn(), onRoute: vi.fn(), onFailure: vi.fn() };

    call.enqueue('resp-fade', pcm);
    await vi.waitFor(() => expect(renderer.write).toHaveBeenCalledTimes(1));
    state.playedMs = 18;

    const playedBeforeFade = await call.bargeInFade(0, 15);
    expect(playedBeforeFade).toBe(18);
    expect(renderer.flush).toHaveBeenCalledOnce();
    expect(renderer.write).toHaveBeenCalledTimes(2);
    const fadeTail = new DataView(writtenBuffers[1]);
    expect(fadeTail.byteLength).toBe(720); // 15 ms @ 24 kHz = 360 samples = 720 bytes
    expect(fadeTail.getInt16(0, true)).toBeGreaterThan(15900);
    expect(fadeTail.getInt16(359 * 2, true)).toBe(0);
    await call.stop();
  });

  it('wires AVSession play/pause/stop/toggleCallMute/headset callbacks and syncs playback + call state', async () => {
    vi.clearAllMocks();
    const handlers = new Map<string, (...args: any[]) => void>();
    const session = {
      on: vi.fn((event: string, cb: (...args: any[]) => void) => { handlers.set(event, cb); }),
      off: vi.fn((event: string) => { handlers.delete(event); }),
      setAVMetadata: vi.fn(async () => {}),
      setAVPlaybackState: vi.fn(async () => {}),
      setAVCallState: vi.fn(async () => {}),
      activate: vi.fn(async () => {}),
      deactivate: vi.fn(async () => {}),
      destroy: vi.fn(async () => {}),
    };
    kitMocks.createAVSession.mockResolvedValueOnce(session);
    kitMocks.getWantAgent.mockResolvedValueOnce({});
    kitMocks.startBackgroundRunning.mockResolvedValueOnce(undefined);
    kitMocks.stopBackgroundRunning.mockResolvedValueOnce(undefined);

    const onMediaPlay = vi.fn();
    const onMediaPause = vi.fn();
    const onMediaStop = vi.fn();
    const onToggleMute = vi.fn();
    const onHeadsetButton = vi.fn();

    const call = new XopcVoiceCallAudio();
    (call as any).generation = 1;
    (call as any).callbacks = {
      onInput: vi.fn(),
      onBuffered: vi.fn(),
      onPlayed: vi.fn(),
      onRoute: vi.fn(),
      onFailure: vi.fn(),
      onMediaPlay,
      onMediaPause,
      onMediaStop,
      onToggleMute,
      onHeadsetButton,
    };

    await (call as any).startMediaSession({ abilityInfo: { bundleName: 'ai.xopc.xopc' } }, 1, 'Ada');

    handlers.get('play')?.();
    handlers.get('pause')?.();
    handlers.get('toggleCallMute')?.();
    handlers.get('stop')?.();
    handlers.get('hangUp')?.();
    // Headset key DOWN triggers hook; key UP is ignored
    handlers.get('handleKeyEvent')?.({ action: 2, key: { code: 10 } });
    handlers.get('handleKeyEvent')?.({ action: 1, key: { code: 10 } });
    handlers.get('handleKeyEvent')?.({ action: 1, key: { code: 23 } });
    handlers.get('handleKeyEvent')?.({ action: 1, key: { code: 11 } });

    expect(onMediaPlay).toHaveBeenCalledTimes(1);
    expect(onMediaPause).toHaveBeenCalledTimes(1);
    expect(onToggleMute).toHaveBeenCalledTimes(1);
    expect(onMediaStop).toHaveBeenCalledTimes(2);
    expect(onHeadsetButton.mock.calls).toEqual([['toggle_mute'], ['toggle_mute'], ['hangup']]);

    call.syncMediaSessionState(true, true);
    expect(session.setAVPlaybackState).toHaveBeenLastCalledWith(expect.objectContaining({ state: 3, speed: 0 }));
    expect(session.setAVCallState).toHaveBeenLastCalledWith({ state: 5, muted: true });

    call.syncMediaSessionState(false, false);
    expect(session.setAVPlaybackState).toHaveBeenLastCalledWith(expect.objectContaining({ state: 2, speed: 1 }));
    expect(session.setAVCallState).toHaveBeenLastCalledWith({ state: 2, muted: false });

    await call.stop();
    expect(session.off).toHaveBeenCalledWith('play');
    expect(session.off).toHaveBeenCalledWith('pause');
    expect(session.off).toHaveBeenCalledWith('toggleCallMute');
    expect(session.off).toHaveBeenCalledWith('handleKeyEvent');
  });

  it('keeps capture muted independently of AVSession syncMediaSessionState on hold and swallows rejected AVSession promises', async () => {
    vi.clearAllMocks();
    const session = {
      on: vi.fn(),
      off: vi.fn(),
      setAVMetadata: vi.fn(async () => {}),
      setAVPlaybackState: vi.fn(async () => {}),
      setAVCallState: vi.fn(async () => {}),
      activate: vi.fn(async () => {}),
      deactivate: vi.fn(async () => {}),
      destroy: vi.fn(async () => {}),
    };
    const call = new XopcVoiceCallAudio();
    const state = call as any;
    state.session = session;
    state.generation = 1;

    // Simulate call hold: syncInput() mutes capture, then syncMediaSessionState(false, true) reports unmuted user + held call
    call.setMuted(true);
    session.setAVPlaybackState.mockRejectedValueOnce(new Error('AVSESSION_PLAYBACK_BUSY'));
    session.setAVCallState.mockRejectedValueOnce(new Error('AVSESSION_CALL_BUSY'));
    call.syncMediaSessionState(false, true);
    await Promise.resolve();
    await Promise.resolve();

    // Capture mute MUST remain true while held (not clobbered to false by AVSession state!)
    expect(state.muted).toBe(true);
    expect(state.held).toBe(true);

    const onInput = vi.fn();
    state.capturing = true;
    state.capturer = {
      read: vi.fn(async () => {
        state.capturing = false;
        return new ArrayBuffer(640);
      }),
    };
    state.callbacks = { onInput, onFailure: vi.fn() };
    await state.captureLoop(1);
    expect(onInput).not.toHaveBeenCalled();
  });

  it('aborts startMediaSession before activate and before startBackgroundRunning when generation advances', async () => {
    vi.clearAllMocks();
    let resolvePlaybackState!: () => void;
    const session1 = {
      on: vi.fn(),
      off: vi.fn(),
      setAVMetadata: vi.fn(async () => {}),
      setAVPlaybackState: vi.fn(() => new Promise<void>((res) => { resolvePlaybackState = res; })),
      activate: vi.fn(async () => {}),
      deactivate: vi.fn(async () => {}),
      destroy: vi.fn(async () => {}),
    };
    kitMocks.createAVSession.mockResolvedValueOnce(session1);

    const call = new XopcVoiceCallAudio();
    const ctx = { abilityInfo: { bundleName: 'ai.xopc.xopc' } };
    (call as any).generation = 1;
    const p1 = (call as any).startMediaSession(ctx, 1, 'Ada');
    await vi.waitFor(() => expect(session1.setAVPlaybackState).toHaveBeenCalledOnce());
    (call as any).generation = 2;
    resolvePlaybackState();
    await p1;
    expect(session1.activate).not.toHaveBeenCalled();
    expect(kitMocks.startBackgroundRunning).not.toHaveBeenCalled();

    let resolveWantAgent!: (val: object) => void;
    const session2 = {
      on: vi.fn(),
      off: vi.fn(),
      setAVMetadata: vi.fn(async () => {}),
      setAVPlaybackState: vi.fn(async () => {}),
      activate: vi.fn(async () => {}),
      deactivate: vi.fn(async () => {}),
      destroy: vi.fn(async () => {}),
    };
    kitMocks.createAVSession.mockResolvedValueOnce(session2);
    kitMocks.getWantAgent.mockImplementationOnce(() => new Promise<object>((res) => { resolveWantAgent = res; }));

    const p2 = (call as any).startMediaSession(ctx, 2, 'Ada');
    await vi.waitFor(() => expect(kitMocks.getWantAgent).toHaveBeenCalledOnce());
    (call as any).generation = 3;
    resolveWantAgent({});
    await p2;
    expect(session2.activate).toHaveBeenCalledOnce();
    expect(kitMocks.startBackgroundRunning).not.toHaveBeenCalled();
  });

});
