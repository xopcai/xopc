import { useSyncExternalStore } from 'react';

function subscribeMediaQuery(query: string, onStoreChange: () => void): () => void {
  if (typeof globalThis.matchMedia !== 'function') return () => {};
  const mq = globalThis.matchMedia(query);
  if (typeof mq.addEventListener === 'function') {
    mq.addEventListener('change', onStoreChange);
    return () => mq.removeEventListener('change', onStoreChange);
  }
  return () => {};
}

function getMediaQuerySnapshot(query: string, fallback: boolean): boolean {
  if (typeof globalThis.matchMedia !== 'function') return fallback;
  return globalThis.matchMedia(query).matches;
}

/**
 * Subscribe to a CSS media query without mount-only `useEffect` sync.
 */
export function useMediaQuery(query: string, serverDefault = false): boolean {
  return useSyncExternalStore(
    (onStoreChange) => subscribeMediaQuery(query, onStoreChange),
    () => getMediaQuerySnapshot(query, serverDefault),
    () => serverDefault,
  );
}
