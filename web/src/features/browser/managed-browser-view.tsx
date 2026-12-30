import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Info,
  Lock,
  Maximize2,
  Monitor,
  RotateCw,
  ShieldAlert,
  Smartphone,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { BrowserInteractiveModifier, ManagedBrowserOverlayTelemetry } from '@xopcai/browser-control-contract';

import { Skeleton } from '@/components/ui/skeleton';
import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';
import { useLocaleStore } from '@/stores/locale-store';
import { useRightWorkspaceStore } from '@/stores/right-workspace-store';

import { extractVaultOrigin } from './browser-vault-api';
import { BrowserAgentRing, MuseBrowserPanelHeader, MuseBrowserTabStrip } from './browser-panel-header';
import { completeBrowserTakeover, dismissBrowserTakeover } from './interactions/browser-interaction-api';
import { useBrowserInteractionStore } from './interactions/browser-interaction-store';
import {
  focusChromeExtensionTab,
  focusManagedBrowserWindow,
  resolveBrowserApprovalDecision,
  useManagedBrowserControl,
} from './managed-browser-control';
import { ManagedBrowserOverlay, type StageContentRect } from './managed-browser-overlay';
import { ManagedBrowserVaultMenu } from './managed-browser-vault-menu';
import { useBrowserTabSnapshots } from './use-browser-tab-strip-motion';
import { useManagedBrowserMedia } from './use-managed-browser-media';
import { useRageClickHint } from './use-rage-click';

const ALLOWED_SPECIAL_KEYS = new Set([
  'Enter', 'Backspace', 'Tab', 'Escape', 'Delete', 'Home', 'End',
  'PageUp', 'PageDown', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
]);

const REMOTE_EDIT_SHORTCUT_KEYS = new Set(['a', 'c', 'x', 'z', 'y']);

function extractModifiers(event: {
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): BrowserInteractiveModifier[] {
  const mods: BrowserInteractiveModifier[] = [];
  if (event.ctrlKey) mods.push('Control');
  if (event.metaKey) mods.push('Meta');
  if (event.altKey) mods.push('Alt');
  if (event.shiftKey) mods.push('Shift');
  return mods;
}

function contentBox(
  el: HTMLImageElement | HTMLVideoElement,
  fallbackViewport?: { width: number; height: number } | null,
): {
  left: number;
  top: number;
  drawW: number;
  drawH: number;
} | null {
  const rect = el.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const fallbackW = fallbackViewport && fallbackViewport.width > 0 ? fallbackViewport.width : 1280;
  const fallbackH = fallbackViewport && fallbackViewport.height > 0 ? fallbackViewport.height : 720;
  const naturalW = el instanceof HTMLVideoElement ? (el.videoWidth || fallbackW) : (el.naturalWidth || fallbackW);
  const naturalH = el instanceof HTMLVideoElement ? (el.videoHeight || fallbackH) : (el.naturalHeight || fallbackH);
  const boxRatio = rect.width / rect.height;
  const contentRatio = naturalW / naturalH;
  let drawW = rect.width;
  let drawH = rect.height;
  let offsetX = 0;
  let offsetY = 0;
  if (contentRatio > boxRatio) {
    drawH = rect.width / contentRatio;
    offsetY = (rect.height - drawH) / 2;
  } else {
    drawW = rect.height * contentRatio;
    offsetX = (rect.width - drawW) / 2;
  }
  return {
    left: rect.left + offsetX,
    top: rect.top + offsetY,
    drawW,
    drawH,
  };
}

function normalizedCoords(
  el: HTMLImageElement | HTMLVideoElement,
  clientX: number,
  clientY: number,
  fallbackViewport?: { width: number; height: number } | null,
  clampToBounds = false,
): { x: number; y: number } | null {
  const box = contentBox(el, fallbackViewport);
  if (!box) return null;
  const relX = (clientX - box.left) / box.drawW;
  const relY = (clientY - box.top) / box.drawH;
  if (!clampToBounds && (relX < 0 || relX > 1 || relY < 0 || relY > 1)) return null;
  return { x: Math.min(1, Math.max(0, relX)), y: Math.min(1, Math.max(0, relY)) };
}

function normalizeWheelDelta(delta: number, deltaMode: number): number {
  const scale = deltaMode === 1 ? 16 : deltaMode === 2 ? 400 : 1;
  const scaled = Number.isFinite(delta) ? delta * scale : 0;
  return Math.max(-2000, Math.min(2000, Math.round(scaled)));
}

function resolveRemoteAddressUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+([/:?#].*)?$/i.test(trimmed)) return `https://${trimmed}`;
  return null;
}

function decodeOverlayHeader(raw: string | null): ManagedBrowserOverlayTelemetry | null {
  if (!raw) return null;
  try {
    const binary = atob(raw);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as ManagedBrowserOverlayTelemetry;
    if (parsed && typeof parsed.phase === 'string' && typeof parsed.seq === 'number') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function ManagedBrowserView({ conversationId }: { conversationId: string }) {
  const control = useManagedBrowserControl(conversationId, `browser-preview:${conversationId}`);
  return <ManagedBrowserSurface conversationId={conversationId} control={control} />;
}

export function ManagedBrowserSurface({ conversationId, control, embedded = false }: {
  conversationId: string;
  control: ReturnType<typeof useManagedBrowserControl>;
  embedded?: boolean;
}) {
  const zh = useLocaleStore(state => state.language === 'zh');
  const { status, statusRef, clientId, refresh, changeControl, setViewportPreset, stopTask, busy, error } = control;
  const liveSessionId = status?.available ? status.browserSessionId : undefined;
  const stageRef = useRef<HTMLDivElement>(null);
  const imeInputRef = useRef<HTMLInputElement>(null);
  const addressInputRef = useRef<HTMLInputElement>(null);
  const imeComposingRef = useRef(false);
  const imgRef = useRef<HTMLImageElement>(null);
  const seqRef = useRef(0);
  const draggingRef = useRef(false);
  const lastHoverSentAtRef = useRef(0);
  const lastEpoch = useRef(0);
  const httpQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingHttpMoveRef = useRef<{ event: Record<string, unknown> } | null>(null);
  const pendingHttpWheelRef = useRef<{ x: number; y: number; deltaX: number; deltaY: number } | null>(null);
  const pendingHttpTextRef = useRef<{ text: string } | null>(null);
  const lastClickTrackerRef = useRef<{ at: number; clientX: number; clientY: number; button: number; count: 1 | 2 | 3 } | null>(null);
  const [frameUrl, setFrameUrl] = useState('');
  const [frameOverlay, setFrameOverlay] = useState<ManagedBrowserOverlayTelemetry | null>(null);
  const [frameInPageOverlay, setFrameInPageOverlay] = useState<boolean | null>(null);
  const [framePrivacyPaused, setPrivacyPaused] = useState(false);
  const media = useManagedBrowserMedia(conversationId, clientId, status?.webrtcAvailable ? liveSessionId : undefined);
  const showVideo = media.playing;
  const privacyPaused = media.privacy || (!showVideo && framePrivacyPaused) || status?.privacyPaused === true;
  const [frameEnded, setEnded] = useState(false);
  const [frameReconnecting, setFrameReconnecting] = useState(false);
  const ended = frameEnded || status?.status === 'ended';
  const [addressDraft, setAddressDraft] = useState('');
  const [editingAddress, setEditingAddress] = useState(false);
  const [lastClickPoint, setLastClickPoint] = useState<{ x: number; y: number } | null>(null);
  const [stageBox, setStageBox] = useState<StageContentRect | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [escArmed, setEscArmed] = useState(false);
  const lastEscAtRef = useRef(0);
  const escTimerRef = useRef<number | undefined>(undefined);
  const directTakeoverDownRef = useRef<{ clientX: number; clientY: number } | null>(null);
  const approvalAttemptRef = useRef<{ signature: string; idempotencyKey: string } | null>(null);
  const lastNaturalSizeRef = useRef<{ width: number; height: number } | null>(null);

  const sendInput = useCallback(async (event: Record<string, unknown>) => {
    const current = statusRef.current;
    if (!current?.ownControl) return;
    const epoch = current.controlEpoch;
    if (lastEpoch.current !== epoch) {
      lastEpoch.current = epoch;
      seqRef.current = 0;
      pendingHttpMoveRef.current = null;
      pendingHttpWheelRef.current = null;
      pendingHttpTextRef.current = null;
    }

    // Fast path: ordered WebRTC DataChannel.
    if (media.sendInput(epoch, seqRef.current + 1, event)) {
      seqRef.current += 1;
      return;
    }

    // Fallback path: serialize HTTP POSTs strictly so sequence numbers never arrive out-of-order (409).
    if (event.kind === 'pointer' && event.phase === 'move') {
      pendingHttpWheelRef.current = null;
      pendingHttpTextRef.current = null;
      if (pendingHttpMoveRef.current) {
        pendingHttpMoveRef.current.event = event;
        return;
      }
      const slot = { event };
      pendingHttpMoveRef.current = slot;
      httpQueueRef.current = httpQueueRef.current.then(async () => {
        if (pendingHttpMoveRef.current === slot) {
          pendingHttpMoveRef.current = null;
        }
        const active = statusRef.current;
        if (!active?.ownControl || active.controlEpoch !== epoch) return;
        const sequence = ++seqRef.current;
        try {
          const res = await apiFetch(apiUrl(`/api/browser/managed/${encodeURIComponent(conversationId)}/input`), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ clientId, epoch, seq: sequence, event: slot.event }),
          });
          if (res.status === 409) await refresh();
        } catch {
          /* Next status poll reconciles control state. */
        }
      });
      return;
    }

    // Coalesce high-frequency trackpad wheel events so scrolling stays responsive and avoids 429 backpressure.
    if (event.kind === 'wheel' && typeof event.x === 'number' && typeof event.y === 'number') {
      pendingHttpMoveRef.current = null;
      pendingHttpTextRef.current = null;
      const dx = typeof event.deltaX === 'number' ? event.deltaX : 0;
      const dy = typeof event.deltaY === 'number' ? event.deltaY : 0;
      if (pendingHttpWheelRef.current) {
        pendingHttpWheelRef.current.x = event.x;
        pendingHttpWheelRef.current.y = event.y;
        pendingHttpWheelRef.current.deltaX = Math.max(-2000, Math.min(2000, pendingHttpWheelRef.current.deltaX + dx));
        pendingHttpWheelRef.current.deltaY = Math.max(-2000, Math.min(2000, pendingHttpWheelRef.current.deltaY + dy));
        return;
      }
      const slot = { x: event.x, y: event.y, deltaX: dx, deltaY: dy };
      pendingHttpWheelRef.current = slot;
      httpQueueRef.current = httpQueueRef.current.then(async () => {
        if (pendingHttpWheelRef.current === slot) {
          pendingHttpWheelRef.current = null;
        }
        const active = statusRef.current;
        if (!active?.ownControl || active.controlEpoch !== epoch) return;
        const sequence = ++seqRef.current;
        try {
          const res = await apiFetch(apiUrl(`/api/browser/managed/${encodeURIComponent(conversationId)}/input`), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              clientId,
              epoch,
              seq: sequence,
              event: { kind: 'wheel', x: slot.x, y: slot.y, deltaX: slot.deltaX, deltaY: slot.deltaY },
            }),
          });
          if (res.status === 409) await refresh();
        } catch {
          /* Next status poll reconciles control state. */
        }
      });
      return;
    }

    // Coalesce consecutive text characters queued behind an in-flight HTTP input POST so typing stays snappy.
    if (event.kind === 'text' && typeof event.text === 'string') {
      pendingHttpMoveRef.current = null;
      pendingHttpWheelRef.current = null;
      if (pendingHttpTextRef.current) {
        pendingHttpTextRef.current.text = (pendingHttpTextRef.current.text + event.text).slice(0, 1024);
        return;
      }
      const slot = { text: event.text.slice(0, 1024) };
      pendingHttpTextRef.current = slot;
      const work = httpQueueRef.current.then(async () => {
        if (pendingHttpTextRef.current === slot) {
          pendingHttpTextRef.current = null;
        }
        if (!slot.text) return;
        const active = statusRef.current;
        if (!active?.ownControl || active.controlEpoch !== epoch) return;
        const sequence = ++seqRef.current;
        try {
          const res = await apiFetch(apiUrl(`/api/browser/managed/${encodeURIComponent(conversationId)}/input`), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ clientId, epoch, seq: sequence, event: { kind: 'text', text: slot.text } }),
          });
          if (res.status === 409) await refresh();
        } catch {
          /* Next heartbeat/status poll reconciles control state. */
        }
      });
      httpQueueRef.current = work;
      await work;
      return;
    }

    // Seal all coalescing slots so subsequent move/wheel/text events never reorder ahead of discrete clicks/keys.
    pendingHttpMoveRef.current = null;
    pendingHttpWheelRef.current = null;
    pendingHttpTextRef.current = null;
    const work = httpQueueRef.current.then(async () => {
      const active = statusRef.current;
      if (!active?.ownControl || active.controlEpoch !== epoch) return;
      const sequence = ++seqRef.current;
      try {
        const res = await apiFetch(apiUrl(`/api/browser/managed/${encodeURIComponent(conversationId)}/input`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clientId, epoch, seq: sequence, event }),
        });
        if (res.status === 409) await refresh();
      } catch {
        /* Next heartbeat/status poll reconciles control state. */
      }
    });
    httpQueueRef.current = work;
    await work;
  }, [clientId, conversationId, media.sendInput, refresh, statusRef]);

  // Reset per-session frame flags whenever switching conversations or starting a new live session.
  useEffect(() => {
    setEnded(false);
    setPrivacyPaused(false);
  }, [conversationId, liveSessionId]);

  // Immediate-wakeup frame long-poll (fallback when WebRTC video is not active)
  useEffect(() => {
    if (!liveSessionId || showVideo) return;
    const controller = new AbortController();
    let currentUrl = '';
    let pendingRevokeUrl = '';
    let after = 0;
    let transientErrors = 0;

    const clearFrame = () => {
      if (pendingRevokeUrl) URL.revokeObjectURL(pendingRevokeUrl);
      pendingRevokeUrl = '';
      if (currentUrl) URL.revokeObjectURL(currentUrl);
      currentUrl = '';
      setFrameUrl('');
    };

    void (async () => {
      while (!controller.signal.aborted) {
        try {
          const res = await apiFetch(
            apiUrl(`/api/browser/managed/${encodeURIComponent(conversationId)}/frame?after=${after}&clientId=${encodeURIComponent(clientId)}&browserSessionId=${encodeURIComponent(liveSessionId)}`),
            { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]) },
          );
          if (controller.signal.aborted) break;
          if (res.status === 200) {
            const blob = await res.blob();
            if (controller.signal.aborted) break;
            const nextSeq = Number(res.headers.get('X-Xopc-Preview-Frame')) || after;
            const inPageHeader = res.headers.get('X-Xopc-Preview-InPage-Overlay');
            if (inPageHeader === '0' || inPageHeader === '1') {
              setFrameInPageOverlay(inPageHeader === '1');
            }
            const nextOverlay = decodeOverlayHeader(res.headers.get('X-Xopc-Preview-Overlay'));
            if (nextOverlay) {
              setFrameOverlay((prev) => (!prev || nextOverlay.seq >= prev.seq ? nextOverlay : prev));
            }
            after = nextSeq;
            transientErrors = 0;
            const nextUrl = URL.createObjectURL(blob);
            // Keep the previous blob URL alive until the next frame swap so <img> never flashes while decoding.
            if (pendingRevokeUrl) URL.revokeObjectURL(pendingRevokeUrl);
            pendingRevokeUrl = currentUrl;
            currentUrl = nextUrl;
            setFrameUrl(nextUrl);
            setPrivacyPaused(false);
            setFrameReconnecting(false);
            setEnded(false);
          } else if (res.status === 423) {
            transientErrors = 0;
            clearFrame();
            setPrivacyPaused(true);
            setFrameReconnecting(false);
            await new Promise(resolve => setTimeout(resolve, 800));
          } else if (res.status === 404 || res.status === 403) {
            transientErrors = 0;
            clearFrame();
            setFrameReconnecting(false);
            setEnded(true);
            break;
          } else if (res.status === 204) {
            transientErrors = 0;
            setFrameReconnecting(false);
          } else {
            throw new Error('Frame unavailable');
          }
        } catch {
          if (controller.signal.aborted) break;
          transientErrors += 1;
          setFrameReconnecting(true);
          if (transientErrors >= 4) clearFrame();
          await new Promise(resolve => setTimeout(resolve, 500));
        }
      }
    })();

    return () => {
      controller.abort();
      setFrameReconnecting(false);
      setFrameOverlay(null);
      setFrameInPageOverlay(null);
      clearFrame();
    };
  }, [clientId, conversationId, liveSessionId, showVideo]);

  const vaultOrigin = useMemo(() => extractVaultOrigin(status?.url), [status?.url]);
  const ownControl = Boolean(status?.ownControl);
  const remoteFocus = media.remoteFocus ?? status?.focus ?? null;
  const activeOverlay = useMemo(() => {
    const candidates = [media.overlay, frameOverlay, status?.overlay ?? null];
    let latest: ManagedBrowserOverlayTelemetry | null = null;
    for (const candidate of candidates) {
      if (candidate && (!latest || candidate.seq > latest.seq)) {
        latest = candidate;
      }
    }
    return latest && latest.phase !== 'idle' ? latest : null;
  }, [frameOverlay, media.overlay, status?.overlay]);
  const pendingApproval = !privacyPaused && !ended ? (status?.pendingApproval ?? null) : null;
  const canDirectTakeover = Boolean(
    !ownControl
    && !ended
    && !privacyPaused
    && !busy
    && liveSessionId
    && status?.available
    && !status.approvalPending
    && !status.takeoverPending,
  );
  const canSuggestTakeoverHint = Boolean(
    !ownControl
    && !canDirectTakeover
    && !ended
    && !privacyPaused
    && liveSessionId
    && status?.available
    && !status.approvalPending,
  );
  const rageHint = useRageClickHint(canSuggestTakeoverHint);

  useEffect(() => {
    lastNaturalSizeRef.current = null;
  }, [liveSessionId]);

  const hasFrame = Boolean(frameUrl);
  const hasInPageOverlay = !showVideo && frameInPageOverlay !== null
    ? frameInPageOverlay
    : (status?.inPageOverlay ?? (status?.driver === 'extension' || status?.driver === 'desktop'));

  const measureStageBox = useCallback(() => {
    const stage = stageRef.current;
    const el = showVideo ? media.videoRef.current : imgRef.current;
    if (!stage || !el) {
      setStageBox(null);
      return;
    }
    if (el instanceof HTMLImageElement) {
      if (el.naturalWidth > 0 && el.naturalHeight > 0) {
        lastNaturalSizeRef.current = { width: el.naturalWidth, height: el.naturalHeight };
      } else if (!lastNaturalSizeRef.current && !statusRef.current?.viewport) {
        return;
      }
    } else if (el.videoWidth > 0 && el.videoHeight > 0) {
      lastNaturalSizeRef.current = { width: el.videoWidth, height: el.videoHeight };
    }
    const stageRect = stage.getBoundingClientRect();
    const fallbackViewport = lastNaturalSizeRef.current ?? statusRef.current?.viewport ?? null;
    const box = contentBox(el, fallbackViewport);
    if (!box || stageRect.width <= 0 || stageRect.height <= 0) {
      setStageBox(null);
      return;
    }
    const next: StageContentRect = {
      left: box.left - stageRect.left,
      top: box.top - stageRect.top,
      width: box.drawW,
      height: box.drawH,
      stageWidth: stageRect.width,
      stageHeight: stageRect.height,
    };
    setStageBox((prev) => (
      prev
      && Math.abs(prev.left - next.left) < 0.5
      && Math.abs(prev.top - next.top) < 0.5
      && Math.abs(prev.width - next.width) < 0.5
      && Math.abs(prev.height - next.height) < 0.5
      && Math.abs(prev.stageWidth - next.stageWidth) < 0.5
      && Math.abs(prev.stageHeight - next.stageHeight) < 0.5
        ? prev
        : next
    ));
  }, [media.videoRef, showVideo, statusRef]);

  useEffect(() => {
    measureStageBox();
    const stage = stageRef.current;
    const video = media.videoRef.current;
    const ro = typeof ResizeObserver !== 'undefined' && stage
      ? new ResizeObserver(() => measureStageBox())
      : null;
    if (ro && stage) ro.observe(stage);
    const onResize = () => measureStageBox();
    window.addEventListener('resize', onResize);
    video?.addEventListener('loadedmetadata', onResize);
    video?.addEventListener('resize', onResize);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', onResize);
      video?.removeEventListener('loadedmetadata', onResize);
      video?.removeEventListener('resize', onResize);
    };
  }, [hasFrame, isFullscreen, measureStageBox, media.videoRef, showVideo, status?.viewport?.version]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const syncFullscreen = () => {
      setIsFullscreen(Boolean(stageRef.current && document.fullscreenElement === stageRef.current));
    };
    syncFullscreen();
    document.addEventListener('fullscreenchange', syncFullscreen);
    return () => document.removeEventListener('fullscreenchange', syncFullscreen);
  }, []);

  // Esc × 2 emergency stop (within 1000ms, 80ms bounce coalescing, disarmed by any other key).
  // Active only while the agent owns execution so normal Escape presses during human takeover
  // continue forwarding to the remote webpage uninterrupted.
  useEffect(() => {
    const clearArm = () => {
      lastEscAtRef.current = 0;
      setEscArmed(false);
      if (escTimerRef.current !== undefined) {
        window.clearTimeout(escTimerRef.current);
        escTimerRef.current = undefined;
      }
    };
    const armedEligible = Boolean(!ownControl && !ended && !privacyPaused && liveSessionId && status?.available && !busy);
    if (!armedEligible) {
      clearArm();
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.isComposing) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) {
        if (lastEscAtRef.current) clearArm();
        return;
      }
      if (event.key !== 'Escape') {
        if (lastEscAtRef.current) clearArm();
        return;
      }
      // Pressing Escape while fullscreen exits browser fullscreen natively; do not arm Esc×2 task stop.
      if (stageRef.current && document.fullscreenElement === stageRef.current) {
        if (lastEscAtRef.current) clearArm();
        return;
      }
      const now = Date.now();
      const elapsed = now - lastEscAtRef.current;
      if (lastEscAtRef.current > 0 && elapsed < 80) {
        return;
      }
      if (lastEscAtRef.current > 0 && elapsed <= 1000) {
        event.preventDefault();
        clearArm();
        void stopTask();
        return;
      }
      lastEscAtRef.current = now;
      setEscArmed(true);
      if (escTimerRef.current !== undefined) window.clearTimeout(escTimerRef.current);
      escTimerRef.current = window.setTimeout(() => {
        clearArm();
      }, 1000);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      clearArm();
    };
  }, [busy, ended, liveSessionId, ownControl, privacyPaused, status?.available, stopTask]);

  const handleApprovalDecision = useCallback(async (decision: 'approve' | 'approve_session' | 'deny') => {
    const active = statusRef.current?.pendingApproval;
    if (!active) return;
    const signature = `${active.requestId}:${active.version}:${decision}`;
    if (approvalAttemptRef.current?.signature !== signature) {
      approvalAttemptRef.current = { signature, idempotencyKey: crypto.randomUUID() };
    }
    await resolveBrowserApprovalDecision(
      active.requestId,
      active.version,
      decision,
      approvalAttemptRef.current.idempotencyKey,
    );
    approvalAttemptRef.current = null;
    await refresh();
  }, [refresh, statusRef]);

  useEffect(() => {
    imeComposingRef.current = false;
    if (!ownControl) return;
    const focusIfAllowed = () => {
      if (document.activeElement !== addressInputRef.current) {
        imeInputRef.current?.focus({ preventScroll: true });
      }
    };
    focusIfAllowed();
    const raf = window.requestAnimationFrame(focusIfAllowed);
    const onWindowFocus = () => {
      if (document.activeElement === document.body || document.activeElement === null) {
        focusIfAllowed();
      }
    };
    window.addEventListener('focus', onWindowFocus);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [ownControl, status?.controlEpoch, status?.browserSessionId, vaultOrigin]);

  useEffect(() => {
    if (!editingAddress) {
      setAddressDraft(status?.url ?? '');
    }
  }, [editingAddress, status?.url, conversationId]);

  const focusStageInput = useCallback(() => {
    if (!statusRef.current?.ownControl) return;
    imeInputRef.current?.focus({ preventScroll: true });
  }, [statusRef]);

  const handleDirectKeyDown = useCallback((event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (!statusRef.current?.ownControl) return;
    if (imeComposingRef.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
    const mods = extractModifiers(event);
    const hasPrimaryModifier = event.ctrlKey || event.metaKey;
    const lowerKey = event.key.toLowerCase();

    // Let native paste fire `onPaste` so clipboard text transfers cleanly across devices.
    if (hasPrimaryModifier && !event.altKey && lowerKey === 'v') {
      return;
    }

    // Standard editing & navigation shortcuts (Cmd/Ctrl + A/C/X/Z/Y).
    if (hasPrimaryModifier && !event.altKey && REMOTE_EDIT_SHORTCUT_KEYS.has(lowerKey)) {
      event.preventDefault();
      void sendInput({ kind: 'key', key: lowerKey, modifiers: mods });
      return;
    }

    // Cmd/Ctrl + L focuses the editable address bar.
    if (hasPrimaryModifier && !event.altKey && lowerKey === 'l') {
      event.preventDefault();
      addressInputRef.current?.focus();
      addressInputRef.current?.select();
      return;
    }

    if (ALLOWED_SPECIAL_KEYS.has(event.key)) {
      event.preventDefault();
      void sendInput({
        kind: 'key',
        key: event.key,
        ...(mods.length ? { modifiers: mods } : {}),
      });
      return;
    }

    if (event.key === ' ' && !hasPrimaryModifier && !event.altKey) {
      event.preventDefault();
      void sendInput({ kind: 'key', key: 'Space' });
    }
  }, [sendInput, statusRef]);

  const canFullscreen = Boolean(frameUrl || showVideo) && !privacyPaused && typeof document !== 'undefined' && document.fullscreenEnabled !== false;
  const toggleFullscreen = () => {
    const host = stageRef.current;
    if (!host) return;
    if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
    else void host.requestFullscreen?.().catch(() => {});
  };

  const isMobileViewport = status?.viewport?.preset === 'mobile'
    || (status?.viewport ? status.viewport.width <= 500 && status.viewport.height > status.viewport.width : false);

  const compactUrl = useMemo(() => {
    if (!status?.url) return '';
    try {
      const parsed = new URL(status.url);
      const path = parsed.pathname === '/' ? '' : parsed.pathname;
      return `${parsed.host}${path}`.slice(0, 120);
    } catch {
      return status.url;
    }
  }, [status?.url]);
  const isSecure = Boolean(status?.url?.startsWith('https://'));

  // Position the invisible IME input directly over the focused remote field (or last click)
  // so OS Chinese/Japanese/Korean IME candidate windows anchor next to the actual field.
  const imeInputStyle = useMemo((): CSSProperties => {
    const el = showVideo ? media.videoRef.current : imgRef.current;
    const stage = stageRef.current;
    if (!el || !stage) {
      return { left: 16, top: 16, width: 1, height: 18 };
    }
    const stageRect = stage.getBoundingClientRect();
    const box = contentBox(el, lastNaturalSizeRef.current ?? status?.viewport ?? null);
    if (!box) return { left: 16, top: 16, width: 1, height: 18 };
    const anchorX = remoteFocus?.editable && remoteFocus.rect
      ? box.left - stageRect.left + remoteFocus.rect.x * box.drawW
      : lastClickPoint
        ? box.left - stageRect.left + lastClickPoint.x * box.drawW
        : 16;
    const anchorY = remoteFocus?.editable && remoteFocus.rect
      ? box.top - stageRect.top + (remoteFocus.rect.y + remoteFocus.rect.height) * box.drawH
      : lastClickPoint
        ? box.top - stageRect.top + lastClickPoint.y * box.drawH
        : 16;
    return {
      left: Math.max(4, Math.min(Math.max(4, stageRect.width - 12), Math.round(anchorX))),
      top: Math.max(4, Math.min(Math.max(4, stageRect.height - 24), Math.round(anchorY))),
      width: 2,
      height: 20,
    };
  }, [lastClickPoint, media.videoRef, remoteFocus, showVideo]);

  const handleAddressSubmit = () => {
    if (!ownControl) return;
    const targetUrl = resolveRemoteAddressUrl(addressDraft);
    setEditingAddress(false);
    if (!targetUrl) return;
    void sendInput({ kind: 'navigate', action: 'goto', url: targetUrl });
    focusStageInput();
  };

  const handleSurfacePointerDown = (el: HTMLImageElement | HTMLVideoElement | null, event: React.PointerEvent<HTMLElement>) => {
    if (!el) return;
    if (!ownControl) {
      if (canDirectTakeover && event.button === 0) {
        directTakeoverDownRef.current = { clientX: event.clientX, clientY: event.clientY };
      }
      return;
    }
    const coords = normalizedCoords(el, event.clientX, event.clientY, lastNaturalSizeRef.current ?? statusRef.current?.viewport ?? null);
    if (!coords) return;
    setLastClickPoint(coords);
    focusStageInput();
    draggingRef.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    const button = event.button === 2 ? 'right' : event.button === 1 ? 'middle' : 'left';
    // PointerEvent.detail is always 0 per spec, so synthesize double/triple click count from timing + proximity.
    const now = performance.now();
    const prevClick = lastClickTrackerRef.current;
    let clickCount: 1 | 2 | 3 = 1;
    if (
      prevClick
      && prevClick.button === event.button
      && now - prevClick.at <= 450
      && Math.hypot(event.clientX - prevClick.clientX, event.clientY - prevClick.clientY) <= 8
    ) {
      clickCount = prevClick.count >= 3 ? 3 : ((prevClick.count + 1) as 2 | 3);
    }
    lastClickTrackerRef.current = { at: now, clientX: event.clientX, clientY: event.clientY, button: event.button, count: clickCount };
    const mods = extractModifiers(event);
    void sendInput({
      kind: 'pointer',
      phase: 'down',
      ...coords,
      button,
      ...(clickCount > 1 ? { clickCount } : {}),
      ...(mods.length ? { modifiers: mods } : {}),
    });
  };

  const handleSurfacePointerMove = (el: HTMLImageElement | HTMLVideoElement | null, event: React.PointerEvent<HTMLElement>) => {
    if (!ownControl || !el) return;
    if (!draggingRef.current) {
      // Over HTTP fallback (e.g. Chrome extension), avoid spamming hover pointermove POSTs that clog clicks/typing.
      if (!media.isDataChannelOpen?.()) return;
      const now = performance.now();
      if (now - lastHoverSentAtRef.current < 40) return;
      lastHoverSentAtRef.current = now;
    }
    const coords = normalizedCoords(
      el,
      event.clientX,
      event.clientY,
      lastNaturalSizeRef.current ?? statusRef.current?.viewport ?? null,
      draggingRef.current,
    );
    if (!coords) return;
    void sendInput({ kind: 'pointer', phase: 'move', ...coords });
  };

  const handleSurfacePointerUp = (el: HTMLImageElement | HTMLVideoElement | null, event: React.PointerEvent<HTMLElement>) => {
    if (!el) return;
    if (!ownControl) {
      const down = directTakeoverDownRef.current;
      directTakeoverDownRef.current = null;
      if (down && canDirectTakeover && event.button === 0) {
        const moved = Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY);
        if (moved <= 12) {
          void changeControl('takeover');
        }
      } else if (canSuggestTakeoverHint && event.button === 0) {
        rageHint.recordCanvasClick();
      }
      return;
    }
    if (!draggingRef.current) return;
    draggingRef.current = false;
    focusStageInput();
    const coords = normalizedCoords(
      el,
      event.clientX,
      event.clientY,
      lastNaturalSizeRef.current ?? statusRef.current?.viewport ?? null,
      true,
    ) ?? { x: 0.5, y: 0.5 };
    const button = event.button === 2 ? 'right' : event.button === 1 ? 'middle' : 'left';
    const clickCount = lastClickTrackerRef.current?.count ?? 1;
    const mods = extractModifiers(event);
    void sendInput({
      kind: 'pointer',
      phase: 'up',
      ...coords,
      button,
      ...(clickCount > 1 ? { clickCount } : {}),
      ...(mods.length ? { modifiers: mods } : {}),
    });
  };

  // Attach a non-passive wheel listener so preventDefault() stops outer page scroll cleanly in React 19.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !ownControl) return;
    const onWheel = (event: WheelEvent) => {
      const surfaceEl = showVideo ? media.videoRef.current : imgRef.current;
      if (!surfaceEl) return;
      const coords = normalizedCoords(
        surfaceEl,
        event.clientX,
        event.clientY,
        lastNaturalSizeRef.current ?? statusRef.current?.viewport ?? null,
      );
      if (!coords) return;
      event.preventDefault();
      void sendInput({
        kind: 'wheel',
        ...coords,
        deltaX: normalizeWheelDelta(event.deltaX, event.deltaMode),
        deltaY: normalizeWheelDelta(event.deltaY, event.deltaMode),
      });
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [ownControl, showVideo, media.videoRef, sendInput, statusRef]);

  const transportBadge = useMemo(() => {
    if (ended || privacyPaused || (!showVideo && !frameUrl)) return null;
    if (showVideo) {
      if (media.telemetry.quality === 'reconnecting') {
        return { label: zh ? '重连中' : 'Reconnecting', tone: 'warn' as const, title: 'WebRTC reconnecting' };
      }
      if (media.telemetry.quality === 'low') {
        const detail = [
          media.telemetry.fps !== undefined ? `${media.telemetry.fps}fps` : '',
          media.telemetry.rttMs !== undefined ? `${media.telemetry.rttMs}ms` : '',
        ].filter(Boolean).join(' · ');
        return {
          label: zh ? '弱网' : 'Low',
          tone: 'warn' as const,
          title: detail ? `WebRTC (${detail})` : 'WebRTC low bandwidth',
        };
      }
      const detail = [
        media.telemetry.fps !== undefined ? `${media.telemetry.fps}fps` : '',
        media.telemetry.rttMs !== undefined ? `${media.telemetry.rttMs}ms` : '',
      ].filter(Boolean).join(' · ');
      return {
        label: zh ? '实时' : 'Live',
        tone: 'ok' as const,
        title: detail ? `WebRTC (${detail})` : 'WebRTC live',
      };
    }
    if (frameReconnecting) {
      return { label: zh ? '重连中' : 'Reconnecting', tone: 'warn' as const, title: 'Snapshot stream reconnecting' };
    }
    if (!showVideo && frameUrl && status?.webrtcAvailable) {
      return { label: zh ? '低频截图' : 'Snapshot', tone: 'warn' as const, title: zh ? '当前网络较慢，已切换为低频截图' : 'Snapshot preview' };
    }
    return null;
  }, [ended, frameReconnecting, frameUrl, media.telemetry.fps, media.telemetry.quality, media.telemetry.rttMs, privacyPaused, showVideo, status?.webrtcAvailable, zh]);

  const sessionTabs = status?.tabs ?? [];
  const { snapshots: tabSnapshots, captureActiveTab } = useBrowserTabSnapshots({
    tabs: sessionTabs,
    showVideo,
    videoRef: media.videoRef,
    imgRef,
    frameUrl,
    paused: privacyPaused || ended,
  });
  const focusedVaultHint = useMemo(() => {
    const focus = media.remoteFocus;
    if (!focus?.editable) return null;
    if (focus.autocomplete === 'one-time-code') return 'otp' as const;
    if (focus.inputType === 'password' || focus.autocomplete === 'current-password') return 'password' as const;
    if (focus.autocomplete === 'username' || focus.autocomplete === 'email' || focus.inputType === 'email') return 'username' as const;
    return null;
  }, [media.remoteFocus]);

  const activeTakeoverId = useBrowserInteractionStore((state) => state.activeTakeoverByConversation[conversationId]);
  const activeTakeover = useBrowserInteractionStore((state) => (activeTakeoverId ? state.takeoversById[activeTakeoverId] : undefined));
  const upsertTakeover = useBrowserInteractionStore((state) => state.upsertTakeover);

  const handleHandbackAndClose = useCallback(async () => {
    if (activeTakeover && (activeTakeover.phase === 'pending' || activeTakeover.phase === 'controlling' || activeTakeover.phase === 'in_progress')) {
      try {
        const res = await completeBrowserTakeover(activeTakeover.assistanceId, { conversationId, clientId });
        upsertTakeover(res.takeover);
        // `completeBrowserTakeover` already releases control and resumes the run on the Gateway.
        useRightWorkspaceStore.getState().setOpen(false, conversationId);
        return;
      } catch {
        // Fall through to legacy managed handback so the user is never stuck.
      }
      if (statusRef.current?.ownControl) {
        await changeControl('handback');
      }
      useRightWorkspaceStore.getState().setOpen(false, conversationId);
      return;
    }
    await changeControl('handback');
  }, [activeTakeover, changeControl, clientId, conversationId, statusRef, upsertTakeover]);

  const handleClosePanel = useCallback(() => {
    if (activeTakeover && activeTakeover.phase === 'controlling') {
      void dismissBrowserTakeover(activeTakeover.assistanceId, { conversationId, clientId })
        .then((res) => {
          if (res.takeover) upsertTakeover(res.takeover);
        })
        .catch(() => {});
    }
    useRightWorkspaceStore.getState().setOpen(false, conversationId);
  }, [activeTakeover, clientId, conversationId, upsertTakeover]);

  return (
    <section className="@container/preview flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-base">
      {/* Row 1: Unified Muse Action Header */}
      {!embedded ? (
        <MuseBrowserPanelHeader
          status={status}
          zh={zh}
          busy={busy}
          vaultSlot={ownControl && vaultOrigin && status && status.vaultAvailable ? (
            <ManagedBrowserVaultMenu
              conversationId={conversationId}
              clientId={clientId}
              epoch={status.controlEpoch}
              origin={vaultOrigin}
              zh={zh}
              focusedInputHint={focusedVaultHint}
            />
          ) : null}
          onTakeover={() => { void changeControl('takeover'); }}
          onHandback={() => { void handleHandbackAndClose(); }}
          onStop={() => { void stopTask(); }}
          takeoverNudgeCount={rageHint.pulseCount}
          takeoverHintVisible={rageHint.hintVisible}
          onDismissTakeoverHint={rageHint.dismissHint}
          onClose={handleClosePanel}
        />
      ) : null}

      {/* Row 2: Muse Multi-Tab Strip */}
      {!embedded && sessionTabs.length > 0 ? (
        <MuseBrowserTabStrip
          tabs={sessionTabs}
          zh={zh}
          ownControl={ownControl}
          tabSnapshots={tabSnapshots}
          agentActive={Boolean(
            !ended
            && !privacyPaused
            && !ownControl
            && status?.available
            && status.status === 'running'
            && !status.approvalPending
            && !status.takeoverPending,
          )}
          onSelectTab={(tabId) => {
            captureActiveTab();
            void sendInput({ kind: 'tab', action: 'activate', tabId });
          }}
          onCloseTab={(tabId) => {
            captureActiveTab();
            void sendInput({ kind: 'tab', action: 'close', tabId });
          }}
          onNewTab={() => {
            captureActiveTab();
            void sendInput({ kind: 'tab', action: 'create' });
          }}
        />
      ) : null}

      {/* Weak-network snapshot fallback notice with manual smooth-video recovery (Scenario 11) */}
      {!embedded && !ended && !privacyPaused && !showVideo && frameUrl && status?.webrtcAvailable && media.telemetry.transport === 'snapshot' ? (
        <div role="status" className="flex shrink-0 items-center justify-between gap-2 border-b border-edge-subtle bg-warning-soft px-3.5 py-1.5 text-xs text-warning-fg">
          <span>{zh ? '当前网络较慢，已切换为低频截图，任务仍在继续' : 'Slow network — showing low-FPS snapshots while the task continues'}</span>
          <button
            type="button"
            onClick={media.retryVideo}
            className="shrink-0 rounded-md px-2 py-0.5 text-xs font-medium text-warning-fg underline-offset-2 hover:bg-warning-solid/15 hover:underline"
          >
            {zh ? '切回流畅画面' : 'Resume smooth video'}
          </button>
        </div>
      ) : null}

      {/* Row 3: Compact Browser Navigation Chrome */}
      {!embedded ? (
        <form
          className="flex h-9 shrink-0 items-center gap-1 border-b border-edge-subtle bg-surface-base px-2 text-xs text-fg-muted"
          onSubmit={(event) => {
            event.preventDefault();
            handleAddressSubmit();
          }}
        >
          <button
            type="button"
            disabled={!ownControl}
            onClick={() => { void sendInput({ kind: 'navigate', action: 'back' }); focusStageInput(); }}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-surface-hover hover:text-fg disabled:opacity-35"
            aria-label={zh ? '后退' : 'Back'}
            title={zh ? '后退' : 'Back'}
          >
            <ArrowLeft className="size-3.5" aria-hidden />
          </button>
          <button
            type="button"
            disabled={!ownControl}
            onClick={() => { void sendInput({ kind: 'navigate', action: 'forward' }); focusStageInput(); }}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-surface-hover hover:text-fg disabled:opacity-35"
            aria-label={zh ? '前进' : 'Forward'}
            title={zh ? '前进' : 'Forward'}
          >
            <ArrowRight className="size-3.5" aria-hidden />
          </button>
          <button
            type="button"
            disabled={!ownControl}
            onClick={() => { void sendInput({ kind: 'navigate', action: 'reload' }); focusStageInput(); }}
            className="inline-flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-surface-hover hover:text-fg disabled:opacity-35"
            aria-label={zh ? '刷新' : 'Reload'}
            title={zh ? '刷新' : 'Reload'}
          >
            <RotateCw className="size-3.5" aria-hidden />
          </button>
          <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-full border border-edge-subtle bg-surface-inset px-2.5 focus-within:border-accent">
            {!ended
              && !privacyPaused
              && !ownControl
              && status?.available
              && status.status === 'running'
              && !status.approvalPending
              && !status.takeoverPending ? (
                <BrowserAgentRing />
              ) : isSecure ? (
                <Lock className="size-3 shrink-0 text-fg-subtle" aria-hidden />
              ) : (
                <Info className="size-3 shrink-0 text-fg-subtle" aria-hidden />
              )}
            {ownControl ? (
              <input
                ref={addressInputRef}
                type="text"
                aria-label={zh ? '输入网址' : 'Enter URL'}
                autoComplete="off"
                spellCheck={false}
                value={editingAddress ? addressDraft : (compactUrl || addressDraft)}
                onFocus={() => {
                  setEditingAddress(true);
                  if (status?.url) setAddressDraft(status.url);
                }}
                onBlur={() => setEditingAddress(false)}
                onChange={(event) => setAddressDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    setEditingAddress(false);
                    focusStageInput();
                  }
                }}
                placeholder={zh ? '输入网址并回车' : 'Enter a URL'}
                className="h-full min-w-0 flex-1 bg-transparent text-xs text-fg outline-none placeholder:text-fg-subtle"
              />
            ) : (
              <span className="truncate text-fg" title={status?.url || compactUrl}>
                {compactUrl || (zh ? '内置浏览器' : 'Built-in browser')}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {transportBadge ? (
              <span
                title={transportBadge.title}
                className={`inline-flex h-5 items-center rounded-full px-2 text-[10px] font-medium ${
                  transportBadge.tone === 'ok'
                    ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
                    : 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                }`}
              >
                {transportBadge.label}
              </span>
            ) : null}
            {ownControl && liveSessionId ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => { void setViewportPreset(isMobileViewport ? 'desktop' : 'mobile'); }}
                className="inline-flex size-7 items-center justify-center rounded-md hover:bg-surface-hover hover:text-fg disabled:opacity-50"
                aria-label={isMobileViewport ? (zh ? '切换桌面视口' : 'Switch to desktop viewport') : (zh ? '切换移动视口' : 'Switch to mobile viewport')}
                title={isMobileViewport ? (zh ? '切换桌面视口' : 'Switch to desktop viewport') : (zh ? '切换移动视口' : 'Switch to mobile viewport')}
              >
                {isMobileViewport ? <Monitor className="size-3.5" aria-hidden /> : <Smartphone className="size-3.5" aria-hidden />}
              </button>
            ) : null}
            {status?.driver === 'extension' && !ended ? (
              <button
                type="button"
                onClick={() => { void focusChromeExtensionTab(conversationId).catch(() => {}); }}
                className="inline-flex size-7 items-center justify-center rounded-md hover:bg-surface-hover hover:text-fg"
                aria-label={zh ? '跳转到 Chrome' : 'Jump to Chrome'}
                title={zh ? '跳转到 Chrome' : 'Jump to Chrome'}
              >
                <ExternalLink className="size-3.5" aria-hidden />
              </button>
            ) : status?.nativeWindowAvailable && !ended ? (
              <button
                type="button"
                onClick={() => {
                  const anchorBounds = typeof window !== 'undefined' && window.outerWidth > 0 && window.outerHeight > 0
                    ? { x: window.screenX, y: window.screenY, width: window.outerWidth, height: window.outerHeight }
                    : undefined;
                  void focusManagedBrowserWindow(conversationId, anchorBounds).catch(() => {});
                }}
                className="inline-flex size-7 items-center justify-center rounded-md hover:bg-surface-hover hover:text-fg"
                aria-label={zh ? '在 Chrome 窗口中操作' : 'Open Chrome window'}
                title={zh ? '在 Chrome 窗口中操作' : 'Open Chrome window'}
              >
                <ExternalLink className="size-3.5" aria-hidden />
              </button>
            ) : null}
            {canFullscreen ? (
              <button
                type="button"
                onClick={toggleFullscreen}
                className="inline-flex size-7 items-center justify-center rounded-md hover:bg-surface-hover hover:text-fg"
                aria-label={zh ? '全屏查看' : 'Fullscreen'}
                title={zh ? '全屏查看' : 'Fullscreen'}
              >
                <Maximize2 className="size-3.5" aria-hidden />
              </button>
            ) : null}
          </div>
        </form>
      ) : null}

      {!embedded && error ? <div role="alert" className="border-b border-edge bg-rose-500/5 px-3.5 py-1.5 text-xs text-rose-500">{error}</div> : null}

      {/* Full-height interactive browser viewport */}
      <div
        ref={stageRef}
        data-managed-browser-stage
        onMouseDown={(event) => {
          if (!ownControl) return;
          const target = event.target as HTMLElement | null;
          if (target?.closest('button, input, textarea, select, a, [role="dialog"]')) return;
          event.preventDefault();
          focusStageInput();
        }}
        className="group/stage relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden bg-surface-base outline-none"
      >
        {ownControl ? (
          <input
            ref={imeInputRef}
            type="text"
            aria-label={zh ? '远程浏览器键盘输入' : 'Remote browser keyboard input'}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            style={imeInputStyle}
            className="pointer-events-none absolute z-10 border-0 bg-transparent p-0 text-transparent caret-transparent opacity-0 outline-none"
            onBlur={(event) => {
              imeComposingRef.current = false;
              event.currentTarget.value = '';
            }}
            onCompositionStart={() => { imeComposingRef.current = true; }}
            onCompositionEnd={(event) => {
              imeComposingRef.current = false;
              const committed = event.currentTarget.value;
              event.currentTarget.value = '';
              if (committed) void sendInput({ kind: 'text', text: committed.slice(0, 1024) });
            }}
            onChange={(event) => {
              if (imeComposingRef.current || (event.nativeEvent as InputEvent | undefined)?.isComposing) return;
              const value = event.currentTarget.value;
              event.currentTarget.value = '';
              if (value) void sendInput({ kind: 'text', text: value.slice(0, 1024) });
            }}
            onKeyDown={handleDirectKeyDown}
            onPaste={(event) => {
              const text = event.clipboardData.getData('text/plain');
              if (!text) return;
              event.preventDefault();
              void sendInput({ kind: 'text', text: text.slice(0, 1024) });
            }}
          />
        ) : null}
        <video
          ref={media.videoRef}
          muted
          playsInline
          autoPlay
          aria-hidden={!showVideo || privacyPaused}
          aria-label={zh ? '托管浏览器实时画面' : 'Managed browser live view'}
          data-managed-browser-frame={showVideo && !privacyPaused ? 'video' : undefined}
          onMouseDown={(event) => {
            if (!ownControl) return;
            // Prevent mousedown from stealing focus away from `imeInputRef`.
            event.preventDefault();
            focusStageInput();
          }}
          onContextMenu={(event) => {
            if (ownControl) event.preventDefault();
          }}
          onPointerDown={(event) => {
            if (showVideo) handleSurfacePointerDown(media.videoRef.current, event);
          }}
          onPointerMove={(event) => {
            if (showVideo) handleSurfacePointerMove(media.videoRef.current, event);
          }}
          onPointerUp={(event) => {
            if (showVideo) handleSurfacePointerUp(media.videoRef.current, event);
          }}
          onPointerCancel={() => {
            if (!ownControl || !showVideo || !draggingRef.current) return;
            draggingRef.current = false;
            void sendInput({ kind: 'pointer', phase: 'cancel', x: 0.5, y: 0.5 });
          }}
          className={showVideo && !privacyPaused
            ? `min-h-0 h-full w-full flex-1 select-none object-contain ${ownControl ? 'cursor-default' : canDirectTakeover ? 'cursor-pointer' : ''}`
            : privacyPaused ? 'hidden' : 'pointer-events-none absolute inset-0 h-full w-full opacity-0'}
        />
        {privacyPaused ? (
          <div role="status" className="mx-auto flex max-w-sm flex-col items-center gap-2 p-6 text-center text-sm text-fg-muted">
            <ShieldAlert className="size-6 text-fg-muted" aria-hidden />
            <p>{zh ? `${status?.controlOwner || '另一台设备'} 正在接管操作，画面已暂停以保护隐私。` : `${status?.controlOwner || 'Another device'} is controlling this browser. Live view is paused for privacy.`}</p>
          </div>
        ) : ended ? (
          <div role="status" className="mx-auto flex max-w-sm flex-col items-center gap-3 p-6 text-center text-sm text-fg-muted">
            <p>{status?.stopped ? (zh ? '浏览器任务已停止。' : 'Browser task stopped.')
              : (zh ? '托管浏览器会话已结束。' : 'The managed browser session has ended.')}</p>
          </div>
        ) : showVideo ? null : frameUrl ? (
          <img
            ref={imgRef}
            data-managed-browser-frame="snapshot"
            src={frameUrl}
            alt={zh ? '托管浏览器实时画面' : 'Managed browser live view'}
            draggable={false}
            onMouseDown={(event) => {
              if (!ownControl) return;
              event.preventDefault();
              focusStageInput();
            }}
            onContextMenu={(event) => {
              if (ownControl) event.preventDefault();
            }}
            onLoad={() => measureStageBox()}
            onPointerDown={(event) => handleSurfacePointerDown(imgRef.current, event)}
            onPointerMove={(event) => handleSurfacePointerMove(imgRef.current, event)}
            onPointerUp={(event) => handleSurfacePointerUp(imgRef.current, event)}
            onPointerCancel={() => {
              directTakeoverDownRef.current = null;
              if (!ownControl || !draggingRef.current) return;
              draggingRef.current = false;
              void sendInput({ kind: 'pointer', phase: 'cancel', x: 0.5, y: 0.5 });
            }}
            className={`min-h-0 h-full w-full flex-1 select-none object-contain ${ownControl ? 'cursor-default' : canDirectTakeover ? 'cursor-pointer' : ''}`}
          />
        ) : (
          <div role="status" className="mx-auto flex w-full max-w-md flex-col items-center gap-4 p-5 text-center">
            <Skeleton className="aspect-video w-full rounded-lg" />
            <p className="text-sm text-fg-muted">{zh ? '正在连接浏览器' : 'Connecting to browser'}</p>
          </div>
        )}
        {!privacyPaused && !ended ? (
          <ManagedBrowserOverlay
            box={stageBox}
            overlay={activeOverlay}
            statusPhase={status?.status}
            ownControl={ownControl}
            requestingControl={Boolean(status?.takeoverPending)}
            pointerTargetRef={stageRef}
            hasFrame={showVideo || hasFrame}
            hasInPageOverlay={hasInPageOverlay}
            pendingApproval={pendingApproval}
            zh={zh}
            escArmed={escArmed}
            canDirectTakeover={canDirectTakeover}
            isFullscreen={isFullscreen}
            busy={busy}
            onApproveDecision={handleApprovalDecision}
            onTakeover={() => { void changeControl('takeover'); }}
            onHandback={() => { void handleHandbackAndClose(); }}
            onStop={() => { void stopTask(); }}
            onExitFullscreen={toggleFullscreen}
          />
        ) : null}
      </div>
    </section>
  );
}
