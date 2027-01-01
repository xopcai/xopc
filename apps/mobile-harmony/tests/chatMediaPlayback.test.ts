import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
  Object.assign(globalThis, { ObservedV2: (value: unknown) => value, Trace: () => undefined });
  return {
    create: vi.fn(), createMediaSourceWithUrl: vi.fn(), open: vi.fn(), close: vi.fn(),
    applyLocalGuardHeaders: vi.fn((_url: string, headers: Record<string, string>) => ({ ...headers })),
  };
});
vi.mock('@kit.AudioKit', () => ({ audio: {
  StreamUsage: { STREAM_USAGE_MUSIC: 1 }, InterruptMode: { INDEPENDENT_MODE: 1 },
  InterruptHint: { INTERRUPT_HINT_PAUSE: 2, INTERRUPT_HINT_STOP: 3 },
} }));
vi.mock('@kit.MediaKit', () => ({ media: {
  createAVPlayer: mocks.create, createMediaSourceWithUrl: mocks.createMediaSourceWithUrl, SeekMode: { SEEK_CLOSEST: 2 },
} }));
vi.mock('@kit.CoreFileKit', () => ({ fileIo: { open: mocks.open, close: mocks.close, OpenMode: { READ_ONLY: 0 } } }));
vi.mock('../entry/src/main/ets/service/xopcLinkNative.ets', () => ({
  xopcLinkTransport: { applyLocalGuardHeaders: mocks.applyLocalGuardHeaders },
}));
import { XopcChatMediaPlayback } from '../entry/src/main/ets/service/chatMediaPlayback.ets';

function playerFixture() {
  const listeners = new Map<string, (value: never) => void>();
  return { duration: 8000, fdSrc: undefined as unknown, url: undefined as string | undefined, surfaceId: undefined as string | undefined,
    setMediaSource: vi.fn().mockResolvedValue(undefined),
    prepare: vi.fn().mockResolvedValue(undefined), play: vi.fn().mockResolvedValue(undefined),
    pause: vi.fn().mockResolvedValue(undefined), seek: vi.fn(), release: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined), setPlaybackRange: vi.fn().mockResolvedValue(undefined), setVolume: vi.fn(),
    on: (name: string, callback: (value: never) => void) => listeners.set(name, callback),
    emit: (name: string, value: unknown) => listeners.get(name)?.(value as never) };
}

describe('chat attachment audio lifecycle', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.open.mockResolvedValue({ fd: 7 });
    mocks.applyLocalGuardHeaders.mockImplementation((_url: string, headers: Record<string, string>) => ({ ...headers }));
    mocks.createMediaSourceWithUrl.mockImplementation((url: string, headers: Record<string, string>) => ({ url, headers }));
  });
  it('prepares without autoplay, reflects native progress and toggles playback', async () => {
    const native = playerFixture(); mocks.create.mockResolvedValue(native);
    const audio = new XopcChatMediaPlayback(); await audio.open('/cache/owned.audio', 123);
    expect(native.fdSrc).toEqual({ fd: 7, offset: 0, length: 123 });
    native.emit('stateChange', 'initialized'); expect(native.prepare).toHaveBeenCalledOnce();
    native.emit('stateChange', 'prepared'); expect(audio.duration).toBe(8); expect(native.play).not.toHaveBeenCalled();
    await audio.toggle(); expect(native.play).toHaveBeenCalledOnce();
    native.emit('stateChange', 'playing'); native.emit('timeUpdate', 1600); expect(audio.position).toBe(1.6);
    await audio.toggle(); expect(native.pause).toHaveBeenCalledOnce();
    await audio.stop(); expect(native.release).toHaveBeenCalledOnce(); expect(mocks.close).toHaveBeenCalledWith({ fd: 7 });
    native.emit('timeUpdate', 7000); expect(audio.position).toBe(0); expect(audio.state).toBe('idle');
  });
  it('can start inline voice playback as soon as native preparation completes', async () => {
    const native = playerFixture(); mocks.create.mockResolvedValue(native);
    const audio = new XopcChatMediaPlayback(); await audio.open('/cache/voice.audio', 321, true);
    native.emit('stateChange', 'initialized'); native.emit('stateChange', 'prepared');
    await Promise.resolve();
    expect(audio.duration).toBe(8); expect(native.play).toHaveBeenCalledOnce();
  });
  it('uses the music stream, restores position, and forwards audio-focus loss', async () => {
    const native = playerFixture(); mocks.create.mockResolvedValue(native);
    const audio = new XopcChatMediaPlayback();
    const onInterrupt = vi.fn(), onState = vi.fn();
    await audio.open('/cache/music.audio', 321, false, undefined, { music: true, initialPosition: 3, onInterrupt, onState });
    native.emit('stateChange', 'initialized');
    expect(native).toMatchObject({ audioRendererInfo: { usage: 1, rendererFlags: 0 } });
    expect(native).not.toHaveProperty('audioInterruptMode');
    native.emit('stateChange', 'prepared');
    expect(native).toMatchObject({ audioInterruptMode: 1 });
    expect(native.seek).toHaveBeenCalledWith(3000);
    expect(onState).toHaveBeenLastCalledWith('prepared');
    native.emit('audioInterrupt', { hintType: 2 });
    expect(onInterrupt).toHaveBeenCalledOnce();
  });
  it('reports completion and distinguishes an explicit interruption', async () => {
    const native = playerFixture(); mocks.create.mockResolvedValue(native);
    const audio = new XopcChatMediaPlayback(); await audio.open('/cache/voice.audio', 321, true);
    const completed = audio.waitForTerminal(); native.emit('stateChange', 'completed');
    await expect(completed).resolves.toBe('completed');
    await audio.open('/cache/next.audio', 321, true);
    const interrupted = audio.waitForTerminal(); await audio.stop();
    await expect(interrupted).resolves.toBe('interrupted');
  });
  it('disposes a player that finishes creation after its preview closes', async () => {
    let finish!: (value: ReturnType<typeof playerFixture>) => void;
    mocks.create.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const audio = new XopcChatMediaPlayback(); const opening = audio.open('/cache/owned.audio', 123);
    await vi.waitFor(() => expect(mocks.create).toHaveBeenCalledOnce());
    await audio.stop(); const native = playerFixture(); finish(native); await opening;
    expect(native.release).toHaveBeenCalledOnce(); expect(mocks.close).toHaveBeenCalledOnce(); expect(native.fdSrc).toBeUndefined();
  });
  it('releases resources on native errors and ignores callbacks from a replaced player', async () => {
    const old = playerFixture(); const latest = playerFixture(); mocks.create.mockResolvedValueOnce(old).mockResolvedValueOnce(latest);
    const audio = new XopcChatMediaPlayback(); await audio.open('/cache/first.audio', 123); await audio.open('/cache/second.audio', 456);
    old.emit('error', new Error('STALE')); expect(audio.error).toBe(''); expect(audio.state).toBe('loading');
    latest.emit('error', new Error('UNSUPPORTED')); await Promise.resolve();
    expect(audio.error).toBe('UNSUPPORTED'); expect(audio.state).toBe('error'); expect(latest.release).toHaveBeenCalledOnce();
  });

  it('uses MediaSource with X-Xopc-Link-Guard for P2P loopback audio URLs and direct url for HTTPS', async () => {
    const p2pPlayer = playerFixture();
    const httpsPlayer = playerFixture();
    mocks.create.mockResolvedValueOnce(p2pPlayer).mockResolvedValueOnce(httpsPlayer);
    mocks.applyLocalGuardHeaders.mockImplementation((url: string, headers: Record<string, string>) => (
      url.startsWith('http://127.0.0.1:45678') ? { ...headers, 'X-Xopc-Link-Guard': 'guard-token' } : { ...headers }
    ));

    const audio = new XopcChatMediaPlayback();
    await audio.openUrl('http://127.0.0.1:45678/api/music/audio?playbackTicket=abc');
    expect(mocks.createMediaSourceWithUrl).toHaveBeenCalledWith(
      'http://127.0.0.1:45678/api/music/audio?playbackTicket=abc',
      { 'X-Xopc-Link-Guard': 'guard-token' }
    );
    expect(p2pPlayer.setMediaSource).toHaveBeenCalledExactlyOnceWith(expect.anything());
    expect(p2pPlayer.url).toBeUndefined();

    await audio.openUrl('https://gateway.example/api/music/audio?playbackTicket=abc');
    expect(httpsPlayer.url).toBe('https://gateway.example/api/music/audio?playbackTicket=abc');
    expect(httpsPlayer.setMediaSource).not.toHaveBeenCalled();
  });

  it('prepares guarded video on a native surface and seeks without recreating the player', async () => {
    const native = playerFixture();
    mocks.create.mockResolvedValue(native);
    mocks.applyLocalGuardHeaders.mockReturnValue({ 'X-Xopc-Link-Guard': 'fixture' });
    const video = new XopcChatMediaPlayback();
    await video.openUrl('http://127.0.0.1:45678/video', false, undefined, { surfaceId: 'preview' });
    expect(native.setMediaSource).toHaveBeenCalledWith(expect.anything(), {
      showFirstFrameOnPrepare: true,
      preferredBufferDuration: 5,
      preferredBufferDurationForPlaying: 1,
    });
    native.emit('stateChange', 'initialized');
    expect(native.surfaceId).toBe('preview');
    native.emit('stateChange', 'prepared');
    video.setVideoSurface('fullscreen');
    video.seek(6);
    expect(native.surfaceId).toBe('fullscreen');
    expect(native.seek).toHaveBeenCalledWith(6000, 2);
    expect(mocks.create).toHaveBeenCalledOnce();
  });

  it('prepares a distant guarded video seek at the latest target and keeps the pause, surface and mute choices', async () => {
    const native = playerFixture();
    native.duration = 205000;
    mocks.create.mockResolvedValue(native);
    mocks.applyLocalGuardHeaders.mockReturnValue({ 'X-Xopc-Link-Guard': 'fixture' });
    const video = new XopcChatMediaPlayback();
    await video.openUrl('http://127.0.0.1:45678/video', false, undefined, { surfaceId: 'preview' });
    native.emit('stateChange', 'initialized');
    native.emit('stateChange', 'prepared');
    native.emit('stateChange', 'playing');

    const preparing = Promise.withResolvers<void>();
    native.prepare.mockImplementation(async () => native.emit('stateChange', 'prepared'));
    native.prepare.mockReturnValueOnce(preparing.promise);
    video.seek(164);
    await vi.waitFor(() => expect(native.setPlaybackRange).toHaveBeenCalledWith(164000, -1, 2));
    video.seek(40);
    await video.pause();
    video.setVideoSurface('fullscreen');
    video.setMuted(true);
    native.emit('timeUpdate', 1000);
    preparing.resolve();
    await preparing.promise;
    expect(native.setVolume).not.toHaveBeenCalled();
    native.emit('stateChange', 'prepared');

    await vi.waitFor(() => expect(video.position).toBe(40));
    expect(native.setPlaybackRange).toHaveBeenLastCalledWith(40000, -1, 2);
    expect(native.surfaceId).toBe('fullscreen');
    expect(native.setVolume).toHaveBeenLastCalledWith(0);
    expect(native.play).not.toHaveBeenCalled();
    expect(mocks.create).toHaveBeenCalledOnce();

    video.seek(39);
    await vi.waitFor(() => expect(video.position).toBe(39));
    expect(native.setPlaybackRange).toHaveBeenLastCalledWith(39000, -1, 2);
  });

  it('uses ordinary seek if the native video source rejects playback ranges', async () => {
    const native = playerFixture();
    native.duration = 205000;
    native.setPlaybackRange.mockRejectedValueOnce(new Error('UNSUPPORTED'));
    mocks.create.mockResolvedValue(native);
    mocks.applyLocalGuardHeaders.mockReturnValue({ 'X-Xopc-Link-Guard': 'fixture' });
    const video = new XopcChatMediaPlayback();
    await video.openUrl('http://127.0.0.1:45678/video', false, undefined, { surfaceId: 'preview' });
    native.emit('stateChange', 'initialized');
    native.emit('stateChange', 'prepared');
    native.emit('stateChange', 'playing');
    native.prepare.mockImplementation(async () => native.emit('stateChange', 'prepared'));

    video.seek(164);

    await vi.waitFor(() => expect(native.play).toHaveBeenCalledOnce());
    expect(native.seek).toHaveBeenCalledWith(164000, 2);
    expect(video.error).toBe('');
  });

  it('queues seek while preparing and preserves seek target when native duration is not yet reported', async () => {
    const native = playerFixture();
    native.duration = 0;
    mocks.create.mockResolvedValue(native);
    const audio = new XopcChatMediaPlayback();
    await audio.open('/cache/clip.wav', 123, true, undefined, { initialPosition: 10 });
    native.emit('stateChange', 'initialized');
    audio.seek(42);
    expect(native.seek).not.toHaveBeenCalled();
    native.emit('stateChange', 'prepared');
    expect(native.seek).toHaveBeenCalledWith(42000);
    expect(native.play).toHaveBeenCalledOnce();
  });
});
