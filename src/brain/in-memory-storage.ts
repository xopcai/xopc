import crypto from 'node:crypto';

import type { CognitiveProfileStore } from '../agent/bootstrap/profile-store.js';
import type { CognitiveSkillStore } from '../agent/skills/skill-store.js';
import type { TranscriptStoredRow } from '../session/session-context-for-llm.js';
import type {
  BrainActiveClarification,
  BrainAgentConfigStore,
  BrainAgentRuntimeConfig,
  BrainAutomationFireClaim,
  BrainAutomationStore,
  BrainInteractionPolicy,
  BrainMemoryItem,
  BrainMemoryStore,
  BrainResumeInput,
  BrainSessionInputSnapshot,
  BrainSessionMetadata,
  BrainSessionStore,
  BrainStorageProvider,
  BrainToolJournalEntry,
  BrainToolJournalStatus,
  BrainToolSideEffectLevel,
  BrainTurnStateStore,
} from './storage.types.js';

function canonicalizeArgs(args: unknown): string {
  return JSON.stringify(args ?? null, (_key, value) => (
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : value
  ));
}

function hashToolCall(toolName: string, args: unknown): string {
  return crypto.createHash('sha256').update(`${toolName}\0${canonicalizeArgs(args)}`).digest('hex');
}

export interface InMemoryBrainStorageOptions {
  profiles?: CognitiveProfileStore;
  skills?: CognitiveSkillStore;
}

/**
 * Zero-SQLite, zero-filesystem `BrainStorageProvider` implementation.
 * Used for diskless Cloud Brain verification tests and ephemeral embedded runners.
 */
export class InMemoryBrainStorageProvider implements BrainStorageProvider {
  readonly sessions: BrainSessionStore;
  readonly turnState: BrainTurnStateStore;
  readonly agentConfig: BrainAgentConfigStore;
  readonly memory: BrainMemoryStore;
  readonly automations: BrainAutomationStore;
  readonly profiles?: CognitiveProfileStore;
  readonly skills?: CognitiveSkillStore;

  private readonly sessionMeta = new Map<string, BrainSessionMetadata>();
  private readonly transcriptRows = new Map<string, TranscriptStoredRow[]>();
  private readonly sessionInputs = new Map<string, BrainSessionInputSnapshot>();
  private readonly interactionPolicies = new Map<string, BrainInteractionPolicy>();
  private readonly clarificationWaits = new Map<string, { runId: string; wait: BrainActiveClarification }>();
  private readonly secretWaits = new Set<string>();
  private readonly connectionWaits = new Set<string>();
  private readonly taskWaits = new Set<string>();
  private readonly clarificationResumes = new Map<string, BrainResumeInput>();
  private readonly connectionResumes = new Map<string, BrainResumeInput>();
  private readonly secretResumes = new Map<string, BrainResumeInput>();
  private readonly journal = new Map<string, BrainToolJournalEntry>();
  private readonly runtimeConfigs = new Map<string, BrainAgentRuntimeConfig>();
  private readonly memoryItems: BrainMemoryItem[] = [];
  private readonly userContextSummaries = new Map<string, string>();
  private readonly automationFires = new Map<string, BrainAutomationFireClaim>();

  constructor(options: InMemoryBrainStorageOptions = {}) {
    this.profiles = options.profiles;
    this.skills = options.skills;

    this.sessions = {
      ensureSession: async (conversationId, cwd) => {
        const existing = this.sessionMeta.get(conversationId);
        if (existing) return existing;
        const now = Date.now();
        const created: BrainSessionMetadata = {
          conversationId,
          transcriptId: crypto.randomUUID(),
          cwd,
          createdAtMs: now,
          updatedAtMs: now,
        };
        this.sessionMeta.set(conversationId, created);
        if (!this.transcriptRows.has(conversationId)) {
          this.transcriptRows.set(conversationId, []);
        }
        return created;
      },
      getMetadata: async (conversationId) => this.sessionMeta.get(conversationId),
      loadTranscriptRows: async (conversationId) => [...(this.transcriptRows.get(conversationId) ?? [])],
      appendTranscriptRow: async (conversationId, row) => {
        const rows = this.transcriptRows.get(conversationId) ?? [];
        rows.push(row);
        this.transcriptRows.set(conversationId, rows);
        const meta = this.sessionMeta.get(conversationId);
        if (meta) meta.updatedAtMs = Date.now();
      },
      findSessionInputByRunId: async (conversationId, runId) =>
        this.sessionInputs.get(`${conversationId}:${runId}`),
    };

    this.turnState = {
      getInteractionPolicy: async (conversationId) => (
        this.interactionPolicies.get(conversationId) ?? {
          mode: 'default',
          access: 'configured',
          approvalTier: 'auto',
        }
      ),
      isClarificationSuspended: async (conversationId, runId) => {
        const active = this.clarificationWaits.get(conversationId);
        return Boolean(active && active.runId === runId);
      },
      getActiveClarification: async (conversationId) => this.clarificationWaits.get(conversationId)?.wait,
      isSecretRequestSuspended: async (conversationId, runId) =>
        this.secretWaits.has(`${conversationId}:${runId}`),
      isConnectionSuspended: async (conversationId, runId) =>
        this.connectionWaits.has(`${conversationId}:${runId}`),
      isTaskWaitSuspended: async (conversationId) => this.taskWaits.has(conversationId),
      getClarificationResumeInput: async (conversationId, runId) =>
        this.clarificationResumes.get(`${conversationId}:${runId}`),
      getConnectionResumeInput: async (conversationId, runId) =>
        this.connectionResumes.get(`${conversationId}:${runId}`),
      getSecretResumeInput: async (conversationId, runId) =>
        this.secretResumes.get(`${conversationId}:${runId}`),
      findCompletedToolJournalEntry: async (params) => {
        const targetHash = hashToolCall(params.toolName, params.args);
        for (const entry of this.journal.values()) {
          if (
            entry.conversationId === params.conversationId
            && entry.transcriptId === params.transcriptId
            && entry.status === 'completed'
            && entry.createdAtMs >= params.sinceMs
            && hashToolCall(entry.toolName, entry.args) === targetHash
          ) {
            return entry;
          }
        }
        return undefined;
      },
      beginToolExecutionJournal: async (params) => {
        const now = Date.now();
        const key = `${params.conversationId}:${params.transcriptId}:${params.toolCallId}`;
        this.journal.set(key, {
          id: crypto.randomUUID(),
          conversationId: params.conversationId,
          transcriptId: params.transcriptId,
          runId: params.runId,
          toolCallId: params.toolCallId,
          toolName: params.toolName,
          args: params.args,
          sideEffectLevel: params.sideEffectLevel,
          status: 'started',
          createdAtMs: now,
          updatedAtMs: now,
        });
      },
      settleToolExecutionJournal: async (params) => {
        const key = `${params.conversationId}:${params.transcriptId}:${params.toolCallId}`;
        const existing = this.journal.get(key);
        if (!existing) return;
        existing.status = params.status;
        existing.result = params.result;
        existing.error = params.error;
        existing.updatedAtMs = Date.now();
      },
    };

    this.agentConfig = {
      resolveEffectiveRuntimeConfig: async (conversationId) => this.runtimeConfigs.get(conversationId),
    };

    this.memory = {
      getUserContextSummary: async (conversationId) => this.userContextSummaries.get(conversationId),
      recall: async ({ query, limit = 5 }) => {
        const needle = query.trim().toLowerCase();
        if (!needle) return this.memoryItems.slice(-limit);
        return this.memoryItems
          .filter((item) => item.content.toLowerCase().includes(needle))
          .slice(0, limit);
      },
      write: async (item) => {
        const created: BrainMemoryItem = {
          ...item,
          id: crypto.randomUUID(),
          createdAtMs: Date.now(),
        };
        this.memoryItems.push(created);
        return created;
      },
    };

    this.automations = {
      claimFire: async ({ automationId, scheduledAtMs }) => {
        const key = `${automationId}:${scheduledAtMs}`;
        const existing = this.automationFires.get(key);
        if (existing) {
          return { ...existing, claimed: false };
        }
        const created: BrainAutomationFireClaim = {
          claimed: true,
          fireId: crypto.randomUUID(),
          status: 'pending',
        };
        this.automationFires.set(key, created);
        return created;
      },
      recordFireOutcome: async (fireId, outcome) => {
        for (const claim of this.automationFires.values()) {
          if (claim.fireId === fireId) {
            claim.status = outcome.status;
            return;
          }
        }
      },
    };
  }

  // ── Test & host helpers ────────────────────────────────────────────────────

  setSessionMetadata(meta: BrainSessionMetadata): void {
    this.sessionMeta.set(meta.conversationId, meta);
  }

  setSessionInput(conversationId: string, runId: string, snapshot: BrainSessionInputSnapshot): void {
    this.sessionInputs.set(`${conversationId}:${runId}`, snapshot);
  }

  setInteractionPolicy(conversationId: string, policy: BrainInteractionPolicy): void {
    this.interactionPolicies.set(conversationId, policy);
  }

  setRuntimeConfig(conversationId: string, config: BrainAgentRuntimeConfig): void {
    this.runtimeConfigs.set(conversationId, config);
  }

  setClarificationSuspended(conversationId: string, runId: string, wait: BrainActiveClarification): void {
    this.clarificationWaits.set(conversationId, { runId, wait });
  }

  clearClarificationSuspended(conversationId: string): void {
    this.clarificationWaits.delete(conversationId);
  }

  setClarificationResumeInput(conversationId: string, runId: string, content: string): void {
    this.clarificationResumes.set(`${conversationId}:${runId}`, { content });
  }

  setSecretSuspended(conversationId: string, runId: string, suspended: boolean): void {
    const key = `${conversationId}:${runId}`;
    if (suspended) this.secretWaits.add(key);
    else this.secretWaits.delete(key);
  }

  setConnectionSuspended(conversationId: string, runId: string, suspended: boolean): void {
    const key = `${conversationId}:${runId}`;
    if (suspended) this.connectionWaits.add(key);
    else this.connectionWaits.delete(key);
  }

  setUserContextSummary(conversationId: string, summary: string): void {
    this.userContextSummaries.set(conversationId, summary);
  }

  listToolJournalEntries(conversationId?: string): BrainToolJournalEntry[] {
    const all = [...this.journal.values()];
    return conversationId ? all.filter((entry) => entry.conversationId === conversationId) : all;
  }

  listTranscriptRows(conversationId: string): TranscriptStoredRow[] {
    return [...(this.transcriptRows.get(conversationId) ?? [])];
  }
}

export type { BrainToolJournalStatus, BrainToolSideEffectLevel };
