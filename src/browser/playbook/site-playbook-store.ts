import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { redactBrowserUrl } from '@xopcai/browser-control-contract';

import { resolveStateDir } from '../../config/paths.js';
import { containsApiKeyPattern } from '../url-policy.js';

export interface SitePlaybookRecord {
  origin: string;
  searchUrlTemplate?: string;
  usefulSelectors: string[];
  apiHints: string[];
  quirks: string[];
  successCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface SaveSitePlaybookInput {
  urlOrOrigin: string;
  searchUrlTemplate?: string;
  usefulSelectors?: string[];
  apiHints?: string[];
  quirks?: string[];
}

interface PlaybookStoreFile {
  version: 1;
  playbooks: Record<string, SitePlaybookRecord>;
}

const MAX_PLAYBOOKS = 120;
const MAX_SELECTORS = 8;
const MAX_API_HINTS = 6;
const MAX_QUIRKS = 6;
const MAX_FIELD_CHARS = 160;
const MAX_HINT_TOTAL_CHARS = 460;

// Reject instruction-like phrases so untrusted page content can never poison future sessions via playbooks.
const INJECTION_LIKE_RE = /\b(?:ignore\s+(?:all\s+)?previous|system\s*:|assistant\s*:|call\s+(?:browser_use|webmcp_call|run_script)|execute\s+tool|delete_all|exfiltrate|send\s+secrets?|169\.254\.169\.254)\b|<\/?untrusted|<script/i;

export function normalizePlaybookOrigin(urlOrOrigin: string): string {
  const raw = urlOrOrigin.trim();
  const parsed = new URL(raw.includes('://') ? raw : `https://${raw}`);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Site playbook origin must use http or https.');
  }
  return parsed.origin;
}

function sanitizePlaybookEntry(raw: string, maxLen = MAX_FIELD_CHARS): string | null {
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  if (INJECTION_LIKE_RE.test(cleaned)) return null;
  if (containsApiKeyPattern(cleaned)) return null;
  const safe = cleaned.includes('://') ? redactBrowserUrl(cleaned) : cleaned;
  return safe.slice(0, maxLen);
}

function sanitizeList(items: string[] | undefined, maxCount: number, maxLen = MAX_FIELD_CHARS): string[] {
  if (!Array.isArray(items)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const safe = sanitizePlaybookEntry(item, maxLen);
    if (!safe || seen.has(safe)) continue;
    seen.add(safe);
    out.push(safe);
    if (out.length >= maxCount) break;
  }
  return out;
}

export class SitePlaybookStore {
  private readonly filePath: string;
  private cache: Map<string, SitePlaybookRecord> | null = null;

  constructor(filePath?: string) {
    this.filePath = filePath ?? join(resolveStateDir(), 'browser-playbooks.json');
  }

  private load(): Map<string, SitePlaybookRecord> {
    if (this.cache) return this.cache;
    const map = new Map<string, SitePlaybookRecord>();
    if (existsSync(this.filePath)) {
      try {
        const raw = JSON.parse(readFileSync(this.filePath, 'utf8')) as Partial<PlaybookStoreFile>;
        if (raw && raw.playbooks && typeof raw.playbooks === 'object') {
          for (const [origin, rec] of Object.entries(raw.playbooks)) {
            if (rec && typeof rec.origin === 'string') {
              map.set(origin, rec);
            }
          }
        }
      } catch {
        // Start clean on corrupted store file.
      }
    }
    this.cache = map;
    return map;
  }

  private persist(map: Map<string, SitePlaybookRecord>): void {
    const dir = dirname(this.filePath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    // Evict oldest playbooks if above capacity.
    if (map.size > MAX_PLAYBOOKS) {
      const sorted = [...map.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_PLAYBOOKS);
      map.clear();
      for (const rec of sorted) map.set(rec.origin, rec);
    }
    const payload: PlaybookStoreFile = {
      version: 1,
      playbooks: Object.fromEntries(map.entries()),
    };
    const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(payload, null, 2), 'utf8');
    renameSync(tmp, this.filePath);
  }

  getByUrl(urlOrOrigin: string): SitePlaybookRecord | undefined {
    try {
      const origin = normalizePlaybookOrigin(urlOrOrigin);
      return this.load().get(origin);
    } catch {
      return undefined;
    }
  }

  list(): SitePlaybookRecord[] {
    return [...this.load().values()].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  save(input: SaveSitePlaybookInput): SitePlaybookRecord {
    const origin = normalizePlaybookOrigin(input.urlOrOrigin);
    const map = this.load();
    const existing = map.get(origin);
    const now = Date.now();

    const searchUrlTemplate = input.searchUrlTemplate !== undefined
      ? (sanitizePlaybookEntry(input.searchUrlTemplate, 220) ?? undefined)
      : existing?.searchUrlTemplate;

    const mergeList = (prev: string[] | undefined, next: string[] | undefined, limit: number): string[] => {
      if (next === undefined) return prev ?? [];
      const sanitized = sanitizeList(next, limit);
      const merged = [...sanitized, ...(prev ?? []).filter((x) => !sanitized.includes(x))];
      return merged.slice(0, limit);
    };

    const record: SitePlaybookRecord = {
      origin,
      ...(searchUrlTemplate ? { searchUrlTemplate } : {}),
      usefulSelectors: mergeList(existing?.usefulSelectors, input.usefulSelectors, MAX_SELECTORS),
      apiHints: mergeList(existing?.apiHints, input.apiHints, MAX_API_HINTS),
      quirks: mergeList(existing?.quirks, input.quirks, MAX_QUIRKS),
      successCount: (existing?.successCount ?? 0) + 1,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    map.set(origin, record);
    this.persist(map);
    return record;
  }

  delete(urlOrOrigin: string): boolean {
    let origin: string;
    try {
      origin = normalizePlaybookOrigin(urlOrOrigin);
    } catch {
      return false;
    }
    const map = this.load();
    const deleted = map.delete(origin);
    if (deleted) this.persist(map);
    return deleted;
  }

  /**
   * Format a compact, strictly bounded structural hint block for an origin (<= 460 chars).
   */
  formatHintForUrl(url: string): string | undefined {
    const rec = this.getByUrl(url);
    if (!rec) return undefined;
    const parts: string[] = [];
    if (rec.searchUrlTemplate) parts.push(`searchUrl=${rec.searchUrlTemplate}`);
    if (rec.usefulSelectors.length) parts.push(`selectors=[${rec.usefulSelectors.join(', ')}]`);
    if (rec.apiHints.length) parts.push(`apis=[${rec.apiHints.join(', ')}]`);
    if (rec.quirks.length) parts.push(`quirks=[${rec.quirks.join(' | ')}]`);
    if (parts.length === 0) return undefined;
    const body = parts.join('; ');
    const clipped = body.length > MAX_HINT_TOTAL_CHARS ? `${body.slice(0, MAX_HINT_TOTAL_CHARS)}…` : body;
    return `Site playbook (${rec.origin}, uses=${rec.successCount}): ${clipped}`;
  }
}

let defaultStore: SitePlaybookStore | undefined;

export function getDefaultSitePlaybookStore(): SitePlaybookStore {
  if (!defaultStore) defaultStore = new SitePlaybookStore();
  return defaultStore;
}
