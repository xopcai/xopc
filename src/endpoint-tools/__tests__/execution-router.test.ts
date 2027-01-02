import { beforeEach, describe, expect, it } from 'vitest';

import {
  clearCloudCellCompanionHintsForTests,
  ingestCloudCellCompanionHint,
} from '../../gateway/cloud-cell/cloud-cell-companion-hint.js';
import { listExecutionDevices, resolveExecutionTarget } from '../execution-router.js';
import { EndpointToolRuntime } from '../runtime.js';

const PROJECT_A = '11111111-1111-4111-8111-111111111111';
const PROJECT_B = '22222222-2222-4222-8222-222222222222';

function encodeHint(devices: unknown[]): string {
  return Buffer.from(JSON.stringify({ v: 1, devices }), 'utf8').toString('base64url');
}

function makeFakeRuntime(options: {
  endpoints?: Array<{
    endpointId: string;
    principalId: string;
    displayName: string;
    kind: 'desktop' | 'sandbox' | 'mobile' | 'browser';
    platform: string;
    lifecycle?: 'online' | 'wakeable' | 'waking' | 'hibernating' | 'offline';
    tools?: string[];
  }>;
  pinned?: Record<string, {
    endpointId: string;
    principalId: string;
    workspaceId?: string;
    workspaceLabel?: string;
    expiresAt?: number;
  }>;
}) {
  const list = (options.endpoints ?? []).map((ep) => ({
    endpointId: ep.endpointId,
    principalId: ep.principalId,
    connectionId: `conn:${ep.endpointId}`,
    displayName: ep.displayName,
    kind: ep.kind,
    platform: ep.platform,
    lifecycle: ep.lifecycle ?? 'online',
    availability: 'foreground',
    lastHeartbeatAt: Date.now(),
    tools: (ep.tools ?? ['desktop.project.list_mounts', 'desktop.coding.start']).map((name) => ({
      descriptor: { name },
      revision: 'r1',
    })),
  }));

  return {
    registry: {
      list: () => list,
      get: (id: string) => list.find((e) => e.endpointId === id),
    },
    targets: {
      get: (conversationId: string) => {
        const p = options.pinned?.[conversationId];
        if (!p) return undefined;
        return {
          conversationId,
          endpointId: p.endpointId,
          principalId: p.principalId,
          connectionId: `conn:${p.endpointId}`,
          executionRef: 'ref-1',
          selectedAt: Date.now() - 1_000,
          expiresAt: p.expiresAt ?? Date.now() + 60_000,
          ...(p.workspaceId ? { workspaceId: p.workspaceId } : {}),
          ...(p.workspaceLabel ? { workspaceLabel: p.workspaceLabel } : {}),
        };
      },
    },
  } as unknown as EndpointToolRuntime;
}

describe('ExecutionRouter (ADR 0005 deterministic 5-tier routing)', () => {
  beforeEach(() => {
    clearCloudCellCompanionHintsForTests();
  });

  it('Tier 1: routes explicitly named device and NEVER silently switches when it is offline or paused', () => {
    ingestCloudCellCompanionHint(
      encodeHint([
        {
          deviceId: 'dsk_macbook',
          principalId: 'macbook',
          kind: 'desktop',
          displayName: 'MacBook Pro',
          platform: 'darwin',
          paused: true,
          screenLocked: false,
          unattendedMode: 'locked_block',
          chromeConnected: false,
          chromeTabsCount: 0,
          codingAgents: ['claude'],
          capabilities: ['desktop.workspace', 'desktop.coding'],
          projects: [{ id: PROJECT_A, label: 'xopc', tier: 'dev_exec', allowCodingAgent: true }],
        },
        {
          deviceId: 'dsk_mini',
          principalId: 'macmini',
          kind: 'desktop',
          displayName: 'Mac mini',
          platform: 'darwin',
          paused: false,
          screenLocked: false,
          unattendedMode: 'locked_block',
          chromeConnected: false,
          chromeTabsCount: 0,
          codingAgents: ['claude'],
          capabilities: ['desktop.workspace', 'desktop.coding'],
          projects: [{ id: PROJECT_B, label: 'website', tier: 'read_only' }],
        },
      ]),
      { force: true },
    );

    const runtime = makeFakeRuntime({
      endpoints: [
        { endpointId: 'macbook:ep', principalId: 'macbook', displayName: 'MacBook Pro', kind: 'desktop', platform: 'darwin' },
        { endpointId: 'macmini:ep', principalId: 'macmini', displayName: 'Mac mini', kind: 'desktop', platform: 'darwin' },
      ],
    });

    // Explicitly targeting paused MacBook Pro MUST fail closed instead of falling back to Mac mini
    const pausedRes = resolveExecutionTarget(runtime, { explicitDevice: 'MacBook Pro', explicitWorkspace: 'xopc' });
    expect(pausedRes.ok).toBe(false);
    if (!pausedRes.ok) {
      expect(pausedRes.code).toBe('DEVICE_PAUSED');
      expect(pausedRes.device?.displayName).toBe('MacBook Pro');
    }

    // Explicitly targeting unknown device MUST fail with DEVICE_NOT_FOUND instead of desktops[0]
    const missingRes = resolveExecutionTarget(runtime, { explicitDevice: 'Unknown Laptop' });
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) {
      expect(missingRes.code).toBe('DEVICE_NOT_FOUND');
    }
  });

  it('Tier 2: honors pinned session (device + workspace) and fails closed if pinned device disconnects', () => {
    ingestCloudCellCompanionHint(
      encodeHint([
        {
          deviceId: 'dsk_macbook',
          principalId: 'macbook',
          kind: 'desktop',
          displayName: 'MacBook Pro',
          platform: 'darwin',
          paused: false,
          screenLocked: false,
          unattendedMode: 'locked_block',
          chromeConnected: false,
          chromeTabsCount: 0,
          codingAgents: ['claude'],
          capabilities: ['desktop.workspace'],
          projects: [{ id: PROJECT_A, label: 'xopc', tier: 'dev_exec', allowCodingAgent: true }],
        },
      ]),
      { force: true },
    );

    const runtimeOnline = makeFakeRuntime({
      endpoints: [
        { endpointId: 'macbook:ep', principalId: 'macbook', displayName: 'MacBook Pro', kind: 'desktop', platform: 'darwin' },
      ],
      pinned: {
        'conv-1': { endpointId: 'macbook:ep', principalId: 'macbook', workspaceId: PROJECT_A, workspaceLabel: 'xopc' },
      },
    });
    const ok = resolveExecutionTarget(runtimeOnline, { conversationId: 'conv-1' });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.tier).toBe(2);
      expect(ok.workspace?.workspaceId).toBe(PROJECT_A);
    }

    const runtimeOffline = makeFakeRuntime({
      endpoints: [
        { endpointId: 'macmini:ep', principalId: 'macmini', displayName: 'Mac mini', kind: 'desktop', platform: 'darwin' },
      ],
      pinned: {
        'conv-1': { endpointId: 'macbook:ep', principalId: 'macbook', workspaceId: PROJECT_A },
      },
    });
    // MacBook Pro is standby (unattached), Mac mini is online — MUST NOT silently jump to Mac mini!
    const standby = resolveExecutionTarget(runtimeOffline, { conversationId: 'conv-1' });
    expect(standby.ok).toBe(false);
    if (!standby.ok) {
      expect(standby.code).toBe('DEVICE_STANDBY');
      expect(standby.wakeable).toBe(true);
    }
  });

  it('Tier 3 & 4: resolves unique workspace across devices, and returns AMBIGUOUS_TARGET on multi-device ambiguity', () => {
    ingestCloudCellCompanionHint(
      encodeHint([
        {
          deviceId: 'dsk_1',
          principalId: 'mac1',
          kind: 'desktop',
          displayName: 'MacBook Pro',
          platform: 'darwin',
          paused: false,
          screenLocked: false,
          unattendedMode: 'locked_block',
          chromeConnected: false,
          chromeTabsCount: 0,
          codingAgents: ['claude'],
          capabilities: ['desktop.workspace'],
          projects: [{ id: PROJECT_A, label: 'xopc', tier: 'dev_exec', allowCodingAgent: true }],
        },
        {
          deviceId: 'dsk_2',
          principalId: 'mac2',
          kind: 'desktop',
          displayName: 'Mac Studio',
          platform: 'darwin',
          paused: false,
          screenLocked: false,
          unattendedMode: 'locked_block',
          chromeConnected: false,
          chromeTabsCount: 0,
          codingAgents: ['claude'],
          capabilities: ['desktop.workspace'],
          projects: [{ id: PROJECT_B, label: 'xopc', tier: 'read_only' }],
        },
      ]),
      { force: true },
    );

    const runtime = makeFakeRuntime({
      endpoints: [
        { endpointId: 'mac1:ep', principalId: 'mac1', displayName: 'MacBook Pro', kind: 'desktop', platform: 'darwin' },
        { endpointId: 'mac2:ep', principalId: 'mac2', displayName: 'Mac Studio', kind: 'desktop', platform: 'darwin' },
      ],
    });

    // Duplicate project label across two desktops -> AMBIGUOUS_TARGET
    const dupWs = resolveExecutionTarget(runtime, { explicitWorkspace: 'xopc' });
    expect(dupWs.ok).toBe(false);
    if (!dupWs.ok) {
      expect(dupWs.code).toBe('AMBIGUOUS_TARGET');
      expect(dupWs.candidates).toHaveLength(2);
    }

    // Exact UUID uniquely identifies MacBook Pro -> Tier 3 succeeds
    const uniqueWs = resolveExecutionTarget(runtime, { explicitWorkspace: PROJECT_A });
    expect(uniqueWs.ok).toBe(true);
    if (uniqueWs.ok) {
      expect(uniqueWs.tier).toBe(3);
      expect(uniqueWs.device.displayName).toBe('MacBook Pro');
    }

    // No device or workspace with two online desktops -> AMBIGUOUS_TARGET (never guesses desktops[0])
    const multiDesktop = resolveExecutionTarget(runtime, {});
    expect(multiDesktop.ok).toBe(false);
    if (!multiDesktop.ok) {
      expect(multiDesktop.code).toBe('AMBIGUOUS_TARGET');
    }
  });

  it('Tier 5: falls back to Cloud Sandbox ONLY when portable=true', () => {
    const runtime = makeFakeRuntime({
      endpoints: [
        { endpointId: 'sandbox:default', principalId: 'sandbox', displayName: 'Cloud Workspace', kind: 'sandbox', platform: 'linux', tools: [] },
      ],
    });

    const localTask = resolveExecutionTarget(runtime, { portable: false });
    expect(localTask.ok).toBe(false);
    if (!localTask.ok) expect(localTask.code).toBe('NO_DEVICE_AVAILABLE');

    const portableTask = resolveExecutionTarget(runtime, { portable: true });
    expect(portableTask.ok).toBe(true);
    if (portableTask.ok) {
      expect(portableTask.tier).toBe(5);
      expect(portableTask.device.kind).toBe('sandbox');
    }
    expect(listExecutionDevices(runtime)).toHaveLength(1);
  });
});
