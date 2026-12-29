import { useEffect } from 'react';
import { ChatScheduleUpdatedEventSchema, UiSurfaceStateSnapshotSchema } from '@xopcai/gateway-contract';
import { useSWRConfig } from 'swr';

import {
  applyChatScheduleListPresence,
  clearChatSchedulePresence,
} from '@/features/chat/schedules/chat-schedule-presence-store';
import { useUiSurfaceStore } from '@/features/chat/ui-surface/ui-surface-store';

import { clearChatSkillsCache, clearSkillPaletteCaches } from '@/features/chat/palette/command-palette-api';
import { invalidateConfiguredModelsCache } from '@/features/chat/api/registry-api';
import { clearConnectorPaletteCache } from '@/features/search/global-command-palette/connector-palette-api';
import { startChatRunStateBridge } from '@/features/chat/session/chat-run-state-bridge';
import { startAgentRunStreamEventBridge } from '@/features/gateway/agent-run-stream-event-bridge';
import { bumpAgentAvatarCacheRevision } from '@/features/agents/agent-avatar-cache';
import { isAgentCatalogCacheKey } from '@/features/gateway/agent-catalog-cache';
import { configReloadSection, isSkillCatalogConfigReload } from '@/features/gateway/config-reload-event';
import { useGatewayRealtime } from '@/features/gateway/use-gateway-realtime';
import { subscribeRealtimeTopic } from '@/features/gateway/gateway-realtime';
import { createResourceChangeConsumer, isResourceCacheKey } from '@/features/gateway/resource-change';
import { dispatchAppEvent, subscribeAppEvent } from '@/lib/app-events';
import { isCloudModeEnabled } from '@/lib/cloud-mode';
import { fetchJson } from '@/lib/fetch';
import { queryKeys, type ResourceCacheKind } from '@/lib/query-keys';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';

export function GatewayRealtimeBridge() {
  useGatewayRealtime();
  const { mutate } = useSWRConfig();
  const identity = useGatewayStore(state => state.conversationId);
  useEffect(() => startAgentRunStreamEventBridge(), []);
  useEffect(() => startChatRunStateBridge(), [identity]);
  useEffect(() => {
    clearChatSchedulePresence();
  }, [identity]);
  useEffect(() => {
    let disposed = false;
    let flushScheduled = false;
    const pendingKinds = new Set<ResourceCacheKind>();
    let projectWildcard = false;
    const pendingProjectIds = new Set<string>();
    let taskWildcard = false;
    const pendingTaskIds = new Set<string>();
    const pendingNoteIds = new Set<string>();

    const scheduleFlush = () => {
      if (flushScheduled) return;
      flushScheduled = true;
      queueMicrotask(() => {
        flushScheduled = false;
        if (disposed || pendingKinds.size === 0) return;
        const kinds = [...pendingKinds];
        const hasProject = pendingKinds.has('project');
        const hasTask = pendingKinds.has('task');
        const projectId = !projectWildcard && pendingProjectIds.size === 1
          ? [...pendingProjectIds][0]
          : undefined;
        const taskId = !taskWildcard && pendingTaskIds.size === 1
          ? [...pendingTaskIds][0]
          : undefined;
        const noteIds = [...pendingNoteIds];

        pendingKinds.clear();
        projectWildcard = false;
        pendingProjectIds.clear();
        taskWildcard = false;
        pendingTaskIds.clear();
        pendingNoteIds.clear();

        void mutate(key => kinds.some(kind => isResourceCacheKey(key, kind)));
        if (hasProject) dispatchAppEvent('project-resource-changed', { id: projectId });
        if (hasTask) dispatchAppEvent('task-updated', { id: taskId });
        for (const noteId of noteIds) {
          dispatchAppEvent('note-updated', { noteId });
        }
      });
    };

    const refresh = (kind: ResourceCacheKind, id?: string) => {
      pendingKinds.add(kind);
      if (kind === 'project') {
        if (id) pendingProjectIds.add(id);
        else projectWildcard = true;
      } else if (kind === 'task') {
        if (id) pendingTaskIds.add(id);
        else taskWildcard = true;
      }
      scheduleFlush();
    };

    const consume = createResourceChangeConsumer(change => {
      if (change.kind !== 'note' && change.kind !== 'task' && change.kind !== 'project') return;
      if (change.kind === 'note') pendingNoteIds.add(change.id);
      refresh(change.kind, change.id);
    });

    let generation = 0;
    let unsubscribe: Array<() => void> = [];
    const discover = async () => {
      const current = ++generation;
      unsubscribe.forEach(stop => stop());
      unsubscribe = [];
      try {
        const { capabilities } = await fetchJson<{ capabilities: Array<{ id: string }> }>(
          apiUrl(queryKeys.capabilities.operations()),
        );
        if (current !== generation || disposed) return;
        unsubscribe = (['note', 'task', 'project'] as const)
          .filter(kind => capabilities.some(item => item.id === `xopc.${kind}s.list`))
          .map(kind => {
            const stop = subscribeRealtimeTopic(`resources:${kind}s`, {
              onEvent: event => { if (event.event === 'resource.changed') consume(event.topic, event.data); },
              onGap: () => refresh(kind),
            }, 0);
            refresh(kind);
            return stop;
          });
      } catch { /* Re-discover on the next authenticated connection. */ }
    };

    if (identity) void discover();
    const stopConnected = subscribeAppEvent('gateway-realtime-connected', () => {
      void discover();
    });

    return () => {
      disposed = true;
      generation++;
      unsubscribe.forEach(stop => stop());
      stopConnected();
    };
  }, [mutate, identity]);

  useEffect(() => {
    const refreshModels = () => {
      void invalidateConfiguredModelsCache();
      void mutate(apiUrl('/api/providers/meta'));
      void mutate(key => Array.isArray(key) && ['model-use-choices', 'capability-service-connections'].includes(key[0]));
    };
    const stopModelUpdates = (['models-json-updated', 'models-json-reloaded', 'model-catalog-updated', 'provider-auth-changed'] as const)
      .map(event => subscribeAppEvent(event, refreshModels));
    const stopAgentCatalog = subscribeAppEvent('agent-catalog', () => {
      clearChatSkillsCache();
      void mutate(isAgentCatalogCacheKey);
    });
    const stopConfigReload = subscribeAppEvent('config-reload', detail => {
      clearConnectorPaletteCache();
      const section = configReloadSection(detail);
      if (section === 'skills') clearSkillPaletteCaches();
      else {
        if (isSkillCatalogConfigReload(detail)) clearSkillPaletteCaches();
        void invalidateConfiguredModelsCache();
      }
    });
    const stopGap = subscribeAppEvent('realtime-gap', detail => {
      const topic = detail?.topic;
      if (topic === 'gateway') {
        clearSkillPaletteCaches();
        void invalidateConfiguredModelsCache();
      }
      if (topic === 'gateway' || topic === 'sessions') {
        clearChatSchedulePresence();
        void mutate(() => true);
      }
    });
    const onGatewayRecovered = () => {
      clearSkillPaletteCaches();
      clearChatSchedulePresence();
      void invalidateConfiguredModelsCache();
      void mutate(() => true);
    };
    window.addEventListener('gateway-recovered', onGatewayRecovered);
    const stopScheduleUpdated = subscribeAppEvent('session-schedule-updated', detail => {
      const parsed = ChatScheduleUpdatedEventSchema.safeParse(detail);
      if (!parsed.success) return;
      const list = parsed.data.schedules ?? (parsed.data.schedule ? [parsed.data.schedule] : []);
      applyChatScheduleListPresence(parsed.data.conversationId, list);
    });
    const stopAgentAvatar = subscribeAppEvent('agent-avatar-updated', detail => {
      const agentId = detail?.agentId?.trim();
      if (agentId) bumpAgentAvatarCacheRevision(agentId);
      void mutate(isAgentCatalogCacheKey);
    });
    const stopUiSurface = subscribeAppEvent('ui-surface-updated', detail => {
      const parsed = UiSurfaceStateSnapshotSchema.safeParse(detail);
      if (!parsed.success) return;
      useUiSurfaceStore.getState().applyServerSnapshot({
        surfaceId: parsed.data.surfaceId,
        title: parsed.data.title,
        status: parsed.data.status,
        closeReason: parsed.data.closeReason,
        revision: parsed.data.revision,
        dataPatches: parsed.data.dataPatches,
        lastSubmission: parsed.data.lastSubmission,
        hydrated: true,
      });
    });
    return () => {
      stopModelUpdates.forEach(stop => stop());
      stopAgentCatalog();
      stopAgentAvatar();
      stopUiSurface();
      stopConfigReload();
      stopScheduleUpdated();
      stopGap();
      window.removeEventListener('gateway-recovered', onGatewayRecovered);
    };
  }, [mutate]);

  useEffect(() => {
    if (!isCloudModeEnabled() || !identity) return;
    let lastRefreshAt = 0;
    const refresh = (force = false) => {
      const now = Date.now();
      if (!force && now - lastRefreshAt < 10_000) return;
      lastRefreshAt = now;
      void useGatewayStore.getState().refreshCloudBootstrap();
    };

    try {
      const url = new URL(window.location.href);
      if (url.searchParams.get('topup') === 'done') {
        url.searchParams.delete('topup');
        window.history.replaceState(null, '', url.pathname + url.search + url.hash);
        refresh(true);
      }
    } catch {
      /* ignore URL parsing failures */
    }

    const onFocus = () => refresh(false);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh(false);
    };
    const onRunFinished = () => refresh(false);
    const stopConnected = subscribeAppEvent('gateway-realtime-connected', () => refresh(false));
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('run-completed', onRunFinished);
    window.addEventListener('agent-run-ended', onRunFinished);
    return () => {
      stopConnected();
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('run-completed', onRunFinished);
      window.removeEventListener('agent-run-ended', onRunFinished);
    };
  }, [identity]);

  return null;
}
