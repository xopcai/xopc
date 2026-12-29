import { createHash } from 'node:crypto';

import type { SpecialistTaskRequirements } from '@xopcai/gateway-contract';

import { AgentCatalogRepository } from '../agent-catalog/repository.js';
import type { StoredAgent } from '../agent-catalog/types.js';
import { getCachedExternalRuntimeProbe } from '../agent/external/registry.js';
import { getSqliteDatabase } from '../storage/sqlite/transaction.js';
import { TaskContextRepository } from './task-context-repository.js';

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

type Requirements = Pick<SpecialistTaskRequirements, 'requiredSkills' | 'requiredTools'>;

export interface WorkerCapabilities {
  getAgentToolAvailability?: (agentId: string, tool: string) => { state: string };
  getAgentSkillAvailability?: (agentId: string, projectId?: string) => {
    skills: Array<{ name: string; availableForCurrentAgent: boolean }>;
  };
}

const EXTERNAL_NATIVE_CODING_TOOLS = new Set([
  'exec_command',
  'read_file',
  'write_file',
  'apply_patch',
  'grep',
  'find',
  'list_dir',
]);

function missingExternalCapability(
  agent: StoredAgent,
  requirements: Requirements,
  capabilities: WorkerCapabilities,
  projectId?: string,
): string | undefined {
  const execution = agent.execution;
  if (!execution) return undefined;
  const cachedProbe = getCachedExternalRuntimeProbe(execution);
  if (cachedProbe?.status === 'not_installed' || cachedProbe?.status === 'error') {
    return `external runtime ${execution.kind} (not installed or unavailable)`;
  }
  if (cachedProbe?.status === 'unauthenticated') {
    return `external runtime ${execution.kind} sign-in (open Agents Settings to connect)`;
  }
  for (const tool of requirements.requiredTools ?? []) {
    if (EXTERNAL_NATIVE_CODING_TOOLS.has(tool)) continue;
    if (tool === 'xopc_tool_execute') {
      if (execution.contextAccess === 'off') return `tool ${tool}`;
      continue;
    }
    if (capabilities.getAgentToolAvailability?.(agent.id, tool).state !== 'verified') return `tool ${tool}`;
  }
  if (requirements.requiredSkills?.length) {
    const skills = capabilities.getAgentSkillAvailability?.(agent.id, projectId).skills;
    for (const name of requirements.requiredSkills) {
      if (!skills?.some(skill => skill.name.toLowerCase() === name.toLowerCase() && skill.availableForCurrentAgent)) return `Skill ${name}`;
    }
  }
  return undefined;
}

function missingCapability(
  id: string,
  requirements: Requirements,
  capabilities: WorkerCapabilities,
  projectId?: string,
  agent?: StoredAgent,
) {
  if (agent?.execution) {
    return missingExternalCapability(agent, requirements, capabilities, projectId);
  }
  for (const tool of requirements.requiredTools ?? []) {
    if (capabilities.getAgentToolAvailability?.(id, tool).state !== 'verified') return `tool ${tool}`;
  }
  if (requirements.requiredSkills?.length) {
    const skills = capabilities.getAgentSkillAvailability?.(id, projectId).skills;
    for (const name of requirements.requiredSkills) {
      if (!skills?.some(skill => skill.name.toLowerCase() === name.toLowerCase() && skill.availableForCurrentAgent)) return `Skill ${name}`;
    }
  }
  return undefined;
}

export function resolveDelegatedAgentId(requestedAgentId?: string, projectId?: string,
  requirements: Requirements = {}, capabilities?: WorkerCapabilities): string {
  const catalog = new AgentCatalogRepository();
  const agents = catalog.list();
  const byId = new Map(agents.map(agent => [agent.id, agent]));
  const requested = requestedAgentId?.trim();
  const ready = (agent: typeof agents[number]) => agent.enabled !== false && agent.provisioningState === 'ready'
    && !isPersonalAgentId(agent.id);
  const missing = (id: string) => capabilities && missingCapability(id, requirements, capabilities, projectId, byId.get(id));
  if (requested) {
    const name = requested.toLowerCase();
    const exact = agents.find(agent => agent.id === requested);
    const matches = exact ? [exact] : agents.filter(agent => agent.id.toLowerCase() === name
      || agent.profile?.name?.trim().toLowerCase() === name);
    if (matches.length !== 1) throw new Error(`Unknown or ambiguous worker: ${requested}`);
    const agent = matches[0]!;
    if (!ready(agent)) throw new Error(`Worker is disabled or not ready: ${requested}`);
    const gap = missing(agent.id);
    if (gap) throw new Error(`Worker ${agent.id} lacks required ${gap}`);
    return agent.id;
  }
  const projectDefault = projectId && getSqliteDatabase().prepare('SELECT default_agent_id FROM projects WHERE project_id = ?')
    .get(projectId)?.default_agent_id;
  const pool = agents.filter(ready);
  if (pool.length) {
    const order = new Set([projectDefault, catalog.getSettings().defaultAgentId, 'main', ...pool.map(agent => agent.id)]);
    for (const id of order) {
      if (typeof id === 'string' && pool.some(agent => agent.id === id) && !missing(id)) return id;
    }
  }
  throw new Error('No ready worker meets the task requirements');
}

export function validateTaskWorker(taskId: string, id: string, projectId: string | undefined, capabilities: WorkerCapabilities) {
  const agent = new AgentCatalogRepository().get(id);
  if (!agent || agent.enabled === false || agent.provisioningState !== 'ready') throw new Error(`Worker is unavailable: ${id}`);
  const edge = new TaskContextRepository().list(taskId).find(item => item.metadata.kind === 'worker_requirements');
  const gap = missingCapability(id, edge?.metadata ?? {}, capabilities, projectId, agent);
  if (gap) throw new Error(`Worker ${id} lacks required ${gap}`);
}
