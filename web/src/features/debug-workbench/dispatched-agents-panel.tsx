import {
  ArrowUpRight,
  Bot,
  Cpu,
  GitBranch,
  Layers,
  Loader2,
  Square,
  Wrench,
} from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';
import {
  stopWorkbenchSubagent,
  type WorkbenchChildRun,
  type WorkbenchDelegatedTask,
} from './workbench-api';
import {
  formatDuration,
  formatTokens,
  type ProjectedSubagentGroup,
} from './workbench-projection';

function statusDot(status?: string): string {
  switch (status) {
    case 'running':
      return 'animate-pulse bg-accent';
    case 'success':
    case 'completed':
      return 'bg-success-solid';
    case 'failed':
    case 'error':
      return 'bg-danger-solid';
    default:
      return 'bg-warning-solid';
  }
}

export function DispatchedAgentsPanel({
  conversationId,
  subagentGroups,
  childRuns,
  delegatedTasks,
  onSelectSubagentGroup,
  onDrillIntoTrace,
  onRefreshAgents,
}: {
  conversationId?: string;
  subagentGroups: ProjectedSubagentGroup[];
  childRuns: WorkbenchChildRun[];
  delegatedTasks: WorkbenchDelegatedTask[];
  onSelectSubagentGroup: (groupId: string) => void;
  onDrillIntoTrace: (traceId: string, label: string) => void;
  onRefreshAgents?: () => void;
}) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const t = (en: string, cn: string) => (zh ? cn : en);
  const [stoppingId, setStoppingId] = useState<string | null>(null);

  const handleStopChild = async (child: WorkbenchChildRun) => {
    const parentConv = child.parentConversationId || conversationId;
    if (!parentConv) return;
    setStoppingId(child.id);
    try {
      await stopWorkbenchSubagent(parentConv, child.id);
      onRefreshAgents?.();
    } catch {
      /* ignore */
    } finally {
      setStoppingId(null);
    }
  };

  const hasAny = subagentGroups.length > 0 || childRuns.length > 0 || delegatedTasks.length > 0;
  if (!hasAny) {
    return (
      <div className="rounded-2xl bg-surface-panel p-8 text-center text-sm text-fg-subtle shadow-surface">
        <GitBranch className="mx-auto mb-2.5 size-6 opacity-60" aria-hidden />
        {t(
          'No subagents or delegated specialist agents were dispatched in this run or conversation.',
          '本次运行及当前会话暂未派发 Subagent 或其他 Specialist Agent。',
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* 1. Inline Subagents captured inside this Trace */}
      {subagentGroups.length > 0 && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-fg">
              <GitBranch className="size-3.5 text-accent-fg" aria-hidden />
              {t('Inline Subagents in This Run', '本次运行内嵌的 Subagent')} ({subagentGroups.length})
            </h3>
            <span className="text-[11px] text-fg-subtle">
              {t('Full System Prompt, tools & steps captured in-trace', '完整 System Prompt、工具调用与步骤已同链采集')}
            </span>
          </div>
          <div className="space-y-2.5">
            {subagentGroups.map((group) => (
              <div key={group.id} className="rounded-2xl bg-surface-panel p-4 shadow-surface">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={cn('size-2 rounded-full', statusDot(group.status))} aria-hidden />
                      <span className="text-xs font-semibold text-fg">{group.label}</span>
                      {group.modelRef && (
                        <span className="inline-flex items-center gap-1 rounded-md bg-surface-grouped px-2 py-0.5 font-mono text-[11px] text-fg-muted">
                          <Cpu className="size-3 text-fg-subtle" aria-hidden />
                          {group.modelRef}
                        </span>
                      )}
                    </div>
                    {group.goal && (
                      <p className="line-clamp-2 text-xs leading-relaxed text-fg-muted">{group.goal}</p>
                    )}
                    <div className="flex flex-wrap items-center gap-3 pt-0.5 font-mono text-[11px] text-fg-subtle">
                      <span className="inline-flex items-center gap-1">
                        <Layers className="size-3" aria-hidden />
                        {group.stepCount} {t('steps', '步')}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Wrench className="size-3" aria-hidden />
                        {group.toolCount} {t('tools', '工具')}
                      </span>
                      <span>{formatTokens(group.totalInputTokens)} in / {formatTokens(group.totalOutputTokens)} out</span>
                      <span>{formatDuration(group.durationMs)}</span>
                    </div>
                  </div>
                  <Button
                    variant="secondary"
                    onClick={() => onSelectSubagentGroup(group.id)}
                    className="h-8 shrink-0 rounded-xl px-3 py-0 text-xs text-accent-fg"
                  >
                    {t('Inspect steps', '查看内部步骤')}
                    <ArrowUpRight className="size-3.5" aria-hidden />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 2. Live & Background Subagents from child-run-monitor */}
      {childRuns.length > 0 && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-fg">
              <Bot className="size-3.5 text-accent-fg" aria-hidden />
              {t('Live & Background Subagents', '实时 / 后台 Subagent 监控')} ({childRuns.length})
            </h3>
          </div>
          <div className="space-y-2.5">
            {childRuns.map((child) => {
              const matchedInline = subagentGroups.find((g) => g.conversationId === child.id);
              return (
                <div key={child.id} className="space-y-2.5 rounded-2xl bg-surface-panel p-4 shadow-surface">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        {child.status === 'running' ? (
                          <Loader2 className="size-3.5 animate-spin text-accent-fg" aria-hidden />
                        ) : (
                          <span className={cn('size-2 rounded-full', statusDot(child.status))} aria-hidden />
                        )}
                        <span className="text-xs font-semibold text-fg">
                          {child.agentId ? `Subagent · ${child.agentId}` : 'Subagent'}
                        </span>
                        <span className="font-mono text-[11px] text-fg-subtle">{child.status}</span>
                        {child.modelRef && (
                          <span className="rounded-md bg-surface-grouped px-2 py-0.5 font-mono text-[11px] text-fg-muted">
                            {child.modelRef}
                          </span>
                        )}
                      </div>
                      <p className="text-xs leading-relaxed text-fg-muted">{child.task}</p>
                      {child.allowedTools && child.allowedTools.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {child.allowedTools.slice(0, 10).map((tool) => (
                            <span key={tool} className="rounded-md bg-surface-grouped px-1.5 py-0.5 font-mono text-[10px] text-fg-muted">
                              {tool}
                            </span>
                          ))}
                          {child.allowedTools.length > 10 && (
                            <span className="font-mono text-[10px] text-fg-subtle">+{child.allowedTools.length - 10}</span>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {child.status === 'running' && (
                        <Button
                          variant="ghost"
                          disabled={stoppingId === child.id}
                          onClick={() => void handleStopChild(child)}
                          className="h-8 rounded-xl px-2.5 py-0 text-xs text-danger-fg hover:bg-danger-soft hover:text-danger-fg dark:text-danger-fg"
                        >
                          <Square className="size-3 fill-current" aria-hidden />
                          {t('Stop', '中止')}
                        </Button>
                      )}
                      {matchedInline ? (
                        <Button
                          variant="secondary"
                          onClick={() => onSelectSubagentGroup(matchedInline.id)}
                          className="h-8 rounded-xl px-3 py-0 text-xs text-accent-fg"
                        >
                          {t('Focus steps', '定位步骤')}
                          <ArrowUpRight className="size-3.5" aria-hidden />
                        </Button>
                      ) : child.traceId ? (
                        <Button
                          variant="secondary"
                          onClick={() => onDrillIntoTrace(child.traceId!, `Subagent · ${child.agentId ?? child.id.slice(0, 6)}`)}
                          className="h-8 rounded-xl px-3 py-0 text-xs text-accent-fg"
                        >
                          {t('Open Trace', '进入独立追踪')}
                          <ArrowUpRight className="size-3.5" aria-hidden />
                        </Button>
                      ) : null}
                    </div>
                  </div>

                  {child.output.trim() && (
                    <details open={child.status === 'running'} className="rounded-xl bg-surface-grouped p-3">
                      <summary className="cursor-pointer text-[11px] font-medium text-fg-muted">
                        {child.status === 'running'
                          ? t('Live Subagent Output Stream', '子 Agent 实时执行日志')
                          : t('Captured Subagent Output', '子 Agent 执行日志')}
                      </summary>
                      <pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-5 text-fg">
                        {child.output.trim()}
                      </pre>
                    </details>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 3. Delegated Specialist Agents (delegate_task) */}
      {delegatedTasks.length > 0 && (
        <section className="space-y-2.5">
          <div className="flex items-center justify-between px-1">
            <h3 className="flex items-center gap-1.5 text-xs font-semibold text-fg">
              <ArrowUpRight className="size-3.5 text-accent-fg" aria-hidden />
              {t('Delegated Specialist Agents (delegate_task)', '跨 Agent 委派任务 (delegate_task)')} ({delegatedTasks.length})
            </h3>
          </div>
          <div className="space-y-2">
            {delegatedTasks.map((task) => (
              <div key={task.taskId} className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface-panel p-4 shadow-surface">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={cn('size-2 rounded-full', statusDot(task.traceStatus ?? task.sessionStatus ?? task.status))} aria-hidden />
                    <span className="truncate text-xs font-semibold text-fg">{task.title}</span>
                    {task.agentId && (
                      <span className="rounded-md bg-accent-soft px-2 py-0.5 font-mono text-[10px] font-medium text-accent-fg">
                        Agent: {task.agentId}
                      </span>
                    )}
                    <span className="font-mono text-[11px] text-fg-subtle">{task.status}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] text-fg-subtle">
                    {task.generations !== undefined && <span>{task.generations} {t('steps', '步')}</span>}
                    {task.toolCalls !== undefined && <span>{task.toolCalls} {t('tools', '工具')}</span>}
                    {task.tokens !== undefined && <span>{formatTokens(task.tokens)} tok</span>}
                    <span>{new Date(task.updatedAt).toLocaleString(zh ? 'zh-CN' : 'en-US')}</span>
                  </div>
                </div>
                {task.traceId ? (
                  <Button
                    variant="secondary"
                    onClick={() => onDrillIntoTrace(task.traceId!, `${task.agentId ?? 'Specialist'}: ${task.title}`)}
                    className="h-8 shrink-0 rounded-xl px-3 py-0 text-xs text-accent-fg"
                  >
                    {t('Inspect Agent Trace', '进入 Agent 剖析')}
                    <ArrowUpRight className="size-3.5" aria-hidden />
                  </Button>
                ) : (
                  <span className="text-[11px] text-fg-subtle">{t('No trace yet', '暂无追踪')}</span>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
