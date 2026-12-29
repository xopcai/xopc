import {
  Check,
  CircleAlert,
  CreditCard,
  Download,
  EyeOff,
  FilePenLine,
  Globe,
  Hand,
  KeyRound,
  Maximize2,
  ShieldCheck,
  Square,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import {
  isBrowserToolActivityId,
  projectBrowserActivityDetails,
  toolActivityId,
  type BrowserActivityDriver,
  type TurnOutcomeDeliverable,
} from '@xopcai/gateway-contract';

import { Button } from '@/components/ui/button';
import { useEmbeddedBrowserStore } from '@/features/browser/browser-store';
import {
  localizeActionLabel,
  resolveBrowserDriver,
  resolveBrowserOpenAction,
  resolveBrowserSite,
  resolveBrowserSourceLabel,
} from '@/features/browser/browser-activity-presentation';
import {
  AssistanceCredentialTrigger,
  useAssistanceCredentialStore,
} from '@/features/browser/assistance-credential-host';
import { BrowserAssistanceVaultPanel } from '@/features/browser/browser-assistance-vault-panel';
import { BrowserStopButton } from '@/features/browser/browser-stop-button';
import { useLiveBrowserCardRegistry } from '@/features/browser/live-browser-card-registry';
import {
  assistanceHint,
  assistanceTitle,
  canResumeWait,
  focusChromeExtensionTab,
  isChromePreviewPaused,
  openBrowserActivity,
  resumeChromeExtensionTask,
  resumeManagedBrowserTask,
  stopManagedBrowserTask,
  useBrowserPreviewStatus,
  type BrowserPreviewStatus,
} from '@/features/browser/managed-browser-control';
import { ManagedBrowserThumbnail } from '@/features/browser/managed-browser-thumbnail';
import { AttachmentRenderer } from '@/features/chat/attachments/attachment-renderer';
import { attachmentFromDeliverable } from '@/features/chat/attachments/attachment-utils-core';
import { parseToolResult } from '@/features/chat/tool-results/parse-tool-result';
import { usePlaywrightInstall } from '@/features/settings/browser/use-playwright-install';
import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useLocaleStore } from '@/stores/locale-store';
import { isRightBrowserPaneOpenForScope, useRightWorkspaceStore } from '@/stores/right-workspace-store';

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

function isSetupRequiredBlock(block: Extract<MessageContent, { type: 'tool_use' }>): boolean {
  const parsed = parseToolResult(block.result);
  const raw = (parsed.details ?? block.details) as { kind?: unknown } | undefined;
  return raw?.kind === 'browser_setup_required';
}

export function browserActivityForTurn(content: MessageContent[]) {
  let sessionId: string | undefined;
  let driver: BrowserActivityDriver | undefined;
  let site: string | undefined;
  let issue: string | undefined;
  let waitId: string | undefined;
  let verified = false;
  let running = false;
  let setupRequired = false;
  const artifacts = new Map<string, TurnOutcomeDeliverable>();
  for (const block of content) {
    if (block.type !== 'tool_use') continue;
    const isBrowserTool = isBrowserToolActivityId(block.name);
    const toolId = toolActivityId(block.name);
    if (!isBrowserTool && toolId !== 'delegate_subagent') continue;
    if (isSetupRequiredBlock(block)) setupRequired = true;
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
  if (!running && !sessionId && !issue && !setupRequired && artifacts.size === 0) return undefined;
  return { sessionId, driver, site, issue, waitId, running, verified, setupRequired, files: [...artifacts.values()] };
}

type BrowserActivity = NonNullable<ReturnType<typeof browserActivityForTurn>>;
const emptyBrowserActivity: BrowserActivity = {
  sessionId: undefined, driver: undefined, site: undefined, issue: undefined, waitId: undefined,
  running: false, verified: false, setupRequired: false, files: [],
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
  oauth_redirect: ['登录跳转未成功', 'Sign-in redirect failed'],
  chrome_control_stopped: ['Chrome 协助已暂停', 'Chrome control was paused'],
  BLOCKED_URL: ['此网站需要确认或暂不可访问', 'Access to this site requires permission or is blocked'],
  POLICY_REQUIRES_USER: ['此步骤需要你亲自确认', 'This step requires your confirmation'],
  DRIVER_UNAVAILABLE: ['浏览器连接不可用', 'Browser connection unavailable'],
  SESSION_NOT_FOUND: ['网页已关闭', 'The webpage has closed'],
  TARGET_NOT_FOUND: ['未找到目标页面或按钮', 'The target page or control was not found'],
  EXPECTATION_FAILED: ['结果待核实', 'Result could not be verified'],
  ABORTED: ['已停止任务', 'Task stopped'],
  TIMEOUT: ['网页操作超时', 'Webpage action timed out'],
  UNSUPPORTED_PAGE: ['此页面暂不支持自动操作', 'This page does not support automated actions'],
};

function OutcomeReceiptThumbnail({
  conversationId,
  runId,
  site,
  zh,
  hasThumbnailHint,
  onOpen,
  openLabel,
}: {
  conversationId: string;
  runId?: string;
  site?: string;
  zh: boolean;
  hasThumbnailHint?: boolean;
  onOpen?: () => void;
  openLabel?: string;
}) {
  const [src, setSrc] = useState('');
  const loadedRef = useRef(false);

  useEffect(() => {
    loadedRef.current = false;
    setSrc('');
  }, [conversationId, runId]);

  useEffect(() => {
    if (loadedRef.current) return;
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
        loadedRef.current = true;
        setSrc(objectUrl);
      } catch {
        // Silently omit receipt thumbnail when unavailable or expired.
      }
    })();
    return () => {
      controller.abort();
      if (objectUrl && !loadedRef.current) URL.revokeObjectURL(objectUrl);
    };
  }, [conversationId, hasThumbnailHint, runId]);

  useEffect(() => () => {
    if (src) URL.revokeObjectURL(src);
  }, [src]);

  if (!src) return null;
  const content = (
    <>
      {site ? (
        <div className="flex h-5 items-center gap-1.5 border-b border-edge-subtle bg-surface-panel px-2 text-[10px] text-fg-subtle">
          <span className="inline-flex gap-0.5" aria-hidden>
            <span className="size-1.5 rounded-full bg-edge-strong" />
            <span className="size-1.5 rounded-full bg-edge-strong" />
            <span className="size-1.5 rounded-full bg-edge-strong" />
          </span>
          <span className="truncate font-mono">{site}</span>
        </div>
      ) : null}
      <img
        src={src}
        alt={zh ? '任务完成时的页面快照' : 'Page snapshot at task completion'}
        draggable={false}
        className="block aspect-[16/10] max-h-40 w-full select-none object-cover object-top"
      />
    </>
  );
  return (
    <div className="px-2.5 pb-2.5" data-browser-outcome-thumbnail>
      <div className="group relative overflow-hidden rounded-lg border border-edge-subtle bg-surface-inset transition-colors hover:border-accent/50">
        {onOpen ? (
          <button
            type="button"
            onClick={onOpen}
            className="block w-full cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
            aria-label={openLabel || (zh ? '查看页面' : 'View page')}
          >
            {content}
            <span
              aria-hidden
              className="pointer-events-none absolute right-2 top-6 flex size-6 items-center justify-center rounded-md bg-black/55 text-white opacity-0 transition-opacity group-hover:opacity-100"
            >
              <Maximize2 className="size-3.5" />
            </span>
          </button>
        ) : content}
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
  const rightBrowserOpen = useRightWorkspaceStore((state) => isRightBrowserPaneOpenForScope(state, conversationId));
  const { search } = useLocation();
  const card = useRef<HTMLElement>(null);
  const clientId = useMemo(() => crypto.randomUUID(), []);
  const [stopping, setStopping] = useState(false);
  const [resumingWait, setResumingWait] = useState(false);
  const [installDone, setInstallDone] = useState(false);
  const activity = recordedActivity ?? emptyBrowserActivity;
  const [trackingWait, setTrackingWait] = useState(false);
  const trackLive = streaming || trackingWait;
  const [actionError, setActionError] = useState('');
  const playwrightInstall = usePlaywrightInstall(() => setInstallDone(true));
  const { data, mutate } = useBrowserPreviewStatus(
    !readonly && (streaming || activity.waitId || Boolean(recordedActivity && runId)) ? conversationId : null, trackLive ? 1200 : 0,
  );
  const target = readonly ? undefined : browserTargetForTurn(data, recordedActivity, streaming, runId);
  const stopped = Boolean(data?.stopped && (Boolean(data.runId && data.runId === runId) || Boolean(activity.waitId && activity.sessionId === data.browserSessionId)));
  const isLiveCard = Boolean(conversationId && target && !stopped && target.status !== 'ended');
  const activeAssistanceId = target?.status === 'needs_user' && !stopped ? target.assistanceId : undefined;
  const resolvedAssistanceIdRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    const prevAssistanceId = resolvedAssistanceIdRef.current;
    if (prevAssistanceId && prevAssistanceId !== activeAssistanceId) {
      useAssistanceCredentialStore.getState().closeSession(prevAssistanceId);
    }
    resolvedAssistanceIdRef.current = activeAssistanceId;
  }, [activeAssistanceId]);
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
  if (!recordedActivity && !target) return null;

  // Scenario 01: First-time browser component setup card (zero permission checkbox)
  if (activity.setupRequired && !target && !activity.files.length) {
    return (
      <section
        ref={card}
        data-browser-activity
        data-browser-activity-state="setup"
        className="w-full max-w-[20.5rem] self-start overflow-hidden rounded-2xl border border-edge bg-surface-panel text-sm shadow-surface"
      >
        <div className="flex items-center gap-2.5 px-3 py-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-fg" aria-hidden>
            {installDone ? <Check className="size-4" /> : <Download className="size-4" />}
          </span>
          <div className="min-w-0 flex-1" role="status">
            <p className="truncate text-[13.5px] font-semibold leading-snug text-fg">
              {installDone
                ? (zh ? '浏览器组件已就绪' : 'Browser component ready')
                : playwrightInstall.running
                  ? (zh ? '正在准备浏览器组件…' : 'Preparing browser component…')
                  : (zh ? '首次需要准备浏览器组件' : 'Install browser component')}
            </p>
            <p className="mt-0.5 truncate text-xs text-fg-muted">
              {installDone
                ? (zh ? '请重新发送即可自动打开网页' : 'Resend your request to open the webpage')
                : (zh ? '安装完成后即可自动打开网页并处理任务' : 'One-time setup to open webpages automatically')}
            </p>
          </div>
        </div>
        {!readonly && !installDone ? (
          <div className="flex items-center gap-2 px-3 pb-3 pl-[52px]">
            <Button
              type="button"
              variant="primary"
              disabled={playwrightInstall.running}
              onClick={() => void playwrightInstall.install()}
              className="h-8 rounded-lg px-3 text-xs font-medium"
            >
              {playwrightInstall.running ? (zh ? '正在安装…' : 'Installing…') : (zh ? '立即安装并继续' : 'Install & continue')}
            </Button>
          </div>
        ) : null}
        {playwrightInstall.error ? (
          <p role="alert" className="px-3 pb-3 text-xs text-danger-fg">{playwrightInstall.error}</p>
        ) : null}
      </section>
    );
  }

  const needsUser = target?.status === 'needs_user';
  const human = target?.status === 'human';
  const privacyPaused = Boolean(target?.privacyPaused && target.mode === 'managed');
  const chromePreviewPaused = isChromePreviewPaused(target);
  const resuming = target?.assistanceStatus === 'queued' || target?.assistanceStatus === 'resuming';
  const approvalPending = Boolean(target?.approvalPending);
  const canShowThumbnail = target?.mode === 'managed'
    && (target.status === 'running' || target.status === 'needs_user')
    && !target.takeoverPending
    && !target.privacyPaused
    ? target.browserSessionId
    : undefined;
  const showInlineViewport = Boolean(canShowThumbnail && conversationId);
  const availableFiles = activity.files.filter(file => file.availability === 'available' && file.uri?.startsWith('media://outbound/'));
  const failedFiles = activity.files.filter(file => file.availability !== 'available');
  const partialSuccess = availableFiles.length > 0 && failedFiles.length > 0;
  const driver = resolveBrowserDriver(target, activity.driver);
  const isChrome = driver === 'extension' || target?.mode === 'extension';
  const source = resolveBrowserSourceLabel(driver, zh);
  const issue = activity.issue ? issueLabels[activity.issue]?.[zh ? 0 : 1] ?? (zh ? '网页操作未完成' : 'Webpage action did not complete') : undefined;
  const site = resolveBrowserSite(target, activity.site);
  const liveNarration = localizeActionLabel(target?.actionLabel, zh);
  const expanded = needsUser || human || resuming || approvalPending || target?.takeoverPending || (!issue && !activity.files.length && (activity.running || Boolean(target)));

  const pending = stopping || resumingWait;
  const blocking = Boolean(approvalPending || target?.takeoverPending || resuming);
  const isLoginError = activity.issue === 'oauth_redirect';

  // Dedicated privacy-paused card when another device holds control (Scenario 06)
  if (privacyPaused) {
    return (
      <section
        ref={card}
        data-browser-activity
        data-browser-activity-live="true"
        data-browser-activity-state="privacy"
        className="w-full max-w-[20.5rem] self-start overflow-hidden rounded-2xl border border-edge bg-surface-panel text-sm shadow-surface"
      >
        <div className="flex items-center gap-2.5 px-3 py-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-grouped text-fg-muted" aria-hidden>
            <EyeOff className="size-4" />
          </span>
          <div className="min-w-0 flex-1" role="status">
            <p className="truncate text-[13.5px] font-semibold leading-snug text-fg">
              {zh ? '画面已自动隐藏' : 'Screen hidden for privacy'}
            </p>
            <p className="mt-0.5 truncate text-xs text-fg-muted">
              {zh
                ? `${target?.controlOwner || '另一台设备'}正在操作${site ? ` ${site}` : ''}`
                : `${target?.controlOwner || 'Another device'} is controlling${site ? ` ${site}` : ''}`}
            </p>
          </div>
        </div>
      </section>
    );
  }

  const inlineVaultCategory = !readonly
    && expanded
    && !stopped
    && needsUser
    && !blocking
    && conversationId
    && target?.assistanceId
    && target.assistanceVaultAvailable
    && (target.assistanceCategory === 'login' || target.assistanceCategory === 'mfa')
    ? target.assistanceCategory
    : undefined;

  // Contextual task-first heading (never generic "浏览器")
  const heading = stopped
    ? (zh ? '已停止任务' : 'Task stopped')
    : approvalPending
      ? (zh ? '确认后继续' : 'Confirm to continue')
      : target?.takeoverPending
        ? (zh ? '正在切换控制…' : 'Switching control…')
        : human
          ? (zh ? `你正在操作${site ? ` ${site}` : '网页'}` : `Controlling${site ? ` ${site}` : ' webpage'}`)
          : needsUser && !resuming
            ? (inlineVaultCategory
              ? `${assistanceTitle(inlineVaultCategory, zh)}${site ? ` · ${site}` : ''}`
              : isChrome
                ? (zh ? `请在 Chrome 中完成操作${site ? ` · ${site}` : ''}` : `Continue in Chrome${site ? ` · ${site}` : ''}`)
                : `${assistanceTitle(target?.assistanceCategory, zh)}${site ? ` ${site}` : ''}`)
            : resuming
              ? (zh ? '已交还，正在继续处理' : 'Handed back, resuming')
              : chromePreviewPaused
                ? (zh ? 'Chrome 预览已暂停' : 'Chrome preview paused')
                : expanded
                  ? (liveNarration || (zh ? `正在处理${site ? ` ${site}` : '网页'}` : `Working on${site ? ` ${site}` : ' webpage'}`))
                  : partialSuccess
                    ? (zh ? `已导出 ${availableFiles.length} 份，${failedFiles.length} 份未成功` : `${availableFiles.length} exported, ${failedFiles.length} failed`)
                    : availableFiles.length
                      ? (zh ? `已导出 ${availableFiles.length} 份文件` : `Exported ${availableFiles.length} ${availableFiles.length === 1 ? 'file' : 'files'}`)
                      : failedFiles.length
                        ? (zh ? '文件未能导出' : 'Files could not be exported')
                        : issue
                          ? issue
                          : (zh ? `已查看${site ? ` ${site}` : '网页'}` : `Checked${site ? ` ${site}` : ' webpage'}`);

  const siteContext = isChrome && site ? `Chrome · ${site}` : site || (isChrome ? 'Chrome' : source);

  const statusLine = stopped
    ? (availableFiles.length > 0 ? (zh ? '已下载的文件已为你保留' : 'Downloaded files were kept') : (siteContext || (zh ? '已结束本次网页操作' : 'Webpage task stopped')))
    : approvalPending
      ? (siteContext || (zh ? '等待你的确认' : 'Waiting for approval'))
      : human
        ? (zh ? '助手已暂停，完成后可交回' : 'Assistant paused — hand back when done')
        : needsUser && !resuming
          ? (target?.reason || assistanceHint(target?.assistanceCategory, zh))
          : resuming
            ? siteContext
            : isLoginError
              ? (zh ? `${site ? `${site} ` : ''}拒绝了本次第三方登录，可返回原页面重试` : 'Sign-in redirect was rejected. Retry from the original site.')
              : siteContext;

  const openAction = resolveBrowserOpenAction(target ?? (data?.available && data.status !== 'ended' ? data : undefined), zh);
  const openWatch = !readonly && conversationId
    ? () => {
        if (target?.mode === 'extension' && target.status === 'needs_user') {
          void focusChromeExtensionTab(conversationId).catch(() => {});
          openBrowserActivity(conversationId, target, false);
          return;
        }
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

  const canResumeManaged = Boolean(canResumeWait(target) && conversationId);
  const canResumeChrome = Boolean(target?.mode === 'extension' && needsUser && !blocking && conversationId);
  const canResumeDirectly = canResumeManaged || canResumeChrome;
  const canHandbackHuman = Boolean(human && target?.mode === 'managed' && conversationId && !stopped);
  const canStopTask = Boolean(
    target && conversationId && target.mode === 'managed' && !stopped && target.status !== 'ended'
    && !human && !approvalPending,
  );

  const runAction = async (action: 'resume' | 'stop') => {
    if (!target || !conversationId || pending) return;
    const resume = action === 'resume';
    const setPending = resume ? setResumingWait : setStopping;
    setPending(true);
    setActionError('');
    try {
      if (resume && target.mode === 'extension') {
        await resumeChromeExtensionTask(conversationId);
      } else {
        await (resume ? resumeManagedBrowserTask : stopManagedBrowserTask)(conversationId, clientId, target);
      }
    } catch {
      setActionError(resume
        ? (zh ? '未能继续，请核对网页状态后重试。' : 'Could not resume. Check the webpage and try again.')
        : (zh ? '未能确认任务已停止，请检查状态后重试。' : 'Stop not confirmed. Check the task and try again.'));
    } finally {
      await mutate().catch(() => {});
      setPending(false);
    }
  };

  const badgeTone = stopped
    ? 'bg-surface-grouped text-fg-muted'
    : isLoginError
      ? 'bg-danger-soft text-danger-fg'
      : needsUser || approvalPending || partialSuccess
        ? 'bg-warning-soft text-warning-fg'
        : !expanded && !issue && failedFiles.length === 0
          ? 'bg-success-soft text-success-fg'
          : 'bg-accent-soft text-accent-fg';

  const badgeIcon = stopped
    ? <Square className="size-3.5" />
    : isLoginError || partialSuccess
      ? <CircleAlert className="size-4" />
      : approvalPending
        ? <ShieldCheck className="size-4" />
        : human
          ? <Hand className="size-4" />
          : needsUser
            ? (target?.assistanceCategory === 'login' ? <KeyRound className="size-4" />
              : target?.assistanceCategory === 'form' ? <FilePenLine className="size-4" />
                : target?.assistanceCategory === 'payment' ? <CreditCard className="size-4" />
                  : target?.assistanceCategory === 'captcha' || target?.assistanceCategory === 'mfa' ? <ShieldCheck className="size-4" />
                    : <Hand className="size-4" />)
            : !expanded && !issue && failedFiles.length === 0
              ? <Check className="size-4" />
              : <Globe className="size-4" />;

  const showLiveDot = expanded && !stopped && !human && !needsUser && !approvalPending;
  const cardBorder = isLoginError
    ? 'border-danger-solid/40'
    : (needsUser || approvalPending) && !stopped
      ? 'border-warning-solid/40'
      : 'border-edge';

  const resumeLabel = resumingWait
    ? (zh ? '正在继续…' : 'Resuming…')
    : target?.assistanceCategory === 'login' && !isChrome && target?.assistanceFormHints?.hasQrLoginCue
      ? (zh ? '已扫码，继续' : 'Scanned, resume')
      : (zh ? '已完成，继续' : 'Done, resume');

  return (
    <section
      ref={card}
      data-browser-activity
      data-browser-activity-live={isLiveCard ? 'true' : undefined}
      data-browser-wait-id={needsUser ? target.assistanceId : undefined}
      data-browser-activity-state={stopped ? 'stopped' : needsUser ? 'needs-user' : expanded ? 'active' : 'summary'}
      className={`w-full ${inlineVaultCategory ? 'max-w-[22.5rem]' : 'max-w-[20.5rem]'} self-start overflow-hidden rounded-2xl border bg-surface-panel text-sm shadow-surface ${cardBorder}`}
    >
      {/* Compact Playbook card header */}
      <div className="flex items-center gap-2.5 px-3 py-3">
        <span className={`relative flex size-8 shrink-0 items-center justify-center rounded-lg ${badgeTone}`} aria-hidden>
          {badgeIcon}
          {showLiveDot ? (
            <span className="absolute -bottom-0.5 -right-0.5 size-2 rounded-full border-2 border-surface-panel bg-success-solid motion-safe:animate-pulse" />
          ) : null}
        </span>

        <div className="min-w-0 flex-1" role="status">
          <p className="truncate text-[13.5px] font-semibold leading-snug text-fg">{heading}</p>
          <p className="mt-0.5 truncate text-xs text-fg-muted">{statusLine}</p>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {canHandbackHuman && !rightBrowserOpen ? (
            <Button
              type="button"
              variant="primary"
              disabled={pending}
              onClick={() => void runAction('resume')}
              className="h-7 rounded-lg px-2.5 text-xs font-medium"
            >
              {zh ? '交给助手' : 'Hand back'}
            </Button>
          ) : null}
          {!rightBrowserOpen && !expanded && openWatch && !isLoginError ? (
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={openWatch}
              className="h-7 rounded-lg px-2.5 text-xs font-medium"
            >
              {zh ? '查看页面' : 'View page'}
            </Button>
          ) : !rightBrowserOpen && expanded && !showInlineViewport && !needsUser && !human && !stopped && openWatch ? (
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={openWatch}
              className="h-7 rounded-lg px-2.5 text-xs font-medium"
            >
              {openAction}
            </Button>
          ) : null}
          {!rightBrowserOpen && expanded && !stopped && canStopTask ? (
            <BrowserStopButton
              key={target?.browserSessionId}
              zh={zh}
              compact
              disabled={pending}
              stopping={stopping}
              onStop={() => void runAction('stop')}
            />
          ) : null}
        </div>
      </div>

      {/* Inset low-FPS live viewport preview */}
      {expanded && !stopped && showInlineViewport && canShowThumbnail && conversationId ? (
        <div className="px-2.5 pb-2.5">
          <div className="group relative overflow-hidden rounded-lg border border-edge-subtle bg-surface-inset transition-colors hover:border-accent/50">
            {openWatch ? (
              <button
                type="button"
                disabled={pending}
                onClick={openWatch}
                className="block w-full cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
                aria-label={openAction}
              >
                <ManagedBrowserThumbnail
                  key={canShowThumbnail}
                  conversationId={conversationId}
                  sessionId={canShowThumbnail}
                  site={site}
                  liveBadge={target?.status === 'running' ? (zh ? '实时画面' : 'Live') : undefined}
                  glowTone={needsUser || approvalPending ? 'waiting' : !human ? 'live' : 'none'}
                  zh={zh}
                />
                <span
                  aria-hidden
                  className="pointer-events-none absolute right-2 top-6 flex size-6 items-center justify-center rounded-md bg-black/55 text-white opacity-0 transition-opacity group-hover:opacity-100"
                >
                  <Maximize2 className="size-3.5" />
                </span>
              </button>
            ) : (
              <ManagedBrowserThumbnail
                key={canShowThumbnail}
                conversationId={conversationId}
                sessionId={canShowThumbnail}
                site={site}
                liveBadge={target?.status === 'running' ? (zh ? '实时画面' : 'Live') : undefined}
                glowTone={needsUser || approvalPending ? 'waiting' : !human ? 'live' : 'none'}
                zh={zh}
              />
            )}
          </div>
        </div>
      ) : null}

      {/* Credential entry: delegate to surface-level modal host when mounted so virtual list scrolling never unmounts an in-progress form */}
      {inlineVaultCategory && conversationId && target?.assistanceId ? (
        <BrowserActivityCredentialSlot
          conversationId={conversationId}
          assistanceId={target.assistanceId}
          category={inlineVaultCategory}
          site={site}
          zh={zh}
          onResumed={() => { void mutate(); }}
        />
      ) : null}

      {/* Unified horizontal Primary-left / Secondary-right action bar */}
      {!rightBrowserOpen && expanded && !stopped && needsUser && !blocking && (openWatch || canResumeDirectly) ? (
        <div className={`flex flex-wrap items-center gap-2 pb-3 ${showInlineViewport || inlineVaultCategory ? 'px-2.5' : 'px-3 pl-[52px]'}`}>
          {openWatch ? (
            <Button
              type="button"
              variant={inlineVaultCategory ? 'secondary' : 'primary'}
              disabled={pending}
              onClick={openWatch}
              className={`h-8 rounded-lg px-3 text-xs font-medium ${inlineVaultCategory ? 'text-fg-muted hover:text-fg' : ''}`}
            >
              {inlineVaultCategory
                ? (isChrome ? (zh ? '去 Chrome 操作' : 'Open Chrome') : (zh ? '去浏览器操作' : 'Open browser'))
                : openAction}
            </Button>
          ) : null}
          {canResumeDirectly ? (
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={() => { void runAction('resume'); }}
              className="h-8 rounded-lg px-3 text-xs font-medium text-fg-muted hover:text-fg"
            >
              {resumeLabel}
            </Button>
          ) : null}
        </div>
      ) : null}

      {/* Login redirect error recovery action (Scenario 14) */}
      {!expanded && !stopped && isLoginError && openWatch ? (
        <div className="flex items-center gap-2 px-3 pb-3 pl-[52px]">
          <Button
            type="button"
            variant="primary"
            disabled={pending}
            onClick={openWatch}
            className="h-8 rounded-lg px-3 text-xs font-medium"
          >
            {zh ? '重新登录' : 'Sign in again'}
          </Button>
        </div>
      ) : null}

      {actionError ? <p role="alert" className="px-3 pb-3 text-xs text-danger-fg">{actionError}</p> : null}

      {/* Post-run visual receipt thumbnail (persisted per conversation + runId) */}
      {!readonly && !expanded && !stopped && !issue && availableFiles.length === 0 && failedFiles.length === 0
        && conversationId && (runId || (data?.status === 'ended' && data.outcome === 'completed' && data.hasThumbnail))
        && !(data?.runId === runId && data?.status === 'ended' && data.outcome && data.outcome !== 'completed') ? (
          <OutcomeReceiptThumbnail
            conversationId={conversationId}
            runId={runId ?? data?.runId}
            site={site}
            zh={zh}
            hasThumbnailHint={data?.runId === (runId ?? data?.runId) ? data?.hasThumbnail : undefined}
            onOpen={openWatch}
            openLabel={zh ? '查看页面' : 'View page'}
          />
        ) : null}

      {/* Post-run deliverables & per-file failure rows (Scenarios 12–13) */}
      {(activity.issue === 'chrome_control_stopped' || availableFiles.length > 0 || failedFiles.length > 0) ? (
        <div className="space-y-1.5 border-t border-edge-subtle px-2.5 py-2">
          {activity.issue === 'chrome_control_stopped' ? (
            <p className="px-1 text-xs text-fg-muted">
              {zh ? '请在源设备的 Chrome 扩展中恢复协助。' : 'Resume control in the xopc Chrome extension on the source device.'}
            </p>
          ) : null}
          {availableFiles.length ? (
            <AttachmentRenderer attachments={availableFiles.map(attachmentFromDeliverable)} authToken={authToken} conversationId={conversationId} />
          ) : null}
          {failedFiles.map(file => (
            <div key={file.artifactId} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs">
              <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-danger-soft text-danger-fg" aria-hidden>
                <CircleAlert className="size-3.5" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-fg">{file.title}</p>
                <p className="truncate text-[11px] text-danger-fg">
                  {zh ? '下载中断，可稍后重试' : 'Download interrupted, retry later'}
                </p>
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </section>
  );
}

function BrowserActivityCredentialSlot(props: {
  conversationId: string;
  assistanceId: string;
  category: 'login' | 'mfa';
  site?: string;
  zh: boolean;
  onResumed?: () => void;
}) {
  const hostCount = useAssistanceCredentialStore((state) => state.hostCount);
  if (hostCount > 0) {
    return <AssistanceCredentialTrigger {...props} />;
  }
  return <BrowserAssistanceVaultPanel {...props} />;
}
