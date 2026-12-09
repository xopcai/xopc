import { ArrowUpRight, Globe, Hand, PanelsTopLeft } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { projectBrowserActivityDetails, toolActivityId, type BrowserActivityDriver, type BrowserActivityStep, type TurnOutcomeDeliverable } from '@xopcai/gateway-contract';

import { Button } from '@/components/ui/button';
import { isChromePreviewPaused, openBrowserActivity, useBrowserPreviewStatus, type BrowserPreviewStatus } from '@/features/browser-preview/managed-browser-control';
import { ManagedBrowserThumbnail } from '@/features/browser-preview/managed-browser-thumbnail';
import { parseToolResult } from '@/features/chat/tool-results/parse-tool-result';
import { AttachmentRenderer } from '@/features/chat/attachments/attachment-renderer';
import { attachmentFromDeliverable } from '@/features/chat/attachments/attachment-utils-core';
import { useLocaleStore } from '@/stores/locale-store';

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
  if (!streaming || (data.runId && data.runId !== runId)) return;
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
  const [thumbnailSession, setThumbnailSession] = useState<string>();
  const activity = recordedActivity ?? emptyBrowserActivity;
  const trackLive = Boolean(streaming || activity.waitId);
  const { data } = useBrowserPreviewStatus(
    !readonly && (trackLive || Boolean(recordedActivity && runId)) ? conversationId : null, trackLive ? 1200 : 0,
  );
  const target = readonly ? undefined : browserTargetForTurn(data, recordedActivity, streaming, runId);
  useEffect(() => {
    if (target?.status !== 'needs_user' || !target.assistanceId) return;
    if (new URLSearchParams(search).get('browserWait') === target.assistanceId) {
      card.current?.scrollIntoView?.({ block: 'nearest' });
    }
  }, [search, target?.assistanceId, target?.status]);
  if (!recordedActivity && !target) return null;
  const needsUser = target?.status === 'needs_user';
  const human = target?.status === 'human';
  const chromePreviewPaused = isChromePreviewPaused(target);
  const resuming = target?.assistanceStatus === 'queued' || target?.assistanceStatus === 'resuming';
  const stopped = data?.stopped && (Boolean(data.runId && data.runId === runId) || Boolean(activity.waitId && activity.sessionId === data.browserSessionId));
  const thumbnail = target?.mode === 'managed' && target.status === 'running'
    && !target.takeoverPending && !target.approvalPending && !target.privacyPaused && !target.sensitive ? target.browserSessionId : undefined;
  const availableFiles = activity.files.filter(file => file.availability === 'available' && file.uri?.startsWith('media://outbound/'));
  const failedFiles = activity.files.filter(file => file.availability !== 'available');
  const driver = target?.handoffBrowser === 'embedded' ? 'desktop'
    : target?.driver ?? activity.driver ?? (target?.mode === 'extension' ? 'extension' : target?.mode === 'managed' ? 'playwright' : undefined);
  const source = driver === 'extension' ? 'Chrome'
    : browserSourceLabels[driver ?? 'unknown'][zh ? 0 : 1];
  const issue = activity.issue ? issueLabels[activity.issue]?.[zh ? 0 : 1] ?? (zh ? '浏览器操作未完成' : 'Browser operation did not complete') : undefined;
  const site = (target?.url ? URL.parse(target.url)?.hostname : undefined) || activity.site;
  const expanded = needsUser || human || resuming || (!issue && !activity.files.length && (activity.running || Boolean(target)));
  const title = stopped ? (zh ? '浏览器任务已停止' : 'Browser task stopped')
    : target?.approvalPending ? (zh ? '等你确认网站访问' : 'Website approval needed')
    : human ? (zh ? '人工操作中' : 'Manual control active')
    : needsUser ? (zh ? '需要你操作网页' : 'Your action is needed in the browser')
      : resuming ? (zh ? '正在恢复浏览器操作' : 'Resuming browser operation')
        : availableFiles.length ? (zh ? `已下载 ${availableFiles.length} 个文件` : `Downloaded ${availableFiles.length} ${availableFiles.length === 1 ? 'file' : 'files'}`)
          : failedFiles.length ? (zh ? '文件未能交付' : 'Files could not be delivered')
            : chromePreviewPaused ? (zh ? 'Chrome 预览已暂停' : 'Chrome preview paused')
              : issue ?? (activity.running || target ? (zh ? '正在浏览网页' : 'Browsing the web')
                : activity.verified ? (zh ? '已浏览网页' : 'Browsed the web')
                  : activity.waitId ? (zh ? '曾请求人工操作' : 'Manual browser input was requested')
                    : (zh ? '已使用浏览器' : 'Used the browser'));
  const action = needsUser && target.handoffBrowser === 'embedded' ? (zh ? '前往原标签' : 'Open original tab')
    : needsUser && target.mode === 'extension' ? (zh ? '在 Chrome 中继续' : 'Continue in Chrome')
      : needsUser ? (zh ? '我来操作' : 'Take over')
        : human ? (zh ? '返回浏览器' : 'Return to browser')
          : chromePreviewPaused ? (zh ? '查看操作指引' : 'View instructions')
            : target?.mode === 'extension' ? (zh ? '查看 Chrome' : 'View Chrome')
              : (zh ? '查看浏览器' : 'View browser');
  const open = target && conversationId ? () => openBrowserActivity(conversationId, target, needsUser && target.mode === 'managed') : undefined;

  return (
    <section ref={card} data-browser-activity data-browser-wait-id={needsUser ? target.assistanceId : undefined}
      data-browser-activity-state={stopped ? 'stopped' : needsUser ? 'needs-user' : expanded ? 'active' : 'summary'}
      className="w-full max-w-sm self-start rounded-xl border border-edge bg-surface-panel p-3 text-sm">
      <div className="flex items-center gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-base text-fg-muted" aria-hidden>
          {needsUser ? <Hand className="size-4" /> : <Globe className="size-4" />}
        </span>
        <div className="min-w-0 flex-1" role="status">
          <p className="font-medium text-fg">{title}</p>
          <p className="truncate text-xs text-fg-muted">{[source, site].filter(Boolean).join(' · ')}</p>
        </div>
        {!expanded && open ? (
          <Button type="button" variant={needsUser ? 'primary' : 'secondary'} className="h-8 gap-1.5 px-2 text-xs"
            onClick={open}>
            {action}
            <ArrowUpRight className="size-3" aria-hidden />
          </Button>
        ) : null}
      </div>
      {expanded && !stopped ? (
        <div className="mt-3 flex min-h-28 flex-col items-center justify-center gap-3 rounded-lg bg-surface-base px-4 py-3 text-center">
          {!needsUser ? <PanelsTopLeft className="size-5 text-fg-muted" aria-hidden /> : null}
          {needsUser && target.reason ? <p className="max-w-prose break-words text-xs text-fg-muted">{target.reason}</p> : null}
          {open ? (
            <Button type="button" variant={needsUser ? 'primary' : 'secondary'} onClick={open}
              className={needsUser ? 'min-h-9 w-full' : 'min-h-8 gap-1.5 px-3 text-xs'}>
              {action}
              {!needsUser ? <ArrowUpRight className="size-3" aria-hidden /> : null}
            </Button>
          ) : !needsUser ? <p className="text-xs text-fg-muted">{resuming
            ? (zh ? '即将继续处理网页' : 'Continuing on the page')
            : (zh ? '正在打开页面' : 'Opening the page')}</p> : null}
          {thumbnail && conversationId ? (
            thumbnailSession === thumbnail
              ? <ManagedBrowserThumbnail key={thumbnail} conversationId={conversationId} sessionId={thumbnail} zh={zh} />
              : <Button type="button" variant="ghost" className="h-7 px-2 text-xs" onClick={() => setThumbnailSession(thumbnail)}>
                {zh ? '在聊天中预览' : 'Preview in chat'}
              </Button>
          ) : null}
        </div>
      ) : null}
      {activity.issue === 'oauth_redirect' ? (
        <p className="mt-2 text-xs text-fg-muted">{zh ? '可从站点原入口重新发起登录。' : 'You can start sign-in again from the original site.'}</p>
      ) : null}
      {activity.issue === 'chrome_control_stopped' ? (
        <p className="mt-2 text-xs text-fg-muted">{zh ? '请在源设备的 xopc 扩展中恢复浏览器控制。' : 'Resume browser control in the xopc extension on the source device.'}</p>
      ) : null}
      {availableFiles.length ? (
        <div className="mt-2">
          <AttachmentRenderer attachments={availableFiles.map(attachmentFromDeliverable)} authToken={authToken} conversationId={conversationId} />
        </div>
      ) : null}
      {failedFiles.length ? (
        <p className="mt-2 break-all text-xs text-fg-muted">
          {zh ? '未能交付' : 'Unavailable'} · {failedFiles.map(file => file.title).join(', ')}
        </p>
      ) : null}
      {activity.steps.length ? (
        <details className="mt-2 text-xs text-fg-muted">
          <summary className="cursor-pointer py-1">{zh ? '浏览步骤' : 'Browser activity'}</summary>
          <ol className="ms-4 list-decimal space-y-1">
            {activity.steps.map((step, index) => (
              <li key={index}>{[
                stepLabels[step.action][zh ? 0 : 1], step.site,
                step.result === 'incomplete' ? (zh ? '未完成' : 'Incomplete') : undefined,
              ].filter(Boolean).join(' · ')}</li>
            ))}
          </ol>
        </details>
      ) : null}
    </section>
  );
}

const browserSourceLabels = {
  desktop: ['应用内浏览器', 'In-app browser'],
  playwright: ['应用内浏览器', 'In-app browser'],
  cdp: ['已连接的浏览器', 'Connected browser'],
  remote: ['云浏览器', 'Cloud browser'],
  device: ['另一台设备上的浏览器', 'Browser on another device'],
  unknown: ['浏览器', 'Browser'],
} as const;

const stepLabels = {
  navigate: ['打开网站', 'Open website'],
  read: ['查看页面', 'Read page'],
  interact: ['操作网页', 'Interact with page'],
  download: ['下载文件', 'Download files'],
  assist: ['请求人工操作', 'Request manual input'],
} as const;
