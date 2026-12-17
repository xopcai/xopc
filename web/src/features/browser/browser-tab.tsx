import { ArrowLeft, ArrowRight, Bot, Camera, Crosshair, ExternalLink, Globe, Hand, Info, KeyRound, Lock, Play, RotateCw, ShieldAlert, Square, X } from 'lucide-react';
import { useContext, useEffect, useRef, useState } from 'react';

import { WorkspaceTreeControlContext } from '@/features/right-workspace/workspace-context';
import { loadAttachment } from '@/features/chat/attachments/attachment-load';
import { deliverExternalIntake } from '@/features/chat/composer/external-intake-receiver';
import { dispatchFillChatComposer } from '@/features/chat/composer/fill-composer-dispatch';
import { BrowserStopButton } from '@/features/browser-preview/browser-stop-button';
import { ManagedBrowserVaultMenu } from '@/features/browser-preview/managed-browser-vault-menu';
import { extractVaultOrigin } from '@/features/browser-preview/browser-vault-api';
import { canResumeWait, useBrowserPreviewStatus, useManagedBrowserControl } from '@/features/browser-preview/managed-browser-control';
import { ManagedBrowserSurface } from '@/features/browser-preview/managed-browser-view';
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
import { BrowserSiteLogin } from './browser-site-login';

function safeHostname(rawUrl?: string): string {
  if (!rawUrl) return '';
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return rawUrl;
  }
}

function formatCompactAddress(rawUrl?: string): string {
  if (!rawUrl) return '';
  try {
    const parsed = new URL(rawUrl);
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
  const [address, setAddress] = useState(tab.initialUrl ?? '');
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const [engine, setEngine] = useState<BrowserSearchEngine>();
  const [chooseSearch, setChooseSearch] = useState(false);
  const [grantMode, setGrantMode] = useState<'act' | 'read'>('read');
  const [showSiteLogin, setShowSiteLogin] = useState(false);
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
  const managed = useManagedBrowserControl(scope, tab.id, active && managedAttached, managedState?.sessionId);
  const managedStatus = managed.status;
  const vaultOrigin = managedStatus?.ownControl && managedStatus.vaultAvailable ? extractVaultOrigin(managedStatus.url) : undefined;
  const managedActive = managedAttached && (!managed.resolved || Boolean(managedStatus));
  const nativeReadOnly = managedActive && managedStatus?.ownControl !== true;
  const canShowNativePage = !managedActive || (!managedStatus?.privacyPaused && !managedStatus?.stopped);
  const canUseNativePage = !managedActive || managedStatus?.ownControl === true;

  useEffect(() => {
    if (!api || !identity) return;
    let cancelled = false;
    void api.ensure({ workspaceTabId: tab.id, scope, identity }).then(async (result) => {
      if (cancelled) {
        const exists = Object.values(useRightWorkspaceStore.getState().panes).some((p) => p.tabs.some((t) => t.id === tab.id));
        if (!exists) await api.close(result.id);
        return;
      }
      useEmbeddedBrowserStore.getState().update(result);
      if (!result.url && tab.initialUrl) await api.navigate(result.id, tab.initialUrl);
    }).catch((e) => { if (!cancelled) setError(String(e.message ?? e)); });
    return () => { cancelled = true; };
  }, [api, identity, scope, tab.id, tab.initialUrl]);

  useEffect(() => {
    if (!active || !api?.availability) return;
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
    const timer = window.setInterval(refresh, 5_000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [active, api]);

  useEffect(() => { if (!editing && state?.url) setAddress(state.url); }, [editing, state?.url]);
  useBrowserLayout(
    content,
    state?.id,
    active && canShowNativePage && Boolean(state?.url) && !state?.error && !state?.crashed && !chooseSearch,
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
    window.addEventListener('browser-overlay-stop', onOverlayStop);
    return () => window.removeEventListener('browser-overlay-stop', onOverlayStop);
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
  const loginOrigin = isSecureUrl && !isManagedTab && (!controlState || controlState.status === 'idle') ? URL.parse(state?.url ?? '')?.origin : undefined;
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

  if (!active) return <div ref={content} hidden />;
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-browser-tab>
      <form data-workspace-toolbar className="flex h-10 shrink-0 items-center gap-1 border-b border-edge-subtle bg-surface-inset px-2" onSubmit={(event) => { event.preventDefault(); void navigate(); }}>
        <button type="button" className={control} aria-label={zh ? '网页后退' : 'Browser back'} disabled={!state?.canGoBack} onClick={() => command('back')}><ArrowLeft className="size-3.5" /></button>
        <button type="button" className={control} aria-label={zh ? '网页前进' : 'Browser forward'} disabled={!state?.canGoForward} onClick={() => command('forward')}><ArrowRight className="size-3.5" /></button>
        <button type="button" className={control} aria-label={state?.loading ? (zh ? '停止加载网页' : 'Stop loading page') : (zh ? '刷新网页' : 'Reload page')} disabled={!state?.url && !state?.loading} onClick={() => command(state?.loading ? 'stop' : 'reload')}>{state?.loading ? <X className="size-3.5" /> : <RotateCw className="size-3.5" />}</button>
        <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-full border border-edge-subtle bg-surface-base px-2.5 focus-within:border-accent">
          {isSecureUrl ? <Lock className="size-3 shrink-0 text-fg-subtle" aria-hidden /> : <Info className="size-3 shrink-0 text-fg-subtle" aria-hidden />}
          <input ref={input} aria-label={zh ? '搜索或输入网址' : 'Search or enter a URL'} autoComplete="off" spellCheck={false} value={displayAddress} onFocus={() => { setEditing(true); if (state?.url) setAddress(state.url); }} onBlur={() => setEditing(false)} onChange={(event) => setAddress(event.target.value)} placeholder={zh ? '搜索或输入网址' : 'Search or enter a URL'} className="h-full min-w-0 flex-1 bg-transparent text-xs text-fg outline-none placeholder:text-fg-subtle" />
        </div>
        {!isManagedTab && api?.requestGrant && state?.url && (!controlState || controlState.status === 'idle') ? (
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => setGrantMode((m) => (m === 'act' ? 'read' : 'act'))}
              disabled={busyAction}
              title={zh ? '切换 Agent 权限模式' : 'Toggle Agent permission mode'}
              className="inline-flex h-7 items-center rounded-md border border-edge-subtle bg-surface-base px-2 text-xs text-fg-muted hover:bg-surface-hover"
            >
              {grantMode === 'act' ? (zh ? '允许操作' : 'Act') : (zh ? '只读' : 'Read')}
            </button>
            <button
              type="button"
              onClick={() => void handleHandToAgent()}
              disabled={!canGrant || busyAction}
              title={unavailableDetail ?? (zh ? '授权当前标签给本轮 Agent' : 'Hand current tab to Agent for this turn')}
              className="inline-flex h-7 items-center gap-1 rounded-md bg-accent px-2 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-40"
            >
              <Bot className="size-3" />
              <span>{zh ? '交给 Agent' : 'Hand to Agent'}</span>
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
        {loginOrigin && api?.siteLogin ? <button type="button" className={control} aria-expanded={showSiteLogin}
          aria-label={zh ? '保存和填写网站登录凭据' : 'Saved site login'} onClick={() => setShowSiteLogin(value => !value)}>
          <KeyRound className="size-3.5" aria-hidden />
        </button> : null}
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

      {showSiteLogin && loginOrigin && state && api?.siteLogin ? <BrowserSiteLogin key={loginOrigin}
        tabId={state.id} origin={loginOrigin} send={api.siteLogin} zh={zh} /> : null}

      {managedActive ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-edge bg-surface-panel px-3 py-2 text-xs text-fg">
          <div className="flex min-w-0 flex-[1_1_12rem] items-center gap-2">
            <span
              className={`size-2 shrink-0 rounded-full ${
                managedStatus?.ownControl
                  ? 'bg-accent'
                  : managedStatus?.privacyPaused
                    ? 'bg-fg-subtle'
                    : managedStatus?.status === 'needs_user' || managedState?.status === 'needs_user'
                      ? 'animate-pulse bg-amber-500'
                      : 'animate-pulse bg-emerald-500'
              }`}
              aria-hidden
            />
            <span role="status" className="min-w-0 break-words font-medium">
              {managedStatus?.ownControl
                ? (zh ? '你正在操作，助手已暂停' : 'You are in control · Agent paused')
                : managedStatus?.privacyPaused
                  ? (zh ? `${managedStatus.controlOwner || '另一台设备'} 正在操作` : `${managedStatus.controlOwner || 'Another device'} has control`)
                  : managedStatus?.assistanceStatus === 'queued' || managedStatus?.assistanceStatus === 'resuming'
                    ? (zh ? '控制权已交还，正在自动继续任务…' : 'Control returned — resuming task…')
                    : managedStatus?.status === 'needs_user' || managedState?.status === 'needs_user'
                      ? (managedStatus?.reason || (zh ? '浏览器已保持打开，等待你操作' : 'Browser open — waiting for your action'))
                      : (managedStatus?.actionLabel || managedState?.actionLabel || (zh ? 'Agent 正在操作浏览器' : 'Agent is operating the browser'))}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {vaultOrigin && managedStatus && (
              <ManagedBrowserVaultMenu conversationId={scope} clientId={managed.clientId} epoch={managedStatus.controlEpoch} origin={vaultOrigin} zh={zh} />
            )}
            {canResumeWait(managedStatus) ? (
                <button type="button"
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-edge bg-surface-base px-2.5 text-xs text-fg hover:bg-surface-hover disabled:opacity-50"
                  disabled={managed.busy}
                  onClick={() => void managed.changeControl('handback')}>
                  {zh ? '已完成，继续' : 'Done, resume'}
                </button>
              ) : null}
            {managedStatus && !managedStatus.privacyPaused ? (
              <button type="button"
                className={`inline-flex h-7 items-center gap-1 rounded-md px-2.5 text-xs font-medium disabled:opacity-50 ${
                  managedStatus.ownControl || managedStatus.status === 'needs_user'
                    ? 'bg-accent text-white hover:opacity-90'
                    : 'border border-edge bg-surface-base text-fg hover:bg-surface-hover'
                }`}
                disabled={managed.busy || managedStatus.approvalPending || managedStatus.takeoverPending || managedStatus.assistanceStatus === 'queued' || managedStatus.assistanceStatus === 'resuming'}
                onClick={() => void managed.changeControl(managedStatus.ownControl ? 'handback' : 'takeover')}>
                {managedStatus.ownControl
                  ? (zh ? '完成并交还' : 'Done, hand back')
                  : (zh ? '接管浏览器' : 'Take control')}
              </button>
            ) : null}
            {managedStatus && !managedStatus.stopped ? (
              <BrowserStopButton key={managedStatus.browserSessionId} zh={zh} disabled={managed.busy}
                onStop={() => void managed.stopTask()} />
            ) : null}
          </div>
          {managed.error ? <p role="alert" className="w-full text-red-500">{managed.error}</p> : null}
        </div>
      ) : null}

      {embeddedWait ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-edge bg-surface-inset px-3 py-2 text-xs">
          <span role="status">{embeddedWait.reason || (zh ? '请在此页面完成操作。' : 'Complete the required step on this page.')}</span>
          <button type="button" disabled={busyAction} onClick={() => void handleResume()}
            className="h-7 rounded-md bg-accent px-2 font-medium text-white disabled:opacity-50">
            {zh ? '交还给 Agent' : 'Return control to Agent'}
          </button>
        </div>
      ) : controlState && controlState.status !== 'idle' ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 border-b border-edge bg-surface-inset px-3 py-2 text-xs text-fg">
          <div className="flex min-w-0 items-center gap-1.5">
            {controlState.status === 'cross_origin_blocked' ? <ShieldAlert className="size-3.5 shrink-0 text-amber-500" /> : <Bot className="size-3.5 shrink-0 text-accent" />}
            <span className="truncate">
              {controlState.status === 'pending'
                ? (zh ? `已授权本轮${controlState.mode === 'read' ? '只读' : '操作'} ${safeHostname(controlState.origin)}，在聊天中发送任务即可开始` : `Authorized ${controlState.mode} on ${safeHostname(controlState.origin)} — send a message to start`)
                : controlState.status === 'active'
                  ? (zh ? `Agent 正在${controlState.mode === 'read' ? '只读观察' : '操作'} ${safeHostname(controlState.origin)}` : `Agent is ${controlState.mode === 'read' ? 'reading' : 'controlling'} ${safeHostname(controlState.origin)}`)
                  : controlState.status === 'cross_origin_blocked'
                    ? (zh ? `已拦截跨站跳转至 ${safeHostname(controlState.blockedUrl)}` : `Blocked cross-origin jump to ${safeHostname(controlState.blockedUrl)}`)
                    : (controlState.reason || (zh ? '已暂停，你可以手动操作此页面' : 'Paused — you are in control of this page'))}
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
              <button type="button" disabled={busyAction} onClick={() => void handleResume()} className="inline-flex h-7 items-center gap-1 rounded-md bg-accent px-2 text-xs font-medium text-white hover:opacity-90">
                <Play className="size-3" />
                <span>{zh ? '继续交给 Agent' : 'Resume Agent'}</span>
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
        ) : !state && error ? <div className="p-8 text-sm text-fg-muted">{zh ? '无法创建浏览器标签。关闭其他网页后重试。' : 'Browser tab could not be created. Close another page and try again.'}</div> : !state ? <div className="space-y-4 p-6"><Skeleton className="h-8 w-2/3" /><Skeleton className="h-40 w-full" /></div> : state.error ? <div role="alert" className="p-8"><p className="text-sm text-fg-muted">{state.error}</p><button type="button" className="mt-4 text-accent" onClick={() => command('reload')}>{zh ? '重试' : 'Retry'}</button></div> : !state.url ? <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center text-fg-muted"><Globe className="size-9" /><h2 className="text-lg text-fg">{zh ? '浏览网页' : 'Browse the web'}</h2><p className="text-sm">{zh ? '输入网址开始。网页内容不会自动发送到聊天。' : 'Enter an address to begin. Pages are not automatically shared with chat.'}</p></div> : null}
      </div>
    </div>
  );
}

export function useBrowserEvents() {
  useEffect(() => window.electronAPI?.browser?.onEvent((event) => {
    if (event.kind === 'state') {
      useEmbeddedBrowserStore.getState().update(event.state);
      useRightWorkspaceStore.getState().updateBrowserTitle(event.state.workspaceTabId, event.state.title);
    } else if (event.kind === 'focus-address') {
      window.dispatchEvent(new CustomEvent('browser-focus-address', { detail: event.workspaceTabId }));
    } else if (event.kind === 'overlay-stop') {
      window.dispatchEvent(new CustomEvent('browser-overlay-stop', { detail: event }));
    } else if (event.kind === 'open-managed-tab') {
      const workspace = useRightWorkspaceStore.getState();
      const pane = workspace.panes[event.scope];
      const reveal = useChatSessionStore.getState().focusedConversationId === event.scope
        && !pane?.open && !pane?.tabs.some(tab => tab.kind === 'browser');
      workspace.openManagedBrowserTab(event.workspaceTabId, event.scope, event.title, event.url, reveal);
    } else {
      const store = useRightWorkspaceStore.getState();
      const count = Object.values(store.panes).flatMap((p) => p.tabs).filter((t) => t.kind === 'browser').length;
      if (count < 24) store.openBrowser(event.url, event.scope, event.sourceTabId);
    }
  }), []);
}
