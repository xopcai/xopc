import { useEffect, useRef, useState } from 'react';

import { Skeleton } from '@/components/ui/skeleton';
import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export function ManagedBrowserThumbnail({
  conversationId,
  sessionId,
  zh,
  site,
  liveBadge,
  glowTone = 'none',
  className,
}: {
  conversationId: string;
  sessionId: string;
  zh: boolean;
  site?: string;
  liveBadge?: string;
  glowTone?: 'live' | 'waiting' | 'none';
  className?: string;
}) {
  const [image, setImage] = useState('');
  const [paused, setPaused] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const inViewRef = useRef(true);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver !== 'function') {
      inViewRef.current = true;
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries.at(-1);
        if (entry) inViewRef.current = entry.isIntersecting;
      },
      { threshold: 0 },
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
      inViewRef.current = true;
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let url = '';
    let after = '0';
    let lastFrameAt = 0;
    const path = `/api/browser/managed/${encodeURIComponent(conversationId)}/frame`;

    const clear = () => {
      if (url) URL.revokeObjectURL(url);
      url = '';
      lastFrameAt = 0;
      setImage('');
    };

    const sleep = (ms: number) => new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(id);
        controller.signal.removeEventListener('abort', finish);
        resolve();
      };
      const id = setTimeout(finish, ms);
      controller.signal.addEventListener('abort', finish, { once: true });
    });

    const loop = async () => {
      while (!controller.signal.aborted) {
        if (document.hidden) {
          clear();
          await sleep(400);
          continue;
        }
        if (!inViewRef.current) {
          // Pause frame polling while offscreen, keeping the last decoded image mounted.
          await sleep(400);
          continue;
        }
        try {
          const query = new URLSearchParams({ thumbnail: '1', browserSessionId: sessionId, after });
          const response = await apiFetch(apiUrl(`${path}?${query}`), {
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]),
          });
          if (controller.signal.aborted) return;
          if (document.hidden) {
            clear();
            continue;
          }
          if (response.ok && response.status === 200) {
            const blob = await response.blob();
            if (controller.signal.aborted) return;
            if (document.hidden) continue;
            const nextUrl = URL.createObjectURL(blob);
            if (url) URL.revokeObjectURL(url);
            url = nextUrl;
            after = response.headers.get('X-Xopc-Preview-Frame') ?? after;
            lastFrameAt = Date.now();
            setImage(url);
            setPaused(false);
            // Gentle throttle for inline chat thumbnails so high-FPS capture doesn't starve the desktop main process.
            await sleep(400);
            continue;
          }
          if (response.status === 204) {
            // Immediate-wakeup long-poll timed out without a new frame; keep last valid frame and re-arm.
            continue;
          }
          clear();
          setPaused(true);
          if (response.status === 404 || response.status === 403) return;
          await sleep(700);
        } catch {
          if (controller.signal.aborted) return;
          if (url && Date.now() - lastFrameAt > 2000) clear();
          await sleep(600);
        }
      }
    };

    const onVisibility = () => {
      if (document.hidden) clear();
    };
    document.addEventListener('visibilitychange', onVisibility);
    void loop();
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', onVisibility);
      if (url) URL.revokeObjectURL(url);
    };
  }, [conversationId, sessionId]);

  if (paused) {
    return (
      <div className="flex aspect-[16/10] w-full items-center justify-center bg-surface-inset px-4 text-center text-xs text-fg-muted" role="status">
        {zh ? '画面已自动隐藏以保护隐私' : 'Preview hidden for privacy'}
      </div>
    );
  }
  return (
    <div ref={containerRef} className="relative flex w-full flex-col bg-surface-grouped">
      {site ? (
        <div className="flex h-5 items-center gap-1.5 border-b border-edge-subtle bg-surface-panel px-2 text-[10px] text-fg-subtle">
          <span className="inline-flex gap-0.5" aria-hidden>
            <span className="size-1.5 rounded-full bg-edge-strong" />
            <span className="size-1.5 rounded-full bg-edge-strong" />
            <span className="size-1.5 rounded-full bg-edge-strong" />
          </span>
          <span className="truncate font-mono">{site}</span>
        </div>
      ) : null}
      <div className="relative aspect-[16/10] w-full bg-surface-inset">
        {image ? (
          <img
            className={className ?? 'h-full w-full bg-surface-inset object-contain'}
            src={image}
            alt={zh ? '网页实时画面' : 'Live browser view'}
            draggable={false}
          />
        ) : (
          <Skeleton className={className ?? 'h-full w-full rounded-none'} />
        )}
        {image && glowTone !== 'none' ? (
          <span
            aria-hidden
            data-browser-thumbnail-glow={glowTone}
            className={
              glowTone === 'waiting'
                ? 'pointer-events-none absolute inset-0 shadow-[inset_0_0_0_1.5px_color-mix(in_srgb,var(--color-warning-solid)_78%,transparent),inset_0_0_14px_color-mix(in_srgb,var(--color-warning-solid)_24%,transparent)]'
                : 'pointer-events-none absolute inset-0 shadow-[inset_0_0_0_1.5px_color-mix(in_srgb,var(--color-accent)_74%,transparent),inset_0_0_14px_color-mix(in_srgb,var(--color-accent)_22%,transparent)]'
            }
          />
        ) : null}
        {image && liveBadge ? (
          <span
            aria-hidden
            className="pointer-events-none absolute bottom-1.5 left-1.5 inline-flex items-center gap-1 rounded-full bg-black/65 px-2 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm"
          >
            <span className="size-1.5 rounded-full bg-emerald-400" />
            {liveBadge}
          </span>
        ) : null}
      </div>
    </div>
  );
}
