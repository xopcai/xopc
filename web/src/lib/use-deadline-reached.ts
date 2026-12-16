import { useEffect, useState } from 'react';

/** Re-render at a server-provided deadline without periodically fetching the same record. */
export function useDeadlineReached(expiresAt?: number): boolean {
  const [elapsed, setElapsed] = useState<number>();
  useEffect(() => {
    if (!expiresAt || expiresAt === elapsed) return;
    const timer = window.setTimeout(() => setElapsed(expiresAt), Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [expiresAt, elapsed]);
  return expiresAt !== undefined && (elapsed === expiresAt || expiresAt <= Date.now());
}
