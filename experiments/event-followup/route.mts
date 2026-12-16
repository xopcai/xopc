// Policy inputs are host-owned. A source payload never selects an audience or a conversation.
export type Scope = { owner: string; boundary: string; purpose: string };
export type Anchor = readonly [namespace: string, ...parts: string[]];
export type Target =
  | { kind: 'fixed'; slot: string }
  | { kind: 'by_reference' }
  | { kind: 'window'; slot: string; bucket: string }
  | { kind: 'per_event' }
  | { kind: 'observe' };

export function resolveKeys(scope: Scope, target: Target, factId: string, verified: readonly Anchor[]) {
  const key = (...parts: unknown[]) => JSON.stringify([scope.owner, scope.boundary, scope.purpose, ...parts]);
  switch (target.kind) {
    case 'fixed': return [key('fixed', target.slot)];
    case 'window': return [key('window', target.slot, target.bucket)];
    case 'per_event': return [key('event', factId)];
    case 'by_reference': return [...new Set(verified.map(ref => key('ref', ref)))].sort();
    case 'observe': return [];
  }
}

export function chooseDestination(
  binding: { state: 'valid' | 'stale'; id: string } | undefined,
  candidates: readonly string[],
  allowCreate: boolean,
) {
  if (binding) return binding.state === 'valid'
    ? { kind: 'resume', id: binding.id } : { kind: 'pause' };
  if (candidates.length) return { kind: 'confirm', candidates };
  return { kind: allowCreate ? 'create' : 'inbox' };
}
