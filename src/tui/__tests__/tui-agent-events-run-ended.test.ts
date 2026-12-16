import { beforeEach, describe, expect, it, vi } from 'vitest';

import { clearSeenStreamEvents, dispatchAgentEvent } from '../tui-agent-events.js';
import { createInitialState } from '../tui-types.js';

function envelope(type: string, runId: string, payload: Record<string, unknown>, seq?: number) {
  return {
    type,
    runId,
    conversationId: 'sk',
    timestamp: 1,
    ...(seq !== undefined ? { seq } : {}),
    payload,
  };
}

beforeEach(() => {
  clearSeenStreamEvents();
});

describe('dispatchAgentEvent lifecycle', () => {
  it('hides runtime context in live user-message events', () => {
    const state = createInitialState('sk');
    const chatLog = { addUser: vi.fn() };
    const tui = { requestRender: vi.fn() };
    const content = '<user-profile>\nPreferred name: micjoyce\n</user-profile>\n\n[2026-08-30 13:54 GMT+8] 看下note 内容';

    dispatchAgentEvent(
      'user_message',
      envelope('user_message', 'r1', { message: { content } }),
      state,
      chatLog as never,
      tui as never,
      vi.fn(),
    );

    expect(chatLog.addUser).toHaveBeenCalledWith('看下note 内容');
  });

  it.each(['cancelled', 'suspended', 'error'])('does not count a %s run as a completed reply', status => {
    const state = createInitialState('sk');
    const ended = vi.fn();
    dispatchAgentEvent('run_end', envelope('run_end', 'r2', { status }), state,
      {} as never, { requestRender: vi.fn() } as never, vi.fn(), undefined, ended);
    expect(ended).toHaveBeenCalledExactlyOnceWith('r2', false);
  });

  it('tracks assistant messages through run_start and assistant_delta', () => {
    const state = createInitialState('sk');
    const chatLog = {
      startAssistant: vi.fn(),
      updateAssistant: vi.fn(),
      finalizeAssistant: vi.fn(),
    };
    const tui = { requestRender: vi.fn() };
    const setActivityStatus = vi.fn();

    dispatchAgentEvent('run_start', envelope('run_start', 'r1', { channel: 'webchat' }), state, chatLog as never, tui as never, setActivityStatus, undefined, undefined, undefined, 'realtime-run');
    dispatchAgentEvent('assistant_message_start', envelope('assistant_message_start', 'r1', { messageId: 'm1' }), state, chatLog as never, tui as never, setActivityStatus, undefined, undefined, undefined, 'realtime-run');
    dispatchAgentEvent('assistant_delta', envelope('assistant_delta', 'r1', { messageId: 'm1', delta: 'hello' }), state, chatLog as never, tui as never, setActivityStatus, undefined, undefined, undefined, 'realtime-run');

    expect(state.activeRunId).toBe('r1');
    expect(state.runStatus.phase).toBe('streaming');
    expect(state.runStatus.runId).toBe('r1');
    expect(state.runStatus.source).toBe('realtime-run');
    expect(state.runStatus.lastEvent).toBe('assistant_delta');
    expect(chatLog.updateAssistant).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'assistant', content: [expect.objectContaining({ type: 'text', text: 'hello' })] }),
      'r1',
    );
  });

  it('finalizes the run on run_end', () => {
    const state = createInitialState('sk');
    state.activeRunId = 'r1';
    const onRunEnded = vi.fn();
    const setActivityStatus = vi.fn();

    dispatchAgentEvent('run_end', envelope('run_end', 'r1', { status: 'success' }), state, {} as never, { requestRender: vi.fn() } as never, setActivityStatus, undefined, onRunEnded);

    expect(onRunEnded).toHaveBeenCalledExactlyOnceWith('r1', true);
    expect(state.activeRunId).toBeNull();
    expect(state.runStatus.phase).toBe('idle');
    expect(state.runStatus.runId).toBeNull();
  });

  it('renders protocol errors as assistant messages and ends the run', () => {
    const state = createInitialState('sk');
    state.activeRunId = 'r1';
    const onRunEnded = vi.fn();
    const chatLog = { finalizeAssistant: vi.fn() };

    dispatchAgentEvent('error', envelope('error', 'r1', { code: 'X', message: 'fail' }), state, chatLog as never, { requestRender: vi.fn() } as never, vi.fn(), undefined, onRunEnded);

    expect(onRunEnded).toHaveBeenCalledExactlyOnceWith('r1', false);
    expect(state.activeRunId).toBeNull();
    expect(chatLog.finalizeAssistant).toHaveBeenCalledWith(
      expect.objectContaining({ role: 'assistant', stopReason: 'error', errorMessage: 'fail' }),
      'r1',
    );
  });
});

describe('dispatchAgentEvent de-duplication', () => {
  it('skips duplicate sequenced realtime run events', () => {
    const state = createInitialState('sk');
    state.activeRunId = 'r1';
    const chatLog = { updateAssistant: vi.fn() };

    dispatchAgentEvent('assistant_delta', envelope('assistant_delta', 'r1', { messageId: 'm1', delta: 'hello' }, 2), state, chatLog as never, { requestRender: vi.fn() } as never, vi.fn(), undefined, undefined, undefined, 'realtime-run');
    dispatchAgentEvent('assistant_delta', envelope('assistant_delta', 'r1', { messageId: 'm1', delta: 'hello' }, 2), state, chatLog as never, { requestRender: vi.fn() } as never, vi.fn(), undefined, undefined, undefined, 'realtime-run');

    expect(chatLog.updateAssistant).toHaveBeenCalledTimes(1);
  });
});

describe('dispatchAgentEvent tool execution', () => {
  it('updates tool lifecycle from protocol events', () => {
    const state = createInitialState('sk');
    state.activeRunId = 'r1';
    const chatLog = {
      startTool: vi.fn(),
      markToolExecutionStarted: vi.fn(),
      updateToolDetails: vi.fn(),
      updateToolResult: vi.fn(),
    };
    const details = { phase: 'run' };
    const finalResult = { content: [{ type: 'text', text: 'done' }], details: { phase: 'done' } };

    dispatchAgentEvent('tool_start', envelope('tool_start', 'r1', { messageId: 'm1', toolName: 'workflow', toolCallId: 'tc1', args: { step: 'build' } }), state, chatLog as never, { requestRender: vi.fn() } as never, vi.fn());
    dispatchAgentEvent('tool_update', envelope('tool_update', 'r1', { messageId: 'm1', toolName: 'workflow', toolCallId: 'tc1', details }), state, chatLog as never, { requestRender: vi.fn() } as never, vi.fn());
    dispatchAgentEvent('tool_end', envelope('tool_end', 'r1', { messageId: 'm1', toolName: 'workflow', toolCallId: 'tc1', result: finalResult, status: 'success' }), state, chatLog as never, { requestRender: vi.fn() } as never, vi.fn());

    expect(chatLog.startTool).toHaveBeenCalledWith('tc1', 'workflow', { step: 'build' }, 'r1');
    expect(chatLog.markToolExecutionStarted).toHaveBeenCalledWith('tc1');
    expect(chatLog.updateToolDetails).toHaveBeenCalledWith('tc1', details);
    expect(chatLog.updateToolResult).toHaveBeenCalledWith('tc1', finalResult, false, false);
  });
});
