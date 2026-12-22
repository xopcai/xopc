import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { memorySearchText } from '../../../knowledge-memory/search-text.js';
import { assistantAgentId } from '../../../assistant/repository.js';
import { closeXopcDatabase, openXopcDatabase } from '../connection.js';
import { ensureXopcDatabaseSchema, readSchemaVersion, setSchemaVersion, XOPC_DB_SCHEMA_VERSION } from '../schema.js';
import { readSqliteAsset, resolveSqliteAssetPath } from '../sql-assets.js';

const historicalSchema = readFileSync(new URL('./fixtures/schema-v202.sql', import.meta.url), 'utf8');
const cleanSchema = readFileSync(new URL('./fixtures/schema-v217.sql', import.meta.url), 'utf8');
const files = readdirSync(resolveSqliteAssetPath('upgrades')).sort();
const directories: string[] = [];
afterEach(() => {
  closeXopcDatabase();
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function historicalDatabase(version: number, path = ':memory:', clean = false): DatabaseSync {
  const db = new DatabaseSync(path);
  db.function('xopc_memory_search_text', { deterministic: true }, value => memorySearchText(String(value ?? '')));
  db.function('xopc_operation_id', () => null);
  db.exec(clean ? cleanSchema : historicalSchema);
  db.exec(`
    INSERT INTO sessions(conversation_id, agent_id, active_transcript_id, created_at, updated_at, last_accessed_at)
      VALUES ('conversation-1', 'main', 'transcript-1', 1, 2, 3);
    UPDATE sessions SET thinking_level = 'high';
    INSERT INTO transcripts(transcript_id, conversation_id, created_at, cwd) VALUES ('transcript-1', 'conversation-1', 1, '/workspace');
    INSERT INTO transcript_entries(entry_id, transcript_id, seq, entry_kind, role, payload_json, created_at)
      VALUES ('entry-1', 'transcript-1', 1, 'message', 'user', '{"text":"keep my history"}', 1);
    INSERT INTO notes(note_id, title, kind, status, payload_json, created_at, updated_at)
      VALUES ('note-1', 'Keep my note', 'text', 'active', '{}', 1, 2);
    INSERT INTO tasks(task_id, title, phase, priority, source, created_at, updated_at)
      VALUES ('task-1', 'Keep my task', 'ready', 'normal', 'user', 1, 2);
    INSERT INTO knowledge_items(knowledge_id, principal_id, kind, scope_type, content, canonical_key, status, confidence, importance, origin_class, created_at, updated_at)
      VALUES ('memory-1', 'owner', 'note', 'global', '保留我的记忆', 'memory-1', 'active', 1, 1, 'owner', 1, 2);
    INSERT INTO automations(automation_id, name, enabled, trigger_json, action_json, created_at_ms, updated_at_ms)
      VALUES ('automation-1', 'Keep my automation', 1, '{"type":"cron","cron":"0 9 * * *"}', '{"type":"agent","message":"Hello"}', 1, 2);
    INSERT INTO connector_accounts(id, connector_id, principal_id, identity_json, created_at, updated_at)
      VALUES ('account-1', 'mail', 'owner', '{"email":"test@example.com"}', '2026-09-24T00:00:00Z', '2026-09-24T00:00:00Z');
  `);
  db.exec(`INSERT INTO session_inputs(id, conversation_id, client_message_id, requested_delivery,
    effective_delivery, status, content, origin_json, position, created_at_ms, updated_at_ms)
    VALUES ('legacy-task-input', 'conversation-1', 'task-collaboration:legacy', 'next',
      'next', 'interrupted', 'Keep task input', '{"type":"system","source":"workflow"}', 1, 1, 2)`);
  if (clean) db.exec(`UPDATE automations SET delivery_json = '{"notificationPolicy":"attention"}'`);
  for (const file of files) {
    const target = Number(file.slice(0, 3));
    if (target > (clean ? 217 : 202) && target <= version) db.exec(readSqliteAsset(`upgrades/${file}`));
  }
  if (version >= 205) db.exec(`INSERT INTO agents(id, enabled, profile_json, overrides_json, provisioning_state, revision, created_at, updated_at)
    VALUES ('main', 1, '{"name":"My agent"}', '{"model":"provider/model"}', 'ready', 1, 1, 2)`);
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
  expect(db.prepare('SELECT content FROM knowledge_items').get()?.content).toBe('保留我的记忆');
  expect(db.prepare('SELECT thinking_level FROM session_config').get()?.thinking_level).toBe('high');
  expect(db.prepare('SELECT name FROM automations').get()?.name).toBe('Keep my automation');
  expect(db.prepare('SELECT identity_json FROM connector_accounts').get()?.identity_json).toBe('{"email":"test@example.com"}');
  expect(db.prepare('SELECT content, origin_json, status FROM session_inputs WHERE id = ?').get('legacy-task-input'))
    .toEqual({ content: 'Keep task input', origin_json: '{"type":"system","source":"task"}', status: 'interrupted' });
  expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
  expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
}

// Persisted by releases before v279, independently of the current worker prompt.
const LEGACY_PERSONAL_WORKER_RESULT_GUIDANCE = [
  '## Result for the originating conversation',
  'For ordinary Tasks when publish_task_result is available, use it before completion to review the actual result. Connected Requests use their own structured result tool instead. When files were published, finalArtifactIds must select the exact final artifact IDs from publication receipts, including [] for a text-only result. Exclude intermediate, obsolete and failed files; publication history is not the final delivery manifest.',
  'Provide a complete, evidence-grounded result for the originating conversation. The personal assistant may synthesize its final reply from your report. Match the user’s language and requested depth; preserve requested content, relevant sources, verified data cutoffs, uncertainty, and partial failures. Distinguish reported findings from verified facts. Do not invent a friendly opening or assume a new user request.',
  'Keep internal planning, Agent names, tool logs, and task progress links out of the result unless the user specifically requested them or they are necessary to explain a blocker. Never substitute a progress page, a plan, or a promise for the requested result. Publish required files through the available artifact tools; do not repeat the same attachments or send the user to a Task page to collect them.',
].join('\n');

describe('supported installed database upgrades', () => {
  it('moves only the current brief and converts the recognized Personal Agent execution policy', () => {
    const db = historicalDatabase(278);
    try {
      db.exec(`INSERT INTO task_contracts(task_id, version, objective, created_by_json, created_at)
        VALUES ('task-1', 1, 'Original', '{"kind":"user"}', 1), ('task-1', 2, 'Revised', '{"kind":"user"}', 2);
        INSERT INTO task_origin_links(task_id, conversation_id, created_at) VALUES ('task-1', 'conversation-1', 1);
        INSERT INTO tasks(task_id, title, body, phase, priority, source, created_at, updated_at)
        VALUES ('ordinary', 'Read documentation', 'Explain publish_task_result and finalArtifactIds.', 'ready', 'normal', 'user', 1, 2);`);
      db.prepare("UPDATE sessions SET agent_id = ?, custom_data_json = '{\"personalAgent\":true}' WHERE conversation_id = 'conversation-1'")
        .run(assistantAgentId('local-owner').replace(/^assistant-/, 'personal-'));
      db.prepare("UPDATE tasks SET latest_contract_version = 2, body = ? WHERE task_id = 'task-1'")
        .run(`User requirements.\n\n${LEGACY_PERSONAL_WORKER_RESULT_GUIDANCE}`);
      ensureXopcDatabaseSchema(db);
      expect(db.prepare("SELECT version, brief, result_policy FROM task_contracts WHERE task_id = 'task-1' ORDER BY version").all()).toEqual([
        { version: 1, brief: null, result_policy: 'selected' },
        { version: 2, brief: 'User requirements.', result_policy: 'selected' },
      ]);
      expect(db.prepare("SELECT brief, result_policy FROM task_contracts WHERE task_id = 'ordinary'").get()).toEqual({
        brief: 'Explain publish_task_result and finalArtifactIds.', result_policy: 'standard',
      });
    } finally { db.close(); }
  });

  it('preserves v270 criterion decisions and supports clearing acceptance after upgrade', () => {
    const db = historicalDatabase(270);
    try {
      db.exec(`INSERT INTO task_contracts(task_id, version, objective, created_by_json, created_at)
        VALUES ('task-1', 1, 'Keep my task', '{"kind":"user"}', 1);
        INSERT INTO task_criterion_reviews VALUES
          ('task-1', 1, 0, 'First criterion', 'passed', 'Retain note', '{"kind":"user"}', 2),
          ('task-1', 1, 1, 'Second criterion', 'failed', NULL, '{"kind":"user"}', 3);`);
      const before = db.prepare('SELECT * FROM task_criterion_reviews ORDER BY criterion_index').all();
      ensureXopcDatabaseSchema(db);
      expect(db.prepare('SELECT * FROM task_criterion_reviews ORDER BY criterion_index').all()).toEqual(before);
      db.exec("UPDATE task_criterion_reviews SET status = 'unverified' WHERE criterion_index = 0");
      expect(db.prepare('SELECT status FROM task_criterion_reviews WHERE criterion_index = 0').get()?.status).toBe('unverified');
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { db.close(); }
  });

  it('preserves device identity and foreign-key dependents while adding bridge identities at v270', () => {
    const db = historicalDatabase(269);
    try {
      db.exec(`INSERT INTO endpoint_principals(id,kind,display_name,platform,public_key,created_at)
        VALUES ('keep-device','desktop','Mac','darwin','key',1);
        INSERT INTO endpoint_instance_bindings(endpoint_id,principal_id,bound_at) VALUES ('keep-endpoint','keep-device',2);
        INSERT INTO endpoint_device_settings(principal_id,nickname,revision) VALUES ('keep-device','My Mac',1);
        INSERT INTO endpoint_session_bindings(conversation_id,endpoint_id,bound_at) VALUES ('conversation-1','keep-endpoint',3);
        PRAGMA foreign_keys=ON;`);
      const tables = ['endpoint_principals', 'endpoint_instance_bindings', 'endpoint_device_settings', 'endpoint_session_bindings'];
      const before = tables.map(table => db.prepare(`SELECT * FROM ${table}`).all());
      ensureXopcDatabaseSchema(db);
      expect(tables.map(table => db.prepare(`SELECT * FROM ${table}`).all())).toEqual(before);
      db.exec(`INSERT INTO endpoint_principals(id,kind,display_name,platform,public_key,created_at)
        VALUES ('new-bridge','bridge','Sensors','linux','key',4)`);
      db.exec(`INSERT INTO endpoint_principals(id,kind,display_name,platform,public_key,created_at)
        VALUES ('cloud-sandbox','sandbox','Cloud Workspace','linux','key',5)`);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally { db.close(); }
  });

  it('preserves installed v265 invocation history when adding optional stable operation audit identity', () => {
    const db = historicalDatabase(265);
    try {
      db.exec(`INSERT INTO endpoint_tool_invocations(id,principal_id,endpoint_id,tool_call_id,tool_name,effect,
        confirmation_required,arguments_sha256,status,started_at,completed_at)
        VALUES ('keep-invocation','keep-device','keep-endpoint','keep-call','desktop.file.save','write',1,'hash','succeeded',10,20)`);
      const before = db.prepare('SELECT * FROM endpoint_tool_invocations').all();
      ensureXopcDatabaseSchema(db);
      expect(db.prepare('SELECT * FROM endpoint_tool_invocations').all()).toEqual(before.map(row => ({ ...row, operation_id: null })));
      expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
    } finally { db.close(); }
  });
  it('preserves device credentials, pending approval and foreign-key dependents upgrading v262', () => {
    const db = historicalDatabase(262);
    try {
      db.exec(`INSERT INTO devices(device_id, display_name, platform, public_key_jwk, scopes_json, created_at, request_proof_version)
        VALUES ('legacy-phone', 'Keep phone', 'ios', '{}', '["device.self"]', 1, 0);
        INSERT INTO device_pairing_sessions(pairing_id, secret_hash, routes_json, expires_at, attempts_remaining, created_at, target_kind)
          VALUES ('keep-pair', 'hash', '[]', 9999999999999, 5, 1, 'mobile');
        INSERT INTO device_pairing_requests(request_id, pairing_id, device_json, status, confirmation_code, expires_at, recovery_until, device_id, created_at)
          VALUES ('keep-request', 'keep-pair', '{}', 'approved', '123456', 9999999999999, 9999999999999, 'legacy-phone', 1);
        INSERT INTO device_access_sessions(session_id, device_id, token_hash, expires_at, created_at)
          VALUES ('keep-access', 'legacy-phone', 'access-hash', 9999999999999, 1);
        INSERT INTO device_refresh_credentials(credential_id, device_id, token_hash, expires_at, created_at)
          VALUES ('keep-refresh', 'legacy-phone', 'refresh-hash', 9999999999999, 1);
        PRAGMA foreign_keys = ON;`);
      const tables = ['devices', 'device_pairing_sessions', 'device_pairing_requests', 'device_access_sessions', 'device_refresh_credentials'];
      const before = tables.map(table => db.prepare(`SELECT * FROM ${table}`).all());
      ensureXopcDatabaseSchema(db);
      expect(tables.map(table => db.prepare(`SELECT * FROM ${table}`).all())).toEqual(before);
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys).toBe(1);
      expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
    } finally { db.close(); }
  });

  it.each(Array.from({ length: XOPC_DB_SCHEMA_VERSION - 202 }, (_, index) => 202 + index))('preserves data upgrading historical schema v%i to the current schema', version => {
    const db = historicalDatabase(version);
    try {
      db.exec('PRAGMA foreign_keys = ON');
      ensureXopcDatabaseSchema(db);
      expectPreserved(db);
      if (version >= 205) expect(db.prepare("SELECT overrides_json FROM agents WHERE id = 'main'").get()?.overrides_json).toBe('{"model":"provider/model"}');
      expect(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys).toBe(1);
      ensureXopcDatabaseSchema(db);
      expectPreserved(db);
    } finally { db.close(); }
  });

  it.each([217, 257, 258, 259, 260])('also upgrades the consolidated v217 schema at v%i', version => {
    const db = historicalDatabase(version, ':memory:', true);
    try {
      ensureXopcDatabaseSchema(db);
      expectPreserved(db);
      const fresh = new DatabaseSync(':memory:');
      try {
        ensureXopcDatabaseSchema(fresh);
        for (const { name } of fresh.prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]) {
          const columns = fresh.prepare(`SELECT name FROM pragma_table_info(?)`).all(name).map(row => row.name);
          const upgraded = db.prepare('SELECT name FROM pragma_table_info(?)').all(name).map(row => row.name);
          expect(upgraded, name).toEqual(expect.arrayContaining(columns));
        }
      } finally { fresh.close(); }
    } finally { db.close(); }
  });

  it('backs up committed WAL data before upgrading through the real connection path, and reopens without another backup', () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-upgrade-')); directories.push(dir);
    const path = join(dir, 'xopc.db');
    const legacy = historicalDatabase(257, path, true);
    legacy.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;');
    legacy.exec("UPDATE notes SET title = 'WAL note' WHERE note_id = 'note-1'");
    // Keep a same-process connection alive so committed data remains in the WAL.
    const opened = openXopcDatabase({ path });
    expect(opened.db.prepare('SELECT title FROM notes').get()?.title).toBe('WAL note');
    const backups = readdirSync(dir).filter(name => name.endsWith('.bak'));
    expect(backups).toHaveLength(1);
    const backup = new DatabaseSync(join(dir, backups[0]), { readOnly: true });
    try {
      expect(readSchemaVersion(backup)).toBe(257);
      expect(backup.prepare('SELECT title FROM notes').get()?.title).toBe('WAL note');
      expect(backup.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
    } finally { backup.close(); legacy.close(); }
    closeXopcDatabase();
    openXopcDatabase({ path });
    expect(readdirSync(dir).filter(name => name.endsWith('.bak'))).toEqual(backups);
  });

  it('rolls back the entire chain and version when a later migration fails, then supports retry', () => {
    const db = historicalDatabase(257, ':memory:', true);
    try {
      db.exec('PRAGMA foreign_keys = ON; CREATE TABLE task_phase_changes(sentinel TEXT);');
      expect(() => ensureXopcDatabaseSchema(db)).toThrow('rolled back');
      expect(readSchemaVersion(db)).toBe(257);
      expect(db.prepare("SELECT name FROM pragma_table_info('tasks') WHERE name = 'manual_phase_revision'").get()).toBeUndefined();
      expect(db.prepare('SELECT title FROM notes').get()?.title).toBe('Keep my note');
      expect(db.prepare('PRAGMA foreign_keys').get()?.foreign_keys).toBe(1);
      db.exec('DROP TABLE task_phase_changes');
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
    const db = historicalDatabase(257, join(dir, 'xopc.db'), true);
    const originalRoot = process.env.XOPC_SQLITE_ASSET_ROOT;
    try {
      process.env.XOPC_SQLITE_ASSET_ROOT = dir;
      expect(() => ensureXopcDatabaseSchema(db)).toThrow('requires migration to v258');
      expect(readSchemaVersion(db)).toBe(257);
      expect(db.prepare('SELECT title FROM notes').get()?.title).toBe('Keep my note');
      expect(readdirSync(dir).filter(name => name.endsWith('.bak'))).toEqual([]);
    } finally {
      if (originalRoot === undefined) delete process.env.XOPC_SQLITE_ASSET_ROOT;
      else process.env.XOPC_SQLITE_ASSET_ROOT = originalRoot;
      db.close();
    }
  });

  it('v299 clears legacy personal-* allowlist, skills block, and shipped instructions without altering other agents', () => {
    const db = historicalDatabase(298, ':memory:', true);
    try {
      const personalId = assistantAgentId('local-owner').replace(/^assistant-/, 'personal-');
      db.prepare(`INSERT OR REPLACE INTO agents(id, enabled, profile_json, overrides_json, provisioning_state, revision, created_at, updated_at)
        VALUES (?, 1, ?, ?, 'ready', 1, 1, 2)`).run(
        personalId,
        JSON.stringify({ name: 'Ada', avatar: 'xopc:loopi:idle', instructions: 'Legacy static personal instructions' }),
        JSON.stringify({ toolAllowlist: ['personal_task', 'personal_read'], skills: { mode: 'replace', include: [] } }),
      );
      db.prepare(`INSERT OR REPLACE INTO agents(id, enabled, profile_json, overrides_json, provisioning_state, revision, created_at, updated_at)
        VALUES (?, 1, ?, ?, 'ready', 1, 1, 2)`).run(
        'coder',
        JSON.stringify({ name: 'Coder', instructions: 'Custom coder instructions' }),
        JSON.stringify({ toolAllowlist: ['read_file', 'exec_command'], skills: { mode: 'replace', include: ['code-review'] } }),
      );
      db.prepare(`INSERT OR REPLACE INTO agents(id, enabled, profile_json, overrides_json, provisioning_state, revision, created_at, updated_at)
        VALUES (?, 1, ?, ?, 'ready', 1, 1, 2)`).run(
        'task-router',
        JSON.stringify({ name: 'Task Router' }),
        JSON.stringify({ purpose: 'task_dispatcher', toolAllowlist: [] }),
      );
      ensureXopcDatabaseSchema(db);
      expect(readSchemaVersion(db)).toBe(XOPC_DB_SCHEMA_VERSION);
      const retiredRouter = db.prepare('SELECT enabled, deleted_at, overrides_json FROM agents WHERE id = ?').get('task-router') as {
        enabled: number;
        deleted_at: number | null;
        overrides_json: string;
      };
      expect(retiredRouter.enabled).toBe(0);
      expect(retiredRouter.deleted_at).not.toBeNull();
      expect(JSON.parse(retiredRouter.overrides_json).purpose).toBeUndefined();

      const assistantId = personalId.replace(/^personal-/, 'assistant-');
      const assistantRow = db.prepare('SELECT profile_json, overrides_json, revision FROM agents WHERE id = ?').get(assistantId) as {
        profile_json: string;
        overrides_json: string;
        revision: number;
      };
      const assistantProfile = JSON.parse(assistantRow.profile_json) as Record<string, unknown>;
      const assistantOverrides = JSON.parse(assistantRow.overrides_json) as Record<string, unknown>;
      expect(assistantOverrides.toolAllowlist).toBeUndefined();
      expect(assistantOverrides.skills).toBeUndefined();
      expect(assistantProfile.instructions).toBeUndefined();
      expect(assistantProfile.name).toBe('Ada');
      expect(assistantProfile.avatar).toBe('xopc:loopi:idle');
      expect(assistantRow.revision).toBe(2);

      const coderRow = db.prepare('SELECT profile_json, overrides_json, revision FROM agents WHERE id = ?').get('coder') as {
        profile_json: string;
        overrides_json: string;
        revision: number;
      };
      const coderProfile = JSON.parse(coderRow.profile_json) as Record<string, unknown>;
      const coderOverrides = JSON.parse(coderRow.overrides_json) as Record<string, unknown>;
      expect(coderOverrides.toolAllowlist).toEqual(['read_file', 'exec_command']);
      expect(coderOverrides.skills).toEqual({ mode: 'replace', include: ['code-review'] });
      expect(coderProfile.instructions).toBe('Custom coder instructions');
      expect(coderRow.revision).toBe(1);
    } finally {
      db.close();
    }
  });

  it('v300 retires task-router and strips task_dispatcher purpose from v299 databases', () => {
    const db = historicalDatabase(299, ':memory:', true);
    try {
      db.prepare(`INSERT OR REPLACE INTO agents(id, enabled, profile_json, overrides_json, provisioning_state, revision, created_at, updated_at)
        VALUES (?, 1, ?, ?, 'ready', 1, 1, 2)`).run(
        'task-router',
        JSON.stringify({ name: 'Task Router' }),
        JSON.stringify({ purpose: 'task_dispatcher', toolAllowlist: [] }),
      );
      db.prepare(`INSERT OR REPLACE INTO agents(id, enabled, profile_json, overrides_json, provisioning_state, revision, created_at, updated_at)
        VALUES (?, 1, ?, ?, 'ready', 1, 1, 2)`).run(
        'custom-dispatcher',
        JSON.stringify({ name: 'Custom' }),
        JSON.stringify({ purpose: 'task_dispatcher' }),
      );
      ensureXopcDatabaseSchema(db);
      expect(readSchemaVersion(db)).toBe(XOPC_DB_SCHEMA_VERSION);
      const retiredRouter = db.prepare('SELECT enabled, deleted_at, overrides_json FROM agents WHERE id = ?').get('task-router') as {
        enabled: number;
        deleted_at: number | null;
        overrides_json: string;
      };
      expect(retiredRouter.enabled).toBe(0);
      expect(retiredRouter.deleted_at).not.toBeNull();
      expect(JSON.parse(retiredRouter.overrides_json).purpose).toBeUndefined();
      const custom = db.prepare('SELECT enabled, deleted_at, overrides_json FROM agents WHERE id = ?').get('custom-dispatcher') as {
        enabled: number;
        deleted_at: number | null;
        overrides_json: string;
      };
      expect(custom.enabled).toBe(1);
      expect(custom.deleted_at).toBeNull();
      expect(JSON.parse(custom.overrides_json).purpose).toBeUndefined();
    } finally {
      db.close();
    }
  });

  it('v301 renames personal_* tables/columns, rewrites personal-<hex> IDs, and migrates persisted flags', () => {
    const db = historicalDatabase(300, ':memory:', true);
    try {
      const legacyId = 'personal-0123456789ab';
      const migratedId = 'assistant-0123456789ab';
      db.prepare(`INSERT OR REPLACE INTO agents(id, enabled, profile_json, overrides_json, provisioning_state, revision, created_at, updated_at)
        VALUES (?, 1, ?, '{}', 'ready', 1, 1, 2)`).run(legacyId, JSON.stringify({ name: 'Ada' }));
      db.prepare(`UPDATE sessions SET agent_id = ?, custom_data_json = '{"personalAgent":true,"keepHiddenFromSessionList":true}' WHERE conversation_id = 'conversation-1'`).run(legacyId);
      db.prepare(`INSERT INTO personal_agent_onboarding(owner_id, step, draft_json, updated_at) VALUES ('local-owner', 'welcome', '{}', 10)`).run();
      db.prepare(`INSERT INTO personal_requests(request_id, conversation_id, transcript_id, input_id, idempotency_key, request_hash, objective, connector_id, executor_agent_id, parameters_json, state, created_at, updated_at)
        VALUES ('req-1', 'conversation-1', 'transcript-1', 'legacy-task-input', 'idem-1', 'hash-1', 'Check mail', 'mail', ?, '{}', 'completed', 1, 2)`).run(legacyId);
      db.prepare(`INSERT INTO personal_attention_threads(id, owner_id, agent_id, conversation_id, subject, summary, kind, status, authority, expires_at, last_meaningful_at, created_at, updated_at, destination)
        VALUES ('thread-1', 'local-owner', ?, 'conversation-1', 'Watch PR', 'Watch PR', 'outcome', 'active', 'user_explicit', 99999, 10, 1, 2, 'personal')`).run(legacyId);
      db.prepare(`INSERT INTO personal_wakeups(id, thread_id, dedupe_key, trigger_kind, thread_revision, not_before, expires_at, created_at)
        VALUES ('wakeup-1', 'thread-1', 'dedupe-1', 'timer', 1, 10, 99999, 1)`).run();
      db.prepare(`INSERT INTO personal_outreach(id, wakeup_id, thread_id, conversation_id, origin_transcript_id, thread_revision, context_revision, policy_revision, decision, reason, state, provenance_json, valid_until, created_at, destination)
        VALUES ('outreach-1', 'wakeup-1', 'thread-1', 'conversation-1', 'transcript-1', 1, 1, 1, 'send', 'due', 'published', '{}', 99999, 1, 'personal')`).run();
      db.prepare(`INSERT INTO automations(automation_id, name, enabled, trigger_json, action_json, management_json, delivery_json, created_at_ms, updated_at_ms)
        VALUES ('auto-personal', 'Morning brief', 1, '{"type":"cron","cron":"0 9 * * *"}', ?, '{"owner":"personal-agent","editable":["enabled","trigger"],"runnable":true,"deletable":true}', '{"notificationPolicy":"attention"}', 1, 2)`)
        .run(JSON.stringify({ kind: 'personal_task', conversationId: 'conversation-1', agentId: legacyId, instruction: 'Brief' }));
      db.prepare(`INSERT INTO automations(automation_id, name, enabled, trigger_json, action_json, delivery_json, created_at_ms, updated_at_ms)
        VALUES ('auto-proactive', 'Tick', 1, '{"type":"cron","cron":"*/15 * * * *"}', '{"kind":"system","capability":"personal.proactivity.tick"}', '{"notificationPolicy":"silent"}', 1, 2)`).run();
      db.prepare(`INSERT INTO automation_runs(run_id, automation_id, automation_name, status, trigger_snapshot_json, action_snapshot_json, manual, created_at_ms)
        VALUES ('run-proactive', 'auto-proactive', 'Tick', 'succeeded', '{"type":"cron","cron":"*/15 * * * *"}', '{"kind":"system","capability":"personal.proactivity.tick"}', 0, 2)`).run();
      db.prepare(`INSERT INTO transcript_entries(entry_id, transcript_id, seq, entry_kind, role, payload_json, created_at)
        VALUES ('entry-proactive', 'transcript-1', 2, 'custom', NULL, '{"customType":"personal_proactive_message","details":{}}', 2)`).run();
      db.prepare(`INSERT INTO notification_events(event_id, dedupe_key, event_type, target_json, priority, title_en, title_zh, created_at)
        VALUES ('notif-1', 'notif-dedupe', 'chat.completed', '{"kind":"chat","conversationId":"conversation-1","personal":true}', 'normal', 'Hi', '你好', 2)`).run();

      ensureXopcDatabaseSchema(db);
      expect(readSchemaVersion(db)).toBe(XOPC_DB_SCHEMA_VERSION);
      expect(db.prepare('SELECT id FROM agents WHERE id = ?').get(migratedId)).toEqual({ id: migratedId });
      expect(db.prepare('SELECT id FROM agents WHERE id = ?').get(legacyId)).toBeUndefined();
      const session = db.prepare('SELECT agent_id, custom_data_json FROM sessions WHERE conversation_id = ?').get('conversation-1') as { agent_id: string; custom_data_json: string };
      expect(session.agent_id).toBe(migratedId);
      expect(JSON.parse(session.custom_data_json)).toEqual({ keepHiddenFromSessionList: true, assistant: true });
      expect(db.prepare('SELECT step FROM assistant_onboarding WHERE owner_id = ?').get('local-owner')).toEqual({ step: 'welcome' });
      expect(db.prepare('SELECT executor_agent_id FROM assistant_requests WHERE request_id = ?').get('req-1')).toEqual({ executor_agent_id: migratedId });
      expect(db.prepare('SELECT agent_id, destination FROM proactive_attention_threads WHERE id = ?').get('thread-1')).toEqual({ agent_id: migratedId, destination: 'assistant' });
      expect(db.prepare('SELECT destination FROM proactive_outreach WHERE id = ?').get('outreach-1')).toEqual({ destination: 'assistant' });
      const autoTaskRow = db.prepare('SELECT action_json, management_json FROM automations WHERE automation_id = ?').get('auto-personal') as { action_json: string; management_json: string };
      expect(JSON.parse(autoTaskRow.action_json)).toMatchObject({ kind: 'assistant_task', agentId: migratedId });
      expect(JSON.parse(autoTaskRow.management_json)).toMatchObject({ owner: 'assistant' });
      const autoTick = JSON.parse((db.prepare('SELECT action_json FROM automations WHERE automation_id = ?').get('auto-proactive') as { action_json: string }).action_json);
      expect(autoTick.capability).toBe('proactivity.tick');
      const runTick = JSON.parse((db.prepare('SELECT action_snapshot_json FROM automation_runs WHERE run_id = ?').get('run-proactive') as { action_snapshot_json: string }).action_snapshot_json);
      expect(runTick.capability).toBe('proactivity.tick');
      const entry = JSON.parse((db.prepare('SELECT payload_json FROM transcript_entries WHERE entry_id = ?').get('entry-proactive') as { payload_json: string }).payload_json);
      expect(entry.customType).toBe('proactive_message');
      const notifTarget = JSON.parse((db.prepare('SELECT target_json FROM notification_events WHERE event_id = ?').get('notif-1') as { target_json: string }).target_json);
      expect(notifTarget).toEqual({ kind: 'chat', conversationId: 'conversation-1', assistant: true });
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
    } finally {
      db.close();
    }
  });

  it('v302 migrates remaining personal automation capability/owner/system IDs and durable_state namespaces from v301', () => {
    const db = historicalDatabase(301, ':memory:', true);
    try {
      db.prepare(`INSERT INTO automations(automation_id, name, enabled, trigger_json, action_json, management_json, delivery_json, created_at_ms, updated_at_ms)
        VALUES ('system-personal-proactivity', 'Attention checks', 1, '{"kind":"schedule","schedule":{"kind":"interval","everyMs":60000}}', '{"kind":"system","capability":"personal.proactivity.tick"}', '{"owner":"personal-proactivity","editable":["enabled","trigger"],"runnable":true,"deletable":false}', '{"notificationPolicy":"none","destinations":[]}', 1, 2)`).run();
      db.prepare(`INSERT INTO automation_runs(run_id, automation_id, automation_name, status, trigger_snapshot_json, action_snapshot_json, manual, created_at_ms)
        VALUES ('run-1', 'system-personal-proactivity', 'Attention checks', 'succeeded', '{"kind":"schedule","schedule":{"kind":"interval","everyMs":60000}}', '{"kind":"system","capability":"personal.proactivity.tick"}', 0, 2)`).run();
      db.prepare(`INSERT INTO automation_run_requests(run_id, automation_json)
        VALUES ('run-1', '{"id":"system-personal-proactivity","action":{"kind":"system","capability":"personal.proactivity.tick"},"management":{"owner":"personal-proactivity"}}')`).run();
      db.prepare(`INSERT INTO durable_state(namespace, scope, key, payload)
        VALUES ('personal-proactivity', 'local-owner', 'settings', '{"revision":1,"mode":"balanced"}')`).run();

      ensureXopcDatabaseSchema(db);
      expect(readSchemaVersion(db)).toBe(XOPC_DB_SCHEMA_VERSION);
      expect(db.prepare('SELECT automation_id FROM automations WHERE automation_id = ?').get('system-personal-proactivity')).toBeUndefined();
      const auto = db.prepare('SELECT action_json, management_json FROM automations WHERE automation_id = ?').get('system-proactivity') as { action_json: string; management_json: string };
      expect(JSON.parse(auto.action_json)).toEqual({ kind: 'system', capability: 'proactivity.tick' });
      expect(JSON.parse(auto.management_json)).toMatchObject({ owner: 'proactivity' });
      const run = db.prepare('SELECT automation_id, action_snapshot_json FROM automation_runs WHERE run_id = ?').get('run-1') as { automation_id: string; action_snapshot_json: string };
      expect(run.automation_id).toBe('system-proactivity');
      expect(JSON.parse(run.action_snapshot_json)).toEqual({ kind: 'system', capability: 'proactivity.tick' });
      const req = JSON.parse((db.prepare('SELECT automation_json FROM automation_run_requests WHERE run_id = ?').get('run-1') as { automation_json: string }).automation_json);
      expect(req).toEqual({ id: 'system-proactivity', action: { kind: 'system', capability: 'proactivity.tick' }, management: { owner: 'proactivity' } });
      expect(db.prepare("SELECT namespace FROM durable_state WHERE scope = 'local-owner' AND key = 'settings'").get()).toEqual({ namespace: 'proactivity' });
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(db.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
    } finally {
      db.close();
    }
  });

  it('v313 adds task_outbox_items table and idx_ai_usage_events_run index from v312', () => {
    const db = historicalDatabase(312, ':memory:', true);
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

it('retains the v316 Slack edit watermark and suspends existing temporary sessions', () => {
  const db = historicalDatabase(316);
  try {
    db.exec(`
      UPDATE session_config SET user_context_mode='temporary' WHERE conversation_id='conversation-1';
      INSERT INTO conversation_subscriptions(id,conversation_id,transcript_id,agent_id,purpose,resource,mode,notification,state,created_at)
        VALUES('s','conversation-1','transcript-1','main','review','pr','collect','on_change','active',1);
      INSERT INTO subscription_selectors VALUES('s','slack','review','g');
      INSERT INTO subscription_batches(id,subscription_id,revision,partition_id,opened,due,state)
        VALUES('b','s',1,'',1,1,'open');
      INSERT INTO subscription_deliveries(batch_id,subscription_id,event_id) VALUES('b','s','e');
      INSERT INTO automation_events(event_id,event_type,source,occurred_at_ms,ingested_at_ms,correlation_id,root_event_id,trust,payload_json)
        VALUES('e','review','slack',1,2,'e','e','connector','{}');
      INSERT INTO event_receipts VALUES('slack','','native','digest','e');
      INSERT INTO event_slack_messages VALUES('slack','["team","channel","ts","pr"]','v','e');
    `);
    ensureXopcDatabaseSchema(db);
    expect(db.prepare("SELECT projection_status FROM automation_events WHERE event_id='e'").get()?.projection_status).toBe('projected');
    expect(db.prepare('SELECT grant_id FROM event_receipts').get()?.grant_id).toBe('g');
    expect(db.prepare('SELECT message_key FROM event_slack_messages').get()?.message_key).toBe('["g","team","channel","ts","pr"]');
    expect(db.prepare('SELECT state,revision FROM conversation_subscriptions').get()).toEqual({ state: 'paused', revision: 2 });
  } finally { db.close(); }
});

it.each([318, 319])('retains live watch grants and consumer progress from v%i', (version) => {
  const db = historicalDatabase(version);
  try {
    db.exec(`
      INSERT INTO conversation_subscriptions(id,conversation_id,transcript_id,agent_id,purpose,resource,mode,notification,state,created_at)
        VALUES('s','conversation-1','transcript-1','main','review','pr','collect','on_change','active',1);
      INSERT INTO subscription_selectors VALUES('s','connected:test','review','g');
      INSERT INTO event_watches(source,grant_id,cursor,generation) VALUES('connected:test','g','cursor',8);
      INSERT INTO subscription_watch_bindings VALUES('s','connected:test','{}','digest',1);
    `);
    if (version === 319) db.exec(`INSERT INTO event_trigger_leases(source,watch_key,account,channel,cursor)
      VALUES('connected:test','watch','a','C123',27)`);
    ensureXopcDatabaseSchema(db);
    expect(db.prepare(`SELECT grant_id,cursor,generation,digest,ready,started_at FROM event_watches
      JOIN subscription_watch_bindings USING(source) WHERE subscription_id='s'`).get())
      .toEqual({ grant_id: 'g', cursor: 'cursor', generation: 8, digest: 'digest', ready: 1, started_at: null });
    expect(db.prepare('SELECT * FROM event_connection_epochs').all()).toEqual([]);
    expect(db.prepare('SELECT * FROM subscription_restore_baselines').all()).toEqual([]);
    if (version === 319) expect(db.prepare('SELECT cursor FROM event_trigger_leases').get()?.cursor).toBe(27);
  } finally { db.close(); }
});

it('upgrades v320 to v321 keeping legacy subscriptions standalone and triggering only on project_id changes', () => {
  const db = historicalDatabase(320);
  try {
    db.exec(`
      INSERT INTO projects(project_id,name,slug,created_at,updated_at) VALUES
        ('proj-a','Project A','proj-a',1,1),
        ('proj-b','Project B','proj-b',1,1);
      UPDATE sessions SET source_channel='webchat' WHERE conversation_id='conversation-1';
      INSERT INTO conversation_subscriptions(id,conversation_id,transcript_id,agent_id,purpose,resource,mode,notification,state,created_at)
        VALUES('legacy-sub','conversation-1','transcript-1','main','review','pr','collect','on_change','active',1);
      UPDATE sessions SET project_id='proj-a' WHERE conversation_id='conversation-1';
    `);
    // Before v321, moving into a project paused the standalone subscription.
    expect(db.prepare("SELECT state,revision FROM conversation_subscriptions WHERE id='legacy-sub'").get()).toEqual({
      state: 'paused',
      revision: 2,
    });

    ensureXopcDatabaseSchema(db);
    expect(readSchemaVersion(db)).toBe(XOPC_DB_SCHEMA_VERSION);
    // Legacy subscription retains project_id = NULL so it cannot be resumed inside proj-a.
    expect(db.prepare("SELECT project_id,state FROM conversation_subscriptions WHERE id='legacy-sub'").get()).toEqual({
      project_id: null,
      state: 'paused',
    });

    // A new project-scoped subscription stays active on unrelated session updates, and pauses when project_id changes.
    db.exec(`
      INSERT INTO conversation_subscriptions(id,conversation_id,transcript_id,agent_id,project_id,purpose,resource,mode,notification,state,created_at)
        VALUES('proj-sub','conversation-1','transcript-1','main','proj-a','review','pr','collect','on_change','active',2);
      UPDATE sessions SET status='pinned' WHERE conversation_id='conversation-1';
    `);
    expect(db.prepare("SELECT state,revision FROM conversation_subscriptions WHERE id='proj-sub'").get()).toEqual({
      state: 'active',
      revision: 1,
    });
    db.exec("UPDATE sessions SET project_id='proj-b' WHERE conversation_id='conversation-1'");
    expect(db.prepare("SELECT state,revision FROM conversation_subscriptions WHERE id='proj-sub'").get()).toEqual({
      state: 'paused',
      revision: 2,
    });

    // Deleting a project immediately pauses active subscriptions and cancels drafts in that project.
    db.exec(`
      INSERT INTO conversation_subscriptions(id,conversation_id,transcript_id,agent_id,project_id,purpose,resource,mode,notification,state,created_at)
        VALUES('proj-b-sub','conversation-1','transcript-1','main','proj-b','review','pr2','collect','on_change','active',3),
              ('proj-b-draft','conversation-1','transcript-1','main','proj-b','review','pr3','collect','on_change','draft',4);
      PRAGMA foreign_keys = ON;
      DELETE FROM projects WHERE project_id='proj-b';
    `);
    expect(db.prepare("SELECT state,revision FROM conversation_subscriptions WHERE id='proj-b-sub'").get()).toEqual({
      state: 'paused',
      revision: 2,
    });
    expect(db.prepare("SELECT state,revision FROM conversation_subscriptions WHERE id='proj-b-draft'").get()).toEqual({
      state: 'cancelled',
      revision: 2,
    });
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
  const db = historicalDatabase(323, ':memory:', true);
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
  const db = historicalDatabase(324, ':memory:', true);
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
  const db = historicalDatabase(325, ':memory:', true);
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
  const db = historicalDatabase(326, ':memory:', true);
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
  const db = historicalDatabase(327, ':memory:', true);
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
  const db = historicalDatabase(328, ':memory:', true);
  try {
    db.prepare(`INSERT INTO task_allocations(id,task_id,origin_conversation_id,requirements_json,task_version,status,
      lease_token,lease_expires_at,next_attempt_at,updated_at) VALUES ('a','task-1','conversation-1',?,1,?,'lease',1,1,1)`)
      .run(JSON.stringify({ requestedAgentId: 'worker', requiredTools: ['read_file'], requiredSkills: ['reports'] }), status);
    db.exec(`INSERT INTO task_result_read_waits VALUES ('legacy-task-input','conversation-1','transcript-1','[]','pending')`);
    ensureXopcDatabaseSchema(db);
    expectPreserved(db);
    db.exec(readSqliteAsset('upgrades/329_retire_background_queues.sql'));
    expect(db.prepare('SELECT status, lease_token FROM task_allocations').get()).toEqual({ status: 'cancelled', lease_token: null });
    expect(db.prepare('SELECT kind, status FROM task_waits').all()).toEqual([{ kind: 'user_input', status: 'active' }]);
    expect(db.prepare('SELECT * FROM task_runs').get()).toBeUndefined();
    expect(db.prepare('SELECT status FROM task_result_read_waits').get()?.status).toBe('stale');
    expect(db.prepare("SELECT delegate_agent_id FROM tasks WHERE task_id = 'task-1'").get()?.delegate_agent_id).toBe('worker');
    const constraints = db.prepare("SELECT metadata_json FROM context_edges WHERE target_id = 'worker_requirements'").all();
    expect(constraints).toHaveLength(1);
    expect(JSON.parse(String(constraints[0]?.metadata_json))).toEqual({
      kind: 'worker_requirements', requiredTools: ['read_file'], requiredSkills: ['reports'],
    });
  } finally { db.close(); }
});

it('defaults missing requiredTools or requiredSkills to empty arrays when retiring allocations', () => {
  const db = historicalDatabase(328, ':memory:', true);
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
  const db = historicalDatabase(329, ':memory:', true);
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
    expect(calFts).toEqual([{ entity_id: 'evt-1' }]);

    const trFts = db.prepare(`
      SELECT conversation_id FROM transcript_search_fts WHERE transcript_search_fts MATCH '"检索"'
    `).all();
    expect(trFts).toEqual([{ conversation_id: 'conversation-1' }]);

    // Verify FTS5 external-content integrity after backfill and live mutations.
    db.exec(`UPDATE projects SET name = '智能助手桌面端 v2' WHERE project_id = 'proj-zh'`);
    db.exec(`DELETE FROM calendar_events WHERE event_id = 'evt-1'`);
    expect(() => db.exec(`INSERT INTO global_search_fts(global_search_fts) VALUES ('integrity-check')`)).not.toThrow();
    expect(() => db.exec(`INSERT INTO global_search_trigram(global_search_trigram) VALUES ('integrity-check')`)).not.toThrow();
  } finally { db.close(); }
});
