// Only trusted host code supplies scopes, matched subscriptions and verified resource IDs.
export type ResourceRef = readonly [namespace: string, kind: string, id: string, ...ids: string[]];

export function resourceKey(scope: string, ref: ResourceRef) {
  return JSON.stringify([scope, ref]);
}

export type Candidate = { id: string; processed: boolean };
type Direct = { id: string; current: boolean };
type Discovery = { complete: boolean; autoResume: boolean; allowCreate: boolean };
type Decision =
  | { kind: 'resume'; id: string }
  | { kind: 'confirm'; candidates: string[] }
  | { kind: 'ignore' | 'pause' | 'wait' | 'create' | 'inbox' };

// One resource and purpose per decision. History must stay lazy even for stale direct subscriptions.
export function chooseDestination(
  direct: readonly Direct[],
  discovery: Discovery | undefined,
  history: () => Candidate[],
): Decision {
  if (direct.some(match => !match.current)) return { kind: 'pause' };
  const targets = [...new Set(direct.map(match => match.id))];
  if (targets.length === 1) return { kind: 'resume', id: targets[0] };
  if (targets.length > 1) return { kind: 'confirm', candidates: targets };
  if (!discovery) return { kind: 'ignore' };
  if (!discovery.complete) return { kind: 'wait' };
  const candidates = history().sort((a, b) => Number(b.processed) - Number(a.processed));
  if (candidates.length === 1 && candidates[0].processed && discovery.autoResume) {
    return { kind: 'resume', id: candidates[0].id };
  }
  if (candidates.length) return { kind: 'confirm', candidates: candidates.map(candidate => candidate.id) };
  return { kind: discovery.allowCreate ? 'create' : 'inbox' };
}
