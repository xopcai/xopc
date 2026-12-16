import { z } from 'zod';

// Offline fixture. The host has already checked permissions and resolved resource identities.
type Partition = {
  subscription: string;
  revision: number;
  transcript: string;
  resource: string;
  intent: string;
};

export function partitionKey(p: Partition) {
  return JSON.stringify([p.subscription, p.revision, p.transcript, p.resource, p.intent]);
}

export type Signal = {
  event: string;
  receivedMs: number;
  urgent?: boolean;
};

// IDs are namespaced by the host. Ingestion already rejected identity conflicts.
export function collect(signals: readonly Signal[], quietMs = 15_000, maxWaitMs = 90_000) {
  const members = new Set<string>();
  let deadline = Infinity;
  let consumed = 0;
  for (const { event, receivedMs, urgent } of signals) {
    if (receivedMs >= deadline) break;
    if (!members.has(event)) {
      members.add(event);
      deadline = urgent ? receivedMs : Math.min(signals[0].receivedMs + maxWaitMs, receivedMs + quietMs);
    }
    consumed++;
  }
  return { members: [...members], deadline, remaining: signals.slice(consumed) };
}

const resultSchema = z.strictObject({
  items: z.array(z.strictObject({
    eventId: z.string(),
    decision: z.enum(['ignore', 'observe', 'continue', 'execute', 'ask_user']),
    evidenceRefs: z.array(z.string()),
  })).min(1),
  presentation: z.union([
    z.strictObject({ kind: z.literal('silent'), reason: z.enum(['already_handled', 'no_update', 'observed']) }),
    z.strictObject({ kind: z.enum(['message', 'question']), text: z.string().trim().min(1).refine(t => t !== 'NO_REPLY') }),
  ]),
});

type HostContext = {
  members: readonly string[];
  allowedRefs: ReadonlySet<string>;
  resultRefs: ReadonlySet<string>;
  mustReport?: boolean;
  blocked?: boolean;
};

// Validate host constraints only. The agent supplies every semantic decision.
export function validateDecision(context: HostContext, output: unknown) {
  const { items, presentation } = resultSchema.parse(output);
  const remaining = new Set(context.members);
  if (context.blocked) throw new Error('Unsettled execution');
  for (const item of items) {
    if (!remaining.delete(item.eventId)) throw new Error('Invalid member');
    if (!item.evidenceRefs.every(ref => context.allowedRefs.has(ref))) throw new Error('Unknown evidence');
    if ((item.decision === 'continue' || item.decision === 'execute'
      || (presentation.kind === 'silent' && presentation.reason === 'already_handled'))
      && !item.evidenceRefs.some(ref => context.resultRefs.has(ref))) throw new Error('Missing result');
  }
  if (remaining.size) throw new Error('Incomplete batch');
  if (items.some(item => item.decision === 'ask_user') !== (presentation.kind === 'question')) {
    throw new Error('Question mismatch');
  }
  if (context.mustReport && presentation.kind === 'silent') throw new Error('Required delivery');
  return presentation;
}
