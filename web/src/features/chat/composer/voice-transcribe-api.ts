import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export interface VoiceTranscribeResult {
  text: string;
  refinementAvailable: boolean;
  language?: string;
  provider?: string;
  latencyMs?: number;
}

export interface DictationRoute {
  mode: 'recorded' | 'streaming' | 'unavailable';
  provider?: string;
  refinementEnabled?: boolean;
}

const DICTATION_ROUTE_CACHE_TTL_MS = 30_000;
let cacheGeneration = 0;
let cachedDictationRoute: { route: DictationRoute; expiresAt: number } | null = null;
let inflightDictationRoute: { generation: number; promise: Promise<DictationRoute> } | null = null;

export function invalidateDictationRouteCache(): void {
  cacheGeneration += 1;
  cachedDictationRoute = null;
  inflightDictationRoute = null;
}

export function getCachedDictationRoute(): DictationRoute | null {
  if (!cachedDictationRoute) return null;
  if (Date.now() > cachedDictationRoute.expiresAt) {
    cachedDictationRoute = null;
    return null;
  }
  return cachedDictationRoute.route;
}

function cacheDictationRoute(route: DictationRoute, generation: number): void {
  if (generation !== cacheGeneration) return;
  if (route.mode === 'unavailable') {
    cachedDictationRoute = null;
    return;
  }
  cachedDictationRoute = {
    route,
    expiresAt: Date.now() + DICTATION_ROUTE_CACHE_TTL_MS,
  };
}

function awaitWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

if (typeof window !== 'undefined') {
  window.addEventListener('voice-config-changed', invalidateDictationRouteCache);
  window.addEventListener('config-reload', invalidateDictationRouteCache);
  window.addEventListener('gateway-authenticated', invalidateDictationRouteCache);
}

function extensionForMime(mimeType: string): string {
  if (mimeType.includes('ogg')) return 'ogg';
  if (mimeType.includes('mp4') || mimeType.includes('m4a')) return 'm4a';
  if (mimeType.includes('mpeg') || mimeType.includes('mp3')) return 'mp3';
  if (mimeType.includes('wav')) return 'wav';
  return 'webm';
}

export async function transcribeVoiceBlob(
  blob: Blob,
  mimeType: string,
  signal?: AbortSignal,
  expectedProvider?: string,
): Promise<VoiceTranscribeResult> {
  const resolvedMime = blob.type || mimeType || 'audio/webm';
  const audio = blob.type ? blob : new Blob([blob], { type: resolvedMime });
  const form = new FormData();
  form.append('audio', audio, `recording.${extensionForMime(resolvedMime)}`);
  if (expectedProvider) form.append('expectedProvider', expectedProvider);
  const res = await fetchJson<{
    ok?: boolean;
    payload?: VoiceTranscribeResult;
  }>(apiUrl('/api/voice/transcriptions'), {
    method: 'POST',
    body: form,
    ...(signal ? { signal } : {}),
  });

  if (!res.payload) {
    throw new Error('Missing transcription payload');
  }

  return res.payload;
}

export async function fetchDictationRoute(signal: AbortSignal): Promise<DictationRoute> {
  const generation = cacheGeneration;
  const status = await fetchJson<{
    voice?: {
      dictation?: { mode: 'recorded' | 'streaming' | 'unavailable'; provider?: string };
      refinementEnabled?: boolean;
    };
  }>(apiUrl('/api/status'), { signal });
  if (!status.voice?.dictation) throw new Error('Missing dictation status');
  const route: DictationRoute = {
    ...status.voice.dictation,
    ...(typeof status.voice.refinementEnabled === 'boolean'
      ? { refinementEnabled: status.voice.refinementEnabled }
      : {}),
  };
  cacheDictationRoute(route, generation);
  return route;
}

function startSharedDictationRouteFetch(): Promise<DictationRoute> {
  const generation = cacheGeneration;
  if (inflightDictationRoute && inflightDictationRoute.generation === generation) {
    return inflightDictationRoute.promise;
  }
  const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(15_000)
    : new AbortController().signal;
  const promise = fetchDictationRoute(signal).finally(() => {
    if (inflightDictationRoute?.promise === promise) {
      inflightDictationRoute = null;
    }
  });
  inflightDictationRoute = { generation, promise };
  return promise;
}

export async function fetchDictationRouteCached(signal: AbortSignal): Promise<DictationRoute> {
  const cached = getCachedDictationRoute();
  if (cached) return cached;
  return awaitWithSignal(startSharedDictationRouteFetch(), signal);
}

/** Best-effort background warmup so the first voice click skips the /api/status round-trip. */
export function warmDictationRouteCache(): void {
  if (getCachedDictationRoute()) return;
  void startSharedDictationRouteFetch().catch(() => undefined);
}
