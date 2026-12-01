import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';

import { LocationSharingService } from '../location-sharing.js';
import { EndpointContextStore } from '../context-store.js';
import { EndpointRegistry } from '../registry.js';

const services: LocationSharingService[] = [];
afterEach(async () => { await Promise.all(services.splice(0).map(service => service.close())); });
function fixture() {
  let now = 1_000_000;
  const registry = new EndpointRegistry(); const contexts = new EndpointContextStore(registry, () => now);
  const service = new LocationSharingService(registry, contexts, () => now); services.push(service);
  registry.register({ principalId: 'principal', endpointId: 'phone', connectionInstanceId: 'instance', displayName: 'Phone', kind: 'web', platform: 'web',
    appVersion: '1', availability: 'foreground', signedAt: now, signature: 'signature', nonce: 'nonce', tools: [] }, 'epoch', { readyState: 1, send() {}, close() {} });
  contexts.heartbeat('phone', { connectionEpoch: 'epoch', sequence: 1, availability: 'foreground' });
  const request = { conversationId: randomUUID(), precision: 'precise' as const, mode: 'while_in_use' as const, durationMs: 120_000 };
  const share = service.create('phone', request);
  const sample = { latitude: 31.234567, longitude: 121.345678, accuracyMeters: 12, precision: 'precise', coordinateSystem: 'WGS84', capturedAt: now };
  return { service, contexts, registry, request, share, sample, advance: (ms: number) => { now += ms; } };
}
describe('authorized location sharing', () => {
  it('keeps raw coordinates transient and expires the sample independently of heartbeats', async () => {
    const f = fixture();
    const summary = await f.service.sample(f.share.id, 'phone', { sequence: 1, sample: f.sample });
    expect(summary).toMatchObject({ status: 'fresh', sync: 'not_requested' });
    expect(JSON.stringify(summary)).not.toContain(String(f.sample.latitude));
    f.advance(31_000); f.contexts.heartbeat('phone', { connectionEpoch: 'epoch', sequence: 2, availability: 'foreground' });
    await f.service.sweep();
    expect(f.service.list('phone')[0]).toMatchObject({ status: 'stale', sync: 'not_requested' });
    expect(f.service.list('phone')[0].valueRef).toBeUndefined();
  });
  it('rejects another source, stale samples, replay and reuse after revocation', async () => {
    const f = fixture();
    await expect(f.service.sample(f.share.id, 'another-endpoint', { sequence: 1, sample: f.sample })).rejects.toThrow('unavailable');
    await expect(f.service.sample(f.share.id, 'phone', { sequence: 1, sample: { ...f.sample, capturedAt: f.sample.capturedAt - 40_000 } })).rejects.toThrow('fresh');
    await f.service.sample(f.share.id, 'phone', { sequence: 1, sample: f.sample });
    await expect(f.service.sample(f.share.id, 'phone', { sequence: 1, sample: f.sample })).rejects.toThrow('consumed');
    await f.service.revoke(f.share.id, 'phone');
    await expect(f.service.sample(f.share.id, 'phone', { sequence: 2, sample: f.sample })).rejects.toThrow('no longer active');
    expect(f.service.list('phone')[0]).toMatchObject({ status: 'revoked', sync: 'not_requested' });
  });
  it('enforces approximate accuracy floor when precision is approximate', async () => {
    const f = fixture(); await f.service.revoke(f.share.id, 'phone');
    const share = f.service.create('phone', { ...f.request, precision: 'approximate' });
    const summary = await f.service.sample(share.id, 'phone', { sequence: 1, sample: f.sample });
    expect(summary).toMatchObject({ status: 'fresh', precision: 'approximate', accuracyMeters: 3000 });
  });
  it('revokes on source loss', async () => {
    const f = fixture();
    await f.service.sample(f.share.id, 'phone', { sequence: 1, sample: f.sample });
    f.contexts.heartbeat('phone', { connectionEpoch: 'epoch', sequence: 2, availability: 'background' });
    await f.service.sweep();
    expect(f.service.list('phone')[0]).toMatchObject({ status: 'source_unavailable', sync: 'not_requested' });
  });
  it('does not reuse a once-only grant for a second sample', async () => {
    const f = fixture(); await f.service.revoke(f.share.id, 'phone');
    const share = f.service.create('phone', { ...f.request, mode: 'once' });
    await f.service.sample(share.id, 'phone', { sequence: 1, sample: f.sample }); f.advance(1_000);
    await expect(f.service.sample(share.id, 'phone', { sequence: 2, sample: { ...f.sample, capturedAt: f.sample.capturedAt + 1_000 } })).rejects.toThrow('consumed');
  });
});
