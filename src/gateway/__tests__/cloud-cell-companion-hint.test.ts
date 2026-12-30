import { beforeEach, describe, expect, it } from 'vitest';

import {
  clearCloudCellCompanionHintsForTests,
  getCloudCellCompanionHints,
  ingestCloudCellCompanionHint,
  waitForExpectedCloudCompanions,
} from '../cloud-cell/cloud-cell-companion-hint.js';
import type { EndpointConnectionSnapshot, EndpointRegistry } from '../../endpoint-tools/registry.js';

function encodeHint(devices: unknown[]): string {
  return Buffer.from(JSON.stringify({ v: 1, devices }), 'utf8').toString('base64url');
}

function createFakeRegistry(initial: Array<{ endpointId: string; principalId: string; kind: 'desktop' | 'mobile' }> = []) {
  const listeners = new Set<(endpointId: string, reason?: string) => void>();
  const endpoints = [...initial];
  const registry = {
    list: () => endpoints as unknown as EndpointConnectionSnapshot[],
    onChange: (listener: (endpointId: string, reason?: string) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  } as Pick<EndpointRegistry, 'list' | 'onChange'>;

  return {
    registry,
    addDesktop: (principalId: string) => {
      const endpointId = `${principalId}:conn`;
      endpoints.push({ endpointId, principalId, kind: 'desktop' });
      for (const l of listeners) l(endpointId, 'connected');
    },
  };
}

describe('Cloud Cell companion hint & Turn-1 attach barrier', () => {
  beforeEach(() => {
    clearCloudCellCompanionHintsForTests();
  });

  it('ingests valid Edge companion hints and ignores malformed payloads', () => {
    expect(ingestCloudCellCompanionHint('not-valid-json', { force: true })).toBe(false);

    const header = encodeHint([
      {
        deviceId: 'dsk_1',
        principalId: 'principal-mac-1',
        kind: 'desktop',
        displayName: 'Mic MacBook Pro',
        platform: 'darwin',
        paused: false,
        screenLocked: true,
        unattendedMode: 'locked_projects_only',
        chromeConnected: true,
        chromeTabsCount: 4,
        codingAgents: ['claude'],
        capabilities: ['desktop.workspace', 'desktop.coding'],
        projects: [{ id: '11111111-1111-4111-8111-111111111111', label: 'xopc', tier: 'dev_exec', gitBranch: 'main', allowCodingAgent: true }],
      },
    ]);

    expect(ingestCloudCellCompanionHint(header, { force: true })).toBe(true);
    const hints = getCloudCellCompanionHints();
    expect(hints).toHaveLength(1);
    expect(hints[0]?.displayName).toBe('Mic MacBook Pro');
    expect(hints[0]?.unattendedMode).toBe('locked_projects_only');
    expect(hints[0]?.codingAgents).toEqual(['claude']);
    expect(hints[0]?.projects[0]?.allowCodingAgent).toBe(true);

    // Receiving an empty devices list from Edge immediately clears stale hints
    expect(ingestCloudCellCompanionHint(encodeHint([]), { force: true })).toBe(true);
    expect(getCloudCellCompanionHints()).toHaveLength(0);
  });

  it('returns immediately in 0ms when expected desktop companion is already attached', async () => {
    ingestCloudCellCompanionHint(
      encodeHint([
        {
          deviceId: 'dsk_1',
          principalId: 'mac-1',
          kind: 'desktop',
          displayName: 'Mac',
          platform: 'darwin',
          paused: false,
          screenLocked: false,
          unattendedMode: 'locked_block',
          chromeConnected: false,
          chromeTabsCount: 0,
          codingAgents: [],
          capabilities: ['desktop.workspace'],
          projects: [],
        },
      ]),
      { force: true },
    );

    const { registry } = createFakeRegistry([{ endpointId: 'mac-1:ep', principalId: 'mac-1', kind: 'desktop' }]);
    const res = await waitForExpectedCloudCompanions(registry, { timeoutMs: 1_500 });
    expect(res.timedOut).toBe(false);
    expect(res.expectedCount).toBe(1);
    expect(res.attachedCount).toBe(1);
    expect(res.waitedMs).toBe(0);
  });

  it('waits and unblocks immediately the moment the expected desktop attaches', async () => {
    ingestCloudCellCompanionHint(
      encodeHint([
        {
          deviceId: 'dsk_2',
          principalId: 'mac-2',
          kind: 'desktop',
          displayName: 'Mac Studio',
          platform: 'darwin',
          paused: false,
          screenLocked: true,
          unattendedMode: 'locked_projects_only',
          chromeConnected: false,
          chromeTabsCount: 0,
          codingAgents: [],
          capabilities: ['desktop.workspace'],
          projects: [],
        },
      ]),
      { force: true },
    );

    const { registry, addDesktop } = createFakeRegistry();
    setTimeout(() => addDesktop('mac-2'), 35);

    const res = await waitForExpectedCloudCompanions(registry, { timeoutMs: 1_500 });
    expect(res.timedOut).toBe(false);
    expect(res.attachedCount).toBe(1);
    expect(res.waitedMs).toBeLessThan(800);
  });

  it('does not wait for paused or locked_block desktops', async () => {
    ingestCloudCellCompanionHint(
      encodeHint([
        {
          deviceId: 'dsk_paused',
          principalId: 'mac-paused',
          kind: 'desktop',
          displayName: 'Paused Mac',
          platform: 'darwin',
          paused: true,
          screenLocked: false,
          unattendedMode: 'locked_projects_only',
          chromeConnected: false,
          chromeTabsCount: 0,
          codingAgents: [],
          capabilities: [],
          projects: [],
        },
        {
          deviceId: 'dsk_locked',
          principalId: 'mac-locked',
          kind: 'desktop',
          displayName: 'Locked Mac',
          platform: 'darwin',
          paused: false,
          screenLocked: true,
          unattendedMode: 'locked_block',
          chromeConnected: false,
          chromeTabsCount: 0,
          codingAgents: [],
          capabilities: [],
          projects: [],
        },
      ]),
      { force: true },
    );

    const { registry } = createFakeRegistry();
    const res = await waitForExpectedCloudCompanions(registry, { timeoutMs: 1_000 });
    expect(res.expectedCount).toBe(0);
    expect(res.timedOut).toBe(false);
    expect(res.waitedMs).toBe(0);
  });
});
