import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { memorySearchText } from '../../../memory-store/search-text.js';
import { closeXopcDatabase, openXopcDatabase } from '../connection.js';
import { ensureXopcDatabaseSchema, readSchemaVersion, setSchemaVersion, XOPC_DB_MINIMUM_SCHEMA_VERSION, XOPC_DB_SCHEMA_VERSION } from '../schema.js';
import { readSqliteAsset, resolveSqliteAssetPath } from '../sql-assets.js';

const baselineSchema = readFileSync(new URL('./fixtures/schema-v302.sql', import.meta.url), 'utf8');
const files = readdirSync(resolveSqliteAssetPath('upgrades')).sort();
const directories: string[] = [];
afterEach(() => {
  closeXopcDatabase();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function historicalDatabase(version: number, path = ':memory:'): DatabaseSync {
  const db = new DatabaseSync(path);
  db.function('xopc_memory_search_text', { deterministic: true }, value => memorySearchText(String(value ?? '')));
  db.function('xopc_space_search_text', { deterministic: true }, value => String(value ?? '').normalize('NFKC').toLowerCase());
  db.function('xopc_operation_id', () => null);
  db.exec(baselineSchema);
  db.exec(`
    INSERT INTO sessions(conversation_id, agent_id, active_transcript_id, created_at, updated_at, last_accessed_at)
      VALUES ('conversation-1', 'main', 'transcript-1', 1, 2, 3);
    INSERT INTO session_config(conversation_id, thinking_level, updated_at)
      VALUES ('conversation-1', 'high', 2);
    INSERT INTO transcripts(transcript_id, conversation_id, created_at, cwd) VALUES ('transcript-1', 'conversation-1', 1, '/workspace');
    INSERT INTO transcript_entries(entry_id, transcript_id, seq, entry_kind, role, payload_json, created_at)
      VALUES ('entry-1', 'transcript-1', 1, 'message', 'user', '{"text":"keep my history"}', 1);
    INSERT INTO notes(note_id, title, kind, status, payload_json, created_at, updated_at)
      VALUES ('note-1', 'Keep my note', 'text', 'active', '{}', 1, 2);
    INSERT INTO tasks(task_id, title, phase, priority, source, created_at, updated_at)
      VALUES ('task-1', 'Keep my task', 'ready', 'normal', 'user', 1, 2);
    INSERT INTO task_contracts(task_id, version, objective, created_by_json, created_at)
      VALUES ('task-1', 1, 'Keep my task', '{"kind":"user"}', 1);
    INSERT INTO knowledge_items(knowledge_id, principal_id, kind, scope_type, content, canonical_key, status, confidence, importance, origin_class, created_at, updated_at)
      VALUES ('memory-1', 'owner', 'note', 'global', '保留我的记忆', 'memory-1', 'active', 1, 1, 'owner', 1, 2);
    INSERT INTO automations(automation_id, name, enabled, trigger_json, action_json, delivery_json, created_at_ms, updated_at_ms)
      VALUES ('automation-1', 'Keep my automation', 1, '{"type":"cron","cron":"0 9 * * *"}', '{"type":"agent","message":"Hello"}', '{"notificationPolicy":"attention"}', 1, 2);
    INSERT INTO connector_accounts(id, connector_id, principal_id, identity_json, created_at, updated_at)
      VALUES ('account-1', 'mail', 'owner', '{"email":"test@example.com"}', '2026-09-24T00:00:00Z', '2026-09-24T00:00:00Z');
    INSERT INTO session_inputs(id, conversation_id, client_message_id, requested_delivery,
      effective_delivery, status, content, origin_json, position, created_at_ms, updated_at_ms)
      VALUES ('legacy-task-input', 'conversation-1', 'task-collaboration:legacy', 'next',
        'next', 'interrupted', 'Keep task input', '{"type":"system","source":"task"}', 1, 1, 2);
    INSERT INTO agents(id, enabled, profile_json, overrides_json, provisioning_state, revision, created_at, updated_at)
      VALUES ('main', 1, '{"name":"My agent"}', '{"model":"provider/model"}', 'ready', 1, 1, 2);
  `);
  for (const file of files) {
    const target = Number(file.slice(0, 3));
    if (target > XOPC_DB_MINIMUM_SCHEMA_VERSION && target <= version) db.exec(readSqliteAsset(`upgrades/${file}`));
  }
  setSchemaVersion(db, version);
  return db;
}

function expectPreserved(db: DatabaseSync): void {
  expect(readSchemaVersion(db)).toBe(XOPC_DB_SCHEMA_VERSION);
  expect(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'session_task_plans'").get()).toBeUndefined();
  expect(db.prepare('SELECT conversation_id, active_transcript_id FROM sessions').all()).toEqual([{ conversation_id: 'conversation-1', active_transcript_id: 'transcript-1' }]);
  expect(db.prepare('SELECT payload_json FROM transcript_entries').get()?.payload_json).toBe('{"text":"keep my history"}');
  expect(db.prepare('SELECT title FROM notes').get()?.title).toBe('Keep my note');
  expect(db.prepare('SELECT title FROM tasks').get()?.title).toBe('Keep my task');
  expect(db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('user_assertions', 'user_assertion_slots', 'knowledge_items', 'knowledge_search_fts')").all()).toEqual([]);
  expect(db.prepare('SELECT thinking_level FROM session_config').get()?.thinking_level).toBe('high');
  expect(db.prepare('SELECT name FROM automations').get()?.name).toBe('Keep my automation');
  expect(db.prepare('SELECT identity_json FROM connector_accounts').get()?.identity_json).toBe('{"email":"test@example.com"}');
  expect(db.prepare('SELECT content, origin_json, status FROM session_inputs WHERE id = ?').get('legacy-task-input'))
    .toEqual({ content: 'Keep task input', origin_json: '{"type":"system","source":"task"}', status: 'interrupted' });
  expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
}

describe('supported installed database upgrades', () => {
  it.each(Array.from({ length: XOPC_DB_SCHEMA_VERSION - XOPC_DB_MINIMUM_SCHEMA_VERSION }, (_, index) => XOPC_DB_MINIMUM_SCHEMA_VERSION + index))(
    'preserves data upgrading historical schema v%i to the current schema',
    version => {
      const db = historicalDatabase(version);
      try {
        db.exec('PRAGMA foreign_keys = ON');
        ensureXopcDatabaseSchema(db);
        expectPreserved(db);
        expect(db.prepare("SELECT overrides_json FROM agents WHERE id = 'main'").get()?.overrides_json).toBe('{"model":"provider/model"}');
        expect(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys).toBe(1);
        if (version === XOPC_DB_MINIMUM_SCHEMA_VERSION) {
          const fresh = new DatabaseSync(':memory:');
          try {
            ensureXopcDatabaseSchema(fresh);
            for (const { name } of fresh.prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]) {
              const columns = fresh.prepare('SELECT name FROM pragma_table_info(?)').all(name).map(row => row.name);
              const upgraded = db.prepare('SELECT name FROM pragma_table_info(?)').all(name).map(row => row.name);
              expect(upgraded, name).toEqual(expect.arrayContaining(columns));
            }
          } finally { fresh.close(); }
        }
        ensureXopcDatabaseSchema(db);
        expectPreserved(db);
      } finally { db.close(); }
    },
  );

  it('backs up committed WAL data before upgrading through the real connection path, and reopens without another backup', () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-upgrade-')); directories.push(dir);
    const path = join(dir, 'xopc.db');
    const legacy = historicalDatabase(XOPC_DB_MINIMUM_SCHEMA_VERSION, path);
    legacy.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;');
    legacy.exec("UPDATE notes SET title = 'WAL note' WHERE note_id = 'note-1'");
    // Keep a same-process connection alive so committed data remains in the WAL.
    const opened = openXopcDatabase({ path });
    expect(opened.db.prepare('SELECT title FROM notes').get()?.title).toBe('WAL note');
    const backups = readdirSync(dir).filter(name => name.endsWith('.bak'));
    expect(backups).toHaveLength(1);
    const backup = new DatabaseSync(join(dir, backups[0]), { readOnly: true });
    try {
      expect(readSchemaVersion(backup)).toBe(XOPC_DB_MINIMUM_SCHEMA_VERSION);
      expect(backup.prepare('SELECT title FROM notes').get()?.title).toBe('WAL note');
      expect(backup.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
    } finally { backup.close(); legacy.close(); }
    closeXopcDatabase();
    openXopcDatabase({ path });
    expect(readdirSync(dir).filter(name => name.endsWith('.bak'))).toEqual(backups);
  });

  it('rolls back the entire chain and version when a later migration fails, then supports retry', () => {
    const db = historicalDatabase(XOPC_DB_MINIMUM_SCHEMA_VERSION);
    try {
      db.exec('PRAGMA foreign_keys = ON; CREATE TABLE task_outbox_items(sentinel TEXT);');
      expect(() => ensureXopcDatabaseSchema(db)).toThrow('rolled back');
      expect(readSchemaVersion(db)).toBe(XOPC_DB_MINIMUM_SCHEMA_VERSION);
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'conversation_ui_surfaces'").get()).toBeUndefined();
      expect(db.prepare('SELECT title FROM notes').get()?.title).toBe('Keep my note');
      expect(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys).toBe(1);
      db.exec('DROP TABLE task_outbox_items');
      ensureXopcDatabaseSchema(db);
      expectPreserved(db);
    } finally { db.close(); }
  });

  it('rejects newer databases without changing their version', () => {
    const db = new DatabaseSync(':memory:');
    try {
      ensureXopcDatabaseSchema(db);
      setSchemaVersion(db, XOPC_DB_SCHEMA_VERSION + 1);
      expect(() => ensureXopcDatabaseSchema(db)).toThrow('newer than');
      expect(readSchemaVersion(db)).toBe(XOPC_DB_SCHEMA_VERSION + 1);
    } finally { db.close(); }
  });

  it('rejects a missing packaged migration before changing data or creating a backup', () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-upgrade-assets-')); directories.push(dir);
    const db = historicalDatabase(XOPC_DB_MINIMUM_SCHEMA_VERSION, join(dir, 'xopc.db'));
    const originalRoot = process.env.XOPC_SQLITE_ASSET_ROOT;
    try {
      process.env.XOPC_SQLITE_ASSET_ROOT = dir;
      expect(() => ensureXopcDatabaseSchema(db)).toThrow(`requires migration to v${XOPC_DB_MINIMUM_SCHEMA_VERSION + 1}`);
      expect(readSchemaVersion(db)).toBe(XOPC_DB_MINIMUM_SCHEMA_VERSION);
      expect(db.prepare('SELECT title FROM notes').get()?.title).toBe('Keep my note');
      expect(readdirSync(dir).filter(name => name.endsWith('.bak'))).toEqual([]);
    } finally {
      if (originalRoot === undefined) delete process.env.XOPC_SQLITE_ASSET_ROOT;
      else process.env.XOPC_SQLITE_ASSET_ROOT = originalRoot;
      db.close();
    }
  });

  it('v313 adds task_outbox_items table and idx_ai_usage_events_run index from v312', () => {
    const db = historicalDatabase(312);
    try {
      ensureXopcDatabaseSchema(db);
      expect(readSchemaVersion(db)).toBe(XOPC_DB_SCHEMA_VERSION);
      db.exec('PRAGMA foreign_keys = ON');
      db.prepare(`INSERT INTO task_outbox_items(
        id, task_id, task_run_id, conversation_id, category, tool_name, args_json,
        target_summary, draft_preview, rationale, idempotency_key, status, created_at
      ) VALUES (
        'outbox-1', 'task-1', 'run-1', 'conversation-1', 'email', 'send_email', '{"to":"a@b.com"}',
        'Send summary email', 'Hello', 'Overnight staged draft', 'idem-1', 'pending', 100
      )`).run();
      expect(db.prepare('SELECT id, status FROM task_outbox_items WHERE task_id = ?').get('task-1'))
        .toEqual({ id: 'outbox-1', status: 'pending' });
      expect(db.prepare('SELECT delegation_policy_json FROM task_contracts WHERE task_id = ? AND version = 1').get('task-1'))
        .toEqual({ delegation_policy_json: null });
      db.prepare(`INSERT INTO task_contracts(task_id, version, objective, delegation_policy_json, created_by_json, created_at)
        VALUES ('task-1', 2, 'Overnight brief', '{"executionMode":"overnight","riskTier":"medium"}', '{"kind":"user"}', 100)`).run();
      expect(db.prepare('SELECT delegation_policy_json FROM task_contracts WHERE task_id = ? AND version = 2').get('task-1'))
        .toEqual({ delegation_policy_json: '{"executionMode":"overnight","riskTier":"medium"}' });
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_ai_usage_events_run'").get())
        .toEqual({ name: 'idx_ai_usage_events_run' });
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
    } finally {
      db.close();
    }
  });
});

it('upgrades v316..v320 databases cleanly and retires legacy event-subscription tables and triggers in v336', () => {
  const db = historicalDatabase(320);
  try {
    db.exec(`
      INSERT INTO projects(project_id,name,slug,created_at,updated_at) VALUES ('proj-a','Project A','proj-a',1,1);
      INSERT INTO conversation_subscriptions(id,conversation_id,transcript_id,agent_id,purpose,resource,mode,notification,state,created_at)
        VALUES('legacy-sub','conversation-1','transcript-1','main','review','pr','collect','on_change','active',1);
      INSERT INTO subscription_selectors VALUES('legacy-sub','connected:test','review','g');
      INSERT INTO event_watches(source,grant_id,cursor,generation) VALUES('connected:test','g','cursor',8);
      INSERT INTO subscription_watch_bindings(subscription_id,source,plan,digest,ready) VALUES('legacy-sub','connected:test','{}','digest',1);
      INSERT INTO event_trigger_leases(source,watch_key,account,channel,cursor) VALUES('connected:test','watch','a','C123',27);
      INSERT INTO automation_events(event_id,event_type,source,occurred_at_ms,ingested_at_ms,correlation_id,root_event_id,trust,payload_json)
        VALUES('e','review','slack',1,2,'e','e','connector','{}');
    `);

    ensureXopcDatabaseSchema(db);
    expectPreserved(db);
    expect(db.prepare("SELECT event_id FROM automation_events WHERE event_id='e'").get()).toEqual({ event_id: 'e' });
    for (const table of [
      'conversation_subscriptions',
      'subscription_batches',
      'subscription_reviews',
      'event_watches',
      'event_receipts',
      'event_trigger_leases',
      'event_connection_epochs',
    ]) {
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table), table).toBeUndefined();
    }
    for (const trigger of [
      'subscription_scope_changed',
      'subscription_project_deleted',
      'event_index_append',
      'event_history_edited',
      'event_connection_revoked',
    ]) {
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(trigger), trigger).toBeUndefined();
    }
  } finally { db.close(); }
});

it('upgrades v321 to v322 preserving existing suggestions and enabling adaptation tables', () => {
  const db = historicalDatabase(321);
  try {
    db.exec(`
      INSERT INTO next_turn_suggestions(conversation_id, locale, suggestion_id, snapshot_key, state, payload_json, expires_at)
        VALUES('conversation-1', 'zh', 'sug-1', 'snap-1', 'ready', '{"prompt":"继续"}', 999999);
      INSERT INTO next_turn_suggestion_feedback(conversation_id, suggestion_id, impression_id, event, edited, created_at)
        VALUES('conversation-1', 'sug-1', 'imp-1', 'shown', 0, 100);
    `);

    ensureXopcDatabaseSchema(db);
    expect(readSchemaVersion(db)).toBe(XOPC_DB_SCHEMA_VERSION);
    expect(db.prepare("SELECT suggestion_id, agent_id, state FROM next_turn_suggestions WHERE suggestion_id='sug-1'").get()).toEqual({
      suggestion_id: 'sug-1',
      agent_id: 'main',
      state: 'ready',
    });
    expect(db.prepare("SELECT event, agent_id, locale FROM next_turn_suggestion_feedback WHERE suggestion_id='sug-1'").get()).toEqual({
      event: 'shown',
      agent_id: 'main',
      locale: 'zh',
    });

    db.exec(`
      PRAGMA foreign_keys = ON;
      INSERT INTO next_turn_intent_priors(agent_id, locale, dimension, bucket, updated_at)
        VALUES('main', 'zh', 'intent', 'challenge', 200);
      INSERT INTO next_turn_suggestion_outcomes(
        outcome_id, conversation_id, agent_id, locale, suggestion_id, source_run_id,
        suggested_prompt, suggested_intent, suggested_style, feedback_state,
        actual_next_preview, actual_next_char_len, actual_next_hash, created_at, delete_after
      ) VALUES(
        'out-1', 'conversation-1', 'main', 'zh', 'sug-1', 'run-1',
        '继续', 'deepen', 'terse', 'ignored_followed',
        '先看边界风险', 6, 'hash-1', 200, 999999
      );
      DELETE FROM sessions WHERE conversation_id = 'conversation-1';
    `);
    expect(db.prepare('SELECT * FROM next_turn_suggestion_outcomes').all()).toEqual([]);
    expect(db.prepare('SELECT * FROM next_turn_intent_priors').all()).toHaveLength(1);
  } finally { db.close(); }
});

it('upgrades v322 to v323 normalizing legacy browser-assistance inputs to browser_resume', () => {
  const db = historicalDatabase(322);
  try {
    db.exec(`
      INSERT INTO session_inputs(
        id, conversation_id, client_message_id, requested_delivery, effective_delivery,
        status, content, origin_json, position, created_at_ms, updated_at_ms, kind
      ) VALUES (
        'legacy-browser-resume', 'conversation-1', 'browser-assistance:wait-1', 'next', 'next',
        'queued', 'Resume browser task', '{"type":"system","source":"internal"}', 2, 10, 10, 'message'
      );
    `);

    ensureXopcDatabaseSchema(db);
    expect(readSchemaVersion(db)).toBe(XOPC_DB_SCHEMA_VERSION);
    expect(db.prepare("SELECT kind FROM session_inputs WHERE id = 'legacy-browser-resume'").get()).toEqual({
      kind: 'browser_resume',
    });
    db.exec(`
      INSERT INTO session_inputs(
        id, conversation_id, client_message_id, requested_delivery, effective_delivery,
        status, content, origin_json, position, created_at_ms, updated_at_ms, kind
      ) VALUES (
        'new-browser-resume', 'conversation-1', 'browser-assistance:wait-2', 'next', 'next',
        'queued', 'Resume browser task 2', '{"type":"system","source":"internal"}', 3, 20, 20, 'browser_resume'
      );
    `);
    expect(db.prepare("SELECT kind FROM session_inputs WHERE id = 'new-browser-resume'").get()).toEqual({
      kind: 'browser_resume',
    });
  } finally { db.close(); }
});

it('upgrades v323 to v324 removing workbench tables, routines, home notifications, and workbench layout tabs while preserving user data', () => {
  const db = historicalDatabase(323);
  try {
    db.exec(`
      INSERT INTO home_advice_generations(
        generation_id, owner_id, workspace_id, idempotency_key, status, requested_at
      ) VALUES ('gen-1', 'local-owner', 'default', 'idem-1', 'succeeded', 10);
      INSERT INTO home_observation_sessions(id, owner_id, workspace_id, status, revision, start_at)
        VALUES ('obs-1', 'local-owner', 'default', 'active', 1, 10);
      INSERT INTO home_followups(
        id, owner_id, workspace_id, root_task_id, root_contract_hash, topic_ids_json, goal, criteria_json,
        locale, agent_id, status, revision, next_step, remaining_steps, created_at, updated_at
      ) VALUES (
        'fup-1', 'local-owner', 'default', 'task-1', 'hash-1', '[]', 'Check status', '[]',
        'zh', 'main', 'working', 1, 'Verify', 2, 10, 20
      );
      INSERT INTO home_attention_acknowledgements(subject_kind, subject_id, acknowledged_at)
        VALUES ('automation_run', 'run-1', 10);
      INSERT INTO automations(automation_id, name, enabled, trigger_json, action_json, delivery_json, created_at_ms, updated_at_ms)
        VALUES
          ('system-home-advisor-refresh', 'Home refresh', 1, '{"kind":"schedule","schedule":{"kind":"interval","everyMs":60000}}', '{"kind":"system","capability":"home.advisor.refresh"}', '{"notificationPolicy":"none"}', 1, 2),
          ('routine-auto-1', 'Observed routine', 1, '{"kind":"schedule","schedule":{"kind":"interval","everyMs":60000}}', '{"kind":"routine","routineId":"r-1","methodVersion":1}', '{"notificationPolicy":"attention"}', 1, 2);
      INSERT INTO automation_runs(run_id, automation_id, automation_name, status, trigger_snapshot_json, action_snapshot_json, manual, created_at_ms)
        VALUES
          ('run-home-1', 'system-home-advisor-refresh', 'Home refresh', 'succeeded', '{}', '{"kind":"system","capability":"home.advisor.refresh"}', 0, 2),
          ('run-routine-1', 'routine-auto-1', 'Observed routine', 'succeeded', '{}', '{"kind":"routine","routineId":"r-1","methodVersion":1}', 0, 2);
      INSERT INTO automation_events(event_id, event_type, source, occurred_at_ms, ingested_at_ms, correlation_id, root_event_id, trust, payload_json)
        VALUES ('evt-routine-1', 'task.changed.v2', 'tasks', 1, 2, 'evt-routine-1', 'evt-routine-1', 'system', '{}');
      INSERT INTO automation_event_deliveries(event_id, automation_id, status, run_id, next_attempt_at_ms, created_at_ms, updated_at_ms)
        VALUES ('evt-routine-1', 'routine-auto-1', 'pending', 'run-routine-1', 10, 1, 2);
      INSERT INTO automation_run_requests(run_id, automation_json)
        VALUES ('orphan-routine-req', '{"id":"routine-orphan","action":{"kind":"routine","routineId":"r-2"}}');
      INSERT INTO notification_events(event_id, dedupe_key, event_type, target_json, priority, title_en, title_zh, created_at)
        VALUES
          ('notif-home-1', 'home.opportunity:1', 'home.opportunity', '{"kind":"home"}', 'high', 'Opportunity', '建议', 10),
          ('notif-malformed-1', 'chat.completed:malformed', 'chat.completed', 'not-json', 'normal', 'Keep', '保留', 10),
          ('notif-chat-1', 'chat.completed:1', 'chat.completed', '{"kind":"chat","conversationId":"conversation-1"}', 'normal', 'Done', '完成', 10);
      INSERT INTO proactive_attention_threads(id, owner_id, agent_id, conversation_id, subject, summary, kind, status, authority, expires_at, last_meaningful_at, created_at, updated_at, destination)
        VALUES ('thread-wb-1', 'local-owner', 'main', 'conversation-1', 'Watch PR', 'Watch PR', 'outcome', 'active', 'user_explicit', 99999, 10, 1, 2, 'workbench');
      INSERT INTO proactive_wakeups(id, thread_id, dedupe_key, trigger_kind, thread_revision, not_before, expires_at, created_at)
        VALUES ('wakeup-wb-1', 'thread-wb-1', 'dedupe-wb-1', 'timer', 1, 10, 99999, 1);
      INSERT INTO proactive_outreach(id, wakeup_id, thread_id, conversation_id, origin_transcript_id, thread_revision, context_revision, policy_revision, decision, reason, state, provenance_json, valid_until, created_at, destination)
        VALUES ('outreach-wb-1', 'wakeup-wb-1', 'thread-wb-1', 'conversation-1', 'transcript-1', 1, 1, 1, 'send', 'due', 'ready', '{}', 99999, 1, 'workbench');
      INSERT INTO local_app_presentation(extension_id, desktop_pin_order, mobile_pin_slot, mobile_pin_mode, schedule_json, widget_projection_json, updated_at_ms)
        VALUES
          ('ext-widget-only', NULL, NULL, 'fixed', '[]', '{"collection":"items","titleField":"title"}', 999),
          ('ext-pinned', 0, NULL, 'fixed', '[]', '{"collection":"items","titleField":"title"}', 50);
      INSERT INTO space_layout_settings(scope, replaced_mobile_tabs_json, mobile_tab_order_json, updated_at_ms)
        VALUES ('default', '["workbench","notes"]', '["conversations","workbench","ada","notes","more"]', 10);
      INSERT INTO durable_state(namespace, scope, key, payload)
        VALUES
          ('home.prepared-drafts', 'local-owner', 'draft-1', '{"draft":true}'),
          ('proactive.consumed-items', 'local-owner', 'opp-1', '{"itemKey":"opp-1","surface":"workbench","action":"done","at":10}'),
          ('proactivity', 'local-owner', 'settings', '{"revision":1}');
    `);

    ensureXopcDatabaseSchema(db);
    expectPreserved(db);

    for (const table of [
      'home_advice_generations',
      'home_opportunity_projections',
      'home_opportunity_feedback',
      'home_attention_acknowledgements',
      'home_observation_sessions',
      'home_observation_topics',
      'observation_routines',
      'observation_methods',
      'home_followups',
      'home_followup_steps',
    ]) {
      expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(table), table).toBeUndefined();
    }

    expect(db.prepare("SELECT automation_id FROM automations WHERE automation_id IN ('system-home-advisor-refresh', 'routine-auto-1')").all()).toEqual([]);
    expect(db.prepare("SELECT run_id FROM automation_runs WHERE run_id IN ('run-home-1', 'run-routine-1')").all()).toEqual([]);
    expect(db.prepare("SELECT automation_id FROM automation_event_deliveries WHERE automation_id = 'routine-auto-1'").all()).toEqual([]);
    expect(db.prepare("SELECT run_id FROM automation_run_requests WHERE run_id = 'orphan-routine-req'").all()).toEqual([]);
    expect(db.prepare("SELECT event_id FROM notification_events WHERE event_id = 'notif-home-1'").get()).toBeUndefined();
    expect(db.prepare("SELECT event_id FROM notification_events WHERE event_id = 'notif-malformed-1'").get()).toEqual({ event_id: 'notif-malformed-1' });
    expect(db.prepare("SELECT event_id FROM notification_events WHERE event_id = 'notif-chat-1'").get()).toEqual({ event_id: 'notif-chat-1' });
    expect(db.prepare("SELECT destination, status, terminal_reason FROM proactive_attention_threads WHERE id = 'thread-wb-1'").get()).toEqual({
      destination: null, status: 'completed', terminal_reason: 'stopped',
    });
    expect(db.prepare("SELECT state FROM proactive_outreach WHERE id = 'outreach-wb-1'").get()).toEqual({ state: 'cancelled' });
    expect(db.prepare("SELECT status FROM proactive_wakeups WHERE id = 'wakeup-wb-1'").get()).toEqual({ status: 'cancelled' });
    expect(db.prepare("SELECT extension_id FROM local_app_presentation WHERE extension_id = 'ext-widget-only'").get()).toBeUndefined();
    expect(db.prepare("SELECT extension_id, widget_projection_json FROM local_app_presentation WHERE extension_id = 'ext-pinned'").get()).toEqual({
      extension_id: 'ext-pinned',
      widget_projection_json: null,
    });
    const layout = db.prepare("SELECT replaced_mobile_tabs_json, mobile_tab_order_json FROM space_layout_settings WHERE scope = 'default'").get() as {
      replaced_mobile_tabs_json: string;
      mobile_tab_order_json: string;
    };
    expect(JSON.parse(layout.replaced_mobile_tabs_json)).toEqual(['notes']);
    expect(JSON.parse(layout.mobile_tab_order_json)).toEqual(['conversations', 'ada', 'notes', 'more']);
    expect(db.prepare("SELECT key FROM durable_state WHERE namespace = 'home.prepared-drafts'").all()).toEqual([]);
    expect(db.prepare("SELECT payload FROM durable_state WHERE namespace = 'proactive.consumed-items' AND key = 'opp-1'").get()).toBeUndefined();
    expect(db.prepare("SELECT key FROM durable_state WHERE namespace = 'proactivity'").all()).toEqual([{ key: 'settings' }]);
  } finally { db.close(); }
});

it('upgrades v324 to v325 preserving chat_schedules and runs while enabling busy_policy=queue', () => {
  const db = historicalDatabase(324);
  try {
    db.exec(`
      INSERT INTO chat_schedules(
        schedule_id, conversation_id, transcript_id, mode, status, prompt, watch_prompt,
        watcher_agent_id, watcher_model, schedule_json, busy_policy, created_at_ms, updated_at_ms
      ) VALUES (
        'cs_legacy_skip', 'conversation-1', 'transcript-1', 'watch', 'active', 'Fix PR comments',
        'Check PR comments', 'main', 'openai/gpt-5', '{"kind":"interval","everyMs":300000}', 'skip', 10, 20
      );
      INSERT INTO chat_schedule_runs(
        run_id, schedule_id, conversation_id, round_number, status, stopped_schedule, triggered_at_ms
      ) VALUES (
        'csr_legacy_1', 'cs_legacy_skip', 'conversation-1', 1, 'noop', 0, 15
      );
    `);

    ensureXopcDatabaseSchema(db);
    expectPreserved(db);

    expect(
      db.prepare("SELECT busy_policy, watcher_agent_id, watcher_model FROM chat_schedules WHERE schedule_id = 'cs_legacy_skip'").get(),
    ).toEqual({
      busy_policy: 'skip',
      watcher_agent_id: 'main',
      watcher_model: 'openai/gpt-5',
    });
    expect(
      db.prepare("SELECT run_id, status FROM chat_schedule_runs WHERE schedule_id = 'cs_legacy_skip'").get(),
    ).toEqual({
      run_id: 'csr_legacy_1',
      status: 'noop',
    });

    db.exec(`
      INSERT INTO chat_schedules(
        schedule_id, conversation_id, transcript_id, mode, status, prompt,
        schedule_json, busy_policy, created_at_ms, updated_at_ms
      ) VALUES (
        'cs_queue_1', 'conversation-1', 'transcript-1', 'direct', 'active', 'Check anomaly',
        '{"kind":"interval","everyMs":120000}', 'queue', 30, 30
      );
    `);
    expect(
      db.prepare("SELECT busy_policy FROM chat_schedules WHERE schedule_id = 'cs_queue_1'").get(),
    ).toEqual({ busy_policy: 'queue' });
  } finally { db.close(); }
});

it('upgrades v325 to v326 dropping work_discovery tables, local_app_shares, and work_discovery notifications', () => {
  const db = historicalDatabase(325);
  try {
    db.exec(`
      INSERT INTO notification_events (
        event_id, dedupe_key, event_type, target_json, priority, title_en, title_zh, payload_json, created_at
      ) VALUES (
        'notif-wd-1', 'wd:1', 'work_discovery.completed',
        '{"kind":"work_discovery","runId":"r1","conversationId":"conversation-1"}',
        'normal', 'Done', '完成', '{}', 100
      );
      INSERT INTO notification_events (
        event_id, dedupe_key, event_type, target_json, priority, title_en, title_zh, payload_json, created_at
      ) VALUES (
        'notif-chat-1', 'chat:1', 'chat.completed',
        '{"kind":"chat","conversationId":"conversation-1"}',
        'normal', 'Done', '完成', '{}', 101
      );
    `);

    ensureXopcDatabaseSchema(db);
    expectPreserved(db);

    const remainingTables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('work_discovery_onboarding','work_discovery_runs','work_discovery_feedback','work_understanding_investigations','work_understanding_evidence','local_app_shares')").all() as Array<{ name: string }>
    ).map((row) => row.name);
    expect(remainingTables).toEqual([]);

    const remainingNotifs = (
      db.prepare('SELECT event_id FROM notification_events ORDER BY event_id').all() as Array<{ event_id: string }>
    ).map((row) => row.event_id);
    expect(remainingNotifs).toEqual(['notif-chat-1']);
  } finally { db.close(); }
});

it('preserves installed specialists and their routes across v327 regardless of provenance', () => {
  const db = historicalDatabase(326);
  try {
    db.exec(`
      INSERT OR IGNORE INTO agents (id, enabled, overrides_json, provisioning_state, revision, created_at, updated_at, source_kind)
      VALUES
        ('main', 1, '{}', 'ready', 1, 100, 100, 'starter'),
        ('coder', 1, '{}', 'ready', 1, 100, 100, 'starter'),
        ('conductor', 1, '{}', 'ready', 1, 100, 100, 'starter'),
        ('researcher', 1, '{}', 'ready', 1, 100, 100, 'starter'),
        ('writer', 1, '{}', 'ready', 1, 100, 100, 'authored'),
        ('data-analyst', 1, '{}', 'ready', 1, 100, 100, 'starter'),
        ('creative', 1, '{}', 'ready', 1, 100, 100, 'store');
      INSERT OR REPLACE INTO agent_catalog_settings (singleton_id, default_agent_id, defaults_json, revision, created_at, updated_at)
      VALUES (1, 'conductor', '{}', 1, 100, 100);
      INSERT INTO agent_bindings (id, agent_id, position, rule_json, revision, created_at, updated_at)
      VALUES ('b1', 'researcher', 0, '{}', 1, 100, 100);
      INSERT INTO agent_surface_defaults (surface, agent_id, revision, updated_at)
      VALUES ('web', 'writer', 1, 100);
      UPDATE agents SET customized = 1, enabled = 0 WHERE id = 'data-analyst';
      UPDATE sessions SET agent_id = 'researcher' WHERE conversation_id = 'conversation-1';
    `);

    ensureXopcDatabaseSchema(db);
    expectPreserved(db);

    expect(db.prepare('SELECT id FROM agents').all().map(row => row.id)).toEqual(
      expect.arrayContaining(['main', 'coder', 'creative', 'conductor', 'researcher', 'writer', 'data-analyst']),
    );
    expect(db.prepare("SELECT enabled, customized FROM agents WHERE id = 'data-analyst'").get())
      .toEqual({ enabled: 0, customized: 1 });
    expect(db.prepare('SELECT default_agent_id FROM agent_catalog_settings WHERE singleton_id = 1').get()?.default_agent_id).toBe('conductor');
    expect(db.prepare("SELECT agent_id FROM agent_bindings WHERE id = 'b1'").get()?.agent_id).toBe('researcher');
    expect(db.prepare("SELECT agent_id FROM agent_surface_defaults WHERE surface = 'web'").get()?.agent_id).toBe('writer');
    expect(db.prepare("SELECT agent_id FROM sessions WHERE conversation_id = 'conversation-1'").get()?.agent_id).toBe('researcher');
  } finally { db.close(); }
});

it('upgrades v327 to v328 adding temporal schedule columns to next-turn suggestion tables', () => {
  const db = historicalDatabase(327);
  try {
    db.exec(`
      INSERT INTO next_turn_suggestions (
        conversation_id, locale, suggestion_id, snapshot_key, state, payload_json, expires_at
      ) VALUES (
        'conversation-1', 'zh', 'sugg-legacy-1', 'snap-1', 'ready', '{"prompt":"继续"}', 9999999
      );
    `);

    ensureXopcDatabaseSchema(db);
    expectPreserved(db);

    const row = db.prepare(
      'SELECT suggestion_id, timezone, schedule_json, replan_count FROM next_turn_suggestions WHERE suggestion_id = ?',
    ).get('sugg-legacy-1');
    expect(row).toEqual({
      suggestion_id: 'sugg-legacy-1',
      timezone: null,
      schedule_json: null,
      replan_count: 0,
    });

    const fbCols = (db.prepare('PRAGMA table_info(next_turn_suggestion_feedback)').all() as Array<{ name: string }>).map(c => c.name);
    expect(fbCols).toEqual(expect.arrayContaining(['phase_index', 'phase_reason']));

    const outcomeCols = (db.prepare('PRAGMA table_info(next_turn_suggestion_outcomes)').all() as Array<{ name: string }>).map(c => c.name);
    expect(outcomeCols).toEqual(expect.arrayContaining(['phase_index', 'phase_reason']));
  } finally { db.close(); }
});

it.each(['pending', 'selecting', 'blocked'])('retires a %s allocation into one visible decision without executing it', status => {
  const db = historicalDatabase(328);
  try {
    db.prepare(`INSERT INTO task_allocations(id,task_id,origin_conversation_id,requirements_json,task_version,status,
      lease_token,lease_expires_at,next_attempt_at,updated_at) VALUES ('a','task-1','conversation-1',?,1,?,'lease',1,1,1)`)
      .run(JSON.stringify({ requestedAgentId: 'worker', requiredTools: ['read_file'], requiredSkills: ['reports'] }), status);
    db.exec(`INSERT INTO task_result_read_waits VALUES ('legacy-task-input','conversation-1','transcript-1','[]','pending')`);
    // Verify 329 is idempotent before later upgrades (v335) drop retired tables it touches.
    db.exec(readSqliteAsset('upgrades/329_retire_background_queues.sql'));
    db.exec(readSqliteAsset('upgrades/329_retire_background_queues.sql'));
    setSchemaVersion(db, 329);
    ensureXopcDatabaseSchema(db);
    expectPreserved(db);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'task_allocations'").get()).toBeUndefined();
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'task_result_read_waits'").get()).toBeUndefined();
    expect(db.prepare('SELECT kind, status FROM task_waits').all()).toEqual([{ kind: 'user_input', status: 'active' }]);
    expect(db.prepare('SELECT * FROM task_runs').get()).toBeUndefined();
    expect(db.prepare("SELECT delegate_agent_id FROM tasks WHERE task_id = 'task-1'").get()?.delegate_agent_id).toBe('worker');
    const constraints = db.prepare("SELECT metadata_json FROM context_edges WHERE target_id = 'worker_requirements'").all();
    expect(constraints).toHaveLength(1);
    expect(JSON.parse(String(constraints[0]?.metadata_json))).toEqual({
      kind: 'worker_requirements', requiredTools: ['read_file'], requiredSkills: ['reports'],
    });
  } finally { db.close(); }
});

it('defaults missing requiredTools or requiredSkills to empty arrays when retiring allocations', () => {
  const db = historicalDatabase(328);
  try {
    db.prepare(`INSERT INTO task_allocations(id,task_id,origin_conversation_id,requirements_json,task_version,status,
      lease_token,lease_expires_at,next_attempt_at,updated_at) VALUES ('a','task-1','conversation-1',?,1,'pending','lease',1,1,1)`)
      .run(JSON.stringify({ requiredTools: ['browser'] }));
    ensureXopcDatabaseSchema(db);
    const constraints = db.prepare("SELECT metadata_json FROM context_edges WHERE target_id = 'worker_requirements'").all();
    expect(constraints).toHaveLength(1);
    expect(JSON.parse(String(constraints[0]?.metadata_json))).toEqual({
      kind: 'worker_requirements', requiredTools: ['browser'], requiredSkills: [],
    });
  } finally { db.close(); }
});

it('upgrades v329 to v330 backfilling unified global_search and transcript_search FTS indexes', () => {
  const db = historicalDatabase(329);
  try {
    db.exec(`
      INSERT INTO projects(project_id, name, slug, description, status, created_at, updated_at)
        VALUES ('proj-zh', '智能助手桌面端开发', 'proj-zh', '全局检索与性能优化', 'active', 10, 20);
      INSERT INTO calendar_events(event_id, title, start_at_ms, end_at_ms, all_day, timezone, status, category, notes, source, created_by, revision, created_at_ms, updated_at_ms)
        VALUES ('evt-1', '架构评审会议', 1000, 2000, 0, 'UTC', 'confirmed', 'meeting', '讨论检索延迟', 'manual', 'user', 1, 10, 20);
      INSERT INTO transcript_fts(content, conversation_id, transcript_id, entry_id)
        VALUES ('我们需要排查 Cmd+K 全局检索延迟问题', 'conversation-1', 'transcript-1', 'entry-1');
    `);

    ensureXopcDatabaseSchema(db);
    expectPreserved(db);

    // Backfilled records should be searchable via both CJK bigram FTS and trigram FTS.
    const projFts = db.prepare(`
      SELECT d.entity_id FROM global_search_fts
      JOIN global_search_docs d ON d.doc_id = global_search_fts.rowid
      WHERE global_search_fts MATCH '"桌面" AND "面端"' AND d.kind = 'project'
    `).all();
    expect(projFts).toEqual([{ entity_id: 'proj-zh' }]);

    const projTri = db.prepare(`
      SELECT d.entity_id FROM global_search_trigram
      JOIN global_search_docs d ON d.doc_id = global_search_trigram.rowid
      WHERE global_search_trigram MATCH '"桌面端"' AND d.kind = 'project'
    `).all();
    expect(projTri).toEqual([{ entity_id: 'proj-zh' }]);

    const calFts = db.prepare(`
      SELECT d.entity_id FROM global_search_fts
      JOIN global_search_docs d ON d.doc_id = global_search_fts.rowid
      WHERE global_search_fts MATCH '"评审"' AND d.kind = 'calendar_event'
    `).all();
    // v349 retires calendar_events and purges calendar_event docs from global_search_docs.
    expect(calFts).toEqual([]);
    const calTable = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'calendar_events'`).get();
    expect(calTable).toBeUndefined();

    const trFts = db.prepare(`
      SELECT conversation_id FROM transcript_search_fts WHERE transcript_search_fts MATCH '"检索"'
    `).all();
    expect(trFts).toEqual([{ conversation_id: 'conversation-1' }]);

    // Verify FTS5 external-content integrity after backfill and live mutations.
    db.exec(`UPDATE projects SET name = '智能助手桌面端 v2' WHERE project_id = 'proj-zh'`);
    expect(() => db.exec(`INSERT INTO global_search_fts(global_search_fts) VALUES ('integrity-check')`)).not.toThrow();
    expect(() => db.exec(`INSERT INTO global_search_trigram(global_search_trigram) VALUES ('integrity-check')`)).not.toThrow();
  } finally { db.close(); }
});

it('upgrades v338 to v339 and backfills only active explicit global profile assertions into user_profile_fields', () => {
  const db = historicalDatabase(338);
  try {
    db.exec(`
      INSERT INTO user_assertion_slots(slot_id, principal_id, subject_type, subject_id, predicate, cardinality, scope_type, scope_id, created_at)
        VALUES
          ('slot-name', 'local-owner', 'user', 'self', 'identity.call_name', 'single', 'global', NULL, 10),
          ('slot-tz', 'local-owner', 'user', 'self', 'preference.timezone', 'single', 'global', NULL, 10),
          ('slot-role-project', 'local-owner', 'user', 'self', 'identity.role', 'single', 'project', 'proj-1', 10),
          ('slot-locale-inferred', 'local-owner', 'user', 'self', 'preference.locale', 'single', 'global', NULL, 10);
      INSERT INTO user_assertions(
        assertion_id, slot_id, kind, value_json, normalized_value, statement, authority, status,
        confidence, inferred_importance, consequence, actionability, volatility, sensitivity,
        disclosure_policy, observed_at, recorded_at, created_by, created_at
      ) VALUES
        ('a-name', 'slot-name', 'identity', '"Mic"', 'mic', 'Prefers Mic', 'user_explicit', 'active', 1, 0.9, 'medium', 0.9, 'stable', 'normal', 'referenceable', 100, 200, 'user', 100),
        ('a-tz', 'slot-tz', 'preference', '"Asia/Shanghai"', 'asia/shanghai', 'Timezone', 'user_explicit', 'active', 1, 0.85, 'medium', 0.9, 'slow', 'normal', 'referenceable', 110, 210, 'user', 110),
        ('a-role-project', 'slot-role-project', 'identity', '"Lead"', 'lead', 'Project lead', 'user_explicit', 'active', 1, 0.8, 'medium', 0.9, 'slow', 'normal', 'referenceable', 120, 220, 'user', 120),
        ('a-locale-inferred', 'slot-locale-inferred', 'preference', '"en-US"', 'en-us', 'Inferred', 'system_inferred', 'active', 0.8, 0.8, 'low', 0.5, 'slow', 'normal', 'referenceable', 130, 230, 'runtime', 130);
    `);

    ensureXopcDatabaseSchema(db);
    expectPreserved(db);

    const rows = db.prepare('SELECT field, value, observed_at, updated_at FROM user_profile_fields ORDER BY field').all();
    expect(rows).toEqual([
      { field: 'callName', value: 'Mic', observed_at: 100, updated_at: 200 },
      { field: 'timezone', value: 'Asia/Shanghai', observed_at: 110, updated_at: 210 },
    ]);
    const retired = db.prepare(`SELECT name FROM sqlite_schema WHERE type IN ('table', 'trigger') AND name IN (
      'user_assertion_slots', 'user_assertions', 'user_assertion_evidence', 'user_assertion_status_events', 'user_assertion_edges',
      'knowledge_items', 'knowledge_item_status_events', 'knowledge_revisions', 'knowledge_evidence_links', 'knowledge_search_fts',
      'assertion_evidence_snapshot_insert', 'assertion_evidence_snapshot_update',
      'knowledge_search_insert', 'knowledge_search_update', 'knowledge_search_delete'
    )`).all();
    expect(retired).toEqual([]);
  } finally { db.close(); }
});

it('upgrades v344 to v345 and backfills transcript_narrow_markers and idx_memory_entries_source_ref', () => {
  const db = historicalDatabase(344);
  try {
    db.exec(`
      INSERT INTO transcript_entries(entry_id, transcript_id, seq, entry_kind, role, payload_json, created_at)
        VALUES
          ('entry-narrow-cn', 'transcript-1', 2, 'message', 'user', '{"role":"user","content":"仅当前会话记住"}', 2),
          ('entry-narrow-en', 'transcript-1', 3, 'message', 'user', '{"role":"user","content":"ONLY in THIS CHAT please"}', 3),
          ('entry-narrow-asst', 'transcript-1', 4, 'message', 'assistant', '{"role":"assistant","content":"only this chat echo"}', 4),
          ('entry-normal', 'transcript-1', 5, 'message', 'user', '{"role":"user","content":"regular user note"}', 5);
      INSERT INTO transcript_fts(content, conversation_id, transcript_id, entry_id)
        VALUES
          ('仅当前会话记住', 'conversation-1', 'transcript-1', 'entry-narrow-cn'),
          ('ONLY in THIS CHAT please', 'conversation-1', 'transcript-1', 'entry-narrow-en'),
          ('only this chat echo', 'conversation-1', 'transcript-1', 'entry-narrow-asst'),
          ('regular user note', 'conversation-1', 'transcript-1', 'entry-normal');
    `);

    ensureXopcDatabaseSchema(db);
    expectPreserved(db);

    const markers = db
      .prepare('SELECT entry_id, conversation_id, transcript_id FROM transcript_narrow_markers ORDER BY entry_id')
      .all();
    expect(markers).toEqual([
      { entry_id: 'entry-narrow-cn', conversation_id: 'conversation-1', transcript_id: 'transcript-1' },
      { entry_id: 'entry-narrow-en', conversation_id: 'conversation-1', transcript_id: 'transcript-1' },
    ]);

    const idx = db
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'index' AND name = 'idx_memory_entries_source_ref'")
      .get();
    expect(idx).toEqual({ name: 'idx_memory_entries_source_ref' });
  } finally { db.close(); }
});

it('upgrades v345 to v346 retiring write-only knowledge_chunks_fts while preserving knowledge_source_chunks', () => {
  const db = historicalDatabase(345);
  try {
    db.exec(`
      INSERT INTO knowledge_source_items(
        item_id, source_instance_id, collection_scope, external_id, item_type, content_hash, created_at, updated_at
      ) VALUES (
        'item-1', 'source-1', 'default', 'ext-1', 'document', 'hash-1', 100, 100
      );
      INSERT INTO knowledge_source_chunks(chunk_id, source_item_id, source_version, ordinal, locator, text)
        VALUES ('chunk-1', 'item-1', 'v1', 0, 'L1', 'Preserved chunk text');
    `);

    ensureXopcDatabaseSchema(db);
    expectPreserved(db);

    const retired = db.prepare(`SELECT name FROM sqlite_schema WHERE type IN ('table', 'trigger') AND name IN (
      'knowledge_chunks_fts', 'knowledge_chunk_insert', 'knowledge_chunk_delete'
    )`).all();
    expect(retired).toEqual([]);
    expect(db.prepare('SELECT chunk_id, text FROM knowledge_source_chunks WHERE chunk_id = ?').get('chunk-1'))
      .toEqual({ chunk_id: 'chunk-1', text: 'Preserved chunk text' });
  } finally { db.close(); }
});

it('upgrades v352 to v353 granting gateway.admin to active paired mobile devices only', () => {
  const db = historicalDatabase(352);
  try {
    db.exec(`
      INSERT INTO devices(device_id, display_name, platform, extension_id, public_key_jwk, scopes_json, created_at, revoked_at)
      VALUES
        ('mobile-active', 'Phone', 'android', NULL, '{}', '["device.self","sessions.write"]', 100, NULL),
        ('mobile-revoked', 'Old Phone', 'ios', NULL, '{}', '["device.self"]', 100, 200),
        ('chrome-ext', 'Chrome', 'chrome', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '{}', '["device.self"]', 100, NULL),
        ('desktop-host', 'Mac', 'desktop', NULL, '{}', '["gateway.status","device.self"]', 100, NULL);
    `);

    ensureXopcDatabaseSchema(db);
    expectPreserved(db);

    const scopesFor = (id: string) => JSON.parse(
      String((db.prepare('SELECT scopes_json FROM devices WHERE device_id = ?').get(id) as { scopes_json: string }).scopes_json),
    ) as string[];
    expect(scopesFor('mobile-active')).toContain('gateway.admin');
    expect(scopesFor('mobile-revoked')).not.toContain('gateway.admin');
    expect(scopesFor('chrome-ext')).not.toContain('gateway.admin');
    expect(scopesFor('desktop-host')).not.toContain('gateway.admin');
  } finally { db.close(); }
});
