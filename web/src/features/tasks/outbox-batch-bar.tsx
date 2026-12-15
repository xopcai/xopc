import type { TaskOutboxItem } from '@xopcai/gateway-contract';
import { Check, ChevronDown, ChevronRight, Loader2, ShieldAlert, Trash2 } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  approveOutboxItem,
  batchDecideOutbox,
  discardOutboxItem,
} from './overnight-api';

export function OutboxBatchBar({
  items,
  language,
  onChanged,
  onOpenTask,
}: {
  items: readonly TaskOutboxItem[];
  language: 'en' | 'zh';
  onChanged: () => void;
  onOpenTask?: (taskId: string) => void;
}) {
  const zh = language === 'zh';
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [busy, setBusy] = useState<'batch_approve' | 'batch_discard' | `approve:${string}` | `discard:${string}` | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (items.length === 0) return null;

  const handleBatch = async (decision: 'approve' | 'discard') => {
    setBusy(decision === 'approve' ? 'batch_approve' : 'batch_discard');
    setError(null);
    try {
      const res = await batchDecideOutbox({
        ids: items.map((item) => item.id),
        decision,
      });
      const failed = res.results.filter((entry) => !entry.ok);
      if (failed.length > 0) {
        setError(failed.map((entry) => entry.error || entry.reason).filter(Boolean).join('; '));
      }
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleSingle = async (id: string, decision: 'approve' | 'discard') => {
    setBusy(`${decision}:${id}`);
    setError(null);
    try {
      const res = decision === 'approve'
        ? await approveOutboxItem(id)
        : await discardOutboxItem(id);
      if (!res.ok) {
        setError(res.error ?? res.reason ?? (zh ? '执行失败' : 'Failed'));
      }
      onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="rounded-xl border border-edge bg-surface-panel p-4 sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <ShieldAlert className="size-4 shrink-0 text-warning" aria-hidden />
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-fg">
              {zh
                ? `待放行外部动作（${items.length} 条草稿已暂存）`
                : `Staged external actions (${items.length} awaiting approval)`}
            </h2>
            <p className="text-xs text-fg-muted">
              {zh
                ? '过夜期间未执行任何不可逆外发；核对草稿后可单条或一键批量放行。'
                : 'No irreversible actions ran overnight; review drafts and approve or discard.'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="primary"
            className="h-8 gap-1.5 px-3 text-xs"
            disabled={busy !== null}
            onClick={() => void handleBatch('approve')}
          >
            {busy === 'batch_approve' ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Check className="size-3.5" aria-hidden />}
            {zh ? `全部放行 (${items.length})` : `Approve all (${items.length})`}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="h-8 gap-1 px-2.5 text-xs"
            disabled={busy !== null}
            onClick={() => void handleBatch('discard')}
          >
            {busy === 'batch_discard' ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Trash2 className="size-3.5" aria-hidden />}
            {zh ? '全部丢弃' : 'Discard all'}
          </Button>
        </div>
      </div>

      {error ? (
        <div role="alert" className="mt-3 rounded-lg border border-danger/30 bg-danger-soft px-3 py-2 text-xs text-danger">
          {error}
        </div>
      ) : null}

      <div className="mt-3 divide-y divide-edge rounded-lg border border-edge bg-surface">
        {items.map((item) => {
          const expanded = expandedId === item.id;
          return (
            <div key={item.id} className="px-3 py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setExpandedId(expanded ? null : item.id)}
                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-xs font-medium text-fg hover:underline"
                >
                  {expanded ? <ChevronDown className="size-3.5 shrink-0 text-fg-muted" aria-hidden /> : <ChevronRight className="size-3.5 shrink-0 text-fg-muted" aria-hidden />}
                  <span className="rounded bg-surface-subtle px-1.5 py-0.5 text-[11px] text-fg-muted">{item.category}</span>
                  <span className="truncate">{item.targetSummary}</span>
                </button>
                <div className="flex shrink-0 items-center gap-1.5">
                  {onOpenTask ? (
                    <Button
                      type="button"
                      variant="ghost"
                      className="h-7 px-2 text-xs text-fg-muted"
                      onClick={() => onOpenTask(item.taskId)}
                    >
                      {zh ? '交付包' : 'Pack'}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="secondary"
                    className="h-7 px-2.5 text-xs"
                    disabled={busy !== null}
                    onClick={() => void handleSingle(item.id, 'approve')}
                  >
                    {busy === `approve:${item.id}` ? <Loader2 className="size-3 animate-spin" aria-hidden /> : (zh ? '放行' : 'Approve')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    className="h-7 px-2 text-xs"
                    disabled={busy !== null}
                    onClick={() => void handleSingle(item.id, 'discard')}
                  >
                    {busy === `discard:${item.id}` ? <Loader2 className="size-3 animate-spin" aria-hidden /> : (zh ? '丢弃' : 'Discard')}
                  </Button>
                </div>
              </div>
              {expanded ? (
                <div className="mt-2 space-y-1.5 pl-5">
                  <p className="text-[11px] text-fg-muted">{item.rationale}</p>
                  <pre className="max-h-36 overflow-y-auto whitespace-pre-wrap rounded-md border border-edge bg-surface-panel p-2.5 text-xs text-fg">
                    {item.draftPreview}
                  </pre>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </section>
  );
}
