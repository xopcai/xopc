import { describe, expect, it } from 'vitest';
import { RealtimeBroker } from '../broker.js';
import { compactRunEvent } from '../compact-run-event.js';
import { ChatStreamMapper } from '../../gateway/chat-stream/mapper.js';

describe('compact run transport', () => {
  it('preserves recovery state and real attempt counts in compact replay', () => {
    const mapper = new ChatStreamMapper({ runId: 'r', conversationId: 'c', channel: 'webchat' });
    const event = mapper.map({ type: 'progress', stage: 'model_retry', message: 'Reconnecting', completed: 1, total: 2 })[0];
    expect(compactRunEvent(new RealtimeBroker().publish('run:r', event.type, event)))
      .toMatchObject({ payload: { data: { payload: { stage: 'model_retry', completed: 1, total: 2 } } } });
  });
  it('filters both live and replay frames without changing sequence or full subscribers', () => {
    const broker = new RealtimeBroker();
    const events = ['run_start', 'thinking_delta', 'tool_start', 'tool_update', 'assistant_delta', 'run_end'];
    const full: string[] = []; const compact: number[] = [];
    broker.subscribe('run:r', 0, frame => { full.push(frame.payload.event); const output = compactRunEvent(frame); if (output?.kind === 'realtime.event') compact.push(output.payload.seq); });
    for (const type of events) broker.publish('run:r', type, { type, payload: { delta: 'hello' } });
    expect(full).toEqual(events); expect(compact).toEqual([1, 5, 6]);
    expect(broker.subscribe('run:r', 0, () => {}).initial.map(compactRunEvent).filter(Boolean)).toHaveLength(3);
    const gap = broker.subscribe('run:r', 100, () => {}).initial[0];
    expect(compactRunEvent(gap)).toBe(gap);
  });
  it('preserves typed deliveries before raw result truncation', () => {
    const mapper = new ChatStreamMapper({ runId: 'r', conversationId: 'c', channel: 'webchat' });
    const delivery = { version: 2, operation: 'created', primary: { kind: 'note', id: 'n', title: 'Note', capabilities: ['open'] } };
    const end = mapper.map({ type: 'tool_execution_end', toolCallId: 't', toolName: 'create_note',
      result: { content: [{ type: 'text', text: 'x'.repeat(1_000_000) }], details: { delivery } } }).find(e => e.type === 'tool_end')!;
    const output = compactRunEvent(new RealtimeBroker().publish('run:r', end.type, end));
    expect(output).toMatchObject({ payload: { data: { payload: { deliveries: [delivery] } } } });
    expect(JSON.stringify(output).length).toBeLessThan(1000);
  });
  it('keeps only the job ID from a successful music generation receipt', () => {
    const mapper = new ChatStreamMapper({ runId: 'r', conversationId: 'c', channel: 'webchat' });
    const broker = new RealtimeBroker();
    const id = 'a'.repeat(64);
    const compactToolEnd = (details: object, isError = false) => {
      const end = mapper.map({ type: 'tool_execution_end', toolCallId: 'music', toolName: 'music_generation',
        result: { content: [{ type: 'text', text: 'private lyrics' }], details }, isError })[0];
      const output = compactRunEvent(broker.publish('run:r', end.type, end));
      expect(JSON.stringify(output)).not.toMatch(/private lyrics|"result"/);
      return output;
    };
    expect(compactToolEnd({ id, state: 'queued' }))
      .toMatchObject({ payload: { data: { payload: { generatedMediaId: id } } } });
    for (const output of [compactToolEnd({ job: { id } }), compactToolEnd({ id: 'invalid' }), compactToolEnd({ id }, true)]) {
      expect(output).not.toHaveProperty('payload.data.payload.generatedMediaId');
    }
    const videoId = '7c3ed84c-9a9b-4ac8-8479-738197a2816a';
    const compactVideoEnd = (details: object, isError = false) => {
      const end = mapper.map({ type: 'tool_execution_end', toolCallId: 'video', toolName: 'video_draft',
        result: { content: [{ type: 'text', text: 'private prompt' }], details }, isError })[0];
      const output = compactRunEvent(broker.publish('run:r', end.type, end));
      expect(JSON.stringify(output)).not.toMatch(/private prompt|"result"/);
      return output;
    };
    expect(compactVideoEnd({ id: videoId }))
      .toMatchObject({ payload: { data: { payload: { generatedMediaId: videoId } } } });
    for (const output of [compactVideoEnd({ id: 'invalid' }), compactVideoEnd({ id: videoId }, true)]) {
      expect(output).not.toHaveProperty('payload.data.payload.generatedMediaId');
    }
    const imageId = 'b'.repeat(64);
    const compactImageEnd = (details: object, isError = false) => {
      const end = mapper.map({ type: 'tool_execution_end', toolCallId: 'image', toolName: 'image_generation',
        result: { content: [{ type: 'text', text: 'private prompt' }], details }, isError })[0];
      const output = compactRunEvent(broker.publish('run:r', end.type, end));
      expect(JSON.stringify(output)).not.toMatch(/private prompt|"result"/);
      return output;
    };
    expect(compactImageEnd({ id: imageId, state: 'queued' }))
      .toMatchObject({ payload: { data: { payload: { generatedMediaId: imageId } } } });
    for (const output of [compactImageEnd({ id: 'invalid' }), compactImageEnd({ id: imageId }, true)]) {
      expect(output).not.toHaveProperty('payload.data.payload.generatedMediaId');
    }
  });
  it('retains tool lifecycle for consecutive actions without arguments, output or raw failures', () => {
    const mapper = new ChatStreamMapper({ runId: 'r', conversationId: 'c', channel: 'webchat' });
    const broker = new RealtimeBroker();
    const outputs = [];
    for (const id of ['a', 'b', 'c']) {
      for (const event of [
        ...mapper.map({ type: 'tool_execution_start', toolCallId: id, toolName: 'read_file', args: { path: 'secret-path' } }),
        ...mapper.map({ type: 'tool_execution_end', toolCallId: id, toolName: 'read_file', isError: id === 'c',
          result: { content: [{ type: 'text', text: 'secret-output' }] } }),
      ]) {
        const output = compactRunEvent(broker.publish('run:r', event.type, event));
        if (output) outputs.push(output);
      }
    }
    expect(outputs).toHaveLength(6);
    expect(outputs[5]).toMatchObject({ payload: { data: { payload: { toolCallId: 'c', status: 'error' } } } });
    expect(JSON.stringify(outputs)).not.toMatch(/secret-path|secret-output|errorMessage|"args"|"result"/);
  });
  it('keeps the approval wait status without exposing tool output', () => {
    const mapper = new ChatStreamMapper({ runId: 'r', conversationId: 'c', channel: 'webchat' });
    const [end] = mapper.map({
      type: 'tool_execution_end',
      toolCallId: 'command',
      toolName: 'exec_command',
      result: { content: [{ type: 'text', text: 'private-output' }], details: { status: 'waiting', kind: 'approval', waitId: 'internal-id' } },
    });
    const output = compactRunEvent(new RealtimeBroker().publish('run:r', end.type, end));
    expect(output).toMatchObject({ payload: { data: { payload: { result: { details: { status: 'waiting', kind: 'approval' } } } } } });
    expect(JSON.stringify(output)).not.toMatch(/private-output|internal-id/);
  });
  it('forwards redacted liveStatus on run_start, tool_start, tool_end, and progress without leaking raw args', () => {
    const mapper = new ChatStreamMapper({
      runId: 'r',
      conversationId: 'c',
      channel: 'webchat',
      userText: 'https://github.com/xopcai/xopc 分析下这个仓库',
    });
    const broker = new RealtimeBroker();
    const startEvents = mapper.start();
    const compactStart = compactRunEvent(broker.publish('run:r', startEvents[0].type, startEvents[0]));
    expect(compactStart).toMatchObject({
      payload: {
        data: {
          payload: {
            liveStatus: {
              phase: 'analyzing',
              text: '正在分析代码仓库 xopcai/xopc',
              ambientText: '正在分析代码仓库',
            },
          },
        },
      },
    });

    const toolStart = mapper.map({
      type: 'tool_execution_start',
      toolCallId: 't1',
      toolName: 'exec_command',
      args: { command: 'TOKEN=ghp_1234567890abcdef pnpm vitest run' },
    })[0];
    const compactToolStart = compactRunEvent(broker.publish('run:r', toolStart.type, toolStart));
    expect(compactToolStart).toMatchObject({
      payload: {
        data: {
          payload: {
            activity: {
              category: 'command',
              action: 'execute',
              label: '运行自动化测试',
              ambientLabel: '验证修改结果',
            },
            liveStatus: {
              phase: 'verifying',
              source: 'tool',
              text: '正在运行自动化测试',
              ambientText: '正在验证修改结果',
            },
          },
        },
      },
    });
    expect(JSON.stringify(compactToolStart)).not.toMatch(/TOKEN|ghp_|vitest|"args"/);
    expect(compactToolStart).not.toHaveProperty('payload.data.payload.activity.source');
    expect(compactToolStart).not.toHaveProperty('payload.data.payload.activity.sensitivity');

    // Clean command exposes safe redacted target and tool_end forwards detail + durationMs
    const cleanStart = mapper.map({
      type: 'tool_execution_start',
      toolCallId: 't2',
      toolName: 'exec_command',
      args: { command: 'git status --short' },
    })[0];
    const compactCleanStart = compactRunEvent(broker.publish('run:r', cleanStart.type, cleanStart));
    expect(compactCleanStart).toMatchObject({
      payload: {
        data: {
          payload: {
            activity: {
              label: '查看代码变更记录',
              ambientLabel: '查看最近的改动',
              target: 'git status --short',
            },
          },
        },
      },
    });
    const cleanEnd = mapper.map({
      type: 'tool_execution_end',
      toolCallId: 't2',
      toolName: 'exec_command',
      isError: true,
      durationMs: 1420,
      result: { content: [{ type: 'text', text: 'raw error' }], details: { timedOut: true } },
    })[0];
    const compactCleanEnd = compactRunEvent(broker.publish('run:r', cleanEnd.type, cleanEnd));
    expect(compactCleanEnd).toMatchObject({
      payload: {
        data: {
          payload: {
            activity: {
              label: '查看代码变更记录',
              target: 'git status --short',
              detail: '已超时',
              durationMs: 1420,
            },
          },
        },
      },
    });
    expect(JSON.stringify(compactCleanEnd)).not.toContain('raw error');
  });
  it.each(['error', 'clarify_request', 'run_end', 'tts_audio', 'review'])('retains %s', type => {
    const event = new RealtimeBroker().publish('run:r', type, { type, payload: { message: 'important' } });
    expect(compactRunEvent(event)).toEqual(event);
  });
});
