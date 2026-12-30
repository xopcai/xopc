import { AlertCircle, CheckCircle2, ChevronRight, Circle, Loader2, Square } from 'lucide-react';
import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';

import { useSessionContext } from '@/features/chat/context/use-session-context';
import { cancelTask } from '@/features/tasks/home-api';
import { taskDetailModalHref } from '@/features/tasks/task-detail-route';
import { formatTaskRawStatus, taskStatusBadgeTone } from '@/features/tasks/task-status';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';

function VoiceTaskGlyph({ status }: { status?: string }) {
  switch (status) {
    case 'running':
      return <Loader2 className="size-3.5 shrink-0 animate-spin text-accent-fg motion-reduce:animate-none" aria-hidden />;
    case 'waiting_user':
      return <AlertCircle className="size-3.5 shrink-0 text-warning-fg" aria-hidden />;
    case 'failed':
      return <AlertCircle className="size-3.5 shrink-0 text-danger-fg" aria-hidden />;
    case 'completed':
      return <CheckCircle2 className="size-3.5 shrink-0 text-success-fg" aria-hidden />;
    default:
      return <Circle className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />;
  }
}

export function VoiceDelegatedTasks({ conversationId }: { conversationId: string }) {
  const { data, mutate } = useSessionContext(conversationId, true);
  const language = useLocaleStore((state) => state.language);
  const zh = language === 'zh';
  const { pathname, search } = useLocation();
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const tasks = data?.work.delegatedTasks?.slice(0, 3) ?? [];
  if (!tasks.length) return null;

  async function handleStop(taskId: string) {
    if (stoppingId) return;
    setStoppingId(taskId);
    try {
      await cancelTask(taskId);
      await mutate();
    } catch {
      // Realtime task updates will reconcile state.
    } finally {
      setStoppingId(null);
    }
  }

  return (
    <section
      className="rounded-xl border border-edge bg-surface-panel p-3"
      aria-label={zh ? '后台任务' : 'Background tasks'}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold text-fg-muted">
          {zh ? '后台任务' : 'Background tasks'} · {data?.work.delegatedTaskCount ?? tasks.length}
        </h3>
      </div>
      <div className="space-y-1.5">
        {tasks.map((task) => {
          const effectiveStatus = task.runStatus ?? task.status;
          const active = effectiveStatus === 'running' || effectiveStatus === 'queued';
          return (
            <div
              key={task.id}
              className="flex min-w-0 items-center gap-2 rounded-lg border border-edge-subtle bg-surface-base px-2.5 py-2 transition-colors hover:border-edge"
            >
              <Link
                to={taskDetailModalHref(`${pathname}${search}`, task.id)}
                state={{ taskPreview: { id: task.id, title: task.title } }}
                className="group flex min-w-0 flex-1 items-center gap-2 text-xs text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                <VoiceTaskGlyph status={effectiveStatus} />
                <span className="min-w-0 flex-1 truncate" title={task.latestUpdate?.body ?? task.title}>
                  <span className="block truncate font-medium text-fg">{task.title}</span>
                  {task.latestUpdate ? (
                    <span className="block truncate text-[11px] text-fg-subtle">{task.latestUpdate.body}</span>
                  ) : null}
                </span>
                <span className={cn('shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium', taskStatusBadgeTone(task.status))}>
                  {formatTaskRawStatus(effectiveStatus, language)}
                </span>
                <ChevronRight className="size-3.5 shrink-0 text-fg-subtle transition-transform group-hover:translate-x-0.5" aria-hidden />
              </Link>
              {active ? (
                <button
                  type="button"
                  disabled={stoppingId === task.id}
                  onClick={() => void handleStop(task.id)}
                  aria-label={zh ? '停止任务' : 'Stop task'}
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-danger-soft hover:text-danger-fg disabled:opacity-50"
                >
                  <Square className="size-3" aria-hidden />
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
