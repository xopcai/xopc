import { ArrowDown } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { memo } from 'react';

import { AnimatedLoopLogo } from '@/components/brand/animated-loop-logo';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { interaction } from '@/lib/interaction';
import { UI_SPRING } from '@/lib/motion';
import { useLocaleStore } from '@/stores/locale-store';

export const ScrollToBottomDock = memo(function ScrollToBottomDock({
  visible,
  onClick,
  edge = 'top',
  running = false,
  hasNewMessages = false,
  newMessagesLabel,
}: {
  visible: boolean;
  onClick: () => void;
  edge?: 'top' | 'bottom';
  running?: boolean;
  hasNewMessages?: boolean;
  newMessagesLabel?: string;
}) {
  const language = useLocaleStore((s) => s.language);
  const m = messages(language);
  const expanded = visible && hasNewMessages;
  const pillLabel = newMessagesLabel ?? (language === 'zh' ? (running ? '正在回复' : '新消息') : (running ? 'Replying' : 'New messages'));

  return (
    <div
      data-scroll-to-bottom-dock
      data-expanded={expanded ? 'true' : undefined}
      aria-hidden={!visible}
      className={cn(
        'pointer-events-none absolute inset-x-0 z-20 flex items-center justify-center transition-opacity duration-150 ease-out motion-reduce:transition-none',
        edge === 'top' ? '-top-2 -translate-y-full' : 'bottom-2',
        visible ? 'opacity-100' : 'opacity-0',
      )}
    >
      <motion.button
        type="button"
        layout="position"
        whileTap={visible ? { scale: 0.95 } : undefined}
        transition={UI_SPRING}
        className={cn(
          'group relative pointer-events-auto flex shrink-0 items-center justify-center rounded-full',
          'border border-edge-subtle bg-surface-overlay/85 text-fg-muted shadow-elevated backdrop-blur-xl',
          'hover:border-edge-strong hover:bg-surface-overlay hover:text-fg',
          expanded ? 'h-11 gap-1.5 px-3.5 sm:h-8 sm:px-3' : 'size-11 sm:size-8',
          'transition-[color,background-color,border-color,opacity] duration-150 ease-out motion-reduce:transition-none',
          interaction.focusRingPanel,
          visible
            ? 'opacity-100'
            : 'pointer-events-none translate-y-1.5 scale-95 opacity-0',
          'motion-reduce:translate-y-0 motion-reduce:scale-100',
        )}
        tabIndex={visible ? undefined : -1}
        onClick={onClick}
        title={expanded ? pillLabel : m.chat.scrollToBottom}
        aria-label={expanded ? pillLabel : m.chat.scrollToBottom}
      >
        {running ? (
          <span
            data-scroll-to-bottom-running-logo
            className="flex size-5 items-center justify-center"
            aria-hidden
          >
            <AnimatedLoopLogo className="xopc-loop-logo--stream size-5" />
          </span>
        ) : (
          <ArrowDown
            data-scroll-to-bottom-arrow
            className="size-4 shrink-0 transition-transform duration-150 ease-out group-hover:translate-y-0.5 motion-reduce:transition-none"
            strokeWidth={1.8}
            aria-hidden
          />
        )}
        <AnimatePresence initial={false}>
          {expanded ? (
            <motion.span
              key="new-messages-label"
              data-scroll-to-bottom-label=""
              initial={{ opacity: 0, width: 0 }}
              animate={{ opacity: 1, width: 'auto' }}
              exit={{ opacity: 0, width: 0 }}
              transition={UI_SPRING}
              className="overflow-hidden whitespace-nowrap text-xs font-medium text-fg"
            >
              {pillLabel}
            </motion.span>
          ) : null}
        </AnimatePresence>
      </motion.button>
    </div>
  );
});
