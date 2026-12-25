import { useCallback, useMemo, useState } from 'react';
import useSWR from 'swr';

import { dispatchConfigReload } from '@/features/gateway/dispatch-config-reload';
import {
  fetchExternalAgentRuntimesFast,
  quickSetupExternalAgentRuntimes,
} from '@/features/settings/agents-admin-api';
import {
  EXTERNAL_AGENT_KINDS,
  type ExternalAgentKind,
  type ExternalContextAccess,
  type ExternalPermissionMode,
  type ExternalRuntimeFastDetection,
  type QuickSetupExternalRuntimesPayload,
} from '@/features/settings/types/agent-gateway';
import { useGatewayStore } from '@/stores/gateway-store';

export type QuickConnectExternalResult = {
  kind: ExternalAgentKind;
  agentId: string;
  created: boolean;
  reusedExisting: boolean;
  payload: QuickSetupExternalRuntimesPayload;
};

/**
 * Shared fast discovery of host-installed external coding runtimes (Codex / AGY / Claude Code).
 * Uses the synchronous `?mode=fast` probe with SWR deduplication so multiple surfaces
 * (Chat selector, Home composer, Projects, hot-detection banner) share one cached lookup.
 */
export function useExternalRuntimesFast(enabled = true) {
  const token = useGatewayStore((s) => s.conversationId);
  const baseUrl = useGatewayStore((s) => s.baseUrl);
  const swr = useSWR<ExternalRuntimeFastDetection[]>(
    enabled && token ? ['external-runtimes-fast', baseUrl, token] : null,
    () => fetchExternalAgentRuntimesFast(),
    {
      revalidateOnFocus: false,
      shouldRetryOnError: false,
      dedupingInterval: 60_000,
    },
  );

  const installedKinds = useMemo<ExternalAgentKind[]>(() => {
    const installed = new Set(
      (swr.data ?? [])
        .filter((entry) => entry.installed)
        .map((entry) => entry.kind),
    );
    return EXTERNAL_AGENT_KINDS.filter((kind) => installed.has(kind));
  }, [swr.data]);

  return {
    runtimes: swr.data ?? [],
    installedKinds,
    isLoading: swr.isLoading,
    mutate: swr.mutate,
  };
}

/**
 * Idempotent one-click connection for a host external coding runtime.
 * Dispatches `config-reload` on success so Chat selector, Agents directory,
 * and Welcome readiness refresh automatically.
 */
export function useQuickConnectExternalRuntime() {
  const [connectingKind, setConnectingKind] = useState<ExternalAgentKind | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);

  const connect = useCallback(async (
    kind: ExternalAgentKind,
    options?: {
      permissionMode?: ExternalPermissionMode;
      contextAccess?: ExternalContextAccess;
    },
  ): Promise<QuickConnectExternalResult> => {
    setConnectingKind(kind);
    setConnectError(null);
    try {
      const payload = await quickSetupExternalAgentRuntimes([
        {
          kind,
          permissionMode: options?.permissionMode ?? 'full_access',
          contextAccess: options?.contextAccess ?? 'read_write',
        },
      ]);
      const result = payload.results.find((entry) => entry.kind === kind);
      if (!result || result.status !== 'ok' || !result.agentId) {
        throw new Error(result?.error || `Failed to connect ${kind}`);
      }
      dispatchConfigReload();
      return {
        kind,
        agentId: result.agentId,
        created: result.created,
        reusedExisting: Boolean(result.reusedExisting),
        payload,
      };
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      setConnectError(message);
      throw cause;
    } finally {
      setConnectingKind(null);
    }
  }, []);

  return {
    connectingKind,
    connectError,
    clearConnectError: () => setConnectError(null),
    connect,
  };
}
