import * as Dialog from '@radix-ui/react-dialog';
import { ListChecks, X } from 'lucide-react';

import { AssistantStepsTimeline } from '@/features/chat/messages/assistant-steps-block';
import type { AssistantWorkLogItem } from '@/features/chat/messages/assistant-turn-view-model';
import { formatStepRoundDuration } from '@/features/chat/time/step-round-duration';
import { useMessageStepLabels } from '@/features/chat/messages/use-message-step-labels';
import type { ChatMessages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import type { StoredLanguage } from '@/lib/storage';

/**
 * Muse Layer-2 inspection dialog for Personal chat replies:
 * keeps the conversation stream clean and human while letting curious users
 * inspect the step-by-step task lineage on demand.
 */
export function AssistantProcessDialog({
  open,
  onOpenChange,
  items,
  durationMs,
  conversationId,
  language,
  chatLabels,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: AssistantWorkLogItem[];
  durationMs?: number;
  conversationId?: string | null;
  language: StoredLanguage;
  chatLabels: ChatMessages;
}) {
  const { toolLabels, stepLabels, clusterLabels, cardLabels } = useMessageStepLabels(chatLabels, open);
  const duration = durationMs != null ? formatStepRoundDuration(durationMs, language) : null;
  const visibleItems = items.filter((item) => item.type !== 'thinking');

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="xopc-dialog-overlay fixed inset-0 z-[80] bg-scrim/60" />
        <Dialog.Content
          className={cn(
            'xopc-dialog-content fixed left-1/2 top-1/2 z-[90] flex h-[min(36rem,calc(100dvh-2rem))]',
            'w-[min(42rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden',
            'rounded-2xl border border-edge bg-surface-overlay shadow-popover outline-none',
          )}
        >
          <header className="flex shrink-0 items-start gap-3 border-b border-edge-subtle px-4 py-4 sm:px-5">
            <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-accent-fg">
              <ListChecks className="size-4" strokeWidth={1.75} aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <Dialog.Title className="text-base font-semibold text-fg">
                {chatLabels.workLogTitle}
              </Dialog.Title>
              <Dialog.Description className="mt-1 text-sm leading-5 text-fg-muted">
                {chatLabels.processDialogHint}
              </Dialog.Description>
              {duration ? (
                <p className="mt-1.5 text-xs font-medium tabular-nums text-fg-subtle">
                  {chatLabels.processWorkedFor.replace('{{duration}}', duration)}
                </p>
              ) : null}
            </div>
            <Dialog.Close
              aria-label={language === 'zh' ? '关闭' : 'Close'}
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <X className="size-4" aria-hidden />
            </Dialog.Close>
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">
            {open && toolLabels && stepLabels && clusterLabels && cardLabels ? (
              <AssistantStepsTimeline
                blocks={visibleItems}
                toolLabels={toolLabels}
                stepLabels={{ ...stepLabels, runningActions: clusterLabels.ing }}
                cardLabels={cardLabels}
                conversationId={conversationId}
                runActive={false}
                showThinking={false}
              />
            ) : null}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
