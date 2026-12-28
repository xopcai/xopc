import { Check, Minimize2, ShieldAlert, Square, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  ManagedBrowserOverlayTelemetry,
  ManagedBrowserPendingApproval,
} from '@xopcai/browser-control-contract';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';

export interface StageContentRect {
  left: number;
  top: number;
  width: number;
  height: number;
  stageWidth: number;
  stageHeight: number;
}

const APPROVAL_ARM_DELAY_MS = 350;

function formatApprovalDestination(raw: string): string {
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    const path = parsed.pathname === '/' ? '' : parsed.pathname;
    return `${parsed.host}${path}`.slice(0, 72);
  } catch {
    return raw.slice(0, 72);
  }
}

export function ManagedBrowserOverlay({
  box,
  overlay,
  statusPhase,
  ownControl,
  hasFrame = true,
  hasInPageOverlay = false,
  pendingApproval,
  zh,
  escArmed,
  canDirectTakeover,
  isFullscreen,
  busy,
  onApproveDecision,
  onTakeover,
  onHandback,
  onStop,
  onExitFullscreen,
}: {
  box: StageContentRect | null;
  overlay: ManagedBrowserOverlayTelemetry | null;
  statusPhase?: 'running' | 'needs_user' | 'human' | 'ended';
  ownControl: boolean;
  hasFrame?: boolean;
  hasInPageOverlay?: boolean;
  pendingApproval?: ManagedBrowserPendingApproval | null;
  zh: boolean;
  escArmed: boolean;
  canDirectTakeover: boolean;
  isFullscreen: boolean;
  busy: boolean;
  onApproveDecision?: (decision: 'approve' | 'approve_session' | 'deny') => Promise<void>;
  onTakeover?: () => void;
  onHandback?: () => void;
  onStop?: () => void;
  onExitFullscreen?: () => void;
}) {
  const [armed, setArmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [approvalError, setApprovalError] = useState('');
  const [rippleSeq, setRippleSeq] = useState<number | null>(null);
  const lastRippleSeqRef = useRef<number>(0);
  const approvalCardRef = useRef<HTMLDivElement>(null);
  const [measuredApprovalHeight, setMeasuredApprovalHeight] = useState<number>(168);

  // Measure actual approval card height so multi-line impact/errors never clip Approve/Deny buttons.
  useLayoutEffect(() => {
    const el = approvalCardRef.current;
    if (!pendingApproval || !el) return;
    const sync = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      if (h > 40) setMeasuredApprovalHeight(h);
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pendingApproval, approvalError]);

  // 350ms arming delay on target-anchored approval pill prevents accidental double-click approval.
  useEffect(() => {
    setApprovalError('');
    setSubmitting(false);
    if (!pendingApproval?.requestId) {
      setArmed(false);
      return;
    }
    setArmed(false);
    const timer = window.setTimeout(() => setArmed(true), APPROVAL_ARM_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [pendingApproval?.requestId, pendingApproval?.version]);

  // Trigger single restrained click ring whenever a new acting ripple seq arrives.
  useEffect(() => {
    if (overlay?.phase !== 'acting' || !overlay?.ripple || overlay.seq === lastRippleSeqRef.current) return;
    lastRippleSeqRef.current = overlay.seq;
    setRippleSeq(overlay.seq);
    const timer = window.setTimeout(() => {
      setRippleSeq((cur) => (cur === overlay.seq ? null : cur));
    }, 380);
    return () => window.clearTimeout(timer);
  }, [overlay?.phase, overlay?.ripple, overlay?.seq]);

  // Show vector target/pointer ONLY during grounded `acting` (never render a fake cursor in `thinking` or `needs_user`).
  const showVectorAgent = Boolean(
    !ownControl
    && !hasInPageOverlay
    && !pendingApproval
    && statusPhase !== 'ended'
    && overlay
    && overlay.phase === 'acting',
  );

  const frameStyle = useMemo(() => {
    if (!box || box.width <= 0 || box.height <= 0) {
      return { left: 0, top: 0, width: '100%', height: '100%' };
    }
    return {
      left: `${box.left}px`,
      top: `${box.top}px`,
      width: `${box.width}px`,
      height: `${box.height}px`,
    };
  }, [box]);

  // Compute clamped anchor position for the target-anchored approval pill.
  const approvalCardPos = useMemo(() => {
    if (!pendingApproval) return null;
    const tr = pendingApproval.targetRect;
    if (!tr || !box || box.width < 120 || box.height < 120) {
      return { anchored: false as const };
    }
    const cardW = Math.min(320, Math.max(220, box.width - 24));
    const cardH = Math.max(120, Math.min(measuredApprovalHeight, box.stageHeight - 24));
    const targetLeft = box.left + tr.x * box.width;
    const targetTop = box.top + tr.y * box.height;
    const targetW = tr.width * box.width;
    const targetH = tr.height * box.height;
    const centerX = targetLeft + targetW / 2;
    const clampedLeft = Math.max(
      12,
      Math.min(Math.max(12, box.stageWidth - cardW - 12), centerX - cardW / 2),
    );
    const spaceBelow = box.stageHeight - (targetTop + targetH);
    const placeAbove = spaceBelow < cardH + 16 && targetTop > cardH + 16;
    const clampedTop = placeAbove
      ? Math.max(12, targetTop - cardH - 12)
      : Math.min(Math.max(12, box.stageHeight - cardH - 12), targetTop + targetH + 10);
    return {
      anchored: true as const,
      left: Math.round(clampedLeft),
      top: Math.round(clampedTop),
      width: Math.round(cardW),
    };
  }, [box, measuredApprovalHeight, pendingApproval]);

  const dodgeHintToTop = Boolean(
    showVectorAgent
    && ((typeof overlay?.y === 'number' && overlay.y > 0.78)
      || (overlay?.targetRect && overlay.targetRect.y + overlay.targetRect.height > 0.78)),
  );

  const handleDecision = async (decision: 'approve' | 'approve_session' | 'deny') => {
    if (!armed || submitting || !onApproveDecision) return;
    setSubmitting(true);
    setApprovalError('');
    try {
      await onApproveDecision(decision);
    } catch (err) {
      setApprovalError(err instanceof Error ? err.message : (zh ? '审批提交失败' : 'Failed to submit approval'));
    } finally {
      setSubmitting(false);
    }
  };

  const ambientTone = !hasFrame
    ? 'none'
    : pendingApproval || statusPhase === 'needs_user'
      ? 'amber'
      : ownControl
        ? 'human'
        : statusPhase === 'running' && !hasInPageOverlay
          ? 'blue'
          : 'none';

  return (
    <div
      data-managed-browser-overlay
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden select-none"
    >
      {/* 1. Ambient frame edge glow + client-side vector cursor/target box */}
      <div className="pointer-events-none absolute" style={frameStyle}>
        {ambientTone !== 'none' ? (
          <div
            data-overlay-ambient={ambientTone}
            className={cn(
              'pointer-events-none absolute inset-0 transition-shadow duration-200',
              ambientTone === 'blue' && 'ring-2 ring-inset ring-accent/55 shadow-[inset_0_0_24px_rgba(59,130,246,0.16)]',
              ambientTone === 'amber' && 'ring-2 ring-inset ring-amber-500/75 shadow-[inset_0_0_26px_rgba(245,158,11,0.2)]',
              ambientTone === 'human' && 'ring-1 ring-inset ring-accent/35',
            )}
          />
        ) : null}

        {/* Target highlight rect for active agent action (GPU translate3d when box dimensions are known) */}
        {showVectorAgent && overlay?.targetRect ? (
          <div
            data-overlay-target-rect
            style={box && box.width > 0 && box.height > 0
              ? {
                  transform: `translate3d(${Math.round(overlay.targetRect.x * box.width)}px, ${Math.round(overlay.targetRect.y * box.height)}px, 0)`,
                  width: `${Math.round(overlay.targetRect.width * box.width)}px`,
                  height: `${Math.round(overlay.targetRect.height * box.height)}px`,
                }
              : {
                  left: `${overlay.targetRect.x * 100}%`,
                  top: `${overlay.targetRect.y * 100}%`,
                  width: `${overlay.targetRect.width * 100}%`,
                  height: `${overlay.targetRect.height * 100}%`,
                }}
            className="pointer-events-none absolute left-0 top-0 rounded-md border-[1.5px] border-accent bg-accent/10 shadow-[0_0_0_2px_rgba(59,130,246,0.16)] will-change-transform transition-[transform,width,height] duration-[180ms] ease-out motion-reduce:transition-none"
          />
        ) : null}

        {/* Target highlight rect for pending approval */}
        {pendingApproval?.targetRect ? (
          <div
            data-overlay-approval-rect
            style={{
              left: `${pendingApproval.targetRect.x * 100}%`,
              top: `${pendingApproval.targetRect.y * 100}%`,
              width: `${pendingApproval.targetRect.width * 100}%`,
              height: `${pendingApproval.targetRect.height * 100}%`,
            }}
            className="pointer-events-none absolute rounded-md border-2 border-amber-500 bg-amber-500/15 shadow-[0_0_14px_rgba(245,158,11,0.28)]"
          />
        ) : null}

        {/* Crisp GPU-composited vector pointer + compact auto-flipping action pill */}
        {showVectorAgent && typeof overlay?.x === 'number' && typeof overlay?.y === 'number' ? (
          <div
            data-overlay-cursor
            style={box && box.width > 0 && box.height > 0
              ? {
                  transform: `translate3d(${Math.round(overlay.x * box.width)}px, ${Math.round(overlay.y * box.height)}px, 0)`,
                }
              : {
                  left: `${overlay.x * 100}%`,
                  top: `${overlay.y * 100}%`,
                }}
            className="pointer-events-none absolute left-0 top-0 will-change-transform transition-transform duration-[180ms] ease-out motion-reduce:transition-none"
          >
            {rippleSeq === overlay.seq ? (
              <span
                key={rippleSeq}
                data-overlay-ripple
                className="pointer-events-none absolute -left-3.5 -top-3.5 size-7 rounded-full border-[1.5px] border-accent/80 bg-accent/15 motion-safe:animate-[ping_360ms_cubic-bezier(0.16,1,0.3,1)_1_forwards]"
              />
            ) : null}
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden
              className="-translate-x-0.5 -translate-y-0.5 drop-shadow-[0_2px_5px_rgba(15,23,42,0.36)]"
            >
              <path
                d="M4.5 3.5L18.5 11.2L12.4 13.1L9.6 19.2L4.5 3.5Z"
                className="fill-accent stroke-white"
                strokeWidth="1.8"
                strokeLinejoin="round"
              />
            </svg>
            {overlay.label ? (
              <div
                className={cn(
                  'pointer-events-none absolute max-w-[200px] truncate whitespace-nowrap rounded-full border border-edge bg-surface-panel/95 px-2.5 py-0.5 text-[11px] font-medium text-fg shadow-sm backdrop-blur-sm',
                  overlay.x > 0.68 ? 'right-4' : 'left-4',
                  overlay.y > 0.82 ? '-top-7' : 'top-4',
                )}
              >
                {overlay.label}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* 2. Target-anchored approval confirmation pill ("Approval where your eyes are") */}
      {pendingApproval && approvalCardPos ? (
        <div
          ref={approvalCardRef}
          role="dialog"
          aria-label={zh ? '浏览器操作审批' : 'Browser action approval'}
          data-browser-approval-pill
          style={approvalCardPos.anchored
            ? { left: `${approvalCardPos.left}px`, top: `${approvalCardPos.top}px`, width: `${approvalCardPos.width}px` }
            : undefined}
          className={cn(
            'pointer-events-auto absolute z-30 rounded-xl border border-amber-500/45 bg-surface-panel/96 p-3 text-xs text-fg shadow-xl backdrop-blur-md',
            !approvalCardPos.anchored && 'bottom-4 left-1/2 w-[min(340px,calc(100%-24px))] -translate-x-1/2',
          )}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          <div className="flex items-start gap-2">
            <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-500" aria-hidden />
            <div className="min-w-0 flex-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-fg">{pendingApproval.operation}</span>
                {pendingApproval.target ? (
                  <span className="truncate text-[11px] text-fg-subtle" title={pendingApproval.target}>
                    {formatApprovalDestination(pendingApproval.target)}
                  </span>
                ) : null}
              </div>
              <p className="mt-1 text-fg-muted">{pendingApproval.question}</p>
              {pendingApproval.impact ? (
                <pre className="mt-1.5 max-h-20 overflow-y-auto whitespace-pre-wrap break-all rounded-md border border-edge-subtle bg-surface-inset px-2 py-1 font-mono text-[11px] text-fg-muted">
                  {pendingApproval.impact}
                </pre>
              ) : null}
              {approvalError ? (
                <p role="alert" className="mt-1.5 text-[11px] text-rose-500">{approvalError}</p>
              ) : null}
              <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={!armed || submitting}
                  onClick={() => { void handleDecision('deny'); }}
                  className="h-7 gap-1 rounded-lg px-2.5 text-xs"
                >
                  <X className="size-3.5" aria-hidden />
                  {pendingApproval.operation === 'Fill saved login'
                    ? (zh ? '我自己填' : 'I will fill it')
                    : (zh ? '拒绝' : 'Deny')}
                </Button>
                {pendingApproval.allowedDecisions?.includes('approve_session') ? (
                  <Button
                    type="button"
                    variant="tonal"
                    disabled={!armed || submitting}
                    title={pendingApproval.rememberLabel}
                    onClick={() => { void handleDecision('approve_session'); }}
                    className="h-7 gap-1 rounded-lg px-2.5 text-xs"
                  >
                    {pendingApproval.operation === 'Fill saved login'
                      ? (zh ? '以后自动填' : 'Always autofill')
                      : (zh ? '本会话允许' : 'Allow session')}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="primary"
                  disabled={!armed || submitting}
                  onClick={() => { void handleDecision('approve'); }}
                  className="h-7 gap-1 rounded-lg px-2.5 text-xs"
                >
                  <Check className="size-3.5" aria-hidden />
                  {zh ? '允许一次' : 'Approve'}
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* 3. Esc × 2 emergency stop armed pill (fixed min-width to prevent jitter) */}
      {escArmed ? (
        <div
          role="status"
          data-browser-esc-armed
          className="pointer-events-none absolute left-1/2 top-3 z-30 min-w-56 -translate-x-1/2 rounded-full border border-rose-500/40 bg-surface-panel/95 px-3.5 py-1.5 text-center text-xs font-medium text-rose-500 shadow-lg backdrop-blur-md"
        >
          {zh ? '再按一次 Esc 立即停止任务' : 'Press Esc again to stop task'}
        </div>
      ) : null}

      {/* 4. Fullscreen floating controls (keeps Take Over / Hand Back / Stop / Exit accessible in fullscreen) */}
      {isFullscreen && statusPhase !== 'ended' ? (
        <div
          data-browser-fullscreen-dock
          className="pointer-events-auto absolute bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-edge bg-surface-panel/95 px-2.5 py-1.5 text-xs shadow-xl backdrop-blur-md"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
        >
          {onStop ? (
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={onStop}
              className="h-7 gap-1 rounded-full px-2.5 text-xs text-rose-500 hover:text-rose-600"
            >
              <Square className="size-3 fill-current" aria-hidden />
              {zh ? '停止' : 'Stop'}
            </Button>
          ) : null}
          {ownControl && onHandback ? (
            <Button
              type="button"
              variant="primary"
              disabled={busy || Boolean(pendingApproval)}
              onClick={onHandback}
              className="h-7 rounded-full px-3 text-xs"
            >
              {zh ? '交给助手继续' : 'Hand back'}
            </Button>
          ) : onTakeover ? (
            <Button
              type="button"
              variant="secondary"
              disabled={busy || Boolean(pendingApproval)}
              onClick={onTakeover}
              className="h-7 rounded-full px-3 text-xs"
            >
              {zh ? '我来操作' : 'Take over'}
            </Button>
          ) : null}
          {onExitFullscreen ? (
            <button
              type="button"
              onClick={onExitFullscreen}
              aria-label={zh ? '退出全屏' : 'Exit fullscreen'}
              title={zh ? '退出全屏' : 'Exit fullscreen'}
              className="inline-flex size-7 items-center justify-center rounded-full text-fg-muted hover:bg-surface-hover hover:text-fg"
            >
              <Minimize2 className="size-3.5" aria-hidden />
            </button>
          ) : null}
        </div>
      ) : null}

      {/* 5. Non-intrusive hover hint for direct click-to-takeover + Esc×2 kill (with visual dodge) */}
      {canDirectTakeover && !isFullscreen && !escArmed && !pendingApproval ? (
        <div
          data-browser-takeover-hint
          className={cn(
            'pointer-events-none absolute left-1/2 z-20 -translate-x-1/2 whitespace-nowrap rounded-full border border-edge bg-surface-panel/90 px-3 py-1 text-[11px] font-medium text-fg-muted opacity-0 shadow-sm backdrop-blur-sm transition-opacity duration-150 group-hover/stage:opacity-100',
            dodgeHintToTop ? 'top-2.5' : 'bottom-2.5',
          )}
        >
          {zh ? '点击画面直接接管 · 双击 Esc 急停' : 'Click view to take over · Esc × 2 to stop'}
        </div>
      ) : null}
    </div>
  );
}
