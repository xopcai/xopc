import { channel } from 'node:diagnostics_channel';
import { retrievalLexicalSimilarity } from '../../retrieval/textFeatures.js';
import { directPreferenceClauses, observedChoiceClauses } from '../../user-model/capture/evidence-policy.js';
import { withModelUsageOrigin } from '../../providers/model-usage.js';
import { Agent, type AgentMessage, type ThinkingLevel } from '@earendil-works/pi-agent-core';
import type { Api, Model } from '@earendil-works/pi-ai';

import { stripRuntimeContextFromUserMessage } from '../../session/user-message-display.js';
import { listKnowledgeItems, getKnowledgeItem, canUseKnowledge } from '../../knowledge-memory/index.js';
import { applyKnowledgeDeletions } from '../../memory-learning/forget-capture.js';
import { prepareWorkReview, workReviewPrompt, applyWorkReviews, type WorkReviewPlan } from '../../memory-learning/work-review.js';
import { recallChoiceEvidence, recordChoiceObservations, forgetChoiceObservations } from '../../memory-learning/choice-observations.js';
import { workEvidenceIssues, mergeEvidenceRepair, observationCandidateIssue } from '../../memory-learning/evidence-repair.js';
import { applyWorkCandidates } from '../../memory-learning/work-capture.js';
import { failLearningJob, finishLearningJob, learningPolicyHash, type LearningJob } from '../../memory-learning/repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { resolveUserContextSessionAccess } from '../../user-context/access-policy.js';
import { learningTranscriptMessage } from '../../memory-learning/transcript-source.js';
import { resolveProviderApiKeySync } from '../../auth/sync-provider-auth.js';
import { extractProfileAgentId } from '../../config/agent-profile.js';
import { resolveModelIntentRef, resolveModelRouteForRole } from '../../config/agent-model-intents.js';
import type { Config } from '../../config/schema.js';
import { getApiKeySync, resolveModel } from '../../providers/index.js';
import { isLoopbackModel } from '../../providers/local-model.js';
import {
  finishContextExtractionRun,
  getSessionMetadata,
  loadCompactionSourceSnapshot,
} from '../../storage/sqlite/index.js';
import { claimRegisteredExtraction, type ExtractorId } from '../../user-context/extraction/registry.js';
import {
  emptyUserModelCaptureResult,
  executeUserModelInterpretation,
  parseUserModelInterpretation,
  type CaptureEvidence,
  type InterpretationParseFailure,
  type UserModelCaptureResult,
  type UserModelInterpretation,
} from '../../user-model/capture/index.js';
import { getAssertionSlot, listUserAssertions } from '../../user-model/repository.js';
import { extractMarkdownMemoryFromTranscript } from '../../memory-store/index.js';
import { createExtensionAwareStreamFn } from '../../providers/extension-stream-bridge.js';
import { trackAiUsageStream } from '../../usage/recorder.js';
import { createLogger } from '../../utils/logger.js';

import { extractTextContent } from '../context/workspace.js';
import { readAgentMessageContent } from '../memory/agent-message-access.js';
import { runAgentTurnWithTimeout, resolveAgentTurnTimeoutMs } from '../orchestration/run-agent-turn-with-timeout.js';
import { getAssistantTurnErrorMessage, getLastAssistantMessage, isAssistantTurnAborted, isAssistantTurnFailed } from '../orchestration/llm-turn-retry.js';

import type { BackgroundReviewSettings } from './settings.js';
import {
  buildUserModelInterpreterPrompt,
  USER_MODEL_MAINTAINER_SYSTEM_PROMPT,
  type AvailableUserAssertion,
} from './prompts.js';

const log = createLogger('UserUnderstandingMaintainer');
const interpretationDiagnostics = channel('xopc.memory.interpretation');

type EvidenceMessage = CaptureEvidence & { message: AgentMessage };

export interface RunUserModelReviewParams {
  conversationId: string;
  mainAgent: Agent;
  settings: BackgroundReviewSettings;
  workspaceId: string;
  getConfig: () => Config | undefined;
}

function isReviewMessage(value: unknown): value is AgentMessage {
  if (!value || typeof value !== 'object') return false;
  const role = (value as { role?: unknown }).role;
  return role === 'user' || role === 'assistant';
}

function messageText(message: AgentMessage): string {
  const content = readAgentMessageContent(message);
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? extractTextContent(content as Array<{ type: string; text?: string }>) : '';
}

function tagMessage(entry: EvidenceMessage): AgentMessage {
  const copy = JSON.parse(JSON.stringify(entry.message)) as AgentMessage;
  const tag = `[evidence_ref:${entry.ref}] [role:${entry.role}]${entry.observationScope
    ? ` [observation_scope:${JSON.stringify(entry.observationScope)}] [source_conversation:${entry.conversationId}]` : ''}\n`;
  const content = readAgentMessageContent(copy);
  if (typeof content === 'string') return { ...copy, content: `${tag}${content}` } as AgentMessage;
  if (Array.isArray(content)) {
    const parts = [...content] as Array<{ type: string; text?: string }>;
    const first = parts[0];
    if (first?.type === 'text') parts[0] = { ...first, text: `${tag}${first.text ?? ''}` };
    else parts.unshift({ type: 'text', text: tag });
    return { ...copy, content: parts } as AgentMessage;
  }
  return copy;
}

function loadEvidenceMessages(conversationId: string, max: number): EvidenceMessage[] {
  const snapshot = loadCompactionSourceSnapshot(conversationId);
  if (!snapshot) return [];
  return snapshot.entries
    .filter((entry) => isReviewMessage(entry.row))
    .slice(-max)
    .map((entry) => {
      const message = entry.row as AgentMessage;
      return {
        ref: entry.entryId,
        role: message.role as 'user' | 'assistant',
        text: messageText(message),
        createdAt: entry.createdAt,
        message,
      };
    });
}

function lastAssistantText(agent: Agent): string {
  for (let i = agent.state.messages.length - 1; i >= 0; i -= 1) {
    const message = agent.state.messages[i];
    if (message.role === 'assistant') return messageText(message);
  }
  return '';
}

function isLocalModel(model: Model<Api>): boolean {
  return isLoopbackModel(model.baseUrl);
}

function resolveInterpreterRuntime(params: Pick<RunUserModelReviewParams, 'conversationId' | 'mainAgent' | 'getConfig'>): {
  model: Model<Api>;
  processingPolicy: 'local_only' | 'remote_allowed';
  destination: 'local_model' | 'remote_model';
} | null {
  const config = params.getConfig();
  const processingPolicy = config?.userContext.userModel.processingPolicy ?? 'remote_allowed';
  let model: Model<Api> | undefined;
  if (config) {
    const agentId = extractProfileAgentId(params.conversationId);
    const ref = resolveModelIntentRef(config, agentId, 'understanding');
    if (ref) {
      try {
        model = resolveModel(ref);
      } catch (err) {
        log.debug({ err, agentId, modelRef: ref }, 'Configured understanding model could not be resolved');
      }
    }
  }
  model ??= params.mainAgent.state.model as Model<Api>;
  if (processingPolicy === 'local_only' && !isLocalModel(model)) {
    log.debug({ conversationId: params.conversationId, provider: model.provider, modelId: model.id }, 'Understanding interpretation skipped because no local model is configured');
    return null;
  }
  return {
    model,
    processingPolicy,
    destination: isLocalModel(model) ? 'local_model' : 'remote_model',
  };
}

async function interpret(params: {
  conversationId: string;
  mainAgent: Agent;
  getConfig: () => Config | undefined;
  evidence: EvidenceMessage[];
  mode: 'turn' | 'transcript';
  availableAssertions: AvailableUserAssertion[];
  timeoutMs: number;
  workspaceId?: string;
  model: Model<Api>;
}): Promise<(UserModelInterpretation & { workReviewPlan?: WorkReviewPlan }) | null> {
  const context = { conversationId: params.conversationId, agentId: extractProfileAgentId(params.conversationId),
    workspaceId: params.workspaceId ?? '', projectId: getSessionMetadata(params.conversationId)?.projectId };
  const access = params.getConfig() ? resolveUserContextSessionAccess(params.getConfig()!, params.conversationId) : undefined;
  const availableKnowledge = access?.knowledge ? listKnowledgeItems({ recordClass: 'memory', limit: 200 })
    .filter(item => canUseKnowledge(item, context, access.knowledgePolicy)).slice(0, 80) : [];
  const reviewPlan = params.mode === 'transcript' && access?.knowledge
    && params.getConfig()?.userContext.knowledgeMemory.writePolicy === 'allow'
    && params.getConfig()?.userContext.knowledgeMemory.learning?.evidenceReview !== false
    ? prepareWorkReview({ context, policy: access.knowledgePolicy, evidence: params.evidence,
      processingPolicy: params.getConfig()?.userContext.userModel.processingPolicy ?? 'remote_allowed' }) : undefined;
  const providerStreamFn = createExtensionAwareStreamFn();
  const reviewAgent = new Agent({
    initialState: {
      systemPrompt: USER_MODEL_MAINTAINER_SYSTEM_PROMPT,
      model: params.model,
      thinkingLevel: 'off' as ThinkingLevel,
      tools: [],
      messages: [],
    },
    streamFn: (model, context, options) => trackAiUsageStream(model, {
      operation: 'user_model.interpret',
      conversationId: params.conversationId,
    }, () => providerStreamFn(model, context, options)),
    getApiKey: (provider: string) => resolveProviderApiKeySync(provider) ?? getApiKeySync(provider) ?? '',
  });
  const evidenceAliases = new Map(params.evidence.map((entry, index) => [`source_${index + 1}`, entry.ref]));
  const aliasByRef = new Map([...evidenceAliases].map(([alias, ref]) => [ref, alias]));
  reviewAgent.state.messages = params.evidence.map(entry => tagMessage({ ...entry, ref: aliasByRef.get(entry.ref)! }));
  const state: { interpretation: UserModelInterpretation | null } = { interpretation: null };
  let evidenceRepairBase: UserModelInterpretation | undefined;
  const diagnostics = { conversationId: params.conversationId, provider: params.model.provider, modelId: params.model.id };
  try {
    await runAgentTurnWithTimeout(reviewAgent, async () => {
      const timezone = params.getConfig()?.userContext.userModel.maintenance.timezone
        ?? Intl.DateTimeFormat().resolvedOptions().timeZone
        ?? 'UTC';
      await reviewAgent.prompt({
        role: 'user',
        content: buildUserModelInterpreterPrompt({
          mode: params.mode,
          workReviewPrompt: reviewPlan ? workReviewPrompt(reviewPlan) : undefined,
          availableAssertions: params.availableAssertions,
          availableKnowledge: availableKnowledge.map(({ id, content, scope }) => ({ id, content, scope })),
          evidenceTimestamp: new Date(params.evidence.at(-1)?.createdAt ?? Date.now()).toISOString(),
          timezone,
          scopeContext: { conversationId: params.conversationId, agentId: extractProfileAgentId(params.conversationId),
            workspaceId: params.workspaceId ?? '', projectId: getSessionMetadata(params.conversationId)?.projectId },
        }),
        timestamp: Date.now(),
      });
      await reviewAgent.waitForIdle();
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (isAssistantTurnAborted(reviewAgent) || isAssistantTurnFailed(reviewAgent)) {
          log.warn({ ...diagnostics, failureReason: isAssistantTurnAborted(reviewAgent) ? 'aborted' : 'model_failed',
            errorMessage: getAssistantTurnErrorMessage(reviewAgent) }, 'User-understanding model turn failed');
          return;
        }
        const raw = lastAssistantText(reviewAgent);
        if (interpretationDiagnostics.hasSubscribers) interpretationDiagnostics.publish({ conversationId: params.conversationId, raw });
        let failure: InterpretationParseFailure | undefined;
        // Resolve only exact prompt-local references; unknown or approximate IDs remain invalid.
        const resolved = raw.replace(/"ref"\s*:\s*"(source_\d+)"/gu, (match, alias: string) =>
          evidenceAliases.has(alias) ? `"ref":${JSON.stringify(evidenceAliases.get(alias))}` : match);
        const parsed = parseUserModelInterpretation(resolved, params.evidence,
          params.availableAssertions.map(item => item.id), value => { failure = value; }, availableKnowledge.map(item => item.id));
        state.interpretation = parsed;
        if (parsed) {
          if (evidenceRepairBase) {
            state.interpretation = mergeEvidenceRepair(evidenceRepairBase, parsed, params.evidence);
            return;
          }
          const provenanceIssues = workEvidenceIssues(parsed.knowledge ?? [], params.evidence);
          const observationIssues = parsed.assertions.flatMap((candidate, index) => {
            const reasonCode = observationCandidateIssue(candidate, params.evidence);
            return reasonCode ? [{ index, predicate: candidate.predicate, reasonCode }] : [];
          });
          if (attempt === 0 && (provenanceIssues.length || observationIssues.length) && parsed.intent !== 'forget' && !parsed.knowledgeDeletions?.length) {
            evidenceRepairBase = parsed;
            log.debug({ ...diagnostics, phase: 'candidate_repair', count: provenanceIssues.length + observationIssues.length }, 'Repairing learning candidate validation failures');
            await reviewAgent.prompt({ role: 'user', timestamp: Date.now(), content:
              'The JSON schema is valid, but these work candidates failed host evidence validation: ' + JSON.stringify({ work: provenanceIssues, observations: observationIssues })
              + '. Return the complete JSON object. Change ONLY the evidence ref/quote pairs of these candidates, preserving topicKey, predicate and supported meaning. '
              + 'Use exact quotes with their conditions and exact evidence_ref aliases from the original messages. Allowed aliases: '
              + JSON.stringify([...evidenceAliases.keys()])
              + '. For flagged observational assertions, preserve predicate and normalizedValue while using the exact supplied observation_scope, preference/routine, observational authority, normal sensitivity and low/medium consequence. Do not invent evidence, copy an answer into a quote, or change valid personal/work operations. Omit a candidate if it cannot be grounded.' });
            await reviewAgent.waitForIdle();
            continue;
          }
          const represented = new Set(params.availableAssertions.length ? (getSqliteDatabase().prepare(`SELECT DISTINCT e.message_id FROM user_assertion_evidence l
            JOIN context_evidence e ON e.evidence_id=l.evidence_id WHERE l.relation='supports'
            AND l.assertion_id IN (${params.availableAssertions.map(() => '?').join(',')})`)
            .all(...params.availableAssertions.map(item => item.id)) as Array<{ message_id: string }>).map(item => item.message_id) : []);
          const fresh = params.evidence.filter(entry => entry.role === 'user' && !represented.has(entry.ref));
          let overlooked = parsed.assertions.length ? [] : fresh
            .flatMap(entry => directPreferenceClauses(entry.text).map(quote => ({ ref: aliasByRef.get(entry.ref)!, quote }))).slice(0, 4);
          let patternOnly = false;
          if (!parsed.assertions.length && !overlooked.length) {
            const choices = fresh.flatMap(entry => observedChoiceClauses(entry.text).map(quote => ({ ref: aliasByRef.get(entry.ref)!, quote })));
            const consistent = choices.filter((choice, index) => choices.some((other, otherIndex) => index !== otherIndex
              && choice.ref !== other.ref && choice.quote !== other.quote && retrievalLexicalSimilarity(choice.quote, other.quote) >= 0.3));
            if (new Set(consistent.map(item => item.ref)).size >= 2) { overlooked = consistent.slice(0, 4); patternOnly = true; }
          }
          if (attempt !== 0 || !overlooked.length) return;
          await reviewAgent.prompt({ role: 'user', timestamp: Date.now(), content:
            (patternOnly ? 'Recheck whether the independent choices below support one low-risk observational communication preference. They are NOT a direct user declaration; if supported use user_observed with confidence 0.7-0.85 and low/medium consequence. Contradictory or unrelated choices must still be rejected. '
              : 'Recheck the independently owned ongoing-preference clauses below. A separate one-off request about how to acknowledge this turn does not erase an ongoing preference. ')
            + 'Style names are ordinary data; do not invent a fictional/temporary framing unless the owner actually supplies one. '
            + 'Still reject quoted, hypothetical, temporary or insufficient evidence, and preserve scope. Return the complete JSON object, including a grounded preference only when supported; otherwise explain abstention. '
            + 'Copy evidence ref values exactly from the following list; invented or approximate references are invalid. '
            + 'Keep independent compatible facets in distinct predicate slots; reuse an existing predicate only for the same facet, not merely the same broad topic. '
            + JSON.stringify(overlooked) });
          await reviewAgent.waitForIdle();
          continue;
        }
        const fields = { ...diagnostics, ...failure, outputChars: raw.length,
          stopReason: (getLastAssistantMessage(reviewAgent.state.messages) as { stopReason?: string } | undefined)?.stopReason };
        if (attempt === 1) {
          if (evidenceRepairBase) state.interpretation = evidenceRepairBase;
          log.warn(fields, 'User-understanding output invalid after one repair attempt');
          return;
        }
        log.debug(fields, 'Repairing invalid user-understanding output');
        await reviewAgent.prompt({ role: 'user', timestamp: Date.now(), content:
          `Your previous response did not satisfy the required JSON schema (${JSON.stringify(failure)}). `
          + 'Return a corrected complete JSON object using exactly the shapes, allowed values, and limits above. '
          + 'Omit optional fields instead of returning null. Do not invent evidence or relax grounding. '
          + 'Return empty candidate arrays when no supported candidates exist. Return JSON only.' });
        await reviewAgent.waitForIdle();
      }
    }, Math.min(params.timeoutMs, resolveAgentTurnTimeoutMs(params.getConfig())));
  } catch (err) {
    log.warn({ err, ...diagnostics }, 'User-understanding interpretation failed or timed out');
    reviewAgent.abort();
    await reviewAgent.waitForIdle().catch(() => {});
    return null;
  }
  return state.interpretation ? { ...state.interpretation, workReviewPlan: reviewPlan } : null;
}

async function executeReviewInner(params: {
  conversationId: string;
  mainAgent: Agent;
  workspaceId: string;
  getConfig: () => Config | undefined;
  evidence: EvidenceMessage[];
  mode: 'turn' | 'transcript';
  extractorId: ExtractorId;
  sourceRef: string;
  contentForHash: string;
  availableAssertions: AvailableUserAssertion[];
  timeoutMs: number;
  turnId?: string;
}): Promise<UserModelCaptureResult> {
  const runtime = resolveInterpreterRuntime(params);
  if (!runtime) return emptyUserModelCaptureResult();
  const extraction = claimRegisteredExtraction({
    extractorId: params.extractorId,
    sourceRef: params.sourceRef,
    contentForHash: params.contentForHash,
    processingPolicy: runtime.processingPolicy,
    destination: runtime.destination,
  });
  if (!extraction.shouldExecute) return emptyUserModelCaptureResult();
  const interpretation = await interpret({ ...params, model: runtime.model });
  if (!interpretation) {
    finishContextExtractionRun({ runId: extraction.run.id, status: 'failed', errorCode: 'model_or_schema_failed' });
    throw new Error('User model extraction failed');
  }
  try {
    const config = params.getConfig();
    const agentId = config ? extractProfileAgentId(params.conversationId) : 'main';
    const write = config?.userContext.userModel.writePolicy ?? 'deny';
    const result = executeUserModelInterpretation({
      interpretation,
      evidence: params.evidence,
      extractionRunId: extraction.run.id,
      extractorId: params.extractorId,
      scopeContext: {
        conversationId: params.conversationId,
        agentId,
        workspaceId: params.workspaceId,
        ...(getSessionMetadata(params.conversationId)?.projectId
          ? { projectId: getSessionMetadata(params.conversationId)!.projectId }
          : {}),
      },
      policy: {
        write,
        sensitiveWrite: config?.userContext.userModel.sensitiveWritePolicy ?? 'confirm',
        processing: runtime.processingPolicy,
      },
      ...(params.turnId ? { turnId: params.turnId } : {}),
    });
    if (config) {
      const access = resolveUserContextSessionAccess(config, params.conversationId);
      const context = { conversationId: params.conversationId, agentId, workspaceId: params.workspaceId,
        projectId: getSessionMetadata(params.conversationId)?.projectId };
      if (access.knowledge) applyKnowledgeDeletions({ interpretation, evidence: params.evidence, context,
        allowedTargetIds: listKnowledgeItems({ recordClass: 'memory', limit: 200 })
          .filter(item => canUseKnowledge(item, context, access.knowledgePolicy)).map(item => item.id) });
    }
    finishContextExtractionRun({
      runId: extraction.run.id,
      status: 'completed',
      outputs: result.outputs.map((output) => ({
        candidateKey: output.candidateKey,
        ...(output.reasonCode ? { reasonCode: output.reasonCode } : {}),
        ...(output.assertionId ? { objectType: 'assertion' as const, objectId: output.assertionId } : {}),
        outcome: output.outcome === 'deduplicated' ? 'deduplicated' as const
          : output.outcome === 'rejected' ? 'rejected' as const : 'created' as const,
      })),
    });
    return result;
  } catch (err) {
    finishContextExtractionRun({ runId: extraction.run.id, status: 'failed', errorCode: 'write_failed' });
    throw err;
  }
}

export function createBackgroundUserModelReviewTask(params: RunUserModelReviewParams): () => Promise<void> {
  const evidence = loadEvidenceMessages(params.conversationId, params.settings.maxHistoryMessages);
  return async () => {
    if (!evidence.length) return;
    const first = evidence[0]!;
    const last = evidence[evidence.length - 1]!;
    await executeReview({
      conversationId: params.conversationId,
      mainAgent: params.mainAgent,
      workspaceId: params.workspaceId,
      getConfig: params.getConfig,
      evidence,
      mode: 'transcript',
      extractorId: 'transcript-synthesis',
      sourceRef: `session:${params.conversationId}:window:${first.ref}:${last.ref}`,
      contentForHash: evidence.map((entry) => entry.ref).join('\n'),
      availableAssertions: listAvailableAssertions(),
      timeoutMs: params.settings.maxDurationMs,
    });
  };
}

function listAvailableAssertions(): AvailableUserAssertion[] {
  return listUserAssertions({ limit: 80 }).flatMap((item) => {
    const slot = getAssertionSlot(item.slotId);
    return slot ? [{
      id: item.id,
      predicate: slot.predicate,
      normalizedValue: item.normalizedValue,
      statement: item.statement,
      authority: item.authority,
      status: item.status,
      subject: slot.subject,
      scope: slot.scope,
    }] : [];
  });
}

/** Persisted job runner; independent of an interactive Agent instance surviving eviction. */
async function runPersistentLearningJobInner(job: LearningJob, getConfig: () => Config | undefined): Promise<void> {
  const config = getConfig();
  if (!config || !resolveUserContextSessionAccess(config, job.conversation_id).enabled
    || learningPolicyHash(config) !== job.policy_hash) {
    failLearningJob(job, 'policy_changed', true); return;
  }
  const db = getSqliteDatabase();
  const cursor = db.prepare('SELECT processed_seq FROM memory_learning_cursors WHERE conversation_id = ? AND transcript_id = ?')
    .get(job.conversation_id, job.transcript_id) as { processed_seq: number };
  const startSeq = job.start_seq ?? cursor.processed_seq;
  const rows = db.prepare(`SELECT entry_id, role, payload_json, created_at, seq FROM transcript_entries
    WHERE transcript_id = ? AND seq > ? AND seq <= ? ORDER BY seq`).all(job.transcript_id, startSeq, job.through_seq) as Array<{ entry_id: string; role: string; payload_json: string; created_at: number; seq: number }>;
  const maxChars = config.userContext.knowledgeMemory.learning?.maxBatchChars ?? 30_000;
  const evidence: EvidenceMessage[] = [];
  let chars = 0;
  let through = startSeq;
  for (const row of rows) {
    if (evidence.length >= config.userContext.userModel.extraction.maxHistoryMessages) break;
    const message = learningTranscriptMessage(row);
    if (!message) { through = row.seq; continue; }
    const role = message.role;
    const text = role === 'user' ? stripRuntimeContextFromUserMessage(messageText(message)) : messageText(message);
    if (chars + text.length > maxChars && evidence.length) break;
    through = row.seq;
    if (!['user', 'assistant', 'toolResult'].includes(role)) continue;
    const sourceContexts = (message as unknown as { metadata?: { sourceContexts?: unknown[] } }).metadata?.sourceContexts;
    if (Array.isArray(sourceContexts) && sourceContexts.length > 0) {
      // Keep the owner's wrapped utterance, never the attached device/note/recall snapshots.
      const raw = messageText(message);
      const wrapped = /<source_contexts>[\s\S]*<\/source_contexts>\s*<user_message>\r?\n[\s\S]*\r?\n<\/user_message>\s*$/u.test(raw);
      if (role !== 'user' || !wrapped || raw === text || /<source_contexts>|<\/?user_message>/u.test(text)) continue;
    }
    if (role === 'toolResult' && /(?:memory|user_context|knowledge|session|history|recall)/i.test(
      (message as unknown as { toolName?: string }).toolName ?? '')) continue;
    // Oversized or recalled material cannot become fresh supporting evidence.
    if (text.length > maxChars || /<xopc_user_context>|<xopc_task_execution>|<user-context>/.test(text)) continue;
    chars += text.length;
    evidence.push({ ref: row.entry_id, role: role as CaptureEvidence['role'], text, createdAt: row.created_at,
      message: { role: 'user', content: `[source_role:${role}]\n${text}`, timestamp: row.created_at } });
  }
  if (!evidence.length) { finishLearningJob(job, () => {}, through); return; }
  const agentId = extractProfileAgentId(job.conversation_id);
  const model = resolveModel(resolveModelRouteForRole(config, agentId, 'understanding').primary);
  const mainAgent = new Agent({ initialState: { model }, streamFn: createExtensionAwareStreamFn() });
  const runtime = resolveInterpreterRuntime({ conversationId: job.conversation_id, mainAgent, getConfig });
  if (!runtime) { failLearningJob(job, 'processing_policy', true); return; }
  const observationContext = { conversationId: job.conversation_id, agentId, workspaceId: job.workspace_id,
    projectId: getSessionMetadata(job.conversation_id)?.projectId };
  const carried: EvidenceMessage[] = [];
  let modelChars = chars;
  for (const source of recallChoiceEvidence(config, observationContext, evidence)) {
    if (modelChars + source.text.length > maxChars || carried.length + evidence.length >= config.userContext.userModel.extraction.maxHistoryMessages) continue;
    carried.push({ ...source, message: { role: 'user', content: source.text, timestamp: source.createdAt } });
    modelChars += source.text.length;
  }
  const modelEvidence = [...carried, ...evidence];
  const extraction = claimRegisteredExtraction({ extractorId: 'transcript-synthesis',
    sourceRef: `learning:${job.job_id}:${startSeq}:${through}:${job.lease_token}`,
    contentForHash: modelEvidence.map(entry => `${entry.ref}:${entry.text}`).join('\n'),
    processingPolicy: runtime.processingPolicy, destination: runtime.destination });
  if (!extraction.shouldExecute) throw new Error('Learning extraction is already claimed');
  const interpretation = await interpret({ conversationId: job.conversation_id, mainAgent, getConfig,
    evidence: modelEvidence, mode: 'transcript', availableAssertions: listAvailableAssertions(),
    timeoutMs: config.userContext.userModel.extraction.maxDurationMs, workspaceId: job.workspace_id, model: runtime.model });
  if (!interpretation) {
    finishContextExtractionRun({ runId: extraction.run.id, status: 'failed', errorCode: 'model_or_schema_failed' });
    throw new Error('Memory extraction returned invalid output');
  }
  const current = getConfig();
  if (!current || learningPolicyHash(current) !== job.policy_hash
    || !resolveUserContextSessionAccess(current, job.conversation_id).enabled) {
    finishContextExtractionRun({ runId: extraction.run.id, status: 'skipped', errorCode: 'policy_changed' });
    failLearningJob(job, 'policy_changed', true); return;
  }
  const personalRebuild = job.extractor_version?.startsWith('understanding-') === true;
  let committed = false;
  try {
    committed = finishLearningJob(job, () => {
      const access = resolveUserContextSessionAccess(current, job.conversation_id);
      const projectId = getSessionMetadata(job.conversation_id)?.projectId;
      const liveContext = { ...observationContext, projectId };
      const liveChoices = new Set(recallChoiceEvidence(current, liveContext, evidence).map(source => source.ref));
      const personalEvidence = modelEvidence.filter(source => !source.observationScope || liveChoices.has(source.ref));
      const result = access.userModel ? executeUserModelInterpretation({ interpretation: personalRebuild ? {
        ...interpretation, intent: 'user_assertion', targetAssertionIds: [], goals: [], collaborationRules: [],
        assertions: interpretation.intent === 'forget' ? [] : interpretation.assertions,
      } : interpretation, evidence: personalEvidence,
        extractionRunId: extraction.run.id, extractorId: 'transcript-synthesis',
        allowRestoreDeleted: !personalRebuild,
        scopeContext: { conversationId: job.conversation_id, agentId, workspaceId: job.workspace_id, projectId },
        policy: { write: current.userContext.userModel.writePolicy,
          sensitiveWrite: current.userContext.userModel.sensitiveWritePolicy, processing: runtime.processingPolicy },
      }) : emptyUserModelCaptureResult();
      const deletionContext = { conversationId: job.conversation_id, agentId, workspaceId: job.workspace_id, projectId };
      const deletions = !personalRebuild && access.knowledge ? applyKnowledgeDeletions({ interpretation, evidence, context: deletionContext,
        allowedTargetIds: listKnowledgeItems({ recordClass: 'memory', limit: 200 }).filter(item =>
          canUseKnowledge(item, deletionContext, access.knowledgePolicy)).map(item => item.id) }) : [];
      const reviews = !personalRebuild && access.knowledge && current.userContext.knowledgeMemory.writePolicy === 'allow'
        && interpretation.intent !== 'forget' && !interpretation.knowledgeDeletions?.length && interpretation.workReviewPlan
        ? applyWorkReviews(interpretation.workReviewPlan, interpretation.knowledgeReviews ?? [], evidence, extraction.run.id) : [];
      const reviewedKeys = new Set(reviews.filter(r => r.outcome !== 'rejected')
        .map(r => getKnowledgeItem(r.objectId)?.canonicalKey));
      const work = !personalRebuild && interpretation.intent !== 'forget' && !interpretation.knowledgeDeletions?.length
        && access.knowledge && current.userContext.knowledgeMemory.writePolicy === 'allow'
        && access.knowledgePolicy.contentSources.includes('memory') ? applyWorkCandidates({
          candidates: (interpretation.knowledge ?? []).filter(candidate => access.knowledgePolicy.scopes.includes(candidate.scope)
            && !reviewedKeys.has(`work:${candidate.topicKey.normalize('NFKC').toLowerCase()}:${candidate.predicate}`)),
          evidence, conversationId: job.conversation_id, agentId, workspaceId: job.workspace_id, projectId,
          processingPolicy: runtime.processingPolicy, runId: extraction.run.id,
        }) : [];
      if (interpretation.intent === 'forget' || interpretation.knowledgeDeletions?.length) forgetChoiceObservations(liveContext);
      else recordChoiceObservations(current, liveContext, evidence);
      finishContextExtractionRun({ runId: extraction.run.id, status: 'completed', outputs: [
        ...result.outputs.map(output => ({ candidateKey: output.candidateKey,
          ...(output.assertionId ? { objectType: 'assertion' as const, objectId: output.assertionId } : {}),
          ...(output.reasonCode ? { reasonCode: output.reasonCode } : {}),
          outcome: output.outcome === 'rejected' ? 'rejected' as const
            : output.outcome === 'deduplicated' ? 'deduplicated' as const : 'created' as const })), ...deletions, ...reviews, ...work,
      ] });
    }, through);
  } catch (err) {
    finishContextExtractionRun({ runId: extraction.run.id, status: 'failed', errorCode: 'apply_failed' });
    throw err;
  }
  if (!committed) {
    finishContextExtractionRun({ runId: extraction.run.id, status: 'skipped', errorCode: 'lease_lost' });
    return;
  }
  // Memory 2.0: also write lightweight Markdown journal summary & atomic patches into ~/.xopc/memory/
  try {
    const mdTurns = evidence
      .filter((e): e is EvidenceMessage & { role: 'user' | 'assistant' } => e.role === 'user' || e.role === 'assistant')
      .map((e) => ({ role: e.role, text: e.text }));
    if (mdTurns.length > 0) {
      await extractMarkdownMemoryFromTranscript({
        config: current,
        agentId,
        conversationId: job.conversation_id,
        projectId: getSessionMetadata(job.conversation_id)?.projectId,
        turns: mdTurns,
        modelOverride: runtime.model,
      });
    }
  } catch (err) {
    log.warn({ err, conversationId: job.conversation_id }, 'Markdown memory background extraction failed');
  }
}

async function executeReview(params: Parameters<typeof executeReviewInner>[0]) {
  return withModelUsageOrigin('background', () => executeReviewInner(params));
}

export async function runPersistentLearningJob(job: LearningJob, getConfig: () => Config | undefined): Promise<void> {
  return withModelUsageOrigin('background', () => runPersistentLearningJobInner(job, getConfig));
}
