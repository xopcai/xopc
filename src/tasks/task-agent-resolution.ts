import { createHash } from 'node:crypto';

import { AgentCatalogRepository } from '../agent-catalog/repository.js';
import { resolveDefaultAgentId } from '../agent/agent-scope.js';

function isPersonalAgentId(id: string): boolean {
  return id.startsWith('assistant-') || id.startsWith('personal-');
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** Deterministic request hash for delegation idempotency keys. */
export function selectionRequestHash(value: unknown): string {
  return createHash('sha256').update(canonicalJson(value)).digest('hex');
}

/**
 * Resolve the target worker agent synchronously without an async allocation queue.
 * Preference order: explicit requestedAgentId (exact id or unique case-insensitive id/name) ->
 * 'main' -> default configured agent -> first enabled non-personal agent -> 'main'.
 */
export function resolveDelegatedAgentId(requestedAgentId?: string): string {
  const requested = requestedAgentId?.trim();
  let enabled: ReturnType<AgentCatalogRepository['list']>;
  try {
    enabled = new AgentCatalogRepository()
      .list()
      .filter((agent) => agent.enabled !== false && !isPersonalAgentId(agent.id));
  } catch {
    return requested || 'main';
  }
  const ready = enabled.filter((agent) => agent.provisioningState === 'ready');
  const pool = ready.length > 0 ? ready : enabled;

  if (requested) {
    const exact = pool.find((agent) => agent.id === requested) ?? enabled.find((agent) => agent.id === requested);
    if (exact) return exact.id;
    const lowered = requested.toLowerCase();
    const matched = pool.filter(
      (agent) => agent.id.toLowerCase() === lowered || agent.profile?.name?.trim().toLowerCase() === lowered,
    );
    if (matched.length === 1) return matched[0]!.id;
  }

  const main = enabled.find((agent) => agent.id === 'main');
  if (main) return main.id;

  try {
    const fallbackDefault = resolveDefaultAgentId();
    const defaultAgent = pool.find((agent) => agent.id === fallbackDefault);
    if (defaultAgent) return defaultAgent.id;
  } catch { /* Fall back when catalog settings are not initialized in minimal tests. */ }

  return pool[0]?.id ?? 'main';
}
