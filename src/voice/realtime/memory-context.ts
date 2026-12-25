import type { AgentMessage } from '@earendil-works/pi-agent-core';

import { buildExecutionContext } from '../../agent/context/execution-context.js';
import { inferMemorySensitivity } from '../../agent/memory/sensitivity.js';
import type { Config } from '../../config/schema.js';
import {
  canUseKnowledge,
  getKnowledgeItem,
  type KnowledgeReadPolicy,
} from '../../knowledge-memory/index.js';
import {
  getIndexedMemoryEntryUpdatedAt,
  listIndexedMemoryEntries,
  searchMemoryEntries,
  type IndexedMemoryEntryRecord,
} from '../../memory-store/index-store.js';
import { getConversation, getConversationRouting } from '../../routing/session-key.js';
import { stripRuntimeContextFromUserMessage } from '../../session/user-message-display.js';
import { isVoiceAgentInstruction, isVoiceDelegationMessage } from '../../session/voice-transcript.js';
import { getSessionConfig } from '../../storage/sqlite/config-repository.js';
import { getSessionMetadata } from '../../storage/sqlite/session-repository.js';
import { resolveUserContextSessionAccess } from '../../user-context/access-policy.js';
import { onUserContextChange } from '../../user-context/changes.js';
import { getUserAssertion } from '../../user-model/index.js';
import { canUseAssertion } from '../../user-model/usage-policy.js';
import { createLogger } from '../../utils/logger.js';

const log = createLogger('Voice:Memory');

export interface VoiceMemorySnapshot {
  block: string;
  references: Array<{ kind: 'assertion' | 'knowledge' | 'memory_v2'; id: string; updatedAt: number }>;
  isCurrent: () => boolean;
  subscribe: (onChange: () => void) => () => void;
}

export function voiceMemoryEnabled(config: Config, conversationId: string): boolean {
  const parsed = getConversationRouting(conversationId);
  const conversation = getConversation(conversationId);
  const explicitlyPrivate = conversation?.sessionType === 'chat' && parsed?.peerKind === 'direct';
  const user = config.userContext;
  if (!parsed || !explicitlyPrivate || parsed.peerKind !== 'direct' || !user.enabled
    || !user.userModel.enabled || !user.contextPlanning.enabled) return false;
  const mode = getSessionConfig(conversationId)?.userContextMode;
  return mode === undefined || mode === 'enabled';
}

export function voiceMemoryQuery(history: AgentMessage[]): string {
  return history.filter((message) => message.role === 'user').filter(message => !isVoiceAgentInstruction(message) && !isVoiceDelegationMessage(message)).slice(-2).map((message) => {
    const text = typeof message.content === 'string' ? message.content : message.content
      .filter((part) => part.type === 'text').map((part) => part.type === 'text' ? part.text : '').join('\n');
    return stripRuntimeContextFromUserMessage(text).slice(-300);
  }).join('\n').slice(-600);
}

function canUseVoiceMemoryV2Entry(
  entry: Pick<IndexedMemoryEntryRecord, 'scopeType' | 'scopeId' | 'projectId' | 'cleanText'>,
  context: { agentId: string; projectId?: string },
  policy: KnowledgeReadPolicy,
): boolean {
  if (!policy.contentSources.includes('memory')) return false;
  if (['secret', 'regulated'].includes(inferMemorySensitivity(entry.cleanText))) return false;
  if (entry.scopeType === 'global') {
    return policy.scopes.includes('global');
  }
  if (entry.scopeType === 'agent') {
    return entry.scopeId === context.agentId && policy.scopes.includes('agent');
  }
  if (entry.scopeType === 'project') {
    if (!context.projectId || !policy.scopes.includes('project')) return false;
    return entry.projectId === context.projectId || entry.scopeId === context.projectId;
  }
  return false;
}

export function buildVoiceMemoryContext(input: {
  getConfig: () => Config;
  conversationId: string;
  workspaceId: string;
  projectId?: string;
  history: AgentMessage[];
  maxChars: number;
}): VoiceMemorySnapshot | undefined {
  const started = performance.now();
  try {
    const config = input.getConfig();
    const access = resolveUserContextSessionAccess(config, input.conversationId);
    if (!access.userModel || !voiceMemoryEnabled(config, input.conversationId) || input.maxChars < 128) return;
    const session = getSessionMetadata(input.conversationId);
    const agentId = session?.agentId ?? 'main';
    const workspaceOverride = getSessionConfig(input.conversationId)?.workingDirectoryOverride;
    const query = voiceMemoryQuery(input.history);
    const context = buildExecutionContext({
      query,
      agentId,
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      conversationId: input.conversationId,
      maxAssertions: 6,
      maxKnowledge: 3,
      includeKnowledge: access.knowledge,
      knowledgePolicy: access.knowledgePolicy,
    });
    const memory = { confirmedFacts: [] as string[], workingAssumptions: [] as string[], priorities: [] as string[], knowledge: [] as string[] };
    let omittedItems = 0;
    const serialize = () => JSON.stringify({ backgroundMemory: { ...memory, omittedItems } });
    if (serialize().length > input.maxChars) return;
    const references: VoiceMemorySnapshot['references'] = [];
    const seenNormalized = new Set<string>();
    const add = (target: string[], text: string, reference?: VoiceMemorySnapshot['references'][number]) => {
      const normalized = text.trim().toLowerCase();
      if (!normalized || seenNormalized.has(normalized)) return;
      target.push(text);
      // Reserve enough space for the final omission count without cutting a fact in half.
      if (serialize().length + 8 > input.maxChars) { target.pop(); omittedItems++; return; }
      seenNormalized.add(normalized);
      if (reference) references.push(reference);
    };
    // Memory V2 Markdown-indexed entries (SQLite-backed, test-isolated) take precedence when present.
    if (access.knowledge && access.knowledgePolicy.contentSources.includes('memory')) {
      const v2Context = { agentId, projectId: input.projectId };
      const v2Hits = query.trim()
        ? searchMemoryEntries(query, { agentId, projectId: input.projectId, limit: 6 })
        : [];
      const v2Profile = listIndexedMemoryEntries({
        agentId,
        kinds: ['profile'],
        limit: 4,
      });
      const v2Pinned = listIndexedMemoryEntries({
        agentId,
        projectId: input.projectId,
        kinds: ['project', 'topic'],
        pinnedOrHardRuleOnly: true,
        limit: 4,
      });
      for (const hit of v2Hits) {
        if (!canUseVoiceMemoryV2Entry(hit, v2Context, access.knowledgePolicy)) continue;
        const target = hit.docKind === 'profile' || hit.isHardRule ? memory.confirmedFacts : memory.knowledge;
        add(target, hit.cleanText, { kind: 'memory_v2', id: hit.entryKey, updatedAt: hit.updatedAt });
      }
      for (const entry of [...v2Profile, ...v2Pinned]) {
        if (!canUseVoiceMemoryV2Entry(entry, v2Context, access.knowledgePolicy)) continue;
        const target = entry.docKind === 'profile' || entry.isHardRule ? memory.confirmedFacts : memory.knowledge;
        add(target, entry.cleanText, { kind: 'memory_v2', id: entry.entryKey, updatedAt: entry.updatedAt });
      }
    }
    for (const item of [...context.assertions].sort((left, right) => Number(right.usage === 'confirmed') - Number(left.usage === 'confirmed'))) {
      add(item.usage === 'confirmed' ? memory.confirmedFacts : memory.workingAssumptions,
        item.assertion.statement, { kind: 'assertion', id: item.assertion.id, updatedAt: item.assertion.recordedAt });
    }
    for (const item of context.priorities) add(memory.priorities, `${item.rank}: ${item.targetType}/${item.targetId}`);
    for (const item of context.knowledge) add(memory.knowledge, item.content, { kind: 'knowledge', id: item.id, updatedAt: item.updatedAt });
    if (!Object.values(memory).some(items => items.length)) return;
    const block = serialize();
    const configVersion = JSON.stringify(config.userContext);
    const isCurrent = () => {
      const currentConfig = input.getConfig();
      const currentAccess = resolveUserContextSessionAccess(currentConfig, input.conversationId);
      if (!currentAccess.userModel || !voiceMemoryEnabled(currentConfig, input.conversationId)
        || getSessionConfig(input.conversationId)?.workingDirectoryOverride !== workspaceOverride
        || JSON.stringify(currentConfig.userContext) !== configVersion) return false;
      return references.every((reference) => {
        if (reference.kind === 'memory_v2') {
          return currentAccess.knowledge && getIndexedMemoryEntryUpdatedAt(reference.id) === reference.updatedAt;
        }
        if (reference.kind === 'assertion') {
          const item = getUserAssertion(reference.id);
          return Boolean(item && item.recordedAt === reference.updatedAt
            && canUseAssertion(item, Date.now(), { use: 'answer', agentId }));
        }
        const item = getKnowledgeItem(reference.id);
        return Boolean(currentAccess.knowledge && item && item.updatedAt === reference.updatedAt
          && canUseKnowledge(item, { agentId, workspaceId: input.workspaceId,
            projectId: input.projectId, conversationId: input.conversationId }, currentAccess.knowledgePolicy));
      });
    };
    log.debug({ conversationId: input.conversationId, selectedCount: references.length,
      contextChars: block.length, durationMs: performance.now() - started }, 'Native voice memory selected');
    return { block, references, isCurrent, subscribe: onChange => onUserContextChange(change => {
      if (change.kind === 'policy' || change.id === input.conversationId) onChange();
    }) };
  } catch (err) {
    log.warn({ err, conversationId: input.conversationId, durationMs: performance.now() - started },
      'Native voice memory unavailable; continuing with chat history');
    return;
  }
}
