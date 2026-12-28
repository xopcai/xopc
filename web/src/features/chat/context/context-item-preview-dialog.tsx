import * as Dialog from '@radix-ui/react-dialog';
import type { SessionContextItem } from '@xopcai/gateway-contract';
import { Check, Copy, Pin, Trash2, X } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { copyTextToClipboard } from '@/lib/copy-to-clipboard';

import {
  contextItemIconBadgeClassName,
  copyValueForContextItem,
  originBadgeLabel,
  pinContextItemToProject,
  removeContextItem,
  resolveContextItemVisual,
} from './context-item-actions';
import { sessionContextCopy } from './session-context-copy';

export interface ContextItemPreviewDialogProps {
  item: SessionContextItem | null;
  language: string;
  projectId?: string;
  conversationId?: string | null;
  onClose: () => void;
  onMutate?: () => void | Promise<unknown>;
}

export function ContextItemPreviewDialog({
  item,
  language,
  projectId,
  conversationId,
  onClose,
  onMutate,
}: ContextItemPreviewDialogProps) {
  const copy = sessionContextCopy(language);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  if (!item) return null;

  const visual = resolveContextItemVisual(item);
  const Icon = visual.icon;
  const typeLabel = copy[visual.badgeKey];
  const originLabel = originBadgeLabel(item, copy);
  const canPin = Boolean(projectId && (item.scope !== 'project' || !item.pinned));
  const canRemove = Boolean(
    (item.scope === 'project' && projectId) || (item.scope === 'session' && conversationId),
  );
  const showTargetMeta = Boolean(
    item.subtitle || (item.target && item.target !== item.title && item.kind !== 'fact'),
  );

  const handleCopy = () => {
    void copyTextToClipboard(copyValueForContextItem(item)).then((ok) => {
      if (!ok) return;
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    });
  };

  const handlePin = async () => {
    if (!projectId || busy) return;
    setBusy(true);
    try {
      await pinContextItemToProject(item, projectId, conversationId);
      await onMutate?.();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await removeContextItem(item, { projectId, conversationId });
      await onMutate?.();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[95] bg-black/45" />
        <Dialog.Content className="xopc-dialog-content fixed left-1/2 top-1/2 z-[100] flex h-[min(24rem,calc(100dvh-2rem))] w-[min(34rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-edge bg-surface-overlay focus:outline-none">
          <header className="flex shrink-0 items-center gap-2.5 border-b border-edge bg-surface-panel px-5 py-3.5">
            <span className={contextItemIconBadgeClassName(visual.tone)} aria-hidden>
              <Icon className="size-3.5" strokeWidth={1.75} aria-hidden />
            </span>
            <Dialog.Title className="min-w-0 flex-1 truncate text-sm font-semibold text-fg">
              {item.title}
            </Dialog.Title>
            <Dialog.Description className="sr-only">{copy.contextItemPreviewDescription}</Dialog.Description>
            <span className="shrink-0 rounded bg-surface-inset px-1.5 py-0.5 text-[10px] font-medium text-fg-muted">
              {typeLabel}
            </span>
            <span className="shrink-0 rounded bg-surface-inset px-1.5 py-0.5 text-[10px] font-medium text-fg-subtle">
              {originLabel}
            </span>
            <Dialog.Close
              aria-label={copy.close}
              title={copy.close}
              className="flex size-8 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <X className="size-4" aria-hidden />
            </Dialog.Close>
          </header>

          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-5 py-4">
            {item.summary ? (
              <p className="whitespace-pre-wrap break-words text-sm leading-6 text-fg">
                {item.summary}
              </p>
            ) : (
              <p className="text-sm leading-6 text-fg-muted">{copy.noItemDetails}</p>
            )}
            {showTargetMeta ? (
              <p className="break-all rounded-lg bg-surface-inset px-3 py-2 font-mono text-xs text-fg-subtle">
                {item.subtitle || item.target}
              </p>
            ) : null}
          </div>

          <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-edge bg-surface-panel px-5 py-3">
            <div className="flex items-center gap-1.5">
              <Button type="button" variant="secondary" className="gap-1.5 px-2.5 py-1.5 text-xs" onClick={handleCopy}>
                {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
                {copied ? copy.copied : copy.copyTarget}
              </Button>
              {canPin ? (
                <Button type="button" variant="secondary" className="gap-1.5 px-2.5 py-1.5 text-xs" disabled={busy} onClick={() => void handlePin()}>
                  <Pin className="size-3.5" aria-hidden />
                  {copy.pinToProject}
                </Button>
              ) : null}
              {canRemove ? (
                <Button type="button" variant="ghost" disabled={busy} onClick={() => void handleRemove()} className="gap-1.5 px-2.5 py-1.5 text-xs text-danger hover:text-danger">
                  <Trash2 className="size-3.5" aria-hidden />
                  {copy.removeItem}
                </Button>
              ) : null}
            </div>
            <Button type="button" variant="ghost" className="px-2.5 py-1.5 text-xs" onClick={onClose}>
              {copy.close}
            </Button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
