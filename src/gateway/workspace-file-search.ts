import { basename } from 'node:path';

import { createLogger } from '../utils/logger.js';
import { listWorkspaceRelativeFilesFsFallback } from './workspace-fs-file-list.js';
import { runRipgrepListFiles } from './workspace-ripgrep.js';

const log = createLogger('WorkspaceFileSearch');

export const FILE_SEARCH_MAX_LIMIT = 50;

const FILE_INDEX_CACHE_TTL_MS = 20_000;
const FILE_INDEX_MAX_ROOTS = 16;

export interface WorkspaceFileSearchEntry {
  name: string;
  path: string;
  isDirectory: boolean;
}

interface IndexedWorkspaceEntry extends WorkspaceFileSearchEntry {
  nameLower: string;
  pathLower: string;
}

interface CachedWorkspaceIndex {
  expiresAt: number;
  entries: IndexedWorkspaceEntry[];
}

const workspaceIndexCache = new Map<string, CachedWorkspaceIndex>();
const workspaceIndexInflight = new Map<string, Promise<IndexedWorkspaceEntry[]>>();

/** Invalidate cached file listings (call after file writes or in tests). */
export function invalidateWorkspaceFileCache(workspaceRoot?: string): void {
  if (workspaceRoot) {
    workspaceIndexCache.delete(workspaceRoot);
    return;
  }
  workspaceIndexCache.clear();
}

function buildIndexedEntries(files: string[]): IndexedWorkspaceEntry[] {
  const directories = new Set<string>();
  for (const file of files) {
    const parts = file.split('/');
    for (let end = 1; end < parts.length; end += 1) {
      const directory = parts.slice(0, end).join('/');
      if (directory) directories.add(directory);
    }
  }
  const entries: IndexedWorkspaceEntry[] = [];
  for (const path of directories) {
    const name = basename(path);
    entries.push({ name, path, isDirectory: true, nameLower: name.toLowerCase(), pathLower: path.toLowerCase() });
  }
  for (const path of files) {
    const name = basename(path);
    entries.push({ name, path, isDirectory: false, nameLower: name.toLowerCase(), pathLower: path.toLowerCase() });
  }
  entries.sort((a, b) => a.path.localeCompare(b.path));
  return entries;
}

async function getWorkspaceFileIndex(workspaceRoot: string): Promise<IndexedWorkspaceEntry[]> {
  const now = Date.now();
  const cached = workspaceIndexCache.get(workspaceRoot);
  if (cached && now < cached.expiresAt) {
    return cached.entries;
  }

  const inflight = workspaceIndexInflight.get(workspaceRoot);
  if (inflight) return inflight;

  const task = (async () => {
    let files = await runRipgrepListFiles(workspaceRoot);
    if (files.length === 0) {
      files = await listWorkspaceRelativeFilesFsFallback(workspaceRoot, 120_000);
      if (files.length > 0) {
        log.debug(
          { workspaceRoot, fileCount: files.length },
          'workspace files/search: file list from fs walk (ripgrep unavailable or returned empty)',
        );
      }
    }
    const entries = buildIndexedEntries(files);
    if (workspaceIndexCache.size >= FILE_INDEX_MAX_ROOTS) {
      const oldestKey = workspaceIndexCache.keys().next().value;
      if (oldestKey) workspaceIndexCache.delete(oldestKey);
    }
    workspaceIndexCache.set(workspaceRoot, {
      entries,
      expiresAt: Date.now() + FILE_INDEX_CACHE_TTL_MS,
    });
    return entries;
  })().finally(() => {
    workspaceIndexInflight.delete(workspaceRoot);
  });

  workspaceIndexInflight.set(workspaceRoot, task);
  return task;
}

function scoreLowerSubsequence(q: string, c: string, base: string): number | null {
  if (q.length === 0) return 0;
  let qi = 0;
  for (let ci = 0; ci < c.length && qi < q.length; ci++) {
    if (c[ci] === q[qi]) qi++;
  }
  if (qi < q.length) return null;
  let score = 10;
  if (c.startsWith(q)) score += 40;
  if (base.startsWith(q)) score += 35;
  else if (base.includes(q)) score += 20;
  else if (c.includes(q)) score += 10;
  score -= c.length * 0.0001;
  return score;
}

/** Subsequence fuzzy match: all query chars appear in order in `candidate` (case-insensitive). */
export function fuzzySubsequenceScore(query: string, candidate: string): number | null {
  const q = query.toLowerCase();
  const c = candidate.toLowerCase();
  const base = c.split('/').pop() ?? c;
  return scoreLowerSubsequence(q, c, base);
}

export async function fuzzySearchWorkspaceFiles(
  workspaceRoot: string,
  query: string,
  limit: number,
  options?: { filesOnly?: boolean },
): Promise<WorkspaceFileSearchEntry[]> {
  const candidates = await getWorkspaceFileIndex(workspaceRoot);
  const q = query.trim().toLowerCase();
  const capped = Math.min(Math.max(limit, 1), FILE_SEARCH_MAX_LIMIT);
  const filesOnly = options?.filesOnly === true;

  if (!q) {
    const result: WorkspaceFileSearchEntry[] = [];
    for (const candidate of candidates) {
      if (filesOnly && candidate.isDirectory) continue;
      result.push({ name: candidate.name, path: candidate.path, isDirectory: candidate.isDirectory });
      if (result.length >= capped) break;
    }
    return result;
  }

  type Row = { entry: IndexedWorkspaceEntry; score: number };
  const rows: Row[] = [];

  for (const candidate of candidates) {
    if (filesOnly && candidate.isDirectory) continue;
    const scorePath = scoreLowerSubsequence(q, candidate.pathLower, candidate.nameLower);
    const scoreName = scoreLowerSubsequence(q, candidate.nameLower, candidate.nameLower);
    const score = Math.max(scorePath ?? -Infinity, scoreName ?? -Infinity);
    if (score === -Infinity) continue;
    rows.push({ entry: candidate, score });
  }

  rows.sort((a, b) => b.score - a.score || a.entry.path.localeCompare(b.entry.path));
  return rows.slice(0, capped).map(({ entry }) => ({
    name: entry.name,
    path: entry.path,
    isDirectory: entry.isDirectory,
  }));
}
