import { type AgentMessage } from '@earendil-works/pi-agent-core';
import type { Api, Model } from '@earendil-works/pi-ai';

import { extractProfileAgentId } from '../../config/agent-profile.js';
import { resolveModelIntentRef, resolveModelRouteForRole } from '../../config/agent-model-intents.js';
import type { Config } from '../../config/schema.js';
import { extractMarkdownMemoryFromTranscript } from '../../memory-store/index.js';
import { failLearningJob, finishLearningJob, learningPolicyHash, type LearningJob } from '../../memory-store/learning/repository.js';
import { learningTranscriptMessage } from '../../memory-store/learning/transcript-source.js';
import { isLoopbackModel } from '../../providers/local-model.js';
import { resolveModel } from '../../providers/index.js';
import { withModelUsageOrigin } from '../../providers/model-usage.js';
import { stripRuntimeContextFromUserMessage } from '../../session/user-message-display.js';
import { getSessionMetadata } from '../../storage/sqlite/session-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { resolveUserContextSessionAccess } from '../../user-context/access-policy.js';
import { createLogger } from '../../utils/logger.js';
import { extractTextContent } from '../context/workspace.js';
import { readAgentMessageContent } from '../compaction/agent-message-access.js';

const log = createLogger('MemoryLearningWorker');

function messageText(message: AgentMessage): string {
  const content = readAgentMessageContent(message);
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? extractTextContent(content as Array<{ type: string; text?: string }>) : '';
}

function resolveUnderstandingModel(config: Config, conversationId: string, agentId: string): Model<Api> | null {
  const processingPolicy = config.userContext.userModel.processingPolicy ?? 'remote_allowed';
  let model: Model<Api> | undefined;
  const intentRef = resolveModelIntentRef(config, agentId, 'understanding');
  if (intentRef) {
    try {
      model = resolveModel(intentRef);
    } catch (err) {
      log.debug({ err, agentId, modelRef: intentRef }, 'Configured understanding model could not be resolved');
    }
  }
  model ??= resolveModel(resolveModelRouteForRole(config, agentId, 'understanding').primary);
  if (processingPolicy === 'local_only' && !isLoopbackModel(model.baseUrl)) {
    log.debug(
      { conversationId, provider: model.provider, modelId: model.id },
      'Memory learning skipped because processingPolicy=local_only and no local model is configured',
    );
    return null;
  }
  return model;
}

/** Persisted Memory 2.0 job runner; independent of an interactive Agent instance surviving eviction. */
async function runPersistentLearningJobInner(job: LearningJob, getConfig: () => Config | undefined): Promise<void> {
  const config = getConfig();
  if (!config || !resolveUserContextSessionAccess(config, job.conversation_id).enabled
    || learningPolicyHash(config) !== job.policy_hash) {
    failLearningJob(job, 'policy_changed', true);
    return;
  }
  const db = getSqliteDatabase();
  const cursor = db.prepare('SELECT processed_seq FROM memory_learning_cursors WHERE conversation_id = ? AND transcript_id = ?')
    .get(job.conversation_id, job.transcript_id) as { processed_seq: number };
  const startSeq = job.start_seq ?? cursor.processed_seq;
  const rows = db.prepare(`SELECT entry_id, role, payload_json, created_at, seq FROM transcript_entries
    WHERE transcript_id = ? AND seq > ? AND seq <= ? ORDER BY seq`)
    .all(job.transcript_id, startSeq, job.through_seq) as Array<{
      entry_id: string;
      role: string;
      payload_json: string;
      created_at: number;
      seq: number;
    }>;

  const maxChars = config.userContext.knowledgeMemory.learning?.maxBatchChars ?? 30_000;
  const maxMessages = config.userContext.userModel.extraction.maxHistoryMessages;
  const turns: Array<{ role: 'user' | 'assistant'; text: string; createdAt?: number }> = [];
  let chars = 0;
  let through = startSeq;

  for (const row of rows) {
    if (turns.length >= maxMessages) break;
    const message = learningTranscriptMessage(row);
    if (!message) {
      through = row.seq;
      continue;
    }
    const role = message.role;
    const text = role === 'user' ? stripRuntimeContextFromUserMessage(messageText(message)) : messageText(message);
    if (chars + text.length > maxChars && turns.length > 0) break;
    through = row.seq;
    if (role !== 'user' && role !== 'assistant') continue;

    const sourceContexts = (message as unknown as { metadata?: { sourceContexts?: unknown[] } }).metadata?.sourceContexts;
    if (Array.isArray(sourceContexts) && sourceContexts.length > 0) {
      const raw = messageText(message);
      const wrapped = /<source_contexts>[\s\S]*<\/source_contexts>\s*<user_message>\r?\n[\s\S]*\r?\n<\/user_message>\s*$/u.test(raw);
      if (role !== 'user' || !wrapped || raw === text || /<source_contexts>|<\/?user_message>/u.test(text)) continue;
    }
    if (text.length > maxChars || /<xopc_user_context>|<xopc_task_execution>|<user-context>/.test(text)) continue;

    chars += text.length;
    turns.push({ role, text, createdAt: row.created_at });
  }

  if (turns.length === 0) {
    finishLearningJob(job, () => {}, through);
    return;
  }

  const agentId = extractProfileAgentId(job.conversation_id);
  const model = resolveUnderstandingModel(config, job.conversation_id, agentId);
  if (!model) {
    failLearningJob(job, 'processing_policy', true);
    return;
  }

  const canWrite = () => {
    const current = getConfig();
    return Boolean(current && learningPolicyHash(current) === job.policy_hash
      && resolveUserContextSessionAccess(current, job.conversation_id).enabled
      && db.prepare(`SELECT 1 FROM memory_learning_jobs WHERE job_id = ? AND state = 'running'
        AND lease_token = ? AND lease_until >= ?`).get(job.job_id, job.lease_token, Date.now()));
  };
  if (!canWrite()) { failLearningJob(job, 'policy_changed', true); return; }
  await extractMarkdownMemoryFromTranscript({
    canWrite,
    config,
    agentId,
    conversationId: job.conversation_id,
    projectId: getSessionMetadata(job.conversation_id)?.projectId,
    turns,
    modelOverride: model,
  });

  if (!canWrite()) {
    failLearningJob(job, 'policy_changed', true);
    return;
  }
  finishLearningJob(job, () => {}, through);
}

export async function runPersistentLearningJob(job: LearningJob, getConfig: () => Config | undefined): Promise<void> {
  return withModelUsageOrigin('background', () => runPersistentLearningJobInner(job, getConfig));
}
