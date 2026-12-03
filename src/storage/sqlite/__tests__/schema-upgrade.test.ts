import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { memorySearchText } from '../../../knowledge-memory/search-text.js';
import { personalAgentId } from '../../../personal-agent/repository.js';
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
        .run(personalAgentId('local-owner'));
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
      const personalId = personalAgentId('local-owner');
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

      const personalRow = db.prepare('SELECT profile_json, overrides_json, revision FROM agents WHERE id = ?').get(personalId) as {
        profile_json: string;
        overrides_json: string;
        revision: number;
      };
      const personalProfile = JSON.parse(personalRow.profile_json) as Record<string, unknown>;
      const personalOverrides = JSON.parse(personalRow.overrides_json) as Record<string, unknown>;
      expect(personalOverrides.toolAllowlist).toBeUndefined();
      expect(personalOverrides.skills).toBeUndefined();
      expect(personalProfile.instructions).toBeUndefined();
      expect(personalProfile.name).toBe('Ada');
      expect(personalProfile.avatar).toBe('xopc:loopi:idle');
      expect(personalRow.revision).toBe(2);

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
});
