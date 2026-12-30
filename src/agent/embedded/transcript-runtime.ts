import crypto from 'node:crypto';

import type { AgentMessage } from '@earendil-works/pi-agent-core';
import { SessionManager } from '@earendil-works/pi-coding-agent';
import type { Api, Model } from '@earendil-works/pi-ai';

import {
  SessionCompactor,
  type CompactionExecutionOptions,
  type CompactionResult,
} from '../compaction/compaction.js';
import type { SessionStore } from '../../session/store.js';
import { buildSessionContextForLlm, type XopcTranscriptCompactionEntry } from '../../session/session-context-for-llm.js';
import type { TranscriptSourceEntry } from '../../storage/sqlite/transcript-repository.js';
import { openSqliteHydratingSessionManager } from './sqlite-hydrating-session-manager.js';

export interface EmbeddedTranscriptRuntime {
  readonly runtimeId: string;
  readonly transcriptId: string;
  readonly persistent: boolean;

  openSessionManager(cwd: string): SessionManager;
  loadMessages(): Promise<AgentMessage[]>;
  compact(
    messages: AgentMessage[],
    model: Model<Api>,
    instructions?: string,
    force?: boolean,
    options?: CompactionExecutionOptions,
  ): Promise<CompactionResult>;
}

export async function createSqliteTranscriptRuntime(params: {
  conversationId: string;
  sessionStore: SessionStore;
}): Promise<EmbeddedTranscriptRuntime> {
  const identity = await params.sessionStore.resolveTranscriptPath(params.conversationId);
  return {
    runtimeId: params.conversationId,
    transcriptId: identity.transcriptId,
    persistent: true,
    openSessionManager: (cwd) => openSqliteHydratingSessionManager({
      conversationId: params.conversationId,
      transcriptId: identity.transcriptId,
      cwd,
    }),
    loadMessages: () => params.sessionStore.load(params.conversationId),
    compact: (messages, model, instructions, force, options) =>
      params.sessionStore.compact(
        params.conversationId,
        messages,
        model,
        instructions,
        force,
        options,
      ),
  };
}

export class InMemoryTranscriptRuntime implements EmbeddedTranscriptRuntime {
  readonly persistent = false;
  readonly runtimeId: string;
  readonly transcriptId: string;

  private readonly sessionManager: SessionManager;
  private readonly compactor = new SessionCompactor();
  private readonly compactionRows = new Map<string, XopcTranscriptCompactionEntry>();
  private baselineEntryCount = 0;
  private onMessageAppended?: (message: AgentMessage) => void;

  constructor(params: {
    runtimeId: string;
    cwd: string;
    initialMessages?: readonly AgentMessage[];
  }) {
    this.runtimeId = params.runtimeId;
    this.transcriptId = crypto.randomUUID();
    this.sessionManager = SessionManager.inMemory(params.cwd, { id: this.transcriptId });
    for (const message of params.initialMessages ?? []) {
      if (message.role === 'compactionSummary') {
        this.sessionManager.appendCustomMessageEntry(
          'side-chat-parent-compaction',
          `The parent conversation was compacted into this summary:\n\n${message.summary}`,
          false,
        );
      } else if (message.role === 'branchSummary') {
        this.sessionManager.appendCustomMessageEntry(
          'side-chat-parent-branch',
          `The parent conversation includes this branch summary:\n\n${message.summary}`,
          false,
        );
      } else {
        this.sessionManager.appendMessage(message);
      }
    }
    this.captureBaseline();
    const baseAppend = this.sessionManager.appendMessage.bind(this.sessionManager);
    this.sessionManager.appendMessage = ((message: Parameters<SessionManager['appendMessage']>[0]) => {
      const id = baseAppend(message);
      this.onMessageAppended?.(message as AgentMessage);
      return id;
    }) as SessionManager['appendMessage'];
  }

  setOnMessageAppended(listener?: (message: AgentMessage) => void): () => void {
    this.onMessageAppended = listener;
    return () => {
      if (this.onMessageAppended === listener) this.onMessageAppended = undefined;
    };
  }

  openSessionManager(_cwd: string): SessionManager {
    return this.sessionManager;
  }

  async loadMessages(): Promise<AgentMessage[]> {
    return buildSessionContextForLlm(this.sourceEntries().map((entry) => entry.row));
  }

  captureBaseline(): void {
    this.baselineEntryCount = this.sessionManager.getBranch().length;
  }

  loadConversationMessages(): AgentMessage[] {
    return this.sessionManager
      .getBranch()
      .slice(this.baselineEntryCount)
      .flatMap((entry) => entry.type === 'message' ? [entry.message] : []);
  }

  loadBaselineMessages(): AgentMessage[] {
    return buildSessionContextForLlm(
      this.sourceEntries().slice(0, this.baselineEntryCount).map((entry) => entry.row),
    );
  }

  loadConversationRows(): TranscriptSourceEntry['row'][] {
    return structuredClone(
      this.sourceEntries().slice(this.baselineEntryCount).map((entry) => entry.row),
    );
  }

  private sourceEntries(): TranscriptSourceEntry[] {
    const branch = this.sessionManager.getBranch();
    return branch.flatMap((entry, index): TranscriptSourceEntry[] => {
      const compaction = this.compactionRows.get(entry.id);
      if (compaction) {
        return [{ entryId: entry.id, seq: index + 1, createdAt: Date.now(), row: compaction }];
      }
      if (entry.type === 'custom_message') return [{ entryId: entry.id, seq: index + 1, createdAt: Date.now(),
        row: { role: 'custom', customType: entry.customType, content: entry.content, display: entry.display } }];
      if (entry.type !== 'message') return [];
      return [{ entryId: entry.id, seq: index + 1, createdAt: Date.now(), row: entry.message }];
    });
  }

  async compact(
    _messages: AgentMessage[],
    model: Model<Api>,
    instructions?: string,
    force?: boolean,
    options?: CompactionExecutionOptions,
  ): Promise<CompactionResult> {
    const branch = this.sessionManager.getBranch();
    const sources = this.sourceEntries();
    const result = await this.compactor.compact(sources, model, instructions, force, options);
    if (!result.compacted || !result.handover || !result.audit) return result;

    options?.signal?.throwIfAborted();
    if (this.sessionManager.getBranch().at(-1)?.id !== branch.at(-1)?.id) {
      throw new Error('Session changed while compaction was running');
    }

    this.sessionManager.appendCompaction(
      result.summary,
      result.firstKeptEntryId ?? '',
      result.tokensBefore,
      {
        plannerVersion: result.plannerVersion,
        summaryModelRef: result.summaryModelRef,
        qualityAudit: result.qualityAudit,
      },
    );
    const boundary = this.sessionManager.getBranch().at(-1);
    if (boundary) {
      this.compactionRows.set(boundary.id, {
        type: 'compaction',
        at: new Date().toISOString(),
        baseSeq: branch.length,
        plannerVersion: 3,
        summaryModelRef: result.summaryModelRef ?? 'unknown',
        qualityAudit: result.qualityAudit ?? 'disabled',
        handover: result.handover,
        audit: result.audit,
        summary: result.summary,
        messages: result.messages,
        firstKeptIndex: result.firstKeptIndex,
        tokensBefore: result.tokensBefore,
        tokensAfter: result.tokensAfter,
      });
    }
    return result;
  }
}
