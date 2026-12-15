import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';

type Section = 'model' | 'instructions' | 'tools' | 'system' | 'user' | 'assistant' | 'tool' | 'other';
type Part = { hash: string; section: Section; folded: boolean };
export type RequestDiff = {
  firstChange: Section | 'initial' | 'append' | 'same' | 'shorter';
  commonParts: number;
  previousParts: number;
  folded: boolean;
  routingKeyChanged: boolean;
};

function part(section: Section, value: unknown): Part {
  const text = JSON.stringify(value) ?? '';
  return { section, hash: createHash('sha256').update(text).digest('hex'),
    folded: section === 'tool' && text.includes('[Earlier browser observation folded') };
}

function section(value: unknown): Section {
  const v = value as { role?: string; type?: string } | null;
  if (v?.type === 'function_call_output' || v?.role === 'tool') return 'tool';
  if (v?.type === 'function_call' || v?.type === 'reasoning' || v?.role === 'assistant') return 'assistant';
  if (v?.role === 'system' || v?.role === 'developer') return 'system';
  return v?.role === 'user' ? 'user' : 'other';
}

/** Compare serialized prompt components at fetch time. Never export request contents, IDs or hashes. */
export class RequestPrefixTrace {
  readonly diffs: RequestDiff[] = [];
  private previous?: Part[];
  private key?: string;

  observe(body: string) {
    const payload = JSON.parse(body);
    const history = payload?.messages ?? payload?.input;
    if (!Array.isArray(history) || !payload.model) return;
    const parts = [part('model', payload.model), part('instructions', payload.instructions ?? payload.system),
      part('tools', payload.tools), ...history.map(v => part(section(v), v))];
    const key = part('other', payload.prompt_cache_key).hash;
    const prev = this.previous;
    let i = 0;
    while (prev && i < prev.length && prev[i]!.hash === parts[i]?.hash) i++;
    this.diffs.push({
      firstChange: !prev ? 'initial' : i === prev.length ? (i === parts.length ? 'same' : 'append')
        : parts[i]?.section ?? 'shorter',
      commonParts: i, previousParts: prev?.length ?? 0, folded: !!parts[i]?.folded,
      routingKeyChanged: !!prev && this.key !== key,
    });
    this.previous = parts;
    this.key = key;
  }
}

const traces = new AsyncLocalStorage<RequestPrefixTrace>();

/** Opt-in instrumentation for the standalone benchmark process only. */
export function traceBenchmarkRequests() {
  const original = globalThis.fetch;
  const traced: typeof fetch = (input, init) => {
    const trace = traces.getStore();
    if (trace && typeof init?.body === 'string') {
      try { trace.observe(init.body); } catch { /* Non-JSON transport. */ }
    }
    return original(input, init);
  };
  globalThis.fetch = traced;
  return {
    run: (fn: () => Promise<void>) => traces.run(new RequestPrefixTrace(), fn),
    close() { if (globalThis.fetch === traced) globalThis.fetch = original; },
  };
}

export function currentRequestDiffs() { return traces.getStore()?.diffs; }
