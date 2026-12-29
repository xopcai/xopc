import { AlertCircle, AlertTriangle, ArrowUpRight, CheckCircle2, Info, X } from 'lucide-react';
import { motion, type PanInfo } from 'motion/react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { cn } from '@/lib/cn';
import {
  INSTANT_TRANSITION,
  resolveScaledDuration,
  resolveScaledSpring,
  UI_SPRING,
  useAnimationSpeed,
  usePrefersReducedMotion,
} from '@/lib/motion';
import {
  type ActionFeedbackItem,
  useActionFeedbackStore,
} from '@/stores/action-feedback-store';
import { useLocaleStore } from '@/stores/locale-store';

const SWIPE_DISMISS_OFFSET_PX = -28;
const SWIPE_DISMISS_VELOCITY_PX_S = -240;

function toneAppearance(tone: ActionFeedbackItem['tone']) {
  switch (tone) {
    case 'success':
      return {
        Icon: CheckCircle2,
        chipClass: 'bg-success-soft text-success',
        role: 'status' as const,
      };
    case 'warning':
      return {
        Icon: AlertTriangle,
        chipClass: 'bg-warning-soft text-warning',
        role: 'status' as const,
      };
    case 'error':
      return {
        Icon: AlertCircle,
        chipClass: 'bg-danger-soft text-danger',
        role: 'alert' as const,
      };
    default:
      return {
        Icon: Info,
        chipClass: 'bg-accent-soft text-accent-fg',
        role: 'status' as const,
      };
  }
}

function ActionFeedbackToastCard({
  item,
  zh,
  onDismiss,
}: {
  item: ActionFeedbackItem;
  zh: boolean;
  onDismiss: (id: string) => void;
}) {
  const [paused, setPaused] = useState(false);
  const [dragging, setDragging] = useState(false);
  const speed = useAnimationSpeed();
  const reducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    if (paused || dragging || item.duration <= 0) return undefined;
    const timer = window.setTimeout(() => onDismiss(item.id), item.duration);
    return () => window.clearTimeout(timer);
  }, [dragging, item.duration, item.id, onDismiss, paused]);

  const { Icon, chipClass, role } = toneAppearance(item.tone);
  const actionLabel = item.actionLabel ?? (zh ? '去查看' : 'View');

  const handleDragEnd = (_event: MouseEvent | TouchEvent | PointerEvent, info: PanInfo) => {
    setDragging(false);
    if (info.offset.y <= SWIPE_DISMISS_OFFSET_PX || info.velocity.y <= SWIPE_DISMISS_VELOCITY_PX_S) {
      onDismiss(item.id);
    }
  };

  return (
    <motion.div
      role={role}
      aria-live={item.tone === 'error' ? 'assertive' : 'polite'}
      data-action-feedback-toast
      data-swipe-dismissible="up"
      initial={reducedMotion ? false : { opacity: 0, y: -14, scale: 0.96 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={
        reducedMotion
          ? INSTANT_TRANSITION
          : {
              ...resolveScaledSpring(UI_SPRING, speed),
              opacity: { duration: resolveScaledDuration(0.16, speed), ease: 'easeOut' },
            }
      }
      drag="y"
      dragDirectionLock
      dragConstraints={{ top: -72, bottom: 0 }}
      dragElastic={{ top: 0.18, bottom: 0.06 }}
      dragSnapToOrigin
      onDragStart={() => setDragging(true)}
      onDragEnd={handleDragEnd}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
      className={cn(
        'pointer-events-auto flex w-fit max-w-sm touch-pan-x select-none items-center gap-2.5 rounded-2xl border border-edge/85 bg-surface-overlay/88 px-3.5 py-2 text-fg shadow-elevated backdrop-blur-xl',
        dragging && 'cursor-grabbing',
        item.tone === 'error' && 'border-danger/35',
      )}
    >
      <span
        className={cn('flex size-6.5 shrink-0 items-center justify-center rounded-lg', chipClass)}
        aria-hidden
      >
        <Icon className="size-3.5" strokeWidth={2} />
      </span>
      <p className="min-w-0 flex-1 select-text text-xs font-medium leading-5 text-fg">{item.message}</p>
      {item.href ? (
        <Link
          to={item.href}
          onClick={() => onDismiss(item.id)}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-accent-soft px-2.5 text-xs font-medium text-accent-fg transition-[background-color,transform] duration-150 hover:bg-accent-soft/80 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <span>{actionLabel}</span>
          <ArrowUpRight className="size-3.5" strokeWidth={1.9} aria-hidden />
        </Link>
      ) : null}
      <button
        type="button"
        aria-label={zh ? '关闭提示' : 'Dismiss'}
        onClick={() => onDismiss(item.id)}
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-[background-color,color,transform] duration-150 hover:bg-surface-hover hover:text-fg active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <X className="size-3.5" aria-hidden />
      </button>
    </motion.div>
  );
}

/**
 * Top-center glassmorphic action feedback toast stack with swipe-up dismissal
 * for user-triggered mutations (e.g. Save to Space, Save as Note).
 */
export function ActionFeedbackToast() {
  const items = useActionFeedbackStore((state) => state.items);
  const dismiss = useActionFeedbackStore((state) => state.dismiss);
  const zh = useLocaleStore((state) => state.language) === 'zh';

  if (items.length === 0) return null;

  return (
    <div
      data-action-feedback-stack
      className="pointer-events-none fixed left-1/2 top-4 z-[75] flex max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-col items-center gap-2"
    >
      {items.map((item) => (
        <ActionFeedbackToastCard key={item.id} item={item} zh={zh} onDismiss={dismiss} />
      ))}
    </div>
  );
}
