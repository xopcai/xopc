import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

import { ConfigSchema } from '../../config/schema.js';
import { SelfConfigService } from '../../self-config/service.js';
import {
  DesktopPowerBridgeStore,
  buildHostPowerGuidance,
  type DesktopPowerReport,
} from '../desktop-power-state.js';
import { registerDesktopPowerRoutes } from '../hono/routes/desktop-power.js';
import { setGatewayPrincipal } from '../security/gateway-principal.js';
import type { GatewayScope } from '../security/gateway-scopes.js';

function sampleReport(overrides?: Partial<DesktopPowerReport>): DesktopPowerReport {
  return {
    platform: 'darwin',
    keepAwakeEnabled: false,
    keepAwakePreferred: false,
    lidAwake: {
      supported: true,
      preferred: false,
      active: false,
      onBattery: false,
      helperInstalled: true,
      reason: 'inactive',
    },
    ...overrides,
  };
}

function createTestApp(scopes: GatewayScope[]) {
  const store = new DesktopPowerBridgeStore();
  const emitted: Array<{ type: string; payload: unknown }> = [];
  const app = new Hono();
  app.use('*', async (c, next) => {
    setGatewayPrincipal(c, {
      kind: 'device',
      deviceId: 'test-desktop',
      scopes,
      authMethod: 'bearer',
    });
    await next();
  });
  registerDesktopPowerRoutes(app, {
    service: {
      desktopPower: store,
      emit: (type: string, payload: unknown) => emitted.push({ type, payload }),
    } as never,
    strictRateLimitMiddleware: async (_c, next) => next(),
    chatRateLimitMiddleware: async (_c, next) => next(),
    xopcCloudPollRateLimitMiddleware: async (_c, next) => next(),
  });
  return { app, store, emitted };
}

describe('DesktopPowerBridgeStore & routes', () => {
  it('enforces gateway scopes and supports report, command dispatch, result completion, and disconnect', async () => {
    const forbidden = createTestApp(['tasks.read']);
    expect((await forbidden.app.request('/api/desktop/power-state')).status).toBe(403);
    expect((await forbidden.app.request('/api/desktop/power-state', { method: 'POST', body: '{}' })).status).toBe(403);

    const { app, store, emitted } = createTestApp(['gateway.status', 'gateway.admin']);
    const initialRes = await app.request('/api/desktop/power-state');
    expect(initialRes.status).toBe(200);
    expect((await initialRes.json()).power.connected).toBe(false);

    const reportRes = await app.request('/api/desktop/power-state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sampleReport()),
    });
    expect(reportRes.status).toBe(200);
    expect(store.getSnapshot().connected).toBe(true);
    expect(emitted.some((e) => e.type === 'desktop.power.updated')).toBe(true);

    // Start long-poll, issue patch from Gateway side, then complete via HTTP result route.
    const pollPromise = app.request('/api/desktop/power-commands/next?timeoutMs=2000');
    await new Promise((r) => setTimeout(r, 10));

    const patchPromise = store.requestPatch({ keepAwakeWhenLidClosedPreferred: true }, 2000);
    const pollRes = await pollPromise;
    expect(pollRes.status).toBe(200);
    const pollJson = (await pollRes.json()) as {
      ok: boolean;
      command: { requestId: string; patch: { keepAwakeWhenLidClosedPreferred: boolean } } | null;
    };
    expect(pollJson.command?.patch).toEqual({ keepAwakeWhenLidClosedPreferred: true });

    const updatedReport = sampleReport({
      lidAwake: {
        supported: true,
        preferred: true,
        active: true,
        onBattery: false,
        helperInstalled: true,
        reason: 'active',
      },
    });
    const completeRes = await app.request(
      `/api/desktop/power-commands/${pollJson.command!.requestId}/result`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ok: true, snapshot: updatedReport }),
      },
    );
    expect(completeRes.status).toBe(200);

    const patchResult = await patchPromise;
    expect(patchResult.ok).toBe(true);
    expect(patchResult.snapshot?.lidAwake.active).toBe(true);

    const disconnectRes = await app.request('/api/desktop/power-state', { method: 'DELETE' });
    expect(disconnectRes.status).toBe(200);
    expect(store.getSnapshot().connected).toBe(false);
  });

  it('queues commands during long-poll turnaround grace window and evicts timed-out commands', async () => {
    const store = new DesktopPowerBridgeStore();
    store.reportSnapshot(sampleReport());

    // Simulate one completed poll cycle so activePollCount is 0 within turnaround grace window.
    const firstPoll = await store.waitForCommand(undefined, 10);
    expect(firstPoll).toBeNull();
    expect(store.hasActiveHost()).toBe(true);

    // Command issued during the brief gap between polls is queued and delivered on the next poll.
    const queuedPatch = store.requestPatch({ keepAwakePreferred: true }, 1000);
    const delivered = await store.waitForCommand(undefined, 100);
    expect(delivered?.patch).toEqual({ keepAwakePreferred: true });
    expect(store.completeCommand(delivered!.requestId, { ok: true })).toBe(true);
    expect((await queuedPatch).ok).toBe(true);

    // A timed-out queued command must be evicted so it never executes on a later poll.
    const timedOut = await store.requestPatch({ keepAwakePreferred: false }, 20);
    expect(timedOut).toEqual({ ok: false, error: 'DESKTOP_COMMAND_TIMEOUT' });
    const nextPoll = await store.waitForCommand(undefined, 10);
    expect(nextPoll).toBeNull();
  });

  it('builds actionable host power guidance across states', () => {
    expect(buildHostPowerGuidance(undefined)).toBeUndefined();

    const store = new DesktopPowerBridgeStore();
    store.reportSnapshot(sampleReport({
      lidAwake: {
        supported: true,
        preferred: true,
        active: false,
        onBattery: true,
        helperInstalled: true,
        reason: 'paused-on-battery',
      },
    }));
    expect(buildHostPowerGuidance(store.getSnapshot())).toMatchObject({
      status: 'paused_on_battery',
      onBattery: true,
      lidAwakeActive: false,
      settingsPath: '/settings/system',
    });

    store.reportSnapshot(sampleReport({
      platform: 'darwin',
      lidAwake: {
        supported: true,
        preferred: false,
        active: false,
        onBattery: false,
        helperInstalled: false,
        reason: 'inactive',
      },
    }));
    expect(buildHostPowerGuidance(store.getSnapshot())).toMatchObject({
      status: 'lid_awake_disabled',
      canToggleInChat: false,
      settingsPath: '/settings/system',
    });

    store.reportSnapshot(sampleReport({
      platform: 'win32',
      lidAwake: {
        supported: true,
        preferred: false,
        active: false,
        onBattery: false,
        helperInstalled: true,
        reason: 'inactive',
      },
    }));
    expect(buildHostPowerGuidance(store.getSnapshot())).toMatchObject({
      status: 'lid_awake_disabled',
      canToggleInChat: true,
    });
  });
});

describe('SelfConfigService system.power integration', () => {
  it('inspects system domain and redirects to /settings/system when macOS helper is not installed', async () => {
    const store = new DesktopPowerBridgeStore();
    store.reportSnapshot(sampleReport({
      platform: 'darwin',
      lidAwake: {
        supported: true,
        preferred: false,
        active: false,
        onBattery: false,
        helperInstalled: false,
        reason: 'inactive',
      },
    }));
    const requestPatch = vi.fn();
    const service = new SelfConfigService({
      getConfig: () => ConfigSchema.parse({}),
      getDesktopPowerSnapshot: () => store.getSnapshot(),
      requestDesktopPowerPatch: requestPatch,
    });

    const inspected = await service.inspect('system');
    expect(inspected.domains[0]).toMatchObject({
      domain: 'system',
      settingsSection: 'system',
      settingsPath: '/settings/system',
      details: {
        connected: true,
        canToggleLidAwakeInChat: false,
      },
    });

    const preview = await service.patch({
      target: 'system.power',
      patch: { keepAwakeWhenLidClosedPreferred: true },
      dryRun: true,
    });
    expect(preview).toMatchObject({
      ok: true,
      dryRun: true,
      requiresInteraction: true,
      settingsPath: '/settings/system',
    });

    const attempt = await service.patch({
      target: 'system.power',
      patch: { keepAwakeWhenLidClosedPreferred: true },
    });
    expect(requestPatch).not.toHaveBeenCalled();
    expect(attempt).toMatchObject({
      ok: false,
      requiresInteraction: true,
      settingsSection: 'system',
      settingsPath: '/settings/system',
    });
  });

  it('toggles system.power in chat and supports rollback when macOS helper is already installed', async () => {
    const store = new DesktopPowerBridgeStore();
    store.reportSnapshot(sampleReport({
      platform: 'darwin',
      lidAwake: {
        supported: true,
        preferred: false,
        active: false,
        onBattery: false,
        helperInstalled: true,
        reason: 'inactive',
      },
    }));

    const requestPatch = vi.fn(async (patch: { keepAwakeWhenLidClosedPreferred?: boolean }) => {
      const enabled = patch.keepAwakeWhenLidClosedPreferred === true;
      const snap = store.reportSnapshot(sampleReport({
        platform: 'darwin',
        lidAwake: {
          supported: true,
          preferred: enabled,
          active: enabled,
          onBattery: false,
          helperInstalled: true,
          reason: enabled ? 'active' : 'inactive',
        },
      }));
      return { ok: true, snapshot: snap };
    });

    const service = new SelfConfigService({
      getConfig: () => ConfigSchema.parse({}),
      getDesktopPowerSnapshot: () => store.getSnapshot(),
      requestDesktopPowerPatch: requestPatch,
    });

    const enabled = await service.patch({
      target: 'system.power',
      patch: { keepAwakeWhenLidClosedPreferred: true },
    });
    expect(enabled.ok).toBe(true);
    expect(enabled.receipt?.target).toBe('system.power');
    expect(enabled.receipt?.canRollback).toBe(true);
    expect(enabled.summary).toContain('Active now on AC power');
    expect(requestPatch).toHaveBeenCalledWith({ keepAwakeWhenLidClosedPreferred: true });

    const rolledBack = await service.rollback(enabled.receipt!.changeId);
    expect(rolledBack.ok).toBe(true);
    expect(requestPatch).toHaveBeenLastCalledWith({ keepAwakeWhenLidClosedPreferred: false });
    expect(store.getSnapshot().lidAwake.preferred).toBe(false);
  });
});
