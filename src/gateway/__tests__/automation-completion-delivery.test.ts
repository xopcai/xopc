import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AgentCatalogRepository } from '../../agent-catalog/repository.js';
import { assistantAgentId, assistantConversationId } from '../../assistant/repository.js';
import type { AutomationRun } from '../../automations/domain/types.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';
import { ensureXopcDatabaseSchema, readSchemaVersion, setSchemaVersion, XOPC_DB_SCHEMA_VERSION } from '../../storage/sqlite/schema.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { loadTranscriptRowsForSession } from '../../storage/sqlite/transcript-repository.js';
import { deliverAutomationCompletion } from '../automation-completion-delivery.js';

describe('unified Ada automation completion delivery & v352 migration', () => {
  const dirs: string[] = [];

  afterEach(() => {
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
  });

  function setupPersonalDb() {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-auto-ada-delivery-'));
    dirs.push(dir);
    openXopcDatabase({ path: join(dir, 'xopc.db') });
    const ownerId = 'local-owner';
    const agentId = assistantAgentId(ownerId);
    const catalog = new AgentCatalogRepository();
    catalog.ensureInitialized();
    catalog.create({
      id: agentId,
      profile: { name: 'Ada', description: 'Personal AI' },
      enabled: true,
    }, { ready: true });
    const session = createConversation({
      key: assistantConversationId(ownerId),
      agentId,
      customData: { assistant: true, ownerId },
    }, dir);
    return { dir, agentId, conversationId: session.key };
  }

  it('delivers Ada-executed automation summaries back to Ada chat idempotently and respects notificationPolicy=none', () => {
    const { agentId, conversationId } = setupPersonalDb();
    const notifications = {
      persistGatewayEvent: vi.fn().mockReturnValue(null),
      drain: vi.fn().mockResolvedValue(undefined),
    };
    const emit = vi.fn();

    const run: AutomationRun = {
      id: 'run-ada-1',
      automationId: 'auto-ada-1',
      automationName: '每日待办与日程',
      status: 'succeeded',
      triggerSnapshot: { kind: 'schedule', schedule: { kind: 'cron', expr: '0 9 * * *', tz: 'Asia/Shanghai' } },
      actionSnapshot: { kind: 'agent', agentId, instruction: '整理今日待办与日程' },
      manual: false,
      createdAtMs: 1_700_000_000_000,
      endedAtMs: 1_700_000_005_000,
      summary: '今日有 3 项待办和 2 个会议。',
      attemptNumber: 1,
    };

    deliverAutomationCompletion(run, { notificationPolicy: 'attention', requiresAttention: false }, notifications as never, emit);
    // Retrying delivery for the same run must not duplicate the message in Ada chat.
    deliverAutomationCompletion(run, { notificationPolicy: 'attention', requiresAttention: false }, notifications as never, emit);

    const rows = loadTranscriptRowsForSession(conversationId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      role: 'assistant',
      content: [{ type: 'text', text: '**每日待办与日程**\n\n今日有 3 项待办和 2 个会议。' }],
    });
    expect(emit).toHaveBeenCalledWith('assistant.unread.updated', { conversationId });

    // Silenced automations (notificationPolicy: 'none') must not post to Ada chat.
    deliverAutomationCompletion(
      { ...run, id: 'run-ada-silent', summary: 'Silent summary' },
      { notificationPolicy: 'none', requiresAttention: false },
      notifications as never,
      emit,
    );
    expect(loadTranscriptRowsForSession(conversationId)).toHaveLength(1);
  });

  it('v352 migration converts legacy assistant_task automations, runs, requests, and session setup cleanly', () => {
    const dir = mkdtempSync(join(tmpdir(), 'xopc-v352-upgrade-'));
    dirs.push(dir);
    const dbPath = join(dir, 'xopc.db');
    openXopcDatabase({ path: dbPath });
    const db = getSqliteDatabase();
    // Simulate a v351 database containing legacy assistant_task rows before running v352.
    setSchemaVersion(db, 351);
    const now = Date.now();
    db.prepare(`INSERT INTO automations (
      automation_id, name, description, enabled, trigger_json, action_json,
      safety_json, conversation_mode, delivery_json, management_json, state_json,
      created_at_ms, updated_at_ms
    ) VALUES (?, ?, NULL, 1, ?, ?, ?, 'new_session', ?, ?, '{}', ?, ?)`).run(
      'legacy-1',
      'Legacy Ada schedule',
      JSON.stringify({ kind: 'schedule', schedule: { kind: 'cron', expr: '0 9 * * *' } }),
      JSON.stringify({ kind: 'assistant_task', agentId: 'assistant-123', conversationId: 'conv-1', instruction: 'Check inbox', locale: 'zh' }),
      JSON.stringify({ mode: 'auto_apply' }),
      JSON.stringify({ notificationPolicy: 'attention', destinations: [{ key: 'gateway_event', kind: 'gateway_event' }] }),
      JSON.stringify({ owner: 'assistant', editable: ['enabled', 'trigger'], runnable: true, deletable: true }),
      now,
      now,
    );
    db.prepare(`INSERT INTO automation_runs (
      run_id, automation_id, automation_name, status, trigger_snapshot_json,
      action_snapshot_json, manual, created_at_ms, attempt_number
    ) VALUES (?, ?, ?, 'succeeded', ?, ?, 0, ?, 1)`).run(
      'legacy-run-1',
      'legacy-1',
      'Legacy Ada schedule',
      JSON.stringify({ kind: 'schedule', schedule: { kind: 'cron', expr: '0 9 * * *' } }),
      JSON.stringify({ kind: 'assistant_task', agentId: 'assistant-123', conversationId: 'conv-1', instruction: 'Check inbox', locale: 'zh' }),
      now,
    );
    db.prepare(`INSERT INTO automation_run_requests (run_id, automation_json) VALUES (?, ?)`).run(
      'legacy-run-1',
      JSON.stringify({
        id: 'legacy-1',
        action: { kind: 'assistant_task', agentId: 'assistant-123', conversationId: 'conv-1', instruction: 'Check inbox', locale: 'zh' },
        management: { owner: 'assistant', editable: ['enabled', 'trigger'], runnable: true, deletable: true },
      }),
    );

    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: dbPath });
    const upgradedDb = getSqliteDatabase();
    ensureXopcDatabaseSchema(upgradedDb);

    const autoRow = upgradedDb.prepare('SELECT action_json, management_json FROM automations WHERE automation_id = ?').get('legacy-1') as {
      action_json: string;
      management_json: string | null;
    };
    expect(JSON.parse(autoRow.action_json)).toEqual({
      kind: 'agent',
      agentId: 'assistant-123',
      instruction: 'Check inbox',
    });
    expect(autoRow.management_json).toBeNull();

    const runRow = upgradedDb.prepare('SELECT action_snapshot_json FROM automation_runs WHERE run_id = ?').get('legacy-run-1') as {
      action_snapshot_json: string;
    };
    expect(JSON.parse(runRow.action_snapshot_json)).toEqual({
      kind: 'agent',
      agentId: 'assistant-123',
      instruction: 'Check inbox',
    });

    const reqRow = upgradedDb.prepare('SELECT automation_json FROM automation_run_requests WHERE run_id = ?').get('legacy-run-1') as {
      automation_json: string;
    };
    const parsedReq = JSON.parse(reqRow.automation_json) as { action: unknown; management?: unknown };
    expect(parsedReq.action).toEqual({
      kind: 'agent',
      agentId: 'assistant-123',
      instruction: 'Check inbox',
    });
    expect(parsedReq.management).toBeUndefined();
    expect(readSchemaVersion(upgradedDb)).toBe(XOPC_DB_SCHEMA_VERSION);
  });
});
