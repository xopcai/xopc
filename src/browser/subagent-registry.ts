import { AsyncLocalStorage } from 'node:async_hooks';
import type { AgentMessage } from '@earendil-works/pi-agent-core';

import {
  InMemoryTranscriptRuntime,
  type EmbeddedTranscriptRuntime,
} from '../agent/embedded/transcript-runtime.js';
import {
  deleteBrowserSubagentSession,
  getBrowserSubagentSession,
  isXopcDatabaseOpen,
  pruneExpiredBrowserSubagentSessions,
  saveBrowserSubagentSession,
  touchBrowserSubagentSession,
} from '../storage/sqlite/index.js';
import { createLogger } from '../utils/logger.js';

const log = createLogger('BrowserSubagentRegistry');

export const browserDelegateContext = new AsyncLocalStorage<{
  resumeId: string;
  browserTarget?: 'builtin' | 'chrome';
  supportsVision?: boolean;
}>();

export interface ResumableBrowserSubagentEntry {
  browserTarget?: 'builtin' | 'chrome';
  resumeId: string;
  parentConversationId?: string;
  workspace: string;
  transcriptRuntime: EmbeddedTranscriptRuntime;
  browserSessionId?: string;
  lastUrl?: string;
  summary?: string;
  updatedAt: number;
}

export interface SaveBrowserSubagentEntry extends Omit<ResumableBrowserSubagentEntry, 'updatedAt'> {
  /** Optional snapshot of recent transcript messages to persist in SQLite. */
  messages?: readonly AgentMessage[];
}

export interface BrowserSubagentRegistryOptions {
  maxEntries?: number;
  ttlMs?: number;
  durableTtlMs?: number;
  now?: () => number;
  persistToSqlite?: boolean;
}

const DEFAULT_MAX_ENTRIES = 32;
const DEFAULT_TTL_MS = 30 * 60_000;
const DEFAULT_DURABLE_TTL_MS = 24 * 60 * 60_000;

/**
 * Bounded LRU registry of idle Browser Subagent sessions backed by SQLite
 * (`browser_subagent_sessions`) when the database is open, so the parent agent
 * can resume the same open browser tab and folded transcript across long user
 * takeovers or Gateway restarts.
 */
export class BrowserSubagentRegistry {
  private readonly entries = new Map<string, ResumableBrowserSubagentEntry>();
  private readonly maxEntries: number;
  private readonly ttlMs: number;
  private readonly durableTtlMs: number;
  private readonly now: () => number;
  private readonly persistToSqlite: boolean;

  constructor(
    maxEntriesOrOptions: number | BrowserSubagentRegistryOptions = DEFAULT_MAX_ENTRIES,
    ttlMs = DEFAULT_TTL_MS,
    now: () => number = Date.now,
  ) {
    if (typeof maxEntriesOrOptions === 'object' && maxEntriesOrOptions !== null) {
      this.maxEntries = maxEntriesOrOptions.maxEntries ?? DEFAULT_MAX_ENTRIES;
      this.ttlMs = maxEntriesOrOptions.ttlMs ?? DEFAULT_TTL_MS;
      this.durableTtlMs = maxEntriesOrOptions.durableTtlMs ?? DEFAULT_DURABLE_TTL_MS;
      this.now = maxEntriesOrOptions.now ?? Date.now;
      this.persistToSqlite = maxEntriesOrOptions.persistToSqlite ?? false;
    } else {
      this.maxEntries = maxEntriesOrOptions;
      this.ttlMs = ttlMs;
      this.durableTtlMs = ttlMs;
      this.now = now;
      this.persistToSqlite = false;
    }
  }

  save(entry: SaveBrowserSubagentEntry): ResumableBrowserSubagentEntry {
    this.pruneExpired();
    const updatedAt = this.now();
    const { messages, ...rest } = entry;
    const record: ResumableBrowserSubagentEntry = {
      ...rest,
      updatedAt,
    };
    this.entries.delete(entry.resumeId);
    this.entries.set(entry.resumeId, record);
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) break;
      this.entries.delete(oldestKey);
    }

    if (this.persistToSqlite && isXopcDatabaseOpen()) {
      try {
        const snapshotMessages = messages
          ?? (entry.transcriptRuntime instanceof InMemoryTranscriptRuntime
            ? entry.transcriptRuntime.loadConversationMessages()
            : []);
        saveBrowserSubagentSession({
          resumeId: entry.resumeId,
          parentConversationId: entry.parentConversationId,
          browserTarget: entry.browserTarget,
          workspace: entry.workspace,
          browserSessionId: entry.browserSessionId,
          lastUrl: entry.lastUrl,
          summary: entry.summary,
          messages: snapshotMessages,
          updatedAt,
          expiresAt: updatedAt + this.durableTtlMs,
        });
      } catch (err) {
        log.warn({ err, resumeId: entry.resumeId }, 'Failed to persist browser subagent session to SQLite');
      }
    }

    return record;
  }

  get(resumeId: string, parentConversationId?: string): ResumableBrowserSubagentEntry | undefined {
    this.pruneExpired();
    const now = this.now();
    const entry = this.entries.get(resumeId);
    if (entry) {
      if (entry.parentConversationId && entry.parentConversationId !== parentConversationId) {
        return undefined;
      }
      // Refresh LRU order on access.
      entry.updatedAt = now;
      this.entries.delete(resumeId);
      this.entries.set(resumeId, entry);
      if (this.persistToSqlite && isXopcDatabaseOpen()) {
        try {
          touchBrowserSubagentSession(resumeId, now, now + this.durableTtlMs);
        } catch {
          // Best-effort TTL refresh.
        }
      }
      return entry;
    }

    if (!this.persistToSqlite || !isXopcDatabaseOpen()) return undefined;
    try {
      const stored = getBrowserSubagentSession(resumeId, parentConversationId, now);
      if (!stored) return undefined;
      const hydratedRuntime = new InMemoryTranscriptRuntime({
        runtimeId: stored.resumeId,
        cwd: stored.workspace,
        initialMessages: stored.messages,
      });
      const hydrated: ResumableBrowserSubagentEntry = {
        resumeId: stored.resumeId,
        parentConversationId: stored.parentConversationId,
        browserTarget: stored.browserTarget,
        workspace: stored.workspace,
        transcriptRuntime: hydratedRuntime,
        browserSessionId: stored.browserSessionId,
        lastUrl: stored.lastUrl,
        summary: stored.summary,
        updatedAt: now,
      };
      this.entries.set(resumeId, hydrated);
      while (this.entries.size > this.maxEntries) {
        const oldestKey = this.entries.keys().next().value;
        if (!oldestKey) break;
        this.entries.delete(oldestKey);
      }
      touchBrowserSubagentSession(resumeId, now, now + this.durableTtlMs);
      return hydrated;
    } catch (err) {
      log.warn({ err, resumeId }, 'Failed to hydrate browser subagent session from SQLite');
      return undefined;
    }
  }

  delete(resumeId: string): boolean {
    const removedMem = this.entries.delete(resumeId);
    let removedDb = false;
    if (this.persistToSqlite && isXopcDatabaseOpen()) {
      try {
        removedDb = deleteBrowserSubagentSession(resumeId);
      } catch {
        // Best-effort cleanup.
      }
    }
    return removedMem || removedDb;
  }

  clear(): void {
    this.entries.clear();
  }

  size(): number {
    this.pruneExpired();
    return this.entries.size;
  }

  private pruneExpired(): void {
    const now = this.now();
    const cutoff = now - this.ttlMs;
    for (const [id, entry] of this.entries) {
      if (entry.updatedAt < cutoff) {
        this.entries.delete(id);
      }
    }
    if (this.persistToSqlite && isXopcDatabaseOpen()) {
      try {
        pruneExpiredBrowserSubagentSessions(now);
      } catch {
        // Best-effort pruning.
      }
    }
  }
}

export const browserSubagentRegistry = new BrowserSubagentRegistry({
  persistToSqlite: true,
});
