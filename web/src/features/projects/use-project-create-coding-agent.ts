import { useEffect, useMemo, useState } from 'react';
import useSWR from 'swr';

import { inferProjectDefaults } from '@/features/projects/api';
import { fetchGatewayAgents, type GatewayAgentRow } from '@/features/settings/agents-admin-api';
import { useGatewayStore } from '@/stores/gateway-store';

export const CODING_PROJECT_AGENT_ID = 'coder';

function isAgentEnabled(agent: GatewayAgentRow): boolean {
  return agent.effective?.enabled !== false && agent.override?.enabled !== false;
}

export function useProjectCreateCodingAgent({
  open,
  workspaceRoot,
}: {
  open: boolean;
  workspaceRoot: string;
}) {
  const token = useGatewayStore((state) => state.conversationId);
  const trimmedWorkspaceRoot = workspaceRoot.trim();
  const [selectedAgentId, setSelectedAgentId] = useState<string>('');

  const { data: agentsPayload } = useSWR(
    open && token ? ['project-create-agents', token] : null,
    fetchGatewayAgents,
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  const { coderAgent, externalCodingAgents } = useMemo(() => {
    const enabled = (agentsPayload?.agents ?? []).filter(isAgentEnabled);
    const coder = enabled.find((agent) => agent.id === CODING_PROJECT_AGENT_ID);
    const external = enabled.filter((agent) => Boolean(agent.override?.execution?.kind));
    return { coderAgent: coder, externalCodingAgents: external };
  }, [agentsPayload]);

  const hasBoundExternalAgents = externalCodingAgents.length > 0;

  const { data: inferred } = useSWR(
    open && token && trimmedWorkspaceRoot && hasBoundExternalAgents
      ? ['project-infer-defaults', token, trimmedWorkspaceRoot]
      : null,
    () => inferProjectDefaults({ workspaceRoot: trimmedWorkspaceRoot }),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  );

  const codingAgentOptions = useMemo(() => {
    const seen = new Set<string>();
    const list: GatewayAgentRow[] = [];
    for (const agent of [...(coderAgent ? [coderAgent] : []), ...externalCodingAgents]) {
      if (seen.has(agent.id)) continue;
      seen.add(agent.id);
      list.push(agent);
    }
    return list;
  }, [coderAgent, externalCodingAgents]);

  const showCodingAgentPicker = Boolean(
    trimmedWorkspaceRoot
      && hasBoundExternalAgents
      && inferred?.inference.kind === 'coding'
      && codingAgentOptions.length > 0,
  );

  const fallbackAgentId = useMemo(() => {
    const suggested = inferred?.defaultAgentId;
    if (suggested && codingAgentOptions.some((agent) => agent.id === suggested)) {
      return suggested;
    }
    return codingAgentOptions[0]?.id ?? '';
  }, [codingAgentOptions, inferred?.defaultAgentId]);

  useEffect(() => {
    if (!open || !trimmedWorkspaceRoot) {
      setSelectedAgentId('');
    }
  }, [open, trimmedWorkspaceRoot]);

  const effectiveAgentId = showCodingAgentPicker
    ? (selectedAgentId && codingAgentOptions.some((agent) => agent.id === selectedAgentId)
      ? selectedAgentId
      : fallbackAgentId)
    : undefined;

  return {
    showCodingAgentPicker,
    codingAgentOptions,
    selectedAgentId: effectiveAgentId ?? '',
    effectiveAgentId,
    setSelectedAgentId,
    resetSelectedAgentId: () => setSelectedAgentId(''),
  };
}
