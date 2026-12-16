import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import useSWR from 'swr';
import { create } from 'zustand';
import type { BrowserActivityDriver } from '@xopcai/gateway-contract';

import { useEmbeddedBrowserStore } from '@/features/browser/browser-store';
import { subscribeRealtimeTopic } from '@/features/gateway/gateway-realtime';
import { apiFetch, fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useGatewayStore } from '@/stores/gateway-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

export type BrowserAssistanceCategory = 'login' | 'captcha' | 'mfa' | 'payment' | 'confirmation' | 'other';

export interface BrowserPreviewStatus {
  available: boolean;
  mode?: 'managed' | 'extension';
  status?: 'running' | 'needs_user' | 'human' | 'ended';
  runId?: string;
  driver?: BrowserActivityDriver;
  browserSessionId?: string;
  browserTabId?: string;
  previewTargetId?: string;
  assistanceId?: string;
  assistanceStatus?: 'open' | 'queued' | 'resuming';
  assistanceCategory?: BrowserAssistanceCategory;
  reason?: string;
  actionLabel?: string;
  url?: string;
  title?: string;
  controlOwner?: string;
  sourceDevice?: string;
  handoffBrowser?: 'embedded';
  privacyPaused?: boolean;
  stopped?: boolean;
  outcome?: 'completed' | 'stopped' | 'incomplete';
  hasThumbnail?: boolean;
  takeoverPending?: boolean;
  approvalPending?: boolean;
}

export interface ManagedBrowserStatus extends BrowserPreviewStatus {
  mode: 'managed';
  interactive: boolean;
  webrtcAvailable?: boolean;
  url: string;
  title: string;
  viewport: { width: number; height: number; version: number; dpr?: number; preset?: 'mobile' | 'desktop' };
  ownControl: boolean;
  controlEpoch: number;
  privacyPaused: boolean;
}

export function isChromePreviewPaused(preview?: BrowserPreviewStatus): boolean {
  return preview?.mode === 'extension' && preview.status === 'running' && preview.privacyPaused === true;
}

export async function stopManagedBrowserTask(conversationId: string, clientId: string, target: BrowserPreviewStatus): Promise<void> {
  await fetchJson(apiUrl(`/api/browser/managed/${encodeURIComponent(conversationId)}/stop`), {
    method: 'POST',
    body: JSON.stringify({ clientId, browserSessionId: target.browserSessionId, assistanceId: target.assistanceId, runId: target.runId }),
  });
}

export async function resumeManagedBrowserTask(conversationId: string, clientId: string, target: BrowserPreviewStatus): Promise<void> {
  await fetchJson(apiUrl(`/api/browser/managed/${encodeURIComponent(conversationId)}/handback`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ clientId, browserSessionId: target.browserSessionId, assistanceId: target.assistanceId }),
  });
}

type TakeoverRequest = { sessionId: string; assistanceId?: string; workspaceTabId: string };
const useTakeoverRequests = create<Record<string, TakeoverRequest>>(() => ({}));

export function useBrowserPreviewStatus(conversationId?: string | null, interval = 4000) {
  const identity = useGatewayStore(state => state.conversationId);
  const result = useSWR(
    conversationId ? [`/api/browser/preview/${encodeURIComponent(conversationId)}`, identity] : null,
    ([path]) => fetchJson<BrowserPreviewStatus>(apiUrl(path)),
    { refreshInterval: interval, shouldRetryOnError: false },
  );
  const { mutate } = result;
  useEffect(() => {
    if (!conversationId || !interval) return;
    return subscribeRealtimeTopic(`session:${conversationId}`, {
      onEvent: event => { if (event.event === 'browser.live.updated') void mutate(); },
      onGap: () => { void mutate(); },
    });
  }, [conversationId, interval, mutate]);
  return result;
}

export function openBrowserActivity(conversationId: string, preview: BrowserPreviewStatus, takeOver = false) {
  const target = preview.browserSessionId;
  const nativeTabs = Object.values(useEmbeddedBrowserStore.getState().tabs);
  const workspace = useRightWorkspaceStore.getState();
  if (preview.handoffBrowser === 'embedded' && window.electronAPI?.browser) {
    const tab = nativeTabs.find(candidate => candidate.id === preview.browserTabId && !candidate.crashed
      && workspace.panes[conversationId]?.tabs.some(item => item.id === candidate.workspaceTabId));
    if (tab) {
      workspace.openManagedBrowserTab(tab.workspaceTabId, conversationId, tab.title, tab.url);
      return;
    }
  }
  const native = preview.mode === 'managed' && window.electronAPI?.browser && nativeTabs.find(
    tab => target && preview.browserTabId === tab.id && tab.managed?.sessionId === target && tab.managed.conversationId === conversationId
      && tab.managed.status !== 'idle' && !tab.crashed,
  );
  const workspaceTabId = native ? native.workspaceTabId : `browser-preview:${conversationId}`;
  if (takeOver && target) {
    useTakeoverRequests.setState({ [conversationId]: { sessionId: target, assistanceId: preview.assistanceId, workspaceTabId } });
  }
  if (native) workspace.openManagedBrowserTab(workspaceTabId, conversationId, native.title, native.url);
  else workspace.openBrowserPreview(conversationId, preview.mode);
}

export function useManagedBrowserControl(conversationId: string, workspaceTabId: string, enabled = true, expectedSession?: string) {
  const clientId = useMemo(() => crypto.randomUUID(), []);
  const [status, setStatus] = useState<ManagedBrowserStatus | null>(null);
  const [resolved, setResolved] = useState(false);
  const statusRef = useRef<ManagedBrowserStatus | null>(null);
  const revision = useRef(0);
  const mounted = useRef(false);
  const inFlight = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useTakeoverRequests(state => state[conversationId]);
  const path = `/api/browser/managed/${encodeURIComponent(conversationId)}`;

  const applyStatus = useCallback((next: ManagedBrowserStatus | null) => {
    const accepted = next && (next.available || next.stopped) && (!expectedSession || next.browserSessionId === expectedSession) ? next : null;
    statusRef.current = accepted;
    setStatus(accepted);
    setResolved(true);
  }, [expectedSession]);

  const refresh = useCallback(async () => {
    const version = ++revision.current;
    try {
      const next = await fetchJson<ManagedBrowserStatus | BrowserPreviewStatus>(
        apiUrl(`/api/browser/preview/${encodeURIComponent(conversationId)}?clientId=${encodeURIComponent(clientId)}`),
      );
      if (version === revision.current && mounted.current) {
        const current = statusRef.current;
        const terminal = next.mode === 'managed' && next.stopped && current && current.browserSessionId === next.browserSessionId
          ? { ...current, available: false, status: 'ended' as const, stopped: true, outcome: 'stopped' as const, ownControl: false }
          : null;
        applyStatus(next.mode === 'managed' && 'ownControl' in next ? next : terminal);
      }
    } catch { /* The lease still expires when requests cannot reach the Gateway. */ }
  }, [applyStatus, clientId, conversationId]);

  const release = useCallback(async (keepalive = false) => {
    const current = statusRef.current;
    if (!current?.ownControl) return;
    ++revision.current;
    statusRef.current = { ...current, ownControl: false };
    if (mounted.current) setStatus(statusRef.current);
    try {
      await apiFetch(apiUrl(`${path}/release`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, epoch: current.controlEpoch }),
        keepalive,
      });
    } catch { /* The server-side lease expires. */ }
    if (!keepalive) void refresh();
  }, [clientId, path, refresh]);

  useEffect(() => {
    if (!enabled) return;
    mounted.current = true;
    setResolved(false);
    void refresh();
    const timer = window.setInterval(() => { void refresh(); }, 1500);
    const onHidden = () => { if (document.hidden) void release(true); else void refresh(); };
    const onPageHide = () => { void release(true); };
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', onPageHide);
    const unsubscribe = subscribeRealtimeTopic(`session:${conversationId}`, {
      onEvent: event => { if (event.event === 'browser.live.updated') void refresh(); },
      onGap: () => { void refresh(); },
    });
    return () => {
      mounted.current = false;
      ++revision.current;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', onPageHide);
      unsubscribe();
      void release(true);
    };
  }, [conversationId, enabled, refresh, release]);

  useEffect(() => {
    if (!enabled || !status?.ownControl) return;
    const timer = window.setInterval(() => {
      void apiFetch(apiUrl(`${path}/heartbeat`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, epoch: status.controlEpoch }),
      }).then(response => { if (!response.ok) void refresh(); }).catch(() => {});
    }, 3000);
    return () => window.clearInterval(timer);
  }, [clientId, enabled, path, refresh, status?.controlEpoch, status?.ownControl]);

  const changeControl = useCallback(async (action: 'takeover' | 'handback', requested?: TakeoverRequest) => {
    if (inFlight.current) return;
    const current = statusRef.current;
    const canResumeFromNeedsUser = action === 'handback'
      && current?.status === 'needs_user'
      && Boolean(requested?.assistanceId ?? current?.assistanceId);
    if (action === 'handback' && !current?.ownControl && !canResumeFromNeedsUser) return;
    const browserSessionId = requested?.sessionId ?? current?.browserSessionId;
    if (!browserSessionId || (expectedSession && expectedSession !== browserSessionId)) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    ++revision.current;
    try {
      const { payload } = await fetchJson<{ payload: ManagedBrowserStatus }>(apiUrl(`${path}/${action}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientId, browserSessionId, assistanceId: requested?.assistanceId ?? current?.assistanceId,
          ...(action === 'handback' && current?.ownControl ? { epoch: current.controlEpoch } : {}),
        }),
      });
      ++revision.current;
      applyStatus(payload);
      if (!mounted.current || document.hidden) await release(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      void refresh();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, [applyStatus, clientId, expectedSession, path, refresh, release]);

  const stopTask = useCallback(async () => {
    const current = statusRef.current;
    if (inFlight.current || !current?.browserSessionId || current.status === 'ended') return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      await stopManagedBrowserTask(conversationId, clientId, current);
      ++revision.current;
      applyStatus({ ...current, available: false, status: 'ended', stopped: true, outcome: 'stopped', ownControl: false });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      void refresh();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, [applyStatus, clientId, conversationId, refresh]);

  useEffect(() => {
    if (!enabled || !request || request.workspaceTabId !== workspaceTabId || document.hidden) return;
    if (expectedSession && expectedSession !== request.sessionId) return;
    if (useTakeoverRequests.getState()[conversationId] !== request) return;
    const next = { ...useTakeoverRequests.getState() };
    delete next[conversationId];
    useTakeoverRequests.setState(next, true);
    void changeControl('takeover', request);
  }, [changeControl, conversationId, enabled, expectedSession, request, workspaceTabId]);

  const setViewportPreset = useCallback(async (preset: 'mobile' | 'desktop') => {
    const current = statusRef.current;
    if (inFlight.current || !current?.ownControl || !current.browserSessionId) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const { payload } = await fetchJson<{ payload: ManagedBrowserStatus }>(apiUrl(`${path}/viewport`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, preset, epoch: current.controlEpoch }),
      });
      ++revision.current;
      applyStatus(payload);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      void refresh();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, [applyStatus, clientId, path, refresh]);

  return { status, resolved, clientId, statusRef, refresh, release, changeControl, setViewportPreset, stopTask, busy, error };
}
