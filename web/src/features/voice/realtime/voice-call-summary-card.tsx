import { CheckCircle2, ChevronRight, FileText, Image as ImageIcon, Loader2, Mic, ShieldAlert, XCircle } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';

import { taskDetailModalHref } from '@/features/tasks/task-detail-route';
import { cn } from '@/lib/cn';

export interface VoiceCallSummaryTaskItem {
  taskId: string;
  title?: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'suspended';
  tools?: string[];
}

export interface VoiceCallSummaryApprovalItem {
  requestId: string;
  title: string;
  decision: 'approved' | 'rejected' | 'expired' | 'pending';
  riskLevel?: 'low' | 'medium' | 'high';
}

export interface VoiceCallSummaryArtifactItem {
  artifactId: string;
  kind: string;
  title: string;
}

export interface VoiceCallSummaryMetadata {
  callId: string;
  durationMs: number;
  language?: 'zh' | 'en';
  tasks: VoiceCallSummaryTaskItem[];
  approvals: VoiceCallSummaryApprovalItem[];
  artifacts: VoiceCallSummaryArtifactItem[];
  attachmentsCount: number;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREFIXED_ID_PATTERN = /^(?:task|tsk|run|call|req|tool|artifact|job)[-_][a-z0-9_-]{6,}$/i;
const RAW_TOOL_ID_PATTERN = /^[a-z][a-z0-9]*(?:[_./:-][a-z0-9]+)+$/;

function isRawIdentifierTitle(text: string, taskId?: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (taskId && trimmed === taskId.trim()) return true;
  if (/\s/.test(trimmed)) return false;
  return UUID_PATTERN.test(trimmed) || PREFIXED_ID_PATTERN.test(trimmed) || RAW_TOOL_ID_PATTERN.test(trimmed);
}

function resolveTaskTitle(task: VoiceCallSummaryTaskItem, index: number, total: number, zh: boolean): string {
  const cleaned = task.title?.replace(/\s+/g, ' ').replace(/^[#>*\-\s]+/, '').trim() ?? '';
  if (cleaned && !isRawIdentifierTitle(cleaned, task.taskId)) {
    return cleaned;
  }
  if (zh) return total > 1 ? `后台任务 ${index + 1}` : '后台任务';
  return total > 1 ? `Background task ${index + 1}` : 'Background task';
}

function formatDuration(durationMs: number, zh: boolean): string {
  const totalSec = Math.max(0, Math.round(durationMs / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (zh) {
    if (hours > 0) return mins > 0 ? `${hours}小时${mins}分` : `${hours}小时`;
    if (mins > 0) return secs > 0 ? `${mins}分${secs}秒` : `${mins}分钟`;
    return `${secs}秒`;
  }
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  if (mins > 0) return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
  return `${secs}s`;
}

function formatTaskBadge(status: VoiceCallSummaryTaskItem['status'], zh: boolean): { label: string; tone: string } {
  switch (status) {
    case 'running':
      return { label: zh ? '后台处理中' : 'Running', tone: 'bg-accent-soft text-accent-fg' };
    case 'completed':
      return { label: zh ? '已完成' : 'Completed', tone: 'bg-success-soft text-success-fg' };
    case 'suspended':
      return { label: zh ? '等待确认' : 'Needs input', tone: 'bg-warning-soft text-warning-fg' };
    case 'failed':
      return { label: zh ? '未完成' : 'Failed', tone: 'bg-danger-soft text-danger-fg' };
    case 'cancelled':
      return { label: zh ? '已取消' : 'Cancelled', tone: 'bg-surface-inset text-fg-subtle' };
  }
}

function TaskRowIcon({ status }: { status: VoiceCallSummaryTaskItem['status'] }) {
  switch (status) {
    case 'running':
      return <Loader2 className="size-3.5 shrink-0 animate-spin text-accent-fg motion-reduce:animate-none" aria-hidden />;
    case 'completed':
      return <CheckCircle2 className="size-3.5 shrink-0 text-success-fg" aria-hidden />;
    case 'suspended':
      return <ShieldAlert className="size-3.5 shrink-0 text-warning-fg" aria-hidden />;
    case 'failed':
    case 'cancelled':
      return <XCircle className={cn('size-3.5 shrink-0', status === 'failed' ? 'text-danger-fg' : 'text-fg-subtle')} aria-hidden />;
  }
}

function formatApprovalDecision(decision: VoiceCallSummaryApprovalItem['decision'], zh: boolean): string {
  switch (decision) {
    case 'approved': return zh ? '已同意' : 'Approved';
    case 'rejected': return zh ? '已拒绝' : 'Rejected';
    case 'expired': return zh ? '已过期' : 'Expired';
    case 'pending': return zh ? '待确认' : 'Pending';
  }
}

export function VoiceCallSummaryCard({
  summary,
  language,
}: {
  summary: VoiceCallSummaryMetadata;
  language: 'zh' | 'en';
}) {
  const zh = (summary.language ?? language) === 'zh';
  const { pathname, search } = useLocation();
  const returnTo = `${pathname}${search}`;
  const durationLabel = formatDuration(summary.durationMs, zh);

  return (
    <section
      data-voice-call-summary={summary.callId}
      aria-label={zh ? '语音通话摘要' : 'Voice call summary'}
      className="w-full max-w-md overflow-hidden rounded-xl border border-edge bg-surface-panel"
    >
      <header className="flex items-center justify-between gap-2 border-b border-edge-subtle bg-surface-inset/45 px-3.5 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex size-6 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-fg">
            <Mic className="size-3.5" aria-hidden />
          </span>
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-fg">
              {zh ? `语音通话 · ${durationLabel}` : `Voice call · ${durationLabel}`}
            </div>
            {summary.tasks.length > 0 ? (
              <div className="text-[11px] text-fg-subtle">
                {zh ? `委派了 ${summary.tasks.length} 项后台任务` : `${summary.tasks.length} background ${summary.tasks.length === 1 ? 'task' : 'tasks'}`}
              </div>
            ) : null}
          </div>
        </div>
      </header>

      <div className="divide-y divide-edge-subtle">
        {summary.tasks.length > 0 ? (
          <div className="space-y-1.5 p-2.5">
            {summary.tasks.map((task, index) => {
              const title = resolveTaskTitle(task, index, summary.tasks.length, zh);
              const badge = formatTaskBadge(task.status, zh);
              const safeTaskId = task.taskId.trim();
              const rowContent = (
                <>
                  <TaskRowIcon status={task.status} />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-medium text-fg" title={title}>{title}</div>
                    <div className="mt-0.5 text-[11px] text-fg-subtle">
                      {zh ? '点击查看进展或继续追问' : 'View progress or follow up'}
                    </div>
                  </div>
                  <span className={cn('shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium', badge.tone)}>
                    {badge.label}
                  </span>
                  {safeTaskId ? (
                    <ChevronRight className="size-3.5 shrink-0 text-fg-subtle transition-transform group-hover:translate-x-0.5 group-hover:text-fg" aria-hidden />
                  ) : null}
                </>
              );
              if (!safeTaskId) {
                return (
                  <div
                    key={`unnamed:${index}`}
                    className="flex items-center gap-2.5 rounded-lg border border-edge-subtle bg-surface-base px-3 py-2"
                  >
                    {rowContent}
                  </div>
                );
              }
              return (
                <Link
                  key={`${safeTaskId}:${index}`}
                  to={taskDetailModalHref(returnTo, safeTaskId)}
                  state={{ taskPreview: { id: safeTaskId, title } }}
                  className="group flex items-center gap-2.5 rounded-lg border border-edge-subtle bg-surface-base px-3 py-2 transition-colors hover:border-edge hover:bg-surface-hover/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  {rowContent}
                </Link>
              );
            })}
          </div>
        ) : null}

        {summary.approvals.length > 0 ? (
          <div className="space-y-1 px-3.5 py-2.5">
            <div className="text-[11px] font-medium text-fg-subtle">{zh ? '确认记录' : 'Approvals'}</div>
            {summary.approvals.map((approval) => (
              <div key={approval.requestId} className="flex items-center justify-between gap-2 text-xs">
                <span className="min-w-0 truncate text-fg">{approval.title}</span>
                <span className="shrink-0 rounded-md bg-surface-inset px-1.5 py-0.5 text-[11px] text-fg-muted">
                  {approval.riskLevel === 'high' ? (zh ? '高风险 · ' : 'High risk · ') : ''}
                  {formatApprovalDecision(approval.decision, zh)}
                </span>
              </div>
            ))}
          </div>
        ) : null}

        {summary.artifacts.length > 0 ? (
          <div className="space-y-1 px-3.5 py-2.5">
            <div className="text-[11px] font-medium text-fg-subtle">{zh ? '生成内容' : 'Artifacts'}</div>
            {summary.artifacts.map((artifact) => (
              <div key={artifact.artifactId} className="flex items-center gap-2 text-xs text-fg">
                <FileText className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                <span className="min-w-0 truncate">{artifact.title.replace(/^[#>*\-\s]+/, '').trim()}</span>
              </div>
            ))}
          </div>
        ) : null}

        {summary.attachmentsCount > 0 ? (
          <div className="flex items-center gap-2 px-3.5 py-2 text-xs text-fg-muted">
            <ImageIcon className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
            <span>
              {zh
                ? `通话中共享了 ${summary.attachmentsCount} 张图片`
                : `${summary.attachmentsCount === 1 ? '1 image' : `${summary.attachmentsCount} images`} shared during the call`}
            </span>
          </div>
        ) : null}
      </div>
    </section>
  );
}
