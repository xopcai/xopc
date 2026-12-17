import { randomUUID } from 'node:crypto';

import type { AgentService } from '../agent/service.js';
import { saveProactiveItem } from '../proactive-hub/repository.js';
import { emitSessionTranscriptUpdate } from '../session/transcript-events.js';
import { appendTranscriptEntry } from '../storage/sqlite/transcript-repository.js';
import { getSqliteDatabase as db, runSqliteWriteTransaction as write } from '../storage/sqlite/transaction.js';
import { createLogger } from '../utils/logger.js';
import type { Config } from '../config/schema.js';
import { readConnectedPull } from './connectedReview.js';
import { isWithdrawn, incompleteMail } from './followupCapabilities.js';
import { draftTarget, invalidateDrafts, reviewReader, reviewContext, runReview, requestReview } from './review.js';
import { eligible, indexPage } from './resources.js';
import { discover } from './discovery.js';
import { validate } from './decision.js';
import { eventCenterEnabled, shadowMode } from './registry.js';
import { recoverReplies } from './replyReceipts.js';
import { onDeliveryWake, onSubscriptionsChanged, subscriptionsChanged } from './changes.js';
import { WatchCoordinator } from './watchCoordinator.js';
import { SourceCoordinator } from './sources.js';
import { history, target, validSelectors } from './subscriptions.js';

const log = createLogger('EventDelivery');

const INVALID_DECISION_MESSAGES = new Set([
  'Invalid evidence or member',
  'Delivery required',
  'Missing receipt',
  'Incomplete decision',
  'Unverified draft',
  'Unverified local draft',
  'Missing verified coverage',
  'Review results require a presentation',
  'Unknown path',
]);

const STALE_EVALUATION_MESSAGES = new Set([
  'Stale evaluation',
  'Review obsolete',
  'Revision changed',
  'Outdated draft',
  'Inactive review scope',
  'Changed repository',
]);

export function classifyBatchError(err: unknown): string {
  if (!(err instanceof Error)) return 'evaluation_failed';
  const msg = err.message;
  if (msg.includes('budget exhausted') || msg === 'Unknown event model price') return 'budget_exhausted';
  if (err.name === 'TimeoutError' || err.name === 'AbortError' || msg.includes('timed out')) return 'timeout';
  if (STALE_EVALUATION_MESSAGES.has(msg)) return 'stale_evaluation';
  if (msg === 'Batch too large' || msg === 'Snapshot unsupported') return 'batch_too_large';
  if (msg === 'Incomplete batch' || msg === 'Incomplete mail content') return 'incomplete_batch';
  if (err instanceof SyntaxError || err.name === 'ZodError' || INVALID_DECISION_MESSAGES.has(msg)) {
    return 'invalid_decision';
  }
  return 'evaluation_failed';
}
interface Batch {
  id: string;
  original_batch: string | null;
  subscription_id: string;
  partition_id: string;
  revision: number;
  state: string;
  conversation_id: string;
  transcript_id: string;
  agent_id: string;
  project_id: string | null;
  resource: string;
  purpose: string;
  notification: string;
  lease: string;
  attempt: number;
  context_version: string;
}
interface Dependencies {
  config?: () => Config;
  run: AgentService['runEventTurn'];
  busy: (key: string) => boolean;
  notify: (key: string, entryId: string) => void;
  changed?: (key: string) => void;
  maxConcurrency?: number;
}
const joined = `SELECT b.*,s.conversation_id,s.transcript_id,s.agent_id,s.project_id,s.purpose,s.resource,s.notification
  FROM subscription_batches b JOIN conversation_subscriptions s ON b.subscription_id=s.id`;

function version(transcript: string) {
  return String(
    db()
      .prepare('SELECT entry_id FROM transcript_entries WHERE transcript_id=? ORDER BY seq DESC LIMIT 1')
      .get(transcript)?.entry_id ?? '',
  );
}

export function current(
  row: Pick<
    Batch,
    'subscription_id' | 'conversation_id' | 'transcript_id' | 'agent_id' | 'project_id' | 'resource' | 'revision'
  >,
  config?: () => Config,
) {
  const parent = db()
    .prepare(
      `SELECT p.conversation_id,p.state,p.transcript_id,p.project_id FROM conversation_subscriptions s
   JOIN conversation_subscriptions p ON p.id=s.parent_id WHERE s.id=?`,
    )
    .get(row.subscription_id);
  if (parent) {
    if (!config || parent.state !== 'active') return false;
    const parentTarget = target(String(parent.conversation_id));
    if (
      parentTarget.transcript !== parent.transcript_id ||
      parentTarget.projectId !== (parent.project_id ?? null) ||
      !eligible(config(), String(parent.conversation_id)).all.some(
        (s) => s.id === row.conversation_id && s.transcript === row.transcript_id,
      )
    )
      return false;
  }
  const key = row.conversation_id;
  const session = target(key);
  return (
    session.transcript === row.transcript_id &&
    session.agent === row.agent_id &&
    session.projectId === (row.project_id ?? null) &&
    validSelectors(row.subscription_id, row.resource) &&
    !!db()
      .prepare(`SELECT 1 FROM conversation_subscriptions WHERE id=? AND revision=? AND project_id IS ? AND state='active'`)
      .get(row.subscription_id, row.revision, session.projectId)
  );
}

function stale(row: Batch) {
  db()
    .prepare(
      "UPDATE subscription_batches SET state='stale',lease=NULL WHERE id=? AND state NOT IN ('published','inbox','waiting_user','answered','recorded','silent','cancelled')",
    )
    .run(row.id);
}

function claim(busy: Dependencies['busy'], config?: () => Config) {
  return write((conn) => {
    const now = Date.now();
    const pending = conn
      .prepare(
        `${joined}
      WHERE ((b.state IN ('open','retry','ready','waiting_task') AND b.due<=?) OR (b.state='running' AND b.lease_until<=?))
      AND NOT EXISTS (SELECT 1 FROM subscription_batches other JOIN conversation_subscriptions o ON other.subscription_id=o.id
        WHERE o.conversation_id=s.conversation_id AND other.id!=b.id AND
          ((other.state='running' AND other.lease_until>?) OR
           (other.state IN ('ready','retry','running','open','waiting_task') AND
             (other.due<b.due OR (other.due=b.due AND other.rowid<b.rowid)))))
      ORDER BY b.due,b.rowid`,
      )
      .all(now, now, now) as unknown as Batch[];
    for (const row of pending) {
      if (busy(row.conversation_id)) continue;
      try {
        if (!current(row, config)) {
          stale(row);
          continue;
        }
      } catch {
        stale(row);
        continue;
      }
      if (row.state === 'ready') return row;
      const lease = randomUUID();
      const snapshot = version(row.transcript_id);
      conn
        .prepare(
          `UPDATE subscription_batches SET lease=?,lease_until=?,state='running',attempt=attempt+1,
        context_version=?,error=NULL WHERE id=?`,
        )
        .run(lease, now + 90000, snapshot, row.id);
      return { ...row, lease, attempt: row.attempt + 1, state: 'running', context_version: snapshot };
    }
  });
}

function publish(row: Batch, busy: Dependencies['busy'], config?: () => Config) {
  write((conn) => {
    const result = conn
      .prepare(
        `SELECT p.* FROM subscription_publications p JOIN subscription_batches b ON b.id=p.batch_id
      WHERE b.id=? AND b.state='ready'`,
      )
      .get(row.id);
    if (!result || busy(row.conversation_id)) return;
    if (
      !current(row, config) ||
      version(row.transcript_id) !== row.context_version ||
      !conn.prepare('SELECT 1 FROM subscription_batches WHERE id=? AND context_version IS NOT NULL').get(row.id)
    )
      return stale(row);
    const inbox = row.notification === 'history_only';
    if (inbox && result.kind === 'question') {
      const eventIds = conn
        .prepare('SELECT event_id FROM subscription_run_items WHERE batch_id=?')
        .all(row.id)
        .map((item) => String(item.event_id));
      const ref = 'event-question:' + row.id;
      saveProactiveItem({
        ownerId: 'local-owner',
        agentId: row.agent_id,
        coalesceKey: ref,
        sourceEventIds: eventIds,
        tier: 'tier_a_inbox',
        category: 'info',
        state: 'ready',
        idempotencyKey: ref,
        title: row.resource,
        summary: String(result.body),
        validUntil: Date.now() + 86400000,
        provenance: {
          source: 'event-center',
          eventType: 'subscription.question',
          trust: 'system',
          coalescedCount: eventIds.length,
          matchedThreadId: row.conversation_id,
          subscriptionId: row.subscription_id,
          reason: 'waiting_user',
          evidenceRefs: eventIds,
          score: { actionability: 1, urgency: 0, novelty: 0, preparedness: 0, disruptionPenalty: 0, netScore: 1 },
        },
      });
    }
    if (!inbox) {
      const message = {
        role: 'assistant' as const,
        api: 'openai-responses' as const,
        provider: 'xopc',
        model: 'event-subscription',
        content: [{ type: 'text' as const, text: `[${row.resource}] ${result.body}` }],
        stopReason: 'stop' as const,
        timestamp: Date.now(),
        metadata: { type: 'event_subscription_result', subscriptionId: row.subscription_id, batchId: row.id },
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      };
      appendTranscriptEntry(row.conversation_id, message, {
        transcriptId: row.transcript_id,
        entryId: String(result.entry_id),
      });
    }
    const state = inbox
      ? result.kind === 'question'
        ? 'inbox'
        : 'recorded'
      : result.kind === 'question'
        ? 'waiting_user'
        : 'published';
    conn.prepare('UPDATE subscription_batches SET state=? WHERE id=?').run(state, row.id);
  });
}

function flushNotifications(notify: Dependencies['notify']) {
  const rows = db()
    .prepare(
      `SELECT p.entry_id,s.conversation_id FROM subscription_publications p
    JOIN subscription_batches b ON b.id=p.batch_id JOIN conversation_subscriptions s ON s.id=b.subscription_id
    JOIN sessions c ON c.conversation_id=s.conversation_id AND c.active_transcript_id=s.transcript_id AND c.project_id IS s.project_id
    WHERE p.notified=0 AND b.state IN ('published','waiting_user','answered') AND s.state='active' AND s.revision=b.revision
    LIMIT 20`,
    )
    .all();
  for (const row of rows) {
    const key = String(row.conversation_id);
    emitSessionTranscriptUpdate({ conversationId: key });
    notify(key, String(row.entry_id));
    db().prepare('UPDATE subscription_publications SET notified=1 WHERE entry_id=?').run(row.entry_id);
  }
}

export class EventCenter {
  private sources = new SourceCoordinator();
  private watches = new WatchCoordinator();
  private unsubscribe?: () => void;
  private unwake?: () => void;
  private shutdown = new AbortController();
  private timer?: ReturnType<typeof setInterval>;
  private wakeTimer?: ReturnType<typeof setTimeout>;
  private activeBatches = new Map<string, Promise<void>>();
  private maintenanceDue = 0;
  private nextIndex = 0;
  private indexOffset = 0;
  private readonly maxConcurrency: number;

  constructor(private deps: Dependencies) {
    this.maxConcurrency = Math.max(1, Math.floor(deps.maxConcurrency ?? 4));
  }

  private isConversationBusy(key: string) {
    return this.activeBatches.has(key) || this.deps.busy(key);
  }

  private scheduleDispatch() {
    if (!this.timer || this.shutdown.signal.aborted || this.wakeTimer) return;
    this.wakeTimer = setTimeout(() => {
      this.wakeTimer = undefined;
      try {
        this.dispatchAvailable();
      } catch (err) {
        log.warn({ err, phase: 'delivery' }, 'Event delivery dispatch failed');
      }
    }, 0);
    this.wakeTimer.unref();
  }

  private prepareCycle() {
    if (this.deps.config) discover(this.deps.config());
    const answered = db()
      .prepare(
        `UPDATE subscription_batches SET state='answered' WHERE state='waiting_user' AND EXISTS (
      SELECT 1 FROM subscription_publications p JOIN transcript_entries q ON q.entry_id=p.entry_id
      WHERE p.batch_id=subscription_batches.id AND 'user'=(
        SELECT reply.role FROM transcript_entries reply
        WHERE reply.transcript_id=q.transcript_id AND reply.seq>q.seq AND reply.entry_kind='message'
          AND reply.role IN ('user','assistant')
          AND COALESCE(json_extract(reply.payload_json,'$.metadata.hiddenFromClient'),0)=0
        ORDER BY reply.seq LIMIT 1
      )
    ) RETURNING (SELECT conversation_id FROM conversation_subscriptions WHERE id=subscription_batches.subscription_id) AS conversationId`,
      )
      .all();
    for (const row of answered) if (row.conversationId) subscriptionsChanged(String(row.conversationId));
    try {
      flushNotifications(this.deps.notify);
    } catch (err) {
      log.warn({ err, phase: 'recovery' }, 'Event notification still pending');
    }
  }

  private launchClaimedBatch(row: Batch): Promise<void> {
    subscriptionsChanged(row.conversation_id);
    let task!: Promise<void>;
    task = (async () => {
      try {
        await this.processBatch(row);
      } finally {
        if (this.activeBatches.get(row.conversation_id) === task) {
          this.activeBatches.delete(row.conversation_id);
        }
        subscriptionsChanged(row.conversation_id);
      }
    })();
    this.activeBatches.set(row.conversation_id, task);
    return task;
  }

  private dispatchAvailable() {
    if (!eventCenterEnabled() || shadowMode() || this.shutdown.signal.aborted) return;
    this.prepareCycle();
    while (this.activeBatches.size < this.maxConcurrency && !this.shutdown.signal.aborted) {
      const row = claim((key) => this.isConversationBusy(key), this.deps.config);
      if (!row) break;
      const task = this.launchClaimedBatch(row);
      void task
        .catch((err) => {
          log.warn(
            { err, batchId: row.id, subscriptionId: row.subscription_id, conversationId: row.conversation_id, phase: 'delivery' },
            'Event delivery will retry',
          );
        })
        .finally(() => {
          this.scheduleDispatch();
        });
    }
  }

  start() {
    if (!eventCenterEnabled() || this.timer) return;
    this.shutdown = new AbortController();
    recoverReplies(true);
    if (this.deps.changed) this.unsubscribe = onSubscriptionsChanged(this.deps.changed);
    this.unwake = onDeliveryWake(() => this.scheduleDispatch());
    this.timer = setInterval(() => {
      try {
        recoverReplies();
        if (Date.now() >= this.maintenanceDue) {
          write((conn) => {
            conn
              .prepare("DELETE FROM conversation_subscriptions WHERE state='draft' AND created_at<?")
              .run(Date.now() - 900000);
            conn
              .prepare(
                `DELETE FROM subscription_batches WHERE opened<? AND state IN
              ('superseded','stale','cancelled','silent','answered','recorded','inbox','shadow','published')
              AND NOT EXISTS (SELECT 1 FROM event_reply_approvals a WHERE a.batch_id=subscription_batches.id AND a.state IN ('sending','unknown'))
              AND NOT EXISTS (SELECT 1 FROM subscription_batches r WHERE r.original_batch=subscription_batches.id
                AND r.state IN ('open','retry','running','ready','failed','waiting_task'))`,
              )
              .run(Date.now() - 30 * 86400000);
          });
          this.maintenanceDue = Date.now() + 3600000;
        }
        if (this.deps.config && !shadowMode() && Date.now() >= this.nextIndex) {
          this.nextIndex = Date.now() + 10000;
          const row = db()
            .prepare(
              "SELECT DISTINCT conversation_id FROM conversation_subscriptions WHERE discovery IS NOT NULL AND state='active' ORDER BY conversation_id LIMIT 1 OFFSET ?",
            )
            .get(this.indexOffset);
          if (row) {
            this.indexOffset++;
            try {
              indexPage(this.deps.config(), String(row.conversation_id));
            } catch (err) {
              log.warn({ err, conversationId: String(row.conversation_id), phase: 'index' }, 'Discovery scope unavailable');
            }
          } else this.indexOffset = 0;
        }
        this.watches.sync();
        this.sources.sync();
        this.dispatchAvailable();
      } catch (err) {
        log.warn({ err, phase: 'watch' }, 'Source reconciliation failed');
      }
    }, 1000);
    this.timer.unref();
  }

  async stop() {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.unwake?.();
    this.unwake = undefined;
    if (this.wakeTimer) {
      clearTimeout(this.wakeTimer);
      this.wakeTimer = undefined;
    }
    clearInterval(this.timer);
    this.timer = undefined;
    this.shutdown.abort();
    this.watches.stop();
    this.sources.stop();
    await Promise.allSettled([...this.activeBatches.values()]);
  }

  async tick() {
    if (!eventCenterEnabled() || shadowMode() || this.shutdown.signal.aborted) return;
    this.prepareCycle();
    const row = claim((key) => this.isConversationBusy(key), this.deps.config);
    if (!row) return;
    await this.launchClaimedBatch(row);
  }

  private async processBatch(row: Batch) {
    if (row.state === 'running') {
      const invalidated = new AbortController();
      const signal = AbortSignal.any([this.shutdown.signal, invalidated.signal, AbortSignal.timeout(65000)]);
      const assertCurrent = () => {
        if (
          signal.aborted ||
          shadowMode() ||
          this.deps.busy(row.conversation_id) ||
          !current(row, this.deps.config) ||
          version(row.transcript_id) !== row.context_version ||
          !db()
            .prepare(
              "SELECT 1 FROM subscription_batches WHERE id=? AND state='running' AND lease=? AND lease_until>? AND context_version IS NOT NULL",
            )
            .get(row.id, row.lease, Date.now())
        )
          throw new Error('Stale evaluation');
      };
      const guard = setInterval(() => {
        try {
          assertCurrent();
        } catch {
          invalidated.abort();
        }
      }, 1000);
      guard.unref();
      try {
        assertCurrent();
        const events = db()
          .prepare(
            `SELECT e.event_id AS eventId,e.event_type AS type,e.source,e.schema_version AS schemaVersion,e.occurred_at_ms AS occurredAtMs,e.ingested_at_ms AS ingestedAtMs,e.payload_json
          FROM subscription_deliveries d JOIN automation_events e ON d.event_id=e.event_id
          WHERE d.batch_id=? AND d.superseded_by IS NULL ORDER BY d.rowid`,
          )
          .all(row.original_batch ?? row.id)
          .map(({ payload_json, ...event }) => ({
            eventId: String(event.eventId),
            type: event.type,
            schemaVersion: event.schemaVersion,
            occurredAtMs: event.occurredAtMs,
            ingestedAtMs: event.ingestedAtMs,
            source: event.source,
            payload: JSON.parse(String(payload_json)),
          }));
        if (
          events.length !==
          Number(
            db()
              .prepare('SELECT count(*) AS n FROM subscription_deliveries WHERE batch_id=? AND superseded_by IS NULL')
              .get(row.original_batch ?? row.id)?.n,
          )
        )
          throw new Error('Incomplete batch');
        const read = () => history(row.conversation_id, row.subscription_id, row.partition_id);
        const receipts = read();
        const summary = receipts
          .slice(0, 5)
          .map(({ eventId, receiptId, decision, reason, completed, source, type, resultId }) => ({
            eventId,
            receiptId,
            decision,
            reason,
            completed,
            source,
            type,
            resultId,
          }));
        while (JSON.stringify(summary).length > 800) summary.pop();
        const reader = reviewReader(row);
        const snapshot = await reader?.snapshot(signal);
        if (snapshot) {
          assertCurrent();
          invalidateDrafts(row.resource, snapshot);
          if (
            await runReview(
              row,
              snapshot,
              (content) => this.deps.run({ key: row.conversation_id, content, read, assertCurrent, signal }),
              signal,
              assertCurrent,
            )
          )
            return;
        }
        const connectedPull = await readConnectedPull(row.subscription_id, assertCurrent, signal);
        const content = JSON.stringify({
          connectedPull,
          pullRequest: snapshot ? reviewContext(row, snapshot) : undefined,
          purpose: row.purpose,
          resource: row.resource,
          notification: row.notification,
          currentTask: events.some((event) => event.source === 'tasks')
            ? {
                ...db()
                  .prepare(
                    'SELECT title,phase,resolution,priority,version FROM tasks WHERE task_id=? AND project_id IS ?',
                  )
                  .get(row.resource, row.project_id ?? null),
                waits: db()
                  .prepare(
                    "SELECT kind,substr(reason,1,300) AS reason FROM task_waits WHERE task_id=? AND status='active' LIMIT 5",
                  )
                  .all(row.resource),
              }
            : undefined,
          events,
          history: summary,
        });
        if (content.length > 64000) throw new Error('Batch too large');
        const raw = await this.deps.run({ key: row.conversation_id, content, read, assertCurrent, signal });
        const withdrawn = events.length > 0 && events.every((e) => isWithdrawn(String(e.source), e.payload));
        if (snapshot && !withdrawn && requestReview(row, snapshot, raw, assertCurrent)) return;
        const decision = validate(
          raw,
          events.map((e) => String(e.eventId)),
          receipts,
          row.notification,
        );
        const output = decision.presentation;
        if (output.kind === 'local_draft') {
          if (
            !connectedPull ||
            !decision.items.some((i) => i.decision === 'execute') ||
            (await readConnectedPull(row.subscription_id, assertCurrent, signal))?.version !== connectedPull.version
          )
            throw new Error('Unverified local draft');
        }
        if (output.kind === 'draft') {
          if (withdrawn || !reader || !snapshot || !decision.items.some((x) => x.decision === 'execute'))
            throw new Error('Unverified draft');
          const latest = await reader.snapshot(signal);
          if (draftTarget(latest, output.thread) !== draftTarget(snapshot, output.thread))
            throw new Error('Outdated draft');
        }
        if (output.kind === 'silent' && events.some((e) => incompleteMail(String(e.source), e.payload)))
          throw new Error('Incomplete mail content');
        if (snapshot && output.kind === 'silent' && reviewContext(row, snapshot).reviewResult)
          throw new Error('Review results require a presentation');
        if (snapshot && output.kind === 'silent' && output.reason === 'already_handled') {
          const context = reviewContext(row, snapshot);
          const prev = context.previous;
          if (!prev || prev.head !== snapshot.head || prev.base !== snapshot.base)
            throw new Error('Missing verified coverage');
        }
        write((conn) => {
          assertCurrent();
          if (output.kind === 'draft' && snapshot)
            conn
              .prepare("INSERT INTO subscription_drafts VALUES(?,?,?,?,'active')")
              .run(row.id, row.resource, output.thread, draftTarget(snapshot, output.thread));
          const presentation = decision.presentation;
          for (const item of decision.items) {
            conn
              .prepare('INSERT INTO subscription_run_items VALUES (?,?,?,?,?,?)')
              .run(
                row.id,
                item.eventId,
                item.decision,
                presentation.kind === 'silent' ? presentation.reason : null,
                JSON.stringify(item.evidenceRefs),
                Date.now(),
              );
          }
          if (presentation.kind !== 'silent') {
            conn
              .prepare('INSERT INTO subscription_publications (batch_id,kind,body,entry_id) VALUES (?,?,?,?)')
              .run(
                row.id,
                presentation.kind,
                presentation.kind === 'draft'
                  ? '[草稿 · ' + presentation.thread + '] ' + presentation.text
                  : presentation.kind === 'local_draft'
                    ? '[站内草稿 · ' + (connectedPull?.head?.slice(0, 10) ?? row.resource) + '] ' + presentation.text
                    : presentation.text,
                randomUUID(),
              );
          }
          conn
            .prepare('UPDATE subscription_batches SET state=?,lease=NULL WHERE id=?')
            .run(presentation.kind === 'silent' ? 'silent' : 'ready', row.id);
        });
      } catch (err) {
        const errorCode = classifyBatchError(err);
        // Parser and provider errors can include private event text.
        log.warn(
          {
            batchId: row.id,
            subscriptionId: row.subscription_id,
            conversationId: row.conversation_id,
            attempt: row.attempt,
            errorCode,
            phase: 'evaluate',
          },
          `Event batch evaluation failed (${errorCode})`,
        );
        db()
          .prepare(
            `UPDATE subscription_batches SET state=?,due=?,error=?,lease=NULL
          WHERE id=? AND state='running' AND lease=?`,
          )
          .run(
            row.attempt >= 3 ? 'failed' : 'retry',
            Date.now() + 1000 * 2 ** Math.min(row.attempt, 6),
            errorCode,
            row.id,
            row.lease,
          );
        return;
      } finally {
        clearInterval(guard);
      }
    }
    const draft = db().prepare('SELECT * FROM subscription_drafts WHERE batch_id=?').get(row.id);
    if (draft) {
      const reader = reviewReader(row);
      if (!reader || !current(row, this.deps.config) || draft.state !== 'active') return stale(row);
      const state = await reader
        .snapshot(AbortSignal.any([this.shutdown.signal, AbortSignal.timeout(12000)]))
        .catch(() => undefined);
      if (!state) {
        db()
          .prepare("UPDATE subscription_batches SET due=?,error='snapshot_unavailable' WHERE id=? AND state='ready'")
          .run(Date.now() + 15000, row.id);
        return;
      }
      if (!current(row, this.deps.config)) return stale(row);
      invalidateDrafts(row.resource, state);
      if (!db().prepare("SELECT 1 FROM subscription_drafts WHERE batch_id=? AND state='active'").get(row.id))
        return stale(row);
    }
    publish(row, this.deps.busy, this.deps.config);
    flushNotifications(this.deps.notify);
  }
}
