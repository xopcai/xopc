import { ArrowLeft, ArrowRight, Bot, Camera, Crosshair, ExternalLink, Globe, Hand, Info, KeyRound, Lock, Play, RotateCw, ShieldAlert, Square, X } from 'lucide-react';
import { useContext, useEffect, useRef, useState } from 'react';

import { WorkspaceTreeControlContext } from '@/features/right-workspace/workspace-context';
import { loadAttachment } from '@/features/chat/attachments/attachment-load';
import { deliverExternalIntake } from '@/features/chat/composer/external-intake-receiver';
import { dispatchFillChatComposer } from '@/features/chat/composer/fill-composer-dispatch';
import { ManagedBrowserVaultMenu } from '@/features/browser/managed-browser-vault-menu';
import { extractVaultOrigin } from '@/features/browser/browser-vault-api';
import { BrowserAgentRing, MuseBrowserPanelHeader } from '@/features/browser/browser-panel-header';
import { completeBrowserTakeover, dismissBrowserTakeover } from '@/features/browser/interactions/browser-interaction-api';
import { useBrowserInteractionStore } from '@/features/browser/interactions/browser-interaction-store';
import { useBrowserPreviewStatus, useManagedBrowserControl } from '@/features/browser/managed-browser-control';
import { ManagedBrowserSurface } from '@/features/browser/managed-browser-view';
import { Skeleton } from '@/components/ui/skeleton';
import { useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { readLocalSessionDraft } from '@/features/chat/session/local-session-drafts';
import { SessionManager } from '@/features/chat/session/session-manager';
import { useGatewayStore } from '@/stores/gateway-store';
import { useLocaleStore } from '@/stores/locale-store';
import { useRightWorkspaceStore, type BrowserTab as Tab } from '@/stores/right-workspace-store';
import type { EmbeddedBrowserAvailability } from '../../../../electron/browser/types';
import { resolveBrowserInput, type BrowserSearchEngine } from '../../../../electron/browser/url-policy';
import { useEmbeddedBrowserStore } from './browser-store';
import { useBrowserLayout } from './use-browser-layout';

function safeHostname(rawUrl?: string): string {
  if (!rawUrl) return '';
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return rawUrl;
  }
}

function isNavigableHttpUrl(rawUrl?: string): rawUrl is string {
  return Boolean(rawUrl && /^https?:\/\//i.test(rawUrl.trim()));
}

function formatCompactAddress(rawUrl?: string): string {
  if (!rawUrl || rawUrl === 'about:blank') return '';
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    const path = parsed.pathname === '/' ? '' : parsed.pathname;
    return `${parsed.host}${path}${parsed.search}`.slice(0, 140);
  } catch {
    return rawUrl;
  }
}

export function BrowserTabView({ tab, scope, active }: { tab: Tab; scope: string; active: boolean }) {
  const treeControl = useContext(WorkspaceTreeControlContext);
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const identity = useGatewayStore((s) => s.conversationId);
  const focusedConversationId = useChatSessionStore((s) => s.focusedConversationId);
  const state = useEmbeddedBrowserStore((s) => s.tabs[tab.id]);
  const content = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [address, setAddress] = useState(isNavigableHttpUrl(tab.initialUrl) ? tab.initialUrl : '');
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const [engine, setEngine] = useState<BrowserSearchEngine>();
  const [chooseSearch, setChooseSearch] = useState(false);
  const [grantMode, setGrantMode] = useState<'act' | 'read'>('read');
  const [busyAction, setBusyAction] = useState(false);
  const [pickingElement, setPickingElement] = useState(false);
  const [capturingShot, setCapturingShot] = useState(false);
  const [availability, setAvailability] = useState<EmbeddedBrowserAvailability | null>(null);
  const api = window.electronAPI?.browser;
  const managedState = state?.managed;
  const managedAttached = Boolean(managedState && managedState.status !== 'idle');
  const { data: browserPreview } = useBrowserPreviewStatus(active && !managedAttached && Boolean(state?.id) ? scope : null);
  const embeddedWait = browserPreview?.status === 'needs_user' && browserPreview.handoffBrowser === 'embedded'
    && state && state.id === browserPreview.browserTabId ? browserPreview : undefined;
  const managed = useManagedBrowserControl(scope, tab.id, active && managedAttached, managedState?.sessionId, { nativeView: true });
  const managedStatus = managed.status;
  const vaultOrigin = managedStatus?.ownControl && managedStatus.vaultAvailable ? extractVaultOrigin(managedStatus.url) : undefined;
  const managedActive = managedAttached && (!managed.resolved || Boolean(managedStatus));
  const nativeReadOnly = managedActive && managedStatus?.ownControl !== true;
  const canShowNativePage = !managedActive || (!managedStatus?.privacyPaused && !managedStatus?.stopped);
  const canUseNativePage = !managedActive || managedStatus?.ownControl === true;

  const isManagedTabEarly = Boolean(managedState || tab.id.startsWith('managed-browser:'));
  const needsInitialAttach = !state && (active || isManagedTabEarly);
  const needsWake = Boolean(active && state?.sleeping);
  const needsScopeSync = Boolean(state && !state.sleeping && state.scope !== scope);
  const shouldEnsure = needsInitialAttach || needsWake || needsScopeSync;
  const [wakeAttempt, setWakeAttempt] = useState(0);

  useEffect(() => {
    if (!api || !identity || !shouldEnsure) return;
    let cancelled = false;
    setError('');
    void api.ensure({ workspaceTabId: tab.id, scope, identity }).then(async (result) => {
      if (cancelled) {
        const exists = Object.values(useRightWorkspaceStore.getState().panes).some((p) => p.tabs.some((t) => t.id === tab.id));
        if (!exists) {
          await api.close(result.id);
        } else {
          // Keep store in sync so closing the tab later can still close its native WebContentsView.
          useEmbeddedBrowserStore.getState().update(result);
        }
        return;
      }
      useEmbeddedBrowserStore.getState().update(result);
      if (!result.url && isNavigableHttpUrl(tab.initialUrl) && !tab.id.startsWith('managed-browser:')) {
        await api.navigate(result.id, tab.initialUrl);
      }
    }).catch((e) => { if (!cancelled) setError(String(e.message ?? e)); });
    return () => { cancelled = true; };
  }, [api, identity, scope, shouldEnsure, tab.id, tab.initialUrl, wakeAttempt]);

  useEffect(() => {
    if (!active || isManagedTabEarly || !api?.availability) return;
    let cancelled = false;
    const refresh = () => {
      if (document.hidden) return;
      void api.availability?.().then((result) => {
        if (cancelled) return;
        setAvailability((prev) => (
          prev
          && prev.available === result.available
          && prev.reason === result.reason
          && prev.detail === result.detail
            ? prev
            : result
        ));
      }).catch(() => {});
    };
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener('gateway-realtime-connected', refresh);
    const timer = window.setInterval(refresh, 15_000);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', refresh);
      window.removeEventListener('gateway-realtime-connected', refresh);
      window.clearInterval(timer);
    };
  }, [active, api, isManagedTabEarly]);

  useEffect(() => { if (!editing && state?.url) setAddress(state.url); }, [editing, state?.url]);
  useBrowserLayout(
    content,
    state?.id,
    active && canShowNativePage && Boolean(state?.url) && !state?.sleeping && !state?.error && !state?.crashed && !chooseSearch,
    nativeReadOnly,
  );

  useEffect(() => {
    if (!active) return;
    const keys = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'l') {
        event.preventDefault();
        input.current?.focus();
        input.current?.select();
      }
    };
    const focusAddress = (event: Event) => {
      if ((event as CustomEvent).detail === tab.id) {
        input.current?.focus();
        input.current?.select();
      }
    };
    window.addEventListener('browser-focus-address', focusAddress);
    window.addEventListener('keydown', keys);
    return () => {
      window.removeEventListener('keydown', keys);
      window.removeEventListener('browser-focus-address', focusAddress);
    };
  }, [active, tab.id]);

  useEffect(() => {
    const onOverlayStop = (event: Event) => {
      const detail = (event as CustomEvent<{ workspaceTabId?: string; tabId?: string; sessionId?: string }>).detail;
      if (!detail) return;
      if (detail.workspaceTabId !== tab.id && (!state?.id || detail.tabId !== state.id)) return;
      if (managedActive) {
        void managed.stopTask();
      } else if (state?.id && api?.stopGrant) {
        void api.stopGrant({ tabId: state.id, reason: 'user_stop' });
      }
    };
    const onOverlayTakeover = (event: Event) => {
      const detail = (event as CustomEvent<{ workspaceTabId?: string; tabId?: string; sessionId?: string }>).detail;
      if (!detail) return;
      if (detail.workspaceTabId !== tab.id && (!state?.id || detail.tabId !== state.id)) return;
      // Non-managed grant tabs already pause control host-side in EmbeddedBrowserHost.
      if (managedActive) {
        void managed.changeControl('takeover');
      }
    };
    window.addEventListener('browser-overlay-stop', onOverlayStop);
    window.addEventListener('browser-overlay-takeover', onOverlayTakeover);
    return () => {
      window.removeEventListener('browser-overlay-stop', onOverlayStop);
      window.removeEventListener('browser-overlay-takeover', onOverlayTakeover);
    };
  }, [api, managed, managedActive, state?.id, tab.id]);

  async function handleCaptureScreenshot() {
    if (!api?.captureScreenshot || !state || capturingShot) return;
    setError('');
    setCapturingShot(true);
    try {
      const res = await api.captureScreenshot(state.id);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      const targetConversation = focusedConversationId || scope;
      const binary = atob(res.dataBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      const file = new File([bytes], res.filename, { type: res.mimeType });
      const attachment = await loadAttachment(file);
      const batchId = `browser-screenshot:${Date.now()}`;
      const intakeScope = JSON.stringify([identity ?? '', targetConversation]);
      await deliverExternalIntake(intakeScope, batchId, [{ ...attachment, id: batchId }]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setCapturingShot(false);
    }
  }

  async function handlePickElement() {
    if (!api?.pickElement || !state) return;
    if (pickingElement) {
      setPickingElement(false);
      await api.cancelPickElement?.(state.id).catch(() => {});
      return;
    }
    setError('');
    setPickingElement(true);
    try {
      const res = await api.pickElement(state.id);
      if (!res.ok) {
        setError(res.error);
        return;
      }
      if (!res.element) return;
      const el = res.element;
      const parts = [
        `[${el.tag}${el.role ? ` role="${el.role}"` : ''}] \`${el.selector}\``,
        el.name ? `label: "${el.name}"` : '',
        el.text ? `text: "${el.text.slice(0, 140)}"` : '',
        el.url ? `(${el.url})` : '',
      ].filter(Boolean);
      const targetConversation = focusedConversationId || scope;
      dispatchFillChatComposer(
        parts.join(' · ') + ' ',
        undefined,
        undefined,
        { conversationId: targetConversation, replace: false },
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setPickingElement(false);
    }
  }

  async function navigate(selectedEngine = engine) {
    if (!api || !state || !canUseNativePage) return;
    try {
      const url = resolveBrowserInput(address, selectedEngine);
      if (!url) { setChooseSearch(Boolean(address.trim())); return; }
      setChooseSearch(false); setError(''); setEditing(false);
      await api.navigate(state.id, url);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }

  function command(action: 'back' | 'forward' | 'reload' | 'stop') {
    if (!api || !state || !canUseNativePage) return;
    setError('');
    void api.command(state.id, action).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }

  async function ensureMaterializedConversation(conversationId: string): Promise<void> {
    const draft = await readLocalSessionDraft(conversationId).catch(() => null);
    if (draft) {
      await new SessionManager().materialize(conversationId, 'embedded_browser');
    }
  }

  async function handleHandToAgent() {
    if (!api?.requestGrant || !state || !focusedConversationId) return;
    setError('');
    setBusyAction(true);
    try {
      await ensureMaterializedConversation(focusedConversationId);
      const result = await api.requestGrant({
        tabId: state.id,
        conversationId: focusedConversationId,
        mode: grantMode,
      });
      if (!result.ok) {
        if (!result.cancelled) setError(result.message);
        return;
      }
      useEmbeddedBrowserStore.getState().setPendingGrant({
        grantId: result.grantId,
        tabId: result.tabId,
        workspaceTabId: tab.id,
        conversationId: result.conversationId,
        origin: result.origin,
        mode: result.mode,
        expiresAt: result.expiresAt,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyAction(false);
    }
  }

  async function handleTakeover() {
    if (!api?.takeover || !state) return;
    setError('');
    setBusyAction(true);
    try {
      const res = await api.takeover({ tabId: state.id });
      if (!res.ok && res.error) setError(res.error);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyAction(false);
    }
  }

  async function handleResume() {
    if (!api?.resume || !state) return;
    const targetConversation = embeddedWait ? scope : state.control?.conversationId ?? focusedConversationId;
    if (!targetConversation) return;
    setError('');
    setBusyAction(true);
    try {
      const res = await api.resume({
        tabId: state.id,
        conversationId: targetConversation,
        waitId: embeddedWait?.assistanceId ?? state.control?.assistanceWaitId,
        mode: state.control?.mode ?? grantMode,
      });
      if (!res.ok && !res.cancelled) setError(res.message);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyAction(false);
    }
  }

  async function handleStopGrant() {
    if (!api?.stopGrant || !state) return;
    setError('');
    setBusyAction(true);
    try {
      await api.stopGrant({ tabId: state.id, reason: 'user_stop' });
      if (state.control?.conversationId) {
        useEmbeddedBrowserStore.getState().clearPendingGrant(state.control.conversationId, state.control.grantId);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyAction(false);
    }
  }

  async function handleCrossOriginDecision(allowNavigate: boolean, reauthorize = false) {
    if (!api?.approveCrossOrigin || !state) return;
    setError('');
    setBusyAction(true);
    try {
      const res = await api.approveCrossOrigin({ tabId: state.id, allowNavigate, reauthorize });
      if (!res.ok && res.error) setError(res.error);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyAction(false);
    }
  }

  async function handleStartHandoff() {
    if (!api?.startHandoff || !state) return;
    setError('');
    setBusyAction(true);
    try {
      const res = await api.startHandoff({ tabId: state.id });
      if (!res.ok && res.error) setError(res.error);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyAction(false);
    }
  }

  async function handleConfirmHandoffSwitch(allow: boolean) {
    if (!api?.confirmHandoffSwitch || !state?.handoff?.transactionId) return;
    setError('');
    setBusyAction(true);
    try {
      const res = await api.confirmHandoffSwitch({
        tabId: state.id,
        transactionId: state.handoff.transactionId,
        allow,
      });
      if (!res.ok && res.error) setError(res.error);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyAction(false);
    }
  }

  const control = 'inline-flex size-7 shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-30';
  const controlState = state?.control;
  const isManagedTab = Boolean(managedState || tab.id.startsWith('managed-browser:'));
  const handoffState = state?.handoff;
  const isSecureUrl = Boolean(state?.url?.startsWith('https://'));
  const displayAddress = editing ? address : (formatCompactAddress(state?.url || address) || address);
  const canGrant = Boolean(
    !isManagedTab
    && api?.requestGrant
    && state?.url
    && !state.error
    && !state.crashed
    && focusedConversationId
    && availability?.available !== false
    && (!controlState || controlState.status === 'idle'),
  );
  const unavailableDetail = availability && !availability.available ? availability.detail : undefined;

  const activeTakeoverId = useBrowserInteractionStore((s) => s.activeTakeoverByConversation[scope]);
  const activeTakeover = useBrowserInteractionStore((s) => (activeTakeoverId ? s.takeoversById[activeTakeoverId] : undefined));
  const upsertTakeover = useBrowserInteractionStore((s) => s.upsertTakeover);

  const handleManagedHandback = async () => {
    if (activeTakeover && (activeTakeover.phase === 'pending' || activeTakeover.phase === 'controlling' || activeTakeover.phase === 'in_progress')) {
      try {
        const res = await completeBrowserTakeover(activeTakeover.assistanceId, { conversationId: scope, clientId: managed.clientId });
        upsertTakeover(res.takeover);
        useRightWorkspaceStore.getState().setOpen(false, scope);
        return;
      } catch {
        // Fall back to legacy handback if takeover API fails.
      }
    }
    await managed.changeControl('handback');
    if (activeTakeover) useRightWorkspaceStore.getState().setOpen(false, scope);
  };

  const handleManagedClose = () => {
    if (activeTakeover && activeTakeover.phase === 'controlling') {
      void dismissBrowserTakeover(activeTakeover.assistanceId, { conversationId: scope, clientId: managed.clientId })
        .then((res) => { if (res.takeover) upsertTakeover(res.takeover); })
        .catch(() => {});
    }
    useRightWorkspaceStore.getState().setOpen(false, scope);
  };

  if (!active) return <div ref={content} hidden />;
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-browser-tab>
      {managedActive ? (
        <>
          <MuseBrowserPanelHeader
            status={managedStatus}
            zh={zh}
            busy={managed.busy}
            fallbackUrl={state?.url}
            fallbackNeedsUser={managedState?.status === 'needs_user'}
            fallbackActionLabel={managedState?.actionLabel}
            vaultSlot={vaultOrigin && managedStatus ? (
              <ManagedBrowserVaultMenu
                conversationId={scope}
                clientId={managed.clientId}
                epoch={managedStatus.controlEpoch}
                origin={vaultOrigin}
                zh={zh}
              />
            ) : null}
            onTakeover={() => { void managed.changeControl('takeover'); }}
            onHandback={() => { void handleManagedHandback(); }}
            onStop={() => { void managed.stopTask(); }}
            onClose={handleManagedClose}
          />
          {managed.error ? <p role="alert" className="border-b border-edge bg-rose-500/5 px-3.5 py-1.5 text-xs text-rose-500">{managed.error}</p> : null}
        </>
      ) : null}

      <form data-workspace-toolbar className="flex h-9 shrink-0 items-center gap-1 border-b border-edge-subtle bg-surface-base px-2" onSubmit={(event) => { event.preventDefault(); void navigate(); }}>
        <button type="button" className={control} aria-label={zh ? '网页后退' : 'Browser back'} disabled={!state?.canGoBack} onClick={() => command('back')}><ArrowLeft className="size-3.5" /></button>
        <button type="button" className={control} aria-label={zh ? '网页前进' : 'Browser forward'} disabled={!state?.canGoForward} onClick={() => command('forward')}><ArrowRight className="size-3.5" /></button>
        <button type="button" className={control} aria-label={state?.loading ? (zh ? '停止加载网页' : 'Stop loading page') : (zh ? '刷新网页' : 'Reload page')} disabled={!state?.url && !state?.loading} onClick={() => command(state?.loading ? 'stop' : 'reload')}>{state?.loading ? <X className="size-3.5" /> : <RotateCw className="size-3.5" />}</button>
        <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-full border border-edge-subtle bg-surface-base px-2.5 focus-within:border-accent">
          {(managedActive
            && !managedStatus?.ownControl
            && !managedStatus?.privacyPaused
            && !managedStatus?.approvalPending
            && !managedStatus?.takeoverPending
            && (managedStatus?.status === 'running'
              || (!managedStatus && (managedState?.status === 'running' || managedState?.status === 'thinking'))))
            || controlState?.status === 'active' ? (
              <BrowserAgentRing />
            ) : isSecureUrl ? (
              <Lock className="size-3 shrink-0 text-fg-subtle" aria-hidden />
            ) : (
              <Info className="size-3 shrink-0 text-fg-subtle" aria-hidden />
            )}
          <input ref={input} aria-label={zh ? '搜索或输入网址' : 'Search or enter a URL'} autoComplete="off" spellCheck={false} value={displayAddress} onFocus={() => { setEditing(true); if (state?.url) setAddress(state.url); }} onBlur={() => setEditing(false)} onChange={(event) => setAddress(event.target.value)} placeholder={zh ? '搜索或输入网址' : 'Search or enter a URL'} className="h-full min-w-0 flex-1 bg-transparent text-xs text-fg outline-none placeholder:text-fg-subtle" />
        </div>
        {!isManagedTab && api?.requestGrant && state?.url && (!controlState || controlState.status === 'idle') ? (
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => setGrantMode((m) => (m === 'act' ? 'read' : 'act'))}
              disabled={busyAction}
              title={zh ? '切换助手协助范围' : 'Toggle assistant permission mode'}
              className="inline-flex h-7 items-center rounded-md border border-edge-subtle bg-surface-base px-2 text-xs text-fg-muted hover:bg-surface-hover"
            >
              {grantMode === 'act' ? (zh ? '允许操作' : 'Allow actions') : (zh ? '仅查看' : 'View only')}
            </button>
            <button
              type="button"
              onClick={() => void handleHandToAgent()}
              disabled={!canGrant || busyAction}
              title={unavailableDetail ?? (zh ? '让助手协助处理当前网页' : 'Let assistant help with this page')}
              className="inline-flex h-7 items-center gap-1 rounded-md bg-accent px-2 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              <Bot className="size-3" />
              <span>{zh ? '开始协助' : 'Start assist'}</span>
            </button>
          </div>
        ) : null}
        {handoffState?.available && (!handoffState.status || ['idle', 'cancelled', 'expired', 'failed'].includes(handoffState.status)) ? (
          <button
            type="button"
            onClick={() => void handleStartHandoff()}
            disabled={busyAction}
            title={zh ? '在系统浏览器确认已有登录' : 'Use existing login from system browser'}
            className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-edge-subtle bg-surface-base px-2 text-xs text-fg hover:bg-surface-hover disabled:opacity-40"
          >
            <KeyRound className="size-3" />
            <span>{zh ? '使用已有登录' : 'Use existing login'}</span>
          </button>
        ) : null}
        {api?.pickElement && state?.url ? (
          <button
            type="button"
            className={`${control} ${pickingElement ? 'bg-accent/15 text-accent' : ''}`}
            aria-pressed={pickingElement}
            aria-label={zh ? '拾取页面元素到对话' : 'Inspect element to chat'}
            title={zh ? '点击页面元素引用到对话（Esc 取消）' : 'Pick a page element to reference in chat (Esc to cancel)'}
            disabled={!canUseNativePage}
            onClick={() => void handlePickElement()}
          >
            <Crosshair className="size-3.5" aria-hidden />
          </button>
        ) : null}
        {api?.captureScreenshot && state?.url ? (
          <button
            type="button"
            className={control}
            aria-label={zh ? '截图并添加到对话' : 'Screenshot page to chat'}
            title={zh ? '截取当前网页画面添加到对话' : 'Attach current browser screenshot to chat'}
            disabled={capturingShot}
            onClick={() => void handleCaptureScreenshot()}
          >
            <Camera className="size-3.5" aria-hidden />
          </button>
        ) : null}
        {treeControl?.button}
        <button type="button" className={control} aria-label={zh ? '在系统浏览器打开' : 'Open in system browser'} disabled={!state?.url} onClick={() => { if (state?.url) void window.electronAPI?.shell?.openExternalUrl(state.url).catch((e) => setError(e instanceof Error ? e.message : String(e))); }}><ExternalLink className="size-3.5" /></button>
      </form>

      {embeddedWait ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-edge bg-surface-inset px-3 py-2 text-xs">
          <span role="status">{embeddedWait.reason || (zh ? '请在此页面完成操作。' : 'Complete the required step on this page.')}</span>
          <button type="button" disabled={busyAction} onClick={() => void handleResume()}
            className="h-7 rounded-md bg-accent px-2.5 font-medium text-white disabled:opacity-50">
            {zh ? '交给助手继续' : 'Hand back to assistant'}
          </button>
        </div>
      ) : controlState && controlState.status !== 'idle' ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 border-b border-edge bg-surface-inset px-3 py-2 text-xs text-fg">
          <div className="flex min-w-0 items-center gap-1.5">
            {controlState.status === 'cross_origin_blocked' ? <ShieldAlert className="size-3.5 shrink-0 text-amber-500" /> : <Bot className="size-3.5 shrink-0 text-accent" />}
            <span className="truncate">
              {controlState.status === 'pending'
                ? (zh ? `已允许助手${controlState.mode === 'read' ? '仅查看' : '操作'} ${safeHostname(controlState.origin)}，发送任务即可开始` : `Allowed ${controlState.mode === 'read' ? 'view-only' : 'actions'} on ${safeHostname(controlState.origin)} — send a message to start`)
                : controlState.status === 'active'
                  ? (zh ? `助手正在${controlState.mode === 'read' ? '查看' : '操作'} ${safeHostname(controlState.origin)}` : `Assistant is ${controlState.mode === 'read' ? 'viewing' : 'working on'} ${safeHostname(controlState.origin)}`)
                  : controlState.status === 'cross_origin_blocked'
                    ? (zh ? `已拦截跨站跳转至 ${safeHostname(controlState.blockedUrl)}` : `Blocked cross-site jump to ${safeHostname(controlState.blockedUrl)}`)
                    : (controlState.reason || (zh ? '助手已暂停，由你操作当前网页' : 'Assistant paused — you are in control'))}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            {controlState.status === 'active' ? (
              <button type="button" disabled={busyAction} onClick={() => void handleTakeover()} className="inline-flex h-7 items-center gap-1 rounded-md border border-edge bg-surface-base px-2 text-xs text-fg hover:bg-surface-hover">
                <Hand className="size-3" />
                <span>{zh ? '我来操作' : 'Take over'}</span>
              </button>
            ) : null}
            {controlState.status === 'paused' || controlState.status === 'needs_user' ? (
              <button type="button" disabled={busyAction} onClick={() => void handleResume()} className="inline-flex h-7 items-center gap-1 rounded-md bg-accent px-2.5 text-xs font-medium text-white hover:opacity-90">
                <Play className="size-3" />
                <span>{zh ? '交给助手继续' : 'Hand back to assistant'}</span>
              </button>
            ) : null}
            {controlState.status === 'cross_origin_blocked' ? (
              <>
                <button type="button" disabled={busyAction} onClick={() => void handleCrossOriginDecision(true, true)} className="inline-flex h-7 items-center rounded-md bg-accent px-2 text-xs font-medium text-white hover:opacity-90">
                  {zh ? '切换站点并授权' : 'Switch & authorize'}
                </button>
                <button type="button" disabled={busyAction} onClick={() => void handleCrossOriginDecision(true, false)} className="inline-flex h-7 items-center rounded-md border border-edge bg-surface-base px-2 text-xs text-fg hover:bg-surface-hover">
                  {zh ? '仅手动打开' : 'Open manually'}
                </button>
              </>
            ) : null}
            <button type="button" disabled={busyAction} onClick={() => void handleStopGrant()} className="inline-flex h-7 items-center gap-1 rounded-md border border-edge bg-surface-base px-2 text-xs text-fg-muted hover:bg-surface-hover">
              <Square className="size-3" />
              <span>{controlState.status === 'pending' ? (zh ? '取消授权' : 'Cancel') : (zh ? '停止授权' : 'Stop')}</span>
            </button>
          </div>
        </div>
      ) : null}

      {handoffState && handoffState.status && handoffState.status !== 'idle' ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 border-b border-edge bg-surface-inset px-3 py-2 text-xs text-fg">
          <span className="truncate">
            {handoffState.status === 'pending_external_confirm'
              ? (zh ? '请在系统浏览器中确认账号以完成登录交接…' : 'Confirm your account in the system browser to complete sign-in…')
              : handoffState.status === 'verifying'
                ? (zh ? '正在右侧标签建立并验证登录会话…' : 'Establishing and verifying session in right-hand tab…')
                : handoffState.status === 'completed'
                  ? (zh ? `已在右侧确认登录${handoffState.verifiedAccount ? `（${handoffState.verifiedAccount}）` : ''}` : `Signed in on right-hand tab${handoffState.verifiedAccount ? ` (${handoffState.verifiedAccount})` : ''}`)
                  : handoffState.status === 'conflict'
                    ? (handoffState.error || (zh ? `检测到账号冲突，是否切换到 ${handoffState.accountHint ?? '新账号'}？` : `Account conflict detected. Switch to ${handoffState.accountHint ?? 'new account'}?`))
                    : (handoffState.error || (zh ? '登录交接未完成，已保留当前页面。' : 'Login handoff did not complete; current page was preserved.'))}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            {handoffState.status === 'conflict' ? (
              <>
                <button type="button" disabled={busyAction} onClick={() => void handleConfirmHandoffSwitch(true)} className="inline-flex h-7 items-center rounded-md bg-accent px-2 text-xs font-medium text-white">
                  {zh ? '确认切换' : 'Switch account'}
                </button>
                <button type="button" disabled={busyAction} onClick={() => void handleConfirmHandoffSwitch(false)} className="inline-flex h-7 items-center rounded-md border border-edge bg-surface-base px-2 text-xs text-fg">
                  {zh ? '保留原账号' : 'Keep current'}
                </button>
              </>
            ) : handoffState.status === 'pending_external_confirm' ? (
              <button type="button" disabled={busyAction} onClick={() => { if (state) void api?.cancelHandoff?.({ tabId: state.id }); }} className="inline-flex h-7 items-center rounded-md border border-edge bg-surface-base px-2 text-xs text-fg-muted">
                {zh ? '取消' : 'Cancel'}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {error ? <p role="alert" className="border-b border-edge px-3 py-2 text-sm text-fg-muted">{error}</p> : null}
      {state?.notice ? <p role="status" className="border-b border-edge px-3 py-2 text-xs text-fg-muted">{state.notice}</p> : null}
      {chooseSearch ? <div role="dialog" aria-label={zh ? '选择搜索引擎' : 'Choose a search engine'} className="border-b border-edge p-4 text-sm"><p>{zh ? '选择搜索引擎后才会提交这次搜索。' : 'Choose where to send this search.'}</p><div className="mt-3 flex gap-3">{(['duckduckgo', 'google', 'bing'] as const).map((value) => <button key={value} type="button" className="rounded-lg border border-edge px-3 py-2 hover:bg-surface-hover" onClick={() => { setEngine(value); void navigate(value); }}>{value === 'duckduckgo' ? 'DuckDuckGo' : value === 'google' ? 'Google' : 'Bing'}</button>)}<button type="button" onClick={() => setChooseSearch(false)}>{zh ? '取消' : 'Cancel'}</button></div></div> : null}
      <div ref={content} className="relative min-h-0 flex-1 overflow-hidden bg-surface-base" data-browser-surface>
        {!canShowNativePage ? (
          <div className="flex h-full min-h-0 flex-col">
            {active ? <ManagedBrowserSurface conversationId={scope} control={managed} embedded /> : null}
          </div>
        ) : (!state || state.sleeping) && error ? <div className="p-8 text-sm text-fg-muted"><p>{zh ? '无法创建或唤醒浏览器标签。关闭其他网页后重试。' : 'Browser tab could not be created or resumed. Close another page and try again.'}</p><button type="button" className="mt-4 text-accent" onClick={() => setWakeAttempt((n) => n + 1)}>{zh ? '重试' : 'Retry'}</button></div> : !state || state.sleeping ? <div className="space-y-4 p-6"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-40 w-full" /></div> : state.error ? <div role="alert" className="p-8"><p className="text-sm text-fg-muted">{state.error}</p><button type="button" className="mt-4 text-accent" onClick={() => command('reload')}>{zh ? '重试' : 'Retry'}</button></div> : !state.url ? (managedActive ? <div className="space-y-4 p-6"><p className="text-xs text-fg-muted">{zh ? '正在打开网页…' : 'Opening page…'}</p><Skeleton className="h-8 w-2/3" /><Skeleton className="h-40 w-full" /></div> : <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center text-fg-muted"><Globe className="size-9" /><h2 className="text-lg text-fg">{zh ? '浏览网页' : 'Browse the web'}</h2><p className="text-sm">{zh ? '输入网址开始。网页内容不会自动发送到聊天。' : 'Enter an address to begin. Pages are not automatically shared with chat.'}</p></div>) : null}
      </div>
    </div>
  );
}

export { useBrowserEvents } from './use-browser-events';
