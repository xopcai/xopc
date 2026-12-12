import { Check, RotateCcw, Sparkles } from 'lucide-react';
import { useState } from 'react';

import { revertMemoryRevision, type MemoryReceipt } from './memory-api';

export function extractMemoryReceiptsFromBlocks(
  blocks: Array<{ type: string; name?: string; details?: unknown; result?: unknown }> | undefined,
): MemoryReceipt[] {
  if (!blocks?.length) return [];
  const receipts: MemoryReceipt[] = [];
  for (const block of blocks) {
    if (block.type !== 'tool_use') continue;
    const normalized = (block.name ?? '').trim().toLowerCase().replace(/-/g, '_');
    if (normalized !== 'memory_write') continue;
    let receipt: MemoryReceipt | undefined;
    if (block.details && typeof block.details === 'object') {
      const details = block.details as { memoryReceipt?: MemoryReceipt; receipt?: MemoryReceipt };
      receipt = details.memoryReceipt ?? details.receipt;
    }
    if (!receipt && typeof block.result === 'string' && block.result.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(block.result) as MemoryReceipt;
        if (parsed && typeof parsed.docId === 'string' && typeof parsed.summary === 'string') {
          receipt = parsed;
        }
      } catch {
        // Ignore unparseable result
      }
    }
    if (receipt && ['saved', 'updated', 'removed'].includes(receipt.status)) {
      receipts.push(receipt);
    }
  }
  return receipts;
}

export function MemoryReceiptPills({
  receipts,
  zh,
}: {
  receipts: MemoryReceipt[];
  zh: boolean;
}) {
  const [revertedIds, setRevertedIds] = useState<Set<string>>(new Set());
  const [revertingId, setRevertingId] = useState<string | null>(null);
  const [revertError, setRevertError] = useState<string | null>(null);

  if (receipts.length === 0) return null;

  const handleRevert = async (revisionId: string) => {
    if (revertingId) return;
    setRevertingId(revisionId);
    setRevertError(null);
    try {
      const res = await revertMemoryRevision(revisionId);
      if (res.reverted) {
        setRevertedIds((prev) => new Set(prev).add(revisionId));
      } else {
        setRevertError(zh ? '无法撤销该条记忆变更' : 'Unable to revert this memory change');
      }
    } catch (err) {
      setRevertError(err instanceof Error ? err.message : (zh ? '撤销失败' : 'Revert failed'));
    } finally {
      setRevertingId(null);
    }
  };

  return (
    <div className="mb-2 flex flex-col gap-1.5" data-testid="memory-receipt-pills">
      {revertError ? (
        <p className="text-xs text-danger" role="alert">{revertError}</p>
      ) : null}
      {receipts.map((receipt, idx) => {
        const revId = receipt.revisionId;
        const isReverted = Boolean(revId && revertedIds.has(revId));
        const actionLabel = isReverted
          ? (zh ? '已撤销' : 'Reverted')
          : receipt.status === 'saved'
            ? (zh ? '已记住' : 'Remembered')
            : receipt.status === 'removed'
              ? (zh ? '已遗忘' : 'Forgotten')
              : (zh ? '已更新记忆' : 'Updated memory');
        return (
          <div
            key={revId ?? `${receipt.docId}-${idx}`}
            className="flex flex-wrap items-center gap-2 rounded-xl border border-edge-subtle bg-surface-panel/90 px-3 py-1.5 text-xs text-fg-muted"
          >
            <Sparkles className="size-3.5 shrink-0 text-accent-fg" strokeWidth={1.75} aria-hidden />
            <span className="font-medium text-fg">{actionLabel}</span>
            <span className="rounded bg-surface-hover px-1.5 py-0.5 text-[11px] text-fg-subtle">
              {receipt.docTitle}
            </span>
            <span className="min-w-0 flex-1 truncate text-fg-muted" title={receipt.newContent ?? receipt.summary}>
              {receipt.newContent ?? receipt.previousContent ?? receipt.summary}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <button
                type="button"
                onClick={() => { window.location.hash = `#/user-model?doc=${encodeURIComponent(receipt.docId)}`; }}
                className="rounded-md px-2 py-0.5 text-[11px] font-medium text-accent-fg transition-colors hover:bg-accent-soft"
              >
                {zh ? '查看' : 'View'}
              </button>
              {revId && !isReverted ? (
                <button
                  type="button"
                  onClick={() => void handleRevert(revId)}
                  disabled={revertingId === revId}
                  className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50"
                >
                  <RotateCcw className="size-3" aria-hidden />
                  <span>{zh ? '撤销' : 'Undo'}</span>
                </button>
              ) : isReverted ? (
                <span className="inline-flex items-center gap-1 px-1.5 text-[11px] text-fg-subtle">
                  <Check className="size-3" aria-hidden />
                </span>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}
