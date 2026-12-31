import {
  WEB_BUILD_HEADER,
  observeWebBuildHeader,
  reportWebClientUpdateRequired,
} from '@/features/gateway/web-update-monitor';
import { getWebClientMetadataHeaders } from '@/lib/client-metadata';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import { formatApiHttpError } from '@/lib/http-error-message';
import { useGatewayStore } from '@/stores/gateway-store';

/**
 * Latches on the first 401 to keep concurrent SWR / panel requests from
 * stampeding the gateway with the same stale token. Without it, a single
 * expired token expands into ~10 parallel 401s — each was previously counted
 * as a brute-force attempt and could lock the user out before the token
 * dialog even opened.
 *
 * Released by the `gateway-authenticated` window event dispatched from
 * `useGatewayStore.setBrowserSession`. In-flight requests that miss the latch
 * still get 401, but the gateway-side 1-second burst coalesce collapses
 * them into a single attempt.
 */
let authBarrier: Promise<void> | null = null;
let releaseBarrier: (() => void) | null = null;

function engageAuthBarrier(): void {
  if (authBarrier) return;
  authBarrier = new Promise<void>((resolve) => {
    releaseBarrier = resolve;
  });
}

function releaseAuthBarrier(): void {
  if (!authBarrier) return;
  releaseBarrier?.();
  authBarrier = null;
  releaseBarrier = null;
}

if (typeof window !== 'undefined') {
  window.addEventListener('gateway-authenticated', releaseAuthBarrier);
}

/** Test-only — drops barrier state between cases. */
export function __resetAuthBarrierForTests(): void {
  releaseAuthBarrier();
}

const MAX_CLOUD_WAKE_RETRIES = 10;

/**
 * 401 error codes emitted by authenticated route handlers for sub-service or
 * endpoint authorization failures rather than an expired Gateway session.
 * These must not clear the Gateway browser session or latch `authBarrier`.
 */
const NON_GATEWAY_AUTH_401_CODES = new Set([
  'hosted_share_auth_required',
  'SHARE_AUTH_REQUIRED',
  'INVALID_ENDPOINT',
]);

async function isNonGatewayAuth401(res: Response): Promise<boolean> {
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType && !/\bjson\b/i.test(contentType)) return false;
  const payload = (await res.clone().json().catch(() => null)) as {
    code?: unknown;
    error?: unknown;
  } | null;
  if (!payload || typeof payload !== 'object') return false;
  const nestedCode =
    payload.error && typeof payload.error === 'object' && 'code' in payload.error
      ? (payload.error as { code?: unknown }).code
      : undefined;
  const code =
    typeof nestedCode === 'string'
      ? nestedCode
      : typeof payload.code === 'string'
        ? payload.code
        : undefined;
  return Boolean(code && NON_GATEWAY_AUTH_401_CODES.has(code));
}

async function sleepWithAbort(ms: number, signal?: AbortSignal | null): Promise<void> {
  if (ms <= 0) return;
  await new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function apiFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (authBarrier) {
    await authBarrier;
  }

  const headers = new Headers(init?.headers);
  for (const [name, value] of Object.entries(getWebClientMetadataHeaders())) {
    if (!headers.has(name)) {
      headers.set(name, value);
    }
  }
  const body = init?.body;
  const isFormData =
    typeof FormData !== 'undefined' && body instanceof FormData;
  if (!headers.has('Content-Type') && !isFormData) {
    headers.set('Content-Type', 'application/json');
  }

  const cloudMode = isCloudModeEnabled();
  let attempt = 0;

  for (;;) {
    const res = await fetch(input, { ...init, credentials: 'same-origin', redirect: 'error', headers });
    observeWebBuildHeader(res.headers.get(WEB_BUILD_HEADER));

    if (res.status === 426) {
      reportWebClientUpdateRequired('protocol');
      return res;
    }

    if (res.status === 400) {
      const payload = (await res.clone().json().catch(() => null)) as {
        error?: { code?: string };
      } | null;
      if (payload?.error?.code === 'INVALID_CLIENT_METADATA') {
        reportWebClientUpdateRequired('protocol');
      }
      return res;
    }

    if (res.status === 401) {
      if (!(await isNonGatewayAuth401(res))) {
        engageAuthBarrier();
        useGatewayStore.getState().onUnauthorized();
      }
      return res;
    }

    if (cloudMode && res.status === 503 && attempt < MAX_CLOUD_WAKE_RETRIES) {
      const payload = (await res.clone().json().catch(() => null)) as {
        error?: { code?: string; retryAfterMs?: number };
        code?: string;
      } | null;
      const code = payload?.error?.code ?? payload?.code;
      if (code === 'instance_waking' || code === 'cell_quiescing') {
        attempt += 1;
        const retryAfterHeader = Number(res.headers.get('Retry-After'));
        const baseDelay =
          typeof payload?.error?.retryAfterMs === 'number' && payload.error.retryAfterMs > 0
            ? payload.error.retryAfterMs
            : Number.isFinite(retryAfterHeader) && retryAfterHeader > 0
              ? retryAfterHeader * 1_000
              : 1_500;
        const waitMs = Math.min(4_000, Math.round(baseDelay * Math.pow(1.25, attempt - 1)));
        useGatewayStore.getState().setCloudWaking(true, waitMs);
        await sleepWithAbort(waitMs, init?.signal);
        continue;
      }
    }

    if (cloudMode && res.status === 402) {
      const payload = (await res.clone().json().catch(() => null)) as {
        error?: { code?: string };
        code?: string;
      } | null;
      const code = payload?.error?.code ?? payload?.code;
      if (code === 'insufficient_credits') {
        useGatewayStore.getState().setCloudInsufficientCredits(true);
      }
      return res;
    }

    if (cloudMode && res.ok) {
      const state = useGatewayStore.getState();
      if (state.cloudWaking) state.setCloudWaking(false);
      if (state.cloudInsufficientCredits) state.setCloudInsufficientCredits(false);
    }

    return res;
  }
}

export async function fetchJson<T>(input: RequestInfo | URL, init?: RequestInit): Promise<T> {
  const res = await apiFetch(input, init);
  if (!res.ok) {
    const errorBody = (await res.json().catch(() => ({}))) as {
      error?: string | { message?: string };
    };
    const serverMessage =
      typeof errorBody.error === 'string' ? errorBody.error : errorBody.error?.message;
    const msg = formatApiHttpError(res.status, res.statusText, serverMessage);
    const retryAfterHeader = res.headers.get('Retry-After');
    const retryAfter = retryAfterHeader == null ? Number.NaN : Number(retryAfterHeader);
    throw Object.assign(new Error(msg), {
      status: res.status,
      body: errorBody,
      ...(Number.isFinite(retryAfter) && retryAfter >= 0 ? { retryAfterMs: retryAfter * 1_000 } : {}),
    });
  }
  return res.json() as Promise<T>;
}
