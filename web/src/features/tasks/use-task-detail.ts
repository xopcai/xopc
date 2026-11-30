import { TaskChangedEventSchema, type TaskChangedEvent } from '@xopcai/gateway-contract';
import { useEffect, useRef, useState } from 'react';
import useSWR, { type SWRConfiguration } from 'swr';

import { ensureTaskConversation, fetchTask, type TaskDetail } from '@/features/tasks/home-api';
import { queryKeys } from '@/lib/query-keys';
import { useGatewayStore } from '@/stores/gateway-store';

export function taskDetailSWRKey(taskId: string, token: string | undefined): readonly [string, string, string] | null {
  return taskId ? queryKeys.tasks.detail(taskId, token) : null;
}

export function shouldRefreshTaskDetailFromChange(
  currentVersion: number | undefined,
  change: TaskChangedEvent,
): boolean {
  return change.source !== 'user' || currentVersion === undefined || change.version > currentVersion;
}

export function useTaskDetailQuery(taskId: string, options?: SWRConfiguration<TaskDetail>) {
  const token = useGatewayStore((state) => state.conversationId);
  return useSWR(taskDetailSWRKey(taskId, token), () => fetchTask(taskId), options);
}

export function useTaskDetail(taskId: string, { ensureConversation = true } = {}) {
  const [lastChange, setLastChange] = useState<TaskChangedEvent | null>(null);
  const [conversationLoading, setConversationLoading] = useState(false);
  const [conversationError, setConversationError] = useState<unknown>(null);
  const ensureMarkerRef = useRef('');
  const currentVersionRef = useRef<number | undefined>(undefined);
  const swr = useTaskDetailQuery(taskId, {
    keepPreviousData: false,
    revalidateOnFocus: true,
    revalidateOnReconnect: true,
    refreshInterval: (latest) => latest && [
      'allocating', 'queued', 'running', 'waiting', 'verifying',
    ].includes(latest.operationalState)
      ? 5_000
      : 0,
  });
  currentVersionRef.current = swr.data?.task.version;

  useEffect(() => {
    setLastChange(null);
    setConversationLoading(false);
    setConversationError(null);
    ensureMarkerRef.current = '';
  }, [taskId]);

  useEffect(() => {
    const detail = swr.data;
    if (!ensureConversation || !detail || detail.conversation.activeConversationId || detail.allocation && detail.allocation.status !== 'assigned') return;
    const marker = `${taskId}:${detail.task.version}`;
    if (ensureMarkerRef.current === marker) return;
    ensureMarkerRef.current = marker;
    setConversationLoading(true);
    setConversationError(null);
    void ensureTaskConversation(taskId)
      .then(() => ensureMarkerRef.current === marker ? swr.mutate() : undefined)
      .catch((error: unknown) => {
        if (ensureMarkerRef.current === marker) setConversationError(error);
      })
      .finally(() => {
        if (ensureMarkerRef.current === marker) setConversationLoading(false);
      });
  }, [ensureConversation, swr.data, swr.mutate, taskId]);

  useEffect(() => {
    let refreshTimer: number | undefined;
    const refresh = () => {
      window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => void swr.mutate(), 120);
    };
    const onTaskChanged = (event: Event) => {
      const parsed = TaskChangedEventSchema.safeParse((event as CustomEvent<unknown>).detail);
      if (!parsed.success || parsed.data.taskId !== taskId) return;
      if (!shouldRefreshTaskDetailFromChange(currentVersionRef.current, parsed.data)) return;
      setLastChange(parsed.data);
      refresh();
    };
    const onFollowUpUpdated = (event: Event) => {
      const detail = (event as CustomEvent<{ taskId?: string }>).detail;
      if (!detail?.taskId || detail.taskId === taskId) refresh();
    };
    const onRealtimeRecovery = () => refresh();
    window.addEventListener('task-changed-v2', onTaskChanged);
    window.addEventListener('personal-follow-up-updated', onFollowUpUpdated);
    window.addEventListener('gateway-realtime-connected', onRealtimeRecovery);
    window.addEventListener('realtime-gap', onRealtimeRecovery);
    return () => {
      window.clearTimeout(refreshTimer);
      window.removeEventListener('task-changed-v2', onTaskChanged);
      window.removeEventListener('personal-follow-up-updated', onFollowUpUpdated);
      window.removeEventListener('gateway-realtime-connected', onRealtimeRecovery);
      window.removeEventListener('realtime-gap', onRealtimeRecovery);
    };
  }, [swr.mutate, taskId]);

  return { ...swr, lastChange, conversationLoading, conversationError };
}
