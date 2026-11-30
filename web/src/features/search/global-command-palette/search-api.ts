import type { ProductReference } from '@xopcai/gateway-contract';

import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export type GlobalSearchHit = {
  id: string;
  reference: ProductReference & { kind: 'project' | 'task' | 'session' | 'note' };
  score: number;
};

export async function searchGlobal(query: string, options: { types?: string[]; limit?: number } = {}) {
  const params = new URLSearchParams();
  params.set('q', query.trim());
  if (options.types?.length) params.set('types', options.types.join(','));
  if (options.limit) params.set('limit', String(options.limit));
  const res = await fetchJson<{ ok: true; hits: GlobalSearchHit[]; total: number }>(
    apiUrl(`/api/search?${params.toString()}`),
  );
  return res.hits;
}
