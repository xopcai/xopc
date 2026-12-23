import { isAgentCatalogCacheKey } from '@/features/gateway/agent-catalog-cache';
import { revalidateGatewayConfig } from '@/features/gateway/gateway-config-swr';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

import type {
  AgentOverride,
  AgentProfileFileEntry,
  AgentModelsOverride,
  AgentProfile,
  ExternalAgentExecution,
  ExternalRuntimeAuthFlowSnapshot,
  ExternalRuntimeAuthMode,
  ExternalRuntimeFastDetection,
  ExternalRuntimeProbeResult,
  QuickSetupExternalRuntimeItem,
  QuickSetupExternalRuntimesPayload,
  SkillOverride,
  ToolPolicy,
  GatewayAgentEffectiveConfigPayload,
  GatewayAgentRow,
  GatewayAgentsPayload,
} from './types/agent-gateway';

export type * from './types/agent-gateway';

export async function fetchGatewayAgents(): Promise<GatewayAgentsPayload> {
  const response = await fetchJson<{ payload?: GatewayAgentsPayload }>(apiUrl('/api/agents'));
  if (!response.payload?.defaultId || !Array.isArray(response.payload.agents)) {
    throw new Error('Invalid /api/agents response');
  }
  return response.payload;
}

export async function fetchGatewayAgentEffectiveConfig(agentId: string): Promise<GatewayAgentEffectiveConfigPayload> {
  const response = await fetchJson<{ payload?: GatewayAgentEffectiveConfigPayload }>(
    apiUrl(`/api/agents/${encodeURIComponent(agentId)}/effective-config`),
  );
  if (!response.payload?.config || !response.payload.sources) {
    throw new Error('Invalid effective agent config response');
  }
  return response.payload;
}

async function refresh(payload: GatewayAgentsPayload): Promise<void> {
  const { mutate } = await import('swr');
  await Promise.all([
    mutate('settings-gateway-agents', payload, { revalidate: false }),
    mutate('setup-checklist-agents', payload, { revalidate: false }),
    mutate(isAgentCatalogCacheKey),
    revalidateGatewayConfig(),
  ]);
}

export async function createGatewayAgent(body: {
  id?: string;
  profile: AgentProfile;
  workspace?: string;
  execution?: AgentOverride['execution'];
}): Promise<GatewayAgentsPayload & { createdAgentId: string }> {
  const response = await fetchJson<{ payload?: { agentId: string; agents: GatewayAgentsPayload } }>(apiUrl('/api/agents'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.payload?.agentId || !response.payload.agents) throw new Error('Invalid create agent response');
  await refresh(response.payload.agents);
  return { ...response.payload.agents, createdAgentId: response.payload.agentId };
}

export async function updateGatewayAgent(
  agentId: string,
  patch: Partial<Omit<AgentOverride, 'id' | 'enabled' | 'workspace' | 'models' | 'skills' | 'tools' | 'toolAllowlist' | 'runtime' | 'specialistProfile' | 'execution'>> & {
    expectedRevision?: number;
    specialistProfile?: AgentOverride['specialistProfile'] | null;
    workspace?: string | null;
    models?: AgentModelsOverride | null;
    skills?: SkillOverride | null;
    tools?: Record<string, ToolPolicy> | null;
    toolAllowlist?: string[] | null;
    runtime?: AgentOverride['runtime'] | null;
    execution?: ExternalAgentExecution;
    setDefault?: boolean;
  },
): Promise<GatewayAgentsPayload> {
  const response = await fetchJson<{ payload?: GatewayAgentsPayload }>(apiUrl(`/api/agents/${encodeURIComponent(agentId)}`), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!response.payload) throw new Error('Invalid update agent response');
  await refresh(response.payload);
  return response.payload;
}

export async function updateTuiDefaultAgent(agentId: string | null): Promise<string | undefined> {
  const response = await fetchJson<{ payload?: { config?: { tui?: { defaultAgent?: string } } } }>(
    apiUrl('/api/config'),
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tui: { defaultAgent: agentId } }),
    },
  );
  await revalidateGatewayConfig();
  return response.payload?.config?.tui?.defaultAgent;
}

export async function uploadGatewayAgentAvatar(agentId: string, image: { base64: string; mimeType: string }): Promise<void> {
  await fetchJson(apiUrl(`/api/agents/${encodeURIComponent(agentId)}/avatar`), {
    method: 'PUT',
    body: JSON.stringify({ base64: image.base64, mimeType: image.mimeType }),
  });
}

export async function deleteGatewayAgent(agentId: string, purge = false): Promise<GatewayAgentsPayload> {
  const response = await fetchJson<{ payload?: { agents: GatewayAgentsPayload } }>(
    apiUrl(`/api/agents/${encodeURIComponent(agentId)}${purge ? '?purge=1' : ''}`),
    { method: 'DELETE' },
  );
  if (!response.payload?.agents) throw new Error('Invalid delete agent response');
  await refresh(response.payload.agents);
  return response.payload.agents;
}

export async function fetchAgentProfileFiles(agentId: string): Promise<{
  agentId: string;
  profileDir: string;
  files: AgentProfileFileEntry[];
}> {
  const response = await fetchJson<{
    payload?: { agentId: string; profileDir?: string; files: AgentProfileFileEntry[] };
  }>(apiUrl(`/api/agents/${encodeURIComponent(agentId)}/files`));
  const payload = response.payload;
  const profileDir = typeof payload?.profileDir === 'string' ? payload.profileDir.trim() : '';
  if (!payload?.files || !profileDir) throw new Error('Invalid agent profile files response');
  return { agentId: payload.agentId, profileDir, files: payload.files };
}

export async function fetchAgentProfileFileContent(agentId: string, name: string): Promise<string> {
  const response = await fetchJson<{ payload?: { content?: string } }>(
    apiUrl(`/api/agents/${encodeURIComponent(agentId)}/files/${encodeURIComponent(name)}`),
  );
  const content = response.payload?.content;
  if (typeof content !== 'string') throw new Error('Invalid agent profile file response');
  return content;
}

export async function saveAgentProfileFileContent(agentId: string, name: string, content: string): Promise<void> {
  await fetchJson(apiUrl(`/api/agents/${encodeURIComponent(agentId)}/files/${encodeURIComponent(name)}`), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ content }),
  });
}

export async function fetchExternalAgentRuntimesFast(): Promise<ExternalRuntimeFastDetection[]> {
  const response = await fetchJson<{ payload?: { runtimes?: ExternalRuntimeFastDetection[] } }>(
    apiUrl('/api/agents/external-runtimes?mode=fast'),
  );
  if (!Array.isArray(response.payload?.runtimes)) {
    throw new Error('Invalid /api/agents/external-runtimes?mode=fast response');
  }
  return response.payload.runtimes;
}

export async function fetchExternalAgentRuntimes(options?: {
  refresh?: boolean;
  timeoutMs?: number;
}): Promise<ExternalRuntimeProbeResult[]> {
  const params = new URLSearchParams();
  if (options?.refresh) params.set('refresh', '1');
  if (typeof options?.timeoutMs === 'number' && Number.isFinite(options.timeoutMs)) {
    params.set('timeoutMs', String(Math.round(options.timeoutMs)));
  }
  const query = params.toString();
  const response = await fetchJson<{ payload?: { runtimes?: ExternalRuntimeProbeResult[] } }>(
    apiUrl(`/api/agents/external-runtimes${query ? `?${query}` : ''}`),
  );
  if (!Array.isArray(response.payload?.runtimes)) {
    throw new Error('Invalid /api/agents/external-runtimes response');
  }
  return response.payload.runtimes;
}

export async function quickSetupExternalAgentRuntimes(
  items: QuickSetupExternalRuntimeItem[],
): Promise<QuickSetupExternalRuntimesPayload> {
  const response = await fetchJson<{ payload?: QuickSetupExternalRuntimesPayload }>(
    apiUrl('/api/agents/external-runtimes/quick-setup'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items }),
    },
  );
  if (!response.payload?.agents || !Array.isArray(response.payload.results)) {
    throw new Error('Invalid /api/agents/external-runtimes/quick-setup response');
  }
  await refresh(response.payload.agents);
  return response.payload;
}

export async function probeExternalAgentRuntime(
  execution: ExternalAgentExecution,
): Promise<ExternalRuntimeProbeResult> {
  const response = await fetchJson<{ payload?: { runtime?: ExternalRuntimeProbeResult } }>(
    apiUrl('/api/agents/external-runtimes/probe'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ execution }),
    },
  );
  if (!response.payload?.runtime) {
    throw new Error('Invalid /api/agents/external-runtimes/probe response');
  }
  return response.payload.runtime;
}

export async function startExternalRuntimeAuth(input: {
  execution: ExternalAgentExecution;
  mode?: ExternalRuntimeAuthMode;
  apiKey?: string;
}): Promise<ExternalRuntimeAuthFlowSnapshot> {
  const response = await fetchJson<{ payload?: { flow?: ExternalRuntimeAuthFlowSnapshot } }>(
    apiUrl('/api/agents/external-runtimes/auth/start'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    },
  );
  if (!response.payload?.flow) {
    throw new Error('Invalid /api/agents/external-runtimes/auth/start response');
  }
  return response.payload.flow;
}

export async function fetchExternalRuntimeAuthFlow(flowId: string): Promise<ExternalRuntimeAuthFlowSnapshot> {
  const response = await fetchJson<{ payload?: { flow?: ExternalRuntimeAuthFlowSnapshot } }>(
    apiUrl(`/api/agents/external-runtimes/auth/${encodeURIComponent(flowId)}`),
  );
  if (!response.payload?.flow) {
    throw new Error('Invalid external runtime auth status response');
  }
  return response.payload.flow;
}

export async function respondExternalRuntimeAuthFlow(
  flowId: string,
  value: string,
): Promise<ExternalRuntimeAuthFlowSnapshot> {
  const response = await fetchJson<{ payload?: { flow?: ExternalRuntimeAuthFlowSnapshot } }>(
    apiUrl(`/api/agents/external-runtimes/auth/${encodeURIComponent(flowId)}/respond`),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value }),
    },
  );
  if (!response.payload?.flow) {
    throw new Error('Invalid external runtime auth respond response');
  }
  return response.payload.flow;
}

export async function cancelExternalRuntimeAuthFlow(flowId: string): Promise<void> {
  await fetchJson(apiUrl(`/api/agents/external-runtimes/auth/${encodeURIComponent(flowId)}/cancel`), {
    method: 'POST',
  });
}

export async function logoutExternalAgentRuntime(
  execution: ExternalAgentExecution,
): Promise<ExternalRuntimeProbeResult> {
  const response = await fetchJson<{ payload?: { runtime?: ExternalRuntimeProbeResult } }>(
    apiUrl('/api/agents/external-runtimes/auth/logout'),
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ execution }),
    },
  );
  if (!response.payload?.runtime) {
    throw new Error('Invalid /api/agents/external-runtimes/auth/logout response');
  }
  return response.payload.runtime;
}

export function agentDisplayName(agent: GatewayAgentRow): string {
  return agent.name;
}
