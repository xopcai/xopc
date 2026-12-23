import { X } from 'lucide-react';

import { interpolate } from '@/features/chat/composer/composer.types';
import type { ChatMessages } from '@/i18n/messages';
import type { ComposerReplyTarget } from '@/features/chat/reply/message-reply-utils';

export function ComposerReplyBar({
  replyTo,
  chatLabels,
  onClear,
}: {
  replyTo: ComposerReplyTarget | null;
  chatLabels: ChatMessages;
  onClear: () => void;
}) {
  const authorLabel = replyTo
    ? replyTo.role === 'user'
      ? chatLabels.replyToYou
      : replyTo.authorName || chatLabels.replyToAssistant
    : '';

  return (
    <div
      data-composer-reply-bar={replyTo ? 'open' : 'closed'}
      data-open={replyTo ? 'true' : 'false'}
      className="xopc-composer-reply-reveal"
      aria-hidden={!replyTo || undefined}
    >
      <div className="min-h-0 overflow-hidden">
        {replyTo ? (
          <div className="flex items-center justify-between gap-3 border-b border-edge-subtle bg-surface-hover/45 px-4 py-2.5 dark:bg-surface-hover/30">
            <div className="flex min-w-0 flex-1 items-stretch gap-2.5">
              <span className="w-[3px] shrink-0 rounded-full bg-accent/80" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="truncate text-xs font-semibold leading-tight text-fg">
                  {interpolate(chatLabels.replyToAuthor, { author: authorLabel })}
                </p>
                <p className="mt-0.5 truncate text-xs leading-snug text-fg-muted">
                  {replyTo.preview || replyTo.mediaSummary}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onClear}
              aria-label={chatLabels.replyToDismiss}
              title={chatLabels.replyToDismiss}
              className="grid size-7 shrink-0 place-items-center rounded-full bg-surface-panel/80 text-fg-muted transition-colors hover:bg-surface-active hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <X className="size-3.5" strokeWidth={2} aria-hidden />
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}
