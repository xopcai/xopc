import type { ProductReference } from '@xopcai/gateway-contract';

import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export type GlobalSearchHitKind =
  | 'project'
  | 'task'
  | 'session'
  | 'note'
  | 'calendar_event'
  | 'automation'
  | 'local_app'
  | 'agent';

export type GlobalSearchHit = {
  id: string;
  reference: ProductReference & { kind: GlobalSearchHitKind };
  score: number;
  updatedAt?: number;
};

export async function searchGlobal(
  query: string,
  options: { types?: string[]; limit?: number; lite?: boolean; signal?: AbortSignal } = {},
) {
  const params = new URLSearchParams();
  params.set('q', query.trim());
  if (options.types?.length) params.set('types', options.types.join(','));
  if (options.limit) params.set('limit', String(options.limit));
  if (options.lite !== false) params.set('lite', '1');
  const res = await fetchJson<{ ok: true; hits: GlobalSearchHit[]; total: number }>(
    apiUrl(`/api/search?${params.toString()}`),
    options.signal ? { signal: options.signal } : undefined,
  );
  return res.hits;
}
