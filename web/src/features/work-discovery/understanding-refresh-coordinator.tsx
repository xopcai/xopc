import { useEffect } from 'react';

import { useUnderstandingRefreshStore } from './understanding-refresh-store';

function refresh() {
  void useUnderstandingRefreshStore.getState().poll();
}

/** Mounted by the app shell so desktop collection survives modal and page navigation. */
export function UnderstandingRefreshCoordinator() {
  const running = useUnderstandingRefreshStore((state) => state.sources.some((run) => run.status === 'queued' || run.status === 'running'));
  useEffect(() => {
    refresh();
    const events = ['understanding-refresh-updated', 'gateway-realtime-connected'];
    const onGap = (event: Event) => {
      if ((event as CustomEvent<{ topic?: string }>).detail?.topic === 'gateway') refresh();
    };
    window.addEventListener('realtime-gap', onGap);
    events.forEach(event => window.addEventListener(event, refresh));
    return () => {
      events.forEach(event => window.removeEventListener(event, refresh));
      window.removeEventListener('realtime-gap', onGap);
    };
  }, []);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(refresh, 1_500);
    return () => window.clearInterval(timer);
  }, [running]);
  return null;
}
