import { AlertCircle, AlertTriangle, ArrowUpRight, CheckCircle2, Info, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

import { cn } from '@/lib/cn';
import {
  type ActionFeedbackItem,
  useActionFeedbackStore,
} from '@/stores/action-feedback-store';
import { useLocaleStore } from '@/stores/locale-store';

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

  useEffect(() => {
    if (paused || item.duration <= 0) return undefined;
    const timer = window.setTimeout(() => onDismiss(item.id), item.duration);
    return () => window.clearTimeout(timer);
  }, [item.duration, item.id, onDismiss, paused]);

  const { Icon, chipClass, role } = toneAppearance(item.tone);
  const actionLabel = item.actionLabel ?? (zh ? '去查看' : 'View');

  return (
    <div
      role={role}
      aria-live={item.tone === 'error' ? 'assertive' : 'polite'}
      data-action-feedback-toast
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocusCapture={() => setPaused(true)}
      onBlurCapture={() => setPaused(false)}
      className={cn(
        'pointer-events-auto flex w-fit max-w-sm items-center gap-2.5 rounded-2xl border border-edge bg-surface-overlay/95 px-3.5 py-2.5 text-fg shadow-elevated backdrop-blur-md',
        item.tone === 'error' && 'border-danger/30',
      )}
    >
      <span
        className={cn('flex size-7 shrink-0 items-center justify-center rounded-lg', chipClass)}
        aria-hidden
      >
        <Icon className="size-4" strokeWidth={1.9} />
      </span>
      <p className="min-w-0 flex-1 text-xs font-medium leading-5 text-fg">{item.message}</p>
      {item.href ? (
        <Link
          to={item.href}
          onClick={() => onDismiss(item.id)}
          className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg bg-accent-soft px-2.5 text-xs font-medium text-accent-fg transition-colors hover:bg-accent-soft/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
        >
          <span>{actionLabel}</span>
          <ArrowUpRight className="size-3.5" strokeWidth={1.9} aria-hidden />
        </Link>
      ) : null}
      <button
        type="button"
        aria-label={zh ? '关闭提示' : 'Dismiss'}
        onClick={() => onDismiss(item.id)}
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <X className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}

/**
 * Lightweight floating action feedback stack for user-triggered mutations
 * (e.g. Save to Space, Save as Note) with optional one-click navigation links.
 */
export function ActionFeedbackToast() {
  const items = useActionFeedbackStore((state) => state.items);
  const dismiss = useActionFeedbackStore((state) => state.dismiss);
  const zh = useLocaleStore((state) => state.language) === 'zh';

  if (items.length === 0) return null;

  return (
    <div
      data-action-feedback-stack
      className="pointer-events-none fixed bottom-5 right-5 z-[75] flex max-w-[calc(100vw-2.5rem)] flex-col items-end gap-2"
    >
      {items.map((item) => (
        <ActionFeedbackToastCard key={item.id} item={item} zh={zh} onDismiss={dismiss} />
      ))}
    </div>
  );
}
