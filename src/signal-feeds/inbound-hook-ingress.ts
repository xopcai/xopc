import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import type { AutomationEventEnvelope } from '../automations/domain/types.js';
import { parseInboundHookPayload } from './entity-normalizer.js';
import type { SignalInboundHookRecord } from './types.js';

export const MAX_INBOUND_HOOK_BODY_BYTES = 256 * 1024;
const REPLAY_TOLERANCE_MS = 300_000;

interface RateBucket {
  tokens: number;
  lastRefillAt: number;
}

const hookRateBuckets = new Map<string, RateBucket>();

export function resetInboundHookRateLimitsForTest(): void {
  hookRateBuckets.clear();
}

export function checkInboundHookRateLimit(
  hookId: string,
  rateLimitPerMin: number,
  now = Date.now(),
): { allowed: true } | { allowed: false; retryAfterSeconds: number } {
  if (hookRateBuckets.size > 512) {
    const staleCutoff = now - 600_000;
    for (const [key, bucket] of hookRateBuckets.entries()) {
      if (bucket.lastRefillAt < staleCutoff) hookRateBuckets.delete(key);
    }
  }
  const limit = Math.max(1, rateLimitPerMin);
  const refillRatePerMs = limit / 60_000;
  const existing = hookRateBuckets.get(hookId);
  let tokens = limit;
  if (existing) {
    const elapsed = Math.max(0, now - existing.lastRefillAt);
    tokens = Math.min(limit, existing.tokens + elapsed * refillRatePerMs);
  }
  if (tokens < 1) {
    const missing = 1 - tokens;
    const retryAfterSeconds = Math.max(1, Math.ceil(missing / refillRatePerMs / 1_000));
    hookRateBuckets.set(hookId, { tokens, lastRefillAt: now });
    return { allowed: false, retryAfterSeconds };
  }
  hookRateBuckets.set(hookId, { tokens: tokens - 1, lastRefillAt: now });
  return { allowed: true };
}

function constantTimeEquals(actual: string, expected: string): boolean {
  const left = createHash('sha256').update(actual).digest();
  const right = createHash('sha256').update(expected).digest();
  return timingSafeEqual(left, right);
}

function activeHookSecrets(hook: SignalInboundHookRecord, now: number): string[] {
  const secrets = [hook.secretValue];
  if (
    hook.previousSecretValue
    && hook.previousSecretExpiresAt !== undefined
    && hook.previousSecretExpiresAt > now
  ) {
    secrets.push(hook.previousSecretValue);
  }
  return secrets;
}

function parseEpochTimestampMs(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const num = Number(raw.trim());
  if (!Number.isFinite(num) || num <= 0) return undefined;
  return num > 1e12 ? num : num * 1000;
}

export function verifyInboundHookSignature(input: {
  hook: SignalInboundHookRecord;
  headers: Record<string, string>;
  rawBody: string;
  parsedBody?: Record<string, unknown>;
  now?: number;
}): { ok: true } | { ok: false; reason: string } {
  const { hook, headers, rawBody, parsedBody } = input;
  const now = input.now ?? Date.now();
  const secrets = activeHookSecrets(hook, now);

  if (hook.authMode === 'bearer_secret') {
    const authorization = headers.authorization?.trim() ?? '';
    const supplied = authorization.startsWith('Bearer ')
      ? authorization.slice('Bearer '.length).trim()
      : (headers['x-xopc-hook-secret']?.trim() ?? '');
    if (!supplied) return { ok: false, reason: 'Missing hook secret header' };
    return secrets.some(secret => constantTimeEquals(supplied, secret))
      ? { ok: true }
      : { ok: false, reason: 'Invalid hook secret' };
  }

  if (hook.authMode === 'hmac_sha256') {
    const rawTs = headers['x-xopc-timestamp']?.trim();
    const signature = headers['x-xopc-signature']?.trim() ?? '';
    const tsMs = parseEpochTimestampMs(rawTs);
    if (!rawTs || !tsMs || Math.abs(now - tsMs) > REPLAY_TOLERANCE_MS) {
      return { ok: false, reason: 'Missing or expired X-Xopc-Timestamp' };
    }
    const providedHex = signature.startsWith('sha256=') ? signature.slice('sha256='.length).trim() : signature;
    if (!providedHex) return { ok: false, reason: 'Missing X-Xopc-Signature' };
    const matched = secrets.some(secret => {
      const expected = createHmac('sha256', secret).update(`${rawTs}.${rawBody}`).digest('hex');
      return constantTimeEquals(providedHex.toLowerCase(), expected.toLowerCase());
    });
    return matched ? { ok: true } : { ok: false, reason: 'Invalid HMAC signature' };
  }

  // Provider-native signature presets.
  if (hook.providerPreset === 'github') {
    const sig = headers['x-hub-signature-256']?.trim() ?? '';
    if (!sig.startsWith('sha256=')) return { ok: false, reason: 'Missing X-Hub-Signature-256' };
    const hex = sig.slice('sha256='.length).trim();
    const matched = secrets.some(secret => {
      const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
      return constantTimeEquals(hex.toLowerCase(), expected.toLowerCase());
    });
    return matched ? { ok: true } : { ok: false, reason: 'Invalid GitHub webhook signature' };
  }

  if (hook.providerPreset === 'linear') {
    const sig = headers['linear-signature']?.trim() ?? '';
    if (!sig) return { ok: false, reason: 'Missing Linear-Signature' };
    const matched = secrets.some(secret => {
      const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
      return constantTimeEquals(sig.toLowerCase(), expected.toLowerCase());
    });
    return matched ? { ok: true } : { ok: false, reason: 'Invalid Linear webhook signature' };
  }

  if (hook.providerPreset === 'slack') {
    const rawTs = headers['x-slack-request-timestamp']?.trim();
    const sig = headers['x-slack-signature']?.trim() ?? '';
    const tsMs = parseEpochTimestampMs(rawTs);
    if (!rawTs || !tsMs || Math.abs(now - tsMs) > REPLAY_TOLERANCE_MS) {
      return { ok: false, reason: 'Missing or expired X-Slack-Request-Timestamp' };
    }
    if (!sig.startsWith('v0=')) return { ok: false, reason: 'Missing X-Slack-Signature' };
    const hex = sig.slice(3).trim();
    const matched = secrets.some(secret => {
      const expected = createHmac('sha256', secret).update(`v0:${rawTs}:${rawBody}`).digest('hex');
      return constantTimeEquals(hex.toLowerCase(), expected.toLowerCase());
    });
    return matched ? { ok: true } : { ok: false, reason: 'Invalid Slack webhook signature' };
  }

  if (hook.providerPreset === 'feishu') {
    const rawTs = headers['x-lark-request-timestamp']?.trim();
    const nonce = headers['x-lark-request-nonce']?.trim() ?? '';
    const sig = headers['x-lark-signature']?.trim() ?? '';
    if (rawTs && sig) {
      const tsMs = parseEpochTimestampMs(rawTs);
      if (!tsMs || Math.abs(now - tsMs) > REPLAY_TOLERANCE_MS) {
        return { ok: false, reason: 'Expired Feishu webhook timestamp' };
      }
      const matched = secrets.some(secret => {
        const expected = createHash('sha256').update(`${rawTs}${nonce}${secret}${rawBody}`).digest('hex');
        return constantTimeEquals(sig.toLowerCase(), expected.toLowerCase());
      });
      return matched ? { ok: true } : { ok: false, reason: 'Invalid Feishu webhook signature' };
    }
    // Fallback to Feishu verification token embedded in body/header when signing key is not configured.
    const bodyToken = typeof parsedBody?.token === 'string'
      ? parsedBody.token.trim()
      : (parsedBody?.header && typeof parsedBody.header === 'object' && typeof (parsedBody.header as Record<string, unknown>).token === 'string'
        ? String((parsedBody.header as Record<string, unknown>).token).trim()
        : '');
    if (!bodyToken) return { ok: false, reason: 'Missing Feishu signature or verification token' };
    return secrets.some(secret => constantTimeEquals(bodyToken, secret))
      ? { ok: true }
      : { ok: false, reason: 'Invalid Feishu verification token' };
  }

  // Generic preset with provider_signature falls back to bearer_secret check.
  const supplied = headers['x-xopc-hook-secret']?.trim() ?? '';
  if (!supplied) return { ok: false, reason: 'Missing hook signature' };
  return secrets.some(secret => constantTimeEquals(supplied, secret))
    ? { ok: true }
    : { ok: false, reason: 'Invalid hook secret' };
}

export function isInboundEventAllowedByHook(hook: SignalInboundHookRecord, eventType: string): boolean {
  if (!hook.allowedEventTypes || hook.allowedEventTypes.length === 0) return true;
  const normalized = eventType.trim().toLowerCase();
  return hook.allowedEventTypes.some(pattern => {
    const p = pattern.trim().toLowerCase();
    if (p === '*') return true;
    if (!p.includes('*')) return p === normalized;
    const escaped = p.replace(/[.+?^${}()|[\]\\]/gu, '\\$&').replace(/\*/gu, '.*');
    return new RegExp(`^${escaped}$`, 'u').test(normalized);
  });
}

export interface BuiltInboundHookSignal {
  challengeResponse?: Record<string, unknown>;
  deliveryId: string;
  eventType: string;
  entityKey: string;
  contentHash: string;
  occurredAtMs: number;
  envelope: Omit<AutomationEventEnvelope, 'schemaVersion' | 'ingestedAtMs' | 'rootEventId' | 'chainDepth'>;
}

/** Parses and projects a verified InboundHook request into an AutomationEventEnvelope ready for SignalFold. */
export function buildInboundHookSignal(input: {
  hook: SignalInboundHookRecord;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  rawBody: string;
  nowMs?: number;
}): BuiltInboundHookSignal {
  const nowMs = input.nowMs ?? Date.now();
  const parsed = parseInboundHookPayload({
    hookId: input.hook.hookId,
    hookName: input.hook.name,
    preset: input.hook.providerPreset,
    headers: input.headers,
    body: input.body,
    rawBody: input.rawBody,
    nowMs,
  });
  const contentHash = createHash('sha256')
    .update(JSON.stringify({
      entityKey: parsed.entity.entityKey,
      eventType: parsed.eventType,
      title: parsed.title,
      summary: parsed.summary,
    }))
    .digest('hex');

  const signalId = `signal-hook:${input.hook.hookId}:${parsed.deliveryId}`;
  return {
    ...(parsed.challengeResponse ? { challengeResponse: parsed.challengeResponse } : {}),
    deliveryId: parsed.deliveryId,
    eventType: parsed.eventType,
    entityKey: parsed.entity.entityKey,
    contentHash,
    occurredAtMs: parsed.occurredAtMs,
    envelope: {
      id: signalId,
      type: `signal.inbound.${parsed.eventType}`,
      source: `signal-hook:${input.hook.hookId}`,
      subject: { kind: parsed.entity.entityKind, id: parsed.entity.entityId },
      occurredAtMs: parsed.occurredAtMs,
      correlationId: parsed.entity.entityKey,
      dedupeKey: `${input.hook.hookId}:${parsed.deliveryId}`,
      trust: 'untrusted_webhook',
      payload: {
        hookId: input.hook.hookId,
        hookName: input.hook.name,
        providerPreset: input.hook.providerPreset,
        feedChannel: 'push',
        entityKey: parsed.entity.entityKey,
        entityKind: parsed.entity.entityKind,
        entityId: parsed.entity.entityId,
        ...(input.hook.projectId ? { projectId: input.hook.projectId } : {}),
        title: parsed.title,
        summary: parsed.summary,
        ...(parsed.actor ? { actor: parsed.actor } : {}),
        ...(parsed.externalUrl ? { externalUrl: parsed.externalUrl } : {}),
        ...(parsed.urgencyHint === 'high' ? { urgent: true } : {}),
        ...(parsed.urgencyHint ? { urgencyHint: parsed.urgencyHint } : {}),
        _hookDefaultRoute: input.hook.defaultRoute,
        _hookFoldWindowMs: input.hook.foldWindowMs,
        data: parsed.data,
      },
    },
  };
}
