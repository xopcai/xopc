import { ArrowUpRight, CheckCircle2, CreditCard, Globe, Hand, KeyRound, Lock, Maximize2, ShieldCheck } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { projectBrowserActivityDetails, toolActivityId, type BrowserActivityDriver, type BrowserActivityStep, type TurnOutcomeDeliverable } from '@xopcai/gateway-contract';

import { Button } from '@/components/ui/button';
import { useEmbeddedBrowserStore } from '@/features/browser/browser-store';
import { localizeActionLabel, resolveBrowserDriver, resolveBrowserOpenAction, resolveBrowserSite, resolveBrowserSourceLabel } from '@/features/browser-preview/browser-activity-presentation';
import { BrowserStopButton } from '@/features/browser-preview/browser-stop-button';
import { useLiveBrowserCardRegistry } from '@/features/browser-preview/live-browser-card-registry';
import { assistanceHint, assistanceTitle, canResumeWait, isChromePreviewPaused, openBrowserActivity, resumeManagedBrowserTask, stopManagedBrowserTask, useBrowserPreviewStatus, type BrowserPreviewStatus } from '@/features/browser-preview/managed-browser-control';
import { ManagedBrowserThumbnail } from '@/features/browser-preview/managed-browser-thumbnail';
import { parseToolResult } from '@/features/chat/tool-results/parse-tool-result';
import { AttachmentRenderer } from '@/features/chat/attachments/attachment-renderer';
import { attachmentFromDeliverable } from '@/features/chat/attachments/attachment-utils-core';
import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useLocaleStore } from '@/stores/locale-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

import type { MessageContent } from './messages.types';

export function browserActivityForTurn(content: MessageContent[]) {
  let sessionId: string | undefined;
  let driver: BrowserActivityDriver | undefined;
  let site: string | undefined;
  let issue: string | undefined;
  let waitId: string | undefined;
  let verified = false;
  let running = false;
  const steps: BrowserActivityStep[] = [];
  const artifacts = new Map<string, TurnOutcomeDeliverable>();
  for (const block of content) {
    if (block.type !== 'tool_use') continue;
    const toolId = toolActivityId(block.name);
    if (toolId !== 'browser_use' && toolId !== 'delegate_subagent') continue;
    const details = projectBrowserActivityDetails(parseToolResult(block.result).details ?? block.details);
    const input = block.input as { mode?: unknown } | undefined;
    running ||= block.status === 'running' && (toolId === 'browser_use' || input?.mode === 'browser');
    const activity = details?.browserActivity;
    if (activity) {
      sessionId = activity.sessionId ?? sessionId;
      driver = activity.driver ?? driver;
      site = activity.site ?? site;
      issue = activity.issue;
      verified ||= activity.verified === true;
      waitId = undefined;
    }
    if (details?.kind === 'browser_assistance_required') {
      sessionId = details.browserSessionId ?? sessionId;
      waitId = details.waitId;
    }
    for (const item of details?.artifacts ?? []) artifacts.set(item.artifactId, item);
    for (const step of details?.browserSteps ?? []) {
      const previous = steps.at(-1);
      if (previous?.action !== step.action || previous.site !== step.site || previous.result !== step.result) steps.push(step);
    }
  }
  if (!running && !sessionId && !issue && artifacts.size === 0) return undefined;
  return { sessionId, driver, site, issue, waitId, running, verified, files: [...artifacts.values()], steps: steps.slice(-20) };
}

type BrowserActivity = NonNullable<ReturnType<typeof browserActivityForTurn>>;
const emptyBrowserActivity: BrowserActivity = {
  sessionId: undefined, driver: undefined, site: undefined, issue: undefined, waitId: undefined,
  running: false, verified: false, files: [], steps: [],
};

export function browserTargetForTurn(data: BrowserPreviewStatus | undefined, activity: BrowserActivity | undefined, streaming: boolean, runId?: string) {
  if (!data?.available || !data.browserSessionId || data.status === 'ended') return;
  if (activity?.waitId && activity.waitId === data.assistanceId && activity.sessionId === data.browserSessionId) return data;
  if (!streaming) {
    if ((data.status === 'human' || data.status === 'needs_user' || data.assistanceStatus === 'queued' || data.assistanceStatus === 'resuming') && runId && data.runId === runId && !activity?.waitId) {
      return data;
    }
    return;
  }
  if (data.runId && data.runId !== runId) return;
  if (activity?.sessionId === data.browserSessionId || (runId && data.runId === runId)) return data;
}

const issueLabels: Record<string, [string, string]> = {
  oauth_redirect: ['登录页返回回调地址错误', 'The sign-in page rejected the callback address'],
  chrome_control_stopped: ['Chrome 控制已停止', 'Chrome control was stopped'],
  BLOCKED_URL: ['此站点需要授权或已被阻止', 'Access to this site requires permission or is blocked'],
  POLICY_REQUIRES_USER: ['此步骤需要你确认', 'This step requires your confirmation'],
  DRIVER_UNAVAILABLE: ['浏览器连接不可用', 'Browser connection unavailable'],
  SESSION_NOT_FOUND: ['浏览器页面已关闭', 'The browser page has closed'],
  TARGET_NOT_FOUND: ['找不到目标页面或控件', 'The target page or control was not found'],
  EXPECTATION_FAILED: ['结果待核实', 'Result could not be verified'],
  ABORTED: ['浏览器操作已停止', 'Browser operation stopped'],
  TIMEOUT: ['浏览器操作超时', 'Browser operation timed out'],
  UNSUPPORTED_PAGE: ['此页面不支持浏览器操作', 'This page does not support browser operations'],
};

function OutcomeReceiptThumbnail({ conversationId, runId, zh }: {
  conversationId: string;
  runId?: string;
  zh: boolean;
}) {
  const [src, setSrc] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    let objectUrl = '';
    const query = runId ? `?runId=${encodeURIComponent(runId)}` : '';
    void (async () => {
      try {
        const res = await apiFetch(
          apiUrl(`/api/browser/preview/${encodeURIComponent(conversationId)}/outcome-thumbnail${query}`),
          { signal: controller.signal },
        );
        if (!res.ok || controller.signal.aborted) return;
        const blob = await res.blob();
        if (controller.signal.aborted || blob.size === 0) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      } catch {
        // Silently omit receipt thumbnail when unavailable or expired.
      }
    })();
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [conversationId, runId]);

  if (!src) return null;
  return (
    <div className="border-t border-edge-subtle bg-surface-inset">
      <img
        src={src}
        alt={zh ? '任务完成时的页面快照' : 'Page snapshot at task completion'}
        draggable={false}
        className="block aspect-[16/9] max-h-36 w-full select-none object-cover object-top"
      />
    </div>
  );
}

export function BrowserActivityCard({ activity: recordedActivity, authToken, conversationId, streaming, readonly, runId }: {
  activity?: BrowserActivity;
  authToken?: string;
  conversationId?: string | null;
  streaming: boolean;
  readonly: boolean;
  runId?: string;
}) {
  const zh = useLocaleStore(state => state.language === 'zh');
  const { search } = useLocation();
  const card = useRef<HTMLElement>(null);
  const clientId = useMemo(() => crypto.randomUUID(), []);
  const [stopping, setStopping] = useState(false);
  const [resumingWait, setResumingWait] = useState(false);
  const activity = recordedActivity ?? emptyBrowserActivity;
  const [trackingWait, setTrackingWait] = useState(false);
  const trackLive = streaming || trackingWait;
  const [actionError, setActionError] = useState('');
  const { data, mutate } = useBrowserPreviewStatus(
    !readonly && (streaming || activity.waitId || Boolean(recordedActivity && runId)) ? conversationId : null, trackLive ? 1200 : 0,
  );
  const target = readonly ? undefined : browserTargetForTurn(data, recordedActivity, streaming, runId);
  const stopped = Boolean(data?.stopped && (Boolean(data.runId && data.runId === runId) || Boolean(activity.waitId && activity.sessionId === data.browserSessionId)));
  const isLiveCard = Boolean(conversationId && target && !stopped && target.status !== 'ended');
  useEffect(() => {
    setTrackingWait(Boolean(target?.assistanceId || target?.status === 'human'));
  }, [target?.assistanceId, target?.status]);
  useEffect(() => {
    if (target?.status !== 'needs_user' || !target.assistanceId) return;
    if (new URLSearchParams(search).get('browserWait') === target.assistanceId) {
      card.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [search, target?.assistanceId, target?.status]);
  useEffect(() => { setActionError(''); }, [target?.browserSessionId, target?.assistanceId, target?.status]);
  useLayoutEffect(() => {
    if (!isLiveCard || !conversationId) return;
    const element = card.current;
    if (!element) return;
    const { register, unregister } = useLiveBrowserCardRegistry.getState();
    register(conversationId, element);
    return () => unregister(conversationId, element);
  }, [conversationId, isLiveCard]);
  const activeWorkspaceBrowserTabId = useRightWorkspaceStore((state) => {
    if (!conversationId || typeof window === 'undefined' || !window.electronAPI?.browser) return undefined;
    const pane = state.panes[conversationId];
    if (!pane?.open || !pane.activeId) return undefined;
    const activeTab = pane.tabs.find((tab) => tab.id === pane.activeId);
    return activeTab?.kind === 'browser' ? activeTab.id : undefined;
  });
  const nativeSessionVisible = useEmbeddedBrowserStore((state) => {
    if (!activeWorkspaceBrowserTabId || !target?.browserSessionId) return false;
    const tab = state.tabs[activeWorkspaceBrowserTabId];
    return Boolean(
      tab
      && !tab.crashed
      && !tab.error
      && tab.managed?.sessionId === target.browserSessionId
      && tab.managed.status !== 'idle',
    );
  });
  if (!recordedActivity && !target) return null;

  const needsUser = target?.status === 'needs_user';
  const human = target?.status === 'human';
  const chromePreviewPaused = isChromePreviewPaused(target);
  const resuming = target?.assistanceStatus === 'queued' || target?.assistanceStatus === 'resuming';
  const canShowThumbnail = target?.mode === 'managed'
    && (target.status === 'running' || target.status === 'needs_user')
    && !target.takeoverPending
    && !target.approvalPending
    && !target.privacyPaused
    ? target.browserSessionId
    : undefined;
  // Skip redundant frame-capture polling when Electron's native WebContentsView is already visible side-by-side.
  const showInlineViewport = Boolean(canShowThumbnail && conversationId && !nativeSessionVisible);
  const availableFiles = activity.files.filter(file => file.availability === 'available' && file.uri?.startsWith('media://outbound/'));
  const failedFiles = activity.files.filter(file => file.availability !== 'available');
  const driver = resolveBrowserDriver(target, activity.driver);
  const source = resolveBrowserSourceLabel(driver, zh);
  const issue = activity.issue ? issueLabels[activity.issue]?.[zh ? 0 : 1] ?? (zh ? '浏览器操作未完成' : 'Browser operation did not complete') : undefined;
  const site = resolveBrowserSite(target, activity.site);
  const isSecure = Boolean(target?.url?.startsWith('https://'));
  const liveNarration = localizeActionLabel(target?.actionLabel, zh);
  const expanded = needsUser || human || resuming || target?.approvalPending || target?.takeoverPending || (!issue && !activity.files.length && (activity.running || Boolean(target)));

  const needsUserTitle = assistanceTitle(target?.assistanceCategory, zh);
  const pending = stopping || resumingWait;
  const blocking = Boolean(target?.approvalPending || target?.takeoverPending || resuming);
  const title = stopped ? (zh ? '浏览器任务已停止' : 'Browser task stopped')
    : target?.approvalPending ? (zh ? '等待你的安全授权确认' : 'Approval needed to continue')
    : target?.takeoverPending ? (zh ? '正在交接控制权…' : 'Transferring control…')
    : human ? (zh ? '浏览器已由人工接管' : 'Browser under manual control')
    : needsUser && !resuming ? needsUserTitle
      : resuming ? (zh ? '控制权已交还，正在自动继续…' : 'Control returned — resuming…')
        : availableFiles.length ? (zh ? `已下载 ${availableFiles.length} 个文件` : `Downloaded ${availableFiles.length} ${availableFiles.length === 1 ? 'file' : 'files'}`)
          : failedFiles.length ? (zh ? '文件未能交付' : 'Files could not be delivered')
            : chromePreviewPaused ? (zh ? 'Chrome 预览已暂停' : 'Chrome preview paused')
              : issue ?? (liveNarration && (activity.running || target) ? liveNarration
                : activity.running || target ? (zh ? '正在浏览网页' : 'Browsing the web')
                  : activity.verified ? (zh ? '已浏览网页' : 'Browsed the web')
                    : activity.waitId ? (zh ? '曾请求人工接管' : 'Manual takeover was requested')
                      : (zh ? '已使用浏览器' : 'Used the browser'));

  const openAction = resolveBrowserOpenAction(target, zh);

  const openWatch = target && conversationId
    ? () => openBrowserActivity(conversationId, target, needsUser && !blocking && target.mode === 'managed')
    : undefined;
  const canResumeDirectly = Boolean(canResumeWait(target) && conversationId);
  const canStopTask = Boolean(target && conversationId && target.mode === 'managed' && !stopped && target.status !== 'ended');
  const showHeaderOpenButton = Boolean(openWatch && (!expanded || (!showInlineViewport && !needsUser && !blocking)));
  const showAssistanceActions = Boolean(expanded && !stopped && needsUser && !blocking && (openWatch || canResumeDirectly));

  const runAction = async (action: 'resume' | 'stop') => {
    if (!target || !conversationId || pending) return;
    const resume = action === 'resume';
    const setPending = resume ? setResumingWait : setStopping;
    setPending(true);
    setActionError('');
    try {
      await (resume ? resumeManagedBrowserTask : stopManagedBrowserTask)(conversationId, clientId, target);
    } catch {
      setActionError(resume
        ? (zh ? '未能继续，请核对浏览器状态后重试。' : 'Could not resume. Check the browser and try again.')
        : (zh ? '未能确认任务已停止，请检查状态后重试。' : 'Stop not confirmed. Check the task and try again.'));
    } finally {
      await mutate().catch(() => {});
      setPending(false);
    }
  };

  return (
    <section ref={card} data-browser-activity data-browser-activity-live={isLiveCard ? 'true' : undefined}
      data-browser-wait-id={needsUser ? target.assistanceId : undefined}
      data-browser-activity-state={stopped ? 'stopped' : needsUser ? 'needs-user' : expanded ? 'active' : 'summary'}
      className={`w-full max-w-md self-start overflow-hidden rounded-2xl border bg-surface-panel text-sm ${
        needsUser ? 'border-amber-500/45' : 'border-edge'
      }`}>
      {/* Muse-style compact mini-browser header */}
      <div className="flex items-center gap-2.5 px-3 py-2.5">
        <span className={`flex size-7 shrink-0 items-center justify-center rounded-lg ${
          needsUser ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400' : 'bg-surface-base text-fg-muted'
        }`} aria-hidden>
          {needsUser ? (
            target?.assistanceCategory === 'login' ? <KeyRound className="size-3.5" />
              : target?.assistanceCategory === 'payment' ? <CreditCard className="size-3.5" />
                : target?.assistanceCategory === 'captcha' || target?.assistanceCategory === 'mfa' ? <ShieldCheck className="size-3.5" />
                  : <Hand className="size-3.5" />
          ) : <Globe className="size-3.5" />}
        </span>
        <div className="min-w-0 flex-1" role="status">
          <div className="flex items-center gap-1.5">
            {expanded && !stopped ? (
              <span className={`size-1.5 shrink-0 rounded-full ${
                needsUser ? 'motion-safe:animate-pulse bg-amber-500'
                  : human ? 'bg-accent'
                    : 'motion-safe:animate-pulse bg-emerald-500'
              }`} aria-hidden />
            ) : null}
            <p className="truncate text-[13px] font-medium text-fg">{title}</p>
          </div>
          <p className="flex items-center gap-1 truncate text-xs text-fg-muted">
            {isSecure ? <Lock className="size-2.5 shrink-0 opacity-75" aria-hidden /> : null}
            <span className="truncate">{[site, source].filter(Boolean).join(' · ')}</span>
          </p>
        </div>
        {(showHeaderOpenButton || (expanded && !stopped && canStopTask)) ? (
          <div className="flex shrink-0 items-center gap-1">
            {showHeaderOpenButton && openWatch ? (
              <Button type="button" variant={needsUser && !blocking ? 'primary' : 'secondary'} className="h-7 gap-1 px-2 text-xs"
                disabled={pending} onClick={openWatch}>
                {openAction}
                <ArrowUpRight className="size-3" aria-hidden />
              </Button>
            ) : null}
            {expanded && !stopped && canStopTask ? (
              <BrowserStopButton key={target?.browserSessionId} zh={zh} disabled={pending} stopping={stopping}
                onStop={() => void runAction('stop')} />
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Inline Live Mini-Browser Viewport */}
      {expanded && !stopped && showInlineViewport && canShowThumbnail && conversationId ? (
        <div className="group/viewport relative border-t border-edge-subtle bg-surface-inset">
          {openWatch ? (
            <button
              type="button"
              disabled={pending} onClick={openWatch}
              className="relative block w-full cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
              aria-label={openAction}
            >
              <ManagedBrowserThumbnail key={canShowThumbnail} conversationId={conversationId} sessionId={canShowThumbnail} zh={zh} />
              <span className="pointer-events-none absolute right-2 top-2 inline-flex items-center gap-1 rounded-full bg-black/60 px-2 py-0.5 text-[11px] font-medium text-white opacity-85 backdrop-blur-xs transition-opacity group-hover/viewport:opacity-100">
                <Maximize2 className="size-3" aria-hidden />
                {zh ? '放大' : 'Expand'}
              </span>
            </button>
          ) : (
            <ManagedBrowserThumbnail key={canShowThumbnail} conversationId={conversationId} sessionId={canShowThumbnail} zh={zh} />
          )}
        </div>
      ) : null}

      {/* Muse-style Sentinel reason & privacy banner when user assistance is needed */}
      {expanded && !stopped && needsUser && !blocking ? (
        <div className="space-y-1 border-t border-edge-subtle bg-amber-500/5 px-3 py-2 text-xs text-fg">
          {target.reason && <p className="break-words">{target.reason}</p>}
          {target.mode === 'managed' && <p className="leading-5 text-fg-muted">{assistanceHint(target.assistanceCategory, zh)}</p>}
        </div>
      ) : null}

      {/* Assistance actions when user intervention is explicitly required */}
      {showAssistanceActions ? (
        <div className="flex flex-wrap items-center gap-1.5 border-t border-edge-subtle bg-surface-base/60 px-3 py-2">
          {openWatch ? (
            <Button
              type="button"
              variant="primary"
              disabled={pending} onClick={openWatch}
              className="h-7 gap-1 px-2.5 text-xs"
            >
              {openAction}
            </Button>
          ) : null}
          {canResumeDirectly ? (
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={() => { void runAction('resume'); }}
              className="h-7 gap-1 px-2 text-xs"
            >
              <CheckCircle2 className="size-3" aria-hidden />
              {resumingWait ? (zh ? '正在继续…' : 'Resuming…') : (zh ? '已完成，继续' : 'Done, resume')}
            </Button>
          ) : null}
        </div>
      ) : null}

      {actionError && <p role="alert" className="px-3 py-2 text-xs text-danger">{actionError}</p>}

      {/* Post-run visual receipt thumbnail (only clean Agent-completed snapshots) */}
      {!expanded && !stopped && conversationId && data?.status === 'ended' && data.outcome === 'completed'
        && data.hasThumbnail && (!runId || !data.runId || data.runId === runId) ? (
          <OutcomeReceiptThumbnail conversationId={conversationId} runId={data.runId} zh={zh} />
        ) : null}

      {/* Post-run receipt details / issues / downloaded files / collapsible steps */}
      {(activity.issue === 'oauth_redirect' || activity.issue === 'chrome_control_stopped' || availableFiles.length > 0 || failedFiles.length > 0 || activity.steps.length > 0) ? (
        <div className="space-y-2 border-t border-edge-subtle px-3 py-2.5">
          {activity.issue === 'oauth_redirect' ? (
            <p className="text-xs text-fg-muted">{zh ? '可从站点原入口重新发起登录。' : 'You can start sign-in again from the original site.'}</p>
          ) : null}
          {activity.issue === 'chrome_control_stopped' ? (
            <p className="text-xs text-fg-muted">{zh ? '请在源设备的 xopc 扩展中恢复浏览器控制。' : 'Resume browser control in the xopc extension on the source device.'}</p>
          ) : null}
          {availableFiles.length ? (
            <AttachmentRenderer attachments={availableFiles.map(attachmentFromDeliverable)} authToken={authToken} conversationId={conversationId} />
          ) : null}
          {failedFiles.length ? (
            <p className="break-all text-xs text-fg-muted">
              {zh ? '未能交付' : 'Unavailable'} · {failedFiles.map(file => file.title).join(', ')}
            </p>
          ) : null}
          {activity.steps.length ? (
            <details className="text-xs text-fg-muted">
              <summary className="cursor-pointer py-0.5 select-none">{zh ? `浏览步骤（${activity.steps.length}）` : `Browser steps (${activity.steps.length})`}</summary>
              <ol className="ms-4 mt-1 list-decimal space-y-1">
                {activity.steps.map((step, index) => (
                  <li key={index}>{[
                    stepLabels[step.action][zh ? 0 : 1], step.site,
                    step.result === 'incomplete' ? (zh ? '未完成' : 'Incomplete') : undefined,
                  ].filter(Boolean).join(' · ')}</li>
                ))}
              </ol>
            </details>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

const stepLabels = {
  navigate: ['打开网站', 'Open website'],
  read: ['查看页面', 'Read page'],
  interact: ['操作网页', 'Interact with page'],
  download: ['下载文件', 'Download files'],
  assist: ['请求人工操作', 'Request manual input'],
} as const;
