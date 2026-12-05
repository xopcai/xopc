import { setTimeout as delay } from 'node:timers/promises';

import { isTransientProviderErrorMessage } from '../../src/providers/model-response.js';

export class CloudDecisionError extends Error {
  constructor(code: string, readonly retryDelayMs?: number) {
    super(code);
  }
}

const TRANSIENT_HTTP = new Set([408, 429, 500, 502, 503, 504, 529]);
const MAX_RETRY_DELAY_MS = 5_000;

export function cloudDecisionError(reply: { errorMessage?: string; rawStopReason?: string },
  response?: { status: number; headers: Headers }): CloudDecisionError {
  const message = reply.errorMessage ?? '';
  if (reply.rawStopReason === 'content_filter') return new CloudDecisionError('OSWORLD_MODEL_CONTENT_FILTER');
  const reportedStatus = /^(?:HTTP )?([45]\d{2})(?:\b|:)/i.exec(message);
  const status = response && response.status >= 400 ? response.status : reportedStatus ? Number(reportedStatus[1]) : undefined;
  const transportFailure = reply.rawStopReason === 'network_error' || isTransientProviderErrorMessage(message);
  const code = status ? `OSWORLD_MODEL_HTTP_${status}`
    : /^stream ended without finish_reason\.?$/i.test(message.trim()) ? 'OSWORLD_MODEL_STREAM_TRUNCATED'
      : transportFailure ? 'OSWORLD_MODEL_TRANSPORT_FAILED'
        : reply.rawStopReason ? 'OSWORLD_MODEL_UNEXPECTED_FINISH' : 'OSWORLD_MODEL_REQUEST_FAILED';
  const permanent = /credit_budget_exhausted|insufficient_quota|usage_limit_reached|usage_not_included|invalid_grant|invalid_api_key/i.test(message);
  if (permanent || response?.headers.get('x-should-retry') === 'false'
    || (status ? !TRANSIENT_HTTP.has(status) : !transportFailure)) return new CloudDecisionError(code);
  const retryAfter = response?.headers.get('retry-after');
  const retryAfterMs = response?.headers.get('retry-after-ms');
  const requested = retryAfterMs && /^\d+(?:\.\d+)?$/.test(retryAfterMs) ? Number(retryAfterMs)
    : retryAfter && /^\d+(?:\.\d+)?$/.test(retryAfter) ? Number(retryAfter) * 1000
      : retryAfter ? Date.parse(retryAfter) - Date.now() : NaN;
  const wait = Number.isNaN(requested) ? 750 : Math.max(250, requested);
  return new CloudDecisionError(code, wait <= MAX_RETRY_DELAY_MS ? wait : undefined);
}

/** Runs one more prediction on the same observation before anything can be dispatched. */
export async function retryCloudDecision<T>(predict: () => Promise<T>, signal: AbortSignal,
  onRetry: (code: string) => void): Promise<T> {
  try {
    return await predict();
  } catch (error) {
    if (!(error instanceof CloudDecisionError) || error.retryDelayMs === undefined || signal.aborted) throw error;
    await delay(error.retryDelayMs, undefined, { signal });
    onRetry(error.message);
    return predict();
  }
}
