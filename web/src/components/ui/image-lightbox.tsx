import * as Dialog from '@radix-ui/react-dialog';
import { ChevronLeft, ChevronRight, Download, Maximize, Minus, Plus, X } from 'lucide-react';
import { motion } from 'motion/react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from 'react';

import { Skeleton } from '@/components/ui/skeleton';
import { messages } from '@/i18n/messages';
import { cn } from '@/lib/cn';
import { UI_SPRING } from '@/lib/motion';
import { useLocaleStore } from '@/stores/locale-store';

export type LightboxImage = {
  src: string;
  alt?: string;
  load?: () => Promise<Blob>;
};

type ImageLightboxContextValue = {
  openImage: (src: string, alt?: string) => void;
  openGallery: (images: LightboxImage[], startIndex?: number) => void;
};

const MIN_ZOOM = 1;
const MAX_ZOOM = 6;
const DOUBLE_TAP_ZOOM = 2;
const DOUBLE_TAP_WINDOW_MS = 280;
const DOUBLE_TAP_SLOP_PX = 24;
const SWIPE_DISMISS_THRESHOLD_PX = 110;
const SWIPE_SLOP_PX = 10;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function pointerDistance(
  a: { x: number; y: number },
  b: { x: number; y: number },
): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

const ImageLightboxContext = createContext<ImageLightboxContextValue | null>(null);

export function useImageLightbox(): ImageLightboxContextValue {
  const ctx = useContext(ImageLightboxContext);
  if (!ctx) {
    return { openImage: () => {}, openGallery: () => {} };
  }
  return ctx;
}

export type ImageLightboxProviderProps = {
  children: ReactNode;
  closeLabel?: string;
  interactive?: boolean;
};

export function ImageLightboxProvider({ children, closeLabel = 'Close', interactive = false }: ImageLightboxProviderProps) {
  const parent = useContext(ImageLightboxContext);
  if (parent) return <>{children}</>;
  return <ImageLightboxProviderRoot closeLabel={closeLabel} interactive={interactive}>{children}</ImageLightboxProviderRoot>;
}

function ImageLightboxProviderRoot({ children, closeLabel = 'Close', interactive = false }: ImageLightboxProviderProps) {
  const labels = messages(useLocaleStore(s => s.language)).chat;
  const [zoom, setZoom] = useState(MIN_ZOOM);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [dismissY, setDismissY] = useState(0);
  const [isGestureActive, setIsGestureActive] = useState(false);
  const [downloadFailed, setDownloadFailed] = useState(false);
  const [downloading, setDownloading] = useState(false);

  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null);
  const zoomRef = useRef(MIN_ZOOM);
  const offsetRef = useRef({ x: 0, y: 0 });
  const pointersRef = useRef(new Map<number, { x: number; y: number; target: HTMLElement }>());
  const pinchStartRef = useRef<{ distance: number; zoom: number } | null>(null);
  const panStartRef = useRef<{ id: number; x: number; y: number; ox: number; oy: number } | null>(null);
  const dismissSwipeRef = useRef<{ id: number; startX: number; startY: number; active: boolean; startedOnBackdrop: boolean } | null>(null);
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const generation = useRef(0);
  const opener = useRef<HTMLElement | null>(null);
  const [gallery, setGallery] = useState<{ images: LightboxImage[]; index: number } | null>(null);
  const [resolvedBlob, setResolvedBlob] = useState<{ key: string; url: string } | null>(null);
  const image = gallery ? gallery.images[gallery.index] ?? null : null;
  const hasGallery = (gallery?.images.length ?? 0) > 1;
  const activeKey = gallery && image ? `${gallery.index}:${image.src}` : '';

  useEffect(() => {
    if (!image?.load) {
      setResolvedBlob(null);
      return;
    }
    let active = true;
    let url: string | undefined;
    void image.load().then((blob) => {
      if (!active) return;
      url = URL.createObjectURL(blob);
      setResolvedBlob({ key: activeKey, url });
    }).catch(() => {
      if (active) setResolvedBlob(null);
    });
    return () => {
      active = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [activeKey, image]);

  const activeSrc = image
    ? image.load
      ? (resolvedBlob?.key === activeKey ? resolvedBlob.url : undefined)
      : image.src
    : undefined;

  const updateZoom = useCallback((nextZoom: number) => {
    const clamped = clamp(nextZoom, MIN_ZOOM, MAX_ZOOM);
    zoomRef.current = clamped;
    setZoom(clamped);
    if (clamped === MIN_ZOOM) {
      offsetRef.current = { x: 0, y: 0 };
      setOffset({ x: 0, y: 0 });
    }
  }, []);

  const clearPointers = useCallback(() => {
    const entries = Array.from(pointersRef.current.entries());
    pointersRef.current.clear();
    pinchStartRef.current = null;
    panStartRef.current = null;
    dismissSwipeRef.current = null;
    setIsGestureActive(false);
    setDismissY(0);

    for (const [pointerId, pointer] of entries) {
      try {
        if (pointer.target.hasPointerCapture(pointerId)) {
          pointer.target.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore release errors on detached elements.
      }
    }
  }, []);

  const closeLightbox = useCallback(() => {
    generation.current++;
    clearPointers();
    setGallery(null);
  }, [clearPointers]);

  const resetViewState = useCallback(() => {
    generation.current++;
    clearPointers();
    zoomRef.current = MIN_ZOOM;
    offsetRef.current = { x: 0, y: 0 };
    lastTapRef.current = null;
    setZoom(MIN_ZOOM);
    setOffset({ x: 0, y: 0 });
    setDismissY(0);
    setDownloadFailed(false);
    setDownloading(false);
  }, [clearPointers]);

  const openGallery = useCallback((images: LightboxImage[], startIndex = 0) => {
    if (!images.length) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    resetViewState();
    const safeIndex = ((startIndex % images.length) + images.length) % images.length;
    setGallery({ images, index: safeIndex });
  }, [resetViewState]);

  const openImage = useCallback((src: string, alt?: string) => {
    openGallery([{ src, alt }], 0);
  }, [openGallery]);

  const navigateGallery = useCallback((direction: -1 | 1) => {
    resetViewState();
    setGallery((prev) => {
      if (!prev || prev.images.length < 2) return prev;
      const nextIndex = (prev.index + direction + prev.images.length) % prev.images.length;
      return { ...prev, index: nextIndex };
    });
  }, [resetViewState]);

  useEffect(() => {
    if (!hasGallery) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        navigateGallery(1);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        navigateGallery(-1);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [hasGallery, navigateGallery]);

  useEffect(() => {
    if (!image) return;
    window.addEventListener('blur', clearPointers);
    return () => {
      window.removeEventListener('blur', clearPointers);
      clearPointers();
    };
  }, [clearPointers, image]);

  useEffect(() => {
    if (!image || !interactive || !stageEl) return;

    const handleWheel = (event: globalThis.WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey && zoomRef.current === MIN_ZOOM) return;
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
      updateZoom(zoomRef.current * factor);
    };

    stageEl.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      stageEl.removeEventListener('wheel', handleWheel);
    };
  }, [image, interactive, stageEl, updateZoom]);

  const handleStagePointerDown = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    const target = event.currentTarget;
    const startedOnBackdrop = event.target === target;
    pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY, target });
    try {
      target.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic pointer events in tests may not support capture.
    }

    if (interactive && pointersRef.current.size === 2) {
      const [first, second] = Array.from(pointersRef.current.values());
      const dist = pointerDistance(first, second);
      if (dist > 0) {
        pinchStartRef.current = { distance: dist, zoom: zoomRef.current };
        panStartRef.current = null;
        dismissSwipeRef.current = null;
        lastTapRef.current = null;
        setDismissY(0);
        setIsGestureActive(true);
      }
      return;
    }

    if (pointersRef.current.size === 1) {
      if (interactive && zoomRef.current > MIN_ZOOM) {
        panStartRef.current = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          ox: offsetRef.current.x,
          oy: offsetRef.current.y,
        };
        setIsGestureActive(true);
      } else {
        dismissSwipeRef.current = {
          id: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          active: false,
          startedOnBackdrop,
        };
      }
    }
  }, [interactive]);

  const handleStagePointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const tracked = pointersRef.current.get(event.pointerId);
    if (!tracked) return;
    tracked.x = event.clientX;
    tracked.y = event.clientY;

    // Multi-touch pinch-to-zoom.
    if (interactive && pointersRef.current.size === 2 && pinchStartRef.current) {
      const [first, second] = Array.from(pointersRef.current.values());
      const dist = pointerDistance(first, second);
      if (dist > 0 && pinchStartRef.current.distance > 0) {
        const scale = dist / pinchStartRef.current.distance;
        updateZoom(pinchStartRef.current.zoom * scale);
      }
      return;
    }

    // Pan when zoomed in.
    const pan = panStartRef.current;
    if (pan && pan.id === event.pointerId) {
      const next = { x: pan.ox + event.clientX - pan.x, y: pan.oy + event.clientY - pan.y };
      offsetRef.current = next;
      setOffset(next);
      return;
    }

    // Vertical swipe-down-to-dismiss at 1x zoom.
    const swipe = dismissSwipeRef.current;
    if (swipe && swipe.id === event.pointerId && zoomRef.current === MIN_ZOOM) {
      const dx = Math.abs(event.clientX - swipe.startX);
      const dy = event.clientY - swipe.startY;
      if (!swipe.active) {
        if (dy > SWIPE_SLOP_PX && dy > dx * 1.25) {
          swipe.active = true;
          lastTapRef.current = null;
          setIsGestureActive(true);
        } else if (dx > SWIPE_SLOP_PX) {
          dismissSwipeRef.current = null;
          return;
        }
      }
      if (swipe.active) {
        setDismissY(Math.max(0, dy));
      }
    }
  }, [interactive, updateZoom]);

  const handleStagePointerUp = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const tracked = pointersRef.current.get(event.pointerId);
    if (tracked) {
      try {
        if (tracked.target.hasPointerCapture(event.pointerId)) {
          tracked.target.releasePointerCapture(event.pointerId);
        }
      } catch {
        // Ignore release errors.
      }
      pointersRef.current.delete(event.pointerId);
    }

    const wasPinching = pinchStartRef.current !== null;
    if (pointersRef.current.size < 2) {
      pinchStartRef.current = null;
    }

    // Hand off seamlessly from pinch to single-finger pan when one finger stays down while zoomed.
    if (wasPinching && interactive && pointersRef.current.size === 1 && zoomRef.current > MIN_ZOOM) {
      const [remainingId, remaining] = Array.from(pointersRef.current.entries())[0];
      panStartRef.current = {
        id: remainingId,
        x: remaining.x,
        y: remaining.y,
        ox: offsetRef.current.x,
        oy: offsetRef.current.y,
      };
      return;
    }

    const swipe = dismissSwipeRef.current;
    if (swipe && swipe.id === event.pointerId) {
      const dy = event.clientY - swipe.startY;
      const dx = Math.abs(event.clientX - swipe.startX);
      const wasSwiping = swipe.active;
      const startedOnBackdrop = swipe.startedOnBackdrop;
      dismissSwipeRef.current = null;
      setIsGestureActive(false);

      if (wasSwiping) {
        if (dy >= SWIPE_DISMISS_THRESHOLD_PX) {
          closeLightbox();
          return;
        }
        setDismissY(0);
        return;
      }

      // Tapping empty stage outside the image closes the lightbox cleanly.
      if (Math.hypot(dx, dy) < SWIPE_SLOP_PX && startedOnBackdrop && zoomRef.current === MIN_ZOOM) {
        closeLightbox();
        return;
      }

      // Double-tap on the image toggles 1x / 2x zoom.
      if (interactive && Math.hypot(dx, dy) < SWIPE_SLOP_PX) {
        const now = Date.now();
        const prev = lastTapRef.current;
        if (
          prev &&
          now - prev.time <= DOUBLE_TAP_WINDOW_MS &&
          Math.hypot(event.clientX - prev.x, event.clientY - prev.y) <= DOUBLE_TAP_SLOP_PX
        ) {
          lastTapRef.current = null;
          updateZoom(zoomRef.current > MIN_ZOOM ? MIN_ZOOM : DOUBLE_TAP_ZOOM);
        } else {
          lastTapRef.current = { time: now, x: event.clientX, y: event.clientY };
        }
      }
      return;
    }

    if (panStartRef.current?.id === event.pointerId) {
      const pan = panStartRef.current;
      const moveDist = Math.hypot(event.clientX - pan.x, event.clientY - pan.y);
      panStartRef.current = null;
      setIsGestureActive(false);

      if (interactive && moveDist < SWIPE_SLOP_PX) {
        const now = Date.now();
        const prev = lastTapRef.current;
        if (
          prev &&
          now - prev.time <= DOUBLE_TAP_WINDOW_MS &&
          Math.hypot(event.clientX - prev.x, event.clientY - prev.y) <= DOUBLE_TAP_SLOP_PX
        ) {
          lastTapRef.current = null;
          updateZoom(MIN_ZOOM);
        } else {
          lastTapRef.current = { time: now, x: event.clientX, y: event.clientY };
        }
      }
      return;
    }

    if (pointersRef.current.size === 0) {
      setIsGestureActive(false);
    }
  }, [closeLightbox, interactive, updateZoom]);

  const value = useMemo(() => ({ openImage, openGallery }), [openImage, openGallery]);
  const backdropOpacity = dismissY > 0 ? clamp(1 - dismissY / 320, 0.2, 1) : 1;
  const dismissScale = dismissY > 0 ? clamp(1 - dismissY / 900, 0.86, 1) : 1;

  return (
    <ImageLightboxContext.Provider value={value}>
      {children}
      {image !== null ? (
        <Dialog.Root open onOpenChange={(open) => { if (!open) closeLightbox(); }}>
          <Dialog.Portal>
            <Dialog.Overlay asChild>
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: backdropOpacity }}
                transition={isGestureActive ? { duration: 0 } : { duration: 0.18, ease: 'easeOut' }}
                className="fixed inset-0 z-[70] bg-scrim/90 backdrop-blur-xs"
              />
            </Dialog.Overlay>
            <Dialog.Content
              className="fixed inset-0 z-[71] flex items-center justify-center p-4 outline-none"
              aria-describedby={undefined}
              onCloseAutoFocus={event => {
                if (!interactive) return;
                event.preventDefault();
                if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
              }}
            >
              <Dialog.Title className="sr-only">{image.alt || labels.attachmentPreviewImage}</Dialog.Title>
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label={closeLabel}
                  className={cn(
                    'absolute right-[max(1rem,env(safe-area-inset-right))] top-[max(1rem,env(safe-area-inset-top))] z-10',
                    'inline-flex size-11 items-center justify-center rounded-full border border-edge-subtle bg-surface-panel/85 text-fg-muted',
                    'backdrop-blur-md transition-[background-color,color,transform] hover:bg-surface-hover hover:text-fg active:scale-95',
                  )}
                >
                  <X className="size-5" aria-hidden />
                </button>
              </Dialog.Close>
              {hasGallery ? (
                <>
                  <button
                    type="button"
                    aria-label={labels.attachmentPreviewPreviousImage}
                    onClick={() => navigateGallery(-1)}
                    className={cn(
                      'absolute left-[max(1rem,env(safe-area-inset-left))] top-1/2 z-10 -translate-y-1/2',
                      'inline-flex size-11 items-center justify-center rounded-full border border-edge-subtle bg-surface-panel/85 text-fg-muted',
                      'backdrop-blur-md transition-[background-color,color,transform] hover:bg-surface-hover hover:text-fg active:scale-95',
                    )}
                  >
                    <ChevronLeft className="size-5" aria-hidden />
                  </button>
                  <button
                    type="button"
                    aria-label={labels.attachmentPreviewNextImage}
                    onClick={() => navigateGallery(1)}
                    className={cn(
                      'absolute right-[max(1rem,env(safe-area-inset-right))] top-1/2 z-10 -translate-y-1/2',
                      'inline-flex size-11 items-center justify-center rounded-full border border-edge-subtle bg-surface-panel/85 text-fg-muted',
                      'backdrop-blur-md transition-[background-color,color,transform] hover:bg-surface-hover hover:text-fg active:scale-95',
                    )}
                  >
                    <ChevronRight className="size-5" aria-hidden />
                  </button>
                </>
              ) : null}
              {interactive ? (
                <>
                  <div
                    className={cn(
                      'absolute bottom-[max(1rem,env(safe-area-inset-bottom))] left-1/2 z-10 flex -translate-x-1/2 items-center',
                      'rounded-full border border-edge bg-surface-panel/90 p-1 text-fg shadow-elevated backdrop-blur-xl',
                    )}
                  >
                    {hasGallery && gallery ? (
                      <span
                        role="status"
                        className="px-3 text-xs tabular-nums text-fg-muted"
                        aria-live="polite"
                      >
                        {gallery.index + 1} / {gallery.images.length}
                      </span>
                    ) : null}
                    <button
                      type="button"
                      aria-label={labels.mermaidZoomOut}
                      disabled={zoom <= MIN_ZOOM}
                      className="size-11 rounded-full p-3 hover:bg-surface-hover disabled:opacity-40"
                      onClick={() => updateZoom(zoom - 0.5)}
                    >
                      <Minus className="size-5" />
                    </button>
                    <span className="min-w-12 text-center text-xs tabular-nums" aria-live="polite">
                      {Math.round(zoom * 100)}%
                    </span>
                    <button
                      type="button"
                      aria-label={labels.mermaidZoomIn}
                      disabled={zoom >= MAX_ZOOM}
                      className="size-11 rounded-full p-3 hover:bg-surface-hover disabled:opacity-40"
                      onClick={() => updateZoom(zoom + 0.5)}
                    >
                      <Plus className="size-5" />
                    </button>
                    <button
                      type="button"
                      aria-label={labels.mermaidFit}
                      className="size-11 rounded-full p-3 hover:bg-surface-hover"
                      onClick={() => updateZoom(MIN_ZOOM)}
                    >
                      <Maximize className="size-5" />
                    </button>
                    <button
                      type="button"
                      aria-label={labels.attachmentPreviewDownload}
                      disabled={downloading || !activeSrc}
                      className="size-11 rounded-full p-3 hover:bg-surface-hover disabled:opacity-40"
                      onClick={async () => {
                        if (!activeSrc) return;
                        const request = generation.current;
                        setDownloading(true);
                        setDownloadFailed(false);
                        try {
                          const response = await fetch(activeSrc);
                          if (!response.ok) throw new Error('Download failed');
                          const blob = await response.blob();
                          if (request !== generation.current) return;
                          const url = URL.createObjectURL(blob);
                          const anchor = document.createElement('a');
                          anchor.href = url;
                          const extension = blob.type.split('/')[1]?.replace('jpeg', 'jpg').replace('svg+xml', 'svg');
                          anchor.download = `image.${/^[a-z0-9]+$/i.test(extension ?? '') ? extension : 'png'}`;
                          document.body.append(anchor);
                          anchor.click();
                          anchor.remove();
                          window.setTimeout(() => URL.revokeObjectURL(url), 1000);
                        } catch {
                          if (request === generation.current) setDownloadFailed(true);
                        } finally {
                          if (request === generation.current) setDownloading(false);
                        }
                      }}
                    >
                      <Download className="size-5" />
                    </button>
                  </div>
                  {downloadFailed ? (
                    <p
                      role="alert"
                      className="absolute bottom-[calc(4.75rem+env(safe-area-inset-bottom))] rounded-md bg-surface-panel px-3 py-2 text-sm text-danger shadow-surface"
                    >
                      {labels.imageDownloadFailed}
                    </p>
                  ) : null}
                </>
              ) : null}
              <motion.div
                ref={setStageEl}
                data-lightbox-stage=""
                initial={{ opacity: 0, scale: 0.94 }}
                animate={{ opacity: 1, scale: dismissScale, y: dismissY }}
                transition={isGestureActive ? { duration: 0 } : UI_SPRING}
                className={cn(
                  'flex h-full w-full touch-none items-center justify-center overflow-hidden',
                  interactive && 'pb-16',
                )}
                onPointerDown={handleStagePointerDown}
                onPointerMove={handleStagePointerMove}
                onPointerUp={handleStagePointerUp}
                onPointerCancel={clearPointers}
              >
                {activeSrc ? (
                  <img
                    src={activeSrc}
                    alt={image.alt ?? ''}
                    draggable={false}
                    className={cn(
                      'max-h-[min(80vh,900px)] max-w-[min(95vw,1200px)] select-none rounded-lg object-contain',
                      !interactive && 'shadow-lg',
                    )}
                    style={
                      interactive
                        ? {
                            transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${zoom})`,
                            cursor: zoom > MIN_ZOOM ? 'grab' : undefined,
                            transition: isGestureActive ? 'none' : 'transform 160ms cubic-bezier(0.22, 1, 0.36, 1)',
                          }
                        : undefined
                    }
                  />
                ) : (
                  <Skeleton className="h-64 w-64 rounded-xl" />
                )}
              </motion.div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      ) : null}
    </ImageLightboxContext.Provider>
  );
}
