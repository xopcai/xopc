import type { ReactNode } from 'react';
import { SWRConfig } from 'swr';

import { fetchJson } from '@/lib/fetch';

function shouldRetryRequestError(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status === 'number') {
    // Retry transient server errors and rate-limit responses, never deterministic 4xx client errors.
    return status >= 500 || status === 429 || status === 408;
  }
  return true;
}

export function SwrProvider({ children }: { children: ReactNode }) {
  return (
    <SWRConfig
      value={{
        fetcher: (url: string) => fetchJson(url),
        revalidateOnFocus: false,
        dedupingInterval: 2000,
        shouldRetryOnError: shouldRetryRequestError,
        errorRetryCount: 2,
      }}
    >
      {children}
    </SWRConfig>
  );
}
