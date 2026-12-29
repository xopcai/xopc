import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from 'react';

import type { ComposerDispatchReceipt, ComposerDraft } from '@/features/chat/composer/composer.types';
import type { Message } from '@/features/chat/messages/messages.types';
import {
  getGlobalAnimationSpeed,
  prefersReducedMotion,
  resolveScaledDuration,
  SEND_FLIGHT_TOTAL_MS,
} from '@/lib/motion';

import {
  buildSendFlightKeyframes,
  buildSendFlightMorphKeyframes,
  readSendFlightRadii,
  sampleSendFlightSpring,
  toSendFlightBox,
} from './send-flight-geometry';

export { buildSendFlightKeyframes, sampleSendFlightSpring };

type Point = { left: number; top: number; right: number; bottom: number };
type PendingSend = { id: string; source: Point; timeout: number };

function visibleWithin(rect: Point, viewport: Point): boolean {
  return rect.bottom > viewport.top && rect.top < viewport.bottom
    && rect.right > viewport.left && rect.left < viewport.right;
}

function animateSend(source: Point, bubble: HTMLElement, viewport: HTMLElement): () => void {
  const viewportRect = viewport.getBoundingClientRect();
  const target = bubble.getBoundingClientRect();
  if (!visibleWithin(source, { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight })
    || !visibleWithin(target, viewportRect)) return () => {};

  if (typeof bubble.animate !== 'function') return () => {};
  const article = bubble.closest<HTMLElement>('article');
  if (article) article.style.animation = 'none';

  // Keep the real bubble mounted in the transcript so reconciliation cannot strand
  // a hidden row. When an inner content container is present and both boxes have
  // non-zero area, run full box-morphing FLIP with inverse content scale and
  // elliptical border-radius compensation; otherwise fall back to dual-channel translate.
  const settledTarget = bubble.getBoundingClientRect();
  const sourceWidth = Math.max(0, source.right - source.left);
  const sourceHeight = Math.max(0, source.bottom - source.top);
  const targetWidth = Math.max(0, settledTarget.right - settledTarget.left);
  const targetHeight = Math.max(0, settledTarget.bottom - settledTarget.top);
  const dx = source.left - settledTarget.left;
  const dy = source.top - settledTarget.top;
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sourceWidth - targetWidth) < 1 && Math.abs(sourceHeight - targetHeight) < 1) {
    return () => {};
  }

  const speed = getGlobalAnimationSpeed();
  const durationMs = Math.round(resolveScaledDuration(SEND_FLIGHT_TOTAL_MS, speed));
  const content = bubble.querySelector<HTMLElement>('[data-user-bubble-content]');
  const canMorphBox = Boolean(
    content
    && typeof content.animate === 'function'
    && sourceWidth > 8
    && sourceHeight > 8
    && targetWidth > 8
    && targetHeight > 8,
  );

  let animation: Animation | null = null;
  let contentAnimation: Animation | null = null;
  let prevOverflow = '';
  let prevTransformOrigin = '';
  let prevContentTransformOrigin = '';

  try {
    if (canMorphBox && content) {
      const bubbleStyle = typeof window.getComputedStyle === 'function' ? window.getComputedStyle(bubble) : null;
      const targetRadii = readSendFlightRadii(bubbleStyle, targetWidth, targetHeight, 16);
      const fromBox = toSendFlightBox(source);
      const toBox = toSendFlightBox(settledTarget, targetRadii);
      const contentRect = content.getBoundingClientRect();
      const targetPaddingLeft = contentRect.width > 0 ? Math.max(0, contentRect.left - settledTarget.left) : 16;
      const initialTextOffsetPx = -(fromBox.width - toBox.width) / 2 + Math.max(0, targetPaddingLeft - 16);

      const { bubbleFrames, contentFrames } = buildSendFlightMorphKeyframes(
        fromBox,
        toBox,
        initialTextOffsetPx,
      );

      prevOverflow = bubble.style.overflow;
      prevTransformOrigin = bubble.style.transformOrigin;
      prevContentTransformOrigin = content.style.transformOrigin;
      bubble.style.overflow = 'clip';
      bubble.style.transformOrigin = 'center';
      content.style.transformOrigin = 'center';
      bubble.dataset.sendFlightActive = 'true';

      animation = bubble.animate(bubbleFrames, {
        duration: durationMs,
        easing: 'linear',
      });
      contentAnimation = content.animate(contentFrames, {
        duration: durationMs,
        easing: 'linear',
      });
    } else {
      const keyframes = buildSendFlightKeyframes(dx, dy);
      animation = bubble.animate(keyframes, {
        duration: durationMs,
        easing: 'linear',
      });
    }
  } catch {
    animation?.cancel();
    contentAnimation?.cancel();
    if (canMorphBox && content) {
      bubble.style.overflow = prevOverflow;
      bubble.style.transformOrigin = prevTransformOrigin;
      content.style.transformOrigin = prevContentTransformOrigin;
      delete bubble.dataset.sendFlightActive;
    }
    return () => {};
  }

  if (!animation) return () => {};
  const activeAnimation = animation;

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
    activeAnimation.cancel();
    contentAnimation?.cancel();
    if (canMorphBox && content) {
      bubble.style.overflow = prevOverflow;
      bubble.style.transformOrigin = prevTransformOrigin;
      content.style.transformOrigin = prevContentTransformOrigin;
      delete bubble.dataset.sendFlightActive;
    }
  };
  const onScroll = () => {
    // Check the layout row rather than the animated bubble rect so automatic
    // tail scrolling accompanies the flight cleanly without false cancellation.
    const row = bubble.closest<HTMLElement>('[data-chat-message-row]');
    if (!bubble.isConnected || (row && !visibleWithin(row.getBoundingClientRect(), viewport.getBoundingClientRect()))) finish();
  };
  viewport.addEventListener('scroll', onScroll, { passive: true });
  viewport.addEventListener('wheel', finish, { passive: true });
  viewport.addEventListener('touchstart', finish, { passive: true });
  window.addEventListener('resize', finish);
  // Settle interrupted animations promptly, including background tabs.
  restoreTimer = window.setTimeout(finish, durationMs + 150);
  void activeAnimation.finished.then(finish, finish);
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
    const hasContent = Boolean(
      draft.text.trim() || draft.attachments.length > 0 || draft.contextRefs.length > 0,
    );
    if (!enabled
      || !hasContent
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
