export const FIRST_CONNECTION_COMPLETED_EVENT = 'xopc:first-connection-completed';

export type FirstConnectionCompletedDetail = {
  conversationId: string;
  connectorId: string;
  label: string;
};

const STORAGE_KEY = 'xopc.first-connection-celebrated.v1';

function readCelebratedSet(): Set<string> {
  if (typeof window === 'undefined') return new Set();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? new Set(parsed.filter((item): item is string => typeof item === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

function writeCelebratedSet(ids: Set<string>): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...ids]));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export function hasCelebratedFirstConnection(connectorId: string): boolean {
  return readCelebratedSet().has(connectorId);
}

export function markFirstConnectionCelebrated(connectorId: string): void {
  const next = readCelebratedSet();
  next.add(connectorId);
  writeCelebratedSet(next);
}

export function dispatchFirstConnectionCompleted(detail: FirstConnectionCompletedDetail): void {
  if (typeof window === 'undefined') return;
  if (hasCelebratedFirstConnection(detail.connectorId)) return;
  markFirstConnectionCelebrated(detail.connectorId);
  window.dispatchEvent(new CustomEvent<FirstConnectionCompletedDetail>(FIRST_CONNECTION_COMPLETED_EVENT, { detail }));
}
