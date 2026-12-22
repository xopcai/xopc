import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TASK_RESULT_DELIVERY_TYPE, TaskResultDeliverySchema, WAN_VIDEO_MODEL_REF } from '@xopcai/gateway-contract';

import { NextTurnSuggestionService } from '../service.js';
import { readSuggestionSnapshot } from '../snapshot.js';
import { isPassiveDeferralPrompt, parseSuggestionOutput, generateNextTurnSuggestion } from '../generator.js';
import { seedTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { ConfigSchema } from '../../../config/schema.js';
import { claimMusicJob, enqueueMusicJob, updateMusicJob } from '../../../music-generation/repository.js';
import { appendTranscriptEntry, claimNextSessionInput, closeXopcDatabase, ensureSessionRecord, finishSessionInputRun,
  getCurrentTranscriptId, insertSessionInput, openXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../../storage/sqlite/index.js';
import { deleteSessionRecord, resetSessionRecord } from '../../../storage/sqlite/session-repository.js';
import { getSqliteDatabase, runSqliteWriteTransaction } from '../../../storage/sqlite/transaction.js';
import { recordNextTurnSuggestionFeedback } from '../../../storage/sqlite/next-turn-suggestion-repository.js';
import { prepareVideoDraft } from '../../../video-generation/drafts.js';
import { beginVideoSubmission, claimVideoJob, enqueueVideoJob, updateVideoJob } from '../../../video-generation/repository.js';
import { setVideoModel } from '../../../video-generation/settings.js';

describe('next turn suggestions', () => {
  let dir: string;
  let service: NextTurnSuggestionService;
  const conversationId = randomUUID() as string;
  const emit = vi.fn();
  const generate = vi.fn<typeof generateNextTurnSuggestion>();
  const origin = { type: 'endpoint' as const, endpointId: 'test-endpoint' };
  function completed(status: 'completed' | 'failed' | 'cancelled' | 'suspended' = 'completed', id = conversationId) {
    const conversationId = id;
    ensureSessionRecord(conversationId, '', { agentId: 'main', sessionType: 'chat' });
    const runId = randomUUID();
    insertSessionInput({ conversationId, id: randomUUID(), clientMessageId: randomUUID(),
      expectedTranscriptId: getCurrentTranscriptId(conversationId)!, requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued', content: '先给方案，不要实现', origin });
    claimNextSessionInput(conversationId, runId);
    appendTranscriptEntry(conversationId, { role: 'user', content: '先给方案，不要实现', timestamp: 1 });
    appendTranscriptEntry(conversationId, { role: 'assistant', content: [{ type: 'text', text: '方案完成，第一阶段需要确认范围。' }] } as never);
    finishSessionInputRun(conversationId, runId, status);
    return runId;
  }
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'xopc-next-turn-'));
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });
    generate.mockReset().mockResolvedValue('把第一阶段拆成可评审的任务');
    emit.mockReset();
    service = new NextTurnSuggestionService({ getConfig: () => ConfigSchema.parse({}), emit,
      isAcceptingInput: () => false, generate, resolveModel: () => 'test/fast', timeoutMs: 30 });
  });
  afterEach(() => {
    vi.useRealTimers();
    service.dispose();
    vi.unstubAllEnvs();
    closeXopcDatabase();
    resetXopcDatabaseSingletonForTest();
    rmSync(dir, { recursive: true, force: true });
  });

  it('generates once for a successful idle version, persists across service instances, and keeps predictions out of transcript', async () => {
    const runId = completed();
    const before = getSqliteDatabase().prepare('SELECT COUNT(*) AS n FROM transcript_entries').get();
    expect(service.get(conversationId, 'zh')).toEqual({ status: 'pending' });
    expect(service.get(conversationId, 'zh')).toEqual({ status: 'pending' });
    await vi.waitFor(() => expect(service.get(conversationId, 'zh').status).toBe('ready'));
    const result = service.get(conversationId, 'zh');
    expect(result.suggestion).toMatchObject({ sourceRunId: runId, locale: 'zh', prompt: '把第一阶段拆成可评审的任务' });
    expect(generate).toHaveBeenCalledOnce();
    expect(getSqliteDatabase().prepare('SELECT COUNT(*) AS n FROM transcript_entries').get()).toEqual(before);
    const second = new NextTurnSuggestionService({ getConfig: () => ConfigSchema.parse({}), emit,
      isAcceptingInput: () => false, generate, resolveModel: () => 'test/fast' });
    expect(second.get(conversationId, 'zh')).toEqual(result);
    second.dispose();
  });

  it.each(['failed', 'cancelled', 'suspended'] as const)('does not predict after %s', status => {
    completed(status);
    expect(service.get(conversationId, 'zh').status).toBe('none');
    expect(generate).not.toHaveBeenCalled();
  });

  it('does not predict while a queued input or active run exists', () => {
    completed();
    insertSessionInput({ conversationId, id: randomUUID(), clientMessageId: randomUUID(), requestedDelivery: 'next',
      effectiveDelivery: 'next', status: 'queued', content: '继续', origin });
    expect(service.get(conversationId, 'zh').status).toBe('none');
    claimNextSessionInput(conversationId, randomUUID());
    expect(service.get(conversationId, 'zh').status).toBe('none');
    expect(generate).not.toHaveBeenCalled();
  });

  it('discards an old prediction when reset rotates the transcript', async () => {
    completed();
    let resolve!: (prompt: string) => void;
    generate.mockImplementation(() => new Promise(done => { resolve = done; }));
    service.get(conversationId, 'zh');
    resetSessionRecord(conversationId, '');
    resolve('这是旧建议');
    await vi.waitFor(() => expect(service.get(conversationId, 'zh').status).toBe('none'));
    await Promise.resolve();
    expect(getSqliteDatabase().prepare('SELECT * FROM next_turn_suggestions').all()).toHaveLength(0);
  });

  it('invalidates cached suggestions on a new turn and a transcript append', async () => {
    completed();
    service.get(conversationId, 'zh');
    await vi.waitFor(() => expect(service.get(conversationId, 'zh').status).toBe('ready'));
    const first = service.get(conversationId, 'zh').suggestion!.id;
    completed();
    expect(service.get(conversationId, 'zh').status).toBe('pending');
    await vi.waitFor(() => {
      expect(service.get(conversationId, 'zh').status).toBe('ready');
      expect(service.get(conversationId, 'zh').suggestion?.id).not.toBe(first);
    });
    appendTranscriptEntry(conversationId, { role: 'assistant', content: [{ type: 'text', text: '补充：范围已调整。' }] } as never);
    expect(service.get(conversationId, 'zh').status).toBe('pending');
  });

  it('replaces a cached music wait-time suggestion once the track is playable', async () => {
    vi.stubEnv('XOPC_STATE_DIR', dir);
    vi.stubEnv('XOPC_MUSIC_MODEL', 'mureka-cn/mureka-9.5');
    vi.stubEnv('MUREKA_API_KEY', 'fixture-key');
    vi.stubEnv('XOPC_MUSIC_DAILY_LIMIT', '3');
    completed();
    appendTranscriptEntry(conversationId, { role: 'user', content: '生成这首歌', timestamp: 2 });
    appendTranscriptEntry(conversationId, { role: 'assistant', content: '正在排队生成。', timestamp: 3 });
    const transcriptId = getCurrentTranscriptId(conversationId)!;
    const { job } = await enqueueMusicJob(conversationId, transcriptId, 'music-call', {
      title: '循环', mode: 'song', prompt: 'PRIVATE_MUSIC_PROMPT', lyrics: 'PRIVATE_LYRICS',
    });
    expect(job).toBeDefined();
    generate.mockResolvedValueOnce('大概多久能生成好？');
    await vi.waitFor(() => expect(service.get(conversationId, 'zh').suggestion?.prompt).toBe('大概多久能生成好？'));
    const claim = claimMusicJob()!;
    emit.mockClear();
    expect(updateMusicJob(job!.id, claim.token, 'saving', { keepLease: true })).toBe(true);
    expect(emit).not.toHaveBeenCalled();
    expect(service.get(conversationId, 'zh').status).toBe('ready');
    expect(generate).toHaveBeenCalledOnce();

    expect(updateMusicJob(job!.id, claim.token, 'completed')).toBe(true);
    expect(emit).toHaveBeenCalledExactlyOnceWith(conversationId);
    generate.mockResolvedValueOnce('帮我整理这首歌的风格和编曲思路');
    expect(service.get(conversationId, 'zh')).toEqual({ status: 'pending' });
    await vi.waitFor(() => expect(service.get(conversationId, 'zh').suggestion?.prompt).toBe('帮我整理这首歌的风格和编曲思路'));
    const snapshot = generate.mock.calls[1][0];
    expect(snapshot.messages.at(-1)?.text).toBe('正在排队生成。');
    expect(snapshot.media).toEqual([{ id: job!.id, kind: 'music', phase: 'completed', title: '循环', version: 1 }]);
    expect(JSON.stringify(snapshot)).not.toMatch(/PRIVATE_MUSIC_PROMPT|PRIVATE_LYRICS/);
  });

  it('refreshes after video confirmation and terminal state changes, discarding an in-flight draft prediction', async () => {
    completed();
    const transcriptId = getCurrentTranscriptId(conversationId)!;
    setVideoModel(WAN_VIDEO_MODEL_REF);
    const draft = prepareVideoDraft(conversationId, { action: 'create', prompt: 'PRIVATE_VIDEO_PROMPT' });
    expect(readSuggestionSnapshot(conversationId)?.media).toEqual([
      { id: draft.id, kind: 'video', phase: 'draft', draftRevision: 1 },
    ]);
    let resolve!: (value: string) => void;
    generate.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    expect(service.get(conversationId, 'zh').status).toBe('pending');

    emit.mockClear();
    expect(() => runSqliteWriteTransaction(() => {
      enqueueVideoJob(conversationId, { ...draft, imageName: null }, 'confirm-video', undefined, draft);
      throw new Error('rollback confirmation');
    })).toThrow('rollback confirmation');
    expect(emit).not.toHaveBeenCalled();
    expect(enqueueVideoJob(conversationId, { ...draft, imageName: null }, 'confirm-video', undefined, draft).job?.state).toBe('queued');
    expect(emit).toHaveBeenCalledExactlyOnceWith(conversationId);
    expect(generate.mock.calls[0][3].aborted).toBe(true);
    resolve('就按这个生成');
    expect(service.get(conversationId, 'zh').status).toBe('pending');
    expect(generate.mock.calls[1][0].media).toEqual([{ id: draft.id, kind: 'video', phase: 'pending' }]);
    await vi.waitFor(() => expect(service.get(conversationId, 'zh').status).toBe('ready'));

    const claim = claimVideoJob()!;
    expect(beginVideoSubmission(draft.id, claim.token)).toBe(true);
    emit.mockClear();
    expect(claimVideoJob(Date.now() + 61_000)).toBeNull();
    expect(emit).toHaveBeenCalledExactlyOnceWith(conversationId);
    expect(service.get(conversationId, 'zh').status).toBe('pending');
    expect(generate.mock.calls[2][0].media).toEqual([{ id: draft.id, kind: 'video', phase: 'submission_unknown' }]);
    expect(generate.mock.calls[2][0].transcriptId).toBe(transcriptId);
    expect(JSON.stringify(generate.mock.calls[2][0])).not.toContain('PRIVATE_VIDEO_PROMPT');
  });

  it('ignores a video failure from an archived transcript', async () => {
    completed();
    setVideoModel(WAN_VIDEO_MODEL_REF);
    const draft = prepareVideoDraft(conversationId, { action: 'create', prompt: 'A paper boat' });
    expect(enqueueVideoJob(conversationId, { ...draft, imageName: null }, 'confirm-video').job).toBeDefined();
    const claim = claimVideoJob()!;
    resetSessionRecord(conversationId, '');
    await Promise.resolve();
    completed();
    emit.mockClear();
    expect(updateVideoJob(draft.id, claim.token, 'failed')).toBe(true);
    expect(emit).not.toHaveBeenCalled();
    expect(readSuggestionSnapshot(conversationId)?.media).toEqual([]);
  });

  it('starts live without a GET and joins simultaneous catch-up requests for the same turn', async () => {
    const run = completed();
    service.completed(conversationId, run, Date.now());
    expect(generate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sourceRunId: run }),
      'zh', 'test/fast', expect.any(AbortSignal), 'live');
    expect(service.get(conversationId, 'zh').status).toBe('pending');
    await vi.waitFor(() => expect(service.get(conversationId, 'zh').status).toBe('ready'));
    appendTranscriptEntry(conversationId, { kind: 'context', text: 'audit only' });
    expect(service.get(conversationId, 'zh').status).toBe('ready');
    expect(generate).toHaveBeenCalledOnce();
  });

  it('skips inactive and stale completions and remembers the active composer locale', async () => {
    const run = completed();
    service.completed(conversationId, run, 0);
    service.completed(conversationId, 'superseded', Date.now());
    expect(generate).not.toHaveBeenCalled();
    service.get(conversationId, 'en');
    service.changed(conversationId);
    const latest = completed();
    service.completed(conversationId, latest, 0);
    expect(generate.mock.calls.at(-1)?.[1]).toBe('en');
    expect(generate.mock.calls.at(-1)?.[4]).toBe('live');
    await vi.waitFor(() => expect(service.get(conversationId, 'en').status).toBe('ready'));
  });

  it('bounds stalled providers and allows just one retry on a later foreground read', async () => {
    const run = completed();
    vi.useFakeTimers();
    generate.mockImplementation(() => new Promise(() => {}));
    service.completed(conversationId, run, Date.now());
    await vi.advanceTimersByTimeAsync(31);
    expect(generate.mock.calls[0][3].aborted).toBe(true);
    expect(service.get(conversationId, 'zh').status).toBe('pending');
    await vi.advanceTimersByTimeAsync(1300);
    expect(generate).toHaveBeenCalledOnce();
    expect(service.get(conversationId, 'zh').status).toBe('pending');
    await vi.advanceTimersByTimeAsync(2000);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(service.get(conversationId, 'zh').status).toBe('none');
    expect(getSqliteDatabase().prepare('SELECT * FROM next_turn_suggestions').all()).toHaveLength(0);
  });

  it('uses the dedicated fallback on retry and reselects fast when the override is removed', async () => {
    vi.useFakeTimers();
    service.dispose();
    const fast = { primary: 'fixture/fast', fallbacks: [] };
    const catalog = seedTestAgentCatalog({ agents: [{ id: 'main', enabled: true, models: { intents: {
      fast, suggestion: { primary: 'fixture/prediction', fallbacks: ['fixture/backup'] },
    } } }] });
    const config = ConfigSchema.parse({});
    service = new NextTurnSuggestionService({ getConfig: () => config, emit, isAcceptingInput: () => false, generate });
    const run = completed();
    generate.mockRejectedValueOnce(new Error('unavailable'));
    service.completed(conversationId, run, Date.now());
    await vi.advanceTimersByTimeAsync(1201);
    expect(service.get(conversationId, 'zh').status).toBe('pending');
    await vi.advanceTimersByTimeAsync(0);
    expect(service.get(conversationId, 'zh').status).toBe('ready');
    catalog.update('main', catalog.get('main')!.revision, { id: 'main', enabled: true, models: { intents: { fast } } });
    expect(service.get(conversationId, 'zh').status).toBe('pending');
    await vi.advanceTimersByTimeAsync(0);
    expect(generate.mock.calls.map(call => call[2])).toEqual(['fixture/prediction', 'fixture/backup', 'fixture/fast']);
  });

  it('recovers after a model error and persists intentional abstention without retrying', async () => {
    completed();
    vi.useFakeTimers();
    generate.mockRejectedValueOnce(new Error('bad response')).mockResolvedValueOnce(null);
    service.get(conversationId, 'zh');
    await vi.advanceTimersByTimeAsync(1300);
    expect(service.get(conversationId, 'zh').status).toBe('pending');
    await vi.advanceTimersByTimeAsync(86_400_001);
    expect(service.get(conversationId, 'zh').status).toBe('none');
    expect(generate).toHaveBeenCalledTimes(2);
    expect(getSqliteDatabase().prepare('SELECT state FROM next_turn_suggestions').get()).toMatchObject({ state: 'none' });
  });

  it('prioritizes queued live turns, drops invalidated work and drains when a slot opens', async () => {
    vi.useFakeTimers();
    const ids = Array.from({ length: 7 }, () => randomUUID());
    const runs = ids.map(id => completed('completed', id));
    const releases: Array<(value: string) => void> = [];
    generate.mockImplementation(() => new Promise(resolve => releases.push(resolve)));
    for (const id of ids.slice(0, 6)) expect(service.get(id, 'zh').status).toBe('pending');
    service.completed(ids[6], runs[6], Date.now());
    expect(generate).toHaveBeenCalledTimes(4);
    service.changed(ids[4]);
    releases[0]('first');
    await vi.advanceTimersByTimeAsync(0);
    expect(generate).toHaveBeenCalledTimes(5);
    expect(generate.mock.calls[4][0].conversationId).toBe(ids[6]);
    service.changed(ids[1]);
    expect(generate.mock.calls[5][0].conversationId).toBe(ids[5]);
    expect(generate.mock.calls[1][3].aborted).toBe(true);
  });

  it('keeps overflow pending for a later read without exceeding queue capacity', async () => {
    vi.useFakeTimers();
    const ids = Array.from({ length: 17 }, () => randomUUID());
    for (const id of ids) completed('completed', id);
    generate.mockImplementation(() => new Promise(() => {}));
    for (const id of ids) expect(service.get(id, 'zh').status).toBe('pending');
    expect(generate).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(125);
    expect(generate).toHaveBeenCalledTimes(16);
    expect(service.get(ids[16], 'zh').status).toBe('pending');
    expect(generate.mock.calls[16][0].conversationId).toBe(ids[16]);
  });

  it('does not call a model on explicit closing messages or a tool call without a stop reason', () => {
    const runId = completed();
    appendTranscriptEntry(conversationId, { role: 'user', content: '谢谢，先这样', timestamp: 1 });
    appendTranscriptEntry(conversationId, { role: 'assistant', content: [
      { type: 'text', text: 'Internal progress' }, { type: 'toolCall', name: 'read' },
    ] } as never);
    expect(readSuggestionSnapshot(conversationId)).toBeNull();
    appendTranscriptEntry(conversationId, { role: 'assistant', content: '不客气' } as never);
    expect(readSuggestionSnapshot(conversationId)?.messages.at(-1)?.text).toBe('不客气');
    service.completed(conversationId, runId, Date.now());
    expect(service.get(conversationId, 'zh')).toEqual({ status: 'none' });
    expect(generate).not.toHaveBeenCalled();
  });

  it('keeps the latest complete pair through long tool loops and history truncation', () => {
    completed();
    const user = '分析问题' + '用'.repeat(2000) + '不要修改';
    appendTranscriptEntry(conversationId, { role: 'user', content: user, timestamp: 1 });
    for (let i = 0; i < 25; i++) {
      appendTranscriptEntry(conversationId, { role: 'assistant', stopReason: 'toolUse',
        content: [{ type: 'text', text: 'TOOL_PROGRESS'.repeat(200) }, { type: 'toolCall', name: 'read' }] } as never);
    }
    expect(readSuggestionSnapshot(conversationId)).toBeNull();
    appendTranscriptEntry(conversationId, { role: 'assistant', content: '答'.repeat(2000) + '最后结论' } as never);
    const messages = readSuggestionSnapshot(conversationId)!.messages;
    expect(messages.at(-2)).toEqual({ role: 'user', text: expect.stringMatching(/^分析问题.*不要修改$/) });
    expect(messages.at(-1)).toEqual({ role: 'assistant', text: expect.stringMatching(/最后结论$/) });
    expect(JSON.stringify(messages)).not.toContain('TOOL_PROGRESS');
    expect(messages.every(message => message.text.length <= 1600)).toBe(true);
  });

  it('allows short Chinese actions and rejects filler, passive deferrals, or unsafe shapes', () => {
    for (const prompt of [
      '继续',
      '实现吧',
      '展开说',
      '排查并修复那 1 项失败的检查',
      '我刚在界面上试了一下，方向键没生效，帮我查一下',
      'Can you fix the failed check?',
    ]) {
      expect(parseSuggestionOutput(JSON.stringify({ prompt }))).toBe(prompt);
    }
    for (const prompt of [
      '好的',
      '谢谢',
      'ok',
      'a',
      '@someone',
      '/run',
      '我手动在界面上试一下键盘交互，有问题再回来',
      '我先自己测一下，有需要再找你',
      '等我验证完再告诉你',
      "I'll test it manually and come back if there's an issue",
      'Let me check it myself and get back to you later',
    ]) {
      expect(parseSuggestionOutput(JSON.stringify({ prompt }))).toBeNull();
    }
    expect(isPassiveDeferralPrompt('我手动在界面上试一下键盘交互，有问题再回来')).toBe(true);
    expect(isPassiveDeferralPrompt('帮我手动复现一下键盘交互问题')).toBe(false);
  });

  it('preserves latest reply tail and extracts safe turn outcome metadata without leaking diffs or commands', () => {
    const runId = completed();
    const longBody = '实现细节说明。'.repeat(260);
    const assistantText = [
      longBody,
      '### 下一步建议',
      '- 排查并修复 `type-check` 失败的 1 项检查',
      '- 补充键盘导航的端到端测试',
      '如果你需要，我可以先帮你把这 14 个文件的改动整理成提交说明。',
    ].join('\n');
    appendTranscriptEntry(conversationId, { role: 'user', content: '帮我完成键盘交互改造', timestamp: 10 });
    appendTranscriptEntry(conversationId, { role: 'assistant', content: [{ type: 'text', text: assistantText }] } as never);
    appendTranscriptEntry(conversationId, {
      type: 'custom',
      customType: 'turn_outcome',
      timestamp: new Date().toISOString(),
      data: {
        version: 1,
        outcomeId: 'out-1',
        runId,
        turnId: 'turn-1',
        status: 'partial',
        deliverables: [],
        changeSet: {
          changeSetId: 'cs-1',
          files: [{ path: 'web/src/a.tsx', status: 'modified' }, { path: 'web/src/b.tsx', status: 'modified' }],
          added: 42,
          removed: 10,
          diff: 'SECRET_DIFF_CONTENT',
          environment: 'workspace',
        },
        evidence: [
          { evidenceId: 'e1', kind: 'check', label: 'unit tests', status: 'passed', command: 'SECRET_CMD_1' },
          { evidenceId: 'e2', kind: 'check', label: 'lint', status: 'passed', command: 'SECRET_CMD_2' },
          { evidenceId: 'e3', kind: 'check', label: 'keyboard e2e check', status: 'failed', command: 'SECRET_CMD_3' },
        ],
        createdAt: new Date().toISOString(),
      },
    } as never);

    const snapshot = readSuggestionSnapshot(conversationId)!;
    const latestReply = snapshot.messages.at(-1)?.text ?? '';
    expect(latestReply.length).toBeLessThanOrEqual(1600);
    expect(latestReply).toContain('下一步建议');
    expect(latestReply).toContain('补充键盘导航的端到端测试');
    expect(snapshot.latestTurnOutcome).toEqual({
      status: 'partial',
      changedFileCount: 2,
      passedCheckCount: 2,
      failedChecks: ['keyboard e2e check'],
    });
    expect(JSON.stringify(snapshot)).not.toMatch(/SECRET_DIFF_CONTENT|SECRET_CMD_/);
  });

  it('regenerates from a delivered personal reply and discards the prediction made before it arrived', async () => {
    completed();
    let resolve!: (prompt: string) => void;
    generate.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    expect(service.get(conversationId, 'zh').status).toBe('pending');
    const text = '泉州明天晴天，最高28°C，最低22°C。';
    const delivery = TaskResultDeliverySchema.parse({ version: 1, deliveryId: 'reply:weather', taskId: 'weather',
      taskRunId: 'weather-run', taskTitle: '查询泉州明天天气', conversationId,
      originTranscriptId: getCurrentTranscriptId(conversationId), assignmentEpoch: 0, text, createdAt: Date.now(),
      outcome: { version: 1, outcomeId: 'weather-outcome', runId: 'weather-run', turnId: 'weather-turn',
        status: 'succeeded', summary: text, deliverables: [], evidence: [], createdAt: new Date().toISOString() } });
    appendTranscriptEntry(conversationId, { role: 'custom', customType: TASK_RESULT_DELIVERY_TYPE,
      content: text, details: delivery, display: true, timestamp: Date.now() });
    appendTranscriptEntry(conversationId, { role: 'custom', customType: 'internal_status_note',
      content: 'STATUS_SECRET', display: true });
    resolve('泉州明天天气查到了吗？');
    await vi.waitFor(() => expect(service.get(conversationId, 'zh').status).toBe('ready'));
    expect(generate).toHaveBeenCalledTimes(2);
    const snapshot = generate.mock.calls[1][0];
    expect(snapshot.messages.at(-1)).toEqual({ role: 'assistant', text });
    expect(JSON.stringify(snapshot)).not.toContain('STATUS_SECRET');
    expect(service.get(conversationId, 'zh').suggestion?.prompt).toBe('把第一阶段拆成可评审的任务');
  });

  it('drops a late prediction when a new input arrives and reclaims the cancelled slot', async () => {
    completed();
    let resolve!: (prompt: string) => void;
    generate.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    service.get(conversationId, 'zh');
    insertSessionInput({ conversationId, id: randomUUID(), clientMessageId: randomUUID(), requestedDelivery: 'next',
      effectiveDelivery: 'next', status: 'queued', content: '改一下范围', origin });
    service.changed(conversationId);
    resolve('旧方案的下一步');
    await Promise.resolve();
    await Promise.resolve();
    expect(service.get(conversationId, 'zh').status).toBe('none');
    expect(getSqliteDatabase().prepare('SELECT * FROM next_turn_suggestions').all()).toHaveLength(0);
  });

  it('separates locale and timezone caches, switches dynamic phases with zero extra inference, and bounds lazy replan', async () => {
    vi.useFakeTimers();
    const baseTime = Date.parse('2026-12-19T13:30:00+08:00');
    vi.setSystemTime(baseTime);
    completed();

    const planGenerator = vi.fn().mockResolvedValue({
      currentCandidates: [
        { prompt: '再模拟两个客户可能会问的尖锐问题', intent: 'challenge', kind: 'action', style: 'direct' },
      ],
      currentValidUntil: { atLocal: '2026-12-19T14:55' },
      futurePhases: [
        {
          start: { atLocal: '2026-12-19T16:00' },
          end: { atLocal: '2026-12-19T22:00' },
          reason: 'post_meeting_recap',
          prompt: '帮我整理刚才会议的纪要和待办',
          intent: 'plan',
          kind: 'action',
          style: 'direct',
        },
      ],
      afterSchedule: 'replan',
    });
    service.dispose();
    service = new NextTurnSuggestionService({
      getConfig: () => ConfigSchema.parse({}),
      emit,
      isAcceptingInput: () => false,
      generate: planGenerator,
      resolveModel: () => 'test/fast',
      timeoutMs: 30,
    });

    expect(service.get(conversationId, 'zh', 'Asia/Shanghai').status).toBe('pending');
    await vi.advanceTimersByTimeAsync(0);
    const phase0 = service.get(conversationId, 'zh', 'Asia/Shanghai');
    expect(phase0.status).toBe('ready');
    expect(phase0.suggestion?.prompt).toBe('再模拟两个客户可能会问的尖锐问题');
    expect(phase0.suggestion?.phaseIndex).toBe(0);
    expect(phase0.suggestion?.expiresAt).toBe(Date.parse('2026-12-19T14:55:00+08:00'));

    // Separate locale cache
    expect(service.get(conversationId, 'en', 'Asia/Shanghai').status).toBe('pending');
    await vi.advanceTimersByTimeAsync(0);
    expect(planGenerator).toHaveBeenCalledTimes(2);

    // Move into quiet gap (15:15): returns none + nextRefreshAt without any new LLM call
    vi.setSystemTime(Date.parse('2026-12-19T15:15:00+08:00'));
    expect(service.get(conversationId, 'zh', 'Asia/Shanghai')).toEqual({
      status: 'none',
      nextRefreshAt: Date.parse('2026-12-19T16:00:00+08:00'),
    });
    expect(planGenerator).toHaveBeenCalledTimes(2);

    // Move into Phase 1 (16:30): surfaces Phase 1 with zero extra LLM call and unique suggestionId
    vi.setSystemTime(Date.parse('2026-12-19T16:30:00+08:00'));
    const phase1 = service.get(conversationId, 'zh', 'Asia/Shanghai');
    expect(phase1.status).toBe('ready');
    expect(phase1.suggestion?.prompt).toBe('帮我整理刚才会议的纪要和待办');
    expect(phase1.suggestion?.phaseIndex).toBe(1);
    expect(phase1.suggestion?.phaseReason).toBe('post_meeting_recap');
    expect(phase1.suggestion?.id).not.toBe(phase0.suggestion?.id);
    expect(planGenerator).toHaveBeenCalledTimes(2);

    // Feedback on Phase 1 is accepted and records phase metadata
    expect(recordNextTurnSuggestionFeedback(conversationId, {
      suggestionId: phase1.suggestion!.id,
      impressionId: randomUUID(),
      event: 'shown',
    })).toBe(true);
    const fbRow = getSqliteDatabase().prepare(
      'SELECT phase_index, phase_reason FROM next_turn_suggestion_feedback WHERE suggestion_id = ?',
    ).get(phase1.suggestion!.id) as { phase_index: number; phase_reason: string };
    expect(fbRow).toEqual({ phase_index: 1, phase_reason: 'post_meeting_recap' });

    // Move past end of schedule (22:30): triggers bounded lazy replan #1 with previousPhases context
    vi.setSystemTime(Date.parse('2026-12-19T22:30:00+08:00'));
    planGenerator.mockResolvedValueOnce({
      currentCandidates: [
        { prompt: '回顾一下今天的客户会议结论', intent: 'deepen', kind: 'action', style: 'direct' },
      ],
      currentValidUntil: { afterMinutes: 60 },
      futurePhases: [],
      afterSchedule: 'replan',
    });
    expect(service.get(conversationId, 'zh', 'Asia/Shanghai').status).toBe('pending');
    await vi.advanceTimersByTimeAsync(0);
    expect(planGenerator).toHaveBeenCalledTimes(3);
    expect(planGenerator.mock.calls[2][0].replanEpoch).toBe(1);
    expect(planGenerator.mock.calls[2][0].previousPhases).toHaveLength(2);
    expect(service.get(conversationId, 'zh', 'Asia/Shanghai').suggestion?.prompt).toBe('回顾一下今天的客户会议结论');

    // Replan #2 after 65m
    vi.setSystemTime(Date.parse('2026-12-19T23:35:00+08:00'));
    planGenerator.mockResolvedValueOnce({
      currentCandidates: [
        { prompt: '整理明天的跟进计划', intent: 'plan', kind: 'action', style: 'direct' },
      ],
      currentValidUntil: { afterMinutes: 60 },
      futurePhases: [],
      afterSchedule: 'replan',
    });
    expect(service.get(conversationId, 'zh', 'Asia/Shanghai').status).toBe('pending');
    await vi.advanceTimersByTimeAsync(0);
    expect(planGenerator).toHaveBeenCalledTimes(4);
    expect(planGenerator.mock.calls[3][0].replanEpoch).toBe(2);

    // Past replan #2: capped at MAX_REPLAN_COUNT (2), returns none without further inference
    vi.setSystemTime(Date.parse('2026-12-20T01:00:00+08:00'));
    expect(service.get(conversationId, 'zh', 'Asia/Shanghai')).toEqual({ status: 'none' });
    expect(planGenerator).toHaveBeenCalledTimes(4);
  });

  it('inherits remembered timezone when a client omits tz or after >15m idle before a new live turn', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2026-12-19T13:00:00Z'));
    completed();

    expect(service.get(conversationId, 'zh', 'America/New_York').status).toBe('pending');
    await vi.advanceTimersByTimeAsync(0);
    expect(generate).toHaveBeenCalledTimes(1);
    expect(generate.mock.calls[0][0].timezone).toBe('America/New_York');

    // Legacy client omitting `tz` hits the America/New_York cache instead of thrashing back to gateway default tz.
    expect(service.get(conversationId, 'zh').status).toBe('ready');
    expect(generate).toHaveBeenCalledTimes(1);

    // 25 minutes later, user sends a new turn: live prediction still keeps America/New_York.
    vi.advanceTimersByTime(25 * 60_000);
    const nextRun = completed();
    service.completed(conversationId, nextRun, Date.now());
    await vi.advanceTimersByTimeAsync(0);
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[1][0].timezone).toBe('America/New_York');
  });

  it('does not send tool output, thinking or audit rows to the predictor', () => {
    completed();
    appendTranscriptEntry(conversationId, { kind: 'context', text: 'AUDIT_SECRET' });
    appendTranscriptEntry(conversationId, { role: 'toolResult', content: [{ type: 'text', text: 'TOOL_SECRET' }] } as never);
    appendTranscriptEntry(conversationId, { role: 'assistant', content: [{ type: 'thinking', thinking: 'THINKING_SECRET' }, { type: 'text', text: '结果完成' }] } as never);
    const snapshot = readSuggestionSnapshot(conversationId);
    expect(JSON.stringify(snapshot)).not.toMatch(/AUDIT_SECRET|TOOL_SECRET|THINKING_SECRET/);
    expect(snapshot?.messages.at(-1)?.text).toBe('结果完成');
  });

  it('deduplicates local feedback, permits submitted after acceptance, and cascades deletion', async () => {
    completed();
    service.get(conversationId, 'zh');
    await vi.waitFor(() => expect(service.get(conversationId, 'zh').status).toBe('ready'));
    const suggestionId = service.get(conversationId, 'zh').suggestion!.id;
    const impressionId = randomUUID();
    expect(recordNextTurnSuggestionFeedback(conversationId, { suggestionId, impressionId, event: 'accepted' })).toBe(true);
    expect(recordNextTurnSuggestionFeedback(conversationId, { suggestionId, impressionId, event: 'accepted' })).toBe(true);
    expect(getSqliteDatabase().prepare('SELECT * FROM next_turn_suggestion_feedback').all()).toHaveLength(1);
    expect(recordNextTurnSuggestionFeedback(randomUUID(), { suggestionId, impressionId, event: 'submitted' })).toBe(false);
    deleteSessionRecord(conversationId);
    expect(getSqliteDatabase().prepare('SELECT * FROM next_turn_suggestions').all()).toHaveLength(0);
    expect(getSqliteDatabase().prepare('SELECT * FROM next_turn_suggestion_feedback').all()).toHaveLength(0);
  });

  it.each(['nonsense', '{"prompt":null}', '{"prompt":"/publish"}', '{"prompt":"https://evil.test"}', '{"prompt":"a\\nb"}', '{"prompt":"<script>bad</script>"}'])('rejects unusable model output %s', raw => {
    expect(parseSuggestionOutput(raw)).toBeNull();
  });
});
