import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  MAX_FINAL_SOURCE_CHARS,
  MAX_FINISHED_TOOLS,
  MAX_LIVE_TOOLS,
  TOOL_OUTPUT_FRAME_INTERVAL_MS,
  TOOL_OUTPUT_MAX_APPEND_CHARS,
  TOOL_OUTPUT_REPLACE_INTERVAL_MS,
  TOOL_OUTPUT_TAIL_CHARS,
  ToolOutputHub,
  tailOutputText,
  type ToolOutputFrame,
} from '../tool-output-hub.js';

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe('ToolOutputHub', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('bounds tail text to 64 KiB with newline preference, surrogate safety, and ANSI preservation', () => {
    const line1 = `${'a'.repeat(400)}\n`;
    const rest = 'b'.repeat(TOOL_OUTPUT_TAIL_CHARS - 200);
    const sliced = tailOutputText(line1 + rest);
    expect(sliced.truncated).toBe(true);
    expect(sliced.text.length).toBeLessThanOrEqual(TOOL_OUTPUT_TAIL_CHARS);
    expect(sliced.text).toBe(rest);

    // Avoid starting on a lone low surrogate when cutting mid-line.
    const surrogatePair = '😀';
    const noNewline = `${'x'.repeat(100)}${surrogatePair}${'y'.repeat(TOOL_OUTPUT_TAIL_CHARS)}`;
    const surrogateSafe = tailOutputText(noNewline);
    expect(surrogateSafe.truncated).toBe(true);
    const firstCode = surrogateSafe.text.charCodeAt(0);
    expect(firstCode < 0xdc00 || firstCode > 0xdfff).toBe(true);

    // Preserve active ANSI SGR prefix or avoid splitting an escape sequence.
    const ansi = `\u001b[31m${'z'.repeat(TOOL_OUTPUT_TAIL_CHARS + 10)}`;
    const ansiSliced = tailOutputText(ansi);
    expect(ansiSliced.truncated).toBe(true);
    expect(ansiSliced.text.length).toBeLessThanOrEqual(TOOL_OUTPUT_TAIL_CHARS);
  });

  it('holds incomplete UTF-16 surrogates and CSI escape sequences across chunks', async () => {
    vi.useFakeTimers();
    const hub = new ToolOutputHub();
    const frames: ToolOutputFrame[] = [];
    const target = { runId: 'run-esc', toolCallId: 'tc-1' };

    hub.subscribe(target, (frame) => frames.push(frame));
    await flushMicrotasks();
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ kind: 'replace', text: '', running: true });

    const emoji = '🚀';
    vi.advanceTimersByTime(TOOL_OUTPUT_FRAME_INTERVAL_MS);
    hub.append({ ...target, chunk: `hello ${emoji[0]}` });
    await flushMicrotasks();
    expect(frames.at(-1)).toMatchObject({ kind: 'append', text: 'hello ', running: true });

    vi.advanceTimersByTime(TOOL_OUTPUT_FRAME_INTERVAL_MS);
    hub.append({ ...target, chunk: `${emoji[1]} world\u001b[3` });
    await flushMicrotasks();
    expect(frames.at(-1)).toMatchObject({ kind: 'append', text: `${emoji} world`, running: true });

    vi.advanceTimersByTime(TOOL_OUTPUT_FRAME_INTERVAL_MS);
    hub.append({ ...target, chunk: '2mok\u001b[0m' });
    await flushMicrotasks();
    expect(frames.at(-1)).toMatchObject({ kind: 'append', text: '\u001b[32mok\u001b[0m', running: true });

    hub.close();
  });

  it('coalesces appends at 100ms, suppresses empty appends, and switches to 500ms replace on >16 KiB overflow', async () => {
    vi.useFakeTimers();
    const hub = new ToolOutputHub();
    const frames: ToolOutputFrame[] = [];
    const target = { runId: 'run-throttle', toolCallId: 'tc-1' };

    hub.append({ ...target, chunk: 'seed\n' });
    hub.subscribe(target, (frame) => frames.push(frame));
    await flushMicrotasks();
    expect(frames).toEqual([
      { kind: 'replace', text: 'seed\n', truncated: false, running: true, ...target },
    ]);

    // Rapid small appends within 100ms coalesce into a single append frame.
    hub.append({ ...target, chunk: 'a' });
    hub.append({ ...target, chunk: '' }); // ignored
    hub.append({ ...target, chunk: 'b' });
    expect(frames).toHaveLength(1);

    vi.advanceTimersByTime(TOOL_OUTPUT_FRAME_INTERVAL_MS);
    expect(frames).toHaveLength(2);
    expect(frames[1]).toMatchObject({ kind: 'append', text: 'ab', running: true });

    // Trigger >16 KiB overflow during the 100ms window -> next frame is replace and shifts throttle to 500ms.
    hub.append({ ...target, chunk: 'c'.repeat(TOOL_OUTPUT_MAX_APPEND_CHARS + 64) });
    vi.advanceTimersByTime(TOOL_OUTPUT_FRAME_INTERVAL_MS);
    expect(frames).toHaveLength(3);
    expect(frames[2]!.kind).toBe('replace');
    expect(frames[2]!.running).toBe(true);

    // Next append must wait 500ms (not 100ms).
    hub.append({ ...target, chunk: 'after-overflow' });
    vi.advanceTimersByTime(TOOL_OUTPUT_FRAME_INTERVAL_MS);
    expect(frames).toHaveLength(3);
    vi.advanceTimersByTime(TOOL_OUTPUT_REPLACE_INTERVAL_MS - TOOL_OUTPUT_FRAME_INTERVAL_MS);
    expect(frames).toHaveLength(4);
    expect(frames[3]).toMatchObject({ kind: 'append', text: 'after-overflow', running: true });

    hub.close();
  });

  it('enforces bounded LRU live (64) and finished (16) maps and resyncs evicted subscribers', async () => {
    vi.useFakeTimers();
    const hub = new ToolOutputHub();
    const evictedFrames: ToolOutputFrame[] = [];

    const firstTarget = { runId: 'run-lru', toolCallId: 'tc-0' };
    hub.append({ ...firstTarget, chunk: 'initial' });
    hub.subscribe(firstTarget, (frame) => evictedFrames.push(frame));
    await flushMicrotasks();
    expect(evictedFrames).toHaveLength(1);

    for (let i = 1; i <= MAX_LIVE_TOOLS; i += 1) {
      hub.append({ runId: 'run-lru', toolCallId: `tc-${i}`, chunk: `chunk-${i}` });
    }
    vi.advanceTimersByTime(TOOL_OUTPUT_FRAME_INTERVAL_MS);
    // Eviction marked subscriber needsReplace = true and emitted a replace frame (with empty tail).
    expect(evictedFrames.length).toBeGreaterThanOrEqual(2);
    expect(evictedFrames.at(-1)).toMatchObject({ kind: 'replace', text: '', running: true });

    // Finished LRU retains up to MAX_FINISHED_TOOLS (16).
    for (let i = 0; i < MAX_FINISHED_TOOLS + 5; i += 1) {
      hub.finish({ runId: 'run-fin', toolCallId: `fin-${i}`, finalOutput: `out-${i}` });
    }

    const evictedFinFrames: ToolOutputFrame[] = [];
    hub.subscribe({ runId: 'run-fin', toolCallId: 'fin-0' }, (frame) => evictedFinFrames.push(frame));
    await flushMicrotasks();
    expect(evictedFinFrames[0]).toMatchObject({ kind: 'replace', text: '', running: false });

    // Late subscribe after finishRun also settles cleanly with running: false.
    hub.finishRun('run-fin');
    const postFinishRunFrames: ToolOutputFrame[] = [];
    hub.subscribe({ runId: 'run-fin', toolCallId: 'fin-never-seen' }, (frame) => postFinishRunFrames.push(frame));
    await flushMicrotasks();
    expect(postFinishRunFrames[0]).toMatchObject({ kind: 'replace', text: '', running: false });

    const retainedFinFrames: ToolOutputFrame[] = [];
    hub.subscribe({ runId: 'run-fin', toolCallId: `fin-${MAX_FINISHED_TOOLS + 4}` }, (frame) => retainedFinFrames.push(frame));
    await flushMicrotasks();
    expect(retainedFinFrames[0]).toMatchObject({
      kind: 'replace',
      text: `out-${MAX_FINISHED_TOOLS + 4}`,
      running: false,
    });

    hub.close();
  });

  it('settles subscribers with running: false on finish, finishRun, and close', async () => {
    vi.useFakeTimers();
    const hub = new ToolOutputHub();

    // 1. finish with oversized finalOutput trims via MAX_FINAL_SOURCE_CHARS -> 64 KiB
    const t1 = { runId: 'run-1', toolCallId: 'tc-1' };
    const f1: ToolOutputFrame[] = [];
    hub.subscribe(t1, (frame) => f1.push(frame));
    await flushMicrotasks();
    vi.advanceTimersByTime(TOOL_OUTPUT_FRAME_INTERVAL_MS);
    hub.finish({
      ...t1,
      finalOutput: `${'x'.repeat(MAX_FINAL_SOURCE_CHARS)}\nfinal-tail`,
    });
    await flushMicrotasks();
    expect(f1.at(-1)).toMatchObject({
      kind: 'replace',
      truncated: true,
      running: false,
    });
    expect(f1.at(-1)!.text.endsWith('final-tail')).toBe(true);

    // 2. finishRun settles active tools without overwriting already finished ones
    const t2 = { runId: 'run-2', toolCallId: 'tc-2' };
    const f2: ToolOutputFrame[] = [];
    hub.append({ ...t2, chunk: 'live-before-run-end' });
    hub.subscribe(t2, (frame) => f2.push(frame));
    await flushMicrotasks();
    vi.advanceTimersByTime(TOOL_OUTPUT_FRAME_INTERVAL_MS);
    hub.finishRun('run-2');
    await flushMicrotasks();
    expect(f2.at(-1)).toMatchObject({
      kind: 'replace',
      text: 'live-before-run-end',
      running: false,
    });

    // 3. close settles remaining live subscribers synchronously with running: false
    const t3 = { runId: 'run-3', toolCallId: 'tc-3' };
    const f3: ToolOutputFrame[] = [];
    hub.append({ ...t3, chunk: 'still-running' });
    hub.subscribe(t3, (frame) => f3.push(frame));
    await flushMicrotasks();
    hub.close();
    expect(f3.at(-1)).toMatchObject({
      kind: 'replace',
      text: 'still-running',
      running: false,
    });
  });

  it('retains evictedFinishedKeys across finishRun and >256 subsequent runs so evicted tool calls settle with running: false', async () => {
    vi.useFakeTimers();
    const hub = new ToolOutputHub();

    for (let i = 0; i <= MAX_FINISHED_TOOLS; i += 1) {
      hub.finish({ runId: 'run-0', toolCallId: `tc-${i}`, finalOutput: `out-${i}` });
    }
    hub.finishRun('run-0');

    // Evict run-0 from finishedRuns (> MAX_FINISHED_RUNS = 256).
    for (let r = 1; r <= 260; r += 1) {
      hub.finishRun(`run-${r}`);
    }

    const frames: ToolOutputFrame[] = [];
    hub.subscribe({ runId: 'run-0', toolCallId: 'tc-0' }, (frame) => frames.push(frame));
    await flushMicrotasks();

    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({
      kind: 'replace',
      text: '',
      truncated: false,
      running: false,
      runId: 'run-0',
      toolCallId: 'tc-0',
    });
    hub.close();
  });
});
