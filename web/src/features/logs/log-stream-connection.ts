import { subscribeRealtimeTopic } from '@/features/gateway/gateway-realtime';

import type { LogEntry, LogLevel } from '@/features/logs/log.types';

export type LogStreamCallbacks = {
  onConnected: () => void;
  onEntry: (entry: LogEntry) => void;
  onError: (message: string) => void;
};

const LIVE_LOG_CAP = 500;

/** Live log topic subscription over the shared realtime connection. */
export class LogStreamConnection {
  private _cleanup?: () => void;

  constructor(private readonly _callbacks: LogStreamCallbacks) {}

  connect(levels?: LogLevel[], module?: string): void {
    this.disconnect();
    const allowedLevels = new Set(levels?.length ? levels : ['trace', 'debug', 'info', 'warn', 'error', 'fatal']);
    this._cleanup = subscribeRealtimeTopic('logs', {
      onEvent: (event) => {
        if (event.event !== 'log.entry' || !event.data || typeof event.data !== 'object') return;
        const entry = event.data as LogEntry;
        if (!allowedLevels.has(entry.level) || (module && entry.module !== module)) return;
        this._callbacks.onEntry(entry);
      },
      onGap: () => this._callbacks.onError('Live log replay gap; refresh the log query'),
    });
    this._callbacks.onConnected();
  }

  disconnect(): void {
    this._cleanup?.();
    this._cleanup = undefined;
  }
}

function dedupeKey(entry: LogEntry): string {
  return `${entry.timestamp}-${entry.requestId ?? ''}-${entry.module ?? ''}-${entry.message}`;
}

export function prependLiveLogs(existing: readonly LogEntry[], incoming: readonly LogEntry[]): LogEntry[] {
  if (incoming.length === 0) return existing as LogEntry[];
  const seen = new Set<string>();
  const merged: LogEntry[] = [];

  // Process newest incoming entries first so duplicates keep the latest version
  for (let i = incoming.length - 1; i >= 0; i--) {
    const entry = incoming[i];
    const key = dedupeKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(entry);
    if (merged.length >= LIVE_LOG_CAP) return merged;
  }

  for (let i = 0; i < existing.length; i++) {
    const entry = existing[i];
    const key = dedupeKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(entry);
    if (merged.length >= LIVE_LOG_CAP) break;
  }

  return merged;
}

export function prependLiveLog(existing: LogEntry[], entry: LogEntry): LogEntry[] {
  return prependLiveLogs(existing, [entry]);
}
