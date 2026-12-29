import { motion } from 'motion/react';
import { useState, type ReactNode } from 'react';

import { cn } from '@/lib/cn';
import {
  resolveScaledDuration,
  resolveScaledSpring,
  UI_SPRING,
  useAnimationSpeed,
} from '@/lib/motion';

export interface ChatHeightMotionProps {
  /** Whether the collapsible content slot is expanded. */
  open: boolean;
  /** Keep DOM mounted when collapsed (sets aria-hidden & inert instead of unmounting). */
  keepMounted?: boolean;
  className?: string;
  children: ReactNode;
  'data-open'?: boolean;
}

/**
 * Single-owner continuous layout-height transition for Chat disclosures
 * (thinking steps, tool logs, turn outcome summaries).
 *
 * Sets `data-local-height-motion="true"` while running so enclosing rows know
 * this child owns its frame-by-frame height delta. Switches to `overflow: visible`
 * once open & settled so focus rings and popovers inside never clip.
 */
export function ChatHeightMotion({
  open,
  keepMounted = true,
  className,
  children,
  'data-open': dataOpen,
}: ChatHeightMotionProps) {
  const [animating, setAnimating] = useState(false);
  const [settledOpen, setSettledOpen] = useState(open);
  const speed = useAnimationSpeed();

  if (!keepMounted && !open) return null;

  const isTransitioning = animating || settledOpen !== open;

  return (
    <motion.div
      initial={false}
      animate={open ? { height: 'auto', opacity: 1 } : { height: 0, opacity: 0 }}
      transition={{
        height: resolveScaledSpring(UI_SPRING, speed),
        opacity: { duration: resolveScaledDuration(0.16, speed), ease: 'easeOut' },
      }}
      onAnimationStart={() => setAnimating(true)}
      onAnimationComplete={() => {
        setAnimating(false);
        setSettledOpen(open);
      }}
      data-chat-height-motion=""
      data-local-height-motion={isTransitioning ? 'true' : undefined}
      data-open={dataOpen ?? open}
      aria-hidden={!open || undefined}
      inert={!open || undefined}
      style={{
        overflow: open && !isTransitioning ? 'visible' : 'hidden',
        visibility: !open && !isTransitioning ? 'hidden' : 'visible',
      }}
      className={cn('min-w-0', className)}
    >
      {children}
    </motion.div>
  );
}
