/**
 * Lightweight localStorage-backed frecency tracker for Cmd+K hits.
 * Boosts frequently & recently opened items without any network overhead.
 */

const STORAGE_KEY = 'xopc-cmd-palette-frecency-v1';
const MAX_ENTRIES = 60;
const HALF_LIFE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

interface FrecencyEntry {
  score: number;
  lastUsedAt: number;
}

type FrecencyMap = Record<string, FrecencyEntry>;

let memoryCache: FrecencyMap | null = null;

function readStore(): FrecencyMap {
  if (memoryCache) return memoryCache;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      memoryCache = {};
      return memoryCache;
    }
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      memoryCache = parsed as FrecencyMap;
      return memoryCache;
    }
  } catch {
    // Storage unavailable (private mode / jsdom without storage)
  }
  memoryCache = {};
  return memoryCache;
}

function writeStore(map: FrecencyMap): void {
  memoryCache = map;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore quota or unavailable storage errors
  }
}

function decayedScore(entry: FrecencyEntry, now: number): number {
  const age = Math.max(0, now - entry.lastUsedAt);
  return entry.score * Math.pow(0.5, age / HALF_LIFE_MS);
}

export function recordPaletteUsage(hitId: string, now = Date.now()): void {
  if (!hitId) return;
  const store = { ...readStore() };
  const prev = store[hitId];
  const base = prev ? decayedScore(prev, now) : 0;
  store[hitId] = { score: base + 1, lastUsedAt: now };

  const keys = Object.keys(store);
  if (keys.length > MAX_ENTRIES) {
    keys.sort((a, b) => decayedScore(store[b], now) - decayedScore(store[a], now));
    const pruned: FrecencyMap = {};
    for (const key of keys.slice(0, MAX_ENTRIES)) {
      pruned[key] = store[key];
    }
    writeStore(pruned);
    return;
  }
  writeStore(store);
}

/**
 * Returns a rank bonus in `[0, 0.55]` (subtract from hit rank where lower is better).
 */
export function getFrecencyBoost(hitId: string, now = Date.now()): number {
  const entry = readStore()[hitId];
  if (!entry) return 0;
  const effective = decayedScore(entry, now);
  if (effective <= 0.05) return 0;
  return Math.min(0.55, Math.log1p(effective) * 0.25);
}

/** Return the most recently used hit IDs ordered by recency. */
export function getRecentHitIds(limit = 6): string[] {
  const store = readStore();
  return Object.entries(store)
    .sort((a, b) => b[1].lastUsedAt - a[1].lastUsedAt)
    .slice(0, limit)
    .map(([id]) => id);
}

export function __resetFrecencyForTests(): void {
  memoryCache = null;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
}
