import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import type { HomeEvidence, HomeOpportunity, ObservationCommandRequest, ObservationState } from '@xopcai/gateway-contract';

import { stripRuntimeContextFromUserMessage } from '../session/user-message-display.js';
import { runSqliteSavepoint } from '../storage/sqlite/transaction.js';
import { inferMemorySensitivity } from '../agent/memory/sensitivity.js';
import type { HomePrincipal } from './repository.js';
import {
  HomeObservationRepository,
  type ObservationSessionRow,
  type ObservationTopicRow,
} from './observation-repository.js';

export class ObservationConflictError extends Error {}

function cleanWorkText(text: string): string {
  const clean = stripRuntimeContextFromUserMessage(text).trim();
  return /<\/?(?:source_contexts?|user_message|xopc_task_execution)\b/i.test(clean) ? '' : clean.slice(0, 1000);
}

function textContent(payload: string): string {
  try {
    const value = JSON.parse(payload);
    const content = value?.content;
    return cleanWorkText(typeof content === 'string' ? content : Array.isArray(content)
      ? content.filter((part: { type?: string }) => part.type === 'text').map((part: { text?: string }) => part.text ?? '').join('\n') : '');
  } catch { return ''; }
}

/** Durable observation state; model work is leased and budgeted by HomeIntelligenceHost. */
export class HomeObservation {
  private readonly repository: HomeObservationRepository;

  constructor(
    private readonly db: DatabaseSync,
    private readonly principal: HomePrincipal,
    private readonly canRead: (conversationId: string) => boolean,
  ) {
    this.repository = new HomeObservationRepository(db);
  }

  private readable(id: string): boolean {
    try { return this.canRead(id); } catch { return false; }
  }

  private session(): ObservationSessionRow | undefined {
    return this.repository.findSession(this.principal.ownerId, this.principal.workspaceId);
  }

  private topic(id: string): ObservationTopicRow {
    const row = this.repository.findReadableTopic(id, this.principal.ownerId, this.principal.workspaceId);
    if (!row) throw new ObservationConflictError('Observation topic is unavailable');
    return row;
  }

  private bump(sessionId: string, now: number): void {
    this.repository.bumpSessionRevision(sessionId, now);
  }

  private entry(topicId: string, sourceKey: string, kind: string, text: string, now: number, sourceRef?: string): boolean {
    return this.repository.insertEntryIgnore({ topicId, sourceKey, kind, text, now, sourceRef });
  }

  command(input: ObservationCommandRequest, now = Date.now()): ObservationState {
    return runSqliteSavepoint(this.db, () => {
      let session = this.session();
      const request = createHash('sha256').update(JSON.stringify(input.command)).digest('hex');
      if (session) {
        const previous = this.repository.findOperation(session.id, input.idempotencyKey);
        if (previous) {
          if (previous.request_json !== request) throw new ObservationConflictError('Operation key already used');
          return this.state();
        }
      }
      if ((session?.revision ?? 0) !== input.expectedRevision) throw new ObservationConflictError('Observation revision changed');
      const command = input.command;
      if (command.kind === 'start') {
        if (session) throw new ObservationConflictError('Observation already started');
        this.repository.insertSession(this.principal.ownerId, this.principal.workspaceId, now - command.backfillDays * 86400000);
        session = this.session()!;
      } else {
        if (!session) throw new ObservationConflictError('Observation has not started');
        if (command.kind === 'pause') this.repository.setSessionStatus(session.id, 'paused');
        else if (command.kind === 'resume') {
          if (session.status !== 'paused') throw new ObservationConflictError('Observation is not paused');
          this.repository.setSessionStatus(session.id, 'active');
          if (command.mode === 'new_only') {
            this.repository.setSessionStartAtAndAdvanceCursors(session.id, now);
          }
        } else {
          const topic = this.topic(command.topicId);
          if (command.kind === 'feedback' && !this.readable(topic.source_key)) throw new ObservationConflictError('Topic source is no longer readable');
          if (command.kind === 'feedback') {
            if (session.status !== 'active') throw new ObservationConflictError('Resume observation before adding feedback');
            if (command.scope === 'project' && !topic.project_id) throw new ObservationConflictError('This topic has no project');
            if (['secret', 'regulated'].includes(inferMemorySensitivity(command.text))) throw new ObservationConflictError('Sensitive feedback cannot be stored in observation memory');
            const id = randomUUID();
            this.repository.insertFeedback(id, topic.id, command.text, command.scope, now);
            this.entry(topic.id, `feedback:${id}`, 'feedback', command.text, now);
          } else if (command.kind === 'retract') {
            if (!this.repository.retractActiveFeedback(command.feedbackId, topic.id)) {
              throw new ObservationConflictError('Feedback unavailable');
            }
            this.repository.purgeRetractedFeedbackArtifacts(topic.id, command.feedbackId);
            this.entry(topic.id, `retract:${command.feedbackId}`, 'retraction', 'Feedback retracted; dependent suggestions require review.', now);
          } else {
            // Erase stored feedback copies while retaining the independently authorized task.
            this.repository.forgetTopicData(topic.id);
          }
          this.repository.bumpTopicRevision(topic.id);
        }
      }
      this.bump(session.id, now);
      // Operation receipts contain no private feedback text after forgetting a topic.
      this.repository.insertOperation(session.id, input.idempotencyKey, request, '{}');
      return this.state();
    });
  }

  /** Notifications are hints: authoritative transcript rows provide crash recovery. */
  collect(now = Date.now()): boolean {
    const session = this.session();
    if (!session || session.status !== 'active') return false;
    return runSqliteSavepoint(this.db, () => {
      let changed = false;
      const sources = this.repository.listCandidateTranscriptSources(session.id, session.start_at);
      for (const source of sources) {
        if (!this.readable(source.conversation_id)) continue;
        const rows = this.repository.listNewTranscriptEntries(session.id, source.transcript_id, session.start_at);
        if (!rows.length) continue;
        const sourceKey = source.conversation_id;
        let topic = this.repository.findTopicBySourceOrDiscussion(session.id, sourceKey);
        for (const row of rows) {
          // Assistant/tool output does not establish user demand. Trial outcomes enter via receipts.
          if (row.role !== 'user') continue;
          const text = textContent(row.payload_json);
          if (!text || ['secret', 'regulated'].includes(inferMemorySensitivity(text))) continue;
          if (!topic) {
            const id = randomUUID();
            this.repository.insertTopic(id, session.id, sourceKey, (source.name || 'Conversation').slice(0, 160), source.project_id);
            topic = this.topic(id);
          }
          if (topic.excluded) continue;
          changed = this.entry(topic.id, row.entry_id, 'user_work', text, row.created_at, source.conversation_id) || changed;
        }
        this.repository.advanceCursor(session.id, source.transcript_id, rows.at(-1)!.seq);
      }
      const receipts = this.repository.listCandidateTaskReceipts(session.id, session.start_at);
      for (const receipt of receipts) {
        if (!this.readable(receipt.conversation_id)) continue;
        this.repository.insertCursorIgnore(session.id, `receipt:${receipt.run_id}`, 1);
        let topic = this.repository.findTopicBySourceKey(session.id, receipt.conversation_id);
        if (!topic) {
          const id = randomUUID();
          this.repository.insertTopic(id, session.id, receipt.conversation_id, (receipt.name || 'Task results').slice(0, 160), receipt.project_id);
          topic = this.topic(id);
        }
        if (!topic.excluded && !['secret', 'regulated'].includes(inferMemorySensitivity(receipt.summary))) {
          changed = this.entry(
            topic.id,
            `receipt:${receipt.run_id}`,
            'execution_result',
            JSON.stringify({
              status: receipt.status,
              verdict: receipt.completion_verdict,
              summary: receipt.summary.slice(0, 600),
            }),
            receipt.finalized_at,
            receipt.conversation_id,
          ) || changed;
        }
      }
      const trials = this.repository.listTrialReceipts(session.id);
      for (const trial of trials) {
        if (!this.readable(this.topic(trial.topic_id).source_key) || ['secret', 'regulated'].includes(inferMemorySensitivity(trial.summary))) continue;
        changed = this.entry(
          trial.topic_id,
          `receipt:${trial.run_id}`,
          'trial_result',
          JSON.stringify({
            status: trial.status,
            verdict: trial.completion_verdict,
            summary: trial.summary.slice(0, 400),
            verification: trial.verification_json.slice(0, 350),
          }),
          trial.finalized_at,
        ) || changed;
      }
      if (changed) this.bump(session.id, now);
      return changed;
    });
  }

  private hasObservableWorkHistory(): boolean {
    if (this.repository.hasAnyTasks()) return true;
    const conversationIds = this.repository.listCandidateWorkConversations();
    return conversationIds.some((conversationId) => this.readable(conversationId));
  }

  state(topicIds?: readonly string[]): ObservationState {
    const session = this.session();
    if (!session) {
      return {
        status: 'disabled',
        revision: 0,
        analyzedRevision: 0,
        lastProcessedAt: null,
        hasWorkHistory: this.hasObservableWorkHistory(),
        topics: [],
      };
    }
    const topics = this.repository.listActiveTopics(session.id, topicIds);
    const readableTopics = topics.filter((t) => this.readable(t.source_key));
    return {
      id: session.id,
      status: session.status,
      revision: session.revision,
      analyzedRevision: session.analyzed_revision,
      lastProcessedAt: session.last_processed_at,
      hasWorkHistory: readableTopics.length > 0 || this.hasObservableWorkHistory(),
      topics: readableTopics.map((t) => ({
        id: t.id,
        title: t.title,
        projectId: t.project_id ?? undefined,
        revision: t.revision,
        entries: this.repository.listRecentEntries(t.id)
          .filter((e) => !e.sourceRef || this.readable(e.sourceRef))
          .map((e) => {
            if (e.kind !== 'user_work') return e;
            const originalPayload = this.repository.findEntryTranscriptPayload(e.id);
            return { ...e, text: originalPayload ? textContent(originalPayload) : cleanWorkText(e.text) };
          })
          .filter((e) => e.text && !/<\/?(?:source_contexts?|xopc_task_execution)\b/i.test(e.text))
          .reverse(),
        feedback: this.repository.listRecentFeedback(t.id),
        trials: this.repository.listRecentTrials(t.id),
      })),
    };
  }

  context(now: number): {
    revision: number;
    evidence: HomeEvidence[];
    feedback: Array<{ topicId: string; text: string; scope: string; projectId?: string }>;
    understanding: Array<{ topicId: string; summary: string; projectId?: string }>;
  } {
    const state = this.state();
    if (state.status !== 'active') return { revision: state.revision, evidence: [], feedback: [], understanding: [] };
    return {
      revision: state.revision,
      evidence: state.topics.flatMap((topic) =>
        topic.entries
          .filter((e) => ['user_work', 'execution_result', 'trial_result'].includes(e.kind))
          .slice(-4)
          .map((e) => ({
            id: `observation:${topic.id}:${e.id}`,
            sourceType: 'conversation' as const,
            sourceRef: e.sourceRef ?? this.topic(topic.id).source_key,
            revision: e.id,
            observation: `[${e.kind}] ${e.text}`.slice(0, 1000),
            observedAt: e.createdAt,
            freshUntil: now + 12 * 3600000,
            href: `/chat/${encodeURIComponent(e.sourceRef ?? this.topic(topic.id).source_key)}`,
          })),
      ).slice(-40),
      feedback: state.topics.flatMap((t) =>
        t.feedback
          .filter((f) => f.status === 'active' && f.scope !== 'once')
          .map((f) => ({ topicId: t.id, text: f.text, scope: f.scope, projectId: t.projectId })),
      ).slice(-40),
      understanding: state.topics.flatMap((t) => {
        const summary = t.entries.findLast((e) => e.kind === 'interpretation');
        return summary ? [{ topicId: t.id, summary: summary.text, projectId: t.projectId }] : [];
      }).slice(-10),
    };
  }

  analyzed(revision: number): void {
    const session = this.session();
    if (session?.status === 'active' && session.revision === revision) {
      this.repository.markSessionAnalyzed(session.id, revision);
    }
  }

  recordAnalysis(generationId: string, opportunities: HomeOpportunity[], now: number): void {
    for (const topic of this.state().topics) {
      this.repository.insertAnalysisSource(generationId, topic.id);
      const related = opportunities.find((o) => this.topicFor(o) === topic.id);
      if (related) this.entry(topic.id, `analysis:${generationId}`, 'interpretation', related.rationale, now);
    }
  }

  topicFor(opportunity: HomeOpportunity): string | undefined {
    for (const evidence of opportunity.evidence) {
      const match = /^observation:([^:]+):/.exec(evidence.id);
      if (match) {
        const topic = this.topic(match[1]!);
        if (!this.readable(topic.source_key)) throw new ObservationConflictError('Topic source is no longer readable');
        return match[1];
      }
    }
    return undefined;
  }

  trialFeedback(topicId: string): string[] {
    const state = this.state();
    const topic = state.topics.find((t) => t.id === topicId);
    if (!topic) throw new ObservationConflictError('Topic source is no longer readable');
    const lastAt = this.repository.getLastTrialCreatedAt(topicId);
    return state.topics.flatMap((t) =>
      t.feedback
        .filter((f) =>
          f.status === 'active'
          && (t.id === topicId || (f.scope === 'project' && topic.projectId && t.projectId === topic.projectId))
          && (f.scope !== 'once' || lastAt === null || f.createdAt > lastAt),
        )
        .map((f) => `[${f.scope}] ${f.text}`),
    );
  }

  recordTrial(topicId: string, opportunityId: string, taskId: string, now: number): void {
    const topic = this.topic(topicId);
    this.repository.insertTrialAndOriginLink({
      topicId,
      opportunityId,
      taskId,
      feedbackJson: JSON.stringify(this.trialFeedback(topicId)),
      sourceConversationId: topic.source_key,
      now,
    });
    this.entry(topicId, `trial:${opportunityId}`, 'trial_started', 'A trial task was created; its result is not yet verified.', now);
  }
}
