import { ArrowUpRight, CreditCard, Globe, Hand, KeyRound, Lock, ShieldCheck } from 'lucide-react';
import { useEffect, useMemo, useState, type RefObject } from 'react';

import { Button } from '@/components/ui/button';
import { chatScrollTopInset } from '@/features/chat/scroll/chat-scroll-geometry';
import { isSessionSliceLive, useChatSessionStore } from '@/features/chat/session/chat-session-store';
import { cn } from '@/lib/cn';
import { useLocaleStore } from '@/stores/locale-store';

import {
  isActiveBrowserPreview,
  resolveBrowserDriver,
  resolveBrowserOpenAction,
  resolveBrowserSite,
  resolveBrowserSourceLabel,
  resolveLiveBrowserTitle,
} from './browser-activity-presentation';
import { BrowserStopButton } from './browser-stop-button';
import { useLiveBrowserCardRegistry } from './live-browser-card-registry';
import { openBrowserActivity, stopManagedBrowserTask, useBrowserPreviewStatus } from './managed-browser-control';

const OFFSCREEN_EDGE_PX = 8;

export function isLiveBrowserCardOffscreen(viewport: HTMLElement, card: HTMLElement | undefined): boolean {
  if (!card) return true;
  const viewportRect = viewport.getBoundingClientRect();
  const cardRect = card.getBoundingClientRect();
  if (viewportRect.height <= 0 || cardRect.height <= 0) return false;
  const visibleTop = viewportRect.top + chatScrollTopInset(viewport, 0);
  const visibleBottom = viewportRect.bottom;
  return cardRect.bottom <= visibleTop + OFFSCREEN_EDGE_PX || cardRect.top >= visibleBottom - OFFSCREEN_EDGE_PX;
}

export function ChatFloatingBrowserBar({
  conversationId,
  scrollRef,
  enabled = true,
  live,
  usesHeaderOverlay = false,
  containerClassName,
  frameClassName,
}: {
  conversationId?: string | null;
  scrollRef: RefObject<HTMLDivElement | null>;
  enabled?: boolean;
  live?: boolean;
  usesHeaderOverlay?: boolean;
  containerClassName?: string;
  frameClassName?: string;
}) {
  const zh = useLocaleStore((state) => state.language === 'zh');
  const sliceLive = useChatSessionStore((state) => (
    conversationId ? isSessionSliceLive(state.sessions[conversationId]) : false
  ));
  const isLive = live ?? sliceLive;
  const clientId = useMemo(() => crypto.randomUUID(), []);
  const [stopping, setStopping] = useState(false);
  const [actionError, setActionError] = useState('');
  const [offscreen, setOffscreen] = useState(false);

  const { data, mutate } = useBrowserPreviewStatus(
    enabled && conversationId ? conversationId : null,
    isLive ? 1200 : 3500,
  );
  const target = isActiveBrowserPreview(data, isLive) ? data : undefined;
  const registeredCards = useLiveBrowserCardRegistry((state) => (
    conversationId ? state.cards[conversationId] : undefined
  ));

  useEffect(() => {
    setActionError('');
  }, [target?.browserSessionId, target?.assistanceId, target?.status]);

  useEffect(() => {
    if (!enabled || !target || !conversationId) {
      setOffscreen(false);
      return;
    }
    const viewport = scrollRef.current;
    if (!viewport) {
      setOffscreen(false);
      return;
    }

    const resolveCard = () => (
      registeredCards?.find((el) => viewport.contains(el))
      ?? viewport.querySelector<HTMLElement>('[data-browser-activity-live="true"]')
      ?? undefined
    );

    let rafId = 0;
    let scheduled = false;
    const measure = () => {
      scheduled = false;
      rafId = 0;
      setOffscreen(isLiveBrowserCardOffscreen(viewport, resolveCard()));
    };
    const scheduleMeasure = () => {
      if (scheduled) return;
      scheduled = true;
      if (typeof window.requestAnimationFrame === 'function') {
        const id = window.requestAnimationFrame(measure);
        if (scheduled) rafId = id;
      } else {
        measure();
      }
    };

    const initialCard = resolveCard();
    if (initialCard) {
      measure();
    } else {
      // Defer one frame when no card is mounted yet so a card mounting in the same commit registers first.
      scheduleMeasure();
    }

    viewport.addEventListener('scroll', scheduleMeasure, { passive: true });
    window.addEventListener('resize', scheduleMeasure);

    let intersectionObserver: IntersectionObserver | undefined;
    if (initialCard && typeof IntersectionObserver === 'function') {
      const topInset = Math.max(0, Math.round(chatScrollTopInset(viewport, 0)));
      intersectionObserver = new IntersectionObserver(
        () => scheduleMeasure(),
        { root: viewport, rootMargin: `${-topInset}px 0px 0px 0px`, threshold: 0 },
      );
      intersectionObserver.observe(initialCard);
    }

    let resizeObserver: ResizeObserver | undefined;
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => scheduleMeasure());
      resizeObserver.observe(viewport);
      if (initialCard) resizeObserver.observe(initialCard);
    }

    return () => {
      if (rafId && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
      }
      viewport.removeEventListener('scroll', scheduleMeasure);
      window.removeEventListener('resize', scheduleMeasure);
      intersectionObserver?.disconnect();
      resizeObserver?.disconnect();
    };
  }, [conversationId, enabled, registeredCards, scrollRef, target?.browserSessionId, target?.status]);

  if (!enabled || !conversationId || !target || !offscreen) return null;

  const needsUser = target.status === 'needs_user';
  const human = target.status === 'human';
  const resuming = target.assistanceStatus === 'queued' || target.assistanceStatus === 'resuming';
  const blocking = Boolean(target.approvalPending || target.takeoverPending || resuming);
  const driver = resolveBrowserDriver(target);
  const source = resolveBrowserSourceLabel(driver, zh);
  const site = resolveBrowserSite(target);
  const isSecure = Boolean(target.url?.startsWith('https://'));
  const title = resolveLiveBrowserTitle(target, zh);
  const openAction = resolveBrowserOpenAction(target, zh);
  const canStopTask = Boolean(target.mode === 'managed' && !target.stopped && target.status !== 'ended');

  const openWatch = () => openBrowserActivity(
    conversationId,
    target,
    needsUser && !blocking && target.mode === 'managed',
  );

  const runStop = async () => {
    if (stopping) return;
    setStopping(true);
    setActionError('');
    try {
      await stopManagedBrowserTask(conversationId, clientId, target);
    } catch {
      setActionError(zh ? '未能确认任务已停止，请检查状态后重试。' : 'Stop not confirmed. Check the task and try again.');
    } finally {
      await mutate().catch(() => {});
      setStopping(false);
    }
  };

  return (
    <div
      data-floating-browser-bar
      className={cn(
        'pointer-events-none absolute inset-x-0 z-20',
        usesHeaderOverlay ? 'top-[calc(var(--app-chat-header-height,0px)+0.5rem)]' : 'top-2.5',
        containerClassName,
      )}
    >
      <div className={cn('mx-auto w-full min-w-0', frameClassName)}>
        <div
          data-floating-browser-state={needsUser ? 'needs-user' : 'active'}
          className={cn(
            'pointer-events-auto w-full max-w-md overflow-hidden rounded-2xl border bg-surface-overlay/95 text-sm shadow-elevated backdrop-blur-md',
            needsUser ? 'border-amber-500/45' : 'border-edge',
          )}
        >
          <div className="flex items-center gap-2 px-3 py-2">
            <button
              type="button"
              disabled={stopping}
              onClick={openWatch}
              aria-label={openAction}
              title={openAction}
              className="group/open flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-lg text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
            >
              <span
                className={cn(
                  'flex size-7 shrink-0 items-center justify-center rounded-lg',
                  needsUser ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400' : 'bg-surface-base text-fg-muted',
                )}
                aria-hidden
              >
                {needsUser ? (
                  target.assistanceCategory === 'login' ? <KeyRound className="size-3.5" />
                    : target.assistanceCategory === 'payment' ? <CreditCard className="size-3.5" />
                      : target.assistanceCategory === 'captcha' || target.assistanceCategory === 'mfa' ? <ShieldCheck className="size-3.5" />
                        : <Hand className="size-3.5" />
                ) : <Globe className="size-3.5" />}
              </span>
              <div className="min-w-0 flex-1" role="status">
                <div className="flex items-center gap-1.5">
                  <span
                    className={cn(
                      'size-1.5 shrink-0 rounded-full',
                      needsUser ? 'motion-safe:animate-pulse bg-amber-500'
                        : human ? 'bg-accent'
                          : 'motion-safe:animate-pulse bg-emerald-500',
                    )}
                    aria-hidden
                  />
                  <p className="truncate text-[13px] font-medium text-fg">{title}</p>
                </div>
                <p className="flex items-center gap-1 truncate text-xs text-fg-muted">
                  {isSecure ? <Lock className="size-2.5 shrink-0 opacity-75" aria-hidden /> : null}
                  <span className="truncate">{[site, source].filter(Boolean).join(' · ')}</span>
                </p>
              </div>
              {!needsUser && !blocking ? (
                <ArrowUpRight className="size-3.5 shrink-0 text-fg-muted transition-colors group-hover/open:text-fg" aria-hidden />
              ) : null}
            </button>
            <div className="flex shrink-0 items-center gap-1">
              {needsUser && !blocking ? (
                <Button
                  type="button"
                  variant="primary"
                  disabled={stopping}
                  onClick={openWatch}
                  className="h-7 gap-1 px-2.5 text-xs"
                >
                  {openAction}
                </Button>
              ) : null}
              {canStopTask ? (
                <BrowserStopButton
                  key={target.browserSessionId}
                  zh={zh}
                  compact
                  disabled={stopping}
                  stopping={stopping}
                  onStop={() => void runStop()}
                />
              ) : null}
            </div>
          </div>
          {actionError ? <p role="alert" className="border-t border-edge-subtle px-3 py-1.5 text-xs text-danger">{actionError}</p> : null}
        </div>
      </div>
    </div>
  );
}
