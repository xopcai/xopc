import { useEffect, useState } from 'react';

import { Skeleton } from '@/components/ui/skeleton';
import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export function ManagedBrowserThumbnail({ conversationId, sessionId, zh, className }: {
  conversationId: string;
  sessionId: string;
  zh: boolean;
  className?: string;
}) {
  const [image, setImage] = useState('');
  const [paused, setPaused] = useState(false);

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
        {zh ? '画面已暂停以保护隐私' : 'Preview paused for privacy'}
      </div>
    );
  }
  return image
    ? (
        <img
          className={className ?? 'aspect-[16/10] w-full bg-surface-inset object-contain'}
          src={image}
          alt={zh ? '浏览器实时画面' : 'Live browser view'}
          draggable={false}
        />
      )
    : <Skeleton className={className ?? 'aspect-[16/10] w-full rounded-none'} />;
}
