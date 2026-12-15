import { dialog, type BrowserWindow } from 'electron';
import {
  COMPUTER_TAKEOVER_LEASE_MS,
  computerTakeoverInputSchema,
  type BrowserPreviewSignal,
  type ComputerTakeoverClientMessage,
  type ComputerTakeoverServerMessage,
} from '@xopcai/realtime-protocol';

import type { ComputerBroker, ComputerTakeoverReservation } from '../../src/computer/broker.js';
import { createLogger } from '../../src/utils/logger.js';
import type { NativeHcuDriver } from './native-hcu-driver.js';
import { startComputerTakeoverMedia, type ComputerTakeoverMedia } from './takeover-media.js';

const log = createLogger('ComputerTakeover');

type Send = (message: ComputerTakeoverClientMessage) => void;
type Pending = {
  id: string;
  send: Send;
  controller: AbortController;
  reservation?: ComputerTakeoverReservation;
  media?: ComputerTakeoverMedia;
  signals: BrowserPreviewSignal[];
  accepted: boolean;
  aligned: boolean;
  channelOpen: boolean;
  activatePending: boolean;
  focusing?: boolean;
  active: boolean;
  finishing: boolean;
  timer?: ReturnType<typeof setTimeout>;
  sequence: number;
  inputDone?: Promise<boolean>;
  lastClickAt: number;
  lastClickError?: string;
};

const PREAUTH_TTL_MS = 10 * 60_000;

export class ComputerTakeoverHost {
  private session?: Pending;
  private preAuth?: { conversationId: string; viewerKey: string; appId: string; windowId: string; processIdentity: string; expiresAt: number };

  constructor(private readonly input: {
    broker: ComputerBroker;
    driver: NativeHcuDriver;
    window(): BrowserWindow | null;
    available(): boolean;
    language(): string;
  }) {}

  receive(message: ComputerTakeoverServerMessage, send: Send): void {
    if (message.type === 'requested') {
      void this.request(message, send);
      return;
    }
    const session = this.session;
    if (!session || session.id !== message.requestId) return;
    if (session.finishing) {
      if (message.type === 'closed') session.controller.abort();
      return;
    }
    if (message.type === 'accepted' && session.reservation && !session.accepted) {
      session.accepted = true;
      void this.startMedia(session, session.reservation, message.ice);
    } else if (message.type === 'signal' && session.accepted) {
      if (session.media) session.media.signal(message.signal);
      else if (session.signals.length < 64) session.signals.push(message.signal);
      else void this.finish(session, false, true);
    } else if (message.type === 'activate' && session.reservation) {
      if (session.channelOpen && session.aligned) this.activate(session);
      else session.activatePending = true;
    } else if (message.type === 'lease') {
      this.armLease(session);
    } else if (message.type === 'release') {
      void this.finish(session, true, true);
    } else if (message.type === 'closed') {
      void this.finish(session, false, false);
    }
  }

  close(notify = true): void {
    this.preAuth = undefined;
    if (this.session) void this.finish(this.session, false, notify);
  }

  private async request(message: Extract<ComputerTakeoverServerMessage, { type: 'requested' }>, send: Send): Promise<void> {
    const id = message.requestId;
    const authority = this.input.broker.previewAuthority();
    const window = this.input.window();
    if (this.session || !authority?.target || authority.conversationId !== message.conversationId || authority.runId !== message.runId
      || !window || window.isDestroyed() || !this.input.available()) {
      try { send({ type: 'close', requestId: id }); } catch { /* Connection already closed. */ }
      return;
    }
    const session: Pending = { id, send, controller: new AbortController(), signals: [], accepted: false, aligned: false,
      channelOpen: false, activatePending: false, active: false, finishing: false, sequence: 0, lastClickAt: 0 };
    this.session = session;
    const zh = this.input.language().startsWith('zh');
    try {
      const preAuthorized = this.preAuth
        && this.preAuth.expiresAt > Date.now()
        && this.preAuth.conversationId === message.conversationId
        && this.preAuth.viewerKey === message.viewerKey
        && this.preAuth.appId === authority.target.appId
        && this.preAuth.processIdentity === authority.target.processIdentity
        && this.preAuth.windowId === authority.target.windowId;
      if (!preAuthorized) {
        const answer = await dialog.showMessageBox(window, { type: 'question',
          title: zh ? '允许手机接管窗口？' : 'Allow the phone to control this window?',
          message: zh ? `允许「${message.viewer}」查看并操作「${authority.appName}」当前窗口？`
            : `Allow ${message.viewer} to view and control the current ${authority.appName} window?`,
          buttons: zh ? ['取消', '允许本次', ...(message.viewerKey ? ['允许 10 分钟'] : [])]
            : ['Cancel', 'Allow once', ...(message.viewerKey ? ['Allow for 10 min'] : [])],
          defaultId: 0, cancelId: 0, noLink: true, signal: session.controller.signal });
        if ((answer.response !== 1 && answer.response !== 2) || !this.input.available() || session.controller.signal.aborted) {
          await this.finish(session, false, true);
          return;
        }
        if (answer.response === 2 && message.viewerKey) {
          this.preAuth = {
            conversationId: message.conversationId,
            viewerKey: message.viewerKey,
            appId: authority.target.appId,
            windowId: authority.target.windowId,
            processIdentity: authority.target.processIdentity,
            expiresAt: Date.now() + PREAUTH_TTL_MS,
          };
        }
      }
      const reservation = await this.input.broker.reserveTakeover(authority, session.controller.signal);
      if (session.controller.signal.aborted) { await reservation.release(); return; }
      session.reservation = reservation;
      reservation.signal.addEventListener('abort', () => { void this.finish(session, false, true); }, { once: true });
      await this.input.driver.prepareTakeoverWindow(reservation.target, session.controller.signal);
      await reservation.validateTarget();
      session.controller.signal.throwIfAborted();
      send({ type: 'authorized', requestId: id, computerSessionId: authority.computerSessionId, targetReference: reservation.targetReference });
    } catch {
      await this.finish(session, false, true);
    }
  }

  private activate(session: Pending): void {
    if (!session.reservation || !session.channelOpen || !session.aligned || session.active || session.focusing || session.finishing) return;
    session.activatePending = false;
    session.focusing = true;
    this.armLease(session);
    void this.input.driver.focusTakeoverWindow(session.reservation.target, session.controller.signal).then(() => {
      if (!session.finishing && !session.controller.signal.aborted && session.aligned && session.channelOpen && this.input.available()) {
        session.active = true;
        session.media?.sendControl(JSON.stringify({ type: 'active', requestId: session.id }));
      } else {
        void this.finish(session, false, true);
      }
    }).catch(() => {
      void this.finish(session, false, true);
    });
  }

  private armLease(session: Pending): void {
    clearTimeout(session.timer);
    session.timer = setTimeout(() => { void this.finish(session, false, true); }, COMPUTER_TAKEOVER_LEASE_MS).unref();
  }

  private async startMedia(session: Pending, reservation: ComputerTakeoverReservation,
    ice: Extract<ComputerTakeoverServerMessage, { type: 'accepted' }>['ice']): Promise<void> {
    try {
      const media = await startComputerTakeoverMedia({ windowId: reservation.target.windowId, ice, signal: session.controller.signal,
        validateTarget: () => reservation.validateTarget(),
        onCaptureSize: (width, height) => {
          const target = reservation.target;
          session.aligned = Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
            && Math.abs(width / height / (target.width / target.height) - 1) <= 0.03;
          if (!session.aligned && session.channelOpen) void this.finish(session, false, true);
        },
        onSignal: signal => {
          try { session.send({ type: 'signal', requestId: session.id, signal }); }
          catch { void this.finish(session, false, false); }
        },
        onConnection: open => {
          session.channelOpen = open;
          if (!open || !session.aligned) void this.finish(session, false, true);
          else if (session.activatePending) this.activate(session);
        },
        onFailure: () => { void this.finish(session, false, true); },
        onControl: text => { void this.click(session, reservation, text); },
      });
      if (session.finishing) { media.close(); return; }
      session.media = media;
      for (const signal of session.signals.splice(0)) media.signal(signal);
    } catch {
      await this.finish(session, false, true);
    }
  }

  private async click(session: Pending, reservation: ComputerTakeoverReservation, text: string): Promise<void> {
    if (session.finishing || !session.active || !session.aligned || !session.channelOpen || !this.input.available() || reservation.signal.aborted) return;
    let command: unknown;
    try { command = JSON.parse(text); } catch { return; }
    const parsed = computerTakeoverInputSchema.safeParse(command);
    if (!parsed.success || parsed.data.requestId !== session.id || parsed.data.seq <= session.sequence) return;
    session.sequence = parsed.data.seq;
    const reply = (ok: boolean) => session.media?.sendControl(JSON.stringify({ type: 'ack', seq: parsed.data.seq, ok }));
    const minIntervalMs = parsed.data.type === 'scroll' ? 20 : 25;
    if (session.inputDone || performance.now() - session.lastClickAt < minIntervalMs) { reply(false); return; }
    let complete!: (ok: boolean) => void;
    session.inputDone = new Promise<boolean>(resolve => { complete = resolve; });
    session.lastClickAt = performance.now();
    try {
      if (typeof this.input.driver.dispatchTakeoverInput === 'function') {
        await this.input.driver.dispatchTakeoverInput(reservation.target, parsed.data, session.controller.signal);
      } else if (parsed.data.type === 'click') {
        await this.input.driver.clickTakeoverWindow(reservation.target, parsed.data, session.controller.signal);
      } else {
        throw new Error('COMPUTER_INVALID_INPUT');
      }
      complete(true);
      reply(true);
    } catch (error) {
      complete(false);
      const code = error instanceof Error && /^COMPUTER_[A-Z_]+$/.test(error.message)
        ? error.message : 'COMPUTER_NATIVE_ACTION_FAILED';
      if (session.lastClickError !== code) {
        session.lastClickError = code;
        log.warn({ requestId: session.id, code, inputType: parsed.data.type }, `Desktop takeover input refused (${code})`);
      }
      reply(false);
    } finally {
      session.inputDone = undefined;
    }
  }

  private async finish(session: Pending, returnToAgent: boolean, notify: boolean): Promise<void> {
    if (session.finishing) {
      if (!returnToAgent) session.controller.abort();
      return;
    }
    session.finishing = true;
    clearTimeout(session.timer);
    session.media?.close();
    // Drain a single accepted input before handback. A timeout or rejection cannot authorize resume.
    if (returnToAgent && session.inputDone) {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        returnToAgent = await Promise.race([session.inputDone, new Promise<false>(resolve => {
          timeout = setTimeout(() => resolve(false), 2000);
        })]);
      } finally {
        clearTimeout(timeout);
      }
    }
    if (session.controller.signal.aborted) returnToAgent = false;
    session.controller.abort();
    let released = false;
    try {
      if (returnToAgent && (!session.active || !session.aligned || !this.input.available())) returnToAgent = false;
      if (returnToAgent && session.reservation) await session.reservation.validateTarget();
      await session.reservation?.release(returnToAgent);
      released = Boolean(session.reservation && returnToAgent);
    } catch {
      await session.reservation?.release().catch(() => {});
    } finally {
      if (this.session === session) this.session = undefined;
      if (notify) {
        try { session.send({ type: released ? 'released' : 'close', requestId: session.id }); }
        catch { /* Connection already closed. */ }
      }
    }
  }
}
