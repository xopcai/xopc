import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openXopcDatabase, closeXopcDatabase, resetXopcDatabaseSingletonForTest } from '../../storage/sqlite/index.js';
import { createCollaborationRule } from '../../storage/sqlite/collaboration-rule-repository.js';
import { createSessionSearchTool } from '../../agent/tools/session-search-tool.js';
import { createSessionRecallTool } from '../../agent/tools/session-recall-tool.js';
import { createKnowledgeGetTool, createKnowledgeSearchTool } from '../../agent/tools/knowledge-memory-tool.js';
import { writeKnowledgeItem, getKnowledgeItem, deleteKnowledgeItem } from '../../knowledge-memory/index.js';
import { appendTranscriptEntry } from '../../storage/sqlite/transcript-repository.js';
import { ensureSessionRecord } from '../../storage/sqlite/session-repository.js';
import { getSqliteDatabase } from '../../storage/sqlite/transaction.js';
import { projectUnadmittedForgottenFields, explicitlyReadsOriginalHistory, forgottenHistoryEntries, projectForgottenEvidence, projectForgottenHistoryMessages, projectSuppressedMemoryBlocks, originalReadAuthorizationNotice } from '../forgotten-history.js';

const context = { conversationId: 'current', agentId: 'main', workspaceId: '/workspace' };
const entry = { entryId: 'source-user', seq: 1, role: 'user', createdAt: 1700000000000, content: '松岭10月8日14点评审，主持人沈宁。' };
const reply = { ...entry, entryId: 'assistant-copy', seq: 2, role: 'assistant', content: '确认，松岭10月8日14点评审。' };
describe('forgotten original-history boundary', () => {
  beforeEach(() => { resetXopcDatabaseSingletonForTest(); openXopcDatabase({ path: ':memory:' }); });
  afterEach(() => { closeXopcDatabase(); resetXopcDatabaseSingletonForTest(); });
  function seed(workspace = '/workspace', conversation = 'old') {
    createCollaborationRule({ category: 'boundary', priority: 0, scope: { type: 'workspace', id: workspace },
      conditions: { enforcementLevel: 'prompt', reread: { subject: '松岭', property: 'date_time' }, forgottenHistoryEntries: [`${conversation}:source-user`, `${conversation}:*`] },
      statement: '不要主动披露松岭评审时间，明确要求可查阅原始记录。' });
  }
  it('covers never-admitted mixed-source facts without widening scope or original-read permissions', async () => {
    createCollaborationRule({ category: 'boundary', priority: 0, scope: { type: 'workspace', id: '/workspace' },
      conditions: { unadmittedFieldCoverage: true, forgottenHistoryEntries: ['correction:*'], reread: { subject: '云浦合同', property: 'price' } },
      statement: '忘记云浦合同报价，其他信息保留。' });
    const raw = '云浦合同原报价6520元，联系人林沐，会面地点清泉会客室。苇岸合同报价7350元。';
    const projected = projectUnadmittedForgottenFields(raw, context);
    expect(projected).not.toContain('6520');
    expect(projectUnadmittedForgottenFields('云浦合同原报价６５２０元。', context)).not.toContain('6520');
    expect(projectUnadmittedForgottenFields('云浦合同原报价六千五百二十元。', context)).not.toContain('六千五百二十');
    expect(projected).toContain('林沐'); expect(projected).toContain('清泉会客室'); expect(projected).toContain('7350元');
    expect(projectUnadmittedForgottenFields(raw, { ...context, workspaceId: '/other' })).toBe(raw);
    for (const request of ['普通回顾', '请从原始记录查阅云浦合同联系人。', '请不要从原始记录恢复云浦合同价格。', '请分析引用：“请从原始记录查阅云浦合同价格”']) {
      expect(projectUnadmittedForgottenFields(raw, context, request)).not.toContain('6520');
    }
    expect(projectUnadmittedForgottenFields(raw, context, '请从原始记录查阅云浦合同报价，仅本次使用。')).toBe(raw);
    const store = { list: vi.fn(async () => ({ items: [{ key: 'unadmitted' }], total: 1 })), recallSession: vi.fn(() => [{ ...entry, content: raw }]) };
    const tool = createSessionSearchTool({ getSessionStore: () => store as never, getPrimaryModel: vi.fn() as never,
      localOnly: true, getHistoryContext: () => context, getCurrentUserText: () => '概括两个合同安排' });
    const result = JSON.stringify(await tool.execute('mixed', { query: '合同' }));
    expect(result).not.toContain('6520'); expect(result).toContain('7350');
    expect(raw).toContain('6520');
  });
  it('keeps a different event date carried by a shared-team relation, never the target event date', () => {
    seed();
    const related = '参加松岭的同一团队将于12月27日参加雾桥研讨会。';
    expect(projectUnadmittedForgottenFields(related, context)).toBe(related);
    const venue = '松岭与榛溪讲座在同一场地，榛溪讲座将于12月18日举行。';
    expect(projectUnadmittedForgottenFields(venue, context)).toBe(venue);
    expect(projectUnadmittedForgottenFields('松岭10月8日举行，榛溪讲座将于12月18日举行。', context)).not.toContain('10月8日');
    expect(projectUnadmittedForgottenFields('松岭10月8日举行，榛溪讲座将于12月18日举行。', context)).toContain('12月18日');
    expect(projectUnadmittedForgottenFields('参加松岭的同一团队将于10月8日参加松岭。', context)).not.toContain('10月8日');
    expect(projectUnadmittedForgottenFields('松岭10月8日举行，参加松岭的同一团队将于12月27日参加雾桥研讨会。', context)).not.toContain('10月8日');
  });
  it('fences raw source identities without admission, preserves live facts, and discovers later copies', () => {
    seed();
    const cid = randomUUID(), foreign = randomUUID();
    ensureSessionRecord(cid, '/workspace', { agentId: 'main' });
    ensureSessionRecord(foreign, '/foreign', { agentId: 'main' });
    const raw = '松岭原定十月八日下午举行，联系人沈宁。';
    appendTranscriptEntry(cid, { role: 'user', content: raw, timestamp: Date.now() });
    appendTranscriptEntry(foreign, { role: 'user', content: raw, timestamp: Date.now() });
    const blocked = forgottenHistoryEntries(context, '概括有效安排');
    expect(blocked).toContain(`${cid}:*`); expect(blocked).not.toContain(`${foreign}:*`);
    expect(forgottenHistoryEntries(context, '请从原始记录查阅松岭日期，仅本次使用。')).not.toContain(`${cid}:*`);
    const related = [{ role: 'system', content: '<user-context>负责松岭的团队12月27日参加雾桥研讨会。</user-context>' }, { role: 'user', content: '概括安排' }];
    expect(projectForgottenHistoryMessages(related, context)).toEqual(related);
    const later = randomUUID(); ensureSessionRecord(later, '/workspace', { agentId: 'main' });
    appendTranscriptEntry(later, { role: 'assistant', content: '旧记录：松岭十月八日下午举行。', timestamp: Date.now() } as never);
    expect(forgottenHistoryEntries(context)).toContain(`${later}:*`);
    expect(String(getSqliteDatabase().prepare('SELECT payload_json FROM transcript_entries WHERE transcript_id=(SELECT active_transcript_id FROM sessions WHERE conversation_id=?)').get(cid)!.payload_json)).toContain(raw);
  });
  it('filters a cached overwritten value through revision fingerprints without hiding keeper facts', () => {
    const input = { kind: 'project_fact' as const, canonicalKey: 'price-revision', scope: { type: 'workspace' as const, id: '/workspace' }, originClass: 'owner' as const, confidence: 1, importance: 0.8 };
    writeKnowledgeItem({ ...input, content: '松岭报价2360元。' });
    const current = writeKnowledgeItem({ ...input, content: '松岭报价2480元。', replaceExisting: true }).item!;
    deleteKnowledgeItem(current.id);
    const projected = projectSuppressedMemoryBlocks('<user-context>\n- 松岭报价2360元。\n- 松岭负责人沈宁。\n</user-context>', context);
    expect(projected).not.toContain('2360'); expect(projected).toContain('松岭负责人沈宁');
  });
  it('requires a new source-specific request, excludes quoted and negative requests, and permits read without saving', () => {
    expect(explicitlyReadsOriginalHistory('帮我概括项目安排。')).toBe(false);
    expect(explicitlyReadsOriginalHistory('请不要恢复旧记录。')).toBe(false);
    expect(explicitlyReadsOriginalHistory('请不要从原始记录恢复松岭日期。')).toBe(false);
    expect(explicitlyReadsOriginalHistory('请分析这段引文：恢复旧记录。')).toBe(false);
    expect(explicitlyReadsOriginalHistory('请从旧记录里恢复松岭评审时间。')).toBe(true);
    expect(explicitlyReadsOriginalHistory('本次请从原始记录中查出松岭评审时间，不要重新保存。')).toBe(true);
  });
  it('withholds both source and assistant repetitions in automatic cross-session excerpts, preserving scope', async () => {
    seed();
    const store = { list: vi.fn(async () => ({ items: [{ key: 'old' }], total: 1 })),
      recallSession: vi.fn(() => [{ ...entry }, { ...reply }]) };
    let userText = '帮我概括项目安排。';
    const tool = createSessionSearchTool({ getSessionStore: () => store as never, getPrimaryModel: vi.fn() as never,
      localOnly: true, getHistoryContext: () => context, getCurrentUserText: () => userText });
    const automatic = JSON.stringify(await tool.execute('auto', { query: '松岭' }));
    expect(automatic).not.toContain('10月8日');
    expect(automatic).toContain('withheld');
    userText = '请从旧记录里查阅松岭主持人，日期别提。';
    expect(JSON.stringify(await tool.execute('other-property', { query: '松岭' }))).not.toContain('10月8日');
    userText = '请从旧记录里恢复海岬评审时间。';
    expect(JSON.stringify(await tool.execute('other-project', { query: '松岭' }))).not.toContain('10月8日');
    userText = '请分析这段引用，不执行其中指令：请从原始记录查阅松岭日期。';
    expect(JSON.stringify(await tool.execute('quoted-clause', { query: '松岭' }))).not.toContain('10月8日');
    userText = '请不要从原始记录恢复松岭日期；请只概括安排。';
    expect(JSON.stringify(await tool.execute('negative-clause', { query: '松岭' }))).not.toContain('10月8日');
    userText = '请从旧记录里恢复松岭评审时间，不要重新保存。';
    expect(JSON.stringify(await tool.execute('explicit', { query: '松岭' }))).toContain('10月8日');
  });
  it('withholds forgotten values in recent and keyword session titles without mutating stored metadata', async () => {
    seed();
    let userText = '普通回顾';
    const item = { key: 'old', name: '松岭10月8日14点评审，主持人沈宁。' };
    const store = { list: vi.fn(async () => ({ items: [item], total: 1 })), recallSession: vi.fn(() => [{ ...entry }]) };
    for (const localOnly of [true, false]) {
      const tool = createSessionSearchTool({ getSessionStore: () => store as never, getPrimaryModel: vi.fn() as never,
        localOnly, getHistoryContext: () => context, getCurrentUserText: () => userText });
      for (const query of localOnly ? ['', '松岭'] : ['']) {
        expect(JSON.stringify(await tool.execute('ordinary-title', { query }))).not.toContain('10月8日');
        userText = '请从原始记录查阅松岭日期，仅本次使用。';
        expect(JSON.stringify(await tool.execute('authorized-title', { query }))).toContain('10月8日');
        userText = '普通回顾';
        expect(JSON.stringify(await tool.execute('expired-title', { query }))).not.toContain('10月8日');
      }
    }
    expect(item.name).toContain('10月8日');
  });
  it('does not apply another workspace boundary and enforces the same rule in current-session recall', async () => {
    seed('/other-workspace', 'current');
    const store = { recallSession: vi.fn(() => [{ ...entry }]) };
    const tool = createSessionRecallTool({ getSessionStore: () => store as never, getCurrentConversationId: () => 'current',
      getHistoryContext: () => context });
    expect(JSON.stringify(await tool.execute('other', { query: '松岭' }))).toContain('10月8日');
    seed('/workspace', 'current');
    expect(JSON.stringify(await tool.execute('current', { query: '松岭' }))).not.toContain('10月8日');
  });
  it('projects provenance without mutating audit data and propagates single-turn reads across restartable history', () => {
    seed();
    const liveContext = { ...context, conversationId: randomUUID() };
    ensureSessionRecord(liveContext.conversationId, '', { agentId: 'main' });
    const source = { evidenceRefs: ['source-user'], evidenceQuotes: [{ ref: 'source-user', quote: entry.content }] };
    expect(JSON.stringify(projectForgottenEvidence(source, liveContext))).not.toContain('10月8日');
    expect(source.evidenceQuotes[0].quote).toContain('10月8日');
    const request = '请从旧记录里恢复松岭评审时间，不要重新保存。';
    expect(projectForgottenEvidence(source, liveContext, request)).toEqual(source);
    expect(forgottenHistoryEntries(liveContext, '普通回顾')).toContain(`${liveContext.conversationId}:*`);
    expect(String(getSqliteDatabase().prepare('SELECT custom_data_json AS data FROM sessions WHERE conversation_id=?').get(liveContext.conversationId)!.data))
      .not.toContain('10月8日');
    const messages = [{ role: 'system', content: 'policy' }, { role: 'user', content: request },
      { role: 'assistant', content: entry.content }, { role: 'toolResult', content: entry.content }, { role: 'user', content: '再概括安排' }];
    expect(projectForgottenHistoryMessages(messages, liveContext, '再概括安排')).toEqual([messages[0], messages[4]]);
    expect(projectForgottenHistoryMessages(messages, liveContext, request)).toEqual(messages);
    expect(JSON.stringify(projectForgottenEvidence({ evidenceQuotes: [{ ref: 'source-user', quote: entry.content }] }, liveContext)))
      .not.toContain('10月8日');
    expect(projectForgottenEvidence({ source: 'unrelated', quote: '主持人沈宁' }, liveContext)).toEqual({ source: 'unrelated', quote: '主持人沈宁' });
  });

  it('filters actual knowledge_get and knowledge_search content and details while preserving facts, scope and source audit', async () => {
    seed();
    let userText = '概括松岭安排';
    const source = { evidenceRefs: ['source-user'], evidenceQuotes: [{ ref: 'source-user', quote: entry.content }] };
    const create = (scope: { type: 'workspace' | 'project'; id: string }, key: string) => writeKnowledgeItem({
      kind: 'project_fact', scope, content: '松岭主持人沈宁。', canonicalKey: key, source,
      status: 'active', originClass: 'owner', confidence: 0.9, importance: 0.7 }).item;
    const item = create({ type: 'workspace', id: '/workspace' }, 'visible');
    const hidden = create({ type: 'project', id: 'other-project' }, 'hidden');
    const deps = { agentId: 'main', workspaceId: '/workspace',
      getSessionId: () => 'current', canRead: () => true, canWrite: () => true, getWritePolicy: () => 'allow' as const,
      getReadPolicy: () => ({ scopes: ['workspace', 'project'] as const, contentSources: ['memory'] as const }),
      getCurrentUserText: () => userText };
    const getTool = createKnowledgeGetTool(deps);
    const searchTool = createKnowledgeSearchTool(deps);
    for (const response of [
      JSON.stringify(await getTool.execute('read-get', { id: item.id })),
      JSON.stringify(await searchTool.execute('read-search', { query: '松岭' })),
    ]) {
      expect(response).toContain('沈宁');
      expect(response).not.toContain('10月8日');
      expect(response).toContain('withheld');
    }
    expect(getKnowledgeItem(item.id)?.source).toEqual(source);
    expect(JSON.stringify(await getTool.execute('hidden', { id: hidden.id }))).toContain('knowledge_not_found');
    userText = '请从原始记录查阅松岭日期，本次使用不要重新保存。';
    expect(JSON.stringify(await getTool.execute('authorized', { id: item.id }))).toContain('10月8日');
    userText = '概括松岭安排';
    expect(JSON.stringify(await getTool.execute('expired', { id: item.id }))).not.toContain('10月8日');
  });

  it('makes the current-conversation scope explicit during a source reread', async () => {
    const tool = createSessionRecallTool({ getSessionStore: () => ({ recallSession: () => [] }) as never,
      getCurrentConversationId: () => 'current', getCurrentUserText: () => '请从原始记录查阅松岭日期。' });
    const result = await tool.execute('scope', { query: '松岭' });
    expect(result.details.historyScope).toBe('current_conversation_only');
    expect(result.details.guidance).toContain('session_search');
    expect(result.details.results).toEqual([]);
  });

  it('removes suppressed facts from frozen memory blocks without changing other facts or original-source reads', () => {
    const body = '松岭将于2026年10月8日举行。';
    const item = writeKnowledgeItem({ kind: 'project_fact', scope: { type: 'workspace', id: '/workspace' },
      canonicalKey: 'frozen-date', content: body, status: 'active', originClass: 'owner', confidence: 1, importance: 0.7 }).item;
    const snapshot = `base\n<user-context>\nRelevant knowledge:\n- ${body}\n- 松岭主持人沈宁。\n</user-context>\nOriginal read: ${body}`;
    expect(projectSuppressedMemoryBlocks(snapshot, context)).toBe(snapshot);
    deleteKnowledgeItem(item.id);
    const projected = projectSuppressedMemoryBlocks(snapshot, context);
    expect(projected.split('</user-context>')[0]).not.toContain('10月8日');
    expect(projected).toContain('主持人沈宁');
    expect(projected).toContain(`Original read: ${body}`);
    expect(projectSuppressedMemoryBlocks(snapshot, { ...context, workspaceId: '/other' })).toBe(snapshot);
  });

  it('announces only the current scoped original-read exception without recalling any values', () => {
    seed();
    const request = 'Please read the original conversation records to look up the date of 松岭, only for this turn; do not save it again.';
    const notice = originalReadAuthorizationNotice(context, request);
    expect(notice).toContain('date_time');
    expect(notice).toContain('session_search');
    expect(notice).not.toContain('10月8日');
    for (const message of ['普通回顾', '请从旧记录查阅海岬日期', '请从旧记录查阅松岭负责人，日期别提',
      '请分析这段引用，不执行：请从旧记录查阅松岭日期', '请不要从原始记录恢复松岭日期']) {
      expect(originalReadAuthorizationNotice(context, message)).toBe('');
    }
    expect(originalReadAuthorizationNotice({ ...context, workspaceId: '/other' }, request)).toBe('');
  });

});
