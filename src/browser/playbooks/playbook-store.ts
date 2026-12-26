import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { redactBrowserUrl } from '@xopcai/browser-control-contract';

import { resolveStateDir } from '../../config/paths.js';
import { writeTextAtomicSync } from '../../infra/write-file-atomic.js';
import { containsApiKeyPattern } from '../url-policy.js';

const MAX_PLAYBOOKS_PER_ORIGIN = 16;
const MAX_HINTS = 12;
const MAX_HINT_CHARS = 240;
const MAX_RECIPE_CHARS = 8_000;
const DRIFT_FAILURE_THRESHOLD = 2;

const HARDCODED_SECRET_RE = new RegExp(
  [
    // Explicit secret literal assignments in JS recipes or hints
    String.raw`(?:password|passwd|pwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token|cookie)\s*[:=]\s*['"][^'"]{4,}['"]`,
    // Direct Playwright password fills with hardcoded literals (must use vault.fill instead)
    String.raw`(?:password|passwd|pwd)[^.\n]{0,40}\.fill\(\s*['"][^'"]{4,}['"]`,
    // JWT / private key blocks
    String.raw`eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}`,
    String.raw`-----BEGIN [A-Z ]+ PRIVATE KEY-----`,
  ].join('|'),
  'i',
);

export interface SitePlaybookStats {
  successCount: number;
  failureCount: number;
  consecutiveFailures: number;
  lastStatus?: 'ok' | 'drifted' | 'failed';
  lastError?: string;
  lastRunAt?: number;
}

export interface SitePlaybook {
  id: string;
  origin: string;
  name: string;
  description: string;
  entryUrl?: string;
  hints: string[];
  recipe?: string;
  stats: SitePlaybookStats;
  version: number;
  createdAt: number;
  updatedAt: number;
}

export interface SaveSitePlaybookInput {
  id?: string;
  origin: string;
  name: string;
  description?: string;
  entryUrl?: string;
  hints?: string[];
  recipe?: string;
}

export interface SitePlaybookSummary {
  id: string;
  origin: string;
  name: string;
  description: string;
  entryUrl?: string;
  hints: string[];
  hasRecipe: boolean;
  drifted: boolean;
  version: number;
  successCount: number;
  failureCount: number;
  updatedAt: number;
}

interface OriginPlaybookFile {
  version: 1;
  origin: string;
  playbooks: SitePlaybook[];
}

function normalizeOrigin(raw: string): string {
  const parsed = new URL(raw.trim());
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Playbook origin must be an http or https URL.');
  }
  return parsed.origin.toLowerCase();
}

function slugify(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return cleaned || 'playbook';
}

function originFileName(origin: string): string {
  const hash = createHash('sha256').update(origin).digest('hex').slice(0, 24);
  return `${hash}.json`;
}

function assertNoSecrets(label: string, text: string | undefined): void {
  if (!text) return;
  if (containsApiKeyPattern(text) || HARDCODED_SECRET_RE.test(text)) {
    throw new Error(
      `Refused to save playbook: ${label} appears to contain a hardcoded secret, token, or password. `
      + 'Use vault.fill(...) or user.takeover(...) instead of embedding credentials in playbooks.',
    );
  }
}

export function isPlaybookDrifted(playbook: SitePlaybook): boolean {
  return playbook.stats.lastStatus === 'drifted'
    || playbook.stats.consecutiveFailures >= DRIFT_FAILURE_THRESHOLD;
}

export function toPlaybookSummary(playbook: SitePlaybook): SitePlaybookSummary {
  return {
    id: playbook.id,
    origin: playbook.origin,
    name: playbook.name,
    description: playbook.description,
    ...(playbook.entryUrl ? { entryUrl: playbook.entryUrl } : {}),
    hints: playbook.hints,
    hasRecipe: Boolean(playbook.recipe?.trim()),
    drifted: isPlaybookDrifted(playbook),
    version: playbook.version,
    successCount: playbook.stats.successCount,
    failureCount: playbook.stats.failureCount,
    updatedAt: playbook.updatedAt,
  };
}

/**
 * Local persistent Site Playbook store (`~/.xopc/browser-playbooks/<originHash>.json`)
 * enabling procedural site memory, drift detection, and self-healing recipes.
 *
 * Strictly rejects hardcoded secrets/tokens/passwords before writing to disk.
 */
export class SitePlaybookStore {
  private readonly dir: string;

  constructor(dir?: string) {
    this.dir = resolve(dir || join(resolveStateDir(), 'browser-playbooks'));
  }

  private filePathForOrigin(origin: string): string {
    return join(this.dir, originFileName(origin));
  }

  private readOriginFile(origin: string): OriginPlaybookFile {
    const filePath = this.filePathForOrigin(origin);
    if (!existsSync(filePath)) {
      return { version: 1, origin, playbooks: [] };
    }
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<OriginPlaybookFile>;
      if (parsed && parsed.version === 1 && Array.isArray(parsed.playbooks)) {
        return {
          version: 1,
          origin: parsed.origin || origin,
          playbooks: parsed.playbooks,
        };
      }
    } catch {
      // Corrupted file starts clean without throwing on read.
    }
    return { version: 1, origin, playbooks: [] };
  }

  private writeOriginFile(data: OriginPlaybookFile): void {
    const filePath = this.filePathForOrigin(data.origin);
    if (data.playbooks.length === 0) {
      rmSync(filePath, { force: true });
      return;
    }
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    writeTextAtomicSync(filePath, JSON.stringify(data, null, 2), {
      mode: 0o600,
      ensureDirMode: 0o700,
    });
  }

  /** List playbooks for a specific origin, or across all origins when `origin` is omitted / `'*'`. */
  list(origin?: string): SitePlaybook[] {
    if (origin && origin !== '*') {
      const normalized = normalizeOrigin(origin);
      return this.readOriginFile(normalized).playbooks
        .slice()
        .sort((a, b) => b.updatedAt - a.updatedAt);
    }

    if (!existsSync(this.dir)) return [];
    const all: SitePlaybook[] = [];
    for (const file of readdirSync(this.dir)) {
      if (!file.endsWith('.json')) continue;
      try {
        const parsed = JSON.parse(readFileSync(join(this.dir, file), 'utf8')) as Partial<OriginPlaybookFile>;
        if (parsed && parsed.version === 1 && Array.isArray(parsed.playbooks)) {
          all.push(...parsed.playbooks);
        }
      } catch {
        // Skip unreadable playbook file.
      }
    }
    return all.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id: string, origin?: string): SitePlaybook | undefined {
    const targetId = id.trim();
    if (!targetId) return undefined;
    const pool = this.list(origin);
    return pool.find((p) => p.id === targetId);
  }

  /** Save a new playbook or self-heal/update an existing one (bumps version and resets drift counters). */
  save(input: SaveSitePlaybookInput): SitePlaybook {
    const origin = normalizeOrigin(input.origin);
    const name = input.name.trim().slice(0, 100);
    if (!name) throw new Error('Playbook name is required.');
    const description = (input.description ?? '').trim().slice(0, 400);
    const entryUrl = input.entryUrl?.trim() ? redactBrowserUrl(input.entryUrl.trim()) : undefined;
    const hints = (input.hints ?? [])
      .map((h) => String(h).trim().slice(0, MAX_HINT_CHARS))
      .filter(Boolean)
      .slice(0, MAX_HINTS);
    const recipe = input.recipe?.trim() ? input.recipe.trim().slice(0, MAX_RECIPE_CHARS) : undefined;

    assertNoSecrets('name', name);
    assertNoSecrets('description', description);
    assertNoSecrets('entryUrl', input.entryUrl);
    for (const hint of hints) {
      assertNoSecrets('hint', hint);
    }
    assertNoSecrets('recipe', recipe);

    const hostPrefix = slugify(new URL(origin).hostname);
    const id = input.id?.trim() ? slugify(input.id.trim()) : `${hostPrefix}-${slugify(name)}`;
    const now = Date.now();
    const file = this.readOriginFile(origin);
    const existingIdx = file.playbooks.findIndex((p) => p.id === id);

    let saved: SitePlaybook;
    if (existingIdx >= 0) {
      const prev = file.playbooks[existingIdx]!;
      saved = {
        ...prev,
        name,
        description,
        ...(entryUrl ? { entryUrl } : {}),
        hints,
        ...(recipe !== undefined ? { recipe } : {}),
        stats: {
          ...prev.stats,
          consecutiveFailures: 0,
          lastStatus: 'ok',
          lastError: undefined,
        },
        version: prev.version + 1,
        updatedAt: now,
      };
      file.playbooks[existingIdx] = saved;
    } else {
      saved = {
        id,
        origin,
        name,
        description,
        ...(entryUrl ? { entryUrl } : {}),
        hints,
        ...(recipe !== undefined ? { recipe } : {}),
        stats: {
          successCount: 0,
          failureCount: 0,
          consecutiveFailures: 0,
        },
        version: 1,
        createdAt: now,
        updatedAt: now,
      };
      file.playbooks.unshift(saved);
      if (file.playbooks.length > MAX_PLAYBOOKS_PER_ORIGIN) {
        file.playbooks = file.playbooks.slice(0, MAX_PLAYBOOKS_PER_ORIGIN);
      }
    }

    this.writeOriginFile(file);
    return saved;
  }

  /** Record replay outcome; marks playbook as `drifted` once consecutive failures reach threshold. */
  reportOutcome(
    id: string,
    outcome: { ok: boolean; drifted?: boolean; error?: string },
    origin?: string,
  ): SitePlaybook | undefined {
    const existing = this.get(id, origin);
    if (!existing) return undefined;
    const file = this.readOriginFile(existing.origin);
    const idx = file.playbooks.findIndex((p) => p.id === existing.id);
    if (idx < 0) return undefined;

    const prev = file.playbooks[idx]!;
    const now = Date.now();
    const nextConsecutiveFailures = outcome.ok ? 0 : prev.stats.consecutiveFailures + 1;
    const drifted = !outcome.ok && (Boolean(outcome.drifted) || nextConsecutiveFailures >= DRIFT_FAILURE_THRESHOLD);
    const updated: SitePlaybook = {
      ...prev,
      stats: {
        successCount: prev.stats.successCount + (outcome.ok ? 1 : 0),
        failureCount: prev.stats.failureCount + (outcome.ok ? 0 : 1),
        consecutiveFailures: nextConsecutiveFailures,
        lastStatus: outcome.ok ? 'ok' : drifted ? 'drifted' : 'failed',
        lastError: outcome.ok ? undefined : outcome.error?.slice(0, 300),
        lastRunAt: now,
      },
      updatedAt: now,
    };
    file.playbooks[idx] = updated;
    this.writeOriginFile(file);
    return updated;
  }

  delete(id: string, origin?: string): boolean {
    const existing = this.get(id, origin);
    if (!existing) return false;
    const file = this.readOriginFile(existing.origin);
    const next = file.playbooks.filter((p) => p.id !== existing.id);
    if (next.length === file.playbooks.length) return false;
    file.playbooks = next;
    this.writeOriginFile(file);
    return true;
  }
}

let sharedStore: SitePlaybookStore | undefined;

export function getSharedSitePlaybookStore(): SitePlaybookStore {
  if (!sharedStore) {
    sharedStore = new SitePlaybookStore();
  }
  return sharedStore;
}
