import { createHmac, timingSafeEqual } from 'node:crypto';

import { setSlackWebhookDispatcher } from '@xopcai/xopc/channels/slack-runtime-bridge.js';
import { registerChannelWebhookRoute } from '@xopcai/xopc/channels/channel-webhook-bridge.js';
import { createLogger } from '@xopcai/xopc/utils/logger.js';

const log = createLogger('SlackHttpWebhook');

const MAX_REPLAY_WINDOW_SEC = 5 * 60;

export interface SlackWebhookRequest {
  path: string;
  rawBody: string;
  contentType: string;
  signature: string;
  timestamp: string;
}

export interface SlackWebhookResponse {
  status: number;
  body?: unknown;
  text?: string;
  contentType?: string;
}

export type SlackWebhookHandler = (req: SlackWebhookRequest) => Promise<SlackWebhookResponse>;

/**
 * Process-wide registry of active Slack HTTP webhook paths so Gateway Hono's
 * public routes can dispatch requests without circular imports.
 */
const registeredWebhooks = new Map<string, { accountId: string; handler: SlackWebhookHandler }>();

export function normalizeSlackWebhookPath(rawPath: string | undefined): string {
  const trimmed = (rawPath?.trim() || '/slack/events').replace(/\/+$/, '');
  if (!trimmed) return '/slack/events';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

export function registerSlackWebhookHandler(params: {
  path: string;
  accountId: string;
  handler: SlackWebhookHandler;
}): () => void {
  const normalized = normalizeSlackWebhookPath(params.path);
  const existing = registeredWebhooks.get(normalized);
  if (existing && existing.accountId !== params.accountId) {
    throw new Error(
      `Slack webhook path conflict at "${normalized}": already owned by account "${existing.accountId}"`,
    );
  }
  registeredWebhooks.set(normalized, { accountId: params.accountId, handler: params.handler });
  setSlackWebhookDispatcher(dispatchSlackWebhookRequest);
  const unregisterGeneric = registerChannelWebhookRoute({
    path: normalized,
    ownerId: `slack:${params.accountId}`,
    handler: async (genericReq) =>
      params.handler({
        path: genericReq.path,
        rawBody: genericReq.rawBody,
        contentType: genericReq.headers['content-type'] ?? '',
        signature: genericReq.headers['x-slack-signature'] ?? '',
        timestamp: genericReq.headers['x-slack-request-timestamp'] ?? '',
      }),
  });
  log.info({ path: normalized, accountId: params.accountId }, `Registered Slack HTTP webhook at ${normalized}`);
  return () => {
    unregisterGeneric();
    const current = registeredWebhooks.get(normalized);
    if (current?.accountId === params.accountId) {
      registeredWebhooks.delete(normalized);
    }
    if (registeredWebhooks.size === 0) {
      setSlackWebhookDispatcher(undefined);
    }
  };
}

export function listRegisteredSlackWebhookPaths(): string[] {
  return [...registeredWebhooks.keys()];
}

export async function dispatchSlackWebhookRequest(
  req: SlackWebhookRequest,
): Promise<SlackWebhookResponse | null> {
  const normalized = normalizeSlackWebhookPath(req.path);
  const entry = registeredWebhooks.get(normalized);
  if (!entry) return null;
  return entry.handler(req);
}

/**
 * Verify Slack's `X-Slack-Signature` (`v0=<hmac-sha256>`) and 5-minute replay window.
 */
export function verifySlackRequestSignature(params: {
  signingSecret: string;
  rawBody: string;
  timestamp: string;
  signature: string;
  nowSec?: number;
}): boolean {
  const { signingSecret, rawBody, timestamp, signature } = params;
  if (!signingSecret || !timestamp || !signature) return false;
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum) || tsNum <= 0) return false;
  const nowSec = params.nowSec ?? Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - tsNum) > MAX_REPLAY_WINDOW_SEC) return false;

  const baseString = `v0:${timestamp}:${rawBody}`;
  const expected = `v0=${createHmac('sha256', signingSecret).update(baseString, 'utf8').digest('hex')}`;
  const expectedBuf = Buffer.from(expected, 'utf8');
  const actualBuf = Buffer.from(signature, 'utf8');
  if (expectedBuf.length !== actualBuf.length) return false;
  return timingSafeEqual(expectedBuf, actualBuf);
}

export type ParsedSlackWebhookPayload =
  | { kind: 'url_verification'; challenge: string }
  | { kind: 'events_api'; payload: Record<string, unknown> }
  | { kind: 'interactive'; payload: Record<string, unknown> }
  | { kind: 'slash_commands'; payload: Record<string, unknown> }
  | { kind: 'unknown' };

export function parseSlackWebhookPayload(rawBody: string, contentType: string): ParsedSlackWebhookPayload {
  const lowerCt = contentType.toLowerCase();
  if (lowerCt.includes('application/x-www-form-urlencoded')) {
    const form = new URLSearchParams(rawBody);
    const payloadStr = form.get('payload');
    if (payloadStr) {
      try {
        const parsed = JSON.parse(payloadStr) as Record<string, unknown>;
        return { kind: 'interactive', payload: parsed };
      } catch {
        return { kind: 'unknown' };
      }
    }
    if (form.has('command')) {
      const record: Record<string, unknown> = {};
      for (const [key, value] of form.entries()) {
        record[key] = value;
      }
      return { kind: 'slash_commands', payload: record };
    }
    return { kind: 'unknown' };
  }

  try {
    const parsed = JSON.parse(rawBody) as Record<string, unknown>;
    if (parsed.type === 'url_verification' && typeof parsed.challenge === 'string') {
      return { kind: 'url_verification', challenge: parsed.challenge };
    }
    if (parsed.type === 'event_callback') {
      return { kind: 'events_api', payload: parsed };
    }
    return { kind: 'unknown' };
  } catch {
    return { kind: 'unknown' };
  }
}
