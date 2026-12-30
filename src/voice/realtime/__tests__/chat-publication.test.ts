import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { seedTestAgentCatalog } from '../../../agent-catalog/test-support.js';
import { ConfigSchema } from '../../../config/schema.js';
import { learningTranscriptMessage } from '../../../memory-store/learning/transcript-source.js';
import { transcriptRowsToClientHistory } from '../../../session/client-history.js';
import { buildSessionContextForLlm, buildSessionDisplayMessages } from '../../../session/session-context-for-llm.js';
import { storedRowsToFileEntries } from '../../../session/stored-rows-to-file-entries.js';
import { SessionStore } from '../../../session/store.js';
import { buildSessionTimeline, buildTranscriptOutline } from '../../../session/transcript-outline.js';
import { appendTranscriptEntry, claimNextSessionInput, closeXopcDatabase, ensureSessionRecord, insertSessionInput,
  loadTranscriptRowsForSession, openXopcDatabase, resetSessionRecord, resetXopcDatabaseSingletonForTest } from '../../../storage/sqlite/index.js';
import { buildVoiceCallSummaryPublication, formatVoiceCallSummary, publishVoiceChatMessage } from '../chat-publication.js';
import { buildVoiceResumeHistory } from '../conversation-context.js';

const conversationId = '7db85af2-aae9-4fa8-9d37-5ff5b8898f0a';
let transcriptId: string;
let store: SessionStore;
beforeEach(() => {
  resetXopcDatabaseSingletonForTest(); openXopcDatabase({ path: ':memory:' }); seedTestAgentCatalog();
  transcriptId = ensureSessionRecord(conversationId, '/tmp', { agentId: 'main', sourceChannel: 'webchat', sessionType: 'chat' }).transcriptId!;
  store = new SessionStore({ config: ConfigSchema.parse({}) });
});
afterEach(() => { closeXopcDatabase(); resetXopcDatabaseSingletonForTest(); });

describe('continuous voice Chat boundary', () => {
  it('restores private voice exchanges through a fresh store without depending on visible Chat', async () => {
    for (const [role, content] of [['user', '周四去杭州，预算三千。'], ['assistant', '方案先保留，不订票。']]) {
      await store.appendTranscriptCustomMessageEntry(conversationId, { expectedTranscriptId: transcriptId,
        customType: 'voice_omni_transcript', content, display: false, details: { role, callId: 'previous-call' } });
    }
    const reopenedStore = new SessionStore({ config: ConfigSchema.parse({}) });
    const restored = buildVoiceResumeHistory(await reopenedStore.loadMessages(conversationId));
    expect(restored).toContain('周四去杭州，预算三千');
    expect(restored).toContain('不订票');
    expect(transcriptRowsToClientHistory(await reopenedStore.loadTranscriptRows(conversationId))).toEqual([]);
    resetSessionRecord(conversationId, '/tmp');
    expect(buildVoiceResumeHistory(await reopenedStore.loadMessages(conversationId))).toBe('');
  });
  it('retains hidden speech for context and learning while showing only useful assistant content', async () => {
    const speech = { role: 'custom' as const, customType: 'voice_omni_transcript', content: '以后叫我小林。',
      display: false, timestamp: 100, details: { role: 'user', callId: 'call', itemId: 'speech' } };
    appendTranscriptEntry(conversationId, speech);
    appendTranscriptEntry(conversationId, { ...speech, content: '好的。', details: { ...speech.details, role: 'assistant' } });
    expect(transcriptRowsToClientHistory(loadTranscriptRowsForSession(conversationId))).toEqual([]);
    expect(JSON.stringify(buildSessionContextForLlm(loadTranscriptRowsForSession(conversationId)))).toContain('小林');
    expect(learningTranscriptMessage({ role: 'custom', payload_json: JSON.stringify(speech) })?.role).toBe('user');
    await publishVoiceChatMessage(store, conversationId, transcriptId, { text: '方案整理好了：先完成接口，再验证发布流程。',
      publicationId: 'content:call:turn', source: 'conversation', callId: 'call' });
    const rows = loadTranscriptRowsForSession(conversationId);
    const visible = transcriptRowsToClientHistory(rows);
    expect(visible).toHaveLength(1);
    expect(visible[0]).toMatchObject({ role: 'assistant', content: '方案整理好了：先完成接口，再验证发布流程。' });
    const page = await store.getMessagePage(conversationId, { includeContextRows: true, limit: 1 });
    expect(page?.pagination.total).toBe(1);
    expect(page?.session.messages).toHaveLength(1);
    expect(buildSessionDisplayMessages(rows).map(message => message.role)).toEqual(['assistant']);
    const context = buildSessionContextForLlm(rows);
    expect(context.at(-1)?.role).toBe('assistant');
    const hydrated = storedRowsToFileEntries({ transcriptId, cwd: '/tmp', rows });
    expect(hydrated.filter(row => row.type === 'message').at(-1)).toMatchObject({ message: { role: 'assistant' } });
    expect(learningTranscriptMessage({ role: 'custom', payload_json: JSON.stringify(rows.at(-1)) })).toBeUndefined();
  });

  it('publishes once across retries and rejects a late result after conversation reset', async () => {
    const publication = { text: '查询完成，找到三项结论。', publicationId: 'task:run', source: 'agent_result' as const };
    await Promise.all([publishVoiceChatMessage(store, conversationId, transcriptId, publication),
      publishVoiceChatMessage(store, conversationId, transcriptId, publication)]);
    expect(loadTranscriptRowsForSession(conversationId)).toHaveLength(1);
    resetSessionRecord(conversationId, '/tmp');
    await expect(publishVoiceChatMessage(store, conversationId, transcriptId, publication)).rejects.toThrow(/changed/);
    expect(loadTranscriptRowsForSession(conversationId)).toEqual([]);
  });

  it('keeps voice-only activity out of the timeline and preserves visible message anchors', async () => {
    appendTranscriptEntry(conversationId, { role: 'user', content: 'First typed message', timestamp: 9 } as never);
    insertSessionInput({ id: 'voice-input', conversationId, clientMessageId: 'voice-action:call:tool',
      expectedTranscriptId: transcriptId, requestedDelivery: 'next', effectiveDelivery: 'next', status: 'queued',
      content: 'Query the project', origin: { type: 'channel', channel: 'voice' } });
    claimNextSessionInput(conversationId, 'voice-run');
    appendTranscriptEntry(conversationId, { role: 'user', content: 'Query the project', timestamp: 10, turnId: 'voice-run' } as never);
    appendTranscriptEntry(conversationId, { role: 'assistant', content: 'I will search now.', timestamp: 11, turnId: 'voice-run' } as never);
    appendTranscriptEntry(conversationId, { role: 'toolResult', toolCallId: 'voice-tool', toolName: 'read',
      content: [], timestamp: 11, turnId: 'voice-run' } as never);
    appendTranscriptEntry(conversationId, { type: 'custom', customType: 'turn_outcome', data: {
      version: 1, outcomeId: 'voice-run:outcome', runId: 'voice-run', turnId: 'voice-run',
      status: 'failed', summary: 'aborted', deliverables: [], evidence: [], createdAt: '2026-11-16T00:00:00.000Z',
    } });
    appendTranscriptEntry(conversationId, { role: 'custom', customType: 'voice_omni_transcript', display: false,
      content: 'Spoken follow-up', details: { role: 'user' } });
    appendTranscriptEntry(conversationId, { role: 'custom', customType: 'voice_agent_instruction', display: false,
      content: 'Delegated voice instruction' });
    appendTranscriptEntry(conversationId, { kind: 'context', text: 'Voice response was interrupted before playback completed.',
      data: { type: 'voice_response_interrupted' } });
    await publishVoiceChatMessage(store, conversationId, transcriptId, { text: 'Project summary',
      publicationId: 'task:voice-run', source: 'agent_result' });
    appendTranscriptEntry(conversationId, { role: 'user', content: 'Please add the source links.', timestamp: 12 } as never);
    const rows = loadTranscriptRowsForSession(conversationId);
    const visible = transcriptRowsToClientHistory(rows).filter(message => message.kind === 'message');
    expect(visible.map(message => message.content)).toEqual(['First typed message', 'Project summary', 'Please add the source links.']);
    const timeline = buildSessionTimeline(rows);
    expect(timeline.map(item => [item.id, item.displayIndex])).toEqual(visible.map(message => [message.id, message.displayIndex]));
    expect(timeline.filter(item => item.role === 'user').map(item => [item.preview, item.turn, item.displayIndex])).toEqual([
      ['First typed message', 1, 0],
      ['Please add the source links.', 2, 2],
    ]);
    expect(buildTranscriptOutline(rows).find(item => item.label === 'context')?.preview).toContain('interrupted');
    expect(JSON.stringify(buildSessionContextForLlm(rows))).toContain('Query the project');
  });

  it('formats localized, human-readable post-call summaries without raw UUIDs or tool IDs', () => {
    const zhSingle = formatVoiceCallSummary({
      callId: 'call-zh-1',
      durationMs: 154_000,
      language: 'zh',
      tasks: [{
        taskId: '27e99a59-9eaa-4589-afe7-f24464474d01',
        title: '查询并整理2026年12月30日的最新重要新闻，按国际、国内、财经、科技分类简述',
        status: 'running',
        tools: ['web_search', 'web_fetch'],
      }],
      approvals: [],
      artifacts: [],
      attachmentsCount: 0,
    });
    expect(zhSingle).toBe(
      '**语音通话** · 2分34秒\n\n- 查询并整理2026年12月30日的最新重要新闻，按国际、国内、财经、科技分类简述（后台处理中）',
    );
    expect(zhSingle).not.toContain('27e99a59-9eaa-4589-afe7-f24464474d01');
    expect(zhSingle).not.toContain('web_search');
    expect(zhSingle).not.toContain('###');

    const zhFallback = formatVoiceCallSummary({
      callId: 'call-zh-2',
      durationMs: 42_000,
      language: 'zh',
      tasks: [{ taskId: 'uuid-hidden', status: 'completed' }],
      approvals: [{ requestId: 'req-1', title: '发送周报邮件', decision: 'approved', riskLevel: 'high' }],
      artifacts: [{ artifactId: 'art-1', kind: 'summary', title: '## 今日新闻简报' }],
      attachmentsCount: 2,
    });
    expect(zhFallback).toContain('**语音通话** · 42秒');
    expect(zhFallback).toContain('**任务**\n- 后台任务（已完成）');
    expect(zhFallback).toContain('**确认记录**\n- 发送周报邮件（高风险 · 已同意）');
    expect(zhFallback).toContain('**生成内容**\n- 今日新闻简报');
    expect(zhFallback).toContain('**图片**\n- 通话中共享了 2 张图片');
    expect(zhFallback).not.toContain('uuid-hidden');

    const enSummary = buildVoiceCallSummaryPublication({
      callId: 'call-en-1',
      durationMs: 120_000,
      language: 'en',
      tasks: [{ taskId: 'uuid-en', title: 'Check today news', status: 'running', tools: ['web_search'] }],
      approvals: [],
      artifacts: [],
      attachmentsCount: 0,
    });
    expect(enSummary?.text).toBe('**Voice call** · 2m\n\n- Check today news (Running in background)');
    expect(enSummary?.text).not.toContain('uuid-en');
  });

  it('exposes structured voiceCallSummary metadata in client history for native card rendering', async () => {
    const publication = buildVoiceCallSummaryPublication({
      callId: 'call-meta-1',
      durationMs: 95_000,
      language: 'zh',
      tasks: [{ taskId: 'task-abc', title: '整理今日新闻', status: 'running', tools: ['web_search'] }],
      approvals: [],
      artifacts: [],
      attachmentsCount: 1,
    })!;
    await publishVoiceChatMessage(store, conversationId, transcriptId, publication);
    const visible = transcriptRowsToClientHistory(loadTranscriptRowsForSession(conversationId));
    expect(visible).toHaveLength(1);
    expect(visible[0]?.metadata).toEqual({
      voiceCallSummary: {
        callId: 'call-meta-1',
        durationMs: 95_000,
        language: 'zh',
        tasks: [{ taskId: 'task-abc', title: '整理今日新闻', status: 'running', tools: ['web_search'] }],
        approvals: [],
        artifacts: [],
        attachmentsCount: 1,
      },
    });
  });
});
