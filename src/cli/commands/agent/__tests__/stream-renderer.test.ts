import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AgentService } from '../../../../agent/index.js';
import { renderStreamToTerminal } from '../stream-renderer.js';

function createMockAgent(events: Array<Record<string, unknown>>): AgentService {
  return {
    turnDispatcher: {
      processDirectStreaming: async function* () {
        for (const event of events) {
          yield event;
        }
      },
    },
  } as unknown as AgentService;
}

describe('renderStreamToTerminal', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('streams and aggregates text from EmbeddedStreamEvent message_update deltas', async () => {
    let stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    }) as typeof process.stdout.write);

    const agent = createMockAgent([
      { type: 'message_start', message: { role: 'assistant', content: [] } },
      { type: 'message_update', message: { role: 'assistant', content: [] }, assistantMessageEvent: { type: 'thinking_delta', delta: 'Checking files first' } },
      { type: 'message_update', message: { role: 'assistant', content: [] }, assistantMessageEvent: { type: 'text_delta', delta: 'Hello ' } },
      { type: 'message_update', message: { role: 'assistant', content: [] }, assistantMessageEvent: { type: 'text_delta', delta: 'world!' } },
      { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Hello world!' }] } },
    ]);

    const response = await renderStreamToTerminal(agent, 'hi', 'conv-1');

    expect(response).toBe('Hello world!');
    expect(stdout).toContain('Hello world!');
    expect(stdout).not.toContain('(no response)');
  });

  it('renders and returns non-streamed assistant replies from message_end (e.g. slash commands)', async () => {
    let stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    }) as typeof process.stdout.write);

    const agent = createMockAgent([
      { type: 'message_start', message: { role: 'assistant', content: [{ type: 'text', text: 'Status: OK' }] } },
      { type: 'assistant_snapshot', message: { role: 'assistant', content: [{ type: 'text', text: 'Status: OK' }] } },
      { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Status: OK' }] } },
    ]);

    const response = await renderStreamToTerminal(agent, '/status', 'conv-1');

    expect(response).toBe('Status: OK');
    expect(stdout).toContain('Status: OK');
    expect(stdout).not.toContain('(no response)');
  });

  it('handles tool_execution_start and tool_execution_end events', async () => {
    let stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    }) as typeof process.stdout.write);

    const agent = createMockAgent([
      { type: 'tool_execution_start', toolCallId: 'tc-1', toolName: 'read_file', args: { path: 'README.md' } },
      { type: 'tool_execution_end', toolCallId: 'tc-1', toolName: 'read_file', isError: false },
      { type: 'message_start', message: { role: 'assistant', content: [] } },
      { type: 'message_update', message: { role: 'assistant', content: [] }, assistantMessageEvent: { type: 'text_delta', delta: 'Done.' } },
      { type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } },
    ]);

    const response = await renderStreamToTerminal(agent, 'read readme', 'conv-1');

    expect(response).toBe('Done.');
    expect(stdout).toContain('Done.');
  });

  it('returns an empty string and renders the error when an error event occurs after partial text', async () => {
    let stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    }) as typeof process.stdout.write);

    const agent = createMockAgent([
      { type: 'message_start', message: { role: 'assistant', content: [] } },
      { type: 'message_update', message: { role: 'assistant', content: [] }, assistantMessageEvent: { type: 'text_delta', delta: 'Partial' } },
      { type: 'error', content: 'Rate limit exceeded' },
    ]);

    const response = await renderStreamToTerminal(agent, 'hi', 'conv-1');

    expect(response).toBe('');
    expect(stdout).toContain('Partial');
    expect(stdout).toContain('Rate limit exceeded');
    expect(stdout).not.toContain('(no response)');
  });

  it('returns an empty string and avoids duplicate output when message_end stopReason is error', async () => {
    let stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    }) as typeof process.stdout.write);

    const agent = createMockAgent([
      { type: 'message_start', message: { role: 'assistant', content: [] } },
      { type: 'message_end', message: { role: 'assistant', content: [], stopReason: 'error', errorMessage: 'Upstream timeout' } },
      { type: 'error', content: 'Upstream timeout' },
    ]);

    const response = await renderStreamToTerminal(agent, 'hi', 'conv-1');

    expect(response).toBe('');
    expect(stdout.match(/Upstream timeout/g)).toHaveLength(1);
    expect(stdout).not.toContain('(no response)');
  });

  it('remains compatible with legacy token events', async () => {
    let stdout = '';
    vi.spyOn(process.stdout, 'write').mockImplementation(((chunk: string | Uint8Array) => {
      stdout += String(chunk);
      return true;
    }) as typeof process.stdout.write);

    const agent = createMockAgent([
      { type: 'token', content: 'Legacy ' },
      { type: 'token', content: 'reply' },
      { type: 'message_end' },
    ]);

    const response = await renderStreamToTerminal(agent, 'hi', 'conv-1');

    expect(response).toBe('Legacy reply');
    expect(stdout).toContain('Legacy reply');
  });
});
