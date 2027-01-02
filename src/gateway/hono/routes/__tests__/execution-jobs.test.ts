import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

import { ExecutionMonitor } from '../../../../endpoint-tools/execution-monitor.js';
import { ExecutionJobService } from '../../../../endpoint-tools/execution-jobs.js';
import { setGatewayPrincipal, type GatewayPrincipal } from '../../../security/gateway-principal.js';
import type { AuthenticatedRouteDeps } from '../deps.js';
import { registerExecutionJobRoutes } from '../execution-jobs.js';

const OWNER_PRINCIPAL: GatewayPrincipal = {
  kind: 'owner',
  principalId: 'owner-1',
  scopes: ['gateway.admin'],
};

const RESTRICTED_DEVICE_PRINCIPAL: GatewayPrincipal = {
  kind: 'device',
  principalId: 'phone-1',
  deviceId: 'phone-1',
  scopes: ['gateway.status'],
};

describe('Gateway /api/execution/* routes', () => {
  function createApp(options: {
    principal?: GatewayPrincipal;
    endpointId?: string;
    invokeImpl?: (req: { endpointId: string; toolName: string; arguments: Record<string, unknown> }) => Promise<unknown>;
  } = {}) {
    const jobs = new ExecutionJobService();
    const endpoints = [
      {
        endpointId: options.endpointId ?? 'mac-1:ep',
        principalId: 'mac-1',
        displayName: 'MacBook Pro',
        kind: 'desktop' as const,
        platform: 'darwin',
        lifecycle: 'online' as const,
        availability: 'foreground' as const,
        lastHeartbeatAt: Date.now(),
        tools: [
          { descriptor: { name: 'desktop.project.list_mounts' }, revision: 'r1' },
          { descriptor: { name: 'desktop.coding.start' }, revision: 'r1' },
          { descriptor: { name: 'desktop.coding.status' }, revision: 'r1' },
          { descriptor: { name: 'desktop.coding.control' }, revision: 'r1' },
          { descriptor: { name: 'desktop.coding.finalize' }, revision: 'r1' },
        ],
      },
    ];
    const deps = {
      service: {
        endpointTools: {
          jobs,
          registry: {
            onChange: () => () => {},
            list: () => endpoints,
            signRemoteApproval: () => 'signed',
            getTool: (endpointId: string, toolName: string) =>
              endpoints.find((e) => e.endpointId === endpointId)?.tools.find((t) => t.descriptor.name === toolName),
          },
          invocations: {
            invoke: vi.fn(async (req: { endpointId: string; toolName: string; arguments: Record<string, unknown> }) => {
              if (options.invokeImpl) return options.invokeImpl(req);
              return { content: [{ type: 'json', value: { ok: true, result: {} } }] };
            }),
          },
        },
      },
    } as unknown as AuthenticatedRouteDeps;

    const runtime = deps.service.endpointTools;
    Object.assign(runtime, { executionMonitor: new ExecutionMonitor(runtime) });
    const app = new Hono();
    app.use('*', async (c, next) => {
      setGatewayPrincipal(c, options.principal ?? OWNER_PRINCIPAL);
      await next();
    });
    registerExecutionJobRoutes(app, deps);
    return { app, jobs, deps };
  }

  it('keeps events out of lists and returns only the requested page in details', async () => {
    const { jobs, app } = createApp();
    const { jobId } = jobs.create({ kind: 'coding_agent', title: 'Test', deviceId: 'mac-1', deviceName: 'Mac' });
    jobs.reconcileRemoteSnapshot(jobId, { status: 'completed', events: [
      { seq: 0, ts: 1, kind: 'text', text: 'old' }, { seq: 1, ts: 2, kind: 'text', text: 'latest' },
    ] });
    const list = await (await app.request('/api/execution/jobs')).json();
    expect(list.payload.jobs[0]).not.toHaveProperty('events');
    const detail = await (await app.request('/api/execution/jobs/' + jobId + '?afterSeq=1')).json();
    expect(detail.payload).not.toHaveProperty('events');
    expect(detail.payload.job.events).toMatchObject([{ seq: 1, text: 'latest' }]);
  });

  it('rejects expired approvals without invoking the desktop', async () => {
    const { jobs, app, deps } = createApp();
    const { jobId } = jobs.create({ kind: 'coding_agent', title: 'Test', deviceId: 'mac-1',
      deviceName: 'Mac', workspaceId: 'ws-1', initialStatus: 'running' });
    jobs.requestApproval(jobId, {
      approvalId: 'expired', action: 'coding_agent_tool', deviceId: 'mac-1', workspaceId: 'ws-1',
      summary: 'Test', decision: 'pending', argsHash: 'hash', requestedAt: 100, expiresAt: 200,
    }, 100);
    const response = await app.request('/api/execution/jobs/' + jobId + '/approvals/expired', {
      method: 'POST', body: JSON.stringify({ decision: 'approve' }),
    });
    expect(response.status).toBe(409);
    expect(deps.service.endpointTools.invocations.invoke).not.toHaveBeenCalled();
  });

  it('lists unified execution environments and manages job cancel receipt, approvals, and finalize', async () => {
    const { app, jobs } = createApp({
      invokeImpl: async (req) => {
        if (req.toolName === 'desktop.coding.status' || (req.toolName === 'desktop.coding.control' && req.arguments.action === 'cancel')) {
          return {
            content: [{
              type: 'json',
              value: {
                ok: true,
                result: {
                  jobId: req.arguments.jobId,
                  status: 'cancelled',
                  applied: true,
                  cancelReceipt: { confirmed: true, requestedAt: 1000, confirmedAt: 1200, signal: 'SIGTERM', exitCode: 143 },
                },
              },
            }],
          };
        }
        if (req.toolName === 'desktop.coding.control') {
          return { content: [{ type: 'json', value: { ok: true, result: { jobId: req.arguments.jobId, status: 'running', applied: true } } }] };
        }
        if (req.toolName === 'desktop.coding.finalize') {
          expect(req.arguments).toMatchObject({ signature: 'signed', approvedAt: expect.any(Number) });
          return { content: [{ type: 'json', value: { ok: true, result: { jobId: req.arguments.jobId, action: req.arguments.action, applied: true, message: 'Merged.' } } }] };
        }
        return { content: [{ type: 'json', value: { ok: true, result: {} } }] };
      },
    });

    // 1. Environments endpoint returns normalized ExecutionDevice[]
    const envRes = await app.request('/api/execution/environments');
    expect(envRes.status).toBe(200);
    const envJson = await envRes.json() as { ok: boolean; payload: { devices: Array<{ displayName: string }> } };
    expect(envJson.ok).toBe(true);
    expect(envJson.payload.devices[0]?.displayName).toBe('MacBook Pro');

    // 2. Create job + pending approval -> resolve via API
    jobs.create({
      jobId: 'job-api-1',
      conversationId: 'conv-1',
      kind: 'coding_agent',
      driver: 'claude',
      title: 'Fix test',
      deviceId: 'mac-1',
      deviceName: 'MacBook Pro',
      endpointId: 'mac-1:ep',
      workspaceId: 'ws-1',
      workspaceLabel: 'xopc',
      initialStatus: 'running',
      worktreeBranch: 'xopc/coding-11111111',
    });
    jobs.requestApproval('job-api-1', {
      approvalId: 'apr-1',
      deviceId: 'mac-1',
      workspaceId: 'ws-1',
      action: 'coding_agent_tool',
      toolName: 'Bash',
      summary: 'pnpm test',
      decision: 'pending',
      argsHash: 'hash', expiresAt: Date.now() + 60_000,
      requestedAt: 1000,
    });

    const approveRes = await app.request('/api/execution/jobs/job-api-1/approvals/apr-1', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'approve' }),
    });
    expect(approveRes.status).toBe(200);
    const approveJson = await approveRes.json() as { payload: { job: { status: string } } };
    expect(approveJson.payload.job.status).toBe('running');

    // 3. Cancel job -> confirms receipt from desktop
    const cancelRes = await app.request('/api/execution/jobs/job-api-1/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 'User clicked Stop' }),
    });
    expect(cancelRes.status).toBe(200);
    const cancelJson = await cancelRes.json() as { payload: { job: { status: string; cancelReceipt?: { confirmed: boolean } } } };
    expect(cancelJson.payload.job.status).toBe('cancelled');
    expect(cancelJson.payload.job.cancelReceipt?.confirmed).toBe(true);

    // A stopped task can be saved or discarded, but not merged.
    const rejected = await app.request('/api/execution/jobs/job-api-1/finalize', {
      method: 'POST', body: JSON.stringify({ action: 'merge_to_current' }),
    });
    expect(rejected.status).toBe(409);
    const finalizeRes = await app.request('/api/execution/jobs/job-api-1/finalize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'keep_branch' }),
    });
    expect(finalizeRes.status).toBe(200);
    const finalizeJson = await finalizeRes.json() as { payload: { job: { delivery: { state: string } } } };
    expect(finalizeJson.payload.job.delivery.state).toBe('branch_kept');
  });

  it('allows admin mobile devices to list desktop environments and control cross-device jobs', async () => {
    const mobileAdmin: GatewayPrincipal = {
      kind: 'device',
      principalId: 'phone-admin',
      deviceId: 'phone-admin',
      scopes: ['gateway.admin'],
    };
    const { app, jobs } = createApp({ principal: mobileAdmin });
    const envRes = await app.request('/api/execution/environments');
    expect(envRes.status).toBe(200);
    const envJson = await envRes.json() as { payload: { devices: Array<{ displayName: string }> } };
    expect(envJson.payload.devices[0]?.displayName).toBe('MacBook Pro');

    jobs.create({
      jobId: 'job-mobile-admin',
      kind: 'coding_agent',
      driver: 'claude',
      title: 'Desktop job',
      deviceId: 'mac-1',
      deviceName: 'MacBook Pro',
      endpointId: 'mac-1:ep',
      initialStatus: 'running',
    });
    const getRes = await app.request('/api/execution/jobs/job-mobile-admin');
    expect(getRes.status).toBe(200);
    const cancelRes = await app.request('/api/execution/jobs/job-mobile-admin/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(cancelRes.status).toBe(200);
  });

  it('rejects non-admin device principals on mutating execution routes and isolates read scope', async () => {
    const { app, jobs } = createApp({ principal: RESTRICTED_DEVICE_PRINCIPAL });
    jobs.create({
      jobId: 'job-owner-only',
      kind: 'coding_agent',
      driver: 'claude',
      title: 'Private task',
      deviceId: 'mac-1',
      deviceName: 'MacBook Pro',
      endpointId: 'mac-1:ep',
      initialStatus: 'running',
    });

    const getRes = await app.request('/api/execution/jobs/job-owner-only');
    expect(getRes.status).toBe(403);

    const cancelRes = await app.request('/api/execution/jobs/job-owner-only/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(cancelRes.status).toBe(403);
  });

  it('preserves pendingApproval when desktop delivery fails and resolves rotated endpointId after reconnect', async () => {
    let deliveredEndpointId: string | undefined;
    const { app, jobs } = createApp({
      endpointId: 'mac-1:ep-reconnected',
      invokeImpl: async (req) => {
        deliveredEndpointId = req.endpointId;
        if (req.toolName === 'desktop.coding.control' && req.arguments.requestId === 'apr-fail') {
          return { content: [{ type: 'json', value: { ok: false, error: 'DESKTOP_BUSY' } }] };
        }
        return {
          content: [{
            type: 'json',
            value: {
              ok: true,
              result: {
                jobId: req.arguments.jobId,
                status: 'running',
                applied: true,
              },
            },
          }],
        };
      },
    });

    jobs.create({
      jobId: 'job-rot-1',
      kind: 'coding_agent',
      driver: 'claude',
      title: 'Rotated endpoint test', workspaceId: 'ws-1',
      deviceId: 'mac-1',
      deviceName: 'MacBook Pro',
      endpointId: 'mac-1:ep-stale',
      initialStatus: 'running',
    });
    jobs.requestApproval('job-rot-1', {
      approvalId: 'apr-fail', workspaceId: 'ws-1',
      deviceId: 'mac-1',
      action: 'coding_agent_tool',
      toolName: 'Bash',
      summary: 'rm -rf dist',
      decision: 'pending',
      argsHash: 'hash', expiresAt: Date.now() + 60_000,
      requestedAt: 1000,
    });

    // Desktop rejects -> 409 AND pendingApproval MUST remain intact (not cleared!)
    const failedRes = await app.request('/api/execution/jobs/job-rot-1/approvals/apr-fail', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'approve' }),
    });
    expect(failedRes.status).toBe(409);
    expect(deliveredEndpointId).toBe('mac-1:ep-reconnected');
    expect(jobs.get('job-rot-1')?.status).toBe('awaiting_approval');
    expect(jobs.get('job-rot-1')?.pendingApproval?.approvalId).toBe('apr-fail');
  });
});
