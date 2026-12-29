import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { ManagedBrowserTabSummary } from '@xopcai/browser-control-contract';

export const TAB_CLOSE_WIDTH_LOCK_MS = 350;
export const TAB_HOVER_PREVIEW_DELAY_MS = 400;
const TAB_MIN_WIDTH_PX = 84;
const TAB_MAX_WIDTH_PX = 192;
const TAB_GAP_PX = 4;
const NEW_TAB_BUTTON_RESERVE_PX = 36;
const TAB_SNAPSHOT_MAX_WIDTH_PX = 360;
const TAB_SNAPSHOT_JPEG_QUALITY = 0.72;
const TAB_SNAPSHOT_SETTLE_DELAY_MS = 500;
const TAB_SNAPSHOT_REFRESH_INTERVAL_MS = 4_000;

/**
 * Captures a compact JPEG thumbnail from an active WebRTC `<video>` element using
 * an offscreen canvas. Returns null when video dimensions are unavailable or
 * canvas serialization is unsupported/blocked.
 */
export function captureVideoTabSnapshot(
  video: HTMLVideoElement | null,
  canvas?: HTMLCanvasElement | null,
): string | null {
  if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
    return null;
  }
  if (typeof document === 'undefined') return null;

  const targetCanvas = canvas ?? document.createElement('canvas');
  const scale = Math.min(1, TAB_SNAPSHOT_MAX_WIDTH_PX / video.videoWidth);
  const width = Math.max(1, Math.round(video.videoWidth * scale));
  const height = Math.max(1, Math.round(video.videoHeight * scale));
  if (targetCanvas.width !== width) targetCanvas.width = width;
  if (targetCanvas.height !== height) targetCanvas.height = height;

  const ctx = targetCanvas.getContext('2d');
  if (!ctx) return null;

  try {
    ctx.drawImage(video, 0, 0, width, height);
    const dataUrl = targetCanvas.toDataURL('image/jpeg', TAB_SNAPSHOT_JPEG_QUALITY);
    return dataUrl && dataUrl.startsWith('data:image/') ? dataUrl : null;
  } catch {
    return null;
  }
}

/**
 * Captures a compact self-contained JPEG thumbnail from a decoded snapshot `<img>` element
 * so inactive tab previews never depend on ephemeral `blob:` URLs that get revoked on frame swaps.
 */
export function captureImageTabSnapshot(
  img: HTMLImageElement | null,
  canvas?: HTMLCanvasElement | null,
): string | null {
  if (!img || !img.complete || img.naturalWidth <= 0 || img.naturalHeight <= 0) {
    return null;
  }
  if (typeof document === 'undefined') return null;

  const targetCanvas = canvas ?? document.createElement('canvas');
  const scale = Math.min(1, TAB_SNAPSHOT_MAX_WIDTH_PX / img.naturalWidth);
  const width = Math.max(1, Math.round(img.naturalWidth * scale));
  const height = Math.max(1, Math.round(img.naturalHeight * scale));
  if (targetCanvas.width !== width) targetCanvas.width = width;
  if (targetCanvas.height !== height) targetCanvas.height = height;

  const ctx = targetCanvas.getContext('2d');
  if (!ctx) return null;

  try {
    ctx.drawImage(img, 0, 0, width, height);
    const dataUrl = targetCanvas.toDataURL('image/jpeg', TAB_SNAPSHOT_JPEG_QUALITY);
    return dataUrl && dataUrl.startsWith('data:image/') ? dataUrl : null;
  } catch {
    return null;
  }
}

/**
 * Maintains per-tab preview thumbnails across both WebRTC `<video>` streams and
 * snapshot-image fallback streams, pruning closed tabs automatically.
 */
export function useBrowserTabSnapshots({
  tabs,
  showVideo,
  videoRef,
  imgRef,
  frameUrl,
  paused = false,
}: {
  tabs: readonly ManagedBrowserTabSummary[];
  showVideo: boolean;
  videoRef: RefObject<HTMLVideoElement | null>;
  imgRef?: RefObject<HTMLImageElement | null>;
  frameUrl: string | null;
  paused?: boolean;
}) {
  const activeTabId = tabs.find((tab) => tab.active)?.id;
  const [snapshots, setSnapshots] = useState<Record<string, string>>({});
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const captureActiveTab = useCallback((explicitTabId?: string) => {
    const tabId = explicitTabId ?? activeTabId;
    if (!tabId || paused) return;

    if (!canvasRef.current && typeof document !== 'undefined') {
      canvasRef.current = document.createElement('canvas');
    }

    if (showVideo) {
      const captured = captureVideoTabSnapshot(videoRef.current, canvasRef.current);
      if (captured) {
        setSnapshots((prev) => (prev[tabId] === captured ? prev : { ...prev, [tabId]: captured }));
      }
      return;
    }

    const capturedImg = captureImageTabSnapshot(imgRef?.current ?? null, canvasRef.current);
    if (capturedImg) {
      setSnapshots((prev) => (prev[tabId] === capturedImg ? prev : { ...prev, [tabId]: capturedImg }));
      return;
    }
    if (frameUrl && !frameUrl.startsWith('blob:')) {
      setSnapshots((prev) => (prev[tabId] === frameUrl ? prev : { ...prev, [tabId]: frameUrl }));
    }
  }, [activeTabId, frameUrl, imgRef, paused, showVideo, videoRef]);

  // Snapshot fallback mode: capture a durable data-URL thumbnail once the snapshot <img> decodes.
  useEffect(() => {
    if (showVideo || paused || !activeTabId || !frameUrl) return;
    if (!frameUrl.startsWith('blob:')) {
      setSnapshots((prev) => (prev[activeTabId] === frameUrl ? prev : { ...prev, [activeTabId]: frameUrl }));
      return;
    }
    const img = imgRef?.current;
    if (!img) return;
    const syncFromImg = () => captureActiveTab(activeTabId);
    if (img.complete && img.naturalWidth > 0) {
      syncFromImg();
      return;
    }
    img.addEventListener('load', syncFromImg, { once: true });
    return () => img.removeEventListener('load', syncFromImg);
  }, [activeTabId, captureActiveTab, frameUrl, imgRef, paused, showVideo]);

  // WebRTC mode: capture after active tab settles and refresh periodically so
  // hovering inactive tabs shows an up-to-date frame even without manual clicks.
  useEffect(() => {
    if (!showVideo || paused || !activeTabId) return;
    const settleTimer = window.setTimeout(() => captureActiveTab(activeTabId), TAB_SNAPSHOT_SETTLE_DELAY_MS);
    const interval = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      captureActiveTab(activeTabId);
    }, TAB_SNAPSHOT_REFRESH_INTERVAL_MS);
    return () => {
      window.clearTimeout(settleTimer);
      window.clearInterval(interval);
    };
  }, [activeTabId, captureActiveTab, paused, showVideo]);

  // Prune snapshots for closed tabs so memory stays bounded.
  useEffect(() => {
    const validIds = new Set(tabs.map((tab) => tab.id));
    setSnapshots((prev) => {
      let changed = false;
      const next: Record<string, string> = {};
      for (const [id, url] of Object.entries(prev)) {
        if (validIds.has(id)) {
          next[id] = url;
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [tabs]);

  return { snapshots, captureActiveTab };
}

export interface TabPreviewAnchor {
  tabId: string;
  left: number;
  bottom: number;
  width: number;
}

/**
 * Coordinates two tactile browser-tab strip behaviors:
 * 1. **350ms rapid-close width lock**: when closing a tab via pointer, locks remaining tab
 *    widths for 350ms (or until pointer leaves the strip) so the next tab's close button
 *    slides directly underneath the stationary cursor.
 * 2. **400ms inactive-tab hover preview**: opens a lightweight floating preview card
 *    (title, host, optional cached frame thumbnail) after dwelling 400ms on an inactive tab.
 */
export function useBrowserTabStripMotion({
  tabs,
  canCreateTab,
  onCloseTab,
}: {
  tabs: readonly ManagedBrowserTabSummary[];
  canCreateTab: boolean;
  onCloseTab: (tabId: string) => void;
}) {
  const stripRef = useRef<HTMLDivElement | null>(null);
  const [stripWidth, setStripWidth] = useState(0);
  const [lockedWidth, setLockedWidth] = useState<number | null>(null);
  const [previewAnchor, setPreviewAnchor] = useState<TabPreviewAnchor | null>(null);

  const lockTimerRef = useRef<number | undefined>(undefined);
  const previewTimerRef = useRef<number | undefined>(undefined);

  const clearLock = useCallback(() => {
    if (lockTimerRef.current !== undefined) {
      window.clearTimeout(lockTimerRef.current);
      lockTimerRef.current = undefined;
    }
    setLockedWidth(null);
  }, []);

  const clearPreview = useCallback(() => {
    if (previewTimerRef.current !== undefined) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = undefined;
    }
    setPreviewAnchor(null);
  }, []);

  const hasTabs = tabs.length > 0;
  useLayoutEffect(() => {
    if (!hasTabs) return;
    const el = stripRef.current;
    if (!el) return;
    const sync = () => {
      const next = Math.floor(el.clientWidth);
      if (next > 0) setStripWidth(next);
    };
    sync();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasTabs]);

  useEffect(() => {
    if (!previewAnchor) return;
    const el = stripRef.current;
    const onInvalidate = () => clearPreview();
    el?.addEventListener('scroll', onInvalidate, { passive: true });
    window.addEventListener('resize', onInvalidate, { passive: true });
    return () => {
      el?.removeEventListener('scroll', onInvalidate);
      window.removeEventListener('resize', onInvalidate);
    };
  }, [clearPreview, previewAnchor]);

  useEffect(() => () => {
    clearLock();
    clearPreview();
  }, [clearLock, clearPreview]);

  // Dismiss hover preview if the hovered tab disappeared or became active.
  useEffect(() => {
    if (!previewAnchor) return;
    const hovered = tabs.find((tab) => tab.id === previewAnchor.tabId);
    if (!hovered || hovered.active) {
      setPreviewAnchor(null);
    }
  }, [previewAnchor, tabs]);

  const naturalTabWidth = (() => {
    if (stripWidth <= 0 || tabs.length === 0) return TAB_MAX_WIDTH_PX;
    const reserve = 16 + (canCreateTab ? NEW_TAB_BUTTON_RESERVE_PX : 0) + Math.max(0, tabs.length - 1) * TAB_GAP_PX;
    const available = Math.max(TAB_MIN_WIDTH_PX, stripWidth - reserve);
    return Math.max(TAB_MIN_WIDTH_PX, Math.min(TAB_MAX_WIDTH_PX, Math.floor(available / tabs.length)));
  })();

  const effectiveTabWidth = lockedWidth !== null
    ? Math.min(lockedWidth, naturalTabWidth)
    : naturalTabWidth;

  const handleCloseWithLock = useCallback(
    (tabId: string, fromPointer: boolean) => {
      clearPreview();
      if (fromPointer && tabs.length > 1) {
        const currentWidth = lockedWidth ?? naturalTabWidth;
        const closingIndex = tabs.findIndex((t) => t.id === tabId);
        // Lock width when there is a following tab that will slide left into the cursor.
        if (closingIndex >= 0 && closingIndex < tabs.length - 1) {
          setLockedWidth(currentWidth);
          if (lockTimerRef.current !== undefined) window.clearTimeout(lockTimerRef.current);
          lockTimerRef.current = window.setTimeout(() => {
            lockTimerRef.current = undefined;
            setLockedWidth(null);
          }, TAB_CLOSE_WIDTH_LOCK_MS);
        } else {
          clearLock();
        }
      } else {
        clearLock();
      }
      onCloseTab(tabId);
    },
    [clearLock, clearPreview, lockedWidth, naturalTabWidth, onCloseTab, tabs],
  );

  const handleTabPointerEnter = useCallback(
    (tab: ManagedBrowserTabSummary, element: HTMLElement, pointerType: string) => {
      if (pointerType === 'touch' || tab.active) {
        clearPreview();
        return;
      }
      if (previewTimerRef.current !== undefined) {
        window.clearTimeout(previewTimerRef.current);
      }
      const delay = previewAnchor ? 80 : TAB_HOVER_PREVIEW_DELAY_MS;
      previewTimerRef.current = window.setTimeout(() => {
        previewTimerRef.current = undefined;
        const rect = element.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        setPreviewAnchor({
          tabId: tab.id,
          left: Math.round(rect.left),
          bottom: Math.round(rect.bottom + 6),
          width: Math.round(rect.width),
        });
      }, delay);
    },
    [clearPreview, previewAnchor],
  );

  const handleStripPointerLeave = useCallback(() => {
    clearLock();
    clearPreview();
  }, [clearLock, clearPreview]);

  return {
    stripRef,
    tabWidth: stripWidth > 0 ? effectiveTabWidth : undefined,
    widthLocked: lockedWidth !== null,
    previewAnchor,
    handleCloseWithLock,
    handleTabPointerEnter,
    handleTabPointerLeave: clearPreview,
    handleStripPointerLeave,
    clearPreview,
  };
}
