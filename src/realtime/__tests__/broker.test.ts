import { describe, expect, it, vi } from 'vitest';

import { RealtimeBroker } from '../broker.js';
import { ToolOutputHub, type ToolOutputFrame } from '../tool-output-hub.js';

describe('RealtimeBroker', () => {
  it('multicasts one ordered event to every subscriber', () => {
    const broker = new RealtimeBroker();
    const left = vi.fn();
    const right = vi.fn();
    broker.subscribe('run:r1', undefined, left);
    broker.subscribe('run:r1', undefined, right);

    const event = broker.publish('run:r1', 'assistant.delta', { delta: 'hi' });

    expect(event.payload.seq).toBe(1);
    expect(left).toHaveBeenCalledWith(event);
    expect(right).toHaveBeenCalledWith(event);
  });

  it('isolates subscriber failures', () => {
    const onListenerError = vi.fn();
    const broker = new RealtimeBroker(undefined, onListenerError);
    const healthy = vi.fn();
    broker.subscribe('run:r1', undefined, () => {
      throw new Error('closed');
    });
    broker.subscribe('run:r1', undefined, healthy);

    const event = broker.publish('run:r1', 'assistant.delta', {});

    expect(onListenerError).toHaveBeenCalledWith(expect.any(Error), 'run:r1');
    expect(healthy).toHaveBeenCalledWith(event);
  });

  it('validates server-authored topics and event names', () => {
    const broker = new RealtimeBroker();
    expect(() => broker.publish('', 'config.reload', {})).toThrow();
    expect(() => broker.publish('gateway', 'INVALID EVENT', {})).toThrow();
  });

  it('replays events strictly after the supplied cursor', () => {
    const broker = new RealtimeBroker();
    broker.publish('run:r1', 'run.start', {});
    broker.publish('run:r1', 'assistant.delta', { delta: 'a' });
    broker.publish('run:r1', 'assistant.delta', { delta: 'b' });

    const sub = broker.subscribe('run:r1', 1, vi.fn());

    expect(sub.initial.map((event) => event.kind === 'realtime.event' ? event.payload.seq : -1)).toEqual([2, 3]);
  });

  it('reports a gap instead of silently skipping compacted events', () => {
    const broker = new RealtimeBroker(() => ({ replayCapacity: 2 }));
    broker.publish('run:r1', 'assistant.delta', { delta: 'a' });
    broker.publish('run:r1', 'assistant.delta', { delta: 'b' });
    broker.publish('run:r1', 'assistant.delta', { delta: 'c' });

    const sub = broker.subscribe('run:r1', 0, vi.fn());

    expect(sub.initial[0]).toMatchObject({
      kind: 'realtime.gap',
      payload: { requestedSeq: 0, earliestSeq: 2 },
    });
    expect(sub.initial.slice(1).map((event) => event.kind === 'realtime.event' ? event.payload.seq : -1)).toEqual([2, 3]);
  });

  it('replays gateway broadcasts after reconnect', () => {
    const broker = new RealtimeBroker();
    broker.publish('gateway', 'config.reload', {});

    const sub = broker.subscribe('gateway', 0, vi.fn());

    expect(sub.initial).toMatchObject([{ kind: 'realtime.event', payload: { seq: 1 } }]);
  });

  it('reports a gap when a cursor belongs to an earlier gateway process', () => {
    const broker = new RealtimeBroker();

    const sub = broker.subscribe('gateway', 42, vi.fn());

    expect(sub.cursor).toBe(0);
    expect(sub.initial).toMatchObject([{
      kind: 'realtime.gap',
      payload: { requestedSeq: 42, earliestSeq: 1 },
    }]);
  });

  it('routes non-exec_command tool_update with details.kind=command_output_delta to ToolOutputHub without dropping', async () => {
    const hub = new ToolOutputHub();
    const broker = new RealtimeBroker(undefined, undefined, hub);
    const runEvents: string[] = [];
    broker.subscribe('run:r-delta', 0, (ev) => runEvents.push(ev.payload.event));

    const frames: ToolOutputFrame[] = [];
    hub.subscribe({ runId: 'r-delta', toolCallId: 'tc-custom' }, (f) => frames.push(f));
    await Promise.resolve();
    await Promise.resolve();

    broker.publish('run:r-delta', 'tool_update', {
      type: 'tool_update',
      runId: 'r-delta',
      payload: {
        toolCallId: 'tc-custom',
        toolName: 'custom_runner',
        details: { kind: 'command_output_delta', delta: 'SHOULD_NOT_BE_DROPPED\n' },
      },
    });
    broker.publish('run:r-delta', 'tool_end', {
      type: 'tool_end',
      runId: 'r-delta',
      payload: {
        toolCallId: 'tc-custom',
        toolName: 'custom_runner',
        status: 'success',
        result: { text: 'SHOULD_NOT_BE_DROPPED\n' },
      },
    });

    await new Promise((resolve) => setTimeout(resolve, 130));
    expect(runEvents).toEqual(['tool_end']);
    expect(frames.some((f) => f.text.includes('SHOULD_NOT_BE_DROPPED'))).toBe(true);
    expect(frames.at(-1)?.running).toBe(false);
    hub.close();
  });

  it('notifies topic activity watchers only on 0->1 and 1->0 listener transitions', () => {
    const broker = new RealtimeBroker();
    const transitions: boolean[] = [];
    const unwatch = broker.watchTopicActive('logs', (active) => transitions.push(active));

    expect(transitions).toEqual([]);

    const sub1 = broker.subscribe('logs', undefined, vi.fn());
    const sub2 = broker.subscribe('logs', undefined, vi.fn());
    expect(transitions).toEqual([true]);

    sub1.unsubscribe();
    expect(transitions).toEqual([true]);

    sub2.unsubscribe();
    expect(transitions).toEqual([true, false]);

    // Watching an already-active topic fires true immediately
    const sub3 = broker.subscribe('logs', undefined, vi.fn());
    const lateTransitions: boolean[] = [];
    const unwatchLate = broker.watchTopicActive('logs', (active) => lateTransitions.push(active));
    expect(lateTransitions).toEqual([true]);

    broker.removeTopic('logs');
    expect(lateTransitions).toEqual([true, false]);

    sub3.unsubscribe();
    unwatch();
    unwatchLate();
  });
});
