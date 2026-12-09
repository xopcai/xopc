import { ArrowUpRight, Globe, Hand } from 'lucide-react';
import { projectBrowserActivityDetails, toolActivityId, type TurnOutcomeDeliverable } from '@xopcai/gateway-contract';

import { Button } from '@/components/ui/button';
import { openBrowserActivity, useBrowserPreviewStatus, type BrowserPreviewStatus } from '@/features/browser-preview/managed-browser-control';
import { parseToolResult } from '@/features/chat/tool-results/parse-tool-result';
import { AttachmentRenderer } from '@/features/chat/attachments/attachment-renderer';
import { attachmentFromDeliverable } from '@/features/chat/attachments/attachment-utils-core';
import { useLocaleStore } from '@/stores/locale-store';

import type { MessageContent } from './messages.types';

export function browserActivityForTurn(content: MessageContent[]) {
  let sessionId: string | undefined;
  let driver: string | undefined;
  let site: string | undefined;
  let issue: string | undefined;
  let waitId: string | undefined;
  let verified = false;
  let running = false;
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
  }
  if (!running && !sessionId && !issue && artifacts.size === 0) return undefined;
  return { sessionId, driver, site, issue, waitId, running, verified, files: [...artifacts.values()] };
}

type BrowserActivity = NonNullable<ReturnType<typeof browserActivityForTurn>>;

export function browserTargetForTurn(data: BrowserPreviewStatus | undefined, activity: BrowserActivity, streaming: boolean, runId?: string) {
  if (!data?.available || !data.browserSessionId || data.status === 'ended') return;
  if (activity.waitId && activity.waitId === data.assistanceId && activity.sessionId === data.browserSessionId) return data;
  if (!streaming || (data.runId && data.runId !== runId)) return;
  if (activity.sessionId === data.browserSessionId || (activity.running && runId && data.runId === runId)) return data;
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

export function BrowserActivityCard({ activity, authToken, conversationId, streaming, readonly, runId }: {
  activity: BrowserActivity;
  authToken?: string;
  conversationId?: string | null;
  streaming: boolean;
  readonly: boolean;
  runId?: string;
}) {
  const zh = useLocaleStore(state => state.language === 'zh');
  const { data } = useBrowserPreviewStatus(!readonly && (streaming || activity.waitId) ? conversationId : null, 1200);
  const target = readonly ? undefined : browserTargetForTurn(data, activity, streaming, runId);
  const needsUser = target?.status === 'needs_user';
  const human = target?.status === 'human';
  const resuming = target?.assistanceStatus === 'queued' || target?.assistanceStatus === 'resuming';
  const availableFiles = activity.files.filter(file => file.availability === 'available' && file.uri?.startsWith('media://outbound/'));
  const failedFiles = activity.files.filter(file => file.availability !== 'available');
  const source = activity.driver === 'desktop' || (target?.mode === 'managed' && target.browserTabId)
    ? (zh ? 'xopc 内置浏览器' : 'xopc built-in browser')
    : activity.driver === 'extension' || target?.mode === 'extension' ? ['Chrome', target?.sourceDevice].filter(Boolean).join(' · ')
      : activity.driver === 'playwright' || target?.mode === 'managed' ? (zh ? '服务器浏览器' : 'Server browser')
        : (zh ? '浏览器' : 'Browser');
  const issue = activity.issue ? issueLabels[activity.issue]?.[zh ? 0 : 1] ?? (zh ? '浏览器操作未完成' : 'Browser operation did not complete') : undefined;
  const liveSite = target?.url ? URL.parse(target.url)?.host : undefined;
  const title = human ? (zh ? '人工操作中' : 'Manual control active')
    : needsUser ? (zh ? '需要你操作网页' : 'Your action is needed in the browser')
      : resuming ? (zh ? '正在恢复浏览器操作' : 'Resuming browser operation')
        : availableFiles.length ? (zh ? `已下载 ${availableFiles.length} 个文件` : `Downloaded ${availableFiles.length} ${availableFiles.length === 1 ? 'file' : 'files'}`)
          : failedFiles.length ? (zh ? '文件未能交付' : 'Files could not be delivered')
            : issue ?? (activity.verified ? (zh ? '已验证网页结果' : 'Browser result verified')
              : activity.running || target ? (zh ? '正在使用浏览器' : 'Using the browser')
                : activity.waitId ? (zh ? '曾请求人工操作' : 'Manual browser input was requested')
                  : (zh ? '已使用浏览器' : 'Browser activity'));
  const canOpen = target && conversationId && !target.privacyPaused;

  return (
    <section data-browser-activity className="rounded-xl border border-edge bg-surface-panel p-3 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-base text-fg-muted" aria-hidden>
          {needsUser ? <Hand className="size-4" /> : <Globe className="size-4" />}
        </span>
        <div className="min-w-0 flex-1" role="status">
          <p className="font-medium text-fg">{title}</p>
          <p className="truncate text-xs text-fg-muted">{[source, liveSite || activity.site].filter(Boolean).join(' · ')}</p>
        </div>
        {canOpen ? (
          <Button type="button" variant={needsUser ? 'primary' : 'secondary'} className="h-8 gap-1.5 px-2 text-xs"
            onClick={() => openBrowserActivity(conversationId, target, needsUser && target.mode === 'managed')}>
            {needsUser && target.mode === 'extension' ? (zh ? '查看 Chrome 接管方式' : 'View Chrome handoff')
              : needsUser ? (zh ? '我来操作' : 'Take over')
              : human ? (zh ? '返回浏览器' : 'Return to browser')
                : target.mode === 'extension' ? (zh ? '查看 Chrome' : 'View Chrome')
                  : (zh ? '查看浏览器' : 'View browser')}
            <ArrowUpRight className="size-3" aria-hidden />
          </Button>
        ) : null}
      </div>
      {needsUser && target.reason ? <p className="mt-2 break-words text-xs text-fg-muted">{target.reason}</p> : null}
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
    </section>
  );
}
