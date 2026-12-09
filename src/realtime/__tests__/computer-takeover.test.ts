import { randomUUID } from 'node:crypto';

import { COMPUTER_TAKEOVER_LEASE_MS, type ComputerTakeoverServerMessage } from '@xopcai/realtime-protocol';
import { describe, expect, it, vi } from 'vitest';

import { ComputerTakeoverRuntime } from '../computer-takeover.js';

function fixture() {
  const conversationId = randomUUID();
  const requestId = randomUUID();
  const targetReference = randomUUID();
  const assistanceId = randomUUID();
  const resumeInputId = randomUUID();
  const target = { runId: 'run', endpointId: 'mac', connectionId: 'desktop' };
  const begin = vi.fn(() => ({ id: assistanceId }));
  const resume = vi.fn(() => resumeInputId);
  const cancel = vi.fn();
  let suspended: 'pending' | 'suspended' | 'ended' = 'pending';
  let now = 0;
  const runtime = new ComputerTakeoverRuntime({
    getTarget: (id, device) => id === conversationId && device === 'phone' ? target : undefined,
    begin, resume, cancel, suspended: () => suspended,
  }, () => now);
  const desktop = { role: 'desktop' as const, endpointId: target.endpointId, connectionId: target.connectionId,
    active: () => true, send: vi.fn<(message: ComputerTakeoverServerMessage) => void>() };
  const viewer = { role: 'viewer' as const, deviceId: 'phone', name: 'Harmony', connectionId: 'viewer',
    active: () => true, send: vi.fn<(message: ComputerTakeoverServerMessage) => void>() };
  const untrusted = { ...viewer, deviceId: 'other', connectionId: 'other', send: vi.fn() };
  runtime.register(desktop);
  const closeViewer = runtime.register(viewer);
  runtime.register(untrusted);
  const request = { type: 'request' as const, requestId, conversationId };
  const authorized = { type: 'authorized' as const, requestId, computerSessionId: randomUUID(), targetReference };
  const offer = { type: 'signal' as const, requestId, signal: { type: 'offer' as const, sdp: 'offer' } };
  const answer = { type: 'signal' as const, requestId, signal: { type: 'answer' as const, sdp: 'answer' } };
  function connect(): void {
    runtime.receive(viewer, request);
    runtime.receive(desktop, authorized);
    runtime.receive(viewer, offer);
    runtime.receive(desktop, answer);
    runtime.receive(viewer, { type: 'ready', requestId });
  }
  return { runtime, begin, resume, cancel, request, authorized, offer, answer, desktop, viewer, untrusted, closeViewer, connect,
    requestId, conversationId, targetReference, assistanceId, resumeInputId, setSuspended: () => { suspended = 'suspended'; },
    advance: (ms: number) => { now += ms; runtime.sweep(); } };
}

describe('Computer Takeover Realtime', () => {
  it('relays signaling to the exact peers and resumes once after confirmed desktop release', () => {
    const f = fixture();
    const activate = { type: 'activate', requestId: f.requestId };
    const handback = { type: 'return' as const, requestId: f.requestId };
    f.runtime.receive(f.untrusted, f.request);
    expect(f.untrusted.send).toHaveBeenCalledWith({ type: 'closed', requestId: f.requestId, reason: 'unavailable' });
    f.runtime.receive(f.viewer, f.request);
    f.runtime.receive(f.viewer, f.authorized);
    expect(f.begin).not.toHaveBeenCalled();
    f.runtime.receive(f.desktop, f.authorized);
    expect(f.begin).toHaveBeenCalledWith(expect.objectContaining({ deviceId: f.viewer.deviceId, targetReference: f.targetReference }));
    f.runtime.receive(f.untrusted, f.offer);
    expect(f.desktop.send).not.toHaveBeenCalledWith(f.offer);
    f.runtime.receive(f.viewer, f.offer);
    expect(f.desktop.send).toHaveBeenCalledWith(f.offer);
    f.runtime.receive(f.desktop, f.answer);
    expect(f.viewer.send).toHaveBeenCalledWith(f.answer);
    f.runtime.receive(f.viewer, { type: 'ready', requestId: f.requestId });
    f.runtime.receive(f.viewer, handback);
    expect(f.viewer.send).not.toHaveBeenCalledWith(activate);
    expect(f.resume).not.toHaveBeenCalled();
    f.setSuspended();
    f.runtime.sweep();
    expect(f.desktop.send).toHaveBeenCalledWith(activate);
    f.runtime.receive(f.viewer, handback);
    expect(f.desktop.send).toHaveBeenCalledWith({ type: 'release', requestId: f.requestId });
    f.runtime.receive(f.viewer, { type: 'released', requestId: f.requestId });
    expect(f.resume).not.toHaveBeenCalled();
    f.runtime.receive(f.desktop, { type: 'released', requestId: f.requestId });
    f.runtime.receive(f.viewer, handback);
    expect(f.resume).toHaveBeenCalledExactlyOnceWith({ conversationId: f.conversationId, assistanceId: f.assistanceId,
      deviceId: f.viewer.deviceId, desktopConnectionId: f.desktop.connectionId, targetReference: f.targetReference });
    expect(f.cancel).not.toHaveBeenCalled();
    expect(f.viewer.send).toHaveBeenLastCalledWith({ type: 'resumed', requestId: f.requestId, resumeInputId: f.resumeInputId });
  });

  it.each(['disconnect', 'expiry'] as const)('releases the host without resuming on %s', (event) => {
    const f = fixture();
    f.setSuspended();
    f.connect();
    if (event === 'disconnect') f.closeViewer();
    else f.advance(COMPUTER_TAKEOVER_LEASE_MS + 1);
    const reason = event === 'disconnect' ? 'ended' : 'expired';
    expect(f.desktop.send).toHaveBeenLastCalledWith({ type: 'closed', requestId: f.requestId, reason });
    expect(f.cancel).toHaveBeenCalledExactlyOnceWith({ conversationId: f.conversationId, assistanceId: f.assistanceId, reason });
    f.runtime.receive(f.desktop, { type: 'released', requestId: f.requestId });
    expect(f.resume).not.toHaveBeenCalled();
  });

  it('pushes availability updates, activates immediately on notifySuspended, and relays active-phase ICE restarts', () => {
    const f = fixture();
    const inspectId = randomUUID();
    f.runtime.receive(f.viewer, { type: 'inspect', requestId: inspectId, conversationId: f.conversationId });
    f.viewer.send.mockClear();
    f.runtime.notifyAvailability(f.conversationId);
    expect(f.viewer.send).toHaveBeenCalledWith({
      type: 'availability',
      requestId: inspectId,
      conversationId: f.conversationId,
      available: true,
    });

    f.connect();
    expect(f.desktop.send).not.toHaveBeenCalledWith({ type: 'activate', requestId: f.requestId });
    f.setSuspended();
    f.runtime.notifySuspended(f.conversationId);
    expect(f.desktop.send).toHaveBeenCalledWith({ type: 'activate', requestId: f.requestId });

    const restartOffer = { type: 'signal' as const, requestId: f.requestId, signal: { type: 'offer' as const, sdp: 'restart-offer' } };
    const restartAnswer = { type: 'signal' as const, requestId: f.requestId, signal: { type: 'answer' as const, sdp: 'restart-answer' } };
    f.runtime.receive(f.viewer, restartOffer);
    expect(f.desktop.send).toHaveBeenCalledWith(restartOffer);
    f.runtime.receive(f.desktop, restartAnswer);
    expect(f.viewer.send).toHaveBeenCalledWith(restartAnswer);
  });
});
