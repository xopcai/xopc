import { Brain, CheckCircle2, ThumbsDown, ThumbsUp, XCircle } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { SlidingSegmented } from '@/components/ui/sliding-segmented';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';
import { submitContextFeedback, type ExecutionContextAudit } from './workbench-api';

export function MemoryAuditPanel({ audits }: { audits: ExecutionContextAudit[] }) {
  const zh = useLocaleStore((s) => s.language) === 'zh';
  const t = (en: string, cn: string) => (zh ? cn : en);
  const [filter, setFilter] = useState<'included' | 'excluded' | 'all'>('included');
  const [feedbackState, setFeedbackState] = useState<Record<string, 'helpful' | 'irrelevant' | 'saving'>>({});

  if (audits.length === 0) {
    return (
      <div className="rounded-2xl bg-surface-panel p-8 text-center text-sm text-fg-subtle shadow-surface">
        <Brain className="mx-auto mb-2.5 size-6 opacity-60" aria-hidden />
        {t(
          'No memory/rule execution-context audit records were linked to this run timeframe.',
          '该次运行时间窗口内没有关联的记忆/规则召回审计记录。',
        )}
      </div>
    );
  }

  const handleFeedback = async (turnId: string, rating: 'helpful' | 'irrelevant') => {
    setFeedbackState((prev) => ({ ...prev, [turnId]: 'saving' }));
    try {
      await submitContextFeedback({ turnId, rating });
      setFeedbackState((prev) => ({ ...prev, [turnId]: rating }));
    } catch {
      setFeedbackState((prev) => {
        const next = { ...prev };
        delete next[turnId];
        return next;
      });
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SlidingSegmented<'included' | 'excluded' | 'all'>
          aria-label={t('Memory audit filter', '记忆归因筛选')}
          value={filter}
          onChange={setFilter}
          options={[
            { value: 'included', label: t('Included', '已注入模型') },
            { value: 'excluded', label: t('Filtered Out', '候选落选') },
            { value: 'all', label: t('All', '全部候选') },
          ]}
        />
      </div>

      {audits.map((audit) => {
        const includedCount = audit.items.filter((i) => i.included).length;
        const excludedCount = audit.items.length - includedCount;
        const visible = audit.items.filter((item) => {
          if (filter === 'included') return item.included;
          if (filter === 'excluded') return !item.included;
          return true;
        });
        const fb = feedbackState[audit.turnId];

        return (
          <section key={audit.runId} className="space-y-3 rounded-2xl bg-surface-panel p-4 shadow-surface">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-edge-subtle pb-3">
              <div className="space-y-0.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-fg">
                  <span>{t('Context Recall Audit', '上下文召回审计')}</span>
                  <span className="font-mono text-[11px] font-normal text-fg-subtle">{audit.turnId}</span>
                </div>
                <div className="flex flex-wrap gap-3 font-mono text-[11px] text-fg-muted">
                  <span>{t('Included', '入选')} {includedCount}</span>
                  <span>{t('Excluded', '落选')} {excludedCount}</span>
                  <span>{audit.metrics.renderedChars ?? 0} / {audit.budget.maxChars} chars</span>
                  {audit.metrics.recallSearchedSessions > 0 && (
                    <span>{t('Searched', '检索会话')} {audit.metrics.recallSearchedSessions}</span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-1.5 text-xs">
                <span className="text-fg-subtle">{t('Quality:', '评价：')}</span>
                <Button
                  variant="ghost"
                  disabled={fb === 'saving'}
                  onClick={() => void handleFeedback(audit.turnId, 'helpful')}
                  className={cn(
                    'h-7 rounded-lg px-2.5 py-0 text-xs',
                    fb === 'helpful' && 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-400',
                  )}
                >
                  <ThumbsUp className="size-3" aria-hidden />
                  {t('Helpful', '有用')}
                </Button>
                <Button
                  variant="ghost"
                  disabled={fb === 'saving'}
                  onClick={() => void handleFeedback(audit.turnId, 'irrelevant')}
                  className={cn(
                    'h-7 rounded-lg px-2.5 py-0 text-xs',
                    fb === 'irrelevant' && 'bg-rose-500/12 text-rose-600 dark:text-rose-400',
                  )}
                >
                  <ThumbsDown className="size-3" aria-hidden />
                  {t('Irrelevant', '无关')}
                </Button>
              </div>
            </div>

            <div className="space-y-1.5">
              {visible.length === 0 && (
                <p className="py-4 text-center text-xs text-fg-subtle">
                  {t('No items match this filter.', '当前筛选下无条目。')}
                </p>
              )}
              {visible.map((item, idx) => (
                <div
                  key={`${item.objectType}-${item.objectId}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface-grouped px-3 py-2 text-xs"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2">
                    {item.included ? (
                      <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" aria-hidden />
                    ) : (
                      <XCircle className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
                    )}
                    <span className="shrink-0 rounded-md bg-surface-panel px-1.5 py-0.5 font-mono text-[10px] uppercase text-fg-muted">
                      {item.objectType}
                    </span>
                    <span className="min-w-0 truncate font-mono text-fg">{item.objectId}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {item.score !== undefined && (
                      <span className="rounded-md bg-accent-soft px-1.5 py-0.5 font-mono text-[10px] font-medium text-accent-fg">
                        {item.score.toFixed(2)}
                      </span>
                    )}
                    {item.reasons.map((reason) => (
                      <span key={reason} className="rounded-md bg-surface-panel px-1.5 py-0.5 font-mono text-[10px] text-fg-muted">
                        {reason}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}
