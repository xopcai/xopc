import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

import type { ComposerDispatchReceipt, ComposerDraft } from '@/features/chat/composer/composer.types';
import type { Message } from '@/features/chat/messages/messages.types';
import {
  prefersReducedMotion,
  SEND_FLIGHT_SPRING,
  SEND_FLIGHT_TOTAL_MS,
  SEND_FLIGHT_VERTICAL_LAG_MS,
} from '@/lib/motion';

type Point = { left: number; top: number; right: number; bottom: number };
type PendingSend = { id: string; source: Point; timeout: number };

const KEYFRAME_STEPS = 24;

function visibleWithin(rect: Point, viewport: Point): boolean {
  return rect.bottom > viewport.top && rect.top < viewport.bottom
    && rect.right > viewport.left && rect.left < viewport.right;
}

/**
 * Closed-form unit step response for an underdamped spring (ζ < 1) starting
 * from rest at 0 and settling to 1 with natural subtle overshoot.
 */
export function sampleSendFlightSpring(timeSec: number): number {
  if (timeSec <= 0) return 0;
  const { stiffness: k, damping: c, mass: m } = SEND_FLIGHT_SPRING;
  const omega0 = Math.sqrt(k / m);
  const zeta = c / (2 * Math.sqrt(k * m));
  const sqrtOneMinusZetaSq = Math.sqrt(Math.max(1e-6, 1 - zeta * zeta));
  const omegaD = omega0 * sqrtOneMinusZetaSq;
  const decay = Math.exp(-zeta * omega0 * timeSec);
  return 1 - decay * (Math.cos(omegaD * timeSec) + (zeta / sqrtOneMinusZetaSq) * Math.sin(omegaD * timeSec));
}

/**
 * Pre-samples a two-channel L-shaped trajectory onto compositor keyframes:
 * horizontal motion leads immediately while vertical rise lags by 95ms,
 * producing a crisp "sweep into column, then lift and settle" physical feel.
 */
export function buildSendFlightKeyframes(dx: number, dy: number): Keyframe[] {
  const frames: Keyframe[] = [];
  for (let i = 0; i <= KEYFRAME_STEPS; i++) {
    const progress = i / KEYFRAME_STEPS;
    const elapsedMs = progress * SEND_FLIGHT_TOTAL_MS;
    const isFinal = i === KEYFRAME_STEPS;
    const hx = isFinal ? 1 : sampleSendFlightSpring(elapsedMs / 1000);
    const hy = isFinal ? 1 : sampleSendFlightSpring(Math.max(0, elapsedMs - SEND_FLIGHT_VERTICAL_LAG_MS) / 1000);
    const x = isFinal ? 0 : Number((dx * (1 - hx)).toFixed(2));
    const y = isFinal ? 0 : Number((dy * (1 - hy)).toFixed(2));
    frames.push({
      offset: Number(progress.toFixed(4)),
      transform: `translate3d(${x}px, ${y}px, 0)`,
    });
  }
  return frames;
}

function animateSend(source: Point, bubble: HTMLElement, viewport: HTMLElement): () => void {
  const viewportRect = viewport.getBoundingClientRect();
  const target = bubble.getBoundingClientRect();
  if (!visibleWithin(source, { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight })
    || !visibleWithin(target, viewportRect)) return () => {};

  if (typeof bubble.animate !== 'function') return () => {};
  const article = bubble.closest<HTMLElement>('article');
  if (article) article.style.animation = 'none';
  // Keep the real bubble in the transcript so reconciliation cannot strand a
  // hidden row. The two-channel spring preserves physical continuity from composer.
  const settledTarget = bubble.getBoundingClientRect();
  const dx = source.left - settledTarget.left;
  const dy = source.top - settledTarget.top;
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return () => {};

  const keyframes = buildSendFlightKeyframes(dx, dy);
  let animation: Animation;
  try {
    animation = bubble.animate(keyframes, {
      duration: SEND_FLIGHT_TOTAL_MS,
      easing: 'linear',
    });
  } catch {
    return () => {};
  }

  let finished = false;
  let restoreTimer: number | undefined;
  const finish = () => {
    if (finished) return;
    finished = true;
    if (restoreTimer !== undefined) window.clearTimeout(restoreTimer);
    viewport.removeEventListener('scroll', onScroll);
    viewport.removeEventListener('wheel', finish);
    viewport.removeEventListener('touchstart', finish);
    window.removeEventListener('resize', finish);
    animation.cancel();
  };
  const onScroll = () => {
    // The bubble's own animated rect moves every frame. Check its layout row
    // instead, allowing automatic tail scrolling to accompany the flight.
    const row = bubble.closest<HTMLElement>('[data-chat-message-row]');
    if (!bubble.isConnected || (row && !visibleWithin(row.getBoundingClientRect(), viewport.getBoundingClientRect()))) finish();
  };
  viewport.addEventListener('scroll', onScroll, { passive: true });
  viewport.addEventListener('wheel', finish, { passive: true });
  viewport.addEventListener('touchstart', finish, { passive: true });
  window.addEventListener('resize', finish);
  // Settle interrupted animations promptly, including background tabs.
  restoreTimer = window.setTimeout(finish, SEND_FLIGHT_TOTAL_MS + 150);
  void animation.finished.then(finish, finish);
  return finish;
}

/** Visual-only handoff from the Personal AI composer to its optimistic user bubble. */
export function useAssistantSendTransition({
  enabled,
  conversationId,
  messages,
  viewportRef,
}: {
  enabled: boolean;
  conversationId: string | null;
  messages: Message[];
  viewportRef: RefObject<HTMLDivElement | null>;
}) {
  const pendingRef = useRef<PendingSend | null>(null);
  const finishRef = useRef<(() => void) | null>(null);
  const previousConversationRef = useRef(conversationId);

  const clear = useCallback(() => {
    if (pendingRef.current) window.clearTimeout(pendingRef.current.timeout);
    pendingRef.current = null;
    finishRef.current?.();
    finishRef.current = null;
  }, []);

  const onDispatched = useCallback((receipt: ComposerDispatchReceipt, source: DOMRect, draft: ComposerDraft) => {
    clear();
    if (!enabled || draft.attachments.length > 0 || draft.contextRefs.length > 0
      || !draft.text.trim()
      || document.visibilityState === 'hidden'
      || prefersReducedMotion()) return;

    const pending: PendingSend = {
      id: receipt.clientSubmissionId,
      source: { left: source.left, top: source.top, right: source.right, bottom: source.bottom },
      timeout: window.setTimeout(() => {
        if (pendingRef.current === pending) pendingRef.current = null;
      }, 500),
    };
    pendingRef.current = pending;
  }, [clear, enabled]);

  useLayoutEffect(() => {
    const previous = previousConversationRef.current;
    previousConversationRef.current = conversationId;
    // Creating the first conversation must not cancel its accepted send.
    if (previous !== null && previous !== conversationId) clear();
  }, [clear, conversationId]);

  useLayoutEffect(() => {
    const pending = pendingRef.current;
    const viewport = viewportRef.current;
    if (!pending || !viewport || !messages.some((message) => message.clientSubmissionId === pending.id)) return;
    window.clearTimeout(pending.timeout);
    pendingRef.current = null;
    const row = viewport.querySelector<HTMLElement>(`[data-client-submission-id="${pending.id}"]`);
    const bubble = row?.querySelector<HTMLElement>('.chat-user-message');
    if (bubble) finishRef.current = animateSend(pending.source, bubble, viewport);
  }, [messages, viewportRef]);

  useEffect(() => clear, [clear, enabled]);

  return onDispatched;
}
