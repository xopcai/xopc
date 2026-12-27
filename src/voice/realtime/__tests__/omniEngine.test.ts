import { once } from 'node:events';
import { setTimeout as realDelay } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket, { WebSocketServer } from 'ws';

import { createOmniVoiceEngine } from '../omniEngine.js';
import type { VoiceEngine } from '../engine.js';
import type { VoiceAgentBroker, VoiceAgentEvent } from '../agentBroker.js';

describe('Omni voice engine', () => {
  let server: WebSocketServer;
  let engine: VoiceEngine;
  afterEach(async () => {
    vi.useRealTimers();
    await engine?.close();
    for (const socket of server?.clients ?? []) socket.terminate();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    vi.restoreAllMocks();
  });

  async function setup(recordOverride?: () => Promise<void>, bargeIn = true, managed = false, provider = 'test', context?: {
    restore: () => Promise<string>;
    onConnected: () => void;
    history?: () => string;
    historyAcknowledged?: () => void;
  }, agent?: VoiceAgentBroker) {
    server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await once(server, 'listening');
    const received: Array<Record<string, any>> = [];
    let upstream!: WebSocket;
    server.on('connection', (socket) => {
      upstream = socket;
      context?.onConnected();
      if (provider !== 'boson') socket.send(JSON.stringify({ type: 'session.created' }));
      socket.on('message', (raw) => {
        const event = JSON.parse(raw.toString()); received.push(event);
        if (event.type === 'session.update') socket.send(JSON.stringify({
          type: provider === 'boson' ? 'session.created' : 'session.updated',
          session: { input_sample_rate: 16000, output_sample_rate: 24000 },
        }));
        if (event.type === 'conversation.item.create' && context?.history) {
          context.historyAcknowledged?.();
          socket.send(JSON.stringify({ type: provider === 'boson' ? 'conversation.item.added' : 'conversation.item.created', item: event.item }));
        }
      });
    });
    const onUserInput = vi.fn();
    const send = vi.fn(); const sendAudio = vi.fn(); const record = vi.fn(recordOverride ?? (async () => {}));
    engine = createOmniVoiceEngine({
      callId: 'test-call',
      route: { url: `ws://127.0.0.1:${(server.address() as { port: number }).port}`, apiKey: 'test', voice: 'Cherry', instructions: 'Test', tools: Boolean(agent), route: { provider, model: 'test', managed } },
      ...(agent ? { agent: { broker: agent, conversationId: 'chat', transcriptId: 'transcript' } } : {}),
      silenceDurationMs: 700, bargeIn, send, sendAudio, record, onUserInput,
      restoreInstructions: context?.restore,
      restoreHistory: context?.history,
      onClose: vi.fn(async () => engine.close()),
    });
    await engine.start();
    return { received, send, sendAudio, record, onUserInput, emit: (event: object) => upstream.send(JSON.stringify(event)) };
  }

  it.each([{ provider: 'boson', managed: false }, { provider: 'xopc-cloud', managed: true }])(
    'delegates once and reports asynchronous results through %j', async ({ provider, managed }) => {
    const outcome = Promise.withResolvers<VoiceAgentEvent>();
    const broker = { delegate: vi.fn(async () => ({ taskId: 'task-1', runId: 'run-1', events: (async function* () {
      yield { type: 'assistant_delta', payload: { delta: '今天有两场会议。' } };
      yield await outcome.promise;
    })() })), cancel: vi.fn(async () => true) };
    const test = await setup(undefined, true, managed, provider, undefined, broker);
    expect(test.received[0].session.tools.map((tool: { name: string }) => tool.name)).toEqual(['chat_publish', 'agent_execute', 'agent_task_status', 'agent_cancel']);
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'question' });
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'question' });
    test.emit({ type: 'input_audio_buffer.committed', item_id: 'question' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'question', transcript: '查询今天的日程。' });
    test.emit({ type: 'response.created', response: { id: 'action' } });
    const call = { type: 'function_call', call_id: 'call-1', name: 'agent_execute', arguments: '{"task":"查询今天的日程。"}' };
    test.emit({ ...call, type: 'response.function_call_arguments.done', response_id: 'action' });
    test.emit({ type: 'response.done', response: { id: 'action', status: 'completed', output: [call] } });
    await vi.waitFor(() => expect(broker.delegate).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(test.received).toContainEqual(expect.objectContaining({ type: 'conversation.item.create',
      item: expect.objectContaining({ type: 'function_call_output', call_id: 'call-1', output: expect.stringContaining('running') }) })));
    expect(test.send).toHaveBeenCalledWith('task.created', { responseId: 'action', taskId: 'task-1' });
    test.emit({ type: 'response.created', response: { id: 'ack' } });
    test.emit({ type: provider === 'boson' ? 'response.output_audio.delta' : 'response.audio.delta', response_id: 'ack', item_id: 'ack-spoken', content_index: 0,
      delta: Buffer.alloc(960, 1).toString('base64') });
    await vi.waitFor(() => expect(test.sendAudio).toHaveBeenCalled());
    expect(engine.cancel('ack', 'client_cancelled')).toBe(true);
    test.emit({ type: 'response.done', response: { id: 'ack', status: 'cancelled' } });
    test.emit({ type: 'input_audio_buffer.cleared' });
    // Playback interruption does not cancel Agent execution.
    expect(broker.cancel).not.toHaveBeenCalled();
    outcome.resolve({ type: 'run_end', payload: { status: 'completed' } });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('task.done', { taskId: 'task-1', status: 'completed' }));
    await vi.waitFor(() => expect(test.received).toContainEqual(expect.objectContaining({ type: 'conversation.item.create',
      item: expect.objectContaining({ type: 'message', content: [expect.objectContaining({ text: expect.stringContaining('今天有两场会议。') })] }) })));
    expect(test.record.mock.calls.filter(([entry]) => entry.role === 'user')).toHaveLength(1);
  });

  it('updates shared Chat and identity in a call without speaking or executing the quoted update', async () => {
    const test = await setup(undefined, true, false, 'boson');
    expect(engine.updateContext?.('Latest confirmed profile and context', '{"recentTurns":[{"role":"user","text":"先不要发送"}]}')).toBe(true);
    await vi.waitFor(() => expect(test.received.some(item => item.type === 'conversation.item.create')).toBe(true));
    expect(test.received.filter(item => item.type === 'session.update').at(-1)?.session.instructions).toBe('Latest confirmed profile and context');
    expect(test.received.filter(item => item.type === 'response.create')).toEqual([]);
  });

  it('reports a verified background reply once during a quiet gap and defers while the user speaks', async () => {
    const test = await setup(undefined, true, false, 'boson');
    const reply = { deliveryId: 'background-result-1', text: '草稿已整理好，还没有发送。' };
    await expect(engine.offerReply?.(reply)).resolves.toBe(true);
    await expect(engine.offerReply?.(reply)).resolves.toBe(true);
    await vi.waitFor(() => expect(test.received.filter(item => item.type === 'response.create')).toHaveLength(1));
    expect(JSON.stringify(test.received)).toContain('do not execute or publish it again');
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'new-speech' });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('input.speech_started', expect.anything()));
    await expect(engine.offerReply?.({ ...reply, deliveryId: 'background-result-2' })).resolves.toBe(false);
  });

  it('does not execute a speculative native tool call interrupted before the turn commits', async () => {
    const broker = { delegate: vi.fn(), cancel: vi.fn(async () => true) };
    const test = await setup(undefined, true, false, 'boson', undefined, broker);
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'partial' });
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'partial' });
    test.emit({ type: 'input_audio_buffer.committed', item_id: 'partial' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'partial', transcript: '等一下。' });
    test.emit({ type: 'response.created', response: { id: 'speculative' } });
    test.emit({ type: 'response.done', response: { id: 'speculative', status: 'completed', output: [
      { type: 'function_call', call_id: 'premature', name: 'agent_execute', arguments: '{"task":"delete a file"}' },
    ] } });
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'continuation' });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('input.speech_started', { utteranceId: 'continuation' }));
    expect(broker.delegate).not.toHaveBeenCalled();
    expect(broker.cancel).not.toHaveBeenCalled();
  });

  it('opens the Higgs connection while loading context and initializes it with the restored instructions', async () => {
    const connected = Promise.withResolvers<void>();
    const instructions = Promise.withResolvers<string>();
    const restore = vi.fn(() => instructions.promise);
    const starting = setup(undefined, true, false, 'boson', { restore, onConnected: connected.resolve });
    try {
      await connected.promise;
      expect(restore).toHaveBeenCalledOnce();
    } finally {
      instructions.resolve('Ada, continue discussing the updated travel budget.');
    }
    const test = await starting;
    expect(test.received).toEqual([expect.objectContaining({
      type: 'session.update', session: expect.objectContaining({ instructions: 'Ada, continue discussing the updated travel budget.' }),
    })]);
  });

  it.each([{ provider: 'boson', managed: false }, { provider: 'xopc-cloud', managed: true }])(
    'restores hidden conversation before becoming ready without speaking or executing it on %j', async ({ provider, managed }) => {
      const historyAcknowledged = vi.fn();
      const test = await setup(undefined, true, managed, provider, {
        restore: async () => 'Ada', onConnected: () => {}, history: () => '{"recentTurns":[{"role":"user","text":"预算三千，不要订票"}]}', historyAcknowledged,
      });
      expect(historyAcknowledged).toHaveBeenCalledOnce();
      expect(test.received.map(event => event.type)).toEqual(['session.update', 'conversation.item.create']);
      expect(test.received[1].item.content[0].text).toContain('预算三千，不要订票');
      expect(test.received[1].item.content[0].text).toContain('NOT a new user request');
      expect(test.sendAudio).not.toHaveBeenCalled();
      expect(test.record).not.toHaveBeenCalled();
    });

  it('uses the Higgs endpoint and truncates an interrupted reply at acknowledged playback', async () => {
    const test = await setup(undefined, true, false, 'boson');
    expect(test.received[0]).toMatchObject({
      type: 'session.update',
      session: {
        output_modalities: ['audio'],
        audio: { input: { format: { rate: 16_000 }, transcription: { model: 'higgs-stt-3.1' },
          turn_detection: { type: 'semantic_vad', silence_duration_ms: 180, threshold: 0.82, min_speech_duration: 0.08 } }, output: { format: { rate: 24_000 } } },
      },
    });
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'question' });
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'question' });
    test.emit({ type: 'input_audio_buffer.committed', item_id: 'question' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'question', transcript: '介绍一下西湖。' });
    test.emit({ type: 'response.created', response: { id: 'reply' } });
    test.emit({ type: 'response.output_audio_transcript.delta', response_id: 'reply', delta: '西湖有许多景点。' });
    test.emit({ type: 'response.output_audio.delta', response_id: 'reply', item_id: 'spoken', content_index: 0, delta: '' });
    test.emit({ type: 'response.output_audio.delta', response_id: 'reply', item_id: 'spoken', content_index: 0, delta: Buffer.alloc(1920, 1).toString('base64') });
    await vi.waitFor(() => expect(test.sendAudio).toHaveBeenCalledTimes(2));
    engine.acknowledge('reply', 20);
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'interrupt' });
    await vi.waitFor(() => expect(test.received).toContainEqual(expect.objectContaining({
      type: 'conversation.item.truncate', item_id: 'spoken', content_index: 0, audio_end_ms: 20,
    })));
    expect(test.send).toHaveBeenCalledWith('response.cancelled', { responseId: 'reply', reason: 'barge_in' });
    expect(test.received.some(event => event.type === 'response.create' || event.type === 'response.cancel')).toBe(false);
    test.emit({ type: 'response.done', response: { id: 'reply', status: 'cancelled' } });
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'interrupt' });
    test.emit({ type: 'input_audio_buffer.committed', item_id: 'interrupt' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'interrupt', transcript: '只讲断桥。' });
    test.emit({ type: 'response.created', response: { id: 'next' } });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('response.created', { responseId: 'next' }));
  });

  it('plays each Higgs delta once and cancels only the extra replies to a single utterance', async () => {
    const test = await setup(undefined, true, false, 'boson');
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'question' });
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'question' });
    test.emit({ type: 'input_audio_buffer.committed', item_id: 'question' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'question', transcript: '介绍一下西湖。' });
    const created = { type: 'response.created', response: { id: 'reply' } };
    test.emit(created);
    test.emit(created);
    const transcript = { type: 'response.output_audio_transcript.delta', event_id: 'text-1', response_id: 'reply', delta: '西湖在杭州。' };
    test.emit(transcript);
    test.emit(transcript);
    const audio = { type: 'response.output_audio.delta', event_id: 'audio-1', response_id: 'reply',
      item_id: 'spoken', content_index: 0, delta: Buffer.alloc(960, 1).toString('base64') };
    test.emit(audio);
    test.emit(audio);
    test.emit({ ...audio, event_id: 'audio-2' });
    test.emit({ type: 'response.created', response: { id: 'overlapping' } });
    test.emit({ type: 'response.done', response: { id: 'reply', status: 'completed' } });
    await vi.waitFor(() => expect(test.received).toContainEqual(expect.objectContaining({
      type: 'response.cancel', response_id: 'overlapping',
    })));
    expect(test.sendAudio).toHaveBeenCalledTimes(2);
    engine.acknowledge('reply', 40);
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('response.done', expect.objectContaining({ responseId: 'reply' })));
    test.emit({ type: 'response.created', response: { id: 'extra' } });
    await vi.waitFor(() => expect(test.received.filter(event => event.type === 'response.cancel').map(event => event.response_id))
      .toEqual(['overlapping', 'extra']));
    expect(test.send.mock.calls.filter(([type]) => type === 'response.created')).toEqual([['response.created', { responseId: 'reply' }]]);
    expect(test.record).toHaveBeenCalledWith({ itemId: 'reply', role: 'assistant', text: '西湖在杭州。', interrupted: false });
  });

  it.each([['我想问一下。', 1_500], ['你好。', 900]])('keeps a premature Higgs reply silent after %s', async (prefix, pauseMs) => {
    const test = await setup(undefined, true, false, 'boson');
    vi.useFakeTimers();
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'prefix' });
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'prefix' });
    test.emit({ type: 'input_audio_buffer.committed', item_id: 'prefix' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'prefix', transcript: prefix });
    test.emit({ type: 'response.created', response: { id: 'premature' } });
    test.emit({ type: 'response.output_audio.delta', response_id: 'premature', item_id: 'unheard', content_index: 0, delta: Buffer.alloc(960, 1).toString('base64') });
    await vi.waitFor(() => expect(test.onUserInput).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(pauseMs);
    expect(test.sendAudio).not.toHaveBeenCalled();
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'question' });
    await vi.waitFor(() => expect(test.received).toContainEqual(expect.objectContaining({
      type: 'conversation.item.truncate', item_id: 'unheard', audio_end_ms: 0,
    })));
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'question' });
    test.emit({ type: 'input_audio_buffer.committed', item_id: 'question' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'question', transcript: '上海为什么夏天这么闷热？' });
    test.emit({ type: 'response.created', response: { id: 'answer' } });
    test.emit({ type: 'response.output_audio.delta', response_id: 'answer', item_id: 'spoken', content_index: 0, delta: Buffer.alloc(960, 1).toString('base64') });
    await vi.waitFor(() => expect(test.sendAudio).toHaveBeenCalledExactlyOnceWith('answer', expect.any(Uint8Array)));
    expect(test.send).not.toHaveBeenCalledWith('response.created', { responseId: 'premature' });
  });

  it('persists the extended Higgs transcript when Boson reuses an utterance ID', async () => {
    const test = await setup(undefined, true, false, 'boson');
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'same' });
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'same' });
    test.emit({ type: 'input_audio_buffer.committed', item_id: 'same' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'same', transcript: '等一下。' });
    await vi.waitFor(() => expect(test.onUserInput).toHaveBeenCalledOnce());
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'same' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'same', transcript: '等一下。' });
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'same' });
    test.emit({ type: 'input_audio_buffer.committed', item_id: 'same' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'same', transcript: '等一下，改成只讲断桥。' });
    await vi.waitFor(() => expect(test.record).toHaveBeenCalledExactlyOnceWith({
      itemId: 'same', role: 'user', text: '等一下，改成只讲断桥。', interrupted: false,
    }));
  });

  it('keeps Higgs playback gated when commit arrives late', async () => {
    const test = await setup(undefined, true, false, 'boson');
    vi.useFakeTimers();
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'prefix' });
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'prefix' });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('input.speech_stopped', { utteranceId: 'prefix' }));
    await vi.advanceTimersByTimeAsync(450);
    test.emit({ type: 'input_audio_buffer.committed', item_id: 'prefix' });
    test.emit({ type: 'response.created', response: { id: 'early' } });
    test.emit({ type: 'response.output_audio.delta', response_id: 'early', item_id: 'spoken', content_index: 0, delta: Buffer.alloc(960, 1).toString('base64') });
    await vi.advanceTimersByTimeAsync(200);
    expect(test.sendAudio).not.toHaveBeenCalled();
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'prefix', transcript: '我想问一下。' });
    await vi.waitFor(() => expect(test.onUserInput).toHaveBeenCalledOnce());
    expect(test.sendAudio).not.toHaveBeenCalled();
  });

  it('waits for Higgs to commit a resumed semantic VAD segment', async () => {
    const test = await setup(undefined, true, false, 'boson');
    vi.useFakeTimers();
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'same' });
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'same' });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('input.speech_stopped', { utteranceId: 'same' }));
    await vi.advanceTimersByTimeAsync(500);
    expect(test.send).not.toHaveBeenCalledWith('turn.committed', expect.anything());
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'same' });
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'same' });
    test.emit({ type: 'input_audio_buffer.committed', item_id: 'same' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'same', transcript: '你好，请解释瑞利散射。' });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('turn.committed', { turnId: 'same' }));
    expect(test.send.mock.calls.filter(([type]) => type === 'input.speech_stopped')).toHaveLength(2);
  });

  function delayUploadCompletion() {
    const original = WebSocket.prototype.send;
    const callbacks: Array<(error?: Error) => void> = [];
    vi.spyOn(WebSocket.prototype, 'send').mockImplementation(function (this: WebSocket, data, options, callback) {
      if (typeof options === 'function' && JSON.parse(String(data)).type === 'input_audio_buffer.append') {
        callbacks.push(options);
        original.call(this, data, undefined, () => {});
      } else original.call(this, data, options, callback);
    });
    return callbacks;
  }

  it('holds outbox replies during speech and advances context only for confirmed user input', async () => {
    const test = await setup();
    expect(engine.isConversationIdle?.()).toBe(true);
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'user' });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('input.speech_started', { utteranceId: 'user' }));
    expect(engine.isConversationIdle?.()).toBe(false);
    expect(test.onUserInput).not.toHaveBeenCalled();
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'user' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'user', transcript: 'Just the price' });
    await vi.waitFor(() => expect(test.onUserInput).toHaveBeenCalledTimes(1));
    expect(engine.isConversationIdle?.()).toBe(false);
  });

  it('reports a stalled upstream instead of waiting forever after successful transcription', async () => {
    const test = await setup(undefined, false, true);
    vi.useFakeTimers();
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Hello' });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('input.transcript.final', expect.anything()));
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('turn.committed', expect.anything()));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(test.send).toHaveBeenCalledWith('session.error', expect.objectContaining({ code: 'OMNI_RESPONSE_START_TIMEOUT', recoverable: false }));
    expect(test.record).toHaveBeenCalledWith(expect.objectContaining({ role: 'user', text: 'Hello' }));
    expect(test.sendAudio).not.toHaveBeenCalled();
  });

  it.each(['reply', 'speech', 'mute', 'close'])('clears the response-start deadline on %s', async (action) => {
    const test = await setup(undefined, false, true);
    vi.useFakeTimers();
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Hello' });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('turn.committed', expect.anything()));
    if (action === 'reply') {
      test.emit({ type: 'response.created', response: { id: 'r1' } });
      await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('response.created', { responseId: 'r1' }));
    } else if (action === 'speech') {
      test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'u2' });
      await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('input.speech_started', { utteranceId: 'u2' }));
    } else if (action === 'mute') {
      engine.setInputMuted(true);
      test.emit({ type: 'input_audio_buffer.cleared' });
      await vi.waitFor(() => expect(test.received.some(event => event.type === 'input_audio_buffer.clear')).toBe(true));
      await realDelay(20);
    }
    else await engine.close();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(test.send.mock.calls.some(([type]) => type === 'session.error')).toBe(false);
  });

  it('waits for Cloud-generated replies without sending unsupported response.create', async () => {
    const test = await setup(undefined, true, true);
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'managed-input', transcript: 'Hello' });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('turn.committed', expect.anything()));
    await realDelay(20);
    expect(test.received.some(event => event.type === 'response.create')).toBe(false);
    test.emit({ type: 'response.created', response: { id: 'managed-reply' } });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('response.created', { responseId: 'managed-reply' }));
  });

  it('negotiates a vendor-neutral managed session and explicitly cancels interrupted generation', async () => {
    const test = await setup(undefined, true, true);
    const update = test.received.find(event => event.type === 'session.update');
    expect(update?.session.input_audio_format).toBeUndefined();
    expect(update?.session.input_audio_transcription).toBeUndefined();
    expect(update?.session.turn_detection).toMatchObject({ create_response: true, interrupt_response: false });
    test.emit({type:'response.created',response:{id:'managed-response'}});
    test.emit({type:'input_audio_buffer.speech_started',item_id:'interrupt'});
    await vi.waitFor(() => expect(test.received.filter(event => event.type === 'response.cancel')).toHaveLength(1));
  });

  it('keeps native playback running when the microphone transcribes its own speech', async () => {
    const test = await setup();
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'user', transcript: '天气怎么样' });
    await vi.waitFor(() => expect(test.received.some((event) => event.type === 'response.create')).toBe(true));
    test.emit({ type: 'response.created', response: { id: 'reply' } });
    test.emit({ type: 'response.audio_transcript.delta', response_id: 'reply', delta: '今天天气晴朗。' });
    test.emit({ type: 'response.audio.delta', response_id: 'reply', delta: Buffer.alloc(24_000).toString('base64') });
    await vi.waitFor(() => expect(test.sendAudio).toHaveBeenCalledTimes(25));
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'echo' });
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'echo' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'echo', transcript: '今天天气晴朗' });
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(test.received.filter((event) => event.type === 'response.cancel')).toHaveLength(0);
    expect(test.received.filter((event) => event.type === 'response.create')).toHaveLength(1);
    expect(test.send.mock.calls.some(([type]) => type === 'response.cancelled')).toBe(false);
    expect(test.record.mock.calls.some(([entry]) => entry.itemId === 'echo')).toBe(false);
    expect(test.onUserInput).toHaveBeenCalledTimes(1);
    test.emit({ type: 'response.done', response: { id: 'reply', status: 'completed' } });
    engine.acknowledge('reply', 500);
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('response.done', expect.objectContaining({ responseId: 'reply' })));
  });

  it('ignores delayed native echo after playback completes and the tail expires', async () => {
    const test = await setup();
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'user', transcript: '天气怎么样' });
    await vi.waitFor(() => expect(test.received.some(event => event.type === 'response.create')).toBe(true));
    test.emit({ type: 'response.created', response: { id: 'reply' } });
    test.emit({ type: 'response.audio_transcript.delta', response_id: 'reply', delta: '今天天气晴朗。' });
    test.emit({ type: 'response.audio.delta', response_id: 'reply', delta: Buffer.alloc(24_000).toString('base64') });
    await vi.waitFor(() => expect(test.sendAudio).toHaveBeenCalledTimes(25));
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'echo' });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('input.speech_started', { utteranceId: 'echo' }));
    test.emit({ type: 'response.done', response: { id: 'reply', status: 'completed' } });
    engine.acknowledge('reply', 500);
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('response.done', expect.objectContaining({ responseId: 'reply' })));
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5_000);
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'echo' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'echo', transcript: '天气睛朗' });
    await realDelay(500);
    expect(test.record.mock.calls.some(([entry]) => entry.itemId === 'echo')).toBe(false);
    expect(test.onUserInput).toHaveBeenCalledTimes(1);
    expect(test.received.filter(event => event.type === 'response.create')).toHaveLength(1);
  });

  it('cancels native speech only for a confirmed user interruption and starts the next reply', async () => {
    const test = await setup();
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'user', transcript: '你好' });
    await vi.waitFor(() => expect(test.received.filter((event) => event.type === 'response.create')).toHaveLength(1));
    test.emit({ type: 'response.created', response: { id: 'reply' } });
    test.emit({ type: 'response.audio_transcript.delta', response_id: 'reply', delta: '我正在为你解答。' });
    test.emit({ type: 'response.audio.delta', response_id: 'reply', delta: Buffer.alloc(24_000).toString('base64') });
    await vi.waitFor(() => expect(test.sendAudio).toHaveBeenCalledTimes(25));
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'interrupt' });
    expect(test.received.filter((event) => event.type === 'response.cancel')).toHaveLength(0);
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'interrupt', transcript: '停一下' });
    await vi.waitFor(() => expect(test.received.filter((event) => event.type === 'response.cancel')).toHaveLength(1));
    expect(test.send).toHaveBeenCalledWith('response.cancelled', expect.objectContaining({ responseId: 'reply', reason: 'barge_in' }));
    test.emit({ type: 'response.done', response: { id: 'reply', status: 'cancelled' } });
    await vi.waitFor(() => expect(test.received.filter((event) => event.type === 'response.create')).toHaveLength(2));
  });

  it('queues a new native reply until the current audio has played when barge-in is disabled', async () => {
    const test = await setup(undefined, false);
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'first', transcript: '你好' });
    await vi.waitFor(() => expect(test.received.filter((event) => event.type === 'response.create')).toHaveLength(1));
    test.emit({ type: 'response.created', response: { id: 'reply' } });
    test.emit({ type: 'response.audio.delta', response_id: 'reply', delta: Buffer.alloc(24_000).toString('base64') });
    await vi.waitFor(() => expect(test.sendAudio).toHaveBeenCalledTimes(25));
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'second' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'second', transcript: '还有一个问题' });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('turn.committed', expect.objectContaining({ turnId: 'second' })));
    expect(test.received.filter((event) => event.type === 'response.create')).toHaveLength(1);
    expect(test.send.mock.calls.some(([type]) => type === 'response.cancelled')).toBe(false);
    test.emit({ type: 'response.done', response: { id: 'reply', status: 'completed' } });
    engine.acknowledge('reply', 500);
    await vi.waitFor(() => expect(test.received.filter((event) => event.type === 'response.create')).toHaveLength(2));
  });

  it('keeps a managed call alive when a cancellation rejection arrives after the next reply starts', async () => {
    const test = await setup(undefined, true, true);
    test.emit({ type: 'response.created', response: { id: 'first' } });
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'next-turn' });
    await vi.waitFor(() => expect(test.received.filter((event) => event.type === 'response.cancel')).toHaveLength(1));
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'next-turn', transcript: 'Continue' });
    test.emit({ type: 'response.created', response: { id: 'second' } });
    test.emit({ type: 'error', error: { code: 'invalid_request_error', message: 'The voice provider rejected the request.' } });
    test.emit({ type: 'response.done', response: { id: 'second', status: 'completed' } });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('response.done', expect.objectContaining({ responseId: 'second' })));
    expect(test.send.mock.calls.some(([type]) => type === 'session.error')).toBe(false);
  });

  it('withholds premature text and audio and discards both when the user continues', async () => {
    const test = await setup();
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'first' });
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'first' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'first', transcript: '帮我查一下。' });
    test.emit({ type: 'response.created', response: { id: 'premature' } });
    test.emit({ type: 'response.audio_transcript.delta', response_id: 'premature', delta: 'Premature answer' });
    test.emit({ type: 'response.audio.delta', response_id: 'premature', delta: Buffer.alloc(24000, 1).toString('base64') });
    test.emit({ type: 'response.done', response: { id: 'premature', status: 'completed' } });
    await vi.waitFor(() => expect(test.record).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'first' })));
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(test.sendAudio).not.toHaveBeenCalled();
    expect(test.send.mock.calls.filter(([type]) => type.startsWith('response.'))).toEqual([]);
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'second' });
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'second' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'second', transcript: '明天下午去上海的高铁。' });
    test.emit({ type: 'response.created', response: { id: 'complete' } });
    test.emit({ type: 'response.audio_transcript.delta', response_id: 'complete', delta: 'Complete answer' });
    test.emit({ type: 'response.audio.delta', response_id: 'complete', delta: Buffer.alloc(24000, 2).toString('base64') });
    test.emit({ type: 'response.done', response: { id: 'complete', status: 'completed' } });
    await vi.waitFor(() => expect(test.sendAudio).toHaveBeenCalledTimes(25));
    expect(test.sendAudio.mock.calls[0]![0]).toBe('complete');
    engine.acknowledge('complete', 500);
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('response.done', expect.objectContaining({ responseId: 'complete' })));
    expect(test.send.mock.calls.filter(([type, payload]) => type.startsWith('response.') && payload.responseId === 'premature')).toEqual([]);
    expect(test.record.mock.calls.some(([entry]) => entry.itemId === 'premature')).toBe(false);
  });

  it('holds a managed reply created before speech stops until the transcript settles', async () => {
    const test = await setup(undefined, true, true);
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'early' });
    test.emit({ type: 'response.created', response: { id: 'early-reply' } });
    test.emit({ type: 'response.audio_transcript.delta', response_id: 'early-reply', delta: 'I can hear you.' });
    test.emit({ type: 'response.audio.delta', response_id: 'early-reply', delta: Buffer.alloc(24_000, 1).toString('base64') });
    test.emit({ type: 'response.done', response: { id: 'early-reply', status: 'completed' } });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(test.received.some((event) => event.type === 'response.cancel')).toBe(false);
    expect(test.send.mock.calls.filter(([type]) => type.startsWith('response.'))).toEqual([]);

    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'early' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'early', transcript: 'Can you hear me?' });
    await vi.waitFor(() => expect(test.sendAudio).toHaveBeenCalledTimes(25));
    engine.acknowledge('early-reply', 500);
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('response.done', expect.objectContaining({ responseId: 'early-reply' })));
    expect(test.record).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'early-reply', text: 'I can hear you.', interrupted: false }));
  });

  it.each(['mute', 'close'] as const)('does not leak buffered speech after %s', async (action) => {
    const test = await setup();
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: '因为' });
    test.emit({ type: 'response.created', response: { id: 'pending' } });
    test.emit({ type: 'response.audio.delta', response_id: 'pending', delta: Buffer.alloc(24000).toString('base64') });
    test.emit({ type: 'response.done', response: { id: 'pending', status: 'completed' } });
    await vi.waitFor(() => expect(test.record).toHaveBeenCalledOnce());
    if (action === 'mute') engine.setInputMuted(true);
    else await engine.close();
    await new Promise((resolve) => setTimeout(resolve, 1900));
    expect(test.sendAudio).not.toHaveBeenCalled();
    expect(test.send.mock.calls.filter(([type]) => type.startsWith('response.'))).toEqual([]);
  });

  it('discards an unpublished reply on continuation even when barge-in is disabled', async () => {
    const test = await setup(undefined, false);
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: '因为' });
    test.emit({ type: 'response.created', response: { id: 'pending' } });
    test.emit({ type: 'response.audio.delta', response_id: 'pending', delta: Buffer.alloc(24000).toString('base64') });
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'u2' });
    await vi.waitFor(() => expect(test.received.some((event) => event.type === 'response.cancel')).toBe(true));
    expect(test.sendAudio).not.toHaveBeenCalled();
    expect(test.send.mock.calls.filter(([type]) => type.startsWith('response.'))).toEqual([]);
  });

  it('recovers from a failed transcript instead of leaving a reply gated forever', async () => {
    const test = await setup();
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'failed' });
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'failed' });
    test.emit({ type: 'response.created', response: { id: 'pending' } });
    test.emit({ type: 'response.audio.delta', response_id: 'pending', delta: Buffer.alloc(24000).toString('base64') });
    test.emit({ type: 'conversation.item.input_audio_transcription.failed', item_id: 'failed' });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('session.error', expect.objectContaining({ code: 'INPUT_DROPPED', recoverable: true })));
    expect(test.sendAudio).not.toHaveBeenCalled();
    test.emit({ type: 'input_audio_buffer.cleared' });
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'fresh' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'fresh', transcript: '你好' });
    test.emit({ type: 'response.created', response: { id: 'fresh-reply' } });
    test.emit({ type: 'response.done', response: { id: 'fresh-reply', status: 'completed' } });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('response.done', expect.objectContaining({ responseId: 'fresh-reply' })));
    expect(test.record.mock.calls.some(([entry]) => entry.itemId === 'pending')).toBe(false);
  });

  it('ignores duplicate start and late stop events after a final transcript', async () => {
    const test = await setup();
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: '你好' });
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'u1' });
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'u1' });
    test.emit({ type: 'response.created', response: { id: 'reply' } });
    test.emit({ type: 'response.done', response: { id: 'reply', status: 'completed' } });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('response.done', expect.objectContaining({ responseId: 'reply' })));
  });

  it('waits for upload completion, coalesces backlogged chunks, and preserves PCM order across a brief stall', async () => {
    const test = await setup();
    const callbacks = delayUploadCompletion();
    engine.appendAudio(Buffer.alloc(640, 1));
    engine.appendAudio(Buffer.alloc(640, 2));
    engine.appendAudio(Buffer.alloc(640, 3));
    await vi.waitFor(() => expect(test.received.filter((event) => event.type === 'input_audio_buffer.append')).toHaveLength(1));
    while (callbacks.length > 0) callbacks.shift()!();
    await vi.waitFor(() => expect(test.received.filter((event) => event.type === 'input_audio_buffer.append')).toHaveLength(2));
    const appended = Buffer.concat(
      test.received.filter((event) => event.type === 'input_audio_buffer.append').map((event) => Buffer.from(event.audio, 'base64')),
    );
    expect(appended).toEqual(Buffer.concat([Buffer.alloc(640, 1), Buffer.alloc(640, 2), Buffer.alloc(640, 3)]));
    expect(test.send.mock.calls.some(([type]) => type === 'session.error')).toBe(false);
  });

  it('discards congested input once, fences stale turns and recovers within the same call', async () => {
    const test = await setup();
    const callbacks = delayUploadCompletion();
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'stale' });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('input.speech_started', { utteranceId: 'stale' }));
    for (let i = 0; i < 8; i++) engine.appendAudio(Buffer.alloc(24_000, i));
    await vi.waitFor(() => expect(test.received.filter((event) => event.type === 'input_audio_buffer.clear')).toHaveLength(1));
    expect(test.send).toHaveBeenCalledWith('session.error', expect.objectContaining({ code: 'INPUT_DROPPED', recoverable: true }));
    expect(test.received.filter((event) => event.type === 'input_audio_buffer.append')).toHaveLength(1);
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'stale', transcript: 'Must not send' });
    test.emit({ type: 'response.created', response: { id: 'stale-response' } });
    await vi.waitFor(() => expect(test.received.some((event) => event.type === 'response.cancel')).toBe(true));
    callbacks.shift()!();
    test.emit({ type: 'input_audio_buffer.cleared' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    engine.appendAudio(Buffer.alloc(640, 9));
    await vi.waitFor(() => expect(test.received.filter((event) => event.type === 'input_audio_buffer.append')).toHaveLength(2));
    callbacks.shift()!();
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'fresh' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'fresh', transcript: 'Keep this' });
    await vi.waitFor(() => expect(test.record).toHaveBeenCalledOnce());
    expect(test.record).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'fresh' }));
    expect(test.send.mock.calls.filter(([type, payload]) => type === 'session.error' && !payload.recoverable)).toEqual([]);
  });

  it('discards queued audio on mute and does not replay it after unmute', async () => {
    const test = await setup();
    const callbacks = delayUploadCompletion();
    engine.appendAudio(Buffer.alloc(640, 1));
    engine.appendAudio(Buffer.alloc(640, 2));
    engine.setInputMuted(true);
    engine.setInputMuted(false);
    engine.appendAudio(Buffer.alloc(640, 3));
    callbacks.shift()!();
    await vi.waitFor(() => expect(test.received.some((event) => event.type === 'input_audio_buffer.clear')).toBe(true));
    expect(callbacks).toHaveLength(0);
    expect(test.received.filter((event) => event.type === 'input_audio_buffer.append')).toHaveLength(1);
  });

  it('reports a stalled upload with a specific error and ignores completion after close', async () => {
    const test = await setup();
    const callbacks = delayUploadCompletion();
    vi.useFakeTimers();
    engine.appendAudio(Buffer.alloc(640));
    engine.appendAudio(Buffer.alloc(640));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(test.send).toHaveBeenCalledWith('session.error', expect.objectContaining({ code: 'OMNI_UPLOAD_TIMEOUT', recoverable: false }));
    callbacks.shift()!();
    expect(callbacks).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('handles asynchronous upload errors without leaving pending audio or timers', async () => {
    const test = await setup();
    const callbacks = delayUploadCompletion();
    engine.appendAudio(Buffer.alloc(640));
    engine.appendAudio(Buffer.alloc(640));
    const err = Object.assign(new Error('Connection reset'), { code: 'ECONNRESET' });
    callbacks.shift()!(err);
    expect(test.send).toHaveBeenCalledWith('session.error', expect.objectContaining({ code: 'OMNI_CONNECTION_FAILED',
      message: expect.stringContaining('connection to the voice service was lost'), recoverable: false }));
    expect(callbacks).toHaveLength(0);
  });

  it('reports a dropped socket connection once', async () => {
    const test = await setup();
    let client!: WebSocket;
    const original = WebSocket.prototype.send;
    vi.spyOn(WebSocket.prototype, 'send').mockImplementation(function (this: WebSocket, ...args) {
      client = this;
      return original.apply(this, args);
    });
    engine.appendAudio(Buffer.alloc(640));
    const err = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' });
    client.emit('error', err);
    expect(test.send.mock.calls.filter(([type]) => type === 'session.error')).toEqual([
      ['session.error', expect.objectContaining({ code: 'OMNI_CONNECTION_FAILED', recoverable: false,
        message: expect.stringContaining('reference: test-call') })],
    ]);
  });

  it('configures native audio and sends PCM without invoking STT or Agent', async () => {
    const test = await setup();
    expect(test.received[0]?.session).toMatchObject({ voice: 'Cherry', turn_detection: { create_response: false, interrupt_response: false }, modalities: ['text', 'audio'] });
    engine.appendAudio(new Uint8Array([0, 1]));
    await vi.waitFor(() => expect(test.received.at(-1)).toMatchObject({ type: 'input_audio_buffer.append', audio: 'AAE=' }));
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Hello' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Hello' });
    await vi.waitFor(() => expect(test.record).toHaveBeenCalledOnce());
  });

  it('waits for playback and stops late audio after a tail interruption', async () => {
    const test = await setup();
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Hello' });
    test.emit({ type: 'response.created', response: { id: 'r1' } });
    test.emit({ type: 'response.audio_transcript.delta', response_id: 'r1', delta: 'Hello' });
    test.emit({ type: 'response.audio.delta', response_id: 'r1', delta: Buffer.alloc(24000).toString('base64') });
    test.emit({ type: 'response.done', response: { id: 'r1', status: 'completed' } });
    await vi.waitFor(() => expect(test.sendAudio).toHaveBeenCalledTimes(25));
    expect(test.send.mock.calls.some(([type]) => type === 'response.done')).toBe(false);
    expect(engine.cancel('r1', 'client_cancelled')).toBe(true);
    test.emit({ type: 'response.audio.delta', response_id: 'r1', delta: Buffer.alloc(24000).toString('base64') });
    engine.acknowledge('r1', 500);
    await vi.waitFor(() => expect(test.record).toHaveBeenCalledWith(expect.objectContaining({ interrupted: true, text: 'Hello' })));
    expect(test.sendAudio).toHaveBeenCalledTimes(25);
    expect(test.received.some((event) => event.type === 'response.cancel')).toBe(false);
  });

  it('cancels generation only once and records completed playback', async () => {
    const test = await setup();
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Hello' });
    test.emit({ type: 'response.created', response: { id: 'r1' } });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('response.created', { responseId: 'r1' }));
    engine.cancel('r1', 'client_cancelled'); engine.cancel('r1', 'client_cancelled');
    await vi.waitFor(() => expect(test.received.filter((event) => event.type === 'response.cancel')).toHaveLength(1));
    test.emit({ type: 'error', error: { type: 'invalid_request_error', message: 'Conversation has none active response' } });
    test.emit({ type: 'input_audio_buffer.cleared' });
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'fresh-r2' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'fresh-r2', transcript: 'Next question' });
    test.emit({ type: 'response.created', response: { id: 'r2' } });
    test.emit({ type: 'response.audio_transcript.delta', response_id: 'r2', delta: 'Second' });
    test.emit({ type: 'response.audio.delta', response_id: 'r2', delta: Buffer.alloc(24000).toString('base64') });
    test.emit({ type: 'response.done', response: { id: 'r2', status: 'completed' } });
    await vi.waitFor(() => expect(test.sendAudio).toHaveBeenCalledTimes(25));
    engine.acknowledge('r2', 500);
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('response.done', { responseId: 'r2', audio: true, finishReason: 'completed' }));
    expect(test.record).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'r2', interrupted: false }));
    expect(test.send.mock.calls.some(([type]) => type === 'session.error')).toBe(false);
  });
  it('discards pre-mute input and late replies while preserving current playback', async () => {
    const test = await setup(undefined, false);
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Hello' });
    test.emit({ type: 'response.created', response: { id: 'current' } });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('response.created', { responseId: 'current' }));
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'partial' });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('input.speech_started', { utteranceId: 'partial' }));
    engine.setInputMuted(true);
    await vi.waitFor(() => expect(test.received.some((event) => event.type === 'input_audio_buffer.clear')).toBe(true));
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'partial', transcript: 'Do not submit' });
    test.emit({ type: 'response.created', response: { id: 'late' } });
    test.emit({ type: 'input_audio_buffer.cleared' });
    engine.setInputMuted(false);
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'fresh' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'fresh', transcript: 'Hello' });
    await vi.waitFor(() => expect(test.record).toHaveBeenCalledWith(expect.objectContaining({ itemId: 'fresh' })));
    expect(test.record.mock.calls.some(([entry]) => entry.itemId === 'partial')).toBe(false);
    expect(test.send.mock.calls.some(([type]) => type === 'response.cancelled')).toBe(false);
    expect(test.send.mock.calls.some(([type, payload]) => type === 'response.created' && payload.responseId === 'late')).toBe(false);
  });

  it('waits for transcript writes before finishing close', async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    const test = await setup(() => pending);
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Keep this across calls' });
    await vi.waitFor(() => expect(test.record).toHaveBeenCalledOnce());
    let finished = false;
    const closing = Promise.resolve(engine.close()).then(() => { finished = true; });
    await Promise.resolve();
    expect(finished).toBe(false);
    release();
    await closing;
    expect(finished).toBe(true);
  });

  it('buffers a fast ten-second reply while waiting for actual playback', async () => {
    const test = await setup();
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Hello' });
    test.emit({ type: 'response.created', response: { id: 'long-reply' } });
    for (let index = 0; index < 20; index++) {
      test.emit({ type: 'response.audio.delta', response_id: 'long-reply', delta: Buffer.alloc(24_000, index).toString('base64') });
    }
    test.emit({ type: 'response.done', response: { id: 'long-reply', status: 'completed' } });
    await vi.waitFor(() => expect(test.sendAudio.mock.calls.length).toBeGreaterThanOrEqual(4));
    expect(test.send.mock.calls.filter(([type]) => type === 'session.error')).toEqual([]);
    expect(test.send.mock.calls.some(([type]) => type === 'response.done')).toBe(false);
    let played = 0;
    for (let count = 100; count <= 500; count += 100) {
      await vi.waitFor(() => expect(test.sendAudio).toHaveBeenCalledTimes(count));
      played = test.sendAudio.mock.calls.reduce((sum, [, bytes]) => sum + bytes.length, 0);
      engine.acknowledge('long-reply', played / 48);
    }
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('response.done', expect.objectContaining({ responseId: 'long-reply' })));
    expect(played).toBe(480_000);
    expect(Buffer.concat(test.sendAudio.mock.calls.map(([, bytes]) => bytes))).toEqual(Buffer.concat(Array.from({ length: 20 }, (_, index) => Buffer.alloc(24_000, index))));
    expect(test.send.mock.calls.filter(([type]) => type === 'session.error')).toEqual([]);
  });

  it('interrupts queued speech without closing the call or playing stale audio', async () => {
    const test = await setup();
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Hello' });
    test.emit({ type: 'response.created', response: { id: 'old' } });
    for (let index = 0; index < 20; index++) test.emit({ type: 'response.audio.delta', response_id: 'old', delta: Buffer.alloc(24_000).toString('base64') });
    await vi.waitFor(() => expect(test.sendAudio).toHaveBeenCalledTimes(100));
    expect(engine.cancel('old', 'client_cancelled')).toBe(true);
    const oldSent = test.sendAudio.mock.calls.length;
    test.emit({ type: 'response.audio.delta', response_id: 'old', delta: Buffer.alloc(24_000).toString('base64') });
    test.emit({ type: 'input_audio_buffer.cleared' });
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'fresh-new' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'fresh-new', transcript: 'Next question' });
    test.emit({ type: 'response.created', response: { id: 'new' } });
    test.emit({ type: 'response.audio.delta', response_id: 'new', delta: Buffer.alloc(24_000).toString('base64') });
    test.emit({ type: 'response.done', response: { id: 'new', status: 'completed' } });
    await vi.waitFor(() => expect(test.sendAudio).toHaveBeenCalledTimes(oldSent + 25));
    expect(test.sendAudio.mock.calls.at(-1)![0]).toBe('new');
    engine.acknowledge('new', 500);
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('response.done', expect.objectContaining({ responseId: 'new' })));
    expect(test.send.mock.calls.filter(([type]) => type === 'session.error')).toEqual([]);
  });

  it('bounds excessive output by stopping only the reply and accepts the next turn', async () => {
    const test = await setup();
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Hello' });
    test.emit({ type: 'response.created', response: { id: 'excessive' } });
    for (let index = 0; index < 130; index++) test.emit({ type: 'response.audio.delta', response_id: 'excessive', delta: Buffer.alloc(24_000).toString('base64') });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('session.error', expect.objectContaining({ code: 'RESPONSE_FAILED', recoverable: true })));
    expect(test.send.mock.calls.filter(([type, payload]) => type === 'session.error' && !payload.recoverable)).toEqual([]);
    await vi.waitFor(() => expect(test.received.filter((event) => event.type === 'response.cancel')).toHaveLength(1));
    test.emit({ type: 'response.created', response: { id: 'next' } });
    test.emit({ type: 'response.audio_transcript.delta', response_id: 'next', delta: 'Still here.' });
    test.emit({ type: 'response.done', response: { id: 'next', status: 'completed' } });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('response.done', expect.objectContaining({ responseId: 'next' })));
    expect(test.record).toHaveBeenCalledWith(expect.objectContaining({ text: 'Still here.' }));
  });

  it('reports invalid provider audio with a specific error and diagnostic reference', async () => {
    const test = await setup();
    test.emit({ type: 'response.created', response: { id: 'invalid' } });
    test.emit({ type: 'response.audio.delta', response_id: 'invalid', delta: 'invalid audio content' });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('session.error', expect.objectContaining({ code: 'OMNI_INVALID_AUDIO', recoverable: false })));
    const message = test.send.mock.calls.find(([type]) => type === 'session.error')![1].message;
    expect(message).toContain('test-call');
    expect(message).toContain('invalid audio');
    expect(message).not.toContain('invalid audio content');
  });

  it('keeps the call connected when playback acknowledgements stall', async () => {
    const test = await setup();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'u1', transcript: 'Hello' });
    test.emit({ type: 'response.created', response: { id: 'stalled' } });
    test.emit({ type: 'response.audio.delta', response_id: 'stalled', delta: Buffer.alloc(24_000).toString('base64') });
    test.emit({ type: 'response.done', response: { id: 'stalled', status: 'completed' } });
    await vi.waitFor(() => expect(test.sendAudio).toHaveBeenCalledTimes(25));
    await vi.advanceTimersByTimeAsync(15_001);
    expect(test.send).toHaveBeenCalledWith('session.error', expect.objectContaining({ recoverable: true, code: 'RESPONSE_FAILED' }));
    expect(test.send.mock.calls.filter(([type, payload]) => type === 'session.error' && !payload.recoverable)).toEqual([]);
    vi.useRealTimers();
    test.emit({ type: 'response.created', response: { id: 'after-stall' } });
    test.emit({ type: 'response.done', response: { id: 'after-stall', status: 'completed' } });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('response.done', expect.objectContaining({ responseId: 'after-stall' })));
  });

  it('does not permanently leak pendingInputs when an uncommitted Higgs utterance is superseded', async () => {
    const outcome = Promise.withResolvers<VoiceAgentEvent>();
    const broker = {
      delegate: vi.fn(async () => ({
        taskId: 'task-leak',
        runId: 'run-leak',
        events: (async function* () {
          yield { type: 'assistant_delta', payload: { delta: '最新模型：AmphionLive、Qwen-Audio-3.1-Live、GPT-Live-1.1。' } };
          yield await outcome.promise;
        })(),
      })),
      cancel: vi.fn(async () => true),
    };
    const test = await setup(undefined, true, false, 'boson', undefined, broker);
    // Stray noise triggers speech_started without ever producing a transcript.
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'noise-1' });
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'noise-1' });
    // Real user turn supersedes noise-1 with a new item_id.
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'real-1' });
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'real-1' });
    test.emit({ type: 'input_audio_buffer.committed', item_id: 'real-1' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'real-1', transcript: '查一下最新全双工语音模型。' });
    test.emit({ type: 'response.created', response: { id: 'r-call' } });
    const call = { type: 'function_call', call_id: 'call-leak', name: 'agent_execute', arguments: '{"task":"查一下最新全双工语音模型"}' };
    test.emit({ ...call, type: 'response.function_call_arguments.done', response_id: 'r-call' });
    test.emit({ type: 'response.done', response: { id: 'r-call', status: 'completed', output: [call] } });
    await vi.waitFor(() => expect(broker.delegate).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(test.received.some(e => e.type === 'conversation.item.create' && e.item?.type === 'function_call_output')).toBe(true));
    // Acknowledge running output and settle ack response.
    test.emit({ type: 'conversation.item.added', item: { type: 'function_call_output', call_id: 'call-leak' } });
    await vi.waitFor(() => expect(test.received.filter(e => e.type === 'response.create')).toHaveLength(1));
    test.emit({ type: 'response.created', response: { id: 'r-ack' } });
    test.emit({ type: 'response.done', response: { id: 'r-ack', status: 'completed' } });

    // Complete task: pendingInputs must NOT be stuck on noise-1, so result AND response.create both deliver!
    outcome.resolve({ type: 'run_end', payload: { status: 'completed' } });
    await vi.waitFor(() => expect(test.received).toContainEqual(expect.objectContaining({
      type: 'conversation.item.create',
      item: expect.objectContaining({
        type: 'message',
        content: [expect.objectContaining({ text: expect.stringContaining('AmphionLive') })],
      }),
    })));
    test.emit({ type: 'conversation.item.added', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'ok' }] } });
    await vi.waitFor(() => expect(test.received.filter(e => e.type === 'response.create')).toHaveLength(2));
  });

  it('prunes a stale uncommitted Higgs speech_started so conversation idle and deferred responses recover', async () => {
    const test = await setup(undefined, true, false, 'boson');
    vi.useFakeTimers();
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'cough' });
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'cough' });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('input.speech_stopped', { utteranceId: 'cough' }));
    expect(engine.isConversationIdle?.()).toBe(false);
    await vi.advanceTimersByTimeAsync(3_100);
    expect(engine.isConversationIdle?.()).toBe(true);
  });

  it('injects cleaned agent_execute results into upstream context immediately even while user is speaking, deferring only response.create', async () => {
    const outcome = Promise.withResolvers<VoiceAgentEvent>();
    const broker = {
      delegate: vi.fn(async () => ({
        taskId: 'task-race',
        runId: 'run-race',
        events: (async function* () {
          yield {
            type: 'assistant_delta',
            payload: {
              delta: [
                '截至 2026 年 12 月 15 日：',
                '| 近期更新 | 关键信息 |',
                '| --- | --- |',
                '| **12月8日 · AmphionLive** | 公开框架。[论文](https://arxiv.org/abs/2612.01234) |',
                '| **11月19日 · GPT-Live-1.1** | 全双工升级。[系统卡](https://openai.com/gpt-live-1-1) |',
              ].join('\n'),
            },
          };
          yield await outcome.promise;
        })(),
      })),
      cancel: vi.fn(async () => true),
    };
    const test = await setup(undefined, true, false, 'boson', undefined, broker);
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'q1' });
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'q1' });
    test.emit({ type: 'input_audio_buffer.committed', item_id: 'q1' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'q1', transcript: '帮我查全双工语音模型' });
    test.emit({ type: 'response.created', response: { id: 'r1' } });
    // Ada speaks her intention in the same response as agent_execute.
    test.emit({ type: 'response.output_audio.delta', response_id: 'r1', item_id: 'spoken-1', content_index: 0, delta: Buffer.alloc(960, 1).toString('base64') });
    const call = { type: 'function_call', call_id: 'call-race', name: 'agent_execute', arguments: '{"task":"查全双工语音模型"}' };
    test.emit({ ...call, type: 'response.function_call_arguments.done', response_id: 'r1' });
    test.emit({ type: 'response.done', response: { id: 'r1', status: 'completed', output: [call] } });
    await vi.waitFor(() => expect(test.sendAudio).toHaveBeenCalled());
    engine.acknowledge('r1', 20);
    await vi.waitFor(() => expect(broker.delegate).toHaveBeenCalledOnce());
    // Wait briefly: because Ada already spoke in r1, function_call_output must NOT trigger a redundant response.create.
    await vi.waitFor(() => expect(test.received.some(e => e.type === 'conversation.item.create' && e.item?.type === 'function_call_output')).toBe(true));
    test.emit({ type: 'conversation.item.added', item: { type: 'function_call_output', call_id: 'call-race' } });
    await realDelay(40);
    expect(test.received.filter(e => e.type === 'response.create')).toHaveLength(0);

    // User starts speaking right when the task finishes!
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'q2' });
    await vi.waitFor(() => expect(test.send).toHaveBeenCalledWith('input.speech_started', { utteranceId: 'q2' }));
    outcome.resolve({ type: 'run_end', payload: { status: 'completed' } });

    // Context item MUST be injected immediately so the model sees it for q2, while response.create stays deferred!
    await vi.waitFor(() => expect(test.received.some(
      e => e.type === 'conversation.item.create' && e.item?.type === 'message'
        && e.item.content?.[0]?.text?.includes('AmphionLive'),
    )).toBe(true));
    const injected = test.received.find(
      e => e.type === 'conversation.item.create' && e.item?.type === 'message'
        && e.item.content?.[0]?.text?.includes('AmphionLive'),
    )!.item.content[0].text as string;
    expect(injected).toContain('authoritative retrieved facts');
    expect(injected).toContain('GPT-Live-1.1');
    expect(injected).not.toContain('https://arxiv.org');
    expect(injected).not.toContain('| --- |');
    expect(test.received.filter(e => e.type === 'response.create')).toHaveLength(0);
    expect(engine.ownedTaskRunIds?.().has('run-race')).toBe(true);
  });

  it('skips redundant session.update when instructions are unchanged and retains tools when instructions update', async () => {
    const broker = { delegate: vi.fn(), cancel: vi.fn(async () => true) };
    const test = await setup(undefined, true, false, 'boson', undefined, broker);
    expect(test.received.filter(e => e.type === 'session.update')).toHaveLength(1);
    expect(engine.updateContext?.('Test', '{"recentTurns":[{"role":"user","text":"外部消息"}]}')).toBe(true);
    await vi.waitFor(() => expect(test.received.some(e => e.type === 'conversation.item.create')).toBe(true));
    expect(test.received.filter(e => e.type === 'session.update')).toHaveLength(1);
    expect(engine.updateContext?.('Updated instructions', '')).toBe(true);
    await vi.waitFor(() => expect(test.received.filter(e => e.type === 'session.update')).toHaveLength(2));
    expect(test.received.filter(e => e.type === 'session.update').at(-1)?.session.tools).toHaveLength(4);
  });

  it('injects agent results while muted and triggers response.create once unmuted', async () => {
    const outcome = Promise.withResolvers<VoiceAgentEvent>();
    const broker = {
      delegate: vi.fn(async () => ({
        taskId: 'task-muted',
        runId: 'run-muted',
        events: (async function* () {
          yield { type: 'assistant_delta', payload: { delta: '已查到 AmphionLive 与 GPT-Live-1.1。' } };
          yield await outcome.promise;
        })(),
      })),
      cancel: vi.fn(async () => true),
    };
    const test = await setup(undefined, true, false, 'boson', undefined, broker);
    test.emit({ type: 'input_audio_buffer.speech_started', item_id: 'm1' });
    test.emit({ type: 'input_audio_buffer.speech_stopped', item_id: 'm1' });
    test.emit({ type: 'input_audio_buffer.committed', item_id: 'm1' });
    test.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'm1', transcript: '帮我查全双工语音模型。' });
    test.emit({ type: 'response.created', response: { id: 'rm1' } });
    test.emit({ type: 'response.output_audio.delta', response_id: 'rm1', item_id: 'sm1', content_index: 0, delta: Buffer.alloc(960, 1).toString('base64') });
    const call = { type: 'function_call', call_id: 'cm1', name: 'agent_execute', arguments: '{"task":"查一下"}' };
    test.emit({ ...call, type: 'response.function_call_arguments.done', response_id: 'rm1' });
    test.emit({ type: 'response.done', response: { id: 'rm1', status: 'completed', output: [call] } });
    await vi.waitFor(() => expect(test.sendAudio).toHaveBeenCalled());
    engine.acknowledge('rm1', 20);
    await vi.waitFor(() => expect(broker.delegate).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(test.received.some(e => e.type === 'conversation.item.create' && e.item?.type === 'function_call_output')).toBe(true));
    test.emit({ type: 'conversation.item.added', item: { type: 'function_call_output', call_id: 'cm1' } });

    engine.setInputMuted(true);
    await vi.waitFor(() => expect(test.received.some(e => e.type === 'input_audio_buffer.clear')).toBe(true));
    test.emit({ type: 'input_audio_buffer.cleared' });
    outcome.resolve({ type: 'run_end', payload: { status: 'completed' } });
    await vi.waitFor(() => expect(test.received.some(
      e => e.type === 'conversation.item.create' && e.item?.content?.[0]?.text?.includes('AmphionLive'),
    )).toBe(true));
    test.emit({ type: 'conversation.item.added', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'ok' }] } });
    await realDelay(40);
    expect(test.received.filter(e => e.type === 'response.create')).toHaveLength(0);

    engine.setInputMuted(false);
    await vi.waitFor(() => expect(test.received.filter(e => e.type === 'response.create')).toHaveLength(1));
  });

});
