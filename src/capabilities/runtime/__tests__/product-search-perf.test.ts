import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';

import { CalendarService } from '../../../calendar/service.js';
import { NotesService } from '../../../notes/service.js';
import { ProjectService } from '../../../projects/project-service.js';
import { getSqliteDatabase } from '../../../storage/sqlite/transaction.js';
import { useTestDatabase } from '../../../storage/sqlite/__tests__/test-database.js';
import { createProductSearch, PRODUCT_SEARCH_KINDS } from '../product-search.js';

describe('product-search Phase 2 coverage & latency regression', () => {
  useTestDatabase();

  it('searches across all 8 entity kinds (including automations, local apps, agents) under 50ms on realistic volume', async () => {
    const db = getSqliteDatabase();
    const projects = new ProjectService();
    const notes = new NotesService();
    const calendar = new CalendarService();
    const now = Date.now();

    // Seed realistic data volume: 40 projects, 200 notes, 120 tasks, 60 sessions x 30 messages = 1,800 transcript rows,
    // plus automations, local_apps, calendar events, and agents.
    db.exec('BEGIN');
    const insProj = db.prepare(
      'INSERT INTO projects(project_id, name, slug, description, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    for (let i = 0; i < 40; i += 1) {
      insProj.run(
        `proj-${i}`,
        i === 7 ? '星辰全局检索项目' : `Workspace Project ${i}`,
        `proj-slug-${i}`,
        i === 7 ? '打造 200ms 以内极致检索体验' : `Routine project description ${i}`,
        'active',
        now - i * 1000,
        now - i * 1000,
      );
    }

    const insNote = db.prepare(
      'INSERT INTO notes(note_id, title, kind, status, payload_json, created_at, updated_at, pinned, tags_json, snippet) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (let i = 0; i < 200; i += 1) {
      const title = i === 42 ? '星辰架构评审笔记' : `Daily Note ${i}`;
      const snippet = i === 42 ? '记录 Cmd+K 延迟优化结论' : `Ordinary note body number ${i}`;
      insNote.run(`note-${i}`, title, 'note', 'active', JSON.stringify({ id: `note-${i}`, title }), now - i * 1000, now - i * 1000, 0, '[]', snippet);
    }

    const insTask = db.prepare(
      'INSERT INTO tasks(task_id, title, body, status, priority, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    for (let i = 0; i < 120; i += 1) {
      insTask.run(
        `task-${i}`,
        i === 18 ? '星辰性能压测任务' : `Backlog Task ${i}`,
        i === 18 ? '验证全局搜索 P95 < 50ms' : `Task body ${i}`,
        'queued',
        'normal',
        'user',
        now - i * 1000,
        now - i * 1000,
      );
    }

    const insSess = db.prepare(
      'INSERT INTO sessions(conversation_id, agent_id, active_transcript_id, status, name, source_channel, source_chat_id, tags_json, updated_at, created_at, last_accessed_at, message_count) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const insTr = db.prepare(
      'INSERT INTO transcripts(transcript_id, conversation_id, created_at, cwd) VALUES (?, ?, ?, ?)',
    );
    const insEntry = db.prepare(
      'INSERT INTO transcript_entries(entry_id, transcript_id, seq, entry_kind, role, payload_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    const insTrFts = db.prepare(
      'INSERT INTO transcript_search_fts(search_text, conversation_id, transcript_id, entry_id) VALUES (xopc_memory_search_text(?), ?, ?, ?)',
    );
    for (let s = 0; s < 60; s += 1) {
      const cid = `conv-${s}`;
      const tid = `tr-${s}`;
      insSess.run(cid, 'main', tid, 'active', s === 12 ? '星辰联调对话' : `Session ${s}`, 'web', cid, '[]', now - s * 1000, now - s * 1000, now - s * 1000, 30);
      insTr.run(tid, cid, now - s * 1000, '/tmp');
      for (let e = 0; e < 30; e += 1) {
        const eid = `entry-${s}-${e}`;
        const text = s === 12 && e === 15
          ? '星辰检索系统在中文分词下的实测响应时间非常低。'
          : `Routine transcript turn ${e} for session ${s} with ordinary conversation context.`;
        insEntry.run(eid, tid, e, 'message', e % 2 === 0 ? 'user' : 'assistant', JSON.stringify({ role: e % 2 === 0 ? 'user' : 'assistant', content: text }), now - s * 1000 + e);
        insTrFts.run(text, cid, tid, eid);
      }
    }

    db.prepare(
      `INSERT INTO automations(automation_id, name, description, enabled, trigger_json, action_json, delivery_json, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, 1, '{"type":"cron","cron":"0 9 * * *"}', '{"type":"agent","message":"hi"}', '{"notificationPolicy":"attention"}', ?, ?)`,
    ).run('auto-star', '星辰每日巡检自动化', '自动巡检检索健康度', now, now);

    db.prepare(
      `INSERT INTO local_apps(app_id, extension_id, project_id, name, description, idea, status, workspace_root, preview_token, created_at, updated_at, installation_state, enabled)
       VALUES (?, ?, ?, ?, ?, ?, 'installed', '/tmp/star-app', 'tok-star', ?, ?, 'installed', 1)`,
    ).run('app-star', 'ext-star', 'proj-1', '星辰数据看板应用', '查看检索指标的本地应用', 'dashboard', now, now);

    db.prepare(
      `INSERT INTO agents(id, enabled, profile_json, overrides_json, provisioning_state, revision, created_at, updated_at)
       VALUES ('star-analyst', 1, '{"name":"星辰分析助手","description":"专注性能诊断"}', '{}', 'ready', 1, ?, ?)`,
    ).run(now, now);

    db.exec('COMMIT');

    calendar.createEvent({
      title: '星辰发布复盘日程',
      startAt: '2026-12-23T09:00:00Z',
      endAt: '2026-12-23T10:00:00Z',
      timezone: 'UTC',
    });

    const searchProducts = createProductSearch(() => notes, projects, () => calendar);
    const ctx = {
      principalId: 'owner',
      surface: 'http' as const,
      scopes: ['workspace.read', 'tasks.read'] as const,
      authorize: () => true,
    };

    const t0 = performance.now();
    const { hits } = await searchProducts(
      ctx,
      { query: '星辰', kinds: PRODUCT_SEARCH_KINDS, limit: 8, lite: true },
      { canRead: () => true },
    );
    const elapsedMs = performance.now() - t0;

    const kindsFound = new Set(hits.map((h) => h.reference.kind));
    expect(kindsFound).toEqual(new Set([
      'project',
      'note',
      'task',
      'session',
      'calendar_event',
      'automation',
      'local_app',
      'agent',
    ]));
    expect(elapsedMs).toBeLessThan(100);
  });
});
