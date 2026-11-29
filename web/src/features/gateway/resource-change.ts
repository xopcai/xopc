import { ResourceChangedSchema, type ResourceChanged } from '@xopcai/gateway-contract';

import { matchesResourceCacheKey, type ResourceCacheKind } from '@/lib/query-keys';

/** Events invalidate cached reads; they never replace newer resource state. */
export function createResourceChangeConsumer(notify: (change: ResourceChanged) => void) {
  const seen = new Set<string>();
  return (topic: string, data: unknown) => {
    const parsed = ResourceChangedSchema.safeParse(data);
    if (!parsed.success) return;
    const change = parsed.data;
    if (topic !== `resources:${change.kind}s` || seen.has(change.eventId)) return;
    seen.add(change.eventId);
    if (seen.size > 1024) seen.delete(seen.values().next().value!);
    notify(change);
  };
}

export function isResourceCacheKey(key: unknown, kind: ResourceCacheKind): boolean {
  return matchesResourceCacheKey(key, kind);
}
