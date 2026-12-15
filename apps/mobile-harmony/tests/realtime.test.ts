import { DEVICE_TOOL_CATALOG_JSON } from '../entry/src/main/ets/common/deviceToolCatalog';
import { describe, expect, it } from 'vitest';
import { endpointHelloSigningPayload } from '../../../packages/endpoint-tools-protocol/src/index';
import {
  classifyRouteKind, computeRetryDelayMs, endpointProof, isLoopbackOrigin, probeTimeoutMs,
  resolveNetworkStatus, shouldTolerateProbeMiss, XopcCursors
} from '../entry/src/main/ets/common/realtimeProtocol';

describe('Harmony realtime protocol', () => {
  it('signs exactly the canonical endpoint hello', () => {
    const hello = {
      principalId: 'device', endpointId: 'harmonyos:device', connectionInstanceId: 'uuid',
      displayName: '中文 "phone"', kind: 'mobile' as const, platform: 'harmonyos', appVersion: '0.1.0',
      availability: 'foreground' as const, nonce: 'nonce', signedAt: 123, signature: 'ignored', tools: [],
    };
    expect(endpointProof(hello)).toBe(endpointHelloSigningPayload(hello));
    const withTools = { ...hello, tools: JSON.parse(DEVICE_TOOL_CATALOG_JSON) };
    expect(endpointProof(withTools)).toBe(endpointHelloSigningPayload(withTools));
  });

  it('retains reconnect cursors and suppresses duplicates and unsolicited topics', () => {
    const cursors = new XopcCursors();
    cursors.add('run:one');
    expect(cursors.accept('run:one', 1)).toBe(true);
    expect(cursors.accept('run:one', 1)).toBe(false);
    expect(cursors.accept('run:unknown', 1)).toBe(false);
    expect(cursors.accept('run:one', NaN)).toBe(false);
    cursors.add('run:one');
    expect(cursors.snapshot()).toEqual([{ topic: 'run:one', afterSeq: 1, view: 'compact' }]);
    cursors.remove('run:one');
    expect(cursors.snapshot()).toEqual([]);
  });

  it('tracks atomic cursor ownerGen, syncState transitions, and non-advancing canAccept/commit', () => {
    const cursors = new XopcCursors();
    const gen1 = cursors.add('run:a', 2);
    expect(cursors.stateOf('run:a')).toEqual({
      topic: 'run:a', syncState: 'synchronizing', afterSeq: 2, ownerGen: gen1, hasData: false, error: undefined,
    });
    expect(cursors.canAccept('run:a', 3, gen1)).toBe(true);
    expect(cursors.seqOf('run:a')).toBe(2);
    expect(cursors.commit('run:a', 3, gen1 + 1)).toBe(false);
    expect(cursors.seqOf('run:a')).toBe(2);
    expect(cursors.commit('run:a', 3, gen1)).toBe(true);
    expect(cursors.seqOf('run:a')).toBe(3);

    expect(cursors.rebase('run:a', 5, gen1 + 1)).toBe(false);
    expect(cursors.rebase('run:a', 5, gen1)).toBe(true);
    expect(cursors.stateOf('run:a')?.syncState).toBe('live');

    expect(cursors.markSyncError('run:a', 'FORBIDDEN_TOPIC', undefined, gen1)).toBe(true);
    expect(cursors.stateOf('run:a')).toMatchObject({ syncState: 'cached', error: 'FORBIDDEN_TOPIC' });

    cursors.remove('run:a');
    const gen2 = cursors.add('run:a', 0);
    expect(gen2).toBeGreaterThan(gen1);
    expect(cursors.canAccept('run:a', 1, gen1)).toBe(false);
    expect(cursors.commit('run:a', 1, gen1)).toBe(false);
    expect(cursors.markSyncError('run:a', 'TOO_MANY_SUBSCRIPTIONS', false, gen2)).toBe(true);
    expect(cursors.stateOf('run:a')).toMatchObject({ syncState: 'empty', error: 'TOO_MANY_SUBSCRIPTIONS' });
  });

  it('computes jittered backoff, first established loss, loopback status, and probe timeouts', () => {
    expect(computeRetryDelayMs(0, true, 0)).toBe(125);
    expect(computeRetryDelayMs(0, true, 1)).toBe(250);
    expect(computeRetryDelayMs(0, false, 0)).toBe(1000);
    expect(computeRetryDelayMs(0, false, 1)).toBe(2000);
    expect(computeRetryDelayMs(1, true, 0)).toBe(2000);
    expect(computeRetryDelayMs(1, true, 1)).toBe(4000);
    expect(computeRetryDelayMs(10, false, 0)).toBe(150000);
    expect(computeRetryDelayMs(10, false, 1)).toBe(300000);
    expect(computeRetryDelayMs(10, false, 0, true)).toBe(7500);
    expect(computeRetryDelayMs(10, false, 1, true)).toBe(15000);

    expect(isLoopbackOrigin('http://127.0.0.1:8080')).toBe(true);
    expect(isLoopbackOrigin('http://127.0.0.2:3000')).toBe(true);
    expect(isLoopbackOrigin('https://localhost:3000')).toBe(true);
    expect(isLoopbackOrigin('http://app.localhost:3000')).toBe(true);
    expect(isLoopbackOrigin('https://[::1]:8443')).toBe(true);
    expect(isLoopbackOrigin('http://[0:0:0:0:0:0:0:1]:3000')).toBe(true);
    expect(isLoopbackOrigin('http://127.example.com:3000')).toBe(false);
    expect(isLoopbackOrigin('http://127.0.0.256:3000')).toBe(false);
    expect(isLoopbackOrigin('http://notlocalhost:3000')).toBe(false);
    expect(isLoopbackOrigin('https://gateway.example')).toBe(false);

    expect(classifyRouteKind('http://127.0.0.2:3000')).toBe('loopback');
    expect(classifyRouteKind('http://app.localhost:3000')).toBe('loopback');
    expect(classifyRouteKind('http://[0:0:0:0:0:0:0:1]:3000')).toBe('loopback');
    expect(classifyRouteKind('http://100.64.0.1:18790')).toBe('lan');
    expect(classifyRouteKind('http://100.127.255.254:18790')).toBe('lan');
    expect(classifyRouteKind('http://100.63.255.254:18790')).toBe('remote');
    expect(classifyRouteKind('http://169.254.1.1:18790')).toBe('lan');
    expect(classifyRouteKind('http://[fe80::1]:18790')).toBe('lan');
    expect(classifyRouteKind('http://[fc00::1]:18790')).toBe('lan');
    expect(classifyRouteKind('http://[fd12:3456::1]:18790')).toBe('lan');
    expect(classifyRouteKind('http://[fec0::1]:18790')).toBe('remote');
    expect(classifyRouteKind('http://127.example.com:3000')).toBe('remote');

    expect(resolveNetworkStatus('offline', true)).toBe('unknown');
    expect(resolveNetworkStatus('offline', false)).toBe('offline');
    expect(resolveNetworkStatus('online', true)).toBe('online');

    expect(probeTimeoutMs('application-active', 'remote')).toBe(15000);
    expect(probeTimeoutMs('application-active-long', 'remote')).toBe(3000);
    expect(probeTimeoutMs('application-active-long', 'lan')).toBe(1500);
    expect(probeTimeoutMs('application-active-probe', 'loopback')).toBe(3000);
    expect(probeTimeoutMs('application-active-probe', 'lan')).toBe(3000);
    expect(probeTimeoutMs('application-active-probe', 'remote')).toBe(15000);
    expect(probeTimeoutMs('network-changed', 'remote')).toBe(15000);
    expect(probeTimeoutMs('network-changed', 'remote', 'online')).toBe(15000);
    expect(probeTimeoutMs('network-changed', 'remote', 'online', true)).toBe(3000);
    expect(probeTimeoutMs('network-changed', 'remote', 'offline')).toBe(3000);
    expect(probeTimeoutMs('network-changed', 'lan', 'online')).toBe(3000);
    expect(probeTimeoutMs('network-changed', 'loopback', 'unknown')).toBe(3000);
    expect(probeTimeoutMs('retry-requested', 'remote')).toBe(3000);
    expect(shouldTolerateProbeMiss('application-active')).toBe(true);
    expect(shouldTolerateProbeMiss('application-active-long')).toBe(false);
    expect(shouldTolerateProbeMiss('network-changed')).toBe(false);
  });
});
