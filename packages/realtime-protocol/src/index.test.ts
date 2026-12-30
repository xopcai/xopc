import { describe, expect, it } from 'vitest';

import {
  REALTIME_CAPABILITIES,
  REALTIME_PROTOCOL_VERSION,
  parseClientRealtimeMessage,
  parseClientRealtimeJsonFrame,
  parseServerRealtimeMessage,
} from './index.js';

describe('realtime protocol', () => {
  it('parses a valid subscription message', () => {
    expect(parseClientRealtimeMessage({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.subscribe',
      sentAt: Date.now(),
      payload: { subscriptions: [{ topic: 'run:r1', afterSeq: 12 }] },
    }).kind).toBe('realtime.subscribe');
  });

  it('ignores unknown fields from newer peers', () => {
    const client = parseClientRealtimeMessage({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.ping',
      sentAt: Date.now(),
      payload: { futurePayloadField: true },
      futureEnvelopeField: true,
    });
    expect(client).not.toHaveProperty('futureEnvelopeField');
    expect(client.payload).not.toHaveProperty('futurePayloadField');

    expect(parseServerRealtimeMessage({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.pong',
      sentAt: Date.now(),
      payload: { futurePayloadField: true },
      futureEnvelopeField: true,
    }).kind).toBe('realtime.pong');
  });

  it('still rejects incompatible versions, kinds, and known field types', () => {
    const base = {
      messageId: crypto.randomUUID(),
      sentAt: Date.now(),
      payload: {},
    };
    expect(() => parseClientRealtimeMessage({ ...base, protocolVersion: 99, kind: 'realtime.ping' })).toThrow();
    expect(() => parseClientRealtimeMessage({ ...base, protocolVersion: REALTIME_PROTOCOL_VERSION, kind: 'future.message' })).toThrow();
    expect(() => parseClientRealtimeMessage({
      ...base,
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      kind: 'realtime.subscribe',
      payload: { subscriptions: [{ topic: 42 }] },
    })).toThrow();
  });

  it('limits environment updates to settings and acknowledges their sequence', () => {
    const base = { protocolVersion: REALTIME_PROTOCOL_VERSION, messageId: crypto.randomUUID(), sentAt: Date.now() };
    const environment = { sequence: 2, timezone: 'Asia/Shanghai', locale: 'zh-CN' };
    const ping = (data: unknown) => parseClientRealtimeMessage({ ...base, kind: 'realtime.ping',
      payload: { availability: 'foreground', environment: data } });
    expect(ping(environment).payload).toMatchObject({ environment });
    expect(() => ping({ ...environment, endpointId: 'another-device' })).toThrow();
    expect(() => ping({ ...environment, sequence: 0 })).toThrow();
    expect(parseServerRealtimeMessage({ ...base, kind: 'realtime.pong',
      payload: { environmentSequence: 2 } }).payload).toEqual({ environmentSequence: 2 });
  });

  it('carries tool and context availability on a single ping', () => {
    const ping = (contextAvailability: string) => parseClientRealtimeMessage({
      protocolVersion: REALTIME_PROTOCOL_VERSION, messageId: crypto.randomUUID(), kind: 'realtime.ping',
      sentAt: Date.now(), payload: { availability: 'foreground', contextAvailability },
    });
    expect(ping('background').payload).toEqual({ availability: 'foreground', contextAvailability: 'background' });
    expect(() => ping('offline')).toThrow();
  });

  it('accepts optional capability negotiation fields', () => {
    const message = parseClientRealtimeMessage({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.hello',
      sentAt: Date.now(),
      payload: {
        ticket: 'x'.repeat(32),
        clientId: 'client',
        clientKind: 'web',
        subscriptions: [],
        capabilities: [...REALTIME_CAPABILITIES],
      },
    });
    expect(message).toMatchObject({ kind: 'realtime.hello', payload: { capabilities: REALTIME_CAPABILITIES } });
  });

  it('enforces the frame size before parsing JSON', () => {
    expect(() => parseClientRealtimeJsonFrame(`"${'x'.repeat(256 * 1024)}"`)).toThrow(/exceeds/);
  });

  it('supports optional availability on ping and backgroundHeartbeatTimeoutMs on ready', () => {
    const ping = parseClientRealtimeMessage({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.ping',
      sentAt: Date.now(),
      payload: { availability: 'background' },
    });
    expect(ping.kind === 'realtime.ping' ? ping.payload.availability : undefined).toBe('background');

    const ready = parseServerRealtimeMessage({
      protocolVersion: REALTIME_PROTOCOL_VERSION,
      messageId: crypto.randomUUID(),
      kind: 'realtime.ready',
      sentAt: Date.now(),
      payload: {
        connectionId: crypto.randomUUID(),
        heartbeatIntervalMs: 15_000,
        heartbeatTimeoutMs: 45_000,
        backgroundHeartbeatTimeoutMs: 120_000,
        negotiatedCapabilities: ['realtime.background-keepalive.v1'],
      },
    });
    expect(ready.kind === 'realtime.ready' ? ready.payload.backgroundHeartbeatTimeoutMs : undefined).toBe(120_000);
  });

  it('supports direct-auth ticketless hello, catalog hash, environment, and realtime commands', () => {
    const base = { protocolVersion: REALTIME_PROTOCOL_VERSION, messageId: crypto.randomUUID(), sentAt: Date.now() };
    const hello = parseClientRealtimeMessage({
      ...base,
      kind: 'realtime.hello',
      payload: {
        clientId: 'ios:device-1',
        clientKind: 'ios',
        subscriptions: [{ topic: 'sessions', afterSeq: 4, view: 'compact' }],
        capabilities: ['realtime.direct-auth.v1', 'realtime.chat-commands.v1', 'realtime.catalog-hash.v1'],
        providerCatalogHash: 'sha256:abcdef1234567890',
        environment: { sequence: 1, timezone: 'Asia/Shanghai', locale: 'zh-CN' },
      },
    });
    expect(hello.kind).toBe('realtime.hello');
    if (hello.kind === 'realtime.hello') {
      expect(hello.payload.ticket).toBeUndefined();
      expect(hello.payload.providerCatalogHash).toBe('sha256:abcdef1234567890');
    }

    const command = parseClientRealtimeMessage({
      ...base,
      kind: 'realtime.command',
      payload: { commandId: 'cmd-1', command: 'chat.abort', payload: { runId: 'run-1' } },
    });
    expect(command.kind).toBe('realtime.command');

    const ready = parseServerRealtimeMessage({
      ...base,
      kind: 'realtime.ready',
      payload: {
        connectionId: crypto.randomUUID(),
        heartbeatIntervalMs: 15_000,
        heartbeatTimeoutMs: 45_000,
        serverTime: Date.now(),
        authMode: 'direct',
        catalogRequired: false,
      },
    });
    expect(ready.kind === 'realtime.ready' ? ready.payload.authMode : undefined).toBe('direct');
    expect(ready.kind === 'realtime.ready' ? ready.payload.catalogRequired : undefined).toBe(false);

    const ack = parseServerRealtimeMessage({
      ...base,
      kind: 'realtime.command.ack',
      payload: { commandId: 'cmd-1', ok: true, result: { aborted: true } },
    });
    expect(ack.kind === 'realtime.command.ack' ? ack.payload.ok : false).toBe(true);
  });
});
