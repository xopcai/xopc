import { createHash, randomUUID } from 'node:crypto';
import { executionJobStatusSchema, type DesktopProjectMountSummary, type ExecutionJob } from '@xopcai/endpoint-tools-protocol';
import { bodyLimit } from 'hono/body-limit';
import type { Context, Hono } from 'hono';
import { z } from 'zod';

import { listExecutionDevices } from '../../../endpoint-tools/execution-router.js';
import { jobEndpoint } from '../../../endpoint-tools/execution-monitor.js';
import { getGatewayPrincipal, type GatewayPrincipal } from '../../security/gateway-principal.js';
import type { AuthenticatedRouteDeps } from './deps.js';

const approvalDecisionSchema = z.strictObject({
  decision: z.enum(['approve', 'deny']),
});

const finalizeJobSchema = z.strictObject({
  action: z.enum(['merge_to_current', 'keep_branch', 'discard']),
});

const cancelJobSchema = z.strictObject({
  reason: z.string().max(500).optional(),
});

function extractDesktopJson(result: { content: Array<{ type: string; value?: unknown }> }): Record<string, unknown> {
  const first = result.content[0];
  if (first?.type === 'json' && first.value && typeof first.value === 'object') {
    return first.value as Record<string, unknown>;
  }
  return { ok: false, error: 'INVALID_DESKTOP_RESPONSE' };
}

async function invokeDesktopIfOnline(
  deps: AuthenticatedRouteDeps,
  endpointId: string | undefined,
  toolName: string,
  args: Record<string, unknown>,
): Promise<{ ok: true; payload: Record<string, unknown> } | { ok: false; code: string; message: string }> {
  if (!endpointId) {
    return { ok: false, code: 'DEVICE_OFFLINE', message: 'Job has no attached device endpoint.' };
  }
  const tool = deps.service.endpointTools.registry.getTool(endpointId, toolName);
  if (!tool) {
    return { ok: false, code: 'DEVICE_OFFLINE', message: `Device endpoint "${endpointId}" is offline or does not support ${toolName}.` };
  }
  try {
    const res = await deps.service.endpointTools.invocations.invoke({
      endpointId,
      toolCallId: `exec-api:${randomUUID()}`,
      toolName,
      arguments: args,
      descriptorRevision: tool.revision ?? 'unknown',
    });
    return { ok: true, payload: extractDesktopJson(res) };
  } catch (err) {
    return {
      ok: false,
      code: 'DEVICE_INVOCATION_FAILED',
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

function isExecutionAdmin(principal: GatewayPrincipal): boolean {
  return principal.kind === 'owner'
    || principal.kind === 'trusted-proxy'
    || principal.scopes.includes('gateway.admin');
}

function getSafePrincipal(c: Context): GatewayPrincipal | null {
  try {
    return getGatewayPrincipal(c);
  } catch {
    return null;
  }
}

function canReadJob(principal: GatewayPrincipal, job: ExecutionJob): boolean {
  if (isExecutionAdmin(principal)) return true;
  return Boolean(principal.deviceId && job.deviceId === principal.deviceId);
}

export function registerExecutionJobRoutes(app: Hono, deps: AuthenticatedRouteDeps): void {
  app.use('/api/execution/*', async (c, next) => {
    c.header('Cache-Control', 'no-store');
    const principal = getSafePrincipal(c);
    if (!principal) {
      return c.json({ ok: false, error: { code: 'UNAUTHORIZED', message: 'Authentication required' } }, 401);
    }
    if (c.req.method !== 'GET' && !isExecutionAdmin(principal)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Admin or owner permission required' } }, 403);
    }
    await next();
  });

  // Unified snapshot of all execution devices + workspaces (Cloud Sandbox, Desktop Companions, Browser, Mobile)
  app.get('/api/execution/environments', async (c) => {
    const principal = getGatewayPrincipal(c);
    const allDevices = listExecutionDevices(deps.service.endpointTools);
    const devices = isExecutionAdmin(principal)
      ? allDevices
      : allDevices.filter((d) => principal.deviceId && (d.deviceId === principal.deviceId || d.principalId === principal.deviceId));
    await Promise.all(devices.map(async device => {
      if (device.kind !== 'desktop' || !device.endpointId || device.lifecycle !== 'online') return;
      const response = await invokeDesktopIfOnline(deps, device.endpointId, 'desktop.project.list_mounts', {});
      if (!response.ok || response.payload.ok !== true) return;
      const projects = (response.payload.result as { projects?: DesktopProjectMountSummary[] })?.projects;
      if (!Array.isArray(projects)) return;
      device.workspaces = projects.map(p => ({
        workspaceId: p.id, deviceId: device.deviceId, label: p.label, tier: p.tier,
        allowCodingAgent: p.allowCodingAgent === true, isolateWorktree: p.isolateWorktree !== false,
        gitBranch: p.gitBranch,
      }));
    }));
    return c.json({ ok: true, payload: { devices } });
  });

  // List durable execution jobs (filter by conversationId / status / deviceId / activeOnly)
  app.get('/api/execution/jobs', (c) => {
    const principal = getGatewayPrincipal(c);
    const conversationId = c.req.query('conversationId')?.trim() || undefined;
    const requestedDeviceId = c.req.query('deviceId')?.trim() || undefined;
    const deviceId = isExecutionAdmin(principal)
      ? requestedDeviceId
      : (principal.deviceId ?? '__none__');
    const rawStatus = c.req.query('status')?.trim();
    const parsedStatus = rawStatus ? executionJobStatusSchema.safeParse(rawStatus) : undefined;
    if (rawStatus && !parsedStatus?.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid status filter' } }, 400);
    }
    const activeOnly = c.req.query('activeOnly') === '1' || c.req.query('activeOnly') === 'true';
    const rawLimit = Number(c.req.query('limit') ?? '50');
    const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(200, Math.trunc(rawLimit))) : 50;

    const jobs = deps.service.endpointTools.jobs.list({
      conversationId,
      deviceId,
      status: parsedStatus?.success ? parsedStatus.data : undefined,
      activeOnly,
      limit,
    });
    return c.json({ ok: true, payload: { jobs } });
  });

  // Inspect a single job with optional incremental events (?afterSeq=N) and optional live reconcile (?reconcile=1)
  app.get('/api/execution/jobs/:jobId', async (c) => {
    const principal = getGatewayPrincipal(c);
    const jobId = c.req.param('jobId');
    let job = deps.service.endpointTools.jobs.get(jobId);
    if (!job) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Execution job not found' } }, 404);
    }
    if (!canReadJob(principal, job)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Access denied' } }, 403);
    }

    if (c.req.query('reconcile') === '1' && job.kind === 'coding_agent') {
      await deps.service.endpointTools.executionMonitor.refresh(jobId);
      job = deps.service.endpointTools.jobs.get(jobId) ?? job;
    }

    const cursor = Number(c.req.query('afterSeq') ?? 0);
    if (!Number.isSafeInteger(cursor) || cursor < 0) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid event cursor' } }, 400);
    }
    if (cursor) job.events = job.events.filter(event => event.seq >= cursor);
    return c.json({ ok: true, payload: { job } });
  });

  // Stop an execution job with Safety Invariant #4: enters `cancelling` until desktop returns confirmed cancelReceipt
  app.post('/api/execution/jobs/:jobId/cancel', bodyLimit({ maxSize: 4_096 }), async (c) => {
    const jobId = c.req.param('jobId');
    const existing = deps.service.endpointTools.jobs.get(jobId);
    if (!existing) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Execution job not found' } }, 404);
    }

    const rawBody = await c.req.json().catch(() => ({}));
    const parsed = cancelJobSchema.safeParse(rawBody ?? {});
    const reason = parsed.success ? parsed.data.reason : undefined;

    if (existing.kind !== 'coding_agent' || existing.finishedAt) {
      return c.json({ ok: false, error: { code: 'CONFLICT', message: 'This task cannot be stopped.' } }, 409);
    }
    const job = await deps.service.endpointTools.executionMonitor.cancel(jobId, reason);
    return c.json({ ok: true, payload: { job } });
  });

  // Submit explicit approve / deny decision for a pending job approval
  app.post('/api/execution/jobs/:jobId/approvals/:approvalId', bodyLimit({ maxSize: 4_096 }), async (c) => {
    const jobId = c.req.param('jobId');
    const approvalId = c.req.param('approvalId');
    const existing = deps.service.endpointTools.jobs.get(jobId);
    if (!existing) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Execution job not found' } }, 404);
    }
    const parsed = approvalDecisionSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid approval decision' } }, 400);
    }
    if (!existing.pendingApproval || existing.pendingApproval.approvalId !== approvalId) {
      return c.json({ ok: false, error: { code: 'CONFLICT', message: 'No matching pending approval on this job' } }, 409);
    }

    const pending = existing.pendingApproval;
    const approvedAt = Date.now();
    if (existing.kind !== 'coding_agent' || existing.status !== 'awaiting_approval' || pending.action !== 'coding_agent_tool'
      || pending.deviceId !== existing.deviceId || !existing.workspaceId || pending.workspaceId !== existing.workspaceId
      || !pending.argsHash || !pending.expiresAt || approvedAt >= pending.expiresAt) {
      return c.json({ ok: false, error: { code: 'APPROVAL_INVALID', message: 'Approval expired or no longer valid.' } }, 409);
    }

    // Keep the pending request until the desktop acknowledges the decision.
    const liveEndpointId = jobEndpoint(deps.service.endpointTools, existing);
    const action = parsed.data.decision === 'approve' ? 'approve_permission' : 'deny_permission';
    const signature = liveEndpointId && deps.service.endpointTools.registry.signRemoteApproval(liveEndpointId, {
      approvalId, argsHash: pending.argsHash + '.' + action, approvedAt,
    });
    if (!signature) return c.json({ ok: false, error: { code: 'APPROVAL_UNAVAILABLE' } }, 409);
    const remote = await invokeDesktopIfOnline(deps, liveEndpointId, 'desktop.coding.control', {
      jobId,
      action, approvedAt, signature,
      requestId: approvalId,
    });
    if (!remote.ok) {
      return c.json({ ok: false, error: { code: remote.code, message: remote.message } }, 409);
    }
    const receipt = remote.payload.result as { jobId?: string; applied?: boolean } | undefined;
    if (remote.payload.ok !== true || receipt?.jobId !== jobId || !receipt.applied) {
      return c.json(
        {
          ok: false,
          error: {
            code: String(remote.payload.error ?? 'APPROVAL_DELIVERY_FAILED'),
            message: String(remote.payload.message ?? 'Desktop did not apply the approval decision'),
          },
        },
        409,
      );
    }

    let resolved: ReturnType<typeof deps.service.endpointTools.jobs.resolveApproval>;
    try {
      resolved = deps.service.endpointTools.jobs.resolveApproval(
        jobId,
        approvalId,
        parsed.data.decision === 'approve' ? 'approved' : 'denied',
        approvedAt,
      );
    } catch {
      return c.json({ ok: false, error: { code: 'CONFLICT', message: 'No matching pending approval on this job' } }, 409);
    }

    return c.json({ ok: true, payload: { job: resolved.job, approval: resolved.approval } });
  });

  // Finalize worktree delivery (merge / keep branch / discard)
  app.post('/api/execution/jobs/:jobId/finalize', bodyLimit({ maxSize: 4_096 }), async (c) => {
    const jobId = c.req.param('jobId');
    const existing = deps.service.endpointTools.jobs.get(jobId);
    if (!existing) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Execution job not found' } }, 404);
    }
    if (existing.kind !== 'coding_agent' || !existing.workspaceId || !existing.finishedAt || existing.status === 'unknown'
      || existing.delivery.finalizedAt || !existing.delivery.worktreeBranch) {
      return c.json({ ok: false, error: { code: 'CONFLICT', message: 'Worktree is not ready for delivery.' } }, 409);
    }
    const parsed = finalizeJobSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid finalize action' } }, 400);
    }

    if (parsed.data.action === 'merge_to_current' && existing.status !== 'succeeded') {
      return c.json({ ok: false, error: { code: 'CONFLICT', message: 'Only successful jobs can be merged.' } }, 409);
    }
    const liveEndpointId = jobEndpoint(deps.service.endpointTools, existing);
    const approvedAt = Date.now();
    const argsHash = createHash('sha256').update(JSON.stringify([
      'worktree', jobId, existing.workspaceId, existing.delivery.worktreeBranch, parsed.data.action,
    ])).digest('hex');
    const signature = liveEndpointId && deps.service.endpointTools.registry.signRemoteApproval(liveEndpointId, {
      approvalId: jobId, argsHash, approvedAt,
    });
    if (!signature) return c.json({ ok: false, error: { code: 'APPROVAL_UNAVAILABLE' } }, 409);
    const remote = await invokeDesktopIfOnline(deps, liveEndpointId, 'desktop.coding.finalize', {
      jobId, action: parsed.data.action, approvedAt, signature,
    });
    if (!remote.ok) {
      return c.json({ ok: false, error: { code: remote.code, message: remote.message } }, 409);
    }
    const result = remote.payload.result as { jobId?: string; action?: string; applied?: boolean; message?: string } | undefined;
    if (!remote.payload.ok || !result?.applied || result.jobId !== jobId || result.action !== parsed.data.action) {
      return c.json(
        {
          ok: false,
          error: {
            code: String(remote.payload.error ?? 'FINALIZE_FAILED'),
            message: String(remote.payload.message ?? 'Failed to finalize coding worktree'),
          },
        },
        409,
      );
    }

    const nextState = parsed.data.action === 'merge_to_current'
      ? 'merged'
      : parsed.data.action === 'keep_branch'
        ? 'branch_kept'
        : 'discarded';
    const job = deps.service.endpointTools.jobs.updateDelivery(jobId, {
      state: nextState, finalizedAt: Date.now(), message: result.message,
    });

    return c.json({ ok: true, payload: { job, result } });
  });
}
