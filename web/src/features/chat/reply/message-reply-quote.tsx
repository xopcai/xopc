import type { MessageReplyTo } from '@xopcai/gateway-contract';
import { CornerUpLeft } from 'lucide-react';

import { interpolate } from '@/features/chat/composer/composer.types';
import type { ChatMessages } from '@/i18n/messages';
import { cn } from '@/lib/cn';

export function MessageReplyQuote({
  replyTo,
  chatLabels,
  onJump,
}: {
  replyTo: MessageReplyTo;
  chatLabels: ChatMessages;
  onJump?: (messageId: string) => void;
}) {
  const authorLabel = replyTo.role === 'user'
    ? chatLabels.replyToYou
    : replyTo.authorName || chatLabels.replyToAssistant;
  const previewText = replyTo.preview || replyTo.mediaSummary || chatLabels.replyToOriginalUnavailable;
  const clickable = Boolean(onJump && !replyTo.unavailable && replyTo.messageId);

  const inner = (
    <>
      <span className="w-[3px] shrink-0 rounded-full bg-accent/70" aria-hidden />
      <span className="min-w-0 flex-1 text-left">
        <span className="flex items-center gap-1 text-[0.7rem] font-semibold leading-tight text-fg-muted">
          <CornerUpLeft className="size-3 shrink-0 opacity-75" strokeWidth={2} aria-hidden />
          <span className="truncate">{authorLabel}</span>
        </span>
        <span className="mt-0.5 block truncate text-xs leading-snug text-fg-subtle">
          {previewText}
        </span>
      </span>
    </>
  );

  if (clickable) {
    return (
      <button
        type="button"
        data-message-reply-quote={replyTo.messageId}
        onClick={() => onJump?.(replyTo.messageId)}
        title={interpolate(chatLabels.replyToJump, { author: authorLabel })}
        className={cn(
          'flex w-full min-w-0 items-stretch gap-2 rounded-xl bg-surface-panel/75 px-2.5 py-2 transition-colors',
          'hover:bg-surface-panel focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
          'dark:bg-surface-base/45 dark:hover:bg-surface-base/70',
        )}
      >
        {inner}
      </button>
    );
  }

  return (
    <div
      data-message-reply-quote={replyTo.messageId}
      className="flex w-full min-w-0 items-stretch gap-2 rounded-xl bg-surface-panel/60 px-2.5 py-2 dark:bg-surface-base/35"
    >
      {inner}
    </div>
  );
}
