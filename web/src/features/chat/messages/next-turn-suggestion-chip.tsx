import { ArrowUpRight } from 'lucide-react';

import { messages } from '@/i18n/messages';
import { interpolateTemplate } from '@/lib/format-template';

export function NextTurnSuggestionChip({
  prompt,
  disabled = false,
  language,
  onAccept,
}: {
  prompt: string;
  disabled?: boolean;
  language: 'zh' | 'en';
  onAccept: () => void;
}) {
  const m = messages(language);
  const ariaLabel = interpolateTemplate(m.chat.welcomeSpotlight.acceptSuggestionAria, { prompt });
  return (
    <div className="flex justify-start" data-next-turn-suggestion>
      <button
        type="button"
        disabled={disabled}
        onClick={onAccept}
        aria-label={ariaLabel}
        className="inline-flex min-h-11 max-w-[min(100%,32rem)] items-center gap-2 rounded-2xl border border-edge-subtle bg-surface-panel px-3.5 py-2.5 text-left text-sm leading-snug text-fg transition-colors hover:bg-surface-hover active:bg-surface-active disabled:pointer-events-none disabled:opacity-50"
      >
        <span className="line-clamp-2">{prompt}</span>
        <ArrowUpRight className="size-4 shrink-0 text-accent" aria-hidden />
      </button>
    </div>
  );
}
