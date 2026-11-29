import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import type { ObservationState } from '@xopcai/gateway-contract';

import { OWNER_LEARNING_SESSION_SQL } from '../memory-learning/transcript-source.js';

export type ObservationSessionRow = {
  id: string;
  status: 'active' | 'paused';
  revision: number;
  start_at: number;
  last_processed_at: number | null;
  analyzed_revision: number;
};

export type ObservationTopicRow = {
  id: string;
  title: string;
  project_id: string | null;
  revision: number;
  source_key: string;
  excluded: number;
};

export type ObservationSourceRow = {
  conversation_id: string;
  transcript_id: string;
  seq: number;
  payload_json: string;
  role: string;
  entry_id: string;
  created_at: number;
  name: string | null;
  project_id: string | null;
};

export class HomeObservationRepository {
  constructor(private readonly db: DatabaseSync) {}

  findSession(ownerId: string, workspaceId: string): ObservationSessionRow | undefined {
    return this.db.prepare(
      'SELECT * FROM home_observation_sessions WHERE owner_id=? AND workspace_id=?',
    ).get(ownerId, workspaceId) as ObservationSessionRow | undefined;
  }

  findReadableTopic(id: string, ownerId: string, workspaceId: string): ObservationTopicRow | undefined {
    return this.db.prepare(
      `SELECT t.* FROM home_observation_topics t JOIN home_observation_sessions s ON s.id=t.session_id
       WHERE t.id=? AND s.owner_id=? AND s.workspace_id=? AND t.excluded=0`,
    ).get(id, ownerId, workspaceId) as ObservationTopicRow | undefined;
  }

  bumpSessionRevision(sessionId: string, now: number): void {
    this.db.prepare(
      'UPDATE home_observation_sessions SET revision=revision+1,last_processed_at=? WHERE id=?',
    ).run(now, sessionId);
  }

  insertEntryIgnore(input: {
    topicId: string;
    sourceKey: string;
    kind: string;
    text: string;
    now: number;
    sourceRef?: string;
  }): boolean {
    return Boolean(
      this.db.prepare(
        `INSERT OR IGNORE INTO home_observation_entries
         (id,topic_id,source_key,kind,text,source_ref,created_at) VALUES (?,?,?,?,?,?,?)`,
      ).run(
        randomUUID(),
        input.topicId,
        input.sourceKey,
        input.kind,
        input.text.slice(0, 1000),
        input.sourceRef ?? null,
        input.now,
      ).changes,
    );
  }

  findOperation(
    sessionId: string,
    operationId: string,
  ): { request_json: string; response_json: string } | undefined {
    return this.db.prepare(
      'SELECT request_json,response_json FROM home_observation_operations WHERE session_id=? AND operation_id=?',
    ).get(sessionId, operationId) as { request_json: string; response_json: string } | undefined;
  }

  insertOperation(
    sessionId: string,
    operationId: string,
    requestJson: string,
    responseJson: string,
  ): void {
    this.db.prepare(
      'INSERT INTO home_observation_operations VALUES (?,?,?,?)',
    ).run(sessionId, operationId, requestJson, responseJson);
  }

  insertSession(ownerId: string, workspaceId: string, startAt: number): void {
    this.db.prepare(
      "INSERT INTO home_observation_sessions(id,owner_id,workspace_id,status,start_at) VALUES (?,?,?,'active',?)",
    ).run(randomUUID(), ownerId, workspaceId, startAt);
  }

  setSessionStatus(sessionId: string, status: 'active' | 'paused'): void {
    this.db.prepare(
      'UPDATE home_observation_sessions SET status=? WHERE id=?',
    ).run(status, sessionId);
  }

  setSessionStartAtAndAdvanceCursors(sessionId: string, startAt: number): void {
    this.db.prepare(
      'UPDATE home_observation_sessions SET start_at=? WHERE id=?',
    ).run(startAt, sessionId);
    this.db.prepare(
      `INSERT INTO home_observation_cursors(session_id,source_id,through_seq)
       SELECT ?, transcript_id, MAX(seq) FROM transcript_entries GROUP BY transcript_id
       ON CONFLICT(session_id,source_id) DO UPDATE SET through_seq=MAX(through_seq,excluded.through_seq)`,
    ).run(sessionId);
  }

  insertFeedback(
    id: string,
    topicId: string,
    text: string,
    scope: string,
    now: number,
  ): void {
    this.db.prepare(
      "INSERT INTO home_observation_feedback VALUES (?,?,?,?,'active',?)",
    ).run(id, topicId, text, scope, now);
  }

  retractActiveFeedback(feedbackId: string, topicId: string): boolean {
    return Boolean(
      this.db.prepare(
        "UPDATE home_observation_feedback SET status='retracted' WHERE id=? AND topic_id=? AND status='active'",
      ).run(feedbackId, topicId).changes,
    );
  }

  purgeRetractedFeedbackArtifacts(topicId: string, feedbackId: string): void {
    this.db.prepare(
      'DELETE FROM home_observation_entries WHERE topic_id=? AND source_key=?',
    ).run(topicId, `feedback:${feedbackId}`);
    this.db.prepare(
      "DELETE FROM home_observation_entries WHERE topic_id=? AND kind='interpretation'",
    ).run(topicId);
    this.db.prepare(
      `DELETE FROM home_advice_generations WHERE generation_id IN
       (SELECT generation_id FROM home_observation_analysis_sources WHERE topic_id=?)`,
    ).run(topicId);
    this.db.prepare(
      "UPDATE home_observation_trials SET feedback_json='[]' WHERE topic_id=?",
    ).run(topicId);
  }

  forgetTopicData(topicId: string): void {
    this.db.prepare(
      `DELETE FROM home_advice_generations WHERE generation_id IN
       (SELECT generation_id FROM home_observation_analysis_sources WHERE topic_id=?)`,
    ).run(topicId);
    this.db.prepare(
      "UPDATE home_observation_topics SET excluded=1,title='',project_id=NULL WHERE id=?",
    ).run(topicId);
    this.db.prepare(
      `DELETE FROM transcript_entries WHERE role='custom'
       AND json_extract(payload_json,'$.customType')='home_observation_context'
       AND json_extract(payload_json,'$.details.topicId')=?`,
    ).run(topicId);
    this.db.prepare('DELETE FROM home_observation_entries WHERE topic_id=?').run(topicId);
    this.db.prepare('DELETE FROM home_observation_feedback WHERE topic_id=?').run(topicId);
    this.db.prepare("UPDATE home_observation_trials SET feedback_json='[]' WHERE topic_id=?").run(topicId);
  }

  bumpTopicRevision(topicId: string): void {
    this.db.prepare(
      'UPDATE home_observation_topics SET revision=revision+1 WHERE id=?',
    ).run(topicId);
  }

  listCandidateTranscriptSources(
    sessionId: string,
    startAt: number,
  ): Array<{ transcript_id: string; conversation_id: string; name: string | null; project_id: string | null }> {
    return this.db.prepare(
      `SELECT tr.transcript_id,s.conversation_id,s.name,s.project_id FROM transcripts tr
       JOIN sessions s ON s.conversation_id=tr.conversation_id
       WHERE s.source_channel!='automation' AND s.parent_conversation_id IS NULL AND ${OWNER_LEARNING_SESSION_SQL}
       AND COALESCE((SELECT user_context_mode FROM session_config WHERE conversation_id=s.conversation_id),'enabled')='enabled'
       AND EXISTS (
         SELECT 1 FROM transcript_entries e WHERE e.transcript_id=tr.transcript_id AND e.created_at>=?
         AND e.seq>COALESCE((SELECT through_seq FROM home_observation_cursors c WHERE c.session_id=? AND c.source_id=tr.transcript_id),0))
       ORDER BY COALESCE((SELECT through_seq FROM home_observation_cursors c WHERE c.session_id=? AND c.source_id=tr.transcript_id),0),tr.created_at LIMIT 100`,
    ).all(startAt, sessionId, sessionId) as Array<{
      transcript_id: string;
      conversation_id: string;
      name: string | null;
      project_id: string | null;
    }>;
  }

  listNewTranscriptEntries(
    sessionId: string,
    transcriptId: string,
    startAt: number,
  ): ObservationSourceRow[] {
    return this.db.prepare(
      `SELECT e.* FROM transcript_entries e WHERE e.transcript_id=? AND e.created_at>=?
       AND e.seq>COALESCE((SELECT through_seq FROM home_observation_cursors WHERE session_id=? AND source_id=?),0)
       ORDER BY e.seq LIMIT 40`,
    ).all(transcriptId, startAt, sessionId, transcriptId) as unknown as ObservationSourceRow[];
  }

  findTopicBySourceOrDiscussion(sessionId: string, sourceKey: string): ObservationTopicRow | undefined {
    return this.db.prepare(
      'SELECT * FROM home_observation_topics WHERE session_id=? AND (source_key=? OR discussion_conversation_id=?)',
    ).get(sessionId, sourceKey, sourceKey) as ObservationTopicRow | undefined;
  }

  findTopicBySourceKey(sessionId: string, sourceKey: string): ObservationTopicRow | undefined {
    return this.db.prepare(
      'SELECT * FROM home_observation_topics WHERE session_id=? AND source_key=?',
    ).get(sessionId, sourceKey) as ObservationTopicRow | undefined;
  }

  insertTopic(
    id: string,
    sessionId: string,
    sourceKey: string,
    title: string,
    projectId: string | null,
  ): void {
    this.db.prepare(
      'INSERT INTO home_observation_topics(id,session_id,source_key,title,project_id) VALUES (?,?,?,?,?)',
    ).run(id, sessionId, sourceKey, title, projectId);
  }

  advanceCursor(sessionId: string, sourceId: string, throughSeq: number): void {
    this.db.prepare(
      `INSERT INTO home_observation_cursors VALUES (?,?,?) ON CONFLICT(session_id,source_id)
       DO UPDATE SET through_seq=MAX(through_seq,excluded.through_seq)`,
    ).run(sessionId, sourceId, throughSeq);
  }

  insertCursorIgnore(sessionId: string, sourceId: string, throughSeq: number): void {
    this.db.prepare(
      'INSERT OR IGNORE INTO home_observation_cursors VALUES (?,?,?)',
    ).run(sessionId, sourceId, throughSeq);
  }

  listCandidateTaskReceipts(
    sessionId: string,
    startAt: number,
  ): Array<{
    conversation_id: string;
    name: string | null;
    project_id: string | null;
    run_id: string;
    status: string;
    summary: string;
    completion_verdict: string | null;
    finalized_at: number;
  }> {
    return this.db.prepare(
      `SELECT r.*,s.conversation_id,s.name,s.project_id FROM task_run_receipts r
       JOIN task_runs run ON run.run_id=r.run_id JOIN task_origin_links l ON l.task_id=run.task_id
       JOIN sessions s ON s.conversation_id=l.conversation_id
       WHERE r.finalized_at>=? AND ${OWNER_LEARNING_SESSION_SQL}
       AND COALESCE((SELECT user_context_mode FROM session_config WHERE conversation_id=s.conversation_id),'enabled')='enabled'
       AND NOT EXISTS (SELECT 1 FROM home_observation_cursors c WHERE c.session_id=? AND c.source_id='receipt:'||r.run_id)
       AND NOT EXISTS (SELECT 1 FROM home_observation_trials ot WHERE ot.task_id=run.task_id)
       AND NOT EXISTS (SELECT 1 FROM home_observation_topics ot WHERE ot.session_id=? AND ot.source_key=s.conversation_id AND ot.excluded=1)
       AND NOT EXISTS (
         SELECT 1 FROM home_observation_entries e JOIN home_observation_topics t ON t.id=e.topic_id
         WHERE t.session_id=? AND e.source_key='receipt:'||r.run_id)
       ORDER BY r.finalized_at LIMIT 100`,
    ).all(startAt, sessionId, sessionId, sessionId) as Array<{
      conversation_id: string;
      name: string | null;
      project_id: string | null;
      run_id: string;
      status: string;
      summary: string;
      completion_verdict: string | null;
      finalized_at: number;
    }>;
  }

  listTrialReceipts(
    sessionId: string,
  ): Array<{
    id: string;
    topic_id: string;
    run_id: string;
    status: string;
    summary: string;
    verification_json: string;
    completion_verdict: string | null;
    finalized_at: number;
  }> {
    return this.db.prepare(
      `SELECT l.id,l.topic_id,r.* FROM home_observation_trials l
       JOIN home_observation_topics t ON t.id=l.topic_id JOIN task_runs run ON run.task_id=l.task_id
       JOIN task_run_receipts r ON r.run_id=run.run_id WHERE t.session_id=? AND t.excluded=0 ORDER BY r.finalized_at DESC LIMIT 100`,
    ).all(sessionId) as Array<{
      id: string;
      topic_id: string;
      run_id: string;
      status: string;
      summary: string;
      verification_json: string;
      completion_verdict: string | null;
      finalized_at: number;
    }>;
  }

  hasAnyTasks(): boolean {
    return Boolean(this.db.prepare('SELECT 1 FROM tasks LIMIT 1').get());
  }

  listCandidateWorkConversations(): string[] {
    const rows = this.db.prepare(
      `SELECT s.conversation_id FROM sessions s
       WHERE s.source_channel!='automation' AND s.parent_conversation_id IS NULL AND s.hidden_from_session_list=0
       AND COALESCE(CASE WHEN json_valid(s.custom_data_json) THEN json_extract(s.custom_data_json, '$.workDiscovery') END, 0) != 1
       AND ${OWNER_LEARNING_SESSION_SQL}
       AND COALESCE((SELECT user_context_mode FROM session_config WHERE conversation_id=s.conversation_id),'enabled')='enabled'
       AND EXISTS (SELECT 1 FROM transcripts tr JOIN transcript_entries e ON e.transcript_id=tr.transcript_id
         WHERE tr.conversation_id=s.conversation_id AND e.role='user')
       ORDER BY s.updated_at DESC LIMIT 20`,
    ).all() as Array<{ conversation_id: string }>;
    return rows.map((row) => row.conversation_id);
  }

  listActiveTopics(sessionId: string, topicIds?: readonly string[]): ObservationTopicRow[] {
    return this.db.prepare(
      `SELECT * FROM home_observation_topics WHERE session_id=? AND excluded=0 ${
        topicIds ? `AND id IN (${topicIds.map(() => '?').join(',') || 'NULL'})` : ''
      } ORDER BY rowid DESC ${topicIds ? '' : 'LIMIT 20'}`,
    ).all(sessionId, ...(topicIds ?? [])) as ObservationTopicRow[];
  }

  listRecentEntries(topicId: string): ObservationState['topics'][number]['entries'] {
    return this.db.prepare(
      'SELECT id,kind,text,source_ref AS sourceRef,created_at AS createdAt FROM home_observation_entries WHERE topic_id=? ORDER BY created_at DESC,rowid DESC LIMIT 20',
    ).all(topicId) as ObservationState['topics'][number]['entries'];
  }

  findEntryTranscriptPayload(entryId: string): string | undefined {
    const row = this.db.prepare(
      'SELECT payload_json FROM transcript_entries WHERE entry_id=(SELECT source_key FROM home_observation_entries WHERE id=?)',
    ).get(entryId) as { payload_json: string } | undefined;
    return row?.payload_json;
  }

  listRecentFeedback(topicId: string): ObservationState['topics'][number]['feedback'] {
    return this.db.prepare(
      'SELECT id,text,scope,status,created_at AS createdAt FROM home_observation_feedback WHERE topic_id=? ORDER BY created_at DESC LIMIT 40',
    ).all(topicId) as ObservationState['topics'][number]['feedback'];
  }

  listRecentTrials(topicId: string): ObservationState['topics'][number]['trials'] {
    return this.db.prepare(
      `SELECT t.task_id AS taskId,t.title,t.phase,t.resolution,t.version AS taskVersion FROM home_observation_trials l
       JOIN tasks t ON t.task_id=l.task_id WHERE l.topic_id=? ORDER BY l.created_at DESC LIMIT 10`,
    ).all(topicId) as ObservationState['topics'][number]['trials'];
  }

  markSessionAnalyzed(sessionId: string, revision: number): void {
    this.db.prepare(
      'UPDATE home_observation_sessions SET analyzed_revision=? WHERE id=?',
    ).run(revision, sessionId);
  }

  insertAnalysisSource(generationId: string, topicId: string): void {
    this.db.prepare(
      'INSERT OR IGNORE INTO home_observation_analysis_sources VALUES (?,?)',
    ).run(generationId, topicId);
  }

  getLastTrialCreatedAt(topicId: string): number | null {
    const row = this.db.prepare(
      'SELECT MAX(created_at) AS at FROM home_observation_trials WHERE topic_id=?',
    ).get(topicId) as { at: number | null };
    return row.at;
  }

  insertTrialAndOriginLink(input: {
    topicId: string;
    opportunityId: string;
    taskId: string;
    feedbackJson: string;
    sourceConversationId: string;
    now: number;
  }): void {
    this.db.prepare(
      'INSERT OR IGNORE INTO home_observation_trials VALUES (?,?,?,?,?,?)',
    ).run(randomUUID(), input.topicId, input.opportunityId, input.taskId, input.feedbackJson, input.now);
    this.db.prepare(
      `INSERT OR IGNORE INTO task_origin_links(task_id,conversation_id,created_at,origin_transcript_id)
       SELECT ?,conversation_id,?,active_transcript_id FROM sessions WHERE conversation_id=?`,
    ).run(input.taskId, input.now, input.sourceConversationId);
  }

  getTopicSourceKey(topicId: string): string {
    const row = this.db.prepare(
      'SELECT source_key FROM home_observation_topics WHERE id=?',
    ).get(topicId) as { source_key: string } | undefined;
    return row!.source_key;
  }

  findTrialTaskId(topicId: string, opportunityId: string): string | undefined {
    const row = this.db.prepare(
      'SELECT task_id FROM home_observation_trials WHERE topic_id=? AND opportunity_id=?',
    ).get(topicId, opportunityId) as { task_id: string } | undefined;
    return row?.task_id;
  }

  getTopicDiscussionConversationId(topicId: string): string | null {
    const row = this.db.prepare(
      'SELECT discussion_conversation_id AS id FROM home_observation_topics WHERE id=?',
    ).get(topicId) as { id: string | null };
    return row.id;
  }

  setTopicDiscussionConversationId(topicId: string, conversationId: string): void {
    this.db.prepare(
      'UPDATE home_observation_topics SET discussion_conversation_id=? WHERE id=?',
    ).run(conversationId, topicId);
  }

  sessionExists(conversationId: string): boolean {
    return Boolean(
      this.db.prepare('SELECT 1 FROM sessions WHERE conversation_id=?').get(conversationId),
    );
  }

  getProactivitySettingsPayload(ownerId: string): string | undefined {
    const row = this.db.prepare(
      "SELECT payload FROM durable_state WHERE namespace = 'personal-proactivity' AND scope = ? AND key = 'settings'",
    ).get(ownerId) as { payload: string } | undefined;
    return row?.payload;
  }
}
