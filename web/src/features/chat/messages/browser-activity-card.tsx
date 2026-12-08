import { Globe } from 'lucide-react';
import { projectBrowserActivityDetails, toolActivityId, type TurnOutcomeDeliverable } from '@xopcai/gateway-contract';

import { Button } from '@/components/ui/button';
import { openBrowserActivity, useBrowserPreviewStatus } from '@/features/browser-preview/managed-browser-control';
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

export function BrowserActivityCard({ activity, authToken, conversationId, streaming, readonly }: {
  activity: NonNullable<ReturnType<typeof browserActivityForTurn>>;
  authToken?: string;
  conversationId?: string | null;
  streaming: boolean;
  readonly: boolean;
}) {
  const zh = useLocaleStore(state => state.language === 'zh');
  const { data } = useBrowserPreviewStatus(!readonly && (streaming || activity.waitId) ? conversationId : null, streaming || activity.waitId ? 1200 : 4000);
  const exactSession = Boolean(data?.available && activity.sessionId && activity.sessionId === data.browserSessionId);
  const matchingWait = Boolean(exactSession && activity.waitId && activity.waitId === data?.assistanceId);
  const live = exactSession && (streaming || matchingWait);
  const needsUser = matchingWait && data?.status === 'needs_user';
  const human = matchingWait && data?.status === 'human';
  const resuming = matchingWait && (data?.assistanceStatus === 'queued' || data?.assistanceStatus === 'resuming');
  const availableFiles = activity.files.filter(file => file.availability === 'available' && file.uri?.startsWith('media://outbound/'));
  const failedFiles = activity.files.filter(file => file.availability !== 'available');
  const source = activity.driver === 'desktop' ? (zh ? 'xopc 内置浏览器' : 'xopc built-in browser')
    : activity.driver === 'extension' || (live && data?.mode === 'extension') ? ['Chrome', live && data?.sourceDevice].filter(Boolean).join(' · ')
      : activity.driver === 'playwright' || (live && data?.mode === 'managed') ? (zh ? '服务器浏览器' : 'Server browser')
        : (zh ? '浏览器' : 'Browser');
  const issue = activity.issue ? issueLabels[activity.issue]?.[zh ? 0 : 1] ?? (zh ? '浏览器操作未完成' : 'Browser operation did not complete') : undefined;
  if (!streaming && !live && !activity.verified && !issue && !activity.waitId && activity.files.length === 0) return null;
  const title = human ? (zh ? '人工操作中' : 'Waiting for manual input')
    : needsUser ? (zh ? '需要你操作网页' : 'Your action is needed in the browser')
      : resuming ? (zh ? '正在恢复浏览器操作' : 'Resuming browser operation')
        : availableFiles.length ? (zh ? `已下载 ${availableFiles.length} 个文件` : `Downloaded ${availableFiles.length} ${availableFiles.length === 1 ? 'file' : 'files'}`)
          : failedFiles.length ? (zh ? '文件未能交付' : 'Files could not be delivered')
            : issue ?? (activity.verified ? (zh ? '已验证网页结果' : 'Browser result verified')
              : streaming ? (zh ? '正在使用浏览器' : 'Using the browser')
                : (zh ? '曾请求人工操作' : 'Manual browser input was requested'));

  return (
    <section data-browser-activity className="rounded-xl border border-edge bg-surface-base p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Globe className="size-4 shrink-0 text-fg-muted" aria-hidden />
        <div className="min-w-0 flex-1" role="status">
          <p className="font-medium text-fg">{title}</p>
          <p className="truncate text-xs text-fg-muted">{[source, activity.site].filter(Boolean).join(' · ')}</p>
        </div>
        {live && data && conversationId ? (
          <Button type="button" variant={needsUser ? 'primary' : 'secondary'} className="h-8 px-2 text-xs"
            onClick={() => openBrowserActivity(conversationId, data, needsUser && data.mode === 'managed')}>
            {needsUser && data.mode === 'extension' ? (zh ? '查看接管方式' : 'View Chrome handoff')
              : needsUser ? (zh ? '我来操作' : 'Take over')
              : human ? (zh ? '返回浏览器' : 'Return to browser')
                : data.mode === 'extension' ? (zh ? '查看 Chrome' : 'View Chrome')
                  : (zh ? '查看浏览器' : 'View browser')}
          </Button>
        ) : null}
      </div>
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
