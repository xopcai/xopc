import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { resolveStateDir } from '../../config/paths-state.js';

export interface BrowserWorkflowStats {
  runs: number;
  cacheHits: number;
  heals: number;
  failures: number;
  lastRunAtMs?: number;
  lastStatus?: 'succeeded' | 'healed' | 'failed';
  lastError?: string;
  lastDurationMs?: number;
  lastValuePreview?: string;
}

export interface BrowserWorkflowRecord {
  id: string;
  name: string;
  goal: string;
  startUrl: string;
  origin: string;
  code: string;
  codeHash: string;
  version: number;
  timeoutMs?: number;
  expectKeys?: string[];
  expectNonEmpty?: boolean;
  stats: BrowserWorkflowStats;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface SaveBrowserWorkflowInput {
  id: string;
  name?: string;
  goal: string;
  startUrl: string;
  code: string;
  timeoutMs?: number;
  expectKeys?: string[];
  expectNonEmpty?: boolean;
}

interface WorkflowStoreFile {
  version: 1;
  workflows: BrowserWorkflowRecord[];
}

const WORKFLOW_ID_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/i;
const MAX_WORKFLOWS = 200;
const MAX_CODE_CHARS = 16_000;

export function normalizeWorkflowId(raw: string): string {
  const trimmed = raw.trim().toLowerCase().replace(/\s+/g, '-');
  if (!WORKFLOW_ID_RE.test(trimmed)) {
    throw new Error('Workflow id must be 1-80 characters of letters, numbers, ".", "_", or "-".');
  }
  return trimmed;
}

export function computeWorkflowCodeHash(code: string): string {
  return createHash('sha256').update(code, 'utf8').digest('hex');
}

function parseHttpUrl(rawUrl: string): { href: string; origin: string } {
  const trimmed = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid workflow startUrl: ${trimmed}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Workflow startUrl must use http:// or https://.');
  }
  return { href: parsed.href, origin: parsed.origin };
}

/**
 * Persistent atomic store for deterministic `run_script` browser workflows (`~/.xopc/browser-workflows.json`).
 * Enables zero-token deterministic replay on repeat runs with versioned self-healing updates.
 */
export class BrowserWorkflowStore {
  private readonly filePath: string;
  private cache = new Map<string, BrowserWorkflowRecord>();
  private loaded = false;

  constructor(filePath?: string) {
    this.filePath = filePath ?? join(resolveStateDir(), 'browser-workflows.json');
  }

  getPath(): string {
    return this.filePath;
  }

  get(id: string): BrowserWorkflowRecord | undefined {
    this.ensureLoaded();
    const key = id.trim().toLowerCase();
    const rec = this.cache.get(key);
    return rec ? structuredClone(rec) : undefined;
  }

  list(filter?: { origin?: string }): BrowserWorkflowRecord[] {
    this.ensureLoaded();
    const originFilter = filter?.origin?.trim().toLowerCase();
    const all = [...this.cache.values()];
    const matched = originFilter
      ? all.filter((w) => w.origin.toLowerCase() === originFilter)
      : all;
    return matched
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs)
      .map((w) => structuredClone(w));
  }

  save(input: SaveBrowserWorkflowInput): BrowserWorkflowRecord {
    this.ensureLoaded();
    const id = normalizeWorkflowId(input.id);
    const goal = input.goal.trim();
    if (!goal || goal.length > 2_000) {
      throw new Error('Workflow goal must be between 1 and 2000 characters.');
    }
    const code = input.code.trim();
    if (!code || code.length > MAX_CODE_CHARS) {
      throw new Error(`Workflow code must be between 1 and ${MAX_CODE_CHARS} characters.`);
    }
    const { href, origin } = parseHttpUrl(input.startUrl);
    const existing = this.cache.get(id);
    if (!existing && this.cache.size >= MAX_WORKFLOWS) {
      throw new Error(`Browser workflow limit reached (${MAX_WORKFLOWS}). Delete an unused workflow first.`);
    }

    const now = Date.now();
    const codeHash = computeWorkflowCodeHash(code);
    const expectKeys = input.expectKeys
      ?.map((k) => k.trim())
      .filter((k) => k.length > 0)
      .slice(0, 20);
    const timeoutMs = typeof input.timeoutMs === 'number' && Number.isFinite(input.timeoutMs)
      ? Math.max(1_000, Math.min(90_000, Math.trunc(input.timeoutMs)))
      : existing?.timeoutMs;

    const record: BrowserWorkflowRecord = {
      id,
      name: (input.name?.trim() || existing?.name || id).slice(0, 120),
      goal,
      startUrl: href,
      origin,
      code,
      codeHash,
      version: existing ? existing.version + 1 : 1,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      ...(expectKeys && expectKeys.length > 0 ? { expectKeys } : {}),
      ...(input.expectNonEmpty !== undefined ? { expectNonEmpty: input.expectNonEmpty } : (existing?.expectNonEmpty !== undefined ? { expectNonEmpty: existing.expectNonEmpty } : {})),
      stats: existing?.stats ? { ...existing.stats } : { runs: 0, cacheHits: 0, heals: 0, failures: 0 },
      createdAtMs: existing?.createdAtMs ?? now,
      updatedAtMs: now,
    };

    this.cache.set(id, record);
    this.persist();
    return structuredClone(record);
  }

  recordRun(
    id: string,
    update: {
      status: 'succeeded' | 'healed' | 'failed';
      durationMs: number;
      error?: string;
      valuePreview?: string;
    },
  ): BrowserWorkflowRecord | undefined {
    this.ensureLoaded();
    const key = id.trim().toLowerCase();
    const rec = this.cache.get(key);
    if (!rec) return undefined;
    rec.stats.runs += 1;
    if (update.status === 'succeeded') rec.stats.cacheHits += 1;
    else if (update.status === 'healed') rec.stats.heals += 1;
    else rec.stats.failures += 1;
    rec.stats.lastRunAtMs = Date.now();
    rec.stats.lastStatus = update.status;
    rec.stats.lastDurationMs = Math.max(0, Math.round(update.durationMs));
    rec.stats.lastError = update.error ? update.error.slice(0, 500) : undefined;
    if (update.valuePreview !== undefined) {
      rec.stats.lastValuePreview = update.valuePreview.slice(0, 500);
    }
    this.persist();
    return structuredClone(rec);
  }

  delete(id: string): boolean {
    this.ensureLoaded();
    const key = id.trim().toLowerCase();
    const deleted = this.cache.delete(key);
    if (deleted) this.persist();
    return deleted;
  }

  clear(): void {
    this.loaded = true;
    this.cache.clear();
    this.persist();
  }

  private ensureLoaded(): void {
    if (this.loaded) return;
    this.loaded = true;
    if (!existsSync(this.filePath)) return;
    try {
      const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<WorkflowStoreFile>;
      if (Array.isArray(raw.workflows)) {
        for (const wf of raw.workflows) {
          if (wf && typeof wf.id === 'string' && typeof wf.code === 'string') {
            this.cache.set(wf.id.toLowerCase(), wf);
          }
        }
      }
    } catch {
      // Ignore corrupt workflow cache file; start clean.
    }
  }

  private persist(): void {
    const dir = dirname(this.filePath);
    mkdirSync(dir, { recursive: true });
    const payload: WorkflowStoreFile = {
      version: 1,
      workflows: [...this.cache.values()],
    };
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    renameSync(tmp, this.filePath);
  }
}

let defaultStore: BrowserWorkflowStore | null = null;

export function getDefaultBrowserWorkflowStore(): BrowserWorkflowStore {
  if (!defaultStore) {
    defaultStore = new BrowserWorkflowStore();
  }
  return defaultStore;
}
