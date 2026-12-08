import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DESKTOP_MANAGED_BROWSER_DESCRIPTOR } from '@xopcai/browser-control-contract/embedded';

import { getDevice } from '../../storage/sqlite/device-access-repository.js';
import { getBoundEndpointPrincipalId } from '../../storage/sqlite/endpoint-principal-repository.js';
import { remoteBrowserEndpoint } from '../remote/device-target.js';

vi.mock('../../storage/sqlite/device-access-repository.js', () => ({ getDevice: vi.fn() }));
vi.mock('../../storage/sqlite/endpoint-principal-repository.js', () => ({ getBoundEndpointPrincipalId: vi.fn() }));
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllEnvs());
function fixture() {
  const entries = new Map<string, unknown>([
    ['device', { kind: 'desktop', principalId: 'device-id', executionAuthority: {}, tools: [] }],
    ['browser', { kind: 'browser', principalId: 'browser-id', tools: [] }],
  ]);
  const runtime = { registry: { get: (id: string) => entries.get(id), list: () => [...entries.values()] }, targets: {
    get: vi.fn(() => undefined as { endpointId: string; connectionId?: string; capabilityTool?: string } | undefined), resolve: vi.fn(() => undefined as { endpointId: string } | undefined),
  } };
  vi.mocked(getBoundEndpointPrincipalId).mockReturnValue('device-id');
  vi.mocked(getDevice).mockReturnValue({ platform: 'desktop', revokedAt: Date.now() } as never);
  return { entries, runtime };
}
it('uses the source desktop when no task target has been selected', () => {
  const f = fixture();
  expect(remoteBrowserEndpoint(f.runtime as never, 'owner', { type: 'endpoint', endpointId: 'device' } as never)).toBe('device');
});
it.each(['offline', 'read-only', 'revoked'])('retains %s device routing so a missing execution grant cannot fall back to the server', kind => {
  const f = fixture();
  if (kind === 'offline') f.entries.delete('device');
  else f.entries.set('device', { kind: 'desktop', principalId: 'device-id' });
  expect(remoteBrowserEndpoint(f.runtime as never, 'owner', { type: 'endpoint', endpointId: 'device' } as never)).toBe('device');
});
it('retains the selected task target instead of replacing it with the message source', () => {
  const f = fixture(); f.runtime.targets.get.mockReturnValue({ endpointId: 'device' });
  f.runtime.targets.resolve.mockReturnValue({ endpointId: 'device' });
  expect(remoteBrowserEndpoint(f.runtime as never, 'owner', { type: 'web' } as never)).toBe('device');
});
it('preserves attached browser routing without querying desktop identity', () => {
  const f = fixture();
  expect(remoteBrowserEndpoint(f.runtime as never, 'owner', { type: 'endpoint', endpointId: 'browser' } as never)).toBeUndefined();
  expect(getDevice).not.toHaveBeenCalled();
});
it('does not fall back to the source desktop when the task target is disconnected', () => {
  const f = fixture(); f.runtime.targets.get.mockReturnValue({ endpointId: 'offline-target' });
  expect(() => remoteBrowserEndpoint(f.runtime as never, 'owner', { type: 'endpoint', endpointId: 'device' })).toThrow('TARGET_OFFLINE');
});

it('does not use a Gateway Browser when the selected device lacks the capability', () => {
  const f = fixture();
  f.runtime.targets.get.mockReturnValue({ endpointId: 'browser' });
  f.runtime.targets.resolve.mockReturnValue({ endpointId: 'browser' });
  expect(() => remoteBrowserEndpoint(f.runtime as never, 'owner', { type: 'endpoint', endpointId: 'device' })).toThrow('BROWSER_TARGET_UNSUPPORTED');
});

function localFixture() {
  const f = fixture();
  vi.stubEnv('XOPC_SERVICE_MARKER', 'electron');
  const origin = { type: 'endpoint' as const, endpointId: 'managed-desktop' };
  const endpoint = {
    kind: 'desktop', endpointId: origin.endpointId, connectionId: 'local-connection', localTransport: true,
    principalId: 'local-desktop', lastHeartbeatAt: 10,
    tools: [{ descriptor: DESKTOP_MANAGED_BROWSER_DESCRIPTOR }],
  };
  f.entries.set(endpoint.endpointId, endpoint);
  const binding = { endpointId: endpoint.endpointId, connectionId: endpoint.connectionId };
  f.runtime.targets.get.mockReturnValue(binding);
  f.runtime.targets.resolve.mockReturnValue(endpoint);
  vi.mocked(getDevice).mockReturnValue(undefined);
  return { ...f, endpoint, origin, binding };
}

it('keeps the current local managed desktop on the regular browser path when Computer Use selected it', () => {
  const f = localFixture();
  expect(remoteBrowserEndpoint(f.runtime as never, 'owner', f.origin)).toBeUndefined();
  expect(getDevice).not.toHaveBeenCalled();
});

it.each(['remote-transport', 'different-origin', 'stale-connection', 'explicit-capability', 'different-managed-desktop', 'not-managed', 'standalone-gateway'])(
  'does not route an unauthorized local browser fallback for %s',
  condition => {
    const f = localFixture();
    const origin = condition === 'different-origin' ? { ...f.origin, endpointId: 'another-desktop' } : f.origin;
    if (condition === 'remote-transport') f.endpoint.localTransport = false;
    if (condition === 'not-managed') f.endpoint.tools = [];
    if (condition === 'stale-connection') f.runtime.targets.get.mockReturnValue({ ...f.binding, connectionId: 'previous' });
    if (condition === 'explicit-capability') f.runtime.targets.get.mockReturnValue({ ...f.binding, capabilityTool: 'desktop.computer.control' });
    if (condition === 'different-managed-desktop') {
      f.entries.set('another-desktop', { ...f.endpoint, endpointId: 'another-desktop', lastHeartbeatAt: 20 });
    }
    if (condition === 'standalone-gateway') vi.stubEnv('XOPC_SERVICE_MARKER', '');
    expect(() => remoteBrowserEndpoint(f.runtime as never, 'owner', origin)).toThrow('BROWSER_TARGET_UNSUPPORTED');
  },
);
