import type { BrowserTakeoverView } from '@xopcai/gateway-contract';
import {
  CheckCircle2,
  Clock,
  CreditCard,
  Globe,
  KeyRound,
  Loader2,
  ShieldCheck,
} from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';

import { openBrowserActivity, type BrowserPreviewStatus } from '../managed-browser-control';
import { openBrowserTakeover } from './browser-interaction-api';
import { useBrowserInteractionStore } from './browser-interaction-store';

function TakeoverIcon({ kind }: { kind: BrowserTakeoverView['kind'] }) {
  switch (kind) {
    case 'payment':
      return <CreditCard className="size-3.5" aria-hidden />;
    case 'captcha':
      return <ShieldCheck className="size-3.5" aria-hidden />;
    case 'login':
      return <KeyRound className="size-3.5" aria-hidden />;
    default:
      return <Globe className="size-3.5" aria-hidden />;
  }
}

export function BrowserTakeoverCard({
  takeover,
  readonly = false,
  zh,
}: {
  takeover: BrowserTakeoverView;
  readonly?: boolean;
  zh: boolean;
}) {
  const upsertTakeover = useBrowserInteractionStore((state) => state.upsertTakeover);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState('');

  const isPayment = takeover.kind === 'payment';
  const isTerminal = takeover.phase === 'completed' || takeover.phase === 'expired';
  const isActive = takeover.phase === 'controlling';
  const isInProgress = takeover.phase === 'in_progress';

  const actionLabel = isActive
    ? (zh ? '接管中' : 'In control')
    : isInProgress
      ? (isPayment ? (zh ? '继续支付' : 'Resume payment') : (zh ? '继续接管' : 'Resume'))
      : (isPayment ? (zh ? '去支付' : 'Pay now') : (zh ? '去接管' : 'Take over'));

  const handleOpen = async () => {
    if (readonly || isTerminal || opening) return;
    setOpening(true);
    setError('');
    try {
      const res = await openBrowserTakeover(takeover.assistanceId, {
        conversationId: takeover.conversationId,
        autoAcquireControl: true,
      });
      upsertTakeover(res.takeover);
      const preview: BrowserPreviewStatus = {
        available: true,
        mode: takeover.driver === 'extension' ? 'extension' : 'managed',
        status: 'needs_user',
        driver: takeover.driver,
        browserSessionId: takeover.browserSessionId,
        assistanceId: takeover.assistanceId,
        url: takeover.url,
      };
      openBrowserActivity(takeover.conversationId, preview, true);
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : (zh ? '无法打开浏览器接管，请稍后重试。' : 'Could not open browser takeover. Please try again.'),
      );
    } finally {
      setOpening(false);
    }
  };

  return (
    <div className="max-w-full sm:w-fit sm:min-w-[18rem] sm:max-w-[30rem]">
      <div
        data-browser-takeover-card={takeover.assistanceId}
        data-takeover-phase={takeover.phase}
        className={cn(
          'flex items-center justify-between gap-3 rounded-full border py-1.5 pl-2.5 pr-1.5 transition-colors',
          takeover.phase === 'completed'
            ? 'border-edge-subtle bg-surface-panel/75'
            : takeover.phase === 'expired'
              ? 'border-edge-subtle bg-surface-inset/70 opacity-75'
              : 'border-edge bg-surface-panel',
        )}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              'flex size-7 shrink-0 items-center justify-center rounded-full',
              takeover.phase === 'completed'
                ? 'bg-emerald-500/12 text-success'
                : takeover.phase === 'expired'
                  ? 'bg-surface-inset text-fg-subtle'
                  : isPayment
                    ? 'bg-amber-500/12 text-amber-600 dark:text-amber-400'
                    : 'bg-accent/10 text-accent',
            )}
          >
            {takeover.phase === 'completed'
              ? <CheckCircle2 className="size-3.5" aria-hidden />
              : <TakeoverIcon kind={takeover.kind} />}
          </span>
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
            <span className="truncate text-xs font-medium text-fg">{takeover.title}</span>
            {takeover.amountText ? (
              <span className="shrink-0 text-xs font-semibold tabular-nums text-fg">
                {takeover.amountText}
              </span>
            ) : null}
            {takeover.site ? (
              <span className="truncate text-[11px] text-fg-subtle">{takeover.site}</span>
            ) : null}
          </div>
        </div>

        <div className="shrink-0">
          {takeover.phase === 'completed' ? (
            <span className="inline-flex h-7 items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 text-xs font-medium text-success">
              <CheckCircle2 className="size-3.5" aria-hidden />
              {zh ? '已完成' : 'Done'}
            </span>
          ) : takeover.phase === 'expired' ? (
            <span className="inline-flex h-7 items-center gap-1 rounded-full bg-surface-inset px-2.5 text-xs font-medium text-fg-subtle">
              <Clock className="size-3" aria-hidden />
              {zh ? '已失效' : 'Expired'}
            </span>
          ) : (
            <Button
              type="button"
              variant={isActive ? 'secondary' : 'primary'}
              disabled={readonly || opening}
              onClick={() => void handleOpen()}
              className="h-7 gap-1.5 rounded-full px-3 text-xs font-medium"
            >
              {opening ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
              {actionLabel}
            </Button>
          )}
        </div>
      </div>

      {takeover.message && !isTerminal ? (
        <p className="mt-1 pl-3 text-[11px] leading-snug text-fg-muted">{takeover.message}</p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-1 pl-3 text-[11px] text-danger">{error}</p>
      ) : null}
    </div>
  );
}
