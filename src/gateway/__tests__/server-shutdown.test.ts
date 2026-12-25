import type { Socket } from 'node:net';

import type { ServerType } from '@hono/node-server';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { getTunnelService } from '../../tunnel/tunnel-service.js';
import { getP2pLinkService } from '../../p2p-link/p2p-link-service.js';
import { GatewayServer } from '../server.js';

describe('GatewayServer shutdown', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('destroys upgraded sockets that keep the HTTP close callback pending', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});

    let finishClose: (() => void) | undefined;
    const rawServer = {
      close: vi.fn((callback: () => void) => {
        finishClose = callback;
      }),
      closeAllConnections: vi.fn(),
    } as unknown as ServerType;
    const socket = { destroy: vi.fn() } as unknown as Socket;
    let finishServiceStop: (() => void) | undefined;
    const service = {
      stop: vi.fn(
        () => new Promise<void>((resolve) => {
          finishServiceStop = resolve;
        }),
      ),
    };
    const gateway = Object.create(GatewayServer.prototype) as GatewayServer;
    Object.assign(gateway, {
      server: rawServer,
      extraServers: [],
      serverSockets: new Map([[rawServer, new Set([socket])]]),
      service,
    });

    const stopping = gateway.stop();

    expect(rawServer.close).toHaveBeenCalledOnce();
    expect(service.stop).toHaveBeenCalledOnce();

    await vi.advanceTimersByTimeAsync(2000);
    expect(rawServer.closeAllConnections).toHaveBeenCalledOnce();
    expect(socket.destroy).toHaveBeenCalledOnce();

    finishServiceStop!();
    finishClose!();
    await stopping;
  });

  it('closes tunnel and p2p ingress sockets before awaiting daemon shutdowns in parallel', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const events: string[] = [];

    const makeServer = (label: string) => {
      const socket = { destroy: vi.fn(() => events.push(`${label}:socket-destroy`)) } as unknown as Socket;
      const server = {
        close: vi.fn((callback: () => void) => callback()),
        closeAllConnections: vi.fn(() => events.push(`${label}:closeAll`)),
      } as unknown as ServerType;
      return { server, socket };
    };

    const primary = makeServer('primary');
    const tunnel = makeServer('tunnel');
    const p2p = makeServer('p2p');

    let resolveTunnel!: () => void;
    let resolveP2p!: () => void;
    vi.spyOn(getTunnelService(), 'shutdown').mockImplementation(
      () => new Promise<void>((resolve) => {
        events.push('tunnel:shutdown-start');
        resolveTunnel = resolve;
      }),
    );
    vi.spyOn(getP2pLinkService(), 'shutdown').mockImplementation(
      () => new Promise<void>((resolve) => {
        events.push('p2p:shutdown-start');
        resolveP2p = resolve;
      }),
    );

    const service = { stop: vi.fn(async () => { events.push('service:stop'); }) };
    const gateway = Object.create(GatewayServer.prototype) as GatewayServer;
    Object.assign(gateway, {
      server: primary.server,
      tunnelServer: tunnel.server,
      p2pServer: p2p.server,
      extraServers: [],
      serverSockets: new Map([
        [primary.server, new Set([primary.socket])],
        [tunnel.server, new Set([tunnel.socket])],
        [p2p.server, new Set([p2p.socket])],
      ]),
      service,
    });

    const stopping = gateway.stop();
    await Promise.resolve();

    // Both external ingress servers had their sockets closed BEFORE daemon shutdowns began,
    // and both daemon shutdowns started in parallel before service.stop().
    expect(events.indexOf('tunnel:socket-destroy')).toBeGreaterThanOrEqual(0);
    expect(events.indexOf('p2p:socket-destroy')).toBeGreaterThanOrEqual(0);
    expect(events.indexOf('tunnel:shutdown-start')).toBeGreaterThan(events.indexOf('tunnel:socket-destroy'));
    expect(events.indexOf('p2p:shutdown-start')).toBeGreaterThan(events.indexOf('p2p:socket-destroy'));
    expect(events).not.toContain('service:stop');

    resolveTunnel();
    resolveP2p();
    await stopping;
    expect(events).toContain('service:stop');
  });
});
