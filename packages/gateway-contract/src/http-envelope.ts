/**
 * Canonical Gateway HTTP response envelopes & backwards-compatible unwrappers.
 *
 * Preserves full wire compatibility with native mobile clients (iOS / Android /
 * HarmonyOS) while giving TypeScript clients a single, non-duplicated decoder.
 */

export interface GatewayErrorObject {
  code: string;
  message: string;
  details?: unknown;
}

export type GatewaySuccessEnvelope<T> = {
  ok: true;
  payload: T;
};

export type GatewayFailureEnvelope = {
  ok: false;
  error: GatewayErrorObject;
};

export type GatewayApiEnvelope<T> = GatewaySuccessEnvelope<T> | GatewayFailureEnvelope;

/** Extract a human-readable error message from any of the historical Gateway error shapes. */
export function extractGatewayErrorMessage(body: unknown, fallback = 'Request failed'): string {
  if (!body || typeof body !== 'object') return fallback;
  const record = body as Record<string, unknown>;
  if (typeof record.error === 'string' && record.error.trim()) {
    return record.error.trim();
  }
  if (record.error && typeof record.error === 'object') {
    const nested = (record.error as { message?: unknown }).message;
    if (typeof nested === 'string' && nested.trim()) return nested.trim();
  }
  if (typeof record.message === 'string' && record.message.trim()) {
    return record.message.trim();
  }
  return fallback;
}

export function extractGatewayErrorCode(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const record = body as Record<string, unknown>;
  if (typeof record.code === 'string' && record.code.trim()) return record.code.trim();
  if (record.error && typeof record.error === 'object') {
    const nested = (record.error as { code?: unknown }).code;
    if (typeof nested === 'string' && nested.trim()) return nested.trim();
  }
  return undefined;
}

/**
 * Unwrap a Gateway JSON body whether wrapped in `{ ok: true, payload }` or
 * returned as a legacy flat payload `{ ok: true, ...fields }` / bare object.
 */
export function unwrapGatewayEnvelope<T>(body: unknown): T {
  if (!body || typeof body !== 'object') return body as T;
  const record = body as Record<string, unknown>;
  if (record.ok === false) {
    const err = new Error(extractGatewayErrorMessage(record));
    const code = extractGatewayErrorCode(record);
    throw Object.assign(err, ...(code ? [{ code }] : []));
  }
  if (record.ok === true && 'payload' in record && Object.keys(record).length <= 2) {
    return record.payload as T;
  }
  return body as T;
}
