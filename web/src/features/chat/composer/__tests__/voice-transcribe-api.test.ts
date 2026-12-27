// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchJson } = vi.hoisted(() => ({ fetchJson: vi.fn() }));

vi.mock('@/lib/fetch', () => ({ fetchJson }));
vi.mock('@/lib/url', () => ({ apiUrl: (path: string) => path }));

import {
  fetchDictationRoute,
  fetchDictationRouteCached,
  getCachedDictationRoute,
  invalidateDictationRouteCache,
  transcribeVoiceBlob,
  warmDictationRouteCache,
} from '../voice-transcribe-api';

describe('voice-transcribe-api', () => {
  beforeEach(() => {
    fetchJson.mockReset();
    invalidateDictationRouteCache();
  });

  it('uploads browser recordings as multipart without base64 expansion', async () => {
    fetchJson.mockResolvedValue({ payload: { text: 'hello', refinementAvailable: false } });

    await expect(
      transcribeVoiceBlob(new Blob(['audio'], { type: 'audio/webm;codecs=opus' }), 'audio/webm'),
    ).resolves.toEqual({ text: 'hello', refinementAvailable: false });

    const [url, init] = fetchJson.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/api/voice/transcriptions');
    expect(init.body).toBeInstanceOf(FormData);
    const audio = (init.body as FormData).get('audio');
    expect(audio).toBeInstanceOf(Blob);
    expect((audio as File).name).toBe('recording.webm');
  });

  it('reads the active dictation route and refinementEnabled from gateway status', async () => {
    fetchJson.mockResolvedValueOnce({
      voice: { dictation: { mode: 'recorded', provider: 'openai' }, refinementEnabled: false },
    });
    const controller = new AbortController();
    await expect(fetchDictationRoute(controller.signal)).resolves.toEqual({
      mode: 'recorded',
      provider: 'openai',
      refinementEnabled: false,
    });
  });

  it('caches configured routes and invalidates on voice-config-changed', async () => {
    fetchJson.mockResolvedValueOnce({
      voice: { dictation: { mode: 'streaming', provider: 'xopc-cloud' }, refinementEnabled: true },
    });
    const controller = new AbortController();
    const first = await fetchDictationRouteCached(controller.signal);
    const second = await fetchDictationRouteCached(controller.signal);
    expect(first).toEqual({ mode: 'streaming', provider: 'xopc-cloud', refinementEnabled: true });
    expect(second).toEqual(first);
    expect(fetchJson).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new Event('voice-config-changed'));
    expect(getCachedDictationRoute()).toBeNull();
  });

  it('does not cache unavailable routes', async () => {
    fetchJson.mockResolvedValueOnce({ voice: { dictation: { mode: 'unavailable' } } });
    await fetchDictationRoute(new AbortController().signal);
    expect(getCachedDictationRoute()).toBeNull();
  });

  it('deduplicates in-flight warmup and click route fetches and drops stale invalidated responses', async () => {
    let resolveStatus!: (value: unknown) => void;
    fetchJson.mockImplementationOnce(() => new Promise((resolve) => { resolveStatus = resolve; }));

    warmDictationRouteCache();
    const clickFetch = fetchDictationRouteCached(new AbortController().signal);
    expect(fetchJson).toHaveBeenCalledTimes(1);

    resolveStatus({ voice: { dictation: { mode: 'streaming', provider: 'xopc-cloud' }, refinementEnabled: false } });
    await expect(clickFetch).resolves.toEqual({ mode: 'streaming', provider: 'xopc-cloud', refinementEnabled: false });

    invalidateDictationRouteCache();
    let resolveStale!: (value: unknown) => void;
    fetchJson.mockImplementationOnce(() => new Promise((resolve) => { resolveStale = resolve; }));
    const stalePending = fetchDictationRoute(new AbortController().signal);
    invalidateDictationRouteCache();
    resolveStale({ voice: { dictation: { mode: 'recorded', provider: 'old' } } });
    await stalePending;
    expect(getCachedDictationRoute()).toBeNull();
  });
});
