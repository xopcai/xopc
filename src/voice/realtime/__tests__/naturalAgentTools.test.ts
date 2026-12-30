import { describe, expect, it, vi } from 'vitest';

import { NaturalAgentTools } from '../naturalAgentTools.js';
import type { VoiceAgentEvent } from '../agentBroker.js';

function setup() {
  const events: VoiceAgentEvent[] = [];
  let wake: (() => void) | undefined;
  const broker = {
    delegate: vi.fn(async (input: { signal: AbortSignal }) => ({ taskId: 'task-1', runId: 'run-1',
      events: (async function* () {
        while (!input.signal.aborted) {
          if (events.length) { yield events.shift()!; continue; }
          await new Promise<void>(resolve => { wake = resolve; input.signal.addEventListener('abort', resolve.bind(null, undefined), { once: true }); });
        }
      })(),
    })),
    cancel: vi.fn(async () => true),
  };
  const send = vi.fn(); const output = vi.fn(); const result = vi.fn();
  const bridge = new NaturalAgentTools({ broker, conversationId: 'chat', transcriptId: 'transcript', callId: 'call', send, output, result });
  return { bridge, broker, send, output, result, emit(event: VoiceAgentEvent) { events.push(event); wake?.(); } };
}
const execute = { id: 'tool-1', name: 'agent_execute', arguments: JSON.stringify({ task: '查询今天的日程，不要修改。' }), responseId: 'response-1' };

describe('natural voice Agent actions', () => {
  it('shares selected assistant content once without executing it or speaking another receipt', async () => {
    const test = setup();
    const publish = vi.fn(async () => {});
    const bridge = new NaturalAgentTools({ broker: test.broker, conversationId: 'chat', transcriptId: 'transcript', callId: 'call',
      send: test.send, output: test.output, result: test.result, publish, hasSpokenResponse: () => true });
    const call = { id: 'publish-1', name: 'chat_publish', responseId: 'response-1', turnId: 'turn-1',
      arguments: JSON.stringify({ text: '先检查接口，再检查发布流程。' }) };
    await Promise.all([bridge.handle(call), bridge.handle(call)]);
    expect(publish).toHaveBeenCalledOnce();
    expect(publish).toHaveBeenCalledWith(expect.objectContaining({ text: '先检查接口，再检查发布流程。', source: 'conversation' }));
    expect(test.broker.delegate).not.toHaveBeenCalled();
    expect(test.output).toHaveBeenCalledWith('publish-1', expect.objectContaining({ published: true }), false);
    bridge.close(); test.bridge.close();
  });

  it('acknowledges a durable task immediately, deduplicates calls, and delivers its result asynchronously', async () => {
    const test = setup();
    await Promise.all([test.bridge.handle(execute), test.bridge.handle(execute)]);
    expect(test.broker.delegate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ conversationId: 'chat',
      expectedTranscriptId: 'transcript', text: '查询今天的日程，不要修改。', clientMessageId: 'voice-action:transcript:tool-1' }));
    expect(test.output).toHaveBeenCalledWith('tool-1', expect.objectContaining({ status: 'running', taskId: 'task-1' }));
    expect(test.result).not.toHaveBeenCalled();
    test.emit({ type: 'tool_start', payload: { toolCallId: 'lookup', toolName: 'calendar' } });
    test.emit({ type: 'assistant_delta', payload: { delta: '今天有两场会议。' } });
    test.emit({ type: 'run_end', payload: { status: 'completed' } });
    await vi.waitFor(() => expect(test.result).toHaveBeenCalledWith('task-1', { taskId: 'task-1', status: 'completed', statusScope: 'agent_turn', result: '今天有两场会议。' }));
    expect(test.send).toHaveBeenCalledWith('task.activity', expect.objectContaining({ status: 'running' }));
    test.bridge.close();
  });

  it('keeps task execution separate from delivery and explicitly cancels only owned tasks', async () => {
    const test = setup();
    await test.bridge.handle(execute);
    await expect(test.bridge.cancel('other-call-task')).resolves.toBe(false);
    expect(test.broker.cancel).not.toHaveBeenCalled();
    await test.bridge.handle({ ...execute, id: 'cancel', name: 'agent_cancel', arguments: '{}' });
    expect(test.broker.cancel).toHaveBeenCalledExactlyOnceWith('task-1');
    expect(test.output).toHaveBeenCalledWith('cancel', expect.objectContaining({ cancellationRequested: true, status: 'running' }));
    test.emit({ type: 'run_end', payload: { status: 'cancelled' } });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('task.done', { taskId: 'task-1', status: 'cancelled' }));
    test.bridge.close();
  });

  it('deduplicates an identical action called again under a different tool id in the same user turn', async () => {
    const test = setup();
    await Promise.all([
      test.bridge.handle({ ...execute, turnId: 'utterance-1' }),
      test.bridge.handle({ ...execute, id: 'tool-retry', responseId: 'followup-response', turnId: 'utterance-1' }),
    ]);
    expect(test.broker.delegate).toHaveBeenCalledOnce();
    expect(test.send.mock.calls.filter(([type]) => type === 'task.created')).toHaveLength(1);
    expect(test.output).toHaveBeenCalledWith('tool-retry', expect.objectContaining({ taskId: 'task-1', status: 'running' }));
    test.bridge.close();
  });

  it('detaches on hangup without cancelling the durable task or publishing late results', async () => {
    const test = setup();
    await test.bridge.handle(execute);
    test.bridge.close();
    expect(test.broker.delegate.mock.calls[0][0].signal.aborted).toBe(true);
    expect(test.broker.cancel).not.toHaveBeenCalled();
    test.emit({ type: 'run_end', payload: { status: 'completed' } });
    await Promise.resolve();
    expect(test.result).not.toHaveBeenCalled();
  });

  it('returns progress without re-executing a task and preserves approval questions', async () => {
    const test = setup();
    await test.bridge.handle(execute);
    await test.bridge.handle({ ...execute, id: 'status', name: 'agent_task_status', arguments: '{}' });
    expect(test.broker.delegate).toHaveBeenCalledOnce();
    expect(test.output).toHaveBeenCalledWith('status', expect.objectContaining({ status: 'running' }));
    test.emit({ type: 'clarify_request', payload: { question: '是否确认修改？', requestId: 'approval-1', kind: 'approval' } });
    test.emit({ type: 'run_end', payload: { status: 'suspended' } });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('response.clarification', expect.objectContaining({ requestId: 'approval-1', kind: 'approval' })));
    expect(test.result).toHaveBeenCalledWith('task-1', expect.objectContaining({ status: 'suspended' }));
    test.bridge.close();
  });

  it.each(['{"task":""}', '[]', '{"task":"read","extra":true}', 'invalid'])('rejects malformed actions without submitting them: %s', async argumentsText => {
    const test = setup();
    await test.bridge.handle({ ...execute, arguments: argumentsText });
    expect(test.broker.delegate).not.toHaveBeenCalled();
    expect(test.output).toHaveBeenCalledWith('tool-1', expect.objectContaining({ error: expect.any(String) }));
    test.bridge.close();
  });

  it('does not report success when task event delivery ends without a terminal outcome', async () => {
    const test = setup();
    test.broker.delegate.mockImplementationOnce(async () => ({ taskId: 'task-1', runId: 'run-1', events: (async function* () {})() }));
    await test.bridge.handle(execute);
    await vi.waitFor(() => expect(test.result).toHaveBeenCalledWith('task-1', expect.objectContaining({ status: 'failed', error: expect.stringContaining('not retry') })));
    test.bridge.close();
  });

  it('bounds long results and explicitly marks omitted text', async () => {
    const test = setup();
    await test.bridge.handle(execute);
    test.emit({ type: 'assistant_delta', payload: { delta: 'x'.repeat(20_000) } });
    test.emit({ type: 'run_end', payload: { status: 'completed' } });
    await vi.waitFor(() => expect(test.result).toHaveBeenCalledWith('task-1', expect.objectContaining({ resultTruncated: true })));
    expect((test.result.mock.calls[0][1] as { result: string }).result.length).toBeLessThanOrEqual(8000);
    test.bridge.close();
  });

  it('keeps only the final answer when an Agent run emits pre-tool narration before the final response', async () => {
    const test = setup();
    await test.bridge.handle(execute);
    expect(test.bridge.ownedRunIds().has('run-1')).toBe(true);
    test.emit({ type: 'assistant_message_start', payload: { messageId: 'm1' } });
    test.emit({ type: 'assistant_delta', payload: { delta: '我先帮你检索一下最新资料。' } });
    test.emit({ type: 'assistant_message_end', payload: { messageId: 'm1', presentation: 'narration' } });
    test.emit({ type: 'tool_start', payload: { toolCallId: 'search-1', toolName: 'web_search' } });
    test.emit({ type: 'tool_end', payload: { toolCallId: 'search-1', toolName: 'web_search', status: 'ok' } });
    test.emit({ type: 'assistant_message_start', payload: { messageId: 'm2' } });
    test.emit({ type: 'assistant_delta', payload: { delta: '核心进展包括 AmphionLive、Qwen-Audio-3.1-Live 和 GPT-Live-1.1。' } });
    test.emit({ type: 'assistant_message_end', payload: { messageId: 'm2', presentation: 'answer' } });
    test.emit({ type: 'run_end', payload: { status: 'success' } });
    await vi.waitFor(() => expect(test.result).toHaveBeenCalledWith('task-1', {
      taskId: 'task-1',
      status: 'completed',
      statusScope: 'agent_turn',
      result: '核心进展包括 AmphionLive、Qwen-Audio-3.1-Live 和 GPT-Live-1.1。',
    }));
    test.bridge.close();
  });

  it('avoids requesting a duplicate spoken ack when agent_execute was already preceded by speech in the same response', async () => {
    const test = setup();
    const bridge = new NaturalAgentTools({
      broker: test.broker,
      conversationId: 'chat',
      transcriptId: 'transcript',
      callId: 'call',
      send: test.send,
      output: test.output,
      result: test.result,
      hasSpokenResponse: (id) => id === 'response-1',
    });
    await bridge.handle(execute);
    expect(test.output).toHaveBeenCalledWith(
      'tool-1',
      expect.objectContaining({ taskId: 'task-1', status: 'running' }),
      false,
    );
    bridge.close();
    test.bridge.close();
  });

  it('cleans markdown URLs in agent_task_status before applying the 8000-char cap and releases ownedRunIds on delivery failure', async () => {
    const test = setup();
    await test.bridge.handle(execute);
    const verboseTable = Array.from({ length: 60 }, (_, idx) =>
      `| **Model-${idx}** | 详情 [文档](https://example.invalid/very/long/path/segment/for/model-${idx}/${'a'.repeat(120)}) |`,
    ).join('\n');
    expect(verboseTable.length).toBeGreaterThan(8_000);
    test.emit({ type: 'assistant_delta', payload: { delta: verboseTable } });
    test.emit({ type: 'run_end', payload: { status: 'completed' } });
    await vi.waitFor(() => expect(test.result).toHaveBeenCalledOnce());
    const delivered = test.result.mock.calls[0]![1] as { result: string; resultTruncated?: boolean };
    expect(delivered.result).toContain('Model-0: 详情 文档');
    expect(delivered.result).toContain('Model-59: 详情 文档');
    expect(delivered.result).not.toContain('https://');
    expect(delivered.resultTruncated).toBeUndefined();

    await test.bridge.handle({ ...execute, id: 'status-check', name: 'agent_task_status', arguments: '{}' });
    expect(test.output).toHaveBeenLastCalledWith('status-check', expect.objectContaining({
      result: expect.stringContaining('Model-0: 详情 文档'),
    }));
    test.bridge.close();

    const broken = setup();
    broken.broker.delegate.mockImplementationOnce(async () => ({ taskId: 'task-broken', runId: 'run-broken', events: (async function* () {})() }));
    await broken.bridge.handle(execute);
    await vi.waitFor(() => expect(broken.result).toHaveBeenCalledOnce());
    expect(broken.bridge.ownedRunIds().has('run-broken')).toBe(false);
    broken.bridge.close();
  });

  it('emits approval.requested only for kind=approval and keeps kind=input on response.clarification only', async () => {
    const test = setup();
    const clarification = vi.fn();
    const approvalRequested = vi.fn();
    const bridge = new NaturalAgentTools({
      broker: test.broker,
      conversationId: 'chat',
      transcriptId: 'transcript',
      callId: 'call',
      send: test.send,
      clarification,
      approvalRequested,
      output: test.output,
      result: test.result,
    });
    await bridge.handle(execute);

    // kind: 'input' must emit response.clarification ONLY (no approval.requested)
    test.emit({
      type: 'clarify_request',
      payload: {
        requestId: 'input-1',
        kind: 'input',
        question: 'Which branch should I check?',
        schemaVersion: 2,
        questions: [{ id: 'branch', header: 'Branch', question: 'Which branch?', type: 'text' }],
      },
    });
    await vi.waitFor(() => expect(clarification).toHaveBeenCalledWith(expect.objectContaining({
      requestId: 'input-1',
      kind: 'input',
      schemaVersion: 2,
    })));
    expect(approvalRequested).not.toHaveBeenCalled();

    // kind: 'approval' with tier3 emits BOTH response.clarification and high-risk approval.requested
    test.emit({
      type: 'clarify_request',
      payload: {
        requestId: 'approval-tier3',
        kind: 'approval',
        question: 'Delete temp artifacts?',
        approval: {
          operation: 'cleanup.run',
          riskTier: 'tier3',
          allowedDecisions: ['approve', 'deny'],
        },
      },
    });
    await vi.waitFor(() => expect(approvalRequested).toHaveBeenCalledWith(expect.objectContaining({
      requestId: 'approval-tier3',
      kind: 'approval',
      riskLevel: 'high',
      allowVoiceConfirm: false,
    })));
    bridge.close();
    test.bridge.close();
  });

  it('splits structured replies into spokenSummary + agent.artifact card while keeping short answers card-free', async () => {
    const test = setup();
    const artifact = vi.fn();
    const bridge = new NaturalAgentTools({
      broker: test.broker,
      conversationId: 'chat',
      transcriptId: 'transcript',
      callId: 'call',
      send: test.send,
      artifact,
      output: test.output,
      result: test.result,
    });
    await bridge.handle(execute);
    const codeReply = [
      '## 重试逻辑',
      '已为你整理指数退避实现。',
      '```ts',
      'export const backoff = (n: number) => Math.min(5000, 200 * 2 ** n);',
      '```',
    ].join('\n');
    test.emit({ type: 'assistant_delta', payload: { delta: codeReply } });
    test.emit({ type: 'run_end', payload: { status: 'completed' } });

    await vi.waitFor(() => expect(test.result).toHaveBeenCalledOnce());
    expect(artifact).toHaveBeenCalledWith(expect.objectContaining({
      taskId: 'task-1',
      kind: 'code',
      title: '重试逻辑',
      preview: expect.stringContaining('export const backoff'),
    }));
    const delivered = test.result.mock.calls[0]![1] as Record<string, unknown>;
    expect(delivered.screenCardShown).toBe(true);
    expect(delivered.cardTitle).toBe('重试逻辑');
    expect(delivered.spokenSummary).toBe('已为你整理指数退避实现。');

    bridge.close();
    test.bridge.close();

    // Short plain reply must not emit a floating card
    const shortTest = setup();
    const shortArtifact = vi.fn();
    const shortBridge = new NaturalAgentTools({
      broker: shortTest.broker,
      conversationId: 'chat',
      transcriptId: 'transcript',
      callId: 'call',
      send: shortTest.send,
      artifact: shortArtifact,
      output: shortTest.output,
      result: shortTest.result,
    });
    await shortBridge.handle(execute);
    shortTest.emit({ type: 'assistant_delta', payload: { delta: '明天北京晴，12 到 22 度。' } });
    shortTest.emit({ type: 'run_end', payload: { status: 'completed' } });
    await vi.waitFor(() => expect(shortTest.result).toHaveBeenCalledOnce());
    expect(shortArtifact).not.toHaveBeenCalled();
    shortBridge.close();
    shortTest.bridge.close();
  });
});
