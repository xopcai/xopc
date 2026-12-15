import { createHash } from 'node:crypto';

import {
  COMPUTER_TAKEOVER_LEASE_MS,
  type ComputerTakeoverClientMessage,
  type ComputerTakeoverServerMessage,
} from '@xopcai/realtime-protocol';

import type { ComputerAssistanceBinding } from '../computer/assistance.js';
import { browserPreviewIce } from './browser-preview-ice.js';

type Peer = { connectionId: string; active: () => boolean; send: (message: ComputerTakeoverServerMessage) => void };
type Viewer = Peer & { role: 'viewer'; deviceId: string; name: string };
type Desktop = Peer & { role: 'desktop'; endpointId: string; supportsViewerKey?: boolean };
export type ComputerTakeoverPeer = Viewer | Desktop;

type RequestedTarget = { runId: string; endpointId: string; connectionId: string };
type Handoff = {
  requestId: string;
  conversationId: string;
  target: RequestedTarget;
  desktop: Desktop;
  viewer: Viewer;
  expiresAt: number;
  hardDeadline: number;
  phase: 'requested' | 'accepted' | 'offered' | 'answered' | 'ready' | 'active' | 'releasing';
  assistance?: { id: string; targetReference: string };
};
type CloseReason = Extract<ComputerTakeoverServerMessage, { type: 'closed' }>['reason'];

export class ComputerTakeoverRuntime {
  private readonly desktops = new Map<string, Desktop>();
  private readonly sessions = new Map<string, Handoff>();
  private readonly returned = new Map<string, { peer: Viewer; resumeInputId: string; expiresAt: number }>();
  private readonly observed = new Map<Viewer, Map<string, string>>();

  constructor(private readonly deps: {
    getTarget(conversationId: string, deviceId: string): RequestedTarget | undefined;
    begin(binding: ComputerAssistanceBinding): { id: string };
    suspended(session: { conversationId: string; runId: string; assistanceId: string }): 'pending' | 'suspended' | 'ended';
    resume(input: { conversationId: string; assistanceId: string; deviceId: string; desktopConnectionId: string; targetReference: string }): string;
    cancel?(input: { conversationId: string; assistanceId: string; reason: CloseReason }): void;
    onWaitingForSuspension?(conversationId: string, runId: string): void;
  }, private readonly now = Date.now) {}

  register(peer: ComputerTakeoverPeer): () => void {
    if (peer.role === 'desktop') this.desktops.set(peer.endpointId, peer);
    return () => {
      if (peer.role === 'desktop' && this.desktops.get(peer.endpointId) === peer) this.desktops.delete(peer.endpointId);
      if (peer.role === 'viewer') this.observed.delete(peer);
      for (const session of this.sessions.values()) {
        if (session.viewer === peer || session.desktop === peer) this.close(session, 'ended');
      }
    };
  }

  notifyAvailability(conversationId: string): void {
    for (const [viewer, conversations] of this.observed) {
      if (!viewer.active()) {
        this.observed.delete(viewer);
        continue;
      }
      const requestId = conversations.get(conversationId);
      if (!requestId) continue;
      viewer.send({
        type: 'availability',
        requestId,
        conversationId,
        available: Boolean(this.source(conversationId, viewer)),
      });
    }
  }

  notifySuspended(conversationId: string): void {
    for (const session of this.sessions.values()) {
      if (session.conversationId === conversationId && session.phase === 'ready' && this.valid(session)) {
        this.activate(session);
      }
    }
  }

  receive(peer: ComputerTakeoverPeer, message: ComputerTakeoverClientMessage): void {
    if (!peer.active()) return;
    const { requestId } = message;
    if (message.type === 'inspect') {
      if (peer.role === 'viewer') {
        let map = this.observed.get(peer);
        if (!map) {
          map = new Map();
          this.observed.set(peer, map);
        }
        map.set(message.conversationId, requestId);
        if (map.size > 16) {
          const oldest = map.keys().next().value;
          if (oldest !== undefined) map.delete(oldest);
        }
        peer.send({ type: 'availability', requestId, conversationId: message.conversationId,
          available: Boolean(this.source(message.conversationId, peer)) });
      }
      return;
    }
    if (message.type === 'request') {
      if (peer.role === 'viewer') this.request(peer, requestId, message.conversationId);
      return;
    }
    const session = this.sessions.get(requestId);
    if (!session) {
      const returned = this.returned.get(requestId);
      if (message.type === 'return' && returned?.peer === peer && returned.expiresAt > this.now()) {
        peer.send({ type: 'resumed', requestId, resumeInputId: returned.resumeInputId });
      }
      return;
    }
    if (session.desktop !== peer && session.viewer !== peer) return;
    if (!this.valid(session)) { this.close(session, 'expired'); return; }

    if (message.type === 'close') {
      this.close(session, session.phase === 'requested' && peer === session.desktop ? 'denied' : 'ended');
    } else if (message.type === 'authorized' && peer === session.desktop && session.phase === 'requested') {
      this.authorize(session, message.computerSessionId, message.targetReference);
    } else if (message.type === 'signal') {
      const signal = message.signal;
      const canRenegotiate = session.phase === 'answered' || session.phase === 'ready' || session.phase === 'active';
      if (signal.type === 'offer' && peer === session.viewer && (session.phase === 'accepted' || canRenegotiate)) {
        if (session.phase === 'accepted') session.phase = 'offered';
      } else if (signal.type === 'answer' && peer === session.desktop && (session.phase === 'offered' || canRenegotiate)) {
        if (session.phase === 'offered') session.phase = 'answered';
      } else if (signal.type !== 'candidate' || ['requested', 'accepted', 'releasing'].includes(session.phase)) return;
      (peer === session.viewer ? session.desktop : session.viewer).send({ type: 'signal', requestId, signal });
    } else if (message.type === 'ready' && peer === session.viewer && session.phase === 'answered') {
      session.phase = 'ready';
      if (this.suspension(session) === 'pending') {
        session.expiresAt = Math.min(this.now() + 90_000, session.hardDeadline);
        this.deps.onWaitingForSuspension?.(session.conversationId, session.target.runId);
      }
      this.activate(session);
    } else if (message.type === 'renew' && peer === session.viewer && session.phase === 'active') {
      session.expiresAt = Math.min(this.now() + COMPUTER_TAKEOVER_LEASE_MS, session.hardDeadline);
      session.desktop.send({ type: 'lease', requestId });
    } else if (message.type === 'return' && peer === session.viewer && session.phase === 'active') {
      session.phase = 'releasing';
      session.expiresAt = Math.min(this.now() + COMPUTER_TAKEOVER_LEASE_MS, session.hardDeadline);
      session.desktop.send({ type: 'release', requestId });
    } else if (message.type === 'released' && peer === session.desktop && session.phase === 'releasing' && session.assistance) {
      try {
        const resumeInputId = this.deps.resume({ conversationId: session.conversationId, assistanceId: session.assistance.id,
          targetReference: session.assistance.targetReference, desktopConnectionId: peer.connectionId, deviceId: session.viewer.deviceId });
        this.sessions.delete(requestId);
        this.returned.set(requestId, { peer: session.viewer, resumeInputId, expiresAt: this.now() + 60_000 });
        session.viewer.send({ type: 'resumed', requestId, resumeInputId });
      } catch {
        this.close(session, 'ended');
      }
    }
  }

  sweep(): void {
    for (const session of this.sessions.values()) {
      if (!this.valid(session)) this.close(session, 'expired');
      else if (session.phase === 'ready') this.activate(session);
    }
    for (const [requestId, record] of this.returned) {
      if (record.expiresAt <= this.now() || !record.peer.active()) this.returned.delete(requestId);
    }
  }

  private request(viewer: Viewer, requestId: string, conversationId: string): void {
    this.sweep();
    const source = this.source(conversationId, viewer);
    if (!source) {
      viewer.send({ type: 'closed', requestId, reason: 'unavailable' });
      return;
    }
    const { target, desktop } = source;
    if (this.sessions.has(requestId) || this.returned.has(requestId)
      || [...this.sessions.values()].some(session => session.desktop === desktop || session.viewer === viewer || session.conversationId === conversationId)
      || this.sessions.size >= 32 || this.returned.size >= 128) {
      viewer.send({ type: 'closed', requestId, reason: 'busy' });
      return;
    }
    const now = this.now();
    this.sessions.set(requestId, { requestId, conversationId, target, desktop, viewer, phase: 'requested', expiresAt: now + 60_000, hardDeadline: now + 300_000 });
    viewer.send({ type: 'waiting', requestId });
    // Scope the opaque device binding to this conversation. Display names are not identities.
    desktop.send({ type: 'requested', requestId, conversationId, runId: target.runId, viewer: viewer.name,
      ...(desktop.supportsViewerKey ? { viewerKey: createHash('sha256').update(conversationId).update(viewer.deviceId).digest('hex') } : {}),
    });
  }

  private source(conversationId: string, viewer: Viewer): { target: RequestedTarget; desktop: Desktop } | undefined {
    const target = this.deps.getTarget(conversationId, viewer.deviceId);
    const desktop = target && this.desktops.get(target.endpointId);
    if (target && desktop?.connectionId === target.connectionId && desktop.active()) return { target, desktop };
  }

  private authorize(session: Handoff, computerSessionId: string, targetReference: string): void {
    const { requestId, target, conversationId } = session;
    const current = this.deps.getTarget(conversationId, session.viewer.deviceId);
    if (current?.runId !== target.runId || current.connectionId !== target.connectionId || current.endpointId !== target.endpointId) {
      this.close(session, 'ended');
      return;
    }
    try {
      const { id } = this.deps.begin({ conversationId, computerSessionId, targetReference, originRunId: target.runId,
        desktopConnectionId: target.connectionId, deviceId: session.viewer.deviceId });
      session.assistance = { id, targetReference };
      session.phase = 'accepted';
      session.expiresAt = this.now() + 45_000;
      session.desktop.send({ type: 'accepted', requestId, ice: browserPreviewIce() });
      session.viewer.send({ type: 'accepted', requestId, ice: browserPreviewIce() });
    } catch {
      this.close(session, 'ended');
    }
  }

  private suspension(session: Handoff): 'pending' | 'suspended' | 'ended' {
    return session.assistance ? this.deps.suspended({ conversationId: session.conversationId,
      runId: session.target.runId, assistanceId: session.assistance.id }) : 'pending';
  }

  private activate(session: Handoff): void {
    if (this.suspension(session) !== 'suspended') return;
    session.phase = 'active';
    session.expiresAt = Math.min(this.now() + COMPUTER_TAKEOVER_LEASE_MS, session.hardDeadline);
    const activate = { type: 'activate', requestId: session.requestId } as const;
    session.desktop.send(activate);
    session.viewer.send(activate);
  }

  private valid(session: Handoff): boolean {
    return this.now() < session.expiresAt && this.now() < session.hardDeadline && session.desktop.active() && session.viewer.active()
      && this.desktops.get(session.target.endpointId) === session.desktop && this.suspension(session) !== 'ended';
  }

  private close(session: Handoff, reason: CloseReason): void {
    this.sessions.delete(session.requestId);
    if (session.assistance) {
      try {
        this.deps.cancel?.({ conversationId: session.conversationId, assistanceId: session.assistance.id, reason });
      } catch {
        // Always deliver the terminal closed frame even if cleanup fails.
      }
    }
    const message = { type: 'closed', requestId: session.requestId, reason } as const;
    session.desktop.send(message);
    session.viewer.send(message);
  }
}
