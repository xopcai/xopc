import { CheckCircle2, CreditCard, Globe, Hand, KeyRound, Maximize2, ShieldCheck } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { isBrowserToolActivityId, projectBrowserActivityDetails, toolActivityId, type BrowserActivityDriver, type TurnOutcomeDeliverable } from '@xopcai/gateway-contract';

import { Button } from '@/components/ui/button';
import { useEmbeddedBrowserStore } from '@/features/browser/browser-store';
import {
  localizeActionLabel,
  resolveBrowserDriver,
  resolveBrowserOpenAction,
  resolveBrowserSite,
  resolveBrowserSourceLabel,
} from '@/features/browser-preview/browser-activity-presentation';
import { BrowserStopButton } from '@/features/browser-preview/browser-stop-button';
import { useLiveBrowserCardRegistry } from '@/features/browser-preview/live-browser-card-registry';
import {
  assistanceTitle,
  canResumeWait,
  isChromePreviewPaused,
  openBrowserActivity,
  resumeManagedBrowserTask,
  stopManagedBrowserTask,
  useBrowserPreviewStatus,
  type BrowserPreviewStatus,
} from '@/features/browser-preview/managed-browser-control';
import { ManagedBrowserThumbnail } from '@/features/browser-preview/managed-browser-thumbnail';
import { parseToolResult } from '@/features/chat/tool-results/parse-tool-result';
import { AttachmentRenderer } from '@/features/chat/attachments/attachment-renderer';
import { attachmentFromDeliverable } from '@/features/chat/attachments/attachment-utils-core';
import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useLocaleStore } from '@/stores/locale-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

import type { MessageContent } from './messages.types';

function extractBrowserDetails(block: Extract<MessageContent, { type: 'tool_use' }>, isBrowserTool: boolean) {
  const parsed = parseToolResult(block.result);
  const direct = projectBrowserActivityDetails(parsed.details ?? block.details);
  if (direct) return direct;
  if (isBrowserTool && typeof block.result === 'string') {
    const trimmed = block.result.trim();
    if (trimmed.startsWith('{')) {
      try {
        return projectBrowserActivityDetails(JSON.parse(trimmed));
      } catch {
        // ignore non-JSON tool text
      }
    }
  }
  return undefined;
}

export function browserActivityForTurn(content: MessageContent[]) {
  let sessionId: string | undefined;
  let driver: BrowserActivityDriver | undefined;
  let site: string | undefined;
  let issue: string | undefined;
  let waitId: string | undefined;
  let verified = false;
  let running = false;
  const artifacts = new Map<string, TurnOutcomeDeliverable>();
  for (const block of content) {
    if (block.type !== 'tool_use') continue;
    const isBrowserTool = isBrowserToolActivityId(block.name);
    const toolId = toolActivityId(block.name);
    if (!isBrowserTool && toolId !== 'delegate_subagent') continue;
    const details = extractBrowserDetails(block, isBrowserTool);
    const input = block.input as { mode?: unknown } | undefined;
    running ||= block.status === 'running' && (isBrowserTool || input?.mode === 'browser');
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
  }
  if (!running && !sessionId && !issue && artifacts.size === 0) return undefined;
  return { sessionId, driver, site, issue, waitId, running, verified, files: [...artifacts.values()] };
}

type BrowserActivity = NonNullable<ReturnType<typeof browserActivityForTurn>>;
const emptyBrowserActivity: BrowserActivity = {
  sessionId: undefined, driver: undefined, site: undefined, issue: undefined, waitId: undefined,
  running: false, verified: false, files: [],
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
    <div className="px-3 pb-3">
      <div className="overflow-hidden rounded-xl border border-edge-subtle bg-surface-inset">
        <img
          src={src}
          alt={zh ? '任务完成时的页面快照' : 'Page snapshot at task completion'}
          draggable={false}
          className="block aspect-[16/10] max-h-40 w-full select-none object-cover object-top"
        />
      </div>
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
  const liveNarration = localizeActionLabel(target?.actionLabel, zh);
  const expanded = needsUser || human || resuming || target?.approvalPending || target?.takeoverPending || (!issue && !activity.files.length && (activity.running || Boolean(target)));

  const pending = stopping || resumingWait;
  const blocking = Boolean(target?.approvalPending || target?.takeoverPending || resuming);

  const heading = expanded && !stopped
    ? (zh ? '浏览器' : 'Browser')
    : stopped ? (zh ? '已停止浏览' : 'Browser stopped')
      : availableFiles.length ? (zh ? `已下载 ${availableFiles.length} 个文件` : `Downloaded ${availableFiles.length} ${availableFiles.length === 1 ? 'file' : 'files'}`)
        : failedFiles.length ? (zh ? '文件未能交付' : 'Files could not be delivered')
          : issue ?? (zh ? '浏览器' : 'Browser');

  const statusLine = stopped ? (site || (zh ? '任务已停止' : 'Task stopped'))
    : target?.approvalPending ? (zh ? '等待你的安全确认' : 'Approval required')
      : target?.takeoverPending ? (zh ? '正在交接控制权…' : 'Taking control…')
        : human ? [zh ? '你正在接管' : "You're in control", site].filter(Boolean).join(' · ')
          : needsUser && !resuming ? [assistanceTitle(target?.assistanceCategory, zh), site].filter(Boolean).join(' · ')
            : resuming ? (zh ? '正在继续任务…' : 'Resuming…')
              : chromePreviewPaused ? (zh ? 'Chrome 预览已暂停' : 'Chrome preview paused')
                : expanded ? [liveNarration || (zh ? '正在操作' : 'Working'), site && !(liveNarration ?? '').includes(site) ? site : undefined].filter(Boolean).join(' · ')
                  : [site, source].filter(Boolean).join(' · ') || (zh ? '已完成' : 'Done');

  const openAction = resolveBrowserOpenAction(target ?? (data?.available && data.status !== 'ended' ? data : undefined), zh);
  const openWatch = !readonly && conversationId
    ? () => {
        if (target) {
          openBrowserActivity(conversationId, target, needsUser && !blocking && target.mode === 'managed');
          return;
        }
        if (data?.available && data.status !== 'ended') {
          openBrowserActivity(conversationId, data, false);
          return;
        }
        const workspace = useRightWorkspaceStore.getState();
        const pane = workspace.panes[conversationId];
        const existingBrowserTab = pane?.tabs.find((tab) => tab.kind === 'browser');
        if (existingBrowserTab) {
          workspace.activate(existingBrowserTab.id, conversationId);
          workspace.setOpen(true, conversationId);
          return;
        }
        const nativeTab = Object.values(useEmbeddedBrowserStore.getState().tabs).find(
          (tab) => !tab.crashed && tab.managed?.conversationId === conversationId,
        );
        if (nativeTab) {
          workspace.openManagedBrowserTab(nativeTab.workspaceTabId, conversationId, nativeTab.title, nativeTab.url);
          return;
        }
        if (window.electronAPI?.browser) {
          workspace.openBrowser(undefined, conversationId);
          return;
        }
        workspace.openBrowserPreview(conversationId, 'managed');
      }
    : undefined;
  const canResumeDirectly = Boolean(canResumeWait(target) && conversationId);
  const canStopTask = Boolean(target && conversationId && target.mode === 'managed' && !stopped && target.status !== 'ended');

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
    <section
      ref={card}
      data-browser-activity
      data-browser-activity-live={isLiveCard ? 'true' : undefined}
      data-browser-wait-id={needsUser ? target.assistanceId : undefined}
      data-browser-activity-state={stopped ? 'stopped' : needsUser ? 'needs-user' : expanded ? 'active' : 'summary'}
      className={`w-full max-w-[21rem] self-start overflow-hidden rounded-2xl border bg-surface-panel text-sm ${
        needsUser ? 'border-amber-500/45' : 'border-edge'
      }`}
    >
      {/* Muse-style compact card header */}
      <div className="flex items-center gap-2.5 px-3.5 py-3">
        {!expanded && openWatch ? (
          <button
            type="button"
            disabled={pending}
            onClick={openWatch}
            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-default"
            aria-label={openAction}
          >
            <span
              className={`flex size-8 shrink-0 items-center justify-center rounded-xl ${
                needsUser
                  ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                  : expanded && !stopped
                    ? 'bg-accent/15 text-accent'
                    : 'bg-surface-base text-fg-muted'
              }`}
              aria-hidden
            >
              {needsUser ? (
                target?.assistanceCategory === 'login' ? <KeyRound className="size-4" />
                  : target?.assistanceCategory === 'payment' ? <CreditCard className="size-4" />
                    : target?.assistanceCategory === 'captcha' || target?.assistanceCategory === 'mfa' ? <ShieldCheck className="size-4" />
                      : <Hand className="size-4" />
              ) : <Globe className="size-4" />}
            </span>
            <div className="min-w-0 flex-1" role="status">
              <p className="truncate text-[13px] font-semibold leading-tight text-fg">{heading}</p>
              <p className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-fg-muted">
                {expanded && !stopped ? (
                  <span
                    className={`size-1.5 shrink-0 rounded-full ${
                      needsUser ? 'motion-safe:animate-pulse bg-amber-500'
                        : human ? 'bg-accent'
                          : 'motion-safe:animate-pulse bg-emerald-500'
                    }`}
                    aria-hidden
                  />
                ) : null}
                <span className="truncate">{statusLine}</span>
              </p>
            </div>
          </button>
        ) : (
          <>
            <span
              className={`flex size-8 shrink-0 items-center justify-center rounded-xl ${
                needsUser
                  ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                  : expanded && !stopped
                    ? 'bg-accent/15 text-accent'
                    : 'bg-surface-base text-fg-muted'
              }`}
              aria-hidden
            >
              {needsUser ? (
                target?.assistanceCategory === 'login' ? <KeyRound className="size-4" />
                  : target?.assistanceCategory === 'payment' ? <CreditCard className="size-4" />
                    : target?.assistanceCategory === 'captcha' || target?.assistanceCategory === 'mfa' ? <ShieldCheck className="size-4" />
                      : <Hand className="size-4" />
              ) : <Globe className="size-4" />}
            </span>
            <div className="min-w-0 flex-1" role="status">
              <p className="truncate text-[13px] font-semibold leading-tight text-fg">{heading}</p>
              <p className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-fg-muted">
                {expanded && !stopped ? (
                  <span
                    className={`size-1.5 shrink-0 rounded-full ${
                      needsUser ? 'motion-safe:animate-pulse bg-amber-500'
                        : human ? 'bg-accent'
                          : 'motion-safe:animate-pulse bg-emerald-500'
                    }`}
                    aria-hidden
                  />
                ) : null}
                <span className="truncate">{statusLine}</span>
              </p>
            </div>
          </>
        )}
        {expanded && !stopped && canStopTask ? (
          <BrowserStopButton
            key={target?.browserSessionId}
            zh={zh}
            compact
            disabled={pending}
            stopping={stopping}
            onStop={() => void runAction('stop')}
          />
        ) : !expanded && openWatch ? (
          <Button
            type="button"
            variant="secondary"
            disabled={pending}
            onClick={openWatch}
            className="h-7 shrink-0 rounded-lg px-2.5 text-xs font-medium"
          >
            {zh ? '打开' : 'Open'}
          </Button>
        ) : null}
      </div>

      {/* Muse-style inset live viewport preview */}
      {expanded && !stopped && showInlineViewport && canShowThumbnail && conversationId ? (
        <div className={needsUser && !blocking ? 'px-3 pb-2.5' : 'px-3 pb-3'}>
          <div className="group relative overflow-hidden rounded-xl border border-edge-subtle bg-surface-inset transition-colors hover:border-accent/50">
            {openWatch ? (
              <button
                type="button"
                disabled={pending}
                onClick={openWatch}
                className="block w-full cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                aria-label={openAction}
              >
                <ManagedBrowserThumbnail key={canShowThumbnail} conversationId={conversationId} sessionId={canShowThumbnail} zh={zh} />
                <span
                  aria-hidden
                  className="pointer-events-none absolute right-2 top-2 flex size-6 items-center justify-center rounded-md bg-black/55 text-white opacity-0 transition-opacity group-hover:opacity-100"
                >
                  <Maximize2 className="size-3.5" />
                </span>
              </button>
            ) : (
              <ManagedBrowserThumbnail key={canShowThumbnail} conversationId={conversationId} sessionId={canShowThumbnail} zh={zh} />
            )}
          </div>
        </div>
      ) : null}

      {/* Concise reason when user action is required */}
      {expanded && !stopped && needsUser && !blocking && target?.reason ? (
        <p className="px-3.5 pb-2.5 text-xs leading-relaxed text-fg-muted">{target.reason}</p>
      ) : null}

      {/* Bottom CTA button: shown for user-action takeover or when no inline clickable preview is rendered */}
      {expanded && !stopped && ((openWatch && (needsUser || !showInlineViewport)) || (needsUser && !blocking && canResumeDirectly)) ? (
        <div className="flex flex-col gap-1.5 px-3 pb-3">
          {openWatch && (needsUser || !showInlineViewport) ? (
            <Button
              type="button"
              variant={needsUser && !blocking ? 'primary' : 'secondary'}
              disabled={pending}
              onClick={openWatch}
              className="h-9 w-full justify-center rounded-xl text-xs font-medium"
            >
              {openAction}
            </Button>
          ) : null}
          {needsUser && !blocking && canResumeDirectly ? (
            <Button
              type="button"
              variant="ghost"
              disabled={pending}
              onClick={() => { void runAction('resume'); }}
              className="h-8 w-full justify-center gap-1.5 rounded-xl text-xs text-fg-muted hover:text-fg"
            >
              <CheckCircle2 className="size-3.5" aria-hidden />
              {resumingWait ? (zh ? '正在继续…' : 'Resuming…') : (zh ? '已完成，继续' : 'Done, resume')}
            </Button>
          ) : null}
        </div>
      ) : null}

      {actionError && <p role="alert" className="px-3.5 pb-3 text-xs text-danger">{actionError}</p>}

      {/* Post-run visual receipt thumbnail (only clean Agent-completed snapshots) */}
      {!expanded && !stopped && conversationId && data?.status === 'ended' && data.outcome === 'completed'
        && data.hasThumbnail && (!runId || !data.runId || data.runId === runId) ? (
          <OutcomeReceiptThumbnail conversationId={conversationId} runId={data.runId} zh={zh} />
        ) : null}

      {/* Post-run deliverables & actionable issues only (no repetitive step log) */}
      {(activity.issue === 'oauth_redirect' || activity.issue === 'chrome_control_stopped' || availableFiles.length > 0 || failedFiles.length > 0) ? (
        <div className="space-y-2 border-t border-edge-subtle px-3.5 py-2.5">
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
        </div>
      ) : null}
    </section>
  );
}
