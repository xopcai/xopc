import { randomUUID } from 'node:crypto';

import type { AgentMessage, ThinkingLevel } from '@earendil-works/pi-agent-core';

import type { InMemoryTranscriptRuntime } from '../../agent/embedded/transcript-runtime.js';
import { evictEmbeddedSessionRunner } from '../../agent/embedded/session-runner.js';
import {
  cancelExternalInteractionsForConversation,
  clearExternalSessionApprovals,
  disposePooledExternalSession,
  revokeExternalSessionMcpGrant,
  type ExternalSessionBinding,
} from '../../agent/external/index.js';
import type { SessionAgentConfig } from '../../session/config-types.js';
import type { TranscriptStoredRow } from '../../session/session-context-for-llm.js';
import type { SessionMetadata } from '../../session/types.js';
import { createLogger } from '../../utils/logger.js';
import {
  createSideChatContextSnapshot,
  formatSideChatSelections,
  validateSideChatSelections,
} from './context-snapshot.js';
import {
  normalizeSideChatAgentId,
  normalizeSideChatServiceTier,
  resolveSideChatConfigForAgent,
  resolveSideChatDefaultAgentId,
} from './defaults.js';
import type { UserTurnAttachment } from '../user-turn-input.js';
import {
  MAX_SIDE_CHAT_PENDING_FOLLOW_UPS,
  type CreateSideChatInput,
  type SideChatConfig,
  type SideChatListResult,
  type SideChatPendingFollowUp,
  type SideChatSelection,
  type SideChatStatus,
  type SideChatView,
} from './types.js';

const DEFAULT_IDLE_TTL_MS = 6 * 60 * 60 * 1000;
const EXPIRED_RECORD_RETENTION_MS = 30 * 60 * 1000;
const DEFAULT_MAX_PER_CLIENT = 100;
const DEFAULT_MAX_TOTAL = 500;
const MAX_EXPIRED_RECORDS = 500;
const log = createLogger('Gateway:SideChat');

export interface SideChatExternalBindingState {
  agentId: string;
  binding: ExternalSessionBinding;
  syncedRowCount: number;
}

export interface StoredSideChatFollowUp {
  id: string;
  clientMessageId: string;
  content: string;
  attachments?: UserTurnAttachment[];
  version: number;
  createdAt: string;
}

interface SideChatEntry extends Omit<SideChatView, 'pendingFollowUps'> {
  runtime: InMemoryTranscriptRuntime;
  parentMetadata: SessionMetadata;
  parentConfig: SessionAgentConfig | null;
  workspacePath: string;
  externalBinding?: SideChatExternalBindingState;
  followUps: StoredSideChatFollowUp[];
  queuePaused: boolean;
}

export interface SideChatPromotionSnapshot {
  id: string;
  parentMetadata: SessionMetadata;
  parentConfig: SessionAgentConfig | null;
  context: SideChatView['context'];
  config: SideChatConfig;
  contextMessages: AgentMessage[];
  conversationRows: TranscriptStoredRow[];
  externalBinding?: SideChatExternalBindingState;
}

export interface SideChatExecutionSnapshot {
  id: string;
  parentConversationId: string;
  runtime: InMemoryTranscriptRuntime;
  parentMetadata: SessionMetadata;
  parentConfig: SessionAgentConfig | null;
  workspacePath: string;
  config: SideChatConfig;
  externalBinding?: SideChatExternalBindingState;
}

export class SideChatError extends Error {
  constructor(
    message: string,
    readonly code: 'INVALID_REQUEST' | 'NOT_FOUND' | 'PARENT_NOT_FOUND' | 'LIMIT_REACHED' | 'CAPACITY_REACHED' | 'CONFLICT' | 'EXPIRED',
    readonly reason?: 'idle' | 'waiting',
  ) {
    super(message);
  }
}

export interface EphemeralSideChatManagerOptions {
  getParentMetadata: (conversationId: string) => Promise<SessionMetadata | null>;
  getParentConfig?: (conversationId: string) => Promise<SessionAgentConfig | null>;
  loadParentMessages: (conversationId: string) => Promise<AgentMessage[]>;
  getDefaultModelRef: (conversationId: string) => string | Promise<string>;
  getDefaultThinkingLevel?: (conversationId: string) => ThinkingLevel | Promise<ThinkingLevel>;
  getSessionModelRef?: (conversationId: string) => string;
  getSessionThinkingLevel?: (conversationId: string) => ThinkingLevel;
  getWorkspacePath: (metadata: SessionMetadata) => string;
  idleTtlMs?: number;
  maxPerClient?: number;
  maxTotal?: number;
  now?: () => number;
  startSweepTimer?: boolean;
  onBeforeDispose?: (sideChatId: string, clientInstanceId: string, messages: AgentMessage[]) => void | Promise<void>;
  onExpired?: (sideChatId: string, clientInstanceId: string, reason: 'idle' | 'waiting') => void;
}

export class EphemeralSideChatManager {
  private readonly entries = new Map<string, SideChatEntry>();
  private readonly reservations = new Map<string, number>();
  private readonly expired = new Map<string, { clientInstanceId: string; reason: 'idle' | 'waiting'; removeAt: number }>();
  private readonly disposals = new Map<string, { clientInstanceId: string; promise: Promise<boolean> }>();
  private stopped = false;
  private readonly now: () => number;
  private readonly idleTtlMs: number;
  private readonly maxPerClient: number;
  private readonly maxTotal: number;
  private readonly sweepTimer: ReturnType<typeof setInterval> | null;

  constructor(private readonly options: EphemeralSideChatManagerOptions) {
    this.now = options.now ?? Date.now;
    this.idleTtlMs = options.idleTtlMs ?? DEFAULT_IDLE_TTL_MS;
    this.maxPerClient = options.maxPerClient ?? DEFAULT_MAX_PER_CLIENT;
    this.maxTotal = options.maxTotal ?? DEFAULT_MAX_TOTAL;
    this.sweepTimer = options.startSweepTimer === false
      ? null
      : setInterval(() => {
          void this.sweepExpired().catch((err) => {
            log.warn({ err, phase: 'side_chat_sweep' }, 'Side chat expiry sweep failed');
          });
        }, Math.min(this.idleTtlMs, 60_000));
    this.sweepTimer?.unref();
  }

  async create(input: CreateSideChatInput): Promise<SideChatView> {
    const parentConversationId = input.parentConversationId.trim();
    const clientInstanceId = input.clientInstanceId.trim();
    if (!parentConversationId || !clientInstanceId) {
      throw new SideChatError('parentConversationId and clientInstanceId are required', 'INVALID_REQUEST');
    }
    await this.sweepExpired();
    if (this.stopped || this.entries.size + [...this.reservations.values()].reduce((a, b) => a + b, 0) >= this.maxTotal) {
      throw new SideChatError('The side chat capacity has been reached', 'CAPACITY_REACHED');
    }
    const activeForClient = [...this.entries.values()].filter((entry) => entry.clientInstanceId === clientInstanceId);
    if (activeForClient.length + (this.reservations.get(clientInstanceId) ?? 0) >= this.maxPerClient) {
      throw new SideChatError(`A client can have at most ${this.maxPerClient} side chats`, 'LIMIT_REACHED');
    }

    this.reservations.set(clientInstanceId, (this.reservations.get(clientInstanceId) ?? 0) + 1);
    try {
      return await this.createEntry({ ...input, parentConversationId, clientInstanceId });
    } finally {
      const remaining = (this.reservations.get(clientInstanceId) ?? 1) - 1;
      if (remaining) this.reservations.set(clientInstanceId, remaining);
      else this.reservations.delete(clientInstanceId);
    }
  }

  private async createEntry(input: CreateSideChatInput): Promise<SideChatView> {
    const { parentConversationId, clientInstanceId } = input;
    const metadata = await this.options.getParentMetadata(parentConversationId);
    if (!metadata || !metadata.transcriptId) throw new SideChatError('Parent session not found', 'PARENT_NOT_FOUND');
    const parentMessages = await this.options.loadParentMessages(parentConversationId);
    const parentConfig = await this.options.getParentConfig?.(parentConversationId) ?? null;
    const { InMemoryTranscriptRuntime } = await import('../../agent/embedded/transcript-runtime.js');
    if (this.stopped) throw new SideChatError('Gateway is stopping', 'CAPACITY_REACHED');
    let selections;
    try {
      selections = validateSideChatSelections(input.selections);
    } catch (error) {
      throw new SideChatError(error instanceof Error ? error.message : 'Invalid selections', 'INVALID_REQUEST');
    }
    const now = this.now();
    const createdAt = new Date(now).toISOString();
    const id = randomUUID();
    const workspacePath = this.options.getWorkspacePath(metadata);
    const runtime = new InMemoryTranscriptRuntime({
      runtimeId: `${parentConversationId}:side-chat:${id}`,
      cwd: workspacePath,
      initialMessages: structuredClone(parentMessages),
    });
    const selectionContext = formatSideChatSelections(selections);
    if (selectionContext) {
      runtime.openSessionManager(workspacePath).appendCustomMessageEntry(
        'side-chat-selection',
        selectionContext,
        false,
      );
    }
    runtime.captureBaseline();
    const resolvedAgent = resolveSideChatDefaultAgentId(metadata, input.config?.agentId);
    if (!resolvedAgent.ok) {
      throw new SideChatError(resolvedAgent.error, 'INVALID_REQUEST');
    }
    const parentAgentId = metadata.routing?.agentId?.trim() || metadata.agentId;
    const resolvedConfig = await resolveSideChatConfigForAgent({
      agentId: resolvedAgent.agentId,
      parentConversationId,
      parentAgentId,
      parentConfig,
      requestedModelRef: input.config?.modelRef,
      requestedThinkingLevel: input.config?.thinkingLevel,
      requestedServiceTier: input.config?.serviceTier,
      hasRequestedServiceTier: input.config?.serviceTier !== undefined,
      strictModelValidation: false,
      getDefaultModelRef: this.options.getDefaultModelRef,
      getDefaultThinkingLevel: this.options.getDefaultThinkingLevel,
      getSessionModelRef: this.options.getSessionModelRef,
      getSessionThinkingLevel: this.options.getSessionThinkingLevel,
    });
    if (!resolvedConfig.ok) {
      throw new SideChatError(resolvedConfig.error, 'INVALID_REQUEST');
    }
    const config: SideChatConfig = resolvedConfig.config;
    const entry: SideChatEntry = {
      id,
      parentConversationId,
      clientInstanceId,
      status: 'idle',
      createdAt,
      lastActiveAt: createdAt,
      lastSeenAt: createdAt,
      expiresAt: new Date(now + this.idleTtlMs).toISOString(),
      messageCount: 0,
      context: createSideChatContextSnapshot({
        parentConversationId,
        parentTranscriptId: metadata.transcriptId,
        parentMessages,
        selections,
        createdAt,
      }),
      config,
      runtime,
      parentMetadata: structuredClone(metadata),
      parentConfig: structuredClone(parentConfig),
      workspacePath,
      followUps: [],
      queuePaused: false,
    };
    this.entries.set(id, entry);
    return this.toView(entry);
  }

  get(id: string, clientInstanceId: string): SideChatView {
    return this.toView(this.requireEntry(id, clientInstanceId));
  }

  async listByClient(clientInstanceId: string, parentConversationId?: string): Promise<SideChatListResult> {
    const normalizedClientId = clientInstanceId.trim();
    if (!normalizedClientId) {
      throw new SideChatError('clientInstanceId is required', 'INVALID_REQUEST');
    }
    const normalizedParentId = parentConversationId?.trim() || undefined;
    await this.sweepExpired();
    const now = this.now();
    const views = [...this.entries.values()]
      .filter((entry) => (
        entry.clientInstanceId === normalizedClientId
        && entry.status !== 'closing'
        && (!normalizedParentId || entry.parentConversationId === normalizedParentId)
      ))
      .sort((a, b) => Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt))
      .map((entry) => {
        const messages = entry.runtime.loadConversationMessages();
        entry.messageCount = messages.length;
        return this.toView(entry, messages);
      });
    return {
      sideChats: views,
      limit: this.maxPerClient,
      serverNow: new Date(now).toISOString(),
    };
  }

  getRuntime(id: string, clientInstanceId: string): InMemoryTranscriptRuntime {
    return this.requireEntry(id, clientInstanceId).runtime;
  }

  getExecutionSnapshot(id: string, clientInstanceId: string): SideChatExecutionSnapshot {
    const entry = this.requireEntry(id, clientInstanceId);
    return {
      id: entry.id,
      parentConversationId: entry.parentConversationId,
      runtime: entry.runtime,
      parentMetadata: structuredClone(entry.parentMetadata),
      parentConfig: structuredClone(entry.parentConfig),
      workspacePath: entry.workspacePath,
      config: structuredClone(entry.config),
      ...(entry.externalBinding ? { externalBinding: structuredClone(entry.externalBinding) } : {}),
    };
  }

  setExternalBinding(
    id: string,
    clientInstanceId: string,
    state: SideChatExternalBindingState | undefined,
  ): void {
    const entry = this.entries.get(id);
    if (!entry || entry.clientInstanceId !== clientInstanceId) return;
    entry.externalBinding = state ? structuredClone(state) : undefined;
  }

  getMessages(id: string, clientInstanceId: string): AgentMessage[] {
    const entry = this.requireEntry(id, clientInstanceId);
    const messages = entry.runtime.loadConversationMessages();
    entry.messageCount = messages.length;
    return structuredClone(messages);
  }

  beginPromotion(id: string, clientInstanceId: string): SideChatPromotionSnapshot {
    const entry = this.requireEntry(id, clientInstanceId);
    if (entry.status !== 'idle') throw new SideChatError('Side chat is busy', 'CONFLICT');
    const conversationRows = entry.runtime.loadConversationRows();
    if (entry.runtime.loadConversationMessages().length === 0) {
      throw new SideChatError('Side chat has no messages to save', 'INVALID_REQUEST');
    }
    entry.status = 'promoting';
    entry.expiresAt = null;
    return structuredClone({
      id: entry.id,
      parentMetadata: entry.parentMetadata,
      parentConfig: entry.parentConfig,
      context: entry.context,
      config: entry.config,
      contextMessages: entry.runtime.loadBaselineMessages(),
      conversationRows,
      ...(entry.externalBinding ? { externalBinding: entry.externalBinding } : {}),
    });
  }

  cancelPromotion(id: string, clientInstanceId: string): void {
    const entry = this.requireEntry(id, clientInstanceId);
    if (entry.status !== 'promoting') return;
    entry.status = 'idle';
    this.touchEntry(entry);
  }

  updateConfig(
    id: string,
    clientInstanceId: string,
    patch: Partial<Omit<SideChatConfig, 'serviceTier'>> & { serviceTier?: string | null },
  ): SideChatView {
    const entry = this.requireEntry(id, clientInstanceId);
    if (entry.status === 'promoting') throw new SideChatError('Cannot change config during promotion', 'CONFLICT');
    const nextAgentId = patch.agentId === undefined
      ? entry.config.agentId
      : normalizeSideChatAgentId(patch.agentId);
    if (!nextAgentId) throw new SideChatError('agentId cannot be empty', 'INVALID_REQUEST');
    const agentChanged = nextAgentId !== entry.config.agentId;
    if (agentChanged && entry.status !== 'idle') {
      throw new SideChatError('Cannot change agent while side chat is busy', 'CONFLICT');
    }
    if (patch.modelRef !== undefined && !normalizeOptionalString(patch.modelRef)) {
      throw new SideChatError('modelRef cannot be empty', 'INVALID_REQUEST');
    }
    const modelRef = patch.modelRef === undefined
      ? (agentChanged ? '' : entry.config.modelRef)
      : (normalizeOptionalString(patch.modelRef) ?? '');
    if (!agentChanged && !modelRef) throw new SideChatError('modelRef cannot be empty', 'INVALID_REQUEST');
    const serviceTier = patch.serviceTier !== undefined
      ? normalizeSideChatServiceTier(patch.serviceTier)
      : (agentChanged ? undefined : entry.config.serviceTier);
    entry.config = {
      agentId: nextAgentId,
      modelRef,
      thinkingLevel: patch.thinkingLevel === undefined ? entry.config.thinkingLevel : patch.thinkingLevel,
      ...(serviceTier ? { serviceTier } : {}),
    };
    return this.toView(entry);
  }

  async patchConfig(
    id: string,
    clientInstanceId: string,
    patch: {
      agentId?: string;
      modelRef?: string;
      thinkingLevel?: ThinkingLevel;
      serviceTier?: string | null;
    },
  ): Promise<SideChatView> {
    const entry = this.requireEntry(id, clientInstanceId);
    if (entry.status === 'promoting') throw new SideChatError('Cannot change config during promotion', 'CONFLICT');
    const targetAgentId = patch.agentId === undefined
      ? entry.config.agentId
      : normalizeSideChatAgentId(patch.agentId);
    if (!targetAgentId) throw new SideChatError('agentId cannot be empty', 'INVALID_REQUEST');
    const agentChanged = targetAgentId !== entry.config.agentId;
    if (agentChanged && entry.status !== 'idle') {
      throw new SideChatError('Cannot change agent while side chat is busy', 'CONFLICT');
    }
    if (patch.modelRef !== undefined && !normalizeOptionalString(patch.modelRef)) {
      throw new SideChatError('modelRef cannot be empty', 'INVALID_REQUEST');
    }
    const parentAgentId = entry.parentMetadata.routing?.agentId?.trim() || entry.parentMetadata.agentId;
    const resolved = await resolveSideChatConfigForAgent({
      agentId: targetAgentId,
      parentConversationId: entry.parentConversationId,
      parentAgentId,
      parentConfig: entry.parentConfig,
      currentConfig: entry.config,
      requestedModelRef: patch.modelRef,
      requestedThinkingLevel: patch.thinkingLevel,
      requestedServiceTier: patch.serviceTier,
      hasRequestedServiceTier: patch.serviceTier !== undefined,
      strictModelValidation: !agentChanged || patch.modelRef !== undefined,
      getDefaultModelRef: this.options.getDefaultModelRef,
      getDefaultThinkingLevel: this.options.getDefaultThinkingLevel,
      getSessionModelRef: this.options.getSessionModelRef,
      getSessionThinkingLevel: this.options.getSessionThinkingLevel,
    });
    if (!resolved.ok) {
      throw new SideChatError(resolved.error, 'INVALID_REQUEST');
    }
    const latest = this.requireEntry(id, clientInstanceId);
    if (latest.status === 'promoting') throw new SideChatError('Cannot change config during promotion', 'CONFLICT');
    if (resolved.config.agentId !== latest.config.agentId && latest.status !== 'idle') {
      throw new SideChatError('Cannot change agent while side chat is busy', 'CONFLICT');
    }
    latest.config = resolved.config;
    return this.toView(latest);
  }

  heartbeat(id: string, clientInstanceId: string): SideChatView {
    const entry = this.requireEntry(id, clientInstanceId);
    entry.lastSeenAt = new Date(this.now()).toISOString();
    return this.toView(entry);
  }

  extend(id: string, clientInstanceId: string): SideChatView {
    const entry = this.requireEntry(id, clientInstanceId);
    this.touchEntry(entry);
    return this.toView(entry);
  }

  setStatus(id: string, clientInstanceId: string, status: SideChatStatus, runId?: string): SideChatView {
    const entry = this.requireEntry(id, clientInstanceId);
    entry.status = status;
    if (runId) entry.runId = runId;
    if (status === 'idle') entry.runId = undefined;
    if (status === 'idle' || status === 'running') entry.clarification = undefined;
    this.touchEntry(entry);
    return this.toView(entry);
  }

  waitForInput(id: string, clientInstanceId: string, clarification: NonNullable<SideChatView['clarification']>, status: 'waiting-input' | 'waiting-approval' = 'waiting-input'): void {
    this.setStatus(id, clientInstanceId, status);
    this.requireEntry(id, clientInstanceId).clarification = clarification;
  }

  hasPendingFollowUps(id: string, clientInstanceId: string): boolean {
    const entry = this.entries.get(id);
    return Boolean(entry && entry.clientInstanceId === clientInstanceId && entry.followUps.length > 0);
  }

  enqueueFollowUp(
    id: string,
    clientInstanceId: string,
    input: { content: string; attachments?: UserTurnAttachment[]; clientMessageId?: string },
  ): { item: SideChatPendingFollowUp; view: SideChatView } {
    const entry = this.requireEntry(id, clientInstanceId);
    if (entry.status === 'promoting' || entry.status === 'closing') {
      throw new SideChatError('Side chat is busy', 'CONFLICT');
    }
    const content = input.content.trim();
    const attachments = normalizeFollowUpAttachments(input.attachments);
    if (!content && !attachments?.length) {
      throw new SideChatError('content or attachments are required', 'INVALID_REQUEST');
    }
    if (entry.followUps.length >= MAX_SIDE_CHAT_PENDING_FOLLOW_UPS) {
      throw new SideChatError(
        `At most ${MAX_SIDE_CHAT_PENDING_FOLLOW_UPS} follow-up messages can be queued`,
        'INVALID_REQUEST',
      );
    }
    const stored: StoredSideChatFollowUp = {
      id: randomUUID(),
      clientMessageId: input.clientMessageId?.trim() || randomUUID(),
      content,
      ...(attachments?.length ? { attachments } : {}),
      version: 1,
      createdAt: new Date(this.now()).toISOString(),
    };
    entry.followUps.push(stored);
    this.touchEntry(entry);
    return {
      item: projectPendingFollowUp(stored),
      view: this.toView(entry),
    };
  }

  updateFollowUp(
    id: string,
    clientInstanceId: string,
    inputId: string,
    patch: {
      version?: number;
      content?: string;
      attachments?: UserTurnAttachment[];
      position?: number;
    },
  ): SideChatView {
    const entry = this.requireEntry(id, clientInstanceId);
    if (entry.status === 'promoting' || entry.status === 'closing') {
      throw new SideChatError('Side chat is busy', 'CONFLICT');
    }
    const index = entry.followUps.findIndex((item) => item.id === inputId);
    if (index < 0) {
      throw new SideChatError('Queued follow-up not found', 'NOT_FOUND');
    }
    const item = entry.followUps[index]!;
    if (patch.version !== undefined && item.version !== patch.version) {
      throw new SideChatError('Queued follow-up changed', 'CONFLICT');
    }
    let changed = false;
    if (patch.content !== undefined || patch.attachments !== undefined) {
      const nextContent = patch.content !== undefined ? patch.content.trim() : item.content;
      const nextAttachments = patch.attachments !== undefined
        ? mergeFollowUpAttachments(patch.attachments, item.attachments)
        : item.attachments;
      if (!nextContent && !nextAttachments?.length) {
        throw new SideChatError('content or attachments are required', 'INVALID_REQUEST');
      }
      item.content = nextContent;
      item.attachments = nextAttachments?.length ? nextAttachments : undefined;
      changed = true;
    }
    if (patch.position !== undefined) {
      const target = Math.max(0, Math.min(Math.trunc(patch.position), entry.followUps.length - 1));
      if (target !== index) {
        entry.followUps.splice(index, 1);
        entry.followUps.splice(target, 0, item);
        changed = true;
      }
    }
    if (changed) {
      item.version += 1;
      this.touchEntry(entry);
    }
    return this.toView(entry);
  }

  removeFollowUp(id: string, clientInstanceId: string, inputId: string, version?: number): SideChatView {
    const entry = this.requireEntry(id, clientInstanceId);
    if (entry.status === 'promoting' || entry.status === 'closing') {
      throw new SideChatError('Side chat is busy', 'CONFLICT');
    }
    const index = entry.followUps.findIndex((item) => item.id === inputId);
    if (index < 0) {
      throw new SideChatError('Queued follow-up not found', 'NOT_FOUND');
    }
    const item = entry.followUps[index]!;
    if (version !== undefined && item.version !== version) {
      throw new SideChatError('Queued follow-up changed', 'CONFLICT');
    }
    entry.followUps.splice(index, 1);
    if (entry.followUps.length === 0) entry.queuePaused = false;
    this.touchEntry(entry);
    return this.toView(entry);
  }

  takeNextFollowUp(id: string, clientInstanceId: string): StoredSideChatFollowUp | null {
    const entry = this.entries.get(id);
    if (!entry || entry.clientInstanceId !== clientInstanceId || entry.status === 'closing' || entry.status === 'promoting') {
      return null;
    }
    if (entry.queuePaused || entry.followUps.length === 0) return null;
    const next = entry.followUps.shift()!;
    if (entry.followUps.length === 0) entry.queuePaused = false;
    return structuredClone(next);
  }

  takeFollowUpById(id: string, clientInstanceId: string, inputId: string, version?: number): StoredSideChatFollowUp {
    const entry = this.requireEntry(id, clientInstanceId);
    if (entry.status === 'promoting' || entry.status === 'closing') {
      throw new SideChatError('Side chat is busy', 'CONFLICT');
    }
    const index = entry.followUps.findIndex((item) => item.id === inputId);
    if (index < 0) {
      throw new SideChatError('Queued follow-up not found', 'NOT_FOUND');
    }
    const item = entry.followUps[index]!;
    if (version !== undefined && item.version !== version) {
      throw new SideChatError('Queued follow-up changed', 'CONFLICT');
    }
    entry.followUps.splice(index, 1);
    if (entry.followUps.length === 0) entry.queuePaused = false;
    this.touchEntry(entry);
    return structuredClone(item);
  }

  restoreFollowUpToFront(id: string, clientInstanceId: string, item: StoredSideChatFollowUp): SideChatView | null {
    const entry = this.entries.get(id);
    if (!entry || entry.clientInstanceId !== clientInstanceId || entry.status === 'closing') return null;
    entry.followUps.unshift(structuredClone(item));
    return this.toView(entry);
  }

  setQueuePaused(id: string, clientInstanceId: string, paused: boolean): SideChatView {
    const entry = this.requireEntry(id, clientInstanceId);
    if (entry.status === 'promoting' || entry.status === 'closing') {
      throw new SideChatError('Side chat is busy', 'CONFLICT');
    }
    entry.queuePaused = paused && entry.followUps.length > 0;
    this.touchEntry(entry);
    return this.toView(entry);
  }

  async dispose(id: string, clientInstanceId: string): Promise<boolean> {
    const entry = this.entries.get(id);
    if (entry?.clientInstanceId === clientInstanceId && entry.status === 'promoting') {
      throw new SideChatError('Side chat is being saved', 'CONFLICT');
    }
    return this.disposeEntry(id, clientInstanceId);
  }

  disposePromoted(id: string, clientInstanceId: string): Promise<boolean> {
    return this.disposeEntry(id, clientInstanceId);
  }

  private async disposeEntry(id: string, clientInstanceId: string): Promise<boolean> {
    const entry = this.entries.get(id);
    if (!entry) {
      const pending = this.disposals.get(id);
      return pending?.clientInstanceId === clientInstanceId ? pending.promise : false;
    }
    if (entry.clientInstanceId !== clientInstanceId) return false;
    entry.status = 'closing';
    const messages = entry.runtime.loadConversationMessages();
    this.entries.delete(id);
    const cleanup = (async () => {
      try {
        await this.runBeforeDispose(id, clientInstanceId, messages);
        cancelExternalInteractionsForConversation(entry.runtime.runtimeId);
        await disposePooledExternalSession(entry.runtime.runtimeId, true).catch(() => {});
        revokeExternalSessionMcpGrant(entry.runtime.runtimeId);
        clearExternalSessionApprovals(entry.runtime.runtimeId);
        await evictEmbeddedSessionRunner(entry.runtime.runtimeId, 'side_chat_dispose');
        return true;
      } finally {
        this.disposals.delete(id);
      }
    })();
    this.disposals.set(id, { clientInstanceId, promise: cleanup });
    return cleanup;
  }

  async disposeClient(clientInstanceId: string): Promise<number> {
    const ids = [...this.entries.values()]
      .filter((entry) => entry.clientInstanceId === clientInstanceId && entry.status !== 'promoting')
      .map((entry) => entry.id);
    await Promise.all(ids.map((id) => this.disposeEntry(id, clientInstanceId)));
    return ids.length;
  }

  async disposeByParent(parentConversationId: string): Promise<number> {
    const normalizedParentId = parentConversationId.trim();
    if (!normalizedParentId) return 0;
    const targets = [...this.entries.values()]
      .filter((entry) => entry.parentConversationId === normalizedParentId && entry.status !== 'promoting')
      .map((entry) => ({ id: entry.id, clientInstanceId: entry.clientInstanceId }));
    await Promise.all(targets.map(({ id, clientInstanceId }) => this.disposeEntry(id, clientInstanceId)));
    return targets.length;
  }

  async sweepExpired(at = this.now()): Promise<number> {
    this.pruneExpiredRecords(at);
    const expired = [...this.entries.values()].filter((entry) => this.isExpired(entry, at));
    await Promise.all(expired.map((entry) => this.expireEntry(entry)));
    return expired.length;
  }

  async disposeAll(): Promise<void> {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.stopped = true;
    const entries = [...this.entries.values()];
    await Promise.all(entries.map((entry) => this.disposeEntry(entry.id, entry.clientInstanceId)));
    await Promise.all([...this.disposals.values()].map((entry) => entry.promise));
    this.expired.clear();
  }

  private requireEntry(id: string, clientInstanceId: string): SideChatEntry {
    const entry = this.entries.get(id);
    if (entry && entry.clientInstanceId !== clientInstanceId) {
      log.warn({ sideChatId: id, reason: 'client_mismatch', activeCount: this.entries.size }, 'Side chat lookup rejected: client instance mismatch');
      throw new SideChatError('Side chat not found', 'NOT_FOUND');
    }
    if (entry && this.isExpired(entry, this.now())) {
      void this.expireEntry(entry).catch((err) => log.warn({ err, sideChatId: id }, 'Side chat expiry cleanup failed'));
    } else if (entry) return entry;
    this.pruneExpiredRecords(this.now());
    const expired = this.expired.get(id);
    if (expired?.clientInstanceId === clientInstanceId) {
      log.info({ sideChatId: id, reason: expired.reason }, `Side chat lookup hit expired record (${expired.reason})`);
      throw new SideChatError('Side chat expired', 'EXPIRED', expired.reason);
    }
    log.warn({ sideChatId: id, reason: 'missing_entry', activeCount: this.entries.size }, 'Side chat lookup returned not found');
    throw new SideChatError('Side chat not found', 'NOT_FOUND');
  }

  private isExpired(entry: SideChatEntry, at: number): boolean {
    return entry.status !== 'running' && entry.expiresAt !== null && Date.parse(entry.expiresAt) <= at;
  }

  private expireEntry(entry: SideChatEntry): Promise<boolean> {
    const reason = entry.status.startsWith('waiting-') ? 'waiting' : 'idle';
    this.expired.set(entry.id, { clientInstanceId: entry.clientInstanceId, reason, removeAt: this.now() + EXPIRED_RECORD_RETENTION_MS });
    this.pruneExpiredRecords(this.now());
    const cleanup = this.disposeEntry(entry.id, entry.clientInstanceId);
    try {
      this.options.onExpired?.(entry.id, entry.clientInstanceId, reason);
    } catch (err) {
      log.warn({ err, sideChatId: entry.id }, 'Side chat expiry notification failed');
    }
    return cleanup;
  }

  private pruneExpiredRecords(at: number): void {
    for (const [id, entry] of this.expired) if (entry.removeAt <= at) this.expired.delete(id);
    while (this.expired.size > MAX_EXPIRED_RECORDS) this.expired.delete(this.expired.keys().next().value!);
  }

  private toView(entry: SideChatEntry, preloadedMessages?: AgentMessage[]): SideChatView {
    const {
      runtime,
      parentMetadata,
      parentConfig: _parentConfig,
      workspacePath: _workspacePath,
      externalBinding: _externalBinding,
      followUps,
      queuePaused,
      ...view
    } = entry;
    const messages = preloadedMessages ?? runtime.loadConversationMessages();
    const parentTitle = normalizeOptionalString(parentMetadata.name);
    const preview = deriveSideChatPreview(messages, entry.context.selections);
    return structuredClone({
      ...view,
      messageCount: messages.length,
      pendingFollowUps: followUps.map(projectPendingFollowUp),
      queuePaused,
      ...(parentTitle ? { parentTitle } : {}),
      ...(preview ? { preview } : {}),
      serverNow: new Date(this.now()).toISOString(),
    });
  }

  private touchEntry(entry: SideChatEntry): void {
    const now = this.now();
    entry.lastActiveAt = new Date(now).toISOString();
    entry.expiresAt = entry.status === 'running' ? null : new Date(now + this.idleTtlMs).toISOString();
  }

  private async runBeforeDispose(id: string, clientInstanceId: string, messages: AgentMessage[]): Promise<void> {
    try {
      await this.options.onBeforeDispose?.(id, clientInstanceId, messages);
    } catch (err) {
      log.warn({ err, sideChatId: id, phase: 'side_chat_abort' }, 'Side chat run cleanup failed');
    }
  }
}

function normalizeOptionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function normalizeFollowUpAttachments(
  attachments: UserTurnAttachment[] | undefined,
): UserTurnAttachment[] | undefined {
  if (!attachments?.length) return undefined;
  return attachments.map((attachment) => ({
    ...structuredClone(attachment),
    id: attachment.id?.trim() || randomUUID(),
  }));
}

function mergeFollowUpAttachments(
  incoming: UserTurnAttachment[] | undefined,
  existing: UserTurnAttachment[] | undefined,
): UserTurnAttachment[] | undefined {
  if (!incoming?.length) return undefined;
  const existingById = new Map<string, UserTurnAttachment>();
  for (const attachment of existing ?? []) {
    if (attachment.id) existingById.set(attachment.id, attachment);
  }
  return incoming.map((attachment) => {
    const id = attachment.id?.trim() || randomUUID();
    const prior = existingById.get(id);
    const hasInlineData = typeof attachment.data === 'string' && attachment.data.length > 0;
    return {
      ...structuredClone(attachment),
      id,
      ...(!hasInlineData && prior?.data ? { data: prior.data } : {}),
      ...(!attachment.uri && prior?.uri ? { uri: prior.uri } : {}),
    };
  });
}

function projectPendingFollowUp(item: StoredSideChatFollowUp): SideChatPendingFollowUp {
  return {
    id: item.id,
    clientMessageId: item.clientMessageId,
    content: item.content,
    ...(item.attachments?.length
      ? {
          attachments: item.attachments.map(({ data: _data, workspaceRelativePath: _path, ...rest }) => rest),
        }
      : {}),
    version: item.version,
    status: 'queued',
    createdAt: item.createdAt,
  };
}

const SIDE_CHAT_PREVIEW_MAX_CHARS = 80;

function trimSideChatPreview(raw: string): string | undefined {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) return undefined;
  return collapsed.length > SIDE_CHAT_PREVIEW_MAX_CHARS
    ? `${collapsed.slice(0, SIDE_CHAT_PREVIEW_MAX_CHARS - 1).trimEnd()}…`
    : collapsed;
}

function extractAgentMessageText(message: AgentMessage): string {
  const content = (message as { content?: unknown }).content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((part): part is { type: 'text'; text: string } => (
      Boolean(part && typeof part === 'object' && (part as { type?: unknown }).type === 'text'
        && typeof (part as { text?: unknown }).text === 'string')
    ))
    .map((part) => part.text)
    .join(' ');
}

function deriveSideChatPreview(messages: AgentMessage[], selections: SideChatSelection[]): string | undefined {
  const firstUser = messages.find((msg) => (msg as { role?: unknown }).role === 'user');
  if (firstUser) {
    const text = trimSideChatPreview(extractAgentMessageText(firstUser));
    if (text) return text;
  }
  const firstSelection = selections[0];
  if (!firstSelection) return undefined;
  if (firstSelection.type === 'text' || firstSelection.type === 'file-range') {
    return trimSideChatPreview(firstSelection.text);
  }
  if (firstSelection.type === 'message') {
    return trimSideChatPreview(firstSelection.content);
  }
  if (firstSelection.type === 'diff') {
    return trimSideChatPreview(firstSelection.path || firstSelection.label || firstSelection.diff);
  }
  return undefined;
}

export function parseThinkingLevel(value: unknown): ThinkingLevel | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const levels = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
  if (typeof value !== 'string' || !levels.has(value)) {
    throw new SideChatError('Invalid thinkingLevel', 'INVALID_REQUEST');
  }
  return value as ThinkingLevel;
}
