import { fetchJson } from '@/lib/fetch';
import { apiUrl } from '@/lib/url';

import type { LogEntry, LogFile, LogLevel, LogQuery, LogStats, LogErrorSummaryItem } from '@/features/logs/log.types';

function buildQueryString(query?: LogQuery): string {
  const params = new URLSearchParams();
  if (!query) return '';
  if (query.level?.length) params.set('level', query.level.join(','));
  if (query.from) params.set('from', query.from);
  if (query.to) params.set('to', query.to);
  if (query.q) params.set('q', query.q);
  if (query.module) params.set('module', query.module);
  if (query.requestId) params.set('requestId', query.requestId);
  if (query.conversationId) params.set('conversationId', query.conversationId);
  if (query.transcriptId) params.set('transcriptId', query.transcriptId);
  if (query.limit != null) params.set('limit', String(query.limit));
  if (query.offset != null) params.set('offset', String(query.offset));
  const qs = params.toString();
  return qs ? `?${qs}` : '';
}

export async function queryLogs(
  query?: LogQuery,
  options?: { signal?: AbortSignal },
): Promise<{ logs: LogEntry[]; count: number }> {
  return fetchJson<{ logs: LogEntry[]; count: number }>(
    apiUrl(`/api/logs${buildQueryString(query)}`),
    options?.signal ? { signal: options.signal } : undefined,
  );
}

export async function getLogFiles(options?: { signal?: AbortSignal }): Promise<LogFile[]> {
  const result = await fetchJson<{ files: LogFile[] }>(
    apiUrl('/api/logs/files'),
    options?.signal ? { signal: options.signal } : undefined,
  );
  return result.files ?? [];
}

export async function getLogModules(options?: { signal?: AbortSignal }): Promise<string[]> {
  const result = await fetchJson<{ modules: string[] }>(
    apiUrl('/api/logs/modules'),
    options?.signal ? { signal: options.signal } : undefined,
  );
  return result.modules ?? [];
}

export async function getLogStats(options?: { runtimeOnly?: boolean; signal?: AbortSignal }): Promise<LogStats> {
  const qs = options?.runtimeOnly ? '?runtimeOnly=1' : '';
  const raw = await fetchJson<Partial<LogStats>>(
    apiUrl(`/api/logs/stats${qs}`),
    options?.signal ? { signal: options.signal } : undefined,
  );
  return { byLevel: raw.byLevel ?? {}, runtime: raw.runtime };
}

export async function getLogDir(options?: { signal?: AbortSignal }): Promise<string> {
  const result = await fetchJson<{ dir: string }>(
    apiUrl('/api/logs/dir'),
    options?.signal ? { signal: options.signal } : undefined,
  );
  return result.dir ?? '';
}

export async function getLogLevel(): Promise<LogLevel> {
  const result = await fetchJson<{ level: string }>(apiUrl('/api/logs/level'));
  return (result.level ?? 'info') as LogLevel;
}

export async function setLogLevel(
  level: LogLevel,
  durationMinutes?: number,
): Promise<{ previous: string; current: string; autoRevertAt?: string | null }> {
  return fetchJson(apiUrl('/api/logs/level'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      level,
      ...(durationMinutes != null ? { duration: String(durationMinutes) } : {}),
    }),
  });
}

export async function getLogErrorSummary(
  query?: Pick<LogQuery, 'from' | 'to'> & { limit?: number },
  options?: { signal?: AbortSignal },
): Promise<LogErrorSummaryItem[]> {
  const params = new URLSearchParams();
  if (query?.from) params.set('from', query.from);
  if (query?.to) params.set('to', query.to);
  if (query?.limit != null) params.set('limit', String(query.limit));
  const qs = params.toString();
  const result = await fetchJson<{ items: LogErrorSummaryItem[] }>(
    apiUrl(`/api/logs/errors/summary${qs ? `?${qs}` : ''}`),
    options?.signal ? { signal: options.signal } : undefined,
  );
  return result.items ?? [];
}
