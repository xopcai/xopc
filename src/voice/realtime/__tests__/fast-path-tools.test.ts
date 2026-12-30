import { describe, expect, it, vi } from 'vitest';

import type { Config } from '../../../config/schema.js';
import { createGatewayVoiceFastPath } from '../fast-path-tools.js';
import { NaturalAgentTools, getNaturalAgentToolDefinitions } from '../naturalAgentTools.js';

const baseConfig = {
  tools: { web: { search: { enabled: true } } },
  userContext: { enabled: false, userModel: { enabled: false }, contextPlanning: { enabled: false } },
} as unknown as Config;

describe('Voice fast path (quick_lookup & quick_capture)', () => {
  it('exposes 6 tools when fastPath is enabled and 4 tools when disabled', () => {
    expect(getNaturalAgentToolDefinitions({ fastPath: false }).map((t) => t.name)).toEqual([
      'chat_publish',
      'agent_execute',
      'agent_task_status',
      'agent_cancel',
    ]);
    expect(getNaturalAgentToolDefinitions({ fastPath: true }).map((t) => t.name)).toEqual([
      'chat_publish',
      'agent_execute',
      'agent_task_status',
      'agent_cancel',
      'quick_lookup',
      'quick_capture',
    ]);
  });

  it('handles calendar today lookup in-process and produces a structured table card', async () => {
    const startMs = Date.UTC(2026, 11, 30, 2, 0, 0); // 10:00 Asia/Shanghai
    const fastPath = createGatewayVoiceFastPath({
      getConfig: () => baseConfig,
      getTimezone: () => 'Asia/Shanghai',
      calendarService: {
        getAgenda: vi.fn(() => ({
          timezone: 'Asia/Shanghai',
          rangeStart: new Date(startMs).toISOString(),
          rangeEnd: new Date(startMs + 86_400_000).toISOString(),
          total: 2,
          days: [{
            date: '2026-12-30',
            occurrences: [
              {
                eventId: 'e1',
                occurrenceId: 'o1',
                title: '产品评审',
                startAtMs: startMs,
                endAtMs: startMs + 3_600_000,
                allDay: false,
                timezone: 'Asia/Shanghai',
                location: '3F 会议室',
                status: 'confirmed',
                category: 'meeting',
                source: 'local',
              } as any,
              {
                eventId: 'e2',
                occurrenceId: 'o2',
                title: '语音架构对齐',
                startAtMs: startMs + 5 * 3_600_000,
                endAtMs: startMs + 6 * 3_600_000,
                allDay: false,
                timezone: 'Asia/Shanghai',
                status: 'confirmed',
                category: 'meeting',
                source: 'local',
              } as any,
            ],
          }],
          conflicts: [],
        })),
        searchEvents: vi.fn(() => []),
      },
    });

    const res = await fastPath.lookup({
      conversationId: 'conv-1',
      domain: 'calendar',
      timeRange: 'today',
      signal: new AbortController().signal,
    });

    expect(res.ok).toBe(true);
    expect(res.count).toBe(2);
    expect(res.spokenFact).toContain('今天共有 2 项日程');
    expect(res.spokenFact).toContain('产品评审');
    expect(res.card?.kind).toBe('table');
    expect(res.card?.preview).toContain('3F 会议室');
  });

  it('handles local notes FTS lookup with xopc deep links', async () => {
    const fastPath = createGatewayVoiceFastPath({
      getConfig: () => baseConfig,
      getTimezone: () => 'Asia/Shanghai',
      listNotes: vi.fn(() => ({
        items: [{
          id: 'note-42',
          title: 'Q4 复盘草稿',
          snippet: '重点优化了实时语音首字延迟和双通道卡片。',
          updatedAt: Date.UTC(2026, 11, 30, 1, 0, 0),
        } as any],
        total: 1,
        limit: 5,
        offset: 0,
        hasMore: false,
      })),
    });

    const res = await fastPath.lookup({
      conversationId: 'conv-1',
      domain: 'notes',
      query: '复盘',
      signal: new AbortController().signal,
    });

    expect(res.ok).toBe(true);
    expect(res.spokenFact).toContain('Q4 复盘草稿');
    expect(res.card?.openUri).toBe('xopc://open?kind=note&id=note-42');
  });

  it('handles quick_capture for local tasks and notes with confirmation card and chatNote', async () => {
    const createTask = vi.fn((input: any) => ({
      id: 'task-99',
      title: input.title,
      dueAt: input.dueAt,
    } as any));
    const createNote = vi.fn(async (input: any) => ({
      id: 'note-88',
      title: input.title,
    } as any));

    const fastPath = createGatewayVoiceFastPath({
      getConfig: () => baseConfig,
      getTimezone: () => 'Asia/Shanghai',
      taskRepository: { list: vi.fn(() => []), create: createTask },
      notesService: { createNote },
    });

    const taskRes = await fastPath.capture({
      conversationId: 'conv-1',
      kind: 'task',
      title: '明天买牛奶',
      dueAt: '2026-12-31T09:00:00+08:00',
      idempotencyKey: 'cap-1',
      signal: new AbortController().signal,
    });
    expect(taskRes.ok).toBe(true);
    expect(taskRes.spokenFact).toContain('明天买牛奶');
    expect(taskRes.card?.openUri).toBe('xopc://open?kind=task&id=task-99');
    expect(taskRes.chatNote).toContain('明天买牛奶');

    const noteRes = await fastPath.capture({
      conversationId: 'conv-1',
      kind: 'note',
      title: '灵感速记',
      content: '语音端加一个快慢双通道',
      idempotencyKey: 'cap-2',
      signal: new AbortController().signal,
    });
    expect(noteRes.ok).toBe(true);
    expect(noteRes.card?.openUri).toBe('xopc://open?kind=note&id=note-88');
  });

  it('runs web fast lookup within timeout and automatically falls back to agent_execute on timeout', async () => {
    const fastOk = createGatewayVoiceFastPath({
      getConfig: () => baseConfig,
      webTimeoutMs: 500,
      webSearch: vi.fn(async () => [
        { title: 'xopc Voice v4', url: 'https://example.com/voice', description: 'Supports fast lookup and dual-channel cards.' },
      ]),
    });

    const okRes = await fastOk.lookup({
      conversationId: 'conv-1',
      domain: 'web',
      query: 'xopc voice v4',
      signal: new AbortController().signal,
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.card?.kind).toBe('link');
    expect(okRes.card?.openUri).toBe('https://example.com/voice');

    // Simulate slow web provider exceeding timeout -> must cleanly fall back
    const fastSlow = createGatewayVoiceFastPath({
      getConfig: () => baseConfig,
      webTimeoutMs: 30,
      webSearch: vi.fn((_q, _limit, signal) => new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
      })),
    });

    const timeoutRes = await fastSlow.lookup({
      conversationId: 'conv-1',
      domain: 'web',
      query: 'slow query',
      signal: new AbortController().signal,
    });
    expect(timeoutRes.ok).toBe(false);
    expect(timeoutRes.fallbackToAgent).toBe(true);
    expect(timeoutRes.reason).toBe('timeout');
  });

  it('integrates quick_lookup and quick_capture in NaturalAgentTools without invoking agent broker', async () => {
    const broker = { delegate: vi.fn(), cancel: vi.fn() };
    const send = vi.fn();
    const output = vi.fn();
    const result = vi.fn();
    const artifact = vi.fn();
    const publish = vi.fn(async () => {});
    const fastPath = {
      lookup: vi.fn(async () => ({
        ok: true,
        count: 1,
        spokenFact: '今天下午三点有一场设计评审。',
        card: { kind: 'table' as const, title: '今日日程（1）', preview: '| 15:00 | 设计评审 | - |' },
      })),
      capture: vi.fn(async () => ({
        ok: true,
        count: 1,
        spokenFact: '已记下待办「提交语音改版」。',
        card: { kind: 'card' as const, title: '已添加待办', preview: '**提交语音改版**', openUri: 'xopc://open?kind=task&id=t1' },
        chatNote: '已记录待办：**提交语音改版**',
      })),
    };

    const bridge = new NaturalAgentTools({
      broker,
      fastPath,
      conversationId: 'chat-1',
      transcriptId: 'tr-1',
      callId: 'call-1',
      send,
      artifact,
      publish,
      output,
      result,
    });

    await bridge.handle({
      id: 'fast-1',
      name: 'quick_lookup',
      responseId: 'resp-1',
      arguments: JSON.stringify({ domain: 'calendar', timeRange: 'today' }),
    });
    expect(broker.delegate).not.toHaveBeenCalled();
    expect(artifact).toHaveBeenCalledWith(expect.objectContaining({
      taskId: 'fast:fast-1',
      kind: 'table',
      title: '今日日程（1）',
    }));
    expect(output).toHaveBeenCalledWith('fast-1', expect.objectContaining({
      ok: true,
      spokenFact: '今天下午三点有一场设计评审。',
      screenCardShown: true,
    }), true);

    await bridge.handle({
      id: 'fast-2',
      name: 'quick_capture',
      responseId: 'resp-2',
      turnId: 'turn-2',
      arguments: JSON.stringify({ kind: 'task', title: '提交语音改版' }),
    });
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({
      text: '已记录待办：**提交语音改版**',
      source: 'conversation',
    }));
    expect(output).toHaveBeenCalledWith('fast-2', expect.objectContaining({
      ok: true,
      screenCardShown: true,
    }), true);

    // Rejects invalid domain, float limit, or extra fields
    await bridge.handle({
      id: 'fast-bad',
      name: 'quick_lookup',
      responseId: 'resp-3',
      arguments: JSON.stringify({ domain: 'shell', query: 'rm -rf' }),
    });
    await bridge.handle({
      id: 'fast-float',
      name: 'quick_lookup',
      responseId: 'resp-4',
      arguments: JSON.stringify({ domain: 'calendar', limit: 2.5 }),
    });
    expect(fastPath.lookup).toHaveBeenCalledOnce();
    expect(output).toHaveBeenCalledWith('fast-bad', expect.objectContaining({ error: expect.any(String) }));
    expect(output).toHaveBeenCalledWith('fast-float', expect.objectContaining({ error: expect.any(String) }));

    bridge.close();
  });

  it('escapes pipe characters in calendar cards, avoids false today prefix on global search, respects tool deny policy, and flags invalid dueAt', async () => {
    const startMs = Date.UTC(2027, 0, 5, 2, 0, 0);
    const fastPath = createGatewayVoiceFastPath({
      getConfig: () => baseConfig,
      getTimezone: () => 'Asia/Shanghai',
      isToolDenied: (_conv, tool) => tool === 'web_search',
      calendarService: {
        getAgenda: vi.fn() as any,
        searchEvents: vi.fn(() => [{
          id: 'e9',
          title: 'Q1 Sync | Product & Eng',
          startAtMs: startMs,
          endAtMs: startMs + 3_600_000,
          allDay: false,
          location: 'Room A\nFloor 3',
        } as any]),
      },
      taskRepository: {
        list: vi.fn(() => []),
        create: vi.fn((input: any) => ({ id: 't-bad-due', title: input.title, dueAt: input.dueAt }) as any),
      },
    });

    const calRes = await fastPath.lookup({
      conversationId: 'conv-1',
      domain: 'calendar',
      query: 'Q1 Sync',
      signal: new AbortController().signal,
    });
    expect(calRes.spokenFact).toContain('找到与「Q1 Sync」相关的 1 项日程');
    expect(calRes.spokenFact).not.toContain('今天共有');
    expect(calRes.card?.preview).toContain('Q1 Sync \\| Product & Eng');
    expect(calRes.card?.preview).toContain('Room A Floor 3');

    const deniedWeb = await fastPath.lookup({
      conversationId: 'conv-1',
      domain: 'web',
      query: 'latest news',
      signal: new AbortController().signal,
    });
    expect(deniedWeb.ok).toBe(false);
    expect(deniedWeb.fallbackToAgent).toBe(true);
    expect(deniedWeb.reason).toBe('web_search_restricted');

    const badDueTask = await fastPath.capture({
      conversationId: 'conv-1',
      kind: 'task',
      title: '核对预算',
      dueAt: 'not-a-valid-date',
      idempotencyKey: 'cap-bad-due',
      signal: new AbortController().signal,
    });
    expect(badDueTask.ok).toBe(true);
    expect(badDueTask.dueAtIgnored).toBe(true);
    expect(badDueTask.spokenFact).toContain('未识别到有效截止时间');
  });
});
