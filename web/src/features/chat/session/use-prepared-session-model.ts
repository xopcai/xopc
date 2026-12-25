import { chooseModelThinking, modelPreferenceForAgent } from '@xopcai/gateway-contract';
import { useCallback, useMemo, useRef, useState } from 'react';
import useSWR from 'swr';

import { fetchAgentRuntimeModelsCached, fetchConfiguredModelsCached } from '@/features/chat/api/registry-api';
import {
  writeStickyApprovalTier,
  type ApprovalTier,
  type PreparedApprovalPolicy,
} from '@/features/chat/composer/composer-approval-tier-control';
import { fetchGatewayAgentEffectiveConfig } from '@/features/settings/agents-admin-api';
import type { ExternalAgentKind } from '@/features/settings/types/agent-gateway';
import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';

import { DEFAULT_THINKING } from './chat-session-defaults';
import { readNewSessionPreferences, rememberAgentModel } from './new-session-preferences';
import type { ProjectSessionPreparation } from './use-chat-session-init';

type Selection = { model: string; thinkingLevel: string; serviceTier?: string };

/** Resolve a concrete selection before a project chat allocates its session or environment. */
export function usePreparedSessionModel(
  preparation: ProjectSessionPreparation | null,
  externalRuntime?: ExternalAgentKind,
  agentsReady = true,
  defaultApprovalTier?: ApprovalTier,
) {
  const token = useGatewayStore((state) => state.conversationId);
  const baseUrl = useGatewayStore((state) => state.baseUrl);
  const [edited, setEdited] = useState<{ preparation: ProjectSessionPreparation; selection: Selection } | null>(null);
  const [approvalEdited, setApprovalEdited] = useState<{
    preparation: ProjectSessionPreparation;
    approvalTier?: ApprovalTier;
    mode: 'default' | 'plan';
  } | null>(null);
  const { data, error } = useSWR(
    preparation && agentsReady
      ? ['prepared-session-model', baseUrl, token, preparation.agentId, preparation.create, externalRuntime ?? 'builtin']
      : null,
    async () => {
      const preference = modelPreferenceForAgent(readNewSessionPreferences(), preparation!.agentId);
      if (externalRuntime) {
        const runtimePayload = await fetchAgentRuntimeModelsCached(preparation!.agentId);
        const models = runtimePayload.models;
        const preferredRef = preference?.modelRef?.trim();
        const selected = (preferredRef ? models.find((model) => model.id === preferredRef) : undefined)
          ?? models.find((model) => model.id === runtimePayload.defaultModel)
          ?? models[0];
        const modelId = selected?.id ?? runtimePayload.defaultModel ?? externalRuntime;
        return {
          models,
          selection: {
            model: modelId,
            thinkingLevel: selected?.thinking
              ? chooseModelThinking(selected.thinking, preference?.thinkingLevel, preference?.thinkingByModel?.[modelId])
              : preference?.thinkingLevel ?? DEFAULT_THINKING,
          },
        };
      }
      const models = await fetchConfiguredModelsCached();
      const preferredRef = preference?.modelRef?.trim();
      const findBuiltinModel = (ref: string) => {
        const matches = models.filter((model) => model.id === ref || model.id.endsWith(`/${ref}`));
        return models.find((model) => model.id === ref) ?? (matches.length === 1 ? matches[0] : undefined);
      };
      const preferredMatch = preferredRef ? findBuiltinModel(preferredRef) : undefined;
      const usePreference = Boolean(preferredRef && (preferredMatch || preferredRef.includes('/')));
      const modelRef = usePreference
        ? preferredRef!
        : await fetchGatewayAgentEffectiveConfig(preparation!.agentId)
            .then((result) => result.config.models.chat.primary);
      const selected = usePreference ? preferredMatch : findBuiltinModel(modelRef);
      return {
        models,
        selection: {
          model: selected?.id ?? modelRef,
          thinkingLevel: selected?.thinking
            ? chooseModelThinking(selected.thinking, preference?.thinkingLevel, preference?.thinkingByModel?.[selected.id])
            : preference?.thinkingLevel ?? DEFAULT_THINKING,
        },
      };
    },
    { revalidateOnFocus: false },
  );
  const externalFallback: Selection | undefined = externalRuntime ? { model: externalRuntime, thinkingLevel: DEFAULT_THINKING } : undefined;
  const selection: Selection | undefined = (edited?.preparation === preparation ? edited?.selection : data?.selection) ?? externalFallback;
  const selected = data?.models.find((model) => model.id === selection?.model);
  const ready = Boolean(externalRuntime) || Boolean(selection?.model && selected);
  const explicitlySelected = edited?.preparation === preparation;
  const latest = useRef({ preparation, selection, ready, explicitlySelected, approvalEdited });
  latest.current = { preparation, selection, ready, explicitlySelected, approvalEdited };

  // Keep preparation identity stable when editing the model, so the environment choice survives.
  const prepared = useMemo<ProjectSessionPreparation | null>(() => preparation && ({
    ...preparation,
    create: async (mode, _config, onOpened) => {
      const current = latest.current;
      if (current.preparation !== preparation || !current.ready || !current.selection) {
        throw new Error('Model configuration is not ready');
      }
      const config = {
        model: current.selection.model,
        thinkingLevel: current.selection.thinkingLevel,
        ...(current.selection.serviceTier ? { serviceTier: current.selection.serviceTier } : {}),
      };
      const pendingApproval = current.approvalEdited?.preparation === preparation ? current.approvalEdited : null;
      if (pendingApproval?.approvalTier) {
        writeStickyApprovalTier(pendingApproval.approvalTier);
      }
      const key = await preparation.create(mode, config, onOpened);
      if (current.explicitlySelected) {
        rememberAgentModel(preparation.agentId, { modelRef: config.model, thinkingLevel: config.thinkingLevel });
      }
      if (pendingApproval && (pendingApproval.approvalTier !== undefined || pendingApproval.mode !== 'default')) {
        const res = await fetchJson<{
          ok: boolean;
          payload?: { approvalTier?: ApprovalTier };
        }>(apiUrl(`/api/sessions/${encodeURIComponent(key)}/interaction-policy`), {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(pendingApproval.approvalTier !== undefined ? { approvalTier: pendingApproval.approvalTier } : {}),
            ...(pendingApproval.mode !== 'default' ? { mode: pendingApproval.mode } : {}),
          }),
        });
        if (!res.ok) {
          throw new Error('Failed to apply approval policy');
        }
        const resolvedTier = res.payload?.approvalTier ?? pendingApproval.approvalTier;
        if (resolvedTier) {
          writeStickyApprovalTier(resolvedTier);
        }
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('session-interaction-policy-updated', {
            detail: { conversationId: key, approvalTier: resolvedTier },
          }));
        }
      }
      return key;
    },
  } satisfies ProjectSessionPreparation), [preparation]);

  const changeApprovalPolicy = useCallback((patch: { approvalTier?: ApprovalTier; mode?: 'default' | 'plan' }) => {
    if (!preparation) return;
    setApprovalEdited((prev) => {
      const base = prev?.preparation === preparation
        ? prev
        : { preparation, approvalTier: undefined, mode: 'default' as const };
      return {
        preparation,
        approvalTier: patch.approvalTier !== undefined ? patch.approvalTier : base.approvalTier,
        mode: patch.mode !== undefined ? patch.mode : base.mode,
      };
    });
  }, [preparation]);

  const preparedApprovalPolicy = useMemo<PreparedApprovalPolicy | undefined>(() => {
    if (!preparation) return undefined;
    const active = approvalEdited?.preparation === preparation ? approvalEdited : null;
    return {
      approvalTier: active?.approvalTier,
      ...(defaultApprovalTier ? { defaultApprovalTier } : {}),
      mode: active?.mode ?? 'default',
      onChange: changeApprovalPolicy,
    };
  }, [preparation, approvalEdited, changeApprovalPolicy, defaultApprovalTier]);

  const change = async (modelId: string, level?: string) => {
    if (!preparation || !data) throw new Error('Model configuration is not ready');
    const model = data.models.find((item) => item.id === modelId);
    if (!model) throw new Error('Model is unavailable');
    const remembered = modelPreferenceForAgent(readNewSessionPreferences(), preparation.agentId)?.thinkingByModel?.[modelId];
    const thinkingLevel = model.thinking
      ? chooseModelThinking(model.thinking, level ?? selection?.thinkingLevel, level === undefined ? remembered : undefined)
      : level ?? selection?.thinkingLevel ?? DEFAULT_THINKING;
    const retainedTier = selection?.serviceTier
      && (selection.serviceTier === 'default' || model.serviceTiers?.some((tier) => tier.id === selection.serviceTier))
      ? selection.serviceTier
      : undefined;
    setEdited({
      preparation,
      selection: {
        model: modelId,
        thinkingLevel,
        ...(retainedTier ? { serviceTier: retainedTier } : {}),
      },
    });
  };

  const changeServiceTier = async (tier: string) => {
    if (!preparation || !selection) throw new Error('Model configuration is not ready');
    const normalized = tier.trim();
    setEdited({
      preparation,
      selection: {
        ...selection,
        serviceTier: normalized || 'default',
      },
    });
  };

  return {
    preparation: prepared,
    model: selection?.model ?? '',
    thinkingLevel: selection?.thinkingLevel ?? DEFAULT_THINKING,
    serviceTier: selection?.serviceTier ?? 'default',
    modelSupportsThinking: Boolean(selected?.reasoning || (selected?.thinking && selected.thinking.mode !== 'none')),
    ready,
    error,
    onModelChange: (model: string, level?: string) => change(model, level),
    onThinkingChange: (level: string) => change(selection?.model ?? '', level),
    onServiceTierChange: changeServiceTier,
    preparedApprovalPolicy,
  };
}
