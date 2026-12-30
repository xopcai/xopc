import { TaskResultStatus } from '@/features/tasks/task-result-status';
import { currentTaskReceipt, detailStatusKey, detailStatusTone } from '@/features/tasks/task-detail-summary';
import { ExternalLink, Target } from 'lucide-react';
import { memo } from 'react';
import { Link, useLocation } from 'react-router-dom';

import { taskCopy } from '@/features/tasks/task-copy';
import { taskDetailModalHref } from '@/features/tasks/task-detail-route';
import { useTaskDetail } from '@/features/tasks/use-task-detail';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';

/** Durable task state shown inside the conversation that is executing it. */
export const TaskSessionBanner = memo(function TaskSessionBanner({
  taskId,
}: {
  taskId: string;
}) {
  const location = useLocation();
  const language = useLocaleStore((state) => state.language);
  const copy = taskCopy(language);
  const { data } = useTaskDetail(taskId);

  if (!data) return null;

  const { task, status } = data;
  const latestReceipt = currentTaskReceipt(data);
  const needsUser = data.attention.length > 0 || status === 'waiting_user';
  const isActive = status === 'queued' || status === 'running';
  const isTerminal = status === 'completed' || status === 'cancelled';
  const detail = needsUser
    ? data.attention[0]?.summary ?? latestReceipt?.nextAction ?? latestReceipt?.summary
    : isTerminal
      ? latestReceipt?.summary
      : latestReceipt?.nextAction ?? latestReceipt?.summary ?? copy.noDecisionNeeded;
  const verifiedEvidenceCount = latestReceipt?.evidence
    .filter((item) => item.strength === 'verified').length ?? 0;

  return (
    <section
      className="mb-6 rounded-xl border border-edge bg-surface-panel px-3 py-3 sm:px-4"
      aria-label={copy.taskProgress.title}
      aria-live="polite"
    >
      <div className="flex items-start gap-3">
        <span className="relative mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent-fg">
          <Target className="size-4" aria-hidden />
          {isActive ? (
            <span className="absolute -right-0.5 -top-0.5 size-2.5 rounded-full border-2 border-surface-panel bg-accent motion-safe:animate-pulse" />
          ) : null}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-fg-muted">{copy.taskProgress.title}</span>
            <span className={cn('rounded-full border px-1.5 py-0.5 text-[10px] font-medium', detailStatusTone(detailStatusKey(data)))}>
              {copy.detailStatuses[detailStatusKey(data)]}
            </span>
            {verifiedEvidenceCount > 0 ? (
              <span className="text-[11px] text-fg-muted">
                {verifiedEvidenceCount} {copy.taskProgress.evidence}
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-sm font-medium leading-5 text-fg">{task.title}</p>
          {detail ? <p className="mt-1 line-clamp-2 text-xs leading-5 text-fg-muted">{detail}</p> : null}
        </div>
        <Link
          to={taskDetailModalHref(`${location.pathname}${location.search}`, task.id)}
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium text-accent hover:bg-accent-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          {needsUser ? copy.taskProgress.decide : copy.taskProgress.open}
          <ExternalLink className="size-3.5" aria-hidden />
        </Link>
      </div>
      <TaskResultStatus detail={data} language={language} />
    </section>
  );
});
