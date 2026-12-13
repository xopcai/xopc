import { AsyncLocalStorage } from 'node:async_hooks';
import type { EmbeddedTranscriptRuntime } from '../agent/embedded/transcript-runtime.js';

export const browserDelegateContext = new AsyncLocalStorage<{ resumeId: string; browserTarget?: 'builtin' | 'chrome' }>();

export interface ResumableBrowserSubagentEntry {
  browserTarget?: 'builtin' | 'chrome';
  resumeId: string;
  parentConversationId?: string;
  workspace: string;
  transcriptRuntime: EmbeddedTranscriptRuntime;
  browserSessionId?: string;
  lastUrl?: string;
  updatedAt: number;
}

const DEFAULT_MAX_ENTRIES = 32;
const DEFAULT_TTL_MS = 30 * 60_000;

/**
 * Bounded in-memory registry of idle Browser Subagent sessions so the parent
 * agent can resume the same open browser tab and transcript (e.g. after user
 * login/CAPTCHA/payment takeover or for close follow-up actions).
 */
export class BrowserSubagentRegistry {
  private readonly entries = new Map<string, ResumableBrowserSubagentEntry>();

  constructor(
    private readonly maxEntries = DEFAULT_MAX_ENTRIES,
    private readonly ttlMs = DEFAULT_TTL_MS,
    private readonly now: () => number = Date.now,
  ) {}

  save(entry: Omit<ResumableBrowserSubagentEntry, 'updatedAt'>): ResumableBrowserSubagentEntry {
    this.pruneExpired();
    const record: ResumableBrowserSubagentEntry = {
      ...entry,
      updatedAt: this.now(),
    };
    this.entries.delete(entry.resumeId);
    this.entries.set(entry.resumeId, record);
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) break;
      this.entries.delete(oldestKey);
    }
    return record;
  }

  get(resumeId: string, parentConversationId?: string): ResumableBrowserSubagentEntry | undefined {
    this.pruneExpired();
    const entry = this.entries.get(resumeId);
    if (!entry) return undefined;
    if (entry.parentConversationId && entry.parentConversationId !== parentConversationId) {
      return undefined;
    }
    // Refresh LRU order on access.
    entry.updatedAt = this.now();
    this.entries.delete(resumeId);
    this.entries.set(resumeId, entry);
    return entry;
  }

  delete(resumeId: string): boolean {
    return this.entries.delete(resumeId);
  }

  clear(): void {
    this.entries.clear();
  }

  size(): number {
    this.pruneExpired();
    return this.entries.size;
  }

  private pruneExpired(): void {
    const cutoff = this.now() - this.ttlMs;
    for (const [id, entry] of this.entries) {
      if (entry.updatedAt < cutoff) {
        this.entries.delete(id);
      }
    }
  }
}

export const browserSubagentRegistry = new BrowserSubagentRegistry();
