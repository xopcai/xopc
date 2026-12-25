import { describe, expect, it } from 'vitest';

import { ProjectService } from '../../../projects/project-service.js';
import { NotesService } from '../../../notes/service.js';
import { TaskApplicationService } from '../../../tasks/task-application-service.js';
import { CalendarService } from '../../../calendar/service.js';
import { ensureSessionRecord } from '../session-repository.js';
import { appendTranscriptEntry } from '../transcript-repository.js';
import {
  searchCalendarEventsFast,
  searchNotesFast,
  searchProjectsFast,
  searchSessionsFast,
  searchTasksFast,
} from '../global-search-repository.js';
import { useTestDatabase } from './test-database.js';

describe('global-search-repository (v330 unified FTS + trigram)', () => {
  useTestDatabase();

  it('matches CJK substrings, English prefixes, and English camelCase infixes across projects', () => {
    const projects = new ProjectService();
    const zhProject = projects.create({
      name: '智能助手桌面端开发',
      description: '优化 Cmd+K 全局检索延迟',
    });
    const enProject = projects.create({
      name: 'Gateway Performance Optimization',
      brief: 'Improve GlobalCommandPalette rendering speed',
    });

    // 2-char and 3-char CJK substrings (previously 0 hits on unicode61!)
    expect(searchProjectsFast('桌面端', { limit: 10 }).items.map((p) => p.id)).toEqual([zhProject.id]);
    expect(searchProjectsFast('检索', { limit: 10 }).items.map((p) => p.id)).toEqual([zhProject.id]);
    // English prefix without typing the complete word (previously 0 hits!)
    expect(searchProjectsFast('Gate', { limit: 10 }).items.map((p) => p.id)).toEqual([enProject.id]);
    // CamelCase infix via trigram index
    expect(searchProjectsFast('Palette', { limit: 10 }).items.map((p) => p.id)).toEqual([enProject.id]);
    // Also verify ProjectStore.list uses the new index
    expect(projects.list({ search: '桌面端' }).items.map((p) => p.id)).toEqual([zhProject.id]);
    expect(projects.list({ search: 'Gate' }).items.map((p) => p.id)).toEqual([enProject.id]);
  });

  it('searches notes without full payload deserialization and ranks title matches first', async () => {
    const notes = new NotesService();
    const olderExact = await notes.createNote({
      title: '检索延迟优化方案',
      markdown: '核心指标控制在 200ms 以内。',
      capturedVia: { channel: 'web' },
    });
    const newerBodyOnly = await notes.createNote({
      title: '每周例会纪要',
      markdown: '今天顺便提到了检索延迟优化方案的进度。',
      capturedVia: { channel: 'web' },
    });

    const result = searchNotesFast('检索延迟', { limit: 5 });
    expect(result.items.map((n) => n.id)).toEqual([olderExact.id, newerBodyOnly.id]);
    expect(result.items[0]?.snippet).toBeTruthy();
  });

  it('searches tasks via indexed title and contract objective/brief', () => {
    const tasks = new TaskApplicationService();
    const created = tasks.create({
      idempotencyKey: 'fast-task-search-1',
      title: '重构工作区文件索引缓存',
      priority: 'high',
      contract: {
        objective: 'Cache ripgrep workspace listing for sub-50ms search',
        brief: 'Avoid spawning rg on every keystroke',
        expectedOutputs: [],
        acceptanceCriteria: [],
        constraints: [],
        approvalRequired: [],
        assumptions: [],
        risks: [],
        acceptancePolicy: 'manual',
        outputDestinations: [],
      },
      dependencies: [],
      context: [],
      authorityGrants: [],
      activation: { mode: 'capture', phase: 'ready' },
    });
    if (!created.ok) throw new Error('Expected task creation to succeed');

    expect(searchTasksFast('索引缓存', { limit: 5 }).items.map((t) => t.id)).toEqual([created.model.task.id]);
    expect(searchTasksFast('ripgrep', { limit: 5 }).items.map((t) => t.id)).toEqual([created.model.task.id]);
  });

  it('searches calendar events directly via FTS without a 500-row cap', () => {
    const calendar = new CalendarService();
    const { event } = calendar.createEvent({
      title: 'Cmd+K 性能验收评审会',
      startAt: '2026-12-22T10:00:00Z',
      endAt: '2026-12-22T11:00:00Z',
      timezone: 'UTC',
      notes: '验证 P95 延迟低于 150ms',
    });

    expect(searchCalendarEventsFast('验收评审', { limit: 5 }).items.map((e) => e.id)).toEqual([event.id]);
    expect(searchCalendarEventsFast('150ms', { limit: 5 }).items.map((e) => e.id)).toEqual([event.id]);
  });

  it('searches session transcripts in a single indexed pass with English prefixes and CJK substrings', () => {
    const convA = crypto.randomUUID();
    const convB = crypto.randomUUID();
    ensureSessionRecord(convA, '/tmp', { agentId: 'main', name: '性能优化排查' });
    appendTranscriptEntry(convA, {
      role: 'user',
      content: '请帮我分析 SQLite trigram 索引和中文分词方案',
      timestamp: Date.now(),
    });
    ensureSessionRecord(convB, '/tmp', { agentId: 'main', name: 'Unrelated chat' });
    appendTranscriptEntry(convB, {
      role: 'assistant',
      content: 'Investigating gateway latency spikes under concurrent load.',
      timestamp: Date.now(),
    });

    const cjkHits = searchSessionsFast('中文分词', { limit: 5, canRead: () => true });
    expect(cjkHits.items.map((s) => s.conversationId)).toEqual([convA]);
    expect(cjkHits.items[0]?.summary).toContain('中文分词');

    // English prefix match on transcript content (previously 0 hits!)
    const prefixHits = searchSessionsFast('latenc', { limit: 5, canRead: () => true });
    expect(prefixHits.items.map((s) => s.conversationId)).toEqual([convB]);
    expect(prefixHits.items[0]?.summary).toContain('latency');
  });
});
