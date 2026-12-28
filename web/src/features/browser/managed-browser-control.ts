import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import useSWR, { useSWRConfig } from 'swr';
import useSWRSubscription from 'swr/subscription';
import { create } from 'zustand';
import type {
  ManagedBrowserOverlayTelemetry,
  ManagedBrowserPendingApproval,
  ManagedBrowserTabSummary,
  RemoteFocusInfo,
} from '@xopcai/browser-control-contract';
import type { BrowserActivityDriver } from '@xopcai/gateway-contract';

import { useEmbeddedBrowserStore } from '@/features/browser/browser-store';
import { subscribeRealtimeTopic } from '@/features/gateway/gateway-realtime';
import { apiFetch, fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useGatewayRealtimeStore } from '@/stores/gateway-realtime-store';
import { useGatewayStore } from '@/stores/gateway-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

export type BrowserAssistanceCategory = 'login' | 'form' | 'captcha' | 'mfa' | 'payment' | 'confirmation' | 'other';

export interface BrowserLoginFormHints {
  hasPasswordInput: boolean;
  hasOtpInput: boolean;
  hasQrLoginCue: boolean;
}

export interface BrowserPreviewStatus {
  available: boolean;
  mode?: 'managed' | 'extension';
  status?: 'running' | 'needs_user' | 'human' | 'ended';
  runId?: string;
  driver?: BrowserActivityDriver;
  browserSessionId?: string;
  browserTabId?: string;
  tabs?: ManagedBrowserTabSummary[];
  previewTargetId?: string;
  assistanceId?: string;
  assistanceStatus?: 'open' | 'queued' | 'resuming';
  assistanceCategory?: BrowserAssistanceCategory;
  assistanceVaultAvailable?: boolean;
  assistanceFormHints?: BrowserLoginFormHints;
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
  nativeWindowAvailable?: boolean;
  vaultAvailable?: boolean;
  url: string;
  title: string;
  viewport: { width: number; height: number; version: number; dpr?: number; preset?: 'mobile' | 'desktop' };
  ownControl: boolean;
  controlEpoch: number;
  privacyPaused: boolean;
  focus?: RemoteFocusInfo;
  overlay?: ManagedBrowserOverlayTelemetry;
  inPageOverlay?: boolean;
  pendingApproval?: ManagedBrowserPendingApproval;
}

export function assistanceTitle(category: BrowserAssistanceCategory | undefined, zh: boolean) {
  return category === 'login' ? (zh ? '需要你登录' : 'Sign in to continue')
    : category === 'form' ? (zh ? '需要你补充填写' : 'Fill out to continue')
      : category === 'captcha' ? (zh ? '需要你完成安全验证' : 'Complete verification')
        : category === 'mfa' ? (zh ? '需要你完成二次验证' : 'Complete 2FA')
          : category === 'payment' ? (zh ? '需要你确认支付' : 'Confirm payment')
            : category === 'confirmation' ? (zh ? '需要你确认操作' : 'Confirm action')
              : (zh ? '需要你操作' : 'Action needed');
}

export function assistanceHint(category: BrowserAssistanceCategory | undefined, zh: boolean) {
  if (category === 'payment') return zh
    ? '请在网页上核对收款方和金额，完成后交给助手继续。'
    : 'Review the payee and amount on the site, then hand back to continue.';
  if (category === 'login') return zh
    ? '登录或扫码完成后会自动继续原任务。'
    : 'Once signed in, your assistant will resume automatically.';
  if (category === 'form') return zh
    ? '填写并提交后会自动继续原任务。'
    : 'Submit your details to resume automatically.';
  return zh ? '完成后交给助手即可继续原任务。'
    : 'Complete this step and hand back to resume.';
}

export function canResumeWait(status?: BrowserPreviewStatus | null) {
  return status?.mode === 'managed' && status.status === 'needs_user' && !!status.assistanceId
    && !status.stopped && !status.approvalPending && !status.takeoverPending && !status.privacyPaused
    && status.assistanceStatus !== 'queued' && status.assistanceStatus !== 'resuming';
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

export async function focusChromeExtensionTab(conversationId: string): Promise<void> {
  await fetchJson(apiUrl(`/api/browser/extension/${encodeURIComponent(conversationId)}/focus`), {
    method: 'POST',
  });
}

export async function focusManagedBrowserWindow(
  conversationId: string,
  anchorBounds?: { x: number; y: number; width: number; height: number },
): Promise<void> {
  await fetchJson(apiUrl(`/api/browser/managed/${encodeURIComponent(conversationId)}/focus-window`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(anchorBounds ? { anchorBounds } : {}),
  });
}

export async function resumeChromeExtensionTask(conversationId: string): Promise<void> {
  await fetchJson(apiUrl(`/api/browser/extension/${encodeURIComponent(conversationId)}/resume`), {
    method: 'POST',
  });
}

export async function resolveBrowserApprovalDecision(
  requestId: string,
  expectedVersion: number,
  decision: 'approve' | 'approve_session' | 'deny',
  idempotencyKey: string,
): Promise<void> {
  await fetchJson(apiUrl(`/api/clarifications/${encodeURIComponent(requestId)}/responses`), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      action: 'answer',
      decision,
      expectedVersion,
      idempotencyKey,
    }),
  });
}

type TakeoverRequest = { sessionId: string; assistanceId?: string; workspaceTabId: string };
const useTakeoverRequests = create<Record<string, TakeoverRequest>>(() => ({}));

function isPreviewActive(preview?: BrowserPreviewStatus | null) {
  return preview?.available && !preview.stopped && preview.status !== 'ended';
}

function subscribeToPreview(conversationId: string, refresh: () => void) {
  const unsubscribe = subscribeRealtimeTopic(`session:${conversationId}`, {
    onEvent: event => {
      if (
        event.event === 'browser.live.updated'
        || event.event === 'clarification.created'
        || event.event === 'clarification.updated'
      ) {
        refresh();
      }
    },
    onGap: refresh,
  });
  const onScopedEvent = (event: Event) => {
    const detail = (event as CustomEvent<{ conversationId?: string }>).detail;
    if (!detail?.conversationId || detail.conversationId === conversationId) refresh();
  };
  window.addEventListener('browser-assistance-required', onScopedEvent);
  window.addEventListener('clarification-created', onScopedEvent);
  window.addEventListener('clarification-updated', onScopedEvent);
  window.addEventListener('gateway-realtime-connected', refresh);
  return () => {
    unsubscribe();
    window.removeEventListener('browser-assistance-required', onScopedEvent);
    window.removeEventListener('clarification-created', onScopedEvent);
    window.removeEventListener('clarification-updated', onScopedEvent);
    window.removeEventListener('gateway-realtime-connected', refresh);
  };
}

export function useBrowserPreviewStatus(conversationId?: string | null, interval = 4000) {
  const identity = useGatewayStore(state => state.conversationId);
  const realtimeConnected = useGatewayRealtimeStore(state => state.connectionState === 'connected');
  const key = conversationId ? [`/api/browser/preview/${encodeURIComponent(conversationId)}`, identity] as const : null;
  const { mutate } = useSWRConfig();
  // When Gateway realtime WS is connected and pushing `browser.live.updated`, relax fallback polling to 10s.
  const effectiveInterval = interval > 0
    ? (realtimeConnected ? Math.max(interval, 10_000) : interval)
    : 0;
  const result = useSWR(
    key,
    ([path]) => fetchJson<BrowserPreviewStatus>(apiUrl(path)),
    { refreshInterval: preview => isPreviewActive(preview) ? effectiveInterval : 0, shouldRetryOnError: false },
  );
  // Share one realtime listener across the header, activity card and preview panel.
  useSWRSubscription(interval ? key : null, () =>
    subscribeToPreview(conversationId!, () => { void mutate(key); }),
  );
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
  const native = preview.mode === 'managed' && window.electronAPI?.browser && (
    nativeTabs.find(
      tab => target && preview.browserTabId === tab.id && tab.managed?.sessionId === target && tab.managed.conversationId === conversationId
        && tab.managed.status !== 'idle' && !tab.crashed,
    )
    ?? nativeTabs.find(
      tab => target && tab.managed?.sessionId === target && tab.managed.conversationId === conversationId
        && tab.managed.status !== 'idle' && !tab.crashed,
    )
  );
  const workspaceTabId = native ? native.workspaceTabId : `browser-preview:${conversationId}`;
  if (takeOver && target) {
    useTakeoverRequests.setState({ [conversationId]: { sessionId: target, assistanceId: preview.assistanceId, workspaceTabId } });
  }
  if (native) workspace.openManagedBrowserTab(workspaceTabId, conversationId, native.title, native.url);
  else workspace.openBrowserPreview(conversationId, preview.mode);
  if (preview.mode === 'extension' && preview.status === 'needs_user' && preview.handoffBrowser !== 'embedded') {
    void focusChromeExtensionTab(conversationId).catch(() => {});
  }
}

export function useManagedBrowserControl(
  conversationId: string,
  workspaceTabId: string,
  enabled = true,
  expectedSession?: string,
  options?: { nativeView?: boolean; onHandbackConfirmed?: (status: ManagedBrowserStatus) => void },
) {
  const clientId = useMemo(() => crypto.randomUUID(), []);
  const realtimeConnected = useGatewayRealtimeStore(state => state.connectionState === 'connected');
  const nativeView = options?.nativeView === true;
  const onHandbackConfirmedRef = useRef(options?.onHandbackConfirmed);
  onHandbackConfirmedRef.current = options?.onHandbackConfirmed;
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

  const pauseGrace = useCallback(async (keepalive = false) => {
    const current = statusRef.current;
    if (!current?.ownControl) return;
    try {
      await apiFetch(apiUrl(`${path}/pause-grace`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clientId, epoch: current.controlEpoch, graceMs: 60_000 }),
        keepalive,
      });
    } catch { /* Fall back to server lease expiry if unreachable. */ }
  }, [clientId, path]);

  useEffect(() => {
    if (!enabled) return;
    mounted.current = true;
    setResolved(false);
    void refresh();
    // Preserve control lease for 60s on tab/window switch (e.g. copying an OTP from email/WeChat/1Password).
    const onHidden = () => { if (document.hidden) void pauseGrace(true); else void refresh(); };
    const onPageHide = () => { void release(true); };
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', onPageHide);
    const unsubscribe = subscribeToPreview(conversationId, refresh);
    return () => {
      mounted.current = false;
      ++revision.current;
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', onPageHide);
      unsubscribe();
      void release(true);
    };
  }, [conversationId, enabled, pauseGrace, refresh, release]);

  const pollStatus = enabled && isPreviewActive(status);
  const transitioning = Boolean(status?.takeoverPending || status?.assistanceStatus === 'queued' || status?.assistanceStatus === 'resuming');
  const statusPollMs = realtimeConnected && !transitioning ? 8000 : 1500;
  useEffect(() => {
    if (!pollStatus) return;
    const timer = window.setInterval(() => { void refresh(); }, statusPollMs);
    return () => window.clearInterval(timer);
  }, [pollStatus, refresh, statusPollMs]);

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
      && canResumeWait(current);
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
          ...(action === 'takeover' && nativeView ? { nativeView: true } : {}),
          ...(action === 'handback' && current?.ownControl ? { epoch: current.controlEpoch } : {}),
        }),
      });
      ++revision.current;
      const projectedPayload: ManagedBrowserStatus = action === 'handback'
        ? {
            ...payload,
            ownControl: false,
            assistanceStatus: payload.assistanceStatus === 'open' ? 'resuming' : payload.assistanceStatus,
          }
        : payload;
      applyStatus(projectedPayload);
      if (action === 'handback') {
        onHandbackConfirmedRef.current?.(projectedPayload);
      }
      if (!mounted.current || document.hidden) await release(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      void refresh();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, [applyStatus, clientId, expectedSession, nativeView, path, refresh, release]);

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
