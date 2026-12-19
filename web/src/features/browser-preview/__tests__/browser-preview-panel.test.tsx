// @vitest-environment jsdom
import type { BrowserPreviewServerMessage } from '@xopcai/realtime-protocol';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, expect, it, vi } from 'vitest';

import { BrowserActivityCard } from '@/features/chat/messages/browser-activity-card';
import { useGatewayRealtimeStore } from '@/stores/gateway-realtime-store';

import { BrowserPreviewPanel } from '../browser-preview-panel';
import type { BrowserPreviewStatus } from '../managed-browser-control';

const realtime = vi.hoisted(() => ({
  send: vi.fn(),
  listen: vi.fn<(listener: (message: BrowserPreviewServerMessage) => void) => () => void>(),
}));
const preview = vi.hoisted(() => ({
  data: undefined as BrowserPreviewStatus | undefined,
  mutate: vi.fn(async () => {}),
  resume: vi.fn(),
}));
vi.mock('@/features/gateway/gateway-realtime', () => ({
  sendGatewayBrowserPreview: realtime.send,
  listenGatewayBrowserPreview: realtime.listen,
}));
vi.mock('../managed-browser-control', async importOriginal => ({
  ...await importOriginal<typeof import('../managed-browser-control')>(),
  useBrowserPreviewStatus: () => preview,
  resumeManagedBrowserTask: preview.resume,
}));

beforeEach(() => {
  preview.data = undefined;
  preview.mutate.mockClear();
  preview.resume.mockReset();
  realtime.send.mockClear();
  realtime.listen.mockReset().mockReturnValue(() => {});
});

it('keeps browser actions mutually exclusive and shows a recoverable handback failure', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = () => act(async () => root.render(
    <MemoryRouter>
      <BrowserActivityCard conversationId="conversation" runId="run" streaming={false} readonly={false} />
    </MemoryRouter>,
  ));
  const waiting = {
    mode: 'managed', status: 'needs_user', available: true, assistanceId: 'wait',
    assistanceCategory: 'login', runId: 'run', browserSessionId: 'session',
  } satisfies BrowserPreviewStatus;
  const button = (pattern: RegExp) => Array.from(container.querySelectorAll('button')).find(node => pattern.test(node.textContent ?? ''));
  const resume = /已扫码，继续|Scanned, resume|已完成，继续|Done, resume/;
  let fail!: (reason: Error) => void;
  preview.resume.mockReturnValueOnce(new Promise((_resolve, reject) => { fail = reject; }));
  vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
  try {
    preview.data = { ...waiting, approvalPending: true };
    await render();
    expect(button(resume)).toBeUndefined();
    preview.data = waiting;
    await render();
    expect(container.textContent).toMatch(/Sign in to continue|需要你登录/);
    await act(async () => button(resume)!.click());
    expect(button(/停止|Stop/)?.disabled).toBe(true);
    await act(async () => fail(new Error('connection lost')));
    expect(container.querySelector('[role="alert"]')?.textContent).toMatch(/未能继续|Could not resume/);
    expect(button(resume)?.disabled).toBe(false);
    expect(preview.mutate).toHaveBeenCalledOnce();
    preview.data = { ...waiting, assistanceStatus: 'queued', status: 'running' };
    await render();
    expect(button(resume)).toBeUndefined();
    expect(container.querySelector('[role="alert"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});

it('follows Chrome navigation and respects a paused preview reported by an older Gateway', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  useGatewayRealtimeStore.setState({ connectionState: 'connected' });
  const container = document.createElement('div');
  const root = createRoot(container);
  const render = () => act(async () => root.render(<BrowserPreviewPanel conversationId="conversation" />));
  const target = {
    available: true, mode: 'extension', status: 'running', url: 'https://example.org',
    browserSessionId: 'session-1', runId: 'run-1', previewTargetId: 'page-1',
  } satisfies BrowserPreviewStatus;
  const requests = () => realtime.send.mock.calls.map(([message]) => message).filter(message => message.type === 'view');
  try {
    preview.data = target;
    await render();
    const { requestId } = requests()[0];
    const receive = realtime.listen.mock.calls[0][0];
    await act(async () => receive({ type: 'closed', requestId, reason: 'ended' }));
    preview.data = { ...target };
    await render();
    expect(requests()).toHaveLength(1);

    preview.data = { ...target, previewTargetId: 'page-2' };
    await render();
    expect(requests()).toHaveLength(2);
    expect(requests()[1].requestId).not.toBe(requestId);
    const receiveSecond = realtime.listen.mock.calls[1][0];
    await act(async () => receiveSecond({ type: 'waiting', requestId: requests()[1].requestId, origin: target.url }));
    expect(container.textContent).toMatch(/正在连接|Connecting to the Chrome tab/);

    preview.data = { ...target, previewTargetId: 'page-3', privacyPaused: true };
    await render();
    expect(requests()).toHaveLength(2);
    expect(container.textContent).toMatch(/保护敏感信息|protect sensitive information/);
    expect(container.textContent).toMatch(/对话会显示接管入口|the chat will show how to take over/);
    expect(container.querySelector('video, button')).toBeNull();

    await act(async () => root.render(
      <MemoryRouter>
        <BrowserActivityCard conversationId="conversation" runId="run-1" streaming readonly={false} />
      </MemoryRouter>,
    ));
    expect(container.textContent).toMatch(/Chrome 预览已暂停|Chrome preview paused/);
    expect(container.querySelector('button')?.textContent).toMatch(/查看说明|View details|查看操作指引|View instructions/);
  } finally {
    await act(async () => root.unmount());
    useGatewayRealtimeStore.setState({ connectionState: 'disconnected' });
    hidden.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('requests snapshot previews when Chrome accepts and WebRTC is unavailable', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('RTCPeerConnection', undefined);
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  useGatewayRealtimeStore.setState({ connectionState: 'connected' });
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<BrowserPreviewPanel conversationId="conversation" />));
    const { requestId } = realtime.send.mock.calls[0][0];
    expect(realtime.send.mock.calls.map(([message]) => message.type)).toEqual(['view']);
    const receive = realtime.listen.mock.calls[0][0];
    await act(async () => receive({ type: 'waiting', requestId, origin: 'https://example.org' }));
    expect(realtime.send.mock.calls.map(([message]) => message.type)).toEqual(['view']);
    await act(async () => receive({ type: 'accepted', requestId }));
    expect(realtime.send).toHaveBeenCalledWith({ type: 'quality', requestId, quality: 'snapshot' });
    expect(realtime.send.mock.calls.some(([message]) => message.type === 'signal')).toBe(false);
  } finally {
    await act(async () => root.unmount());
    useGatewayRealtimeStore.setState({ connectionState: 'disconnected' });
    hidden.mockRestore();
    vi.unstubAllGlobals();
  }
});

it('keeps the preview across tab switches and releases media when the page is left', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const close = vi.fn();
  const createPeer = vi.fn(function () {
    return { addTransceiver: () => ({}), createOffer: async () => ({ type: 'offer', sdp: 'test' }),
      setLocalDescription: async () => {}, localDescription: { sdp: 'test' }, close };
  });
  vi.stubGlobal('RTCPeerConnection', createPeer);
  vi.stubGlobal('RTCRtpReceiver', {});
  useGatewayRealtimeStore.setState({ connectionState: 'connected' });
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<BrowserPreviewPanel conversationId="conversation" />));
    const { requestId } = realtime.send.mock.calls[0][0];
    const receive = realtime.listen.mock.calls[0][0];
    await act(async () => receive({ type: 'waiting', requestId, origin: 'https://example.org' }));
    hidden.mockReturnValue(true);
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(realtime.send.mock.calls.map(([message]) => message.type)).toEqual(['view']);

    await act(async () => receive({ type: 'accepted', requestId }));
    expect(createPeer).not.toHaveBeenCalled();

    hidden.mockReturnValue(false);
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(createPeer).toHaveBeenCalledOnce();
    expect(realtime.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'signal', requestId }));

    hidden.mockReturnValue(true);
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(close).not.toHaveBeenCalled();
    await act(async () => window.dispatchEvent(new Event('pagehide')));
    expect(close).toHaveBeenCalledOnce();
    expect(realtime.send).toHaveBeenCalledWith({ type: 'close', requestId });
  } finally {
    await act(async () => root.unmount());
    useGatewayRealtimeStore.setState({ connectionState: 'disconnected' });
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('does not expire an already-accepted preview while the tab remains hidden past the 60s request window', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const close = vi.fn();
  const createPeer = vi.fn(function () {
    return { addTransceiver: () => ({}), createOffer: async () => ({ type: 'offer', sdp: 'test' }),
      setLocalDescription: async () => {}, localDescription: { sdp: 'test' }, close };
  });
  vi.stubGlobal('RTCPeerConnection', createPeer);
  vi.stubGlobal('RTCRtpReceiver', {});
  useGatewayRealtimeStore.setState({ connectionState: 'connected' });
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<BrowserPreviewPanel conversationId="conversation" />));
    const { requestId } = realtime.send.mock.calls[0][0];
    const receive = realtime.listen.mock.calls[0][0];
    await act(async () => receive({ type: 'waiting', requestId, origin: 'https://example.org' }));

    // User switches to source tab and approves near the end of the 60s request window.
    hidden.mockReturnValue(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(55_000); });
    await act(async () => receive({ type: 'accepted', requestId }));
    expect(createPeer).not.toHaveBeenCalled();

    // Lease renewals keep the accepted preview alive past 60s while hidden.
    for (let i = 0; i < 4; i += 1) {
      await act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
      await act(async () => receive({ type: 'lease', requestId }));
    }
    expect(realtime.send.mock.calls.some(([m]) => m.type === 'close')).toBe(false);

    // Returning to the tab starts the peer cleanly instead of showing expired.
    hidden.mockReturnValue(false);
    await act(async () => document.dispatchEvent(new Event('visibilitychange')));
    expect(createPeer).toHaveBeenCalledOnce();
    expect(container.querySelector('video')?.className).not.toContain('hidden');
  } finally {
    await act(async () => root.unmount());
    useGatewayRealtimeStore.setState({ connectionState: 'disconnected' });
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('offers a retry when the Gateway does not acknowledge the request', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.useFakeTimers();
  useGatewayRealtimeStore.setState({ connectionState: 'connected' });
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<BrowserPreviewPanel conversationId="conversation" />));
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(container.textContent).toMatch(/未响应|did not respond/);
    expect(container.querySelector('button')?.disabled).toBe(false);
    expect(realtime.send.mock.calls.map(([message]) => message.type)).toEqual(['view', 'close']);
  } finally {
    await act(async () => root.unmount());
    useGatewayRealtimeStore.setState({ connectionState: 'disconnected' });
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('keeps showing the last snapshot while probing video recovery and resumes congestion upgrade afterward', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  let framesDecoded = 0;
  let connectionState = 'connecting';
  const close = vi.fn();
  const createPeer = vi.fn(function () {
    return {
      get connectionState() { return connectionState; },
      signalingState: 'stable',
      remoteDescription: null,
      addTransceiver: () => ({}),
      createOffer: async () => ({ type: 'offer', sdp: 'test' }),
      setLocalDescription: async () => {},
      localDescription: { sdp: 'test' },
      getStats: async () => new Map([
        ['video', { type: 'inbound-rtp', kind: 'video', framesDecoded, freezeCount: 0, packetsReceived: 50, packetsLost: 0 }],
        ['transport', { type: 'transport', selectedCandidatePairId: 'pair' }],
        ['pair', { currentRoundTripTime: 0.02 }],
      ]),
      close,
    };
  });
  vi.stubGlobal('RTCPeerConnection', createPeer);
  vi.stubGlobal('RTCRtpReceiver', {});
  const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:frame-1');
  const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(new Uint8Array([0xff, 0xd8, 1, 0xff, 0xd9]), {
    status: 200,
    headers: { 'Content-Type': 'image/jpeg', 'X-Xopc-Preview-Frame': '1' },
  }));
  useGatewayRealtimeStore.setState({ connectionState: 'connected' });
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    await act(async () => root.render(<BrowserPreviewPanel conversationId="conversation" />));
    const { requestId } = realtime.send.mock.calls[0][0];
    const receive = realtime.listen.mock.calls[0][0];
    await act(async () => receive({ type: 'waiting', requestId, origin: 'https://example.org' }));
    await act(async () => receive({ type: 'accepted', requestId }));

    // Initial 5s media deadline falls back to snapshot before `playing` ever fired.
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(realtime.send).toHaveBeenCalledWith({ type: 'quality', requestId, quality: 'snapshot' });
    await act(async () => receive({ type: 'quality', requestId, quality: 'snapshot', snapshotToken: 'tok-1' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(container.querySelector('img')?.getAttribute('src')).toBe('blob:frame-1');

    // Keep lease alive while waiting for 15s recovery probe.
    connectionState = 'connected';
    for (let i = 0; i < 5; i += 1) {
      await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
      await act(async () => receive({ type: 'lease', requestId }));
    }
    expect(realtime.send).toHaveBeenCalledWith({ type: 'quality', requestId, quality: 'low' });
    // Snapshot remains visible while probing before the first video frame arrives.
    expect(container.querySelector('img')?.getAttribute('src')).toBe('blob:frame-1');
    revokeObjectURL.mockClear();

    // First decoded frame arrives -> switches to ready video, clears snapshot, and marks playing=true.
    framesDecoded = 5;
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(container.querySelector('img')).toBeNull();
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:frame-1');

    // 10 healthy samples upgrade from low back to normal (proves playing=true was set).
    for (let i = 0; i < 10; i += 1) {
      framesDecoded += 10;
      await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
      if (i % 3 === 2) await act(async () => receive({ type: 'lease', requestId }));
    }
    expect(realtime.send).toHaveBeenCalledWith({ type: 'quality', requestId, quality: 'normal' });
  } finally {
    await act(async () => root.unmount());
    useGatewayRealtimeStore.setState({ connectionState: 'disconnected' });
    createObjectURL.mockRestore();
    revokeObjectURL.mockRestore();
    fetchSpy.mockRestore();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
