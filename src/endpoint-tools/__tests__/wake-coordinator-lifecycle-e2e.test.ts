import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { describe, expect, it, vi } from 'vitest';

import {
  buildDockerCreateArgs,
  connectSandboxHost,
  defaultSandboxToolCatalog,
  EndpointToolRuntime,
  LocalDockerSandboxDriver,
  LocalGatewayArtifactBroker,
  ManagedSandboxWakeCoordinator,
  toContainerReachableGatewayUrl,
  type ConnectedSandboxHost,
  type SandboxUsageWindowEvent,
  type SandboxWakeDriver,
} from '../../cloud-sdk/index.js';
import { createEndpointSandboxTools } from '../../agent/tools/endpoint-sandbox-tools.js';
import { ConfigSchema } from '../../config/schema.js';
import { createHonoApp } from '../../gateway/hono/app.js';
import type { GatewayService } from '../../gateway/service.js';
import { RealtimeRuntime } from '../../realtime/runtime.js';
import { createConversation } from '../../storage/sqlite/conversation-repository.js';
import {
  closeXopcDatabase,
  openXopcDatabase,
  resetXopcDatabaseSingletonForTest,
} from '../../storage/sqlite/index.js';

describe('ManagedSandboxWakeCoordinator + LocalDockerSandboxDriver + @xopcai/xopc/cloud-sdk E2E', () => {
  it('coalesces concurrent wakes (Singleflight), guards active leases, auto-hibernates with DurableState persistence, and serializes stop/start races over real HTTP + WS', async () => {
    const rawDir = mkdtempSync(join(tmpdir(), 'xopc-wake-coord-e2e-'));
    const dir = realpathSync(rawDir);
    resetXopcDatabaseSingletonForTest();
    openXopcDatabase({ path: join(dir, 'xopc.db') });

    let baseUrl = 'http://127.0.0.1:0';
    const token = 'wake-coord-owner-token';
    const workspaceRoot = join(dir, 'sandbox-ws');
    mkdirSync(workspaceRoot, { recursive: true });
    writeFileSync(join(workspaceRoot, 'AGENTS.md'), '# Project Charter\nZero-idle cloud sandbox.', 'utf8');
    writeFileSync(join(workspaceRoot, 'hello.txt'), 'wake-me-up-once', 'utf8');

    const identityPath = join(dir, 'sandbox-identity.json');
    const endpointId = 'managed-sb-1:sandbox';
    let liveHost: ConnectedSandboxHost | undefined;
    let stopDelayGate: Promise<void> | undefined;

    const usageWindows: SandboxUsageWindowEvent[] = [];
    const startCalls = vi.fn(async () => {
      if (liveHost) return;
      liveHost = await connectSandboxHost({
        gatewayUrl: baseUrl,
        token,
        identityPath,
        workspaceRoot,
        endpointId,
        displayName: 'Managed Cloud Sandbox',
      });
    });
    const stopCalls = vi.fn(async () => {
      if (stopDelayGate) await stopDelayGate;
      const current = liveHost;
      liveHost = undefined;
      await current?.close();
    });

    const driver: SandboxWakeDriver = {
      startInstance: startCalls,
      stopInstance: stopCalls,
    };

    const coordinator = new ManagedSandboxWakeCoordinator({
      driver,
      idleTimeoutMs: 120,
      wakeTimeoutMs: 10_000,
      onUsageWindow: (ev) => usageWindows.push(ev),
    });

    // Pre-enroll identity once so we know the principalId, then close immediately so it starts wakeable
    const artifactBroker = new LocalGatewayArtifactBroker({
      rootDir: join(dir, 'artifacts'),
      resolveBaseUrl: (ctx) =>
        ctx?.endpointId?.startsWith('docker:') ? toContainerReachableGatewayUrl(baseUrl) : baseUrl,
    });
    const endpointTools = new EndpointToolRuntime({
      uploadRoot: join(dir, 'uploads'),
      artifactBroker,
      wakeProvider: coordinator,
    });
    const realtime = new RealtimeRuntime(endpointTools);

    const app = createHonoApp({
      service: {
        currentConfig: ConfigSchema.parse({ gateway: { auth: { mode: 'token', token } } }),
        getResolvedAuth: () => ({ mode: 'token', token }),
        getAuthToken: () => token,
        isGatewayReady: () => true,
        getExtensionLoader: () => null,
        endpointTools,
        artifactBroker,
        realtime,
      } as unknown as GatewayService,
    });

    const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 });
    server.on('upgrade', (request, socket, head) => {
      if (!realtime.handleUpgrade(request, socket, head)) socket.destroy();
    });

    try {
      if (!server.listening) await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Server failed to bind');
      baseUrl = `http://127.0.0.1:${address.port}`;

      // Seed enrollment so principalId matches ECDSA key, then immediately shut down to simulate hibernated state
      const seedHost = await connectSandboxHost({
        gatewayUrl: baseUrl,
        token,
        identityPath,
        workspaceRoot,
        endpointId,
        displayName: 'Managed Cloud Sandbox',
      });
      const principalId = seedHost.principalId;
      await seedHost.close();
      await vi.waitFor(() => expect(endpointTools.registry.get(endpointId)).toBeUndefined());

      coordinator.registerSandbox({
        principalId,
        endpointId,
        displayName: 'Managed Cloud Sandbox',
        tools: defaultSandboxToolCatalog(),
      });
      expect(coordinator.getWakeable(endpointId)?.lifecycle).toBe('wakeable');

      const conversationId = createConversation({ agentId: 'main' }).key;
      const tools = createEndpointSandboxTools({
        runtime: endpointTools,
        getConversationId: () => conversationId,
      });
      const readTool = tools.find((t) => t.name === 'sandbox_read_file')!;
      const writeTool = tools.find((t) => t.name === 'sandbox_write_file')!;

      // 1. Singleflight wake coalescing: 5 parallel tool calls -> ONLY 1 `startInstance` execution!
      const parallelReads = await Promise.all(
        Array.from({ length: 5 }, (_, idx) =>
          readTool.execute(`parallel-read-${idx}`, { relativePath: 'hello.txt', endpointId }),
        ),
      );
      expect(startCalls).toHaveBeenCalledTimes(1);
      for (const res of parallelReads) {
        expect(JSON.parse((res.content[0] as { text: string }).text)).toMatchObject({
          ok: true,
          result: { text: 'wake-me-up-once' },
        });
      }

      // 2. Active resource lease prevents idle hibernation even past `idleTimeoutMs` (120ms)
      const releaseLease = endpointTools.targets.hold(conversationId, 'active-debug-tunnel', endpointId);
      await new Promise((r) => setTimeout(r, 220));
      expect(stopCalls).toHaveBeenCalledTimes(0);
      expect(endpointTools.registry.get(endpointId)).toBeDefined();

      // Update workspace file so workspaceSummary refreshes, then release lease -> auto-hibernates!
      await writeTool.execute('write-1', {
        relativePath: 'generated.txt',
        text: 'persisted-across-hibernation',
        endpointId,
      });
      releaseLease();

      await vi.waitFor(() => {
        expect(stopCalls).toHaveBeenCalledTimes(1);
        expect(endpointTools.registry.get(endpointId)).toBeUndefined();
        expect(coordinator.getWakeable(endpointId)?.lifecycle).toBe('wakeable');
      }, { timeout: 3_000 });

      // Billing usage window emitted upon hibernation
      expect(usageWindows.length).toBeGreaterThanOrEqual(1);
      expect(usageWindows[0]).toMatchObject({ principalId, endpointId });
      expect(usageWindows[0]!.durationMs).toBeGreaterThanOrEqual(0);

      // DurableState preserved workspaceSummary (including AGENTS.md excerpt) while hibernated!
      const devicesRes = await fetch(`${baseUrl}/api/endpoint-tools/devices`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const devicesBody = (await devicesRes.json()) as {
        payload: Array<{ id: string; endpoints: Array<{ lifecycle?: string; workspaceSummary?: { agentsMdExcerpt?: string } }> }>;
      };
      const row = devicesBody.payload.find((d) => d.id === principalId);
      expect(row?.endpoints[0]?.lifecycle).toBe('wakeable');
      expect(row?.endpoints[0]?.workspaceSummary?.agentsMdExcerpt).toContain('Zero-idle cloud sandbox');

      // 3. Critical-section serialization: wake arriving mid-hibernation (`hibernating`) waits for stop, then restarts cleanly
      await coordinator.ensureAwake(endpointId);
      expect(startCalls).toHaveBeenCalledTimes(2);

      let releaseStop!: () => void;
      stopDelayGate = new Promise<void>((resolve) => { releaseStop = resolve; });
      const hibernatePromise = coordinator.hibernateNow(endpointId);
      // While stopInstance is blocked inside stopDelayGate, fire a new tool call!
      await new Promise((r) => setTimeout(r, 20));
      const midHibernateReadPromise = readTool.execute('race-read-1', {
        relativePath: 'generated.txt',
        endpointId,
      });
      // Unblock stopInstance -> hibernate finishes -> queued wake immediately boots instance #3 -> read succeeds!
      releaseStop();
      stopDelayGate = undefined;

      const [hibernated, raceReadRes] = await Promise.all([hibernatePromise, midHibernateReadPromise]);
      expect(hibernated).toBe(true);
      expect(startCalls).toHaveBeenCalledTimes(3);
      expect(JSON.parse((raceReadRes.content[0] as { text: string }).text)).toMatchObject({
        ok: true,
        result: { text: 'persisted-across-hibernation' },
      });

      // 4. Persisted records survive Gateway coordinator restart via SQLite DurableState
      await coordinator.hibernateNow(endpointId);
      const restartedCoordinator = new ManagedSandboxWakeCoordinator({ driver, idleTimeoutMs: 60_000 });
      expect(restartedCoordinator.getWakeable(endpointId)).toMatchObject({
        principalId,
        endpointId,
        lifecycle: 'wakeable',
      });
      await restartedCoordinator.close();
    } finally {
      await coordinator.close();
      await (liveHost as ConnectedSandboxHost | undefined)?.close();
      realtime.close();
      endpointTools.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      closeXopcDatabase();
      resetXopcDatabaseSingletonForTest();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('constructs hardened Docker create/start/stop commands and rewrites loopback Gateway URLs for containers', async () => {
    expect(toContainerReachableGatewayUrl('http://127.0.0.1:18790')).toBe('http://host.docker.internal:18790');
    expect(toContainerReachableGatewayUrl('https://cloud.xopc.ai')).toBe('https://cloud.xopc.ai');

    const linuxArgs = buildDockerCreateArgs({
      containerName: 'xopc-sandbox-tenant-alpha',
      image: 'ghcr.io/xopcai/sandbox:0.1.0@sha256:' + 'a'.repeat(64),
      containerGatewayUrl: 'http://host.docker.internal:18790',
      endpointId: 'tenant-alpha:sandbox',
      displayName: 'Alpha Sandbox',
      workspaceVolumeOrPath: 'xopc-vol-alpha',
      identityDir: '/tmp/xopc-id-alpha',
      bootstrapToken: 'secret-boot-token',
      hostPlatform: 'linux',
    });
    expect(linuxArgs).toContain('--cap-drop=ALL');
    expect(linuxArgs).toContain('--security-opt=no-new-privileges');
    expect(linuxArgs).toContain('--add-host=host.docker.internal:host-gateway');
    expect(linuxArgs).toContain('type=volume,source=xopc-vol-alpha,target=/workspace');
    expect(linuxArgs).toContain('XOPC_SANDBOX_TOKEN=secret-boot-token');

    const tmpState = mkdtempSync(join(tmpdir(), 'xopc-docker-driver-test-'));
    try {
      const calls: string[][] = [];
      let created = false;
      const dockerDriver = new LocalDockerSandboxDriver({
        image: 'xopc:local',
        resolveGatewayUrl: () => 'http://127.0.0.1:18790',
        resolveBootstrapToken: () => 'boot-tok',
        stateRootDir: tmpState,
        hostPlatform: 'darwin',
        runDocker: async (args) => {
          calls.push(args);
          if (args[0] === 'inspect') {
            return created
              ? { exitCode: 0, stdout: 'exited\n', stderr: '' }
              : { exitCode: 1, stdout: '', stderr: 'No such object' };
          }
          if (args[0] === 'create') created = true;
          return { exitCode: 0, stdout: 'ok\n', stderr: '' };
        },
      });

      const record = {
        principalId: 'user-42',
        endpointId: 'user-42:sandbox',
        displayName: 'Dev Docker Sandbox',
        platform: 'linux',
        appVersion: '1.0.0',
        lifecycle: 'wakeable' as const,
        tools: defaultSandboxToolCatalog(),
        lastActiveAt: Date.now(),
      };

      // First wake: inspect (missing) -> create -> start
      await dockerDriver.startInstance(record);
      expect(calls.map((c) => c[0])).toEqual(['inspect', 'create', 'start']);

      // Stop on idle: stop --time 10
      calls.length = 0;
      await dockerDriver.stopInstance(record);
      expect(calls).toEqual([['stop', '--time', '10', 'xopc-sandbox-user-42']]);

      // Second wake: inspect (exited) -> start only (reuses persisted container & volume!)
      calls.length = 0;
      await dockerDriver.startInstance(record);
      expect(calls.map((c) => c[0])).toEqual(['inspect', 'start']);
    } finally {
      rmSync(tmpState, { recursive: true, force: true });
    }
  });
});
