import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

import WebSocket from 'ws';

import type { ChannelConnectionIssue } from '@xopcai/xopc/channels/channel-domain.js';
import { createLogger } from '@xopcai/xopc/utils/logger.js';

import type { ResolvedSlackAccount } from '../state/accounts.js';
import { isValidSlackId } from '../state/targets.js';
import {
  authenticateSlackToken,
  extractAppIdFromAppToken,
  formatSlackIdentityKey,
  openSlackSocketUrl,
  SlackConnectionRejectedError,
  type SlackAuthIdentity,
} from './client.js';

const log = createLogger('SlackSocketMonitor');

const SOCKET_PONG_INTERVAL_MS = 15_000;
const HELLO_TIMEOUT_MS = 8_000;
const MAX_CONCURRENT_FRAMES = 128;

export interface SlackSocketEnvelope {
  envelopeId: string;
  type: 'events_api' | 'interactive' | 'slash_commands';
  payload: Record<string, unknown>;
  acceptsResponsePayload?: boolean;
  appId: string;
  identity: SlackAuthIdentity;
}

export interface SlackSocketMonitorCallbacks {
  onIdentity: (identity: SlackAuthIdentity, appId: string) => void;
  onOnline: (online: boolean) => void;
  onFailure: (message: string, issue?: ChannelConnectionIssue) => void;
  /**
   * Synchronous/fast-path hook invoked BEFORE acking `envelope_id`, e.g. to durably
   * persist the envelope or compute an immediate `slash_commands` ack payload.
   * Must complete well under Slack's 3-second Socket Mode ACK deadline.
   */
  admitPrivate?: (envelope: SlackSocketEnvelope) => boolean;
  onEnvelopeFastAck?: (envelope: SlackSocketEnvelope) => Record<string, unknown> | void;
  /**
   * Asynchronous processor invoked AFTER `envelope_id` has been acknowledged so heavy
   * work (media downloads, history fetches, LLM turns) never breaches Slack's 3s window.
   */
  onEnvelope: (envelope: SlackSocketEnvelope) => Promise<void>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export async function runSlackSocketMonitor(params: {
  getAccount: () => ResolvedSlackAccount;
  signal: AbortSignal;
  callbacks: SlackSocketMonitorCallbacks;
}): Promise<void> {
  const { getAccount, signal, callbacks } = params;
  let failures = 0;
  let outageStartedAt: number | undefined;
  let cachedIdentity: SlackAuthIdentity | undefined;

  while (!signal.aborted) {
    const account = getAccount();
    const authToken = account.postAs === 'user' ? account.userToken : account.botToken;
    const appToken = account.appToken;

    if (!authToken || !appToken) {
      callbacks.onFailure('Slack Socket Mode requires both bot/user token and app token', 'credentials_rejected');
      return;
    }

    let socket: WebSocket | undefined;
    let heartbeat: NodeJS.Timeout | undefined;
    let connected = false;
    const startedAt = Date.now();
    const abortHandler = () => socket?.terminate();

    try {
      const identity = (cachedIdentity ??= await authenticateSlackToken(authToken, {
        postAs: account.postAs,
        signal,
        proxyUrl: account.proxy,
      }));
      if (account.credentialIdentity && account.credentialIdentity !== formatSlackIdentityKey(identity)) {
        throw new SlackConnectionRejectedError(
          'connection_rejected',
          'Slack workspace or bot identity changed; reconfigure the channel',
        );
      }

      const endpoint = await openSlackSocketUrl(appToken, {
        signal,
        proxyUrl: account.proxy,
      });
      signal.throwIfAborted();

      const expectedTokenAppId = extractAppIdFromAppToken(appToken);
      let appId = '';
      let resolveHello: (() => void) | undefined;
      let rejectHello: ((err: Error) => void) | undefined;

      const ws = new WebSocket(endpoint, {
        handshakeTimeout: 10_000,
        maxPayload: 4 * 1024 * 1024,
        perMessageDeflate: false,
      });
      socket = ws;
      signal.addEventListener('abort', abortHandler, { once: true });

      const closed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
      ws.on('error', (err) => {
        log.warn({ accountId: account.accountId, err }, `Slack Socket Mode error: ${err.message}`);
        ws.terminate();
      });

      let inFlight = 0;
      ws.on('message', (data) => {
        if (signal.aborted || ws.readyState !== WebSocket.OPEN) return;
        let raw: unknown;
        try {
          raw = JSON.parse(data.toString());
        } catch {
          return;
        }
        const frame = asRecord(raw);
        const frameType = asString(frame.type);

        if (frameType === 'hello') {
          const helloAppId = asString(asRecord(frame.connection_info).app_id);
          if (!isValidSlackId(helloAppId) || (appId && appId !== helloAppId)) {
            const err = new Error('Invalid Slack Socket Mode hello frame');
            rejectHello?.(err);
            ws.terminate();
            return;
          }
          if (expectedTokenAppId && expectedTokenAppId !== helloAppId) {
            const err = new SlackConnectionRejectedError(
              'connection_rejected',
              `Slack token mismatch: appToken belongs to ${expectedTokenAppId} but Socket Mode hello reported ${helloAppId}`,
            );
            rejectHello?.(err);
            ws.terminate();
            return;
          }
          appId = helloAppId;
          callbacks.onIdentity(identity, appId);
          resolveHello?.();
          return;
        }

        if (frameType === 'disconnect') {
          const reason = asString(frame.reason) || 'disconnect_requested';
          log.info({ accountId: account.accountId, reason }, `Slack requested Socket Mode refresh (${reason})`);
          ws.terminate();
          return;
        }

        const envelopeId = asString(frame.envelope_id);
        if (!envelopeId) return;

        if (
          frameType !== 'events_api' &&
          frameType !== 'interactive' &&
          frameType !== 'slash_commands'
        ) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ envelope_id: envelopeId }));
          }
          return;
        }

        const envelope: SlackSocketEnvelope = {
          envelopeId,
          type: frameType,
          payload: asRecord(frame.payload),
          acceptsResponsePayload: frame.accepts_response_payload === true,
          appId,
          identity,
        };

        try {
          if (callbacks.admitPrivate?.(envelope)) {
            if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ envelope_id: envelopeId }));
            return;
          }
        } catch {
          ws.terminate();
          return;
        }
        // Fast-path sync hook + bounded 2s ACK safety timer:
        // - Fast messages finish durable admission in milliseconds and ACK right after.
        // - Heavy messages (e.g. large media downloads) auto-ACK at 2s so Slack's 3s deadline is never breached.
        let ackPayload: Record<string, unknown> | undefined;
        try {
          const maybePayload = callbacks.onEnvelopeFastAck?.(envelope);
          if (maybePayload && typeof maybePayload === 'object') {
            ackPayload = maybePayload;
          }
        } catch (err) {
          log.warn({ accountId: account.accountId, envelopeId, err }, 'Slack fast-ack hook failed');
        }

        let acked = false;
        const sendAck = () => {
          if (acked) return;
          acked = true;
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                envelope_id: envelopeId,
                ...(ackPayload ? { payload: ackPayload } : {}),
              }),
            );
          }
        };

        // Slash commands / interactive payloads with immediate ack payload must ACK right away.
        if (ackPayload || frameType === 'slash_commands' || frameType === 'interactive') {
          sendAck();
        }

        const ackSafetyTimer = acked
          ? undefined
          : setTimeout(() => {
              sendAck();
            }, 2_000);
        ackSafetyTimer?.unref?.();

        if (inFlight >= MAX_CONCURRENT_FRAMES) {
          if (ackSafetyTimer) clearTimeout(ackSafetyTimer);
          log.warn({ accountId: account.accountId, inFlight }, 'Slack Socket Mode frame backpressure limit reached; reconnecting');
          ws.terminate();
          return;
        }

        inFlight += 1;
        void Promise.resolve()
          .then(() => callbacks.onEnvelope(envelope))
          .catch((err) => {
            log.error(
              { accountId: account.accountId, envelopeId, frameType, err },
              `Slack envelope processing failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          })
          .finally(() => {
            if (ackSafetyTimer) clearTimeout(ackSafetyTimer);
            sendAck();
            inFlight -= 1;
          });
      });

      await Promise.race([
        once(ws, 'open', { signal }),
        closed.then(() => {
          throw new Error('Slack Socket Mode closed before opening');
        }),
      ]);

      if (!appId) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            finish(new Error('Slack did not send a Socket Mode hello'));
          }, HELLO_TIMEOUT_MS);
          const onClose = () => finish(new Error('Slack closed before Socket Mode hello'));
          function finish(err?: Error) {
            clearTimeout(timer);
            ws.off('close', onClose);
            resolveHello = undefined;
            rejectHello = undefined;
            if (err) reject(err);
            else resolve();
          }
          resolveHello = () => finish();
          rejectHello = (err) => finish(err);
          ws.once('close', onClose);
          if (ws.readyState !== WebSocket.OPEN) onClose();
        });
      }

      signal.throwIfAborted();
      if (ws.readyState !== WebSocket.OPEN) {
        throw new Error('Slack Socket Mode closed during hello handshake');
      }

      connected = true;
      outageStartedAt = undefined;
      callbacks.onOnline(true);
      log.info(
        { accountId: account.accountId, teamId: identity.teamId, appId, isEnterprise: identity.isEnterpriseInstall },
        'Slack Socket Mode connected',
      );

      let alive = true;
      ws.on('pong', () => {
        alive = true;
      });
      heartbeat = setInterval(() => {
        if (!alive) {
          log.warn({ accountId: account.accountId }, 'Slack Socket Mode pong timeout (15s); reconnecting');
          ws.terminate();
          return;
        }
        alive = false;
        try {
          ws.ping();
        } catch {
          ws.terminate();
        }
      }, SOCKET_PONG_INTERVAL_MS);

      await closed;
    } catch (error) {
      if (!signal.aborted && error instanceof SlackConnectionRejectedError) {
        callbacks.onFailure(error.message, error.issue);
        return;
      }
      if (!signal.aborted) {
        const msg = error instanceof Error ? error.message : String(error);
        log.warn({ accountId: account.accountId, errorMessage: msg }, `Slack Socket Mode disconnected: ${msg}`);
      }
    } finally {
      clearInterval(heartbeat);
      signal.removeEventListener('abort', abortHandler);
      socket?.terminate();
      callbacks.onOnline(false);
    }

    if (signal.aborted) return;
    if (Date.now() - startedAt > 60_000) failures = 0;
    outageStartedAt ??= Date.now();
    if (connected || failures === 0) {
      callbacks.onFailure('Slack Socket Mode connection interrupted; reconnecting', 'retrying');
    }

    // Bounded exponential backoff: 2s -> 4s -> 8s -> 16s -> 30s (+ jitter)
    const backoff = Math.min(30_000, 2000 * 2 ** Math.min(failures++, 4));
    await delay(backoff + Math.random() * 400, undefined, { signal }).catch(() => undefined);
  }
}
