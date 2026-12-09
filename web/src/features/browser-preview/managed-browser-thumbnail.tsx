import { useEffect, useState } from 'react';

import { Skeleton } from '@/components/ui/skeleton';
import { apiFetch } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

export function ManagedBrowserThumbnail({ conversationId, sessionId, zh }: {
  conversationId: string;
  sessionId: string;
  zh: boolean;
}) {
  const [image, setImage] = useState('');
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let url = '';
    let after = '0';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const path = `/api/browser/managed/${encodeURIComponent(conversationId)}/frame`;
    const clear = () => {
      if (url) URL.revokeObjectURL(url);
      url = '';
      setImage('');
    };
    const load = async () => {
      if (document.hidden) { clear(); return; }
      try {
        const query = new URLSearchParams({ thumbnail: '1', browserSessionId: sessionId, after });
        const response = await apiFetch(apiUrl(`${path}?${query}`), { signal: controller.signal });
        if (controller.signal.aborted || document.hidden) return;
        if (response.ok && response.status === 200) {
          const blob = await response.blob();
          if (controller.signal.aborted || document.hidden) return;
          if (url) URL.revokeObjectURL(url);
          url = URL.createObjectURL(blob);
          after = response.headers.get('X-Xopc-Preview-Frame') ?? after;
          setImage(url);
          setPaused(false);
        } else if (response.status !== 204) {
          clear();
          setPaused(true);
          if (response.status === 404 || response.status === 403) return;
        }
      } catch {
        if (controller.signal.aborted) return;
        clear();
      }
      timer = setTimeout(() => void load(), 500);
    };
    const onVisibility = () => {
      if (timer) clearTimeout(timer);
      if (document.hidden) clear();
      else void load();
    };
    document.addEventListener('visibilitychange', onVisibility);
    void load();
    return () => {
      controller.abort();
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      if (url) URL.revokeObjectURL(url);
    };
  }, [conversationId, sessionId]);
  if (paused) return <p className="text-xs text-fg-muted" role="status">{zh ? '预览已暂停' : 'Preview paused'}</p>;
  return image
    ? <img className="aspect-video w-full rounded-lg object-contain" src={image} alt={zh ? '浏览器实时缩略图' : 'Live browser thumbnail'} />
    : <Skeleton className="aspect-video w-full rounded-lg" />;
}
