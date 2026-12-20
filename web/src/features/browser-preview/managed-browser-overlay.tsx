import { Check, Minimize2, ShieldAlert, Square, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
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
  onApproveDecision?: (decision: 'approve' | 'deny') => Promise<void>;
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

  // Trigger transient expanding click ripple whenever a new ripple seq arrives.
  useEffect(() => {
    if (!overlay?.ripple || overlay.seq === lastRippleSeqRef.current) return;
    lastRippleSeqRef.current = overlay.seq;
    setRippleSeq(overlay.seq);
    const timer = window.setTimeout(() => {
      setRippleSeq((cur) => (cur === overlay.seq ? null : cur));
    }, 650);
    return () => window.clearTimeout(timer);
  }, [overlay?.ripple, overlay?.seq]);

  const showVectorAgent = Boolean(
    !ownControl
    && !hasInPageOverlay
    && !pendingApproval
    && statusPhase !== 'ended'
    && overlay
    && overlay.phase !== 'idle',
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
    const cardH = 148;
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
  }, [box, pendingApproval]);

  const dodgeHintToTop = Boolean(
    showVectorAgent
    && ((typeof overlay?.y === 'number' && overlay.y > 0.78)
      || (overlay?.targetRect && overlay.targetRect.y + overlay.targetRect.height > 0.78)),
  );

  const handleDecision = async (decision: 'approve' | 'deny') => {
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

        {/* Target highlight rect for active agent action */}
        {showVectorAgent && overlay?.targetRect ? (
          <div
            data-overlay-target-rect
            style={{
              left: `${overlay.targetRect.x * 100}%`,
              top: `${overlay.targetRect.y * 100}%`,
              width: `${overlay.targetRect.width * 100}%`,
              height: `${overlay.targetRect.height * 100}%`,
            }}
            className="pointer-events-none absolute rounded-md border-2 border-accent bg-accent/10 shadow-[0_0_16px_rgba(59,130,246,0.28)] transition-[left,top,width,height] duration-150 ease-out"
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
            className="pointer-events-none absolute rounded-md border-2 border-amber-500 bg-amber-500/15 shadow-[0_0_18px_rgba(245,158,11,0.35)] motion-safe:animate-pulse"
          />
        ) : null}

        {/* Gliding crisp SVG ghost cursor + auto-flipping action pill */}
        {showVectorAgent && typeof overlay?.x === 'number' && typeof overlay?.y === 'number' ? (
          <div
            data-overlay-cursor
            style={{
              left: `${overlay.x * 100}%`,
              top: `${overlay.y * 100}%`,
            }}
            className="pointer-events-none absolute transition-[left,top] duration-150 ease-out"
          >
            {rippleSeq === overlay.seq ? (
              <span
                key={rippleSeq}
                data-overlay-ripple
                className="pointer-events-none absolute -left-4 -top-4 size-8 rounded-full border-2 border-accent/80 bg-accent/15 motion-safe:animate-ping"
              />
            ) : null}
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden
              className="-translate-x-0.5 -translate-y-0.5 drop-shadow-[0_2px_6px_rgba(15,23,42,0.45)]"
            >
              <path
                d="M4.5 3.5L11.2 20.3L13.8 13.7L20.4 11.1L4.5 3.5Z"
                className="fill-accent stroke-white"
                strokeWidth="1.75"
                strokeLinejoin="round"
              />
            </svg>
            {overlay.label ? (
              <div
                className={cn(
                  'pointer-events-none absolute whitespace-nowrap rounded-full border border-edge bg-surface-panel/95 px-2.5 py-0.5 text-[11px] font-medium text-fg shadow-md backdrop-blur-sm',
                  overlay.x > 0.72 ? 'right-4' : 'left-4',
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
              <div className="mt-2.5 flex items-center justify-end gap-1.5">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={!armed || submitting}
                  onClick={() => { void handleDecision('deny'); }}
                  className="h-7 gap-1 rounded-lg px-2.5 text-xs"
                >
                  <X className="size-3.5" aria-hidden />
                  {zh ? '拒绝' : 'Deny'}
                </Button>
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
